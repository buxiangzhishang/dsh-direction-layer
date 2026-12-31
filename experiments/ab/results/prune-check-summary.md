# Direction Layer paired A/B pilot (prune-check)

- Generated: 2026-12-31T12:15:41.414Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=1800000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| prune-check-T-002-multispan-ledger-B1-01 | T-002-multispan-ledger | B1 | timeout | 1/4 | 0 | 0 | 0 | — | — | — | — | 0/0 | 92.0 | — | — |
| prune-check-T-002-multispan-ledger-B1-02 | T-002-multispan-ledger | B1 | completed | 4/4 ✓ | 33 | 33 | 49 | 468969 | 24306 | 2256384 | 2749659 | 0/0 | 125.0 | yes | yes |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| B1 (direction-main-model-only) | 2 | 1/2 | 108.5 | 468969 | 24306 | 2256384 | 2749659 | 16.5 | 24.5 | 0/0 | 1/2 | 1/2 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\prune-check-summary.json
