/**
 * Shared cache amortization gate (EXECUTION-PLAN-20261231 §12.2 P-B + §12.6).
 *
 * Policy: a forget/Prune batch may execute only when
 *     Σ(releaseTokens) >= AMORTIZATION_FACTOR × Σ(cacheRewriteTokens)
 * evaluated over the WHOLE batch (total-account, not per-transaction).
 *
 * BOTH the Phase-2 multi-transaction forget executor and the P0-2 tool-output
 * Prune MUST call amortizationGate()/degradeToViableSubset() from this module
 * — writing a separate arithmetic is a review blocker.
 *
 * Degradation (P-B): when the full item set fails the gate, drop items in
 * ascending release/rewrite ratio order until the remaining set passes or is
 * empty. Deterministic; ties broken by smaller original index first.
 */

export const AMORTIZATION_FACTOR = 2;

/**
 * @param {Array<{releaseTokens:number, cacheRewriteTokens:number}>} items
 * @param {{factor?:number}} [opts]
 * @returns {{allow:boolean, totalReleaseTokens:number, totalCacheRewriteTokens:number,
 *            ratio:number|null, factor:number, shortfallTokens:number}}
 */
export function amortizationGate(items, opts = {}) {
  const list = normalizeItems(items);
  const factor = validateFactor(opts.factor ?? AMORTIZATION_FACTOR);
  const totalRelease = list.reduce((a, i) => a + i.releaseTokens, 0);
  const totalRewrite = list.reduce((a, i) => a + i.cacheRewriteTokens, 0);
  const ratio = totalRewrite > 0 ? totalRelease / totalRewrite : null;
  const allow = totalRewrite === 0 ? totalRelease > 0 : totalRelease >= factor * totalRewrite;
  return {
    allow,
    totalReleaseTokens: totalRelease,
    totalCacheRewriteTokens: totalRewrite,
    ratio,
    factor,
    shortfallTokens: Math.max(0, Math.ceil(factor * totalRewrite - totalRelease)),
  };
}

/**
 * Drop the least efficient items until the surviving set passes the gate.
 * @returns {{allow:boolean, kept:Array, dropped:Array, gate:object}}
 *          kept/dropped entries carry their original {index, ...item}.
 */
export function degradeToViableSubset(items, opts = {}) {
  const list = normalizeItems(items);
  const factor = validateFactor(opts.factor ?? AMORTIZATION_FACTOR);
  const indexed = list.map((item, index) => ({ index, ...item }));
  const ordered = [...indexed].sort((a, b) => {
    const ra = ratioOf(a);
    const rb = ratioOf(b);
    if (ra !== rb) return ra - rb; // drop lowest efficiency first
    return a.index - b.index;
  });
  let kept = [...indexed];
  const dropped = [];
  while (true) {
    const gate = amortizationGate(kept, { factor });
    if (gate.allow) return { allow: kept.length > 0, kept, dropped, gate };
    if (kept.length === 0) return { allow: false, kept: [], dropped, gate };
    // remove the ordered-least item still present in kept
    const victim = ordered.find((c) => kept.some((k) => k.index === c.index));
    dropped.push(victim);
    kept = kept.filter((k) => k.index !== victim.index);
  }
}

function ratioOf(item) {
  return item.cacheRewriteTokens > 0 ? item.releaseTokens / item.cacheRewriteTokens : Number.POSITIVE_INFINITY;
}

function normalizeItems(items) {
  if (!Array.isArray(items)) throw new TypeError('items must be an array of {releaseTokens, cacheRewriteTokens}');
  return items.map((it) => {
    if (!it || typeof it !== 'object') throw new TypeError('each item must be an object');
    for (const k of ['releaseTokens', 'cacheRewriteTokens']) {
      const v = it[k];
      if (!Number.isFinite(v) || v < 0) throw new TypeError(`item.${k} must be a finite non-negative number (got ${String(v)})`);
    }
    return { releaseTokens: it.releaseTokens, cacheRewriteTokens: it.cacheRewriteTokens };
  });
}

function validateFactor(f) {
  if (!Number.isFinite(f) || f <= 0) throw new TypeError(`factor must be a positive finite number (got ${String(f)})`);
  return f;
}
