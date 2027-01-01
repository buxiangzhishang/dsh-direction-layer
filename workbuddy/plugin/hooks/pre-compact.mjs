import {
  appendAudit,
  latestContextUsage,
  loadConfig,
  loadState,
  readSessionRecord,
  renderCompactionGuidance,
  resolveProjectDir,
  runHook,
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
  const hookEventName = input.hook_event_name ?? 'PreCompact';
  const rec = readSessionRecord(projectDir, sessionId);
  writeSessionRecord(projectDir, sessionId, {
    ...rec,
    compactedAt: new Date().toISOString(),
    compactedTrigger: input.trigger ?? null,
  });

  const guidance = renderCompactionGuidance(state, config);
  if (config.audit.enabled) {
    appendAudit(projectDir, {
      event: 'pre_compact',
      sessionId,
      hook: hookEventName,
      trigger: input.trigger ?? null,
      guidanceChars: guidance.length,
      pinnedCount: state.pinned.length,
      usage: latestContextUsage(input.transcript_path, config),
    }, config);
  }
  return {
    continue: true,
    hookSpecificOutput: { hookEventName, additionalContext: guidance },
  };
});
