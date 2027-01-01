# Direction Layer paired A/B pilot (h1-3arm-200k-dep)

- Generated: 2027-01-01T01:21:57.545Z
- Route: deepseek-official/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=600000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-3arm-200k-dep-T-002-multispan-ledger-F-01 | T-002-multispan-ledger | F | completed | 4/4 ✓ | 40 | 40 | 54 | 495576 | 24929 | 6147072 | 6667577 | 0/0 | 135.2 | yes | yes |
| h1-3arm-200k-dep-T-002-multispan-ledger-PF-01 | T-002-multispan-ledger | PF | completed | 4/4 ✓ | 47 | 47 | 54 | 518490 | 25565 | 3535104 | 4079159 | 0/0 | 142.9 | yes | no |
| h1-3arm-200k-dep-T-007-semver-compare-F-01 | T-007-semver-compare | F | completed | 4/4 ✓ | 64 | 64 | 68 | 881046 | 28062 | 15083648 | 15992756 | 0/0 | 167.7 | yes | no |
| h1-3arm-200k-dep-T-007-semver-compare-PF-01 | T-007-semver-compare | PF | completed | 4/4 ✓ | 83 | 83 | 89 | 806623 | 44599 | 8403264 | 9254486 | 0/0 | 226.2 | yes | yes |
| h1-3arm-200k-dep-T-009-token-bucket-F-01 | T-009-token-bucket | F | completed | 4/4 ✓ | 31 | 31 | 33 | 42682 | 16891 | 1313792 | 1373365 | 0/0 | 98.1 | yes | yes |
| h1-3arm-200k-dep-T-009-token-bucket-PF-01 | T-009-token-bucket | PF | completed | 4/4 ✓ | 95 | 95 | 103 | 1242930 | 39449 | 11563968 | 12846347 | 0/0 | 224.6 | yes | yes |
| h1-3arm-200k-dep-T-011-cache-consistency-F-01 | T-011-cache-consistency | F | completed | 4/4 ✓ | 61 | 61 | 97 | 1244199 | 49190 | 18047744 | 19341133 | 0/0 | 251.6 | yes | yes |
| h1-3arm-200k-dep-T-011-cache-consistency-PF-01 | T-011-cache-consistency | PF | completed | 4/4 ✓ | 68 | 68 | 110 | 1214003 | 61538 | 7157696 | 8433237 | 0/0 | 276.0 | yes | no |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| F (forget-only) | 4 | 4/4 | 151.4 | 688311 | 26495.5 | 10615360 | 11330166.5 | 50.5 | 61 | 0/0 | 4/4 | 3/4 |
| PF (prune+forget) | 4 | 4/4 | 225.4 | 1010313 | 42024 | 7780480 | 8843861.5 | 75.5 | 96 | 0/0 | 4/4 | 2/4 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-3arm-200k-dep-summary.json
