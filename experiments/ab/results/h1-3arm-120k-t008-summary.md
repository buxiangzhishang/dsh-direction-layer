# Direction Layer paired A/B pilot (h1-3arm-120k-t008)

- Generated: 2027-01-01T00:57:56.479Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=1800000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-3arm-120k-t008-T-008-template-engine-B-01 | T-008-template-engine | B | completed | 4/4 ✓ | 32 | 32 | 38 | 31792 | 28033 | 1225216 | 1285041 | 0/0 | 117.9 | yes | yes |
| h1-3arm-120k-t008-T-008-template-engine-B-02 | T-008-template-engine | B | completed | 4/4 ✓ | 71 | 71 | 87 | 992829 | 30135 | 19403648 | 20426612 | 0/0 | 148.8 | yes | no |
| h1-3arm-120k-t008-T-008-template-engine-F-01 | T-008-template-engine | F | completed | 4/4 ✓ | 34 | 34 | 42 | 71561 | 20985 | 992640 | 1085186 | 0/0 | 96.5 | yes | yes |
| h1-3arm-120k-t008-T-008-template-engine-F-02 | T-008-template-engine | F | completed | 4/4 ✓ | 88 | 88 | 108 | 1652013 | 80574 | 21930624 | 23663211 | 0/0 | 328.6 | yes | yes |
| h1-3arm-120k-t008-T-008-template-engine-P-01 | T-008-template-engine | P | completed | 4/4 ✓ | 56 | 56 | 81 | 1077232 | 28792 | 5789824 | 6895848 | 0/0 | 147.9 | yes | yes |
| h1-3arm-120k-t008-T-008-template-engine-P-02 | T-008-template-engine | P | completed | 4/4 ✓ | 58 | 58 | 77 | 39641 | 34441 | 2742400 | 2816482 | 0/0 | 152.7 | yes | yes |
| h1-3arm-120k-t008-T-008-template-engine-PF-01 | T-008-template-engine | PF | completed | 4/4 ✓ | 59 | 59 | 91 | 1595819 | 37565 | 8896896 | 10530280 | 0/0 | 203.6 | yes | no |
| h1-3arm-120k-t008-T-008-template-engine-PF-02 | T-008-template-engine | PF | completed | 4/4 ✓ | 33 | 33 | 46 | 266565 | 22563 | 1528448 | 1817576 | 0/0 | 111.7 | yes | yes |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| P (prune-only) | 2 | 2/2 | 150.3 | 558436.5 | 31616.5 | 4266112 | 4856165 | 57 | 79 | 0/0 | 2/2 | 2/2 |
| F (forget-only) | 2 | 2/2 | 212.5 | 861787 | 50779.5 | 11461632 | 12374198.5 | 61 | 75 | 0/0 | 2/2 | 2/2 |
| PF (prune+forget) | 2 | 2/2 | 157.6 | 931192 | 30064 | 5212672 | 6173928 | 46 | 68.5 | 0/0 | 2/2 | 1/2 |
| B (baseline-both-off) | 2 | 2/2 | 133.3 | 512310.5 | 29084 | 10314432 | 10855826.5 | 51.5 | 62.5 | 0/0 | 2/2 | 1/2 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-3arm-120k-t008-summary.json
