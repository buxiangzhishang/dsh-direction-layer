/**
 * DSH-side G2 re-reference outcome labeling (offline, zero model calls).
 *
 * Pre-plan timing signals come verbatim from the single source of truth
 * lib/forget-timing.js (computeForgetTiming / resourceKeyOfCall / keyAliases /
 * normalizeText); no second definition of readCount / lastReferencedSeq / gap.
 *
 * Outcome labels are measured strictly AFTER the forget plan point
 * (planSeq = compaction/start seq of that forget), within (planSeq, horizonEnd),
 * where horizonEnd is the next compaction/start seq in the same run (or end of
 * run). For every keyed node shadowed by that forget we ask: did the model have
 * to point at the same resource again after it was compacted away?
 *
 * Labels (resource-key-level string matching, no semantic judgement):
 *   reread     - `read` tool call, or shell read command (cat/type/head/tail/
 *                get-content/sed/less/more) containing the key or basename
 *   research   - `grep` / `glob` call containing the key or basename
 *   rewrite    - `edit` / `write` / `apply_patch` call on the key
 *   repoint    - any tool/call containing the key or basename
 *   repointExec- repoint excluding direction/meta tools (sensitivity check)
 *   error      - tool/result with isError or data.error linked to a
 *                repoint-matching call, or whose text contains the alias
 *   correction - post-plan user message containing a correction cue and alias
 *                (weak, exploratory failure proxy)
 *
 * `needed` = reread || research || repoint (broad, same shape as WorkBuddy G2);
 * `reuse` = reread || research (narrow); `neededExec` uses repointExec.
 * Nothing here is wired into any gate; measurement only.
 */
import {
  computeForgetTiming,
  resourceKeyOfCall,
  keyAliases,
  normalizeText,
} from '../../../lib/forget-timing.js';
import {
  auc,
  signalStats,
  thresholdTable,
  flattenStrings,
  CORRECTION_RE,
} from '../../../workbuddy/lib/g2-rereference.mjs';

export { auc, signalStats, thresholdTable, flattenStrings, CORRECTION_RE };

export const READ_TOOLS = new Set(['read']);
export const SEARCH_TOOLS = new Set(['grep', 'glob']);
export const WRITE_TOOLS = new Set(['edit', 'write', 'apply_patch']);
export const SHELL_TOOLS = new Set(['pwsh', 'node']);
export const META_TOOLS = new Set([
  'direction_propose', 'direction_complete', 'todo_write', 'list_agents',
  'send_message', 'job_list', 'skill', 'wait_agent', 'job_output', 'subagent',
]);
export const SHELL_READ_RE = /\b(?:cat|type|head|tail|get-content|sed|less|more)\b/i;

export function parsedArgs(raw) {
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return null; }
}

export function describeCall(callEvent) {
  const args = callEvent?.data?.arguments;
  const parsed = parsedArgs(args);
  return {
    seq: callEvent.seq,
    callId: callEvent.data?.callId ?? null,
    name: typeof callEvent.data?.name === 'string' ? callEvent.data.name.toLowerCase() : null,
    key: resourceKeyOfCall(args, { cwd: callEvent.data?.cwd ?? null }),
    haystack: normalizeText(flattenStrings(parsed ?? args ?? '').join('\n')),
  };
}

export function callMatchesKey(call, aliases) {
  if (!aliases || !aliases.length) return false;
  if (call.key && aliases.some((a) => call.key === a || call.key.includes(a))) return true;
  return Boolean(call.haystack && aliases.some((a) => call.haystack.includes(a)));
}

export function isReadCall(call, aliases) {
  if (!callMatchesKey(call, aliases)) return false;
  if (READ_TOOLS.has(call.name)) return true;
  if (SHELL_TOOLS.has(call.name) && SHELL_READ_RE.test(call.haystack)) return true;
  return false;
}

export function isSearchCall(call, aliases) {
  return SEARCH_TOOLS.has(call.name) && callMatchesKey(call, aliases);
}

export function isWriteCall(call, aliases) {
  return WRITE_TOOLS.has(call.name) && callMatchesKey(call, aliases);
}

export function resultText(ev) {
  const d = ev?.data ?? {};
  if (d.text != null) return String(d.text);
  return normalizeText(flattenStrings(d.message?.content ?? d.content ?? d.output ?? '').join('\n'));
}

export function keyKindOf(key) {
  return key && String(key).includes('\u0001') ? 'command' : 'path';
}

/**
 * Label one forget's post-plan outcomes. `forget` supplies { startSeq, slice }
 * (slice = shadowed surface node seqs, from G1 replay), or `shadowedSeqs`.
 */
export function labelForgetG2({ events, forget, horizonEnd = Infinity }) {
  const planSeq = forget.planSeq ?? forget.timing?.planSeq;
  if (planSeq == null) throw new Error('labelForgetG2: missing planSeq (compaction/start seq)');
  const slice = forget.slice ?? forget.shadowedSeqs ?? [];
  const pre = events.filter((e) => e.seq < planSeq);
  const timing = forget.timing ?? computeForgetTiming(pre, slice, { planSeq });
  const horizon = events.filter((e) => e.seq > planSeq && e.seq < horizonEnd);
  const calls = horizon.filter((e) => e.type === 'tool/call').map(describeCall);
  const results = horizon.filter((e) => e.type === 'tool/result').map((e) => ({
    seq: e.seq,
    callId: e.data?.message?.toolCallId ?? e.data?.toolCallId ?? null,
    sourceSeq: Array.isArray(e.sourceEventSeqs) ? e.sourceEventSeqs[0] : null,
    isError: e.data?.message?.isError === true || e.data?.error != null,
    text: resultText(e),
  }));
  const callByCallId = new Map(calls.filter((c) => c.callId).map((c) => [c.callId, c]));
  const callBySeq = new Map(calls.map((c) => [c.seq, c]));
  const userTexts = horizon
    .filter((e) => e.type === 'user/message')
    .map((e) => ({ seq: e.seq, text: normalizeText(flattenStrings(e.data?.content ?? '').join('\n')) }));

  // Pre-plan writes on the same key mark the shadowed output as already stale.
  const preWrites = pre.filter((e) => e.type === 'tool/call'
    && WRITE_TOOLS.has(typeof e.data?.name === 'string' ? e.data.name.toLowerCase() : ''))
    .map(describeCall);

  const nodes = (timing?.perNode ?? [])
    .filter((p) => p.key != null && keyAliases(p.key).length > 0)
    .map((p) => {
      const aliases = keyAliases(p.key);
      let reread = false, research = false, rewrite = false;
      let repoint = false, repointExec = false, error = false, correction = false;
      let firstOutcomeSeq = null;
      const outcomeKinds = [];
      const mark = (kind, seq) => {
        if (firstOutcomeSeq == null || seq < firstOutcomeSeq) firstOutcomeSeq = seq;
        if (!outcomeKinds.includes(kind)) outcomeKinds.push(kind);
      };
      for (const c of calls) {
        if (!callMatchesKey(c, aliases)) continue;
        repoint = true;
        if (!META_TOOLS.has(c.name)) { repointExec = true; mark('repointExec', c.seq); }
        mark('repoint', c.seq);
        if (isReadCall(c, aliases)) { reread = true; mark('reread', c.seq); }
        if (isSearchCall(c, aliases)) { research = true; mark('research', c.seq); }
        if (isWriteCall(c, aliases)) { rewrite = true; mark('rewrite', c.seq); }
      }
      for (const r of results) {
        if (!r.isError) continue;
        const c = (r.callId && callByCallId.get(r.callId)) || (r.sourceSeq != null && callBySeq.get(r.sourceSeq)) || null;
        if ((c && callMatchesKey(c, aliases)) || aliases.some((a) => r.text.includes(a))) {
          error = true;
          mark('error', r.seq);
        }
      }
      for (const u of userTexts) {
        if (CORRECTION_RE.test(u.text) && aliases.some((a) => u.text.includes(a))) {
          correction = true;
          mark('correction', u.seq);
        }
      }
      const staleBeforePlan = preWrites.some((c) => c.seq > p.seq && callMatchesKey(c, aliases));
      const reuse = reread || research;
      return {
        seq: p.seq,
        type: p.type,
        key: p.key,
        keyKind: keyKindOf(p.key),
        readCount: p.readCount,
        lastReferencedSeq: p.lastReferencedSeq,
        gap: p.lastReferencedSeq == null ? null : planSeq - p.lastReferencedSeq,
        age: planSeq - p.seq,
        prePlanReferenced: p.lastReferencedSeq != null,
        staleBeforePlan,
        reread, research, rewrite, repoint, repointExec, error, correction,
        reuse, needed: reuse || repoint, neededExec: reuse || repointExec,
        firstOutcomeSeq, outcomeKinds,
      };
    });
  return { planSeq, horizonEnd: Number.isFinite(horizonEnd) ? horizonEnd : null, horizonCalls: calls.length, nodes };
}

/** Next compaction/start seq after planSeq in the same run (exclusive horizon). */
export function nextPlanSeq(events, planSeq) {
  let next = Infinity;
  for (const e of events) {
    if (e.type === 'compaction/start' && e.seq > planSeq && e.seq < next) next = e.seq;
  }
  return next;
}
