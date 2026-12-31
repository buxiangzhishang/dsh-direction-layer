/**
 * Tests for the P0-2 tool-output Prune planner (lib/prune.js), per
 * EXECUTION-PLAN §12.9 contract: trigger / keep N / clear_at_least (shared
 * amortization gate) / exclude_tools, positive + negative for each.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planToolOutputPrune } from '../lib/prune.js';

function buildSession({ tools = [], users = 1, prefix = [], suffix = [] } = {}) {
  const surface = { nodes: [] };
  const bySeq = new Map();
  let seq = 1;
  const push = (type, data) => { surface.nodes.push(seq); bySeq.set(seq, { seq, type, data }); seq += 1; };
  for (let u = 0; u < users; u += 1) push('user/message', { message: { source: { kind: 'user' }, contentBlocks: [{ type: 'text', text: `instruction ${u + 1}` }] } });
  for (const p of prefix) push(p.type, p.data);
  for (const t of tools) push('tool/result', { name: t.name, content: t.content });
  for (const s of suffix) push(s.type, s.data);
  return { session: { seq, surface, eventAt: (i) => bySeq.get(i) } };
}

const big = (n, ch) => ({ name: n, content: 'x'.repeat(ch) });

test('P1 positive: oversized outputs are pruned with fingerprint + pointer replacements', () => {
  const { session } = buildSession({ users: 1, tools: [big('read', 60000), big('bash', 30000), big('small', 100)] });
  const res = planToolOutputPrune(session, { triggerChars: 10000, maxCharsPerResult: 20000, keepLastN: 1 });
  assert.equal(res.allow, true);
  assert.equal(res.plan.pruned.length, 2, 'read(60k) and bash(30k) pruned; small(100) untouched');
  for (const p of res.plan.pruned) {
    assert.match(p.replacement, /\[pruned tool output \w+: \d+ chars \| sha256:[0-9a-f]{16} /);
    assert.ok(p.releasedChars > 0);
  }
  assert.equal(res.plan.pruned[0].seq < res.plan.pruned[1].seq, true, 'oldest first');
});

test('P2 negative: rewrite-dominated batch is denied (large untouched tail after the prune point)', () => {
  // One 25k giant followed by ~200k of cheap assistant messages: the re-send
  // region is dominated by untouched tail → release < 2× rewrite → denied.
  const suffix = [];
  for (let i = 0; i < 20; i += 1) suffix.push({ type: 'assistant/message', data: { content: 'y'.repeat(10000) } });
  const { session } = buildSession({ tools: [big('read', 25000)], suffix });
  const res = planToolOutputPrune(session, { triggerChars: 10000, maxCharsPerResult: 20000, keepLastN: 0, factor: 2 });
  assert.equal(res.allow, false);
  assert.equal(res.reason, 'amortization_gate_denied');
  assert.equal(res.plan, undefined);
  assert.ok(res.diagnostics.shortfallTokens > 0);
});

test('P3 exclude_tools: excluded tool names are never pruned', () => {
  const { session } = buildSession({ tools: [big('read', 65000), big('read', 65000), big('direction_propose', 60000)] });
  const res = planToolOutputPrune(session, { triggerChars: 10000, maxCharsPerResult: 20000, keepLastN: 0, excludeTools: ['direction_propose'] });
  assert.equal(res.allow, true, 'two big reads release enough to carry the excluded 60k re-send');
  assert.equal(res.plan.pruned.length, 2);
  assert.equal(res.plan.pruned[0].name, 'read');
  assert.equal(res.protectedCounts.excluded_tool, 1, 'the oversized direction output is explicitly excluded');
});

test('P4 keepLastN: the N most recent tool results are protected even when oversized', () => {
  const { session } = buildSession({ tools: [big('read', 60000), big('read', 2000), big('read', 2000)] });
  const res = planToolOutputPrune(session, { triggerChars: 10000, maxCharsPerResult: 20000, keepLastN: 2 });
  assert.equal(res.allow, true, 'release 59k tok vs re-send (replacement+two small keepers)');
  const prunedSeqs = res.plan.pruned.map((p) => p.seq);
  assert.equal(prunedSeqs.length, 1, 'only the oldest of three is pruned');
  assert.equal(res.protectedCounts.keep_last_n, 2);
});

test('P5 trigger: small sessions are a cheap no-op', () => {
  const { session } = buildSession({ tools: [big('read', 5000)] });
  const res = planToolOutputPrune(session, { triggerChars: 10000, maxCharsPerResult: 2000, keepLastN: 0 });
  assert.equal(res.allow, false);
  assert.equal(res.reason, 'below_trigger');
  assert.equal(res.plan, undefined);
});

test('P6 rewrite cost counts post-prune re-send (replacements, not originals), via the shared gate', () => {
  const { session } = buildSession({ tools: [big('read', 80000), big('grep', 50000), big('bash', 40000)] });
  const res = planToolOutputPrune(session, { triggerChars: 10000, maxCharsPerResult: 20000, keepLastN: 0 });
  assert.equal(res.allow, true);
  const replSum = res.plan.pruned.reduce((a, p) => a + p.replacement.length, 0);
  assert.equal(res.plan.cacheRewriteTokens, Math.ceil(replSum / 4), 'only replacements are re-sent; originals are not');
  for (const p of res.plan.pruned) assert.equal(p.releasedChars, ({ read: 80000, grep: 50000, bash: 40000 })[p.name] - p.replacement.length);
  assert.ok(res.diagnostics.gate.ratio >= 2);
  assert.equal(res.plan.releasedTokens, Math.ceil(res.plan.releasedChars / 4));
});

test('P7 replacement is deterministic and carries a recoverable pointer', () => {
  const { session } = buildSession({ tools: [big('read', 60000)] });
  const a = planToolOutputPrune(session, { triggerChars: 1000, maxCharsPerResult: 20000, keepLastN: 0 });
  const b = planToolOutputPrune(session, { triggerChars: 1000, maxCharsPerResult: 20000, keepLastN: 0 });
  assert.equal(a.plan.pruned[0].replacement, b.plan.pruned[0].replacement);
  assert.match(a.plan.pruned[0].replacement, /recoverable from original tool transcript/);
  assert.ok(a.plan.pruned[0].replacement.includes('x'.repeat(400)), 'head retained');
});

test('P8 negative: outputs under maxCharsPerResult stay untouched', () => {
  const { session } = buildSession({ tools: [big('read', 100), big('read', 100)] });
  const res = planToolOutputPrune(session, { triggerChars: 0, maxCharsPerResult: 20000, keepLastN: 0 });
  assert.equal(res.allow, false);
  assert.equal(res.reason, 'no_eligible_results');
  assert.equal(res.protectedCounts.under_max_chars, 2);
});

test('P9 single oversized output with trivial tail passes the gate cleanly', () => {
  const { session } = buildSession({ tools: [big('read', 25000)] });
  const res = planToolOutputPrune(session, { triggerChars: 1000, maxCharsPerResult: 20000, keepLastN: 0, factor: 2 });
  // re-send ≈ 733 chars of replacement → rewrite ≈ 184 tok vs release ≈ 6,067 tok.
  assert.equal(res.allow, true);
  assert.equal(res.plan.pruned.length, 1);
});

// ---------------------------------------------------------------------------
// Runtime executor tests (official compaction/prune protocol, §12.2 P-C)
// ---------------------------------------------------------------------------

import { executeToolOutputPrune, pruneHandledSeqs } from '../lib/prune.js';

/** Runtime session with the official surfaceOp.replace contract. */
function makeRuntime(specs) {
  const events = [];
  const nodes = [];
  const session = {
    get seq() { return events.length; },
    surface: { nodes, replaceGeneration: 0 },
    eventAt(i) { return events[i]; },
    /** 1-based compaction/prune append index that should fail (partial test). */
    pruneFailAt: 0,
    append(type, data, opts = {}) {
      if (type === 'compaction/prune') {
        session.__pruneAppends = (session.__pruneAppends ?? 0) + 1;
        if (session.pruneFailAt === session.__pruneAppends) throw new Error('simulated session reject');
      }
      const ev = { seq: events.length, type, data, opts };
      events.push(ev);
      if (opts.surfaceOp?.op === 'replace') {
        const i = nodes.indexOf(opts.surfaceOp.startSeq);
        const j = nodes.indexOf(opts.surfaceOp.endSeq);
        if (i < 0 || j < 0) throw new Error('replace range not on surface');
        nodes.splice(i, j - i + 1, ev.seq);
        session.surface.replaceGeneration += 1;
      } else if (['system/message', 'user/message', 'assistant/message', 'tool/result'].includes(type)) {
        nodes.push(ev.seq);
      }
      return ev;
    },
  };
  for (const spec of specs) session.append(spec.type, spec.data);
  return session;
}

const realTool = (callId, ch) => ({
  type: 'tool/result',
  data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, content: [{ type: 'text', text: 'x'.repeat(ch) }] } },
});

test('E1 executor follows the official compaction/prune protocol', async () => {
  const session = makeRuntime([
    { type: 'user/message', data: { message: { source: { kind: 'user' }, contentBlocks: [{ type: 'text', text: 'go' }] } } },
    realTool('call-1', 30000),
    { type: 'assistant/message', data: { content: 'done' } },
  ]);
  const plan = planToolOutputPrune(session, { triggerChars: 1000, maxCharsPerResult: 20000, keepLastN: 0 });
  assert.equal(plan.allow, true);
  const result = await executeToolOutputPrune({ session }, plan.plan, { reason: 'E1', actor: 'system' });
  assert.equal(result.pruned.length, 1);
  assert.equal(result.failed.length, 0);
  assert.equal(result.partial, false);
  // protocol: compaction/prune immediately precedes the replacement
  const all = [];
  for (let i = 0; i < session.seq; i += 1) all.push(session.eventAt(i));
  const shadow = all.filter((e) => e.type === 'compaction/prune');
  assert.equal(shadow.length, 1);
  const replacementSeq = shadow[0].seq + 1;
  const replacement = all.find((e) => e.seq === replacementSeq);
  assert.equal(replacement.type, 'tool/result');
  assert.deepEqual(replacement.opts.sourceEventSeqs, [plan.plan.pruned[0].seq]);
  assert.deepEqual(replacement.opts.surfaceOp, { op: 'replace', startSeq: plan.plan.pruned[0].seq, endSeq: plan.plan.pruned[0].seq });
  assert.equal(replacement.data.message.toolCallId, 'call-1', 'call identity preserved');
  assert.match(replacement.data.message.content[0].text, /\[pruned tool output call-1: 30000 chars/);
  // surface: node count unchanged, node now points at the replacement event
  assert.equal(session.surface.nodes.length, 3);
  assert.equal(session.surface.nodes[1], replacementSeq);
  // shadow price event carries the estimated tokens of the shadowed node
  assert.ok(shadow[0].data.shadowedTokenCount >= Math.ceil(30000 / 4) - 1);
  assert.equal(result.charsRemoved, 30000 - plan.plan.pruned[0].replacement.length);
});

test('E2 partial failure: one rejected candidate does not block the rest (§12.2 P-C)', async () => {
  const session = makeRuntime([
    { type: 'user/message', data: { message: { source: { kind: 'user' } } } },
    realTool('call-1', 30000),
    realTool('call-2', 30000),
  ]);
  const plan = planToolOutputPrune(session, { triggerChars: 1000, maxCharsPerResult: 20000, keepLastN: 0 });
  assert.equal(plan.plan.pruned.length, 2);
  session.pruneFailAt = 2; // reject the SECOND candidate
  const result = await executeToolOutputPrune({ session }, plan.plan, {});
  assert.equal(result.pruned.length, 1, 'first candidate landed');
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].seq, plan.plan.pruned[1].seq);
  assert.equal(result.partial, true);
  assert.ok(result.charsRemoved > 0);
  // landed replacement stays durable on the surface
  const shadowCount = Array.from({ length: session.seq }, (_, i) => session.eventAt(i)).filter((e) => e.type === 'compaction/prune').length;
  assert.equal(shadowCount, 1, 'only the landed candidate has a shadow event');
});

test('E3 executor refuses to run during an active compaction', async () => {
  const session = makeRuntime([
    { type: 'user/message', data: { message: { source: { kind: 'user' } } } },
    realTool('call-1', 30000),
  ]);
  const plan = planToolOutputPrune(session, { triggerChars: 1000, maxCharsPerResult: 20000, keepLastN: 0 });
  session.append('compaction/start', { compactionId: 'x' });
  await assert.rejects(() => executeToolOutputPrune({ session }, plan.plan, {}), /compaction already in progress/);
});

test('E4 estimateMessage override prices the shadow event when available', async () => {
  const session = makeRuntime([
    { type: 'user/message', data: { message: { source: { kind: 'user' } } } },
    realTool('call-1', 30000),
  ]);
  const plan = planToolOutputPrune(session, { triggerChars: 1000, maxCharsPerResult: 20000, keepLastN: 0 });
  await executeToolOutputPrune({ session }, plan.plan, { estimateMessage: () => 4242 });
  const shadow = Array.from({ length: session.seq }, (_, i) => session.eventAt(i)).find((e) => e.type === 'compaction/prune');
  assert.equal(shadow.data.shadowedTokenCount, 4242);
});

test('E5 planner reads real DSH tool/result payloads (data.message.content)', () => {
  const session = makeRuntime([
    { type: 'user/message', data: { message: { source: { kind: 'user' } } } },
    realTool('call-real-shape', 40000),
  ]);
  const res = planToolOutputPrune(session, { triggerChars: 1000, maxCharsPerResult: 20000, keepLastN: 0 });
  assert.equal(res.allow, true, 'real-shape payload must be recognized as oversized');
  assert.equal(res.plan.pruned[0].name, 'call-real-shape', 'name falls back to callId when tool name is absent');
  assert.equal(res.plan.pruned[0].releasedChars > 20000, true);
});

test('O1 pruneHandledSeqs reports shadowed seqs for forget-overlap observability', async () => {
  const session = makeRuntime([
    { type: 'user/message', data: { message: { source: { kind: 'user' } } } },
    realTool('call-a', 30000),
    realTool('call-b', 30000),
    realTool('call-c', 30000),
  ]);
  const before = pruneHandledSeqs(session);
  assert.deepEqual(before, [], 'no prune yet, handled set is empty');
  const plan = planToolOutputPrune(session, { triggerChars: 1000, maxCharsPerResult: 20000, keepLastN: 0 });
  await executeToolOutputPrune({ session }, plan.plan, {});
  const handled = pruneHandledSeqs(session);
  // handled = original source seqs (from shadow events) ∪ replacement seqs
  assert.equal(handled.length, plan.plan.pruned.length * 2);
  for (const entry of plan.plan.pruned) {
    assert.ok(handled.includes(entry.seq), `original seq ${entry.seq} reported`);
  }
  // Overlap computation mirrors the performForget wiring: candidates (current
  // surface tool/results) ∩ handled. After replace, candidates sit at the
  // REPLACEMENT seqs, so the overlap counts replacements only.
  const forgetCandidates = Array.from(session.surface.nodes).filter((s) => session.eventAt(s)?.type === 'tool/result');
  const overlap = forgetCandidates.filter((s) => handled.includes(s));
  assert.equal(overlap.length, plan.plan.pruned.length, 'every replacement is an overlapping forget candidate');
  for (const candidate of forgetCandidates) {
    const ev = session.eventAt(candidate);
    const isReplacement = (ev.data?.message?.content ?? []).some((b) => b?.type === 'text' && String(b.text).includes('[pruned tool output'));
    assert.equal(overlap.includes(candidate), isReplacement, `candidate ${candidate} overlap matches replacement marker`);
  }
});
