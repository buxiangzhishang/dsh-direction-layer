import {
  appendAudit,
  loadConfig,
  loadState,
  pruneToolOutput,
  resolveProjectDir,
  runHook,
} from './_lib.mjs';

runHook((input) => {
  const out = { continue: true };
  const projectDir = resolveProjectDir(input);
  const state = loadState(projectDir);
  if (!state) return out;
  const config = loadConfig(projectDir);
  if (!config.prune.enabled) return out;

  const pruned = pruneToolOutput({
    toolName: input.tool_name ?? '',
    toolInput: input.tool_input ?? null,
    toolResponse: input.tool_response ?? null,
    config,
  });
  if (!pruned) return out;

  const hookEventName = input.hook_event_name ?? 'PostToolUse';
  if (config.audit.enabled) {
    appendAudit(projectDir, {
      event: 'post_tool_use',
      sessionId: input.session_id ?? null,
      hook: hookEventName,
      tool: pruned.toolName,
      origChars: pruned.origChars,
      keptChars: pruned.keptChars,
      savedChars: pruned.savedChars,
      key: pruned.key ?? null,
    }, config);
  }
  return {
    continue: true,
    hookSpecificOutput: { hookEventName, updatedToolOutput: pruned.text },
  };
});
