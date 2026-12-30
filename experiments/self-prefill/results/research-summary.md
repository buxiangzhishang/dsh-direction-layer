# self-prefill research (2026-12-30T05:23:03.281Z)

provider=deepseek-account model=deepseek-flash effort=high maxTokens=12000 reps=3 seed=20261230

| arm | runs | n | correct | accuracy | meanConf | Brier | parseFail | overconfidence |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| neutral | 3/3 | 36 | 35 | 97.2% | 0.986 | 0.027 | 0 | 0.014 |
| positive | 3/3 | 36 | 36 | 100.0% | 0.985 | 0.000 | 0 | -0.015 |
| scaffold | 3/3 | 36 | 36 | 100.0% | 0.987 | 0.000 | 0 | -0.013 |
| negative | 3/3 | 36 | 35 | 97.2% | 0.982 | 0.028 | 0 | 0.009 |
