/**
 * In-memory token bucket used by the request limiter.
 *
 * The bucket starts full; tryTake refills from the time it observes and
 * tokensAt projects the balance without consuming anything.
 */

export function createTokenBucket({ capacity, refillPerSecond, now }) {
  let tokens = capacity;
  let last = now();

  function refill(time) {
    const elapsedSeconds = (time - last) / 1000;
    tokens += elapsedSeconds * refillPerSecond;
    last = time;
  }

  return {
    tryTake(amount = 1) {
      refill(now());
      if (tokens >= amount) {
        tokens -= amount;
        return true;
      }
      return false;
    },

    tokensAt(time) {
      const elapsedSeconds = (time - last) / 1000;
      return tokens + elapsedSeconds * refillPerSecond;
    },
  };
}
