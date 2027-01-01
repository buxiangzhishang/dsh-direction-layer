/**
 * G2 diagnostic export: keyed shadowed nodes that were NEVER referenced before
 * compaction (gap == null under lib/forget-timing.js) yet were needed after
 * compaction (`needed == true`). Read-only on real WorkBuddy transcripts,
 * zero model calls, zero DSH tokens.
 *
 *   node workbuddy/tools/g2-cold-needed.mjs \
 *     [--root=<projects dir>] [--out-dir=<dir>]
 *
 * Emits wb-g2-cold-needed-20270101.{json,csv,md}. Contains resource keys and
 * structural metadata only (no message text, no tool output); session ids are
 * hashed. Observation only, never wired into a gate.
 */
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseTranscriptJsonl, buildEvents, extractCompactions, shortHash } from '../lib/transcript-adapter.mjs';
import { labelCompactionG2, describeCall, callMatchesKey, aliasesOf, SHELL_TOOLS } from '../lib/g2-rereference.mjs';
import { resourceKeyOfCall } from '../../lib/forget-timing.js';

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

/** Redact credential-like substrings from command keys before export. */
const REDACT = /sk-[A-Za-z0-9_-]{16,}|(?:Bearer|token|api[_-]?key)\s*[:=]\s*['"]?[A-Za-z0-9._-]{16,}/gi;
const redact = (v) => (v == null ? v : String(v).replace(REDACT, '[REDACTED-SECRET]'));
const oneLine = (v) => (v == null ? '' : redact(v).replace(/\r?\n/g, '\\n'));
const csvCell = (v) => {
  const s = oneLine(v);
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function countBy(rows, key) {
  const m = new Map();
  for (const r of rows) m.set(r[key], (m.get(r[key]) ?? 0) + 1);
  return Object.fromEntries([...m.entries()].sort((a, b) => b[1] - a[1]));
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
  let badLines = 0;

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
      sessionKey = parsed.records[0]?.raw?.sessionId
        ? shortHash(parsed.records[0].raw.sessionId)
        : shortHash(file);
    } catch { continue; }
    if (!comps.length) continue;
    withCompaction += 1;
    badLines += parsed.badLines;
    let model = 'unknown';
    for (const e of events) {
      if (e.type === 'assistant/message' && e.data?.model) { model = e.data.model; break; }
    }
    const callNameByCallId = new Map(
      events.filter((e) => e.type === 'tool/call' && e.data?.callId)
        .map((e) => [e.data.callId, e.data.name ?? null]),
    );
    const callIdByResultSeq = new Map(
      events.filter((e) => e.type === 'tool/result')
        .map((e) => [e.seq, e.data?.toolCallId ?? null]),
    );
    const allCalls = events.filter((e) => e.type === 'tool/call').map(describeCall);

    for (let i = 0; i < comps.length; i += 1) {
      const c = comps[i];
      const horizonEnd = i + 1 < comps.length ? comps[i + 1].planSeq : Infinity;
      const g2 = labelCompactionG2({ events, compaction: c, horizonEnd });
      for (const n of g2.nodes) {
        if (n.gap != null || !n.needed) continue;
        const origCallId = callIdByResultSeq.get(n.seq) ?? null;
        const origTool = origCallId ? (callNameByCallId.get(origCallId) ?? '?') : '?';
        const keyKind = SHELL_TOOLS.has(origTool) ? 'command' : 'path';
        // First post-plan tool/call that re-points at this node, with match mode.
        const aliases = aliasesOf(n.key);
        const first = allCalls
          .filter((call) => call.seq > c.planSeq && call.seq < horizonEnd && callMatchesKey(call, aliases))
          .sort((a, b) => a.seq - b.seq)[0] ?? null;
        let matchMode = null;
        if (first) {
          if (first.key === n.key) matchMode = 'exact-key';
          else if (first.key && aliases.some((a) => first.key.includes(a))) matchMode = 'key-contains-alias';
          else matchMode = 'args-mention-alias';
        }
        rows.push({
          sessionKey: sessionKey,
          model,
          planSeq: c.planSeq,
          windowStart: c.windowStart,
          nodeSeq: n.seq,
          origTool,
          keyKind,
          key: redact(n.key),
          keyChars: n.key.length,
          readCount: n.readCount,
          age: n.age,
          prePlanReferenced: false,
          reread: n.reread,
          research: n.research,
          rewrite: n.rewrite,
          repoint: n.repoint,
          error: n.error,
          correction: n.correction,
          outcomeKinds: n.outcomeKinds.join('+'),
          firstOutcomeSeq: n.firstOutcomeSeq,
          firstOutcomeTool: first?.name ?? null,
          firstOutcomeKey: redact(first?.key ?? null),
          matchMode,
        });
      }
    }
  }

  rows.sort((a, b) => a.sessionKey.localeCompare(b.sessionKey) || a.planSeq - b.planSeq || a.nodeSeq - b.nodeSeq);
  const base = join(outDir, 'wb-g2-cold-needed-20270101');
  const report = {
    schema: 'dsh-direction-layer/workbuddy-g2-cold-needed@1',
    generatedAt: new Date().toISOString(),
    scope: {
      rootLabel: '~/.workbuddy/projects',
      transcriptsScanned: scanned,
      transcriptsWithCompaction: withCompaction,
      badLines,
      rule: 'keyed shadowed node with gap == null (never referenced before plan under lib/forget-timing.js) AND needed == true in (planSeq, nextPlanSeq)',
      timingSource: 'lib/forget-timing.js',
      caveat: 'Bash/PowerShell calls carry the whole normalized command as resource key, so command-identity nodes can appear "never referenced" even when the same path is later worked on; the definition is kept verbatim per constraint 2. Resource-key string matching is a lower bound on semantic re-use. Credential-like substrings in keys are redacted as [REDACTED-SECRET]. Observation only, not wired into any gate.',
    },
    count: rows.length,
    breakdown: {
      origTool: countBy(rows, 'origTool'),
      keyKind: countBy(rows, 'keyKind'),
      model: countBy(rows, 'model'),
      outcomeKinds: countBy(rows, 'outcomeKinds'),
      matchMode: countBy(rows, 'matchMode'),
      sessions: new Set(rows.map((r) => r.sessionKey)).size,
      uniqueKeys: new Set(rows.map((r) => r.key)).size,
      readCountDist: countBy(rows, 'readCount'),
    },
    rows,
  };
  writeFileSync(`${base}.json`, JSON.stringify(report, null, 2) + '\n', 'utf8');
  const cols = ['sessionKey', 'model', 'planSeq', 'windowStart', 'nodeSeq', 'origTool', 'keyKind', 'key',
    'keyChars', 'readCount', 'age', 'reread', 'research', 'rewrite', 'repoint', 'error', 'correction',
    'outcomeKinds', 'firstOutcomeSeq', 'firstOutcomeTool', 'firstOutcomeKey', 'matchMode'];
  const csv = [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\n') + '\n';
  writeFileSync(`${base}.csv`, csv, 'utf8');

  const b = report.breakdown;
  const pct = (n) => `${(n / (rows.length || 1) * 100).toFixed(1)}%`;
  const md = [
    '# G2 冷节点但压缩后被需要（417 条完整清单）',
    '',
    `生成时间：${report.generatedAt}`,
    `筛选规则：\`gap == null\`（\`lib/forget-timing.js\` 口径下 plan 前从未被引用）且压缩后 \`needed == true\`；共 ${rows.length} 条，来自 ${b.sessions} 个会话、${b.uniqueKeys} 个不同资源键。`,
    '',
    '> 只读真实 transcript，零模型调用、零 DSH token；只含资源键与结构元数据，不含消息文本或工具输出；session id 已哈希。仅观测，不接入门控。',
    '',
    '## 分层统计',
    '',
    '| 原工具 | 数量 | 占比 |',
    '|---|---:|---:|',
    ...Object.entries(b.origTool).map(([k, v]) => `| ${k} | ${v} | ${pct(v)} |`),
    '',
    `按 keyKind：${Object.entries(b.keyKind).map(([k, v]) => `${k} ${v} (${pct(v)})`).join('；')}。按首次命中方式：${Object.entries(b.matchMode).map(([k, v]) => `${k} ${v}`).join('；')}。`,
    '',
    `注：\`lib/forget-timing.js\` 已将 shell 资源键修正为「命令 + 命令内文件路径」，本清单是修正后的重跑结果（${rows.length} 条，command ${b.keyKind.command ?? 0} / path ${b.keyKind.path ?? 0}）。修正前后逐节点迁移见 \`workbuddy/results/wb-g2-key-semantics-20270101.{md,json}\`；旧口径下的 244 条命令型漏检中 128 条被证实为口径伪冷。`,
    '',
    `## 完整清单（${rows.length} 条）`,
    '',
    '| # | sessionKey | 模型 | planSeq | nodeSeq | 原工具 | readCount | age | 结果 | 首次命中 seq/工具 | 资源键 |',
    '|---:|---|---|---:|---:|---|---:|---:|---|---|---|',
    ...rows.map((r, i) => `| ${i + 1} | ${r.sessionKey} | ${r.model} | ${r.planSeq} | ${r.nodeSeq} | ${r.origTool} | ${r.readCount} | ${r.age} | ${r.outcomeKinds} | ${r.firstOutcomeSeq}/${r.firstOutcomeTool ?? '–'} | \`${oneLine(r.key).replace(/\|/g, '\\|').replace(/`/g, '\\`').slice(0, 260)}\` |`),
    '',
  ];
  writeFileSync(`${base}.md`, md.join('\n'), 'utf8');
  if (!args.quiet) {
    console.log(`coldNeeded=${rows.length} sessions=${b.sessions} uniqueKeys=${b.uniqueKeys}`);
    console.log('origTool', JSON.stringify(b.origTool));
    console.log('matchMode', JSON.stringify(b.matchMode));
    console.log(`wrote ${base}.{json,csv,md}`);
  }
}

main();
