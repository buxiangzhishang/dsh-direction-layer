# Direction Layer paired A/B pilot (h1-3arm-200k-dep)

- Generated: 2026-12-31T14:17:05.211Z
- Route: deepseek-official/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=600000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-3arm-200k-dep-T-002-multispan-ledger-F-01 | T-002-multispan-ledger | F | completed | 4/4 ✓ | 40 | 40 | 54 | 495576 | 24929 | 6147072 | 6667577 | 0/0 | 135.2 | yes | yes |
| h1-3arm-200k-dep-T-002-multispan-ledger-PF-01 | T-002-multispan-ledger | PF | completed | 4/4 ✓ | 47 | 47 | 54 | 518490 | 25565 | 3535104 | 4079159 | 0/0 | 142.9 | yes | no |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| F (forget-only) | 1 | 1/1 | 135.2 | 495576 | 24929 | 6147072 | 6667577 | 40 | 54 | 0/0 | 1/1 | 1/1 |
| PF (prune+forget) | 1 | 1/1 | 142.9 | 518490 | 25565 | 3535104 | 4079159 | 47 | 54 | 0/0 | 1/1 | 0/1 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-3arm-200k-dep-summary.json
