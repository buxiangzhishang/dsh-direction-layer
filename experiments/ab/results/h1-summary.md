# Direction Layer paired A/B pilot (h1)

- Generated: 2026-12-31T11:27:22.008Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=1800000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-T-002-multispan-ledger-B1-01 | T-002-multispan-ledger | B1 | completed | 4/4* | 33 | 33 | 56 | 451685 | 23468 | 8263808 | 8738961 | 0/0 | 118.4 | yes | no |
| h1-T-002-multispan-ledger-B1-02 | T-002-multispan-ledger | B1 | completed | 4/4 ✓ | 35 | 35 | 70 | 542326 | 30888 | 4328832 | 4902046 | 0/0 | 150.2 | yes | no |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| B1 (direction-main-model-only) | 2 | 2/2 | 134.3 | 497005.5 | 27178 | 6296320 | 6820503.5 | 34 | 63 | 0/0 | 2/2 | 0/2 |

## Caveats

- This is a single-task (T-002), single-arm (B1) harness-validation sanity run, n=2 attempts; not a paired A/B experiment and not enough for statistical inference.
- * attempt 1 was regraded 4/4 after fixing the Node 24 AC2 reporter parser; it is invalid for forgetting analysis because the model called `direction_complete` at turn 1 and later turns skipped auto-forget (`forget_events=0`). attempt 2 is the valid multi-turn run.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-summary.json
