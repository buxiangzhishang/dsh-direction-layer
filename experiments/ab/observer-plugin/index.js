/**
 * Experiment-only instrumentation plugin.
 *
 * It registers no model-visible tools or prompt sections. Its only purpose is
 * to record the same provider-reported usage and tool-size metrics for the
 * baseline arm as the Direction Layer records for the treatment arms.
 */
import { createHash } from 'node:crypto';
import { UsageTracker, estimateTokens, normalizeUsage } from '../../../lib/usage.js';

export const name = 'ab-observer';
export const inject = [];

function toolResultText(result) {
  const content = result?.content;
  if (Array.isArray(content)) {
    return content.filter((block) => block?.type === 'text').map((block) => block.text).join('\n');
  }
  if (result?.isError && result?.error?.message) return String(result.error.message);
  return '';
}

function toolCallKey(name, args) {
  let raw;
  try { raw = JSON.stringify(args ?? null); } catch { raw = String(args); }
  return createHash('sha256').update(`${name}\0${raw}`).digest('hex').slice(0, 20);
}

export function apply(ctx, config = {}) {
  if (!config.dataDir) return;
  const tracker = new UsageTracker(config.dataDir);
  const currentSteps = new Map();

  ctx.on('agent/request-finish', async (payload, next) => {
    try {
      const agent = payload?.agent;
      if (agent) {
        const turn = Number.isFinite(payload.turn) ? payload.turn : null;
        const step = Number.isFinite(payload.step) ? payload.step : null;
        tracker.recordAttempt(agent.id, {
          at: new Date().toISOString(),
          turn,
          step,
          attemptId: payload.attemptId ?? null,
          finish: payload.reason?.kind ?? 'unknown',
          startTime: payload.startTime ?? null,
          endTime: payload.endTime ?? null,
          durationMs: Number.isFinite(payload.startTime) && Number.isFinite(payload.endTime)
            ? Math.max(0, payload.endTime - payload.startTime)
            : null,
          usage: payload.usage ? normalizeUsage(payload.usage) : null,
          reasoningChars: 0,
          reasoningEstTokens: null,
        });
        if (turn !== null && step !== null) currentSteps.set(agent.id, { turn, step });
      }
    } catch {
      // Observability must never affect model execution.
    }
    return next();
  }, { prepend: true });

  ctx.on('tools/result', (exec, result) => {
    try {
      const agent = exec.agent;
      if (!agent) return;
      const step = currentSteps.get(agent.id) ?? { turn: null, step: null };
      const text = toolResultText(result);
      tracker.recordTool(agent.id, {
        at: new Date().toISOString(),
        turn: step.turn,
        step: step.step,
        callId: exec.callId ?? null,
        name: exec.name,
        isError: result?.isError === true,
        chars: text.length,
        estTokens: estimateTokens(text),
        preview: '',
        callKey: toolCallKey(exec.name, exec.arguments),
        nested: exec.parent !== undefined,
      });
    } catch {
      // Observability must never affect tool execution.
    }
  });
}
