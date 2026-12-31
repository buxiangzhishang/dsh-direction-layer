# Direction Layer paired A/B pilot (prune-compat)

- Generated: 2026-12-31T12:51:42.306Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=1800000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| prune-compat-T-002-multispan-ledger-B1-01 | T-002-multispan-ledger | B1 | completed_with_error_finish | 1/4 | 20 | 20 | 28 | 194879 | 6460 | 395776 | 597115 | 0/0 | 55.3 | no | no |
| prune-compat-T-002-multispan-ledger-B1-02 | T-002-multispan-ledger | B1 | completed | 4/4 ✓ | 41 | 41 | 52 | 492440 | 20665 | 2049664 | 2562769 | 0/0 | 119.6 | yes | yes |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| B1 (direction-main-model-only) | 2 | 1/2 | 87.4 | 343659.5 | 13562.5 | 1222720 | 1579942 | 30.5 | 40 | 0/0 | 1/2 | 1/2 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\prune-compat-summary.json
