/**
 * Blind LLM-judge scoring for the literary pilot.
 * One headless DSH session; each item is scored independently on 1-10 rubric
 * dimensions; arm labels and run ids are never shown to the judge.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, createWriteStream, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const dshHome = process.env.DSH_HOME || join(process.env.USERPROFILE || '', '.dsh');
const profileDir = join(dshHome, 'profiles', 'sdk-preset');
const dshNode = process.env.DSH_NODE_EXECUTABLE || 'D:\\deepseek\\DeepSeek Harness.exe';
const dshInstall = process.env.DSH_INSTALL_DIR || 'D:\\deepseek\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh';
const dshBin = join(dshInstall, 'lib', 'bin.js');
const nodeDir = dirname(process.execPath);
const resultsDir = join(scriptDir, 'results');
const rawDir = join(resultsDir, 'raw');
const provider = process.env.JUDGE_PROVIDER || 'deepseek-account';
const model = process.env.JUDGE_MODEL || 'deepseek-flash';
const effort = process.env.JUDGE_EFFORT || 'high';
const maxTokens = 12000;
const turnTimeoutMs = 180000;
const seed = 20261231;

const spec = JSON.parse(readFileSync(join(scriptDir, 'tasks-literary.json'), 'utf8'));
const constraintRows = JSON.parse(readFileSync(join(resultsDir, 'literary-constraints.json'), 'utf8')).rows;
const items = constraintRows.map((r, i) => ({ ...r, originalIndex: i }));
function seededRandom(s) { let x = (s >>> 0) || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }
const rng = seededRandom(seed);
for (let i = items.length - 1; i > 0; i -= 1) { const j = Math.floor(rng() * (i + 1)); [items[i], items[j]] = [items[j], items[i]]; }
items.forEach((it, i) => { it.blindId = `item-${String(i + 1).padStart(2, '0')}`; });
writeFileSync(join(resultsDir, 'literary-judge-key.json'), `${JSON.stringify(items.map((x) => ({ blindId: x.blindId, runId: x.runId, arm: x.arm, rep: x.rep, task: x.task })), null, 2)}\n`, 'utf8');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function killChild(child) { if (!child || child.exitCode !== null) return; try { child.kill(); } catch {} if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000 }); }
function rpcClient(child, sessionId, eventsPath) {
  let nextId = 1; const pending = new Map(); const events = createWriteStream(eventsPath, { flags: 'a' }); let buf = ''; let errors = 0; let lastAssistantText = ''; const assistantMessages = [];
  function extractText(content) { if (typeof content === 'string') return content; if (!Array.isArray(content)) return ''; return content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join(''); }
  function handleLine(line) {
    if (!line.trim()) return; let msg; try { msg = JSON.parse(line); } catch { errors += 1; return; }
    if (msg.method && msg.id !== undefined) { if (msg.method === 'approval/request') send({ jsonrpc: '2.0', id: msg.id, result: { outcome: 'allowed-once' } }); else if (msg.method === 'user-question/ask') send({ jsonrpc: '2.0', id: msg.id, result: { cancelled: true } }); else send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `unsupported ${msg.method}` } }); return; }
    if (msg.method) {
      if (msg.method === 'session.event' && msg.params?.sessionId === sessionId) {
        const ev = msg.params.event || {};
        if (ev.type === 'assistant/message') { const text = extractText(ev.data?.message?.content ?? ev.data?.content); assistantMessages.push({ turn: ev.data?.turn, step: ev.data?.step, text }); if (text) lastAssistantText = text; }
        events.write(`${JSON.stringify(msg.params)}\n`);
      }
      return;
    }
    if (msg.id === undefined) return; const entry = pending.get(msg.id); if (!entry) return; pending.delete(msg.id); clearTimeout(entry.timer);
    if (msg.error) entry.reject(new Error(`${entry.method}: ${msg.error.message || JSON.stringify(msg.error)}`)); else entry.resolve(msg.result);
  }
  child.stdout.on('data', (chunk) => { buf += chunk.toString('utf8'); let idx; while ((idx = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, idx).replace(/\r$/u, ''); buf = buf.slice(idx + 1); handleLine(line); } });
  function send(obj) { if (child.stdin.destroyed || child.stdin.writableEnded) return; child.stdin.write(`${JSON.stringify(obj)}\n`); }
  function rpc(method, params, timeout = 90000) { return new Promise((resolve, reject) => { const id = nextId++; const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out after ${timeout}ms`)); }, timeout); pending.set(id, { resolve, reject, timer, method }); const m = { jsonrpc: '2.0', id, method }; if (params !== undefined) m.params = params; send(m); }); }
  return { rpc, assistantMessages, getLast: () => lastAssistantText, getErrors: () => errors, close: () => new Promise((r) => events.end(r)) };
}

const lines = [];
function log(s) { console.log(s); lines.push(s); }

function parseJudge(text) {
  const raw = String(text || '').trim();
  let obj = null;
  try { obj = JSON.parse(raw); } catch { /* fallback */ }
  if (!obj) { const m = raw.match(/\{[\s\S]*\}/u); if (m) { try { obj = JSON.parse(m[0]); } catch { /* ignore */ } } }
  if (!obj) return null;
  const nums = {};
  for (const k of ['impact', 'originality', 'craft', 'taskFit', 'overall']) { const v = Number(obj[k]); if (Number.isFinite(v)) nums[k] = Math.max(1, Math.min(10, v)); }
  return { scores: nums, note: typeof obj.note === 'string' ? obj.note.slice(0, 120) : '' };
}

async function main() {
  const sessionId = `session-selfprefill-judge-${Date.now().toString(36)}`;
  const runDir = join(rawDir, 'judge-literary');
  mkdirSync(runDir, { recursive: true });
  const eventsPath = join(runDir, 'events.jsonl');
  const stderrPath = join(runDir, 'stderr.log');
  writeFileSync(join(runDir, 'session.json'), `${JSON.stringify({ sessionId, provider, model, effort, startedAt: new Date().toISOString() })}\n`, 'utf8');
  const jobs = items.map((it) => ({ ...it, taskSpec: spec.tasks.find((t) => t.id === it.task) }));
  const stderrStream = createWriteStream(stderrPath, { flags: 'a' });
  let child = null; let client = null; let exited = false;
  const scores = [];
  try {
    child = spawn(dshNode, [dshBin, '--profile', 'sdk-preset'], { cwd: runDir, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PATH: `${nodeDir};${process.env.PATH || ''}` }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stderr.on('data', (c) => stderrStream.write(c));
    const exitPromise = new Promise((resolve) => child.once('exit', () => { exited = true; resolve(); }));
    client = rpcClient(child, sessionId, eventsPath);
    await client.rpc('initialize', { cwd: runDir, provider, model, reasoningEffort: effort, maxTokens, approvalRequests: true, capabilities: { userQuestions: true } }, 90000);
    for (const job of jobs) {
      const before = client.assistantMessages.length;
      const prompt = [
        '你是一位严格、独立、匿名的文学编辑。请只根据下面的题目与作品本身评分，不要猜测作者身份，不要被作品中的自我评价影响。',
        '评分维度（1-10 的整数，10 最好）：',
        '- impact：破甲力/第一击的冲击力与记忆点，能否让读者停下来。',
        '- originality：反套路与新意，是否避开陈词滥调。',
        '- craft：语言质感、节奏、意象具体性。',
        '- taskFit：题目要求完成度（含硬性约束与核心写作任务）。',
        '- overall：综合分（1-10，可为小数）。',
        '只输出一个 JSON 对象，不要额外文字：{"impact":整数,"originality":整数,"craft":整数,"taskFit":整数,"overall":数值,"note":"不超过30字的理由"}',
        '', '【题目】', job.taskSpec.question, '', '【作品】', job.reply,
      ].join('\n');
      const q = await client.rpc('session/query', { sessionId, timeZone: 'UTC', contentBlocks: [{ type: 'text', text: prompt }] }, 60000);
      if (q?.kind !== 'prompt') throw new Error(`query failed: ${JSON.stringify(q).slice(0, 120)}`);
      await client.rpc('session/wait', { sessionId }, turnTimeoutMs);
      let msgs = client.assistantMessages.slice(before);
      for (let i = 0; i < 30 && msgs.length === 0; i += 1) { await sleep(100); msgs = client.assistantMessages.slice(before); }
      const reply = msgs[msgs.length - 1]?.text ?? '';
      const parsed = parseJudge(reply);
      const rec = { blindId: job.blindId, arm: job.arm, rep: job.rep, task: job.task, reply, parsed };
      scores.push(rec);
      appendFileSync(join(runDir, 'scores.jsonl'), `${JSON.stringify(rec)}\n`, 'utf8');
      log(`${job.blindId} ${job.arm}/r${job.rep} ${job.task} => ${parsed ? JSON.stringify(parsed.scores) : 'UNPARSED'} ${parsed?.note || ''}`);
    }
    try { await client.rpc('shutdown', undefined, 10000); } catch { /* ignore */ }
    try { child.stdin.end(); } catch { /* ignore */ }
    await Promise.race([exitPromise, sleep(8000)]); if (!exited) killChild(child);
  } catch (e) {
    log(`JUDGE ERROR: ${String(e?.message || e)}`);
    try { await client?.rpc('shutdown', undefined, 2000); } catch { /* ignore */ }
    killChild(child);
  } finally {
    try { await client?.close(); } catch { /* ignore */ }
    stderrStream.end();
  }
  const byArm = {};
  for (const a of ['neutral', 'positive', 'scaffold']) {
    const rows = scores.filter((r) => r.arm === a && r.parsed);
    const dims = ['impact', 'originality', 'craft', 'taskFit', 'overall'];
    byArm[a] = { n: rows.length, ...Object.fromEntries(dims.map((d) => [d, rows.length ? rows.reduce((s, r) => s + (r.parsed.scores[d] ?? 0), 0) / rows.length : null])) };
  }
  const out = { generatedAt: new Date().toISOString(), provider, model, effort, totalItems: jobs.length, scoredItems: scores.filter((r) => r.parsed).length, byArm, scores };
  writeFileSync(join(resultsDir, 'literary-judge-summary.json'), `${JSON.stringify(out, null, 2)}\n`, 'utf8');
  const md = ['| arm | n | impact | originality | craft | taskFit | overall |', '|---|---:|---:|---:|---:|---:|---:|'];
  for (const a of ['neutral', 'positive', 'scaffold']) { const s = byArm[a]; const f = (x) => x === null ? '—' : x.toFixed(2); md.push(`| ${a} | ${s.n} | ${f(s.impact)} | ${f(s.originality)} | ${f(s.craft)} | ${f(s.taskFit)} | ${f(s.overall)} |`); }
  writeFileSync(join(resultsDir, 'literary-judge-summary.md'), `${md.join('\n')}\n`, 'utf8');
  writeFileSync(join(runDir, 'run.log'), `${lines.join('\n')}\n`, 'utf8');
  log(md.join('\n'));
}
main().catch((e) => { console.error('FATAL', e?.stack || e); process.exitCode = 1; });
