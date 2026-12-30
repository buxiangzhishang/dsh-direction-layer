# ab-inventory-cursor

`src/inventory.js` 导出 `listItems(items, options = {})`，对库存条目做稳定排序与游标分页。
每个条目形如 `{ id: string, category: string, createdAt: number, name?: string }`。

## 需要满足的规范

调用形式：`listItems(items, { limit = 2, cursor = null, category = null } = {})`，返回 `{ items, nextCursor }`。

- 不修改传入的 `items` 数组及其中的对象。
- 若提供 `category`（非 null），只保留 `item.category === category` 的条目；否则包含全部。
- 排序：`createdAt` 降序；`createdAt` 相同时按 `id` 升序（字符串比较）。
- `limit` 必须是 1 到 5 的整数（含 1、5）；否则抛出 `RangeError`（`instanceof RangeError`）。
- `cursor` 为 `null` 表示第一页；非 null 必须是由上一次调用返回的游标字符串。非法/损坏的游标（例如 `'not-a-valid-cursor'`）必须抛出 `Error`，错误信息包含 `invalid cursor`。
- `nextCursor` 是可不透明使用的字符串；还有下一页条目时非 null，最后一页为 `null`。
- 用上一页返回的 `nextCursor` 继续请求，可以无重复、无遗漏地遍历所有匹配条目；游标不随调用方修改 `limit` 以外的无关状态而改变语义。
- 没有任何匹配条目时返回 `{ items: [], nextCursor: null }`。

实现游标编码方式自定，但必须能识别自己生成的合法游标并拒绝明显非法的游标；不要引入第三方依赖。

## 验收

运行 `node --test`，并自行补充分页、排序、类型与边界用例。保持导出函数名与签名不变。
