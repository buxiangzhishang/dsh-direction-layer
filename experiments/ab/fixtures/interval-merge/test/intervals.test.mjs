import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeIntervals, intersectIntervals } from '../src/intervals.js';

test('merges overlapping intervals and sorts by start', () => {
  assert.deepEqual(mergeIntervals([[5, 7], [1, 3], [2, 6]]), [[1, 7]]);
});

test('keeps disjoint intervals ordered and returns [] for empty input', () => {
  assert.deepEqual(mergeIntervals([[8, 10], [1, 2], [4, 5]]), [[1, 2], [4, 5], [8, 10]]);
  assert.deepEqual(mergeIntervals([]), []);
});

test('merges intervals that only touch at an endpoint by default', () => {
  assert.deepEqual(mergeIntervals([[1, 2], [2, 3]]), [[1, 3]]);
});

test('merges only strict overlaps when adjacent is false', () => {
  assert.deepEqual(mergeIntervals([[1, 2], [2, 3], [2.5, 4]], { adjacent: false }), [[1, 2], [2, 4]]);
});

test('does not mutate the input array or its intervals', () => {
  const input = [[5, 7], [1, 3], [2, 6]];
  const snapshot = structuredClone(input);
  const result = mergeIntervals(input);
  assert.deepEqual(input, snapshot);
  result[0][1] = 999;
  assert.deepEqual(input, snapshot);
});

test('intersectIntervals returns the overlapping parts', () => {
  assert.deepEqual(intersectIntervals([[1, 5], [10, 15]], [[3, 12]]), [[3, 5], [10, 12]]);
});
