# WorkBuddy G2：readCount–age 相关性前置检查（探索性，非预注册）

生成时间：2027-01-01T13:11:01.172Z ｜ 目的：仅用于判断 P2「控制 age 后的 readCount 条件检验」是否值得跑；**不改变 P0 STOP 与不接门控约束**。

语料：`~/.workbuddy/projects` 下 110 个会话、19 个有效会话（留出 2 个）、109 个压缩事件、13794 个有键遮蔽节点。信号仅来自 `lib/forget-timing.js`，零模型调用、零 DSH token。

## 1. 相关系数（readCount vs age）

| scope | n | Pearson r | Spearman ρ | age 中位 / 均值 | readCount 中位 / 均值 |
|---|---:|---:|---:|---:|---:|
| overall | 13794 | 0.696 | 0.730 | 252 / 361.212 | 7 / 29.889 |
| train | 11729 | 0.702 | 0.728 | 259 / 377.601 | 8 / 33.96 |
| holdout | 2065 | 0.813 | 0.794 | 216 / 268.127 | 5 / 6.768 |

## 2. 判读（按评审给出的阈值，探索性）

- 主判读量取 **Spearman ρ**（readCount 与 age 均为长尾计数变量，秩相关更稳健）：overall 0.730，属 high (>0.7)；P2 是否值得为信息量而跑：**否**。
- 理由：readCount 大概率是 age 的代理；P2「控制 age 后条件效应消失」近乎预定，只为机制记录时才有价值。
- Pearson r 为 overall 0.696、train 0.702、holdout 0.813；overall 略低于 0.7 而 Spearman 超过 0.7，说明单调关系强、尾部非线性，且 readCount 均值 29.889 相对中位 7 存在明显长尾。
- 注意：即使 P2 执行，结果也仅改善机制说明，已冻结的 P0 STOP（C1a/C1b/C3 FAIL）与 readCount 不作单独判据的结论不变。
