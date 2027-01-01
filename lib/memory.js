/**
 * V0.5 durable task memory: evidence-anchored facts, hypotheses, decisions,
 * artifacts/constraints, promote gate, conflict chain, forget/rehydration
 * accounting and done_ready predicate.
 *
 * This module is pure JS (no Harness imports) so it runs in mock tests and is
 * the single source of truth for both the Host plugin and UI projections.
 */
import { createHash } from 'node:crypto';

export const MEMORY_SCHEMA_VERSION = 1;
export const DEFAULT_BRIEF_CHARS = 1400;
export const DEFAULT_REHYDRATION_THRESHOLD = 2;
export const TOMBSTONE_REF_CAP = 20;
export const TOMBSTONE_REF_MAX_CHARS = 400;
const MAX_EVIDENCE = 200;
const MAX_TOMBSTONES = 100;
const MAX_QUEUE = 50;
const MAX_SUPERSEDED_ARTIFACTS = 20;
const MAX_TEXT = 1000;
const HARD_TOOLS = new Set([
  'read', 'read_image', 'grep', 'glob',
  'pwsh', 'bash', 'powershell', 'cmd', 'terminal_send',
]);
export const COMMAND_TOOLS = new Set(['pwsh', 'bash', 'powershell', 'cmd', 'terminal_send']);
const ALLOWED_SOURCE_TYPES = new Set(['hard_evidence', 'authority_constraint', 'user_confirmed']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clip(value, max = MAX_TEXT) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return '';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function clipRaw(value, max = MAX_TEXT) {
  const text = typeof value === 'string' ? value : '';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function normalizePath(path) {
  return String(path || '').replace(/\\/gu, '/').replace(/\/+$/u, '');
}

/**
 * Stable logical identity for an artifact. Path is the default so that writing
 * the same file again addresses the same artifact; callers may pass an explicit
 * artifact_key for several logical artifacts that share one path.
 */
export function artifactKeyOf(artifact) {
  if (!isPlainObject(artifact)) return '';
  const explicit = artifact.artifact_key ?? artifact.artifactKey ?? artifact.key ?? '';
  const key = normalizePath(explicit);
  if (key) return key;
  const path = normalizePath(artifact.path);
  if (path) return path;
  return artifact.id ? `id:${artifact.id}` : '';
}

/**
 * Latest non-superseded record per artifact key. `superseded`/`retracted`
 * records are history only and never block done_ready; for legacy duplicate
 * records the newest record wins even before migrateState marks the old one.
 */
export function currentArtifacts(memory) {
  const byKey = new Map();
  for (const artifact of Array.isArray(memory?.artifacts) ? memory.artifacts : []) {
    if (!isPlainObject(artifact) || artifact.status === 'superseded' || artifact.status === 'retracted') continue;
    byKey.set(artifactKeyOf(artifact), artifact);
  }
  return [...byKey.values()];
}

/** Resolve one current artifact by id, or by artifact_key / path. */
export function findCurrentArtifact(memory, { artifactId = null, artifactKey = null } = {}) {
  const list = currentArtifacts(memory);
  const id = typeof artifactId === 'string' ? artifactId.trim() : '';
  if (id) return list.find((artifact) => artifact.id === id) || null;
  const raw = typeof artifactKey === 'string' ? artifactKey.trim() : '';
  if (!raw) return null;
  const key = normalizePath(raw);
  return list.find((artifact) => artifactKeyOf(artifact) === key || normalizePath(artifact.path) === key) || null;
}

/** Bound metadata growth: drop the oldest superseded records beyond the cap. */
function pruneSupersededArtifacts(memory) {
  const superseded = (memory.artifacts || []).filter((artifact) => artifact && artifact.status === 'superseded');
  if (superseded.length <= MAX_SUPERSEDED_ARTIFACTS) return 0;
  const drop = new Set(superseded.slice(0, superseded.length - MAX_SUPERSEDED_ARTIFACTS).map((artifact) => artifact.id));
  memory.artifacts = memory.artifacts.filter((artifact) => !drop.has(artifact.id));
  memory.stats.artifactsGc = (memory.stats.artifactsGc || 0) + drop.size;
  return drop.size;
}

function normalizeClaim(text) {
  return String(text || '').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function safeStringArray(value, maxItems = 12, maxLength = 400) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    const text = clip(item, maxLength);
    if (!text || out.includes(text)) continue;
    out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function createMemoryState(at = Date.now(), constraints = []) {
  const memory = {
    version: MEMORY_SCHEMA_VERSION,
    nextId: 1,
    verified_facts: [],
    hypotheses: [],
    decisions: [],
    artifacts: [],
    constraints: [],
    conflicts: [],
    promoteQueue: [],
    tombstones: [],
    escalations: [],
    evidenceLedger: [],
    stats: {
      promoted: 0,
      promotionRejected: 0,
      forgets: 0,
      rehydrations: 0,
      escalations: 0,
      conflicts: 0,
      artifactsStale: 0,
      artifactsRevalidated: 0,
      artifactsSuperseded: 0,
      artifactsGc: 0,
      recalls: 0,
      forgottenChars: 0,
    },
    briefBudgetChars: DEFAULT_BRIEF_CHARS,
  };
  let index = 0;
  for (const text of safeStringArray(constraints, 20, 300)) {
    index += 1;
    memory.constraints.push({
      id: `constraint-${index}`,
      text,
      source: 'user',
      strength: 'hard',
      status: 'active',
      created_at: at,
    });
  }
  return memory;
}

/** Ensure every loaded/old state has the V0.5 memory fields without losing data. */
export function migrateState(state) {
  if (!isPlainObject(state)) return state;
  if (!isPlainObject(state.memory)) {
    state.memory = createMemoryState(state.createdAt || Date.now(), state.constraints || []);
  } else {
    const memory = state.memory;
    const fresh = createMemoryState(state.createdAt || Date.now(), []);
    for (const key of ['verified_facts', 'hypotheses', 'decisions', 'artifacts', 'constraints', 'conflicts', 'promoteQueue', 'tombstones', 'escalations', 'evidenceLedger']) {
      if (!Array.isArray(memory[key])) memory[key] = fresh[key];
    }
    for (const [key, value] of Object.entries(fresh.stats)) {
      if (!Number.isFinite(memory.stats?.[key])) {
        if (!isPlainObject(memory.stats)) memory.stats = {};
        memory.stats[key] = value;
      }
    }
    if (!Number.isFinite(memory.nextId)) memory.nextId = 1;
    if (!Number.isFinite(memory.briefBudgetChars)) memory.briefBudgetChars = DEFAULT_BRIEF_CHARS;
    if (!Number.isFinite(memory.version)) memory.version = MEMORY_SCHEMA_VERSION;

    // Artifact lifecycle migration: assign stable keys and mark older
    // same-key records superseded. This makes a reload after a crash (or a
    // legacy state with duplicate records) converge to the same state as a
    // clean re-promotion: history is superseded, the newest record is current.
    for (const artifact of memory.artifacts) {
      if (!isPlainObject(artifact)) continue;
      if (typeof artifact.artifact_key !== 'string' || !artifact.artifact_key.trim()) {
        artifact.artifact_key = artifactKeyOf(artifact);
      }
    }
    const latestByKey = new Map();
    for (const artifact of memory.artifacts) {
      if (!isPlainObject(artifact) || artifact.status === 'superseded' || artifact.status === 'retracted') continue;
      latestByKey.set(artifactKeyOf(artifact), artifact);
    }
    for (const artifact of memory.artifacts) {
      if (!isPlainObject(artifact) || artifact.status === 'superseded' || artifact.status === 'retracted') continue;
      const winner = latestByKey.get(artifactKeyOf(artifact));
      if (!winner || winner.id === artifact.id) continue;
      artifact.previous_status = artifact.status;
      artifact.status = 'superseded';
      artifact.superseded_by = winner.id;
      if (!Number.isFinite(artifact.superseded_at)) {
        artifact.superseded_at = Number.isFinite(winner.created_at) ? winner.created_at : null;
      }
      if (Number.isFinite(artifact.superseded_at)
        && (!Number.isFinite(artifact.updated_at) || artifact.updated_at < artifact.superseded_at)) {
        artifact.updated_at = artifact.superseded_at;
      }
      memory.stats.artifactsSuperseded = (memory.stats.artifactsSuperseded || 0) + 1;
    }
    pruneSupersededArtifacts(memory);
  }
  // Keep the old string constraint list synchronized for existing card rendering.
  if (!Array.isArray(state.constraints) || state.constraints.length === 0) {
    state.constraints = state.memory.constraints
      .filter((c) => c && c.status === 'active' && typeof c.text === 'string')
      .map((c) => c.text)
      .slice(0, 20);
  }
  if (!Array.isArray(state.evidenceLedger)) state.evidenceLedger = [];
  state.schema = Math.max(Number.isFinite(state.schema) ? state.schema : 1, 2);
  return state;
}

function nextId(memory, prefix) {
  const id = `${prefix}-${memory.nextId}`;
  memory.nextId += 1;
  return id;
}

function rejectCandidate(memory, candidate, reason, at) {
  memory.stats.promotionRejected += 1;
  const entry = {
    id: nextId(memory, 'promote'),
    candidate: isPlainObject(candidate) ? {
      kind: clip(candidate.kind, 40),
      claim: clip(candidate.claim || candidate.decision || candidate.text || '', 500),
      key: clip(candidate.key, 120),
      path: clip(candidate.path || candidate.artifact_path || '', 500),
      decision: clip(candidate.decision || '', 500),
      constraint: clip(candidate.constraint || '', 500),
      evidence_refs: safeStringArray(candidate.evidence_refs, 12, 300),
    } : null,
    reason: clip(reason, 300),
    status: 'pending',
    at,
  };
  memory.promoteQueue.push(entry);
  if (memory.promoteQueue.length > MAX_QUEUE) memory.promoteQueue = memory.promoteQueue.slice(-MAX_QUEUE);
  return entry;
}

function normalizeEvidenceRef(ref) {
  if (typeof ref === 'string') {
    const raw = ref.trim();
    if (!raw) return null;
    if (raw.startsWith('evidence:')) return { id: raw.slice('evidence:'.length), output_hash: null };
    if (raw.startsWith('call:')) return { id: raw.slice('call:'.length), output_hash: null };
    return { id: raw, output_hash: null };
  }
  if (!isPlainObject(ref)) return null;
  const id = clip(ref.evidence_id || ref.id || ref.call_id || ref.callId, 120);
  if (!id) return null;
  return {
    id,
    call_id: clip(ref.call_id || ref.callId, 120) || null,
    output_hash: clip(ref.output_hash, 128) || null,
    command_id: clip(ref.command_id, 120) || null,
  };
}

export function verifyEvidenceRefs(refs, ledger) {
  const normalized = (Array.isArray(refs) ? refs : []).map(normalizeEvidenceRef).filter(Boolean);
  if (normalized.length === 0) return { ok: false, reason: 'missing evidence_refs', valid: [], invalid: [] };
  const valid = [];
  const invalid = [];
  for (const ref of normalized) {
    const entry = (Array.isArray(ledger) ? ledger : []).find((e) => e && (e.id === ref.id || e.callId === ref.id || (ref.call_id && e.callId === ref.call_id)));
    if (!entry) {
      invalid.push({ ref, reason: 'evidence_not_found' });
      continue;
    }
    if (entry.ok === false || entry.isError === true) {
      invalid.push({ ref, reason: 'evidence_failed' });
      continue;
    }
    if (typeof entry.exit_code === 'number' && entry.exit_code !== 0) {
      invalid.push({ ref, reason: 'nonzero_exit_code' });
      continue;
    }
    if (ref.output_hash && entry.output_hash && ref.output_hash !== entry.output_hash) {
      invalid.push({ ref, reason: 'output_hash_mismatch' });
      continue;
    }
    if (!entry.output_hash) {
      invalid.push({ ref, reason: 'evidence_missing_hash' });
      continue;
    }
    if (entry.hard !== true) {
      invalid.push({ ref, reason: 'not_hard_evidence' });
      continue;
    }
    valid.push(entry);
  }
  return { ok: invalid.length === 0 && valid.length > 0, reason: invalid.length ? `invalid evidence: ${invalid.map((i) => i.reason).join(', ')}` : 'ok', valid, invalid };
}

/**
 * Resolve the structured shell outcome of a finalized DSH tool result.
 * DSH 0.4.0-rc.2 `pwsh`/`bash` put exitCode/timedOut/aborted in `result.value`
 * (kind: 'foreground' | 'background' | 'promoted'), while `result.meta` only
 * carries presentation metadata ({ cwd }) and `pipeline.createSuccessResult`
 * sets `isError:false` regardless of exit code. Unknown/background shapes are
 * never eligible as successful hard evidence.
 */
export function shellOutcomeOf(result) {
  if (!result || typeof result !== 'object' || result.isError === true) {
    return { known: true, ok: false, exitCode: null, hardEligible: false, reason: 'tool_error' };
  }
  const value = result.value && typeof result.value === 'object' ? result.value : null;
  if (!value || value.kind !== 'foreground' || !Number.isFinite(value.exitCode)) {
    return { known: false, ok: false, exitCode: null, hardEligible: false, reason: 'no_foreground_exit_code' };
  }
  if (value.timedOut || value.aborted || value.stopped) {
    return { known: true, ok: false, exitCode: value.exitCode, hardEligible: false, reason: 'incomplete_execution' };
  }
  const ok = value.exitCode === 0;
  return { known: true, ok, exitCode: value.exitCode, hardEligible: ok, reason: ok ? 'ok' : 'nonzero_exit' };
}

/** Normalize an evidence reference to an evidence id or call id. */
export function refId(ref) {
  if (typeof ref === 'string') {
    const raw = ref.trim();
    if (!raw) return '';
    if (raw.startsWith('evidence:')) return raw.slice('evidence:'.length);
    if (raw.startsWith('call:')) return raw.slice('call:'.length);
    return raw;
  }
  if (ref && typeof ref === 'object') {
    return String(ref.evidence_id || ref.id || ref.call_id || ref.callId || '').trim();
  }
  return '';
}

/** Logical identity of a promotion candidate, used to resolve pending rejections on retry. */
function promotionIdentity(candidate) {
  if (!isPlainObject(candidate)) return '';
  const kindRaw = clip(candidate.kind || 'fact', 40).toLowerCase();
  const kind = kindRaw === 'verified_fact' ? 'fact' : kindRaw;
  if (kind === 'artifact') {
    const path = clip(candidate.path || candidate.artifact_path || '', 500);
    return path ? `artifact:${normalizePath(path)}` : '';
  }
  const key = clip(candidate.key, 120);
  const claim = normalizeClaim(candidate.claim || candidate.decision || candidate.text || candidate.constraint || candidate.hypothesis || '');
  return `${kind}:${key || claim}`;
}

/** Resolve pending queue entries superseded by a successful promotion of the same logical candidate. */
function resolvePendingForPromotion(memory, candidate, at) {
  const identity = promotionIdentity(candidate);
  if (!identity) return [];
  const resolved = [];
  for (const entry of memory.promoteQueue || []) {
    if (entry?.status !== 'pending' || promotionIdentity(entry.candidate) !== identity) continue;
    entry.status = 'resolved';
    entry.resolved_by = 'promotion_succeeded';
    entry.resolved_at = at;
    resolved.push(entry.id);
  }
  return resolved;
}

/** Evidence ids still depended on by active long-term state (and pending promotions). */
export function referencedEvidenceIds(state) {
  const refs = new Set();
  const add = (list) => {
    if (Array.isArray(list)) for (const ref of list) { const id = refId(ref); if (id) refs.add(id); }
  };
  add(state?.card?.evidence_refs);
  const memory = state?.memory;
  if (!memory) return refs;
  for (const f of memory.verified_facts || []) if (f.status === 'active') add(f.evidence_refs);
  for (const d of memory.decisions || []) if (d.status === 'active') add(d.evidence_refs);
  for (const c of memory.constraints || []) if (c.status === 'active') add(c.evidence_refs);
  for (const a of memory.artifacts || []) if (a.status === 'active' || a.status === 'unresolved') add(a.evidence_refs);
  for (const h of memory.hypotheses || []) if (h.status === 'open') add(h.evidence_refs);
  for (const q of memory.promoteQueue || []) if (q.status === 'pending') add(q.evidence_refs);
  return refs;
}

/**
 * Evict oldest UNREFERENCED evidence only. Referenced entries are never silently
 * dropped even if their count exceeds MAX_EVIDENCE, so active facts keep a
 * resolvable provenance and context forget protection stays intact.
 */
function evictEvidenceLedger(memory, state) {
  const ledger = memory.evidenceLedger;
  if (ledger.length <= MAX_EVIDENCE) return;
  const referenced = referencedEvidenceIds(state);
  const isReferenced = (e) => e && (referenced.has(e.id) || (e.callId && referenced.has(e.callId)));
  const referencedEntries = ledger.filter(isReferenced);
  const unreferencedEntries = ledger.filter((e) => !isReferenced(e));
  const keepUnreferenced = Math.max(0, MAX_EVIDENCE - referencedEntries.length);
  const keep = new Set([...referencedEntries, ...unreferencedEntries.slice(-keepUnreferenced)]);
  memory.evidenceLedger = ledger.filter((e) => keep.has(e));
}

/** Merge persisted evidence journal entries into a loaded state (idempotent). */
export function mergeEvidenceLedger(state, entries) {
  if (!Array.isArray(entries) || entries.length === 0) return 0;
  migrateState(state);
  const ledger = state.memory.evidenceLedger;
  const seen = new Set(ledger.map((e) => e.id));
  let added = 0;
  for (const entry of entries) {
    if (!entry || !entry.id || seen.has(entry.id)) continue;
    ledger.push(entry);
    seen.add(entry.id);
    added += 1;
  }
  if (added > 0) {
    ledger.sort((a, b) => (a?.at || 0) - (b?.at || 0));
    evictEvidenceLedger(state.memory, state);
  }
  return added;
}

/** Append a Host-derived evidence audit entry for a finalized tool result. */
export function recordHostEvidence(state, {
  tool, callId = null, command = '', ok = true, exit_code, exit_known, outputText = '', output_hash = '',
  at = Date.now(), sessionId = state?.sessionId || null, seq = null,
} = {}) {
  migrateState(state);
  const memory = state.memory;
  const hash = output_hash || createHash('sha256').update(String(outputText || '')).digest('hex');
  const commandTool = COMMAND_TOOLS.has(tool);
  const exitExplicit = Number.isFinite(exit_code);
  const known = typeof exit_known === 'boolean' ? exit_known : (exitExplicit || ok === false || !commandTool);
  const exit = exitExplicit ? exit_code : (ok === false ? 1 : 0);
  const verified = ok !== false && (!commandTool || known);
  const entry = {
    id: nextId(memory, 'ev'),
    tool: clip(tool, 60),
    callId: clip(callId, 160) || null,
    command: clip(command, 500),
    exit_code: known ? exit : null,
    exit_known: known,
    ok: verified && (!commandTool || (known && exit === 0)),
    output_hash: hash,
    output_chars: typeof outputText === 'string' ? outputText.length : 0,
    hard: HARD_TOOLS.has(tool) && verified && (!commandTool || (known && exit === 0)),
    at,
    session_id: sessionId,
    seq: Number.isSafeInteger(seq) ? seq : null,
  };
  memory.evidenceLedger.push(entry);
  evictEvidenceLedger(memory, state);
  return entry;
}

/**
 * Promote a candidate after the server-side gate. External/untrusted output can
 * only become a hypothesis; model self-claims cannot satisfy hard evidence.
 */
export function promoteCandidate(state, candidate, {
  actor = 'model', source = 'model', at = Date.now(), config = {},
} = {}) {
  migrateState(state);
  const memory = state.memory;
  if (!isPlainObject(candidate)) {
    return { ok: false, reason: 'candidate_not_object', queued: false };
  }
  const kindRaw = clip(candidate.kind || 'fact', 40).toLowerCase();
  const kind = kindRaw === 'verified_fact' ? 'fact' : kindRaw;
  if (!['fact', 'hypothesis', 'decision', 'artifact', 'constraint'].includes(kind)) {
    return { ok: false, reason: 'unknown candidate kind', queued: false };
  }
  const rejected = (reason) => {
    const q = rejectCandidate(memory, candidate, reason, at);
    return { ok: false, rejected: true, queued: true, queueId: q.id, reason };
  };
  const applied = (result) => {
    const resolvedQueueIds = resolvePendingForPromotion(memory, candidate, at);
    return resolvedQueueIds.length ? { ...result, resolvedQueueIds } : result;
  };

  // Hypotheses are explicitly unverified; external planner output is allowed here only.
  if (kind === 'hypothesis') {
    const hypothesis = clip(candidate.hypothesis || candidate.claim || candidate.text);
    if (!hypothesis) return rejected('missing hypothesis');
    const item = {
      id: nextId(memory, 'hyp'),
      hypothesis,
      status: 'open',
      evidence_needed: clip(candidate.evidence_needed, 500) || null,
      evidence_refs: safeStringArray(candidate.evidence_refs, 12, 300),
      expires_when: clip(candidate.expires_when, 300) || null,
      created_by: actor,
      source,
      created_at: at,
      updated_at: at,
    };
    memory.hypotheses.push(item);
    return applied({ ok: true, applied: true, kind: 'hypothesis', item });
  }

  const untrusted = source === 'external' || actor === 'external' || candidate.source === 'external';
  if (untrusted) return rejected('external_or_untrusted_output_can_only_be_hypothesis');

  const sourceType = clip(candidate.source_type || (kind === 'constraint' ? 'authority_constraint' : 'hard_evidence'), 40);
  if (!ALLOWED_SOURCE_TYPES.has(sourceType)) return rejected('invalid_source_type');
  if (sourceType === 'user_confirmed' && actor !== 'user') return rejected('user_confirmation_required');
  if (sourceType === 'authority_constraint' && !['user', 'authority'].includes(actor) && !(kind === 'constraint' && candidate.source === 'derived')) {
    return rejected('authority_required');
  }
  if (state.riskTier === 'high' && actor !== 'user' && config.allowHighRiskAutoPromote !== true) {
    return rejected('high_risk_requires_user_confirmation');
  }

  const evidence = verifyEvidenceRefs(candidate.evidence_refs, memory.evidenceLedger);
  const evidenceRequired = sourceType === 'hard_evidence'
    || (kind === 'constraint' && candidate.source === 'derived' && actor !== 'user')
    || (kind === 'artifact' && actor === 'model');
  if (evidenceRequired && !evidence.ok) return rejected(evidence.reason);
  const evidenceRefs = safeStringArray(candidate.evidence_refs, 12, 300);

  if (kind === 'fact') {
    const claim = clip(candidate.claim);
    if (!claim) return rejected('missing fact claim');
    const key = clip(candidate.key, 120) || normalizeClaim(claim);
    const existingDisputed = memory.verified_facts.find((f) => f.key === key && f.status === 'disputed');
    if (existingDisputed) return rejected('unresolved_conflict_for_key');
    const existing = memory.verified_facts.find((f) => f.key === key && f.status === 'active');
    if (existing) {
      if (normalizeClaim(existing.claim) === normalizeClaim(claim)) {
        existing.evidence_refs = [...new Set([...(existing.evidence_refs || []), ...evidenceRefs])];
        existing.verified_at = at;
        if (Number.isFinite(candidate.valid_until)) existing.valid_until = candidate.valid_until;
        memory.stats.promoted += 1;
        return applied({ ok: true, applied: true, duplicate: true, kind: 'fact', item: existing });
      }
      const conflict = {
        id: nextId(memory, 'conflict'),
        key,
        items: [existing.id, null],
        opened_at: at,
        resolution: null,
        resolved_by: null,
      };
      existing.status = 'retracted';
      existing.conflict_id = conflict.id;
      const item = {
        id: nextId(memory, 'fact'),
        key,
        claim,
        scope: clip(candidate.scope, 300) || null,
        source_type: sourceType,
        evidence_refs: evidenceRefs,
        verified_by: sourceType === 'hard_evidence' ? 'tool' : actor,
        verified_at: at,
        valid_until: Number.isFinite(candidate.valid_until) ? candidate.valid_until : null,
        status: 'disputed',
        conflict_id: conflict.id,
        created_at: at,
        updated_at: at,
      };
      conflict.items[1] = item.id;
      memory.verified_facts.push(item);
      memory.conflicts.push(conflict);
      memory.stats.conflicts += 1;
      memory.stats.promoted += 1;
      return applied({ ok: true, applied: true, disputed: true, kind: 'fact', item, conflict });
    }
    const item = {
      id: nextId(memory, 'fact'),
      key,
      claim,
      scope: clip(candidate.scope, 300) || null,
      source_type: sourceType,
      evidence_refs: evidenceRefs,
      verified_by: sourceType === 'hard_evidence' ? 'tool' : actor,
      verified_at: at,
      valid_until: Number.isFinite(candidate.valid_until) ? candidate.valid_until : null,
      status: 'active',
      created_at: at,
      updated_at: at,
    };
    memory.verified_facts.push(item);
    memory.stats.promoted += 1;
    return applied({ ok: true, applied: true, kind: 'fact', item });
  }

  if (kind === 'decision') {
    const decision = clip(candidate.decision || candidate.text);
    if (!decision) return rejected('missing decision');
    const key = clip(candidate.key, 120) || null;
    const item = {
      id: nextId(memory, 'decision'),
      key,
      decision,
      rationale: clip(candidate.rationale, 600) || null,
      status: 'active',
      superseded_by: null,
      evidence_refs: evidenceRefs,
      created_at: at,
      decided_by: actor,
    };
    const old = key ? memory.decisions.find((d) => d.key === key && d.status === 'active') : null;
    if (old) {
      old.status = 'superseded';
      old.superseded_by = item.id;
    }
    memory.decisions.push(item);
    memory.stats.promoted += 1;
    return applied({ ok: true, applied: true, kind: 'decision', item });
  }

  if (kind === 'artifact') {
    const path = clip(candidate.path, 500);
    if (!path) return rejected('missing artifact path');
    const hash = clip(candidate.hash || '', 128) || null;
    const parseStatus = hash ? 'ok' : 'unresolved';
    const artifactKey = artifactKeyOf({
      artifact_key: candidate.artifact_key ?? candidate.artifactKey ?? candidate.key,
      path,
    });
    // Re-promoting a stale artifact must satisfy the same fresh-evidence rule
    // as verifyArtifact: at least one referenced receipt at/after stale_at.
    // Otherwise a model could revive a stale artifact with an old receipt and
    // an unverified hash, bypassing fresh verification entirely.
    const priorCurrent = memory.artifacts.find((a) => isPlainObject(a)
      && a.status !== 'superseded' && a.status !== 'retracted'
      && artifactKeyOf(a) === artifactKey);
    const staleAt = priorCurrent?.status === 'stale' && Number.isFinite(priorCurrent.stale_at)
      ? priorCurrent.stale_at : null;
    if (staleAt !== null && !evidence.valid.some((entry) => Number.isFinite(entry.at) && entry.at >= staleAt)) {
      return rejected('stale_evidence');
    }
    const id = nextId(memory, 'artifact');
    // Re-promoting the same logical artifact supersedes its prior record(s);
    // the old stale/verified record becomes history and stops blocking
    // done_ready. This is the normal recovery path after editing a file.
    const superseded = [];
    for (const prior of memory.artifacts) {
      if (!isPlainObject(prior) || prior.status === 'superseded' || prior.status === 'retracted') continue;
      if (artifactKeyOf(prior) !== artifactKey) continue;
      prior.previous_status = prior.status;
      prior.status = 'superseded';
      prior.superseded_by = id;
      prior.superseded_at = at;
      prior.updated_at = at;
      superseded.push(prior.id);
    }
    const item = {
      id,
      artifact_key: artifactKey,
      path,
      version: clip(candidate.version, 80) || null,
      hash,
      line_range: Array.isArray(candidate.line_range) ? candidate.line_range.map(Number) : null,
      parse_status: parseStatus,
      status: parseStatus === 'ok' ? 'active' : 'unresolved',
      required: candidate.required !== false,
      evidence_refs: evidenceRefs,
      created_at: at,
      updated_at: at,
      verified_at: parseStatus === 'ok' ? at : null,
      verified_by: parseStatus === 'ok' ? (actor === 'user' ? 'user' : 'tool') : null,
    };
    memory.artifacts.push(item);
    if (superseded.length) memory.stats.artifactsSuperseded = (memory.stats.artifactsSuperseded || 0) + superseded.length;
    pruneSupersededArtifacts(memory);
    memory.stats.promoted += 1;
    return applied({ ok: true, applied: true, kind: 'artifact', item, superseded });
  }

  // constraint
  const text = clip(candidate.constraint || candidate.text);
  if (!text) return rejected('missing constraint text');
  const item = {
    id: nextId(memory, 'constraint'),
    text,
    source: sourceType === 'authority_constraint' ? (candidate.source === 'derived' ? 'derived' : 'authority') : sourceType === 'user_confirmed' ? 'user' : (candidate.source || 'derived'),
    strength: candidate.strength === 'soft' ? 'soft' : 'hard',
    status: 'active',
    evidence_refs: evidenceRefs,
    created_at: at,
  };
  memory.constraints.push(item);
  memory.stats.promoted += 1;
  return applied({ ok: true, applied: true, kind: 'constraint', item });
}

/** User/reviewer dismissal of one pending promotion candidate. */
export function dismissPromotion(state, queueId, { resolvedBy = 'user', at = Date.now(), note = '' } = {}) {
  migrateState(state);
  const entry = state.memory.promoteQueue.find((p) => p.id === queueId);
  if (!entry) return { ok: false, reason: 'promotion_not_found' };
  if (entry.status !== 'pending') return { ok: false, reason: 'promotion_already_resolved' };
  entry.status = 'dismissed';
  entry.resolved_by = resolvedBy;
  entry.resolved_at = at;
  entry.resolution_note = clip(note, 300) || null;
  return { ok: true, entry };
}

export function resolveConflict(state, conflictId, {
  resolution, resolvedBy = 'user', at = Date.now(),
} = {}) {
  migrateState(state);
  const memory = state.memory;
  const conflict = memory.conflicts.find((c) => c.id === conflictId);
  if (!conflict) return { ok: false, reason: 'conflict_not_found' };
  if (conflict.resolution) return { ok: false, reason: 'conflict_already_resolved' };
  if (!['accept_new', 'keep_old', 'reject_both'].includes(resolution)) return { ok: false, reason: 'invalid resolution' };
  const [oldId, newId] = conflict.items;
  const oldItem = memory.verified_facts.find((f) => f.id === oldId);
  const newItem = memory.verified_facts.find((f) => f.id === newId);
  if (!oldItem || !newItem) return { ok: false, reason: 'conflict_items_missing' };
  if (resolution === 'accept_new') {
    oldItem.status = 'superseded';
    oldItem.superseded_by = newItem.id;
    newItem.status = 'active';
    delete newItem.conflict_id;
  } else if (resolution === 'keep_old') {
    oldItem.status = 'active';
    delete oldItem.conflict_id;
    newItem.status = 'retracted';
  } else {
    oldItem.status = 'retracted';
    newItem.status = 'retracted';
  }
  conflict.resolution = resolution;
  conflict.resolved_by = resolvedBy;
  conflict.resolved_at = at;
  return { ok: true, conflict };
}

/** Mark artifacts (and facts referencing them) stale after a write/edit event. */
export function markArtifactsStale(state, changedPaths = [], at = Date.now()) {
  migrateState(state);
  const memory = state.memory;
  const paths = new Set((Array.isArray(changedPaths) ? changedPaths : [changedPaths]).map(normalizePath).filter(Boolean));
  if (paths.size === 0) return [];
  const changed = [];
  for (const artifact of memory.artifacts) {
    if (!artifact || artifact.status === 'superseded' || artifact.status === 'retracted') continue;
    if (!paths.has(normalizePath(artifact.path))) continue;
    if (artifact.status === 'stale') {
      // Refresh the invalidation time on every edit so a verification receipt
      // must be newer than the latest write, not merely newer than the first.
      artifact.stale_at = at;
      artifact.updated_at = at;
      continue;
    }
    if (!['active', 'unresolved'].includes(artifact.status)) continue;
    artifact.previous_status = artifact.status;
    artifact.status = 'stale';
    artifact.parse_status = 'stale';
    artifact.invalidated_by = artifact.path;
    artifact.stale_at = at;
    artifact.stale_reason = 'workspace_write';
    artifact.updated_at = at;
    memory.stats.artifactsStale += 1;
    changed.push(artifact);
  }
  if (changed.length > 0) {
    const ids = new Set(changed.map((a) => a.id));
    for (const fact of memory.verified_facts) {
      if (fact.status !== 'active') continue;
      if ((fact.evidence_refs || []).some((ref) => {
        const text = typeof ref === 'string' ? ref : ref?.id || '';
        return [...ids].some((id) => text === `artifact:${id}` || text === id);
      })) {
        fact.status = 'stale';
        fact.invalidated_by = [...ids].join(',');
        fact.updated_at = at;
      }
    }
  }
  return changed;
}

/** Lazy hash validation for artifacts; supplied hashOf(path) may throw. */
export function validateArtifacts(state, { hashOf, at = Date.now() } = {}) {
  migrateState(state);
  const memory = state.memory;
  const results = [];
  for (const artifact of memory.artifacts) {
    if (!isPlainObject(artifact) || artifact.status === 'retracted' || artifact.status === 'superseded') continue;
    if (artifact.status === 'stale') {
      // A stale artifact has two recovery paths:
      //  - a fresh verification receipt (verifyArtifact) updates the expected
      //    hash for the new content; or
      //  - the file content returns to the hash that was already verified, in
      //    which case the original evidence still applies.
      if (!artifact.hash || typeof hashOf !== 'function') {
        results.push({ id: artifact.id, status: 'stale', reason: 'stale_needs_reparse' });
        continue;
      }
      try {
        const current = hashOf(artifact.path);
        if (current && String(current) === String(artifact.hash)) {
          artifact.previous_status = 'stale';
          artifact.status = 'active';
          artifact.parse_status = 'ok';
          artifact.invalidated_by = null;
          artifact.stale_at = null;
          artifact.stale_reason = null;
          artifact.revalidated_at = at;
          artifact.updated_at = at;
          memory.stats.artifactsRevalidated = (memory.stats.artifactsRevalidated || 0) + 1;
          results.push({ id: artifact.id, status: 'active', reason: 'revalidated_from_stale' });
        } else {
          results.push({ id: artifact.id, status: 'stale', reason: 'stale_needs_reparse' });
        }
      } catch {
        results.push({ id: artifact.id, status: 'stale', reason: 'stale_needs_reparse' });
      }
      continue;
    }
    if (typeof hashOf !== 'function') {
      if (!artifact.hash) {
        artifact.status = 'unresolved';
        artifact.parse_status = 'unresolved';
      }
      results.push({ id: artifact.id, status: artifact.status, reason: 'no_hash_resolver' });
      continue;
    }
    try {
      const current = hashOf(artifact.path);
      if (!artifact.hash || !current) {
        artifact.previous_status = artifact.status;
        artifact.status = 'unresolved';
        artifact.parse_status = 'unresolved';
        artifact.updated_at = at;
        results.push({ id: artifact.id, status: 'unresolved', reason: 'missing_hash' });
      } else if (String(current) !== String(artifact.hash)) {
        artifact.previous_status = artifact.status;
        artifact.status = 'stale';
        artifact.parse_status = 'stale';
        artifact.invalidated_by = 'hash_changed';
        artifact.stale_at = at;
        artifact.stale_reason = 'hash_changed';
        artifact.updated_at = at;
        memory.stats.artifactsStale += 1;
        results.push({ id: artifact.id, status: 'stale', reason: 'hash_changed' });
      } else if (artifact.status === 'unresolved') {
        artifact.status = 'active';
        artifact.parse_status = 'ok';
        artifact.verified_at = at;
        artifact.updated_at = at;
        results.push({ id: artifact.id, status: 'active', reason: 'revalidated' });
      } else {
        results.push({ id: artifact.id, status: artifact.status, reason: 'ok' });
      }
    } catch {
      artifact.previous_status = artifact.status;
      artifact.status = 'unresolved';
      artifact.parse_status = 'unresolved';
      artifact.updated_at = at;
      results.push({ id: artifact.id, status: 'unresolved', reason: 'hash_unavailable' });
    }
  }
  return results;
}

/**
 * Apply a fresh verification receipt to an existing artifact (stale -> active
 * or unresolved -> active). `hash` must be the Host-computed hash of the
 * current content; `evidenceRefs` must include at least one valid hard-evidence
 * entry recorded at or after the artifact's last stale transition. This is the
 * explicit revival path; re-promoting the same artifact_key is the alternative
 * path that supersedes the old record.
 */
export function verifyArtifact(state, {
  artifactId = null, artifactKey = null, hash = '', evidenceRefs = [], at = Date.now(),
  actor = 'model', config = {}, reason = 'recheck',
} = {}) {
  migrateState(state);
  const memory = state.memory;
  const artifact = findCurrentArtifact(memory, { artifactId, artifactKey });
  if (!artifact) return { ok: false, reason: 'artifact_not_found' };
  if (state.riskTier === 'high' && actor !== 'user' && config.allowHighRiskAutoPromote !== true) {
    return { ok: false, reason: 'high_risk_requires_user_confirmation' };
  }
  const nextHash = clip(hash, 128);
  if (!nextHash) return { ok: false, reason: 'missing_current_hash' };
  const evidence = verifyEvidenceRefs(evidenceRefs, memory.evidenceLedger);
  if (!evidence.ok) return { ok: false, reason: evidence.reason };
  const staleAt = Number.isFinite(artifact.stale_at) ? artifact.stale_at : null;
  if (staleAt !== null && !evidence.valid.some((entry) => Number.isFinite(entry.at) && entry.at >= staleAt)) {
    return { ok: false, reason: 'stale_evidence' };
  }
  const previousStatus = artifact.status;
  const refs = safeStringArray(evidenceRefs, 12, 300);
  artifact.previous_status = previousStatus;
  artifact.status = 'active';
  artifact.parse_status = 'ok';
  artifact.hash = nextHash;
  artifact.verified_at = at;
  artifact.verified_by = actor === 'user' ? 'user' : 'tool';
  artifact.revalidated_at = at;
  artifact.updated_at = at;
  artifact.invalidated_by = null;
  artifact.stale_at = null;
  artifact.stale_reason = null;
  artifact.evidence_refs = [...new Set([...(Array.isArray(artifact.evidence_refs) ? artifact.evidence_refs : []), ...refs])];
  artifact.last_verification = {
    at,
    hash: nextHash,
    evidence_ids: evidence.valid.map((entry) => entry.id).slice(-12),
    reason: clip(reason, 200),
    actor,
  };
  memory.stats.artifactsRevalidated = (memory.stats.artifactsRevalidated || 0) + 1;
  return { ok: true, applied: true, kind: 'artifact', item: artifact, previousStatus, revived: previousStatus === 'stale' };
}

/** Record one model-visible forgotten block; details live in audit/UI only. */
export function recordForget(state, {
  kinds = {}, summary = '', recoverableRefs = [], reason = '', actor = 'system', at = Date.now(),
  shadowedSeqs = [], shadowedChars = 0, shadowedTokens = 0,
  policy = null, directionVersion = null, phase = null, rules = [], protectedSeqs = [], protectedReasons = null,
  cache = null, compactionId = null,
} = {}) {
  migrateState(state);
  const memory = state.memory;
  const tombstone = {
    id: nextId(memory, 'forget'),
    kinds: isPlainObject(kinds) ? JSON.parse(JSON.stringify(kinds)) : {},
    summary: clip(summary, 600),
    recoverable_refs: safeStringArray(recoverableRefs, TOMBSTONE_REF_CAP, TOMBSTONE_REF_MAX_CHARS),
    reason: clip(reason, 300),
    actor,
    at,
    shadowed_seqs: Array.isArray(shadowedSeqs) ? shadowedSeqs.slice(0, 200) : [],
    shadowed_chars: shadowedChars,
    shadowed_tokens: shadowedTokens,
    rehydration_count: 0,
    escalated: false,
    // V0.6 direction-aware audit: why this span was safe to forget, at which
    // direction version/phase, and which nodes were protected. Full reasons for
    // protected nodes stay out of the model-visible tombstone text.
    policy: policy || null,
    direction_version: Number.isFinite(directionVersion) ? directionVersion : null,
    phase: phase && typeof phase === 'object' ? JSON.parse(JSON.stringify(phase)) : null,
    rules: Array.isArray(rules) ? rules.slice(0, 20) : [],
    protected_seqs: Array.isArray(protectedSeqs) ? protectedSeqs.slice(0, 200) : [],
    protected_reasons: protectedReasons && typeof protectedReasons === 'object' ? JSON.parse(JSON.stringify(protectedReasons)) : null,
    cache: cache && typeof cache === 'object' ? JSON.parse(JSON.stringify(cache)) : null,
    compaction_id: clip(compactionId, 120) || null,
  };
  memory.tombstones.push(tombstone);
  if (memory.tombstones.length > MAX_TOMBSTONES) memory.tombstones = memory.tombstones.slice(-MAX_TOMBSTONES);
  memory.stats.forgets += 1;
  memory.stats.forgottenChars += shadowedChars || 0;
  return tombstone;
}

export function recordRehydration(state, {
  tombstoneId, costTokens = 0, at = Date.now(), threshold = DEFAULT_REHYDRATION_THRESHOLD, highRisk = null,
} = {}) {
  migrateState(state);
  const memory = state.memory;
  const tombstone = memory.tombstones.find((t) => t.id === tombstoneId);
  if (!tombstone) return { ok: false, reason: 'tombstone_not_found' };
  tombstone.rehydration_count = (tombstone.rehydration_count || 0) + 1;
  memory.stats.rehydrations += 1;
  if (Number.isFinite(costTokens) && costTokens > 0) memory.stats.rehydrationTokens = (memory.stats.rehydrationTokens || 0) + costTokens;
  let escalated = false;
  if (!tombstone.escalated && tombstone.rehydration_count >= Math.max(1, Number(threshold) || DEFAULT_REHYDRATION_THRESHOLD)) {
    tombstone.escalated = true;
    escalated = true;
    const escalation = {
      id: nextId(memory, 'escalate'),
      tombstoneId,
      at,
      action: 'stop_forgetting_and_keep_stable_item',
      requiresUserConfirmation: highRisk === true || state.riskTier === 'high',
    };
    memory.escalations.push(escalation);
    memory.stats.escalations += 1;
  }
  return { ok: true, escalated, tombstone };
}

export function renderForgottenLine(state) {
  const tombstones = state?.memory?.tombstones || [];
  if (tombstones.length === 0) return '';
  const counts = {};
  for (const tombstone of tombstones) {
    for (const [kind, n] of Object.entries(tombstone.kinds || {})) {
      if (Number.isFinite(n) && n > 0) counts[kind] = (counts[kind] || 0) + n;
    }
  }
  const parts = Object.entries(counts).map(([kind, n]) => `${n} ${kind}`);
  const total = tombstones.reduce((sum, t) => sum + Math.max(1, Object.values(t.kinds || {}).reduce((a, b) => a + (Number(b) || 0), 0)), 0);
  return `[forgotten: ${parts.length ? parts.join(', ') : `${total} items`}; recall available]`;
}

/** Compact, bounded brief injected into model context. Details are recall-only. */
export function renderCanonicalBrief(state, { maxChars = state?.memory?.briefBudgetChars || DEFAULT_BRIEF_CHARS } = {}) {
  migrateState(state);
  const memory = state.memory;
  const budget = Math.max(240, Number(maxChars) || DEFAULT_BRIEF_CHARS);
  const hardConstraints = memory.constraints.filter((c) => c.status === 'active' && c.strength === 'hard').map((c) => c.text);
  const softConstraints = memory.constraints.filter((c) => c.status === 'active' && c.strength === 'soft').map((c) => c.text);
  const decisions = memory.decisions.filter((d) => d.status === 'active').map((d) => d.decision);
  const openConflicts = memory.conflicts.filter((c) => !c.resolution);
  const artifactsNow = currentArtifacts(memory);
  const stale = artifactsNow.filter((a) => a.status === 'stale' || a.status === 'unresolved');
  const disputed = memory.verified_facts.filter((f) => f.status === 'disputed');
  // Per-line cap keeps one oversized constraint from consuming the whole budget
  // and hiding every other high-priority constraint.
  const lineCap = Math.max(60, Math.floor(budget / 4));
  const pieces = [];
  const push = (line, priority = 2) => { if (line && line.trim()) pieces.push({ text: line.trim(), priority }); };
  push('【canonical brief】', 0);
  push(`目标：${state.goal || '—'}`, 0);
  if (hardConstraints.length) {
    push('硬约束：', 0);
    for (const c of hardConstraints) push(`- ${c}`, 0);
  }
  if (softConstraints.length) {
    push('软约束：', 1);
    for (const c of softConstraints) push(`- ${c}`, 1);
  }
  if (decisions.length) {
    push('有效决策：', 1);
    // Newest first: older decisions are less likely to describe current intent.
    for (const d of decisions.slice(-6)) push(`- ${d}`, 1);
    if (decisions.length > 6) push(`- …另 ${decisions.length - 6} 项（recall）`, 2);
  }
  // An external card is already wrapped in <untrusted-external-direction-candidate>
  // by renderInjectedCard. Its unverified verification/open-question payload must
  // NOT also be copied into the trusted canonical brief (double injection with
  // no source boundary would let it escape the untrusted wrapper).
  if (state.card?.source === 'external') {
    push('下一步验证：（外部候选未验证，不进入可信 brief；仅在方向卡的 untrusted 包装段中呈现）', 2);
  } else {
    push(`下一步验证：${state.card?.next_verification_action || '—'}`, 2);
    if (Array.isArray(state.card?.open_questions) && state.card.open_questions.length) {
      push('开放问题：', 2);
      for (const q of state.card.open_questions.slice(0, 4)) push(`- ${q}`, 2);
    }
  }
  const warn = [];
  if (disputed.length) warn.push(`disputed=${disputed.length}`);
  if (openConflicts.length) warn.push(`open_conflicts=${openConflicts.length}`);
  if (stale.length) warn.push(`stale_artifacts=${stale.length}`);
  const pending = memory.promoteQueue.filter((p) => p.status === 'pending').length;
  if (pending) warn.push(`promote_rejected=${pending}`);
  if (warn.length) push(`待处理/风险：${warn.join('；')}（done_ready=false 的阻塞项见 /direction show）`, 1);
  push(`长期状态：facts=${memory.verified_facts.filter((f) => f.status === 'active').length} decisions=${decisions.length} artifacts=${artifactsNow.filter((a) => a.status === 'active').length} hypotheses=${memory.hypotheses.filter((h) => h.status === 'open').length}`, 2);
  push(renderForgottenLine(state), 2);
  push('说明：完整事实/证据/artifact 详情不进入系统提示；使用 direction_memory recall 按需检索。', 3);

  const ordered = pieces.map((p, i) => ({ ...p, i })).sort((a, b) => a.priority - b.priority || a.i - b.i);
  let out = '';
  let truncated = 0;
  for (let i = 0; i < ordered.length; i += 1) {
    const raw = ordered[i].text;
    const line = raw.length > lineCap ? `${raw.slice(0, lineCap - 1)}…` : raw;
    const candidate = out ? `${out}\n${line}` : line;
    if (candidate.length <= budget) {
      out = candidate;
    } else {
      truncated = ordered.length - i;
      const room = budget - (out ? out.length + 1 : 0);
      if (room > 4) out = out ? `${out}\n${line.slice(0, room - 1)}…` : `${line.slice(0, room - 1)}…`;
      break;
    }
  }
  if (truncated > 0) {
    const marker = `…（canonical brief 已按 ${budget} 字符预算截断 ${truncated} 项；详情用 direction_memory recall）`;
    if (out.length + marker.length + 1 <= budget || !out) out = `${out}${out ? '\n' : ''}${marker}`.slice(0, budget);
    else out = `${out.slice(0, Math.max(0, budget - marker.length - 1))}…\n${marker}`.slice(0, budget);
  }
  return out;
}

/** Formal done_ready predicate. Mode-specific acceptance can be injected. */
export function isDoneReady(state, { acceptanceMet = true, briefBudgetOk = true } = {}) {
  migrateState(state);
  const memory = state.memory;
  const blockers = [];
  if (memory.verified_facts.some((f) => f.status === 'disputed')) blockers.push('disputed_items');
  if (memory.conflicts.some((c) => !c.resolution)) blockers.push('open_conflicts');
  // Only the newest non-superseded record per artifact_key participates in
  // done_ready. Superseded history is never a blocker.
  if (currentArtifacts(memory).some((a) => a.required !== false && (a.status === 'stale' || a.status === 'unresolved' || a.parse_status === 'stale' || a.parse_status === 'unresolved'))) {
    blockers.push('stale_required_artifacts');
  }
  if (memory.verified_facts.some((f) => f.status === 'stale')) blockers.push('stale_facts');
  if (memory.promoteQueue.some((p) => p.status === 'pending')) blockers.push('pending_promotions');
  if (!acceptanceMet) blockers.push('acceptance_criteria_not_met');
  if (memory.version !== MEMORY_SCHEMA_VERSION) blockers.push('schema_policy_not_ready');
  if (!briefBudgetOk) blockers.push('brief_budget_not_ready');
  return { ready: blockers.length === 0, blockers };
}

export function renderMemorySummary(state) {
  migrateState(state);
  const memory = state.memory;
  const owner = state.context || {};
  const lines = [];
  lines.push('【长期任务状态 V0.5】');
  lines.push(`上下文 owner：策略=${owner.policy || 'auto'}；检测=${owner.detected || 'none'}${owner.backend ? `（${owner.backend}）` : ''}${owner.warning ? `；告警：${owner.warning}` : ''}`);
  const activeFacts = memory.verified_facts.filter((f) => f.status === 'active');
  const staleFacts = memory.verified_facts.filter((f) => f.status === 'stale');
  const disputed = memory.verified_facts.filter((f) => f.status === 'disputed');
  const openConflicts = memory.conflicts.filter((c) => !c.resolution);
  const activeDecisions = memory.decisions.filter((d) => d.status === 'active');
  const activeConstraints = memory.constraints.filter((c) => c.status === 'active');
  const artifactsNow = currentArtifacts(memory);
  const staleArtifacts = artifactsNow.filter((a) => a.status === 'stale' || a.status === 'unresolved' || a.parse_status === 'stale' || a.parse_status === 'unresolved');
  const supersededArtifacts = memory.artifacts.filter((a) => a.status === 'superseded');
  lines.push(`事实：active ${activeFacts.length} / stale ${staleFacts.length} / disputed ${disputed.length} | 假设：open ${memory.hypotheses.filter((h) => h.status === 'open').length} | 决策：active ${activeDecisions.length} | 约束：active ${activeConstraints.length}`);
  lines.push(`冲突：open ${openConflicts.length} | Promote 待处理：${memory.promoteQueue.filter((p) => p.status === 'pending').length}（累计拒绝 ${memory.stats.promotionRejected}） | Artifact：${artifactsNow.length}（stale/unresolved ${staleArtifacts.length}；superseded ${supersededArtifacts.length}） | 证据账本：${memory.evidenceLedger.length}`);
  lines.push(`遗忘：tombstones ${memory.tombstones.length} | 释放字符 ${memory.stats.forgottenChars || 0} | 重检索 ${memory.stats.rehydrations} | 升级 ${memory.stats.escalations} | 丢弃/拒绝 Promote ${memory.stats.promotionRejected}`);
  if (activeDecisions.length) {
    lines.push('有效决策：');
    for (const d of activeDecisions.slice(-5)) lines.push(`- ${d.id}: ${d.decision}`);
  }
  if (activeFacts.length) {
    lines.push('有效事实（摘要，详情 recall）：');
    for (const f of activeFacts.slice(-5)) lines.push(`- ${f.id}: ${f.claim}`);
  }
  for (const conflict of openConflicts.slice(-5)) {
    lines.push(`未解决冲突 ${conflict.id}（key=${conflict.key}）：${conflict.items.join(' ↔ ')}`);
  }
  const forgotten = renderForgottenLine(state);
  if (forgotten) lines.push(`模型可见遗忘：${forgotten}`);
  const done = isDoneReady(state);
  lines.push(`done_ready=${done.ready ? 'true' : `false（${done.blockers.join(', ')}）`}`);
  lines.push('详细证据/artifact/假设不进系统提示；可用 direction_memory recall 查询。');
  return lines.join('\n');
}

/** Direction tool-result evidence helper: Host-derived, not model-supplied JSON. */
export function extractWrittenPaths(toolName, args) {
  if (!isPlainObject(args)) return [];
  const out = [];
  const add = (p) => { const path = clip(p, 500); if (path && !out.includes(path)) out.push(path); };
  if (toolName === 'write' || toolName === 'edit' || toolName === 'str_replace_editor') {
    add(args.file_path || args.path || args.target_file);
  } else if (toolName === 'apply_patch') {
    const input = typeof args.input === 'string' ? args.input : '';
    for (const match of input.matchAll(/^\*\*\* (?:Add|Update|Delete|Move) File: (.+)$/gmu)) add(match[1]);
    for (const match of input.matchAll(/^\*\*\* Move to: (.+)$/gmu)) add(match[1]);
  }
  return out.slice(0, 20);
}

export function memoryRecall(state, { kind = null, query = '', limit = 8, tombstoneId = null, threshold = DEFAULT_REHYDRATION_THRESHOLD } = {}) {
  migrateState(state);
  const memory = state.memory;
  memory.stats.recalls += 1;
  const max = Math.min(20, Math.max(1, Number(limit) || 8));
  if (tombstoneId) {
    const tombstone = memory.tombstones.find((t) => t.id === tombstoneId);
    if (!tombstone) return { ok: false, reason: 'tombstone_not_found', rehydration: { ok: false } };
    const rehydration = recordRehydration(state, { tombstoneId, threshold });
    return { ok: true, tombstone, rehydration };
  }
  const q = String(query || '').trim().toLowerCase();
  const match = (text) => !q || String(text || '').toLowerCase().includes(q);
  const collections = [];
  if (!kind || kind === 'fact' || kind === 'facts') collections.push(['verified_facts', memory.verified_facts, (x) => `${x.id} ${x.claim} ${x.status}`]);
  if (!kind || kind === 'decision' || kind === 'decisions') collections.push(['decisions', memory.decisions, (x) => `${x.id} ${x.decision} ${x.status}`]);
  if (!kind || kind === 'artifact' || kind === 'artifacts') collections.push(['artifacts', memory.artifacts, (x) => `${x.id} ${x.path} ${x.status}`]);
  if (!kind || kind === 'hypothesis' || kind === 'hypotheses') collections.push(['hypotheses', memory.hypotheses, (x) => `${x.id} ${x.hypothesis} ${x.status}`]);
  if (!kind || kind === 'constraint' || kind === 'constraints') collections.push(['constraints', memory.constraints, (x) => `${x.id} ${x.text} ${x.status}`]);
  if (!kind || kind === 'conflict' || kind === 'conflicts') collections.push(['conflicts', memory.conflicts, (x) => `${x.id} ${x.key} ${x.resolution || 'open'}`]);
  const result = {};
  for (const [name, list, render] of collections) {
    const items = list.filter((item) => match(render(item))).slice(-max);
    if (items.length) result[name] = items;
  }
  return { ok: true, query: q || null, kind: kind || null, result };
}
