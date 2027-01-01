# G2 键语义抽检审计（反向迁移 / 残留冷 needed）

生成时间：2027-01-01T09:00:55.017Z；基线 `afaf8e9`，中间版 `3dfdf72`，对照当前 `lib/forget-timing.js`。
范围：110 个 transcript、19 个含压缩会话；零模型调用、零 DSH token；凭据形态子串已脱敏。

## 1. 反向迁移（旧热 → 现冷）

- 当前未消除反向迁移：**163** 条；其中由中间版 `3dfdf72` 的过紧别名修复而恢复为热：**75** 条（中间版为 237 条）。
- 成因拆分：路径型合法 basename 被丢弃 **0** 条；shell 命令尾伪别名移除 **163** 条。按资源键类型：path 0、command 163。
- 结论：中间版「237 条全部是精度修正」的断言不成立；其中 20 条为真实精度回退，已在当前 `lib/forget-timing.js` 修复（`keyAliases` 仅对路径部分生成 basename；`/tmp/<file>`、`$VAR/` 路径后缀、`.sql`/`.clean`/`.miora` 纳入抽取）。修复后残余反向迁移全为 shell 命令尾伪别名，抽检 30 条无真实文件引用丢失。

| # | 会话 | planSeq | nodeSeq | 原工具 | 成因 | 旧 gap | 原命令（截断） | 被移除的旧别名 |
|---:|---|---:|---:|---|---|---:|---|---|
| 1 | 04a539d50b | 1012 | 832 | Bash | shell-pseudo-alias-removed | 29 | `cd "C:/Users/Administrator/Desktop/dsh-direction-layer" && node --test test/*.test.mjs 2>&1 \| grep -A18 "^not ok" \|\| echo "ALL ` | `*.test.mjs 2>&1 \| tail -8` |
| 2 | dc9342e437 | 173 | 38 | Bash | shell-pseudo-alias-removed | 109 | `ls "C:/Users/Administrator/Desktop/自动化/demo-plugin-project" \| head -40; echo "--- results count ---"; ls "C:/Users/Administrator/` | `null \| head` |
| 3 | dc9342e437 | 173 | 70 | Bash | shell-pseudo-alias-removed | 24 | `mkdir -p "C:/Users/Administrator/.workbuddy/skills/a-share-quant-personal/references" "C:/Users/Administrator/.workbuddy/skills/a-` | `a-share-quant-personal"` |
| 4 | dc9342e437 | 491 | 198 | Bash | shell-pseudo-alias-removed | 194 | `cd "C:/Users/Administrator/Desktop/自动化" && echo "=== quant-core py 总量 ===" && find quant-core/quant -name "*.py" \| wc -l && find ` | `a-share-quant-personal"` |
| 5 | dc9342e437 | 491 | 201 | Bash | shell-pseudo-alias-removed | 144 | `cd "C:/Users/Administrator/Desktop/自动化" && echo "=== yaml 配置分布 ===" && find quant-core -maxdepth 3 -name "*.yaml" 2>/dev/null \| h` | `null \| wc -l` |
| 6 | dc9342e437 | 491 | 313 | Bash | shell-pseudo-alias-removed | 175 | `cd "C:/Users/Administrator/Desktop/自动化" && echo "=== 体积 ===" && du -sh quant-core demo-plugin-project quant-ws20-project quant-ws2` | `null \| head -15` |
| 7 | dc9342e437 | 996 | 731 | Bash | shell-pseudo-alias-removed | 252 | `ls "C:/Users/Administrator/Desktop/自动化/quant-core/_vendor" 2>/dev/null \| head; find "C:/Users/Administrator" -maxdepth 6 -name "p` | `null \| head -5` |
| 8 | dc9342e437 | 996 | 760 | Bash | shell-pseudo-alias-removed | 70 | `cd "C:/Users/Administrator/Desktop/自动化/demo-plugin-project" && ls -la data/159915* data/510* data/sh* 2>/dev/null \| head -20; ls ` | ` \| head -30` |
| 9 | dc9342e437 | 1794 | 1313 | Bash | shell-pseudo-alias-removed | 432 | `cd "C:/Users/Administrator/Desktop/自动化/quant-ws20-project" && rm -f _tmp_cfg_*.yaml results/rotation_000725_002415_600887_000001_2` | `null \| head` |
| 10 | dc9342e437 | 2564 | 1955 | Bash | shell-pseudo-alias-removed | 559 | `cd /tmp && echo "== eastmoney bfq ==" && curl -s -m 20 "https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=1.600298&field` | `" \| head -c 300` |
| 11 | dc9342e437 | 2564 | 1983 | Bash | shell-pseudo-alias-removed | 332 | `cd "C:/Users/Administrator/Desktop/自动化/quant-ws20-project" && date +%T && ls data_pool_ext/*.csv \| wc -l && sleep 20 && date +%T ` | `*.csv \| wc -l` |
| 12 | dc9342e437 | 2564 | 2095 | Bash | shell-pseudo-alias-removed | 81 | `cd /tmp && curl -s -m 20 "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh600004,day,2025-01-01,2026-12-31,640,bfq" -H ` | `537.36"` |
| 13 | dc9342e437 | 3586 | 3208 | Bash | shell-pseudo-alias-removed | 331 | `cd "C:/Users/Administrator/Desktop/自动化" && ls -la *.md && echo "=== 模拟盘/实盘 ===" && grep -rln "模拟盘\\|paper\\|实盘" qquant* quant-ws20` | `null \| head -20` |
| 14 | dc9342e437 | 3586 | 3218 | Bash | shell-pseudo-alias-removed | 211 | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && sed -n 1,80p quant/strategy/range_reversion.py && echo "=== engine files ===` | `null \| head` |
| 15 | 2591700454 | 308 | 42 | Bash | shell-pseudo-alias-removed | 255 | `cd "C:/Users/Administrator/Desktop/dsh-direction-layer/experiments/ab/results" && grep -l "forget-decision" raw/*/events.jsonl 2>/` | `null \| head -20` |
| 16 | 2591700454 | 761 | 413 | Bash | shell-pseudo-alias-removed | 115 | `echo "DSH_INSTALL_DIR=$DSH_INSTALL_DIR"; ls "D:/deepseek/DeepSeek Harness.exe" 2>/dev/null && echo DSH-NODE-OK; ls ~/.dsh/profiles` | `null \| head` |
| 17 | 2591700454 | 1627 | 1338 | Bash | shell-pseudo-alias-removed | 166 | `cd /c/Users/Administrator/Desktop/dsh-direction-layer && curl -s -H "Authorization: Bearer $DIRECTION_API_KEY" https://api.deepsee` | `null \| head` |
| 18 | 2591700454 | 1627 | 1418 | Bash | shell-pseudo-alias-removed | 174 | `cd /c/Users/Administrator/Desktop/dsh-direction-layer && git status --short \| head -20 && git ls-files experiments/ab/results \| ` | `null \| head -20` |
| 19 | 2591700454 | 1627 | 1421 | Bash | shell-pseudo-alias-removed | 174 | `cd /c/Users/Administrator/Desktop/dsh-direction-layer && git ls-files experiments/ab/results \| head -30 && echo "---" && ls exper` | ` \| head -20` |
| 20 | 2591700454 | 2126 | 1849 | Bash | shell-pseudo-alias-removed | 172 | `cd /c/Users/Administrator/Desktop/dsh-direction-layer/experiments/ab/results/raw && ls -d h1-3arm-120k-t010* \| head; echo ---; ls` | `null \| head -20` |
| 21 | 2591700454 | 2570 | 2223 | Bash | shell-pseudo-alias-removed | 193 | `ls -la ~/ 2>/dev/null \| grep -i -E "dsh\|deepseek" \| head; echo ---; ls -la "$APPDATA" 2>/dev/null \| grep -i -E "dsh\|deepseek"` | `null \| head -20` |
| 22 | 2591700454 | 2570 | 2227 | Bash | shell-pseudo-alias-removed | 324 | `ls -la ~/.dsh/ 2>/dev/null; echo ---; find ~/.dsh -maxdepth 2 -type f 2>/dev/null \| head -30` | `null \| head -30` |
| 23 | 2591700454 | 2570 | 2240 | Bash | shell-pseudo-alias-removed | 193 | `ls -la ~/.dsh/profiles 2>/dev/null \| head; echo ---; find ~/.dsh/profiles -maxdepth 3 -type f 2>/dev/null \| head -20; echo ---; ` | `null \| head -20` |
| 24 | 2591700454 | 2570 | 2262 | Bash | shell-pseudo-alias-removed | 190 | `ls -la "/d/deepseek/resources/" 2>/dev/null \| head -20; echo ---; ls "/d/deepseek/resources/app.asar.unpacked" 2>/dev/null \| hea` | `null \| head` |
| 25 | 2591700454 | 2570 | 2369 | Bash | shell-pseudo-alias-removed | 190 | `cat /c/Users/Administrator/Desktop/自动化/_tmp/desktop-config.txt \| head -5; echo ---; ls -la ~/.dsh/data 2>/dev/null \| head; ls -l` | `null \| head -15` |
| 26 | 2591700454 | 2570 | 2375 | Bash | shell-pseudo-alias-removed | 190 | `find ~/.dsh -maxdepth 2 -type f 2>/dev/null \| grep -v -E "sessions/\|cache/\|storages/dsh-context\|indicators/\|minimal-router\|w` | `null \| head` |
| 27 | 2591700454 | 3157 | 2591 | Bash | shell-pseudo-alias-removed | 119 | `cd /c/Users/Administrator/Desktop/dsh-direction-layer/experiments/ab/results/raw && d=$(ls -d h1-3arm-120k-t002-*-PF-01 2>/dev/nul` | `null \| head` |
| 28 | 2591700454 | 3157 | 2863 | Bash | shell-pseudo-alias-removed | 120 | `cd "C:/Users/Administrator/Desktop/自动化" && ls dsh-quant-plugin; echo "---"; find dsh-quant-plugin -maxdepth 3 -type d 2>/dev/null ` | `null \| head -40` |
| 29 | 2591700454 | 3919 | 3765 | Bash | shell-pseudo-alias-removed | 4 | `mkdir -p /c/Users/Administrator/Desktop/dsh-direction-layer/workbuddy/lib /c/Users/Administrator/Desktop/dsh-direction-layer/workb` | `workbuddy` |
| 30 | 7231799335 | 309 | 27 | Bash | shell-pseudo-alias-removed | 42 | `cd "C:/Users/Administrator/Desktop/自动化" && find deliverables/research-pipeline -maxdepth 3 \| head -80 && echo "---" && ls -la del` | `null \| head -60` |

## 2. 残留冷 needed（旧冷 needed → 现冷 needed）逐条分类

- 共 **54** 条（全部为 Bash/PowerShell）；含抽取路径 40 条，无抽取路径 14 条。
- 命令形态：git-status 4、inspect-file 39、script-run 8、network 1、glob-ls 2。
- 首次命中工具：Bash 48、Read 5、Grep 1。
- 判定：按当前键语义，这 54 条在 (nodeSeq, planSeq) 内均未出现对自身资源键的引用（仅 2 条在 plan 前脚本中顺带提及命令内的其他文件名，不构成对自身键的引用），因此属于**真冷但被需要**，不是又一类命令键口径伪冷；应作为保护策略的目标集，而非继续调阈值。

| # | 会话 | planSeq | nodeSeq | 形态 | 结果标签 | age | readCount | 首次命中 | 原命令（截断） |
|---:|---|---:|---:|---|---|---:|---:|---|---|
| 1 | 04a539d50b | 732 | 705 | git-status | repoint | 27 | 1 | Bash | `cd "C:/Users/Administrator/Desktop/dsh-direction-layer" && git status --short` |
| 2 | 04a539d50b | 1012 | 987 | git-status | repoint | 25 | 1 | Bash | `cd "C:/Users/Administrator/Desktop/dsh-direction-layer" && git status --short` |
| 3 | dc9342e437 | 491 | 462 | inspect-file | repoint | 29 | 1 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && sed -n '99,145p' quant/data/adjust.py` |
| 4 | dc9342e437 | 996 | 815 | inspect-file | repoint+reread | 181 | 3 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && sed -n '3350,3420p' quant/cli.py` |
| 5 | dc9342e437 | 1218 | 1143 | inspect-file | repoint+reread | 75 | 1 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && sed -n '425,470p' quant/engine/rotation.py` |
| 6 | dc9342e437 | 1218 | 1172 | inspect-file | repoint+reread | 46 | 1 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && sed -n '1524,1575p' quant/cli.py` |
| 7 | dc9342e437 | 3201 | 2710 | inspect-file | repoint+reread | 491 | 7 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-ws20-project/_tmp_ak" && sed -n 1,240p src/akshare/index/index_cons.py` |
| 8 | dc9342e437 | 3201 | 3046 | inspect-file | repoint+reread | 155 | 3 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && sed -n 1,120p quant/strategy/range_reversion.py` |
| 9 | 2591700454 | 308 | 114 | inspect-file | repoint+reread | 194 | 20 | Bash | `cd "C:/Users/Administrator/Desktop/dsh-direction-layer/experiments/ab" && grep -rn "dataDir\\|DSH_HOME\\|direction-layer" analyze.mjs mock-external-se` |
| 10 | 2591700454 | 1330 | 1278 | inspect-file | repoint+reread+rewrite | 52 | 9 | Bash | `cat ~/.dsh/profiles/sdk-preset/package.json && echo "---" && cat ~/.dsh/profiles/sdk-preset/cordis.patch.yml` |
| 11 | 2591700454 | 1627 | 1471 | inspect-file | repoint+reread+rewrite | 156 | 21 | Bash | `cd /c/Users/Administrator/Desktop/dsh-direction-layer && sed -n '1,60p' experiments/h1/scoping.mjs && echo "=== selftest ===" && sed -n '1,40p' experi` |
| 12 | 2591700454 | 2570 | 2563 | inspect-file | repoint+reread | 7 | 1 | Bash | `cd /c/Users/Administrator/Desktop/自动化 && printf '%s\n' "## 2027-01-01 09:25" "- 阶段2 全部完成：120k 10 任务×4 臂×2 reps=80 run + 200k dep 8 run，全部 4/4；合计 88 ru` |
| 13 | 2591700454 | 3416 | 3387 | git-status | repoint+reread | 29 | 1 | Bash | `cd /c/Users/Administrator/Desktop/dsh-direction-layer && git status --short` |
| 14 | 7231799335 | 309 | 242 | inspect-file | repoint+reread | 67 | 2 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && grep -n "def _load_strategy" -A28 quant/cli.py` |
| 15 | 7231799335 | 496 | 356 | inspect-file | repoint+reread | 140 | 3 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && grep -n "def _audit_returns_from_equity" -A25 quant/cli.py` |
| 16 | 7231799335 | 827 | 798 | inspect-file | repoint+reread | 29 | 1 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && wc -l quant/walkforward_rotation.py && cat quant/walkforward_rotation.py` |
| 17 | 7231799335 | 827 | 814 | inspect-file | repoint+reread | 13 | 1 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && grep -n "def _load_strategy" -A45 quant/cli.py && echo "=== _parse_grid ===" && grep -n "def _pa` |
| 18 | 7231799335 | 827 | 825 | inspect-file | repoint+reread+rewrite | 2 | 1 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/deliverables/research-pipeline" && sed -n '1,120p' test_contract_v11.py` |
| 19 | 7231799335 | 2562 | 2491 | inspect-file | repoint+reread | 71 | 2 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && grep -n "start\b" quant/config.py \| head -20 && grep -n "\"end\"\\|'end'" quant/config.py \| he` |
| 20 | 7231799335 | 3364 | 3259 | inspect-file | repoint+reread | 105 | 3 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && PY="C:/Users/Administrator/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/python.exe"` |
| 21 | 8f1b58ef03 | 3089 | 3071 | git-status | repoint | 18 | 1 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/_tmp/skill_repo_test" && git status --short` |
| 22 | 2e5cceb3f8 | 2160 | 1934 | inspect-file | repoint+reread+rewrite | 226 | 59 | Bash | `cd "C:/Users/Administrator/Desktop/本地化符号主义路线AI" && echo "=== 建 game/ 目录 ==="; mkdir -p game data && ls -d game data; echo; echo "=== 参考：engine/lexer.p` |
| 23 | 2e5cceb3f8 | 3210 | 2517 | inspect-file | repoint+reread | 693 | 182 | Bash | `cd "C:/Users/Administrator/Desktop/本地化符号主义路线AI" && echo "=== matcher 的打分与裁决 ==="; sed -n '219,265p' engine/matcher.py` |
| 24 | 2e5cceb3f8 | 3210 | 2760 | inspect-file | repoint+reread | 450 | 121 | Bash | `cd "C:/Users/Administrator/Desktop/本地化符号主义路线AI" && echo "=== blind9.gap.jsonl 是否被引用 ==="; grep -rn "blind9.gap" --include="*.py" --include="*.md" --in` |
| 25 | 2e5cceb3f8 | 5387 | 3724 | inspect-file | repoint+reread | 1663 | 232 | Bash | `cd "C:/Users/Administrator/Desktop/本地化符号主义路线AI" && echo "=== matcher 怎么用 pattern（py 加词边界的关键）==="; sed -n '175,220p' engine/matcher.py` |
| 26 | 2e5cceb3f8 | 5387 | 4502 | inspect-file | repoint+reread | 885 | 110 | Bash | `cd "C:/Users/Administrator/Desktop/本地化符号主义路线AI" && sed -n '220,270p' tools/distill.py` |
| 27 | 2e5cceb3f8 | 5387 | 4627 | inspect-file | repoint+reread | 760 | 94 | Bash | `cd "C:/Users/Administrator/Desktop/本地化符号主义路线AI" && grep -n "test_math_decimal_and_paren" -A 15 tests/test_engine.py` |
| 28 | 67cfec46b4 | 785 | 679 | script-run | repoint+reread+rewrite | 106 | 3 | Read | `PY="C:/Users/Administrator/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/python.exe"; PYTHONPATH="C:/Users/Administrator/Desktop/自动化/quant` |
| 29 | 67cfec46b4 | 785 | 687 | inspect-file | repoint+reread | 98 | 3 | Bash | `grep -rn "rebalance_mode" "C:/Users/Administrator/Desktop/自动化/dsh-quant-plugin/lib/skills/" "C:/Users/Administrator/Desktop/自动化/quant-core/README.md" ` |
| 30 | 67cfec46b4 | 1748 | 1735 | script-run | repoint+reread+research+rewrite+error | 13 | 2 | Bash | `PY="C:/Users/Administrator/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/python.exe"; "$PY" -c "\nimport zipfile, pathlib, hashlib\nsrc=pa` |
| 31 | 67cfec46b4 | 3320 | 3144 | inspect-file | repoint+reread | 176 | 6 | Bash | `sed -n '1,120p' "C:/Users/Administrator/.workbuddy/skills/westockdata/SKILL.md"` |
| 32 | 67cfec46b4 | 3320 | 3286 | inspect-file | repoint+reread | 34 | 2 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && sed -n '99,145p' quant/data/adjust.py && echo "=== detect_dividends ===" && sed -n '183,240p' qu` |
| 33 | 67cfec46b4 | 3320 | 3302 | inspect-file | repoint+reread+rewrite | 18 | 2 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && sed -n '2020,2035p' quant/cli.py` |
| 34 | 67cfec46b4 | 3557 | 3410 | inspect-file | repoint+reread | 147 | 9 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && sed -n '562,590p' quant/live/paper_trader.py` |
| 35 | 67cfec46b4 | 3557 | 3438 | inspect-file | repoint+reread | 119 | 7 | Bash | `cd "C:/Users/Administrator/.workbuddy/skills/a-share-quant-research" && grep -rn "rationale\\|pre_registered_at\\|quant_guard" . 2>/dev/null \| head -` |
| 36 | 3a5bc58f5a | 533 | 463 | network | repoint | 70 | 2 | Bash | `curl -s --retry 10 --retry-delay 2 --retry-connrefused --max-time 5 http://127.0.0.1:18080/health; echo` |
| 37 | 3a5bc58f5a | 3159 | 3116 | script-run | repoint+reread | 43 | 2 | Bash | `python "C:/Users/Administrator/WorkBuddy/spaces/2026_11_19_12-55-54/.补跑隔离/run_oos_aligned.py"` |
| 38 | 53ed8d7f1e | 513 | 479 | inspect-file | repoint+reread | 34 | 9 | Bash | `cd "C:/Users/Administrator/.workbuddy/skills/web-novel-writer" && python scripts/qc.py "C:/Users/Administrator/WorkBuddy/spaces/2026_11_19_12-55-54/作品` |
| 39 | 53ed8d7f1e | 701 | 674 | inspect-file | repoint+reread | 27 | 8 | Bash | `cd "C:/Users/Administrator/.workbuddy/skills/web-novel-writer" && python scripts/qc.py "C:/Users/Administrator/WorkBuddy/spaces/2026_11_19_12-55-54/作品` |
| 40 | 53ed8d7f1e | 908 | 876 | inspect-file | repoint+reread | 32 | 7 | Bash | `cd "C:/Users/Administrator/.workbuddy/skills/web-novel-writer" && python scripts/qc.py "C:/Users/Administrator/WorkBuddy/spaces/2026_11_19_12-55-54/作品` |
| 41 | 53ed8d7f1e | 996 | 913 | glob-ls | repoint | 83 | 14 | Bash | `cd "C:/Users/Administrator/WorkBuddy/spaces/2026_11_19_12-55-54/作品_游戏降临修仙/正文" && ls -l --time-style=full-iso 第01章*.md 第01章*.docx` |
| 42 | 53ed8d7f1e | 996 | 980 | inspect-file | repoint+reread | 16 | 4 | Bash | `cd "C:/Users/Administrator/.workbuddy/skills/web-novel-writer" && python scripts/qc.py "C:/Users/Administrator/WorkBuddy/spaces/2026_11_19_12-55-54/作品` |
| 43 | 53ed8d7f1e | 996 | 983 | inspect-file | repoint+reread+rewrite | 13 | 3 | Read | `cd "C:/Users/Administrator/WorkBuddy/spaces/2026_11_19_12-55-54/作品_游戏降临修仙/正文" && python build_chapter_docx.py "第01章_全民觉醒身份我抽到了个账房.md" "第01章_全民觉醒身份我抽到了` |
| 44 | 53ed8d7f1e | 1113 | 1002 | glob-ls | repoint | 111 | 27 | Bash | `cd "C:/Users/Administrator/WorkBuddy/spaces/2026_11_19_12-55-54/作品_游戏降临修仙/正文" && ls -l --time-style=full-iso 第01章*.md 第01章*.docx 2>&1 && echo "---当前时间` |
| 45 | 53ed8d7f1e | 1113 | 1102 | inspect-file | repoint+research+reread | 11 | 3 | Grep | `echo "===大纲残留英文==="; grep -nE '[a-zA-Z]{4,}' "C:/Users/Administrator/WorkBuddy/spaces/2026_11_19_12-55-54/作品_游戏降临修仙/大纲.md" \| grep -vE 'Build\|combo\|` |
| 46 | 7f5f2a08ae | 965 | 951 | inspect-file | repoint+reread+rewrite | 14 | 1 | Read | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && PY="C:/Users/Administrator/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/python.exe"` |
| 47 | 7f5f2a08ae | 1430 | 1282 | script-run | repoint+reread | 148 | 4 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && PYTHONDONTWRITEBYTECODE=1 PYTHONUTF8=1 PYTHONIOENCODING=utf-8 "C:/Users/Administrator/.dsh/dsh-r` |
| 48 | 7f5f2a08ae | 2685 | 2250 | script-run | repoint | 435 | 4 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && "C:/Users/Administrator/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/python.exe" -m` |
| 49 | 7f5f2a08ae | 2685 | 2573 | script-run | repoint | 112 | 1 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && "C:/Users/Administrator/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/python.exe" -m` |
| 50 | 7f5f2a08ae | 2685 | 2620 | inspect-file | repoint+reread | 65 | 1 | Bash | `cd "C:/Users/Administrator/Desktop/自动化/quant-core" && head -1 .gate_stamp && sha256sum .gate_stamp` |
| 51 | 74000cc607 | 837 | 189 | inspect-file | repoint+reread | 648 | 135 | Bash | `cd "/c/Users/Administrator/Desktop/本地化符号主义路线AI" && .venv/Scripts/python.exe -m unittest discover -s tests -t . 2>&1 \| tail -6` |
| 52 | 591c51ab13 | 1359 | 878 | script-run | repoint+reread | 481 | 95 | Bash | `cd "C:/Users/Administrator/WorkBuddy/spaces/2026_12_09_13-30-17/novel-revision-candidates" && python -m nrc.selftest` |
| 53 | a82112f86b | 600 | 562 | script-run | repoint+reread+research+rewrite+correction | 38 | 2 | Read | `PYTHONDONTWRITEBYTECODE=1 "C:/Users/Administrator/Desktop/本地化符号主义路线AI/.venv/Scripts/python.exe" -B "C:/Users/Administrator/Desktop/辅助ai/check_test_iso` |
| 54 | a82112f86b | 2125 | 2036 | inspect-file | repoint+reread | 89 | 12 | Read | `cd "C:/Users/Administrator/Desktop/本地化符号主义路线AI" && sed -n '124,165p' game/specialized/npc_server.py` |

## 3. 边界

- `needed` 为资源键字符串级下界；路径抽取仅基于命令文本与 cwd，不含命令输出中的隐含文件。
- 纯审计观测，未接入任何门控，未实施 tombstone。
