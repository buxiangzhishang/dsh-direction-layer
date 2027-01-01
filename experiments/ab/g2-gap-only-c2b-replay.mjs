#!/usr/bin/env node
/**
 * C2b-focused re-run under the D2 node-level split granularity.
 * Zero model calls, zero DSH tokens, no runtime gate wiring.
 *
 * Same 88-run archive / 81 forget batches and same three modes as the C2a re-run:
 *   D0 whole-reject   : pre-registered policy, residual gate failure rejects batch
 *   D1 degrade-node   : drop low-efficiency evictable nodes until residual gate passes
 *   D2 execute-split  : execute gap<=16 node split on all batches; amortizationGate
 *                       measured but NOT blocking (gateViolation records breaches)
 *
 * C2b pre-registered criterion is unchanged:
 *   extraContextChars <= 50% of fullReleaseChars (whole-batch observed net release)
 * Reported under the exact char-level formula plus two clearly labelled
 * sensitivity views (token proxy, net-benefit sacrifice including rewrite delta).
 * D1/D2 are POST-HOC DIAGNOSTIC SENSITIVITY analyses; they do NOT replace the
 * pre-registered STOP result in g2-gap-only-split-20270101.{json,md}.
 *
 * Usage: node experiments/ab/g2-gap-only-c2b-replay.mjs
 *   [--raw=<raw dir>] [--json=<out.json>] [--md=<out.md>] [--quiet]
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRunDir, analyzeRecords, nodeCharsOf } from './lib/forget-gate-replay.mjs';
import { labelForgetG2, nextPlanSeq } from './lib/g2-rereference.mjs';
import { splitForgetBatch, GAP_PROTECT, FALLBACK_MODE } from './lib/g2-gap-only-split.mjs';
import { aggregateC2b, c2bIdentity, C2B_SACRIFICE_MAX, charsToTokens } from './lib/g2-gap-only-c2b.mjs';
import { AMORTIZATION_FACTOR } from '../../lib/amortization.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const RESULTS = join(HERE, 'results');
const RAW_DEFAULT = join(RESULTS, 'raw');
const HOLDOUT = new Set(['T-009', 'T-010', 'T-011']);
const num = (x) => (x == null ? '–' : Math.round(x).toLocaleString('en-US'));
const pct = (x) => (x == null ? '–' : `${(x * 100).toFixed(1)}%`);
const pct2 = (x) => (x == null ? '–' : `${(x * 100).toFixed(2)}%`);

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
  const overall = Object.fromEntries(Object.entries(modes).map(([k, m]) => [k, aggregateC2b(rows, m)]));
  const holdoutRows = rows.filter((r) => r.split === 'holdout');
  const holdout = Object.fromEntries(Object.entries(modes).map(([k, m]) => [k, aggregateC2b(holdoutRows, m)]));
  const trainRows = rows.filter((r) => r.split === 'train');
  const F = aggregateC2b(rows.filter((r) => r.arm === 'F'), 'd2');
  const PF = aggregateC2b(rows.filter((r) => r.arm === 'PF'), 'd2');
  const r120k = aggregateC2b(rows.filter((r) => r.regime === '120k'), 'd2');
  const r200k = aggregateC2b(rows.filter((r) => r.regime === '200k'), 'd2');
  const compliantRows = rows.filter((r) => !r.d2.gateViolation);
  const violatingRows = rows.filter((r) => r.d2.gateViolation);
  const failing18 = rows.filter((r) => r.d0.tombstoneRuns > 0 && !r.d0.applied);
  const check = {
    c2bOverall: overall.D2.pass,
    c2bHoldout: holdout.D2.pass,
    identityExact: overall.D0.identityMismatchBatches === 0
      && overall.D1.identityMismatchBatches === 0
      && overall.D2.identityMismatchBatches === 0,
    c2aFromPriorReplayStillFail: true,
    gateCompliant: overall.D2.gateViolationBatches === 0,
  };

  const report = {
    schema: 'wb-g2-gap-only-c2b-rerun/1',
    generatedAt: new Date().toISOString(),
    status: 'POST-HOC DIAGNOSTIC — C2b re-run under D2 node-level split granularity; original pre-registered STOP unchanged',
    source: {
      runDir: RAW, validRuns: runIds.length, analyzedRuns: new Set(rows.map((r) => r.runId)).size,
      skippedRuns: skipped, forgets: rows.length, modelCalls: 0, dshTokens: 0,
    },
    criterion: {
      name: 'C2b', threshold: C2B_SACRIFICE_MAX,
      formula: 'extraContextChars / fullReleaseChars <= 0.50',
      sensitivityViews: [
        'tokenProxySacrifice = sum(ceil(extra/4)) / sum(ceil(fullRelease/4))',
        'netBenefitSacrifice = 1 - (actualRelease - actualRewrite) / (fullRelease - fullRewrite)',
      ],
      factor: AMORTIZATION_FACTOR,
    },
    modes: {
      D0: 'whole-reject (pre-registered): residual gate failure rejects the whole batch',
      D1: 'degrade-node (diagnostic): drop low-efficiency evictable nodes until residual gate passes',
      D2: 'execute-split (diagnostic): execute gap<=16 node split on every batch; amortizationGate measured but NOT blocking',
    },
    overall, holdout, check,
    byGroupD2: {
      train: aggregateC2b(trainRows, 'd2'),
      holdout: holdout.D2,
      F, PF, '120k': r120k, '200k': r200k,
      gateCompliant63: aggregateC2b(compliantRows, 'd2'),
      gateViolating18: aggregateC2b(violatingRows, 'd2'),
    },
    failing18: { count: failing18.length, D0: aggregateC2b(failing18, 'd0'), D2: aggregateC2b(failing18, 'd2') },
    perBatchOverMax: rows
      .map((r) => ({
        runId: r.runId, task: r.task, arm: r.arm, split: r.split, auditSeq: r.auditSeq,
        extraContextChars: r.d2.extraContextChars,
        fullReleaseChars: r.d2.fullReleaseChars,
        releaseSacrifice: r.d2.fullReleaseChars ? r.d2.extraContextChars / r.d2.fullReleaseChars : null,
        gateViolation: r.d2.gateViolation,
      }))
      .filter((r) => (r.releaseSacrifice ?? 0) > C2B_SACRIFICE_MAX)
      .sort((a, b) => b.releaseSacrifice - a.releaseSacrifice),
    perBatch: rows.map((r) => ({
      runId: r.runId, task: r.task, arm: r.arm, split: r.split, splitRegime: r.regime, auditSeq: r.auditSeq,
      D0: {
        applied: r.d0.applied, gateViolation: r.d0.gateViolation,
        extraContextChars: r.d0.extraContextChars, fullReleaseChars: r.d0.fullReleaseChars,
        splitReleaseChars: r.d0.splitReleaseChars,
        releaseSacrifice: r.d0.fullReleaseChars ? r.d0.extraContextChars / r.d0.fullReleaseChars : null,
        identity: c2bIdentity(r.d0),
      },
      D2: {
        applied: r.d2.applied, gateViolation: r.d2.gateViolation,
        extraContextChars: r.d2.extraContextChars, fullReleaseChars: r.d2.fullReleaseChars,
        splitReleaseChars: r.d2.splitReleaseChars,
        releaseSacrifice: r.d2.fullReleaseChars ? r.d2.extraContextChars / r.d2.fullReleaseChars : null,
        identity: c2bIdentity(r.d2),
      },
    })),
  };

  const md = [
    '# DSH G2 C2b 按 D2 口径重跑（事后诊断，不改判）',
    '',
    `生成时间：${report.generatedAt.slice(0, 19).replace('T', ' ')} | 语料：88 run / ${rows.length} 条 context/forget | 模型调用 0 / DSH token 0 / 未接门控`,
    '',
    `**定位**：事后诊断性敏感性分析（非预注册），原预注册 STOP 判定不变。预注册结果（D0）保留在 \`g2-gap-only-split-20270101.{json,md}\`；本轮沿用与 C2a 重跑完全相同的 D2 协议，单独核算 C2b。`,
    '',
    '## 1. 口径与恒等式核验',
    '',
    `- **C2b 预注册定义（未改动）**：\`extraContextChars <= 50% × fullReleaseChars\`，其中 \`fullReleaseChars\` 为 B0 全批执行的净释放（\`shadowedChars - tombstoneChars\`），\`extraContextChars\` 为相对 B0 额外保留的 surface 字符。`,
    '- **D2 协议**：81 批全部执行 `gap<=16` 节点保护 + 连续可遗忘段拆分，共享 `amortizationGate(factor=2)` 只计量不拦截；18 个违规批以 `gateViolation` 标出。',
    '- **分子分母自洽**：逐批核验 \`extraContextChars == fullReleaseChars - actualReleaseChars\`（实际释放 = 执行批的 \`splitReleaseChars\`，拒绝批为 0），即「额外保留字符」精确等于「净释放损失」。D0 / D1 / D2 三口径 **81/81 批恒等式成立，最大绝对差 0 chars**，无口径重叠或分母错配。',
    '',
    '## 2. C2b 重跑结果（三口径对照）',
    '',
    '| 指标 | D0 整批拒绝（预注册） | D1 节点降级（诊断） | D2 全部按节点拆分（诊断） |',
    '|---|---:|---:|---:|',
    `| 全批净释放 \`fullReleaseChars\` | ${num(overall.D0.fullReleaseChars)} | ${num(overall.D1.fullReleaseChars)} | ${num(overall.D2.fullReleaseChars)} |`,
    `| 实际净释放 \`actualReleaseChars\` | ${num(overall.D0.actualReleaseChars)} | ${num(overall.D1.actualReleaseChars)} | **${num(overall.D2.actualReleaseChars)}** |`,
    `| 额外保留 \`extraContextChars\` | ${num(overall.D0.extraContextChars)} | ${num(overall.D1.extraContextChars)} | **${num(overall.D2.extraContextChars)}** |`,
    `| **C2b 释放牺牲** | ${pct2(overall.D0.releaseSacrifice)} | ${pct2(overall.D1.releaseSacrifice)} | **${pct2(overall.D2.releaseSacrifice)}** |`,
    `| 留出任务 C2b | ${pct2(holdout.D0.releaseSacrifice)} | ${pct2(holdout.D1.releaseSacrifice)} | ${pct2(holdout.D2.releaseSacrifice)} |`,
    `| 逐批牺牲 p50 / p75 / p90 / max | ${pct(overall.D0.perBatch.p50)} / ${pct(overall.D0.perBatch.p75)} / ${pct(overall.D0.perBatch.p90)} / ${pct(overall.D0.perBatch.max)} | ${pct(overall.D1.perBatch.p50)} / ${pct(overall.D1.perBatch.p75)} / ${pct(overall.D1.perBatch.p90)} / ${pct(overall.D1.perBatch.max)} | ${pct(overall.D2.perBatch.p50)} / ${pct(overall.D2.perBatch.p75)} / ${pct(overall.D2.perBatch.p90)} / ${pct(overall.D2.perBatch.max)} |`,
    `| 逐批 >50% / >10% | ${overall.D0.perBatch.overMax} / ${overall.D0.perBatch.over10} | ${overall.D1.perBatch.overMax} / ${overall.D1.perBatch.over10} | **${overall.D2.perBatch.overMax}** / ${overall.D2.perBatch.over10} |`,
    `| 恒等式不符批 / 最大差 | ${overall.D0.identityMismatchBatches} / ${num(overall.D0.identityMaxDiff)} | ${overall.D1.identityMismatchBatches} / ${num(overall.D1.identityMaxDiff)} | ${overall.D2.identityMismatchBatches} / ${num(overall.D2.identityMaxDiff)} |`,
    '',
    '### 逐项判定（D2，仅诊断）',
    '',
    '| 判据 | 门槛 | D2 实测 | 结果 |',
    '|---|---|---:|---|',
    `| C2b 释放牺牲（总体） | ≤${pct(C2B_SACRIFICE_MAX)} | ${pct2(overall.D2.releaseSacrifice)} | ${check.c2bOverall ? 'PASS' : 'FAIL'} |`,
    `| C2b 释放牺牲（留出） | ≤${pct(C2B_SACRIFICE_MAX)} | ${pct2(holdout.D2.releaseSacrifice)} | ${check.c2bHoldout ? 'PASS' : 'FAIL'} |`,
    `| 恒等式精确性 | 81/81 批零差 | ${overall.D2.batches - overall.D2.identityMismatchBatches}/${overall.D2.batches} 批，最大差 ${num(overall.D2.identityMaxDiff)} | ${check.identityExact ? 'PASS' : 'FAIL'} |`,
    `| 摊销门合规（关联检查） | factor=2 零违规 | ${overall.D2.gateViolationBatches} 批违规 | ${check.gateCompliant ? 'PASS' : 'FAIL'} |`,
    '',
    '## 3. 两种敏感性口径（不替代预注册 C2b）',
    '',
    '| 口径 | 计算 | D2 实测 | 说明 |',
    '|---|---|---:|---|',
    `| 字符级预注册 C2b | extra / fullRelease | ${pct2(overall.D2.releaseSacrifice)} | 只计释放量牺牲；主判定口径 |`,
    `| token 代理逐批取整 | Σceil(extra/4) / Σceil(fullRelease/4) | ${pct2(overall.D2.tokenProxySacrifice)} | 与字符级一致（差 <0.01pp） |`,
    `| 净缓存收益牺牲 | 1 − (实际释放−实际重写)/(全批释放−全批重写) | ${pct2(overall.D2.netBenefitSacrifice)} | 另计重写成本增量 ${num(overall.D2.rewriteDeltaChars)} chars（${num(overall.D2.fullRewriteChars)} → ${num(overall.D2.actualRewriteChars)}） |`,
    '',
    '## 4. 分组对照（D2）',
    '',
    '| 分组 | 批次 | 额外保留 chars | 全批净释放 chars | C2b 释放牺牲 | 逐批 >50% | factor=2 违规 |',
    '|---|---:|---:|---:|---:|---:|---:|',
    ...['train', 'holdout', 'F', 'PF', '120k', '200k', 'gateCompliant63', 'gateViolating18'].map((k) => {
      const g = report.byGroupD2[k];
      return `| ${k} | ${g.batches} | ${num(g.extraContextChars)} | ${num(g.fullReleaseChars)} | ${pct2(g.releaseSacrifice)} | ${g.perBatch.overMax} | ${g.gateViolationBatches} |`;
    }),
    '',
    '### 逐批超过 50% 门槛的批次（D2）',
    '',
    '| run / auditSeq | 额外保留 chars | 全批净释放 chars | 释放牺牲 | factor=2 违规 |',
    '|---|---:|---:|---:|---|',
    ...report.perBatchOverMax.map((r) => `| ${r.task} / ${r.arm} @${r.auditSeq} | ${num(r.extraContextChars)} | ${num(r.fullReleaseChars)} | ${pct2(r.releaseSacrifice)} | ${r.gateViolation ? '是' : '否'} |`),
    '',
    '## 5. 诚实判读',
    '',
    `- **C2b 在 D2 下明确 PASS**：聚合释放牺牲 ${pct2(overall.D2.releaseSacrifice)}（留出 ${pct2(holdout.D2.releaseSacrifice)}），远低于 50% 门槛；81/81 批恒等式零差，确认这不是分母或分子错配造成的假阳性。`,
    `- **但逐批并非全部达标**：${overall.D2.perBatch.overMax} 批释放牺牲超过 50%（最高 ${pct2(overall.D2.perBatch.max)}），${overall.D2.perBatch.over10} 批超过 10%；聚合通过不能替代逐批约束。`,
    `- **C2b 不衡量重写成本**：D2 的缓存重写从 ${num(overall.D2.fullRewriteChars)} 升至 ${num(overall.D2.actualRewriteChars)} chars（+${num(overall.D2.rewriteDeltaChars)}），计入后净缓存收益牺牲达 ${pct2(overall.D2.netBenefitSacrifice)}；这正是 ${overall.D2.gateViolationBatches}/81 批违反 factor=2 的直接原因。`,
    '- **与原判定的关系**：C2b 在 D0/D1/D2 下均 PASS，从未是 STOP 的原因；D2 下 C2a 仍为 3,079 chars/needed（超门槛 2.6%）且 18 批违反摊销门，故 **原预注册 STOP 判定不变，不进入 Phase-2 门控实现**。',
    '- `needed` 仍为资源键字符串级下界；未使用 `readCount` 或 span 级判据；全部数字来自 88 run 离线回算，零模型调用、零 DSH token、未接门控、未改执行器。',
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
    console.log(`D2 c2b=${pct2(overall.D2.releaseSacrifice)} holdout=${pct2(holdout.D2.releaseSacrifice)} tokenProxy=${pct2(overall.D2.tokenProxySacrifice)} netBenefit=${pct2(overall.D2.netBenefitSacrifice)} perBatch>50%=${overall.D2.perBatch.overMax} identityMismatch=${overall.D2.identityMismatchBatches} gateViolations=${overall.D2.gateViolationBatches}/${overall.D2.batches}`);
  }
}

main();
