# Direction Layer paired A/B pilot (h1-3arm-120k-t010)

- Generated: 2027-01-01T01:21:57.368Z
- Route: deepseek-official/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=600000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-3arm-120k-t010-T-010-topo-sort-B-01 | T-010-topo-sort | B | completed | 4/4 ✓ | 50 | 50 | 81 | 37356 | 32953 | 2139520 | 2209829 | 0/0 | 179.5 | yes | yes |
| h1-3arm-120k-t010-T-010-topo-sort-B-02 | T-010-topo-sort | B | completed | 4/4 ✓ | 25 | 25 | 33 | 50280 | 36272 | 1233024 | 1319576 | 0/0 | 168.1 | yes | no |
| h1-3arm-120k-t010-T-010-topo-sort-F-01 | T-010-topo-sort | F | completed | 4/4 ✓ | 45 | 45 | 75 | 1274564 | 28706 | 11494016 | 12797286 | 0/0 | 127.1 | yes | yes |
| h1-3arm-120k-t010-T-010-topo-sort-F-02 | T-010-topo-sort | F | completed | 4/4 ✓ | 54 | 54 | 80 | 718306 | 53953 | 10080256 | 10852515 | 0/0 | 234.2 | yes | yes |
| h1-3arm-120k-t010-T-010-topo-sort-P-01 | T-010-topo-sort | P | completed | 4/4 ✓ | 54 | 54 | 98 | 53034 | 41088 | 3107072 | 3201194 | 0/0 | 280.7 | yes | no |
| h1-3arm-120k-t010-T-010-topo-sort-P-02 | T-010-topo-sort | P | completed | 4/4 ✓ | 51 | 51 | 78 | 792279 | 39167 | 4825856 | 5657302 | 0/0 | 218.6 | yes | yes |
| h1-3arm-120k-t010-T-010-topo-sort-PF-01 | T-010-topo-sort | PF | completed | 4/4 ✓ | 21 | 21 | 27 | 37469 | 16356 | 757632 | 811457 | 0/0 | 201.6 | yes | no |
| h1-3arm-120k-t010-T-010-topo-sort-PF-02 | T-010-topo-sort | PF | completed | 4/4 ✓ | 58 | 58 | 67 | 914602 | 35023 | 6380288 | 7329913 | 0/0 | 176.7 | yes | no |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| P (prune-only) | 2 | 2/2 | 249.6 | 422656.5 | 40127.5 | 3966464 | 4429248 | 52.5 | 88 | 0/0 | 2/2 | 1/2 |
| F (forget-only) | 2 | 2/2 | 180.7 | 996435 | 41329.5 | 10787136 | 11824900.5 | 49.5 | 77.5 | 0/0 | 2/2 | 2/2 |
| PF (prune+forget) | 2 | 2/2 | 189.1 | 476035.5 | 25689.5 | 3568960 | 4070685 | 39.5 | 47 | 0/0 | 2/2 | 0/2 |
| B (baseline-both-off) | 2 | 2/2 | 173.8 | 43818 | 34612.5 | 1686272 | 1764702.5 | 37.5 | 57 | 0/0 | 2/2 | 1/2 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-3arm-120k-t010-summary.json
