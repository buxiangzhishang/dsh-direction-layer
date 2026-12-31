# H1/P1 长程实验工作区

状态：**2026-12-31 进行中**。已有 T-001（功能正确性）与 T-002（多段真实压力）两个可运行任务；T-002 完成单臂 B1 真实 DSH sanity；**H1 三臂实验尚未开跑，P1 尚未开跑，H1/P1 尚无结论**。  
规范见 [docs/H1-P1-long-horizon-task-spec.md](../../docs/H1-P1-long-horizon-task-spec.md)；P1 剂量/统计见 [docs/P1-forgetting-threshold-experiment.md](../../docs/P1-forgetting-threshold-experiment.md)；执行计划见 [docs/EXECUTION-PLAN-20261231.md](../../docs/EXECUTION-PLAN-20261231.md)。

## 已有内容

| 路径 | 作用 |
|---|---|
| `scoping.mjs` | `scoping_assertions` 判定器：`checkScoping` / `evaluateScoping`；缺观测 fail-closed，支持 `>=N`/`==N`/布尔断言 |
| `selftest.mjs` | 判定器自测（8 checks）：三臂通过、full 无 forget、noforget 有 forget/无主动摘要、无阶段边界、缺观测、布尔不匹配、非法语法 |
| `validate-tasks.mjs` | 任务定义契约校验：验收标准、`protected_constraints`、`pressure_plan`、判分器隔离、三臂、scoping 断言、checker 唯一性；非模板要求 grader 文件存在 |
| `tasks/T-000-template/` | schema 模板（`template: true`，不可运行） |
| `tasks/T-001-log-aggregator/` | 功能正确性用例：多文件日志聚合 + frozen tests + PC1/PC2；不作多事务/遗忘量级度量 |
| `tasks/T-002-multispan-ledger/` | 多段任务：3 条真实用户轮次 × 约 310k chars dump；3 阶段 + frozen tests + PC1/PC2；真实 B1 sanity 通过，见 `NOTES.md` |

## 运行

```powershell
node experiments/h1/selftest.mjs
node experiments/h1/validate-tasks.mjs

# T-002 真实会话（需 DSH 环境；当前桌面安装的 DSH_INSTALL_DIR 可在 app.asar 内）
node experiments/ab/run.mjs --mode=h1 --tasks=T-002-multispan-ledger --arms=B1 --reps=1 --provider=deepseek-account --model=deepseek-flash --timeout-ms=1800000
node experiments/ab/check-multispan.mjs experiments/ab/results/raw/h1-T-002-multispan-ledger-B1-02 --expected 3
```

## T-002 真实 B1 sanity（attempt 2，2026-12-31）

- `real_user_turns=3`、`modelUpdates=2`、`context/forget`×2、grade **4/4**、耗时 150.2s、observer total tokens 4,902,046。
- `forget-28`: 41 nodes / 400,585 chars / 100,147 tokens（aligned，边界 seq=146）；`forget-49`: 28 nodes / 207,012 chars / 51,753 tokens（unaligned，边界 seq=253）；合计释放 151,900 tokens。
- `check-multispan`: segments=3、ceiling/segment≈109,019 tokens、total ceiling 311,043 tokens。
- attempt 1 因第 1 轮提前 `direction_complete` 使后续轮跳过遗忘（`forget=0`），已修 prompt 并保留为反例。
- 详细数据与判分修复见 [T-002 NOTES](tasks/T-002-multispan-ledger/NOTES.md)。

## 当前 H1 前置条件

- [x] `direction-noforget` 与 `standard` 同线 0.7 pressure 主动摘要（`contextForgetEnabled=false`，不写 tombstone），overflow 摘要兜底；engine smoke 11 项。
- [x] `below_threshold` 限流采样审计 + `field-diagnostics` 输出；真实 T-002 会话已验证 `below_threshold` 和 `no_completed_phase` 两种采样。
- [x] `scoping_assertions` 可执行判定器、任务定义契约校验、T-001/T-002 任务与判分器闭环。
- [x] T-002 单臂 B1 真实会话 sanity（3 用户段 / 2 次方向更新 / 2 次跨段遗忘 / 4/4）。
- [ ] 至少 10 个可运行 H1 长程任务：当前 2 个（T-001 功能用例、T-002 多段用例）；不同 domain/mode 与压力谱待扩充。
- [ ] H1 三臂 runner：`standard`、`direction-noforget`、`direction-full` 配对运行；当前 `run.mjs` 的 A/B 臂是 A/B1/B2，尚未接 H1 三臂与 scoping 判定，也未跑 H1。
- [ ] token 口径拍板（继续 chars 主因子并冻结语言，或改 token 主因子重新预注册）；tail token floor / 传递保护尚未实现。
- [ ] P0-2 Prune 本体与三臂正交验收；`lib/amortization.js` 共用门已就绪，但 Prune 执行器尚未接入。

**在 H1 三臂 runner、scoping 判定与任务集扩充完成前，不运行/不报告 H1 结论。**
