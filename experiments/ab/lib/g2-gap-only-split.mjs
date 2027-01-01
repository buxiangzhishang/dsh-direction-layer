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
 *   evictable subset; if it fails, reject the whole batch (no forget).
 *
 * Nothing here is wired into any runtime gate.
 */
import { amortizationGate, AMORTIZATION_FACTOR } from '../../../lib/amortization.js';

export const GAP_PROTECT = 16;
export const TOKEN_CHARS = 4;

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
export function splitForgetBatch(p) {
  const {
    slice, charsBySeq, labelNodes, tombstoneChars, tailChars,
    gapThreshold = GAP_PROTECT, factor = AMORTIZATION_FACTOR,
  } = p;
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
  const runs = contiguousRuns(slice, evictableSet);
  const evictedChars = slice.filter((s) => evictableSet.has(s)).reduce((a, s) => a + c(s), 0);
  const protectedChars = slice.filter((s) => protectedSeqs.has(s)).reduce((a, s) => a + c(s), 0);
  const runTombChars = runs.length * tombstoneChars;
  const firstEvictIdx = slice.findIndex((s) => evictableSet.has(s));
  const protectedCharsInRewrite = firstEvictIdx < 0
    ? 0
    : slice.slice(firstEvictIdx).filter((s) => protectedSeqs.has(s)).reduce((a, s) => a + c(s), 0);

  const splitReleaseChars = Math.max(0, evictedChars - runTombChars);
  const splitRewriteChars = runTombChars + protectedCharsInRewrite + tailChars;
  const splitReleaseTokens = charsToTokens(splitReleaseChars);
  const splitRewriteTokens = charsToTokens(splitRewriteChars);
  const splitGate = amortizationGate(
    [{ releaseTokens: splitReleaseTokens, cacheRewriteTokens: splitRewriteTokens }],
    { factor },
  );
  const applied = runs.length > 0 && splitGate.allow;

  // Extra surface chars kept relative to full execution:
  //   protected nodes stay + (m - 1) extra tombstone nodes.
  // If rejected, the entire slice stays verbatim instead of one tombstone.
  const extraProtectedChars = applied ? protectedChars : 0;
  const extraTombstoneChars = applied ? (runs.length - 1) * tombstoneChars : 0;
  const extraFallbackChars = applied ? 0 : shadowedChars - tombstoneChars;
  const extraContextChars = extraProtectedChars + extraTombstoneChars + extraFallbackChars;
  const protectedNeeded = applied
    ? needed.filter((n) => protectedSeqs.has(n.seq)).length
    : 0;
  const protectedNonNeeded = applied
    ? keyedNodes.filter((n) => !n.needed && protectedSeqs.has(n.seq)).length
    : 0;
  const falseForgetsSplit = applied
    ? needed.filter((n) => evictableSet.has(n.seq)).length
    : 0;

  return {
    shadowedNodes: slice.length,
    keyedNodes: keyedNodes.length,
    neededNodes: needed.length,
    protectedNodes: applied ? protectedSeqs.size : 0,
    evictableNodes: evictableSet.size,
    evictedNodes: applied ? evictableSet.size : 0,
    tombstoneRuns: runs.length,
    applied,
    fullReleaseChars, fullReleaseTokens, fullRewriteChars, fullRewriteTokens,
    fullGateAllow: fullGate.allow,
    fullRatio: fullGate.ratio,
    splitReleaseChars, splitReleaseTokens, splitRewriteChars, splitRewriteTokens,
    splitGateAllow: splitGate.allow,
    splitRatio: splitGate.ratio,
    extraContextChars,
    extraProtectedChars, extraTombstoneChars, extraFallbackChars,
    falseForgetsFull, falseForgetsSplit,
    protectedNeeded, protectedNonNeeded,
    // Needed nodes that survive under the full split policy = node-protected
    // in applied batches + all needed nodes in batches rejected by the fallback.
    savedNeeded: protectedNeeded + (applied ? 0 : needed.length),
  };
}
