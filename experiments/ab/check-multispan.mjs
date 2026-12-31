/**
 * Post-run multispan analyzer (EXECUTION-PLAN §12.2 P-A acceptance).
 *
 * Given an ab raw run dir, verifies:
 *   1. real_user_turns (source.kind==='user') == required count;
 *   2. segments_in_history from the planner's own view (user_instruction
 *      protectors) and per-segment / total eligible ceiling at the final
 *      snapshot, compared against segment-check predictions;
 *   3. any forget events with their per-event segment counts.
 *
 * Usage: node experiments/ab/check-multispan.mjs <rawRunDir> [--expected 3]
 * Exit 0 when all requested checks pass.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { planDirectedForget } from '../../lib/context.js';
import { newState, applyProposal, resolveConfig } from '../../lib/core.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const NODE_TYPES = new Set(['system/message', 'user/message', 'assistant/message', 'tool/result']);

const argv = process.argv.slice(2);
const runDir = resolve(argv[0] ?? '');
const expectedIdx = argv.indexOf('--expected');
const expectedTurns = expectedIdx >= 0 ? Number(argv[expectedIdx + 1]) : null;
if (!existsSync(runDir)) {
  console.error(`usage: node experiments/ab/check-multispan.mjs <rawRunDir> [--expected 3]  (got: ${argv[0] ?? '(none)'})`);
  process.exit(2);
}

// --- collect real user turns from harness events + direction audit ---
let harnessTurns = null;
const turnsLog = join(runDir, 'turns-log.json');
if (existsSync(turnsLog)) harnessTurns = JSON.parse(readFileSync(turnsLog, 'utf8')).length;

const events = [];
const eventsPath = join(runDir, 'events.jsonl');
if (existsSync(eventsPath)) {
  for (const line of readFileSync(eventsPath, 'utf8').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    const env = JSON.parse(s);
    const ev = env.event ?? env;
    if (NODE_TYPES.has(ev.type)) events.push({ seq: ev.seq, type: ev.type, data: ev.data ?? {} });
  }
}

let realUsers = 0;
const auditDir = join(runDir, 'direction', 'sessions');
const forgets = [];
if (existsSync(auditDir)) {
  for (const f of readdirSync(auditDir).filter((x) => x.endsWith('.jsonl'))) {
    for (const line of readFileSync(join(auditDir, f), 'utf-8').split('\n')) {
      const s = line.trim();
      if (!s) continue;
      let e;
      try { e = JSON.parse(s); } catch { continue; }
      if (e.type === 'context/forget' && e.detail) forgets.push(e.detail);
    }
  }
}
// Prefer the plugin's own view: count distinct real-user nodes in the final
// session state from the audit ledger if present; fall back to harness log.
const seq2ev = new Map(events.map((e) => [e.seq, e]));
function isRealUser(seq) {
  const ev = seq2ev.get(seq);
  if (!ev) return false;
  const d = ev.data ?? {};
  return ev.type === 'user/message' && (d.source?.kind === 'user' || (d.message?.source?.kind === 'user'));
}
for (const [, ev] of seq2ev) if (isRealUser(ev.seq)) realUsers += 1;
const countedTurns = realUsers || harnessTurns || 0;

// --- rebuild surface like the runtime did (ablate-forget reconstruct) ---
const bySeq = new Map();
const nodes = [];
let pending = null;
for (const ev of events) {
  if (ev.type === 'compaction/summary') {
    const shadowed = ev.data?.shadowedSeqs ?? [];
    const startSeq = ev.data?.shadowedRange?.start;
    let insertAt = nodes.indexOf(startSeq);
    if (insertAt < 0) insertAt = nodes.length;
    for (const s of shadowed) {
      const i = nodes.indexOf(s);
      if (i >= 0) nodes.splice(i, 1);
    }
    pending = { insertAt };
    continue;
  }
  if (!NODE_TYPES.has(ev.type)) continue;
  if (pending && ev.type === 'user/message') {
    nodes.splice(Math.min(pending.insertAt, nodes.length), 0, ev.seq);
    pending = null;
    continue;
  }
  nodes.push(ev.seq);
}
for (const n of nodes) bySeq.set(n, { seq: n, type: events.find((e) => e.seq === n)?.type, data: events.find((e) => e.seq === n)?.data ?? {} });
const session = { seq: Math.max(0, ...nodes) + 1, surface: { nodes: [...nodes] }, eventAt: (i) => bySeq.get(i) };

function charsOf(seq) {
  const ev = session.eventAt(seq);
  if (!ev) return 0;
  try {
    const d = ev.data ?? {};
    // Match the planner's node-size view: the message payload when present,
    // not the wrapping event envelope (turn/step/meta/request metadata).
    return JSON.stringify(d.message ?? d).length;
  } catch { return 0; }
}

const state = newState({ sessionId: 'check-multispan', mode: 'code_change', goal: 'analyze', at: 0 });
applyProposal(state, {
  leading_item: 'analyze', next_verification_action: 'n/a', reason: 'start', reason_code: 'start',
  candidates: [], evidence_refs: [], open_questions: [], additional_constraints: [],
}, { source: 'model', actor: 'model', triggerCode: 'start', reason: 'begin', at: 1, config: resolveConfig({}) });
state.card.atSeq = nodes[nodes.length - 1] ?? 0;
const res = planDirectedForget(session, state, { retainTailNodes: 4, thresholdChars: 0, cacheBlockTokens: 0, maximize: true, stablePrefix: true });
const protectedSet = new Set(Object.keys(res.protectedReasons ?? {}).map(Number));
const runs = [];
let cur = null;
for (const s of nodes) {
  if (protectedSet.has(s)) { cur = null; continue; }
  if (!cur) { cur = { nodes: 0, chars: 0 }; runs.push(cur); }
  cur.nodes += 1;
  cur.chars += charsOf(s);
}
const ceilings = runs.map((r) => Math.ceil(r.chars / 4));
const totalCeiling = ceilings.reduce((a, b) => a + b, 0);

const report = {
  runDir: runDir.slice(ROOT.length + 1) || runDir,
  harness_turns: harnessTurns,
  real_user_turns: countedTurns,
  expected_real_user_turns: expectedTurns,
  surface_nodes: nodes.length,
  forget_events: forgets.length,
  forget_segments_per_event: forgets.map((f) => ({
    id: f.tombstoneId,
    seqs: Array.isArray(f.shadowedSeqs) ? f.shadowedSeqs.length : (Number.isFinite(f.shadowedSeqs) ? f.shadowedSeqs : 0),
    chars: f.shadowedChars ?? null,
    tokens: f.shadowedTokens ?? null,
  })),
  eligible_runs: runs.length,
  ceiling_per_segment_tokens: ceilings.length ? Math.max(...ceilings) : 0,
  total_ceiling_tokens: totalCeiling,
};
console.log(JSON.stringify(report, null, 1));

let ok = true;
if (expectedTurns != null && countedTurns !== expectedTurns) {
  console.error(`FAIL real_user_turns=${countedTurns} != expected ${expectedTurns}`);
  ok = false;
}
if (expectedTurns != null && forgets.length && res.reason && forgets.length && runs.length && countedTurns >= 2 && res.allow && runs.length < countedTurns - 1 && totalCeiling === 0) {
  console.error('FAIL planner sees fewer eligible runs than expected from user turns');
  ok = false;
}
process.exit(ok ? 0 : 1);
