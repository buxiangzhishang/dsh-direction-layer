/**
 * Local OpenAI-compatible mock used ONLY to validate the B2 external-planner
 * plumbing. It is not a real planner and its results must not be mixed with
 * the real pilot arm.
 */
import { createServer } from 'node:http';

const port = Number(process.argv[2] || 18923);
const proposal = {
  leading_item: '按 README 规范实现核心逻辑，并用边界测试验证',
  next_verification_action: '运行 node --test，重点检查规范列出的边界情况',
  candidates: [],
  evidence_refs: [],
  open_questions: [],
  additional_constraints: [],
  risk_tier: 'normal',
  reason: 'local mock external planner for plumbing validation',
};
const server = createServer((req, res) => {
  if (req.method !== 'POST' || !/\/chat\/completions$/.test(req.url || '')) {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
    return;
  }
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    try { JSON.parse(body); } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'bad json' }));
      return;
    }
    const payload = {
      id: 'mock-chatcmpl-1',
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: 'mock-planner',
      choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(proposal) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 520, completion_tokens: 180, total_tokens: 700 },
    };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
});
server.listen(port, '127.0.0.1', () => console.log(`MOCK_READY ${port}`));
