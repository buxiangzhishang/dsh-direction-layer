# Phase-2 共享摊销门控接入设计草案（forget 路径）

> 状态：设计草案（未实现）。对应执行计划 `docs/EXECUTION-PLAN-20261231.md` §12.2 P-B / §12.6 / §14.7 第 5 项。
> 约束来源：`lib/amortization.js:9-10` 要求 forget 与 prune 两条路径都调用共享 `amortizationGate()` / `degradeToViableSubset()`，不得另写一套算术（review blocker）。当前只有 `lib/prune.js:134` 接入；`lib/context.js` 的 forget 路径尚未接入。

## 1. 目标与非目标

**目标**

1. 自动遗忘（`performForget` 的 `mode: 'auto'` 路径）在执行 tombstone 事务之前，按与 prune 相同的缓存摊销公式评估整批候选，不满足则拒绝执行并写可归因审计。
2. 为 Phase-2 多事务批量遗忘执行器预留同一批次级评估入口（batch = 多条 tombstone 事务之和，不是单事务逐条评估）。
3. 所有算术只来自 `lib/amortization.js`；调用方只负责提供 `{releaseTokens, cacheRewriteTokens}` 两项。

**非目标（本轮不做）**

- 不改 prune 的既有行为（`lib/prune.js` 已接入，公式与拒绝原因 `amortization_gate_denied` 保持不变）。
- 不改 tombstone 的 surface 协议、recall 语义、压缩锁。
- 不引入摘要模型调用；forget 仍是零模型调用的 tombstone。
- 不改变 `explicit` 路径（`/direction forget`、显式 range）与 overflow 恢复路径的可用性（见 §4 bypass）。

## 2. 门控语义与口径

公式（`lib/amortization.js`，整批合计）：

```
Σ releaseTokens >= factor × Σ cacheRewriteTokens     （factor 默认 AMORTIZATION_FACTOR = 2）
```

**Item 定义（每条 tombstone 事务一项）**

| 字段 | 定义 | 与 prune 的对应 |
|---|---|---|
| `releaseTokens` | 净释放：`ceil(max(0, shadowedChars − tombstoneChars) / 4)`；`shadowedChars` 取 planner 的 `plan.shadowedChars`；`tombstoneChars` 为按执行器同一文本构造器（tombstone 模板 + `extraText` 实际长度）算出的替换文本字符数，**不得以 0 代替**；无法预先精确取得时用上界（模板上限 + `briefBudgetChars`） | prune 的 `releasedChars = 原文本 − replacement.length` |
| `cacheRewriteTokens` | 重写成本：`ceil(rewriteChars / 4)`，`rewriteChars = Σ nodeChars(surface nodes[i])`，`i` 从 `startIdx`（`plan.start` 所在节点）到 surface 末尾（含 tail）。即 tombstone 落点之后所有可见节点都视为被重写 | prune 的 `reSendChars`（从首个剪枝结果到 surface 末尾的重发字符） |
| 单位 | 两侧统一 `chars/4` 估算，与 prune 一致 | 同 |

**口径声明**：`chars/4` 对中文/代码混排只是相对比例，不是 tokenMeter 的真实计费 token；该门控只比较"释放 / 重写"的相对比值，不用于计费或剂量结论（与 §12.6/§1.2 的口径一致）。真实 tokenizer 下二者比值会变化，factor 需按 §8 标定后再定。

**为什么 rewrite 覆盖到 tail**：tombstone 落在 `start`，此后模型的输入前缀在 `start` 处断裂，tail 侧缓存全部失效；与 prune 的 `reSendChars` 定义保持同一保守口径（只算 surface 可见节点，不计 system prompt 前缀）。连续执行多条 tombstone 时，后一条的重写在执行时点重新计算（只统计其自身落点之后的 tail），批级门控在**执行前**用同一快照评估，不做乐观递减。

## 3. 接入点与数据流

### 3.1 planner 暴露摊销侧数据（`lib/context.js`）

`planDirectedForget` 已有 `cum[]`（逐节点字符累计）与 `startIdx/endIdx`，直接补算两项：

```js
// planDirectedForget 返回的 plan 中新增
amortization: {
  releaseChars: shadowedChars,          // 替换文本长度在 performForget 侧扣除
  rewriteChars: cum[nodes.length] - cum[startIdx],
  startIdx, endIdx,
}
```

- 纯函数、无副作用，可单测。
- `maximize=true`（overflow 最大化遗忘）同样计算，但只用于审计（该路径 bypass，见 §4）。

### 3.2 评估与决策（`index.js` `performForget`）

在 `plan` 选定之后、preview / `executeForgetRange` 之前插入一次评估：

```js
// 决策前先渲染 extraText（或先算其长度），用于 releaseTokens 的净释放口径
const gate = evaluateForgetAmortization(agent.session, plan, {
  factor: config.contextForgetAmortizationFactor ?? AMORTIZATION_FACTOR,
  tombstoneChars,
  bypass: forgetGateBypass({ actor, mode, range, maximize }), // §4
});
if (!gate.allow) {
  // 不进 preview、不动 state、不写 compaction/start
  // lastForgetDecision + 限流采样审计 + return { skipped: true, reason: 'amortization_gate_denied', gate }
}
```

`evaluateForgetAmortization(session, plan, opts)` 放在 `lib/context.js`（或 `lib/amortization.js` 旁的薄封装均可），内部必须：

1. 组装单元素 `items = [{releaseTokens, cacheRewriteTokens}]`；
2. 调 `degradeToViableSubset(items, {factor})`（单事务场景 `kept` 为空即拒绝；多事务批见 §3.3）；
3. 返回 `{ allow, gate, kept, dropped, bypass }`，`gate` 为共享模块返回的原文诊断（`totalReleaseTokens/totalCacheRewriteTokens/ratio/factor/shortfallTokens`）。

`allow` 为 false 时沿用现有 auto-forget 的拒绝审计通道（`context/forget-decision` 限流采样），`reason = 'amortization_gate_denied'`，并附带 gate 诊断字段（见 §5），避免出现"机制没跑 vs 候选不足"不可区分。

### 3.3 Phase-2 多事务批量执行器

批量执行器（一次决策产出 N 条 tombstone 事务）不得逐条自行评估：

1. 构建整批 `items[i] = {releaseTokens_i, cacheRewriteTokens_i}`（每条各自落点之后的 tail）；
2. 整批调一次 `degradeToViableSubset(batchItems, {factor})`；
3. 按 `kept` 原顺序（`index` 升序，即时间序）依次执行 tombstone 事务；`dropped` 只写审计不执行；
4. 执行过程中若 session surface 已变化导致后续 item 的 rewrite 失真，则**在每条事务执行前重算该项**，并把重算值写入该事务审计；批级决策不再回头改（保持确定性）；
5. `kept` 为空 → 整个批次 skip，写一条 `amortization_gate_denied` 决策审计。

## 4. Bypass 白名单（必须显式、可审计）

以下路径不应用门控（否则会造成功能死锁或违背用户意图），但必须在审计与决策记录里写明 `gateBypass` 原因：

| 场景 | 判定 | bypass 值 |
|---|---|---|
| overflow 恢复（`maximize: true`，上下文即将溢出） | 必须放行，否则无法释放空间 | `overflow_recovery` |
| 用户显式命令 `/direction forget`（`actor === 'user'` 且非 auto） | 放行 | `user_explicit` |
| 显式 range 遗忘（`range` 非空） | 放行 | `explicit_range` |
| 其它（自动遗忘、Phase-2 自动批量） | **不 bypass**，走门控 | `null` |

实现上 `forgetGateBypass` 为纯函数，禁止把 bypass 接到 `maximize` 以外的"压力"启发式上；新增 bypass 场景必须先改本表并补测试。

## 5. 审计与观测

**决策对象**（`state.context.lastForgetDecision` 与 `context/forget-decision` 采样事件）新增字段，字段名与 prune 侧语义对齐：

```
reason: 'amortization_gate_denied'
gate: {
  totalReleaseTokens, totalCacheRewriteTokens, ratio, factor, shortfallTokens,
  keptCount, droppedCount, bypass
}
```

**执行成功时**（`context/forget` 审计）在既有 `shadowedChars/shadowedTokens` 旁追加：

```
amortization: { allow: true, releaseTokens, cacheRewriteTokens, ratio, factor, bypass }
```

**限流**：拒绝决策的采样复用 `shouldRecordForgetDecision`（`reason` 变化、turn 变化、`below_threshold` 10% 步进）；`amortization_gate_denied` 不属于 `below_threshold` 分支，按 `reason`/`turn` 变化各记一次即可，避免每步刷审计。若需要观测"拒绝了多少候选/差多少"，在 `gate` 诊断里带 `shortfallTokens` 已足够，不新增事件类型。

**可归因**：`pruneOverlap`（`handledSeqs/forgetCandidatesAfterPrune/overlapSeqs/overlapCount`）保持不变；PF 组合下 forget 的 rewrite 天然基于剪后 surface，门控诊断能直接看出 prune 是否让 forget 更容易通过。

## 6. 配置与文档同步

新增 `contextForgetAmortizationFactor: 2`（`1–100`，默认 `AMORTIZATION_FACTOR`；不提供 0 关闭，关闭只能通过 §4 bypass 或改代码——`validateFactor` 明确拒绝 ≤0）。需同步：

- `lib/core.js`：`DEFAULT_CONFIG` 第 30 项 + `normalizeConfig` 的 `clampInt(..., 1, 100)`；
- `cordis.patch.yml`：`dsh-direction-layer` 配置段补一行默认值；
- `README.md`：§4.7 去掉"仅 prune 路径接入"的现状句（改为"已双路径接入"），配置表 `29 项` → `30 项` 补一行；§十一 删除该限制条目；§十二 补一句 Phase-2 已接入与验证结果；
- `docs/EXECUTION-PLAN-20261231.md` §14.7 第 5 项标记。

## 7. 测试计划

新增 `test/forget-gate.test.mjs`（纯单测，无 DSH 运行时），并保持 `test/run.mjs` 389 项、`test/amortization.test.mjs` 11 项、`test/prune.test.mjs` 15 项全过：

1. 通过：`release ≥ 2 × rewrite` → `allow: true`，`gate.ratio ≥ factor`；
2. 拒绝：`release < 2 × rewrite` → `allow: false`，`reason: 'amortization_gate_denied'`，`shortfallTokens = ceil(2×rewrite − release)`；
3. 边界：`release == 2 × rewrite` 精确通过；`rewrite == 0` 时 `allow = release > 0`（与共享模块语义一致）；
4. 口径：planner 的 `amortization.rewriteChars` 等于 `cum[n] − cum[startIdx]`；`releaseTokens` 用净释放（扣 tombstone 文本），构造短 span 使"毛释放可通过、净释放不通过"以锁住扣减逻辑；
5. bypass：`maximize=true` / `actor='user'` / `range` 三类分别返回对应 `bypass` 且不改变 `allow` 判定语义（记录诊断但仍放行）；
6. 集成（mock session，若 `test/run.mjs` 已有 mock 基建则复用）：门控拒绝时 `state` 不出现 tombstone、无 `compaction/start`、`lastForgetDecision.reason === 'amortization_gate_denied'`；放行时与现行为一致；
7. 批级降级：多 item 批中低效率项被 `degradeToViableSubset` 丢弃、`kept` 保持原序；
8. CI：`.github/workflows/ci.yml` test job 增加 `node test/forget-gate.test.mjs`。

## 8. 上线前标定（必须先做，否则会改变现有实验口径）

现有 47 个有效 run 的 forget 审计没有记录 `rewriteChars`。接入前用归档 raw（`experiments/ab/results/raw/*/events.jsonl` 与 `direction/` 审计）做一次离线回算：

1. 取每个发生 forget 的 run，用其审计里的 `shadowedChars`、`policy.cache.startTokenOffset` 与事件流重建 tombstone 落点与 tail 长度，回算 `releaseTokens / cacheRewriteTokens` 比值分布；
2. 若大量现有 forget 的比值 < 2（典型风险：120k 阈值下 tail 很厚、forget 落在旧前缀），则门控会把它们全部拒绝，F 臂与 PF 臂的 `forgetExec` 将从 14/16 降到接近 0，**改变三臂正交结论的可比性**。此时必须在以下三项中做取舍并记录理由：调整 `factor` 默认值（如 1 或 1.5）、把 rewrite 口径改为"仅到本批 end 而非 tail"（需同步改 prune 口径，不可只改一侧）、或把门控仅作用于 Phase-2 多事务批而不回溯单事务 auto-forget；
3. 标定结论必须写回本文件 §8 与执行计划，再决定默认开启。

## 9. 风险与回滚

| 风险 | 缓解 |
|---|---|
| overflow 时门控拒绝导致上下文无法释放、provider 拒绝 | §4 `overflow_recovery` 必须 bypass；`maximize` 路径不设门控 |
| 门控静默压制 forget，实验里表现为 F 臂"机制未激活" | 拒绝决策带 `gate.shortfallTokens` 的可归因审计；C1 统计需把 `amortization_gate_denied` 单列，不计入"未触发" |
| 净释放口径过保守导致几乎全拒 | §8 标定 + 单测 4 锁住净释放公式 |
| 改动影响既有 389 项断言或 engine smoke | 门控只作用于 `mode: 'auto'` 且非 bypass；新增单测独立文件；合并前跑全套（run.mjs / amortization / prune / engine-smoke） |
| 与 prune 重复计费语义漂移 | 公式唯一来源 `lib/amortization.js`；两侧都只调 `amortizationGate/degradeToViableSubset` |

回滚：功能受 `contextForgetAmortizationFactor` 控制无 0 关闭值，回滚走 revert 提交（单个 `feat` commit，不触碰 prune/compaction 协议）。若需运行时熔断，可临时把 factor 调为 1（最宽松放行档，仍保留拒绝路径），并在审计注明。

## 10. 工作项拆分（实现时）

1. `lib/context.js`：`planDirectedForget` 输出 `plan.amortization`；导出纯函数 `evaluateForgetAmortization` 与 `forgetGateBypass`；
2. `index.js`：`performForget` 在 plan 选定后、preview 前接入门控；拒绝分支写入 `lastForgetDecision` + 限流审计并 return；成功审计追加 `amortization` 字段；
3. `lib/core.js` + `cordis.patch.yml`：新增 `contextForgetAmortizationFactor`；
4. `test/forget-gate.test.mjs` + `ci.yml` + README/EXECUTION-PLAN 同步；
5. §8 离线回算脚本（可放 `scripts/calibrate-forget-gate.mjs`，只读）与标定记录；
6. 改动后复跑 120k 子集 1 个任务（T-002 四臂）做冒烟，确认 forget 行为变化符合标定预期后，再续跑剩余实验。
