/**
 * P0 supplement: measure segment structure of the forget ceiling under
 * planDirectedForget, to answer the three multi-transaction preconditions:
 *   1. segments come from REAL user turns (source.kind='user'), not checkpoints;
 *   2. per-segment ceiling vs multi-transaction total ceiling;
 *   3. what the planner actually picks (single best span) vs the theoretical total.
 *
 * Zero plugin changes; planner imported as-is. Results are structural only.
 * Usage: node experiments/p0/segment-check.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planDirectedForget } from '../../lib/context.js';
import { newState, applyProposal, resolveConfig } from '../../lib/core.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'results');
const SAFE_LINE_TOKENS = 734003;

function makeState(atSeq) {
  const state = newState({ sessionId: 'p0-segment', mode: 'code_change', goal: 'segment-check', at: 0 });
  applyProposal(state, {
    leading_item: 'segment', next_verification_action: 'n/a', reason: 'start', reason_code: 'start',
    candidates: [], evidence_refs: [], open_questions: [], additional_constraints: [],
  }, { source: 'model', actor: 'model', triggerCode: 'start', reason: 'begin', at: 1, config: resolveConfig({}) });
  state.card.atSeq = atSeq;
  return state;
}

// Synthetic H1-scale session: K real user turns, each followed by M big tool outputs.
function buildSession({ users = 6, bigPerSegment = 24, bigChars = 20000, tailSmall = 2 }) {
  const surface = { nodes: [] };
  const bySeq = new Map();
  let seq = 1;
  const userSeqs = [];
  const push = (type, data) => {
    surface.nodes.push(seq);
    bySeq.set(seq, { seq, type, data });
    seq += 1;
  };
  for (let k = 0; k < users; k += 1) {
    push('user/message', { message: { contentBlocks: [{ type: 'text', text: `real user instruction #${k + 1}: proceed with phase ${k + 1}` }], source: { kind: 'user' } } });
    userSeqs.push(seq - 1);
    for (let m = 0; m < bigPerSegment; m += 1) {
      push('tool/result', { name: 'read_or_cmd', content: `x${'A'.repeat(bigChars)}`, seq: k, ordinal: m });
    }
    for (let s = 0; s < tailSmall; s += 1) {
      push('assistant/message', { content: `phase ${k + 1} step ${s}` });
    }
  }
  return { session: { seq, surface }, bySeq, userSeqs };
}

function charsOf(session, seq) {
  const ev = session.eventAt(seq);
  if (!ev) return 0;
  try { return JSON.stringify(ev.data ?? {}).length; } catch { return 0; }
}

function charsTotal(session) {
  let t = 0;
  for (const s of session.surface.nodes) t += charsOf(session, s);
  return t;
}

function analyze({ label, users, bigPerSegment, bigChars, atSeqMode }) {
  const { session: raw, bySeq, userSeqs } = buildSession({ users, bigPerSegment, bigChars });
  const session = wrap(raw, bySeq);
  const nodes = session.surface.nodes;
  const lastNode = nodes[nodes.length - 1];
  const atSeq = atSeqMode === 'lastUser' ? userSeqs[userSeqs.length - 1]
    : atSeqMode === 'mid' ? userSeqs[Math.floor(userSeqs.length / 2)]
      : lastNode;

  const state = makeState(atSeq);
  const res = planDirectedForget(session, state, { retainTailNodes: 4, thresholdChars: 0, cacheBlockTokens: 0, maximize: true, stablePrefix: true });
  const protectedSeqs = new Set(Object.keys(res.protectedReasons ?? {}).map(Number));

  // maximal contiguous runs of eligible nodes
  const runs = [];
  let cur = null;
  for (const s of nodes) {
    if (protectedSeqs.has(s)) { cur = null; continue; }
    if (!cur) { cur = { start: s, nodes: 0, chars: 0 }; runs.push(cur); }
    cur.nodes += 1;
    cur.chars += charsOf(session, s);
  }
  const runsTok = runs.map((r) => ({ nodes: r.nodes, tokens: Math.ceil(r.chars / 4) }));
  const total = runsTok.reduce((a, r) => a + r.tokens, 0);
  const best = Math.max(0, ...runsTok.map((r) => r.tokens));
  const picked = res.plan ? { nodes: res.plan.shadowedSeqs?.length ?? 0, tokens: res.plan.shadowedTokens ?? 0 } : { nodes: 0, tokens: Math.ceil((res.reclaimChars ?? 0) / 4) };
  const reasonTally = {};
  for (const reasons of Object.values(res.protectedReasons ?? {})) {
    for (const r of reasons) reasonTally[r] = (reasonTally[r] || 0) + 1;
  }
  return {
    label, users, atSeqMode,
    segments_in_history: users,
    eligible_runs: runsTok.length,
    ceiling_per_segment_tokens: best,
    total_ceiling_tokens: total,
    planner_single_pick: picked,
    total_over_pressure_line: +(total / SAFE_LINE_TOKENS).toFixed(3),
    best_over_pressure_line: +(best / SAFE_LINE_TOKENS).toFixed(3),
    reasonTally,
    session_tokens_est: Math.ceil(charsTotal(session) / 4),
  };
}

function wrap(sessionObj, bySeq) {
  return { ...sessionObj, eventAt: (i) => bySeq.get(i) };
}

function main() {
  mkdirSync(OUT, { recursive: true });
  const scenarios = [
    analyze({ label: 'K6_real_users_atSeq=lastNode(最保守)', users: 6, bigPerSegment: 24, bigChars: 20000, atSeqMode: 'lastNode' }),
    analyze({ label: 'K6_real_users_atSeq=lastUser(阶段前拖规则生效)', users: 6, bigPerSegment: 24, bigChars: 20000, atSeqMode: 'lastUser' }),
    analyze({ label: 'K6_atSeq=mid(一个中段检查点)', users: 6, bigPerSegment: 24, bigChars: 20000, atSeqMode: 'mid' }),
    analyze({ label: 'T001式: 单真实用户+大输出(2次检查点只能移动atSeq)', users: 1, bigPerSegment: 48, bigChars: 20000, atSeqMode: 'mid' }),
    analyze({ label: 'T001式: 单真实用户_atSeq=lastNode', users: 1, bigPerSegment: 48, bigChars: 20000, atSeqMode: 'lastNode' }),
  ];
  const out = { generated: new Date().toISOString(), safe_line_tokens: SAFE_LINE_TOKENS, note: 'tokens = chars/4 估算；多事务总账 = sum(eligible_runs)；planner 当前任 Version=单 span', scenarios };
  writeFileSync(join(OUT, 'segment-check.json'), JSON.stringify(out, null, 1));
  for (const s of scenarios) {
    console.log(`\n== ${s.label}`);
    console.log(`   real_users=${s.segments_in_history}  eligible_runs=${s.eligible_runs}  per_segment=${s.ceiling_per_segment_tokens.toLocaleString()} tok  TOTAL=${s.total_ceiling_tokens.toLocaleString()} tok (${(s.total_over_pressure_line * 100).toFixed(0)}% of pressure line)`);
    console.log(`   planner_single_pick=${s.planner_single_pick.tokens.toLocaleString()} tok (${s.planner_single_pick.nodes} nodes)  reasons=${JSON.stringify(s.reasonTally)}`);
  }
}

main();
