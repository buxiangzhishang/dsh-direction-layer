#!/usr/bin/env node
/**
 * G1 offline recalibration (docs/PHASE2-SHARED-AMORTIZATION-GATE.md §8):
 * replay the 88 valid H1 runs' event logs to reconstruct, for every forget
 * audit record, the Phase-2 gate inputs that were never logged at runtime:
 *
 *   releaseTokens      = ceil(max(0, shadowedChars - tombstoneChars) / 4)
 *   cacheRewriteTokens = ceil(rewriteChars / 4),  rewriteChars = sum of
 *                        nodeChars over the plan-time surface from the
 *                        tombstone start node to the surface tail.
 *
 * nodeChars mirrors lib/context.js#nodeChars exactly:
 *   deriveEventMessage(event) -> JSON.stringify(message).length, with
 *   fallback JSON.stringify(event.data).length. (user/message -> data,
 *   system/developer/assistant -> data.message (null when content empty),
 *   tool/result -> data.message.)
 *
 * Surface replay mirrors dsh-session foldSurface: an event with
 * surfaceOp 'append' joins the tail; surfaceOp {op:'replace',startSeq,endSeq}
 * removes the nodes whose seq lies in [startSeq,endSeq] and inserts the new
 * node at the first removed position; events without surfaceOp are log-only.
 *
 * Two calibrations are reported so the reconstruction is not taken on faith:
 *   C-A  sum(nodeChars) over the audit's shadowed seqs == shadowedChars
 *   C-B  prune reSendChars (lib/prune.js sizing) reproduces the recorded
 *        cacheRewriteTokens of every context/prune audit
 *   C-C  round(cum[startIdx]/4) == audit cache.startTokenOffset
 *
 * Usage:
 *   node experiments/ab/recompute-forget-gate.mjs [--json=out.json]
 *        [--md=out.md] [--quiet]
 */
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const RESULTS = join(HERE, 'results');
const RAW = join(RESULTS, 'raw');

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)(?:=(.*))?$/);
  return m ? [m[1], m[2] ?? true] : [a, true];
}));

// ---------------------------------------------------------------------------
// audit + event loading
// ---------------------------------------------------------------------------
function loadEvents(runDir) {
  const p = join(runDir, 'events.jsonl');
  const events = [];
  const raw = readFileSync(p, 'utf8').split('\n');
  for (const line of raw) {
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

function loadAudit(runDir) {
  const dir = join(runDir, 'direction', 'sessions');
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.jsonl')) continue;
    for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
      const t = line.trim();
      if (!t) continue;
      let rec;
      try { rec = JSON.parse(t); } catch { continue; }
      if (rec && typeof rec.type === 'string') out.push(rec);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// deriveEventMessage + nodeChars (mirror of dsh-session / lib/context.js)
// ---------------------------------------------------------------------------
function deriveEventMessage(event) {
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

function nodeCharsOf(event) {
  const message = deriveEventMessage(event);
  try {
    return message ? JSON.stringify(message).length : JSON.stringify(event.data ?? {}).length;
  } catch {
    return 0;
  }
}

// lib/prune.js#resultPayload text sizing (used only for calibration C-B)
function resultPayload(event) {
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
function replaySurface(events) {
  // snapshots[seq] = surface node list just BEFORE event seq is applied
  // store lazily: we only need it for a handful of seqs, so build a full map
  // of seq -> surface copy references. Copy cost is fine for ~500 events.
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
// per-run recomputation
// ---------------------------------------------------------------------------
function collectRunIds() {
  const ids = [];
  for (const f of readdirSync(RESULTS)) {
    if (!/^h1-3arm-(120k-t0\d\d|120k-t01\d|200k-dep)-summary\.json$/.test(f)) continue;
    const d = JSON.parse(readFileSync(join(RESULTS, f), 'utf8'));
    for (const r of d.runs ?? []) {
      if (r.status === 'completed') ids.push(r.runId);
    }
  }
  return [...new Set(ids)];
}

function analyzeRun(runId) {
  const runDir = join(RAW, runId);
  const res = {
    runId,
    arm: runId.match(/-(B|P|F|PF)-\d+$/)?.[1] ?? '?',
    task: runId.match(/-(T-\d{3})-/)?.[1] ?? '?',
    forget: [],
    prune: [],
    calibrations: { cA_ok: 0, cA_bad: 0, cB_ok: 0, cB_bad: 0, cC_ok: 0, cC_bad: 0 },
    errors: [],
  };
  if (!existsSync(join(runDir, 'events.jsonl'))) { res.errors.push('no events.jsonl'); return res; }
  let events, audit;
  try { events = loadEvents(runDir); audit = loadAudit(runDir); }
  catch (err) { res.errors.push(String(err?.message ?? err)); return res; }

  const bySeq = new Map(events.map((e) => [e.seq, e]));
  const snapshots = replaySurface(events);
  const charsCache = new Map();
  const charsOf = (seq) => {
    if (!charsCache.has(seq)) charsCache.set(seq, nodeCharsOf(bySeq.get(seq)));
    return charsCache.get(seq);
  };

  // ---- prune calibration (C-B) ------------------------------------------
  const pruneEvents = events.filter((e) => e.type === 'compaction/prune');
  const pruneBatches = new Map(); // at -> array of prune events
  for (const e of pruneEvents) {
    const key = String(e.data?.at ?? '');
    if (!pruneBatches.has(key)) pruneBatches.set(key, []);
    pruneBatches.get(key).push(e);
  }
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
    const eligible = new Map(pruned.map((p) => [p.seq, p]));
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
    res.prune.push({ auditSeq: rec.seq, at: detail.at ?? null, planSurfaceLen: planSurface.length, reSendChars: reSend, tokens, recorded: detail.cacheRewriteTokens, ok });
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
    });
  }
  return res;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
const ids = collectRunIds().sort();
const runs = [];
for (const id of ids) {
  if (!existsSync(join(RAW, id))) continue;
  runs.push(analyzeRun(id));
}

const forgets = runs.flatMap((r) => r.forget.map((f) => ({ ...f, runId: r.runId, arm: r.arm, task: r.task })));
const prunes = runs.flatMap((r) => r.prune.map((p) => ({ ...p, runId: r.runId })));

function quantiles(sorted, qs) {
  const out = {};
  for (const q of qs) {
    if (!sorted.length) { out[q] = null; continue; }
    const pos = (sorted.length - 1) * q;
    const lo = Math.floor(pos); const hi = Math.ceil(pos);
    out[q] = sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }
  return out;
}

function dist(values) {
  const s = [...values].filter((v) => typeof v === 'number').sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  return {
    n: s.length,
    min: s[0] ?? null,
    p25: quantiles(s, [0.25])[0.25],
    median: quantiles(s, [0.5])[0.5],
    p75: quantiles(s, [0.75])[0.75],
    max: s[s.length - 1] ?? null,
    mean: s.length ? sum / s.length : null,
  };
}

const byArm = {};
for (const a of ['B', 'P', 'F', 'PF']) {
  const fs2 = forgets.filter((f) => f.arm === a);
  if (!fs2.length) continue;
  byArm[a] = {
    forgetEvents: fs2.length,
    runsWithForget: new Set(fs2.map((f) => f.runId)).size,
    ratioDraft: dist(fs2.map((f) => f.ratio)),
    ratioConsistent: dist(fs2.map((f) => f.consistentRatio)),
    draftPass_f2: fs2.filter((f) => f.pass.f2).length,
    draftPass_f1: fs2.filter((f) => f.pass.f1).length,
    consPass_f2: fs2.filter((f) => f.releaseTokens >= 2 * f.consistentRewriteTokens).length,
    consPass_f15: fs2.filter((f) => f.releaseTokens >= 1.5 * f.consistentRewriteTokens).length,
    consPass_f1: fs2.filter((f) => f.releaseTokens >= f.consistentRewriteTokens).length,
    releaseTokens: dist(fs2.map((f) => f.releaseTokens)),
    rewriteTokens: dist(fs2.map((f) => f.rewriteTokens)),
    consistentRewriteTokens: dist(fs2.map((f) => f.consistentRewriteTokens)),
    tailChars: dist(fs2.map((f) => f.tailChars)),
  };
}

const cal = {
  runs: runs.length,
  runsWithForget: runs.filter((r) => r.forget.length).length,
  forgetEvents: forgets.length,
  cA: { ok: runs.reduce((a, r) => a + r.calibrations.cA_ok, 0), bad: runs.reduce((a, r) => a + r.calibrations.cA_bad, 0) },
  cB: { pruneAudits: prunes.length, ok: runs.reduce((a, r) => a + r.calibrations.cB_ok, 0), bad: runs.reduce((a, r) => a + r.calibrations.cB_bad, 0) },
  cC: { ok: runs.reduce((a, r) => a + r.calibrations.cC_ok, 0), bad: runs.reduce((a, r) => a + r.calibrations.cC_bad, 0) },
};

const overall = {
  ratioDraft: dist(forgets.map((f) => f.ratio)),
  ratioConsistent: dist(forgets.map((f) => f.consistentRatio)),
  draftPass_f1: forgets.filter((f) => f.pass.f1).length,
  draftPass_f15: forgets.filter((f) => f.pass.f15).length,
  draftPass_f2: forgets.filter((f) => f.pass.f2).length,
  consPass_f1: forgets.filter((f) => f.releaseTokens >= f.consistentRewriteTokens).length,
  consPass_f15: forgets.filter((f) => f.releaseTokens >= 1.5 * f.consistentRewriteTokens).length,
  consPass_f2: forgets.filter((f) => f.releaseTokens >= 2 * f.consistentRewriteTokens).length,
  nonContiguous: forgets.filter((f) => !f.contiguous).length,
  releaseTokens: dist(forgets.map((f) => f.releaseTokens)),
  rewriteTokens: dist(forgets.map((f) => f.rewriteTokens)),
  consistentRewriteTokens: dist(forgets.map((f) => f.consistentRewriteTokens)),
  tombstoneChars: dist(forgets.map((f) => f.tombstoneChars)),
  tailChars: dist(forgets.map((f) => f.tailChars)),
  tailNodes: dist(forgets.map((f) => f.tailNodes)),
};

const report = {
  generatedAt: new Date().toISOString(),
  scope: 'H1 88 valid runs (80 x 120k + 8 x 200k-dep)',
  formula: 'releaseTokens = ceil((shadowedChars - tombstoneChars)/4); cacheRewriteTokens = ceil(sum(nodeChars from start node to surface tail)/4); pass = releaseTokens >= factor * cacheRewriteTokens',
  calibration: cal,
  overall,
  byArm,
  errors: runs.flatMap((r) => r.errors.map((e) => `${r.runId}: ${e}`)),
  runs: runs.map((r) => ({
    runId: r.runId, arm: r.arm, task: r.task,
    forget: r.forget,
    calibrations: r.calibrations,
  })),
};

if (args.json) writeFileSync(String(args.json), JSON.stringify(report, null, 2));

// ---- console / markdown summary ------------------------------------------
const pct = (a, b) => (b ? `${(100 * a / b).toFixed(1)}%` : '—');
const f2 = (v) => (v == null ? '—' : Number(v).toFixed(2));

const lines = [];
lines.push(`runs=${cal.runs} (with forget=${cal.runsWithForget})  forgetEvents=${cal.forgetEvents}`);
lines.push(`calibration  C-A shadowedChars exactly reproduced: ${cal.cA.ok}/${cal.cA.ok + cal.cA.bad} | C-B prune cacheRewriteTokens: ${cal.cB.ok}/${cal.cB.pruneAudits} | C-C cache.startTokenOffset: ${cal.cC.ok}/${cal.cC.ok + cal.cC.bad}`);
lines.push(`non-contiguous shadowed spans: ${overall.nonContiguous}`);
lines.push('');
lines.push(`A. draft-literal rewrite (§2: start node -> surface tail, shadowed span included)`);
lines.push(`  ratio  n=${overall.ratioDraft.n} min=${f2(overall.ratioDraft.min)} p25=${f2(overall.ratioDraft.p25)} median=${f2(overall.ratioDraft.median)} p75=${f2(overall.ratioDraft.p75)} max=${f2(overall.ratioDraft.max)} mean=${f2(overall.ratioDraft.mean)}`);
lines.push(`  gate pass @factor=1  : ${overall.draftPass_f1}/${overall.ratioDraft.n} (${pct(overall.draftPass_f1, overall.ratioDraft.n)})`);
lines.push(`  gate pass @factor=1.5: ${overall.draftPass_f15}/${overall.ratioDraft.n} (${pct(overall.draftPass_f15, overall.ratioDraft.n)})`);
lines.push(`  gate pass @factor=2  : ${overall.draftPass_f2}/${overall.ratioDraft.n} (${pct(overall.draftPass_f2, overall.ratioDraft.n)})`);
lines.push('');
lines.push(`B. prune-consistent rewrite (tombstone + retained tail, originals skipped — same as lib/prune.js reSendChars)`);
lines.push(`  ratio  n=${overall.ratioConsistent.n} min=${f2(overall.ratioConsistent.min)} p25=${f2(overall.ratioConsistent.p25)} median=${f2(overall.ratioConsistent.median)} p75=${f2(overall.ratioConsistent.p75)} max=${f2(overall.ratioConsistent.max)} mean=${f2(overall.ratioConsistent.mean)}`);
lines.push(`  gate pass @factor=1  : ${overall.consPass_f1}/${overall.ratioConsistent.n} (${pct(overall.consPass_f1, overall.ratioConsistent.n)})`);
lines.push(`  gate pass @factor=1.5: ${overall.consPass_f15}/${overall.ratioConsistent.n} (${pct(overall.consPass_f15, overall.ratioConsistent.n)})`);
lines.push(`  gate pass @factor=2  : ${overall.consPass_f2}/${overall.ratioConsistent.n} (${pct(overall.consPass_f2, overall.ratioConsistent.n)})`);
lines.push('');
lines.push(`  releaseTokens   median=${f2(overall.releaseTokens.median)} p75=${f2(overall.releaseTokens.p75)} max=${f2(overall.releaseTokens.max)}`);
lines.push(`  rewriteTokens(A) median=${f2(overall.rewriteTokens.median)}  consistent(B) median=${f2(overall.consistentRewriteTokens.median)}`);
lines.push(`  tombstoneChars median=${f2(overall.tombstoneChars.median)}  tailChars median=${f2(overall.tailChars.median)}  tailNodes median=${f2(overall.tailNodes.median)} p75=${f2(overall.tailNodes.p75)}`);
lines.push('');
for (const [arm, v] of Object.entries(byArm)) {
  lines.push(`arm ${arm}: forgetEvents=${v.forgetEvents} runs=${v.runsWithForget} | A ratio med=${f2(v.ratioDraft.median)} pass@2=${v.draftPass_f2}/${v.forgetEvents} | B ratio med=${f2(v.ratioConsistent.median)} min=${f2(v.ratioConsistent.min)} pass@2=${v.consPass_f2}/${v.forgetEvents} pass@1.5=${v.consPass_f15}/${v.forgetEvents} pass@1=${v.consPass_f1}/${v.forgetEvents}`);
}

function outer(v) { return v == null ? '—' : String(Math.round(v)); }

if (!args.quiet) {
  for (const l of lines) console.log(l);
}
if (args.md) writeFileSync(String(args.md), lines.join('\n') + '\n');
