# Direction Layer paired A/B pilot (pilot)

- Generated: 2026-12-29T13:49:51.031Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=600000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| pilot-csv-parser-A-01 | csv-parser | A | completed | 17/17 ✓ | 7 | 7 | 9 | 12427 | 3816 | 82432 | 98675 | — | 27.0 | — | — |
| pilot-csv-parser-B1-01 | csv-parser | B1 | completed | 17/17 ✓ | 7 | 7 | 9 | 15143 | 5982 | 109440 | 130565 | 0/0 | 35.0 | yes | no |
| pilot-csv-parser-B2-01 | csv-parser | B2 | completed | 17/17 ✓ | 9 | 9 | 11 | 8496 | 6353 | 156160 | 171009 | 1/1029 | 37.9 | yes | no |
| pilot-inventory-cursor-A-01 | inventory-cursor | A | completed | 12/12 ✓ | 8 | 8 | 9 | 4463 | 4563 | 106240 | 115266 | — | 30.6 | — | — |
| pilot-inventory-cursor-B1-01 | inventory-cursor | B1 | completed | 12/12 ✓ | 9 | 9 | 11 | 8951 | 16553 | 193792 | 219296 | 0/0 | 76.3 | yes | no |
| pilot-inventory-cursor-B2-01 | inventory-cursor | B2 | completed | 12/12 ✓ | 8 | 8 | 13 | 10569 | 19569 | 178560 | 208698 | 1/988 | 87.1 | yes | no |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| A (baseline-standard) | 2 | 2/2 | 28.8 | 8445 | 4189.5 | 94336 | 106970.5 | 7.5 | 9 | 0/0 | 0/2 | 0/2 |
| B1 (direction-main-model-only) | 2 | 2/2 | 55.6 | 12047 | 11267.5 | 151616 | 174930.5 | 8 | 10 | 0/0 | 2/2 | 0/2 |
| B2 (direction-external-planner) | 2 | 2/2 | 62.5 | 9532.5 | 12961 | 167360 | 189853.5 | 8.5 | 12 | 1/1008.5 | 2/2 | 0/2 |

## Paired differences (same task)

| Task | Pair | Success control→treatment | Δsuccess | Token ratio T/C | Duration ratio T/C |
|---|---|---|---:|---:|---:|
| csv-parser | A → B1 | 1→1 | +0 | 1.323 | 1.294 |
| csv-parser | A → B2 | 1→1 | +0 | 1.733 | 1.403 |
| inventory-cursor | A → B1 | 1→1 | +0 | 1.903 | 2.492 |
| inventory-cursor | A → B2 | 1→1 | +0 | 1.811 | 2.844 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\summary.json
