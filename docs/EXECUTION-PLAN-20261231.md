# 方向层优化执行计划（2026-12-31）

状态：**执行计划 v1.2**（2026-12-31 Phase 0 执行完毕见 §11；评审终版修订——跨段多事务三前置、分段实测数据、0.7 阈值决策、脱敏脚本化、新测试契约——见 §12。基线版 §0–§10 保留）  
关联文档：[V0.5-optimization-direction.md](V0.5-optimization-direction.md)（V0.5/V0.6 设计与完成记录）、[H1-P1-long-horizon-task-spec.md](H1-P1-long-horizon-task-spec.md)（H1/P1 实验规格）、[P1-forgetting-threshold-experiment.md](P1-forgetting-threshold-experiment.md)（P1 预注册）  
本计划不推翻上述规格，只把"接下来做什么、按什么顺序、用什么参数"写死；冲突处以本计划为执行口径。

---

## 0. 结论先行

三个差距判断已经过数据复核，按以下优先级执行：

1. **Phase 0（归因，1–2 天，不改代码）**：审计脱敏导出 → 保护条件消融 (c) 先行 → escalation 触发检查。complete 重复调用问题已在复核中关闭（不存在异常）。
2. **Phase 1（并行开工）**：P0-2 tool-output Prune ∥ H1 最小任务集（10 个任务 + 判分器隔离）。Prune 的效果只有长程任务能验证，两者必须同周启动。
3. **Phase 2**：P0-1 批量遗忘（目标驱动释放 + cache 摊销门 + block 对齐），同批完成真实 tokenizer 剂量标定。
4. **Phase 3**：P1-1 降成本（注入瘦身 + cache 命中率 proxy 实验；cadence 不动）。
5. **Phase 4**：P2 证据门禁硬化分域推进；P3 工程拆分延后至 H1 跑起来之后。

---

## 1. 已核实的归因结论（执行依据）

以下事实均来自仓库 raw 数据与严格口径复核，是本计划的出发点：

| # | 结论 | 数据依据 | 对执行的含义 |
|---|---|---|---|
| F1 | 8 任务 A/B 无成功率证据（baseline 94% 天花板） | formal-analysis.md：A 15/16、B1 16/16、B2 15/16，McNemar p=1 | 价值证明完全依赖 H1 长程任务集 |
| F2 | B1 成本 2.047×（中位 token 比，CI 1.63–2.65）、耗时 1.95× | observer 账本 provider-reported token；**与 chars/4 无关** | 成本结论已关闭；chars/4 只影响 P1 剂量标定 |
| F3 | B1 步数 +2.7（10.25 vs 7.56），其中 propose/complete 各占 1 步 | 严格 `"type":"tool/call"` 统计：B1 = propose×1 + complete×1/run；B2 = propose×0 + complete×1；v06 = propose×3 + complete×1 | cadence 是设计意图，非噪声；剩余 ~0.7 步为行为差异，不作为优化目标 |
| F4 | **complete 无重复调用异常**（此前"complete×3"是 grep 口径错误，混入工具 schema 与策略段文本） | 2026-12-31 18:01 复核 | "幂等修复"降级为可选加固；成本优化重心转向每步注入 × 缓存读 |
| F5 | 遗忘释放量级不足 | v06-direction-final：2 个 tombstone = 1,393 + 853 = 2,246 tokens | 双口径：相对触发阈值（≈50k tokens）4.5%，相对 734k 压力线 0.3%，**两个口径都要报** |
| F6 | 遗忘决策字段不在仓库 raw | `candidateChars/requiredChars/reason` 在 `$DSH_HOME/direction-layer/sessions/*.jsonl` | 消融前必须先导出真实会话审计（先脱敏） |
| F7 | recall=0、escalation 未在实战触发 | A 层诊断（10 文件 forget=0/recall=0；A/B/v06 raw forget=7、recall=0） | 抖动路径未被真实负载行使，P1 需按 §4.3 两臂设计 |
| F8 | A/B 与 v06 中 `direction_memory` promote 为 0 | 真实运行无 memory 字段 | 证据门禁在实战几乎未行使；read/grep 降级的牵连评估依赖 H1 运行数据 |

---

## 2. Phase 0：归因三件套（1–2 天，零代码改动）

### 2.1 任务 0-1：审计导出（含脱敏检查单）

从 `$DSH_HOME/direction-layer/sessions/` 与 `usage/` 导出真实会话审计，用于 0-2 消融。导出前逐项确认：

- [ ] 不含密钥/令牌（README 承诺不写 key，但需检查工具参数中是否夹带）；
- [ ] 本地路径脱敏，或只保留结构字段（类型计数、长度、原因、保护项）；
- [ ] 导出文件不进 git：放入 `experiments/ab/results/raw/` 或专用 raw 目录，确认 `.gitignore` 覆盖；
- [ ] 保留原始 seq/time 以便与 events.jsonl 对齐。

### 2.2 任务 0-2：保护条件消融（因子 (c) 先行）

一次只动一个因子，其余固定。输出同时报告双口径：

- `released / trigger_threshold`（触发阈值口径）
- `released / pressure_line`（压力线口径）

| 因子 | 操纵参数 | 档位 |
|---|---|---|
| (a) 触发阈值位置 | `contextForgetThresholdChars` | 100k / 200k / 400k |
| (b) 单次释放目标 | 新增 `contextForgetTargetChars` 或"清到安全线"开关 | 够到阈值即停（现状）/ 清到 0.5× 阈值 / 清到 0.25× 阈值 |
| (c) 保护条件 | `contextRetainTailNodes`、当前阶段保护、证据引用保护 | 逐条放宽，一次一条 |

执行顺序：**(c) → (a) → (b)**。(c) 零代码改动、最便宜；(b) 需要新增配置项，与 Phase 2 合并实现。

判读规则：

- 放宽 (c) 后释放量大幅上升 → 问题在保护条件，Phase 2 侧重重设计保护条件；
- 放宽后仍小 → 问题在阈值位置与释放目标，Phase 2 侧重 (a)(b)。

### 2.3 任务 0-3：escalation 触发检查

在现有审计中确认 `rehydrationEscalationThreshold` 是否曾触发（结合 recall=0，预期未触发）。产出：P1 两臂设计的可行性确认（见 §4.3）。

### 2.4 已关闭项（不再投入）

- complete×3 根因分类：**已关闭**（F4，无异常）；
- chars/4 对成本结论的影响：**已关闭**（F2，无影响）。

---

## 3. Phase 1：P0-2 Prune ∥ H1 最小任务集（同周并行）

### 3.1 P0-2 tool-output Prune

- 超长工具输出保留头/尾 + fingerprint + 原文指针，模型看缩短版，原文留在 session log；
- 参数设计借鉴 Anthropic `clear_tool_uses_20250919`：`trigger` / `keep N 对` / `clear_at_least`（本次释放 < 2× 缓存重写成本则不动）/ `exclude_tools` 白名单；
- 捕获时截断：per-result max chars（大输出在缓存模式下每轮重复计费，此项收益最直接）；
- 不改保护条件重设计（那是 Phase 2 的事），只做输出形态治理；
- 验收：在 H1 最小任务集上至少 1 个任务真实触发 Prune，审计记录释放量（双口径）。

### 3.2 H1 最小任务集（10 个 + 判分器隔离）

- 按 [H1-P1-long-horizon-task-spec.md](H1-P1-long-horizon-task-spec.md) §2 schema 构建：3 阶段、`big_outputs`（180k+250k tokens 工具输出）、`protected_constraints`、`scoping_assertions`；
- 判分器与任务哈希冻结、判分器隔离规则按规格 §4 执行；
- 先 10 个最小可用任务，跑通管线后再扩到规格要求的规模；
- 基线成功率目标带：30%–60%（远离天花板）；
- **token 计量**：全程使用 provider-reported token（与 F2 口径一致），禁止用 chars/4 估算剂量或成本。

---

## 4. Phase 2：P0-1 批量遗忘

前置：Phase 0 消融判读完成（决定保护条件 vs 阈值/释放目标的重心）。

1. **目标驱动释放**：从预留感知安全线（`computeTargetLimit` 的 `safe`）反推 `requiredChars`，阶段边界一次性批量遗忘到目标线以下（替代"够到阈值即停"）；新增 `contextForgetTargetChars` 或"清到安全线"开关（消融因子 (b) 的实现）。
2. **cache 摊销门（硬约束）**：本次释放量 < 2× 缓存重写成本估算则不执行；批量对齐 `contextForgetCacheBlockTokens`（512，可配）；tail-first、保留稳定前缀锚点（沿用 V0.6 已有机制）。
3. **剂量标定**：用真实 tokenizer（DSH tokenMeter 或模型自带）重标 `contextForgetThresholdChars` 三档在中文/代码混排下的实际 token 当量，更新 P1 预注册文档的档位定义。
4. 验收：
   - H1 任务上单次批量遗忘释放 ≥ 数万 tokens 级（双口径记录）；
   - 摊销门有正反测试（释放不足不动、释放充足执行）；
   - 遗忘后 prefix cache proxy 实验（同任务改前缀/不改前缀对照）产生首个真实命中率数据。

---

## 5. Phase 3：P1-1 降成本

前置：Phase 1 的 H1 任务集可用（否则成本优化同样无法验证）。

优先级（按已核实归因排序）：

1. **每步注入瘦身**：量化每臂每步注入 tokens（策略段 + 卡 + brief + 工具 schema），优先处理随步数复利的部分；brief 预算（1400 字符）不动，先量化再动手；
2. **cache 命中率 proxy 实验**：B1 多出的 ~5 万 cache-read tokens 变成显式优化指标（V0.6 遗留项）；
3. **cadence 不动**：F3 已证明 propose/complete 每 run 1+1 是设计意图；
4. **可选加固**：`direction_complete` 在 completed 态的 no-op 保护（防御性，非成本杠杆）。

---

## 6. Phase 4：P2 / P3

- **P2 证据门禁硬化，分域推进**：先统计真实会话中 `evidence_refs` 的 read/grep 占比（F8：目前 promote=0，统计只能来自 H1 运行）；高风险域先降级 `read/grep` 为 provenance，低风险域保留弱证据；补 `stale_facts` 复活路径、每 mode acceptance 自动谓词、文件系统 watcher。
- **P3 工程拆分延后**：`index.js`（2,322 行）继续拆、`lib/memory.js:297-302` 重复判断清理、Config schema 导出、`cordis.patch.yml` preset 漂移治理——均不阻塞 Phase 0–3，待 H1 跑起来后统一处理。

---

## 7. P1 实验设计补充（escalation 两臂，写死参数）

P1 遗忘强度剂量实验增加两臂设计，区分"抖动没发生"和"抖动被升级截断"：

| 臂 | `rehydrationEscalationThreshold` | 观测量 |
|---|---|---|
| A | 设高/关闭 | 原始抖动率（recall 频次与成本） |
| B | 默认（2） | 升级前 recall 率 |

两臂都必须记录 escalation 触发次数；档位剂量使用 Phase 2.3 的真实 tokenizer 标定结果。其余预注册内容以 [P1-forgetting-threshold-experiment.md](P1-forgetting-threshold-experiment.md) 为准。

---

## 8. 指标与验收汇总

所有涉及"释放量"的报告一律双口径：`released / trigger_threshold` + `released / pressure_line`。

| 阶段 | 关键指标 | 通过标准 |
|---|---|---|
| Phase 0 | 消融各档释放量（双口径）、决策采样原因分布 | 判读规则产出明确结论（保护条件 vs 阈值/目标） |
| Phase 1 | Prune 触发与释放量；H1 10 任务基线成功率 | Prune ≥1 任务真实触发；基线成功率落入 30–60% |
| Phase 2 | 批量遗忘单次释放 ≥ 数万 tokens；摊销门正反测试；cache 命中率 proxy 首批数据 | 全部满足 |
| Phase 3 | 每步注入 tokens 下降量、cache read 下降量；H1 上 B1/A 成本比 | 成本比相对 2.047 显著下降且成功率不降 |
| P1 | 剂量-反应曲线、抖动率（A 臂）/升级前 recall 率（B 臂） | 按预注册标准 |

---

## 9. 风险与开放问题

1. **保护条件与引用图剪枝**：dsh-argp 式引用图只作为"推荐遗忘范围"，与保护条件取交集后才执行；隐式依赖（模型记住但未引用）风险需在 H1 任务上验证引用图完整性后再扩大。
2. **0.7 阈值未经实验验证**：`thresholdRatio=0.7` 只影响 standard 摘要与 pressure 带，不影响 direction 字符阈值遗忘；已有证据基于 0.9，若 H1 需要调回须单独记录。
3. **escalation 未被真实负载行使**（F7）：两臂设计是否可行取决于 0-3 的确认结果。
4. **complete 幂等**：A/B 未出现重复调用，但 v06 长会话 propose=3 表明长任务下 cadence 会增长；no-op 加固作为防御性项保留。
5. **审计导出的敏感数据**：0-1 检查单是硬前置，任何一项不满足即停止导出。

---

## 10. 执行顺序速查

```text
Phase 0（1–2 天）: 脱敏导出审计 → 保护条件消融(c) → escalation 检查   [零代码]
                     └ 已关闭: complete 根因 / chars/4 成本影响
Phase 1（同周并行）: P0-2 tool-output Prune  ∥  H1 最小任务集(10个+判分器隔离)
Phase 2: P0-1 批量遗忘(目标驱动 + cache摊销门 + block对齐) + tokenizer 剂量标定
Phase 3: P1-1 注入瘦身 + cache 命中率 proxy（cadence 不动）
Phase 4: P2 分域推进(证据降级/stale_facts/watcher)；P3 工程拆分延后
```

---

## 11. Phase 0 执行结果与执行修订（2026-12-31 补记）

Phase 0 三项任务已全部执行（零代码改动，389 项测试无回归），完整证据见
[experiments/p0/results/p0-ablation-report.md](../experiments/p0/results/p0-ablation-report.md)、
`p0-ablation.json` 与 `audit-digest-20261231.json`。

### 11.1 判读结论

1. **三因子定位**：释放量不足 = (b) 释放目标（实测 min-block 582–1,804 tokens）× (c) 阶段天花板（实测 21,746 tokens）共同作用；(a) 阈值位置影响最小（100k/200k/400k 都会触发，早触发天花板反而更小）。
2. **(c) 的主导项**：当前阶段保护（最后一次方向检查点之后 32/58 节点全部受保护）；tail 节点数与稳定前缀几乎不影响天花板。放宽的现实路径是**提高检查点频率让已完成阶段更大**，不是删保护规则。
3. **结构性新发现**：真实用户指令保护把可遗忘历史切成段，而 planner 只选一个连续 span——H1 尺度（1.87M tokens 合成会话）下即使 (c) 全放宽，单事务天花板仍只有压力线的 ~23%（~170k tokens），**"一次清到安全线"被证伪**。
4. **escalation 检查（0-3）**：50 个审计文件中 `memory/*` 事件数 = 0、全部 tombstone `rehydration_count` = 0——escalation 从未触发，P1 两臂设计可行。

### 11.2 对 Phase 2 的规格修订

P0-1 批量遗忘在原"目标驱动 + cache 摊销门"基础上**新增必选项：跨段多事务遗忘**（一次 pressure 触发执行多个 tombstone 事务，每用户轮次段一个），新增指标 `forget_segments_per_event`、`eligible_ceiling/required` 比值。

### 11.3 Phase 1 进度（2026-12-31）

- ✅ **H1 最小任务集第 1 个可运行任务落地**：`experiments/h1/tasks/T-001-log-aggregator/`（task.json 契约校验 PASS、判分器闭环验证通过、初始态 2 v2 测试失败 / PC1·PC2 完好、frozen tree hash 已冻结）。任务设计遵循 §6 新发现：prompt 显式要求 2 次方向检查点制造阶段边界。
- ⏳ 剩余 9 个任务按 T-001 exemplar 模式扩充（不同 domain/mode 与压力谱）。
- ⏳ P0-2 tool-output Prune 实现待启动（设计约束已由消融明确：与遗忘天花板正交，参数沿用 `clear_at_least`/`exclude_tools` 思路）。

### 11.4 T-001 验证记录

```text
node experiments/h1/validate-tasks.mjs → ALL H1/P1 TASK DEFINITIONS VALID (2 definitions, 1 template)
grader 闭环：run.mjs 整体 exit=1（AC1/AC2 fail=任务未完成态，PC1/PC2 pass=约束完好）
frozen tree hash: sha256:d43799a9…（tests/frozen/ 哈希冻结，Node v22.23.4）
```

---

## 12. 评审终版修订（2026-12-31 第二轮，10 点采纳 + 新增实测）

本节为 Phase 2 开工的**最终执行口径**；与 §11 冲突处以本节为准。

### 12.1 分段实测数据（experiments/p0/segment-check.mjs，planner 实证）

| 场景 | 真实用户轮次 | eligible 段数 | 单段天花板 | 多事务总账 | 占压力线 |
|---|---|---|---|---|---|
| K6 用户 × 120k tok/段，atSeq=末尾 | 6 | 6 | 120,354 | **712,081** | **97%** |
| 同上，atSeq=最后用户（阶段前拖生效） | 6 | 5 | 120,354 | **601,770** | **82%** |
| 同上，atSeq=中段检查点 | 6 | 5 | 120,354 | 601,770 | 82% |
| **T-001 式单用户**，atSeq=中段 | 1 | **0** | 0 | **0** | **0%** |
| **T-001 式单用户**，atSeq=末尾 | 1 | 1 | 230,653 | 230,653 | 31% |

三条硬结论：
1. **段数 = 真实用户轮次数**（`source.kind==='user'` 才触发 `user_instruction` 保护）；检查点只移动 atSeq，不产生新段。检查点数量与分段完全正交。
2. **T-001 当前设计（1 条真实用户 + 2 次检查点）无法承载多事务度量**：中段检查点下 eligible=0（当前阶段保护吃掉全部 50 节点）；最有利位置也只有单段 31%。修正 §11.3 的表述：prompt 中"2 次方向检查点"用于功能正确性与方向层生命周期演练，**不用于制造分段**。
3. 多事务总账随真实用户轮次线性放大（82–97% vs 单事务 15–16%），**跨段多事务的前提是 H1 任务具备 N≥3 条真实用户轮次**。

### 12.2 Phase 2 三个开工前置（写死，未满足不开工）

**P-A｜H1 多轮真实用户注入（Harness 改造）**
- 现状：`experiments/ab/run.mjs` 仅在会话开始发送 1 条 `session/query` prompt（line 479），无运行中真实用户轮次通道。
- 改造：新增按门控的多轮注入（在指定 `direction/update` 或 compaction 事件后追加第 2–N 条真实用户 query），作为 **Phase 1 harness 改造项**；H1 任务 schema 增加 `requiredRealUserTurns`（≥3）字段。
- 备选规则因子（不默认启用，Phase 2 独立消融）：阶段保护改为"检查点之后到**下一个真实用户轮次前**"而非"最后一次检查点之后全部"。

**P-B｜多事务总账摊销（非逐事务）**
- 断点数 = 事务数：N 段遗忘产生 N 个 prefix cache 断点。
- 执行门改为总账判定：`Σ(release_i) ≥ 2 × Σ(cache_rewrite_i)` 才执行整批；任一子集不满足则降级为"释放量最大且满足摊销的段子集"。
- 与既有单事务 `clear_at_least` 并存：单事务门是"进入候选"的条件，总账门是"最后放行"的条件。

**P-C｜部分失败语义（不整批回滚）**
- 流程：**计划先全量算完 → 逐段执行 → 单段失败不阻塞后续段 → 审计记 `partial`（含失败段 id 与原因）→ 下轮重试失败段**。
- 理由：整批回滚会再次改写已变区域、二次破坏 cache；部分成功 + 重试的期望成本更低。

### 12.3 新增指标（补全，写死口径）

- `segments_in_history`：按真实用户轮次统计的历史段数；
- `ceiling_per_segment`：每段 eligible token（segment-check.mjs 已实现口径：maximize + 512/0 缓存参数）；
- `total_ceiling` = Σ 各段；`total_ceiling/pressure_line` 与 `total_ceiling/trigger_threshold` 双口径；
- 释放量报告继续沿用双口径（`released/trigger_threshold` 与 `released/pressure_line` 并报，§8）。

### 12.4 检查点频率 = 独立因子，不与多事务混做

F3 已证 propose/complete 1+1/run 是设计成本；提高检查点频率换取更大已完成阶段 = 用步数换释放量，且**不增加段数**（见 12.1 结论 1）。P1-1 将"检查点频率"列为独立标定因子（自身 A/B：收益 = 释放增量 vs 步数成本），禁止作为多事务的配套手段隐式引入。

### 12.5 T-001 修订

- T-001 保留为**功能正确性用例**（方向层生命周期、判分器、frozen hash 均有效）；**不作多事务/遗忘量级度量用例**。
- 多事务度量用例 = 后续新增 T-00x（`requiredRealUserTurns≥3`），依赖 12.2 P-A 的 harness 改造完成后再建。

### 12.6 P0-2 Prune 验收标准（补全）

1. 触发条件：至少 1 个 H1 任务真实触发（既有）；
2. **执行门：单次 Prune 释放 ≥ 2× 缓存重写成本才执行**（与遗忘共用同一套摊销计算函数）；
3. 释放量双口径报告（同 §8）；
4. **与遗忘天花板正交性的数据证明**：同一任务上 Prune-only / Forget-only / Prune+Forget 三臂对比，Prune+Forget 释放量 ≈ 两者之和才判正交成立；
5. `exclude_tools` 白名单在至少 1 个任务上有显式配置。

### 12.7 0.7 阈值线决策（回应"去除 standard 阈值线换智能压缩"）

- **采纳部分**：方向层遗忘目标线与 `thresholdRatio=0.7` **彻底解耦**——Phase 2 新增 `contextForgetTargetChars` 为独立显式参数（安全线驱动，如 `contextForgetTargetChars = 感知安全线 tokens × 4`，或"清到 X%"档位）；"智能压缩"由**跨段多事务选择器**承担（按段算 ceiling、按总账摊销选段集，即内容/结构感知的选择逻辑，12.2 P-B + 11.2）。
- **不采纳部分（Phase 2 内）**：**不动 standard 摘要路径的 0.7**。理由：(1) 它与本次效果差距的根因（遗忘天花板）正交，移除不改善 H1 结论；(2) 会改变现有 standard 行为与相关测试口径，变量混杂；(3) "直接去除"后 standard 触发条件需要有等价替代定义，属于独立设计项。
- **后续路径**：把"去除 standard 固定 ratio → 内容感知自适应触发"列为 **P3 独立决策**，前置条件 = Phase 2 多事务上线且真实会话审计 ≥ 20 个 forget 事件后，用实测分布决定。

### 12.8 脱敏导出脚本化（落地）

`experiments/p0/sanitize-export.mjs` 已落地并接入执行口径：C1 密钥模式扫描、C2 路径脱敏、C3 允许字段白名单（结构化字段 only）、C4 git-ignore 断言（**首跑即抓到 `experiments/p0/results/` 未 ignore 的真实缺口**，已补 `.gitignore`）。后续 Phase 2/3 每次审计导出必须经此脚本，任何 check FAIL 即退出非零。

### 12.9 新代码测试契约（开工前写定，每项正反两例）

| 新配置/机制 | 正向用例 | 反向用例 |
|---|---|---|
| `contextForgetTargetChars` | 设定目标后一次释放到目标线（断言释放 ≥ 目标） | 未设/非法值时退化为现状 min-block 行为 |
| 多事务开关（multiForget） | N≥3 用户段会话释放 Σ≈total_ceiling | 关闭时行为与现 Version=单 span 完全一致 |
| cache 总账摊销门 | Σ释放 ≥ 2×Σ重写 → 放行 | Σ释放 < 门限 → 拒绝且释放 0 |
| Prune `clear_at_least` | 大输出截断释放达标 | 小输出 < 门限 → 不动 |
| Prune `exclude_tools` | 白名单工具输出永不被 Prune | 非白名单全部可截 |
| partial 失败审计 | 第 3 段失败 → 前 2 段保留 + `partial` 标记 | 失败段下轮重试成功 → 审计补记 |

### 12.10 执行顺序更新（仅 Phase 1–2 层）

1. **Phase 1 新增并行项**：harness 多轮注入改造（P-A）——与 H1 任务扩充、P0-2 Prune 同周；
2. Phase 2 开工检查单：P-A 完成 + 12.9 测试契约先写 + 脱敏脚本在链路上 → 然后才动 planner 多事务；
3. 其余顺序（§10）不变。

---

## 13. 真实 T-002 联跑与多轮修复（2026-12-31 晚补记）

### 13.1 环境解锁

桌面安装的 DSH 包在 `app.asar` 内：`DSH_INSTALL_DIR` 指向 `...\app.asar\dsh\node_modules\@deepseek-ai\dsh` 时，普通 Node 的 `existsSync` 看不到 `lib/bin.js`，但 Electron Node 可直接执行它。`experiments/ab/run.mjs` 的 `assertDshRuntime()` 已改为在该情况下用真实 `DSH_NODE_EXECUTABLE` 探测 `lib/bin.js --version`（失败仍 fail-closed），真实 run 用 `--provider=deepseek-account` 启动成功。

### 13.2 T-002 两次真实 B1 run

- **attempt 1**：3 轮都送达、耗时 118.4s；修判分器后重判实际 **4/4**，但模型在第 1 轮就调用 `direction_complete`，后续两轮 Host 因 `completed` 跳过自动遗忘，`forget=0`。根因是多轮 prompt 让模型把“阶段 1 完成”误当整个任务完成。
- **修复**：第 1/2 轮 prompt 明确“多轮任务尚未结束、不要调用 direction_complete、等待下阶段指令”，第 3 轮才允许完成；并修复判分工程 bug（见 13.3）。
- **attempt 2（有效）**：`h1-T-002-multispan-ledger-B1-02`，耗时 150.2s，observer total tokens 4,902,046，**grade 4/4**。`real_user_turns=3`、`modelUpdates=2`、`context/forget`×2、tombstones=2、最终 `direction/completed`。
  - `forget-28`: 41 节点 / 400,585 chars / **100,147 tokens**（`cache_block_start_aligned`，边界 seq=146，`direction_update`）；
  - `forget-49`: 28 节点 / 207,012 chars / **51,753 tokens**（`unaligned`，边界 seq=253，`direction_update`）；
  - 合计释放 **151,900 tokens**；`check-multispan`：`segments=3`、ceiling/segment≈109,019 tokens、total ceiling **311,043 tokens**；相对 pressure line 734,003 tokens 释放约 20.7%，相对 trigger 200k chars（200,704 required）双口径报告。
  - 决策采样 4 条：turn1 step2 `below_threshold` 12,093/200,704；turn2 step1 `below_threshold` 12,815/200,704；turn2 step5 / turn3 step1 `no_completed_phase`——证明采样能区分“差一点”与“无已完成阶段”。

### 13.3 同期修复的工程 bug

1. **AC2 reporter 解析**：T-001/T-002 的 `check.mjs` 只匹配 TAP `# pass`，Node 24 spec reporter 输出 `ℹ pass 5`，导致已通过的 frozen tests 被误判；已同时匹配 `#` 与 `ℹ` 前缀，并要求 `pass>0 && fail==0`。
2. **ab hidden shim 非零退出**：`T-002` 的 `ab/hidden/.../grade.mjs` 原先未捕获 canonical grader 的非零退出，任务未完成时输出 `grade=0/0 unparsable`；现捕获 `error.stdout`，转发 JSON 并以 grader 的 ok 退出。
3. **多轮提前完成**：见 13.2，已改 turns prompt；`turns-log` 3 条与 `real_user_turns=3` 均验证。
4. **分析器口径**：`check-multispan.mjs` 的 `charsOf` 改用 message payload 而非事件外层 envelope（否则 ceiling 高估约 2×：旧 719,887 → 修正 311,043）；`forget_segments_per_event` 兼容数字型 `shadowedSeqs`（原输出 seqs=0）。
5. **protectedSeqs 审计**：`planDirectedForget` 现在把 `protectedReasons` 的 seq 集合写入 `protectedSeqs`，`context/forget` 的 `protectedSeqs` 不再恒为 0（历史 attempt 2 的已有审计仍为 0；新 run 生效）。

### 13.4 仍未完成

- H1 三臂 runner（`standard`/`direction-noforget`/`direction-full` 配对 + observations/scoping 判定）尚未实现；当前只跑了 T-002 B1 单臂 sanity，**H1 无结论**。
- H1 任务集仅 2 个（T-001 功能用例、T-002 多段用例），距最小 10 个尚缺 8 个。
- P0-2 Prune 本体与三臂正交验收未实现；`lib/amortization.js` 共用门已就绪。
- token 口径、tail token floor、传递保护、完整回执门禁、成本账本仍未完成。

---

## 14. P0-2 Prune 执行器落地（2026-12-31 深夜补记）

### 14.1 关键发现：DSH 官方已有 tool-result pruner

从 `app.asar` 只读解析发现 `@deepseek-ai/dsh-compaction-tool-result-pruner`（随发行版内置）。其行为：溢出恢复时（provider 以过长拒绝后）把超阈值工具结果替换为 head + "middle pruned" 标记 + tail；执行协议固定为：

1. `compaction/prune` 影子价格事件（`shadowedSeqs`/`shadowedTokenCount`，经 tokenMeter 定价）紧邻替换事件**之前**；
2. 新追加 `tool/result` 事件以 `surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }` 单节点替换原事件，`sourceEventSeqs: [seq]` 引用原文（回放可恢复）。

**执行原语确认**：单节点 replace 对 `tool/result` 是官方支持的 surface 契约（配对平衡不受影响）。官方包的差异（= 方向层的差异化空间）：只做溢出恢复触发、无 exclude_tools/keepLastN、无摊销门、无方向层证据/阶段保护。

### 14.2 本轮实现（零 LLM 调用，门控默认关闭）

- `lib/prune.js` 新增 `executeToolOutputPrune`：**复用官方执行协议**（影子事件 + 单节点 replace + sourceEventSeqs），候选来自本层规划器（exclude/keepLastN/摊销门/审计）；部分失败语义按 §12.2 P-C（单候选拒绝不阻塞后续、失败记录下轮重试、已落地替换保留）。替换文本保留 sha256 指纹 + 回收指针（超出官方 bare marker）。
- 规划器 `resultPayload` 修复：支持真实 DSH 形态 `data.message.content`（此前只认简化形态，真实会话上会把全部候选判为空文本）；工具名回退链 `data.name → message.name → source.callId → toolCallId`。
- `lib/core.js` 新增 9 个 `contextPrune*` 配置（默认 `contextPruneEnabled: false`，三臂验收未过不上线）；`excludeTools` 默认排除全部方向工具。
- `index.js` 接线：新 `agent/pre-step` 处理器注册在遗忘处理器**之前**（修剪先行、便宜路径先跑；遗忘规划器随后重读 surface 看到已缩短输出）；`performPrune` 与 `performForget` 同构（step-gap 门、lastPruneDecision 内存态、`context/prune` 审计事件、trace 行）。
- mock harness（test/run.mjs）`surfaceOp.replace` 泛化为任意表面类型（对齐官方协议注释）。

### 14.3 验证

- `test/prune.test.mjs` **15/15**：原 9 项规划器契约 + 5 项执行器契约（E1 官方协议逐字段断言：影子事件紧邻替换、sourceEventSeqs、callId 保持、surface 节点数不变、shadowedTokenCount、charsRemoved；E2 partial 失败；E3 压缩活跃拒绝；E4 estimateMessage 注入；E5 真实 payload 形态）+ O1 `pruneHandledSeqs` 观测契约。
- 主套件 **389 无回归**；摊销门 **11/11**。

### 14.5 真实触发验证（2026-12-31 深夜，T-002 × B1，prune on / forget off）

Run `prune-check-T-002-multispan-ledger-B1-02`（attempt 1 因 overlay 重复键 YAML 解析失败报废，见 §14.6）：`status=completed`、**125.0s**、grade **4/4**、observer tokens 2,749,659（input 468,969 / output 24,306 / cacheRead 2,256,384）。验收分析器 `experiments/ab/check-prune.mjs` **8 项全 PASS**：

- **A1 审计**：`context/prune` ×2（audit seq 5/9），`context/prune-skipped` ×6（指纹化限流）。
- **A2 官方协议**：13 个 `compaction/prune` 影子事件**全部**紧邻单节点 replace（seq 138→139 … 251→252），`surfaceOp:{op:'replace',startSeq==endSeq}` 与 `shadowedRange/shadowedSeqs` 全匹配，`sourceEventSeqs:[seq]` 全部指向日志中真实存在的原 `tool/result`（originalFound=13/13，回放可恢复）。
- **A3 替换文本**：13/13 携带 `[pruned tool output` 标记 + sha256 指纹，单条 5,281 chars（4096 head + 1024 tail + marker）。
- **A4 tokenMeter/流兼容**：usage 正常产出全程无缺；事件流零 error 类型事件；stderr 无 prune 相关报错。
- **A5 双口径释放**：#1 = 7 节点 / 292,586 chars / est 73,147 tok / rewrite 18,798 tok（gate ratio 3.89）；#2 = 6 节点 / 264,652 chars / est 66,163 tok / rewrite 20,960 tok（ratio 3.16）。**官方影子计价总和 = 156,477 tok**（13 事件 `shadowedTokenCount` 之和），比 chars/4 est 高 12.3%（官方含消息包装计价）——双口径一致、量级相符。
- **Skip 归因阶梯可用**：6 条指纹记录覆盖全部拒绝原因（`no_eligible_results`（keep_last_n=2 保护）→ `amortization_gate_denied`（under_max 13→38 个）→ `below_trigger`），gate ratio 与 protectedCounts 全部落审计，无需重跑即可归因。
- **未覆盖项（如实记录）**：官方 compaction-basic 本次未触发（事件流仅 `compaction/prune`，无 `compaction/summary`），"surfaceOp.replace 与官方压缩叠加"的兼容性仍未验证；PR/F 双开臂时需观察。
- 功能无退化：3 真实用户轮次全收、判分 4/4、direction/completed 正常。

### 14.6 同期工程修复

- **run.mjs overlay 覆盖 upsert 化**：原实现把配置覆盖**追加**到 config 块尾部，而 `cordis.patch.yml` 已列出全部默认键 → 追加 `contextForgetEnabled` 即 YAMLParseError "Map keys must be unique"（attempt 1 真实暴露）。改为 `upsert(key, value)`：已列键**原地替换**、未列键插到 dataDir 锚点后。既有旗标 `--context-forget-threshold-chars` / `--context-retain-tail-nodes` / `--context-owner` 同样带此潜伏 bug，一并修复。
- **run.mjs 新增旗标**：`--context-forget-enabled=on|off`、`--context-prune-enabled`、`--context-prune-trigger-chars`、`--context-prune-max-chars-per-result`、`--context-prune-keep-last-n`、`--context-prune-amortization-factor`。
- **规划器拒绝落审计**：`performPrune` 拒绝分支原为内存态，真实 run 上"未触发"无法归因；新增 `context/prune-skipped` 限流审计（指纹 = reason|gate.ratio，变化才写）。
- **三臂正交观测字段预埋**：`lib/prune.js` 新增 `pruneHandledSeqs(session)`（影子事件 shadowedSeqs ∪ 替换 payload 指纹标记识别，形状无关）；forget 执行审计新增 `pruneOverlap:{handledSeqs, forgetCandidatesAfterPrune, overlapSeqs, overlapCount}`，forget-decision 采样新增 `pruneHandledCount`。PF 臂 `PF < P + F` 时可直接区分"候选重叠"与"相互抑制"。

### 14.7 剩余待办（按评审顺序更新）

1. ~~Prune 真实触发验证~~ **已完成**（§14.5，8/8 PASS）。
2. ~~T-002 sanity（harness 多轮）~~ 已完成（§13）。
3. **H1 扩到 10 任务**（T-002 exemplar 模式）——下一个动作，三臂前必须完成。
4. 三臂正交接线（臂组合 scoping：P / F / PF）+ 跑 10 任务；PF 臂引用 §14.6 观测字段；forget 释放量过小时正交性结论标注"证据弱"。
5. Phase 2 批量遗忘上线（§12.2 P-A/P-B/P-C 前置）。

### 14.8 P0 四项执行记录（2026-12-31 晚二轮）

**P0-1 compaction-basic × surfaceOp.replace 交互验证 —— 被账户余额阻塞（未完成）。**
- 设计已定：方向模式 + 遗忘关闭（`forget_disabled`）走 `_summarizeOnPressure → super.compactIfNeeded`（继承自 BasicCompactionEngine，即 stock compaction-basic 摘要体）；`--engine-threshold-ratio` 把压力阈值调到 prune 落地面之后越过。标定依据：13 个影子事件证实 tokenMeter 的 shadow 计价 = chars/4（4.00 精确），但 tokenMeter 的 measure 用真实 tokenizer（数字密集 dump 约 2.7 chars/token，实测为 chars/4 估值的 ≥1.74×）。`T-002` 估算 curve：t1 峰值 91,031 est（prune#1 在 t1 s15 落地）→ 17,885；t2 峰值 101,797 est。
- 尝试 run `prune-compat-T-002-multispan-ledger-B1-01`（ratio=0.091，base=95,420）：摘要 **在 t1 s11 触发（早于 prune#1 4 步）**，`compaction/summary`×2（摘要 LLM 调用成功），随后三轮 assistant 全部 `402 ACCOUNT_QUOTA / Insufficient Balance` 而提前失败（55s、grade 1/4、无 prune 执行——t1s11 审计 `amortization_gate_denied`，摘要后 `no_eligible_results`）。该 run 只证明：summary 路径在 direction-noforget 模式下可被压力触发且 checkpoint 正常产出（`compaction/start→summary→end`、checkpoint user/message），**未产生 replace 叠加**，不能作为兼容性结论。
- 阻塞证据：主账户（deepseek-account）余额耗尽；`DIRECTION_API_KEY`（deepseek-official 路由，`DEEPSEEK_API_KEY` 注入）余额 **¥0.23**（`/user/balance` 实查），T-002 级 run 约需 ¥1–2。**恢复后下一步**：充值后以 `--engine-threshold-ratio≈0.16`（base≈167.8k，位于 t1 峰值 ≈158k 与 t2 峰值 ≈177k 现实区间之间）重跑同命令；若仍早触发则加 `--context-prune-keep-last-n=1` 让 prune#1 提前到 t1 s13 落地、扩大 t1/t2 对比带宽；验收脚本 `check-prune.mjs` 需扩展 compaction/summary 段（shadowedSeqs 是否同时含原 seq 与 replacement seq、tokenMeter 是否重复计价、summary 的 sourceEventSeqs 回放）。
- 结论状态：**该兼容点仍未验，三处兼容不写"全过"。**

**P0-2 upsert 回归锁 —— 完成。** `run.mjs --selftest-overlay`（无 DSH 启动、零成本）：10/10 PASS（无重复键、`contextForgetThresholdChars: 120000` 原地替换且仅一条、prune/forget 开关、trigger/factor、两处 `thresholdRatio` 覆盖、未触碰键保默认、dataDir 指向 run 目录）。

**P0-3 harness 多轮注入 —— harness 层已支持（非任务层）。** `run.mjs`：`driveTurns`（session/query→session/wait 逐轮，L464）、任务 `<id>.turns.json` 加载与 `requiredRealUserTurns` 校验（L60–72）、`turns-log.json` 落盘（L578）、单轮路径与历史 48 runs 字节级一致（selftest T2 覆盖：单轮严格 query+wait 两次调用）；T-002 run 产出 3 条 turns-log（turnIndex 1/2/3）。任务 `.txt` 仅在无 turns 文件时作单轮兜底。

**P0-4 F 臂（prune 关 / forget 开）释放量摸底 —— 完成（不耗真 run，扫全部历史审计）。**

| Run | forgets | 释放 tokens | 场景 |
|---|---:|---:|---|
| h1-T-002-multispan-ledger-B1-02 | 2 | **151,900** | T-002 exemplar（3×~78k dump 分段）→ F 臂非 2k 级 |
| context-pilot-priority-emitter-B1-01 | 5 | 56,893 | 中等自然增长任务 |
| v06-direction-final-v06-phased-B1-01 | 2 | 2,246 | 老 v06 任务（2k 级来源） |

- 判定：**F 臂释放量由任务压力结构决定**；T-002 这类 exemplar 任务上 F 臂 = 151,900 tok（≈ pressure line 734,003 的 20.7%），不满足"仍 2k 级"。→ 排序决策：**先扩 H1（保持 exemplar 压力段设计）→ 直接进三臂**；Phase 2 不是三臂的前置。保留条件：若 10 个任务中出现 F 臂释放量弱（< 阈值 5% pressure line）的任务，该任务的正交性证据标"弱"，不能靠它下正交结论；v06 式低压力任务（2k 级）的场景由 Phase 2 覆盖。

### 14.9 阻塞与下一步

- **当前唯一硬阻塞**：账户余额（402 ACCOUNT_QUOTA）。所有真 run 类动作（P0-1 重跑、H1 扩任务后的验证、三臂）需先充值。
- 立即能做的（零真实调用）：H1 扩任务（fixtures + turns + 判分器，模板复用 T-002，用 `--selftest-turns`/判分闭环自检）；三臂 scoping 接线（给 run.mjs 加 P/F/PF/基线臂与 `contextPruneEnabled`×`contextForgetEnabled` 组合，plan-only 验证 patch）。

### 14.10 P0-1 补跑（充值后，2026-12-31 20:50）：compaction-basic × surfaceOp.replace 兼容性 **6/6 PASS**

- 命令：`--mode=prune-compat --tasks=T-002-multispan-ledger --arms=B1 --provider=deepseek-account --model=deepseek-flash --context-prune-enabled=on --context-forget-enabled=off --engine-threshold-ratio=0.166`。
- 标定：用成功 prune run 的 `observer/usage` 逐 attempt 真实 prompt 曲线（tokenMeter 同口径）替代 chars/4 估算——t1 峰 159,446（prune#1 落 t1 s15）、t2s4=188,088（prune#2 前）、t3s4=218,529。base=0.166×1,048,576=174,064 落在 (159,446, 188,088) 内 → 摘要必在 prune#1 replace 之后、prune#2 之前触发。
- run 结果：`prune-compat-T-002-multispan-ledger-B1-02`，119.6s、**grade 4/4、tokens 2,562,769**、status completed。
- 事件时序：`compaction/prune`×6 + tool/result replace×6（seq 145–155，一次 `context/prune` 审计）= t1；`compaction/summary@251`（turn2，覆盖 8..241，覆盖全部 6 个剪后节点）→ checkpoint user/message@252（replace 8..241）→ system/message@255 重写；`compaction/summary@345`（turn3）→ checkpoint@346。两次摘要 LLM 调用 usage 170,194 / 190,676 tokens 正常。
- 验收（`check-compat.mjs`，K1–K6 全 PASS）：
  - K2 摘要发生在 prune replace 之后且覆盖剪后节点（overlap=[145,147,149,151,153,155]）；
  - K3 全部 shadowedSeqs / sourceEventSeqs / checkpoint 区间事件均可回放；
  - K4 **不重复计价**：summary `shadowedTokenCount` 99,621/109,363 vs 剪后 surface chars/4 估算 91,485/107,621（ratio 1.09/1.02）；若按原文（~50k chars 原文×6）应 ~3×；
  - K5 checkpoint replace 紧邻 summary 且覆盖 shadowedRange；K6 无错误/配额事件、stderr 干净、status completed、grade ok；
  - 摘要后 surface 立刻缩小（t2 prompt 168,230→45,971；t3 187,842→30,837），摘要后无 prune 触发（9 条 `context/prune-skipped`），后续运行健康。
- 结论：**三处兼容全部有实证**（tokenMeter 影子计价、回放 sourceEventSeqs、compaction-basic 遇 replace）。`check-compat.mjs` 留作 PF 臂复验。
- 顺带：`DIRECTION_API_KEY` 已失效（/user/balance 401），主账号 deepseek-account 已恢复；本轮 run 未触发 forget（forget off）。

**P0 四项全部完成**（P0-1 本轮通过；P0-2/P0-3/P0-4 见 §14.8）。下一步（零成本先行）：H1 扩 10 任务 + 三臂 scoping 接线。

### 15. H1 扩任务 + 三臂 scoping 接线（2026-12-31 晚）

**三臂 scoping（run.mjs）**：新增臂 `P`（prune-only）/ `F`（forget-only）/ `PF`（both）/ `B`（baseline both-off），四臂均挂载方向层，仅两个 context gadget 组合不同；臂 scoping 在 CLI 覆盖之后**确定性**落 patch（`contextPruneEnabled` × `contextForgetEnabled` upsert 原地替换）。`--selftest-arms` **16/16 PASS**（含 CLI 冲突旗标下臂胜出、direction 层挂载、thresholdRatio 保持默认 0.7×2）；`--selftest-overlay` 仍 10/10。

**H1 任务扩到 10 个 exemplar 多轮任务**（T-002 保留；新增 T-003…T-011 由 `experiments/h1/tools/gen-multispan-tasks.mjs` 参数化生成，结构同源、域词/字段/指令值/轮次/大小独立）：

| 任务 | domain | mode | 轮次 | 行/段 | 字段 | 指令值 |
|---|---|---|---:|---:|---|---|
| T-003-csv-parser-overlay | 数据管道 | code_change | 3 | 3600 | rowLimit | 4137/8291/11549 |
| T-004-interval-merge | 日志聚合 | code_change | 4 | 3600 | mergeWindowMs | 3329/7477/10103/13907 |
| T-005-inventory-cursor | 库存游标 | code_change | 3 | 4800 | cursorTtlMs | 5273/8809/13171 |
| T-006-priority-emitter | 事件调度 | code_change | 4 | 4200 | priorityWeight | 6011/9433/12391/15559 |
| T-007-semver-compare | 依赖升级 | architecture_review | 4 | 3600 | minVersionBump | 2687/6709/10037/12799 |
| T-008-template-engine | 模板渲染 | code_change | 5 | 3600 | maxDepth | 3109/6053/9091/11777/14341 |
| T-009-token-bucket | 限流控制 | code_change | 5 | 4200 | refillPerSec | 4519/7873/10889/13451/16273 |
| T-010-topo-sort | 依赖拓扑 | architecture_review | 3 | 4800 | topoOrder | 3827/7561/11119 |
| T-011-cache-consistency | 缓存一致性 | architecture_review | 5 | 3600 | maxStaleMs | 2971/6359/9043/12011/14827 |

（每个任务 ~55 chars/行 → 段 token 估算 ≈ 行数×55/2.7；压力谱：3 段 ~200k tokens 档 → 5 段 ~400–500k 档；T-001 保留为功能正确性用例，不计入 exemplar 统计。）

**离线闭环自检**：`selftest-multispan.mjs` **45/45 PASS**（每任务：初始态 1/4（2 pass/3 fail）→ 模拟解题 4/4；dump 每段恰一条匹配 hidden directive；fixture 与规范 workspace 一致）；`validate-tasks.mjs`：**12 definitions valid**（11 runnable + 1 template）。

**三臂 pilot（T-002 × B/P/F/PF）**：见下节运行结果。


### 16. 三臂 pilot（T-002 × B/P/F/PF）+ 阈值标定（2026-12-31 21:00）

**接线**：见 §15；`check-3arm.mjs` 逐 run 校验臂 scoping（patch 开关、`context/prune` / `context/forget` 审计、compaction 事件、token）。

**Pilot 结果（`--mode=h1-3arm-pilot --arms=B,P,F,PF --reps=1`，T-002，全部 grade 4/4）**

| 臂 | prune exec | forget exec | summary | prune 释放(est tok) | forget 释放(tok) | total tokens | dur |
|---|---:|---:|---:|---:|---:|---:|---:|
| B | 0 | 0 | 0 | 0 | 0 | 5,532,737 | 90.6s |
| P | 1 | 0 | 0 | 80,446 | 0 | 6,937,556 | 170.7s |
| F | 0 | 2 | 2 | 0 | 123,262 | 7,980,808 | 133.1s |
| PF | 3 | 0 | 0 | 219,211 | 0 | 2,844,420 | 111.7s |

Scoping 验收：B / P / F PASS；**PF 的 forget=0**（naive 预期 >0 的 FAIL）。

**PF forget 未触发 = 机制性抑制（非接线 bug）**：PF 审计 `context/forget-decision`×4 全部 `below_threshold`，候选 12,686→13,408→**134,776（封顶）**→134,776，required **200,704**（contextForgetThresholdChars 200,000 + 704 开销）。prune 把每段 ~330k chars dump 剪为 5.3k 字符（6 节点），forget 候选池被压到 134,776 < required → 默认阈值下 PF 臂 forget 永远无法触发；`pruneHandledCount` 观测正常（12→24）。即 **prune 对 forget 的间接抑制（顺序依赖）**，与评审预判一致：`forget_ceiling_after_prune=134,776 < required=200,704`。

**阈值标定（`--mode=h1-3arm-cal --arms=PF --context-forget-threshold-chars=120000`）**：required=120,832；prune 3 次（206,027 est tok）、**forget 1 次**（30,611 tok / 122,444 chars / 19 nodes）、grade 4/4、96.8s、1.24M tokens。forget 审计 `pruneOverlap`: handledSeqs=12、forgetCandidatesAfterPrune=19、**overlapSeqs=6**（seq 111..121）→ 重叠量真实可观测。

**结论**：① 四臂接线与 scoping 生效；② 默认阈值下 PF 的 forget 被 prune 抑制（默认配置下两者是替代关系，正交性不成立）；③ forget 阈值降至 120k 时 PF 可双开，且可见 6/19 节点重叠；④ 单 rep 跨臂 tokens 波动大（2.84M–7.98M），不能据此下成本结论。

**待定（全量 10 任务跑批前需定口径）**：默认阈值（测抑制/替代 → PF≈P、F 独立）或统一 120k（测加性 + overlap）。全量为 9 个新任务 + T-002，各 4 臂。

### 17. 新生成任务的真实 DSH 可用性验证（T-011 × 臂 B，2026-12-31 21:12）

- `--mode=h1-task-sanity --tasks=T-011-cache-consistency --arms=B`：`status=completed`、**grade 4/4**、228.6s、**16,962,550 tokens**。
- turns-log 5 条（turnIndex 1..5）→ 5 轮 driveTurns 全收；direction 审计出现 **`architecture_review`**（mode 关键字路由生效）；compaction/summary ×1（臂 B 双关时 engine 溢出摘要兜底）；无 error/配额。
- 结论：生成器产出的新任务在真实 DSH 上可运行、可判分、mode 可被正确识别。
- **成本警示**：5 轮任务单 run ≈17M tokens（3 轮 T-002 为 5.5–8M）；全量 10 任务 × 4 臂 × 1 rep 粗估 **~400M tokens 量级**（~2h），需先定口径（默认阈值 vs 统一 120k）与规模。

### 18. 4 任务 × 4 臂 × 2 reps 子集跑批（统一 forget 阈值 120k，2026-12-31 21:45 完成）

**口径**（评审定：统一 120k 测机制交互，不冒充部署结论；部署结论用默认 200k 小规模对照，见 §19）。
跑法：`--context-forget-threshold-chars=120000`，四任务 T-002（3 轮 code_change）/ T-007（4 轮 architecture_review）/ T-009（5 轮 code_change）/ T-011（5 轮 architecture_review），`--arms=B,P,F,PF --reps=2`，4 个并行 job（各任务独立 `--mode=h1-3arm-120k-tXXX`，避免 summary 写竞态）。32/32 run：**completed、grade 4/4、scoping 0 FAIL**。

**每 run 结果**（pRel/fRel/ovl 单位 est tokens；tok 为 totalTokens；全量见 `experiments/ab/results/h1-3arm-120k-sweep.json`）

| 任务 | B tok | P tok / pRel | F tok / fRel | PF tok / pRel+fRel / ovl |
|---|---|---|---|---|
| T-002 | 0.45M, 11.30M | 6.09M,3.32M / 139k,220k | 5.73M,9.16M / 74k,64k | 2.87M,4.20M / 196k+31k,229k+62k / 5k,11k |
| T-007 | 1.28M, 12.22M | 6.46M,3.22M / 394k,0 | 20.11M,10.68M / 101k,146k | 3.23M,1.41M / 107k+0,0+30k / 6k,0 |
| T-009 | 1.77M, 11.11M | 1.11M,7.20M / 0,597k | 29.42M,1.01M / 96k,0 | 8.85M,5.05M / 362k+98k,536k+127k / 19k,34k |
| T-011 | 0.76M, 23.83M | 3.35M,4.09M / 0,542k | 1.62M,3.28M / 35k,0 | 10.91M,0.70M / 397k+123k,0+0 / 22k,0 |

**臂均值**：B 7.84M（med 6.44M）、P 4.35M（med 3.72M）、F 10.12M（med 7.44M）、PF 4.65M（med 3.72M）；32 run 合计 **215,762,432 tokens**（input 8.7% / cacheRead 90.9% / output 0.4%）。臂间 token 差被少数长尾 run 支配（如 F 29.4M、B 23.8M），2 reps 不足以做成本结论；仅方向性观察：P 在 4/4 任务 token 均值低于 B，PF 3/4 低于 B，F 1/4 低于 B。

**三条扩全量判据（全部 PASS）**

1. **PF forget 触发率**：**7/8 = 87.5% ≥ 50% PASS**。条件在 prune 激活：**prune 激活的 6 个 PF run 里 forget 全部执行（6/6 = 100%）**——120k 下 prune 未抑制 forget。机制激活率整体：prune P 5/8、PF 6/8；forget F 6/8、PF 7/8。
2. **重叠不主导**：PF 臂 overlap 释放 **96,051 tok** / 总释放 **2,328,125 tok** = **4.1%**（< 50% PASS）；占 forget 释放 501,110 的 19.2%；逐 run 为总释放的 0–5.1%、forget 的 0–26.5%（`overlapSeqs` 节点在 prune 后仅剩 ~5.3k chars）。
3. **任务间方差可控**：total tokens 的 between-task vs within-rep F 比：B 0.08 / P 0.04 / F 0.35 / PF 0.29（均 < 1，任务间差异小于 rep 噪声）→ 无任务设计主导的方差 PASS。释放量按任务稳（P 179k/197k/298k/271k）。

**加性（PF vs P+F，释放量）**：聚合 PF 2,328,125 vs P+F 2,407,446 → **0.97**（残差 −3.3%，与重叠记账方向一致）；逐任务 ratio 1.04 / 0.26 / 1.62 / 0.90（受单 run 机制激活随机性影响，2 reps 下不可分辨）。

**新发现（设计风险，记录但不阻塞扩张）**：约 25–38% 的 run **机制根本没激活**（prune/forget 无执行），根因是 agent 策略差异而非机制缺陷——例如 T-011 PF-02 全程用 shell 命令与小文件 `read`（tool/result 最大 3,301 chars、总 27k），从未整读大 dump，审计 `context/prune-skipped: no_eligible_results`、forget 候选 ≤ 52k < 120,832；T-011 P-01 走了 36 次子代理调用。即**任务压力可被"绕过"**（直接 shell 过滤或子代理），造成巨大的 run 间 token 方差（同 cell 0.45M vs 23.8M）。臂随机化下估计仍无偏，但成本结论在 2 reps 下功效很低；释放量/重叠/激活条件类结论更稳。

**判定：三条全部满足 → 按评审口径扩到 10 任务 × 4 臂 × 2 reps（复用本轮 4 任务 32 run，仅补 6 新任务 × 8 = 48 run）；默认 200k 部署对照补 F/PF × 4 任务 × 1 rep = 8 run（B/P cell 与阈值无关，复用 120k 臂）→ 合计 56 新 run，已启动（§19 记结果）。** 口径保留：120k 结果只作机制交互结论；激活率与方差作为新指标随轮次报。

### 19. 扩充跑批（56 run 计划）——**在 47 个有效 run 后账户余额耗尽，部分完成**

- 启动：6 个新任务（T-003/T-004/T-005/T-006/T-008/T-010）各 4 臂 × 2 reps，与 200k 部署对照（4 任务 F/PF × 1 rep = 8 run）并行 7 job。
- 结果：**47 个有效 run**（32 sweep + 13 新任务 + 2 部署对照）；**38 个 run 因 `ACCOUNT_QUOTA 402 Insufficient Balance` 失败**（status=completed_with_error_finish / grade 1/4，均在 11–15s 内耗尽失败）。本轮 family 共消耗 **303,640,933 tokens**（含失败尝试 6,826,197），账户清零。
- 已隔离：38 个失败目录移至 `experiments/ab/results/quarantine-quota-20261231/`（不参与分析）。
- 有效新任务 run（13/48）：T-003 P-01、PF-01；T-004 B-01、P-01、PF-01；T-005 P-01、PF-01；T-006 P-01、PF-01；T-008 P-01、PF-01；T-010 P-01、PF-01。缺失 35 个：各任务 B/F 臂与全部 rep2。
- 有效部署对照（2/8）：T-002 F-01（6.67M tok）、T-002 PF-01（4.08M tok）。**T-002 PF@200k**：prune 3 次、**forget 0 次**、`context/forget-decision`×4 全部 below_threshold（候选峰值 160,827 < required 200,704）→ 与 pilot 一致，部署口径下 PF 的 forget 被抑制（方向性确认）。
- 新任务激活观察（单 run）：T-003 P prune 3 / PF prune 0、forget 1；T-004 PF prune 0、forget 1；T-005 PF prune 3、forget 2；T-006 PF prune 1、forget 1；T-008 PF prune 3、forget 3；T-010 PF 均未触发（候选 115,946 < 120,832）。多数有效 PF run 出现 `compaction/summary` ×1–3（引擎溢出摘要路径），与 replace 共存的兼容路径在新任务上也出现。
- **未完成 41 run**（35 扩充 + 6 部署对照）；充值后按原命令续跑（`--mode=h1-3arm-120k-tXXX --arms=B,P,F,PF --reps=2`；`--mode=h1-3arm-200k-dep --tasks=T-007,T-009,T-011 --arms=F,PF --reps=1`）。续跑会用 attempt 编号继续，不影响分析。

### 20. 阶段 2 补跑完成（2027-01-01，88 个有效 run，全部 4/4）

- 补跑方式：先串行（t003/t004/t005/t006/t008 补完、t010 补至 6/8），中途因用户指令改为并行；t010 与 200k 对照收尾使用阿里云百炼 API Key 路由（见下）。两次用户中断期间留下的 3 个半成品目录（t005 P-02、t010 B-02、t010 P-02）已移入 `results/quarantine-interrupted-20270101/`；9 个 401 失败目录已移入 `results/quarantine-auth-20270101/`，均不参与分析。
- 路由变更：主账户（`deepseek-account`）配额再次耗尽后，按用户要求改用 `--provider=bailian --model=deepseek-v4.1-flash`（阿里云百炼 DashScope 兼容模式，`run.mjs` 在 `provider === 'bailian'` 时追加 `@deepseek-ai/dsh-llm-pi-ai/provider` 路由条目，apiKeyEnv 复用 `DEEPSEEK_API_KEY`，compat.thinkingFormat=deepseek）。受影响的 8 个 run：t010 B-02/P-02 与 200k 对照 T-007/T-009/T-011 × F/PF。其余 80 个 run 均为 `deepseek-account/deepseek-flash`。**同一实验存在跨 provider 混合，token 可比性列为口径限制**。
- 120k 扩容 6 任务（T-003/T-004/T-005/T-006/T-008/T-010，48 run，全部 4/4）按臂均值/中位：B 10.32M/7.33M，P 5.67M/4.25M（均值 −45%、中位 −42%），F 13.88M/12.83M（+34%，单开更贵），PF 5.86M/3.25M（均值 −43%、中位 −56%）；C1（PF forget 触发）11/12=91.7%，C2（overlap 释放占 PF 总释放）3.0%，PF prune 激活 8/12，F forget 激活 10/12。
- 120k 全量 10 任务 × 4 臂 × 2 reps（80 run，644.5M tokens，全部 4/4）：B 9.33M/6.66M，P 5.14M/4.02M（均值 −45%、中位 −40%，9/10 任务低于 B），F 12.38M/11.46M（+33%），PF 5.38M/3.72M（均值 −42%、中位 −44%，8/10 任务低于 B）；PF 对 P 均值 +5%、中位 −7%（无叠加收益）；C1 18/20=90%，C2 3.5%，PF prune 激活 14/20、forget 激活 18/20；F 单开 forget 激活 16/20。B 臂 6 次原生摘要、F 臂 37 次、PF 36 次。
- 200k 部署对照（T-002/T-007/T-009/T-011 的 F/PF × 1 rep = 8 run，78.0M tokens，全部 4/4）：F 均值 10.84M/中位 11.33M（forget 激活 3/4，6 次）；PF 均值 8.65M/中位 8.84M，prune 4/4 任务触发（21 次）、forget 仅 1/4 触发（T-011 2 次）→ 相对 120k 的 90% 触发率，**默认 200k 阈值下 forget 基本被抑制**，部署价值约等于仅 prune。200k 未跑 B/P 臂，不能分离单纯 prune 的效应（按原口径仅作部署方向性对照）。
- 全家族 88 run 累计 722.5M tokens（cacheRead 92.0%）。结论仍为方向性：2 reps、跨路由混合、激活率受 agent 策略（子代理/过滤读取绕过大 dump）影响，不能下统计结论；Phase-2 共享门控（docs/PHASE2-SHARED-AMORTIZATION-GATE.md）尚未接入代码。

### 21. G1 门控离线回算（2027-01-01，88 run / 81 条 forget）

- 工具：`experiments/ab/recompute-forget-gate.mjs`（重放 `events.jsonl` 的 append/replace surface fold + 审计 `context/forget`）；产物 `experiments/ab/results/forget-gate-recompute-20270101.{json,md}`。范围：38 个 run 的 81 条 `context/forget`（F 43、PF 38）。
- 重建设施校验：C-A `shadowedSeqs` 的 `Σ nodeChars` == `detail.shadowedChars` **81/81**；C-B 复算 `context/prune` 的 `cacheRewriteTokens` == 审计值 **112/112**；C-C `round(cum[start]/4)` == `cache.startTokenOffset` 69/81（12 例偏小 5.6k–83.5k chars，全在 start 之前，不影响 release/tail，该字段不可跨实现比对）。
- **结果 A（初稿 §2 字面口径，rewrite 含被遮蔽 span）：ratio 0.66–0.98，门控 factor=1/1.5/2 均 0/81**——结构性恒拒（release < shadowed ≤ rewrite），照字面实现会让 F/PF 的 forget 全部失效、与现有 88 run 不可比。
- **结果 B（与 prune 一致口径，rewrite = tombstone + endIdx 之后 tail）：ratio min 1.95 / p25 3.87 / 中位 13.17 / p75 17.43 / max 45.89；factor=2 通过 80/81=98.8%**（唯一拒绝：T-011 PF-01，ratio 1.95，tail 61.8k chars / 7 节点）；F 43/43、PF 37/38；边界带 ratio<2.5 集中在 T-006/T-009（tail ≈ 58–60k chars）。
- 决定：§2/§3.1/§7 口径已按结果 B 修正（`rewriteChars = tombstoneChars + cum[n] − cum[endIdx+1]`），factor 维持 2；结论是**摊销门在 forget 路径近乎无约束（只拒 1/81 边界样本），不能替代 G1 的"时机判据"（读/引用计数）**。
- 用户决定弃用阿里云百炼 API Key：已从 `experiments/ab/run.mjs` 移除 `--provider=bailian` 路由分支；此前经该路由完成的 8 个 run 保留为历史数据（跨 provider 口径限制不变）。
- C-A/C-B 回归夹具固化（2027-01-01）：回放核心抽至 `experiments/ab/lib/forget-gate-replay.mjs`（`recompute-forget-gate.mjs` 改为引用；重跑 88 run 产物与已提交报告除 `generatedAt` 外逐字节一致）；`experiments/ab/snapshot-forget-gate-fixtures.mjs` 从 raw 导出 3 个 120k run（T-008 F-01 纯 forget 1 条；T-011 PF-01 4 forget + 4 prune，含唯一 factor=2 拒绝 seq 33；T-009 PF-02 4 forget + 6 prune 临界带）到 `experiments/ab/fixtures/forget-gate-golden/`（events/audit gzip + golden.json，约 3.6MB）；`test/forget-gate-calibration.test.mjs` 12 项（C-A 9/9、C-B 10/10、golden 逐条深比较、§8 锚点）已加入 CI test job。变异校验：破坏 `nodeCharsOf` 的 user/message 分支 7 项红、破坏 prune 文本尺寸 5 项红，还原 12/12。
- G1 时机信号回算（2027-01-01，G1 follow-up）：`experiments/ab/lib/forget-gate-replay.mjs` 为每条 `context/forget` 补 `readCount`（`(nodeSeq, planSeq)` 内 `assistant/message` 步数，span 顶层取最热节点；`timing.{min,median,max,perNode}`）与 `lastReferencedSeq`（资源键 = 归一化 file_path/path/command/apply_patch 目标，短于 6 字符不参与；tool/result 经 toolCallId 继承 call 键；引用 = 后续 tool/call 参数或 assistant/user 可见 text 包含键或 basename；仅回看 plan 之前，tool/result 之外恒 null；`timing.{referencedNodes,lastReferencedGap,perNode}`）。全量 88 run / 81 forget：readCount min 3 / 中位 8 / max 22；span 级 referenced 81/81=100%，节点级 503/2033=24.7%（tool/result 内 503/902=55.8%）；gap min 3 / 中位 8 / max 33。按臂：F readCount 中位 7 / gap 中位 10；PF readCount 中位 12 / gap 中位 8（max 33）。产物 `results/forget-gate-recompute-20270101.{json,md}` 增 `overall`/`byArm` 的 timing 字段；golden 夹具重生成（golden.json 含 timing），`test/forget-gate-calibration.test.mjs` 12→14 项（timing 结构与锚点）。读法：span 级引用无区分度不能做门，区分度在节点级与 gap；字段预测力待 G2 再引用任务。未改运行时（index.js / 审计 schema 不动）。
- 运行时接入（2027-01-01）：口径/实现抽为共享模块 `lib/forget-timing.js`（`computeForgetTiming` / `collectSessionEvents` / `forgetTimingForSession` / `resourceKeyOfCall` / `keyAliases` / `normalizeText`），离线回放 `experiments/ab/lib/forget-gate-replay.mjs` 改为引用（88 run 回算 JSON 除 `generatedAt` 外逐字节一致，371,682 B）。`index.js#performForget` 在 `executeForgetRange` 成功后以 `planSeq = result.startSeq`（本次 `compaction/start` seq）计算，写入 `context/forget` 审计 detail：顶层 `readCount`（span 最热节点）与 `lastReferencedSeq`（span 最晚前置引用，可为 null），以及同构 `timing`（`planSeq` / `readCount{min,median,max}` / `referencedNodes` / `lastReferencedSeq` / `lastReferencedGap` / `perNode[{seq,type,key,readCount,lastReferencedSeq}]`）；异常或会话无 `eventAt` 时 `timing=null`，不影响遗忘；**只记录字段，不参与门控**。新增 `test/forget-timing.test.mjs`（4 项：资源键/别名、合成流窗口边界与 reasoning 排除、会话适配、3 个 golden run 上运行时入口 == 离线 replay timing 逐字节）与 `test/forget-timing-runtime.test.mjs`（1 项：真实 `apply()` + `/direction forget` + 临时 DSH helper 桩，校验 audit 字段与 `planSeq === compaction/start seq`），均已加入 CI。

### 22. 方向重写与状态数据文件（2027-01-01）

- 推送：`main` 的 17 个本地提交推送到 `origin/main`（`82258c2..f605034`），本地与远端同步；未纳入工作区既有 WIP（clearance/cache-feedback 等）。
- 方向重写：新增 `docs/DIRECTION-20270101.md`，结论为「时机判据（节点级 readCount / lastReferencedSeq、gap）优先，摊销门退居兜底与计量，先 G2 再引用任务验证预测力，再接 Phase-2 门控、再做 G3 剂量梯」；`docs/V0.5-optimization-direction.md` 顶部加跳转提示，其 §11 优先级以新文为准。依据：H1 四臂 88 run（120k prune 中位 −40%、forget 单开 +33%、PF≈P；200k forget 仅 1/4 任务触发）与 G1 回算（一致口径 factor=2 通过 80/81；timing 节点级引用 24.7%、span 级 81/81）。
- 数据文件：仓库根新增 `STATUS.json`（schema `dsh-direction-layer/status@1`），记录基线提交 `f605034`、测试数据（干净 checkout：run.mjs 389、amort 11、prune 15、calibration 14、timing 4、timing-runtime 1，均通过；3 个 validator 通过；engine-smoke 11 未重跑）、H1 与 G1 实验汇总、当前现状（currentState）与未来期望（G2/G3/Phase-2/功效补强及明确不做项）。
- 校验口径：本轮测试数据取自 `f605034` 的干净 worktree（与 GitHub Actions checkout 一致）；工作区 WIP 的测试计数（run.mjs 421 等）不计入 `STATUS.json`。
- README 介绍重写（2027-01-01）：顶部加「当前方向（2027-01-01 重写）」提示条指向 `docs/DIRECTION-20270101.md` 与 `STATUS.json`；新增「当前方向与现状（2027-01-01）」章节（证据/已落地/观测分布/下一步/测试基线）并进入目录；创新点 6 补充遗忘时机观测字段（readCount / lastReferencedSeq / timing）；§十二 的 4 臂正交子实验表述由「进行中」改为「已完成 88 run」并指向新章节。提交仅包含上述 README 改动（按 HEAD + 本次改写生成 blob），工作区既有 README WIP（clearance/cache-feedback/配置 36 项）保持未暂存。
