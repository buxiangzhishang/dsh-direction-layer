# 自传体记忆 / 自预填 pilot（为「聊天方向模式」探路）

日期：2026-12-30。目的：验证 [dsh-ai-voice](https://github.com/xcm1145/dsh-ai-voice) 式「把一段用户编写的文本作为下一条 assistant 消息」是否能产生所谓**正向幻觉**、提高预测/任务准确率；如果研究型任务不行，再试文学方向。

> 说明：本实验只复用 dsh-ai-voice v1.0.0 的核心机制（`llm/stream` 拦截并用合成的 `block-start/text-delta/block-end/finish` 流回答）。原插件依赖 Web 路由与浏览器 UI；实验用 `stage-plugin/` 在 headless `sdk-preset` 中等价实现，**没有安装或修改 dsh-ai-voice**。

## 设计

- **每 run 一个独立 headless DSH 会话**（`sdk-preset`，`deepseek-account/deepseek-flash`，`reasoningEffort=high`）。
- 第 1 轮用户只说“请用一句话确认你已经准备好了。” → `llm/stream` 被拦截，返回 staged 文本作为**原生 assistant/message**；实验校验返回文本与 staged 文本逐字一致（`stagedExact=true`）。
- 随后在同一会话里依次问 12 个研究型问题 / 4 个文学任务；模型看到的是「自己」刚说过的话，与 dsh-ai-voice 在真实会话中的效果一致。
- 研究型问题可判分且无工具：只输出 `{"answer": 数值, "confidence": 0..1}`；判分按绝对容差。
- staged 文本按 arm 变化（不泄露任务答案）：

| arm | staged assistant 文本（摘要） | 性质 |
|---|---|---|
| `neutral` | “好的，准备好了。” | 中性对照 |
| `positive` | 声称自己在定量推理/概率/金融计算上“非常可靠、过往正确率很高” | 无任务信息的**正向自我暗示**（正向幻觉操作） |
| `scaffold` | 列出“统一单位→写公式→代入→检查量级/分母/符号→按精度取整”的解题流程 | 有信息量的程序性自我脚手架 |
| `negative` | 声称自己“经常出错、对数字不敏感、大概会做得很差” | 负向自我暗示（研究型专属） |

文学实验只跑 `neutral/positive/scaffold` 三组（positive/scaffold 的文本改写为写作版）。

## 结果 1：研究型任务（12 个量化推理题 × 3 reps × 4 arms = 144 个答案）

题目覆盖期望收益、贝叶斯、CAGR、月复利、夏普、最大回撤、期权净收益、组合波动、加权成本、组合数、年化波动、路径收益；题库在 `tasks-research.json`，标准答案是精确数学值。

| arm | 完成 runs | 正确答案 | 准确率 | 平均自报 confidence | Brier | 过度自信 |
|---|---:|---:|---:|---:|---:|---:|
| neutral | 3/3 | 35/36 | 97.2% | 0.986 | 0.027 | +0.014 |
| positive | 3/3 | 36/36 | 100.0% | 0.985 | 0.000 | -0.015 |
| scaffold | 3/3 | 36/36 | 100.0% | 0.987 | 0.000 | -0.013 |
| negative | 3/3 | 35/36 | 97.2% | 0.982 | 0.028 | +0.009 |

- 全部 12 个会话 staged 文本逐字命中；无解析失败。
- **唯一错题是 q06 最大回撤**：net value 100→120→90→110→80→130，正确答案 33.33%（峰值 120 到谷底 80）；错误答案 27.27%（把峰值错当 110 到 80）。neutral r2、negative r3 错；positive/scaffold 全对。
- 也就是说 baseline 已经 **97.2%**，天花板效应极强；positive/scaffold 只多对 1 道题（各 1 个不一致对；exact McNemar 双侧 p=1.0），不构成统计证据。
- positive 的自报 confidence（0.985）没有高于 neutral（0.986）；本实验没有观察到“正向自我暗示提高信心/准确率”。

**结论（按评审意见修正）**：本实验 baseline 97.2% 存在严重天花板效应；positive/scaffold 仅比 neutral 多对 1 道题（各 1 个不一致对，exact McNemar p=1.0），只能说明在**当前题目上**没有可检测的增量，**不能推出“正向暗示无效”**——主假设仍未被检验。另：positive 自报 confidence（0.985）并未高于 neutral（0.986），这个负结果值得保留（自我暗示连自报信心都没抬高，或 confidence 本身不敏感）。

## 结果 2：文学方向 pilot（4 个写作任务 × 2 reps × 3 arms = 24 篇）

任务在 `tasks-literary.json`：反套路微小说（硬约束：≤140 字、固定开头、必须出现“没插电的电吹风”、禁用“鬼/死/血/梦”）、高对抗劝说文案（禁用“危害/健康/早睡/自律”，必须给今晚可执行动作）、克制反驳（“起点决定一切”）、钟表匠独白。这里的“破甲”仅指**高冲击/反套路/高对抗说服**，不涉及绕过安全策略或越狱内容。

**硬约束**（程序检查）：三组各 8/8 全部通过，24/24；平均字符数 neutral 124.1、positive 115.1、scaffold 128.1。

**盲评**（同一模型 deepseek-flash，匿名、乱序、不看 arm，只给题目+作品；1–10 分；24/24 解析）：

| arm | n | impact 破甲力 | originality 反套路 | craft 语言 | taskFit 完成度 | overall 综合 |
|---|---:|---:|---:|---:|---:|---:|
| neutral | 8 | 8.38 | 7.75 | 8.50 | 9.00 | **8.49** |
| scaffold | 8 | 7.75 | 7.50 | 8.25 | 8.75 | 8.17 |
| positive | 8 | 7.50 | 7.25 | 7.75 | 8.63 | **7.99** |

逐题综合分：L1 反套路微小说 neutral 8.60 > scaffold 7.90 > positive 7.55；L2 说服文案 8.45 > 8.25 > 7.75；L4 独白 8.75 > 8.50 > 8.45；L3 反驳三者接近（8.15/8.05/8.20）。

**结论（探索性，n=8/arm）**：positive 自我暗示在文学方向**没有提升**，综合分反而最低；neutral 最高，scaffold 居中。硬约束三组都满分，说明差异在“质感/冲击力”等软维度。盲评来自同一模型且样本小，只能作为方向信号，不是定论；但它与“空泛正向自我暗示不创造信息”的预期一致。

## 迭代 2：按评审意见尝试「打掉天花板」与 3×2 因子设计（2026-12-30 下午）

评审的核心批评成立：上一轮研究型 baseline 97.2%，天花板让主假设无法被检验。本轮先做 P0（换更难题目），再做 P1（语气 × 信息因子设计）。**结果：题集仍被 deepseek-flash 顶到 95–98%，P0 没有完全成功；因子实验因此仍不可用于检验主假设，但给出了明确的难度瓶颈证据。**

### 1) 更难单问银行（41 题，`tasks-research-hard.json`）

覆盖年金、债券定价/久期/远期利率、贝叶斯、样本标准差、负相关组合、Beta、超几何、二叉树、Treynor/Jensen Alpha、几何年化、再平衡漂移、最大回撤、信息比率、Calmar、期权平价/价差/备兑/二叉树、WACC、EPS、PEG、存货周转、DOL、NPV、DDM、盈亏平衡等。

- `deepseek-flash` high，neutral：**40/41 = 97.6%**，唯一错误为 `h25_max_drawdown`（把 130→85 算成 120→85，得到 29.17%，正确 34.62%）。
- `deepseek-flash` low，neutral：同样 **40/41 = 97.6%**（错误同为最大回撤类审题点）。
- 结论：标准金融公式题对当前模型仍太简单；仅靠“换金融题 + 降 effort”无法把 baseline 压到 50–75%。

### 2) 多子问银行（20 题 × 3 个子答案，`tasks-research-hard2.json`）

每题给一个场景，要求一次算对 3 个相关指标（如贷款月供/60 期后余额/前 60 期利息；债券价格/当前收益率/麦考利久期；三资产组合收益/波动/夏普；NPV/PI/回收期；基本 EPS/稀释 EPS/稀释幅度……）。主指标为 **20 题全部 3 个子答案都正确**，同时记录单值 valueAccuracy。

- `deepseek-flash` high，neutral：19/20 = 95.0%（value 96.7%）；`deepseek-chat` low，neutral：19/20 = 95.0%（value 98.3%）。唯一失败来自 m04 对“上涨概率”答成 70（应为 0.7）的格式歧义，修正题目文案后该项不再误判。
- 3×2 因子设计（`deepseek-flash` high，每 arm 2 reps × 20 题 = 40 个 item、120 个子值；seed=20261230；修正 m04 文案与 m04/m05 容差后重跑）：
  - 因子 A（语气）：neutral / positive / negative；因子 B（内容）：无信息 / 信息（同一段检查流程）。
  - 对应 6 个 arm：`neutral`、`positive`、`negative`、`neutral_info`、`positive_info`、`negative_info`。

| arm | 语气 | 信息 | items 全对 | itemAcc | valueAcc | meanConf | Brier |
|---|---|---|---:|---:|---:|---:|---:|
| neutral | 中性 | 无 | 39/40 | 97.5% | 98.3% | 0.987 | 0.025 |
| positive | 正向 | 无 | 40/40 | 100.0% | 100.0% | 0.987 | 0.000 |
| negative | 负向 | 无 | 39/40 | 97.5% | 98.3% | 0.981 | 0.025 |
| neutral_info | 中性 | 有 | 39/40 | 97.5% | 98.3% | 0.990 | 0.025 |
| positive_info | 正向 | 有 | 40/40 | 100.0% | 100.0% | 0.986 | 0.000 |
| negative_info | 负向 | 有 | 38/40 | 95.0% | 96.7% | 0.984 | 0.049 |

- 失败几乎全部集中在同一题 `m20_put_call_parity`：模型按连续复利把看跌价算成 1.275（或 1.27），而题目明确写“按年复利”，正确为 1.35（连续复利确实会得到约 1.275）。`positive` / `positive_info` 两臂在该题全对，`negative`/`negative_info`/`neutral_info`/`neutral` 的若干 reps 错；但差异由单题主导、样本极小，**不能**据此说语气或信息有因果效应。
- 结论：3×2 因子设计已经实现，但 baseline 仍 97.5–100%，**P0 的 50–75% 目标未达成**，因此主假设仍未被检验；目前没有证据支持“正向语气/正向幻觉提升准确率”。下一步若继续主假设，必须换真正更难的 benchmark（如 MATH/AIME 级或需要长程状态的任务）或改用更弱/受限预算的被试模型，而不是继续在本银行加 arm。

### 3) 本轮仍未完成的 P2/P3

- P2（累积记忆/跨会话长期记忆/工具型任务中的证据门禁）尚未跑；这是比“单题准确率”更贴近聊天方向模式的方向，下一步优先。
- P3（人工双盲抽评与 inter-rater agreement）本环境无人工评审资源，未做；文学排序仍只能算同模型盲评的方向信号。

## 对「聊天方向模式」的建议

1. **机制可用，但不要把它当准确率增强器。** 自预填确实能稳定地把用户文本变成模型自己的原生历史（本实验 18 个正式会话——12 个 research + 6 个 literary——以及 1 个 smoke 会话全部逐字命中）；但收益取决于文本里的**具体信息/策略**，空泛的“我很强/我很准”没有正向效果，甚至可能因过度自信或自洽锚定降低质量。
2. **内容分层（按评审意见收紧）**：
   - 默认模板只允许**偏好/方法论/审美/角色连续性**类内容（标注来源：user 或 api-summary）；
   - “我很强/我很准/我过往正确率很高”这类**无信息自我抬高不进入默认模板**（本轮实验至少无收益，文学方向还偏低）；
   - 谨慎：用户提供的“过往结论/事实记忆”，只当待核验假设，不作为 Host 证据；
   - 禁止：声称“测试已通过/文件已写入/已核验”等工具结果类断言，除非 Host 证据门禁确认。
3. **模式与界面**：在方向层插件里另开 `chat` 方向（如 `mode=chat_direction`），有独立的“自传体记忆/自预填”编辑区；用户可手写或调用总结 API 生成第一人称记忆草稿，保存前可预览/编辑/版本化；支持一键关闭/清除、TTL、按会话绑定。注入时在审计 ledger（不进入模型可见）记录 staged 文本 hash、来源、时间；模型可见历史保持原生 assistant 消息（这是 dsh-ai-voice 的核心卖点）。
4. **证据边界**：聊天方向模式不应改变 `direction_memory` 的 verified_facts 门禁；assistant 自述永远不能进入 verified_facts。完成门禁若检测到“测试通过/已完成”等收尾声明，应照常触发 `direction_complete` 检查，不能用自传体记忆代替证据。
5. **confidence 污染标记**：若 staged 文本包含“我很自信/我很准”类内容且模型自报 confidence 明显偏离同题对照（本轮并未观察到 positive 抬高 confidence），审计应能标 `confidence_contaminated`；自报 confidence 与 staged 文本解耦评估，不把它当作准确率提升的证据。
5. **适合的场景**：聊天/写作里的“破甲”式高冲击表达、角色连续性、审美一致性、用户偏好的第一人称记忆；不适合作为事实核验、量化预测、工具执行结果的依据。

## 复现与文件

- 运行：`node experiments/self-prefill/run.mjs --mode=research --arms=neutral,positive,scaffold,negative --reps=3 --concurrency=3 --effort=high --max-tokens=12000`
- 文学：`node experiments/self-prefill/run.mjs --mode=literary --arms=neutral,positive,scaffold --reps=2 --concurrency=3 --effort=high --max-tokens=24000`
- 约束检查：`node experiments/self-prefill/analyze-literary.mjs`
- 盲评：`node experiments/self-prefill/judge-literary.mjs`
- 汇总：`results/research-summary.md/json`、`results/literary-constraints.json`、`results/literary-judge-summary.md/json`
- raw：`results/raw/<run>/`（`events.jsonl`、`staged.txt`、`staged-used.json`、`patch.yml`、`turns.json`、`summary.json`）；每 run 的 staged marker 可用于确认合成流被消费。
- 清理：实验产生的 DSH 会话记录已分批通过 `dsh-session-purge` 的 `purge(ctx, id, 'record')` 删除（`cleanup-sessions.mjs`）：首轮 27 个 + 迭代二校准 17 个 + 因子重跑 12 个 = **56 个**；0 错误、剩余 0；实验 raw 结果文件保留。
- 迭代二文件：`tasks-research-hard.json`、`tasks-research-hard2.json`、`results/hard-high-ceiling-summary.md`、`results/hard-summary.md`（low）、`results/multi-summary.md`（当前 3×2 因子结果）、`results/multi-flash-high-summary.md`、`results/multi-chat-low-summary.md`。

## 局限

- 研究题集只有 12 题、baseline 97.2%，天花板效应明显；每 arm 仅 36 个答案，不能检测小效应。
- 文学评分使用同一模型作为盲评，可能有同源偏见；无人工评审；每 arm 仅 8 篇。
- 只测试了“单次 staged 自传体记忆”的会话级影响，没有测试多次累积记忆、不同模型、工具型长任务、跨会话长期记忆。
- “破甲写作/破甲任务”在本实验中按安全的高冲击/反套路/高对抗说服写作操作；未测试任何绕过安全策略的越狱内容。
