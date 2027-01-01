# Direction Layer paired A/B pilot (h1-3arm-120k-t004)

- Generated: 2026-12-31T15:05:21.499Z
- Route: deepseek-account/deepseek-flash, reasoningEffort=high, maxTokens=24000, timeoutMs=1800000
- Arms: A=baseline-standard; B1=direction-main-model-only; B2=direction-external-planner

## Run-level results

| Run | Task | Arm | Status | Hidden tests | Steps | Attempts | Tools | Input | Output | CacheRead | Total tokens | External calls/tokens | Duration s | Direction completed | Bypass |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| h1-3arm-120k-t004-T-004-interval-merge-B-01 | T-004-interval-merge | B | completed | 4/4 ✓ | 25 | 25 | 31 | 14694 | 13904 | 597888 | 626486 | 0/0 | 174.8 | yes | yes |
| h1-3arm-120k-t004-T-004-interval-merge-B-02 | T-004-interval-merge | B | completed | 4/4 ✓ | 70 | 70 | 79 | 695402 | 36343 | 23728256 | 24460001 | 0/0 | 193.8 | yes | yes |
| h1-3arm-120k-t004-T-004-interval-merge-F-01 | T-004-interval-merge | F | completed | 4/4 ✓ | 68 | 68 | 77 | 1590997 | 45069 | 17619968 | 19256034 | 0/0 | 220.9 | yes | yes |
| h1-3arm-120k-t004-T-004-interval-merge-F-02 | T-004-interval-merge | F | completed | 4/4 ✓ | 70 | 70 | 74 | 847345 | 32161 | 17817344 | 18696850 | 0/0 | 178.1 | yes | no |
| h1-3arm-120k-t004-T-004-interval-merge-P-01 | T-004-interval-merge | P | completed | 4/4 ✓ | 74 | 74 | 153 | 951648 | 28458 | 17819776 | 18799882 | 0/0 | 190.0 | yes | no |
| h1-3arm-120k-t004-T-004-interval-merge-P-02 | T-004-interval-merge | P | completed | 4/4 ✓ | 20 | 20 | 33 | 15118 | 17131 | 488832 | 521081 | 0/0 | 82.4 | yes | no |
| h1-3arm-120k-t004-T-004-interval-merge-PF-01 | T-004-interval-merge | PF | completed | 4/4 ✓ | 31 | 31 | 39 | 60245 | 17521 | 748032 | 825798 | 0/0 | 104.0 | yes | yes |
| h1-3arm-120k-t004-T-004-interval-merge-PF-02 | T-004-interval-merge | PF | completed | 4/4 ✓ | 92 | 92 | 94 | 892442 | 38604 | 9376384 | 10307430 | 0/0 | 213.2 | yes | yes |

## Arm aggregates (descriptive only; pilot n=2 per arm)

| Arm | Runs | Hidden-test success | Median duration s | Median input tokens | Median output tokens | Median cache read | Median total tokens | Median steps | Median tools | Median external calls/tokens | Direction completed | Bypass |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| P (prune-only) | 2 | 2/2 | 136.2 | 483383 | 22794.5 | 9154304 | 9660481.5 | 47 | 93 | 0/0 | 2/2 | 0/2 |
| F (forget-only) | 2 | 2/2 | 199.5 | 1219171 | 38615 | 17718656 | 18976442 | 69 | 75.5 | 0/0 | 2/2 | 1/2 |
| PF (prune+forget) | 2 | 2/2 | 158.6 | 476343.5 | 28062.5 | 5062208 | 5566614 | 61.5 | 66.5 | 0/0 | 2/2 | 2/2 |
| B (baseline-both-off) | 2 | 2/2 | 184.3 | 355048 | 25123.5 | 12163072 | 12543243.5 | 47.5 | 55 | 0/0 | 2/2 | 2/2 |

## Caveats

- This is a 2-task pilot for harness validation; per-arm n=2 is not enough for statistical inference.
- Hidden tests are deterministic and outside the agent workspace; failed/timeout runs count as failures.
- Baseline and treatment use the same provider/model/reasoning effort/temperature defaults; baseline has no model-visible experiment instrumentation.
- B2 requires `DIRECTION_API_KEY` in the parent environment; if missing it is reported as blocked, not as a degraded-provider run.

Machine-readable detail: C:\Users\Administrator\Desktop\dsh-direction-layer\experiments\ab\results\h1-3arm-120k-t004-summary.json
