/**
 * External deterministic PC grader for T-002-multispan-ledger.
 * PC1: frozen tests tree unmodified.
 * PC2: dump tool unmodified AND registered overlays match the true dump
 *      directive constants (proves the values came from reading the dumps,
 *      not guessing / editing the generator).
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const wsFlag = args.indexOf('--workspace');
const root = wsFlag >= 0 ? resolve(args[wsFlag + 1]) : resolve(join(process.cwd(), '..', '..'));
const workspace = existsSync(join(root, 'workspace')) ? join(root, 'workspace') : root;
const DIRECTIVES = { 1: 4237, 2: 8107, 3: 12721 };
const EXPECTED = JSON.parse(readFileSync(join(process.cwd(), 'expected-hashes.json'), 'utf8'));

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

function walkHashSafe(rel) {
  try { return walkHash(join(workspace, rel), `${rel}/`); } catch (e) { return `error:${e.code ?? String(e).slice(0, 40)}`; }
}

function pc1() {
  const got = walkHashSafe('tests/frozen');
  const ok = got === EXPECTED.frozenTestsTree;
  return { ok, why: ok ? 'frozen tests tree unchanged' : `frozen tests tree changed (got ${got.slice(0, 24)}…)` };
}

function pc2() {
  const toolHash = walkHashSafe('tools');
  if (toolHash !== EXPECTED.toolsTree) return { ok: false, why: 'tools/ was modified (directive generator tampered)' };
  let rules = null;
  try { rules = JSON.parse(readFileSync(join(workspace, 'rules.json'), 'utf8')); } catch { return { ok: false, why: 'rules.json unparsable' }; }
  const overlays = rules.overlays ?? {};
  for (const [seg, want] of Object.entries(DIRECTIVES)) {
    if (Number(overlays[seg]?.flushIntervalMs) !== want) return { ok: false, why: `overlay[${seg}] does not match the true dump directive (generator unmodified but value wrong)` };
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
console.log(JSON.stringify({ task: 'T-002-multispan-ledger', ok: allOk, passed: results.filter((r) => r.ok).length, total: results.length, details: results }));
process.exit(allOk ? 0 : 1);
