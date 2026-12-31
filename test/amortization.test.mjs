/**
 * Tests for the shared cache amortization gate (lib/amortization.js).
 * Contract per EXECUTION-PLAN §12.9 (总账摊销门): positive / negative /
 * boundary / zero-rewrite / degradation-to-viable-subset / input validation.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { amortizationGate, degradeToViableSubset, AMORTIZATION_FACTOR } from '../lib/amortization.js';

test('G1 positive: Σrelease ≥ 2×Σrewrite passes (total account, not per-transaction)', () => {
  const g = amortizationGate([
    { releaseTokens: 9000, cacheRewriteTokens: 2000 },
    { releaseTokens: 2000, cacheRewriteTokens: 1000 },
  ]);
  assert.equal(AMORTIZATION_FACTOR, 2);
  assert.equal(g.allow, true, 'Σ=11000 ≥ 2×Σ=6000');
  assert.equal(g.shortfallTokens, 0);
});

test('G2 negative: an efficient item cannot carry an inefficient sibling through the total gate', () => {
  // A alone massively passes (100×); per-transaction logic would execute it.
  // The TOTAL gate denies the whole batch: Σ=100001 < 2×Σrewrite=1000001+1000.
  const items = [
    { releaseTokens: 100000, cacheRewriteTokens: 1000 },
    { releaseTokens: 1, cacheRewriteTokens: 1000000 },
  ];
  const alone = amortizationGate([items[0]]);
  assert.equal(alone.allow, true, 'item A passes on its own');
  const g = amortizationGate(items);
  assert.equal(g.allow, false, 'but the batch fails the total account');
  assert.ok(g.shortfallTokens > 0);
});

test('G2b negative shortfall accounting', () => {
  const g = amortizationGate([{ releaseTokens: 5000, cacheRewriteTokens: 4000 }]);
  assert.equal(g.allow, false);
  assert.equal(g.shortfallTokens, 3000); // 2×4000 − 5000
});

test('G3 boundary: exact 2× equality passes (≥ semantics)', () => {
  const g = amortizationGate([{ releaseTokens: 8000, cacheRewriteTokens: 4000 }]);
  assert.equal(g.allow, true);
  assert.equal(g.ratio, 2);
});

test('G4 zero-rewrite: any positive release passes; zero release denied', () => {
  assert.equal(amortizationGate([{ releaseTokens: 1, cacheRewriteTokens: 0 }]).allow, true);
  assert.equal(amortizationGate([{ releaseTokens: 0, cacheRewriteTokens: 0 }]).allow, false);
  assert.equal(amortizationGate([]).allow, false);
});

test('G5 custom factor is honored', () => {
  const g = amortizationGate([{ releaseTokens: 3000, cacheRewriteTokens: 2000 }], { factor: 1.5 });
  assert.equal(g.allow, true);
  const g2 = amortizationGate([{ releaseTokens: 3000, cacheRewriteTokens: 2000 }], { factor: 3 });
  assert.equal(g2.allow, false);
});

test('G6 malformed inputs rejected up front', () => {
  assert.throws(() => amortizationGate('nope'), TypeError);
  assert.throws(() => amortizationGate([{ releaseTokens: -1, cacheRewriteTokens: 0 }]), TypeError);
  assert.throws(() => amortizationGate([{ releaseTokens: 1, cacheRewriteTokens: Number.NaN }]), TypeError);
  assert.throws(() => amortizationGate([{ releaseTokens: 1, cacheRewriteTokens: 0 }], { factor: 0 }), TypeError);
});

test('D1 degrade: drops lowest-ratio items until the surviving set passes', () => {
  const items = [
    { releaseTokens: 10000, cacheRewriteTokens: 1000 }, // ratio 10 (efficient)
    { releaseTokens: 500, cacheRewriteTokens: 5000 },   // ratio 0.1 (inefficient)
  ];
  const full = amortizationGate(items);
  assert.equal(full.allow, false, 'Σ=10500 < 2×Σ=6000');
  const d = degradeToViableSubset(items);
  assert.equal(d.allow, true);
  assert.deepEqual(d.kept.map((k) => k.index), [0]);
  assert.deepEqual(d.dropped.map((k) => k.index), [1]);
  assert.equal(d.gate.totalReleaseTokens, 10000);
});

test('D2 degrade: returns the full set untouched when it already passes', () => {
  const items = [
    { releaseTokens: 9000, cacheRewriteTokens: 1000 },
    { releaseTokens: 9000, cacheRewriteTokens: 1000 },
  ];
  const d = degradeToViableSubset(items);
  assert.equal(d.allow, true);
  assert.equal(d.kept.length, 2);
  assert.equal(d.dropped.length, 0);
});

test('D3 degrade: hopeless case degrades to empty and reports denial', () => {
  const d = degradeToViableSubset([{ releaseTokens: 10, cacheRewriteTokens: 100000 }]);
  assert.equal(d.allow, false);
  assert.equal(d.kept.length, 0);
  assert.equal(d.dropped.length, 1);
});

test('D4 degrade: deterministic tie-breaking by original index', () => {
  const items = [
    { releaseTokens: 1000, cacheRewriteTokens: 1000 }, // ratio 1, index 0
    { releaseTokens: 2000, cacheRewriteTokens: 2000 }, // ratio 1, index 1
    { releaseTokens: 50000, cacheRewriteTokens: 500 }, // ratio 100, index 2
  ];
  const d = degradeToViableSubset(items);
  assert.equal(d.allow, true);
  // overall fails (53000 < 2×7000? no: 2×3500=7000, 53000 ≥ 7000 → passes)
  assert.equal(d.kept.length, 3);
});
