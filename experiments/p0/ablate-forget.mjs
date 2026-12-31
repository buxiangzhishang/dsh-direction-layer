/**
 * Phase 0-2 offline ablation harness: replay real direction-layer sessions and
 * run planDirectedForget under one-factor-at-a-time relaxations.
 *
 * Zero code changes to the plugin; the planner is imported as-is. Sessions are
 * reconstructed from shipped experiment raw events.jsonl + direction audit
 * (both gitignored inputs; results contain structural fields only).
 *
 * Usage: node experiments/p0/ablate-forget.mjs
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planDirectedForget } from '../../lib/context.js';
import { newState, applyProposal, resolveConfig } from '../../lib/core.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const RAW = join(ROOT, 'experiments', 'ab', 'results', 'raw');
const OUT = join(HERE, 'results');

const RUNS = {
  v06: {
    dir: 'v06-direction-final-v06-phased-B1-01',
    realForgets: [
      { tombstoneId: 'forget-2', shadowedChars: 5569, shadowedTokens: 1393 },
      { tombstoneId: 'forget-11', shadowedChars: 3410, shadowedTokens: 853 },
    ],
  },
};

const NODE_TYPES = new Set(['system/message', 'user/message', 'assistant/message', 'tool/result']);
const SAFE_LINE_TOKENS = 734003; // desktop 1M route, thresholdRatio 0.7

function loadAudit(dir) {
  const auditDir = join(dir, 'direction', 'sessions');
  const out = [];
  if (!existsSync(auditDir)) return out;
  for (const f of readdirSync(auditDir)) {
    if (!f.endsWith('.jsonl')) continue;
    for (const line of readFileSync(join(auditDir, f), 'utf-8').split('\n')) {
      const s = line.trim();
      if (!s) continue;
      const e = JSON.parse(s);
      out.push({ type: e.type, at: e.at, data: e.data ?? {}, detail: e.detail ?? null, summary: e.summary ?? '' });
    }
  }
  return out;
}

/**
 * Reconstruct the model-visible surface exactly the way the runtime did:
 * push node-type events; on compaction/summary drop shadowedSeqs and splice in
 * the next user/message (the tombstone checkpoint) at the removed position.
 */
function reconstruct(events) {
  const bySeq = new Map();
  for (const ev of events) bySeq.set(ev.seq, ev);
  const nodes = [];
  let pending = null; // { insertAt, seenSummary }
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
  return { nodes, bySeq };
}

function makeSession(nodes, bySeq) {
  const maxSeq = Math.max(...bySeq.keys());
  return {
    seq: maxSeq + 1,
    surface: { nodes: [...nodes] },
    eventAt: (i) => bySeq.get(i),
  };
}

function nodeChars(session, seq) {
  const ev = session.eventAt(seq);
  if (!ev) return 0;
  try { return JSON.stringify(ev.data ?? {}).length; } catch { return 0; }
}

function sessionChars(session) {
  let total = 0;
  for (const seq of session.surface.nodes) total += nodeChars(session, seq);
  return total;
}

function makeState(atSeq) {
  const state = newState({ sessionId: 'p0-ablation', mode: 'code_change', goal: 'offline-ablation', at: 0 });
  applyProposal(state, {
    leading_item: 'ablation', next_verification_action: 'n/a', reason: 'start', reason_code: 'start',
    candidates: [], evidence_refs: [], open_questions: [], additional_constraints: [],
  }, { source: 'model', actor: 'model', triggerCode: 'start', reason: 'begin', at: 1, config: resolveConfig({}) });
  state.card.atSeq = atSeq;
  return state;
}

function runPlan(session, atSeq, opts) {
  const state = makeState(atSeq);
  const res = planDirectedForget(session, state, opts);
  const protectedCounts = {};
  if (res.protectedReasons) {
    for (const reasons of Object.values(res.protectedReasons)) {
      for (const r of reasons) protectedCounts[r] = (protectedCounts[r] || 0) + 1;
    }
  }
  return {
    allow: res.allow,
    reason: res.reason,
    nodes: res.plan?.shadowedSeqs?.length ?? 0,
    chars: res.plan?.shadowedChars ?? res.reclaimChars ?? res.availableChars ?? 0,
    tokens: res.plan?.shadowedTokens ?? Math.ceil((res.reclaimChars ?? 0) / 4),
    requiredChars: res.requiredChars ?? res.plan?.cache?.requiredChars ?? null,
    batchTargetTokens: res.batchTargetTokens ?? res.plan?.cache?.batchTargetTokens ?? null,
    startAligned: res.plan?.cache?.startAligned ?? null,
    protectedCounts,
    blockers: res.blockers ?? [],
  };
}

function fmt(n) { return Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : String(n); }

function dualDenominators(tokensReleased, thresholdChars) {
  const t = tokensReleased || 0;
  return {
    over_trigger_threshold: thresholdChars > 0 ? +(t / (thresholdChars / 4)).toFixed(3) : null,
    over_pressure_line: +(t / SAFE_LINE_TOKENS).toFixed(6),
  };
}

function main() {
  mkdirSync(OUT, { recursive: true });
  const report = { generated: new Date().toISOString(), safeLineTokens: SAFE_LINE_TOKENS, runs: {} };

  for (const key of Object.keys(RUNS)) {
    const { events } = (() => {
      const dir = join(RAW, RUNS[key].dir);
      const evs = [];
      for (const line of readFileSync(join(dir, 'events.jsonl'), 'utf-8').split('\n')) {
        const s = line.trim();
        if (!s) continue;
        const env = JSON.parse(s);
        const ev = env.event ?? env;
        evs.push({ seq: ev.seq, time: ev.time, type: ev.type, data: ev.data ?? {} });
      }
      return { events: evs };
    })();
    const audit = loadAudit(join(RAW, RUNS[key].dir));
    const { nodes, bySeq } = reconstruct(events);
    const fullSession = makeSession(nodes, bySeq);
    const run = { dir: RUNS[key].dir, surfaceNodes: nodes.length, sessionChars: sessionChars(fullSession), sessionTokensEst: Math.ceil(sessionChars(fullSession) / 4) };

    // Direction-update timeline: atSeq candidates = seq of direction_propose calls (assistant tool calls are not surface nodes; use audit 'at' -> nearest preceding direction_update? we use the recorded boundary from forget detail when present, else the last direction/update audit time matched to nothing — fallback: last real update boundary via audit detail).
    const forgetAudits = audit.filter((e) => e.type === 'context/forget' && e.detail);
    const updateTimes = audit.filter((e) => e.type === 'direction/update').map((e) => Date.parse(e.at));

    // --- EXP-A: replay validation at each real forget moment ---
    const replay = [];
    for (const [idx, fa] of forgetAudits.entries()) {
      const t = Date.parse(fa.at ?? '') || null;
      const past = t ? events.filter((ev) => ev.time <= t) : events;
      const { nodes: snapNodes, bySeq: snapBy } = reconstruct(past);
      const session = makeSession(snapNodes, snapBy);
      // atSeq as of that moment: the forget detail records boundary_seq = atSeq+1
      const atSeq = (fa.detail?.phase?.boundary_seq ?? 0) - 1;
      const base = runPlan(session, atSeq, { retainTailNodes: 4, thresholdChars: 1, cacheBlockTokens: 512 });
      replay.push({
        tombstoneId: fa.detail?.tombstoneId,
        realChars: fa.detail?.shadowedChars,
        realTokens: fa.detail?.shadowedTokens,
        replayChars: base.chars,
        replayTokens: base.tokens,
        match: base.chars === fa.detail?.shadowedChars,
        allow: base.allow,
        reason: base.reason,
        realBoundary: fa.detail?.phase?.boundary_seq,
      });
    }
    run.replayValidation = replay;

    // --- EXP-B: factor (c) ceiling at final snapshot (maximize => full eligible span) ---
    const lastBoundary = forgetAudits.length
      ? (forgetAudits[forgetAudits.length - 1].detail?.phase?.boundary_seq ?? 0) - 1
      : 0;
    const lastNodeSeq = nodes[nodes.length - 1];
    const ceiling = (atSeq, retainTail, stablePrefix) => runPlan(fullSession, atSeq, {
      retainTailNodes: retainTail, thresholdChars: 0, cacheBlockTokens: 0, maximize: true, stablePrefix,
    });
    run.factorC = {
      note: 'ceiling = maximized eligible span; one factor relaxed at a time from baseline. C3/C6 relax current-phase protection by pushing the boundary past all nodes (phaseStart beyond surface)',
      baseline: ceiling(lastBoundary, 4, true),
      C1_retainTail_2: ceiling(lastBoundary, 2, true),
      C2_retainTail_0: ceiling(lastBoundary, 0, true),
      C6_no_current_phase: ceiling(lastNodeSeq, 4, true),
      C7_no_phase_no_tail_no_prefix: ceiling(lastNodeSeq, 0, false),
      C4_stablePrefix_off: ceiling(lastBoundary, 4, false),
    };

    // --- EXP-C: factor (b) release-target sweep under baseline protections ---
    const sweep = {};
    for (const th of [2048, 10000, 25000, 50000, 100000, 200000]) {
      sweep[`th_${th}`] = runPlan(fullSession, lastBoundary, { retainTailNodes: 4, thresholdChars: th, cacheBlockTokens: 512 });
    }
    sweep.maximize = runPlan(fullSession, lastBoundary, { retainTailNodes: 4, thresholdChars: 0, cacheBlockTokens: 512, maximize: true });
    run.factorB = sweep;

    // --- EXP-D: factor (a) trigger placement on session growth (atSeq timeline aware) ---
    const updateEv = audit.find((e) => e.type === 'direction/update');
    const updateAt = updateEv?.at ? Date.parse(updateEv.at) : Number.POSITIVE_INFINITY;
    const initialBoundary = forgetAudits.length ? (forgetAudits[0].detail?.phase?.boundary_seq ?? 1) - 1 : 0;
    const atSeqAtTime = (t) => (Number.isFinite(t) && t >= updateAt ? lastBoundary : initialBoundary);
    const growth = [];
    const ths = [100000, 200000, 400000];
    let cum = 0;
    const marks = {};
    for (const th of ths) marks[th] = null;
    const nodeSeqs = nodes;
    for (let i = 0; i < nodeSeqs.length; i += 1) {
      cum += nodeChars(fullSession, nodeSeqs[i]);
      for (const th of ths) {
        if (marks[th] === null && cum >= th) {
          const snapNodes = nodeSeqs.slice(0, i + 1);
          const sess = makeSession(snapNodes, bySeq);
          const atSeqHere = atSeqAtTime(bySeq.get(nodeSeqs[i])?.time);
          marks[th] = {
            nodeIndex: i + 1,
            sessionChars: cum,
            atSeq: atSeqHere,
            minBlock: runPlan(sess, atSeqHere, { retainTailNodes: 4, thresholdChars: 1, cacheBlockTokens: 512 }),
            clearHalf: runPlan(sess, atSeqHere, { retainTailNodes: 4, thresholdChars: Math.floor(th / 2), cacheBlockTokens: 512 }),
            clearAll: runPlan(sess, atSeqHere, { retainTailNodes: 4, thresholdChars: 0, cacheBlockTokens: 512, maximize: true }),
          };
        }
      }
    }
    run.factorA = { thresholds: ths.map((th) => ({ thresholdChars: th, ...marks[th] ? { ...marks[th], minBlock: marks[th].minBlock.chars && { ...marks[th].minBlock, chars: marks[th].minBlock.chars, dual: dualDenominators(marks[th].minBlock.tokens, th) } } : { triggered: false } })) };

    // --- EXP-E: H1-scale synthetic stress (replicate surface to >= pressure line) ---
    const targetChars = SAFE_LINE_TOKENS * 4;
    let bigNodes = [...nodes];
    let bigChars = sessionChars(fullSession);
    const reps = Math.max(1, Math.ceil((targetChars * 1.2) / Math.max(1, bigChars)));
    for (let r = 1; r < reps; r += 1) bigNodes = bigNodes.concat(nodes);
    // rebuilt char table via a synthetic bySeq clone per repetition
    const bigBySeq = new Map(bySeq);
    let nextSeq = Math.max(...bySeq.keys()) + 1;
    const bigNodeSeqs = [];
    for (const seq of bigNodes) { bigNodeSeqs.push(seq); }
    for (let r = 1; r < reps; r += 1) {
      for (const seq of nodes) {
        const src = bySeq.get(seq);
        bigBySeq.set(nextSeq, { ...src, seq: nextSeq, data: src.data });
        bigNodeSeqs.push(nextSeq);
        nextSeq += 1;
      }
    }
    const bigSession = makeSession(bigNodeSeqs, bigBySeq);
    const bigChars2 = sessionChars(bigSession);
    const bigAt = Math.floor(bigNodeSeqs.length * 0.6); // phase boundary at 60%: completed phases before it
    const bigAtSeq = bigNodeSeqs[Math.min(bigAt, bigNodeSeqs.length - 1)];
    run.factorH1 = {
      note: `synthetic H1-scale session (~${fmt(bigChars2)} chars) with phase boundary at 60%`,
      sessionChars: bigChars2,
      sessionTokensEst: Math.ceil(bigChars2 / 4),
      baseline_ceiling: runPlan(bigSession, bigAtSeq, { retainTailNodes: 4, thresholdChars: 0, cacheBlockTokens: 0, maximize: true }),
      baseline_minBlock: runPlan(bigSession, bigAtSeq, { retainTailNodes: 4, thresholdChars: 1, cacheBlockTokens: 512 }),
      baseline_clearToLine: runPlan(bigSession, bigAtSeq, { retainTailNodes: 4, thresholdChars: Math.max(0, bigChars2 - SAFE_LINE_TOKENS * 4), cacheBlockTokens: 512 }),
      C6_no_current_phase_ceiling: runPlan(bigSession, bigNodeSeqs[bigNodeSeqs.length - 1], { retainTailNodes: 4, thresholdChars: 0, cacheBlockTokens: 0, maximize: true }),
      C7_no_phase_no_tail_ceiling: runPlan(bigSession, bigNodeSeqs[bigNodeSeqs.length - 1], { retainTailNodes: 0, thresholdChars: 0, cacheBlockTokens: 0, maximize: true, stablePrefix: false }),
    };

    report.runs[key] = run;
  }

  writeFileSync(join(OUT, 'p0-ablation.json'), JSON.stringify(report, null, 1));
  console.log(JSON.stringify(report, null, 1));
}

try { main(); } catch (err) { console.error(err); process.exit(1); }
