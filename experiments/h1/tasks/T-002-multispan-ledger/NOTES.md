# T-002 状态注记（2026-12-31，§12.2 P-A 落地）

## 已就绪

- **harness 多轮注入**：`experiments/ab/run.mjs` 新增 `driveTurns`（session/query → session/wait 逐轮），任务侧只需 `experiments/ab/tasks/<id>.turns.json`（`{requiredRealUserTurns, turns:[{user}]}`）；无该文件时行为与历史 48 runs 完全一致（自检 T2 序列字节级对齐）。`--selftest-turns` 8/8 PASS，不依赖 DSH 环境。
- **T-002-multispan-ledger 全量就绪**：规范源在本目录（workspace/ + graders/），已同步至 `experiments/ab/fixtures/`；`ab/hidden/<task>/grade.mjs` 委托本 bundle 判分器（`--repo` 覆盖）。判分闭环双向验证：初始态 1/4（AC1/AC2/PC2 fail=任务未完成、PC1 pass）；模拟解题态 4/4 全过 exit=0。
- 压力设计：3 段 × ~310k chars（~78k tokens）dump 输出，directive 值（4237/8107/12721）不可由 prompt 推导，必须真实通读；段边界由真实用户轮次制造。

## 真实会话验收（本沙箱缺 DSH_INSTALL_DIR，需在有环境的 shell 执行）

```bash
export DSH_INSTALL_DIR=<DSH 安装根，需含 lib/bin.js>
export DSH_NODE_EXECUTABLE="D:\\deepseek\\DeepSeek Harness.exe"
node experiments/ab/run.mjs --mode=h1 --tasks=T-002-multispan-ledger --arms=B1 --reps=1 --timeout-ms=1800000
# 可选标定（非正式对比）：追加 --context-forget-threshold-chars=120000
node experiments/ab/check-multispan.mjs experiments/ab/results/raw/<runId> --expected 3
```

验收口径：`real_user_turns=3`、`segments_in_history=3`、`total_ceiling ≈ 3 × ~78k − 保护`、turns-log.json 有 3 条带 turnIndex 记录；若 forget 触发，`forget_segments_per_event` 输出段级明细。
