/**
 * Reproducible before/after diff for the resourceKeyOfCall semantics fix.
 *
 * Compares the committed pre-fix definition (git <base>:lib/forget-timing.js)
 * against the current single definition in lib/forget-timing.js on the same
 * WorkBuddy transcripts, pairing nodes by (sessionKey, planSeq, seq).
 * No second key definition is committed; the old module is imported from the
 * git blob at run time. Zero model calls, zero DSH tokens.
 *
 *   node workbuddy/tools/g2-key-semantics-diff.mjs [--base=<commit>]
 */
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTranscriptJsonl, buildEvents, extractCompactions, shortHash } from '../lib/transcript-adapter.mjs';
import { labelCompactionG2, aliasesOf, describeCall, callMatchesKey } from '../lib/g2-rereference.mjs';
import { RESOURCE_KEY_DELIM, keyAliases } from '../../lib/forget-timing.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REDACT = /sk-[A-Za-z0-9_-]{16,}|(?:Bearer|token|api[_-]?key)\s*[:=]\s*['"]?[A-Za-z0-9._-]{16,}/gi;
const redact = (v) => (v == null ? v : String(v).replace(REDACT, '[REDACTED-SECRET]'));

function parseArgs(argv) {
  const out = { base: 'afaf8e9' };
  for (const a of argv) {
    if (a.startsWith('--base=')) out.base = a.slice('--base='.length);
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

async function loadOldLabeler(base) {
  const libSrc = execFileSync('git', ['show', `${base}:lib/forget-timing.js`], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  const libUrl = `data:text/javascript;base64,${Buffer.from(libSrc, 'utf8').toString('base64')}`;
  const g2Src = execFileSync('git', ['show', `${base}:workbuddy/lib/g2-rereference.mjs`], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  const patched = g2Src.replace("'../../lib/forget-timing.js'", JSON.stringify(libUrl));
  if (patched === g2Src) throw new Error('failed to rebind old lib/forget-timing.js import');
  const g2Url = `data:text/javascript;base64,${Buffer.from(patched, 'utf8').toString('base64')}`;
  const mod = await import(g2Url);
  return { labeler: mod.labelCompactionG2, resourceKeyOfCall: (await import(libUrl)).resourceKeyOfCall, base };
}

function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = resolve(args.root || join(homedir(), '.workbuddy', 'projects'));
  const outDir = resolve(args.outDir || join(HERE, '..', 'results'));
  if (!existsSync(root)) throw new Error(`projects dir not found: ${root}`);
  mkdirSync(outDir, { recursive: true });
  const old = await loadOldLabeler(args.base);

  const files = walkJsonl(root);
  const pairs = [];
  let scanned = 0, withCompaction = 0;
  for (const f of files) {
    let text;
    try { if (!statSync(f).size) continue; text = readFileSync(f, 'utf8'); } catch { continue; }
    scanned += 1;
    if (!text.includes('<cb_summary>')) continue;
    const parsed = parseTranscriptJsonl(text);
    const { events } = buildEvents(parsed.records);
    const comps = extractCompactions(events);
    if (!comps.length) continue;
    withCompaction += 1;
    const sk = parsed.records[0]?.raw?.sessionId ? shortHash(parsed.records[0].raw.sessionId) : shortHash(f);
    const callNameById = new Map(events.filter((e) => e.type === 'tool/call' && e.data?.callId).map((e) => [e.data.callId, e.data.name ?? null]));
    const origToolBySeq = new Map(events.filter((e) => e.type === 'tool/result').map((e) => [e.seq, e.data?.toolCallId ? (callNameById.get(e.data.toolCallId) ?? '?') : '?']));
    for (let i = 0; i < comps.length; i += 1) {
      const c = comps[i];
      const horizonEnd = i + 1 < comps.length ? comps[i + 1].planSeq : Infinity;
      const oldG2 = old.labeler({ events, compaction: c, horizonEnd });
      const newG2 = labelCompactionG2({ events, compaction: c, horizonEnd });
      const oldMap = new Map(oldG2.nodes.map((n) => [n.seq, n]));
      const horizonCalls = events.filter((e) => e.type === 'tool/call' && e.seq > c.planSeq && e.seq < horizonEnd);
      const postCalls = horizonCalls.map(describeCall);
      const preCalls = events.filter((e) => e.type === 'tool/call' && e.seq > c.windowStart && e.seq < c.planSeq).map(describeCall);
      for (const nn of newG2.nodes) {
        const on = oldMap.get(nn.seq);
        if (!on) continue;
        const origTool = origToolBySeq.get(nn.seq) ?? '?';
        const keyKind = /Bash|PowerShell|Shell/.test(origTool) ? 'command' : 'path';
        const parts = String(nn.key ?? '').split(RESOURCE_KEY_DELIM);
        const pathParts = parts.slice(1);
        const pathAliases = pathParts.flatMap((p) => keyAliases(p));
        const cmdAliases = keyAliases(parts[0] ?? '');
        const citedByPathPre = preCalls.some((c2) => callMatchesKey(c2, pathAliases));
        const citedByPathPost = postCalls.some((c2) => callMatchesKey(c2, pathAliases));
        pairs.push({
          sessionKey: sk, planSeq: c.planSeq, seq: nn.seq, origTool, keyKind,
          oldKey: redact(on.key), newKey: redact(nn.key),
          oldGap: on.gap, newGap: nn.gap,
          oldNeeded: on.needed, newNeeded: nn.needed,
          pathPartCount: pathParts.length,
          citedByPathPre, citedByPathPost,
          oldPathCount: String(on.key ?? '').split(RESOURCE_KEY_DELIM).length - 1,
        });
      }
    }
  }

  const group = (arr) => {
    const oldCold = arr.filter((p) => p.oldGap == null);
    const oldColdNeeded = oldCold.filter((p) => p.oldNeeded);
    const nowHot = oldCold.filter((p) => p.newGap != null);
    const nowHotNeeded = oldColdNeeded.filter((p) => p.newGap != null && p.newNeeded);
    return {
      total: arr.length,
      oldNeeded: arr.filter((p) => p.oldNeeded).length,
      newNeeded: arr.filter((p) => p.newNeeded).length,
      oldCold: oldCold.length,
      oldColdNeeded: oldColdNeeded.length,
      oldColdResolvedToHot: nowHot.length,
      oldColdResolvedShareOfCold: oldCold.length ? nowHot.length / oldCold.length : null,
      oldColdNeededResolvedToHot: nowHotNeeded.length,
      oldColdNeededResolvedShare: oldColdNeeded.length ? nowHotNeeded.length / oldColdNeeded.length : null,
      oldColdNeededRemainingCold: oldColdNeeded.filter((p) => p.newGap == null).length,
      oldColdNeededRemainingColdAndNeeded: oldColdNeeded.filter((p) => p.newGap == null && p.newNeeded).length,
      resolvedViaPathPre: nowHot.filter((p) => p.citedByPathPre).length,
      resolvedViaPathPostOnly: nowHot.filter((p) => !p.citedByPathPre && p.citedByPathPost).length,
      resolvedWithPaths: nowHot.filter((p) => p.pathPartCount > 0).length,
      medianExtractedPathsOnOldCold: median(oldCold.map((p) => p.pathPartCount)),
      cross: {
        oldColdNeededStillColdNeeded: oldColdNeeded.filter((p) => p.newGap == null && p.newNeeded).length,
        oldColdNeededStillColdNotNeeded: oldColdNeeded.filter((p) => p.newGap == null && !p.newNeeded).length,
        oldColdNotNeededBecameColdNeeded: oldCold.filter((p) => !p.oldNeeded && p.newGap == null && p.newNeeded).length,
        oldColdNotNeededStillColdNotNeeded: oldCold.filter((p) => !p.oldNeeded && p.newGap == null && !p.newNeeded).length,
        oldColdNotNeededBecameHot: oldCold.filter((p) => !p.oldNeeded && p.newGap != null).length,
        oldHotStayedHot: arr.filter((p) => p.oldGap != null && p.newGap != null).length,
        oldHotBecameCold: arr.filter((p) => p.oldGap != null && p.newGap == null).length,
      },
    };
  };
  const report = {
    schema: 'dsh-direction-layer/workbuddy-g2-key-semantics-diff@1',
    generatedAt: new Date().toISOString(),
    baseCommit: args.base,
    scope: { transcriptsScanned: scanned, transcriptsWithCompaction: withCompaction, pairedNodes: pairs.length },
    overall: group(pairs),
    path: group(pairs.filter((p) => p.keyKind === 'path')),
    command: group(pairs.filter((p) => p.keyKind === 'command')),
    fixedDefinition: 'lib/forget-timing.js: resourceKeyOfCall = shell command + file paths named in the command (cwd-resolved); keyAliases splits the composite.',
  };
  const baseFile = join(outDir, 'wb-g2-key-semantics-20270101');
  writeFileSync(`${baseFile}.json`, JSON.stringify(report, null, 2) + '\n', 'utf8');
  const pct = (x) => (x == null ? '–' : `${(x * 100).toFixed(1)}%`);
  const fmt = (label, g) => [
    `| ${label} | ${g.total} | ${g.oldNeeded} | ${g.newNeeded} | ${g.oldCold} | ${g.oldColdNeeded} | ${g.oldColdResolvedToHot} (${pct(g.oldColdResolvedShareOfCold)}) | ${g.oldColdNeededResolvedToHot} (${pct(g.oldColdNeededResolvedShare)}) | ${g.oldColdNeededRemainingColdAndNeeded} |`,
  ];
  const md = [
    '# G2 资源键语义修正前后对照（离线回算）',
    '',
    `生成时间：${report.generatedAt}；对照基线：\`${args.base}\`（\`git show\` 读取旧定义，不落盘第二套实现）。`,
    `范围：${scanned} 个 transcript、${withCompaction} 个含压缩会话、${pairs.length} 个前后配对的有键被压缩节点；零模型调用、零 DSH token。`,
    '',
    '## 1. 修正内容',
    '',
    '- 旧：`resourceKeyOfCall` 对 shell 调用返回整条归一化命令；只要后续命令文本不同，即使操作同一批文件也会被判为 plan 前「从未引用」。',
    '- 新：`lib/forget-timing.js` 对 shell 调用返回「归一化命令 + 命令文本中显式文件名的路径集合（可选按 cwd 解析为绝对路径）」，由 `keyAliases` 拆分复合键，后续对任一路径的引用都计为对该节点的引用。解释器/二进制扩展名（`.exe`/`.dll`/`.so`/`.pyc`）不纳入文件集合。',
    '- 同时修正 `keyAliases`：旧实现对任何含 `/` 的键（含整条 shell 命令）都取「最后一个 `/` 之后」作 basename，长命令会产出 `"null | head"` 一类伪别名；新实现仅对路径键与复合键中的路径部分生成 basename，且不再按扩展名白名单误删 `.sql`/`.miora`/`.clean`/`.gitignore`/无扩展名文件与目录的合法 basename。',
    '- 路径抽取补充：`/tmp/<file>` 视为真实临时文件，`$VAR/` 前缀剥离后取稳定相对路径后缀，扩展名表纳入 `.sql`/`.clean`/`.miora`；解释器二进制仍排除。',
    '- 官方 WorkBuddy transcript 无 `sourceEventSeqs` 或结构化路径字段，路径只能从 `function_call.arguments` 与 `cwd` 提取；`readCount` / `lastReferencedSeq` / `gap` 定义不变，仍只看 plan 之前。',
    '',
    '## 2. 配对节点迁移表',
    '',
    '| 组 | 配对节点 | 旧 needed | 新 needed | 旧冷节点 | 旧冷但被需要 | 旧冷→现热（解除伪冷） | 旧冷 needed→现热（伪冷被证实） | 旧冷 needed→仍冷且 needed |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...fmt('整体', report.overall),
    ...fmt('path', report.path),
    ...fmt('command', report.command),
    '',
    '## 3. 冷/needed 交叉迁移（旧冷集合的四象限）',
    '',
    '| 组 | 旧冷 needed → 仍冷 needed | 旧冷 needed → 仍冷非 needed | 旧冷非 needed → 新冷 needed | 旧冷非 needed → 仍冷非 needed | 旧冷非 needed → 现热 | 旧热 → 仍热 | 旧热 → 现冷 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|',
    ...['overall', 'path', 'command'].map((k) => {
      const x = report[k].cross;
      return `| ${k} | ${x.oldColdNeededStillColdNeeded} | ${x.oldColdNeededStillColdNotNeeded} | ${x.oldColdNotNeededBecameColdNeeded} | ${x.oldColdNotNeededStillColdNotNeeded} | ${x.oldColdNotNeededBecameHot} | ${x.oldHotStayedHot} | ${x.oldHotBecameCold} |`;
    }),
    '',
    '## 4. 路径绑定归因（仅旧冷→现热节点）',
    '',
    `| 组 | 现热节点 | 含抽取路径 | 中位抽取路径数 | 由 plan 前路径引用命中 | 仅由 plan 后路径引用命中 |`,
    '|---|---:|---:|---:|---:|---:|',
    ...['overall', 'path', 'command'].map((k) => {
      const g = report[k];
      const hot = g.oldColdResolvedToHot;
      return `| ${k} | ${hot} | ${g.resolvedWithPaths} | ${g.medianExtractedPathsOnOldCold} | ${g.resolvedViaPathPre} | ${g.resolvedViaPathPostOnly} |`;
    }),
    '',
    '## 5. 边界',
    '',
    '- 「伪冷」指旧键定义下 `gap == null`、修正后 `gap != null`；这不等于所有修正后仍冷的节点都是真实语义冷，路径抽取基于命令文本字符串，不含命令输出中的隐含路径。',
    '- 反向迁移（旧热→现冷）**不能笼统称为精度修正**：抽检发现中间版 `3dfdf72` 的 237 条中有 20 条为路径型合法 basename 被过紧白名单丢弃的真实精度回退，已通过「仅对路径部分生成 basename、纳入 `/tmp/<file>`、`$VAR/` 后缀及 `.sql`/`.clean`/`.miora`」修复（恢复 75 条）。当前残余 162 条全部来自移除长命令尾伪别名，逐条抽检见 `workbuddy/results/wb-g2-key-audit-20270101.{md,json}`。',
    '- `needed` 仍是资源键字符串级下界，`error`/`correction` 仅为失败弱代理；纯观测回测，未接入任何门控。',
    '',
  ];
  writeFileSync(`${baseFile}.md`, md.join('\n'), 'utf8');
  console.log(`pairs=${pairs.length}`);
  for (const k of ['overall', 'path', 'command']) {
    const g = report[k];
    console.log(`${k}: oldCold=${g.oldCold} oldColdNeeded=${g.oldColdNeeded} resolvedToHot=${g.oldColdResolvedToHot} (${pct(g.oldColdResolvedShareOfCold)}) neededResolved=${g.oldColdNeededResolvedToHot} (${pct(g.oldColdNeededResolvedShare)}) remain=${g.oldColdNeededRemainingCold}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
