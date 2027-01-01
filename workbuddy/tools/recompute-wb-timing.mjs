/**
 * Port layer B (offline): recompute G1 timing signals over every WorkBuddy
 * transcript that has at least one auto-compaction (<cb_summary> boundary).
 *
 * Reads ~/.workbuddy/projects/**\*.jsonl read-only, never calls a model, and
 * writes aggregate counts only (no message text, no resource keys, session
 * ids hashed).
 *
 *   node workbuddy/tools/recompute-wb-timing.mjs \
 *     [--root=<projects dir>] [--json=<out.json>] [--md=<out.md>] [--quiet]
 */
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { analyzeTranscript } from '../lib/transcript-adapter.mjs';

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
    } else if (e.isFile() && e.name.endsWith('.jsonl')) {
      acc.push(p);
    }
  }
  return acc;
}

function quantile(sorted, p) {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function dist(values) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { n: 0, min: null, p25: null, median: null, p75: null, max: null, mean: null };
  return {
    n: v.length,
    min: v[0],
    p25: quantile(v, 0.25),
    median: quantile(v, 0.5),
    p75: quantile(v, 0.75),
    max: v[v.length - 1],
    mean: Number((v.reduce((a, b) => a + b, 0) / v.length).toFixed(2)),
  };
}

const round2 = (x) => (x == null ? null : Math.round(x * 100) / 100);
const HOT_GAP = 4;

function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = resolve(args.root || join(homedir(), '.workbuddy', 'projects'));
  if (!existsSync(root)) {
    console.error(`projects dir not found: ${root}`);
    process.exit(2);
  }
  const files = walkJsonl(root);
  const sessions = [];
  const compactions = [];
  const nodeReadCounts = [];
  const compactionGaps = [];
  const compactionReadMax = [];
  const nodeReferenced = [];
  const keyedGapToPlan = [];
  const keyedAgeReferenced = [];
  const keyedAgeUnreferenced = [];
  const keyedReadReferenced = [];
  const keyedReadUnreferenced = [];
  let keyedNodesTotal = 0;
  let hotAtPlanCount = 0;
  let scanned = 0;
  let withCompaction = 0;
  let badLinesTotal = 0;
  const modelSet = new Set();
  const byModel = new Map();

  for (const file of files) {
    let text;
    try {
      if (statSync(file).size === 0) continue;
      text = readFileSync(file, 'utf8');
    } catch { continue; }
    scanned += 1;
    if (!text.includes('<cb_summary>')) continue;
    let analysis;
    try { analysis = analyzeTranscript({ text, filePath: file }); } catch { continue; }
    if (!analysis.compactions.length) continue;
    withCompaction += 1;
    badLinesTotal += analysis.badLines;
    const model = analysis.model || 'unknown';
    modelSet.add(model);
    const ms = byModel.get(model) || { sessions: 0, compactions: 0, shadowedNodes: 0, referencedNodes: 0, gaps: [], readMax: [] };
    ms.sessions += 1;

    const sessionRow = {
      sessionKey: analysis.sessionKey,
      model,
      compactions: analysis.compactions.length,
      shadowedNodes: 0,
      toolResults: 0,
      keyedNodes: 0,
      referencedNodes: 0,
      medianReadMax: null,
      medianGap: null,
    };
    const sessionGaps = [];
    const sessionReadMax = [];
    for (const c of analysis.compactions) {
      const s = c.stats;
      if (s.shadowedNodes === 0) continue;
      const per = c.timing?.perNode ?? [];
      for (const p of per) {
        nodeReadCounts.push(p.readCount);
        if (p.key == null) continue;
        const referenced = p.lastReferencedSeq != null;
        nodeReferenced.push(referenced ? 1 : 0);
        keyedNodesTotal += 1;
        if (referenced) {
          const gap = c.planSeq - p.lastReferencedSeq;
          keyedGapToPlan.push(gap);
          if (gap <= HOT_GAP) hotAtPlanCount += 1;
          keyedAgeReferenced.push(c.planSeq - p.seq);
          keyedReadReferenced.push(p.readCount);
        } else {
          keyedAgeUnreferenced.push(c.planSeq - p.seq);
          keyedReadUnreferenced.push(p.readCount);
        }
      }
      if (s.lastReferencedGap != null) {
        compactionGaps.push(s.lastReferencedGap);
        sessionGaps.push(s.lastReferencedGap);
        ms.gaps.push(s.lastReferencedGap);
      }
      compactionReadMax.push(s.readCount.max);
      sessionReadMax.push(s.readCount.max);
      ms.readMax.push(s.readCount.max);
      compactions.push({
        sessionKey: analysis.sessionKey,
        model,
        index: c.index,
        planSeq: c.planSeq,
        shadowedNodes: s.shadowedNodes,
        toolResults: s.toolResults,
        keyedNodes: s.keyedNodes,
        referencedNodes: s.referencedNodes,
        readMax: s.readCount.max,
        readMedian: s.readCount.median,
        gap: s.lastReferencedGap,
        summaryChars: s.summaryChars,
        freedConversationTokens: s.freedConversationTokens,
      });
      sessionRow.shadowedNodes += s.shadowedNodes;
      sessionRow.toolResults += s.toolResults;
      sessionRow.keyedNodes += s.keyedNodes;
      sessionRow.referencedNodes += s.referencedNodes;
    }
    sessionRow.compactions = analysis.compactions.length;
    const sg = [...sessionGaps].sort((a, b) => a - b);
    const sr = [...sessionReadMax].sort((a, b) => a - b);
    sessionRow.medianGap = sg.length ? sg[Math.floor((sg.length - 1) / 2)] : null;
    sessionRow.medianReadMax = sr.length ? sr[Math.floor((sr.length - 1) / 2)] : null;
    if (sessionRow.shadowedNodes > 0) sessions.push(sessionRow);
    ms.compactions += analysis.compactions.filter((c) => c.stats.shadowedNodes > 0).length;
    ms.shadowedNodes += sessionRow.shadowedNodes;
    ms.referencedNodes += sessionRow.referencedNodes;
    byModel.set(model, ms);
  }

  const totalShadowed = sessions.reduce((a, s) => a + s.shadowedNodes, 0);
  const totalToolResults = sessions.reduce((a, s) => a + s.toolResults, 0);
  const totalKeyed = sessions.reduce((a, s) => a + s.keyedNodes, 0);
  const totalReferenced = sessions.reduce((a, s) => a + s.referencedNodes, 0);
  const totalFreed = compactions.map((c) => c.freedConversationTokens).filter((x) => typeof x === 'number');
  const summaryChars = compactions.map((c) => c.summaryChars).filter((x) => typeof x === 'number');
  const nodeRefRate = nodeReferenced.length ? nodeReferenced.reduce((a, b) => a + b, 0) / nodeReferenced.length : null;

  const report = {
    schema: 'dsh-direction-layer/workbuddy-timing@1',
    generatedAt: new Date().toISOString(),
    scope: {
      rootLabel: '~/.workbuddy/projects',
      transcriptsScanned: scanned,
      transcriptsWithCompaction: withCompaction,
      transcriptsSkipped: scanned - withCompaction,
      badLines: badLinesTotal,
      models: [...modelSet].sort(),
      adapterVersion: 1,
    },
    method: {
      adapter: 'workbuddy/lib/transcript-adapter.mjs -> lib/forget-timing.js (shared with DSH runtime/replay)',
      definition: 'seq = 0-based index over non-empty transcript lines; planSeq = seq of the <cb_summary> compaction boundary; window = (previous summary seq, planSeq); shadowed nodes = user/message + assistant/message + tool/result in window; readCount(node) = #assistant/message with seq in (nodeSeq, planSeq); lastReferencedSeq = latest seq in (nodeSeq, planSeq) of a tool/call argument or visible assistant/user text containing the node resource key or its path basename (>=6 chars; reasoning excluded); gap = planSeq - lastReferencedSeq',
      caveat: 'WorkBuddy compaction is host auto-compaction (~50% context), not a direction-layer forget decision; window end is exact (cb_summary seq) but the host may retain a tail the transcript does not mark. Signals are observational only.',
    },
    overall: {
      sessions: sessions.length,
      compactions: compactions.length,
      shadowedNodes: totalShadowed,
      shadowedToolResults: totalToolResults,
      keyedNodes: totalKeyed,
      referencedNodes: totalReferenced,
      referencedShareOfShadowed: totalShadowed ? round2(totalReferenced / totalShadowed) : null,
      referencedShareOfKeyed: totalKeyed ? round2(totalReferenced / totalKeyed) : null,
      nodeLevel: {
        readCount: dist(nodeReadCounts),
        keyedNodes: nodeReferenced.length,
        referencedKeyedNodes: nodeReferenced.reduce((a, b) => a + b, 0),
        referencedShareOfKeyed: nodeRefRate == null ? null : round2(nodeRefRate),
        hotAtPlan: {
          gapThreshold: HOT_GAP,
          count: hotAtPlanCount,
          shareOfKeyed: keyedNodesTotal ? round2(hotAtPlanCount / keyedNodesTotal) : null,
          shareOfReferenced: nodeReferenced.length && nodeReferenced.reduce((a, b) => a + b, 0)
            ? round2(hotAtPlanCount / nodeReferenced.reduce((a, b) => a + b, 0))
            : null,
        },
        referencedGapToPlan: dist(keyedGapToPlan),
        ageOfReferenced: dist(keyedAgeReferenced),
        ageOfUnreferenced: dist(keyedAgeUnreferenced),
        readCountOfReferenced: dist(keyedReadReferenced),
        readCountOfUnreferenced: dist(keyedReadUnreferenced),
      },
      compactionLevel: {
        readMax: dist(compactionReadMax),
        lastReferencedGap: dist(compactionGaps),
        summaryChars: dist(summaryChars),
        freedConversationTokens: dist(totalFreed),
      },
    },
    byModel: Object.fromEntries([...byModel.entries()].map(([m, v]) => [m, {
      sessions: v.sessions,
      compactions: v.compactions,
      shadowedNodes: v.shadowedNodes,
      referencedNodes: v.referencedNodes,
      readMax: dist(v.readMax),
      gap: dist(v.gaps),
    }])),
    sessions: sessions.sort((a, b) => b.compactions - a.compactions),
    compactions,
  };

  if (args.json) {
    mkdirSync(dirname(resolve(args.json)), { recursive: true });
    writeFileSync(resolve(args.json), JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  if (args.md) {
    mkdirSync(dirname(resolve(args.md)), { recursive: true });
    writeFileSync(resolve(args.md), renderMd(report), 'utf8');
  }
  if (!args.quiet) {
    const o = report.overall;
    console.log(`sessions=${o.sessions} compactions=${o.compactions} shadowedNodes=${o.shadowedNodes} referencedNodes=${o.referencedNodes} (${round2((o.referencedShareOfShadowed ?? 0) * 100)}%)`);
    console.log(`node readCount median=${o.nodeLevel.readCount.median} max=${o.nodeLevel.readCount.max}; compaction gap median=${o.compactionLevel.lastReferencedGap.median} max=${o.compactionLevel.lastReferencedGap.max}; readMax median=${o.compactionLevel.readMax.median}`);
    if (args.json) console.log(`wrote ${args.json}`);
    if (args.md) console.log(`wrote ${args.md}`);
  }
}

function renderMd(r) {
  const o = r.overall;
  const line = [
    '# WorkBuddy 遗忘时机信号离线回算（移植层 B）',
    '',
    `生成时间：${r.generatedAt}`,
    `范围：\`${r.scope.rootLabel}\` 下 ${r.scope.transcriptsScanned} 个会话记录，其中 ${r.scope.transcriptsWithCompaction} 个含 ≥1 次自动压缩（\`<cb_summary>\` 边界），共 ${o.compactions} 个压缩事件、${o.shadowedNodes} 个被压缩节点。`,
    '',
    '> 口径与 DSH G1 完全同源：适配层把 WorkBuddy transcript 归一为 `{seq,type,data}` 事件流后直接调用 `lib/forget-timing.js`（DSH 运行时与离线回放共用的那份实现）。全程离线、零模型调用、零 token 消耗。',
    '',
    '## 总体',
    '',
    '| 指标 | 值 |',
    '|---|---|',
    `| 含压缩会话 | ${o.sessions} |`,
    `| 压缩事件（plan 点） | ${o.compactions} |`,
    `| 被压缩节点（user/assistant/tool_result） | ${o.shadowedNodes} |`,
    `| 其中工具结果 | ${o.shadowedToolResults} |`,
    `| 可解析资源键的节点 | ${o.keyedNodes} |`,
    `| 被后续事件再引用的节点 | ${o.referencedNodes}（占全部 ${(o.referencedShareOfShadowed * 100).toFixed(1)}%，占有键 ${(o.referencedShareOfKeyed * 100).toFixed(1)}%） |`,
    `| plan 前 ${o.nodeLevel.hotAtPlan.gapThreshold} 个事件内仍被引用（\"热\"节点） | ${o.nodeLevel.hotAtPlan.count}（占有键节点 ${(o.nodeLevel.hotAtPlan.shareOfKeyed * 100).toFixed(1)}%，占被引用节点 ${(o.nodeLevel.hotAtPlan.shareOfReferenced * 100).toFixed(1)}%） |`,
    '',
    '## 分布',
    '',
    '| 信号 | n | min | p25 | 中位 | p75 | max | 均值 |',
    '|---|---|---|---|---|---|---|---|',
    row('节点 readCount（步数）', o.nodeLevel.readCount),
    row('压缩事件 readMax（最热节点）', o.compactionLevel.readMax),
    row('压缩事件 lastReferencedGap（plan − 最晚引用）', o.compactionLevel.lastReferencedGap),
    row('节点级 gap（被引用有键节点，plan − lastRef）', o.nodeLevel.referencedGapToPlan),
    row('有键节点 readCount · 被再引用', o.nodeLevel.readCountOfReferenced),
    row('有键节点 readCount · 未被再引用', o.nodeLevel.readCountOfUnreferenced),
    row('有键节点 age（plan − nodeSeq）· 被再引用', o.nodeLevel.ageOfReferenced),
    row('有键节点 age（plan − nodeSeq）· 未被再引用', o.nodeLevel.ageOfUnreferenced),
    row('压缩摘要字符数', o.compactionLevel.summaryChars),
    row('压缩释放 conversation tokens', o.compactionLevel.freedConversationTokens),
    '',
    '## 按模型',
    '',
    '| 模型 | 会话 | 压缩事件 | 被压缩节点 | 再引用节点 | readMax 中位 | gap 中位 |',
    '|---|---|---|---|---|---|---|',
    ...Object.entries(r.byModel).map(([m, v]) => `| ${m} | ${v.sessions} | ${v.compactions} | ${v.shadowedNodes} | ${v.referencedNodes} | ${fmt(v.readMax.median)} | ${fmt(v.gap.median)} |`),
    '',
    '## 压缩事件最多的会话',
    '',
    '| sessionKey | 模型 | 压缩次数 | 被压缩节点 | 工具结果 | 再引用节点 | readMax 中位 | gap 中位 |',
    '|---|---|---|---|---|---|---|---|',
    ...r.sessions.slice(0, 15).map((s) => `| ${s.sessionKey} | ${s.model} | ${s.compactions} | ${s.shadowedNodes} | ${s.toolResults} | ${s.referencedNodes} | ${fmt(s.medianReadMax)} | ${fmt(s.medianGap)} |`),
    '',
    '## 读法',
    '',
    '- 与 DSH G1 对照：DSH 81 条 forget 的一致口径 ratio 中位 13.17、节点级再引用占全部节点 24.7%（占有键 55.8%）、gap 中位 8。本表可直接比对 WorkBuddy 侧的 readCount 热度、gap 与再引用比例。',
    '- **跨度级 gap 与 DSH 的 span 级引用一样没有区分度**：WorkBuddy 压缩前的事件尾部是固定结构（末次 tool/call → 结果 → reasoning → assistant 文本 → 终态/用量记录 → snapshot → `<cb_summary>`），所以压缩事件级 gap 几乎恒为 4（p25=中位=p75=4），反映的是尾部结构，不是“记忆冷热”。',
    '- **区分度在节点级**：有键节点被再引用比例、plan 前 4 个事件内仍被引用的“热”节点占比、以及被引用/未被引用节点的 readCount 与 age 对比。若被引用节点的 readCount 中位显著高于未引用节点、age 更短，则 readCount/age 具备做时机判据的潜力（与 DSH G1 的结论一致）。',
    '- 局限：WorkBuddy 的压缩是宿主在约 50% 上下文阈值触发的自动压缩，不是方向层的主动遗忘决策；窗口末端精确（`<cb_summary>` seq），但宿主可能保留一小段尾部未在 transcript 标记；节点再引用是字符串级近似（资源键/basename），不是语义判定；再引用发生在压缩之前，只能说明“压缩时仍热”，不能替代 G2 的“遗忘后再引用”结果指标。',
    '',
  ];
  return line.join('\n');
}

function row(name, d) {
  if (!d || !d.n) return `| ${name} | 0 | – | – | – | – | – | – |`;
  return `| ${name} | ${d.n} | ${fmt(d.min)} | ${fmt(d.p25)} | ${fmt(d.median)} | ${fmt(d.p75)} | ${fmt(d.max)} | ${fmt(d.mean)} |`;
}
function fmt(x) {
  if (x == null) return '–';
  return Number.isInteger(x) ? String(x) : String(Math.round(x * 10) / 10);
}

main();
