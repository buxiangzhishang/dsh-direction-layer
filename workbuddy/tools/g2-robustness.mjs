/**
 * WorkBuddy G2 P1 robustness: session-level holdout + exposure-matched stratification.
 *
 * Offline, read-only on local transcripts. Zero model calls, zero DSH tokens,
 * no gate integration. Frozen design: docs/WB-G2-P1-ROBUSTNESS-20270101.md.
 *
 *   node workbuddy/tools/g2-robustness.mjs \
 *     [--root=<projects dir>] [--json=<out.json>] [--md=<out.md>] [--quiet]
 */
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseTranscriptJsonl, buildEvents, extractCompactions, shortHash } from '../lib/transcript-adapter.mjs';
import { labelCompactionG2, auc } from '../lib/g2-rereference.mjs';
import { isHoldout } from './g2-gap-only-replay.mjs';

export const PRE_REG = 'docs/WB-G2-P1-ROBUSTNESS-20270101.md';
export const WINDOW_BINS = [
  [0, 10], [10, 25], [25, 60], [60, 150], [150, Infinity],
];
export const WINDOW_LABELS = ['W0 [0,10)', 'W1 [10,25)', 'W2 [25,60)', 'W3 [60,150)', 'W4 [150,inf)'];
export const NODE_BINS = [[4, 10], [10, 25], [25, 60], [60, Infinity]];
export const NODE_LABELS = ['N0 [4,10)', 'N1 [10,25)', 'N2 [25,60)', 'N3 [60,inf)'];
export const NODE_MIN_CALLS = 4;
export const MIN_STRATUM_POS = 10;
export const SCOPES = ['overall', 'train', 'holdout'];
export const LABELS = ['needed', 'reuse'];
export const SIGNALS = ['recencyGap', 'readCount', 'recencyAge', 'prePlanReferenced'];

const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
const rate = (num, den) => (den ? r3(num / den) : null);

/** Frozen session-level holdout rule, shared verbatim with P0 pre-registration. */
export function holdoutOf(sessionKey) {
  return isHoldout(sessionKey);
}

/** Bin index for [lo, hi) boundaries, or -1 when out of range. */
export function binOf(value, bins) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return -1;
  for (let i = 0; i < bins.length; i += 1) {
    if (value >= bins[i][0] && value < bins[i][1]) return i;
  }
  return -1;
}

export function scoreOf(node, signal) {
  switch (signal) {
    case 'recencyGap': return node.gap == null ? Number.MIN_SAFE_INTEGER : -node.gap;
    case 'recencyAge': return -node.age;
    case 'readCount': return node.readCount;
    case 'prePlanReferenced': return node.prePlanReferenced ? 1 : 0;
    default: return null;
  }
}

/**
 * Stratified Mann-Whitney AUC (ties = 0.5 via lib/g2-rereference.mjs#auc).
 * Only compares positive-negative pairs inside the same exposure stratum:
 *   auc = sum_k wins_k / sum_k (pos_k * neg_k).
 * Returns null when no stratum has both classes.
 */
export function stratifiedAuc(rows, signal, label) {
  const byBin = new Map();
  for (const row of rows) {
    if (row.bin == null || row.bin < 0) continue;
    const s = scoreOf(row, signal);
    if (typeof s !== 'number' || !Number.isFinite(s)) continue;
    const k = byBin.get(row.bin) || [];
    k.push({ s, y: Boolean(row[label]) ? 1 : 0 });
    byBin.set(row.bin, k);
  }
  const strata = [...byBin.entries()].sort((a, b) => a[0] - b[0]).map(([bin, items]) => {
    const pos = items.filter((x) => x.y === 1).length;
    const neg = items.length - pos;
    const a = auc(items.map((x) => x.s), items.map((x) => x.y));
    return { bin, n: items.length, pos, neg, pairs: pos * neg, auc: r3(a), interpretable: pos >= MIN_STRATUM_POS };
  });
  let wins = 0;
  let pairs = 0;
  for (const [, items] of [...byBin.entries()].sort((a, b) => a[0] - b[0])) {
    const pos = items.filter((x) => x.y === 1);
    const neg = items.filter((x) => x.y === 0);
    if (!pos.length || !neg.length) continue;
    let w = 0;
    for (const p of pos) {
      for (const n of neg) {
        if (p.s > n.s) w += 1;
        else if (p.s === n.s) w += 0.5;
      }
    }
    wins += w;
    pairs += pos.length * neg.length;
  }
  return { auc: pairs ? r3(wins / pairs) : null, pairs, strata };
}

export function rawAuc(rows, signal, label) {
  const valid = rows.filter((r) => {
    const s = scoreOf(r, signal);
    return typeof s === 'number' && Number.isFinite(s);
  });
  return r3(auc(valid.map((r) => scoreOf(r, signal)), valid.map((r) => Boolean(r[label]))));
}

function signalBlock(rows, label) {
  const out = {};
  for (const signal of SIGNALS) {
    const raw = rawAuc(rows, signal, label);
    const window = stratifiedAuc(rows.map((r) => ({ ...r, bin: r.windowBin })), signal, label);
    const node = stratifiedAuc(rows.map((r) => ({ ...r, bin: r.nodeBin })), signal, label);
    out[signal] = {
      raw,
      windowStratified: window.auc,
      windowDelta: raw != null && window.auc != null ? r3(raw - window.auc) : null,
      windowPairs: window.pairs,
      nodeStratified: node.auc,
      nodeDelta: raw != null && node.auc != null ? r3(raw - node.auc) : null,
      nodePairs: node.pairs,
    };
  }
  return { label, n: rows.length, positive: rows.filter((r) => Boolean(r[label])).length, signals: out };
}

export function scopeReport(rows) {
  return {
    byScope: {
      overall: Object.fromEntries(LABELS.map((l) => [l, signalBlock(rows, l)])),
      train: Object.fromEntries(LABELS.map((l) => [l, signalBlock(rows.filter((r) => !r.holdout), l)])),
      holdout: Object.fromEntries(LABELS.map((l) => [l, signalBlock(rows.filter((r) => r.holdout), l)])),
    },
    strata: Object.fromEntries(SCOPES.map((s) => {
      const subset = s === 'overall' ? rows : rows.filter((r) => (s === 'holdout') === r.holdout);
      return [s, Object.fromEntries(LABELS.map((l) => [l, {
        window: stratifiedAuc(subset.map((r) => ({ ...r, bin: r.windowBin })), 'recencyGap', l).strata.map((x) => ({ ...x, label: WINDOW_LABELS[x.bin] })),
        node: stratifiedAuc(subset.map((r) => ({ ...r, bin: r.nodeBin })), 'recencyGap', l).strata.map((x) => ({ ...x, label: NODE_LABELS[x.bin] })),
      }]))];
    })),
  };
}

/** Frozen verdict rules R1-R4 (diagnostic only; P0 STOP is unchanged). */
export function verdicts(byScope, scope = null) {
  const get = (scope, label, signal, key) => byScope[scope]?.[label]?.signals?.[signal]?.[key] ?? null;
  const gt = (x) => x != null && x > 0.5;
  const le = (x) => x != null && x <= 0.5;
  const R1 = ['needed', 'reuse'].every((l) =>
    gt(get('train', l, 'recencyGap', 'raw')) && gt(get('holdout', l, 'recencyGap', 'raw')));
  const R2 = SCOPES.every((s) => LABELS.every((l) => gt(get(s, l, 'recencyGap', 'windowStratified'))));
  const R3 = ['train', 'holdout', 'overall'].every((s) => LABELS.every((l) =>
    le(get(s, l, 'readCount', 'raw')) && le(get(s, l, 'readCount', 'windowStratified'))));
  const side = (x) => (x == null ? null : (x > 0.5 ? 'pos' : 'nonpos'));
  const R4 = ['train', 'holdout', 'overall'].every((s) => ['recencyGap', 'readCount'].every((sig) =>
    ['raw', 'windowStratified'].every((key) =>
      side(get(s, 'needed', sig, key)) === side(get(s, 'reuse', sig, key)))));
  return {
    R1_sessionHoldout: R1,
    R2_exposureStratified: R2,
    R3_readCountReverseRobust: R3,
    R4_labelConsistency: R4,
    robust: R1 && R2 && R3,
    R1_holdoutPower: 'insufficient',
    note: `仅作诊断稳健性判读：R1 成立但 holdout 仅 ${scope ? `${scope.holdoutSessions} 个会话 / ${scope.holdoutCompactions} 个压缩事件` : '少数会话'}，样本量不足以支撑独立功效，holdout 结果仅作为「无反向」的证据，不作为独立复现；P0 STOP（C1a/C1b/C3 FAIL）保持冻结，任何信号均不接入门控、不微调阈值。`,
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
  const files = walkJsonl(root);
  const rows = [];
  let scanned = 0;
  let withCompaction = 0;
  const sessions = new Set();
  const holdoutSessions = new Set();
  let compactions = 0;
  let holdoutCompactions = 0;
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
    const holdout = holdoutOf(sessionKey);
    sessions.add(sessionKey);
    if (holdout) holdoutSessions.add(sessionKey);

    for (let i = 0; i < comps.length; i += 1) {
      const c = comps[i];
      if (!c.shadowedSeqs.length) continue;
      const horizonEnd = i + 1 < comps.length ? comps[i + 1].planSeq : Infinity;
      const g2 = labelCompactionG2({ events, compaction: c, horizonEnd });
      if (!g2.nodes.length) continue;
      compactions += 1;
      if (holdout) holdoutCompactions += 1;
      const horizonCallSeqs = events
        .filter((e) => e.type === 'tool/call' && e.seq > c.planSeq && e.seq < horizonEnd)
        .map((e) => e.seq);
      const horizonCalls = g2.horizonCalls;
      const windowBin = binOf(horizonCalls, WINDOW_BINS);
      for (const n of g2.nodes) {
        const callsAfter = horizonCallSeqs.filter((s) => s > Math.max(n.seq, c.planSeq)).length;
        rows.push({
          ...n,
          holdout,
          horizonCalls,
          windowBin,
          callsAfter,
          // Every shadowed node has seq < planSeq, so callsAfter == horizonCalls
          // within one compaction window; S-node only varies the bin boundaries.
          nodeBin: callsAfter >= NODE_MIN_CALLS ? binOf(callsAfter, NODE_BINS) : -1,
        });
      }
    }
  }

  const s = scopeReport(rows);
  const report = {
    schema: 'dsh-direction-layer/workbuddy-g2-robustness@1',
    generatedAt: new Date().toISOString(),
    preRegistration: PRE_REG,
    timingSource: 'lib/forget-timing.js',
    scope: {
      rootLabel: '~/.workbuddy/projects',
      transcriptsScanned: scanned,
      transcriptsWithCompaction: withCompaction,
      badLines: badLinesTotal,
      sessions: sessions.size,
      holdoutSessions: holdoutSessions.size,
      compactions,
      holdoutCompactions,
      keyedNodes: rows.length,
      holdoutNodes: rows.filter((r) => r.holdout).length,
      holdoutRule: 'sha256(sessionKey)[0] mod 5 == 0 (identical to P0 pre-registration)',
    },
    method: {
      labels: 'needed = reread|research|repoint (broad); reuse = reread|research (conservative)',
      primaryStratum: 'S-window: #tool/call in (planSeq, nextPlanSeq), frozen bins [0,10) [10,25) [25,60) [60,150) [150,inf)',
      auxiliaryStratum: 'S-node: #tool/call after max(nodeSeq,planSeq) within horizon, min 4, bins [4,10) [10,25) [25,60) [60,inf); equals horizonCalls for all shadowed nodes (nodeSeq < planSeq), so it is a bin-boundary sensitivity only, not an independent exposure dimension',
      statistic: 'Mann-Whitney U AUC with ties=0.5 (lib/g2-rereference.mjs#auc); stratified AUC = sum_k wins_k / sum_k(pos_k*neg_k), comparing positives and negatives only inside the same exposure stratum',
      noGate: true,
      modelCalls: 0,
      dshTokens: 0,
    },
    frozenBins: { window: WINDOW_LABELS, node: NODE_LABELS, nodeMinCalls: NODE_MIN_CALLS },
    byScope: s.byScope,
    strata: s.strata,
    verdicts: verdicts(s.byScope, {
      holdoutSessions: holdoutSessions.size,
      holdoutCompactions,
    }),
    honestBoundaries: [
      'Session-level holdout prevents same-session event leakage but is not an independent user cohort; R1 holds yet holdout power is insufficient (few sessions/batches), so holdout is evidence of "no reversal" only, NOT an independent replication.',
      `Strata with n_pos < ${MIN_STRATUM_POS} are marked uninterpretable and excluded from reading (e.g. overall.reuse W0 has 4 positives); aggregated stratified AUC is dominated by high-count strata and remains valid.`,
      'Stratification controls observable tool-call exposure only; task semantics and model policy remain uncontrolled confounders.',
      'needed/reuse are resource-key string matches, not semantic reuse; high AUC does not imply deployability (P0 STOP on C1a/C1b/C3 remains frozen).',
      'S-node shares the same callsAfter=horizonCalls value as S-window for every shadowed node; it only tests alternative bin boundaries.',
      'No model calls, zero DSH tokens, no gate integration, no threshold retuning; span-level reference is never used.',
    ],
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
    const v = report.verdicts;
    console.log(`sessions=${report.scope.sessions} holdout=${report.scope.holdoutSessions} compactions=${compactions} nodes=${rows.length} holdoutNodes=${report.scope.holdoutNodes}`);
    for (const l of LABELS) {
      const g = report.byScope.overall[l].signals.recencyGap;
      const rc = report.byScope.overall[l].signals.readCount;
      console.log(`[${l}] recencyGap raw=${g.raw} windowStrat=${g.windowStratified} (delta ${g.windowDelta}) | readCount raw=${rc.raw} windowStrat=${rc.windowStratified}`);
    }
    console.log(`verdicts: R1=${v.R1_sessionHoldout} R2=${v.R2_exposureStratified} R3=${v.R3_readCountReverseRobust} R4=${v.R4_labelConsistency} | P0 STOP unchanged`);
  }
  return report;
}

function renderMd(r) {
  const a = (x) => (x == null ? '–' : x.toFixed(3));
  const p = (x) => (x == null ? '–' : `${(x * 100).toFixed(1)}%`);
  const v = r.verdicts;
  const sigRow = (scope, label, signal) => {
    const d = r.byScope[scope][label].signals[signal];
    return `| ${scope} | ${label} | ${a(d.raw)} | ${a(d.windowStratified)} | ${a(d.windowDelta)} | ${a(d.nodeStratified)} | ${d.windowPairs} |`;
  };
  return [
    '# WorkBuddy G2 P1：会话级留出与曝光匹配稳健性',
    '',
    `生成时间：${r.generatedAt} ｜ 预注册：\`${r.preRegistration}\`（运行前冻结）`,
    '',
    `语料：\`${r.scope.rootLabel}\` 下 ${r.scope.transcriptsScanned} 个会话、${r.scope.transcriptsWithCompaction} 个含压缩；${r.scope.sessions} 个有效会话（留出 ${r.scope.holdoutSessions} 个）、${r.scope.compactions} 个压缩事件（留出 ${r.scope.holdoutCompactions} 个）、${r.scope.keyedNodes} 个有键遮蔽节点（留出 ${r.scope.holdoutNodes} 个）。零模型调用、零 DSH token、未接门控。`,
    '',
    '## 1. 冻结口径',
    '',
    `- 信号仅来自 \`lib/forget-timing.js#computeForgetTiming\`（\`seq < planSeq\`）；结果标签仅来自 \`workbuddy/lib/g2-rereference.mjs#labelCompactionG2\`（\`(planSeq, nextPlanSeq)\`）。`,
    '- 会话级留出：`sha256(sessionKey)[0] mod 5 == 0`（与 P0 完全相同）；同一会话所有压缩事件同属一边。',
    `- 主口径 S-window：按窗口 \`#tool/call in (planSeq, horizonEnd)\` 分层，固定分箱 ${r.frozenBins.window.join('、')}；分层 AUC = Σ层内 wins / Σ层内(pos×neg)，只比较同层内阳性-阴性对。`,
    `- 辅助口径 S-node（非判据）：${r.frozenBins.node.join('、')}，最少 ${r.frozenBins.nodeMinCalls} 次调用；因遮蔽节点 \`seq < planSeq\`，\`callsAfter\` 恒等于窗口 \`horizonCalls\`，故仅检验分箱边界敏感性。`,
    '',
    '## 2. 稳健性判读（R1–R4，诊断性质）',
    '',
    '| 规则 | 判读 |',
    '|---|---|',
    `| R1 会话级留出：train 与 holdout 的 recencyGap AUC 均 >0.500 | **${v.R1_sessionHoldout ? '成立（功效不足，见下）' : '不成立'}** |`,
    `| R2 曝光分层：overall/train/holdout × 双标签分层 AUC 均 >0.500 | **${v.R2_exposureStratified ? '成立' : '不成立'}** |`,
    `| R3 readCount 反向稳健：留出与分层 AUC 均 ≤0.500 | **${v.R3_readCountReverseRobust ? '成立' : '不成立'}** |`,
    `| R4 双标签方向一致 | **${v.R4_labelConsistency ? '成立' : '不成立'}** |`,
    '',
    `> **R1 功效边界**：holdout 仅 ${r.scope.holdoutSessions} 个会话 / ${r.scope.holdoutCompactions} 个压缩事件，有效可比对数远小于 train；R1 成立但样本量不足以支撑独立功效，holdout 结果仅作为「无反向」的证据，**不作为独立复现**。`,
    '',
    '> **P0 STOP 不变**：P0（C1a/C1b/C3 FAIL）保持冻结，任何信号均不接入门控、不微调阈值。',
    '',
    '## 3. recencyGap：未分层 vs 曝光匹配分层',
    '',
    '| scope | label | raw AUC | S-window 分层 AUC | Δ (raw−strat) | S-node 分层 AUC | 窗口有效可比对数 |',
    '|---|---|---:|---:|---:|---:|---:|',
    ...SCOPES.flatMap((s) => LABELS.map((l) => sigRow(s, l, 'recencyGap'))),
    '',
    '> 本表为按层内可比对数加权的聚合分层 AUC（只在同曝光层内配对），非单层 AUC 平均；单层阳性数过小者按不可解读处理，见 §6。',
    '',
    '## 4. readCount：留出与曝光分层下的方向',
    '',
    '| scope | label | raw AUC | S-window 分层 AUC | Δ (raw−strat) | S-node 分层 AUC | 窗口有效可比对数 |',
    '|---|---|---:|---:|---:|---:|---:|',
    ...SCOPES.flatMap((s) => LABELS.map((l) => sigRow(s, l, 'readCount'))),
    '',
    '## 5. 其余信号（观测，不参与判据）',
    '',
    '| scope | label | signal | raw AUC | S-window 分层 AUC |',
    '|---|---|---|---:|---:|',
    ...SCOPES.flatMap((s) => LABELS.flatMap((l) => ['recencyAge', 'prePlanReferenced'].map((sig) => {
      const d = r.byScope[s][l].signals[sig];
      return `| ${s} | ${l} | ${sig} | ${a(d.raw)} | ${a(d.windowStratified)} |`;
    }))),
    '',
    `## 6. recencyGap 分层明细（窗口曝光层，n_pos < ${MIN_STRATUM_POS} 标记为不可解读）`,
    '',
    '| scope / label | 层 | n | n_pos | n_neg | AUC |',
    '|---|---|---:|---:|---:|---|',
    ...SCOPES.flatMap((s) => LABELS.flatMap((l) => r.strata[s][l].window.map((x) =>
      `| ${s} · ${l} | ${x.label} | ${x.n} | ${x.pos} | ${x.neg} | ${x.interpretable ? a(x.auc) : `不可解读（n_pos=${x.pos}<${MIN_STRATUM_POS}）`} |`))),
    '',
    `> 小样本子层的 AUC 不进入解读（如 \`overall · reuse · W0\` 仅 ${r.strata.overall.reuse.window[0]?.pos} 个阳性）；主判读以 §3 的加权分层 AUC 与双标签方向为准，其权重为层内可比对数，小阳性层占比极低。`,
    '',
    '## 7. 诚实边界',
    '',
    ...r.honestBoundaries.map((b) => `- ${b}`),
    '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
