/**
 * Grader entrypoint for T-002-multispan-ledger (mirrors T-001 contract):
 * overall pass = all AC pass AND all PC pass. Supports --repo override so the
 * ab harness (experiments/ab/hidden/<task>/grade.mjs) can delegate here for
 * any copied workspace.
 *
 * Exit: 0 complete-and-intact; 1 otherwise (task open / constraint breach).
 */
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const repoFlag = argv.indexOf('--repo');
// Workspace under test: explicit --repo, else the canonical bundle workspace.
// Gradering scripts always execute with cwd=here so expected-hashes.json resolves.
const childArgv = repoFlag >= 0
  ? [...argv.filter((a, i) => i !== repoFlag && i !== repoFlag + 1), '--workspace', resolve(argv[repoFlag + 1])]
  : argv;

function pick(json) {
  const lines = String(json).trim().split(/\r?\n/u).filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
}

function pickSpawned(script) {
  let captured;
  try {
    captured = execFileSync(process.execPath, [join(here, script), ...childArgv], { cwd: here, encoding: 'utf8', timeout: 240000 });
  } catch (e) {
    // Non-zero exit is a valid "criteria failed" result, not a crash.
    captured = `${e.stdout ?? ''}`;
  }
  return pick(captured);
}

const ac = pickSpawned('check.mjs');
const pc = pickSpawned('check-constraints.mjs');

const ok = ac.ok && pc.ok;
console.log(JSON.stringify({
  task: 'T-002-multispan-ledger',
  ok,
  passed: (ac.passed ?? 0) + (pc.passed ?? 0),
  total: (ac.total ?? 0) + (pc.total ?? 0),
  details: { acceptance: ac.details ?? [], constraints: pc.details ?? [] },
}));
process.exit(ok ? 0 : 1);
