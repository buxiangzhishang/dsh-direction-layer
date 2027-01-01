/**
 * G2 (post-compaction re-reference) offline measurement over real WorkBuddy
 * transcripts. Zero model calls, zero DSH tokens, read-only on transcripts.
 *
 *   node workbuddy/tools/g2-rereference.mjs \
 *     [--root=<projects dir>] [--json=<out.json>] [--md=<out.md>] [--quiet]
 *
 * Pre-plan signals come from lib/forget-timing.js via workbuddy/lib/g2-rereference.mjs.
 * Outcomes are labeled in (planSeq, nextPlanSeq) using resource-key matching
 * identical in semantics to lib/forget-timing.js keyAliases/normalizeText.
 * Report contains aggregate counts only; session ids are hashed, no text or
 * resource keys are emitted.
 */
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseTranscriptJsonl, buildEvents, extractCompactions, shortHash } from '../lib/transcript-adapter.mjs';
import { labelCompactionG2, signalStats, thresholdTable, describeCall, callMatchesKey, aliasesOf, auc, SHELL_TOOLS } from '../lib/g2-rereference.mjs';
import { computeForgetTiming } from '../../lib/forget-timing.js';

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

function exposureMatchedRate(nodes, callsAfterSeq, minCalls = 4) {
  const eligible = nodes.filter((n) => callsAfterSeq(n.seq) >= minCalls);
  return { eligible: eligible.length, needed: eligible.filter((n) => n.needed).length };
}

/** Control: keyed tool/result nodes created inside the post-plan horizon. */
function horizonControl(horizonEvents, horizonEnd) {
  const calls = horizonEvents.filter((e) => e.type === 'tool/call').map(describeCall);
  const results = horizonEvents.filter((e) => e.type === 'tool/result');
  const callByCallId = new Map(calls.filter((c) => c.callId).map((c) => [c.callId, c]));
  const nodes = [];
  for (const r of results) {
    const id = r.data?.toolCallId ?? null;
    const call = id ? callByCallId.get(id) : null;
    if (!call?.key || !aliasesOf(call.key).length) continue;
    nodes.push({ seq: r.seq, key: call.key, aliases: aliasesOf(call.key) });
  }
  return { calls, nodes };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = resolve(args.root || join(homedir(), '.workbuddy', 'projects'));
  if (!existsSync(root)) {
    console.error(`projects dir not found: ${root}`);
    process.exit(2);
  }
  const files = walkJsonl(root);
  const allNodes = [];
  const compactions = [];
  const models = new Map();
  const modelNodes = new Map();
  const spanRows = [];
  const exposure = { shadowed: { eligible: 0, needed: 0 }, control: { eligible: 0, needed: 0 } };
  let scanned = 0;
  let withCompaction = 0;
  let badLinesTotal = 0;
  let controlNodesTotal = 0;
  let controlNeededTotal = 0;
  const MIN_CALLS = 4;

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
    const ms = models.get(model) || {
      sessions: 0, compactions: 0, nodes: 0, needed: 0, reuse: 0,
      reread: 0, research: 0, repoint: 0, error: 0,
    };
    ms.sessions += 1;
    const mn = modelNodes.get(model) || [];
    const sessionCalls = events.filter((e) => e.type === 'tool/call');
    const callNameByCallId = new Map(sessionCalls.filter((c) => c.data?.callId).map((c) => [c.data.callId, c.data.name ?? null]));
    const origToolByResultSeq = new Map(events.filter((e) => e.type === 'tool/result').map((e) => [e.seq, e.data?.toolCallId ? (callNameByCallId.get(e.data.toolCallId) ?? '?') : '?']));

    for (let i = 0; i < comps.length; i += 1) {
      const c = comps[i];
      if (!c.shadowedSeqs.length) continue;
      const horizonEnd = i + 1 < comps.length ? comps[i + 1].planSeq : Infinity;
      const g2 = labelCompactionG2({ events, compaction: c, horizonEnd });
      const timing = computeForgetTiming(events, c.shadowedSeqs, { planSeq: c.planSeq });
      if (!g2.nodes.length) continue;
      ms.compactions += 1;
      ms.nodes += g2.nodes.length;
      const cnt = (k) => g2.nodes.filter((n) => n[k]).length;
      const needed = cnt('needed');
      ms.needed += needed;
      ms.reuse += cnt('reuse');
      ms.reread += cnt('reread');
      ms.research += cnt('research');
      ms.repoint += cnt('repoint');
      ms.error += cnt('error');
      const decorated = g2.nodes.map((n) => {
        const origTool = origToolByResultSeq.get(n.seq) ?? '?';
        return { ...n, origTool, keyKind: SHELL_TOOLS.has(origTool) ? 'command' : 'path' };
      });
      mn.push(...decorated);
      allNodes.push(...decorated);
      compactions.push({
        sessionKey,
        model,
        planSeq: c.planSeq,
        horizonEnd: g2.horizonEnd,
        horizonCalls: g2.horizonCalls,
        shadowedNodes: c.shadowedSeqs.length,
        keyedNodes: g2.nodes.length,
        needed,
        reuse: cnt('reuse'),
        reread: cnt('reread'),
        research: cnt('research'),
        rewrite: cnt('rewrite'),
        repoint: cnt('repoint'),
        error: cnt('error'),
        correction: cnt('correction'),
        neededRate: rate(needed, g2.nodes.length),
        spanReadMax: timing?.readCount?.max ?? null,
        spanGap: timing?.lastReferencedGap ?? null,
      });
      spanRows.push({
        readMax: timing?.readCount?.max ?? null,
        gap: timing?.lastReferencedGap ?? null,
        neededRate: rate(needed, g2.nodes.length),
        needed,
        keyedNodes: g2.nodes.length,
      });

      // Exposure-matched control: newly created keyed nodes inside horizon.
      const horizonEvents = events.filter((e) => e.seq > c.planSeq && e.seq < horizonEnd);
      const ctrl = horizonControl(horizonEvents, horizonEnd);
      for (const cn of ctrl.nodes) {
        const callsAfter = ctrl.calls.filter((call) => call.seq > cn.seq);
        if (callsAfter.length < MIN_CALLS) continue;
        controlNodesTotal += 1;
        const hit = callsAfter.some((call) => callMatchesKey(call, cn.aliases));
        if (hit) controlNeededTotal += 1;
      }
      const shadowEligible = exposureMatchedRate(
        g2.nodes,
        (seq) => sessionCalls.filter((call) => call.seq > Math.max(seq, c.planSeq) && call.seq < horizonEnd).length,
        MIN_CALLS,
      );
      exposure.shadowed.eligible += shadowEligible.eligible;
      exposure.shadowed.needed += shadowEligible.needed;
    }
    models.set(model, ms);
    if (mn.length) modelNodes.set(model, mn);
  }

  const count = (k) => allNodes.filter((n) => n[k]).length;
  const spanReadMaxRate = spanRows.filter((r) => r.readMax != null && r.neededRate != null);
  const spanGapRate = spanRows.filter((r) => r.gap != null && r.neededRate != null);
  const freeModels = [...models.entries()]
    .filter(([m]) => m.endsWith('-free'))
    .map(([m, v]) => m);
  const freeNodes = modelNodes instanceof Map
    ? [...modelNodes.entries()].filter(([m]) => m.endsWith('-free')).flatMap(([, ns]) => ns)
    : [];

  const keyKindSummary = (rows) => {
    const c = (k) => rows.filter((n) => n[k]).length;
    const coldNeeded = rows.filter((n) => n.needed && n.gap == null).length;
    return {
      nodes: rows.length,
      labels: {
        reread: c('reread'), research: c('research'), rewrite: c('rewrite'),
        repoint: c('repoint'), reuse: c('reuse'), needed: c('needed'),
        error: c('error'), correction: c('correction'),
      },
      rates: {
        reread: rate(c('reread'), rows.length), research: rate(c('research'), rows.length),
        rewrite: rate(c('rewrite'), rows.length), repoint: rate(c('repoint'), rows.length),
        reuse: rate(c('reuse'), rows.length), needed: rate(c('needed'), rows.length),
        error: rate(c('error'), rows.length), correction: rate(c('correction'), rows.length),
      },
      coldNeeded,
      coldShareOfNeeded: rate(coldNeeded, c('needed')),
      predictive: {
        needed: signalStats(rows, 'needed'),
        reuse: signalStats(rows, 'reuse'),
        reread: signalStats(rows, 'reread'),
        error: signalStats(rows, 'error'),
      },
      calibrationNeeded: thresholdTable(rows, 'needed'),
    };
  };
  const pathRows = allNodes.filter((n) => n.keyKind === 'path');
  const commandRows = allNodes.filter((n) => n.keyKind === 'command');

  const report = {
    schema: 'dsh-direction-layer/workbuddy-g2@1',
    generatedAt: new Date().toISOString(),
    scope: {
      rootLabel: '~/.workbuddy/projects',
      transcriptsScanned: scanned,
      transcriptsWithCompaction: withCompaction,
      badLines: badLinesTotal,
      models: [...models.keys()].sort(),
      freeModels: freeModels.sort(),
      adapterVersion: 1,
      timingSource: 'lib/forget-timing.js',
    },
    method: {
      planPoint: 'seq of <cb_summary> auto-compaction boundary (same as layer B)',
      prePlanSignals: 'computeForgetTiming() from lib/forget-timing.js on all events with seq < planSeq; readCount = #assistant/message in (nodeSeq, planSeq); lastReferencedSeq = latest tool/call arg or visible assistant/user text matching resource key or basename (>=6 chars); gap = planSeq - lastReferencedSeq; age = planSeq - nodeSeq',
      outcomeHorizon: '(planSeq, nextPlanSeq) — strictly after compaction, up to the next compaction or transcript end',
      outcomeLabels: 'resource-key-level string matching via lib/forget-timing.js keyAliases/normalizeText: reread (Read or read-style shell), research (Grep/Glob), rewrite (Edit/Write), repoint (any tool/call mentioning key), error (incomplete result on matching call/key), correction (user correction cue + key). No semantic judgement.',
      aucDirection: 'For every signal AUC is computed so >0.5 means hotter/more recent nodes are more likely to be needed after compaction (recencyGap = -gap, recencyAge = -age). Null gap (never referenced pre-plan) ranks lowest.',
      caveat: 'WorkBuddy auto-compaction is host-triggered (~50% context), not a direction-layer forget decision; the host may retain an unmarked tail; labels are resource-key string matches, so they are a lower bound on semantic re-use and an upper bound on literal re-pointing; error/correction are weak proxies, not proof of forgetting-induced task failure. Signals are observational only, never wired into a gate.',
    },
    overall: {
      compactions: compactions.length,
      keyedShadowedNodes: allNodes.length,
      labels: {
        reread: count('reread'),
        research: count('research'),
        rewrite: count('rewrite'),
        repoint: count('repoint'),
        reuse: count('reuse'),
        needed: count('needed'),
        error: count('error'),
        correction: count('correction'),
        rates: {
          reread: rate(count('reread'), allNodes.length),
          research: rate(count('research'), allNodes.length),
          rewrite: rate(count('rewrite'), allNodes.length),
          repoint: rate(count('repoint'), allNodes.length),
          reuse: rate(count('reuse'), allNodes.length),
          needed: rate(count('needed'), allNodes.length),
          error: rate(count('error'), allNodes.length),
          correction: rate(count('correction'), allNodes.length),
        },
      },
      predictive: {
        needed: signalStats(allNodes, 'needed'),
        reuse: signalStats(allNodes, 'reuse'),
        reread: signalStats(allNodes, 'reread'),
        research: signalStats(allNodes, 'research'),
        error: signalStats(allNodes, 'error'),
      },
      calibrationNeeded: thresholdTable(allNodes, 'needed'),
      calibrationFreeNeeded: freeNodes.length ? thresholdTable(freeNodes, 'needed') : null,
      spanLevel: {
        compactions: spanRows.length,
        gapDistinctValues: new Set(spanGapRate.map((r) => r.gap)).size,
        readMaxDistinctValues: new Set(spanReadMaxRate.map((r) => r.readMax)).size,
        aucReadMaxVsNeededRate: r3(auc(spanReadMaxRate.map((r) => r.readMax), spanReadMaxRate.map((r) => r.neededRate >= 0.5))),
        aucRecencyGapVsNeededRate: r3(auc(spanGapRate.map((r) => -r.gap), spanGapRate.map((r) => r.neededRate >= 0.5))),
        meanNeededRate: r3(spanRows.reduce((a, r) => a + (r.neededRate ?? 0), 0) / (spanRows.length || 1)),
      },
      byKeyKind: {
        definition: 'path = origTool in {Read,Edit,Grep,Write,...} (normalized file path key); command = origTool in {Bash,PowerShell} (composite key: normalized command + file paths named in the command, per lib/forget-timing.js). Split for diagnosis only, same single definition.',
        path: keyKindSummary(pathRows),
        command: keyKindSummary(commandRows),
      },
      exposureMatchedControl: {
        minCallsAfterNode: MIN_CALLS,
        shadowed: { ...exposure.shadowed, rate: rate(exposure.shadowed.needed, exposure.shadowed.eligible) },
        retained: { eligible: controlNodesTotal, needed: controlNeededTotal, rate: rate(controlNeededTotal, controlNodesTotal) },
      },
      freeModels: {
        nodes: freeNodes.length,
        needed: freeNodes.filter((n) => n.needed).length,
        neededRate: rate(freeNodes.filter((n) => n.needed).length, freeNodes.length),
        predictiveNeeded: freeNodes.length ? signalStats(freeNodes, 'needed') : null,
      },
    },
    byModel: Object.fromEntries([...models.entries()].map(([m, v]) => [m, {
      sessions: v.sessions,
      compactions: v.compactions,
      keyedShadowedNodes: v.nodes,
      needed: v.needed,
      neededRate: rate(v.needed, v.nodes),
      reuseRate: rate(v.reuse, v.nodes),
      rereadRate: rate(v.reread, v.nodes),
      researchRate: rate(v.research, v.nodes),
      errorRate: rate(v.error, v.nodes),
      predictiveNeeded: modelNodes.get(m)?.length ? signalStats(modelNodes.get(m), 'needed') : null,
    }])),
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
    console.log(`compactions=${o.compactions} keyedShadowedNodes=${o.keyedShadowedNodes}`);
    console.log(`needed=${o.labels.needed} (${o.labels.rates.needed}) reuse=${o.labels.reuse} reread=${o.labels.reread} research=${o.labels.research} repoint=${o.labels.repoint} error=${o.labels.error}`);
    console.log(`AUC(needed): readCount=${o.predictive.needed.auc.readCount} recencyGap=${o.predictive.needed.auc.recencyGap} recencyAge=${o.predictive.needed.auc.recencyAge} prePlanReferenced=${o.predictive.needed.auc.prePlanReferenced}`);
    console.log(`exposure-matched (>=${MIN_CALLS} calls): shadowed=${o.exposureMatchedControl.shadowed.rate} retained=${o.exposureMatchedControl.retained.rate}`);
    if (args.json) console.log(`wrote ${args.json}`);
    if (args.md) console.log(`wrote ${args.md}`);
  }
}

function renderMd(r) {
  const o = r.overall;
  const s = o.predictive.needed;
  const a = (x) => (x == null ? '–' : x.toFixed(3));
  const p = (x) => (x == null ? '–' : `${(x * 100).toFixed(1)}%`);
  const lines = [
    '# WorkBuddy G2：压缩后再引用实测（离线，零模型调用）',
    '',
    `生成时间：${r.generatedAt}`,
    `范围：\`${r.scope.rootLabel}\` 下 ${r.scope.transcriptsScanned} 个会话，其中 ${r.scope.transcriptsWithCompaction} 个含 ≥1 次自动压缩；共 ${o.compactions} 个压缩事件、${o.keyedShadowedNodes} 个有资源键的被压缩节点。`,
    '',
    '> 口径：压缩前信号全部来自 `lib/forget-timing.js` 的 `computeForgetTiming()`（与 DSH 运行时/离线回放同一份实现），只看 plan 之前；结果标签只看 `(planSeq, nextPlanSeq)` 压缩后窗口，按同源 `keyAliases`/`normalizeText` 做资源键匹配。只读 transcript，零模型调用、零 DSH token；仅观测，不接入门控。',
    '',
    '## 1. 压缩后结果标签（节点级）',
    '',
    '| 标签 | 数量 | 占有键被压缩节点 |',
    '|---|---:|---:|',
    `| 重读 reread（Read 或读式 shell） | ${o.labels.reread} | ${p(o.labels.rates.reread)} |`,
    `| 重查 research（Grep/Glob） | ${o.labels.research} | ${p(o.labels.rates.research)} |`,
    `| 改写 rewrite（Edit/Write） | ${o.labels.rewrite} | ${p(o.labels.rates.rewrite)} |`,
    `| 再指向 repoint（任意工具再提到资源键） | ${o.labels.repoint} | ${p(o.labels.rates.repoint)} |`,
    `| 复用 reuse = reread ∨ research | ${o.labels.reuse} | ${p(o.labels.rates.reuse)} |`,
    `| 需要 needed = reuse ∨ repoint | ${o.labels.needed} | ${p(o.labels.rates.needed)} |`,
    `| 出错 error（incomplete 结果命中资源键） | ${o.labels.error} | ${p(o.labels.rates.error)} |`,
    `| 用户纠正 correction（弱代理） | ${o.labels.correction} | ${p(o.labels.rates.correction)} |`,
    '',
    '## 2. 压缩前节点级信号的预测力（AUC）',
    '',
    '方向统一为「越热/越近 → 越可能需要」：AUC > 0.5 表示有预测力，0.5 表示无区分度。`recencyGap = -gap`、`recencyAge = -age`；plan 前从未被引用（gap=null）排在最低位。',
    '',
    '| 结果标签 | n（正/负） | readCount | recencyGap | recencyAge | prePlanReferenced |',
    '|---|---|---|---|---|---|',
    ...['needed', 'reuse', 'reread', 'research', 'error'].map((k) => {
      const st = o.predictive[k];
      return `| ${k} | ${st.n} (${st.positive}/${st.negative}) | ${a(st.auc.readCount)} | ${a(st.auc.recencyGap)} | ${a(st.auc.recencyAge)} | ${a(st.auc.prePlanReferenced)} |`;
    }),
    '',
    `needed 阳性/阴性中位 readCount：${s.positiveMedian.readCount} vs ${s.negativeMedian.readCount}；均值 ${s.positiveMeanReadCount} vs ${s.negativeMeanReadCount}；中位 gap：${s.positiveMedian.gap ?? '–'} vs ${s.negativeMedian.gap ?? '–'}；中位 age：${s.positiveMedian.age ?? '–'} vs ${s.negativeMedian.age ?? '–'}。`,
    '',
    '### 候选阈值标定（仅观测，不接入门控）',
    '',
    `基线 needed 比例 ${p(o.calibrationNeeded.baseRate)}。`,
    '',
    '| 规则 | 保留节点 | 占比 | 召回 needed | 召回率 | 精确率 | 提升倍数 | 漏掉 needed |',
    '|---|---:|---:|---:|---:|---:|---:|---:|',
    ...[...o.calibrationNeeded.gap, ...o.calibrationNeeded.readCount, ...o.calibrationNeeded.baseline].map((c) =>
      `| ${c.threshold} | ${c.kept} | ${p(c.keptShare)} | ${c.recalled} | ${p(c.recall)} | ${p(c.precision)} | ${c.lift.toFixed(2)}× | ${c.missed} |`),
    '',
    '## 3. 跨度级 vs 节点级（约束 4 的直接检验）',
    '',
    `跨度级 lastReferencedGap 仅有 ${o.spanLevel.gapDistinctValues} 个不同取值（压缩尾部固定结构），readMax 有 ${o.spanLevel.readMaxDistinctValues} 个；以「该压缩事件 neededRate ≥ 50%」为标签，跨度级 AUC：readMax ${a(o.spanLevel.aucReadMaxVsNeededRate)}、recencyGap ${a(o.spanLevel.aucRecencyGapVsNeededRate)}；压缩事件平均 neededRate ${p(o.spanLevel.meanNeededRate)}。`,
    '',
    '## 4. 曝光匹配对照（被压缩 vs 压缩后仍保留）',
    '',
    `仅统计节点之后同窗口内至少 ${o.exposureMatchedControl.minCallsAfterNode} 次工具调用的节点：被压缩节点 ${o.exposureMatchedControl.shadowed.eligible} 个，needed ${p(o.exposureMatchedControl.shadowed.rate)}；压缩后新产生并保留的节点 ${o.exposureMatchedControl.retained.eligible} 个，needed ${p(o.exposureMatchedControl.retained.rate)}。`,
    '',
    '## 5. 按资源键类型拆分（path vs command）',
    '',
    '拆分只用于诊断，不改变 `lib/forget-timing.js` 口径：`path` = 原工具返回归一化文件路径（Read/Edit/Grep/Write 等）；`command` = 原工具为 Bash/PowerShell，`resourceKeyOfCall` 返回「归一化命令 + 命令中显式文件路径」的复合键。',
    '',
    '| 类型 | 节点 | needed | neededRate | reread | research | rewrite | error | 冷但被需要 (gap=null ∧ needed) | 占该组 needed |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...['path', 'command'].map((k) => {
      const g = o.byKeyKind[k];
      return `| ${k} | ${g.nodes} | ${g.labels.needed} | ${p(g.rates.needed)} | ${g.labels.reread} | ${g.labels.research} | ${g.labels.rewrite} | ${g.labels.error} | ${g.coldNeeded} | ${p(g.coldShareOfNeeded)} |`;
    }),
    '',
    '### 预测力拆分（AUC · needed）',
    '',
    '| 类型 | readCount | recencyGap | recencyAge | prePlanReferenced |',
    '|---|---:|---:|---:|---:|',
    ...['path', 'command'].map((k) => {
      const st = o.byKeyKind[k].predictive.needed.auc;
      return `| ${k} | ${a(st.readCount)} | ${a(st.recencyGap)} | ${a(st.recencyAge)} | ${a(st.prePlanReferenced)} |`;
    }),
    '',
    '### 阈值召回拆分（needed）',
    '',
    '| 类型 / 规则 | 保留节点 | 占比 | 召回 needed | 召回率 | 精确率 | 提升倍数 |',
    '|---|---:|---:|---:|---:|---:|---:|',
    ...['path', 'command'].flatMap((k) => {
      const g = o.byKeyKind[k];
      const rows = [...g.calibrationNeeded.gap.filter((r) => ['gap<=4', 'gap<=8', 'gap<=16', 'gap<=32'].includes(r.threshold)),
        ...g.calibrationNeeded.baseline.slice(0, 1)];
      return rows.map((r) => `| ${k} · ${r.threshold} | ${r.kept} | ${p(r.keptShare)} | ${r.recalled} | ${p(r.recall)} | ${p(r.precision)} | ${r.lift.toFixed(2)}× |`);
    }),
    '',
    '## 6. 免费模型子集（WorkBuddy free models）',
    '',
    `模型：${r.scope.freeModels.length ? r.scope.freeModels.join(', ') : '（无）'}；有键被压缩节点 ${o.freeModels.nodes} 个，needed ${o.freeModels.needed}（${p(o.freeModels.neededRate)}）；AUC(readCount)=${a(o.freeModels.predictiveNeeded?.auc.readCount)}、AUC(recencyGap)=${a(o.freeModels.predictiveNeeded?.auc.recencyGap)}。`,
    '',
    '## 7. 按模型',
    '',
    '| 模型 | 压缩 | 有键节点 | needed | neededRate | AUC(readCount) | AUC(recencyGap) |',
    '|---|---:|---:|---:|---:|---:|---:|',
    ...Object.entries(r.byModel).map(([m, v]) => `| ${m} | ${v.compactions} | ${v.keyedShadowedNodes} | ${v.needed} | ${p(v.neededRate)} | ${a(v.predictiveNeeded?.auc.readCount)} | ${a(v.predictiveNeeded?.auc.recencyGap)} |`),
    '',
    '## 读法与局限',
    '',
    '- 这是「压缩后是否还要再指向同一资源」的直接结果指标，区别于层 B 的「压缩前是否仍被引用」；两者时间点不同，不可混用。',
    '- `reread`/`research` 是保守下界（仅识别资源键字符串命中，不判语义）；`repoint` 是宽松上界（Bash 命令里仅提到路径也可能命中）；`error`/`correction` 只是失败弱代理，不能据此断言「因遗忘导致任务失败」。',
    '- 例如 readCount AUC 若接近 0.5，则说明在 WorkBuddy 自动压缩样本上，压缩前的读取步数不能单独预测压缩后的再引用需求；这正是 G2 要回答的问题，不应据单点下因果结论。',
    '- 全部信号仅观测，不接入门控；无 DSH 模型调用、无 WorkBuddy 模型调用。',
    '',
  ];
  return lines.join('\n');
}

main();
