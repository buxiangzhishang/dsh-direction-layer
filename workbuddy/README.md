# WorkBuddy 移植（dsh-direction-layer → WorkBuddy）

目标：**在 WorkBuddy 上继续验证「遗忘时机」理论**，取得独立于 DSH 的第二个宿主样本。
范围：层 B（离线回算，零模型调用）与层 A（hooks：约束固定 + 入口剪枝，纯本地脚本）。
不包含：原样移植（WorkBuddy 无事件 surface / compaction 事务 / 缓存计量，见下表）、在线摊销门；G2 压缩后再引用结果实验已以离线 transcript 标定方式完成（§4）。

## 0. 能力边界（为什么是 B + A）

| dsh 插件所需 | WorkBuddy 对应 | 判定 |
|---|---|---|
| 方向卡 / 约束注入 | `SessionStart` / `UserPromptSubmit` 的 `additionalContext`、`PreCompact` 的压缩指导 | 可行 → 层 A |
| 工具输出剪枝 | `PostToolUse` 返回 `updatedToolOutput` 在**入上下文前**替换（不入库、UI 仍显示原文） | 可行 → 层 A，且没有缓存重写成本 |
| 事后遗忘旧消息（表面改写） | 没有任何 hook 能改写历史消息 | 不可行（仅 `PreCompact` 指导可近似） |
| 摊销门在线判决 | hook 入参无 token 用量；transcript 只有 `usage`（`cache_read_input_tokens` 是子集） | 不可在线；仅可离线估算 |
| G1 时机信号回算 | transcript JSONL（`~/.workbuddy/projects/**/*.jsonl`）离线读取 | 可行 → 层 B |

部署事实（2026-12 文档 + 本机实测）：桌面端 agent 运行 CodeBuddy Code，hook 配置在 `~/.workbuddy/settings.json` 的 `hooks` 键（项目级 `.workbuddy/settings.json`）；入参含 `session_id` / `transcript_path` / `cwd` / `hook_event_name`，**不含 token 用量**；hook 命令在 Windows 经 Git Bash 执行，插件内可用 `${CODEBUDDY_PLUGIN_ROOT}`。本机 `~/.workbuddy/settings.json` 已于 2027-01-01 写入 `hooks` 键（install-hooks，备份 `settings.json.bak-20270101074743`），其余配置键保持不变。

## 1. 层 B：离线回算（已完成并产出真实数据）

### 1.1 适配层

`workbuddy/lib/transcript-adapter.mjs` 把 WorkBuddy transcript 记录归一成 `lib/forget-timing.js`（DSH 运行时与离线回放共用的那份实现）认识的 `{seq, type, data}` 事件流：

| WorkBuddy 记录 | 归一事件 | 说明 |
|---|---|---|
| `message` role=user（文本以 `<cb_summary>` 开头或有 `logicalParentId` 无 `parentId`） | `compaction/summary` | **压缩边界**（plan 点），不进 `user/message`，摘要文本不参与引用匹配 |
| `message` role=user | `user/message` | 可见文本块 |
| `message` role=assistant | `assistant/message` | 每步一次，驱动 `readCount` |
| `function_call` | `tool/call` | `callId` + 原始 JSON 字符串 `arguments` |
| `function_call_result` | `tool/result` | 经 `callId` 继承资源键 |
| `context-usage` | `context/usage` | `contextTokens` / `conversation` |
| 其余（`reasoning`、`file-history-snapshot`、`acp-terminal-state`…） | 忽略 | `seq` 仍为非空行序号，保证锚点稳定 |

口径：`seq` = 非空行序号；`planSeq` = `<cb_summary>` 记录 seq；被压缩窗口 = `(上一层 summary seq, planSeq)`；窗口内 `user/message` + `assistant/message` + `tool/result` 为节点；`readCount` / `lastReferencedSeq` / gap 完全沿用 `lib/forget-timing.js`，无第二套定义。由于窗口内节点 seq 恒大于窗口起点，只传窗口事件与传全前缀结果数学等价（测试 6 已断言）。

### 1.2 运行方式

```bash
node workbuddy/tools/recompute-wb-timing.mjs \
  --json=workbuddy/results/wb-timing-20270101.json \
  --md=workbuddy/results/wb-timing-20270101.md
```

只读 `~/.workbuddy/projects/**/*.jsonl`，不调用模型，不写回 transcript。报告只含聚合计数与哈希后的 `sessionKey`，不含任何消息文本或资源键。本机 109 个 transcript、401 MB，全程约 4 秒。

### 1.3 首次真实结果（2027-01-01，本机全部会话）

范围：109 个 transcript，其中 **18 个**含自动压缩，共 **100 次压缩**、**18,225 个被压缩节点**（14,247 个工具结果）。

| 指标 | 值 |
|---|---|
| 有键节点被再引用比例 | **52.0%**（占全部节点 35.0%） |
| 节点 readCount 中位（p75 / max） | 11（47 / 325） |
| 压缩事件 readMax 中位（p75 / max） | 12.5（29 / 325） |
| 压缩事件 span 级 gap（plan − 最晚引用） | min 2 / **p25 4 / 中位 4 / p75 4** / max 12 |
| 节点级 gap（被引用有键节点） | 中位 29（p25 6 / p75 164 / max 2024） |
| 被再引用节点 readCount 中位 vs 未再引用 | **9 vs 7**（均值 30.2 vs 35.2，n=6447 / 6001） |
| 被再引用节点 age 中位 vs 未再引用 | **271 vs 234**（age = plan − nodeSeq） |
| plan 前 4 个事件内仍被引用的"热"节点 | 1,484（占有键节点 12.0%，占被引用节点 23.0%） |
| 每次压缩释放 conversation tokens | 中位 54,215（p25 27,725 / p75 96,401） |
| 压缩摘要字符数 | 中位 114,697 |

**判读（三点，含两条负面结果）**

1. **span 级 gap 没有区分度**：p25=中位=p75=4。WorkBuddy 压缩前的事件尾部是固定结构（末次 `tool/call` → 结果 → reasoning → assistant 文本 → `acp-terminal-state` → `context-usage` → `file-history-snapshot` → `<cb_summary>`），gap 反映的是尾部结构而非记忆冷热。与 DSH「span 级 81/81 全部被引用」同构：**判据只能在节点级**。
2. **readCount 作为单字段预测力弱**：被再引用 9 vs 未再引用 7（中位），均值甚至反向（30.2 vs 35.2）。在 WorkBuddy 的压缩数据上，热节点不是"被读得更多"的节点。
3. **age 的方向与直觉相反**：被再引用节点更老（271 vs 234）。可能的解释是大的旧工具结果（文件内容）更容易被后续 edit/read 重新指向——这只是待验证假设，**本轮不下因果结论**。

结论：B 已完成，并给出独立于 DSH 的两个可复用事实（span 级信号失效在第二宿主复现；readCount/age 单字段在压缩数据上区分度弱）。它同时说明：**要把「时机」变成可用判据，需要 G2 式的结果指标（压缩/遗忘后是否真的再读、重查、失败），单靠决策前的历史信号不够**。这与 `docs/DIRECTION-20270101.md` 的「位置成立、结果不成立」一致。

### 1.4 测试与产物

- `workbuddy/test/adapter.test.mjs`：8 项（解析/归一/摘要识别/两处压缩的期望值/窗口等价/无文本泄露/容错）；夹具 `workbuddy/test/fixtures/synth-session.jsonl` 由 `workbuddy/tools/make-synth-transcript.mjs` 生成，**不含任何真实会话内容**。
- 产物：`workbuddy/results/wb-timing-20270101.json`（48 KB，含 100 条压缩事件聚合行）与 `.md`。

## 2. 层 A：WorkBuddy hooks 插件（已实现、测试，并已写入本机设置）

插件包：`workbuddy/plugin/`（`.codebuddy-plugin/plugin.json` + `hooks/hooks.json` + `hooks/*.mjs`）。**按项目 opt-in**：只有 `<project>/.workbuddy/direction-layer/state.json` 存在且含方向或约束时 hook 才生效，否则四个 hook 都是 `{continue:true}` 空操作，不建目录、不写审计。

### 2.1 行为

| Hook | 做什么 | 输出 |
|---|---|---|
| `SessionStart`（`startup|resume|clear`） | 注入方向卡 + 硬约束区块（`<direction-layer-wb>…</direction-layer-wb>`）；同一 session 已注入过则跳过 | `additionalContext` |
| `UserPromptSubmit` | 仅在「本会话首次」或「上一次 `PreCompact` 之后」重新注入，避免每轮重复占 token；`SessionStart(compact)` 故意空操作，使压缩后的重注入只发生一次 | `additionalContext` |
| `PreCompact`（`auto|manual`） | 输出「逐字保留以下约束区块」的压缩指导，并在会话状态记 `compactedAt` | `additionalContext`（作为压缩指导） |
| `PostToolUse`（所有工具） | 输出超过 `triggerChars`（默认 50,000 字符）时，把发给模型的输出替换为 `头 4096 + 墓碑说明 + 尾 1024`，墓碑含原长、资源键（路径/命令）与「重新调用工具」提示 | `updatedToolOutput` |

- 所有 hook 用 `try/catch` 包住：坏 stdin、坏配置、缺 transcript 都只返回 `{"continue":true}`，退出码 0，不破坏会话。
- 没有网络调用、没有模型调用；单次开销是一次本地文件读 + JSON 序列化。
- 配置（可选）：`<project>/.workbuddy/direction-layer/config.json`，可覆盖 `pin.{enabled,maxChars}`、`prune.{enabled,triggerChars,maxCharsPerResult,headChars,tailChars,minSavedChars,excludeTools}`、`audit.{enabled,usageLookbackBytes}`；数值会被钳制到安全范围。
- 审计：`<project>/.workbuddy/direction-layer/audit.jsonl`（`session_start` / `user_prompt` / `pre_compact` / `post_tool_use`，含 `pinChars`、`origChars`、`savedChars`、`usage.{contextTokens,conversation}` 等；4 MB 轮转为 `.1`）。会话去重状态在 `sessions/<session_id>.json`。

### 2.2 管理状态

```bash
node workbuddy/tools/direction-state.mjs init --dir=<project>
node workbuddy/tools/direction-state.mjs set-direction "一句话方向" --dir=<project>
node workbuddy/tools/direction-state.mjs pin add "硬约束原文" --dir=<project>
node workbuddy/tools/direction-state.mjs pin add "第二条" --dir=<project>
node workbuddy/tools/direction-state.mjs show --dir=<project>      # 渲染结果预览
```

### 2.3 接入 WorkBuddy（已执行方式 2；方式 1 保留为备选）

1. **本地插件**：把 `workbuddy/plugin/` 作为本地插件目录加入 WorkBuddy 插件市场/安装（插件只含 hooks，无 skill、无 MCP、无脚本依赖）。
2. **写入 hooks 配置**：
   ```bash
   node workbuddy/tools/install-hooks.mjs --dry-run   # 先看合并结果
   node workbuddy/tools/install-hooks.mjs             # 写 ~/.workbuddy/settings.json，自动生成 .bak-<时间戳>
   node workbuddy/tools/install-hooks.mjs --uninstall # 仅移除本插件的 4 条命令，其它内容不动
   ```
   `install-hooks` 只改 `hooks` 键，保留其余键与既有 hook；WorkBuddy 对 hook 配置有 `/hooks` 面板审核，外部修改需在面板确认后生效。

### 2.4 测试

`workbuddy/test/hooks.test.mjs`：10 项，真实 spawn hook 脚本并喂 stdin JSON（与 WorkBuddy 调用方式一致）：manifest/hooks.json 结构与脚本存在性、注入与逐字保留、去重与压缩后重注入、`SessionStart(compact)` 空操作、未激活/禁用空操作、剪枝头尾/墓碑/上限/审计、小输出与排除工具与关闭开关不剪、坏输入容错、状态 CLI、install-hooks（dry-run 不落盘、写入备份、保留其它键、卸载干净）。

## 3. 复现命令

```bash
node workbuddy/test/adapter.test.mjs        # 8 pass（层 B）
node workbuddy/test/hooks.test.mjs          # 10 pass（层 A）
node workbuddy/tools/recompute-wb-timing.mjs --json=workbuddy/results/wb-timing-20270101.json --md=workbuddy/results/wb-timing-20270101.md
```

两项测试已加入 `.github/workflows/ci.yml` 的普通 Node job。全部为本地计算，**不消耗任何模型 token**（WorkBuddy 与 DSH 都没有被调用）。

## 4. G2：压缩后再引用实测（离线，零模型调用）

实现：`workbuddy/lib/g2-rereference.mjs`（纯函数 + 合成夹具测试）与 `workbuddy/tools/g2-rereference.mjs`（只读扫描 `~/.workbuddy/projects/**/*.jsonl`）。压缩前信号全部调用 `lib/forget-timing.js` 的 `computeForgetTiming()`（与 DSH 运行时/离线回放同一份实现，严格只看 `planSeq` 之前）；结果标签只看 `(planSeq, nextPlanSeq)`，按同源 `keyAliases`/`normalizeText` 匹配资源键，分为 `reread`（Read/读式 shell）、`research`（Grep/Glob）、`rewrite`（Edit/Write）、`repoint`（任意工具再提到资源键）、`error`（incomplete 结果命中键）与 `correction`（用户纠正弱代理）。**全部信号仅观测，不接入门控；不调用 WorkBuddy 或 DSH 的任何模型。**

```bash
node workbuddy/tools/g2-rereference.mjs \
  --json=workbuddy/results/wb-g2-rereference-20270101.json \
  --md=workbuddy/results/wb-g2-rereference-20270101.md
```

### 4.1 真实结果（2027-01-01，本机 103 次压缩 / 12,801 个有键被压缩节点；全链统一 transcript 快照，键语义修正后重跑）

| 结果标签 | 数量 | 占比 |
|---|---:|---:|
| 重读 reread | 6,102 | 47.7% |
| 重查 research | 562 | 4.4% |
| 改写 rewrite | 5,451 | 42.6% |
| 再指向 repoint | 7,072 | 55.2% |
| 需要 needed = reuse ∨ repoint | 7,072 | 55.2% |
| 出错 error（incomplete 命中键） | 705 | 5.5% |
| 用户纠正 correction | 830 | 6.5% |

压缩前节点级信号对「压缩后是否需要」的预测力（AUC，统一为「越热/越近 → 越可能需要」，>0.5 为有区分度）：

| 信号 | AUC (needed) | AUC (reuse) | 判读 |
|---|---:|---:|---|
| `recencyGap = -gap`（`lastReferencedSeq` 越近越好） | **0.815** | 0.779 | 强预测力；`gap<=8` 保留 27.9% 节点，精确率 83.7%（1.51× 基线）、召回 42.3% |
| `prePlanReferenced`（是否被引用过） | 0.677 | 0.653 | 有区分度，但粗于 gap |
| `recencyAge = -age` | 0.592 | 0.582 | 弱 |
| `readCount` | **0.453** | 0.467 | **反向预测（<0.5）**，不是单调冷度指标；阈值 `readCount>=4..30` 提升倍数 0.92–0.98× |

**关于 `readCount` AUC < 0.5**：低 `readCount` 反而更可能被需要（0.453，前序样本 0.454/0.458，方向一致）。`readCount` 度量的是「历史被模型看到的次数」，不是「冷度」——一个文件被反复引用可能恰恰因为它重要，也可能因为反复 retry；长程任务里冷度与历史引用次数并非同一回事。因此 **`readCount` 不得单独作主特征或冷度排序**，只能在 `age × readCount` 交互中作为低权重冷信号（如 P1/P2/C2 的 `age<=... & readCount<=2`）。

**跨度级对照（约束 4 的直接检验）**：跨度级 `lastReferencedGap` 仅有 9 个取值、`readMax` 46 个，以「该压缩事件 neededRate ≥ 50%」为标签，跨度级 AUC 分别为 0.441 与 0.652（无稳定区分度）；节点级 `recencyGap` 为 0.815。免费模型子集（4 个 `*-flash-free`，7,760 节点，needed 55.3%）复现同一方向：`recencyGap` 0.830、`readCount` 0.437。

**曝光匹配对照**：节点之后同窗口 ≥4 次工具调用时，被压缩节点 needed 56.2%（n=12,564），压缩后新产生并保留的节点 needed 79.6%（n=12,248）。

### 4.2 按资源键类型拆分（诊断，报告 §5）

拆分仅用于诊断，不改变 `lib/forget-timing.js` 定义：`path` = 原工具为 Read/Edit/Grep/Write 等、`resourceKeyOfCall` 返回文件路径；`command` = 原工具为 Bash/PowerShell，返回「归一化命令 + 命令内显式文件路径」的复合键（§4.4）。

| 类型 | 节点 | needed | neededRate | 冷但被需要 | 占该组 needed | AUC(readCount) | AUC(recencyGap) | AUC(prePlanReferenced) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| path | 5,747 | 3,608 | 62.8% | 175 | 4.9% | 0.411 | 0.726 | 0.546 |
| command | 7,054 | 3,448 | 48.9% | 175 | 5.1% | 0.488 | 0.865 | 0.753 |

修正键语义后，两组 `neededRate` 差距从 50.6pp 收窄至 13.9pp，命令型冷但被需要占比从 29.6% 降至 5.1%——证实旧口径下命令型的高漏检主要是键定义造成的测量伪影。组内 `gap` 仍单调有效；`readCount` 在两组均无正向区分度（合并样本甚至略反向）。冷节点明细见 `workbuddy/results/wb-g2-cold-needed-20270101.{md,csv,json}`（导出层已脱敏凭据形态子串）。

### 4.3 漏检规则设计（path / command 分离，影子回测）

键语义修正后，2,662 个冷节点（`gap == null`）中 350 个压缩后仍被需要（基线 13.1%）。两类补充保留判据（**核心信号仍唯一来自 `lib/forget-timing.js`**，仅新增纯 plan 前节点局部特征；离线影子回测，未接入门控）：

| 规则 | 类型 | 判据（仅冷层生效） | 保留冷节点 | 召回冷 needed | 精确率 | 组内提升 |
|---|---|---|---:|---:|---:|---:|
| P1 | path | `age<=50 & readCount<=2` | 78 / 476 | 61（34.9%） | 78.2% | 2.13×（冷路径基线 36.8%） |
| P2 | path | `age<=200 & readCount<=2` | 152 / 476 | 102（58.3%） | 67.1% | 1.83× |
| C1 | command | `keyChars<=150 & age<=200 & mentionsCodeOrMemory` | 91 / 2,186 | 25（14.3%） | 27.5% | 3.43×（冷命令基线 8.0%） |
| C2 | command | `age<=100 & readCount<=2` | 301 / 2,186 | 82（46.9%） | 27.2% | 3.40× |

机制：冷路径漏检节点中位 `age` 99 vs 未需要 254、中位 `readCount` 2 vs 10（近期新建/改写但尚未被显式引用的文件）；冷命令漏检节点中位 `keyChars` 227 vs 288、`age` 77 vs 274。**干净口径下冷层规则被证伪**：键修复后重跑，冷层规则的增量价值仍不成立；C1/C2 单条提升完全由冷命令基线从 4.4% 降到 8.0%（以及伪冷被清除）解释，不是规则本身变好。`gap<=32 + P2 + C1` 保留 5,993 / 召回 4,842（68.5%，精确率 80.8%），对比仅放松 `gap<=48` 的 6,152 / 4,985（70.5%，81.0%），在召回与精确率两项均不占优——不得写成「冷层规则提升召回」。

实现与产物：`workbuddy/lib/g2-cold-rules.mjs`、`workbuddy/tools/g2-cold-rules-backtest.mjs`、`workbuddy/results/wb-g2-cold-rules-20270101.{json,md}`；测试 `workbuddy/test/g2-cold-rules.test.mjs` 3 项。

### 4.4 先修测量口径：`resourceKeyOfCall` 键语义（2027-01-01）

按「先路径索引、后 tombstone」的顺序，先在唯一口径源 `lib/forget-timing.js` 修正 shell 资源键：从整条命令改为「归一化命令 + 命令文本中显式文件名的路径集合（可选按 cwd 解析）」，以 `RESOURCE_KEY_DELIM` 组成单一复合键，由 `keyAliases` 拆分；剔除解释器/二进制扩展名与 `/dev/*` 伪路径，把 `/tmp/<file>` 视作真实临时文件、剥离 `$VAR/` 前缀取稳定路径后缀、扩展名表纳入 `.sql`/`.clean`/`.miora`；`keyAliases` 仅对路径键与复合键的路径部分生成 basename，不再对整条命令取最后一个 `/` 之后的伪别名（如 `"null | head"`），也不再按扩展名白名单误删合法 basename。官方 WorkBuddy transcript 无 `sourceEventSeqs` 或结构化路径字段，路径只能从 `function_call.arguments` 与 `cwd` 提取。`readCount` / `lastReferencedSeq` / `gap` 定义与 plan 前窗口不变，DSH 黄金夹具已离线重算（54 项 DSH 测试与全部移植层测试通过）。

逐节点配对对照（`workbuddy/tools/g2-key-semantics-diff.mjs`，`workbuddy/results/wb-g2-key-semantics-20270101.{md,json}`）：旧口径 5,636 个冷命令节点中 3,613 个（64.1%）在修正后变为 plan 前已引用，全部由抽取到的文件路径命中；旧「248 条命令型冷 but needed」中 **137 条（55.2%）被证实为口径伪冷**（修正后为热），仅 54 条仍冷且 needed；路径型 175 条几乎不变。结论：先前命令型漏检主要是测量问题而非策略问题；仍不接门控、不做 tombstone，先保持干净口径继续观测。

### 4.5 反向迁移抽检与 53 条残留冷 needed（逐条审计）

工具 `workbuddy/tools/g2-key-audit.mjs`，产物 `workbuddy/results/wb-g2-key-audit-20270101.{md,json}`（30 条反向迁移代表样本 + 53 条完整逐条表，凭据形态子串已脱敏）。

1. **反向迁移抽检（旧热 → 现冷）**：中间版 `3dfdf72` 的 237 条**不能笼统称为「精度修正」**——抽检与全量分类确认其中 **20 条为路径型合法 basename 被扩展名白名单误删的真实精度回退**（`.sql`/`.miora`/`.clean`/`.gitignore`/`pre-commit`/`license`/目录 `engine`/`gateway`，其中 8 条旧 `needed=true`），另 217 条为 shell 命令尾伪别名移除。修复 `keyAliases` 与路径抽取后恢复 75 条，当前残余反向迁移 **163 条，全部为 shell 命令尾伪别名（path 0、合法文件型别名 0）**；抽检 30 条未见真实文件引用丢失。
2. **54 条残留冷 needed**：按 `shape` 拆分为 `inspect-file` 39、`script-run` 8、`git-status` 4、`glob-ls` 2、`network` 1；40 条含抽取路径，14 条无可绑定路径。首次命中以 Bash 为主（48 条），Read 5、Grep 1。按当前键语义，这 54 条在 `(nodeSeq, planSeq)` 内均无对自身资源键的引用，属**真冷但被需要**，不是又一类命令键口径伪冷——它们是下一步保护策略的目标集，规模小到可逐条审查，无需再跑全局回测。

### 4.6 Tombstone 影子评估（干净口径，离线，零模型调用）

工具 `workbuddy/lib/g2-tombstone.mjs`、`workbuddy/tools/g2-tombstone-eval.mjs`；产物 `workbuddy/results/wb-g2-tombstone-20270101.{json,md}`。按 `lib/memory.js#recordForget/memoryRecall` 的真实语义评估，不构造假想机制：每次遗忘一条 tombstone、模型可见仅一行、`recoverable_refs` 上限 20（每条 ≤400 字符）、显式 `recall` 返回**审计详情与恢复指针而非被遮蔽输出本身**、`rehydrationEscalationThreshold` 默认 2。把 WorkBuddy 每次 `<cb_summary>` 视为一个影子 tombstone 批次（103 批 / 12,801 节点）：

| 评估维度 | 实测 | 判读 |
|---|---:|---|
| 批次级 rehydration incidence（≥1 needed 节点） | 102 / 103 = 99.0% | 几乎每次压缩都有后续需求 |
| 节点级 needed | 7,072 / 12,801 = 55.2% | 去重后续重引用 9,016 次（70.4/100 节点） |
| **旧输出已过期**（`(nodeSeq, planSeq)` 内有同键 `Edit`/`Write`） | **5,664 / 7,072 = 80.1%** | 结构性必然为热层（`gap != null`）；recall 旧输出无法服务当前需求 |
| 未过期 fresh needed | 1,408（19.9%），其中冷层 350、热层 1,058 | 真正可恢复集合；冷层 350 条全部未过期 |
| 每批去重资源键 p50 / p90 / max | 65 / 161 / 431（needed 键 35 / 72 / 220） | 仅 7 / 103 批全部键 ≤20，27 / 103 批 needed 键 ≤20 |
| 自动回灌反事实下升级阈值 2 / 20 触发率 | 99.0% / 85.4% | span 批粒度与默认阈值不兼容（DSH 现网只对显式 recall 计数，本行非现网升级率） |

**判定**：当前形态下**不建议在 WorkBuddy 接入 tombstone 行为**。(1) recall 只返回指针/审计详情，不能省掉重读；(2) 80.1% 的后续需求指向 plan 前已被改写的过期输出；(3) 20 条恢复指针远小于每批 65 中位键 / 35 中位 needed 键，按 gap 排序选 20 条时冷层 350 条全部出局；(4) 默认阈值 2 在自动回灌反事实下 99.0% 批次触发升级。真正可恢复的集合是 1,408 条 fresh needed（集中在其 350 条冷节点），若后续做恢复机制，应针对这部分做「当前路径指针索引」，而非全 span 内容墓碑。过期判据只计 `Edit`/`Write`（shell 改写未计，故 5,664 为下界、1,408 为上界），对复合命令键按任一路径改写即判过期，偏保守。

**结论边界**：这是独立于 DSH 的第二个宿主样本，支持「节点级 `lastReferencedSeq`/gap 具备预测力、`readCount` 单独不足、span 级判据失效」；但 `reread`/`research` 只是资源键字符串级下界，`error`/`correction` 是失败弱代理，不能据此断言「因遗忘导致任务失败」，且 WorkBuddy 自动压缩与方向层主动 forget 并非同一决策。阈值、规则与 tombstone 评估均仅观测，不接入门控、不改执行器行为。

### 4.7 冷层当前路径指针索引（针对 350 条 cold fresh needed，离线影子评估）

**数字口径对齐**：目标集 **350 条 = §4.3 / §4.6 全体冷层 fresh needed（path 175 + command 175）**；§4.5 逐条审计的 **54 条**是「旧键口径下 248 条命令型冷 needed 经键语义修复后仍冷且 needed」的残留子集，不是与 350 冲突的另一个总数（干净口径下命令型冷 needed 共 175 条，其中还包含键修复后新暴露的冷节点）。

在 §4.6 判定全 span 内容墓碑不成立后，只针对冷层 350 条「未过期且后续被需要」的节点建立**当前路径指针索引**：只保存指向当前文件状态的规范路径，不保存被遮蔽的旧输出，消费者仍须按指针重新读取/执行命令。路径唯一从 plan 前调用参数经 `lib/forget-timing.js`（`resourceKeysOfCall` / `commandPathsOf` / `canonicalPath` / `keyAliases`）抽取，预算常数取 `lib/memory.js`（`TOMBSTONE_REF_CAP=20`、`TOMBSTONE_REF_MAX_CHARS=400`）；只观测、不接门控、不改执行器。

| 指标 | 实测 | 判读 |
|---|---:|---|
| 冷层 fresh needed 目标 | 350 | §4.6 的目标集 |
| 可生成当前路径指针 | **334 / 350 = 95.4%**（path 175/175、command 159/175） | 16 条无文件级路径 |
| 每批去重指针数 p50 / p75 / p90 / max | 4 / 8 / 15 / 42 | **97 / 103 批 ≤20 条**，103 / 103 批单条 ≤400 字符 |
| 全局去重指针 / 字符数 | 658 条 / 37,020 字符（最长单条 194） | 对比对应冷层被遮蔽输出 1,125,655 字符，节省 96.7% |
| 后续需求事件命中指针 | 1,829 / 1,859 = 98.4%；334 个节点命中 ≥1 次 | 占可覆盖节点 100%——因指针是原键别名子集，属**可服务性**而非独立预测力 |
| 未覆盖 16 条形态 | python-module 8、git-status 4、glob-ls 2、network 1、dotfile 1 | 工作目录/命令级状态，非文件级资源 |
| 去重指针时间点存在率 | 绝对路径 155 / 333 = 46.5%；相对路径（按调用 `cwd` 解析）14 / 171 = 8.2%；合计 169 / 504 = 33.5%，未判定 0 条 | 相对路径补判后确认大头失效；绝对路径较前次 154/333 多 1 条，因 Git Bash `/tmp` 正确映射到本机 temp |
| 节点级可用指针覆盖率 | **218 / 350 = 62.3%**（path 170/175、command 48/175；占可生成指针的 334 条为 65.3%） | 350 条中至少 1 条指针当前存在；**分解为仅绝对路径命中 205、仅相对路径命中 1、两种均命中 12、无可用指针 132（37.7%）**，含绝对路径命中 217、含相对路径命中 13——62.3% 实为绝对路径命中在同一节点多形态冗余下的节点级投影，不得误读为「可用率过半」或相对路径恢复可用 |

存在性按类型分解（全局去重指针 504 条，时间点 `2027-01-01`）：

| 维度 | 分组（总数 / 存在率） |
|---|---|
| 指针形式 | absolute-drive 329 / 46.8%；absolute-posix 4 / 25.0%；relative 171 / 8.2% |
| 路径类型 | tmp 3 / 100.0%；system 2 / 100.0%；desktop 320 / 37.2%；workbuddy-spaces 84 / 36.9%；workbuddy-app 90 / 15.6%；other-home 2 / 0.0%；other 3 / 0.0% |
| 文件类型 | code 231 / 36.8%；documentation 104 / 45.2%；config 79 / 24.1%；evolving 34 / 5.9%；data-asset 42 / 19.0%；temporary 7 / 42.9%；other 7 / 71.4% |
| 交叉口径 | 落在 transcript 实际 cwd 项目根内 441 / 26.3%；命令文本误抽的疑似噪声相对路径 4 / 0.0%，其余 500 / 33.8% |

**相对路径 8.2% 不是 cwd 解析错误**：每条指针的 `cwd` 均取自其冷节点调用记录；但 `cd` 串联命令与历史会话会使记录 cwd 与 shell 实际工作目录不一致，故 8.2% 应理解为「按记录 cwd 解析的存在率上界」，实际可用率可能更低。

**判定（决策点，不再加观测）**：当前路径指针索引与 20 条恢复指针预算兼容（cold-only 97/103 批达标 vs 全量键仅 7/103），字符成本仅为被遮蔽输出的 3.3%；但 **样本量 ≥10 的所有路径类型与文件类型存在率均 <50%**（desktop 37.2%、workbuddy-spaces 36.9%、code 36.8%、documentation 45.2%、实际 cwd 项目根内 26.3%、相对路径 8.2%），不满足「项目内存在率 >70% 可作为 `contextForget` 后默认恢复提示」的门槛；节点级 218 条可用中 217 条依赖绝对路径、仅 1 条由相对路径贡献，仍有 132 条（37.7%）完全无可用指针。因此**判定为观测性结论、不接入行为、不再投入指针索引算法优化**：缺失源于录制时刻与评估时刻之间的文件删除/改名/搬移，属磁盘状态问题而非索引算法问题；且指针只解决「知道看哪个当前文件」，不省重读、不恢复旧输出，不得包装为 tombstone 的替代方案。使用时必须先做存在性检查；绝对路径存在率是录制时刻下界，相对路径 8.2% 是按记录 cwd 解析的上界。产物：`workbuddy/lib/g2-path-index.mjs`、`workbuddy/lib/g2-path-validity.mjs`、`workbuddy/tools/g2-path-index-eval.mjs`、`workbuddy/results/wb-g2-path-index-20270101.{json,md}`。

**结论边界**：这是独立于 DSH 的第二个宿主样本，支持「节点级 `lastReferencedSeq`/gap 具备预测力、`readCount` 单独不足、span 级判据失效」；但 `reread`/`research` 只是资源键字符串级下界，`error`/`correction` 是失败弱代理，不能据此断言「因遗忘导致任务失败」，且 WorkBuddy 自动压缩与方向层主动 forget 并非同一决策。阈值、规则、tombstone 与指针索引评估均仅观测，不接入门控、不改执行器行为。

测试：`workbuddy/test/g2-rereference.test.mjs` 5 项、`g2-cold-rules.test.mjs` 3 项、`g2-tombstone.test.mjs` 4 组（过期判据与冷热结构、重引用事件与升级阈值、批次聚合、常量对齐 `lib/memory.js`）、`g2-path-index.test.mjs` 5 组（指针抽取与 cwd 解析、冷层索引构造与命中、预算对齐、跨批次聚合、时间点存在性分类与 cwd 解析）；全部合成夹具，无真实会话内容，已加入 CI。
