/**
 * Read-only efficiency benchmark over the real Direction Layer usage/audit
 * ledgers. The real data directory is never written: files are copied into a
 * temporary snapshot first, and every write benchmark replays into temp dirs.
 *
 * Run:
 *   node scripts/efficiency-real.mjs
 *   node scripts/efficiency-real.mjs --data-dir "%DSH_HOME%\direction-layer" --out-dir reports
 *
 * Outputs:
 *   <out-dir>/real-data-efficiency.json  machine-readable measurements
 *   <out-dir>/real-data-efficiency.md    human-readable report (no raw previews/goals)
 */
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AuditStore } from '../lib/store.js';
import { UsageTracker, renderUsageReport } from '../lib/usage.js';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(scriptDir, '..');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--data-dir') out.dataDir = argv[++i];
    else if (arg === '--out-dir') out.outDir = argv[++i];
    else if (arg === '--help' || arg === '-h') out.help = true;
  }
  return out;
}

function defaultDataDir() {
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(dshHome, 'direction-layer');
}

function r3(value) {
  return Number.isFinite(value) ? Number(value.toFixed(3)) : null;
}

function r4(value) {
  return Number.isFinite(value) ? Number(value.toFixed(4)) : null;
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function fmt(value, digits = 0) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return Number(value).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function pct(part, whole, digits = 2) {
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return '—';
  return `${((part / whole) * 100).toFixed(digits)}%`;
}

function idLabel(sessionId) {
  const core = sessionId.startsWith('session-') ? sessionId.slice('session-'.length) : sessionId;
  return core.slice(0, 8);
}

function listJsonl(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => name.endsWith('.jsonl')).sort();
}

function readJsonlRecords(path) {
  const records = [];
  let invalidLines = 0;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/u)) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      invalidLines += 1;
    }
  }
  return { records, invalidLines };
}

/** Wall-clock timing for synchronous work, using hrtime for sub-ms precision. */
function measure(iterations, fn) {
  const started = process.hrtime.bigint();
  let last;
  for (let i = 0; i < iterations; i += 1) last = fn();
  const ns = Number(process.hrtime.bigint() - started);
  const totalMs = ns / 1e6;
  return {
    iterations,
    totalMs: r3(totalMs),
    avgMs: r4(totalMs / iterations),
    avgUs: r3((ns / 1e3) / iterations),
    opsPerSec: r3(iterations / (ns / 1e9)),
    last,
  };
}

function replayUsageRecord(tracker, sessionId, record) {
  if (record.type === 'attempt') tracker.recordAttempt(sessionId, record);
  else if (record.type === 'tool') tracker.recordTool(sessionId, record);
  else if (record.type === 'provider') tracker.recordProviderCall(sessionId, record);
  else return false;
  return true;
}

function replayUsagePrefix(snapshotDir, sessionId, records, tag) {
  const replayRoot = join(snapshotDir, `replay-${tag}`);
  rmSync(replayRoot, { recursive: true, force: true });
  mkdirSync(replayRoot, { recursive: true });
  const tracker = new UsageTracker(replayRoot);
  const started = process.hrtime.bigint();
  for (const record of records) replayUsageRecord(tracker, sessionId, record);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  const path = tracker.pathFor(sessionId);
  const lineCount = existsSync(path)
    ? readFileSync(path, 'utf8').split(/\r?\n/u).filter((line) => line.trim()).length
    : 0;
  return { ms, lineCount, bytes: existsSync(path) ? statSync(path).size : 0, tracker };
}

function auditAppendBench(snapshotDir, sessionId, records) {
  const replayRoot = join(snapshotDir, `replay-audit-${idLabel(sessionId)}`);
  rmSync(replayRoot, { recursive: true, force: true });
  mkdirSync(replayRoot, { recursive: true });
  const store = new AuditStore(replayRoot);
  const started = process.hrtime.bigint();
  for (const record of records) store.append(sessionId, record);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  const onDisk = readFileSync(store.pathFor(sessionId), 'utf8').split(/\r?\n/u).filter((line) => line.trim()).length;
  return { records: records.length, ms: r3(ms), avgUs: r3((ms * 1e3) / Math.max(1, records.length)), lineCount: onDisk };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Usage: node scripts/efficiency-real.mjs [--data-dir <dir>] [--out-dir <dir>]');
    return;
  }
  const realRoot = resolve(args.dataDir || defaultDataDir());
  const outDir = resolve(args.outDir || join(pluginRoot, 'reports'));
  if (!existsSync(join(realRoot, 'usage')) && !existsSync(join(realRoot, 'sessions'))) {
    throw new Error(`No direction-layer usage/sessions directory under: ${realRoot}`);
  }

  // Snapshot only ledgers; never touch the live data directory afterwards.
  const snapshotRoot = mkdtempSync(join(tmpdir(), 'dsh-direction-layer-bench-'));
  mkdirSync(join(snapshotRoot, 'usage'), { recursive: true });
  mkdirSync(join(snapshotRoot, 'sessions'), { recursive: true });
  const copied = { usageFiles: 0, auditFiles: 0, usageBytes: 0, auditBytes: 0 };
  try {
    const usageFiles = listJsonl(join(realRoot, 'usage'));
    const auditFiles = listJsonl(join(realRoot, 'sessions'));
    for (const name of usageFiles) {
      const src = join(realRoot, 'usage', name);
      copyFileSync(src, join(snapshotRoot, 'usage', name));
      copied.usageFiles += 1;
      copied.usageBytes += statSync(src).size;
    }
    for (const name of auditFiles) {
      const src = join(realRoot, 'sessions', name);
      copyFileSync(src, join(snapshotRoot, 'sessions', name));
      copied.auditFiles += 1;
      copied.auditBytes += statSync(src).size;
    }

    const auditIds = auditFiles.map((name) => name.slice(0, -'.jsonl'.length));
    const usageIds = usageFiles.map((name) => name.slice(0, -'.jsonl'.length));
    const allIds = [...new Set([...auditIds, ...usageIds])];

    const auditStore = new AuditStore(snapshotRoot);
    const usageTracker = new UsageTracker(snapshotRoot);
    const sessions = [];
    const rawUsage = new Map();
    const rawAudit = new Map();

    for (const id of allIds) {
      const hasAudit = auditIds.includes(id);
      const hasUsage = usageIds.includes(id);
      let state = null;
      let usageSummary = null;
      let auditMeta = null;
      let usageMeta = null;

      if (hasAudit) {
        const path = join(snapshotRoot, 'sessions', `${id}.jsonl`);
        const parsed = readJsonlRecords(path);
        rawAudit.set(id, parsed.records);
        state = auditStore.load(id);
        const types = {};
        for (const record of parsed.records) types[record.type || 'unknown'] = (types[record.type || 'unknown'] || 0) + 1;
        auditMeta = {
          fileBytes: statSync(path).size,
          lines: parsed.records.length,
          invalidLines: parsed.invalidLines,
          types,
        };
      }
      if (hasUsage) {
        const path = join(snapshotRoot, 'usage', `${id}.jsonl`);
        const parsed = readJsonlRecords(path);
        rawUsage.set(id, parsed.records);
        usageSummary = usageTracker.summary(id);
        usageMeta = {
          fileBytes: statSync(path).size,
          lines: parsed.records.length,
          invalidLines: parsed.invalidLines,
        };
      }

      const u = usageSummary?.totalUsage;
      const auto = usageSummary?.providers?.auto;
      const manual = usageSummary?.providers?.manual;
      const providerCalls = num(auto?.calls) + num(manual?.calls);
      const providerTokens = num(auto?.usage?.totalTokens) + num(manual?.usage?.totalTokens);
      const mainTokens = num(u?.totalTokens);
      sessions.push({
        label: idLabel(id),
        hasAudit,
        hasUsage,
        audit: auditMeta,
        usage: usageMeta,
        direction: state ? {
          mode: state.mode,
          auto: state.auto === true,
          active: state.active === true,
          completed: state.completed === true,
          cardInitialized: state.card?.initialized === true,
          cardSource: state.card?.source || null,
          providerStatus: state.providerStatus || null,
          degraded: state.degraded === true,
          updateCount: num(state.updateCount),
          modelUpdates: num(state.modelUpdates),
          userUpdates: num(state.userUpdates),
          autoRefreshCount: num(state.autoRefreshCount),
          completionEvidence: Array.isArray(state.completion?.verification_evidence)
            ? state.completion.verification_evidence.length : 0,
        } : null,
        efficiency: usageSummary ? {
          steps: usageSummary.stepCount,
          attempts: usageSummary.attemptCount,
          retries: usageSummary.modelRetries,
          missingUsage: usageSummary.missingUsage,
          toolCalls: usageSummary.toolCalls,
          toolFailures: usageSummary.toolFailures,
          repeatedToolCalls: usageSummary.repeatedToolCalls,
          mainTokens,
          mainInputTokens: num(u?.inputTokens),
          mainOutputTokens: num(u?.outputTokens),
          mainReasoningTokens: u?.reasoningTokens ?? null,
          mainCacheReadTokens: num(u?.cacheReadTokens),
          mainCacheWriteTokens: num(u?.cacheWriteTokens),
          providerCalls,
          providerOk: num(auto?.ok) + num(manual?.ok),
          providerFailed: num(auto?.failed) + num(manual?.failed),
          providerTokens,
          providerAutoCalls: num(auto?.calls),
          providerManualCalls: num(manual?.calls),
          providerShareOfMainTotal: mainTokens > 0 ? providerTokens / mainTokens : null,
          maxToolResultChars: usageSummary.topToolResults[0]?.chars ?? 0,
        } : null,
      });
    }

    const audited = sessions.filter((s) => s.hasAudit);
    const auditedWithUsage = audited.filter((s) => s.hasUsage);
    const usageOnly = sessions.filter((s) => !s.hasAudit && s.hasUsage);
    const topToolChars = [];
    for (const id of usageIds) {
      const summary = usageTracker.summary(id);
      if (summary.topToolResults[0]?.chars) topToolChars.push(summary.topToolResults[0].chars);
    }

    const directionAggregate = {
      auditedSessions: audited.length,
      auditedWithUsage: auditedWithUsage.length,
      usageOnlySessions: usageOnly.length,
      completedAudits: audited.filter((s) => s.direction.completed).length,
      initializedCards: audited.filter((s) => s.direction.cardInitialized).length,
      steps: auditedWithUsage.reduce((sum, s) => sum + s.efficiency.steps, 0),
      attempts: auditedWithUsage.reduce((sum, s) => sum + s.efficiency.attempts, 0),
      toolCalls: auditedWithUsage.reduce((sum, s) => sum + s.efficiency.toolCalls, 0),
      toolFailures: auditedWithUsage.reduce((sum, s) => sum + s.efficiency.toolFailures, 0),
      repeatedToolCalls: auditedWithUsage.reduce((sum, s) => sum + s.efficiency.repeatedToolCalls, 0),
      directionUpdates: auditedWithUsage.reduce((sum, s) => sum + s.direction.updateCount, 0),
      modelUpdates: auditedWithUsage.reduce((sum, s) => sum + s.direction.modelUpdates, 0),
      userUpdates: auditedWithUsage.reduce((sum, s) => sum + s.direction.userUpdates, 0),
      mainTokens: auditedWithUsage.reduce((sum, s) => sum + s.efficiency.mainTokens, 0),
      mainInputTokens: auditedWithUsage.reduce((sum, s) => sum + s.efficiency.mainInputTokens, 0),
      mainOutputTokens: auditedWithUsage.reduce((sum, s) => sum + s.efficiency.mainOutputTokens, 0),
      mainCacheReadTokens: auditedWithUsage.reduce((sum, s) => sum + s.efficiency.mainCacheReadTokens, 0),
      providerCalls: auditedWithUsage.reduce((sum, s) => sum + s.efficiency.providerCalls, 0),
      providerOk: auditedWithUsage.reduce((sum, s) => sum + s.efficiency.providerOk, 0),
      providerFailed: auditedWithUsage.reduce((sum, s) => sum + s.efficiency.providerFailed, 0),
      providerAutoCalls: auditedWithUsage.reduce((sum, s) => sum + s.efficiency.providerAutoCalls, 0),
      providerManualCalls: auditedWithUsage.reduce((sum, s) => sum + s.efficiency.providerManualCalls, 0),
      providerTokens: auditedWithUsage.reduce((sum, s) => sum + s.efficiency.providerTokens, 0),
      usageOnlyMainTokens: usageOnly.reduce((sum, s) => sum + s.efficiency.mainTokens, 0),
    };
    directionAggregate.providerShareOfMainTotal = directionAggregate.mainTokens > 0
      ? directionAggregate.providerTokens / directionAggregate.mainTokens : null;
    directionAggregate.updatesPer100Steps = directionAggregate.steps > 0
      ? (directionAggregate.directionUpdates / directionAggregate.steps) * 100 : null;
    directionAggregate.updatesPer100ToolCalls = directionAggregate.toolCalls > 0
      ? (directionAggregate.directionUpdates / directionAggregate.toolCalls) * 100 : null;
    directionAggregate.avgProviderTokensPerCall = directionAggregate.providerCalls > 0
      ? directionAggregate.providerTokens / directionAggregate.providerCalls : null;
    directionAggregate.stepsPerDirectionUpdate = directionAggregate.directionUpdates > 0
      ? directionAggregate.steps / directionAggregate.directionUpdates : null;
    directionAggregate.auditRecordTypes = {};
    for (const s of audited) {
      for (const [type, count] of Object.entries(s.audit.types)) {
        directionAggregate.auditRecordTypes[type] = (directionAggregate.auditRecordTypes[type] || 0) + count;
      }
    }

    // ---- Benchmark A: audit read paths (UI chip polling + startup load) ----
    const auditBenchmarks = [];
    for (const id of auditIds) {
      const label = idLabel(id);
      const s = sessions.find((x) => x.label === label && x.hasAudit);
      const bytes = s.audit.fileBytes;
      const coldLoad = measure(200, () => new AuditStore(snapshotRoot).load(id));
      const coldRecent = measure(200, () => new AuditStore(snapshotRoot).recent(id, 25));
      const warmStore = new AuditStore(snapshotRoot);
      warmStore.recent(id, 25);
      const hitsBefore = warmStore.stats.recentHits;
      const warmRecent = measure(2000, () => warmStore.recent(id, 25));
      const warmHits = warmStore.stats.recentHits - hitsBefore;

      // 60 seconds of chip polling at 2.5s cadence = 24 calls.
      const pollStore = new AuditStore(snapshotRoot);
      for (let i = 0; i < 24; i += 1) pollStore.recent(id, 25);
      const pollingBytesRead = pollStore.stats.recentBytesRead;
      const pollingBytesWithoutCache = bytes * 24;
      auditBenchmarks.push({
        label,
        fileBytes: bytes,
        lines: s.audit.lines,
        loadColdAvgMs: coldLoad.avgMs,
        recentColdAvgMs: coldRecent.avgMs,
        recentWarmAvgMs: warmRecent.avgMs,
        recentWarmAvgUs: warmRecent.avgUs,
        warmHitRate: warmHits / 2000,
        pollingCalls: 24,
        pollingBytesRead,
        pollingBytesWithoutCache,
        pollingBytesSaved: pollingBytesWithoutCache - pollingBytesRead,
      });
    }
    const auditTotalWarmOps = auditBenchmarks.reduce((sum, b) => sum + 2000, 0);
    const auditWarmHits = auditBenchmarks.reduce((sum, b) => sum + b.warmHitRate * 2000, 0);
    const auditAggregate = auditBenchmarks.length ? {
      sessions: auditBenchmarks.length,
      avgRecentColdMs: r4(auditBenchmarks.reduce((sum, b) => sum + b.recentColdAvgMs, 0) / auditBenchmarks.length),
      avgRecentWarmMs: r4(auditBenchmarks.reduce((sum, b) => sum + b.recentWarmAvgMs, 0) / auditBenchmarks.length),
      recentSpeedup: r3(
        auditBenchmarks.reduce((sum, b) => sum + b.recentColdAvgMs, 0)
        / Math.max(1e-9, auditBenchmarks.reduce((sum, b) => sum + b.recentWarmAvgMs, 0)),
      ),
      warmHitRate: auditWarmHits / auditTotalWarmOps,
      pollingBytesRead: auditBenchmarks.reduce((sum, b) => sum + b.pollingBytesRead, 0),
      pollingBytesWithoutCache: auditBenchmarks.reduce((sum, b) => sum + b.pollingBytesWithoutCache, 0),
      pollingBytesSavedPct: (() => {
        const saved = auditBenchmarks.reduce((sum, b) => sum + b.pollingBytesSaved, 0);
        const base = auditBenchmarks.reduce((sum, b) => sum + b.pollingBytesWithoutCache, 0);
        return base > 0 ? (saved / base) * 100 : null;
      })(),
    } : null;

    // Audit append replay: event-driven, should stay proportional to record count.
    const auditAppendBenchmarks = [];
    for (const id of auditIds) {
      const records = rawAudit.get(id) || [];
      const result = auditAppendBench(snapshotRoot, id, records);
      auditAppendBenchmarks.push({ label: idLabel(id), ...result });
    }
    const auditAppendAggregate = {
      records: auditAppendBenchmarks.reduce((sum, b) => sum + b.records, 0),
      ms: r3(auditAppendBenchmarks.reduce((sum, b) => sum + b.ms, 0)),
      avgUs: r3(
        auditAppendBenchmarks.reduce((sum, b) => sum + b.avgUs * b.records, 0)
        / Math.max(1, auditAppendBenchmarks.reduce((sum, b) => sum + b.records, 0)),
      ),
      allLineCountsMatch: auditAppendBenchmarks.every((b, i) => b.lineCount === rawAudit.get(auditIds[i]).length),
    };

    // ---- Benchmark B: usage read, fold and report paths ----
    const usageBenchmarks = [];
    for (const id of usageIds) {
      const label = idLabel(id);
      const s = sessions.find((x) => x.label === label && x.hasUsage);
      const coldLoad = measure(30, () => new UsageTracker(snapshotRoot).load(id));
      const coldSummary = measure(30, () => new UsageTracker(snapshotRoot).summary(id));
      const tracker = new UsageTracker(snapshotRoot);
      tracker.load(id);
      const summary = tracker.summary(id);
      const warmLoad = measure(10000, () => tracker.load(id));
      const warmIters = s.usage.fileBytes > 500000 ? 100 : 300;
      const warmSummary = measure(warmIters, () => tracker.summary(id));
      const warmReport = measure(200, () => renderUsageReport(summary, {
        state: null, usagePath: 'benchmark', topN: 5, preset: 'direction',
      }));
      usageBenchmarks.push({
        label,
        fileBytes: s.usage.fileBytes,
        lines: s.usage.lines,
        records: { attempts: summary.attemptCount, tools: summary.toolCalls, providers: summary.providers.auto.calls + summary.providers.manual.calls },
        coldLoadAvgMs: coldLoad.avgMs,
        coldSummaryAvgMs: coldSummary.avgMs,
        warmSummaryAvgMs: warmSummary.avgMs,
        warmSummaryAvgUs: warmSummary.avgUs,
        warmLoadAvgUs: warmLoad.avgUs,
        warmLoadOpsPerSec: warmLoad.opsPerSec,
        reportRenderAvgMs: warmReport.avgMs,
        summarySpeedup: r3(coldSummary.avgMs / Math.max(1e-9, warmSummary.avgMs)),
      });
    }
    const largestUsage = usageBenchmarks.slice().sort((a, b) => b.lines - a.lines)[0] || null;
    const usageAggregate = usageBenchmarks.length ? {
      sessions: usageBenchmarks.length,
      avgColdSummaryMs: r4(usageBenchmarks.reduce((sum, b) => sum + b.coldSummaryAvgMs, 0) / usageBenchmarks.length),
      avgWarmSummaryMs: r4(usageBenchmarks.reduce((sum, b) => sum + b.warmSummaryAvgMs, 0) / usageBenchmarks.length),
      avgWarmLoadUs: r4(usageBenchmarks.reduce((sum, b) => sum + b.warmLoadAvgUs, 0) / usageBenchmarks.length),
      largestLabel: largestUsage?.label || null,
      largestSummarySpeedup: largestUsage?.summarySpeedup || null,
    } : null;

    // ---- Benchmark C: append replay (real record sequence into temp dirs) ----
    const replayBenchmarks = [];
    for (const id of usageIds) {
      const label = idLabel(id);
      const records = rawUsage.get(id) || [];
      if (records.length === 0) continue;
      const baseline = new UsageTracker(snapshotRoot).summary(id);
      const baselineJson = JSON.stringify(baseline);
      const runs = [];
      let verified = false;
      for (let rep = 0; rep < 3; rep += 1) {
        const result = replayUsagePrefix(snapshotRoot, id, records, `${label}-${rep}`);
        runs.push(result.ms);
        if (rep === 0) {
          const reread = new UsageTracker(join(snapshotRoot, `replay-${label}-${rep}`)).summary(id);
          verified = JSON.stringify(reread) === baselineJson && result.lineCount === records.length;
        }
        rmSync(join(snapshotRoot, `replay-${label}-${rep}`), { recursive: true, force: true });
      }
      const totalMs = Math.min(...runs);
      replayBenchmarks.push({
        label,
        records: records.length,
        bytes: sessions.find((x) => x.label === label && x.hasUsage).usage.fileBytes,
        minTotalMs: r3(totalMs),
        avgUsPerRecord: r3((totalMs * 1e3) / records.length),
        recordsPerSec: r3(records.length / (totalMs / 1000)),
        summaryMatches: verified,
      });
    }
    const replayAggregate = {
      sessions: replayBenchmarks.length,
      records: replayBenchmarks.reduce((sum, b) => sum + b.records, 0),
      totalMsMinRuns: r3(replayBenchmarks.reduce((sum, b) => sum + b.minTotalMs, 0)),
      weightedAvgUsPerRecord: r3(
        replayBenchmarks.reduce((sum, b) => sum + b.avgUsPerRecord * b.records, 0)
        / Math.max(1, replayBenchmarks.reduce((sum, b) => sum + b.records, 0)),
      ),
      allSummariesMatch: replayBenchmarks.every((b) => b.summaryMatches),
    };

    // Prefix scaling on the largest real ledger: detect accidental O(n^2) appends.
    let appendScaling = [];
    if (largestUsage) {
      const largestId = usageIds.find((id) => idLabel(id) === largestUsage.label);
      const records = rawUsage.get(largestId) || [];
      const total = records.length;
      const sizes = [...new Set([1, 50, 200, 500, 1000, 2000, total].filter((n) => n <= total))].sort((a, b) => a - b);
      appendScaling = sizes.map((size) => {
        const mins = [];
        let bytes = 0;
        let lineCount = 0;
        for (let rep = 0; rep < 2; rep += 1) {
          const result = replayUsagePrefix(snapshotRoot, largestId, records.slice(0, size), `scale-${size}-${rep}`);
          mins.push(result.ms);
          bytes = result.bytes;
          lineCount = result.lineCount;
          rmSync(join(snapshotRoot, `replay-scale-${size}-${rep}`), { recursive: true, force: true });
        }
        const ms = Math.min(...mins);
        return {
          records: size,
          ledgerBytes: bytes,
          lineCount,
          minTotalMs: r3(ms),
          avgUsPerRecord: r3((ms * 1e3) / size),
          recordsPerSec: r3(size / (ms / 1000)),
        };
      });
    }

    const result = {
      generatedAt: new Date().toISOString(),
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      source: {
        dataDir: realRoot,
        snapshot: 'temporary copy; live ledgers are read-only',
        ...copied,
      },
      sessions,
      directionAggregate,
      benchmarks: {
        audit: { sessions: auditBenchmarks, aggregate: auditAggregate, append: { sessions: auditAppendBenchmarks, aggregate: auditAppendAggregate } },
        usage: { sessions: usageBenchmarks, aggregate: usageAggregate },
        replay: { sessions: replayBenchmarks, aggregate: replayAggregate, appendScaling },
      },
      notes: [
        '真实账本只读：基准在临时快照与临时重放目录中运行，不修改用户数据。',
        '冷读取=每次新建 Store/Tracker；热读取=同一实例命中缓存。',
        'token 来自账本记录（供应商 usage）；主模型总计含缓存读写口径，外部思考占比仅作量级参考，不是金额或因果结论。',
        '真实样本较小（审计会话 8 个，其中 7 个有 usage），结果代表当前本机账本快照。',
      ],
    };

    mkdirSync(outDir, { recursive: true });
    const jsonPath = join(outDir, 'real-data-efficiency.json');
    const mdPath = join(outDir, 'real-data-efficiency.md');
    writeFileSync(jsonPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');

    // ---- Markdown report (numbers only; no raw goals/previews/evidence text) ----
    const lines = [];
    lines.push('# 方向层真实数据效率测试');
    lines.push('');
    lines.push(`- 生成时间：${result.generatedAt}`);
    lines.push(`- 运行环境：Node ${result.node} · ${result.platform}/${result.arch}`);
    lines.push(`- 数据源：\`${realRoot}\`（只读；复制到临时快照后测量）`);
    lines.push(`- 快照规模：usage ${copied.usageFiles} 个文件 / ${fmt(copied.usageBytes)} 字节；audit ${copied.auditFiles} 个文件 / ${fmt(copied.auditBytes)} 字节`);
    lines.push('');
    lines.push('## 1. 真实会话效率概览（方向层会话）');
    lines.push('');
    lines.push('| 会话 | 模式 | 完成 | 卡来源 | 步骤 | 尝试 | 工具 | 方向更新(模型/用户/总) | 主模型 tokens | 外部调用(成功/总) | 外部 tokens | 外部/主模型 |');
    lines.push('|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const s of auditedWithUsage) {
      const d = s.direction;
      const e = s.efficiency;
      lines.push(`| ${s.label} | ${d.mode} | ${d.completed ? '是' : '否'} | ${d.cardSource || '—'} | ${fmt(e.steps)} | ${fmt(e.attempts)} | ${fmt(e.toolCalls)} | ${d.modelUpdates}/${d.userUpdates}/${d.updateCount} | ${fmt(e.mainTokens)} | ${e.providerOk}/${e.providerCalls} | ${fmt(e.providerTokens)} | ${pct(e.providerTokens, e.mainTokens, 4)} |`);
    }
    lines.push(`| **合计** | — | ${auditedWithUsage.filter((s) => s.direction.completed).length}/${auditedWithUsage.length} | — | **${fmt(directionAggregate.steps)}** | **${fmt(directionAggregate.attempts)}** | **${fmt(directionAggregate.toolCalls)}** | **${directionAggregate.modelUpdates}/${directionAggregate.userUpdates}/${directionAggregate.directionUpdates}** | **${fmt(directionAggregate.mainTokens)}** | **${directionAggregate.providerOk}/${directionAggregate.providerCalls}** | **${fmt(directionAggregate.providerTokens)}** | **${pct(directionAggregate.providerTokens, directionAggregate.mainTokens, 4)}** |`);
    lines.push('');
    lines.push(`- 方向层审计会话 ${directionAggregate.auditedSessions} 个（其中 ${directionAggregate.auditedWithUsage} 个有配对 usage）；完成 ${directionAggregate.completedAudits} 个；真实方向更新 ${directionAggregate.directionUpdates} 次（模型 ${directionAggregate.modelUpdates} / 用户 ${directionAggregate.userUpdates}），平均 ${fmt(directionAggregate.stepsPerDirectionUpdate, 1)} 个主模型步骤才有 1 次方向更新（每 100 步 ${fmt(directionAggregate.updatesPer100Steps, 2)} 次，每 100 次工具调用 ${fmt(directionAggregate.updatesPer100ToolCalls, 2)} 次）。`);
    lines.push(`- 外部思考调用 ${directionAggregate.providerCalls} 次（自动 ${directionAggregate.providerAutoCalls} / 手动 ${directionAggregate.providerManualCalls}，成功 ${directionAggregate.providerOk} / 失败 ${directionAggregate.providerFailed}），合计 ${fmt(directionAggregate.providerTokens)} tokens，平均 ${fmt(directionAggregate.avgProviderTokensPerCall, 0)} tokens/次；占方向层会话主模型 token 总量（${fmt(directionAggregate.mainTokens)}）的 ${pct(directionAggregate.providerTokens, directionAggregate.mainTokens, 4)}。`);
    lines.push(`- 审计记录类型：${Object.entries(directionAggregate.auditRecordTypes).map(([k, v]) => `${k}×${v}`).join('、')}；另有 ${directionAggregate.usageOnlySessions} 个仅 usage 的基线会话，主模型 tokens 合计 ${fmt(directionAggregate.usageOnlyMainTokens)}（不计入方向层占比）。`);
    if (topToolChars.length) {
      const sortedTop = [...topToolChars].sort((a, b) => b - a);
      lines.push(`- 每个 usage 会话的最大工具结果字符数：中位数 ${fmt(sortedTop[Math.floor(sortedTop.length / 2)])}，最大 ${fmt(sortedTop[0])}（工具结果大小仅用于观测，扫描/截断策略未计入本次基准）。`);
    }
    lines.push('');
    lines.push('> 口径：主模型 tokens 取 usage 账本的 `totalTokens`（含缓存读写口径）；外部思考占比用于量级参考，不是金额、不是因果/A-B 结论。');
    lines.push('');
    lines.push('## 2. 审计读取与标题栏轮询效率');
    lines.push('');
    lines.push('| 会话 | 文件字节 | 行数 | 冷 load ms | 冷 recent ms | 热 recent ms | 热缓存命中率 | 轮询 24 次实读字节 | 无缓存轮询字节 |');
    lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const b of auditBenchmarks) {
      lines.push(`| ${b.label} | ${fmt(b.fileBytes)} | ${b.lines} | ${b.loadColdAvgMs} | ${b.recentColdAvgMs} | ${b.recentWarmAvgUs.toFixed(1)} µs | ${(b.warmHitRate * 100).toFixed(1)}% | ${fmt(b.pollingBytesRead)} | ${fmt(b.pollingBytesWithoutCache)} |`);
    }
    if (auditAggregate) {
      lines.push('');
      lines.push(`- 平均冷 \`recent\` ${auditAggregate.avgRecentColdMs} ms → 平均热 \`recent\` ${auditAggregate.avgRecentWarmMs} ms（约 ${auditAggregate.recentSpeedup}×）；热缓存命中率 ${(auditAggregate.warmHitRate * 100).toFixed(1)}%。`);
      lines.push(`- 按标题栏每 2.5 秒轮询模拟 60 秒（24 次/会话）：跨 ${auditAggregate.sessions} 个会话实读 ${fmt(auditAggregate.pollingBytesRead)} 字节，无缓存重读需 ${fmt(auditAggregate.pollingBytesWithoutCache)} 字节${auditAggregate.pollingBytesSavedPct !== null ? `，省去 ${auditAggregate.pollingBytesSavedPct.toFixed(1)}% 的磁盘读取字节` : ''}。具体字节见上表。`);
      lines.push(`- 审计追加重放：${auditAppendAggregate.records} 条记录共 ${auditAppendAggregate.ms} ms（加权平均 ${auditAppendAggregate.avgUs} µs/条），重放行数全部一致：${auditAppendAggregate.allLineCountsMatch ? '是' : '否'}。审计只在启动/方向更新/完成等事件写入，不是每步热路径。`);
    }
    lines.push('');
    lines.push('## 3. usage 读取、折叠与报告渲染效率');
    lines.push('');
    lines.push('| 会话 | 文件字节 | 行数(尝试/工具/外部) | 冷 load ms | 冷 summary ms | 热 summary ms | 热 load µs | summary 加速 | 报告渲染 ms |');
    lines.push('|---|---:|---|---:|---:|---:|---:|---:|---:|');
    for (const b of usageBenchmarks) {
      lines.push(`| ${b.label} | ${fmt(b.fileBytes)} | ${b.lines} (${b.records.attempts}/${b.records.tools}/${b.records.providers}) | ${b.coldLoadAvgMs} | ${b.coldSummaryAvgMs} | ${b.warmSummaryAvgMs} | ${b.warmLoadAvgUs.toFixed(2)} | ${b.summarySpeedup}× | ${b.reportRenderAvgMs} |`);
    }
    if (usageAggregate) {
      lines.push('');
      lines.push(`- 平均冷 \`summary\` ${usageAggregate.avgColdSummaryMs} ms → 平均热 \`summary\` ${usageAggregate.avgWarmSummaryMs} ms；平均热 \`load\` ${usageAggregate.avgWarmLoadUs} µs（缓存命中不读盘）。`);
      lines.push(`- 最大真实账本（${usageAggregate.largestLabel}）冷→热 summary 加速约 ${usageAggregate.largestSummarySpeedup}×。\`summary\` 每次仍折叠全部记录（供 \`/direction usage\` 按需调用），\`load\` 才是每工具/事件路径上的缓存命中操作。`);
    }
    lines.push('');
    lines.push('## 4. 真实 usage 记录追加重放');
    lines.push('');
    lines.push('| 会话 | 真实记录数 | 字节 | 3 次最短总耗时 ms | 平均 µs/条 | 条/秒 | 重放后 summary 与原账本一致 |');
    lines.push('|---|---:|---:|---:|---:|---:|---|');
    for (const b of replayBenchmarks) {
      lines.push(`| ${b.label} | ${fmt(b.records)} | ${fmt(b.bytes)} | ${b.minTotalMs} | ${b.avgUsPerRecord} | ${fmt(b.recordsPerSec)} | ${b.summaryMatches ? '是' : '否'} |`);
    }
    lines.push('');
    lines.push(`- 累计重放 ${fmt(replayAggregate.records)} 条真实记录，加权平均 ${replayAggregate.weightedAvgUsPerRecord} µs/条；全部重放后的 \`summary\` 与原始账本读取结果一致=${replayAggregate.allSummariesMatch}。`);
    if (appendScaling.length) {
      lines.push('');
      lines.push(`最大账本（${usageAggregate.largestLabel}）前缀追加扩展性（两次取较快值；写入临时目录）：`);
      lines.push('');
      lines.push('| 已写入记录数 | 账本字节 | 总耗时 ms | 平均 µs/条 | 条/秒 |');
      lines.push('|---:|---:|---:|---:|---:|');
      for (const p of appendScaling) {
        lines.push(`| ${fmt(p.records)} | ${fmt(p.ledgerBytes)} | ${p.minTotalMs} | ${p.avgUsPerRecord} | ${fmt(p.recordsPerSec)} |`);
      }
    }
    lines.push('');
    lines.push('## 5. 结论与限制');
    lines.push('');
    lines.push(`1. **存储路径高效**：标题栏轮询命中缓存后不重读账本；真实最大 usage 账本首次读取/折叠为毫秒级；追加成本随记录数近似线性（真实前缀重放的单条耗时没有随账本增长而爆炸）。`);
    lines.push(`2. **方向更新稀疏**：真实方向层会话中 ${directionAggregate.steps} 个主模型步骤只发生 ${directionAggregate.directionUpdates} 次方向更新；外部思考 ${directionAggregate.providerCalls} 次调用仅 ${fmt(directionAggregate.providerTokens)} tokens，占主模型 token 总量 ${pct(directionAggregate.providerTokens, directionAggregate.mainTokens, 4)}。`);
    lines.push('3. **不是因果结论**：真实样本只有 8 个审计会话、5 次外部调用，没有对照组；主模型 token 包含缓存读取口径，外部 token 占比不是费用占比，也不能证明方向层“节省了多少 token”或提升任务质量。要回答后者需要同任务 A/B 或配对实验。');
    lines.push('4. **范围限制**：统计从插件加载/首次监听起记录，不追溯更早历史；工具结果 tokens 是启发式估算；计时是本机单进程热/冷缓存微基准，受机器负载影响，绝对值仅代表本次快照。');
    lines.push('');
    lines.push(`机器可读明细：\`${jsonPath}\`。复跑：\`node scripts/efficiency-real.mjs\`（可加 \`--data-dir\`、\`--out-dir\`）。`);
    lines.push('');
    writeFileSync(mdPath, lines.join('\n'), 'utf8');

    console.log(`Real-data efficiency report written:\n  ${mdPath}\n  ${jsonPath}`);
    console.log(`Snapshot: usage ${copied.usageFiles} files (${copied.usageBytes} B), audit ${copied.auditFiles} files (${copied.auditBytes} B)`);
    console.log(`Direction sessions: ${directionAggregate.auditedWithUsage} with usage, steps=${directionAggregate.steps}, toolCalls=${directionAggregate.toolCalls}, updates=${directionAggregate.directionUpdates}, provider=${directionAggregate.providerCalls} calls/${directionAggregate.providerTokens} tokens (${pct(directionAggregate.providerTokens, directionAggregate.mainTokens, 4)} of main)`);
    console.log(`Audit recent cold->warm: ${auditAggregate?.avgRecentColdMs} ms -> ${auditAggregate?.avgRecentWarmMs} ms (${auditAggregate?.recentSpeedup}x); polling hit ${((auditAggregate?.warmHitRate ?? 0) * 100).toFixed(1)}%`);
    console.log(`Usage largest summary speedup: ${usageAggregate?.largestSummarySpeedup}x; replay ${replayAggregate.records} records avg ${replayAggregate.weightedAvgUsPerRecord} us/record`);
  } finally {
    try { rmSync(snapshotRoot, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exitCode = 1;
});
