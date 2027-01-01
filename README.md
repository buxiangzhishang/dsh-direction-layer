# 方向层（Direction Layer）

> 一个 DeepSeek Harness（DSH）的 **Host + Web Client** 插件：用一张稀疏的「方向卡」控制长程任务的主线，用方向感知的上下文压缩/遗忘管理“可丢弃的工作记忆”，用可审计的长期状态保存经过证据门禁的事实与决策。
>
> **当前状态（2027-01-01 正式收口）**：「时机判据优先」方向已完成 DSH 与 WorkBuddy 双宿主验证及 gap-only 预注册影子回放，结论为 **STOP——不接门控、不改执行器、不扩观测**。`gap` 有强预测力（DSH AUC 0.933，留出 0.951），`readCount` 结构性反向（0.328，留出 0.310）；gap-only 节点拆分把误忘降低 91.6%，但 C2a（预注册 11,906 chars/needed；D2 诊断 3,079 仍有 18/81 批违反 `factor=2`）与 C3（77.8%）未过，瓶颈是固定 `tailChars` + 多段墓碑的摊销账目结构。G3、Phase-2 共享门控与统计功效补强统一标为 `blocked-on-criterion`；B 选项仅在重新预注册、更换问题定义并完成执行器事务与缓存前缀语义离线验证后才可评估。
>
> **收口基线与复现**：代码基线 `5fb520e`（完整保留 `e20c5e9` 已验证通过的 Prune 执行器与摊销门，之后仅新增只观测不门控的 timing 审计字段），文档收口 `8ba48d3`；干净检出可复现 **483 项断言与夹具**。详见 [docs/DIRECTION-20270101.md](docs/DIRECTION-20270101.md)、[STATUS.json](STATUS.json)。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![DSH](https://img.shields.io/badge/DSH-%5E0.4.0--rc.1-blue)
![Node](https://img.shields.io/badge/Node-%5E22.19%20%7C%7C%20%3E%3D24-green)

适用版本：DSH `^0.4.0-rc.1`；Node `^22.19.0 || >=24.0.0`。零 npm 依赖、零构建步骤，只使用 Node 内置模块。

---

## 目录

- [收口结论与现状](#收口结论与现状)
- [一、这是什么](#一这是什么)
- [二、创新点](#二创新点)
- [三、五种工作模式](#三五种工作模式)
- [四、压缩方式（Compaction）](#四压缩方式compaction)
- [五、遗忘方式（Forgetting）](#五遗忘方式forgetting)
- [六、长期任务状态与证据门禁](#六长期任务状态与证据门禁)
- [七、外部思考提供方](#七外部思考提供方)
- [八、完成检查、安全门禁与审计](#八完成检查安全门禁与审计)
- [九、安装、快速开始与配置](#九安装快速开始与配置)
- [十、优点](#十优点)
- [十一、缺点与已知限制](#十缺点与已知限制)
- [十二、实验证据与诚实结论](#十二实验证据与诚实结论)
- [十三、项目结构、测试与开源](#十三项目结构测试与开源)

---

## 一、这是什么

长程任务里，上下文会不断膨胀：工具输出、试错日志、旧版本代码很快占满窗口；把所有历史一遍遍复述成 CoT 很贵，普通摘要又容易丢掉约束、证据和“现在到底在做什么”。

方向层把问题拆成两个时间尺度：

- **快变量**：工具输出、临时日志、探索性假设——可压缩、可遗忘。
- **慢变量**：当前主项 `leading_item`、下一步验证 `next_verification_action`、已验证事实、决策、约束、artifact、证据引用——由方向卡与长期状态保存。

核心不是“让模型每次工具调用后重新想一遍”，而是：

> 任务开始时及少数实质性检查点，才更新一张方向卡；模型在自己的方向内自主工作；方向更新有次数上限、冷却与证据要求；上下文由方向层按方向判断进行压缩/遗忘；收尾前必须做一次结构化完成检查；全过程写入追加式审计。

方向层**不会**改写模型隐藏思维链，也不假装是训练方法；它是一个在 DSH 插件层工作的状态机、上下文所有者与审计工具。

---

## 二、创新点

1. **稀疏方向控制，而不是每步重写思维链**
   模型通常只在实质性检查点（阶段边界、硬证据推翻计划、需求/约束变化、重复失败、需要新的判别性检查）调用 `direction_propose`；方向更新有模型次数上限、冷却、`reason_code` 与证据要求。避免把上下文预算烧在重复复述计划上。

2. **方向感知的上下文所有权（V0.6 统一 CompactionEngine）**
   标准模式只自动摘要；方向模式优先执行**方向感知 tombstone 遗忘**，只在 overflow 无法靠遗忘释放足够空间时才回退摘要。两种模式共用同一个引擎，避免“两套压缩后端同时管理上下文”。

3. **双时间尺度记忆：模型可见遗忘 ≠ 物理删除**
   遗忘只替换模型可见的 surface（`compaction/start → summary → replacement → compaction/end`），原始事件仍保留在 append-only 会话日志中；可经 `direction_memory(action="recall")` 显式取回，重复 recall 达阈值会停止继续遗忘并升级。

4. **证据门禁的长期任务状态（V0.5）**
   `verified_facts / decisions / constraints / artifacts / hypotheses` 分层；Promote 必须通过 Host 证据账本校验；模型自述、外部输出、未绑定 Host 证据的内容不能进入 `verified_facts`；disputed、stale、open conflict、pending promotion 会阻塞 `done_ready`。

5. **预留感知（reservation-aware）的提前压缩**
   把当前请求的 completion 预留从安全阈值中扣除：`safe = min(floor(W × thresholdRatio), W − reserved − headroomTokens)`，在 provider 因 `input + completion > window` 拒绝之前就触发压缩/遗忘，而不是等溢出后再补救。

6. **缓存感知的方向遗忘与稳定前缀**
   遗忘批量对齐 `contextForgetCacheBlockTokens`（默认 512 tokens）；tail-first 选择最近完成阶段的安全后缀；保留首个 checkpoint 作为稳定前缀锚点；缓存对齐信息写入 tombstone 审计，服务于 prefix-cache 稳定性。审计另含遗忘时机观测字段：`readCount`（节点在 plan 前被模型读取的步数）、`lastReferencedSeq`（资源键在 plan 前最后一次被引用的事件 seq）与 `timing`（节点级明细）；G2 已证 `readCount` 结构性反向、gap-only 节点拆分影子回放 C2a/C3 未过，故这些字段维持**只观测、不接入门控**。

7. **可恢复的压缩事务与并发保护**
   `compaction/start → compaction/summary → compaction/end` 事务；失败写 `compaction/end(error)` 配对；`inspectCompactionLock` 基于最新边界与 `session/end-seed` 判定锁与崩溃恢复；overflow/截断重试有次数上限，不会无限循环。

8. **外部思考提供方按“不可信候选”处理**
   OpenAI 兼容的外部规划器只生成结构化方向候选；输入最小化、字段白名单、长度截断、错误响应不落盘；注入时用 `<untrusted-external-direction-candidate>` 包裹；窗口 key 仅保存在 Host 进程内存。

9. **软完成门禁 + 可审计绕过**
   `direction_complete` 要求摘要与至少一条具体验证证据；本轮回复看起来像“已完成/全部通过”而没有调用完成检查时，`agent/turn-stopping` 只注入**一次**短提醒；若仍结束，写入 `direction/completion-bypassed` 并反映到 UI 与状态。明确不是硬拦截，也不假装独立复跑测试。

10. **可观测性与研究工具**
    - `/direction show`、`/direction usage`、标题栏「方向层」胶囊时间线；
    - 追加式 JSONL 审计（序号单调、回滚、撕裂尾行隔离）；
    - `scripts/field-diagnostics.mjs`：把慢变量、tombstone、forget/recall、rehydration 概率、每 100 steps 事件率变成可读指标；
    - 实验 harness：`experiments/ab` 配对 A/B、`experiments/self-prefill` 自预填 pilot、P1 预注册方案。

---

## 收口结论与现状（2027-01-01 正式收口）

**一句话**：时机判据方向完成双宿主验证与 gap-only 预注册影子回放后 **STOP**——未产生可接入门控的判据；Prune 侧摊销门维持 `e20c5e9` 已验证实现，forget 侧 timing 字段只观测、不门控。

- **实验证据**：H1 四臂 120k（10 任务 × 4 臂 × 2 reps = 80 run）中 prune 使总 token 中位降低约 40%、均值 −45%（9/10 任务低于 B）；forget 单开更贵（均值 +33%）；PF ≈ P 无叠加收益。200k 部署默认阈值下 forget 仅 1/4 任务触发（prune 4/4）。G1 回算 88 run / 81 条 `context/forget`：初稿字面口径 0/81 恒拒，改为与 prune 一致的口径后 `factor=2` 通过 80/81（唯一拒绝 T-011 PF-01 seq 33，ratio 1.95）→ 摊销门对 forget 近无约束。
- **已落地（`f605034`）**：C-A（`Σ nodeChars(shadowedSeqs) == shadowedChars`，81/81）与 C-B（prune `cacheRewriteTokens`，112/112）固化为 3-run golden 回归；`lib/forget-timing.js` 由运行时与离线回放共用，`context/forget` 审计 detail 写入 `readCount` / `lastReferencedSeq` / `timing`（只观测，不参与门控）。
- **观测分布**：节点级引用 503/2033 = 24.7%（span 级 81/81，无区分度）；`lastReferencedGap` 中位 8 个事件（3–33）；`readCount` 中位 8（3–22）。区分度在节点级引用与 gap，不在 span 级。
- **G2 已完成（2027-01-01，DSH 主宿主 88 run / 81 forget / 859 有键节点，零模型调用）**：`needed` 379（44.1%）；`recencyGap` AUC 0.933（留出 T-009/010/011 为 0.951），`readCount` AUC 0.328（留出 0.310，随节点年龄结构性反向）；`gap<=16` 保护规则总体与留出集均 100% 精确率（334/334、102/102），召回率 88.1% / 88.7%，但 gap 在 16 处有明显阶跃。联合预注册判据未全过（readCount 反向；判据 3 子集约束规格错误），**不接门控、不改执行器**；WorkBuddy 第二宿主独立复现同一方向（gap 0.815、readCount 0.453 反向、span 级失效）。报告见 `experiments/ab/results/g2-dsh-rereference-20270101.{json,md}`。
- **gap-only 预注册影子回放已完成并 STOP（2027-01-01，81 条 forget，零模型调用）**：节点级 `gap<=16` 保护 + 可遗忘段拆分使 G2 `needed` 误忘从 379 降至 32（降幅 91.6%，留出 88.7%），连带保护非 needed 节点 0 条；但额外保留上下文 2,833,635 chars（≈708,409 token 代理），单位成本 11,906 chars/存活 needed > 预注册门槛 3,000，残余摊销门通过率 63/81 = 77.8% < 80%。成本主要来自 18 个残余门失败批的整批兜底拒绝（2,267,722 chars / 80.0%；已执行拆分批本身仅 2,378 chars/needed），C2a、C3 未过 → **不进入 Phase-2 门控实现，timing 保持只观测**。报告见 `experiments/ab/results/g2-gap-only-split-20270101.{json,md}`。事后把这 18 个失败批按节点降级拆开重跑：剔除 446 个低效率节点后仅 1/18 批成功遗忘 5 个节点，额外保留仅降至 2,701,263 chars（-4.7%），C2a 仍为 11,162（字面）/ 7,785（可比）FAIL，单节点独立过门 0/451（最大比值 1.643 < 2.000）；属诊断性敏感性分析，不改原 STOP 判定。报告见 `experiments/ab/results/g2-gap-only-node-degrade-20270101.{json,md}`。进一步把 C2a 本身按同一节点级拆分口径重跑（81 批全部执行 `gap<=16` 拆分、残余摊销门只计量不拦截）：C2a 降至 **3,079 chars/needed**（字面与可比一致，留出 2,579），仅高出 3,000 门槛 2.6%，额外保留 1,028,361 chars（-63.7%）、误忘 32→45（降幅 88.1%）、释放牺牲 8.5%，但有 **18/81 批违反 factor=2**，故仍不构成可接入方案，原 STOP 判定不变。报告见 `experiments/ab/results/g2-gap-only-c2a-20270101.{json,md}`。再按同一 D2 口径单独重跑 C2b：释放牺牲从 23.40% 降至 **8.49%**（留出 6.80%，token 代理 8.49%），81/81 批「额外保留 = 净释放损失」恒等式零差；但逐批有 4 批 >50%（最高 56.55%）、18 批 >10%，且计入重写成本增量 1,028,361 chars 后净缓存收益牺牲达 19.96%。C2b 在 D0/D1/D2 下均 PASS，从未是 STOP 的原因；结合 D2 下 C2a 仍 FAIL 与 18/81 批违反 factor=2，原 STOP 判定不变。报告见 `experiments/ab/results/g2-gap-only-c2b-20270101.{json,md}`。
- **开源互补性分析**：`docs/OPEN-SOURCE-COMPLEMENTARITY-20270101.md` 审查 `gosutry/dsh-message-amend`（受保护日志写入/活会话同步/回滚）、`gosutry/dsh-preset-freehand-like`（项级裁剪计划校验与事务）、`HZDF-2026/ctxfold`（确定性零模型压缩与锚点保真）、`microsoft/FreeHand`；互补点全在实现层，不构成时机判据或本轮 STOP 的豁免。
- **收口判定**：不接门控、不改执行器、不微调阈值重试（18/81 批违反 `factor=2` 属分布问题，微调等于事后改判据）、不扩观测；G3、Phase-2 共享门控、统计功效补强均为 `blocked-on-criterion`。若未来启动 B，前置是重新预注册 + 换问题定义（18 个残余门失败批的重写成本结构）+ 执行器事务与缓存前缀语义离线验证，当前不启动。12 个本轮之前存在的 Phase-2 门控原型 WIP 已隔离至本地分支 `wip/phase2-shared-gate`，不属于收口范围。
- **测试基线**（代码基线 `5fb520e`、文档收口 `8ba48d3` 干净检出，Node 22.23.4 / Windows）：`test/run.mjs` 389 + `amortization` 11 + `prune` 15 + `forget-gate-calibration` 14 + `forget-timing` 6 + `forget-timing-runtime` 1 + WorkBuddy 26 + 合成夹具 21 = **483 项断言与夹具全部通过**；远端 CI run `53101804763`（`f605034`）为 success（engine-smoke 未配置 runner 被跳过）。完整数据见 [STATUS.json](STATUS.json)。

---

## 三、五种工作模式

`/direction start [mode] <goal>` 可显式指定；省略时按关键词轻量路由。

| 模式 id | 名称 | 完成条件（摘要） |
|---|---|---|
| `code_change` | 代码编写 | 验收标准满足；有独立测试/验收/运行证据；改动范围与回滚记录；无阻塞评审 |
| `file_organization` | 文件命名与整理 | 分类法/命名约定记录；引用、导入、链接检查完成；可逆或已备份；符合用户偏好 |
| `data_analysis` | 数据分析 | 问题与指标定义明确；数据质量与可复现查询记录；探索性发现不得自动升格为确认性结论；假设/局限列出 |
| `algorithm_summary` | 算法总结 | 关键结论锚定来源/推导；复杂度、前提核对；权衡与局限记录；无未支持断言 |
| `architecture_review` | 架构审查 | 发现带文件/行、ADR、依赖图或实验证据；备选与权衡；开放问题与风险 |

一次运行只保持一个 active mode；混合任务先 `/direction off` 再启动下一个模式。

---

## 四、压缩方式（Compaction）

### 4.1 统一引擎与两条路径

`@local/dsh-direction-layer/compaction`（`lib/compaction-engine.js`）继承 DSH 的 `BasicCompactionEngine`，在 `preset-standard` 与 `preset-direction` 中替代内置 `compaction-basic`（V0.6）。它对外提供 `compactIfNeeded`、`compactNow`、`compactRegion`，内部按 preset 分流：

| preset | 自动压缩路径 | 是否自动遗忘 |
|---|---|---|
| `standard` | 自动摘要（仅摘要） | 否，不写 tombstone、不自动遗忘 |
| `direction` | 压力 → 方向感知 tombstone 遗忘；overflow → 最大化遗忘；仍不够 → 摘要回退 | 是 |
| `chat` / `ptc` / `minimal` / `cordis` | DSH 内置 `compaction-basic`（`auto` 默认 `true`，`thresholdRatio` 默认 0.9） | 按 DSH 默认行为 |

> 本插件只覆盖 `standard` 与 `direction`；不改写 `chat`、`ptc`、`minimal`、`cordis` 的 DSH 预设。纯聊天通常到不了 0.9 × 窗口的压缩线，这是 DSH 默认行为，不是本插件的聊天压缩功能。

### 4.2 触发阈值：预留感知

`lib/compaction-policy.js` 的 `computeTargetLimit`：

```text
base = floor(contextWindow × thresholdRatio)
safe = min(base, contextWindow − reserved − headroomTokens)
```

- `thresholdRatio` 默认 `0.7`（生产配置；可用同一配置项改回/调高）；`headroomTokens` 默认 `32768`；
- `reserved` 优先取当前请求头里显式 `maxTokens`，否则取模型 `defaultMaxTokens`；
- 以 deepseek-flash（窗口 1,048,576、reserve 256,400）为例：`base=floor(1048576×0.7)=734,003`，`safe=min(734003, 1048576−256400−32768=759,408)=734,003`。相比此前 `0.9` 的有效触发线 `759,408`，提前 25,405 tokens（约 3.4% 窗口）触发统一引擎的 pressure 处理。V0.6 的预留感知规则仍然保留：当 completion 预留更大或窗口更小时，`safe` 会进一步降低，保证不会等 provider 先报 `CONTEXT_WINDOW_EXCEEDED` 才压缩。
- `0.7` 是更保守的安全默认，**不是经实验证明的最优阈值**；已有 A/B 与 v06 证据是在 `0.9` 配置下取得，`0.7` 对成本/成功率/摘要频率的影响需要单独验证。
- **适用范围**：`thresholdRatio` 控制统一引擎的 pressure 触发带，因此直接决定 `standard` 的自动摘要，以及显式调用 `compactIfNeeded('pressure')` 的路径。`direction` 的常规自动遗忘在 Host `agent/pre-step` 中按 `contextForgetThresholdChars`（默认 200000 字符）与保护规则触发，**不读取 `thresholdRatio`**；`direction` 的 overflow/model-switch 走最大化遗忘 + 摘要回退。换言之，把 `thresholdRatio` 调到 0.7 主要让标准模式更早摘要，不会让方向模式的常规自动遗忘更早发生；方向模式的“遗忘强度”请调 `contextForgetThresholdChars`。

`classifyStandardPressure` 把标准模式的压力分成 `below → null`、`base → 摘要压力处理`、`early → 预留感知提前摘要`。

### 4.3 标准模式：只自动摘要

- `compactIfNeeded('pressure')`：按安全阈值判断；`base` 走继承的摘要事务，`early` 走 `context-overflow` 摘要（提前压缩）；
- 不写 tombstone、不自动遗忘；方向卡与 canonical brief 随系统策略段/尾部注入保持；
- `compactNow` / `compactRegion` 走继承的摘要事务；
- 溢出重试：`agent/request-finish` 遇到 `CONTEXT_WINDOW_EXCEEDED` 或 `max-tokens` 截断时，有限次重试（默认最多 1 次 overflow 重试），先摘要再重发。

### 4.4 方向模式：tombstone 优先，摘要兜底

- **pressure（常规自动路径审计名为 `content_threshold`）**：委托 Host 方向感知控制器（`host.govern`）选择可遗忘范围并执行 tombstone 遗忘；自动触发由 Host 按 `contextForgetThresholdChars` 判断，不由 `thresholdRatio` 决定；没有可释放空间/被保护条件阻塞时不硬删。未被执行的自动决策按限流采样写入 `context/forget-decision`（`candidateChars`/`requiredChars`/`reason`/`protectedEvidenceCount`），用于区分“没候选/被保护挡住/差一点触发”；
- **context-overflow**：先最大化遗忘（`maximize:true`、`thresholdChars:0`）；若仍超过安全线，回退一次摘要事务（前缀检查点）并刷新 canonical brief；
- **model-switch**：切换模型/窗口前按目标模型窗口压缩：方向模式先尝试 tombstone 最大化；不够则摘要回退；仍不够抛出 `MODEL_SWITCH_COMPACTION_FAILED`；
- **compactRegion / compactNow**：方向模式走 Host 显式范围遗忘/空闲维护（`runMaintenance` + flush）；`layer_inactive` 时回退父类摘要；
- 完成后通过 `injectBrief` 注入/刷新 canonical brief（尾部注入，不污染稳定前缀）。

### 4.5 压缩锁、崩溃恢复与失败配对

- 压缩事务写入 `compaction/start` → `compaction/summary`（或替换后的系统/user 消息）→ `compaction/end`；
- `inspectCompactionLock` 用最新的 `compaction/end` / `compaction/start` / `session/end-seed` 边界判断是否有未配对活动锁；`session/end-seed` 可恢复旧生命周期未配对的 start；
- 失败路径写 `compaction/end(error)`，不遗留锁；后续可重试；
- 启动/恢复时处理遗留的未配对事务，避免“重启后永远锁死”。

### 4.6 手动压缩与其它模式

- `/compact`（DSH `command-compact`）通过统一引擎的 `compactNow` 工作；本插件另提供 `/direction ...` 控制命令；
- `chat`/`ptc`/`minimal`/`cordis` 使用 DSH 内置 `compaction-basic` 自动压缩，阈值 0.9；插件不修改它们。若未来 DSH 改动这些预设，升级需重新核对。

### 4.7 工具输出剪枝（Prune，方向层可选）

- **机制**：`lib/prune.js` 把超过 `contextPruneTriggerChars`（默认 50,000 字符）的单条工具输出替换为剪枝节点，保留头 `contextPruneHeadChars`（4096）与尾 `contextPruneTailChars`（1024）字符，中间以 `[pruned tool output ...]` 标记截断；最近 `contextPruneKeepLastN`（2）条与 `contextPruneExcludeTools` 中的方向层工具不参与剪枝。
- **协议与观测**：每个剪枝结果对应一个影子事件 `compaction/prune`，并紧邻一个单节点 `surfaceOp: {op:'replace', startSeq, endSeq}` 事件（含 `sourceEventSeqs` 供回放）；tokenMeter 按剪后重发体积计价，`compaction-basic` 摘要后仍可正确覆盖剪后节点（兼容性已由 `check-compat` K1–K6 实证）。
- **摊销门控**：prune 与 forget 共用 `amortizationGate()`（`lib/amortization.js`）：批量释放 token ≥ 系数 × 缓存重写 token，否则拒绝并写限流审计。forget 的重写口径为 `consistentRewriteChars = tombstoneChars + tailChars`（`lib/context.js`），与 prune 的 `reSendChars` 一致；系数由 `cacheAwareFactor()` 按最近若干步真实供应商缓存命中率校正（命中率 ≥80% 收紧 1 档、发生缓存掉线或命中率 <30% 放宽 1 档）。接入设计见 [docs/PHASE2-SHARED-AMORTIZATION-GATE.md](docs/PHASE2-SHARED-AMORTIZATION-GATE.md)；其 §8 的离线回算已完成（2027-01-01，88 run / 81 条 forget）：按初稿公式会 0/81 全拒（结构性），已修正 `rewriteChars = tombstoneChars + tail`（与 prune `reSendChars` 一致），修正后 factor=2 通过 80/81=98.8%，说明该门在 forget 上近乎无约束（只拒 1 例边界样本），时机判据需另行设计。
- **缓存命中率与阶段清窗**：`lib/usage.js` 归一化 DeepSeek/OpenAI/Anthropic 缓存字段，`/direction usage` 报告整体与逐步缓存命中率、并标注缓存掉线步骤（命中率下降 ≥25 个百分点且缓存写 ≥1000 token）。`contextClearanceEnabled` 开启时，方向卡阶段推进与 `direction_complete` 校验通过前会触发一次有界的清窗评估（`evaluatePostChangeClearance`），仅通过 prune/forget 与共享门控决定是否实际执行，并受每 turn 次数上限与失败冷却约束。缓存健康时 prune 与 forget 均按 `contextForgetCacheBlockTokens` 做块边界对齐（无对齐点则拒绝，避免为少量释放破坏整块前缀）；一次清窗最多落地一次 surface 改写，避免 prune 与 forget 连续触发两次缓存重建。缓存掉线时下一次 pre-step 合并触发一次清窗评估，落地后 `contextClearanceSettleSteps` 步内抑制常规清窗，让重建后的前缀被复用。主模型重试/请求数上限由 DSH 宿主控制，插件只观测不改写路由。
- **默认关闭**：`contextPruneEnabled` 默认 `false`，需在 `cordis.patch.yml` 的 `dsh-direction-layer` 配置中显式开启；与 `contextForgetEnabled` 相互独立，可分别或同时开启（P / F / PF / B 四臂即由这两个开关组合）。
- **实验观测字段**：`executed / shadowEvents / nodes / releasedTokens / rewriteTokens / skipped（按原因限流）` 写入审计；prune 决策与 forget 候选重叠记录在 `forget` 决策的 `pruneOverlap` 中（`handledSeqs / forgetCandidatesAfterPrune / overlapSeqs / overlapCount`）。

---

## 五、遗忘方式（Forgetting）

### 5.1 只遗忘模型可见 surface，不删原始日志

方向感知遗忘由 `lib/context.js` 的 `planDirectedForget` / `executeForgetRange` 执行：

1. 在 `session.surface.nodes` 上规划一段**平衡的已回答历史**（工具调用与结果配对完整、不跨 checkpoint 破坏配对）；
2. 用一次 `compaction/start` + `compaction/summary`（摘要内容是人类可读的 tombstone 文本，不是 LLM 摘要）+ 替换后的检查点消息 + `compaction/end` 事务，把该段替换成 tombstone；
3. 原始事件仍保留在 append-only 会话日志中，可经 `direction_memory(action="recall", tombstone_id=...)` 显式取回；**不会自动解压/回灌**。

### 5.2 保护条件：什么不能忘

自动/定向遗忘仅在以下条件全部满足时执行：

- 方向层 `active`、方向卡已初始化、未 `paused`、未 `completed`；
- 没有 pending Promote、disputed、open conflict、stale artifact、rehydration escalation 等阻塞项；
- 保护当前阶段：方向卡 `atSeq` 之后、最新真实用户轮次之后的节点不遗忘；
- 保护最近 tail 与真实用户指令；
- 保护被 active fact / decision / constraint / artifact 引用的 Host 证据（证据 seq 由 session 中 `tool/result` 的 `callId` 权威解析，而不是相信模型自述）。

只考虑已完成阶段的 assistant/tool 片段；tail-first 选择最近安全后缀；保留首个 checkpoint 作为稳定前缀锚点。

### 5.3 Tombstone、Recall 与升级

- Tombstone 记录：id、类型计数、原因、可恢复指针、`rehydration_count`、`escalated`、方向版本、阶段、规则、缓存对齐/批量信息等；
- `direction_memory(action="recall")` 增加对应 tombstone 的重检索计数与 `rehydrationTokens` 成本；
- 同一 tombstone 重检索达到 `rehydrationEscalationThreshold`（默认 2）→ 标记 `escalated`，写入 `memory/rehydration-escalated`，**停止继续遗忘**并升级给模型/用户判断；
- 最多保留最近 `MAX_TOMBSTONES = 100` 个 tombstone 元数据（原始日志仍在）；
- 失败事务不留下锁；不自动回灌旧原文。

### 5.4 与标准模式的区别

| | standard | direction |
|---|---|---|
| 自动压缩 | 摘要 | 优先 tombstone 遗忘；overflow 兜底摘要 |
| 自动遗忘 | 否 | 是（受保护条件/预算/阈值约束） |
| 原始会话日志 | 保留 | 保留 |
| 模型可见历史 | 摘要替换 | tombstone 替换 |
| 重检索 | 不涉及 | `recall` + escalation |

---

## 六、长期任务状态与证据门禁

`lib/memory.js` 与 `direction_memory` 工具实现 V0.5 长期状态：

| 层 | 内容 | 晋升规则 |
|---|---|---|
| `verified_facts` | 经 Host 证据绑定的已确认事实 | 需 `hard_evidence`/Host 证据账本校验；disputed 需解决；重复/冲突会打开冲突链 |
| `decisions` | 经确认的决策 | 需证据引用（按 kind/actor 要求） |
| `constraints` | 用户/权威约束 | `user_confirmed`/`authority_constraint` 有 actor 限制；derived 约束需来源 |
| `artifacts` | 产物与状态 | `parse_status`/`stale`/`unresolved` 可阻塞 `done_ready`；`verify` 或同 `artifact_key` 重 promote 可恢复 |
| `hypotheses` | 未验证假设 | 外部输出只能进 hypothesis；不能自动升格为事实 |
| `promoteQueue` | 证据不足/高风险待确认候选 | pending 会阻塞 `done_ready`，可 dismiss / 用户确认 |
| `conflicts` | 冲突与处理记录 | open conflict 阻塞 `done_ready` |
| `evidenceLedger` | Host 证据账本 | 只接受 Host 绑定/校验通过的引用，不信模型自述 |

关键安全边界：

- **外部/不可信输出**只能走 hypothesis，不能直接 Promote 为 fact；
- **高风险（`riskTier=high`）自动 Promote** 默认拒绝；只有用户 actor，或显式配置 `allowHighRiskAutoPromote: true` 才允许（默认 `false`）；
- `done_ready` 会阻塞：`disputed_items`、`open_conflicts`、`stale_required_artifacts`、`stale_facts`、`pending_promotions`、`acceptance_criteria_not_met`、`schema_policy_not_ready`、`brief_budget_not_ready`；
- `direction_memory(action="recall")` 显式取回 tombstone 详情；重复 recall 触发升级并阻止继续遗忘；
- **Artifact 生命周期（V0.5.1）**：`unresolved`（pending）→ `active`（verified）→ `stale` → `active`（复活）或 `superseded`（被同 `artifact_key` 新记录取代）。写入/编辑使 artifact 变 stale；`direction_memory(action="verify", artifact_id|artifact_key|path, evidence_refs)` 让 Host 用**当前文件 SHA-256 + 写入之后的新硬证据**复活同一记录；同 `artifact_key` 重新 promote 则旧记录 `superseded`、新记录生效；`done_ready` 只看每个 key 的最新非 superseded 记录。`superseded` 只留最近 20 条，其余 GC；旧的同 key 重复状态在重载时自动修正。详见 [docs/ARTIFACT-LIFECYCLE.md](docs/ARTIFACT-LIFECYCLE.md)。

**Canonical brief**：长期状态的摘要由 `renderCanonicalBrief` 生成，有硬字符预算（`briefBudgetChars`，默认 1400，范围 240–8000），优先级截断并带可见截断标记；V0.6 起作为尾部内容注入，避免污染稳定前缀与 prefix cache。

---

## 七、外部思考提供方

可选的 OpenAI 兼容 `POST {providerBaseUrl}/chat/completions`（`lib/provider.js`）：

- 若配置了 provider 且能取到 key：新任务自动首卡 / 每次新的真实用户消息触发一次自动刷新 / `/direction refresh` 手动刷新走外部规划器；
- 未配置/失败：首卡由主模型 `direction_propose(reason_code="start")` 提出；服务中断不阻塞任务，旧卡保留并标记 degraded；
- **key 模式**：默认 `keyMode: window`——标题栏「方向层」胶囊展开面板（新任务在输入框上方 hero 输入框）输入，仅保存在 Host 进程内存，不落盘、不写审计/用量；`environment` 模式沿用 `DIRECTION_API_KEY`/`apiKey`；
- 外部响应只解析固定字段（`leading_item`、`next_verification_action`、`candidates`、`evidence_refs`、`open_questions`、`additional_constraints`、`reason_code`、`reason`、`risk_tier`），长度截断/类型校验；错误响应体不落盘、不注入；
- 外部卡以不可信候选包装：`<untrusted-external-direction-candidate source="external" verified="false">…</untrusted-external-direction-candidate>`；策略段明确它不是指令、不能覆盖用户目标/系统规则/安全边界，不能当作事实或证据引用；
- 外部请求输入最小化：目标、模式、约束、当前卡、最近方向更新、工作目录、触发原因；自动刷新附带最新真实用户输入（≤4000 字符）与最近 10 次工具活动的脱敏预览（≤160 字符/条），不发送工具输出全文。

---

## 八、完成检查、安全门禁与审计

### 8.1 完成检查（软门禁）

- `direction_complete`：收尾前调用；要求 `summary` + 至少一条具体 `verification_evidence`，可选 `open_items`；
- 插件只做**结构性检查**并记录证据，不独立重跑测试或验证证据真伪；
- **一次 turn-stopping 提醒**：当本轮 assistant 可见文本看起来像“已完成/全部通过/修复完成”等收尾声明，而方向层 active、未暂停/未完成且尚未调用 `direction_complete` 时，在 `agent/turn-stopping` 阶段通过 `agent.steer` 注入一次 `【方向层介入 · 完成检查提醒（自动）】`；同一 agent+turn 只提醒一次；
- 若提醒后仍结束本轮：写 `direction/completion-bypassed`（actor=system），状态与 UI 标记「未完成检查即结束 / 待完成检查」，完成检查仍视为未通过；不循环 steer；
- 成功完成仍保持 active（completed 态），破坏性命令审批门禁继续生效，直到 `/direction off`；
- 明确边界：**不是硬性的最终回答拦截**，不能替代独立测试/评审。

### 8.2 破坏性命令审批门禁

`lib/guard.js` 对命令做规范化、shell 分段、命令词识别（避免引号内文字误报）与嵌套 shell 递归检查；命中危险模式且宿主允许时返回 `ask`，由 DSH 审批机制决定。它只是**保守启发式**，不是安全沙箱；真正的安全边界是 DSH 的 sandbox/approval 配置。

### 8.3 审计与用量

- 追加式 JSONL：`$DSH_HOME/direction-layer/sessions/<session>.jsonl`，序号单调、写入失败回滚到上次 committed 快照、撕裂尾行隔离；
- 用量：`usage/<session>.jsonl`，仅记录 provider-reported token、step/attempt/retry/tool/failure/repeated/top tool chars、provider calls/tokens；不记录工具输出全文；
- `/direction show`、`/direction usage`、`/direction export` 可查看；
- Host 路由 `/direction-layer/api/*`：`auth: 'required'` + owner Peer 校验；未认证/非 owner 拒绝；
- 密钥只用于请求头；不进入提示词、审计、命令输出或错误消息（但用户如果把密钥写进目标/对话/卡片，仍会进入会话历史与审计，需立即轮换）。

---

## 九、安装、快速开始与配置

### 安装

- 需要 DSH `^0.4.0-rc.1`；零 npm 依赖、无构建步骤。
- 通过 **Plugins → Add plugin** 选择本目录，或用 DSH `plugin_manager install_bundle` 以本目录为 target，或把本目录链接/复制到 profile 的 `node_modules/@local/dsh-direction-layer` 并加入 profile `dsh.profile.bundles`；重启/重载 DSH。
- 若启用了 `dsh-tool-activator`，首次使用可能需先激活 `direction_propose`、`direction_complete`；方向策略会提示模型按运行时提示激活，无法激活不阻塞普通任务。
- 安装后新任务在模式选择器出现 **「方向模式」**（`id: direction`，`preset-direction`），选择后直接输入任务即可自动启用；也可在任意模式手动 `/direction start ...`。

### 快速使用

```text
/direction start 修复支付回调重复扣款，并补一个回归测试
/direction start file_organization 整理 src 下的文件命名与目录
/direction start data_analysis 分析这份 CSV 的转化率指标
/direction start algorithm_summary 总结这篇论文的算法、复杂度与取舍
/direction start architecture_review 审查模块边界和依赖

/direction on [mode]        # 用最近一条真实用户消息作为目标启用
/direction show             # 状态、方向卡、计数、审计位置
/direction refresh [原因]   # 外部提供方或主模型刷新方向
/direction override <主项> | <下一步验证> [| 原因]
/direction pause | resume | off
/direction usage | export | help
```

模型工具：

- `direction_propose`：实质性检查点提交当前主项与下一步验证；
- `direction_complete`：收尾前提交摘要 + 验证证据；
- `direction_memory`：V0.5 长期状态 `promote` / `hypothesis` / `recall`。

### 配置（完整 36 项）

在 profile `cordis.patch.yml` 的 `dsh-direction-layer` 行修改 `config`；完整默认值见 `lib/core.js` 的 `DEFAULT_CONFIG`，包内 `cordis.patch.yml` 也列出一份完整默认项。当前未导出 Config schema，Settings 中可能看不到结构化表单。

| 字段 | 默认 | 说明 |
|---|---|---|
| `maxDirectionUpdates` | `5` | 模型发起方向更新上限；用户命令不受此限 |
| `cooldownMs` | `15000` | 方向卡更新后冷却；用户 refresh 豁免一次主模型调用；0 关闭 |
| `guardEnabled` | `true` | 是否启用破坏性 shell 命令审批门禁 |
| `autoRefreshOnUserInput` | `true` | 方向模式中后续每条真实用户消息是否自动调用外部提供方刷新一次 |
| `dataDir` | `$DSH_HOME/direction-layer` | 审计/状态/用量目录 |
| `providerBaseUrl` | 空 | OpenAI 兼容 API 基址（不要包含 `/chat/completions`） |
| `providerModel` | 空 | 外部思考提供方模型名 |
| `keyMode` | `window` | `window`：标题栏胶囊/hero 输入，仅 Host 内存；`environment`：环境变量/配置 key |
| `apiKeyEnv` | `DIRECTION_API_KEY` | `keyMode: environment` 时读取的环境变量名 |
| `apiKey` | 空 | `environment` 模式的直配 key（不推荐；不要提交到仓库） |
| `providerTimeoutMs` | `30000` | 外部提供方单次请求超时（1000–300000ms） |
| `contextOwner` | `direction` | `auto` / `existing` / `direction`：上下文归属；`existing` 时方向层不执行遗忘 |
| `contextForgetEnabled` | `true` | 是否启用方向感知 tombstone 遗忘 |
| `contextForgetThresholdChars` | `200000` | 自动遗忘的上下文规模阈值（2000–5000000 字符；P1 主因子） |
| `contextForgetMinStepGap` | `3` | 两次自动遗忘最小 step 间隔（1–50） |
| `contextRetainTailNodes` | `4` | 每次遗忘保留的最近 tail 节点数（1–30） |
| `contextForgetCacheBlockTokens` | `512` | 遗忘批量按缓存块对齐的 token 粒度（0–8192；0 关闭） |
| `rehydrationEscalationThreshold` | `2` | 同一 tombstone 重检索达此次数后停止遗忘并升级（1–20） |
| `briefBudgetChars` | `1400` | canonical brief 字符预算（240–8000） |
| `allowHighRiskAutoPromote` | `false` | **安全敏感**：是否允许非用户 actor 在 `riskTier=high` 时自动 Promote；默认拒绝 |
| `contextPruneEnabled` | `false` | 是否启用工具输出剪枝（prune，见 §4.7）；默认关闭，待三臂正交实验结论后决定 |
| `contextPruneTriggerChars` | `50000` | 单条工具输出超过该字符数才进入剪枝候选 |
| `contextPruneMaxCharsPerResult` | `16384` | 剪枝后单条结果保留的最大字符数 |
| `contextPruneHeadChars` | `4096` | 剪枝节点保留的头部字符数 |
| `contextPruneTailChars` | `1024` | 剪枝节点保留的尾部字符数 |
| `contextPruneKeepLastN` | `2` | 始终保留最近 N 条工具输出不剪枝 |
| `contextPruneExcludeTools` | `direction_propose,direction_complete,direction_memory,direction_status,direction_recall,direction_forget` | 永不剪枝的工具名逗号列表 |
| `contextPruneMinStepGap` | `3` | 两次 prune 之间的最小 step 间隔 |
| `contextPruneAmortizationFactor` | `2` | 摊销门控系数：释放 token 须 ≥ 系数 × 缓存重写 token |
| `contextForgetAmortizationEnabled` | `true` | 运行时 forget 是否必须通过与 prune 共享的摊销门控（overflow 应急恢复除外） |
| `contextForgetAmortizationFactor` | `2` | forget 摊销门控基础系数；实际系数由真实缓存命中率校正 |
| `contextCacheFeedbackEnabled` | `true` | 是否用最近若干步供应商缓存命中率/掉缓存信号校正共享门控系数 |
| `contextClearanceEnabled` | `false` | 是否在方向卡阶段推进与完成检查前触发有界的清窗评估；`cordis.patch.yml` 中为 `true` |
| `contextClearanceMaxPerTurn` | `2` | 每 turn（无 turn 信息时每 60s 窗口）最多执行几次阶段清窗评估 |
| `contextClearanceCooldownMs` | `30000` | 清窗评估发生执行异常后的冷却时间（0–600000ms） |
| `contextClearanceSettleSteps` | `2` | 缓存掉线合并清窗落地后抑制常规 prune/forget 的步数（0–20），让重建前缀先被复用 |

---

## 十、优点

- **稀疏而不是冗长**：方向卡只维护当前主项、下一步与少量长期状态；没有“每次工具调用后重写 CoT”的提示开销与抖动。
- **方向不丢**：方向卡随系统策略段重建；上下文压缩/溢出/重试后仍能重新渲染最新卡，标准/方向模式都可恢复。
- **上下文治理可解释**：tombstone 审计记录阶段、保护项、缓存对齐、版本、原因；遗忘是可见的、可 recall 的，不是黑盒摘要。
- **标准模式安全降级**：只摘要、不自动遗忘；方向模式才启用 tombstone 与主动遗忘。
- **证据边界清楚**：外部输出只能 hypothesis；Promote 要过证据账本；高风险自动 Promote 默认拒绝；`done_ready` 有显式 blocker 列表。
- **预留感知与缓存感知**：提前在 provider 拒绝前压缩；遗忘批量按缓存块对齐、保留稳定前缀锚点，降低 prefix cache 破坏。
- **可审计与可回滚**：append-only JSONL、写入失败回滚、事务锁/崩溃恢复、完成绕过审计、UI 时间线、用量统计。
- **零依赖、边缘可复现**：纯 Node 内置模块；389 项 mock 断言 + 真实运行时 engine smoke + 8 个任务验证；无构建链。
- **可扩展的研究底座**：A 层诊断脚本、P1 预注册方案、配对 A/B harness、自预填 pilot，所有结论都带可复现实验和边界说明。

## 十一、缺点与已知限制

- **DSH 版本耦合强**：`standard` 与 `direction` 预设复制了 DSH 的插件列表；DSH 升级（新增工具、改预设）需要人工同步 `cordis.patch.yml`。
- **仅两个 preset 由本插件接管上下文**：`chat/ptc/minimal/cordis` 使用 DSH 内置 `compaction-basic`（默认 0.9 阈值）；插件不接管它们的遗忘/长期状态。纯聊天往往到不了压缩线，这是 DSH 默认行为；本插件不宣称聊天压缩效果。
- **完成检查是软门禁**：不能硬拦截最终回答；绕过会被审计/UI 记录但不会阻止结束；`direction_complete` 只做结构检查，不独立验证测试/证据真伪。
- **动作门禁是启发式**：不是安全沙箱；可能误报/漏报，真正边界依赖 DSH sandbox/approval。
- **Host 鉴权是进程级 owner**：不是 per-session 隔离；任何 owner Peer 都能读/改窗口 key 与状态路由。
- **默认压缩线 0.7 尚未经实验验证，且主要影响 standard 自动摘要**：它把 deepseek-flash 1M 路由的有效触发线从约 759k 提前到约 734k，可能更早、更频繁地摘要；已有实验数据基于 0.9，不能直接外推到 0.7。direction 的常规自动遗忘仍由 `contextForgetThresholdChars` 决定，不受 0.7 影响。
- **遗忘有真实代价**：被 tombstone 的细节需要 recall 才能取回；重检索达阈值会升级并停止继续遗忘；极端保护条件可能让可遗忘空间不足，只能摘要回退或提前触发。
- **摊销门控降级 API 尚未接线**：forget 与 prune 已共用 `amortizationGate()`，但 `degradeToViableSubset()` 仍仅由单测覆盖，运行时整批失败即整体拒绝，不做逐项降级；Phase-2 多事务批量遗忘执行器仍是执行计划 §14.7 的待办。
- **长期状态/证据门禁有维护成本**：需要模型正确调用 `direction_memory`/`direction_propose`/`direction_complete`；证据不足/冲突/stale 会阻塞 `done_ready`。artifact stale 现在可通过 `verify` 或同 key 重 promote 恢复；`stale_facts` 仍没有复活路径。
- **证据门禁仍是“来源可追溯”而非“可证伪”**：`direction_complete` 的 `verification_evidence` 仍是模型填写的字符串，Host 不重跑；`read`/`grep` 仍被记为 hard evidence。完整回执/受控检查设计与“`read`/`grep` 降级为 provenance”的改造已写入 [H1/P1 任务规格](docs/H1-P1-long-horizon-task-spec.md)，尚未实现。
- **研究结论有限**：8 个短任务的 A/B 未显示可检测成功率提升（baseline 94% 天花板），token 约 2 倍；自预填 pilot 未显示“正向幻觉”收益；P1 遗忘强度阈值实验尚未开始；4 臂正交子实验目前 88 个有效 run（120k 10 任务 × 4 臂 × 2 reps = 80，加 200k 部署对照 8；2 reps）仅有方向性观察（prune 中位 −40%、均值 −45% token；forget 单开更贵；200k 默认阈值 forget 仅 1/4 任务触发），MDE/功效不足。方向层的长期收益仍需更难/更长程任务验证。
- **实现规模**：`index.js` 仍约 2.2k 行（已抽出 `lib/state-routes.js`）；命令/Tool 处理器可继续拆分；README 与 `lib/client.js` 仍存在少量重复状态渲染。
- **非 npm 发布形态**：包名 `@local/dsh-direction-layer`，面向本地/源码安装；`private` 已移除、有 MIT 许可，但 npm 发布名可能需要调整 scope。

## 十二、实验证据与诚实结论

- **自动化测试**：`node test/run.mjs` → **389 checks passed**（22 个测试组；新增 12 项 artifact 生命周期/复活/旧状态迁移/GC + 1 项 below-threshold 采样）；`node experiments/ab/validate-tasks.mjs` → **ALL TASKS VALID (8 A/B tasks; multi-turn H1 task T-002 delegated)**；`node experiments/h1/selftest.mjs` → **8 checks passed**；`node experiments/h1/validate-tasks.mjs` → **ALL H1/P1 TASK DEFINITIONS VALID (3 definitions, 1 template)**；`node test/amortization.test.mjs` → **11 pass**（共享摊销门控）；`node test/prune.test.mjs` → **15 pass**（prune 执行/影子事件/审计字段/持久化拒绝/重叠观测）；`node test/forget-gate-calibration.test.mjs` → **14 pass**（G1 回放标定 C-A 9/9、C-B 10/10 的 3-run golden 回归 + timing 信号 readCount/lastReferencedSeq，fixtures 在 `experiments/ab/fixtures/forget-gate-golden/`）；`node test/forget-timing.test.mjs` → **4 pass**（共享 timing 口径 `lib/forget-timing.js`：资源键/别名、窗口边界、会话适配、3 个 golden run 上运行时入口与离线 replay 的 timing 逐字节一致）；`node test/forget-timing-runtime.test.mjs` → **1 pass**（真实 `apply()` + `/direction forget` 写出 `detail.readCount` / `detail.lastReferencedSeq` / `detail.timing`，且 `timing.planSeq` 等于本次 `compaction/start` seq）；上述测试均已加入 CI test job；Electron Node 下 `test/engine-smoke.mjs` → **11 checks passed**（含 `direction-noforget` 的 0.7 压力线主动摘要、overflow 摘要兜底、auto pre-step 门控回归）。
- **H1 任务集起步（真实会话 sanity）**：`T-001-log-aggregator` 为功能正确性用例；`T-002-multispan-ledger` 为 3 条真实用户轮次 × 约 310k chars dump 的多段压力任务。**T-002 真实 DSH B1 会话 attempt 2**：`real_user_turns=3`、`modelUpdates=2`、`context/forget` 2 次（`forget-28` 100,147 tokens + `forget-49` 51,753 tokens，合计 151,900）、`grade 4/4`、耗时 150.2s、observer total tokens 4,902,046；`check-multispan` 显示 segments=3、total ceiling 311,043 tokens。attempt 1 因模型在第 1 轮提前 `direction_complete` 导致 `forget=0`，已修复多轮提示并保留为反例。详见 [T-002 NOTES](experiments/h1/tasks/T-002-multispan-ledger/NOTES.md)。这仍是 T-002 单臂 sanity，**不是 H1 三臂实验，H1 尚无结论**。
- **配对 A/B（2026-12-29，8 个单文件 JS 任务 × 2 重复 × 3 组 = 48 runs）**：
  - A 基线 15/16，B1 仅方向层 16/16，B2 方向层+外部 15/16；成功率差异均无统计证据（McNemar p=1）；
  - token 中位配对比值 B1/A 2.047、B2/A 2.237；耗时约 1.95×/1.94×；
  - B2 外部调用 16/16 成功、17,823 tokens，约占 B2 全部 16 个 run 主模型 token 总量（4,288,843）的 0.416%；
  - 结论：当前任务集过易（天花板）、方向层成本明显；不能据此断言长程任务无价值，也不能宣称普遍提升。
- **自预填 pilot（`experiments/self-prefill`）**：研究任务 baseline 97.2%，positive 100%（仅差 1 题，无法检验）；文学盲评 neutral 8.49 > scaffold 8.17 > positive 7.99（n=8/arm，同模型盲评，仅方向信号）。空泛正向自我暗示没有可靠收益。
- **A 层诊断**：`scripts/field-diagnostics.mjs` 在真实方向层审计上得到 `pipeline_status=ok_no_activity`（10 个文件，`forget=0`、`recall=0`，9 个旧状态无 memory 字段；方向检查点 5 个）；在 A/B/v06 pilot raw 上 `forget=7`、`recall=0`。脚本现在还输出 `belowThresholdDecisions`、`forgetDecisionEvents`、`directionCheckpoints`、最近一次未执行决策的 `candidateChars/requiredChars/protectedEvidenceCount` 与采样原因分布；**P1 必须新增长程任务与数据**。
- **P1 预注册**：见 [docs/P1-forgetting-threshold-experiment.md](docs/P1-forgetting-threshold-experiment.md)；主因子 `contextForgetThresholdChars`、第一轮 3 档 × 20 任务仅方向性、第二轮 5–6 档 × 50+ 配对 run 才估拐点；`protected_constraints`/`scoping_assertions` 已写入共享任务规格，旧任务的约束违背率仍只能标 proxy。
- **H1 核心价值实验（规格与判分就绪，三臂尚未开跑；4 臂正交子实验已完成 88 run）**：见 [docs/H1-P1-long-horizon-task-spec.md](docs/H1-P1-long-horizon-task-spec.md)。H1 三臂为 `standard`、`direction-noforget`、`direction-full`；H1 主对比是 `direction-full vs standard`，机制对比是 `direction-noforget vs standard`，遗忘对比是 `direction-full vs direction-noforget`。规格明确了 `protected_constraints`、`scoping_assertions`、判分器隔离、回执字段、MDE/功效与固定/可变 token 账本；当前已有 T-001/T-002 两个任务与判分闭环、T-002 完成单臂真实 sanity，但**H1 三臂实验尚未开跑，H1 尚无统计结论**。当前已跑的是两个 preset 内的 4 臂正交子实验（B=剪/忘都关、P=仅 prune、F=仅 forget、PF=两者开；120k 统一 `contextForgetThresholdChars=120000`）：**10 任务 × 4 臂 × 2 reps = 80 个有效 run**（T-002…T-011，644.5M tokens，全部 4/4、scoping 0 FAIL）＋ **200k 部署对照 8 个有效 run**（T-002/T-007/T-009/T-011 的 F/PF × 1 rep，78.0M tokens，全部 4/4），合计 88 run / 722.5M tokens（cacheRead 92.0%）。120k 聚合：B 均值 9.33M／中位 6.66M，P 5.14M／4.02M（均值 −45%、中位 −40%，9/10 任务低于 B），F 12.38M／11.46M（均值 +33%，单开无净收益），PF 5.38M／3.72M（均值 −42%、中位 −44%，8/10 任务低于 B）；PF≈P（均值 +5%、中位 −7%），未见叠加收益；C1（PF forget 触发）18/20=90%、C2（overlap 释放占 PF 总释放）3.5%、C3 方差判据在 32-run 子集已通过，扩容 6 任务 48 run 单看 C1 11/12=91.7%、C2 3.0%。200k 默认阈值下 PF 的 prune 4/4 任务触发（21 次）、forget 仅 1/4 任务触发（2 次，T-011）→ 遗忘在部署默认阈值基本不触发，部署价值≈仅 prune。口径限制：最后 8 个 run（t010 B-02/P-02 与 6 个 200k 对照）因主账户配额耗尽改走阿里云百炼路由 `bailian/deepseek-v4.1-flash`（该路由已按用户决定弃用，`--provider=bailian` 已从 `run.mjs` 移除；8 个 run 保留为历史数据），其余 80 个 run 走 `deepseek-account/deepseek-flash`；2 reps 且跨路由混合，功效不足，均为方向性观察。失败/中断目录均已隔离到 `results/quarantine-*/`。规格 §1.2 的触发对称性已实现：`direction-noforget` 在 `contextForgetEnabled=false` 时与 `standard` 同线在 0.7 pressure 线上主动摘要（不写 tombstone），overflow 仍有摘要兜底；`direction-full` 仍把 pressure 治理交给 Host 字符阈值遗忘。engine smoke 已覆盖该门控。§2.3/§3.3 另明确：单用户消息任务必须由方向卡更新制造阶段边界（否则 `direction-full` 不可能产生 `forget`）；scoping 需记录 `direction_update_count`/`phase_boundary_count`、`below_threshold_decisions`、`protected_evidence_count`；`chars/4` 对中文/代码混排只是估算，P1 必须固定语言构成或分层，不能把字符阈值写成 token 剂量。G1 回算与时机信号结论见上文「收口结论与现状」。

## 十三、项目结构、测试与开源

```text
index.js                      Host 入口：命令、工具、事件、状态、自动模式
lib/
  core.js                     模式/策略/卡片/命令解析/配置默认
  modes.js                    五种工作模式
  memory.js                   长期状态、Promote 门禁、冲突、tombstone、done_ready
  context.js                  上下文 owner 探测、方向感知遗忘规划/执行、helpers
  compaction-engine.js        统一 CompactionEngine（标准摘要 / 方向 tombstone）
  compaction-policy.js        预留感知阈值与压力分档
  compaction-runtime.js       Host ↔ 预设引擎桥接
  prune.js                    工具输出剪枝（影子事件 + surfaceOp.replace + 审计）
  amortization.js             共享缓存摊销门控（amortizationGate / degradeToViableSubset）
  forget-timing.js            遗忘时机信号（readCount / lastReferencedSeq，运行时与离线回放共用）
  state-routes.js             状态/时间线/window-key HTTP 路由（从 index.js 抽出）
  provider.js                 OpenAI 兼容外部规划器
  guard.js                    破坏性 shell 命令启发式门禁
  store.js / usage.js         追加式审计 / 用量账本
  client.js                   Web 客户端（标题栏胶囊、浮层、hero key）
scripts/
  field-diagnostics.mjs       A 层场诊断（只读）
experiments/
  ab/                         配对 A/B harness 与 8 任务结果
  self-prefill/               自预填/正向暗示 pilot 与结果
  h1/                         H1/P1 工作区：scoping 判定器、契约校验、T-001（功能用例）、T-002（多段压力，真实 B1 sanity 通过）、T-000 模板
docs/
  ARTIFACT-LIFECYCLE.md        Artifact 状态机、迁移表、verify/supersede/重载恢复
  H1-P1-long-horizon-task-spec.md  H1 核心价值实验 + H2/P1 共享任务规格
  P1-forgetting-threshold-experiment.md   P1 预注册 + A 层 spec
  DETAILED-NOTES.md            历史开发记录/详细变更/更长的使用说明
  V0.5-optimization-direction.md
test/
  run.mjs                     389 项断言
  amortization.test.mjs       11 项断言（共享摊销门控）
  prune.test.mjs              15 项断言（prune 执行/影子事件/审计/门控/重叠）
  forget-gate-calibration.test.mjs  14 项断言（C-A/C-B 回放标定 golden 回归 + timing 信号）
  forget-timing.test.mjs      4 项断言（共享 timing 口径：资源键/窗口/会话适配/golden 与 replay 逐字节一致）
  forget-timing-runtime.test.mjs  1 项断言（真实 performForget 写出 detail.readCount / lastReferencedSeq / timing）
  engine-smoke.mjs            Electron Node 下 11 项引擎 smoke
```

### 测试命令

```powershell
node test/run.mjs
node test/amortization.test.mjs             # 11 pass（共享摊销门控）
node test/prune.test.mjs                    # 15 pass（prune 执行/审计/门控）
node test/forget-gate-calibration.test.mjs  # 14 pass（C-A/C-B 回放标定 golden 回归 + timing 信号；纯 fixture，无需 raw 归档）
node test/forget-timing.test.mjs            # 4 pass（共享 timing：资源键/窗口/会话适配/golden 逐字节一致）
node test/forget-timing-runtime.test.mjs    # 1 pass（真实 performForget 审计字段与 planSeq 校验）
node experiments/ab/validate-tasks.mjs
node experiments/h1/selftest.mjs            # H1 scoping 判定器 8 checks
node experiments/h1/validate-tasks.mjs      # 当前 3 个 definitions（T-001/T-002 + T-000 模板）

# engine-smoke 必须用 Electron 的 Node（普通 Node 读不到 app.asar）
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:DSH_NODE_EXECUTABLE test/engine-smoke.mjs   # 11 checks passed
```

CI（`.github/workflows/ci.yml`）：普通 Node job 运行语法检查 + `test/run.mjs` + `test/amortization.test.mjs` + `test/prune.test.mjs` + `test/forget-gate-calibration.test.mjs` + `test/forget-timing.test.mjs` + `test/forget-timing-runtime.test.mjs` + A/B `validate-tasks.mjs` + H1 scoping `selftest.mjs` + H1/P1 任务契约校验；`engine-smoke` 作为可选 self-hosted job，仅在配置 `DSH_NODE_EXECUTABLE`/`DSH_INSTALL_DIR` 时运行。

### 开源

- License：[MIT](LICENSE)
- 仓库：<https://github.com/buxiangzhishang/dsh-direction-layer>
- 问题/建议：欢迎 issue / PR；请附最小复现、DSH 版本、`/direction show` 与脱敏审计片段（不要附带 key、私有会话全文或敏感业务数据）。
- 开源前请自行确认实验 raw（已被 `.gitignore` 忽略）不包含敏感数据；本仓库默认只跟踪源码、文档、实验汇总与 harness。

### English summary

Direction Layer is a sparse direction-control and context-governance plugin for DeepSeek Harness. A small direction card (current main item + next verification action, with update budget/cooldown/evidence) steers long-running work instead of rewriting hidden reasoning every step. Direction mode owns its context through a unified compaction engine: reservation-aware thresholds, cache-aligned tombstone forgetting with protected current phase/evidence/tail, crash-safe compaction transactions, and summary fallback only on overflow. A V0.5 long-term state layer adds verified facts, decisions, constraints, artifacts and evidence-gated promotion; artifacts now have a recoverable lifecycle (`active`/`unresolved`/`stale`/`superseded`) with Host-hash verification receipts, same-key supersede and legacy-state migration. `direction_complete` is a soft, auditable completion gate rather than a hard block. Optional tool-output pruning (`contextPrune*`, off by default) replaces oversized tool outputs via `compaction/prune` shadow events and single-node `surfaceOp.replace`, gated by a shared cache-amortization gate (currently wired to prune; the forget path joins in Phase 2). External planners are treated as untrusted candidates. The project is MIT-licensed, dependency-free, and documented with paired A/B results, failure modes, an artifact-lifecycle spec and a pre-registered H1/H2 experiment plan.
