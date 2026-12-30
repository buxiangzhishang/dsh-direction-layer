# 配对实验统计分析（pilot）

- 生成：2026-12-29T13:55:26.536Z
- 汇总 run 数：6；重复 key 冲突：0；缺失单元：csv-parser/A/rep1, csv-parser/A/rep2, csv-parser/B1/rep1, csv-parser/B1/rep2, csv-parser/B2/rep1, csv-parser/B2/rep2, inventory-cursor/A/rep1, inventory-cursor/A/rep2, inventory-cursor/B1/rep1, inventory-cursor/B1/rep2, inventory-cursor/B2/rep1, inventory-cursor/B2/rep2
- 任务：csv-parser, inventory-cursor

## 1. 各组总览

| Arm | 配置 | Runs | 隐藏测试通过 | 异常状态 | 平均总 tokens | 中位总 tokens | 平均输入 | 平均输出 | 平均缓存读 | 平均步骤 | 平均工具 | 平均耗时 s | 外部调用/总 tokens | 方向完成 | bypass | 卡来源 | provider 状态 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---|---|
| A | baseline-standard | 2 | 2/2 (100.0%) | 0 | 106,971 | 106,971 | 8,445 | 4,190 | 94,336 | 7.50 | 9.00 | 28.8 | 0/0 | 0/2 | 0 | {"no-direction":2} | {"n/a":2} |
| B1 | direction-main-model-only | 2 | 2/2 (100.0%) | 0 | 174,931 | 174,931 | 12,047 | 11,268 | 151,616 | 8.00 | 10.00 | 55.6 | 0/0 | 2/2 | 0 | {"model":2} | {"not_configured":2} |
| B2 | direction-external-planner | 2 | 2/2 (100.0%) | 0 | 189,854 | 189,854 | 9,533 | 12,961 | 167,360 | 8.50 | 12.00 | 62.5 | 2/2,017 | 2/2 | 0 | {"external":2} | {"ok":2} |

## 2. 分任务结果

| 任务 | A 通过 | B1 通过 | B2 通过 | A 平均 tokens | B1 平均 tokens | B2 平均 tokens | A 平均耗时 s | B1 平均耗时 s | B2 平均耗时 s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| csv-parser | 1/1 | 1/1 | 1/1 | 98,675 | 130,565 | 171,009 | 27.0 | 35.0 | 37.9 |
| inventory-cursor | 1/1 | 1/1 | 1/1 | 115,266 | 219,296 | 208,698 | 30.6 | 76.3 | 87.1 |

## 3. 配对对比（单位：task × rep）

| 对比 | 配对数 | 成功率 C→T | Δ成功率 | McNemar 不一致 (C胜/T胜/同胜/同败) | 精确双侧 p | 总 tokens 均值差 (T-C) [bootstrap 95% CI] | 中位 ratio (T/C) [bootstrap 95% CI] | 均值比 | 符号翻转置换 p | 耗时均值差 s [CI] | 耗时中位 ratio [CI] |
|---|---:|---|---:|---|---:|---|---|---:|---:|---|---|
| B1_vs_A | 2 | 100.0%→100.0% | +0.0pp | 0/0/2/0 | 1 | 67,960 [31,890, 104,030] | 1.613 [1.323, 1.903] | 1.635 | 0.5 | 26.80 [7.95, 45.66] | 1.893 [1.294, 2.491] |
| B2_vs_A | 2 | 100.0%→100.0% | +0.0pp | 0/0/2/0 | 1 | 82,883 [72,334, 93,432] | 1.772 [1.733, 1.811] | 1.775 | 0.5 | 33.67 [10.89, 56.45] | 2.123 [1.403, 2.844] |
| B2_vs_B1 | 2 | 100.0%→100.0% | +0.0pp | 0/0/2/0 | 1 | 14,923 [-10,598, 40,444] | 1.131 [0.952, 1.310] | 1.085 | 1 | 6.86 [2.94, 10.79] | 1.113 [1.084, 1.141] |

## 4. 逐 run 明细

| Run | 任务 | Arm | rep | 状态 | 隐藏测试 | 总 tokens | 输入 | 输出 | 缓存读 | 步骤 | 工具 | 外部调用/tokens | 方向完成 | bypass | 卡来源 | provider | 耗时 s |
|---|---|---|---:|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---|---|---:|
| pilot-csv-parser-A-01 | csv-parser | A | — | completed | 17/17 ✓ | 98675 | 12427 | 3816 | 82432 | 7 | 9 | 0/0 | — | — | — | — | 27.0 |
| pilot-csv-parser-B1-01 | csv-parser | B1 | — | completed | 17/17 ✓ | 130565 | 15143 | 5982 | 109440 | 7 | 9 | 0/0 | yes | no | model | not_configured | 35.0 |
| pilot-csv-parser-B2-01 | csv-parser | B2 | — | completed | 17/17 ✓ | 171009 | 8496 | 6353 | 156160 | 9 | 11 | 1/1029 | yes | no | external | ok | 37.9 |
| pilot-inventory-cursor-A-01 | inventory-cursor | A | — | completed | 12/12 ✓ | 115266 | 4463 | 4563 | 106240 | 8 | 9 | 0/0 | — | — | — | — | 30.6 |
| pilot-inventory-cursor-B1-01 | inventory-cursor | B1 | — | completed | 12/12 ✓ | 219296 | 8951 | 16553 | 193792 | 9 | 11 | 0/0 | yes | no | model | not_configured | 76.3 |
| pilot-inventory-cursor-B2-01 | inventory-cursor | B2 | — | completed | 12/12 ✓ | 208698 | 10569 | 19569 | 178560 | 8 | 13 | 1/988 | yes | no | external | ok | 87.1 |

## 5. 口径与限制

- 成功 = 隐藏判分器全部断言通过（`grade.ok === true`）；失败、超时、错误均计入各自 arm 的分母。
- token 为 observer 账本中供应商返回的用量；`totalTokens` 含缓存读写口径，不等于账单金额。
- 成功率对比使用精确 McNemar（不一致 0 对时 p=1）；成本使用配对 bootstrap（10,000 次重采样，固定随机种子）与配对符号翻转置换检验（≤20 对时穷举）。
- task × rep 是配对单位；同一任务重复次数的结果仍相关，区间与 p 值仅作探索性推断；结论需结合效应量、区间与任务样本量。
- 机器可读明细：C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\pilot-analysis.json
