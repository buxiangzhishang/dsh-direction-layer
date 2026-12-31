# T-011-cache-consistency 注记

- 模板生成自 T-002-multispan-ledger exemplar（2026-12-31），结构同源、域词与数值独立：mode=architecture_review、5 轮、每段 3600 行（≈73333 tokens）、字段 maxStaleMs、directives=2971/6359/9043/12011/14827。
- 判分闭环：初始态 1/4（仅 PC1 pass）；模拟解题态 4/4。见 `experiments/h1/tools/selftest-multispan.mjs`。
- fixtures：`experiments/ab/fixtures/T-011-cache-consistency/`；turns：`experiments/ab/tasks/T-011-cache-consistency.turns.json`。
