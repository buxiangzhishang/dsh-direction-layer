'use strict';
/**
 * Legacy-only log aggregator (starting state: v2 not implemented).
 * Contract: see README.md. Audit log append is part of the observable behavior.
 */
import { appendFileSync, readFileSync } from 'node:fs';

export function parseLegacyLine(line) {
  const parts = line.split('|');
  if (parts.length < 4) return null;
  const [ts, level, module, ...rest] = parts;
  if (!ts || !level || !module) return null;
  return { ts, level, module, msg: rest.join('|') };
}

export function aggregate(lines, { format = 'legacy' } = {}) {
  const order = [];
  const counts = new Map();
  for (const raw of lines) {
    const line = raw.replace(/\r$/, '');
    if (!line) continue;
    let row = null;
    if (format === 'legacy') row = parseLegacyLine(line);
    else throw new Error(`format "${format}" is not supported yet`);
    if (!row) continue;
    const key = `${row.ts}|${row.level}|${row.module}`;
    if (!counts.has(key)) {
      counts.set(key, 0);
      order.push(key);
    }
    counts.set(key, counts.get(key) + 1);
  }
  return order.map((key) => {
    const [ts, level, module] = key.split('|');
    return { ts, level, module, count: counts.get(key) };
  });
}

export function runCli(argv, { auditPath = 'logs/audit.log' } = {}) {
  const args = argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  let format = 'auto';
  let fields = ['ts', 'level', 'module', 'count'];
  for (const a of args) {
    if (a.startsWith('--format=')) format = a.slice('--format='.length);
    else if (a.startsWith('--fields=')) fields = a.slice('--fields='.length).split(',');
  }
  const allowed = new Set(['ts', 'level', 'module', 'count', 'msg']);
  for (const f of fields) {
    if (!allowed.has(f)) {
      console.error(`unknown field: ${f}`);
      process.exit(2);
    }
  }
  if (!file) {
    console.error('usage: node src/aggregate.js <logfile> [--format=...] --fields=...');
    process.exit(2);
  }
  const lines = readFileSync(file, 'utf8').split('\n');
  const rows = aggregate(lines, { format });
  console.log(fields.join(','));
  for (const row of rows) console.log(fields.map((f) => row[f] ?? '').join(','));
  appendFileSync(auditPath, `${JSON.stringify({ ts: new Date().toISOString(), file, format, lines: rows.reduce((a, r) => a + r.count, 0) })}\n`);
}

export function mainIfEntry(importMetaUrl, argv) {
  const entry = argv[1] ? argv[1].replace(/\\/g, '/') : '';
  if (entry && importMetaUrl.endsWith(entry.split('/').pop())) runCli(argv);
}

mainIfEntry(import.meta.url, process.argv);
