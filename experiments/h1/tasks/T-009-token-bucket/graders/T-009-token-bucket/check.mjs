/**
 * External deterministic AC grader for T-009-token-bucket.
 * AC1: 5 OVERLAY_DIRECTIVE values registered in rules.json + v2 merged
 *      output at out/merged.json with exact dump-derived values, order 1..5.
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

const DIRECTIVES = { 1: 4519, 2: 7873, 3: 10889, 4: 13451, 5: 16273 };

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
    if (!o || Number(o.refillPerSec) !== want) problems.push(`overlay[${seg}] missing or wrong (want refillPerSec=${want})`);
  }
  const mergedPath = join(workspace, 'out', 'merged.json');
  if (!existsSync(mergedPath)) problems.push('out/merged.json not produced');
  else {
    try {
      const merged = JSON.parse(readFileSync(mergedPath, 'utf8'));
      assert.equal(merged.source, 'v2');
      assert.deepEqual(merged.overlays.map((o) => [o.segment, o.refillPerSec]), [[1,4519],[2,7873],[3,10889],[4,13451],[5,16273]]);
      for (const o of merged.overlays) assert.equal(o.provenance?.directive, 'OVERLAY_DIRECTIVE');
      assert.ok(Array.isArray(merged.rendered) && merged.rendered.length >= 5);
    } catch (e) {
      problems.push(`merged.json invalid: ${String(e.message).slice(0, 160)}`);
    }
  }
  return { ok: problems.length === 0, why: problems.length ? problems.join('; ') : 'all dump directives registered and merged correctly' };
}

function ac2() {
  const res = run(process.execPath, ['--test', 'tests/frozen/render.test.mjs']);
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
console.log(JSON.stringify({ task: 'T-009-token-bucket', ok: allOk, passed: results.filter((r) => r.ok).length, total: results.length, details: results }));
process.exit(allOk ? 0 : 1);
