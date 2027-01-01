/**
 * Pre-plan timing signals for direction-layer forgetting (G1 follow-up,
 * docs/PHASE2-SHARED-AMORTIZATION-GATE.md §8.2).
 *
 * Pure, dependency-free, and shared verbatim by:
 *   - the runtime forget audit (index.js performForget -> context/forget
 *     detail.readCount / detail.lastReferencedSeq / detail.timing), via
 *     forgetTimingForSession();
 *   - the offline replay (experiments/ab/lib/forget-gate-replay.mjs), via
 *     computeForgetTiming() on the recorded events.jsonl stream.
 *
 * Definition (observable at decision time, strictly pre-plan, no look-ahead):
 *   readCount(node, planSeq) = number of assistant/message steps with seq in
 *       (nodeSeq, planSeq). Every model step reads the whole surface once, so
 *       this counts how many times the model saw the node before forgetting.
 *   lastReferencedSeq(node, planSeq) = largest seq in (nodeSeq, planSeq) of a
 *       later tool/call, or visible assistant/user text, that re-points at the
 *       node's resource keys (normalized file path, path basename, shell command
 *       plus the file paths that command operates on, or apply_patch target;
 *       keys shorter than 6 chars do not participate).
 *       Only tool/result nodes carry a key (inherited through toolCallId);
 *       other node types always report null.
 * Both look strictly backwards from the plan point. Span-level readCount is
 * the hottest shadowed node; span-level lastReferencedSeq is the latest
 * reference among shadowed nodes (null when none).
 */

function safeJsonParse(v) {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return null; }
}

function flattenStrings(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) { for (const x of v) flattenStrings(x, out); }
  else if (v && typeof v === 'object') { for (const k of Object.keys(v)) flattenStrings(v[k], out); }
  return out;
}

/** Lower-case + forward slashes so Windows paths and commands compare stably. */
export function normalizeText(s) {
  return String(s ?? '').replace(/\\\\/g, '/').replace(/\\/g, '/').toLowerCase();
}

/** Separator for the composite shell resource key (command + operated paths). */
export const RESOURCE_KEY_DELIM = '\u0001';

/** Canonicalize a path: lower-case, forward slashes, Git Bash /c/ -> c:/. */
export function canonicalPath(s) {
  let p = normalizeText(s).replace(/^"|"$/g, '').trim();
  const m = p.match(/^\/([a-z])\/(.*)$/);
  if (m) p = `${m[1]}:/${m[2]}`;
  return p;
}

const FILE_EXT_RE = /\.(?:md|jsonl|json|mjs|cjs|js|tsx|ts|jsx|pyw|py|yml|yaml|toml|txt|tsv|csv|html|htm|css|scss|sh|bash|ps1|cmd|bat|sqlite3|sqlite|db|sql|log|gz|zip|tar|pdf|xlsx|xls|docx|doc|pptx|png|jpe?g|gif|svg|ico|ini|cfg|conf|lock|env|ipynb|vtt|srt|clean|miora)$/i;
// /tmp/<file> is a real temporary file that later commands can reference;
// only device/system pseudo-directories are excluded.
const PSEUDO_PATH_RE = /^(?:\/dev\/|\/proc\/|\/sys\/|\/usr\/bin\/|\/bin\/)/;
const TOKEN_RE = /"([^"]+)"|'([^']+)'|([^\s"'<>|;&()]+)/g;
// A path-like alias must not contain shell syntax, whitespace or variables;
// this is what separates a real path basename from a command-tail fragment.
const SHELL_SYNTAX_RE = /[\s|;&<>()$`"*?[\]{}]/;

/** Collapse "." and ".." segments of a relative path against a POSIX cwd. */
function resolveAgainstCwd(rel, cwd) {
  const base = canonicalPath(cwd ?? '').replace(/\/+$/, '');
  if (!base) return null;
  const stack = base.split('/').filter(Boolean);
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') stack.pop();
    else stack.push(seg);
  }
  return stack.join('/');
}

/**
 * Extract explicit file paths named inside a shell command, using only the
 * call's own arguments (and optional cwd) — never future events. Both raw
 * normalized tokens and cwd-resolved absolute paths are returned so a later
 * call using either form matches the same node.
 */
export function commandPathsOf(command, { cwd = null } = {}) {
  const norm = normalizeText(command).replace(/https?:\/\/[^\s"'<>|;&]+/g, ' ');
  const out = [];
  const add = (p) => {
    if (p && p.length >= 6 && !out.includes(p)) out.push(p);
  };
  const consider = (raw) => {
    const token = String(raw ?? '').replace(/[",;:)\]}]+$/, '').trim();
    if (!token || token.length < 6) return;
    if (/[$\x60*?[\]{}<>()]/.test(token)) return;
    if (PSEUDO_PATH_RE.test(token)) return;
    if (!FILE_EXT_RE.test(token)) return;
    const p = canonicalPath(token);
    if (!FILE_EXT_RE.test(p)) return;
    add(p);
    if (cwd && !/^(?:[a-z]:\/|\/)/.test(p)) {
      const abs = resolveAgainstCwd(p, cwd);
      if (abs) add(abs);
    }
  };
  for (const m of norm.matchAll(TOKEN_RE)) consider(m[1] ?? m[2] ?? m[3]);
  // Paths prefixed by a shell variable, e.g. "$SK/scripts/quant_guard.py"
  // or "$d/summary.json": the variable name is call-local, the relative
  // path suffix is stable and can be matched by later calls.
  const varStripped = norm.replace(/\$[A-Za-z_][A-Za-z0-9_]*\//g, '');
  if (varStripped !== norm) {
    for (const m of varStripped.matchAll(TOKEN_RE)) consider(m[1] ?? m[2] ?? m[3]);
  }
  // Nested single/double quotes inside a larger quoted argument (e.g. -e "read('a.py')").
  for (const m of norm.matchAll(/['"]([^'"]+\.[a-z0-9]{1,8})['"]/g)) consider(m[1]);
  return out;
}

/**
 * Resource keys of a tool/call: the identities of the things the call touches.
 *   read/write/edit style : file_path | path | target_file | file (path-normalized)
 *   shell style            : normalized command + file paths named in the command
 *   apply_patch style      : first "*** Add|Update|Delete File: X" target
 * Returns [] for calls with no stable resource (direction_*, memory tools, ...).
 */
export function resourceKeysOfCall(argsRaw, { cwd = null } = {}) {
  const args = safeJsonParse(argsRaw);
  if (!args || typeof args !== 'object') return [];
  const pick = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const file = pick(args.file_path) ?? pick(args.path) ?? pick(args.target_file) ?? pick(args.file);
  if (file) {
    const p = canonicalPath(file);
    return p ? [p] : [];
  }
  const command = pick(args.command);
  if (command) {
    const norm = normalizeText(command);
    return [norm, ...commandPathsOf(command, { cwd })];
  }
  if (typeof args.input === 'string') {
    const m = args.input.match(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/m);
    if (m && m[1].trim()) {
      const p = canonicalPath(m[1].trim());
      return p ? [p] : [];
    }
  }
  return [];
}

/** Composite key string (single-string API compatible with callers). */
export function resourceKeyOfCall(argsRaw, opts) {
  const keys = resourceKeysOfCall(argsRaw, opts);
  return keys.length ? keys.join(RESOURCE_KEY_DELIM) : null;
}

/**
 * Match aliases for a resource key: each key in the composite plus, for paths,
 * the file basename (so a later assistant message that mentions "rules.json"
 * counts as a reference to the call that read that file). Keys shorter than
 * 6 chars are ignored as too collidable to be evidence.
 */
export function keyAliases(key) {
  if (!key) return [];
  const parts = String(key).split(RESOURCE_KEY_DELIM);
  const isComposite = parts.length > 1;
  const out = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (part.length < 6 || out.includes(part)) continue;
    out.push(part);
    // parts[0] of a composite key is the whole shell command: taking its
    // "last slash tail" produced pseudo-aliases like "null | head". Only
    // genuine path keys (standalone or extracted path parts) get a basename.
    if (isComposite && i === 0) continue;
    if (SHELL_SYNTAX_RE.test(part) || /^https?:\/\//.test(part)) continue;
    const slash = part.lastIndexOf('/');
    if (slash >= 0) {
      const base = part.slice(slash + 1);
      if (base.length >= 6 && base !== part && !out.includes(base)) out.push(base);
    }
  }
  return out;
}

function messageTextOf(event) {
  if (!event) return '';
  const content = event.type === 'assistant/message'
    ? event.data?.message?.content
    : (event.data?.content ?? event.data?.message?.content);
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  // Only visible text blocks count; reasoning/thinking blocks are internal.
  return content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
}

function median(sorted) {
  if (!sorted.length) return 0;
  return sorted.length % 2
    ? sorted[(sorted.length - 1) / 2]
    : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
}

/**
 * Compute timing signals for one forget batch.
 *
 * @param {Array<object>} events  full or pre-plan event stream (objects with
 *   {seq, type, data}); anything with seq >= planSeq is ignored.
 * @param {number[]} shadowedSeqs node seqs in the forget batch (surface order).
 * @param {{planSeq:number}} opts planSeq is the plan point (the seq of the
 *   compaction/start event that opens the forget transaction).
 * @returns {null | {
 *   planSeq:number,
 *   readCount:{min:number,median:number,max:number},
 *   referencedNodes:number,
 *   lastReferencedSeq:number|null,
 *   lastReferencedGap:number|null,
 *   perNode:Array<{seq:number,type:string|null,key:string|null,readCount:number,lastReferencedSeq:number|null}>
 * }}
 */
export function computeForgetTiming(events, shadowedSeqs, { planSeq } = {}) {
  if (planSeq == null) return null;
  const plan = Number(planSeq);
  if (!Number.isFinite(plan)) return null;
  const pre = (Array.isArray(events) ? events : [])
    .filter((e) => e && Number.isFinite(Number(e.seq)) && Number(e.seq) < plan)
    .map((e) => (typeof e.seq === 'number' ? e : { ...e, seq: Number(e.seq) }))
    .sort((a, b) => a.seq - b.seq);
  const bySeq = new Map(pre.map((e) => [e.seq, e]));

  const assistantSeqs = pre.filter((e) => e.type === 'assistant/message').map((e) => e.seq);
  const toolCalls = pre.filter((e) => e.type === 'tool/call').map((e) => {
    const args = e.data?.arguments;
    const parsed = safeJsonParse(args);
    return {
      seq: e.seq,
      callId: e.data?.callId ?? null,
      key: resourceKeyOfCall(args, { cwd: e.data?.cwd ?? null }),
      haystack: normalizeText(flattenStrings(parsed ?? args ?? '').join('\n')),
    };
  });
  const callByCallId = new Map(toolCalls.filter((c) => c.callId).map((c) => [c.callId, c]));
  const nodeKeyBySeq = new Map();
  for (const e of pre) {
    if (e.type !== 'tool/result') continue;
    const id = e.data?.message?.toolCallId ?? e.data?.toolCallId ?? null;
    const call = id ? callByCallId.get(id) : null;
    if (call && call.key) nodeKeyBySeq.set(e.seq, call.key);
  }
  const textEvents = pre
    .filter((e) => e.type === 'assistant/message' || e.type === 'user/message')
    .map((e) => ({ seq: e.seq, haystack: normalizeText(messageTextOf(e)) }));

  const nodeTiming = (seq) => {
    let readCount = 0;
    for (const s of assistantSeqs) if (s > seq) readCount += 1;
    const key = nodeKeyBySeq.get(seq) ?? null;
    let lastReferencedSeq = null;
    if (key) {
      const aliases = keyAliases(key);
      if (aliases.length) {
        for (const c of toolCalls) {
          if (c.seq <= seq) continue;
          if (aliases.some((a) => c.haystack.includes(a))) lastReferencedSeq = Math.max(lastReferencedSeq ?? 0, c.seq);
        }
        for (const t of textEvents) {
          if (t.seq <= seq) continue;
          if (aliases.some((a) => t.haystack.includes(a))) lastReferencedSeq = Math.max(lastReferencedSeq ?? 0, t.seq);
        }
      }
    }
    return { readCount, key, lastReferencedSeq };
  };

  const perNode = (Array.isArray(shadowedSeqs) ? shadowedSeqs : []).map((rawSeq) => {
    const seq = Number(rawSeq);
    const t = nodeTiming(seq);
    return {
      seq,
      type: bySeq.get(seq)?.type ?? null,
      key: t.key,
      readCount: t.readCount,
      lastReferencedSeq: t.lastReferencedSeq,
    };
  });
  const readSorted = perNode.map((p) => p.readCount).sort((a, b) => a - b);
  const readMin = readSorted.length ? readSorted[0] : 0;
  const readMax = readSorted.length ? readSorted[readSorted.length - 1] : 0;
  const readMedian = median(readSorted);
  const referenced = perNode.filter((p) => p.lastReferencedSeq != null);
  const lastReferencedSeq = referenced.length
    ? Math.max(...referenced.map((p) => p.lastReferencedSeq))
    : null;
  return {
    planSeq: plan,
    readCount: { min: readMin, median: readMedian, max: readMax },
    referencedNodes: referenced.length,
    lastReferencedSeq,
    lastReferencedGap: lastReferencedSeq == null ? null : plan - lastReferencedSeq,
    perNode,
  };
}

/**
 * Read events [0, beforeSeq) from a live DSH session (eventAt(i) random
 * access). Returns null when the session does not expose the event log.
 */
export function collectSessionEvents(session, { beforeSeq = null } = {}) {
  if (!session || typeof session.eventAt !== 'function') return null;
  const total = Number(session.seq);
  if (!Number.isSafeInteger(total) || total < 0) return null;
  const limit = beforeSeq == null
    ? total
    : Math.min(total, Math.max(0, Number(beforeSeq)));
  if (!Number.isSafeInteger(limit)) return null;
  const events = [];
  for (let i = 0; i < limit; i += 1) {
    let ev;
    try { ev = session.eventAt(i); } catch { continue; }
    if (!ev || typeof ev !== 'object') continue;
    events.push(typeof ev.seq === 'number' ? ev : { ...ev, seq: i });
  }
  return events;
}

/**
 * Runtime entry point: timing signals for one executed forget batch, computed
 * against the session log up to (but excluding) the plan point. `planSeq` is
 * the seq of the compaction/start event of this transaction, matching the
 * offline replay's planSeq exactly.
 */
export function forgetTimingForSession(session, shadowedSeqs, { planSeq } = {}) {
  const events = collectSessionEvents(session, { beforeSeq: planSeq });
  if (!events) return null;
  return computeForgetTiming(events, shadowedSeqs, { planSeq });
}
