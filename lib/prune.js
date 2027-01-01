/**
 * P0-2 tool-output Prune planner (EXECUTION-PLAN §12.6, Anthropic
 * clear_tool_uses_20250919 parameter design).
 *
 * Pure planning function — no runtime mutation, no LLM calls. The runtime
 * executor applies plan.pruned replacements on the surface.
 *
 * Semantics:
 *  - Candidates: past `tool/result` nodes whose payload exceeds maxCharsPerResult.
 *  - keepLastN: the N most recent tool results are never pruned (fresh context).
 *  - excludeTools: tool names never pruned (allowlist complement).
 *  - Replacement: head + fingerprint + pointer text the model can still see.
 *  - Gate: SHARED amortization gate (lib/amortization.js). Cache rewrite for a
 *    batch = tokens from the FIRST pruned node to session end (prefix cache:
 *    additional later breaks add no cost). Batch passes only when
 *    Σ(release) >= factor × rewrite — same gate as multi-transaction forget.
 *  - trigger: no plan unless eligible payload exceeds triggerChars (cheap no-op
 *    for small sessions).
 */
import { createHash } from 'node:crypto';
import { amortizationGate, AMORTIZATION_FACTOR } from './amortization.js';
import { hasActiveCompaction } from './context.js';

const DEFAULTS = {
  triggerChars: 0,
  maxCharsPerResult: 20000,
  headChars: 400,
  tailChars: 200,
  keepLastN: 3,
  excludeTools: [],
  factor: AMORTIZATION_FACTOR,
  charsPerToken: 4,
};

/**
 * Index `tool/call.callId -> name` from the authoritative session log.
 * Real persisted `tool/result` events carry only callId (message.toolCallId /
 * message.source.callId), never the tool name, so excludeTools cannot work
 * without resolving the matching `tool/call`.
 */
function toolCallNameIndex(session) {
  const index = new Map();
  const seq = Number(session?.seq);
  if (!Number.isSafeInteger(seq) || seq <= 0 || typeof session.eventAt !== 'function') return index;
  for (let i = seq - 1; i >= 0; i -= 1) {
    const ev = session.eventAt(i);
    if (ev?.type !== 'tool/call') continue;
    const d = ev.data ?? {};
    if (typeof d.callId === 'string' && typeof d.name === 'string' && !index.has(d.callId)) {
      index.set(d.callId, d.name);
    }
  }
  return index;
}

function resultPayload(event, nameIndex) {
  if (!event) return null;
  if (event.type !== 'tool/result') return null;
  const d = event.data ?? {};
  // Real DSH shape: data.message.{content,source}. Simplified/legacy shapes
  // (data.content / data.output / data.text) stay supported for tests.
  const message = d.message ?? d;
  const raw = message?.content ?? d.content ?? d.output ?? d.text ?? '';
  let text;
  if (typeof raw === 'string') text = raw;
  else if (Array.isArray(raw)) text = raw.map((block) => (block?.type === 'text' ? String(block.text ?? '') : '')).join('\n');
  else text = JSON.stringify(raw ?? '');
  const callId = [message?.toolCallId, message?.source?.callId, d.toolCallId, d.callId]
    .find((value) => typeof value === 'string' && value.length > 0) ?? null;
  const explicitName = [d.name, message?.name]
    .find((value) => typeof value === 'string' && value.length > 0) ?? null;
  const name = explicitName || (callId && nameIndex?.get(callId)) || callId || 'unknown';
  return { name, callId, text, nameResolved: Boolean(explicitName || (callId && nameIndex?.has(callId))) };
}

function replacementText({ name, text, headChars, tailChars, originalChars }) {
  const head = text.slice(0, headChars);
  const tail = originalChars > headChars + tailChars ? text.slice(-tailChars) : '';
  const fp = createHash('sha256').update(text).digest('hex').slice(0, 16);
  return `[pruned tool output ${name}: ${originalChars} chars | sha256:${fp} | head+${tail ? 'tail' : 'head'} retained | recoverable from original tool transcript]` +
    (head ? `\n${head}` : '') +
    (tail ? `\n…\n${tail}` : '');
}

/**
 * @param {object} session - { surface:{nodes}, eventAt(seq) }
 * @param {object} [opts] - see DEFAULTS
 * @returns {{allow:boolean, reason:string, protectedCounts:object,
 *            plan?:{pruned:Array<{seq,name,replacement,releasedChars}>,
 *                    releasedChars:number, releasedTokens:number,
 *                    cacheRewriteTokens:number, firstPrunedSeq:number|null}}}
 */
export function planToolOutputPrune(session, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const nodes = session?.surface?.nodes ?? [];
  const protectedCounts = {};

  // Collect tool-result candidates oldest → newest.
  const toolSeqs = [];
  for (const seq of nodes) {
    const ev = session.eventAt?.(seq);
    if (ev && ev.type === 'tool/result') toolSeqs.push(seq);
  }
  const protectedRecent = o.keepLastN > 0 ? toolSeqs.slice(-o.keepLastN) : [];
  const recentSet = new Set(protectedRecent);
  const excluded = new Set(o.excludeTools);
  const nameIndex = toolCallNameIndex(session);

  const eligible = [];
  for (const seq of toolSeqs) {
    const ev = session.eventAt(seq);
    const p = resultPayload(ev, nameIndex);
    if (!p) continue;
    if (recentSet.has(seq)) { protectedCounts.keep_last_n = (protectedCounts.keep_last_n ?? 0) + 1; continue; }
    // Conservative fallback: when an exclusion list is configured and the
    // tool name cannot be resolved, never silently prune a potentially
    // excluded direction-layer result.
    if (excluded.size > 0 && !p.nameResolved) {
      protectedCounts.unresolved_tool_name = (protectedCounts.unresolved_tool_name ?? 0) + 1;
      continue;
    }
    if (excluded.has(p.name)) { protectedCounts.excluded_tool = (protectedCounts.excluded_tool ?? 0) + 1; continue; }
    if (p.text.length <= o.maxCharsPerResult) { protectedCounts.under_max_chars = (protectedCounts.under_max_chars ?? 0) + 1; continue; }
    eligible.push({ seq, ...p });
  }

  if (!eligible.length) {
    return { allow: false, reason: 'no_eligible_results', protectedCounts };
  }
  const eligibleChars = eligible.reduce((a, e) => a + e.text.length, 0);
  if (eligibleChars <= o.triggerChars) {
    return { allow: false, reason: 'below_trigger', protectedCounts };
  }

  const firstPrunedSeq = eligible[0].seq;
  // Prefix cache: everything from the FIRST pruned node onward is re-sent —
  // but pruned nodes re-send their small REPLACEMENTS, not the originals.
  const pruneBySeq = new Map(eligible.map((e) => [e.seq, e]));
  let reSendChars = 0;
  let started = false;
  for (const seq of nodes) {
    if (seq === firstPrunedSeq) started = true;
    if (!started) continue;
    const ev = session.eventAt(seq);
    const p = resultPayload(ev);
    if (p && pruneBySeq.has(seq)) {
      // originals are dropped; the replacement is added in the second pass
      continue;
    }
    reSendChars += p ? p.text.length : JSON.stringify(ev?.data ?? {}).length;
  }

  const pruned = [];
  let releasedChars = 0;
  for (const e of eligible) {
    const replacement = replacementText({ name: e.name, text: e.text, headChars: o.headChars, tailChars: o.tailChars, originalChars: e.text.length });
    const gain = e.text.length - replacement.length;
    if (gain <= 0) { protectedCounts.no_gain = (protectedCounts.no_gain ?? 0) + 1; reSendChars += e.text.length; continue; }
    pruned.push({ seq: e.seq, name: e.name, replacement, releasedChars: gain });
    releasedChars += gain;
    reSendChars += replacement.length;
  }

  const cacheRewriteTokens = Math.ceil(reSendChars / o.charsPerToken);
  const releasedTokens = Math.ceil(releasedChars / o.charsPerToken);
  const gate = amortizationGate([{ releaseTokens: releasedTokens, cacheRewriteTokens: cacheRewriteTokens }], { factor: o.factor });
  if (!gate.allow) {
    return {
      allow: false,
      reason: 'amortization_gate_denied',
      protectedCounts,
      diagnostics: { ...gate, eligibleCount: pruned.length, firstPrunedSeq },
    };
  }

  return {
    allow: true,
    reason: 'ok',
    protectedCounts,
    plan: {
      pruned,
      releasedChars,
      releasedTokens,
      cacheRewriteTokens,
      firstPrunedSeq,
    },
    diagnostics: { gate: { ratio: gate.ratio, factor: gate.factor } },
  };
}

// ---------------------------------------------------------------------------
// Runtime executor (official DSH protocol, EXECUTION-PLAN §12.6 / §12.2 P-C)
//
// The host ships `@deepseek-ai/dsh-compaction-tool-result-pruner`, which fixes
// the on-log protocol every consumer (token meter, replay, compaction-basic)
// relies on:
//   1. a `compaction/prune` shadow-price event immediately BEFORE the
//      replacement, pricing the shadowed node;
//   2. a new `tool/result` event that replaces the original single surface node
//      via `surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }` and cites
//      the original via `sourceEventSeqs: [seq]`.
// Differences from the official package (documented, intentional):
//   - candidates come from our policy planner (exclude_tools / keepLastN /
//     amortization gate / direction-layer audit), not from overflow recovery;
//   - the replacement text carries a sha256 fingerprint + recovery pointer
//     instead of the bare "middle pruned" marker;
//   - non-text blocks are preserved after the replacement text block (official
//     keeps them interleaved at original positions).
// Partial-failure semantics (§12.2 P-C): one rejected candidate never blocks
// the remaining ones; landed replacements stay durable and failures are
// reported for retry on the next pass.
// ---------------------------------------------------------------------------

function messageContentBlocks(event) {
  const d = event?.data ?? {};
  const message = d.message ?? d;
  const content = message?.content;
  if (Array.isArray(content)) return { message, content, blocks: content };
  if (typeof d.content === 'string') return { message, content: d.content, blocks: [{ type: 'text', text: d.content }] };
  return { message, content: '', blocks: [] };
}

/** Build the replacement content blocks: pruned text first, rich blocks kept. */
function replacementContent(originalBlocks, replacement) {
  const rich = originalBlocks.filter((block) => block && block.type !== 'text');
  const out = [{ type: 'text', text: replacement }];
  return rich.length ? [...out, ...rich] : out;
}

/**
 * Apply a prune plan produced by planToolOutputPrune to the live session
 * surface, following the official compaction/prune protocol.
 *
 * @param {object} agent - { session } with append/surface/eventAt.
 * @param {object} plan - planToolOutputPrune().plan.
 * @param {object} [opts] - { reason, actor, at, estimateMessage(originalMessage): number }
 * @returns {{pruned:Array, failed:Array, charsRemoved:number, partial:boolean}}
 * @throws when no session surface is available or a compaction is already active.
 */
export async function executeToolOutputPrune(agent, plan, {
  reason = 'tool-output prune', actor = 'system', at = Date.now(), estimateMessage = null,
} = {}) {
  const session = agent?.session;
  if (!session || typeof session.append !== 'function' || !session.surface) {
    throw new Error('prune: session surface is not available');
  }
  if (hasActiveCompaction(session)) throw new Error('prune: compaction already in progress');
  const landed = [];
  const failed = [];
  let charsRemoved = 0;
  for (const entry of plan?.pruned ?? []) {
    try {
      const event = session.eventAt?.(entry.seq);
      if (!event || event.type !== 'tool/result') {
        failed.push({ seq: entry.seq, reason: 'event_changed' });
        continue;
      }
      const { message, blocks } = messageContentBlocks(event);
      const charsBefore = blocks.reduce((a, block) => a + (block?.type === 'text' ? String(block.text).length : 0), 0);
      const shadowTokens = typeof estimateMessage === 'function'
        ? Math.max(1, Math.ceil(Number(estimateMessage(message)) || 0))
        : Math.max(1, Math.ceil(charsBefore / 4));
      session.append('compaction/prune', {
        shadowedRange: { start: entry.seq, end: entry.seq },
        shadowedSeqs: [entry.seq],
        shadowedTokenCount: shadowTokens,
        reason,
        actor,
        at,
        prunedBy: 'direction-layer',
      });
      session.append('tool/result', {
        ...(event.data ?? {}),
        message: { ...message, content: replacementContent(blocks, entry.replacement) },
      }, {
        surfaceOp: { op: 'replace', startSeq: entry.seq, endSeq: entry.seq },
        sourceEventSeqs: [entry.seq],
      });
      landed.push({ seq: entry.seq, name: entry.name, charsBefore, charsAfter: entry.replacement.length });
      charsRemoved += Math.max(0, charsBefore - entry.replacement.length);
    } catch (error) {
      failed.push({ seq: entry.seq, reason: String(error?.message ?? error).slice(0, 200) });
    }
  }
  return { pruned: landed, failed, charsRemoved, partial: failed.length > 0 };
}

/**
 * Observability for prune/forget orthogonality (EXECUTION-PLAN §12.7): the set
 * of seqs the forget planner can see as "produced by prune". The forget
 * planner reads the post-prune surface, where a replaced node sits at the
 * REPLACEMENT event's seq (the original seq leaves the surface), so the union
 * of shadowed source seqs and replacement seqs is reported; overlap against
 * forget candidates only ever matches the replacement seqs, keeping the count
 * correct. The `[pruned tool output` fingerprint marker in the replacement
 * payload is the shape-agnostic signal (append opts like surfaceOp /
 * sourceEventSeqs may not be exposed by every host's eventAt).
 *
 * Scans the full event log (shadow-price events are log entries, not surface
 * nodes — same access pattern as inspectCompactionLock).
 *
 * @param {object} session - { seq:number, eventAt(seq) }
 * @returns {number[]} sorted seqs handled by prune (originals + replacements).
 */
export function pruneHandledSeqs(session) {
  const seq = Number(session?.seq);
  if (!Number.isSafeInteger(seq) || seq <= 0 || typeof session?.eventAt !== 'function') return [];
  const handled = new Set();
  for (let i = 0; i < seq; i += 1) {
    const ev = session.eventAt(i);
    if (!ev) continue;
    if (ev.type === 'compaction/prune') {
      for (const s of ev.data?.shadowedSeqs ?? []) handled.add(s);
      continue;
    }
    if (ev.type === 'tool/result') {
      const p = resultPayload(ev);
      if (p && p.text.includes('[pruned tool output')) handled.add(ev.seq ?? i);
    }
  }
  return [...handled].sort((a, b) => a - b);
}
