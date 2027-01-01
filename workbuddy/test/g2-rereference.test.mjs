/**
 * G2 post-compaction re-reference labeling (pure, synthetic fixture only).
 * Verifies strict pre-plan signals from lib/forget-timing.js, horizon bounds,
 * label semantics, AUC direction and threshold calibration.
 *
 *   node workbuddy/test/g2-rereference.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { labelCompactionG2, signalStats, thresholdTable, auc } from '../lib/g2-rereference.mjs';
import { computeForgetTiming } from '../../lib/forget-timing.js';

const call = (seq, name, args, callId) => ({ seq, type: 'tool/call', data: { name, arguments: JSON.stringify(args), callId } });
const result = (seq, toolCallId, status = 'completed', text = 'ok') => ({
  seq, type: 'tool/result', data: { toolCallId, status, text },
});
const assistant = (seq) => ({ seq, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'step' }] } } });
const user = (seq, text) => ({ seq, type: 'user/message', data: { content: [{ type: 'text', text }] } });
const summary = (seq) => ({ seq, type: 'compaction/summary', data: { chars: 100 } });

const EVENTS = [
  user(0, 'task'),
  call(1, 'Read', { file_path: 'C:/proj/alpha.txt' }, 'c1'),
  result(2, 'c1'),
  assistant(3),
  call(4, 'Read', { file_path: 'C:/proj/beta.txt' }, 'c2'),
  result(5, 'c2'),
  assistant(6),
  call(7, 'Grep', { pattern: 'beta.txt', path: 'C:/proj' }, 'c3'),
  result(8, 'c3'),
  assistant(9),
  summary(11),                                             // planSeq
  call(12, 'Read', { file_path: 'C:/proj/beta.txt' }, 'c4'), // reread beta
  result(13, 'c4'),
  call(14, 'Grep', { pattern: 'alpha', path: 'C:/proj' }, 'c5'), // no alias match
  result(15, 'c5', 'incomplete', 'beta.txt not found'),      // error beta via result text
  user(16, '请把 beta.txt 重读一下'),                        // correction beta
  assistant(17),
  summary(18),                                             // next planSeq -> horizonEnd
  call(19, 'Read', { file_path: 'C:/proj/beta.txt' }, 'c6'), // outside horizon
  result(20, 'c6'),
];

const COMPACTION = { planSeq: 11, windowStart: -1, shadowedSeqs: [2, 5] };

test('pre-plan signals come verbatim from lib/forget-timing.js, with no look-ahead', () => {
  const g2 = labelCompactionG2({ events: EVENTS, compaction: COMPACTION, horizonEnd: 18 });
  assert.equal(g2.nodes.length, 2, 'only tool/result nodes carry keys');
  const alpha = g2.nodes.find((n) => n.key.endsWith('alpha.txt'));
  const beta = g2.nodes.find((n) => n.key.endsWith('beta.txt'));
  const timing = computeForgetTiming(EVENTS, COMPACTION.shadowedSeqs, { planSeq: 11 });
  assert.equal(alpha.readCount, timing.perNode[0].readCount);
  assert.equal(alpha.lastReferencedSeq, timing.perNode[0].lastReferencedSeq);
  assert.equal(beta.readCount, timing.perNode[1].readCount);
  assert.equal(beta.lastReferencedSeq, timing.perNode[1].lastReferencedSeq, 'post-plan call at seq 12 does not leak backwards');
  assert.equal(alpha.readCount, 3);
  assert.equal(alpha.gap, null);
  assert.equal(beta.readCount, 2);
  assert.equal(beta.lastReferencedSeq, 7);
  assert.equal(beta.gap, 4);
  assert.equal(alpha.age, 9);
  assert.equal(beta.age, 6);
});

test('outcome labels respect the (planSeq, horizonEnd) horizon and label kinds', () => {
  const g2 = labelCompactionG2({ events: EVENTS, compaction: COMPACTION, horizonEnd: 18 });
  assert.equal(g2.horizonCalls, 2, 'only calls in (planSeq, horizonEnd) are in scope');
  assert.equal(g2.horizonResults, 2);
  const alpha = g2.nodes.find((n) => n.key.endsWith('alpha.txt'));
  const beta = g2.nodes.find((n) => n.key.endsWith('beta.txt'));
  assert.equal(alpha.needed, false);
  assert.equal(alpha.reuse, false);
  assert.equal(alpha.firstOutcomeSeq, null);
  assert.equal(beta.reread, true);
  assert.equal(beta.repoint, true);
  assert.equal(beta.reuse, true);
  assert.equal(beta.needed, true);
  assert.equal(beta.research, false);
  assert.equal(beta.rewrite, false);
  assert.equal(beta.error, true);
  assert.equal(beta.correction, true);
  assert.equal(beta.firstOutcomeSeq, 12, 'call at seq 19 outside horizon is ignored');
  assert.deepEqual(beta.outcomeKinds, ['repoint', 'reread', 'error', 'correction']);
});

test('research and rewrite labels distinguish Grep/Glob and Edit/Write from Read', () => {
  const events = [
    user(0, 'task'),
    call(1, 'Read', { file_path: 'C:/proj/tool.mjs' }, 'x1'),
    result(2, 'x1'),
    summary(4),
    call(5, 'Grep', { pattern: 'TODO', path: 'C:/proj/tool.mjs' }, 'x2'),
    result(6, 'x2'),
    call(7, 'Edit', { file_path: 'C:/proj/tool.mjs', old_string: 'a', new_string: 'b' }, 'x3'),
    result(8, 'x3'),
    call(9, 'Bash', { command: 'cat C:/proj/tool.mjs' }, 'x4'),
    result(10, 'x4'),
  ];
  const g2 = labelCompactionG2({ events, compaction: { planSeq: 4, windowStart: -1, shadowedSeqs: [2] }, horizonEnd: 11 });
  assert.equal(g2.nodes.length, 1);
  const n = g2.nodes[0];
  assert.equal(n.research, true);
  assert.equal(n.rewrite, true);
  assert.equal(n.reread, true, 'read-style shell command counts as reread');
  assert.equal(n.needed, true);
});

test('AUC direction: recencyGap/prePlanReferenced predict, readCount does not on this fixture', () => {
  const g2 = labelCompactionG2({ events: EVENTS, compaction: COMPACTION, horizonEnd: 18 });
  const st = signalStats(g2.nodes, 'needed');
  assert.equal(st.n, 2);
  assert.equal(st.positive, 1);
  assert.equal(st.negative, 1);
  assert.equal(st.auc.readCount, 0, 'cold alpha has higher readCount (3 vs 2)');
  assert.equal(st.auc.recencyGap, 1, 'beta was referenced closer to plan');
  assert.equal(st.auc.recencyAge, 1);
  assert.equal(st.auc.prePlanReferenced, 1);
  assert.equal(auc([1, 2], [true, true]), null, 'empty negative class -> null');
  assert.equal(auc([1, 1], [false, true]), 0.5, 'ties contribute 0.5');
});

test('thresholdTable reports exact precision/recall/lift (observation only)', () => {
  const g2 = labelCompactionG2({ events: EVENTS, compaction: COMPACTION, horizonEnd: 18 });
  const t = thresholdTable(g2.nodes, 'needed');
  assert.equal(t.baseRate, 0.5);
  assert.equal(t.total, 2);
  assert.equal(t.positives, 1);
  assert.deepEqual(t.gap.find((r) => r.threshold === 'gap<=4'), {
    threshold: 'gap<=4', kept: 1, keptShare: 0.5, recalled: 1, precision: 1, recall: 1, lift: 2, missed: 0,
  });
  assert.equal(t.readCount.find((r) => r.threshold === 'readCount>=4').kept, 0);
});
