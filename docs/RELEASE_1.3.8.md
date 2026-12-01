# Mingshen Harness 1.3.8

适用版本：1.3.8 · Windows 10/11 x64

## 发布草案

**标题：Mingshen Harness 1.3.8：长会话自由滚动与协作升级**

向上滚动就能接着读以前的消息，不用再点“查看更早的消息”；跳到某个问题后，向下滚动也能继续读。长会话只渲染阅读位置附近的消息，加载历史时保留正在看的那一行。窄栏任务计划也不再把步骤标题挤成一字一行。

本版还支持项目自定义显示名、父子 Agent 并行协作、导入受支持的外部模型配置与会话历史、选择匹配网关的生图接口、划词引用和侧聊，以及按现有权限下载公开网页文件到工作区。

- 修复任务计划中较长执行者标识挤压步骤标题的问题，改善窄区域下的可读性。
- Code/Work 的提示会根据任务选择工作方式：范围明确的小任务可直接处理；复杂、依赖、协作或用户要求时制定计划，并按风险与用户要求验证。简单办公编辑不强制额外素材清单或独立 brief，复杂交付仍应检查来源、内容、公式及可用渲染。实际顺序由模型和任务决定，已有计划、断点、认领及权限继续由宿主约束。
- Code/Work 使用已安装 Skill 的精确发现 ID 时可直接读取目标入口，避免每次遍历全部安装项；权限、启用状态及路径检查保留。守卫确认只读且成功的内置命令不会仅因该命令触发额外项目级自动验证，实际交付仍需按修改和风险检查。
- 主运行项目检查成功后，符合宿主校验且无文件变化、命令会话或可执行 Hook 的内建读取可复用检查；写入、命令、子任务、委托检查、自定义或未知工具及不确定结果不视为纯读取。文件变化比较使用有界元数据，不保证发现所有外部修改，失败检查后续仍可重试。
- 同一运行的模型请求准备可增量复用已检查的工具历史；历史改写、外部数据库更改或锚点丢失时退回完整扫描，并继续检查未完成调用、预算与取消。其他请求准备及供应商响应仍可能耗时。
- 简约与光轨的 Code/Work 右侧工作区提供审查、文件、终端、任务、Git、浏览器六个同级视图，一次显示一个；任务内保留计划、Agent 任务树和计划库，审查可展开执行与验证，终端可切换交互终端和单次命令。
- 旧计划等待复核时，纯文字与可信本地检查可继续，计划和暂停状态保留；计划变更、写入和外部操作仍须先复核。匹配动作 Hook 的检查会明确阻止，不跳过 Hook；真实未决副作用仍须核实并由用户确认。
- 受管文件工具成功删除的 Office 文件，仅在安全检查后确认最终路径为 `ENOENT` 时跳过不存在文件的交付验证；重新出现后仍验证。
- 审阅切离后暂停新的自动加载并保留范围与待送入意见，切回时刷新；已发起的扫描可能继续，过期结果不会覆盖新工作区。逐行差异不可用且无有效统计时显示警告和“—”，不假报零变更。
- 受管文件工具写入前明确拒绝不唯一替换、过期版本或无效补丁时，不误要求进程恢复确认；多文件补丁保留已完成部分，不能整体重放。真正写入状态或清理未知仍保留保护。动作 Hook 遇不确定副作用后停止后续动作，并先登记恢复再释放租约；暂时无法落库时保留进程内目录保护，不宣称数据库持续损坏时仍可跨进程保存。
- 简约主题输入栏在窄窗口下合理换行，修复队列、CTX、思考强度和发送／停止按钮挤压遮挡。
- 同一轮次的父子 Agent 遇到短暂文件占用时可等待并在必要时重新读取，避免把普通争用误当成中断恢复；仍在运行或结果不确定的操作继续受保护。子任务支持查询状态、向活跃任务的下一次模型请求补充指导，以及按任务等待任一或全部结果。普通模型调用 `wait_subagents` 默认最多等 30 秒；同批次后面还有工具且未指定等待时间时改为 0 毫秒查询，显式 `timeout_ms` 可设 0 至 300,000 毫秒。等待超时不取消子任务，宿主最终收尾仍等待未交付任务真正结束。父 Agent 可继续独立工作，但是否及何时这样做取决于模型决策和任务依赖，不保证总是并行。完成提示不代替最终结果，截断或扫描不足的输出不能作为 QA 通过。
- 子 Agent 并发上限可设为 0–8，默认 3。设为 0 禁止创建或启动子 Agent，已有子会话不能继续运行但历史可只读查看；存在运行中或排队的子任务时须先等待或停止才能设为 0。设置未成功时保留原值，不清除配置或会话数据。
- 原生隔离的兼容性仍有边界：隔离测试将 `USERPROFILE` 和 `LOCALAPPDATA` 替换为临时目录时，PowerShell 文件通道受到受限语言模式（CLM）拒绝，不能保证该环境下子 Agent 文件操作可用；失败不会自动退回宿主或关闭防护。
- 多角色总控在父轮工具结果保存后安排父运行验证，再进行独立 QA；排队或普通争用不等于验证通过。协作结果以持久状态为准，安全释放认领后计划步骤仍可能显示待办，父 Agent 应核对结果并结算计划，而不是重做已完成的文件写入；验证步骤可在多个批次复用。父子 Agent 共用工作目录，可声明预期写入范围辅助协调，但这不是隔离，也不会自动创建 worktree。独立会话审批及真正未决副作用的恢复保护保持生效。
- 修复完成时的 `Stop` / `SubagentStop` Hook 因同组写入争用未执行时覆盖真实任务结果的问题：活动记录会单独说明 Hook 未执行，且不会自动重放，也不把告警混入 QA 的结构化结果。没有当前可执行动作的插件事件经只读预检后不再申请工作区写锁，`Interrupt` 通知保持原有行为。协同活动归属真实父运行并保留独立协同标识，避免产生无法结束的虚假运行状态。
- 主会话、快捷 Chat 和划词侧聊滚动接近已加载范围边缘时自动读取更早或更新的历史，保持阅读位置；加载失败时可重试，划词侧聊可再次滚动重试。单条消息内容 JSON 超过 2 MiB 时显示提示，禁止直接编辑重发，并可分段只读查看完整存储的内容 JSON。按需加载不会截断或删除数据库中的历史；模型上下文和导出等操作仍可能读取更多内容，超大单会话仍可能耗时。问题导航最多展示 20 个按提问顺序抽样的标记，其他内容仍可滚动查看。CTX 标明估算或供应商校准，本地估算超过 100% 时如实显示但不代表供应商实测；实际请求时重新计算。
- 持久 CTX 快照按会话校验：短历史核对内容与配置签名，长历史核对历史 `epoch`、版本和改写版本，以及模型配置、检查点和消息锚点。无效时重新估算，上下文事件按递增时间防止旧状态覆盖新状态。普通完整历史需要压缩时按顺序分段摘要，不静默换成只处理最近历史；导入会话的特殊有界摘要及遗漏提示仍按下文执行。摘要可能遗漏内容，处理时间随历史和模型变化。
- 修改工作区前，文件快照和有界 Git 基线在首次获得授权且可能发生修改时准备；纯只读运行且没有潜在写入的扩展发现或动作 Hook 时，不预先复制工作目录。可执行自定义工具发现或动作 Hook 可能在模型请求前或任务进行中提前触发准备。完整文件快照排除 `.git`、`node_modules` 和构建缓存等目录，最多 1 GiB、100,000 个文件，并非整目录备份。快照创建失败会提示不可用，后续修改仍可能继续，不能保证整目录撤销。Git 收集达到预算或不可用会提示统计不完整，显示结果不保证包含所有文件变化或元数据。
- 工作区快照在设置中按实际工作目录跨会话查看、恢复和手动删除；全局默认永久保留，也可选择 1 至 3650 天后台清理。删除会话不删除工作区快照，运行轨迹仍按会话查看。恢复前须确保相关目录无活动任务、写入及未决恢复屏障；父子目录和可解析的路径别名按重叠处理。复制未确认结束的临时记录和副本保留，不自动删除或作为可恢复快照。
- 快照互锁不是全系统写入锁；恢复前还须关闭相关内嵌终端，并停止外部编辑器、脚本和同步程序的写入。目录列表按保存路径归组，不保证合并路径别名。
- 来源导入仍受单条 8 MiB 和格式限制，附件二进制不迁移，不能保证所有历史无损。检查范围和未覆盖项见[验证记录](VALIDATION_1.3.8.md)，旧轮次测试不能代替后续源码及安装包的重新验证。
- 导入会话自动续聊时，历史超出最近读取范围、工具边界需要截取或上下文超预算，会从最近历史中选取有界范围进行一次逻辑摘要，系统提示、工具及输出预留共同计入主模型窗口的 85% 预算；此路径只用主压缩模型，失败后不调用备用模型。更早未选入的历史不会自动送给模型，原文保留在本地，重要背景请重新提供；已有摘要后的超长尾部也会按此处理并保留旧摘要。摘要可能遗漏细节、发生网络重试并产生费用；必要内容过大、工具边界不完整或摘要模型窗口不足时会提示停止。普通历史仍可能分段摘要，大范围编辑、删除及输出清理仍可能耗时。
- 主会话、快捷 Chat 和划词侧聊的停止状态按会话及当前请求跟踪，点击后显示“正在停止”，不会因此锁定其他会话；目标已结束时会提示，不误停下一轮。停止请求不等于清理完成，也不会撤回已发生的文件或外部操作，继续前请核对会话记录和不确定副作用。
- 停止父运行仅取消本轮派生的子任务及精确关联的受委派运行，不再误停历史子会话后来单独启动的运行；删除会话仍处理整棵子会话树，完全退出仍停止所有活动任务，未确认写入的保护保持生效。
- 修复宿主确认自然退出的非零命令、读取错误标记文字时误触中断恢复，以及有效检查编号无法引用导致确认面板不出现的问题。Agent 只读核查后调用 `resolve_interrupted`，宿主收集成功的检查并在证据有效时创建真正的“恢复核实”面板；无未决副作用的新运行可以重新执行测试，不再被旧工具结果跳过。真正执行状态不确定时仍需核查与人工确认，无法识别的旧记录继续保留保护；对已记录的相同副作用调用保留去重。旧验证不证明当前修改通过，任意外部操作不保证恰好执行一次。
- 修复旧计划失效认领可能持续阻止修改的问题：旧运行已结束、清理确认且记录有效、没有未确认副作用和其他写入时，符合条件的未完成步骤退回待办，不标为完成。缺失旧检查点时，符合条件的恢复面板会明确提示并由用户决定；损坏记录和并发活动不会自动解锁。
- 会话分支单次最多复制 5,000 条消息及 32 MiB 原始消息内容 JSON；超限会拒绝并保留原会话，不创建部分分支。桌面分支复制完整已保存历史，不能选择旧消息作为分支点；普通导出、分享和部分旧接口仍可能读取完整历史，大数据量操作可能耗时。
- 本地审阅的“会话”和“上一轮”差异按预算分批检查历史；超出预算或无法检查时提示不完整，不把无法确认的旧摘要当作上一轮。工作区右栏执行摘要仅反映当前加载的消息，具体上限见[使用手册](USER_GUIDE.md)。
- AutoDrive 的历史输入限制为最近消息的有界摘录；较早或超限内容不会完整提供给模型，重要背景请重新提供或写入计划。具体上限见[使用手册](USER_GUIDE.md)。
- Code/Work 侧栏使用项目选择框切换工作区，搜索时选项跟随匹配组，未读数仅统计已加载会话；项目行的新建和重命名可在悬停或键盘聚焦时访问，触摸设备也可见。项目显示名可设为 1 至 120 个字符或恢复文件夹名，同一规范路径的项目选择框与分支列表共用本机名称；真实目录、会话关联和权限不变。ChatAgent 保留独立侧栏。

- 生图工作台默认使用 OpenAI Images，也可选择 Chat Completions 或 Responses 并显示请求地址；未保存接口的旧工作区和旧值 `provider` 均使用 Images，明确选择的其他接口保持不变。旧值无法区分自动写入还是用户主动选择，之前选择跟随供应商且需要 Chat 或 Responses 时请重新明确选择。Images 按设置模式发送尺寸、质量和张数，自动尺寸或质量使用 `auto`；“基础请求”省略可选尺寸、质量和背景参数而保留原设置。不同模型支持的参数和参考图能力不同，请核对网关接口；失败或超时不会自动跨协议重试。有效图片尺寸不符时仍会保留并提示；请求透明却返回非 PNG/WebP 格式时提示透明效果未验证。远程 URL 仍需受控预览和确认保存。

- Images 新增可手动启用的“白名单兼容”参数模式，只发送模型、提示词、数量和兼容尺寸，编辑时另附参考图；每次最多 4 张。负面提示词合入请求文本，原始正负提示词仍分别保存在生成素材中。返回 `Unsupported image request` 时可尝试此模式，设置变更不会自动重发；支持的尺寸和参考图能力仍由网关决定。

- 在“设置 → 会话与数据 → 导入其他 Agent 的会话”扫描并选择 WorkBuddy、Zcode、Codex、Claude Code、CommandCode、DeepSeek Harness、OpenCode 和 Qoder 支持的部分本地历史。预览后确认导入；原文件保留，历史工具记录仅作文本，不会自动执行。单次逻辑读取和最终正文各有 10 GiB 预算，最多 100,000 个会话和 5,000,000 条消息；部分格式和单条消息另有上限，临时磁盘占用可能超过 10 GiB。扫描和导入分别显示进度，导入逐会话提交，取消在会话边界生效并保留已完成项，特别长的会话写入期间界面可能暂时无响应；数据库或磁盘等存储故障会停止剩余项，排除后可重试。来源“已发现”但伴随警告时可能只显示部分历史，需在原应用核对；标记需核对的候选默认不选、全选默认排除，核对后可逐条选择或明确勾选后批量纳入。可沿用路径单独重扫来源，结果替换旧预览并保留筛选。WorkBuddy、Zcode、OpenCode 和 Qoder 的受支持数据库或索引可使用临时快照读取稳定 WAL；强制结束或崩溃可能遗留临时副本，本版重启不会自动回收，具体上限与清理边界见导入说明。Windows 工作目录按受支持的路径规范归组，每个会话和归档状态仍独立。继续对话时请检查可能随上下文发送给供应商的敏感内容。

- 在首次供应商配置页或“设置 → 供应商与模型 → 导入本地模型”选择来源并扫描；支持手动选择兼容的配置文件，检查来源状态、搜索和选择模型、编辑导入名称。
- 覆盖 Zcode、Trae、WorkBuddy、Codex、Claude Code、CommandCode、DeepSeek Harness、OpenCode、Qoder、CodexPlusPlus、CCSwitch 和 Magpie 的受支持配置。第三方版本与凭据方式可能影响可发现范围，缺少 API Key 时需要手动补充。
- Qoder 与 CodexPlusPlus 的部分模型列表即使无法可靠映射连接，也能保留候选，供用户重新填写连接与 Key；不会把无法确认的来源密钥带入。已识别但为空的列表会显示“没有模型”，未知格式仍提示不支持。
- Trae 仅提供本地缓存白名单模型列表的辅助导入，其中可能有内置模型；需自行选择并填写 Base URL、协议和 API Key，不迁移订阅授权。
- 附带 Magpie Agent 连接插件，在 Magpie 安装启用后，可返回 Mingshen Harness 扫描并导入本机网关模型。
- 导入只处理用户选择的配置，不迁移账户登录态、订阅凭据或 Cookie。导入的 API Key 使用现有安全存储方式；模型能力、网关兼容性和费用仍以实际供应商为准。
- 简约和光轨将连续思考与工具历史归为默认收起的工作流组，摘要显示真实调用数、类别与失败数；展开即可查看详情，正文和运行结果仍直接可见。
- 在已保存消息中划词后，可将内容引用到当前草稿，或打开独立 ChatAgent 侧聊继续提问；侧聊模型和联网状态可选，需由用户主动发送。
- CodeAgent 和 WorkAgent 可在当前工作目录下载公开网页文件到新路径，遵循联网与写入权限，不覆盖现有文件；工具返回大小和 SHA-256 供核对，下载本身不会执行文件。

具体操作与已知限制见[本地模型发现与导入](LOCAL_MODEL_IMPORT.md)和[其他 Agent 会话导入](LOCAL_HISTORY_IMPORT.md)，实际检查、安装包与未覆盖范围见[1.3.8 验证记录](VALIDATION_1.3.8.md)。正式发布前应使用本次实际打包产物核对版本、文件大小和 SHA-256；源码或资源预检不代表已完成安装、升级或卸载验收。同版本 1.3.8 重建包不会触发已安装 1.3.8 客户端的版本更新，需手动运行新版安装器。

## English

**Mingshen Harness 1.3.8: Continuous history scrolling and collaboration improvements**

Managed file operations rejected before writing because of a non-unique replacement, stale version or invalid patch do not require process recovery solely for that rejection. Multi-file patches retain completed changes instead of replaying the whole patch; uncertain writes or cleanup remain protected. Action hooks stop after an uncertain result and register recovery before releasing the lease. Temporary persistence failures retain in-process workspace protection, which cannot substitute for durable records if the database remains unwritable across exit. The Simple theme also wraps composer controls at narrow widths to prevent queue, CTX, reasoning and send/stop controls from overlapping.

Scroll through long conversations with on-demand history loading, give projects local display names and coordinate parent and child Agents more effectively. This release also discovers and selectively imports supported Agent and Bridge model configurations and conversation history, offers a choice of image-generation APIs, and supports selection-based quotes and side chat, grouped tool records, and workspace downloads under existing permissions.

Long executor identifiers no longer squeeze task-plan step titles into narrow columns, improving readability in compact layouts.

Code/Work guidance lets small, well-scoped tasks proceed directly while calling for a plan for complex work, dependencies, collaboration or a user request. Verification follows risk and user requirements. Simple office edits do not require a separate asset inventory or brief; complex deliverables still need applicable source, content, formula and render checks. The model and task determine the actual sequence, and the host continues to enforce existing plans, breakpoints, claims and permissions.

Reading an installed Skill by its exact discovery ID resolves the target directly without enumerating all installed entries for every read; enablement, path and permission checks remain in effect. A successful built-in command confirmed read-only by the guard does not by itself trigger extra project-wide automatic verification. Delivery still requires checks appropriate to the actual changes and risk.

After a successful primary-run project check, host-validated built-in reads with no file change, command session or executable Hook can reuse it. Writes, commands, child tasks, delegated checks, custom or unknown tools and uncertain results are not treated as pure reads. Bounded metadata cannot guarantee detection of every external file change, and failed checks can be retried later.

Model-request preparation can incrementally reuse checked tool history within a run. Rewrites, external database changes or a missing anchor trigger a full rescan, while incomplete-call, budget and cancellation checks remain. Other preparation and provider responses may still take time.

Both Code/Work interface styles provide six peer right-workspace views: Review, Files, Terminal, Tasks, Git and Browser, with one visible at a time. Tasks retains plans, the Agent tree and plan library. Review discloses execution and verification on demand, and Terminal switches between the interactive Shell and single commands.

Plain text and trusted local inspections can continue while an old plan awaits review, retaining its plan and paused state; plan changes, writes and external operations still require review. Inspections matching an action Hook are explicitly blocked until review rather than skipping it. Genuine unresolved effects still require inspection and user confirmation.

An Office file successfully deleted by a managed tool is skipped for delivery validation only when its final safe path is confirmed `ENOENT`; a recreated file is still validated.

Leaving Review pauses new automatic loading while retaining its scope and pending comments; returning refreshes it. A scan already started may continue, but stale results cannot overwrite the new workspace. When line diff and valid counts are unavailable, a warning and “—” replace a false zero-change count.

Cooperating Agents in the same run can wait briefly for a file lease and reread affected content when necessary; ordinary contention does not require interruption recovery. Running or uncertain operations remain protected. The parent can inspect child status, queue guidance for an active child's next model request, and wait for any or all selected results. A normal model call to `wait_subagents` defaults to at most 30 seconds; when later tools remain in the same batch, an unspecified timeout becomes a 0 ms poll. An explicit `timeout_ms` can be 0–300,000 ms. A timeout does not cancel children, and final host settlement still waits for undelivered tasks to finish. The parent can continue independent work, although model decisions and task dependencies do not guarantee parallel execution. Completion notices do not replace collected results, and truncated or scan-limited output cannot count as a passed QA result.

The subagent concurrency limit is configurable from 0 to 8 and defaults to 3. At 0, subagents cannot be created or started, including resuming existing child conversations, though their history remains available read-only. Active or queued child tasks must finish or be stopped before setting the limit to 0. A rejected change retains the previous value and does not clear configuration or conversation data.

Native isolation has a compatibility limitation: in an isolated test with `USERPROFILE` and `LOCALAPPDATA` redirected to temporary directories, PowerShell Constrained Language Mode (CLM) rejected the existing file channel. Child Agent file operations are not guaranteed to work in that environment; failures do not automatically fall back to the host or disable protection.

Multi-role coordination schedules parent-run verification after the parent tool-result batch is saved, followed by independent QA. Queueing or ordinary contention is not passed verification. Persistent coordination status records the execution result; safely released plan claims can leave steps pending, so the parent checks the evidence and settles plan state instead of repeating completed file writes. A verification step can be reused across batches. Parent and children share a workspace and may declare expected write paths for coordination; this is not isolation and does not automatically create a worktree. Existing independent-session approvals and recovery for genuinely unresolved effects still apply.

When a `Stop` or `SubagentStop` completion hook cannot run because a cooperating writer holds the workspace, a separate activity reports that the hook was not executed and will not be replayed automatically. The real completed result remains authoritative, and the warning does not alter structured QA output. A plugin event with no executable current action no longer requests a workspace write lease after read-only preflight; `Interrupt` notifications retain their existing behavior. Coordination activity is attributed to the real parent run while retaining its separate coordination ID, preventing a permanently running synthetic run.

Main conversations, Quick Chat and selection side chat automatically load earlier or later history near a loaded boundary while preserving the reading position; failed loads can be retried, including by scrolling again in selection side chat. A message whose content JSON exceeds 2 MiB is indicated and cannot be edited and resent directly; its complete stored content JSON can be viewed read-only in segments. On-demand loading does not delete or truncate database history. Model context and export can still read more content, and very large conversations may take time. The main question navigator shows at most 20 markers sampled by question order; other history remains available by scrolling. CTX labels estimates and provider-calibrated usage; a local estimate above 100% remains visible and is not a provider measurement. Usage is recalculated for the next request.

Durable CTX snapshots are checked per conversation: short histories use content and configuration signatures, while long histories check the history `epoch`, revision and rewrite revision, model configuration, checkpoint and message anchor. Invalid snapshots are recalculated, and context events use increasing timestamps so older state does not overwrite newer state. Ordinary complete history is summarized in order when compaction is needed, not silently reduced to recent history; the special bounded path and omission notice for imported history remain as described below. Summaries can omit details, and processing time depends on the history and model.

File snapshot and bounded Git baseline preparation occurs before the first authorized operation that may modify the workspace. A purely read-only run without extension discovery or action hooks that can write does not copy the workspace in advance. Executable custom-tool discovery or an action hook can trigger preparation before the model request or during the task. A full file snapshot excludes `.git`, `node_modules` and build caches and is limited to 1 GiB and 100,000 files; it is not a whole-directory backup. A snapshot failure is reported, but the operation may still continue, so whole-directory undo is not guaranteed. Git collection reports incomplete or unavailable results when necessary and does not guarantee coverage of all file changes or metadata.

Workspace snapshots are managed in settings by actual workspace across conversations and can be restored or deleted manually. Global retention defaults to forever, or can be set to 1–3,650 days for background cleanup. Deleting a conversation does not delete its workspace snapshots; runtime traces remain organized by conversation. Restore requires the affected workspace to have no active work, writers or unresolved recovery barriers; nested directories and resolvable path aliases are treated as overlapping. When copying cannot be confirmed stopped, the temporary record and copies are retained rather than automatically deleted or presented as a restorable snapshot.

Snapshot interlocks are not system-wide write locks. Close relevant embedded terminals and stop writes from external editors, scripts and synchronization programs before restoring. The folder list groups saved paths and does not guarantee alias merging.

Source imports still have an 8 MiB per-message limit and format-specific limits; attachment binaries are not migrated, and complete lossless import is not guaranteed. See the [validation record](VALIDATION_1.3.8.md) for the scope and limitations of each check; results from an earlier iteration do not validate later source changes or packages.

When automatically continuing an imported conversation, exceeding the recent read range, needing a complete tool boundary or exceeding the context budget triggers one logical summary of a bounded recent portion; system instructions, tools and reserved output count toward 85% of the main model's window. This path uses only the primary compaction model and does not call the backup on failure. Earlier unselected history is not automatically sent to the model and remains local; provide important background again. A very long tail after an existing summary is handled the same way while retaining that summary. Summaries may omit details, incur transport retries and charges, or stop with a notice if necessary content is too large, tool boundaries are incomplete or the compaction model's window is insufficient. Ordinary history may still be summarized in stages. Large edits, deletions and output cleanup may still take time.

Main conversations, Quick Chat and selection side chat track stopping by conversation and current request. A **Stopping** indicator does not lock other conversations; if the target has already ended, a notice is shown instead of stopping the next run. A stop request does not establish that cleanup is complete or undo file or external operations; inspect the conversation and uncertain side effects before continuing.

Stopping a parent run cancels children derived from that run and its precisely associated delegated run, without stopping a later independent run of a historical child conversation. Deleting a conversation still handles its entire child tree, and a full shutdown stops all active tasks; protections for unconfirmed writes remain in effect.

Host-confirmed natural nonzero command exits and error-marker text read from files no longer spuriously trigger recovery. After read-only inspection, the Agent calls `resolve_interrupted`; the host collects successful inspection evidence and creates a real **Recovery verification** panel when that evidence is valid. New runs without unresolved effects can execute current tests rather than reusing old deduplication results. Genuinely uncertain effects require inspection and explicit confirmation; unrecognized old records remain protected. Recorded identical effectful calls remain deduplicated; old verification does not validate later changes, and arbitrary external effects are not guaranteed exactly once.

Expired claims from old plans no longer remain blocking when the host verifies that the owner has ended, cleanup is complete, records are valid and no unresolved effects or other workspace writers remain. Eligible unfinished steps return to pending, not completed. An eligible recovery with a missing old checkpoint explicitly reports the gap and requests the user's decision; damaged records and concurrent activity are not automatically unlocked.

A conversation fork can copy up to 5,000 messages and 32 MiB of original message-content JSON. Exceeding either budget rejects the fork without creating a partial copy or changing the original. The desktop action copies complete saved history and cannot choose an earlier message as its cutoff. Ordinary exports, sharing and some older APIs can still read complete history and may take time on large data.

AutoDrive uses bounded excerpts from recent messages; older or oversized content is not fully supplied to the model. Provide important background again or add it to the plan. See the [user guide](USER_GUIDE.en.md) for limits.

Local review reads session and previous-turn history in bounded batches and reports incomplete results when a budget is reached or a record cannot be inspected; it does not present an unconfirmed older summary as the previous turn. The right workspace panel's execution summary reflects only currently loaded messages. See the [user guide](USER_GUIDE.en.md) for the limits.

The Code/Work project selector switches workspaces; its options follow matching groups during search and unread counts cover loaded conversations only. Project-row New and Rename actions appear on hover or keyboard focus and remain visible on touch devices. Set a 1–120 character display name or restore the directory name; the selector and branch lists share the local name for the same normalized path. The actual directory, conversation associations and permissions remain unchanged. ChatAgent keeps its separate sidebar.

Image Studio defaults to OpenAI Images; Chat Completions and Responses can be selected explicitly, and the resulting endpoint is shown. Older workspaces without a generation API or with the deprecated `provider` value use Images, while explicit Chat or Responses selections are preserved. The old value cannot distinguish an automatic default from an explicit choice; if you previously chose to follow the provider and need Chat or Responses, select that API again. Images settings mode sends size, quality and count, including `auto` for automatic size or quality; basic request mode omits optional size, quality and background parameters without deleting saved settings. Check gateway and model capabilities before use; errors and timeouts do not automatically trigger another protocol or generation. Valid images with a size mismatch are retained with a warning; a non-PNG/WebP result when transparency was requested is retained with a notice that transparency was not verified. Remote URLs still require the controlled preview and explicit confirmation before saving.

An optional Images whitelist compatibility mode sends only model, prompt, count and compatible size, plus reference image files for edits, with a limit of four images. The negative prompt is included in the request text; the original positive and negative prompts are retained separately on generated assets. If the gateway returns `Unsupported image request`, you can try this mode and explicitly generate again; changing the setting does not resend the request. Supported sizes and references depend on the gateway.

Discover and selectively import supported configurations from Zcode, Trae, WorkBuddy, Codex, Claude Code, CommandCode, DeepSeek Harness, OpenCode, Qoder, CodexPlusPlus, CCSwitch and Magpie under **Settings → Providers and models → Import local models** or during initial provider setup. Choose a compatible configuration file where needed, review the source status and supply an API key when one is unavailable. The bundled Magpie Agent connector can be installed in Magpie to make supported local gateway models available for discovery. Third-party account sessions, subscription credentials and Cookies are not migrated. Source availability, gateway compatibility, model capabilities and charges depend on the third-party product and provider. See the [local import guide](LOCAL_MODEL_IMPORT.md) and [validation record](VALIDATION_1.3.8.md) for details and limitations.

For supported Qoder and CodexPlusPlus model lists, recognizable models can remain available as candidates even when their connection cannot be mapped reliably; enter a connection and key yourself. A source key is not carried over in that case. Recognized empty lists report no models, while unknown formats remain unsupported.

Trae discovery reads whitelisted model-list fields from its local cache; that list may include built-in models and does not establish authorization. Select the models you can use and provide your own Base URL, protocol and API key.

You can also preview and selectively import supported WorkBuddy, Zcode, Codex, Claude Code, CommandCode, DeepSeek Harness, OpenCode and Qoder conversation history under **Settings → Sessions and data**. Source files remain unchanged and historical tool content is not executed on import. Each scan has separate 10 GiB logical read and final-content budgets, with limits of 100,000 conversations and 5,000,000 messages; some formats and individual messages have further limits, and temporary disk use may exceed 10 GiB. Scan and import progress are displayed separately. Imports commit one conversation at a time; cancellation takes effect at a conversation boundary and preserves completed items. The interface can be temporarily unresponsive while a particularly long conversation is written. Storage failures stop the remaining import, which can be retried after the issue is resolved. A source marked as found with warnings may contain only part of its history; check the original application before importing. Candidates marked for review are excluded from default selection and Select all by default; after checking the source, select them individually or explicitly include them in Select all. A source-specific rescan retains its selected path and filters and replaces the previous preview. Supported WorkBuddy, Zcode, OpenCode and Qoder databases or indexes can be read from temporary snapshots with a stable WAL. A forced termination or crash can leave temporary copies which this version does not reclaim automatically at restart; see [conversation import](LOCAL_HISTORY_IMPORT.md) for limits and cleanup boundaries. Windows working directories are grouped using the supported path normalization, while conversations and their archive states remain separate. Later model requests may send imported history to the selected provider; imported conversations follow ordinary Code/Work tool and permission rules. Review the content and provider before continuing. A rebuilt package with the same 1.3.8 version needs to be installed manually over an existing 1.3.8 installation.

Consecutive reasoning and tool history are grouped into collapsed workflow sections in both interface styles. Summaries show the actual call count, categories and failures; expand them for details while message text and run results remain visible.

Select text in a saved message to quote it in the current draft or ask about it in a separate ChatAgent side chat. Choose the side chat's model and network setting, then send explicitly.

CodeAgent and WorkAgent can download a public web file to a new path in the current workspace, subject to network and write permissions. Existing files are not overwritten, and the result includes the size and SHA-256 for review. Downloading does not itself execute the file.
