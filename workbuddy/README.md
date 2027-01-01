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

部署事实（2026-12 文档 + 本机实测）：桌面端 agent 运行 CodeBuddy Code，hook 配置在 `~/.workbuddy/settings.json` 的 `hooks` 键（项目级 `.workbuddy/settings.json`）；入参含 `session_id` / `transcript_path` / `cwd` / `hook_event_name`，**不含 token 用量**；hook 命令在 Windows 经 Git Bash 执行，插件内可用 `${CODEBUDDY_PLUGIN_ROOT}`。本机 `~/.workbuddy/settings.json` 当前**没有** `hooks` 键，本轮也**没有**改动它。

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

## 2. 层 A：WorkBuddy hooks 插件（已实现并测试，未写入本机设置）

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

### 2.3 接入 WorkBuddy（二选一，均未在本机执行）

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

### 4.1 真实结果（2027-01-01，本机 101 次压缩 / 12,619 个有键被压缩节点；键语义修正后重跑）

| 结果标签 | 数量 | 占比 |
|---|---:|---:|
| 重读 reread | 5,833 | 46.2% |
| 重查 research | 557 | 4.4% |
| 改写 rewrite | 5,164 | 40.9% |
| 再指向 repoint | 6,765 | 53.6% |
| 需要 needed = reuse ∨ repoint | 6,765 | 53.6% |
| 出错 error（incomplete 命中键） | 675 | 5.3% |
| 用户纠正 correction | 796 | 6.3% |

压缩前节点级信号对「压缩后是否需要」的预测力（AUC，统一为「越热/越近 → 越可能需要」，>0.5 为有区分度）：

| 信号 | AUC (needed) | AUC (reuse) | 判读 |
|---|---:|---:|---|
| `recencyGap = -gap`（`lastReferencedSeq` 越近越好） | **0.818** | 0.782 | 强预测力；`gap<=8` 保留 26.8% 节点，精确率 83.0%（1.55× 基线）、召回 41.6% |
| `prePlanReferenced`（是否被引用过） | 0.688 | 0.663 | 有区分度，但粗于 gap |
| `recencyAge = -age` | 0.589 | 0.577 | 弱 |
| `readCount` | **0.458** | 0.473 | 无区分度；阈值 `readCount>=4..30` 提升倍数 0.93–0.99× |

**跨度级对照（约束 4 的直接检验）**：跨度级 `lastReferencedGap` 只有 8 个取值、`readMax` 46 个，以「该压缩事件 neededRate ≥ 50%」为标签，跨度级 AUC 分别为 0.406 与 0.637（无稳定区分度）；节点级 `recencyGap` 为 0.818。免费模型子集（4 个 `*-flash-free`，7,578 节点，needed 54.1%）复现同一方向：`recencyGap` 0.828、`readCount` 0.441。

**曝光匹配对照**：节点之后同窗口 ≥4 次工具调用时，被压缩节点 needed 54.6%（n=12,382），压缩后新产生并保留的节点 needed 77.9%（n=12,082）。

### 4.2 按资源键类型拆分（诊断，报告 §5）

拆分仅用于诊断，不改变 `lib/forget-timing.js` 定义：`path` = 原工具为 Read/Edit/Grep/Write 等、`resourceKeyOfCall` 返回文件路径；`command` = 原工具为 Bash/PowerShell，返回「归一化命令 + 命令内显式文件路径」的复合键（§4.4）。

| 类型 | 节点 | needed | neededRate | 冷但被需要 | 占该组 needed | AUC(readCount) | AUC(recencyGap) | AUC(prePlanReferenced) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| path | 5,648 | 3,503 | 62.0% | 171 | 4.9% | 0.407 | 0.726 | 0.550 |
| command | 6,971 | 3,262 | 46.8% | 172 | 5.3% | 0.494 | 0.870 | 0.768 |

修正键语义后，两组 `neededRate` 差距从 50.6pp 收窄至 15.2pp，命令型冷但被需要占比从 29.6% 降至 5.3%——证实旧口径下命令型的高漏检主要是键定义造成的测量伪影。组内 `gap` 仍单调有效；`readCount` 在两组均无区分度。冷节点明细见 `workbuddy/results/wb-g2-cold-needed-20270101.{md,csv,json}`（导出层已脱敏凭据形态子串）。

### 4.3 漏检规则设计（path / command 分离，影子回测）

键语义修正后，2,844 个冷节点（`gap == null`）中 343 个压缩后仍被需要（基线 12.1%）。两类补充保留判据（**核心信号仍唯一来自 `lib/forget-timing.js`**，仅新增纯 plan 前节点局部特征；离线影子回测，未接入门控）：

| 规则 | 类型 | 判据（仅冷层生效） | 保留冷节点 | 召回冷 needed | 精确率 | 组内提升 |
|---|---|---|---:|---:|---:|---:|
| P1 | path | `age<=50 & readCount<=2` | 76 / 492 | 58（33.9%） | 76.3% | 2.20×（冷路径基线 34.8%） |
| P2 | path | `age<=200 & readCount<=2` | 151 / 492 | 98（57.3%） | 64.9% | 1.87× |
| C1 | command | `keyChars<=150 & age<=200 & mentionsCodeOrMemory` | 95 / 2,352 | 25（14.5%） | 26.3% | 3.60×（冷命令基线 7.3%） |
| C2 | command | `age<=100 & readCount<=2` | 322 / 2,352 | 81（47.1%） | 25.2% | 3.44× |

机制：冷路径漏检节点中位 `age` 100 vs 未需要 254、中位 `readCount` 2 vs 10（近期新建/改写但尚未被显式引用的文件）；冷命令漏检节点中位 `keyChars` 240.5 vs 295.5、`age` 77 vs 273。**诚实判读**：组合策略 `gap<=32 + P2 + C1` 保留 5,737 / 召回 4,595（67.9%，精确率 80.1%），与仅放松 `gap<=48` 的 5,864 / 4,715（69.7%，80.4%）基本持平且略差——冷层规则不占优，价值仅在分型可解释性，不能写成「冷层规则提升召回」。

实现与产物：`workbuddy/lib/g2-cold-rules.mjs`、`workbuddy/tools/g2-cold-rules-backtest.mjs`、`workbuddy/results/wb-g2-cold-rules-20270101.{json,md}`；测试 `workbuddy/test/g2-cold-rules.test.mjs` 3 项。

### 4.4 先修测量口径：`resourceKeyOfCall` 键语义（2027-01-01）

按「先路径索引、后 tombstone」的顺序，先在唯一口径源 `lib/forget-timing.js` 修正 shell 资源键：从整条命令改为「归一化命令 + 命令文本中显式文件名的路径集合（可选按 cwd 解析）」，以 `RESOURCE_KEY_DELIM` 组成单一复合键，由 `keyAliases` 拆分；剔除解释器/二进制扩展名与 `/dev/*` 伪路径，并收紧 basename 别名（旧实现对长命令取最后一个 `/` 之后，会产出 `"null | head"` 一类伪别名）。官方 WorkBuddy transcript 无 `sourceEventSeqs` 或结构化路径字段，路径只能从 `function_call.arguments` 与 `cwd` 提取。`readCount` / `lastReferencedSeq` / `gap` 定义与 plan 前窗口不变，DSH 黄金夹具已离线重算（54 项 DSH 测试与全部移植层测试通过）。

逐节点配对对照（`workbuddy/tools/g2-key-semantics-diff.mjs`，`workbuddy/results/wb-g2-key-semantics-20270101.{md,json}`）：旧口径 5,584 个冷命令节点中 3,449 个（61.8%）在修正后变为 plan 前已引用，全部由抽取到的文件路径命中；旧「244 条命令型冷 but needed」中 **128 条（52.5%）被证实为口径伪冷**（修正后为热），116 条仍冷，其中仅 53 条仍为 needed；路径型 173 条几乎不变（170 条仍冷且 needed）。结论：先前命令型漏检主要是测量问题而非策略问题；仍不接门控、不做 tombstone，先保持干净口径继续观测。

**结论边界**：这是独立于 DSH 的第二个宿主样本，支持「节点级 `lastReferencedSeq`/gap 具备预测力、`readCount` 单独不足、span 级判据失效」；但 `reread`/`research` 只是资源键字符串级下界，`error`/`correction` 是失败弱代理，不能据此断言「因遗忘导致任务失败」，且 WorkBuddy 自动压缩与方向层主动 forget 并非同一决策。阈值与规则标定仅观测，不接入门控。

测试：`workbuddy/test/g2-rereference.test.mjs` 5 项（预计划信号与 `lib/forget-timing.js` 逐项一致且无未来泄漏、horizon 边界、标签语义、AUC 方向与 ties、阈值精确率/召回率）与 `g2-cold-rules.test.mjs` 3 项（冷层边界、类型判定、组合策略精确计数）；全部合成夹具，无真实会话内容，已加入 CI。
