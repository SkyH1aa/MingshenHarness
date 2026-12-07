# Mingshen Harness 1.4.00 发布核对清单 / Release Verification Checklist

范围：**1.4.00 本地 Windows x64 正式制品**。当前本地包已生成；GitHub Release 尚未上传、Supabase SQL 尚未执行。未完成的工程验收边界仍明确列出，不能将本清单理解为已验证干净安装、覆盖升级、卸载、代码签名或线上更新。

2026-12-07 源码回归：完整 Vitest 6,494 通过／18 条件跳过、根 Node 脚本 449/449、Magpie 4/4、宿主 pnpm 补充
3/3、类型、全仓 Lint 与本版 13,895 项资源预检通过。根入口 Electron 验收 238 项、四主题矩阵 16/16、目标合同
通过；带图历史消息预览、编辑和重发通过。正式包及更新器专项结果见[验证记录](VALIDATION_1.4.00.md)。

## 身份与发布边界

- [x] 根包、桌面包、`APP_VERSION`、ACP 默认身份、安装器和 Magpie 源码均为 1.4.00。
- [x] 版本门覆盖当前随包文档头、能力示例与 Magpie 当前声明，并拒绝未标记的 1.3.91／1.3.92；README 历史资产位于明确标记区域，`AGENT.md` 已切换到 1.4.00 本地正式制品状态。
- [x] 1.3.92 安装器、更新 ZIP、Magpie ZIP、SQL 与哈希均未改标或覆盖。
- [x] `package-win.cmd` 完成 1.4.00 生产构建与 NSIS 安装器、外层更新 ZIP；更新 ZIP SHA-256、字节数和 sidecar 一致。
- [x] 独立 Magpie ZIP 的三项内容与当前源码一致。
- [x] 旧客户端桥接 SQL 使用本轮更新 ZIP 的实测地址、哈希与字节数；只静态核对，未执行云端 SQL。
- [x] 未上传 GitHub、未创建 Release、未执行 Supabase SQL。

## 数据与恢复

- [ ] schema 13 迁移、外键、不可变准则修订、完成判定和未知结果保守结算测试通过。
- [ ] `run_settlements` 按 12 个持久阶段推进；CAS/fencing、Runtime 后终态冻结、人工 reconciliation 和终态降级规则通过。
- [x] 最新源码审计确认「设置 → 快照与轨迹 → 中断结算与安全恢复」已真实接线到树内页面、恢复服务、main IPC 与 preload，不是仅有接口或存储草案；此项仍不证明真实桌面故障恢复已验收。
- [x] 恢复服务／IPC／preload／持久证据 5 个定向测试文件 69/69 通过，覆盖精确队列确认、revision 冲突、事务恢复与不重放；没有恢复面板渲染测试。
- [ ] 真实 Electron 故障注入验证 8–1024 字符理由、显式确认、当前队列项 `itemId + requestId` 的未发送确认、恢复后不重发、正文／附件保留、自动队列暂停，以及 Runtime 非终态或证据缺失时继续阻塞。
- [ ] 工具／进程未知副作用、未知队列 `sending`、会话删除与保留清理门在每个写入边界做第一次崩溃及恢复期间第二次崩溃注入。
- [ ] settlement service、schema／备份与队列定向检查重绑到 schema 13 并重新通过；旧中间合同结果不覆盖桌面逐边界故障注入。
- [ ] schema 12 创建 `.pre-v13-backup-*`；schema 1–11 同时保留 `.pre-v12-backup-*` 与 schema 12 的 `.pre-v13-backup-*`，失败重启时验证复用有效备份。
- [ ] 新库直接到 13，不生成空库升级备份；重复打开当前库不重复备份。
- [ ] `scripts/restore-database-backup.cjs` 接受 schema 1–13，只建立独立副本且不覆盖现有文件。
- [ ] 旧 1.3.x 打开 schema 13 时明确拒绝，不执行降级写入。

## 功能、界面与性能

- [x] 附件消息分页不再展示内部 Base64，历史名称／MIME／大小兼容与普通 JSON 正文负例通过源码回归；不回写原始记录。
- [x] 隔离 Electron 中核对大附件消息预览、编辑及重发；本地模拟供应商收到的图像字节数与 SHA-256 一致。
- [x] 桌面验收使用真实运行事件核对目标合同，目标判定通过；不从演示数据推断成功。
- [x] 简约、光轨、两仪、魅紫日夜共 16 个主题／布局组合通过桌面矩阵，无验收错误。
- [ ] 光轨三种常驻背景、简约两翼方块、空生图随机背景和图片尾迹遵循既有偏好与可见性门。
- [ ] 长对话虚拟列表、流式合批、大仓库文件树、搜索、Diff、调度面板和文件预览绑定当前构建重新测量。
- [ ] 记录帧间隔、长任务响应、内存、启动与自然退出；不承诺任意硬件零掉帧。

## Magpie 与源码质量

- [x] Magpie 插件元数据、导出身份和测试为 1.4.00，连接协议与 200K 固定假设均未回归。
- [x] 版本门、插件测试、类型、Lint、生产构建、根实验入口及桌面验收通过；schema／目标／验证的剩余专门故障注入仍见未完成项。
- [x] 当前 1.4.00 资源预检与生产依赖清单已实际重跑：13,895 项通过；后续源输入变化须重新执行，不复用历史同计数。
- [x] 本轮完整 Vitest 6,494 通过、18 条件跳过、0 失败；此前失败与条件跳过保留，不以定向测试替换全量结果。
- [ ] 最终文档冻结后的 `git diff --check`；不清理或覆盖工作区已有未提交修改。

---

Scope: **1.4.00 locally packaged Windows x64 release**. GitHub assets are not uploaded and Supabase SQL is not executed. Remaining engineering validation is listed explicitly; this checklist does not certify clean install, in-place upgrade, uninstall, code signing or online update.

December 7 source checks pass: 6,494 Vitest assertions with 18 conditional skips, 449 root script assertions, 4 Magpie checks,
3 host-pnpm supplemental checks, TypeScript, repository-wide lint and the 13,895-item packaging preflight. Root-launch Electron
acceptance passed 238 checks including the 16/16 theme matrix, goal acceptance and attachment edit/retry flow.

## Identity and release boundary

- [x] Root/desktop packages, `APP_VERSION`, ACP fallback identity, installer and Magpie source all report 1.4.00.
- [x] The version gate covers current packaged-document headers, capability examples and current Magpie claims, and rejects unmarked 1.3.91/1.3.92; README history assets stay in marked regions and `AGENT.md` identifies the 1.4.00 local release artifacts.
- [x] All 1.3.92 installer, update ZIP, Magpie ZIP, SQL and hashes remain unchanged and unrelabeled.
- [x] `package-win.cmd` built the production application, NSIS installer and outer update ZIP; actual ZIP size, SHA-256 and sidecars agree.
- [x] The standalone Magpie ZIP has exactly three source-matching members.
- [x] The legacy-client bridge SQL uses this build's ZIP URL, size and SHA-256 and is statically checked, not executed.
- [x] No GitHub Release is uploaded or created, and no Supabase SQL is executed.

## Data and recovery

- [ ] Schema 13 migration, foreign keys, immutable criteria revisions, completion decisions and conservative unknown-outcome settlement pass.
- [ ] `run_settlements` advances through all 12 durable phases; CAS/fencing, post-Runtime terminal freezing, explicit reconciliation and terminal-downgrade rules pass.
- [x] The latest source audit confirms that **Settings → Snapshots and traces → Interrupted settlement and safe recovery** is genuinely wired to the in-tree page, recovery service, main IPC and preload rather than being interface- or storage-only; this still does not prove real desktop fault recovery.
- [x] Five focused settlement-recovery service/IPC/preload/persistence test files pass 69/69, covering exact queue confirmation, revision conflicts, transactional recovery and no replay; no recovery-panel rendering test is present.
- [ ] Real Electron fault injection verifies the 8–1024 character explanation, explicit confirmation, not-sent confirmation against the current queue `itemId + requestId`, no replay after recovery, retained body/attachments, paused automatic queue, and continued blocking for a non-terminal Runtime or missing evidence.
- [ ] Unknown tool/process effects, unknown queued `sending`, session deletion and retention gates receive first-crash plus recovery-crash injection at every write boundary.
- [ ] Focused settlement service, schema/backup and queue checks are rebound to schema 13 and pass again; results from the earlier intermediate contract do not cover desktop per-boundary fault injection.
- [ ] Schema 12 creates `.pre-v13-backup-*`; schemas 1–11 retain both `.pre-v12-backup-*` and the schema-12 `.pre-v13-backup-*`, with valid backup reuse after a failed/restarted migration.
- [ ] Fresh databases reach 13 without an upgrade backup; reopening a current database does not create another backup.
- [ ] `scripts/restore-database-backup.cjs` accepts schemas 1–13 and creates only a separate copy without overwriting.
- [ ] A 1.3.x build rejects schema 13 instead of writing a downgrade.

## Features, interface and performance

- [x] Attachment history pages exclude internal Base64; legacy metadata and ordinary JSON negative cases pass source regression without rewriting original records.
- [x] Isolated Electron verifies large-attachment preview, editing and resending with matching image size and SHA-256 at the local fixture provider.
- [x] Desktop acceptance checks Goal outcomes against runtime events instead of sample data.
- [x] Simple, Orbit, Liangyi and Meizi day/night layouts pass the 16-case desktop matrix.
- [ ] Orbit's three persistent fields, Simple's side cubes, empty Image Studio scenes and bounded trails retain their documented preference and visibility gates.
- [ ] Long-history virtualization, stream batching, large-repository trees, search, Diff, scheduler and file preview are remeasured against this build.
- [ ] Record frame intervals, long-task response, memory, startup and natural exit; do not promise zero dropped frames on arbitrary hardware.

## Magpie and source quality

- [x] Magpie metadata, exported identity and tests report 1.4.00, without regressing the protocol or removing dynamic context windows.
- [x] Version gate, connector tests, types, lint, production build and root experimental launch pass; remaining schema/goal/verification fault injection remains itemized above.
- [x] Rerun the current 1.4.00 resource preflight and production-dependency inventory: 13,895 items pass in this round. Further input changes require a fresh run; the historical identical count is not reused.
- [x] The full Vitest run passes 6,494 assertions with 18 conditional skips and no failures; retain earlier failures and skips without substituting focused checks for the full result.
- [ ] Final `git diff --check` must be rerun after documentation freeze; existing uncommitted work is neither cleaned nor overwritten.
