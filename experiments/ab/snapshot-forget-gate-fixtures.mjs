#!/usr/bin/env node
/**
 * Export golden fixtures for the C-A / C-B forget-gate replay calibration
 * regression test (test/forget-gate-calibration.test.mjs).
 *
 * Input: gitignored raw runs under experiments/ab/results/raw/<runId>/
 * Output: experiments/ab/fixtures/forget-gate-golden/
 *   <runId>.events.jsonl.gz   full events.jsonl, verbatim bytes, gzip level 9
 *   <runId>.audit.jsonl.gz    only context/forget + context/prune records
 *                             (the two audit types the replay core reads)
 *   golden.json               expected calibration counters + per-audit values
 *
 * Selection (3 runs, all 4/4 grade, all 120k):
 *   - T-008 template-engine F-01 : F arm, forget only (no prune) — pure forget path
 *   - T-009 token-bucket PF-02   : PF arm, 4 forget + 6 prune — mixed path, ratio boundary band (~2.1-2.3)
 *   - T-011 cache-consistency PF-01 : PF arm, 4 forget + 4 prune — contains the sole
 *                                     factor=2 reject from §8 (seq 33, consistentRatio 1.95)
 *
 * Re-run after changing the raw archive or the replay core:
 *   node experiments/ab/snapshot-forget-gate-fixtures.mjs
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRunDir, analyzeRecords } from './lib/forget-gate-replay.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RAW = join(HERE, 'results', 'raw');
const OUT = join(HERE, 'fixtures', 'forget-gate-golden');

const RUNS = [
  { runId: 'h1-3arm-120k-t008-T-008-template-engine-F-01', note: 'F arm, forget only (no prune)' },
  { runId: 'h1-3arm-120k-t011-T-011-cache-consistency-PF-01', note: 'PF arm, contains sole factor=2 reject (seq 33)' },
  { runId: 'h1-3arm-120k-t009-T-009-token-bucket-PF-02', note: 'PF arm, 4 forget + 6 prune, ratio boundary band' },
];
const KEPT_AUDIT_TYPES = new Set(['context/forget', 'context/prune']);

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

if (!existsSync(RAW)) {
  console.error(`raw archive not found: ${RAW} (raw runs are gitignored; runs must be present locally)`);
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

const golden = {
  schema: 'forget-gate-golden/v1',
  generatedBy: 'node experiments/ab/snapshot-forget-gate-fixtures.mjs',
  generatedAt: new Date().toISOString(),
  source: 'experiments/ab/results/raw/<runId> (gitignored 2027-01-01 H1 sweep archive)',
  calibrations: {
    cA: 'sum(nodeChars over shadowedSeqs) === detail.shadowedChars (exact, 0-byte tolerance)',
    cB: 'ceil(prune reSendChars / 4) === detail.cacheRewriteTokens (lib/prune.js sizing)',
  },
  runs: [],
};

for (const { runId, note } of RUNS) {
  const runDir = join(RAW, runId);
  if (!existsSync(join(runDir, 'events.jsonl'))) {
    console.error(`missing raw run: ${runDir}`);
    process.exit(1);
  }
  const eventsBuf = readFileSync(join(runDir, 'events.jsonl'));
  const { events, audit } = loadRunDir(runDir);
  const keptAudit = audit.filter((r) => KEPT_AUDIT_TYPES.has(r.type));
  const auditText = keptAudit.map((r) => JSON.stringify(r)).join('\n') + '\n';

  const eventsGz = gzipSync(eventsBuf, { level: 9 });
  const auditGz = gzipSync(Buffer.from(auditText, 'utf8'), { level: 9 });
  writeFileSync(join(OUT, `${runId}.events.jsonl.gz`), eventsGz);
  writeFileSync(join(OUT, `${runId}.audit.jsonl.gz`), auditGz);

  // A run could retain a context/forget audit without compaction/start or a
  // summary event; analyzeRecords reports it in `errors`. Fail the snapshot
  // instead of baking a broken expectation into golden.json.
  const res = analyzeRecords({ runId, events, audit: keptAudit });
  if (res.errors.length) {
    console.error(`${runId}: replay errors, refusing to snapshot:\n  ${res.errors.join('\n  ')}`);
    process.exit(1);
  }
  if (!res.forget.length) {
    console.error(`${runId}: no forget audits recomputed`);
    process.exit(1);
  }
  if (res.calibrations.cA_bad || res.calibrations.cB_bad) {
    console.error(`${runId}: calibration failure cA_bad=${res.calibrations.cA_bad} cB_bad=${res.calibrations.cB_bad}`);
    process.exit(1);
  }

  golden.runs.push({
    runId,
    arm: res.arm,
    task: res.task,
    note,
    eventsSha256: sha256(eventsGz),
    auditSha256: sha256(auditGz),
    eventsCount: events.length,
    auditRecords: { raw: audit.length, kept: keptAudit.length },
    calibrations: res.calibrations,
    forget: res.forget,
    prune: res.prune,
  });

  console.log(`${runId}: events=${events.length} forget=${res.forget.length} prune=${res.prune.length} ` +
    `cA=${res.calibrations.cA_ok}/${res.calibrations.cA_ok + res.calibrations.cA_bad} ` +
    `cB=${res.calibrations.cB_ok}/${res.calibrations.cB_ok + res.calibrations.cB_bad} ` +
    `eventsGz=${Math.round(eventsGz.length / 1024)}KB auditGz=${Math.round(auditGz.length / 1024)}KB`);
}

writeFileSync(join(OUT, 'golden.json'), JSON.stringify(golden, null, 2) + '\n');
console.log(`golden.json written: ${RUNS.length} runs, ${golden.runs.reduce((a, r) => a + r.forget.length, 0)} forget audits, ` +
  `${golden.runs.reduce((a, r) => a + r.prune.length, 0)} prune audits`);
