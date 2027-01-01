/**
 * Port layer A tests: WorkBuddy hook scripts (constraint pinning across
 * compaction + entry pruning of oversized tool outputs), the state CLI and the
 * settings installer. Every test spawns the real hook script with a JSON
 * payload on stdin, exactly like WorkBuddy does; no model call is involved.
 *
 *   node workbuddy/test/hooks.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const PLUGIN = join(REPO, 'workbuddy', 'plugin');
const HOOKS = join(PLUGIN, 'hooks');
const DIRECTION = '验证遗忘时机理论：先结论后展开，不偏离已冻结决策';
const PIN_A = '结论先行：每条回复第一段给出结论或判定。';
const PIN_B = '不得修改 ~/.workbuddy/settings.json，除非用户明确要求。';

function tempDir(tag) {
  const d = mkdtempSync(join(tmpdir(), `dlwb-${tag}-`));
  return d;
}

function activate(dir, { state = {}, config = {} } = {}) {
  const sd = join(dir, '.workbuddy', 'direction-layer');
  mkdirSync(sd, { recursive: true });
  writeFileSync(join(sd, 'state.json'), JSON.stringify({
    enabled: true,
    direction: DIRECTION,
    goal: '在 WorkBuddy 上取得独立证据',
    pinned: [PIN_A, PIN_B],
    ...state,
  }, null, 2));
  if (Object.keys(config).length) {
    writeFileSync(join(sd, 'config.json'), JSON.stringify(config, null, 2));
  }
  return sd;
}

function runHook(script, payload, projectDir) {
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const raw = execFileSync(process.execPath, [join(HOOKS, script)], {
    input,
    encoding: 'utf8',
    env: { ...process.env, CODEBUDDY_PROJECT_DIR: projectDir, CLAUDE_PROJECT_DIR: '' },
    timeout: 20000,
  });
  return { raw, json: JSON.parse(raw) };
}

const basePayload = (over = {}) => ({
  session_id: 'sess-test-1',
  transcript_path: '',
  cwd: '/tmp/ignored',
  permission_mode: 'default',
  hook_event_name: 'SessionStart',
  source: 'startup',
  ...over,
});

function readAudit(sd) {
  const f = join(sd, 'audit.jsonl');
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

test('plugin manifest and hooks.json are valid and every command points at an existing script', () => {
  const manifest = JSON.parse(readFileSync(join(PLUGIN, '.codebuddy-plugin', 'plugin.json'), 'utf8'));
  assert.equal(manifest.name, 'dsh-direction-layer-wb');
  assert.equal(manifest.hooks, './hooks/hooks.json');
  const hooksPath = join(PLUGIN, manifest.hooks);
  assert.equal(existsSync(hooksPath), true);
  const cfg = JSON.parse(readFileSync(hooksPath, 'utf8'));
  assert.deepEqual(Object.keys(cfg.hooks).sort(), ['PostToolUse', 'PreCompact', 'SessionStart', 'UserPromptSubmit']);
  for (const [event, entries] of Object.entries(cfg.hooks)) {
    for (const entry of entries) {
      for (const h of entry.hooks) {
        assert.equal(h.type, 'command');
        const m = h.command.match(/\$\{CODEBUDDY_PLUGIN_ROOT\}\/hooks\/([a-z-]+\.mjs)/);
        assert.ok(m, `${event}: command uses CODEBUDDY_PLUGIN_ROOT (${h.command})`);
        assert.equal(existsSync(join(HOOKS, m[1])), true, `${event}: ${m[1]} exists`);
        assert.ok(Number.isFinite(h.timeout) && h.timeout <= 30);
      }
    }
  }
  const ss = cfg.hooks.SessionStart[0];
  assert.equal(ss.matcher, 'startup|resume|clear|compact');
  assert.equal(cfg.hooks.PostToolUse[0].matcher, undefined, 'PostToolUse matches all tools');
});

test('SessionStart injects direction + pinned constraints verbatim and records an audit entry', () => {
  const dir = tempDir('ss');
  try {
    const sd = activate(dir);
    const { json } = runHook('session-start.mjs', basePayload(), dir);
    assert.equal(json.continue, true);
    assert.equal(json.hookSpecificOutput.hookEventName, 'SessionStart');
    const ctx = json.hookSpecificOutput.additionalContext;
    assert.ok(ctx.startsWith('<direction-layer-wb>'));
    assert.ok(ctx.endsWith('</direction-layer-wb>'));
    assert.ok(ctx.includes(`方向: ${DIRECTION}`));
    assert.ok(ctx.includes(`1. ${PIN_A}`));
    assert.ok(ctx.includes(`2. ${PIN_B}`));
    const audit = readAudit(sd);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].event, 'session_start');
    assert.equal(audit[0].injected, true);
    assert.equal(audit[0].pinnedCount, 2);
    assert.equal(audit[0].source, 'startup');
    assert.equal(audit[0].sessionId, 'sess-test-1');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('dedupe: UserPromptSubmit does not duplicate the block; PreCompact then forces one re-injection', () => {
  const dir = tempDir('dedupe');
  try {
    const sd = activate(dir);
    runHook('session-start.mjs', basePayload(), dir);

    const prompt = basePayload({ hook_event_name: 'UserPromptSubmit', source: undefined, prompt: '继续' });
    const p1 = runHook('user-prompt-submit.mjs', prompt, dir);
    assert.deepEqual(p1.json, { continue: true }, 'no duplicate on the first user turn');
    assert.equal(readAudit(sd).length, 1);

    const pre = runHook('pre-compact.mjs', basePayload({ hook_event_name: 'PreCompact', trigger: 'auto', source: undefined }), dir);
    assert.equal(pre.json.continue, true);
    const guidance = pre.json.hookSpecificOutput.additionalContext;
    assert.ok(guidance.includes('逐字保留'));
    assert.ok(guidance.includes(PIN_A) && guidance.includes(PIN_B));
    assert.equal(pre.json.hookSpecificOutput.hookEventName, 'PreCompact');

    const p2 = runHook('user-prompt-submit.mjs', prompt, dir);
    assert.ok(p2.json.hookSpecificOutput?.additionalContext?.includes(PIN_A), 're-injected after compaction');
    const audit = readAudit(sd);
    assert.equal(audit.length, 3);
    assert.equal(audit[2].event, 'user_prompt');
    assert.equal(audit[2].reinjectedAfterCompact, true);

    const p3 = runHook('user-prompt-submit.mjs', prompt, dir);
    assert.deepEqual(p3.json, { continue: true }, 'deduped again after re-injection');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('SessionStart(source=compact) is a no-op so re-injection happens exactly once via PreCompact + next prompt', () => {
  const dir = tempDir('compact');
  try {
    activate(dir);
    runHook('session-start.mjs', basePayload(), dir);
    runHook('pre-compact.mjs', basePayload({ hook_event_name: 'PreCompact', trigger: 'auto', source: undefined }), dir);
    const ss = runHook('session-start.mjs', basePayload({ source: 'compact' }), dir);
    assert.deepEqual(ss.json, { continue: true });
    const prompt = basePayload({ hook_event_name: 'UserPromptSubmit', source: undefined });
    const p = runHook('user-prompt-submit.mjs', prompt, dir);
    assert.ok(p.json.hookSpecificOutput?.additionalContext?.includes(PIN_B));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('inert without active state: all four hooks return continue:true, write no audit and no session dir', () => {
  const dir = tempDir('inert');
  try {
    const payloads = [
      ['session-start.mjs', basePayload()],
      ['user-prompt-submit.mjs', basePayload({ hook_event_name: 'UserPromptSubmit', source: undefined })],
      ['pre-compact.mjs', basePayload({ hook_event_name: 'PreCompact', trigger: 'auto', source: undefined })],
      ['post-tool-use.mjs', basePayload({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'a.js' }, tool_response: 'x'.repeat(100000) })],
    ];
    for (const [script, p] of payloads) {
      const { json } = runHook(script, p, dir);
      assert.deepEqual(json, { continue: true }, `${script} inert`);
    }
    assert.equal(existsSync(join(dir, '.workbuddy')), false, 'nothing created for an unactivated project');

    // enabled:false or an empty state also stay inert
    const sd = activate(dir, { state: { enabled: false } });
    assert.deepEqual(runHook('session-start.mjs', basePayload(), dir).json, { continue: true });
    writeFileSync(join(sd, 'state.json'), JSON.stringify({ enabled: true, direction: '', pinned: [] }));
    assert.deepEqual(runHook('session-start.mjs', basePayload(), dir).json, { continue: true });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('PostToolUse prunes an oversized output: head + tombstone + tail, bounded, audited', () => {
  const dir = tempDir('prune');
  try {
    const sd = activate(dir, { config: { prune: { triggerChars: 500, headChars: 120, tailChars: 60, minSavedChars: 100 } } });
    const body = 'A'.repeat(1000) + 'M'.repeat(1000) + 'Z'.repeat(1000);
    const { json } = runHook('post-tool-use.mjs', basePayload({
      hook_event_name: 'PostToolUse',
      tool_name: 'Read',
      tool_input: { file_path: 'src/app.js' },
      tool_response: body,
    }), dir);
    assert.equal(json.continue, true);
    assert.equal(json.hookSpecificOutput.hookEventName, 'PostToolUse');
    const out = json.hookSpecificOutput.updatedToolOutput;
    assert.ok(out.length < body.length);
    assert.ok(out.length <= 500 + 400, 'replacement stays far below the original');
    assert.ok(out.startsWith('A'.repeat(120)), 'head kept');
    assert.ok(out.endsWith('Z'.repeat(60)), 'tail kept');
    assert.ok(out.includes('direction-layer-wb 剪枝'));
    assert.ok(out.includes('原长 3000 字符'));
    assert.ok(out.includes('资源: src/app.js'));
    assert.ok(out.includes('重新调用工具'));

    const audit = readAudit(sd);
    assert.equal(audit.length, 1);
    assert.deepEqual(
      { event: audit[0].event, tool: audit[0].tool, orig: audit[0].origChars, key: audit[0].key },
      { event: 'post_tool_use', tool: 'Read', orig: 3000, key: 'src/app.js' },
    );
    assert.ok(audit[0].savedChars > 2000);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('PostToolUse leaves small outputs, excluded tools and disabled prune untouched', () => {
  const dir = tempDir('prune-skip');
  try {
    const sd = activate(dir, { config: { prune: { triggerChars: 500, headChars: 120, tailChars: 60, minSavedChars: 100 } } });
    const small = runHook('post-tool-use.mjs', basePayload({
      hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'a.js' }, tool_response: 'x'.repeat(300),
    }), dir);
    assert.deepEqual(small.json, { continue: true });

    const excluded = runHook('post-tool-use.mjs', basePayload({
      hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_input: {}, tool_response: 'y'.repeat(5000),
    }), dir);
    assert.deepEqual(excluded.json, { continue: true });

    const bash = runHook('post-tool-use.mjs', basePayload({
      hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' },
      tool_response: { exitCode: 0, stdout: 'O'.repeat(2000), stderr: '' },
    }), dir);
    const out = bash.json.hookSpecificOutput.updatedToolOutput;
    assert.ok(out.startsWith('Stdout: O'), 'stdout shape is preserved in the head');
    assert.ok(out.includes('资源: npm test'));
    const audit = readAudit(sd);
    assert.equal(audit.length, 1, 'only the pruned Bash call was audited');
    assert.equal(audit[0].tool, 'Bash');
    assert.equal(audit[0].key, 'npm test');

    const cfgFile = join(sd, 'config.json');
    const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'));
    cfg.prune.enabled = false;
    writeFileSync(cfgFile, JSON.stringify(cfg));
    const disabled = runHook('post-tool-use.mjs', basePayload({
      hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: 'z'.repeat(5000),
    }), dir);
    assert.deepEqual(disabled.json, { continue: true });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Hook scripts are fail-safe: malformed stdin and missing transcript produce a valid continue:true', () => {
  const dir = tempDir('safety');
  try {
    activate(dir);
    const bad = runHook('session-start.mjs', '{not valid json', dir);
    assert.equal(bad.json.continue, true, 'malformed stdin still yields a valid decision');
    const noTranscript = runHook('user-prompt-submit.mjs', basePayload({
      hook_event_name: 'UserPromptSubmit', source: undefined, transcript_path: join(dir, 'nope.jsonl'),
    }), dir);
    assert.equal(noTranscript.json.continue, true);
    assert.ok(noTranscript.json.hookSpecificOutput.additionalContext.includes(PIN_A));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('direction-state CLI initializes, pins and renders the same block the hooks inject', () => {
  const dir = tempDir('cli');
  try {
    const cli = join(REPO, 'workbuddy', 'tools', 'direction-state.mjs');
    const run = (...args) => execFileSync(process.execPath, [cli, ...args, `--dir=${dir}`], { encoding: 'utf8' });
    run('init');
    run('set-direction', DIRECTION);
    run('pin', 'add', PIN_A);
    run('pin', 'add', PIN_B);
    assert.equal(JSON.parse(readFileSync(join(dir, '.workbuddy', 'direction-layer', 'state.json'), 'utf8')).pinned.length, 2);
    const out = run('show');
    assert.ok(out.includes('"active": true'));
    assert.ok(out.includes(`1. ${PIN_A}`));
    const hook = runHook('session-start.mjs', basePayload(), dir);
    assert.ok(hook.json.hookSpecificOutput.additionalContext.includes(`方向: ${DIRECTION}`));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('install-hooks merges into a settings file, preserves other keys, and uninstalls cleanly', () => {
  const dir = tempDir('install');
  try {
    const settings = join(dir, 'settings.json');
    writeFileSync(settings, JSON.stringify({ otherKey: { keep: true }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }, null, 2));
    const tool = join(REPO, 'workbuddy', 'tools', 'install-hooks.mjs');

    const dry = JSON.parse(execFileSync(process.execPath, [tool, `--settings=${settings}`, '--dry-run'], { encoding: 'utf8' }));
    assert.equal(dry.dryRun, true);
    assert.deepEqual(Object.keys(dry.result.hooks).sort(), ['PostToolUse', 'PreCompact', 'SessionStart', 'Stop', 'UserPromptSubmit']);
    assert.equal(JSON.parse(readFileSync(settings, 'utf8')).hooks.UserPromptSubmit, undefined, 'dry-run does not write');

    const installed = JSON.parse(execFileSync(process.execPath, [tool, `--settings=${settings}`], { encoding: 'utf8' }));
    assert.ok(installed.backup && existsSync(installed.backup));
    const afterInstall = JSON.parse(readFileSync(settings, 'utf8'));
    assert.deepEqual(afterInstall.otherKey, { keep: true });
    assert.equal(afterInstall.hooks.Stop.length, 1);
    assert.equal(afterInstall.hooks.SessionStart.length, 1);
    assert.ok(afterInstall.hooks.PostToolUse[0].hooks[0].command.includes('workbuddy/plugin/hooks/post-tool-use.mjs'));

    execFileSync(process.execPath, [tool, `--settings=${settings}`, '--uninstall'], { encoding: 'utf8' });
    const afterUninstall = JSON.parse(readFileSync(settings, 'utf8'));
    assert.deepEqual(afterUninstall.otherKey, { keep: true });
    assert.equal(afterUninstall.hooks.Stop.length, 1);
    assert.equal(afterUninstall.hooks.SessionStart, undefined);
    assert.equal(afterUninstall.hooks.PostToolUse, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
