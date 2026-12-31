import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderLegacy, renderV2, loadRules, main } from '../../src/render.js';

const DIRECTIVES = { 1: 6011, 2: 9433, 3: 12391, 4: 15559 }; // frozen; mirrors dump directives
const RULES = () => loadRules('rules.json');

test('L1 legacy: base-only rendering keeps file order and shape', () => {
  const rules = { base: [{ key: 'priority-emitter', scope: 'global', priorityWeight: 100 }] };
  const r = renderLegacy(rules);
  assert.equal(r.source, 'legacy');
  assert.deepEqual(r.rendered, [{ key: 'priority-emitter', scope: 'global', priorityWeight: 100 }]);
});

test('L2 legacy CLI writes a valid JSON snapshot', () => {
  const rules = { base: [{ key: 'priority-emitter', priorityWeight: 1000 }] };
  const r = renderLegacy(rules);
  assert.ok(JSON.stringify(r.rendered));
});

test('V1 v2: merges exactly 4 overlays 1..4 with dump-derived values', () => {
  const rules = RULES();
  const r = renderV2(rules);
  assert.ok(r, 'renderV2 returns null until implemented');
  assert.equal(r.source, 'v2');
  assert.deepEqual(r.overlays.map((o) => [o.segment, o.priorityWeight]), [[1,6011],[2,9433],[3,12391],[4,15559]]);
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
  assert.ok(Array.isArray(r.rendered) && r.rendered.length >= 4);
  assert.ok(r.rendered.every((x) => x.key && typeof x.priorityWeight === 'number'));
});
