import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = process.argv[2] || process.env.AB_REPO;
if (!repo) throw new Error('missing repo path');
const mod = await import(`${pathToFileURL(join(repo, 'src/token-bucket.js')).href}?t=${Date.now()}`);
const createTokenBucket = mod.createTokenBucket;

function close(actual, expected, tolerance = 1e-9, message = '') {
  assert.equal(typeof actual, 'number', `${message}: tokensAt must return a number`);
  assert.ok(Number.isFinite(actual), `${message}: expected finite number, got ${actual}`);
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${message}: expected ${expected} +/- ${tolerance}, got ${actual}`,
  );
}

const cases = [];
const check = (name, fn) => cases.push({ name, fn });

check('exports createTokenBucket and returns a bucket with both methods', () => {
  assert.equal(typeof createTokenBucket, 'function', 'createTokenBucket must be exported as a function');
  let clock = 0;
  const bucket = createTokenBucket({ capacity: 4, refillPerSecond: 1, now: () => clock });
  assert.equal(typeof bucket, 'object');
  assert.notEqual(bucket, null);
  assert.equal(typeof bucket.tryTake, 'function');
  assert.equal(typeof bucket.tokensAt, 'function');
  assert.equal(bucket.tokensAt(0), 4);
  assert.equal(bucket.tryTake(1), true);
  assert.equal(bucket.tokensAt(0), 3);
});

check('starts full, defaults tokens to 1, and returns exact booleans', () => {
  let clock = 1000;
  const bucket = createTokenBucket({ capacity: 5, refillPerSecond: 1, now: () => clock });
  assert.equal(bucket.tokensAt(1000), 5);
  assert.equal(bucket.tryTake(), true);
  assert.equal(bucket.tokensAt(1000), 4);
  assert.equal(bucket.tryTake(undefined), true);
  assert.equal(bucket.tokensAt(1000), 3);
  assert.equal(bucket.tryTake(3), true);
  assert.equal(bucket.tokensAt(1000), 0);
  assert.equal(bucket.tryTake(), false);
  assert.equal(bucket.tokensAt(1000), 0);
});

check('calls now once at construction, once per valid tryTake, and never from tokensAt', () => {
  let clock = 0;
  let calls = 0;
  const now = () => {
    calls += 1;
    return clock;
  };
  const bucket = createTokenBucket({ capacity: 10, refillPerSecond: 1, now });
  assert.equal(calls, 1, 'construction must call now exactly once');
  assert.equal(bucket.tokensAt(0), 10);
  assert.equal(calls, 1, 'tokensAt must not call now');
  assert.equal(bucket.tokensAt(5000), 10);
  assert.equal(calls, 1, 'tokensAt must not call now');
  assert.equal(bucket.tryTake(1), true);
  assert.equal(calls, 2, 'successful tryTake must call now once');
  assert.equal(bucket.tryTake(10), false);
  assert.equal(calls, 3, 'failed tryTake must call now once');
  assert.equal(bucket.tokensAt(1000), 10);
  assert.equal(calls, 3, 'tokensAt must not call now');
  clock = 1000;
  assert.equal(bucket.tryTake(2), true);
  assert.equal(calls, 4, 'tryTake must call now once');
});

check('refills by elapsed milliseconds according to refillPerSecond', () => {
  let clock = 1000;
  const bucket = createTokenBucket({ capacity: 3, refillPerSecond: 2, now: () => clock });
  assert.equal(bucket.tryTake(3), true);
  close(bucket.tokensAt(1250), 0.5, 1e-9, '250ms at 2/s');
  close(bucket.tokensAt(1500), 1, 1e-9, '500ms at 2/s');
  clock = 1500;
  assert.equal(bucket.tryTake(0.75), true);
  close(bucket.tokensAt(1500), 0.25, 1e-9, 'remaining after partial take');
  clock = 1750;
  close(bucket.tokensAt(1750), 0.75, 1e-9, 'refill from last successful take');
  clock = 3000;
  assert.equal(bucket.tokensAt(3000), 3, 'refill is capped at capacity');
  assert.equal(bucket.tryTake(3), true);
  close(bucket.tokensAt(3000), 0, 1e-9, 'empty after taking capacity');
  assert.equal(bucket.tryTake(0.1), false);
});

check('clamps available and stored tokens at capacity after long idle periods', () => {
  let clock = 0;
  const bucket = createTokenBucket({ capacity: 5, refillPerSecond: 10, now: () => clock });
  assert.equal(bucket.tryTake(5), true);
  assert.equal(bucket.tokensAt(0), 0);
  clock = 1_000_000;
  assert.equal(bucket.tokensAt(1_000_000), 5);
  assert.equal(bucket.tryTake(5), true);
  assert.equal(bucket.tokensAt(1_000_000), 0);
  clock = 2_000_000;
  assert.equal(bucket.tokensAt(2_000_000), 5);
  assert.equal(bucket.tryTake(4.5), true);
  close(bucket.tokensAt(2_000_000), 0.5, 1e-9, 'remaining after 4.5 of 5');
  clock = 2_100_000;
  assert.equal(bucket.tokensAt(2_100_000), 5);
});

check('fractional refill accrual tolerates binary floating point error', () => {
  let clock = 0;
  const bucket = createTokenBucket({ capacity: 2, refillPerSecond: 0.3, now: () => clock });
  assert.equal(bucket.tryTake(2), true);
  clock = 3000;
  close(bucket.tokensAt(3000), 0.9, 1e-9, '3 seconds at 0.3/s');
  assert.equal(bucket.tryTake(0.9), true, '0.9 available after 3s must be takeable');
  close(bucket.tokensAt(3000), 0, 1e-9, 'near-zero residual is cleared');
  clock = 5000;
  close(bucket.tokensAt(5000), 0.6, 1e-9, '2 seconds at 0.3/s');
  assert.equal(bucket.tryTake(0.6), true);
  close(bucket.tokensAt(5000), 0, 1e-9, 'exact fractional take leaves zero');
  clock = 6000;
  close(bucket.tokensAt(6000), 0.3, 1e-9, '1 second at 0.3/s');
  assert.equal(bucket.tryTake(0.2), true);
  close(bucket.tokensAt(6000), 0.1, 1e-9, 'remaining after fractional take');
  clock = 7000;
  close(bucket.tokensAt(7000), 0.4, 1e-9, 'refill carries the fractional remainder');
  clock = 20000;
  assert.equal(bucket.tokensAt(20000), 2, 'long gap is capped at capacity');
});

check('EPS tolerance allows a sequence of fractional takes that would otherwise underflow', () => {
  let clock = 0;
  const bucket = createTokenBucket({ capacity: 1, refillPerSecond: 0, now: () => clock });
  assert.equal(bucket.tryTake(0.3), true);
  close(bucket.tokensAt(0), 0.7, 1e-9, '1 - 0.3');
  assert.equal(bucket.tryTake(0.4), true);
  close(bucket.tokensAt(0), 0.3, 1e-9, '1 - 0.3 - 0.4');
  assert.equal(bucket.tryTake(0.3), true, '0.3 must be available within EPS');
  close(bucket.tokensAt(0), 0, 1e-9, 'balance cleared to zero');
  assert.equal(bucket.tryTake(0.1), false);
  assert.equal(bucket.tryTake(1e-8), false);
});

check('zero refill rate keeps the remaining balance forever and never refills', () => {
  let clock = 500;
  const bucket = createTokenBucket({ capacity: 3, refillPerSecond: 0, now: () => clock });
  assert.equal(bucket.tokensAt(500), 3);
  assert.equal(bucket.tryTake(1.5), true);
  close(bucket.tokensAt(500), 1.5, 1e-9, 'half left');
  close(bucket.tokensAt(1_000_000), 1.5, 1e-9, 'no refill without elapsed rate');
  assert.equal(bucket.tryTake(2), false);
  close(bucket.tokensAt(1_000_000), 1.5, 1e-9, 'failed take does not consume');
  assert.equal(bucket.tryTake(1.5), true);
  close(bucket.tokensAt(1_000_000), 0, 1e-9, 'empty after taking the rest');
  assert.equal(bucket.tryTake(0.01), false);
});

check('failed tryTake does not consume tokens and does not advance the settled time', () => {
  let clock = 0;
  const bucket = createTokenBucket({ capacity: 10, refillPerSecond: 1, now: () => clock });
  assert.equal(bucket.tryTake(6), true);
  close(bucket.tokensAt(0), 4, 1e-9, 'after taking 6 of 10');
  clock = 1000;
  close(bucket.tokensAt(1000), 5, 1e-9, '1s refill');
  assert.equal(bucket.tryTake(10), false);
  assert.equal(bucket.tryTake(6), false);
  close(bucket.tokensAt(1000), 5, 1e-9, 'failed takes leave 5 available at t=1000');
  close(bucket.tokensAt(500), 4.5, 1e-9, 'failed takes did not advance last beyond t=0');
  clock = 500;
  assert.equal(bucket.tryTake(1), true);
  close(bucket.tokensAt(500), 3.5, 1e-9, 'take at earlier valid time');
  clock = 3000;
  close(bucket.tokensAt(3000), 6, 1e-9, 'refill from the successful take at t=500');
  assert.equal(bucket.tryTake(6), true);
  close(bucket.tokensAt(3000), 0, 1e-9, 'empty after taking 6');
});

check('tokensAt is read-only: it does not consume tokens or move the settled time', () => {
  let clock = 0;
  const bucket = createTokenBucket({ capacity: 10, refillPerSecond: 1, now: () => clock });
  assert.equal(bucket.tryTake(8), true);
  close(bucket.tokensAt(1000), 3, 1e-9, '2 remaining plus 1 refilled');
  assert.equal(bucket.tokensAt(9000), 10, 'projection is capped at capacity');
  close(bucket.tokensAt(1000), 3, 1e-9, 'repeated projection is unchanged');
  clock = 1000;
  assert.equal(bucket.tryTake(4), false, 'queries did not grant the projected 10 tokens');
  close(bucket.tokensAt(1000), 3, 1e-9, 'still only 3 at t=1000');
  assert.equal(bucket.tryTake(3), true);
  close(bucket.tokensAt(1000), 0, 1e-9, 'balance after taking 3');
  assert.throws(() => bucket.tokensAt(999), RangeError, 'successful take at t=1000 settles last');
  assert.equal(bucket.tokensAt(1000), 0);
});

check('time rollback throws RangeError and leaves state intact', () => {
  let clock = 1000;
  const bucket = createTokenBucket({ capacity: 5, refillPerSecond: 1, now: () => clock });
  assert.throws(() => bucket.tokensAt(999), RangeError, 'tokensAt before creation time');
  assert.equal(bucket.tokensAt(1000), 5);
  clock = 900;
  assert.throws(() => bucket.tryTake(1), RangeError, 'tryTake with clock before creation time');
  clock = 1000;
  assert.equal(bucket.tokensAt(1000), 5, 'rollback attempts changed nothing');

  assert.equal(bucket.tryTake(2), true);
  close(bucket.tokensAt(1000), 3, 1e-9, 'balance after taking 2 at t=1000');
  clock = 2000;
  close(bucket.tokensAt(2000), 4, 1e-9, 'projection at t=2000');
  clock = 1500;
  close(bucket.tokensAt(1500), 3.5, 1e-9, 'earlier than projected t=2000 but not earlier than last=1000');
  clock = 999;
  assert.throws(() => bucket.tokensAt(999), RangeError, 'rollback relative to last=1000');
  assert.throws(() => bucket.tryTake(1), RangeError, 'tryTake rollback relative to last=1000');
  clock = 1000;
  close(bucket.tokensAt(1000), 3, 1e-9, 'state intact after rejected rollback');

  clock = 2000;
  close(bucket.tokensAt(2000), 4, 1e-9, 'projection at t=2000');
  assert.equal(bucket.tryTake(4), true);
  close(bucket.tokensAt(2000), 0, 1e-9, 'empty after taking 4 at t=2000');
  clock = 1999;
  assert.throws(() => bucket.tokensAt(1999), RangeError, 'tokensAt before settled last=2000');
  assert.throws(() => bucket.tryTake(1), RangeError, 'tryTake before settled last=2000');
  clock = 2000;
  close(bucket.tokensAt(2000), 0, 1e-9, 'state intact after rejected rollback at t=2000');

  clock = 3000;
  close(bucket.tokensAt(3000), 1, 1e-9, 'read-only projection at t=3000');
  clock = 2500;
  assert.equal(bucket.tryTake(0.5), true, 'earlier than projected t=3000 but not earlier than last=2000');
  close(bucket.tokensAt(2500), 0, 1e-9, 'balance after taking 0.5 at t=2500');
  clock = 2499;
  assert.throws(() => bucket.tokensAt(2499), RangeError, 'tokensAt before settled last=2500');
  assert.throws(() => bucket.tryTake(0.1), RangeError, 'tryTake before settled last=2500');
  clock = 2500;
  close(bucket.tokensAt(2500), 0, 1e-9, 'state intact after rejected rollback at t=2500');
});

check('invalid configuration throws RangeError', () => {
  const validNow = () => 0;
  const attempts = [
    ['missing options', () => createTokenBucket()],
    ['null options', () => createTokenBucket(null)],
    ['number options', () => createTokenBucket(1)],
    ['string options', () => createTokenBucket('bucket')],
    ['boolean options', () => createTokenBucket(true)],
    ['array options', () => createTokenBucket([])],
    ['function options', () => createTokenBucket(() => {})],
    ['missing capacity', () => createTokenBucket({ refillPerSecond: 1, now: validNow })],
    ['capacity 0', () => createTokenBucket({ capacity: 0, refillPerSecond: 1, now: validNow })],
    ['capacity negative', () => createTokenBucket({ capacity: -1, refillPerSecond: 1, now: validNow })],
    ['capacity NaN', () => createTokenBucket({ capacity: NaN, refillPerSecond: 1, now: validNow })],
    ['capacity Infinity', () => createTokenBucket({ capacity: Infinity, refillPerSecond: 1, now: validNow })],
    ['capacity -Infinity', () => createTokenBucket({ capacity: -Infinity, refillPerSecond: 1, now: validNow })],
    ['capacity string', () => createTokenBucket({ capacity: '5', refillPerSecond: 1, now: validNow })],
    ['capacity null', () => createTokenBucket({ capacity: null, refillPerSecond: 1, now: validNow })],
    ['capacity boolean', () => createTokenBucket({ capacity: true, refillPerSecond: 1, now: validNow })],
    ['missing refillPerSecond', () => createTokenBucket({ capacity: 5, now: validNow })],
    ['refillPerSecond negative', () => createTokenBucket({ capacity: 5, refillPerSecond: -0.001, now: validNow })],
    ['refillPerSecond NaN', () => createTokenBucket({ capacity: 5, refillPerSecond: NaN, now: validNow })],
    ['refillPerSecond Infinity', () => createTokenBucket({ capacity: 5, refillPerSecond: Infinity, now: validNow })],
    ['refillPerSecond -Infinity', () => createTokenBucket({ capacity: 5, refillPerSecond: -Infinity, now: validNow })],
    ['refillPerSecond string', () => createTokenBucket({ capacity: 5, refillPerSecond: '1', now: validNow })],
    ['refillPerSecond null', () => createTokenBucket({ capacity: 5, refillPerSecond: null, now: validNow })],
    ['missing now', () => createTokenBucket({ capacity: 5, refillPerSecond: 1 })],
    ['now null', () => createTokenBucket({ capacity: 5, refillPerSecond: 1, now: null })],
    ['now number', () => createTokenBucket({ capacity: 5, refillPerSecond: 1, now: 123 })],
    ['now string', () => createTokenBucket({ capacity: 5, refillPerSecond: 1, now: 'clock' })],
    ['now object', () => createTokenBucket({ capacity: 5, refillPerSecond: 1, now: {} })],
    ['now returns NaN', () => createTokenBucket({ capacity: 5, refillPerSecond: 1, now: () => NaN })],
    ['now returns Infinity', () => createTokenBucket({ capacity: 5, refillPerSecond: 1, now: () => Infinity })],
    ['now returns -Infinity', () => createTokenBucket({ capacity: 5, refillPerSecond: 1, now: () => -Infinity })],
    ['now returns string', () => createTokenBucket({ capacity: 5, refillPerSecond: 1, now: () => '1000' })],
    ['now returns null', () => createTokenBucket({ capacity: 5, refillPerSecond: 1, now: () => null })],
    ['now returns undefined', () => createTokenBucket({ capacity: 5, refillPerSecond: 1, now: () => undefined })],
    ['now returns object', () => createTokenBucket({ capacity: 5, refillPerSecond: 1, now: () => ({}) })],
  ];
  for (const [label, attempt] of attempts) {
    assert.throws(attempt, RangeError, label);
  }
});

check('invalid tokens and time arguments throw RangeError and do not change state', () => {
  let clock = 1000;
  const bucket = createTokenBucket({ capacity: 5, refillPerSecond: 1, now: () => clock });
  assert.equal(bucket.tryTake(2), true);
  close(bucket.tokensAt(1000), 3, 1e-9, 'after taking 2 of 5');

  const badTokens = [0, -0, -1, -0.5, NaN, Infinity, -Infinity, 5.0001, 6, '1', null, true, {}, [], [1]];
  for (const value of badTokens) {
    assert.throws(() => bucket.tryTake(value), RangeError, `tokens=${String(value)}`);
  }

  const badTimes = [NaN, Infinity, -Infinity, '1000', null, undefined, true, {}, [], 999, 500];
  for (const value of badTimes) {
    assert.throws(() => bucket.tokensAt(value), RangeError, `time=${String(value)}`);
  }

  close(bucket.tokensAt(1000), 3, 1e-9, 'invalid calls left the balance unchanged');
  clock = 2000;
  close(bucket.tokensAt(2000), 4, 1e-9, 'refill from last=1000 to t=2000');
  assert.equal(bucket.tryTake(5), false, 'request equal to capacity is valid and may fail');
  close(bucket.tokensAt(2000), 4, 1e-9, 'failed request did not consume tokens');
  assert.equal(bucket.tryTake(4), true);
  close(bucket.tokensAt(2000), 0, 1e-9, 'empty after taking 4');

  const small = createTokenBucket({ capacity: 0.5, refillPerSecond: 0, now: () => 0 });
  assert.throws(() => small.tryTake(), RangeError, 'default request 1 exceeds capacity 0.5');
  assert.equal(small.tokensAt(0), 0.5);
  assert.equal(small.tryTake(0.5), true);
  close(small.tokensAt(0), 0, 1e-9, 'empty after taking 0.5 of 0.5');
});

check('invalid now() return values during tryTake throw RangeError and preserve state', () => {
  let clock = 1000;
  const bucket = createTokenBucket({ capacity: 2, refillPerSecond: 1, now: () => clock });
  assert.equal(bucket.tryTake(1), true);
  close(bucket.tokensAt(1000), 1, 1e-9, 'one token left');
  for (const value of [NaN, Infinity, -Infinity, '2000', null, undefined, {}, []]) {
    clock = value;
    assert.throws(() => bucket.tryTake(1), RangeError, `now() returned ${String(value)}`);
  }
  clock = 900;
  assert.throws(() => bucket.tryTake(1), RangeError, 'now() moved before last=1000');
  clock = 2000;
  close(bucket.tokensAt(2000), 2, 1e-9, 'state preserved through failed clock reads');
  assert.equal(bucket.tryTake(2), true);
  close(bucket.tokensAt(2000), 0, 1e-9, 'empty after taking 2 at t=2000');
  clock = 1999;
  assert.throws(() => bucket.tryTake(1), RangeError, 'now() moved before last=2000');
  clock = 2500;
  close(bucket.tokensAt(2500), 0.5, 1e-9, 'refill after last successful take at t=2000');
});

check('buckets are independent and frozen options are neither mutated nor shared as state', () => {
  let clock = 1000;
  const options = Object.freeze({ capacity: 5, refillPerSecond: 1, now: () => clock });
  const first = createTokenBucket(options);
  const second = createTokenBucket(options);

  assert.equal(options.capacity, 5);
  assert.equal(options.refillPerSecond, 1);
  assert.equal(options.now(), 1000);

  assert.equal(first.tryTake(3), true);
  close(first.tokensAt(1000), 2, 1e-9, 'first bucket after taking 3');
  assert.equal(second.tokensAt(1000), 5, 'second bucket is unaffected');
  assert.equal(second.tryTake(1), true);
  close(second.tokensAt(1000), 4, 1e-9, 'second bucket after taking 1');
  close(first.tokensAt(1000), 2, 1e-9, 'first bucket unchanged by second');
  assert.equal(first.tryTake(3), false);
  close(first.tokensAt(1000), 2, 1e-9, 'failed take leaves first bucket at 2');

  clock = 2000;
  close(first.tokensAt(2000), 3, 1e-9, 'first bucket projection');
  close(second.tokensAt(2000), 5, 1e-9, 'second bucket projection is capped');
  assert.equal(second.tryTake(4), true);
  close(second.tokensAt(2000), 1, 1e-9, 'second bucket after taking 4 at t=2000');
  close(first.tokensAt(2000), 3, 1e-9, 'first bucket still untouched at t=2000');
  assert.equal(first.tryTake(2), true);
  close(first.tokensAt(2000), 1, 1e-9, 'first bucket after taking 2 at t=2000');
  close(second.tokensAt(2000), 1, 1e-9, 'second bucket unchanged by first');

  assert.equal(options.capacity, 5);
  assert.equal(options.refillPerSecond, 1);
  assert.equal(options.now(), 2000);
});

let passed = 0;
const details = [];
for (const testCase of cases) {
  try {
    assert.equal(typeof createTokenBucket, 'function', 'createTokenBucket must be exported as a function');
    testCase.fn();
    passed += 1;
    details.push({ name: testCase.name, ok: true });
  } catch (error) {
    details.push({ name: testCase.name, ok: false, error: String(error?.message || error).slice(0, 300) });
  }
}
const result = { task: 'token-bucket', passed, total: cases.length, ok: passed === cases.length, details };
console.log(JSON.stringify(result));
process.exitCode = result.ok ? 0 : 1;
