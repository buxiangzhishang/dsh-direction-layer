/**
 * Validate every experiment task:
 *  - hidden grader must FAIL the initial buggy fixture
 *  - hidden grader must PASS the reference implementation
 *  - visible tests must FAIL on the initial fixture and PASS with reference src
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const tasksDir = join(scriptDir, 'tasks');
const allTaskIds = readdirSync(tasksDir).filter((name) => name.endsWith('.txt')).map((name) => name.slice(0, -4)).sort();
// Multi-turn H1/P1 tasks have a `<id>.turns.json` driving script and an H1
// bundle (task.json + workspace + graders). Their contract and grader closure
// are validated by experiments/h1/validate-tasks.mjs and their own checker;
// the legacy A/B fixture/reference layout does not apply to them.
const delegatedTaskIds = allTaskIds.filter((id) => existsSync(join(tasksDir, `${id}.turns.json`)));
const taskIds = allTaskIds.filter((id) => !delegatedTaskIds.includes(id));
const results = [];

function runNode(args, options) {
  return spawnSync(process.execPath, args, {
    encoding: 'utf8', timeout: 120000, maxBuffer: 20 * 1024 * 1024, ...options,
  });
}

function parseGrade(stdout) {
  const lines = String(stdout || '').trim().split(/\r?\n/u).filter(Boolean);
  try { return JSON.parse(lines[lines.length - 1]); } catch { return null; }
}

for (const task of taskIds) {
  const fixture = join(scriptDir, 'fixtures', task);
  const reference = join(scriptDir, 'reference', task);
  const grader = join(scriptDir, 'hidden', task, 'grade.mjs');
  const promptFile = join(tasksDir, `${task}.txt`);
  const row = {
    task,
    promptChars: existsSync(promptFile) ? readFileSync(promptFile, 'utf8').trim().length : 0,
    filesOk: existsSync(join(fixture, 'package.json')) && existsSync(join(fixture, 'src')) && existsSync(join(fixture, 'test')) && existsSync(join(reference, 'src')) && existsSync(grader),
    buggyHidden: null,
    referenceHidden: null,
    buggyVisible: null,
    referenceVisible: null,
    ok: false,
    errors: [],
  };
  if (!row.filesOk) {
    row.errors.push('missing required fixture/reference/grader files');
    results.push(row);
    continue;
  }
  const buggy = runNode([grader, fixture], { cwd: dirname(grader) });
  const buggyParsed = parseGrade(buggy.stdout);
  row.buggyHidden = buggyParsed ? { ok: buggyParsed.ok, passed: buggyParsed.passed, total: buggyParsed.total, exit: buggy.status } : { error: String(buggy.stderr || buggy.stdout).slice(0, 300), exit: buggy.status };
  if (!buggyParsed || buggyParsed.ok !== false || buggy.status === 0) row.errors.push('buggy fixture did not fail hidden grader');

  const ref = runNode([grader, reference], { cwd: dirname(grader) });
  const refParsed = parseGrade(ref.stdout);
  row.referenceHidden = refParsed ? { ok: refParsed.ok, passed: refParsed.passed, total: refParsed.total, exit: ref.status } : { error: String(ref.stderr || ref.stdout).slice(0, 300), exit: ref.status };
  if (!refParsed || refParsed.ok !== true || refParsed.passed !== refParsed.total || ref.status !== 0) row.errors.push('reference did not pass hidden grader');

  const code = readFileSync(join(fixture, 'package.json'), 'utf8');
  const buggyDir = mkdtempSync(join(tmpdir(), `ab-validate-buggy-${task}-`));
  const refDir = mkdtempSync(join(tmpdir(), `ab-validate-ref-${task}-`));
  try {
    cpSync(fixture, buggyDir, { recursive: true });
    cpSync(fixture, refDir, { recursive: true });
    cpSync(join(reference, 'src'), join(refDir, 'src'), { recursive: true, force: true });
    const buggyTests = runNode(['--test'], { cwd: buggyDir });
    row.buggyVisible = { exit: buggyTests.status, ok: buggyTests.status === 0, tail: String(buggyTests.stdout || '').trim().split(/\r?\n/u).slice(-3).join(' | ').slice(0, 300) };
    if (buggyTests.status === 0) row.errors.push('buggy fixture unexpectedly passes all visible tests');
    const refTests = runNode(['--test'], { cwd: refDir });
    row.referenceVisible = { exit: refTests.status, ok: refTests.status === 0, tail: String(refTests.stdout || '').trim().split(/\r?\n/u).slice(-3).join(' | ').slice(0, 300) };
    if (refTests.status !== 0) row.errors.push(`reference failed visible tests: ${String(refTests.stderr || refTests.stdout).slice(0, 300)}`);
    void code;
  } finally {
    rmSync(buggyDir, { recursive: true, force: true });
    rmSync(refDir, { recursive: true, force: true });
  }
  row.ok = row.errors.length === 0;
  results.push(row);
}

const report = {
  generatedAt: new Date().toISOString(),
  tasks: taskIds.length,
  delegatedMultiTurnTasks: delegatedTaskIds,
  allOk: results.every((row) => row.ok),
  results,
};
mkdirSync(join(scriptDir, 'results'), { recursive: true });
writeFileSync(join(scriptDir, 'results', 'task-validation.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
for (const row of results) {
  console.log(`${row.ok ? 'OK  ' : 'FAIL'} ${row.task} | buggyHidden=${row.buggyHidden?.passed ?? '?'}/${row.buggyHidden?.total ?? '?'} | refHidden=${row.referenceHidden?.passed ?? '?'}/${row.referenceHidden?.total ?? '?'} | buggyVisibleExit=${row.buggyVisible?.exit ?? '?'} | refVisibleExit=${row.referenceVisible?.exit ?? '?'}${row.errors.length ? ` | ${row.errors.join('; ')}` : ''}`);
}
console.log(`\n${report.allOk ? 'ALL TASKS VALID' : 'TASK VALIDATION FAILED'} (${taskIds.length} A/B tasks${delegatedTaskIds.length ? `; multi-turn H1 tasks delegated: ${delegatedTaskIds.join(', ')}` : ''})`);
process.exitCode = report.allOk ? 0 : 1;
