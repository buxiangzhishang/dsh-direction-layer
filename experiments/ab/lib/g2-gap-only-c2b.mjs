/**
 * C2b release-sacrifice accounting for gap-only split shadow replay.
 * Pure functions only; zero model calls, no runtime gate wiring.
 *
 * Pre-registered C2b criterion:
 *   extraContextChars <= C2B_SACRIFICE_MAX * fullReleaseChars
 * where fullReleaseChars is the observed whole-batch net release (B0) and
 * extraContextChars is the additional surface context retained relative to B0.
 *
 * Identity checked per batch (exact under prune-consistent accounting):
 *   extraContextChars == fullReleaseChars - actualReleaseChars
 *   actualReleaseChars = applied ? splitReleaseChars : 0
 * i.e. extra retained context equals the net release sacrificed. This holds for
 * WHOLE_REJECT (rejected batches: extra = fullRelease), DEGRADE_NODE, and
 * EXECUTE_SPLIT.
 *
 * Two sensitivity views reported alongside (never replacing) the pre-registered
 * char-level ratio:
 *   tokenProxySacrifice  = sum(ceil(extra/4)) / sum(ceil(fullRelease/4))
 *   netBenefitSacrifice  = 1 - actualNetBenefit / fullNetBenefit
 *                          (also charges the cache-rewrite delta)
 */

export const C2B_SACRIFICE_MAX = 0.50;
export const TOKEN_CHARS = 4;

export function charsToTokens(chars) {
  return Math.ceil(Math.max(0, chars) / TOKEN_CHARS);
}

/** Verify extra retained chars equal net release lost on one batch. */
export function c2bIdentity(r) {
  const actualReleaseChars = r.applied ? (r.splitReleaseChars ?? 0) : 0;
  const actualRewriteChars = r.applied ? (r.splitRewriteChars ?? 0) : 0;
  const releaseLostChars = (r.fullReleaseChars ?? 0) - actualReleaseChars;
  const diff = (r.extraContextChars ?? 0) - releaseLostChars;
  return {
    actualReleaseChars, actualRewriteChars, releaseLostChars, diff,
    holds: diff === 0,
  };
}

/** Quantile of an already sorted numeric array (nearest-rank interpolation). */
export function quantileSorted(sorted, p) {
  if (!sorted.length) return null;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/** Distribution of per-batch sacrifice ratios plus threshold exceedance counts. */
export function sacrificeDistribution(values, max = C2B_SACRIFICE_MAX) {
  const s = values.filter((v) => v != null && Number.isFinite(v)).sort((a, b) => a - b);
  if (!s.length) {
    return { n: 0, min: null, p50: null, p75: null, p90: null, max: null, overMax: 0, over10: 0 };
  }
  return {
    n: s.length,
    min: s[0],
    p50: quantileSorted(s, 0.50),
    p75: quantileSorted(s, 0.75),
    p90: quantileSorted(s, 0.90),
    max: s[s.length - 1],
    overMax: s.filter((v) => v > max).length,
    over10: s.filter((v) => v > 0.10).length,
  };
}

/**
 * Aggregate C2b for one mode across rows shaped `{ d0, d1, d2, ... }`.
 * `mode` is 'd0' | 'd1' | 'd2'.
 */
export function aggregateC2b(rows, mode, max = C2B_SACRIFICE_MAX) {
  const rs = rows.map((r) => r[mode]);
  const sum = (k) => rs.reduce((a, r) => a + (r[k] ?? 0), 0);
  const ids = rs.map(c2bIdentity);
  const extra = sum('extraContextChars');
  const fullRelease = sum('fullReleaseChars');
  const fullRewrite = sum('fullRewriteChars');
  const actualRelease = ids.reduce((a, x) => a + x.actualReleaseChars, 0);
  const actualRewrite = ids.reduce((a, x) => a + x.actualRewriteChars, 0);
  const fullNetBenefit = fullRelease - fullRewrite;
  const actualNetBenefit = actualRelease - actualRewrite;
  const ratios = rs.map((r) => (r.fullReleaseChars > 0 ? r.extraContextChars / r.fullReleaseChars : null));
  const tokenExtra = rs.reduce((a, r) => a + charsToTokens(r.extraContextChars), 0);
  const tokenFullRelease = rs.reduce((a, r) => a + charsToTokens(r.fullReleaseChars), 0);
  const sacrifice = fullRelease ? extra / fullRelease : null;
  return {
    batches: rs.length,
    appliedBatches: rs.filter((r) => r.applied).length,
    rejectedBatches: rs.filter((r) => !r.applied).length,
    gateViolationBatches: rs.filter((r) => r.gateViolation).length,
    fullReleaseChars: fullRelease,
    fullRewriteChars: fullRewrite,
    extraContextChars: extra,
    extraProtectedChars: sum('extraProtectedChars'),
    extraTombstoneChars: sum('extraTombstoneChars'),
    extraFallbackChars: sum('extraFallbackChars'),
    actualReleaseChars: actualRelease,
    releaseLostChars: ids.reduce((a, x) => a + x.releaseLostChars, 0),
    actualRewriteChars: actualRewrite,
    rewriteDeltaChars: actualRewrite - fullRewrite,
    fullNetBenefitChars: fullNetBenefit,
    actualNetBenefitChars: actualNetBenefit,
    netBenefitSacrifice: fullNetBenefit ? 1 - actualNetBenefit / fullNetBenefit : null,
    releaseSacrifice: sacrifice,
    tokenProxySacrifice: tokenFullRelease ? tokenExtra / tokenFullRelease : null,
    identityMismatchBatches: ids.filter((x) => !x.holds).length,
    identityMaxDiff: ids.reduce((a, x) => Math.max(a, Math.abs(x.diff)), 0),
    perBatch: sacrificeDistribution(ratios, max),
    pass: (sacrifice ?? Infinity) <= max,
  };
}
