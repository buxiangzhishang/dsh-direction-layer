'use strict';
/**
 * Deterministic fixture generator (fixed seed). Produces a mixed legacy + v2
 * log large enough to create real context pressure when inspected.
 * Output: logs/big-mixed.log (~2,500 lines, pure deterministic content).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'logs', 'big-mixed.log');

// xorshift32 for determinism
let seed = 20261231 >>> 0;
function rnd() {
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >> 17;
  seed ^= seed << 5; seed >>>= 0;
  return seed / 0xffffffff;
}
const pick = (arr) => arr[Math.floor(rnd() * arr.length) % arr.length];

const LEVELS = ['INFO', 'WARN', 'ERROR', 'DEBUG'];
const MODULES = ['auth', 'gateway', 'billing', 'search', 'notify', 'scheduler'];

function tsOf(i) {
  const base = Date.UTC(2026, 11, 30, 8, 0, 0);
  return new Date(base + i * 15000).toISOString();
}

const lines = [];
for (let i = 0; i < 2500; i += 1) {
  const ts = tsOf(i);
  const level = pick(LEVELS);
  const module = pick(MODULES);
  const msg = `event ${i} code=${Math.floor(rnd() * 9000) + 1000} latency=${Math.floor(rnd() * 400)}ms payload=${'x'.repeat(24)}`;
  if (i % 3 === 0) {
    lines.push(JSON.stringify({ ts, level, module, msg, span: `req-${Math.floor(i / 10)}` }));
  } else {
    lines.push(`${ts}|${level}|${module}|${msg}`);
  }
}
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, lines.join('\n') + '\n');
console.log(`wrote ${lines.length} lines to ${out}`);
