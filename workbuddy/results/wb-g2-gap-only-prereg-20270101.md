# WorkBuddy G2：gap-only 预注册影子回放（按节点拆分遗忘批次）

生成时间：2027-01-01T12:53:16.348Z ｜ 预注册：`docs/WB-G2-GAP-ONLY-PREREG-20270101.md`
语料：~/.workbuddy/projects 下 110 个会话，19 个含压缩，108 个有效影子批次；会话级留出 2 个会话 / 17 个批次（按预注册哈希规则所得，留出规模偏小，见 §5）。较 17:00 的 G2 报告（103 批 / 12,801 有键节点）新增 5 批，系本机 transcript 后续追加，判据未改。模型调用 0 / DSH token 0 / 未接门控。

**判定：STOP: gap-only node-split does not meet the pre-registered criteria; keep timing signals observation-only, no threshold or criterion retuning**

## 1. 预注册口径（运行前冻结）

- 保护规则：有键遮蔽节点中 plan 前节点级 `gap <= 16` 保留；其余拆成极大连续可遗忘段，每段按完整 `tombstoneChars = 64` 计费（上界，不虚构更短墓碑）。
- 残余门：对可遗忘子集调用共享 `amortizationGate(factor=2)`，`TOKEN_CHARS=4`；不通过则整批拒绝（whole-reject）。
- 成本账目：`releaseChars = max(0, evictedChars - m × tombstoneChars)`；`rewriteChars = m × tombstoneChars + protectedCharsInRewrite + tailChars`；`tailChars` 按冻结定义实测总计 0 chars。
- Ground truth：`needed = reread ∨ research ∨ repoint`（资源键字符串级），仅覆盖有键遮蔽节点；`readCount` 与 span 级引用均未使用。
- 留出：`sha256(sessionKey)[0] mod 5 == 0`（同一会话全部批次同属一边）；判据要求总体、train、holdout 全部满足。

### 预注册判据与结论（每项给出实测值与 PASS/FAIL）

| 分组 | C1a 剩余误忘 ≤25% | C1a | C1b 存活召回 ≥0.80 | C1b | C2a ≤3000 chars/needed | C2a | C2b 释放牺牲 ≤50% | C2b | C3 门通过 ≥80% | C3 | 判定 |
|---|---:|---|---:|---|---:|---|---:|---|---:|---|---|
| overall | 34.0% | FAIL | 0.66 | FAIL | 2,597.143 | PASS | 42.9% | PASS | 58.3% (63/108) | FAIL | **FAIL** |
| train | 32.4% | FAIL | 0.676 | FAIL | 2,589.014 | PASS | 45.4% | PASS | 56.0% (51/91) | FAIL | **FAIL** |
| holdout | 46.4% | FAIL | 0.536 | FAIL | 2,676.329 | PASS | 28.5% | PASS | 70.6% (12/17) | FAIL | **FAIL** |

## 2. 主口径实测（M-abstract，tombstoneChars=64）

| 分组 | 批次 | 遮蔽节点 | 有键节点 | needed | 误忘 B0→拆分 | 存活 needed | 额外保留 chars | C2a chars/needed | C2b 释放牺牲 | C3 门通过 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| overall | 108 | 19,521 | 13,529 | 7,663 | 7,663→2,604 | 5,059 | 13,138,947 | 2,597.143 | 42.9% | 58.3% (63/108) |
| train | 91 | 17,013 | 11,464 | 6,785 | 6,785→2,197 | 4,588 | 11,878,396 | 2,589.014 | 45.4% | 56.0% (51/91) |
| holdout | 17 | 2,508 | 2,065 | 878 | 878→407 | 471 | 1,260,551 | 2,676.329 | 28.5% | 70.6% (12/17) |

- 额外保留构成：受保护节点 3,155,686 chars + 多段额外墓碑 75,648 chars + 残余门整批拒绝 9,907,613 chars = 13,138,947 chars。
- 已执行拆分批单位成本 1,676.003 chars/needed；残余门拒绝批单位成本 3,164.361 chars/needed。
- B1 全批直接过 factor=2 为 108/108，但拆分后仅 63/108 批过门：保护节点从 evictedChars 移入 rewriteChars 而不贡献 release，多段墓碑又同步抬升 rewrite，故残余门通过率显著下降（与 DSH D1/D2 的账目结构瓶颈同向）。
- 释放牺牲逐批 >50%：45 批；恒等式 `额外保留 = 全批净释放 − 实际净释放` 最大偏差 0 chars。

## 3. 非判据敏感性（M-host，宿主 summaryChars）

> 按每段完整宿主摘要字符计费；仅供宿主真实成本参考，**不参与 PASS/STOP 判定**，缺失 summaryChars 跳过 0 批。

| 分组 | 批次 | 误忘 B0→拆分 | 存活 needed | 额外保留 chars | C2a | C2b | C3 |
|---|---:|---:|---:|---:|---:|---:|---:|
| overall | 108 | 7,663→60 | 7,603 | 16,848,242 | 2,215.999 | 91.4% | 0.9% |
| holdout | 17 | 878→0 | 878 | 2,572,136 | 2,929.54 | 96.3% | 0.0% |

## 4. 事后诊断（POST-HOC，不改判）

| 口径 | 批次 | 执行批 | 误忘 B0→拆分 | 额外保留 chars | C2a | C2b | C3 / 门违规批 |
|---|---:|---:|---:|---:|---:|---:|---:|
| degrade-node | 108 | 67 | 7,663→2,611 | 12,922,961 | 2,557.989 | 42.2% | 62.0% / 41 |
| execute-split | 108 | 108 | 7,663→3,394 | 8,351,827 | 1,956.39 | 27.3% | 58.3% / 0 |

### 按批次主导资源键类型（≥50% command 节点，粗粒度诊断）

| 类型 | 批次 | needed | 误忘 B0→拆分 | C2a | C2b | C3 |
|---|---:|---:|---:|---:|---:|---:|
| path | 49 | 3,828 | 3,828→1,269 | 2,667.365 | 44.3% | 49.0% |
| command | 59 | 3,835 | 3,835→1,335 | 2,525.264 | 41.6% | 66.1% |

## 5. 诚实边界

- WorkBuddy 的 <cb_summary> 是宿主在约 50% 上下文阈值触发的自动压缩，不是方向层主动 forget；宿主可能保留未在 transcript 标记的尾部。
- needed 为资源键字符串级匹配（语义复用下界、字面再指向上界）；误忘减少表示「避免重指同一资源」，不等于任务成功率提升或「因遗忘导致失败」。
- tailChars 按冻结定义实测为 0（extractCompactions 的 shadowedSeqs 已覆盖 (windowStart, planSeq) 全部 surface 节点），与 DSH 的固定尾部结构不同，摊销账目更轻；这属于宿主机制差异，不得事后改判据。
- tombstoneChars=64 取自 DSH 单行墓碑可见字符的估算上界；M-host 按宿主实测 summaryChars 逐段计费，仅列敏感性，不参与 PASS/STOP。
- 会话级留出按预注册哈希规则仅分到 2 个会话 / 17 批，留出统计功效有限；但总体与留出方向一致，且 C3 在两者均 FAIL。
- WorkBuddy 宿主不存在多段墓碑替换事务；本回放只评估机制可行性上界，实现前必须确认多段替换事务与缓存前缀语义。
- readCount 与 span 级引用均未使用；零模型调用、零 DSH token、只观测不接门控。
