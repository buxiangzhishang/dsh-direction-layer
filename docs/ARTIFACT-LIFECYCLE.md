# Artifact 生命周期与恢复（V0.5.1）

状态：**已实现并有回归测试**（2026-12-30）。本文是 `lib/memory.js` 中 artifact 状态机的规范说明，覆盖 stale 终态问题、复活路径、同 key 重 promote、重载/旧状态迁移与 GC。

## 1. 状态语义

实现沿用既有的 `status` 字段以保持向后兼容；括号内是对外语义：

| `status` | 语义 | 是否参与 `done_ready` |
|---|---|---|
| `unresolved` | **pending**：没有 hash、文件缺失/不可读，或尚未通过验证 | 是；required 且 unresolved 会阻塞 |
| `active` | **verified**：最近一次验证通过，且 hash 与验证时一致 | 是；这是唯一“已验证”状态 |
| `stale` | **invalidated**：内容/工作区变化使旧验证失效 | 是；required 且 stale 会阻塞 |
| `superseded` | 历史记录：被同 `artifact_key` 的新记录取代 | **否**，永远忽略 |
| `retracted` | 旧版遗留终态 | **否**，忽略 |

没有新增 `verified`/`pending` 字符串，是为了不破坏既有状态存储、Recall 输出和旧测试；文档中的“verified”等同 `active`。

## 2. 稳定身份：`artifact_key`

- `artifact_key`（工具参数也接受 `artifact_key`；内部兼容旧字段 `artifactKey`、`key`）是逻辑身份。
- 省略时默认等于**规范化路径**：`src\state.js` → `src/state.js`。
- 同一路径默认视为同一逻辑 artifact；若同一路径需要多个独立逻辑 artifact，必须显式给不同的 `artifact_key`。
- 旧状态在 `migrateState` 时自动补齐 `artifact_key`。

## 3. 迁移表

| 当前状态 | 事件 | 新状态 | 关键字段 / 副作用 |
|---|---|---|---|
| （无记录） | `direction_memory promote kind=artifact` 带 `hash` | `active` | 生成 `id`、`artifact_key`、`verified_at`、`verified_by` |
| （无记录） | promote 不带 `hash` | `unresolved` | `parse_status=unresolved`；阻塞 done_ready |
| `active` / `unresolved` | 写入/编辑命中该 artifact 的 `path`（`markArtifactsStale`） | `stale` | `previous_status`、`stale_at`、`stale_reason=workspace_write`、`parse_status=stale`、`stats.artifactsStale++` |
| `stale` | 再次写入/编辑命中同一 `path` | `stale` | 刷新 `stale_at`/`updated_at`；不重复增加 stale 计数；使旧回执更早失效 |
| `active` / `unresolved` | `validateArtifacts` 发现当前 hash ≠ 记录 hash | `stale` | `invalidated_by=hash_changed`、`stale_at`、`stale_reason=hash_changed`、`stats.artifactsStale++` |
| `active` / `unresolved` | `validateArtifacts` 文件缺失/不可读 | `unresolved` | `parse_status=unresolved`；阻塞 done_ready |
| `unresolved` | `validateArtifacts` 当前 hash 匹配记录 hash | `active` | `verified_at=at`、`parse_status=ok` |
| `stale` | `validateArtifacts` 当前 hash 恢复到记录 hash | `active` | `reason=revalidated_from_stale`；清空 stale 标记；`stats.artifactsRevalidated++` |
| `stale` | `validateArtifacts` 当前 hash 仍不匹配/不可读 | `stale` | `reason=stale_needs_reparse`；保持阻塞 |
| `active` / `unresolved` / `stale` | `verifyArtifact`：当前 hash + 有效硬证据（`at >= stale_at`） | `active` | 更新 `hash` 为当前内容 hash；追加 `evidence_refs`；写 `verified_at`、`revalidated_at`、`last_verification`；清空 stale 标记；`stats.artifactsRevalidated++` |
| 任意当前记录（非 superseded/retracted） | 同 `artifact_key` 再 promote | 旧记录 `superseded`；新记录 `active` 或 `unresolved` | 旧记录 `superseded_by=新 id`、`superseded_at`、`previous_status`；`stats.artifactsSuperseded++` |
| 任意 `superseded` | 超出保留上限（20 条） | 被 GC 删除 | 只删除最老的 superseded；`stats.artifactsGc++` |
| 旧状态同 key 重复记录（未标记） | `migrateState` / 重载 | 旧记录 `superseded`；最新非 superseded 记录保留 | `superseded_by=最新记录 id`；旧 stale/active 不再阻塞 |

> 注：`validateArtifacts` 的“hash 恢复”路径只适用于旧证据仍适用的场景——文件内容回到了当初验证过的 hash。若内容已变成新版本，必须走 `verifyArtifact`（更新 hash 并附新回执）或同 key 重新 promote。

## 4. 三条恢复路径

### 4.1 同一记录复活：`direction_memory action="verify"`

```json
{
  "action": "verify",
  "path": "src/state.js",
  "evidence_refs": ["call:<写入之后新产生的检查 callId>"]
}
```

也可以是 `artifact_id` 或 `artifact_key` 定位。Host 侧：

1. 定位当前（非 superseded）artifact；
2. **Host 读取实际文件并计算 SHA-256**，不信任模型传入的 hash；
3. 要求至少一条有效硬证据（`pwsh`/`bash` 等成功执行，或 Host 认可的 hard 结果）；
4. 若 artifact 处于 stale，要求至少一条有效证据的 `at >= artifact.stale_at`（即回执晚于最近一次写入）；
5. 通过后更新 hash 为当前内容 hash、状态转为 `active`，追加证据引用；
6. 返回 `stale → active`；若高风险（`riskTier=high`），模型自动验证默认拒绝，只有用户 actor 或 `allowHighRiskAutoPromote=true` 允许。

对应的纯函数是 `verifyArtifact(state, { artifactId, artifactKey, hash, evidenceRefs, at, actor, config, reason })`；拒绝原因包括 `artifact_not_found`、`missing_current_hash`、`evidence_not_found`、`evidence_failed`、`nonzero_exit_code`、`evidence_missing_hash`、`not_hard_evidence`、`stale_evidence`、`high_risk_requires_user_confirmation`。

### 4.2 同 key 重新 promote（自然恢复路径）

```json
{
  "action": "promote",
  "kind": "artifact",
  "path": "src/state.js",
  "hash": "<新内容 hash>",
  "evidence_refs": ["call:<新检查>"]
}
```

旧记录（同 `artifact_key` 且非 superseded/retracted）立即变为 `superseded`，新记录写入；旧 stale 不再参与 `done_ready`。这是模型改文件、重新跑检查后最直接的恢复方式。

### 4.3 内容恢复：`validateArtifacts` 自动复活

若文件被改回此前验证过的内容（当前 hash == 记录 hash），`validateArtifacts` 会把 stale 记录转回 `active`；旧证据仍对应该内容。`direction_complete` 与 `performForget` 都会触发惰性校验。

## 5. `done_ready` 评估规则

- 仅评估**每个 `artifact_key` 的最新非 superseded 记录**（`currentArtifacts(memory)`）；
- `superseded`/`retracted` 永远不计入阻塞；
- 当前记录 `required !== false` 且 `status`/`parse_status` 为 `stale` 或 `unresolved` → `stale_required_artifacts`；
- 因此：编辑文件 → stale 会阻塞；`verify` 成功或同 key 重 promote 后恢复；旧记录不会永久挡路。
- `renderCanonicalBrief`、`renderMemorySummary`、`memoryRecall` 的计数/展示也按当前记录口径；`superseded` 单独计数，不当作 active。

## 6. 重载、崩溃中间态与 GC

- `migrateState` 在每次加载/操作时：
  - 补齐缺失的 `artifact_key`；
  - 对同 key 的遗留重复记录，把非最新的记录标为 `superseded`（最新非 superseded 记录胜出）；
  - 清理超过 20 条的 superseded 记录（`MAX_SUPERSEDED_ARTIFACTS = 20`）。
- 因此：
  - 崩溃/重载后只留下 stale 记录：状态保留，可用新回执 `verify` 或重 promote 恢复；
  - 旧版留下“旧 stale + 新 active”重复记录：迁移自动把旧记录 supersede，不再永久阻塞；
  - 重载 JSON 后证据账本与 `stale_at` 保留，回执新鲜度仍可校验。
- `superseded` 记录保留用于 lineage/审计（`superseded_by`、`superseded_at`），但最多 20 条；更早的被 GC。`evidenceLedger` 另有 200 条上限、tombstone 100 条上限。

## 7. 回归测试（`node test/run.mjs`，389 checks）

其中与 artifact 相关的新增 12 项，覆盖用户要求的三类及 GC：

1. **① 新回执复活**：promote→active→写入→stale→旧回执被拒（`stale_evidence`）→新硬证据→`verifyArtifact`→active→`done_ready` 通过；另覆盖“内容恢复 hash → `validateArtifacts` 自动复活”。
2. **② 重 promote supersede**：promote→写入→stale→同 key 再 promote→旧 `superseded`、新 `active`→`done_ready` 通过；且 `currentArtifacts` 只保留最新记录。
3. **③ 崩溃/重载恢复**：重载后 stale 记录可用新回执复活；旧版同 key 重复（旧 stale 未标 superseded + 新 active）经 `migrateState` 自动修复，旧记录不再阻塞。
4. **工具级**：真实 `direction_memory` 调用链：promote artifact → 写入事件使 stale → `direction_complete` 被 `stale_required_artifacts` 阻塞 → Host 计算当前 hash + 新 `call` 证据执行 `verify` → 状态 `stale → active` → 完成通过。
5. **GC**：同 key 连续 promote 24 次，superseded 记录保持 ≤20 条、`stats.artifactsGc > 0`，当前记录仍是最新 hash 且 `done_ready` 通过。

## 8. 尚未覆盖 / 后续

- **`stale_facts` 仍未补复活路径**：本次只修 artifact；事实的 stale 恢复留待后续（正常 promote 路径中事实引用 evidence id 而非 artifact id，触发面较小，但状态机仍不完整）。
- **回执仍是“时间 + 当前文件 hash”的最小实现**：还不是 H1/P1 任务规格里的完整 `receipt`（`spec_id`、`command`、`stdout_hash`、`workspace_hash`、`tool_version`、`idempotency_key`）；完整回执与验收规格门禁属于后续工作。
- **`read`/`grep` 仍是 `HARD_TOOLS`**：它们可作为 provenance，但不应单独满足验收项；门禁分级改造尚未实施。
- `superseded` GC 只清理 artifact，不清理 session 原始日志、插件审计/usage JSONL；存储保留策略仍未实现。
- H1/P1 长程任务与判分器尚未构建，见 [H1-P1-long-horizon-task-spec.md](H1-P1-long-horizon-task-spec.md)。
