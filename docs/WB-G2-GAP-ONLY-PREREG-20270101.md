# WorkBuddy G2：gap-only 影子回放预注册判据（运行前冻结）

> 冻结时间：2027-01-01 20:47 +08:00 ｜ 状态：**PRE-REGISTERED，尚未运行**
> 本文件在回放实现与执行之前固定语料、口径、基线、门槛与决策规则。运行后只允许追加实测结果，不得事后修改判据、门槛、兜底模式或成本模型；任何敏感性分析必须显式标注「不改判」。

## 1. 目标与边界

在 WorkBuddy 第二宿主上，用本机真实 transcript 独立检验 DSH 侧 gap-only 节点保护 + 批次拆分策略的**需求侧与成本侧**是否同时成立，从而判断「gap 有预测力但不可部署」是单宿主现象还是跨宿主结构性结论。

- 主宿主对照：`experiments/ab/results/g2-gap-only-split-20270101.md`（81 条 forget / C2a 11,906 chars/needed FAIL、C3 77.8% FAIL → STOP）及其 D1/D2 事后诊断。
- 本回放**不验证新判据、不接入任何门控、不修改执行器或宿主行为**；只读 transcript，零模型调用、零 DSH token、零 WorkBuddy 模型调用。
- 约束继承（逐字遵守方向层）：口径以 `lib/forget-timing.js` 为准；`readCount` / `lastReferencedSeq` 在证明预测力前只观测不接入门控；`readCount` 已由 G2 证伪（DSH AUC 0.328、WorkBuddy 0.453，反向），本回放**不使用 `readCount`**；**不使用 span 级「是否被引用」作判据**（DSH 81/81、WorkBuddy 跨度 gap 几乎恒为 4，均无区分度）。

## 2. 语料与唯一口径

| 项 | 冻结定义 |
|---|---|
| 语料 | `~/.workbuddy/projects` 下含 `<cb_summary>` 的真实会话 JSONL；只读。当前基线 110 个会话 / 19 个含压缩 / 103 个压缩事件 / 12,801 个有键被遮蔽节点 / 7,072 个 `needed`（仅作规模参考，不预设结果） |
| 事件归一 | `workbuddy/lib/transcript-adapter.mjs#buildEvents` → `{seq,type,data}` |
| 压缩点 | `workbuddy/lib/transcript-adapter.mjs#extractCompactions`：`planSeq` = `<cb_summary>` 的 seq；`shadowedSeqs` = `(windowStart, planSeq)` 内 surface 节点；`summaryChars` = 宿主摘要字符数 |
| 结果窗口 | `(planSeq, nextPlanSeq)`，即压缩后至下一次压缩或 transcript 结束 |
| 时机信号 | `lib/forget-timing.js#computeForgetTiming`，**只看 `seq < planSeq`**；节点级 `gap = planSeq - lastReferencedSeq`，`gap=null` 表示 plan 前从未被引用（不得保护） |
| Ground truth | `workbuddy/lib/g2-rereference.mjs#labelCompactionG2` 的 `needed = reread ∨ research ∨ repoint`（资源键字符串级，按同源 `keyAliases` / `normalizeText` 匹配）；**仅覆盖有键遮蔽节点**，无键节点不计入误忘分子/分母 |
| 非判据标签 | `reuse`（保守下界）、`error` / `correction`（失败弱代理）、`rewrite` 仅报告，不参与判据 |
| 留出划分 | **会话级留出**：对 `sessionKey` 取 `sha256(sessionKey)` 首字节 `mod 5 == 0` 为 holdout（约 20%）。同一会话的所有压缩事件同属总体或留出，禁止跨边泄漏；该划分先于运行冻结 |

## 3. 被评估策略（与 DSH 主口径同构）

固定常量（运行前冻结）：`GAP_PROTECT = 16`、`TOKEN_CHARS = 4`、`factor = AMORTIZATION_FACTOR (2)`、`FALLBACK_MODE = whole-reject`。

1. **节点级保护**：遮蔽节点中有资源键且 `gap != null && gap <= 16` 者保留；其余为可遗忘集合 `evictableSet`。
2. **连续段拆分**：按 surface 顺序把 `evictableSet` 拆为极大连续可遗忘段，每段各自放一个替换文本（墓碑）。
3. **残余摊销门**：对拆分后的可遗忘子集调用共享 `lib/amortization.js#amortizationGate(factor=2)`；不通过则**整批拒绝**（保留全部遮蔽内容、零释放、零误忘）。
4. **可遗忘批为空**时记为「全部受保护」，不计入 C3 分母。

### 3.1 成本模型（主判据口径 M-abstract，运行前固定）

采用与 DSH `lib/memory.js#recordForget` 同构的单行墓碑语义，使跨宿主比较检验的是**策略与账目结构**，而非 WorkBuddy 宿主摘要比例：

- `tombstoneChars = 64`：单行模型可见墓碑字符数上界参数，取自 `workbuddy/results/wb-g2-tombstone-20270101.md` §5 的实测估算（64 × 批次数）。
- 分段按每段完整 `tombstoneChars` 计费（**保守上界，不虚构更短墓碑**）：`runTombChars = m × tombstoneChars`，`m` 为连续段数。
- `tailChars` = shadowed slice 最后一个节点之后、`planSeq` 之前的 surface 节点字符和；`protectedCharsInRewrite` = 首个可遗忘位置之后的受保护节点字符和。
- `releaseChars = max(0, evictedChars - runTombChars)`；`rewriteChars = runTombChars + protectedCharsInRewrite + tailChars`。
- `tokens = ceil(chars / 4)`，仅用于摊销比值，非计费 token。
- `extraContextChars`：执行批 = `retainedChars + (m - 1) × tombstoneChars`；兜底拒绝批 = `shadowedChars - tombstoneChars`（对照 B0 单墓碑）。

### 3.2 非判据敏感性（M-host，禁止用于 PASS/STOP）

以宿主实测 `summaryChars`（当前基线合计 12,340,457 chars，占被遮蔽 47.5%）替代 `tombstoneChars` 重算同一账目，单列报告。理由：WorkBuddy `<cb_summary>` 是宿主自动生成的压缩摘要而非 tombstone，按它逐段计费会把成本放大到与 DSH 不可比的量级；因此只作为宿主真实替换成本的参考，**绝不用于事后挑选更有利的口径**。

### 3.3 基线

| 基线 | 定义 |
|---|---|
| B0 | 全批执行（无 gap 保护、单墓碑），误忘 = 全部有键 `needed`，释放/重写按单墓碑计 |
| B1 | 全批直接过 `amortizationGate(factor=2)`（不通过则整批拒绝） |
| B2 | 完全不遗忘（零释放、零误忘的代价上界） |

## 4. 预注册判据（五条全过才允许进入实现可行性分析）

判据与 DSH 侧 `docs/DIRECTION-20270101.md` §4.1.1 保持一致；**总体与留出均须满足**，任一不满足即 STOP。

| 判据 | 门槛（运行前冻结） | 计算口径 |
|---|---|---|
| C1a 误忘减少 | 剩余误忘 ≤25%（降幅 ≥75%） | 策略下被遗忘的有键 `needed` 节点数 / B0 误忘数 |
| C1b 保护召回 | 存活 `needed` / 全批 `needed` ≥0.80 | 含节点规则直接保护 + 兜底整批拒绝救回的 `needed` |
| C2a 单位成本 | 额外保留字符 / 存活 `needed` ≤3,000 | `Σ extraContextChars / Σ savedNeeded`，分母为 0 时记 FAIL |
| C2b 释放牺牲 | 额外保留 ≤ 全批净释放的 50% | `Σ extraContextChars / Σ max(0, B0_releaseChars - split_releaseChars)` |
| C3 摊销兼容 | 非空可遗忘批 `factor=2` 通过率 ≥80% | 通过批数 / 门前 `evictableNodes > 0` 的批数（按总体与留出分别统计） |

**决策规则**：
- 五条全过 → 仅允许进入「实现可行性分析」（多段替换事务与缓存前缀语义的离线验证），**仍不接门控、不改宿主行为**。
- 任一不过 → **STOP：维持 timing 信号 observation-only，不进入 Phase-2 实现，不微调 `GAP_PROTECT` / `factor` / `tombstoneChars`，不改兜底模式，不重新挑选成本模型**。

## 5. 允许的事后诊断（不得改判）

仅在 STOP 判定产出后执行，报告必须标注 `post-hoc diagnostic, STOP unchanged`：

- `degrade-node` 与 `execute-split` 两种 fallback 敏感性（对应 DSH D1/D2）；
- 按 `path` / `command` 键类型、按模型、按暴露匹配分层拆分；
- 归档为 `workbuddy/results/wb-g2-gap-only-prereg-20270101.{json,md}` 与对应回归夹具；
- P1（会话级留出 + 曝光匹配稳健性）与 P2（`readCount` 控制 age 后的条件检验）另行立项，不并入本回放判据。

## 6. 诚实边界

1. WorkBuddy 的 `<cb_summary>` 是宿主在约 50% 上下文阈值触发的自动压缩，不是方向层的主动 forget 决策；宿主可能保留未在 transcript 标记的尾部。
2. `needed` 是资源键字符串级匹配：作为语义复用是下界、作为字面再指向是上界；误忘减少表示「避免重指同一资源」，不等于任务成功率提升或「因遗忘导致失败」。
3. WorkBuddy 宿主不存在多段墓碑替换事务；本回放只评估机制可行性上界，实现前必须确认多段替换事务与缓存前缀语义。
4. `tombstoneChars=64` 是估算上界参数；更换该值会改变 C2a/C3，因此其敏感性必须随主口径一并报告，且不得用于事后改判。
5. 语料为本机同一批真实会话，会话级留出防事件泄漏，但不构成独立用户群或跨宿主随机对照。
6. 本回放遵守：不消耗 DSH token、不调用模型、不编造数据、只观测不接门控；全部指标须可从本机真实 transcript 复现。
