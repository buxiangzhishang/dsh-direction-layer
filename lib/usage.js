/**
 * Session-scoped usage ledger for the Direction Layer plugin.
 *
 * This is observability only: it never enters model context by itself and
 * never changes routing. Records are appended to <dataDir>/usage/<session>.jsonl:
 *   - attempt: one finished model-request attempt (from agent/request-finish)
 *   - tool:    one finalized tool call (from tools/result), with size only
 *   - provider: one external thinking-provider call and its usage
 *
 * Token counts for attempts come verbatim from DSH provider usage. External
 * provider usage is normalized from common OpenAI/Anthropic-style fields.
 * Tool-result "estTokens" is a heuristic for relative comparison, not billing.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileEndsWithNewline, safeSessionId } from './store.js';

const USAGE_FIELDS = ['inputTokens', 'outputTokens', 'reasoningTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens'];

function finiteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function sumKnown(...values) {
  let sum = 0;
  let any = false;
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      sum += v;
      any = true;
    }
  }
  return any ? sum : null;
}

/**
 * Normalize either DSH TokenUsage (counts disjoint; inputTokens is uncached) or
 * raw OpenAI/Anthropic-style provider usage. Unknown fields stay null so the
 * report can show "—" instead of pretending a zero was reported.
 */
export function normalizeUsage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw;
  const isDsh = Object.hasOwn(obj, 'inputTokens') || Object.hasOwn(obj, 'outputTokens');
  if (isDsh) {
    const inputTokens = finiteNumber(obj.inputTokens);
    const outputTokens = finiteNumber(obj.outputTokens);
    const cacheReadTokens = finiteNumber(obj.cacheReadTokens);
    const cacheWriteTokens = finiteNumber(obj.cacheWriteTokens);
    const reasoningTokens = finiteNumber(obj.reasoningTokens);
    const totalTokens = finiteNumber(obj.totalTokens)
      ?? sumKnown(inputTokens ?? 0, cacheReadTokens ?? 0, cacheWriteTokens ?? 0, outputTokens ?? 0);
    return {
      inputTokens: inputTokens ?? 0,
      outputTokens: outputTokens ?? 0,
      reasoningTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens,
    };
  }

  const prompt = finiteNumber(obj.prompt_tokens ?? obj.input_tokens);
  const completion = finiteNumber(obj.completion_tokens ?? obj.output_tokens);
  const cacheRead = finiteNumber(
    obj.prompt_cache_hit_tokens
    ?? obj.prompt_tokens_details?.cached_tokens
    ?? obj.cache_read_input_tokens
    ?? obj.input_tokens_details?.cached_tokens,
  );
  const cacheWrite = finiteNumber(
    obj.cache_creation_input_tokens
    ?? obj.prompt_tokens_details?.cache_write_tokens
    ?? obj.input_tokens_details?.cache_creation_tokens,
  );
  const reasoning = finiteNumber(
    obj.completion_tokens_details?.reasoning_tokens
    ?? obj.reasoning_tokens
    ?? obj.output_tokens_details?.reasoning_tokens,
  );
  const rawTotal = finiteNumber(obj.total_tokens);
  // An empty/unknown usage object is not the same as a provider reporting zero
  // tokens. If no recognized usage field is present, return null so the report
  // shows "missing usage" instead of fabricating an all-zero measurement.
  if (prompt === null && completion === null && cacheRead === null && cacheWrite === null
    && reasoning === null && rawTotal === null) return null;

  let input = null;
  if (prompt !== null) {
    const anthropicStyle = Object.hasOwn(obj, 'cache_read_input_tokens') || Object.hasOwn(obj, 'cache_creation_input_tokens');
    input = anthropicStyle ? prompt : Math.max(0, prompt - (cacheRead ?? 0));
  } else if (Object.hasOwn(obj, 'input_tokens')) {
    input = finiteNumber(obj.input_tokens);
  }
  const output = completion;
  const total = rawTotal ?? sumKnown(input ?? 0, cacheRead ?? 0, cacheWrite ?? 0, output ?? 0);
  return {
    inputTokens: input,
    outputTokens: output,
    reasoningTokens: reasoning,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    totalTokens: total,
  };
}

/**
 * Rough tokenizer-agnostic estimate for relative comparisons: CJK ~0.8
 * token/char, other text ~4 chars/token. Not billing-grade.
 */
export function estimateTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;
  let cjk = 0;
  let other = 0;
  let whitespace = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if ((code >= 0x3000 && code <= 0x303f) || (code >= 0x4e00 && code <= 0x9fff)
      || (code >= 0xff00 && code <= 0xffef) || (code >= 0x3400 && code <= 0x4dbf)) {
      cjk += 1;
    } else if (/\s/u.test(ch)) {
      // Indentation/blank space is tokenized extremely cheaply; counting it at
      // the same rate as dense ASCII inflated estimates of pretty-printed code
      // and JSON by roughly 2-4x.
      whitespace += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(cjk * 0.8 + other / 4 + whitespace / 8);
}

/**
 * Thinking-token accounting per attempt: prefer the provider-reported
 * reasoningTokens; otherwise fall back to the heuristic estimate from streamed
 * reasoning text. `estimated` marks that fallback so the report can say so.
 */
function thinkingOf(attempt) {
  const reported = attempt?.usage?.reasoningTokens;
  // An explicit provider-reported 0 is a measurement, not missing data. Keep it
  // distinct from null/undefined so we never replace a reported zero with a
  // heuristic estimate from streamed reasoning text.
  if (typeof reported === 'number' && Number.isFinite(reported) && reported >= 0) {
    return { tokens: reported, estimated: false };
  }
  // Streamed reasoning text includes internal scaffolding, repeated drafts and
  // formatting that the provider never bills as reasoning tokens. The estimate
  // is only a fallback; do not let it exceed the provider-reported output count
  // (which already contains reasoning when the provider merges them).
  if (!attempt?.usage) return null;
  const estimated = attempt?.reasoningEstTokens;
  const output = attempt?.usage?.outputTokens;
  if (typeof estimated === 'number' && Number.isFinite(estimated) && estimated > 0) {
    const cap = (typeof output === 'number' && Number.isFinite(output) && output >= 0)
      ? output
      : estimated;
    const clamped = Math.min(estimated, cap);
    // If output is reported as 0, there is no room for thinking tokens; do not
    // report a heuristic above what the provider says was produced.
    return clamped > 0 ? { tokens: clamped, estimated: true, clamped: clamped < estimated } : null;
  }
  return null;
}

function emptyAggregate() {
  const out = {};
  for (const f of USAGE_FIELDS) out[f] = null;
  return out;
}

function aggregateUsages(usages) {
  const out = emptyAggregate();
  for (const f of USAGE_FIELDS) {
    let sum = 0;
    let any = false;
    for (const u of usages) {
      if (u && typeof u[f] === 'number' && Number.isFinite(u[f])) {
        sum += u[f];
        any = true;
      }
    }
    out[f] = any ? sum : null;
  }
  return out;
}

function fmt(value) {
  if (value === null || value === undefined) return '—';
  return Number(value).toLocaleString('en-US');
}

function fmtDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  return ms >= 60000 ? `${(ms / 60000).toFixed(1)}m` : `${(ms / 1000).toFixed(1)}s`;
}

/** Fold attempt/tool/provider records into the report structure. */
export function summarizeUsage(records, sessionId = '') {
  const attempts = Array.isArray(records?.attempts) ? records.attempts : [];
  const tools = Array.isArray(records?.tools) ? records.tools : [];
  const providers = Array.isArray(records?.providers) ? records.providers : [];

  const stepMap = new Map();
  for (const attempt of attempts) {
    const turn = Number.isFinite(attempt.turn) ? attempt.turn : null;
    const step = Number.isFinite(attempt.step) ? attempt.step : null;
    const key = `${turn ?? '—'}:${step ?? '—'}`;
    let entry = stepMap.get(key);
    if (!entry) {
      entry = {
        turn, step, attempts: 0, missingUsage: 0, durationMs: 0, timedAttempts: 0,
        finishes: [], usages: [],
        thinkingTokens: 0, thinkingEstimated: 0, thinkingReported: 0, thinkingKnown: false,
      };
      stepMap.set(key, entry);
    }
    entry.attempts += 1;
    if (!attempt.usage) entry.missingUsage += 1;
    else entry.usages.push(attempt.usage);
    const thinking = thinkingOf(attempt);
    if (thinking) {
      entry.thinkingKnown = true;
      entry.thinkingTokens += thinking.tokens;
      if (thinking.estimated) entry.thinkingEstimated += 1;
      else entry.thinkingReported += 1;
    }
    if (Number.isFinite(attempt.durationMs)) {
      entry.durationMs += attempt.durationMs;
      entry.timedAttempts += 1;
    }
    if (typeof attempt.finish === 'string') entry.finishes.push(attempt.finish);
  }
  const steps = [...stepMap.values()]
    .map((s) => ({
      turn: s.turn,
      step: s.step,
      attempts: s.attempts,
      retries: Math.max(0, s.attempts - 1),
      missingUsage: s.missingUsage,
      durationMs: s.durationMs,
      timedAttempts: s.timedAttempts,
      finishes: s.finishes,
      usage: aggregateUsages(s.usages),
      thinking: {
        tokens: s.thinkingKnown ? s.thinkingTokens : null,
        estimated: s.thinkingEstimated,
        reported: s.thinkingReported,
      },
    }))
    .sort((a, b) => (a.turn ?? Infinity) - (b.turn ?? Infinity) || (a.step ?? Infinity) - (b.step ?? Infinity));

  const totalUsage = aggregateUsages(attempts.map((a) => a.usage).filter(Boolean));
  const missingUsage = attempts.filter((a) => !a.usage).length;
  let totalThinking = 0;
  let totalThinkingEstimated = 0;
  let totalThinkingReported = 0;
  let totalThinkingKnown = false;
  for (const attempt of attempts) {
    const thinking = thinkingOf(attempt);
    if (!thinking) continue;
    totalThinkingKnown = true;
    totalThinking += thinking.tokens;
    if (thinking.estimated) totalThinkingEstimated += 1;
    else totalThinkingReported += 1;
  }

  const seenCalls = new Map();
  let repeatedToolCalls = 0;
  for (const tool of tools) {
    if (!tool.callKey) continue;
    const count = seenCalls.get(tool.callKey) ?? 0;
    if (count > 0) repeatedToolCalls += 1;
    seenCalls.set(tool.callKey, count + 1);
  }
  const topToolResults = [...tools]
    .sort((a, b) => (b.chars ?? 0) - (a.chars ?? 0) || (b.estTokens ?? 0) - (a.estTokens ?? 0))
    .slice(0, 8)
    .map((t) => ({
      at: t.at, turn: t.turn ?? null, step: t.step ?? null, name: t.name, isError: t.isError === true,
      chars: t.chars ?? 0, estTokens: t.estTokens ?? 0, preview: t.preview ?? '',
    }));

  const providerSummary = {};
  for (const mode of ['auto', 'manual']) {
    const calls = providers.filter((p) => p.mode === mode);
    const ok = calls.filter((p) => p.ok === true).length;
    const cancelled = calls.filter((p) => p.cancelled === true).length;
    const failed = calls.length - ok - cancelled;
    providerSummary[mode] = {
      calls: calls.length,
      ok,
      failed: Math.max(0, failed),
      cancelled,
      missingUsage: calls.filter((p) => !p.usage).length,
      usage: aggregateUsages(calls.map((p) => p.usage).filter(Boolean)),
    };
  }

  return {
    sessionId,
    steps,
    stepCount: steps.length,
    attemptCount: attempts.length,
    modelRetries: Math.max(0, attempts.length - steps.length),
    missingUsage,
    totalUsage,
    thinking: {
      tokens: totalThinkingKnown ? totalThinking : null,
      estimated: totalThinkingEstimated,
      reported: totalThinkingReported,
    },
    toolCalls: tools.length,
    toolFailures: tools.filter((t) => t.isError === true).length,
    repeatedToolCalls,
    topToolResults,
    providers: providerSummary,
  };
}

export class UsageTracker {
  constructor(dataDir) {
    this.dir = join(dataDir, 'usage');
    this.cache = new Map();
  }

  pathFor(sessionId) {
    return join(this.dir, `${safeSessionId(sessionId)}.jsonl`);
  }

  load(sessionId) {
    if (this.cache.has(sessionId)) return this.cache.get(sessionId);
    const data = { sessionId, attempts: [], tools: [], providers: [] };
    const path = this.pathFor(sessionId);
    if (existsSync(path)) {
      let raw = '';
      try {
        raw = readFileSync(path, 'utf8');
      } catch {
        raw = '';
      }
      for (const line of raw.split(/\r?\n/u)) {
        if (!line.trim()) continue;
        try {
          const record = JSON.parse(line);
          if (!record || record.v !== 1) continue;
          if (record.type === 'attempt') data.attempts.push(record);
          else if (record.type === 'tool') data.tools.push(record);
          else if (record.type === 'provider') data.providers.push(record);
        } catch {
          // Skip a torn/unknown line; the next append isolates it with a newline.
        }
      }
    }
    this.cache.set(sessionId, data);
    return data;
  }

  append(sessionId, record) {
    mkdirSync(this.dir, { recursive: true });
    const path = this.pathFor(sessionId);
    if (existsSync(path) && !fileEndsWithNewline(path)) {
      appendFileSync(path, '\n', 'utf8');
    }
    appendFileSync(path, `${JSON.stringify(record)}\n`, 'utf8');
  }

  recordAttempt(sessionId, record) {
    try {
      const data = this.load(sessionId);
      this.append(sessionId, { v: 1, type: 'attempt', ...record });
      data.attempts.push(record);
    } catch {
      // Observability must never break model execution.
    }
  }

  recordTool(sessionId, record) {
    try {
      const data = this.load(sessionId);
      this.append(sessionId, { v: 1, type: 'tool', ...record });
      data.tools.push(record);
    } catch {
      // Observability must never break model execution.
    }
  }

  recordProviderCall(sessionId, record) {
    try {
      const data = this.load(sessionId);
      this.append(sessionId, { v: 1, type: 'provider', ...record });
      data.providers.push(record);
    } catch {
      // Observability must never break model execution.
    }
  }

  summary(sessionId) {
    return summarizeUsage(this.load(sessionId), sessionId);
  }

  /** Drop the in-memory fold after Agent disposal; a recreated Agent reloads from disk. */
  drop(sessionId) {
    this.cache.delete(sessionId);
  }
}

/**
 * Render a human-readable report. `state` (optional) supplies current-run
 * direction update counters; attempts/tools/providers are session-wide.
 */
export function renderUsageReport(summary, { state = null, usagePath = '', topN = 5, preset = null } = {}) {
  const lines = [];
  lines.push('【方向层用量统计】');
  lines.push(`会话：${summary.sessionId || state?.sessionId || '—'} | 会话预设：${preset || '未知'} | 统计范围：本会话中插件观测到的模型步骤/工具/外部调用（跨方向层 run）`);
  lines.push(`步骤：${summary.stepCount} 步 | 模型请求尝试：${summary.attemptCount} 次 | 模型请求重试：${summary.modelRetries} 次 | 工具调用：${summary.toolCalls} 次 | 失败工具：${summary.toolFailures} 次 | 重复同名同参工具调用：${summary.repeatedToolCalls} 次`);
  const t = summary.totalUsage;
  const thinking = summary.thinking ?? { tokens: t.reasoningTokens, estimated: 0, reported: 0 };
  const thinkingNote = thinking.estimated ? `（其中 ${thinking.estimated} 次尝试为思考文本估算）` : '';
  lines.push(`模型 token 合计：输入(未缓存) ${fmt(t.inputTokens)} | 输出(含思考，若供应商合并) ${fmt(t.outputTokens)} | 思考(报告/估算) ${fmt(thinking.tokens)}${thinkingNote} | 缓存读 ${fmt(t.cacheReadTokens)} | 缓存写 ${fmt(t.cacheWriteTokens)} | 总计 ${fmt(t.totalTokens)}${summary.missingUsage ? `（另有 ${summary.missingUsage} 次尝试未返回 usage，未计入 token）` : ''}`);
  if (state) {
    // Prefer the explicit counter: `state.updates` is capped at 30 entries, so
    // counting it under-reports a long run with many automatic refreshes.
    const autoUpdates = Number.isFinite(state.autoRefreshCount)
      ? state.autoRefreshCount
      : (Array.isArray(state.updates) ? state.updates.filter((u) => u.actor === 'auto').length : 0);
    lines.push(`方向层状态：${state.active ? (state.completed ? 'completed（完成）' : state.paused ? 'paused（暂停）' : 'active（已介入）') : 'off（已关闭）'} | 模式：${state.mode}`);
    lines.push(`方向更新（当前 run）：模型 ${state.modelUpdates ?? 0} 次 | 用户 ${state.userUpdates ?? 0} 次 | 总计 ${state.updateCount ?? 0} 次 | 其中自动刷新 ${autoUpdates} 次`);
  } else if (preset === 'direction') {
    lines.push('方向层状态：本会话预设为方向模式，但未建立方向层（可能已 /direction off，或自动启动未完成）；请用 /direction start 手动启用，或新建任务重新选择方向模式。本报告方向更新为 0。');
  } else {
    lines.push(`方向层状态：本会话未建立方向层（当前预设：${preset || '未知'}；不是方向模式或未启用）；本报告仅作为基线用量，方向更新为 0。旧会话启动后不能切换预设，要自动启动请新建任务选择「方向模式」。`);
  }
  const auto = summary.providers.auto;
  const manual = summary.providers.manual;
  const providerLine = (label, p) => `外模型调用（${label}）：${p.calls} 次（成功 ${p.ok} / 失败 ${p.failed} / 取消 ${p.cancelled}）| 输入(未缓存) ${fmt(p.usage.inputTokens)} | 输出 ${fmt(p.usage.outputTokens)} | 思考 ${fmt(p.usage.reasoningTokens)} | 缓存读 ${fmt(p.usage.cacheReadTokens)} | 缓存写 ${fmt(p.usage.cacheWriteTokens)} | 总计 ${fmt(p.usage.totalTokens)}${p.missingUsage ? `（${p.missingUsage} 次无 usage）` : ''}`;
  lines.push(providerLine('自动', auto));
  lines.push(providerLine('手动', manual));

  lines.push('', '【每个 assistant step】（输入为未缓存输入；输出通常已含思考；缺失字段显示 —）');
  if (summary.steps.length === 0) {
    lines.push('（尚无模型步骤记录）');
  } else {
    for (const s of summary.steps) {
      const u = s.usage;
      const stepThinking = s.thinking ?? { tokens: u.reasoningTokens, estimated: 0 };
      const timed = Number.isFinite(s.timedAttempts) ? s.timedAttempts : (s.durationMs > 0 ? s.attempts : 0);
      const durationText = timed > 0
        ? `${fmtDuration(s.durationMs)}${timed < s.attempts ? `（仅 ${timed}/${s.attempts} 次尝试有计时；部分用时未知）` : ''}`
        : '—（无计时）';
      lines.push(`turn ${s.turn ?? '—'}/step ${s.step ?? '—'} | 尝试 ${s.attempts}${s.retries ? `（重试 ${s.retries}）` : ''} | 输入 ${fmt(u.inputTokens)} | 输出 ${fmt(u.outputTokens)} | 思考 ${fmt(stepThinking.tokens)}${stepThinking.estimated ? '~' : ''} | 缓存读 ${fmt(u.cacheReadTokens)} | 缓存写 ${fmt(u.cacheWriteTokens)} | 总计 ${fmt(u.totalTokens)} | 用时 ${durationText} | finish ${s.finishes.length ? s.finishes.join(',') : '—'}${s.missingUsage ? ` | 缺 usage ${s.missingUsage}` : ''}`);
    }
  }

  lines.push('', `【最大工具结果 Top ${topN}】（按字符数降序；estTokens 为粗略估算，仅用于相对比较）`);
  if (summary.topToolResults.length === 0) {
    lines.push('（尚无工具结果）');
  } else {
    summary.topToolResults.slice(0, topN).forEach((tool, i) => {
      lines.push(`#${i + 1} ${fmt(tool.chars)} 字符（~${fmt(tool.estTokens)} est tok）| ${tool.name || '?'} | ${tool.isError ? '失败' : '成功'} | turn ${tool.turn ?? '—'}/step ${tool.step ?? '—'} | 参数预览：${tool.preview || '（无/未记录）'}`);
    });
  }
  if (usagePath) {
    lines.push('', `用量明细 JSONL：${usagePath}`);
  }
  lines.push('说明：token 来自供应商 usage（DSH TokenUsage 的 inputTokens 为未缓存输入，缓存单独列）；外部提供方未返回 usage 时只计次数不计 token；思考优先用供应商报告的 reasoningTokens，缺失时由流式 reasoning 文本估算（带 ~，非计费值）；estTokens 不是计费值。');
  return lines.join('\n');
}
