# Direction Layer 配对实验（同任务 A/B）

目标：在**同一任务、同一模型、同一工具/预算**下比较方向层对任务成功率和成本的影响，取代仅凭真实历史账本做因果推断。

## 设计

- **A 基线**：`sdk-preset` 默认 `standard`，不加载方向层插件。挂载实验专用 `@local/dsh-ab-observer`，只记录 usage/工具大小，不注册任何模型可见工具或提示段。
- **B1 仅方向层**：`direction` preset，自动建立方向卡、完成检查与软完成门禁；不配置外部思考提供方（`providerBaseUrl`/`providerModel` 为空）。
- **B2 方向层 + 外部思考**：在 B1 基础上配置 OpenAI 兼容提供方；真实运行需要父进程环境存在 `DIRECTION_API_KEY`（`keyMode: environment`），不会写入报告或 patch。
  - 默认 `providerBaseUrl=https://api.deepseek.com/v1`、`providerModel=deepseek-chat`；可用 `--external-base-url`、`--external-model` 覆盖（本地 mock 仅用于链路验证，结果用独立 mode 标记，不混入真实 pilot）。

### 公平性控制

- 每个 run 使用独立临时工作区副本（`results/raw/<runId>/workspace/repo`），互不共享文件；任务提示完全相同。
- 所有 run 同一路由：`deepseek-account/deepseek-flash`、`reasoningEffort=high`、`maxTokens=24000`、单 run 超时 10 分钟。
- 所有 run 经完全相同的 SDK JSON-RPC 驱动与 observer 采集；observer/方向层数据目录在每个 run 内隔离，不写真实 `~/.dsh/direction-layer`。
- 隐藏测试位于 `hidden/<task>/`，不复制进工作区；每次 run 结束后由独立 Node 进程判分，超时/失败都算失败。
- `run.mjs` 对每个任务×重复块随机排列所选 arms；本轮 pilot 因逐步调试 harness，实际执行顺序为 CSV 的 A→B1、库存的 A→B1；正式实验用 `--reps=2 --seed=20261229` 重新生成随机顺序（48 个全新 run，不复用 pilot 数据）。正式实验拆成两个并发 shard（`formal-s1`/`formal-s2`，各 4 个任务），因此耗时受 2 路并发影响，token 指标不受影响；同一任务内的三个 arm 在同一 shard 中按随机顺序执行。

### 任务与判分

| 任务 | 初始缺陷（隐藏判分） | 参考实现（隐藏判分） | 说明 |
|---|---|---|---|
| `csv-parser` | 8/17 | 17/17 | 引号 CSV 解析：逗号、转义引号、字段内换行、CRLF、空字段 |
| `inventory-cursor` | 2/12 | 12/12 | 稳定排序、分类过滤、不透明游标分页、limit/非法游标校验 |
| `interval-merge` | 6/27 | 27/27 | 闭区间合并/相邻开关、`intersectIntervals`、输入不修改、类型与边界校验 |
| `priority-emitter` | 15/28 | 28/28 | 优先级/稳定顺序、once、触发中 off/新增快照、取消返回、重入与异常 |
| `semver-compare` | 7/22 | 22/22 | SemVer 2.0.0 比较、预发布优先级、caret/tilde/范围 AND/OR |
| `token-bucket` | 5/15 | 15/15 | 可注入时钟的令牌桶、容量上限、时间回退、浮点容差、只读查询 |
| `template-engine` | 2/22 | 22/22 | 点路径/数组索引、HTML 转义与三花括号、过滤器链、strict、模板错误 |
| `topo-sort` | 7/27 | 27/27 | 稳定拓扑排序（入度 0 中 nodes 下标最小）、重复边、环/未知节点错误 |

`validate-tasks.mjs` 对 8 个任务全部验证通过（`results/task-validation.json`）：初始缺陷仓库通过隐藏测试均失败且可见测试至少 1 项失败；参考实现通过全部隐藏断言与可见测试。任务提示词均在 `tasks/<task>.txt`，由 `run.mjs` 动态读取。

## 运行

在插件根目录用 DSH 随附的 Node（本机路径如下；也可把 `$node` 换成任意 Node >=24）：

```powershell
$node = 'D:\deepseek\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'

# 验证 8 个任务的判分器与参考实现
& $node experiments/ab/validate-tasks.mjs

# 只检查计划与 patch
& $node experiments/ab/run.mjs --plan-only --tasks=csv-parser,inventory-cursor --arms=A,B1,B2

# 真实 pilot（A + B1；没有 DIRECTION_API_KEY 时 B2 会标记 blocked，不会伪装运行）
& $node experiments/ab/run.mjs --mode=pilot --provider=deepseek-account `
  --tasks=csv-parser,inventory-cursor --arms=A,B1,B2 `
  --timeout-ms=600000 --max-tokens=24000 --effort=high

# 正式实验（8 个任务 × 2 次重复 × 3 组 = 48 runs；本机拆成两个 shard 并行）
$key = [Environment]::GetEnvironmentVariable('DIRECTION_API_KEY', 'User')
$env:DIRECTION_API_KEY = $key
& $node experiments/ab/run.mjs --mode=formal-s1 --provider=deepseek-account `
  --tasks=csv-parser,interval-merge,inventory-cursor,priority-emitter `
  --arms=A,B1,B2 --reps=2 --seed=20261229 `
  --external-base-url=https://api.deepseek.com/v1 --external-model=deepseek-chat `
  --timeout-ms=600000 --max-tokens=24000 --effort=high
& $node experiments/ab/run.mjs --mode=formal-s2 --provider=deepseek-account `
  --tasks=semver-compare,template-engine,token-bucket,topo-sort `
  --arms=A,B1,B2 --reps=2 --seed=20261229 `
  --external-base-url=https://api.deepseek.com/v1 --external-model=deepseek-chat `
  --timeout-ms=600000 --max-tokens=24000 --effort=high

# 配对统计（exact McNemar、配对 bootstrap、符号翻转置换检验）
& $node experiments/ab/analyze.mjs --mode-prefix=formal --out=formal-analysis
```

B2 真实运行前请确认启动该命令的进程环境中存在 `DIRECTION_API_KEY`。如果 DSH 已经启动，请在启动 DSH 的终端/系统环境中设置后重启相关进程，使子进程继承；不要把 key 粘贴到聊天、记录到文件或提交到仓库。

运行器会：

1. 在 `$DSH_HOME/profiles/sdk-preset/node_modules/@local/` 建立指向本插件和 `observer-plugin` 的 junction（不改 desktop profile 配置）。
2. 为每个 run 生成独立 `patch.yml`，启动 `dsh --profile sdk-preset --patch ...`，通过换行分隔 JSON-RPC 完成 initialize → session/query → session/wait → shutdown。
3. 采集 observer usage、方向层 usage/audit、原始 session events、最终回答、隐藏判分结果，写入 `results/raw/<runId>/`。
4. 生成 `results/pilot-summary.md` 与 `results/summary.json`（按 mode 隔离；mock 用 `plumbing-mock-summary.*`；正式实验各 shard 生成 `formal-s1-summary.*` / `formal-s2-summary.*`，再经 `analyze.mjs` 合并为 `formal-analysis.md/json`）。

### 本地 mock（仅验证 B2 链路）

`mock-external-server.mjs` 启动一个 OpenAI 兼容的假外部规划器，返回固定方向提案与 700 tokens usage。它不调用真实外部模型，不应用于效果/成本结论。plumbing 结果单独存档为 `results/plumbing-mock-summary.md`。

## 指标与统计

- **主指标**：隐藏测试通过（二元，全通过为 1）；配对差值 `B - A`（同任务）。
- **次指标**：observer 记录的未缓存输入、输出、缓存读、总 tokens；墙钟耗时；步骤/尝试/重试/工具调用/失败/重复调用；方向层 `direction.completed` 与 `direction/completion-bypassed`；外部调用次数/成功/tokens；审批次数。
- **分析**：正式实验每个任务每个 arm 至少 2 次重复，成功用 exact McNemar + 配对 bootstrap 95% 区间；连续指标报中位数配对差/比值与 bootstrap 区间。pilot 只是描述性 n=2/arm，不做显著性声明。
- **排除规则**：除 harness/凭据阻塞（记录为 blocked，不当作模型结果）外，不剔除任何 run；隐藏测试失败、超时、finish=error 均计入。

## 正式实验结果（2026-12-29，48 runs）

- 设计：8 个任务 × 2 次重复 × 3 个 arm = 48 个真实 run（`formal-s1`/`formal-s2` 两个 shard，任务内 arm 顺序按 seed=20261229 随机）。48 个 run 全部完成、无重复/无缺失。
- 路由与预算：`deepseek-account/deepseek-flash`、`reasoningEffort=high`、`maxTokens=24000`、单 run 超时 10 分钟；正式实验两组 shard 并发执行，耗时受 2 路并发影响。
- 结果仅按预设口径计入全部 run；两个失败分别为：A 的 `inventory-cursor` rep2 隐藏测试 11/12；B2 的 `semver-compare` rep1 在单次请求触发 `finish=max-tokens`（24,247 output tokens），只完成 2 步，隐藏测试 7/22，按 ITT 计为失败、不剔除、不重跑替换。

| Arm | 隐藏测试通过 | 平均总主模型 tokens | 中位总 tokens | 平均步骤 | 平均工具 | 平均耗时 s | 外部调用 / 外部 tokens | 方向完成 | bypass | 卡来源 / provider 状态 |
|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---|
| A 基线 | 15/16 (93.8%) | 139,753 | 119,262 | 7.56 | 9.56 | 34.5 | 0 / 0 | 0/16 | 0 | no-direction / n/a |
| B1 仅方向层 | 16/16 (100%) | 290,046 | 247,961 | 10.25 | 13.94 | 70.1 | 0 / 0 | 16/16 | 0 | model / not_configured |
| B2 方向层+外部思考 | 15/16 (93.8%) | 268,053 | 273,186 | 9.56 | 11.56 | 69.4 | 16 / 17,823 | 15/16 | 0 | external / ok (16/16) |

配对对比（单位 task × rep，共 16 对；成功用 exact McNemar，成本用配对 bootstrap 10,000 次 + 符号翻转置换检验）：

| 对比 | 成功率 C→T | Δ成功率 | McNemar 不一致 (C胜/T胜/同胜/同败) | 精确 p | 总 tokens 中位配对比值 T/C [95% CI] | 总 tokens 均值差 T-C [95% CI] | 置换 p | 耗时中位配对比值 T/C [95% CI] |
|---|---|---:|---|---:|---|---|---:|---:|
| B1 vs A | 93.8%→100% | +6.3pp | 0/1/15/0 | 1 | 2.047 [1.627, 2.645] | +150,293 [104,761, 203,859] | 0.000031 | 1.951 [1.736, 2.410] |
| B2 vs A | 93.8%→93.8% | 0.0pp | 1/1/14/0 | 1 | 2.237 [1.555, 3.007] | +128,300 [71,963, 182,539] | 0.000916 | 1.935 [1.707, 2.430] |
| B2 vs B1 | 100%→93.8% | -6.3pp | 1/0/15/0 | 1 | 0.995 [0.768, 1.308] | -21,993 [-85,929, 37,950] | 0.517731 | 0.976 [0.794, 1.277] |

解释（探索性）：

- 在本任务套件与预算下，B1/B2 相对 A 没有可检测的成功率提升：Success 对比的精确 McNemar p 均为 1，不一致对只有 0-1 对；基线本身通过 15/16，存在明显天花板效应，任务集对方向层的潜在收益不敏感。
- 成本上，B1/B2 的主模型总 tokens 中位配对比值约 2.05/2.24，均值差约 +15.0 万/+12.8 万 tokens；耗时中位配对比值约 1.95/1.94。配对置换检验 p 很小（0.000031/0.000916），bootstrap 区间不跨 1，但这仍受任务相关性与 2 路并发影响，不应外推到所有任务。
- B2 与 B1 的差异不明确：B2 总 tokens 比 B1 点估计低约 10.6%，但中位配对比值 0.995、bootstrap CI [0.768, 1.308] 跨 1，置换 p=0.518；B2 外部调用 16 次全部成功，外部 tokens 合计 17,823（约 B2 主模型 token 总量的 0.416%），未能抵消方向层本身的主模型开销。
- B1 16/16、B2 15/16 完成 `direction_complete`，两者 bypass 均为 0；B2 全部 `cardSource=external`、`providerStatus=ok`、`degraded=false`。B2 的 1 次未完成正是 max-tokens 截断的失败 run。
- 结论边界：这是 8 个中小型单文件 JS 任务的配对实验，不是广义软件工程效果结论；B1 多解出的 1 个配对（库存 A rep2 失败）不能作为显著性证据。要回答“方向层在更复杂/更长任务上是否值得成本”，需要用更难、更长程、可能触发方向修正的任务集重复实验。

详细报告见 `results/formal-analysis.md` 与 `results/formal-analysis.json`（逐 run 明细、分任务表、配对统计与失败明细）。

## Pilot 结果（2026-12-29，保留作链路验证）

真实已跑 6 个 run（A/B1/B2 各 2 个任务，n=2/arm 仅作流水线验证与描述性观察）：

| 任务 | A 基线 | B1 仅方向层 | B2 方向层 + 外部 deepseek-chat |
|---|---|---|---|
| CSV 解析 | 17/17，98,675 tokens，27.0s | 17/17，130,565 tokens，35.0s（tokens ×1.323，耗时 ×1.294） | 17/17，171,009 tokens，37.9s（tokens ×1.733，耗时 ×1.403） |
| 库存游标 | 12/12，115,266 tokens，30.6s | 12/12，219,296 tokens，76.3s（tokens ×1.903，耗时 ×2.492） | 12/12，208,698 tokens，87.1s（tokens ×1.811，耗时 ×2.844） |

- A、B1、B2 全部通过隐藏测试（各 2/2）；这是难度偏易的 pilot，存在明显天花板效应，不能据此宣称方向层提升成功率。
- B1 两次都自动建立真实方向卡并完成 `direction_complete`（`completed=true`、`started → direction/initial → direction/completed`、无 bypass、外部调用 0）。
- B2 真实外部规划器两次均成功：自动外部调用 1 次/任务（分别 1,029 与 988 tokens，合计 2,017 tokens；成功 2/2、无降级），`cardSource=external`、`providerStatus=ok`、`degraded=false`、`completed=true`、无 bypass；主模型分别 171,009 与 208,698 tokens。
- 本次真实 B2 使用 User 级 `DIRECTION_API_KEY` 注入实验子进程，未在报告、patch、stderr 或命令输出中记录 key。早期 `missing DIRECTION_API_KEY` 运行只是 blocked，不计入模型结果，已在凭据可见后补跑完成。
- 本地 mock 链路验证保留为独立 `plumbing-mock` 报告：外部 1 次调用 / 700 mock tokens、卡来源 external、providerStatus=ok、隐藏测试 17/17；mock 结果不进入真实 pilot 汇总。
- 描述性观察：在这两个简单任务上，B1/B2 的主模型总 tokens 与耗时均高于 A；B2 与 B1 的成本差异方向不一致且 n=2，不能作结论。方向层介入次数的 “updates=0” 是初始卡不计入更新次数的现有口径；真实初始卡由审计 `direction/initial`（B1）或 `providerStatus=ok + cardSource=external`（B2）记录。

详细表格见 `results/pilot-summary.md` 与 `results/summary.json`；`results/raw/` 保留每次运行的事件、patch、工作区与隐藏判分明细。

## V0.6 策略 pilot（2026-12-30）

用于验证统一 `DirectionCompactionEngine`、方向感知自动遗忘、标准模式自动摘要与 canonical brief 尾部注入；**不进入 8 任务正式配对统计**。结果见 `results/v06-policy-summary.md`。

新增运行参数：

- `--default-preset=standard|direction`：B1/B2 patch 默认 preset（默认 `direction`）；用 `standard` 可在同一 sdk-preset harness 里验证标准模式。
- `--engine-threshold-ratio=<0..1>`、`--engine-headroom-tokens=<n>`：仅测试用，替换生成 patch 中统一引擎的 `thresholdRatio` / `headroomTokens`（生产默认 `0.7 / 32768`）。短程任务用小阈值触发自动摘要/提前触发，不应把试验参数当生产建议。

已保留的运行（`results/raw/`）：

| Run 前缀 | 模式 | 任务/配置 | 结果 |
|---|---|---|---|
| `v06-standard-clean2-priority-emitter-B1-01` | standard + 统一引擎 | `thresholdRatio=0.02, headroom=8192` | 28/28；3 次自动摘要全成功；无 tombstone |
| `v06-standard-compact-priority-emitter-B1-01` | standard + 统一引擎 | `thresholdRatio=0.02, headroom=2048` | 28/28；4 start / 2 summary / 2 error end；失败重试不掉锁 |
| `v06-direction-final-v06-phased-B1-01` | direction + 统一引擎 | `v06-phased` 两阶段任务，`contextForgetThresholdChars=2000, tail=4, cacheBlock=512` | 28/28；2 次方向感知 tombstone；真实用户指令受保护；无摘要调用 |
| `context-pilot-priority-emitter-B1-02` | direction + 统一引擎 | 原 `priority-emitter`，阈值 30000 | 28/28；`below_threshold` 未遗忘；owner=`DirectionCompactionEngine` |

V0.6 专用两阶段任务的提示、夹具与评分器放在 `experiments/v06/phased/`，避免改变正式 8 任务集合与 `validate-tasks.mjs` 的计数；需要复跑时把它们临时复制到 `experiments/ab/tasks|fixtures|hidden` 并使用 `--mode=v06-...` 即可。真实运行的 `patch.yml` 与 `events.jsonl` 都在对应 raw 目录，可直接复核 compaction 事件、tombstone 审计与 brief 注入。

## G1 离线回算与回归夹具（2027-01-01）

- `recompute-forget-gate.mjs`：对 88 个有效 H1 run 的 `results/raw/<runId>/` 做离线回算（G1 标定，见 `docs/PHASE2-SHARED-AMORTIZATION-GATE.md` §8）；核心逻辑在 `lib/forget-gate-replay.mjs`（`nodeCharsOf` / `resultPayload` / `replaySurface` / `analyzeRecords`），脚本只做聚合与报告。
- `snapshot-forget-gate-fixtures.mjs`：从 raw 归档导出 3 个 run 的回归夹具到 `fixtures/forget-gate-golden/`（`<runId>.events.jsonl.gz` 原始事件全文、`<runId>.audit.jsonl.gz` 仅 `context/forget` + `context/prune`、`golden.json` 期望值；约 3.6 MB，已提交）。raw 目录仍 gitignored，重生成需本机存在 raw 归档。
- `test/forget-gate-calibration.test.mjs`：C-A（`Σ nodeChars(shadowedSeqs) === detail.shadowedChars`）与 C-B（`ceil(reSendChars/4) === detail.cacheRewriteTokens`）的 golden 回归，加 timing 信号（`readCount` / `lastReferencedSeq`）结构与锚点断言，14 项，已加入 CI。
- 时机信号（G1 follow-up）：`analyzeRecords` 对每条 forget 输出每节点 `readCount`（`(nodeSeq, planSeq)` 内 `assistant/message` 步数）与 `lastReferencedSeq`（plan 前最后一次被后续 tool/call 或可见消息文本指向资源键的 seq；仅 tool/result 有键），聚合为 `readCount`（span 最热节点）、`lastReferencedSeq` 与 `timing.{planSeq, readCount, referencedNodes, lastReferencedGap, perNode}`；口径见 `docs/PHASE2-SHARED-AMORTIZATION-GATE.md` §8.2。只回看 plan 之前，不改运行时。
- 2027-01-01：timing 信号口径/实现抽到共享模块 `lib/forget-timing.js`（`computeForgetTiming` 等），`lib/forget-gate-replay.mjs` 与运行时 `index.js#performForget`（`context/forget` detail 的 `readCount` / `lastReferencedSeq` / `timing`）共用同一份代码；`test/forget-timing.test.mjs` 在 3 个 golden run 上校验运行时入口与离线 replay 的 timing 逐字节一致。
