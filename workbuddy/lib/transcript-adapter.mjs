/**
 * WorkBuddy transcript adapter (port layer B, offline).
 *
 * WorkBuddy (desktop) writes one append-only JSONL per session under
 * ~/.workbuddy/projects/<project>/<sessionId>.jsonl. Records are not DSH
 * events: there is no seq, no surfaceOp, no compaction/prune transaction
 * (see workbuddy/README.md for the capability mapping). This adapter
 * normalizes those records into the DSH-shaped {seq, type, data} stream that
 * lib/forget-timing.js already understands, so the G1 timing definition
 * (readCount / lastReferencedSeq / gap) can be evaluated on WorkBuddy
 * sessions with the exact same code and zero model calls.
 *
 * Mapping (seq = 0-based index over non-empty lines):
 *   message role=user, text starts with "<cb_summary>"  -> compaction/summary
 *   message role=user                                  -> user/message
 *   message role=assistant                             -> assistant/message
 *   function_call                                      -> tool/call
 *   function_call_result                               -> tool/result
 *   context-usage                                      -> context/usage
 *   everything else (reasoning, snapshots, ...)         -> ignored
 *
 * Compaction point: WorkBuddy's auto-compaction inserts a `<cb_summary>`
 * user message (with logicalParentId, without parentId) right before the next
 * user turn. That message's seq is the plan point; the compacted span is the
 * window (previous summary seq, planSeq), i.e. the events that the cumulative
 * "Summary of the conversation so far" replaced. Shadowed surface nodes are
 * the user/assistant/tool-result events inside that window.
 */
import { createHash } from 'node:crypto';
import { computeForgetTiming } from '../../lib/forget-timing.js';

export const SUMMARY_PREFIX = '<cb_summary>';
export const SURFACE_NODE_TYPES = new Set(['user/message', 'assistant/message', 'tool/result']);
export const ADAPTER_VERSION = 1;

export function shortHash(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex').slice(0, 10);
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const b of content) {
    if (!b || typeof b !== 'object' || typeof b.text !== 'string') continue;
    if (b.type === 'input_text' || b.type === 'output_text' || b.type === 'text') parts.push(b.text);
  }
  return parts.join('\n');
}

export function messageText(record) {
  return contentText(record?.content);
}

export function isCompactionSummary(record) {
  if (!record || record.type !== 'message' || record.role !== 'user') return false;
  const text = contentText(record.content).trimStart();
  if (text.startsWith(SUMMARY_PREFIX)) return true;
  return Boolean(record.logicalParentId && !record.parentId && text.includes(SUMMARY_PREFIX));
}

function resultText(output) {
  if (typeof output === 'string') return output;
  if (!output || typeof output !== 'object') return '';
  if (typeof output.text === 'string') return output.text;
  if (typeof output.content === 'string') return output.content;
  try { return JSON.stringify(output); } catch { return ''; }
}

/** Parse a WorkBuddy JSONL transcript into {records:[{seq, raw}], totalLines, badLines}. */
export function parseTranscriptJsonl(text) {
  const lines = String(text ?? '').split('\n');
  const records = [];
  let seq = 0;
  let badLines = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let raw;
    try {
      raw = JSON.parse(trimmed);
    } catch {
      badLines += 1;
      seq += 1;
      continue;
    }
    records.push({ seq, raw });
    seq += 1;
  }
  return { records, totalLines: seq, badLines };
}

/** One WorkBuddy record -> one normalized event (or null when not modelled). */
export function normalizeRecord(record, seq) {
  if (!record || typeof record !== 'object') return null;
  switch (record.type) {
    case 'message': {
      const text = contentText(record.content);
      if (record.role === 'user') {
        if (isCompactionSummary(record)) {
          return {
            seq,
            type: 'compaction/summary',
            data: { chars: text.length, messageId: record.id ?? null, ts: record.timestamp ?? null },
          };
        }
        return { seq, type: 'user/message', data: { content: [{ type: 'text', text }] } };
      }
      if (record.role === 'assistant') {
        return {
          seq,
          type: 'assistant/message',
          data: {
            message: { content: [{ type: 'text', text }] },
            model: record.providerData?.model ?? null,
          },
        };
      }
      return null;
    }
    case 'function_call':
      return {
        seq,
        type: 'tool/call',
        data: {
          name: record.name ?? null,
          callId: record.callId ?? null,
          cwd: record.cwd ?? null,
          arguments: typeof record.arguments === 'string'
            ? record.arguments
            : JSON.stringify(record.arguments ?? {}),
        },
      };
    case 'function_call_result': {
      const text = resultText(record.output);
      return {
        seq,
        type: 'tool/result',
        data: {
          toolCallId: record.callId ?? null,
          name: record.name ?? null,
          status: record.status ?? null,
          chars: text.length,
        },
      };
    }
    case 'context-usage':
      return {
        seq,
        type: 'context/usage',
        data: {
          contextTokens: record.contextTokens ?? null,
          conversation: record.usageByCategory?.conversation ?? null,
          usageByCategory: record.usageByCategory ?? null,
        },
      };
    default:
      return null;
  }
}

/** Build the normalized {seq, type, data} stream plus seq->event index. */
export function buildEvents(records) {
  const events = [];
  const bySeq = new Map();
  for (const { seq, raw } of records) {
    const ev = normalizeRecord(raw, seq);
    if (!ev) continue;
    events.push(ev);
    bySeq.set(seq, ev);
  }
  return { events, bySeq };
}

function usageSummary(ev) {
  if (!ev) return null;
  return {
    seq: ev.seq,
    contextTokens: ev.data?.contextTokens ?? null,
    conversation: ev.data?.conversation ?? null,
  };
}

/**
 * Detect compaction boundaries and the window each one replaced.
 * Returns [{index, planSeq, windowStart, summaryChars, shadowedSeqs,
 *           usageBefore, usageAfter}].
 */
export function extractCompactions(events) {
  const summaries = events.filter((e) => e.type === 'compaction/summary').sort((a, b) => a.seq - b.seq);
  const usages = events.filter((e) => e.type === 'context/usage').sort((a, b) => a.seq - b.seq);
  const out = [];
  let windowStart = -1;
  for (const s of summaries) {
    const planSeq = s.seq;
    const inWindow = events.filter((e) => e.seq > windowStart && e.seq < planSeq);
    const shadowedSeqs = inWindow.filter((e) => SURFACE_NODE_TYPES.has(e.type)).map((e) => e.seq);
    let usageBefore = null;
    for (const u of usages) if (u.seq < planSeq) usageBefore = u;
    const usageAfter = usages.find((u) => u.seq > planSeq) ?? null;
    out.push({
      index: out.length,
      planSeq,
      windowStart,
      summaryChars: s.data?.chars ?? null,
      shadowedSeqs,
      usageBefore: usageSummary(usageBefore),
      usageAfter: usageSummary(usageAfter),
    });
    windowStart = planSeq;
  }
  return out;
}

/**
 * Full offline analysis of one WorkBuddy session transcript.
 * `compactions[i].timing` is produced by lib/forget-timing.js on the window
 * events only: because every shadowed node sits after windowStart, restricting
 * the event stream to (windowStart, planSeq) yields results identical to the
 * full prefix but keeps the cost linear in the window.
 */
export function analyzeTranscript({ text, filePath = null, sessionId = null } = {}) {
  const parsed = parseTranscriptJsonl(text);
  const { events } = buildEvents(parsed.records);
  const compactions = extractCompactions(events);
  let model = null;
  for (const e of events) {
    if (e.type === 'assistant/message' && e.data?.model) { model = e.data.model; break; }
  }
  for (const c of compactions) {
    const windowEvents = events.filter((e) => e.seq > c.windowStart && e.seq < c.planSeq);
    const timing = computeForgetTiming(windowEvents, c.shadowedSeqs, { planSeq: c.planSeq });
    const perNode = timing ? timing.perNode : [];
    const toolResults = perNode.filter((p) => p.type === 'tool/result').length;
    const keyedNodes = perNode.filter((p) => p.key != null).length;
    c.timing = timing;
    c.stats = {
      windowEvents: windowEvents.length,
      shadowedNodes: c.shadowedSeqs.length,
      toolResults,
      keyedNodes,
      referencedNodes: timing ? timing.referencedNodes : 0,
      readCount: timing ? timing.readCount : { min: 0, median: 0, max: 0 },
      lastReferencedSeq: timing ? timing.lastReferencedSeq : null,
      lastReferencedGap: timing ? timing.lastReferencedGap : null,
      summaryChars: c.summaryChars,
      freedConversationTokens: (c.usageBefore && c.usageAfter && c.usageBefore.conversation != null && c.usageAfter.conversation != null)
        ? c.usageBefore.conversation - c.usageAfter.conversation
        : null,
    };
  }
  const firstRaw = parsed.records[0]?.raw ?? null;
  const resolvedSessionId = sessionId ?? firstRaw?.sessionId ?? null;
  return {
    adapterVersion: ADAPTER_VERSION,
    sessionKey: resolvedSessionId ? shortHash(resolvedSessionId) : (filePath ? shortHash(filePath) : null),
    model,
    seqCount: parsed.totalLines,
    badLines: parsed.badLines,
    eventCount: events.length,
    compactions,
  };
}
