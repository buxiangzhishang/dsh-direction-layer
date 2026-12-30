/**
 * Aggregate and analyze paired experiment runs.
 * Usage: node experiments/ab/analyze.mjs [--mode-prefix=formal] [--out=formal-analysis]
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rawDir = join(scriptDir, 'results', 'raw');
const args = {};
for (const arg of process.argv.slice(2)) {
  if (!arg.startsWith('--')) continue;
  const eq = arg.indexOf('=');
  if (eq < 0) args[arg.slice(2)] = true;
  else args[arg.slice(2, eq)] = arg.slice(eq + 1);
}
const modePrefix = String(args['mode-prefix'] || 'formal');
const outBase = String(args.out || 'formal-analysis');
const bootstrapN = 10000;

function loadRuns() {
  if (!existsSync(rawDir)) return [];
  const runs = [];
  for (const name of readdirSync(rawDir).sort()) {
    const file = join(rawDir, name, 'summary.json');
    if (!existsSync(file)) continue;
    try {
      const run = JSON.parse(readFileSync(file, 'utf8'));
      if (typeof run.mode === 'string' && run.mode.startsWith(modePrefix)) runs.push(run);
    } catch { /* ignore torn summary */ }
  }
  return runs;
}
const runs = loadRuns();

const isSuccess = (r) => r?.grade?.ok === true;
const totalTokens = (r) => r?.observer?.totalUsage?.totalTokens ?? null;
const inputTokens = (r) => r?.observer?.totalUsage?.inputTokens ?? null;
const outputTokens = (r) => r?.observer?.totalUsage?.outputTokens ?? null;
const cacheRead = (r) => r?.observer?.totalUsage?.cacheReadTokens ?? null;
const steps = (r) => r?.observer?.stepCount ?? null;
const tools = (r) => r?.observer?.toolCalls ?? null;
const extCalls = (r) => (r?.directionUsage?.providers?.auto?.calls ?? 0) + (r?.directionUsage?.providers?.manual?.calls ?? 0);
const extTokens = (r) => (r?.directionUsage?.providers?.auto?.usage?.totalTokens ?? 0) + (r?.directionUsage?.providers?.manual?.usage?.totalTokens ?? 0);

function mean(list) {
  const a = list.filter((x) => typeof x === 'number' && Number.isFinite(x));
  return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
}
function median(list) {
  const a = list.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
function rnd(value, digits = 3) {
  return typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
}
function fmt(value, digits = 1) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return Number(value).toFixed(digits);
}
function fmtInt(value) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value).toLocaleString('en-US') : '—';
}

function mcnemarExact(b, c) {
  const n = b + c;
  if (n === 0) return 1;
  const k = Math.min(b, c);
  let logC = 0; // log C(n,0)=0
  let sum = 0;
  for (let i = 0; i <= k; i += 1) {
    if (i > 0) logC += Math.log(n - i + 1) - Math.log(i);
    sum += Math.exp(logC - n * Math.LN2);
  }
  return Math.min(1, 2 * sum);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a += 0x6D2B79F5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pairedStats(pairs, valueControl, valueTreatment) {
  const diffs = [];
  const ratios = [];
  for (const p of pairs) {
    const c = valueControl(p.controlRun);
    const t = valueTreatment(p.treatmentRun);
    if (typeof c !== 'number' || typeof t !== 'number' || !Number.isFinite(c) || !Number.isFinite(t)) continue;
    diffs.push(t - c);
    ratios.push(c !== 0 ? t / c : null);
  }
  const validRatios = ratios.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  const observedDiff = mean(diffs);
  let permP = null;
  if (diffs.length > 0 && diffs.length <= 20) {
    const n = diffs.length;
    const total = 2 ** n;
    let extreme = 0;
    for (let mask = 0; mask < total; mask += 1) {
      let sum = 0;
      for (let i = 0; i < n; i += 1) sum += ((mask >> i) & 1 ? 1 : -1) * diffs[i];
      if (Math.abs(sum / n) >= Math.abs(observedDiff) - 1e-9) extreme += 1;
    }
    permP = extreme / total;
  }
  const rand = mulberry32(20261229);
  const bootDiffs = [];
  const bootRatios = [];
  if (diffs.length > 0) {
    for (let b = 0; b < bootstrapN; b += 1) {
      let s = 0;
      const rs = [];
      for (let i = 0; i < diffs.length; i += 1) {
        const idx = Math.floor(rand() * diffs.length);
        s += diffs[idx];
        if (typeof ratios[idx] === 'number' && Number.isFinite(ratios[idx])) rs.push(ratios[idx]);
      }
      bootDiffs.push(s / diffs.length);
      if (rs.length) bootRatios.push(median(rs));
    }
  }
  const ci = (arr) => {
    if (!arr.length) return [null, null];
    const sorted = arr.slice().sort((a, b) => a - b);
    return [sorted[Math.floor(sorted.length * 0.025)], sorted[Math.floor(sorted.length * 0.975)]];
  };
  return {
    n: diffs.length,
    meanDiff: rnd(observedDiff, 2),
    medianDiff: rnd(median(diffs), 2),
    meanDiffCI: ci(bootDiffs).map((x) => rnd(x, 2)),
    medianRatio: rnd(median(validRatios), 4),
    medianRatioCI: ci(bootRatios).map((x) => rnd(x, 4)),
    medianRatioOfMeans: (() => {
      const mc = mean(pairs.map((p) => valueControl(p.controlRun)).filter((x) => typeof x === 'number'));
      const mt = mean(pairs.map((p) => valueTreatment(p.treatmentRun)).filter((x) => typeof x === 'number'));
      return mc > 0 && mt !== null ? rnd(mt / mc, 4) : null;
    })(),
    permutationP: typeof permP === 'number' ? rnd(permP, 6) : null,
    trials: bootstrapN,
  };
}

// Index runs by task/arm/rep.
const byKey = new Map();
let duplicateKeys = 0;
for (const run of runs) {
  const key = `${run.task}|${run.arm}|${run.rep}`;
  if (byKey.has(key)) duplicateKeys += 1;
  byKey.set(key, run);
}

const tasks = [...new Set(runs.map((r) => r.task))].sort();
const arms = ['A', 'B1', 'B2'];
const armLabels = {
  A: 'baseline-standard',
  B1: 'direction-main-model-only',
  B2: 'direction-external-planner',
};

const armSummary = {};
for (const arm of arms) {
  const list = runs.filter((r) => r.arm === arm);
  if (!list.length) continue;
  const succeeded = list.filter(isSuccess).length;
  armSummary[arm] = {
    label: armLabels[arm],
    runs: list.length,
    success: succeeded,
    successRate: list.length ? rnd(succeeded / list.length, 4) : null,
    abnormalStatus: list.filter((r) => r.status !== 'completed' || r.finishReason !== 'completed').length,
    abnormalRuns: list.filter((r) => r.status !== 'completed' || r.finishReason !== 'completed').map((r) => ({ runId: r.runId, status: r.status, finishReason: r.finishReason })),
    meanTotalTokens: rnd(mean(list.map(totalTokens)), 1),
    medianTotalTokens: rnd(median(list.map(totalTokens)), 1),
    sumTotalTokens: list.reduce((s, r) => s + (totalTokens(r) || 0), 0),
    meanInputTokens: rnd(mean(list.map(inputTokens)), 1),
    meanOutputTokens: rnd(mean(list.map(outputTokens)), 1),
    meanCacheReadTokens: rnd(mean(list.map(cacheRead)), 1),
    meanSteps: rnd(mean(list.map(steps)), 2),
    meanTools: rnd(mean(list.map(tools)), 2),
    meanDurationMs: rnd(mean(list.map((r) => r.durationMs)), 1),
    medianDurationMs: rnd(median(list.map((r) => r.durationMs)), 1),
    sumDurationMs: list.reduce((s, r) => s + (r.durationMs || 0), 0),
    externalCalls: list.reduce((s, r) => s + extCalls(r), 0),
    externalTokens: list.reduce((s, r) => s + extTokens(r), 0),
    completedDirection: list.filter((r) => r.direction?.completed === true).length,
    bypassedDirection: list.filter((r) => (r.direction?.recordTypes?.['direction/completion-bypassed'] || 0) > 0).length,
    cardSources: list.reduce((acc, r) => {
      const source = r.direction?.cardSource || (r.arm === 'A' ? 'no-direction' : 'unknown');
      acc[source] = (acc[source] || 0) + 1;
      return acc;
    }, {}),
    providerStatuses: list.reduce((acc, r) => {
      const status = r.direction?.providerStatus || (r.arm === 'A' ? 'n/a' : 'unknown');
      acc[status] = (acc[status] || 0) + 1;
      return acc;
    }, {}),
  };
}

const taskRows = [];
for (const task of tasks) {
  const row = { task, arms: {} };
  for (const arm of arms) {
    const list = runs.filter((r) => r.task === task && r.arm === arm);
    if (!list.length) continue;
    row.arms[arm] = {
      n: list.length,
      success: list.filter(isSuccess).length,
      meanTotalTokens: rnd(mean(list.map(totalTokens)), 1),
      meanDurationMs: rnd(mean(list.map((r) => r.durationMs)), 1),
      externalTokens: list.reduce((s, r) => s + extTokens(r), 0),
    };
  }
  taskRows.push(row);
}

const contrasts = [
  ['B1', 'A'],
  ['B2', 'A'],
  ['B2', 'B1'],
];
const contrastStats = {};
for (const [treatment, control] of contrasts) {
  const pairs = [];
  for (const task of tasks) {
    const reps = new Set(runs.filter((r) => r.task === task && r.arm === treatment).map((r) => r.rep));
    for (const rep of [...reps].sort()) {
      const t = byKey.get(`${task}|${treatment}|${rep}`);
      const c = byKey.get(`${task}|${control}|${rep}`);
      if (t && c) pairs.push({ task, rep, treatmentRun: t, controlRun: c });
    }
  }
  if (!pairs.length) continue;
  const controlSuccess = pairs.filter((p) => isSuccess(p.controlRun)).length;
  const treatmentSuccess = pairs.filter((p) => isSuccess(p.treatmentRun)).length;
  const b = pairs.filter((p) => isSuccess(p.controlRun) && !isSuccess(p.treatmentRun)).length;
  const c = pairs.filter((p) => !isSuccess(p.controlRun) && isSuccess(p.treatmentRun)).length;
  const both = pairs.filter((p) => isSuccess(p.controlRun) && isSuccess(p.treatmentRun)).length;
  const neither = pairs.filter((p) => !isSuccess(p.controlRun) && !isSuccess(p.treatmentRun)).length;
  contrastStats[`${treatment}_vs_${control}`] = {
    treatment,
    control,
    pairs: pairs.length,
    successControl: controlSuccess,
    successTreatment: treatmentSuccess,
    successRateControl: controlSuccess / pairs.length,
    successRateTreatment: treatmentSuccess / pairs.length,
    successDiff: (treatmentSuccess - controlSuccess) / pairs.length,
    mcnemar: { controlOnly: b, treatmentOnly: c, bothSuccess: both, bothFail: neither, exactTwoSidedP: rnd(mcnemarExact(b, c), 6) },
    totalTokens: pairedStats(pairs, totalTokens, totalTokens),
    inputTokens: pairedStats(pairs, inputTokens, inputTokens),
    outputTokens: pairedStats(pairs, outputTokens, outputTokens),
    durationMs: pairedStats(pairs, (r) => r.durationMs, (r) => r.durationMs),
    tools: pairedStats(pairs, tools, tools),
  };
}

const missing = [];
for (const task of tasks) {
  for (const arm of arms) {
    for (let rep = 1; rep <= Math.max(2, ...runs.map((r) => r.rep || 1)); rep += 1) {
      if (!byKey.has(`${task}|${arm}|${rep}`)) missing.push(`${task}/${arm}/rep${rep}`);
    }
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  modePrefix,
  runs: runs.length,
  duplicateKeys,
  tasks,
  missingCells: missing,
  armSummary,
  taskRows,
  contrastStats,
  runDetails: runs.map((r) => ({
    runId: r.runId, mode: r.mode, task: r.task, arm: r.arm, rep: r.rep, attempt: r.attempt,
    status: r.status, success: isSuccess(r), grade: r.grade ? { passed: r.grade.passed, total: r.grade.total, ok: r.grade.ok } : null,
    durationMs: r.durationMs,
    observer: r.observer ? {
      steps: r.observer.stepCount, attempts: r.observer.attemptCount, retries: r.observer.modelRetries,
      tools: r.observer.toolCalls, toolFailures: r.observer.toolFailures, repeatedTools: r.observer.repeatedToolCalls,
      usage: r.observer.totalUsage,
    } : null,
    external: { calls: extCalls(r), tokens: extTokens(r) },
    direction: r.direction ? {
      completed: r.direction.completed, cardInitialized: r.direction.cardInitialized, cardSource: r.direction.cardSource,
      providerStatus: r.direction.providerStatus, degraded: r.direction.degraded, updateCount: r.direction.updateCount,
      completionEvidence: r.direction.completionEvidence,
      bypassed: (r.direction.recordTypes?.['direction/completion-bypassed'] || 0) > 0,
      recordTypes: r.direction.recordTypes,
    } : null,
    finishReason: r.finishReason, error: r.error,
  })),
};

mkdirSync(join(scriptDir, 'results'), { recursive: true });
writeFileSync(join(scriptDir, 'results', `${outBase}.json`), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

const lines = [];
lines.push(`# 配对实验统计分析（${modePrefix}）`);
lines.push('');
lines.push(`- 生成：${report.generatedAt}`);
lines.push(`- 汇总 run 数：${report.runs}；重复 key 冲突：${report.duplicateKeys}；缺失单元：${missing.length ? missing.join(', ') : '无'}`);
lines.push(`- 任务：${tasks.join(', ')}`);
lines.push('');
lines.push('## 1. 各组总览');
lines.push('');
lines.push('| Arm | 配置 | Runs | 隐藏测试通过 | 异常状态 | 平均总 tokens | 中位总 tokens | 平均输入 | 平均输出 | 平均缓存读 | 平均步骤 | 平均工具 | 平均耗时 s | 外部调用/总 tokens | 方向完成 | bypass | 卡来源 | provider 状态 |');
lines.push('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---|---|');
for (const [arm, s] of Object.entries(armSummary)) {
  lines.push(`| ${arm} | ${s.label} | ${s.runs} | ${s.success}/${s.runs} (${(s.successRate * 100).toFixed(1)}%) | ${s.abnormalStatus} | ${fmtInt(s.meanTotalTokens)} | ${fmtInt(s.medianTotalTokens)} | ${fmtInt(s.meanInputTokens)} | ${fmtInt(s.meanOutputTokens)} | ${fmtInt(s.meanCacheReadTokens)} | ${fmt(s.meanSteps, 2)} | ${fmt(s.meanTools, 2)} | ${fmt(s.meanDurationMs / 1000, 1)} | ${s.externalCalls}/${fmtInt(s.externalTokens)} | ${s.completedDirection}/${s.runs} | ${s.bypassedDirection} | ${JSON.stringify(s.cardSources)} | ${JSON.stringify(s.providerStatuses)} |`);
}
lines.push('');
lines.push('## 2. 分任务结果');
lines.push('');
lines.push('| 任务 | A 通过 | B1 通过 | B2 通过 | A 平均 tokens | B1 平均 tokens | B2 平均 tokens | A 平均耗时 s | B1 平均耗时 s | B2 平均耗时 s |');
lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
for (const row of taskRows) {
  const a = row.arms.A || {};
  const b1 = row.arms.B1 || {};
  const b2 = row.arms.B2 || {};
  lines.push(`| ${row.task} | ${a.success ?? '—'}/${a.n ?? '—'} | ${b1.success ?? '—'}/${b1.n ?? '—'} | ${b2.success ?? '—'}/${b2.n ?? '—'} | ${fmtInt(a.meanTotalTokens)} | ${fmtInt(b1.meanTotalTokens)} | ${fmtInt(b2.meanTotalTokens)} | ${fmt(a.meanDurationMs / 1000, 1)} | ${fmt(b1.meanDurationMs / 1000, 1)} | ${fmt(b2.meanDurationMs / 1000, 1)} |`);
}
lines.push('');
lines.push('## 3. 配对对比（单位：task × rep）');
lines.push('');
lines.push('| 对比 | 配对数 | 成功率 C→T | Δ成功率 | McNemar 不一致 (C胜/T胜/同胜/同败) | 精确双侧 p | 总 tokens 均值差 (T-C) [bootstrap 95% CI] | 中位 ratio (T/C) [bootstrap 95% CI] | 均值比 | 符号翻转置换 p | 耗时均值差 s [CI] | 耗时中位 ratio [CI] |');
lines.push('|---|---:|---|---:|---|---:|---|---|---:|---:|---|---|');
for (const [name, s] of Object.entries(contrastStats)) {
  const tok = s.totalTokens;
  const dur = s.durationMs;
  lines.push(`| ${name} | ${s.pairs} | ${(s.successRateControl * 100).toFixed(1)}%→${(s.successRateTreatment * 100).toFixed(1)}% | ${s.successDiff >= 0 ? '+' : ''}${(s.successDiff * 100).toFixed(1)}pp | ${s.mcnemar.controlOnly}/${s.mcnemar.treatmentOnly}/${s.mcnemar.bothSuccess}/${s.mcnemar.bothFail} | ${s.mcnemar.exactTwoSidedP} | ${fmtInt(tok.meanDiff)} [${fmtInt(tok.meanDiffCI[0])}, ${fmtInt(tok.meanDiffCI[1])}] | ${fmt(tok.medianRatio, 3)} [${fmt(tok.medianRatioCI[0], 3)}, ${fmt(tok.medianRatioCI[1], 3)}] | ${fmt(tok.medianRatioOfMeans, 3)} | ${tok.permutationP} | ${fmt(dur.meanDiff / 1000, 2)} [${fmt(dur.meanDiffCI[0] / 1000, 2)}, ${fmt(dur.meanDiffCI[1] / 1000, 2)}] | ${fmt(dur.medianRatio, 3)} [${fmt(dur.medianRatioCI[0], 3)}, ${fmt(dur.medianRatioCI[1], 3)}] |`);
}
lines.push('');
lines.push('## 4. 逐 run 明细');
lines.push('');
lines.push('| Run | 任务 | Arm | rep | 状态 | 隐藏测试 | 总 tokens | 输入 | 输出 | 缓存读 | 步骤 | 工具 | 外部调用/tokens | 方向完成 | bypass | 卡来源 | provider | 耗时 s |');
lines.push('|---|---|---|---:|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---|---|---:|');
for (const r of report.runDetails) {
  const u = r.observer?.usage || {};
  const d = r.direction;
  lines.push(`| ${r.runId} | ${r.task} | ${r.arm} | ${r.rep ?? '—'} | ${r.status} | ${r.grade ? `${r.grade.passed}/${r.grade.total}${r.grade.ok ? ' ✓' : ''}` : '—'} | ${u.totalTokens ?? '—'} | ${u.inputTokens ?? '—'} | ${u.outputTokens ?? '—'} | ${u.cacheReadTokens ?? '—'} | ${r.observer?.steps ?? '—'} | ${r.observer?.tools ?? '—'} | ${r.external.calls}/${r.external.tokens} | ${d ? (d.completed ? 'yes' : 'no') : '—'} | ${d ? (d.bypassed ? 'yes' : 'no') : '—'} | ${d?.cardSource ?? '—'} | ${d?.providerStatus ?? '—'} | ${r.durationMs != null ? (r.durationMs / 1000).toFixed(1) : '—'} |`);
}
lines.push('');
lines.push('## 5. 口径与限制');
lines.push('');
lines.push('- 成功 = 隐藏判分器全部断言通过（`grade.ok === true`）；失败、超时、错误均计入各自 arm 的分母。');
lines.push('- token 为 observer 账本中供应商返回的用量；`totalTokens` 含缓存读写口径，不等于账单金额。');
lines.push('- 成功率对比使用精确 McNemar（不一致 0 对时 p=1）；成本使用配对 bootstrap（10,000 次重采样，固定随机种子）与配对符号翻转置换检验（≤20 对时穷举）。');
lines.push('- task × rep 是配对单位；同一任务重复次数的结果仍相关，区间与 p 值仅作探索性推断；结论需结合效应量、区间与任务样本量。');
lines.push(`- 机器可读明细：${join(scriptDir, 'results', `${outBase}.json`)}`);
lines.push('');

const md = lines.join('\n');
writeFileSync(join(scriptDir, 'results', `${outBase}.md`), md, 'utf8');
console.log(`Analysis written: ${join(scriptDir, 'results', `${outBase}.md`)} and .json`);
console.log(`Runs=${report.runs}, tasks=${tasks.length}, missing=${missing.length}, duplicates=${duplicateKeys}`);
for (const [arm, s] of Object.entries(armSummary)) console.log(`${arm}: success ${s.success}/${s.runs}, meanTokens=${Math.round(s.meanTotalTokens || 0)}, meanDuration=${(s.meanDurationMs / 1000).toFixed(1)}s, external=${s.externalCalls}/${s.externalTokens}`);
for (const [name, s] of Object.entries(contrastStats)) console.log(`${name}: success ${(s.successRateControl * 100).toFixed(1)}% -> ${(s.successRateTreatment * 100).toFixed(1)}%, McNemar p=${s.mcnemar.exactTwoSidedP}, token ratio=${s.totalTokens.medianRatio}, duration ratio=${s.durationMs.medianRatio}`);
