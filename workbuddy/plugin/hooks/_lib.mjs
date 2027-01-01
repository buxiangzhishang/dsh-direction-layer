/**
 * Shared hook runtime for the WorkBuddy port (layer A):
 *   - per-project opt-in state in <project>/.workbuddy/direction-layer/
 *   - constraint pinning injected via SessionStart / UserPromptSubmit and
 *     repeated after each PreCompact (compaction erases earlier injections)
 *   - entry pruning of large tool outputs via PostToolUse.updatedToolOutput
 *
 * Everything here is local and synchronous: no network, no model calls, no
 * token cost. Hook handlers must never throw into the host session, so
 * runHook() catches every error and always prints a valid JSON decision.
 */
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, statSync, openSync, readSync, closeSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';

export const PLUGIN_TAG = 'direction-layer-wb';
export const DIRECTION_BLOCK_OPEN = '<direction-layer-wb>';
export const DIRECTION_BLOCK_CLOSE = '</direction-layer-wb>';
export const STATE_SUBDIR = join('.workbuddy', 'direction-layer');

export const DEFAULT_CONFIG = {
  pin: { enabled: true, maxChars: 1600 },
  prune: {
    enabled: true,
    triggerChars: 50000,
    maxCharsPerResult: 16384,
    headChars: 4096,
    tailChars: 1024,
    minSavedChars: 2000,
    excludeTools: [
      'AskUserQuestion', 'present_files', 'show_widget', 'TaskCreate', 'TaskUpdate',
      'TaskList', 'TaskGet', 'widget_guidelines', 'ToolSearch', 'Skill',
    ],
  },
  audit: { enabled: true, usageLookbackBytes: 131072, maxAuditBytes: 4 * 1024 * 1024 },
};

export function readHookInput() {
  try {
    const raw = readFileSync(0, 'utf8');
    if (!raw || !raw.trim()) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function resolveProjectDir(input) {
  const env = process.env.CODEBUDDY_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR;
  return env || (input && typeof input.cwd === 'string' && input.cwd) || process.cwd();
}

export function stateDir(projectDir) {
  return join(projectDir, STATE_SUBDIR);
}

function readJson(path) {
  try {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export function loadState(projectDir) {
  const raw = readJson(join(stateDir(projectDir), 'state.json'));
  if (!raw || typeof raw !== 'object') return null;
  if (raw.enabled === false) return null;
  const pinned = Array.isArray(raw.pinned)
    ? raw.pinned.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
    : [];
  const direction = typeof raw.direction === 'string' ? raw.direction.trim() : '';
  const goal = typeof raw.goal === 'string' ? raw.goal.trim() : '';
  if (!direction && !pinned.length) return null;
  return { enabled: true, direction, goal, pinned, updatedAt: raw.updatedAt ?? null };
}

function mergeConfig(base, override) {
  const out = { ...base };
  if (!override || typeof override !== 'object') return out;
  for (const key of Object.keys(base)) {
    if (override[key] && typeof override[key] === 'object' && !Array.isArray(override[key])) {
      out[key] = { ...base[key], ...override[key] };
    }
  }
  return out;
}

export function loadConfig(projectDir) {
  const raw = readJson(join(stateDir(projectDir), 'config.json'));
  const cfg = mergeConfig(DEFAULT_CONFIG, raw);
  if (Array.isArray(raw?.prune?.excludeTools)) cfg.prune.excludeTools = raw.prune.excludeTools.slice();
  // Clamp to sane ranges so a bad config cannot make hooks pathological.
  const num = (v, lo, hi, dflt) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.floor(Number(v)))) : dflt);
  cfg.pin.maxChars = num(cfg.pin.maxChars, 120, 8000, DEFAULT_CONFIG.pin.maxChars);
  cfg.prune.triggerChars = num(cfg.prune.triggerChars, 200, 500000, DEFAULT_CONFIG.prune.triggerChars);
  cfg.prune.maxCharsPerResult = num(cfg.prune.maxCharsPerResult, 400, 200000, DEFAULT_CONFIG.prune.maxCharsPerResult);
  cfg.prune.headChars = num(cfg.prune.headChars, 40, 100000, DEFAULT_CONFIG.prune.headChars);
  cfg.prune.tailChars = num(cfg.prune.tailChars, 20, 100000, DEFAULT_CONFIG.prune.tailChars);
  cfg.prune.minSavedChars = num(cfg.prune.minSavedChars, 0, 1000000, DEFAULT_CONFIG.prune.minSavedChars);
  cfg.audit.usageLookbackBytes = num(cfg.audit.usageLookbackBytes, 4096, 4 * 1024 * 1024, DEFAULT_CONFIG.audit.usageLookbackBytes);
  return cfg;
}

export function stateHash(state) {
  const payload = JSON.stringify([state.direction, state.goal, state.pinned]);
  let h = 2166136261;
  for (let i = 0; i < payload.length; i += 1) {
    h ^= payload.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

/** Stable pin block. Returned text is deterministic for a given state/config. */
export function renderDirectionBlock(state, config) {
  const maxChars = config?.pin?.maxChars ?? DEFAULT_CONFIG.pin.maxChars;
  const lines = [DIRECTION_BLOCK_OPEN];
  if (state.direction) lines.push(`方向: ${state.direction}`);
  if (state.goal) lines.push(`目标: ${state.goal}`);
  const pins = state.pinned ?? [];
  let dropped = 0;
  if (pins.length) {
    const head = [...lines, '硬约束（逐字保留，不得改写或省略）:'];
    const kept = [];
    for (let i = 0; i < pins.length; i += 1) {
      const candidate = [...head, ...kept.map((k, idx) => `${idx + 1}. ${k}`), `${kept.length + 1}. ${pins[i]}`, DIRECTION_BLOCK_CLOSE].join('\n');
      if (candidate.length > maxChars && kept.length > 0) { dropped = pins.length - kept.length; break; }
      kept.push(pins[i]);
    }
    lines.push('硬约束（逐字保留，不得改写或省略）:');
    kept.forEach((p, idx) => lines.push(`${idx + 1}. ${p}`));
    if (dropped > 0) lines.push(`（另有 ${dropped} 条约束因长度上限未列出）`);
  }
  lines.push(DIRECTION_BLOCK_CLOSE);
  return lines.join('\n');
}

export function renderCompactionGuidance(state, config) {
  const block = renderDirectionBlock(state, config);
  return [
    `[${PLUGIN_TAG}] 上下文压缩时，请逐字保留下面这一段约束区块（不得改写、不得省略、不得只留结论）:`,
    block,
    '若摘要中的其他内容与此区块冲突，以此区块为准。',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Per-session injection bookkeeping (dedupe across SessionStart/UserPromptSubmit)
// ---------------------------------------------------------------------------

function sessionFile(projectDir, sessionId) {
  const safe = String(sessionId || 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  return join(stateDir(projectDir), 'sessions', `${safe}.json`);
}

export function readSessionRecord(projectDir, sessionId) {
  return readJson(sessionFile(projectDir, sessionId)) || {};
}

export function writeSessionRecord(projectDir, sessionId, record) {
  try {
    const file = sessionFile(projectDir, sessionId);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(record, null, 2) + '\n', 'utf8');
  } catch { /* bookkeeping only */ }
}

/**
 * Decide whether this event should carry the pin block.
 *   - first time this session is seen          -> inject
 *   - after a PreCompact (compaction erases it) -> inject again on next prompt
 *   - otherwise                                 -> no duplicate
 * WorkBuddy also fires SessionStart(source=compact); those are ignored here so
 * re-injection stays coupled to PreCompact and happens exactly once.
 */
export function shouldInjectPin(projectDir, sessionId, hookName, source) {
  const rec = readSessionRecord(projectDir, sessionId);
  if (hookName === 'SessionStart') {
    if (source === 'compact') return { inject: false, rec };
    if (rec.injectedAt) return { inject: false, rec };
    return { inject: true, rec };
  }
  if (hookName === 'UserPromptSubmit') {
    if (!rec.injectedAt) return { inject: true, rec };
    if (rec.compactedAt && rec.compactedAt > rec.injectedAt) return { inject: true, rec };
    return { inject: false, rec };
  }
  return { inject: false, rec };
}

// ---------------------------------------------------------------------------
// Audit trail
// ---------------------------------------------------------------------------

export function appendAudit(projectDir, record, config) {
  try {
    const dir = stateDir(projectDir);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'audit.jsonl');
    const maxBytes = config?.audit?.maxAuditBytes ?? DEFAULT_CONFIG.audit.maxAuditBytes;
    if (existsSync(file) && statSync(file).size > maxBytes) {
      renameSync(file, join(dir, 'audit.jsonl.1'));
    }
    appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), ...record }) + '\n', 'utf8');
  } catch { /* audit must never break a hook */ }
}

export function latestContextUsage(transcriptPath, config) {
  if (!transcriptPath || typeof transcriptPath !== 'string') return null;
  let fd = null;
  try {
    if (!existsSync(transcriptPath)) return null;
    const size = statSync(transcriptPath).size;
    if (size <= 0) return null;
    const lookback = config?.audit?.usageLookbackBytes ?? DEFAULT_CONFIG.audit.usageLookbackBytes;
    const start = Math.max(0, size - lookback);
    const length = size - start;
    const buf = Buffer.alloc(length);
    fd = openSync(transcriptPath, 'r');
    readSync(fd, buf, 0, length, start);
    const text = buf.toString('utf8');
    const lines = text.split('\n');
    if (start > 0) lines.shift();
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].trim();
      if (!line || !line.includes('"context-usage"')) continue;
      try {
        const rec = JSON.parse(line);
        if (rec.type === 'context-usage') {
          return {
            contextTokens: rec.contextTokens ?? null,
            conversation: rec.usageByCategory?.conversation ?? null,
            seqHint: null,
          };
        }
      } catch { /* keep scanning */ }
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd != null) { try { closeSync(fd); } catch { /* ignore */ } }
  }
}

// ---------------------------------------------------------------------------
// Entry pruning (layer A): replace oversized tool output before it reaches the
// model. This is the WorkBuddy equivalent of DSH's prune-at-entry; it runs
// before the text enters the prompt, so there is no cache-rewrite cost.
// ---------------------------------------------------------------------------

export function normalizeKeyText(s) {
  return String(s ?? '').replace(/\\/g, '/').replace(/\\\\/g, '/').toLowerCase();
}

export function resourceKeyOfToolInput(input) {
  if (!input || typeof input !== 'object') return null;
  const pick = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const file = pick(input.file_path) ?? pick(input.path) ?? pick(input.target_file) ?? pick(input.file);
  if (file) return normalizeKeyText(file);
  const command = pick(input.command);
  if (command) return normalizeKeyText(command).slice(0, 200);
  if (typeof input.input === 'string') {
    const m = input.input.match(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/m);
    if (m && m[1].trim()) return normalizeKeyText(m[1].trim());
  }
  return null;
}

export function toolResponseText(resp) {
  if (typeof resp === 'string') return resp;
  if (!resp || typeof resp !== 'object') return '';
  if (typeof resp.text === 'string') return resp.text;
  if (typeof resp.stdout === 'string' || typeof resp.stderr === 'string') {
    const parts = [];
    if (typeof resp.stdout === 'string') parts.push(`Stdout: ${resp.stdout}`);
    if (typeof resp.stderr === 'string') parts.push(`Stderr: ${resp.stderr}`);
    if (resp.exitCode != null) parts.push(`Exit Code: ${resp.exitCode}`);
    return parts.join('\n');
  }
  try { return JSON.stringify(resp); } catch { return ''; }
}

/**
 * @returns null when no pruning should happen, else
 *   { text, origChars, keptChars, savedChars, omittedChars, key, toolName }
 */
export function pruneToolOutput({ toolName, toolInput, toolResponse, config }) {
  const p = config.prune;
  if (!p.enabled) return null;
  if ((p.excludeTools || []).includes(toolName)) return null;
  const orig = toolResponseText(toolResponse);
  if (orig.length <= p.triggerChars) return null;

  const key = resourceKeyOfToolInput(toolInput);
  const omitted = orig.length - Math.min(p.headChars, orig.length) - Math.min(p.tailChars, orig.length);
  const tombstoneOf = (headLen, tailLen) => [
    '',
    '',
    `[${PLUGIN_TAG} 剪枝] 工具 ${toolName} 的输出原长 ${orig.length} 字符，已省略中段约 ${Math.max(0, orig.length - headLen - tailLen)} 字符（保留开头 ${headLen} + 结尾 ${tailLen}）。`,
    `资源: ${key ?? '(未识别)'}`,
    '需要完整内容时请重新调用工具：Read 带 offset/limit、Grep 收窄匹配、或重跑命令只看相关部分。',
    '',
    '',
  ].join('\n');

  let headLen = Math.min(p.headChars, orig.length);
  let tailLen = Math.min(p.tailChars, orig.length);
  let tombstone = tombstoneOf(headLen, tailLen);
  // Respect maxCharsPerResult as the total replacement budget.
  const budget = p.maxCharsPerResult - tombstone.length;
  if (budget < 200) return null;
  if (headLen + tailLen > budget) {
    const ratio = budget / (headLen + tailLen);
    headLen = Math.max(40, Math.floor(headLen * ratio));
    tailLen = Math.max(20, budget - headLen);
    tombstone = tombstoneOf(headLen, tailLen);
  }
  const text = orig.slice(0, headLen) + tombstone + orig.slice(orig.length - tailLen);
  const saved = orig.length - text.length;
  if (saved < p.minSavedChars) return null;
  return {
    text,
    origChars: orig.length,
    keptChars: text.length,
    savedChars: saved,
    key,
    toolName,
  };
}

// ---------------------------------------------------------------------------
// Hook runner: swallow every error, always emit a valid continue:true decision
// ---------------------------------------------------------------------------

export function runHook(handler) {
  let input = {};
  let output = { continue: true };
  try {
    input = readHookInput();
    const res = handler(input);
    if (res && typeof res === 'object') output = res;
  } catch {
    output = { continue: true };
  }
  try {
    process.stdout.write(JSON.stringify(output));
  } catch { /* nothing else we can do */ }
  process.exit(0);
}
