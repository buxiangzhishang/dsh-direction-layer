# Direction Layer paired A/B pilot (h1-3arm-120k-t003)

- Generated: 2026-12-31T14:53:53.458Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=1800000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-3arm-120k-t003-T-003-csv-parser-overlay-B-01 | T-003-csv-parser-overlay | B | completed | 4/4 ✓ | 50 | 50 | 57 | 539327 | 26061 | 13669504 | 14234892 | 0/0 | 139.6 | yes | no |
| h1-3arm-120k-t003-T-003-csv-parser-overlay-B-02 | T-003-csv-parser-overlay | B | completed | 4/4 ✓ | 45 | 45 | 54 | 539469 | 23946 | 11895808 | 12459223 | 0/0 | 127.9 | yes | no |
| h1-3arm-120k-t003-T-003-csv-parser-overlay-F-01 | T-003-csv-parser-overlay | F | completed | 4/4 ✓ | 60 | 60 | 64 | 939434 | 21766 | 11099392 | 12060592 | 0/0 | 129.4 | yes | yes |
| h1-3arm-120k-t003-T-003-csv-parser-overlay-F-02 | T-003-csv-parser-overlay | F | completed | 4/4 ✓ | 28 | 28 | 31 | 37479 | 14828 | 1036416 | 1088723 | 0/0 | 80.2 | yes | yes |
| h1-3arm-120k-t003-T-003-csv-parser-overlay-P-01 | T-003-csv-parser-overlay | P | completed | 4/4 ✓ | 50 | 50 | 56 | 699378 | 25320 | 5312384 | 6037082 | 0/0 | 145.4 | yes | yes |
| h1-3arm-120k-t003-T-003-csv-parser-overlay-P-02 | T-003-csv-parser-overlay | P | completed | 4/4 ✓ | 46 | 46 | 63 | 673570 | 21868 | 3860096 | 4555534 | 0/0 | 118.1 | yes | yes |
| h1-3arm-120k-t003-T-003-csv-parser-overlay-PF-01 | T-003-csv-parser-overlay | PF | completed | 4/4 ✓ | 33 | 33 | 50 | 109186 | 30972 | 1425536 | 1565694 | 0/0 | 161.9 | yes | yes |
| h1-3arm-120k-t003-T-003-csv-parser-overlay-PF-02 | T-003-csv-parser-overlay | PF | completed | 4/4 ✓ | 49 | 49 | 70 | 624957 | 53183 | 3663744 | 4341884 | 0/0 | 235.6 | yes | yes |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| P (prune-only) | 2 | 2/2 | 131.8 | 686474 | 23594 | 4586240 | 5296308 | 48 | 59.5 | 0/0 | 2/2 | 2/2 |
| F (forget-only) | 2 | 2/2 | 104.8 | 488456.5 | 18297 | 6067904 | 6574657.5 | 44 | 47.5 | 0/0 | 2/2 | 2/2 |
| PF (prune+forget) | 2 | 2/2 | 198.8 | 367071.5 | 42077.5 | 2544640 | 2953789 | 41 | 60 | 0/0 | 2/2 | 2/2 |
| B (baseline-both-off) | 2 | 2/2 | 133.7 | 539398 | 25003.5 | 12782656 | 13347057.5 | 47.5 | 55.5 | 0/0 | 2/2 | 0/2 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-3arm-120k-t003-summary.json
