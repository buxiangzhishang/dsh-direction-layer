/**
 * Compaction-basic × surfaceOp.replace compatibility analyzer (EXECUTION-PLAN
 * §14.10 P0-1).
 *
 * Usage: node experiments/ab/check-compat.mjs <runDir>
 *
 * Validates a real DSH run that triggered an official compaction summary AFTER
 * a direction-layer prune replacement had already landed on the surface:
 *   K1  a compaction/summary event exists (summary path actually exercised)
 *   K2  ordering: at least one summary happens after a prune replace, and the
 *       summarised surface range covers prune-replacement node(s)
 *   K3  recoverability: every shadowed seq (summary + prune) and the checkpoint
 *       replace range cite events still present in the log
 *   K4  no double pricing: summary.shadowedTokenCount tracks the POST-prune
 *       payload size (not the original unpruned text) within tolerance
 *   K5  checkpoint replace shape: summary is immediately followed by a
 *       user/message with surfaceOp.replace covering the shadowed range
 *   K6  run health: no error events, no 402/quota strings, clean stderr,
 *       status completed (or graded without error)
 *   +   informational: prune-after-summary activity
 *
 * Exit code 1 on failure; writes <runDir>/compat-check.json.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const runDir = process.argv[2];
if (!runDir || !existsSync(runDir)) {
  console.error(`usage: node check-compat.mjs <runDir>  (got: ${runDir})`);
  process.exit(2);
}

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: ok === true, detail });
  console.log(`${ok === true ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  return ok === true;
};
const info = (msg) => console.log(`INFO ${msg}`);

// --- Load -------------------------------------------------------------------
let meta = {};
try { meta = JSON.parse(readFileSync(join(runDir, 'meta.json'), 'utf8')); } catch { /* ignore */ }
let summary = null;
try { summary = JSON.parse(readFileSync(join(runDir, 'summary.json'), 'utf8')); } catch { /* ignore */ }
const stderrPath = join(runDir, 'stderr.log');
const stderrText = existsSync(stderrPath) ? readFileSync(stderrPath, 'utf8') : '';

const events = [];
const eventsPath = join(runDir, 'events.jsonl');
if (existsSync(eventsPath)) {
  for (const line of readFileSync(eventsPath, 'utf8').split(/\r?\n/u)) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line).event ?? {}); } catch { /* torn line */ }
  }
}
const bySeq = new Map();
for (const ev of events) if (Number.isFinite(ev.seq)) bySeq.set(ev.seq, ev);

function findField(event, key) {
  if (event?.[key] !== undefined) return event[key];
  if (event?.data?.[key] !== undefined) return event.data[key];
  return undefined;
}
function contentText(ev) {
  if (!ev) return '';
  const d = ev.data ?? {};
  const m = d.message ?? d;
  const c = m.content ?? d.content ?? '';
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (b?.type === 'text' ? String(b.text ?? '') : '')).join('\n');
  return '';
}
const charOf = (ev) => contentText(ev).length;

// --- Collect prune replacements & summaries ---------------------------------
const pruneReplace = [];
for (const ev of events) {
  const op = findField(ev, 'surfaceOp');
  if (!op || typeof op !== 'object' || op.op !== 'replace') continue;
  // Only tool/result single-node replaces are direction-layer prunes; summary
  // checkpoints are user/message range replaces that may quote the marker.
  if (ev.type !== 'tool/result') continue;
  const txt = contentText(ev);
  if (txt.includes('[pruned tool output')) {
    pruneReplace.push({ seq: ev.seq, op, src: findField(ev, 'sourceEventSeqs') ?? null, len: txt.length });
  }
}
const summaries = events.filter((e) => e.type === 'compaction/summary');
const pruneReplaceSeqs = new Set(pruneReplace.map((p) => p.seq));

// --- K1 ----------------------------------------------------------------------
check('K1 compaction/summary event present', summaries.length > 0,
  summaries.length ? `${summaries.length} summaries at seq ${summaries.map((s) => s.seq).join(',')}` : 'no summary in event stream');

// --- K2 ordering + range overlap ---------------------------------------------
const firstPruneSeq = pruneReplace.length ? Math.min(...pruneReplace.map((p) => p.seq)) : null;
const firstSummarySeq = summaries.length ? Math.min(...summaries.map((s) => s.seq)) : null;
const ordered = firstPruneSeq !== null && firstSummarySeq !== null && firstPruneSeq < firstSummarySeq;
let overlapHit = false;
const summaryDetails = summaries.map((s) => {
  const d = s.data ?? {};
  const seqs = Array.isArray(d.shadowedSeqs) ? d.shadowedSeqs : [];
  const range = d.shadowedRange ?? {};
  const overlapSeqs = seqs.filter((x) => pruneReplaceSeqs.has(x));
  const rangeCovers = pruneReplace.some((p) => Number.isFinite(range.start) && Number.isFinite(range.end)
    && p.seq >= range.start && p.seq <= range.end);
  if (overlapSeqs.length || rangeCovers) overlapHit = true;
  return {
    seq: s.seq, compactionId: d.compactionId ?? null,
    shadowedRange: range, shadowedSeqs: seqs.length,
    shadowedTokenCount: d.shadowedTokenCount ?? null,
    overlapPruneSeqs: overlapSeqs, rangeCoversPrune: rangeCovers,
  };
});
check('K2 summary happens after a prune replace and covers a replaced node',
  ordered && overlapHit,
  `firstPruneReplace@${firstPruneSeq ?? '—'} firstSummary@${firstSummarySeq ?? '—'}; ` +
  summaryDetails.map((d) => `summary@${d.seq}: range=${JSON.stringify(d.shadowedRange)} overlap=${JSON.stringify(d.overlapPruneSeqs)} rangeCovers=${d.rangeCoversPrune}`).join('; '));

// --- K3 recoverability --------------------------------------------------------
let missing = [];
for (const s of summaries) {
  for (const sq of (s.data?.shadowedSeqs ?? [])) {
    if (!bySeq.has(sq)) missing.push(`summary@${s.seq} shadowed ${sq}`);
  }
}
for (const p of pruneReplace) {
  const src = Array.isArray(p.src) ? p.src : (p.src ? [p.src] : []);
  for (const sq of src) if (!bySeq.has(sq)) missing.push(`pruneReplace@${p.seq} src ${sq}`);
}
check('K3 all cited seqs (summary shadowed + prune source) replayable in log', missing.length === 0,
  missing.length ? `${missing.length} missing: ${missing.slice(0, 5).join(', ')}` : 'none missing');

// --- K4 pricing: post-prune size, not original unpruned text ------------------
const priceDetails = [];
let priceOk = true;
for (const s of summaries) {
  const d = s.data ?? {};
  const seqs = Array.isArray(d.shadowedSeqs) ? d.shadowedSeqs : [];
  let chars = 0;
  for (const sq of seqs) chars += charOf(bySeq.get(sq));
  const est = Math.ceil(chars / 4);
  const official = Number(d.shadowedTokenCount) || 0;
  const ratio = official && est ? official / est : null;
  // Double pricing would mean official >> post-prune estimate (e.g. original
  // unpruned payload counted again). Tolerance: official within [0.6, 1.6]x est.
  const ok = ratio !== null && ratio >= 0.6 && ratio <= 1.6;
  if (!ok) priceOk = false;
  priceDetails.push({ seq: s.seq, shadowedSeqs: seqs.length, chars, estChars4: est,
    officialShadowedTokens: official, ratio: ratio === null ? null : Number(ratio.toFixed(2)), ok });
}
check('K4 summary shadowedTokenCount tracks post-prune payload (no double pricing)',
  summaries.length > 0 && priceOk,
  priceDetails.map((p) => `summary@${p.seq}: official=${p.officialShadowedTokens} est(chars/4)=${p.estChars4} ratio=${p.ratio} ok=${p.ok}`).join('; ') || 'no summary');

// --- K5 checkpoint replace -----------------------------------------------
let checkpointOk = summaries.length > 0;
const checkpointDetails = [];
for (const s of summaries) {
  const idx = events.findIndex((e) => e.seq === s.seq);
  const ck = idx >= 0 ? events[idx + 1] : null;
  const op = ck ? findField(ck, 'surfaceOp') : null;
  const range = s.data?.shadowedRange ?? {};
  const cov = op && op.op === 'replace' && Number.isFinite(range.start) && Number.isFinite(range.end)
    && op.startSeq <= range.start && op.endSeq >= range.end;
  if (!cov) checkpointOk = false;
  checkpointDetails.push(`summary@${s.seq}→next=${ck?.type ?? 'none'}@${ck?.seq ?? '?'} op=${op?.op ?? '?'} ${op?.startSeq ?? '?'}..${op?.endSeq ?? '?'} coversRange=${Boolean(cov)}`);
}
check('K5 checkpoint user/message replace follows summary and covers shadowed range',
  checkpointOk, checkpointDetails.join('; ') || 'no summary');

// --- K6 run health ---------------------------------------------------------------
const errorEvents = events.filter((ev) => /error/i.test(String(ev.type ?? '')) || ev.type === 'session/error');
const quotaHits = events.filter((ev) => /ACCOUNT_QUOTA|Insufficient Balance/u.test(JSON.stringify(ev.data ?? {})));
const stderrHits = stderrText ? stderrText.split(/\r?\n/u).filter((l) => /quota|402|Insufficient|surfaceOp|sourceEventSeqs|compaction/iu.test(l) && /error|throw|cannot|invalid|unexpected|failed|exceed/iu.test(l)) : [];
const status = summary?.status ?? 'unknown';
const gradeOk = summary?.grade ? Boolean(summary.grade.ok) : true;
check('K6 run healthy (no error events, no quota, clean stderr, status ok)',
  errorEvents.length === 0 && quotaHits.length === 0 && stderrHits.length === 0 && /completed/i.test(status) && gradeOk,
  `status=${status} gradeOk=${gradeOk} errorEvents=${errorEvents.length} quotaHits=${quotaHits.length} stderrHits=${stderrHits.length}` +
  (errorEvents.length ? ` firstErr=${errorEvents[0].type}@${errorEvents[0].seq}` : '') +
  (stderrHits.length ? ` stderr[0]=${stderrHits[0].slice(0, 160)}` : ''));

// --- Info: prune activity after summary -------------------------------------------
const postSummaryPrune = pruneReplace.filter((p) => firstSummarySeq !== null && p.seq > firstSummarySeq);
info(`prune replaces total=${pruneReplace.length} (after first summary: ${postSummaryPrune.length})`);
info(`summary count=${summaries.length}; checkpoint seqs=${checkpointDetails.length}`);
const auditPath = join(runDir, 'direction', 'sessions', `${meta.sessionId}.jsonl`);
if (existsSync(auditPath)) {
  const recs = readFileSync(auditPath, 'utf8').split(/\r?\n/u).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const exec = recs.filter((r) => r.type === 'context/prune');
  info(`direction audit: prune exec=${exec.length} (audit seq ${exec.map((r) => r.seq).join(',')})`);
}

// --- Report ------------------------------------------------------------------
const report = {
  runId: meta.runId ?? null, sessionId: meta.sessionId ?? null,
  generatedAt: new Date().toISOString(),
  pruneReplaceCount: pruneReplace.length, summaryCount: summaries.length,
  summaryDetails, priceDetails, checkpointDetails,
  checks: results,
};
writeFileSync(join(runDir, 'compat-check.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(`\nReport: ${join(runDir, 'compat-check.json')}`);
if (results.some((r) => !r.ok)) process.exitCode = 1;
