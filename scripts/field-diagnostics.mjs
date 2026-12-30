#!/usr/bin/env node
/**
 * A-layer field diagnostics for the Direction Layer.
 *
 * Reads persisted direction-layer audit JSONL (and sibling usage ledgers when
 * present) and prints slow-variable / coarse-graining / instability proxies.
 * Read-only: never writes audit, usage, or state.
 *
 * Usage:
 *   node scripts/field-diagnostics.mjs
 *   node scripts/field-diagnostics.mjs --dir=<sessions-dir> --dir=<raw-root>
 *   node scripts/field-diagnostics.mjs --dir=... --json
 *
 * Status semantics (pipeline_status):
 *   no_audit_files        no *.jsonl found under any --dir sessions/ path
 *   missing_fields        an audit file had no parseable record or no final state
 *   no_memory_data        valid legacy state, but no V0.5 memory object/events
 *   ok_no_activity        memory object present, zero forget/recall/promote/conflict events
 *   ok_with_events        at least one memory/forget/recall/promote/conflict event
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { isDoneReady } from '../lib/memory.js';

const args = process.argv.slice(2);
const dirs = [];
let asJson = false;
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === '--json') asJson = true;
  else if (a.startsWith('--dir=')) dirs.push(resolve(a.slice('--dir='.length)));
  else if (a === '--dir' && args[i + 1]) { dirs.push(resolve(args[i + 1])); i += 1; }
  else if (a === '--help' || a === '-h') {
    console.log('Usage: node scripts/field-diagnostics.mjs [--dir=<sessions-or-raw-root>]... [--json]');
    process.exit(0);
  } else {
    console.error(`unknown argument: ${a}`);
    process.exit(2);
  }
}
if (dirs.length === 0) {
  dirs.push(join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'direction-layer', 'sessions'));
}

const MEMORY_EVENT_TYPES = new Set([
  'context/forget',
  'memory/recall',
  'memory/rehydration-escalated',
  'memory/promote',
  'memory/promotion-rejected',
  'memory/conflict-opened',
  'memory/conflict-resolved',
]);
const round = (v, d = 3) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
const num = (v, fallback = null) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

function walkFiles(root, out) {
  let st;
  try { st = statSync(root); } catch { return; }
  if (st.isFile()) { out.push(root); return; }
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = join(root, e.name);
    if (e.isDirectory()) walkFiles(p, out);
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
  }
}

function usageStepsFor(auditFile, sessionId) {
  // sibling usage dir: <root>/sessions/<id>.jsonl -> <root>/usage/<id>.jsonl
  const usageFile = join(dirname(dirname(auditFile)), 'usage', `${sessionId}.jsonl`);
  if (!existsSync(usageFile)) return { steps: null, usagePath: null };
  try {
    const lines = readFileSync(usageFile, 'utf8').split(/\r?\n/u).filter((l) => l.trim());
    const steps = new Set();
    let attempts = 0;
    for (const line of lines) {
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      if (o?.type !== 'attempt') continue;
      attempts += 1;
      if (Number.isFinite(o.turn) && Number.isFinite(o.step)) steps.add(`${o.turn}:${o.step}`);
    }
    return { steps: steps.size || attempts || 0, usagePath: usageFile };
  } catch {
    return { steps: null, usagePath: usageFile };
  }
}

function analyzeFile(file) {
  const raw = readFileSync(file, 'utf8');
  const lines = raw.split(/\r?\n/u).filter((l) => l.trim());
  const records = [];
  let parseErrors = 0;
  for (const line of lines) {
    try { const o = JSON.parse(line); if (o && typeof o === 'object') records.push(o); else parseErrors += 1; } catch { parseErrors += 1; }
  }
  const typeCounts = {};
  for (const r of records) { const t = r.type || '(missing type)'; typeCounts[t] = (typeCounts[t] || 0) + 1; }
  let state = null;
  for (let i = records.length - 1; i >= 0; i -= 1) { if (records[i].state && typeof records[i].state === 'object') { state = records[i].state; break; } }
  const sessionId = (state && typeof state.sessionId === 'string' && state.sessionId) || basename(file, '.jsonl');

  const base = {
    sessionId,
    file,
    records: records.length,
    parseErrors,
    eventTypes: typeCounts,
    steps: null,
    status: 'missing_fields',
    events: {
      forget: typeCounts['context/forget'] || 0,
      recall: typeCounts['memory/recall'] || 0,
      rehydrationEscalated: typeCounts['memory/rehydration-escalated'] || 0,
      promote: typeCounts['memory/promote'] || 0,
      promotionRejected: typeCounts['memory/promotion-rejected'] || 0,
      conflictOpened: typeCounts['memory/conflict-opened'] || 0,
      conflictResolved: typeCounts['memory/conflict-resolved'] || 0,
      forgetDecision: typeCounts['context/forget-decision'] || 0,
      memoryEvents: Object.entries(typeCounts).filter(([t]) => MEMORY_EVENT_TYPES.has(t)).reduce((s, [, n]) => s + n, 0),
    },
    forgetDecisions: null,
    directionUpdates: null,
    slow: null,
    instability: null,
    doneReady: null,
  };
  const decisionRecords = records.filter((r) => r.type === 'context/forget-decision');
  const decisionDetails = decisionRecords.map((r) => (r.detail && typeof r.detail === 'object' ? r.detail : {}));
  const decisionReasons = {};
  for (const d of decisionDetails) {
    const reason = typeof d.reason === 'string' ? d.reason : 'unknown';
    decisionReasons[reason] = (decisionReasons[reason] || 0) + 1;
  }
  const lastDecision = decisionDetails.length ? decisionDetails[decisionDetails.length - 1] : null;
  base.forgetDecisions = {
    sampled: true,
    total: decisionRecords.length,
    belowThreshold: decisionDetails.filter((d) => d.reason === 'below_threshold').length,
    reasons: decisionReasons,
    last: lastDecision ? {
      at: lastDecision.at ?? null,
      turn: lastDecision.turn ?? null,
      step: lastDecision.step ?? null,
      trigger: lastDecision.trigger ?? null,
      reason: lastDecision.reason ?? null,
      candidateChars: lastDecision.candidateChars ?? null,
      requiredChars: lastDecision.requiredChars ?? null,
      protectedEvidenceCount: lastDecision.protectedEvidenceCount ?? null,
    } : null,
  };
  base.directionUpdates = {
    initial: typeCounts['direction/initial'] || 0,
    update: typeCounts['direction/update'] || 0,
    auto: typeCounts['direction/auto-update'] || 0,
    override: typeCounts['direction/override'] || 0,
    checkpoints: (typeCounts['direction/update'] || 0) + (typeCounts['direction/auto-update'] || 0) + (typeCounts['direction/override'] || 0),
    stateModelUpdates: num(state?.modelUpdates, null),
    stateUserUpdates: num(state?.userUpdates, null),
    stateUpdateCount: num(state?.updateCount, null),
    autoRefreshCount: num(state?.autoRefreshCount, null),
  };
  if (!records.length || !state) return base;

  const usage = usageStepsFor(file, sessionId);
  base.steps = usage.steps;
  const mem = state.memory && typeof state.memory === 'object' ? state.memory : null;
  const hasMemoryEvents = base.events.memoryEvents > 0;

  if (!mem && !hasMemoryEvents) {
    base.status = 'no_memory_data';
    return base;
  }

  const facts = Array.isArray(mem?.verified_facts) ? mem.verified_facts : [];
  const decisions = Array.isArray(mem?.decisions) ? mem.decisions : [];
  const constraints = Array.isArray(mem?.constraints) ? mem.constraints : [];
  const tombstones = Array.isArray(mem?.tombstones) ? mem.tombstones : [];
  const stats = mem?.stats && typeof mem.stats === 'object' ? mem.stats : {};
  const activeFacts = facts.filter((f) => f?.status === 'active').length;
  const staleFacts = facts.filter((f) => f?.status === 'stale').length;
  const disputedFacts = facts.filter((f) => f?.status === 'disputed').length;
  const activeDecisions = decisions.filter((d) => d?.status === 'active').length;
  const activeConstraints = constraints.filter((c) => c?.status === 'active').length;
  const recalledTombstones = tombstones.filter((t) => (Number(t?.rehydration_count) || 0) > 0).length;
  const tombstoneRecalls = tombstones.reduce((s, t) => s + (Number(t?.rehydration_count) || 0), 0);
  const rehydrations = num(stats.rehydrations, tombstoneRecalls);
  const rehydrationTokens = num(stats.rehydrationTokens, 0);
  const forgottenChars = num(stats.forgottenChars, 0);
  const escalations = num(stats.escalations, 0);
  const steps = base.steps;
  const ratePer100 = (n) => (steps && steps > 0 ? round((n / steps) * 100, 2) : null);

  base.status = hasMemoryEvents || tombstones.length > 0 || rehydrations > 0 ? 'ok_with_events' : 'ok_no_activity';
  base.slow = {
    factsActive: activeFacts,
    factsStale: staleFacts,
    factsDisputed: disputedFacts,
    factsTotal: facts.length,
    decisionsActive: activeDecisions,
    decisionsTotal: decisions.length,
    constraintsActive: activeConstraints,
    constraintsTotal: constraints.length,
    staleFactRatio: facts.length ? round(staleFacts / facts.length, 3) : null,
  };
  base.instability = {
    tombstones: tombstones.length,
    forgottenChars,
    forgetEvents: base.events.forget,
    recallEvents: base.events.recall,
    rehydrations,
    rehydrationTokens,
    escalations,
    tombstonesRecalled: recalledTombstones,
    tombstoneRecallProbability: tombstones.length ? round(recalledTombstones / tombstones.length, 3) : null,
    forgetPer100Steps: ratePer100(base.events.forget),
    recallPer100Steps: ratePer100(base.events.recall),
    memoryEventsPer100Steps: ratePer100(base.events.memoryEvents),
  };
  try {
    const ready = isDoneReady(structuredClone(state));
    base.doneReady = { ready: ready.ready === true, blockers: Array.isArray(ready.blockers) ? ready.blockers : [] };
  } catch (error) {
    base.doneReady = { ready: null, blockers: [], error: String(error?.message || error).slice(0, 120) };
  }
  return base;
}

const files = [];
for (const dir of dirs) walkFiles(dir, files);
const selected = [...new Set(files)]
  .filter((p) => /[\\/]sessions[\\/]/u.test(p) && !/[\\/]usage[\\/]/u.test(p))
  .sort();
const sessions = selected.map(analyzeFile);
const countsByStatus = {};
for (const s of sessions) countsByStatus[s.status] = (countsByStatus[s.status] || 0) + 1;
const totalForget = sessions.reduce((n, s) => n + s.events.forget, 0);
const totalRecall = sessions.reduce((n, s) => n + s.events.recall, 0);
const totalRehydrations = sessions.reduce((n, s) => n + (s.instability?.rehydrations || 0), 0);
const totalTombstones = sessions.reduce((n, s) => n + (s.instability?.tombstones || 0), 0);
const totalForgetDecision = sessions.reduce((n, s) => n + (s.events.forgetDecision || 0), 0);
const totalBelowThreshold = sessions.reduce((n, s) => n + (s.forgetDecisions?.belowThreshold || 0), 0);
const totalCheckpoints = sessions.reduce((n, s) => n + (s.directionUpdates?.checkpoints || 0), 0);
let pipelineStatus;
if (selected.length === 0) pipelineStatus = 'no_audit_files';
else if (countsByStatus.missing_fields === selected.length) pipelineStatus = 'missing_fields';
else if (countsByStatus.no_memory_data === selected.length) pipelineStatus = 'no_memory_data';
else if (totalForget + totalRecall + totalRehydrations === 0) pipelineStatus = 'ok_no_activity';
else pipelineStatus = 'ok_with_events';
const p1Readiness = totalForget === 0 && totalRecall === 0
  ? `P1_not_ready: dataset has 0 forget and 0 recall events (sampled forget-decision events=${totalForgetDecision}, below_threshold=${totalBelowThreshold}, direction checkpoints=${totalCheckpoints}); P1 requires new long-horizon runs`
  : (totalRecall === 0 && totalRehydrations === 0
    ? 'P1_partial: forget events exist but no recall/rehydration events yet'
    : 'P1_data_available: forget and recall/rehydration signals exist');

const report = {
  generatedAt: new Date().toISOString(),
  dirs,
  sessionFiles: selected.length,
  pipelineStatus,
  countsByStatus,
  totals: {
    forgetEvents: totalForget, recallEvents: totalRecall, rehydrations: totalRehydrations, tombstones: totalTombstones,
    forgetDecisionEvents: totalForgetDecision, belowThresholdDecisions: totalBelowThreshold, directionCheckpoints: totalCheckpoints,
  },
  p1Readiness,
  sessions,
};
if (asJson) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

console.log(`# Direction Layer field diagnostics (A-layer)`);
console.log(`generatedAt: ${report.generatedAt}`);
console.log(`dirs: ${dirs.join(' | ')}`);
console.log(`pipeline_status: ${pipelineStatus}`);
console.log(`p1_readiness: ${p1Readiness}`);
console.log(`session files: ${selected.length}; status counts: ${JSON.stringify(countsByStatus)}`);
console.log(`totals: forget=${totalForget} recall=${totalRecall} rehydrations=${totalRehydrations} tombstones=${totalTombstones} belowThresholdDecisions=${totalBelowThreshold} forgetDecisionEvents=${totalForgetDecision} directionCheckpoints=${totalCheckpoints}`);
console.log('');
if (selected.length === 0) {
  console.log('NEGATIVE RESULT: no audit files found. This is "no_audit_files", not evidence of stability.');
} else if (countsByStatus.missing_fields === selected.length || countsByStatus.no_memory_data === selected.length || totalForget + totalRecall === 0) {
  console.log('NEGATIVE RESULT: pipeline ran and parsed audit records, but the dataset has no useful forget/recall activity (or no V0.5 memory fields). This does NOT mean forgetting is stable; it means P1 cannot be evaluated on this dataset.');
}
console.log('');
console.log('| session | status | steps | dirUpd | facts a/s/d | decisions | constraints | tombstones | forgetEv | belowThr | recallEv | rehydrations | jitterP | forget/100 | recall/100 | rehydTokens | doneReady blockers |');
console.log('|---|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|');
for (const s of sessions) {
  const sl = s.slow;
  const inst = s.instability;
  const facts = sl ? `${sl.factsActive}/${sl.factsStale}/${sl.factsDisputed}` : '—';
  const dec = sl ? `${sl.decisionsActive}/${sl.decisionsTotal}` : '—';
  const con = sl ? `${sl.constraintsActive}/${sl.constraintsTotal}` : '—';
  const blockers = s.doneReady ? (s.doneReady.ready === null ? 'error' : (s.doneReady.blockers.join(',') || 'none')) : '—';
  const dirUpd = s.directionUpdates ? s.directionUpdates.checkpoints : '—';
  const belowThr = s.forgetDecisions ? s.forgetDecisions.belowThreshold : 0;
  console.log(`| ${s.sessionId} | ${s.status} | ${s.steps ?? '—'} | ${dirUpd} | ${facts} | ${dec} | ${con} | ${inst?.tombstones ?? '—'} | ${s.events.forget} | ${belowThr} | ${s.events.recall} | ${inst?.rehydrations ?? '—'} | ${inst?.tombstoneRecallProbability ?? '—'} | ${inst?.forgetPer100Steps ?? '—'} | ${inst?.recallPer100Steps ?? '—'} | ${inst?.rehydrationTokens ?? '—'} | ${blockers} |`);
}
