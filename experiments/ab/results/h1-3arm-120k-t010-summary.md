# Direction Layer paired A/B pilot (h1-3arm-120k-t010)

- Generated: 2026-12-31T14:17:04.970Z
- Route: deepseek-official/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=600000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-3arm-120k-t010-T-010-topo-sort-P-01 | T-010-topo-sort | P | completed | 4/4 ✓ | 54 | 54 | 98 | 53034 | 41088 | 3107072 | 3201194 | 0/0 | 280.7 | yes | no |
| h1-3arm-120k-t010-T-010-topo-sort-PF-01 | T-010-topo-sort | PF | completed | 4/4 ✓ | 21 | 21 | 27 | 37469 | 16356 | 757632 | 811457 | 0/0 | 201.6 | yes | no |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| P (prune-only) | 1 | 1/1 | 280.7 | 53034 | 41088 | 3107072 | 3201194 | 54 | 98 | 0/0 | 1/1 | 0/1 |
| PF (prune+forget) | 1 | 1/1 | 201.6 | 37469 | 16356 | 757632 | 811457 | 21 | 27 | 0/0 | 1/1 | 0/1 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-3arm-120k-t010-summary.json
