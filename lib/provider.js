/**
 * Optional OpenAI-compatible chat-completions provider for a first/explicit
 * direction proposal. It is never required: without it the main agent proposes
 * direction through direction_propose.
 */
import { normalizeUsage } from './usage.js';

const SYSTEM_PROMPT = [
  'You are the direction-layer planning engine for a software-engineering agent.',
  'You only propose direction; you never execute tools, inspect the workspace, or claim completion.',
  'Return exactly one JSON object and no markdown fence or prose.',
  'Schema:',
  '{"leading_item":string,"next_verification_action":string,"candidates":string[],"evidence_refs":string[],"open_questions":string[],"additional_constraints":string[],"risk_tier":"normal"|"high","reason":string}',
  'Rules:',
  '- leading_item is the single current main plan/decision/hypothesis. Make it concrete and concise.',
  '- next_verification_action is the smallest concrete action that can confirm or refute the leading item.',
  '- candidates are 0-6 alternative candidate directions/hypotheses, clearly speculative.',
  '- evidence_refs must only refer to things present in the input. Never invent logs, tests, files or citations; use [] when none.',
  '- risk_tier=high only for irreversible or high-impact work (bulk rename/delete, production data, secrets, external side effects).',
  '- Do not decide that the task is done and do not write the final answer.',
  '- Produce one sparse, material direction update; the user does not want narration after every tool call.',
  '- Respect mode_done_criteria and constraints in the input.',
  '- latest_user_input is the newest real user message (may refine or change the task). recent_tool_activity lists recent tool names, success flags, short/redacted argument previews, and result sizes (chars, estTokens) — not tool output text. Use especially large result sizes to suggest narrower/targeted reads or a different direction; do not assume tool outputs beyond what is shown.',
  '- If latest_user_input requires a new main direction, set leading_item and next_verification_action accordingly while keeping the original task in mind; constraints stay binding.',
].join('\n');

export class ProviderError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** A caller-owned abort must never be treated as a provider failure/degradation. */
export class ProviderCancelledError extends ProviderError {
  constructor(message = 'provider call cancelled') {
    super(message);
    this.name = 'ProviderCancelledError';
  }
}

export function parseJsonObject(text) {
  if (typeof text !== 'string') throw new ProviderError('provider returned non-text content');
  let cleaned = text.trim();
  if (!cleaned) throw new ProviderError('provider returned empty content');
  const fence = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/iu);
  if (fence) cleaned = fence[1].trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // Fall through to a balanced first-object extraction.
  }
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // Report a stable error below.
    }
  }
  throw new ProviderError('provider response is not a JSON object');
}

function contentText(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && typeof part.text === 'string') return part.text;
      return '';
    }).join('');
  }
  return '';
}

/**
 * @param {object} config resolved plugin config
 * @param {{key:string, baseUrl:string, model:string}} setup from providerSetup()
 * @param {object} input provider context payload
 * @param {AbortSignal|undefined} signal
 * @param {(info:{ok:boolean, usage:object|null, cancelled?:boolean})=>void} [observe]
 *   Called exactly once for every provider attempt, including failures/aborts.
 * @returns {Promise<{proposal:object, usage:object|null}>}
 */
export async function callDirectionProvider(config, setup, input, signal, observe) {
  let notified = false;
  const notify = (info) => {
    if (notified) return;
    notified = true;
    try { observe?.(info); } catch { /* telemetry must not affect the call */ }
  };
  if (signal?.aborted) {
    notify({ ok: false, usage: null, cancelled: true });
    throw new ProviderCancelledError();
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('timeout'));
  }, config.providerTimeoutMs);
  const onAbort = () => controller.abort(signal?.reason);
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const cancellation = () => {
    if (signal?.aborted) return new ProviderCancelledError();
    if (timedOut) return new ProviderError(`provider timeout after ${config.providerTimeoutMs}ms`);
    return undefined;
  };
  try {
    let response;
    try {
      response = await fetch(`${setup.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${setup.key}`,
        },
        body: JSON.stringify({
          model: setup.model,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: JSON.stringify(input) },
          ],
          stream: false,
        }),
        signal: controller.signal,
      });
    } catch (error) {
      const c = cancellation();
      if (c) {
        notify({ ok: false, usage: null, cancelled: c instanceof ProviderCancelledError });
        throw c;
      }
      notify({ ok: false, usage: null });
      throw new ProviderError(`provider request failed (${error?.name || 'network error'})`);
    }
    let raw;
    try {
      raw = await response.text();
    } catch (error) {
      const c = cancellation();
      if (c) {
        notify({ ok: false, usage: null, cancelled: c instanceof ProviderCancelledError });
        throw c;
      }
      notify({ ok: false, usage: null });
      throw new ProviderError(`provider response read failed (${error?.name || 'network error'})`);
    }
    if (signal?.aborted) {
      notify({ ok: false, usage: null, cancelled: true });
      throw new ProviderCancelledError();
    }
    if (!response.ok) {
      // Never persist or inject an untrusted response body: gateways/proxies may
      // echo request headers or inject instructions in error payloads.
      notify({ ok: false, usage: null });
      throw new ProviderError(`provider HTTP ${response.status}`);
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      notify({ ok: false, usage: null });
      throw new ProviderError('provider returned non-JSON HTTP body');
    }
    const usage = normalizeUsage(data?.usage);
    const text = contentText(data?.choices?.[0]?.message);
    let proposal;
    try {
      proposal = parseJsonObject(text);
    } catch (error) {
      notify({ ok: false, usage });
      throw error;
    }
    notify({ ok: true, usage });
    return { proposal, usage };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}
