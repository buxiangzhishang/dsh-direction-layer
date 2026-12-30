/**
 * Experiment-only plugin that reproduces dsh-ai-voice v1.0.0's core mechanism
 * headlessly: intercept the first `llm/stream` waterfall for the target agent
 * and answer it with a synthetic, already-finished text stream. The agent loop
 * records an ordinary assistant/message, exactly like the real plugin.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

export const name = 'self-prefill-stage';
export const inject = ['agents'];

async function* stagedStream(text) {
  yield { type: 'block-start', index: 0, blockType: 'text' };
  yield { type: 'text-delta', index: 0, text };
  yield { type: 'block-end', index: 0, block: { type: 'text', text } };
  yield { type: 'finish', reason: { kind: 'stop' } };
}

export function apply(ctx, config = {}) {
  const stagedFile = typeof config.stagedFile === 'string' ? config.stagedFile : '';
  const markerFile = typeof config.markerFile === 'string' ? config.markerFile : '';
  const expectSession = typeof config.expectSession === 'string' ? config.expectSession : '';
  if (!stagedFile) return;
  let consumed = false;

  ctx.on('llm/stream', (options, next) => {
    if (consumed) return next();
    let agent;
    try { agent = ctx.agents?.currentInitiator?.(); } catch { agent = undefined; }
    if (!agent || (expectSession && agent.id !== expectSession)) return next();
    let text = '';
    try { text = readFileSync(stagedFile, 'utf8').trim(); } catch { return next(); }
    if (!text) return next();
    consumed = true;
    if (markerFile) {
      try {
        writeFileSync(markerFile, `${JSON.stringify({
          at: new Date().toISOString(),
          agentId: agent.id,
          textLength: text.length,
          textSha256: createHash('sha256').update(text).digest('hex'),
          mechanism: 'llm/stream synthetic stagedStream (same shape as dsh-ai-voice v1.0.0)',
        })}\n`, 'utf8');
      } catch { /* marker is diagnostic only */ }
    }
    return stagedStream(text);
  });
}
