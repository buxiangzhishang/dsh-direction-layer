# P1 实验方案：遗忘强度与重检索抖动（A 层诊断 + 剂量-反应预注册）

状态：**方案冻结，尚未开始长程实验**。本文件同时是 A 层实施 spec 与 P1 预注册草案；开跑第一轮前只允许修改“未冻结”的事项，任何结果相关调整必须记录为方案偏离。

> 2026-12-30 对齐：核心价值 **H1**（方向层净价值）与本文件 **H2/P1**（遗忘强度剂量-反应）分开；共享任务 schema、`protected_constraints`、`scoping_assertions`、三臂定义与判分器隔离见 [H1-P1-long-horizon-task-spec.md](H1-P1-long-horizon-task-spec.md)。P1 只使用 `direction-full` 的阈值臂；本文原来的“H1（方向性）”以下改称 **P1-H1**，避免与核心价值 H1 混淆。

## 0. 已冻结的三项决定（2026-12-30）

| 决策 | 冻结值 |
|---|---|
| P1 主因子 | **`contextForgetThresholdChars`**（字符阈值；越低 = 遗忘越激进）。其余参数固定；`contextForgetMinStepGap` 只在第二轮作为次要因子加入 |
| 第一轮规模与目的 | **3 档 × 20 个长程任务**，只做 dose-response 方向性验证与方差估计；**不估计、不宣称拐点/阈值** |
| 主指标 | **rehydration incidence（tombstone 重检索率）**：被 recall 过的 tombstone 数 / tombstone 总数（同时报告事件数/100 steps 与 `rehydrationTokens`） |
| 约束违背率 | 由 `protected_constraints` 的独立 checker 计分（共享任务规格）；checker 未覆盖的旧任务才标 proxy（用户显式纠错、返工、`done_ready` 中 constraint 类），proxy 不得升格为主指标或用于因果结论 |
| 拐点确认 | 第二轮 **5–6 档 × 50+ 配对 run**，预注册 hinge/分段回归 + bootstrap 拐点区间，才允许讨论候选阈值 |

其余冻结项：

- **主因子之外固定**：`contextOwner=direction`、`thresholdRatio=0.7`、`headroomTokens=32768`、`contextForgetEnabled=true`、`contextForgetMinStepGap=3`、`contextRetainTailNodes=4`、`contextForgetCacheBlockTokens=512`、`briefBudgetChars=1400`、`allowHighRiskAutoPromote=false`；统一模型与路由、`reasoningEffort=high`、`maxTokens`、工具集、审批策略与单 run 超时。`thresholdRatio` 自 2026-12-30 开源默认改为 0.7；P1 各 arm 必须固定同一值，不得随遗忘强度档位变化。**注意触发边界**：direction 的常规自动遗忘由 Host 按 `contextForgetThresholdChars` 触发，`thresholdRatio` 只约束统一引擎 pressure / 标准回退路径，因此 P1 的剂量-反应主要来自 `contextForgetThresholdChars`，不是 0.7。
- **`rehydrationEscalationThreshold` 的处理**：P1 实验期间固定为 **20（配置允许的上限）**，并记录是否触发升级；primary 只看升级前的 recall 行为。不能在各 arm 间用不同 escalation 设置。
- **阈值候选（pilot 校准，不是结论）**：第一轮暂定 `contextForgetThresholdChars` 三档为 **80000（低强度）/ 30000（中强度）/ 8000（高强度）**。在正式第一轮前允许用 1–2 个 scoping run 调整档位以确保高强度臂确实产生 `context/forget`（只看事件是否发生，不看结果指标），调整须写入 manifest。
- **自预填（self-prefill / dsh-ai-voice）与 context governor 分开**：self-prefill 测的是 staged assistant 文本对单题/写作的影响；P1 测的是 Forget/Prune/Promote 对长程状态的影响。两套数据、两套指标、两套结论，不互相引用为证据。

## 1. A 层：慢变量场诊断脚本

入口：`scripts/field-diagnostics.mjs`（只读，不写审计/用量/状态）。

```powershell
# 默认真实目录：$DSH_HOME/direction-layer/sessions
node scripts/field-diagnostics.mjs

# 也可扫描实验产物（递归找 sessions/*.jsonl，忽略 usage）
node scripts/field-diagnostics.mjs --dir=<raw-root>

# 机器可读输出（供后续统计）
node scripts/field-diagnostics.mjs --dir=<raw-root> --json
```

数据源：

- `sessions/<sessionId>.jsonl`：审计记录（`type`、`at`、`state`、`detail` 等）；取每条记录的事件计数与最后一条带 `state` 的快照。
- 同级 `usage/<sessionId>.jsonl`：用于 `steps`（不同 `turn:step` 的 attempt 数），从而计算每 100 steps 的事件率；缺失时对应比率输出 `—`，不伪装成 0。

脚本输出两类指标：

- **慢变量**：`verified_facts` 的 active/stale/disputed、`decisions` active/total、`constraints` active/total、`staleFactRatio`。
- **粗粒化/失稳代理**：`tombstones`、`forgottenChars`、`forgetEvents`、`recallEvents`、`rehydrations`、`rehydrationTokens`、`escalations`、`tombstonesRecalled`、`tombstoneRecallProbability`、`forgetPer100Steps`、`recallPer100Steps`、`memoryEventsPer100Steps`；以及 `isDoneReady` 的 `blockers`。

### pipeline_status（区分“没数据”与“跑了但为零”）

| status | 含义 | 处理 |
|---|---|---|
| `no_audit_files` | 指定目录下没找到 `sessions/*.jsonl` | 数据缺失，不能解读为稳定 |
| `missing_fields` | 文件存在但无可解析记录/无最终 `state` | 修数据/格式，不进入统计 |
| `no_memory_data` | 有合法旧状态，但没有 V0.5 `memory` 字段或 memory 事件 | 这是旧会话；不能把 0 事件当作遗忘稳定 |
| `ok_no_activity` | 有 memory 字段，但 forget/recall/promote/conflict 等事件全为 0 | **管线跑通但无活动**；P1 需要新增长程数据或先触发遗忘 |
| `ok_with_events` | 至少一个 memory/forget/recall/promote/conflict 事件 | 可进入 P1 分析；仍看事件量是否足够 |

脚本同时打印 `p1_readiness` 与显式的 **NEGATIVE RESULT** 文本：如果 `forget=0` / `recall=0`，必须输出“pipeline ran but no useful activity”，不能输出“无抖动 = 稳定”。2026-12-30 在真实 `~/.dsh/direction-layer/sessions` 上运行结果：`pipeline_status=ok_no_activity`、`forget=0`、`recall=0`、10 个文件中 9 个 `no_memory_data`；在 A/B/v06 pilot raw 上：40 个文件、`forget=7`、`recall=0`、`P1_partial`。因此 **P1 必须新增长程 run**。

## 2. P1 假设与设计

### 与 H1 的关系

H1 先回答“方向模式整体是否值得约 2× token”；P1（H2）只在 H1 的任务、判分器与触发标定完成后运行，不能在 H1 无净收益时用“最优遗忘阈值”替代核心价值结论。H1 的三臂对比与 H1 指标见共享规格；P1 只使用 `direction-full` 的阈值臂。

### 假设

P1-H1（方向性）：在固定其他参数时，降低 `contextForgetThresholdChars`（提高遗忘强度）会增加 tombstone 在后续被重新检索的比例（rehydration incidence）与重检索 token 成本。

P1-H1 的强版本（只在第二轮检验）：存在候选阈值/拐点，使 rehydration incidence 随遗忘强度呈非线性上升。

### 第一轮（3 档 pilot，仅方向性）

- 20 个新增长程任务；每任务 3 档，共 60 个 run（同一任务内 arm 顺序随机；若并发，固定并发并与 arm 随机化记录在 manifest）。
- 任务要求：使用 [H1-P1-long-horizon-task-spec.md](H1-P1-long-horizon-task-spec.md) 的 schema；多文件、多阶段、目标 ≥50 步，并通过大日志/整文件 dump/测试回显产生真实上下文压力；每任务至少 1–3 条 `protected_constraints`；必须满足 `scoping_assertions` 中 `direction-full` 的 `forget_events >= 1`、`direction_active == true`、`direction_update_count >= 1` 与 `phase_boundary_count >= 1`；任务与判分器在第一轮开始前冻结；不得使用现有 8 个短任务的结果替代。
- **阶段边界**：P1 任务默认单条初始用户消息；没有方向卡更新就没有已完成阶段，`forget_events` 必然为 0（机制没跑，不是遗忘无效）。因此 P1 必须按共享规格 §2.3 记录 `direction_update_count`、`phase_boundary_count`、`user_turn_count`、`model_update_count`、`auto_update_count`；`maxDirectionUpdates` 与阶段数在所有 arm 固定。
- **语言/单位**：`contextForgetThresholdChars` 是字符阈值，`chars/4` 只是 token 估算；P1 各档任务必须固定语言/字符构成（或按语言分层并预注册），否则剂量-反应会被语言构成污染；报告只写“字符阈值效应”，不写成 token 剂量效应（详见共享规格 §3.3）。
- 观测：每 run 的 `tombstoneRecallProbability`（primary）、`rehydrations`、`rehydrationTokens`、`recallPer100Steps`、`forgetPer100Steps`、`done_ready` blockers、`constraint_violation_rate`（由 `protected_constraints` checker 判定；无 checker 的旧任务才标 proxy）、成本与耗时；同时报告 `direction_update_count`、`below_threshold_decisions`（采样，区分机制没跑/被保护挡住/差一点）、`protected_evidence_count`、`chars` 与 token 估算/实际值。
- 第一轮分析只做描述统计与配对方向：按任务配对的剂量-反应曲线、每档均值/中位数、bootstrap 区间；**不做阈值估计、不做“显著拐点”宣称**。
- 通过标准（进入第二轮）：高/中/低三档的 `forgetPer100Steps` 确实递增（操纵有效，至少中/高档有 forget 事件）；primary 指标点估计随强度上升；任务/判分/日志无系统性缺陷。若方向性不成立或操纵无效：先修触发器和任务，不扩大样本、不回写阈值。

### 第二轮（5–6 档 × 50+ 配对 run，确认性）

- 在第一轮确定的“有效遗忘区间”内取 5–6 档（可加入 `contextForgetMinStepGap` 作为第二因子，但需单独预注册子假设，不与主因子混估）。
- 至少 50 个 task×rep 配对单元/arm（或按预先功效模拟确定；长程任务噪声大，20 例绝不做统计确认）。
- 主分析预注册：拟合线性 vs 单拐点分段（hinge）模型（或单调样条）预测 primary；报告拐点估计、bootstrap 95% 区间、样本量与效应量；多重比较只在预注册次指标内做校正。若区间跨过有效范围边界或方向不一致，结论为“未发现可靠拐点”，不得把最大斜率点叫作临界点。
- 观测指标层级：
  1. **primary**：`tombstoneRecallProbability`（tombstones with `rehydration_count≥1` / tombstones）；
  2. **key secondary**：`rehydrationTokens`、`recallPer100Steps`、`forgetPer100Steps`；
  3. **constraint**：`constraint_violation_rate`，由 `protected_constraints` 的独立 checker 计分；checker 未覆盖的旧任务才标 proxy（用户显式纠错/返工、`done_ready` blockers 中 constraint 类），proxy 不用于因果结论；
  4. **descriptive**：steps、tool calls、tokens、耗时、escalations。

### 排除与缺失

- 仅排除 harness/凭据/日志损坏的 run（记录为 blocked/invalid，不计为模型结果）；其余按 ITT 计入。
- 缺失 `usage`/`steps` 时不要归零；该 run 的 exposure-normalized 指标标为缺失，并报告缺失比例。
- `rehydrationEscalationThreshold` 触发升级的 run 单独标记；primary 仍按升级前 tombstone/recall 计算，但需作敏感性分析（排除升级 run 后结论是否相同）。

## 3. 阈值回写规则（防过拟合）

只有在以下全部满足后才允许把候选阈值写进配置默认值或 `contextGovernor`：

1. 第二轮预注册分析显示可重复的剂量-反应（至少两个独立长程任务集，或两个模型/预算设置下方向一致）。
2. 候选阈值在两个任务集上均有 bootstrap 区间支持，且不是单题/单次 run 驱动。
3. 约束 proxy、成本、`done_ready` 误拒没有恶化（至少不超出预先定义的容忍度）。
4. 写入为**可配置项**、默认保守、保留回滚开关，并在 README 标注“候选阈值，基于 X 个 run 的探索性证据”；不得暗中改变现有默认行为。

## 4. 当前阻塞与下一步

- [ ] 按共享规格构建 20+ 新增长程任务与外部判分器（当前 8 个短任务不够长，现有真实审计也几乎无 forget/recall）。
- [ ] 将 `protected_constraints` 与 `scoping_assertions` 接入实验 harness 与分析脚本；P1 只接受 `direction-full` 触发有效的任务，invalid 原因必须报告。
- [ ] 核对/补齐 `memory/recall`、`context/forget` 审计字段（tombstone_id、at、costTokens、escalated）在长程路径下可关联；`context/forget-decision` 采样已写入插件审计，`field-diagnostics` 已输出 below-threshold/方向检查点计数，仍需接入 harness 的 scoping 判定。
- [ ] token 估计不是 tokenizer：`chars/4` 对中文/代码混排会低估；P1 固定任务语言/字符构成，审计补 `charsDiv4Tokens` 与 provider actual 校准；跨语言 token 剂量另立主因子预注册。
- [ ] tail 只按节点数保护、无 token floor；保护集只覆盖模型已记入长期状态的证据（`unrecorded_evidence` 风险）。这两项是已知边界，需在 H1 分析里显式报告，不能归因为纯遗忘效果。
- [ ] 独立约束 checker：每个任务至少 1–3 条 `protected_constraints` 与可运行 `check_spec`；未覆盖 checker 的旧任务才允许 proxy，并单列。
- [ ] 第一轮 pilot 结束后，把结果与 `pipeline_status` 一并写入 `experiments/` 报告；不开跑第二轮前不写默认阈值。
- [x] H1 的 `direction-noforget` 主动摘要对称性已实现（共享规格 §1.2；engine smoke 11 项）。H1 仍缺任务/判分器/scoping 接线，尚未开跑；P1 不在 H1 结论前替代核心价值结论。
