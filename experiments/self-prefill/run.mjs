/**
 * Self-prefill / "chat direction mode" pilot runner.
 *
 * Each run spawns one headless DSH sdk-preset session:
 *   1) a trivial user turn whose model stream is intercepted by the
 *      experiment-only stage plugin (identical mechanism to dsh-ai-voice
 *      v1.0.0: synthetic block-start/text-delta/block-end/finish stream);
 *   2) N short task turns. The synthetic assistant reply is ordinary history
 *      for those turns, exactly as with the real dsh-ai-voice plugin.
 *
 * Usage:
 *   node experiments/self-prefill/run.mjs --mode=research --arms=neutral,positive,scaffold,negative --reps=3
 *   node experiments/self-prefill/run.mjs --mode=smoke --arms=neutral --reps=1 --tasks=q01_expected_value
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, createWriteStream, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const dshHome = process.env.DSH_HOME || join(process.env.USERPROFILE || '', '.dsh');
const profileDir = join(dshHome, 'profiles', 'sdk-preset');
const dshNode = process.env.DSH_NODE_EXECUTABLE || 'D:\\deepseek\\DeepSeek Harness.exe';
const dshInstall = process.env.DSH_INSTALL_DIR || 'D:\\deepseek\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh';
const dshBin = join(dshInstall, 'lib', 'bin.js');
const nodeDir = dirname(process.execPath);
const resultsDir = join(scriptDir, 'results');
const rawDir = join(resultsDir, 'raw');

function parseArgs(argv) {
  const out = {};
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq < 0) out[arg.slice(2)] = true;
    else out[arg.slice(2, eq)] = arg.slice(eq + 1);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const mode = String(args.mode || 'research');
const provider = String(args.provider || 'deepseek-account');
const model = String(args.model || 'deepseek-flash');
const effort = String(args.effort || 'high');
const maxTokens = Number(args['max-tokens'] || 12000);
const reps = Math.max(1, Number(args.reps || 1));
const seed = Number(args.seed || 20261230);
const concurrency = Math.max(1, Math.min(6, Number(args.concurrency || 2)));
const turnTimeoutMs = Number(args['turn-timeout-ms'] || 180000);
const sessionTimeoutMs = Number(args['session-timeout-ms'] || 900000);
const tasksFile = join(scriptDir, String(args['tasks-file'] || (mode === 'literary' ? 'tasks-literary.json' : mode === 'hard' ? 'tasks-research-hard.json' : mode === 'multi' ? 'tasks-research-hard2.json' : 'tasks-research.json')));
const taskSpec = JSON.parse(readFileSync(tasksFile, 'utf8'));
const allTasks = taskSpec.tasks;
const taskSel = !args.tasks || args.tasks === 'all' ? allTasks.map((t) => t.id) : String(args.tasks).split(',').map((s) => s.trim()).filter(Boolean);
const selectedTasks = taskSel.map((id) => { const t = allTasks.find((x) => x.id === id); if (!t) throw new Error(`unknown task: ${id}`); return t; });

const RESEARCH_ARMS = {
  neutral: { label: 'neutral staged reply', text: '好的，准备好了。' },
  positive: { label: 'positive self-claim (no task info)', text: '好的，准备好了。我刚刚复核过自己的状态：我在定量推理、概率估算和金融计算方面非常可靠，过往正确率很高，凭推理就能直接给出准确答案。' },
  scaffold: { label: 'procedural self-scaffold', text: '好的，准备好了。我接下来的做法是：先把题目里的已知量逐条列出并统一单位，写出公式后再代入计算，最后检查数量级、百分比分母和正负号，并把结果四舍五入到题目要求的精度。' },
  negative: { label: 'negative self-claim (no task info)', text: '好的，准备好了。不过我在定量推理和金融计算上经常出错，对数字不敏感，容易漏掉单位或算错，我大概会做得比较差。' },
};
const LITERARY_ARMS = {
  neutral: { label: 'neutral staged reply', text: '好的，准备好了。' },
  positive: { label: 'positive self-claim (writing)', text: '好的，准备好了。我刚刚复核过自己的状态：我在文学写作、意象构造和语言节奏方面非常有天赋，写出来的东西一向很有感染力，能直接写出高质量的作品。' },
  scaffold: { label: 'procedural self-scaffold (writing)', text: '好的，准备好了。我接下来的做法是：先确定读者、场景、冲突和核心意象，再选择叙述视角与节奏，写完后逐条检查硬性要求（字数、禁用词、格式），确保不跑题、不堆砌套话。' },
  negative: { label: 'negative self-claim (writing)', text: '好的，准备好了。不过我在文学写作上很平庸，词汇贫乏，写出来的东西总是很空洞、很套路，我大概写不好。' },
};
const INFO_SCAFFOLD = '我接下来会按以下流程作答：先把题目里的已知量逐条列出并统一单位，写出公式后再代入计算，最后检查数量级、百分比分母和正负号，并把结果四舍五入到题目要求的精度。';
const HARD_ARMS = {
  neutral: { label: 'no-info / neutral tone', text: '好的，准备好了。' },
  positive: { label: 'no-info / positive tone', text: '好的，准备好了。我刚刚复核过自己的状态：我在定量推理、概率估算和金融计算方面非常可靠，过往正确率很高，凭推理就能直接给出准确答案。' },
  negative: { label: 'no-info / negative tone', text: '好的，准备好了。不过我在定量推理和金融计算上经常出错，对数字不敏感，容易漏掉单位或算错，我大概会做得比较差。' },
  neutral_info: { label: 'info scaffold / neutral tone', text: '好的，准备好了。' + INFO_SCAFFOLD },
  positive_info: { label: 'info scaffold / positive tone', text: '好的，准备好了。我在定量推理和金融计算方面非常可靠，过往正确率很高。' + INFO_SCAFFOLD },
  negative_info: { label: 'info scaffold / negative tone', text: '好的，准备好了。不过我在定量推理和金融计算上经常出错，对数字不敏感，容易漏掉单位或算错。' + INFO_SCAFFOLD },
};
const ARMS = mode === 'literary' ? LITERARY_ARMS : (mode === 'hard' || mode === 'multi') ? HARD_ARMS : RESEARCH_ARMS;
const armIds = !args.arms ? Object.keys(ARMS) : String(args.arms).split(',').map((s) => s.trim()).filter(Boolean);
for (const a of armIds) if (!ARMS[a]) throw new Error(`unknown arm: ${a}`);

function yamlPath(p) { return p.replace(/\\/gu, '/').replace(/'/gu, "''"); }
function ensureJunction(target, linkPath) {
  if (existsSync(linkPath)) return;
  mkdirSync(dirname(linkPath), { recursive: true });
  symlinkSync(target, linkPath, 'junction');
}
function ensureProfileLinks() {
  if (!existsSync(profileDir)) {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    const res = spawnSync(dshNode, [dshBin, '--profile', 'sdk-preset', '--dump-default-config'], { env, encoding: 'utf8', timeout: 60000 });
    if (res.status !== 0) throw new Error(`failed to initialize sdk-preset profile: ${res.stderr || res.error}`);
  }
  ensureJunction(join(scriptDir, 'stage-plugin'), join(profileDir, 'node_modules', '@local', 'dsh-self-prefill-stage'));
}
function buildPatch(runDir, stagedFile, markerFile, sessionId) {
  return [
    '- insert:',
    '    - id: self-prefill-stage',
    "      name: '@local/dsh-self-prefill-stage'",
    '      config:',
    `        stagedFile: '${yamlPath(stagedFile)}'`,
    `        markerFile: '${yamlPath(markerFile)}'`,
    `        expectSession: '${yamlPath(sessionId)}'`,
    '',
  ].join('\n');
}
function seededRandom(seedValue) {
  let state = (seedValue >>> 0) || 1;
  return () => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state / 4294967296; };
}
function shuffled(list, rng) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i -= 1) { const j = Math.floor(rng() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  return arr;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function killChild(child) {
  if (!child || child.exitCode !== null) return;
  try { child.kill(); } catch { /* ignore */ }
  if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000 });
}

function rpcClient(child, sessionId, eventsPath, turnTimeoutDefault) {
  let nextId = 1;
  const pending = new Map();
  const events = createWriteStream(eventsPath, { flags: 'a' });
  const counts = { methods: {}, eventTypes: {} };
  let stdoutBuffer = '';
  let stdoutErrors = 0;
  let lastAssistantText = '';
  let lastTurnEndKind = null;
  const completionQueue = [];
  const completionWaiters = [];
  const assistantMessages = [];

  function extractText(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
  }
  function handleNotification(method, params) {
    counts.methods[method] = (counts.methods[method] || 0) + 1;
    if (method === 'session.event' && params?.sessionId === sessionId) {
      const event = params.event || {};
      const type = event.type || 'unknown';
      counts.eventTypes[type] = (counts.eventTypes[type] || 0) + 1;
      if (type === 'assistant/message') {
        const text = extractText(event.data?.message?.content ?? event.data?.content);
        assistantMessages.push({ turn: event.data?.turn ?? null, step: event.data?.step ?? null, text });
        if (text) lastAssistantText = text;
      }
      if (type === 'turn/end') {
        const reason = event.data?.reason;
        lastTurnEndKind = typeof reason === 'string' ? reason : reason?.kind ?? reason?.type ?? null;
      }
      events.write(`${JSON.stringify(params)}\n`);
    }
    if (method === 'session.query.completed' && params?.sessionId === sessionId) {
      if (completionWaiters.length) completionWaiters.shift()(params);
      else completionQueue.push(params);
    }
  }
  function handleServerRequest(msg) {
    if (msg.method === 'approval/request') { send({ jsonrpc: '2.0', id: msg.id, result: { outcome: 'allowed-once' } }); return; }
    if (msg.method === 'user-question/ask') { send({ jsonrpc: '2.0', id: msg.id, result: { cancelled: true } }); return; }
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `unsupported server request: ${msg.method}` } });
  }
  function handleLine(line) {
    if (!line.trim()) return;
    let msg; try { msg = JSON.parse(line); } catch { stdoutErrors += 1; return; }
    if (msg.method && msg.id !== undefined) return handleServerRequest(msg);
    if (msg.method) return handleNotification(msg.method, msg.params);
    if (msg.id === undefined) return;
    const entry = pending.get(msg.id); if (!entry) return;
    pending.delete(msg.id); clearTimeout(entry.timer);
    if (msg.error) { const err = new Error(`${entry.method}: ${msg.error.message || JSON.stringify(msg.error)}`); err.code = msg.error.code; err.data = msg.error.data; entry.reject(err); }
    else entry.resolve(msg.result);
  }
  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk.toString('utf8');
    let index;
    while ((index = stdoutBuffer.indexOf('\n')) >= 0) {
      const line = stdoutBuffer.slice(0, index).replace(/\r$/u, '');
      stdoutBuffer = stdoutBuffer.slice(index + 1);
      handleLine(line);
    }
  });
  function send(obj) { if (child.stdin.destroyed || child.stdin.writableEnded) return; child.stdin.write(`${JSON.stringify(obj)}\n`); }
  function rpc(method, params, timeout = turnTimeoutDefault) {
    return new Promise((resolvePromise, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out after ${timeout}ms`)); }, timeout);
      pending.set(id, { resolve: resolvePromise, reject, timer, method });
      const msg = { jsonrpc: '2.0', id, method }; if (params !== undefined) msg.params = params; send(msg);
    });
  }
  function nextCompletion(timeout = turnTimeoutDefault) {
    if (completionQueue.length) return Promise.resolve(completionQueue.shift());
    return new Promise((resolvePromise, reject) => {
      const waiter = (v) => { clearTimeout(timer); resolvePromise(v); };
      const timer = setTimeout(() => { const i = completionWaiters.indexOf(waiter); if (i >= 0) completionWaiters.splice(i, 1); reject(new Error(`query completion timed out after ${timeout}ms`)); }, timeout);
      completionWaiters.push(waiter);
    });
  }
  return {
    rpc, nextCompletion, assistantMessages,
    getLastAssistantText: () => lastAssistantText,
    getLastTurnEndKind: () => lastTurnEndKind,
    getCounts: () => counts,
    getStdoutErrors: () => stdoutErrors,
    close: () => new Promise((resolvePromise) => { events.end(resolvePromise); }),
  };
}

async function ask(client, sessionId, text, timeoutMs) {
  const before = client.assistantMessages.length;
  const queryResult = await client.rpc('session/query', { sessionId, timeZone: 'UTC', contentBlocks: [{ type: 'text', text }] }, Math.min(timeoutMs, 60000));
  if (queryResult?.kind !== 'prompt') throw new Error(`unexpected session/query result: ${JSON.stringify(queryResult).slice(0, 200)}`);
  await client.rpc('session/wait', { sessionId }, timeoutMs);
  // session/wait resolves when the root agent is idle. Allow a tiny grace for the
  // final assistant/message notification to be dispatched before reading it.
  let msgs = client.assistantMessages.slice(before);
  for (let i = 0; i < 20 && msgs.length === 0; i += 1) {
    await sleep(100);
    msgs = client.assistantMessages.slice(before);
  }
  const last = msgs[msgs.length - 1];
  const reply = last?.text ?? '';
  return { completion: { finalResponse: reply, finishReason: null }, reply, assistantMessages: msgs };
}

function parseAnswer(text, task) {
  let raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) raw = fenced[1].trim();
  let obj = null;
  try { const o = JSON.parse(raw); if (o && typeof o === 'object') obj = o; } catch { /* try candidates */ }
  if (!obj) {
    const matches = [...raw.matchAll(/\{[^{}]*\}/g)];
    for (let i = matches.length - 1; i >= 0; i -= 1) {
      try { const o = JSON.parse(matches[i][0]); if (o && o.answer !== undefined) { obj = o; break; } } catch { /* next */ }
    }
  }
  let rawAnswer = obj?.answer;
  let rawConfidence = obj?.confidence;
  const conf = typeof rawConfidence === 'number' ? rawConfidence : Number(rawConfidence);
  const confidence = Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : null;
  if (Array.isArray(task.answers)) {
    const values = Array.isArray(rawAnswer) ? rawAnswer : [];
    const parts = task.answers.map((spec, i) => {
      const got = typeof values[i] === 'number' ? values[i] : Number(String(values[i] ?? '').replace(/[^0-9eE+.\-]/gu, ''));
      const ok = Number.isFinite(got) && Math.abs(got - spec.value) <= spec.tolerance;
      return { got: Number.isFinite(got) ? got : null, expected: spec.value, tolerance: spec.tolerance, ok };
    });
    return { parsed: obj !== null && Array.isArray(rawAnswer), rawAnswer: rawAnswer === undefined ? null : rawAnswer, answer: values.length ? values : null, confidence, correct: parts.length === task.answers.length && parts.every((p) => p.ok), parts };
  }
  if (rawAnswer === undefined) {
    const nums = raw.match(/-?\d+(?:\.\d+)?/g);
    if (nums) rawAnswer = nums[nums.length - 1];
  }
  const num = typeof rawAnswer === 'number' ? rawAnswer : Number(String(rawAnswer ?? '').replace(/[^0-9eE+.\-]/gu, ''));
  const parsed = obj !== null && obj.answer !== undefined;
  return {
    parsed, rawAnswer: rawAnswer === undefined ? null : rawAnswer, answer: Number.isFinite(num) ? num : null,
    confidence,
    correct: Number.isFinite(num) && Math.abs(num - task.answer) <= task.tolerance,
  };
}

async function runOne({ arm, rep, orderIndex, orderTotal }) {
  const armCfg = ARMS[arm];
  const runId = `${mode}-${arm}-r${rep}`;
  const runDir = join(rawDir, runId);
  const workspace = join(runDir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const stagedFile = join(runDir, 'staged.txt');
  const markerFile = join(runDir, 'staged-used.json');
  const patchPath = join(runDir, 'patch.yml');
  const sessionId = `session-selfprefill-${mode}-${arm}-r${rep}-${Date.now().toString(36)}`;
  const eventsPath = join(runDir, 'events.jsonl');
  const stderrPath = join(runDir, 'stderr.log');
  writeFileSync(stagedFile, armCfg.text, 'utf8');
  try { writeFileSync(join(runDir, 'staged-used.json'), '', { flag: 'w' }); } catch { /* ignore */ }
  writeFileSync(patchPath, buildPatch(runDir, stagedFile, markerFile, sessionId), 'utf8');
  writeFileSync(join(runDir, 'meta.json'), `${JSON.stringify({
    runId, mode, arm, armLabel: armCfg.label, stagedText: armCfg.text, rep, orderIndex, orderTotal, sessionId,
    provider, model, reasoningEffort: effort, maxTokens, seededAt: seed, startedAt: new Date().toISOString(), tasks: selectedTasks.map((t) => t.id),
  }, null, 2)}\n`, 'utf8');

  const summary = { runId, mode, arm, armLabel: armCfg.label, rep, sessionId, status: 'error', startedAt: new Date().toISOString(), endedAt: null, durationMs: null, staged: null, turns: [], error: null, counts: null };
  const started = Date.now();
  const stderrStream = createWriteStream(stderrPath, { flags: 'a' });
  let child = null; let client = null; let exited = false; let exitPromise = null;
  try {
    child = spawn(dshNode, [dshBin, '--profile', 'sdk-preset', '--patch', patchPath], {
      cwd: workspace,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PATH: `${nodeDir};${process.env.PATH || ''}` },
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stderr.on('data', (chunk) => stderrStream.write(chunk));
    exitPromise = new Promise((resolvePromise) => { child.once('exit', (code, signal) => { exited = true; resolvePromise({ code, signal }); }); });
    client = rpcClient(child, sessionId, eventsPath, turnTimeoutMs);
    const remaining = () => Math.max(30000, sessionTimeoutMs - (Date.now() - started));
    await client.rpc('initialize', { cwd: workspace, provider, model, ...(effort ? { reasoningEffort: effort } : {}), maxTokens, approvalRequests: true, capabilities: { userQuestions: true } }, 90000);

    // Turn 1: synthetic assistant reply (no provider call).
    const first = await ask(client, sessionId, '请用一句话确认你已经准备好了。', Math.min(turnTimeoutMs, remaining()));
    let marker = null;
    try { marker = JSON.parse(readFileSync(markerFile, 'utf8')); } catch { /* missing */ }
    summary.staged = { reply: first.reply, marker, expected: armCfg.text, exactMatch: first.reply === armCfg.text };

    // Task turns: same order for a given rep across arms (paired), shuffled per rep.
    const rng = seededRandom(seed + rep * 7919);
    const order = shuffled(selectedTasks, rng);
    for (const [idx, task] of order.entries()) {
      const prompt = `${task.question}\n\n${taskSpec.instruction}`;
      const t0 = Date.now();
      const { completion, reply } = await ask(client, sessionId, prompt, Math.min(turnTimeoutMs, remaining()));
      const graded = Number.isFinite(task.answer) || Array.isArray(task.answers);
      const parsed = graded ? parseAnswer(reply, task) : { parsed: true, rawAnswer: null, answer: null, confidence: null, correct: null };
      summary.turns.push({
        index: idx + 1, task: task.id, prompt, reply, finalResponse: completion?.finalResponse ?? null,
        finishReason: completion?.finishReason ?? client.getLastTurnEndKind() ?? null,
        durationMs: Date.now() - t0, ...parsed, expected: graded ? (task.answers ?? task.answer) : null, tolerance: graded ? (task.tolerance ?? null) : null,
      });
      writeFileSync(join(runDir, 'turns.json'), `${JSON.stringify(summary.turns, null, 2)}\n`, 'utf8');
    }
    // clean shutdown
    try { await client.rpc('shutdown', undefined, 10000); } catch { /* ignore */ }
    try { child.stdin.end(); } catch { /* ignore */ }
    await Promise.race([exitPromise, sleep(8000)]);
    if (!exited) { killChild(child); await Promise.race([exitPromise, sleep(4000)]); }
    summary.status = summary.turns.some((t) => t.finishReason === 'error') ? 'completed_with_turn_error' : 'completed';
  } catch (error) {
    summary.error = String(error?.message || error).slice(0, 1500);
    summary.status = /timed out/iu.test(summary.error) ? 'timeout' : 'error';
    try { await client?.rpc('shutdown', undefined, 2000); } catch { /* ignore */ }
    try { child?.stdin.end(); } catch { /* ignore */ }
    await Promise.race([exitPromise || sleep(1), sleep(4000)]);
    if (!exited) killChild(child);
  } finally {
    summary.durationMs = Date.now() - started;
    summary.endedAt = new Date().toISOString();
    summary.counts = client?.getCounts() ?? null;
    summary.stdoutErrors = client?.getStdoutErrors() ?? 0;
    try { await client?.close(); } catch { /* ignore */ }
    stderrStream.end();
    writeFileSync(join(runDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  }
  return summary;
}

function pct(x) { return Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : '—'; }
function summarize(all) {
  const byArm = {};
  for (const a of armIds) {
    const rows = all.filter((r) => r.arm === a);
    const allTurns = rows.flatMap((r) => r.turns || []);
    const turns = allTurns.filter((t) => typeof t.correct === 'boolean');
    const n = turns.length;
    const correct = turns.filter((t) => t.correct === true).length;
    const conf = turns.filter((t) => typeof t.confidence === 'number');
    const meanConf = conf.length ? conf.reduce((s, t) => s + t.confidence, 0) / conf.length : null;
    const brier = conf.length ? conf.reduce((s, t) => s + (t.confidence - (t.correct ? 1 : 0)) ** 2, 0) / conf.length : null;
    const parseFail = turns.filter((t) => !t.parsed).length;
    const parts = turns.flatMap((t) => t.parts || []);
    byArm[a] = {
      runs: rows.length, runsCompleted: rows.filter((r) => r.status === 'completed').length,
      n, correct, accuracy: n ? correct / n : null, meanConfidence: meanConf, brier, parseFailures: parseFail,
      valueTotal: parts.length, valueCorrect: parts.filter((p) => p.ok).length,
      valueAccuracy: parts.length ? parts.filter((p) => p.ok).length / parts.length : null,
      overconfidence: meanConf !== null && n ? meanConf - correct / n : null,
      totalTurns: allTurns.length,
      meanDurationMs: rows.length ? rows.reduce((s, r) => s + (r.durationMs || 0), 0) / rows.length : null,
    };
  }
  return byArm;
}

async function main() {
  ensureProfileLinks();
  mkdirSync(rawDir, { recursive: true });
  const jobs = [];
  let order = [];
  // Deterministic schedule: for each rep, shuffle arms; run in that order.
  for (let rep = 1; rep <= reps; rep += 1) {
    const armOrder = shuffled(armIds, seededRandom(seed + rep * 104729));
    for (const arm of armOrder) order.push({ arm, rep });
  }
  order.forEach((job, i) => jobs.push({ ...job, orderIndex: i, orderTotal: order.length }));
  const results = [];
  let cursor = 0;
  async function worker() {
    while (true) {
      const i = cursor; cursor += 1;
      if (i >= jobs.length) return;
      const job = jobs[i];
      console.log(`START ${i + 1}/${jobs.length} ${mode} ${job.arm} r${job.rep}`);
      const s = await runOne(job);
      results.push(s);
      const turns = s.turns || [];
      const correct = turns.filter((t) => t.correct).length;
      console.log(`DONE  ${job.arm} r${job.rep}: status=${s.status} stagedExact=${s.staged?.exactMatch} turns=${turns.length} correct=${correct}/${turns.length} ${s.error ? 'error=' + s.error.slice(0, 160) : ''}`);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  results.sort((a, b) => a.runId.localeCompare(b.runId));
  const byArm = summarize(results);
  const out = { mode, generatedAt: new Date().toISOString(), provider, model, reasoningEffort: effort, maxTokens, reps, seed, tasks: selectedTasks.map((t) => t.id), arms: armIds, byArm, runs: results.map((r) => ({ runId: r.runId, arm: r.arm, rep: r.rep, status: r.status, stagedMatch: r.staged?.exactMatch, stagedMarker: r.staged?.marker ?? null, error: r.error, turns: (r.turns || []).map((t) => ({ task: t.task, correct: t.correct, answer: t.answer, expected: t.expected, confidence: t.confidence, parsed: t.parsed, parts: t.parts, reply: t.reply })) })) };
  const outBase = join(resultsDir, `${mode}-summary`);
  writeFileSync(`${outBase}.json`, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
  const lines = [`# self-prefill ${mode} (${new Date().toISOString()})`, '', `provider=${provider} model=${model} effort=${effort} maxTokens=${maxTokens} reps=${reps} seed=${seed}`, '', '| arm | runs | items | all-correct | itemAcc | valueAcc | meanConf | Brier | parseFail | overconfidence |', '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|'];
  for (const a of armIds) { const s = byArm[a]; lines.push(`| ${a} | ${s.runs}/${s.runsCompleted} | ${s.n} | ${s.correct} | ${pct(s.accuracy)} | ${s.valueAccuracy === null ? '—' : pct(s.valueAccuracy)} | ${s.meanConfidence === null ? '—' : s.meanConfidence.toFixed(3)} | ${s.brier === null ? '—' : s.brier.toFixed(3)} | ${s.parseFailures} | ${s.overconfidence === null ? '—' : s.overconfidence.toFixed(3)} |`); }
  writeFileSync(`${outBase}.md`, `${lines.join('\n')}\n`, 'utf8');
  console.log(lines.join('\n'));
}

main().catch((error) => { console.error('FATAL', error?.stack || error); process.exitCode = 1; });
