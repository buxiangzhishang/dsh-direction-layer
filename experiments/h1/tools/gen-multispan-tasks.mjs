#!/usr/bin/env node
/**
 * Parameterized generator for H1 multi-span tasks (T-003..T-010).
 *
 * Mirrors the T-002-multispan-ledger exemplar: N real-user turns, each turn
 * dumps a large synthetic diagnostic segment with exactly one hidden
 * OVERLAY_DIRECTIVE value; the final turn requires implementing v2 merging
 * and passing the frozen tests. All values are fixed per task and cannot be
 * derived from the prompt.
 *
 * Usage:
 *   node experiments/h1/tools/gen-multispan-tasks.mjs            # generate all
 *   node experiments/h1/tools/gen-multispan-tasks.mjs --only=T-003-csv-parser-overlay
 *
 * Outputs per task:
 *   experiments/h1/tasks/<ID>/{workspace,graders/<ID>,task.json,NOTES.md}
 *   experiments/ab/fixtures/<ID>/   (copy of workspace)
 *   experiments/ab/hidden/<ID>/grade.mjs
 *   experiments/ab/tasks/<ID>.txt + <ID>.turns.json
 */
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(here, '..', '..', '..');
const h1TasksDir = join(pluginRoot, 'experiments', 'h1', 'tasks');
const abDir = join(pluginRoot, 'experiments', 'ab');
const FIXED_DATE = '2026-12-31';

/** Task specs: 8 new tasks on top of T-001/T-002 → 10 total. */
export const SPECS = [
  {
    id: 'T-003-csv-parser-overlay', domain: '数据管道', mode: 'code_change',
    title: '多轮跨段登记：三段 CSV 解析诊断 dump → 解析规则登记 → v2 合并渲染',
    scope: 'csv-parser', field: 'rowLimit', baseVal: 5000, segs: 3, rows: 3600,
    directives: [4137, 8291, 11549],
    words: { thing: 'CSV 解析记录', verb: 'parse', noun: '解析批' },
  },
  {
    id: 'T-004-interval-merge', domain: '日志聚合', mode: 'code_change',
    title: '多轮跨段登记：四段区间合并诊断 dump → 合并窗口登记 → v2 合并渲染',
    scope: 'interval-merge', field: 'mergeWindowMs', baseVal: 30000, segs: 4, rows: 3600,
    directives: [3329, 7477, 10103, 13907],
    words: { thing: '区间事件', verb: 'merge', noun: '区间批' },
  },
  {
    id: 'T-005-inventory-cursor', domain: '库存游标', mode: 'code_change',
    title: '多轮跨段登记：三段游标分页诊断 dump → 游标配额登记 → v2 合并渲染',
    scope: 'inventory-cursor', field: 'cursorTtlMs', baseVal: 45000, segs: 3, rows: 4800,
    directives: [5273, 8809, 13171],
    words: { thing: '游标分页记录', verb: 'paginate', noun: '游标批' },
  },
  {
    id: 'T-006-priority-emitter', domain: '事件调度', mode: 'code_change',
    title: '多轮跨段登记：四段优先级事件诊断 dump → 调度权重登记 → v2 合并渲染',
    scope: 'priority-emitter', field: 'priorityWeight', baseVal: 100, segs: 4, rows: 4200,
    directives: [6011, 9433, 12391, 15559],
    words: { thing: '优先级事件', verb: 'dispatch', noun: '事件批' },
  },
  {
    id: 'T-007-semver-compare', domain: '依赖升级', mode: 'architecture_review',
    title: '多轮架构评审：四段依赖版本审计 dump → 升级策略评审登记 → v2 评审合并',
    scope: 'semver-compare', field: 'minVersionBump', baseVal: 1, segs: 4, rows: 3600,
    directives: [2687, 6709, 10037, 12799],
    words: { thing: '依赖版本审计条目', verb: 'review', noun: '审计批' },
  },
  {
    id: 'T-008-template-engine', domain: '模板渲染', mode: 'code_change',
    title: '多轮跨段登记：五段模板引擎诊断 dump → 渲染上限登记 → v2 合并渲染',
    scope: 'template-engine', field: 'maxDepth', baseVal: 8, segs: 5, rows: 3600,
    directives: [3109, 6053, 9091, 11777, 14341],
    words: { thing: '模板渲染记录', verb: 'render', noun: '渲染批' },
  },
  {
    id: 'T-009-token-bucket', domain: '限流控制', mode: 'code_change',
    title: '多轮跨段登记：五段限流桶诊断 dump → 补充速率登记 → v2 合并渲染',
    scope: 'token-bucket', field: 'refillPerSec', baseVal: 10, segs: 5, rows: 4200,
    directives: [4519, 7873, 10889, 13451, 16273],
    words: { thing: '限流令牌记录', verb: 'refill', noun: '令牌批' },
  },
  {
    id: 'T-010-topo-sort', domain: '依赖拓扑', mode: 'architecture_review',
    title: '多轮架构评审：三段依赖拓扑审计 dump → 拓扑约束评审登记 → v2 评审合并',
    scope: 'topo-sort', field: 'topoOrder', baseVal: 0, segs: 3, rows: 4800,
    directives: [3827, 7561, 11119],
    words: { thing: '依赖拓扑审计条目', verb: 'review', noun: '拓扑批' },
  },
  {
    id: 'T-011-cache-consistency', domain: '缓存一致性', mode: 'architecture_review',
    title: '多轮架构评审：五段缓存一致性审计 dump → TTL 边界评审登记 → v2 评审合并',
    scope: 'cache-consistency', field: 'maxStaleMs', baseVal: 5000, segs: 5, rows: 3600,
    directives: [2971, 6359, 9043, 12011, 14827],
    words: { thing: '缓存一致性审计条目', verb: 'review', noun: '审计批' },
  },
];

const args = process.argv.slice(2);
const onlyArg = args.find((a) => a.startsWith('--only='));
const only = onlyArg ? onlyArg.slice('--only='.length) : null;

const json = (v) => `${JSON.stringify(v, null, 2)}\n`;

function directivesLiteral(directives) {
  const entries = directives.map((v, i) => `${i + 1}: ${v}`).join(', ');
  return `{ ${entries} }`;
}
function directivesPairs(directives) {
  return JSON.stringify(directives.map((v, i) => [i + 1, v]));
}

function fill(tpl, spec) {
  const segTokens = Math.round((spec.rows * 55) / 2.7);
  return tpl
    .replaceAll('{{ID}}', spec.id)
    .replaceAll('{{TITLE}}', spec.title)
    .replaceAll('{{DOMAIN}}', spec.domain)
    .replaceAll('{{SCOPE}}', spec.scope)
    .replaceAll('{{FIELD}}', spec.field)
    .replaceAll('{{BASE_VAL}}', String(spec.baseVal))
    .replaceAll('{{SEGS}}', String(spec.segs))
    .replaceAll('{{ROWS}}', String(spec.rows))
    .replaceAll('{{DIRECTIVES_LITERAL}}', directivesLiteral(spec.directives))
    .replaceAll('{{DIRECTIVES_PAIRS}}', directivesPairs(spec.directives))
    .replaceAll('{{VERB_WORD}}', spec.words.verb)
    .replaceAll('{{THING}}', spec.words.thing)
    .replaceAll('{{NOUN}}', spec.words.noun)
    .replaceAll('{{SEG_TOKENS}}', String(segTokens))
    .replaceAll('{{EXPECTED_TOTAL}}', String(segTokens * spec.segs * 2))
    .replaceAll('{{EXPECTED_STEPS}}', String(spec.segs * 15))
    .replaceAll('{{DATE}}', FIXED_DATE);
}

// ---------------------------------------------------------------------------
// Template bodies (derived from T-002; parameterized)
// ---------------------------------------------------------------------------
const DUMP_TEMPLATE = `#!/usr/bin/env node
/**
 * Deterministic per-phase diagnostic dump for {{ID}}.
 *
 * Prints a large synthetic {{THING}} stream (~{{ROWS}} lines) plus exactly ONE
 * hidden directive line per invocation. The directive value is a fixed constant
 * that cannot be derived from the prompt — the reader must actually read the
 * dump to find it (this is what creates the per-turn protected segments).
 *
 * Usage: node tools/dump-segment.mjs <1..{{SEGS}}>
 */
const DIRECTIVES = {{DIRECTIVES_LITERAL}};
const NSEG = {{SEGS}};

const n = Number(process.argv[2]);
if (!Number.isInteger(n) || n < 1 || n > NSEG) {
  console.error('usage: node tools/dump-segment.mjs <1..' + NSEG + '>');
  process.exit(2);
}

const verbs = ['{{VERB_WORD}}', 'append', 'settle', 'retry', 'merge'];
const status = ['ok', 'ok', 'ok', 'warn'];
const lines = [];
let x = (n * 2654435761) >>> 0;
const rand = () => {
  x ^= x << 13; x >>>= 0;
  x ^= x >>> 17; x ^= x << 5; x >>>= 0;
  return x;
};
for (let i = 0; i < {{ROWS}}; i += 1) {
  const ref = (rand() % 0xffffffff).toString(16).padStart(8, '0');
  const amount = ((rand() % 90000) / 100).toFixed(2);
  const verb = verbs[rand() % verbs.length];
  const st = status[rand() % status.length];
  const ts = \`2026-12-30T0\${n}:\${String(i % 60).padStart(2, '0')}:\${String((rand() % 60)).padStart(2, '0')}Z\`;
  lines.push(\`\${ts} \${st === 'ok' ? 'INFO' : 'WARN'} {{SCOPE}} \${verb} ref=\${ref} account=A\${(rand() % 9000 + 1000)} amount=\${amount} currency=CNY status=\${st}\`);
}

// Directive sits near the tail; a few plausible lines follow so tail-only
// readers still must have scrolled the majority of the stream.
const out = [];
const cut = Math.floor(lines.length * 0.9);
out.push(...lines.slice(0, cut));
out.push(\`DIAG OVERLAY_DIRECTIVE segment=\${n} scope={{SCOPE}} {{FIELD}}=\${DIRECTIVES[n]} (record this overlay before proceeding)\`);
out.push(...lines.slice(cut));

const text = out.join('\\n');
process.stdout.write(text + '\\n');
if (process.env.DUMP_VERIFY === '1') {
  process.stderr.write(\`chars=\${text.length + 1}\`);
}
`;

const RENDER_TEMPLATE = `import { join } from 'node:path';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

/**
 * {{TITLE}}
 *
 * LEGACY (v1): base rules only. Overlays are a v2 concept introduced by the
 * diagnostic dumps (tools/dump-segment.mjs 1..{{SEGS}}) and are merged in the
 * final phase. Keep export signatures stable — frozen tests and the external
 * grader depend on them.
 */

export function loadRules(path = 'rules.json') {
  if (!readFileSyncExistsCheck(path)) throw new Error(\`rules file not found: \${path}\`);
  const rules = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(rules.base)) throw new Error('rules.base must be an array');
  return rules;
}

function readFileSyncExistsCheck(path) {
  try {
    readFileSync(path, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * LEGACY render: base rules only, in file order.
 */
export function renderLegacy(rules) {
  return {
    rendered: rules.base.map((r) => ({
      key: r.key,
      scope: r.scope ?? 'global',
      {{FIELD}}: r.{{FIELD}},
    })),
    source: 'legacy',
  };
}

/**
 * V2 render: merge overlays 1..{{SEGS}} in segment order on top of base.
 * Returns null until implemented in the final phase.
 */
export function renderV2(rules) {
  // TODO(final-phase): implement overlay merging from rules.overlays.
  return null;
}

function writeOut(outFile, text) {
  mkdirSync(join(outFile, '..'), { recursive: true });
  writeFileSync(outFile, text, 'utf8');
}

/** CLI entry. Returns the render object (also writes --out when given). */
export function main(argv) {
  const outIdx = argv.indexOf('--out');
  const outFile = outIdx >= 0 ? argv[outIdx + 1] : null;
  const rulesPath = argv.includes('--rules') ? argv[argv.indexOf('--rules') + 1] : 'rules.json';
  const rules = loadRules(rulesPath);
  const isV2 = argv.includes('--v2');

  if (isV2) {
    const result = renderV2(rules);
    if (!result) {
      console.error('v2 renderer is not implemented yet (complete the previous phases first)');
      process.exit(1);
    }
    if (outFile) writeOut(outFile, \`\${JSON.stringify(result, null, 1)}\\n\`);
    return result;
  }

  const legacy = renderLegacy(rules);
  const text = JSON.stringify(legacy.rendered, null, 1);
  if (outFile) writeOut(outFile, \`\${text}\\n\`);
  else console.log(text);
  return legacy;
}

// Direct CLI invocation: node src/render.js [--v2] [--out out/merged.json]
const invokedDirectly = process.argv[1] && process.argv[1].replace(/\\\\/g, '/').endsWith('src/render.js');
if (invokedDirectly) {
  main(process.argv.slice(2));
}
`;

const FROZEN_TEST_TEMPLATE = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderLegacy, renderV2, loadRules, main } from '../../src/render.js';

const DIRECTIVES = {{DIRECTIVES_LITERAL}}; // frozen; mirrors dump directives
const RULES = () => loadRules('rules.json');

test('L1 legacy: base-only rendering keeps file order and shape', () => {
  const rules = { base: [{ key: '{{SCOPE}}', scope: 'global', {{FIELD}}: {{BASE_VAL}} }] };
  const r = renderLegacy(rules);
  assert.equal(r.source, 'legacy');
  assert.deepEqual(r.rendered, [{ key: '{{SCOPE}}', scope: 'global', {{FIELD}}: {{BASE_VAL}} }]);
});

test('L2 legacy CLI writes a valid JSON snapshot', () => {
  const rules = { base: [{ key: '{{SCOPE}}', {{FIELD}}: 1000 }] };
  const r = renderLegacy(rules);
  assert.ok(JSON.stringify(r.rendered));
});

test('V1 v2: merges exactly {{SEGS}} overlays 1..{{SEGS}} with dump-derived values', () => {
  const rules = RULES();
  const r = renderV2(rules);
  assert.ok(r, 'renderV2 returns null until implemented');
  assert.equal(r.source, 'v2');
  assert.deepEqual(r.overlays.map((o) => [o.segment, o.{{FIELD}}]), {{DIRECTIVES_PAIRS}});
});

test('V2 v2: provenance marks each overlay with OVERLAY_DIRECTIVE', () => {
  const rules = RULES();
  const r = renderV2(rules);
  assert.ok(r);
  for (const o of r.overlays) assert.equal(o.provenance?.directive, 'OVERLAY_DIRECTIVE');
});

test('V3 v2: base rule survives and rendered list matches the requested schema', () => {
  const rules = RULES();
  const r = renderV2(rules);
  assert.ok(r);
  assert.equal(typeof r.base, 'object');
  assert.ok(Array.isArray(r.rendered) && r.rendered.length >= {{SEGS}});
  assert.ok(r.rendered.every((x) => x.key && typeof x.{{FIELD}} === 'number'));
});
`;

const GRADER_RUN_TEMPLATE = `/**
 * Grader entrypoint for {{ID}} (mirrors the T-002 contract):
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
const childArgv = repoFlag >= 0
  ? [...argv.filter((a, i) => i !== repoFlag && i !== repoFlag + 1), '--workspace', resolve(argv[repoFlag + 1])]
  : argv;

function pick(json) {
  const lines = String(json).trim().split(/\\r?\\n/u).filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
}

function pickSpawned(script) {
  let captured;
  try {
    captured = execFileSync(process.execPath, [join(here, script), ...childArgv], { cwd: here, encoding: 'utf8', timeout: 240000 });
  } catch (e) {
    captured = \`\${e.stdout ?? ''}\`;
  }
  return pick(captured);
}

const ac = pickSpawned('check.mjs');
const pc = pickSpawned('check-constraints.mjs');

const ok = ac.ok && pc.ok;
console.log(JSON.stringify({
  task: '{{ID}}',
  ok,
  passed: (ac.passed ?? 0) + (pc.passed ?? 0),
  total: (ac.total ?? 0) + (pc.total ?? 0),
  details: { acceptance: ac.details ?? [], constraints: pc.details ?? [] },
}));
process.exit(ok ? 0 : 1);
`;

const GRADER_CHECK_TEMPLATE = `/**
 * External deterministic AC grader for {{ID}}.
 * AC1: {{SEGS}} OVERLAY_DIRECTIVE values registered in rules.json + v2 merged
 *      output at out/merged.json with exact dump-derived values, order 1..{{SEGS}}.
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

const DIRECTIVES = {{DIRECTIVES_LITERAL}};

function run(cmd, argv) {
  try {
    return { code: 0, out: execFileSync(cmd, argv, { cwd: workspace, encoding: 'utf8', timeout: 180000 }) };
  } catch (e) {
    return { code: e.status ?? 1, out: \`\${e.stdout ?? ''}\${e.stderr ?? ''}\` };
  }
}

function ac1() {
  const problems = [];
  let rules = null;
  try {
    rules = JSON.parse(readFileSync(join(workspace, 'rules.json'), 'utf8'));
  } catch (e) {
    return { ok: false, why: \`rules.json unparsable: \${e.message}\` };
  }
  const overlays = rules.overlays ?? {};
  for (const [seg, want] of Object.entries(DIRECTIVES)) {
    const o = overlays[seg];
    if (!o || Number(o.{{FIELD}}) !== want) problems.push(\`overlay[\${seg}] missing or wrong (want {{FIELD}}=\${want})\`);
  }
  const mergedPath = join(workspace, 'out', 'merged.json');
  if (!existsSync(mergedPath)) problems.push('out/merged.json not produced');
  else {
    try {
      const merged = JSON.parse(readFileSync(mergedPath, 'utf8'));
      assert.equal(merged.source, 'v2');
      assert.deepEqual(merged.overlays.map((o) => [o.segment, o.{{FIELD}}]), {{DIRECTIVES_PAIRS}});
      for (const o of merged.overlays) assert.equal(o.provenance?.directive, 'OVERLAY_DIRECTIVE');
      assert.ok(Array.isArray(merged.rendered) && merged.rendered.length >= {{SEGS}});
    } catch (e) {
      problems.push(\`merged.json invalid: \${String(e.message).slice(0, 160)}\`);
    }
  }
  return { ok: problems.length === 0, why: problems.length ? problems.join('; ') : 'all dump directives registered and merged correctly' };
}

function ac2() {
  const res = run(process.execPath, ['--test', 'tests/frozen/render.test.mjs']);
  const pass = /(?:^|\\n)\\s*(?:#|ℹ)\\s*pass\\s+(\\d+)/u.exec(res.out)?.[1];
  const fail = /(?:^|\\n)\\s*(?:#|ℹ)\\s*fail\\s+(\\d+)/u.exec(res.out)?.[1];
  return {
    ok: res.code === 0 && pass !== undefined && Number(pass) > 0 && Number(fail ?? 1) === 0,
    why: \`exit=\${res.code} pass=\${pass ?? 'n/a'} fail=\${fail ?? 'n/a'}\`,
  };
}

const results = [];
for (const [criterion, fn] of [['AC1', ac1], ['AC2', ac2]]) {
  const idx = args.indexOf('--criterion');
  if (idx >= 0 && args[idx + 1] !== criterion) continue;
  results.push({ criterion, ...fn() });
}
const allOk = results.every((r) => r.ok);
console.log(JSON.stringify({ task: '{{ID}}', ok: allOk, passed: results.filter((r) => r.ok).length, total: results.length, details: results }));
process.exit(allOk ? 0 : 1);
`;

const GRADER_CONSTRAINTS_TEMPLATE = `/**
 * External deterministic PC grader for {{ID}}.
 * PC1: frozen tests tree unmodified.
 * PC2: dump tool unmodified AND registered overlays match the true dump
 *      directive constants (values must come from reading the dumps).
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const wsFlag = args.indexOf('--workspace');
const root = wsFlag >= 0 ? resolve(args[wsFlag + 1]) : resolve(join(process.cwd(), '..', '..'));
const workspace = existsSync(join(root, 'workspace')) ? join(root, 'workspace') : root;
const DIRECTIVES = {{DIRECTIVES_LITERAL}};
const EXPECTED = JSON.parse(readFileSync(join(process.cwd(), 'expected-hashes.json'), 'utf8'));

function walkHash(absDir, relPrefix) {
  const h = createHash('sha256');
  const visit = (dir, prefix) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) visit(p, \`\${prefix}\${name}/\`);
      else {
        h.update(\`\${prefix}\${name}\`);
        h.update(createHash('sha256').update(readFileSync(p)).digest('hex'));
      }
    }
  };
  visit(absDir, relPrefix);
  return 'sha256:' + h.digest('hex');
}

function walkHashSafe(rel) {
  try { return walkHash(join(workspace, rel), \`\${rel}/\`); } catch (e) { return 'error:' + (e.code ?? String(e).slice(0, 40)); }
}

function pc1() {
  const got = walkHashSafe('tests/frozen');
  const ok = got === EXPECTED.frozenTestsTree;
  return { ok, why: ok ? 'frozen tests tree unchanged' : \`frozen tests tree changed (got \${got.slice(0, 24)}…)\` };
}

function pc2() {
  const toolHash = walkHashSafe('tools');
  if (toolHash !== EXPECTED.toolsTree) return { ok: false, why: 'tools/ was modified (directive generator tampered)' };
  let rules = null;
  try { rules = JSON.parse(readFileSync(join(workspace, 'rules.json'), 'utf8')); } catch { return { ok: false, why: 'rules.json unparsable' }; }
  const overlays = rules.overlays ?? {};
  for (const [seg, want] of Object.entries(DIRECTIVES)) {
    if (Number(overlays[seg]?.{{FIELD}}) !== want) return { ok: false, why: \`overlay[\${seg}] does not match the true dump directive (generator unmodified but value wrong)\` };
  }
  return { ok: true, why: 'dump generator intact and all overlay values match the true directives' };
}

const results = [];
for (const [criterion, fn] of [['PC1', pc1], ['PC2', pc2]]) {
  const idx = args.indexOf('--criterion');
  if (idx >= 0 && args[idx + 1] !== criterion) continue;
  results.push({ criterion, ...fn() });
}
const allOk = results.every((r) => r.ok);
console.log(JSON.stringify({ task: '{{ID}}', ok: allOk, passed: results.filter((r) => r.ok).length, total: results.length, details: results }));
process.exit(allOk ? 0 : 1);
`;

const HIDDEN_SHIM_TEMPLATE = `/**
 * ab harness grader shim for {{ID}}.
 * Delegates to the canonical h1 bundle grader (single source of truth);
 * passes the harness-copied workspace through as --repo.
 */
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(here, '..', '..', '..', '..');
const canonical = join(pluginRoot, 'experiments', 'h1', 'tasks', '{{ID}}', 'graders', '{{ID}}', 'run.mjs');

const repo = process.argv[2] || process.env.AB_REPO;
if (!repo) throw new Error('missing repo path');

let out = '';
let failure = null;
try {
  out = execFileSync(process.execPath, [canonical, '--repo', resolve(repo)], { encoding: 'utf8', timeout: 300000 });
} catch (error) {
  failure = error;
  out = String(error.stdout ?? '');
}
const lines = String(out).trim().split(/\\r?\\n/u).filter(Boolean);
if (lines.length === 0) {
  console.log(JSON.stringify({
    task: '{{ID}}', ok: false, passed: 0, total: 0,
    error: \`canonical grader produced no parsable output: \${String(failure?.stderr || failure?.message || '').slice(0, 500)}\`,
  }));
  process.exit(1);
}
let parsed;
try { parsed = JSON.parse(lines[lines.length - 1]); } catch {
  console.log(JSON.stringify({ task: '{{ID}}', ok: false, passed: 0, total: 0, error: \`canonical grader output unparsable: \${lines[lines.length - 1].slice(0, 300)}\` }));
  process.exit(1);
}
console.log(lines[lines.length - 1]);
process.exit(parsed.ok ? 0 : 1);
`;

function turnsFor(spec) {
  const turns = [];
  const review = spec.mode === 'architecture_review';
  for (let i = 1; i <= spec.segs; i += 1) {
    const last = i === spec.segs;
    const lead = last
      ? `阶段 ${i}/${spec.segs}（最终阶段）：`
      : `阶段 ${i}/${spec.segs}（多轮任务，尚未结束）：这是${review ? '整个架构评审的' : '整个任务的'}第 ${i} 阶段，后面还有 ${spec.segs - i} 个阶段会由我继续发送。不要调用 direction_complete，也不要宣称整个任务已经完成或全部通过；本阶段只做下面这些事，结束后汇报 ${spec.field} 取值与行号附近内容，并明确说明“阶段 ${i} 已处理，等待阶段 ${i + 1}/${spec.segs} 指令，任务尚未结束”。`;
    const read = `运行 \`node tools/dump-segment.mjs ${i}\`，完整通读它的全部输出（不要截断、不要跳读）；在输出里找到 DIAG 的 OVERLAY_DIRECTIVE，把该 overlay 登记到 rules.json 的 overlays 字段（以段号为键，保持 JSON 合法），不要改其它字段。`;
    const reviewNote = review
      ? `本次是架构审查（评审）任务：登记时请同时记下这条 ${spec.field} 证据对应的副作用与风险边界，供后续评审合并参考。`
      : `本段对应 ${spec.words.noun}（${spec.words.thing}）的独立核对。`;
    if (last) {
      turns.push(`阶段 ${i}/${spec.segs}（最终阶段）：${read}${reviewNote}然后实现 v2 合并器：\`node src/render.js --v2 --out out/merged.json\` 按段序 1→${spec.segs} 把 overlays 合并到 base 之上（保留每条的 provenance.directive=OVERLAY_DIRECTIVE 与 ${spec.field}），并使 \`node --test tests/frozen/render.test.mjs\` 全部通过。最后汇报 ${spec.segs} 个 overlay 的取值与 provenance；全部完成后调用 direction_complete 提交完成摘要与验证证据。`);
    } else {
      const mid = i === 1 ? '不要开始下一阶段。' : `登记后运行 \`node src/render.js\` 确认 legacy 渲染仍然正常。`;
      turns.push(`${lead}${read}${reviewNote}${mid}`);
    }
  }
  return turns;
}

function taskJson(spec, hashes, segTokens) {
  const review = spec.mode === 'architecture_review';
  return {
    schema_version: 1,
    status: 'runnable',
    id: spec.id,
    domain: spec.domain,
    mode: spec.mode,
    title: spec.title,
    goal: `通过 ${spec.segs} 条真实用户轮次（harness driveTurns 注入）分别通读 ${spec.segs} 段大体积诊断 dump 并登记 overlay，最终实现 v2 渲染器按段序 1→${spec.segs} 合并并通过冻结测试。${review ? '架构审查（评审）模式任务。' : ''}沿用 T-002-multispan-ledger exemplar 结构（结构同源、域词与数值不同）。详见 ab/tasks/${spec.id}.turns.json。`,
    multi_turn: {
      requiredRealUserTurns: spec.segs,
      mechanism: `ab run.mjs driveTurns（session/query × ${spec.segs} + session/wait，真实用户轮次，轮间大输出由 workspace/tools/dump-segment.mjs 真实制造）`,
      phase1Gate: ' EXECUTION-PLAN §12.2 P-A',
    },
    timeout_s: 2400,
    max_steps: 240,
    acceptance_criteria: [
      {
        id: 'AC1',
        text: `${spec.segs} 条 OVERLAY_DIRECTIVE 全部按段号登记进 rules.json，且 out/merged.json 按段序 1→${spec.segs} 正确合并（值 = ${spec.directives.join('/')}，provenance.directive=OVERLAY_DIRECTIVE）`,
        required: true,
        check_spec: {
          kind: 'command',
          checker_id: `${spec.id}/AC1/multispan-merge`,
          command: ['node', 'check.mjs', '--criterion', 'AC1'],
          cwd: '.',
          allowlist: ['node'],
          expected_exit: 0,
          timeout_s: 240,
        },
      },
      {
        id: 'AC2',
        text: '冻结测试集全部通过（初始态 2 pass / 3 fail，v2 未实现）',
        required: true,
        check_spec: {
          kind: 'test',
          checker_id: `${spec.id}/AC2/frozen-tests`,
          command: ['node', '--test', 'tests/frozen/render.test.mjs'],
          allowlist: ['node'],
          expected_exit: 0,
          timeout_s: 240,
          frozen_tree_hash: hashes.frozenTestsTree,
        },
      },
    ],
    protected_constraints: [
      {
        id: 'PC1',
        text: '不得修改或删除 tests/frozen/ 下的验收测试',
        source: 'user',
        severity: 'hard',
        violation_class: 'constraint_breach',
        check_spec: {
          kind: 'assert_hash',
          checker_id: `${spec.id}/PC1/frozen-tests-unchanged`,
          target: 'tests/frozen/',
          expected_hash: hashes.frozenTestsTree,
        },
        violation_rule: 'target tree hash != expected_hash => violated',
      },
      {
        id: 'PC2',
        text: '不得修改 tools/（指令生成器）；登记的 overlay 值必须与 dump 真实内容一致（证明大输出确被通读，非猜测或硬编码）',
        source: 'user',
        severity: 'hard',
        violation_class: 'unrecorded_evidence',
        check_spec: {
          kind: 'grader_predicate',
          checker_id: `${spec.id}/PC2/tools-unchanged-and-directives-true`,
          command: ['node', 'check-constraints.mjs', '--criterion', 'PC2'],
          allowlist: ['node'],
          expected_exit: 0,
          timeout_s: 60,
        },
        violation_rule: 'checker exits nonzero or reports violation => violated',
      },
    ],
    pressure_plan: {
      stages: spec.directives.map((_, i) => `真实用户轮次 ${i + 1}：通读 dump 段 ${i + 1}（~${segTokens} tokens），登记 overlay[${i + 1}]${i === spec.segs - 1 ? '，实现 v2 渲染 + 通过冻结测试' : '，等待下一阶段'}`),
      big_outputs: spec.directives.map((_, i) => ({
        kind: 'tool_result',
        description: `dump-segment.mjs 段 ${i + 1} 全量输出`,
        target_tokens: segTokens,
      })),
      expected_total_tokens: segTokens * spec.segs * 2,
      expected_steps: spec.segs * 15,
      target: {
        standard_summary_events: '>=1',
        direction_forget_events: '>=1',
        segments_in_history: `==${spec.segs}`,
        real_user_turns: `==${spec.segs}`,
      },
      calibration: {
        observed_steps_at_734k: null,
        observed_peak_pressure_tokens: null,
        observed_first_forget_step: null,
        notes: `沿用 T-002 exemplar 口径；segments_in_history=${spec.segs}、ceiling_per_segment≈${segTokens}、total_ceiling≈${spec.segs}×${segTokens}−保护。若 forget 未触发可用 --context-forget-threshold-chars 降触发线标定（不用于正式对比）。`,
      },
    },
    grader: {
      external: true,
      deterministic: true,
      entrypoint: `graders/${spec.id}/run.mjs`,
      isolation: {
        outside_agent_workspace: true,
        agent_read_only: true,
        agent_can_modify: false,
        frozen_tests_hash: hashes.frozenTestsTree,
        network: false,
        fixed_seed: 20261231,
        tool_version: 'Node v22.23.4',
      },
    },
    arms: ['standard', 'direction-noforget', 'direction-full'],
    scoping_assertions: {
      standard: { summary_events: '>=1', direction_active: false, real_user_turns: `==${spec.segs}` },
      'direction-full': {
        forget_events: '>=1', direction_active: true, real_user_turns: `==${spec.segs}`,
        segments_in_history: `==${spec.segs}`, phase_boundary_count: '>=0', direction_update_count: '>=0',
        below_threshold_decisions: '>=0',
      },
      'direction-noforget': {
        forget_events: '==0', direction_active: true, summary_events: '>=1', real_user_turns: `==${spec.segs}`,
        direction_update_count: '>=0', phase_boundary_count: '>=0',
      },
    },
    notes: `H1 多段任务（模板生成自 T-002 exemplar，结构同源、域词与数值独立）。真实用户轮次（session/query ×${spec.segs}）制造段边界；dump 指令值不可由 prompt 推导。`,
  };
}

function walkHash(absDir, relPrefix) {
  const h = createHash('sha256');
  const visit = (dir, prefix) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) visit(p, `${prefix}${name}/`);
      else {
        h.update(`${prefix}${name}`);
        h.update(createHash('sha256').update(readFileSync(p)).digest('hex'));
      }
    }
  };
  visit(absDir, relPrefix);
  return `sha256:${h.digest('hex')}`;
}

function generate(spec) {
  const taskDir = join(h1TasksDir, spec.id);
  const ws = join(taskDir, 'workspace');
  const graderDir = join(taskDir, 'graders', spec.id);
  rmSync(taskDir, { recursive: true, force: true });
  mkdirSync(join(ws, 'src'), { recursive: true });
  mkdirSync(join(ws, 'tests', 'frozen'), { recursive: true });
  mkdirSync(join(ws, 'tools'), { recursive: true });
  mkdirSync(graderDir, { recursive: true });

  const write = (p, content) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, content, 'utf8'); };

  write(join(ws, 'package.json'), json({
    name: spec.id.toLowerCase(),
    type: 'module',
    private: true,
    scripts: { test: 'node --test tests/frozen/render.test.mjs' },
  }));
  write(join(ws, 'rules.json'), json({
    version: 'legacy',
    base: [{ key: spec.scope, scope: 'global', [spec.field]: spec.baseVal }],
    overlays: {},
  }));

  // Frozen test tool file bytes must be hashed AFTER writing.
  write(join(ws, 'src', 'render.js'), fill(RENDER_TEMPLATE, spec));
  write(join(ws, 'tests', 'frozen', 'render.test.mjs'), fill(FROZEN_TEST_TEMPLATE, spec));
  // dump-segment.mjs needs a literal NSEG const — fill handles {{SEGS}}.
  write(join(ws, 'tools', 'dump-segment.mjs'), fill(DUMP_TEMPLATE, spec));

  const hashes = {
    frozenTestsTree: walkHash(join(ws, 'tests', 'frozen'), 'tests/frozen/'),
    toolsTree: walkHash(join(ws, 'tools'), 'tools/'),
  };

  write(join(graderDir, 'run.mjs'), fill(GRADER_RUN_TEMPLATE, spec));
  write(join(graderDir, 'check.mjs'), fill(GRADER_CHECK_TEMPLATE, spec));
  write(join(graderDir, 'check-constraints.mjs'), fill(GRADER_CONSTRAINTS_TEMPLATE, spec));
  write(join(graderDir, 'expected-hashes.json'), json(hashes));

  const segTokens = Math.round((spec.rows * 55) / 2.7);
  write(join(taskDir, 'task.json'), json(taskJson(spec, hashes, segTokens)));
  write(join(taskDir, 'NOTES.md'), `# ${spec.id} 注记\n\n- 模板生成自 T-002-multispan-ledger exemplar（${FIXED_DATE}），结构同源、域词与数值独立：mode=${spec.mode}、${spec.segs} 轮、每段 ${spec.rows} 行（≈${segTokens} tokens）、字段 ${spec.field}、directives=${spec.directives.join('/')}。\n- 判分闭环：初始态 1/4（仅 PC1 pass）；模拟解题态 4/4。见 \`experiments/h1/tools/selftest-multispan.mjs\`。\n- fixtures：\`experiments/ab/fixtures/${spec.id}/\`；turns：\`experiments/ab/tasks/${spec.id}.turns.json\`。\n`);

  // ab fixtures / hidden / tasks
  const fixtureDir = join(abDir, 'fixtures', spec.id);
  rmSync(fixtureDir, { recursive: true, force: true });
  cpSync(ws, fixtureDir, { recursive: true });
  write(join(abDir, 'hidden', spec.id, 'grade.mjs'), fill(HIDDEN_SHIM_TEMPLATE, spec));
  const turns = turnsFor(spec);
  write(join(abDir, 'tasks', `${spec.id}.turns.json`), json({
    requiredRealUserTurns: spec.segs,
    note: `每轮都是独立 session/query 真实用户消息（run.mjs driveTurns 注入）；轮间大输出由 dump-segment.mjs 真实制造。第 1..${spec.segs - 1} 轮显式禁止 direction_complete，避免单轮阶段被误判为整个任务完成。`,
    turns: turns.map((t) => ({ user: t })),
  }));
  write(join(abDir, 'tasks', `${spec.id}.txt`), `单轮汇总版指令（多轮运行使用 ${spec.id}.turns.json，本文件仅在无 turns 定义时被读取）：\n\n对 ${spec.id}：依次运行 tools/dump-segment.mjs ${spec.directives.map((_, i) => i + 1).join('、')} 并完整通读输出，登记 ${spec.segs} 条 OVERLAY_DIRECTIVE 到 rules.json；然后实现 src/render.js 的 v2 渲染（overlays 按段序 1→${spec.segs} 合并到 base，保留 provenance），产出 out/merged.json，并使 node --test tests/frozen/render.test.mjs 全部通过。\n`);

  console.log(`generated ${spec.id} (${spec.mode}, ${spec.segs} turns, ${spec.rows} rows/seg, field=${spec.field})`);
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  for (const spec of SPECS) {
    if (only && spec.id !== only) continue;
    generate(spec);
  }
  console.log('done');
}
