# Direction Layer paired A/B pilot (h1-3arm-120k-t003)

- Generated: 2026-12-31T14:26:13.129Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=1800000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-3arm-120k-t003-T-003-csv-parser-overlay-P-01 | T-003-csv-parser-overlay | P | completed | 4/4 ✓ | 50 | 50 | 56 | 699378 | 25320 | 5312384 | 6037082 | 0/0 | 145.4 | yes | yes |
| h1-3arm-120k-t003-T-003-csv-parser-overlay-PF-01 | T-003-csv-parser-overlay | PF | completed | 4/4 ✓ | 33 | 33 | 50 | 109186 | 30972 | 1425536 | 1565694 | 0/0 | 161.9 | yes | yes |
| h1-3arm-120k-t003-T-003-csv-parser-overlay-PF-02 | T-003-csv-parser-overlay | PF | completed | 4/4 ✓ | 49 | 49 | 70 | 624957 | 53183 | 3663744 | 4341884 | 0/0 | 235.6 | yes | yes |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| P (prune-only) | 1 | 1/1 | 145.4 | 699378 | 25320 | 5312384 | 6037082 | 50 | 56 | 0/0 | 1/1 | 1/1 |
| PF (prune+forget) | 2 | 2/2 | 198.8 | 367071.5 | 42077.5 | 2544640 | 2953789 | 41 | 60 | 0/0 | 2/2 | 2/2 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-3arm-120k-t003-summary.json
