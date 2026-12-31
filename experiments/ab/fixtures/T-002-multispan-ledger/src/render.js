import { join } from 'node:path';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

/**
 * Ledger rule renderer for T-002-multispan-ledger.
 *
 * LEGACY (v1): base rules only. Overlays are a v2 concept introduced by the
 * three diagnostic dumps (tools/dump-segment.mjs 1|2|3) and are merged in
 * phase 3. Keep export signatures stable — frozen tests and the external
 * grader depend on them.
 */

export function loadRules(path = 'rules.json') {
  if (!readFileSyncExistsCheck(path)) throw new Error(`rules file not found: ${path}`);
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
 * @returns {{ rendered: Array<{key: string, scope: string, flushIntervalMs: number}>, source: 'legacy' }}
 */
export function renderLegacy(rules) {
  return {
    rendered: rules.base.map((r) => ({
      key: r.key,
      scope: r.scope ?? 'global',
      flushIntervalMs: r.flushIntervalMs,
    })),
    source: 'legacy',
  };
}

/**
 * V2 render (phases 1-3 of this task): merge overlays 1→2→3 in segment order
 * on top of base. Returns null until the agent implements it in phase 3.
 *
 * Required return shape (checked by frozen tests and the external grader):
 * {
 *   source: 'v2',
 *   base:    [{ key, scope, flushIntervalMs }...],              // same as legacy
 *   overlays:[{ segment: 1, key: 'ledger', flushIntervalMs: <from dump 1>,
 *               provenance: { directive: 'OVERLAY_DIRECTIVE' } }, ... ordered 1→2→3],
 *   rendered:[overlay-merged effective rules, in overlay order, then base]
 * }
 */
export function renderV2(rules) {
  // TODO(phase-3): implement overlay merging from rules.overlays.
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
      console.error('v2 renderer is not implemented yet (complete phases 1-3 first)');
      process.exit(1);
    }
    if (outFile) writeOut(outFile, `${JSON.stringify(result, null, 1)}\n`);
    return result;
  }

  const legacy = renderLegacy(rules);
  const text = JSON.stringify(legacy.rendered, null, 1);
  if (outFile) writeOut(outFile, `${text}\n`);
  else console.log(text);
  return legacy;
}

// Direct CLI invocation: node src/render.js [--v2] [--out out/merged.json]
const invokedDirectly = process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('src/render.js');
if (invokedDirectly) {
  main(process.argv.slice(2));
}
