# ab-interval-merge

`src/intervals.js` 提供闭区间的合并与求交工具，导出两个函数：

```js
import { mergeIntervals, intersectIntervals } from './src/intervals.js';

mergeIntervals(intervals, options = {}); // 返回新的区间数组
intersectIntervals(a, b);                // 返回新的区间数组
```

区间用二元数组 `[start, end]` 表示，是一个**闭区间**（包含两个端点）。`start` 和 `end` 都必须是有限数字，且 `start <= end`。`[x, x]` 是合法的单点区间。返回值中的区间也都是 `[start, end]` 形式的二元数组。

## mergeIntervals(intervals, options = {})

合并 `intervals` 中重叠或首尾相接的闭区间，返回按 `start` 升序排列的新数组。具体规则如下（下文的 `adjacent` 指 `options.adjacent`）：

- 先在不修改输入的前提下，把区间按 `start` 升序排序；`start` 相同时按 `end` 升序排序（较小者在前）。
- 依次扫描排序后的区间，维护当前正在合并的区间 `current = [currentStart, currentEnd]`（初始为第一个区间）：
  - `adjacent` 为 `true`（默认）：对下一个区间 `[start, end]`，当且仅当 `start <= currentEnd` 时并入当前区间，令 `currentEnd = Math.max(currentEnd, end)`；否则把 `current` 放入结果，并以该区间开始新的 `current`。
  - `adjacent` 为 `false`：对下一个区间 `[start, end]`，当且仅当 `start < currentEnd` 时并入当前区间，令 `currentEnd = Math.max(currentEnd, end)`；否则把 `current` 放入结果，并以该区间开始新的 `current`（`start === currentEnd` 视为首尾相接，不合并）。
- 扫描结束后把最后一个 `current` 放入结果。空数组返回 `[]`；结果按 `start` 升序。
- 输入不要求有序；任意顺序的输入都必须得到同样的结果。

`adjacent: true`（默认）的示例：

- `[[1, 2], [2, 3]]` → `[[1, 3]]`（重叠与首尾相接都合并）
- `[[1, 4], [2, 3]]` → `[[1, 4]]`（被完全包含的区间不缩短 `end`）
- `[[1, 2], [3, 4]]` → `[[1, 2], [3, 4]]`（中间有严格间隙，不合并）

`adjacent: false` 的示例：

- `[[1, 2], [2, 3]]` → `[[1, 2], [2, 3]]`（首尾相接不合并）
- `[[1, 3], [2, 4], [5, 6]]` → `[[1, 4], [5, 6]]`（`[1, 3]` 与 `[2, 4]` 重叠；`[5, 6]` 与 `[1, 4]` 之间有间隙）
- `[[1, 2], [2, 3], [2.5, 4]]` → `[[1, 2], [2, 4]]`（`[2, 3]` 与 `[2.5, 4]` 重叠；`[1, 2]` 与它们只在端点 2 相接）
- `[[1, 2], [2, 2], [2, 3]]` → `[[1, 2], [2, 2], [2, 3]]`（排序后 `[2, 2]` 在 `[2, 3]` 之前；每一步都只有 `start === currentEnd`，不合并）
- `[[-7, 7], [0, 0]]` → `[[-7, 7]]`（单点的 `start` 严格小于当前 `currentEnd`，并入当前区间）
- `[[1, 2], [1, 1]]` → `[[1, 1], [1, 2]]`（同 `start` 时 `[1, 1]` 先排；`[1, 2]` 的 `start === currentEnd`，不合并）

其他性质：

- 默认规则下，相同或重复的区间（包括重复的单点区间）合并为一个，返回结果中相邻两项之间必有严格间隙（前一项的 `end <` 后一项的 `start`）。
- `adjacent: false` 时，两个相同的单点区间（如 `[[1, 1], [1, 1]]`）不会合并（`1 < 1` 不成立）；返回结果中相邻两项只保证不存在严格重叠（前一项的 `end <=` 后一项的 `start`）。
- 单点区间、负数、零、小数坐标都按普通有限数字处理，不做取整。
- 不修改传入的 `intervals` 数组及其中的任何区间；返回值中的每个区间都是新数组。修改返回值（包括其中的区间）不得影响输入，反之亦然。允许输入中的多个位置引用同一个区间数组，结果中它们仍按独立区间处理。
- `options` 只有 `adjacent` 一个属性会被读取，其他属性忽略。`options.adjacent` 为 `undefined` 时按默认值 `true` 处理。

### 校验与错误（mergeIntervals）

按以下顺序校验；任一项不满足就抛出对应错误，并且不修改输入：

1. `intervals` 不是数组 → 抛出 `TypeError`。
2. 按索引从小到大完整检查 `intervals` 的每个元素：
   - `intervals[i]` 不是数组，或 `length !== 2` → 抛出 `TypeError`。
   - `intervals[i]` 的任一端点不是有限数字（`typeof !== 'number'`，或为 `NaN`、`Infinity`、`-Infinity`）→ 抛出 `TypeError`。数字字符串（如 `'1'`）、`null`、`undefined`、布尔值、`BigInt` 都不是合法端点。
   - `start > end` → 抛出 `RangeError`。
3. `options` 不为 `undefined` 且不是非 `null`、非数组的对象 → 抛出 `TypeError`。
4. `options.adjacent` 不为 `undefined` 且不是布尔值 → 抛出 `TypeError`。

也就是说，先完整校验 `intervals`（包括所有区间的形状、端点与 `start <= end`），全部合法后才校验 `options`；因此即使 `options` 非法，只要 `intervals` 中任一区间非法，也会先抛出 `intervals` 的错误。

## intersectIntervals(a, b)

返回两个闭区间列表所表示集合的交集，结果是按 `start` 升序、互不重叠且互不相接的区间数组。

- `a`、`b` 各自先按 `mergeIntervals` 的默认规则（`adjacent: true`）合并，再求交集；输入可以是任意顺序，无需预先排序或合并。
- 交集仍是闭区间：`[1, 3]` 与 `[2, 4]` 交于 `[2, 3]`；仅在端点相接时也产生单点区间：`[1, 2]` 与 `[2, 3]` 交于 `[2, 2]`；不相交则不产生区间。
- 没有交集（包括任一输入为空数组）时返回 `[]`。
- 输出已按 `start` 升序排列；相邻或重叠的交集片段会合并（等价于对交集片段再调用默认参数的 `mergeIntervals`）。例如 `intersectIntervals([[1, 3], [3, 5]], [[3, 4]])` → `[[3, 4]]`，`intersectIntervals([[1, 10]], [[2, 4], [4, 6]])` → `[[2, 6]]`。
- 校验：`a` 和 `b` 必须都是合法区间数组，规则与 `mergeIntervals` 的 `intervals` 相同（类型/长度/有限数不合法抛 `TypeError`，`start > end` 抛 `RangeError`），先完整校验 `a` 再完整校验 `b`。本函数只有两个参数，不读取 `options`，不修改 `a`、`b` 及其中的区间，返回值中的区间都是新数组。

## 验收

运行 `node --test`，并自行补充排序、乱序、相邻/严格重叠、包含、单点、负数、非修改性、错误类型与求交等边界用例。保持导出函数名与签名不变；不要引入第三方依赖。
