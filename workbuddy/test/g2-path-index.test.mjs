/**
 * Synthetic-fixture tests for the cold-layer current-path pointer index.
 * No real transcript content, no model calls, no executor changes.
 */
import assert from 'node:assert/strict';
import {
  currentPathPointers,
  pointersByResultSeq,
  buildColdPointerIndex,
  aggregateColdPointerIndex,
  TOMBSTONE_REF_CAP,
  TOMBSTONE_REF_MAX_CHARS,
} from '../lib/g2-path-index.mjs';
import { tombstoneBatch } from '../lib/g2-tombstone.mjs';
import { labelCompactionG2 } from '../lib/g2-rereference.mjs';

const call = (seq, name, args, callId, cwd = null) => ({
  seq, type: 'tool/call', data: { name, callId, cwd, arguments: JSON.stringify(args) },
});
const result = (seq, callId, chars = 100) => ({
  seq, type: 'tool/result', data: { toolCallId: callId, chars, status: 'completed' },
});
const echo = (seq, text) => ({ seq, type: 'user/message', data: { content: [{ type: 'text', text }] } });

// 1. Constants remain the single source of truth in lib/memory.js.
assert.equal(TOMBSTONE_REF_CAP, 20);
assert.equal(TOMBSTONE_REF_MAX_CHARS, 400);

// 2. Pointer extraction: canonical path only, never cached output or command text.
assert.deepEqual(
  currentPathPointers(JSON.stringify({ file_path: 'c:/work/proj/audit.py' })),
  ['c:/work/proj/audit.py'],
);
assert.deepEqual(
  currentPathPointers(JSON.stringify({ file_path: '../proj/audit.py' }), { cwd: 'c:/work/sandbox' }),
  ['../proj/audit.py', 'c:/work/proj/audit.py'],
);
assert.deepEqual(
  currentPathPointers(JSON.stringify({ command: 'node check.py', cwd: 'c:/work/proj' }), { cwd: 'c:/work/proj' }),
  ['check.py', 'c:/work/proj/check.py'],
);
assert.deepEqual(
  currentPathPointers(JSON.stringify({ command: 'cd "c:/work/proj" && git status --short' })),
  [],
  'directory/working-tree command has no file pointer',
);

// 3. Index construction and hit measurement on a synthetic compaction.
const events = [
  echo(0, 'task'),
  call(1, 'Read', { file_path: 'c:/work/proj/audit.py' }, 'c1'),
  result(2, 'c1', 300),
  call(3, 'Edit', { file_path: 'c:/work/proj/audit.py', old_string: 'x', new_string: 'y' }, 'c2'),
  result(4, 'c2', 50),
  call(5, 'Bash', { command: 'node check.py' }, 'c3', 'c:/work/proj'),
  result(6, 'c3', 700),
  call(7, 'Bash', { command: 'cd "c:/work/proj" && git status --short' }, 'c4'),
  result(8, 'c4', 100),
  { seq: 9, type: 'compaction/summary', data: { chars: 200 } },
  call(10, 'Read', { file_path: 'c:/work/proj/audit.py' }, 'c5'),
  result(11, 'c5', 300),
  call(12, 'Bash', { command: 'node check.py' }, 'c6', 'c:/work/proj'),
  result(13, 'c6', 700),
  call(14, 'Bash', { command: 'cd "c:/work/proj" && git status --short' }, 'c7'),
  result(15, 'c7', 100),
];
const compaction = { planSeq: 9, windowStart: -1, shadowedSeqs: [2, 4, 6, 8], summaryChars: 200 };
const g2 = labelCompactionG2({ events, compaction, horizonEnd: Infinity });
const bySeq = new Map(g2.nodes.map((n) => [n.seq, n]));
assert.equal(bySeq.get(2).gap, 6, 'seq2 is stale (pre-plan Edit at seq3) hence excluded from cold fresh');
assert.equal(bySeq.get(4).gap, null);
assert.equal(bySeq.get(6).gap, null);
assert.equal(bySeq.get(8).gap, null);

const ptrByResultSeq = pointersByResultSeq(events);
assert.deepEqual(ptrByResultSeq.get(4).pointers, ['c:/work/proj/audit.py']);
assert.deepEqual(ptrByResultSeq.get(6).pointers, ['check.py', 'c:/work/proj/check.py']);
assert.deepEqual(ptrByResultSeq.get(8).pointers, []);

const batch = tombstoneBatch({
  events,
  compaction,
  g2,
  horizonEnd: Infinity,
  origToolByResultSeq: new Map([[2, 'Read'], [4, 'Edit'], [6, 'Bash'], [8, 'Bash']]),
  resultCharsBySeq: new Map([[2, 300], [4, 50], [6, 700], [8, 100]]),
  sessionKey: 'fixture',
});
assert.equal(batch.coldFreshNeededNodes, 3);

const idx = buildColdPointerIndex({
  events,
  compaction,
  g2,
  horizonEnd: Infinity,
  batch,
  origToolByResultSeq: new Map([[2, 'Read'], [4, 'Edit'], [6, 'Bash'], [8, 'Bash']]),
  resultCharsBySeq: new Map([[2, 300], [4, 50], [6, 700], [8, 100]]),
  ptrByResultSeq,
  sessionKey: 'fixture',
});
assert.equal(idx.coldFreshNodes, 3);
assert.equal(idx.nodesWithPointer, 2);
assert.equal(idx.nodesWithoutPointer, 1);
assert.equal(idx.distinctPointers, 3);
assert.equal(idx.pointerChars, 50);
assert.equal(idx.coldFreshChars, 850);
assert.equal(idx.charsSavedRatio, 0.941);
assert.equal(idx.withinRefCap, true);
assert.equal(idx.withinMaxChars, true);
assert.equal(idx.demandCalls, 3);
assert.equal(idx.pointerMatchedCalls, 2);
assert.equal(idx.pointerRecalledNodes, 2);
assert.equal(idx.pointerRecallOfColdFresh, 0.667);
assert.equal(idx.pointerRecallOfCovered, 1);

// 4. Aggregation across batches.
const agg = aggregateColdPointerIndex([idx]);
assert.equal(agg.batches, 1);
assert.equal(agg.coldFreshNodes, 3);
assert.equal(agg.pointerCoverage, 0.667);
assert.equal(agg.coveredByKeyKind.path, 1);
assert.equal(agg.coveredByKeyKind.command, 1);
assert.equal(agg.batchesWithinRefCap, 1);
assert.equal(agg.batchesWithinMaxChars, 1);
assert.equal(agg.pointerCallMatchRate, 0.667);
assert.equal(agg.pointerRecallOfColdFresh, 0.667);
assert.equal(agg.pointerRecallOfCovered, 1);

console.log('g2-path-index synthetic tests: 4 groups passed');
