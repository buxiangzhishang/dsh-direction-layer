# Direction Layer paired A/B pilot (h1-3arm-120k-t009)

- Generated: 2026-12-31T13:42:10.234Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=1800000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-3arm-120k-t009-T-009-token-bucket-B-01 | T-009-token-bucket | B | completed | 4/4 ✓ | 33 | 33 | 45 | 49867 | 36239 | 1683328 | 1769434 | 0/0 | 161.8 | yes | yes |
| h1-3arm-120k-t009-T-009-token-bucket-B-02 | T-009-token-bucket | B | completed | 4/4 ✓ | 46 | 46 | 92 | 1059754 | 27274 | 10024320 | 11111348 | 0/0 | 158.6 | yes | yes |
| h1-3arm-120k-t009-T-009-token-bucket-F-01 | T-009-token-bucket | F | completed | 4/4 ✓ | 67 | 67 | 93 | 2265906 | 37852 | 27115264 | 29419022 | 0/0 | 207.2 | yes | yes |
| h1-3arm-120k-t009-T-009-token-bucket-F-02 | T-009-token-bucket | F | completed | 4/4 ✓ | 30 | 30 | 48 | 27191 | 23736 | 961664 | 1012591 | 0/0 | 127.7 | yes | yes |
| h1-3arm-120k-t009-T-009-token-bucket-P-01 | T-009-token-bucket | P | completed | 4/4 ✓ | 33 | 33 | 37 | 26605 | 28663 | 1054592 | 1109860 | 0/0 | 163.2 | yes | yes |
| h1-3arm-120k-t009-T-009-token-bucket-P-02 | T-009-token-bucket | P | completed | 4/4 ✓ | 56 | 56 | 100 | 1191656 | 36709 | 5968000 | 7196365 | 0/0 | 184.6 | yes | yes |
| h1-3arm-120k-t009-T-009-token-bucket-PF-01 | T-009-token-bucket | PF | completed | 4/4 ✓ | 71 | 71 | 118 | 1266373 | 35125 | 7549184 | 8850682 | 0/0 | 174.2 | yes | yes |
| h1-3arm-120k-t009-T-009-token-bucket-PF-02 | T-009-token-bucket | PF | completed | 4/4 ✓ | 57 | 57 | 90 | 1164732 | 28661 | 3858688 | 5052081 | 0/0 | 255.6 | yes | yes |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| P (prune-only) | 2 | 2/2 | 173.9 | 609130.5 | 32686 | 3511296 | 4153112.5 | 44.5 | 68.5 | 0/0 | 2/2 | 2/2 |
| F (forget-only) | 2 | 2/2 | 167.5 | 1146548.5 | 30794 | 14038464 | 15215806.5 | 48.5 | 70.5 | 0/0 | 2/2 | 2/2 |
| PF (prune+forget) | 2 | 2/2 | 214.9 | 1215552.5 | 31893 | 5703936 | 6951381.5 | 64 | 104 | 0/0 | 2/2 | 2/2 |
| B (baseline-both-off) | 2 | 2/2 | 160.2 | 554810.5 | 31756.5 | 5853824 | 6440391 | 39.5 | 68.5 | 0/0 | 2/2 | 2/2 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-3arm-120k-t009-summary.json
