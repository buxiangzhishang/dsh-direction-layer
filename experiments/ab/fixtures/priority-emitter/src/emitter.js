/**
 * Priority-aware event emitter.
 */

function validateArguments(event, listener, options) {
  if (typeof event !== 'string') {
    throw new TypeError('event must be a string');
  }
  if (typeof listener !== 'function') {
    throw new TypeError('listener must be a function');
  }
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('options must be an object');
  }
}

export function createPriorityEmitter() {
  const listeners = {};

  const emitter = {
    on(event, listener, options = {}) {
      validateArguments(event, listener, options);
      if (!listeners[event]) {
        listeners[event] = [];
      }
      listeners[event].push({ listener, once: false });
      return emitter;
    },

    once(event, listener, options = {}) {
      validateArguments(event, listener, options);
      if (!listeners[event]) {
        listeners[event] = [];
      }
      listeners[event].push({ listener, once: true });
      return emitter;
    },

    off(event, listener) {
      if (typeof event !== 'string') {
        throw new TypeError('event must be a string');
      }
      if (typeof listener !== 'function') {
        throw new TypeError('listener must be a function');
      }
      const entries = listeners[event];
      if (!entries) {
        return false;
      }
      const index = entries.findIndex((entry) => entry.listener === listener);
      if (index === -1) {
        return false;
      }
      entries.splice(index, 1);
      return true;
    },

    emit(event, ...args) {
      if (typeof event !== 'string') {
        throw new TypeError('event must be a string');
      }
      const entries = listeners[event];
      if (!entries || entries.length === 0) {
        return false;
      }

      let result = true;
      for (const entry of entries.slice()) {
        if (entry.once) {
          const index = entries.indexOf(entry);
          if (index !== -1) {
            entries.splice(index, 1);
          }
        }
        const value = entry.listener.apply(emitter, args);
        if (value === false) {
          result = false;
          break;
        }
      }
      return result;
    },
  };

  return emitter;
}
