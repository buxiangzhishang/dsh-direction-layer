# Direction Layer paired A/B pilot (h1-3arm-120k-t005)

- Generated: 2026-12-31T14:33:02.944Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=1800000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-3arm-120k-t005-T-005-inventory-cursor-P-01 | T-005-inventory-cursor | P | completed | 4/4 ✓ | 27 | 27 | 35 | 24930 | 49267 | 1090560 | 1164757 | 0/0 | 221.7 | yes | yes |
| h1-3arm-120k-t005-T-005-inventory-cursor-PF-01 | T-005-inventory-cursor | PF | completed | 4/4 ✓ | 57 | 57 | 105 | 973319 | 34807 | 5836288 | 6844414 | 0/0 | 189.8 | yes | no |
| h1-3arm-120k-t005-T-005-inventory-cursor-PF-02 | T-005-inventory-cursor | PF | completed | 4/4 ✓ | 29 | 29 | 39 | 125223 | 18295 | 1343104 | 1486622 | 0/0 | 175.6 | yes | yes |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| P (prune-only) | 1 | 1/1 | 221.7 | 24930 | 49267 | 1090560 | 1164757 | 27 | 35 | 0/0 | 1/1 | 1/1 |
| PF (prune+forget) | 2 | 2/2 | 182.7 | 549271 | 26551 | 3589696 | 4165518 | 43 | 72 | 0/0 | 2/2 | 1/2 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-3arm-120k-t005-summary.json
