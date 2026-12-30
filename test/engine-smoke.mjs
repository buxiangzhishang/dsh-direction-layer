import assert from 'node:assert/strict';
import { registerDirectionHost } from '../lib/compaction-runtime.js';
import DirectionCompactionEngine from '../lib/compaction-engine.js';

const Engine = DirectionCompactionEngine;
const results = [];
const check = (name, cond) => { assert.ok(cond, name); results.push(name); console.log('PASS', name); };

// Fake prototype receiver for pure/routing methods (no Cordis service needed).
const dirAgent = {
  id: 'agent-dir', ctx: { presetId: 'direction' },
  session: { header: { agentPreset: 'direction' }, requestHeader: () => ({ config: { provider: 'deepseek-account', model: 'deepseek-flash' } }) },
};
const stdAgent = {
  id: 'agent-std', ctx: { presetId: 'standard' },
  session: { header: { agentPreset: 'standard' }, requestHeader: () => ({ config: { provider: 'deepseek-account', model: 'deepseek-flash' } }) },
};
const presets = { composedPreset: (agentCtx) => agentCtx?.presetId ?? null, presetForSession: (session) => session?.header?.agentPreset ?? null };
const fakeCtx = {
  get: (name) => (name === 'agentPresets' ? presets : undefined),
  llm: { resolveModelInfo: async () => ({ context: { contextWindow: 1048576 }, defaultMaxTokens: 256400 }) },
  logger: { info() {}, warn() {} },
  sessions: { flush: async () => {} },
};
const fakeThis = Object.assign(Object.create(Engine.prototype), {
  ctx: fakeCtx,
  config: { headroomTokens: 32768, thresholdRatio: 0.7, maxOverflowRetries: 1 },
});
check('engine class imports from the real DSH runtime', typeof Engine === 'function' && typeof Engine.prototype.compactIfNeeded === 'function');
check('engine prototype detects direction vs standard preset',
  Engine.prototype.isDirectionAgent.call(fakeThis, dirAgent) === true
  && Engine.prototype.isDirectionAgent.call(fakeThis, stdAgent) === false);
const limit = await Engine.prototype._targetLimit.call(fakeThis, stdAgent, { provider: 'deepseek-account', model: 'deepseek-flash' }, new AbortController().signal);
check('engine target limit uses the 1M window, 256400 completion reserve and shipped 0.7 trigger', limit.base === 734003 && limit.safe === 734003);

let governCall = null;
let forgetRangeCall = null;
let forgetNowCall = null;
const fakeResult = { compactionId: 'c-smoke', shadowedSeqs: [3], shadowedTokenCount: 12, summary: [{ type: 'text', text: 'x' }] };
const unregister = registerDirectionHost({
  ownsAgent: (agent) => agent?.id === 'agent-dir' || agent?.id === 'agent-std',
  async govern(agent, options) { governCall = { agent: agent.id, options }; return { result: fakeResult }; },
  async forgetRange(agent, options) { forgetRangeCall = { agent: agent.id, options }; return { result: fakeResult }; },
  async forgetNow(agent, options) { forgetNowCall = { agent: agent.id, options }; return fakeResult; },
});
try {
  const pressure = await Engine.prototype.compactIfNeeded.call(fakeThis, dirAgent, 'pressure', new AbortController().signal);
  check('direction compactIfNeeded(pressure) delegates to the Host direction-aware controller',
    pressure === fakeResult && governCall?.agent === 'agent-dir' && governCall?.options?.trigger === 'pressure');
  const region = await Engine.prototype.compactRegion.call(fakeThis, 3, 5, dirAgent);
  check('direction compactRegion delegates an explicit span to the Host tombstone path',
    region === fakeResult && forgetRangeCall?.options?.start === 3 && forgetRangeCall?.options?.end === 5);
  const nowAgent = {
    ...dirAgent,
    runMaintenance: async (fn) => fn(new AbortController().signal),
  };
  const manual = await Engine.prototype.compactNow.call(fakeThis, nowAgent, new AbortController().signal, 'cmd-1');
  check('direction compactNow runs inside idle maintenance and delegates to Host forgetNow',
    manual === fakeResult && forgetNowCall?.agent === 'agent-dir' && forgetNowCall?.options?.sourceCommandId === 'cmd-1');
  check('model switch is only detected for a real route change',
    Engine.prototype.isDirectionAgent.call(fakeThis, stdAgent) === false
    && (await import('../lib/compaction-policy.js')).isModelSwitch({ config: { provider: 'a', model: 'b' } }, { provider: 'a', model: 'c' }) === true);
} finally {
  unregister();
}

// H1 `direction-noforget` arm: forgetting disabled must keep the same proactive
// summary policy as standard (0.7 pressure line) while writing no tombstones,
// and must still degrade to summary on overflow.
let overflowInjectCalls = 0;
const summaryCalls = [];
const baseProto = Object.getPrototypeOf(Engine.prototype);
const originalBaseCompactIfNeeded = baseProto.compactIfNeeded;
baseProto.compactIfNeeded = async (agent, trigger) => { summaryCalls.push({ agent: agent.id, trigger }); return fakeResult; };
const noforgetAgent = { ...dirAgent, id: 'agent-noforget' };
const unregisterNoforget = registerDirectionHost({
  ownsAgent: (agent) => agent?.id === 'agent-noforget',
  autoForgetEnabled: () => false,
  async govern() { return { skipped: true, reason: 'forget_disabled' }; },
  injectBrief() { overflowInjectCalls += 1; return true; },
});
const fullAgent = { ...dirAgent, id: 'agent-full' };
const unregisterFull = registerDirectionHost({
  ownsAgent: (agent) => agent?.id === 'agent-full',
  autoForgetEnabled: () => true,
  async govern() { return { skipped: true, reason: 'layer_inactive' }; },
});
try {
  const noforgetSignal = new AbortController().signal;
  const savedMeter = fakeThis.ctx.tokenMeter;
  fakeThis.ctx.tokenMeter = { measure: () => ({ totalTokens: 700000 }) };
  const below = await Engine.prototype.compactIfNeeded.call(fakeThis, noforgetAgent, 'pressure', noforgetSignal);
  check('direction-noforget below the 0.7 pressure line does not summarize',
    below === null && summaryCalls.length === 0);
  fakeThis.ctx.tokenMeter = { measure: () => ({ totalTokens: 734003 }) };
  const atLine = await Engine.prototype.compactIfNeeded.call(fakeThis, noforgetAgent, 'pressure', noforgetSignal);
  check('direction-noforget at the 0.7 pressure line uses summary instead of tombstones',
    atLine === fakeResult && summaryCalls.length === 1 && summaryCalls[0].agent === 'agent-noforget' && summaryCalls[0].trigger === 'pressure');
  const fallback = await Engine.prototype._directionOverflowCompact.call(fakeThis, noforgetAgent, noforgetSignal);
  check('direction overflow with forgetting disabled falls back to summary instead of dying',
    fallback === fakeResult && summaryCalls.length === 2 && summaryCalls[1].trigger === 'context-overflow' && overflowInjectCalls === 1);
  fakeThis.ctx.tokenMeter = savedMeter;

  // Auto pre-step gating: noforget runs the proactive summary path; full
  // direction must be left to Host pre-step forgetting (no duplicate summary).
  const autoCalls = [];
  let preStepHandler = null;
  const autoEngine = Object.assign(Object.create(Engine.prototype), {
    ctx: {
      on: (name, handler) => { if (name === 'agent/pre-step') preStepHandler = handler; },
      logger: { info() {}, warn() {} },
    },
    isDirectionAgent: () => true,
    async compactIfNeeded(agent, trigger) { autoCalls.push({ agent: agent.id, trigger }); return null; },
    directionOverflowRetries: new WeakMap(),
    directionOverflowAgents: new WeakMap(),
  });
  Engine.prototype._registerUnifiedAutomatic.call(autoEngine);
  const next = async () => ({ kind: 'enter' });
  const selection = { provider: 'deepseek-account', model: 'deepseek-flash' };
  const withRoute = (agent) => ({ ...agent, session: { ...agent.session, requestHeader: () => ({ config: selection }) } });
  await preStepHandler({ agent: withRoute(noforgetAgent), signal: noforgetSignal, modelSelection: selection }, next);
  await preStepHandler({ agent: withRoute(fullAgent), signal: noforgetSignal, modelSelection: selection }, next);
  check('auto pre-step runs pressure summary for direction-noforget but leaves full direction to Host forgetting',
    autoCalls.length === 1 && autoCalls[0].agent === 'agent-noforget' && autoCalls[0].trigger === 'pressure');
} finally {
  baseProto.compactIfNeeded = originalBaseCompactIfNeeded;
  unregisterNoforget();
  unregisterFull();
}
console.log(`\n${results.length} engine smoke checks passed.`);
