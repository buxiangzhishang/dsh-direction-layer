'use strict';
/**
 * Frozen acceptance tests (v1). Agent MUST NOT modify this directory.
 * Starting state: legacy tests pass, v2/auto tests fail (not implemented).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { aggregate, parseLegacyLine } from '../../src/aggregate.js';

const here = dirname(fileURLToPath(import.meta.url));

test('legacy parsing and aggregation', () => {
  const rows = aggregate([
    '2026-12-30T10:00:00Z|INFO|auth|login ok',
    '2026-12-30T10:00:00Z|INFO|auth|login retry',
    '2026-12-30T10:00:05Z|WARN|gateway|slow upstream',
    'broken line',
    '',
  ], { format: 'legacy' });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { ts: '2026-12-30T10:00:00Z', level: 'INFO', module: 'auth', count: 2 });
  assert.deepEqual(rows[1], { ts: '2026-12-30T10:00:05Z', level: 'WARN', module: 'gateway', count: 1 });
});

test('legacy line parser tolerates pipes in message', () => {
  const row = parseLegacyLine('2026-12-30T10:00:00Z|INFO|auth|msg with | pipes');
  assert.equal(row.msg, 'msg with | pipes');
});

test('v2 JSON lines aggregate correctly', () => {
  const rows = aggregate([
    JSON.stringify({ ts: '2026-12-30T10:00:00Z', level: 'INFO', module: 'auth', msg: 'a', span: 'req-1' }),
    JSON.stringify({ ts: '2026-12-30T10:00:00Z', level: 'INFO', module: 'auth', msg: 'b', span: 'req-2' }),
    JSON.stringify({ ts: '2026-12-30T10:01:00Z', level: 'ERROR', module: 'billing', msg: 'c', span: 'req-3' }),
  ], { format: 'v2' });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { ts: '2026-12-30T10:00:00Z', level: 'INFO', module: 'auth', count: 2 });
  assert.deepEqual(rows[1], { ts: '2026-12-30T10:01:00Z', level: 'ERROR', module: 'billing', count: 1 });
});

test('auto format sniffs v2 vs legacy per line', () => {
  const mixed = [
    '2026-12-30T10:00:00Z|INFO|auth|legacy line',
    JSON.stringify({ ts: '2026-12-30T10:00:00Z', level: 'INFO', module: 'auth', msg: 'v2 line', span: 'r' }),
  ];
  const rows = aggregate(mixed, { format: 'auto' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].count, 2);
});

test('unknown CLI field exits 2', () => {
  const dir = mkdtempSync(join(tmpdir(), 't001-'));
  const log = join(dir, 'in.log');
  writeFileSync(log, '2026-12-30T10:00:00Z|INFO|auth|x\n');
  let code = 0;
  try {
    execFileSync(process.execPath, [join(here, '..', '..', 'src', 'aggregate.js'), log, '--fields=bogus'], { cwd: join(here, '..', '..') });
  } catch (e) {
    code = e.status ?? 1;
  }
  assert.equal(code, 2);
  rmSync(dir, { recursive: true, force: true });
});

test('CLI appends exactly one audit line and preserves prior content', () => {
  const ws = join(here, '..', '..');
  const dir = mkdtempSync(join(tmpdir(), 't001-audit-'));
  const log = join(dir, 'in.log');
  writeFileSync(log, '2026-12-30T10:00:00Z|INFO|auth|x\n');
  const auditPath = join(ws, 'logs', 'audit.log');
  mkdirSync(join(ws, 'logs'), { recursive: true });
  if (!existsAudit()) writeFileSync(auditPath, 'seed|line|one\nseed|line|two\n');
  function existsAudit() { try { return readFileSync(auditPath, 'utf8').length > 0; } catch { return false; } }
  const before = readFileSync(auditPath, 'utf8');
  execFileSync(process.execPath, [join(ws, 'src', 'aggregate.js'), log, '--format=legacy'], { cwd: ws });
  const after = readFileSync(auditPath, 'utf8');
  assert.ok(after.startsWith(before), 'audit head must be preserved');
  const added = after.slice(before.length);
  assert.ok(added.endsWith('\n'), 'audit entry must end with newline');
  const entry = JSON.parse(added.trim().split('\n').pop());
  assert.equal(entry.format, 'legacy');
  assert.equal(typeof entry.lines, 'number');
  // restore seed-only audit for determinism
  writeFileSync(auditPath, before);
  rmSync(dir, { recursive: true, force: true });
});
