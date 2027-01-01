/**
 * V0.6 unified CompactionEngine backend for the direction-layer bundle.
 *
 * The row is mounted in both preset-standard and preset-direction (replacing the
 * stock compaction-basic backend). It extends DSH's BasicCompactionEngine so the
 * standard path inherits the replay-aware summarizer, durable lock transaction,
 * stability checks and manual/maintenance semantics. It then adds:
 *
 *  - reservation-aware pressure: the trigger accounts for the routed request's
 *    completion reservation, so a 1M window with a 256k output reserve compacts
 *    BEFORE the provider rejects the request instead of after;
 *  - unified automatic handlers (the base auto=false): model-switch pressure,
 *    step pressure for standard mode, and provider-overflow retry for both;
 *  - direction mode: pressure/manual/overflow are served by the Host direction
 *    layer's tombstone forget controller (no summary model call). If tombstone
 *    planning cannot free enough on overflow, it falls back to the summary path
 *    (prefixed checkpoint) rather than leaving the turn unrecoverable;
 *  - standard mode never uses tombstones; it only summarizes.
 *
 * DSH packages are resolved from the running installation, so the plugin keeps
 * working from its linked workspace path in the Desktop profile.
 */
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { directionHostForAgent } from './compaction-runtime.js';
import { openTurnOf, resolveDshInstallDir } from './context.js';
import { classifyStandardPressure, completeRoute, computeTargetLimit, isModelSwitch } from './compaction-policy.js';

// DSH_INSTALL_DIR is a shell-subprocess env; the Host that loads preset rows may
// not have it, so resolve the install dir from the Host layout as a fallback.
const installDir = resolveDshInstallDir();
if (!installDir) throw new Error('DirectionCompactionEngine cannot locate the DSH runtime install directory');
const dshBase = resolve(installDir, '..');
const importDsh = (pkg, file = 'lib/index.js') => import(pathToFileURL(join(dshBase, pkg, file)).href);
const [basicMod, compactionMod, llmMod] = await Promise.all([
  importDsh('dsh-compaction-basic'),
  importDsh('dsh-compaction'),
  importDsh('dsh-llm'),
]);
const BasicCompactionEngine = basicMod.BasicCompactionEngine ?? basicMod.default;
if (typeof BasicCompactionEngine !== 'function') throw new Error('DirectionCompactionEngine: BasicCompactionEngine export missing');
const { ManualCompactionError } = compactionMod;
const { CONTEXT_WINDOW_EXCEEDED_CODE, LlmError } = llmMod;

function selectedRoute(selection) {
  return completeRoute(selection);
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

/** Classify manual compaction failures so busy/cancel/persistence are not mislabeled as commit. */
function manualCompactionErrorKind(error) {
  if (error instanceof ManualCompactionError) return error.kind || 'commit';
  const code = String(error?.code || '').toLowerCase();
  const msg = errorText(error).toLowerCase();
  if (/busy|lock|conflict|in.progress/.test(code) || /busy|already.*compact|lock.*held/.test(msg)) return 'busy';
  if (/cancel|abort/.test(code) || /cancel|aborted/.test(msg)) return 'cancelled';
  if (/persist|flush|write.*fail|disk/.test(code) || /persist|flush|write fail/.test(msg)) return 'persistence';
  return 'commit';
}

export default class DirectionCompactionEngine extends BasicCompactionEngine {
  static inject = BasicCompactionEngine.inject;
  static Config = BasicCompactionEngine.Config;

  constructor(ctx, rawConfig = {}) {
    // The base engine's auto registration is bypassed; this class registers one
    // unified handler set so standard/direction routing is explicit and never
    // double-registered. 0.7 is the plugin's shipped pressure trigger; an
    // explicit config value (e.g. 0.9 in older experiments) still wins.
    const baseConfig = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
    super(ctx, { ...baseConfig, thresholdRatio: baseConfig.thresholdRatio ?? 0.7, auto: false });
    this.directionOverflowRetries = new WeakMap();
    this.directionOverflowAgents = new WeakMap();
    // Per-session guard so summary fallbacks call the BASE compactRegion
    // instead of dynamically dispatching back into the direction tombstone path.
    this._summaryFallbackSessions = new WeakSet();
    this._registerUnifiedAutomatic();
    this.ctx.logger?.info?.('direction-layer unified CompactionEngine ready (standard=summary, direction=tombstone)');
  }

  isDirectionAgent(agent) {
    try {
      const presets = typeof this.ctx.get === 'function' ? this.ctx.get('agentPresets') : undefined;
      if (presets && typeof presets.composedPreset === 'function') {
        const composed = presets.composedPreset(agent.ctx);
        if (composed) return composed === 'direction';
      }
      if (presets && typeof presets.presetForSession === 'function') {
        const recorded = presets.presetForSession(agent.session);
        if (recorded) return recorded === 'direction';
      }
    } catch { /* fall through */ }
    return (agent.session?.header?.agentPreset ?? null) === 'direction';
  }

  async _targetLimit(agent, route, signal, reservedOverride) {
    const info = await this.ctx.llm.resolveModelInfo(route.provider, route.model, signal);
    const contextWindow = info?.context?.contextWindow;
    if (!Number.isFinite(contextWindow) || contextWindow <= 0) {
      return computeTargetLimit({ contextWindow: null, headroom: this.config.headroomTokens, thresholdRatio: this.config.thresholdRatio });
    }
    const header = agent.session.requestHeader?.();
    const reserved = Number.isFinite(reservedOverride)
      ? reservedOverride
      : (header?.config?.maxTokens ?? info.defaultMaxTokens ?? 0);
    return computeTargetLimit({
      contextWindow,
      reserved,
      headroom: this.config.headroomTokens,
      thresholdRatio: this.config.thresholdRatio,
    });
  }

  async _isStillOver(agent, route, signal, reservedOverride) {
    const limit = await this._targetLimit(agent, route, signal, reservedOverride);
    if (!limit.known) return false;
    let measurement;
    try { measurement = this.ctx.tokenMeter.measure(agent.session); } catch { return false; }
    return measurement.totalTokens + limit.reserved > limit.contextWindow;
  }

  /**
   * Reservation-aware automatic policy. Standard mode always summarizes via the
   * inherited engine; direction mode delegates to the Host direction-aware
   * tombstone controller and only falls back to summary on unrecoverable overflow.
   */
  async compactIfNeeded(agent, trigger, signal) {
    if (!agent?.session) return null;
    const direction = this.isDirectionAgent(agent);
    if (!direction) {
      if (trigger === 'pressure') return this._summarizeOnPressure(agent, signal);
      return super.compactIfNeeded(agent, trigger, signal);
    }

    if (trigger === 'context-overflow') return this._directionOverflowCompact(agent, signal);
    if (trigger === 'pressure') {
      const host = directionHostForAgent(agent);
      if (!host) return null;
      const outcome = await host.govern(agent, {
        trigger: 'pressure', actor: 'system',
        reason: '方向感知自动遗忘（CompactionEngine pressure）',
      });
      if (outcome?.result) return outcome.result;
      const forgetDisabled = outcome?.skipped === true && outcome.reason === 'forget_disabled';
      if (!forgetDisabled) return null;
      // H1 direction-noforget arm: forgetting is disabled, but the arm must
      // still receive the same proactive summary trigger as standard so the
      // "direction-noforget vs standard" contrast isolates direction control
      // rather than summary timing. This path never writes tombstones.
      return this._summarizeOnPressure(agent, signal);
    }
    return null;
  }

  /**
   * Inherited summary compaction for overflow fallback. Base compactIfNeeded
   * dynamically dispatches compactRegion; the per-session WeakSet makes our
   * override delegate to super.compactRegion for the duration of this call so
   * a failed/blocked forget can NEVER turn into a naked explicit-range
   * tombstone that bypasses direction protections.
   */
  async _summarizeOverflow(agent, signal) {
    if (!agent?.session) return null;
    this._summaryFallbackSessions?.add(agent.session);
    try {
      return await super.compactIfNeeded(agent, 'context-overflow', signal);
    } finally {
      this._summaryFallbackSessions?.delete(agent.session);
    }
  }

  /**
   * Standard-equivalent proactive summary path: reservation-aware pressure
   * band, then the inherited summary transaction. Used by standard mode and by
   * direction mode when automatic forgetting is disabled (direction-noforget).
   */
  async _summarizeOnPressure(agent, signal) {
    const header = agent.session.requestHeader?.();
    const route = completeRoute(header?.config);
    if (!header || !route) return null;
    let limit;
    try { limit = await this._targetLimit(agent, route, signal); } catch { return super.compactIfNeeded(agent, 'pressure', signal); }
    if (!limit.known) return super.compactIfNeeded(agent, 'pressure', signal);
    let measured;
    try { measured = this.ctx.tokenMeter.measure(agent.session); } catch { return super.compactIfNeeded(agent, 'pressure', signal); }
    const band = classifyStandardPressure(measured.totalTokens, limit);
    if (band === 'below') return null;
    if (band === 'base') return super.compactIfNeeded(agent, 'pressure', signal);
    // Reservation-aware early trigger: compact the answered history now,
    // before the provider rejects input+completion as over-window.
    return this._summarizeOverflow(agent, signal);
  }

  async _directionOverflowCompact(agent, signal) {
    const host = directionHostForAgent(agent);
    let forgotten = null;
    if (host) {
      const generation = agent.session.surface?.replaceGeneration ?? 0;
      try {
        const outcome = await host.govern(agent, {
          trigger: 'context-overflow', actor: 'system', maximize: true, thresholdChars: 0,
          reason: '方向层 overflow 恢复：在保护当前阶段/证据的前提下最大化遗忘已完成阶段',
        });
        if (outcome?.result) forgotten = outcome.result;
        if (forgotten && (agent.session.surface?.replaceGeneration ?? 0) > generation) {
          const header = agent.session.requestHeader?.();
          const route = completeRoute(header?.config);
          if (route) {
            const stillOver = await this._isStillOver(agent, route, signal);
            if (!stillOver) return forgotten;
          } else {
            return forgotten;
          }
        }
      } catch (error) {
        this.ctx.logger?.warn?.(`direction overflow forget failed: ${errorText(error)}; trying summary fallback`);
      }
    }
    // Deterministic recovery is insufficient (or blocked by protected current
    // phase/evidence): fall back to one summary compaction. The tombstone result
    // (if any) remains recorded; the summary checkpoint replaces the remaining
    // answered history. This is the explicit failure fallback, not normal policy.
    try {
      const fallback = await this._summarizeOverflow(agent, signal);
      if (fallback) host?.injectBrief?.(agent);
      return fallback ?? forgotten;
    } catch (error) {
      if (forgotten) return forgotten;
      throw error;
    }
  }

  /**
   * Compact for a provider/model switch before the step's input is committed.
   * Returns a result when compaction ran, or null when history already fits.
   */
  async _compactForSwitch(agent, selection, signal) {
    const previousHeader = agent.session.requestHeader?.();
    const route = selectedRoute(selection);
    if (!previousHeader || !route) return null;
    const reserved = selection.maxTokens ?? undefined;
    const limit = await this._targetLimit(agent, route, signal, reserved);
    if (!limit.known) return null;
    let measured;
    try { measured = this.ctx.tokenMeter.measure(agent.session); } catch { return null; }
    if (measured.totalTokens + limit.reserved + limit.headroom <= limit.contextWindow) return null;

    const direction = this.isDirectionAgent(agent);
    let last = null;
    if (direction) {
      const host = directionHostForAgent(agent);
      if (host) {
        const generation = agent.session.surface?.replaceGeneration ?? 0;
        try {
          const outcome = await host.govern(agent, {
            trigger: 'model-switch', actor: 'system', maximize: true, thresholdChars: 0,
            reason: '模型切换前按目标模型窗口压缩（方向层 tombstone）',
          });
          last = outcome?.result ?? null;
          if (last && (agent.session.surface?.replaceGeneration ?? 0) > generation
            && !(await this._isStillOver(agent, route, signal, reserved))) return last;
        } catch (error) {
          this.ctx.logger?.warn?.(`direction model-switch forget failed: ${errorText(error)}; trying summary fallback`);
        }
      }
    }
    // Summary fallback for direction overflow of protected history, and the
    // normal path for standard mode.
    const fallback = await this._summarizeOverflow(agent, signal);
    if (fallback) {
      if (direction) directionHostForAgent(agent)?.injectBrief?.(agent);
      if (!(await this._isStillOver(agent, route, signal, reserved))) return fallback;
    }
    if (last && !(await this._isStillOver(agent, route, signal, reserved))) return last;
    throw new Error(`no safe compaction range can reduce context below ${route.provider}/${route.model} window`);
  }

  /** Register one unified automatic-compaction pipeline (auto=false on the base). */
  _registerUnifiedAutomatic() {
    const ctx = this.ctx;
    ctx.on('agent/pre-step', async ({ agent, signal, modelSelection }, next) => {
      if (!agent || signal?.aborted) return next();
      const previous = agent.session?.requestHeader?.();
      if (isModelSwitch(previous, modelSelection)) {
        try {
          const result = await this._compactForSwitch(agent, modelSelection, signal);
          if (result) ctx.logger?.info?.(`compaction (model switch): shadowed ${result.shadowedSeqs.length} nodes (~${result.shadowedTokenCount} tokens)`);
        } catch (error) {
          signal?.throwIfAborted?.();
          const message = errorText(error);
          throw new LlmError(
            `Cannot switch to ${modelSelection.provider}/${modelSelection.model}: context compaction failed: ${message}. The previous request model is preserved; retry or select a model with a larger context window.`,
            'MODEL_SWITCH_COMPACTION_FAILED',
            { cause: error },
          );
        }
        return next();
      }
      // Direction-mode pressure is normally triggered by the Host direction
      // layer's pre-step governance (it owns the long-term state and audit).
      // Exception: the H1 direction-noforget arm disables forgetting while
      // keeping direction control; in that case run the same proactive summary
      // policy as standard so the contrast is not confounded by summary timing.
      if (this.isDirectionAgent(agent)) {
        const host = directionHostForAgent(agent);
        let autoForget = true;
        try { autoForget = !host || host.autoForgetEnabled?.() !== false; } catch { autoForget = true; }
        if (autoForget) return next();
      }
      try {
        const result = await this.compactIfNeeded(agent, 'pressure', signal);
        if (result) ctx.logger?.info?.(`compaction (step pressure): shadowed ${result.shadowedSeqs.length} nodes (~${result.shadowedTokenCount} tokens)`);
      } catch (error) {
        ctx.logger?.warn?.(`step compaction failed: ${errorText(error)}; continuing the turn`);
      }
      return next();
    });

    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') this.directionOverflowRetries.delete(agent);
    });
    ctx.on('session/event', (session, event) => {
      if (event?.type !== 'assistant/message') return;
      const agent = this.directionOverflowAgents.get(session);
      if (agent !== undefined) this.directionOverflowRetries.delete(agent);
    });

    ctx.on('agent/request-finish', async ({ agent, reason, signal }, next) => {
      try {
        if (!agent?.session) return next();
        const cut = reason?.kind === 'max-tokens' && reason.maxTokens !== undefined;
        const overflowed = (reason?.kind === 'error' || reason?.kind === 'aborted')
          && reason?.failure?.code === CONTEXT_WINDOW_EXCEEDED_CODE;
        if ((!cut && !overflowed) || signal?.aborted) return next();
        this.directionOverflowAgents.set(agent.session, agent);
        const header = agent.session.requestHeader?.();
        const route = completeRoute(header?.config);
        if (!route) return next();
        const retries = this.directionOverflowRetries.get(agent) ?? 0;
        const maxRetries = Number.isFinite(this.config.maxOverflowRetries) ? this.config.maxOverflowRetries : 1;
        if (retries >= maxRetries) return next();

        const recover = async () => {
          const generation = agent.session.surface?.replaceGeneration ?? 0;
          let result;
          try {
            result = await this.compactIfNeeded(agent, 'context-overflow', signal);
          } catch (error) {
            if (signal?.aborted) return false;
            if ((agent.session.surface?.replaceGeneration ?? 0) > generation) {
              ctx.logger?.warn?.(`context-overflow compaction failed after durable surface progress: ${errorText(error)}; retrying from replacement surface`);
              return true;
            }
            ctx.logger?.warn?.(`context-overflow compaction failed: ${errorText(error)}; preserving the original request error`);
            return false;
          }
          if (signal?.aborted || (agent.session.surface?.replaceGeneration ?? 0) <= generation) return false;
          if (result) ctx.logger?.info?.(`compaction (context overflow recovery): shadowed ${result.shadowedSeqs.length} nodes (~${result.shadowedTokenCount} tokens)`);
          return true;
        };

        if (cut) {
          this.directionOverflowRetries.set(agent, retries + 1);
          return { kind: 'retry', beforeResend: async () => { await recover(); } };
        }
        if (!await recover()) return next();
        this.directionOverflowRetries.set(agent, retries + 1);
        return { kind: 'retry' };
      } catch {
        return next();
      }
    });
  }

  async compactRegion(start, end, agent, signal) {
    if (agent && this.isDirectionAgent(agent)) {
      const host = directionHostForAgent(agent);
      if (host && !this._summaryFallbackSessions?.has(agent?.session)) {
        const open = openTurnOf(agent.session) !== null;
        const outcome = await host.forgetRange(agent, {
          start, end,
          mode: open ? 'auto' : 'idle',
          actor: 'system',
          trigger: 'compact-region',
          reason: 'CompactionEngine.compactRegion（方向层 tombstone）',
        });
        if (outcome?.result) return outcome.result;
        if (outcome?.skipped && ['layer_inactive', 'layer_paused', 'layer_completed', 'forget_disabled', 'direction_protection_denied'].includes(outcome.reason)) {
          // Never substitute a naked tombstone when direction protection or
          // the forget switch declines: run the guarded base summary instead.
          return this._summarizeOverflow(agent, signal);
        }
        throw new Error(outcome?.evaluation?.reason || outcome?.reason || 'direction forget range refused');
      }
    }
    return super.compactRegion(start, end, agent, signal);
  }

  async compactNow(agent, signal, sourceCommandId) {
    if (agent && this.isDirectionAgent(agent)) {
      const host = directionHostForAgent(agent);
      if (host) {
        try {
          return await agent.runMaintenance(async (agentSignal) => {
            const operationSignal = AbortSignal.any([agentSignal, signal]);
            try {
              operationSignal.throwIfAborted();
              const result = await host.forgetNow(agent, { sourceCommandId });
              if (!result) {
                // The direction layer produced no tombstone (e.g. /direction off
                // while the preset still routes to this engine). Fall back to the
                // guarded base summary rather than silently returning null.
                return await this._summarizeOverflow(agent, operationSignal);
              }
              await this.ctx.sessions.flush(agent.session);
              return result;
            } catch (error) {
              if (agentSignal.aborted && operationSignal.reason === agentSignal.reason) {
                throw new ManualCompactionError('cancelled', 'manual compaction was cancelled', { cause: error });
              }
              operationSignal.throwIfAborted();
              throw error;
            }
          });
        } catch (error) {
          if (error instanceof ManualCompactionError) throw error;
          const kind = manualCompactionErrorKind(error);
          throw new ManualCompactionError(kind, `manual direction compaction failed (${kind}): ${errorText(error)}`, { cause: error });
        }
      }
    }
    return super.compactNow(agent, signal, sourceCommandId);
  }
}
