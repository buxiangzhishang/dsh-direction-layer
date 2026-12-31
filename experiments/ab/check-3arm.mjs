/**
 * Three-arm scoping & orthogonality analyzer (EXECUTION-PLAN §12.6 / P1-6).
 *
 * Usage:
 *   node experiments/ab/check-3arm.mjs <runDir> [<runDir> ...]
 *
 * For each run dir (or all raw runs matching --mode=<prefix>), reads:
 *   - summary.json (grade, duration, tokens, observer usage)
 *   - patch.yml (contextPruneEnabled / contextForgetEnabled arm scoping)
 *   - direction audit jsonl (context/prune, context/forget events + detail)
 *   - events.jsonl (compaction/prune shadow events, compaction/summary)
 *
 * Checks per-arm expectations:
 *   P  : prune executes >0, forget == 0
 *   F  : forget executes >0, prune == 0
 *   PF : both execute > 0
 *   B  : both == 0
 * Prints a compact table + PF vs P+F overlap accounting, writes
 * <firstRunDir>/3arm-check.json or results/<mode>-3arm.json when --out given.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const rawDir = join(here, 'results', 'raw');

const args = process.argv.slice(2);
const modeFlag = args.find((a) => a.startsWith('--mode='));
const outFlag = args.find((a) => a.startsWith('--out='));
const dirs = args.filter((a) => !a.startsWith('--'));

let runDirs = [];
if (dirs.length) runDirs = dirs.map((d) => resolve(d));
else if (modeFlag) {
  const prefix = modeFlag.slice('--mode='.length);
  runDirs = readdirSync(rawDir).filter((n) => n.startsWith(prefix)).sort().map((n) => join(rawDir, n));
} else {
  console.error('usage: node check-3arm.mjs <runDir>... | --mode=<prefix> [--out=<file>]');
  process.exit(2);
}

function parseFlags(patchPath) {
  const out = {};
  if (!existsSync(patchPath)) return out;
  const text = readFileSync(patchPath, 'utf8');
  for (const key of ['contextPruneEnabled', 'contextForgetEnabled']) {
    const m = new RegExp(`^ {8}${key}: (true|false)$`, 'mu').exec(text);
    out[key] = m ? m[1] === 'true' : null;
  }
  return out;
}

function readAudit(runDir, sessionId) {
  const p = join(runDir, 'direction', 'sessions', `${sessionId}.jsonl`);
  const recs = [];
  if (!existsSync(p)) return recs;
  for (const line of readFileSync(p, 'utf8').split(/\r?\n/u)) {
    if (!line.trim()) continue;
    try { recs.push(JSON.parse(line)); } catch { /* torn */ }
  }
  return recs;
}

const rows = [];
for (const dir of runDirs) {
  const sumPath = join(dir, 'summary.json');
  if (!existsSync(sumPath)) { console.error(`skip (no summary): ${dir}`); continue; }
  const summary = JSON.parse(readFileSync(sumPath, 'utf8'));
  const flags = parseFlags(join(dir, 'patch.yml'));
  const audit = readAudit(dir, summary.sessionId);
  const pruneExec = audit.filter((r) => r.type === 'context/prune');
  const forgetExec = audit.filter((r) => r.type === 'context/forget');
  const pruneSkip = audit.filter((r) => r.type === 'context/prune-skipped');
  const overlap = forgetExec.map((r) => (r.detail ?? {}).pruneOverlap ?? null).filter(Boolean);
  const overlapTotal = overlap.reduce((a, o) => a + (o.overlapCount ?? 0), 0);
  const handledSeqs = overlap.length ? overlap[overlap.length - 1].handledSeqs ?? [] : [];
  const tokens = summary.observer?.totalUsage ?? {};
  const pruneReleasedTokens = pruneExec.reduce((a, r) => a + (Number(r.detail?.releasedTokens) || 0), 0);
  const forgetReleasedTokens = forgetExec.reduce((a, r) => a + (Number(r.detail?.shadowedTokens) || 0), 0);

  let events = [];
  if (existsSync(join(dir, 'events.jsonl'))) {
    for (const line of readFileSync(join(dir, 'events.jsonl'), 'utf8').split(/\r?\n/u)) {
      if (!line.trim()) continue;
      try { events.push(JSON.parse(line).event ?? {}); } catch { /* torn */ }
    }
  }
  const shadowPrune = events.filter((e) => e.type === 'compaction/prune').length;
  const summaries = events.filter((e) => e.type === 'compaction/summary').length;

  rows.push({
    dir: basename(dir),
    arm: summary.arm,
    task: summary.task,
    status: summary.status,
    grade: summary.grade ? `${summary.grade.passed}/${summary.grade.total}` : null,
    ok: summary.grade?.ok ?? null,
    durationS: summary.durationMs != null ? Number((summary.durationMs / 1000).toFixed(1)) : null,
    patch: flags,
    tokens: {
      total: tokens.totalTokens ?? null,
      input: tokens.inputTokens ?? null,
      cacheRead: tokens.cacheReadTokens ?? null,
      output: tokens.outputTokens ?? null,
    },
    pruneExec: pruneExec.length,
    pruneShadow: shadowPrune,
    forgetExec: forgetExec.length,
    summaries,
    pruneSkipped: pruneSkip.length,
    pruneReleasedTokens,
    forgetReleasedTokens,
    forgetOverlap: overlap.length ? { overlapCount: overlapTotal, handledSeqs } : null,
  });
}

// --- arm scoping expectations ------------------------------------------------
const expect = {
  P: { prune: '>0', forget: '==0' },
  F: { prune: '==0', forget: '>0' },
  PF: { prune: '>0', forget: '>0' },
  B: { prune: '==0', forget: '==0' },
};
let fail = 0;
const checks = [];
for (const r of rows) {
  const e = expect[r.arm];
  if (!e) continue;
  const okPrune = e.prune === '>0' ? r.pruneExec > 0 : r.pruneExec === 0;
  const okForget = e.forget === '>0' ? r.forgetExec > 0 : r.forgetExec === 0;
  const okFlags = r.patch.contextPruneEnabled === (e.prune === '>0')
    && r.patch.contextForgetEnabled === (e.forget === '>0');
  const ok = okPrune && okForget && okFlags && r.ok === true;
  if (!ok) fail += 1;
  checks.push({ run: r.dir, arm: r.arm, okPrune, okForget, okFlags, ok, gradeOk: r.ok });
}

console.log('run'.padEnd(52), 'arm'.padEnd(3), 'grade', 'dur', 'tokens(total)'.padEnd(14), 'prune', 'forget', 'sum', 'pRel', 'fRel', 'ovl');
for (const r of rows) {
  console.log(
    r.dir.slice(0, 50).padEnd(52),
    String(r.arm).padEnd(3),
    `${r.grade ?? '?'}${r.ok ? '✓' : '✗'}`.padEnd(5),
    String(r.durationS ?? '?').padStart(5),
    String(r.tokens.total ?? '?').padEnd(14),
    String(r.pruneExec).padStart(5),
    String(r.forgetExec).padStart(6),
    String(r.summaries).padStart(3),
    String(r.pruneReleasedTokens).padStart(6),
    String(r.forgetReleasedTokens).padStart(6),
    String(r.forgetOverlap?.overlapCount ?? 0).padStart(3),
  );
}
console.log('\nScoping checks:');
for (const c of checks) {
  console.log(`  ${c.ok ? 'PASS' : 'FAIL'} ${c.run} [arm=${c.arm}] pruneOk=${c.okPrune} forgetOk=${c.okForget} flagsOk=${c.okFlags} gradeOk=${c.gradeOk}`);
}
if (rows.some((r) => r.arm === 'P' || r.arm === 'F' || r.arm === 'PF')) {
  console.log('\nNote: PF vs P+F release orthogonality requires per-task PF/P/F runs of the same task; use the table values.');
}

const outPath = outFlag ? resolve(outFlag.slice('--out='.length)) : null;
if (outPath) {
  writeFileSync(outPath, `${JSON.stringify({ generatedAt: new Date().toISOString(), rows, checks }, null, 2)}\n`, 'utf8');
  console.log(`\nReport: ${outPath}`);
}
if (fail > 0) process.exitCode = 1;
