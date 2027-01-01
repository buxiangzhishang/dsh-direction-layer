/**
 * Synthetic fixture tests for C2b release-sacrifice accounting under D2.
 * Zero model calls; pure numeric fixtures only.
 */
import assert from 'node:assert/strict';
import {
  C2B_SACRIFICE_MAX, charsToTokens, c2bIdentity, quantileSorted,
  sacrificeDistribution, aggregateC2b,
} from '../experiments/ab/lib/g2-gap-only-c2b.mjs';

// Group 1: charsToTokens and quantiles
assert.equal(charsToTokens(0), 0);
assert.equal(charsToTokens(1), 1);
assert.equal(charsToTokens(4), 1);
assert.equal(charsToTokens(5), 2);
assert.equal(quantileSorted([0.1, 0.2, 0.3, 0.4, 0.5], 0.5), 0.3);
assert.ok(Math.abs(quantileSorted([0.1, 0.2], 0.75) - 0.175) < 1e-12);
const dist = sacrificeDistribution([0.01, 0.60, 0.55, 0.30]);
assert.equal(dist.n, 4);
assert.ok(Math.abs(dist.p50 - 0.425) < 1e-12);
assert.equal(dist.max, 0.60);
assert.equal(dist.overMax, 2);
assert.equal(dist.over10, 3);

// Group 2: identity holds for applied and rejected batches alike
const applied = {
  applied: true, gateViolation: false,
  fullReleaseChars: 1000, splitReleaseChars: 920,
  extraContextChars: 80, fullRewriteChars: 200, splitRewriteChars: 240,
  extraProtectedChars: 60, extraTombstoneChars: 20, extraFallbackChars: 0,
};
const rejected = {
  applied: false, gateViolation: true,
  fullReleaseChars: 1000, splitReleaseChars: 920,
  extraContextChars: 1000, fullRewriteChars: 200, splitRewriteChars: 240,
  extraProtectedChars: 0, extraTombstoneChars: 0, extraFallbackChars: 1000,
};
assert.deepEqual(c2bIdentity(applied), {
  actualReleaseChars: 920, actualRewriteChars: 240, releaseLostChars: 80,
  diff: 0, holds: true,
});
assert.deepEqual(c2bIdentity(rejected), {
  actualReleaseChars: 0, actualRewriteChars: 0, releaseLostChars: 1000,
  diff: 0, holds: true,
});

// Group 3: aggregateC2b exact arithmetic and threshold decision
const high = {
  applied: true, gateViolation: true,
  fullReleaseChars: 1000, splitReleaseChars: 400,
  extraContextChars: 600, fullRewriteChars: 200, splitRewriteChars: 300,
  extraProtectedChars: 500, extraTombstoneChars: 100, extraFallbackChars: 0,
};
const rows = [{ d0: rejected, d2: applied }, { d0: rejected, d2: high }];
const d2 = aggregateC2b(rows, 'd2');
assert.equal(d2.batches, 2);
assert.equal(d2.appliedBatches, 2);
assert.equal(d2.gateViolationBatches, 1);
assert.equal(d2.fullReleaseChars, 2000);
assert.equal(d2.actualReleaseChars, 1320);
assert.equal(d2.releaseLostChars, 680);
assert.equal(d2.extraContextChars, 680);
assert.equal(d2.releaseSacrifice, 680 / 2000);
assert.equal(d2.pass, true);
assert.equal(d2.tokenProxySacrifice, 170 / 500);
assert.equal(d2.fullNetBenefitChars, 1600);
assert.equal(d2.actualNetBenefitChars, 780);
assert.equal(d2.netBenefitSacrifice, 1 - 780 / 1600);
assert.equal(d2.rewriteDeltaChars, 140);
assert.equal(d2.identityMismatchBatches, 0);
assert.equal(d2.identityMaxDiff, 0);
assert.equal(d2.perBatch.overMax, 1);
assert.equal(d2.perBatch.max, 0.60);

const d0 = aggregateC2b(rows, 'd0');
assert.equal(d0.appliedBatches, 0);
assert.equal(d0.rejectedBatches, 2);
assert.equal(d0.releaseSacrifice, 1);
assert.equal(d0.pass, false);
assert.equal(d0.identityMismatchBatches, 0);
assert.equal(d0.perBatch.overMax, 2);

// Group 4: exact threshold boundary (<= 0.50 passes)
const edge = { ...applied, fullReleaseChars: 1000, splitReleaseChars: 500, extraContextChars: 500 };
const edgeAgg = aggregateC2b([{ d2: edge }], 'd2');
assert.equal(edgeAgg.releaseSacrifice, 0.50);
assert.equal(edgeAgg.pass, true);
const over = { ...edge, splitReleaseChars: 499, extraContextChars: 501 };
assert.equal(aggregateC2b([{ d2: over }], 'd2').pass, false);

console.log('g2-gap-only-c2b synthetic tests: 4 groups passed');
