# 配对实验统计分析（formal）

- 生成：2026-12-29T14:32:54.283Z
- 汇总 run 数：48；重复 key 冲突：0；缺失单元：无
- 任务：csv-parser, interval-merge, inventory-cursor, priority-emitter, semver-compare, template-engine, token-bucket, topo-sort

## 1. 各组总览

| Arm | 配置 | Runs | 隐藏测试通过 | 异常状态 | 平均总 tokens | 中位总 tokens | 平均输入 | 平均输出 | 平均缓存读 | 平均步骤 | 平均工具 | 平均耗时 s | 外部调用/总 tokens | 方向完成 | bypass | 卡来源 | provider 状态 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---|---|
| A | baseline-standard | 16 | 15/16 (93.8%) | 0 | 139,753 | 119,262 | 6,801 | 6,408 | 126,544 | 7.56 | 9.56 | 34.5 | 0/0 | 0/16 | 0 | {"no-direction":16} | {"n/a":16} |
| B1 | direction-main-model-only | 16 | 16/16 (100.0%) | 0 | 290,046 | 247,961 | 12,754 | 14,805 | 262,488 | 10.25 | 13.94 | 70.1 | 0/0 | 16/16 | 0 | {"model":16} | {"not_configured":16} |
| B2 | direction-external-planner | 16 | 15/16 (93.8%) | 1 | 268,053 | 273,186 | 12,091 | 15,554 | 240,408 | 9.56 | 11.56 | 69.4 | 16/17,823 | 15/16 | 0 | {"external":16} | {"ok":16} |

## 2. 分任务结果

| 任务 | A 通过 | B1 通过 | B2 通过 | A 平均 tokens | B1 平均 tokens | B2 平均 tokens | A 平均耗时 s | B1 平均耗时 s | B2 平均耗时 s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| csv-parser | 2/2 | 2/2 | 2/2 | 67,368 | 137,462 | 174,009 | 25.0 | 44.1 | 52.9 |
| interval-merge | 2/2 | 2/2 | 2/2 | 125,540 | 223,318 | 294,502 | 30.0 | 49.3 | 58.1 |
| inventory-cursor | 1/2 | 2/2 | 2/2 | 103,840 | 223,600 | 210,227 | 25.4 | 63.9 | 49.2 |
| priority-emitter | 2/2 | 2/2 | 2/2 | 220,863 | 502,752 | 328,600 | 47.5 | 78.4 | 85.7 |
| semver-compare | 2/2 | 2/2 | 1/2 | 201,982 | 291,346 | 280,965 | 46.1 | 65.5 | 106.8 |
| template-engine | 2/2 | 2/2 | 2/2 | 159,167 | 330,974 | 296,201 | 43.3 | 92.1 | 84.0 |
| token-bucket | 2/2 | 2/2 | 2/2 | 114,497 | 395,984 | 369,906 | 30.5 | 105.8 | 74.8 |
| topo-sort | 2/2 | 2/2 | 2/2 | 124,766 | 214,935 | 190,013 | 27.9 | 61.5 | 43.9 |

## 3. 配对对比（单位：task × rep）

| 对比 | 配对数 | 成功率 C→T | Δ成功率 | McNemar 不一致 (C胜/T胜/同胜/同败) | 精确双侧 p | 总 tokens 均值差 (T-C) [bootstrap 95% CI] | 中位 ratio (T/C) [bootstrap 95% CI] | 均值比 | 符号翻转置换 p | 耗时均值差 s [CI] | 耗时中位 ratio [CI] |
|---|---:|---|---:|---|---:|---|---|---:|---:|---|---|
| B1_vs_A | 16 | 93.8%→100.0% | +6.3pp | 0/1/15/0 | 1 | 150,293 [104,761, 203,859] | 2.047 [1.627, 2.645] | 2.075 | 0.000031 | 35.61 [26.22, 46.44] | 1.951 [1.736, 2.410] |
| B2_vs_A | 16 | 93.8%→93.8% | +0.0pp | 1/1/14/0 | 1 | 128,300 [71,963, 182,539] | 2.237 [1.555, 3.007] | 1.918 | 0.000916 | 34.97 [25.66, 45.24] | 1.935 [1.707, 2.430] |
| B2_vs_B1 | 16 | 100.0%→93.8% | -6.3pp | 1/0/15/0 | 1 | -21,993 [-85,929, 37,950] | 0.995 [0.768, 1.308] | 0.924 | 0.517731 | -0.64 [-13.09, 11.97] | 0.976 [0.794, 1.277] |

## 4. 逐 run 明细

| Run | 任务 | Arm | rep | 状态 | 隐藏测试 | 总 tokens | 输入 | 输出 | 缓存读 | 步骤 | 工具 | 外部调用/tokens | 方向完成 | bypass | 卡来源 | provider | 耗时 s |
|---|---|---|---:|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---|---|---:|
| formal-s1-csv-parser-A-01 | csv-parser | A | 1 | completed | 17/17 ✓ | 70870 | 2941 | 4569 | 63360 | 5 | 7 | 0/0 | — | — | — | — | 27.3 |
| formal-s1-csv-parser-A-02 | csv-parser | A | 2 | completed | 17/17 ✓ | 63865 | 2934 | 2819 | 58112 | 5 | 7 | 0/0 | — | — | — | — | 22.6 |
| formal-s1-csv-parser-B1-01 | csv-parser | B1 | 1 | completed | 17/17 ✓ | 142038 | 7302 | 9680 | 125056 | 7 | 9 | 0/0 | yes | no | model | not_configured | 49.5 |
| formal-s1-csv-parser-B1-02 | csv-parser | B1 | 2 | completed | 17/17 ✓ | 132885 | 7591 | 6766 | 118528 | 7 | 9 | 0/0 | yes | no | model | not_configured | 38.7 |
| formal-s1-csv-parser-B2-01 | csv-parser | B2 | 1 | completed | 17/17 ✓ | 213135 | 8328 | 12679 | 192128 | 9 | 11 | 1/1053 | yes | no | external | ok | 66.4 |
| formal-s1-csv-parser-B2-02 | csv-parser | B2 | 2 | completed | 17/17 ✓ | 134883 | 8072 | 6491 | 120320 | 7 | 9 | 1/1021 | yes | no | external | ok | 39.3 |
| formal-s1-interval-merge-A-01 | interval-merge | A | 1 | completed | 27/27 ✓ | 157916 | 7546 | 5602 | 144768 | 9 | 11 | 0/0 | — | — | — | — | 33.7 |
| formal-s1-interval-merge-A-02 | interval-merge | A | 2 | completed | 27/27 ✓ | 93164 | 5708 | 4000 | 83456 | 6 | 7 | 0/0 | — | — | — | — | 26.4 |
| formal-s1-interval-merge-B1-01 | interval-merge | B1 | 1 | completed | 27/27 ✓ | 200226 | 11913 | 7193 | 181120 | 9 | 11 | 0/0 | yes | no | model | not_configured | 41.2 |
| formal-s1-interval-merge-B1-02 | interval-merge | B1 | 2 | completed | 27/27 ✓ | 246410 | 11661 | 11773 | 222976 | 10 | 12 | 0/0 | yes | no | model | not_configured | 57.3 |
| formal-s1-interval-merge-B2-01 | interval-merge | B2 | 1 | completed | 27/27 ✓ | 266693 | 13521 | 9460 | 243712 | 11 | 16 | 1/1182 | yes | no | external | ok | 47.5 |
| formal-s1-interval-merge-B2-02 | interval-merge | B2 | 2 | completed | 27/27 ✓ | 322311 | 12491 | 15548 | 294272 | 11 | 12 | 1/1294 | yes | no | external | ok | 68.7 |
| formal-s1-inventory-cursor-A-01 | inventory-cursor | A | 1 | completed | 12/12 ✓ | 98219 | 3422 | 4045 | 90752 | 7 | 9 | 0/0 | — | — | — | — | 25.8 |
| formal-s1-inventory-cursor-A-02 | inventory-cursor | A | 2 | completed | 11/12 | 109461 | 3957 | 3616 | 101888 | 8 | 9 | 0/0 | — | — | — | — | 25.0 |
| formal-s1-inventory-cursor-B1-01 | inventory-cursor | B1 | 1 | completed | 12/12 ✓ | 197687 | 8138 | 10861 | 178688 | 9 | 11 | 0/0 | yes | no | model | not_configured | 58.9 |
| formal-s1-inventory-cursor-B1-02 | inventory-cursor | B1 | 2 | completed | 12/12 ✓ | 249512 | 8591 | 13465 | 227456 | 11 | 14 | 0/0 | yes | no | model | not_configured | 68.8 |
| formal-s1-inventory-cursor-B2-01 | inventory-cursor | B2 | 1 | completed | 12/12 ✓ | 231956 | 9992 | 9228 | 212736 | 11 | 14 | 1/1014 | yes | no | external | ok | 50.8 |
| formal-s1-inventory-cursor-B2-02 | inventory-cursor | B2 | 2 | completed | 12/12 ✓ | 188498 | 8886 | 8604 | 171008 | 9 | 11 | 1/1000 | yes | no | external | ok | 47.5 |
| formal-s1-priority-emitter-A-01 | priority-emitter | A | 1 | completed | 28/28 ✓ | 249538 | 11175 | 10779 | 227584 | 11 | 12 | 0/0 | — | — | — | — | 50.0 |
| formal-s1-priority-emitter-A-02 | priority-emitter | A | 2 | completed | 28/28 ✓ | 192188 | 9592 | 9412 | 173184 | 9 | 14 | 0/0 | — | — | — | — | 45.0 |
| formal-s1-priority-emitter-B1-01 | priority-emitter | B1 | 1 | completed | 28/28 ✓ | 385174 | 14120 | 14958 | 356096 | 13 | 15 | 0/0 | yes | no | model | not_configured | 69.8 |
| formal-s1-priority-emitter-B1-02 | priority-emitter | B1 | 2 | completed | 28/28 ✓ | 620329 | 25700 | 18757 | 575872 | 16 | 18 | 0/0 | yes | no | model | not_configured | 87.0 |
| formal-s1-priority-emitter-B2-01 | priority-emitter | B2 | 1 | completed | 28/28 ✓ | 346410 | 18022 | 11972 | 316416 | 12 | 13 | 1/1296 | yes | no | external | ok | 56.3 |
| formal-s1-priority-emitter-B2-02 | priority-emitter | B2 | 2 | completed | 28/28 ✓ | 310790 | 13099 | 27739 | 269952 | 9 | 12 | 1/1237 | yes | no | external | ok | 115.1 |
| formal-s2-semver-compare-A-01 | semver-compare | A | 1 | completed | 22/22 ✓ | 226150 | 10835 | 11795 | 203520 | 9 | 11 | 0/0 | — | — | — | — | 52.1 |
| formal-s2-semver-compare-A-02 | semver-compare | A | 2 | completed | 22/22 ✓ | 177814 | 9388 | 8426 | 160000 | 8 | 9 | 0/0 | — | — | — | — | 40.0 |
| formal-s2-semver-compare-B1-01 | semver-compare | B1 | 1 | completed | 22/22 ✓ | 293336 | 13770 | 13710 | 265856 | 10 | 12 | 0/0 | yes | no | model | not_configured | 61.5 |
| formal-s2-semver-compare-B1-02 | semver-compare | B1 | 2 | completed | 22/22 ✓ | 289356 | 14715 | 16337 | 258304 | 9 | 17 | 0/0 | yes | no | model | not_configured | 69.4 |
| formal-s2-semver-compare-B2-01 | semver-compare | B2 | 1 | completed | 7/22 | 56476 | 10725 | 24247 | 21504 | 2 | 3 | 1/1119 | no | no | external | ok | 95.5 |
| formal-s2-semver-compare-B2-02 | semver-compare | B2 | 2 | completed | 22/22 ✓ | 505453 | 17507 | 32522 | 455424 | 11 | 12 | 1/1140 | yes | no | external | ok | 118.1 |
| formal-s2-template-engine-A-01 | template-engine | A | 1 | completed | 22/22 ✓ | 92446 | 6195 | 7275 | 78976 | 5 | 8 | 0/0 | — | — | — | — | 37.5 |
| formal-s2-template-engine-A-02 | template-engine | A | 2 | completed | 22/22 ✓ | 225888 | 7518 | 9602 | 208768 | 11 | 12 | 0/0 | — | — | — | — | 49.1 |
| formal-s2-template-engine-B1-01 | template-engine | B1 | 1 | completed | 22/22 ✓ | 215490 | 11899 | 13895 | 189696 | 8 | 13 | 0/0 | yes | no | model | not_configured | 65.9 |
| formal-s2-template-engine-B1-02 | template-engine | B1 | 2 | completed | 22/22 ✓ | 446457 | 15997 | 26108 | 404352 | 13 | 17 | 0/0 | yes | no | model | not_configured | 118.3 |
| formal-s2-template-engine-B2-01 | template-engine | B2 | 1 | completed | 22/22 ✓ | 312722 | 12600 | 19034 | 281088 | 10 | 12 | 1/1012 | yes | no | external | ok | 84.2 |
| formal-s2-template-engine-B2-02 | template-engine | B2 | 2 | completed | 22/22 ✓ | 279679 | 11845 | 20282 | 247552 | 9 | 12 | 1/1046 | yes | no | external | ok | 83.7 |
| formal-s2-token-bucket-A-01 | token-bucket | A | 1 | completed | 15/15 ✓ | 99931 | 6564 | 5303 | 88064 | 6 | 7 | 0/0 | — | — | — | — | 27.4 |
| formal-s2-token-bucket-A-02 | token-bucket | A | 2 | completed | 15/15 ✓ | 129063 | 7578 | 6285 | 115200 | 7 | 12 | 0/0 | — | — | — | — | 33.7 |
| formal-s2-token-bucket-B1-01 | token-bucket | B1 | 1 | completed | 15/15 ✓ | 359118 | 14733 | 26561 | 317824 | 11 | 18 | 0/0 | yes | no | model | not_configured | 114.2 |
| formal-s2-token-bucket-B1-02 | token-bucket | B1 | 2 | completed | 15/15 ✓ | 432850 | 15872 | 21202 | 395776 | 13 | 20 | 0/0 | yes | no | model | not_configured | 97.4 |
| formal-s2-token-bucket-B2-01 | token-bucket | B2 | 1 | completed | 15/15 ✓ | 350075 | 14326 | 12933 | 322816 | 13 | 15 | 1/1175 | yes | no | external | ok | 58.4 |
| formal-s2-token-bucket-B2-02 | token-bucket | B2 | 2 | completed | 15/15 ✓ | 389736 | 13478 | 21826 | 354432 | 11 | 12 | 1/1153 | yes | no | external | ok | 91.3 |
| formal-s2-topo-sort-A-01 | topo-sort | A | 1 | completed | 27/27 ✓ | 75273 | 4918 | 4051 | 66304 | 5 | 7 | 0/0 | — | — | — | — | 23.6 |
| formal-s2-topo-sort-A-02 | topo-sort | A | 2 | completed | 27/27 ✓ | 174258 | 8537 | 4953 | 160768 | 10 | 11 | 0/0 | — | — | — | — | 32.2 |
| formal-s2-topo-sort-B1-01 | topo-sort | B1 | 1 | completed | 27/27 ✓ | 232918 | 12763 | 12027 | 208128 | 10 | 16 | 0/0 | yes | no | model | not_configured | 59.7 |
| formal-s2-topo-sort-B1-02 | topo-sort | B1 | 2 | completed | 27/27 ✓ | 196952 | 9291 | 13581 | 174080 | 8 | 11 | 0/0 | yes | no | model | not_configured | 63.4 |
| formal-s2-topo-sort-B2-01 | topo-sort | B2 | 1 | completed | 27/27 ✓ | 178790 | 10193 | 6549 | 162048 | 9 | 10 | 1/1078 | yes | no | external | ok | 37.6 |
| formal-s2-topo-sort-B2-02 | topo-sort | B2 | 2 | completed | 27/27 ✓ | 201236 | 10363 | 9753 | 181120 | 9 | 11 | 1/1003 | yes | no | external | ok | 50.3 |

## 5. 口径与限制

- 成功 = 隐藏判分器全部断言通过（`grade.ok === true`）；失败、超时、错误均计入各自 arm 的分母。
- token 为 observer 账本中供应商返回的用量；`totalTokens` 含缓存读写口径，不等于账单金额。
- 成功率对比使用精确 McNemar（不一致 0 对时 p=1）；成本使用配对 bootstrap（10,000 次重采样，固定随机种子）与配对符号翻转置换检验（≤20 对时穷举）。
- task × rep 是配对单位；同一任务重复次数的结果仍相关，区间与 p 值仅作探索性推断；结论需结合效应量、区间与任务样本量。
- 机器可读明细：C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\formal-analysis.json
