/**
 * Paired same-task A/B pilot runner for the Direction Layer plugin.
 *
 * Arms:
 *   A  = baseline standard preset, no Direction Layer plugin mounted
 *   B1 = direction preset, Direction Layer active, no external planner
 *   B2 = direction preset, Direction Layer + external OpenAI-compatible planner
 *
 * Each run gets an isolated workspace copy and isolated observer/audit/usage
 * data directories. Tasks are graded by hidden scripts outside the workspace.
 */
import {
  appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UsageTracker } from '../../lib/usage.js';
import { AuditStore } from '../../lib/store.js';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(scriptDir, '..', '..');
const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
const profileDir = join(dshHome, 'profiles', 'sdk-preset');
const dshNode = process.env.DSH_NODE_EXECUTABLE || 'D:\\deepseek\\DeepSeek Harness.exe';
// Resolved lazily: `--selftest-turns` must work without a local DSH install.
// Real runs validate this in assertDshRuntime() before spawning anything.
const dshInstall = process.env.DSH_INSTALL_DIR || null;
const dshBin = dshInstall ? join(dshInstall, 'lib', 'bin.js') : null;
const dshNodeExists = existsSync(dshNode);
const bundledNodeDir = join(dirname(dshNode), 'resources', 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin');
const nodeDir = existsSync(join(dirname(process.execPath), 'node.exe')) ? dirname(process.execPath) : bundledNodeDir;

function assertDshRuntime() {
  if (!dshInstall) throw new Error('DSH_INSTALL_DIR is not set');
  if (!dshNodeExists) throw new Error(`DSH node executable not found: ${dshNode}`);
  if (!dshBin) throw new Error('DSH_INSTALL_DIR does not resolve to lib/bin.js');
  if (existsSync(dshBin)) return;
  // The desktop install exposes the DSH package inside app.asar. Plain Node's
  // fs cannot see that virtual path, but Electron's Node (the same binary used
  // to run the harness) can. Probe with the real executable before spawning a
  // session; a missing/broken install still fails closed here.
  const probe = spawnSync(dshNode, [dshBin, '--version'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 30000,
  });
  if (probe.status !== 0) {
    throw new Error(`DSH harness binary not runnable at ${dshBin} (probe exit ${probe.status}: ${String(probe.stderr || probe.error || '').slice(0, 200)})`);
  }
}

const tasksDir = join(scriptDir, 'tasks');
const TASKS = {};
if (existsSync(tasksDir)) {
  for (const name of readdirSync(tasksDir).filter((file) => file.endsWith('.txt')).sort()) {
    const id = name.slice(0, -'.txt'.length);
    TASKS[id] = { prompt: readFileSync(join(tasksDir, name), 'utf8').trim() };
    // Multi-turn tasks: sibling `<id>.turns.json` = { requiredRealUserTurns?, turns: [{ user | text }] }.
    // Single-turn behavior is untouched when the sibling file is absent.
    const turnsFile = join(tasksDir, `${id}.turns.json`);
    if (existsSync(turnsFile)) {
      const def = JSON.parse(readFileSync(turnsFile, 'utf8'));
      if (!Array.isArray(def.turns) || def.turns.length === 0) throw new Error(`${id}.turns.json: turns must be a non-empty array`);
      TASKS[id].turns = def.turns.map((t, i) => ({ text: String(t.user ?? t.text ?? '').trim() }))
        .map((t, i) => { if (!t.text) throw new Error(`${id}.turns.json: turn ${i + 1} has empty text`); return t; });
      if (def.requiredRealUserTurns !== undefined && Number(def.requiredRealUserTurns) !== TASKS[id].turns.length) {
        throw new Error(`${id}.turns.json: requiredRealUserTurns=${def.requiredRealUserTurns} != turns.length=${TASKS[id].turns.length}`);
      }
    }
  }
}

const ARMS = {
  A: { label: 'baseline-standard', direction: false, external: false },
  B1: { label: 'direction-main-model-only', direction: true, external: false },
  B2: { label: 'direction-external-planner', direction: true, external: true },
  // Three-arm orthogonality wiring (EXECUTION-PLAN §12.6 / P1-6).
  // All four mount the direction layer; only the two context gadgets differ.
  // Arm scoping is applied AFTER CLI overrides so the arm combination is
  // deterministic regardless of leftover flags.
  P: { label: 'prune-only', direction: true, external: false, scoping: { contextPruneEnabled: true, contextForgetEnabled: false } },
  F: { label: 'forget-only', direction: true, external: false, scoping: { contextPruneEnabled: false, contextForgetEnabled: true } },
  PF: { label: 'prune+forget', direction: true, external: false, scoping: { contextPruneEnabled: true, contextForgetEnabled: true } },
  B: { label: 'baseline-both-off', direction: true, external: false, scoping: { contextPruneEnabled: false, contextForgetEnabled: false } },
};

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
const mode = args.mode || 'pilot';
const taskIds = String(args.tasks || Object.keys(TASKS).join(',')).split(',').map((x) => x.trim()).filter(Boolean);
const armIds = String(args.arms || Object.keys(ARMS).join(',')).split(',').map((x) => x.trim()).filter(Boolean);
const provider = args.provider || 'deepseek-official';
const model = args.model || 'deepseek-flash';
const effort = args.effort || 'high';
const maxTokens = Number(args['max-tokens'] || 24000);
const timeoutMs = Number(args['timeout-ms'] || 600000);
const externalBaseUrl = String(args['external-base-url'] || 'https://api.deepseek.com/v1');
const externalModel = String(args['external-model'] || 'deepseek-chat');
const reps = Math.max(1, Number(args.reps || 1));
const seed = Number(args.seed || 20261229);
const defaultPreset = String(args['default-preset'] || 'direction');
const resultsDir = join(scriptDir, 'results');
const rawDir = join(resultsDir, 'raw');

for (const task of taskIds) if (!TASKS[task]) throw new Error(`unknown task: ${task}`);
for (const arm of armIds) if (!ARMS[arm]) throw new Error(`unknown arm: ${arm}`);

function yamlPath(p) {
  return p.replace(/\\/gu, '/').replace(/'/gu, "''");
}

function ensureJunction(target, linkPath) {
  if (existsSync(linkPath)) return;
  mkdirSync(dirname(linkPath), { recursive: true });
  symlinkSync(target, linkPath, 'junction');
}

function ensureProfileLinks() {
  if (!existsSync(profileDir)) {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    const res = spawnSync(dshNode, [dshBin, '--profile', 'sdk-preset', '--dump-default-config'], {
      env, encoding: 'utf8', timeout: 60000,
    });
    if (res.status !== 0) throw new Error(`failed to initialize sdk-preset profile: ${res.stderr || res.error}`);
  }
  ensureJunction(pluginRoot, join(profileDir, 'node_modules', '@local', 'dsh-direction-layer'));
  ensureJunction(join(scriptDir, 'observer-plugin'), join(profileDir, 'node_modules', '@local', 'dsh-ab-observer'));
}

function buildPatch(runDir, arm, externalCredentialPresent) {
  const observerRow = [
    '    - id: ab-observer',
    "      name: '@local/dsh-ab-observer'",
    '      config:',
    `        dataDir: '${yamlPath(join(runDir, 'observer'))}'`,
    '',
  ].join('\n');
  if (arm === 'A') return `- insert:\n${observerRow}`;

  let text = readFileSync(join(pluginRoot, 'cordis.patch.yml'), 'utf8');
  if (!text.includes('- insert:\n')) throw new Error('unexpected cordis.patch.yml layout');
  text = text.replace('- insert:\n', `- insert:\n${observerRow}`);
  // Test-only tuning of the unified engine's pressure trigger for short pilot
  // runs (the shipped production defaults are 0.7 / 32768). Replace whatever
  // value the bundled patch currently carries, so changing the shipped default
  // cannot silently turn this override into a no-op.
  if (args['engine-threshold-ratio'] !== undefined) {
    const ratio = Number(args['engine-threshold-ratio']);
    if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) throw new Error('engine-threshold-ratio must be in (0,1]');
    text = text.replace(/thresholdRatio:\s*[0-9.]+/gu, `thresholdRatio: ${ratio}`);
  }
  if (args['engine-headroom-tokens'] !== undefined) {
    const headroom = Number(args['engine-headroom-tokens']);
    if (!Number.isFinite(headroom) || headroom < 0) throw new Error('engine-headroom-tokens must be >= 0');
    text = text.replace(/headroomTokens: 32768/gu, `headroomTokens: ${Math.trunc(headroom)}`);
  }
  const dataLine = `        dataDir: '${yamlPath(join(runDir, 'direction'))}'\n`;
  const configMarker = "    - id: dsh-direction-layer\n      name: '@local/dsh-direction-layer'\n      config:\n";
  if (!text.includes(configMarker)) throw new Error('direction config marker not found');
  // The bundled cordis.patch.yml lists every default, including dataDir: ''.
  // Replace that placeholder instead of inserting a second dataDir (duplicate
  // YAML keys make the overlay unparsable).
  if (text.includes("        dataDir: ''\n")) {
    text = text.replace("        dataDir: ''\n", dataLine);
  } else {
    text = text.replace(configMarker, configMarker + dataLine);
  }
  // Config overrides must UPSERT in place: the bundled patch already lists the
  // full default set, so appending a second `key:` line is a YAML duplicate-key
  // parse error (caught on a real run 2026-12-31). Known keys are replaced at
  // their listed position; unknown keys are appended after the dataDir anchor.
  const upsert = (key, value) => {
    const line = `        ${key}: ${value}\n`;
    const re = new RegExp(`^        ${key}: [^\\n]*\\n`, 'mu');
    if (re.test(text)) {
      text = text.replace(re, line);
      return;
    }
    const anchor = text.match(/^        dataDir: .*\n/mu);
    if (!anchor) throw new Error(`cannot place config key ${key}: no dataDir anchor`);
    text = text.replace(anchor[0], anchor[0] + line);
  };
  if (args['context-owner']) upsert('contextOwner', `'${String(args['context-owner']).replace(/'/gu, '')}'`);
  if (args['context-forget-threshold-chars']) upsert('contextForgetThresholdChars', String(Number(args['context-forget-threshold-chars'])));
  if (args['context-retain-tail-nodes']) upsert('contextRetainTailNodes', String(Number(args['context-retain-tail-nodes'])));
  // P0-2 Prune real-trigger validation overrides (EXECUTION-PLAN §12.6).
  // Boolean flags accept on/off|true/false; numeric flags accept plain integers.
  const flagOn = (v) => v !== 'off' && v !== 'false' && v !== '0';
  if (args['context-forget-enabled'] !== undefined) upsert('contextForgetEnabled', String(flagOn(String(args['context-forget-enabled']))));
  if (args['context-prune-enabled'] !== undefined) upsert('contextPruneEnabled', String(flagOn(String(args['context-prune-enabled']))));
  if (args['context-prune-trigger-chars']) upsert('contextPruneTriggerChars', String(Number(args['context-prune-trigger-chars'])));
  if (args['context-prune-max-chars-per-result']) upsert('contextPruneMaxCharsPerResult', String(Number(args['context-prune-max-chars-per-result'])));
  if (args['context-prune-keep-last-n']) upsert('contextPruneKeepLastN', String(Number(args['context-prune-keep-last-n'])));
  if (args['context-prune-amortization-factor']) upsert('contextPruneAmortizationFactor', String(Number(args['context-prune-amortization-factor'])));
  // Arm scoping (P / F / PF / B): deterministically pin the context gadget
  // combination for the arm, overriding any leftover CLI flags for those keys.
  const armScoping = ARMS[arm]?.scoping ?? null;
  if (armScoping) {
    if (typeof armScoping.contextPruneEnabled === 'boolean') upsert('contextPruneEnabled', String(armScoping.contextPruneEnabled));
    if (typeof armScoping.contextForgetEnabled === 'boolean') upsert('contextForgetEnabled', String(armScoping.contextForgetEnabled));
  }
  if (!text.includes('        keyMode: window\n')) throw new Error('direction keyMode marker not found');
  text = text.replace('        keyMode: window\n', '        keyMode: environment\n');
  // The bundled patch lists apiKeyEnv among its complete defaults; only add
  // the marker when an older/custom patch does not already contain it.
  if (!/^        apiKeyEnv:/mu.test(text)) {
    text = text.replace('        keyMode: environment\n', '        keyMode: environment\n        apiKeyEnv: DIRECTION_API_KEY\n');
  }
  if (arm === 'B2') {
    if (!externalCredentialPresent) {
      // Blocked runs are not launched; this branch is only for dry inspection.
    }
    text = text.replace("        providerBaseUrl: ''\n", `        providerBaseUrl: '${yamlPath(externalBaseUrl)}'\n`);
    text = text.replace("        providerModel: ''\n", `        providerModel: '${yamlPath(externalModel)}'\n`);
  }
  text += [
    '',
    '- id: agent-preset-registry',
    "  name: '@deepseek-ai/dsh-agent-preset-registry'",
    '  config:',
    `    default: ${defaultPreset}`,
    '',
  ].join('\n');
  // Optional Alibaba Bailian (DashScope) route via the generic pi-ai adapter.
  // Only mounted when the caller selects --provider=bailian, so existing
  // deepseek-account / deepseek-official runs keep their exact profile.
  if (provider === 'bailian') {
    text += [
      '',
      '- insert:',
      '    - id: llm-pi-ai-bailian',
      "      name: '@deepseek-ai/dsh-llm-pi-ai/provider'",
      '      config:',
      '        provider: bailian',
      '        displayName: Bailian (DashScope)',
      '        apiKeyEnv: DEEPSEEK_API_KEY',
      '        api: openai-completions',
      '        baseURL: https://dashscope.aliyuncs.com/compatible-mode/v1',
      '        compat:',
      '          thinkingFormat: deepseek',
      '        models:',
      '          - id: deepseek-v4.1-flash',
      '            name: DeepSeek-V4.1-Flash',
      '            contextWindow: 1000000',
      '            reasoningEfforts:',
      "              'off': null",
      '              high: high',
      '',
    ].join('\n');
  }
  return text;
}

function seededRandom(seedValue) {
  let state = (seedValue >>> 0) || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) % 1000000) / 1000000;
  };
}

function shuffled(list, rng) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function nextAttempt(task, arm) {
  mkdirSync(rawDir, { recursive: true });
  const prefix = `${mode}-${task}-${arm}-`;
  let max = 0;
  for (const name of readdirSync(rawDir)) {
    if (!name.startsWith(prefix)) continue;
    const n = Number(name.slice(prefix.length));
    if (Number.isSafeInteger(n) && n > max) max = n;
  }
  return max + 1;
}

function rpcClient(child, sessionId, eventsPath) {
  let nextId = 1;
  const pending = new Map();
  const events = createWriteStream(eventsPath, { flags: 'a' });
  const counts = { methods: {}, eventTypes: {} };
  let stdoutBuffer = '';
  let stdoutErrors = 0;
  let approvals = 0;
  let lastAssistantText = '';
  let lastTurnEndKind = null;
  let completion = null;
  let resolveCompletion;
  const completionPromise = new Promise((resolvePromise) => { resolveCompletion = resolvePromise; });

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
        if (text) lastAssistantText = text;
      }
      if (type === 'turn/end') {
        const reason = event.data?.reason;
        lastTurnEndKind = typeof reason === 'string' ? reason : reason?.kind ?? reason?.type ?? null;
      }
      events.write(`${JSON.stringify(params)}\n`);
    }
    if (method === 'session.query.completed' && params?.sessionId === sessionId) {
      completion = params;
      resolveCompletion(params);
    }
  }

  function handleServerRequest(msg) {
    if (msg.method === 'approval/request') {
      approvals += 1;
      send({ jsonrpc: '2.0', id: msg.id, result: { outcome: 'allowed-once' } });
      return;
    }
    if (msg.method === 'user-question/ask') {
      send({ jsonrpc: '2.0', id: msg.id, result: { cancelled: true } });
      return;
    }
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `unsupported server request: ${msg.method}` } });
  }

  function handleLine(line) {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { stdoutErrors += 1; return; }
    if (msg.method && msg.id !== undefined) return handleServerRequest(msg);
    if (msg.method) return handleNotification(msg.method, msg.params);
    if (msg.id === undefined) return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.error) {
      const err = new Error(`${entry.method}: ${msg.error.message || JSON.stringify(msg.error)}`);
      err.code = msg.error.code;
      err.data = msg.error.data;
      entry.reject(err);
    } else entry.resolve(msg.result);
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

  function send(obj) {
    if (child.stdin.destroyed || child.stdin.writableEnded) return;
    child.stdin.write(`${JSON.stringify(obj)}\n`);
  }

  function rpc(method, params, timeout = timeoutMs) {
    return new Promise((resolvePromise, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out after ${timeout}ms`));
      }, timeout);
      pending.set(id, { resolve: resolvePromise, reject, timer, method });
      const msg = { jsonrpc: '2.0', id, method };
      if (params !== undefined) msg.params = params;
      send(msg);
    });
  }

  return {
    rpc,
    completionPromise,
    getCompletion: () => completion,
    getLastAssistantText: () => lastAssistantText,
    getLastTurnEndKind: () => lastTurnEndKind,
    getCounts: () => counts,
    getApprovals: () => approvals,
    getStdoutErrors: () => stdoutErrors,
    close: () => new Promise((resolvePromise) => { events.end(resolvePromise); }),
    pending,
  };
}

function sleep(ms) { return new Promise((resolvePromise) => setTimeout(resolvePromise, ms)); }

function killChild(child) {
  if (!child || child.exitCode !== null) return;
  try { child.kill(); } catch { /* ignore */ }
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000 });
  }
}

function summarizeTracker(dataDir, sessionId) {
  try {
    const s = new UsageTracker(dataDir).summary(sessionId);
    return {
      stepCount: s.stepCount,
      attemptCount: s.attemptCount,
      modelRetries: s.modelRetries,
      missingUsage: s.missingUsage,
      totalUsage: s.totalUsage,
      thinking: s.thinking,
      toolCalls: s.toolCalls,
      toolFailures: s.toolFailures,
      repeatedToolCalls: s.repeatedToolCalls,
      providers: s.providers,
      topToolResults: s.topToolResults.slice(0, 3),
    };
  } catch (error) {
    return { error: String(error?.message || error) };
  }
}

function summarizeAudit(dataDir, sessionId) {
  try {
    const state = new AuditStore(dataDir).load(sessionId);
    if (!state) return null;
    const recordsPath = join(dataDir, 'sessions', `${sessionId}.jsonl`);
    const types = {};
    if (existsSync(recordsPath)) {
      for (const line of readFileSync(recordsPath, 'utf8').split(/\r?\n/u)) {
        if (!line.trim()) continue;
        try {
          const record = JSON.parse(line);
          types[record.type || 'unknown'] = (types[record.type || 'unknown'] || 0) + 1;
        } catch { /* ignore torn line */ }
      }
    }
    return {
      mode: state.mode,
      auto: state.auto === true,
      active: state.active === true,
      completed: state.completed === true,
      cardInitialized: state.card?.initialized === true,
      cardSource: state.card?.source || null,
      providerStatus: state.providerStatus || null,
      degraded: state.degraded === true,
      updateCount: state.updateCount ?? 0,
      modelUpdates: state.modelUpdates ?? 0,
      userUpdates: state.userUpdates ?? 0,
      autoRefreshCount: state.autoRefreshCount ?? 0,
      completionBypass: state.completionBypass ?? null,
      completionEvidence: Array.isArray(state.completion?.verification_evidence) ? state.completion.verification_evidence.length : 0,
      recordTypes: types,
    };
  } catch (error) {
    return { error: String(error?.message || error) };
  }
}

function runGrade(task, repo) {
  const gradeScript = join(scriptDir, 'hidden', task, 'grade.mjs');
  const res = spawnSync(process.execPath, [gradeScript, repo], {
    cwd: join(scriptDir, 'hidden', task), encoding: 'utf8', timeout: 30000,
  });
  const lines = String(res.stdout || '').trim().split(/\r?\n/u).filter(Boolean);
  try {
    const parsed = JSON.parse(lines[lines.length - 1]);
    return { ...parsed, exitCode: res.status, stderr: String(res.stderr || '').slice(0, 500) };
  } catch {
    return {
      task, ok: false, passed: 0, total: 0, details: [],
      error: `grader output unparsable: ${String(res.stdout || '').slice(0, 300)} | ${String(res.stderr || '').slice(0, 300)}`,
      exitCode: res.status,
    };
  }
}

/**
 * Drive one or more real user turns through an initialized session.
 * Each turn = session/query → session/wait (root agent + descendants idle).
 * A single-entry turnTexts array produces exactly the original one-shot call
 * sequence (1 query, 1 wait), preserving reproducibility of historical runs.
 */
async function driveTurns(client, sessionId, turnTexts, { remaining, onTurn } = {}) {
  if (!Array.isArray(turnTexts) || turnTexts.length === 0) throw new Error('driveTurns: turnTexts must be a non-empty array');
  const turnLog = [];
  for (let i = 0; i < turnTexts.length; i += 1) {
    const sentAt = new Date().toISOString();
    const queryResult = await client.rpc('session/query', {
      sessionId,
      timeZone: 'UTC',
      contentBlocks: [{ type: 'text', text: turnTexts[i] }],
    }, Math.min(60000, remaining()));
    if (queryResult?.kind !== 'prompt') {
      throw new Error(`unexpected session/query result (turn ${i + 1}/${turnTexts.length}): ${JSON.stringify(queryResult).slice(0, 200)}`);
    }
    // Wait for the root agent (and any managed descendants) to become idle.
    await client.rpc('session/wait', { sessionId }, remaining());
    const entry = {
      turnIndex: i + 1,
      turnChars: turnTexts[i].length,
      sentAt,
      idleAt: new Date().toISOString(),
      finishReason: client.getLastTurnEndKind?.() ?? null,
    };
    turnLog.push(entry);
    if (onTurn) onTurn(entry, i);
  }
  return turnLog;
}

async function runOne({ task, arm, attempt, rep, orderIndex, orderTotal }) {
  const armCfg = ARMS[arm];
  const runId = `${mode}-${task}-${arm}-${String(attempt).padStart(2, '0')}`;
  const runDir = join(rawDir, runId);
  mkdirSync(runDir, { recursive: true });
  const repo = join(runDir, 'workspace', 'repo');
  cpSync(join(scriptDir, 'fixtures', task), repo, { recursive: true });
  const patchPath = join(runDir, 'patch.yml');
  writeFileSync(patchPath, buildPatch(runDir, arm, true), 'utf8');
  const sessionId = `session-ab-${task}-${arm.toLowerCase()}-${attempt}-${Date.now().toString(36)}`;
  const eventsPath = join(runDir, 'events.jsonl');
  const stderrPath = join(runDir, 'stderr.log');
  const finalPath = join(runDir, 'final.txt');
  const meta = {
    runId, mode, task, arm, armLabel: armCfg.label, attempt, rep,
    orderIndex, orderTotal,
    provider, model, reasoningEffort: effort, maxTokens, timeoutMs,
    sessionId, patchPath, repo, repoBefore: null,
    startedAt: new Date().toISOString(),
    prompt: TASKS[task].prompt,
    multiTurn: Boolean(TASKS[task].turns),
    turnCount: TASKS[task].turns ? TASKS[task].turns.length : 1,
    requiredRealUserTurns: TASKS[task].turns ? TASKS[task].turns.length : 1,
  };
  const started = Date.now();
  const summary = {
    ...meta,
    status: 'error',
    endedAt: null,
    durationMs: null,
    grade: null,
    observer: null,
    directionUsage: null,
    direction: null,
    eventCounts: null,
    stdoutErrors: 0,
    approvals: 0,
    finishReason: null,
    error: null,
  };
  const stderrStream = createWriteStream(stderrPath, { flags: 'a' });
  let child = null;
  let client = null;
  let approvalCount = 0;
  let exited = false;

  try {
    child = spawn(dshNode, [dshBin, '--profile', 'sdk-preset', '--patch', patchPath], {
      cwd: repo,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        PATH: `${nodeDir};${process.env.PATH || ''}`,
        DSH_AB_SESSION_ID: sessionId,
      },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stderr.on('data', (chunk) => stderrStream.write(chunk));
    const exitPromise = new Promise((resolvePromise) => {
      child.once('exit', (code, signal) => { exited = true; resolvePromise({ code, signal }); });
    });
    client = rpcClient(child, sessionId, eventsPath);

    const initResult = await client.rpc('initialize', {
      cwd: repo,
      provider,
      model,
      ...(effort ? { reasoningEffort: effort } : {}),
      maxTokens,
      approvalRequests: true,
      capabilities: { userQuestions: true },
    }, 90000);

    const remaining = () => Math.max(30000, timeoutMs - (Date.now() - started));
    const turnTexts = TASKS[task].turns ? TASKS[task].turns.map((t) => t.text) : [TASKS[task].prompt];
    const turnLog = await driveTurns(client, sessionId, turnTexts, { remaining });
    // Same completion capture as the original one-shot flow, now after the
    // final turn's wait.
    const completion = await Promise.race([client.completionPromise, sleep(5000).then(() => null)]);
    summary.finishReason = completion?.finishReason ?? client.getLastTurnEndKind() ?? null;
    const finalText = completion?.finalResponse ?? client.getLastAssistantText() ?? '';
    writeFileSync(finalPath, finalText, 'utf8');
    summary.initServer = initResult?.serverInfo ?? null;
    if (turnTexts.length > 1) {
      summary.turns = turnLog;
      writeFileSync(join(runDir, 'turns-log.json'), `${JSON.stringify(turnLog, null, 2)}\n`, 'utf8');
    }

    try {
      await client.rpc('shutdown', undefined, 10000);
    } catch { /* process may exit immediately */ }
    try { child.stdin.end(); } catch { /* ignore */ }
    await Promise.race([exitPromise, sleep(10000)]);
    if (!exited) { killChild(child); await Promise.race([exitPromise, sleep(5000)]); }
    summary.status = summary.finishReason === 'error' ? 'completed_with_error_finish' : 'completed';
  } catch (error) {
    summary.error = String(error?.message || error).slice(0, 1000);
    summary.status = /timed out/iu.test(summary.error) ? 'timeout' : 'error';
    try { if (client) await client.rpc('shutdown', undefined, 2000); } catch { /* ignore */ }
    try { child?.stdin.end(); } catch { /* ignore */ }
    await Promise.race([
      new Promise((resolvePromise) => { if (child && exited) resolvePromise(); else child?.once('exit', resolvePromise); }),
      sleep(5000),
    ]);
    if (!exited) killChild(child);
  } finally {
    summary.durationMs = Date.now() - started;
    summary.endedAt = new Date().toISOString();
    try { await client?.close(); } catch { /* ignore */ }
    stderrStream.end();
  }

  summary.approvals = client?.getApprovals() ?? approvalCount;
  summary.eventCounts = client?.getCounts() ?? null;
  summary.stdoutErrors = client?.getStdoutErrors() ?? 0;
  summary.grade = runGrade(task, repo);
  summary.observer = summarizeTracker(join(runDir, 'observer'), sessionId);
  summary.directionUsage = armCfg.direction ? summarizeTracker(join(runDir, 'direction'), sessionId) : null;
  summary.direction = armCfg.direction ? summarizeAudit(join(runDir, 'direction'), sessionId) : null;
  writeFileSync(join(runDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  // Keep the raw prompt/patch for reproducibility; never write credentials.
  writeFileSync(join(runDir, 'meta.json'), `${JSON.stringify({ ...meta, status: summary.status }, null, 2)}\n`, 'utf8');
  return summary;
}

function median(values) {
  const arr = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!arr.length) return null;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

function mean(values) {
  const arr = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
}

function round(value, digits = 2) {
  return typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
}

function collectRuns() {
  if (!existsSync(rawDir)) return [];
  const runs = [];
  for (const name of readdirSync(rawDir).sort()) {
    const file = join(rawDir, name, 'summary.json');
    if (!existsSync(file)) continue;
    try { runs.push(JSON.parse(readFileSync(file, 'utf8'))); } catch { /* ignore */ }
  }
  return runs;
}

function writeReports(blocked = []) {
  const runs = collectRuns().filter((r) => r.mode === mode);
  const arms = {};
  for (const arm of Object.keys(ARMS)) {
    const list = runs.filter((r) => r.arm === arm);
    if (!list.length) continue;
    const okRuns = list.filter((r) => r.grade?.ok === true).length;
    const tok = (pathFn) => list.map(pathFn);
    arms[arm] = {
      label: ARMS[arm].label,
      runs: list.length,
      success: okRuns,
      successRate: list.length ? okRuns / list.length : null,
      medianDurationMs: median(tok((r) => r.durationMs)),
      meanDurationMs: round(mean(tok((r) => r.durationMs))),
      medianInputTokens: median(tok((r) => r.observer?.totalUsage?.inputTokens)),
      medianOutputTokens: median(tok((r) => r.observer?.totalUsage?.outputTokens)),
      medianCacheReadTokens: median(tok((r) => r.observer?.totalUsage?.cacheReadTokens)),
      medianTotalTokens: median(tok((r) => r.observer?.totalUsage?.totalTokens)),
      meanTotalTokens: round(mean(tok((r) => r.observer?.totalUsage?.totalTokens))),
      medianSteps: median(tok((r) => r.observer?.stepCount)),
      medianAttempts: median(tok((r) => r.observer?.attemptCount)),
      medianTools: median(tok((r) => r.observer?.toolCalls)),
      medianExternalCalls: median(tok((r) => (r.directionUsage?.providers?.auto?.calls ?? 0) + (r.directionUsage?.providers?.manual?.calls ?? 0))),
      medianExternalTokens: median(tok((r) => (r.directionUsage?.providers?.auto?.usage?.totalTokens ?? 0) + (r.directionUsage?.providers?.manual?.usage?.totalTokens ?? 0))),
      completedDirection: list.filter((r) => r.direction?.completed === true).length,
      bypassedDirection: list.filter((r) => (r.direction?.recordTypes?.['direction/completion-bypassed'] || 0) > 0).length,
      directionUpdates: round(mean(tok((r) => r.direction?.updateCount ?? 0)), 2),
    };
  }
  const paired = [];
  for (const task of [...new Set(runs.map((r) => r.task))]) {
    for (const control of ['A']) {
      const baseRuns = runs.filter((r) => r.task === task && r.arm === control);
      for (const arm of ['B1', 'B2']) {
        const treatmentRuns = runs.filter((r) => r.task === task && r.arm === arm);
        if (!baseRuns.length || !treatmentRuns.length) continue;
        // Pair by attempt number where possible.
        const pairs = [];
        for (const t of treatmentRuns) {
          const b = baseRuns.find((x) => x.attempt === t.attempt) || baseRuns[0];
          if (!b) continue;
          pairs.push({
            task,
            control,
            treatment: arm,
            controlRun: b.runId,
            treatmentRun: t.runId,
            successControl: b.grade?.ok === true,
            successTreatment: t.grade?.ok === true,
            successDiff: Number(t.grade?.ok === true) - Number(b.grade?.ok === true),
            tokenControl: b.observer?.totalUsage?.totalTokens ?? null,
            tokenTreatment: t.observer?.totalUsage?.totalTokens ?? null,
            tokenRatio: (b.observer?.totalUsage?.totalTokens > 0 && t.observer?.totalUsage?.totalTokens != null)
              ? t.observer.totalUsage.totalTokens / b.observer.totalUsage.totalTokens : null,
            durationRatio: (b.durationMs > 0 && t.durationMs != null) ? t.durationMs / b.durationMs : null,
          });
        }
        paired.push(...pairs);
      }
    }
  }
  const report = {
    generatedAt: new Date().toISOString(),
    mode, provider, model, reasoningEffort: effort, maxTokens, timeoutMs,
    arms,
    paired,
    blocked,
    runs: runs.map((r) => ({
      runId: r.runId, task: r.task, arm: r.arm, attempt: r.attempt, rep: r.rep ?? null, status: r.status,
      grade: r.grade ? { ok: r.grade.ok, passed: r.grade.passed, total: r.grade.total } : null,
      durationMs: r.durationMs,
      observer: r.observer ? {
        steps: r.observer.stepCount, attempts: r.observer.attemptCount, retries: r.observer.modelRetries,
        tools: r.observer.toolCalls, toolFailures: r.observer.toolFailures, repeatedTools: r.observer.repeatedToolCalls,
        totalUsage: r.observer.totalUsage,
      } : null,
      external: r.directionUsage ? {
        autoCalls: r.directionUsage.providers?.auto?.calls ?? 0,
        manualCalls: r.directionUsage.providers?.manual?.calls ?? 0,
        ok: (r.directionUsage.providers?.auto?.ok ?? 0) + (r.directionUsage.providers?.manual?.ok ?? 0),
        tokens: (r.directionUsage.providers?.auto?.usage?.totalTokens ?? 0) + (r.directionUsage.providers?.manual?.usage?.totalTokens ?? 0),
      } : null,
      direction: r.direction ? {
        mode: r.direction.mode, auto: r.direction.auto, completed: r.direction.completed,
        cardInitialized: r.direction.cardInitialized, cardSource: r.direction.cardSource,
        providerStatus: r.direction.providerStatus, degraded: r.direction.degraded,
        updateCount: r.direction.updateCount, modelUpdates: r.direction.modelUpdates,
        userUpdates: r.direction.userUpdates, autoRefreshCount: r.direction.autoRefreshCount,
        completionEvidence: r.direction.completionEvidence, completionBypass: r.direction.completionBypass,
        recordTypes: r.direction.recordTypes,
      } : null,
      finishReason: r.finishReason,
      approvals: r.approvals,
      error: r.error,
    })),
  };
  mkdirSync(resultsDir, { recursive: true });
  const summaryJsonPath = join(resultsDir, mode === 'pilot' ? 'summary.json' : `${mode}-summary.json`);
  const summaryMdPath = join(resultsDir, mode === 'pilot' ? 'pilot-summary.md' : `${mode}-summary.md`);
  writeFileSync(summaryJsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  const lines = [];
  lines.push(`# Direction Layer paired A/B pilot (${mode})`);
  lines.push('');
  lines.push(`- Generated: ${report.generatedAt}`);
  lines.push(`- Route: ${provider}/${model}, reasoningEffort=${effort || '(default)'}, maxTokens=${maxTokens}, timeoutMs=${timeoutMs}`);
  lines.push(`- Arms: A=${ARMS.A.label}; B1=${ARMS.B1.label}; B2=${ARMS.B2.label}`);
  lines.push('');
  if (blocked.length) {
    lines.push(`**Blocked arms:** ${blocked.map((b) => `${b.task}/${b.arm}: ${b.reason}`).join('; ')}`);
    lines.push('');
  }
  lines.push('## Run-level results');
  lines.push('');
  lines.push('| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |');
  lines.push('|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|');
  for (const r of report.runs) {
    const u = r.observer?.totalUsage || {};
    const ext = r.external;
    lines.push(`| ${r.runId} | ${r.task} | ${r.arm} | ${r.status} | ${r.grade ? `${r.grade.passed}/${r.grade.total}${r.grade.ok ? ' ✓' : ''}` : '—'} | ${r.observer?.steps ?? '—'} | ${r.observer?.attempts ?? '—'} | ${r.observer?.tools ?? '—'} | ${u.inputTokens ?? '—'} | ${u.outputTokens ?? '—'} | ${u.cacheReadTokens ?? '—'} | ${u.totalTokens ?? '—'} | ${ext ? `${ext.autoCalls + ext.manualCalls}/${ext.tokens}` : '—'} | ${r.durationMs != null ? (r.durationMs / 1000).toFixed(1) : '—'} | ${r.direction ? (r.direction.completed ? 'yes' : 'no') : '—'} | ${r.direction ? ((r.direction.recordTypes?.['direction/completion-bypassed'] || 0) > 0 ? 'yes' : 'no') : '—'} |`);
  }
  lines.push('');
  lines.push('## Arm aggregates (descriptive only; pilot n=2 per arm)');
  lines.push('');
  lines.push('| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|');
  for (const [arm, a] of Object.entries(arms)) {
    lines.push(`| ${arm} (${a.label}) | ${a.runs} | ${a.success}/${a.runs} | ${a.medianDurationMs != null ? (a.medianDurationMs / 1000).toFixed(1) : '—'} | ${a.medianInputTokens ?? '—'} | ${a.medianOutputTokens ?? '—'} | ${a.medianCacheReadTokens ?? '—'} | ${a.medianTotalTokens ?? '—'} | ${a.medianSteps ?? '—'} | ${a.medianTools ?? '—'} | ${a.medianExternalCalls ?? '—'}/${a.medianExternalTokens ?? '—'} | ${a.completedDirection}/${a.runs} | ${a.bypassedDirection}/${a.runs} |`);
  }
  lines.push('');
  if (paired.length) {
    lines.push('## Paired differences (same task)');
    lines.push('');
    lines.push('| Task | Pair | Success control→treatment | Δsuccess | Token ratio T/C | Duration ratio T/C |');
    lines.push('|---|---|---|---:|---:|---:|');
    for (const p of paired) {
      lines.push(`| ${p.task} | ${p.control} → ${p.treatment} | ${Number(p.successControl)}→${Number(p.successTreatment)} | ${p.successDiff >= 0 ? '+' : ''}${p.successDiff} | ${p.tokenRatio != null ? p.tokenRatio.toFixed(3) : '—'} | ${p.durationRatio != null ? p.durationRatio.toFixed(3) : '—'} |`);
    }
    lines.push('');
  }
  lines.push('## Caveats');
  lines.push('');
  lines.push('- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.');
  lines.push('- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.');
  lines.push('- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.');
  lines.push('- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.');
  lines.push('');
  lines.push(`Machine-readable detail: ${summaryJsonPath}`);
  lines.push('');
  mkdirSync(resultsDir, { recursive: true });
  writeFileSync(summaryMdPath, lines.join('\n'), 'utf8');
  return report;
}

// --- Multi-turn harness selftest (no DSH spawn, no LLM cost) ---
// Deterministic validation of driveTurns sequencing, turn logging, single-turn
// parity, and the per-turn error path. Run: node run.mjs --selftest-turns
function fakeTurnClient({ kinds = [], endKinds = [] }) {
  const calls = [];
  return {
    calls,
    rpc(method, params) {
      calls.push({ method, sessionId: params?.sessionId, text: params?.contentBlocks?.[0]?.text });
      if (method === 'session/query') {
        const idx = calls.filter((c) => c.method === 'session/query').length - 1;
        const kind = kinds[idx] ?? 'prompt';
        return Promise.resolve({ kind });
      }
      if (method === 'session/wait') return Promise.resolve({});
      return Promise.reject(new Error(`fakeTurnClient: unexpected method ${method}`));
    },
    getLastTurnEndKind() { return endKinds.length ? endKinds[calls.filter((c) => c.method === 'session/wait').length - 1] ?? null : 'end_turn'; },
  };
}

async function selftestTurns() {
  let ok = true;
  const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); if (!cond) ok = false; };
  const noTimeout = () => 60000;

  // T1: three turns — query/wait strictly interleaved, texts in order, log complete.
  {
    const c = fakeTurnClient({});
    const log = await driveTurns(c, 's1', ['alpha', 'beta', 'gamma'], { remaining: noTimeout });
    const seq = c.calls.map((x) => x.method).join(',');
    check('T1 interleaved sequence', seq === 'session/query,session/wait,session/query,session/wait,session/query,session/wait');
    check('T1 turn texts in order', JSON.stringify(c.calls.filter((x) => x.method === 'session/query').map((x) => x.text)) === JSON.stringify(['alpha', 'beta', 'gamma']));
    check('T1 log has 3 indexed entries with finishReason', log.length === 3 && log.every((e, i) => e.turnIndex === i + 1 && e.turnChars === ['alpha', 'beta', 'gamma'][i].length && e.finishReason === 'end_turn' && typeof e.sentAt === 'string' && typeof e.idleAt === 'string'));
  }

  // T2: single turn — byte-level parity with the historical one-shot sequence.
  {
    const c = fakeTurnClient({});
    const log = await driveTurns(c, 's2', ['only-prompt'], { remaining: noTimeout });
    check('T2 single-turn sequence unchanged', c.calls.length === 2 && c.calls[0].method === 'session/query' && c.calls[1].method === 'session/wait');
    check('T2 single-turn text matches prompt', c.calls[0].text === 'only-prompt' && log[0].turnIndex === 1);
  }

  // T3: error path — non-'prompt' result on turn 2 fails loudly with turn index.
  {
    const c = fakeTurnClient({ kinds: ['prompt', 'blocked', 'prompt'] });
    let threw = null;
    try { await driveTurns(c, 's3', ['a', 'b', 'c'], { remaining: noTimeout }); } catch (e) { threw = String(e.message); }
    check('T3 mid-run error mentions turn 2/3', Boolean(threw && /turn 2\/3/.test(threw)));
    check('T3 execution stopped at failing turn (no 3rd query)', c.calls.filter((x) => x.method === 'session/query').length === 2);
  }

  // T4: empty input rejected up front.
  {
    let threw = null;
    try { await driveTurns(fakeTurnClient({}), 's4', [], { remaining: noTimeout }); } catch (e) { threw = String(e.message); }
    check('T4 empty turn array rejected', Boolean(threw && /non-empty/.test(threw)));
  }
  return ok;
}

// --- Overlay patch selftest (no DSH spawn, no LLM cost) ---
// Regression lock for the 2026-12-31 bug: config overrides used to APPEND a
// second `key:` line, but cordis.patch.yml already lists every default, so
// YAML parsed as "Map keys must be unique". buildPatch must UPSERT in place.
// Run: node run.mjs --selftest-overlay
function selftestOverlay() {
  let ok = true;
  const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); if (!cond) ok = false; };
  const saved = { ...args };
  const configBlock = (patch) => {
    const start = patch.indexOf('    - id: dsh-direction-layer\n');
    if (start < 0) throw new Error('direction config block not found');
    const rest = patch.slice(start);
    const next = rest.slice(1).search(/^ {4}- id: |^# /mu);
    return next < 0 ? rest : rest.slice(0, next + 1);
  };
  const blockKeys = (block) => {
    const counts = new Map();
    for (const line of block.split('\n')) {
      const m = /^ {8}([A-Za-z][A-Za-z0-9_]*): /u.exec(line);
      if (m) counts.set(m[1], (counts.get(m[1]) || 0) + 1);
    }
    return counts;
  };
  try {
    // 1) Flags that override keys ALREADY listed in cordis.patch.yml.
    args['context-forget-threshold-chars'] = '120000';
    args['context-prune-enabled'] = 'on';
    args['context-forget-enabled'] = 'off';
    args['context-prune-trigger-chars'] = '55000';
    args['context-prune-amortization-factor'] = '3';
    args['engine-threshold-ratio'] = '0.091';
    const patch = buildPatch(join(resultsDir, 'selftest-overlay'), 'B1', false);
    const block = configBlock(patch);
    const keys = blockKeys(block);
    const dups = [...keys.entries()].filter(([, n]) => n > 1).map(([k, n]) => `${k}×${n}`);
    check('direction config has no duplicate keys', dups.length === 0);
    if (dups.length) console.log(`  dups: ${dups.join(', ')}`);
    check('threshold override replaces in place', /^ {8}contextForgetThresholdChars: 120000$/mu.test(block));
    check('threshold key appears exactly once', keys.get('contextForgetThresholdChars') === 1);
    check('prune enable override applied', /^ {8}contextPruneEnabled: true$/mu.test(block));
    check('forget disable override applied', /^ {8}contextForgetEnabled: false$/mu.test(block));
    check('prune trigger override applied', /^ {8}contextPruneTriggerChars: 55000$/mu.test(block));
    check('amortization factor override applied', /^ {8}contextPruneAmortizationFactor: 3$/mu.test(block));
    check('engine-threshold-ratio override applied', (patch.match(/thresholdRatio: 0\.091(?=\n)/gu) || []).length === 2);
    check('untouched key keeps bundled default', /^ {8}contextRetainTailNodes: 4$/mu.test(block));
    check('dataDir points at the run dir', /^ {8}dataDir: '.*selftest-overlay\/direction'$/mu.test(block));
  } finally {
    for (const key of Object.keys(args)) delete args[key];
    Object.assign(args, saved);
  }
  return ok;
}

// --- Three-arm scoping selftest (no DSH spawn, no LLM cost) ---
// Verifies P / F / PF / B patch combinations: the arm pins
// contextPruneEnabled x contextForgetEnabled regardless of CLI flags.
function selftestArms() {
  let ok = true;
  const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); if (!cond) ok = false; };
  const saved = { ...args };
  const configBlock = (patch) => {
    const start = patch.indexOf('    - id: dsh-direction-layer\n');
    if (start < 0) throw new Error('direction config block not found');
    const rest = patch.slice(start);
    const next = rest.slice(1).search(/^ {4}- id: |^# /mu);
    return next < 0 ? rest : rest.slice(0, next + 1);
  };
  const expect = { P: [true, false], F: [false, true], PF: [true, true], B: [false, false] };
  try {
    // Deliberately set conflicting CLI flags: arm scoping must win.
    args['context-prune-enabled'] = 'off';
    args['context-forget-enabled'] = 'off';
    for (const [arm, [prune, forget]] of Object.entries(expect)) {
      const patch = buildPatch(join(resultsDir, 'selftest-arms', arm), arm, false);
      const block = configBlock(patch);
      const pruneLines = block.split('\n').filter((l) => /^ {8}contextPruneEnabled: /u.test(l));
      const forgetLines = block.split('\n').filter((l) => /^ {8}contextForgetEnabled: /u.test(l));
      check(`${arm}: contextPruneEnabled=${prune}`, pruneLines.length === 1 && pruneLines[0].trim() === `contextPruneEnabled: ${prune}`);
      check(`${arm}: contextForgetEnabled=${forget}`, forgetLines.length === 1 && forgetLines[0].trim() === `contextForgetEnabled: ${forget}`);
      check(`${arm}: direction layer mounted`, /- id: dsh-direction-layer/u.test(patch) && /@local\/dsh-direction-layer/u.test(patch));
      check(`${arm}: bundled thresholdRatio untouched (2 sites)`, (patch.match(/thresholdRatio: 0\.7(?=\n)/gu) || []).length === 2);
    }
  } finally {
    for (const key of Object.keys(args)) delete args[key];
    Object.assign(args, saved);
  }
  return ok;
}

async function main() {
  if (args['selftest-turns']) {
    const ok = await selftestTurns();
    if (!ok) process.exitCode = 1;
    return;
  }
  if (args['selftest-overlay']) {
    const ok = selftestOverlay();
    if (!ok) process.exitCode = 1;
    return;
  }
  if (args['selftest-arms']) {
    const ok = selftestArms();
    if (!ok) process.exitCode = 1;
    return;
  }
  if (args['report-only']) {
    const report = writeReports([]);
    console.log(`Report rewritten for mode=${mode}; runs recorded: ${report.runs.length}`);
    return;
  }
  assertDshRuntime();
  ensureProfileLinks();
  mkdirSync(rawDir, { recursive: true });
  const rng = seededRandom(seed);
  const plan = [];
  for (const task of taskIds) {
    for (let rep = 1; rep <= reps; rep += 1) {
      const order = shuffled(armIds, rng);
      order.forEach((arm, i) => plan.push({
        task, arm, rep, orderIndex: i + 1, orderTotal: order.length,
      }));
    }
  }
  console.log(`Plan (seed=${seed}, reps=${reps}): ${plan.map((p) => `${p.task}/r${p.rep}/${p.arm}`).join(' → ')}`);
  const blocked = [];
  if (args['plan-only']) {
    for (const p of plan) {
      const patch = buildPatch(join(resultsDir, 'dry-run', p.task, p.arm), p.arm, Boolean(process.env.DIRECTION_API_KEY));
      console.log(`--- ${p.task}/${p.arm} patch ---`);
      console.log(patch.split('\n').slice(0, 12).join('\n'));
      void patch;
    }
    return;
  }
  for (const p of plan) {
    if (args['skip-existing']) {
      const expected = `${mode}-${p.task}-${p.arm}-${String(p.rep).padStart(2, '0')}`;
      const donePath = join(rawDir, expected, 'summary.json');
      if (existsSync(donePath)) {
        try {
          if (JSON.parse(readFileSync(donePath, 'utf8')).status === 'completed') {
            console.log(`SKIP ${p.task}/${p.arm} rep=${p.rep}: ${expected} already completed`);
            continue;
          }
        } catch { /* incomplete summary: rerun */ }
      }
    }
    if (ARMS[p.arm].external && !process.env.DIRECTION_API_KEY) {
      const reason = 'missing DIRECTION_API_KEY environment variable';
      blocked.push({ task: p.task, arm: p.arm, reason });
      console.log(`SKIP ${p.task}/${p.arm}: ${reason}`);
      continue;
    }
    const attempt = nextAttempt(p.task, p.arm);
    console.log(`\n=== RUN ${p.task}/${p.arm} attempt=${attempt} (${p.orderIndex}/${p.orderTotal}) ===`);
    const summary = await runOne({ ...p, attempt });
    console.log(`status=${summary.status} grade=${summary.grade?.passed ?? '—'}/${summary.grade?.total ?? '—'} ok=${summary.grade?.ok} duration=${(summary.durationMs / 1000).toFixed(1)}s tokens=${summary.observer?.totalUsage?.totalTokens ?? '—'} direction=${summary.direction ? `${summary.direction.completed ? 'completed' : 'open'} updates=${summary.direction.updateCount}` : '—'}`);
    writeReports(blocked);
  }
  const report = writeReports(blocked);
  const summaryMdPath = join(resultsDir, mode === 'pilot' ? 'pilot-summary.md' : `${mode}-summary.md`);
  console.log(`\nSummary written: ${summaryMdPath}`);
  console.log(`Runs recorded: ${report.runs.length}; blocked: ${blocked.length}`);
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exitCode = 1;
});
