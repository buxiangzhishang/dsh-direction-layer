# ab-token-bucket

`src/token-bucket.js` 导出 `createTokenBucket(options)`，创建一个带可注入时钟的令牌桶。不要引入第三方依赖，保持导出函数名与签名不变。

## 1. API 与参数

```js
const bucket = createTokenBucket({ capacity, refillPerSecond, now });
bucket.tryTake(tokens = 1); // 返回 boolean
bucket.tokensAt(time);      // 返回 number
```

`options` 必须是对象（非 `null`、非数组；函数不是对象配置），其中：

- `capacity`：有限 `number`，且 `> 0`。令牌桶容量上限；允许小数，不要求是整数。
- `refillPerSecond`：有限 `number`，且 `>= 0`。每秒补充的令牌数；`0` 表示不补充。
- `now`：函数，以无参数方式调用，返回一个有限 `number`，表示毫秒时间戳（可任意为有限正数、负数或 0）。构造时调用一次取得初始时间；之后每次合法的 `tryTake` 调用恰好再调用一次。`tokensAt` 从不调用 `now`。额外字段忽略。

时间单位是**毫秒**，补充速率单位是**令牌/秒**，因此经过 `elapsedMs` 毫秒补充 `(elapsedMs / 1000) * refillPerSecond` 个令牌。

所有非法参数都必须抛出 `RangeError`（`instanceof RangeError`），包括但不限于：

- 未传 `options`、`options` 为 `null`/数组/原始值，或 `now` 不是函数；
- `capacity` 不是有限 `number`，或 `<= 0`；
- `refillPerSecond` 不是有限 `number`，或 `< 0`；
- 构造时或 `tryTake` 调用时 `now()` 的返回值不是有限 `number`（如 `NaN`、`Infinity`、字符串、`null`、`undefined`）；
- `tokens` 不是有限 `number`，或 `<= 0`，或 `> capacity`（详见第 3 节）；
- `tokensAt` 的 `time` 不是有限 `number`，或早于内部最近一次成功结算的时刻（时间回退，详见第 4 节）；
- `tryTake` 读取到的 `now()` 时间早于内部最近一次成功结算的时刻。

任何抛错的调用都不得改变桶的内部状态（令牌余额与结算时刻都保持不变）；不能以返回 `false` 代替抛错。`now` 自身主动抛出的异常不在此校验范围内，可原样传播。

## 2. 状态与 `tokensAt(time)`

桶内部维护两个量：`tokens`（在 `last` 时刻的令牌余额）和 `last`（最近一次**成功扣减**的结算时刻）。构造过程：

1. 调用一次 `now()` 并校验，记结果为 `t0`。
2. 初始状态为 `tokens = capacity`、`last = t0`，即创建时桶是满的。

`tokensAt(time)` 是**只读查询**：

- 校验 `time` 是有限 `number`；若 `time < last`，抛 `RangeError`。
- 返回 `Math.min(capacity, tokens + ((time - last) / 1000) * refillPerSecond)`。
- 不得消耗令牌，不得改变 `tokens` 或 `last`，不得调用 `now()`，不得因为查询时间在未来而推进结算时刻；同一 `time` 重复查询必须得到相同结果。时间回退的判断始终针对 `last`（最近一次成功结算时刻），而不是针对之前查询过的时间。
- 返回值不四舍五入到固定小数位；结果不超过 `capacity`，且不会为负。

## 3. `tryTake(tokens = 1)`

参数处理与校验：

- 省略参数或显式传 `undefined` 时使用默认值 `tokens = 1`；`null` 不触发默认值，属于非法参数。
- `tokens` 必须是有限 `number`，满足 `0 < tokens <= capacity`；否则抛 `RangeError`（包括 `0`、负数、`NaN`、`±Infinity`、字符串、`null`、对象、以及超过容量的请求）。注意：当 `capacity < 1` 时，无参 `tryTake()` 的默认请求 `1` 超过容量，必须抛 `RangeError`。
- 请求量**大于容量**属于非法参数并抛 `RangeError`，不是返回 `false`；请求量**等于容量**合法，余额足够时应成功。

执行步骤（全部条件满足才扣减）：

1. 校验 `tokens`。
2. 调用一次 `now()` 得到当前时间 `t`，校验其为有限 `number`；若 `t < last`，抛 `RangeError`。本次调用及其后的内部检查抛错时，`tokens` 与 `last` 均保持不变。
3. 计算当前可用量：`available = Math.min(capacity, tokens + ((t - last) / 1000) * refillPerSecond)`。补充后的余额不得超过 `capacity`。
4. 令 `EPS = 1e-9`。若 `available + EPS < tokens`，返回 `false`；此时 `tokens` 与 `last` **都不更新**（不消耗、不推进结算时刻）。
5. 否则扣减：`remaining = available - tokens`；若 `remaining <= EPS`，把 `remaining` 归零以消除二进制浮点残差。令 `tokens = remaining`、`last = t`，返回 `true`。

返回值必须是布尔值 `true` 或 `false`。

浮点容差说明：

- `EPS = 1e-9` 只用于“余额是否足够”的判断（`available + EPS >= tokens` 视为足够）以及成功后把 `EPS` 以内的余额归零，避免如 `1 - 0.3 - 0.4` 得到 `0.29999999999999993` 导致后续 `tryTake(0.3)` 被误判为余额不足。
- 除此之外不要额外四舍五入或量化令牌数；`tokensAt` 的结果和扣减后的余额允许带有正常浮点误差（与数学值相差不超过 `1e-9` 量级）。

成功扣减后，`last` 更新为本次读取到的 `t`。失败的 `tryTake` 不推进 `last`，因此之后仍可查询或操作那些“早于这次失败尝试、但不早于 `last`”的时间。

## 4. 时间回退

桶的时间线必须单调不减：

- `tokensAt(time)` 中 `time < last` 时抛 `RangeError`，状态不变。
- `tryTake` 读取到的 `now()` 返回值 `< last` 时抛 `RangeError`，状态不变。
- `time === last`（或 `now() === last`）是合法的，表示经过 0 毫秒。
- 回退判断只以 `last`（最近一次成功扣减的时刻）为基准；`tokensAt` 的只读查询和失败的 `tryTake` 都不改变 `last`。一旦某次成功扣减把 `last` 推进到更晚的时间，之后任何早于该时刻的时间都必须抛 `RangeError`，直到没有更晚的成功扣减。

## 5. 其他约束

- 不修改传入的 `options` 对象、其属性或 `now` 函数；传入被 `Object.freeze` 冻结的 `options` 也必须正常工作。
- 不依赖真实系统时钟（如 `Date.now()`）或模块级共享可变状态；所有时间只能来自注入的 `now` 和 `tokensAt(time)` 的参数。
- 由同一份 `options` 创建的多个桶实例必须相互独立，一个实例的成功/失败/查询不影响另一个实例。
- 上述所有校验与状态规则同样适用于多个实例交错调用的场景。

## 验收

运行 `node --test`，并自行补充边界用例验证（容量上限、毫秒级补充、默认参数、浮点容差、时间回退、失败扣减不改状态、时钟调用次数、实例隔离等）。保持导出函数名与签名不变。
