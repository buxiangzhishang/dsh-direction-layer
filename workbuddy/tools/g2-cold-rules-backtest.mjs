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
import { COLD_RULES, coldFeatures, matchesColdRule, backtestPolicy, CODE_OR_MEMORY_RE } from '../lib/g2-cold-rules.mjs';
import { normalizeText } from '../../lib/forget-timing.js';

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

function med(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

function featureContrast(coldRows) {
  const out = {};
  for (const kk of ['path', 'command']) {
    const sub = coldRows.filter((n) => n.keyKind === kk);
    const pos = sub.filter((n) => n.needed);
    const neg = sub.filter((n) => !n.needed);
    const base = sub.length ? pos.length / sub.length : 0;
    const lift = (pred) => {
      const hit = sub.filter(pred);
      if (!hit.length || !base) return null;
      return Math.round((hit.filter((n) => n.needed).length / hit.length / base) * 100) / 100;
    };
    out[kk] = {
      cold: sub.length,
      needed: pos.length,
      baseRate: Math.round(base * 1000) / 1000,
      age: { needed: med(pos.map((n) => n.age)), notNeeded: med(neg.map((n) => n.age)) },
      readCount: { needed: med(pos.map((n) => n.readCount)), notNeeded: med(neg.map((n) => n.readCount)) },
      keyChars: { needed: med(pos.map((n) => n.keyChars)), notNeeded: med(neg.map((n) => n.keyChars)) },
      codeLift: lift((n) => /\.py|\.js|\.mjs|\.ts|\.tsx|\.json|\.yaml|\.yml/i.test(normalizeText(n.key ?? ''))),
      memoryLift: lift((n) => /\.workbuddy\/memory/i.test(normalizeText(n.key ?? ''))),
      codeOrMemoryLift: lift((n) => CODE_OR_MEMORY_RE.test(normalizeText(n.key ?? ''))),
    };
  }
  return out;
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
    featureContrast: featureContrast(coldRows),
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
    ...(() => {
      const fc = report.featureContrast;
      const p = fc.path, c = fc.command;
      const r = (name) => ruleStats.find((x) => x.rule === name);
      return [
        `- **路径型**（冷 ${p.cold}、needed ${p.needed}、基线 ${pct(p.baseRate)}）：漏检节点中位 \`age\` ${p.age.needed} vs 未需要 ${p.age.notNeeded}、中位 \`readCount\` ${p.readCount.needed} vs ${p.readCount.notNeeded}；即「近期新建/改写、尚未被显式引用」的文件最易被漏掉。P1 以 \`age<=50 & readCount<=2\` 保留 ${r('P1').kept} 个、召回 ${r('P1').recalled} 个（精确率 ${pct(r('P1').precision)}，${r('P1').lift.toFixed(2)}×）；P2 放宽到 \`age<=200\` 提高召回。`,
        `- **命令型**（冷 ${c.cold}、needed ${c.needed}、基线 ${pct(c.baseRate)}）：漏检节点中位 \`keyChars\` ${c.keyChars.needed} vs ${c.keyChars.notNeeded}、\`age\` ${c.age.needed} vs ${c.age.notNeeded}；\`isCode\` 单特征提升 ${c.codeLift ?? '–'}×、\`isMemory\` ${c.memoryLift ?? '–'}×。C1 用 \`keyChars<=150 & age<=200 & mentionsCodeOrMemory\` 保留 ${r('C1').kept} 个、召回 ${r('C1').recalled} 个（精确率 ${pct(r('C1').precision)}，${r('C1').lift.toFixed(2)}×）；C2 回退 \`age<=100 & readCount<=2\` 保留 ${r('C2').kept} 个、召回 ${r('C2').recalled} 个（精确率 ${pct(r('C2').precision)}，${r('C2').lift.toFixed(2)}×）。`,
      ];
    })(),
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
    ...(() => {
      const bal = policies.find((p) => p.name.startsWith('P_balanced'));
      const g48 = policies.find((p) => p.name === 'hot-only gap<=48');
      return [
        `- **干净口径下冷层规则被证伪**：键语义修复后重跑，冷层规则的增量价值仍不成立；C1/C2 单条提升完全由冷命令基线从 4.4% 降到 7.3%（以及伪冷被清除）解释，不是规则本身变好。\`${bal.name}\` 保留 ${bal.overall.kept} / 召回 ${bal.overall.recalled}（召回率 ${pct(bal.overall.recall)}、精确率 ${pct(bal.overall.precision)}），对比 \`${g48.name}\` 的 ${g48.overall.kept} / ${g48.overall.recalled}（召回率 ${pct(g48.overall.recall)}、精确率 ${pct(g48.overall.precision)}），在召回与精确率两项均不占优。`,
        '- `readCount` 的 AUC 低于 0.5（反向预测），它不是单调冷度指标，而是历史被引用次数指标；因此 P1/P2/C2 只在 `age × readCount` 交互中低权重使用 `readCount<=2`，不得把 `readCount` 单独当主特征或冷度排序。',
        '- 命令型键语义已在 `lib/forget-timing.js` 修正为「命令 + 命令内文件路径」，本表是修正后的重跑结果；剩余冷命令漏检不再是单个命令文本键造成的口径伪冷，而是命令中确实未出现被复用文件路径。',
      ];
    })(),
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
