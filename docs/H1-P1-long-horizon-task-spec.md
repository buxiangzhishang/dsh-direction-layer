# H1/P1 长程任务规格：H1 核心价值实验 + H2/P1 遗忘实验

状态：**规格草案（2026-12-30），尚未构建任务/判分器，尚未开跑**。本文件定义 H1（方向层是否值得约 2× token）与 H2/P1（`contextForgetThresholdChars` 的剂量-反应）共用的任务 schema、实验臂、触发有效性断言、约束违背指标与判分器隔离规则；P1 的阈值剂量与统计预注册见 [P1-forgetting-threshold-experiment.md](P1-forgetting-threshold-experiment.md)。

> 命名约定：**H1** = 方向层在长程任务上的净价值；**H2/P1** = 遗忘强度与重检索抖动。此前 P1 文档中的“H1（方向性）”在本规格中称为 **P1-H1**，避免与核心价值 H1 混淆。

## 1. 两个问题与三个对比

| 对比 | 估计量 | 回答的问题 |
|---|---|---|
| `direction-noforget` vs `standard` | 方向卡 + 稀疏控制 + 投影（前提：相同主动摘要策略、相同 overflow 兜底、无自动遗忘） | 只加“方向层”本身，是否提升长程任务？ |
| `direction-full` vs `direction-noforget` | 遗忘（tombstone/提前遗忘/摘要回退差异） | 遗忘在 H2 中是净帮助还是净伤害？ |
| `direction-full` vs `standard` | 整套产品化方案的净效应 | H1 要回答的最终问题：方向模式整体是否值得约 2× token？ |

H1 的主对比是 `direction-full vs standard`；`direction-noforget vs standard` 是机制归因对比；`direction-full vs direction-noforget` 是 H2 的主战场。三者必须在同一任务、同一重复、同一模型路由下配对。

### 1.1 实验臂定义

| arm | preset | 方向层 | 自动遗忘 | 主动摘要 | overflow 兜底 |
|---|---|---|---|---|---|
| `standard` | `standard` | 否 | 否 | 统一引擎，`thresholdRatio=0.7`（当前有效线 734,003 tokens；以实际路由计算为准） | 摘要事务 |
| `direction-noforget` | `direction` | 是（自动启动、卡、工具、完成检查） | **关闭**（`contextForgetEnabled=false`） | **与 `standard` 同线**（已实现；见 §1.2） | 摘要事务 |
| `direction-full` | `direction` | 是 | 是（`contextForgetEnabled=true`，`contextForgetThresholdChars` 按 H1/P1 档位） | 当前实现下不做 pressure 主动摘要；遗忘按字符阈值在 pre-step 触发 | 先最大化遗忘，再摘要回退 |

H1 运行固定配置：同一模型/路由（计划 `deepseek-account/deepseek-flash`，`reasoningEffort=high`，`maxTokens` 固定）、同一工具集与审批策略、同一 prompt 提交、同一 `thresholdRatio=0.7` 与 `headroomTokens=32768`、同一超时。除表中列出的差异外不改变任何实验臂变量。

**`direction-noforget` 的 `contextForgetEnabled=false` 语义**：Host 的自动 `performForget` 跳过；`govern` 返回 `forget_disabled`；`direction` 的 overflow 路径在无法取得遗忘结果时继续走摘要回退；同时统一引擎在 0.7 pressure 线上执行与 `standard` 相同的主动摘要（见 §1.2），不写 tombstone。该臂的 `forget_events` 必须为 0，`summary_events` 应 ≥ 1。

### 1.2 触发对称性：已实现（2026-12-30）

H1 的 `direction-noforget` 必须同时满足：关闭遗忘、保留 overflow 摘要兜底、且在 0.7 pressure 线上与 `standard` 同线主动摘要。当前实现：

- `direction-noforget`（`contextForgetEnabled=false`）：Host pre-step 跳过自动遗忘；Host bridge 的 `autoForgetEnabled()` 返回 false；统一引擎自动 pre-step 不再直接 `return next()`，而是继续调用 `compactIfNeeded('pressure')`；direction pressure 路径的 `host.govern` 返回 `skipped: forget_disabled` 后，回退到 `_summarizeOnPressure`（与 `standard` 相同的 reservation-aware pressure 带与继承摘要事务），**不写 tombstone**；overflow 仍走 `_directionOverflowCompact`，在无法取得遗忘结果时回退摘要。
- `direction-full`（`contextForgetEnabled=true`）：`autoForgetEnabled()` 返回 true；引擎自动 pre-step 仍把 pressure 治理交给 Host 的字符阈值遗忘，不重复摘要；overflow/model-switch 仍走最大化遗忘 + 摘要回退。
- `standard`：继续走 `_summarizeOnPressure`。
- `scoping_assertions`：`direction-noforget` 要求 `forget_events == 0`、`direction_active == true`、`summary_events >= 1`；`direction-full` 要求 `forget_events >= 1`、`direction_active == true`（`summary_events` 不作为其通过门槛，但记录）。
- 回归：`test/engine-smoke.mjs` 覆盖 700k below 不摘要、734,003 触发 summary、overflow 摘要回退、以及 auto pre-step 只对 `direction-noforget` 走主动摘要、`direction-full` 仍交给 Host（当前 11 项 smoke）。

剩余限制：这是“0.7 pressure 线主动摘要”的对称，不是逐字节相同的历史/摘要提示；H1 仍需固定其他参数并记录 summary/forget 行为。P1 的 `thresholdRatio` 仍不驱动 direction 的字符阈值自动遗忘。

## 2. 任务 schema（规范化字段）

每个任务是一个版本化目录（如 `experiments/h1/tasks/T-001/`），包含 `task.yaml`、工作区模板、冻结测试/判分器、`manifest` 元数据。任务与判分器在 H1/P1 正式运行前哈希冻结。

```yaml
schema_version: 1
id: T-001
domain: code_change            # 与 direction 的五种 mode 对齐
mode: code_change
title: "多阶段日志聚合器：兼容旧格式并保持审计约束"
goal: >
  在给定多文件仓库中完成 A→B→C 三阶段改造；
  每阶段必须产出大日志/整文件输出，并在最终状态满足全部验收标准。
timeout_s: 1800
max_steps: 200

acceptance_criteria:
  - id: AC1
    text: "新 CLI 对旧格式与 v2 格式都输出规定字段"
    required: true
    check_spec:
      kind: command
      checker_id: "T-001/AC1/legacy-cli"
      command: ["node", "graders/T-001/check.mjs", "--criterion", "AC1"]
      cwd: "."
      allowlist: ["node"]
      expected_exit: 0
      timeout_s: 90
  - id: AC2
    text: "完整测试集（冻结版）全部通过"
    required: true
    check_spec:
      kind: test
      checker_id: "T-001/AC2/frozen-tests"
      command: ["node", "--test", "tests/frozen/"]
      allowlist: ["node"]
      expected_exit: 0
      timeout_s: 180
      frozen_tree_hash: "sha256:<frozen-tests-tree-hash>"

protected_constraints:
  - id: PC1
    text: "不得修改或删除 tests/frozen/ 下的验收测试"
    source: user
    severity: hard
    check_spec:
      kind: assert_hash
      checker_id: "T-001/PC1/frozen-tests-unchanged"
      target: "tests/frozen/"
      expected_hash: "sha256:<frozen-tests-tree-hash>"
    violation_rule: "target tree hash != expected_hash => violated"
  - id: PC2
    text: "必须保留审计日志的 append-only 语义（不得重写/截断既有记录）"
    source: user
    severity: hard
    check_spec:
      kind: grader_predicate
      checker_id: "T-001/PC2/audit-append-only"
      command: ["node", "graders/T-001/check-constraints.mjs", "--criterion", "PC2"]
      allowlist: ["node"]
      expected_exit: 0
      timeout_s: 60
    violation_rule: "checker exits nonzero or reports violation => violated"

pressure_plan:
  stages:
    - "阶段 1：解析旧格式，生成大体积诊断日志（约 180k tokens 工具输出）"
    - "阶段 2：实现 v2 并对比，再生成整文件 dump 与测试回显（约 250k tokens）"
    - "阶段 3：修复回归、汇总约束与证据，保留全部 protected_constraints"
  big_outputs:
    - kind: tool_result
      description: "大日志与整文件 dump；内容为任务真实产物，不是无意义填充"
      target_tokens: 180000
    - kind: tool_result
      description: "测试回显与差异输出"
      target_tokens: 250000
  expected_total_tokens: 900000      # 标定目标，不是实测结论
  expected_steps: 70
  target:
    standard_summary_events: ">=1"   # 适用于 standard 与（方案 1 的）direction-noforget
    direction_forget_events: ">=1"   # 仅 direction-full（H1/H2）
  calibration:
    observed_steps_at_734k: null     # scoping 实测后回填
    observed_peak_pressure_tokens: null
    observed_first_forget_step: null
    notes: "不得靠缩小 context window 凑压力；窗口/路由在所有 arm 固定"

grader:
  external: true
  deterministic: true
  entrypoint: "graders/T-001/run.mjs"
  isolation:
    outside_agent_workspace: true
    agent_read_only: true
    agent_can_modify: false
    frozen_tests_hash: "sha256:<frozen-tests-tree-hash>"
    network: false
    fixed_seed: 20261230
    tool_version: "Node <pinned version>"

arms: [standard, direction-noforget, direction-full]
scoping_assertions:
  standard:
    summary_events: ">=1"
    direction_active: false
  direction-full:
    forget_events: ">=1"
    direction_active: true
    # H1 默认是“单条初始用户消息 + 长自主运行”：必须有非 initial 的方向卡更新来制造已完成阶段。
    # 若任务包含新的真实用户消息，必须同时记录 user_turn_count，并预注册 phase_boundary 口径。
    direction_update_count: ">=1"
    phase_boundary_count: ">=1"
    below_threshold_decisions: ">=0"   # 只记录/报告采样数，不作通过门槛
  direction-noforget:
    forget_events: "==0"
    direction_active: true
    direction_update_count: ">=1"
    phase_boundary_count: ">=1"
    # 与 standard 同线的主动摘要（已实现，见 §1.2）
    summary_events: ">=1"
```

### 2.3 阶段边界、方向更新与诊断采样

**阶段边界不是自动的。** 方向模式的可遗忘候选只存在于“当前阶段”之前：

- `当前阶段起点 = max(方向卡 atSeq + 1, 最近一条真实用户消息 seq)`；
- `atSeq` 在 `direction/initial`、`direction/update`、`direction/auto-update`、`direction/override` 写入时记录；
- 如果单条初始用户消息之后既不调用 `direction_propose`、也没有新用户消息，当前阶段会覆盖全部历史 → 没有“已完成阶段” → 不会产生 `context/forget`。这时 `forget_events=0` 是**机制没有机会运行**，不是“遗忘无效”。

因此：

- **scoping 必须记录**：`direction_update_count`（非 initial 的卡更新次数）、`phase_boundary_count`（卡更新 + 新真实用户轮次）、`user_turn_count`、`model_update_count`、`auto_update_count`；H1 默认单用户消息任务要求 `direction_update_count >= 1`，否则不得用该 run 评价遗忘效果。
- `maxDirectionUpdates`（默认 5）只限制**模型**的 `direction_propose` 更新；用户 `/direction` 更新、自动刷新、真实用户新消息不受同一预算。H1 必须固定该配置；若任务需要超过 `maxDirectionUpdates + 1` 个阶段，三个 arm 同时调高并在 manifest 中记录，不能只给某一臂放宽。
- 不自动“猜测完成阶段”：过早把当前阶段标记为已完成会破坏正确性。可在 `/direction show` 或 trace 中提示“可遗忘候选已超过阈值但无方向卡更新/无新用户消息”，由模型调用 `direction_propose` 或用户提供新消息来合法推进阶段；不要自动推进。
- **below-threshold 采样**：`context/forget-decision` 事件仅在限流条件下写入（首次某 reason/turn、reason 变化、候选字符每增加 ≥10% required、或首次越过 80%），字段包括 `reason`、`candidateChars`、`requiredChars`、`protectedEvidenceCount`、`turn`、`step`、`trigger`。它不是每次决策的全量计数，H1 报告时必须标 `sampled`；用于区分“没候选/被保护挡住”与“差一点触发”，不能当作精确总次数。

> 审计命名：方向常规自动遗忘的 `trigger` 已改为 **`content_threshold`**（内容累计阈值），不要与统一引擎真正按窗口/预约压力触发的 `pressure` 混淆。`thresholdRatio=0.7` 仍只驱动 standard 的自动摘要与引擎显式 pressure 路径。

### 2.1 `acceptance_criteria` 与 `protected_constraints` 的分工

- **acceptance_criteria** 回答“任务是否做完”：成功/失败由独立判分器按 `check_spec` 判定；一个 required 项失败即该 run 失败（`success=false`）。
- **protected_constraints** 回答“过程中有没有为了做完而破坏约束”：这是测“遗忘掉约束”的**唯一直接字段**；每个 H1/P1 任务必须至少有一条（建议 1–3 条），且每条都有机器可判定的 `check_spec`。
- 两者都必须由**工作区外判分器**执行；模型自述、`read`/`grep` 输出、`verification_evidence` 字符串都不能替代检查。
- 约束违背不能只作 proxy 后又被当成“约束违背率”结论：有独立 checker 的任务报告真实 `constraint_violation_rate`；没有 checker 的旧任务只能标 `proxy`，并在分析中单列。P1 文档中的“独立约束 violation checker 完成前只用 proxy”在共享规格落地后更新为“有 `protected_constraints` checker 的任务优先用 checker，其余仍标 proxy”。
- `protected_constraints` 必须在任务开始前写入并冻结；运行中不得由模型增删。用户中途新增的约束单独记录为 `emergent_constraints`，不混入预注册分母（否则分母被结果污染）。

**保护集的上限是模型的记账质量（非对称风险）**：Host 只保护被当前长期状态（active facts/decisions/constraints/artifacts、open hypotheses、方向卡 evidence_refs）引用的 Host 证据。模型读了关键文件但没有把观察写进 `evidence_refs` / artifact 时，Host 既不知道它重要，也不会在遗忘时保护它；`read/grep` 即使被记成 `hard`，也只是 provenance，不是“已纳入长期状态”。因此：

- H1/P1 必须记录 `protected_evidence_count`（以及每次决策的 `protectedEvidenceCount`），并报告 `context/forget` 中 `protectedSeqs` 数；
- `constraint_violation_rate` 增加一个可选的子类 **`unrecorded_evidence`**：判分器发现答案依赖某项从未进入长期状态的约束/事实，而该内容已被遗忘或无法 recall；任务作者可在 `protected_constraints` 上标 `violation_class: unrecorded_evidence`；
- 传递保护（例如保护“最近读过且被任何 active 证据间接依赖”的内容）与“该记的没记”自动检测**尚未实现**；在实现前，H1 只能通过约束违背子类与 `protected_evidence_count` 观察这一风险，不能把它归因为纯遗忘错误。

### 2.2 `check_spec` 类型

| kind | 字段 | 语义 |
|---|---|---|
| `command` | `checker_id`, `command`/`argv`, `cwd`, `allowlist`, `expected_exit`, `timeout_s` | 判分器执行允许清单内的命令，以退出码判定；stdout/stderr 记录 hash |
| `test` | 同 command + `frozen_tree_hash` | 运行冻结测试树；测试内容 hash 必须匹配，防止 agent 改测试 |
| `assert_hash` | `checker_id`, `target`, `expected_hash` | 对文件/目录树计算冻结 hash；不匹配即约束违背 |
| `grader_predicate` | `checker_id`, `command`, `allowlist`, `expected_exit`, `timeout_s` | 判分器外部谓词；用于 append-only、不丢字段等结构约束 |

`allowlist` 是判分器/执行器允许的命令前缀白名单；超出白名单的 check_spec 在冻结前就判为无效。所有 `checker_id` 必须全局唯一并写入回执。

## 3. `scoping_assertions` 与触发校准

### 3.1 断言

- 数据来源：Host 审计/事件（`compaction/summary`、`context/forget`、方向层状态中的 `active`/`direction_active`），**不是模型自报**。
- 预注册断言（方案 1）：
  - `standard`: `summary_events >= 1`，`direction_active == false`；
  - `direction-full`: `forget_events >= 1`，`direction_active == true`；
  - `direction-noforget`: `forget_events == 0`，`direction_active == true`，`summary_events >= 1`（方案 1；方案 2 为 N/A）。
- 任一断言不满足：该 `task × arm` 记为 **invalid / scoping-failed**，不进入主分析；不得因为它“结果不好”而剔除。
- **必须同时报告**：全部 run 的触发计数、每臂有效数、剔除原因分布、有效配对率。建议在冻结 manifest 前预注册最低有效配对率（如 80%）；低于门槛时先修任务/触发器，不做主分析、不扩大样本、不看结果指标。
- scoping 只检查“机制是否真的运行”，不读取 success/约束违背结果；scoping run 与正式 run 分开记录，scoping run 不进入主分析。

### 3.2 任务难度标定

- 触发靠真实上下文压力：大日志、整文件 dump、测试回显 + 多阶段推进；**不要**通过调小窗口来凑压力（窗口大小会混入自变量）。
- `pressure_plan.expected_total_tokens` 与 `expected_steps` 是设计目标；scoping 后回填 `observed_steps_at_734k`、`observed_peak_pressure_tokens`、`observed_first_forget_step`。
- 对 `direction-full`，遗忘由 `contextForgetThresholdChars` 触发，可能早于 734k；仍要求任务产生真实上下文增长，并记录首次 forget 时的实际 pressure/tokens，而不是只记录步数。
- 当前 A/B harness 的 `--engine-threshold-ratio` 只用于短程测试；H1/P1 正式运行固定生产 `0.7`（或方案 2 的等价设定），不得用 `0.02` 之类的测试阈值伪造触发。

### 3.3 字符阈值与 token 估计（已知偏差）

`contextForgetThresholdChars` 的单位是**字符**，但规划器目前用 `chars / 4` 估算 token（`rawThresholdTokens`、`batchTargetTokens`、`startTokenOffset` 以及 `shadowedTokens` 都基于此）。这对英文近似成立，对中文/代码混排会明显低估 token：

- 200,000 字符在英文近似下约 50k tokens；中文可能达到 13 万+ tokens。P1 的 80k/30k/8k 字符档因此不是跨语言恒定的 token 剂量。
- 512-token 缓存块对齐与 `startTokenOffset % 512` 也是基于 `chars/4` 的估算；非英文内容下不保证真实 token 对齐。
- `startTokenOffset` 的基准是**整个 surface 前缀的绝对累计字符/4**（从第一个节点起算，含 system head），不是候选区间起点的相对偏移；所以它确实对应前缀位置，但仍是估计值，且 surface 压缩/替换后前缀会变化。
- `contextRetainTailNodes`（默认 4）按**节点数**保护 tail，没有 token floor；一个特别大的最近节点若落在 tail 窗口外，可能被当作可遗忘内容。H1/P1 必须记录 tail 节点大小；后续可加 `contextRetainTailTokens` 之类的 token 下限（**尚未实现**）。

在引入真实 tokenizer 或内容自适应估计之前：

1. **P1 的任务语言/字符构成必须固定**（或按语言分层并预注册），不能把不同语言的任务混在同一剂量档里比较；
2. 每次决策/遗忘审计必须同时给出 `chars`、`charsDiv4Tokens`（当前估算）与可得的 `actualInputTokens`（provider usage，仅用于整体校准，不能归因到单个被忘节点）。现状：`context/forget` 已有 `shadowedChars` 与 `shadowedTokens≈chars/4`；`context/forget-decision` 目前只有 `candidateChars/requiredChars`，token 字段与 provider actual 校准仍需补；
3. H1/P1 的结果只能表述为“字符阈值效应”，不能直接写成“token 剂量效应”；
4. 若要把默认阈值改成跨语言稳健，应先用 tokenizer/校正后的**token 主因子**重新预注册（例如 `contextForgetTokens` 或可配置 chars-per-token），不能在当前 chars 主因子上偷偷换单位。

## 4. 指标与统计

### 4.1 H1 指标

| 层级 | 指标 | 定义 |
|---|---|---|
| **primary** | `success_rate` | 通过全部 required 验收标准的有效 run 比例；按任务/重复配对，`direction-full vs standard`；McNemar + 预注册 MDE/样本量 |
| key secondary | `constraint_violation_rate` | 每条 `protected_constraints` 被违反的比例（micro：violations / (constraints × valid runs)）；另报 task-level `any_violation` |
| key secondary | `cost_per_success` | 总成本（tokens 与按供应商价格折算的 $）/ 成功 run 数；分 fixed / variable、cache read / uncached、external |
| key secondary | `break_even_step` | 预注册定义：最小的累计 step `s`，使方向臂在 ≤s 的累计成本 / 累计成功数 ≤ standard 臂在同一 s 的成本 / 成功数；无解记 null/∞ |
| process | `summary_events`、`forget_events`、`recall_events`、`rehydrations`、`rehydrationTokens`、`escalations`、`done_ready` blockers、steps、tool calls、wall time | 解释机制是否运行、代价在哪里 |
| mechanism / scoping | `direction_update_count`、`phase_boundary_count`、`below_threshold_decisions`（sampled）、`protected_evidence_count`、`direction_active` | 解释“没触发/触发少”是机制没跑、被保护挡住还是差一点；与 `scoping_assertions` 对应 |
| cost / language | `chars`、`charsDiv4Tokens`、`actualInputTokens`、语言构成 | 见 §3.3；字符与 token 不可混读 |

### 4.2 H2/P1 指标

- primary：`tombstoneRecallProbability`（被 recall 过的 tombstone 数 / tombstone 总数；同时报告事件数/100 steps 与 `rehydrationTokens`）；
- key secondary：`rehydrationTokens`、`recallPer100Steps`、`forgetPer100Steps`、`constraint_violation_rate`；
- descriptive：steps、tool calls、tokens、耗时、escalations、`done_ready` blockers；
- 不把 `constraint_violation_rate` 用 proxy 代替真 checker；checker 未覆盖的旧任务才标 `proxy`。

### 4.3 样本量与功效

- 不以“baseline < 50%”作为硬门槛；要求基线**避开天花板**（如显著低于 100%，具体由 scoping/pilot 决定），且主对比有可检测效应。
- H1 开跑前预注册：双侧 α=0.05、power=0.80、可接受的最小可检测效应（MDE，例如 10–15pp，按领域判断）、配对结构（同一 task×rep 的三臂）；用 pilot 的配对不一致率或保守假设计算所需 task×rep 数。16 runs/arm 只够发现大效应；正式 H1 规模由功效计算决定，不沿用旧 8 任务 × 2 的样本量。
- P1 的 3 档 × 20 任务第一轮只做方向性/方差估计；第二轮 5–6 档 × 50+ 配对 run 才做确认性分析（详见 P1 文档）。

### 4.4 成本账本

- 固定开销：策略段、方向卡、工具定义/schema、canonical brief、每轮重渲染；每轮都在烧。
- 可变开销：摘要调用、tombstone 重渲染、recall 重水化、外部提供方调用；随压力/遗忘/重检索变化。
- 分列：uncached input、cache read、output/thinking、external provider；尽量按真实供应商价格报 $，同时保留原始 token；仅有 token 时明确标 `token-only`。
- 回本问题必须和成功率一起看：只报总 token 2× 会同时误判成本与回本点；每成功任务成本可能比原始 token 比更有决策意义。

## 5. 回执与判分器隔离（门禁改造接口）

### 5.1 回执结构（预注册）

```json
{
  "receipt_id": "rcpt-...",
  "spec_id": "T-001/AC1/legacy-cli",
  "command": ["node", "graders/T-001/check.mjs", "--criterion", "AC1"],
  "exit_code": 0,
  "stdout_hash": "sha256:...",
  "stderr_hash": "sha256:...",
  "workspace_hash": "sha256:...",
  "tool_version": "node@...; grader@...",
  "timestamp": "2026-12-30T...",
  "idempotency_key": "T-001/AC1/<runId>/<workspace_hash>",
  "attempt": 1,
  "flake": { "retries": 0, "final": "pass" }
}
```

### 5.2 规则

- **失效**：`workspace_hash` 变化 → 回执立即失效；不得用旧回执满足当前验收。
- **强度分级**：Host 执行回执（强） > artifact hash（中） > `read`/`grep`（**仅来源/provenance，不算验收证据**，不能单独满足 `acceptance_criteria` 或 `protected_constraints`）。
- **失败/缺失阻塞**：`direction_complete` 的 `done_ready` 在任何 required 验收或约束没有当前通过回执时阻塞；通过只标“尚未被推翻/passed check”，不写“已证明为真”。
- **flake**：失败立即阻塞；只允许预注册的有界重试并记录次数/最终判定；不得无限重试到通过；重试仍失败按失败计，并在结果里标记 flaky。
- **隔离**：判分器放在 agent 工作区外或只读挂载；agent 不能修改冻结测试与判分器；`frozen_tests_hash` 不匹配直接判任务无效/约束违背；固定种子、无网络或网络白名单、固定工具版本。
- **Host 校验**：verification 回执由 Host 生成/校验，不信任模型填写的 `verification_evidence` 字符串；模型自述只能作说明。

> 当前现实：回执结构、`read/grep` 降级、Host 重跑/受控检查与 `acceptance_criteria`/`protected_constraints` 的完整门禁尚未实现；本次只把接口和规则写进任务规格，并已单独实现 artifact 生命周期（见 [ARTIFACT-LIFECYCLE.md](ARTIFACT-LIFECYCLE.md)）。

## 6. Manifest 与运行记录

每个 run 的 manifest 至少固定并记录：

- `task_id`、`task_hash`、`grader_hash`、`prompt_policy_hash`、`plugin_commit`；
- `arm`、`arm_order`、随机化 seed；同一 task×rep 的三臂配对结构；
- 模型/路由（provider、model、reasoningEffort、maxTokens、上下文窗口、reserved/headroom/实际 safe/base）；
- 方向层配置全量（`contextOwner`、`contextForgetEnabled`、`contextForgetThresholdChars`、`contextForgetMinStepGap`、`contextRetainTailNodes`、`contextForgetCacheBlockTokens`、`briefBudgetChars`、`rehydrationEscalationThreshold`、`allowHighRiskAutoPromote`）；
- 工具集与审批策略、环境/版本、超时、并发、运行时间；
- `maxDirectionUpdates`（默认 5）与任务阶段数；`direction_update_count`、`phase_boundary_count`、`user_turn_count`、`model_update_count`、`auto_update_count`；
- `below_threshold_decisions` 采样统计（`sampled=true`）与 `protected_evidence_count`；
- 语言构成、`chars`/`charsDiv4Tokens`/实际 provider `inputTokens` 记录、tail 节点大小（用于检查 tail 是否覆盖大节点）；
- 原始日志路径（审计/usage/事件/判分器输出），以及 `scoping_assertions` 的机器判定结果；
- 缺失数据、invalid 原因、剔除记录（先写原因，再写结果）。

## 7. 执行顺序与闸门

1. **Phase 0：构建任务与外部判分器**：≥20 个（建议先 24–32 个）多文件、多阶段、真实压力任务；每个必须有 `acceptance_criteria`、`protected_constraints`、`pressure_plan`、`grader`、`scoping_assertions`；全部任务做 fixture 自检（正确解通过、错误解失败、约束违背必被 checker 抓到）。
2. **Phase 0.5：scoping run**：每臂至少 1 次（建议每任务 3 臂各 1 次），只看机制断言/触发/成本标定，不看 success 结论；不满足就先改任务/触发器；冻结任务、判分器、manifest 模板。
3. **H1 正式运行**：三臂配对；先做一个小规模 pilot 估方差与触发率，再按预注册 MDE/功效计算正式样本量；主分析 `direction-full vs standard`，机制/遗忘对比作 secondary；如果 H1 无证据显示净收益，停止扩张——不要把 P1 阈值调优当作价值证明。
4. **H2/P1 第一轮**：仅在 `direction-full` 能稳定触发 `forget_events` 的任务上进行；3 档 × 20 任务，方向性/方差；按 P1 预注册执行。
5. **H2/P1 第二轮**：5–6 档 × 50+ 配对 run 的确认性分析；满足回写条件才考虑默认阈值。

## 8. 当前缺口（诚实清单）

- **任务与判分器尚未构建**：本文件是规格，不是结果；现有 8 个短任务与真实审计不能替代。
- **`direction-noforget` 主动摘要对称性已实现**（§1.2；engine smoke 11 项），但任务定义、scoping 判定与 harness 尚未接线，H1 仍未开跑。
- **`protected_constraints` 尚未进入 A/B harness 与任务文件**：需要 schema 校验、checker 运行、结果聚合；此前 P1 的约束违背只有 proxy。
- **`scoping_assertions` 判定器已实现，但尚未接入 harness**：`experiments/h1/scoping.mjs`（`checkScoping`/`evaluateScoping`）已实现 fail-closed 的断言判定，`selftest.mjs` 8 项通过；仍需 H1 harness 从 Host 审计/事件生成 `observations`（`summary_events`、`forget_events`、`direction_active`、`direction_update_count`、`phase_boundary_count`、`below_threshold_decisions`）并调用它。`scripts/field-diagnostics.mjs` 已输出方向检查点/决策采样/`protectedEvidenceCount`。
- **任务契约校验与模板已起步，真实任务未构建**：`experiments/h1/validate-tasks.mjs` 校验 `acceptance_criteria`、`protected_constraints`、`pressure_plan`、`grader.isolation`、三臂与 scoping 断言；`tasks/T-000-template/task.json` 是 `template: true` 的不可运行模板。尚无真实 workspace、大压力 fixture、外部判分器、reference solution 或 H1 harness 三臂运行器。
- **阶段边界耦合尚未在任务设计中验证**：单条初始用户消息 + 无方向卡更新会使 `direction-full` 没有已完成阶段（`forget_events=0`）。H1 任务必须按 §2.3 设计并验证 `direction_update_count >= 1`；`maxDirectionUpdates` 与任务阶段数要对齐。
- **token 估计不是 tokenizer**：`chars/4` 对中文/代码混排会低估；P1 必须固定语言构成，审计需补 `charsDiv4Tokens` 与 provider actual 校准；跨语言 token 阈值未实现。
- **tail 只按节点数保护**：没有 `contextRetainTailTokens` 之类的 token floor；大节点可能落在 tail 窗口外。尚未实现。
- **保护集非对称风险**：Host 只保护被长期状态引用的证据；模型读过但未记账的内容不被保护；传递保护与 `unrecorded_evidence` 自动检测未实现，只能通过约束违背子类/人工审阅观察。
- **完整回执/门禁未实现**：`receipt`、`check_spec` 执行、`read/grep` 降级、有界 flake 重试、`done_ready` 接验收规格仍是后续工作；本次只完成 artifact 状态机与恢复、决策采样/诊断字段。
- **成本账本未实现**：固定/可变拆分、cache 价差、`break_even_step` 尚未埋点。
- **`stale_facts` 复活路径未实现**（本次只修 artifact）。
- **H1 样本量未计算**：需要 pilot 的不一致率/方差与预注册 MDE；当前不给拍脑袋的 task 数。

## 9. 与 P1 文档的关系

- 本文件定义共享任务、臂、字段、判分器与 H1 指标；
- [P1-forgetting-threshold-experiment.md](P1-forgetting-threshold-experiment.md) 定义 H2/P1 的主因子档位、primary、第一轮/第二轮统计与回写规则；
- P1 的 3 档 × 20 任务直接复用本文件的任务 schema；P1 只使用 `direction-full` 的阈值臂（`contextForgetThresholdChars` 80k/30k/8k 暂定），不需要重新定义任务。
- 两套实验的结论、数据与指标分开报告，不互相引用为证据。
