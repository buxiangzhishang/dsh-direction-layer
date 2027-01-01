# WorkBuddy G2 P1：会话级留出与曝光匹配稳健性

生成时间：2027-01-01T13:09:55.036Z ｜ 预注册：`docs/WB-G2-P1-ROBUSTNESS-20270101.md`（运行前冻结）

语料：`~/.workbuddy/projects` 下 110 个会话、19 个含压缩；19 个有效会话（留出 2 个）、109 个压缩事件（留出 17 个）、13794 个有键遮蔽节点（留出 2065 个）。零模型调用、零 DSH token、未接门控。

## 1. 冻结口径

- 信号仅来自 `lib/forget-timing.js#computeForgetTiming`（`seq < planSeq`）；结果标签仅来自 `workbuddy/lib/g2-rereference.mjs#labelCompactionG2`（`(planSeq, nextPlanSeq)`）。
- 会话级留出：`sha256(sessionKey)[0] mod 5 == 0`（与 P0 完全相同）；同一会话所有压缩事件同属一边。
- 主口径 S-window：按窗口 `#tool/call in (planSeq, horizonEnd)` 分层，固定分箱 W0 [0,10)、W1 [10,25)、W2 [25,60)、W3 [60,150)、W4 [150,inf)；分层 AUC = Σ层内 wins / Σ层内(pos×neg)，只比较同层内阳性-阴性对。
- 辅助口径 S-node（非判据）：N0 [4,10)、N1 [10,25)、N2 [25,60)、N3 [60,inf)，最少 4 次调用；因遮蔽节点 `seq < planSeq`，`callsAfter` 恒等于窗口 `horizonCalls`，故仅检验分箱边界敏感性。

## 2. 稳健性判读（R1–R4，诊断性质）

| 规则 | 判读 |
|---|---|
| R1 会话级留出：train 与 holdout 的 recencyGap AUC 均 >0.500 | **成立（功效不足，见下）** |
| R2 曝光分层：overall/train/holdout × 双标签分层 AUC 均 >0.500 | **成立** |
| R3 readCount 反向稳健：留出与分层 AUC 均 ≤0.500 | **成立** |
| R4 双标签方向一致 | **成立** |

> **R1 功效边界**：holdout 仅 2 个会话 / 17 个压缩事件，有效可比对数远小于 train；R1 成立但样本量不足以支撑独立功效，holdout 结果仅作为「无反向」的证据，**不作为独立复现**。

> **P0 STOP 不变**：P0（C1a/C1b/C3 FAIL）保持冻结，任何信号均不接入门控、不微调阈值。

## 3. recencyGap：未分层 vs 曝光匹配分层

| scope | label | raw AUC | S-window 分层 AUC | Δ (raw−strat) | S-node 分层 AUC | 窗口有效可比对数 |
|---|---|---:|---:|---:|---:|---:|
| overall | needed | 0.823 | 0.840 | -0.017 | 0.835 | 15995262 |
| overall | reuse | 0.789 | 0.814 | -0.025 | 0.808 | 16324729 |
| train | needed | 0.818 | 0.841 | -0.023 | 0.835 | 11167332 |
| train | reuse | 0.782 | 0.814 | -0.032 | 0.808 | 11572754 |
| holdout | needed | 0.827 | 0.821 | 0.006 | 0.821 | 388107 |
| holdout | reuse | 0.802 | 0.793 | 0.009 | 0.793 | 356845 |

> 本表为按层内可比对数加权的聚合分层 AUC（只在同曝光层内配对），非单层 AUC 平均；单层阳性数过小者按不可解读处理，见 §6。

## 4. readCount：留出与曝光分层下的方向

| scope | label | raw AUC | S-window 分层 AUC | Δ (raw−strat) | S-node 分层 AUC | 窗口有效可比对数 |
|---|---|---:|---:|---:|---:|---:|
| overall | needed | 0.438 | 0.398 | 0.040 | 0.419 | 15995262 |
| overall | reuse | 0.450 | 0.408 | 0.042 | 0.433 | 16324729 |
| train | needed | 0.420 | 0.376 | 0.044 | 0.401 | 11167332 |
| train | reuse | 0.435 | 0.389 | 0.046 | 0.418 | 11572754 |
| holdout | needed | 0.489 | 0.485 | 0.004 | 0.472 | 388107 |
| holdout | reuse | 0.487 | 0.483 | 0.004 | 0.468 | 356845 |

## 5. 其余信号（观测，不参与判据）

| scope | label | signal | raw AUC | S-window 分层 AUC |
|---|---|---|---:|---:|
| overall | needed | recencyAge | 0.595 | 0.607 |
| overall | needed | prePlanReferenced | 0.675 | 0.684 |
| overall | reuse | recencyAge | 0.582 | 0.600 |
| overall | reuse | prePlanReferenced | 0.652 | 0.662 |
| train | needed | recencyAge | 0.602 | 0.618 |
| train | needed | prePlanReferenced | 0.670 | 0.680 |
| train | reuse | recencyAge | 0.588 | 0.610 |
| train | reuse | prePlanReferenced | 0.647 | 0.658 |
| holdout | needed | recencyAge | 0.607 | 0.592 |
| holdout | needed | prePlanReferenced | 0.691 | 0.693 |
| holdout | reuse | recencyAge | 0.604 | 0.587 |
| holdout | reuse | prePlanReferenced | 0.667 | 0.668 |

## 6. recencyGap 分层明细（窗口曝光层，n_pos < 10 标记为不可解读）

| scope / label | 层 | n | n_pos | n_neg | AUC |
|---|---|---:|---:|---:|---|
| overall · needed | W0 [0,10) | 237 | 10 | 227 | 0.681 |
| overall · needed | W1 [10,25) | 410 | 198 | 212 | 0.770 |
| overall · needed | W2 [25,60) | 2000 | 1025 | 975 | 0.850 |
| overall · needed | W3 [60,150) | 5616 | 3129 | 2487 | 0.846 |
| overall · needed | W4 [150,inf) | 5531 | 3457 | 2074 | 0.833 |
| overall · reuse | W0 [0,10) | 237 | 4 | 233 | 不可解读（n_pos=4<10） |
| overall · reuse | W1 [10,25) | 410 | 181 | 229 | 0.717 |
| overall · reuse | W2 [25,60) | 2000 | 775 | 1225 | 0.763 |
| overall · reuse | W3 [60,150) | 5616 | 2691 | 2925 | 0.811 |
| overall · reuse | W4 [150,inf) | 5531 | 3197 | 2334 | 0.825 |
| train · needed | W0 [0,10) | 237 | 10 | 227 | 0.681 |
| train · needed | W1 [10,25) | 410 | 198 | 212 | 0.770 |
| train · needed | W2 [25,60) | 1657 | 900 | 757 | 0.838 |
| train · needed | W3 [60,150) | 4694 | 2776 | 1918 | 0.838 |
| train · needed | W4 [150,inf) | 4731 | 3057 | 1674 | 0.845 |
| train · reuse | W0 [0,10) | 237 | 4 | 233 | 不可解读（n_pos=4<10） |
| train · reuse | W1 [10,25) | 410 | 181 | 229 | 0.717 |
| train · reuse | W2 [25,60) | 1657 | 681 | 976 | 0.733 |
| train · reuse | W3 [60,150) | 4694 | 2421 | 2273 | 0.799 |
| train · reuse | W4 [150,inf) | 4731 | 2848 | 1883 | 0.842 |
| holdout · needed | W2 [25,60) | 343 | 125 | 218 | 0.868 |
| holdout · needed | W3 [60,150) | 922 | 353 | 569 | 0.845 |
| holdout · needed | W4 [150,inf) | 800 | 400 | 400 | 0.783 |
| holdout · reuse | W2 [25,60) | 343 | 94 | 249 | 0.858 |
| holdout · reuse | W3 [60,150) | 922 | 270 | 652 | 0.828 |
| holdout · reuse | W4 [150,inf) | 800 | 349 | 451 | 0.745 |

> 小样本子层的 AUC 不进入解读（如 `overall · reuse · W0` 仅 4 个阳性）；主判读以 §3 的加权分层 AUC 与双标签方向为准，其权重为层内可比对数，小阳性层占比极低。

## 7. 诚实边界

- Session-level holdout prevents same-session event leakage but is not an independent user cohort; R1 holds yet holdout power is insufficient (few sessions/batches), so holdout is evidence of "no reversal" only, NOT an independent replication.
- Strata with n_pos < 10 are marked uninterpretable and excluded from reading (e.g. overall.reuse W0 has 4 positives); aggregated stratified AUC is dominated by high-count strata and remains valid.
- Stratification controls observable tool-call exposure only; task semantics and model policy remain uncontrolled confounders.
- needed/reuse are resource-key string matches, not semantic reuse; high AUC does not imply deployability (P0 STOP on C1a/C1b/C3 remains frozen).
- S-node shares the same callsAfter=horizonCalls value as S-window for every shadowed node; it only tests alternative bin boundaries.
- No model calls, zero DSH tokens, no gate integration, no threshold retuning; span-level reference is never used.
