# Direction Layer paired A/B pilot (h1-3arm-120k-t007)

- Generated: 2026-12-31T13:40:54.161Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=1800000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-3arm-120k-t007-T-007-semver-compare-B-01 | T-007-semver-compare | B | completed | 4/4 ✓ | 32 | 32 | 35 | 41251 | 17211 | 1222528 | 1280990 | 0/0 | 91.4 | yes | yes |
| h1-3arm-120k-t007-T-007-semver-compare-B-02 | T-007-semver-compare | B | completed | 4/4 ✓ | 49 | 49 | 80 | 773704 | 28893 | 11414400 | 12216997 | 0/0 | 173.0 | yes | no |
| h1-3arm-120k-t007-T-007-semver-compare-F-01 | T-007-semver-compare | F | completed | 4/4 ✓ | 68 | 68 | 78 | 1672670 | 36397 | 18400896 | 20109963 | 0/0 | 188.6 | yes | yes |
| h1-3arm-120k-t007-T-007-semver-compare-F-02 | T-007-semver-compare | F | completed | 4/4 ✓ | 42 | 42 | 69 | 887499 | 23902 | 9764992 | 10676393 | 0/0 | 211.4 | yes | yes |
| h1-3arm-120k-t007-T-007-semver-compare-P-01 | T-007-semver-compare | P | completed | 4/4 ✓ | 47 | 47 | 76 | 853744 | 34371 | 5567360 | 6455475 | 0/0 | 232.9 | yes | yes |
| h1-3arm-120k-t007-T-007-semver-compare-P-02 | T-007-semver-compare | P | completed | 4/4 ✓ | 60 | 60 | 93 | 51546 | 41159 | 3128704 | 3221409 | 0/0 | 211.5 | yes | no |
| h1-3arm-120k-t007-T-007-semver-compare-PF-01 | T-007-semver-compare | PF | completed | 4/4 ✓ | 43 | 43 | 52 | 332391 | 32040 | 2870272 | 3234703 | 0/0 | 144.0 | yes | yes |
| h1-3arm-120k-t007-T-007-semver-compare-PF-02 | T-007-semver-compare | PF | completed | 4/4 ✓ | 26 | 26 | 43 | 139802 | 19757 | 1247744 | 1407303 | 0/0 | 104.4 | yes | no |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| P (prune-only) | 2 | 2/2 | 222.2 | 452645 | 37765 | 4348032 | 4838442 | 53.5 | 84.5 | 0/0 | 2/2 | 1/2 |
| F (forget-only) | 2 | 2/2 | 200.0 | 1280084.5 | 30149.5 | 14082944 | 15393178 | 55 | 73.5 | 0/0 | 2/2 | 2/2 |
| PF (prune+forget) | 2 | 2/2 | 124.2 | 236096.5 | 25898.5 | 2059008 | 2321003 | 34.5 | 47.5 | 0/0 | 2/2 | 1/2 |
| B (baseline-both-off) | 2 | 2/2 | 132.2 | 407477.5 | 23052 | 6318464 | 6748993.5 | 40.5 | 57.5 | 0/0 | 2/2 | 1/2 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-3arm-120k-t007-summary.json
