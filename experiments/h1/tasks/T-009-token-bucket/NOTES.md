# T-009-token-bucket 注记

- 模板生成自 T-002-multispan-ledger exemplar（2026-12-31），结构同源、域词与数值独立：mode=code_change、5 轮、每段 4200 行（≈85556 tokens）、字段 refillPerSec、directives=4519/7873/10889/13451/16273。
- 判分闭环：初始态 1/4（仅 PC1 pass）；模拟解题态 4/4。见 `experiments/h1/tools/selftest-multispan.mjs`。
- fixtures：`experiments/ab/fixtures/T-009-token-bucket/`；turns：`experiments/ab/tasks/T-009-token-bucket.turns.json`。
