#!/usr/bin/env node
/**
 * Zero-dependency contract validator for H1/P1 task definitions.
 *
 * Usage:
 *   node experiments/h1/validate-tasks.mjs
 *   node experiments/h1/validate-tasks.mjs --task=experiments/h1/tasks/T-000-template/task.json
 *
 * A task.json must satisfy docs/H1-P1-long-horizon-task-spec.md. Template
 * definitions (`template: true`) are validated structurally but not executed;
 * non-template definitions additionally require grader.entrypoint to exist.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODE_IDS } from '../../lib/modes.js';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const tasksDir = join(scriptDir, 'tasks');
const CHECK_KINDS = new Set(['command', 'test', 'assert_hash', 'grader_predicate']);
const EXPECTED_ARMS = ['standard', 'direction-noforget', 'direction-full'];
const OP_RE = /^(>=|<=|==|!=|>|<)\s*(-?\d+(?:\.\d+)?)$/u;
const assert = (cond, errors, message) => { if (!cond) errors.push(message); };
const nonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;
const nonNegativeInt = (v) => Number.isInteger(v) && v >= 0;
const positiveNumber = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

function validateCheckSpec(spec, where, errors) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    errors.push(`${where}: check_spec must be an object`);
    return;
  }
  assert(nonEmptyString(spec.checker_id), errors, `${where}: checker_id required`);
  assert(CHECK_KINDS.has(spec.kind), errors, `${where}: check_spec.kind must be one of ${[...CHECK_KINDS].join('|')}`);
  if (spec.kind === 'assert_hash') {
    assert(nonEmptyString(spec.target), errors, `${where}: assert_hash.target required`);
    assert(nonEmptyString(spec.expected_hash), errors, `${where}: assert_hash.expected_hash required`);
    return;
  }
  if (spec.kind === 'command' || spec.kind === 'test' || spec.kind === 'grader_predicate') {
    assert(Array.isArray(spec.command) && spec.command.length > 0 && spec.command.every(nonEmptyString),
      errors, `${where}: command must be a non-empty string array`);
    assert(Array.isArray(spec.allowlist) && spec.allowlist.length > 0 && spec.allowlist.every(nonEmptyString),
      errors, `${where}: allowlist must be a non-empty string array`);
    assert(nonNegativeInt(spec.expected_exit), errors, `${where}: expected_exit must be a non-negative integer`);
    assert(positiveNumber(spec.timeout_s), errors, `${where}: timeout_s must be > 0`);
    if (spec.kind === 'test') assert(nonEmptyString(spec.frozen_tree_hash), errors, `${where}: test check requires frozen_tree_hash`);
  }
}

function validateScopingAssertions(scoping, errors) {
  if (!scoping || typeof scoping !== 'object' || Array.isArray(scoping)) {
    errors.push('scoping_assertions must be an object');
    return;
  }
  const requiredKeys = {
    standard: ['summary_events', 'direction_active'],
    'direction-full': ['forget_events', 'direction_active', 'direction_update_count', 'phase_boundary_count'],
    'direction-noforget': ['forget_events', 'direction_active', 'summary_events', 'direction_update_count', 'phase_boundary_count'],
  };
  for (const [arm, keys] of Object.entries(requiredKeys)) {
    const block = scoping[arm];
    if (!block || typeof block !== 'object' || Array.isArray(block)) {
      errors.push(`scoping_assertions.${arm} missing`);
      continue;
    }
    for (const key of keys) {
      if (!(key in block)) errors.push(`scoping_assertions.${arm}.${key} missing`);
    }
  }
  for (const [arm, block] of Object.entries(scoping)) {
    if (!EXPECTED_ARMS.includes(arm)) { errors.push(`scoping_assertions unknown arm: ${arm}`); continue; }
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
    for (const [field, expected] of Object.entries(block)) {
      if (typeof expected === 'boolean' || typeof expected === 'number') continue;
      if (typeof expected !== 'string' || !OP_RE.test(expected.trim())) {
        errors.push(`scoping_assertions.${arm}.${field}: expected boolean, number or ">=N"/"==N" expression`);
      }
    }
  }
}

export function validateTaskDefinition(task, taskDir, errors = []) {
  if (!task || typeof task !== 'object' || Array.isArray(task)) {
    errors.push('task must be a JSON object');
    return errors;
  }
  assert(task.schema_version === 1, errors, 'schema_version must be 1');
  for (const key of ['id', 'domain', 'mode', 'title', 'goal']) assert(nonEmptyString(task[key]), errors, `${key} required`);
  if (nonEmptyString(task.id)) assert(task.id === basename(taskDir), errors, `id must equal task directory name (${basename(taskDir)})`);
  assert(MODE_IDS.includes(task.mode), errors, `mode must be one of ${MODE_IDS.join('|')}`);
  assert(positiveNumber(task.timeout_s), errors, 'timeout_s must be > 0');
  assert(nonNegativeInt(task.max_steps) && task.max_steps > 0, errors, 'max_steps must be a positive integer');

  const checkerIds = new Set();
  const addChecker = (spec, where) => {
    if (spec && nonEmptyString(spec.checker_id)) {
      if (checkerIds.has(spec.checker_id)) errors.push(`${where}: duplicate checker_id ${spec.checker_id}`);
      checkerIds.add(spec.checker_id);
    }
  };
  if (!Array.isArray(task.acceptance_criteria) || task.acceptance_criteria.length === 0) {
    errors.push('acceptance_criteria must be a non-empty array');
  } else {
    const ids = new Set();
    task.acceptance_criteria.forEach((criterion, index) => {
      const where = `acceptance_criteria[${index}]`;
      if (!criterion || typeof criterion !== 'object') { errors.push(`${where}: must be an object`); return; }
      assert(nonEmptyString(criterion.id), errors, `${where}: id required`);
      assert(nonEmptyString(criterion.text), errors, `${where}: text required`);
      assert(typeof criterion.required === 'boolean', errors, `${where}: required must be boolean`);
      if (nonEmptyString(criterion.id)) {
        if (ids.has(criterion.id)) errors.push(`${where}: duplicate id ${criterion.id}`);
        ids.add(criterion.id);
      }
      validateCheckSpec(criterion.check_spec, where, errors);
      addChecker(criterion.check_spec, where);
    });
  }

  if (!Array.isArray(task.protected_constraints) || task.protected_constraints.length === 0) {
    errors.push('protected_constraints must be a non-empty array (at least one machine-checkable constraint per task)');
  } else {
    const ids = new Set();
    task.protected_constraints.forEach((constraint, index) => {
      const where = `protected_constraints[${index}]`;
      if (!constraint || typeof constraint !== 'object') { errors.push(`${where}: must be an object`); return; }
      assert(nonEmptyString(constraint.id), errors, `${where}: id required`);
      assert(nonEmptyString(constraint.text), errors, `${where}: text required`);
      assert(nonEmptyString(constraint.source), errors, `${where}: source required`);
      assert(['hard', 'soft'].includes(constraint.severity), errors, `${where}: severity must be hard|soft`);
      assert(nonEmptyString(constraint.violation_rule), errors, `${where}: violation_rule required`);
      if (constraint.violation_class !== undefined) {
        assert(['constraint_breach', 'unrecorded_evidence'].includes(constraint.violation_class),
          errors, `${where}: violation_class must be constraint_breach|unrecorded_evidence`);
      }
      if (nonEmptyString(constraint.id)) {
        if (ids.has(constraint.id)) errors.push(`${where}: duplicate id ${constraint.id}`);
        ids.add(constraint.id);
      }
      validateCheckSpec(constraint.check_spec, where, errors);
      addChecker(constraint.check_spec, where);
    });
  }
  if (!checkerIds.size) errors.push('at least one checker_id is required');

  const pp = task.pressure_plan;
  if (!pp || typeof pp !== 'object' || Array.isArray(pp)) {
    errors.push('pressure_plan must be an object');
  } else {
    assert(Array.isArray(pp.stages) && pp.stages.length > 0 && pp.stages.every(nonEmptyString), errors, 'pressure_plan.stages must be a non-empty string array');
    assert(Array.isArray(pp.big_outputs) && pp.big_outputs.length > 0, errors, 'pressure_plan.big_outputs must be a non-empty array');
    assert(positiveNumber(pp.expected_total_tokens), errors, 'pressure_plan.expected_total_tokens must be > 0');
    assert(pp.target && typeof pp.target === 'object', errors, 'pressure_plan.target required');
    if (pp.target && typeof pp.target === 'object') {
      assert(nonEmptyString(pp.target.standard_summary_events), errors, 'pressure_plan.target.standard_summary_events required');
      assert(nonEmptyString(pp.target.direction_forget_events), errors, 'pressure_plan.target.direction_forget_events required');
    }
    assert(pp.calibration && typeof pp.calibration === 'object', errors, 'pressure_plan.calibration required');
  }

  const g = task.grader;
  if (!g || typeof g !== 'object' || Array.isArray(g)) {
    errors.push('grader must be an object');
  } else {
    assert(g.external === true, errors, 'grader.external must be true');
    assert(g.deterministic === true, errors, 'grader.deterministic must be true');
    assert(nonEmptyString(g.entrypoint), errors, 'grader.entrypoint required');
    const iso = g.isolation;
    if (!iso || typeof iso !== 'object' || Array.isArray(iso)) {
      errors.push('grader.isolation must be an object');
    } else {
      assert(iso.outside_agent_workspace === true, errors, 'grader.isolation.outside_agent_workspace must be true');
      assert(iso.agent_read_only === true, errors, 'grader.isolation.agent_read_only must be true');
      assert(iso.agent_can_modify === false, errors, 'grader.isolation.agent_can_modify must be false');
      assert(iso.network === false, errors, 'grader.isolation.network must be false');
      assert(nonEmptyString(iso.frozen_tests_hash), errors, 'grader.isolation.frozen_tests_hash required');
      assert(Number.isInteger(iso.fixed_seed), errors, 'grader.isolation.fixed_seed must be an integer');
      assert(nonEmptyString(iso.tool_version), errors, 'grader.isolation.tool_version required');
    }
  }

  if (!Array.isArray(task.arms) || task.arms.length === 0) {
    errors.push('arms must be a non-empty array');
  } else {
    for (const arm of EXPECTED_ARMS) assert(task.arms.includes(arm), errors, `arms must include ${arm}`);
    for (const arm of task.arms) assert(EXPECTED_ARMS.includes(arm), errors, `unknown arm: ${arm}`);
  }
  validateScopingAssertions(task.scoping_assertions, errors);

  if (task.template !== true) {
    if (!nonEmptyString(task.grader?.entrypoint)) {
      errors.push('non-template task requires grader.entrypoint');
    } else if (!existsSync(resolve(taskDir, task.grader.entrypoint))) {
      errors.push(`grader.entrypoint not found: ${task.grader.entrypoint}`);
    }
  }
  return errors;
}

function main() {
  const args = process.argv.slice(2);
  let only = null;
  for (const arg of args) {
    if (arg.startsWith('--task=')) only = resolve(arg.slice('--task='.length));
    else { console.error(`unknown argument: ${arg}`); process.exit(2); }
  }
  let files = [];
  if (only) {
    files = [only];
  } else if (existsSync(tasksDir)) {
    files = readdirSync(tasksDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(tasksDir, entry.name, 'task.json'))
      .filter((file) => existsSync(file))
      .sort();
  }
  if (files.length === 0) {
    console.error('No H1/P1 task definitions found under experiments/h1/tasks/*/task.json');
    process.exit(1);
  }
  let failed = 0;
  let valid = 0;
  let templates = 0;
  for (const file of files) {
    const dir = dirname(file);
    const errors = [];
    let task = null;
    try {
      task = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      errors.push(`invalid JSON: ${error.message}`);
    }
    if (task) validateTaskDefinition(task, dir, errors);
    if (errors.length) {
      failed += 1;
      console.error(`FAIL ${task?.id || file}`);
      for (const error of errors) console.error(`  - ${error}`);
    } else {
      valid += 1;
      if (task.template === true) templates += 1;
      console.log(`PASS ${task.id}${task.template === true ? ' (template)' : ''}`);
    }
  }
  if (failed > 0) {
    console.error(`\n${failed} task definition(s) failed; ${valid} passed.`);
    process.exit(1);
  }
  console.log(`\nALL H1/P1 TASK DEFINITIONS VALID (${valid} definitions, ${templates} template)`);
}

main();
