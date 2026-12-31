# Direction Layer paired A/B pilot (h1-3arm-120k-t011)

- Generated: 2026-12-31T13:44:14.913Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=1800000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-3arm-120k-t011-T-011-cache-consistency-B-01 | T-011-cache-consistency | B | completed | 4/4 ✓ | 28 | 28 | 37 | 18502 | 18608 | 726528 | 763638 | 0/0 | 91.8 | yes | no |
| h1-3arm-120k-t011-T-011-cache-consistency-B-02 | T-011-cache-consistency | B | completed | 4/4 ✓ | 78 | 78 | 91 | 959712 | 32869 | 22834944 | 23827525 | 0/0 | 201.8 | yes | no |
| h1-3arm-120k-t011-T-011-cache-consistency-F-01 | T-011-cache-consistency | F | completed | 4/4 ✓ | 40 | 40 | 54 | 104679 | 31401 | 1485824 | 1621904 | 0/0 | 151.2 | yes | no |
| h1-3arm-120k-t011-T-011-cache-consistency-F-02 | T-011-cache-consistency | F | completed | 4/4 ✓ | 63 | 63 | 81 | 46818 | 47736 | 3181056 | 3275610 | 0/0 | 228.4 | yes | yes |
| h1-3arm-120k-t011-T-011-cache-consistency-P-01 | T-011-cache-consistency | P | completed | 4/4 ✓ | 60 | 60 | 105 | 44581 | 50903 | 3257600 | 3353084 | 0/0 | 308.1 | yes | no |
| h1-3arm-120k-t011-T-011-cache-consistency-P-02 | T-011-cache-consistency | P | completed | 4/4 ✓ | 38 | 38 | 85 | 565630 | 31268 | 3489152 | 4086050 | 0/0 | 136.2 | yes | no |
| h1-3arm-120k-t011-T-011-cache-consistency-PF-01 | T-011-cache-consistency | PF | completed | 4/4 ✓ | 86 | 86 | 102 | 1306079 | 56105 | 9547904 | 10910088 | 0/0 | 269.9 | yes | yes |
| h1-3arm-120k-t011-T-011-cache-consistency-PF-02 | T-011-cache-consistency | PF | completed | 4/4 ✓ | 27 | 27 | 29 | 17942 | 16091 | 661760 | 695793 | 0/0 | 170.0 | yes | no |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| P (prune-only) | 2 | 2/2 | 222.2 | 305105.5 | 41085.5 | 3373376 | 3719567 | 49 | 95 | 0/0 | 2/2 | 0/2 |
| F (forget-only) | 2 | 2/2 | 189.8 | 75748.5 | 39568.5 | 2333440 | 2448757 | 51.5 | 67.5 | 0/0 | 2/2 | 1/2 |
| PF (prune+forget) | 2 | 2/2 | 220.0 | 662010.5 | 36098 | 5104832 | 5802940.5 | 56.5 | 65.5 | 0/0 | 2/2 | 1/2 |
| B (baseline-both-off) | 2 | 2/2 | 146.8 | 489107 | 25738.5 | 11780736 | 12295581.5 | 53 | 64 | 0/0 | 2/2 | 0/2 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-3arm-120k-t011-summary.json
