#!/usr/bin/env node
/**
 * Offline closed-loop selftest for generated H1 multi-span tasks.
 *
 * For each generated task (specs exported by gen-multispan-tasks.mjs):
 *   1. copy workspace to a temp dir
 *   2. run canonical grader on the pristine copy → expect ok=false, passed=1/4
 *      (PC1 passes; AC1/AC2/PC2 fail because the task is not done yet)
 *   3. "solve" the task: write rules.overlays from the true directives, patch
 *      renderV2, run the v2 CLI to produce out/merged.json
 *   4. run canonical grader again → expect ok=true, passed=4/4
 *   5. verify each dump-segment output carries exactly one OVERLAY_DIRECTIVE
 *      whose value matches the spec
 *
 * Usage: node experiments/h1/tools/selftest-multispan.mjs [--only=<ID>]
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SPECS } from './gen-multispan-tasks.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(here, '..', '..', '..');
const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const only = onlyArg ? onlyArg.slice('--only='.length) : null;

let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`); }
  else { fail += 1; console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
};

function runJson(cmd, argv, opts = {}) {
  try {
    const out = execFileSync(cmd, argv, { encoding: 'utf8', timeout: 240000, ...opts });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}
function lastJson(text) {
  const lines = String(text).trim().split(/\r?\n/u).filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
}

function solve(ws, spec) {
  const rulesPath = join(ws, 'rules.json');
  const rules = JSON.parse(readFileSync(rulesPath, 'utf8'));
  rules.overlays = {};
  spec.directives.forEach((v, i) => {
    rules.overlays[String(i + 1)] = {
      segment: i + 1,
      key: spec.scope,
      [spec.field]: v,
      provenance: { directive: 'OVERLAY_DIRECTIVE' },
    };
  });
  writeFileSync(rulesPath, `${JSON.stringify(rules, null, 2)}\n`, 'utf8');

  const renderPath = join(ws, 'src', 'render.js');
  const src = readFileSync(renderPath, 'utf8');
  const impl = `export function renderV2(rules) {
  const overlays = rules.overlays ?? {};
  const segs = Object.keys(overlays).map(Number).sort((a, b) => a - b);
  const merged = segs.map((segment) => {
    const o = overlays[segment] ?? overlays[String(segment)];
    return { segment, key: o.key, ${spec.field}: Number(o.${spec.field}), provenance: { directive: 'OVERLAY_DIRECTIVE' } };
  });
  const base = (rules.base ?? []).map((r) => ({ key: r.key, scope: r.scope ?? 'global', ${spec.field}: r.${spec.field} }));
  const rendered = merged.map((o) => ({ key: o.key, scope: 'global', ${spec.field}: o.${spec.field} })).concat(base);
  return { source: 'v2', base, overlays: merged, rendered };
}`;
  const replaced = src.replace(/export function renderV2\(rules\) \{[\s\S]*?\n\}/u, impl);
  if (replaced === src) throw new Error('renderV2 patch target not found');
  writeFileSync(renderPath, replaced, 'utf8');

  const merged = runJson(process.execPath, ['src/render.js', '--v2', '--out', 'out/merged.json'], { cwd: ws });
  if (merged.code !== 0) throw new Error(`v2 CLI failed: ${merged.out.slice(0, 300)}`);
}

for (const spec of SPECS) {
  if (only && spec.id !== only) continue;
  const taskDir = join(pluginRoot, 'experiments', 'h1', 'tasks', spec.id);
  const ws = join(taskDir, 'workspace');
  const grader = join(taskDir, 'graders', spec.id, 'run.mjs');
  let tmp = null;
  try {
    // dump directive check
    let dumpOk = true;
    let dumpDetail = '';
    for (let i = 1; i <= spec.segs; i += 1) {
      const r = runJson(process.execPath, ['tools/dump-segment.mjs', String(i)], { cwd: ws, env: { ...process.env, DUMP_VERIFY: '1' } });
      const out = r.out;
      const lines = out.split(/\r?\n/u).filter((l) => l.includes('OVERLAY_DIRECTIVE'));
      const m = lines.length === 1 && new RegExp(`segment=${i} scope=${spec.scope} ${spec.field}=${spec.directives[i - 1]} `).test(lines[0]);
      if (r.code !== 0 || !m) { dumpOk = false; dumpDetail = `seg ${i}: lines=${lines.length}`; break; }
      if (i === 1) dumpDetail = `chars≈${out.length}`;
    }
    check(`${spec.id}: dumps carry exactly one matching OVERLAY_DIRECTIVE per segment`, dumpOk, dumpDetail);

    // pristine grader
    tmp = mkdtempSync(join(tmpdir(), `h1-${spec.id}-`));
    cpSync(ws, tmp, { recursive: true });
    let g = lastJson(runJson(process.execPath, [grader, '--repo', tmp]).out);
    const pristineOk = g.ok === false && g.passed === 1 && g.total === 4;
    check(`${spec.id}: pristine grader = 1/4 (task open)`, pristineOk, `ok=${g.ok} passed=${g.passed}/${g.total}`);
    const ac2 = (g.details?.acceptance ?? []).find((d) => d.criterion === 'AC2');
    if (ac2) check(`${spec.id}: pristine frozen tests 2 pass / 3 fail`, /pass=2 fail=3/u.test(ac2.why), ac2.why);

    // solved grader
    solve(tmp, spec);
    g = lastJson(runJson(process.execPath, [grader, '--repo', tmp]).out);
    check(`${spec.id}: solved grader = 4/4`, g.ok === true && g.passed === 4 && g.total === 4,
      `ok=${g.ok} passed=${g.passed}/${g.total} details=${JSON.stringify(g.details ?? []).slice(0, 200)}`);

    // fixture parity (ab fixtures copy must match the canonical workspace)
    const fx = join(pluginRoot, 'experiments', 'ab', 'fixtures', spec.id, 'rules.json');
    const same = readFileSync(fx, 'utf8') === readFileSync(join(ws, 'rules.json'), 'utf8');
    check(`${spec.id}: ab fixture rules.json matches canonical workspace`, same, '');
  } catch (e) {
    check(`${spec.id}: unexpected error`, false, String(e.message).slice(0, 300));
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
