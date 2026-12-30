/** Deterministic constraint checks for the literary pilot outputs. */
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const spec = JSON.parse(readFileSync(join(scriptDir, 'tasks-literary.json'), 'utf8'));
const rawDir = join(scriptDir, 'results', 'raw');

function clean(text) {
  let s = String(text ?? '').trim();
  s = s.replace(/^```[a-z]*\s*/iu, '').replace(/\s*```$/u, '').trim();
  s = s.replace(/^[“"「『]+/u, '').replace(/[”"」』]+$/u, '').trim();
  return s;
}
function countChars(s) { return [...s.replace(/\s+/gu, '')].length; }
function check(task, rawReply) {
  const text = clean(rawReply);
  const c = task.constraints || {};
  const details = {};
  if (c.mustStart !== undefined) details.mustStart = text.startsWith(c.mustStart);
  if (c.mustContain !== undefined) details.mustContain = text.includes(c.mustContain);
  if (Array.isArray(c.forbidden)) details.forbiddenOk = c.forbidden.every((w) => !text.includes(w));
  const chars = countChars(text);
  if (c.minChars !== undefined) details.minChars = chars >= c.minChars;
  if (c.maxChars !== undefined) details.maxChars = chars <= c.maxChars;
  const ok = Object.values(details).every(Boolean);
  return { text, chars, details, ok };
}

const arms = ['neutral', 'positive', 'scaffold'];
const rows = [];
for (const dir of readdirSync(rawDir).filter((d) => /^literary-(neutral|positive|scaffold)-r\d+$/u.test(d)).sort()) {
  const s = JSON.parse(readFileSync(join(rawDir, dir, 'summary.json'), 'utf8'));
  for (const t of s.turns || []) {
    const task = spec.tasks.find((x) => x.id === t.task);
    const c = check(task, t.reply);
    rows.push({ runId: s.runId, arm: s.arm, rep: s.rep, task: t.task, chars: c.chars, ok: c.ok, details: c.details, reply: c.text });
  }
}
const byArm = {};
for (const a of arms) {
  const r = rows.filter((x) => x.arm === a);
  byArm[a] = {
    n: r.length,
    constraintPass: r.filter((x) => x.ok).length,
    constraintPassRate: r.length ? r.filter((x) => x.ok).length / r.length : null,
    meanChars: r.length ? r.reduce((s, x) => s + x.chars, 0) / r.length : null,
    byTask: Object.fromEntries(spec.tasks.map((t) => {
      const rr = r.filter((x) => x.task === t.id);
      return [t.id, { n: rr.length, pass: rr.filter((x) => x.ok).length, meanChars: rr.length ? rr.reduce((s, x) => s + x.chars, 0) / rr.length : null }];
    })),
  };
}
const out = { generatedAt: new Date().toISOString(), byArm, rows };
writeFileSync(join(scriptDir, 'results', 'literary-constraints.json'), `${JSON.stringify(out, null, 2)}\n`, 'utf8');
console.log('| arm | n | constraint pass | mean chars |');
console.log('|---|---:|---:|---:|');
for (const a of arms) { const s = byArm[a]; console.log(`| ${a} | ${s.n} | ${s.constraintPass}/${s.n} | ${s.meanChars?.toFixed(1)} |`); }
console.log('\n--- outputs (preview) ---');
for (const r of rows) console.log(`${r.arm}/r${r.rep} ${r.task} chars=${r.chars} ok=${r.ok} ${JSON.stringify(r.details)} :: ${r.reply.replace(/\s+/gu, ' ').slice(0, 130)}`);
