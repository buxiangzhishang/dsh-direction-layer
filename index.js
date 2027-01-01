/**
 * Direction Layer — a Host + Web Client DeepSeek Harness plugin.
 *
 * V0 implements the sparse direction layer for software-engineering work:
 *   - /direction commands (user control + direction cards)
 *   - two model tools (direction_propose, direction_complete)
 *   - conditional system-prompt policy
 *   - append-only JSONL audit state
 *   - a pre-execute approval gate for obviously destructive shell commands
 *   - an optional OpenAI-compatible "thinking provider" for first/refresh cards
 *
 * It deliberately does NOT rewrite model thinking after each tool call.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AuditStore } from './lib/store.js';
import {
  dismissPromotion,
  extractWrittenPaths,
  findCurrentArtifact,
  COMMAND_TOOLS,
  isDoneReady,
  markArtifactsStale,
  memoryRecall,
  mergeEvidenceLedger,
  migrateState,
  promoteCandidate,
  recordForget,
  recordHostEvidence,
  shellOutcomeOf,
  renderMemorySummary,
  resolveConflict,
  validateArtifacts,
  verifyArtifact,
} from './lib/memory.js';
import {
  detectContextOwner,
  estimateSessionChars,
  estimateShadowedChars,
  executeForgetRange,
  explicitRangeGuard,
  hasActiveCompaction,
  inspectCompactionLock,
  loadDshHelpers,
  planDirectedForget,
  planForgetRange,
  shouldRecordForgetDecision,
} from './lib/context.js';
import { executeToolOutputPrune, planToolOutputPrune, pruneHandledSeqs } from './lib/prune.js';
import { forgetTimingForSession } from './lib/forget-timing.js';
import { registerDirectionHost } from './lib/compaction-runtime.js';
import { createStateRoutes } from './lib/state-routes.js';
import { UsageTracker, estimateTokens, normalizeUsage, renderUsageReport } from './lib/usage.js';
import {
  DirectionError,
  USAGE,
  applyProposal,
  autoRefreshCountOf,
  briefFingerprint,
  buildCompletionReminder,
  buildPolicySection,
  buildProviderInput,
  buildRefreshRequestText,
  createStarterCard,
  hasBriefContent,
  lastUserText,
  makeUserMessage,
  newState,
  normalizeProposal,
  parseCommand,
  providerSetup,
  renderBriefBlock,
  renderCompletionReport,
  renderDirectionBriefMessage,
  renderInjectedCard,
  renderProposalResult,
  renderShow,
  resolveConfig,
} from './lib/core.js';
import { ProviderCancelledError, ProviderError, callDirectionProvider } from './lib/provider.js';
import { GUARDED_TOOL_NAMES, extractCommandText, matchDangerous } from './lib/guard.js';
import { detectMode, normalizeMode } from './lib/modes.js';

export const name = 'direction-layer';
export const inject = ['commands', 'tools', 'systemPrompt', 'agents'];

/** Preset id declared in cordis.patch.yml for the click-to-start auto mode. */
const AUTO_PRESET_ID = 'direction';

// Very small, deliberately conservative completion-claim detector for the
// turn-stopping nudge. Evaluate clause by clause so negations that are not
// directly adjacent to the keyword ("测试未全部通过", "不能宣称全部通过")
// cancel the claim instead of being missed by phrase-level stripping.
const COMPLETION_CLAIM_RE = /(?:已完成|完成了|全部完成|任务完成|工作完成|全部通过|全部测试通过|所有测试通过|测试(?:已)?通过|检查(?:已)?通过|验证(?:已)?通过|全部验证通过|修复完成|已修复|已解决|问题解决|搞定|大功告成|(?:all\s+)?(?:tests?|checks?)\s+(?:all\s+)?pass(?:ed)?|all\s+done|\b(?:done|completed|finished|fixed|resolved)\b)/i;
const CLAUSE_NEGATION_RE = /(?:尚未|还未|还没|还没有|并未|没有|不能|不可|不应|无法|不算|不宣称|不声称|不要宣称|未能|未|not|never|no longer|can't|cannot|haven't|hasn't|isn't|aren't|wasn't|weren't|incomplete|unfinished)/i;
function looksLikeCompletionClaim(text) {
  const value = typeof text === 'string' ? text : '';
  if (!value.trim()) return false;
  const clauses = value.split(/[，,。；;！!？?、\n\r]+/u).map((s) => s.trim()).filter(Boolean);
  return clauses.some((clause) => !CLAUSE_NEGATION_RE.test(clause) && COMPLETION_CLAIM_RE.test(clause));
}

const PROPOSE_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    leading_item: {
      type: 'string',
      description: 'The one current main plan, decision or leading hypothesis. Concrete and concise; not a list of everything.',
    },
    next_verification_action: {
      type: 'string',
      description: 'The smallest concrete action that can confirm or refute the leading item. Do not narrate routine steps.',
    },
    reason_code: {
      type: 'string',
      enum: ['start', 'material_change', 'requirement_change', 'contradiction', 'stagnation', 'budget', 'model_request', 'user_command'],
      description: 'Why a direction change is needed now. Use start only for the initial placeholder card; material_change/contradiction require evidence_refs.',
    },
    reason: { type: 'string', description: 'Short explanation of the material trigger.' },
    candidates: { type: 'array', items: { type: 'string' }, description: 'Optional 0-6 alternative candidate directions/hypotheses, marked as unverified.' },
    evidence_refs: { type: 'array', items: { type: 'string' }, description: 'Concrete pointers (file+line, test output, commit, dataset hash, citation). Never invent references.' },
    open_questions: { type: 'array', items: { type: 'string' } },
    additional_constraints: { type: 'array', items: { type: 'string' } },
    risk_tier: { type: 'string', enum: ['normal', 'high'] },
  },
  required: ['leading_item', 'next_verification_action', 'reason_code', 'reason'],
};

const MEMORY_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: { type: 'string', enum: ['promote', 'hypothesis', 'recall', 'verify'], description: 'promote 提交候选给 Host Promote 门禁；hypothesis 只记录未验证假设；recall 按需检索长期状态详情（不自动进入系统提示）；verify 用当前文件 hash + 新的硬证据回执复活/复核 artifact（stale→active；同 artifact_key 再 promote 会 supersede 旧记录）。' },
    kind: { type: 'string', enum: ['fact', 'hypothesis', 'decision', 'artifact', 'constraint'], description: '候选类型；promote 时使用。' },
    claim: { type: 'string', description: 'fact 的核验主张。' },
    hypothesis: { type: 'string', description: '未验证假设。' },
    decision: { type: 'string', description: '决策内容。' },
    rationale: { type: 'string' },
    constraint: { type: 'string' },
    strength: { type: 'string', enum: ['hard', 'soft'] },
    path: { type: 'string' },
    hash: { type: 'string' },
    artifact_id: { type: 'string', description: 'verify 时按 artifact id 定位当前记录。' },
    artifact_key: { type: 'string', description: 'artifact 的稳定逻辑键；省略时默认使用 path。同 key 再 promote 会 supersede 旧记录。' },
    line_range: { type: 'array', items: { type: 'number' } },
    key: { type: 'string' },
    scope: { type: 'string' },
    source_type: { type: 'string', enum: ['hard_evidence', 'authority_constraint', 'user_confirmed'] },
    evidence_refs: { type: 'array', items: { type: 'string' }, description: '必须引用 Host tools/result 审计生成的证据 id（evidence:ev-N）或 call:<callId>；模型自述不算证据。' },
    evidence_needed: { type: 'string' },
    expires_when: { type: 'string' },
    query: { type: 'string' },
    limit: { type: 'number' },
    tombstone_id: { type: 'string', description: 'recall 某条遗忘的 tombstone 详情；会记入重检索次数，达到阈值停止遗忘并升级。' },
  },
  required: ['action'],
};

const COMPLETE_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    summary: { type: 'string', description: 'What was achieved, in a few sentences.' },
    verification_evidence: {
      type: 'array',
      items: { type: 'string' },
      description: 'Actual verification evidence obtained: test/build output, independent checks, references checked, review results. At least one required.',
    },
    open_items: { type: 'array', items: { type: 'string' }, description: 'Known unresolved items, limitations or assumptions; may be empty.' },
  },
  required: ['summary', 'verification_evidence'],
};

const RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    applied: { type: 'boolean' },
    message: { type: 'string' },
  },
  required: ['ok', 'applied', 'message'],
};

function resultRender(_args, value) {
  return [{ type: 'text', text: value && typeof value.message === 'string' ? value.message : JSON.stringify(value) }];
}

function messageOf(error) {
  if (error instanceof DirectionError || error instanceof ProviderError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

function safeStringArray(value, maxItems = 12, maxLength = 800) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (!text) continue;
    out.push(text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function messageText(message) {
  if (!message || message.role !== 'user' || !Array.isArray(message.content)) return '';
  return message.content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n').trim();
}

function redactPreview(text) {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/giu, 'Bearer ***')
    .replace(/((?:authorization|api[_-]?key|token|secret|password|passwd)\s*[:=]\s*)\S+/giu, '$1***')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Short, redacted preview of a tool CALL (never tool output) for the external planner. */
function summarizeToolCall(name, args) {
  if (name === 'direction_propose' || name === 'direction_complete') return '';
  let raw = '';
  if (args && typeof args === 'object') {
    const parts = [];
    for (const key of ['description', 'command', 'code', 'file_path', 'path', 'pattern', 'query', 'workdir']) {
      const value = args[key];
      if (typeof value === 'string' && value.trim()) parts.push(value);
      if (parts.length >= 2) break;
    }
    raw = parts.join(' | ');
  }
  raw = redactPreview(raw);
  if (!raw) return '';
  return raw.length > 160 ? `${raw.slice(0, 159)}…` : raw;
}

export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig);
  const store = new AuditStore(config.dataDir);
  const usageTracker = new UsageTracker(config.dataDir);
  /** Last finished request step per agent, used to attribute following tool results. */
  /** @type {Map<string, {turn:number|null, step:number|null}>} */
  const currentSteps = new Map();
  /** Reasoning text volume per attempt; used only when provider omits reasoningTokens. */
  /** @type {Map<string, {chars:number, estTokens:number}>} */
  const reasoningByAttempt = new Map();
  /**
   * Attempts announced by an assistant-stream `start` frame but not yet finished
   * by `agent/request-finish`. DSH does not emit request-finish when the stream
   * throws or is aborted before normal settlement, so these are flushed as
   * `interrupted` on idle status, a newer attempt, or disposal.
   * @type {Map<string, {agentId:string, attemptId:string, turn:number|null, step:number|null, startedAt:number}>}
   */
  const pendingAttempts = new Map();
  /** @type {Map<string, any>} */
  const states = new Map();
  /** Last successfully persisted snapshot per live session, used for rollback. */
  /** @type {Map<string, any>} */
  const committed = new Map();
  /** Last un-reconciled surface mutation intent per agent (dual-log safety audit). */
  /** @type {Map<string, string>} */
  const lastSurfaceIntent = new Map();
  /** Session IDs disposed while this plugin stayed loaded; cleared on agent/created. */
  const disposedIds = new Set();
  /**
   * Ephemeral, per-session trace of work that has no audit event of its own
   * (external refresh in flight, or a no-provider skip). Cleared on dispose;
   * a reloaded session still has its persisted audit timeline.
   * @type {Map<string, Array<{at:number, kind:string, tone:string, text:string}>>}
   */
  /**
   * Monotonic provider-refresh generation per agent. A stale attempt's failure
   * must not write provider/error (which bumps state.seq) and thereby swallow
   * a newer in-flight attempt's success.
   */
  const providerAttemptGen = new Map();
  function nextProviderAttempt(agentId) {
    const attempt = (providerAttemptGen.get(agentId) ?? 0) + 1;
    providerAttemptGen.set(agentId, attempt);
    return attempt;
  }
  function isLatestProviderAttempt(agentId, attemptId) {
    return providerAttemptGen.get(agentId) === attemptId;
  }
  const traceBySession = new Map();
  /** Visible assistant text-deltas per attempt; used only for the completion nudge. */
  /** @type {Map<string, {turn:number|null, text:string}>} */
  const assistantTextByAttempt = new Map();
  /** Last finalized assistant visible text per agent, tagged with its turn. */
  /** @type {Map<string, {turn:number, text:string, at:number}>} */
  const lastAssistantByAgent = new Map();
  /** One completion-nudge state per agent+turn: {nudged:boolean, bypassed:boolean}. */
  /** @type {Map<string, {nudged:boolean, bypassed:boolean}>} */
  const completionGuardByTurn = new Map();

  function cloneJson(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function replaceInPlace(target, source) {
    for (const key of Object.keys(target)) {
      if (!(key in source)) delete target[key];
    }
    Object.assign(target, cloneJson(source));
  }

  function clipText(text, maxLength = 500) {
    const value = typeof text === 'string' ? text : String(text ?? '');
    const compact = value.replace(/\s+/gu, ' ').trim();
    return compact.length > maxLength ? `${compact.slice(0, Math.max(0, maxLength - 1))}…` : compact;
  }

  /** Flush in-flight attempts for one agent that never reached request-finish. */
  function recordInterruptedAttempts(agentId) {
    let flushed = 0;
    try {
      for (const [key, pending] of [...pendingAttempts]) {
        if (pending.agentId !== agentId) continue;
        pendingAttempts.delete(key);
        const reasoning = reasoningByAttempt.get(key);
        reasoningByAttempt.delete(key);
        assistantTextByAttempt.delete(key);
        usageTracker.recordAttempt(agentId, {
          at: new Date().toISOString(),
          turn: pending.turn,
          step: pending.step,
          attemptId: pending.attemptId,
          finish: 'interrupted',
          startTime: pending.startedAt,
          endTime: null,
          durationMs: Math.max(0, Date.now() - pending.startedAt),
          usage: null,
          reasoningChars: reasoning?.chars ?? 0,
          reasoningEstTokens: reasoning?.estTokens || null,
        });
        flushed += 1;
      }
    } catch {
      // Observability must never break model execution.
    }
    return flushed;
  }

  /** Record one short, human-readable trace line shown by the header popover UI. */
  function addTrace(sessionId, entry) {
    try {
      if (!sessionId) return;
      const list = traceBySession.get(sessionId) ?? [];
      list.push({
        at: Date.now(),
        kind: typeof entry?.kind === 'string' ? entry.kind : 'trace',
        tone: typeof entry?.tone === 'string' ? entry.tone : 'info',
        text: clipText(entry?.text, 500),
      });
      traceBySession.set(sessionId, list.slice(-12));
    } catch {
      // UI trace is best-effort and must never affect direction work.
    }
  }

  /**
   * Persist a visible "claimed done without completing the direction check"
   * marker. This is a soft gate: the task still ends, but the bypass is audited
   * and shown in state/UI instead of being silently accepted.
   */
  function recordCompletionBypass(agent, state, turn, reason = 'claimed_without_check') {
    try {
      if (!state?.active || state.paused || state.completed) return false;
      state.completionBypass = {
        at: Date.now(),
        turn: Number.isFinite(turn) ? turn : null,
        reason,
        nudged: true,
        dismissed: false,
      };
      try {
        save(agent, state, 'direction/completion-bypassed', 'system', '本轮以完成/收尾声明结束，但未调用 direction_complete；已提醒一次，完成检查仍未通过。', {
          turn: Number.isFinite(turn) ? turn : null,
          reason,
        });
      } catch (error) {
        addTrace(agent.id, {
          kind: 'completion-bypass-save-failed',
          tone: 'warn',
          text: `检测到未完成检查即结束，但绕过记录写入失败：${clipText(messageOf(error), 160)}；完成门禁仍未通过。`,
        });
        return false;
      }
      addTrace(agent.id, {
        kind: 'completion-bypass',
        tone: 'warn',
        text: '本轮以完成/收尾声明结束，但未调用 direction_complete；已记录“未完成检查即结束”，完成门禁仍未通过。',
      });
      return true;
    } catch {
      // The completion guard is advisory and must never break turn teardown.
      return false;
    }
  }

  /** Drop in-flight progress lines once an automatic provider call settles. */
  function clearAutoProgress(sessionId) {
    try {
      const list = traceBySession.get(sessionId);
      if (!list) return;
      const next = list.filter((entry) => entry.kind !== 'auto-progress');
      if (next.length) traceBySession.set(sessionId, next);
      else traceBySession.delete(sessionId);
    } catch {
      // Best-effort UI state only.
    }
  }

  /** Actual live preset (composed) or recorded preset for an Agent. */
  function presetOf(agent) {
    const presets = typeof ctx.get === 'function' ? ctx.get('agentPresets') : undefined;
    if (presets) {
      try {
        const composed = typeof presets.composedPreset === 'function' ? presets.composedPreset(agent.ctx) : undefined;
        if (composed) return composed;
      } catch {
        // Fall through to recorded/header fallbacks.
      }
      try {
        const recorded = typeof presets.presetForSession === 'function' ? presets.presetForSession(agent.session) : null;
        if (recorded) return recorded;
      } catch {
        // Fall through to header.
      }
    }
    return agent.session?.header?.agentPreset ?? null;
  }

  function isAutoPreset(agent) {
    return presetOf(agent) === AUTO_PRESET_ID;
  }

  // Window key: kept only in Host process memory, keyed by this plugin's data
  // directory so a hot plugin reload keeps it until DSH itself is closed. It is
  // never written to config, audit, usage, trace, error text or an HTTP response.
  const WINDOW_KEY_SLOT = Symbol.for('@local/dsh-direction-layer/window-keys');
  function windowKeyEntries() {
    if (!(globalThis[WINDOW_KEY_SLOT] instanceof Map)) globalThis[WINDOW_KEY_SLOT] = new Map();
    return globalThis[WINDOW_KEY_SLOT];
  }
  function currentWindowKey() {
    const entry = windowKeyEntries().get(config.dataDir);
    return entry && typeof entry.key === 'string' ? entry.key : '';
  }
  function rememberWindowKey(key) {
    windowKeyEntries().set(config.dataDir, { key, updatedAt: Date.now() });
  }
  function forgetWindowKey() {
    windowKeyEntries().delete(config.dataDir);
  }

  /** Resolve the active provider wiring, preferring the in-memory window key in window mode. */
  function activeProviderSetup() {
    if (config.keyMode === 'environment') return providerSetup(config);
    const baseUrl = config.providerBaseUrl;
    const model = config.providerModel;
    const base = { keyMode: 'window' };
    if (!baseUrl && !model) {
      return { ...base, status: 'not_configured', configured: false, keySource: 'none', reason: '未配置外部方向提供方（使用主模型提议）' };
    }
    if (!baseUrl || !model) {
      return { ...base, status: 'misconfigured', configured: false, keySource: 'none', reason: '外部方向提供方配置不完整：providerBaseUrl 与 providerModel 必须同时配置' };
    }
    const key = currentWindowKey();
    if (!key) {
      return {
        ...base,
        status: 'misconfigured',
        configured: false,
        keySource: 'none',
        reason: '尚未输入本窗口的 API key（请点标题栏右上角「方向层」胶囊展开面板输入；仅本次窗口内存）',
      };
    }
    return { ...base, status: 'configured', configured: true, key, baseUrl, model, keySource: 'window' };
  }

  /** Display-safe provider summary. It never carries the key or its length. */
  function providerPublicInfo() {
    const setup = activeProviderSetup();
    const envKeyPresent = Boolean(config.apiKeyEnv && process.env[config.apiKeyEnv]);
    const source = config.apiKey ? 'config' : (envKeyPresent ? 'env' : 'none');
    const keySource = setup.configured ? (setup.keySource || (config.keyMode === 'window' ? 'window' : source)) : 'none';
    const wiring = Boolean(config.providerBaseUrl && config.providerModel);
    return {
      configured: setup.configured === true,
      status: setup.configured ? 'configured' : setup.status,
      keyMode: config.keyMode,
      keySource,
      keyPrompt: config.keyMode === 'window' && wiring && !setup.configured,
      reason: setup.configured ? null : clipText(setup.reason || '', 240),
    };
  }

  /** Let the next user message retry automatic refresh after a window key is set or cleared. */
  function resetAutoRefreshKeys() {
    for (const state of states.values()) {
      if (state && state.auto === true) state.lastAutoRefreshKey = null;
    }
  }

  /** After the first window key is saved, immediately plan the active auto session (best effort). */
  function refreshAfterWindowKey(sessionId) {
    try {
      if (!sessionId || disposedIds.has(sessionId)) return;
      const agent = ctx.agents.get(sessionId);
      if (!agent) return;
      const state = getState(agent);
      if (!state || state.active !== true || state.completed === true || state.paused === true
        || state.auto !== true || !state.card) return;
      const latest = lastUserText(agent) || state.goal || '';
      if (!latest) return;
      state.lastAutoRefreshKey = null;
      void autoRefreshFromUser(agent, state, latest).catch(() => {});
    } catch {
      // Best-effort only: the next user message still retries automatically.
    }
  }

  /** Record one external provider attempt with its normalized usage (if any). */
  function providerObserver(agent, mode, kind) {
    return (info) => {
      usageTracker.recordProviderCall(agent.id, {
        at: new Date().toISOString(),
        mode,
        kind,
        ok: info?.ok === true,
        cancelled: info?.cancelled === true,
        usage: info?.usage ?? null,
      });
    };
  }

  function toolResultText(result) {
    const content = result?.content;
    if (Array.isArray(content)) {
      const text = content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
      if (text) return text;
    }
    if (result?.isError && result?.error?.message) return String(result.error.message);
    return '';
  }

  function toolCallKey(name, args) {
    let raw;
    try {
      raw = JSON.stringify(args ?? null);
    } catch {
      raw = String(args);
    }
    return createHash('sha256').update(`${name}\0${raw}`).digest('hex').slice(0, 20);
  }

  /** Seq of the finalized tool/result event for a call, for evidence-node protection. */
  function latestToolResultSeq(session, callId) {
    if (!session || typeof session.eventAt !== 'function') return null;
    const seq = Number(session.seq);
    if (!Number.isSafeInteger(seq) || seq <= 0) return null;
    for (let i = seq - 1; i >= 0; i -= 1) {
      const event = session.eventAt(i);
      if (event?.type !== 'tool/result') continue;
      const id = event.data?.message?.toolCallId || event.data?.message?.source?.callId || event.data?.toolCallId;
      if (!callId || id === callId) return Number.isSafeInteger(event.seq) ? event.seq : i;
    }
    return null;
  }

  function getState(agent, { persistLoaded = true } = {}) {
    if (disposedIds.has(agent.id)) return null;
    if (states.has(agent.id)) return states.get(agent.id);
    let state = null;
    try {
      state = store.load(agent.id);
    } catch {
      state = null;
    }
    if (state) {
      state = migrateState(state);
      // Evidence journal is append-only and written per tool result; merge any
      // entries that postdate the last full state snapshot before use.
      try {
        mergeEvidenceLedger(state, store.loadEvidence(agent.id));
      } catch {
        // Journal is advisory on load; keep the last valid snapshot.
      }
      if (state.active && state.context?.owner === 'unknown') {
        state.context = detectContextOwner({ ctx, agent, preset: presetOf(agent), config });
      }
      if (persistLoaded) {
        states.set(agent.id, state);
        committed.set(agent.id, cloneJson(state));
      }
    }
    return state;
  }

  /**
   * Persist a post-event snapshot, then commit it to memory. Callers mutate the
   * live state object before calling save; if the append fails, the last
   * committed snapshot is restored in place so memory and disk do not diverge.
   */
  function save(agent, state, type, actor, summary, detail = {}) {
    if (disposedIds.has(agent.id)) throw new DirectionError('会话已释放，不能写入方向层状态');
    // V0.6: bind each direction checkpoint to the session seq at which it was
    // committed. Direction-aware forgetting protects every node after this seq
    // (the current phase) and only forgets completed phases before it.
    const CARD_BOUNDARY_TYPES = new Set(['direction/initial', 'direction/update', 'direction/auto-update', 'direction/override']);
    if (CARD_BOUNDARY_TYPES.has(type) && state.card) {
      const seq = Number.isSafeInteger(agent?.session?.seq) ? agent.session.seq : null;
      state.card.atSeq = seq ?? state.card.atSeq ?? null;
    }
    const previous = committed.get(agent.id);
    const next = cloneJson(state);
    let baseSeq = previous?.seq ?? 0;
    if (!previous) {
      // If memory was lost after a restart, continue the on-disk sequence
      // rather than restarting at 1 for an existing audit file.
      try {
        const disk = store.load(agent.id);
        if (disk && Number.isSafeInteger(disk.seq) && disk.seq > baseSeq) baseSeq = disk.seq;
      } catch {
        // Fall back to 0; append may still fail and roll back below.
      }
    }
    next.seq = baseSeq + 1;
    next.updatedAt = Date.now();
    let auditPath;
    try {
      auditPath = store.append(agent.id, {
        v: 1,
        seq: next.seq,
        at: new Date().toISOString(),
        type,
        actor,
        summary,
        detail,
        state: next,
      });
    } catch (error) {
      if (previous) {
        replaceInPlace(state, previous);
        states.set(agent.id, state);
      } else {
        states.delete(agent.id);
      }
      throw error;
    }
    replaceInPlace(state, next);
    states.set(agent.id, state);
    committed.set(agent.id, cloneJson(next));
    return auditPath;
  }

  /**
   * Dual-log safety: the DSH session surface is committed before the plugin
   * JSONL snapshot. Append a durable pending-intent record first so a failed
   * save is diagnosable and reconcilable instead of falsely claiming "unchanged".
   */
  function writeSurfaceIntent(agent, operation, detail = {}) {
    const intentId = `${operation}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      store.append(agent.id, {
        v: 1, seq: null, at: new Date().toISOString(),
        type: 'direction/surface-intent', actor: 'system',
        summary: `${operation} 的 surface 改写意图（待插件账本对账）`,
        detail: { intentId, operation, ...detail }, state: null,
      });
      lastSurfaceIntent.set(agent.id, intentId);
    } catch { /* best effort: caller still reports the honest failure */ }
    return intentId;
  }

  /** Mark a surface intent reconciled after the plugin snapshot commits. */
  function writeSurfaceReconciled(agent, intentId, detail = {}) {
    try {
      store.append(agent.id, {
        v: 1, seq: null, at: new Date().toISOString(),
        type: 'direction/surface-reconciled', actor: 'system',
        summary: 'surface 改写已与插件账本对账',
        detail: { intentId, ...detail }, state: null,
      });
    } catch { /* best effort */ }
    if (lastSurfaceIntent.get(agent.id) === intentId) lastSurfaceIntent.delete(agent.id);
  }

  /** Human- and model-visible explanation of one direction-layer intervention. */
  function interventionSummary(before, card, { kind, reason = '', trigger = '' } = {}) {
    const oldLead = before?.initialized ? before.leading_item : '（无）';
    const oldNext = before?.initialized ? before.next_verification_action : '（无）';
    return [
      `【方向层介入 · ${kind || '方向卡变化'}】`,
      `触发：${reason || card?.trigger?.reason || '—'}${trigger ? `（${trigger}）` : ''}`,
      `主项：${oldLead} → ${card?.leading_item || '—'}`,
      `下一步验证：${oldNext} → ${card?.next_verification_action || '—'}`,
      `当前卡 v${card?.version ?? '?'}；这是插件记录的方向状态变化，不是新的用户请求。`,
    ].join('\n');
  }

  function injectCard(agent, state, header = '') {
    try {
      const text = header ? `${header}\n\n${renderInjectedCard(state)}` : renderInjectedCard(state);
      agent.inject(makeUserMessage(text, 'direction-layer'));
      return true;
    } catch {
      return false;
    }
  }

  function steerModelUpdate(agent, state, reason, providerError = '') {
    agent.steer(makeUserMessage(buildRefreshRequestText(state, reason, providerError), 'direction-layer'));
  }

  function restoreAgent(agent, { inject = false } = {}) {
    if (states.has(agent.id)) return states.get(agent.id);
    const state = getState(agent, { persistLoaded: true });
    if (!state) return null;
    if (inject && state.active && state.card && !state.completed) {
      injectCard(agent, state, '【方向层恢复】会话恢复/插件重载后重新注入当前方向卡（不是新的方向更新）。');
    }
    return state;
  }

  // Restore state for live agents when the plugin loads/reloads mid-session.
  for (const agent of ctx.agents.list()) {
    try {
      disposedIds.delete(agent.id);
      restoreAgent(agent, { inject: true });
    } catch {
      // A broken audit file must not prevent the plugin from loading.
    }
  }

  ctx.on('agent/created', ({ agent }) => {
    try {
      // A new Agent may reuse a previously disposed Session ID.
      disposedIds.delete(agent.id);
      traceBySession.delete(agent.id);
      lastAssistantByAgent.delete(agent.id);
      for (const key of assistantTextByAttempt.keys()) {
        if (key.startsWith(`${agent.id}\0`)) assistantTextByAttempt.delete(key);
      }
      for (const key of completionGuardByTurn.keys()) {
        if (key.startsWith(`${agent.id}\0`)) completionGuardByTurn.delete(key);
      }
      restoreAgent(agent, { inject: true });
    } catch {
      // Hydration is best-effort; commands/tools will retry loading on demand.
    }
  });

  ctx.on('agent/disposed', ({ agent }) => {
    disposedIds.add(agent.id);
    states.delete(agent.id);
    committed.delete(agent.id);
    currentSteps.delete(agent.id);
    traceBySession.delete(agent.id);
    lastAssistantByAgent.delete(agent.id);
    for (const key of assistantTextByAttempt.keys()) {
      if (key.startsWith(`${agent.id}\0`)) assistantTextByAttempt.delete(key);
    }
    for (const key of completionGuardByTurn.keys()) {
      if (key.startsWith(`${agent.id}\0`)) completionGuardByTurn.delete(key);
    }
    // Persist any in-flight attempt as interrupted before dropping the cache;
    // a recreated Agent for the same session id will reload it from JSONL.
    recordInterruptedAttempts(agent.id);
    usageTracker.drop(agent.id);
    for (const key of reasoningByAttempt.keys()) {
      if (key.startsWith(`${agent.id}\0`)) reasoningByAttempt.delete(key);
    }
  });

  // A normal turn goes running → idle only after request-finish has been handled;
  // any attempt still pending at idle therefore ended without that event
  // (stream error, abort, or a failed attempt before settlement).
  ctx.on('agent/status', (payload) => {
    try {
      const agent = payload?.agent;
      if (!agent || payload?.status !== 'idle') return;
      recordInterruptedAttempts(agent.id);
    } catch {
      // Observability must never affect agent status handling.
    }
  });

  // Compaction survival is handled by the system-prompt `direction:policy`
  // section, which carries the current card (see buildPolicySection). DSH
  // captures that section at pre-step and rebuilds the system head from the
  // captured sections on pre-step compaction and overflow/`cut` retries, so no
  // session/event inject is needed. `agent.inject()` targets a later step and
  // would be hidden from a same-step retry; the previous microtask inject was
  // removed to avoid duplicate cards and stale rehydration.

  // Count streamed reasoning text per attempt (no text retained, only char and
  // heuristic token volume). Used as the thinking-token fallback when a
  // provider reports output tokens but not reasoningTokens.
  ctx.on('agent/assistant-stream', (payload) => {
    try {
      const agent = payload?.agent;
      const frame = payload?.frame;
      if (!agent || !frame) return;
      const key = `${agent.id}\0${frame.attemptId}`;
      if (frame.type === 'start') {
        // A new attempt means any older attempt still pending for this agent
        // never produced request-finish; flush it before tracking the new one.
        if (!pendingAttempts.has(key)) recordInterruptedAttempts(agent.id);
        pendingAttempts.set(key, {
          agentId: agent.id,
          attemptId: String(frame.attemptId ?? ''),
          turn: Number.isFinite(frame.turn) ? frame.turn : null,
          step: Number.isFinite(frame.step) ? frame.step : null,
          startedAt: Date.now(),
        });
        reasoningByAttempt.set(key, { chars: 0, estTokens: 0 });
        assistantTextByAttempt.set(key, {
          turn: Number.isFinite(frame.turn) ? frame.turn : null,
          text: '',
        });
        return;
      }
      if (frame.type === 'chunk' && frame.chunk?.type === 'text-delta' && typeof frame.chunk.text === 'string') {
        // Visible assistant text only (not reasoning). Keep just a bounded tail:
        // the completion/收尾 claim is normally at the end of the reply.
        const entry = assistantTextByAttempt.get(key) ?? { turn: null, text: '' };
        entry.text = `${entry.text}${frame.chunk.text}`.slice(-8000);
        assistantTextByAttempt.set(key, entry);
        return;
      }
      if (frame.type === 'chunk' && frame.chunk?.type === 'reasoning-delta' && typeof frame.chunk.text === 'string') {
        const entry = reasoningByAttempt.get(key) ?? { chars: 0, estTokens: 0 };
        entry.chars += frame.chunk.text.length;
        entry.estTokens += estimateTokens(frame.chunk.text);
        reasoningByAttempt.set(key, entry);
      }
    } catch {
      // Streaming telemetry is advisory only.
    }
  });

  // Record every finished model-request attempt (including failed/aborted
  // attempts and retries) for /direction usage. Must delegate via next() so we
  // never change retry routing. Usage is provider-reported; absent means unknown.
  ctx.on('agent/request-finish', async (payload, next) => {
    try {
      const agent = payload?.agent;
      if (agent) {
        const turn = Number.isFinite(payload.turn) ? payload.turn : null;
        const step = Number.isFinite(payload.step) ? payload.step : null;
        const usage = payload.usage ? normalizeUsage(payload.usage) : null;
        const rkey = `${agent.id}\0${payload.attemptId}`;
        // This attempt finished normally (even with an error/abort reason that
        // still reached request-finish); it is no longer a pending interruption.
        pendingAttempts.delete(rkey);
        const reasoning = reasoningByAttempt.get(rkey);
        reasoningByAttempt.delete(rkey);
        const assistantText = assistantTextByAttempt.get(rkey);
        assistantTextByAttempt.delete(rkey);
        if (turn !== null && assistantText) {
          lastAssistantByAgent.set(agent.id, { turn, text: assistantText.text || '', at: Date.now() });
        }
        usageTracker.recordAttempt(agent.id, {
          at: new Date().toISOString(),
          turn,
          step,
          attemptId: payload.attemptId ?? null,
          finish: payload.reason?.kind ?? 'unknown',
          startTime: payload.startTime ?? null,
          endTime: payload.endTime ?? null,
          durationMs: Number.isFinite(payload.startTime) && Number.isFinite(payload.endTime)
            ? Math.max(0, payload.endTime - payload.startTime)
            : null,
          usage,
          reasoningChars: reasoning?.chars ?? 0,
          reasoningEstTokens: reasoning?.estTokens || null,
        });
        if (turn !== null && step !== null) currentSteps.set(agent.id, { turn, step });
      }
    } catch {
      // Observability must never break model execution.
    }
    return next();
  }, { prepend: true });

  // Remember a short, redacted preview of recent tool CALLS (never outputs) so
  // an external planner can react to the user's input + command sequence at the
  // next macro checkpoint. This is an in-memory derived cache; it is persisted
  // only if a later state change saves the snapshot, and it never injects text
  // or changes direction by itself.
  // In parallel, record size/status/name of every finalized tool result for the
  // session usage report (the tool output text itself is never copied there).
  ctx.on('tools/result', (exec, result) => {
    try {
      const agent = exec.agent;
      if (!agent) return;
      let preview = '';
      let activityChars = 0;
      let activityEstTokens = 0;
      try {
        const step = currentSteps.get(agent.id) ?? { turn: null, step: null };
        const text = toolResultText(result);
        preview = summarizeToolCall(exec.name, exec.arguments);
        activityChars = text.length;
        activityEstTokens = estimateTokens(text);
        usageTracker.recordTool(agent.id, {
          at: new Date().toISOString(),
          turn: step.turn,
          step: step.step,
          callId: exec.callId ?? null,
          name: exec.name,
          isError: result?.isError === true,
          chars: activityChars,
          estTokens: activityEstTokens,
          preview,
          callKey: toolCallKey(exec.name, exec.arguments),
          nested: exec.parent !== undefined,
        });
      } catch {
        // Usage ledger is advisory.
      }
      const state = getState(agent);
      if (!state?.active) return;
      // Host-derived evidence ledger for the Promote gate. The model cannot
      // self-declare hard evidence: only actual successful tool results count.
      const args = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {};
      const command = typeof args.command === 'string' ? args.command : typeof args.cmd === 'string' ? args.cmd : '';
      const commandTool = COMMAND_TOOLS.has(exec.name);
      const outcome = shellOutcomeOf(result);
      const evidenceOk = result?.isError !== true && (!commandTool || (outcome.known && outcome.ok));
      const entry = recordHostEvidence(state, {
        tool: exec.name,
        callId: exec.callId ?? null,
        command,
        ok: evidenceOk,
        exit_code: outcome.exitCode ?? undefined,
        exit_known: commandTool ? outcome.known : true,
        outputText: toolResultText(result),
        at: Date.now(),
        sessionId: agent.id,
        seq: latestToolResultSeq(agent.session, exec.callId ?? null),
      });
      try {
        store.appendEvidence(agent.id, entry);
      } catch {
        // Journal failure falls back to a full state snapshot so evidence is
        // still durable before the next command can promote on it.
        save(agent, state, 'direction/evidence-fallback', 'system', '证据账本落盘回退', { evidenceId: entry.id });
      }
      if (result?.isError !== true) {
        const changed = extractWrittenPaths(exec.name, args);
        if (changed.length) {
          const staleArtifacts = markArtifactsStale(state, changed, Date.now());
          if (staleArtifacts.length) {
            save(agent, state, 'memory/artifact-stale', 'system', `工作区写入使 ${staleArtifacts.length} 项 artifact 失效`, {
              artifactIds: staleArtifacts.map((a) => a.id), paths: changed,
            });
          }
        }
      }
      if (!preview) return;
      const list = Array.isArray(state.recentToolActivity) ? state.recentToolActivity : [];
      list.push({
        name: exec.name,
        ok: result?.isError !== true,
        args: preview,
        chars: activityChars,
        estTokens: activityEstTokens,
        at: Date.now(),
      });
      state.recentToolActivity = list.slice(-10);
    } catch {
      // Tool activity is advisory; it must never break tool execution.
    }
  });

  /**
   * Automatic external refresh triggered by a new real user message while the
   * session is in the click-to-start "direction" preset. It is a single macro
   * call per user message, never per tool call, and counts as a user update.
   */
  async function autoRefreshFromUser(agent, state, latestUserInput, signal, latestKey = '') {
    if (disposedIds.has(agent.id)) return false;
    if (!state.active || state.paused || state.completed || state.auto !== true || !state.card) return false;
    // One macro attempt per user message (not per tool step). The key is the
    // message id when available, so repeating identical text later still works.
    const key = latestKey || latestUserInput;
    if (state.lastAutoRefreshKey === key) return false;
    if (config.autoRefreshOnUserInput === false) {
      state.lastAutoRefreshKey = key;
      return false;
    }
    state.lastAutoRefreshKey = key;
    const setup = activeProviderSetup();
    if (!setup.configured) {
      const why = setup.status === 'misconfigured'
        ? `外部思考提供方尚未就绪：${clipText(setup.reason, 160)}`
        : '未配置外部思考 API（providerBaseUrl / providerModel）';
      const next = setup.keyMode === 'window' && setup.reason?.includes('API key')
        ? '请点标题栏右上角「方向层」胶囊展开面板输入本窗口 key（仅本次窗口内存），下一条用户消息会自动重试；'
        : '可用 /direction refresh 请求主模型刷新，或配置提供方后重试。';
      addTrace(agent.id, {
        kind: 'auto-skip',
        tone: 'warn',
        text: `自动刷新跳过：${why}；当前方向卡继续有效，主模型按现有方向工作。${next}`,
      });
      return false;
    }
    addTrace(agent.id, {
      kind: 'auto-progress',
      tone: 'info',
      text: '外部思考提供方正在分析新的用户输入与最近工具活动（自动刷新；不占用主模型 direction_propose 次数）…',
    });
    const attemptId = nextProviderAttempt(agent.id);
    const versionBefore = state.card?.version ?? null;
    // A failure from an older in-flight auto refresh must not overwrite a newer
    // successful refresh / override / pause / completion. Guard both success and
    // failure by a dedicated provider generation, NOT state.seq (an older
    // failure writing provider/error would bump seq and swallow newer success).
    const staleFailure = () => !state.active || state.paused || state.completed
      || (state.card?.version ?? null) !== versionBefore || !isLatestProviderAttempt(agent.id, attemptId);
    const failAuto = (error) => {
      if (staleFailure()) {
        addTrace(agent.id, {
          kind: 'auto-error-stale',
          tone: 'warn',
          text: `外部思考提供方旧请求失败（已过期，已忽略）：${clipText(messageOf(error), 200)}；较新的方向更新或状态保持不变。`,
        });
        return false;
      }
      state.providerStatus = 'error';
      state.providerError = messageOf(error);
      if (!state.card?.initialized) state.degraded = true;
      try {
        save(agent, state, 'provider/error', 'auto', messageOf(error), { reason: 'auto refresh on user input', fallbackRequested: false, providerAttemptId: attemptId });
      } catch {
        // Best-effort auto update: keep the existing card and let the task run.
      }
      addTrace(agent.id, { kind: 'auto-error', tone: 'error', text: `外部思考提供方失败：${clipText(messageOf(error), 200)}；旧方向卡继续有效。` });
      return false;
    };
    let raw;
    try {
      const providerResult = await callDirectionProvider(config, setup, buildProviderInput(state, {
        reason: '用户新输入触发自动方向刷新',
        triggerCode: 'requirement_change',
        cwd: agent.session?.header?.cwd ?? null,
        latestUserInput,
      }), signal, providerObserver(agent, 'auto', 'refresh'));
      raw = providerResult.proposal;
    } catch (error) {
      clearAutoProgress(agent.id);
      if (disposedIds.has(agent.id)) return false;
      if (error instanceof ProviderCancelledError || signal?.aborted) throw new ProviderCancelledError('已取消自动方向刷新');
      return failAuto(error);
    }
    clearAutoProgress(agent.id);
    if (disposedIds.has(agent.id)) return false;
    if (signal?.aborted) throw new ProviderCancelledError('已取消自动方向刷新');
    if (!state.active || state.paused || state.completed || (state.card?.version ?? null) !== versionBefore || !isLatestProviderAttempt(agent.id, attemptId)) return false;
    try {
      const proposal = normalizeProposal(raw, { source: 'external' });
      const before = state.card;
      const applied = applyProposal(state, proposal, {
        source: 'external',
        actor: 'auto',
        triggerCode: 'requirement_change',
        reason: '用户新输入触发自动方向刷新',
        at: Date.now(),
        config,
      });
      state.providerStatus = 'ok';
      state.providerError = null;
      state.degraded = false;
      state.pendingUserRefresh = false;
      // A starter/placeholder card (e.g. first message before the window key was
      // entered) becomes a real initial card here, so record it as such instead
      // of pretending an existing initialized card was refreshed.
      save(agent, state, applied.initial ? 'direction/initial' : 'direction/auto-update', 'auto', `自动方向刷新：${latestUserInput.slice(0, 80)}`, {
        before,
        after: applied.card,
        updateIndex: applied.updateIndex,
        latestUserInput: latestUserInput.slice(0, 500),
      });
      return true;
    } catch (error) {
      if (disposedIds.has(agent.id)) return false;
      return failAuto(error);
    }
  }

  // Click-to-start auto mode: when the Agent is composed under the `direction`
  // preset, the first real user message creates the layer and injects the first
  // direction card into that same step; later real user messages trigger one
  // external-planner refresh when the provider is configured. Manual /direction
  // pause/override/off still applies, and /direction off suppresses auto-start.
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    if (decision.kind !== 'enter') return decision;
    try {
      const agent = payload.agent;
      if (!isAutoPreset(agent)) return decision;
      const origin = agent.session?.header?.origin;
      if (origin === 'subagent' || origin === 'side') return decision;
      const realUserMessages = decision.messages.filter((m) => m.role === 'user' && m.source?.kind === 'user' && messageText(m));
      if (realUserMessages.length === 0) return decision;
      const latestMessage = realUserMessages[realUserMessages.length - 1];
      const latest = messageText(latestMessage).slice(0, 4000);
      const latestKey = typeof latestMessage.id === 'string' && latestMessage.id ? latestMessage.id : latest;
      let state = getState(agent);
      if (state?.autoDisabled === true) return decision;

      if (!state || !state.active) {
        const result = await activate(agent, {
          mode: undefined,
          goal: latest,
          steerGoal: false,
          signal: payload.signal,
          deliverCard: false,
          auto: true,
        });
        state = result.state;
        // The first real user message is consumed by activation (and may have
        // produced a starter/initial card). Mark it by message identity so the
        // next message with identical text still triggers its own auto refresh.
        state.lastAutoRefreshKey = latestKey;
        // DSH assembles the system prompt BEFORE dispatching agent/pre-step, so
        // the first step's system prompt was assembled while the layer was still
        // inactive. Carry the full policy in this injected message so the first
        // step sees the same rules as later steps (which get the system section).
        const firstStepPolicy = buildPolicySection(state, config);
        const firstStepBrief = renderBriefBlock(state);
        const startHeader = interventionSummary(null, state.card, {
          kind: '自动启动（方向模式）',
          reason: `首条真实用户消息：${latest.slice(0, 80)}`,
          trigger: 'start',
        });
        return {
          ...decision,
          messages: [
            ...decision.messages,
            makeUserMessage(`${startHeader}\n\n${firstStepPolicy}${firstStepBrief ? `\n\n${firstStepBrief}` : ''}\n（方向模式自动启动；首步系统提示在自动启动前已组装，故在此附上完整方向策略与当前方向卡；卡只出现一次）`, 'direction-layer'),
          ],
        };
      }

      if (state.active && state.auto === true && !state.paused && !state.completed
        && Boolean(state.card) && latest
        && state.lastAutoRefreshKey !== latestKey) {
        const beforeCard = state.card;
        const refreshed = await autoRefreshFromUser(agent, state, latest, payload.signal, latestKey);
        if (refreshed) {
          const refreshHeader = interventionSummary(beforeCard, state.card, {
            kind: '自动刷新（方向模式）',
            reason: `新的真实用户消息：${latest.slice(0, 80)}`,
            trigger: 'requirement_change',
          });
          return {
            ...decision,
            messages: [
              ...decision.messages,
              makeUserMessage(`${refreshHeader}\n\n${renderInjectedCard(state)}\n（用户新输入后由外部思考提供方自动刷新方向卡；请在紧接着的可见回复中告知用户这次介入）`, 'direction-layer'),
            ],
          };
        }
      }
      return decision;
    } catch {
      // Automatic direction work is best-effort: cancellation/provider/disk
      // issues must never prevent the user's task from running.
      return decision;
    }
  });

  /** Does a recent surface node already carry this exact brief fingerprint? */
  function surfaceHasBriefFingerprint(session, fingerprint, windowNodes = Infinity) {
    try {
      const nodes = Array.from(session?.surface?.nodes || []);
      const marker = `fingerprint="${fingerprint}"`;
      const start = Number.isFinite(windowNodes) ? Math.max(0, nodes.length - windowNodes) : 0;
      for (let i = nodes.length - 1; i >= start; i -= 1) {
        const event = typeof session.eventAt === 'function' ? session.eventAt(nodes[i]) : null;
        if (event && JSON.stringify(event.data ?? event).includes(marker)) return true;
      }
    } catch { /* best effort */ }
    return false;
  }

  // V0.6 P0-2 tool-output Prune (EXECUTION-PLAN §12.6). Registered BEFORE the
  // forget handler so the cheap per-result pass runs first at each step; the
  // forget planner re-reads the surface afterwards and sees the shortened
  // outputs. Shares the amortization gate (lib/amortization.js) with forget.
  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      const agent = payload?.agent;
      if (!agent || !isAutoPreset(agent)) return next();
      const state = states.get(agent.id) ?? getState(agent);
      if (!state?.active || state.paused || state.completed) return next();
      if (!config.contextPruneEnabled || config.contextOwner === 'existing') return next();
      const turn = Number.isFinite(payload?.turn) ? payload.turn : null;
      const step = Number.isFinite(payload?.step) ? payload.step : null;
      if (turn !== null && step !== null && state.context?.lastPruneTurn === turn && Number.isFinite(state.context?.lastPruneStep)) {
        if (step - state.context.lastPruneStep < config.contextPruneMinStepGap) return next();
      }
      await performPrune(agent, state, {
        reason: '方向层工具输出修剪（超大结果 head/tail 截断，原文保留于会话日志可回放）',
        actor: 'system',
        turn,
        step,
        trigger: 'content_threshold',
      });
    } catch (error) {
      try {
        addTrace(payload?.agent?.id, {
          kind: 'context-prune-failed',
          tone: 'warn',
          text: `工具输出修剪失败：${clipText(messageOf(error), 200)}；surface 可能已改写而插件账本未提交（intent ${lastSurfaceIntent.get(payload?.agent?.id) || 'none'}），会话未回滚`,
        });
      } catch { /* best effort */ }
    }
    return next();
  });

  // V0.6 direction-aware context governance. Runs before the step's request:
  // only completed phases may be forgotten, current phase/tail/evidence are
  // protected, and the whole span is replaced in one tombstone batch. The
  // registered order is after the auto-start handler: auto-start awaits next()
  // before activating, so the first user step remains untouched.
  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      const agent = payload?.agent;
      if (!agent || !isAutoPreset(agent)) return next();
      const state = states.get(agent.id) ?? getState(agent);
      if (!state?.active || state.paused || state.completed) return next();
      if (!config.contextForgetEnabled || config.contextOwner === 'existing') return next();
      const turn = Number.isFinite(payload?.turn) ? payload.turn : null;
      const step = Number.isFinite(payload?.step) ? payload.step : null;
      if (turn !== null && step !== null && state.context?.lastForgetTurn === turn && Number.isFinite(state.context?.lastForgetStep)) {
        if (step - state.context.lastForgetStep < config.contextForgetMinStepGap) return next();
      }
      const outcome = await performForget(agent, state, {
        reason: `方向感知批量主动遗忘（方向卡 v${state.card?.version ?? '?'} 的已完成阶段；缓存感知 tail-first）`,
        actor: 'system',
        mode: 'auto',
        turn,
        step,
        // This path is a content-accumulation threshold, not a context-window
        // pressure check. Keep the audit distinction from engine pressure.
        trigger: 'content_threshold',
      });
      if (outcome?.skipped) {
        // Skipped decisions are sampled inside performForget (rate-limited);
        // below-threshold samples explain why no forget event occurred.
      }
    } catch (error) {
      try {
        addTrace(payload?.agent?.id, {
          kind: 'context-forget-failed',
          tone: 'warn',
          text: `自动上下文遗忘失败：${clipText(messageOf(error), 200)}；surface 可能已改写而插件账本未提交（intent ${lastSurfaceIntent.get(payload?.agent?.id) || 'none'}），会话未回滚`,
        });
      } catch { /* best effort */ }
    }
    return next();
  });

  // V0.6 tail brief injection: the mutable canonical brief is not part of the
  // system prompt. When it changed and no recent surface node (tool result,
  // direction message, tombstone checkpoint, command output) carries the current
  // fingerprint, append it as a trailing plugin message.
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    if (decision.kind !== 'enter') return decision;
    try {
      const agent = payload?.agent;
      if (!agent || !isAutoPreset(agent)) return decision;
      const origin = agent.session?.header?.origin;
      if (origin === 'subagent' || origin === 'side') return decision;
      const state = states.get(agent.id) ?? getState(agent);
      if (!state?.active || state.paused) return decision;
      if (!hasBriefContent(state)) return decision;
      if (surfaceHasBriefFingerprint(agent.session, briefFingerprint(state))) return decision;
      const msg = renderDirectionBriefMessage(state);
      if (!msg) return decision;
      return { ...decision, messages: [...decision.messages, makeUserMessage(msg, 'direction-layer')] };
    } catch {
      return decision;
    }
  });

  // Soft completion gate. DSH has no pre-final hook; `agent/turn-stopping` is
  // the supported way to object to a turn closing. If the last finalized
  // assistant reply looks like a completion claim while an initialized layer is
  // still open, steer one extra step with a completion reminder. If the model
  // ends again without calling direction_complete, persist a visible bypass
  // marker instead of looping or pretending the check passed.
  ctx.on('agent/turn-stopping', async (payload) => {
    try {
      const agent = payload?.agent;
      const turn = Number.isFinite(payload?.turn) ? payload.turn : null;
      if (!agent || turn === null) return;
      const agentState = states.get(agent.id) ?? getState(agent);
      const key = `${agent.id}\0${turn}`;
      if (!agentState?.active || agentState.paused || agentState.completed || !agentState.card?.initialized) {
        completionGuardByTurn.delete(key);
        return;
      }
      const last = lastAssistantByAgent.get(agent.id);
      if (!last || last.turn !== turn) return;
      const guard = completionGuardByTurn.get(key) ?? { nudged: false, bypassed: false };
      if (!guard.nudged) {
        if (!looksLikeCompletionClaim(last.text)) return;
        guard.nudged = true;
        completionGuardByTurn.set(key, guard);
        addTrace(agent.id, {
          kind: 'completion-nudge',
          tone: 'warn',
          text: `检测到收尾/完成声明但尚未调用 direction_complete；已在本轮结束前注入一次完成检查提醒（turn ${turn}）。`,
        });
        if (typeof agent.steer === 'function') {
          try {
            agent.steer(makeUserMessage(buildCompletionReminder(agentState), 'direction-layer'));
            return;
          } catch {
            // Fall through and record the bypass (cannot steer a reminder).
          }
        }
        guard.bypassed = true;
        completionGuardByTurn.set(key, guard);
        recordCompletionBypass(agent, agentState, turn, 'claimed_without_check_no_steer');
        return;
      }
      if (!guard.bypassed) {
        guard.bypassed = true;
        completionGuardByTurn.set(key, guard);
        // Recheck the final reply: a model that retracts its claim and keeps
        // working ("尚未完成，我继续排查") is not a bypass of the completion
        // check, even though it was nudged earlier in the same turn.
        const stillClaiming = looksLikeCompletionClaim(last.text);
        recordCompletionBypass(agent, agentState, turn,
          stillClaiming ? 'claimed_without_check_after_nudge' : 'unfinished_after_nudge');
      }
    } catch {
      // Soft gate only; it must never break turn teardown.
    }
  });

  /**
   * Start or activate a direction layer for an existing goal. Returns display
   * text and whether a model turn was requested.
   */
  async function activate(agent, { mode, goal, steerGoal, signal, deliverCard = true, auto = false }) {
    const at = Date.now();
    const safeMode = normalizeMode(mode) || detectMode(goal);
    const state = newState({ sessionId: agent.id, mode: safeMode, goal, at, config });
    state.auto = auto === true;
    state.autoDisabled = false;
    state.providerStatus = 'not_configured';
    state.context = detectContextOwner({ ctx, agent, preset: presetOf(agent), config });
    let providerError = '';
    let externalUsed = false;

    const setup = activeProviderSetup();
    if (setup.configured) {
      try {
        const providerResult = await callDirectionProvider(
          config,
          setup,
          buildProviderInput(state, {
            reason: '为用户启动的方向层生成初始方向卡',
            triggerCode: 'start',
            cwd: agent.session?.header?.cwd ?? null,
            latestUserInput: goal,
          }),
          signal,
          providerObserver(agent, auto ? 'auto' : 'manual', 'initial'),
        );
        const raw = providerResult.proposal;
        if (signal?.aborted) throw new ProviderCancelledError('已取消方向启动；未建立方向层');
        if (disposedIds.has(agent.id)) throw new DirectionError('会话已释放；已取消方向启动');
        const proposal = normalizeProposal(raw, { source: 'external' });
        applyProposal(state, proposal, {
          source: 'external',
          actor: 'user',
          triggerCode: 'start',
          reason: '用户启动方向层；外部思考提供方给出初始方向',
          at,
          config,
        });
        state.providerStatus = 'ok';
        state.providerError = null;
        state.degraded = false;
        externalUsed = true;
      } catch (error) {
        if (disposedIds.has(agent.id)) throw new DirectionError('会话已释放；已取消方向启动');
        if (error instanceof ProviderCancelledError || signal?.aborted) {
          // A cancelled command must not create state, inject a card or steer a turn.
          throw new ProviderCancelledError('已取消方向启动；未建立方向层');
        }
        providerError = messageOf(error);
        state.providerStatus = 'error';
        state.providerError = providerError;
        state.degraded = true;
      }
    }

    if (!externalUsed) {
      createStarterCard(state, at);
      if (setup.status === 'misconfigured' && state.providerStatus !== 'error') {
        providerError = setup.reason;
        state.providerStatus = 'misconfigured';
        state.providerError = providerError;
        state.degraded = true;
      } else if (state.providerStatus !== 'error') {
        state.providerStatus = 'not_configured';
        state.providerError = null;
        state.degraded = false;
      }
    }

    if (signal?.aborted) throw new ProviderCancelledError('已取消方向启动；未建立方向层');
    if (disposedIds.has(agent.id)) throw new DirectionError('会话已释放；已取消方向启动');
    save(agent, state, 'started', 'user', `mode=${state.mode}; source=${state.card.source}${state.auto ? '; auto' : ''}`, {
      mode: state.mode,
      goal,
      source: state.card.source,
      auto: state.auto,
      providerError: providerError || null,
    });

    const injected = deliverCard
      ? injectCard(agent, state, interventionSummary(null, state.card, {
        kind: '启动方向层',
        reason: '用户启用方向层',
        trigger: 'start',
      }))
      : true;
    let steered = false;
    if (steerGoal) {
      try {
        agent.steer(makeUserMessage(goal, 'user'));
        steered = true;
      } catch (error) {
        return {
          state,
          text: `${renderShow(state, { auditPath: store.dataPathFor(agent.id), config, preset: presetOf(agent) })}\n\n方向层已建立，但无法提交目标：${messageOf(error)}。请直接发送任务目标或重新 /direction start。`,
          warning: messageOf(error),
        };
      }
    }

    const notes = [];
    if (externalUsed) notes.push('初始方向卡来自外部思考提供方。');
    else if (state.providerStatus === 'error') notes.push(`外部方向提供方失败，已降级为主模型提出方向：${providerError}`);
    else if (state.providerStatus === 'misconfigured') notes.push(`外部方向提供方配置不完整，已回退为主模型提出方向：${providerError}`);
    else notes.push('未配置外部方向提供方：主模型将在本轮通过 direction_propose(reason_code="start") 提出初始方向。');
    if (!injected) notes.push('方向卡注入失败；它会在下次 prompt 组装/压缩恢复时重试。');
    if (steerGoal) notes.push(steered ? '目标已作为用户消息提交给主模型。' : '目标提交失败。');
    else if (agent.status === 'idle') notes.push('当前 Agent 空闲：/direction on 不会主动唤醒模型；方向卡将在你发送下一条消息后的模型步骤生效。若要立即开始，请用 /direction start [mode] <goal>。');
    else notes.push('当前 Agent 运行中：方向卡会在下一个模型步骤生效。');

    return {
      state,
      text: `【方向层已启用】\n${notes.join('\n')}\n\n${renderShow(state, { auditPath: store.dataPathFor(agent.id), config, preset: presetOf(agent) })}`,
      warning: providerError || undefined,
    };
  }

  /** Count surface event kinds for human/model-visible tombstone summaries. */
  function forgottenKinds(session, seqs) {
    const kinds = {};
    for (const seq of seqs || []) {
      let type = 'history';
      try { type = session.eventAt(seq)?.type || 'history'; } catch { /* ignore */ }
      const kind = type === 'tool/result' ? 'tool_outputs'
        : type === 'assistant/message' ? 'assistant_turns'
          : type === 'user/message' ? 'user_messages'
            : 'history_nodes';
      kinds[kind] = (kinds[kind] || 0) + 1;
    }
    return kinds;
  }

  /** Validate a caller-selected surface span (used by compactRegion/compactNow). */
  async function explicitForgetPlan(agent, { start, end, state = null, automatic = false } = {}) {
    const helpers = await loadDshHelpers();
    const nodes = Array.from(agent?.session?.surface?.nodes || []);
    const startIdx = nodes.indexOf(start);
    const endIdx = nodes.indexOf(end);
    if (startIdx < 0 || endIdx < 0 || startIdx > endIdx) throw new DirectionError('指定的遗忘范围不在当前 surface 上，或起止顺序无效');
    if (startIdx === 0) {
      const head = agent.session.eventAt?.(nodes[0]);
      if (head?.type === 'system/message') throw new DirectionError('不能把受保护的系统头纳入遗忘范围');
    }
    if (!helpers.toolPairingBalancedBefore(agent.session, start) || !helpers.toolPairingBalancedAfter(agent.session, end)) {
      throw new DirectionError('指定的遗忘范围会切断 tool 调用/结果配对');
    }
    const shadowedSeqs = nodes.slice(startIdx, endIdx + 1);
    if (automatic) {
      const guard = explicitRangeGuard(agent.session, state ?? (states.get(agent.id) ?? getState(agent)), { shadowedSeqs });
      if (!guard.ok) {
        const error = new DirectionError(`自动显式范围遗忘被方向保护拒绝：${guard.reason}`);
        error.guardReason = guard.reason;
        throw error;
      }
    }
    return { start, end, startIdx, endIdx, shadowedSeqs };
  }

  /**
   * V0.6 P0-2 tool-output Prune: plan with the shared policy/gate, execute via
   * the official compaction/prune protocol, audit as `context/prune`. Skipped
   * decisions update state.context.lastPruneDecision in memory only (planner
   * denials are cheap and self-explaining; full sampling lives on forget).
   */
  async function performPrune(agent, state, {
    reason = '工具输出修剪', actor = 'system', turn = null, step = null, trigger = 'content_threshold',
  } = {}) {
    if (!agent?.session?.surface) return { skipped: true, reason: 'no_surface' };
    if (hasActiveCompaction(agent.session)) return { skipped: true, reason: 'compaction_active' };
    const plan = planToolOutputPrune(agent.session, {
      triggerChars: config.contextPruneTriggerChars,
      maxCharsPerResult: config.contextPruneMaxCharsPerResult,
      headChars: config.contextPruneHeadChars,
      tailChars: config.contextPruneTailChars,
      keepLastN: config.contextPruneKeepLastN,
      excludeTools: config.contextPruneExcludeTools,
      factor: config.contextPruneAmortizationFactor,
    });
    if (!plan.allow || !plan.plan) {
      state.context = {
        ...(state.context || {}),
        lastPruneDecision: {
          at: Date.now(), allow: false, reason: plan.reason, trigger, turn, step,
          protectedCounts: plan.protectedCounts ?? null,
          diagnostics: plan.diagnostics ?? null,
        },
      };
      // Real-session observability (EXECUTION-PLAN §12.6 validation): planner
      // denials are normally memory-only, which leaves a non-triggering run
      // unattributable. Persist a rate-limited skip record whenever the denial
      // fingerprint (reason + gate ratio) changes, so the debugging ladder
      // (trigger → candidate length → exclusions → extraction) reads straight
      // off the audit instead of requiring a rerun with new instrumentation.
      const skipFingerprint = `${plan.reason}|${plan.diagnostics?.gate?.ratio ?? ''}`;
      if (state.context.lastPruneSkipAudit !== skipFingerprint) {
        state.context.lastPruneSkipAudit = skipFingerprint;
        try {
          save(agent, state, 'context/prune-skipped', actor,
            `工具输出修剪未触发：${plan.reason}`,
            {
              trigger, turn, step, planReason: plan.reason,
              protectedCounts: plan.protectedCounts ?? null,
              diagnostics: plan.diagnostics ?? null,
            });
        } catch { /* audit persistence must never block the step */ }
      }
      return { skipped: true, plan };
    }
    const pruneIntentId = writeSurfaceIntent(agent, 'prune', {
      trigger, turn, step, reason, prunedSeqs: plan.plan.pruned.map((p) => p.seq),
    });
    const estimateMessage = typeof ctx?.tokenMeter?.estimateMessage === 'function'
      ? (message) => ctx.tokenMeter.estimateMessage(message)
      : undefined;
    const result = await executeToolOutputPrune(agent, plan.plan, {
      reason, actor, ...(estimateMessage ? { estimateMessage } : {}),
    });
    state.context = {
      ...(state.context || {}),
      lastPruneDecision: {
        at: Date.now(), allow: true, reason: 'ok', trigger, turn, step,
        prunedCount: result.pruned.length, failedCount: result.failed.length,
        charsRemoved: result.charsRemoved, partial: result.partial,
        gate: plan.diagnostics?.gate ?? null,
      },
      ...(result.pruned.length ? {
        lastPruneTurn: Number.isFinite(turn) ? turn : null,
        lastPruneStep: Number.isFinite(step) ? step : null,
      } : {}),
    };
    save(agent, state, 'context/prune', actor,
      `工具输出修剪 ${result.pruned.length} 个节点，释放 ${result.charsRemoved} 字符${result.failed.length ? `（失败 ${result.failed.length}，下轮重试）` : ''}`,
      {
        trigger, turn, step, reason,
        pruned: result.pruned, failed: result.failed,
        charsRemoved: result.charsRemoved, partial: result.partial,
        releasedTokens: plan.plan.releasedTokens,
        cacheRewriteTokens: plan.plan.cacheRewriteTokens,
        gate: plan.diagnostics?.gate ?? null,
        protectedCounts: plan.protectedCounts ?? null,
      });
    writeSurfaceReconciled(agent, pruneIntentId, {
      pruned: result.pruned.length, failed: result.failed.length,
      charsRemoved: result.charsRemoved,
    });
    if (result.pruned.length) {
      addTrace(agent.id, {
        kind: 'context-prune',
        tone: 'info',
        text: `工具输出修剪：${result.pruned.length} 个超大结果已截断（释放约 ${result.charsRemoved} 字符）${result.failed.length ? `，${result.failed.length} 个失败将下轮重试` : ''}`,
      });
    }
    return { skipped: false, result };
  }

  /**
   * Direction-layer owned forget path. Automatic mode uses the direction-aware
   * planner; manual commands keep an explicit user override. Returns
   * `{ skipped: true, evaluation }` when automatic policy declines.
   */
  async function performForget(agent, state, {
    reason = '主动遗忘旧上下文', actor = 'user', mode = 'idle', turn = null, step = null,
    trigger = 'user', range = null, thresholdChars = undefined, maximize = false, sourceCommandId = undefined,
  } = {}) {
    if (config.contextOwner === 'existing') {
      throw new DirectionError('contextOwner=existing：上下文由现有压缩后端管理，方向层不执行遗忘');
    }
    if (!agent?.session?.surface) throw new DirectionError('当前会话没有可用的上下文 surface；无法执行遗忘');
    if (state.memory?.artifacts?.some((a) => a.status === 'active' || a.status === 'unresolved')) {
      // A check before forgetting: artifacts can be re-read later, but stale
      // required artifacts already block done_ready and stay visible in state.
      validateArtifacts(state, {
        hashOf: (path) => {
          const cwd = agent.session?.header?.cwd || process.cwd();
          const full = resolve(cwd, path);
          if (!existsSync(full)) throw new Error('artifact missing');
          return createHash('sha256').update(readFileSync(full)).digest('hex');
        },
        at: Date.now(),
      });
    }
    let plan = null;
    let evaluation = null;
    if (range) {
      try {
        plan = await explicitForgetPlan(agent, {
          ...range, state, automatic: trigger === 'compact-region',
        });
      } catch (error) {
        if (trigger === 'compact-region' && error?.guardReason) {
          return { skipped: true, reason: 'direction_protection_denied', detail: error.message, guardReason: error.guardReason };
        }
        throw error;
      }
    } else if (mode === 'auto') {
      const helpers = await loadDshHelpers();
      const threshold = Number.isFinite(Number(thresholdChars))
        ? Math.max(0, Number(thresholdChars))
        : config.contextForgetThresholdChars;
      evaluation = planDirectedForget(agent.session, state, {
        retainTailNodes: config.contextRetainTailNodes,
        thresholdChars: threshold,
        cacheBlockTokens: config.contextForgetCacheBlockTokens,
        stablePrefix: true,
        maximize,
        helpers,
      });
      if (!evaluation.allow || !evaluation.plan) {
        const decisionAt = Date.now();
        state.context = {
          ...(state.context || {}),
          lastForgetDecision: {
            at: decisionAt, mode: 'auto', trigger, allow: false, reason: evaluation.reason,
            blockers: evaluation.blockers || [], directionVersion: evaluation.directionVersion ?? null,
            reclaimChars: evaluation.reclaimChars ?? null, requiredChars: evaluation.requiredChars ?? threshold,
            rules: evaluation.rules || [],
          },
        };
        // Rate-limited audit sample: a run with 0 forget events must be able
        // to distinguish "planner never saw a candidate" (e.g. no phase
        // boundary / protected evidence) from "candidate was N chars short".
        // The full lastForgetDecision still updates in memory every step.
        try {
          const previousAudit = state.context.lastForgetDecisionAudit;
          if (shouldRecordForgetDecision(previousAudit, evaluation, { turn })) {
            const candidateChars = Number.isFinite(evaluation.reclaimChars)
              ? evaluation.reclaimChars
              : (Number.isFinite(evaluation.availableChars) ? evaluation.availableChars : null);
            const requiredChars = Number.isFinite(evaluation.requiredChars) ? evaluation.requiredChars : null;
            const protectedEvidenceCount = Array.isArray(evaluation.protectedEvidence) ? evaluation.protectedEvidence.length : 0;
            let pruneHandledCount = null;
            try { pruneHandledCount = pruneHandledSeqs(agent.session).length; } catch { /* observability only */ }
            state.context = {
              ...state.context,
              lastForgetDecisionAudit: {
                at: decisionAt, turn, step, reason: evaluation.reason, trigger,
                candidateChars, requiredChars, protectedEvidenceCount, pruneHandledCount,
              },
            };
            save(agent, state, 'context/forget-decision', 'system',
              `未执行遗忘：${evaluation.reason}${candidateChars !== null && requiredChars !== null ? `（候选 ${candidateChars}/${requiredChars} 字符）` : ''}`,
              {
                trigger, mode: 'auto', turn, step, reason: evaluation.reason,
                candidateChars, requiredChars, protectedEvidenceCount, pruneHandledCount,
                blockers: evaluation.blockers || [], rules: evaluation.rules || [],
                directionVersion: evaluation.directionVersion ?? null, sampled: true,
              });
          }
        } catch {
          // Diagnostics sampling must never break task execution.
        }
        return { skipped: true, evaluation };
      }
      plan = evaluation.plan;
    } else {
      plan = await planForgetRange(agent.session, { retainTailNodes: config.contextRetainTailNodes });
      if (!plan) throw new DirectionError('没有可安全遗忘的已回答历史（需要保留最近 tail，且不能切断 tool 调用/结果配对）');
    }
    const kinds = forgottenKinds(agent.session, plan.shadowedSeqs);
    // Three-arm orthogonality observability (EXECUTION-PLAN §12.7): the forget
    // planner reads the post-prune surface, so its candidates are already
    // shrunk wherever the prune pre-step landed. Persist the handled set and
    // the overlap against this batch so PF < P + F can be attributed to
    // object overlap instead of mutual suppression.
    let pruneOverlap = null;
    try {
      const handledSeqs = pruneHandledSeqs(agent.session);
      if (handledSeqs.length) {
        const handledSet = new Set(handledSeqs);
        const overlapSeqs = plan.shadowedSeqs.filter((s) => handledSet.has(s));
        pruneOverlap = {
          handledSeqs,
          forgetCandidatesAfterPrune: [...plan.shadowedSeqs],
          overlapSeqs,
          overlapCount: overlapSeqs.length,
        };
      }
    } catch { /* observability must not break forget */ }
    const policy = evaluation ? {
      name: evaluation.policy,
      directionVersion: evaluation.directionVersion,
      phase: plan.phase || null,
      rules: evaluation.rules || [],
      protectedSeqs: evaluation.protectedSeqs || [],
      protectedReasons: evaluation.protectedReasons || {},
      cache: plan.cache || evaluation.cache || null,
    } : null;
    const previewChars = Number.isFinite(plan.shadowedChars) ? plan.shadowedChars : estimateShadowedChars(agent.session, plan.shadowedSeqs);
    const previewTokens = Number.isFinite(plan.shadowedTokens) ? plan.shadowedTokens : Math.ceil(previewChars / 4);
    const auditAt = Date.now();
    const auditBase = {
      kinds,
      summary: `forgot ${plan.shadowedSeqs.length} history nodes`,
      recoverableRefs: [`session log: ${store.dataPathFor(agent.id)}`],
      reason,
      actor,
      at: auditAt,
      policy: policy?.name || null,
      directionVersion: policy?.directionVersion ?? null,
      phase: policy?.phase || null,
      rules: policy?.rules || [],
      protectedSeqs: policy?.protectedSeqs || [],
      protectedReasons: policy?.protectedReasons || null,
      cache: policy?.cache || null,
    };
    // Render the post-forget canonical brief from a clone so the checkpoint
    // message already carries the refreshed long-term state (including the new
    // tombstone) without mutating live state before the durable commit.
    const preview = cloneJson(state);
    recordForget(preview, {
      ...auditBase,
      shadowedSeqs: plan.shadowedSeqs,
      shadowedChars: previewChars,
      shadowedTokens: previewTokens,
      compactionId: null,
    });
    const extraText = renderBriefBlock(preview);
    const forgetIntentId = writeSurfaceIntent(agent, 'forget', {
      reason, actor, mode, trigger, shadowedSeqs: plan.shadowedSeqs,
      previewChars, previewTokens, tombstonePayload: auditBase,
    });
    const result = await executeForgetRange(agent, {
      start: plan.start,
      end: plan.end,
      summary: '',
      reason,
      kinds,
      recoverableRefs: [`session log: ${store.dataPathFor(agent.id)}`],
      extraText,
      actor,
      mode,
      sourceCommandId,
    });
    // Pre-plan timing signals (G1 follow-up): computed strictly against the
    // event log before this transaction's compaction/start seq, so runtime
    // and offline replay share one definition (lib/forget-timing.js).
    let forgetTiming = null;
    try {
      forgetTiming = forgetTimingForSession(agent.session, result.shadowedSeqs, { planSeq: result.startSeq });
    } catch { /* observability only: never break forget */ }
    const tombstone = recordForget(state, {
      ...auditBase,
      shadowedSeqs: result.shadowedSeqs,
      shadowedChars: result.shadowedChars,
      shadowedTokens: result.shadowedTokenCount,
      compactionId: result.compactionId,
    });
    state.context = {
      ...(state.context || {}),
      lastForgetDecision: {
        at: auditAt, mode, trigger, allow: true, reason: 'ok',
        directionVersion: evaluation?.directionVersion ?? null, rules: evaluation?.rules || [],
      },
      ...(mode === 'auto' ? {
        lastForgetTurn: Number.isFinite(turn) ? turn : null,
        lastForgetStep: Number.isFinite(step) ? step : null,
      } : {}),
    };
    save(agent, state, 'context/forget', actor, `主动遗忘 ${plan.shadowedSeqs.length} 个历史节点：${reason}`, {
      tombstoneId: tombstone.id,
      compactionId: result.compactionId,
      shadowedSeqs: plan.shadowedSeqs.length,
      shadowedChars: result.shadowedChars,
      shadowedTokens: result.shadowedTokenCount,
      kinds,
      trigger,
      policy: policy?.name || null,
      directionVersion: policy?.directionVersion ?? null,
      phase: policy?.phase || null,
      rules: policy?.rules || [],
      protectedSeqs: policy?.protectedSeqs?.length ?? 0,
      cache: policy?.cache || null,
      pruneOverlap,
      readCount: forgetTiming ? forgetTiming.readCount.max : null,
      lastReferencedSeq: forgetTiming ? forgetTiming.lastReferencedSeq : null,
      timing: forgetTiming,
    });
    writeSurfaceReconciled(agent, forgetIntentId, {
      tombstoneId: tombstone.id, compactionId: result.compactionId,
    });
    return { tombstone, result, kinds, evaluation };
  }

  async function handleCommand(invocation) {
    const { agent } = invocation;
    const parsed = parseCommand(invocation.rawInput);
    let state = getState(agent);
    const preset = presetOf(agent);

    try {
      switch (parsed.kind) {
        case 'risk': {
          if (!state?.active) return { kind: 'error', text: '方向层未启用，无法设置风险等级' };
          const previous = state.riskTier;
          state.riskTier = parsed.riskTier;
          state.card = { ...state.card, risk_tier: parsed.riskTier };
          save(agent, state, 'direction/risk', 'user', `用户将风险等级设为 ${parsed.riskTier}`, {
            riskTier: parsed.riskTier, previous,
          });
          return { kind: 'success', text: `风险等级已由用户设为 ${parsed.riskTier}` };
        }
        case 'help':
          return { kind: 'success', text: USAGE };
        case 'show':
          return {
            kind: 'success',
            text: renderShow(state, {
              auditPath: state ? store.dataPathFor(agent.id) : undefined,
              config,
              preset,
            }),
          };
        case 'usage': {
          const summary = usageTracker.summary(agent.id);
          return {
            kind: 'success',
            text: renderUsageReport(summary, {
              state: state ?? null,
              usagePath: usageTracker.pathFor(agent.id),
              preset,
            }),
          };
        }
        case 'export':
          return {
            kind: 'success',
            text: state
              ? `审计文件：${store.dataPathFor(agent.id)}\n记录序号：${state.seq || 0}\n状态：${state.active ? (state.completed ? 'completed' : state.paused ? 'paused' : 'active') : 'off'}\n用量统计文件：${usageTracker.pathFor(agent.id)}`
              : `当前会话没有方向层记录；启用后才会创建方向审计文件。\n用量统计文件（如已有模型/工具活动）：${usageTracker.pathFor(agent.id)}`,
          };
        case 'memory':
          return {
            kind: 'success',
            text: state ? renderMemorySummary(state) : '当前会话未建立方向层；没有长期任务状态。',
          };
        case 'forget': {
          if (!state?.active) return { kind: 'error', text: '方向层未启用；没有可遗忘的长期状态。' };
          if (state.paused) return { kind: 'error', text: '方向层已暂停；不执行上下文遗忘。' };
          const outcome = await performForget(agent, state, {
            reason: parsed.reason || '用户主动遗忘旧上下文',
            actor: 'user',
            mode: 'idle',
          });
          return {
            kind: 'success',
            text: `已主动遗忘 ${outcome.result.shadowedSeqs.length} 个旧历史节点（compaction ${outcome.result.compactionId}，tombstone ${outcome.tombstone.id}）。\n${renderMemorySummary(state)}`,
          };
        }
        case 'resolve': {
          if (!state?.active) return { kind: 'error', text: '方向层未启用；没有可解决的冲突。' };
          const resolved = resolveConflict(state, parsed.conflictId, {
            resolution: parsed.resolution,
            resolvedBy: 'user',
            at: Date.now(),
          });
          if (!resolved.ok) return { kind: 'error', text: `冲突解决失败：${resolved.reason}` };
          save(agent, state, 'memory/conflict-resolved', 'user', `用户解决冲突 ${parsed.conflictId}: ${parsed.resolution}`, {
            conflictId: parsed.conflictId,
            resolution: parsed.resolution,
          });
          return { kind: 'success', text: `已解决冲突 ${parsed.conflictId}：${parsed.resolution}。\n${renderMemorySummary(state)}` };
        }
        case 'dismiss': {
          if (!state?.active) return { kind: 'error', text: '方向层未启用；没有待处理 Promote。' };
          const dismissed = dismissPromotion(state, parsed.queueId, {
            resolvedBy: 'user', at: Date.now(), note: parsed.note,
          });
          if (!dismissed.ok) return { kind: 'error', text: `驳回 Promote 失败：${dismissed.reason}` };
          save(agent, state, 'memory/promotion-dismissed', 'user', `用户驳回 Promote 候选 ${parsed.queueId}`, {
            queueId: parsed.queueId, note: parsed.note || null,
          });
          return { kind: 'success', text: `已驳回 Promote 候选 ${parsed.queueId}。\n${renderMemorySummary(state)}` };
        }
        case 'start': {
          if (state?.active) {
            return {
              kind: 'error',
              text: '方向层已经启用。请先 /direction off，或使用 /direction show / refresh / pause / resume / override。',
            };
          }
          const result = await activate(agent, {
            mode: parsed.mode,
            goal: parsed.goal,
            steerGoal: true,
            signal: invocation.signal,
            auto: isAutoPreset(agent),
          });
          return { kind: 'success', text: result.text };
        }
        case 'on': {
          if (state?.active) {
            return { kind: 'error', text: '方向层已经启用。请先 /direction off。' };
          }
          const goal = lastUserText(agent);
          if (!goal) {
            return { kind: 'error', text: '没有找到最近一条真实用户消息（source.kind=user；运行时上下文、压缩摘要和插件通知不算）。请用 /direction start [mode] <goal> 明确给出目标。' };
          }
          const result = await activate(agent, {
            mode: parsed.mode,
            goal,
            steerGoal: false,
            signal: invocation.signal,
            auto: isAutoPreset(agent),
          });
          return { kind: 'success', text: result.text };
        }
        case 'refresh': {
          if (!state?.active) return { kind: 'error', text: '方向层未启用；请先 /direction start 或 /direction on。' };
          if (state.completed) return { kind: 'error', text: '方向层已完成；请先 /direction off 再开新任务。' };
          if (state.paused) return { kind: 'error', text: '方向层已暂停；请先 /direction resume。' };
          const reason = parsed.reason || '用户请求刷新方向';
          const at = Date.now();
          const setup = activeProviderSetup();
          const attemptId = nextProviderAttempt(agent.id);
          const versionBefore = state.card?.version ?? null;
          const stateChanged = () => !state.active || state.paused || state.completed
            || (state.card?.version ?? null) !== versionBefore || !isLatestProviderAttempt(agent.id, attemptId);
          const cancelled = () => invocation.signal?.aborted === true;
          const disposed = () => disposedIds.has(agent.id);
          const disposedResult = { kind: 'error', text: '会话已释放；已取消方向刷新，未修改状态。' };
          let providerStatus = setup.configured ? 'ok' : (setup.status === 'misconfigured' ? 'misconfigured' : 'not_configured');
          let providerError = setup.configured ? '' : (setup.status === 'misconfigured' ? setup.reason : '');

          if (setup.configured) {
            let raw;
            try {
              const providerResult = await callDirectionProvider(
                config,
                setup,
                buildProviderInput(state, {
                  reason,
                  triggerCode: 'user_command',
                  cwd: agent.session?.header?.cwd ?? null,
                }),
                invocation.signal,
                providerObserver(agent, 'manual', 'refresh'),
              );
              raw = providerResult.proposal;
            } catch (error) {
              if (disposed()) return disposedResult;
              if (error instanceof ProviderCancelledError || cancelled()) {
                return { kind: 'error', text: '已取消方向刷新；当前方向卡未改变。' };
              }
              providerStatus = 'error';
              providerError = messageOf(error);
            }
            if (providerStatus === 'ok') {
              if (disposed()) return disposedResult;
              if (cancelled()) return { kind: 'error', text: '已取消方向刷新；当前方向卡未改变。' };
              if (stateChanged()) {
                return { kind: 'error', text: '方向在刷新期间已变化或已关闭；未应用外部结果，请重试。' };
              }
              try {
                const proposal = normalizeProposal(raw, { source: 'external' });
                const before = state.card;
                const applied = applyProposal(state, proposal, {
                  source: 'external',
                  actor: 'user',
                  triggerCode: 'user_command',
                  reason,
                  at,
                  config,
                });
                state.providerStatus = 'ok';
                state.providerError = null;
                state.degraded = false;
                state.pendingUserRefresh = false;
                save(agent, state, 'direction/update', 'user', `外部方向提供方刷新：${reason}`, {
                  before,
                  after: applied.card,
                  updateIndex: applied.updateIndex,
                  providerAttemptId: attemptId,
                });
                const injected = injectCard(agent, state, interventionSummary(before, applied.card, {
                  kind: '用户刷新方向',
                  reason,
                  trigger: 'user_command',
                }));
                return {
                  kind: 'success',
                  text: `方向卡已由外部思考提供方刷新${injected ? '' : '（注入失败，将在下一步/压缩恢复时重试）'}。\n\n${renderShow(state, { auditPath: store.dataPathFor(agent.id), config, preset: presetOf(agent) })}`,
                };
              } catch (error) {
                providerStatus = 'error';
                providerError = messageOf(error);
              }
            }
          }

          if (disposed()) return disposedResult;
          if (cancelled()) return { kind: 'error', text: '已取消方向刷新；当前方向卡未改变。' };
          if (stateChanged()) {
            return { kind: 'error', text: '方向在刷新期间已变化或已关闭；未修改方向，请重试。' };
          }

          // No external card: ask the main model to propose a user-requested
          // update. pendingUserRefresh exempts exactly that next tool call
          // from the model cap/cooldown and counts it as a user update.
          state.providerStatus = providerStatus;
          state.providerError = providerError || null;
          if (providerStatus === 'error' || providerStatus === 'misconfigured') state.degraded = true;
          let fallback = false;
          let fallbackError = '';
          try {
            state.pendingUserRefresh = true;
            steerModelUpdate(agent, state, reason, providerError);
            fallback = true;
          } catch (error) {
            state.pendingUserRefresh = false;
            fallbackError = messageOf(error);
          }
          const eventType = providerStatus === 'error' ? 'provider/error' : providerStatus === 'misconfigured' ? 'provider/misconfigured' : 'refresh/requested';
          save(agent, state, eventType, 'user', providerError || reason, {
            reason,
            fallbackRequested: fallback,
            providerStatus,
            providerAttemptId: attemptId,
          });
          if (fallback) {
            let text;
            if (providerStatus === 'error') {
              text = `外部方向提供方失败：${providerError}\n已降级为请求主模型提出方向更新（direction_propose）；当前旧方向卡仍有效。`;
            } else if (providerStatus === 'misconfigured') {
              text = `外部方向提供方配置不完整：${providerError}\n已回退为请求主模型提出方向更新（direction_propose）；当前旧方向卡仍有效。`;
            } else {
              text = '已请求主模型刷新方向：它应调用 direction_propose 提交新的当前主项与下一步验证动作。旧方向卡在新卡到达前仍然有效。';
            }
            return { kind: 'success', text };
          }
          const prefix = providerStatus === 'error' ? `外部方向提供方失败：${providerError}\n` : providerStatus === 'misconfigured' ? `外部方向提供方配置不完整：${providerError}\n` : '';
          return { kind: 'error', text: `${prefix}无法请求主模型刷新方向：${fallbackError}` };
        }
        case 'override': {
          if (!state?.active) return { kind: 'error', text: '方向层未启用；请先 /direction start 或 /direction on。' };
          if (state.completed) return { kind: 'error', text: '方向层已完成；请先 /direction off。' };
          if (state.paused) return { kind: 'error', text: '方向层已暂停；请先 /direction resume。' };
          const proposal = normalizeProposal({
            leading_item: parsed.leading_item,
            next_verification_action: parsed.next_verification_action,
            reason: parsed.reason,
            reason_code: 'user_command',
          }, { source: 'user' });
          const before = state.card;
          const applied = applyProposal(state, proposal, {
            source: 'user',
            actor: 'user',
            triggerCode: 'user_command',
            reason: parsed.reason,
            at: Date.now(),
            config,
          });
          save(agent, state, 'direction/override', 'user', parsed.reason, {
            before,
            after: applied.card,
            updateIndex: applied.updateIndex,
          });
          const injected = injectCard(agent, state, interventionSummary(before, applied.card, {
            kind: '用户覆盖方向',
            reason: parsed.reason,
            trigger: 'user_command',
          }));
          return {
            kind: 'success',
            text: `方向已由用户覆盖${injected ? '' : '（注入失败，将在下一步/压缩恢复时重试）'}。\n\n${renderShow(state, { auditPath: store.dataPathFor(agent.id), config, preset: presetOf(agent) })}`,
          };
        }
        case 'pause': {
          if (!state?.active) return { kind: 'error', text: '方向层未启用，无法暂停。' };
          if (state.completed) return { kind: 'error', text: '方向层已完成，无需暂停。' };
          if (state.paused) return { kind: 'success', text: '方向层已经处于暂停状态。' };
          state.paused = true;
          state.pendingUserRefresh = false;
          save(agent, state, 'paused', 'user', 'direction updates paused', {});
          return { kind: 'success', text: '方向层已暂停：当前方向卡仍生效，但 direction_propose 会被拒绝，直到 /direction resume。' };
        }
        case 'resume': {
          if (!state?.active) return { kind: 'error', text: '方向层未启用，无法恢复。' };
          if (!state.paused) return { kind: 'success', text: '方向层当前未暂停。' };
          state.paused = false;
          save(agent, state, 'resumed', 'user', 'direction updates resumed', {});
          return { kind: 'success', text: '方向层已恢复：可以继续在当前方向内工作，并在下一个实质性检查点提议方向更新。' };
        }
        case 'off': {
          const presetAuto = isAutoPreset(agent);
          if (!state?.active) {
            if (!presetAuto) return { kind: 'success', text: '方向层当前未启用。' };
            if (state?.autoDisabled === true) {
              return { kind: 'success', text: '方向模式已处于关闭状态：后续消息不会自动启动方向层；/direction start 可重新启用。' };
            }
            // Turning the click-to-start mode off before the first task must
            // suppress auto-start, so persist an inactive auto-disabled state.
            if (!state) {
              state = newState({
                sessionId: agent.id,
                goal: lastUserText(agent) || '（方向模式已关闭，尚未开始任务）',
                at: Date.now(),
              });
            }
            state.active = false;
            state.paused = false;
            state.pendingUserRefresh = false;
            state.auto = true;
            state.autoDisabled = true;
            save(agent, state, 'off', 'user', 'click-to-start direction mode turned off before activation', {});
            return { kind: 'success', text: '方向模式已关闭：后续消息不会自动启动方向层，方向卡不会注入；/direction start 可重新启用。' };
          }
          state.active = false;
          state.paused = false;
          state.pendingUserRefresh = false;
          state.autoDisabled = true;
          save(agent, state, 'off', 'user', 'direction layer turned off', {});
          return { kind: 'success', text: '方向层已关闭：不再注入方向卡/方向策略，方向工具会拒绝更新；破坏性命令审批门禁同时停用（请依赖 DSH 的权限/sandbox 配置保护）。历史与审计保留，可用 /direction start 重新启用。' };
        }
        case 'error':
        default:
          return { kind: 'error', text: parsed.message || USAGE };
      }
    } catch (error) {
      return { kind: 'error', text: messageOf(error) };
    }
  }

  /** Convert one persisted audit record into a short UI timeline line. */
  const stateRoutes = createStateRoutes({
    ctx, states, store, presetOf, providerPublicInfo, traceBySession, clipText, isDoneReady,
    autoRefreshCountOf, rememberWindowKey, forgetWindowKey, resetAutoRefreshKeys, refreshAfterWindowKey,
  });
  const { registerStateRoute } = stateRoutes;

  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['webServer'], (webCtx) => {
        try { registerStateRoute(webCtx); } catch { /* UI route is optional */ }
      });
    } catch {
      // A runtime without webServer still gets commands/tools/audit.
    }
  } else {
    try { registerStateRoute(ctx); } catch { /* UI route is optional */ }
  }

  ctx.commands.register({
    name: 'direction',
    description: 'Sparse direction layer for software-engineering work',
    input: { hint: '[show|usage|start [mode] <goal>|on [mode]|refresh [reason]|override <item> | <next>|pause|resume|off|export|help]' },
    handler: invocation => handleCommand(invocation),
  });

  ctx.tools.register({
    name: 'direction_propose',
    host: 'independent',
    description: 'Propose a sparse update to the active direction layer (current main item + next verification action). Call only at a material checkpoint or phase boundary, never after every tool call. Requires an active direction layer; rejected calls leave the current card unchanged. On success a 【方向层介入】 notice is injected and its result says so: you must explicitly tell the user about this direction intervention (trigger, old→new main item and next verification action) in your next visible reply.',
    parameters: PROPOSE_PARAMETERS,
    output: { schema: RESULT_SCHEMA, render: resultRender },
    async execute(args, exec) {
      const agent = exec.agent;
      if (!agent) throw new DirectionError('direction_propose requires an active agent session');
      const state = getState(agent);
      if (!state?.active) throw new DirectionError('方向层未启用；请用 /direction start 或 /direction on 启用');
      if (state.paused) throw new DirectionError('方向层已暂停；请等待用户 /direction resume');
      if (state.completed) throw new DirectionError('方向层已完成；请先 /direction off 再开新任务');
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new DirectionError('direction_propose 参数必须是对象');

      const initializedBefore = state.card?.initialized === true;
      const pendingUserRefresh = state.pendingUserRefresh === true;
      const raw = { ...args };
      if (pendingUserRefresh) {
        raw.reason_code = 'user_command';
        if (typeof raw.reason !== 'string' || !raw.reason.trim()) raw.reason = '用户请求刷新方向';
      } else if (typeof raw.reason_code !== 'string' || !raw.reason_code.trim()) {
        raw.reason_code = initializedBefore ? 'model_request' : 'start';
      }
      const triggerCode = raw.reason_code.trim().toLowerCase();

      try {
        const proposal = normalizeProposal(raw, { source: 'model' });
        const before = state.card;
        const applied = applyProposal(state, proposal, {
          source: 'model',
          actor: 'model',
          triggerCode,
          reason: raw.reason || (pendingUserRefresh ? '用户请求刷新方向' : ''),
          at: Date.now(),
          config,
          userRequested: pendingUserRefresh,
        });
        state.pendingUserRefresh = false;
        save(agent, state, applied.initial ? 'direction/initial' : 'direction/update', 'model', proposal.reason, {
          before,
          after: applied.card,
          updateIndex: applied.updateIndex,
          triggerCode,
          userRequested: pendingUserRefresh,
        });
        // Make a model-initiated direction change visibly explicit to the user
        // (and remind the model to announce it) instead of leaving it buried in
        // a tool call the user may never expand.
        try {
          const notice = interventionSummary(before, applied.card, {
            kind: applied.initial ? '主模型建立初始方向' : '主模型更新方向',
            reason: proposal.reason,
            trigger: triggerCode,
          });
          agent.inject(makeUserMessage(`${notice}\n\n请在紧接着的可见回复中明确告知用户这次方向层介入：触发原因、主项与下一步验证的变化。`, 'direction-layer'));
        } catch {
          // Visibility notice is best-effort; the tool result already carries the change.
        }
        return { ok: true, applied: true, message: renderProposalResult(state, applied) };
      } catch (error) {
        let rejectedState = state;
        if (pendingUserRefresh) {
          // Consume the one-shot exemption even if the model's attempt was invalid.
          rejectedState.pendingUserRefresh = false;
        }
        try {
          save(agent, rejectedState, 'direction/rejected', 'model', messageOf(error), {
            triggerCode,
            pendingUserRefresh,
            leading_item: typeof raw.leading_item === 'string' ? raw.leading_item.slice(0, 200) : null,
          });
        } catch {
          // The original validation error is the useful one.
        }
        throw error;
      }
    },
  });

  ctx.tools.register({
    name: 'direction_memory',
    host: 'independent',
    description: 'V0.5 长期任务状态操作：promote 提交经 Host 证据门禁核验的事实/决策/artifact/约束候选；hypothesis 只记录未验证假设（外部输出只能走这里）；recall 按需检索完整长期状态或某条 tombstone 详情（不会自动灌入系统提示；重复 recall 同一 tombstone 达阈值会停止遗忘并升级）。模型自述、未绑定 Host 证据的内容不能进入 verified_facts。',
    parameters: MEMORY_PARAMETERS,
    output: { schema: RESULT_SCHEMA, render: resultRender },
    async execute(args, exec) {
      const agent = exec.agent;
      if (!agent) throw new DirectionError('direction_memory requires an active agent session');
      const state = getState(agent);
      if (!state?.active) throw new DirectionError('方向层未启用');
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new DirectionError('direction_memory 参数必须是对象');
      const action = String(args.action || '');
      if (!['promote', 'hypothesis', 'recall', 'verify'].includes(action)) throw new DirectionError('direction_memory action 必须是 promote|hypothesis|recall|verify');
      if (action === 'recall') {
        const result = memoryRecall(state, {
          kind: args.kind || null,
          query: typeof args.query === 'string' ? args.query : '',
          limit: args.limit,
          tombstoneId: typeof args.tombstone_id === 'string' && args.tombstone_id.trim() ? args.tombstone_id.trim() : null,
          threshold: config.rehydrationEscalationThreshold,
        });
        if (result.rehydration?.escalated) {
          save(agent, state, 'memory/rehydration-escalated', 'system', `tombstone ${args.tombstone_id} 重检索达到阈值，停止遗忘并升级`, {
            tombstoneId: args.tombstone_id,
            rehydrationCount: result.rehydration.tombstone.rehydration_count,
            requiresUserConfirmation: state.riskTier === 'high',
          });
        } else {
          save(agent, state, 'memory/recall', 'model', `recall ${result.ok ? 'ok' : result.reason}`, {
            kind: args.kind || null,
            query: typeof args.query === 'string' ? args.query.slice(0, 200) : '',
            tombstoneId: args.tombstone_id || null,
          });
        }
        return { ok: result.ok !== false, applied: false, message: JSON.stringify(result, null, 2) };
      }
      if (action === 'verify') {
        if (state.completed) throw new DirectionError('方向层已完成；不能再验证 artifact，可 /direction off 后开新任务');
        const wanted = {
          artifactId: typeof args.artifact_id === 'string' && args.artifact_id.trim() ? args.artifact_id.trim() : null,
          artifactKey: typeof args.artifact_key === 'string' && args.artifact_key.trim()
            ? args.artifact_key.trim()
            : (typeof args.path === 'string' && args.path.trim() ? args.path.trim() : null),
        };
        const artifact = findCurrentArtifact(state.memory, wanted);
        if (!artifact) throw new DirectionError('未找到当前 artifact：请检查 artifact_id / artifact_key / path；若记录已被 supersede，请使用最新记录');
        if (!artifact.path) throw new DirectionError('artifact 没有 path，无法计算当前内容 hash');
        let currentHash;
        try {
          const cwd = agent.session?.header?.cwd || process.cwd();
          const full = resolve(cwd, artifact.path);
          if (!existsSync(full)) throw new Error('artifact missing');
          currentHash = createHash('sha256').update(readFileSync(full)).digest('hex');
        } catch (error) {
          throw new DirectionError(`artifact 当前内容不可读取，无法验证：${messageOf(error)}`);
        }
        const verified = verifyArtifact(state, {
          artifactId: artifact.id,
          hash: currentHash,
          evidenceRefs: Array.isArray(args.evidence_refs) ? args.evidence_refs : [],
          at: Date.now(), actor: 'model', config, reason: 'direction_memory verify',
        });
        if (!verified.ok) {
          try {
            save(agent, state, 'memory/artifact-verification-rejected', 'model', `artifact 验证被拒绝：${verified.reason}`, {
              artifactId: artifact.id, reason: verified.reason,
            });
          } catch { /* best effort */ }
          throw new DirectionError(`artifact 验证失败：${verified.reason}（stale→active 需要当前文件 hash 与写入之后产生的硬证据回执）`);
        }
        save(agent, state, 'memory/artifact-verified', 'model', `artifact ${artifact.id} ${verified.previousStatus}→active`, {
          artifactId: artifact.id, previousStatus: verified.previousStatus, hash: currentHash,
        });
        return {
          ok: true,
          applied: true,
          message: [
            `【artifact 已重新验证 · ${artifact.id}】`,
            `状态：${verified.previousStatus} → active（verified）；artifact_key：${artifact.artifact_key || artifact.path}`,
            renderMemorySummary(state),
          ].join('\n'),
        };
      }
      if (state.completed) throw new DirectionError('方向层已完成；不能再提升长期状态，可 /direction off 后开新任务');
      const candidate = {
        ...args,
        kind: action === 'hypothesis' ? 'hypothesis' : (args.kind || 'fact'),
      };
      if (action === 'hypothesis' && !candidate.hypothesis) candidate.hypothesis = args.claim || args.text || '';
      // Never trust a model-supplied artifact hash: compute the current file
      // hash in the Host, exactly as the verify action does.
      if (candidate.kind === 'artifact' && typeof candidate.path === 'string' && candidate.path.trim()) {
        let currentHash;
        try {
          const cwd = agent.session?.header?.cwd || process.cwd();
          const full = resolve(cwd, candidate.path);
          if (!existsSync(full)) throw new Error('artifact missing');
          currentHash = createHash('sha256').update(readFileSync(full)).digest('hex');
        } catch (error) {
          throw new DirectionError(`artifact 当前内容不可读取，无法提升：${messageOf(error)}`);
        }
        candidate.hash = currentHash;
      }
      const result = promoteCandidate(state, candidate, {
        actor: 'model', source: 'model', at: Date.now(), config,
      });
      if (result.ok && result.applied) {
        const eventType = result.disputed ? 'memory/conflict-opened' : result.kind === 'hypothesis' ? 'memory/hypothesis' : 'memory/promote';
        save(agent, state, eventType, 'model', `${result.kind} ${result.item?.id || ''} 已写入长期状态`, {
          candidateId: result.item?.id || null,
          kind: result.kind,
          conflictId: result.conflict?.id || null,
          disputed: result.disputed === true,
        });
        return {
          ok: true,
          applied: true,
          message: [
            `【长期状态已更新 · ${result.kind}${result.disputed ? '（disputed，需解决冲突）' : ''}】`,
            `item：${result.item?.id || '—'}`,
            result.kind === 'artifact' && result.superseded?.length ? `已 supersede 旧记录：${result.superseded.join(', ')}（历史记录不再阻塞 done_ready）` : '',
            result.disputed ? `冲突：${result.conflict?.id}（旧事实已 retracted，新事实 disputed；done_ready=false 直到 /direction resolve）` : '',
            renderMemorySummary(state),
          ].filter(Boolean).join('\n'),
        };
      }
      if (result.ok && result.duplicate) {
        save(agent, state, 'memory/promote', 'model', `fact ${result.item?.id || ''} 重复核验，合并证据`, { candidateId: result.item?.id || null, duplicate: true });
        return { ok: true, applied: false, message: `事实 ${result.item?.id || ''} 已存在且核验一致，已合并证据；无需重复晋升。` };
      }
      const rejectEvent = result.queued ? 'memory/promotion-rejected' : 'memory/rejected';
      save(agent, state, rejectEvent, 'model', `Promote 被拒绝：${result.reason}`, {
        queueId: result.queueId || null,
        reason: result.reason,
      });
      return {
        ok: false,
        applied: false,
        message: `Promote 被拒绝：${result.reason}。候选已保留在待处理队列${result.queueId ? `（${result.queueId}）` : ''}，done_ready 会被阻塞直到补齐硬证据重新晋升或用户 /direction dismiss 驳回。`,
      };
    },
  });

  ctx.tools.register({
    name: 'direction_complete',
    host: 'independent',
    description: 'Mark the active direction layer complete after verification. Requires a summary and at least one concrete verification evidence item. The plugin checks structure and records evidence; it does not independently rerun tests or review. Rejected calls keep the task open. On success a 【方向层介入】 completion-check notice is returned: explicitly tell the user in your final reply that the completion check passed, with the key evidence and open items.',
    parameters: COMPLETE_PARAMETERS,
    output: { schema: RESULT_SCHEMA, render: resultRender },
    async execute(args, exec) {
      const agent = exec.agent;
      if (!agent) throw new DirectionError('direction_complete requires an active agent session');
      const state = getState(agent);
      if (!state?.active) throw new DirectionError('方向层未启用');
      if (state.paused) throw new DirectionError('方向层已暂停；请等待用户 /direction resume');
      if (state.completed) throw new DirectionError('方向层已经完成；不要重复完成');
      if (!state.card?.initialized) {
        throw new DirectionError('方向卡仍是初始占位卡；请先调用 direction_propose(reason_code="start") 建立方向');
      }
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new DirectionError('direction_complete 参数必须是对象');
      try {
        const summary = typeof args.summary === 'string' ? args.summary.trim() : '';
        const evidence = safeStringArray(args.verification_evidence, 12, 800);
        const openItems = safeStringArray(args.open_items, 12, 400);
        if (!summary) throw new DirectionError('missing summary');
        if (summary.length > 1600) throw new DirectionError('summary too long (max 1600 chars)');
        if (evidence.length === 0) {
          throw new DirectionError('missing verification_evidence：至少提供一项实际获得的测试/检查/引用证据；未验证时不要宣称完成，应继续验证或列出未完成项');
        }
        if (state.memory?.artifacts?.length) {
          validateArtifacts(state, {
            hashOf: (path) => {
              const cwd = agent.session?.header?.cwd || process.cwd();
              const full = resolve(cwd, path);
              if (!existsSync(full)) throw new Error('artifact missing');
              return createHash('sha256').update(readFileSync(full)).digest('hex');
            },
            at: Date.now(),
          });
        }
        const readiness = isDoneReady(state);
        if (!readiness.ready) {
          throw new DirectionError(`done_ready=false（${readiness.blockers.join(', ')}）：请先解决事实冲突、用 direction_memory(action="verify")（当前 hash + 新硬证据）或同 artifact_key 重新 promote 来恢复 stale/unresolved artifact，或处理待处理 Promote；不要宣称完成`);
        }
        state.completed = true;
        state.paused = false;
        state.pendingUserRefresh = false;
        state.completionBypass = null;
        state.completion = {
          at: Date.now(),
          summary,
          verification_evidence: evidence,
          open_items: openItems,
        };
        save(agent, state, 'direction/completed', 'model', summary, {
          verification_evidence: evidence,
          open_items: openItems,
        });
        return { ok: true, applied: true, message: renderCompletionReport(state) };
      } catch (error) {
        try {
          save(agent, state, 'completion/rejected', 'model', messageOf(error), {});
        } catch {
          // The original validation error is the useful one.
        }
        throw error;
      }
    },
  });

  // Bridge for the preset-scoped DirectionCompactionEngine. The Host plugin
  // remains the single owner of long-term state/audit/forget policy; the engine
  // owns the CompactionEngine service contract (locks, overflow retry, manual
  // compactNow, compactRegion, model-switch checks).
  registerDirectionHost({
    ownsAgent(agent) {
      try {
        if (!agent?.id) return false;
        return Boolean(states.get(agent.id) ?? getState(agent));
      } catch { return false; }
    },
    ownsSession(session) {
      try {
        const agent = session?.id && typeof ctx.agents?.get === 'function' ? ctx.agents.get(session.id) : null;
        return Boolean(agent && (states.get(agent.id) ?? getState(agent)));
      } catch { return false; }
    },
    stateFor(agent) {
      return states.get(agent?.id) ?? getState(agent);
    },
    /**
     * Whether Host pre-step owns automatic forgetting. When false (forget
     * disabled / existing context owner), DirectionCompactionEngine runs the
     * standard-equivalent summary-only pressure path for direction-noforget.
     */
    autoForgetEnabled() {
      return Boolean(config.contextForgetEnabled) && config.contextOwner !== 'existing';
    },
    /** Auto/model-switch/overflow direction-aware forget; never summary. */
    async govern(agent, options = {}) {
      const state = states.get(agent.id) ?? getState(agent);
      if (!state?.active || state.paused || state.completed) return { skipped: true, reason: 'layer_inactive' };
      if (!config.contextForgetEnabled || config.contextOwner === 'existing') return { skipped: true, reason: 'forget_disabled' };
      return await performForget(agent, state, {
        reason: options.reason || '方向感知上下文治理',
        actor: options.actor || 'system',
        mode: 'auto',
        trigger: options.trigger || 'pressure',
        turn: options.turn ?? null,
        step: options.step ?? null,
        thresholdChars: options.thresholdChars,
        maximize: options.maximize === true,
        sourceCommandId: options.sourceCommandId,
      });
    },
    /** Explicit span from CompactionEngine.compactRegion. */
    async forgetRange(agent, options = {}) {
      const state = states.get(agent.id) ?? getState(agent);
      if (!state?.active || state.paused || state.completed) return { skipped: true, reason: 'layer_inactive' };
      if (!config.contextForgetEnabled || config.contextOwner === 'existing') return { skipped: true, reason: 'forget_disabled' };
      return await performForget(agent, state, {
        ...options,
        range: { start: options.start, end: options.end },
      });
    },
    /** Manual `/compact` in direction mode, run inside the engine's idle maintenance task. */
    async forgetNow(agent, { sourceCommandId } = {}) {
      const state = states.get(agent.id) ?? getState(agent);
      if (!state?.active || state.paused || state.completed) return null;
      try {
        const outcome = await performForget(agent, state, {
          reason: '/compact（方向层；空闲会话，写 tombstone 不调用摘要模型）',
          actor: 'user',
          mode: 'idle',
          trigger: 'manual',
          sourceCommandId,
        });
        if (outcome?.skipped) return null;
        return outcome?.result || null;
      } catch (error) {
        if (/没有可安全遗忘/u.test(messageOf(error))) return null;
        throw error;
      }
    },
    /** Re-inject the brief after a direction-mode summary fallback. */
    injectBrief(agent) {
      try {
        const state = states.get(agent.id) ?? getState(agent);
        if (!state?.active || !hasBriefContent(state)) return false;
        const fp = briefFingerprint(state);
        if (surfaceHasBriefFingerprint(agent.session, fp)) return false;
        const msg = renderDirectionBriefMessage(state);
        if (!msg) return false;
        agent.inject(makeUserMessage(msg, 'direction-layer'));
        return true;
      } catch { return false; }
    },
  });

  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!config.guardEnabled) return next();
    const agent = exec.agent;
    if (!agent || !GUARDED_TOOL_NAMES.has(exec.name)) return next();
    const state = getState(agent);
    if (!state?.active) return next();
    const hit = matchDangerous(extractCommandText(exec.arguments));
    if (!hit) return next();
    const downstream = await next();
    if (downstream.kind !== 'allow') return downstream;
    return {
      kind: 'ask',
      reason: `方向门禁：${exec.name} 命令匹配“${hit.label}”。这是高风险/不可逆动作，需要用户批准后才执行；批准只对本次调用有效，不要绕过重试。`,
      displayReason: { en: 'Direction gate: high-risk command', zh: '方向门禁：高风险命令' },
    };
  });

  ctx.systemPrompt.section({
    name: 'direction:policy',
    order: ctx.systemPrompt.getSectionOrder('PLAN_POLICY') + 10,
    // The card contains user goals and provider/leading-item text; braces such
    // as `{{...}}` must be preserved literally, never parsed as DSH prompt
    // variables (which would throw and break the step).
    interpolate: false,
    retirement: 'Direction layer is inactive. Its sparse direction instructions no longer apply.',
    text: (context) => {
      // `context.agent` is supplied by the current agent loop, but the public
      // AssembleContext only guarantees `session`; fall back to the registry so
      // a future runtime change cannot silently drop the policy.
      const agent = context.agent ?? (context.session ? ctx.agents.get(context.session.id) : undefined);
      if (!agent) return '';
      let state = states.get(agent.id);
      if (!state) {
        state = getState(agent);
      }
      return buildPolicySection(state, config);
    },
  });
}
