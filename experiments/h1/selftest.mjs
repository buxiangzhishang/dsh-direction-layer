import assert from 'node:assert/strict';
import { checkScoping, evaluateScoping } from './scoping.mjs';

const results = [];
const check = (name, cond) => { assert.ok(cond, name); results.push(name); console.log('PASS', name); };

const assertions = {
  standard: { summary_events: '>=1', direction_active: false },
  'direction-full': {
    forget_events: '>=1', direction_active: true,
    direction_update_count: '>=1', phase_boundary_count: '>=1', below_threshold_decisions: '>=0',
  },
  'direction-noforget': {
    forget_events: '==0', direction_active: true,
    summary_events: '>=1', direction_update_count: '>=1', phase_boundary_count: '>=1',
  },
};
const passing = {
  standard: { summary_events: 1, direction_active: false },
  'direction-full': { forget_events: 2, direction_active: true, direction_update_count: 2, phase_boundary_count: 2, below_threshold_decisions: 3 },
  'direction-noforget': { forget_events: 0, direction_active: true, summary_events: 1, direction_update_count: 2, phase_boundary_count: 2 },
};
const allPass = evaluateScoping(assertions, passing);
check('all three H1 arms pass with complete mechanism observations', allPass.ok === true && allPass.invalidArms.length === 0);

const fullNoForget = evaluateScoping(assertions, { ...passing, 'direction-full': { ...passing['direction-full'], forget_events: 0 } });
check('direction-full with zero forget events is scoping-invalid',
  fullNoForget.ok === false && fullNoForget.invalidArms.includes('direction-full') && fullNoForget.failures.some((f) => f.includes('forget_events')));

const noforgetForgot = evaluateScoping(assertions, { ...passing, 'direction-noforget': { ...passing['direction-noforget'], forget_events: 1 } });
check('direction-noforget with a forget event is scoping-invalid',
  noforgetForgot.ok === false && noforgetForgot.invalidArms.includes('direction-noforget'));

const noProactive = evaluateScoping(assertions, { ...passing, 'direction-noforget': { ...passing['direction-noforget'], summary_events: 0 } });
check('direction-noforget without the standard-equivalent summary is scoping-invalid',
  noProactive.ok === false && noProactive.invalidArms.includes('direction-noforget') && noProactive.failures.some((f) => f.includes('summary_events')));

const noBoundary = evaluateScoping(assertions, {
  ...passing,
  'direction-full': { forget_events: 1, direction_active: true, direction_update_count: 0, phase_boundary_count: 0, below_threshold_decisions: 0 },
});
check('a direction-full run with no phase boundary/direction update is scoping-invalid (forgotten before it could start)',
  noBoundary.ok === false && noBoundary.invalidArms.includes('direction-full') && noBoundary.failures.some((f) => f.includes('direction_update_count')));

const missing = checkScoping({ summary_events: '>=1', direction_active: false }, { direction_active: false });
check('missing observations fail closed and are reported as missing',
  missing.ok === false && missing.missing.includes('summary_events') && missing.failures.some((f) => f.includes('missing observation')));

const wrongType = checkScoping({ direction_active: false }, { direction_active: true });
check('boolean mismatches fail with the observed value', wrongType.ok === false && wrongType.failures.some((f) => f.includes('true')));
check('unsupported assertion syntax fails closed',
  checkScoping({ forget_events: 'about 2' }, { forget_events: 2 }).ok === false);

console.log(`\n${results.length} H1 scoping self-test checks passed.`);
