# Direction Layer paired A/B pilot (h1-3arm-pilot)

- Generated: 2026-12-31T13:05:42.374Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=1800000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-3arm-pilot-T-002-multispan-ledger-B-01 | T-002-multispan-ledger | B | completed | 4/4 ✓ | 25 | 25 | 50 | 506806 | 18827 | 5007104 | 5532737 | 0/0 | 90.6 | yes | yes |
| h1-3arm-pilot-T-002-multispan-ledger-F-01 | T-002-multispan-ledger | F | completed | 4/4 ✓ | 47 | 47 | 59 | 680622 | 24538 | 7275648 | 7980808 | 0/0 | 133.1 | yes | yes |
| h1-3arm-pilot-T-002-multispan-ledger-P-01 | T-002-multispan-ledger | P | completed | 4/4 ✓ | 46 | 46 | 78 | 517786 | 37306 | 6382464 | 6937556 | 0/0 | 170.7 | yes | no |
| h1-3arm-pilot-T-002-multispan-ledger-PF-01 | T-002-multispan-ledger | PF | completed | 4/4 ✓ | 41 | 41 | 57 | 491382 | 19598 | 2333440 | 2844420 | 0/0 | 111.7 | yes | no |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| P (prune-only) | 1 | 1/1 | 170.7 | 517786 | 37306 | 6382464 | 6937556 | 46 | 78 | 0/0 | 1/1 | 0/1 |
| F (forget-only) | 1 | 1/1 | 133.1 | 680622 | 24538 | 7275648 | 7980808 | 47 | 59 | 0/0 | 1/1 | 1/1 |
| PF (prune+forget) | 1 | 1/1 | 111.7 | 491382 | 19598 | 2333440 | 2844420 | 41 | 57 | 0/0 | 1/1 | 0/1 |
| B (baseline-both-off) | 1 | 1/1 | 90.6 | 506806 | 18827 | 5007104 | 5532737 | 25 | 50 | 0/0 | 1/1 | 1/1 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-3arm-pilot-summary.json
