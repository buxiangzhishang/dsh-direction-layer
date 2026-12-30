/**
 * Process-local bridge between the Host direction-layer plugin (which owns the
 * long-term state, audit and direction-aware forget policy) and the preset
 * scoped CompactionEngine backend (which owns the compaction lock, retry and
 * manual/summary contracts).
 *
 * The bridge is intentionally a global symbol registry: the Host plugin and the
 * preset row can be loaded as distinct ESM copies, while they must still share
 * one controller per process.
 */
const REGISTRY_KEY = Symbol.for('@local/dsh-direction-layer/compaction-controllers');

function registry() {
  if (!(globalThis[REGISTRY_KEY] instanceof Set)) globalThis[REGISTRY_KEY] = new Set();
  return globalThis[REGISTRY_KEY];
}

export function registerDirectionHost(host) {
  if (!host || typeof host !== 'object') throw new TypeError('direction host controller must be an object');
  registry().add(host);
  return () => { registry().delete(host); };
}

export function listDirectionHosts() {
  return [...registry()];
}

/** Newest registered controller that can answer for this agent. */
export function directionHostForAgent(agent) {
  const hosts = listDirectionHosts();
  for (let i = hosts.length - 1; i >= 0; i -= 1) {
    try {
      if (hosts[i].ownsAgent?.(agent)) return hosts[i];
    } catch { /* a stale controller must not break compaction */ }
  }
  return null;
}

export function directionHostForSession(session) {
  const hosts = listDirectionHosts();
  for (let i = hosts.length - 1; i >= 0; i -= 1) {
    try {
      if (hosts[i].ownsSession?.(session)) return hosts[i];
    } catch { /* ignore */ }
  }
  return null;
}
