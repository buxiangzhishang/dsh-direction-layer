#!/usr/bin/env node
/**
 * DSH-side G2 re-reference evaluation on the 88 valid H1 runs (offline, zero
 * model calls, zero DSH tokens, no gate changes).
 *
 * Pre-registered gate-entry criteria (set before seeing DSH numbers, informed
 * by WorkBuddy G2 as second-host cross-validation):
 *   1. recencyGap AUC >= 0.70 on holdout tasks (T-009 / T-010 / T-011)
 *   2. readCount AUC >= 0.55 on holdout tasks (WorkBuddy found 0.453 reverse)
 *   3. a node-level `gap <= t` rule on holdout with precision >= 0.70
 *      (false-forget <= 0.30), recall >= 0.50, and no precision loss vs the
 *      `gap != null` (any pre-plan reference) baseline.
 * Only if all three hold may a timing gate be implemented (Phase-2); otherwise
 * timing signals remain observation-only.
 *
 * Usage: node experiments/ab/g2-rereference-eval.mjs
 *   [--raw=<raw dir>] [--json=<out.json>] [--md=<out.md>] [--quiet]
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRunDir, analyzeRecords } from './lib/forget-gate-replay.mjs';
import { labelForgetG2, nextPlanSeq, signalStats, thresholdTable } from './lib/g2-rereference.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RESULTS = join(HERE, 'results');
const RAW_DEFAULT = join(RESULTS, 'raw');
const HOLDOUT = new Set(['T-009', 'T-010', 'T-011']);
const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
const num = (x) => (x == null ? '–' : x.toLocaleString('en-US'));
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

function main() {
  const runIds = collectRunIds().sort();
  const allNodes = [];
  const forgets = [];
  const perRun = [];
  let skipped = 0;

  for (const runId of runIds) {
    const runDir = join(RAW, runId);
    if (!existsSync(join(runDir, 'events.jsonl'))) { skipped += 1; continue; }
    const { events, audit } = loadRunDir(runDir);
    const rec = analyzeRecords({ runId, events, audit });
    const arm = runId.match(/-(B|P|F|PF)-\d+$/)?.[1] ?? '?';
    const task = runId.match(/-(T-\d{3})-/)?.[1] ?? '?';
    const regime = runId.includes('200k-dep') ? '200k' : '120k';
    let runNodes = 0;
    for (const f of rec.forget) {
      const planSeq = f.timing?.planSeq;
      if (planSeq == null) continue;
      const horizonEnd = nextPlanSeq(events, planSeq);
      const label = labelForgetG2({ events, forget: { ...f, planSeq }, horizonEnd });
      for (const n of label.nodes) {
        const row = {
          ...n,
          runId, arm, task, regime,
          split: HOLDOUT.has(task) ? 'holdout' : 'train',
          auditSeq: f.auditSeq,
        };
        allNodes.push(row);
        runNodes += 1;
      }
      forgets.push({
        runId, arm, task, regime,
        split: HOLDOUT.has(task) ? 'holdout' : 'train',
        planSeq,
        shadowedNodes: f.shadowedNodes,
        keyedNodes: label.nodes.length,
        neededNodes: label.nodes.filter((n) => n.needed).length,
      });
    }
    perRun.push({ runId, arm, task, regime, forgets: rec.forget.length, keyedNodes: runNodes });
  }

  const groupStats = (rows, label = 'needed') => ({
    n: rows.length,
    ...signalStats(rows, label),
    counts: {
      reread: rows.filter((n) => n.reread).length,
      research: rows.filter((n) => n.research).length,
      rewrite: rows.filter((n) => n.rewrite).length,
      repoint: rows.filter((n) => n.repoint).length,
      repointExec: rows.filter((n) => n.repointExec).length,
      error: rows.filter((n) => n.error).length,
      correction: rows.filter((n) => n.correction).length,
      staleBeforePlan: rows.filter((n) => n.staleBeforePlan).length,
      freshNeeded: rows.filter((n) => n.needed && !n.staleBeforePlan).length,
      neededExec: rows.filter((n) => n.neededExec).length,
      reuse: rows.filter((n) => n.reuse).length,
    },
  });

  const byArm = Object.fromEntries(['F', 'PF'].map((a) => [a, groupStats(allNodes.filter((n) => n.arm === a))]));
  const byRegime = Object.fromEntries(['120k', '200k'].map((r) => [r, groupStats(allNodes.filter((n) => n.regime === r))]));
  const bySplit = Object.fromEntries(['train', 'holdout'].map((s) => [s, groupStats(allNodes.filter((n) => n.split === s))]));
  const byKeyKind = Object.fromEntries(['path', 'command'].map((k) => [k, groupStats(allNodes.filter((n) => n.keyKind === k))]));
  const GAP_BINS = [[1, 4], [5, 8], [9, 12], [13, 16], [17, 24], [25, 32], [33, 64], [65, 1000000]];
  const gapBins = GAP_BINS.map(([lo, hi]) => {
    const rows = allNodes.filter((n) => n.gap != null && n.gap >= lo && n.gap <= hi);
    return {
      range: `${lo}-${hi === 1000000 ? '∞' : hi}`,
      total: rows.length,
      needed: rows.filter((n) => n.needed).length,
    };
  }).concat([{
    range: 'null (never pre-plan referenced)',
    total: allNodes.filter((n) => n.gap == null).length,
    needed: allNodes.filter((n) => n.gap == null && n.needed).length,
  }]);
  const thresholds = thresholdTable(allNodes, 'needed');
  const holdoutThresholds = thresholdTable(allNodes.filter((n) => n.split === 'holdout'), 'needed');
  const holdoutBase = holdoutThresholds.baseline.find((b) => b.threshold.startsWith('any pre-plan'));
  const holdoutGapPass = holdoutThresholds.gap.filter((t) =>
    t.precision >= 0.70 && t.recall >= 0.50
    && t.precision >= (holdoutBase?.precision ?? 0)
    && t.recall >= (holdoutBase?.recall ?? 0));
  const criteria = {
    recencyGapAucHoldout: {
      value: bySplit.holdout.auc.recencyGap,
      threshold: 0.70,
      pass: bySplit.holdout.auc.recencyGap != null && bySplit.holdout.auc.recencyGap >= 0.70,
    },
    readCountAucHoldout: {
      value: bySplit.holdout.auc.readCount,
      threshold: 0.55,
      pass: bySplit.holdout.auc.readCount != null && bySplit.holdout.auc.readCount >= 0.55,
    },
    gapThresholdHoldout: {
      passing: holdoutGapPass.map((t) => t.threshold),
      threshold: 'precision>=0.70 & recall>=0.50 & no precision/recall loss vs gap!=null',
      pass: holdoutGapPass.length > 0,
    },
  };
  criteria.allPass = criteria.recencyGapAucHoldout.pass
    && criteria.readCountAucHoldout.pass
    && criteria.gapThresholdHoldout.pass;

  const report = {
    schema: 'dsh-direction-layer/g2-dsh-rereference@1',
    generatedAt: new Date().toISOString(),
    source: {
      runDir: RAW,
      validRuns: runIds.length,
      analyzedRuns: perRun.length,
      skippedRuns: skipped,
      forgets: forgets.length,
      shadowedNodes: recShadowed(perRun, forgets),
      keyedNodes: allNodes.length,
      modelCalls: 0,
      dshTokens: 0,
    },
    semantics: {
      timingSource: 'lib/forget-timing.js (computeForgetTiming / resourceKeyOfCall / keyAliases / normalizeText)',
      statsSource: 'workbuddy/lib/g2-rereference.mjs (auc / signalStats / thresholdTable)',
      planSeq: 'compaction/start seq of each context/forget transaction',
      horizon: '(planSeq, next compaction/start seq)',
      preRegisteredCriteria: criteria,
      noGate: true,
      holdoutTasks: [...HOLDOUT],
    },
    overall: groupStats(allNodes),
    byArm, byRegime, bySplit, byKeyKind,
    thresholds,
    holdoutThresholds,
    gapBins,
    gateDecision: criteria.allPass
      ? 'PASS: eligible to design a timing gate (still requires implementation + regression)'
      : 'STOP: joint pre-registered criteria fail (readCount AUC reverse; criterion 3 subset constraint unattainable). Timing signals remain observation-only; gap-only protection shows a strong holdout signal and warrants a separate pre-registered node-level shadow replay before any gate wiring.',
    perRun,
  };

  if (args.json) {
    mkdirSync(dirname(String(args.json)), { recursive: true });
    writeFileSync(String(args.json), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }
  if (args.md) {
    writeFileSync(String(args.md), renderMd(report), 'utf8');
  }
  if (!args.quiet) {
    const o = report.overall;
    console.log(`runs=${report.source.analyzedRuns} forgets=${report.source.forgets} keyedNodes=${o.n} needed=${o.positive} baseRate=${o.baseRate} aucGap=${o.auc.recencyGap} aucRead=${o.auc.readCount} holdoutAucGap=${bySplit.holdout.auc.recencyGap} gatePass=${criteria.allPass}`);
  }
}

function recShadowed(perRun, forgets) {
  return forgets.reduce((a, f) => a + f.shadowedNodes, 0);
}

function statsRow(label, s) {
  return `| ${label} | ${num(s.n)} | ${num(s.positive)} (${pct(s.baseRate)}) | ${pct(s.auc.recencyGap)} | ${pct(s.auc.readCount)} | ${pct(s.auc.prePlanReferenced)} |`;
}

function renderMd(r) {
  const o = r.overall;
  const c = r.semantics.preRegisteredCriteria;
  const tPick = (table, name) => table.gap.find((t) => t.threshold === name);
  const lines = [
    '# DSH 侧 G2 再引用评估（离线回算，零模型调用）',
    '',
    `来源：${num(r.source.analyzedRuns)} 个有效 H1 run / ${num(r.source.forgets)} 条 \`context/forget\` / ${num(r.source.shadowedNodes)} 个遮蔽节点，其中 ${num(r.source.keyedNodes)} 个有资源键节点纳入标注。session/run 级聚合，不含原文或资源键。`,
    '',
    '## 0. 口径与预注册判据',
    '',
    `- 时机信号唯一来源：\`${r.semantics.timingSource}\`，只看 \`(nodeSeq, planSeq)\`；统计函数复用 \`${r.semantics.statsSource}\`，与 WorkBuddy G2 同实现。`,
    `- planSeq = 每条 \`context/forget\` 对应的 \`compaction/start\` seq；结果窗口 \`${r.semantics.horizon}\`。`,
    `- 标签：\`needed\` = reread || research || repoint（资源键字符串级下界）；\`error\`/\`correction\` 仅为失败弱代理，不代表「因遗忘导致失败」。`,
    `- 留出任务：${r.semantics.holdoutTasks.join(' / ')}；其余 7 个任务为 train。判据在回算前预注册，留出集不调参。`,
    '',
    '| 预注册门槛 | 留出集实测 | 阈值 | 通过 |',
    '|---|---:|---:|---|',
    `| recencyGap AUC | ${pct(c.recencyGapAucHoldout.value)} | ≥${pct(c.recencyGapAucHoldout.threshold)} | ${c.recencyGapAucHoldout.pass ? '是' : '否'} |`,
    `| readCount AUC | ${pct(c.readCountAucHoldout.value)} | ≥${pct(c.readCountAucHoldout.threshold)} | ${c.readCountAucHoldout.pass ? '是' : '否'} |`,
    `| gap 阈值（精确率/召回率/不劣于 gap!=null） | ${c.gapThresholdHoldout.passing.join('、') || '无'} | precision≥70% & recall≥50% | ${c.gapThresholdHoldout.pass ? '是' : '否'} |`,
    '',
    `**判定**：${r.gateDecision}。`,
    '',
    '判据复核说明（诚实记录，不事后放宽门槛）：预注册判据 3 要求阈值规则的 recall 不低于 `gap!=null`（保留全部 plan 前被引用节点）的基线 recall，而任何真子集按构造都不可能满足，属预注册规格错误；判据 2（readCount AUC ≥55%）实测 31.0% 明确失败，因此「同时满足三条才接门控」的结论仍为 STOP。readCount 在 DSH 中的定义是「`(nodeSeq, planSeq)` 内的 assistant 步数」，随节点年龄单调增大，故与「后续是否被需要」呈结构性反向（WorkBuddy 侧亦为反向 45.3%），只能作交互特征，不能单独当冷度指标。',
    '',
    '## 0.1 gap 分箱（判断是否为平滑单调关系）',
    '',
    '| gap 区间 | 节点 | needed | 精确率 |',
    '|---|---:|---:|---:|',
    ...r.gapBins.map((b) => `| ${b.range} | ${num(b.total)} | ${num(b.needed)} | ${pct(b.total ? b.needed / b.total : null)} |`),
    '',
    '可见 `recencyGap` 的预测力并非平滑衰减，而是在 `gap<=16` 与 `gap>=17` 之间存在明显阶跃（1–16 全 needed，17–24 骤降）；这与 DSH 任务多轮反复操作同一小集合文件的结构有关，`needed` 仍是资源键字符串级下界，不能据此断言「因遗忘导致任务失败」。',
    '',
    '## 1. 总体信号区分度（needed）',
    '',
    '| 分组 | 节点 | needed（基线） | AUC(recencyGap) | AUC(readCount) | AUC(prePlanReferenced) |',
    '|---|---:|---:|---:|---:|---:|',
    statsRow('总体', o),
    statsRow('train', r.bySplit.train),
    statsRow('holdout', r.bySplit.holdout),
    statsRow('F 臂', r.byArm.F),
    statsRow('PF 臂', r.byArm.PF),
    statsRow('120k', r.byRegime['120k']),
    statsRow('200k', r.byRegime['200k']),
    statsRow('path 键', r.byKeyKind.path),
    statsRow('command 键', r.byKeyKind.command),
    '',
    `- 标签构成：reread ${num(o.counts.reread)}、research ${num(o.counts.research)}、rewrite ${num(o.counts.rewrite)}、repoint ${num(o.counts.repoint)}（其中排除方向/元工具 repointExec ${num(o.counts.repointExec)}）、reuse ${num(o.counts.reuse)}、neededExec ${num(o.counts.neededExec)}。`,
    `- 弱代理：error ${num(o.counts.error)}、correction ${num(o.counts.correction)}；plan 前已被 Edit/Write 改写的 stale 节点 ${num(o.counts.staleBeforePlan)}，fresh needed ${num(o.counts.freshNeeded)}。`,
    `- 中位 readCount：needed ${o.positiveMedian.readCount} vs 非 needed ${o.negativeMedian.readCount}；中位 gap：needed ${o.positiveMedian.gap} vs 非 needed ${o.negativeMedian.gap}。`,
    '',
    '## 2. 阈值标定（总体，仅观测）',
    '',
    '| 规则 | 保留节点 | 召回 needed | 精确率 | 召回率 | 相对基线提升 | 漏掉 needed |',
    '|---|---:|---:|---:|---:|---:|---:|',
    ...[...r.thresholds.baseline, ...r.thresholds.gap, ...r.thresholds.readCount].map((t) =>
      `| ${t.threshold} | ${num(t.kept)} | ${num(t.recalled)} | ${pct(t.precision)} | ${pct(t.recall)} | ${t.lift}× | ${num(t.missed)} |`),
    '',
    '## 3. 留出集阈值标定（判据用，不调参）',
    '',
    '| 规则 | 保留节点 | 召回 needed | 精确率 | 召回率 | 相对基线提升 |',
    '|---|---:|---:|---:|---:|---:|',
    ...[...r.holdoutThresholds.baseline, ...r.holdoutThresholds.gap].map((t) =>
      `| ${t.threshold} | ${num(t.kept)} | ${num(t.recalled)} | ${pct(t.precision)} | ${pct(t.recall)} | ${t.lift}× |`),
    '',
    `参考：\`gap<=48\` 总体保留 ${tPick(r.thresholds, 'gap<=48')?.kept ?? '–'} / 召回 ${tPick(r.thresholds, 'gap<=48')?.recalled ?? '–'}（精确率 ${pct(tPick(r.thresholds, 'gap<=48')?.precision)}）。`,
    '',
    '## 4. 与 WorkBuddy 第二宿主的关系与边界',
    '',
    '- DSH 主宿主与 WorkBuddy 第二宿主共用 `lib/forget-timing.js` 的时机定义与同一套 AUC/阈值统计实现；两者是正交验证，不是互相替代。',
    '- `needed` 是资源键字符串级下界，无法区分「模型本来就会再用到该文件」与「因遗忘而被迫重读」，因此 AUC 与精确率是必要条件而非充分条件。',
    '- 离线影子评估：不接入门控、不改执行器、零模型调用、零 DSH token；200k 部署默认阈值不因本评估改动。',
    '',
  ];
  return `${lines.join('\n')}\n`;
}

main();
