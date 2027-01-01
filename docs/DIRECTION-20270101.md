# 优化方向（2027-01-01 重写）：从摊销门控转向时机判据

> 本文重写项目当前优化方向，取代 `docs/V0.5-optimization-direction.md` 第 11 节的实施优先级，以及 `docs/PHASE2-SHARED-AMORTIZATION-GATE.md` 中「先接门控、再补实验」的隐含顺序。V0.5/V0.6 的设计与落地记录保留为历史依据。机器可读的现状、测试数据与未来期望见根目录 [`STATUS.json`](../STATUS.json)。

## 1. 一句话结论

G1 离线回算证明：在 forget 路径上，摊销门（`releaseTokens ≥ factor × cacheRewriteTokens`）几乎不构成约束——按与 prune 一致的口径，`factor=2` 通过 **80/81**。它不是「何时该忘」的判据。因此方向重写为：

**时机判据（JIT-Forget，节点级 readCount / lastReferencedSeq）是主控方向；摊销门退居兜底与计量；先以 G2 再引用任务验证预测力，再谈门控接入，最后做 G3 阈值剂量梯。**

## 2. 触发重写的证据

| 证据 | 数值 | 含义 |
|---|---|---|
| H1 四臂 120k（10 任务 × 4 臂 × 2 reps = 80 run） | B 中位 6.66M；P 4.02M（均值 −45%、中位 −40%，9/10 任务）；F 11.46M（均值 +33%）；PF 3.72M（−42%/−44%，8/10） | 收益主要来自 prune；forget 单开更贵；PF≈P，无叠加收益 |
| 200k 部署对照（F/PF × 4 任务 × 1 rep = 8 run） | PF prune 4/4 任务（21 次）；forget 仅 1/4 任务（2 次，T-011） | 默认阈值下 forget 基本被抑制，部署价值约等于仅 prune |
| G1 摊销门回算（38 run / 81 条 forget） | 初稿字面口径 0/81；一致口径 ratio min 1.95 / 中位 13.17 / max 45.89，`factor=2` 仅拒 1/81（T-011 PF-01 seq 33） | 摊销门对 forget 近无约束，不能当主闸；照初稿实现会让 forget 全部失效 |
| G1 时机信号回算（81 条 forget） | readCount 中位 8（3–22）；节点级引用 503/2033 = 24.7%，span 级 81/81；gap 中位 8（3–33）；F read 中位 7 vs PF 12 | 区分度在节点级引用与 gap，不在 span 级；字段预测力待 G2 |

数据来源：`experiments/ab/results/forget-gate-recompute-20270101.{json,md}`、`docs/PHASE2-SHARED-AMORTIZATION-GATE.md` §8、`docs/EXECUTION-PLAN-20261231.md` §20–§21。

## 3. 重写后的六条原则

1. **时机优先于摊销**：决定「忘不忘」的是该节点是否仍会被使用（readCount、lastReferencedSeq、gap），而不是「忘得划不划算」；摊销比只在缓存代价极端的边界情形下兜底。
2. **节点级，不按 span 整批**：span 级「是否被引用」为 81/81，没有区分度；判据必须落到被遗忘的单个节点，span 内个别近引用不应导致整批拒绝。
3. **只回看 plan 之前**：判据字段必须在决策时点可观测（`(nodeSeq, planSeq)` 开区间，planSeq = 本次 `compaction/start` seq），禁止未来泄漏。该口径已固化在共享实现 `lib/forget-timing.js`，运行时与离线回放共用同一函数。
4. **先观测、后门控**：`readCount` / `lastReferencedSeq` / `timing` 已写入运行时 `context/forget` 审计 detail，当前仅记录、不参与决策；在 G2 证明预测力之前不接入门控。
5. **摊销门降级为次要工作**：仍按 `docs/PHASE2-SHARED-AMORTIZATION-GATE.md` §2 的一致口径接入 forget（`rewriteChars = tombstoneChars + tail`、默认 factor=2、bypass 白名单保留），目的是统一 prune/forget 计量与拒绝归因，不指望它筛选遗忘。
6. **200k 部署默认阈值不下调**：目前没有证据支持下调；触发剂量与净收益留给 G3。

## 4. 阶段与验收

| 阶段 | 内容 | 验收 / 退出条件 | 状态 |
|---|---|---|---|
| G1 | 离线回算 + 运行时观测字段 | C-A 81/81、C-B 112/112 固化为 golden 回归；运行时写入 timing 且不参与门控 | **已完成**（`f605034`） |
| G2 | 再引用任务（ground truth） | 见 §4.1 | **已完成**（`experiments/ab/results/g2-dsh-rereference-20270101.{json,md}`；联合预注册判据未过，不接门控；gap 单项两宿主均强） |
| G3 | 阈值剂量梯 80k / 120k / 200k | 见 §4.2 | 计划中 |
| Phase-2 | 共享摊销门控接入 forget | 见 §4.3 | 暂缓（gap-only 影子回放 C2a/C3 未过，见 §4.1.1） |

### 4.1 G2：再引用任务（唯一定义「忘错」的方式）

- **目标**：建立「遗忘后是否被再引用 / recall / 重读」的 ground truth，用它检验 readCount、lastReferencedSeq、gap 的预测力。
- **最小设计**：
  - 输入：现有 88 run 的审计与后续事件——遗忘点之后同一资源键是否再次出现在 `tool/call` 参数或 assistant/user 可见 text、是否显式 recall、是否重读源文件；
  - 单节点粒度：每条 forget 的每个 shadowed 节点标注 `reReferenced ∈ {0,1}`、发生距离与方式；
  - 指标：各字段与 `reReferenced` 的 AUC、分箱错误遗忘率（被忘且再引用）；与摊销门固定阈值（factor=2）做基线对比；
  - 预注册判据：只有当某个节点级阈值在留出运行上同时满足召回与误忘约束时，才进入门控实现。
- **交付**：再引用分析脚本、报告、回归夹具（沿用 G1 golden 的做法）。
- **已执行结果（2027-01-01，88 run / 81 条 forget / 859 个有键遮蔽节点，零模型调用）**：`needed` 379（44.1%）；`recencyGap` AUC **0.933**（留出 T-009/010/011 **0.951**），`readCount` AUC **0.328**（留出 **0.310**，结构性反向——`readCount` 随节点年龄增大）；`gap<=16` 保护规则总体保留 334 / 召回 334（精确率 100%、召回率 88.1%），留出 102 / 102（100%、88.7%），但 `gap 1–16` 与 `gap>=17` 之间存在明显阶跃，应与多轮任务工作集结构一并解读。
- **判定**：联合预注册判据未全过（readCount 反向；判据 3 对真子集要求 recall 不低于全量基线属规格错误），**本轮不接门控、不改执行器**。WorkBuddy 第二宿主独立复现同一方向（gap AUC 0.815、readCount 0.453 反向、span 级失效）。

#### 4.1.1 gap-only 预注册影子回放（按节点拆分遗忘批次，2027-01-01，STOP）

- **协议（运行前固定）**：遮蔽节点中有键且 `gap<=16` 者保留，其余拆成最大连续可遗忘段、每段按原完整 `tombstoneChars` 计费；对残余子集调用共享 `amortizationGate(factor=2)`，不通过则整批拒绝。判据 C1a 误忘降幅 ≥75%、C1b 存活 needed 召回 ≥0.80、C2a 单位成本 ≤3,000 chars/存活 needed、C2b 释放牺牲 ≤50%、C3 残余门通过 ≥80%。
- **实测（81 条 forget / 2,033 遮蔽节点 / 859 有键 / 379 needed，零模型调用）**：误忘 379→32（降幅 91.6%，留出 88.7%）；存活 347/379（91.6%）；额外保留 2,833,635 chars（≈708,409 token 代理），单位成本 **11,906 chars/needed（FAIL）**，释放牺牲 23.4%（PASS），残余门通过 63/81 = **77.8%（FAIL）**。成本 80.0% 来自 18 个残余门失败批的整批兜底拒绝；已执行拆分批本身为 2,378 chars/needed。
- **判定**：C2a、C3 未过 → **不进入 Phase-2 实现，不接门控，不扩观测**。报告：`experiments/ab/results/g2-gap-only-split-20270101.{json,md}`；回归夹具：`test/g2-gap-only-split.test.mjs`。开源互补性审查见 `docs/OPEN-SOURCE-COMPLEMENTARITY-20270101.md`（实现层储备，不构成豁免）。
- **失败批节点级拆分诊断（2027-01-01，事后敏感性分析，不改判）**：对 18 个残余门失败批不再整批拒绝，改为按 `chars/tombstoneChars` 升序逐个剔除低效率可遗忘节点直到完整账目过 `amortizationGate(factor=2)`。结果：剔除 446 个节点后仅 1/18 批（T-006/F @10，原 ratio 1.9950）执行了 5 个节点的遗忘，其余 17 批全部剔除仍不过门；误忘仍为 32，额外保留 2,833,635 → **2,701,263 chars（-4.7%）**，C2a 字面 11,162 / 可比 7,785 仍 **FAIL**。单节点独立过门诊断为 **0/451**（最大单节点 release/rewrite 比值 1.643 < 2.000）——瓶颈在固定 `tailChars` 与逐段墓碑构成的摊销账目结构，不在节点拆分粒度。C3 在降级下按构造恒可满足，不作独立判据；原 STOP 判定不变。报告：`experiments/ab/results/g2-gap-only-node-degrade-20270101.{json,md}`。
- **C2a 按同一节点拆分口径重跑（2027-01-01，D2 诊断，不改判）**：81 批全部执行 `gap<=16` 节点保护 + 连续段拆分，共享 `amortizationGate(factor=2)` 只计量不拦截。C2a 从 11,906（字面）/ 8,166（可比）降至 **3,079 chars/needed**（字面与可比一致；留出 2,579），仅超 3,000 门槛 2.6%；额外保留 1,028,361 chars（-63.7%），误忘 379→45（降幅 88.1%，留出 88.7%），释放牺牲 8.5%，但 **18/81 批违反 factor=2**（正是原失败批，新增 13 条误忘全来自这些批）。结论：纯节点拆分成本已逼近门槛，但以摊销门违规为代价，不构成可接入方案，原 STOP 不变。报告：`experiments/ab/results/g2-gap-only-c2a-20270101.{json,md}`；夹具：`test/g2-gap-only-split.test.mjs`（6 组）。
- **C2b 按 D2 口径重跑（2027-01-01，诊断，不改判）**：同一 81 批 D2 协议下，C2b 释放牺牲从 23.40%（D0）降至 **8.49%**（留出 6.80%，token 代理逐批取整 8.49%），远低于 50% 门槛；D0/D1/D2 三口径 81/81 批满足「额外保留 = 全批净释放 − 实际净释放」恒等式（最大差 0 chars），排除分子/分母错配。逐批分布 p50 6.3% / p75 9.6% / p90 18.5% / max 56.55%，其中 4 批 >50%、18 批 >10%（均属 violation 批）；计入缓存重写增量 1,028,361 chars 后，净缓存收益牺牲为 19.96%。C2b 在三种口径下均 PASS，从未是 STOP 的原因；D2 下 C2a 仍为 3,079 chars/needed（超门槛 2.6%）且 18/81 批违反 factor=2，故原 STOP 判定不变。报告：`experiments/ab/results/g2-gap-only-c2b-20270101.{json,md}`；夹具：`test/g2-gap-only-c2b.test.mjs`（4 组）。

### 4.2 G3：阈值剂量梯

- **目标**：以 120k 为基准测 80k / 120k / 200k 等剂量，回答「提高触发频率是否带来净收益」。应在 G2 给出可用时机判据之后进行，否则只是改变遗忘数量、无法归因。
- **最小设计**：同一任务集、同一 provider、≥2 reps；预注册主指标（总 token、成功率、约束违背）并记录 forget 激活率与 C1/C2。

### 4.3 Phase-2 共享门控

- 按 `docs/PHASE2-SHARED-AMORTIZATION-GATE.md` §10 六项工作项实现；上线前以 G1 的 81 条基准回归（预期 factor=2 下仅 T-011 PF-01 seq 33 被拒），并确认既有测试无回归。
- 已知预期：该门在 forget 路径近恒真，其价值在审计归因（`amortization_gate_denied` 与 shortfall 计量）和与 prune 的计量统一，不是治理效果。

## 5. 明确不做

- 不用 span 级「是否被引用」做门控（81/81 无区分度）。
- 不在 G2 之前把 readCount / lastReferencedSeq 接入门控。
- 不把摊销门当作遗忘时机判据，不靠调 `amortizationFactor` 制造区分度。
- 不因 F 单开更贵就直接判定 forget 无价值：F 与 PF 的差异说明其收益依赖 prune 的存在，仍需在正确判据下由 G2/G3 重测。
- 不在没有新证据的情况下改动 200k 部署默认阈值。

## 6. 与既有文档的关系

- `docs/V0.5-optimization-direction.md`：V0.5/V0.6 设计与落地记录，保留；其第 11 节优先级以本文为准。
- `docs/PHASE2-SHARED-AMORTIZATION-GATE.md`：门控口径与 G1 标定记录；实施顺序按本文 §4。
- `docs/EXECUTION-PLAN-20261231.md` §20–§21：阶段 2 与 G1 的执行流水与数据。
- `STATUS.json`：本文的机器可读对应物，含测试数据、现状与未来期望。
