# 开源代码借鉴与互补性分析（2027-01-01）

范围：`gosutry/dsh-message-amend`、`gosutry/dsh-preset-freehand-like`、`HZDF-2026/ctxfold`、`microsoft/FreeHand`。结论先行：**存在创新性且可互补，但互补点全部在实现层（受保护写入、项级裁剪计划校验、确定性锚点保真），没有一项提供可替代 G2 的遗忘时机判据；在当前 gap-only 影子回放未过预注册判据的前提下，只作为实现储备，不接入门控、不消耗 DSH token。**

## 1. gosutry/dsh-message-amend（v0.2.0，MIT）

- 定位：DSH 会话日志就地编辑插件（用户正文、助手正文/思考、图片、压缩检查点），`index.js` + `client.js`，约 2,862 行，DSH `>=0.3.0-rc.2`。
- 可借鉴机制（原码位置）：
  - `commitLog(ctx, id, file, mutate, opts)`（`index.js:990`）：按会话串行化 `withCommitLock`（`:941`），区分 `live` / `lease` / `unmanaged` 三种写入模式；`flushWriter` 先排空活写句柄，占用时返回 409，不无锁整文件覆盖；同步段无 `await`，避免 DSH 异步追加插入。
  - 事务完整性：写前校验 `session` 题头与 `seq` 连续性（`:1046`），写后回读比对事件数与题头，失败回滚到写入前字节（`:1055`、`:1067`）；多帧 zstd 逐帧解码与未完成帧拒绝（`:639`、`:684`）。
  - 活会话与派生缓存同步：`syncLiveSession`（`:830`）同时更新仓库 Session 与 agent 持有的 Session（含 `data.events` 快照）、`reprojectChangedEvent`（`:796`）重算消息投影、`invalidateDerivedHistory`（`:886`）递增 `contentGeneration`、`probeDerived`（`:896`）验证模型读到新内容。
  - 压缩格式版本与文案跟随：`EXPECTED_LOG_VERSION = 4`、`checkpointFormat()` 从宿主源码解析标签常量，不一致只回提示不静默（`:118`–`:186`）。
- 对本项目的价值：若未来过判据需要「按节点拆分遗忘批次」，最难的不是打分而是**受保护地改写活会话日志与失效派生缓存**。该插件提供了可直接参照的写事务协议，正好覆盖影子回放 §4 提出的「多段替换事务与缓存前缀语义」风险；其「版本/格式不一致只提示不静默」也契合 `lib/forget-timing.js` 单一口径源原则。
- 局限：不计算缓存摊销、不标注再引用、不做时机判断；改的是既有消息内容，不是按节点淘汰 surface 节点。

## 2. gosutry/dsh-preset-freehand-like（MIT）

- 定位：DSH 极简 Agent 预设，含上下文裁剪式压缩（CONTEXT PRUNING）、token 水位、完整输出日志、压缩设置页。上游灵感 `microsoft/FreeHand`。
- 可借鉴机制：
  - 项级裁剪计划：`buildPruningItems`（`lib/compaction-plan.js:103`）把可压缩区间编成带 Turn/Step 与工具配对的编号项；`parsePruningPlan` / `validatePruningPlan`（`:256`、`:312`）严格校验保留项 ID、工具结果摘要合法性、call/result 配对；`assemblePrunedHistory`（`:382`）按计划重建历史。
  - 选区与事务：`selectCompactableRange`（`lib/compaction-transaction.js:31`）在 priced surface 上保留定价近期尾、绝不拆开工具 call/result 对；`prepareCompaction` / `assertWholeSurfaceUnchanged` / `assertSelectedSpanStable` / `commitCompactionBody` 构成锁+回滚+严格变小校验；压缩请求沿用最近请求头以保住缓存前缀；失败尝试的输入/输出/缓存读写 token 全部记入 `lib/output-log.js`。
  - token 水位：`lib/meter.js` 优先读 `sessionProjections.contextPressure` / `tokenUsage`，回退 `tokenMeter.measure()`；与 `lib/amortization.js#cacheFeedbackFromSteps` 的缓存健康反馈天然对接。
- **关键互补点**：当前 `gap<=16` 保护规则无需另造多段替换事务协议——可把它下沉为项级裁剪计划的一条**确定性硬约束**（`validatePruningPlan` 拒绝任何丢弃 `gap<=16` 项的计划），由既有事务、严格变小与缓存前缀逻辑承接。这比影子回放中「每段一个完整墓碑」的保守模型更省成本，但不得据此回改本次回放结果。
- 局限：裁剪项选择由 LLM 计划驱动，存在模型调用与事实漂移风险；其 `retainRatio` / 压力阈值与固定水位不是时机判据，不能替代 `gap`，更不能引入 `readCount` 或 span 级「是否被引用」。

## 3. HZDF-2026/ctxfold（v2.0.0，MIT）

- 定位：确定性、零 LLM 调用的 Agent 上下文压缩（Node >=20，零依赖），模型感知「降智阈值」预算、锚点保真、三级降级（gist → index → tombstone）。
- 创新性：`ANCHOR_RX` 跨全史抽取路径/URL/哈希/带单位数字/命令并置于预算封顶（15%）的 `ANCHORS` 块；长工具输出保留头尾、中段以 sha256 封条折叠；`system`/`pinned` 永不压缩；同输入字节级确定（测试钉死）。
- 对 DSH 的直接证据：`docs/DSH_COMPACTION_ANALYSIS.md` 基于 `@deepseek-ai/dsh-compaction` 解包记录指出：内置 basic 后端摘要走 `ctx.llm.stream()`、替换使**从第一个被遮蔽历史 token 起的 KV 缓存复用失效**、事实漂移无锚点保真层、摘要拒绝规则只有「不缩小则拒绝」。这与本项目 `docs/PHASE2-SHARED-AMORTIZATION-GATE.md §8` 的「重写成本 = 墓碑 + tail」及 `workbuddy` 侧全 span 墓碑负结果相互印证。
- 互补定位：若日后允许零模型调用的确定性降级，其锚点层可作为 `gap<=16` 受保护节点的**内容保真补充**（保住路径/参数/数值而非只保表面节点），但不解决「哪些节点该忘」；其启发式 token 计数 ±10%，不能用于计费或替代 120k 口径。

## 4. microsoft/FreeHand

- 定位：单 bash 工具 + ~200 词描述性提示 + 上下文/成本/时间水位，自动压缩默认关闭、由模型自行管理上下文；仅窗口溢出时兜底摘要。
- 参考价值：方法论对照——「不预设固定阈值、先给可观测计量」与本轮 STOP 判定（观测足够、不接入行为）同向；但模型自管历史属于行为改动，需真实任务与模型调用验证，不在本轮范围。

## 5. 与 gap-only 影子回放的关系

- 上面三项提供「怎么安全地改」与「怎么保证事实不丢」，**没有一项回答「按什么时机、哪些节点该留」**；唯一与时机相关的是本项目的 `lib/forget-timing.js` 与 G2 标签。
- 本次 `g2-gap-only-split-20270101` 的 STOP 结论（C2a 单位成本 11,906 chars/needed > 3,000；C3 残余门通过率 77.8% < 80%）**不因开源互补方案而改变**：互补方案降低成本属于待验证假设，不得用来事后豁免预注册判据；若未来重试，应先重新预注册「项级硬约束 + 已有事务」口径，再谈实现。
- 硬约束不变：不消耗 DSH token、遗忘时机口径只用 `lib/forget-timing.js`、未证明预测力前不接门控、不用 span 级判据、不编造数据。
