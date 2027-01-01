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
| `cacheRewriteTokens` | 重写成本：`ceil(rewriteChars / 4)`，`rewriteChars = tombstoneChars + Σ nodeChars(surface nodes[i])`，`i` 从 `endIdx + 1` 到 surface 末尾（tail）；**不含被 tombstone 遮蔽的原节点**（它们已不再重发）。与 prune 的 `reSendChars` 一致：剪掉的原节点跳过，再补替换文本 | prune 的 `reSendChars`（从首个剪枝结果到 surface 末尾的重发字符，原节点不计） |
| 单位 | 两侧统一 `chars/4` 估算，与 prune 一致 | 同 |

**口径声明**：`chars/4` 对中文/代码混排只是相对比例，不是 tokenMeter 的真实计费 token；该门控只比较"释放 / 重写"的相对比值，不用于计费或剂量结论（与 §12.6/§1.2 的口径一致）。真实 tokenizer 下二者比值会变化，factor 需按 §8 标定后再定。

**为什么 rewrite 覆盖到 tail**：tombstone 落在 `start`，此后模型的输入前缀在 `start` 处断裂，tail 侧缓存全部失效；与 prune 的 `reSendChars` 定义保持同一保守口径（只算 surface 可见节点，不计 system prompt 前缀）。连续执行多条 tombstone 时，后一条的重写在执行时点重新计算（只统计其自身落点之后的 tail），批级门控在**执行前**用同一快照评估，不做乐观递减。

**2027-01-01 口径修正（见 §8）**：初稿把 `startIdx..surface 末尾` 全部计入 `rewriteChars`，包含被遮蔽的原节点，与被遮蔽 span（即 `release` 侧）双重计数，且与 `lib/prune.js` 的 `reSendChars`（原节点跳过、只补替换文本）不一致。按初稿字面公式，`release = shadowed − tombstone < shadowed ≤ rewrite`，ratio 恒小于 1，任何 factor≥1 都会拒绝全部 forget（离线回算 0/81）。已按上表修正，`rewriteChars = tombstoneChars + tail`；修正后 80/81 通过 factor=2（§8）。

## 3. 接入点与数据流

### 3.1 planner 暴露摊销侧数据（`lib/context.js`）

`planDirectedForget` 已有 `cum[]`（逐节点字符累计）与 `startIdx/endIdx`，直接补算两项：

```js
// planDirectedForget 返回的 plan 中新增
amortization: {
  releaseChars: shadowedChars,          // 替换文本长度在 performForget 侧扣除
  tailChars: cum[nodes.length] - cum[endIdx + 1],   // 仅 endIdx 之后的重发节点
  rewriteChars: tombstoneChars + (cum[nodes.length] - cum[endIdx + 1]),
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
4. 口径：planner 的 `amortization.rewriteChars` 等于 `tombstoneChars + (cum[n] − cum[endIdx+1])`（不含被遮蔽原节点，见 §2/§8 修正）；`releaseTokens` 用净释放（扣 tombstone 文本），构造短 span 使"毛释放可通过、净释放不通过"以锁住扣减逻辑；另加一例"tail 很大"使 ratio 跌破 factor 以锁住"只计 tombstone+tail"的边界；
5. bypass：`maximize=true` / `actor='user'` / `range` 三类分别返回对应 `bypass` 且不改变 `allow` 判定语义（记录诊断但仍放行）；
6. 集成（mock session，若 `test/run.mjs` 已有 mock 基建则复用）：门控拒绝时 `state` 不出现 tombstone、无 `compaction/start`、`lastForgetDecision.reason === 'amortization_gate_denied'`；放行时与现行为一致；
7. 批级降级：多 item 批中低效率项被 `degradeToViableSubset` 丢弃、`kept` 保持原序；
8. CI：`.github/workflows/ci.yml` test job 增加 `node test/forget-gate.test.mjs`。

## 8. 上线前标定（已完成 2027-01-01，工具 `experiments/ab/recompute-forget-gate.mjs`，产物 `experiments/ab/results/forget-gate-recompute-20270101.{json,md}`）

**范围**：88 个有效 run（80 × 120k 10 任务 + 8 × 200k 部署对照）的 raw 归档；共 38 个 run、81 条 `context/forget`（F 臂 43、PF 臂 38）。所有事件重放自 `events.jsonl`（append / replace surface fold），`nodeChars` 复刻 `lib/context.js#nodeChars`（`deriveEventMessage` + `JSON.stringify`；t002 PF-01 的 `shadowedChars=123311` 精确到 0 字节）。

**重建设施校验**

| 校验 | 通过 |
|---|---|
| C-A 审计 `shadowedSeqs` 的 `Σ nodeChars` == `detail.shadowedChars` | **81/81** |
| C-B 复算 `context/prune` 的 `cacheRewriteTokens`（lib/prune.js 的 reSendChars 口径）== 审计值 | **112/112** |
| C-C `round(cum[start]/4)` == `detail.cache.startTokenOffset` | 69/81（12 例偏小 5.6k–83.5k chars，全在 start 之前，属 live projection 与日志字段差异；不影响 release 与 tail，仅说明该字段不可跨实现比对） |
| `shadowedSeqs` 在重建 surface 上连续且顺序一致 | 81/81（0 非连续） |

**结果 1：按初稿 §2 字面公式（rewrite = start 节点→surface 末尾，含被遮蔽 span）——不可行**

- ratio = releaseTokens / cacheRewriteTokens ∈ [0.66, 0.98]，p25 0.79 / 中位 0.93 / p75 0.95；结构性原因：`release = shadowed − tombstone < shadowed ≤ rewrite`。
- 门控通过率：factor=1 **0/81**、1.5 **0/81**、2 **0/81**。若照字面实现，所有 auto forget 都会被拒绝，F/PF 的 `forgetExec` 归零，与现有 88 run 不可比。

**结果 2：按与 prune 一致口径（rewrite = tombstone 文本 + endIdx 之后 tail 节点）——可行**

- ratio 分布：min **1.95** / p25 3.87 / 中位 **13.17** / p75 17.43 / max 45.89。
- 通过率：factor=1 81/81、factor=1.5 81/81、factor=2 **80/81 = 98.8%**。
- 唯一 factor=2 拒绝：`T-011 cache-consistency PF-01`（ratio 1.95，shadowed 124,648 / tombstone 1,392 / tail 61,800 chars、7 节点）。
- 按臂：F 43 条，中位 14.31，pass@2 43/43；PF 38 条，中位 12.05，pass@2 37/38。
- 边界带（ratio < 2.5）：T-006（中位 2.51）、T-009（中位 2.32）多个事件，tail ≈ 58k–60k chars 与释放量同级；factor 提到 ≥2.1 会开始成片拒绝。
- 参照量： releaseTokens 中位 32,242；tombstoneChars 中位 1,148；tailChars 中位 9,112（tailNodes 中位 4，p75 5）。

**结论（已写回 §2 与执行计划 §21）**

1. **`rewriteChars` 必须改为 `tombstoneChars + Σ nodeChars(tail)`**，不得计入被遮蔽原节点（否则与 prune 的 `reSendChars` 双重计数、且任何 factor≥1 恒拒）。
2. **factor 维持 2**。修正后门控在 forget 路径只拒 1/81（边界样本），**摊销门对 forget 近乎无约束**：它只拦 tail 与释放量同量级的极端情形。G1 的"时机判据"不能被摊销门替代，需要单独做（读/引用计数）。
3. 接入按 §1/§3 方案走 auto 路径，bypass 白名单照旧；C-A/C-B 复算已固化为回归夹具（见下）。
4. 已知限制：C-C 的 12 例偏差（start 之前，5.6k–83.5k chars）不影响 release/rewrite，但请勿用 `cache.startTokenOffset` 做跨实现对账。

### 8.1 回归夹具（2027-01-01 固化）

- 回放核心抽至 `experiments/ab/lib/forget-gate-replay.mjs`（`nodeCharsOf` / `resultPayload` / `replaySurface` / `analyzeRecords`），`experiments/ab/recompute-forget-gate.mjs` 改为引用；重构后重跑 88 run 回算产物与已提交 `results/forget-gate-recompute-20270101.json` 除 `generatedAt` 外逐字节一致（74,879 B）。
- 导出工具 `experiments/ab/snapshot-forget-gate-fixtures.mjs`：从 `results/raw/<runId>` 生成 `experiments/ab/fixtures/forget-gate-golden/`（约 3.6 MB，已提交）：
  - `<runId>.events.jsonl.gz`：原始 `events.jsonl` 全文（gzip）；
  - `<runId>.audit.jsonl.gz`：仅保留 `context/forget` + `context/prune` 记录（回放核心实际读取的两类审计）；
  - `golden.json`：每个 run 的 `calibrations`、逐条 `forget`/`prune` 期望值、fixture sha256 与选择理由。
- 选中 3 个 run（均 120k、grade 4/4）：

  | run | 臂 | 覆盖点 | forget | prune |
  |---|---|---|---|---|
  | `h1-3arm-120k-t008-T-008-template-engine-F-01` | F | 纯 forget 路径（无 prune 审计） | 1（C-A 1/1） | 0 |
  | `h1-3arm-120k-t011-T-011-cache-consistency-PF-01` | PF | 含 §8 唯一 factor=2 拒绝（seq 33，ratio 1.95） | 4（C-A 4/4） | 4（C-B 4/4） |
  | `h1-3arm-120k-t009-T-009-token-bucket-PF-02` | PF | forget+prune 混合、ratio 临界带 2.14–2.33 | 4（C-A 4/4） | 6（C-B 6/6） |

- 覆盖汇总：3 run / 9 条 forget（C-A **9/9**，`shadowedComputed === shadowedChars` 精确到 0 字节、span 连续）+ 10 条 prune（C-B **10/10**，`ceil(reSendChars/4) === recorded`）。锚点：T-011 seq 33（shadowed 124,648 / tombstone 1,392 / tail 61,800 chars、7 节点 / consistentRatio 1.95 / @2 拒绝）；T-008 无 prune 审计；9 条 forget 按初稿字面公式 @2 全拒（结果 1）。
- 测试 `test/forget-gate-calibration.test.mjs`（14 项，纯 Node、不读 raw 归档）：fixture 摘要完整性 → 每 run 的 C-A / C-B / golden 逐条深比较 → 聚合 9/9 与 10/10 → §8 锚点 → timing 结构与锚点（§8.2）。已加入 `.github/workflows/ci.yml` test job。变异校验：破坏 `nodeCharsOf` 的 `user/message` 分支 → 7 项红；破坏 prune 文本尺寸 → 5 项红；还原后全绿。
- 修改回放核心后重生成夹具：`node experiments/ab/snapshot-forget-gate-fixtures.mjs`（需本机存在 raw 归档；raw 目录仍 gitignored，测试不依赖它）。

### 8.2 时机信号回算（G1 follow-up：readCount / lastReferencedSeq，2027-01-01）

**口径**（实现在 `lib/forget-timing.js`，由离线回放 `experiments/ab/lib/forget-gate-replay.mjs` 与运行时 `index.js#performForget` 共用同一份代码；对每条 `context/forget` 审计，plan 时刻 = 该 compaction 的 `compaction/start` 事件 seq；**只回看 plan 之前的事件**，决策时即可观测，无未来泄漏）：

- **readCount**（节点级）= 事件 seq 落在开区间 `(nodeSeq, planSeq)` 的 `assistant/message` 数——每个模型步都把当前 surface 读一遍，即该节点被模型"读"过多少次。forget 记录顶层 `readCount` = 被 shadow 节点的最大值（最热节点）；`timing.readCount` 给 `{min, median, max}`，`timing.perNode` 给逐节点值。
- **lastReferencedSeq**（节点级）= 该节点"资源键"在 `(nodeSeq, planSeq)` 内最后一次被后续事件再次指向的 seq；无匹配为 `null`。
  - 资源键（取自 tool/call 的 `arguments`）：`file_path|path|target_file|file` 归一化路径 → 否则 `command` 文本 → 否则 `apply_patch` 的第一个 `*** Add|Update|Delete File:` 目标；短于 6 字符不参与（避免碰撞）。tool/result 节点经 `toolCallId → callId` 继承来源调用的键；**只有 tool/result 节点有键**，assistant/user/system 节点恒 `null`。
  - 引用事件：后续 `tool/call` 的全部字符串参数，或后续 `assistant/message` / `user/message` 的可见 text 块（不含 reasoning），小写化并统一路径分隔符后包含该键或文件 basename（≥6 字符）。纯字符串匹配（非语义判定），是"仍被使用"的代理量。
  - forget 记录顶层 `lastReferencedSeq` = span 内各节点值的最大者；`timing.referencedNodes` = 有引用的节点数；`timing.lastReferencedGap = planSeq − lastReferencedSeq`。

**全量结果**（88 run / 81 条 forget；产物 `results/forget-gate-recompute-20270101.{json,md}`，字段 `overall` / `byArm.*`）：

| 指标 | 分布 |
|---|---|
| readCount（span 最热节点） | n=81，min 3 / p25 6 / **中位 8** / p75 12 / max 22 |
| referenced forgets（span 级：任一节点被引用） | 81/81 = 100% |
| referenced nodes（节点级） | 503/2033 = 24.7%（全部为 tool/result，占 tool/result 节点 503/902 = 55.8%） |
| lastReferencedGap（事件 seq 距离） | n=81，min 3 / p25 5 / **中位 8** / p75 11 / max 33 |
| 按臂 | F：readCount 中位 7 / p75 8 / max 15，referenced 43/43，gap 中位 10 / max 14；PF：readCount 中位 12 / p75 15 / max 22，referenced 38/38，gap 中位 8 / max 33 |

**读法**

1. **span 级"是否被引用"无区分度（81/81）**，不能做门；可用区分度在节点级（24.7%）与 gap 上。
2. gap 中位 8 个事件（约 2–4 个模型步）：遗忘时点前一刻仍被提及的引用很常见——时机判据须落到**节点过滤**，不能因 span 内个别近引用就整批拒绝。
3. PF 的 readCount 中位（12）高于 F（7）：prune 后节点以替换文本形式驻留更久，被读步数更多。
4. 这两个字段是"决策输入"；它们的**预测力**（能否预测遗忘后的再引用 / recall / 重读）待 G2 再引用任务检验，本轮不下结论。

### 8.3 运行时接入（2027-01-01）

- **共享实现**：`lib/forget-timing.js` 导出 `normalizeText` / `resourceKeyOfCall` / `keyAliases` / `computeForgetTiming(events, shadowedSeqs, { planSeq })` / `collectSessionEvents` / `forgetTimingForSession(session, shadowedSeqs, { planSeq })`。离线回放与运行时审计调用同一函数，口径不会再分叉；重构后 88 run 回算 JSON 与已提交产物除 `generatedAt` 外逐字节一致（371,682 B）。
- **接入点**：`index.js#performForget` 在 `executeForgetRange` 成功返回后，以 `planSeq = result.startSeq`（本次事务 `compaction/start` 的 seq）读取 `eventAt(0..startSeq-1)` 计算 timing，写入 `context/forget` 审计 detail：
  - `detail.readCount`：span 内最热 shadowed 节点的 readCount（与离线回放每条 forget 的顶层 `readCount` 同口径）；
  - `detail.lastReferencedSeq`：span 内最晚的前置引用 seq（无引用为 `null`）；
  - `detail.timing`：`{ planSeq, readCount:{min,median,max}, referencedNodes, lastReferencedSeq, lastReferencedGap, perNode:[{seq,type,key,readCount,lastReferencedSeq}] }`，与离线回放 `timing` 同构。
  - 计算仅在 `try/catch` 内运行，任何异常/缺失 `eventAt` 时 `timing = null`，不影响遗忘事务；**仅记录字段，不参与门控决策**（时机判据接入留待 G2 验证预测力后）。
- **测试**：
  - `test/forget-timing.test.mjs`（4 项）：资源键/别名语义；合成事件流上的窗口边界（`(nodeSeq, planSeq)` 开区间、reasoning 不计引用、plan 之后事件忽略）；`forgetTimingForSession` 会话适配与降级；**3 个 golden run 上运行时入口与离线回放 `golden.json` 的 timing 逐字节深比较**。
  - `test/forget-timing-runtime.test.mjs`（1 项）：真实 `apply()` + `/direction forget` 路径（临时 DSH helper 桩），断言 audit detail 字段、`timing.planSeq === compaction/start seq`、与 `computeForgetTiming` 独立复算一致。
  - 两项均已加入 `.github/workflows/ci.yml` test job。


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
