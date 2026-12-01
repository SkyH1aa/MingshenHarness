# Agent 工作流公开源码参考

本文记录长会话、上下文恢复、子 Agent 协作和工具副作用处理的公开源码参考。链接固定到调研时核验的提交；它们描述的是对应提交中可见的行为，不代表所有版本或商业产品的完整实现。本文中的本项目要点是设计和验收依据，实际交付状态以源码与[1.3.8 验证记录](VALIDATION_1.3.8.md)为准。

## 公开来源

| 项目 | 核验的仓库及提交 | 范围 |
| --- | --- | --- |
| Codex | [openai/codex · ae78265](https://github.com/openai/codex/tree/ae78265f08244e7543e783f217a8b07102653208) | OpenAI 公开的 Codex 源码。 |
| ZCode | [zai-org/ZCode · a4b4445](https://github.com/zai-org/ZCode/tree/a4b4445141eb7d3b3e99eada9292775383bfc44e) | Z.ai 公开的 coding agent harness，包含 CLI 和桌面源码；不推断其他私有服务。 |
| T3 Code | [pingdotgg/t3code · af4208e](https://github.com/pingdotgg/t3code/tree/af4208eb0a13422ea57bb58032ba99b6670426d4) | T3 Code 的公开仓库。 |
| OpenCode | [anomalyco/opencode · 20c6a0a](https://github.com/anomalyco/opencode/tree/20c6a0a4973167857dd4c05f2f3aae85ad7695d8) | OpenCode 的公开仓库，核验时为 `dev` 分支提交。 |
| Trae Agent | [bytedance/trae-agent · e839e55](https://github.com/bytedance/trae-agent/tree/e839e559ac61bdd0e057c375dd1dee391fee797d) | 开源 Trae Agent，不等同于商业 Trae IDE。 |

## 长会话与有效上下文

- Codex 的[历史读取](https://github.com/openai/codex/blob/ae78265f08244e7543e783f217a8b07102653208/codex-rs/thread-store/src/local/thread_history/read.rs#L102-L197)提供轮次和条目的游标分页，[分段读取](https://github.com/openai/codex/blob/ae78265f08244e7543e783f217a8b07102653208/codex-rs/thread-store/src/local/thread_history/segment_paging.rs#L323-L374)使用 lineage segment 和 SQLite 有序游标。该路径不证明所有旧数据或请求都自动分页。
- T3 Code 的[历史选页](https://github.com/pingdotgg/t3code/blob/af4208eb0a13422ea57bb58032ba99b6670426d4/apps/server/src/orchestration-v2/threadHistoryPaging.ts#L10-L25)同时考虑轮次、条数与编码字节，工作记录可延迟加载；[单个超大行允许超过目标字节预算](https://github.com/pingdotgg/t3code/blob/af4208eb0a13422ea57bb58032ba99b6670426d4/apps/server/src/orchestration-v2/threadHistoryPaging.ts#L361-L370)。其[快照编码](https://github.com/pingdotgg/t3code/blob/af4208eb0a13422ea57bb58032ba99b6670426d4/apps/server/src/orchestration-v2/threadSnapshotBody.ts#L214-L267)分批编码、让出执行时间并分块输出。
- Codex [重建上下文](https://github.com/openai/codex/blob/ae78265f08244e7543e783f217a8b07102653208/codex-rs/core/src/session/rollout_reconstruction.rs#L62-L89)时，仅在最新压缩记录完整可用时从该位置回放；否则回退到提供的完整输入。这是语义保护，不证明回退 I/O 一定有界。
- OpenCode 的[压缩实现](https://github.com/anomalyco/opencode/blob/20c6a0a4973167857dd4c05f2f3aae85ad7695d8/packages/core/src/session/compaction.ts#L347-L352)可提前生成摘要，真正需要压缩前保留原前缀；[使用前检查历史锚点与尾部长度](https://github.com/anomalyco/opencode/blob/20c6a0a4973167857dd4c05f2f3aae85ad7695d8/packages/core/src/session/compaction.ts#L429-L443)。
- ZCode 的[压缩持久化](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/apps/zcode-cli/packages/core/src/runtime/methods/compact-persistence.ts#L199-L226)用操作 ID 和有效边界区分重启后已完成及中断的压缩；[摘要及边界写入](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/apps/zcode-cli/packages/core/src/runtime/methods/compact-persistence.ts#L288-L396)有对应失败清理。其[工具结果微压缩](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/apps/zcode-cli/packages/core/src/compact/microcompact.ts#L128-L169)与全文摘要是不同步骤。

对 MingshenHarness 的设计与验收要点：原始持久历史作为权威；会话列表、首屏、后续页和模型请求准备均检查真实的读取及序列化成本，不能只在界面截断已完整加载的数据。压缩摘要需绑定可核验的历史锚点和配置；历史改写、操作中断或边界无效时不能将不完整摘要当作成功结果。重启后的有效上下文应由有效摘要及其后的消息重建，并与实际发送内容一起验证。大消息、停止响应、切换会话及懒加载还需用真实大小的隔离夹具测量。

## 父子 Agent 协作

- ZCode 的[后台子任务启动](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/apps/zcode-cli/packages/core/src/subagent/runner.ts#L690-L787)登记任务并等待启动就绪后返回，不等待子任务最终完成。[子事件转发](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/apps/zcode-cli/packages/core/src/runtime/methods/subagent.ts#L428-L463)向子任务订阅转发事件，只向父视图镜像部分活动，避免重复持久化。
- Codex 的[子任务等待](https://github.com/openai/codex/blob/ae78265f08244e7543e783f217a8b07102653208/codex-rs/core/src/tools/handlers/multi_agents_v2/wait.rs#L51-L93)等待邮箱活动、用户新输入或超时；超时本身不取消子任务。[完成通知](https://github.com/openai/codex/blob/ae78265f08244e7543e783f217a8b07102653208/codex-rs/core/src/agent/control/completion.rs#L93-L137)按子树路由到父任务队列。
- T3 Code 的[协作工具](https://github.com/pingdotgg/t3code/blob/af4208eb0a13422ea57bb58032ba99b6670426d4/apps/server/src/mcp/toolkits/orchestrator/tools.ts#L92-L130)为委派任务使用独立上下文并返回任务 ID；其[用户文档](https://github.com/pingdotgg/t3code/blob/af4208eb0a13422ea57bb58032ba99b6670426d4/docs/user/subagents.md#L3-L21)说明父任务停止传播及子任务权限边界。
- ZCode 在[子任务未完全结算时保持活跃状态](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/apps/zcode-cli/packages/core/src/subagent/runner.ts#L178-L195)，并以执行身份防止[迟到事件复活已停止任务](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/apps/zcode-cli/packages/core/src/subagent/runner.ts#L342-L382)。

对 MingshenHarness 的设计与验收要点：派发后及时返回身份，父任务优先推进无依赖工作；只有需要结果或没有独立工作时才等待，等待应可限时且不取消子任务。完成通知应与真实终态和持久结果区分；停止与迟到结果绑定真实运行身份。需要通过轨迹检查模型工具调用顺序、同批等待是否挡住独立操作以及真实并行，而不是仅凭提示词认定父任务一定会继续工作。共享目录、子任务权限与用户选择的隔离方式保持现有约束。

## 恢复与无副作用结果

- T3 Code 的[恢复队列](https://github.com/pingdotgg/t3code/blob/af4208eb0a13422ea57bb58032ba99b6670426d4/apps/server/src/orchestration-v2/EffectOutbox.ts#L150-L174)区分明确可重放和绑定进程的操作；[执行后持久结算失败](https://github.com/pingdotgg/t3code/blob/af4208eb0a13422ea57bb58032ba99b6670426d4/apps/server/src/orchestration-v2/EffectWorker.ts#L935-L943)也只重排明确安全的类型。
- ZCode 的[待发送状态处理](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/packages/ui/src/v4/pendingCommandRegistry.ts#L263-L334)区分已接收、重复、未知和服务明确报告的重启丢弃；相应[恢复界面](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/packages/ui/src/v4/PendingCommandRecoveryBanner.tsx#L16-L43)由用户选择重发或忽略输入，不代表自动重放工具副作用。
- ZCode 的[重启子任务对账](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/apps/zcode-cli/packages/core/src/runtime/methods/background-notifications.ts#L451-L535)对符合条件的未完成后台任务生成中断通知，要求先检查文件变化再决定是否重派；可见逻辑使用时间戳判断，不能据此宣称跨进程场景已经严格证明。
- OpenCode 的[重启实现](https://github.com/anomalyco/opencode/blob/20c6a0a4973167857dd4c05f2f3aae85ad7695d8/packages/core/src/session/execution/restart.ts#L39-L79)明确采用至少一次语义，不能保证外部副作用不重复。MingshenHarness 保留人工核实未知副作用的要求，不应直接套用自动重放。
- Trae Agent 的[主循环](https://github.com/bytedance/trae-agent/blob/e839e559ac61bdd0e057c375dd1dee391fee797d/trae_agent/agent/base_agent.py#L147-L178)和[工具并发](https://github.com/bytedance/trae-agent/blob/e839e559ac61bdd0e057c375dd1dee391fee797d/trae_agent/tools/base.py#L238-L244)提供步骤可观测性的参考。调研中未发现其公开 Python 源码的父子 Agent 调度或轨迹读取续跑入口；[轨迹 JSON 写入](https://github.com/bytedance/trae-agent/blob/e839e559ac61bdd0e057c375dd1dee391fee797d/trae_agent/utils/trajectory_recorder.py#L220-L227)不能据此当作原子恢复协议。

对 MingshenHarness 的设计与验收要点：宿主明确知道操作未执行时，使用无副作用结果表达该事实，避免误提示用户恢复；仍要处理争用后的状态刷新。执行结果未知或可能已有副作用时继续保留写入保护，由用户或可靠证据确认，不凭超时、通知或摘要推断成功，也不自动重放。应覆盖进程中断、落盘失败、迟到结果与并发争用，分别验证无副作用和副作用不确定两类结果。

## 侧栏与执行效率补充调研

本轮在临时目录检出公开仓库，以下引用固定到实际读取的提交。Trae Agent 继续使用已有检出，其他四个仓库为浅克隆。公开源码用于研究交互和调度，具体行为及检查结果以 MingshenHarness 的实现和验证记录为准。

- OpenCode 在侧栏已列出会话的导航布局下，将主页重复的项目列收为搜索旁的项目选择入口。参考其 [主页导航](https://github.com/anomalyco/opencode/blob/259e7cbb8048ac24677274fa7521cfc7ffbb92e3/packages/app/src/home/route.tsx#L53-L72)。同一提交的 [上下文选择](https://github.com/anomalyco/opencode/blob/259e7cbb8048ac24677274fa7521cfc7ffbb92e3/packages/core/src/session/context.ts#L160-L210) 在会话权限确定后并行加载相互独立的资料，其 [无历史生成路径](https://github.com/anomalyco/opencode/blob/259e7cbb8048ac24677274fa7521cfc7ffbb92e3/packages/core/src/session/generate.ts#L53-L87) 避免准备随后不会使用的完整会话上下文。
- T3 Code 用活动面板类型区分差异和预览，同时独立保存终端及面板状态。参考其 [会话视图状态选择](https://github.com/pingdotgg/t3code/blob/67dce2868bb5aa0687acbc2a31163ef438a771c7/apps/web/src/components/ChatView.tsx#L1172-L1206)。其 [流式文本过滤](https://github.com/pingdotgg/t3code/blob/67dce2868bb5aa0687acbc2a31163ef438a771c7/apps/server/src/orchestration-v2/assistantStreaming.ts#L175-L177) 设有空闲刷新，避免长工具调用前仍未显示的文字一直滞留。
- ZCode 的 [终端面板](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/packages/ui/src/app-shell/AnimatedTerminalPanel.tsx#L59-L65) 首次展开才创建终端，之后收起保留已挂载会话。其 [流式工具执行条件](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/apps/zcode-cli/packages/core/src/runtime/methods/streaming-tool-coordinator.ts#L384-L406) 要求只读、并发安全、无副作用且不需要审批或用户交互。
- Codex 的 [工具调度](https://github.com/openai/codex/blob/6c7f53890f9078f375869e8d34ec6df70cc6bf55/codex-rs/core/src/tools/parallel.rs#L333-L359) 根据工具是否支持并行获取共享或独占锁，等待时响应取消。[子任务指导](https://github.com/openai/codex/blob/6c7f53890f9078f375869e8d34ec6df70cc6bf55/codex-rs/core/src/tools/handlers/multi_agents_spec.rs#L753-L774) 强调区分关键路径和独立任务，派发后继续本地工作，仅在需要结果时等待。
- 开源 Trae Agent 的 [模型步骤](https://github.com/bytedance/trae-agent/blob/e839e559ac61bdd0e057c375dd1dee391fee797d/trae_agent/agent/base_agent.py#L209-L257) 根据模型结果直接进入完成或工具处理，并针对实际工具失败提出调整方式。其 [工具执行器](https://github.com/bytedance/trae-agent/blob/e839e559ac61bdd0e057c375dd1dee391fee797d/trae_agent/tools/base.py#L182-L244) 复用工具映射并区分并行与顺序执行。

侧栏设计应让当前任务的审查、文件、终端及协作内容保持清晰的主次，并确保切换面板不会意外中止运行中的终端。执行效率改进应先确认重复工作或真实等待来源，复用明确有效的状态和独立操作，权限变更、取消、工具副作用与失败结果仍按宿主规则处理。

## 长对话滚动补充调研

- OpenCode 的[历史状态机](https://github.com/anomalyco/opencode/blob/259e7cbb8048ac24677274fa7521cfc7ffbb92e3/packages/app/src/session/timeline/history-machine.ts#L1-L45)区分首次加载、正在加载、失败冷却和无进展；[页面结算](https://github.com/anomalyco/opencode/blob/259e7cbb8048ac24677274fa7521cfc7ffbb92e3/packages/app/src/session/timeline/history-machine.ts#L155-L180)在最旧消息未推进时停止循环，并在失败冷却后允许读者再次滚动重试。状态机还绑定会话和尝试编号，以忽略过期结果。
- OpenCode 的[时间线虚拟器](https://github.com/anomalyco/opencode/blob/259e7cbb8048ac24677274fa7521cfc7ffbb92e3/packages/app/src/session/timeline/virtualizer.tsx#L295-L363)使用估算与实际行高；[锚定定位](https://github.com/anomalyco/opencode/blob/259e7cbb8048ac24677274fa7521cfc7ffbb92e3/packages/app/src/session/timeline/virtualizer.tsx#L585-L620)考虑上方行尺寸变化，[滚动容器](https://github.com/anomalyco/opencode/blob/259e7cbb8048ac24677274fa7521cfc7ffbb92e3/packages/app/src/session/timeline/virtualizer.tsx#L925-L950)避免浏览器和虚拟器同时调整锚点。选中文本时会[脱离自动跟随](https://github.com/anomalyco/opencode/blob/259e7cbb8048ac24677274fa7521cfc7ffbb92e3/packages/app/src/session/timeline/virtualizer.tsx#L1225-L1234)。
- T3 Code 的[位置恢复](https://github.com/pingdotgg/t3code/blob/67dce2868bb5aa0687acbc2a31163ef438a771c7/apps/web/src/components/chat/useTimelinePositionRestore.ts#L48-L118)按会话、行身份和行内偏移恢复阅读位置；用户导航会取消尚未完成的恢复，[估算行高后的定位](https://github.com/pingdotgg/t3code/blob/67dce2868bb5aa0687acbc2a31163ef438a771c7/apps/web/src/components/chat/useTimelinePositionRestore.ts#L6-L42)有帧数上限，并依据真实布局校正。

本项目验收应分别检查顶端自动取页、旧页前插后可见位置、会话切换与迟到响应、流式输出时的阅读位置、动态内容高度、跳转和选择操作；还应测量存储读取、数据传输与渲染成本。参考源码不证明任意数据规模或设备均无卡顿。

## 边界

以上是固定提交的只读源码调研，未对上游产品运行性能基准，也不承诺 MingshenHarness 与任何商业产品的私有实现或体验完全相同。测试、环境跳过项和实际打包状态以对应版本验证记录为准；不能以本文引用的上游实现代替本项目验收。
