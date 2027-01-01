/**
 * Runtime timing-signal tests for lib/forget-timing.js (G1 follow-up,
 * docs/PHASE2-SHARED-AMORTIZATION-GATE.md §8.2).
 *
 * Verifies:
 *   1. resource-key extraction / aliases (path, basename, command, apply_patch,
 *      short-key exclusion, Windows path normalization);
 *   2. computeForgetTiming on a hand-built event stream: readCount window is
 *      (nodeSeq, planSeq), references only count later tool/call args and
 *      visible text (reasoning excluded), tool/result inherits the call key
 *      through toolCallId, events at/after planSeq are ignored;
 *   3. runtime session adapter forgetTimingForSession (eventAt random access,
 *      pre-plan truncation, missing eventAt -> null);
 *   4. runtime == offline replay on the committed 3-run golden fixtures: the
 *      runtime entry point reproduces golden.json timing byte-for-byte
 *      (perNode + aggregates).
 *
 * Pure Node, reads only committed golden fixtures. Run:
 *   node test/forget-timing.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeText,
  resourceKeyOfCall,
  resourceKeysOfCall,
  commandPathsOf,
  keyAliases,
  RESOURCE_KEY_DELIM,
  computeForgetTiming,
  forgetTimingForSession,
} from '../lib/forget-timing.js';
import { parseEventsJsonl } from '../experiments/ab/lib/forget-gate-replay.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = join(HERE, '..', 'experiments', 'ab', 'fixtures', 'forget-gate-golden');
const golden = JSON.parse(readFileSync(join(FIXTURE_DIR, 'golden.json'), 'utf8'));

const ev = (seq, type, data) => ({ seq, type, data });

test('resource keys: path precedence, windows normalization, command, apply_patch, short-key exclusion', () => {
  assert.equal(normalizeText('SRC\\Feature.JS'), 'src/feature.js');
  assert.equal(normalizeText('A\\\\B\\c.js'), 'a/b/c.js');
  assert.equal(resourceKeyOfCall(JSON.stringify({ file_path: 'SRC\\Feature.js', command: 'echo hi' })), 'src/feature.js');
  assert.equal(resourceKeyOfCall({ path: 'src\\a.js' }), 'src/a.js');
  assert.equal(resourceKeyOfCall({ target_file: 'docs/B.md' }), 'docs/b.md');
  assert.equal(resourceKeyOfCall({ file: 'src/c.js' }), 'src/c.js');
  assert.equal(resourceKeyOfCall({ command: 'Node --Test' }), 'node --test');
  assert.equal(
    resourceKeyOfCall({ input: '*** Begin Patch\n*** Update File: src/app.js\n@@\n*** End Patch' }),
    'src/app.js',
  );
  assert.equal(resourceKeyOfCall({ action: 'promote', kind: 'fact' }), null);
  assert.equal(resourceKeyOfCall('not json'), null);

  assert.deepEqual(keyAliases('src/feature.js'), ['src/feature.js', 'feature.js']);
  assert.deepEqual(keyAliases('node --test'), ['node --test']);
  assert.deepEqual(keyAliases('short'), []);
  assert.deepEqual(keyAliases('a/b.c'), []);
  assert.deepEqual(keyAliases(null), []);
});

test('shell resource key binds command + operated file paths, excluding binaries/URLs/pseudo paths', () => {
  const cmd = 'cd "C:/work/proj" && "C:/bin/python.exe" tools/audit.py --cfg config.yaml 2>/dev/null && cat https://example.com/a.md';
  const keys = resourceKeysOfCall({ command: cmd }, { cwd: 'C:\\work\\proj' });
  assert.equal(keys[0], normalizeText(cmd));
  assert.deepEqual(keys.slice(1), [
    'tools/audit.py', 'c:/work/proj/tools/audit.py',
    'config.yaml', 'c:/work/proj/config.yaml',
  ]);
  assert.equal(commandPathsOf('node -e "read(\'rules.json\')"').includes('rules.json'), true);
  assert.equal(commandPathsOf('cat /dev/null && echo ok').length, 0);

  const composite = resourceKeyOfCall({ command: cmd }, { cwd: 'C:\\work\\proj' });
  assert.equal(composite, keys.join(RESOURCE_KEY_DELIM));
  const aliases = keyAliases(composite);
  assert.ok(aliases.includes('c:/work/proj/tools/audit.py'));
  assert.ok(aliases.includes('audit.py'));
  assert.ok(aliases.includes('config.yaml'));
  assert.equal(aliases.includes('python.exe'), false, 'interpreter binaries are not operated files');
  assert.equal(aliases.includes('null'), false);
  // Long commands must not emit junk basename aliases from the last slash.
  assert.deepEqual(keyAliases('ls "c:/work/proj" 2>/dev/null | head'), ['ls "c:/work/proj" 2>/dev/null | head']);
  // /tmp/<file>, .sql/.clean/.miora and $VAR-prefixed path suffixes are real files.
  assert.ok(commandPathsOf('curl ... -o /tmp/t2.json').includes('/tmp/t2.json'));
  assert.ok(commandPathsOf('grep -n x db/schema.sql').includes('db/schema.sql'));
  assert.ok(commandPathsOf('grep -n x "$SK/scripts/quant_guard.py"').includes('scripts/quant_guard.py'));
  // Path keys must keep their basename aliases regardless of extension whitelist.
  for (const p of [
    'c:/proj/db/schema.sql',
    'c:/proj/.gitignore',
    'c:/proj/scripts/pre-commit',
    'c:/proj/engine',
    'c:/proj/信息量心电图_第01章.miora',
  ]) {
    assert.ok(keyAliases(p).includes(p.slice(p.lastIndexOf('/') + 1)), `basename alias for ${p}`);
  }
  const cmdKey = resourceKeyOfCall({ command: 'cd "c:/proj" && sed -n 1,80p db/schema.sql' }, { cwd: 'c:/proj' });
  assert.equal(keyAliases(cmdKey).includes('null | head'), false);
  assert.ok(keyAliases(cmdKey).includes('schema.sql'));
});

test('computeForgetTiming: a later Read on a shell-bound path counts as a pre-plan reference', () => {
  const evs = [
    ev(0, 'tool/call', { callId: 'c1', name: 'shell', arguments: JSON.stringify({ command: 'cat docs/rules.json' }) }),
    ev(1, 'tool/result', { message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: '{}' }] } }),
    ev(2, 'tool/call', { callId: 'c2', name: 'read', arguments: JSON.stringify({ file_path: 'docs/rules.json' }) }),
    ev(3, 'tool/result', { message: { role: 'tool', toolCallId: 'c2', content: [{ type: 'text', text: '{}' }] } }),
  ];
  const t = computeForgetTiming(evs, [1], { planSeq: 4 });
  assert.equal(t.perNode[0].key.includes('docs/rules.json'), true);
  assert.equal(t.perNode[0].lastReferencedSeq, 2);
  assert.equal(t.lastReferencedGap, 2);
});

const syntheticEvents = [
  ev(0, 'turn/start', { turn: 1 }),
  ev(1, 'system/message', { content: [{ type: 'text', text: 'sys' }] }),
  ev(2, 'user/message', { role: 'user', content: [{ type: 'text', text: 'old task' }] }),
  ev(3, 'assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: 'a1' }] } }),
  ev(4, 'tool/call', { callId: 'c1', name: 'read', arguments: JSON.stringify({ file_path: 'SRC\\Feature.js' }) }),
  ev(5, 'tool/result', { message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'file body' }] } }),
  ev(6, 'assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: 'looking at feature.js' }] } }),
  ev(7, 'tool/call', { callId: 'c2', name: 'shell', arguments: JSON.stringify({ command: 'node --test' }) }),
  ev(8, 'tool/result', { message: { role: 'tool', toolCallId: 'c2', content: [{ type: 'text', text: 'ok' }] } }),
  ev(9, 'assistant/message', {
    message: {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'feature.js mentioned only in internal reasoning' },
        { type: 'text', text: 'running tests' },
      ],
    },
  }),
  ev(10, 'tool/call', { callId: 'c3', name: 'shell', arguments: JSON.stringify({ command: 'node --test' }) }),
  ev(11, 'user/message', { role: 'user', content: [{ type: 'text', text: 'rerun node --test please' }] }),
  ev(12, 'assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } }),
  ev(13, 'tool/call', { callId: 'c4', name: 'read', arguments: JSON.stringify({ file_path: 'src/feature.js' }) }),
  ev(14, 'assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: 'feature.js again after plan' }] } }),
  ev(15, 'tool/call', { callId: 'c5', name: 'shell', arguments: JSON.stringify({ command: 'node --test' }) }),
];

test('computeForgetTiming: readCount and lastReferencedSeq use the strict pre-plan window', () => {
  const timing = computeForgetTiming(syntheticEvents, [3, 5, 8], { planSeq: 14 });
  assert.deepEqual(
    timing.perNode.map(({ seq, type, key, readCount, lastReferencedSeq }) => ({ seq, type, key, readCount, lastReferencedSeq })),
    [
      { seq: 3, type: 'assistant/message', key: null, readCount: 3, lastReferencedSeq: null },
      { seq: 5, type: 'tool/result', key: 'src/feature.js', readCount: 3, lastReferencedSeq: 13 },
      { seq: 8, type: 'tool/result', key: 'node --test', readCount: 2, lastReferencedSeq: 11 },
    ],
  );
  assert.deepEqual(timing.readCount, { min: 2, median: 3, max: 3 });
  assert.equal(timing.referencedNodes, 2);
  assert.equal(timing.lastReferencedSeq, 13);
  assert.equal(timing.lastReferencedGap, 1);
  assert.equal(timing.planSeq, 14);

  // Events at/after planSeq are excluded even when they mention the key.
  assert.equal(timing.lastReferencedSeq, 13, 'seq 15 call after the plan must not be counted');

  // Plan before any later step: nobody has read or referenced the nodes yet.
  const early = computeForgetTiming(syntheticEvents, [3, 5], { planSeq: 4 });
  assert.deepEqual(early.readCount, { min: 0, median: 0, max: 0 });
  assert.equal(early.referencedNodes, 0);
  assert.equal(early.lastReferencedSeq, null);
  assert.equal(early.lastReferencedGap, null);
  assert.deepEqual(early.perNode.map((p) => [p.readCount, p.lastReferencedSeq]), [[0, null], [0, null]]);

  // Passing events after planSeq or unsorted input must not change the result.
  const shuffled = [...syntheticEvents].reverse();
  assert.deepEqual(computeForgetTiming(shuffled, [3, 5, 8], { planSeq: 14 }), timing);
  assert.equal(computeForgetTiming(syntheticEvents, [3], { planSeq: null }), null);
});

test('forgetTimingForSession: reads pre-plan events through eventAt and degrades safely', () => {
  // Live session has grown past the plan point (forget transaction appended).
  const session = { seq: syntheticEvents.length, eventAt: (i) => syntheticEvents[i] };
  const runtime = forgetTimingForSession(session, [3, 5, 8], { planSeq: 14 });
  assert.deepEqual(runtime, computeForgetTiming(syntheticEvents, [3, 5, 8], { planSeq: 14 }));

  // Sessions without the event log return null instead of throwing.
  assert.equal(forgetTimingForSession({ seq: 3, surface: { nodes: [] } }, [1], { planSeq: 2 }), null);
  assert.equal(forgetTimingForSession(null, [1], { planSeq: 2 }), null);

  // Events missing an explicit seq fall back to their index.
  const loose = syntheticEvents.slice(0, 9).map(({ type, data }, i) => ({ type, data, index: i }));
  const t = forgetTimingForSession({ seq: 9, eventAt: (i) => loose[i] }, [5, 8], { planSeq: 9 });
  assert.deepEqual(t.perNode.map((p) => p.seq), [5, 8]);
  assert.deepEqual(
    t.perNode.map((p) => [p.seq, p.type, p.key, p.readCount, p.lastReferencedSeq]),
    [
      [5, 'tool/result', 'src/feature.js', 1, 6],
      [8, 'tool/result', 'node --test', 0, null],
    ],
    'index-derived seqs still resolve the call keys and the visible message at seq 6',
  );
});

test('runtime == offline replay: golden fixtures timing matches byte-for-byte', () => {
  for (const g of golden.runs) {
    const events = parseEventsJsonl(
      gunzipSync(readFileSync(join(FIXTURE_DIR, `${g.runId}.events.jsonl.gz`))).toString('utf8'),
    );
    assert.ok(events.every((e, i) => e.seq === i), `${g.runId}: fixture seqs are contiguous from 0`);
    const session = { seq: events.length, eventAt: (i) => events[i] };
    for (const f of g.forget) {
      const shadowedSeqs = f.timing.perNode.map((p) => p.seq);
      const timing = forgetTimingForSession(session, shadowedSeqs, { planSeq: f.timing.planSeq });
      assert.deepEqual(timing, f.timing, `${g.runId} forget audit ${f.auditSeq}: runtime timing equals replay`);
      assert.equal(f.readCount, timing.readCount.max);
      assert.equal(f.lastReferencedSeq, timing.lastReferencedSeq);
    }
  }
});
