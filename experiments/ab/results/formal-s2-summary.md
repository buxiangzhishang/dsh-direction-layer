# Direction Layer paired A/B pilot (formal-s2)

- Generated: 2026-12-29T14:32:36.602Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=600000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| formal-s2-semver-compare-A-01 | semver-compare | A | completed | 22/22 ✓ | 9 | 9 | 11 | 10835 | 11795 | 203520 | 226150 | — | 52.1 | — | — |
| formal-s2-semver-compare-A-02 | semver-compare | A | completed | 22/22 ✓ | 8 | 8 | 9 | 9388 | 8426 | 160000 | 177814 | — | 40.0 | — | — |
| formal-s2-semver-compare-B1-01 | semver-compare | B1 | completed | 22/22 ✓ | 10 | 10 | 12 | 13770 | 13710 | 265856 | 293336 | 0/0 | 61.5 | yes | no |
| formal-s2-semver-compare-B1-02 | semver-compare | B1 | completed | 22/22 ✓ | 9 | 9 | 17 | 14715 | 16337 | 258304 | 289356 | 0/0 | 69.4 | yes | no |
| formal-s2-semver-compare-B2-01 | semver-compare | B2 | completed | 7/22 | 2 | 2 | 3 | 10725 | 24247 | 21504 | 56476 | 1/1119 | 95.5 | no | no |
| formal-s2-semver-compare-B2-02 | semver-compare | B2 | completed | 22/22 ✓ | 11 | 11 | 12 | 17507 | 32522 | 455424 | 505453 | 1/1140 | 118.1 | yes | no |
| formal-s2-template-engine-A-01 | template-engine | A | completed | 22/22 ✓ | 5 | 5 | 8 | 6195 | 7275 | 78976 | 92446 | — | 37.5 | — | — |
| formal-s2-template-engine-A-02 | template-engine | A | completed | 22/22 ✓ | 11 | 11 | 12 | 7518 | 9602 | 208768 | 225888 | — | 49.1 | — | — |
| formal-s2-template-engine-B1-01 | template-engine | B1 | completed | 22/22 ✓ | 8 | 8 | 13 | 11899 | 13895 | 189696 | 215490 | 0/0 | 65.9 | yes | no |
| formal-s2-template-engine-B1-02 | template-engine | B1 | completed | 22/22 ✓ | 13 | 13 | 17 | 15997 | 26108 | 404352 | 446457 | 0/0 | 118.3 | yes | no |
| formal-s2-template-engine-B2-01 | template-engine | B2 | completed | 22/22 ✓ | 10 | 10 | 12 | 12600 | 19034 | 281088 | 312722 | 1/1012 | 84.2 | yes | no |
| formal-s2-template-engine-B2-02 | template-engine | B2 | completed | 22/22 ✓ | 9 | 9 | 12 | 11845 | 20282 | 247552 | 279679 | 1/1046 | 83.7 | yes | no |
| formal-s2-token-bucket-A-01 | token-bucket | A | completed | 15/15 ✓ | 6 | 6 | 7 | 6564 | 5303 | 88064 | 99931 | — | 27.4 | — | — |
| formal-s2-token-bucket-A-02 | token-bucket | A | completed | 15/15 ✓ | 7 | 7 | 12 | 7578 | 6285 | 115200 | 129063 | — | 33.7 | — | — |
| formal-s2-token-bucket-B1-01 | token-bucket | B1 | completed | 15/15 ✓ | 11 | 11 | 18 | 14733 | 26561 | 317824 | 359118 | 0/0 | 114.2 | yes | no |
| formal-s2-token-bucket-B1-02 | token-bucket | B1 | completed | 15/15 ✓ | 13 | 13 | 20 | 15872 | 21202 | 395776 | 432850 | 0/0 | 97.4 | yes | no |
| formal-s2-token-bucket-B2-01 | token-bucket | B2 | completed | 15/15 ✓ | 13 | 13 | 15 | 14326 | 12933 | 322816 | 350075 | 1/1175 | 58.4 | yes | no |
| formal-s2-token-bucket-B2-02 | token-bucket | B2 | completed | 15/15 ✓ | 11 | 11 | 12 | 13478 | 21826 | 354432 | 389736 | 1/1153 | 91.3 | yes | no |
| formal-s2-topo-sort-A-01 | topo-sort | A | completed | 27/27 ✓ | 5 | 5 | 7 | 4918 | 4051 | 66304 | 75273 | — | 23.6 | — | — |
| formal-s2-topo-sort-A-02 | topo-sort | A | completed | 27/27 ✓ | 10 | 10 | 11 | 8537 | 4953 | 160768 | 174258 | — | 32.2 | — | — |
| formal-s2-topo-sort-B1-01 | topo-sort | B1 | completed | 27/27 ✓ | 10 | 10 | 16 | 12763 | 12027 | 208128 | 232918 | 0/0 | 59.7 | yes | no |
| formal-s2-topo-sort-B1-02 | topo-sort | B1 | completed | 27/27 ✓ | 8 | 8 | 11 | 9291 | 13581 | 174080 | 196952 | 0/0 | 63.4 | yes | no |
| formal-s2-topo-sort-B2-01 | topo-sort | B2 | completed | 27/27 ✓ | 9 | 9 | 10 | 10193 | 6549 | 162048 | 178790 | 1/1078 | 37.6 | yes | no |
| formal-s2-topo-sort-B2-02 | topo-sort | B2 | completed | 27/27 ✓ | 9 | 9 | 11 | 10363 | 9753 | 181120 | 201236 | 1/1003 | 50.3 | yes | no |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| A (baseline-standard) | 8 | 8/8 | 35.6 | 7548 | 6780 | 137600 | 151660.5 | 7.5 | 10 | 0/0 | 0/8 | 0/8 |
| B1 (direction-main-model-only) | 8 | 8/8 | 67.7 | 14242.5 | 15116 | 262080 | 291346 | 10 | 16.5 | 0/0 | 8/8 | 0/8 |
| B2 (direction-external-planner) | 8 | 7/8 | 84.0 | 12222.5 | 19658 | 264320 | 296200.5 | 9.5 | 12 | 1/1098.5 | 7/8 | 0/8 |

## Paired differences (same task)

| Task | Pair | Success control→treatment | Δsuccess | Token ratio T/C | Duration ratio T/C |
|---|---|---|---:|---:|---:|
| semver-compare | A → B1 | 1→1 | +0 | 1.297 | 1.181 |
| semver-compare | A → B1 | 1→1 | +0 | 1.627 | 1.736 |
| semver-compare | A → B2 | 1→0 | -1 | 0.250 | 1.833 |
| semver-compare | A → B2 | 1→1 | +0 | 2.843 | 2.952 |
| template-engine | A → B1 | 1→1 | +0 | 2.331 | 1.761 |
| template-engine | A → B1 | 1→1 | +0 | 1.976 | 2.410 |
| template-engine | A → B2 | 1→1 | +0 | 3.383 | 2.248 |
| template-engine | A → B2 | 1→1 | +0 | 1.238 | 1.707 |
| token-bucket | A → B1 | 1→1 | +0 | 3.594 | 4.170 |
| token-bucket | A → B1 | 1→1 | +0 | 3.354 | 2.894 |
| token-bucket | A → B2 | 1→1 | +0 | 3.503 | 2.132 |
| token-bucket | A → B2 | 1→1 | +0 | 3.020 | 2.710 |
| topo-sort | A → B1 | 1→1 | +0 | 3.094 | 2.532 |
| topo-sort | A → B1 | 1→1 | +0 | 1.130 | 1.969 |
| topo-sort | A → B2 | 1→1 | +0 | 2.375 | 1.594 |
| topo-sort | A → B2 | 1→1 | +0 | 1.155 | 1.563 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\formal-s2-summary.json
