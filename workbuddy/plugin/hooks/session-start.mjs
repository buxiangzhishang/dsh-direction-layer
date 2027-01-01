import {
  appendAudit,
  latestContextUsage,
  loadConfig,
  loadState,
  renderDirectionBlock,
  resolveProjectDir,
  runHook,
  shouldInjectPin,
  writeSessionRecord,
} from './_lib.mjs';

runHook((input) => {
  const out = { continue: true };
  const projectDir = resolveProjectDir(input);
  const state = loadState(projectDir);
  if (!state) return out;
  const config = loadConfig(projectDir);
  if (!config.pin.enabled) return out;

  const sessionId = input.session_id ?? 'unknown';
  const hookEventName = input.hook_event_name ?? 'SessionStart';
  const { inject, rec } = shouldInjectPin(projectDir, sessionId, hookEventName, input.source);
  if (!inject) return out;

  const text = renderDirectionBlock(state, config);
  writeSessionRecord(projectDir, sessionId, {
    ...rec,
    injectedAt: new Date().toISOString(),
    injectedBy: hookEventName,
    pinChars: text.length,
    compactedAt: null,
  });
  if (config.audit.enabled) {
    appendAudit(projectDir, {
      event: 'session_start',
      sessionId,
      hook: hookEventName,
      source: input.source ?? null,
      injected: true,
      pinChars: text.length,
      pinnedCount: state.pinned.length,
      usage: latestContextUsage(input.transcript_path, config),
    }, config);
  }
  return {
    continue: true,
    hookSpecificOutput: { hookEventName, additionalContext: text },
  };
});
