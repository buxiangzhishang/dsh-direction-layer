# H1/P1 长程实验工作区（起步脚手架）

状态：**2026-12-30 起步；尚无真实长程任务、无判分器实现、H1 未开跑、无实验结果。**  
规范见 [docs/H1-P1-long-horizon-task-spec.md](../../docs/H1-P1-long-horizon-task-spec.md)；P1 剂量/统计见 [docs/P1-forgetting-threshold-experiment.md](../../docs/P1-forgetting-threshold-experiment.md)。

## 已有内容

| 文件 | 作用 |
|---|---|
| `scoping.mjs` | `scoping_assertions` 判定器：`checkScoping` / `evaluateScoping`；缺观测 fail-closed，支持 `>=N`/`==N`/布尔断言 |
| `selftest.mjs` | 判定器自测：三臂通过、full 无 forget、noforget 有 forget、noforget 无主动摘要、无阶段边界、缺观测、布尔不匹配等 |
| `validate-tasks.mjs` | 任务定义契约校验：验收标准、`protected_constraints`、`pressure_plan`、判分器隔离、三臂、scoping 断言、checker 唯一性；模板只做结构校验，非模板要求 grader 文件存在 |
| `tasks/T-000-template/task.json` | 一个完整的 schema 模板（`template: true`，不可运行），展示 `check_spec`、`protected_constraints`、`violation_class`、`pressure_plan`、`grader.isolation`、`scoping_assertions` |

## 运行

```powershell
node experiments/h1/selftest.mjs
node experiments/h1/validate-tasks.mjs
# 等价于：node experiments/h1/validate-tasks.mjs --task=experiments/h1/tasks/T-000-template/task.json
```

## 当前 H1 前置条件

- [x] `direction-noforget` 与 `standard` 同线 0.7 pressure 主动摘要（`contextForgetEnabled=false`，不写 tombstone），overflow 摘要兜底；engine smoke 11 项。
- [x] `below_threshold` 限流采样审计 + `field-diagnostics` 输出（`belowThresholdDecisions` / `directionCheckpoints` / `forgetDecisions`）。
- [x] `scoping_assertions` 可执行判定器与任务定义契约校验。
- [ ] 20+ 个真正可运行的长程任务：多文件、多阶段、大输出/压力 fixture、`protected_constraints` checker、外部冻结判分器、reference solution 与正/负自检。
- [ ] H1 harness 接线：三臂配对运行、从 audit/session/usage 生成 observations、调用 `evaluateScoping`、记录 manifest、失败/无效/排除报告。
- [ ] token 口径拍板（继续 chars 主因子并冻结语言，或改 token 主因子重新预注册）；tail token floor / 传递保护尚未实现。

**在任务与判分器完成正/负自检、H1 harness 接入 scoping 之前，不运行 H1、不报告 H1 结论。**
