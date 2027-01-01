/**
 * Offline shadow evaluation of DSH-style tombstones on WorkBuddy transcripts.
 *
 * Semantics are taken verbatim from lib/memory.js (recordForget / memoryRecall):
 *   - one tombstone per forget span, model-visible only as a one-line count;
 *   - `recoverable_refs` is capped at TOMBSTONE_REF_CAP (20) strings;
 *   - explicit `direction_memory(action="recall", tombstone_id=...)` returns
 *     the tombstone AUDIT DETAIL (summary + refs + ctx), NOT the shadowed tool
 *     output itself; the model must still re-read / re-run via the pointer;
 *   - reaching DEFAULT_REHYDRATION_THRESHOLD (2) escalates and stops forgetting.
 *
 * This module measures what happens if every WorkBuddy <cb_summary> compaction
 * were such a tombstone batch, using G2 outcome labels from
 * workbuddy/lib/g2-rereference.mjs. All timing/key signals come solely from
 * lib/forget-timing.js. Observation only; never wired into a gate.
 */
import {
  DEFAULT_REHYDRATION_THRESHOLD,
  TOMBSTONE_REF_CAP,
  TOMBSTONE_REF_MAX_CHARS,
} from '../../lib/memory.js';
import { describeCall, callMatchesKey, aliasesOf, SHELL_TOOLS } from './g2-rereference.mjs';

export { DEFAULT_REHYDRATION_THRESHOLD, TOMBSTONE_REF_CAP, TOMBSTONE_REF_MAX_CHARS };

/** Approximate chars of the model-visible `[forgotten: ...; recall available]` line. */
export const ONE_LINE_CHARS = 64;

export const keyKindOf = (origTool) => (SHELL_TOOLS.has(origTool) ? 'command' : 'path');

/**
 * A keyed shadowed node is STALE when an Edit/Write call on one of its aliases
 * occurred in (node.seq, planSeq): the shadowed tool result no longer reflects
 * current state, so recalling it cannot serve a later demand for that key.
 *
 * Structural note: such a call is by definition a pre-plan reference to the
 * node's key, so stale nodes always have gap != null (never cold).
 */
export function staleNodeSeqs({ events, nodes, planSeq }) {
  const writes = events
    .filter((e) => e.type === 'tool/call' && e.seq < planSeq && ['Edit', 'Write'].includes(e.data?.name))
    .map(describeCall);
  const stale = new Set();
  for (const n of nodes) {
    const aliases = aliasesOf(n.key);
    if (!aliases.length) continue;
    if (writes.some((w) => w.seq > n.seq && w.seq < planSeq && callMatchesKey(w, aliases))) {
      stale.add(n.seq);
    }
  }
  return stale;
}

/** Distinct post-plan matching call seqs per resource key (re-reference events). */
export function recallEventMap({ horizonCalls, nodes }) {
  const byKey = new Map();
  for (const n of nodes) {
    const aliases = aliasesOf(n.key);
    const seqs = byKey.get(n.key) ?? new Set();
    for (const c of horizonCalls) if (callMatchesKey(c, aliases)) seqs.add(c.seq);
    byKey.set(n.key, seqs);
  }
  return byKey;
}

const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
const sum = (rows, key) => rows.reduce((a, r) => a + (r[key] ?? 0), 0);
const quantile = (values, p) => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
};

/**
 * Build one shadow tombstone batch for a single compaction.
 * `compaction` is from extractCompactions; `g2` from labelCompactionG2.
 * No raw keys, commands or message text are retained.
 */
export function tombstoneBatch({ events, compaction, g2, horizonEnd, origToolByResultSeq, resultCharsBySeq, sessionKey = null, model = null }) {
  const planSeq = compaction.planSeq;
  const horizonCalls = events
    .filter((e) => e.type === 'tool/call' && e.seq > planSeq && e.seq < horizonEnd)
    .map(describeCall);
  const stale = staleNodeSeqs({ events, nodes: g2.nodes, planSeq });
  const recallByKey = recallEventMap({ horizonCalls, nodes: g2.nodes });
  const distinctRecallEvents = new Set();
  for (const seqs of recallByKey.values()) for (const s of seqs) distinctRecallEvents.add(s);

  const nodes = g2.nodes.map((n) => {
    const origTool = origToolByResultSeq.get(n.seq) ?? '?';
    const staleBeforePlan = stale.has(n.seq);
    return {
      seq: n.seq,
      keyKind: keyKindOf(origTool),
      origTool,
      readCount: n.readCount,
      gap: n.gap,
      age: n.age,
      needed: n.needed,
      reuse: n.reuse,
      reread: n.reread,
      research: n.research,
      rewrite: n.rewrite,
      error: n.error,
      correction: n.correction,
      chars: resultCharsBySeq.get(n.seq) ?? 0,
      recallEvents: recallByKey.get(n.key)?.size ?? 0,
      staleBeforePlan,
      freshNeeded: n.needed && !staleBeforePlan,
    };
  });

  const distinctKeys = recallByKey.size;
  const neededKeys = new Set(g2.nodes.filter((n) => n.needed).map((n) => n.key)).size;
  const shadowedChars = compaction.shadowedSeqs.reduce((a, s) => a + (resultCharsBySeq.get(s) ?? 0), 0);
  const keyedChars = sum(nodes, 'chars');
  const neededChars = sum(nodes.filter((n) => n.needed), 'chars');
  const freshChars = sum(nodes.filter((n) => n.freshNeeded), 'chars');
  const escThresholds = {};
  for (const t of [DEFAULT_REHYDRATION_THRESHOLD, 5, 10, 20, 50]) {
    escThresholds[`esc${t}`] = distinctRecallEvents.size >= t;
  }

  return {
    sessionKey,
    model,
    planSeq,
    horizonEnd: Number.isFinite(horizonEnd) ? horizonEnd : null,
    shadowedNodes: compaction.shadowedSeqs.length,
    keyedNodes: nodes.length,
    distinctKeys,
    neededKeys,
    neededNodes: nodes.filter((n) => n.needed).length,
    freshNeededNodes: nodes.filter((n) => n.freshNeeded).length,
    coldFreshNeededNodes: nodes.filter((n) => n.freshNeeded && n.gap == null).length,
    staleNeededNodes: nodes.filter((n) => n.needed && n.staleBeforePlan).length,
    distinctRecallEvents: distinctRecallEvents.size,
    esc2Keys: [...recallByKey.values()].filter((s) => s.size >= DEFAULT_REHYDRATION_THRESHOLD).length,
    shadowedChars,
    keyedChars,
    neededChars,
    freshChars,
    summaryChars: compaction.summaryChars ?? null,
    oneLineChars: ONE_LINE_CHARS,
    refCap: TOMBSTONE_REF_CAP,
    neededWithinRefCap: neededKeys <= TOMBSTONE_REF_CAP,
    allKeysWithinRefCap: distinctKeys <= TOMBSTONE_REF_CAP,
    ...escThresholds,
    nodes,
  };
}

/** Aggregate over tombstone batches; returns counts and honest decision inputs. */
export function aggregateTombstone(batches) {
  const all = batches.flatMap((b) => b.nodes);
  const needed = all.filter((n) => n.needed);
  const fresh = all.filter((n) => n.freshNeeded);
  const coldNeeded = needed.filter((n) => n.gap == null);
  const escKeys = [DEFAULT_REHYDRATION_THRESHOLD, 5, 10, 20, 50];
  const dk = batches.map((b) => b.distinctKeys);
  const nk = batches.map((b) => b.neededKeys);
  const rc = batches.map((b) => b.distinctRecallEvents);
  return {
    batches: batches.length,
    nodes: all.length,
    needed: needed.length,
    staleNeeded: needed.filter((n) => n.staleBeforePlan).length,
    freshNeeded: fresh.length,
    freshNeededRate: r3(all.length ? fresh.length / all.length : 0),
    staleNeededShare: r3(needed.length ? needed.filter((n) => n.staleBeforePlan).length / needed.length : 0),
    coldNeeded: coldNeeded.length,
    coldFreshNeeded: coldNeeded.filter((n) => !n.staleBeforePlan).length,
    hotFreshNeeded: fresh.filter((n) => n.gap != null).length,
    distinctKeysTotal: sum(batches, 'distinctKeys'),
    neededKeysTotal: sum(batches, 'neededKeys'),
    distinctRecallEventsTotal: sum(batches, 'distinctRecallEvents'),
    recallEventsPer100Nodes: r3(all.length ? (100 * sum(batches, 'distinctRecallEvents')) / all.length : 0),
    shadowedChars: sum(batches, 'shadowedChars'),
    keyedChars: sum(batches, 'keyedChars'),
    neededChars: sum(batches, 'neededChars'),
    staleNeededChars: sum(needed.filter((n) => n.staleBeforePlan), 'chars'),
    freshNeededChars: sum(fresh, 'chars'),
    summaryChars: sum(batches, 'summaryChars'),
    oneLineCharsTotal: batches.length * ONE_LINE_CHARS,
    summaryToShadowedRatio: r3(sum(batches, 'shadowedChars') ? sum(batches, 'summaryChars') / sum(batches, 'shadowedChars') : 0),
    batchRecallIncidence: r3(batches.length ? batches.filter((b) => b.neededNodes > 0).length / batches.length : 0),
    batchesNeededAtLeast1: batches.filter((b) => b.neededNodes > 0).length,
    batchEscalation: Object.fromEntries(escKeys.map((t) => [`esc${t}`, {
      batches: batches.filter((b) => b[`esc${t}`]).length,
      share: r3(batches.length ? batches.filter((b) => b[`esc${t}`]).length / batches.length : 0),
    }])),
    perKeyEscalation2Nodes: all.filter((n) => n.recallEvents >= DEFAULT_REHYDRATION_THRESHOLD).length,
    distinctKeysQuantiles: { p50: quantile(dk, 0.5), p75: quantile(dk, 0.75), p90: quantile(dk, 0.9), max: dk.length ? Math.max(...dk) : null },
    neededKeysQuantiles: { p50: quantile(nk, 0.5), p75: quantile(nk, 0.75), p90: quantile(nk, 0.9), max: nk.length ? Math.max(...nk) : null },
    recallEventsQuantiles: { p50: quantile(rc, 0.5), p75: quantile(rc, 0.75), p90: quantile(rc, 0.9), max: rc.length ? Math.max(...rc) : null },
    batchesAllKeysWithinRefCap: batches.filter((b) => b.allKeysWithinRefCap).length,
    batchesNeededWithinRefCap: batches.filter((b) => b.neededWithinRefCap).length,
    freshByKeyKind: Object.fromEntries(['path', 'command'].map((k) => [k, fresh.filter((n) => n.keyKind === k).length])),
    neededByKeyKind: Object.fromEntries(['path', 'command'].map((k) => [k, needed.filter((n) => n.keyKind === k).length])),
    staleByKeyKind: Object.fromEntries(['path', 'command'].map((k) => [k, needed.filter((n) => n.keyKind === k && n.staleBeforePlan).length])),
    refCap: TOMBSTONE_REF_CAP,
    refMaxChars: TOMBSTONE_REF_MAX_CHARS,
    escalationThreshold: DEFAULT_REHYDRATION_THRESHOLD,
  };
}
