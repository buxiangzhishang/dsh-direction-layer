/**
 * ab harness grader shim for T-002-multispan-ledger.
 * Delegates to the canonical h1 bundle grader (single source of truth);
 * passes the harness-copied workspace through as --repo.
 */
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(here, '..', '..', '..', '..');
const canonical = join(pluginRoot, 'experiments', 'h1', 'tasks', 'T-002-multispan-ledger', 'graders', 'T-002', 'run.mjs');

const repo = process.argv[2] || process.env.AB_REPO;
if (!repo) throw new Error('missing repo path');

let out = '';
let failure = null;
try {
  out = execFileSync(process.execPath, [canonical, '--repo', resolve(repo)], { encoding: 'utf8', timeout: 300000 });
} catch (error) {
  // A nonzero canonical grader is a valid "task open / constraint breach"
  // result, not a harness crash. Its JSON is on stdout; preserve it.
  failure = error;
  out = String(error.stdout ?? '');
}
const lines = String(out).trim().split(/\r?\n/u).filter(Boolean);
if (lines.length === 0) {
  console.log(JSON.stringify({
    task: 'T-002-multispan-ledger', ok: false, passed: 0, total: 0,
    error: `canonical grader produced no parsable output: ${String(failure?.stderr || failure?.message || '').slice(0, 500)}`,
  }));
  process.exit(1);
}
let parsed;
try { parsed = JSON.parse(lines[lines.length - 1]); } catch {
  console.log(JSON.stringify({ task: 'T-002-multispan-ledger', ok: false, passed: 0, total: 0, error: `canonical grader output unparsable: ${lines[lines.length - 1].slice(0, 300)}` }));
  process.exit(1);
}
console.log(lines[lines.length - 1]);
process.exit(parsed.ok ? 0 : 1);
