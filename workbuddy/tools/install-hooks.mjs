/**
 * Register / unregister the direction-layer hooks in a WorkBuddy settings file
 * (~/.workbuddy/settings.json or <project>/.workbuddy/settings.json).
 *
 *   node workbuddy/tools/install-hooks.mjs --dry-run
 *   node workbuddy/tools/install-hooks.mjs                 # writes with a timestamped backup
 *   node workbuddy/tools/install-hooks.mjs --uninstall
 *
 * Options: --settings=<path> --plugin-root=<dir> --dry-run --uninstall
 *
 * The tool only touches the `hooks` key; every other settings key is preserved.
 * WorkBuddy's own /hooks panel reviews externally-edited hook configs.
 */
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PLUGIN_ROOT = resolve(HERE, '..', 'plugin');
const MARKER = /workbuddy\/plugin\/hooks\/(session-start|user-prompt-submit|pre-compact|post-tool-use)\.mjs/;

const EVENTS = [
  { event: 'SessionStart', matcher: 'startup|resume|clear|compact', script: 'session-start.mjs', timeout: 10 },
  { event: 'UserPromptSubmit', script: 'user-prompt-submit.mjs', timeout: 10 },
  { event: 'PreCompact', matcher: 'auto|manual', script: 'pre-compact.mjs', timeout: 10 },
  { event: 'PostToolUse', script: 'post-tool-use.mjs', timeout: 15 },
];

function parse(argv) {
  const o = { settings: join(homedir(), '.workbuddy', 'settings.json'), pluginRoot: DEFAULT_PLUGIN_ROOT, dryRun: false, uninstall: false };
  for (const a of argv) {
    if (a === '--dry-run') o.dryRun = true;
    else if (a === '--uninstall') o.uninstall = true;
    else if (a.startsWith('--settings=')) o.settings = resolve(a.slice(11));
    else if (a.startsWith('--plugin-root=')) o.pluginRoot = resolve(a.slice(14));
  }
  return o;
}

function isOurs(entry) {
  return Array.isArray(entry?.hooks) && entry.hooks.some((h) => typeof h?.command === 'string' && MARKER.test(h.command.replace(/\\/g, '/')));
}

function main() {
  const opt = parse(process.argv.slice(2));
  let settings = {};
  if (existsSync(opt.settings)) {
    try { settings = JSON.parse(readFileSync(opt.settings, 'utf8')); } catch (e) {
      console.error(`cannot parse ${opt.settings}: ${e.message}`);
      process.exit(2);
    }
  }
  const hooksKey = settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : {};
  const root = opt.pluginRoot.replace(/\\/g, '/');

  for (const { event, matcher, script, timeout } of EVENTS) {
    const existing = Array.isArray(hooksKey[event]) ? hooksKey[event] : [];
    const kept = existing.filter((e) => !isOurs(e));
    if (!opt.uninstall) {
      const command = `node "${root}/hooks/${script}"`;
      const entry = { ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command, timeout }] };
      kept.push(entry);
    }
    if (kept.length) hooksKey[event] = kept;
    else delete hooksKey[event];
  }
  settings.hooks = hooksKey;

  const summary = {
    settings: opt.settings,
    action: opt.uninstall ? 'uninstall' : 'install',
    dryRun: opt.dryRun,
    pluginRoot: root,
    events: Object.keys(hooksKey),
    commands: EVENTS.map((e) => `node "${root}/hooks/${e.script}"`),
  };
  if (opt.dryRun) {
    console.log(JSON.stringify({ ...summary, result: { hooks: hooksKey } }, null, 2));
    return;
  }
  let backup = null;
  if (existsSync(opt.settings)) {
    backup = `${opt.settings}.bak-${new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)}`;
    copyFileSync(opt.settings, backup);
  } else {
    mkdirSync(dirname(opt.settings), { recursive: true });
  }
  writeFileSync(opt.settings, JSON.stringify(settings, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ ...summary, backup }, null, 2));
}

main();
