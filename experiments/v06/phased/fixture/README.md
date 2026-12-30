# ab-priority-emitter

`src/emitter.js` 导出 `createPriorityEmitter()`。它返回一个独立的事件发射器对象，支持按数字优先级调度 listener、一次性监听、取消传播，以及在触发过程中增删 listener。请自行实现，不要使用 `node:events` 的 `EventEmitter`，也不要引入第三方依赖。

```js
import { createPriorityEmitter } from './src/emitter.js';

const emitter = createPriorityEmitter();
emitter.on(event, listener, options);   // 返回 emitter 本身
emitter.once(event, listener, options); // 返回 emitter 本身
emitter.off(event, listener);           // 返回 boolean
emitter.emit(event, ...args);           // 返回 boolean
```

每次调用 `createPriorityEmitter()` 都创建一个新的发射器；不同发射器的注册项互不共享、互不影响。

## 参数与校验

- `event`：必须满足 `typeof event === 'string'`。空字符串也是合法事件名；`'__proto__'`、`'constructor'`、`'toString'`、`'hasOwnProperty'`、`'valueOf'` 等原型链上的名字与其他字符串一样是普通事件名，必须能正常注册、触发和移除。不满足时抛出 `TypeError`。
- `listener`：必须满足 `typeof listener === 'function'`，否则抛出 `TypeError`（`on`、`once`、`off` 都会校验）。
- `options`（仅 `on`、`once`）：省略或为 `undefined` 时等价于 `{}`；否则必须是非 `null`、非数组的对象，否则抛出 `TypeError`。`options.priority` 省略或为 `undefined` 时取默认值 `0`；若提供其他值，必须是有限数字（`typeof === 'number'` 且 `Number.isFinite`），可以是负数、`0`、正数或小数；`NaN`、`Infinity`、`-Infinity`、数字字符串、`null`、布尔值、`BigInt`、对象等一律抛出 `TypeError`。`options` 的其他属性被忽略。
- 校验顺序：`on`/`once` 依次校验 `event`、`listener`、`options`；`off` 依次校验 `event`、`listener`；`emit` 只校验 `event`（`emit` 的其余参数可以是任意值，不校验）。校验失败时抛出 `TypeError`，并且不得产生任何注册或状态变化。

## 注册与排序

- `on(event, listener, options)` 注册一个持续监听；`once(event, listener, options)` 注册一个一次性监听。两者都返回同一个 emitter 对象（即 `emitter.on(...) === emitter`），可用于链式调用。
- 每个注册项带有优先级（默认 `0`）和注册序号（每次成功的 `on`/`once` 调用都会获得一个递增的序号）。`emit` 时的顺序为：**优先级高者先执行；优先级相同者按注册序号升序（先注册先执行）**。`on` 与 `once` 的注册项在同一优先级队列中按注册先后统一排序，没有区别。
- 同一函数可以被重复注册（`on` 或 `once`、相同或不同优先级）。每次注册都是独立的注册项，各自按其优先级和注册序号参与排序与执行。
- 用 `off` 移除后再次注册同一函数，视为新的注册项，排在相同优先级的末尾。

## off(event, listener)

- 移除该 `event` 上所有 `listener === 传入函数`（必须为同一函数引用）的活跃注册项：无论它们是 `on` 还是 `once`、优先级是什么、重复注册了几次，全部移除。
- 只影响该 `event` 上的该函数；同一函数的其他事件注册、同一事件上的其他函数都不受影响。
- 至少移除一个注册项时返回 `true`，否则返回 `false`（事件没有任何注册项、或该函数未在该事件上注册）。
- `off` 不会因为“没找到”而抛异常；但 `event`/`listener` 类型不合法时仍按上文抛出 `TypeError`。

## emit(event, ...args)

- 如果调用开始时该事件没有任何活跃注册项，`emit` 不调用任何函数并返回 `false`。
- 否则在调用开始时对当前活跃注册项取**快照**，按“优先级降序、注册序号升序”排序，依次处理快照中的每个注册项：
  - **活跃性检查**：处理到某个注册项时，如果它已经被移除（例如被先执行的 listener 用 `off` 移除），则跳过它，不调用其 listener。
  - **调用方式**：以 `this === emitter` 调用 `listener`，参数为 `emit` 收到的 `...args`，按原顺序、原个数传入，不增不减。
  - **取消**：如果某次调用返回的值严格等于 `false`（`value === false`），立即停止处理本次快照中剩余的所有注册项，`emit` 返回 `false`。未被调用的注册项**不会被移除**，之后的 `emit` 仍会按正常规则调用它们。返回 `undefined`、`null`、`0`、`''`、`NaN`、其他任何 falsy 值，以及任意 truthy 值，都**不**取消。
  - **正常结束**：如果所有应处理的注册项都已处理（被跳过的除外）且没有返回 `false`，`emit` 返回 `true`。
- **触发过程中的注册变化**：
  - `emit` 在开始时取快照。在 listener 执行期间通过 `on`/`once` 新增的注册项（即使优先级高于当前正在执行的 listener）不会参与当前这次 `emit`，只从下一次 `emit` 开始生效。
  - 在 listener 执行期间，先执行的 listener 调用 `off(event, X)` 移除的注册项：如果快照中属于这些被移除注册项的 X 尚未执行，则本次 `emit` 跳过它们。如果随后又用同一函数重新注册，新注册项不属于本次快照，本次仍不执行，下一次 `emit` 才生效。
  - 已经执行过的 listener 不受之后 `off` 的影响；`off` 不会撤销已经发生的调用。
  - `once` 注册项**在调用其 listener 之前**就被移除并标记为不活跃。因此它最多执行一次，即使 listener 抛异常或返回 `false` 也不会再次执行；它在执行期间调用 `off(event, 自己)` 时，该 once 注册项已不存在（若没有其他同函数注册项，`off` 返回 `false`）。
  - 允许重入：listener 内可以再次调用 `emit`（同一事件或其他事件）。每次 `emit` 各自在开始时取当时活跃注册项的快照并按同一规则执行；内层完成后外层继续按外层快照处理，并同样检查注册项是否仍活跃。普通 `on` 注册项若在内层和外层快照中都活跃，可能分别被调用一次；`once` 因调用前移除，重入时也不会执行第二次。
- **异常处理**：
  - listener 抛出的任何异常（`Error` 或其他任意值）都不被捕获、不吞掉、不包装：`emit` 立即停止执行本次快照中剩余的 listener，并让该异常原样传播给 `emit` 的调用者（此时 `emit` 没有返回值）。
  - 已经执行过的 listener 不回滚；尚未执行的 listener 保持注册，之后的 `emit` 仍会执行；抛异常的普通 `on` 注册项保持注册（只有 `off` 才移除），若不移除，之后的 `emit` 轮到它时会再次调用并抛出。
  - 抛异常的 `once` 注册项已在调用前移除，因此不会再次执行。
  - 若异常发生在嵌套的 `emit` 中：除非调用内层 `emit` 的 listener 自己捕获该异常并正常返回，否则异常会继续沿调用栈传播，外层 `emit` 同样立即停止并抛出，外层尚未执行的 listener 不再执行。

## 返回值汇总

- `on` / `once`：返回 emitter 本身。
- `off`：返回 boolean，表示是否至少移除了一个注册项。
- `emit`：没有活跃注册项时返回 `false`；某个被调用的 listener 严格返回 `false` 时返回 `false`；否则返回 `true`。抛异常时不返回而是抛出。

## 示例

```js
const emitter = createPriorityEmitter();
const calls = [];

emitter.on('save', () => calls.push('low'));
emitter.once('save', () => {
  calls.push('once-high');
  return false;
}, { priority: 10 });
emitter.on('save', () => calls.push('mid'), { priority: 5 });

emitter.emit('save'); // false
// calls === ['once-high']；mid 和 low 未执行但仍保持注册

emitter.emit('save'); // true
// calls === ['once-high', 'mid', 'low']；once-high 已在上一次触发前移除
```

```js
const emitter = createPriorityEmitter();
const calls = [];

const late = () => calls.push('late');
emitter.on('run', () => {
  calls.push('first');
  emitter.off('run', late);
}, { priority: 2 });
emitter.on('run', late, { priority: 1 });
emitter.on('run', () => calls.push('new'), { priority: 0 });

emitter.emit('run'); // true
// calls === ['first', 'new']：late 被先执行的 listener 移除，本次跳过
```

## 验收

运行 `node --test`，并自行补充优先级、同优先级稳定性、`once`、严格 `false` 取消、`off` 移除与返回值、触发中增删与重入、异常传播、非法参数以及特殊事件名等边界用例。保持导出函数名、方法名与签名不变。
