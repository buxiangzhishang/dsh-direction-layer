/**
 * Shared replay + recalibration core for the G1 forget-gate offline audit
 * (docs/PHASE2-SHARED-AMORTIZATION-GATE.md §8).
 *
 * Used by:
 *   - experiments/ab/recompute-forget-gate.mjs   (full 88-run recalibration)
 *   - experiments/ab/snapshot-forget-gate-fixtures.mjs (golden fixture export)
 *   - test/forget-gate-calibration.test.mjs      (C-A / C-B regression test)
 *
 * The module is pure: it never touches the network and only reads the run
 * directory in `loadRunDir` (events.jsonl + direction/sessions/*.jsonl).
 *
 * Reconstructed quantities (never logged at runtime by the Phase-1 engine):
 *   releaseTokens      = ceil(max(0, shadowedChars - tombstoneChars) / 4)
 *   cacheRewriteTokens = ceil(rewriteChars / 4), where
 *                        rewriteChars = sum of nodeChars over the plan-time
 *                        surface from the tombstone start node to surface tail
 *                        (draft-literal calibration A) and, for the
 *                        prune-consistent calibration B,
 *                        rewriteChars = tombstoneChars + sum(tail after endIdx).
 *
 * nodeChars mirrors lib/context.js#nodeChars exactly:
 *   deriveEventMessage(event) -> JSON.stringify(message).length, with
 *   fallback JSON.stringify(event.data ?? {}).length.
 *
 * Surface replay mirrors dsh-session foldSurface: an event with surfaceOp
 * 'append' joins the tail; surfaceOp {op:'replace',startSeq,endSeq} removes
 * the nodes whose seq lies in [startSeq,endSeq] and inserts the new node at
 * the first removed position; events without surfaceOp are log-only.
 *
 * Calibration checks:
 *   C-A  sum(nodeChars) over the audit's shadowed seqs == detail.shadowedChars
 *   C-B  prune reSendChars (lib/prune.js sizing) reproduces the recorded
 *        cacheRewriteTokens of every context/prune audit
 *   C-C  round(cum[startIdx]/4) == audit cache.startTokenOffset
 *
 * Timing signals (G1 follow-up, §8.2), strictly pre-plan (observable at
 * decision time, no look-ahead):
 *   readCount(node)         = #{assistant/message seq in (nodeSeq, planSeq)}
 *                             i.e. how many model steps saw the node before
 *                             it was forgotten; span-level readCount = max.
 *   lastReferencedSeq(node) = latest seq in (nodeSeq, planSeq) of a later
 *                             tool/call args or visible message text that
 *                             re-points at the node's resource key (normalized
 *                             file path / basename / command, >= 6 chars);
 *                             tool/result nodes only, null when never referenced.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { computeForgetTiming } from '../../../lib/forget-timing.js';

// ---------------------------------------------------------------------------
// parsing
// ---------------------------------------------------------------------------
export function parseEventsJsonl(text) {
  const events = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let rec;
    try { rec = JSON.parse(t); } catch { continue; }
    const e = rec.event ?? rec;
    if (e && typeof e.seq === 'number') events.push(e);
  }
  events.sort((a, b) => a.seq - b.seq);
  return events;
}

export function parseAuditJsonlTexts(texts) {
  const out = [];
  for (const text of texts) {
    for (const line of text.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      let rec;
      try { rec = JSON.parse(t); } catch { continue; }
      if (rec && typeof rec.type === 'string') out.push(rec);
    }
  }
  return out;
}

export function loadEvents(runDir) {
  return parseEventsJsonl(readFileSync(join(runDir, 'events.jsonl'), 'utf8'));
}

export function loadAudit(runDir) {
  const dir = join(runDir, 'direction', 'sessions');
  if (!existsSync(dir)) return [];
  const texts = readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
    .map((f) => readFileSync(join(dir, f), 'utf8'));
  return parseAuditJsonlTexts(texts);
}

export function loadRunDir(runDir) {
  return { events: loadEvents(runDir), audit: loadAudit(runDir) };
}

// ---------------------------------------------------------------------------
// deriveEventMessage + nodeChars (mirror of dsh-session / lib/context.js)
// ---------------------------------------------------------------------------
export function deriveEventMessage(event) {
  if (!event) return null;
  switch (event.type) {
    case 'user/message': return event.data ?? null;
    case 'system/message':
    case 'developer/message':
    case 'assistant/message': {
      const m = event.data?.message;
      if (!m || !Array.isArray(m.content) || m.content.length === 0) return null;
      return m;
    }
    case 'tool/result': return event.data?.message ?? null;
    default: return null;
  }
}

export function nodeCharsOf(event) {
  const message = deriveEventMessage(event);
  try {
    return message ? JSON.stringify(message).length : JSON.stringify(event?.data ?? {}).length;
  } catch {
    return 0;
  }
}

// lib/prune.js#resultPayload text sizing (used only for calibration C-B)
export function resultPayload(event) {
  if (!event || event.type !== 'tool/result') return null;
  const d = event.data ?? {};
  const message = d.message ?? d;
  const rawContent = message?.content ?? d.content ?? d.output ?? d.text ?? '';
  let text;
  if (typeof rawContent === 'string') text = rawContent;
  else if (Array.isArray(rawContent)) text = rawContent.map((b) => (b?.type === 'text' ? String(b.text ?? '') : '')).join('\n');
  else text = JSON.stringify(rawContent ?? '');
  return text;
}

// ---------------------------------------------------------------------------
// surface replay
// ---------------------------------------------------------------------------
export function replaySurface(events) {
  // snapshots[seq] = surface node list just BEFORE event seq is applied
  const snapshots = new Map();
  let surface = [];
  for (const e of events) {
    snapshots.set(e.seq, surface.slice());
    const op = e.surfaceOp;
    if (op === 'append') {
      surface.push(e.seq);
    } else if (op && typeof op === 'object' && op.op === 'replace') {
      const inRange = (s) => s >= op.startSeq && s <= op.endSeq;
      const first = surface.findIndex(inRange);
      if (first < 0) {
        // replacement target already gone: no-op on node identity
        continue;
      }
      const kept = surface.filter((s) => !inRange(s));
      const before = surface.slice(0, first).filter((s) => !inRange(s)).length;
      kept.splice(before, 0, e.seq);
      surface = kept;
    }
  }
  snapshots.set(Number.POSITIVE_INFINITY, surface);
  return snapshots;
}

// ---------------------------------------------------------------------------
// per-run recomputation (pure)
// ---------------------------------------------------------------------------
export function analyzeRecords({ runId, events, audit }) {
  const res = {
    runId,
    arm: runId.match(/-(B|P|F|PF)-\d+$/)?.[1] ?? '?',
    task: runId.match(/-(T-\d{3})-/)?.[1] ?? '?',
    forget: [],
    prune: [],
    calibrations: { cA_ok: 0, cA_bad: 0, cB_ok: 0, cB_bad: 0, cC_ok: 0, cC_bad: 0 },
    errors: [],
  };

  events = [...events].sort((a, b) => a.seq - b.seq);
  const bySeq = new Map(events.map((e) => [e.seq, e]));
  const snapshots = replaySurface(events);
  const charsCache = new Map();
  const charsOf = (seq) => {
    if (!charsCache.has(seq)) charsCache.set(seq, nodeCharsOf(bySeq.get(seq)));
    return charsCache.get(seq);
  };

  // ---- prune calibration (C-B) ------------------------------------------
  const pruneEvents = events.filter((e) => e.type === 'compaction/prune');
  for (const rec of audit) {
    if (rec.type !== 'context/prune') continue;
    const detail = rec.detail ?? {};
    const pruned = detail.pruned ?? [];
    if (!pruned.length || detail.cacheRewriteTokens == null) continue;
    const seqs = pruned.map((p) => p.seq).sort((a, b) => a - b);
    const first = seqs[0];
    // locate the prune event whose shadowed seq is `first`
    const anchor = pruneEvents.find((e) => (e.data?.shadowedSeqs ?? [e.data?.shadowedRange?.start]).includes(first));
    if (!anchor) continue;
    const planSurface = snapshots.get(anchor.seq) ?? [];
    const prunedSet = new Set(seqs);
    let reSend = 0;
    let started = false;
    for (const seq of planSurface) {
      if (seq === first) started = true;
      if (!started) continue;
      const ev = bySeq.get(seq);
      const text = resultPayload(ev);
      if (text !== null && prunedSet.has(seq)) continue;
      reSend += text !== null ? text.length : JSON.stringify(ev?.data ?? {}).length;
    }
    // replacements: use recorded charsAfter (replacement text length)
    for (const p of pruned) reSend += p.charsAfter ?? 0;
    const tokens = Math.ceil(reSend / 4);
    const ok = tokens === detail.cacheRewriteTokens;
    res.calibrations[ok ? 'cB_ok' : 'cB_bad'] += 1;
    res.prune.push({
      auditSeq: rec.seq,
      at: detail.at ?? null,
      planSurfaceLen: planSurface.length,
      reSendChars: reSend,
      tokens,
      recorded: detail.cacheRewriteTokens,
      ok,
    });
  }

  // ---- forget recomputation ---------------------------------------------
  const compactionStarts = new Map();
  for (const e of events) {
    if (e.type === 'compaction/start' && e.data?.compactionId) compactionStarts.set(e.data.compactionId, e.seq);
  }
  const forgetAudits = audit.filter((r) => r.type === 'context/forget');
  for (const rec of forgetAudits) {
    const detail = rec.detail ?? {};
    const compactionId = detail.compactionId;
    const startEventSeq = compactionId != null ? compactionStarts.get(compactionId) : undefined;
    if (startEventSeq == null) { res.errors.push(`forget audit seq=${rec.seq}: no compaction/start for ${compactionId}`); continue; }
    const planSurface = snapshots.get(startEventSeq) ?? [];
    // audit detail lists only the count + boundary seqs; the shadowed seq list
    // lives on the compaction/summary event of the same compactionId
    const summaryEvent = events.find((e) => e.type === 'compaction/summary' && e.data?.compactionId === compactionId);
    const shadowedSeqs = summaryEvent?.data?.shadowedSeqs ?? [];
    const startSeq = detail.phase?.completed_start_seq ?? shadowedSeqs[0];
    const endSeq = detail.phase?.completed_end_seq ?? shadowedSeqs[shadowedSeqs.length - 1];

    const startIdx = planSurface.indexOf(startSeq);
    const endIdx = planSurface.indexOf(endSeq);
    if (startIdx < 0 || endIdx < 0) {
      res.errors.push(`forget audit seq=${rec.seq}: start/end not on surface (${startSeq}/${endSeq})`);
      continue;
    }
    const slice = planSurface.slice(startIdx, endIdx + 1);
    const contiguous = shadowedSeqs.length === 0
      || (slice.length === shadowedSeqs.length && slice.every((s, i) => s === shadowedSeqs[i]));
    // rewrite: start node -> surface tail at plan time
    let rewriteChars = 0;
    for (let i = startIdx; i < planSurface.length; i += 1) rewriteChars += charsOf(planSurface[i]);
    let cumBefore = 0;
    for (let i = 0; i < startIdx; i += 1) cumBefore += charsOf(planSurface[i]);
    const shadowedComputed = slice.reduce((a, s) => a + charsOf(s), 0);
    const shadowedChars = detail.shadowedChars ?? shadowedComputed;

    const cAok = shadowedComputed === shadowedChars;
    res.calibrations[cAok ? 'cA_ok' : 'cA_bad'] += 1;

    // tombstone replacement text = the checkpoint node that replaced the range
    const checkpoint = events.find((e) => e.type === 'user/message' && e.surfaceOp && typeof e.surfaceOp === 'object'
      && e.surfaceOp.startSeq === startSeq && e.surfaceOp.endSeq === endSeq);
    let tombstoneChars = 0;
    if (checkpoint && Array.isArray(checkpoint.data?.content)) {
      tombstoneChars = checkpoint.data.content.reduce((a, b) => a + (b?.type === 'text' ? String(b.text ?? '').length : 0), 0);
    }

    const releaseChars = Math.max(0, shadowedChars - tombstoneChars);
    const releaseTokens = Math.ceil(releaseChars / 4);
    const rewriteTokens = Math.ceil(rewriteChars / 4);
    const ratio = rewriteTokens > 0 ? releaseTokens / rewriteTokens : null;
    const tailChars = rewriteChars - shadowedComputed;
    const consistentRewriteChars = tombstoneChars + tailChars;
    const consistentRewriteTokens = Math.ceil(consistentRewriteChars / 4);
    const consistentRatio = consistentRewriteTokens > 0 ? releaseTokens / consistentRewriteTokens : null;

    const cCok = detail.cache?.startTokenOffset != null
      ? Math.round(cumBefore / 4) === detail.cache.startTokenOffset
      : null;
    if (cCok === true) res.calibrations.cC_ok += 1;
    else if (cCok === false) res.calibrations.cC_bad += 1;

    // ---- timing signals over the shadowed span ---------------------------
    const timing = computeForgetTiming(events, slice, { planSeq: startEventSeq });
    const readMax = timing ? timing.readCount.max : 0;
    const lastReferencedSeq = timing ? timing.lastReferencedSeq : null;

    res.forget.push({
      auditSeq: rec.seq,
      at: detail.at ?? rec.at ?? null,
      mode: detail.mode ?? null,
      trigger: detail.trigger ?? null,
      startSeq, endSeq,
      shadowedNodes: slice.length,
      shadowedChars, shadowedComputed,
      tombstoneChars,
      releaseChars, releaseTokens,
      rewriteChars, rewriteTokens,
      tailNodes: planSurface.length - (endIdx + 1),
      surfaceNodesAtPlan: planSurface.length,
      ratio,
      pass: { f1: releaseTokens >= rewriteTokens, f15: releaseTokens >= 1.5 * rewriteTokens, f2: releaseTokens >= 2 * rewriteTokens },
      contiguous, cAok, cCok,
      cumBeforeTokens: Math.round(cumBefore / 4),
      recordedStartTokenOffset: detail.cache?.startTokenOffset ?? null,
      checkpointSeq: checkpoint?.seq ?? null,
      compactionId,
      // prune-consistent rewrite: what is actually re-sent after the tombstone
      // (tombstone text + retained tail nodes after endIdx), mirroring
      // lib/prune.js#reSendChars which skips shadowed originals.
      tailChars,
      consistentRewriteChars,
      consistentRewriteTokens,
      consistentRatio,
      // timing signals (G1 follow-up): span-level hotness at plan time.
      // readCount = max readCount over shadowed nodes (hottest node in the batch);
      // lastReferencedSeq = latest pre-plan reference among shadowed nodes, or null.
      readCount: readMax,
      lastReferencedSeq,
      timing,
    });
  }
  return res;
}
