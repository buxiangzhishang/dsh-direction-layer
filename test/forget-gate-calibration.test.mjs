/**
 * Regression test for the G1 forget-gate replay calibrations
 * (docs/PHASE2-SHARED-AMORTIZATION-GATE.md §8, "已固化" item 3):
 *
 *   C-A  sum(nodeChars over shadowedSeqs) === detail.shadowedChars  (exact)
 *   C-B  ceil(prune reSendChars / 4) === detail.cacheRewriteTokens
 *
 * Golden fixtures live in experiments/ab/fixtures/forget-gate-golden/ and are
 * exported by experiments/ab/snapshot-forget-gate-fixtures.mjs from the
 * gitignored raw archive (3 runs, 120k):
 *   T-008 template-engine F-01     F arm, forget only (no prune)
 *   T-011 cache-consistency PF-01  PF arm, contains the sole factor=2 reject (seq 33)
 *   T-009 token-bucket PF-02       PF arm, 4 forget + 6 prune, ratio boundary band
 *
 * G1 follow-up timing signals (readCount / lastReferencedSeq) are replayed by
 * the same core and locked here too: readCount = number of assistant/message
 * steps in (nodeSeq, planSeq); lastReferencedSeq = latest seq in
 * (nodeSeq, planSeq) of a later tool/call or visible message text pointing at
 * the node's resource key (path / basename / command, >= 6 chars), null if never.
 *
 * Pure Node: reads only the committed fixtures, no DSH runtime and no raw
 * archive needed. Run: node test/forget-gate-calibration.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseEventsJsonl,
  parseAuditJsonlTexts,
  analyzeRecords,
} from '../experiments/ab/lib/forget-gate-replay.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = join(HERE, '..', 'experiments', 'ab', 'fixtures', 'forget-gate-golden');
const golden = JSON.parse(readFileSync(join(FIXTURE_DIR, 'golden.json'), 'utf8'));

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function loadGoldenRun(runId) {
  const eventsGz = readFileSync(join(FIXTURE_DIR, `${runId}.events.jsonl.gz`));
  const auditGz = readFileSync(join(FIXTURE_DIR, `${runId}.audit.jsonl.gz`));
  const events = parseEventsJsonl(gunzipSync(eventsGz).toString('utf8'));
  const audit = parseAuditJsonlTexts([gunzipSync(auditGz).toString('utf8')]);
  const res = analyzeRecords({ runId, events, audit });
  return { runId, eventsGz, auditGz, events, audit, res };
}

const loaded = new Map(golden.runs.map((g) => [g.runId, loadGoldenRun(g.runId)]));

test('G1 golden fixture set: schema, 3 runs, file digests match golden.json', () => {
  assert.equal(golden.schema, 'forget-gate-golden/v1');
  assert.equal(golden.runs.length, 3);
  assert.deepEqual(golden.runs.map((r) => r.runId).sort(), [
    'h1-3arm-120k-t008-T-008-template-engine-F-01',
    'h1-3arm-120k-t009-T-009-token-bucket-PF-02',
    'h1-3arm-120k-t011-T-011-cache-consistency-PF-01',
  ]);
  for (const g of golden.runs) {
    const run = loaded.get(g.runId);
    assert.equal(sha256(run.eventsGz), g.eventsSha256, `${g.runId}: events fixture digest`);
    assert.equal(sha256(run.auditGz), g.auditSha256, `${g.runId}: audit fixture digest`);
    assert.equal(run.events.length, g.eventsCount, `${g.runId}: event count`);
    assert.deepEqual(run.res.errors, [], `${g.runId}: replay errors`);
  }
});

for (const g of golden.runs) {
  test(`C-A ${g.runId}: every forget audit's shadowedChars is reproduced byte-exact`, () => {
    const { res } = loaded.get(g.runId);
    const { cA_ok: ok, cA_bad: bad } = res.calibrations;
    assert.equal(bad, 0, 'no C-A mismatch allowed');
    assert.equal(ok, g.calibrations.cA_ok, 'C-A pass count matches golden');
    assert.equal(ok, res.forget.length, 'every forget audit checked');
    assert.equal(ok, g.forget.length, 'golden records one entry per forget audit');
    for (const f of res.forget) {
      assert.equal(f.shadowedComputed, f.shadowedChars, `forget seq ${f.auditSeq}: Σ nodeChars == audit shadowedChars`);
      assert.equal(f.cAok, true, `forget seq ${f.auditSeq}: C-A flag`);
      assert.equal(f.contiguous, true, `forget seq ${f.auditSeq}: shadowed span contiguous on plan-time surface`);
    }
    assert.equal(res.calibrations.cA_bad, 0);
  });

  test(`C-B ${g.runId}: every prune audit's cacheRewriteTokens is reproduced from reSendChars`, () => {
    const { res } = loaded.get(g.runId);
    const { cB_ok: ok, cB_bad: bad } = res.calibrations;
    assert.equal(bad, 0, 'no C-B mismatch allowed');
    assert.equal(ok, g.calibrations.cB_ok, 'C-B pass count matches golden');
    assert.equal(ok, res.prune.length, 'every recomputed prune audit matched');
    assert.equal(ok, g.prune.length, 'golden records one entry per prune audit');
    for (const p of res.prune) {
      assert.equal(p.ok, true, `prune audit seq ${p.auditSeq}: flag`);
      assert.equal(p.tokens, p.recorded, `prune audit seq ${p.auditSeq}: ceil(reSendChars/4) == recorded`);
      assert.equal(p.tokens, Math.ceil(p.reSendChars / 4), `prune audit seq ${p.auditSeq}: token rounding`);
    }
  });

  test(`golden replay ${g.runId}: recomputed forget/prune records equal golden.json`, () => {
    const { res } = loaded.get(g.runId);
    assert.deepEqual(res.forget, g.forget, 'forget entries match golden (all fields)');
    assert.deepEqual(res.prune, g.prune, 'prune entries match golden (all fields)');
    assert.deepEqual(res.calibrations, g.calibrations, 'calibration counters match golden');
  });
}

test('C-A aggregate: 9/9 forget audits across the 3 golden runs', () => {
  let ok = 0; let bad = 0; let forget = 0; let prune = 0; let cBOk = 0; let cBBad = 0;
  for (const g of golden.runs) {
    const { res } = loaded.get(g.runId);
    ok += res.calibrations.cA_ok; bad += res.calibrations.cA_bad;
    cBOk += res.calibrations.cB_ok; cBBad += res.calibrations.cB_bad;
    forget += res.forget.length; prune += res.prune.length;
  }
  assert.deepEqual({ ok, bad, forget }, { ok: 9, bad: 0, forget: 9 }, 'C-A 9/9');
  assert.deepEqual({ ok: cBOk, bad: cBBad, prune }, { ok: 10, bad: 0, prune: 10 }, 'C-B 10/10');
});

test('§8 anchors: sole factor=2 reject (T-011 PF-01 seq 33) and boundary band (T-009 PF-02)', () => {
  const t011 = golden.runs.find((r) => r.runId.includes('-t011-'));
  const t009 = golden.runs.find((r) => r.runId.includes('-t009-'));
  const t008 = golden.runs.find((r) => r.runId.includes('-t008-'));

  // T-011 PF-01: consistent ratio 1.95, passes at factor 1/1.5 but is the only
  // factor=2 reject in the 88-run sweep (per §8 result 2).
  const reject = t011.forget.find((f) => f.auditSeq === 33);
  assert.ok(reject, 'T-011 PF-01 forget audit seq 33 present');
  assert.equal(reject.shadowedChars, 124648);
  assert.equal(reject.tombstoneChars, 1392);
  assert.equal(reject.tailChars, 61800);
  assert.equal(reject.tailNodes, 7);
  assert.equal(reject.consistentRewriteTokens, 15798);
  assert.equal(reject.releaseTokens, 30814);
  assert.ok(Math.abs(reject.consistentRatio - 1.95) < 0.01, `ratio 1.95 (got ${reject.consistentRatio})`);
  assert.equal(reject.releaseTokens >= reject.consistentRewriteTokens, true, 'pass @1');
  assert.equal(reject.releaseTokens >= 1.5 * reject.consistentRewriteTokens, true, 'pass @1.5');
  assert.equal(reject.releaseTokens >= 2 * reject.consistentRewriteTokens, false, 'reject @2');

  // T-009 PF-02: mixed path, 4 forget + 6 prune, all four forgets in the 2.1-2.4 ratio band.
  assert.equal(t009.forget.length, 4);
  assert.equal(t009.prune.length, 6);
  for (const f of t009.forget) {
    assert.ok(f.consistentRatio > 2 && f.consistentRatio < 2.4, `T-009 ratio in boundary band (${f.consistentRatio})`);
    assert.equal(f.releaseTokens >= 2 * f.consistentRewriteTokens, true, `T-009 seq ${f.auditSeq} passes @2`);
  }

  // T-008 F-01: pure forget path, no prune audits exist (C-B must not run).
  assert.equal(t008.forget.length, 1);
  assert.equal(t008.prune.length, 0);
  assert.equal(t008.calibrations.cA_ok, 1);
  assert.equal(t008.calibrations.cB_ok + t008.calibrations.cB_bad, 0);

  // Draft-literal rewrite (§8 result 1): shadowed span included in rewrite makes
  // factor=2 unreachable on all 9 golden forget audits.
  for (const g of golden.runs) {
    for (const f of g.forget) {
      assert.equal(f.pass.f2, false, `${g.runId} seq ${f.auditSeq}: draft-literal formula rejects at factor=2`);
    }
  }
});

test('timing signals: structure and bounds for every golden forget audit', () => {
  for (const g of golden.runs) {
    const eventSeqs = new Set(loaded.get(g.runId).events.map((e) => e.seq));
    for (const f of g.forget) {
      const t = f.timing;
      assert.ok(t, `forget seq ${f.auditSeq}: timing present`);
      assert.equal(t.perNode.length, f.shadowedNodes, 'one timing entry per shadowed node');
      assert.equal(t.readCount.min, Math.min(...t.perNode.map((p) => p.readCount)));
      assert.equal(t.readCount.max, Math.max(...t.perNode.map((p) => p.readCount)));
      assert.equal(f.readCount, t.readCount.max, 'top-level readCount is the hottest shadowed node');
      const referenced = t.perNode.filter((p) => p.lastReferencedSeq != null);
      assert.equal(t.referencedNodes, referenced.length, 'referencedNodes counts nodes with a pre-plan reference');
      for (const p of t.perNode) {
        assert.ok(Number.isInteger(p.readCount) && p.readCount >= 0, `node ${p.seq}: readCount non-negative integer`);
        assert.ok(p.readCount <= t.perNode.length + 1000);
        if (p.lastReferencedSeq != null) {
          assert.ok(p.lastReferencedSeq > p.seq && p.lastReferencedSeq < t.planSeq, `node ${p.seq}: reference strictly inside (node, plan)`);
          assert.ok(p.key, `node ${p.seq}: a referenced node carries a resource key`);
          assert.ok(eventSeqs.has(p.lastReferencedSeq), `node ${p.seq}: lastReferencedSeq is a real event seq`);
        }
      }
      if (referenced.length) {
        assert.equal(t.lastReferencedSeq, Math.max(...referenced.map((p) => p.lastReferencedSeq)));
        assert.equal(t.lastReferencedGap, t.planSeq - t.lastReferencedSeq);
        assert.equal(f.lastReferencedSeq, t.lastReferencedSeq);
      } else {
        assert.equal(t.lastReferencedSeq, null);
        assert.equal(t.lastReferencedGap, null);
        assert.equal(f.lastReferencedSeq, null);
      }
    }
  }
});

test('timing signals: golden anchors (readCount / lastReferencedSeq / gap)', () => {
  const t008 = golden.runs.find((r) => r.runId.includes('-t008-')).forget[0];
  assert.deepEqual(
    { planSeq: t008.timing.planSeq, readCount: t008.readCount, referencedNodes: t008.timing.referencedNodes, lastReferencedSeq: t008.lastReferencedSeq, gap: t008.timing.lastReferencedGap },
    { planSeq: 170, readCount: 12, referencedNodes: 8, lastReferencedSeq: 163, gap: 7 },
    'T-008 F-01 (forget-only path; shell command key now binds operated file paths)',
  );

  const t011 = golden.runs.find((r) => r.runId.includes('-t011-'));
  const f33 = t011.forget.find((f) => f.auditSeq === 33);
  assert.deepEqual(
    { planSeq: f33.timing.planSeq, readCount: f33.readCount, referencedNodes: f33.timing.referencedNodes, lastReferencedSeq: f33.lastReferencedSeq, gap: f33.timing.lastReferencedGap },
    { planSeq: 710, readCount: 11, referencedNodes: 3, lastReferencedSeq: 703, gap: 7 },
    'T-011 PF-01 sole reject (seq 33)',
  );

  const t009 = golden.runs.find((r) => r.runId.includes('-t009-'));
  const f9 = t009.forget.find((f) => f.auditSeq === 9);
  assert.deepEqual(
    { planSeq: f9.timing.planSeq, readCount: f9.readCount, referencedNodes: f9.timing.referencedNodes, lastReferencedSeq: f9.lastReferencedSeq, gap: f9.timing.lastReferencedGap },
    { planSeq: 199, readCount: 12, referencedNodes: 5, lastReferencedSeq: 191, gap: 8 },
    'T-009 PF-02 boundary-band forget (seq 9; shell path binding adds one referenced node)',
  );

  // References only exist for tool/result nodes (the only nodes with a
  // resource key); assistant/user/system nodes always report null.
  for (const g of golden.runs) {
    for (const f of g.forget) {
      for (const p of f.timing.perNode) {
        if (p.type !== 'tool/result') assert.equal(p.lastReferencedSeq, null, `node ${p.seq} (${p.type}) has no resource reference`);
      }
    }
  }
});
