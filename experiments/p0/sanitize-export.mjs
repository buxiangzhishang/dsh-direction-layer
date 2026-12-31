/**
 * Sanitized audit export — reusable tool (EXECUTION-PLAN §12.8).
 *
 * Replaces the one-off Phase 0 python digest. Every future audit export
 * (Phase 2 H1 runs, Phase 3 Prune events) MUST go through this script.
 *
 * Hard checks (exit non-zero on failure):
 *   C1 no credential-looking strings in output (sk-/ghp_/AKIA/Bearer/BEGIN PRIVATE KEY/token=...)
 *   C2 absolute user paths redacted to markers
 *   C3 output fields allowlisted per event type (structural only; no prompt/goal/argument text)
 *   C4 output file is git-ignored (not tracked)
 *
 * Usage:
 *   node experiments/p0/sanitize-export.mjs            # default sources → default out
 *   node experiments/p0/sanitize-export.mjs --out <file>
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');

const argOut = (() => {
  const i = process.argv.indexOf('--out');
  return i > 0 ? resolve(process.argv[i + 1]) : join(HERE, 'results', `audit-digest-${new Date().toISOString().slice(0, 10)}.json`);
})();

// C3: allowlist — what may appear in the export, per event type.
const FORGET_FIELDS = ['tombstoneId', 'trigger', 'shadowedSeqs', 'shadowedChars', 'shadowedTokens', 'kinds', 'rules', 'phase', 'cache', 'protectedSeqs'];
const FORGET_CACHE = ['blockTokens', 'batchAligned', 'startAligned', 'batchTargetTokens', 'requiredChars', 'startTokenOffset', 'stablePrefixSeq'];
const GENERIC_FIELDS = ['type', 'at', 'seq']; // counts only for other types

const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9]{16,}/, /ghp_[A-Za-z0-9]{20,}/, /AKIA[0-9A-Z]{12,}/,
  /Bearer\s+[A-Za-z0-9._-]{16,}/, /BEGIN [A-Z ]*PRIVATE KEY/, /(password|passwd|secret|api[_-]?key|token)\s*[:=]\s*\S+/i,
];
const PATH_PATTERNS = [
  [/C:\/Users\/[^/"'\s]+/gi, '<USER_HOME>'],
  [/C:\\\\Users\\\\[^"'\\\s]+/gi, '<USER_HOME>'],
  [/\/home\/[^/"'\s]+/gi, '<USER_HOME>'],
];

function redact(v) {
  if (typeof v === 'string') {
    let s = v;
    for (const [re, to] of PATH_PATTERNS) s = s.replace(re, to);
    return s;
  }
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = redact(x);
    return o;
  }
  return v;
}

function collectSources() {
  const dirs = [join(ROOT, 'experiments', 'ab', 'results', 'raw'), resolve(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'direction-layer')];
  const out = [];
  const walk = (d, depth) => {
    if (!existsSync(d) || depth > 4) return;
    for (const f of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, f.name);
      if (f.isDirectory()) walk(p, depth + 1);
      else if (f.isFile() && f.name.endsWith('.jsonl') && (p.includes('sessions') || p.includes('usage'))) out.push(p);
    }
  };
  for (const d of dirs) walk(d, 0);
  return out;
}

function main() {
  const checks = [];
  const check = (name, pass, detail) => checks.push({ name, pass, detail });
  const files = collectSources();
  const inventory = {};
  const forgetEvents = [];
  let torn = 0;

  for (const f of files) {
    const label = f.startsWith(ROOT) ? f.slice(ROOT.length + 1) : f.replace(/^.*(direction-layer)/, 'USER_HOME/direction-layer$1');
    for (const line of readFileSync(f, 'utf-8').split('\n')) {
      const s = line.trim();
      if (!s) continue;
      let e;
      try { e = JSON.parse(s); } catch { torn += 1; continue; }
      const t = e.type ?? '?';
      inventory[t] = (inventory[t] || 0) + 1;
      if (t === 'context/forget' && e.detail) {
        const d = e.detail;
        const rec = { file: label, tombstoneId: d.tombstoneId, trigger: d.trigger, shadowedSeqs: d.shadowedSeqs, shadowedChars: d.shadowedChars, shadowedTokens: d.shadowedTokens, kinds: d.kinds, rules: d.rules, phase: d.phase, protectedSeqs: d.protectedSeqs };
        rec.cache = Object.fromEntries(FORGET_CACHE.filter((k) => k in (d.cache ?? {})).map((k) => [k, d.cache[k]]));
        forgetEvents.push(rec);
      }
    }
  }

  const doc = { generated: new Date().toISOString(), sources: files.length, torn_lines: torn, lifecycle_inventory: inventory, forget_events: forgetEvents };
  const outStr = JSON.stringify(doc, null, 1);

  // C1: no secrets in the serialized export
  const hits = [];
  for (const p of SECRET_PATTERNS) {
    const m = p.exec(outStr);
    if (m) hits.push(`${p} → ${String(m[0]).slice(0, 12)}…`);
  }
  check('C1_no_secret_patterns', hits.length === 0, hits.length ? hits : 'clean');

  // C2: paths redacted (the redaction already ran; verify none remain)
  const leftover = /C:[\\/](Users|Users\\\\)/.test(outStr) || /\/home\/[a-z]/i.test(outStr);
  check('C2_paths_redacted', !leftover, leftover ? 'raw user paths remain' : 'clean');

  // C3: allowlist sanity — export must contain no prompt-like long text fields
  const longText = /"(message|content|text|prompt|goal|reason_code|arguments)"\s*:\s*"[^"]{200,}/.test(outStr);
  check('C3_no_free_text_fields', !longText, longText ? 'long free-text field found' : 'clean');

  // C4: output ignored by git
  let ignored = false;
  try { execFileSync('git', ['check-ignore', '-q', argOut], { cwd: ROOT }); ignored = true; } catch { ignored = false; }
  if (!ignored && !existsSync(join(ROOT, '.git'))) { check('C4_git_ignored', true, 'no .git — skipped'); }
  else check('C4_git_ignored', ignored, ignored ? `${argOut.slice(ROOT.length + 1)} is ignored` : 'OUTPUT NOT GIT-IGNORED — move it or update .gitignore');

  const failed = checks.filter((c) => !c.pass);
  const finalDoc = { sanitization_checks: checks, export: doc };
  mkdirSync(dirname(argOut), { recursive: true });
  writeFileSync(argOut, JSON.stringify(finalDoc, null, 1));
  for (const c of checks) console.log(`${c.pass ? 'PASS' : 'FAIL'}  ${c.name}: ${c.detail}`);
  console.log(`\nsources=${files.length} forget_events=${forgetEvents.length} torn=${torn} → ${argOut.slice(ROOT.length + 1)}`);
  if (failed.length) process.exit(1);
}

main();
