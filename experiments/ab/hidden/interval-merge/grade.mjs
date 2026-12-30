import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = process.argv[2] || process.env.AB_REPO;
if (!repo) throw new Error('missing repo path');
const mod = await import(`${pathToFileURL(join(repo, 'src/intervals.js')).href}?t=${Date.now()}`);
const mergeIntervals = mod.mergeIntervals;
const intersectIntervals = mod.intersectIntervals;

const cases = [];
const check = (name, fn) => cases.push({ name, fn });

const show = (value) => JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? `${item}n` : item));

function expectTypeError(fn, label) {
  assert.throws(fn, (error) => error instanceof TypeError, `${label}: expected TypeError`);
}

function expectRangeError(fn, label) {
  assert.throws(
    fn,
    (error) => error instanceof RangeError && error instanceof Error,
    `${label}: expected RangeError`,
  );
}

function needIntersect() {
  assert.equal(typeof intersectIntervals, 'function', 'intersectIntervals must be exported as a function');
}

check('merges overlaps and adjacency in unsorted input', () => {
  const input = [[8, 10], [1, 2], [2, 3], [5, 7], [3, 6]];
  assert.deepEqual(mergeIntervals(input), [[1, 7], [8, 10]]);
});

check('merges a dense chain into one interval', () => {
  const input = [[0, 1], [1, 1], [1, 2], [2, 4], [3, 3], [4, 5]];
  assert.deepEqual(mergeIntervals(input), [[0, 5]]);
});

check('adjacent false merges only strict overlaps', () => {
  const input = [[5, 6], [1, 3], [2, 4], [4, 8]];
  assert.deepEqual(mergeIntervals(input, { adjacent: false }), [[1, 4], [4, 8]]);
});

check('adjacent false keeps a touching chain separate', () => {
  const input = [[3, 4], [1, 2], [2, 3]];
  assert.deepEqual(mergeIntervals(input, { adjacent: false }), [[1, 2], [2, 3], [3, 4]]);
});

check('contained and duplicate intervals do not shrink or duplicate results', () => {
  assert.deepEqual(mergeIntervals([[1, 10], [3, 4], [1, 10], [2, 2], [5, 12]]), [[1, 12]]);
  assert.deepEqual(mergeIntervals([[1, 10], [2, 3], [4, 5]]), [[1, 10]]);
});

check('single point intervals merge or stay separate according to adjacency', () => {
  assert.deepEqual(mergeIntervals([[5, 5]]), [[5, 5]]);
  assert.deepEqual(mergeIntervals([[2, 2], [2, 3], [1, 2]]), [[1, 3]]);
  assert.deepEqual(
    mergeIntervals([[1, 2], [2, 2], [2, 3]], { adjacent: false }),
    [[1, 2], [2, 2], [2, 3]],
  );
});

check('negative and fractional coordinates are handled as plain numbers', () => {
  assert.deepEqual(
    mergeIntervals([[-5, -3], [-4, -1], [-10, -9.5], [0.5, 1.5], [1.5, 2]]),
    [[-10, -9.5], [-5, -1], [0.5, 2]],
  );
  assert.deepEqual(
    mergeIntervals([[-1.5, -0.5], [-0.5, 0], [0, 0.25]], { adjacent: false }),
    [[-1.5, -0.5], [-0.5, 0], [0, 0.25]],
  );
});

check('empty input returns an empty array for all option forms', () => {
  assert.deepEqual(mergeIntervals([]), []);
  assert.deepEqual(mergeIntervals([], {}), []);
  assert.deepEqual(mergeIntervals([], { adjacent: false }), []);
});

check('explicit true, omitted and undefined adjacent behave the same; unknown options are ignored', () => {
  assert.deepEqual(mergeIntervals([[3, 4], [1, 2], [2, 3]], { adjacent: true }), [[1, 4]]);
  assert.deepEqual(mergeIntervals([[3, 4], [1, 2], [2, 3]], { adjacent: undefined }), [[1, 4]]);
  assert.deepEqual(mergeIntervals([[3, 4], [1, 2], [2, 3]], { ignored: false }), [[1, 4]]);
});

check('does not mutate input and does not share interval arrays with the result', () => {
  const input = [[5, 7], [1, 3], [2, 6]];
  const snapshot = structuredClone(input);
  const result = mergeIntervals(input);
  assert.deepEqual(input, snapshot);
  assert.notEqual(result, input);
  assert.notEqual(result[0], input[1]);
  assert.notEqual(result[0], input[2]);
  result[0][0] = -100;
  result[0][1] = 100;
  assert.deepEqual(input, snapshot);

  const touching = [[2, 3], [1, 2]];
  const before = structuredClone(touching);
  const merged = mergeIntervals(touching, { adjacent: false });
  assert.deepEqual(touching, before);
  assert.notEqual(merged[0], touching[1]);
  assert.notEqual(merged[1], touching[0]);
  merged[0][1] = 42;
  assert.deepEqual(touching, before);
});

check('shared input pairs are merged without mutation', () => {
  const shared = [1, 3];
  const input = [shared, shared, [3, 5]];
  const snapshot = structuredClone(input);
  assert.deepEqual(mergeIntervals(input), [[1, 5]]);
  assert.deepEqual(input, snapshot);
  assert.ok(input[0] === shared);
  assert.ok(input[1] === shared);
});

check('default result is ascending with a strict gap between consecutive intervals', () => {
  const input = [[20, 22], [7, 9], [1, 2], [24, 25], [9, 10], [3, 3], [2, 3], [22, 23], [-5, -1], [-2, 0]];
  const result = mergeIntervals(input);
  assert.deepEqual(result, [[-5, 0], [1, 3], [7, 10], [20, 23], [24, 25]]);
  for (let i = 1; i < result.length; i += 1) {
    assert.ok(result[i][0] > result[i - 1][1], 'consecutive result intervals must have a gap');
  }
});

check('non-array intervals throws TypeError', () => {
  for (const bad of [undefined, null, 'x', 1, true, {}, new Set()]) {
    expectTypeError(() => mergeIntervals(bad), `intervals=${String(bad)}`);
  }
});

check('malformed interval shapes throw TypeError', () => {
  for (const bad of [[[]], [[1]], [[1, 2, 3]], [1, 2], [['1', '2']], [[null, 2]], [[1, undefined]], [[1, true]], [[1, 2n]], [[{}, 2]], [[[1], 2]]]) {
    expectTypeError(() => mergeIntervals(bad), show(bad));
  }
  assert.deepEqual(mergeIntervals([[1, 2], [3, 4]]), [[1, 2], [3, 4]]);
});

check('non-finite and non-number endpoints throw TypeError', () => {
  for (const bad of [[[NaN, 1]], [[0, Infinity]], [[-Infinity, 0]], [[0, -Infinity]], [['1', 2]], [[1, '2']], [[1.5, NaN]], [[1, null]]]) {
    expectTypeError(() => mergeIntervals(bad), show(bad));
  }
});

check('start greater than end throws RangeError', () => {
  for (const bad of [[[2, 1]], [[0, -0.5]], [[1, 0], [1, 2]], [[3, 2]]]) {
    expectRangeError(() => mergeIntervals(bad), show(bad));
  }
  expectRangeError(() => mergeIntervals([[3, 2]], { adjacent: false }), 'start > end with adjacent false');
});

check('validation scans every interval and reports later invalid items', () => {
  expectRangeError(() => mergeIntervals([[1, 2], [4, 5], [7, 6]]), 'third interval start > end');
  expectTypeError(() => mergeIntervals([[1, 2], [4, 5], [7, 8, 9]]), 'third interval wrong length');
  expectTypeError(() => mergeIntervals([[1, 2], [4, 5], ['7', 8]]), 'third interval string endpoint');
});

check('invalid options throw TypeError', () => {
  for (const bad of [null, [], 'x', 1, true, () => {}]) {
    expectTypeError(() => mergeIntervals([[1, 2]], bad), `options=${String(bad)}`);
  }
});

check('invalid adjacent throws TypeError and interval errors take precedence', () => {
  for (const bad of [0, 1, 'true', null, {}, [], () => {}]) {
    expectTypeError(() => mergeIntervals([[1, 2]], { adjacent: bad }), `adjacent=${String(bad)}`);
  }
  expectRangeError(() => mergeIntervals([[2, 1]], null), 'intervals error precedes options error');
  expectRangeError(() => mergeIntervals([[2, 1]], { adjacent: 'yes' }), 'intervals error precedes adjacent error');
});

check('large scrambled input merges adjacent pairs efficiently', () => {
  const groups = 1500;
  const input = [];
  for (let i = 0; i < groups; i += 1) {
    input.push([3 * i + 1, 3 * i + 2]);
    input.push([3 * i, 3 * i + 1]);
  }
  let state = 20261229;
  const rand = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  for (let i = input.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [input[i], input[j]] = [input[j], input[i]];
  }
  const expected = Array.from({ length: groups }, (_, i) => [3 * i, 3 * i + 2]);
  assert.deepEqual(mergeIntervals(input), expected);
  const expectedStrict = [];
  for (let i = 0; i < groups; i += 1) {
    expectedStrict.push([3 * i, 3 * i + 1], [3 * i + 1, 3 * i + 2]);
  }
  assert.deepEqual(mergeIntervals(input, { adjacent: false }), expectedStrict);
});

check('intersectIntervals returns every overlapping part across multiple intervals', () => {
  needIntersect();
  assert.deepEqual(
    intersectIntervals([[1, 5], [10, 15], [20, 25]], [[3, 12], [14, 22]]),
    [[3, 5], [10, 12], [14, 15], [20, 22]],
  );
});

check('intersectIntervals returns a single point for touching closed intervals', () => {
  needIntersect();
  assert.deepEqual(intersectIntervals([[1, 2]], [[2, 3]]), [[2, 2]]);
  assert.deepEqual(intersectIntervals([[5, 5]], [[5, 5]]), [[5, 5]]);
  assert.deepEqual(intersectIntervals([[1, 2], [2, 3]], [[2, 2]]), [[2, 2]]);
});

check('intersectIntervals merges touching inputs and adjacent results', () => {
  needIntersect();
  assert.deepEqual(intersectIntervals([[1, 3], [3, 5]], [[3, 4]]), [[3, 4]]);
  assert.deepEqual(intersectIntervals([[1, 10]], [[2, 4], [4, 6]]), [[2, 6]]);
  assert.deepEqual(
    intersectIntervals([[0, 10]], [[1, 2], [2, 3], [4, 5], [5, 6]]),
    [[1, 3], [4, 6]],
  );
});

check('intersectIntervals handles unsorted inputs, containment and disjoint inputs', () => {
  needIntersect();
  assert.deepEqual(
    intersectIntervals([[10, 20], [1, 6], [4, 12]], [[15, 30], [3, 5], [11, 16]]),
    [[3, 5], [11, 20]],
  );
  assert.deepEqual(intersectIntervals([], [[1, 2]]), []);
  assert.deepEqual(intersectIntervals([[1, 2]], []), []);
  assert.deepEqual(intersectIntervals([[1, 2], [5, 6]], [[3, 4], [8, 9]]), []);
  assert.deepEqual(intersectIntervals([[-10, 10], [20, 21]], [[-2, 2], [3, 4]]), [[-2, 2], [3, 4]]);
});

check('intersectIntervals does not mutate its inputs or share interval arrays', () => {
  needIntersect();
  const a = [[10, 20], [1, 6], [4, 12]];
  const b = [[15, 30], [3, 5], [11, 16]];
  const snapA = structuredClone(a);
  const snapB = structuredClone(b);
  const out = intersectIntervals(a, b);
  assert.deepEqual(a, snapA);
  assert.deepEqual(b, snapB);
  out[0][0] = -999;
  out[0][1] = 999;
  assert.deepEqual(a, snapA);
  assert.deepEqual(b, snapB);
});

check('intersectIntervals validates a before b', () => {
  needIntersect();
  expectTypeError(() => intersectIntervals('nope', []), 'a not array');
  expectTypeError(() => intersectIntervals([], 'nope'), 'b not array');
  expectTypeError(() => intersectIntervals([], [[1, 2, 3]]), 'b bad shape');
  expectTypeError(() => intersectIntervals([['1', 2]], []), 'a bad endpoint');
  expectRangeError(() => intersectIntervals([], [[3, 2]]), 'b start > end');
  expectRangeError(() => intersectIntervals([[2, 1]], []), 'a start > end');
  expectRangeError(() => intersectIntervals([[2, 1]], [['bad']]), 'a error precedes b error');
});

check('intersectIntervals takes only two arguments and ignores a third options argument', () => {
  needIntersect();
  assert.deepEqual(intersectIntervals([[1, 2]], [[2, 3]], { adjacent: false }), [[2, 2]]);
  assert.deepEqual(intersectIntervals([[1, 2]], [[2, 3]], { adjacent: 'invalid' }), [[2, 2]]);
});

let passed = 0;
const details = [];
for (const testCase of cases) {
  try {
    assert.equal(typeof mergeIntervals, 'function', 'mergeIntervals must be exported as a function');
    testCase.fn();
    passed += 1;
    details.push({ name: testCase.name, ok: true });
  } catch (error) {
    details.push({ name: testCase.name, ok: false, error: String(error?.message || error).slice(0, 300) });
  }
}
const result = { task: 'interval-merge', passed, total: cases.length, ok: passed === cases.length, details };
console.log(JSON.stringify(result));
process.exitCode = result.ok ? 0 : 1;
