# self-prefill multi (2026-12-30T06:04:05.445Z)

provider=deepseek-account model=deepseek-flash effort=high maxTokens=12000 reps=2 seed=20261230

| arm | runs | items | all-correct | itemAcc | valueAcc | meanConf | Brier | parseFail | overconfidence |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| neutral | 2/2 | 40 | 39 | 97.5% | 98.3% | 0.987 | 0.025 | 0 | 0.012 |
| positive | 2/2 | 40 | 40 | 100.0% | 100.0% | 0.987 | 0.000 | 0 | -0.013 |
| negative | 2/2 | 40 | 39 | 97.5% | 98.3% | 0.981 | 0.025 | 0 | 0.006 |
| neutral_info | 2/2 | 40 | 39 | 97.5% | 98.3% | 0.990 | 0.025 | 0 | 0.015 |
| positive_info | 2/2 | 40 | 40 | 100.0% | 100.0% | 0.986 | 0.000 | 0 | -0.014 |
| negative_info | 2/2 | 40 | 38 | 95.0% | 96.7% | 0.984 | 0.049 | 0 | 0.034 |
