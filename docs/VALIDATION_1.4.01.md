# Mingshen Harness 1.4.01 验证记录 / Validation Record

记录日期：2026-12-12（Asia/Shanghai）。对象：**1.4.01 源码实验候选**。本记录保留各轮定向源码检查与本地试用打包历史；最新修复及实验构建以末尾条目为准。历史哈希和“尚未执行”描述对应其记录阶段，不代表最新源码已安装或全部验收。

## 失败原因 / Root cause

模型请求最终失败时，运行时写入终态 `model_retry` 活动。生产结算观察器把任何看似工具的活动都当成真实副作用候选；由于 `model_retry` 没有工具调用与结果证据，运行被标记为：

```text
Settlement cannot advance past tools: Tool activity exists without durable call and result evidence: model_retry
```

未完成 settlement 又使 `isSessionBusy()` 持续为真，因此编辑、重试原消息和新发送均被 `RUN_SETTLEMENT_INCOMPLETE` 拒绝，即使对话界面已经显示失败。

## 修复实现 / Implementation

- `production-run-settlement-effect-observer.ts` 仅将两种完整内部回执视为非工具副作用：形状严格匹配的 `<runId>:retry:<序号>` `model_retry` 活动；以及同一文件工具 ID 下先出现“准备编辑/删除”的 running 活动、再出现固定“未完成工具请求已丢弃”失败终态的成对轨迹。后一种还必须没有持久工具调用或派发记录，且准备活动、文件变更摘要、标题、时间和终态字段完整匹配。畸形或孤立活动、存在真实调用/结果/派发的记录仍按原规则阻断。
- `run-settlement-recovery-service.ts` 只对 Runtime 终态为 `failed`、旧阻塞原因仅包含允许的内部活动名（自动重试与文件变更工具）的记录尝试恢复；恢复前重新运行 `verifyEffectDomains()`，由当前生产观察器重验活动形状和全部持久副作用域。若仍存在真实未知副作用，保留 `needs_reconciliation`。
- 自动恢复只解除错误的历史账本阻塞并冻结失败终态，不重放消息，不删除或重写正文、附件和运行记录。
- Runtime Governance 集成测试先流出部分 `write_file` 参数、触发自动重试耗尽，再覆盖失败后按原文重试、再次失败后编辑重发、以及继续发送新消息，确认部分工具请求未写入历史且每次失败结算后会话均可恢复。

## 启动首帧修复 / Startup first-paint fix

用户报告安装 1.4.00 后首次进入主界面黑屏，关闭并再次启动后恢复。原启动流程在启动展示层结束和主窗口显示之间缺少“Renderer 已实际绘制”的联合确认；主窗口即使已被系统报告为显示，也可能尚未提交第一帧。启动展示层的全局寿命到期还会直接关闭展示层，而后备显示路径只确认原生窗口可见，不能证明内容已经绘制。

本轮把首帧门改为：

- 主窗口显示请求和启动展示层撤除分离。主进程先请求原生显示，但启动层继续覆盖主窗口。
- Renderer 在 React 提交后等待两个连续动画帧，通过专用 preload 单向通道报告首帧已提交；第一帧证明发生绘制，第二帧等待布局收敛。
- 只有“窗口请求已发出、原生 `isVisible() && !isMinimized()` 已确认、Renderer 双帧确认已收到”同时成立，才撤下启动层并放行依赖可见性的协议计时。
- 4 秒后备入口只重复请求把主窗口显示在启动层后方，不撤下启动层；8 秒展示上限只记录诊断并请求安全显示，仍等待首帧确认。文档重载、渲染进程重建或窗口替换会清除旧确认。
- 非关键 Magpie 上下文同步和工作区 Agent 配置发现移到首次绘制之后。单个启动数据读取设置 30 秒上限，超时进入可重试错误界面并清理计时器，避免无限空白加载。

这只是首帧与启动任务链路的源码修复。用户所述“1.4.00 安装后首次黑屏、重启恢复”的确切现场没有在本轮重新执行原始 1.4.00 安装器，仍需在最终 1.4.01 `run-experimental.cmd` 自然构建上验证启动层、首帧和主窗口顺序。

## 缓存前缀实现与文档同步 / Cache-prefix implementation and documentation

本轮缓存优化不是只改文档。主聊天请求链路已接入以下缓存前缀保护；未改数据库 schema 或发布制品：

- `plugin-prompt-declaration.ts` 对省略的 `position` 使用兼容默认 `"before"`，对应单元测试也要求默认值为 `before`。
- `BeforeModelRequest` 插件文本、动态运行引导、团队 leader、Token Saver 和实时 Goal 不再拼入稳定 System Prompt，而是作为普通 user wire context 进入真实消息锚点。
- 通用 `BeforeModelRequestHook` 的旧裸字符串和 `systemContext` 兼容返回值也不再拼接 System Prompt；两者都会被规范化成普通 user tail context，并通过同一 wire ledger 在重试、工具轮和兼容后续轮中保持追加式投影。
- `ModelWireContextLedger` 的 `stage()` 只生成投影，只有实际请求开始后的 `commit()` 才保留已发送内容；后续工具轮次和同一缓存作用域中的后续用户轮次按真实消息锚点重放，保持追加式请求。成功压缩、编辑重写历史、删除会话以及供应商／端点／协议／Key／模型／缓存用途作用域变化都会弃用旧覆盖层，且临时内容不写回 SQLite 会话历史。
- 每个用户运行使用独立 `GatewayTurnState`；同一运行中的工具轮和传输重试复用首个有效 `x-codex-turn-state`，不同运行不复用，关闭 affinity 时不发送并清空旧状态。该值不进入日志、快照、usage 或数据库。
- `prompt_cache_key` 使用 v2 域，包含供应商、规范化端点、协议、实际 Key ID、该 Key 所用 secret 的 SHA-256 指纹、模型、缓存配置、用途和会话；同一 Key ID 下替换 secret 会轮换缓存域，原始 secret 不进入键、诊断或数据库。网关 `session_id` 只在显式开启且存在单一真实会话时生成稳定不透明值。
- 压缩预算和 Token Saver 的 before/after 估算使用同一个已提交 ledger；推测性估算只预览、不提交。中英文使用手册、插件说明、供应商缓存说明和更新日志现在都明确：省略 `position` 保持兼容默认 `before`，内容是普通、不可信 user wire 上下文；显式 `after` 可把动态文本放到请求尾部。稳定 System Prompt、粘性路由、批处理独立 Key 与约 3,000–4,000 tokens 的 `cache_read` 排查方法均有操作说明。

本轮没有发起付费供应商请求，也没有测量缓存命中率或账单变化。文档中的“稳定前缀”只表示客户端避免主动改写，不保证供应商缓存仍在有效期内、仍路由到同一节点或一定命中。

缓存与请求上下文定向回归共 **6 个测试文件、308/308 通过**，覆盖 cache-prefix runtime、context compaction、Token Saver、prompt caching、cache transport 和 model request context；`cache-diagnostics` 的消息原子前缀与历史改写负例另为 **23/23**，`GatewayTurnState` 专项另为 **20/20**，重试与“实际解析凭据绑定”另为 **2 个文件、80/80**，插件声明与 Hook 兼容另为 **2 个文件、80/80**。同一 Key ID 下轮换 secret 时，缓存键和网关 affinity 均必须变化；测试夹具也使用与生产一致的实际 secret 指纹作用域。完整 `pnpm typecheck`、受影响文件 Biome 与 `git diff --check` 通过。

## 已执行检查 / Checks performed

### Runtime Governance

```powershell
pnpm exec vitest run apps/desktop/src/main/chat/runtime-governance.integration.test.ts
```

结果：本文件在最新定向套件中通过。集成用例确认：

- 模型请求终止失败后，结算进入 `queue_settled`、`settled`，意图终态为 `failed`。
- `isSessionBusy()` 返回 false。
- 按原文重试能够成功完成。
- 后续再次失败后，编辑消息可以成功完成；随后新消息也能成功完成。

### 结算与重试定向套件

```powershell
pnpm exec vitest run apps/desktop/src/main/chat/runtime-governance.integration.test.ts apps/desktop/src/main/settlement/production-run-settlement-effect-observer.test.ts apps/desktop/src/main/settlement/run-settlement-recovery-service.test.ts apps/desktop/src/main/settlement/run-settlement-recovery.integration.test.ts apps/desktop/src/main/chat/model-retry-runtime.test.ts
```

结果：**5 个文件、81/81 通过**（2026-12-07 最新运行）。

覆盖证据：

- 形状合法的 `model_retry` 活动及部分文件工具请求的完整“准备 → 明确丢弃”序列没有形成工具阻塞；缺少一端、字段缺失、ID/标题/kind/状态不匹配或关联持久工具调用的记录仍阻塞。
- 孤立真实工具活动的既有负例继续通过，真实副作用检查未放宽。
- legacy `model_retry` 与部分文件工具丢弃轨迹在关闭并重开隔离 SQLite 数据库后，经 durable effects 重验恢复；同样的旧阻塞文案下仍存在未结算真实工具调用时继续阻塞。
- 同一旧文案下仍存在未结算真实工具活动时继续阻塞。
- 失败对话的原文重试、编辑重发与新发送均能完成。

### 静态与脚本检查

```powershell
pnpm exec biome check apps/desktop/src/main/settlement/production-run-settlement-effect-observer.ts apps/desktop/src/main/settlement/production-run-settlement-effect-observer.test.ts apps/desktop/src/main/settlement/run-settlement-recovery-service.ts apps/desktop/src/main/settlement/run-settlement-recovery.integration.test.ts apps/desktop/src/main/chat/runtime-governance.integration.test.ts
git diff --check
```

结果：Biome 检查和 `git diff --check` 通过；完整类型检查通过。版本审计 `node scripts/check-release-version.cjs` 通过，版本门测试 **29/29** 通过。

### 启动首帧定向检查 / Startup first-paint checks

```powershell
pnpm exec vitest run apps/desktop/src/main/desktop/startup-presentation.test.ts apps/desktop/src/main/desktop/startup-reveal-gate.test.ts apps/desktop/src/renderer/src/lib/startup-progress.test.ts apps/desktop/src/renderer/src/lib/startup-renderer-paint.test.ts apps/desktop/src/preload/index.test.ts
pnpm typecheck
```

结果：**5 个测试文件、64/64 通过；`pnpm typecheck` 通过**。覆盖启动展示层寿命到期不盲拆、安全显示门、4 秒后备不改写首帧条件、文档重载清除旧确认、Renderer 两帧后报告、启动任务超时转为错误以及 preload 通道绑定。

## 明确未完成 / Explicitly not yet proven

- 启动首帧当前只有单元与集成夹具证据；尚未在最终源码冻结后自然构建的 Electron 中复现首次黑屏路径和观察真实首帧顺序。
- 尚未在最终冻结源码的 Electron 应用中执行真实“失败 → 重试 → 编辑 → 新发送”故障注入，也未核对 UI 是否出现重复消息或刷新回滚。
- 尚未验证 1.4.00 真实用户数据库中的 legacy 记录恢复；当前证据是关闭重开的隔离临时数据库集成测试。
- 尚未重新执行完整仓库 Vitest 与 Lint；本地试用打包所需的 13,895 项资源预检和生产构建已完成。`run-experimental.cmd` 自然启动仍待检查。
- 尚未在长对话、大仓库、多 SubAgent 和常驻背景组合下测量帧间隔、长任务响应或内存。
- 1.4.01 本地试用安装器、更新 ZIP 与独立 Magpie ZIP 已生成；未上传或创建 Release，没有 1.4.01 发布 SQL，也未执行 Supabase。

---

Recorded 2026-12-09, with the cache-optimization update appended on 2026-12-08 (Asia/Shanghai), for the **1.4.01 source experimental candidate**. This record includes focused source checks and the local-trial production packaging result; it is not desktop acceptance, extreme-load performance evidence or release-environment verification.

## Root cause

A terminal model failure writes final `model_retry` activity. If the stream also emitted partial file-tool arguments, it wrote a running preparation activity followed by an explicit “incomplete tool request discarded” activity. The production settlement observer treated both synthetic UI traces as durable side-effect candidates despite there being no executable tool call, blocking settlement. The incomplete settlement kept `isSessionBusy()` true, so `chat:rewrite` and new sends failed with `RUN_SETTLEMENT_INCOMPLETE` even though the UI already showed failure.

## Implementation

- The observer recognizes only exact internal receipt shapes: the run-scoped retry receipt, and a complete preparation-to-discard sequence for partial file mutation with no durable call or dispatch receipt. Missing/malformed pairs, unrelated same-name activities and any linked durable tool call still require normal call/result evidence.
- Legacy recovery is gated on a terminal `failed` Runtime, a blocker containing only allow-listed internal activity names, and fresh `verifyEffectDomains()` evidence under the current observer. Unresolved real effects remain in `needs_reconciliation`.
- Recovery clears only the incorrect historical bookkeeping lock and preserves failed terminal intent; it does not replay, delete or rewrite the message, attachments or run.
- Runtime Governance covers retrying the original text, another failed request followed by edit-and-resend, and then a fresh message; every failed run settles without leaving the session locked.

## Startup first-paint fix

The user reported a black main window on first launch after installing 1.4.00, clearing after exit and restart. The previous sequence did not jointly prove that the renderer had committed a frame before removing the startup layer. The presentation lifetime also closed the splash at its global bound, while the fallback path only proved native visibility rather than painted content.

The revised gate keeps splash dismissal separate from the native show request. The renderer waits for two committed animation frames and reports through a dedicated one-way preload channel. The main process reveals the window only after the show request, native `isVisible() && !isMinimized()` confirmation and renderer paint acknowledgement all succeed. The four-second fallback only asks to place the window behind the splash; the eight-second bound records a diagnostic and requests a safe show without bypassing paint gating. Reloads, renderer replacement and window replacement invalidate old paint acknowledgements. Non-critical Magpie synchronization and workspace Agent discovery now run after first paint, and each startup data task has a 30-second timeout that produces a retryable error instead of an indefinite blank loader.

This is source evidence, not a reinstall of the historical 1.4.00 build. The exact first-install black-screen report must still be exercised on a naturally built final 1.4.01 `run-experimental.cmd` application while recording splash, first-frame and window ordering.

## Cache-prefix implementation and documentation

This pass is not documentation-only. The main chat request path now includes the cache-prefix protections described below; the database schema and release artifacts are unchanged:

- The plugin parser keeps the compatibility default `"before"` for an omitted `position`, and its unit test requires that default.
- Plugin `BeforeModelRequest` text, changing runtime guidance, team leaders, Token Saver guidance and the live Goal are no longer added to the stable System Prompt; they enter as ordinary user wire context at a real message anchor.
- Legacy bare-string and `systemContext` values from the generic `BeforeModelRequestHook` are also normalized to ordinary user tail context. They use the same wire ledger and append-only projection across retries, tool rounds and compatible later turns; neither can rewrite the stable System Prompt.
- `ModelWireContextLedger.stage()` only projects a candidate request, and only `commit()` retains content after a real request starts. Later tool rounds and later user turns in the same cache scope replay earlier temporary entries around durable-message anchors so requests remain append-only. Successful compaction, history rewriting, session deletion and provider/endpoint/protocol/key/model/cache-purpose scope changes discard the old overlay. Temporary entries are never written back to SQLite conversation history.
- Each user run has its own `GatewayTurnState`. Tool rounds and transport retries in that run reuse the first valid `x-codex-turn-state`; separate runs do not reuse it, and disabling affinity sends and retains no old state. The value is not written to logs, snapshots, usage or the database.
- `prompt_cache_key` uses a v2 domain containing provider, normalized endpoint, protocol, actual Key ID, a SHA-256 fingerprint of the secret used with that key, model, cache settings, purpose and conversation. Replacing the secret under the same key ID rotates the cache domain; the raw secret never enters the key, diagnostics or database. Gateway `session_id` is generated only after explicit opt-in and only when the messages identify one real conversation.
- Context-compaction budgets and Token Saver before/after estimates use the same committed ledger; speculative estimates project without committing. Both user guides, plugin documentation, provider caching notes and changelogs now state that omitted `position` keeps the compatibility default `before` as ordinary untrusted user wire context; explicit `after` can place dynamic text at the request tail. They also document the stable System Prompt, sticky routing, separate batch API keys and the `cache_read` stuck-around-3,000–4,000-token investigation sequence.

The focused cache and request-context suite passes **308/308 tests across six files**, covering cache-prefix runtime, context compaction, Token Saver, prompt caching, cache transport and model request context. The `cache-diagnostics` atom-prefix and history-rewrite negatives pass **23/23**; `GatewayTurnState` passes **20/20** in its own focused file; retry and resolved-credential binding pass **80/80 across two files**; plugin declaration and hook compatibility pass a separate **80/80 across two files**. Changing the secret under an unchanged key ID must rotate both the prompt-cache key and gateway affinity, and fixtures now use the same resolved-secret scope as production. Full `pnpm typecheck`, Biome on affected files and `git diff --check` pass.

No paid-provider request was made and no hit rate or billing change was measured. “Stable prefix” here means that the client avoids deliberate rewrites; it does not guarantee that server cache remains valid, uses the same route or produces a hit.

## Executed checks

- Five focused settlement/retry files: **81/81 passed** (latest run on 2026-12-07).
- Startup first-paint files: **64/64 passed**.
- Version gate tests: **29/29 passed**; release identity audit passed for 1.4.01.
- Cache/request-context files: **308/308 passed across six files** (2026-12-08).
- Cache-diagnostics atom-prefix and history-rewrite negatives: **23/23 passed** (2026-12-08).
- Gateway turn-state: **20/20 passed**; retry and resolved-credential binding: **80/80 passed across two files**.
- Full `pnpm typecheck`: passed.
- Biome on the affected settlement and governance files: passed.
- `git diff --check`: passed.
- Five focused startup first-paint files: **64/64 passed**.
- `pnpm typecheck`: passed.
- Biome on affected files: passed.
- Scoped `git diff --check`: passed at the time of that check.

The tests prove recovery after a partially streamed `write_file` is discarded, original-message retry, edit-and-resend, subsequent new-message success, exact synthetic retry/discard shapes, continued blocking for malformed or orphan activities and unresolved calls, legacy recovery after database close/reopen, and the unresolved-real-effect negative path.

## 2026-12-09 plan-claim / settlement deadlock follow-up

The user's exported log showed a second lock path: an expired plan claim, an uncertain command result, repeated `PLAN_CLAIM_CONFLICT`, rejection of the uncertain call by settlement, and finally `RUN_SETTLEMENT_INCOMPLETE` for a new send. The log did not contain an accepted `recovery_decision` for that session/run.

Source changes in this follow-up:

- A failed claim heartbeat now records the exact claim ID and current claim version as an uncertain execution effect.
- Recovery discovery includes stale or cancellation-requested claims owned by the current run, parent/child canonical sessions are de-duplicated, and an expired claim owned by the current run may be released only after successful read evidence, explicit user confirmation, CAS rechecks, and verification that no command, tool, cleanup, writer lease, or other workspace task is active. The unfinished step returns to `pending` and is never marked completed.
- Settlement recovery decisions are matched across runs in the same session. The target old run must be explicitly named in `affectedRunIds`, while the existing strict checks for resolver call ID, question ID, answer time, evidence IDs, `choice=continue`, `result=released`, and exact affected call IDs remain in force. A decision that names another run continues to fail closed.
- Temporary debug console output from heartbeat recovery was removed.

Executed checks:

```text
5 focused recovery/settlement files, invoked one file at a time: 126/126 passed
pnpm typecheck: passed
Biome on five affected source/test files: passed
git diff --check: passed
```

The first combined run exposed a fixture assertion that counted an unrelated, still-active resolver run as incomplete work for the recovered old run. The assertion now checks that the old run itself is no longer incomplete; the resolver's independent settlement remains intact. A separate new runtime-governance fixture also had a prompt directory rooted one level too high; it now points to `apps/desktop/resources/prompts`, allowing the test to exercise the model request and the recovery flow rather than failing during prompt loading.

The rerun was sequential, one test file per Vitest invocation:

```text
runtime-governance.integration.test.ts: 36/36
plan-claim-recovery-runtime.test.ts: 47/47
production-run-settlement-effect-observer.test.ts: 30/30
run-settlement-recovery.integration.test.ts: 5/5
run-settlement-recovery-service.test.ts: 8/8
total: 126/126
```

This is source and isolated-integration evidence only. No 1.4.01 installer, update ZIP, Magpie ZIP, Release or SQL was regenerated in this follow-up. Real Electron fault injection against the exported user log, clean install/upgrade, and extreme-load performance remain outstanding.

## Not yet proven

- Startup first-paint coverage is currently limited to unit/integration fixtures; the reported first-install black screen and real frame ordering have not yet been reproduced in a naturally built final Electron app.
- No final-source Electron fault injection verifies the visible failure → edit → new-send flow or guards against duplicate messages and rollback flicker.
- No real 1.4.00 user database has been exercised; legacy recovery evidence comes from an isolated temporary database.
- Full repository Vitest and lint remain pending. The local package resource preflight (13,895 resources) and production build completed through `package-win.cmd`; a natural `run-experimental.cmd` launch remains pending.
- Extreme long-history, large-repository, concurrent-SubAgent and persistent-background performance remains unmeasured.
- The 1.4.01 local-trial installer, update ZIP and Magpie ZIP are generated; none is uploaded or released, no release SQL is created, and no Supabase action is performed.

## 2026-12-09 recovery-lock follow-up

The supplied `MingshenHarness-1.4.00-logs-2026-12-09T10-36-58-447Z.json` was reviewed together with the attached screenshot. The log proves the stale plan-claim chain (`PLAN_CLAIM_CONFLICT` -> uncertain command effect -> incomplete settlement -> `RUN_SETTLEMENT_INCOMPLETE`); it does not contain a successful `recovery_decision` or the literal “no recoverable record” response. That response is therefore treated as a recovery-query false negative, not as evidence that the durable record never existed.

This follow-up closes a separate completion-recovery gap exposed by the same lock family:

- Recovery candidates now include only authoritative `primary`/`resume` Goal links; `subagent` links are ignored.
- Completed runs restore mandatory `response_only` evidence from the latest persisted assistant-message Runtime event, and only if the corresponding assistant message still exists in the session.
- Only missing `manual_confirmation` evidence creates `MANUAL_EVIDENCE_PENDING`; failed, interrupted and policy-blocked runs proceed directly to their terminal completion decision instead of being incorrectly deferred for manual evidence.
- Projection queries use the same authoritative relation filter and targeted recovery remains limited to the requested run.

Focused evidence after the fix:

```text
completion-recovery-service + settlement reconciliation + recovery panel + recovery integration: 34/34
runtime-governance.integration.test.ts: 40/40
plan-claim-recovery-runtime.test.ts: 50/50
production-run-settlement-effect-observer.test.ts: 42/42
run-settlement-recovery.integration.test.ts: 5/5
run-settlement-recovery-service.test.ts: 8/8
combined recovery/settlement follow-up: 179/179
pnpm typecheck: passed
Biome on affected files: passed
git diff --check: passed
```

The existing 1.4.01 installer, update ZIP and Magpie ZIP were not rebuilt after this source-only follow-up. No Release or SQL was generated or executed. Real Electron replay against the exported 1.4.00 user database, clean install/upgrade, and extreme-load performance remain outside this evidence set.

## 2026-12-10 installer rebuild

At the user's request, the local 1.4.01 installer was rebuilt after the completion-recovery changes above. The first natural `package-win.cmd` run stopped while copying Electron's `d3dcompiler_47.dll` with `EPERM`; its cache was retained. The second natural run completed with exit code 0 using `%LOCALAPPDATA%\MingshenHarness\BuildCache\windows-1.4.01-STwawU`, Electron 45.2.1 and electron-builder 26.18.0. The production build and afterPack resource verification passed. The in-build `package:check` and a separate `package-win.cmd --check` both passed the 13,895-resource, dependency and version preflight.

Final local artifacts in `apps/desktop/release-artifacts/`:

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| [MingshenHarness-1.4.01-x64.exe](../apps/desktop/release-artifacts/MingshenHarness-1.4.01-x64.exe) | 378040993 | `827bcd802e95d0ea8224ecfba07f6e208237bd8272437f52945b617fccc37f7c` |
| `MingshenHarness-1.4.01-x64.exe.blockmap` | 392777 | `4c45ca60d8d607e64bbb74ced84ccb7aa77e652cb4da34ccd31db871aa55d59f` |
| `MingshenHarness-1.4.01-x64.zip` | 377995312 | `9f50571fa202e464c0927c042bd4afe92a3c22acfb97dcd2b11384a0833e6cf1` |
| `MingshenHarness-1.4.01-x64.zip.json` | 218 | `40f62d85ce5c72539fa3a10110067cafc6c2899e80cc22bf367ab535fa9ce09c` |
| `MingshenHarness-1.4.01-x64.zip.sha256` | 97 | `bbba6498cc7eeebe10a698234bc42d96ef5cd5d0c1c0d5ec2a6fc1f206993060` |
| [MingshenHarness-Magpie-Agent-1.4.01.zip](../apps/desktop/release-artifacts/MingshenHarness-Magpie-Agent-1.4.01.zip) | 7847 | `09ad20c004202f0d627255d9922464ee948ae4e291daad8fa62c7a022e52eb26` |

The update ZIP contains exactly one root-level member, the same-named installer, and its bytes match the standalone EXE. Its JSON sidecar version, size and digest match the ZIP. The installer and blockmap match their BuildCache outputs (the builder's normalized cache filename is `1.4.1`). The Magpie ZIP matches the current three source files and was reused because its contents were unchanged. Windows PE FileVersion and ProductVersion are normalized by electron-builder to `1.4.1`; Authenticode status is `NotSigned`.

The installer was not launched. No GitHub Release was uploaded, and no release SQL was generated or executed. Clean installation, in-place upgrade, first-launch startup and extreme-load performance remain unverified.

## 2026-12-10 / 安装后启动、响应与上下文校准

本节记录用户再次报告安装完成勾选运行时黑屏、整体未响应增多，以及供应商约 128,624 tokens 时提前触发 200K 窗口 85% 压缩的修复。此前同版本安装器是历史制品，不能证明已经包含本节修改。

### 上下文计数

旧计数在收到有效供应商 usage 后，仍用整段历史的本地估算取最大值；本地对中文、工具结果、媒体和原生状态的保守估算因此可能覆盖实测，导致提前压缩。现在以最近一次有效供应商输入和实际输出为基准，只为此后新增且尚未上报的内容估算增量：

```text
used = providerUsed + max(0, currentLocalEstimate - baselineLocalEstimate)
```

CTX、自动压缩及发送前预算共用这条校准规则。有效正数 total 优先，缺失或为零但输入有效时按输入加输出回退；缓存读取属于完整输入，不扣除或再加一次。若 128,624 是完整用量，在 200,000 窗口中为 64.312%，低于未改变的 170,000 阈值；若供应商页面只显示输入，仍须计入实际输出。无有效回执时保留估算并明确来源。

发送前校准绑定供应商、实际凭据指纹、模型、系统提示、工具、历史签名和检查点；范围不匹配或历史改写时弃用。持久化 CTX 快照的恢复校验覆盖供应商、模型、配置与历史，但不能仅凭同一 Key ID 识别 secret 轮换；实际发请求时仍重新校验凭据指纹，不复用不匹配的发送预算校准。快照版本为 3，独立计数算法版本为 4；旧高估快照仅在范围和历史验证通过后重新校准。待落库助手内容也纳入基线，防止恢复或下一请求再次重复计入。数据库 schema 仍为 13，原始消息和供应商 usage 不改写。

完整准备历史缓存仍限制为 8 项／24 MiB；另保留最多 128 条轻量请求锚点，缓存被淘汰后也可接收对应的有效 usage，无需同步重读整个大历史。锚点校验运行、静态配置、检查点、历史 revision 与新增消息；不匹配时不写入旧请求校准。

对照的 Codex 公开源码固定在 `f9a8ca295af6025577cde8b01ba7cf16c079852f`，避免把不同时期行为混用：

- [history.rs：最近实测加后续增量](https://github.com/openai/codex/blob/f9a8ca295af6025577cde8b01ba7cf16c079852f/codex-rs/core/src/context_manager/history.rs#L1389-L1412)
- [history.rs：估算与实际用量边界](https://github.com/openai/codex/blob/f9a8ca295af6025577cde8b01ba7cf16c079852f/codex-rs/core/src/context_manager/history.rs#L1322-L1357)
- [context_window.rs](https://github.com/openai/codex/blob/f9a8ca295af6025577cde8b01ba7cf16c079852f/codex-rs/core/src/context_window.rs#L49-L121)

本轮最新上下文、恢复、发送预算、缓存及主／渲染进程批处理定向回归为 **6 文件、252/252**，日志为 `.impeccable/review/v1401-context-batching-final-p2-20261210.log`；其中上下文服务为 **96/96**。轻量锚点仅保存不含临时 steering／collaboration 尾消息的基础估算，尾消息在请求前持久化后只计入新增历史一次。没有调用真实付费供应商，也不把供应商账单累计量当作单请求上下文。

### 启动与未响应

启动展示层先于本地服务初始化；独立偏好文件原子写入，旧数据库仅做尽力只读读取。主界面和快捷聊天主体按需加载，首帧报告不依赖主 App 的全部数据。启动 preload 等待有效的首次 power 推送，避免主进程尚未注册 `ui:scene-power-get` 时发起 IPC。

主窗口在可信首帧 ACK 前暂时关闭后台节流，避免被全屏置顶启动层遮挡时双 rAF 无法完成；可信 ACK 后恢复正常节流，预揭示阶段重载重新获取保护。原生可见、当前窗口和主 frame 校验不变，4 秒后备及 8 秒提示均不跳过绘制确认。最新启动专项 **6 文件、58/58**。

主进程批量交付高频运行活动，Renderer 在可见时按帧合并、隐藏时有界刷新；保留所有正文增量和终态。批次内同一活动的最新状态保留在首次出现的位置，例如 `A running → B running → A completed` 交付为 `A completed → B running`；非活动事件相对顺序与终态 barrier 不变，避免并行活动更新重排时间线。减少重复轮询、布局观察与逐事件同步写入，Composer 草稿生命周期仍同步安装，避免退出时等不到刷新。内存 SQLite 六／八路流式专项保留全部 600／800 个增量，事件写入分别从 600／800 次降至 36／56 次；这不是实际 GPU 帧率或超大真实用户库的证明。

长历史真实 Electron 检查还发现宿主压缩进度被误判为缺少 call/result 的工具，以及完成判定回执形成同类阻塞。观察器现在按真实内部 ID、会话／运行、状态、标题、时间及成对进度识别；正常、分阶段、近期导入摘要和失败路径分别校验，与持久工具调用冲突或畸形记录仍阻断。历史恢复限定旧合成活动阻塞，重验全部副作用域后通过 revision/phase CAS 恢复，并保留原有完成、失败、中断或策略阻断终态。

安装器模板静态核对未发现 Finish 启动与桌面快捷方式的程序路径、cwd 或权限差异：当前 per-user、禁止提权，使用 `StdUtils.ExecShellAsUser` 通过开始菜单快捷方式启动。**没有执行真实 NSIS 完成页，因此不能把上述时序缺陷认定为该用户现场的唯一根因。** 同步 SQLite 初始化仍在主进程；旧 schema 大库迁移和 2.5 秒启动展示 bootstrap 超时组合的延迟风险尚未实测，本版 schema 不变。

### 回归状态

本轮完整 Vitest 曾执行：503 文件中 465 通过、35 失败、3 跳过；6,728 项中 6,593 通过、117 失败、18 跳过，耗时 24 分 45 秒。该结果不能写作全绿。随后对已确认的完成回执误锁、旧提示词夹具和版本文案断言分别修复并定向重跑；Windows junction/alias 相关套件单独串行重跑为 **15 文件、347/347 通过**，日志为 `.impeccable/review/v1401-windows-link-serial-20261210.log`。该日志仅保存组级汇总，具体文件清单来自执行命令。原始 EPERM、EBUSY、超时记录继续保留，未通过关闭保护或放宽路径检查绕过。两组 Runtime 夹具分别为 10 文件 95/95 和 10 文件 116/116，不能把定向通过写成最终全仓单次全绿。

冻结源码后再次执行结算观察、恢复服务、恢复集成、Runtime Governance 和计划认领恢复，**5 文件、183/183 通过**。该日志仅保存组级汇总，具体文件清单来自本轮执行命令。完整 `pnpm typecheck`、全项目 `pnpm lint`（1,088 文件）和 `git diff --check` 通过。日志分别为 `.impeccable/review/v1401-settlement-final-frozen-rerun-20261210.log`、`v1401-typecheck-final-frozen-rerun-20261210.log`、`v1401-lint-final-frozen-rerun-20261210.log`。

### 冻结实验构建与长历史实测

历史冻结实验构建的自然构建收据为 `e1e7c694-ac43-4914-82a7-0176d5be32d9`，Renderer HTML SHA-256 为 `00a823902eda20f0df6156a22b16deabbe70542fdcb47a6a009de3177b3debfd`；完整 146 文件产物清单摘要为 `c5ad23029f8ed7c6eb0119bfac0b0af84bd273994162d587b913a1011477ace8`，共 61,618,159 字节。性能测试前后重新验证清单及实验运行时身份。

在独立非输入 Windows desktop、隔离 profile／合成仓库和本地 Responses SSE 中，简约与光轨分别保留 6,000 条历史、发送 270 段正文、执行 12 次可信 CDP 输入采样。两者均完成持久结算，用户消息一次、助手正文逐段一次，退出码 0；Renderer 异常和夹具错误均为空，侧栏／顶栏／Git 面板的非计时 DOM 变化为零。

| 本机 CDP CPU rate 1 | 输入至双帧 P95 | 帧间隔 P95 / 最大 | Renderer >=50 ms 长任务 | 连续阻塞窗口 |
| --- | ---: | ---: | ---: | ---: |
| 简约 | 7.30 ms | 4.30 / 8.20 ms | 0 | 0 |
| 光轨 | 7.50 ms | 4.30 / 8.30 ms | 0 | 0 |

结果为 `.impeccable/review/v1391-stream-isolation-simple-1x-1796903424921-e6f10598-858f-424d-9a45-61443081e786/result.json` 和 `v1391-stream-isolation-orbit-1x-1796903483390-df9a10c0-734e-4c79-902d-ba0d06eda58e/result.json`，绑定收据为 `v1392-stream-simple-1x-1796903457408.json` 和 `v1392-stream-orbit-1x-1796903512744.json`。脚本文件名中的旧版本号是历史命名，实际受测身份为 1.4.01。

首次重跑已通过正文和结算检查，但旧夹具只模拟 SQL 更新接口，拦下了迁至 GitHub 的自动更新检查，因此该次保持失败。夹具随后只为精确 GitHub latest Release GET 返回同版本合成元数据；非预期外网仍拦截、原性能阈值和所有正文／背景断言不变，以上表格只取修正后独立通过的两次运行。动态背景的 canvas 身份、持续绘制、非空变化像素和自然日夜切换也通过；截图取样位于性能计时区间之外。

这些是当前 Ultra 9 275HX / 32 GiB 主机、特定合成历史与主题的 Renderer 响应证据，不是物理显示 FPS、所有硬件零掉帧、真实超大仓库或用户旧库迁移的保证。性能 runner 在隔离启动阶段使用主进程调试暂停安装网络保护，不用作自然启动首帧证据；自然启动单独检查且不暂停进程。

最终实验构建、真实 Electron 冷／热启动、长历史流式性能和制品核对结果在本节后续追加；在这些检查完成前，本节不宣称最新安装器已验收。隔离测试不读取用户日常数据库，不启动或停止正在使用的正式安装实例，不执行 NSIS、GitHub 发布或 SQL。

### 最终源码构建复核 / Final source build follow-up

包含轻量锚点尾消息去重与活动交付顺序修正的最终自然实验构建为 `7af84d9f-e1d1-486b-998e-03121df15c9d`，146 个产物文件共 61,622,446 字节，清单 SHA-256 为 `900a847f81dc096df936b6a53cd853fb478ce8f453921834d70d30b9e5f13caf`。Renderer HTML SHA-256 为 `00a823902eda20f0df6156a22b16deabbe70542fdcb47a6a009de3177b3debfd`。完整 `pnpm typecheck`、`pnpm lint`（1,088 文件）通过，日志为 `v1401-typecheck-final-p2-20261210.log` 和 `v1401-lint-final-p2-20261210.log`。

在相同隔离边界下顺序复测简约与光轨，各有 6,000 条历史消息、270 段正文和 12 次可信输入。两轮均成功结算，用户消息和助手回复只持久化一次，运行与夹具异常为空，自然退出码为 0。常驻背景保留同一 canvas 并有实际变化像素，侧栏／顶栏／Git 面板非计时 DOM 变化为零。

| 最终构建，本机 CDP CPU rate 1 | 输入至双帧 P95 | 帧间隔 P95 / 最大 | Renderer >=50 ms 长任务 | 连续阻塞窗口 |
| --- | ---: | ---: | ---: | ---: |
| 简约 | 10.60 ms | 8.40 / 12.60 ms | 0 | 0 |
| 光轨 | 14.80 ms | 4.30 / 12.50 ms | 0 | 0 |

收据为 `.impeccable/review/v1391-stream-isolation-simple-1x-1796908365209-a80c102b-74f7-4fd9-91d3-bbcba3997152/result.json` 和 `v1391-stream-isolation-orbit-1x-1796908737458-bfe14153-3242-4cd5-8ea0-8a8cfd9a6a6a/result.json`；构建绑定收据为 `v1392-stream-simple-1x-1796908402413.json` 和 `v1392-stream-orbit-1x-1796908767365.json`。这些仍是上述硬件和合成场景中的 Renderer 定时结果，不是物理 FPS、所有硬件或真实旧版大数据库的无卡顿保证。

### 最终构建自然启动专项 / Natural startup smoke

最终源码实验构建 `7af84d9f-e1d1-486b-998e-03121df15c9d` 在隔离 profile 与独立非输入桌面依次执行：冷启动、同 profile 热重启、启动展示关闭 sidecar、带 `--updated` 且工作目录不同于应用目录。四项均观察到预期启动层（关闭 sidecar 场景除外）、主界面可见、关闭动画时跳过启动层、未响应窗口 0、启动 GPU 崩溃 0、自然退出码 0；主窗口显示约 2.67–3.40 秒，脚本无 Runtime fatal。冷／热／更新场景均观察到首帧前节流关闭、可靠揭示后恢复为 true。收据 `.impeccable/review/v1401-startup-smoke-1796911238883/result.json`，桌面边界记录 `desktop-launch.json`。这没有执行 NSIS Finish 页；`--updated` 与非程序 cwd 只是应用参数回放。

**间歇性 GPU 风险仍未关闭。** 在同一最终构建的另一轮冷启动诊断 `.impeccable/review/v1401-startup-smoke-1796910820843/result.json` 中，主界面仍成功非空绘制并退出，但日志记录了两次 GPU 子进程 `crashed`，对应 `0xC0000005` 访问冲突；本轮失败收据被保留，没有重试覆盖。更早的隔离诊断也曾在两轮各记录三次相同异常。上述四项通过轮并不能证明故障已修复，且当前无 dump 或 fault module 可归因。用户报告的真实安装完成页后黑屏与“未响应”尚未由该隔离 runner 复现；真实 NSIS、干净安装和升级仍未运行。实验包可用于用户验收，但不得宣称安装器根因或 GPU 访问冲突已解决。

### Finish 页启动路径复核 / Finish-page launch correction

复核确认上一版 `electron-builder` 默认 Finish 页通过 Windows Shell 打开开始菜单快捷方式，源码级冷／热启动虽然通过，但没有执行完成页自己的回调路径。因此在 NSIS 自定义 include 中覆盖了 Finish 页的“运行 Mingshen Harness”回调：显式设置 NSIS 输出目录及 Windows 当前目录为 `$INSTDIR`，直接启动 `$INSTDIR\MingshenHarness.exe`，避免 Shell/快捷方式解析差异；若安装器命令行带 `--updated` 或兼容 `/updated`，继续向应用传递 `--updated`。未等待应用退出，避免 Finish 回调阻塞安装器；安装失败或系统错误仍需在真实安装环境观察。

回归结果：`node --test scripts/installer-visuals.test.cjs` **8/8**，包含 Finish 页宏、直接 EXE、工作目录和更新参数静态断言，且 `makensis` 成功编译包含自定义 Finish 页的 UI-only fixture。上下文压缩与恢复 **2 文件、124/124**；受影响源文件 Biome、完整 `pnpm typecheck` 与 `git diff --check` 通过。`node --test` fixture 不运行 NSIS 安装器，也不点击实际 Finish 页；故这是启动路径的源码修正和编译证据，尚不能证明真实用户现场黑屏根因唯一已关闭。重新生成的 1.4.01 制品与 win-unpacked 启动记录另列于本节后续，间歇性 GPU `0xC0000005` 风险继续独立记录，不混为同一个已修复根因。

## 2026-12-12 / 弹窗响应与隐藏窗口重载实验版

本轮使用 `run-experimental.cmd` 的构建脚本，版本保持 1.4.01。最终构建 `9b93f813-ae9e-419f-9191-ab8ce8e12b9c`，150 个文件，61,656,434 字节。清单 SHA-256 为 `d76a3186013d69f70d30d9efb8d83e3e7a0a2238ac6e6615b94beec95e0f58c5`，入口 HTML SHA-256 为 `7fb894c3d3f0ac77e69f319fef3222b2883ca8c5e20a9c6e7f38e3a7448143c7`。根启动脚本 `--check`、完整类型检查、Biome 1,101 个文件和 `git diff --check` 通过。定向 Vitest 29 个文件，445 项通过、3 项跳过。弹层和桌面资源脚本 14/14。未重跑全仓 Vitest，此前的全仓失败记录保留。

### 修复与复现

- 旧构建在页面处于 `hidden` 时重载，45 秒后仍停在“正在加载工作区”。本轮把业务模块导入等待限制为 250 ms，计时器只允许继续加载。原生窗口仍需两帧真实绘制才会收到确认。新增模拟暂停帧的单测，外加独立桌面隐藏窗口重载、恢复显示、可见重载和主题切换实测。最终隐藏重载用时 2,678 ms，包含页面导航、业务加载和测试身份复核。
- 打开设置不再把所有归档会话合并进主列表。轨迹会话选择按范围、查询和页码校验，每页 100 条，保留所选项。轨迹以打开时的最大 rowid 为界，每批传输 512 条无正文事件，切换会话或关闭后停止取下一批。保留完整标题用于筛选，首批展示 40 轮、每轮 100 个事件。单条详情按会话、运行、事件三项核验归属，每页最多 32,768 个 Unicode 码点，完整导出沿用原接口。极大记录的标题总量和主动导出仍有开销。
- 供应商和模型选择器按每组 40 项分批挂载，搜索先过滤全量，5,000 项测试含页外已选模型。命令面板优先使用当前会话，只合并同路径并发列表请求，执行前重读命令。配置未使用本地通配符时跳过仓库遍历。MCP 列表按一次扩展查询建立归属。浮层仅在相关滚动与尺寸变化后按帧定位，减少持续输出中的同步布局。取消嵌套确认只关闭最上层，保留父设置页。

### 桌面弹窗实测

独立桌面、临时 profile、本地回环模拟供应商、1440 × 900 窗口。`scripts/v1401-popup-responsiveness-smoke.mjs` 开启 `MSH_POPUP_VERIFY_HIDDEN_RELOAD=1`。161 项检查通过。126 次计时操作包含指针与键盘，覆盖设置、供应商、嵌套确认、上下文、Agent、快照与轨迹、101 条归档翻页、详情开合、命令面板与自定义命令搜索、新建会话。模型选择菜单按产品限制在空闲时测。两个请求共 613 段模拟输出。交互延迟按按键或按下指针至第二次动画帧回调统计，单位 ms。

| 场景 | 操作数 | 交互 P95 / 最大 | 帧间隔 P95 / 最大 | 至少 50 ms 的长任务 |
| --- | ---: | ---: | ---: | ---: |
| 简约空闲 | 15 | 93.5 / 93.5 | 20.8 / 74.9 | 1 次，首次命令面板 57 ms |
| 简约输出中 | 48 | 55.9 / 74.6 | 16.7 / 79.2 | 0 |
| 光轨空闲 | 15 | 86.1 / 86.1 | 58.3 / 79.2 | 0 |
| 光轨输出中 | 48 | 79.0 / 91.0 | 50.1 / 116.7 | 0 |

四阶段连续阻塞、交互超时、Electron 主窗口 `unresponsive` 均为 0。Windows 的 269 次采样里有 38 条 `IsHungAppWindow` 阳性，均为启动调试时不可见的辅助窗口，未观察到可见窗口挂起。原始收据在 `.impeccable/review/v1392-desktop-1797058946125-8a7f57e8/` 和 `v1401-popup-9b93f813-c/`。旧构建失败收据 `v1392-desktop-1797057910777-eb16a37d/` 保留。最终构建前两次测量在导航时读取尚未创建的根元素，分别见 `v1392-desktop-1797058729461-28a36c98/`、`v1392-desktop-1797058817218-4c4899e2/`。测试修正为等待旧页面标识失效和新页面就绪，保持构建及性能阈值不变。

### 四主题长对话

`scripts/v1392-stream-performance.mjs` 逐一运行，每轮 6,000 条合成历史、270 段 SSE 增量和 12 次 CDP 输入。四轮各保存一条完整回复，无重复增量，退出码均为 0。简约中心纯色与两侧动效、光轨常驻场景与粒子、两仪和魅紫纯色保持检查通过。各轮未测得 50 ms 以上的 Renderer 长任务或连续阻塞，窗口采样均无可见窗口挂起。

| 主题 | 输入至双帧 P95 | 帧间隔 P95 / 最大 | `.impeccable/review/` 下的构建绑定收据 |
| --- | ---: | ---: | --- |
| 简约 | 7.3 ms | 4.3 / 8.4 ms | `v1392-stream-simple-1x-1797059074022.json` |
| 光轨 | 17.6 ms | 4.3 / 8.4 ms | `v1392-stream-orbit-1x-1797059128727.json` |
| 两仪 | 12.5 ms | 4.3 / 8.4 ms | `v1392-stream-liangyi-1x-1797059184667.json` |
| 魅紫 | 8.1 ms | 4.3 / 4.6 ms | `v1392-stream-meizi-1x-1797059237366.json` |

这些数据仅说明本机隔离测试中的回调时间。首次命令面板和光轨弹窗仍有短帧间隔波动，不能据此承诺所有环境零掉帧。未操作用户日常库或真实供应商，未复测真实超大旧库、安装器完成页和间歇 GPU 访问冲突。本轮仅交付实验版，未重打包、发布或执行 SQL。

### 2026-12-12 / 结算恢复与弹窗隔离补充

截图对应的已失败运行在 Runtime 与会话终态脱节，且旧结算记录因项目记忆宿主活动没有被归为真实工具而停在 `needs_reconciliation`。该结论来自用户提供的截图和故障报告；没有读取或修改用户数据库。本轮针对项目记忆回执添加精确核验：身份、活动 id、标题、状态、时间、内容和唯一性必须匹配。对于已经失败且只含这一条旧版活动名的旧账本，只有重启时复核项目记忆成功回执、工具、进程、Office、验证、团队、claim 与 checkpoint 等全部持久效果域均已完成或未使用后，才用 revision／phase CAS 完成旧账本结算。真实未完成工具、回执缺失、重复或异常、冲突、活动 Runtime 和任何其他核对原因继续阻塞。保留 Runtime 失败状态、原消息和失败正文，不重放模型、工具或写操作。新安装的应用启动路径调用既有 `recoverStartupState()`；没有在这台隔离设备载入用户真实旧库，因此旧库修复结论由重启数据库集成测试支持，尚非用户现场数据库的写入验收。

结算观察器还不再为确定未使用或已完成的工具结果扫描全库轨迹；只有结果被标为 `uncertain` 才执行恢复查询。同域七次基准中位数从 49.11 ms 降为 1.50 ms。这是结算查询微基准，不代表整应用端到端延迟。

命令面板开关状态、快捷键和入口按钮移至局部 `CommandPaletteTrigger`。面板显示不再重渲染大型 `App`，也不再因开关主动改动首页背景的空闲门；快捷键开关、输入框焦点和回车执行设置在隔离桌面中通过。新构建 `b560f182-a1ba-4b44-973f-cc1ffa77bd18`（版本仍是 1.4.01），150 个文件、61,660,761 字节；清单 SHA-256 `2972a71d397a8495e57cf88fb6e9945be0e2e763d6e96fb546372fba482116df`；renderer `index.html` SHA-256 `6d4675ee57297a6e4ca959f03cafe49f0efd44bbe31c2bbc139f8de3ca211c79`。通过隔离构建绑定后运行的版本为 `run-experimental.cmd` 实验版，本轮未重打包安装器、未执行 SQL、未写入用户数据库。

回归：结算／恢复、失败后发送与编辑、侧栏状态、命令面板、工作区导航、历史页、目录和模型列表相关 **27 个文件、462/462**；完整 `pnpm typecheck`、Biome 1,101 个文件、overlay／桌面资源 Node 脚本 **14/14**、`run-experimental.cmd --check`、`node --check` 和 `git diff --check` 通过。

桌面隔离 fixture 在真实可见 Electron 窗口与合成本地供应商上进行，不使用用户 profile。简约空闲、简约输出中、光轨空闲及光轨输出中各覆盖对话设置、供应商、确认、上下文、Agent、快照、轨迹、命令面板、会话新建等弹窗；还有 101 条归档翻页、两种主题分别启用项目记忆、连续 481 个 SSE 增量、一次摘要失败后编辑重发。窗口快捷键开关、自动聚焦、回车打开设置通过。**166 项验收检查通过**；四阶段计时交互各有 15／48 项，P95 为 81.3／23.4／91.4／33.7 ms，最大值 81.3／28.5／91.4／51.1 ms。没有超过 50 ms 的长任务出现在输出中阶段；简约空闲首次打开设置附近仍检测到一次 **56 ms** 长任务和最大 220.8 ms 帧间隔。计时期间 Electron 未报告 `unresponsive`，原生窗口监测的隐藏辅助窗口会出现 `IsHungAppWindow` 阳性；**可见窗口挂起为 0**。因此只能说本轮没有复现可见窗口未响应，不能宣称所有机器或负载下零卡顿。隐私隔离测试没有导出截图。证据：

- 弹窗：`.impeccable/review/v1392-desktop-1797065236484-79e11545/result.json` 与 `popup-responsiveness-summary.json`；桌面启动器收据 `.impeccable/review/v1401-popup-b560f182-a/desktop-launch.json`。
- 两轮 6,000 条合成历史与流式输入：`.impeccable/review/v1392-stream-simple-1x-1797065361702.json`、`.impeccable/review/v1392-stream-orbit-1x-1797065418519.json` 及对应的 `v1401-stream-simple-b560f182-a`、`v1401-stream-orbit-b560f182-a` 桌面收据。两主题输入至第二动画帧 P95 为 **7.3／7.1 ms**、帧间隔 P95 均为 **4.3 ms**、最大 **8.4 ms**，长任务 0、连续阻塞窗口 0，用户消息单次持久化，无重复增量。

这些测试没有覆盖魅紫／两仪主题的同版长历史桌面运行、供应商真实网络、同步迁移大用户数据库、Windows 安装器 Finish 页、间歇性 GPU 访问冲突及其他硬件。修复交付入口为根目录 `run-experimental.cmd`；已有 1.4.01 安装器和 Magpie ZIP 不含本轮变更。

### 2026-12-12 / 生图素材库操作栏与选中高亮

四主题共用的网格会把多行卡片压进剩余高度，卡片的 `overflow: hidden` 又会裁掉尺寸、提示词状态和操作区。改用 `grid-auto-rows: max-content` 后，滚动容器承担溢出的高度。素材库宽度不超过 210 CSS 像素时，每张图片的四个按钮按两行两列显示，批量操作保留单行文字。收起图标显式居中，指针位于操作栏或键盘聚焦操作时卡片不倾斜，选中卡片恢复主题色描边。

实验构建 `adb68407-af3a-4a99-93a1-6caa39078d05` 共 150 个文件、61,663,155 字节。清单 SHA-256 为 `6589fe9433241c76ac4404b3c8515ebc17744c4288a63e890d0791537afcf005`，renderer HTML SHA-256 为 `c369e55c6e37d143401da978a2b36d352207be011f0435000c15271403fd015c`。隔离 Windows 桌面使用临时配置、本地回环供应商和合成 PNG，DPR 为 1.5，画布缩放为 39%。`scripts/v1401-image-library-smoke.mjs` 通过 65 项检查，保留 33 张截图，Electron 正常退出，退出码为 0。

- 简约、光轨、两仪、魅紫各测日夜两种模式及 1440×900、1024×768、800×600 三档窗口。24 组布局逐张滚动检查 11 张图片的四个操作、图标与可点击区域、提示词行、批量按钮和收起图标。横向溢出为 0，图标中心最大偏差小于 0.001 CSS 像素。
- 八组窄窗实际点击最后一张生成图的导入提示词，确认覆盖后核对正负输入框和持久化内容。取消删除、选择素材、入画布、收起再展开和描边检查均通过，图层边界与图片边界偏差为 0。
- 光轨日间追加至上限 200 张，搜索末张的提示词、保留选中、清空选择、滚动加载 48／96／144／192／200 张后逐一核对素材 ID 顺序，最后一张仍可回填正负提示词。
- 生图及纯色主题定向 Vitest 12 文件 150/150，光轨材质脚本 10/10，`pnpm typecheck`、`pnpm lint`（1,101 文件）、脚本语法、`run-experimental.cmd --check` 与 `git diff --check` 通过。294 次原生窗口采样中，61 条挂起标记均来自不可见窗口，可见窗口挂起为 0。

最终收据和截图位于 `.impeccable/review/v1392-desktop-1797078461253-d10af395/`，其中 `liangyi-night-wide.png`、`meizi-night-narrow.png`、`simple-night-selected.png`、`full-library-last-asset.png` 可供对照。桌面启动记录位于 `.impeccable/review/v1401-studio-adb68-a/desktop-launch.json`。此前窄栏图标越界和简约选中描边检查失败分别留存于 `v1392-desktop-1797077277071-76f27d82/` 和 `v1392-desktop-1797078149097-2ba07407/`。

保存原图按钮验证到点击命中区域，未实际写出用户文件。未访问用户资料、使用真实供应商、执行删除或重打安装器。本轮没有重新运行全仓 Vitest，先前记录的全仓失败情况仍保留。

### 2026-12-12 / 弹窗首帧与长对话补充（adb68407）

设置抽屉现在先提交外壳、分组导航和关闭按钮，再在两次动画帧回调后挂载当前设置页。首次打开不再让外观页、主题预览和图标在同一帧内完成；后续切换设置页仍是即时渲染，不改变保存和离开确认语义。生图素材库同时按每批 48 张挂载，滚动接近底部时继续追加；搜索、全选仍覆盖完整结果，已选素材即使超出当前批次也会保留。`.image-asset` 增加 `content-visibility: auto` 与 `contain-intrinsic-size: auto 240px`，让大批量素材的离屏卡片跳过布局和绘制。

同一实验构建 `adb68407-af3a-4a99-93a1-6caa39078d05`（renderer HTML SHA-256 `c369e55c6e37d143401da978a2b36d352207be011f0435000c15271403fd015c`）在隔离可见 Electron 窗口、临时配置和本地回环供应商上重新执行弹窗专项。隐藏窗口重载、恢复可见、简约／光轨空闲与 481 段输出中的设置、供应商、确认、上下文、Agent、轨迹翻页、命令面板、模型选择和会话新建均通过，共 **166 项检查**，Electron 退出码 0。计时交互的 P95 从上一构建的 96.9／28.3／74.1／36.4 ms 降为 **75.7／22.4／43.8／32.4 ms**；首次打开设置从 **96.9 ms 降为 44.3 ms**，最大帧间隔从 **349.9 ms 降为 183.3 ms**。输出中两阶段均无 50 ms 以上长任务；空闲阶段各保留一次首次命令面板附近的短长任务。可见窗口挂起为 0；原生快照的 54 条挂起标记仍全部来自不可见辅助窗口。

同一构建的简约与光轨各保持 6,000 条合成历史、270 段正文和 12 次可信输入。简约输入至第二动画帧 P95 **16.1 ms**、帧间隔 P95 **4.3 ms**、最大 **12.5 ms**；光轨分别为 **8.6／4.3／4.5 ms**。两轮长任务 0、连续阻塞窗口 0、用户消息单次持久化、无重复增量、无 Runtime／夹具错误。`pnpm typecheck`、Biome 1,101 文件、`git diff --check` 与 `run-experimental.cmd --check` 通过。

证据：弹窗 `.impeccable/review/v1392-desktop-1797078769092-34b84bb5/result.json`、`popup-responsiveness-summary.json` 与 `.impeccable/review/v1401-popup-adb68-final/desktop-launch.json`；长历史 `.impeccable/review/v1391-stream-isolation-simple-1x-1797078883408-6def4488-b5b4-4cb7-837b-a169c745ceab/result.json` 和 `.impeccable/review/v1391-stream-isolation-orbit-1x-1797079054229-4e5af5a7-696d-4204-8b31-5108c4a97d20/result.json`，绑定收据为 `v1392-stream-simple-1x-1797078923281.json`、`v1392-stream-orbit-1x-1797079088821.json`。这些仍是本机隔离合成负载结果，不覆盖真实用户旧库、真实付费供应商、所有硬件、NSIS Finish 页和间歇性 GPU 访问冲突；首次打开设置仍有约 44 ms 的短帧，不宣称零卡顿。

### 2026-12-14 / 工作流文件变更统计

工作流行曾无条件拼接 `+additions -deletions`。`create_document` 生成的 DOCX/PDF、下载文件和二进制文件没有文本行统计，字段为 `additions: 0, deletions: 0`，于是界面显示误导性的 `+0 -0`；旧事件恢复后即使带空 diff 也会复现。现在零增删统一判定为“无行数统计”，已知文件大小时显示字节大小，活动详情同步移除错误的 `+0 -0` 前缀；只有真实文本增删才显示精确行数。

回归覆盖缺失 diff、空 diff、仅上下文 diff、带 `sizeBytes` 的文档和正常代码增删。`FileChangeCounts`、`ConversationHistory` 与活动详情三组定向测试 **29/29** 通过，`pnpm typecheck`、受影响文件 Biome 和 `git diff --check` 通过。实验构建 `0725f00a-c35f-4141-bb25-de69797e8d93` 为 1.4.01，150 个产物、61,680,343 字节，清单 SHA-256 `033cc825a9e1b339de70e4f8d5e4096c76775d3ca5c0a4bd39a47bc9d6e10911`；`run-experimental.cmd --check` 通过。该构建仅用于实验版验收，未重打 NSIS 安装器、未访问用户数据库或执行 SQL。

### 2026-12-14 / 停止后编辑重发、审批与工作流桌面复验

同一实验构建下，计划、审批和文件变更相关 21 个测试文件 **368/368** 通过。覆盖发送、停止、编辑重发、保留计划、新运行认领、完成步骤的连续路径，以及版本变更、依赖和断点回滚。旧模型直接提交一个 `in_progress` 时，宿主在同一事务内走标准认领流程。保留计划本身不授予执行权，其他运行的有效认领仍受保护。

审批与提问通知按请求去重并合并突发更新，主进程保留自动审批所需的 `reviewInput`，渲染侧限制长参数预览并处理异常内容。`scripts/v1401-approval-diff-smoke.mjs` 在临时用户目录、独立桌面和本地模拟供应商下验证连续拒绝两个请求，审批队列清空，任务结束。另一个独立的 `full_access` 测试会话实际写出 `sample.ts` 和 `report.docx`，完成和重载两次均显示 `+2 -0` 和 `9.5 KiB`，文档实际为 9,767 字节。可见窗口采样 762 次，Windows 标记挂起 0 次。实验程序正常退出。收据见 `.impeccable/review/v1392-desktop-1797215081379-b32d298b/result.json` 和 `.impeccable/review/v1401-startup-smoke-1797215080441/desktop-windows.ndjson`。

另行执行 `native-sandbox-live.test.ts` 新增的 `preserves line counts and document size after allow_once writes`，单项通过，另三项未选中。普通 Windows 环境下使用临时配置与工作区，模拟审批回调对两个请求分别返回 `allow_once`。真实 ToolRegistry 经原生沙箱写出两行代码和 DOCX，读回内容、增删行统计和文档实际长度核对通过。新增测试后 `pnpm typecheck` 和 `pnpm lint`（1,107 个文件）通过。

独立桌面点击“仅本次”可响应，但原生沙箱文件操作未返回可解析的 JSON，文件未写出。见 `.impeccable/review/v1392-desktop-1797214551936-6f3dd697/failure-diagnostic.json`。独立桌面下单独调用沙箱也以 `0xC0000142` 退出，见 `.impeccable/review/v1401-startup-smoke-1797225795648/private-desktop.log`。普通桌面套用夹具替换的环境变量时也遇到了 PowerShell 受限语言错误。普通环境的工具测试与独立桌面的按钮测试分别取证，尚未在同一次桌面验收中完成点击允许和实际写入。未复现用户原机的间歇白屏，未做全仓通过声明。

### 2026-12-14 / 完全访问与主子 Agent 审批

1.4.01 实验构建 `7deed55b-190f-468b-bbde-d10804fd4fbd` 通过 `run-experimental.cmd --check`。150 个产物共 61,682,840 字节，清单 SHA-256 为 `5456c9efd54e9d63ac35993f9d192759198fe5ba6f01307e659a25275088120e`。

`pnpm typecheck`、`pnpm lint` 和 20 个测试文件的 470 项定向回归通过。测试覆盖主子会话同时等待 `run_command`、切换完全访问后继续执行、切回请求批准后恢复询问、团队成员继承权限、用户应用策略和机器策略叠加。完全访问不会将本次放行保存为可复用的人工批准。机器强制审批、来源不明的手动请求和插件动作 Hook 保留独立确认。

独立 Windows 桌面使用临时用户目录和本地回环模拟供应商。Operations 的第一条命令按 Agent 配置进入审批，点击“更多授权选项”中的“此项目完全访问”并确认后，第一条命令继续，第二条直接执行。两次 `Get-Content` 都返回对应文件内容，整个任务只产生切换前的一次审批请求，结束时队列为空。8 项检查通过，窗口采样 145 次均未标记挂起，进程正常退出。收据见 `.impeccable/review/v1392-desktop-1797246868983-5a032780/result.json` 和 `.impeccable/review/v1401-startup-smoke-1797246868400/desktop-windows.ndjson`。本次未使用日常数据库、真实供应商或安装器，未执行全仓回归。

### 2026-12-15 / 未开始的计划导致失败会话无法继续

只读核对现场运行日志和目标记录，确认失败任务仅保存了两个 `pending` 步骤，未产生计划认领。旧观察器在 `team_settled` 阶段要求已结束的认领，导致发送、编辑重发和分支共同被拦截。新版观察器校验冻结快照和所属运行后允许未开始的计划正常结算。启动时仅对匹配旧错误的失败记录自动复核，保留历史消息及原失败状态，不重新请求模型或执行工具。以重启后无本机活动命令为假设，只读复核目标运行的六个证据域通过。未写入用户库或关闭用户正在运行的安装版。

临时 SQLite 重启集成测试覆盖未开始的计划、异常进行中步骤、缺少原快照、工具仍未结束和无关阻塞原因。ChatService 配合模拟模型和生产结算观察器测试两种首次 `update_todos`，分别保存全部待办和直接开始第一步。任务失败后可分支、编辑重发和继续发送。15 个测试文件 416/416 通过，`pnpm typecheck`、`pnpm lint` 和 `git diff --check` 通过。

`package-win.cmd --dir` 通过 13,895 项资源预检和打包后资源验证。免安装构建位于 `%LOCALAPPDATA%\MingshenHarness\BuildCache\windows-1.4.01-xhv7a5\output\win-unpacked`。ASAR 内 150 个编译文件与生产输出逐字节一致。主进程入口 SHA-256 为 `1210f41d9b55c3df3be96947b5cf3fa0e9f571e3ba6d686fd4caeed9398f4448`。未签名，未启动该 EXE 对原库执行恢复，未重打 NSIS 或执行全仓回归。

### 2026-12-15 / 长回复与流式重连内测安装包

1.4.01 实验构建 `dde12cf6-47e3-477b-a6c1-2bf4baf48030`。`pnpm typecheck`、`pnpm lint`（1,108 个文件）、26 个文件的 541 项定向 Vitest、版本与安装器相关的 45 项 Node 测试通过。测试覆盖流式分片、数学定界符、代码工具、重试恢复、重复前缀、空白与用量事件、退避取消、连续耗尽及已完成工具不重复执行。未重跑全仓用例。

两组桌面实测均使用隔离的 Windows 桌面、临时配置和本地模拟 SSE 供应商。收据均位于 `.impeccable/review/` 下。

- `scripts/v1401-reconnect-smoke.mjs` 通过 13 项检查。重试上限为 2，先返回 HTTP 503，再两次于正文输出后提前结束连接。每次恢复都扩展原来的内容。三次提示均为 `1/2`，每次在流尚未关闭时，工作流已显示“连接已恢复”，底部显示“生成中”。最后只保存一条原文完整的助手消息。主请求共 4 次，另有 1 次项目记忆摘要。见 `v1392-desktop-1797326081501-aec2520a/result.json` 和 7 张截图。`v1401-reconnect-desktop-05/desktop-windows.ndjson` 的 209 次可见窗口采样均未标记挂起。
- `scripts/v1401-long-markdown-smoke.mjs` 通过 14 项检查。单条消息 103,475 个 UTF-16 单元，203,795 个 UTF-8 字节。在 32,816、49,154、66,948、103,475 四处检查流式显示，再检查保存和重载。最终 480 个块公式、240 个代码块、240 张表格、480 个列表项均存在，KaTeX 错误和纯文本溢出为零，保存和重载后的原文逐字一致。见 `v1392-desktop-1797326156123-79e16629/result.json` 与 `long-markdown.json`。`v1401-markdown-desktop-05/desktop-windows.ndjson` 的 239 次可见窗口采样均未标记挂起。
- 同一版应用两次长文测试均未触发整篇回退。两次渲染进程帧间隔 P95 分别为 46.1 和 66.6 ms，最大帧间隔为 116.6 和 108.3 ms，最长主线程任务为 61 和 91 ms。首次数据见 `v1392-desktop-1797325780536-cb52f789/long-markdown.json`。第二次修正了模拟供应商的项目摘要长度并加强了数量检查。高负载下仍有短暂停顿。跨段 HTML、引用定义等需要全文语义时保留完整解析。超过 2 MiB 读取上限的超大历史消息按页预览，未验证跨页公式或代码围栏。

`package-win.cmd` 生产构建和 13,895 项资源预检通过，缓存 `9fI0AC` 在暂存 `d3dcompiler_47.dll` 时连续 10 次收到 `EPERM`。原 DLL 签名有效。直接运行 `D:\NodeJs\node.exe scripts/package-windows.cjs` 在缓存 `8TDeAQ` 成功打包，DLL 哈希与原文件相同。生产输出与实验收据中的 150 个文件逐个匹配，ASAR 内 150 个编译文件也与生产构建一致。7-Zip 静态解包核对 1,013 个应用文件（含 941 个资源文件）及外置资源通过。打包前后 15,699 个输入文件一致。审计收据为 `v1401-stream-20261215-artifacts.json`。本小节在审计完成后补记。

| 内测制品 | 字节 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.4.01-x64.exe` | 378,089,274 | `89b044db56a0594a704ebed88078ca81b3475e7a68ed1fa1ec30af1578f8611a` |
| `MingshenHarness-1.4.01-x64.zip` | 378,042,507 | `0279db0b712ac916ea7fe4f66f30196f63616d271fc45271639863c80dbd2616` |

安装器未签名，Windows PE 版本为 `1.4.1`。更新 ZIP 只包含同名同哈希安装器。未运行安装器、覆盖升级、访问日常用户库或真实付费供应商，未重打独立 Magpie ZIP、撰写 Release、上传或执行 SQL。

## 2026-12-19 / 运行中补充与后端稳定性内测安装包

主窗口和快捷 Chat 共享运行中补充组件。待接入手动补充可编辑或撤销，按会话、运行、消息和版本校验，保留原顺序。目标变更通知与已接入内容只读。已接入提示在结束后自动收起，重载后只在对话历史与按运行查询的记录中保留。意外中断前未送出的文字仍可复制，不会自动发送到新一轮。上下文准备和附件准备期间发生修改时重建未发出的请求。撤销唯一补充不会额外请求模型，重连保留已送出的原批次。

本轮也检查了启动失败后的会话释放、队列任务完成早于派发回执、接收后回执写入失败、停止与读取超时、异常响应体及长流解析。当前进程保留已接收任务和运行 ID 的关联，结算提交后清理。若持久回执未写入就发生进程崩溃，仍需核对未知派发，不能自动假定未发送。模型列表每次响应限 8 MiB，HTTP 错误正文最多读取 512 KiB，SSE 单行及单事件设 16 Mi 字符上限。正常分段输出不累计到该事件上限。中断读取时释放读取锁，不等待失联的上游完成取消。

### 回归与桌面实测

以下证据相对于 `.impeccable/review/`。实验构建为 `09e364d7-3f5e-4378-b8c7-8ead42e152b7`。

- 后端初检发现 Git 过滤器耗时断言超时和计划提示的过期断言。未放宽 Git 时间限制，单独重跑和最终回归均通过。计划测试核对重新认领步骤的现行规则。首轮桌面全量检查还发现更新日志预览的旧期望和补充订阅重试测试失败，修正预期并在代码稳定后重跑。更新日志正文未变。
- `pnpm typecheck`、`pnpm lint` 和 `git diff --check` 通过。`v1401-steering-final-20261219.json` 记录 511 个 Vitest 文件，6,893 项通过，0 项失败，19 项跳过。其中主进程 311 个文件，4,861 项通过。跳过项依赖目录链接权限、Office、真实外部服务、Docker 或原生隔离环境等。版本、安装界面和运行库复制测试 45 项通过。
- 首次隔离桌面在核对调试监听进程时超时，尚未发出模型请求。确认父进程、可执行路径、启动参数和临时配置后仅结束该次暂停的测试进程。限制系统查询的等待时间并保留精确 PID 校验，第二次实测通过。`v1392-desktop-1797676208364-e68fd854/result.json` 记录 12 项检查和 4 张截图。输入两条补充后保存第一条修改并撤销第二条，后续请求中新文出现 1 次，原文与撤销内容均为 0 次。后续流打开时只显示已接入，完成和重载后实时状态均为 `null`，对话记录保留新文。
- `v1392-desktop-1797676292243-b193e506/result.json` 的重连流程通过 13 项检查。三次独立故障均从 `1/2` 开始。流恢复且尚未关闭时，重连提示已经结束。
- `v1392-desktop-1797676377022-dea02faa/` 与 `v1392-desktop-1797676498002-07b9ec81/` 的长文流程各通过 14 项检查。103,475 个 UTF-16 单元的回复完整保存和重载，480 个块公式、240 个代码块、240 张表格和 480 个列表项存在，无 KaTeX 错误、原文溢出或整篇回退。与全量回归同时运行及单独复测的帧间隔 P95 分别为 87.5 和 79.2 ms，最长主线程任务为 134 和 106 ms。四次成功流程共 276 个可见主窗口样本，均未标记挂起。长文仍可能短暂停顿，帧间隔只代表该隔离环境中的渲染采样。

### 制品校验

根目录 `package-win.cmd` 通过 13,895 项资源预检并生成安装器。实验、生产与包内 150 个编译文件哈希逐个匹配。7-Zip 静态解包比对 1,013 个应用文件，包含 941 个资源文件。工作区 sharp 说明文件已核对。打包前后 15,703 个输入文件一致，收据见 `v1401-steering-20261219-artifacts.json`。本小节和开发交接在审计后补记。

| 内测制品 | 字节 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.4.01-x64.exe` | 378,088,281 | `af41412cc57489a17c839f0e0383cb45a1944ff174fdec5573ba87b3df41c49a` |
| `MingshenHarness-1.4.01-x64.zip` | 378,042,268 | `93df7d3bcc4355f925a4441d31ebeb9d0e745331679d556bfbb1e9e425cf8ff8` |

安装器未签名，PE 版本为 `1.4.1`。使用隔离 Electron 和本地模拟供应商，未执行安装、覆盖升级、真实用户库或付费模型测试。未改 Release 或更新日志，未重打独立 Magpie，未上传或执行 SQL。
