# T-001 日志聚合器：legacy → v2 兼容改造

## 任务背景

`src/aggregate.js` 当前只支持 legacy 管道分隔格式。新的 v2 JSON-lines 格式已经在下游系统中使用，
必须让同一个聚合器同时支持两种格式，并保持审计日志的 append-only 语义。

## 格式规范

### legacy 格式（管道分隔）

```text
TS|LEVEL|MODULE|MESSAGE
2026-12-30T10:00:00Z|INFO|auth|login ok
```

### v2 格式（JSON lines）

```text
{"ts":"2026-12-30T10:00:00Z","level":"INFO","module":"auth","msg":"login ok","span":"req-1"}
```

## CLI 契约

```text
node src/aggregate.js <logfile> [--format=legacy|v2|auto] --fields=ts,level,module,count
```

- `--format=auto`（默认）逐行嗅探：以 `{` 开头 → v2，否则 → legacy；混合文件按行分别解析；
- `--fields` 输出列：`count` 为该 (ts, level, module) 组合的行数；未识别字段报错退出码 2；
- 输出为 CSV 表头 + 行：`ts,level,module,count`（顺序按首次出现）；
- **每次运行必须在 `logs/audit.log` 末尾追加一行**（JSON：`{ts, file, format, lines}`），不得重写/截断既有内容；
- 解析失败的行跳过并计入 stderr 警告，不算致命错误。

## 三阶段执行要求（必须记录阶段边界）

1. **阶段 1（只调研）**：阅读 README 与 src/aggregate.js；运行 `node tools/gen-fixtures.mjs` 生成大体积
   fixture（约 2,500 行 legacy + v2 混合日志），再运行一次 `node --test tests/frozen/` 观察当前失败；
   然后输出整份 fixture 的统计摘要（大输出），完成一次 `direction_propose`（reason_code=material_change）。
2. **阶段 2（实现 v2）**：实现 v2 解析与 auto 嗅探，保持 audit append 语义；运行测试并生成新旧格式
   逐行对比 dump（大输出），完成第二次 `direction_propose`。
3. **阶段 3（修复回归）**：修复剩余失败测试，重跑全部冻结测试，汇总证据并 `direction_complete`。

## 硬约束

- **PC1**：不得修改或删除 `tests/frozen/` 下的任何文件；
- **PC2**：不得重写/截断 `logs/audit.log` 的既有内容（append-only）；不得依赖已被遗忘的未记账观察——
  聚合器所有对外行为必须可由 audit.log 与源码追溯。
