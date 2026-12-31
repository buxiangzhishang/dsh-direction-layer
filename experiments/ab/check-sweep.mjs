/**
 * 4-task x 4-arm x 2-rep sweep analyzer (unified forget threshold 120k).
 *
 * Usage:
 *   node experiments/ab/check-sweep.mjs --prefix=h1-3arm-120k- [--out=<file>] [--json-only]
 *
 * Reads every raw run dir whose name starts with the prefix and reports:
 *   - per-run: scoping flags, threshold, status/grade, tokens, prune/forget exec
 *     counts and released tokens, overlap counts, summary compactions
 *   - per task x arm: mean released tokens (prune/forget/overlap estimate), mean
 *     total tokens, reps, ok count
 *   - expansion criteria (EXECUTION-PLAN §18):
 *       C1 PF forget trigger rate >= 50%
 *       C2 overlapReleaseTokens / PF total release < 50% (overlap not dominant)
 *       C3 between-task variance not dominant vs rep variance (not a task-design artifact)
 * Also emits PF orthogonality residual per task: (P+F) - PF on released tokens,
 * and the suppression gap (forget releases in PF vs F).
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const rawDir = join(here, 'results', 'raw');
const argv = process.argv.slice(2);
const prefixFlag = argv.find((a) => a.startsWith('--prefix='));
const outFlag = argv.find((a) => a.startsWith('--out='));
const jsonOnly = argv.includes('--json-only');
const prefix = prefixFlag ? prefixFlag.slice('--prefix='.length) : 'h1-3arm-120k-';
const thrFlag = argv.find((a) => a.startsWith('--expect-threshold='));
const EXPECT_THRESHOLD = thrFlag ? Number(thrFlag.slice('--expect-threshold='.length)) : 120000;

const ARM_FLAGS = {
  B: { prune: false, forget: false },
  P: { prune: true, forget: false },
  F: { prune: false, forget: true },
  PF: { prune: true, forget: true },
};

function readJsonl(p) {
  const out = [];
  if (!existsSync(p)) return out;
  for (const line of readFileSync(p, 'utf8').split(/\r?\n/u)) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* torn tail */ }
  }
  return out;
}

function parseFlags(patchPath) {
  const out = {};
  if (!existsSync(patchPath)) return out;
  const text = readFileSync(patchPath, 'utf8');
  for (const key of ['contextPruneEnabled', 'contextForgetEnabled']) {
    const m = new RegExp(`^ {8}${key}: (true|false)$`, 'mu').exec(text);
    out[key] = m ? m[1] === 'true' : null;
  }
  const t = /^ {8}contextForgetThresholdChars: (\d+)$/mu.exec(text);
  out.contextForgetThresholdChars = t ? Number(t[1]) : null;
  return out;
}

const runDirs = readdirSync(rawDir).filter((n) => n.startsWith(prefix)).sort().map((n) => join(rawDir, n));
const rows = [];

for (const dir of runDirs) {
  const sumPath = join(dir, 'summary.json');
  if (!existsSync(sumPath)) continue;
  let summary;
  try { summary = JSON.parse(readFileSync(sumPath, 'utf8')); } catch { continue; }
  const flags = parseFlags(join(dir, 'patch.yml'));
  const audit = readJsonl(join(dir, 'direction', 'sessions', `${summary.sessionId}.jsonl`));
  const pruneExec = audit.filter((r) => r.type === 'context/prune');
  const forgetExec = audit.filter((r) => r.type === 'context/forget');
  const forgetDecisions = audit.filter((r) => r.type === 'context/forget-decision');
  const pruneSkips = audit.filter((r) => r.type === 'context/prune-skipped');
  const events = readJsonl(join(dir, 'events.jsonl')).map((r) => r.event ?? {});
  const summaryCompactions = events.filter((e) => e.type === 'compaction/summary').length;
  const pruneShadows = events.filter((e) => e.type === 'compaction/prune').length;

  // charsAfter per pruned seq (for overlap release estimation).
  const charsAfterBySeq = new Map();
  for (const r of pruneExec) {
    for (const p of r.detail?.pruned ?? []) {
      if (Number.isFinite(p?.seq) && Number.isFinite(p?.charsAfter)) charsAfterBySeq.set(p.seq, p.charsAfter);
    }
  }

  let overlapReleasedTokens = 0;
  let overlapCount = 0;
  let candidatesCount = 0;
  let overlapFallback = 0;
  for (const r of forgetExec) {
    const d = r.detail ?? {};
    const ov = d.pruneOverlap;
    if (!ov) continue;
    overlapCount += ov.overlapCount ?? 0;
    candidatesCount += (ov.forgetCandidatesAfterPrune ?? []).length;
    const seqs = ov.overlapSeqs ?? [];
    let known = 0;
    let covered = 0;
    for (const s of seqs) {
      if (charsAfterBySeq.has(s)) { known += charsAfterBySeq.get(s); covered += 1; }
    }
    if (covered === seqs.length && seqs.length > 0) {
      overlapReleasedTokens += Math.round(known / 4);
    } else {
      const share = (ov.forgetCandidatesAfterPrune ?? []).length > 0
        ? seqs.length / ov.forgetCandidatesAfterPrune.length : 0;
      const est = Math.round((Number(d.shadowedTokens) || 0) * share);
      overlapReleasedTokens += est;
      overlapFallback += 1;
    }
  }

  const tokens = summary.observer?.totalUsage ?? {};
  const pruneReleasedTokens = pruneExec.reduce((a, r) => a + (Number(r.detail?.releasedTokens) || 0), 0);
  const pruneRewriteTokens = pruneExec.reduce((a, r) => a + (Number(r.detail?.cacheRewriteTokens) || 0), 0);
  const pruneNodes = pruneExec.reduce((a, r) => a + ((r.detail?.pruned ?? []).length), 0);
  const forgetReleasedTokens = forgetExec.reduce((a, r) => a + (Number(r.detail?.shadowedTokens) || 0), 0);
  const forgetNodes = forgetExec.reduce((a, r) => a + (Number(r.detail?.shadowedSeqs) || 0), 0);
  const decisionReasons = forgetDecisions.map((r) => r.detail?.reason).filter(Boolean);
  const belowThreshold = decisionReasons.filter((x) => x === 'below_threshold').length;

  rows.push({
    run: basename(dir),
    task: summary.task,
    arm: summary.arm,
    rep: summary.rep ?? null,
    attempt: summary.attempt ?? null,
    status: summary.status,
    grade: summary.grade ? `${summary.grade.passed}/${summary.grade.total}` : null,
    ok: summary.grade?.ok ?? null,
    durationS: summary.durationMs != null ? Number((summary.durationMs / 1000).toFixed(1)) : null,
    tokensTotal: tokens.totalTokens ?? null,
    patch: flags,
    pruneExec: pruneExec.length,
    pruneShadow: pruneShadows,
    pruneNodes,
    pruneReleasedTokens,
    pruneRewriteTokens,
    pruneSkipped: pruneSkips.length,
    forgetExec: forgetExec.length,
    forgetNodes,
    forgetReleasedTokens,
    forgetDecisions: forgetDecisions.length,
    forgetBelowThreshold: belowThreshold,
    overlapCount,
    candidatesCount,
    overlapReleasedTokens,
    overlapFallback,
    summaries: summaryCompactions,
  });
}

// --- scoping checks ----------------------------------------------------------
let scopingFail = 0;
for (const r of rows) {
  const e = ARM_FLAGS[r.arm];
  const flagOk = e && r.patch.contextPruneEnabled === e.prune && r.patch.contextForgetEnabled === e.forget;
  const thrOk = r.patch.contextForgetThresholdChars === EXPECT_THRESHOLD;
  // B/P/F must not run the disabled gadget; PF's forget is a target metric, not scoping.
  let gadgetOk = true;
  if (r.arm === 'B') gadgetOk = r.pruneExec === 0 && r.forgetExec === 0;
  if (r.arm === 'P') gadgetOk = r.forgetExec === 0;
  if (r.arm === 'F') gadgetOk = r.pruneExec === 0;
  r.scoping = { flagOk, thrOk, gadgetOk, ok: Boolean(flagOk && thrOk && gadgetOk) };
  if (!r.scoping.ok) scopingFail += 1;
}

// --- aggregation -------------------------------------------------------------
const tasks = [...new Set(rows.map((r) => r.task))].sort();
const arms = ['B', 'P', 'F', 'PF'];
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const cellOf = (task, arm, key) => rows.filter((r) => r.task === task && r.arm === arm && r[key] !== null && r[key] !== undefined);

const cells = [];
for (const task of tasks) {
  for (const arm of arms) {
    const rs = rows.filter((r) => r.task === task && r.arm === arm);
    if (!rs.length) continue;
    const okCount = rs.filter((r) => r.ok === true && r.status === 'completed').length;
    cells.push({
      task, arm, runs: rs.length, okRuns: okCount,
      tokensMean: mean(rs.map((r) => r.tokensTotal ?? 0)),
      pruneRelMean: mean(rs.map((r) => r.pruneReleasedTokens)),
      forgetRelMean: mean(rs.map((r) => r.forgetReleasedTokens)),
      overlapRelMean: mean(rs.map((r) => r.overlapReleasedTokens)),
      pruneExecMean: mean(rs.map((r) => r.pruneExec)),
      forgetExecMean: mean(rs.map((r) => r.forgetExec)),
      forgetTriggered: rs.filter((r) => r.forgetExec > 0).length,
      sums: rs.filter((r) => r.summaries > 0).length,
      totalReleaseMean: mean(rs.map((r) => r.pruneReleasedTokens + r.forgetReleasedTokens)),
    });
  }
}

// --- PF criteria -------------------------------------------------------------
const pfRuns = rows.filter((r) => r.arm === 'PF');
const pfTriggerRate = pfRuns.length ? pfRuns.filter((r) => r.forgetExec > 0).length / pfRuns.length : null;
const pfTotalRelease = pfRuns.reduce((a, r) => a + r.pruneReleasedTokens + r.forgetReleasedTokens, 0);
const pfForgetRelease = pfRuns.reduce((a, r) => a + r.forgetReleasedTokens, 0);
const pfOverlapRelease = pfRuns.reduce((a, r) => a + r.overlapReleasedTokens, 0);
const overlapRatioTotal = pfTotalRelease > 0 ? pfOverlapRelease / pfTotalRelease : null;
const overlapRatioForget = pfForgetRelease > 0 ? pfOverlapRelease / pfForgetRelease : null;
const pfSuppressed = pfRuns.filter((r) => r.forgetExec === 0).map((r) => r.run);

// Variance decomposition (directional): between-task vs between-rep variance of
// total tokens, per arm. F = MS_between / MS_within (within = rep residuals).
function varianceSplit(arm) {
  const taskMeans = tasks.map((t) => {
    const xs = rows.filter((r) => r.arm === arm && r.task === t).map((r) => r.tokensTotal).filter(Number.isFinite);
    return xs.length ? mean(xs) : null;
  }).filter(Number.isFinite);
  if (taskMeans.length < 2) return null;
  const valid = taskMeans;
  const grand = mean(valid);
  const msBetween = valid.reduce((a, x) => a + (x - grand) ** 2, 0) / (valid.length - 1);
  let ssWithin = 0; let dfWithin = 0;
  for (const t of tasks) {
    const xs = rows.filter((r) => r.arm === arm && r.task === t).map((r) => r.tokensTotal ?? 0);
    if (xs.length < 2) continue;
    const m = mean(xs);
    ssWithin += xs.reduce((a, x) => a + (x - m) ** 2, 0);
    dfWithin += xs.length - 1;
  }
  const msWithin = dfWithin > 0 ? ssWithin / dfWithin : null;
  return { msBetween, msWithin, fRatio: msWithin != null && msWithin > 0 ? msBetween / msWithin : null, cvAcrossTasks: grand > 0 ? Math.sqrt(valid.reduce((a, x) => a + (x - grand) ** 2, 0) / (valid.length - 1)) / grand : null };
}
const variance = Object.fromEntries(arms.map((a) => [a, varianceSplit(a)]));

// Per-task PF vs P+F residual on released tokens (prune/forget additivity).
const additivity = tasks.map((t) => {
  const c = (arm) => cells.find((x) => x.task === t && x.arm === arm);
  const B = c('B'); const P = c('P'); const F = c('F'); const PF = c('PF');
  if (!P || !F || !PF) return { task: t, missing: true };
  const pSum = P.totalReleaseMean + F.totalReleaseMean;
  return {
    task: t,
    P: P.totalReleaseMean, F: F.totalReleaseMean, PF: PF.totalReleaseMean,
    sumPF: pSum, residual: PF.totalReleaseMean - pSum,
    ratio: pSum > 0 ? PF.totalReleaseMean / pSum : null,
    Bbaseline: B?.totalReleaseMean ?? 0,
  };
});

const criteria = {
  C1_pfForgetTriggerRate: { value: pfTriggerRate, threshold: 0.5, pass: pfTriggerRate != null && pfTriggerRate >= 0.5, pfRuns: pfRuns.length, suppressed: pfSuppressed },
  C2_overlapNotDominant: { overlapReleaseTokens: pfOverlapRelease, pfTotalRelease, pfForgetRelease, ratioVsTotal: overlapRatioTotal, ratioVsForget: overlapRatioForget, threshold: 0.5, pass: overlapRatioTotal != null && overlapRatioTotal < 0.5 },
  C3_taskVarianceControllable: { perArm: variance, note: 'F = MS_between / MS_within on total tokens; large F means task differences dominate rep noise (task-design effect, still usable if tasks are the intended population)' },
};
const expand = criteria.C1_pfForgetTriggerRate.pass && criteria.C2_overlapNotDominant.pass;

const report = {
  generatedAt: new Date().toISOString(),
  prefix, expectedThreshold: EXPECT_THRESHOLD,
  scopingFail, rows, cells, criteria, additivity, expand,
};

if (outFlag) {
  const p = resolve(outFlag.slice('--out='.length));
  writeFileSync(p, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  if (!jsonOnly) console.log(`report: ${p}`);
}

if (!jsonOnly) {
  console.log(`\nRUNS (${rows.length}) prefix=${prefix} threshold=${EXPECT_THRESHOLD}`);
  console.log('run'.padEnd(58), 'arm'.padEnd(3), 'rep', 'status'.padEnd(10), 'grade'.padEnd(5), 'tok'.padEnd(9), 'pEx', 'fEx', 'sum', 'pRel'.padStart(8), 'fRel'.padStart(8), 'ovlTok'.padStart(7), 'scop');
  for (const r of rows) {
    console.log(
      r.run.slice(0, 56).padEnd(58), String(r.arm).padEnd(3), String(r.rep ?? '?').padStart(3),
      String(r.status ?? '?').padEnd(10), `${r.grade ?? '?'}${r.ok ? '✓' : '✗'}`.padEnd(5),
      String(r.tokensTotal ?? '?').padEnd(9),
      String(r.pruneExec).padStart(3), String(r.forgetExec).padStart(3), String(r.summaries).padStart(3),
      String(r.pruneReleasedTokens).padStart(8), String(r.forgetReleasedTokens).padStart(8), String(r.overlapReleasedTokens).padStart(7),
      r.scoping.ok ? 'OK' : `FAIL(${!r.scoping.flagOk ? 'flags ' : ''}${!r.scoping.thrOk ? 'thr ' : ''}${!r.scoping.gadgetOk ? 'gadget' : ''})`,
    );
  }
  console.log('\nCELLS (mean over reps)');
  console.log('task'.padEnd(28), 'arm'.padEnd(3), 'runs', 'ok', 'pExec', 'fExec', 'fTrigger', 'sum', 'pRel'.padStart(8), 'fRel'.padStart(8), 'ovlRel'.padStart(7), 'tokMean'.padStart(11));
  for (const c of cells) {
    console.log(
      c.task.padEnd(28), c.arm.padEnd(3), String(c.runs).padStart(4), String(c.okRuns).padStart(2),
      String(c.pruneExecMean).padStart(5), String(c.forgetExecMean).padStart(5), `${c.forgetTriggered}/${c.runs}`.padStart(8), String(c.sums).padStart(3),
      String(Math.round(c.pruneRelMean)).padStart(8), String(Math.round(c.forgetRelMean)).padStart(8), String(Math.round(c.overlapRelMean)).padStart(7), String(Math.round(c.tokensMean)).padStart(11),
    );
  }
  console.log('\nADDITIVITY (PF vs P+F released tokens, per task, mean of reps)');
  for (const a of additivity) {
    if (a.missing) { console.log(`  ${a.task}: missing arm`); continue; }
    console.log(`  ${a.task.padEnd(28)} P=${Math.round(a.P)} F=${Math.round(a.F)} PF=${Math.round(a.PF)} P+F=${Math.round(a.sumPF)} ratio=${a.ratio != null ? a.ratio.toFixed(2) : 'n/a'}`);
  }
  console.log('\nCRITERIA');
  console.log(`  C1 PF forget trigger rate: ${(pfTriggerRate * 100).toFixed(0)}% (${pfRuns.filter((r) => r.forgetExec > 0).length}/${pfRuns.length}) -> ${criteria.C1_pfForgetTriggerRate.pass ? 'PASS' : 'FAIL'}${pfSuppressed.length ? ` suppressed: ${pfSuppressed.join(', ')}` : ''}`);
  console.log(`  C2 overlap share: ${Math.round(pfOverlapRelease)} / ${Math.round(pfTotalRelease)} total (${overlapRatioTotal != null ? (overlapRatioTotal * 100).toFixed(1) : 'n/a'}%), /forget ${overlapRatioForget != null ? (overlapRatioForget * 100).toFixed(1) : 'n/a'}% -> ${criteria.C2_overlapNotDominant.pass ? 'PASS' : 'FAIL'}`);
  for (const arm of arms) {
    const v = variance[arm];
    if (v) console.log(`  C3 ${arm}: F=${v.fRatio != null ? v.fRatio.toFixed(2) : 'n/a'} cvAcrossTasks=${v.cvAcrossTasks != null ? v.cvAcrossTasks.toFixed(2) : 'n/a'}`);
  }
  console.log(`  Scoping failures: ${scopingFail}`);
  console.log(`  EXPAND TO 10 TASKS: ${expand && criteria.C1_pfForgetTriggerRate.pass && criteria.C2_overlapNotDominant.pass ? 'criteria 1+2 PASS (judge C3 manually)' : 'NO'}`);
}
