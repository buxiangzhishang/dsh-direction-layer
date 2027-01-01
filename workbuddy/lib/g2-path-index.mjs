/**
 * Current-path pointer index for the cold fresh-needed set of the G2 tombstone
 * evaluation (wb-g2-tombstone §2/§4/§6: 350 cold nodes whose shadowed output
 * is not stale before planSeq, and which are still needed after compaction).
 *
 * Semantics — measurement/index layer only (no executor or gate changes):
 *   - Instead of a tombstone storing shadowed tool output as reclaimable
 *     content, the index stores ONLY canonical paths pointing at the CURRENT
 *     file state; a consumer must re-read / re-run via the pointer.
 *   - Pointer extraction is derived strictly from pre-plan call arguments via
 *     the single source of truth lib/forget-timing.js (resourceKeysOfCall,
 *     commandPathsOf, canonicalPath, keyAliases). No second key definition,
 *     no future events, and no readCount/lastReferencedSeq gating.
 *   - Cap/char constants come from lib/memory.js (TOMBSTONE_REF_CAP,
 *     TOMBSTONE_REF_MAX_CHARS) so budget comparisons use real DSH limits.
 */
import {
  canonicalPath,
  commandPathsOf,
  keyAliases,
  resourceKeysOfCall,
} from '../../lib/forget-timing.js';
import { TOMBSTONE_REF_CAP, TOMBSTONE_REF_MAX_CHARS } from '../../lib/memory.js';
import { callMatchesKey, describeCall } from './g2-rereference.mjs';
import { staleNodeSeqs } from './g2-tombstone.mjs';

export { TOMBSTONE_REF_CAP, TOMBSTONE_REF_MAX_CHARS };

export const INDEX_KIND = 'current-path-state';
/** A pointer names current file state, never cached shadowed output. */
export const POINTER_SEMANTICS = 'current-path-state: re-read now, no cached output';

function parsedArgs(raw) {
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return null; }
}

/**
 * Canonical current-path pointers of one tool/call's arguments.
 *   - file-style (Read/Edit/Grep/Write, apply_patch) : canonical file path
 *     (+ cwd-resolved absolute form when relative);
 *   - shell-style (Bash/PowerShell)                  : explicit file paths
 *     extracted from the command, never the command text itself.
 * Returns [] when the call has no path-addressable resource.
 */
export function currentPathPointers(argsRaw, { cwd = null } = {}) {
  const args = parsedArgs(argsRaw);
  if (!args || typeof args !== 'object') return [];
  const keys = resourceKeysOfCall(argsRaw, { cwd });
  if (!keys.length) return [];
  const out = [];
  const add = (p) => {
    const c = canonicalPath(p);
    if (c && c.length >= 6 && !out.includes(c)) out.push(c);
  };
  if (typeof args.command === 'string' && args.command.trim()) {
    for (const p of commandPathsOf(args.command, { cwd })) add(p);
    return out;
  }
  add(keys[0]);
  if (cwd && !/^(?:[a-z]:\/|\/)/.test(keys[0])) {
    for (const p of commandPathsOf(keys[0], { cwd })) add(p);
  }
  return out;
}

/** Map tool/result seq -> { pointers, cwd } from the paired tool/call event. */
export function pointersByResultSeq(events) {
  const calls = events.filter((e) => e.type === 'tool/call');
  const callByCallId = new Map(calls.filter((c) => c.data?.callId).map((c) => [c.data.callId, c]));
  const out = new Map();
  for (const e of events) {
    if (e.type !== 'tool/result') continue;
    const call = e.data?.toolCallId ? callByCallId.get(e.data.toolCallId) : null;
    out.set(e.seq, {
      pointers: call ? currentPathPointers(call.data?.arguments, { cwd: call.data?.cwd ?? null }) : [],
      cwd: call?.data?.cwd ?? null,
    });
  }
  return out;
}

const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
const sum = (rows, key) => rows.reduce((a, r) => a + (r[key] ?? 0), 0);
const quantile = (values, p) => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
};

/**
 * Build one cold-layer pointer index for a compaction. `batch` comes from
 * tombstoneBatch(); `events`/`compaction`/`g2`/`horizonEnd` are the same inputs.
 * Everything is derived from (seq <= planSeq) for index construction and
 * (planSeq, horizonEnd) for outcome/hit measurement. No raw keys or text are
 * needed by callers to obtain aggregate metrics.
 */
export function buildColdPointerIndex({ events, compaction, g2, horizonEnd, batch, origToolByResultSeq, resultCharsBySeq, ptrByResultSeq, sessionKey = null, model = null }) {
  const planSeq = compaction.planSeq;
  const stale = staleNodeSeqs({ events, nodes: g2.nodes, planSeq });
  const bySeq = new Map(g2.nodes.map((n) => [n.seq, n]));
  const horizonCalls = events
    .filter((e) => e.type === 'tool/call' && e.seq > planSeq && e.seq < horizonEnd)
    .map(describeCall);

  const coldFreshNodes = batch.nodes.filter((n) => n.freshNeeded && n.gap == null && !stale.has(n.seq));
  const entries = coldFreshNodes.map((n) => {
    const g2n = bySeq.get(n.seq);
    const ptr = ptrByResultSeq.get(n.seq)?.pointers ?? [];
    return {
      seq: n.seq,
      key: g2n?.key ?? null,
      keyKind: n.keyKind,
      origTool: n.origTool,
      chars: n.chars,
      pointers: ptr,
      hits: 0,
    };
  });

  // Deduplicated index entries: pointer -> cold node seqs that advertise it.
  const index = new Map();
  for (const e of entries) {
    for (const p of e.pointers) {
      const list = index.get(p) ?? [];
      if (!list.includes(e.seq)) list.push(e.seq);
      index.set(p, list);
    }
  }
  const pointerList = [...index.keys()];
  const pointerAliases = new Map(pointerList.map((p) => [p, keyAliases(p)]));

  // Demand calls (matching the cold node's original key) vs pointer-served calls.
  const demandCallSeqs = new Set();
  const pointerCallSeqs = new Set();
  const perEntryHits = new Map();
  for (const c of horizonCalls) {
    let demand = false;
    let pointerHit = false;
    for (const e of entries) {
      const aliases = e.key ? keyAliases(e.key) : [];
      if (aliases.length && callMatchesKey(c, aliases)) demand = true;
      if (e.pointers.some((p) => callMatchesKey(c, pointerAliases.get(p)))) {
        pointerHit = true;
        perEntryHits.set(e.seq, (perEntryHits.get(e.seq) ?? 0) + 1);
      }
    }
    if (demand) demandCallSeqs.add(c.seq);
    if (pointerHit) pointerCallSeqs.add(c.seq);
  }

  for (const e of entries) e.hits = perEntryHits.get(e.seq) ?? 0;
  const withPointer = entries.filter((e) => e.pointers.length > 0);
  const pointerRecalled = withPointer.filter((e) => e.hits > 0);
  const pointerChars = sum(pointerList.map((p) => ({ chars: p.length })), 'chars');
  const coldFreshChars = sum(entries, 'chars');
  const maxPointerChars = pointerList.length ? Math.max(...pointerList.map((p) => p.length)) : 0;
  const ptrsPerEntry = withPointer.length ? sum(withPointer.map((e) => ({ n: e.pointers.length })), 'n') / withPointer.length : 0;

  return {
    sessionKey,
    model,
    planSeq,
    horizonEnd: Number.isFinite(horizonEnd) ? horizonEnd : null,
    indexKind: INDEX_KIND,
    semantics: POINTER_SEMANTICS,
    coldFreshNodes: entries.length,
    nodesWithPointer: withPointer.length,
    nodesWithoutPointer: entries.length - withPointer.length,
    distinctPointers: pointerList.length,
    pointerChars,
    maxPointerChars,
    withinRefCap: pointerList.length <= TOMBSTONE_REF_CAP,
    withinMaxChars: maxPointerChars <= TOMBSTONE_REF_MAX_CHARS,
    avgPointersPerCoveredNode: r3(ptrsPerEntry),
    coldFreshChars,
    charsSavedRatio: coldFreshChars ? r3(Math.max(0, coldFreshChars - pointerChars) / coldFreshChars) : 0,
    demandCalls: demandCallSeqs.size,
    pointerMatchedCalls: pointerCallSeqs.size,
    pointerRecalledNodes: pointerRecalled.length,
    pointerRecallOfColdFresh: entries.length ? r3(pointerRecalled.length / entries.length) : 0,
    pointerRecallOfCovered: withPointer.length ? r3(pointerRecalled.length / withPointer.length) : 0,
    entries,
    pointerList,
  };
}

/** Aggregate cold pointer index metrics over all compactions. */
export function aggregateColdPointerIndex(indexes) {
  const allEntries = indexes.flatMap((i) => i.entries);
  const covered = allEntries.filter((e) => e.pointers.length > 0);
  const dp = indexes.map((i) => i.distinctPointers);
  const pc = indexes.map((i) => i.pointerChars);
  return {
    indexKind: INDEX_KIND,
    semantics: POINTER_SEMANTICS,
    batches: indexes.length,
    coldFreshNodes: sum(indexes, 'coldFreshNodes'),
    nodesWithPointer: sum(indexes, 'nodesWithPointer'),
    nodesWithoutPointer: sum(indexes, 'nodesWithoutPointer'),
    pointerCoverage: allEntries.length ? r3(covered.length / allEntries.length) : 0,
    coldFreshByKeyKind: Object.fromEntries(['path', 'command'].map((k) => [
      k,
      allEntries.filter((e) => e.keyKind === k).length,
    ])),
    coveredByKeyKind: Object.fromEntries(['path', 'command'].map((k) => [
      k,
      covered.filter((e) => e.keyKind === k).length,
    ])),
    distinctPointersTotal: sum(indexes, 'distinctPointers'),
    distinctPointersPerBatch: {
      p50: quantile(dp, 0.5), p75: quantile(dp, 0.75), p90: quantile(dp, 0.9), max: dp.length ? Math.max(...dp) : null,
    },
    batchesWithinRefCap: indexes.filter((i) => i.withinRefCap).length,
    batchesWithinMaxChars: indexes.filter((i) => i.withinMaxChars).length,
    pointerCharsTotal: sum(indexes, 'pointerChars'),
    pointerCharsPerBatch: {
      p50: quantile(pc, 0.5), p75: quantile(pc, 0.75), p90: quantile(pc, 0.9), max: pc.length ? Math.max(...pc) : null,
    },
    maxPointerChars: indexes.length ? Math.max(...indexes.map((i) => i.maxPointerChars)) : 0,
    coldFreshChars: sum(indexes, 'coldFreshChars'),
    charsSavedRatio: sum(indexes, 'coldFreshChars')
      ? r3(Math.max(0, sum(indexes, 'coldFreshChars') - sum(indexes, 'pointerChars')) / sum(indexes, 'coldFreshChars'))
      : 0,
    avgPointersPerCoveredNode: covered.length
      ? r3(sum(covered.map((e) => ({ n: e.pointers.length })), 'n') / covered.length)
      : 0,
    demandCalls: sum(indexes, 'demandCalls'),
    pointerMatchedCalls: sum(indexes, 'pointerMatchedCalls'),
    pointerCallMatchRate: sum(indexes, 'demandCalls')
      ? r3(sum(indexes, 'pointerMatchedCalls') / sum(indexes, 'demandCalls'))
      : 0,
    pointerRecalledNodes: sum(indexes, 'pointerRecalledNodes'),
    pointerRecallOfColdFresh: allEntries.length
      ? r3(sum(indexes, 'pointerRecalledNodes') / allEntries.length)
      : 0,
    pointerRecallOfCovered: covered.length
      ? r3(covered.filter((e) => (e.hits ?? 0) > 0).length / covered.length)
      : 0,
    refCap: TOMBSTONE_REF_CAP,
    refMaxChars: TOMBSTONE_REF_MAX_CHARS,
  };
}
