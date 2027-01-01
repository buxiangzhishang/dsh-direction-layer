/**
 * Synthetic-fixture tests for the offline tombstone shadow evaluator.
 * No real transcript content, no model calls.
 */
import assert from 'node:assert/strict';
import { tombstoneBatch, aggregateTombstone, staleNodeSeqs, recallEventMap, TOMBSTONE_REF_CAP, DEFAULT_REHYDRATION_THRESHOLD } from '../lib/g2-tombstone.mjs';
import { labelCompactionG2, describeCall } from '../lib/g2-rereference.mjs';

const call = (seq, name, args, callId = null) => ({
  seq, type: 'tool/call', data: { name, callId, arguments: JSON.stringify(args) },
});
const result = (seq, callId, chars = 100, status = 'completed') => ({
  seq, type: 'tool/result', data: { toolCallId: callId, chars, status },
});
const echo = (seq, text) => ({ seq, type: 'user/message', data: { content: [{ type: 'text', text }] } });

// Constants must match the single source of truth in lib/memory.js.
assert.equal(TOMBSTONE_REF_CAP, 20);
assert.equal(DEFAULT_REHYDRATION_THRESHOLD, 2);

const events = [
  echo(0, 'task'),
  call(1, 'Read', { file_path: 'c:/work/proj/audit.py' }, 'c1'),
  result(2, 'c1', 300),
  call(3, 'Edit', { file_path: 'c:/work/proj/audit.py', old_string: 'x', new_string: 'y' }, 'c2'),
  result(4, 'c2', 50),
  call(5, 'Bash', { command: 'node check.py', cwd: 'c:/work/proj' }, 'c3'),
  result(6, 'c3', 700),
  { seq: 7, type: 'compaction/summary', data: { chars: 200 } },
  call(8, 'Read', { file_path: 'c:/work/proj/audit.py' }, 'c4'),
  result(9, 'c4', 300),
  call(10, 'Grep', { pattern: 'audit.py', path: 'c:/work/proj' }, 'c5'),
  result(11, 'c5', 100),
  call(12, 'Bash', { command: 'node check.py', cwd: 'c:/work/proj' }, 'c6'),
  result(13, 'c6', 700),
];
const compaction = { planSeq: 7, windowStart: -1, shadowedSeqs: [2, 4, 6], summaryChars: 200 };
const g2 = labelCompactionG2({ events, compaction, horizonEnd: Infinity });

// 1. Staleness: only the node BEFORE the pre-plan Edit is stale.
const stale = staleNodeSeqs({ events, nodes: g2.nodes, planSeq: 7 });
assert.deepEqual([...stale], [2], 'seq2 read predates the Edit; seq4 and seq6 postdate it');
const bySeq = new Map(g2.nodes.map((n) => [n.seq, n]));
assert.equal(bySeq.get(2).gap, 4, 'seq2 was referenced by pre-plan Edit at seq3');
assert.equal(bySeq.get(4).gap, null, 'seq4 is cold: no later pre-plan reference');
assert.equal(bySeq.get(6).gap, null, 'seq6 command key is cold');

// 2. Recall event counting and escalation threshold.
const recallByKey = recallEventMap({ horizonCalls: events.filter((e) => e.seq > 7 && e.type === 'tool/call').map(describeCall), nodes: g2.nodes });
assert.equal(recallByKey.get(bySeq.get(2).key).size, 2, 'Read + Grep match audit.py');

const batch = tombstoneBatch({
  events,
  compaction,
  g2,
  horizonEnd: Infinity,
  origToolByResultSeq: new Map([[2, 'Read'], [4, 'Edit'], [6, 'Bash']]),
  resultCharsBySeq: new Map([[2, 300], [4, 50], [6, 700]]),
  sessionKey: 'fixture',
});
assert.equal(batch.keyedNodes, 3);
assert.equal(batch.neededNodes, 3);
assert.equal(batch.staleNeededNodes, 1);
assert.equal(batch.freshNeededNodes, 2);
assert.equal(batch.coldFreshNeededNodes, 2);
assert.equal(batch.distinctRecallEvents, 3, 'Read, Grep and Bash each counted once');
assert.equal(batch.esc2, true);
assert.equal(batch.esc5, false);
assert.equal(batch.distinctKeys, 2);
assert.equal(batch.neededWithinRefCap, true);
assert.equal(batch.shadowedChars, 1050);
assert.equal(batch.freshChars, 750);

// 3. Aggregation across batches.
const agg = aggregateTombstone([batch]);
assert.equal(agg.batches, 1);
assert.equal(agg.staleNeeded, 1);
assert.equal(agg.freshNeeded, 2);
assert.equal(agg.coldFreshNeeded, 2);
assert.equal(agg.staleNeededShare, 0.333);
assert.equal(agg.batchEscalation.esc2.batches, 1);
assert.equal(agg.batchEscalation.esc5.batches, 0);
assert.equal(agg.distinctKeysQuantiles.p50, 2);
assert.equal(agg.batchesAllKeysWithinRefCap, 1);
assert.equal(agg.freshByKeyKind.command, 1);
assert.equal(agg.freshByKeyKind.path, 1);

console.log('g2-tombstone synthetic tests: 4 groups passed');
