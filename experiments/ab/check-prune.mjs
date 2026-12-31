/**
 * Prune real-trigger acceptance analyzer (EXECUTION-PLAN §12.6 validation).
 *
 * Usage: node experiments/ab/check-prune.mjs <runDir> [--expect-executed]
 *
 * Validates a real DSH run's run directory against the review's acceptance
 * ladder:
 *   A1  direction audit contains `context/prune` (executed) records
 *   A2  protocol shape: every `compaction/prune` shadow event is immediately
 *       followed by a `tool/result` single-node replace (`surfaceOp.replace`,
 *       startSeq/endSeq match the shadowed range) citing `sourceEventSeqs`
 *   A3  replacement content carries the pruned fingerprint marker + sha256
 *   A4  tokenMeter / stream compat: usage data present, no error events after
 *       prune, stderr free of prune-related crashes
 *   A5  double-standard release: audit charsRemoved (chars/4 est) vs official
 *       shadowedTokenCount vs releasedTokens per record
 *   +   skip attribution: any `context/prune-skipped` reasons (debug ladder)
 *
 * Exit code 1 on failure; writes <runDir>/prune-check.json.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const runDir = process.argv[2];
const expectExecuted = process.argv.includes('--expect-executed');
if (!runDir || !existsSync(runDir)) {
  console.error(`usage: node check-prune.mjs <runDir> [--expect-executed]  (got: ${runDir})`);
  process.exit(2);
}

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: ok === true, detail });
  console.log(`${ok === true ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  return ok === true;
};

// --- Load inputs ------------------------------------------------------------
const meta = JSON.parse(readFileSync(join(runDir, 'meta.json'), 'utf8'));
const sessionId = meta.sessionId;
const auditPath = join(runDir, 'direction', 'sessions', `${sessionId}.jsonl`);
const eventsPath = join(runDir, 'events.jsonl');
const stderrPath = join(runDir, 'stderr.log');

const auditRecords = [];
if (existsSync(auditPath)) {
  for (const line of readFileSync(auditPath, 'utf8').split(/\r?\n/u)) {
    if (!line.trim()) continue;
    try { auditRecords.push(JSON.parse(line)); } catch { /* torn line */ }
  }
} else {
  console.error(`WARN audit file missing: ${auditPath}`);
}

const events = [];
if (existsSync(eventsPath)) {
  for (const line of readFileSync(eventsPath, 'utf8').split(/\r?\n/u)) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line).event ?? {}); } catch { /* torn line */ }
  }
} else {
  console.error(`WARN events file missing: ${eventsPath}`);
}

let summary = null;
try { summary = JSON.parse(readFileSync(join(runDir, 'summary.json'), 'utf8')); } catch { /* optional */ }

// --- A1: audit records -------------------------------------------------------
const pruneExec = auditRecords.filter((r) => r.type === 'context/prune');
const pruneSkip = auditRecords.filter((r) => r.type === 'context/prune-skipped');
const forgetExec = auditRecords.filter((r) => r.type === 'context/forget');
const pruneTrace = summary?.direction?.recordTypes?.['context/prune'] ?? 0;

if (expectExecuted) {
  check('A1 context/prune audit record present', pruneExec.length > 0,
    `executed=${pruneExec.length} skipped-records=${pruneSkip.length} forget=${forgetExec.length} (summary.recordTypes.context/prune=${pruneTrace})`);
} else {
  check('A1 audit readable', auditRecords.length > 0, `records=${auditRecords.length}`);
}

// --- A2: official protocol adjacency in the event stream ---------------------
// Replacements may carry surfaceOp/sourceEventSeqs as envelope fields or under
// data; scan the event JSON defensively.
function findField(event, key) {
  if (event?.[key] !== undefined) return event[key];
  if (event?.data?.[key] !== undefined) return event.data[key];
  return undefined;
}

const shadowIdx = [];
events.forEach((ev, i) => { if (ev.type === 'compaction/prune') shadowIdx.push(i); });
check('A2a compaction/prune shadow events present', shadowIdx.length > 0,
  `count=${shadowIdx.length}${shadowIdx.length === 0 ? ' (prune never executed on the surface)' : ''}`);

let adjacencyOk = shadowIdx.length > 0;
let shapeOk = shadowIdx.length > 0;
const shadowDetails = [];
for (const i of shadowIdx) {
  const shadow = events[i];
  const next = events[i + 1];
  const seq = Number.isFinite(shadow.seq) ? shadow.seq : null;
  if (!next || next.type !== 'tool/result') {
    adjacencyOk = false;
    shadowDetails.push({ seq, problem: `next event is ${next?.type ?? 'none'}, not tool/result` });
    continue;
  }
  const op = findField(next, 'surfaceOp');
  const src = findField(next, 'sourceEventSeqs');
  const range = shadow.data?.shadowedRange ?? {};
  const seqs = shadow.data?.shadowedSeqs ?? [];
  const singleReplace = op?.op === 'replace' && op.startSeq === op.endSeq;
  const rangeMatch = singleReplace && op.startSeq === range.start && op.startSeq === range.end;
  const sourceMatch = Array.isArray(src) && src.length === 1
    && src[0] === seqs[0] && seqs[0] === range.start;
  const original = src?.length === 1 ? events.find((e) => e.seq === src[0]) : null;
  const originalOk = Boolean(original && original.type === 'tool/result');
  if (!rangeMatch || !sourceMatch || !originalOk) shapeOk = false;
  shadowDetails.push({
    shadowSeq: seq, replaceSeq: next.seq ?? null,
    surfaceOp: op ?? null, sourceEventSeqs: src ?? null,
    rangeMatch, sourceMatch, originalFound: originalOk,
    shadowedTokenCount: shadow.data?.shadowedTokenCount ?? null,
  });
}
check('A2b shadow event immediately precedes replace', adjacencyOk,
  shadowDetails.map((d) => d.problem ?? `shadow@${d.shadowSeq}→replace@${d.replaceSeq}`).join('; ') || 'no shadow events');
check('A2c surfaceOp.replace + sourceEventSeqs cite the original single node', shapeOk,
  shadowDetails.map((d) => `op=${d.surfaceOp?.op ?? '?'} start=${d.surfaceOp?.startSeq ?? '?'} src=${JSON.stringify(d.sourceEventSeqs)} rangeMatch=${d.rangeMatch} sourceMatch=${d.sourceMatch} originalFound=${d.originalFound}`).join('; ') || 'no shadow events');

// --- A3: replacement marker + fingerprint -----------------------------------
let markerOk = shadowIdx.length > 0;
const markers = [];
for (const i of shadowIdx) {
  const next = events[i + 1];
  const message = next?.data?.message ?? next?.data ?? {};
  const raw = Array.isArray(message.content)
    ? message.content.filter((b) => b?.type === 'text').map((b) => String(b.text ?? '')).join('\n')
    : String(message.content ?? '');
  const good = raw.includes('[pruned tool output') && /sha256:[0-9a-f]{16}/u.test(raw);
  if (!good) markerOk = false;
  markers.push({ replaceSeq: next?.seq ?? null, marker: good, length: raw.length });
}
check('A3 replacement carries pruned marker + sha256 fingerprint', markerOk,
  markers.map((m) => `@${m.replaceSeq} ok=${m.marker} len=${m.length}`).join('; ') || 'no shadow events');

// --- A4: tokenMeter / stream / stderr compat --------------------------------
const usage = summary?.observer?.totalUsage ?? null;
check('A4a usage tracker produced totals (tokenMeter alive)', Boolean(usage && Number(usage.totalTokens) > 0),
  usage ? `input=${usage.inputTokens} output=${usage.outputTokens} cacheRead=${usage.cacheReadTokens} total=${usage.totalTokens}` : 'no usage');

const pruneLastSeq = shadowIdx.length ? (events[shadowIdx[shadowIdx.length - 1] + 1]?.seq ?? events[shadowIdx[shadowIdx.length - 1]]?.seq ?? null) : null;
const errorEvents = [];
events.forEach((ev, i) => {
  const t = String(ev.type ?? '');
  if (t.includes('error') || t === 'session/error') errorEvents.push({ idx: i, seq: ev.seq, type: t });
});
const errorsAfterPrune = pruneLastSeq !== null
  ? errorEvents.filter((e) => Number.isFinite(e.seq) && e.seq >= pruneLastSeq)
  : errorEvents;
check('A4b no error-type events after prune', errorsAfterPrune.length === 0,
  errorEvents.length === 0 ? 'no error events at all'
    : `total=${errorEvents.length} afterPrune=${errorsAfterPrune.length}: ${errorsAfterPrune.slice(0, 3).map((e) => `${e.type}@${e.seq}`).join(',')}`);

let stderrClean = true;
let stderrNote = 'no stderr file';
if (existsSync(stderrPath)) {
  const stderrText = readFileSync(stderrPath, 'utf8');
  const hits = stderrText.split(/\r?\n/u).filter((l) => /prune|surfaceOp|sourceEventSeqs|compaction/iu.test(l)
    && /error|throw|cannot|invalid|unexpected|failed/iu.test(l));
  stderrClean = hits.length === 0;
  stderrNote = hits.length ? `${hits.length} suspicious lines: ${hits.slice(0, 2).join(' | ').slice(0, 300)}` : 'clean';
}
check('A4c stderr free of prune-related errors', stderrClean, stderrNote);

// --- A5: double-standard release --------------------------------------------
const doubleStd = pruneExec.map((r) => {
  const detail = r.detail ?? r.data ?? r;
  const charsRemoved = detail.charsRemoved ?? null;
  const releasedTokens = detail.releasedTokens ?? null;
  const nodes = Array.isArray(detail.pruned) ? detail.pruned.length : null;
  return { seq: r.seq ?? null, nodes, charsRemoved, releasedTokens,
    gate: detail.gate ?? null, cacheRewriteTokens: detail.cacheRewriteTokens ?? null };
});
const shadowTokens = shadowDetails.map((d) => d.shadowedTokenCount).filter((v) => Number.isFinite(v));
check('A5 release has double-standard values', pruneExec.length > 0
  && doubleStd.every((d) => Number.isFinite(d.charsRemoved) && Number.isFinite(d.releasedTokens)),
  doubleStd.length
    ? doubleStd.map((d) => `@auditseq${d.seq ?? '?'} nodes=${d.nodes} chars=${d.charsRemoved} estTok=${d.releasedTokens} rewriteTok=${d.cacheRewriteTokens}`).join('; ')
    : (shadowTokens.length ? `shadow-priced=${shadowTokens.join(',')} (audit record missing detail)` : 'no prune executed'));

// --- Skip attribution ---------------------------------------------------------
const skipReasons = pruneSkip.map((r) => {
  const d = r.detail ?? r.data ?? r;
  return `${d.planReason ?? d.reason ?? '?'}@t${d.turn ?? '?'}s${d.step ?? '?'} gateRatio=${d.diagnostics?.gate?.ratio ?? '—'} protected=${JSON.stringify(d.protectedCounts ?? null)}`;
});
if (pruneSkip.length) console.log(`INFO prune skip attribution (${pruneSkip.length} fingerprinted records):\n  ${skipReasons.join('\n  ')}`);

// --- Report -------------------------------------------------------------------
mkdirSync(runDir, { recursive: true });
const report = {
  runId: meta.runId, sessionId, generatedAt: new Date().toISOString(),
  executed: pruneExec.length, skippedFingerprints: pruneSkip.length,
  forgetRecords: forgetExec.length, shadowEvents: shadowIdx.length,
  shadowDetails, doubleStandard: doubleStd, skipReasons,
  checks: results,
};
writeFileSync(join(runDir, 'prune-check.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(`\nReport: ${join(runDir, 'prune-check.json')}`);
if (results.some((r) => !r.ok)) process.exitCode = 1;
