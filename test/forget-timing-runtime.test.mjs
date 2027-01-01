/**
 * Runtime wiring test for G1 timing signals (readCount / lastReferencedSeq).
 *
 * Drives the real plugin `performForget` path (manual /direction forget) with
 * a fake DSH compaction helper install (DSH_INSTALL_DIR pointing at temp ESM
 * stubs) and asserts:
 *   - context/forget audit detail carries readCount, lastReferencedSeq and
 *     timing (planSeq / readCount stats / referencedNodes / gap / perNode);
 *   - timing.planSeq equals the seq of the transaction's compaction/start
 *     event, so the window is strictly pre-plan like the offline replay;
 *   - the audit values equal computeForgetTiming() over the same session
 *     events (single shared definition in lib/forget-timing.js).
 *
 * Run: node test/forget-timing-runtime.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../index.js';
import { computeForgetTiming } from '../lib/forget-timing.js';

function tempDir(label) {
  return mkdtempSync(join(tmpdir(), `dsh-forget-timing-${label}-`));
}

function makeSessionSurface(specs) {
  const events = [];
  const nodes = [];
  const session = {
    get seq() { return events.length; },
    surface: { nodes, replaceGeneration: 0 },
    eventAt(i) { return events[i]; },
    deriveMessages() { return []; },
    append(type, data, opts = {}) {
      const ev = { seq: events.length, type, data, time: 1000 + events.length * 1000 };
      events.push(ev);
      if (opts.surfaceOp?.op === 'replace') {
        const i = nodes.indexOf(opts.surfaceOp.startSeq);
        const j = nodes.indexOf(opts.surfaceOp.endSeq);
        if (i < 0 || j < 0) throw new Error('mock replace range not on surface');
        nodes.splice(i, j - i + 1, ev.seq);
      } else if (['system/message', 'user/message', 'assistant/message', 'tool/result'].includes(type)) {
        nodes.push(ev.seq);
      }
      if (opts && Object.keys(opts).length) ev.opts = opts;
      return ev;
    },
  };
  for (const spec of specs) {
    let data = spec.data;
    if (!data) {
      if (spec.type === 'system/message') data = { content: [{ type: 'text', text: spec.text || 'system' }] };
      else if (spec.type === 'user/message') data = { role: 'user', id: `u-${events.length}`, content: [{ type: 'text', text: spec.text || '' }], source: { kind: spec.source || 'user' } };
      else if (spec.type === 'assistant/message') data = { role: 'assistant', id: `a-${events.length}`, message: { role: 'assistant', content: [{ type: 'text', text: spec.text || '' }] } };
      else if (spec.type === 'tool/result') data = { turn: 1, step: 1, message: { role: 'tool', toolCallId: spec.callId || 'call', content: [{ type: 'text', text: spec.text || '' }] } };
      else data = {};
    }
    session.append(spec.type, data);
  }
  return session;
}

function makeHarness(config, agent) {
  const commands = new Map();
  const listeners = new Map();
  const ctx = {
    webServer: { register() { return () => {}; } },
    effect(fn) { return fn(); },
    inject(names, cb) { if (Array.isArray(names) && names.includes('webServer')) cb(ctx); return () => {}; },
    commands: { register(def) { commands.set(def.name, def); return () => commands.delete(def.name); } },
    tools: { register() { return () => {}; } },
    systemPrompt: { getSectionOrder() { return 500; }, section() { return () => {}; } },
    agents: { list() { return [agent]; }, get(id) { return id === agent.id ? agent : undefined; } },
    get(name) {
      if (name === 'agentPresets') {
        return {
          composedPreset(agentCtx) { return agentCtx?.presetId; },
          presetForSession(session) { return session?.header?.agentPreset ?? null; },
        };
      }
      return undefined;
    },
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(handler);
      return () => {};
    },
  };
  apply(ctx, config);
  return {
    async command(raw) {
      return commands.get('direction').handler({
        agent, rawInput: raw, attachments: [], signal: new AbortController().signal, commandId: 'cmd-test',
      });
    },
  };
}

function writeFakeDshHelpers(base) {
  // resolveDshInstallDir validates <base>/dsh-compaction/lib/index.js.
  const installDir = join(base, 'dsh');
  mkdirSync(join(base, 'dsh-compaction-basic', 'lib'), { recursive: true });
  mkdirSync(join(base, 'dsh-compaction', 'lib'), { recursive: true });
  mkdirSync(join(base, 'dsh-llm', 'lib'), { recursive: true });
  writeFileSync(join(base, 'dsh-compaction-basic', 'lib', 'index.js'), 'export {};\n', 'utf8');
  writeFileSync(join(base, 'dsh-compaction', 'lib', 'index.js'), [
    'export function compactCheckpointSource(compactionId) { return { kind: "compact-checkpoint", compactionId }; }',
    'export function toolPairingBalancedBefore() { return true; }',
    'export function toolPairingBalancedAfter() { return true; }',
    '',
  ].join('\n'), 'utf8');
  writeFileSync(join(base, 'dsh-llm', 'lib', 'index.js'), [
    'export function createUserMessage({ content, source }) { return { id: `chk-${Math.random()}`, role: "user", content, source }; }',
    '',
  ].join('\n'), 'utf8');
  return installDir;
}

function readSessionAudit(sessionId, dir) {
  const p = join(dir, 'sessions', `${sessionId.replace(/[^A-Za-z0-9._-]/gu, '_')}.jsonl`);
  assert.ok(existsSync(p), `audit exists: ${p}`);
  return readFileSync(p, 'utf8').trim().split(/\r?\n/u).map((l) => JSON.parse(l));
}

test('performForget writes readCount / lastReferencedSeq / timing from the pre-plan event log', async () => {
  const base = tempDir('rt');
  const auditDir = join(base, 'audit');
  const prevEnv = process.env.DSH_INSTALL_DIR;
  try {
    const installDir = writeFakeDshHelpers(base);
    process.env.DSH_INSTALL_DIR = installDir;

    const specs = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'system/message', text: 'system head' },            // 1 -> node
      { type: 'user/message', text: 'old task', source: 'user' },  // 2 -> node
      { type: 'assistant/message', text: 'a1' },                   // 3 -> node
      { type: 'tool/call', data: { callId: 'c1', name: 'read', arguments: { file_path: 'src/App.js' } } }, // 4
      { type: 'tool/result', callId: 'c1', text: 'file body' },    // 5 -> node (key src/app.js)
      { type: 'assistant/message', text: 'reading app.js' },       // 6 -> node (references seq 5)
      { type: 'tool/call', data: { callId: 'c2', name: 'shell', arguments: { command: 'node --test' } } }, // 7
      { type: 'tool/result', callId: 'c2', text: 'tests ok' },     // 8 -> node (key node --test)
      { type: 'assistant/message', text: 'a2' },                   // 9 -> node
      { type: 'tool/call', data: { callId: 'c3', name: 'shell', arguments: { command: 'node --test' } } }, // 10 (refs seq 8)
      { type: 'assistant/message', text: 'tail1' },                // 11 -> node
      { type: 'user/message', text: 'current task', source: 'user' }, // 12 -> node
      { type: 'assistant/message', text: 'tail2' },                // 13 -> node
      { type: 'turn/end', data: { turn: 1 } },                     // 14 (idle session)
    ];
    const session = makeSessionSurface(specs);
    const agent = {
      id: 's-timing-runtime', status: 'idle', ctx: { presetId: 'direction' },
      session: Object.assign(session, { header: { cwd: 'C:/test-workspace', agentPreset: 'direction' } }),
      inject() {}, steer() {}, followup() {},
    };
    const h = makeHarness({
      dataDir: auditDir,
      cooldownMs: 0, maxDirectionUpdates: 5, autoRefreshOnUserInput: false,
      providerBaseUrl: '', providerModel: '', keyMode: 'environment',
      contextOwner: 'direction',
      contextForgetEnabled: true,
      contextForgetAmortizationEnabled: false,
      contextRetainTailNodes: 2,
    }, agent);

    const started = await h.command('start code_change 计时信号集成测试');
    assert.ok(started.kind === 'success', `start failed: ${started.text}`);
    const preForgetSeq = session.seq;
    const outcome = await h.command('forget 计时信号集成测试');
    assert.ok(outcome.kind === 'success', `forget failed: ${outcome.text}`);

    const audit = readSessionAudit(agent.id, auditDir);
    const intent = audit.filter((r) => r.type === 'direction/surface-intent').pop();
    const reconciled = audit.filter((r) => r.type === 'direction/surface-reconciled').pop();
    assert.ok(intent && intent.detail?.operation === 'forget' && intent.state === null,
      'durable state-free surface intent precedes the session commit');
    assert.ok(reconciled && reconciled.detail?.intentId === intent.detail.intentId,
      'surface intent is reconciled after the plugin snapshot commits');
    const forgetAudit = audit.filter((r) => r.type === 'context/forget').pop();
    assert.ok(forgetAudit, 'context/forget audit exists');
    const detail = forgetAudit.detail;
    const shadowed = detail.timing.perNode.map((p) => p.seq);

    // shadowed span: nodes 2..11 after the system head with retainTailNodes=2
    assert.deepEqual(shadowed, [2, 3, 5, 6, 8, 9, 11]);
    assert.equal(detail.timing.planSeq, preForgetSeq, 'planSeq is the transaction compaction/start seq');
    const startEvent = session.eventAt(detail.timing.planSeq);
    assert.equal(startEvent.type, 'compaction/start');
    assert.equal(startEvent.data.compactionId, detail.compactionId);

    // independent recomputation over the same pre-plan event log
    const events = [];
    for (let i = 0; i < preForgetSeq; i += 1) events.push(session.eventAt(i));
    const expected = computeForgetTiming(events, shadowed, { planSeq: preForgetSeq });
    assert.deepEqual(detail.timing, expected);

    assert.deepEqual(detail.timing.readCount, { min: 1, median: 3, max: 5 });
    assert.equal(detail.readCount, 5);
    assert.equal(detail.lastReferencedSeq, 10);
    assert.equal(detail.timing.referencedNodes, 2);
    assert.equal(detail.timing.lastReferencedSeq, 10);
    assert.equal(detail.timing.lastReferencedGap, 5);
    assert.deepEqual(
      detail.timing.perNode.map((p) => [p.seq, p.type, p.key, p.readCount, p.lastReferencedSeq]),
      [
        [2, 'user/message', null, 5, null],
        [3, 'assistant/message', null, 4, null],
        [5, 'tool/result', 'src/app.js', 4, 6],
        [6, 'assistant/message', null, 3, null],
        [8, 'tool/result', 'node --test', 3, 10],
        [9, 'assistant/message', null, 2, null],
        [11, 'assistant/message', null, 1, null],
      ],
    );
  } finally {
    if (prevEnv === undefined) delete process.env.DSH_INSTALL_DIR;
    else process.env.DSH_INSTALL_DIR = prevEnv;
    rmSync(base, { recursive: true, force: true });
  }
});
