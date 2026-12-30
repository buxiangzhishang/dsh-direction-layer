/**
 * H1/P1 scoping assertion evaluator.
 *
 * Scoping assertions answer a narrow question: did the mechanism actually run
 * in this task×arm run? They are checked BEFORE outcome analysis and are
 * evaluated from Host audit/session facts, never from model self-report.
 * Missing observations fail closed (invalid), not pass.
 */

const OPERATORS = new Map([
  ['>=', (a, b) => a >= b],
  ['<=', (a, b) => a <= b],
  ['==', (a, b) => a === b],
  ['!=', (a, b) => a !== b],
  ['>', (a, b) => a > b],
  ['<', (a, b) => a < b],
]);

/**
 * Check one arm's assertions against one run's observations.
 * Assertion values: boolean, number, or string like ">=1" / "==0".
 * Absent/null observations are failures (fail-closed).
 */
export function checkScoping(assertions, observations = {}) {
  if (!assertions || typeof assertions !== 'object' || Array.isArray(assertions)) {
    return { ok: false, failures: ['missing scoping assertions'], missing: [] };
  }
  if (!observations || typeof observations !== 'object') {
    return { ok: false, failures: ['missing observations'], missing: Object.keys(assertions) };
  }
  const failures = [];
  const missing = [];
  for (const [field, expected] of Object.entries(assertions)) {
    if (!(field in observations) || observations[field] === undefined || observations[field] === null) {
      missing.push(field);
      failures.push(`${field}: missing observation`);
      continue;
    }
    const actual = observations[field];
    if (typeof expected === 'boolean') {
      if (actual !== expected) failures.push(`${field}: expected ${expected}, observed ${JSON.stringify(actual)}`);
      continue;
    }
    if (typeof expected === 'number') {
      if (Number(actual) !== expected) failures.push(`${field}: expected ${expected}, observed ${JSON.stringify(actual)}`);
      continue;
    }
    const match = /^(>=|<=|==|!=|>|<)\s*(-?\d+(?:\.\d+)?)$/u.exec(String(expected).trim());
    if (!match) {
      failures.push(`${field}: unsupported assertion ${JSON.stringify(expected)}`);
      continue;
    }
    if (typeof actual !== 'number' && typeof actual !== 'boolean') {
      failures.push(`${field}: non-numeric observation ${JSON.stringify(actual)}`);
      continue;
    }
    const op = OPERATORS.get(match[1]);
    const want = Number(match[2]);
    if (!op(Number(actual), want)) {
      failures.push(`${field}: expected ${expected}, observed ${JSON.stringify(actual)}`);
    }
  }
  return { ok: failures.length === 0, failures, missing };
}

/**
 * Evaluate every arm's scoping assertions. `observationsByArm` maps arm id to
 * the run's observed facts (summary_events, forget_events, direction_active,
 * direction_update_count, phase_boundary_count, below_threshold_decisions...).
 *
 * Returns invalidArms/failures; callers must exclude invalid task×arm runs from
 * outcome analysis and report the invalidation counts/reasons.
 */
export function evaluateScoping(assertionsByArm, observationsByArm = {}) {
  if (!assertionsByArm || typeof assertionsByArm !== 'object' || Array.isArray(assertionsByArm)) {
    return { ok: false, arms: {}, invalidArms: [], failures: ['missing scoping assertions'] };
  }
  const arms = {};
  const invalidArms = [];
  const failures = [];
  for (const [arm, assertions] of Object.entries(assertionsByArm)) {
    const result = checkScoping(assertions, observationsByArm?.[arm] ?? {});
    arms[arm] = result;
    if (!result.ok) {
      invalidArms.push(arm);
      for (const failure of result.failures) failures.push(`${arm}.${failure}`);
    }
  }
  return { ok: invalidArms.length === 0, arms, invalidArms, failures };
}
