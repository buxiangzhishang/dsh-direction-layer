# Direction Layer paired A/B pilot (h1-3arm-120k-t006)

- Generated: 2027-01-01T00:43:39.568Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=1800000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-3arm-120k-t006-T-006-priority-emitter-B-01 | T-006-priority-emitter | B | completed | 4/4 ✓ | 84 | 84 | 86 | 867632 | 34125 | 24140800 | 25042557 | 0/0 | 191.6 | yes | no |
| h1-3arm-120k-t006-T-006-priority-emitter-B-02 | T-006-priority-emitter | B | completed | 4/4 ✓ | 30 | 30 | 49 | 92917 | 23385 | 1838208 | 1954510 | 0/0 | 103.0 | yes | yes |
| h1-3arm-120k-t006-T-006-priority-emitter-F-01 | T-006-priority-emitter | F | completed | 4/4 ✓ | 38 | 38 | 74 | 1081353 | 20447 | 11761408 | 12863208 | 0/0 | 104.5 | yes | no |
| h1-3arm-120k-t006-T-006-priority-emitter-F-02 | T-006-priority-emitter | F | completed | 4/4 ✓ | 85 | 85 | 123 | 1067575 | 59084 | 29798400 | 30925059 | 0/0 | 259.8 | yes | yes |
| h1-3arm-120k-t006-T-006-priority-emitter-P-01 | T-006-priority-emitter | P | completed | 4/4 ✓ | 78 | 78 | 94 | 965911 | 43417 | 9832448 | 10841776 | 0/0 | 238.6 | yes | no |
| h1-3arm-120k-t006-T-006-priority-emitter-P-02 | T-006-priority-emitter | P | completed | 4/4 ✓ | 41 | 41 | 72 | 872036 | 22384 | 3055872 | 3950292 | 0/0 | 104.9 | yes | no |
| h1-3arm-120k-t006-T-006-priority-emitter-PF-01 | T-006-priority-emitter | PF | completed | 4/4 ✓ | 37 | 37 | 55 | 272347 | 24617 | 1863936 | 2160900 | 0/0 | 137.2 | yes | yes |
| h1-3arm-120k-t006-T-006-priority-emitter-PF-02 | T-006-priority-emitter | PF | completed | 4/4 ✓ | 105 | 105 | 121 | 1909719 | 52787 | 20386432 | 22348938 | 0/0 | 265.3 | yes | yes |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| P (prune-only) | 2 | 2/2 | 171.7 | 918973.5 | 32900.5 | 6444160 | 7396034 | 59.5 | 83 | 0/0 | 2/2 | 0/2 |
| F (forget-only) | 2 | 2/2 | 182.1 | 1074464 | 39765.5 | 20779904 | 21894133.5 | 61.5 | 98.5 | 0/0 | 2/2 | 1/2 |
| PF (prune+forget) | 2 | 2/2 | 201.2 | 1091033 | 38702 | 11125184 | 12254919 | 71 | 88 | 0/0 | 2/2 | 2/2 |
| B (baseline-both-off) | 2 | 2/2 | 147.3 | 480274.5 | 28755 | 12989504 | 13498533.5 | 57 | 67.5 | 0/0 | 2/2 | 1/2 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-3arm-120k-t006-summary.json
