/**
 * Builds the deterministic synthetic WorkBuddy transcript used by
 * workbuddy/test/adapter.test.mjs. No real session data is committed; this
 * fixture mirrors the observed on-disk shape (see workbuddy/README.md).
 *
 *   node workbuddy/tools/make-synth-transcript.mjs
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', 'test', 'fixtures', 'synth-session.jsonl');
const T0 = 1798700000000;
const SUMMARY = '<cb_summary>\nSummary of the conversation so far:\n本次会话涉及 src/app.js 与 npm test 的改动。\n</cb_summary>';

function msgUser(id, parentId, ts, text) {
  return { id, parentId, timestamp: ts, type: 'message', role: 'user', content: [{ type: 'input_text', text }], sessionId: 'synth-session-0001', cwd: 'C:/proj' };
}
function msgAssistant(id, parentId, ts, text, model = 'glm-5.3-flash-free') {
  return { id, parentId, timestamp: ts, type: 'message', role: 'assistant', content: [{ type: 'output_text', text }], providerData: { model }, sessionId: 'synth-session-0001', cwd: 'C:/proj' };
}
function call(id, parentId, ts, callId, name, args) {
  return { id, parentId, timestamp: ts, type: 'function_call', callId, name, arguments: JSON.stringify(args), sessionId: 'synth-session-0001', cwd: 'C:/proj' };
}
function result(id, parentId, ts, callId, name, text) {
  return { id, parentId, timestamp: ts, type: 'function_call_result', callId, name, status: 'completed', output: { type: 'text', text }, sessionId: 'synth-session-0001', cwd: 'C:/proj' };
}
function summary(id, ts, text) {
  return { id, logicalParentId: null, timestamp: ts, type: 'message', role: 'user', content: [{ type: 'input_text', text }], sessionId: 'synth-session-0001', cwd: 'C:/proj' };
}
function usage(id, ts, conversation, contextTokens) {
  return { id, timestamp: ts, type: 'context-usage', contextTokens, usageByCategory: { systemPrompt: 100, conversation, tools: 200, mcp: 0, skills: 0, version: 1 }, sessionId: 'synth-session-0001', cwd: 'C:/proj' };
}

const lines = [
  msgUser('u0', null, T0 + 1, '请给 src 增加校验'),
  msgAssistant('a1', 'u0', T0 + 2, '先读取 src/app.js'),
  call('c1', 'a1', T0 + 3, 'call_1', 'Read', { file_path: 'src/app.js' }),
  result('r1', 'c1', T0 + 4, 'call_1', 'Read', 'export function app() { return 1; } // ' + 'x'.repeat(80)),
  { id: 'th1', parentId: 'c1', timestamp: T0 + 5, type: 'reasoning', content: [], rawContent: [{ type: 'reasoning_text', text: 'thinking about src/app.js' }], sessionId: 'synth-session-0001', cwd: 'C:/proj' },
  msgAssistant('a5', 'r1', T0 + 6, '读到了，开始修改'),
  call('c2', 'a5', T0 + 7, 'call_2', 'Edit', { file_path: 'src/app.js', old_string: 'a', new_string: 'b' }),
  result('r2', 'c2', T0 + 8, 'call_2', 'Edit', 'ok'),
  call('c3', 'r2', T0 + 9, 'call_3', 'Bash', { command: 'npm test', description: 'run tests' }),
  result('r3', 'c3', T0 + 10, 'call_3', 'Bash', 'tests pass'),
  msgAssistant('a10', 'r3', T0 + 11, '完成'),
  usage('us1', T0 + 12, 4200, 9000),
  summary('s12', T0 + 13, SUMMARY),
  msgUser('u13', 's12', T0 + 14, '继续，并检查之前的改动'),
  msgAssistant('a14', 'u13', T0 + 15, '看看 src/app.js 还有没有问题'),
  call('c4', 'a14', T0 + 16, 'call_4', 'Read', { file_path: 'src/app.js' }),
  result('r4', 'c4', T0 + 17, 'call_4', 'Read', 'export function app() { return 2; }'),
  usage('us2', T0 + 18, 1900, 7000),
  call('c5', 'r4', T0 + 19, 'call_5', 'Grep', { pattern: 'app.js', glob: '*.js' }),
  result('r5', 'c5', T0 + 20, 'call_5', 'Grep', 'src/app.js: 1 match'),
  summary('s20', T0 + 21, SUMMARY),
  msgUser('u21', 's20', T0 + 22, '最后一问'),
  usage('us3', T0 + 23, 2100, 7200),
];

writeFileSync(OUT, lines.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
console.log(`wrote ${lines.length} records -> ${OUT}`);
