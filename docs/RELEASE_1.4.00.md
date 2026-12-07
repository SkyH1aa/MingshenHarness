# Mingshen Harness 1.4.00 正式版 / Stable Release

版本：**1.4.00**。状态：**Windows x64 正式制品已在本地打包；GitHub Release 附件尚未上传，发布 SQL 尚未执行**。

## 本版范围 / Scope

- 目标、约束与状态可持久保存；验收标准以不可变修订保存，覆盖命令退出、测试结果、产物存在／哈希／内容、办公回执、Office 页面视觉、人工确认与仅回答等验证方式。页面视觉只接受当前运行中完整通过视觉检查的 Office 交付页，不接受 HTML、网址或通用截图规格。
- 自动合同保存为待确认提议，须由用户单独审阅并确认；切换计划模式不会自动创建目标，计划未获明确批准时不能绕过审批进入执行。运行中可更新目标与约束，变化从下一次模型请求生效；实质变化产生新修订，本轮旧验收绑定和证据会保留但不能交付新修订，后续运行需重新绑定并取得新证据。规范化后无变化不会使原绑定失效。此前原位修改的历史目标缺少可靠修订依据，不能自动识别受影响运行或修复旧证据，应人工核对历史交付。旧目标预算字段及运行快照保留但不再执行 Goal 硬限；独立安全保护、上下文窗口及用户明确设置的全局并发仍有效。操作说明见[用户手册](USER_GUIDE.md)。
- 目标与计划的交互参考了 Codex 公开的 [Goals 用法](https://developers.openai.com/cookbook/examples/codex/using_goals_in_codex)和[计划工作流说明](https://developers.openai.com/blog/mastering-codex-remote-for-engineering)，不表示本应用与其内部实现或所有行为相同。
- schema 13 接受 `tool_outcome` 等证据来源；生产路径已把目标绑定的 `command_exit`／`test_result` 验收项接到持久化工具结果：运行收尾时评估当前运行中可唯一核对的命令调用与结果，并通过 SQLite 存储写入 `tool_outcome` 证据关联。缺少、重复、畸形或不匹配的证据保守记为未知；隔离桌面验收已检查目标合同与当前运行判定。运行结束仍保存交付、部分交付、失败、阻塞或未知的完成判定，不以工具执行本身冒充成功。
- 新增持久验证任务、命令派发尝试、回执、计划快照、运行计划绑定与团队成员派发绑定；隔离 Electron 验收通过目标合同场景，并核对当前运行判定。
- schema 13 同时加入目标、验收标准、证据关联、完成判定、持久验证记录、计划／团队绑定和 `run_settlements` 结算账本。结算跨工具、进程、Office、验证、团队、claim、checkpoint、Runtime、完成判定、session 与队列执行；CAS revision/fencing 阻止旧写入，未知副作用进入显式人工核对，Runtime 结算后冻结真实终态意图。
- schema 12 升级到 13 前创建 `.pre-v13-backup-*`；schema 1–11 保留 `.pre-v12-backup-*`，在进入 schema 13 前另存 schema 12 的 `.pre-v13-backup-*`。若中间迁移已提交后失败，旧 `.pre-v12-backup-*` 可以比当前 schema 低，重启校验允许 schema 1 到当前版本范围内有效备份复用；`.pre-v13-backup-*` 仍严格对应 schema 12。新库直接到 13，不生成空库备份；恢复副本脚本只生成独立副本，不激活或降级活动库，1.3.x 不能打开 schema 13。
- 主程序、ACP 默认身份、安装器、更新 ZIP 和 Magpie 连接插件统一为 1.4.00。1.3.92 安装器、更新 ZIP、Magpie ZIP、SQL 与哈希，以及 README 中标为 1.3.91 的历史截图均保持原身份，不重新命名或冒充本版制品。
- 从 1.4.00 起，更新检查使用 GitHub Releases 最新稳定版 API，校验 tag、唯一版本匹配 ZIP、资产大小及 GitHub SHA-256 digest；GitHub 检查失败不会回退到 Supabase。1.3.92 及更早版本仍使用 Supabase RPC，因此本版 SQL 用来桥接旧客户端到 1.4.00；1.4.00 及后续版本无需为每次发布新增 SQL 行。

## 当前证据边界 / Current evidence boundary

- 最新源码审计确认恢复入口已真实接线，不再是只有接口或存储草案：设置页面、preload、main IPC 与 reconciliation service 已连通，当前 5 个恢复定向测试文件 69/69 通过。此结果绑定当前中间源码，文档继续修改或最终冻结后仍需重跑，不能替代真实 Electron 故障注入或完整回归。
- `needs_reconciliation` 期间普通推进仍被阻断。应用源码已接到「设置 → 快照与轨迹 → 中断结算与安全恢复」：页面只列出持久账本标记为需要核对的运行，提交要求 8–1024 字符核对依据和显式确认，并重新校验 revision、持久阶段、Runtime 终态及队列头。未知队列派发还必须针对当前精确 `itemId` 与 `requestId` 单独确认“未发送”；该确认只解除派发标记，保留正文、附件和配置快照，保持自动发送暂停，不会重发消息。Runtime 缺失、仍在运行、会话不一致、队列证据不完整或状态无法安全观察时继续阻塞。该入口、IPC 与恢复服务已有源码接线和定向测试，真实桌面故障注入仍待最终验收。
- 根目录实验入口的最终桌面验收已通过，随后也完成本地生产构建。更新 ZIP 唯一成员与安装器一致、ZIP sidecar 与本地实测大小／SHA-256 相符，独立 Magpie ZIP 三个成员与源码一致；精确制品元数据见仓库交接记录。干净安装、覆盖升级、卸载、真实付费供应商与 GitHub Release 上传仍未验证。

## 启动 / Launch

在仓库根目录运行：

```powershell
.\run-experimental.cmd
```

默认实验配置位于 `%LOCALAPPDATA%\MingshenHarnessExperimental`。自定义 `MSH_USER_DATA_DIR` 时必须指向独立目录，不要使用日常配置。`run-experimental.cmd --check` 校验 Node 和 pnpm，并显示配置的数据目录；不验证目录隔离性、绝对性或可写性，也不构建或启动应用。

## 发布 / Release

本地制品位于 `apps/desktop/release-artifacts/`，SQL 为 `supabase/publish-release-1.4.00.sql`。SQL 使用本次更新 ZIP 的实测字节数与 SHA-256，并预置对应 GitHub 下载资产地址。发布者需先创建稳定 tag `v1.4.00` 并上传同名资产，再核对 GitHub digest 与 SQL；随后由维护者在 Supabase 手动执行 SQL，供 1.3.92 客户端桥接。此工作区不会自动上传 GitHub、创建 Release 或执行云端 SQL。1.4.00 客户端更新到后续版本时只查询 GitHub，不走 SQL。

不要把 1.3.92 的正式制品描述成 1.4.00 制品，或把 README 中标为 1.3.91 的截图改称 1.3.92。

---

Version: **1.4.00**. Status: **Windows x64 release artifacts are packaged locally; GitHub Release assets are not uploaded and the release SQL is not executed**.

## Scope

- Goals, constraints and status persist locally. Immutable acceptance-criteria revisions cover command exits, test results, artifact existence/hash/content, Office receipts, Office page visuals, manual confirmation and response-only delivery. Page visuals accept only a fully inspected page from a current-run Office delivery; HTML, URL and generic screenshot specs are unsupported.
- Automatic contracts save as pending proposals and require a separate explicit user confirmation. Switching Plan mode does not create a goal, and an unapproved plan cannot be bypassed to start execution. Objectives and constraints can change during a run and apply from the next model request. A substantive change creates a new revision; the run's old acceptance binding and evidence remain but cannot deliver it. A later run must bind the new revision and obtain fresh evidence. A change identical after normalization leaves the binding valid. Historical goals edited in place lack reliable revision evidence, so affected runs cannot be identified or old evidence repaired automatically; review historical delivery decisions yourself. Historical Goal budget fields and run snapshots remain stored but no longer impose Goal hard limits; independent safety protections, context windows and explicitly configured global concurrency remain in effect. See the [user guide](USER_GUIDE.en.md).
- Goal and plan interactions draw inspiration from the public [Codex Goals guide](https://developers.openai.com/cookbook/examples/codex/using_goals_in_codex) and [plan workflow reference](https://developers.openai.com/blog/mastering-codex-remote-for-engineering); this does not claim identical internal implementation or behavior.
- Schema 13 accepts evidence sources such as `tool_outcome`. The production path evaluates goal-bound `command_exit` / `test_result` criteria from uniquely matched, persisted command calls and results during run finalization, then writes `tool_outcome` evidence links through SQLite. Missing, duplicate, malformed or mismatched evidence remains unknown. Isolated Electron acceptance checked the Goal contract against current runtime events. Completion decisions retain delivered, partial, failed, blocked or unknown outcomes instead of presenting tool execution itself as success.
- The release adds durable verification jobs, command dispatch attempts, receipts, plan snapshots, run-plan bindings and team-member dispatch bindings; the desktop acceptance includes a Goal workflow scenario.
- Schema 13 adds goals, acceptance criteria, evidence links, completion decisions, durable verification records, plan/team bindings and the `run_settlements` ledger together. Settlement is ordered across tools, processes, Office, verification, teams, claims, checkpoints, Runtime, completion, session and queue. CAS revisions/fencing reject stale writes, unknown effects require explicit reconciliation, and the observed Runtime terminal intent is frozen after Runtime settlement.
- Schema 12 receives a `.pre-v13-backup-*` copy before upgrading to 13. Schemas 1–11 retain `.pre-v12-backup-*` and create a schema-12 `.pre-v13-backup-*` copy before entering schema 13. After a committed intermediate migration, an older but valid `.pre-v12-backup-*` may have a lower schema than the active database; restart validation permits versions 1 through the current schema, while `.pre-v13-backup-*` remains pinned to schema 12. A fresh database reaches 13 without an empty-upgrade backup. The recovery-copy tool creates an independent copy only and never activates or downgrades a live database; a 1.3.x application cannot open schema 13.
- The app, ACP fallback identity, installer, update ZIP and Magpie connector share the 1.4.00 identity. The 1.3.92 installer, update ZIP, Magpie ZIP, SQL and hashes, plus screenshots identified as 1.3.91 in the README, retain their original release identities.
- Starting with 1.4.00, update checks use the latest stable GitHub Releases API and validate the tag, unique version-matched ZIP, asset size and GitHub SHA-256 digest. GitHub failures never fall back to Supabase. Versions 1.3.92 and earlier keep using the Supabase RPC, so this release SQL bridges legacy clients to 1.4.00; 1.4.00 and later do not need SQL rows for routine releases.

## Current evidence boundary

- The latest source audit confirms that recovery is genuinely wired rather than interface- or storage-only: the Settings page, preload, main IPC and reconciliation service are connected, and five focused recovery test files currently pass 69/69. This evidence is bound to the intermediate source; further documentation edits or final freezing require rerunning it, and it does not replace real Electron fault injection or the complete regression.
- `needs_reconciliation` still blocks normal advancement. The application source is wired to **Settings → Snapshots and traces → Interrupted settlement and safe recovery**. The page lists only runs marked for reconciliation by the durable ledger; submission requires an 8–1024 character explanation and explicit confirmation, then rechecks the settlement revision, persisted phase, terminal Runtime state and queue head. An unknown queue dispatch must also be confirmed as not sent against the exact current `itemId` and `requestId`. That confirmation clears only the dispatch marker, retains the message body, attachments and configuration snapshot, keeps automatic sending paused, and does not replay the message. Recovery remains blocked when the Runtime is missing or non-terminal, belongs to another conversation, queue evidence is incomplete, or the state cannot be observed safely. The page, IPC and recovery service have source wiring and focused tests; final desktop fault injection remains pending.
- Final root experimental-launcher desktop acceptance passed, followed by a local production package build and static artifact audit. The update ZIP has the single version-matched installer and agrees with the standalone installer; size/hash sidecars and the SQL bridge match the measured ZIP. The standalone Magpie archive matches its three source files. Clean installation, in-place upgrade, uninstall, paid-provider requests and GitHub Release upload remain unverified.

## Launch

Run `run-experimental.cmd` from the repository root. The default experimental profile is `%LOCALAPPDATA%\MingshenHarnessExperimental`; an explicit `MSH_USER_DATA_DIR` must point to a dedicated test directory, not daily data. `run-experimental.cmd --check` validates Node and pnpm and prints the configured data directory; it does not verify isolation, absoluteness or writability, and does not build or launch.

## Release

Local packages are under `apps/desktop/release-artifacts/`; SQL is `supabase/publish-release-1.4.00.sql`. It contains this update ZIP's measured byte count and SHA-256 plus the matching GitHub asset URL. Create the stable `v1.4.00` tag and upload the named assets before verifying the GitHub digest and manually executing SQL in Supabase for 1.3.92 clients. This workspace does not upload to GitHub, create a Release or execute cloud SQL. 1.4.00 clients use GitHub directly for later releases.

Do not describe 1.3.92 production assets as 1.4.00 artifacts or call README screenshots labeled 1.3.91 1.3.92 screenshots.
