/**
 * G2 cold-tier retention rules (pure, synthetic fixture only).
 *
 *   node workbuddy/test/g2-cold-rules.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COLD_RULES, coldFeatures, matchesColdRule, backtestPolicy } from '../lib/g2-cold-rules.mjs';

const node = (over) => ({
  seq: 10, key: 'c:/proj/alpha.py', keyKind: 'path', readCount: 1,
  gap: null, age: 30, needed: true, mentionsCodeOrMemory: true,
  keyChars: 'c:/proj/alpha.py'.length, ...over,
});

test('coldFeatures: classifies keyKind and code/memory mention without altering core timing fields', () => {
  const path = coldFeatures({ key: 'c:/proj/alpha.py', readCount: 3, gap: null, age: 7 }, 'Read');
  assert.equal(path.keyKind, 'path');
  assert.equal(path.mentionsCodeOrMemory, true);
  assert.equal(path.readCount, 3, 'readCount unchanged (lib/forget-timing.js is the sole definition)');
  assert.equal(path.gap, null);
  assert.equal(path.age, 7);
  const cmd = coldFeatures({ key: 'ls c:/proj/docs', readCount: 2, gap: 4, age: 9 }, 'Bash');
  assert.equal(cmd.keyKind, 'command');
  assert.equal(cmd.mentionsCodeOrMemory, false);
  const plain = coldFeatures({ key: 'echo hello', readCount: 0, gap: null, age: 1 }, 'PowerShell');
  assert.equal(plain.keyKind, 'command');
});

test('cold rules apply only to cold tier (gap == null) and respect exact boundaries', () => {
  assert.equal(Object.keys(COLD_RULES).length, 4);
  assert.equal(matchesColdRule(node({ age: 50, readCount: 2 }), 'P1'), true);
  assert.equal(matchesColdRule(node({ age: 51, readCount: 2 }), 'P1'), false);
  assert.equal(matchesColdRule(node({ age: 30, readCount: 3 }), 'P1'), false);
  assert.equal(matchesColdRule(node({ age: 200, readCount: 2 }), 'P2'), true);
  assert.equal(matchesColdRule(node({ age: 201, readCount: 2 }), 'P2'), false);
  assert.equal(matchesColdRule(node({ gap: 3, age: 10, readCount: 0 }), 'P1'), false, 'hot nodes go through the gap gate, not cold rules');

  const cmd = { ...node({ keyKind: 'command', keyChars: 150, age: 200, readCount: 9 }), mentionsCodeOrMemory: true };
  assert.equal(matchesColdRule(cmd, 'C1'), true);
  assert.equal(matchesColdRule({ ...cmd, mentionsCodeOrMemory: false }, 'C1'), false);
  assert.equal(matchesColdRule({ ...cmd, keyChars: 151 }, 'C1'), false);
  assert.equal(matchesColdRule({ ...cmd, age: 201 }, 'C1'), false);
  assert.equal(matchesColdRule({ ...cmd, readCount: 2, age: 100 }, 'C2'), true);
});

test('backtestPolicy: hot gate OR cold rules, with exact aggregate and split counts', () => {
  const rows = [
    node({ seq: 1, gap: 4, needed: true, age: 100, readCount: 5 }),            // hot + needed
    node({ seq: 2, gap: 20, needed: false, age: 100, readCount: 5 }),          // hot + not needed
    node({ seq: 3, gap: null, needed: true, age: 30, readCount: 1 }),          // cold path + P1/P2
    node({ seq: 4, gap: null, needed: false, age: 300, readCount: 20 }),       // cold path + miss
    node({ seq: 5, gap: null, needed: true, keyKind: 'command', keyChars: 100, age: 100, readCount: 9, mentionsCodeOrMemory: true }), // cold cmd + C1
    node({ seq: 6, gap: null, needed: false, keyKind: 'command', keyChars: 500, age: 300, readCount: 9, mentionsCodeOrMemory: false }), // cold cmd + miss
  ];
  const p = backtestPolicy(rows, { hotGap: 8, coldRules: ['P1', 'C1'] });
  assert.equal(p.overall.nodes, 6);
  assert.equal(p.overall.kept, 3, 'hot seq1 + cold seq3 + cold seq5; seq2 hot gap>8 excluded');
  assert.equal(p.overall.recalled, 3);
  assert.equal(p.overall.recall, 1);
  assert.equal(p.overall.precision, 1);
  assert.equal(p.overall.lift, 2);
  assert.equal(p.coldTier.kept, 2);
  assert.equal(p.coldTier.recalled, 2);
  assert.equal(p.path.kept, 2, 'hot seq1 + cold seq3');
  assert.equal(p.command.kept, 1, 'only cold seq5 matches C1; seq6 is kept out');
});
