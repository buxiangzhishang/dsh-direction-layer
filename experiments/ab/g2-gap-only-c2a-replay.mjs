#!/usr/bin/env node
/**
 * C2a-focused re-run under the same gap-only node-level split granularity.
 * Zero model calls, zero DSH tokens, no runtime gate wiring.
 *
 * Three modes on the identical 88-run archive / 81 forget batches:
 *   D0 whole-reject   : pre-registered policy, residual gate failure rejects batch
 *   D1 degrade-node   : drop low-efficiency evictable nodes until residual gate passes
 *   D2 execute-split  : execute gap<=16 node split on all batches; amortizationGate
 *                       measured but NOT blocking (gateViolation records breaches)
 *
 * D1/D2 are POST-HOC DIAGNOSTIC SENSITIVITY analyses. They do NOT replace the
 * pre-registered C2a/C3 result in g2-gap-only-split-20270101.{json,md}.
 * C2a threshold is unchanged at <= 3000 extra chars per saved needed node,
 * reported in two explicitly distinguished denominators:
 *   literal    = extraContextChars / protectedNeeded (pre-registered code formula)
 *   comparable = extraContextChars / savedNeeded (all needed nodes surviving policy)
 * Under D2 the two denominators coincide (no fallback-rescued needed nodes).
 *
 * Usage: node experiments/ab/g2-gap-only-c2a-replay.mjs
 *   [--raw=<raw dir>] [--json=<out.json>] [--md=<out.md>] [--quiet]
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRunDir, analyzeRecords, nodeCharsOf } from './lib/forget-gate-replay.mjs';
import { labelForgetG2, nextPlanSeq } from './lib/g2-rereference.mjs';
import { splitForgetBatch, GAP_PROTECT, FALLBACK_MODE } from './lib/g2-gap-only-split.mjs';
import { AMORTIZATION_FACTOR } from '../../lib/amortization.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const RESULTS = join(HERE, 'results');
const RAW_DEFAULT = join(RESULTS, 'raw');
const HOLDOUT = new Set(['T-009', 'T-010', 'T-011']);
const C2A_MAX = 3000;
const C1A_REDUCTION_MIN = 0.75;
const C1B_RECALL_MIN = 0.80;
const C2B_SACRIFICE_MAX = 0.50;
const num = (x) => (x == null ? '–' : Math.round(x).toLocaleString('en-US'));
const pct = (x) => (x == null ? '–' : `${(x * 100).toFixed(1)}%`);

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)(?:=(.*))?$/);
  return m ? [m[1], m[2] ?? true] : [a, true];
}));
const RAW = String(args.raw || RAW_DEFAULT);

function collectRunIds() {
  const ids = [];
  for (const f of readdirSync(RESULTS)) {
    if (!/^h1-3arm-(120k-t0\d\d|120k-t01\d|200k-dep)-summary\.json$/.test(f)) continue;
    const d = JSON.parse(readFileSync(join(RESULTS, f), 'utf8'));
    for (const r of d.runs ?? []) if (r.status === 'completed') ids.push(r.runId);
  }
  return [...new Set(ids)];
}

function aggregate(rows, mode) {
  const rs = rows.map((r) => r[mode]);
  const sum = (k) => rs.reduce((a, r) => a + (r[k] ?? 0), 0);
  const extra = sum('extraContextChars');
  const protNeeded = sum('protectedNeeded');
  const saved = sum('savedNeeded');
  const ffFull = sum('falseForgetsFull');
  const fullRelease = sum('fullReleaseChars');
  return {
    batches: rs.length,
    appliedBatches: rs.filter((r) => r.applied).length,
    gateViolationBatches: rs.filter((r) => r.gateViolation).length,
    gatePassBatches: rs.filter((r) => r.splitGateAllow).length,
    evictableNodes: sum('evictableNodes'),
    evictedNodes: sum('evictedNodes'),
    protectedNodes: sum('protectedNodes'),
    degradedNodes: sum('degradedNodes'),
    tombstoneRuns: sum('tombstoneRuns'),
    falseForgetsFull: ffFull,
    falseForgetsSplit: sum('falseForgetsSplit'),
    falseForgetReduction: ffFull ? 1 - sum('falseForgetsSplit') / ffFull : null,
    protectedNeeded: protNeeded,
    degradedNeeded: sum('degradedNeeded'),
    savedNeeded: saved,
    neededRecall: ffFull ? saved / ffFull : null,
    extraContextChars: extra,
    extraProtectedChars: sum('extraProtectedChars'),
    extraTombstoneChars: sum('extraTombstoneChars'),
    extraFallbackChars: sum('extraFallbackChars'),
    fullReleaseChars: fullRelease,
    c2aLiteral: protNeeded ? extra / protNeeded : null,
    c2aComparable: saved ? extra / saved : null,
    releaseSacrifice: fullRelease ? extra / fullRelease : null,
  };
}

function main() {
  const runIds = collectRunIds().sort();
  const rows = [];
  let skipped = 0;
  for (const runId of runIds) {
    const runDir = join(RAW, runId);
    if (!existsSync(join(runDir, 'events.jsonl'))) { skipped += 1; continue; }
    const { events, audit } = loadRunDir(runDir);
    const rec = analyzeRecords({ runId, events, audit });
    const arm = runId.match(/-(B|P|F|PF)-\d+$/)?.[1] ?? '?';
    const task = runId.match(/-(T-\d{3})-/)?.[1] ?? '?';
    const bySeq = new Map(events.map((e) => [e.seq, e]));
    const charsCache = new Map();
    const charsOf = (seq) => {
      if (!charsCache.has(seq)) charsCache.set(seq, nodeCharsOf(bySeq.get(seq)));
      return charsCache.get(seq);
    };
    for (const f of rec.forget) {
      const planSeq = f.timing?.planSeq;
      if (planSeq == null) continue;
      const horizonEnd = nextPlanSeq(events, planSeq);
      const label = labelForgetG2({ events, forget: { ...f, planSeq }, horizonEnd });
      const slice = f.timing?.perNode?.map((p) => p.seq) ?? [];
      const charsBySeq = new Map(slice.map((seq) => [seq, charsOf(seq)]));
      const common = {
        slice, charsBySeq, labelNodes: label.nodes,
        tombstoneChars: f.tombstoneChars ?? 0,
        tailChars: f.tailChars ?? 0,
        gapThreshold: GAP_PROTECT, factor: AMORTIZATION_FACTOR,
      };
      const d0 = splitForgetBatch({ ...common, fallbackMode: FALLBACK_MODE.WHOLE_REJECT });
      const d1 = splitForgetBatch({ ...common, fallbackMode: FALLBACK_MODE.DEGRADE_NODE });
      const d2 = splitForgetBatch({ ...common, fallbackMode: FALLBACK_MODE.EXECUTE_SPLIT });
      rows.push({
        runId, arm, task, regime: runId.includes('200k-dep') ? '200k' : '120k',
        split: HOLDOUT.has(task) ? 'holdout' : 'train',
        auditSeq: f.auditSeq, planSeq, d0, d1, d2,
      });
    }
  }

  const modes = { D0: 'd0', D1: 'd1', D2: 'd2' };
  const overall = Object.fromEntries(Object.entries(modes).map(([k, m]) => [k, aggregate(rows, m)]));
  const holdoutRows = rows.filter((r) => r.split === 'holdout');
  const holdout = Object.fromEntries(Object.entries(modes).map(([k, m]) => [k, aggregate(holdoutRows, m)]));
  const failing18 = rows.filter((r) => r.d0.tombstoneRuns > 0 && !r.d0.applied);
  const failD0 = aggregate(failing18, 'd0');
  const failD2 = aggregate(failing18, 'd2');
  const ok63 = rows.filter((r) => !(r.d0.tombstoneRuns > 0 && !r.d0.applied));
  const okD0 = aggregate(ok63, 'd0');
  const okD2 = aggregate(ok63, 'd2');

  const checks = Object.fromEntries(Object.entries(overall).map(([k, o]) => [k, {
    c1a: (o.falseForgetReduction ?? 0) >= C1A_REDUCTION_MIN
      && (holdout[k].falseForgetReduction ?? 0) >= C1A_REDUCTION_MIN,
    c1b: (o.neededRecall ?? 0) >= C1B_RECALL_MIN
      && (holdout[k].neededRecall ?? 0) >= C1B_RECALL_MIN,
    c2aLiteral: (o.c2aLiteral ?? Infinity) <= C2A_MAX,
    c2aComparable: (o.c2aComparable ?? Infinity) <= C2A_MAX,
    c2b: (o.releaseSacrifice ?? Infinity) <= C2B_SACRIFICE_MAX,
    gateCompliant: o.gateViolationBatches === 0,
  }]));

  const report = {
    schema: 'wb-g2-gap-only-c2a-rerun/1',
    generatedAt: new Date().toISOString(),
    status: 'POST-HOC DIAGNOSTIC — C2a re-run under node-level split granularity; original pre-registered STOP unchanged',
    source: {
      runDir: RAW, validRuns: runIds.length, analyzedRuns: new Set(rows.map((r) => r.runId)).size,
      skippedRuns: skipped, forgets: rows.length, modelCalls: 0, dshTokens: 0,
    },
    thresholds: { c2aMaxCharsPerSaved: C2A_MAX, c1aReductionMin: C1A_REDUCTION_MIN, c1bRecallMin: C1B_RECALL_MIN, c2bSacrificeMax: C2B_SACRIFICE_MAX, factor: AMORTIZATION_FACTOR },
    modes: {
      D0: 'whole-reject (pre-registered): residual gate failure rejects the whole batch',
      D1: 'degrade-node (diagnostic): drop low-efficiency evictable nodes until residual gate passes',
      D2: 'execute-split (diagnostic): execute gap<=16 node split on every batch; amortizationGate measured but NOT blocking',
    },
    overall, holdout, checks,
    failing18: { count: failing18.length, D0: failD0, D2: failD2 },
    unaffected63: { count: ok63.length, D0: okD0, D2: okD2 },
    perBatch: rows.map((r) => ({
      runId: r.runId, task: r.task, arm: r.arm, split: r.split, auditSeq: r.auditSeq,
      D0: {
        applied: r.d0.applied, gateViolation: r.d0.gateViolation,
        neededNodes: r.d0.neededNodes, protectedNeeded: r.d0.protectedNeeded,
        savedNeeded: r.d0.savedNeeded, extraContextChars: r.d0.extraContextChars,
        falseForgetsSplit: r.d0.falseForgetsSplit, splitRatio: r.d0.splitRatio,
      },
      D2: {
        applied: r.d2.applied, gateViolation: r.d2.gateViolation,
        neededNodes: r.d2.neededNodes, protectedNeeded: r.d2.protectedNeeded,
        savedNeeded: r.d2.savedNeeded, extraContextChars: r.d2.extraContextChars,
        extraProtectedChars: r.d2.extraProtectedChars, extraTombstoneChars: r.d2.extraTombstoneChars,
        falseForgetsSplit: r.d2.falseForgetsSplit, splitRatio: r.d2.splitRatio,
      },
    })),
  };

  const rowsTable = (set) => set.map((r) => `| ${r.task} / ${r.arm} @${r.auditSeq} | ${num(r.d0.extraContextChars)} | ${num(r.d2.extraContextChars)} | ${num(r.d2.extraProtectedChars)} | ${num(r.d2.extraTombstoneChars)} | ${r.d0.falseForgetsSplit}→${r.d2.falseForgetsSplit} | ${r.d2.splitRatio == null ? '–' : r.d2.splitRatio.toFixed(4)} | ${r.d2.gateViolation ? '是' : '否'} |`).join('\n');

  const md = [
    '# DSH G2 C2a 按节点级拆分口径重跑（事后诊断，不改判）',
    '',
    `生成时间：${report.generatedAt.slice(0, 19).replace('T', ' ')} | 语料：88 run / ${rows.length} 条 context/forget | 模型调用 0 / DSH token 0 / 未接门控`,
    '',
    `**定位**：事后诊断性敏感性分析（非预注册），原预注册 STOP 判定不变。预注册结果（D0）保留在 \`g2-gap-only-split-20270101.{json,md}\`；D1/D2 仅回答「同一节点级拆分粒度下 C2a 的真实成本与误忘权衡」。(status: ${report.status})`,
    '',
    '## 1. 三种口径（C2a 门槛均为 ≤3,000 extra chars / saved needed）',
    '',
    '- **D0 整批拒绝（预注册）**：残余门失败即整批不遗忘，先前结果 11,906 chars/needed FAIL。',
    '- **D1 节点降级（上轮诊断）**：18 个失败批按 `chars/tombstoneChars` 升序剔除低效率节点直到过门，先前结果 11,162（字面）/ 7,785（可比）FAIL。',
    '- **D2 全部按节点拆分执行（本轮 C2a 重跑）**：81 批只要有可遗忘节点就执行 `gap<=16` 保护 + 连续段拆分；共享 `amortizationGate(factor=2)` 仍按完整账目计算但**不拦截**，违规批次由 `gateViolation` 标出。此口径把残余门从拦截条件降为计量指标，用于单独测出 C2a 的节点级成本下界。',
    '- **两个分母**：字面 = `extraContextChars / protectedNeeded`（预注册代码原式，不含整批拒绝救回节点）；可比 = `extraContextChars / savedNeeded`（全部存活 needed）。D2 下无整批拒绝，两分母相等。',
    '',
    '## 2. C2a 重跑结果（总体 / 留出任务 T-009/010/011）',
    '',
    '| 指标 | D0 整批拒绝（预注册） | D1 节点降级（诊断） | D2 全部按节点拆分（诊断） |',
    '|---|---:|---:|---:|',
    `| C2a 字面 extra / 节点保护 needed | ${num(overall.D0.c2aLiteral)} | ${num(overall.D1.c2aLiteral)} | **${num(overall.D2.c2aLiteral)}** |`,
    `| C2a 可比 extra / 全部存活 needed | ${num(overall.D0.c2aComparable)} | ${num(overall.D1.c2aComparable)} | **${num(overall.D2.c2aComparable)}** |`,
    `| 额外保留上下文 | ${num(overall.D0.extraContextChars)} | ${num(overall.D1.extraContextChars)} | ${num(overall.D2.extraContextChars)} chars（保护 ${num(overall.D2.extraProtectedChars)} + 多段墓碑 ${num(overall.D2.extraTombstoneChars)} + 兜底 ${num(overall.D2.extraFallbackChars)}） |`,
    `| 误忘 needed | ${overall.D0.falseForgetsFull}→${overall.D0.falseForgetsSplit}（降 ${pct(overall.D0.falseForgetReduction)}） | ${overall.D1.falseForgetsFull}→${overall.D1.falseForgetsSplit}（降 ${pct(overall.D1.falseForgetReduction)}） | ${overall.D2.falseForgetsFull}→${overall.D2.falseForgetsSplit}（降 ${pct(overall.D2.falseForgetReduction)}；留出 ${pct(holdout.D2.falseForgetReduction)}） |`,
    `| C1b 存活 needed 召回 | ${pct(overall.D0.neededRecall)} | ${pct(overall.D1.neededRecall)} | ${pct(overall.D2.neededRecall)}（留出 ${pct(holdout.D2.neededRecall)}） |`,
    `| C2b 释放牺牲 | ${pct(overall.D0.releaseSacrifice)} | ${pct(overall.D1.releaseSacrifice)} | ${pct(overall.D2.releaseSacrifice)} |`,
    `| 实际执行批 / 违反 factor=2 批 | ${overall.D0.appliedBatches} / ${overall.D0.gateViolationBatches} | ${overall.D1.appliedBatches} / ${overall.D1.gateViolationBatches} | ${overall.D2.appliedBatches} / **${overall.D2.gateViolationBatches}** |`,
    '',
    '### 逐项判定（D2，仅诊断）',
    '',
    '| 判据 | 门槛 | D2 实测 | 结果 |',
    '|---|---|---:|---|',
    `| C2a 字面 | ≤${C2A_MAX} | ${num(overall.D2.c2aLiteral)} | ${checks.D2.c2aLiteral ? 'PASS' : 'FAIL'} |`,
    `| C2a 可比 | ≤${C2A_MAX} | ${num(overall.D2.c2aComparable)} | ${checks.D2.c2aComparable ? 'PASS' : 'FAIL'} |`,
    `| C1a 误忘降幅 | ≥${pct(C1A_REDUCTION_MIN)}（含留出） | ${pct(overall.D2.falseForgetReduction)}（留出 ${pct(holdout.D2.falseForgetReduction)}） | ${checks.D2.c1a ? 'PASS' : 'FAIL'} |`,
    `| C1b 召回 | ≥${C1B_RECALL_MIN}（含留出） | ${pct(overall.D2.neededRecall)}（留出 ${pct(holdout.D2.neededRecall)}） | ${checks.D2.c1b ? 'PASS' : 'FAIL'} |`,
    `| C2b 释放牺牲 | ≤${pct(C2B_SACRIFICE_MAX)} | ${pct(overall.D2.releaseSacrifice)} | ${checks.D2.c2b ? 'PASS' : 'FAIL'} |`,
    `| 摊销门合规 | factor=2 零违规 | ${overall.D2.gateViolationBatches} 批违规 | ${checks.D2.gateCompliant ? 'PASS' : 'FAIL'} |`,
    '',
    '## 3. 原 18 个失败批在 D0 → D2 下的逐条变化（按 D0 额外保留降序）',
    '',
    '| run / auditSeq | D0 额外 chars | D2 额外 chars | D2 保护 chars | D2 多段墓碑 chars | 误忘 D0→D2 | D2 ratio | D2 违规 |',
    '|---|---:|---:|---:|---:|---:|---:|---|',
    rowsTable([...failing18].sort((a, b) => b.d0.extraContextChars - a.d0.extraContextChars)),
    '',
    `18 批汇总：额外保留 ${num(failD0.extraContextChars)} → ${num(failD2.extraContextChars)} chars；误忘 ${failD0.falseForgetsSplit} → ${failD2.falseForgetsSplit}（新增 ${failD2.falseForgetsSplit - failD0.falseForgetsSplit}）；D2 中 ${failing18.filter((r) => r.d2.gateViolation).length}/18 批违反 factor=2。`,
    '',
    `未受影响的 ${ok63.length} 批在 D0 与 D2 下完全一致：额外保留 ${num(okD0.extraContextChars)} → ${num(okD2.extraContextChars)}，误忘 ${okD0.falseForgetsSplit} → ${okD2.falseForgetsSplit}。`,
    '',
    '## 4. 诚实判读',
    '',
    '- D2 只回答「如果只保留 gap<=16 节点保护与连续段拆分、不设残余门拦截，C2a 能否达标」；它以 `amortizationGate(factor=2)` 违规为代价，**不能作为可接入方案**。',
    '- 三个分母口径必须分清：D0 的字面 11,906 漏计兜底拒绝救回的 109 个 needed 节点；D2 无兜底拒绝，字面与可比一致，是唯一无口径重叠歧义的 C2a 数字。',
    '- `needed` 仍为资源键字符串级下界（reread/research/repoint），不等于「因遗忘导致任务失败」；新增误忘表示放弃保护这些资源的重指代价。',
    '- 多段墓碑替换仍是机制上界评估，DSH 当前压缩事务只替换单个连续 surface 区间；未使用 `readCount` 或 span 级判据。',
    '- 全部数字来自 88 run 离线回算；零模型调用、零 DSH token、未接门控、未改执行器。',
    '',
  ].join('\n');

  if (args.json) {
    mkdirSync(dirname(String(args.json)), { recursive: true });
    writeFileSync(String(args.json), JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  if (args.md) {
    mkdirSync(dirname(String(args.md)), { recursive: true });
    writeFileSync(String(args.md), md, 'utf8');
  }
  if (!args.quiet) {
    console.log(`D2 c2aLiteral=${num(overall.D2.c2aLiteral)} c2aComparable=${num(overall.D2.c2aComparable)} ff=${overall.D0.falseForgetsSplit}->${overall.D2.falseForgetsSplit} extra=${num(overall.D0.extraContextChars)}->${num(overall.D2.extraContextChars)} gateViolations=${overall.D2.gateViolationBatches}/${overall.D2.batches}`);
  }
}

main();
