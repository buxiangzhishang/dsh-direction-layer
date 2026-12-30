/**
 * Closed interval helpers.
 */

export function mergeIntervals(intervals, options = {}) {
  if (!Array.isArray(intervals)) {
    throw new TypeError('intervals must be an array');
  }

  const sorted = intervals.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval[0] < last[1]) {
      last[1] = interval[1];
    } else {
      merged.push([interval[0], interval[1]]);
    }
  }
  return merged;
}

export function intersectIntervals(a, b) {
  const intersections = [];
  for (const left of a) {
    for (const right of b) {
      const start = Math.max(left[0], right[0]);
      const end = Math.min(left[1], right[1]);
      if (start <= end) {
        intersections.push([start, end]);
      }
    }
  }
  return intersections;
}
