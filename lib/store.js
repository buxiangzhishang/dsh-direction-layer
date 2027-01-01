/**
 * Append-only JSONL audit storage. Each line is a complete post-event snapshot;
 * the last valid line is the state used on resume. The file is plugin-owned
 * data, not a Session event log.
 */
import {
  appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, statSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

export function safeSessionId(sessionId) {
  return String(sessionId || 'unknown').replace(/[^A-Za-z0-9._-]/gu, '_');
}

/**
 * Read only the final byte to decide whether an append needs a separating
 * newline. The previous implementation read the whole file before every append,
 * which made long audit/usage logs O(n^2) over a run.
 */
export function fileEndsWithNewline(path) {
  let fd;
  try {
    fd = openSync(path, 'r');
    const { size } = fstatSync(fd);
    if (size <= 0) return true;
    const tail = Buffer.allocUnsafe(1);
    readSync(fd, tail, 0, 1, size - 1);
    return tail[0] === 0x0a;
  } catch {
    return true;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* best effort */ }
    }
  }
}

export class AuditStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.sessionsDir = join(dataDir, 'sessions');
    // `recent()` is polled every 2.5s by the title-bar chip. Cache the
    // display-safe projection per session and validate it against size+mtime,
    // so an unchanged file costs one stat instead of a full read + parse.
    this.recentCache = new Map();
    this.stats = { recentHits: 0, recentMisses: 0, recentBytesRead: 0, appendChecks: 0 };
  }

  pathFor(sessionId) {
    return join(this.sessionsDir, `${safeSessionId(sessionId)}.jsonl`);
  }

  evidencePathFor(sessionId) {
    return join(this.dataDir, 'evidence', `${safeSessionId(sessionId)}.jsonl`);
  }

  /**
   * Append one Host-derived evidence entry to an independent journal. Unlike
   * the whole-state audit snapshot, this is O(1) per tool result and survives
   * a restart even when no direction checkpoint was saved afterwards.
   */
  appendEvidence(sessionId, entry) {
    mkdirSync(dirname(this.evidencePathFor(sessionId)), { recursive: true });
    const path = this.evidencePathFor(sessionId);
    if (existsSync(path) && !fileEndsWithNewline(path)) {
      appendFileSync(path, '\n', 'utf8');
    }
    appendFileSync(path, `${JSON.stringify(entry)}\n`, 'utf8');
    return path;
  }

  /** Read the evidence journal, skipping torn/corrupt trailing lines. */
  loadEvidence(sessionId) {
    const path = this.evidencePathFor(sessionId);
    if (!existsSync(path)) return [];
    let raw;
    try {
      raw = readFileSync(path, 'utf8');
    } catch {
      return [];
    }
    const entries = [];
    for (const line of raw.split(/\r?\n/u)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed && typeof parsed === 'object' && parsed.id) entries.push(parsed);
      } catch {
        // Torn tail line: isolate by ignoring it, never hide earlier entries.
      }
    }
    return entries;
  }

  ensureDir() {
    mkdirSync(this.sessionsDir, { recursive: true });
  }

  load(sessionId) {
    const path = this.pathFor(sessionId);
    if (!existsSync(path)) return null;
    let raw;
    try {
      raw = readFileSync(path, 'utf8');
    } catch {
      return null;
    }
    let last = null;
    const lines = raw.split(/\r?\n/u);
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const record = JSON.parse(line);
        if (record && record.v === 1 && record.state && typeof record.state === 'object') {
          last = record.state;
        }
      } catch {
        // A torn trailing line must not discard the last valid state.
      }
    }
    return last;
  }

  append(sessionId, record) {
    this.ensureDir();
    const path = this.pathFor(sessionId);
    // A crash can leave a torn non-newline-terminated line. Isolate it before
    // appending so it cannot swallow this new complete record on reload. Only
    // the last byte is inspected; appends never reread the whole log.
    this.stats.appendChecks += 1;
    if (existsSync(path) && !fileEndsWithNewline(path)) {
      appendFileSync(path, '\n', 'utf8');
    }
    appendFileSync(path, `${JSON.stringify(record)}\n`, 'utf8');
    this.recentCache.delete(sessionId);
    return path;
  }

  /**
   * Last `limit` audit records (oldest → newest) for the read-only UI timeline.
   * Returns only display-safe metadata (no snapshot state); a corrupt/torn line
   * is skipped and never hides earlier valid records.
   */
  recent(sessionId, limit = 25) {
    const path = this.pathFor(sessionId);
    if (!existsSync(path)) {
      this.recentCache.delete(sessionId);
      return [];
    }
    const n = Math.max(1, Math.min(100, Number.isFinite(limit) ? Math.trunc(limit) : 25));
    let stat;
    try {
      stat = statSync(path);
    } catch {
      this.recentCache.delete(sessionId);
      return [];
    }
    const cached = this.recentCache.get(sessionId);
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
      this.stats.recentHits += 1;
      return cached.records.slice(-n);
    }
    this.stats.recentMisses += 1;
    let raw;
    try {
      raw = readFileSync(path, 'utf8');
    } catch {
      this.recentCache.delete(sessionId);
      return [];
    }
    this.stats.recentBytesRead += Buffer.byteLength(raw);
    const out = [];
    for (const line of raw.split(/\r?\n/u)) {
      if (!line.trim()) continue;
      try {
        const record = JSON.parse(line);
        if (!record || record.v !== 1 || !record.state || typeof record.state !== 'object') continue;
        out.push({
          seq: Number.isSafeInteger(record.seq) ? record.seq : null,
          at: typeof record.at === 'string' ? record.at : null,
          type: typeof record.type === 'string' ? record.type : 'unknown',
          actor: typeof record.actor === 'string' ? record.actor : null,
          summary: typeof record.summary === 'string' ? record.summary : '',
          auto: record.state.auto === true,
          // The initial card is persisted inside the `started` record's state
          // snapshot (there is no separate direction/initial record for it),
          // so expose a small display-safe summary for the UI timeline.
          card: record.state.card && record.state.card.initialized === true ? {
            version: Number.isFinite(record.state.card.version) ? record.state.card.version : null,
            leading_item: typeof record.state.card.leading_item === 'string' ? record.state.card.leading_item : '',
            next_verification_action: typeof record.state.card.next_verification_action === 'string' ? record.state.card.next_verification_action : '',
            source: typeof record.state.card.source === 'string' ? record.state.card.source : null,
          } : null,
          before: record.detail && typeof record.detail.before === 'object' ? record.detail.before : null,
          after: record.detail && typeof record.detail.after === 'object' ? record.detail.after : null,
        });
      } catch {
        // Skip a torn/unknown line.
      }
    }
    // The widest legal limit is 100; keeping only that tail bounds memory while
    // preserving every record any caller can request.
    this.recentCache.delete(sessionId);
    this.recentCache.set(sessionId, {
      size: stat.size, mtimeMs: stat.mtimeMs, records: out.slice(-100),
    });
    while (this.recentCache.size > 64) {
      const oldest = this.recentCache.keys().next().value;
      this.recentCache.delete(oldest);
    }
    return out.slice(-n);
  }

  /** Test/diagnostic counters for the recent() cache. */
  cacheStats() {
    return { ...this.stats, cachedSessions: this.recentCache.size };
  }

  dataPathFor(sessionId) {
    return this.pathFor(sessionId);
  }

  // Kept for tests/diagnostics; not used by the runtime.
  directory() {
    return dirname(this.pathFor('probe'));
  }
}
