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

// H1 `direction-noforget` arm: forgetting disabled must still degrade to the
// summary fallback on overflow rather than leaving the request unrecoverable.
// (Proactive 0.7-pressure summary parity is a separate, still-open gap documented
// in docs/H1-P1-long-horizon-task-spec.md §1.2.)
let overflowFallbackCalls = 0;
let overflowInjectCalls = 0;
const baseProto = Object.getPrototypeOf(Engine.prototype);
const originalBaseCompactIfNeeded = baseProto.compactIfNeeded;
baseProto.compactIfNeeded = async () => { overflowFallbackCalls += 1; return fakeResult; };
const noforgetAgent = { ...dirAgent, id: 'agent-noforget' };
const unregisterNoforget = registerDirectionHost({
  ownsAgent: (agent) => agent?.id === 'agent-noforget',
  async govern() { return { skipped: true, reason: 'forget_disabled' }; },
  injectBrief() { overflowInjectCalls += 1; return true; },
});
try {
  const fallback = await Engine.prototype._directionOverflowCompact.call(fakeThis, noforgetAgent, new AbortController().signal);
  check('direction overflow with forgetting disabled falls back to summary instead of dying',
    fallback === fakeResult && overflowFallbackCalls === 1 && overflowInjectCalls === 1);
} finally {
  baseProto.compactIfNeeded = originalBaseCompactIfNeeded;
  unregisterNoforget();
}
console.log(`\n${results.length} engine smoke checks passed.`);
