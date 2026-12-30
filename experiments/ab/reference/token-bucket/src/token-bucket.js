/**
 * Token bucket with an injected clock (reference implementation).
 */

const EPSILON = 1e-9;

function isConfig(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertFiniteNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number`);
  }
}

export function createTokenBucket(options) {
  if (!isConfig(options)) {
    throw new RangeError('options must be an object');
  }
  const { capacity, refillPerSecond, now } = options;

  assertFiniteNumber(capacity, 'capacity');
  if (!(capacity > 0)) {
    throw new RangeError('capacity must be greater than 0');
  }
  assertFiniteNumber(refillPerSecond, 'refillPerSecond');
  if (!(refillPerSecond >= 0)) {
    throw new RangeError('refillPerSecond must be greater than or equal to 0');
  }
  if (typeof now !== 'function') {
    throw new RangeError('now must be a function');
  }

  function readClock() {
    const time = now();
    assertFiniteNumber(time, 'now()');
    return time;
  }

  const initialTime = readClock();
  let tokens = capacity;
  let last = initialTime;

  function assertSettledTime(time, name) {
    assertFiniteNumber(time, name);
    if (time < last) {
      throw new RangeError(`${name} must not be earlier than the last settled time`);
    }
  }

  function availableAt(time) {
    const elapsedSeconds = (time - last) / 1000;
    return Math.min(capacity, tokens + elapsedSeconds * refillPerSecond);
  }

  return {
    tokensAt(time) {
      assertSettledTime(time, 'time');
      return availableAt(time);
    },

    tryTake(amount = 1) {
      assertFiniteNumber(amount, 'tokens');
      if (!(amount > 0)) {
        throw new RangeError('tokens must be greater than 0');
      }
      if (amount > capacity) {
        throw new RangeError('tokens must not exceed capacity');
      }

      const time = readClock();
      assertSettledTime(time, 'now()');
      const available = availableAt(time);
      if (available + EPSILON < amount) {
        return false;
      }

      let remaining = available - amount;
      if (remaining <= EPSILON) {
        remaining = 0;
      }
      tokens = remaining;
      last = time;
      return true;
    },
  };
}
