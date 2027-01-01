/** Pure-function + archive-contract fixtures for the exploratory readCount-age precheck. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pearson, spearman, averageRanks, p2Decision } from '../tools/g2-readcount-age-precheck.mjs';

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

test('pearson and spearman agree on perfectly monotone series', () => {
  assert.equal(pearson([1, 2, 3, 4], [2, 4, 6, 8]), 1);
  assert.equal(spearman([1, 2, 3, 4], [2, 4, 6, 8]), 1);
  assert.equal(pearson([1, 2, 3, 4], [8, 6, 4, 2]), -1);
  assert.equal(spearman([1, 2, 3, 4], [8, 6, 4, 2]), -1);
  assert.equal(pearson([1, 1, 1, 1], [1, 2, 3, 4]), null);
  assert.equal(spearman([1], [2]), null);
});

test('spearman uses average ranks for ties', () => {
  assert.deepEqual(averageRanks([1, 1, 2, 3]), [1.5, 1.5, 3, 4]);
  assert.deepEqual(averageRanks([1, 2, 2, 3]), [1, 2.5, 2.5, 4]);
  assert.equal(spearman([1, 1, 2, 3], [1, 2, 2, 3]), 5 / 6);
});

test('p2Decision maps review thresholds verbatim', () => {
  assert.equal(p2Decision(0.2).worthRunning, false);
  assert.equal(p2Decision(0.8).worthRunning, false);
  assert.equal(p2Decision(0.5).worthRunning, true);
  assert.equal(p2Decision(-0.5).worthRunning, true);
  assert.equal(p2Decision(null).worthRunning, null);
});

test('archived precheck JSON stays exploratory with consistent scopes', () => {
  const r = JSON.parse(readFileSync('workbuddy/results/wb-g2-readcount-age-precheck-20270101.json', 'utf8'));
  assert.equal(r.exploratory, true);
  assert.equal(r.preRegistered, false);
  assert.equal(r.timingSource, 'lib/forget-timing.js');
  assert.equal(r.noGate, true);
  assert.equal(r.modelCalls, 0);
  assert.equal(r.dshTokens, 0);
  assert.match(r.scope.holdoutRule, /mod 5/);
  assert.equal(r.byScope.overall.n, r.byScope.train.n + r.byScope.holdout.n);
  for (const s of ['overall', 'train', 'holdout']) {
    for (const k of ['pearson', 'spearman']) {
      assert.ok(r.byScope[s][k] >= -1 && r.byScope[s][k] <= 1);
    }
  }
  assert.deepEqual(r.recommendation, p2Decision(r.byScope.overall.spearman));
});

console.log(`PASS all ${passed} readCount-age precheck fixtures`);
