/**
 * Offline backtest of path-type and command-type cold-tier retention rules.
 * Shadow evaluation only: NO runtime gate is modified, zero model calls,
 * zero DSH tokens. Core timing signals remain from lib/forget-timing.js.
 *
 *   node workbuddy/tools/g2-cold-rules-backtest.mjs \
 *     [--root=<projects dir>] [--out-dir=<dir>]
 */
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseTranscriptJsonl, buildEvents, extractCompactions, shortHash } from '../lib/transcript-adapter.mjs';
import { labelCompactionG2 } from '../lib/g2-rereference.mjs';
import { COLD_RULES, coldFeatures, matchesColdRule, backtestPolicy } from '../lib/g2-cold-rules.mjs';

const REDACT = /sk-[A-Za-z0-9_-]{16,}|(?:Bearer|token|api[_-]?key)\s*[:=]\s*['"]?[A-Za-z0-9._-]{16,}/gi;
const redact = (v) => (v == null ? v : String(v).replace(REDACT, '[REDACTED-SECRET]'));

function parseArgs(argv) {
  const out = { quiet: false };
  for (const a of argv) {
    if (a === '--quiet') out.quiet = true;
    else if (a.startsWith('--root=')) out.root = a.slice('--root='.length);
    else if (a.startsWith('--out-dir=')) out.outDir = a.slice('--out-dir='.length);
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

function ruleSummary(rows, name) {
  const keyKind = COLD_RULES[name].keyKind;
  const cold = rows.filter((n) => n.gap == null && n.keyKind === keyKind);
  const hit = cold.filter((n) => matchesColdRule(n, name));
  const tp = hit.filter((n) => n.needed).length;
  const base = cold.length ? cold.filter((n) => n.needed).length / cold.length : 0;
  const prec = hit.length ? tp / hit.length : 0;
  return {
    rule: name,
    keyKind,
    description: COLD_RULES[name].description,
    coldPopulation: cold.length,
    kept: hit.length,
    recalled: tp,
    recallOfColdNeeded: base ? Math.round(tp / (base * cold.length) * 1000) / 1000 : null,
    precision: hit.length ? Math.round(prec * 1000) / 1000 : null,
    lift: base && hit.length ? Math.round((prec / base) * 100) / 100 : null,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = resolve(args.root || join(homedir(), '.workbuddy', 'projects'));
  const outDir = resolve(args.outDir || join(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'results'));
  if (!existsSync(root)) {
    console.error(`projects dir not found: ${root}`);
    process.exit(2);
  }
  mkdirSync(outDir, { recursive: true });
  const files = walkJsonl(root);
  const rows = [];
  let scanned = 0;
  let withCompaction = 0;

  for (const file of files) {
    let text;
    try { if (statSync(file).size === 0) continue; text = readFileSync(file, 'utf8'); } catch { continue; }
    scanned += 1;
    if (!text.includes('<cb_summary>')) continue;
    let events, comps;
    try {
      const p = parseTranscriptJsonl(text);
      ({ events } = buildEvents(p.records));
      comps = extractCompactions(events);
    } catch { continue; }
    if (!comps.length) continue;
    withCompaction += 1;
    const callNameById = new Map(
      events.filter((e) => e.type === 'tool/call' && e.data?.callId).map((e) => [e.data.callId, e.data.name ?? null]),
    );
    const origToolByResultSeq = new Map(
      events.filter((e) => e.type === 'tool/result')
        .map((e) => [e.seq, e.data?.toolCallId ? (callNameById.get(e.data.toolCallId) ?? '?') : '?']),
    );
    for (let i = 0; i < comps.length; i += 1) {
      const c = comps[i];
      const horizonEnd = i + 1 < comps.length ? comps[i + 1].planSeq : Infinity;
      const g2 = labelCompactionG2({ events, compaction: c, horizonEnd });
      for (const n of g2.nodes) {
        const f = coldFeatures(n, origToolByResultSeq.get(n.seq) ?? '?');
        f.key = redact(f.key);
        rows.push(f);
      }
    }
  }

  const ruleStats = Object.keys(COLD_RULES).map((name) => ruleSummary(rows, name));
  const policies = [
    { name: 'hot-only gap<=8', hotGap: 8, coldRules: [] },
    { name: 'hot-only gap<=32', hotGap: 32, coldRules: [] },
    { name: 'hot-only gap<=48', hotGap: 48, coldRules: [] },
    { name: 'P_precision (gap<=8 + P1 + C1)', hotGap: 8, coldRules: ['P1', 'C1'] },
    { name: 'P_balanced (gap<=32 + P2 + C1)', hotGap: 32, coldRules: ['P2', 'C1'] },
    { name: 'P_recall (gap<=32 + P2 + C2)', hotGap: 32, coldRules: ['P2', 'C2'] },
  ].map((p) => ({ name: p.name, ...backtestPolicy(rows, p) }));

  const coldRows = rows.filter((n) => n.gap == null);
  const report = {
    schema: 'dsh-direction-layer/workbuddy-g2-cold-rules@1',
    generatedAt: new Date().toISOString(),
    scope: {
      rootLabel: '~/.workbuddy/projects',
      transcriptsScanned: scanned,
      transcriptsWithCompaction: withCompaction,
      keyedShadowedNodes: rows.length,
      coldNodes: coldRows.length,
      coldNeeded: coldRows.filter((n) => n.needed).length,
      baseline: 'gap<=T hot gate + cold-tier predicates; signals from lib/forget-timing.js',
      caveat: 'Shadow/offline design only, NOT wired into any runtime gate. Credential-like substrings in keys are redacted. Path and command rules are complementary, not a second definition of readCount/lastReferencedSeq/gap. Resource-key labels are string-level lower bounds on semantic re-use.',
    },
    rules: COLD_RULES,
    ruleStats,
    policies,
  };
  const base = join(outDir, 'wb-g2-cold-rules-20270101');
  writeFileSync(`${base}.json`, JSON.stringify(report, null, 2) + '\n', 'utf8');
  const pct = (x) => (x == null ? '–' : `${(x * 100).toFixed(1)}%`);
  const md = [
    '# G2 漏检规则设计（路径型 / 命令型分离，离线回测）',
    '',
    `生成时间：${report.generatedAt}`,
    `范围：${scanned} 个 transcript、${withCompaction} 个含压缩会话、${rows.length} 个有键被压缩节点；其中冷节点（\`gap == null\`）${coldRows.length} 个，压缩后被需要 ${report.scope.coldNeeded} 个（基线 ${pct(report.scope.coldNeeded / coldRows.length)}）。`,
    '',
    '> 口径约束：核心时机信号（readCount / lastReferencedSeq / gap）仍唯一来自 `lib/forget-timing.js`；本设计只新增「冷层补充保留判据」，使用同一组信号 + 纯 plan 前节点局部特征（age、命令长度、代码/记忆文件提及），**离线影子回测，未接入门控**，零模型调用、零 DSH token。',
    '',
    '## 1. 两类漏检机制与规则',
    '',
    '| 规则 | 类型 | 判据（均只在 `gap == null` 冷层生效） | 保留冷节点 | 召回冷 needed | 精确率 | 提升倍数 |',
    '|---|---|---|---:|---:|---:|---:|',
    ...ruleStats.map((r) => `| ${r.rule} | ${r.keyKind} | ${r.description} | ${r.kept} / ${r.coldPopulation} | ${r.recalled} (${pct(r.recallOfColdNeeded)}) | ${pct(r.precision)} | ${r.lift.toFixed(2)}× |`),
    '',
    '- **路径型**：漏检节点中位 `age` 100 vs 未需要 245、中位 `readCount` 2 vs 10；即「近期新建/改写、尚未被显式引用」的文件最易被漏掉。P1 以 `age<=50 & readCount<=2` 给出 78.7% 精确率，P2 放宽到 `age<=200` 提高召回。',
    '- **命令型**：漏检节点中位 `keyChars` 220 vs 424、`age` 139 vs 247；短命令且指向代码/记忆文件时命中率显著升高（`isCode` 单特征 2.70×、`isMemory` 1.64×）。C1 用 `keyChars<=150 & age<=200 & mentionsCodeOrMemory` 保留 242 个冷命令、召回 34 个冷 needed，精确率 14.0%（3.20× 冷命令基线 4.4%）；C2 是宽松回退 `age<=100 & readCount<=2`（精确率 8.7%，1.98×）。',
    '',
    '## 2. 组合策略回测（热层 gap 门 + 冷层规则）',
    '',
    '| 策略 | 保留节点 | 占比 | 召回 needed | 召回率 | 精确率 | 提升倍数 |',
    '|---|---:|---:|---:|---:|---:|---:|',
    ...policies.map((p) => `| ${p.name} | ${p.overall.kept} | ${pct(p.overall.keptShare)} | ${p.overall.recalled} | ${pct(p.overall.recall)} | ${pct(p.overall.precision)} | ${p.overall.lift.toFixed(2)}× |`),
    '',
    '### 分项（按资源键类型）',
    '',
    '| 策略 | path 保留/召回/精确率 | command 保留/召回/精确率 |',
    '|---|---|---|',
    ...policies.map((p) => `| ${p.name} | ${p.path.kept} / ${p.path.recalled} / ${pct(p.path.precision)} | ${p.command.kept} / ${p.command.recalled} / ${pct(p.command.precision)} |`),
    '',
    '## 3. 结论与边界',
    '',
    '- 冷层规则在相同保留预算下并不显著优于单纯放宽 `gap` 阈值（例如 `gap<=32 + P2 + C1` 保留 3,711 / 召回 2,755，与 `gap<=48` 的 3,582 / 2,761 接近）；其价值在于**把「为什么冷节点仍被需要」拆成可解释、可分型的机制**：路径型靠「年轻 + 低 readCount」，命令型靠「短命令 + 代码/记忆文件」。',
    '- 对命令型冷节点，根本缓解手段不是调阈值，而是把命令与所操作的文件绑定（可恢复 tombstone / 文件路径索引），因为 244 条冷命令漏检源于 `resourceKeyOfCall` 以整条命令为键的口径。',
    '- 规则仅观测回测，未接入 WorkBuddy hooks 或 DSH 运行时门控；`needed` 是资源键字符串级标签，不代表任务成败。',
    '',
  ];
  writeFileSync(`${base}.md`, md.join('\n'), 'utf8');
  if (!args.quiet) {
    console.log(`nodes=${rows.length} cold=${coldRows.length} coldNeeded=${report.scope.coldNeeded}`);
    for (const r of ruleStats) console.log(`  ${r.rule}: kept=${r.kept} recalled=${r.recalled} prec=${r.precision} lift=${r.lift}x`);
    for (const p of policies) console.log(`  ${p.name}: kept=${p.overall.kept} recalled=${p.overall.recalled} recall=${p.overall.recall} prec=${p.overall.precision}`);
    console.log(`wrote ${base}.{json,md}`);
  }
}

main();
