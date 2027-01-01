/**
 * Point-in-time disk validity classification for cold-layer path pointers.
 *
 * Measurement layer only: used by workbuddy/tools/g2-path-index-eval.mjs to
 * decompose pointer existence by location / file type / pointer form, using
 * the call cwd recorded in the transcript for relative pointers. No executor
 * or gate changes, no model calls, no raw path emission in reports.
 */
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalPath } from '../../lib/forget-timing.js';

export const LOCATION_CATEGORIES = [
  'tmp', 'desktop', 'workbuddy-spaces', 'workbuddy-app', 'system', 'other-home', 'other',
];
export const FILE_TYPES = [
  'temporary', 'evolving', 'config', 'code', 'documentation', 'data-asset', 'other',
];
export const POINTER_FORMS = ['absolute-drive', 'absolute-posix', 'relative'];

const HOME = canonicalPath(homedir());
const TEMP = canonicalPath(tmpdir());
const TOKEN_SYNTAX_RE = /[=；;|<>()`$*?[\]{}]/;
const EXT = {
  temporary: new Set(['.tmp', '.bak', '.swp']),
  evolving: new Set(['.jsonl', '.log']),
  config: new Set(['.json', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.env', '.lock']),
  code: new Set(['.py', '.pyw', '.mjs', '.cjs', '.js', '.ts', '.tsx', '.jsx', '.sh', '.bash', '.ps1', '.cmd', '.bat']),
  documentation: new Set(['.md', '.txt', '.rst']),
  dataAsset: new Set(['.csv', '.tsv', '.xlsx', '.xls', '.pdf', '.png', '.jpe?g', '.gif', '.svg', '.sqlite3', '.sqlite', '.db', '.zip', '.gz', '.docx']),
};

export function pointerForm(p) {
  const s = canonicalPath(p);
  if (/^[a-z]:\//.test(s)) return 'absolute-drive';
  if (s.startsWith('/')) return 'absolute-posix';
  return 'relative';
}

/** Coarse location bucket of a canonical path (lowercase, forward slashes). */
export function classifyLocation(p) {
  const s = canonicalPath(p);
  if (s.startsWith('/tmp/') || s === '/tmp' || s.startsWith(`${TEMP}/`) || s === TEMP
    || s.startsWith(`${HOME}/appdata/local/temp/`) || s === `${HOME}/appdata/local/temp`) return 'tmp';
  if (s.startsWith(`${HOME}/desktop/`)) return 'desktop';
  if (s.startsWith(`${HOME}/workbuddy/spaces/`)) return 'workbuddy-spaces';
  if (s.startsWith(`${HOME}/workbuddy/`) || s.startsWith(`${HOME}/.workbuddy/`)) return 'workbuddy-app';
  if (s.startsWith('c:/windows/') || s.startsWith('c:/program files')
    || s.startsWith('c:/programdata/') || s.startsWith('/usr/') || s.startsWith('/etc/')
    || s.startsWith('/sys/') || s.startsWith('/proc/') || s.startsWith(`${HOME}/appdata/`)) return 'system';
  if (s.startsWith(`${HOME}/`)) return 'other-home';
  return 'other';
}

/** File-type bucket derived only from the canonical path string. */
export function classifyFileType(p) {
  const s = canonicalPath(p);
  const base = s.split('/').pop() ?? '';
  if (classifyLocation(s) === 'tmp' || /^(_tmp|tmp|temp)/i.test(base)
    || EXT.temporary.has(/\.[a-z0-9]+$/.exec(base)?.[0] ?? '')) return 'temporary';
  const ext = /\.[a-z0-9]+$/.exec(base)?.[0] ?? '(none)';
  if (EXT.evolving.has(ext)) return 'evolving';
  if (EXT.config.has(ext)) return 'config';
  if (EXT.code.has(ext)) return 'code';
  if (EXT.documentation.has(ext)) return 'documentation';
  if ([...EXT.dataAsset].some((e) => new RegExp(`^${e.replace('.', '\\.').replace('?', '.?')}$`).test(ext))) {
    return 'data-asset';
  }
  return 'other';
}

/** Heuristic: value-like fragment from shell/code text mistaken for a path. */
export function looksLikeExtractionNoise(p) {
  return pointerForm(p) === 'relative' && TOKEN_SYNTAX_RE.test(p);
}

/**
 * Candidate filesystem paths to check for one canonical pointer.
 * Relative pointers are resolved against every cwd observed for that pointer.
 * Git Bash POSIX /tmp paths are mapped to the host temp directory on Windows.
 */
export function candidatePaths(p, cwds = []) {
  const s = canonicalPath(p);
  const form = pointerForm(s);
  if (form === 'absolute-drive') return [s];
  if (form === 'absolute-posix') {
    if (s.startsWith('/tmp/') || s === '/tmp') return [s, `${TEMP}${s.slice('/tmp'.length)}`];
    return [s];
  }
  const out = [];
  for (const cwd of cwds) {
    const base = canonicalPath(cwd).replace(/\/+$/, '');
    if (!base) continue;
    const stack = base.split('/').filter(Boolean);
    for (const seg of s.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') stack.pop();
      else stack.push(seg);
    }
    const resolved = stack.join('/');
    if (!out.includes(resolved)) out.push(resolved);
  }
  return out;
}

/** Existence check; returns { exists, undetermined, candidates }. */
export function checkPointerExists(p, cwds = [], { exists = existsSync } = {}) {
  const candidates = candidatePaths(p, cwds);
  if (!candidates.length) return { exists: false, undetermined: true, candidates: [] };
  let ok = false;
  for (const c of candidates) {
    try { if (exists(c)) { ok = true; break; } } catch { /* unreadable */ }
  }
  return { exists: ok, undetermined: false, candidates };
}

/**
 * Decompose disk validity over distinct pointers plus node-level usability.
 * `pointerCwds`: Map<canonicalPointer, Set<cwd>> collected from the cold entries.
 * `entries`: all cold fresh-needed nodes ({ pointers, keyKind, seq }).
 */
export function aggregateDiskValidity({ pointerList, pointerCwds, entries, exists = existsSync }) {
  const byPointer = new Map();
  const byForm = {};
  const byLocation = {};
  const byFileType = {};
  const byNoise = { noise: { total: 0, exists: 0 }, normal: { total: 0, exists: 0 } };
  const observedRoots = new Set();
  for (const cwds of pointerCwds.values()) {
    for (const c of cwds) {
      const base = canonicalPath(c).replace(/\/+$/, '');
      if (base) observedRoots.add(base);
    }
  }
  const bucket = (obj, k, ok) => {
    const v = obj[k] ??= { total: 0, exists: 0 };
    v.total += 1;
    if (ok) v.exists += 1;
  };

  let absolute = 0, relative = 0, absoluteExisting = 0, relativeExisting = 0;
  let undetermined = 0;
  let projectTotal = 0, projectExisting = 0;

  for (const p of pointerList) {
    const cwds = [...(pointerCwds.get(p) ?? [])];
    const form = pointerForm(p);
    const check = checkPointerExists(p, cwds, { exists });
    if (check.undetermined) undetermined += 1;
    const ok = check.exists;
    const loc = classifyLocation(check.candidates.find((c) => exists(c)) ?? check.candidates[0] ?? p);
    const ft = classifyFileType(p);
    const noise = looksLikeExtractionNoise(p);
    byPointer.set(p, { exists: ok, undetermined: check.undetermined, form, location: loc, fileType: ft, noise });
    bucket(byForm, form, ok);
    bucket(byLocation, loc, ok);
    bucket(byFileType, ft, ok);
    bucket(byNoise, noise ? 'noise' : 'normal', ok);
    if (form !== 'relative') {
      absolute += 1;
      if (ok) absoluteExisting += 1;
    } else {
      relative += 1;
      if (ok) relativeExisting += 1;
    }
    const inProject = check.candidates.some((c) => [...observedRoots].some((r) => c.startsWith(`${r}/`)));
    if (inProject) { projectTotal += 1; if (ok) projectExisting += 1; }
  }

  // Node-level usability: a node is usable iff >=1 of its pointers exists now.
  // Cross-tab by hit source (absolute vs relative) so node-level coverage
  // cannot be misread as "relative pointers are usable too".
  const nodeByKind = {};
  const hitSource = { absoluteOnly: 0, relativeOnly: 0, both: 0, none: 0 };
  let nodesWithExisting = 0;
  let nodesWithAbsoluteHit = 0;
  let nodesWithRelativeHit = 0;
  for (const e of entries) {
    const absHit = e.pointers.some((p) => byPointer.get(p)?.exists && byPointer.get(p).form !== 'relative');
    const relHit = e.pointers.some((p) => byPointer.get(p)?.exists && byPointer.get(p).form === 'relative');
    const usable = absHit || relHit;
    if (usable) nodesWithExisting += 1;
    if (absHit) nodesWithAbsoluteHit += 1;
    if (relHit) nodesWithRelativeHit += 1;
    if (absHit && relHit) hitSource.both += 1;
    else if (absHit) hitSource.absoluteOnly += 1;
    else if (relHit) hitSource.relativeOnly += 1;
    else hitSource.none += 1;
    const k = e.keyKind ?? 'unknown';
    const v = nodeByKind[k] ??= { total: 0, withPointer: 0, usable: 0 };
    v.total += 1;
    if (e.pointers.length) v.withPointer += 1;
    if (usable) v.usable += 1;
  }

  return {
    pointInTime: new Date().toISOString(),
    distinctPointers: pointerList.length,
    form: byForm,
    location: byLocation,
    fileType: byFileType,
    extractionNoise: byNoise,
    absolute,
    absoluteExisting,
    relative,
    relativeExisting,
    undetermined,
    determinate: pointerList.length - undetermined,
    determinateExisting: absoluteExisting + relativeExisting,
    withinObservedProjectRoot: { total: projectTotal, exists: projectExisting },
    nodes: {
      total: entries.length,
      withPointer: entries.filter((e) => e.pointers.length > 0).length,
      withExistingPointer: nodesWithExisting,
      withAbsoluteHit: nodesWithAbsoluteHit,
      withRelativeHit: nodesWithRelativeHit,
      hitSource,
      byKind: nodeByKind,
    },
    _byPointer: byPointer,
  };
}
