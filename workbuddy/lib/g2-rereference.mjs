/**
 * G2 re-reference outcome labeling for WorkBuddy transcripts (offline).
 *
 * All pre-plan timing signals come verbatim from lib/forget-timing.js
 * (computeForgetTiming / resourceKeyOfCall / keyAliases / normalizeText):
 * there is no second definition of readCount / lastReferencedSeq / gap.
 *
 * Outcome labels are measured strictly AFTER a compaction plan point
 * (planSeq = <cb_summary> seq), within (planSeq, horizonEnd), where horizonEnd
 * is the next compaction summary seq (or end of transcript). For every keyed
 * node shadowed by that compaction we ask: did the model have to re-point at
 * the same resource again after it was compacted away?
 *
 * Labels (all resource-key-level, string matching; no semantic judgement):
 *   reread     - Read tool call on the key, or read-style shell command
 *                (cat/type/head/tail/get-content/sed/less/more) containing it
 *   research   - Grep/Glob call whose arguments contain the key or basename
 *   rewrite    - Edit/Write call on the key (shows need, not a re-read)
 *   repoint    - any tool/call whose arguments contain the key or basename
 *   error      - incomplete tool/result linked to a repoint-matching call,
 *                or incomplete result text containing the key or basename
 *   correction - post-plan user message containing an explicit correction cue
 *                and the key or basename (weak, exploratory failure proxy)
 *
 * `needed` = reread || research || repoint (broad), `reuse` = reread || research
 * (narrow). Nothing here is wired into any gate; this is measurement only.
 */
import {
  computeForgetTiming,
  resourceKeyOfCall,
  keyAliases,
  normalizeText,
} from '../../lib/forget-timing.js';

export const READ_TOOLS = new Set(['Read']);
export const SEARCH_TOOLS = new Set(['Grep', 'Glob']);
export const WRITE_TOOLS = new Set(['Edit', 'Write']);
export const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
export const SHELL_READ_RE = /\b(?:cat|type|head|tail|get-content|sed|less|more)\b/i;
export const CORRECTION_RE = /(?:重读|重新读|再读|重查|重新查|忘了|丢失|不对|错了|不是这个|刚才|漏了)/;

export function flattenStrings(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) { for (const x of v) flattenStrings(x, out); }
  else if (v && typeof v === 'object') { for (const k of Object.keys(v)) flattenStrings(v[k], out); }
  return out;
}

export function parsedArgs(raw) {
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return null; }
}

/** Call descriptor with key + haystack, using lib/forget-timing.js semantics. */
export function describeCall(callEvent) {
  const args = callEvent?.data?.arguments;
  const parsed = parsedArgs(args);
  return {
    seq: callEvent.seq,
    callId: callEvent.data?.callId ?? null,
    name: callEvent.data?.name ?? null,
    key: resourceKeyOfCall(args, { cwd: callEvent.data?.cwd ?? null }),
    haystack: normalizeText(flattenStrings(parsed ?? args ?? '').join('\n')),
  };
}

export function aliasesOf(key) {
  return keyAliases(key);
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

function resultText(ev) {
  const o = ev?.data;
  if (o?.text != null) return String(o.text);
  if (o?.output != null) return resultText(o.output);
  if (o?.content != null) return resultText(o.content);
  return '';
}

/**
 * Compute post-plan outcome labels for every keyed shadowed node of one
 * compaction. `events` is the full normalized stream; `compaction` has
 * {planSeq, windowStart, shadowedSeqs}; `horizonEnd` is exclusive.
 *
 * Returns { planSeq, horizonEnd, horizonCalls, horizonResults,
 *   nodes: [{seq, type, key, readCount, lastReferencedSeq, gap, age,
 *            prePlanReferenced, reread, research, rewrite, repoint,
 *            error, correction, reuse, needed, firstOutcomeSeq,
 *            outcomeKinds}] }.
 */
export function labelCompactionG2({ events, compaction, horizonEnd = Infinity }) {
  const planSeq = compaction.planSeq;
  const pre = events.filter((e) => e.seq < planSeq);
  const timing = computeForgetTiming(pre, compaction.shadowedSeqs, { planSeq });
  const horizon = events.filter((e) => e.seq > planSeq && e.seq < horizonEnd);
  const calls = horizon.filter((e) => e.type === 'tool/call').map(describeCall);
  const results = horizon.filter((e) => e.type === 'tool/result').map((e) => ({
    seq: e.seq,
    callId: e.data?.toolCallId ?? null,
    status: e.data?.status ?? null,
    text: normalizeText(resultText(e)),
  }));
  const userTexts = horizon
    .filter((e) => e.type === 'user/message')
    .map((e) => ({ seq: e.seq, text: normalizeText(flattenStrings(e.data?.content ?? '').join('\n')) }));
  const callByCallId = new Map(calls.filter((c) => c.callId).map((c) => [c.callId, c]));

  const nodes = (timing?.perNode ?? [])
    .filter((p) => p.key != null)
    .map((p) => {
      if (!keyAliases(p.key).length) return null;
      const aliases = aliasesOf(p.key);
      let reread = false;
      let research = false;
      let rewrite = false;
      let repoint = false;
      let error = false;
      let correction = false;
      let firstOutcomeSeq = null;
      const outcomeKinds = [];
      const mark = (kind, seq) => {
        if (firstOutcomeSeq == null || seq < firstOutcomeSeq) firstOutcomeSeq = seq;
        if (!outcomeKinds.includes(kind)) outcomeKinds.push(kind);
      };
      for (const c of calls) {
        if (!callMatchesKey(c, aliases)) continue;
        repoint = true;
        mark('repoint', c.seq);
        if (isReadCall(c, aliases)) { reread = true; mark('reread', c.seq); }
        if (isSearchCall(c, aliases)) { research = true; mark('research', c.seq); }
        if (isWriteCall(c, aliases)) { rewrite = true; mark('rewrite', c.seq); }
      }
      for (const r of results) {
        if (r.status === 'completed') continue;
        const c = r.callId ? callByCallId.get(r.callId) : null;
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
      const reuse = reread || research;
      return {
        seq: p.seq,
        type: p.type,
        key: p.key,
        readCount: p.readCount,
        lastReferencedSeq: p.lastReferencedSeq,
        gap: p.lastReferencedSeq == null ? null : planSeq - p.lastReferencedSeq,
        age: planSeq - p.seq,
        prePlanReferenced: p.lastReferencedSeq != null,
        reread, research, rewrite, repoint, error, correction,
        reuse, needed: reuse || repoint,
        firstOutcomeSeq,
        outcomeKinds,
      };
    })
    .filter(Boolean);
  return {
    planSeq,
    horizonEnd: Number.isFinite(horizonEnd) ? horizonEnd : null,
    horizonCalls: calls.length,
    horizonResults: results.length,
    nodes,
  };
}

/** Mann-Whitney U AUC with ties = 0.5; returns null when a class is empty. */
export function auc(scores, labels) {
  const rows = [];
  for (let i = 0; i < scores.length; i += 1) {
    const s = scores[i];
    if (typeof s !== 'number' || !Number.isFinite(s)) continue;
    rows.push({ s, y: labels[i] ? 1 : 0 });
  }
  const pos = rows.filter((r) => r.y === 1);
  const neg = rows.filter((r) => r.y === 0);
  if (!pos.length || !neg.length) return null;
  let wins = 0;
  for (const p of pos) {
    for (const n of neg) {
      if (p.s > n.s) wins += 1;
      else if (p.s === n.s) wins += 0.5;
    }
  }
  return wins / (pos.length * neg.length);
}

export function signalStats(nodes, label = 'needed') {
  const pick = (n) => Boolean(n[label]);
  const pos = nodes.filter(pick);
  const neg = nodes.filter((n) => !pick(n));
  const med = (arr) => {
    if (!arr.length) return null;
    const s = [...arr].sort((a, b) => a - b);
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  };
  const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
  const r2 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
  return {
    label,
    n: nodes.length,
    positive: pos.length,
    negative: neg.length,
    baseRate: nodes.length ? r2(pos.length / nodes.length) : null,
    auc: {
      // Higher = hotter/more recent under the lib/forget-timing.js definition.
      // For gap/age smaller means closer to plan, so AUC is reported for
      // `recency = -gap` / `-age` to keep direction consistent (>0.5 = predictive).
      readCount: r2(auc(nodes.map((n) => n.readCount), nodes.map(pick))),
      recencyGap: r2(auc(nodes.map((n) => (n.gap == null ? Number.MIN_SAFE_INTEGER : -n.gap)), nodes.map(pick))),
      recencyAge: r2(auc(nodes.map((n) => -n.age), nodes.map(pick))),
      prePlanReferenced: r2(auc(nodes.map((n) => (n.prePlanReferenced ? 1 : 0)), nodes.map(pick))),
    },
    positiveMedian: {
      readCount: med(pos.map((n) => n.readCount)),
      gap: med(pos.map((n) => n.gap).filter((x) => x != null)),
      age: med(pos.map((n) => n.age)),
    },
    negativeMedian: {
      readCount: med(neg.map((n) => n.readCount)),
      gap: med(neg.map((n) => n.gap).filter((x) => x != null)),
      age: med(neg.map((n) => n.age)),
    },
    positiveMeanReadCount: r2(mean(pos.map((n) => n.readCount))),
    negativeMeanReadCount: r2(mean(neg.map((n) => n.readCount))),
  };
}

/**
 * Calibration (observation only, never wired into a gate): for each candidate
 * threshold, keep only nodes satisfying the rule and measure how much of the
 * post-compaction `needed` mass it captures, plus precision lift over base rate.
 */
export function thresholdTable(nodes, label = 'needed') {
  const total = nodes.length;
  const positives = nodes.filter((n) => Boolean(n[label])).length;
  const baseRate = total ? positives / total : 0;
  const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
  const evaluate = (name, keep) => {
    const kept = nodes.filter(keep);
    const hit = kept.filter((n) => Boolean(n[label])).length;
    return {
      threshold: name,
      kept: kept.length,
      keptShare: r3(total ? kept.length / total : 0),
      recalled: hit,
      precision: r3(kept.length ? hit / kept.length : 0),
      recall: r3(positives ? hit / positives : 0),
      lift: r3(baseRate && kept.length ? (hit / kept.length) / baseRate : 0),
      missed: positives - hit,
    };
  };
  return {
    label,
    total,
    positives,
    baseRate: r3(baseRate),
    gap: [2, 4, 6, 8, 12, 16, 24, 32, 48, 64, 128].map((t) => evaluate(`gap<=${t}`, (n) => n.gap != null && n.gap <= t)),
    readCount: [4, 8, 12, 20, 30].map((t) => evaluate(`readCount>=${t}`, (n) => n.readCount >= t)),
    baseline: [
      evaluate('any pre-plan ref (gap!=null)', (n) => n.gap != null),
      evaluate('ALL nodes', () => true),
    ],
  };
}
