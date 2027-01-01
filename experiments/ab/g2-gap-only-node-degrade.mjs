#!/usr/bin/env node
/**
 * Diagnostic sensitivity replay: decompose the C2a/C3 failing batches at node
 * level (post-hoc), using the same 88-run archive and the same single-source
 * timing / ground-truth / amortization arithmetic as g2-gap-only-replay.mjs.
 *
 * IMPORTANT: This is NOT a re-registration of the pre-registered criteria.
 * The pre-registered gap-only policy (whole-batch fallback rejection) and its
 * STOP decision remain the recorded result in
 * experiments/ab/results/g2-gap-only-split-20270101.{json,md}. This script
 * answers one diagnostic question only: if the 18 residual-gate-failing
 * batches are split at node level via deterministic degradation instead of
 * rejected wholesale, how do C1/C2/C3 move and what is the false-forget cost?
 *
 * Zero model calls, zero DSH tokens, no runtime gate wiring.
 *
 * Usage: node experiments/ab/g2-gap-only-node-degrade.mjs
 *   [--raw=<raw dir>] [--json=<out.json>] [--md=<out.md>] [--quiet]
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRunDir, analyzeRecords, nodeCharsOf } from './lib/forget-gate-replay.mjs';
import { labelForgetG2, nextPlanSeq } from './lib/g2-rereference.mjs';
import { splitForgetBatch, GAP_PROTECT, FALLBACK_MODE, charsToTokens } from './lib/g2-gap-only-split.mjs';
import { AMORTIZATION_FACTOR } from '../../lib/amortization.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const RESULTS = join(HERE, 'results');
const RAW_DEFAULT = join(RESULTS, 'raw');
const HOLDOUT = new Set(['T-009', 'T-010', 'T-011']);
const CRITERIA = {
  c1FalseForgetRatioMax: 0.25,
  c1NeededRecallMin: 0.80,
  c2CharsPerSavedNeededMax: 3000,
  c2ReleaseSacrificeMax: 0.50,
  c3SplitGatePassMin: 0.80,
};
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

function aggregate(rows) {
  const sum = (k) => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
  const ffFull = sum('falseForgetsFull');
  const extra = sum('extraContextChars');
  const saved = sum('savedNeeded');
  const protNeeded = sum('protectedNeeded');
  const fullRelease = sum('fullReleaseChars');
  const applied = rows.filter((r) => r.applied);
  const appliedExtra = applied.reduce((a, r) => a + r.extraContextChars, 0);
  return {
    batches: rows.length,
    appliedBatches: applied.length,
    gateRejectedBatches: rows.filter((r) => r.tombstoneRuns > 0 && !r.applied).length,
    shadowedNodes: sum('shadowedNodes'),
    keyedNodes: sum('keyedNodes'),
    neededNodes: sum('neededNodes'),
    protectedNodes: sum('protectedNodes'),
    evictableNodes: sum('evictableNodes'),
    evictedNodes: sum('evictedNodes'),
    degradedNodes: sum('degradedNodes'),
    tombstoneRuns: sum('tombstoneRuns'),
    falseForgetsFull: ffFull,
    falseForgetsSplit: sum('falseForgetsSplit'),
    falseForgetReduction: ffFull ? 1 - sum('falseForgetsSplit') / ffFull : null,
    protectedNeeded: protNeeded,
    degradedNeeded: sum('degradedNeeded'),
    savedNeeded: saved,
    neededRecall: ffFull ? saved / ffFull : null,
    fullReleaseChars: fullRelease,
    fullReleaseTokens: sum('fullReleaseTokens'),
    fullRewriteTokens: sum('fullRewriteTokens'),
    splitReleaseTokens: sum('splitReleaseTokens'),
    splitRewriteTokens: sum('splitRewriteTokens'),
    extraContextChars: extra,
    extraProtectedChars: sum('extraProtectedChars'),
    extraTombstoneChars: sum('extraTombstoneChars'),
    extraFallbackChars: sum('extraFallbackChars'),
    charsPerSavedNeeded: protNeeded ? extra / protNeeded : null,
    costPerSurvivingNeeded: saved ? extra / saved : null,
    appliedCharsPerSavedNeeded: applied.length
      ? appliedExtra / Math.max(1, applied.reduce((a, r) => a + r.protectedNeeded + r.degradedNeeded, 0))
      : null,
    releaseSacrifice: fullRelease ? extra / fullRelease : null,
    splitGatePassRate: rows.length ? applied.length / rows.length : null,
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
      const whole = splitForgetBatch({ ...common, fallbackMode: FALLBACK_MODE.WHOLE_REJECT });
      const degrade = splitForgetBatch({ ...common, fallbackMode: FALLBACK_MODE.DEGRADE_NODE });
      // Literal per-node standalone gate diagnostic (used only for failing batches):
      // a single evictable node would have to pay tombstoneChars + tailChars alone.
      const protectedSeqs = new Set(
        (label.nodes ?? []).filter((n) => n.gap != null && n.gap <= GAP_PROTECT).map((n) => n.seq),
      );
      const nodeRewriteTokens = charsToTokens((f.tombstoneChars ?? 0) + (f.tailChars ?? 0));
      const evictableChars = slice.filter((s) => !protectedSeqs.has(s)).map((s) => charsOf(s));
      const standalonePassNodes = evictableChars.filter(
        (ch) => charsToTokens(ch) >= AMORTIZATION_FACTOR * nodeRewriteTokens,
      ).length;
      const maxNodeRatio = evictableChars.length
        ? charsToTokens(Math.max(...evictableChars)) / Math.max(1, nodeRewriteTokens)
        : null;
      rows.push({
        runId, arm, task, regime: runId.includes('200k-dep') ? '200k' : '120k',
        split: HOLDOUT.has(task) ? 'holdout' : 'train',
        auditSeq: f.auditSeq, planSeq, whole, degrade,
        standalonePassNodes, maxNodeRatio,
      });
    }
  }

  const failing = rows.filter((r) => r.whole.tombstoneRuns > 0 && !r.whole.applied);
  const aggAll = (mode) => aggregate(rows.map((r) => r[mode]));
  const aggSet = (set, mode) => aggregate(set.map((r) => r[mode]));
  const baseline = aggAll('whole');
  const degraded = aggAll('degrade');
  const failWhole = aggSet(failing, 'whole');
  const failDegrade = aggSet(failing, 'degrade');
  const okRows = rows.filter((r) => !(r.whole.tombstoneRuns > 0 && !r.whole.applied));
  const okWhole = aggSet(okRows, 'whole');
  const okDegrade = aggSet(okRows, 'degrade');
  const holdout = aggregate(rows.filter((r) => r.split === 'holdout').map((r) => r.degrade));

  const degradedFailingExecuted = failing.filter((r) => r.degrade.applied).length;
  const checksDegrade = {
    c1Reduction: {
      value: degraded.falseForgetReduction,
      threshold: `>= ${1 - CRITERIA.c1FalseForgetRatioMax} (overall and holdout)`,
      pass: (degraded.falseForgetReduction ?? 0) >= 1 - CRITERIA.c1FalseForgetRatioMax
        && (holdout.falseForgetReduction ?? 0) >= 1 - CRITERIA.c1FalseForgetRatioMax,
    },
    c1Recall: {
      value: degraded.neededRecall,
      threshold: `>= ${CRITERIA.c1NeededRecallMin} (overall and holdout)`,
      pass: (degraded.neededRecall ?? 0) >= CRITERIA.c1NeededRecallMin
        && (holdout.neededRecall ?? 0) >= CRITERIA.c1NeededRecallMin,
    },
    c2aLiteral: {
      value: degraded.charsPerSavedNeeded,
      threshold: `<= ${CRITERIA.c2CharsPerSavedNeededMax} extra chars / node-rule-protected needed`,
      pass: (degraded.charsPerSavedNeeded ?? Infinity) <= CRITERIA.c2CharsPerSavedNeededMax,
    },
    c2aComparable: {
      value: degraded.costPerSurvivingNeeded,
      threshold: `<= ${CRITERIA.c2CharsPerSavedNeededMax} extra chars / all surviving needed`,
      pass: (degraded.costPerSurvivingNeeded ?? Infinity) <= CRITERIA.c2CharsPerSavedNeededMax,
    },
    c2bReleaseSacrifice: {
      value: degraded.releaseSacrifice,
      threshold: `<= ${CRITERIA.c2ReleaseSacrificeMax} of full release`,
      pass: (degraded.releaseSacrifice ?? Infinity) <= CRITERIA.c2ReleaseSacrificeMax,
    },
    c3DiagnosticExecution: {
      value: failing.length ? degradedFailingExecuted / failing.length : null,
      threshold: 'diagnostic only: share of previously failing batches with >=1 forgotten node (NOT an independent gate pass rate)',
      pass: null,
    },
  };

  const report = {
    schema: 'wb-g2-gap-only-node-degrade-diagnostic/1',
    generatedAt: new Date().toISOString(),
    status: 'DIAGNOSTIC SENSITIVITY — post-hoc, not pre-registered; original STOP decision remains recorded',
    source: {
      runDir: RAW, validRuns: runIds.length, analyzedRuns: new Set(rows.map((r) => r.runId)).size,
      skippedRuns: skipped, forgets: rows.length, failingBatches: failing.length,
      modelCalls: 0, dshTokens: 0,
    },
    policy: {
      gapThreshold: GAP_PROTECT, factor: AMORTIZATION_FACTOR,
      baseline: 'whole-reject: residual gate failure rejects the entire forget batch',
      diagnostic: 'degrade-node: drop lowest chars/tombstoneChars evictable nodes (ties by surface order, mirroring lib/amortization.js degradeToViableSubset) until the full residual accounting passes amortizationGate(factor=2)',
      tombstoneCostModel: 'm contiguous evictable runs each charged the full observed tombstoneChars (conservative upper bound)',
      tokenProxy: 'ceil(chars/4), relative ratio only, not billing tokens',
    },
    criteria: CRITERIA,
    checksDegrade,
    baselineOverall: baseline,
    degradedOverall: degraded,
    holdoutDegraded: holdout,
    failingBatches: {
      count: failing.length,
      whole: failWhole,
      degrade: failDegrade,
      executedAtLeastOneNode: degradedFailingExecuted,
      fullyRejectedAfterDegrade: failing.length - degradedFailingExecuted,
      standaloneGateDiagnostic: {
        description: 'Number of individual evictable nodes that would pass amortizationGate(factor=2) alone, paying tombstoneChars + tailChars by themselves',
        passNodes: failing.reduce((a, r) => a + r.standalonePassNodes, 0),
        batchesWithAnyPass: failing.filter((r) => r.standalonePassNodes > 0).length,
        maxNodeRatio: Math.max(...failing.map((r) => r.maxNodeRatio ?? 0)),
      },
      perBatch: failing.map((r) => ({
        runId: r.runId, task: r.task, arm: r.arm, split: r.split, auditSeq: r.auditSeq,
        shadowedNodes: r.whole.shadowedNodes, keyedNodes: r.whole.keyedNodes,
        neededNodes: r.whole.neededNodes,
        evictableNodes: r.whole.evictableNodes,
        wholeRatio: r.whole.splitRatio,
        tailChars: r.whole.tailChars,
        initialRunTombChars: r.whole.initialRunTombChars,
        wholeExtraChars: r.whole.extraContextChars,
        wholeFalseForgets: r.whole.falseForgetsSplit,
        degradedNodes: r.degrade.degradedNodes,
        evictedNodes: r.degrade.evictedNodes,
        executedRuns: r.degrade.executedRuns,
        degradeRatio: r.degrade.splitRatio,
        degradeExtraChars: r.degrade.extraContextChars,
        degradeFalseForgets: r.degrade.falseForgetsSplit,
        savedNeeded: r.degrade.savedNeeded,
        degradedNeeded: r.degrade.degradedNeeded,
        standalonePassNodes: r.standalonePassNodes,
        maxNodeRatio: r.maxNodeRatio,
      })),
    },
    unaffectedBatches: { count: okRows.length, whole: okWhole, degrade: okDegrade },
  };

  const md = [
    '# DSH G2 gap-only 失败批节点级拆分（事后诊断性敏感性分析）',
    '',
    `生成时间：${report.generatedAt.slice(0, 19).replace('T', ' ')} | 语料：88 run / ${rows.length} 条 context/forget | 模型调用 0 / DSH token 0 / 未接门控`,
    '',
    `**定位**：事后诊断性敏感性分析（非预注册）。原预注册协议（残余门失败即整批拒绝）与 STOP 判定保留在 \`g2-gap-only-split-20270101.{json,md}\`；本文件只回答「把 C2a/C3 的 ${failing.length} 个失败批按节点拆开」这一诊断问题，不构成对预注册判据的改判或重注册。`,
    '',
    '## 1. 节点级拆分口径',
    '',
    `- **起点**：同样的 plan 前节点级 \`gap <= ${GAP_PROTECT}\` 保护、同样的连续可遗忘段与 \`m × tombstoneChars\` 保守计费、同样的共享 \`amortizationGate(factor=${AMORTIZATION_FACTOR})\`。`,
    `- **失败批处理**：对残余门未过的 ${failing.length} 个批，不再整批拒绝；按 \`chars / tombstoneChars\` 升序（同值按 surface 顺序，与 \`lib/amortization.js\` 的 \`degradeToViableSubset\` 同序）逐个剔除可遗忘节点，直到完整拆分账目通过共享门；保留下来的可遗忘节点仍执行遗忘。`,
    `- **不使用 ground truth**：节点剔除顺序只依赖 chars 与墓碑成本，不查看 \`needed\` 标签，因此拆开后新增的误忘是真实代价，不是事后挑拣。`,
    '',
    '## 2. 总体对比（81 条 forget）',
    '',
    '| 指标 | 原整批拒绝（预注册） | 失败批按节点拆开（诊断） |',
    '|---|---:|---:|',
    `| 实际执行批 | ${baseline.appliedBatches} / ${baseline.batches}（拒绝 ${baseline.gateRejectedBatches}） | ${degraded.appliedBatches} / ${degraded.batches}（拒绝 ${degraded.gateRejectedBatches}） |`,
    `| 误忘 needed | ${baseline.falseForgetsFull} → ${baseline.falseForgetsSplit}（降 ${pct(baseline.falseForgetReduction)}） | ${degraded.falseForgetsFull} → ${degraded.falseForgetsSplit}（降 ${pct(degraded.falseForgetReduction)}） |`,
    `| 存活 needed / 召回 | ${baseline.savedNeeded} / ${pct(baseline.neededRecall)}（节点保护 ${baseline.protectedNeeded}） | ${degraded.savedNeeded} / ${pct(degraded.neededRecall)}（节点保护 ${degraded.protectedNeeded} + 门降级保留 ${degraded.degradedNeeded}） |`,
    `| 额外保留上下文 | ${num(baseline.extraContextChars)} chars（释放牺牲 ${pct(baseline.releaseSacrifice)}） | ${num(degraded.extraContextChars)} chars（释放牺牲 ${pct(degraded.releaseSacrifice)}） |`,
    `| C2a 字面口径 extra / 节点保护 needed | ${num(baseline.charsPerSavedNeeded)} | ${num(degraded.charsPerSavedNeeded)} |`,
    `| C2a 可比口径 extra / 全部存活 needed | ${num(baseline.costPerSurvivingNeeded)} | ${num(degraded.costPerSurvivingNeeded)} |`,
    `| 已执行批单位成本 | ${num(baseline.appliedCharsPerSavedNeeded)} | ${num(degraded.appliedCharsPerSavedNeeded)} |`,
    `| 拆分释放 / 重写（token 代理） | ${num(baseline.splitReleaseTokens)} / ${num(baseline.splitRewriteTokens)} | ${num(degraded.splitReleaseTokens)} / ${num(degraded.splitRewriteTokens)} |`,
    '',
    '### 与预注册门槛的对照（诊断，不改判）',
    '',
    '| 判据 | 门槛 | 节点拆分实测 | 结果 |',
    '|---|---|---:|---|',
    `| C1a 误忘降幅 | ≥75%（总体与留出） | ${pct(degraded.falseForgetReduction)}（留出 ${pct(holdout.falseForgetReduction)}） | ${checksDegrade.c1Reduction.pass ? 'PASS' : 'FAIL'} |`,
    `| C1b 存活 needed 召回 | ≥0.80（总体与留出） | ${pct(degraded.neededRecall)}（留出 ${pct(holdout.neededRecall)}） | ${checksDegrade.c1Recall.pass ? 'PASS' : 'FAIL'} |`,
    `| C2a 字面 | ≤3,000 chars/节点保护 needed | ${num(degraded.charsPerSavedNeeded)} | ${checksDegrade.c2aLiteral.pass ? 'PASS' : 'FAIL'} |`,
    `| C2a 可比 | ≤3,000 chars/全部存活 needed | ${num(degraded.costPerSurvivingNeeded)} | ${checksDegrade.c2aComparable.pass ? 'PASS' : 'FAIL'} |`,
    `| C2b 释放牺牲 | ≤50% | ${pct(degraded.releaseSacrifice)} | ${checksDegrade.c2bReleaseSacrifice.pass ? 'PASS' : 'FAIL'} |`,
    `| C3 诊断执行率 | 非独立通过率（构造性通过） | ${degradedFailingExecuted}/${failing.length} = ${pct(checksDegrade.c3DiagnosticExecution.value)} 批至少遗忘 1 节点 | 不作判据 |`,
    '',
    '## 3. 18 个失败批拆解明细',
    '',
    '| run / auditSeq | needed | 可遗忘节点 | 原 ratio | 原额外 chars | 原误忘 | 降级剔除节点 | 实际遗忘节点 | 段数 | 新 ratio | 新额外 chars | 新误忘 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...failing.map((r) => {
      const a = r.whole, b = r.degrade;
      return `| ${r.task} / ${r.arm} @${r.auditSeq} | ${a.neededNodes} | ${a.evictableNodes} | ${a.splitRatio.toFixed(2)} | ${num(a.extraContextChars)} | ${a.falseForgetsSplit} | ${b.degradedNodes} | ${b.evictedNodes} | ${b.executedRuns} | ${b.splitRatio == null ? '–' : b.splitRatio.toFixed(2)} | ${num(b.extraContextChars)} | ${b.falseForgetsSplit} |`;
    }),
    '',
    `失败批汇总：误忘 ${failWhole.falseForgetsFull} → ${failWhole.falseForgetsSplit}（整批拒绝）vs ${failDegrade.falseForgetsSplit}（节点拆分）；额外保留 ${num(failWhole.extraContextChars)} → ${num(failDegrade.extraContextChars)} chars；剔除 ${failDegrade.degradedNodes} 个低效率可遗忘节点后，${degradedFailingExecuted}/${failing.length} 批执行了部分遗忘（仅 ${failDegrade.evictedNodes} 个节点），${failing.length - degradedFailingExecuted} 批仍全部保留。`,
    '',
    `**为什么节点降级救不回多数失败批**：${failing.length} 批中有 ${failing.filter((r) => r.whole.splitRatio >= 1.6).length} 批原始 ratio 已在 1.6–2.0 区间，但拆分账目的重写成本含固定的 \`tailChars\`（合计 ${num(failing.reduce((a, r) => a + r.whole.tailChars, 0))} chars）与逐段 \`tombstoneChars\`（合计 ${num(failing.reduce((a, r) => a + r.whole.initialRunTombChars, 0))} chars）；逐个剔除低效率节点时，节省的字符不足以抵消固定重写成本，且剩余连续段数可能不降反升（每段仍需完整墓碑），故 ${failing.length - degradedFailingExecuted} 批最终剔除全部可遗忘节点仍无法过门。唯一成功的 T-006/F @10 原 ratio 1.9950（仅差 0.0050），剔除 5 个节点后以 2 段墓碑通过。`,
    '',
    `**单节点独立过门诊断**：若把每个可遗忘节点单独当作一次遗忘（自己承担 \`tombstoneChars + tailChars\`），18 批共 ${report.failingBatches.standaloneGateDiagnostic.passNodes} 个节点过门（最大单节点 release/rewrite 比值 ${report.failingBatches.standaloneGateDiagnostic.maxNodeRatio.toFixed(3)}，门槛 2.000）。固定尾段重写成本远高于单节点释放，说明瓶颈在摊销账目结构，不在节点拆分粒度。`,
    '',
    `未受影响的 ${okRows.length} 批：额外保留 ${num(okWhole.extraContextChars)} → ${num(okDegrade.extraContextChars)} chars，误忘 ${okWhole.falseForgetsSplit} → ${okDegrade.falseForgetsSplit}（应完全一致，用于验证拆分只作用于失败批）。`,
    '',
    '## 4. 诚实边界',
    '',
    '- C3「≥80% 通过率」在节点降级下按构造恒为可满足（不断剔除节点直到通过），因此不能把诊断执行率当作摊销兼容性的独立验证；判据效力只在原整批拒绝协议下成立。',
    '- 剔除顺序按 chars/墓碑成本，与 `needed` 无关；新增误忘表示「为了摊销兼容而放弃保护的 needed 节点」，是真实代价而非标签泄漏。',
    '- 本回放仍是多段墓碑替换的机制上界评估；DSH 当前压缩事务只替换单个连续 surface 区间，实现前需另行确认多段事务与缓存前缀语义。',
    '- 全部数字来自已有 88 run 的离线回算；零模型调用、零 DSH token、未接门控、未改执行器。',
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
    console.log(`failing=${failing.length} executed=${degradedFailingExecuted} ff=${baseline.falseForgetsSplit}->${degraded.falseForgetsSplit} extra=${num(baseline.extraContextChars)}->${num(degraded.extraContextChars)} c2aLiteral=${num(degraded.charsPerSavedNeeded)} c2aComparable=${num(degraded.costPerSurvivingNeeded)} c2b=${pct(degraded.releaseSacrifice)}`);
  }
}

main();
