/**
 * WorkBuddy G2 gap-only shadow replay (pre-registered protocol).
 *
 *   node workbuddy/tools/g2-gap-only-replay.mjs \
 *     [--root=<projects dir>] [--json=<out.json>] [--md=<out.md>] [--quiet]
 *
 * Protocol frozen in docs/WB-G2-GAP-ONLY-PREREG-20270101.md:
 *   - single-source timing: lib/forget-timing.js (pre-plan only, node-level gap)
 *   - outcomes: workbuddy/lib/g2-rereference.mjs labelCompactionG2 (post-plan only)
 *   - policy: GAP_PROTECT=16, split evictable runs, shared amortizationGate(factor=2),
 *             whole-reject fallback, TOKEN_CHARS=4
 *   - primary cost model M-abstract: tombstoneChars=64 (DSH recordForget semantics)
 *   - non-criterion sensitivity M-host: tombstoneChars=observed summaryChars
 *   - session-level holdout: sha256(sessionKey)[0] mod 5 == 0
 *   - zero model calls, zero DSH tokens, read-only, no gate integration
 *
 * Post-hoc diagnostics (degrade-node / execute-split) are computed separately
 * and explicitly labeled as not changing the pre-registered STOP/PASS decision.
 */
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseTranscriptJsonl, buildEvents, extractCompactions, shortHash, SURFACE_NODE_TYPES } from '../lib/transcript-adapter.mjs';
import { labelCompactionG2 } from '../lib/g2-rereference.mjs';
import { splitForgetBatch, GAP_PROTECT, TOKEN_CHARS, FALLBACK_MODE } from '../../experiments/ab/lib/g2-gap-only-split.mjs';
import { AMORTIZATION_FACTOR } from '../../lib/amortization.js';

export const PRE_REG = 'docs/WB-G2-GAP-ONLY-PREREG-20270101.md';
export const TOMBSTONE_CHARS = 64;
export const HOLDOUT_MOD = 5;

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

const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
const rate = (num, den) => (den ? r3(num / den) : null);
const pct = (x) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
const num = (x) => (x == null ? '—' : x.toLocaleString('en-US'));

export function isHoldout(sessionKey) {
  return createHash('sha256').update(String(sessionKey)).digest()[0] % HOLDOUT_MOD === 0;
}

export function surfaceChars(ev) {
  if (!ev || !SURFACE_NODE_TYPES.has(ev.type)) return 0;
  if (ev.type === 'tool/result') return ev.data?.chars ?? 0;
  const content = ev.type === 'assistant/message'
    ? ev.data?.message?.content
    : ev.data?.content;
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  return content.reduce((a, b) => a + (typeof b?.text === 'string' ? b.text.length : 0), 0);
}

export function buildBatch({ events, c, horizonEnd, tombstoneChars, fallbackMode }) {
  const g2 = labelCompactionG2({ events, compaction: c, horizonEnd });
  if (!g2.nodes.length) return null;
  const slice = c.shadowedSeqs;
  const charsBySeq = new Map(
    events.filter((e) => SURFACE_NODE_TYPES.has(e.type)).map((e) => [e.seq, surfaceChars(e)]),
  );
  // Frozen pre-registration definition: surface node chars strictly after the
  // last shadowed node and before planSeq. extractCompactions already puts every
  // surface node of (windowStart, planSeq) into shadowedSeqs, so this is 0.
  const lastShadowed = slice[slice.length - 1] ?? -1;
  const tailChars = events
    .filter((e) => SURFACE_NODE_TYPES.has(e.type) && e.seq > lastShadowed && e.seq < c.planSeq)
    .reduce((a, e) => a + surfaceChars(e), 0);
  const labelNodes = g2.nodes.map((n) => ({ seq: n.seq, gap: n.gap, needed: n.needed }));
  return splitForgetBatch({
    slice, charsBySeq, labelNodes, tombstoneChars, tailChars,
    gapThreshold: GAP_PROTECT, factor: AMORTIZATION_FACTOR, fallbackMode,
  });
}

export function aggregate(rows) {
  const sum = (k) => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
  const b0FalseForgets = sum('falseForgetsFull');
  const falseForgetsSplit = sum('falseForgetsSplit');
  const savedNeeded = sum('savedNeeded');
  const extraContextChars = sum('extraContextChars');
  const fullReleaseChars = sum('fullReleaseChars');
  const splitReleaseChars = sum('splitReleaseChars');
  const evictableBatches = rows.filter((r) => r.evictableNodes > 0).length;
  const gatePassBatches = rows.filter((r) => r.evictableNodes > 0 && r.splitGateAllow).length;
  const c1a = falseForgetsSplit / Math.max(1, b0FalseForgets);
  const c1b = savedNeeded / Math.max(1, b0FalseForgets);
  const c2a = savedNeeded ? extraContextChars / savedNeeded : null;
  const c2b = fullReleaseChars ? extraContextChars / fullReleaseChars : null;
  const c3 = rate(gatePassBatches, evictableBatches);
  const identityMaxDiff = rows.reduce(
    (m, r) => Math.max(m, Math.abs(extraContextCharsOf(r) - (r.fullReleaseChars - (r.applied ? r.splitReleaseChars : 0)))), 0,
  );
  return {
    batches: rows.length,
    appliedBatches: rows.filter((r) => r.applied).length,
    gateRejectedBatches: rows.filter((r) => !r.applied && r.evictableNodes > 0).length,
    allProtectedBatches: rows.filter((r) => !r.applied && r.evictableNodes === 0).length,
    shadowedNodes: sum('shadowedNodes'),
    keyedNodes: sum('keyedNodes'),
    neededNodes: sum('neededNodes'),
    evictableNodes: sum('evictableNodes'),
    evictedNodes: sum('evictedNodes'),
    protectedNodes: sum('protectedNodes'),
    tombstoneRuns: sum('tombstoneRuns'),
    b0FalseForgets,
    falseForgetsSplit,
    savedNeeded,
    protectedNeeded: sum('protectedNeeded'),
    protectedNonNeeded: sum('protectedNonNeeded'),
    extraContextChars,
    extraProtectedChars: sum('extraProtectedChars'),
    extraTombstoneChars: sum('extraTombstoneChars'),
    extraFallbackChars: sum('extraFallbackChars'),
    fullReleaseChars,
    splitReleaseChars,
    actualReleaseChars: splitReleaseChars,
    fullReleaseTokens: sum('fullReleaseTokens'),
    fullRewriteTokens: sum('fullRewriteTokens'),
    splitReleaseTokens: sum('splitReleaseTokens'),
    splitRewriteTokens: sum('splitRewriteTokens'),
    fullGateAllowBatches: rows.filter((r) => r.fullGateAllow).length,
    evictableBatches,
    gatePassBatches,
    c1a: r3(c1a),
    c1b: r3(c1b),
    c2a: r3(c2a),
    c2b: r3(c2b),
    c3,
    identityMaxDiff,
    appliedUnitCost: (() => {
      const applied = rows.filter((r) => r.applied);
      const saved = applied.reduce((a, r) => a + r.protectedNeeded, 0);
      const extra = applied.reduce((a, r) => a + extraContextCharsOf(r), 0);
      return rate(extra, saved);
    })(),
    fallbackUnitCost: (() => {
      const rejected = rows.filter((r) => !r.applied && r.evictableNodes > 0);
      const saved = rejected.reduce((a, r) => a + r.neededNodes, 0);
      const extra = rejected.reduce((a, r) => a + extraContextCharsOf(r), 0);
      return rate(extra, saved);
    })(),
    perBatchC2bOver50: rows.filter((r) => r.fullReleaseChars > 0 && extraContextCharsOf(r) / r.fullReleaseChars > 0.5).length,
  };
}

function extraContextCharsOf(r) {
  return r.extraContextChars;
}

export function verdict(agg) {
  const checks = {
    C1a: agg.b0FalseForgets > 0 && agg.c1a <= 0.25,
    C1b: agg.b0FalseForgets > 0 && agg.c1b >= 0.80,
    C2a: agg.c2a != null && agg.c2a <= 3000,
    C2b: agg.c2b != null && agg.c2b <= 0.5,
    C3: agg.c3 != null && agg.c3 >= 0.8,
  };
  return { checks, pass: Object.values(checks).every(Boolean) };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = resolve(args.root || join(homedir(), '.workbuddy', 'projects'));
  if (!existsSync(root)) {
    console.error(`projects dir not found: ${root}`);
    process.exit(2);
  }
  const files = walkJsonl(root);
  const primary = [];
  const mhost = [];
  const postHoc = { degradeNode: [], executeSplit: [] };
  const byKind = { path: [], command: [] };
  const byModel = new Map();
  let scanned = 0;
  let withCompaction = 0;
  let summaryCharsMissing = 0;
  let tailCharsTotal = 0;
  const holdoutSessions = new Set();

  for (const file of files) {
    let text;
    try {
      if (statSync(file).size === 0) continue;
      text = readFileSync(file, 'utf8');
    } catch { continue; }
    scanned += 1;
    if (!text.includes('<cb_summary>')) continue;
    let events, comps, sessionKey;
    try {
      const parsed = parseTranscriptJsonl(text);
      ({ events } = buildEvents(parsed.records));
      comps = extractCompactions(events);
      sessionKey = parsed.records[0]?.raw?.sessionId ? shortHash(parsed.records[0].raw.sessionId) : shortHash(file);
    } catch { continue; }
    if (!comps.length) continue;
    withCompaction += 1;
    const split = isHoldout(sessionKey);
    if (split) holdoutSessions.add(sessionKey);
    let model = 'unknown';
    for (const e of events) {
      if (e.type === 'assistant/message' && e.data?.model) { model = e.data.model; break; }
    }
    const callNameByCallId = new Map(
      events.filter((e) => e.type === 'tool/call' && e.data?.callId).map((e) => [e.data.callId, e.data.name ?? null]),
    );
    const origToolByResultSeq = new Map(
      events.filter((e) => e.type === 'tool/result').map((e) => [e.seq, e.data?.toolCallId ? (callNameByCallId.get(e.data.toolCallId) ?? '?') : '?']),
    );
    const SHELL = new Set(['Bash', 'PowerShell', 'bash', 'powershell']);

    for (let i = 0; i < comps.length; i += 1) {
      const c = comps[i];
      if (!c.shadowedSeqs.length) continue;
      const horizonEnd = i + 1 < comps.length ? comps[i + 1].planSeq : Infinity;
      const common = { sessionKey, split: split ? 'holdout' : 'train', model, planSeq: c.planSeq };
      const row = buildBatch({ events, c, horizonEnd, tombstoneChars: TOMBSTONE_CHARS, fallbackMode: FALLBACK_MODE.WHOLE_REJECT });
      if (!row) continue;
      tailCharsTotal += row.tailChars;
      primary.push({ ...common, ...row, tombstoneChars: TOMBSTONE_CHARS, costModel: 'M-abstract' });

      const g2 = labelCompactionG2({ events, compaction: c, horizonEnd });
      const commandShare = g2.nodes.filter((n) => SHELL.has(origToolByResultSeq.get(n.seq))).length / Math.max(1, g2.nodes.length);
      const kind = commandShare >= 0.5 ? 'command' : 'path';
      byKind[kind].push(row);
      const mb = byModel.get(model) || [];
      mb.push(row);
      byModel.set(model, mb);

      if (c.summaryChars && c.summaryChars > 0) {
        const hrow = buildBatch({ events, c, horizonEnd, tombstoneChars: c.summaryChars, fallbackMode: FALLBACK_MODE.WHOLE_REJECT });
        if (hrow) mhost.push({ ...common, ...hrow, tombstoneChars: c.summaryChars, costModel: 'M-host' });
      } else summaryCharsMissing += 1;

      postHoc.degradeNode.push(buildBatch({ events, c, horizonEnd, tombstoneChars: TOMBSTONE_CHARS, fallbackMode: FALLBACK_MODE.DEGRADE_NODE }));
      postHoc.executeSplit.push(buildBatch({ events, c, horizonEnd, tombstoneChars: TOMBSTONE_CHARS, fallbackMode: FALLBACK_MODE.EXECUTE_SPLIT }));
    }
  }

  const groups = {
    overall: aggregate(primary),
    train: aggregate(primary.filter((r) => r.split === 'train')),
    holdout: aggregate(primary.filter((r) => r.split === 'holdout')),
  };
  const verdicts = {
    overall: verdict(groups.overall),
    train: verdict(groups.train),
    holdout: verdict(groups.holdout),
  };
  const decision = Object.values(verdicts).every((v) => v.pass)
    ? 'PASS: all pre-registered criteria met on overall, train and holdout; implementation feasibility analysis only, still no gate integration'
    : 'STOP: gap-only node-split does not meet the pre-registered criteria; keep timing signals observation-only, no threshold or criterion retuning';

  const report = {
    schema: 'wb-g2-gap-only-replay@1',
    generatedAt: new Date().toISOString(),
    preRegistration: PRE_REG,
    decision,
    frozenConstants: {
      GAP_PROTECT, TOKEN_CHARS, factor: AMORTIZATION_FACTOR,
      fallbackMode: FALLBACK_MODE.WHOLE_REJECT,
      primaryTombstoneChars: TOMBSTONE_CHARS,
      sessionHoldoutRule: `sha256(sessionKey)[0] mod ${HOLDOUT_MOD} == 0`,
      tailCharsDefinition: 'surface node chars strictly after last shadowed node and before planSeq',
    },
    scope: {
      rootLabel: root === join(homedir(), '.workbuddy', 'projects') ? '~/.workbuddy/projects' : root,
      transcriptsScanned: scanned,
      transcriptsWithCompaction: withCompaction,
      holdoutSessions: holdoutSessions.size,
      batches: primary.length,
      summaryCharsMissingForMHost: summaryCharsMissing,
      tailCharsTotal,
      modelCalls: 0,
      dshTokens: 0,
      gateIntegrated: false,
    },
    groups,
    verdicts,
    baselines: {
      B0: 'full-batch execution, no gap protection, single tombstone',
      B1: 'full-batch amortizationGate(factor=2) before split (reference)',
      B2: 'no forget at all (zero release, zero false forgets)',
    },
    criteria: {
      C1a: 'falseForgetsSplit / b0FalseForgets <= 0.25',
      C1b: 'savedNeeded / b0FalseForgets >= 0.80',
      C2a: 'extraContextChars / savedNeeded <= 3000',
      C2b: 'extraContextChars / fullReleaseChars <= 0.50',
      C3: 'gatePassBatches / evictableBatches >= 0.80',
      rule: 'overall AND train AND holdout must pass all five; otherwise STOP with no retuning',
    },
    mhostSensitivity: {
      note: 'NON-CRITERION sensitivity using observed host summaryChars per segment; never used for PASS/STOP',
      overall: aggregate(mhost),
      holdout: aggregate(mhost.filter((r) => r.split === 'holdout')),
    },
    postHocDiagnostics: {
      note: 'POST-HOC, STOP unchanged; degrade-node and execute-split are not the pre-registered policy',
      degradeNode: { overall: aggregate(postHoc.degradeNode.filter(Boolean)) },
      executeSplit: { overall: aggregate(postHoc.executeSplit.filter(Boolean)) },
      byKind: {
        path: aggregate(byKind.path),
        command: aggregate(byKind.command),
      },
      byModel: Object.fromEntries([...byModel.entries()].map(([m, rows]) => [m, aggregate(rows)])),
    },
    honestBoundaries: [
      'WorkBuddy 的 <cb_summary> 是宿主在约 50% 上下文阈值触发的自动压缩，不是方向层主动 forget；宿主可能保留未在 transcript 标记的尾部。',
      'needed 为资源键字符串级匹配（语义复用下界、字面再指向上界）；误忘减少表示「避免重指同一资源」，不等于任务成功率提升或「因遗忘导致失败」。',
      'tailChars 按冻结定义实测为 0（extractCompactions 的 shadowedSeqs 已覆盖 (windowStart, planSeq) 全部 surface 节点），与 DSH 的固定尾部结构不同，摊销账目更轻；这属于宿主机制差异，不得事后改判据。',
      'tombstoneChars=64 取自 DSH 单行墓碑可见字符的估算上界；M-host 按宿主实测 summaryChars 逐段计费，仅列敏感性，不参与 PASS/STOP。',
      '会话级留出按预注册哈希规则仅分到 2 个会话 / 17 批，留出统计功效有限；但总体与留出方向一致，且 C3 在两者均 FAIL。',
      'WorkBuddy 宿主不存在多段墓碑替换事务；本回放只评估机制可行性上界，实现前必须确认多段替换事务与缓存前缀语义。',
      'readCount 与 span 级引用均未使用；零模型调用、零 DSH token、只观测不接门控。',
    ],
  };

  if (args.json) {
    mkdirSync(dirname(resolve(args.json)), { recursive: true });
    writeFileSync(resolve(args.json), JSON.stringify(report, null, 2) + '\n');
  }
  if (args.md) {
    mkdirSync(dirname(resolve(args.md)), { recursive: true });
    writeFileSync(resolve(args.md), renderMarkdown(report));
  }
  if (!args.quiet) {
    console.log(`decision=${decision}`);
    console.log(`batches=${primary.length} keyed=${groups.overall.keyedNodes} needed=${groups.overall.neededNodes}`);
    for (const k of ['overall', 'holdout']) {
      const g = groups[k];
      console.log(`${k}: C1a=${g.c1a} C1b=${g.c1b} C2a=${g.c2a} C2b=${g.c2b} C3=${g.c3} verdict=${verdicts[k].pass ? 'PASS' : 'FAIL'}`);
    }
  }
}

function renderMarkdown(r) {
  const line = (label, g) => `| ${label} | ${num(g.batches)} | ${num(g.shadowedNodes)} | ${num(g.keyedNodes)} | ${num(g.neededNodes)} | ${num(g.b0FalseForgets)}→${num(g.falseForgetsSplit)} | ${num(g.savedNeeded)} | ${num(g.extraContextChars)} | ${num(g.c2a)} | ${pct(g.c2b)} | ${pct(g.c3)} (${g.gatePassBatches}/${g.evictableBatches}) |`;
  const vline = (label, a, v) => `| ${label} | ${pct(a.c1a)} | ${v.checks.C1a ? 'PASS' : 'FAIL'} | ${a.c1b} | ${v.checks.C1b ? 'PASS' : 'FAIL'} | ${num(a.c2a)} | ${v.checks.C2a ? 'PASS' : 'FAIL'} | ${pct(a.c2b)} | ${v.checks.C2b ? 'PASS' : 'FAIL'} | ${pct(a.c3)} (${a.gatePassBatches}/${a.evictableBatches}) | ${v.checks.C3 ? 'PASS' : 'FAIL'} | **${v.pass ? 'PASS' : 'FAIL'}** |`;
  const g = r.groups;
  return [
    '# WorkBuddy G2：gap-only 预注册影子回放（按节点拆分遗忘批次）',
    '',
    `生成时间：${r.generatedAt} ｜ 预注册：\`${r.preRegistration}\``,
    `语料：${r.scope.rootLabel} 下 ${r.scope.transcriptsScanned} 个会话，${r.scope.transcriptsWithCompaction} 个含压缩，${r.scope.batches} 个有效影子批次；会话级留出 ${r.scope.holdoutSessions} 个会话 / ${g.holdout.batches} 个批次（按预注册哈希规则所得，留出规模偏小，见 §5）。较 17:00 的 G2 报告（103 批 / 12,801 有键节点）新增 ${r.scope.batches - 103} 批，系本机 transcript 后续追加，判据未改。模型调用 0 / DSH token 0 / 未接门控。`,
    '',
    `**判定：${r.decision}**`,
    '',
    '## 1. 预注册口径（运行前冻结）',
    '',
    `- 保护规则：有键遮蔽节点中 plan 前节点级 \`gap <= ${r.frozenConstants.GAP_PROTECT}\` 保留；其余拆成极大连续可遗忘段，每段按完整 \`tombstoneChars = ${r.frozenConstants.primaryTombstoneChars}\` 计费（上界，不虚构更短墓碑）。`,
    `- 残余门：对可遗忘子集调用共享 \`amortizationGate(factor=${r.frozenConstants.factor})\`，\`TOKEN_CHARS=${r.frozenConstants.TOKEN_CHARS}\`；不通过则整批拒绝（whole-reject）。`,
    `- 成本账目：\`releaseChars = max(0, evictedChars - m × tombstoneChars)\`；\`rewriteChars = m × tombstoneChars + protectedCharsInRewrite + tailChars\`；\`tailChars\` 按冻结定义实测总计 ${num(r.scope.tailCharsTotal)} chars。`,
    `- Ground truth：\`needed = reread ∨ research ∨ repoint\`（资源键字符串级），仅覆盖有键遮蔽节点；\`readCount\` 与 span 级引用均未使用。`,
    `- 留出：\`${r.frozenConstants.sessionHoldoutRule}\`（同一会话全部批次同属一边）；判据要求总体、train、holdout 全部满足。`,
    '',
    '### 预注册判据与结论（每项给出实测值与 PASS/FAIL）',
    '',
    '| 分组 | C1a 剩余误忘 ≤25% | C1a | C1b 存活召回 ≥0.80 | C1b | C2a ≤3000 chars/needed | C2a | C2b 释放牺牲 ≤50% | C2b | C3 门通过 ≥80% | C3 | 判定 |',
    '|---|---:|---|---:|---|---:|---|---:|---|---:|---|---|',
    vline('overall', g.overall, r.verdicts.overall),
    vline('train', g.train, r.verdicts.train),
    vline('holdout', g.holdout, r.verdicts.holdout),
    '',
    '## 2. 主口径实测（M-abstract，tombstoneChars=64）',
    '',
    '| 分组 | 批次 | 遮蔽节点 | 有键节点 | needed | 误忘 B0→拆分 | 存活 needed | 额外保留 chars | C2a chars/needed | C2b 释放牺牲 | C3 门通过 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    line('overall', g.overall),
    line('train', g.train),
    line('holdout', g.holdout),
    '',
    `- 额外保留构成：受保护节点 ${num(g.overall.extraProtectedChars)} chars + 多段额外墓碑 ${num(g.overall.extraTombstoneChars)} chars + 残余门整批拒绝 ${num(g.overall.extraFallbackChars)} chars = ${num(g.overall.extraContextChars)} chars。`,
    `- 已执行拆分批单位成本 ${num(g.overall.appliedUnitCost)} chars/needed；残余门拒绝批单位成本 ${num(g.overall.fallbackUnitCost)} chars/needed。`,
    `- B1 全批直接过 factor=2 为 ${g.overall.fullGateAllowBatches}/${g.overall.batches}，但拆分后仅 ${g.overall.gatePassBatches}/${g.overall.evictableBatches} 批过门：保护节点从 evictedChars 移入 rewriteChars 而不贡献 release，多段墓碑又同步抬升 rewrite，故残余门通过率显著下降（与 DSH D1/D2 的账目结构瓶颈同向）。`,
    `- 释放牺牲逐批 >50%：${g.overall.perBatchC2bOver50} 批；恒等式 \`额外保留 = 全批净释放 − 实际净释放\` 最大偏差 ${num(g.overall.identityMaxDiff)} chars。`,
    '',
    '## 3. 非判据敏感性（M-host，宿主 summaryChars）',
    '',
    '> 按每段完整宿主摘要字符计费；仅供宿主真实成本参考，**不参与 PASS/STOP 判定**，缺失 summaryChars 跳过 ' + num(r.scope.summaryCharsMissingForMHost) + ' 批。',
    '',
    '| 分组 | 批次 | 误忘 B0→拆分 | 存活 needed | 额外保留 chars | C2a | C2b | C3 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|',
    ...['overall', 'holdout'].map((k) => {
      const h = r.mhostSensitivity[k];
      return `| ${k} | ${num(h.batches)} | ${num(h.b0FalseForgets)}→${num(h.falseForgetsSplit)} | ${num(h.savedNeeded)} | ${num(h.extraContextChars)} | ${num(h.c2a)} | ${pct(h.c2b)} | ${pct(h.c3)} |`;
    }),
    '',
    '## 4. 事后诊断（POST-HOC，不改判）',
    '',
    '| 口径 | 批次 | 执行批 | 误忘 B0→拆分 | 额外保留 chars | C2a | C2b | C3 / 门违规批 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|',
    ...[
      ['degrade-node', r.postHocDiagnostics.degradeNode.overall],
      ['execute-split', r.postHocDiagnostics.executeSplit.overall],
    ].map(([name, d]) => `| ${name} | ${num(d.batches)} | ${num(d.appliedBatches)} | ${num(d.b0FalseForgets)}→${num(d.falseForgetsSplit)} | ${num(d.extraContextChars)} | ${num(d.c2a)} | ${pct(d.c2b)} | ${pct(d.c3)} / ${num(d.gateRejectedBatches)} |`),
    '',
    '### 按批次主导资源键类型（≥50% command 节点，粗粒度诊断）',
    '',
    '| 类型 | 批次 | needed | 误忘 B0→拆分 | C2a | C2b | C3 |',
    '|---|---:|---:|---:|---:|---:|---:|',
    ...['path', 'command'].map((k) => {
      const d = r.postHocDiagnostics.byKind[k];
      return `| ${k} | ${num(d.batches)} | ${num(d.neededNodes)} | ${num(d.b0FalseForgets)}→${num(d.falseForgetsSplit)} | ${num(d.c2a)} | ${pct(d.c2b)} | ${pct(d.c3)} |`;
    }),
    '',
    '## 5. 诚实边界',
    '',
    ...r.honestBoundaries.map((b) => `- ${b}`),
    '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
