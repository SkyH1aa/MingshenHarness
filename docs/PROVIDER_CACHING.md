# Gemini / DeepSeek 缓存适配说明

适用版本：1.4.02 源码实验候选。官方资料核查日期：2026-11-11。本文区分供应商机制、当前客户端实现与尚未进行的真实计费验证；用户操作说明同时内置于中英文使用手册。本次版本同步不表示已重新核查该日期之后的供应商接口或计费规则。

## 为什么需要适配

提示缓存复用的是服务端认定可复用的历史前缀。固定系统提示和工具定义并不充分：工具续接还可能需要供应商返回的签名或原生推理字段，客户端重新生成助手历史时丢掉这些字段，会改变请求表示或破坏续接。当前实现因此同时保持前缀与必要的原生状态，而不是通过统一添加某个“缓存开启”参数提高命中率。

Google 说明 Gemini 支持自动的隐式缓存和单独创建资源的显式缓存；公共长前缀的位置与后续请求间隔会影响隐式复用，命中不保证。显式缓存有独立的有效期和存储计费，不能把 OpenAI 的 `prompt_cache_key` 当作 Gemini 缓存资源。DeepSeek 的上下文缓存同样由服务端自动处理重复前缀，命中与未命中用量分别报告。[1][2][5]

本版本在原有三种协议之外增加 Google Gemini 原生 GenerateContent；不实现 Vertex AI 或 Google Interactions，也不声称所有兼容网关都提供相同的缓存或原生字段。

OpenAI Images 是独立的纯图片供应商协议，只执行图片生成、参考图编辑和连接测试，不参与本页的文本提示缓存、原生推理续接或语言模型适配。该协议不显示或接受提示缓存配置；通过缓存 IPC 写入会被拒绝，从文本协议切换进来时会清除旧缓存设置。即使内部调用省略输出模态，后端也默认图片；显式文字/混合输出和工具调用仍会拒绝。它不能充当聊天、审批、压缩、草稿润色或图片反推提示词模型。其 Base URL 必须以 `/v1` 结尾，完整 `/images/generations` 或 `/images/edits` 路径会被拒绝。

## 配置与官方识别

在设置 → 供应商与模型 → 选择供应商 → 连接 → 提示缓存中：

1. 官方 API 可保留“仅自动识别官方 API”；网关选择实际的 Gemini / DeepSeek 模型体系，并确认服务端透传相应原生字段。
2. 缓存方式保留“按模型体系适配 / 官方自动识别”，点击“保存缓存配置”，下一次运行生效。不要为官方 Gemini / DeepSeek 选择仅属于其他服务的缓存参数。
3. 使用供应商实际支持的 Model ID、能力、上下文及输出限制；模型体系不会更换模型或翻译协议。混合模型供应商建议拆分配置。

下表列出客户端自动识别的 Gemini / DeepSeek 范围。地址末尾可带 `/`；域名、路径、协议必须对应，不接受在地址中加入凭据、查询参数或锚点。其他路径不会因包含品牌名称而自动获得相应体系。

| 体系 | 应用协议 | Base URL |
| --- | --- | --- |
| Gemini | Google Gemini 原生 GenerateContent | `https://generativelanguage.googleapis.com/v1beta`（`x-goog-api-key`） |
| Gemini | Chat Completions | `https://generativelanguage.googleapis.com/v1beta/openai` |
| DeepSeek | Chat Completions | `https://api.deepseek.com`、`https://api.deepseek.com/v1`、`https://api.deepseek.com/beta` |
| DeepSeek | Responses | `https://api.deepseek.com`、`https://api.deepseek.com/v1` |
| DeepSeek | Anthropic Messages | `https://api.deepseek.com/anthropic/v1` |

前三种协议分别追加 `/chat/completions`、`/responses`、`/messages`；Gemini 原生追加 `/models/{model}:streamGenerateContent?alt=sse`，连接测试使用 `:generateContent`。不要把端点重复填写到 Base URL。原生网关允许以 `/v1beta` 或 `/v1` 结尾，其余通用网关仍按现有 `/v1` 校验。原生协议固定采用 Gemini 体系；手动选择体系不会翻译协议或扩大鉴权权限。原有 OpenAI / Claude 官方地址识别继续保留。

Gemini / DeepSeek 自动缓存策略为隐式模式：不自动附加 OpenAI 缓存键、Claude `cache_control` 或其他供应商提示，不创建收费的 Gemini 显式缓存资源。选择“不发送缓存参数”也不能关闭服务端自身的隐式缓存。界面的 Claude 保留时间只适用于确认支持的 Claude 缓存方式，不能控制二者的服务端有效期。

### 本版对稳定前缀的保障

1. 最终 System Prompt 会移除仅用于路由的 `session_id`、`turn_id`；实时运行事实、插件上下文和用户提交钩子作为临时 user wire 上下文进入真实消息锚点或宿主选定的变化边界，不写回真实对话历史。插件 `BeforeModelRequest` 的位置由其兼容默认或显式 `position` 决定，不能概括为一律追加到请求末尾。
2. `BeforeModelRequest` 插件的 `position` 省略时默认是 `before`，这是现有插件清单的兼容行为。无论 `before` 还是 `after`，内容都作为普通、不可信的用户上下文进入真实消息锚点的 wire 投影，不会写入 System Prompt；会话级 wire context ledger 会在同一兼容缓存作用域内为后续工具轮及后续用户轮保留已发送的临时内容及其锚点，而不是重写已发送历史或工具配对，并在成功压缩、编辑重写、删除会话或作用域变化时弃用旧锚点。通用 Hook 历史上返回的裸字符串或 `systemContext` 仍可被接受，但 1.4.01 起也只会降级为普通 user tail context，不能借兼容字段改写稳定前缀。只有显式 `after` 才会把新增内容放到当前请求的尾部；需要长期稳定前缀时，应关闭每轮变化的时间、检索片段和记忆注入，或显式使用 `after`。`before` 只会改变尚未发送请求的当前输入锚点，不能改写已经发送的请求。
3. OpenAI 兼容 `prompt_cache_key` 使用稳定 v2 缓存域，纳入供应商、规范化端点、协议、实际 Key ID、该 Key 所用 secret 的 SHA-256 指纹、模型、缓存配置、用途和会话。同一 Key ID 下替换 secret 也会建立新缓存域；原始 secret 不进入键、诊断或数据库。标题、摘要、审批、记忆、办公批次、AutoDrive 与主 Agent 不共用缓存域。
4. 网关 `session_id` 是显式选项。默认不发送；开启后仅发送可与真实会话稳定对应的不透明值，不同会话不会复用同一值。使用转发层时，同一活跃长对话还须由网关保持上游粘性，并按实际鉴权凭据隔离缓存。客户端只会回放同一用户运行中由上游实际返回的 `x-codex-turn-state`，不会生成、补造或跨运行复用该值。
5. CTX 会把主 Agent、办公批次和 AutoDrive 的缓存诊断分桶；办公批次与 AutoDrive 的 token 仍计入总用量，但其请求不再污染主 Agent 的相邻请求诊断。日常交互式编程与批量无头任务应分别使用 API Key 并分开统计，避免把一次性请求的低复用混入长对话判断。

## 原生续接状态

Google 要求保留模型实际返回的 thought signatures，并按原内容位置和顺序回传。官方 ADK 的 OpenAI 兼容转换器支持消息及流式 delta 的 `extra_content.google.thought_signature`；工具调用同样可携带该扩展。DeepSeek 思考模式的工具续接需要返回的原生推理字段，各兼容协议的表示不同。[3][4][6][7][8]

当前只保留通过格式、容量与完成状态检查的已返回内容：

| 体系与协议 | 保留的实际响应 |
| --- | --- |
| Gemini 原生 GenerateContent | 返回的完整 model Parts，保留 text/thought、functionCall、可选 id、thoughtSignature、空文本及签名所在 Part 的原边界 |
| Gemini Chat Completions | 助手消息及 function tool call 上的 Google thought signature |
| DeepSeek Chat Completions | `reasoning_content` 与对应的助手正文、工具调用 |
| DeepSeek Responses | 明文 `reasoning_text` 项及对应的 message / function_call 项；不请求 OpenAI 加密推理 include |
| DeepSeek Anthropic Messages | thinking、text、tool_use 内容块及返回的可选 signature，按原块顺序续接 |

原生状态以 `provider_state` 随会话保存在本地。重放须同时满足相同的供应商配置、模型 ID、协议和端点作用域，并再次核对可见正文、工具 ID、名称、参数及顺序。切换模型、协议或端点，或编辑到内容不一致时，不使用原作用域状态；普通可见历史继续按现有协议构建。返回字段畸形、冲突、超出容量、未完成或取消时不补造状态。

应用不从界面上的思考文字构造 `reasoning_content`，也不制造签名、拼接不兼容协议或索取 API 没有返回的隐藏推理。旧历史缺少原生字段时不能追溯补全，因此升级后旧会话可能仍存在前缀差异。需要对照时在新会话中使用相同供应商、模型和设置，观察连续请求及实际工具续接。

原生 Gemini 使用 `systemInstruction`、`contents/parts`、`generationConfig` 与工具 `parametersJsonSchema`。每个独立 functionCall 分配应用内部 ID 配对结果，同名工具仍按原顺序生成同一个 user 消息中的 functionResponse；没有服务端 ID 时不向 Google 补造 ID。`STOP` 后只接收空文本/签名尾部及用量，不合并或重排签名 Part。达到输出上限、安全拦截、畸形工具、截断或取消时不保存原生状态、不执行工具。[10][11][12]

原生思考配置：留空或 `auto` 不发 `thinkingConfig`；Gemini 2.5 Flash 的 `none` 使用 `thinkingBudget:0`，2.5 Pro 拒绝关闭，2.5 不将 low/high 等等级猜测为 token budget。3 及以上按所选模型支持发送 `thinkingLevel` 及 `includeThoughts:true`。具体可选等级仍由模型决定。工具选择使用 AUTO/NONE，原生接口没有 OpenAI `parallel_tool_calls` 开关；本地是否并行执行读取仍受模型配置及应用权限限制。[10][11]

Token Saver 保持带原生状态消息的可见正文与工具配对完整，不做结构化精简、摘录或去重；指纹包括作用域和状态内容摘要，替换记录不复制不透明载荷。独立文本摘要不透传 `provider_state` 或不透明签名，可见正文按已有摘要规则处理；普通 UI 推理也不能作为可重放原生状态。上下文压缩仍会合法重建部分历史，不能无限累积原始历史只为维持缓存。

## DeepSeek 思考参数

当前官方 Chat 文档规定，显式 `thinking` 优先；省略或为 null 时根据 `reasoning_effort` 判断，`none` 关闭，`low`、`high`、`max` 启用，两者均省略时默认启用。应以所选模型和网关的当期文档为准。[6][9]

客户端对用户选定等级的映射为：

- Chat：`none` 显式发送 disabled；所选启用等级发送 enabled 与 `reasoning_effort`。
- Responses：使用 `reasoning.effort`。
- Anthropic：显式 thinking 开关及启用时的 `output_config.effort`。
- 等级未选择：不主动覆盖 API 默认行为。

应用不在代码中写死每个模型的缓存最低 token 数或有效期；这些能力、参数支持、可选等级和价格会变化。改变思考等级也可能改变请求表示，按任务需要选择后保持一致比频繁切换更便于诊断。

## 用量与排查

CTX → Token Saver 的缓存读取来自供应商报告，而不是前缀结构的推测。DeepSeek 的 `prompt_cache_hit_tokens` 已包含在完整 prompt 总量中，不能再重复加到输入；仅有命中/未命中计数时可以推导完整输入。Gemini 网关若返回原生 `usageMetadata` / `usage_metadata`，使用已报告的 prompt、cached-content、candidates、thoughts 与 total 字段作兼容备用读取；这不表示其 OpenAI 兼容接口一定采用原生字段。[4][9][10]

有效标准 usage 字段优先，包括明确的 0。未报告缓存字段保持未知；负数、非整数、溢出、缓存量超出输入或互相冲突的计数不拼成有效命中。原生 Gemini 输出备用计数纳入已报告思考 token，完整 total 以供应商报告为准，不丢掉可能存在的工具开销。没有写入字段时不编造缓存写入量。

1.4.01 的上下文保护以有效供应商输入和实际输出为最近请求锚点，仅为尚未上报的新增内容估算增量，不再让整段历史的本地偏高估算覆盖实测锚点。界面、压缩判断和发送前预算使用同一校准边界；缓存命中 token 已在完整输入中，不能减去或重复相加。模型、请求配置、历史或摘要边界变化后，旧锚点失效，缺少有效实测数据时仍使用本地估算。旧版保存的高估用量会在验证原模型、历史和检查点后从有效观察值恢复；内部用量快照升级不改变数据库 schema 13，也不修改原始消息或供应商用量记录。

排查时区分：

- **前缀变化**：CTX 中的前缀诊断用于比较同一会话、用途的实际请求；工具/系统/历史、模型、端点或认证配置变化可能建立新基线。诊断结构一致仍不证明服务端缓存有效。
- **未报告**：网关未透传缓存统计时，界面显示未知，不能据此认定零命中。
- **明确零命中**：已返回 0 仍可能由模型最低长度、过期、路由或首次请求导致；软件不保证固定缓存率。
- **缺少原生状态**：历史记录或网关没有返回所需字段时，应用不能重建。应确认协议及网关透传，再观察新会话中的连续工具请求。

### `cache_read` 长期停在固定小数时怎么查

同一供应商、同一模型和连续多轮对话中，如果每次 `cache_read` 都只停在约 3,000–4,000 tokens、不会随已发送历史增长，应先按以下顺序排除客户端和路由造成的“稳定前缀被改写”：

1. **动态前部注入**：检查每轮 System Prompt 或首个上下文块是否加入精确到秒的时间、动态检索片段、随机运行标识或其他每轮变化文本。稳定规则、工具定义和已发送历史应保持原样；只有任务确实需要精确时间或动态结果时，才把该内容放到会变化的尾部边界，而不是改写最前面的静态提示。
2. **请求关系**：Python/`requests`、`httpx`、CI、自动化评测等一次性无头任务，每个请求通常是全新独立文本，没有上一轮历史可复用，低缓存率属于正常现象。不要用这类请求判断日常编程会话的缓存健康度；建议为交互式编程和批处理分别创建 API Key，分别统计。
3. **网关粘性**：若使用本地或团队转发层，必须原样透传 `prompt_cache_key`、`session_id` 和上游客户端实际提供的 `x-codex-turn-state`（供应商或网关实际支持时），按实际鉴权凭据隔离缓存，并让同一活跃长对话使用强粘性路由，不能在上游之间轮询。Mingshen 自身不会伪造 `x-codex-turn-state`，也不会让不同运行共用捕获值。不要为多个无关对话硬编码同一个 `session_id`，也不要每轮复制新的随机会话标识。

CTX → Token Saver 的前缀诊断只能证明客户端观察到的结构变化，不能单独证明上游缓存命中。应同时核对供应商报告的缓存读取、路由日志和网关透传配置；结构一致但仍不增长时，再检查账号、端点、鉴权作用域和上游节点是否实际共享缓存。

本轮使用本地模拟协议、单元测试和隔离数据验证客户端行为，没有发起付费供应商请求或宣称真实缓存率已经达到某个数值。具体执行结果由版本验证记录维护。

## 数据与边界

DeepSeek 实际返回的明文推理与 Gemini 不透明签名属于本地会话数据；它们不等于 safeStorage 凭据密文。原生续接只回到匹配的既有供应商范围，不新增 Mingshen 或腾讯云端接收方。导出、复制数据库和共享会话前应检查这些数据；删除本地会话不撤回已经发送给供应商的内容。完整说明见[隐私政策](PRIVACY_POLICY.md)。

当前 1.4.02 源码实验候选继续使用 schema 13，保留全部历史迁移和原数据，以及已有的逐请求用量、持久运行、请求接纳、可续接事件、计划认领和办公交付回执记录。schema 12 保留旧累计值来源规则；schema 13 同时加入目标、验收标准、证据关联、完成判定、验证任务、计划快照、运行／团队绑定、跨域有序结算账本和人工核对状态。没有请求日期的旧累计用量仍不会补造逐日记录、峰值日或最近请求。政策修订号保持 `2026-11-04.3`。

schema 12 数据库升级前会生成 `.pre-v13-backup-*`；schema 1–11 继续保留既有 `.pre-v12-backup-*`，并在进入 schema 13 前生成一份 schema 12 的 `.pre-v13-backup-*`。备份使用 SQLite `VACUUM INTO`。1.3.x 程序不能打开 schema 13 数据库；回退前须退出应用并保留完整用户数据目录。仓库工具 `node scripts/restore-database-backup.cjs --backup "<升级前备份.sqlite>" --output "<未使用的恢复副本.sqlite>"` 接受 schema 1–13，仅验证并建立独立副本，不覆盖或激活应用库，也不迁移系统加密凭据；不能降级活动数据库。详见[使用手册](USER_GUIDE.md)。

## 官方来源

以下均为官方文档或官方项目源码，核查于 2026-11-11。动态网页和 `main` 分支以后可能更新；具体支持以实际接口、模型和网关当期文档为准。

1. [Google Gemini：Context caching](https://ai.google.dev/gemini-api/docs/caching)
2. [Google Gemini：OpenAI compatibility](https://ai.google.dev/gemini-api/docs/openai)
3. [Google Gemini：Thought signatures](https://ai.google.dev/gemini-api/docs/thought-signatures)
4. [Google ADK Java：ChatCompletionsResponse](https://github.com/google/adk-java/blob/main/core/src/main/java/com/google/adk/models/chat/ChatCompletionsResponse.java)
5. [DeepSeek：Context Caching](https://api-docs.deepseek.com/guides/kv_cache)
6. [DeepSeek：Thinking Mode](https://api-docs.deepseek.com/guides/thinking_mode)
7. [DeepSeek：Responses API](https://api-docs.deepseek.com/guides/responses_api)
8. [DeepSeek：Anthropic API](https://api-docs.deepseek.com/guides/anthropic_api)
9. [DeepSeek：Create Chat Completion](https://api-docs.deepseek.com/api/create-chat-completion)
10. [Google Gemini API：GenerateContentResponse / UsageMetadata](https://ai.google.dev/api/generate-content)
11. [Google 官方 API discovery：GenerateContent、FunctionCall、ThinkingConfig 与模型分页定义](https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta)
12. [Google Gen AI JavaScript SDK：流式会话历史保留](https://github.com/googleapis/js-genai/blob/main/src/chats.ts)

本轮原生协议核查直接读取了第10项API文档、第11项机器可读定义和第12项官方SDK源码。当前转向 Interactions 的思考介绍不能套用为 GenerateContent 参数；无法取得正文的 thought-signatures 页面重定向也不算逐字复核。
