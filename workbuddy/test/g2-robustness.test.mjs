/** Synthetic + archive-contract fixtures for WorkBuddy G2 P1 robustness. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  binOf, holdoutOf, scoreOf, rawAuc, stratifiedAuc, verdicts,
  WINDOW_BINS, WINDOW_LABELS, NODE_BINS, NODE_LABELS, NODE_MIN_CALLS, MIN_STRATUM_POS, PRE_REG,
} from '../tools/g2-robustness.mjs';
import { isHoldout } from '../tools/g2-gap-only-replay.mjs';
import { auc } from '../lib/g2-rereference.mjs';

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

test('frozen exposure bins are half-open with an infinite upper bound', () => {
  assert.deepEqual(WINDOW_LABELS, ['W0 [0,10)', 'W1 [10,25)', 'W2 [25,60)', 'W3 [60,150)', 'W4 [150,inf)']);
  assert.deepEqual(NODE_LABELS, ['N0 [4,10)', 'N1 [10,25)', 'N2 [25,60)', 'N3 [60,inf)']);
  assert.equal(NODE_MIN_CALLS, 4);
  assert.equal(binOf(0, WINDOW_BINS), 0);
  assert.equal(binOf(9.999, WINDOW_BINS), 0);
  assert.equal(binOf(10, WINDOW_BINS), 1);
  assert.equal(binOf(24.999, WINDOW_BINS), 1);
  assert.equal(binOf(25, WINDOW_BINS), 2);
  assert.equal(binOf(150, WINDOW_BINS), 4);
  assert.equal(binOf(1e9, WINDOW_BINS), 4);
  assert.equal(binOf(-1, WINDOW_BINS), -1);
  assert.equal(binOf(NaN, WINDOW_BINS), -1);
  assert.equal(binOf(3, NODE_BINS), -1);
  assert.equal(binOf(4, NODE_BINS), 0);
  assert.equal(binOf(60, NODE_BINS), 3);
});

test('session-level holdout is deterministic and identical to P0 frozen rule', () => {
  for (const key of ['s0', 's1', 'session-alpha', 'abc123', '00000', 'holdout-test']) {
    assert.equal(holdoutOf(key), isHoldout(key), `holdout divergence for ${key}`);
    assert.equal(holdoutOf(key), holdoutOf(key));
  }
  const keys = Array.from({ length: 30 }, (_, i) => `fixture-session-${i}`);
  const holdout = keys.filter(holdoutOf);
  assert.ok(holdout.length > 0 && holdout.length < keys.length, 'rule must split at least one way');
});

test('scoreOf and rawAuc use lib/forget-timing.js direction and shared ties=0.5 AUC', () => {
  const nodes = [
    { gap: 2, age: 5, readCount: 9, prePlanReferenced: true, needed: true, reuse: true },
    { gap: 4, age: 8, readCount: 3, prePlanReferenced: true, needed: true, reuse: false },
    { gap: 20, age: 21, readCount: 12, prePlanReferenced: true, needed: false, reuse: false },
    { gap: null, age: 30, readCount: 1, prePlanReferenced: false, needed: false, reuse: false },
  ];
  assert.equal(scoreOf(nodes[0], 'recencyGap'), -2);
  assert.equal(scoreOf(nodes[2], 'recencyGap'), -20);
  assert.equal(scoreOf(nodes[3], 'recencyGap'), Number.MIN_SAFE_INTEGER);
  assert.equal(scoreOf(nodes[0], 'recencyAge'), -5);
  assert.equal(scoreOf(nodes[0], 'prePlanReferenced'), 1);
  assert.equal(scoreOf(nodes[3], 'prePlanReferenced'), 0);
  const expected = Math.round(auc([-2, -4, -20, Number.MIN_SAFE_INTEGER], [true, true, false, false]) * 1000) / 1000;
  assert.equal(rawAuc(nodes, 'recencyGap', 'needed'), expected);
  assert.equal(rawAuc(nodes, 'recencyGap', 'reuse'), 1);
});

test('stratifiedAuc removes Simpson reversal caused by exposure imbalance', () => {
  // Low-exposure stratum: few positives, all at higher scores than its negatives.
  // High-exposure stratum: many positives, all at lower scores than its negatives.
  // Unstratified AUC is 0.36 (looks reversed), stratified AUC is 1.000.
  const rows = [
    { readCount: 8, y: true, bin: 0 },
    { readCount: 7, y: false, bin: 0 },
    { readCount: 6, y: false, bin: 0 },
    { readCount: 5, y: false, bin: 0 },
    { readCount: 4, y: false, bin: 0 },
    { readCount: 3, y: true, bin: 1 },
    { readCount: 2, y: true, bin: 1 },
    { readCount: 1, y: true, bin: 1 },
    { readCount: 0.5, y: true, bin: 1 },
    { readCount: 0, y: false, bin: 1 },
  ];
  assert.equal(auc(rows.map((r) => r.readCount), rows.map((r) => r.y)), 0.36);
  const res = stratifiedAuc(rows, 'readCount', 'y');
  assert.equal(res.auc, 1);
  assert.equal(res.pairs, 8);
  assert.deepEqual(res.strata.map((x) => [x.bin, x.n, x.pos, x.neg, x.pairs, x.auc]), [
    [0, 5, 1, 4, 4, 1],
    [1, 5, 4, 1, 4, 1],
  ]);
});

test('stratifiedAuc handles ties and skips single-class or negative-bin strata', () => {
  const rows = [
    { readCount: 5, y: true, bin: 0 },
    { readCount: 5, y: false, bin: 0 },
    { readCount: 9, y: true, bin: 1 },
    { readCount: 1, y: false, bin: 1 },
    { readCount: 100, y: true, bin: 2 }, // single-class stratum ignored
    { readCount: 1, y: false, bin: -1 }, // out-of-range bin ignored
  ];
  const res = stratifiedAuc(rows, 'readCount', 'y');
  assert.equal(res.pairs, 2);
  assert.equal(res.auc, 0.75); // (0.5 + 1) / 2
  assert.equal(res.strata.length, 3);
  assert.equal(res.strata[2].auc, null);
  assert.equal(stratifiedAuc(rows.filter((r) => r.bin === 2), 'readCount', 'y').auc, null);
});

test('verdicts R1-R4 are independent and P0 STOP is never overridden', () => {
  const block = (gapRaw = 0.82, gapStrat = 0.84, rcRaw = 0.42, rcStrat = 0.40) => ({
    n: 100,
    positive: 50,
    signals: Object.fromEntries([
      'recencyGap', 'readCount', 'recencyAge', 'prePlanReferenced',
    ].map((sig) => [sig, {
      raw: sig === 'recencyGap' ? gapRaw : sig === 'readCount' ? rcRaw : 0.6,
      windowStratified: sig === 'recencyGap' ? gapStrat : sig === 'readCount' ? rcStrat : 0.6,
      windowDelta: 0,
    }])),
  });
  const byScope = Object.fromEntries(['overall', 'train', 'holdout'].map((s) =>
    [s, { needed: block(), reuse: block() }]));
  const base = verdicts(byScope);
  assert.deepEqual([base.R1_sessionHoldout, base.R2_exposureStratified, base.R3_readCountReverseRobust, base.R4_labelConsistency, base.robust],
    [true, true, true, true, true]);
  assert.match(base.note, /P0 STOP/);

  const badHoldout = structuredClone(byScope);
  badHoldout.holdout.needed.signals.recencyGap.raw = 0.49;
  assert.equal(verdicts(badHoldout).R1_sessionHoldout, false);

  const badStrat = structuredClone(byScope);
  badStrat.overall.reuse.signals.recencyGap.windowStratified = 0.50;
  assert.equal(verdicts(badStrat).R2_exposureStratified, false);

  const badReadCount = structuredClone(byScope);
  badReadCount.train.needed.signals.readCount.windowStratified = 0.55;
  assert.equal(verdicts(badReadCount).R3_readCountReverseRobust, false);

  const badLabel = structuredClone(byScope);
  badLabel.overall.reuse.signals.recencyGap.raw = 0.45;
  const vBadLabel = verdicts(badLabel);
  assert.equal(vBadLabel.R4_labelConsistency, false);
  assert.equal(vBadLabel.R1_sessionHoldout, true);
});

test('archived P1 JSON matches frozen pre-registration constants and verdict recomputation', () => {
  const r = JSON.parse(readFileSync('workbuddy/results/wb-g2-robustness-20270101.json', 'utf8'));
  assert.equal(r.preRegistration, PRE_REG);
  assert.equal(r.timingSource, 'lib/forget-timing.js');
  assert.deepEqual(r.frozenBins.window, WINDOW_LABELS);
  assert.deepEqual(r.frozenBins.node, NODE_LABELS);
  assert.equal(r.frozenBins.nodeMinCalls, NODE_MIN_CALLS);
  assert.match(r.scope.holdoutRule, /mod 5/);
  assert.equal(r.method.noGate, true);
  assert.equal(r.method.modelCalls, 0);
  assert.equal(r.method.dshTokens, 0);
  assert.deepEqual(r.verdicts, verdicts(r.byScope, r.scope));
  assert.equal(r.verdicts.R1_holdoutPower, 'insufficient');
  assert.match(r.verdicts.note, /不作为独立复现/);
  for (const scope of ['overall', 'train', 'holdout']) {
    for (const label of ['needed', 'reuse']) {
      const d = r.byScope[scope][label].signals.recencyGap;
      const strata = r.strata[scope][label].window;
      const pairs = strata.reduce((a, x) => a + x.pairs, 0);
      assert.equal(d.windowPairs, pairs, `${scope}/${label} pair total`);
      for (const x of strata) {
        assert.equal(x.pairs, x.pos * x.neg);
        assert.equal(x.interpretable, x.pos >= MIN_STRATUM_POS);
      }
    }
  }
  assert.equal(r.strata.overall.reuse.window[0].interpretable, false, 'W0 reuse has n_pos<10');
});

console.log(`PASS all ${passed} P1 robustness fixtures`);
