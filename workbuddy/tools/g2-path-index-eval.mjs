/**
 * Offline evaluation of the cold-layer current-path pointer index.
 *
 * Target set: the cold fresh-needed nodes from wb-g2-tombstone (gap == null,
 * needed && !staleBeforePlan, 350 nodes on the unified corpus snapshot).
 * The index stores ONLY canonical paths pointing at CURRENT file state, built
 * strictly from pre-plan call arguments via lib/forget-timing.js. Zero model
 * calls, zero DSH tokens, no executor or gate changes, no raw keys emitted.
 *
 *   node workbuddy/tools/g2-path-index-eval.mjs \
 *     [--root=<projects dir>] [--json=<out.json>] [--md=<out.md>] [--quiet]
 */
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseTranscriptJsonl, buildEvents, extractCompactions, shortHash } from '../lib/transcript-adapter.mjs';
import { labelCompactionG2 } from '../lib/g2-rereference.mjs';
import { tombstoneBatch } from '../lib/g2-tombstone.mjs';
import { buildColdPointerIndex, aggregateColdPointerIndex, pointersByResultSeq, INDEX_KIND, POINTER_SEMANTICS, TOMBSTONE_REF_CAP, TOMBSTONE_REF_MAX_CHARS } from '../lib/g2-path-index.mjs';
import { aggregateDiskValidity, LOCATION_CATEGORIES, FILE_TYPES, POINTER_FORMS } from '../lib/g2-path-validity.mjs';

function parseArgs(argv) {
  const out = { quiet: false, disk: true };
  for (const a of argv) {
    if (a === '--quiet') out.quiet = true;
    else if (a === '--no-disk') out.disk = false;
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
const r3 = (x) => Math.round(x * 1000) / 1000;

/** Aggregate shape label for an uncovered node's command (no raw text emitted). */
function shapeOfUncovered(argsRaw) {
  let cmd = '';
  try { cmd = String(JSON.parse(argsRaw)?.command ?? ''); } catch { return 'other'; }
  const c = cmd.toLowerCase();
  if (/\bcurl\b|\bwget\b/.test(c)) return 'network';
  if (/git status/.test(c)) return 'git-status';
  if (/\bls\b[^|]*\*/.test(c)) return 'glob-ls';
  if (/\s-m\s|unittest|pytest/.test(c)) return 'python-module';
  if (/\.gate_stamp|\.[a-z_]{3,}\b/.test(c)) return 'dotfile';
  return 'directory-other';
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = resolve(args.root || join(homedir(), '.workbuddy', 'projects'));
  if (!existsSync(root)) {
    console.error(`projects dir not found: ${root}`);
    process.exit(2);
  }
  const files = walkJsonl(root);
  const indexes = [];
  const uncoveredShapes = {};
  const pointerCwds = new Map();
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
    const callByCallId = new Map(sessionCalls.filter((c) => c.data?.callId).map((c) => [c.data.callId, c]));
    const callNameByCallId = new Map([...callByCallId].map(([id, c]) => [id, c.data?.name]));
    const origToolByResultSeq = new Map(events.filter((e) => e.type === 'tool/result').map((e) => [
      e.seq, e.data?.toolCallId ? (callNameByCallId.get(e.data.toolCallId) ?? '?') : '?',
    ]));
    const argsByResultSeq = new Map(events.filter((e) => e.type === 'tool/result').map((e) => [
      e.seq, e.data?.toolCallId ? (callByCallId.get(e.data.toolCallId)?.data?.arguments ?? '') : '',
    ]));
    const resultCharsBySeq = new Map(events.filter((e) => e.type === 'tool/result').map((e) => [e.seq, e.data?.chars ?? 0]));
    const ptrByResultSeq = pointersByResultSeq(events);

    for (let i = 0; i < comps.length; i += 1) {
      const c = comps[i];
      if (!c.shadowedSeqs.length) continue;
      const horizonEnd = i + 1 < comps.length ? comps[i + 1].planSeq : Infinity;
      const g2 = labelCompactionG2({ events, compaction: c, horizonEnd });
      if (!g2.nodes.length) continue;
      const batch = tombstoneBatch({
        events, compaction: c, g2, horizonEnd, origToolByResultSeq, resultCharsBySeq, sessionKey, model,
      });
      const idx = buildColdPointerIndex({
        events, compaction: c, g2, horizonEnd, batch, origToolByResultSeq, resultCharsBySeq,
        ptrByResultSeq, sessionKey, model,
      });
      indexes.push(idx);
      for (const e of idx.entries) {
        for (const p of e.pointers) {
          const set = pointerCwds.get(p) ?? new Set();
          const cwd = ptrByResultSeq.get(e.seq)?.cwd;
          if (cwd) set.add(cwd);
          pointerCwds.set(p, set);
        }
        if (e.pointers.length) continue;
        const shape = shapeOfUncovered(argsByResultSeq.get(e.seq));
        uncoveredShapes[shape] = (uncoveredShapes[shape] ?? 0) + 1;
      }
    }
  }

  const agg = aggregateColdPointerIndex(indexes);
  const allEntries = indexes.flatMap((i) => i.entries);
  const byOrigTool = {};
  for (const e of allEntries) {
    const k = e.origTool;
    byOrigTool[k] = byOrigTool[k] ?? { total: 0, covered: 0, recalled: 0 };
    byOrigTool[k].total += 1;
    if (e.pointers.length) byOrigTool[k].covered += 1;
    if (e.hits > 0) byOrigTool[k].recalled += 1;
  }

  // Point-in-time disk validity of distinct pointers, with cwd-resolved
  // relative pointers, decomposed by form / location / file type.
  const uniquePointers = new Set(indexes.flatMap((i) => i.pointerList));
  let diskValidity = null;
  if (args.disk) {
    const raw = aggregateDiskValidity({
      pointerList: [...uniquePointers],
      pointerCwds,
      entries: allEntries,
    });
    const { _byPointer, ...publicDisk } = raw;
    diskValidity = {
      ...publicDisk,
      usablePointerCoverage: raw.nodes.total ? raw.nodes.withExistingPointer / raw.nodes.total : 0,
      usablePointerCoverageOfCovered: raw.nodes.withPointer
        ? raw.nodes.withExistingPointer / raw.nodes.withPointer : 0,
      caveat: 'Point-in-time local filesystem check on canonical normalized paths. Relative pointers are resolved against every cwd recorded on the cold entries that emitted them; Git Bash /tmp paths are mapped to the host temp dir. Deletion or rename after the transcript was recorded yields a false negative, so absolute existence is a lower bound for recording time, not a compression-time measurement. For relative pointers, cd-chained shell commands and historical sessions can make the recorded cwd differ from the effective shell cwd: the relative existence rate is an upper bound under recorded cwd, not a cwd-resolution bug, and real usability may be lower.',
    };
  }

  const batchSummary = indexes.map((i) => ({
    sessionKey: i.sessionKey,
    planSeq: i.planSeq,
    coldFreshNodes: i.coldFreshNodes,
    nodesWithPointer: i.nodesWithPointer,
    nodesWithoutPointer: i.nodesWithoutPointer,
    distinctPointers: i.distinctPointers,
    pointerChars: i.pointerChars,
    withinRefCap: i.withinRefCap,
    withinMaxChars: i.withinMaxChars,
    demandCalls: i.demandCalls,
    pointerMatchedCalls: i.pointerMatchedCalls,
    pointerRecalledNodes: i.pointerRecalledNodes,
  }));

  const report = {
    schema: 'dsh-direction-layer/workbuddy-g2-path-index@1',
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
      definition: POINTER_SEMANTICS,
      indexKind: INDEX_KIND,
      timingSource: 'lib/forget-timing.js (resourceKeysOfCall / commandPathsOf / canonicalPath / keyAliases); cap constants from lib/memory.js',
      targetSet: 'cold fresh-needed nodes of wb-g2-tombstone: gap == null, needed && !staleBeforePlan',
      noGate: true,
    },
    aggregate: agg,
    byOrigTool,
    uncoveredShapes,
    diskValidity,
    batchSummary,
  };

  if (args.json) {
    mkdirSync(dirname(resolve(args.json)), { recursive: true });
    writeFileSync(resolve(args.json), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }
  if (args.md) {
    const q = (x) => (x == null ? '–' : x);
    const lines = [
      '# G2 冷层当前路径指针索引（离线影子评估，零模型调用）',
      '',
      `来源：本机 ${num(report.source.jsonlFiles)} 个 transcript（${num(report.source.scanned)} 非空，${num(report.source.sessionsWithCompaction)} 个含压缩），${num(agg.batches)} 个压缩批次。session id 已哈希，不含原文或资源键。`,
      '',
      '## 0. 索引语义与目标集',
      '',
      `- 目标集：tombstone 评估中的冷层未过期且后续被需要的节点（\`gap == null\`、\`needed && !staleBeforePlan\`），共 ${num(agg.coldFreshNodes)} 条；这些节点在 plan 前无同键 \`Edit\`/\`Write\`，因此其当前文件状态与旧输出一致（过期判据下界见 §5）。`,
      `- 索引内容：**只保存指向当前文件状态的规范路径指针**，不保存被遮蔽的旧工具输出；消费者仍须按指针重新读取/执行命令。语义为 \`${INDEX_KIND}\`（${POINTER_SEMANTICS}）。`,
      `- 路径来源唯一来自 \`lib/forget-timing.js\`（\`resourceKeysOfCall\` / \`commandPathsOf\` / \`canonicalPath\` / \`keyAliases\`），仅使用 plan 前调用参数；预算常数来自 \`lib/memory.js\`（\`TOMBSTONE_REF_CAP=${TOMBSTONE_REF_CAP}\`、\`TOMBSTONE_REF_MAX_CHARS=${TOMBSTONE_REF_MAX_CHARS}\`）。只观测、不接门控、未改执行器。`,
      '',
      '## 1. 指针覆盖率（cold fresh-needed 节点）',
      '',
      '| 项 | 数值 | 占比 |',
      '|---|---:|---:|',
      `| 冷层 fresh needed 节点 | ${num(agg.coldFreshNodes)} | 100% |`,
      `| 可生成当前路径指针 | ${num(agg.nodesWithPointer)} | ${pct(agg.pointerCoverage)} |`,
      `| 无可绑定路径指针 | ${num(agg.nodesWithoutPointer)} | ${pct(agg.nodesWithoutPointer / (agg.coldFreshNodes || 1))} |`,
      `| path 型覆盖 | ${num(agg.coveredByKeyKind.path)} / ${num(agg.coldFreshByKeyKind.path)} | ${pct(agg.coldFreshByKeyKind.path ? agg.coveredByKeyKind.path / agg.coldFreshByKeyKind.path : null)} |`,
      `| command 型覆盖 | ${num(agg.coveredByKeyKind.command)} / ${num(agg.coldFreshByKeyKind.command)} | ${pct(agg.coldFreshByKeyKind.command ? agg.coveredByKeyKind.command / agg.coldFreshByKeyKind.command : null)} |`,
      `| 每个被覆盖节点平均指针数 | ${q(agg.avgPointersPerCoveredNode)} | — |`,
      '',
      '按原工具拆分：',
      '',
      '| 原工具 | 节点 | 有指针 | 指针命中后续需求 |',
      '|---|---:|---:|---:|',
      ...Object.entries(byOrigTool).sort((a, b) => b[1].total - a[1].total).map(([tool, v]) =>
        `| ${tool} | ${num(v.total)} | ${num(v.covered)}（${pct(v.covered / v.total)}） | ${num(v.recalled)}（${pct(v.recalled / v.total)}） |`),
      '',
      '## 2. 预算适配（对比 20 条恢复指针上限）',
      '',
      '| 项 | p50 | p75 | p90 | max | 满足预算的批次 |',
      '|---|---:|---:|---:|---:|---:|',
      `| 每批去重路径指针数 | ${q(agg.distinctPointersPerBatch.p50)} | ${q(agg.distinctPointersPerBatch.p75)} | ${q(agg.distinctPointersPerBatch.p90)} | ${q(agg.distinctPointersPerBatch.max)} | ≤${agg.refCap}：${num(agg.batchesWithinRefCap)} / ${num(agg.batches)} |`,
      `| 每批指针字符数 | ${q(agg.pointerCharsPerBatch.p50)} | ${q(agg.pointerCharsPerBatch.p75)} | ${q(agg.pointerCharsPerBatch.p90)} | ${q(agg.pointerCharsPerBatch.max)} | 单条 ≤${agg.refMaxChars}：${num(agg.batchesWithinMaxChars)} / ${num(agg.batches)} |`,
      '',
      `全局去重指针 ${num(agg.distinctPointersTotal)} 条（跨批次累计），总字符 ${num(agg.pointerCharsTotal)}，最长单条 ${num(agg.maxPointerChars)} 字符；对应冷层 fresh needed 被遮蔽输出 ${num(agg.coldFreshChars)} 字符，字符节省比 ${pct(agg.charsSavedRatio)}。`,
      '',
      '## 3. 后续需求命中（仅观测，不代表省掉重读）',
      '',
      '| 项 | 数值 | 判读 |',
      '|---|---:|---|',
      `| 冷层后续需求事件（匹配原资源键的调用数） | ${num(agg.demandCalls)} | — |`,
      `| 命中路径指针的后续调用 | ${num(agg.pointerMatchedCalls)} | 占需求事件 ${pct(agg.pointerCallMatchRate)} |`,
      `| 指针命中 ≥1 次的冷层节点 | ${num(agg.pointerRecalledNodes)} / ${num(agg.coldFreshNodes)} = ${pct(agg.pointerRecallOfColdFresh)} | 占可覆盖节点 ${pct(agg.pointerRecallOfCovered)} |`,
      '',
      '指针命中表示后续调用的参数确实指向索引中的路径；由于 pointer 语义是「当前状态、须重新读取」，命中只说明索引能告诉模型「该看哪个当前文件」，不表示旧输出被直接复用。注意指针本身是原资源键别名集合的子集，因此「可覆盖节点 100% 命中」是**可服务性**结论，不是独立的预测力结论。',
      '',
      `未覆盖的 ${num(agg.nodesWithoutPointer)} 条按命令形态：${Object.entries(uncoveredShapes).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join('、')}。`,
      '',
      ...(report.diskValidity ? [
        '## 4. 当前磁盘有效性（时间点检查，按类型分解）',
        '',
        (() => {
          const d = report.diskValidity;
          const rows = (cats, obj) => cats
            .filter((k) => obj[k])
            .map((k) => `| ${k} | ${num(obj[k].total)} | ${num(obj[k].exists)} | ${pct(obj[k].exists / obj[k].total)} |`)
            .join('\n');
          return [
            `在 ${d.pointInTime.slice(0, 10)} 对全局去重指针 ${num(d.distinctPointers)} 条逐个做本地文件系统存在性检查（相对路径用该指针对应冷节点的调用 \`cwd\` 解析，未判定 ${num(d.undetermined)} 条）：绝对路径 ${num(d.absolute)} 中存在 ${num(d.absoluteExisting)}（${pct(d.absoluteExisting / (d.absolute || 1))}），相对路径 ${num(d.relative)} 中存在 ${num(d.relativeExisting)}（${pct(d.relativeExisting / (d.relative || 1))}），全部已判定指针存在率 ${num(d.determinateExisting)} / ${num(d.determinate)} = ${pct(d.determinateExisting / (d.determinate || 1))}。`,
            '',
            '**节点级可用指针覆盖率**（350 条冷层 fresh needed 中至少有 1 条指针当前存在）：'
              + `${num(d.nodes.withExistingPointer)} / ${num(d.nodes.total)} = ${pct(d.usablePointerCoverage)}`
              + `（占可生成指针节点 ${num(d.nodes.withPointer)} 条的 ${pct(d.usablePointerCoverageOfCovered)}）。`
              + `按类型：path ${num(d.nodes.byKind.path?.usable ?? 0)}/${num(d.nodes.byKind.path?.total ?? 0)}，`
              + `command ${num(d.nodes.byKind.command?.usable ?? 0)}/${num(d.nodes.byKind.command?.total ?? 0)}。`,
            '',
            `节点级命中来源交叉分解（${num(d.nodes.withExistingPointer)} 条可用节点）：`
              + `仅绝对路径命中 ${num(d.nodes.hitSource.absoluteOnly)}、`
              + `仅相对路径命中 ${num(d.nodes.hitSource.relativeOnly)}、`
              + `两种均命中 ${num(d.nodes.hitSource.both)}、`
              + `无可用指针 ${num(d.nodes.hitSource.none)}；`
              + `含绝对路径命中 ${num(d.nodes.withAbsoluteHit)}，含相对路径命中 ${num(d.nodes.withRelativeHit)}。`
              + `节点级 ${pct(d.usablePointerCoverage)} 主要是绝对路径命中在同一节点多形态冗余下的节点级投影，不代表相对路径恢复可用；仍有 ${num(d.nodes.hitSource.none)} 条（${pct(d.nodes.hitSource.none / (d.nodes.total || 1))}）无可用指针。`,
            '',
            `相对路径 ${num(d.relative)} 条中仅 ${num(d.relativeExisting)} 条存在（${pct(d.relativeExisting / (d.relative || 1))}）不是 cwd 解析错误：每条指针的 cwd 均取自其冷节点调用记录，但 \`cd\` 串联命令与历史会话会使记录 cwd 与 shell 实际工作目录不一致，故 ${pct(d.relativeExisting / (d.relative || 1))} 应理解为「按记录 cwd 解析的存在率上界」，实际可用率可能更低。`,
            '',
            '按指针形式：',
            '',
            '| 形式 | 总数 | 存在 | 存在率 |',
            '|---|---:|---:|---:|',
            rows(POINTER_FORMS, d.form),
            '',
            '按路径类型（相对路径按解析后的落点归类）：',
            '',
            '| 路径类型 | 总数 | 存在 | 存在率 |',
            '|---|---:|---:|---:|',
            rows(LOCATION_CATEGORIES, d.location),
            '',
            '按文件类型：',
            '',
            '| 文件类型 | 总数 | 存在 | 存在率 |',
            '|---|---:|---:|---:|',
            rows(FILE_TYPES, d.fileType),
            '',
            `交叉口径：落在 transcript 中实际出现过的项目根（cwd 根）内的指针 ${num(d.withinObservedProjectRoot.exists)} / ${num(d.withinObservedProjectRoot.total)} = ${pct(d.withinObservedProjectRoot.exists / (d.withinObservedProjectRoot.total || 1))}；`
              + `由命令文本代码/分隔符误抽出的疑似噪声相对路径 ${num(d.extractionNoise.noise.exists)} / ${num(d.extractionNoise.noise.total)}，`
              + `其余正常指针 ${num(d.extractionNoise.normal.exists)} / ${num(d.extractionNoise.normal.total)} = ${pct(d.extractionNoise.normal.exists / (d.extractionNoise.normal.total || 1))}。`,
            '',
            '这是时间点检查，不是压缩时刻检查；文件在录制后被删除或改名会产生假阴性，且 `cd` 串联命令会使记录的 cwd 与 shell 实际工作目录不同，因此上述存在率应视为录制时刻的下界，不能据此断言压缩当时指针失效。',
            '',
          ].join('\n');
        })(),
      ] : []),
      '## 5. 判定与边界',
      '',
      `- **冷层路径指针索引与 20 条恢复指针预算兼容**：${num(agg.batchesWithinRefCap)} / ${num(agg.batches)} 个批次的冷层去重指针 ≤${agg.refCap} 条，${num(agg.batchesWithinMaxChars)} / ${num(agg.batches)} 个批次单条 ≤${agg.refMaxChars} 字符；而 tombstone 评估中全量键 p50=65、needed 键 p50=35，20 条装不下。这解释了为什么指针索引应只作用于冷层，而非全 span 内容墓碑。`,
      `- **覆盖缺口明确**：${num(agg.nodesWithoutPointer)} 条冷层 fresh needed 没有可绑定路径（${Object.entries(uncoveredShapes).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join('、')}），主要是工作目录/命令级状态而非文件级资源；路径指针索引无法覆盖，需要不同恢复手段或接受不可恢复。`,
      ...(report.diskValidity ? [
        `- **存在性决定形态**：${num(report.diskValidity.nodes.withExistingPointer)} / ${num(report.diskValidity.nodes.total)} = ${pct(report.diskValidity.usablePointerCoverage)} 的冷层节点当前有至少一条存在指针；虽与预算兼容，但低于「默认恢复提示」所需的稳定性，当前只作观测性结论、不接入行为，使用时必须先做存在性检查。`,
      ] : []),
      `- **过期判据边界**：只把 \`Edit\`/\`Write\` 视为改写；shell 改写（\`sed -i\`、重定向、脚本内部写文件）未计入，因此「冷层未过期」是结构性上界；复合命令键按任一路径改写即判过期，偏保守。`,
      '- **不是行为变更**：本索引为离线影子评估，未写入执行器、未接入门控、未消耗任何模型或 DSH token；`needed` 仍是资源键字符串级下界，`error`/`correction` 仅为失败弱代理。',
      '',
    ];
    mkdirSync(dirname(resolve(args.md)), { recursive: true });
    writeFileSync(resolve(args.md), `${lines.join('\n')}\n`, 'utf8');
  }
  if (!args.quiet) {
    console.log(`batches=${agg.batches} coldFresh=${agg.coldFreshNodes} covered=${agg.nodesWithPointer} uncovered=${agg.nodesWithoutPointer} distinctPtrs=${agg.distinctPointersTotal} withinCap=${agg.batchesWithinRefCap}/${agg.batches} recalled=${agg.pointerRecalledNodes}`);
  }
}

main();
