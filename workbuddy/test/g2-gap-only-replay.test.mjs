/**
 * WorkBuddy G2 gap-only pre-registered shadow replay (synthetic fixtures + archive contract).
 * Verifies session-level holdout rule, frozen cost accounting, node-level gap
 * protection (never readCount / span), whole-reject fallback, aggregate
 * identities, five pre-registered criteria boundaries and archive consistency.
 *
 *   node workbuddy/test/g2-gap-only-replay.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  PRE_REG, TOMBSTONE_CHARS, HOLDOUT_MOD,
  isHoldout, surfaceChars, buildBatch, aggregate, verdict,
} from '../tools/g2-gap-only-replay.mjs';
import { GAP_PROTECT, FALLBACK_MODE } from '../../experiments/ab/lib/g2-gap-only-split.mjs';
import { AMORTIZATION_FACTOR } from '../../lib/amortization.js';
import { labelCompactionG2 } from '../lib/g2-rereference.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const call = (seq, name, args, callId) => ({ seq, type: 'tool/call', data: { name, arguments: JSON.stringify(args), callId } });
const result = (seq, toolCallId, chars) => ({ seq, type: 'tool/result', data: { toolCallId, status: 'completed', chars } });
const assistant = (seq) => ({ seq, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'step' }] } } });
const user = (seq, text) => ({ seq, type: 'user/message', data: { content: [{ type: 'text', text }] } });
const summary = (seq, chars) => ({ seq, type: 'compaction/summary', data: { chars } });

/** Synthetic window: cold_big (gap=null, high readCount), hot_small (gap=3, low readCount). */
const HOT_EVENTS = [
  user(0, 'task'),
  call(1, 'Read', { file_path: 'C:/proj/cold_big.txt' }, 'c1'),
  result(2, 'c1', 4000),
  assistant(3), assistant(4), assistant(5), assistant(6), assistant(7),
  call(8, 'Read', { file_path: 'C:/proj/hot_small.txt' }, 'c2'),
  result(9, 'c2', 60),
  assistant(10),
  call(11, 'Read', { file_path: 'C:/proj/hot_small.txt' }, 'c3'),
  result(12, 'c3', 60),
  assistant(13),
  summary(14, 200),                                    // planSeq
  call(15, 'Read', { file_path: 'C:/proj/hot_small.txt' }, 'c4'),
  result(16, 'c4', 60),
  assistant(17),
  summary(18, 50),                                     // horizonEnd
];
const HOT_COMPACTION = { planSeq: 14, windowStart: -1, shadowedSeqs: [2, 9, 12] };

/** Synthetic window where the single evictable node is too small to pass factor=2. */
const REJECT_EVENTS = [
  user(0, 'task'),
  call(1, 'Read', { file_path: 'C:/proj/tiny_cold.txt' }, 'c1'),
  result(2, 'c1', 40),
  assistant(3),
  call(4, 'Read', { file_path: 'C:/proj/hot_payload.txt' }, 'c2'),
  result(5, 'c2', 2000),
  assistant(6),
  call(7, 'Read', { file_path: 'C:/proj/hot_payload.txt' }, 'c3'),
  result(8, 'c3', 100),
  assistant(9),
  summary(10, 150),                                    // planSeq
  call(11, 'Read', { file_path: 'C:/proj/hot_payload.txt' }, 'c4'),
  result(12, 'c4', 100),
  assistant(13),
  summary(14, 50),                                     // horizonEnd
];
const REJECT_COMPACTION = { planSeq: 10, windowStart: -1, shadowedSeqs: [2, 5, 8] };

const baseRow = (over = {}) => ({
  applied: true, evictableNodes: 2, splitGateAllow: true,
  falseForgetsFull: 100, falseForgetsSplit: 20, savedNeeded: 80,
  extraContextChars: 240000, fullReleaseChars: 800000, splitReleaseChars: 560000,
  extraProtectedChars: 240000, extraTombstoneChars: 0, extraFallbackChars: 0,
  protectedNeeded: 80, neededNodes: 100, fullGateAllow: true,
  ...over,
});

test('session-level holdout rule is deterministic and sha256(sessionKey)[0] mod 5 == 0', () => {
  for (const k of ['alpha', 'beta', '7231799335', '3a5bc58f5a', 'session-42']) {
    const expected = createHash('sha256').update(String(k)).digest()[0] % HOLDOUT_MOD === 0;
    assert.equal(isHoldout(k), expected, `holdout differs for ${k}`);
    assert.equal(isHoldout(k), isHoldout(k), 'holdout must be stable');
  }
  assert.equal(HOLDOUT_MOD, 5);
});

test('surfaceChars counts only surface node text and ignores non-surface events', () => {
  assert.equal(surfaceChars(result(2, 'c1', 4000)), 4000);
  assert.equal(surfaceChars(user(0, 'abc')), 3);
  assert.equal(surfaceChars(assistant(3)), 4);
  assert.equal(surfaceChars(call(1, 'Read', {}, 'c1')), 0);
  assert.equal(surfaceChars(summary(14, 200)), 0);
});

test('frozen constants match the pre-registered protocol', () => {
  assert.equal(GAP_PROTECT, 16);
  assert.equal(TOMBSTONE_CHARS, 64);
  assert.equal(AMORTIZATION_FACTOR, 2);
  assert.equal(FALLBACK_MODE.WHOLE_REJECT, 'whole-reject');
  assert.equal(PRE_REG, 'docs/WB-G2-GAP-ONLY-PREREG-20270101.md');
});

test('buildBatch protects node-level gap<=16 and never uses readCount', () => {
  const row = buildBatch({
    events: HOT_EVENTS, c: HOT_COMPACTION, horizonEnd: 18,
    tombstoneChars: TOMBSTONE_CHARS, fallbackMode: FALLBACK_MODE.WHOLE_REJECT,
  });
  assert.ok(row, 'synthetic batch must produce a row');
  assert.equal(row.keyedNodes, 3);
  assert.equal(row.neededNodes, 2, 'both hot_small outputs are re-pointed in horizon');
  assert.equal(row.protectedNodes, 1, 'only seq 9 (gap=3) is protected');
  assert.equal(row.evictableNodes, 2, 'seq 2 cold_big and seq 12 (gap=null) are evictable');
  assert.equal(row.applied, true);
  assert.equal(row.tombstoneRuns, 2, 'seq 2 and seq 12 form two contiguous evictable runs');
  assert.equal(row.falseForgetsSplit, 1, 'seq 12 is needed but gap=null so not protected');
  assert.equal(row.savedNeeded, 1);
  assert.equal(row.tailChars, 4, 'frozen tailChars definition: assistant(13) sits after last shadowed node (12) and before planSeq (14)');
  // Shared timing detail proves readCount is hotter on the UNPROTECTED node:
  // cold_big (seq 2): readCount=7, gap=null; hot_small (seq 9): readCount=2, gap=3.
  const timing = labelCompactionG2({ events: HOT_EVENTS, compaction: HOT_COMPACTION, horizonEnd: 18 });
  const bySeq = new Map(timing.nodes.map((n) => [n.seq, n]));
  assert.equal(bySeq.get(2).readCount > bySeq.get(9).readCount, true);
  assert.equal(bySeq.get(2).gap, null);
  assert.equal(bySeq.get(9).gap, 3);
});

test('whole-reject fallback rejects a low-release split and preserves all needed', () => {
  const row = buildBatch({
    events: REJECT_EVENTS, c: REJECT_COMPACTION, horizonEnd: 14,
    tombstoneChars: TOMBSTONE_CHARS, fallbackMode: FALLBACK_MODE.WHOLE_REJECT,
  });
  assert.ok(row);
  assert.equal(row.evictableNodes, 2, 'tiny_cold and seq 8 (gap=null) are evictable');
  assert.equal(row.applied, false, 'tiny_cold cannot pass factor=2');
  assert.equal(row.splitGateAllow, false);
  assert.equal(row.falseForgetsSplit, 0);
  assert.equal(row.savedNeeded, row.neededNodes);
  assert.equal(row.extraContextChars, row.fullReleaseChars, 'rejected batch extraContextChars equals full single-tombstone release');
});

test('aggregate enforces extra-context identity and needed/false-forget complement', () => {
  const applied = buildBatch({
    events: HOT_EVENTS, c: HOT_COMPACTION, horizonEnd: 18,
    tombstoneChars: TOMBSTONE_CHARS, fallbackMode: FALLBACK_MODE.WHOLE_REJECT,
  });
  const rejected = buildBatch({
    events: REJECT_EVENTS, c: REJECT_COMPACTION, horizonEnd: 14,
    tombstoneChars: TOMBSTONE_CHARS, fallbackMode: FALLBACK_MODE.WHOLE_REJECT,
  });
  const a = aggregate([applied, rejected]);
  assert.equal(a.batches, 2);
  assert.equal(a.appliedBatches, 1);
  assert.equal(a.gateRejectedBatches, 1);
  assert.equal(a.identityMaxDiff, 0, 'extraContextChars == fullRelease - actualRelease per batch');
  assert.equal(a.savedNeeded, a.b0FalseForgets - a.falseForgetsSplit);
  assert.equal(a.evictableBatches, 2);
  assert.equal(a.gatePassBatches, 1);
  assert.equal(a.c3, 0.5);
  assert.equal(a.c1a, 0.25);
  assert.equal(a.c1b, 0.75, 'cold-but-needed seq 12 is evicted, so survival recall falls below 0.80');
});

test('verdict requires all five pre-registered criteria on every scope', () => {
  // c1b = 1 - c1a by construction, so the binding overlap is c1a <= 0.20.
  const clean = baseRow();
  assert.equal(verdict(aggregate([clean])).pass, true);
  const cases = [
    ['C1b', { falseForgetsSplit: 21, savedNeeded: 79, extraContextChars: 237000 }, (v) => !v.checks.C1b],
    ['C2a', { extraContextChars: 240080 }, (v) => !v.checks.C2a],
    ['C2b', { fullReleaseChars: 300000 }, (v) => !v.checks.C2b],
    ['C3', { splitGateAllow: false }, (v) => !v.checks.C3],
  ];
  for (const [name, over, check] of cases) {
    const v = verdict(aggregate([baseRow(over)]));
    assert.equal(v.pass, false, `${name} breach must fail`);
    assert.equal(check(v), true, `${name} check must be the failing one`);
  }
  assert.equal(verdict(aggregate([baseRow({ falseForgetsSplit: 20, extraContextChars: 240000, fullReleaseChars: 800000 })])).pass, true);
});

test('archived replay JSON is internally consistent with frozen criteria', () => {
  const jsonPath = join(ROOT, 'workbuddy', 'results', 'wb-g2-gap-only-prereg-20270101.json');
  assert.equal(existsSync(jsonPath), true, 'archived replay JSON must exist');
  const r = JSON.parse(readFileSync(jsonPath, 'utf8'));
  assert.equal(r.preRegistration, PRE_REG);
  assert.deepEqual(r.frozenConstants, {
    GAP_PROTECT: 16, TOKEN_CHARS: 4, factor: 2,
    fallbackMode: 'whole-reject', primaryTombstoneChars: 64,
    sessionHoldoutRule: 'sha256(sessionKey)[0] mod 5 == 0',
    tailCharsDefinition: 'surface node chars strictly after last shadowed node and before planSeq',
  });
  assert.equal(r.scope.modelCalls, 0);
  assert.equal(r.scope.dshTokens, 0);
  assert.equal(r.scope.gateIntegrated, false);
  assert.equal(r.criteria.C1a, 'falseForgetsSplit / b0FalseForgets <= 0.25');
  assert.equal(r.criteria.C1b, 'savedNeeded / b0FalseForgets >= 0.80');
  assert.equal(r.criteria.C2a, 'extraContextChars / savedNeeded <= 3000');
  assert.equal(r.criteria.C2b, 'extraContextChars / fullReleaseChars <= 0.50');
  assert.equal(r.criteria.C3, 'gatePassBatches / evictableBatches >= 0.80');
  for (const k of ['overall', 'train', 'holdout']) {
    assert.deepEqual(r.verdicts[k], verdict(r.groups[k]), `verdict mismatch for ${k}`);
    assert.equal(r.groups[k].identityMaxDiff, 0, `identity drift for ${k}`);
  }
  const allPass = Object.values(r.verdicts).every((v) => v.pass);
  assert.equal(r.decision.startsWith(allPass ? 'PASS:' : 'STOP:'), true);
  assert.equal(r.mhostSensitivity.note.includes('NON-CRITERION'), true);
  assert.equal(r.postHocDiagnostics.note.includes('STOP unchanged'), true);
});
