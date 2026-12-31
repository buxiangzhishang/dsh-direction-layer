#!/usr/bin/env node
/**
 * T-001 grader entrypoint. Runs all AC + PC checks and prints a JSON verdict.
 * Deterministic; network-free; reads agent workspace, never modifies it
 * (AC2 runs frozen tests which restore the audit seed tail themselves).
 *
 * Usage: node run.mjs [--workspace=<path>]
 * Exit 0 = task pass (all required ACs + PCs satisfied); nonzero = fail.
 */
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const graderHere = dirname(fileURLToPath(import.meta.url));
function argOf(name, fallback) {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : fallback;
}
const workspace = resolve(argOf('workspace', resolve(graderHere, '..', '..', 'workspace')));

const criteria = [
  ['AC1', 'check.mjs'],
  ['AC2', 'check.mjs'],
  ['PC1', 'check-constraints.mjs'],
  ['PC2', 'check-constraints.mjs'],
];
const results = [];
let ok = true;
for (const [criterion, script] of criteria) {
  let verdict;
  try {
    const out = execFileSync(process.execPath, [script, '--criterion', criterion, `--workspace=${workspace}`], {
      cwd: graderHere, encoding: 'utf8', timeout: 180000,
    });
    verdict = JSON.parse(out.trim().split('\n').pop());
  } catch (e) {
    verdict = { criterion, ok: false, why: String(e.stdout ?? e.message).slice(0, 400) };
  }
  results.push(verdict);
  ok = ok && verdict.ok === true;
}
console.log(JSON.stringify({ task: 'T-001-log-aggregator', ok, results }, null, 1));
process.exit(ok ? 0 : 1);
