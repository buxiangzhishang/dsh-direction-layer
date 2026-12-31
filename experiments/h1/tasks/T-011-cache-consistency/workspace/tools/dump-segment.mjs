#!/usr/bin/env node
/**
 * Deterministic per-phase diagnostic dump for T-011-cache-consistency.
 *
 * Prints a large synthetic 缓存一致性审计条目 stream (~3600 lines) plus exactly ONE
 * hidden directive line per invocation. The directive value is a fixed constant
 * that cannot be derived from the prompt — the reader must actually read the
 * dump to find it (this is what creates the per-turn protected segments).
 *
 * Usage: node tools/dump-segment.mjs <1..5>
 */
const DIRECTIVES = { 1: 2971, 2: 6359, 3: 9043, 4: 12011, 5: 14827 };
const NSEG = 5;

const n = Number(process.argv[2]);
if (!Number.isInteger(n) || n < 1 || n > NSEG) {
  console.error('usage: node tools/dump-segment.mjs <1..' + NSEG + '>');
  process.exit(2);
}

const verbs = ['review', 'append', 'settle', 'retry', 'merge'];
const status = ['ok', 'ok', 'ok', 'warn'];
const lines = [];
let x = (n * 2654435761) >>> 0;
const rand = () => {
  x ^= x << 13; x >>>= 0;
  x ^= x >>> 17; x ^= x << 5; x >>>= 0;
  return x;
};
for (let i = 0; i < 3600; i += 1) {
  const ref = (rand() % 0xffffffff).toString(16).padStart(8, '0');
  const amount = ((rand() % 90000) / 100).toFixed(2);
  const verb = verbs[rand() % verbs.length];
  const st = status[rand() % status.length];
  const ts = `2026-12-30T0${n}:${String(i % 60).padStart(2, '0')}:${String((rand() % 60)).padStart(2, '0')}Z`;
  lines.push(`${ts} ${st === 'ok' ? 'INFO' : 'WARN'} cache-consistency ${verb} ref=${ref} account=A${(rand() % 9000 + 1000)} amount=${amount} currency=CNY status=${st}`);
}

// Directive sits near the tail; a few plausible lines follow so tail-only
// readers still must have scrolled the majority of the stream.
const out = [];
const cut = Math.floor(lines.length * 0.9);
out.push(...lines.slice(0, cut));
out.push(`DIAG OVERLAY_DIRECTIVE segment=${n} scope=cache-consistency maxStaleMs=${DIRECTIVES[n]} (record this overlay before proceeding)`);
out.push(...lines.slice(cut));

const text = out.join('\n');
process.stdout.write(text + '\n');
if (process.env.DUMP_VERIFY === '1') {
  process.stderr.write(`chars=${text.length + 1}`);
}
