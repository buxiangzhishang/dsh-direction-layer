import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = process.argv[2] || process.env.AB_REPO;
if (!repo) throw new Error('missing repo path');
const mod = await import(`${pathToFileURL(join(repo, 'src/emitter.js')).href}?t=${Date.now()}`);
const createPriorityEmitter = mod.createPriorityEmitter;

const cases = [];
const check = (name, fn) => cases.push({ name, fn });

function expectTypeError(fn, label) {
  assert.throws(fn, (error) => error instanceof TypeError, `${label}: expected TypeError`);
}

check('priority orders listeners from high to low', () => {
  const e = createPriorityEmitter();
  const calls = [];
  e.on('e', () => calls.push('p0'));
  e.on('e', () => calls.push('p5-first'), { priority: 5 });
  e.on('e', () => calls.push('p-1'), { priority: -1 });
  e.on('e', () => calls.push('p10'), { priority: 10 });
  e.on('e', () => calls.push('p5-second'), { priority: 5 });
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['p10', 'p5-first', 'p5-second', 'p0', 'p-1']);
});

check('default priority is 0 and ties keep registration order across on and once', () => {
  const e = createPriorityEmitter();
  const calls = [];
  e.on('e', () => calls.push('a-default'));
  e.once('e', () => calls.push('b-once-zero'), { priority: 0 });
  e.on('e', () => calls.push('c-one'), { priority: 1 });
  e.on('e', () => calls.push('d-zero'), { priority: 0 });
  e.on('e', () => calls.push('e-negative'), { priority: -0.5 });
  e.on('e', () => calls.push('f-undefined'), { priority: undefined });
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['c-one', 'a-default', 'b-once-zero', 'd-zero', 'f-undefined', 'e-negative']);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, [
    'c-one', 'a-default', 'b-once-zero', 'd-zero', 'f-undefined', 'e-negative',
    'c-one', 'a-default', 'd-zero', 'f-undefined', 'e-negative',
  ]);
});

check('negative and fractional priorities sort numerically', () => {
  const e = createPriorityEmitter();
  const calls = [];
  e.on('e', () => calls.push('0.5'), { priority: 0.5 });
  e.on('e', () => calls.push('-2'), { priority: -2 });
  e.on('e', () => calls.push('0.25'), { priority: 0.25 });
  e.on('e', () => calls.push('-2.5'), { priority: -2.5 });
  e.on('e', () => calls.push('3.5'), { priority: 3.5 });
  e.on('e', () => calls.push('-1'), { priority: -1 });
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['3.5', '0.5', '0.25', '-1', '-2', '-2.5']);
});

check('once listeners run at their priority position and only once', () => {
  const e = createPriorityEmitter();
  const calls = [];
  e.on('e', () => calls.push('low'), { priority: 1 });
  e.once('e', () => calls.push('once-high'), { priority: 5 });
  e.on('e', () => calls.push('top'), { priority: 10 });
  e.once('e', () => calls.push('once-low'), { priority: -5 });
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['top', 'once-high', 'low', 'once-low']);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['top', 'once-high', 'low', 'once-low', 'top', 'low']);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['top', 'once-high', 'low', 'once-low', 'top', 'low', 'top', 'low']);
});

check('same-priority order follows registration, and re-registration after off goes last', () => {
  const e = createPriorityEmitter();
  const calls = [];
  const a = () => calls.push('a');
  const b = () => calls.push('b');
  const c = () => calls.push('c');
  e.on('e', a, { priority: 1 });
  e.once('e', b, { priority: 1 });
  e.on('e', c, { priority: 1 });
  assert.equal(e.off('e', a), true);
  e.on('e', a, { priority: 1 });
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['b', 'c', 'a']);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['b', 'c', 'a', 'c', 'a']);
});

check('off removes every duplicate registration of the same function', () => {
  const e = createPriorityEmitter();
  const calls = [];
  const fn = () => calls.push('fn');
  const other = () => calls.push('other');
  e.on('e', fn, { priority: 5 });
  e.on('e', fn, { priority: 1 });
  e.on('e', other, { priority: 2 });
  e.on('e', fn, { priority: 3 });
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['fn', 'fn', 'other', 'fn']);
  assert.equal(e.off('e', fn), true);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['fn', 'fn', 'other', 'fn', 'other']);
  assert.equal(e.off('e', fn), false);
  assert.equal(e.off('e', other), true);
  assert.equal(e.emit('e'), false);
});

check('off only removes from the named event', () => {
  const e = createPriorityEmitter();
  const calls = [];
  const fn = () => calls.push('fn');
  const other = () => calls.push('other');
  e.on('a', fn, { priority: 2 });
  e.on('b', fn, { priority: 2 });
  e.on('a', other, { priority: 1 });
  assert.equal(e.off('a', fn), true);
  assert.equal(e.emit('a'), true);
  assert.deepEqual(calls, ['other']);
  assert.equal(e.emit('b'), true);
  assert.deepEqual(calls, ['other', 'fn']);
  assert.equal(e.off('a', () => {}), false);
  assert.equal(e.off('missing', fn), false);
  assert.equal(e.emit('a'), true);
  assert.deepEqual(calls, ['other', 'fn', 'other']);
});

check('off during emit prevents a not-yet-invoked listener from running', () => {
  const e = createPriorityEmitter();
  const calls = [];
  let removed;
  const late = () => calls.push('late');
  e.on('e', () => {
    calls.push('remover');
    removed = e.off('e', late);
  }, { priority: 3 });
  e.on('e', () => calls.push('middle'), { priority: 2 });
  e.on('e', late, { priority: 1 });
  assert.equal(e.emit('e'), true);
  assert.equal(removed, true);
  assert.deepEqual(calls, ['remover', 'middle']);
  assert.equal(e.emit('e'), true);
  assert.equal(removed, false);
  assert.deepEqual(calls, ['remover', 'middle', 'remover', 'middle']);
});

check('off then re-registering the same function during emit affects only the next emit', () => {
  const e = createPriorityEmitter();
  const calls = [];
  const offResults = [];
  let reRegistered = false;
  const target = () => calls.push('target');
  const remover = () => {
    calls.push('remover');
    offResults.push(e.off('e', target));
    if (!reRegistered) {
      reRegistered = true;
      e.on('e', target, { priority: 100 });
    }
  };
  e.on('e', remover, { priority: 10 });
  e.on('e', target, { priority: 5 });
  e.on('e', target, { priority: 1 });

  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['remover']);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['remover', 'target', 'remover']);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['remover', 'target', 'remover', 'remover']);
  assert.deepEqual(offResults, [true, true, false]);
});

check('listeners added during emit wait until the next emit', () => {
  const e = createPriorityEmitter();
  const calls = [];
  let added = false;
  const adder = () => {
    calls.push('A');
    if (!added) {
      added = true;
      e.on('e', () => calls.push('D'), { priority: 100 });
      e.once('e', () => calls.push('E'), { priority: 100 });
      e.on('e', () => calls.push('F'));
    }
  };
  e.on('e', adder, { priority: 5 });
  e.on('e', () => calls.push('B'), { priority: 1 });

  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['A', 'B']);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['A', 'B', 'D', 'E', 'A', 'B', 'F']);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['A', 'B', 'D', 'E', 'A', 'B', 'F', 'D', 'A', 'B', 'F']);
});

check('listener exception propagates, stops the remaining listeners and keeps registrations', () => {
  const e = createPriorityEmitter();
  const calls = [];
  const boom = new Error('boom');
  const failing = () => {
    calls.push('failing');
    throw boom;
  };
  e.on('e', failing, { priority: 3 });
  e.on('e', () => calls.push('second'), { priority: 2 });
  e.on('e', () => calls.push('third'), { priority: 1 });

  assert.throws(() => e.emit('e'), (error) => error === boom);
  assert.deepEqual(calls, ['failing']);
  assert.throws(() => e.emit('e'), (error) => error === boom);
  assert.deepEqual(calls, ['failing', 'failing']);
  assert.equal(e.off('e', failing), true);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['failing', 'failing', 'second', 'third']);
});

check('a once listener that throws is removed before invocation and the thrown value propagates', () => {
  const e = createPriorityEmitter();
  const calls = [];
  let onceCalls = 0;
  e.once('e', () => {
    onceCalls += 1;
    calls.push('once');
    throw 'once-boom';
  }, { priority: 5 });
  e.on('e', () => calls.push('after'), { priority: 1 });

  let caught;
  try {
    e.emit('e');
  } catch (error) {
    caught = error;
  }
  assert.equal(caught, 'once-boom');
  assert.equal(onceCalls, 1);
  assert.deepEqual(calls, ['once']);

  assert.equal(e.emit('e'), true);
  assert.equal(onceCalls, 1);
  assert.deepEqual(calls, ['once', 'after']);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['once', 'after', 'after']);
});

check('only a strict false return value cancels', () => {
  const e = createPriorityEmitter();
  const calls = [];
  const values = [undefined, null, 0, '', NaN, true, 1, 'false', {}, []];
  values.forEach((value, index) => {
    e.on('e', () => {
      calls.push(index);
      return value;
    }, { priority: values.length - index });
  });
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

check('false stops the emit, returns false and leaves the remaining listeners registered', () => {
  const e = createPriorityEmitter();
  const calls = [];
  const blocker = () => {
    calls.push('B');
    return false;
  };
  e.on('e', () => calls.push('A'), { priority: 5 });
  e.on('e', blocker, { priority: 4 });
  e.on('e', () => calls.push('C'), { priority: 3 });
  e.once('e', () => calls.push('D'), { priority: 2 });

  assert.equal(e.emit('e'), false);
  assert.deepEqual(calls, ['A', 'B']);
  assert.equal(e.emit('e'), false);
  assert.deepEqual(calls, ['A', 'B', 'A', 'B']);
  assert.equal(e.off('e', blocker), true);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['A', 'B', 'A', 'B', 'A', 'C', 'D']);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['A', 'B', 'A', 'B', 'A', 'C', 'D', 'A', 'C']);
});

check('a once listener returning false is consumed and cancels that emit only', () => {
  const e = createPriorityEmitter();
  const calls = [];
  let blockerCalls = 0;
  e.once('e', () => {
    blockerCalls += 1;
    calls.push('P');
    return false;
  }, { priority: 5 });
  e.on('e', () => calls.push('Q'), { priority: 1 });

  assert.equal(e.emit('e'), false);
  assert.deepEqual(calls, ['P']);
  assert.equal(blockerCalls, 1);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['P', 'Q']);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['P', 'Q', 'Q']);
});

check('emit returns false when the event has no active listeners', () => {
  const e = createPriorityEmitter();
  assert.equal(e.emit('none'), false);
  const fn = () => {};
  e.on('x', fn);
  assert.equal(e.off('x', fn), true);
  assert.equal(e.emit('x'), false);
  assert.equal(e.emit('none'), false);
  assert.equal(e.emit('__proto__'), false);
});

check('emit forwards arguments unchanged and binds this to the emitter', () => {
  const e = createPriorityEmitter();
  const seen = [];
  function collect(...args) {
    seen.push({ self: this, args });
  }
  e.on('e', collect, { priority: 1 });
  e.on('e', collect, { priority: 2 });
  assert.equal(e.emit('e'), true);
  assert.equal(e.emit('e', undefined, null, 0, false, 'x'), true);
  assert.equal(seen.length, 4);
  for (const entry of seen) assert.equal(entry.self, e);
  assert.deepEqual(seen[0].args, []);
  assert.deepEqual(seen[1].args, []);
  assert.deepEqual(seen[2].args, [undefined, null, 0, false, 'x']);
  assert.deepEqual(seen[3].args, [undefined, null, 0, false, 'x']);
  assert.equal(seen[2].args.length, 5);
});

check('reentrant emit takes a fresh snapshot and once still runs only once', () => {
  const e = createPriorityEmitter();
  const calls = [];
  let depth = 0;
  e.once('r', () => calls.push('once'), { priority: 10 });
  e.on('r', () => {
    calls.push('regular');
    if (depth === 0) {
      depth = 1;
      calls.push(`nested:${e.emit('r')}`);
    }
  }, { priority: 1 });

  assert.equal(e.emit('r'), true);
  assert.deepEqual(calls, ['once', 'regular', 'regular', 'nested:true']);
  assert.equal(depth, 1);
});

check('nested emit completes before the outer emit continues', () => {
  const e = createPriorityEmitter();
  const calls = [];
  let nested = false;
  e.on('r', () => {
    calls.push('high');
    if (!nested) {
      nested = true;
      calls.push(`inner:${e.emit('r')}`);
    }
  }, { priority: 10 });
  e.on('r', () => calls.push('low'), { priority: 1 });
  assert.equal(e.emit('r'), true);
  assert.deepEqual(calls, ['high', 'high', 'low', 'inner:true', 'low']);
});

check('invalid event names and listeners throw TypeError', () => {
  const e = createPriorityEmitter();
  const fn = () => {};
  for (const bad of [null, undefined, 1, true, {}, [], Symbol('e')]) {
    expectTypeError(() => e.on(bad, fn), `on event ${String(bad)}`);
    expectTypeError(() => e.once(bad, fn), `once event ${String(bad)}`);
    expectTypeError(() => e.off(bad, fn), `off event ${String(bad)}`);
    expectTypeError(() => e.emit(bad), `emit event ${String(bad)}`);
  }
  for (const bad of [null, undefined, 'fn', 1, true, {}]) {
    expectTypeError(() => e.on('e', bad), `on listener ${String(bad)}`);
    expectTypeError(() => e.once('e', bad), `once listener ${String(bad)}`);
    expectTypeError(() => e.off('e', bad), `off listener ${String(bad)}`);
  }
  assert.equal(e.emit('e'), false);
  assert.equal(e.off('e', fn), false);
  assert.equal(e.emit('e'), false);
});

check('invalid options and priorities throw TypeError without registering', () => {
  const e = createPriorityEmitter();
  const calls = [];
  const fn = () => calls.push('called');
  for (const bad of [null, [], 'x', 1, true, () => {}]) {
    expectTypeError(() => e.on('e', fn, bad), `on options ${String(bad)}`);
    expectTypeError(() => e.once('e', fn, bad), `once options ${String(bad)}`);
  }
  for (const bad of [NaN, Infinity, -Infinity, '1', null, true, 1n, {}]) {
    expectTypeError(() => e.on('e', fn, { priority: bad }), `on priority ${String(bad)}`);
    expectTypeError(() => e.once('e', fn, { priority: bad }), `once priority ${String(bad)}`);
  }
  assert.equal(e.emit('e'), false);
  assert.deepEqual(calls, []);
  e.on('e', fn, { priority: -0 });
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['called']);
  e.once('e', fn, { priority: 2 });
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['called', 'called', 'called']);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['called', 'called', 'called', 'called']);
});

check('prototype-chain names and empty string are ordinary event names', () => {
  const e = createPriorityEmitter();
  const events = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', ''];
  const calls = [];
  for (const event of events) {
    e.on(event, () => calls.push(`on:${event}`), { priority: 1 });
    e.once(event, () => calls.push(`once:${event}`), { priority: 5 });
  }
  const first = [];
  for (const event of events) first.push(`once:${event}`, `on:${event}`);
  for (const event of events) assert.equal(e.emit(event), true, `emit ${JSON.stringify(event)}`);
  assert.deepEqual(calls, first);
  for (const event of events) assert.equal(e.emit(event), true, `second emit ${JSON.stringify(event)}`);
  assert.deepEqual(calls, [...first, ...events.map((event) => `on:${event}`)]);
  assert.equal(e.off('__proto__', () => {}), false);
  assert.equal(e.emit('never-registered'), false);
});

check('emitters created by separate calls do not share listeners', () => {
  const a = createPriorityEmitter();
  const b = createPriorityEmitter();
  const calls = [];
  const fn = () => calls.push('a');
  const fn2 = () => calls.push('b');
  a.on('e', fn, { priority: 1 });
  assert.equal(b.emit('e'), false);
  b.on('e', fn2, { priority: 1 });
  assert.equal(a.emit('e'), true);
  assert.deepEqual(calls, ['a']);
  assert.equal(b.emit('e'), true);
  assert.deepEqual(calls, ['a', 'b']);
  assert.equal(a.off('e', fn), true);
  assert.equal(a.emit('e'), false);
  assert.equal(b.emit('e'), true);
  assert.deepEqual(calls, ['a', 'b', 'b']);
});

check('on and once return the emitter itself for chaining', () => {
  const e = createPriorityEmitter();
  const calls = [];
  const returned = e
    .on('e', () => calls.push('low'))
    .once('e', () => calls.push('high'), { priority: 5 })
    .on('e', () => calls.push('mid'), { priority: 1 });
  assert.equal(returned, e);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['high', 'mid', 'low']);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['high', 'mid', 'low', 'mid', 'low']);
});

check('an on listener can remove itself during emit without stopping later listeners', () => {
  const e = createPriorityEmitter();
  const calls = [];
  let offResult;
  const self = () => {
    calls.push('self');
    offResult = e.off('e', self);
  };
  e.on('e', self, { priority: 2 });
  e.on('e', () => calls.push('other'), { priority: 1 });
  assert.equal(e.emit('e'), true);
  assert.equal(offResult, true);
  assert.deepEqual(calls, ['self', 'other']);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['self', 'other', 'other']);
});

check('a once listener is already removed when it runs, so off on itself returns false', () => {
  const e = createPriorityEmitter();
  const calls = [];
  let offResult;
  const onceFn = () => {
    calls.push('once');
    offResult = e.off('e', onceFn);
  };
  e.once('e', onceFn, { priority: 5 });
  e.on('e', () => calls.push('regular'), { priority: 1 });
  assert.equal(e.emit('e'), true);
  assert.equal(offResult, false);
  assert.deepEqual(calls, ['once', 'regular']);
});

check('off removes both on and once registrations of the same function', () => {
  const e = createPriorityEmitter();
  const calls = [];
  const shared = () => calls.push('shared');
  e.on('e', shared, { priority: 1 });
  e.once('e', shared, { priority: 5 });
  assert.equal(e.off('e', shared), true);
  assert.equal(e.emit('e'), false);
  assert.equal(e.off('e', shared), false);
  assert.deepEqual(calls, []);
});

check('a once listener removed by off before emit never runs', () => {
  const e = createPriorityEmitter();
  const calls = [];
  const onceFn = () => calls.push('once');
  e.once('e', onceFn, { priority: 5 });
  e.on('e', () => calls.push('regular'), { priority: 1 });
  assert.equal(e.off('e', onceFn), true);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['regular']);
  assert.equal(e.off('e', onceFn), false);
  assert.equal(e.emit('e'), true);
  assert.deepEqual(calls, ['regular', 'regular']);
});

let passed = 0;
const details = [];
for (const testCase of cases) {
  try {
    assert.equal(typeof createPriorityEmitter, 'function', 'createPriorityEmitter must be exported as a function');
    testCase.fn();
    passed += 1;
    details.push({ name: testCase.name, ok: true });
  } catch (error) {
    details.push({ name: testCase.name, ok: false, error: String(error?.message || error).slice(0, 300) });
  }
}
const result = { task: 'priority-emitter', passed, total: cases.length, ok: passed === cases.length, details };
console.log(JSON.stringify(result));
process.exitCode = result.ok ? 0 : 1;
