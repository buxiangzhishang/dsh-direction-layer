#!/usr/bin/env node
/**
 * G1 offline recalibration (docs/PHASE2-SHARED-AMORTIZATION-GATE.md §8):
 * replay the 88 valid H1 runs' event logs to reconstruct, for every forget
 * audit record, the Phase-2 gate inputs that were never logged at runtime:
 *
 *   releaseTokens      = ceil(max(0, shadowedChars - tombstoneChars) / 4)
 *   cacheRewriteTokens = ceil(rewriteChars / 4),  rewriteChars = sum of
 *                        nodeChars over the plan-time surface from the
 *                        tombstone start node to the surface tail.
 *
 * The replay core lives in experiments/ab/lib/forget-gate-replay.mjs so the
 * same code runs the full sweep, the golden-fixture snapshot, and the
 * regression test (test/forget-gate-calibration.test.mjs). See that module
 * for the exact nodeChars / surface-fold / calibration definitions.
 *
 * Two calibrations are reported so the reconstruction is not taken on faith:
 *   C-A  sum(nodeChars) over the audit's shadowed seqs == shadowedChars
 *   C-B  prune reSendChars (lib/prune.js sizing) reproduces the recorded
 *        cacheRewriteTokens of every context/prune audit
 *   C-C  round(cum[startIdx]/4) == audit cache.startTokenOffset
 *
 * G1 follow-up timing signals reported per forget and in aggregate
 * (overall / byArm): readCount (hottest shadowed node) and lastReferencedSeq /
 * lastReferencedGap, see lib/forget-gate-replay.mjs and
 * docs/PHASE2-SHARED-AMORTIZATION-GATE.md §8.2.
 *
 * Usage:
 *   node experiments/ab/recompute-forget-gate.mjs [--json=out.json]
 *        [--md=out.md] [--quiet]
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRunDir, analyzeRecords } from './lib/forget-gate-replay.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RESULTS = join(HERE, 'results');
const RAW = join(RESULTS, 'raw');

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)(?:=(.*))?$/);
  return m ? [m[1], m[2] ?? true] : [a, true];
}));

// ---------------------------------------------------------------------------
// run discovery + per-run analysis
// ---------------------------------------------------------------------------
function collectRunIds() {
  const ids = [];
  for (const f of readdirSync(RESULTS)) {
    if (!/^h1-3arm-(120k-t0\d\d|120k-t01\d|200k-dep)-summary\.json$/.test(f)) continue;
    const d = JSON.parse(readFileSync(join(RESULTS, f), 'utf8'));
    for (const r of d.runs ?? []) {
      if (r.status === 'completed') ids.push(r.runId);
    }
  }
  return [...new Set(ids)];
}

function analyzeRun(runId) {
  const runDir = join(RAW, runId);
  if (!existsSync(join(runDir, 'events.jsonl'))) {
    return {
      runId,
      arm: runId.match(/-(B|P|F|PF)-\d+$/)?.[1] ?? '?',
      task: runId.match(/-(T-\d{3})-/)?.[1] ?? '?',
      forget: [], prune: [],
      calibrations: { cA_ok: 0, cA_bad: 0, cB_ok: 0, cB_bad: 0, cC_ok: 0, cC_bad: 0 },
      errors: ['no events.jsonl'],
    };
  }
  try {
    const { events, audit } = loadRunDir(runDir);
    return analyzeRecords({ runId, events, audit });
  } catch (err) {
    return {
      runId,
      arm: runId.match(/-(B|P|F|PF)-\d+$/)?.[1] ?? '?',
      task: runId.match(/-(T-\d{3})-/)?.[1] ?? '?',
      forget: [], prune: [],
      calibrations: { cA_ok: 0, cA_bad: 0, cB_ok: 0, cB_bad: 0, cC_ok: 0, cC_bad: 0 },
      errors: [String(err?.message ?? err)],
    };
  }
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
const ids = collectRunIds().sort();
const runs = [];
for (const id of ids) {
  if (!existsSync(join(RAW, id))) continue;
  runs.push(analyzeRun(id));
}

const forgets = runs.flatMap((r) => r.forget.map((f) => ({ ...f, runId: r.runId, arm: r.arm, task: r.task })));
const prunes = runs.flatMap((r) => r.prune.map((p) => ({ ...p, runId: r.runId })));

function quantiles(sorted, qs) {
  const out = {};
  for (const q of qs) {
    if (!sorted.length) { out[q] = null; continue; }
    const pos = (sorted.length - 1) * q;
    const lo = Math.floor(pos); const hi = Math.ceil(pos);
    out[q] = sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }
  return out;
}

function dist(values) {
  const s = [...values].filter((v) => typeof v === 'number').sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  return {
    n: s.length,
    min: s[0] ?? null,
    p25: quantiles(s, [0.25])[0.25],
    median: quantiles(s, [0.5])[0.5],
    p75: quantiles(s, [0.75])[0.75],
    max: s[s.length - 1] ?? null,
    mean: s.length ? sum / s.length : null,
  };
}

const byArm = {};
for (const a of ['B', 'P', 'F', 'PF']) {
  const fs2 = forgets.filter((f) => f.arm === a);
  if (!fs2.length) continue;
  byArm[a] = {
    forgetEvents: fs2.length,
    runsWithForget: new Set(fs2.map((f) => f.runId)).size,
    ratioDraft: dist(fs2.map((f) => f.ratio)),
    ratioConsistent: dist(fs2.map((f) => f.consistentRatio)),
    draftPass_f2: fs2.filter((f) => f.pass.f2).length,
    draftPass_f1: fs2.filter((f) => f.pass.f1).length,
    consPass_f2: fs2.filter((f) => f.releaseTokens >= 2 * f.consistentRewriteTokens).length,
    consPass_f15: fs2.filter((f) => f.releaseTokens >= 1.5 * f.consistentRewriteTokens).length,
    consPass_f1: fs2.filter((f) => f.releaseTokens >= f.consistentRewriteTokens).length,
    releaseTokens: dist(fs2.map((f) => f.releaseTokens)),
    rewriteTokens: dist(fs2.map((f) => f.rewriteTokens)),
    consistentRewriteTokens: dist(fs2.map((f) => f.consistentRewriteTokens)),
    tailChars: dist(fs2.map((f) => f.tailChars)),
    readCount: dist(fs2.map((f) => f.readCount)),
    referencedForgets: fs2.filter((f) => f.lastReferencedSeq != null).length,
    lastReferencedGap: dist(fs2.map((f) => f.timing.lastReferencedGap)),
  };
}

const cal = {
  runs: runs.length,
  runsWithForget: runs.filter((r) => r.forget.length).length,
  forgetEvents: forgets.length,
  cA: { ok: runs.reduce((a, r) => a + r.calibrations.cA_ok, 0), bad: runs.reduce((a, r) => a + r.calibrations.cA_bad, 0) },
  cB: { pruneAudits: prunes.length, ok: runs.reduce((a, r) => a + r.calibrations.cB_ok, 0), bad: runs.reduce((a, r) => a + r.calibrations.cB_bad, 0) },
  cC: { ok: runs.reduce((a, r) => a + r.calibrations.cC_ok, 0), bad: runs.reduce((a, r) => a + r.calibrations.cC_bad, 0) },
};

const overall = {
  ratioDraft: dist(forgets.map((f) => f.ratio)),
  ratioConsistent: dist(forgets.map((f) => f.consistentRatio)),
  draftPass_f1: forgets.filter((f) => f.pass.f1).length,
  draftPass_f15: forgets.filter((f) => f.pass.f15).length,
  draftPass_f2: forgets.filter((f) => f.pass.f2).length,
  consPass_f1: forgets.filter((f) => f.releaseTokens >= f.consistentRewriteTokens).length,
  consPass_f15: forgets.filter((f) => f.releaseTokens >= 1.5 * f.consistentRewriteTokens).length,
  consPass_f2: forgets.filter((f) => f.releaseTokens >= 2 * f.consistentRewriteTokens).length,
  nonContiguous: forgets.filter((f) => !f.contiguous).length,
  releaseTokens: dist(forgets.map((f) => f.releaseTokens)),
  rewriteTokens: dist(forgets.map((f) => f.rewriteTokens)),
  consistentRewriteTokens: dist(forgets.map((f) => f.consistentRewriteTokens)),
  tombstoneChars: dist(forgets.map((f) => f.tombstoneChars)),
  tailChars: dist(forgets.map((f) => f.tailChars)),
  tailNodes: dist(forgets.map((f) => f.tailNodes)),
  // timing signals (G1 follow-up; pre-plan only, observable at decision time)
  readCount: dist(forgets.map((f) => f.readCount)),
  referencedForgets: forgets.filter((f) => f.lastReferencedSeq != null).length,
  referencedNodes: forgets.reduce((a, f) => a + f.timing.referencedNodes, 0),
  shadowedNodes: forgets.reduce((a, f) => a + f.shadowedNodes, 0),
  lastReferencedGap: dist(forgets.map((f) => f.timing.lastReferencedGap)),
};

const report = {
  generatedAt: new Date().toISOString(),
  scope: 'H1 88 valid runs (80 x 120k + 8 x 200k-dep)',
  formula: 'releaseTokens = ceil((shadowedChars - tombstoneChars)/4); cacheRewriteTokens = ceil(sum(nodeChars from start node to surface tail)/4); pass = releaseTokens >= factor * cacheRewriteTokens',
  timingFormula: 'readCount = max over shadowed nodes of #{assistant/message seq in (nodeSeq, planSeq)}; lastReferencedSeq = max seq in (nodeSeq, planSeq) of a later tool/call or visible message text matching the node resource key (normalized file path / basename / command, >= 6 chars), null if none',
  calibration: cal,
  overall,
  byArm,
  errors: runs.flatMap((r) => r.errors.map((e) => `${r.runId}: ${e}`)),
  runs: runs.map((r) => ({
    runId: r.runId, arm: r.arm, task: r.task,
    forget: r.forget,
    calibrations: r.calibrations,
  })),
};

if (args.json) writeFileSync(String(args.json), JSON.stringify(report, null, 2));

// ---- console / markdown summary ------------------------------------------
const pct = (a, b) => (b ? `${(100 * a / b).toFixed(1)}%` : '—');
const f2 = (v) => (v == null ? '—' : Number(v).toFixed(2));

const lines = [];
lines.push(`runs=${cal.runs} (with forget=${cal.runsWithForget})  forgetEvents=${cal.forgetEvents}`);
lines.push(`calibration  C-A shadowedChars exactly reproduced: ${cal.cA.ok}/${cal.cA.ok + cal.cA.bad} | C-B prune cacheRewriteTokens: ${cal.cB.ok}/${cal.cB.pruneAudits} | C-C cache.startTokenOffset: ${cal.cC.ok}/${cal.cC.ok + cal.cC.bad}`);
lines.push(`non-contiguous shadowed spans: ${overall.nonContiguous}`);
lines.push('');
lines.push(`A. draft-literal rewrite (§2: start node -> surface tail, shadowed span included)`);
lines.push(`  ratio  n=${overall.ratioDraft.n} min=${f2(overall.ratioDraft.min)} p25=${f2(overall.ratioDraft.p25)} median=${f2(overall.ratioDraft.median)} p75=${f2(overall.ratioDraft.p75)} max=${f2(overall.ratioDraft.max)} mean=${f2(overall.ratioDraft.mean)}`);
lines.push(`  gate pass @factor=1  : ${overall.draftPass_f1}/${overall.ratioDraft.n} (${pct(overall.draftPass_f1, overall.ratioDraft.n)})`);
lines.push(`  gate pass @factor=1.5: ${overall.draftPass_f15}/${overall.ratioDraft.n} (${pct(overall.draftPass_f15, overall.ratioDraft.n)})`);
lines.push(`  gate pass @factor=2  : ${overall.draftPass_f2}/${overall.ratioDraft.n} (${pct(overall.draftPass_f2, overall.ratioDraft.n)})`);
lines.push('');
lines.push(`B. prune-consistent rewrite (tombstone + retained tail, originals skipped — same as lib/prune.js reSendChars)`);
lines.push(`  ratio  n=${overall.ratioConsistent.n} min=${f2(overall.ratioConsistent.min)} p25=${f2(overall.ratioConsistent.p25)} median=${f2(overall.ratioConsistent.median)} p75=${f2(overall.ratioConsistent.p75)} max=${f2(overall.ratioConsistent.max)} mean=${f2(overall.ratioConsistent.mean)}`);
lines.push(`  gate pass @factor=1  : ${overall.consPass_f1}/${overall.ratioConsistent.n} (${pct(overall.consPass_f1, overall.ratioConsistent.n)})`);
lines.push(`  gate pass @factor=1.5: ${overall.consPass_f15}/${overall.ratioConsistent.n} (${pct(overall.consPass_f15, overall.ratioConsistent.n)})`);
lines.push(`  gate pass @factor=2  : ${overall.consPass_f2}/${overall.ratioConsistent.n} (${pct(overall.consPass_f2, overall.ratioConsistent.n)})`);
lines.push('');
lines.push(`  releaseTokens   median=${f2(overall.releaseTokens.median)} p75=${f2(overall.releaseTokens.p75)} max=${f2(overall.releaseTokens.max)}`);
lines.push(`  rewriteTokens(A) median=${f2(overall.rewriteTokens.median)}  consistent(B) median=${f2(overall.consistentRewriteTokens.median)}`);
lines.push(`  tombstoneChars median=${f2(overall.tombstoneChars.median)}  tailChars median=${f2(overall.tailChars.median)}  tailNodes median=${f2(overall.tailNodes.median)} p75=${f2(overall.tailNodes.p75)}`);
lines.push('');
for (const [arm, v] of Object.entries(byArm)) {
  lines.push(`arm ${arm}: forgetEvents=${v.forgetEvents} runs=${v.runsWithForget} | A ratio med=${f2(v.ratioDraft.median)} pass@2=${v.draftPass_f2}/${v.forgetEvents} | B ratio med=${f2(v.ratioConsistent.median)} min=${f2(v.ratioConsistent.min)} pass@2=${v.consPass_f2}/${v.forgetEvents} pass@1.5=${v.consPass_f15}/${v.forgetEvents} pass@1=${v.consPass_f1}/${v.forgetEvents}`);
}
lines.push('');
lines.push('C. timing signals (G1 follow-up; pre-plan only, observable at decision time)');
lines.push(`  readCount (hottest shadowed node)  n=${overall.readCount.n} min=${f2(overall.readCount.min)} p25=${f2(overall.readCount.p25)} median=${f2(overall.readCount.median)} p75=${f2(overall.readCount.p75)} max=${f2(overall.readCount.max)}`);
lines.push(`  referenced forgets: ${overall.referencedForgets}/${overall.ratioConsistent.n} (${pct(overall.referencedForgets, overall.ratioConsistent.n)}) | referenced nodes: ${overall.referencedNodes}/${overall.shadowedNodes} (${pct(overall.referencedNodes, overall.shadowedNodes)})`);
lines.push(`  lastReferencedGap (planSeq - lastReferencedSeq)  n=${overall.lastReferencedGap.n} min=${f2(overall.lastReferencedGap.min)} p25=${f2(overall.lastReferencedGap.p25)} median=${f2(overall.lastReferencedGap.median)} p75=${f2(overall.lastReferencedGap.p75)} max=${f2(overall.lastReferencedGap.max)}`);
for (const [arm, v] of Object.entries(byArm)) {
  lines.push(`  arm ${arm}: readCount med=${f2(v.readCount.median)} p75=${f2(v.readCount.p75)} max=${f2(v.readCount.max)} | referenced=${v.referencedForgets}/${v.forgetEvents} | gap med=${f2(v.lastReferencedGap.median)} max=${f2(v.lastReferencedGap.max)}`);
}

if (!args.quiet) {
  for (const l of lines) console.log(l);
}
if (args.md) writeFileSync(String(args.md), lines.join('\n') + '\n');
