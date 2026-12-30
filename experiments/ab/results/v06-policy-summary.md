# V0.6 P0/P1 真实 DSH 验证汇总（2026-12-30）

对象：`@local/dsh-direction-layer` 的 V0.6 统一 `CompactionEngine`、方向感知自动遗忘、canonical brief 尾部注入与缓存感知遗忘。全部为真实 `deepseek-account/deepseek-flash` 运行，隐藏测试由各自 raw run 的 `summary.json` 记录。

## 1. 为什么这个对话没有更早自动压缩

当前会话 `session-c4f93e08-207c-4234-9d7d-51987bb2c85b` 是 **standard** preset（投影 `agentPreset=standard`），不是方向模式。

- 第 16 轮首步 provider 返回 `CONTEXT_WINDOW_EXCEEDED`：请求 `1,048,703 tokens = 792,303 messages + 256,400 completion`，窗口 `1,048,576`。
- 随后 DSH 内置 `compaction-basic` 的 overflow recovery 介入，写入 `compaction/start`（seq 3306）→ `compaction/summary`（seq 3308）→ `compaction/end`（seq 3310），生成检查点并重试；压缩后投影 `surfaceTokens≈60k / 1,048,576`。所以它**不是不能自动压缩，而是先溢出、后自动压缩**。
- 根因：原内置 `compaction-basic` 主动触发阈值 `min(W×0.9, W−32768)=943,718`，不扣除 completion 预留；该路由实际预留 `256,400`，输入安全上限约为 `792,176`（还要留 headroom）。因此估计压力到达 943k 之前，真实请求已经 `input+completion` 超窗。
- V0.6 的 `computeTargetLimit` 把主动阈值修正为 `safe = min(base, W − reserved − headroom)`：本路由 `safe=759,408`，`base=943,718`；标准模式在 `total ≥ safe` 且低于 `base` 时走预留感知提前摘要，不再等 provider 拒绝。

## 2. 标准模式：统一后端，自动摘要，不做 tombstone

运行：`v06-standard-clean2`，B1 patch + `--default-preset=standard`、`--engine-threshold-ratio=0.02`、`--engine-headroom-tokens=8192`；目标是短程触发自动摘要（生产默认仍是 `0.9 / 32768`）。

| 指标 | 结果 |
|---|---|
| 状态 / 隐藏测试 | `completed`，**28/28** |
| 步数 / 工具调用 | 13 / 18 |
| 主模型 tokens / 耗时 | 234,933 / 50.9s |
| `compaction/start` / `summary` / `end` | **3 / 3 / 3**（无 error，全部为真实 LLM 摘要） |
| 摘要 provider / model | `deepseek-account` / `deepseek-flash` |
| `context/forget` / tombstone | 0 / 0 |

原始目录：`raw/v06-standard-clean2-priority-emitter-B1-01/`。

补充失败/重试路径：`v06-standard-compact` 用极低 `headroomTokens=2048` 运行（13 步 / 17 次工具 / 251,993 tokens / 65.9s），得到 4 次 start、2 次成功 summary、2 次 `compaction/end(error="summarization truncated at the token cap (incomplete checkpoint)")`，随后仍恢复状态并完成 28/28；证明失败事务会配对 `compaction/end`、不遗留锁。原始目录：`raw/v06-standard-compact-priority-emitter-B1-01/`。该失败是测试用低摘要上限导致，不是生产默认配置。

标准模式行为确认：**只自动摘要，不写 tombstone、不自动遗忘**；`/compact` 仍可作为显式命令使用，但不是必需路径。

## 3. 方向模式：方向感知自动遗忘真实触发

运行：`v06-direction-final`，B1（direction preset，`contextOwner=direction`）、`contextForgetThresholdChars=2000`（测试用小阈值；默认 200000）、`tail=4`、510 token 对齐目标。使用单独的 `v06-phased` 两阶段任务：第一阶段只调研并运行基线，阶段边界调用 `direction_propose(material_change)`；第二阶段实现。任务提示与夹具保存在 `experiments/v06/phased/`，不改变正式 8 任务集合。

| 指标 | 结果 |
|---|---|
| 状态 / 隐藏测试 | `completed`，**28/28** |
| 步数 / 工具调用 | 15 / 18 |
| 主模型 tokens / 耗时 | 576,332 / 127.4s |
| 方向更新 | 1 次（方向卡 v1 → v2）；1 次被冷却拒绝，符合策略 |
| `context/forget` | **2 次** |
| `compaction/start` / `summary` / `end` | **2 / 2 / 2** |
| 摘要事件 | 2 次均为 `provider=direction-layer, model=tombstone`；**无 LLM 摘要调用** |
| 释放 | 2 个 tombstone；shadowed nodes 4；shadowed chars 8,979；shadowed tokens 2,246 |
| owner 探测 | `detected=existing, backend=DirectionCompactionEngine, owner=direction, warning=''` |

两次自动遗忘的规则与保护项（来自 audit `state.memory.tombstones[]`）：

- 第 1 次：方向卡 v1，阶段边界 `seq=21`（`boundary_source=direction_update`），shadowed `[11]`（1 次 skill-catalog 提醒，5,569 chars / 1,393 tokens）。
  - 真实用户任务消息是 `seq=8`，`protectedReasons["8"]=["user_instruction"]`，**没有被遗忘**。
  - 规则包含：`completed_phases_only`、`current_phase_protected`、`tail_protected`、`evidence_protected`、`user_instructions_protected`、`tail_first_batch`、`cache_block_batch_aligned`、`cache_block_start_unaligned`、`threshold_met`、`single_tombstone_batch`。
  - `cache: {blockTokens:512, batchAligned:true, startAligned:false, batchTargetTokens:512, requiredChars:2048, startTokenOffset:2961, invalidationFromSeq:11}`。
- 第 2 次：方向卡 v2，阶段边界 `seq=78`，shadowed `[59,61,64]`（1 assistant、1 tool output、1 direction-layer brief；3,410 chars / 853 tokens）。
  - `protectedReasons["8"]=["user_instruction"]` 仍保护真实用户指令；`[70,73,75]` 为 `retain_tail`，`[78]` 为当前阶段。
  - 规则与第 1 次相同；`cache.startTokenOffset=12954`。

结论：

- 自动遗忘只在**已完成阶段**发生；当前方向卡版本之后、最新真实用户轮次之后、最近 tail、被 active fact/decision/constraint/artifact 引用的 Host 证据、真实用户指令均受保护。
- 预注册的阻塞条件（pending Promote、disputed、open conflict、stale artifact、rehydration escalation、card 未初始化、paused/completed）在单元测试覆盖；真实运行中模型未产生这些阻塞，故策略全部放行。
- 这次没有发生摘要回退；如方向策略无法释放足够空间，`DirectionCompactionEngine` 的 overflow 路径才会回退到摘要并记录 brief 刷新（代码路径与 smoke 测试覆盖，真实运行未触发）。
- 服务器/缓存：`batchAligned` 证明释放目标按 512-token 近似 block 向上取整；`startAligned=false` 如实记录消息边界没有恰好落在 block 边界。**未运行 prefix cache proxy 对照**，因此本报告不宣称实际 cache 命中率提升；它只验证了 tail-first、保护稳定前缀、整块批量和审计可回放。

原始目录：`raw/v06-direction-final-v06-phased-B1-01/`。汇总文件：`v06-direction-final-summary.md/.json`。

## 4. 其他真实运行

- `context-pilot` 第二轮（`raw/context-pilot-priority-emitter-B1-02`）：direction preset，新引擎加载为 `DirectionCompactionEngine`；方向卡只更新一次且 `reclaimChars=13306 < 30000`，自动遗忘被正确判为 `below_threshold`（0 tombstone），任务 28/28、507,346 tokens、117.5s。说明阈值门控与 `owner=direction` 探测正常。
- V0.5 的 `context-pilot-...-01` 保留为旧 direct-executor 历史记录（5 次 tombstone），不代表 V0.6 方向感知策略。

## 5. 自动化测试

- `node test/run.mjs` → **374 checks passed**（V0.6 新增 34 项：预留感知压力带、模型切换、canonical brief 前缀稳定/尾部注入、方向感知规划、用户指令/证据/当前阶段/tail 保护、阻塞条件、tail-first、缓存整块/起点对齐、压缩锁/崩溃恢复/失败配对、card.atSeq 阶段边界）。
- `ELECTRON_RUN_AS_NODE=1 <DSH_NODE_EXECUTABLE> test/engine-smoke.mjs` → **7 checks passed**：在真实 DSH 运行时导入 `DirectionCompactionEngine`，验证标准/方向 preset 判定、`_targetLimit`（1M/256400 → base=943718, safe=759408）、方向 pressure/compactRegion/compactNow 路由与模型切换判定。
- `node experiments/ab/validate-tasks.mjs` → **ALL TASKS VALID (8 tasks)**；V0.6 专用 phased 任务单独放在 `experiments/v06/phased/`。
- 所有真实运行的 provider key 均未写入结果或脚本；沿用 User 级环境变量注入。

## 6. 仍未完成（诚实边界）

- **未做 prefix cache proxy 对照**：没有实测 cache read/write 或命中率；“缓存感知”目前是确定性策略 + 审计字段 + 单测，不是成本收益结论。
- **未单独真实触发 model switch 与 overflow 回退**：标准自动摘要、方向自动遗忘、summary 失败重试、压缩锁已真实触发；model-switch 与 overflow retry 由引擎 smoke/纯函数与代码路径覆盖，需要在长程或小窗口模型上另做真实实验。
- **长程因子实验**未做（方向状态 × 上下文策略，20 例定性 → 50+ 统计）；当前真实样本为短程 harness 验证，不能据此宣称成功率/成本收益。
- 标准模式使用方向层统一引擎的 summary 路径，但摘要本身仍复用 DSH `BasicCompactionEngine.summarize`/`compactSurfaceRegion` 的 LLM 摘要事务；没有另写摘要算法。
