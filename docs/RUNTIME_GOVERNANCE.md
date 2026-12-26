# Mingshen Harness 运行治理

适用版本：1.4.02 源码实验候选 · Windows 10/11 x64

本文说明统一运行记录、幂等请求、事件续接、重启恢复、模型连接等待、管理策略、工具结果校验和计划任务认领。源码已经提供相应接口，集成验收与正式安装包状态仍以当前验证记录为准；本文不把单元测试、静态源码或接口约定写成真实 Office、付费供应商和安装升级均已通过。

## 设计原则

1. 用户请求先形成可恢复的运行记录，再进入附件处理、命令预处理、模型请求和工具执行。
2. 状态、停止和恢复都以准确 `runId` 为边界，不能把停止操作误用到同一会话的下一轮。
3. 运行历史、已提交消息、任务和验证证据保存在本机。断线或重启后先核实状态，再决定是否继续。
4. 内置安全边界、机器策略、应用策略、模式和项目设置叠加生效。项目文件和 Agent 提示词不能扩大授权。用户选择 `full_access` 后，Agent 配置和用户应用策略的 `ask` 视为已获授权，机器强制审批、禁止项和内置安全边界仍然生效。
5. 工具执行成功、输出结构校验、业务验证和办公交付验证是不同状态，不能互相替代。

## 运行状态

设计目标是让主界面、快捷 Chat、桌宠、本地 API、SDK 和 ACP 使用同一持久运行来源。当前源码已提供统一 `RuntimeService`、事件和接口，但这些表面的状态一致性、断线恢复和取消竞争仍需按本页末尾的边界完成联测。

| 状态 | 含义 | 是否终态 |
| --- | --- | --- |
| `accepted` | 请求已持久接纳并分配 `runId`，尚未开始准备 | 否 |
| `preparing` | 正在处理附件、命令预处理、配置或上下文准备 | 否 |
| `running` | 模型或受管工具链正在推进 | 否 |
| `waiting_approval` | 正在等待人工权限审批 | 否 |
| `waiting_user` | 正在等待 Agent 提问的回答 | 否 |
| `completed` | 正常运行完成 | 是 |
| `failed` | 运行失败，错误和诊断可回看 | 是 |
| `interrupted` | 用户停止、崩溃恢复或明确中断 | 是 |
| `blocked_policy` | 被管理策略阻止，未进入受限制动作 | 是 |

`blocked_policy` 不是失败重试的替代名称。它表示宿主策略主动拒绝，调用方应先读取有效策略和拒绝原因，不能自动改换路径或放宽权限后重放。

## 请求接纳与幂等

- 新接口要求调用方为同一请求体提供唯一的 `Idempotency-Key`。键按会话隔离，建议使用 UUID。
- 同一会话中，相同幂等键和相同请求载荷返回原运行，不再次执行。
- 同一幂等键搭配不同请求载荷返回 `409 IDEMPOTENCY_CONFLICT`。
- 接纳记录包含 `turnId`、`runId`、请求摘要、来源、时间和重复标记。重复请求不能创建第二个模型请求或工具副作用。
- 新请求在同一数据库事务中持久化运行行、接纳记录和 `runtime.status` 的 `accepted` 事件；提交成功后才向主界面、快捷 Chat、桌宠和外部事件流发布接纳通知。重复请求只返回原运行与现有游标，不额外制造第二个 `accepted` 生命周期事件。
- 运行状态变更与对应生命周期事件使用同一 SQLite savepoint。事件写入或派发前的持久化检查失败时，状态更新必须回滚，不能留下“状态已变但历史缺事件”的运行；提交后的传输订阅失败只记录诊断，不重做状态变更或工具副作用。
- 桌面界面与外部接口复用同一个接纳流程。接纳失败时不应把界面上的“发送中”状态当成已运行。
- 请求正文上限由本地 API 统一限制。超出上限的请求在进入 ChatService 前拒绝。

## 事件与断线续接

持久事件用于生命周期、消息提交、审批、用户问题、任务和验证等重要变化。正文与思考增量属于临时传输事件：实时 SSE 帧没有持久 `id:`，也不推进客户端保存的事件游标；断线后不保证重放。最终持久消息和会话快照才是权威内容。

事件流支持：

- 查询参数 `after=<eventId>`。
- SSE `id:` 字段。
- 重连请求头 `Last-Event-ID`；存在时优先于查询游标。
- `sessionId` 和 `runId` 过滤。
- 有界分页和历史事件回放。

服务端找不到请求游标时返回 `410 CURSOR_EXPIRED`，响应包含 `snapshotRequired: true`、请求游标和最早可用游标。客户端必须重新取得会话快照，再从新快照的 `eventCursor` 续接；不能从零开始假定所有历史仍存在。

默认事件保留策略：

| 项目 | 默认值 |
| --- | --- |
| 最长时间 | 30 天 |
| 总容量 | 256 MiB |

清理历史传输事件不会删除运行快照、会话消息或办公回执。事件被清理后，客户端通过会话快照恢复可交付状态。

## 上下文恢复与长历史

上下文用量显示快照按会话持久保存；重启恢复时，短历史核对内容与配置签名，长历史核对历史的持久 `epoch`、`revision`、`rewriteRevision`、模型配置及压缩检查点和消息锚点。校验不通过时不能复用旧快照；上下文更新使用递增时间，界面不会用较旧更新覆盖较新状态。快照中的本地数值仍是估算，供应商校准和本地估算会分别标识，不能把它当作模型的实时实测额度。

普通会话的超长历史按顺序分段处理和摘要，不静默切换为仅处理最近记录；原始消息保留，已完成的检查点可用于后续准备。取消、失败、并发改写、消息或模型预算不足可能使压缩停止，后续继续时应以实际状态和提示为准。模型请求、导出及其他旧接口可能读取多于界面当前页的历史；处理时间和费用取决于历史、模型及供应商，不能把本地夹具的运行时间推广为所有会话的保证。导入历史使用的近期摘要例外及遗漏提示见[会话导入说明](LOCAL_HISTORY_IMPORT.md)。

## 崩溃恢复与人工继续

应用启动时会检查未结束的运行。`accepted`、`preparing`、`running`、`waiting_approval` 和 `waiting_user` 在重启后标为 `interrupted`，并记录 `runtime.recovered` 事件。

1.4.01 修复了模型请求最终失败后会话仍被结算锁住的问题。自动重试产生的 `model_retry` 是内部非工具活动，当前结算效果观察器会跳过该合成活动，不再要求不存在的工具调用和结果；真实孤立的文件、命令、Office、团队或其他工具活动仍会阻断。对旧版特定的已失败运行，若唯一未结算活动是 `project_memory`，启动恢复还会校验一条与当前运行及会话严格匹配的完成回执，再核实工具、进程、Office、验证、团队、claim 与 checkpoint 均无未决副作用后结算。缺少、重复、畸形、冲突回执、活动 Runtime 及其他核对原因继续要求人工处理。整个恢复不重放模型、工具或写操作，不改写原消息和 Runtime 失败状态。定向集成覆盖数据库关闭重开、幂等、缺回执和真实未完成工具阻断；隔离 Electron／合成供应商另测过摘要失败后的编辑重发与继续发送。没有在用户真实旧库上进行写入验收；完整全仓测试之前仍有已记录失败，其他硬件和实际安装器流程仍未完成验收。

恢复不会自动重放模型请求、未完成工具参数或已经开始的命令。用户点击继续后：

1. 先读取会话快照、运行状态、任务、审批和最近事件。
2. 核实中断前是否可能已有文件、命令、远程服务或 Office 副作用。
3. 对确定完成且证据可核验的步骤保留结果。
4. 对可能已执行的写操作先检查实际状态；不自动重试，直到确认没有重复副作用或由用户明确处理。
5. 从下一个未完成步骤继续，而不是重新创建整段任务。

网络重连只重试失败的模型请求，不重新执行已经完成的工具。网络恢复不等同于应用重启恢复，也不提供任意外部服务的 exactly-once 保证。

新的工具调用回执记录派发前、已确认纯读取、可能产生副作用的派发和已结算等阶段。恢复未提交的工具结果时，已记录但未派发的调用可按任务需要重新请求；纯读取结果缺失时可重新读取；已确认的副作用不能为了恢复输出重复执行。已派发但结果未知、清理未确认或缺少可信旧回执时仍按不确定处理，先检查实际状态，不自动重放。此回执不证明独立 Hook 或外部进程没有副作用。

普通父子协作消息在目标会话本地保存，交给会话时与移出待投递队列一起提交；等待中的运行可由子任务结果或用户引导唤醒。上一运行未投递的协作消息在后续运行中带旧运行标记，模型需结合当前任务判断是否适用，不能假定旧运行仍在执行。引导接纳、接入模型和完成任务仍是不同状态；诊断可通过开发接口按准确 `runId` 查询。

只有实际执行未确认的操作、清理失败或结果校验无法结算等情况才建立副作用恢复屏障。已确认自然退出的命令即使退出码非零，也保留 `failed` 而不是仅因此变为 `uncertain`；失败可能已有部分修改，其确认记录同样参与恢复去重。读取源码、文档和日志中的 `COMMAND_CLEANUP_UNCONFIRMED` 等文字不是宿主执行状态，不触发保护。可信命令结算和清理状态由宿主结构化传递，MCP、自定义工具不能靠同名字段自行解除保护。

受管文件工具在修改前拒绝不唯一的替换或补丁、过期文件版本及未通过的前置条件时，宿主将已确认未执行的结果记为 `effect: none`，不要求进程恢复确认。多文件补丁已完成部分文件后，后续块在写入前失败会保留已完成变更，不能整体重放；实际写入、取消或清理无法确认时仍保守结算。动作 Hook 首次返回不确定副作用后停止后续动作，先登记恢复状态再释放租约，同一次 Hook 不重复生成待核实标记。

写入保护暂时无法存入数据库时，本进程保留原工作目录及其真实路径的待持久化屏障，阻止相关目录和重叠目录的新副作用及快照恢复；只读检查仍可进行。后续调用会尝试补存屏障，成功后回到正常人工核实流程；目录别名变化不能把屏障移到另一个位置。这不是持久存储的替代：若数据库持续不可写且进程退出，内存记录无法跨进程保存，也不能追溯首次登记前发生的路径变化。

`resolve_interrupted` 需要 1–4000 字事实摘要；`evidence_call_ids` 可省略或为空，宿主使用本轮当前不确定状态下成功的只读检查。工具正文附有可显式引用的 `RECOVERY_INSPECTION_EVIDENCE` 编号；伪造、失败、跨运行或状态变化前的检查不能通过。重复上报同一屏障不再清空证据，但新屏障、A→B→A 变化及检查期间的新不确定操作会使旧证据失效。恢复核实期间不运行有写入能力的动作 Hook；用户主动停止的 Interrupt 通知仍保留。

恢复回执记录在真正执行 `resolve_interrupted` 的 resolver run；结算旧 run 时可以跨 run 读取同一会话内的回执，但旧 run 必须被回执的 `affectedRunIds` 明确包含，且 `affectedCallIds` 必须精确匹配待结算调用。回执仍须通过 resolver call ID、问题 ID、回答时间、非空检查证据、`continue/released` 的结果及目标会话一致性校验。错误 session、未列出目标 run、空证据或其他调用都不能借跨 run 匹配解锁结算。

证据校验通过后，宿主才创建 `kind: recovery` 的“恢复核实”面板，普通 Agent 问题不能冒充确认。长摘要按面板预算预览，完整值仍在工具参数中。问题事件丢失时，等待用户状态可从权威待处理快照恢复并手动刷新。用户拒绝、未回答或确认期间状态变化均不解锁；没有待恢复操作的调用是无弹窗的空操作。不确定的旧记录需要检查和人工确认；损坏或无法识别的记录会保留，不能仅凭确认直接清除。

确认只结算本次确实检查并确认的不确定调用，不删除无关执行中命令或待执行步骤；同工作区其他会话的匹配旧运行在其不活跃且记录未变化时一并结算，不能清理新运行。宿主已提交的确认不会因返回结果的校验器不可用而被旧检查点覆盖；工具结果校验失败仍如实保留，不补记成功。普通失败或中断、但无未决副作用的新运行不载入旧工具指纹，`npm test` 等新一轮验证可重新执行；真正恢复时仍防止直接重放已确认操作，旧验证结果不能当作当前修改后的验证证据。

同一运行内人工核实只释放本次不确定工具调用绑定的租约，不清除其他尚未结算调用的租约；无归属或无法核实的租约仍阻止恢复，清理仍在进行时也不能确认。确定完成的单次文件写入在结果与检查点结算后释放其写入租约；仍在运行、清理未确认或副作用不确定的操作继续受保护。

恢复去重限于账本中已记录、工具名与规范化参数一致的可能产生副作用的调用，账本最多保留 2000 项；只读工具可重读，不保证不同参数或任意外部操作恰好执行一次。异常或损坏的旧恢复记录也会保守要求核实，不代表已证明发生副作用。连续失败与其他保护仍可能结束当前策略。本版自动验证阶段尚不能把每个被去重的旧验证调用单独归类为“本次未执行”，因此“验证阶段完成”可能只表示该阶段结束；必须核对实际输出，`NOT replayed` 不能算新修改验证通过。

## 模型连接等待

设置 → 运行与集成 → 运行治理提供模型连接等待检测：

| 检测 | 默认值 | 重置条件 |
| --- | ---: | --- |
| 首个有效响应 | 5 分钟 | 收到有效正文、思考或工具参数 |
| 流空闲 | 15 分钟 | 每次有效正文、思考或工具参数推进 |

规则：

- 有效值为 0 到 1440 分钟；0 关闭对应检测。
- 心跳、空响应、用量统计和重复空片段不重置流空闲计时。
- 等待工具、审批或用户输入期间不计入模型流空闲。
- 超时沿用当前模型请求的自动重试预算；用户主动取消不重试。
- 超时或截断的模型输出不能执行未完成的工具调用。
- 这是单次模型请求的网络等待保护，不是任务、SubAgent、命令、审批或 Office 检查的总运行时限。主 Agent 和 SubAgent 都没有固定总运行寿命。

## 两层管理策略

机器管理员策略位于：

```text
%ProgramData%\MingshenHarness\managed-policy.json
```

应用策略由当前 Windows 用户在设置中配置。两层都使用版本 1 的 JSON 结构，实际有效策略还会叠加内置安全边界、Agent 模式、项目信任和执行环境限制。

最小示例：

```json
{
  "version": 1,
  "capabilities": {
    "network.request": "ask",
    "command.execute": "deny"
  },
  "allowedExecutionModes": ["worktree", "docker"],
  "office": {
    "minimumStatus": "rendered",
    "maxRepairRounds": 2
  }
}
```

决策语义：

- `deny` 优先，低层策略不能把它改回 `ask` 或 `allow`。
- `ask` 要求在实际调用入口取得对应批准。在 Agent 会话中，用户选择的完全访问覆盖 Agent 配置与仅来自用户应用策略的 `ask`，包括主 Agent、子 Agent 和团队成员的待处理请求。机器层也要求审批或来源不明时仍需手动确认。切回请求批准后不会复用完全访问期间的放行。
- `allow` 只表示管理策略没有额外阻止，不绕过内置边界、Profile、审批、隔离、写入锁或项目信任。

可限制的宿主能力包括供应商与图片请求、网络与网页、浏览器、文件、工具、命令、交互终端、MCP、Skill、插件与 Hook、扩展市场更新、子 Agent、Office 验证和开发者 API。创建交互终端必须在启动 Shell 或其用户 profile 之前先检查 `command.execute`；`deny`、`ask` 和无效策略均 fail-closed，不能弹出空终端，也没有可绕过启动 Shell 的交互审批旁路。

依赖管理和应用更新也使用逐阶段门禁，而不是只在页面入口检查一次。自动或手动依赖检查若会发起网络请求、验证签名、执行安装器、探测命令或启动 Docker，网络、命令和安装阶段会分别重新读取有效策略；显式用户批准不能覆盖机器层或应用层 `deny`。更新元数据请求、ZIP/安装器下载、启动安装器前后也逐次检查；应用在销毁数据库前保留原始用户策略快照，并在实际 `app.relaunch` 前重新读取机器策略、完成最终 `command.execute` 检查。策略损坏、检查失败或拒绝时跳过安装器并正常退出，不能用旧批准或旧 revision 继续执行。

有效策略查询同时返回整体 `revision`、`status.machine`、`status.user` 和 `capabilityDecisionsByLayer`。机器层包含策略文件路径与该层 revision，应用层标记为当前用户配置；两层分别列出已声明的能力决策。实际拒绝的 `sources`（开发者 API 中为 `policySources`）进一步给出触发层、该层 revision、规则原因和机器策略路径。运行记录里的 `policyRevision` 是接纳时快照；执行过程中策略发生变化时，当前拒绝信息以该次调用的 `revision`/`sources` 为准。

当前用户应用策略的保存使用 compare-and-set：界面或调用方必须提交最近读取的 `status.user.revision` 作为 `expectedRevision`。只有 revision 仍匹配当前用户层时才在同一 SQLite savepoint 内写入策略与新写版本；其他窗口、后台调用或旧页面已先写入时返回 `conflict`，不会覆盖新配置。初始无用户策略时使用 `missing`；现有旧策略没有写版本元数据时以当前内容 revision 兼容读取，首次成功保存后改用独立写版本 `revision`，因此同内容反复切换也不会让旧令牌重新生效。revision 是并发写入栅栏，不应用作文件哈希或安全声明。该 CAS 只作用于当前用户的应用策略，机器管理员策略仍只读。

运行记录同时保存最近一次实际拒绝的 `lastPolicyDenial`，其中包括 `revision`、`code`、`reason`、`scope`、`sources` 和发生时间。更新这条元数据不会覆盖接纳时的 `policyRevision`，也不会改变运行当前状态。拒绝元数据和 `runtime.policy_denied` 事件在同一事务中持久化；临时事件达到默认 30 天或 256 MiB 保留边界并被清理后，运行查询和会话快照中的最新拒绝信息仍保留。字段按源码上限截断，不包含或替代完整策略文件。

机器策略文件不存在是正常状态。文件存在但出现以下任一情况时，有效策略状态变为无效：

- 不是普通文件，或通过符号链接提供。
- 无法读取或超过 256 KiB。
- JSON 损坏、包含未知字段、版本不支持或值超出规定范围。
- 未通过当前实现的结构校验。

策略无效时暂停新的模型、工具、扩展、Office 验证和开发者派发；历史查看、诊断、停止、清理和修复设置仍可用。开发者 API 经过 Bearer 认证的现有历史读取、会话快照、运行查询和有效策略查询保持只读可用，以便定位策略错误；该诊断旁路不允许写请求、计划认领或 Office 检查。修复文件后，下一次调用前会重新读取，不需要重启。

策略治理的边界：

- 它是宿主能力治理，不是 Windows 沙箱、EDR 或文件系统 ACL。
- `full_access` 不能放宽 `deny`、无效策略或内置安全边界。
- 已经发出的网络请求、已启动的进程和远程副作用不能因随后修改策略而撤回。
- 应用不会自动修改 `%ProgramData%` 的 ACL。机器策略目录和写入权限应由管理员使用组织认可的部署方式保护。

## 工具结果契约

新的统一 `ToolOutcome` 同时表达：

| 字段 | 作用 |
| --- | --- |
| `status` | `success`、`partial`、`failed`、`denied`、`cancelled` 或 `unverified` |
| `effect` | `none`、`confirmed` 或 `uncertain` |
| `retryable` | 是否允许按策略重新尝试 |
| `codes` | 稳定的原因码 |
| `validation` | `validated`、`not_declared`、`invalid` 或 `unverified` |
| `evidence` | 输出 schema、副作用、文件哈希或恢复引用等证据 |
| `output/isError` | 兼容旧调用方的文本和错误布尔值 |

工具结果先执行、再规范化和校验，然后才结算账本、检查点、写入租约、PostToolUse Hook 和持久结果。Schema 校验失败不能记成功。外部工具声明的 Schema 与结构化结果在独立 worker 中校验；Schema 最大 64 KiB、最多 64 层，外部结构化结果最大 2 MiB / 100,000 个值，单次校验 3 秒，最多 2 个并发 worker 和 32 个排队任务。远程或文件型 `$ref` 不会加载，超过上限、循环引用或 worker 不可用时均 fail-closed。旧文本工具没有声明输出 Schema 时仍可运行，但必须标为 `not_declared`，不能宣传为强结构验证。

如果写操作已经发生或可能已经发生，而后续校验失败或进程状态不确定，宿主保留写入屏障并要求先核实实际副作用，禁止自动重放。MCP 的 `outputSchema/structuredContent` 和自定义工具声明的输出 Schema 也遵循此规则。

大输出转存与结果结算采用持久化优先：

- 大输出成功转存时必须同时提交恢复索引；转存失败不能把恢复引用伪装成可用。若工具已经完成，仍保留真实 `ToolOutcome` 和 `TOOL_OUTPUT_RETENTION_FAILED` 证据缺口。
- 检查点、写入租约或其他结算阶段在工具执行之后失败时，结果改为 `effect: "uncertain"`、不可自动重试，并保留写入屏障；不能因为结果消息尚未入库就假定工具没有执行。
- 消息持久化失败会回滚该次消息写入，并仅在有界回退条件满足时保存无图片版本；实时通知或界面派发失败不会重复执行工具，也不会再次存储同一结果。
- 永久数据库写失败无法保证结果已落盘。用户或外部客户端恢复时必须先执行真实副作用检查；恢复接口不会把内存中的乐观输出当作已持久事实。

## 办公交付的外部信任边界

宿主办公交付服务可以生成并核验最终文件 SHA-256、结构、公式、渲染和视觉证据。开发者 `/v1` 接口只开放 `prepare` 与 `check` 两个外部动作，并逐阶段重检会话模式、执行环境、`full_access`、工作区相对路径和管理策略。

`visual-batch` 与 `record-visual` 只供桌面任务工作台在宿主内部续接视觉复核。外部调用固定返回 `403 OFFICE_EXTERNAL_VISUAL_EVIDENCE_UNTRUSTED`，不能提交或改写视觉证据，响应不会把外部结果标为 `hostVerified: true`。外部 `check` 可以请求宿主执行受控验证，但必须由宿主生成证据和最终回执，不能由调用方自报通过。

## 计划步骤认领

活动计划以会话现有计划为唯一任务来源。协同工作包应关联同一个 `planStepId`，不能再维护一套无关联的并行任务清单。

认领规则：

| 项目 | 默认值或行为 |
| --- | --- |
| 心跳 | 每 1 分钟 |
| 租约 | 5 分钟 |
| 执行者 | 必须绑定所属会话、`runId` 和授权的 Agent Profile |
| 子任务权限 | 只能认领父级计划明确授权的步骤 |
| 生成号 | 计划 generation 变化后，旧 generation 的迟到回写被拒绝 |
| 并发 | 同一 generation 的同一计划步骤只能有一个未解决认领 |

租约过期只把认领标为 `stale` 并触发核活，不会杀死任务或仅凭超时就释放、重派写操作。旧计划中的失效认领可能阻止后续工作区修改；当宿主确认精确归属运行已终止、本地清理完成、检查点及恢复记录有效，且没有未确认副作用或其他工作区写入时，会结算符合条件的旧认领。未完成步骤回到 `pending`，不标为已完成；新执行者之后仍须正常认领。用户修改正在执行的步骤前应先停止并结算归属运行。

有未确认副作用时，Agent 须用只读工具检查真实状态并调用 `resolve_interrupted`，宿主接受证据后才创建“恢复核实”面板，由用户决定是否继续。旧运行检查点缺失且其归属、终态及其他恢复记录可核实时，面板会明确说明缺口，并要求检查文件、进程和远程操作；确认后对应未完成步骤仍仅回到待办。损坏或无法识别的记录、无法核实的运行归属及并发活动不会被自动解锁；状态在确认期间变化也会阻止释放。普通 Agent 问题不能代替宿主确认。

运行诊断中的 `PLAN_CLAIM_CONFLICT` 表示计划步骤已有冲突认领；`PLAN_CLAIM_RECOVERY_REQUIRED` 表示执行中步骤缺少可用的匹配认领，或旧认领暂不能安全恢复；`PLAN_CLAIM_RUN_NOT_ACTIVE` 表示认领所绑定的精确执行者当前不活跃；`PLAN_CLAIM_ERROR` 是其他认领处理错误。应结合具体详情、当前计划和真实运行状态排查，不能仅凭代码断言已有副作用或直接清理记录。

开发者 `/v1` 的 `GET|POST /v1/tasks/claims` 支持 `claim`、`heartbeat`、`settle` 和 `recover`。`claim` 原子绑定步骤 generation、真实 `runId` 和授权执行者；`heartbeat` 只能由匹配的 `ownerRunId` 续租，并会推进 `claimVersion`。直接 `settle` 只接受 `completed` 或 `released`，外部请求必须提交调用方最近读取的正安全整数 `expectedVersion`；缺省或格式错误返回 `400`，心跳等变更让旧读数失效时返回 `409 PLAN_CLAIM_CLAIM_VERSION_CONFLICT`。宿主还要求 active 且有效的租约、仍在聊天运行时存活的精确所有者运行，以及没有活动工具、命令、清理状态、文件租约、执行安全状态或工作区写屏障。`stale` 或 `cancel_requested` 只能通过 `recover` 处理；宿主会确认精确运行已经停止，并核对每个不确定 effect 在最终副作用之后完成的不同只读检查证据，不重新派发写操作。接口仍受管理策略、会话归属和计划 generation 检查，不能用任意 `runId` 伪造认领或替另一个执行者续租。停止请求的 HTTP `202` 只表示 `stopRequested`；客户端必须观察准确运行的终态，不能把 `cancellationConfirmed:false` 当作已停止。

协同工作向现有计划安全追加步骤时，会在同一事务中核对原计划、generation 和认领，并将仍有效的活动认领 revision 一并更新；有冲突或活动租约已变化时整体拒绝。`stale` 或取消中的认领不会因为追加步骤而变回有效状态。

## 多 Agent 协作与写入保护

子 Agent 并发上限是应用级设置，范围 0–8，默认 3。大于 0 时，自动委派、手动 `@` 和已有子会话的继续运行共享上限，超额任务排队；设为 0 则禁止创建或启动子 Agent，已有子会话也不能继续运行，但历史可只读查看。运行中或排队的子任务尚未结束时不能设为 0，须先等待或停止；设置失败保留原值，不清除配置与会话数据。

主 Agent 派发后台 SubAgent 后仍可推进独立工作，完成通知可在父任务后续模型请求中提供。通知是有界摘要，不是最终结果或验证通过的证明；父任务在收尾前仍需通过 `wait_subagents` 收集结果并检查证据。`subagents_status` 只查询本轮任务状态，不消费结果；`send_subagent_message` 向本轮活跃子任务排队指导，在子任务下一次模型请求中接入，不中断当前请求、不重启已结束任务，也不保证消息已被处理。父任务继续工作不改变子任务的审批、隔离、计划 generation 或写入租约。

子任务活动可区分准备、已发出模型请求并等待有效响应、模型流有效进展、模型重试、工具执行、工作区写锁、审批及用户提问；同时发生时按审批、提问、写锁、工具的顺序显示。辅助模型和上下文压缩仍显示为准备，状态只是本地瞬时诊断，不能单凭它认定模型停滞或外部操作已完成。字段名称及不确定的用户等待状态见[开发者接口](DEVELOPER_API.md#运行与停止)。

`wait_subagents` 可按任务 ID 选择，支持等待任一任务或全部任务。普通模型调用省略参数时选择本轮全部未交付任务，最多等待 30 秒；若同一工具批次后面还有工具，且没有显式传入 `timeout_ms`，宿主改为 0 毫秒立即查询，以免默认等待挡住后续工具。调用方也可显式指定 0–300000 毫秒，0 表示立即查询。等待超时不会取消子任务，主、子 Agent 不因此获得总运行时限；宿主在最终收尾仍会等待未交付任务真正结束并收集结果。父任务能否同时推进独立工作取决于模型的分工和工具调用，不能保证每次都会并行。子任务交付采用有界的最终答复，截断或超出扫描限制时标记 `SUBAGENT_RESULT_INCOMPLETE`，应查看保存的子会话，不能把不完整结果或 QA 内容当作验证通过。

停止父运行时只向该运行信号派生的子任务及其准确的 `delegatedRunId` 发出取消，不因旧父子会话关系停止子会话后来独立启动的新运行；仍须等待相应运行和清理真正结束。删除会话仍递归处理整个子会话树，应用关闭时仍停止所有活动运行。对不确定写入和清理的保护不因停止范围缩小而放宽。

子任务与父任务共享原工作目录，不自动创建 worktree。`spawn_subagent` 的可选 `write_scope` 用来声明预期修改范围并供宿主协调检查；它不是操作系统隔离，也不授予额外权限。应尽量为并行任务分配不同文件，保留已有权限、隔离和工作区边界。

同一轮受管协作任务争用文件或目录租约时，宿主会进行可取消的有界等待。若写入者已释放，返回 `COORDINATION_REFRESH_REQUIRED`；若仍持有，返回 `COORDINATION_WRITER_BUSY`。两者都表示当前操作未执行，结果为 `partial` / `effect: none`，不是中断恢复，也不会要求用户选择或停止协作者。父任务持有仍在运行的后台命令时，应先通过 `write_stdin` 查询并完成命令结算，再等待可能需要工作区的子任务。后续修改前应重新列出工作区并读取受影响的已有文件，再依据新状态准备操作；不能原样重放旧操作。独立会话间冲突继续使用原有审批流程。

同组成员读取后文件已变化时，本次写入会被拒绝，要求先重读并重新生成修改，不覆盖他人的新内容，也不进入 `resolve_interrupted`。真正的执行或清理不确定仍需使用前述恢复流程；不能把普通争用当作未决副作用，也不能把恢复确认当作绕过实际活动写入的许可。

插件动作 Hook 在派发前先只读检查当前事件是否有匹配的可执行动作；确定没有时不申请工作区写锁。此预检不会执行插件命令或 MCP 动作，也不替代实际派发时的策略和审批检查；声明无法读取时仍交给正常派发路径报告。用户主动停止时的 `Interrupt` 通知保持独立处理。

`Stop` 或 `SubagentStop` 完成 Hook 若因同组写入租约争用而未执行，宿主保留任务已经产生的真实结果，并单独在运行活动中标记该 Hook 未执行；它不会自动重放 Hook，也不会把该警告拼入子任务或 QA 的结构化结果。未执行 Hook 不能当作执行成功，任务本身仍须按实际结果和证据判断；其他执行失败或副作用不确定仍按各自状态处理。

多角色总控将工作包关联到现有计划，父任务工具结果批次持久化后，宿主在真实父 `runId` 下执行排队的验证，再进行独立 QA；QA 追加检查也受权限和同样的验证限制。工作包请求、完成通知或排队状态都不等于已执行验证。最多执行六条去重后的验证命令；未请求验证、超过预算、命令受阻或结果未通过时不得标记完整验证通过，普通协作争用同样不能计作通过。具体工具参数见[开发者接口](DEVELOPER_API.md#多-agent-运行时工具)。

协同工作者或 QA 结束后，符合安全结算条件的认领会保守释放，对应计划步骤回到 `pending`，不是自动变为 `completed`；不确定操作仍保持保护。验证步骤在各批检查安全结算后也可回到待办，以便后续验证批次复用。任务执行、验证和 QA 的实际结果以持久协同记录为准；父任务应核对该记录和证据，再按计划规则结算状态，不能仅因计划显示待办就自动重做已经完成的文件写入。

协同运行活动归属于实际父 `runId`，协同任务自身的独立标识仍保留在持久协同状态中，用于区分各次协同。客户端应按父运行的真实生命周期显示运行状态，不把协同标识当成另一个长期运行的宿主运行。

## 工作区快照与变更统计

工作区快照与上述运行快照、上下文用量快照是不同记录。工作区的完整快照和局部文件检查点由“设置 → 快照与轨迹”按实际工作文件夹列出，可查看同一目录下不同会话创建的记录；运行轨迹仍按会话查看。删除会话不会同时删除工作区快照。保留策略全局适用于所有工作目录，默认永久保留，也可设置 1–3650 天或手动删除。启用按天保留后后台清理过期快照，使用中的工作目录会跳过；手动刷新可更新列表。

WorkAgent 和 CodeAgent 默认在首次获授权的受管文件写入前收集有界 Git 基线，只为实际目标创建文件检查点。目标保护失败时停止该写入。未启用可写扩展的普通只读运行跳过目录复制。随后遇到命令、格式化、可执行扩展发现或动作 Hook 等影响范围更广的操作时，自动完整快照保存该操作之前的目录状态。此时早先的文件检查点仍可恢复，完整快照可能包含本轮已完成的文件写入。显式保存的旧完整快照开关沿用原选择，可在“设置 → 快照与轨迹”选择受管文件按需保护。完整文件快照排除 `.git`、`node_modules` 和构建缓存等目录，最多 1 GiB、100,000 个文件，不是整目录备份。完整快照创建失败会报告“完整快照不可用”，修改仍可能继续，不能保证整目录撤销；局部检查点仍按受管文件工具的原有权限与容量限制执行。Git 变更收集有时间、输出和文件预算；未完整取得路径、行数或变更指纹时活动中提示统计不完整，不保证覆盖全部元数据，也不能以缺少条目认定没有变更。

恢复前须确认当前、父子目录及可解析别名没有活动任务、恢复或未决写入屏障；恢复过程中同样阻止重叠目录的新活动。恢复可能覆盖或删除工作文件夹内文件，宿主先尝试创建对应安全快照；查看实际结果后再继续。复制无法确认已结束时保留记录与副本，不作为可用快照，也不会自动删除；不能通过删除保护记录来认定副作用已结束。

此互锁仅覆盖宿主追踪的 Agent 运行、写入租约及恢复屏障，不是全系统文件占用检测或任意进程写入锁；内嵌终端和外部编辑器、脚本、同步程序须在恢复前自行停止写入。目录保护使用真实路径重叠检查，列表归组则使用保存路径及 Windows 大小写规范化，不保证自动合并目录别名。

## 审批记录与授权边界

现行审批通过 `approval_decided` 持久事件记录会话、运行、工具调用、决定、来源和时间。同类批准和切换完全访问会同时保留原始意图与实际的单次批准结果。`local_control` 仅表示本机控制入口，不认证具体自然人；`automatic_review` 表示模型审核路径。记录阶段为 `decision_recorded`，不表示工具执行成功。决定记录失败时，该待审批操作不会被释放。

Approval decisions are persisted as `approval_decided` events associated with the session, run, tool call, decision, source and time. Batch approvals and full-access changes retain both the requested intent and the effective single-call decision. `local_control` identifies a local control path, not an authenticated person; `automatic_review` identifies the model-review path. The `decision_recorded` stage does not prove tool execution. A failed decision write does not release the pending operation.

已落盘的审批请求与决定随数据库保留；旧版未记录的人工决定不会补造。待审批 Promise、处理去重缓存和会话级授权是进程内状态，重启后不会作为有效授权恢复。恢复运行仍须遵守当前策略并重新请求必要的批准；审批历史、会话恢复和文件检查点恢复不是同一操作。

Persisted approval requests and decisions remain in the database. Older decisions that were never recorded are not fabricated. Pending promises, deduplication caches and session grants remain process-local and are not restored as live authorization. Resumed work still follows current policy and requests approval where needed. Approval history, conversation recovery and file checkpoint restoration are separate operations.

## 数据库迁移与备份

1.3.7 将数据库从 schema 10 升至 schema 11，新增：

- 运行、请求接纳和持久事件。
- 计划 generation、步骤认领和租约。
- Office 交付回执与临时证据索引。

现行 1.4.02 源码实验候选使用 schema 13，将目标、不可变验收标准修订、证据关联、完成判定、验证任务命令回执、计划快照、运行／团队绑定和有序结算账本并入同一次升级；schema 12 的逐请求用量和旧累计值来源规则保持。schema 12 数据库进入 schema 13 前使用 SQLite `VACUUM INTO` 创建 `.pre-v13-backup-*`；schema 1–11 数据库保留之前逐级升级时创建的 `.pre-v12-backup-*` 恢复点，并在进入 schema 13 前另外创建 schema 12 的 `.pre-v13-backup-*`。备份分别保留 schema 12 或旧来源库，不保存经过 schema 13 的中间状态。备份失败则不开始对应迁移；重启时验证并复用有效备份。新数据库逐级创建到 schema 13，不生成空库备份；已经是 schema 13 的数据库不反复备份。每一步迁移失败会回滚该步，保留原始备份及已完成的中间迁移，不清空历史。

The current 1.4.02 source experimental candidate uses schema 13, adding goals, immutable acceptance-criteria revisions, evidence links, completion decisions, verification command receipts, plan snapshots, run/team bindings and an ordered settlement ledger in one migration while retaining schema 12 usage records and legacy-total provenance. Schema 12 receives a complete SQLite `VACUUM INTO` `.pre-v13-backup-*` copy. Schemas 1–11 retain their earlier `.pre-v12-backup-*` recovery point and receive an additional schema-12 `.pre-v13-backup-*` copy before the v13 migration. A valid existing copy is checked and reused after restart. A backup failure prevents its migration. Fresh databases migrate through to schema 13, and already-current databases do not receive redundant upgrade backups. A failed migration rolls back that step; the original backup and successfully committed intermediate steps remain available.

迁移不重写旧消息、任务或工具历史，也不把旧记录追溯标成“已验证”。复制或 fork 会话时，计划会进入新的 generation，但不复制原会话的活动认领；原所有者、租约和写入屏障不会因为产生副本而改变。

升级后，1.3.x 程序不能打开 schema 13 数据库。回退应用版本前必须关闭应用，保留当前完整用户数据目录，并按目标版本的 schema 兼容范围使用升级前完整数据目录或对应备份，不能让旧程序直接覆盖或降级活动数据库。

A 1.3.x application cannot open a schema 13 database. Before rolling back, close the application, preserve the current complete profile and use the pre-upgrade directory or backup within the target build's schema compatibility. Never let the older build overwrite or downgrade the active database.

恢复副本命令（Node.js ≥24）：

```powershell
node scripts/restore-database-backup.cjs --backup 'D:\Recovery\mingshen.db.pre-v13-backup-example.sqlite' --output 'D:\Recovery\mingshen-recovered.sqlite'
```

路径为示例，需要替换为真实备份和**尚不存在**的目标文件。脚本只读验证 schema 1–13 备份、SQLite 完整性与外键，检查复制前后 SHA-256，输出字节数与校验值；拒绝覆盖文件、活动 WAL / journal 或不支持的 schema。它只创建恢复副本，不激活数据库、不迁移 schema、不替换配置、不解密凭据，也不恢复工作文件。失败时保留诊断副本，不自动重试或删除用户文件。

Replace the example paths with an existing backup and an unused destination. The Node.js ≥24 script validates schema 1–13 backups, SQLite integrity and foreign keys, checks SHA-256 before and after copying, and reports the byte count and hash. It refuses existing targets, live WAL/journal files and unsupported schemas. It creates a recovery copy only: no activation, schema migration, credential decryption or workspace restoration.

激活恢复前，完全退出主窗口、托盘及相关后台进程，另行完整备份当前用户数据目录（包括数据库旁文件、附件和文件检查点），并核对要使用的应用版本。恢复到旧备份会遗漏备份之后的新记录；不要删除新库。先在独立配置中验证副本，确认历史与文件检查点引用可用后，再由维护者进行替换。SQLite 备份不包含外部工作目录或检查点文件，因此不能将数据库恢复按钮或脚本当作文件检查点恢复。

Before activating a recovery copy, fully exit the desktop, tray and related background processes, preserve a complete copy of the current profile including database sidecars, attachments and file checkpoints, and verify the intended application version. An older backup lacks newer records; keep the newer database. Validate the copy in an isolated profile before a maintainer replaces anything. SQLite backups do not contain external workspace or checkpoint files; database recovery and file checkpoint restoration are separate operations.

## 排查顺序

1. 在设置 → 运行与集成 → 运行治理查看有效策略 revision、机器策略和应用策略状态。
2. 策略无效时只修复对应 JSON；不要删除数据库或把项目文件改成 `full_access` 来“绕过”。
3. 运行异常时先读取 `runId`、状态、事件游标和会话快照，确认是失败、中断还是策略阻止。
4. 事件游标返回 `CURSOR_EXPIRED` 时重新取快照，不要复用旧增量。
5. 工具显示失败但可能已有副作用时，先检查文件和外部系统；不要直接重试写操作。
6. 计划步骤租约过期时先核活原 `ownerRunId`，确认停止和副作用后再处理，不能只改数据库状态。

## 当前验证边界

本文对应源码接口和默认限制。2026-11-27 的 typecheck、Lint、完整串行 Vitest、post-native 生产构建、治理 UI native 和资源预检属于并发生图、600 秒 generation 与默认浏览器打开入口加入前的治理冻结基线，不能单独证明当前工作树。该基线 full 为 session **81543**：225 个文件（222 通过、3 环境跳过）、3095 项通过、15 项跳过、0 失败；post-native `pnpm build` 退出 0，main 186、renderer 2,373、preload 3 个入口。治理 UI native 证据 `.impeccable/review/v137-runtime-governance-ui-1795773415680/result.json` 为 3 passed、1 QuickChat separate skip、8 张截图、8 组布局、0 runtime errors，全部无横向溢出，并完成真实可见区域与 `elementFromPoint` 遮挡检查；session **33082** 的资源预检为 13,877 项。1.3.7 后续生图和诊断改动的 focused、native、full、类型检查、Lint、生产构建、资源预检和正式包结果见 [1.3.7 验证记录](VALIDATION_1.3.7.md) 的最终矩阵，均为历史结果；1.3.8 的实际范围另见[本轮验证](VALIDATION_1.3.8.md)。

真实 Microsoft Office COM 重算/渲染、真实付费视觉模型、Office/LibreOffice/均未安装完整三环境矩阵、断线与并发认领的生产负载、策略部署 ACL、全部桌面/托盘/快捷 Chat/桌宠/API/SDK/ACP 长时一致性以及正式安装、升级、卸载仍未验收。任何失败、跳过或环境缺失都应保留在验证记录中，不能用本文替代。
