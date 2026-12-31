# Direction Layer paired A/B pilot (h1-task-sanity)

- Generated: 2026-12-31T13:12:56.695Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=1800000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-task-sanity-T-011-cache-consistency-B-01 | T-011-cache-consistency | B | completed | 4/4 ✓ | 58 | 58 | 97 | 1048322 | 47604 | 15866624 | 16962550 | 0/0 | 228.6 | yes | no |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| B (baseline-both-off) | 1 | 1/1 | 228.6 | 1048322 | 47604 | 15866624 | 16962550 | 58 | 97 | 0/0 | 1/1 | 0/1 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-task-sanity-summary.json
