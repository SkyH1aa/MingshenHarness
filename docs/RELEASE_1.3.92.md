# Mingshen Harness 1.3.92

## Windows 发布版 / Windows Release

发布日期：**2026-12-05**。主程序与配套 Magpie 连接插件统一为 **1.3.92**。提供 Windows x64 安装器、更新 ZIP、独立连接插件与发布 SQL；下载是否可用以维护者上传后的 Releases 列表为准。更新 ZIP 内包含安装器，供应用更新使用。实际检查收据与覆盖范围见[本版验证记录](VALIDATION_1.3.92.md)。

Release date: **2026-12-05**. The application and matching Magpie connector use **1.3.92**. Distribution includes a Windows x64 installer, installer update ZIP, standalone connector and release SQL. Public availability depends on the maintainer's uploaded assets. The [validation record](VALIDATION_1.3.92.md) records actual checks and coverage.

### 供应商与模型搜索 / Provider And Model Search

对话中的模型菜单和「设置 → 供应商与模型」均可搜索供应商名称、模型显示名或 ID，空格关键词可跨字段组合。对话中支持方向键和回车选择，设置中保留被筛走供应商尚未保存的编辑，也可查找已拉取但未配置的模型。

Both the chat model picker and Settings search provider names, model display names and IDs, including space-separated terms across fields. Chat supports arrow keys and Enter selection. Settings preserves unsaved provider edits through filtering and searches fetched models that are not yet configured.

### 智能体团队 / Agent Teams

团队是按 Code／Work 主会话启用的附加协作方式，保留单 Agent 和普通 SubAgent。模型行下方可新建团队，从已有 Agent／SubAgent 配置中添加 1–8 名成员，设置全队规则、个人职责和规则。启用开关本身不发请求；下一次发送时，宿主为每名快照成员发起真实子任务，复用现有并发、模型、审批、取消和工作区写入保护，再由主 Agent 汇总。当前运行的快照不随编辑改变；配置或选择改变后，旧队列项会被阻断，需删除该项并按新配置重新加入队列，不静默套用新规则。团队规则不能授予额外权限，成员调用可能增加用量。

Teams add opt-in coordination to root Code/Work conversations without replacing a single agent or ordinary SubAgent delegation. Below the model row, create a team of 1–8 existing Agent/SubAgent profiles with shared rules and individual responsibilities. The switch alone sends no request. On the next send, the host dispatches real child tasks for captured members through existing concurrency, model, approval, cancellation and workspace-write controls, and the main Agent integrates the results. Editing does not mutate an active snapshot. A configuration or selection change blocks an older queued item: remove it and enqueue it again under the new configuration; its rules are never silently replaced. Rules grant no extra permissions, and member calls can increase usage.

先核对 [T3 Code / WorkBuddy 调研与架构](AGENT_TEAMS_ARCHITECTURE_1.3.92.md) 中的来源和能力边界，再把可复用的持久任务、实时事件与受控委派映射到本仓库。不能把参考产品的计划、付费功能或未公开实现写成本项目已经复刻的能力。

The [T3 Code / WorkBuddy research and architecture](AGENT_TEAMS_ARCHITECTURE_1.3.92.md) separates verified sources from product claims before mapping durable tasks, live events and controlled delegation into this repository. Plans, paid features or unpublished implementations in a reference product are not represented as replicated functionality here.

### 调度面板 / Scheduler

首页新增打开调度面板的入口，集中查看单 Agent、带子任务的运行和启用团队的任务。视图使用真实会话、运行、任务和事件，不靠定时器补造进度。全局列表先读取摘要；选中任务后再加载有界详情，保留会话跳转和原有停止／审批流程。

Home adds a scheduler entry for single-agent runs, runs with children and team-enabled tasks. Views use actual conversations, runs, tasks and events rather than timer-generated progress. Global lists load summaries first and bounded detail on selection, preserving conversation navigation and existing stop/approval flows.

11 个视图为任务收件箱、Agent 舰队、计划流程图、并行分支、团队成员、耗时火焰、工具网络、交接记录、执行泳道、事件线路和工作负载。可按任务类、状态和文字筛选，列表每页 40 条，选中详情最多 128 条事件，图示最多 24 项并显式提示截断。只观察与导航，不另造审批、重试或停止链路。

The eleven views are the task inbox, Agent fleet, plan flowchart, parallel branches, team crew, duration flame, tool network, handoffs, execution lanes, event routes and workloads. Filter by category, status and text; lists use pages of 40, selected detail holds up to 128 events and diagrams up to 24 records with truncation notices. The panel observes and navigates; it does not create another approval, retry or stop mechanism.

常用入口为任务收件箱、计划流程图和执行泳道，其余八个视图位于「更多视图」。列表集中显示任务、负责人和状态；运行时间集中在执行泳道、耗时火焰和展开的执行事件中。

The inbox, plan flowchart and execution lanes are directly available; eight other views open from More views. Lists focus on tasks, owners and status. Timing appears in lanes, duration flame and expanded events.

右上「刷新任务」重读当前有界列表与已选详情；「更新于」只在列表读取成功后变化。失败保留旧数据和时间并报错。同一查询刷新保留列表、选择与展开状态，换筛选／页码不暂用旧结果。相关运行事件合并刷新，逐 token 增量不触发，隐藏后恢复可见再处理待刷新状态；不新增固定轮询，计数缓存仍最多 5 秒。

**Refresh tasks** reloads the bounded list and selected detail. **Updated** changes only after a successful list read; failures retain the earlier data and timestamp with an error. Refreshing the same query preserves the list, selection and expanded state, while a changed filter/page does not display old results as new. Relevant run events are coalesced, token deltas do not refresh the panel, and updates needed while hidden are applied on return. There is no fixed polling; aggregate counts retain their up-to-five-second cache.

布局参考 Beautiful UI Flowchart、Affect UI 的调度模式与 Cult UI 的工作负载插图。Affect UI 是付费参考，本项目不提取、分发或冒充其付费源码；使用本地独立组件与明确许可的原语。具体选用的视图、适配程度和来源见[检查单](RELEASE_CHECKLIST_1.3.92.md)与[第三方声明](../THIRD_PARTY_NOTICES.md)，不将参考名称或静态占位图当作真实运行验收。

The layout references Beautiful UI Flowchart, Affect UI scheduling patterns and Cult UI workload illustrations. Affect UI is a paid reference: this project does not extract, distribute or claim its premium source. Local components and explicitly licensed primitives implement the views. The [checklist](RELEASE_CHECKLIST_1.3.92.md) and [notices](../THIRD_PARTY_NOTICES.md) record chosen views and adaptation boundaries; a reference label or static placeholder does not establish a working runtime.

### 会话与快照 / Conversations And Snapshots

顶部 Code／Work／Chat 导航分别记住各模式最近访问的独立会话。首次进入优先当前工作区的同模式主会话，再选该模式其他已有主会话；没有时显示空首页。另一对话运行时仍可切换并发送，不修改原会话模式、不取消后台任务。草稿、附件、队列、审批和停止目标按会话隔离，未保存编辑与离开保护仍有效。

Top-level Code/Work/Chat navigation remembers an independent last-visited conversation for each mode. On first entry it prefers a matching root conversation in the current workspace, then another existing root of that mode; otherwise it opens an empty home. Other conversations can keep running while you navigate and send. The original mode and background run remain unchanged. Drafts, attachments, queues, approvals and stop targets remain conversation-specific, with unsaved-edit and leave guards retained.

「设置 → 运行轨迹」新增默认开启的「自动创建完整工作区快照」。关闭仅跳过潜在首次修改前的整目录复制；Git 基线、受管理文件检查点、恢复前安全快照、数据库备份与已有快照不受影响。空闲且有目录的 Code／Work 对话，包括可交互子会话，可用 `/snapshot` 手动创建；无需 Git，但仍检查真实路径、父任务／审批、写入、恢复及目录重叠。已开始的自动复制不会因关闭设置被取消。

**Settings → Run traces** adds the default-on **Automatically create full workspace snapshots** option. Turning it off skips only the whole-directory copy before a potential first modification; Git baselines, managed-file checkpoints, pre-restore safety snapshots, database backups and existing snapshots remain. Idle Code/Work conversations with a workspace, including interactive children, can run `/snapshot` manually without Git, subject to real-path, parent-task/approval, write, restore and overlapping-directory checks. Turning the option off does not cancel a copy already started.

### 长历史与上下文 / Long History And Context

导入长历史有界恢复并保留完整最新输入和工具边界；确证为导入来源的超长旧纯文本可使用标注首尾摘录，中段明确未参与摘要，原文不改不删。满八段或摘要预算满时可重整基线，失败阶段不采用半截摘要。独立压缩输入按其自身模型窗口；合并摘要仍按主窗15%工作预算，提示词明确20%外层硬限。主模型最终估算输入最多85%主窗，余量留输出，不额外重复扣15%。CTX单列历史摘要估算，不把总上下文当作摘要。

Imported long history restores within bounds while preserving the complete latest input and tool boundaries. Confirmed imported old plain text may use labeled beginning/end excerpts, with the middle explicitly not summarized and originals untouched. Full segment/budget states can rebase the summary; a failed stage never adopts a partial result. Independent compaction input uses its model's own window. Combined summaries retain the main window's 15% working budget and an explicit 20% outer limit in the prompt. Main-model final estimated input is limited to 85% of its window, leaving output room without a second 15% deduction. CTX lists the summary estimate separately from total context.

### 四种主题 / Four Styles

| 风格 / Style | 日间 / Day | 夜间 / Night | 背景 / Background |
| --- | --- | --- | --- |
| 简约 / Simple | 中性浅色；正文纯白 | 中性深色；正文纯黑 | 保留小方块；空首页全幅，已有内容时两翼渐隐至纯色阅读面 / Existing cubes: full on empty home, fading sides with content |
| 光轨 / Orbit | 朱红橙色反光 | 深色青紫霓虹反光 | 保留三种按会话选择的场景与粒子 / Existing per-conversation scenes and particles |
| 两仪 / Liangyi | 纯白 | 纯黑 | 无动态或图片背景 / No animated or image background |
| 魅紫 / Meizi | 粉色 | 深暗荧光紫 | 无动态或图片背景 / No animated or image background |

两种纯色主题覆盖整个应用的导航、对话、项目、任务、工作站、生图和设置。它们不复用简约方块或光轨壁纸；按钮和聚光只做有限的指针／键盘反馈，思考等级从当前模型实际支持的档位选择。关闭动效、减少动效和系统高对比回退仍须有效。

The two solid styles cover navigation, conversations, projects, tasks, the workstation, Image Studio and settings. They do not inherit Simple cubes or Orbit wallpaper. Buttons and spotlights provide bounded pointer/keyboard feedback; reasoning choices remain the actual levels supported by the selected model. Motion-off, reduced-motion and system-contrast fallbacks remain in effect.

两仪／魅紫的空首页标题从首句开始，轮换十一句文案及折叠、分片、模糊、打字、乱序、解密六种有界文字效果；只使用 DOM／CSS，不增加视频、粒子或动态背景。草稿、IME、选区、当前会话运行、隐藏或显示保护时保留全文静态，后台其他会话运行不单独暂停。简约／光轨原有标题组合保留。

Solid-style empty homes rotate eleven phrases through bounded fold, split, blur, typing, shuffle and decryption effects using DOM/CSS only, without video, particles or animated backgrounds. Drafts, IME, a reading selection, the current run, hidden state or display protections retain the full static title; other conversations' runs do not by themselves pause it. Simple and Orbit retain their existing effect sets.

所有主题的空首页 Logo 菜单都可显示、重播或隐藏 Haiming 签名，重播完成一次约 1.9 秒的本地书写后静止；新空会话 15% 自动显示概率不变。简约／光轨的零画布生图五随机场景与有限图片拖尾不再因后台对话繁忙或当前图片生成计数停止；创建画布、离开、真实弹窗／拖放及偏好、可见性、电源保护仍清理或暂停。两种纯色主题不加载空生图装饰。

Every style's empty-home logo menu can show, replay or hide Haiming's signature. Replay draws locally once for about 1.9 seconds, then stays static; the 15% automatic chance for new empty conversations is unchanged. Simple/Orbit no-canvas Studio scenes and bounded image trails no longer stop solely because another conversation is busy or images are generating. Canvas creation, leaving, actual dialogs/file drops and motion, visibility or power protections still clean up or pause them. Solid styles do not load these Studio decorations.

光轨修复的目标是让卡片稳定使用当前日夜反射材质，避免旧冰蓝玻璃样式覆盖现行朱红橙／青紫色板。正文、Diff、审批和危险确认保持可读实色，不给窗口根节点或阅读区域添加倾斜。

The Orbit fix makes cards consistently use the current day/night reflective material instead of stale ice-blue glass overrides. Reading surfaces, diffs, approvals and destructive confirmations retain legible solid surfaces. Neither the window root nor reading content receives tilt transforms.

### 源码复验入口 / Source Verification Entry

1. 保存工作，正常退出旧实验版窗口和托盘实例。双击根目录 `run-experimental.cmd`，等待它完成当前源码构建，不启动旧 out。
2. 在设置中分别选择四种风格并重载，再核对日间／夜间。运行中的任务必须先完成或手动停止，不通过重载强停任务。
3. 使用隔离模型夹具或自己的模型配置分别检查单 Agent、普通子任务和显式启用的团队；不要用真实密钥制作公开截图或测试夹具。
4. 从首页打开调度面板，检查相同任务与实际对话记录一致，再验证筛选、详情、返回会话和错误／空态。
5. 核对长对话、大仓库、流式输入与调度面板并用时的延迟、帧间隔和加载预算。源码预算和目标帧率不等于任意设备零卡顿的保证。

1. Save work and exit old experimental windows and tray instances normally. Run the root `run-experimental.cmd`; it must build this checkout rather than open stale output.
2. Select each style, reload, and inspect day/night. Finish or explicitly stop active tasks before reloading; reload does not stop work for you.
3. Exercise a single agent, ordinary children and an explicitly enabled team using isolated fixtures or your own provider. Do not put real keys into public screenshots or fixtures.
4. Open Scheduler from Home, match its task records to the real conversation, and check filters, detail, navigation, errors and empty states.
5. Measure input delay, frame intervals and loading budgets with long conversations, large repositories, streaming and the scheduler. Source limits and target cadence do not promise zero latency on every device.

源码实验配置默认使用 `%LOCALAPPDATA%\MingshenHarnessExperimental`；显式 `MSH_USER_DATA_DIR` 优先，只应指向独立测试目录。`run-experimental.cmd --check` 仅检查 Node、pnpm 和数据路径，不构建、不启动。正式安装用户使用 Windows 安装器；升级前保存工作、备份本地数据并完全退出程序，包括托盘实例。原子图标与协议修订号 `2026-11-04.3` 保持不变。

The default source-experiment profile is `%LOCALAPPDATA%\MingshenHarnessExperimental`; an explicit `MSH_USER_DATA_DIR` takes precedence and must remain separate from everyday data. `run-experimental.cmd --check` checks Node, pnpm and the profile path without building or launching. Windows users install with the installer. Before upgrading, save work, back up local data and fully exit the app, including its tray instance. The atom icon and policy revision `2026-11-04.3` remain unchanged.
