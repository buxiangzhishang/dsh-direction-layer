/**
 * Pure compaction trigger math shared by the DirectionCompactionEngine and its
 * tests. Keeping it DSH-free lets the reservation-aware rule be verified without
 * a model call: a provider charges the completion reservation to the same
 * context window as the prompt, so proactive compaction must trigger before
 * `input + reserved` can exceed the window, not only at the stock 90% mark.
 */

/** Complete provider/model route, or null when either half is missing. */
export function completeRoute(route) {
  if (!route || typeof route !== 'object') return null;
  if (typeof route.provider !== 'string' || !route.provider) return null;
  if (typeof route.model !== 'string' || !route.model) return null;
  return { provider: route.provider, model: route.model };
}

/** Whether a step's modelSelection actually switches provider/model. */
export function isModelSwitch(previousHeader, selection) {
  const next = completeRoute(selection);
  const previous = completeRoute(previousHeader?.config);
  if (!next || !previous) return false;
  return previous.provider !== next.provider || previous.model !== next.model;
}

/**
 * Compute the proactive pressure bands for a route.
 *
 * `base` is the proactive trigger: min(floor(window * thresholdRatio), window - headroom).
 * `safe` is the reservation-aware trigger: min(base, window - reserved - headroom).
 * The shipped plugin default is thresholdRatio = 0.7. With the observed Desktop
 * route (1,048,576-token window, 256,400-token default completion reserve,
 * 32,768 headroom) base = 734,003 and safe = 734,003, so the ratio binds before
 * the reservation guard. At 0.9 the same route had base = 943,718 and
 * safe = 759,408; the reservation rule still matters for smaller reserves/windows
 * and whenever window - reserved - headroom falls below the ratio line.
 */
export function computeTargetLimit({
  contextWindow, reserved = 0, headroom = 32768, thresholdRatio = 0.7,
} = {}) {
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) {
    return { known: false, contextWindow: null, reserved: 0, base: Infinity, safe: Infinity, headroom };
  }
  const reserve = Number.isFinite(reserved) && reserved > 0 ? reserved : 0;
  const keep = Number.isFinite(headroom) && headroom > 0 ? headroom : 0;
  const ratio = Number.isFinite(thresholdRatio) && thresholdRatio > 0 ? thresholdRatio : 0.7;
  const base = Math.floor(Math.min(contextWindow * ratio, contextWindow - keep));
  const safe = Math.max(0, Math.min(base, contextWindow - reserve - keep));
  return { known: true, contextWindow, reserved: reserve, base, safe, headroom: keep };
}

/** Classify current measured pressure: below | early (reservation) | base. */
export function classifyStandardPressure(totalTokens, limit) {
  if (!limit || limit.known === false) return 'below';
  const total = Number.isFinite(totalTokens) ? totalTokens : 0;
  if (total >= limit.base) return 'base';
  // When the completion reservation alone consumes the whole window there is
  // no input budget that compaction could reach; do not loop early summaries.
  if (limit.safe <= 0) return 'below';
  if (total < limit.safe) return 'below';
  return 'early';
}
