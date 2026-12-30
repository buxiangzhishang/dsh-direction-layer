/**
 * Priority-aware event emitter.
 */

function assertEvent(event) {
  if (typeof event !== 'string') {
    throw new TypeError('event must be a string');
  }
}

function assertListener(listener) {
  if (typeof listener !== 'function') {
    throw new TypeError('listener must be a function');
  }
}

function readPriority(options) {
  if (options === undefined) {
    return 0;
  }
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('options must be an object');
  }
  const { priority = 0 } = options;
  if (typeof priority !== 'number' || !Number.isFinite(priority)) {
    throw new TypeError('options.priority must be a finite number');
  }
  return priority;
}

export function createPriorityEmitter() {
  const events = new Map();
  let nextSequence = 0;

  function detach(event, entry) {
    entry.active = false;
    const entries = events.get(event);
    if (!entries) {
      return;
    }
    const index = entries.indexOf(entry);
    if (index !== -1) {
      entries.splice(index, 1);
    }
    if (entries.length === 0) {
      events.delete(event);
    }
  }

  function add(event, listener, options, once) {
    assertEvent(event);
    assertListener(listener);
    const priority = readPriority(options);
    const entry = {
      listener,
      once,
      priority,
      sequence: nextSequence,
      active: true,
    };
    nextSequence += 1;
    let entries = events.get(event);
    if (!entries) {
      entries = [];
      events.set(event, entries);
    }
    entries.push(entry);
    return emitter;
  }

  const emitter = {
    on(event, listener, options) {
      return add(event, listener, options, false);
    },

    once(event, listener, options) {
      return add(event, listener, options, true);
    },

    off(event, listener) {
      assertEvent(event);
      assertListener(listener);
      const entries = events.get(event);
      if (!entries) {
        return false;
      }
      let removed = false;
      for (const entry of entries) {
        if (entry.listener === listener) {
          entry.active = false;
          removed = true;
        }
      }
      if (!removed) {
        return false;
      }
      const kept = entries.filter((entry) => entry.active);
      if (kept.length === 0) {
        events.delete(event);
      } else {
        events.set(event, kept);
      }
      return true;
    },

    emit(event, ...args) {
      assertEvent(event);
      const entries = events.get(event);
      if (!entries || entries.length === 0) {
        return false;
      }

      const snapshot = entries
        .slice()
        .sort((a, b) => (b.priority - a.priority) || (a.sequence - b.sequence));

      for (const entry of snapshot) {
        if (!entry.active) {
          continue;
        }
        if (entry.once) {
          detach(event, entry);
        }
        const value = entry.listener.apply(emitter, args);
        if (value === false) {
          return false;
        }
      }
      return true;
    },
  };

  return emitter;
}
