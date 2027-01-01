runs=88 (with forget=38)  forgetEvents=81
calibration  C-A shadowedChars exactly reproduced: 81/81 | C-B prune cacheRewriteTokens: 112/112 | C-C cache.startTokenOffset: 69/81
non-contiguous shadowed spans: 0

A. draft-literal rewrite (§2: start node -> surface tail, shadowed span included)
  ratio  n=81 min=0.66 p25=0.79 median=0.93 p75=0.95 max=0.98 mean=0.87
  gate pass @factor=1  : 0/81 (0.0%)
  gate pass @factor=1.5: 0/81 (0.0%)
  gate pass @factor=2  : 0/81 (0.0%)

B. prune-consistent rewrite (tombstone + retained tail, originals skipped — same as lib/prune.js reSendChars)
  ratio  n=81 min=1.95 p25=3.87 median=13.17 p75=17.43 max=45.89 mean=13.41
  gate pass @factor=1  : 81/81 (100.0%)
  gate pass @factor=1.5: 81/81 (100.0%)
  gate pass @factor=2  : 80/81 (98.8%)

  releaseTokens   median=32242.00 p75=40038.00 max=89008.00
  rewriteTokens(A) median=41227.00  consistent(B) median=2565.00
  tombstoneChars median=1148.00  tailChars median=9112.00  tailNodes median=4.00 p75=5.00

arm F: forgetEvents=43 runs=19 | A ratio med=0.93 pass@2=0/43 | B ratio med=14.31 min=2.05 pass@2=43/43 pass@1.5=43/43 pass@1=43/43
arm PF: forgetEvents=38 runs=19 | A ratio med=0.92 pass@2=0/38 | B ratio med=12.05 min=1.95 pass@2=37/38 pass@1.5=38/38 pass@1=38/38

C. timing signals (G1 follow-up; pre-plan only, observable at decision time)
  readCount (hottest shadowed node)  n=81 min=3.00 p25=6.00 median=8.00 p75=12.00 max=22.00
  referenced forgets: 81/81 (100.0%) | referenced nodes: 503/2033 (24.7%)
  lastReferencedGap (planSeq - lastReferencedSeq)  n=81 min=3.00 p25=5.00 median=8.00 p75=11.00 max=33.00
  arm F: readCount med=7.00 p75=8.00 max=15.00 | referenced=43/43 | gap med=10.00 max=14.00
  arm PF: readCount med=12.00 p75=15.00 max=22.00 | referenced=38/38 | gap med=8.00 max=33.00
