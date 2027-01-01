# DSH 侧 G2 再引用评估（离线回算，零模型调用）

来源：88 个有效 H1 run / 81 条 `context/forget` / 2,033 个遮蔽节点，其中 859 个有资源键节点纳入标注。session/run 级聚合，不含原文或资源键。

## 0. 口径与预注册判据

- 时机信号唯一来源：`lib/forget-timing.js (computeForgetTiming / resourceKeyOfCall / keyAliases / normalizeText)`，只看 `(nodeSeq, planSeq)`；统计函数复用 `workbuddy/lib/g2-rereference.mjs (auc / signalStats / thresholdTable)`，与 WorkBuddy G2 同实现。
- planSeq = 每条 `context/forget` 对应的 `compaction/start` seq；结果窗口 `(planSeq, next compaction/start seq)`。
- 标签：`needed` = reread || research || repoint（资源键字符串级下界）；`error`/`correction` 仅为失败弱代理，不代表「因遗忘导致失败」。
- 留出任务：T-009 / T-010 / T-011；其余 7 个任务为 train。判据在回算前预注册，留出集不调参。

| 预注册门槛 | 留出集实测 | 阈值 | 通过 |
|---|---:|---:|---|
| recencyGap AUC | 95.1% | ≥70.0% | 是 |
| readCount AUC | 31.0% | ≥55.0% | 否 |
| gap 阈值（精确率/召回率/不劣于 gap!=null） | 无 | precision≥70% & recall≥50% | 否 |

**判定**：STOP: joint pre-registered criteria fail (readCount AUC reverse; criterion 3 subset constraint unattainable). Timing signals remain observation-only; gap-only protection shows a strong holdout signal and warrants a separate pre-registered node-level shadow replay before any gate wiring.。

判据复核说明（诚实记录，不事后放宽门槛）：预注册判据 3 要求阈值规则的 recall 不低于 `gap!=null`（保留全部 plan 前被引用节点）的基线 recall，而任何真子集按构造都不可能满足，属预注册规格错误；判据 2（readCount AUC ≥55%）实测 31.0% 明确失败，因此「同时满足三条才接门控」的结论仍为 STOP。readCount 在 DSH 中的定义是「`(nodeSeq, planSeq)` 内的 assistant 步数」，随节点年龄单调增大，故与「后续是否被需要」呈结构性反向（WorkBuddy 侧亦为反向 45.3%），只能作交互特征，不能单独当冷度指标。

## 0.1 gap 分箱（判断是否为平滑单调关系）

| gap 区间 | 节点 | needed | 精确率 |
|---|---:|---:|---:|
| 1-4 | 13 | 13 | 100.0% |
| 5-8 | 162 | 162 | 100.0% |
| 9-12 | 138 | 138 | 100.0% |
| 13-16 | 21 | 21 | 100.0% |
| 17-24 | 31 | 1 | 3.2% |
| 25-32 | 70 | 7 | 10.0% |
| 33-64 | 138 | 6 | 4.3% |
| 65-∞ | 28 | 4 | 14.3% |
| null (never pre-plan referenced) | 258 | 27 | 10.5% |

可见 `recencyGap` 的预测力并非平滑衰减，而是在 `gap<=16` 与 `gap>=17` 之间存在明显阶跃（1–16 全 needed，17–24 骤降）；这与 DSH 任务多轮反复操作同一小集合文件的结构有关，`needed` 仍是资源键字符串级下界，不能据此断言「因遗忘导致任务失败」。

## 1. 总体信号区分度（needed）

| 分组 | 节点 | needed（基线） | AUC(recencyGap) | AUC(readCount) | AUC(prePlanReferenced) |
|---|---:|---:|---:|---:|---:|
| 总体 | 859 | 379 (44.1%) | 93.3% | 32.8% | 70.5% |
| train | 570 | 264 (46.3%) | 92.5% | 33.8% | 68.4% |
| holdout | 289 | 115 (39.8%) | 95.1% | 31.0% | 74.6% |
| F 臂 | 332 | 189 (56.9%) | 93.4% | 24.0% | 71.0% |
| PF 臂 | 527 | 190 (36.1%) | 94.1% | 39.5% | 70.2% |
| 120k | 770 | 350 (45.5%) | 93.0% | 34.7% | 71.9% |
| 200k | 89 | 29 (32.6%) | 99.3% | 19.2% | 62.5% |
| path 键 | 721 | 257 (35.6%) | 90.4% | 36.5% | 68.9% |
| command 键 | 138 | 122 (88.4%) | 99.6% | 23.6% | 71.9% |

- 标签构成：reread 344、research 2、rewrite 297、repoint 379（其中排除方向/元工具 repointExec 376）、reuse 344、neededExec 376。
- 弱代理：error 18、correction 2；plan 前已被 Edit/Write 改写的 stale 节点 88，fresh needed 302。
- 中位 readCount：needed 4 vs 非 needed 6；中位 gap：needed 9 vs 非 needed 34。

## 2. 阈值标定（总体，仅观测）

| 规则 | 保留节点 | 召回 needed | 精确率 | 召回率 | 相对基线提升 | 漏掉 needed |
|---|---:|---:|---:|---:|---:|---:|
| any pre-plan ref (gap!=null) | 601 | 352 | 58.6% | 92.9% | 1.327× | 27 |
| ALL nodes | 859 | 379 | 44.1% | 100.0% | 1× | 0 |
| gap<=2 | 0 | 0 | 0.0% | 0.0% | 0× | 379 |
| gap<=4 | 13 | 13 | 100.0% | 3.4% | 2.266× | 366 |
| gap<=6 | 106 | 106 | 100.0% | 28.0% | 2.266× | 273 |
| gap<=8 | 175 | 175 | 100.0% | 46.2% | 2.266× | 204 |
| gap<=12 | 313 | 313 | 100.0% | 82.6% | 2.266× | 66 |
| gap<=16 | 334 | 334 | 100.0% | 88.1% | 2.266× | 45 |
| gap<=24 | 365 | 335 | 91.8% | 88.4% | 2.08× | 44 |
| gap<=32 | 435 | 342 | 78.6% | 90.2% | 1.782× | 37 |
| gap<=48 | 542 | 348 | 64.2% | 91.8% | 1.455× | 31 |
| gap<=64 | 573 | 348 | 60.7% | 91.8% | 1.377× | 31 |
| gap<=128 | 600 | 352 | 58.7% | 92.9% | 1.33× | 27 |
| readCount>=4 | 687 | 248 | 36.1% | 65.4% | 0.818× | 131 |
| readCount>=8 | 160 | 63 | 39.4% | 16.6% | 0.892× | 316 |
| readCount>=12 | 66 | 33 | 50.0% | 8.7% | 1.133× | 346 |
| readCount>=20 | 6 | 2 | 33.3% | 0.5% | 0.755× | 377 |
| readCount>=30 | 0 | 0 | 0.0% | 0.0% | 0× | 379 |

## 3. 留出集阈值标定（判据用，不调参）

| 规则 | 保留节点 | 召回 needed | 精确率 | 召回率 | 相对基线提升 |
|---|---:|---:|---:|---:|---:|
| any pre-plan ref (gap!=null) | 191 | 110 | 57.6% | 95.7% | 1.447× |
| ALL nodes | 289 | 115 | 39.8% | 100.0% | 1× |
| gap<=2 | 0 | 0 | 0.0% | 0.0% | 0× |
| gap<=4 | 0 | 0 | 0.0% | 0.0% | 0× |
| gap<=6 | 27 | 27 | 100.0% | 23.5% | 2.513× |
| gap<=8 | 46 | 46 | 100.0% | 40.0% | 2.513× |
| gap<=12 | 91 | 91 | 100.0% | 79.1% | 2.513× |
| gap<=16 | 102 | 102 | 100.0% | 88.7% | 2.513× |
| gap<=24 | 107 | 102 | 95.3% | 88.7% | 2.396× |
| gap<=32 | 131 | 106 | 80.9% | 92.2% | 2.033× |
| gap<=48 | 164 | 106 | 64.6% | 92.2% | 1.624× |
| gap<=64 | 170 | 106 | 62.4% | 92.2% | 1.567× |
| gap<=128 | 191 | 110 | 57.6% | 95.7% | 1.447× |

参考：`gap<=48` 总体保留 542 / 召回 348（精确率 64.2%）。

## 4. 与 WorkBuddy 第二宿主的关系与边界

- DSH 主宿主与 WorkBuddy 第二宿主共用 `lib/forget-timing.js` 的时机定义与同一套 AUC/阈值统计实现；两者是正交验证，不是互相替代。
- `needed` 是资源键字符串级下界，无法区分「模型本来就会再用到该文件」与「因遗忘而被迫重读」，因此 AUC 与精确率是必要条件而非充分条件。
- 离线影子评估：不接入门控、不改执行器、零模型调用、零 DSH token；200k 部署默认阈值不因本评估改动。

