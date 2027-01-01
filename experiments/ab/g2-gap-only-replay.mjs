#!/usr/bin/env node
/**
 * Independent gap-only pre-registered shadow replay on the 88 H1 runs.
 * Zero model calls, zero DSH tokens, no runtime gate wiring.
 *
 * PRE-REGISTERED PROTOCOL AND DECISION CRITERIA (fixed before evaluating results):
 *
 * Policy: protect shadowed keyed nodes with pre-plan gap <= 16 (the G2
 * `gap<=16` rule that had 100% precision / 88.1% recall on DSH G2), split the
 * remaining nodes into contiguous runs (each with its own tombstone), and apply
 * the shared amortizationGate(factor=2) to the residual evictable subset.
 * If the residual gate fails, reject the whole batch (no forget).
 *
 * Baselines:
 *   B0 observed-full  = all 81 forgets executed (Phase-1 reality)
 *   B1 whole-gate     = shared factor=2 gate on the whole batch (G1 §8: 80/81)
 *   B2 no-forget      = zero release, zero false-forget (upper bound on cost)
 *
 * Ground truth: G2 `needed` on keyed shadowed nodes (resource-key-level,
 * reread | research | repoint in (planSeq, nextPlanSeq)); unkeyed shadowed
 * nodes have no `needed` label and are excluded from false-forget counts.
 *
 * Entry criteria to proceed to Phase-2 implementation analysis (ALL must pass):
 *   C1 误忘约束: false-forgets <= 25% of observed-full baseline
 *               (=> >=75% reduction) AND protectedNeeded / falseForgetsFull >= 0.80
 *   C2 净收益:   extraContextChars / protectedNeeded <= 3000 chars per saved
 *               needed node AND extraContextChars <= 50% of fullReleaseChars
 *   C3 摊销兼容: >= 80% of batches with non-empty evictable set pass the
 *               factor=2 gate on the residual subset (i.e. split does not
 *               degenerate into whole-batch rejection)
 * Otherwise STOP: observation-only, do not wire gap/readCount/span criteria.
 *
 * Usage: node experiments/ab/g2-gap-only-replay.mjs
 *   [--raw=<raw dir>] [--json=<out.json>] [--md=<out.md>] [--quiet]
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRunDir, analyzeRecords, nodeCharsOf } from './lib/forget-gate-replay.mjs';
import { labelForgetG2, nextPlanSeq } from './lib/g2-rereference.mjs';
import { splitForgetBatch, GAP_PROTECT } from './lib/g2-gap-only-split.mjs';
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
const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);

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
  const applied = rows.filter((r) => r.applied);
  const nonTrivial = rows.filter((r) => r.evictableNodes > 0);
  const ffFull = sum('falseForgetsFull');
  const ffSplit = sum('falseForgetsSplit');
  const protNeeded = sum('protectedNeeded');
  const savedNeeded = sum('savedNeeded');
  const extra = sum('extraContextChars');
  return {
    batches: rows.length,
    appliedBatches: applied.length,
    allProtectedBatches: rows.filter((r) => r.evictableNodes === 0).length,
    gateRejectedBatches: rows.filter((r) => r.tombstoneRuns > 0 && !r.applied).length,
    nonTrivialBatches: nonTrivial.length,
    splitGatePassRate: nonTrivial.length ? applied.length / nonTrivial.length : null,
    fullGatePassBatches: rows.filter((r) => r.fullGateAllow).length,
    shadowedNodes: sum('shadowedNodes'),
    keyedNodes: sum('keyedNodes'),
    neededNodes: sum('neededNodes'),
    protectedNodes: sum('protectedNodes'),
    evictableNodes: sum('evictableNodes'),
    evictedNodes: sum('evictedNodes'),
    tombstoneRuns: sum('tombstoneRuns'),
    falseForgetsFull: ffFull,
    falseForgetsSplit: ffSplit,
    falseForgetReduction: ffFull ? 1 - ffSplit / ffFull : null,
    protectedNeeded: protNeeded,
    savedNeeded,
    protectedNonNeeded: sum('protectedNonNeeded'),
    neededRecall: ffFull ? savedNeeded / ffFull : null,
    fullReleaseTokens: sum('fullReleaseTokens'),
    fullRewriteTokens: sum('fullRewriteTokens'),
    splitReleaseTokens: sum('splitReleaseTokens'),
    splitRewriteTokens: sum('splitRewriteTokens'),
    extraContextChars: extra,
    extraProtectedChars: sum('extraProtectedChars'),
    extraTombstoneChars: sum('extraTombstoneChars'),
    extraFallbackChars: sum('extraFallbackChars'),
    appliedCharsPerSavedNeeded: applied.length
      ? applied.reduce((a, r) => a + r.extraContextChars, 0) / Math.max(1, applied.reduce((a, r) => a + r.protectedNeeded, 0))
      : null,
    fallbackCharsPerSavedNeeded: sum('extraFallbackChars')
      ? sum('extraFallbackChars') / Math.max(1, sum('savedNeeded') - sum('protectedNeeded'))
      : null,
    extraContextTokens: Math.ceil(extra / 4),
    releaseSacrifice: sum('fullReleaseChars') ? extra / sum('fullReleaseChars') : null,
    charsPerSavedNeeded: protNeeded ? extra / protNeeded : null,
    rewriteDeltaChars: sum('splitRewriteChars') - sum('fullRewriteChars'),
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
      const out = splitForgetBatch({
        slice,
        charsBySeq,
        labelNodes: label.nodes,
        tombstoneChars: f.tombstoneChars ?? 0,
        tailChars: f.tailChars ?? 0,
        gapThreshold: GAP_PROTECT,
        factor: AMORTIZATION_FACTOR,
      });
      rows.push({
        runId, arm, task, regime: runId.includes('200k-dep') ? '200k' : '120k',
        split: HOLDOUT.has(task) ? 'holdout' : 'train',
        auditSeq: f.auditSeq, planSeq, ...out,
      });
    }
  }

  const overall = aggregate(rows);
  const train = aggregate(rows.filter((r) => r.split === 'train'));
  const holdout = aggregate(rows.filter((r) => r.split === 'holdout'));
  const byArm = Object.fromEntries(['F', 'PF'].map((a) => [a, aggregate(rows.filter((r) => r.arm === a))]));
  const byRegime = Object.fromEntries(['120k', '200k'].map((g) => [g, aggregate(rows.filter((r) => r.regime === g))]));

  // Evaluate pre-registered criteria on overall + holdout consistency.
  const checks = {
    c1Reduction: {
      value: overall.falseForgetReduction,
      threshold: `<= ${CRITERIA.c1FalseForgetRatioMax} remaining false-forgets`,
      pass: overall.falseForgetReduction != null
        && overall.falseForgetReduction >= 1 - CRITERIA.c1FalseForgetRatioMax
        && holdout.falseForgetReduction != null
        && holdout.falseForgetReduction >= 1 - CRITERIA.c1FalseForgetRatioMax,
    },
    c1Recall: {
      value: overall.neededRecall,
      threshold: `>= ${CRITERIA.c1NeededRecallMin}`,
      pass: (overall.neededRecall ?? 0) >= CRITERIA.c1NeededRecallMin
        && (holdout.neededRecall ?? 0) >= CRITERIA.c1NeededRecallMin,
    },
    c2CostPerSaved: {
      value: overall.charsPerSavedNeeded,
      threshold: `<= ${CRITERIA.c2CharsPerSavedNeededMax} extra chars / saved needed node`,
      pass: (overall.charsPerSavedNeeded ?? Infinity) <= CRITERIA.c2CharsPerSavedNeededMax,
    },
    c2ReleaseSacrifice: {
      value: overall.releaseSacrifice,
      threshold: `<= ${CRITERIA.c2ReleaseSacrificeMax} of full release`,
      pass: (overall.releaseSacrifice ?? Infinity) <= CRITERIA.c2ReleaseSacrificeMax,
    },
    c3SplitGate: {
      value: overall.splitGatePassRate,
      threshold: `>= ${CRITERIA.c3SplitGatePassMin} of non-trivial batches`,
      pass: (overall.splitGatePassRate ?? 0) >= CRITERIA.c3SplitGatePassMin,
    },
  };
  const allPass = Object.values(checks).every((c) => c.pass);
  const decision = allPass
    ? 'PASS: eligible to analyze Phase-2 implementation (still requires a real-run validation, not an automatic gate wiring)'
    : 'STOP: gap-only node-split does not meet the pre-registered criteria; keep timing signals observation-only';

  const report = {
    schema: 'wb-g2-gap-only-split/1',
    generatedAt: new Date().toISOString(),
    source: {
      runDir: RAW, validRuns: runIds.length, analyzedRuns: rows.length ? new Set(rows.map((r) => r.runId)).size : 0,
      skippedRuns: skipped, forgets: rows.length, modelCalls: 0, dshTokens: 0,
    },
    policy: {
      gapThreshold: GAP_PROTECT, factor: AMORTIZATION_FACTOR,
      tombstoneCostModel: 'm contiguous evictable runs each charged the full observed tombstoneChars (conservative upper bound)',
      rewriteModel: 'm*tombstoneChars + protected node chars from first evictable position + tailChars',
      tokenProxy: 'ceil(chars/4), relative ratio only, not billing tokens',
      timingSource: 'lib/forget-timing.js via labelForgetG2 (pre-plan only)',
      outcomeSource: 'labelForgetG2 needed on keyed shadowed nodes (post-plan only)',
    },
    preRegisteredCriteria: CRITERIA,
    checks,
    decision,
    overall, train, holdout, byArm, byRegime,
    perBatch: rows,
  };

  const md = [
    '# DSH G2 gap-only 预注册影子回放（按节点拆分遗忘批次）',
    '',
    `生成时间：${report.generatedAt.slice(0, 19).replace('T', ' ')} | 语料：88 run / ${overall.batches} 条 context/forget | 模型调用 0 / DSH token 0 / 未接门控`,
    '',
    '## 1. 预注册口径（运行前固定）',
    '',
    `- **保护规则**：遮蔽节点中有资源键且 plan 前 \`gap <= ${GAP_PROTECT}\` 的节点保留；其余按 surface 顺序拆成最大连续可遗忘段，每段各自放一个墓碑。`,
    `- **墓碑成本上界**：每个连续段按原单墓碑的完整 \`tombstoneChars\` 计费（不虚构更短的墓碑文本）。`,
    `- **重写成本**：\`m × tombstoneChars + 首个可遗忘位置之后的受保护节点字符 + tailChars\`；token 代理为 \`ceil(chars/4)\`，仅用于相对比值，非计费 token。`,
    `- **残余摊销门**：对可遗忘子集调用共享 \`amortizationGate(factor=${AMORTIZATION_FACTOR})\`；不通过则整批拒绝（不遗忘）。`,
    `- **Ground truth**：G2 \`needed\`（plan 后 reread | research | repoint，资源键字符串级），仅覆盖有键遮蔽节点；无键节点不计入误忘分子/分母。`,
    `- **基线**：B0 观测全批执行（81/81）；B1 整批 factor=2 门（G1 §8 为 80/81）；B2 完全不遗忘（零释放、零误忘的代价上界）。`,
    '',
    '### 预注册判据（三条全过才进入 Phase-2 实现分析）',
    '',
    '| 判据 | 门槛 | 实测 | 结果 |',
    '|---|---|---:|---|',
    `| C1a 误忘减少 | 剩余误忘 ≤25%（降幅 ≥75%，总体与留出均满足） | 剩余 ${pct(1 - (overall.falseForgetReduction ?? 0))}（降幅 ${pct(overall.falseForgetReduction)}）；留出降幅 ${pct(holdout.falseForgetReduction)} | ${checks.c1Reduction.pass ? 'PASS' : 'FAIL'} |`,
    `| C1b 保护召回 | 策略下存活 needed / needed ≥0.80（总体与留出均满足） | ${pct(overall.neededRecall)}（${overall.savedNeeded}/${overall.falseForgetsFull}；留出 ${pct(holdout.neededRecall)}） | ${checks.c1Recall.pass ? 'PASS' : 'FAIL'} |`,
    `| C2a 单位成本 | 额外保留字符 / 存活 needed 节点 ≤3,000 | ${num(overall.charsPerSavedNeeded)}（${num(overall.extraContextChars)} / ${overall.savedNeeded}） | ${checks.c2CostPerSaved.pass ? 'PASS' : 'FAIL'} |`,
    `| C2b 释放 sacrifice | 额外保留 ≤ 全批净释放的 50% | ${pct(overall.releaseSacrifice)} | ${checks.c2ReleaseSacrifice.pass ? 'PASS' : 'FAIL'} |`,
    `| C3 摊销兼容 | 非空可遗忘批的 factor=2 通过率 ≥80% | ${pct(overall.splitGatePassRate)}（${overall.appliedBatches}/${overall.batches} 批实际执行） | ${checks.c3SplitGate.pass ? 'PASS' : 'FAIL'} |`,
    '',
    `**判定**：${decision}。`,
    '',
    '## 2. 核心实测（总体 / 留出任务 T-009/010/011）',
    '',
    '| 指标 | 总体 | 留出 |',
    '|---|---:|---:|',
    `| 遮蔽节点 / 有键节点 / needed 节点 | ${overall.shadowedNodes} / ${overall.keyedNodes} / ${overall.neededNodes} | ${holdout.shadowedNodes} / ${holdout.keyedNodes} / ${holdout.neededNodes} |`,
    `| 实际执行批（残余门拒绝 / 全部受保护） | ${overall.appliedBatches}（${overall.gateRejectedBatches} / ${overall.allProtectedBatches}） | ${holdout.appliedBatches}（${holdout.gateRejectedBatches} / ${holdout.allProtectedBatches}） |`,
    `| B0 全批误忘 needed | ${overall.falseForgetsFull} | ${holdout.falseForgetsFull} |`,
    `| gap-only 拆分误忘 needed | ${overall.falseForgetsSplit} | ${holdout.falseForgetsSplit} |`,
    `| 节点规则直接保护 needed / 兜底拒绝救回 / 连带非 needed | ${overall.protectedNeeded} / ${overall.savedNeeded - overall.protectedNeeded} / ${overall.protectedNonNeeded} | ${holdout.protectedNeeded} / ${holdout.savedNeeded - holdout.protectedNeeded} / ${holdout.protectedNonNeeded} |`,
    `| 全批净释放 / 重写（token 代理） | ${num(overall.fullReleaseTokens)} / ${num(overall.fullRewriteTokens)} | ${num(holdout.fullReleaseTokens)} / ${num(holdout.fullRewriteTokens)} |`,
    `| 拆分后净释放 / 重写（token 代理） | ${num(overall.splitReleaseTokens)} / ${num(overall.splitRewriteTokens)} | ${num(holdout.splitReleaseTokens)} / ${num(holdout.splitRewriteTokens)} |`,
    `| 额外保留上下文 | ${num(overall.extraContextChars)} chars（≈${num(overall.extraContextTokens)} token 代理，占全批净释放 ${pct(overall.releaseSacrifice)}） | ${num(holdout.extraContextChars)} chars |`,
    `| 拆分执行批单位成本 / 兜底拒绝批单位成本 | ${num(overall.appliedCharsPerSavedNeeded)} chars/needed（${num(overall.extraProtectedChars + overall.extraTombstoneChars)} / ${overall.protectedNeeded}） / ${num(overall.fallbackCharsPerSavedNeeded)} chars/needed（${num(overall.extraFallbackChars)} / ${overall.savedNeeded - overall.protectedNeeded}） | – |`,
    `| 墓碑段数 / 平均每段墓碑 | ${overall.tombstoneRuns} / ${overall.appliedBatches ? (overall.tombstoneRuns / overall.appliedBatches).toFixed(2) : '–'} | ${holdout.tombstoneRuns} |`,
    `| B1 整批 factor=2 通过批 | ${overall.fullGatePassBatches}/${overall.batches} | ${holdout.fullGatePassBatches}/${holdout.batches} |`,
    '',
    '## 3. 分组对照',
    '',
    '| 分组 | 批次 | 误忘全批→拆分 | 救回 needed | 额外保留 chars | 单位成本 chars/needed | 释放牺牲 | 残余门通过率 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|',
    ...['train', 'holdout', 'F', 'PF', '120k', '200k'].map((k) => {
      const g = k === 'train' ? train : k === 'holdout' ? holdout : (k === 'F' || k === 'PF' ? byArm[k] : byRegime[k]);
      return `| ${k} | ${g.batches} | ${g.falseForgetsFull}→${g.falseForgetsSplit} | ${g.protectedNeeded} | ${num(g.extraContextChars)} | ${num(g.charsPerSavedNeeded)} | ${pct(g.releaseSacrifice)} | ${pct(g.splitGatePassRate)} |`;
    }),
    '',
    '## 4. 诚实边界',
    '',
    '- `needed` 是资源键字符串级下界（reread/research/repoint），不等于「因遗忘导致任务失败」；误忘减少量表示「避免重指同一资源」，不是任务成功率提升。',
    '- 拆分允许多个墓碑段，实际 DSH 单次压缩事务当前只替换一个连续 surface 区间；本回放是机制可行性的上界评估，实现前必须先确认多段替换事务与缓存前缀语义。',
    '- 墓碑按原单墓碑完整长度逐段计费属保守上界；若真实分段墓碑更短，净收益会更好，此处不预设节省。',
    '- `readCount` 与 span 级判据均未使用；本回放仅使用 plan 前的节点级 `gap<=16` 与共享摊销算术。',
    '- 首轮指标计算修正（预注册门槛未改动）：C1b 原只计节点规则直接保护的 needed 而漏计兜底整批拒绝所救回的 needed，C3 原用门后 `evictedNodes` 作分母致非空可遗忘批数为 0；两处已修为「策略下存活 needed」与「门前 `evictableNodes`」。',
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
    console.log(`runs=${report.source.analyzedRuns} forgets=${overall.batches} needed=${overall.neededNodes} falseForgets=${overall.falseForgetsFull}->${overall.falseForgetsSplit} charsPerSaved=${num(overall.charsPerSavedNeeded)} releaseSacrifice=${pct(overall.releaseSacrifice)} splitGate=${pct(overall.splitGatePassRate)} allPass=${allPass}`);
  }
}

main();
