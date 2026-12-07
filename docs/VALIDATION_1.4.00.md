# Mingshen Harness 1.4.00 验证记录

验证日期：2026-12-07（Asia/Shanghai）  
当前状态：**1.4.00 本地正式制品已打包；GitHub Release 尚未上传，发布 SQL 尚未执行**

本文分别登记当前源码回归、静态源码接线、正式制品复核和历史中间结果。生产包仅表示打包及静态制品核对通过；
干净安装、覆盖升级、卸载、真实付费供应商、签名、线上更新与发布仍未验证。发布范围见
[1.4.00 发布说明](RELEASE_1.4.00.md)，剩余门见[检查清单](RELEASE_CHECKLIST_1.4.00.md)。

## 2026-12-07 附件显示与编辑重发修复

历史消息分页曾将包含图片 Base64 的完整附件 JSON 计入 2 MiB 正文页面预算，导致普通的带图消息退化成
只读分段原文，并暴露内部序列化内容。当前 `repository.ts` 在 SQLite 分页投影中剥离附件载荷，仅向页面返回
正文与附件元数据；图片按需通过原附件读取接口加载。分段原文也仅显示正文与附件摘要，不显示 Base64。
分页不先在主进程拼接完整附件消息。兼容缺失名称、MIME 和错误历史大小，以实际合法 Base64 字节数恢复元数据，
保留文档提取结果和本地路径，不回写原始历史记录。普通 JSON 正文不被误识别成附件。

编辑重发仍从原始消息恢复附件，界面保留附件预览与保留提示。新增隔离 Electron 用例使用超过 2 MiB 的旧格式
图片消息，核对正文分离、编辑与重试可用、编辑后保留原图，并校验本地模拟供应商收到的图片大小和 SHA-256
逐字节一致；另有普通附件形状 JSON 的负例。该用例已在本轮完整桌面验收中实际通过。

当前源码已执行：

| 范围 | 结果 | 证据边界 |
| --- | --- | --- |
| 完整 Vitest | 495 文件通过、3 文件跳过；6,494 项通过、18 项条件跳过，0 失败 | 受控并发完整重跑；不等于桌面事件流或真实供应商验收 |
| 附件存储分页专项 | 41/41 通过 | 覆盖分页预算、旧格式、原文与按需读取，不修改真实用户数据库 |
| 附件与聊天联动 | 7 文件 151/151 通过 | 覆盖编辑重发与普通正文负例 |
| 根 Node 脚本 | 44 文件 449/449 通过 | `.impeccable/review/v1400-node-scripts-magpie-20261207-120145/`，全部退出 0 |
| Magpie 与宿主 pnpm 补充 | 4/4、3/3 通过 | 同目录收据；仅本地协议与宿主启动检查 |
| 桌面验收编排 | 23/23 通过；smoke 语法检查通过 | 当前候选已进入真实 Electron 验收 |
| TypeScript 与 Biome | 两套类型检查通过；全仓 Lint 通过，1,079 文件 | 源码静态验证，不代替安装器现场测试 |
| 版本与入口 | 版本门 1.4.00、版本测试 28/28、`run-experimental.cmd --check` 通过 | 入口检查另有最终隔离 Electron 收据 |
| 当前资源预检 | `pnpm --filter @mingshen/desktop package:check` 退出 0：13,895 项资源、生产依赖与 1.4.00 版本通过 | 打包前资源检查；与安装器构建分开核验 |
| 差异空白 | `git diff --check` 通过 | 不覆盖工作区已有修改 |

完整 Vitest 的运行日志为 `.impeccable/review/v1400-attachment-final-vitest-20261207.log`。此前无限并发运行出现
Windows `EPERM` 与级联失败，另一次并行修改期间有两项历史大小断言失败；这两次均不是最终通过结果，
最终源码稳定后定向与受控并发完整重跑通过。历史失败收据不删除。根入口完整隔离桌面验收已在下方
“最终桌面验收”节记录。

## 定向与打包证据

本轮正式构建在交付前完成，更新 ZIP、安装器和插件的精确字节数及 SHA-256 见根目录 `AGENT.md` 第 130 节；
此处不把包自身的校验值嵌入被打包的验证文件，以免造成自指哈希。安装器未启动，仍不证明干净安装、覆盖升级或卸载。

| 范围 | 结果 | 边界 |
| --- | --- | --- |
| 版本身份门 | `node scripts/check-release-version.cjs`：1.4.00 通过；`check-release-version.test.cjs`：28/28 通过 | 只证明版本标记，不替代制品审计 |
| 更新器 | `update-service.test.ts` 与 `update-download.test.ts`：46/46 通过 | 覆盖旧版 Supabase 桥、1.4.00+ GitHub 路由及校验失败不回退；不访问真实发布 |
| 更新日志读取 | 中英文更新日志定向检查：5/5 通过 | 只证明随包日志版本、语义标记和读取路径，不替代最终完整回归 |
| Magpie 插件 | `agent.test.mjs`：4/4 通过；插件打包及版本门组合 34/34 通过 | 覆盖身份、模型去重／上限、动态上下文窗口与输出上限；不证明真实上游模型请求 |
| 正式构建 | 根 `package-win.cmd` 无参数自然退出 0，生成 1.4.00 x64 NSIS 安装器、外层更新 ZIP 与 sidecar | 更新 ZIP 结构、安装器副本、大小、SHA-256 和 sidecar 已静态核对；未启动安装器 |
| 发布 SQL | `supabase/publish-release-1.4.00.sql` 已写入 GitHub ZIP 直链和本次实际 ZIP 大小／SHA-256 | 静态匹配本地制品，未连接或执行 Supabase |
| 恢复副本工具 | `restore-database-backup.test.cjs`：8/8 通过 | 覆盖 schema 10、11、12、13 字节不变复制，拒绝未来 schema、损坏库、外键错误、活动 journal 和覆盖已有文件 |
| 结算恢复定向测试 | `run-settlement-reconciliation-service.test.ts`、`run-settlement-recovery-service.test.ts`、`run-settlement-recovery-ipc.test.ts`、`repository-settlement-recovery.test.ts`、`preload/index.test.ts`：5 文件 69/69 通过 | 覆盖精确队列项／请求 ID、理由与显式确认、IPC 边界、revision 冲突、事务恢复和确认后不重放；没有恢复面板渲染测试或真实 Electron 故障注入 |
| 资源预检 | 本轮已通过，见上节 | 当前 1.4.00 实际检查 13,895 项；与历史计数相同不表示复用历史证据 |
| 空白检查 | `git -c core.autocrlf=false diff --check`：通过 | 只检查差异空白错误，不证明功能正确 |

以上源码测试绑定本轮交付的 1.4.00 工作区；更新分流由单元测试验证，未向 GitHub 查询线上数据。

## 恢复入口源码审计

最新源码核对确认恢复入口已真实接线，位于「设置 → 快照与轨迹 → 中断结算与安全恢复」：
`SettingsDrawer.tsx` 渲染 `RunSettlementRecoveryPanel.tsx`；preload 暴露
`run-settlement-recovery:list` 与 `run-settlement-recovery:resolve`；`main/index.ts` 注册 IPC；
`app-services.ts` 构造并注入 `RunSettlementReconciliationService`。该页面只列出持久账本中
`needs_reconciliation` 的运行，恢复要求 8–1024 字符核对依据和显式确认，并重新校验 revision、持久阶段、
Runtime 终态和队列头。未知队列派发必须对当前精确 `itemId` 与 `requestId` 单独确认未发送；确认只清除派发标记，
保留消息正文、附件和配置快照，自动队列保持暂停，不重放消息。Runtime 缺失、非终态、跨会话、队列证据不完整
或无法安全观察时继续阻塞。8 字符下限避免空泛确认，1024 字符上限限制本地持久化、IPC 与界面证据规模；
这些长度限制不证明上游确实未收到请求。此节只证明源码接线和定向测试边界，不证明真实桌面崩溃后的端到端恢复已验收。

## 历史中间结果

- settlement service 与 settlement／schema／队列组合此前曾有定向检查通过，但迁移编号、备份合同和恢复接线
  随后仍有变更；这些结果不计入当前 1.4.00 发布门，也不替代最终完整回归。
- `.impeccable/review/v1400-final-vitest.json` 是一次**中间源码**完整 Vitest 失败收据：6,102 项通过、
  59 项失败、19 项跳过。失败既有 Windows junction `EPERM` 和超时，也有受保护写入恢复、Office 审批、
  验证重试及 IPC 错误码等断言差异，不能全部归因于环境。`runtime-governance.integration.test.ts` 此前
  一次定向执行为 29 通过、6 失败；须以对应后续复验结果判断现状。原始失败收据保留，不作为最终源码结果。
- 根实验入口桌面验收 `.impeccable/review/v1400-desktop-acceptance-2026-12-06T07-18-07-375Z-82547bdc/result.json`
  在中间构建 `b73f0654-61a6-4322-abbc-44f549dc573b` 上 `success=false`：smoke 退出码为 1，
  `goal-verification` 等待目标状态变为 `delivered` 时超时。206 项检查、66 张截图和 75 次本地模型请求是
  当次执行量，不表示验收通过。独立的 `root-launch-exit.json` 显示应用自然退出码为 0，只证明退出路径，
  不改变验收失败的结论；该收据也不代表最终源码或最终构建。同期 `desktop-smoke/failure-diagnostic.json`
  显示命令验收证据为 `unknown`，原因是未找到与该运行精确绑定的命令调用；不能仅以增加超时时间视作修复。

## schema 13 恢复合同

- 目标 schema 13 将目标、验收标准、证据关联、完成判定、持久验证记录、计划／团队绑定和
  `run_settlements` 结算账本并入同一次升级。
- schema 12 升级前创建 `.pre-v13-backup-*`；schema 1–11 保留 `.pre-v12-backup-*`，并在进入 schema 13 前另存 schema 12 的 `.pre-v13-backup-*`。中间迁移提交后失败时，较早的有效 `.pre-v12-backup-*` 可低于当前 schema，校验允许 schema 1 至当前版本；schema 13 的备份仍严格要求 schema 12。新库直接到 13，不生成空库备份。当前回归新增了“schema 10 备份保留、schema 11 已提交后重启继续”的用例。
- `restore-database-backup.cjs` 只接受 schema 1–13，验证完整性、外键与哈希后创建独立副本，不激活、
  不覆盖也不降级活动数据库。
- 1.3.x 程序不能打开 schema 13；回退时只能使用升级前已验证的 `.pre-v12-backup-*`／`.pre-v13-backup-*` 或目标版本兼容的完整配置。
- `run_settlements` 按 `pending_effects → tools_settled → processes_settled → office_settled →
  verification_settled → team_settled → claims_settled → checkpoint_settled → runtime_settled →
  completion_settled → session_settled → queue_settled` 推进。Runtime 后冻结真实终态意图；未知副作用会进入
  `needs_reconciliation`。应用的「设置 → 快照与轨迹 → 中断结算与安全恢复」页面已接入持久账本、IPC 和恢复服务；
  提交要求核对依据和显式确认，并重新校验 revision、持久阶段、Runtime 终态及队列头。未知队列派发必须针对当前
  精确 `itemId` 和 `requestId` 单独确认未发送；确认只解除派发标记，保留正文、附件和配置快照，自动发送保持暂停，
  不会重放消息。已通过的桌面验收覆盖目标合同、并行任务、附件编辑重发和四主题矩阵；未覆盖结算恢复每个崩溃写入边界。
- 队列处于 `sending` 但未观察到已接纳 run 时保持不确定，不自动重放；未完成 settlement 还阻止会话删除和
  保留清理。

## 未验证边界

- [ ] 对 schema 13 迁移／结算恢复执行逐写入边界双重崩溃注入，覆盖 `.pre-v12-backup-*` 中间提交与 `.pre-v13-backup-*` 恢复合同。
- [ ] 针对任意硬件、超长对话与超大仓库重新测量当前生产安装器中的帧间隔、长任务、内存、启动和响应；已有合成服务层数据不替代 UI 性能保证。
- [ ] 真实供应商请求、干净 Windows 安装、覆盖升级、卸载、代码签名和线上 GitHub Release／Supabase 执行尚未验证。

## 最终桌面验收

2026-12-07 根任务独占执行：

```text
node scripts/v1400-desktop-acceptance.mjs --run-after-root-clearance
success: true
checks: 238
captures: 91
modelRequests: 97
acceptance matrix: 16/16
goalPassed: true
buildId: 069145d9-62a1-4a10-85c0-52b48231d633
```

证据目录为 `.impeccable/review/v1400-desktop-acceptance-2026-12-07T07-24-15-026Z-0ed2928d/`，
完整结果为其中的 `result.json` 与 `v1400-acceptance.json`。本次真实 Electron 验收覆盖四主题日夜布局、
窗口隐藏／恢复、文件预览滚动、目标合同、全局 SubAgent 模型、多任务并行和附件历史编辑重发；smoke 无错误、
fixture 无错误、自然退出收据通过。该收据证明隔离桌面工作流，不证明干净安装、升级、卸载、真实付费供应商或线上发布。

## 性能证据边界

现有调度器合成报告 `.impeccable/review/v1392-scheduler-performance-1796494455814.json` 覆盖 100,000 条
运行与 20,000 条长历史消息；热查询 P95 约 2.48 ms，缓存刷新 P95 约 106.91 ms，空 SubAgent 分类存在
约 1.43 秒离群值。该报告直接测服务层，不包含 Electron IPC、绘制帧、真实用户仓库或完整 1.4.00 构建，
因此不能作为最终“无卡顿”或发布 SLO 的证明。

此前一轮完整 Vitest 曾取得 6,050 项通过、18 项跳过、0 失败，但之后仍有验证与恢复实现变更；
该数字只保留为历史中间结果，不能作为当前最终源码的通过证据。
