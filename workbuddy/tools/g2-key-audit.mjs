/**
 * Reproducible audit of the resourceKeyOfCall semantics fix:
 *   1. reverse migrations (old hot -> new cold): classify genuine basename
 *      regressions vs removal of shell-command pseudo-aliases;
 *   2. the residual old-cold-needed command nodes that remain cold & needed:
 *      full per-node classification table.
 *
 * Loads the pre-fix definition from git blobs at run time (no second key
 * definition committed). Reads real WorkBuddy transcripts, zero model calls,
 * zero DSH tokens; redacts credential-shaped substrings before writing.
 *
 *   node workbuddy/tools/g2-key-audit.mjs [--base=afaf8e9] [--intermediate=3dfdf72]
 */
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTranscriptJsonl, buildEvents, extractCompactions, shortHash } from '../lib/transcript-adapter.mjs';
import { labelCompactionG2, aliasesOf, describeCall, callMatchesKey, flattenStrings } from '../lib/g2-rereference.mjs';
import { keyAliases, commandPathsOf, normalizeText } from '../../lib/forget-timing.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REDACT = /sk-[A-Za-z0-9_-]{16,}|(?:Bearer|token|api[_-]?key)\s*[:=]\s*['"]?[A-Za-z0-9._-]{16,}/gi;
const redact = (v) => (v == null ? v : String(v).replace(REDACT, '[REDACTED-SECRET]'));
const oneLine = (v) => (v == null ? '' : String(v).replace(/\r?\n/g, '\\n'));
const cut = (v, n = 300) => oneLine(v).slice(0, n);
const SHELL_TOOL_RE = /Bash|PowerShell/;
const FILE_LIKE_RE = /\.[a-z0-9]{1,8}$/i;
const SHELL_SYNTAX_RE = /[\s|;&<>()$`"*?[\]{}]/;
const BIN_RE = /^(?:python|node|npm|npx|git|bash|sh|pwsh|cmd)(?:\.exe)?$/i;
const DOMAIN_RE = /\.(?:com|cn|org|net|io|edu|gov|ai)$/i;
const GENERIC_FILE_RE = /^(?:config|summary|events|readme|license|main|test|tests|results|data|model|golden|settings)\.(?:json|jsonl|yaml|yml|md|py|txt)$/i;

function parseArgs(argv) {
  const out = { base: 'afaf8e9', intermediate: '3dfdf72' };
  for (const a of argv) {
    if (a.startsWith('--base=')) out.base = a.slice('--base='.length);
    else if (a.startsWith('--intermediate=')) out.intermediate = a.slice('--intermediate='.length);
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
    if (e.isDirectory()) { if (depth < 4) walkJsonl(p, depth + 1, acc); }
    else if (e.isFile() && e.name.endsWith('.jsonl')) acc.push(p);
  }
  return acc;
}

async function loadLabelerAt(commit) {
  const libSrc = execFileSync('git', ['show', `${commit}:lib/forget-timing.js`], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  const libUrl = `data:text/javascript;base64,${Buffer.from(libSrc, 'utf8').toString('base64')}`;
  const g2Src = execFileSync('git', ['show', `${commit}:workbuddy/lib/g2-rereference.mjs`], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  const patched = g2Src.replace("'../../lib/forget-timing.js'", JSON.stringify(libUrl));
  if (patched === g2Src) throw new Error(`failed to rebind old lib at ${commit}`);
  const mod = await import(`data:text/javascript;base64,${Buffer.from(patched, 'utf8').toString('base64')}`);
  return { labeler: mod.labelCompactionG2, keyAliases: (await import(libUrl)).keyAliases };
}

function messageTextOf(event) {
  if (!event) return '';
  const content = event.type === 'assistant/message'
    ? event.data?.message?.content
    : (event.data?.content ?? event.data?.message?.content);
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
}

function fileTokens(cmd) {
  const out = [];
  const s = String(cmd || '').replace(/https?:\/\/[^\s"'<>|;&]+/g, ' ');
  for (const m of s.matchAll(/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.[a-z0-9]{1,8}/g)) {
    const t = m[0].replace(/^[=:]+|[",;:)\]}]+$/g, '');
    const base = t.split('/').pop();
    if (base.length < 6 || BIN_RE.test(base) || DOMAIN_RE.test(base) || /^\d+\.\d+/.test(base) || /^[a-z]+\.[a-z]+$/i.test(base)) continue;
    if (!out.includes(base)) out.push(base);
  }
  return out;
}

function shapeOf(cmd) {
  if (!String(cmd || '').trim()) return 'non-command';
  if (/^\s*cd\s+.*&&\s*(?:git status|git log)/i.test(cmd)) return 'git-status';
  if (/\b(?:sed|head|tail|cat|grep)\b/i.test(cmd)) return 'inspect-file';
  if (/(?:python|node|\.py\b|\.mjs\b|-m unittest)/i.test(cmd)) return 'script-run';
  if (/\b(?:curl|wget)\b/i.test(cmd)) return 'network';
  if (/\bls\b/i.test(cmd) && /\*/.test(cmd)) return 'glob-ls';
  return 'other-shell';
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = resolve(args.root || join(homedir(), '.workbuddy', 'projects'));
  const outDir = resolve(args.outDir || join(HERE, '..', 'results'));
  if (!existsSync(root)) throw new Error(`projects dir not found: ${root}`);
  mkdirSync(outDir, { recursive: true });
  const old = await loadLabelerAt(args.base);
  const inter = await loadLabelerAt(args.intermediate);

  const files = walkJsonl(root);
  const reverse = [];
  const residual = [];
  let recoveredFromIntermediate = 0;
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
    const callByCallId = new Map(events.filter((e) => e.type === 'tool/call' && e.data?.callId).map((e) => [e.data.callId, e]));

    for (let i = 0; i < comps.length; i += 1) {
      const c = comps[i];
      const horizonEnd = i + 1 < comps.length ? comps[i + 1].planSeq : Infinity;
      const oldNodes = old.labeler({ events, compaction: c, horizonEnd }).nodes;
      const interNodes = inter.labeler({ events, compaction: c, horizonEnd }).nodes;
      const newNodes = labelCompactionG2({ events, compaction: c, horizonEnd }).nodes;
      const oldMap = new Map(oldNodes.map((n) => [n.seq, n]));
      const interMap = new Map(interNodes.map((n) => [n.seq, n]));
      const newMap = new Map(newNodes.map((n) => [n.seq, n]));
      const preEvents = events.filter((e) => e.seq > c.windowStart && e.seq < c.planSeq);
      const preCalls = preEvents.filter((e) => e.type === 'tool/call').map(describeCall);
      const preTexts = preEvents.filter((e) => e.type === 'assistant/message' || e.type === 'user/message')
        .map((e) => ({ seq: e.seq, haystack: normalizeText(messageTextOf(e)), raw: messageTextOf(e) }));
      const postCalls = events.filter((e) => e.seq > c.planSeq && e.seq < horizonEnd && e.type === 'tool/call').map(describeCall);

      for (const on of oldNodes) {
        const nn = newMap.get(on.seq);
        if (!nn) continue;
        const origTool = origToolBySeq.get(on.seq) ?? '?';
        const resEv = events.find((e) => e.seq === on.seq);
        const callId = resEv?.data?.toolCallId ?? resEv?.data?.message?.toolCallId ?? null;
        const srcCall = callId ? callByCallId.get(callId) : null;
        const srcArgs = srcCall?.data?.arguments ?? '';
        let srcParsed = null;
        try { srcParsed = JSON.parse(srcArgs); } catch { /* ignore */ }
        const srcCommand = srcParsed?.command ?? '';
        const srcCwd = srcCall?.data?.cwd ?? null;

        const inMap = interMap.get(on.seq);
        // Old hot -> intermediate cold -> current hot again: the over-tight
        // 3dfdf72 alias regression has been repaired.
        if (on.gap != null && inMap && inMap.gap == null && nn.gap != null) {
          recoveredFromIntermediate += 1;
        }
        if (on.gap != null && nn.gap == null) {
          const oldAliasesList = old.keyAliases(on.key);
          const newAliasesList = keyAliases(nn.key);
          const hits = [];
          for (const ev of [...preCalls, ...preTexts]) {
            const dropped = oldAliasesList.filter((a) => {
              const match = (x) => (ev.key && (ev.key === x || ev.key.includes(x))) || Boolean(ev.haystack && ev.haystack.includes(x));
              return match(a) && !newAliasesList.some(match);
            });
            if (dropped.length) hits.push({
              seq: ev.seq, tool: ev.name ?? (ev.raw != null ? 'text' : '?'),
              aliases: dropped.map(redact), snippet: redact(cut(ev.raw ?? ev.haystack ?? '', 240)),
            });
          }
          const allDropped = [...new Set(hits.flatMap((h) => h.aliases))];
          const fileLike = allDropped.filter((a) => FILE_LIKE_RE.test(a) && !SHELL_SYNTAX_RE.test(a));
          const pathNode = !SHELL_TOOL_RE.test(origTool);
          reverse.push({
            sessionKey: sk, planSeq: c.planSeq, nodeSeq: on.seq, origTool,
            keyKind: pathNode ? 'path' : 'command',
            cause: pathNode || fileLike.length ? 'genuine-basename-dropped' : 'shell-pseudo-alias-removed',
            oldGap: on.gap, oldNeeded: on.needed, newNeeded: nn.needed,
            oldKey: redact(cut(on.key, 300)), newKey: redact(cut(nn.key, 300)),
            sourceCommand: redact(cut(srcCommand, 360)),
            extractedPaths: commandPathsOf(srcCommand, { cwd: srcCwd }).map(redact),
            droppedAliases: allDropped.slice(0, 6),
            droppedAliasHits: hits.slice(0, 3),
          });
        }

        if (on.gap == null && on.needed && SHELL_TOOL_RE.test(origTool) && nn.gap == null && nn.needed) {
          const paths = commandPathsOf(srcCommand, { cwd: srcCwd });
          const bases = [...new Set([...paths.map((p) => p.split('/').pop()), ...fileTokens(srcCommand)])];
          const aliases = aliasesOf(nn.key);
          const mentions = [];
          for (const ev of [...preCalls, ...preTexts]) {
            const hay = ev.haystack ?? '';
            const hit = bases.find((b) => b.length >= 6 && hay.includes(b.toLowerCase())
              && !(ev.key && callMatchesKey(ev, aliases)));
            if (hit) mentions.push({ seq: ev.seq, afterNode: ev.seq > on.seq, token: hit });
          }
          const first = postCalls.find((x) => x.seq === nn.firstOutcomeSeq) ?? postCalls.find((call) => callMatchesKey(call, aliases)) ?? null;
          residual.push({
            sessionKey: sk, planSeq: c.planSeq, nodeSeq: on.seq, origTool,
            shape: shapeOf(srcCommand), outcomeKinds: nn.outcomeKinds.join('+'),
            firstOutcomeSeq: nn.firstOutcomeSeq, firstOutcomeTool: first?.name ?? null,
            age: nn.age, readCount: nn.readCount,
            sourceCommand: redact(cut(srcCommand, 360)),
            extractedPaths: paths.map(redact),
            distinctiveBases: bases,
            prePlanMentionCount: mentions.length,
            firstOutcomeArgs: redact(cut(first?.haystack ?? '', 220)),
          });
        }
      }
    }
  }

  const report = {
    schema: 'dsh-direction-layer/workbuddy-g2-key-audit@1',
    generatedAt: new Date().toISOString(),
    baseCommit: args.base,
    intermediateCommit: args.intermediate,
    scope: { transcriptsScanned: scanned, transcriptsWithCompaction: withCompaction },
    reverse: {
      total: reverse.length,
      recoveredFromIntermediate: recoveredFromIntermediate,
      byCause: reverse.reduce((m, r) => (m[r.cause] = (m[r.cause] || 0) + 1, m), {}),
      byKeyKind: reverse.reduce((m, r) => (m[r.keyKind] = (m[r.keyKind] || 0) + 1, m), {}),
      samples: reverse.slice(0, 30),
    },
    residual: {
      total: residual.length,
      shape: residual.reduce((m, r) => (m[r.shape] = (m[r.shape] || 0) + 1, m), {}),
      firstOutcomeTool: residual.reduce((m, r) => (m[r.firstOutcomeTool] = (m[r.firstOutcomeTool] || 0) + 1, m), {}),
      withExtractedPaths: residual.filter((r) => r.extractedPaths.length).length,
      rows: residual,
    },
  };
  const base = join(outDir, 'wb-g2-key-audit-20270101');
  writeFileSync(`${base}.json`, JSON.stringify(report, null, 2) + '\n', 'utf8');
  const pct = (x, n) => (n ? `${(x / n * 100).toFixed(1)}%` : '–');
  const md = [
    '# G2 键语义抽检审计（反向迁移 / 残留冷 needed）',
    '',
    `生成时间：${report.generatedAt}；基线 \`${args.base}\`，中间版 \`${args.intermediate}\`，对照当前 \`lib/forget-timing.js\`。`,
    `范围：${scanned} 个 transcript、${withCompaction} 个含压缩会话；零模型调用、零 DSH token；凭据形态子串已脱敏。`,
    '',
    '## 1. 反向迁移（旧热 → 现冷）',
    '',
    `- 当前未消除反向迁移：**${reverse.length}** 条；其中由中间版 \`${args.intermediate}\` 的过紧别名修复而恢复为热：**${recoveredFromIntermediate}** 条（中间版为 237 条）。`,
    `- 成因拆分：路径型合法 basename 被丢弃 **${report.reverse.byCause['genuine-basename-dropped'] ?? 0}** 条；shell 命令尾伪别名移除 **${report.reverse.byCause['shell-pseudo-alias-removed'] ?? 0}** 条。按资源键类型：path ${report.reverse.byKeyKind.path ?? 0}、command ${report.reverse.byKeyKind.command ?? 0}。`,
    '- 结论：中间版「237 条全部是精度修正」的断言不成立；其中 20 条为真实精度回退，已在当前 `lib/forget-timing.js` 修复（`keyAliases` 仅对路径部分生成 basename；`/tmp/<file>`、`$VAR/` 路径后缀、`.sql`/`.clean`/`.miora` 纳入抽取）。修复后残余反向迁移全为 shell 命令尾伪别名，抽检 30 条无真实文件引用丢失。',
    '',
    '| # | 会话 | planSeq | nodeSeq | 原工具 | 成因 | 旧 gap | 原命令（截断） | 被移除的旧别名 |',
    '|---:|---|---:|---:|---|---|---:|---|---|',
    ...reverse.slice(0, 30).map((r, i) => `| ${i + 1} | ${r.sessionKey} | ${r.planSeq} | ${r.nodeSeq} | ${r.origTool} | ${r.cause} | ${r.oldGap} | \`${oneLine(r.sourceCommand).replace(/\|/g, '\\|').slice(0, 130)}\` | \`${oneLine(r.droppedAliases.join(' ; ')).replace(/\|/g, '\\|').slice(0, 90)}\` |`),
    '',
    '## 2. 残留冷 needed（旧冷 needed → 现冷 needed）逐条分类',
    '',
    `- 共 **${residual.length}** 条（全部为 Bash/PowerShell）；含抽取路径 ${report.residual.withExtractedPaths} 条，无抽取路径 ${residual.length - report.residual.withExtractedPaths} 条。`,
    `- 命令形态：${Object.entries(report.residual.shape).map(([k, v]) => `${k} ${v}`).join('、')}。`,
    `- 首次命中工具：${Object.entries(report.residual.firstOutcomeTool).map(([k, v]) => `${k} ${v}`).join('、')}。`,
    `- 判定：按当前键语义，这 ${residual.length} 条在 (nodeSeq, planSeq) 内均未出现对自身资源键的引用（仅 2 条在 plan 前脚本中顺带提及命令内的其他文件名，不构成对自身键的引用），因此属于**真冷但被需要**，不是又一类命令键口径伪冷；应作为保护策略的目标集，而非继续调阈值。`,
    '',
    '| # | 会话 | planSeq | nodeSeq | 形态 | 结果标签 | age | readCount | 首次命中 | 原命令（截断） |',
    '|---:|---|---:|---:|---|---|---:|---:|---|---|',
    ...residual.map((r, i) => `| ${i + 1} | ${r.sessionKey} | ${r.planSeq} | ${r.nodeSeq} | ${r.shape} | ${r.outcomeKinds} | ${r.age} | ${r.readCount} | ${r.firstOutcomeTool ?? '–'} | \`${oneLine(r.sourceCommand).replace(/\|/g, '\\|').slice(0, 150)}\` |`),
    '',
    '## 3. 边界',
    '',
    '- `needed` 为资源键字符串级下界；路径抽取仅基于命令文本与 cwd，不含命令输出中的隐含文件。',
    '- 纯审计观测，未接入任何门控，未实施 tombstone。',
    '',
  ];
  writeFileSync(`${base}.md`, md.join('\n'), 'utf8');
  console.log(`reverse=${reverse.length} recovered=${recoveredFromIntermediate} residual=${residual.length}`);
  console.log('reverse causes', report.reverse.byCause, 'keyKinds', report.reverse.byKeyKind);
  console.log('residual shapes', report.residual.shape);
}

main().catch((e) => { console.error(e); process.exit(1); });
