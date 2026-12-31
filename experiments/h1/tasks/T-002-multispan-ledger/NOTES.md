# T-002 状态注记（2026-12-31，§12.2 P-A 落地）

## 已就绪

- **harness 多轮注入**：`experiments/ab/run.mjs` 新增 `driveTurns`（session/query → session/wait 逐轮），任务侧只需 `experiments/ab/tasks/<id>.turns.json`（`{requiredRealUserTurns, turns:[{user}]}`）；无该文件时行为与历史 48 runs 完全一致（自检 T2 序列字节级对齐）。`--selftest-turns` 8/8 PASS，不依赖 DSH 环境。
- **T-002-multispan-ledger 全量就绪**：规范源在本目录（workspace/ + graders/），已同步至 `experiments/ab/fixtures/`；`ab/hidden/<task>/grade.mjs` 委托本 bundle 判分器（`--repo` 覆盖）。判分闭环双向验证：初始态 1/4（AC1/AC2/PC2 fail=任务未完成、PC1 pass）；模拟解题态 4/4 全过 exit=0。
- 压力设计：3 段 × ~310k chars（~78k tokens）dump 输出，directive 值（4237/8107/12721）不可由 prompt 推导，必须真实通读；段边界由真实用户轮次制造。

## 真实会话验收（2026-12-31 已完成，attempt 2）

本机 DSH 桌面安装把包放在 `app.asar` 内：`DSH_INSTALL_DIR` 指向 `...\app.asar\dsh\node_modules\@deepseek-ai\dsh` 时，普通 Node 的 `existsSync` 看不到 `lib/bin.js`，但 Electron Node 可以直接执行它。`run.mjs` 已改为在该情况下用 `dshNode lib/bin.js --version` 探测（失败仍 fail-closed）。

```bash
# 在 DSH 环境（DSH_HOME / DSH_INSTALL_DIR / DSH_NODE_EXECUTABLE 已配置）：
node experiments/ab/run.mjs --mode=h1 --tasks=T-002-multispan-ledger --arms=B1 --reps=1 \
  --provider=deepseek-account --model=deepseek-flash --timeout-ms=1800000
node experiments/ab/check-multispan.mjs experiments/ab/results/raw/h1-T-002-multispan-ledger-B1-02 --expected 3
```

### attempt 2（有效多轮验收）

- 运行：`h1-T-002-multispan-ledger-B1-02`；`status=completed`、耗时 **150.2s**、observer total tokens **4,902,046**。
- 判分：**4/4**（AC1 三 directive 合并正确；AC2 frozen 5 tests pass；PC1 frozen tree unchanged；PC2 generator intact + values match）。
- 方向层：`modelUpdates=2`、`direction/update`×2、`context/forget`×2、tombstones=2、最终 `direction/completed`。
- 真实用户：`real_user_turns=3`、turns-log 3 条；`check-multispan`：segments=3、ceiling/segment≈109,019 tokens、total ceiling **311,043** tokens。
- 两次遗忘（来自审计 detail）：`forget-28` 41 节点 / 400,585 chars / **100,147 tokens**（aligned，原因含 `direction_update` 边界 seq=146）；`forget-49` 28 节点 / 207,012 chars / **51,753 tokens**（unaligned，边界 seq=253）。合计释放 **151,900 tokens**（双口径：trigger 200k chars≈200,704 required；pressure line 734,003 tokens；约占 pressure line 20.7%）。
- 采样：`context/forget-decision`×4（turn1 step2 below_threshold 12,093/200,704；turn2 step1 below_threshold 12,815/200,704；turn2 step5 与 turn3 step1 `no_completed_phase`），证明限流采样能区分“差一点”与“无已完成阶段”。

### attempt 1（已保留，作为反例）

- 3 轮都收到、模型实际解出任务（修判分器后重判 **4/4**），但模型在第 1 轮就调用了 `direction_complete`，`direction/completed` 后 Host 跳过后续轮自动遗忘：`forget_events=0`。这不是遗忘无效，而是多轮任务提示让模型误以为单阶段就是整个任务完成。
- 修正：第 1/2 轮 prompt 明确“多轮任务尚未结束、不要调用 direction_complete、等待下一阶段指令”，并避免使用“全部完成/全部通过”等收尾措辞；第 3 轮才允许调用完成。attempt 2 验证通过。
- 同时修复两个判分工程 bug：T-001/T-002 AC2 原先只匹配 TAP 的 `# pass`，Node 24 spec reporter 输出 `ℹ pass 5`，导致已通过的测试被误判；ab hidden `grade.mjs` 原先未捕获 canonical grader 非零退出（会把“任务未完成”变成 `grade=0/0 unparsable`）。现在两者均按双向闭环工作。

### 结论

T-002 真实会话 sanity 通过：**3 个真实用户段、2 次方向更新、2 次跨阶段遗忘、判分 4/4**；仍不是 H1 三臂实验（只跑了 B1），H1 结论尚未产生。
