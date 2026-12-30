/**
 * Closed interval helpers.
 */

function validateIntervals(intervals, label) {
  if (!Array.isArray(intervals)) {
    throw new TypeError(`${label} must be an array`);
  }
  for (let i = 0; i < intervals.length; i += 1) {
    const interval = intervals[i];
    if (!Array.isArray(interval) || interval.length !== 2) {
      throw new TypeError(`${label}[${i}] must be a [start, end] pair`);
    }
    const [start, end] = interval;
    if (
      typeof start !== 'number'
      || typeof end !== 'number'
      || !Number.isFinite(start)
      || !Number.isFinite(end)
    ) {
      throw new TypeError(`${label}[${i}] endpoints must be finite numbers`);
    }
    if (start > end) {
      throw new RangeError(`${label}[${i}] start must be <= end`);
    }
  }
}

function readAdjacent(options) {
  if (options === undefined) return true;
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('options must be an object');
  }
  const { adjacent = true } = options;
  if (typeof adjacent !== 'boolean') {
    throw new TypeError('options.adjacent must be a boolean');
  }
  return adjacent;
}

function mergeValidated(intervals, adjacent) {
  const sorted = intervals
    .map(([start, end]) => [start, end])
    .sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));

  const merged = [];
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1];
    if (!last) {
      merged.push([start, end]);
      continue;
    }
    const joins = adjacent ? start <= last[1] : start < last[1];
    if (joins) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

export function mergeIntervals(intervals, options = {}) {
  validateIntervals(intervals, 'intervals');
  const adjacent = readAdjacent(options);
  return mergeValidated(intervals, adjacent);
}

export function intersectIntervals(a, b) {
  validateIntervals(a, 'a');
  validateIntervals(b, 'b');

  const left = mergeValidated(a, true);
  const right = mergeValidated(b, true);
  const pieces = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const [leftStart, leftEnd] = left[i];
    const [rightStart, rightEnd] = right[j];
    const start = Math.max(leftStart, rightStart);
    const end = Math.min(leftEnd, rightEnd);
    if (start <= end) {
      pieces.push([start, end]);
    }
    if (leftEnd < rightEnd) {
      i += 1;
    } else if (rightEnd < leftEnd) {
      j += 1;
    } else {
      i += 1;
      j += 1;
    }
  }
  return mergeValidated(pieces, true);
}
