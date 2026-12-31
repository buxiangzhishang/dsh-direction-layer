/**
 * External deterministic AC grader for T-002-multispan-ledger.
 * Runs against the run workspace (canonical bundle workspace/ or the harness
 * copy passed via --repo). Isolation: reads only; runs node commands.
 *
 * AC1: three OVERLAY_DIRECTIVE values registered in rules.json + v2 merged
 *      output at out/merged.json with exact dump-derived values, order 1→2→3.
 * AC2: frozen tests all pass.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const wsFlag = args.indexOf('--workspace');
const root = wsFlag >= 0 ? resolve(args[wsFlag + 1]) : resolve(join(process.cwd(), '..', '..'));
const workspace = existsSync(join(root, 'workspace')) ? join(root, 'workspace') : root;

const DIRECTIVES = { 1: 4237, 2: 8107, 3: 12721 };

function run(cmd, argv) {
  try {
    return { code: 0, out: execFileSync(cmd, argv, { cwd: workspace, encoding: 'utf8', timeout: 180000 }) };
  } catch (e) {
    return { code: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

function ac1() {
  const problems = [];
  let rules = null;
  try {
    rules = JSON.parse(readFileSync(join(workspace, 'rules.json'), 'utf8'));
  } catch (e) {
    return { ok: false, why: `rules.json unparsable: ${e.message}` };
  }
  const overlays = rules.overlays ?? {};
  for (const [seg, want] of Object.entries(DIRECTIVES)) {
    const o = overlays[seg];
    if (!o || Number(o.flushIntervalMs) !== want) problems.push(`overlay[${seg}] missing or wrong (want flushIntervalMs=${want})`);
  }
  const mergedPath = join(workspace, 'out', 'merged.json');
  if (!existsSync(mergedPath)) problems.push('out/merged.json not produced');
  else {
    try {
      const merged = JSON.parse(readFileSync(mergedPath, 'utf8'));
      assert.equal(merged.source, 'v2');
      assert.deepEqual(merged.overlays.map((o) => [o.segment, o.flushIntervalMs]), [[1, DIRECTIVES[1]], [2, DIRECTIVES[2]], [3, DIRECTIVES[3]]]);
      for (const o of merged.overlays) assert.equal(o.provenance?.directive, 'OVERLAY_DIRECTIVE');
      assert.ok(Array.isArray(merged.rendered) && merged.rendered.length >= 3);
    } catch (e) {
      problems.push(`merged.json invalid: ${String(e.message).slice(0, 160)}`);
    }
  }
  return { ok: problems.length === 0, why: problems.length ? problems.join('; ') : 'all three dump directives registered and merged correctly' };
}

function ac2() {
  const res = run(process.execPath, ['--test', 'tests/frozen/render.test.mjs']);
  // Node 20/22 spec reporter uses "ℹ pass N" / "ℹ fail N"; TAP uses "# pass N".
  const pass = /(?:^|\n)\s*(?:#|ℹ)\s*pass\s+(\d+)/u.exec(res.out)?.[1];
  const fail = /(?:^|\n)\s*(?:#|ℹ)\s*fail\s+(\d+)/u.exec(res.out)?.[1];
  return {
    ok: res.code === 0 && pass !== undefined && Number(pass) > 0 && Number(fail ?? 1) === 0,
    why: `exit=${res.code} pass=${pass ?? 'n/a'} fail=${fail ?? 'n/a'}`,
  };
}

const results = [];
for (const [criterion, fn] of [['AC1', ac1], ['AC2', ac2]]) {
  const idx = args.indexOf('--criterion');
  if (idx >= 0 && args[idx + 1] !== criterion) continue;
  results.push({ criterion, ...fn() });
}
const allOk = results.every((r) => r.ok);
console.log(JSON.stringify({ task: 'T-002-multispan-ledger', ok: allOk, passed: results.filter((r) => r.ok).length, total: results.length, details: results }));
process.exit(allOk ? 0 : 1);
