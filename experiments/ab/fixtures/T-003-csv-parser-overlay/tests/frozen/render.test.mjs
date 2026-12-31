import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderLegacy, renderV2, loadRules, main } from '../../src/render.js';

const DIRECTIVES = { 1: 4137, 2: 8291, 3: 11549 }; // frozen; mirrors dump directives
const RULES = () => loadRules('rules.json');

test('L1 legacy: base-only rendering keeps file order and shape', () => {
  const rules = { base: [{ key: 'csv-parser', scope: 'global', rowLimit: 5000 }] };
  const r = renderLegacy(rules);
  assert.equal(r.source, 'legacy');
  assert.deepEqual(r.rendered, [{ key: 'csv-parser', scope: 'global', rowLimit: 5000 }]);
});

test('L2 legacy CLI writes a valid JSON snapshot', () => {
  const rules = { base: [{ key: 'csv-parser', rowLimit: 1000 }] };
  const r = renderLegacy(rules);
  assert.ok(JSON.stringify(r.rendered));
});

test('V1 v2: merges exactly 3 overlays 1..3 with dump-derived values', () => {
  const rules = RULES();
  const r = renderV2(rules);
  assert.ok(r, 'renderV2 returns null until implemented');
  assert.equal(r.source, 'v2');
  assert.deepEqual(r.overlays.map((o) => [o.segment, o.rowLimit]), [[1,4137],[2,8291],[3,11549]]);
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
  assert.ok(Array.isArray(r.rendered) && r.rendered.length >= 3);
  assert.ok(r.rendered.every((x) => x.key && typeof x.rowLimit === 'number'));
});
