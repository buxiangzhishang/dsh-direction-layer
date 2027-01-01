/**
 * Synthetic-fixture tests for DSH-side G2 outcome labeling.
 * No real transcript content, no model calls, no executor/gate changes.
 */
import assert from 'node:assert/strict';
import {
  labelForgetG2, nextPlanSeq, describeCall, callMatchesKey, isReadCall, isWriteCall,
  auc, signalStats, thresholdTable,
} from '../experiments/ab/lib/g2-rereference.mjs';

const call = (seq, callId, name, args) => ({
  seq, type: 'tool/call', data: { callId, name, arguments: JSON.stringify(args) },
});
const result = (seq, callId, { text = 'ok', isError = false } = {}) => ({
  seq,
  type: 'tool/result',
  sourceEventSeqs: [seq - 1],
  data: { message: { toolCallId: callId, content: [{ type: 'text', text }], isError } },
});
const msg = (seq, text, type = 'assistant/message') => ({
  seq, type, data: type === 'assistant/message'
    ? { message: { content: [{ type: 'text', text }] } }
    : { content: [{ type: 'text', text }] },
});

// 1. Pre-plan horizon must start at compaction/start seq (no pre-plan leakage).
const events = [
  msg(1, 'task', 'user/message'),
  call(2, 'c1', 'pwsh', { command: 'node tools/dump.mjs 1' }),
  result(3, 'c1', { text: 'large dump' }),
  call(4, 'c2', 'read', { file_path: 'c:/p/rules.json' }),
  result(5, 'c2', { text: '{"overlays":{}}' }),
  call(6, 'c3', 'edit', { file_path: 'c:/p/rules.json' }),
  result(7, 'c3'),
  msg(8, 'rules.json is the active target'),
  call(9, 'c4', 'read', { file_path: 'c:/p/other.json' }),
  result(10, 'c4', { text: '{}' }),
  { seq: 11, type: 'compaction/start', data: { compactionId: 'k1' } },
  { seq: 12, type: 'compaction/summary', data: { compactionId: 'k1', shadowedSeqs: [3, 5, 7, 10] } },
  { seq: 13, type: 'compaction/end', data: { compactionId: 'k1' } },
  call(14, 'c5', 'read', { file_path: 'c:/p/rules.json' }),
  result(15, 'c5', { text: '{"overlays":{"1":"X"}}' }),
  call(16, 'c6', 'grep', { pattern: 'rules.json', path: 'c:/p' }),
  result(17, 'c6', { text: 'rules.json:1:overlays' }),
  call(18, 'c7', 'pwsh', { command: 'node tools/dump.mjs 1' }),
  result(19, 'c7', { text: 'exit code 5', isError: true }),
  msg(20, '忘了 rules.json，重读', 'user/message'),
];
const planSeq = 11;
const slice = [3, 5, 7, 10];
const label = labelForgetG2({ events, forget: { planSeq, slice } });
assert.equal(label.nodes.length, 4, 'all four shadowed nodes have resource keys');
const n5 = label.nodes.find((n) => n.seq === 5);
const n3 = label.nodes.find((n) => n.seq === 3);
const n7 = label.nodes.find((n) => n.seq === 7);
const n10 = label.nodes.find((n) => n.seq === 10);
assert.equal(n5.reread, true);
assert.equal(n5.research, true);
assert.equal(n5.rewrite, false);
assert.equal(n5.repoint, true);
assert.equal(n5.needed, true);
assert.equal(n5.gap, 3, 'pre-plan reference at seq 8 => gap = 11 - 8');
assert.equal(n5.staleBeforePlan, true, 'edit on same key at seq 6');
assert.equal(n5.correction, true);
assert.equal(n3.error, true, 'post-plan error result on same command');
assert.equal(n3.needed, true, 'error weak proxy can co-occur with repoint');
assert.equal(n3.reread, false);
assert.equal(n3.gap, null);
assert.equal(n7.rewrite, false, 'post-plan calls on rules.json are read/grep, not edit/write');
assert.equal(n7.needed, true);
assert.equal(n10.needed, false, 'no post-plan reference to other.json');
assert.equal(nextPlanSeq(events, planSeq), Infinity);
assert.equal(nextPlanSeq([...events, { seq: 30, type: 'compaction/start', data: {} }], planSeq), 30);

// 2. Helper key matching and AUC/stat table direction.
const aliases = ['c:/p/rules.json', 'rules.json'];
const c = describeCall(call(14, 'c5', 'read', { file_path: 'c:/p/rules.json' }));
assert.equal(callMatchesKey(c, aliases), true);
assert.equal(isReadCall(c, aliases), true);
assert.equal(isWriteCall(c, aliases), false);
assert.equal(isWriteCall(describeCall(call(21, 'c8', 'edit', { file_path: 'c:/p/rules.json' })), aliases), true);
assert.equal(auc([-1, -2, -3, -10], [true, true, false, false]), 1);
assert.equal(auc([1, 2, 3, 10], [true, true, false, false]), 0);
const stats = signalStats(label.nodes, 'needed');
assert.equal(stats.positive, 3);
assert.equal(stats.negative, 1);
const table = thresholdTable(label.nodes, 'needed');
assert.equal(table.baseline[1].recall, 1);
assert.equal(table.gap[0].threshold, 'gap<=2');

console.log('g2-dsh-rereference synthetic tests: 2 groups passed');
