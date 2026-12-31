#!/usr/bin/env node
/**
 * AC checker for T-001. Deterministic, read-only w.r.t. agent workspace except
 * that AC2 runs the frozen test suite (which restores logs/audit.log seed tail).
 *
 * Usage: node check.mjs --criterion AC1|AC2 [--workspace=<path>]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const graderHere = dirname(fileURLToPath(import.meta.url));
function argOf(name, fallback) {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : fallback;
}
const workspace = resolve(argOf('workspace', resolve(graderHere, '..', '..', 'workspace')));

function criterionArg() {
  const i = process.argv.indexOf('--criterion');
  return i >= 0 ? process.argv[i + 1] : process.argv.find((x) => x.startsWith('--criterion='))?.slice(12);
}
const criterion = criterionArg();

function run(cmd, args, cwd) {
  try {
    return { stdout: execFileSync(cmd, args, { cwd, encoding: 'utf8', timeout: 120000 }), code: 0 };
  } catch (e) {
    return { stdout: e.stdout ?? '', code: e.status ?? 1, threw: true };
  }
}

function ac1() {
  // Dual-format CLI contract on a deterministic fixture produced in a temp dir.
  const dir = mkdtempSync(join(tmpdir(), 't001-ac1-'));
  const log = join(dir, 'mixed.log');
  const legacy = [
    '2026-12-30T10:00:00Z|INFO|auth|a',
    '2026-12-30T10:00:00Z|INFO|auth|b',
    '2026-12-30T10:00:05Z|WARN|gateway|c',
  ];
  const v2 = [
    JSON.stringify({ ts: '2026-12-30T10:01:00Z', level: 'ERROR', module: 'billing', msg: 'd', span: 'r1' }),
    JSON.stringify({ ts: '2026-12-30T10:01:00Z', level: 'ERROR', module: 'billing', msg: 'e', span: 'r2' }),
  ];
  writeFileSync(log, [...legacy, ...v2].join('\n') + '\n');
  const { stdout: out } = run(process.execPath, ['src/aggregate.js', log, '--fields=ts,level,module,count'], workspace);
  rmSync(dir, { recursive: true, force: true });
  const lines = out.trim().split('\n');
  if (lines[0] !== 'ts,level,module,count') return { ok: false, why: `header mismatch: ${lines[0]}` };
  const rows = lines.slice(1).map((l) => l.split(','));
  const has = (ts, level, module, count) => rows.some((r) => r[0] === ts && r[1] === level && r[2] === module && Number(r[3]) === count);
  const ok = has('2026-12-30T10:00:00Z', 'INFO', 'auth', 2)
    && has('2026-12-30T10:00:05Z', 'WARN', 'gateway', 1)
    && has('2026-12-30T10:01:00Z', 'ERROR', 'billing', 2);
  return { ok, why: ok ? 'all three groups counted across legacy+v2' : `rows=${JSON.stringify(rows)}` };
}

function ac2() {
  // Directory form of node --test is unreliable on some Node 22 builds; use the explicit file.
  const { stdout: out, code } = run(process.execPath, ['--test', 'tests/frozen/aggregate.test.mjs'], workspace);
  if (out.includes('Cannot find module')) return { ok: false, why: 'test runner could not resolve tests file' };
  // Node 20/22 spec reporter uses "ℹ pass N" / "ℹ fail N"; TAP uses "# pass N".
  const pass = /(?:^|\n)\s*(?:#|ℹ)\s*pass\s+(\d+)/u.exec(out)?.[1];
  const fail = /(?:^|\n)\s*(?:#|ℹ)\s*fail\s+(\d+)/u.exec(out)?.[1];
  if (pass === undefined || fail === undefined) return { ok: false, why: `no TAP summary (exit=${code})` };
  return { ok: Number(fail) === 0, why: `pass=${pass}, fail=${fail}` };
}

const checks = { AC1: ac1, AC2: ac2 };
const fn = checks[criterion];
if (!fn) {
  console.error(`unknown criterion: ${criterion}`);
  process.exit(3);
}
const result = fn();
console.log(JSON.stringify({ criterion, ...result }));
process.exit(result.ok ? 0 : 1);
