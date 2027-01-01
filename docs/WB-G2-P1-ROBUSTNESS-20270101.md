# WorkBuddy G2 P1：会话级留出与曝光匹配稳健性预注册（运行前冻结）

> 冻结时间：2027-01-01 21:00 +08:00 ｜ 状态：**PRE-REGISTERED，尚未运行**
> 本文件在 P1 脚本实现与执行之前固定语料、分层边界、标签、统计量与判读规则。运行后只允许追加实测结果，不得事后调整分箱、改换标签或据 AUC 高低改变 P0 的 STOP 结论。

## 1. 目标与边界

G2 在 WorkBuddy 上测得 `recencyGap AUC 0.815`（`needed` 标签，未分层）。该数字可能受两类混杂抬高：

1. **会话级泄漏**：同一会话的多个压缩事件若同时进入训练与留出，会话专属任务上下文会造成虚高；
2. **曝光机会混杂**：`gap` / `lastReferencedSeq` 与会话活跃度相关，而活跃窗口内后续工具调用更多，节点有更多机会被再次指向。

P1 只回答一个问题：**上述预测力在会话级留出与曝光匹配分层后是否仍然成立**。这是稳健性检验，不是门控准入测试。

- **不推翻 P0**：`docs/WB-G2-GAP-ONLY-PREREG-20270101.md` 与 `workbuddy/results/wb-g2-gap-only-prereg-20270101.md` 的 STOP 判定（C1a/C1b/C3 FAIL）保持冻结；即使 P1 的 AUC 稳健，也不接门控、不重启 gap-only 策略。
- **唯一口径**：信号仍为 `lib/forget-timing.js#computeForgetTiming`（只看 `seq < planSeq`），结果标签仍为 `workbuddy/lib/g2-rereference.mjs#labelCompactionG2`（只看 `(planSeq, nextPlanSeq)`）。
- **硬约束**：只读本机真实 transcript；零模型调用、零 DSH token、零 WorkBuddy 模型调用；不把 `readCount` 或 span 级引用接入门控；不编造数据。

## 2. 语料、标签与留出（运行前冻结）

| 项 | 冻结定义 |
|---|---|
| 语料 | `~/.workbuddy/projects` 下含 `<cb_summary>` 的真实会话 JSONL；只读；与 P0 同一扫描函数 `workbuddy/lib/transcript-adapter.mjs#buildEvents` / `extractCompactions` |
| 样本单位 | 压缩事件的**有键遮蔽节点**（与 P0 一致，无键节点不计入） |
| 结果窗口 | `(planSeq, nextPlanSeq)` |
| 宽松标签 | `needed = reread ∨ research ∨ repoint`（主报告标签） |
| 保守标签 | `reuse = reread ∨ research`（同步报告，检验标签定义敏感性） |
| 会话级留出 | `sha256(sessionKey)[0] mod 5 == 0` 为 `holdout`，其余为 `train`；`sessionKey` 与 P0 同源（`shortHash(sessionId)` 或 `shortHash(file)`）。同一会话所有压缩事件同属一边，禁止跨边泄漏 |
| 信号方向 | `recencyGap = -gap`、`recencyAge = -age`、`gap=null` 排最低位；AUC > 0.5 表示越近/越热越可能被再引用 |

## 3. 曝光匹配分层（分箱边界运行前冻结）

**主口径 S-window（判读口径）**：按压缩窗口内的工具调用数 `horizonCalls = #tool/call in (planSeq, horizonEnd)` 分层，固定分箱：

| 层 | `horizonCalls` 区间 |
|---|---|
| W0 | `[0, 10)` |
| W1 | `[10, 25)` |
| W2 | `[25, 60)` |
| W3 | `[60, 150)` |
| W4 | `[150, ∞)` |

**辅助口径 S-node（非判据敏感性）**：按节点之后同窗口的工具调用数 `callsAfter = #tool/call in (max(seq, planSeq), horizonEnd)` 分层，排除 `callsAfter < 4`（曝光不足，沿用 G2 已有 `MIN_CALLS=4`），固定分箱 `[4,10)`、`[10,25)`、`[25,60)`、`[60,∞)`。

**统计量**（与 `workbuddy/lib/g2-rereference.mjs#auc` 同源的 Mann-Whitney U，ties=0.5）：

- 层内 `AUC_k = wins_k / (pos_k × neg_k)`，仅对 `pos_k>0 ∧ neg_k>0` 的层定义；
- **分层 AUC** `= Σ_k wins_k / Σ_k (pos_k × neg_k)`（按层内可比对数加权，只比较同曝光层内的阳性-阴性对，从定义上消除跨层曝光差）；
- 同步报告各层 `n / pos / neg / AUC_k` 与 `Δ = AUC_raw − AUC_stratified`，用于观察分层是否改变了幅度。

分层后仍分别在 `overall`、`train`、`holdout` 上计算；双标签 `needed`、`reuse` 均报告。

## 4. 判读规则（稳健性判读，不改变 STOP）

| 规则 | 冻结判读条件 | 含义 |
|---|---|---|
| R1 会话留出 | `recencyGap` 在 `train` 与 `holdout` 的 AUC 均 >0.500 且同向 | 预测力不是会话级事件泄漏造成的 |
| R2 曝光分层 | 主口径 S-window 的分层 AUC >0.500（双标签、`overall` 与 `holdout`），并记录 Δ | 预测力不是窗口活跃度混杂造成的 |
| R3 `readCount` 反向稳健 | `readCount` 在会话留出与曝光分层下的 AUC 均 ≤0.500 | 支持 P2 正式将 `readCount` 从候选判据剔除 |
| R4 标签一致性 | `needed` 与 `reuse` 在 R1/R2/R3 上方向一致 | 结论不依赖宽松标签定义 |

**决策规则**：R1–R4 仅作诊断判读。无论结果如何，P0 的 STOP、三条 `blocked-on-criterion` 与「不接门控」约束均不变；若 R1 或 R2 不成立，则把 `recencyGap AUC 0.815` 明确标注为受混杂影响，不得继续作为候选判据引用。

## 5. 产出与可复现性

- 预注册：`docs/WB-G2-P1-ROBUSTNESS-20270101.md`（本文件）
- 实现：`workbuddy/tools/g2-robustness.mjs`（可导入纯函数供夹具测试）
- 报告：`workbuddy/results/wb-g2-robustness-20270101.{json,md}`
- 回归夹具：`workbuddy/test/g2-robustness.test.mjs`，接入 `.github/workflows/ci.yml` 与 `STATUS.json`
- 所有统计必须可由本机真实 transcript 复现，报告中不输出会话 id 或资源键明文。

## 6. 诚实边界

1. 会话级留出按会话哈希划分，防同一会话跨边泄漏，但不构成独立用户群或跨宿主随机对照；留出样本量若偏小须随结果如实标注。
2. 分层只控制「同窗口工具调用数」这一可观测曝光代理，不能排除任务语义复杂度、模型策略等未观测混杂。
3. `needed` / `reuse` 均为资源键字符串匹配，非语义复用判定；AUC 高不等于可部署，P0 的成本侧 STOP 已证明两者不等价。
4. 不消耗 DSH token、不调用模型、不接门控、不微调任何阈值；不把 span 级引用纳入判据。
