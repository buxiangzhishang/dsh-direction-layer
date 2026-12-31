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

const out = execFileSync(process.execPath, [canonical, '--repo', resolve(repo)], { encoding: 'utf8', timeout: 300000 });
const lines = String(out).trim().split(/\r?\n/u).filter(Boolean);
console.log(lines[lines.length - 1]);
const parsed = JSON.parse(lines[lines.length - 1]);
process.exit(parsed.ok ? 0 : 1);
