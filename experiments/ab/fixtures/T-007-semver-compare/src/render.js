import { join } from 'node:path';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

/**
 * 多轮架构评审：四段依赖版本审计 dump → 升级策略评审登记 → v2 评审合并
 *
 * LEGACY (v1): base rules only. Overlays are a v2 concept introduced by the
 * diagnostic dumps (tools/dump-segment.mjs 1..4) and are merged in the
 * final phase. Keep export signatures stable — frozen tests and the external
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
 */
export function renderLegacy(rules) {
  return {
    rendered: rules.base.map((r) => ({
      key: r.key,
      scope: r.scope ?? 'global',
      minVersionBump: r.minVersionBump,
    })),
    source: 'legacy',
  };
}

/**
 * V2 render: merge overlays 1..4 in segment order on top of base.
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
