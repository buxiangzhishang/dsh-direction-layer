import test from 'node:test';
import assert from 'node:assert/strict';
import { createTokenBucket } from '../src/token-bucket.js';

test('starts full and consumes tokens on successful takes', () => {
  let clock = 0;
  const bucket = createTokenBucket({ capacity: 10, refillPerSecond: 1, now: () => clock });
  assert.equal(bucket.tokensAt(0), 10);
  assert.equal(bucket.tryTake(4), true);
  assert.equal(bucket.tokensAt(0), 6);
  assert.equal(bucket.tryTake(7), false);
  assert.equal(bucket.tokensAt(0), 6);
});

test('refills according to elapsed milliseconds and refillPerSecond', () => {
  let clock = 1000;
  const bucket = createTokenBucket({ capacity: 10, refillPerSecond: 2, now: () => clock });
  assert.equal(bucket.tryTake(4), true);
  clock = 1250;
  assert.equal(bucket.tokensAt(1250), 6.5);
  assert.equal(bucket.tryTake(1.5), true);
  assert.equal(bucket.tokensAt(1250), 5);
  clock = 1500;
  assert.equal(bucket.tokensAt(1500), 5.5);
});

test('never exceeds capacity even after a long idle period', () => {
  let clock = 0;
  const bucket = createTokenBucket({ capacity: 5, refillPerSecond: 2, now: () => clock });
  assert.equal(bucket.tryTake(5), true);
  clock = 100000;
  assert.equal(bucket.tokensAt(100000), 5);
  assert.equal(bucket.tryTake(5), true);
  assert.equal(bucket.tokensAt(100000), 0);
});

test('rejects time going backwards with RangeError', () => {
  let clock = 1000;
  const bucket = createTokenBucket({ capacity: 5, refillPerSecond: 1, now: () => clock });
  assert.throws(() => bucket.tokensAt(999), RangeError);
  clock = 900;
  assert.throws(() => bucket.tryTake(1), RangeError);
});

test('rejects invalid configuration and arguments with RangeError', () => {
  assert.throws(() => createTokenBucket({ capacity: 0, refillPerSecond: 1, now: () => 0 }), RangeError);
  assert.throws(() => createTokenBucket({ capacity: 5, refillPerSecond: -1, now: () => 0 }), RangeError);
  const bucket = createTokenBucket({ capacity: 5, refillPerSecond: 1, now: () => 0 });
  assert.throws(() => bucket.tryTake(0), RangeError);
  assert.throws(() => bucket.tokensAt(NaN), RangeError);
});

test('fractional takes are not rejected by binary floating point error', () => {
  const bucket = createTokenBucket({ capacity: 1, refillPerSecond: 0, now: () => 0 });
  assert.equal(bucket.tryTake(0.3), true);
  assert.equal(bucket.tryTake(0.4), true);
  assert.equal(bucket.tryTake(0.3), true);
  assert.ok(Math.abs(bucket.tokensAt(0)) <= 1e-9);
  assert.equal(bucket.tryTake(0.1), false);
});
