/**
 * Delete only the DSH session records created by the self-prefill pilot, using
 * the installed dsh-session-purge plugin's own purge implementation.
 * Mode record: session directories are removed; experiment result files stay.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
process.env.DSH_HOME = home;
const pluginEntry = 'D:/Backup/Downloads/新建文件夹/dsh-session-purge/lib/index.js';
const { internals } = await import(pathToFileURL(pluginEntry).href);
const apply = process.argv.includes('--apply');
const prefix = 'session-selfprefill-';
const sessRoot = path.join(home, 'sessions');
const targets = [];
for (const project of fs.readdirSync(sessRoot)) {
  const pp = path.join(sessRoot, project);
  if (!fs.statSync(pp).isDirectory()) continue;
  for (const sid of fs.readdirSync(pp)) {
    if (!sid.startsWith(prefix)) continue;
    const dir = path.join(pp, sid);
    if (!fs.statSync(dir).isDirectory()) continue;
    targets.push({ sid, dir, project: project.replace(/^--|--$/g, '') });
  }
}
console.log('experiment sessions found:', targets.length);
for (const t of targets) console.log(' ', t.sid, '|', t.project);
if (!apply) { console.log('DRY RUN; pass --apply to purge via dsh-session-purge internals.purge(ctx, id, "record")'); process.exit(0); }

const ctx = {
  sessionPersistence: {
    async stat(id) { return { id, version: 4 }; },
    async open() { return { async read() { return { events: [] }; }, async close() {} }; },
    async list() { return []; },
  },
  get() { return undefined; },
  emit() {},
  logger: { info() {}, warn() {} },
};
let removed = 0; let errors = 0; let bytes = 0;
for (const t of targets) {
  let r;
  try { r = await internals.purge(ctx, t.sid, 'record'); } catch (e) { r = { errors: [{ step: 'purge', message: String(e?.message || e) }], removed: { directories: [], directoryBytes: 0 } }; }
  removed += r.removed?.directories?.length ?? 0;
  bytes += r.removed?.directoryBytes ?? 0;
  errors += (r.errors || []).length;
  console.log((r.removed?.directories?.length ? 'PURGED ' : 'NOT-PURGED ') + t.sid + ' errors=' + (r.errors || []).length);
}
const left = targets.filter((t) => fs.existsSync(t.dir));
console.log(`SUMMARY removedDirs=${removed} bytes=${bytes} errors=${errors} remaining=${left.length}`);
if (left.length) process.exitCode = 1;
