import test from 'node:test';
import assert from 'node:assert/strict';
import { createPriorityEmitter } from '../src/emitter.js';

test('on delivers arguments and binds this to the emitter', () => {
  const emitter = createPriorityEmitter();
  const seen = [];
  function handler(...args) {
    seen.push({ self: this, args });
  }
  emitter.on('sum', handler);
  assert.equal(emitter.emit('sum', 2, 3), true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].self, emitter);
  assert.deepEqual(seen[0].args, [2, 3]);
});

test('same-priority listeners run in registration order', () => {
  const emitter = createPriorityEmitter();
  const calls = [];
  emitter.on('evt', () => calls.push('a'));
  emitter.on('evt', () => calls.push('b'), { priority: 0 });
  emitter.once('evt', () => calls.push('c'));
  assert.equal(emitter.emit('evt'), true);
  assert.deepEqual(calls, ['a', 'b', 'c']);
});

test('once only runs on the first emit', () => {
  const emitter = createPriorityEmitter();
  const calls = [];
  emitter.once('ready', (value) => calls.push(value));
  assert.equal(emitter.emit('ready', 1), true);
  assert.equal(emitter.emit('ready', 2), false);
  assert.deepEqual(calls, [1]);
});

test('higher priority runs first', () => {
  const emitter = createPriorityEmitter();
  const calls = [];
  emitter.on('evt', () => calls.push('low'));
  emitter.on('evt', () => calls.push('high'), { priority: 10 });
  emitter.on('evt', () => calls.push('mid'), { priority: 5 });
  assert.equal(emitter.emit('evt'), true);
  assert.deepEqual(calls, ['high', 'mid', 'low']);
});

test('returning false cancels later listeners for that emit', () => {
  const emitter = createPriorityEmitter();
  const calls = [];
  const block = () => {
    calls.push('block');
    return false;
  };
  emitter.on('evt', () => calls.push('first'));
  emitter.on('evt', block);
  emitter.on('evt', () => calls.push('after'));
  assert.equal(emitter.emit('evt'), false);
  assert.deepEqual(calls, ['first', 'block']);
  assert.equal(emitter.off('evt', block), true);
  assert.equal(emitter.emit('evt'), true);
  assert.deepEqual(calls, ['first', 'block', 'first', 'after']);
});

test('off removes a listener and returns whether anything was removed', () => {
  const emitter = createPriorityEmitter();
  let calls = 0;
  const count = () => {
    calls += 1;
  };
  emitter.on('tick', count, { priority: 2 });
  assert.equal(emitter.off('tick', count), true);
  assert.equal(emitter.off('tick', count), false);
  assert.equal(emitter.emit('tick'), false);
  assert.equal(calls, 0);
});
