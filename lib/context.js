/**
 * V0.5 context ownership detection and DSH-native tombstone/forget executor.
 *
 * The direction layer owns the model-visible context of direction-mode agents:
 * it replaces a balanced answered-history span with a small tombstone using
 * DSH's compaction event contract, without an LLM summary call and without
 * automatically expanding old content later. Raw session events stay in the
 * append-only log for deterministic replay/audit; this is model-visible
 * forgetting, not physical deletion.
 *
 * DSH helper imports are resolved dynamically under the running Electron/DSH
 * installation so mock tests and older hosts without the helper packages keep
 * working (the caller receives a clear error instead of crashing plugin load).
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDoneReady, refId } from './memory.js';

let helperPromise;
let helperBase = '';

/**
 * Resolve the running DSH install directory without relying on shell-only env.
 * `DSH_INSTALL_DIR` is injected into tool/shell subprocesses by dsh-shell-env;
 * the Host process itself does not necessarily have it. Preset rows load in
 * that Host process, so fall back to the Host argv/executable layout there.
 */
export function resolveDshInstallDir() {
  const candidates = [];
  if (process.env.DSH_INSTALL_DIR) candidates.push(process.env.DSH_INSTALL_DIR);
  const bases = [];
  const execDir = process.execPath ? dirname(resolve(process.execPath)) : process.cwd();
  bases.push(join(execDir, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai'));
  bases.push(join(execDir, 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai'));
  for (const arg of process.argv.slice(1)) {
    if (typeof arg !== 'string' || !/[\\/]/.test(arg)) continue;
    let dir = resolve(arg);
    for (let i = 0; i < 8; i += 1) {
      bases.push(join(dir, 'node_modules', '@deepseek-ai'));
      bases.push(join(dir, 'dsh', 'node_modules', '@deepseek-ai'));
      const parent = resolve(dir, '..');
      if (parent === dir) break;
      dir = parent;
    }
  }
  for (const base of bases) candidates.push(join(base, 'dsh'));
  const seen = new Set();
  for (const candidate of candidates) {
    const normalized = resolve(candidate);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    try {
      const base = resolve(normalized, '..');
      if (existsSync(join(base, 'dsh-compaction-basic', 'lib', 'index.js'))
        && existsSync(join(base, 'dsh-compaction', 'lib', 'index.js'))
        && existsSync(join(base, 'dsh-llm', 'lib', 'index.js'))) return normalized;
    } catch { /* try the next candidate */ }
  }
  return null;
}

export function dshHelperPaths(installDir = resolveDshInstallDir()) {
  if (!installDir) return null;
  const base = resolve(installDir, '..');
  return {
    base,
    compaction: join(base, 'dsh-compaction', 'lib', 'index.js'),
    llm: join(base, 'dsh-llm', 'lib', 'index.js'),
  };
}

export async function loadDshHelpers(installDir = resolveDshInstallDir()) {
  const paths = dshHelperPaths(installDir);
  if (!paths || !existsSync(paths.compaction) || !existsSync(paths.llm)) {
    throw new Error('DSH compaction helpers are not available in this runtime');
  }
  if (!helperPromise || helperBase !== paths.base) {
    helperBase = paths.base;
    helperPromise = (async () => {
      const [compaction, llm] = await Promise.all([
        import(pathToFileURL(paths.compaction).href),
        import(pathToFileURL(paths.llm).href),
      ]);
      if (!compaction.compactCheckpointSource || !compaction.toolPairingBalancedBefore || !compaction.toolPairingBalancedAfter || !llm.createUserMessage) {
        throw new Error('DSH compaction helper exports are incomplete');
      }
      return {
        compactCheckpointSource: compaction.compactCheckpointSource,
        toolPairingBalancedBefore: compaction.toolPairingBalancedBefore,
        toolPairingBalancedAfter: compaction.toolPairingBalancedAfter,
        createUserMessage: llm.createUserMessage,
      };
    })();
  }
  return helperPromise;
}

/** Inspect the compaction service visible to one Agent and compare with policy. */
export function detectContextOwner({ ctx, agent, preset = null, config = {} } = {}) {
  let service;
  let backend = null;
  try {
    const presets = typeof ctx?.get === 'function' ? ctx.get('agentPresets') : undefined;
    if (typeof presets?.serviceFor === 'function' && agent) {
      service = presets.serviceFor(agent, 'compaction');
    }
  } catch { /* fall through */ }
  if (!service && agent?.ctx && typeof agent.ctx.get === 'function') {
    try { service = agent.ctx.get('compaction'); } catch { /* ignore */ }
  }
  if (!service && typeof ctx?.get === 'function') {
    try { service = ctx.get('compaction'); } catch { /* ignore */ }
  }
  if (service) backend = service.constructor?.name || 'unknown';
  const policy = config.contextOwner === 'existing' ? 'existing' : config.contextOwner === 'direction' ? 'direction' : 'auto';
  let warning = '';
  if (policy === 'auto' && preset === 'direction' && !service) {
    warning = '方向模式当前无上下文 owner，请设置 contextOwner: direction|existing';
  } else if (policy === 'auto' && preset === 'direction' && service) {
    // auto in direction mode prefers the existing backend; direction ownership
    // only starts when explicitly configured.
    warning = `contextOwner=auto 检测到已有压缩 backend ${backend}；若要方向层接管请显式设置 contextOwner: direction`;
  } else if (policy === 'direction' && service && !/direction/iu.test(backend || '')) {
    warning = `contextOwner=direction，但检测到现有压缩 backend ${backend}；需禁用内置 compaction-basic/bili 自动压缩，避免双重管理`;
  } else if (policy === 'direction' && !service) {
    // direction layer's own executors are not a Cordis compaction service; this is expected.
    warning = '';
  } else if (policy === 'existing' && !service) {
    warning = 'contextOwner=existing 但未检测到 CompactionEngine backend';
  }
  return { policy, detected: service ? 'existing' : 'none', backend, owner: policy === 'direction' ? 'direction' : service ? 'existing' : 'none', warning };
}

function eventAt(session, seq) {
  try { return typeof session.eventAt === 'function' ? session.eventAt(seq) : session.events?.[seq]; } catch { return undefined; }
}

export function openTurnOf(session) {
  const seq = Number(session?.seq);
  if (!Number.isSafeInteger(seq) || seq <= 0 || typeof session?.eventAt !== 'function') return null;
  for (let i = seq - 1; i >= 0; i -= 1) {
    const event = eventAt(session, i);
    if (!event) continue;
    if (event.type === 'turn/end') return null;
    if (event.type === 'turn/start') {
      const turn = event.data?.turn ?? event.data?.turnNumber ?? event.data?.number;
      return Number.isFinite(turn) ? turn : null;
    }
  }
  return null;
}

/**
 * Durable compaction lock state with crash recovery. The newest boundary among
 * `compaction/end`, `compaction/start` and a constructor/resume `session/end-seed`
 * decides: an unmatched start before a newer seed belongs to a dead lifecycle
 * and must not wedge the session forever.
 */
export function inspectCompactionLock(session) {
  const seq = Number(session?.seq);
  if (!Number.isSafeInteger(seq) || seq <= 0 || typeof session?.eventAt !== 'function') {
    return { active: false, boundary: 'none', startSeq: null, seedSeq: null };
  }
  for (let i = seq - 1; i >= 0; i -= 1) {
    const event = eventAt(session, i);
    if (!event) continue;
    if (event.type === 'compaction/end') return { active: false, boundary: 'end', startSeq: null, seedSeq: null };
    if (event.type === 'compaction/start') return { active: true, boundary: 'start', startSeq: event.seq ?? i, seedSeq: null };
    if (event.type === 'session/end-seed') return { active: false, boundary: 'seed', startSeq: null, seedSeq: event.seq ?? i };
  }
  return { active: false, boundary: 'none', startSeq: null, seedSeq: null };
}

export function hasActiveCompaction(session) {
  return inspectCompactionLock(session).active;
}

/**
 * Pick one old, tool-pairing-balanced answered span, leaving recent tail nodes
 * intact. The system head is never selected. Returns null when there is nothing
 * safe to forget yet.
 */
export function selectForgetRange(session, { retainTailNodes = 4 } = {}) {
  const nodes = Array.from(session?.surface?.nodes || []);
  const keep = Math.max(0, Math.trunc(Number(retainTailNodes) || 0));
  if (nodes.length <= keep + 1) return null;
  let startIdx = 0;
  const head = eventAt(session, nodes[0]);
  if (head?.type === 'system/message') startIdx = 1;
  let endIdx = nodes.length - 1 - keep;
  while (endIdx >= startIdx) {
    const start = nodes[startIdx];
    const end = nodes[endIdx];
    // If DSH helpers are not loaded yet, keep the structural range conservative:
    // user/assistant/tool groups are constrained by retainTail; runtime callers
    // validate again in executeForgetRange with the official pairing helpers.
    if (start === undefined || end === undefined) return null;
    return { start, end, startIdx, endIdx, shadowedSeqs: nodes.slice(startIdx, endIdx + 1) };
  }
  return null;
}

/** Async safe planner using the official DSH tool-pairing boundary helpers. */
export async function planForgetRange(session, { retainTailNodes = 4, installDir = resolveDshInstallDir(), helpers: helperOverride = null } = {}) {
  const helpers = helperOverride || await loadDshHelpers(installDir);
  const nodes = Array.from(session?.surface?.nodes || []);
  const keep = Math.max(0, Math.trunc(Number(retainTailNodes) || 0));
  if (nodes.length < 2) return null;
  let startIdx = 0;
  const head = eventAt(session, nodes[0]);
  if (head?.type === 'system/message') startIdx = 1;
  let endIdx = nodes.length - 1 - keep;
  if (endIdx < startIdx) return null;
  // Snap start forward to the first balanced boundary if the head/checkpoint
  // leaves a pending pair (normally startIdx is already safe).
  while (startIdx <= endIdx && !helpers.toolPairingBalancedBefore(session, nodes[startIdx])) startIdx += 1;
  while (endIdx >= startIdx && !helpers.toolPairingBalancedAfter(session, nodes[endIdx])) endIdx -= 1;
  if (startIdx > endIdx) return null;
  return {
    start: nodes[startIdx],
    end: nodes[endIdx],
    startIdx,
    endIdx,
    shadowedSeqs: nodes.slice(startIdx, endIdx + 1),
  };
}

export function estimateShadowedChars(session, shadowedSeqs) {
  return estimateTokensForRange(session, shadowedSeqs).chars;
}

function estimateTokensForRange(session, shadowedSeqs) {
  let chars = 0;
  for (const seq of shadowedSeqs) {
    const event = eventAt(session, seq);
    if (!event) continue;
    try {
      const message = typeof session.deriveEventMessage === 'function' ? session.deriveEventMessage(event) : null;
      chars += message ? JSON.stringify(message).length : JSON.stringify(event.data ?? event).length;
    } catch {
      try { chars += JSON.stringify(event.data ?? {}).length; } catch { /* ignore */ }
    }
  }
  return { chars, tokens: Math.ceil(chars / 4) };
}

function visibleTombstoneText({ summary, kinds = {}, reason = '', recoverableRefs = [], extraText = '' } = {}) {
  const counts = {};
  for (const [kind, n] of Object.entries(kinds || {})) {
    if (Number.isFinite(n) && n > 0) counts[kind] = (counts[kind] || 0) + n;
  }
  const parts = Object.entries(counts).map(([kind, n]) => `${n} ${kind}`);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const forgotten = `[forgotten: ${parts.length ? parts.join(', ') : `${total || 1} items`}; recall available]`;
  const lines = [forgotten];
  if (summary) lines.push(`摘要（非原文）：${summary}`);
  if (reason) lines.push(`原因：${reason}`);
  if (Array.isArray(recoverableRefs) && recoverableRefs.length) {
    lines.push(`可恢复指针：${recoverableRefs.slice(0, 6).join(' | ')}`);
  }
  lines.push('旧原文不会自动解压/回灌；需要细节请重新检索源文件或显式 recall。');
  if (extraText) lines.push('', String(extraText));
  return lines.join('\n');
}

/**
 * Replace a validated balanced surface range with a tombstone checkpoint using
 * the DSH compaction event contract (compaction/start → summary → replacement
 * user/message → compaction/end). No LLM call is made.
 */
export async function executeForgetRange(agent, {
  start, end, summary = '', reason = '', kinds = {}, recoverableRefs = [], extraText = '',
  actor = 'user', mode = 'idle', installDir = resolveDshInstallDir(),
  sourceCommandId = undefined, helpers: helperOverride = null,
} = {}) {
  const session = agent?.session;
  if (!session || typeof session.append !== 'function' || !session.surface) throw new Error('forget: session surface is not available');
  if (hasActiveCompaction(session)) throw new Error('forget: compaction already in progress');
  const helpers = helperOverride || await loadDshHelpers(installDir);
  const nodes = Array.from(session.surface.nodes || []);
  const startIdx = nodes.indexOf(start);
  const endIdx = nodes.indexOf(end);
  if (startIdx < 0 || endIdx < 0 || startIdx > endIdx) throw new Error('forget: selected range is not on the current surface');
  if (startIdx === 0) {
    const head = eventAt(session, nodes[0]);
    if (head?.type === 'system/message') throw new Error('forget: cannot include the protected system head');
  }
  if (!helpers.toolPairingBalancedBefore(session, start) || !helpers.toolPairingBalancedAfter(session, end)) {
    throw new Error('forget: selected range is not tool-pairing balanced');
  }
  const openTurn = openTurnOf(session);
  let owner = null;
  if (mode === 'auto') {
    if (openTurn === null) throw new Error('forget: automatic forget requires an open turn');
    owner = openTurn;
  } else {
    if (openTurn !== null) throw new Error('forget: manual forget requires an idle session');
  }
  // Synchronous lock recheck immediately before appending compaction/start:
  // another async path may have claimed the durable lock while helpers loaded.
  if (hasActiveCompaction(session)) throw new Error('forget: compaction already in progress');
  const shadowedSeqs = nodes.slice(startIdx, endIdx + 1);
  const estimated = estimateTokensForRange(session, shadowedSeqs);
  const compactionId = randomUUID();
  const lifecycle = {
    compactionId,
    ...(sourceCommandId ? { sourceCommandId } : {}),
    turn: owner,
  };
  const summaryText = summary || 'direction-layer tombstone (no summary model call)';
  const summaryBlocks = [{ type: 'text', text: summaryText }];
  const startEvent = session.append('compaction/start', lifecycle);
  let closed = false;
  try {
    const checkpointMessage = helpers.createUserMessage({
      content: [{ type: 'text', text: visibleTombstoneText({ summary, kinds, reason, recoverableRefs, extraText }) }],
      source: helpers.compactCheckpointSource(compactionId),
    });
    const summaryEvent = session.append('compaction/summary', {
      compactionId,
      ...(sourceCommandId ? { sourceCommandId } : {}),
      summary: summaryBlocks,
      shadowedRange: { start, end },
      shadowedSeqs: [...shadowedSeqs],
      shadowedTokenCount: estimated.tokens,
      provider: 'direction-layer',
      model: 'tombstone',
    });
    session.append('user/message', checkpointMessage, {
      surfaceOp: { op: 'replace', startSeq: start, endSeq: end },
      sourceEventSeqs: [startEvent.seq, summaryEvent.seq, ...shadowedSeqs],
    });
    const endEvent = session.append('compaction/end', lifecycle);
    closed = true;
    return {
      compactionId,
      ...(sourceCommandId ? { sourceCommandId } : {}),
      startSeq: startEvent.seq,
      summarySeq: summaryEvent.seq,
      endSeq: endEvent.seq,
      summary: summaryBlocks,
      shadowedRange: { start, end },
      shadowedSeqs: [...shadowedSeqs],
      shadowedChars: estimated.chars,
      shadowedTokenCount: estimated.tokens,
      kind: 'tombstone',
      actor,
    };
  } finally {
    if (!closed) {
      try { session.append('compaction/end', { ...lifecycle, error: 'forget failed before commit' }); } catch { /* best effort */ }
    }
  }
}

/** Rough context pressure estimate for automatic forgetting decisions. */
export function estimateSessionChars(session) {
  try {
    const messages = session?.deriveMessages?.();
    if (!Array.isArray(messages)) return 0;
    let total = 0;
    for (const message of messages) {
      try { total += JSON.stringify(message).length; } catch { /* ignore */ }
    }
    return total;
  } catch {
    return 0;
  }
}

export function contextTextForForget(kind = 'forgotten_history', count = 1) {
  return { [kind]: count };
}

// ---------------------------------------------------------------------------
// V0.6 direction-aware, cache-aware forgetting policy
// ---------------------------------------------------------------------------

export const BLOCKING_MEMORY_BLOCKERS = new Set([
  'disputed_items', 'open_conflicts', 'pending_promotions',
  'stale_required_artifacts', 'stale_facts',
]);

/**
 * Guard for caller-selected surface spans arriving from compaction backends
 * (e.g. DSH basic's dynamic compactRegion dispatch). Such spans bypass
 * planDirectedForget's selection, so they must still obey the direction layer's
 * active state, blocker, current-phase, user-instruction and evidence rules.
 */
export function explicitRangeGuard(session, state, { shadowedSeqs = [] } = {}) {
  if (!state?.active) return { ok: false, reason: 'layer_inactive' };
  if (state.paused) return { ok: false, reason: 'layer_paused' };
  if (state.completed) return { ok: false, reason: 'layer_completed' };
  if (!state.card?.initialized) return { ok: false, reason: 'card_not_initialized' };
  const ready = isDoneReady(state);
  const blockers = ready.blockers.filter((b) => BLOCKING_MEMORY_BLOCKERS.has(b));
  if (blockers.length) return { ok: false, reason: 'blocked_by_memory_blockers', blockers };
  if (Array.isArray(state.memory?.escalations) && state.memory.escalations.length > 0) {
    return { ok: false, reason: 'rehydration_escalated' };
  }
  const phaseBoundary = Number.isSafeInteger(state.card?.atSeq) ? state.card.atSeq + 1 : null;
  for (const seq of shadowedSeqs) {
    if (phaseBoundary !== null && seq >= phaseBoundary) {
      return { ok: false, reason: 'current_phase_protected', seq };
    }
    const event = nodeEvent(session, seq);
    if (event?.type === 'user/message' && event?.data?.source?.kind !== 'compact-checkpoint') {
      return { ok: false, reason: 'user_instructions_protected', seq };
    }
  }
  const protectedEvidence = collectProtectedEvidence(state, session);
  const evidenceSeqs = new Set(protectedEvidence.seqs.map((s) => s.seq));
  for (const seq of shadowedSeqs) {
    if (evidenceSeqs.has(seq)) return { ok: false, reason: 'evidence_protected', seq };
  }
  return { ok: true, reason: 'ok' };
}

function nodeEvent(session, seq) {
  return eventAt(session, seq);
}

function isCheckpointEvent(event) {
  const source = event?.data?.source ?? event?.data?.message?.source;
  return event?.type === 'user/message' && source?.kind === 'compact-checkpoint';
}

function isRealUserEvent(event) {
  if (event?.type !== 'user/message') return false;
  const source = event?.data?.source ?? event?.data?.message?.source;
  return source?.kind === 'user';
}

function nodeChars(session, seq) {
  const event = nodeEvent(session, seq);
  if (!event) return 0;
  try {
    const message = typeof session.deriveEventMessage === 'function' ? session.deriveEventMessage(event) : null;
    return message ? JSON.stringify(message).length : JSON.stringify(event.data ?? event).length;
  } catch {
    try { return JSON.stringify(event.data ?? {}).length; } catch { return 0; }
  }
}

/**
 * Collect the surface seqs of Host evidence that is still referenced by the
 * active direction state. Only evidence the long-term state actually depends on
 * is protected; unreferenced old tool output can still be forgotten.
 */
export function collectProtectedEvidence(state, session = null) {
  const memory = state?.memory;
  const refs = [];
  const add = (list) => {
    if (Array.isArray(list)) for (const ref of list) { const id = refId(ref); if (id) refs.push(id); }
  };
  add(state?.card?.evidence_refs);
  if (memory) {
    for (const f of memory.verified_facts || []) if (f.status === 'active') add(f.evidence_refs);
    for (const d of memory.decisions || []) if (d.status === 'active') add(d.evidence_refs);
    for (const c of memory.constraints || []) if (c.status === 'active') add(c.evidence_refs);
    for (const a of memory.artifacts || []) if (a.status === 'active' || a.status === 'unresolved') add(a.evidence_refs);
    for (const h of memory.hypotheses || []) if (h.status === 'open') add(h.evidence_refs);
    for (const q of memory.promoteQueue || []) if (q.status === 'pending') add(q.evidence_refs);
  }
  const wanted = new Set(refs);
  const protectedEvidence = [];
  const seqReasons = new Map();
  if (wanted.size === 0) return { seqs: [], bySeq: seqReasons, refs: [...wanted] };
  // Resolve tool/result seq by callId from the authoritative session surface
  // when available. This tolerates a tools/result observer firing before the
  // final result event was stamped, or an evidence ledger restored from disk.
  const callSeq = new Map();
  if (session && typeof session.eventAt === 'function') {
    const seq = Number(session.seq);
    if (Number.isSafeInteger(seq) && seq > 0) {
      for (let i = seq - 1; i >= 0; i -= 1) {
        const event = eventAt(session, i);
        if (event?.type !== 'tool/result') continue;
        const id = event.data?.message?.toolCallId || event.data?.message?.source?.callId || event.data?.toolCallId;
        if (id && !callSeq.has(id)) callSeq.set(id, event.seq ?? i);
      }
    }
  }
  for (const entry of memory?.evidenceLedger || []) {
    if (!entry) continue;
    const matched = wanted.has(entry.id) || (entry.callId && wanted.has(entry.callId));
    if (!matched) continue;
    const resolvedSeq = entry.callId && callSeq.has(entry.callId) ? callSeq.get(entry.callId) : entry.seq;
    if (!Number.isSafeInteger(resolvedSeq)) continue;
    const reason = `evidence:${entry.id}${entry.callId ? `(${entry.callId})` : ''}`;
    protectedEvidence.push({ seq: resolvedSeq, evidenceId: entry.id, callId: entry.callId || null, reason });
    if (!seqReasons.has(resolvedSeq)) seqReasons.set(resolvedSeq, []);
    seqReasons.get(resolvedSeq).push(reason);
  }
  return { seqs: protectedEvidence, bySeq: seqReasons, refs: [...wanted] };
}

/**
 * Direction-aware + cache-aware automatic forget planner.
 *
 * Rules (all recorded in the returned audit object):
 *  - only active, non-paused, non-completed runs with an initialized card;
 *  - no open conflicts/disputed facts/pending promotions/stale artifacts or
 *    rehydration escalations (memory must be stable before anything is removed);
 *  - current phase is protected: nodes after the latest direction checkpoint
 *    (`state.card.atSeq`) and the latest real user turn stay intact;
 *  - recent tail nodes are protected;
 *  - Host evidence referenced by active facts/decisions/constraints/artifacts is
 *    protected by its tool/result seq;
 *  - only completed phases are candidates, preferring the latest completed
 *    suffix (tail-first) so the older stable prefix remains cacheable;
 *  - an existing first checkpoint is kept as a stable prefix anchor;
 *  - the start is aligned to an approximate provider cache block when possible;
 *  - the whole selected span is replaced in one tombstone transaction.
 */
/**
 * Rate-limit audit samples for auto-forget decisions that did not execute.
 * `below_threshold` samples are the only way to distinguish "mechanism did not
 * run" from "candidate was X chars short". Record the first decision for a
 * reason/turn, re-record below_threshold when candidate chars advance by at
 * least 10% of required (or cross 80%), and record reason/turn changes.
 */
export function shouldRecordForgetDecision(previous, evaluation, { turn = null } = {}) {
  if (!evaluation || evaluation.allow === true) return false;
  const reason = typeof evaluation.reason === 'string' ? evaluation.reason : 'unknown';
  if (!previous || previous.reason !== reason) return true;
  if (turn !== null && previous.turn !== turn) return true;
  if (reason !== 'below_threshold') return false;
  const candidate = Number.isFinite(evaluation.reclaimChars) ? evaluation.reclaimChars : null;
  const required = Number.isFinite(evaluation.requiredChars) ? evaluation.requiredChars : null;
  if (candidate === null || required === null) return false;
  const previousCandidate = Number.isFinite(previous.candidateChars) ? previous.candidateChars : null;
  if (previousCandidate === null) return true;
  const step = required > 0 ? Math.max(1, Math.ceil(required * 0.1)) : 1;
  if (candidate - previousCandidate >= step) return true;
  const near = required > 0 ? required * 0.8 : 0;
  if (candidate >= near && previousCandidate < near) return true;
  return false;
}

export function planDirectedForget(session, state, {
  retainTailNodes = 4, thresholdChars = 0, cacheBlockTokens = 512, stablePrefix = true, helpers = null,
  maximize = false,
} = {}) {
  const nodes = Array.from(session?.surface?.nodes || []);
  const memory = state?.memory;
  const directionVersion = Number.isFinite(state?.card?.version) ? state.card.version : null;
  const base = {
    policy: 'direction-aware-v1',
    directionVersion,
    protectedSeqs: [],
    protectedReasons: {},
    protectedEvidence: [],
    blockers: [],
    rules: [],
  };
  const deny = (reason, extra = {}) => ({ allow: false, reason, plan: null, ...base, ...extra, rules: [...base.rules, ...(extra.rules || [])] });

  if (!state?.active) return deny('layer_inactive');
  if (state.paused) return deny('layer_paused');
  if (state.completed) return deny('layer_completed');
  if (!state.card?.initialized) return deny('card_not_initialized');
  const ready = isDoneReady(state);
  const blockers = ready.blockers.filter((b) => BLOCKING_MEMORY_BLOCKERS.has(b));
  if (blockers.length) return deny('blocked_by_memory_blockers', { blockers });
  if (Array.isArray(memory?.escalations) && memory.escalations.length > 0) {
    return deny('rehydration_escalated', { escalations: memory.escalations.length });
  }
  base.rules.push('direction_active', 'card_initialized', 'memory_stable');

  const keep = Math.max(0, Math.trunc(Number(retainTailNodes) || 0));
  if (nodes.length === 0) return deny('empty_surface');
  let first = 0;
  const headEvent = nodeEvent(session, nodes[0]);
  if (headEvent?.type === 'system/message') first = 1;
  let stablePrefixSeq = null;
  if (stablePrefix && first < nodes.length && isCheckpointEvent(nodeEvent(session, nodes[first]))) {
    stablePrefixSeq = nodes[first];
    first += 1;
  }
  if (first >= nodes.length) return deny('no_candidate_nodes');

  // Phase boundary: the current phase starts after the latest direction
  // checkpoint and includes the latest real user turn. Everything before it is
  // a completed phase eligible for forgetting.
  const directionSeq = Number.isSafeInteger(state.card?.atSeq) ? state.card.atSeq : null;
  let lastUserIdx = -1;
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    if (isRealUserEvent(nodeEvent(session, nodes[i]))) { lastUserIdx = i; break; }
  }
  let phaseStartSeq = 0;
  let phaseSource = 'none';
  if (directionSeq !== null) {
    phaseStartSeq = directionSeq + 1;
    phaseSource = 'direction_update';
  }
  if (lastUserIdx >= 0) {
    const userSeq = nodes[lastUserIdx];
    if (userSeq >= phaseStartSeq) {
      phaseStartSeq = userSeq;
      phaseSource = phaseSource === 'direction_update' ? 'user_turn_and_direction' : 'user_turn';
    }
  }
  if (phaseStartSeq <= 0) return deny('no_phase_boundary');
  base.rules.push('completed_phases_only');

  const boundaryIdx = nodes.findIndex((seq) => seq >= phaseStartSeq);
  const endLimitIdx = Math.min((boundaryIdx < 0 ? nodes.length : boundaryIdx) - 1, nodes.length - 1 - keep);
  if (endLimitIdx < first) return deny('no_completed_phase');

  const evidence = collectProtectedEvidence(state, session);
  base.protectedEvidence = evidence.seqs;
  const protectedReasons = new Map();
  const protect = (seq, reason) => {
    if (!protectedReasons.has(seq)) protectedReasons.set(seq, []);
    if (!protectedReasons.get(seq).includes(reason)) protectedReasons.get(seq).push(reason);
  };
  for (let i = 0; i < nodes.length; i += 1) {
    const seq = nodes[i];
    const event = nodeEvent(session, seq);
    if (i === 0 && event?.type === 'system/message') protect(seq, 'system_head');
    if (stablePrefixSeq !== null && seq === stablePrefixSeq) protect(seq, 'stable_prefix_checkpoint');
    if (i > nodes.length - 1 - keep) protect(seq, 'retain_tail');
    if (seq >= phaseStartSeq) protect(seq, 'current_phase');
    // User instructions are never treated as disposable intermediate output.
    // Completed phases may still forget assistant/tool spans between them.
    if (isRealUserEvent(event)) protect(seq, 'user_instruction');
    for (const reason of evidence.bySeq.get(seq) || []) protect(seq, reason);
    if (!event) protect(seq, 'missing_event');
  }
  for (const [seq, reasons] of protectedReasons.entries()) base.protectedReasons[seq] = reasons;
  base.protectedSeqs = [...protectedReasons.keys()].sort((a, b) => a - b);

  // Latest completed node with a safe balanced end. Protected or unbalanced end
  // nodes stay untouched; earlier completed nodes may still be forgotten.
  let endIdx = endLimitIdx;
  while (endIdx >= first) {
    const seq = nodes[endIdx];
    if (protectedReasons.has(seq)) { endIdx -= 1; continue; }
    if (helpers && !helpers.toolPairingBalancedAfter(session, seq)) { endIdx -= 1; continue; }
    break;
  }
  if (endIdx < first) return deny('no_safe_completed_span');
  // Contiguous allowed suffix: stop at the newest protected node inside the
  // completed range (evidence or an older stable checkpoint).
  let lowIdx = endIdx;
  while (lowIdx >= first && !protectedReasons.has(nodes[lowIdx])) lowIdx -= 1;
  lowIdx += 1;
  if (lowIdx > endIdx) return deny('no_safe_completed_span');

  const cum = new Array(nodes.length + 1).fill(0);
  for (let i = 0; i < nodes.length; i += 1) cum[i + 1] = cum[i] + nodeChars(session, nodes[i]);
  const spanChars = (startIdx) => cum[endIdx + 1] - cum[startIdx];
  const balancedStart = (idx) => !helpers || helpers.toolPairingBalancedBefore(session, nodes[idx]);
  const block = Math.max(0, Math.trunc(Number(cacheBlockTokens) || 0));
  // Cache-aware batching: round the reclaim target UP to whole approximate
  // cache blocks, so a forget never changes only a sliver of a block. Exact
  // start-offset alignment is still attempted first (below) when message
  // boundaries happen to land on a block boundary.
  const rawThresholdChars = Math.max(0, Number(thresholdChars) || 0);
  const rawThresholdTokens = Math.ceil(rawThresholdChars / 4);
  const batchTargetTokens = block > 0 && !maximize
    ? Math.max(block, Math.ceil(rawThresholdTokens / block) * block)
    : rawThresholdTokens;
  const requiredChars = maximize ? 0 : Math.max(rawThresholdChars, batchTargetTokens * 4);
  const alignedStart = (idx) => {
    if (!block) return true;
    const beforeChars = cum[idx];
    const beforeTokens = Math.round(beforeChars / 4);
    return beforeTokens % block === 0;
  };
  const pickStart = (requireAligned) => {
    if (maximize) {
      // Emergency recovery: free as much completed, unprotected history as the
      // direction rules allow (earliest safe start), rather than the smallest
      // tail-first batch.
      for (let startIdx = lowIdx; startIdx <= endIdx; startIdx += 1) {
        if (!balancedStart(startIdx)) continue;
        if (requireAligned && !alignedStart(startIdx)) continue;
        return startIdx;
      }
      return null;
    }
    for (let startIdx = endIdx; startIdx >= lowIdx; startIdx -= 1) {
      if (spanChars(startIdx) < requiredChars) continue;
      if (!balancedStart(startIdx)) continue;
      if (requireAligned && !alignedStart(startIdx)) continue;
      return startIdx;
    }
    return null;
  };
  let startIdx = block > 0 ? pickStart(true) : null;
  let cacheAligned = startIdx !== null;
  if (startIdx === null) startIdx = pickStart(false);
  if (startIdx === null) {
    return deny('below_threshold', {
      reclaimChars: spanChars(lowIdx),
      requiredChars,
      rawThresholdChars,
      batchTargetTokens,
      availableChars: spanChars(lowIdx),
    });
  }
  const shadowedSeqs = nodes.slice(startIdx, endIdx + 1);
  const chars = spanChars(startIdx);
  base.rules.push('current_phase_protected', 'tail_protected', 'evidence_protected', 'user_instructions_protected', 'tail_first_batch');
  if (stablePrefixSeq !== null) base.rules.push('stable_prefix_checkpoint_kept');
  if (block > 0) {
    if (!maximize) base.rules.push('cache_block_batch_aligned');
    base.rules.push(cacheAligned ? 'cache_block_start_aligned' : 'cache_block_start_unaligned');
  }
  if (requiredChars > 0) base.rules.push('threshold_met');
  const startTokenOffset = Math.round(cum[startIdx] / 4);
  return {
    allow: true,
    reason: 'ok',
    ...base,
    blockers: [],
    rules: [...base.rules, 'single_tombstone_batch'],
    plan: {
      start: nodes[startIdx],
      end: nodes[endIdx],
      startIdx,
      endIdx,
      shadowedSeqs,
      shadowedChars: chars,
      shadowedTokens: Math.ceil(chars / 4),
      lowIdx,
      directionVersion,
      phase: {
        direction_version: directionVersion,
        boundary_seq: phaseStartSeq,
        boundary_source: phaseSource,
        completed_start_seq: nodes[startIdx],
        completed_end_seq: nodes[endIdx],
        completed_nodes: shadowedSeqs.length,
      },
      cache: {
        blockTokens: block,
        batchAligned: block > 0 && !maximize,
        startAligned: cacheAligned,
        aligned: block > 0 && !maximize && cacheAligned,
        batchTargetTokens,
        requiredChars,
        startTokenOffset,
        stablePrefixSeq,
        invalidationFromSeq: nodes[startIdx],
      },
      stablePrefixSeq,
      evidenceProtected: evidence.seqs,
    },
  };
}
