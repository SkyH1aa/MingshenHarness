# Agent Teams 与任务调度面板架构来源（1.3.92）

核对日期：2026-12-04。本文先记录已实读的上游实现与文档，再说明 Mingshen 的适配边界。实现及验收结果另见 [1.3.92 验证记录](VALIDATION_1.3.92.md)，不能以调研记录代替运行证据。

## 结论与来源身份

T3 Code 的实际公开仓库是 [pingdotgg/t3code](https://github.com/pingdotgg/t3code)。本轮 GitHub API 查询 `t3dotgg/t3code` 返回 404；它不能作为实现来源。固定研究修订为 [`8b88237213be616d336712f800f3c2bfef7524e3`](https://github.com/pingdotgg/t3code/tree/8b88237213be616d336712f800f3c2bfef7524e3)，提交时间 2026-12-04T10:25:07Z。研究使用公开源码和官方用户文档，没有访问用户账户或运行付费模型。

在这一固定修订的 contracts、orchestration-v2、provider-core 和用户文档中，能够核实的是父会话、原生/应用委派子任务、多线程通信、事件投影与可恢复工作流。没有找到可保存的命名团队、成员规则及团队模板的独立持久实体，因此本轮不宣称 T3 Code 已实现与用户要求完全相同的 Agent Teams。

WorkBuddy/CodeBuddy 官方则明确区分普通 Subagents 和 Agent Teams，并提供预先声明团队与成员规则的文档。其团队行为可作为本轮功能模型；其 CLI 文档不是开源运行时实现证据，也没有证明成员进程可以在崩溃后恢复。

| 来源 | 已核实能力 | 本轮使用方式 |
| --- | --- | --- |
| T3 Code 固定源码 | 命令回执、持久事件、读投影、执行 outbox、委派子会话、父级权限上限、停止与结果交付 | 沿用 Mingshen 已有同类运行设施，补团队配置与成员关联，不另造第二套模型循环 |
| WorkBuddy CLI Agent Teams 官方文档 | 主理人、独立成员上下文、共享任务列表、依赖、成员直接消息与广播、成员唤醒 | 参考团队与普通子任务并存的业务语义 |
| WorkBuddy IDE 团队与声明文档 | 安装不自动启用、按会话启用、保存主理人/成员/规则、查看成员真实会话 | 参考可复用团队配置与实际执行入口 |
| Beautiful UI Flowchart 免费 registry | 点阵画布、触发/条件节点、连接路径 | 依据 MIT 公开源码作局部适配 |
| AffectUI 九个公开 Pro 展示页 | 分支、成员、耗时、舰队、关系、交接、收件箱、泳道、线路图的信息组织 | 独立 React/CSS 实现，不使用付费源码、商店示例数据或受限素材 |
| Cult UI workloads / fluid-rendering / card-grid 展示 | 任务吞吐、节点与网格的表现 | 信息布局参考，使用实际本地状态，不复制展示源码 |

## T3 Code 可核实的实现

所有下列链接都固定到同一修订；路径和行号用于复查该份源码。

| 位置 | 核实内容 | Mingshen 适用约束 |
| --- | --- | --- |
| [docs/user/subagents.md](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/docs/user/subagents.md) | 区分 `delegate_task` 生成的可交互子线程与 provider-native 只读子线程；Stop 父线程也停止委派；子任务权限不能高于父级 | 团队成员必须关联真实子会话，保留普通 SubAgent；团队不能绕过父级审批或扩大工具权限 |
| [orchestrationV2.ts:985](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/packages/contracts/src/orchestrationV2.ts#L985) | 执行节点有 `id/threadId/runId/parentNodeId/rootNodeId`、类型、状态和真实起止时间 | 调度图使用稳定运行标识和真实父子关系，不能由展示卡片反向制造任务 |
| [orchestrationV2.ts:1111](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/packages/contracts/src/orchestrationV2.ts#L1111) | 子任务记录保留来源 `provider_native/app_owned`、子线程、模型、提示、结果、交付状态及终止状态 | 单 Agent、SubAgent、团队任务需可区分；完成一个 provider turn 不代表其后台子任务已结束 |
| [orchestrationV2.ts:2303](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/packages/contracts/src/orchestrationV2.ts#L2303) | `run/node/subagent/runtime-request/message` 等显式领域事件 | 面板读取已发生的持久状态/事件，显示真实等待审批、失败和完成 |
| [orchestrationV2.ts:2462](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/packages/contracts/src/orchestrationV2.ts#L2462) | ThreadProjection 聚合 runs、attempts、nodes、subagents 与 provider 状态 | 面板使用轻量摘要和按需明细，避免每个视图加载所有对话正文 |
| [orchestrationV2.ts:3437](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/packages/contracts/src/orchestrationV2.ts#L3437) | 命令包含 `commandId`；创建线程与初始消息可原子提交；停止可涵盖所有委派 | 发送、停止和团队成员关联应有幂等身份，避免 UI 重渲染重复派发 |
| [EventSink.ts:801](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/apps/server/src/orchestration-v2/EventSink.ts#L801) | `commitCommand` 同一 SQL 事务保留命令回执、事件、投影和 outbox；提交后通知 worker/发布事件 | 团队定义与运行快照分开；实际副作用不能由 renderer 本地动画触发 |
| [EventSink.ts:320](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/apps/server/src/orchestration-v2/EventSink.ts#L320) | 先记录提交结果，串行提交/发布，避免客户端丢掉早序号 | 面板刷新不能覆盖更新状态或按重复事件累计用量 |
| [CommandReceiptStore.ts:43](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/apps/server/src/orchestration-v2/CommandReceiptStore.ts#L43) | 命令回执记录 accepted/rejected、aggregate、resultSequence 与错误 | 重试同一命令返回既有结果，不因网络重试再启动成员 |
| [EffectOutbox.ts:225](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/apps/server/src/orchestration-v2/EffectOutbox.ts#L225) | 先持久化执行意图，提交后唤醒；claim/retry/succeed/fail 与进程丢失协调 | 重启后展示可恢复状态；不擅自重放已产生副作用的成员操作 |
| [ThreadCommandExecutor.ts](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/apps/server/src/orchestration-v2/ThreadCommandExecutor.ts) | 按线程的 KeyedLock 和独立删除锁 | 团队更新、退出、停止与子任务结算需要沿用当前串行边界 |
| [delegatedTaskModes.ts:39](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/apps/server/src/mcp/delegatedTaskModes.ts#L39) | 解析成员运行模式，拒绝高于 parentMode；供应商不支持时明确失败 | 团队规则是普通指令，不是权限授权，配置引用也不能提升权限 |
| [orchestrator/tools.ts:92](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/apps/server/src/mcp/toolkits/orchestrator/tools.ts#L92) | `delegate_task/task_status/task_cancel/t3_thread_send/t3_thread_wait`；完成结果交付与后台等待有明确语义 | 成员复用现有 Agent/SubAgent 执行、消息和停止入口，不另启无治理 CLI |
| [subagentProjection.ts](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/packages/provider-core/src/server/subagentProjection.ts) | 将子任务/子线程状态投影回父线程，考虑仍在运行的后代与结果交付 | 团队状态必须等待实际成员结算，不以主理人文字中的“完成”判定 |
| [docs/user/workflows.md](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/docs/user/workflows.md) | 可恢复 TypeScript workflow、step checkpoint、并发池/FIFO、人工问题与失败暂停；服务在线时才推进 | 可借鉴状态/依赖/检查点；本轮不宣称已接入 T3 workflow 语言或跨机器服务 |

T3 根 [LICENSE](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/LICENSE) 是 MIT，Copyright (c) 2026 T3 Tools Inc。本轮以上是架构研究与行为参考，没有将 T3 源文件、服务或 provider runtime 拷入 Mingshen；不得因此声称兼容 T3 协议或获得其品牌授权。

## WorkBuddy 官方文档与边界

实读页面：

- [CLI Agent Teams](https://www.workbuddy.cn/docs/cli/agent-teams)
- [IDE 团队模式](https://www.workbuddy.cn/docs/ide/Features/Team)
- [IDE 声明团队](https://www.workbuddy.cn/docs/ide/Features/Team-Declaration)
- [WorkBuddy 新建任务栏](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Task-Bar)

CLI 文档明确：team-lead 拆解、分配与汇总；teammates 有独立上下文；共享任务表支持待处理/进行中/完成、依赖和自主认领；mailbox 支持直接消息、广播、关闭请求/响应及计划审批；用户可绕过领导与成员直接对话，已完成成员收到消息可再次唤醒。普通子代理则主要将结果报告给父代理，两者不是同一概念。

IDE 文档进一步明确：安装团队不会自动启用或切换当前会话；团队选择只影响当前会话；可以预存主理人统筹规则和成员职责。声明采用 `.codebuddy-plugin/plugin.json` 的 `expertType: "team"`、`agentName/teamInfo/members`、`agents/*.md` 与 `settings.json`。这证明可复用团队声明的产品模式，但 Mingshen 不导入或执行该私有运行时格式。

CLI 文档的已知限制包括：`/resume` 和 `/rewind` 不恢复成员、任务完成状态可能滞后、每个会话一个团队、不支持嵌套团队、权限在生成时确定。其委派模式还存在领导仅协调而成员使用 default 工具权限的特殊规则。Mingshen 不照搬这一权限例外：现有请求批准/完全访问、父级上限、只读 Plan 与不能递归生成 SubAgent 的边界继续有效。

文档路径记录本地配置与信箱不等于持久成员进程可恢复，也不能据此推断 SQLite 事务、锁、崩溃一致性或自动合并行为。没有公开源文件作为这些内部实现的证据。本轮不会复制文档示例为内置系统提示词、连接 WorkBuddy 服务或借用其品牌素材。

## Mingshen 本轮落地原则

1. 团队配置保存名称、总规则、主理人及成员引用；成员可引用已有 Agent/SubAgent profile 并增加角色规则。启动时固化配置快照，后续编辑不悄然改写已经开始的成员。
2. 在当前对话显式启用团队，未启用时使用原有单 Agent/SubAgent 路径。普通子任务能力保留；团队成员也不能递归创建新团队。
3. 团队主理人及成员使用现有 ChatService、模型配置、审批、运行标识、事件与任务存储；共享目标、消息或角色文字不扩大权限。
4. 调度面板从本地跨会话摘要组合单 Agent、SubAgent 和团队任务。详情跳转到真实会话；任务状态、Token、工具和起止时间只展示实际记录。
5. 界面只展示已返回的可见摘要和真实工具事件，不生成模型内部思维。重启、停止、失败、等待审批与排队必须各有真实状态，不能用动画表现成功。
6. 列表查询、消息内容和图节点有明确上限，摘要先行、细节按需读取；大仓库文件与长对话正文不能随调度面板的每次刷新整量加载。

这些是实现要求，实际完成范围与未验证项以本轮验证记录和当前源码为准。

## 调度面板的十一种视图

公开 AffectUI 页面展示属于付费 Pro 组件。以下映射仅用公开可见视觉、状态维度和文字描述，由本地实际任务数据独立实现；没有下载或规避权限取得 Pro 源码，没有复用其商店截图、图标、头像、示例任务或品牌图。

| 视图参考 | 本地用途 |
| --- | --- |
| [Beautiful UI Flowchart](https://www.beautifului.dev/#flowchart) | 计划节点、条件与真实依赖连线 |
| [Agent Branches](https://www.affectui.com/components/agent-branches) | 父运行到 SubAgent/团队成员的分支 |
| [Agent Crew](https://www.affectui.com/components/agent-crew) | 团队主理人、成员与角色 |
| [Agent Flame Graph](https://www.affectui.com/components/agent-flame-graph) | 实际运行的时间区间与耗时 |
| [Agent Fleet](https://www.affectui.com/components/agent-fleet) | 跨会话任务状态总览 |
| [Agent Graph](https://www.affectui.com/components/agent-graph) | 会话、运行及成员关系 |
| [Agent Handoff](https://www.affectui.com/components/agent-handoff) | 真实任务交接与父子关系 |
| [Agent Inbox](https://www.affectui.com/components/agent-inbox) | 需要用户处理或查看的任务入口 |
| [Agent Lanes](https://www.affectui.com/components/agent-lanes) | 排队、运行、等待与结束泳道 |
| [Agent Metro Map](https://www.affectui.com/components/agent-metro-map) | 按时间/任务状态连接的执行路线 |
| [Cult Fluid AI Workloads](https://www.cult-ui.com/docs/components/fluid-ai-workloads) | 实际工作负载、成员与工具计数的紧凑视图 |

[Cult Illustration Fluid Rendering](https://www.cult-ui.com/docs/components/illustration-fluid-rendering) 与 [Illustration Card Grid](https://www.cult-ui.com/docs/components/illustration-card-grid) 同时作为排版参照，没有复制上游展示源或插入虚构业务数据。各视图不是独立的执行引擎，也不会因打开视图启动模型请求。

Beautiful UI 免费源码入口为 [flowchart.json](https://www.beautifului.dev/r/flowchart.json)，其 `components/primitives/Flowchart.tsx` 公开于 MIT 许可下。2026-12-04 下载的 registry UTF-8 正文 SHA-256 为 `e63ecaca58d5254899772523ef6681ff6220b986cc186ade82563cf5885aa1e9`。网站没有提供本次文件的公开 Git commit，故使用 URL、日期与内容哈希固定，不编造版本。适配点阵画布、触发/条件节点与路径结构，数据、语义、可访问性、样式与生命周期由本地组件提供；不引入 registry foundation 的整套全局样式。完整 MIT 声明见 [第三方声明](../THIRD_PARTY_NOTICES.md)。

## 新纯色主题的组件来源

「两仪」日白/夜黑与「魅紫」日粉/夜深紫为纯色主题，不加载动态背景。这不改变原主题的业务功能。新交互来源的实际采用和参考范围如下，完整许可见 [第三方声明](../THIRD_PARTY_NOTICES.md)。

| 来源 | 固定修订/入口 | 适配范围 |
| --- | --- | --- |
| Inspira Interactive Hover Button | `unovue/inspira-ui@cc384ec9d240bbbadb6b8e7375d20d3657f071a7` 的 `app/components/inspira/ui/interactive-hover-button/InteractiveHoverButton.vue` | 扩张点、双标签位移与箭头替换，原生按钮和业务行为本地保留 |
| Cult Organic Button | `nolly-studio/cult-ui@d71b1428b811c2779d46ea41b7ef8c9f9c9991c2` 的 `apps/www/registry/default/ui/organic-button.tsx` | Ascending/Descending 两段公开 SVG wall 曲线及分体按钮结构，端帽由本地 CSS 提供；不导入 Slot/CVA 或 demo 数据 |
| Animata Menu Animation | [固定源码](https://github.com/codse/animata/blob/593eeab172a7c592b7d4ba995178f30fac46e262/animata/list/menu-animation.tsx)；[公开 registry](https://animata.design/r/list/menu-animation.json) SHA-256 `c3d9cd61b8e212605ee0aded2544b1f5a90f5767a1a26adca3c5b0a7cf7f5f02` | 思考等级菜单的箭头淡入/横移与文本位移；实际 menuitemradio、焦点、Portal 与选择本地实现。registry 正文与固定源在忽略换行格式和末尾空白后相同；当前 main `34f8e43cda478717476c5e8d097f3a1bfd272aa9` 有后续修改，不混作同一快照 |
| React Bits SpotlightCard | [固定源码](https://github.com/DavidHDev/react-bits/tree/5427a690fb5f489113f83cbfbde0f29e7f345e0c/src/ts-default/Components/SpotlightCard) | 仅参考指针局部径向光照技法，本地一次 rAF 消费的事件委托；不复制整个组件或其动画实现 |

上述公开 Registry 的 Cult、Inspira 与 Animata 组件内容已同固定仓库源逐一比较，忽略换行格式和末尾空白后相同。AffectUI 的付费展示与这些 MIT 免费源不是同一许可来源。以上来源记录不表示整包法律许可、安装发布或性能验收已经完成。
