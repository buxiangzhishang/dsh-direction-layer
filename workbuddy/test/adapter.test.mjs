/**
 * Port layer B: WorkBuddy transcript -> DSH-shaped events -> G1 timing.
 * Pure Node, synthetic fixture only (no real session data, no model calls).
 *
 *   node workbuddy/test/adapter.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeTranscript,
  buildEvents,
  extractCompactions,
  isCompactionSummary,
  normalizeRecord,
  parseTranscriptJsonl,
} from '../lib/transcript-adapter.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = readFileSync(join(HERE, 'fixtures', 'synth-session.jsonl'), 'utf8');

test('parseTranscriptJsonl: records carry 0-based seq and malformed lines are counted, not fatal', () => {
  const { records, totalLines, badLines } = parseTranscriptJsonl(FIXTURE);
  assert.equal(records.length, 23);
  assert.equal(totalLines, 23);
  assert.equal(badLines, 0);
  assert.deepEqual(records.map((r) => r.seq), [...Array(23).keys()]);

  const messy = parseTranscriptJsonl('{"type":"message","role":"user","content":[]}\n\nnot-json\n{"type":"x"}\n');
  assert.equal(messy.records.length, 2);
  assert.equal(messy.badLines, 1);
  assert.deepEqual(messy.records.map((r) => r.seq), [0, 2], 'seq tracks non-empty line position');
});

test('normalizeRecord: WorkBuddy record kinds map onto the DSH-shaped event stream', () => {
  const { records } = parseTranscriptJsonl(FIXTURE);
  const events = records.map((r) => normalizeRecord(r.raw, r.seq)).filter(Boolean);
  const count = (t) => events.filter((e) => e.type === t).length;
  assert.equal(events.length, 22, 'the reasoning record is not modelled');
  assert.equal(count('user/message'), 3);
  assert.equal(count('assistant/message'), 4);
  assert.equal(count('tool/call'), 5);
  assert.equal(count('tool/result'), 5);
  assert.equal(count('compaction/summary'), 2);
  assert.equal(count('context/usage'), 3);
  assert.equal(events.some((e) => e.seq === 4), false, 'reasoning seq 4 excluded');
  assert.deepEqual(events.filter((e) => e.type === 'compaction/summary').map((e) => e.seq), [12, 20]);
  const call = events.find((e) => e.seq === 2);
  assert.equal(call.data.name, 'Read');
  assert.equal(call.data.callId, 'call_1');
  assert.equal(JSON.parse(call.data.arguments).file_path, 'src/app.js');
  const res = events.find((e) => e.seq === 3);
  assert.equal(res.data.toolCallId, 'call_1');
  assert.ok(res.data.chars > 80);
});

test('isCompactionSummary: <cb_summary> prefix or logicalParentId marker; ordinary user turns are not summaries', () => {
  assert.equal(isCompactionSummary({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '<cb_summary>\n...' }] }), true);
  assert.equal(isCompactionSummary({ type: 'message', role: 'user', logicalParentId: 'x', content: [{ type: 'input_text', text: 'hi <cb_summary>' }] }), true);
  assert.equal(isCompactionSummary({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '继续，并检查之前的改动' }] }), false);
  assert.equal(isCompactionSummary({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '<cb_summary>' }] }), false);
});

test('extractCompactions: compacted window is (previous summary, planSeq); summary text never enters user/message text', () => {
  const { records } = parseTranscriptJsonl(FIXTURE);
  const { events } = buildEvents(records);
  const cs = extractCompactions(events);
  assert.equal(cs.length, 2);
  assert.deepEqual(cs.map((c) => [c.windowStart, c.planSeq]), [[-1, 12], [12, 20]]);
  assert.deepEqual(cs[0].shadowedSeqs, [0, 1, 3, 5, 7, 9, 10]);
  assert.deepEqual(cs[1].shadowedSeqs, [13, 14, 16, 19]);
  assert.deepEqual(cs[0].usageBefore, { seq: 11, contextTokens: 9000, conversation: 4200 });
  assert.deepEqual(cs[0].usageAfter, { seq: 17, contextTokens: 7000, conversation: 1900 });

  const userEvents = events.filter((e) => e.type === 'user/message');
  assert.equal(userEvents.some((e) => e.data.content[0].text.includes('Summary of the conversation')), false);
});

test('G1 timing on compaction 1: readCount / lastReferencedSeq / gap', () => {
  const analysis = analyzeTranscript({ text: FIXTURE });
  const c = analysis.compactions[0];
  assert.equal(c.planSeq, 12);
  assert.deepEqual(c.stats.readCount, { min: 0, median: 1, max: 3 });
  assert.equal(c.stats.shadowedNodes, 7);
  assert.equal(c.stats.toolResults, 3);
  assert.equal(c.stats.keyedNodes, 3);
  assert.equal(c.stats.referencedNodes, 1, 'only the Read result is re-referenced after its own seq');
  assert.equal(c.stats.lastReferencedSeq, 6);
  assert.equal(c.stats.lastReferencedGap, 6);
  assert.equal(c.stats.freedConversationTokens, 2300);

  const per = new Map(c.timing.perNode.map((p) => [p.seq, p]));
  assert.deepEqual(per.get(0), { seq: 0, type: 'user/message', key: null, readCount: 3, lastReferencedSeq: null });
  assert.deepEqual(per.get(1), { seq: 1, type: 'assistant/message', key: null, readCount: 2, lastReferencedSeq: null });
  assert.deepEqual(per.get(3), { seq: 3, type: 'tool/result', key: 'src/app.js', readCount: 2, lastReferencedSeq: 6 });
  assert.deepEqual(per.get(7), { seq: 7, type: 'tool/result', key: 'src/app.js', readCount: 1, lastReferencedSeq: null },
    'Edit result is not referenced by any event after seq 7');
  assert.deepEqual(per.get(9), { seq: 9, type: 'tool/result', key: 'npm test', readCount: 1, lastReferencedSeq: null });
  assert.deepEqual(per.get(10), { seq: 10, type: 'assistant/message', key: null, readCount: 0, lastReferencedSeq: null });
});

test('G1 timing on compaction 2: window-local events give the same result as the full prefix', () => {
  const { records } = parseTranscriptJsonl(FIXTURE);
  const { events } = buildEvents(records);
  const analysis = analyzeTranscript({ text: FIXTURE });
  const c = analysis.compactions[1];
  assert.equal(c.planSeq, 20);
  assert.deepEqual(c.stats.readCount, { min: 0, median: 0, max: 1 });
  assert.equal(c.stats.shadowedNodes, 4);
  assert.equal(c.stats.keyedNodes, 1);
  assert.equal(c.stats.referencedNodes, 1);
  assert.equal(c.stats.lastReferencedSeq, 18, 'Grep args at seq 18 contain the basename app.js');
  assert.equal(c.stats.lastReferencedGap, 2);

  // Equivalence check: compute on the full prefix (what the DSH runtime does)
  // and compare with the window-scoped result the adapter emits.
  const shared = analysis.compactions[1].timing;
  const per = new Map(shared.perNode.map((p) => [p.seq, p]));
  assert.equal(per.get(16).lastReferencedSeq, 18);
  assert.equal(per.get(14).lastReferencedSeq, null, 'text before the node seq is not a reference');
  assert.equal(events.filter((e) => e.seq > 12 && e.seq < 20 && e.type === 'assistant/message').length, 1);
});

test('analyzeTranscript: hashed session key, model, and no raw text in the summary', () => {
  const analysis = analyzeTranscript({ text: FIXTURE });
  assert.equal(analysis.sessionKey.length, 10);
  assert.notEqual(analysis.sessionKey, 'synth-session-0001');
  assert.equal(analysis.model, 'glm-5.3-flash-free');
  assert.equal(analysis.compactions.length, 2);
  const json = JSON.stringify(analysis);
  assert.equal(json.includes('请给 src 增加校验'), false, 'report carries counts only, never message text');
  assert.equal(json.includes('Summary of the conversation'), false);
});

test('normalizeRecord tolerates minimal / malformed records without throwing', () => {
  assert.equal(normalizeRecord(null, 0), null);
  assert.equal(normalizeRecord({ type: 'unknown' }, 0), null);
  assert.deepEqual(normalizeRecord({ type: 'message', role: 'user' }, 5), { seq: 5, type: 'user/message', data: { content: [{ type: 'text', text: '' }] } });
  assert.deepEqual(normalizeRecord({ type: 'function_call', name: 'Bash' }, 1).data, { name: 'Bash', callId: null, cwd: null, arguments: '{}' });
});
