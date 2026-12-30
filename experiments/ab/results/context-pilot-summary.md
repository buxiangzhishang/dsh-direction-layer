# Direction Layer paired A/B pilot (context-pilot)

- Generated: 2026-12-30T04:24:38.737Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=240000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| context-pilot-priority-emitter-B1-01 | priority-emitter | B1 | completed | 28/28 ✓ | 17 | 17 | 25 | 116592 | 24789 | 251776 | 393157 | 0/0 | 102.9 | yes | no |
| context-pilot-priority-emitter-B1-02 | priority-emitter | B1 | completed | 28/28 ✓ | 13 | 13 | 16 | 14977 | 32465 | 459904 | 507346 | 0/0 | 117.5 | yes | no |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| B1 (direction-main-model-only) | 2 | 2/2 | 110.2 | 65784.5 | 28627 | 355840 | 450251.5 | 15 | 20.5 | 0/0 | 2/2 | 0/2 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\context-pilot-summary.json
