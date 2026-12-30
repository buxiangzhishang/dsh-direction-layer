# Direction Layer paired A/B pilot (formal-s1)

- Generated: 2026-12-29T14:22:15.611Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=600000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| formal-s1-csv-parser-A-01 | csv-parser | A | completed | 17/17 ✓ | 5 | 5 | 7 | 2941 | 4569 | 63360 | 70870 | — | 27.3 | — | — |
| formal-s1-csv-parser-A-02 | csv-parser | A | completed | 17/17 ✓ | 5 | 5 | 7 | 2934 | 2819 | 58112 | 63865 | — | 22.6 | — | — |
| formal-s1-csv-parser-B1-01 | csv-parser | B1 | completed | 17/17 ✓ | 7 | 7 | 9 | 7302 | 9680 | 125056 | 142038 | 0/0 | 49.5 | yes | no |
| formal-s1-csv-parser-B1-02 | csv-parser | B1 | completed | 17/17 ✓ | 7 | 7 | 9 | 7591 | 6766 | 118528 | 132885 | 0/0 | 38.7 | yes | no |
| formal-s1-csv-parser-B2-01 | csv-parser | B2 | completed | 17/17 ✓ | 9 | 9 | 11 | 8328 | 12679 | 192128 | 213135 | 1/1053 | 66.4 | yes | no |
| formal-s1-csv-parser-B2-02 | csv-parser | B2 | completed | 17/17 ✓ | 7 | 7 | 9 | 8072 | 6491 | 120320 | 134883 | 1/1021 | 39.3 | yes | no |
| formal-s1-interval-merge-A-01 | interval-merge | A | completed | 27/27 ✓ | 9 | 9 | 11 | 7546 | 5602 | 144768 | 157916 | — | 33.7 | — | — |
| formal-s1-interval-merge-A-02 | interval-merge | A | completed | 27/27 ✓ | 6 | 6 | 7 | 5708 | 4000 | 83456 | 93164 | — | 26.4 | — | — |
| formal-s1-interval-merge-B1-01 | interval-merge | B1 | completed | 27/27 ✓ | 9 | 9 | 11 | 11913 | 7193 | 181120 | 200226 | 0/0 | 41.2 | yes | no |
| formal-s1-interval-merge-B1-02 | interval-merge | B1 | completed | 27/27 ✓ | 10 | 10 | 12 | 11661 | 11773 | 222976 | 246410 | 0/0 | 57.3 | yes | no |
| formal-s1-interval-merge-B2-01 | interval-merge | B2 | completed | 27/27 ✓ | 11 | 11 | 16 | 13521 | 9460 | 243712 | 266693 | 1/1182 | 47.5 | yes | no |
| formal-s1-interval-merge-B2-02 | interval-merge | B2 | completed | 27/27 ✓ | 11 | 11 | 12 | 12491 | 15548 | 294272 | 322311 | 1/1294 | 68.7 | yes | no |
| formal-s1-inventory-cursor-A-01 | inventory-cursor | A | completed | 12/12 ✓ | 7 | 7 | 9 | 3422 | 4045 | 90752 | 98219 | — | 25.8 | — | — |
| formal-s1-inventory-cursor-A-02 | inventory-cursor | A | completed | 11/12 | 8 | 8 | 9 | 3957 | 3616 | 101888 | 109461 | — | 25.0 | — | — |
| formal-s1-inventory-cursor-B1-01 | inventory-cursor | B1 | completed | 12/12 ✓ | 9 | 9 | 11 | 8138 | 10861 | 178688 | 197687 | 0/0 | 58.9 | yes | no |
| formal-s1-inventory-cursor-B1-02 | inventory-cursor | B1 | completed | 12/12 ✓ | 11 | 11 | 14 | 8591 | 13465 | 227456 | 249512 | 0/0 | 68.8 | yes | no |
| formal-s1-inventory-cursor-B2-01 | inventory-cursor | B2 | completed | 12/12 ✓ | 11 | 11 | 14 | 9992 | 9228 | 212736 | 231956 | 1/1014 | 50.8 | yes | no |
| formal-s1-inventory-cursor-B2-02 | inventory-cursor | B2 | completed | 12/12 ✓ | 9 | 9 | 11 | 8886 | 8604 | 171008 | 188498 | 1/1000 | 47.5 | yes | no |
| formal-s1-priority-emitter-A-01 | priority-emitter | A | completed | 28/28 ✓ | 11 | 11 | 12 | 11175 | 10779 | 227584 | 249538 | — | 50.0 | — | — |
| formal-s1-priority-emitter-A-02 | priority-emitter | A | completed | 28/28 ✓ | 9 | 9 | 14 | 9592 | 9412 | 173184 | 192188 | — | 45.0 | — | — |
| formal-s1-priority-emitter-B1-01 | priority-emitter | B1 | completed | 28/28 ✓ | 13 | 13 | 15 | 14120 | 14958 | 356096 | 385174 | 0/0 | 69.8 | yes | no |
| formal-s1-priority-emitter-B1-02 | priority-emitter | B1 | completed | 28/28 ✓ | 16 | 16 | 18 | 25700 | 18757 | 575872 | 620329 | 0/0 | 87.0 | yes | no |
| formal-s1-priority-emitter-B2-01 | priority-emitter | B2 | completed | 28/28 ✓ | 12 | 12 | 13 | 18022 | 11972 | 316416 | 346410 | 1/1296 | 56.3 | yes | no |
| formal-s1-priority-emitter-B2-02 | priority-emitter | B2 | completed | 28/28 ✓ | 9 | 9 | 12 | 13099 | 27739 | 269952 | 310790 | 1/1237 | 115.1 | yes | no |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| A (baseline-standard) | 8 | 7/8 | 26.8 | 4832.5 | 4307 | 96320 | 103840 | 7.5 | 9 | 0/0 | 0/8 | 0/8 |
| B1 (direction-main-model-only) | 8 | 8/8 | 58.1 | 10126 | 11317 | 202048 | 223318 | 9.5 | 11.5 | 0/0 | 8/8 | 0/8 |
| B2 (direction-external-planner) | 8 | 8/8 | 53.6 | 11241.5 | 10716 | 228224 | 249324.5 | 10 | 12 | 1/1117.5 | 8/8 | 0/8 |

## Paired differences (same task)

| Task | Pair | Success control→treatment | Δsuccess | Token ratio T/C | Duration ratio T/C |
|---|---|---|---:|---:|---:|
| csv-parser | A → B1 | 1→1 | +0 | 2.004 | 1.810 |
| csv-parser | A → B1 | 1→1 | +0 | 2.081 | 1.711 |
| csv-parser | A → B2 | 1→1 | +0 | 3.007 | 2.431 |
| csv-parser | A → B2 | 1→1 | +0 | 2.112 | 1.738 |
| interval-merge | A → B1 | 1→1 | +0 | 1.268 | 1.225 |
| interval-merge | A → B1 | 1→1 | +0 | 2.645 | 2.174 |
| interval-merge | A → B2 | 1→1 | +0 | 1.689 | 1.412 |
| interval-merge | A → B2 | 1→1 | +0 | 3.460 | 2.605 |
| inventory-cursor | A → B1 | 1→1 | +0 | 2.013 | 2.279 |
| inventory-cursor | A → B1 | 0→1 | +1 | 2.279 | 2.757 |
| inventory-cursor | A → B2 | 1→1 | +0 | 2.362 | 1.967 |
| inventory-cursor | A → B2 | 0→1 | +1 | 1.722 | 1.904 |
| priority-emitter | A → B1 | 1→1 | +0 | 1.544 | 1.395 |
| priority-emitter | A → B1 | 1→1 | +0 | 3.228 | 1.933 |
| priority-emitter | A → B2 | 1→1 | +0 | 1.388 | 1.125 |
| priority-emitter | A → B2 | 1→1 | +0 | 1.617 | 2.559 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\formal-s1-summary.json
