import assert from 'node:assert/strict';
import { contiguousRuns, splitForgetBatch, charsToTokens, GAP_PROTECT } from '../experiments/ab/lib/g2-gap-only-split.mjs';

// 1. contiguous runs preserve surface order and split on protected/unkeyed gaps
assert.equal(GAP_PROTECT, 16);
assert.deepEqual(contiguousRuns([1, 2, 3, 4, 5, 6], new Set([1, 2, 5, 6])), [[1, 2], [5, 6]]);
assert.deepEqual(contiguousRuns([1, 2, 3], new Set()), []);
assert.deepEqual(contiguousRuns([1, 2, 3], new Set([1, 2, 3])), [[1, 2, 3]]);
assert.equal(charsToTokens(4001), 1001);

// 2. node-level protection + conservative multi-tombstone accounting
// seq 2 has gap<=16 (needed), seq 4 has gap<=16 but NOT needed (pre-plan rule only),
// seq 1/3/5 are evictable -> 3 contiguous runs -> 3 * tombstoneChars.
const slice = [1, 2, 3, 4, 5];
const charsBySeq = new Map([[1, 6000], [2, 1000], [3, 6000], [4, 1000], [5, 6000]]);
const labelNodes = [
  { seq: 1, gap: 100, needed: true },
  { seq: 2, gap: 8, needed: true },
  { seq: 3, gap: null, needed: false },
  { seq: 4, gap: 16, needed: false },
  { seq: 5, gap: 40, needed: true },
];
const tombstoneChars = 500;
const tailChars = 2000;
const r = splitForgetBatch({ slice, charsBySeq, labelNodes, tombstoneChars, tailChars });
assert.equal(r.tombstoneRuns, 3);
assert.equal(r.protectedNodes, 2);
assert.equal(r.evictableNodes, 3);
assert.equal(r.evictedNodes, 3);
assert.equal(r.applied, true);
// evictedChars = 18000, runTombChars = 1500 -> release = 16500 chars = 4125 tokens
assert.equal(r.fullReleaseChars, 20000 - 500);
assert.equal(r.fullRewriteChars, 500 + 2000);
assert.equal(r.splitReleaseChars, 18000 - 1500);
// rewrite = 1500 + protected chars after first evictable (2000) + tail 2000 = 5500
assert.equal(r.splitRewriteChars, 5500);
assert.equal(r.extraProtectedChars, 2000);
assert.equal(r.extraTombstoneChars, 1000);
assert.equal(r.extraFallbackChars, 0);
assert.equal(r.extraContextChars, 3000);
assert.equal(r.falseForgetsFull, 3);
assert.equal(r.falseForgetsSplit, 2);
assert.equal(r.protectedNeeded, 1);
assert.equal(r.protectedNonNeeded, 1);
assert.equal(r.savedNeeded, 1);

// 3. residual gate rejection falls back to whole-batch rejection (no forget)
const bigTail = 400000;
const rej = splitForgetBatch({ slice, charsBySeq, labelNodes, tombstoneChars, tailChars: bigTail });
assert.equal(rej.applied, false);
assert.equal(rej.fullGateAllow, false);
assert.equal(rej.splitGateAllow, false);
assert.equal(rej.evictedNodes, 0);
assert.equal(rej.evictableNodes, 3);
assert.equal(rej.falseForgetsSplit, 0);
assert.equal(rej.protectedNeeded, 0);
assert.equal(rej.savedNeeded, 3);
assert.equal(rej.extraFallbackChars, 20000 - 500);
assert.equal(rej.extraContextChars, rej.extraFallbackChars);

// 4. all-protected batch: no tombstones, no forget, no false-forgets
const allHot = [
  { seq: 1, gap: 1, needed: true },
  { seq: 2, gap: 2, needed: true },
  { seq: 3, gap: 3, needed: true },
  { seq: 4, gap: 4, needed: true },
  { seq: 5, gap: 5, needed: true },
];
const keep = splitForgetBatch({ slice, charsBySeq, labelNodes: allHot, tombstoneChars, tailChars });
assert.equal(keep.tombstoneRuns, 0);
assert.equal(keep.applied, false);
assert.equal(keep.falseForgetsSplit, 0);
assert.equal(keep.savedNeeded, 5);
assert.equal(keep.extraContextChars, 20000 - 500);

// 5. degrade-node fallback on the C2a/C3 failing batches (diagnostic mode)
assert.equal(rej.fallbackMode, 'whole-reject');
const degReject = splitForgetBatch({
  slice, charsBySeq, labelNodes, tombstoneChars, tailChars: bigTail,
  fallbackMode: 'degrade-node',
});
assert.equal(degReject.fallbackMode, 'degrade-node');
assert.equal(degReject.applied, false);
assert.equal(degReject.degradedNodes, 3);
assert.equal(degReject.evictedNodes, 0);
assert.equal(degReject.savedNeeded, 3);
assert.equal(degReject.extraContextChars, rej.extraContextChars);

// Fixture where dropping 2 isolated low-efficiency nodes eliminates 2 whole
// runs (m: 4 -> 2) and makes the full residual accounting pass factor=2.
const dSlice = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const dChars = new Map([[1, 6000], [2, 6000], [3, 1000], [4, 500], [5, 1000], [6, 500], [7, 1000], [8, 6000], [9, 6000]]);
const dLabels = [
  { seq: 1, gap: 90, needed: false },
  { seq: 2, gap: 90, needed: true },
  { seq: 3, gap: 8, needed: true },
  { seq: 4, gap: 90, needed: false },
  { seq: 5, gap: 8, needed: true },
  { seq: 6, gap: 90, needed: false },
  { seq: 7, gap: 8, needed: true },
  { seq: 8, gap: 90, needed: true },
  { seq: 9, gap: 90, needed: false },
];
const degWhole = splitForgetBatch({ slice: dSlice, charsBySeq: dChars, labelNodes: dLabels, tombstoneChars: 500, tailChars: 7000 });
assert.equal(degWhole.applied, false);
assert.equal(degWhole.splitGateAllow, false);
assert.equal(degWhole.tombstoneRuns, 4);
const degOk = splitForgetBatch({
  slice: dSlice, charsBySeq: dChars, labelNodes: dLabels, tombstoneChars: 500, tailChars: 7000,
  fallbackMode: 'degrade-node',
});
assert.equal(degOk.applied, true);
assert.equal(degOk.degradedNodes, 1);
assert.equal(degOk.evictedNodes, 5);
assert.equal(degOk.tombstoneRuns, 3);
assert.equal(degOk.executedRuns, 3);
assert.equal(degOk.splitGateAllow, true);
assert.equal(degOk.falseForgetsFull, 5);
assert.equal(degOk.falseForgetsSplit, 2);
assert.equal(degOk.protectedNeeded, 3);
assert.equal(degOk.degradedNeeded, 0);
assert.equal(degOk.savedNeeded, 3);
// retained = seq3 + seq4 + seq5 + seq7 = 3500 chars, + (3 - 1) * 500 = 4500
assert.equal(degOk.extraContextChars, 4500);
assert.equal(degOk.extraProtectedChars, 3000);
assert.equal(degOk.extraTombstoneChars, 1000);

// 6. execute-split mode: node split executes even when the gate fails,
//    recording gateViolation instead of blocking (C2a diagnostic only).
const execFail = splitForgetBatch({
  slice, charsBySeq, labelNodes, tombstoneChars, tailChars: bigTail,
  fallbackMode: 'execute-split',
});
assert.equal(execFail.fallbackMode, 'execute-split');
assert.equal(execFail.applied, true);
assert.equal(execFail.gateViolation, true);
assert.equal(execFail.splitGateAllow, false);
assert.equal(execFail.evictedNodes, 3);
assert.equal(execFail.tombstoneRuns, 3);
assert.equal(execFail.extraContextChars, 3000);
assert.equal(execFail.falseForgetsSplit, 2);
assert.equal(execFail.protectedNeeded, 1);
assert.equal(execFail.savedNeeded, 1);
assert.equal(execFail.extraFallbackChars, 0);
assert.equal(rej.gateViolation, false);
assert.equal(degReject.gateViolation, false);

console.log('g2-gap-only-split synthetic tests: 6 groups passed');
