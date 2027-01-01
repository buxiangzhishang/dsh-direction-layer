/**
 * Offline shadow evaluation of DSH-style tombstone batches on WorkBuddy
 * transcripts. Zero model calls, zero DSH tokens, read-only on transcripts.
 *
 *   node workbuddy/tools/g2-tombstone-eval.mjs \
 *     [--root=<projects dir>] [--json=<out.json>] [--md=<out.md>] [--quiet]
 *
 * Uses G2 outcome labels (workbuddy/lib/g2-rereference.mjs) and tombstone
 * constants/semantics from lib/memory.js. No raw keys, commands or message
 * text are emitted; session ids are hashed.
 */
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseTranscriptJsonl, buildEvents, extractCompactions, shortHash } from '../lib/transcript-adapter.mjs';
import { labelCompactionG2 } from '../lib/g2-rereference.mjs';
import { tombstoneBatch, aggregateTombstone, ONE_LINE_CHARS } from '../lib/g2-tombstone.mjs';

function parseArgs(argv) {
  const out = { quiet: false };
  for (const a of argv) {
    if (a === '--quiet') out.quiet = true;
    else if (a.startsWith('--root=')) out.root = a.slice('--root='.length);
    else if (a.startsWith('--json=')) out.json = a.slice('--json='.length);
    else if (a.startsWith('--md=')) out.md = a.slice('--md='.length);
  }
  return out;
}

function walkJsonl(dir, depth = 0, acc = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (depth < 4) walkJsonl(p, depth + 1, acc);
    } else if (e.isFile() && e.name.endsWith('.jsonl')) acc.push(p);
  }
  return acc;
}

const pct = (x) => (x == null ? '–' : `${(x * 100).toFixed(1)}%`);
const num = (x) => (x == null ? '–' : x.toLocaleString('en-US'));

function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = resolve(args.root || join(homedir(), '.workbuddy', 'projects'));
  if (!existsSync(root)) {
    console.error(`projects dir not found: ${root}`);
    process.exit(2);
  }
  const files = walkJsonl(root);
  const batches = [];
  const freshCharsBuckets = { gte500: { nodes: 0, chars: 0 }, gte1000: { nodes: 0, chars: 0 }, gte5000: { nodes: 0, chars: 0 } };
  let scanned = 0;
  let withCompaction = 0;
  let badLinesTotal = 0;

  for (const file of files) {
    let text;
    try {
      if (statSync(file).size === 0) continue;
      text = readFileSync(file, 'utf8');
    } catch { continue; }
    scanned += 1;
    if (!text.includes('<cb_summary>')) continue;
    let parsed, events, comps, sessionKey;
    try {
      parsed = parseTranscriptJsonl(text);
      ({ events } = buildEvents(parsed.records));
      comps = extractCompactions(events);
      sessionKey = parsed.records[0]?.raw?.sessionId ? shortHash(parsed.records[0].raw.sessionId) : shortHash(file);
    } catch { continue; }
    if (!comps.length) continue;
    withCompaction += 1;
    badLinesTotal += parsed.badLines;
    let model = 'unknown';
    for (const e of events) {
      if (e.type === 'assistant/message' && e.data?.model) { model = e.data.model; break; }
    }
    const sessionCalls = events.filter((e) => e.type === 'tool/call');
    const callNameByCallId = new Map(sessionCalls.filter((c) => c.data?.callId).map((c) => [c.data.callId, c.data.name]));
    const origToolByResultSeq = new Map(events.filter((e) => e.type === 'tool/result').map((e) => [
      e.seq, e.data?.toolCallId ? (callNameByCallId.get(e.data.toolCallId) ?? '?') : '?',
    ]));
    const resultCharsBySeq = new Map(events.filter((e) => e.type === 'tool/result').map((e) => [e.seq, e.data?.chars ?? 0]));

    for (let i = 0; i < comps.length; i += 1) {
      const c = comps[i];
      if (!c.shadowedSeqs.length) continue;
      const horizonEnd = i + 1 < comps.length ? comps[i + 1].planSeq : Infinity;
      const g2 = labelCompactionG2({ events, compaction: c, horizonEnd });
      if (!g2.nodes.length) continue;
      const batch = tombstoneBatch({
        events,
        compaction: c,
        g2,
        horizonEnd,
        origToolByResultSeq,
        resultCharsBySeq,
        sessionKey,
        model,
      });
      batches.push(batch);
      for (const n of batch.nodes) {
        if (!n.freshNeeded) continue;
        for (const [key, min] of [['gte500', 500], ['gte1000', 1000], ['gte5000', 5000]]) {
          if (n.chars >= min) { freshCharsBuckets[key].nodes += 1; freshCharsBuckets[key].chars += n.chars; }
        }
      }
    }
  }

  const agg = aggregateTombstone(batches);
  const report = {
    schema: 'dsh-direction-layer/workbuddy-g2-tombstone@1',
    generatedAt: new Date().toISOString(),
    source: {
      root,
      jsonlFiles: files.length,
      scanned,
      sessionsWithCompaction: withCompaction,
      badLines: badLinesTotal,
      modelCalls: 0,
      dshTokens: 0,
    },
    semantics: {
      definition: 'DSH lib/memory.js recordForget/memoryRecall: one tombstone per forget span; model-visible one-line count only; recoverable_refs <= 20 strings of <= 400 chars; explicit recall returns tombstone audit detail (summary + refs), NOT shadowed tool output; rehydration_count >= 2 escalates and stops forgetting.',
      counterfactual: 'Treat each WorkBuddy <cb_summary> window as one tombstone batch; G2 post-plan resource re-references are the demand side. A DSH recall does NOT avoid re-reading or re-running: it only returns pointers/audit detail.',
      timingSource: 'lib/forget-timing.js (readCount / lastReferencedSeq / gap, strictly before planSeq); labels from workbuddy/lib/g2-rereference.mjs',
      oneLineChars: ONE_LINE_CHARS,
    },
    aggregate: agg,
    freshCharsBuckets,
    // Aggregate-only batch rows (no keys or text).
    batchSummary: batches.map((b) => ({
      sessionKey: b.sessionKey,
      planSeq: b.planSeq,
      keyedNodes: b.keyedNodes,
      neededNodes: b.neededNodes,
      staleNeededNodes: b.staleNeededNodes,
      freshNeededNodes: b.freshNeededNodes,
      distinctKeys: b.distinctKeys,
      neededKeys: b.neededKeys,
      distinctRecallEvents: b.distinctRecallEvents,
      esc2: b.esc2,
      esc20: b.esc20,
      shadowedChars: b.shadowedChars,
      summaryChars: b.summaryChars,
    })),
  };

  if (args.json) {
    mkdirSync(dirname(resolve(args.json)), { recursive: true });
    writeFileSync(resolve(args.json), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }
  if (args.md) {
    const q = (x) => (x == null ? '–' : x);
    const lines = [
      '# G2 Tombstone 影子评估（干净键口径，离线，零模型调用）',
      '',
      `来源：本机 ${num(report.source.jsonlFiles)} 个 transcript（${num(report.source.scanned)} 非空，${num(report.source.sessionsWithCompaction)} 个含压缩），${num(agg.batches)} 个影子 tombstone 批次 / ${num(agg.nodes)} 个有键被遮蔽节点。session id 已哈希，不含原文或资源键。`,
      '',
      '## 0. 被评估的 tombstone 语义（不是假想机制）',
      '',
      '- DSH `lib/memory.js#recordForget`：每次遗忘写一条 tombstone，模型可见仅一行 `[forgotten: ...; recall available]`；完整记录留在 `state.memory.tombstones`，`recoverable_refs` 上限 **20** 条（每条 ≤400 字符），`shadowed_seqs` 上限 200。',
      '- `direction_memory(action="recall", tombstone_id=...)` 返回的是**审计详情与恢复指针**，不是被遮蔽工具输出本身；模型仍需重新 read/grep/运行命令。因此 tombstone 不能省掉重读，只能减少「不知道忘了什么」的盲区。',
      '- `rehydrationEscalationThreshold` 默认 **2**：同一 tombstone 被显式 recall 达阈值即 `escalated=true` 并停止继续遗忘。',
      '',
      '## 1. 需求侧：压缩后到底有多频繁地再次指向被遮蔽资源',
      '',
      '| 指标 | 数值 | 判读 |',
      '|---|---:|---|',
      `| 批次级 rehydration incidence（≥1 个 needed 节点的 tombstone 批次占比） | ${num(agg.batchesNeededAtLeast1)} / ${num(agg.batches)} = ${pct(agg.batchRecallIncidence)} | 几乎每次压缩都有后续需求 |`,
      `| 节点级 needed 率 | ${num(agg.needed)} / ${num(agg.nodes)} = ${pct(agg.needed / agg.nodes)} | G2 基线 |`,
      `| 去重后的后续重引用事件总数 | ${num(agg.distinctRecallEventsTotal)}（每 100 节点 ${agg.recallEventsPer100Nodes}） | 需求密度高 |`,
      `| 每批重引用事件数 p50 / p75 / p90 / max | ${q(agg.recallEventsQuantiles.p50)} / ${q(agg.recallEventsQuantiles.p75)} / ${q(agg.recallEventsQuantiles.p90)} / ${q(agg.recallEventsQuantiles.max)} | 见 §3 升级冲突 |`,
      '',
      '## 2. 可恢复性审计：80% 的后续需求对应「已过期」的旧输出',
      '',
      '判据：被遮蔽节点 `seq` 与 `planSeq` 之间，是否存在对同一资源键的 `Edit`/`Write`；若有，则旧工具输出已不再反映当前内容，recall 旧输出无法服务该需求。结构性事实：这类调用本身就是 plan 前引用，故过期节点必然 `gap != null`（热层），冷节点（`gap == null`）天然不过期。',
      '',
      '| 类别 | 节点 | 占 needed | 输出字符 | 判读 |',
      '|---|---:|---:|---:|---|',
      `| needed 总计 | ${num(agg.needed)} | 100% | ${num(agg.neededChars)} | 后续重引用需求 |`,
      `| 其中过期（旧输出不可直接复用） | ${num(agg.staleNeeded)} | ${pct(agg.staleNeededShare)} | ${num(agg.staleNeededChars)} | tombstone recall 只能指向当前文件，不能复用旧输出 |`,
      `| 其中未过期（fresh needed） | ${num(agg.freshNeeded)} | ${pct(agg.freshNeeded / agg.needed)} | ${num(agg.freshNeededChars)} | 潜在可恢复集合 |`,
      `| fresh 按类型 | path ${num(agg.freshByKeyKind.path)} / command ${num(agg.freshByKeyKind.command)} | — | — | 命令型占多数 |`,
      `| fresh 按冷热 | 热 ${num(agg.hotFreshNeeded)} / 冷 ${num(agg.coldFreshNeeded)} | — | — | 冷层 ${num(agg.coldFreshNeeded)} 条全部未过期 |`,
      '',
      `fresh needed 输出规模分布：≥500 字符 ${num(freshCharsBuckets.gte500.nodes)} 个（${num(freshCharsBuckets.gte500.chars)} 字符）；≥1000 字符 ${num(freshCharsBuckets.gte1000.nodes)}（${num(freshCharsBuckets.gte1000.chars)}）；≥5000 字符 ${num(freshCharsBuckets.gte5000.nodes)}（${num(freshCharsBuckets.gte5000.chars)}）。`,
      '',
      '## 3. 升级阈值冲突（tombstone 按 span 批粒度）',
      '',
      '若每次后续重引用都对该批次 tombstone 记一次 recall，则 `rehydrationEscalationThreshold=2` 会在几乎所有压缩后立即触发升级并停止遗忘：',
      '',
      '| 阈值 | 触发升级的批次 | 占比 |',
      '|---:|---:|---:|',
      ...[2, 5, 10, 20, 50].map((t) => `| ${t} | ${num(agg.batchEscalation[`esc${t}`].batches)} / ${num(agg.batches)} | ${pct(agg.batchEscalation[`esc${t}`].share)} |`),
      '',
      `即使阈值提高到 P1 实验冻结值 20，仍有 ${pct(agg.batchEscalation.esc20.share)} 的批次触发；按单键粒度，${num(agg.perKeyEscalation2Nodes)} / ${num(agg.nodes)} 个节点在压缩后被重引用 ≥2 次。注意：DSH 实际只对**显式 direction_memory(recall) 工具调用**计数，不对 WorkBuddy 的普通 Read/Grep 计数；本表是把「自动回灌式 recall」套到 WorkBuddy 上的反事实上限，不能当作 DSH 现网升级率。`,
      '',
      '## 4. 恢复指针容量不足（20 条上限）',
      '',
      '| 指标 | p50 | p75 | p90 | max | ≤20 的批次数 |',
      '|---|---:|---:|---:|---:|---:|',
      `| 每批去重资源键 | ${q(agg.distinctKeysQuantiles.p50)} | ${q(agg.distinctKeysQuantiles.p75)} | ${q(agg.distinctKeysQuantiles.p90)} | ${q(agg.distinctKeysQuantiles.max)} | ${num(agg.batchesAllKeysWithinRefCap)} / ${num(agg.batches)} |`,
      `| 每批 needed 资源键 | ${q(agg.neededKeysQuantiles.p50)} | ${q(agg.neededKeysQuantiles.p75)} | ${q(agg.neededKeysQuantiles.p90)} | ${q(agg.neededKeysQuantiles.max)} | ${num(agg.batchesNeededWithinRefCap)} / ${num(agg.batches)} |`,
      '',
      `按 gap 排序选择最多 ${agg.refCap} 条恢复指针时，冷层（gap=null）排在所有热键之后，因此这 ${num(agg.coldFreshNeeded)} 条真正未过期且 gap 无法预测的冷 needed 键**一个也进不了 ${agg.refCap} 条指针**；而热层 needed 大多已过期。${agg.refCap} 条上限与真实需求分布不匹配。`,
      '',
      '## 5. 成本侧',
      '',
      '| 项 | 数值 |',
      '|---|---:|',
      `| 被遮蔽 tool/result 字符 | ${num(agg.shadowedChars)} |`,
      `| 宿主 cb_summary 摘要字符 | ${num(agg.summaryChars)}（占被遮蔽 ${pct(agg.summaryToShadowedRatio)}） |`,
      `| 单行 tombstone 模型可见字符（估算 ${ONE_LINE_CHARS}×批次） | ${num(agg.oneLineCharsTotal)} |`,
      `| 全量资源键条目数（跨批次累计） | ${num(agg.distinctKeysTotal)} |`,
      '',
      '## 6. 判定与边界',
      '',
      `- **当前形态下不建议在 WorkBuddy 接 tombstone 行为**：(1) recall 只返回审计详情与指针，不能替代重读；(2) ${pct(agg.staleNeededShare)} 的后续需求对应 plan 前已被改写的过期输出；(3) ${agg.refCap} 条恢复指针容量远低于每批 ${q(agg.distinctKeysQuantiles.p50)} 中位键 / ${q(agg.neededKeysQuantiles.p50)} 中位 needed 键；(4) 默认阈值 ${agg.escalationThreshold} 在自动回灌反事实下 ${pct(agg.batchEscalation.esc2.share)} 批次触发升级。`,
      `- **真正可恢复的集合很小且集中在冷层**：${num(agg.freshNeeded)} 条 fresh needed（占 needed ${pct(agg.freshNeeded / agg.needed)}），其中 ${num(agg.coldFreshNeeded)} 条冷节点正是 gap 判据无法排序、且旧输出未过期的目标；若要设计恢复机制，应针对这部分做「当前路径指针索引」，而不是全 span 内容墓碑。`,
      `- **过期判据边界**：只把 Edit/Write 视为改写；通过 shell（sed -i、重定向、脚本内部写文件）造成的改写未计入，因此 ${num(agg.staleNeeded)} 是过期集合下界、${num(agg.freshNeeded)} 是 fresh 上界；对复合命令键，命令内任一路径被 Edit/Write 即判整条命令输出过期，偏保守。`,
      '- **不是现网 DSH 结论**：本评估基于 WorkBuddy 自动压缩窗口与资源键字符串匹配，不等于 DSH 主动 forget / 显式 recall 的真实重检索率（P1 的 primary 指标须由长程 run 测量）；`needed` 仍是下界，`error`/`correction` 是失败弱代理。',
      '- **约束遵守**：全部指标来自本机真实 transcript 与 `lib/forget-timing.js` / `lib/memory.js` 唯一口径，零模型调用、零 DSH token，只观测不接门控，未改执行器行为。',
      '',
    ];
    mkdirSync(dirname(resolve(args.md)), { recursive: true });
    writeFileSync(resolve(args.md), `${lines.join('\n')}\n`, 'utf8');
  }
  if (!args.quiet) {
    console.log(`batches=${agg.batches} nodes=${agg.nodes} needed=${agg.needed} stale=${agg.staleNeeded} fresh=${agg.freshNeeded} coldFresh=${agg.coldFreshNeeded}`);
  }
}

main();
