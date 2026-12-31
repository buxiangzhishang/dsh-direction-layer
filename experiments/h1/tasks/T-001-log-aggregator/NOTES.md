# T-001 状态注记（2026-12-31，§12.5）

- T-001 定位：**功能正确性用例**（方向层生命周期、判分器闭环、frozen hash 冻结均有效）。
- **不用于**多事务/遗忘量级度量：segment-check 实测（plan §12.1）单真实用户 + 中段检查点时 eligible = 0；最有利位置也只有单段 ~31% 压力线。检查点不产生分段——段数只由 `source.kind==='user'` 的真实用户轮次决定。
- prompt 中"2 次方向检查点"保留：用于方向层生命周期演练与完成门禁验证，非分段手段。
- 多事务度量需要新增 T-00x（`requiredRealUserTurns ≥ 3`），前置 = harness 多轮注入改造（见 EXECUTION-PLAN §12.2 P-A：experiments/ab/run.mjs 目前仅单条初始 prompt，line 479）。
