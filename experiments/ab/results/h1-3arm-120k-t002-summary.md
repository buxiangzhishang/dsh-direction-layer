# Direction Layer paired A/B pilot (h1-3arm-120k-t002)

- Generated: 2026-12-31T13:36:09.996Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=1800000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-3arm-120k-t002-T-002-multispan-ledger-B-01 | T-002-multispan-ledger | B | completed | 4/4 ✓ | 20 | 20 | 26 | 13934 | 11391 | 424960 | 450285 | 0/0 | 61.6 | yes | no |
| h1-3arm-120k-t002-T-002-multispan-ledger-B-02 | T-002-multispan-ledger | B | completed | 4/4 ✓ | 51 | 51 | 53 | 434368 | 24081 | 10838784 | 11297233 | 0/0 | 136.7 | yes | yes |
| h1-3arm-120k-t002-T-002-multispan-ledger-F-01 | T-002-multispan-ledger | F | completed | 4/4 ✓ | 33 | 33 | 49 | 562703 | 15851 | 5149312 | 5727866 | 0/0 | 87.4 | yes | no |
| h1-3arm-120k-t002-T-002-multispan-ledger-F-02 | T-002-multispan-ledger | F | completed | 4/4 ✓ | 43 | 43 | 47 | 624499 | 13703 | 8517760 | 9155962 | 0/0 | 91.8 | yes | yes |
| h1-3arm-120k-t002-T-002-multispan-ledger-P-01 | T-002-multispan-ledger | P | completed | 4/4 ✓ | 58 | 58 | 62 | 477712 | 43352 | 5568768 | 6089832 | 0/0 | 285.1 | yes | no |
| h1-3arm-120k-t002-T-002-multispan-ledger-P-02 | T-002-multispan-ledger | P | completed | 4/4 ✓ | 35 | 35 | 61 | 500519 | 26472 | 2791552 | 3318543 | 0/0 | 131.1 | yes | yes |
| h1-3arm-120k-t002-T-002-multispan-ledger-PF-01 | T-002-multispan-ledger | PF | completed | 4/4 ✓ | 46 | 46 | 60 | 525220 | 24693 | 2317312 | 2867225 | 0/0 | 134.8 | yes | yes |
| h1-3arm-120k-t002-T-002-multispan-ledger-PF-02 | T-002-multispan-ledger | PF | completed | 4/4 ✓ | 54 | 54 | 61 | 660469 | 25797 | 3510912 | 4197178 | 0/0 | 144.9 | yes | yes |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| P (prune-only) | 2 | 2/2 | 208.1 | 489115.5 | 34912 | 4180160 | 4704187.5 | 46.5 | 61.5 | 0/0 | 2/2 | 1/2 |
| F (forget-only) | 2 | 2/2 | 89.6 | 593601 | 14777 | 6833536 | 7441914 | 38 | 48 | 0/0 | 2/2 | 1/2 |
| PF (prune+forget) | 2 | 2/2 | 139.8 | 592844.5 | 25245 | 2914112 | 3532201.5 | 50 | 60.5 | 0/0 | 2/2 | 2/2 |
| B (baseline-both-off) | 2 | 2/2 | 99.2 | 224151 | 17736 | 5631872 | 5873759 | 35.5 | 39.5 | 0/0 | 2/2 | 1/2 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-3arm-120k-t002-summary.json
