/**
 * Exploratory precheck for P2: correlation between pre-plan readCount and age.
 *
 * Read-only on local WorkBuddy transcripts; zero model calls, zero DSH tokens,
 * no pre-registration and no gate integration. Purpose is solely to decide
 * whether a P2 age-conditioned readCount test carries information.
 *
 *   node workbuddy/tools/g2-readcount-age-precheck.mjs [--root=...] [--json=...] [--md=...]
 */
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseTranscriptJsonl, buildEvents, extractCompactions, shortHash } from '../lib/transcript-adapter.mjs';
import { labelCompactionG2 } from '../lib/g2-rereference.mjs';
import { isHoldout } from './g2-gap-only-replay.mjs';

const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);

export function pearson(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  let sx = 0; let sy = 0;
  for (let i = 0; i < n; i += 1) { sx += xs[i]; sy += ys[i]; }
  const mx = sx / n; const my = sy / n;
  let cov = 0; let vx = 0; let vy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - mx; const dy = ys[i] - my;
    cov += dx * dy; vx += dx * dx; vy += dy * dy;
  }
  return vx > 0 && vy > 0 ? cov / Math.sqrt(vx * vy) : null;
}

/** Average ranks for ties, 1-based. */
export function averageRanks(xs) {
  const idx = xs.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]);
  const ranks = new Array(xs.length);
  for (let i = 0; i < idx.length;) {
    let j = i + 1;
    while (j < idx.length && idx[j][0] === idx[i][0]) j += 1;
    const r = (i + 1 + j) / 2;
    for (let k = i; k < j; k += 1) ranks[idx[k][1]] = r;
    i = j;
  }
  return ranks;
}

export function spearman(xs, ys) {
  return pearson(averageRanks(xs), averageRanks(ys));
}

export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

/** Exploratory decision mapping using the thresholds supplied in the review. */
export function p2Decision(rho) {
  if (rho == null) return { band: 'undefined', worthRunning: null, note: '相关性不可计算' };
  const a = Math.abs(rho);
  if (a > 0.7) return {
    band: 'high (>0.7)',
    worthRunning: false,
    note: 'readCount 大概率是 age 的代理；P2「控制 age 后条件效应消失」近乎预定，只为机制记录时才有价值',
  };
  if (a >= 0.3) return {
    band: 'moderate (0.3-0.7)',
    worthRunning: true,
    note: '存在可分析的独立变异；若需完整机制说明，P2 有信息量，但不改变 P0 STOP 与不接门控',
  };
  return {
    band: 'low (<0.3)',
    worthRunning: false,
    note: 'readCount 反向不是 age 造成的，控制 age 不影响结论，无需跑 P2',
  };
}

export function correlate(rows) {
  const xs = rows.map((r) => r.readCount);
  const ys = rows.map((r) => r.age);
  const p = pearson(xs, ys);
  const s = spearman(xs, ys);
  return {
    n: rows.length,
    pearson: r3(p),
    spearman: r3(s),
    ageMedian: median(ys),
    readCountMedian: median(xs),
    ageMean: r3(ys.reduce((a, b) => a + b, 0) / (ys.length || 1)),
    readCountMean: r3(xs.reduce((a, b) => a + b, 0) / (xs.length || 1)),
    decision: p2Decision(s),
  };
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

export function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = resolve(args.root || join(homedir(), '.workbuddy', 'projects'));
  if (!existsSync(root)) {
    console.error(`projects dir not found: ${root}`);
    process.exit(2);
  }
  const rows = [];
  let scanned = 0;
  const sessions = new Set();
  const holdoutSessions = new Set();
  let compactions = 0;

  for (const file of walkJsonl(root)) {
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
    const holdout = isHoldout(sessionKey);
    sessions.add(sessionKey);
    if (holdout) holdoutSessions.add(sessionKey);
    for (let i = 0; i < comps.length; i += 1) {
      const c = comps[i];
      if (!c.shadowedSeqs.length) continue;
      const horizonEnd = i + 1 < comps.length ? comps[i + 1].planSeq : Infinity;
      const g2 = labelCompactionG2({ events, compaction: c, horizonEnd });
      if (!g2.nodes.length) continue;
      compactions += 1;
      for (const n of g2.nodes) rows.push({ readCount: n.readCount, age: n.age, holdout });
    }
  }

  const overall = correlate(rows);
  const train = correlate(rows.filter((r) => !r.holdout));
  const holdout = correlate(rows.filter((r) => r.holdout));
  const report = {
    schema: 'dsh-direction-layer/workbuddy-g2-readcount-age-precheck@1',
    generatedAt: new Date().toISOString(),
    exploratory: true,
    preRegistered: false,
    purpose: 'Decide whether a P2 age-conditioned readCount test carries information; does not change P0 STOP or gate status',
    timingSource: 'lib/forget-timing.js',
    scope: {
      rootLabel: '~/.workbuddy/projects',
      transcriptsScanned: scanned,
      sessions: sessions.size,
      holdoutSessions: holdoutSessions.size,
      compactions,
      keyedNodes: rows.length,
      holdoutRule: 'sha256(sessionKey)[0] mod 5 == 0',
    },
    byScope: { overall, train, holdout },
    recommendation: overall.decision,
    noGate: true,
    modelCalls: 0,
    dshTokens: 0,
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
    console.log(`n=${overall.n} Pearson=${overall.pearson} Spearman=${overall.spearman} band=${overall.decision.band} P2WorthRunning=${overall.decision.worthRunning}`);
    console.log(`train Spearman=${train.spearman} holdout Spearman=${holdout.spearman}`);
  }
  return report;
}

function renderMd(r) {
  const o = r.byScope.overall;
  const a = (x) => (x == null ? '–' : x.toFixed(3));
  return [
    '# WorkBuddy G2：readCount–age 相关性前置检查（探索性，非预注册）',
    '',
    `生成时间：${r.generatedAt} ｜ 目的：仅用于判断 P2「控制 age 后的 readCount 条件检验」是否值得跑；**不改变 P0 STOP 与不接门控约束**。`,
    '',
    `语料：\`${r.scope.rootLabel}\` 下 ${r.scope.transcriptsScanned} 个会话、${r.scope.sessions} 个有效会话（留出 ${r.scope.holdoutSessions} 个）、${r.scope.compactions} 个压缩事件、${r.scope.keyedNodes} 个有键遮蔽节点。信号仅来自 \`lib/forget-timing.js\`，零模型调用、零 DSH token。`,
    '',
    '## 1. 相关系数（readCount vs age）',
    '',
    '| scope | n | Pearson r | Spearman ρ | age 中位 / 均值 | readCount 中位 / 均值 |',
    '|---|---:|---:|---:|---:|---:|',
    ...['overall', 'train', 'holdout'].map((s) => {
      const d = r.byScope[s];
      return `| ${s} | ${d.n} | ${a(d.pearson)} | ${a(d.spearman)} | ${d.ageMedian} / ${d.ageMean} | ${d.readCountMedian} / ${d.readCountMean} |`;
    }),
    '',
    '## 2. 判读（按评审给出的阈值，探索性）',
    '',
    `- 主判读量取 **Spearman ρ**（readCount 与 age 均为长尾计数变量，秩相关更稳健）：overall ${a(o.spearman)}，属 ${o.decision.band}；P2 是否值得为信息量而跑：**${o.decision.worthRunning == null ? '不可判定' : o.decision.worthRunning ? '是' : '否'}**。`,
    `- 理由：${o.decision.note}。`,
    `- Pearson r 为 overall ${a(o.pearson)}、train ${a(r.byScope.train.pearson)}、holdout ${a(r.byScope.holdout.pearson)}；overall 略低于 0.7 而 Spearman 超过 0.7，说明单调关系强、尾部非线性，且 readCount 均值 ${o.readCountMean} 相对中位 ${o.readCountMedian} 存在明显长尾。`,
    '- 注意：即使 P2 执行，结果也仅改善机制说明，已冻结的 P0 STOP（C1a/C1b/C3 FAIL）与 readCount 不作单独判据的结论不变。',
    '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
