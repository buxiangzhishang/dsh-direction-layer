# WorkBuddy G2 P1：会话级留出与曝光匹配稳健性

生成时间：2027-01-01T13:04:14.453Z ｜ 预注册：`docs/WB-G2-P1-ROBUSTNESS-20270101.md`（运行前冻结）

语料：`~/.workbuddy/projects` 下 110 个会话、19 个含压缩；19 个有效会话（留出 2 个）、109 个压缩事件（留出 17 个）、13794 个有键遮蔽节点（留出 2065 个）。零模型调用、零 DSH token、未接门控。

## 1. 冻结口径

- 信号仅来自 `lib/forget-timing.js#computeForgetTiming`（`seq < planSeq`）；结果标签仅来自 `workbuddy/lib/g2-rereference.mjs#labelCompactionG2`（`(planSeq, nextPlanSeq)`）。
- 会话级留出：`sha256(sessionKey)[0] mod 5 == 0`（与 P0 完全相同）；同一会话所有压缩事件同属一边。
- 主口径 S-window：按窗口 `#tool/call in (planSeq, horizonEnd)` 分层，固定分箱 W0 [0,10)、W1 [10,25)、W2 [25,60)、W3 [60,150)、W4 [150,inf)；分层 AUC = Σ层内 wins / Σ层内(pos×neg)，只比较同层内阳性-阴性对。
- 辅助口径 S-node（非判据）：N0 [4,10)、N1 [10,25)、N2 [25,60)、N3 [60,inf)，最少 4 次调用；因遮蔽节点 `seq < planSeq`，`callsAfter` 恒等于窗口 `horizonCalls`，故仅检验分箱边界敏感性。

## 2. 稳健性判读（R1–R4，诊断性质）

| 规则 | 判读 |
|---|---|
| R1 会话级留出：train 与 holdout 的 recencyGap AUC 均 >0.500 | **成立** |
| R2 曝光分层：overall/train/holdout × 双标签分层 AUC 均 >0.500 | **成立** |
| R3 readCount 反向稳健：留出与分层 AUC 均 ≤0.500 | **成立** |
| R4 双标签方向一致 | **成立** |

> **P0 STOP 不变**：仅作诊断稳健性判读：P0 STOP（C1a/C1b/C3 FAIL）保持冻结，任何信号均不接入门控、不微调阈值。

## 3. recencyGap：未分层 vs 曝光匹配分层

| scope | label | raw AUC | S-window 分层 AUC | Δ (raw−strat) | S-node 分层 AUC | 窗口有效可比对数 |
|---|---|---:|---:|---:|---:|---:|
| overall | needed | 0.822 | 0.838 | -0.016 | 0.833 | 15353093 |
| overall | reuse | 0.789 | 0.812 | -0.023 | 0.805 | 15661797 |
| train | needed | 0.817 | 0.838 | -0.021 | 0.832 | 10652404 |
| train | reuse | 0.782 | 0.812 | -0.030 | 0.804 | 11038290 |
| holdout | needed | 0.827 | 0.821 | 0.006 | 0.821 | 388107 |
| holdout | reuse | 0.802 | 0.793 | 0.009 | 0.793 | 356845 |

## 4. readCount：留出与曝光分层下的方向

| scope | label | raw AUC | S-window 分层 AUC | Δ (raw−strat) | S-node 分层 AUC | 窗口有效可比对数 |
|---|---|---:|---:|---:|---:|---:|
| overall | needed | 0.439 | 0.401 | 0.038 | 0.422 | 15353093 |
| overall | reuse | 0.451 | 0.411 | 0.040 | 0.436 | 15661797 |
| train | needed | 0.421 | 0.380 | 0.041 | 0.403 | 10652404 |
| train | reuse | 0.436 | 0.392 | 0.044 | 0.421 | 11038290 |
| holdout | needed | 0.489 | 0.485 | 0.004 | 0.472 | 388107 |
| holdout | reuse | 0.487 | 0.483 | 0.004 | 0.468 | 356845 |

## 5. 其余信号（观测，不参与判据）

| scope | label | signal | raw AUC | S-window 分层 AUC |
|---|---|---|---:|---:|
| overall | needed | recencyAge | 0.599 | 0.603 |
| overall | needed | prePlanReferenced | 0.673 | 0.686 |
| overall | reuse | recencyAge | 0.587 | 0.597 |
| overall | reuse | prePlanReferenced | 0.651 | 0.663 |
| train | needed | recencyAge | 0.606 | 0.612 |
| train | needed | prePlanReferenced | 0.667 | 0.683 |
| train | reuse | recencyAge | 0.592 | 0.607 |
| train | reuse | prePlanReferenced | 0.645 | 0.660 |
| holdout | needed | recencyAge | 0.607 | 0.592 |
| holdout | needed | prePlanReferenced | 0.691 | 0.693 |
| holdout | reuse | recencyAge | 0.604 | 0.587 |
| holdout | reuse | prePlanReferenced | 0.667 | 0.668 |

## 6. recencyGap 分层明细（窗口曝光层）

| scope / label | 层 | n | pos | neg | AUC |
|---|---|---:|---:|---:|---:|
| overall · needed | W0 [0,10) | 237 | 10 | 227 | 0.681 |
| overall · needed | W1 [10,25) | 675 | 292 | 383 | 0.870 |
| overall · needed | W2 [25,60) | 2000 | 1025 | 975 | 0.850 |
| overall · needed | W3 [60,150) | 5351 | 2973 | 2378 | 0.841 |
| overall · needed | W4 [150,inf) | 5531 | 3457 | 2074 | 0.833 |
| overall · reuse | W0 [0,10) | 237 | 4 | 233 | 0.416 |
| overall · reuse | W1 [10,25) | 675 | 269 | 406 | 0.854 |
| overall · reuse | W2 [25,60) | 2000 | 775 | 1225 | 0.763 |
| overall · reuse | W3 [60,150) | 5351 | 2542 | 2809 | 0.804 |
| overall · reuse | W4 [150,inf) | 5531 | 3197 | 2334 | 0.825 |
| train · needed | W0 [0,10) | 237 | 10 | 227 | 0.681 |
| train · needed | W1 [10,25) | 675 | 292 | 383 | 0.870 |
| train · needed | W2 [25,60) | 1657 | 900 | 757 | 0.838 |
| train · needed | W3 [60,150) | 4429 | 2620 | 1809 | 0.831 |
| train · needed | W4 [150,inf) | 4731 | 3057 | 1674 | 0.845 |
| train · reuse | W0 [0,10) | 237 | 4 | 233 | 0.416 |
| train · reuse | W1 [10,25) | 675 | 269 | 406 | 0.854 |
| train · reuse | W2 [25,60) | 1657 | 681 | 976 | 0.733 |
| train · reuse | W3 [60,150) | 4429 | 2272 | 2157 | 0.790 |
| train · reuse | W4 [150,inf) | 4731 | 2848 | 1883 | 0.842 |
| holdout · needed | W2 [25,60) | 343 | 125 | 218 | 0.868 |
| holdout · needed | W3 [60,150) | 922 | 353 | 569 | 0.845 |
| holdout · needed | W4 [150,inf) | 800 | 400 | 400 | 0.783 |
| holdout · reuse | W2 [25,60) | 343 | 94 | 249 | 0.858 |
| holdout · reuse | W3 [60,150) | 922 | 270 | 652 | 0.828 |
| holdout · reuse | W4 [150,inf) | 800 | 349 | 451 | 0.745 |

> 分层明细中 `W0 [0,10)` 仅 237 个节点、`reuse` 阳性个位数；会话级留出仅 2 个会话 / 17 个压缩事件。上述子层的 AUC 波动须按小样本解读，主判读以加权分层 AUC 与双标签方向为准。

## 7. 诚实边界

- Session-level holdout prevents same-session event leakage but is not an independent user cohort; holdout size is reported verbatim.
- Stratification controls observable tool-call exposure only; task semantics and model policy remain uncontrolled confounders.
- needed/reuse are resource-key string matches, not semantic reuse; high AUC does not imply deployability (P0 STOP on C1a/C1b/C3 remains frozen).
- S-node shares the same callsAfter=horizonCalls value as S-window for every shadowed node; it only tests alternative bin boundaries.
- No model calls, zero DSH tokens, no gate integration, no threshold retuning; span-level reference is never used.
