/**
 * Gap-only node-level forget-batch splitting (offline shadow replay, zero model calls).
 *
 * Single-source timing: gap comes verbatim from lib/forget-timing.js via
 * computeForgetTiming -> labelForgetG2 (gap = planSeq - lastReferencedSeq,
 * pre-plan only). Outcome `needed` comes from labelForgetG2 (post-plan only).
 * Cache arithmetic comes verbatim from lib/amortization.js and the corrected
 * prune-consistent accounting in docs/PHASE2-SHARED-AMORTIZATION-GATE.md §8:
 *   releaseChars = max(0, evictedChars - tombstoneChars)
 *   rewriteChars = tombstoneChars + tailChars (+ retained protected nodes
 *                  located after the first replacement when splitting)
 *   tokens = ceil(chars / 4)  (relative ratio proxy, NOT billing tokens)
 *
 * Policy under test:
 *   protect shadowed keyed nodes with gap <= GAP_PROTECT (16);
 *   partition the remaining (evictable) nodes into maximal contiguous surface
 *   runs, each replaced by its own tombstone (conservative cost upper bound:
 *   every run pays the full observed tombstoneChars of the original single
 *   tombstone). Apply the shared amortizationGate(factor=2) to the residual
 *   evictable subset. Two fallback modes on gate failure:
 *     - WHOLE_REJECT: reject the whole batch (original pre-registered policy)
 *     - DEGRADE_NODE: deterministically drop the least efficient evictable
 *       nodes (ascending chars/tombstoneChars, ties by surface order, mirroring
 *       lib/amortization.js degradeToViableSubset) until the FULL residual
 *       accounting passes amortizationGate(factor=2); keep the surviving nodes
 *       forgotten. Diagnostic sensitivity only — NOT the pre-registered policy.
 *     - EXECUTE_SPLIT: execute the gap<=16 node split on every batch with
 *       evictable nodes, with amortizationGate measured but NOT blocking
 *       (gateViolation records where factor=2 is breached). Diagnostic
 *       sensitivity for isolating C2a's pure node-split cost, NOT a policy.
 *
 * Nothing here is wired into any runtime gate.
 */
import { amortizationGate, AMORTIZATION_FACTOR } from '../../../lib/amortization.js';

export const GAP_PROTECT = 16;
export const TOKEN_CHARS = 4;
export const FALLBACK_MODE = Object.freeze({
  WHOLE_REJECT: 'whole-reject',
  DEGRADE_NODE: 'degrade-node',
  EXECUTE_SPLIT: 'execute-split',
});

export function charsToTokens(chars) {
  return Math.ceil(Math.max(0, chars) / TOKEN_CHARS);
}

/** Maximal contiguous runs of `evictableSet` following surface order `slice`. */
export function contiguousRuns(slice, evictableSet) {
  const runs = [];
  let current = [];
  for (const seq of slice) {
    if (evictableSet.has(seq)) current.push(seq);
    else if (current.length) { runs.push(current); current = []; }
  }
  if (current.length) runs.push(current);
  return runs;
}

/**
 * Evaluate one forget batch under observed full execution vs gap-only split.
 *
 * @param {object} p
 * @param {number[]} p.slice              shadowed surface node seqs in order
 * @param {Map<number,number>} p.charsBySeq nodeChars of every surface node
 * @param {Array} p.labelNodes            keyed G2 nodes ({seq, gap, needed})
 * @param {number} p.tombstoneChars       observed single checkpoint text chars
 * @param {number} p.tailChars            sum nodeChars after shadowed slice
 * @param {number} [p.gapThreshold]
 * @param {number} [p.factor]
 */
/** Full prune-consistent accounting for a chosen evictable subset. */
function accountEvictable({ slice, c, protectedSeqs, keepEvictable, tombstoneChars, tailChars, factor }) {
  const runs = contiguousRuns(slice, keepEvictable);
  const evictedChars = slice.filter((s) => keepEvictable.has(s)).reduce((a, s) => a + c(s), 0);
  const runTombChars = runs.length * tombstoneChars;
  const firstEvictIdx = slice.findIndex((s) => keepEvictable.has(s));
  const protectedCharsInRewrite = firstEvictIdx < 0
    ? 0
    : slice.slice(firstEvictIdx).filter((s) => protectedSeqs.has(s)).reduce((a, s) => a + c(s), 0);
  const releaseChars = Math.max(0, evictedChars - runTombChars);
  const rewriteChars = runTombChars + protectedCharsInRewrite + tailChars;
  const releaseTokens = charsToTokens(releaseChars);
  const rewriteTokens = charsToTokens(rewriteChars);
  const gate = amortizationGate([{ releaseTokens, cacheRewriteTokens: rewriteTokens }], { factor });
  return {
    runs, evictedChars, runTombChars, protectedCharsInRewrite,
    releaseChars, rewriteChars, releaseTokens, rewriteTokens, gate,
  };
}

/**
 * Deterministic node-level degradation mirroring lib/amortization.js
 * degradeToViableSubset (drop lowest release/rewrite efficiency first, ties by
 * surface order), but evaluated against the FULL split accounting that includes
 * tailChars and protectedCharsInRewrite.
 */
export function degradeEvictableToViable({ slice, c, protectedSeqs, evictableSet, tombstoneChars, tailChars, factor }) {
  let keep = new Set(evictableSet);
  const order = slice.filter((s) => evictableSet.has(s)).sort((a, b) => {
    const ra = c(a) / Math.max(1, tombstoneChars);
    const rb = c(b) / Math.max(1, tombstoneChars);
    return ra !== rb ? ra - rb : a - b;
  });
  let acc = accountEvictable({ slice, c, protectedSeqs, keepEvictable: keep, tombstoneChars, tailChars, factor });
  while (!acc.gate.allow && keep.size > 0) {
    const victim = order.find((s) => keep.has(s));
    keep.delete(victim);
    acc = accountEvictable({ slice, c, protectedSeqs, keepEvictable: keep, tombstoneChars, tailChars, factor });
  }
  return { keep, dropped: new Set([...evictableSet].filter((s) => !keep.has(s))), acc };
}

export function splitForgetBatch(p) {
  const {
    slice, charsBySeq, labelNodes, tombstoneChars, tailChars,
    gapThreshold = GAP_PROTECT, factor = AMORTIZATION_FACTOR,
    fallbackMode = FALLBACK_MODE.WHOLE_REJECT,
  } = p;
  if (!Object.values(FALLBACK_MODE).includes(fallbackMode)) {
    throw new TypeError(`unknown fallbackMode: ${String(fallbackMode)}`);
  }
  const c = (seq) => charsBySeq.get(seq) ?? 0;
  const shadowedChars = slice.reduce((a, s) => a + c(s), 0);
  const bySeq = new Map((labelNodes ?? []).map((n) => [n.seq, n]));
  const keyedNodes = [...bySeq.values()];
  const needed = keyedNodes.filter((n) => n.needed);
  const falseForgetsFull = needed.length;

  // Full-batch (observed) accounting — prune-consistent.
  const fullReleaseChars = Math.max(0, shadowedChars - tombstoneChars);
  const fullRewriteChars = tombstoneChars + tailChars;
  const fullReleaseTokens = charsToTokens(fullReleaseChars);
  const fullRewriteTokens = charsToTokens(fullRewriteChars);
  const fullGate = amortizationGate(
    [{ releaseTokens: fullReleaseTokens, cacheRewriteTokens: fullRewriteTokens }],
    { factor },
  );

  // Protection rule: strictly node-level gap <= threshold (pre-plan only).
  const protectedSeqs = new Set(
    keyedNodes.filter((n) => n.gap != null && n.gap <= gapThreshold).map((n) => n.seq),
  );
  const evictableSet = new Set(slice.filter((s) => !protectedSeqs.has(s)));
  const initialAcc = accountEvictable({ slice, c, protectedSeqs, keepEvictable: evictableSet, tombstoneChars, tailChars, factor });

  let keepEvictable = initialAcc.gate.allow ? evictableSet : new Set();
  let acc = initialAcc;
  let degradedNodes = 0;
  let applied = evictableSet.size > 0 && initialAcc.gate.allow;

  if (fallbackMode === FALLBACK_MODE.EXECUTE_SPLIT) {
    keepEvictable = new Set(evictableSet);
    acc = initialAcc;
    applied = evictableSet.size > 0;
  } else if (!initialAcc.gate.allow && fallbackMode === FALLBACK_MODE.DEGRADE_NODE) {
    const deg = degradeEvictableToViable({ slice, c, protectedSeqs, evictableSet, tombstoneChars, tailChars, factor });
    keepEvictable = deg.keep;
    acc = deg.acc;
    degradedNodes = deg.dropped.size;
    applied = keepEvictable.size > 0 && acc.gate.allow;
  }

  const protectedChars = slice.filter((s) => protectedSeqs.has(s)).reduce((a, s) => a + c(s), 0);
  // Extra surface chars kept relative to full execution:
  //   retained nodes (protected + fallback-rejected / gate-degraded) stay,
  //   plus (m - 1) extra tombstone nodes; m = 0 when nothing is forgotten.
  const retainedChars = shadowedChars - acc.evictedChars;
  const extraTombstoneChars = applied ? (acc.runs.length - 1) * tombstoneChars : 0;
  const extraProtectedChars = applied ? protectedChars : 0;
  const extraFallbackChars = applied ? 0 : shadowedChars - tombstoneChars;
  const extraContextChars = applied
    ? retainedChars + extraTombstoneChars
    : extraFallbackChars;
  const protectedNeeded = applied
    ? needed.filter((n) => protectedSeqs.has(n.seq)).length
    : 0;
  const degradedNeeded = applied && fallbackMode === FALLBACK_MODE.DEGRADE_NODE
    ? needed.filter((n) => !protectedSeqs.has(n.seq) && !keepEvictable.has(n.seq)).length
    : 0;
  const protectedNonNeeded = applied
    ? keyedNodes.filter((n) => !n.needed && protectedSeqs.has(n.seq)).length
    : 0;
  const falseForgetsSplit = applied
    ? needed.filter((n) => keepEvictable.has(n.seq)).length
    : 0;

  return {
    fallbackMode,
    shadowedNodes: slice.length,
    keyedNodes: keyedNodes.length,
    neededNodes: needed.length,
    protectedNodes: applied ? protectedSeqs.size : 0,
    evictableNodes: evictableSet.size,
    evictedNodes: applied ? keepEvictable.size : 0,
    degradedNodes,
    tombstoneRuns: acc.runs.length,
    executedRuns: applied ? acc.runs.length : 0,
    applied,
    gateViolation: applied && !acc.gate.allow,
    fullReleaseChars, fullReleaseTokens, fullRewriteChars, fullRewriteTokens,
    fullGateAllow: fullGate.allow,
    fullRatio: fullGate.ratio,
    tailChars, initialRunTombChars: initialAcc.runTombChars,
    splitReleaseChars: acc.releaseChars, splitReleaseTokens: acc.releaseTokens,
    splitRewriteChars: acc.rewriteChars, splitRewriteTokens: acc.rewriteTokens,
    splitGateAllow: acc.gate.allow,
    splitRatio: acc.gate.ratio,
    extraContextChars,
    extraProtectedChars, extraTombstoneChars, extraFallbackChars,
    falseForgetsFull, falseForgetsSplit,
    protectedNeeded, degradedNeeded, protectedNonNeeded,
    // Needed nodes that survive under the policy = node-protected + gate-degraded
    // in applied batches + all needed nodes in batches rejected by the fallback.
    savedNeeded: protectedNeeded + degradedNeeded + (applied ? 0 : needed.length),
  };
}
