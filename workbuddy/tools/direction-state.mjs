/**
 * Manage the WorkBuddy port state file:
 *   <project>/.workbuddy/direction-layer/state.json
 *
 *   node workbuddy/tools/direction-state.mjs init [--dir=<project>] [--direction=...] [--goal=...]
 *   node workbuddy/tools/direction-state.mjs set-direction "一句话方向" [--dir=...]
 *   node workbuddy/tools/direction-state.mjs set-goal "目标" [--dir=...]
 *   node workbuddy/tools/direction-state.mjs pin add "约束文本" [--dir=...]
 *   node workbuddy/tools/direction-state.mjs pin remove <序号|文本> [--dir=...]
 *   node workbuddy/tools/direction-state.mjs pin list
 *   node workbuddy/tools/direction-state.mjs show
 *   node workbuddy/tools/direction-state.mjs on|off
 *
 * The hooks stay inert until state.json has a direction or at least one pin.
 */
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { stateDir, stateHash, renderDirectionBlock, loadConfig, loadState } from '../plugin/hooks/_lib.mjs';

function parse(argv) {
  const flags = {};
  const pos = [];
  for (const a of argv) {
    if (a.startsWith('--dir=')) flags.dir = a.slice(6);
    else if (a.startsWith('--direction=')) flags.direction = a.slice(12);
    else if (a.startsWith('--goal=')) flags.goal = a.slice(7);
    else pos.push(a);
  }
  return { flags, pos };
}

const { flags, pos } = parse(process.argv.slice(2));
const projectDir = resolve(flags.dir || process.cwd());
const dir = stateDir(projectDir);
const file = join(dir, 'state.json');

function readStateFile() {
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

function save(state) {
  mkdirSync(dir, { recursive: true });
  state.updatedAt = new Date().toISOString();
  writeFileSync(file, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

function current() {
  let s = readStateFile();
  if (!s) {
    s = { enabled: true, direction: '', goal: '', pinned: [] };
  }
  if (!Array.isArray(s.pinned)) s.pinned = [];
  return s;
}

function usage() {
  console.log('usage: direction-state.mjs <init|set-direction|set-goal|pin add|pin remove|pin list|show|on|off> [--dir=<project>]');
}

const cmd = pos[0];
if (!cmd) { usage(); process.exit(2); }

if (cmd === 'init') {
  if (existsSync(file)) {
    console.log(`exists: ${file}`);
  } else {
    const s = current();
    if (flags.direction) s.direction = flags.direction;
    if (flags.goal) s.goal = flags.goal;
    save(s);
    console.log(`initialized: ${file}`);
    if (!s.direction && !s.pinned.length) console.log('hooks stay inert until you run: set-direction "<text>" and/or pin add "<text>"');
  }
} else if (cmd === 'set-direction') {
  const s = current();
  s.direction = pos.slice(1).join(' ').trim();
  if (!s.direction) { console.error('empty direction'); process.exit(2); }
  save(s);
  console.log(`direction set (${s.direction.length} chars)`);
} else if (cmd === 'set-goal') {
  const s = current();
  s.goal = pos.slice(1).join(' ').trim();
  save(s);
  console.log(`goal set (${s.goal.length} chars)`);
} else if (cmd === 'pin') {
  const sub = pos[1];
  const s = current();
  if (sub === 'add') {
    const text = pos.slice(2).join(' ').trim();
    if (!text) { console.error('empty pin'); process.exit(2); }
    if (!s.pinned.includes(text)) s.pinned.push(text);
    save(s);
    console.log(`pinned ${s.pinned.length} item(s)`);
  } else if (sub === 'remove') {
    const key = pos.slice(2).join(' ').trim();
    const idx = Number(key);
    if (Number.isInteger(idx) && idx >= 1 && idx <= s.pinned.length) {
      const [removed] = s.pinned.splice(idx - 1, 1);
      console.log(`removed: ${removed.slice(0, 60)}`);
    } else {
      const before = s.pinned.length;
      s.pinned = s.pinned.filter((p) => p !== key);
      console.log(before === s.pinned.length ? 'not found' : `removed ${before - s.pinned.length} item(s)`);
    }
    save(s);
  } else if (sub === 'list' || !sub) {
    if (!s.pinned.length) console.log('(no pinned constraints)');
    s.pinned.forEach((p, i) => console.log(`${i + 1}. ${p}`));
  } else {
    usage();
    process.exit(2);
  }
} else if (cmd === 'on' || cmd === 'off') {
  const s = current();
  s.enabled = cmd === 'on';
  save(s);
  console.log(`enabled=${s.enabled}`);
} else if (cmd === 'show') {
  const s = readStateFile();
  if (!s) { console.log(`no state at ${file}`); process.exit(0); }
  const active = Boolean(loadState(projectDir));
  const cfg = loadConfig(projectDir);
  console.log(JSON.stringify({
    file,
    active,
    enabled: s.enabled !== false,
    stateHash: stateHash(loadState(projectDir) || { direction: '', goal: '', pinned: [] }),
    direction: s.direction || '',
    goal: s.goal || '',
    pinnedCount: (s.pinned || []).length,
    pin: cfg.pin,
    prune: { enabled: cfg.prune.enabled, triggerChars: cfg.prune.triggerChars, maxCharsPerResult: cfg.prune.maxCharsPerResult, headChars: cfg.prune.headChars, tailChars: cfg.prune.tailChars, excludeTools: cfg.prune.excludeTools },
  }, null, 2));
  if (active) console.log('\n--- rendered pin block ---\n' + renderDirectionBlock(loadState(projectDir), cfg));
} else {
  usage();
  process.exit(2);
}
