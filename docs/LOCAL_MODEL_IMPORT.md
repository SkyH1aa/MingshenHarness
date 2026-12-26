# 本地模型发现与导入

适用版本：1.4.02 源码实验候选 · Windows 10/11 x64

该功能帮助用户把本机受支持的 Agent 和 Bridge 的模型配置选择性导入到 Mingshen Harness，减少手工填写。它不是第三方软件的账号迁移工具，也不保证模型可调用或授权；所有模型请求仍由用户选择的供应商或网关处理。

## 操作

1. 在首次供应商配置页，或打开 **设置 → 供应商与模型 → 导入本地模型**。来源默认勾选，可取消不需要的来源；点击 **扫描** 才开始读取。若配置不在默认位置，点击来源旁的文件按钮选择相应格式的本地配置文件；更改来源或路径会使旧扫描结果失效。
2. Magpie 默认读取本机连接清单；如需手动指定，展开 **Magpie 网关**，勾选 **使用手动网关** 后填写本机 Base URL 和可选扫描 API Key。提供 Key 时会向该本机网关的 `/models` 请求列表；不填 Key 时仅使用地址匹配的本机连接清单。默认显示的地址只是输入初值，不保证 Magpie 实际使用该端口。
3. 核对每个来源的发现、未找到、没有模型、不支持或错误状态。检查供应商名称、地址、协议、提示和模型；可搜索、逐项勾选或全选匹配模型。每组先显示 100 项，点击显示更多可以展开，全选覆盖所有匹配项。当前仅 CodexPlusPlus 和 Qoder 能对已识别且明确为空的模型列表报告“没有模型”；未知结构仍显示不支持，候选未通过校验时会明确提示，部分通过时保留有效候选。
4. 按需编辑新供应商名称，并对没有 Key 的候选填写 API Key；每个选中的供应商都必须使用该来源提供的 Key 或由用户自行填写的 Key。需要补充连接信息的候选模型默认不选择；Trae 候选仅有模型列表，必须主动选择并填写自己的 Base URL、协议和 API Key。检查无误后点击导入，结果显示实际新增供应商、模型、更新上下文窗口和跳过数量；导入时不会验证 Key 是否能实际调用。
5. 在供应商设置检查模型能力、上下文和输出上限，并按自己的供应商协议测试连接。导入不会验证模型的计费、可用性、工具调用或视觉能力；不可靠的能力预填只是保守默认，按实际情况调整。Magpie 未提供工具能力时默认关闭工具调用，可在导入后依据真实模型能力手动开启。

扫描结果在主进程内存中最多保留约 10 分钟，过期后需重新扫描。重新扫描、成功导入、到期或退出应用清理主进程候选；关闭面板会清除界面输入和选择，但不会立即释放还未到期的主进程候选。预览显示凭据是否存在，不直接回显已识别的 API Key，并尽力清理已识别的敏感字段；非标准配置中的其他秘密不保证都能识别，分享预览或截图前仍需检查。

## 来源与限制

支持入口包括 Zcode、Trae、WorkBuddy、Codex、Claude Code、CommandCode、DeepSeek Harness、OpenCode、Qoder、CodexPlusPlus、CCSwitch 和 Magpie。只处理能够映射为显式 API 连接的受支持格式；第三方升级、非默认路径、不可读文件、加密存储或新的配置结构都可能导致未找到或暂不支持。手动选择文件也不意味着任何格式都能解析。不要用真实密钥制作问题复现文件或公开截图。

扫描有文件大小、候选数及模型数等上限：超限时可能拒绝该来源，或只显示受限范围内的候选；扫描成功不代表已经读取来源中的全部模型。如结果不完整，可缩小选择的来源范围，并核对来源配置和扫描状态。

常见默认位置如下，实际读取范围仍由该版本的解析器及上方选择决定：

| 来源 | 默认位置或来源 |
| --- | --- |
| Zcode | `%USERPROFILE%\.zcode\v2\provider_config.json`，缺失时尝试同目录 `config.json` |
| WorkBuddy | `%USERPROFILE%\.workbuddy\models.json` 或 `.workbuddy-ai\models.json`；支持 `WORKBUDDY_CONFIG_DIR` |
| Codex | `%USERPROFILE%\.codex\config.toml`；设置了 `CODEX_HOME` 时读取其 `config.toml` |
| Claude Code | `%USERPROFILE%\.claude\settings.json` 中可识别的显式 API 配置 |
| CommandCode | `%USERPROFILE%\.commandcode\providers.json` 中受支持的显式供应商与模型配置 |
| DeepSeek Harness | `%USERPROFILE%\.dsh\cordis.patch.yml` 与 `profiles\web\cordis.patch.yml`；支持 `DSH_HOME` 覆盖配置根 |
| OpenCode | `%USERPROFILE%\.config\opencode\opencode.json` / `opencode.jsonc`；支持 `XDG_CONFIG_HOME`、`OPENCODE_CONFIG_DIR` 和 `OPENCODE_CONFIG` |
| Qoder | `%USERPROFILE%\.qoder\settings.json` 或 `.qoder-cn\settings.json`；支持 `QODER_CONFIG_DIR`、`QODERCN_CONFIG_DIR` |
| CodexPlusPlus | `%USERPROFILE%\.codex-session-delete\settings.json`；支持 `CODEX_PLUS_STATE_DIR` |
| CCSwitch | `%USERPROFILE%\.cc-switch\cc-switch.db` 中可映射的受支持配置 |
| Trae | `%APPDATA%\Trae\User\globalStorage\state.vscdb`，也检查 `Trae CN`、`TRAE SOLO CN` 同名目录 |
| Magpie | `%USERPROFILE%\.mingshen-harness\magpie.json` 连接清单，或用户手动提供的本机回环网关 |

Trae 仅从本地 `state.vscdb` 读取指定模型列表缓存的白名单字段，不读取或解密账号登录态、订阅凭据或 Cookie，也不访问 Trae 云端。该缓存可能包含内置模型；列出的模型不能据此视为用户自定义、可调用或已授权。用户需自行选择并提供自己有权使用的供应商连接；缺失的上下文和输出上限使用 32768/4096 的保守默认值，须按实际模型核实。部分缓存不可读时保留其他有效候选并显示警告。

CodexPlusPlus 仅导入协议明确的 `pureApi` profile，直接使用其 `upstreamBaseUrl` 连接上游，不经过 CodexPlusPlus 的中转。Chat/Responses 上游为纯 HTTP(S) origin 且没有查询或片段时，按上游规则补齐 `/v1`；连接无法可靠映射但模型列表可识别时保留候选，并要求重新填写连接与 Key，不带入来源 Key。`modelRoutes` 或 `customHeaders` 非空或格式不正确、开启 `sub2apiEnabled` 或 `noAuth` 的 profile 会跳过；中转代理、路由及请求改写不会迁移，请核对上游兼容性。官方或 OAuth 身份、aggregate、受管理密钥和网关映射不等于能被 Mingshen 直接调用。CCSwitch 的多应用配置同样只导入可识别且可映射的 API 配置，实际结果以扫描预览为准。

CodexPlusPlus 的 Anthropic 上游可使用根地址、普通路径前缀、`/v1` 或完整 `/v1/messages`；导入后按该上游约定补齐 `/v1`。带 `#` 路由标记，或使用非 `/v1/messages` 的自定义完整 `/messages` 端点时，本版会跳过，避免改变实际请求目标。

WorkBuddy 原配置或 CCSwitch 中的 WorkBuddy 密钥可能加密；本版不会自动导入该来源的密钥，需要用户自行填写有权使用的 API Key。

CommandCode 仅提取 `providers.json` 中支持的显式模型；协议和地址明确时可保留连接，不读取 `auth.json` 或 `/connect` 凭据，不执行环境或命令引用，须自行填写 Key。自定义请求头或无法映射的请求参数不迁移，非标准 Anthropic 完整 `/messages` 端点也需要重新确认并填写连接，以免导入时改变请求目标；原接口不需要 Key 时，本应用仍会要求 Key 和鉴权头，须自行核实兼容性。

DeepSeek Harness 按文件分别读取根配置和 web profile 中支持的 `llm-pi-ai` / `llm-deepseek` 显式模型，不合并配置层或枚举运行时内置模型；也可手选其他 profile 文件。候选需要自行确认并填写协议、地址和 Key；第三方凭据、请求头及代码不迁移或执行。YAML 解析受大小、节点、深度、内存和时间限制，显式 tag、anchor 和 alias 不受支持。

OpenCode 仅提取选定配置文件中的 V1/V2 显式供应商模型，不合并其他配置层或内置目录；受支持 SDK、静态地址及字面 API Key 可映射，环境/文件引用、未知 SDK、自定义请求头或模型路由无法可靠映射时须补充连接。Qoder 仅尝试社区观察到的 `settings.json` 中 `providers` 自定义模型结构，识别明确的 `openai`、`anthropic` 和 `openai-responses` 模型列表；能可靠映射的完整端点和字面 Key 才可直接带入。缺少 `type`/`authType`、仅有 `/v1` 基地址或使用 Responses 的候选，需要重新填写地址、协议和 Key，且不会带入来源 Key。该结构并非官方跨版本兼容承诺；不读取 Qoder SQLite 或账户订阅。两者都不读取环境凭据的值，也不迁移订阅或登录状态。

Trae 和 CCSwitch 的数据库均以 SQLite immutable 只读模式直接读取，不复制数据库，也不创建或更新源数据库的旁路文件。为避免忽略未提交的变更，存在非空 WAL 或回滚 journal 时会拒绝读取；请关闭对应软件后重试。数据库在读取期间发生变化时也会拒绝本次读取。

### 安装 Magpie 连接插件

Magpie 模型来自本机网关或插件生成的连接信息；当前仅接受数字 IPv4 `127.*` 或 IPv6 `[::1]` 的 HTTP 本机回环 `/v1` 地址，不自动连接远程网关。插件目录随 Mingshen Harness 安装包附带，位置为 `<Mingshen Harness 安装目录>\resources\magpie-agent-mingshen-harness`；源码工作区位于 `integrations/magpie-agent-mingshen-harness/`。这是安装到 Magpie 的 Agent 插件，不是 Mingshen Harness 的本地插件。

1. 启动 Magpie，在其 Plugins 页面选择本地插件目录安装；也可在 PowerShell 中执行 `magpie plugin add "<插件目录绝对路径>"`，把尖括号和其中的文字替换成实际目录，包含空格的路径保留引号。
2. 在 Magpie 的 Agents 页面找到 **Mingshen Harness** 并打开连接，或通过 `magpie agents` 检查列表后执行 `magpie mingshen-harness provider magpie`。确保 Magpie 本机网关运行，且已配置可用的上游供应商和模型。
3. 连接启用后，Magpie 写入 `~/.mingshen-harness/magpie.json` 并可随配置变化更新。此文件可能含私密网关 Key，不应分享。返回 Mingshen Harness 扫描 Magpie，预览并选择需要的模型；清单没有模型时需先检查 Magpie 的模型配置。
4. 当前 **1.4.02 源码实验候选**将 Magpie 连接插件源码同步为 1.4.02，且已生成仅供本地试用的 1.4.02 独立 ZIP；可直接注册源码目录或从本地 ZIP 解压后注册试用。该 ZIP 尚未上传或发布。1.4.00 独立 ZIP 与安装器内副本属于历史本地制品，不覆盖或改标。更新时对插件目录重新执行 `magpie plugin add` 即可，不必先删除。Magpie 修改全局或 Mingshen Harness Agent 的窗口并更新连接清单后，完全退出含托盘的 Harness 并重启，应用自动同步所有匹配的已有模型，无需重新勾选导入，也不固定为200K。按网关、协议、鉴权和活动 Key 匹配，供应商改名不影响启动同步；保留 ID、会话和其他能力，最大输出仅在超过新窗口时下调。未知上下文的 32768 默认值不会覆盖现有窗口。若清单未更新，可执行 `magpie mingshen-harness provider magpie` 刷新；仍保留手动重导入口，新增模型需主动选择导入。
5. 在 Magpie 关闭连接，或执行 `magpie mingshen-harness default` 恢复该连接前的配置。断开不会删除 Harness 已导入的模型；此功能不进行后台实时同步，也不改变已发出的请求。

**旧安装版兼容：** 启动同步与手动重导修复最早随 Mingshen Harness **1.3.81** 提供。仅更新插件不能改变更旧客户端的行为，请同时更新主程序；旧版可先在模型设置手动填写当前需要的窗口，不要删除历史或供应商。启动同步只读取默认插件清单，不访问网关或调用模型，不是后台轮询；清单缺失、断开、损坏、凭据不匹配或策略拒绝时保留原值，异常写入日志。自定义离线清单仍需手动导入。详细命令见[插件说明](../integrations/magpie-agent-mingshen-harness/README.md#更新与上下文窗口)。

连接清单中的 `context` 是 Magpie 计算的 Agent 有效窗口，包括统一上限及更具体的单模型覆盖；统一 200K 不会扩大原本 128K 的模型。手动网关也识别 `/models` 的 `context_window`；同地址且同 Key 的连接清单存在时，优先其 Agent 专属窗口，不能拿另一个 Key 的清单覆盖本次网关模型。

**历史验证：** 1.3.8_2 命令行重复安装、列出 Agent、连接启停及统一 200K 已在隔离用户目录中的 Magpie 0.1.5255 与合成模型验证；Magpie 页面操作和使用真实账号调用模型仍需按现场环境核对。导入列表不保证网关或上游模型能够实际请求。

## 导入规则与安全

- 标记为需要补充连接的候选须由用户填写并确认连接，例如 Trae、DeepSeek Harness 和部分 CommandCode、OpenCode、Qoder 候选；其他候选的预览端点不会在导入时任意替换，确认前仍需核对地址。单次选择的所有导入在本地事务中完成，失败时回滚。
- 同名且规范化地址、协议和鉴权方式一致、活动 Key 与导入使用的 Key 也相同时，才复用已有供应商。Key 不同会新建独立供应商；已有活动 Key 无法读取或策略拒绝时整批回滚。同一供应商已有的模型 ID 默认跳过，Magpie 对用户本次勾选的已有模型同步明确声明的上下文窗口，并仅在需要时下调超出窗口的输出上限；不覆盖名称和其他能力。现有供应商连接设置不变，来源不同不代表可以把不同协议强行合并。
- 不迁移账号登录态、订阅 Token 或 Cookie；需要 API Key 的服务应提供用户自己有权使用的 Key。导入的 Key 按现有 Electron `safeStorage` 机制保护并保存在本地，不能防御同一 Windows 账户下的恶意程序、恶意扩展或系统失陷。网关可能将后续提示与工具上下文转发到它配置的上游供应商。
- 扫描配置文件前拒绝显式 UNC 网络共享及 Windows 设备路径等不受支持的路径形式。但仅凭路径字符串无法判断盘符是否映射到网络共享；若使用映射网络盘，文件仍可能经网络访问，应自行确认来源及访问权限。
- 扫描和导入遵循应用及机器管理策略中的 `file.read` 限制。Magpie 网关请求另受网络策略约束。策略拒绝或无效时不会通过导入绕过限制；检查设置或联系管理员。
- 故障日志尽力脱敏，但路径、第三方错误和其他敏感信息仍可能出现；分享前检查日志、配置和截图。安装或更新第三方软件及插件均应核验来源与许可，不要为让导入成功而放宽安全策略。

## 公开资料

- [CodexPlusPlus relay 配置源码](https://github.com/BigPizzaV3/CodexPlusPlus/blob/46bb2af13b4e47c9b7cebff28fdbc25dcef4b822/crates/codex-plus-core/src/settings.rs)
- [CodexPlusPlus Anthropic 上游路由规则](https://github.com/BigPizzaV3/CodexPlusPlus/blob/46bb2af13b4e47c9b7cebff28fdbc25dcef4b822/crates/codex-plus-core/src/anthropic_bridge.rs)
- [CC Switch 配置文件说明](https://github.com/farion1231/cc-switch/blob/main/docs/user-manual/en/5-faq/5.1-config-files.md)及[数据库 schema](https://github.com/farion1231/cc-switch/blob/main/src-tauri/src/database/schema.rs)
- [CommandCode 自定义供应商](https://commandcode.ai/docs/byok)
- DeepSeek Harness 固定源码的[模型配置](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/llm/llm-pi-ai/README.md)与[配置根目录](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/util/home-paths/src/index.ts)
- [OpenCode 配置](https://opencode.ai/docs/config/)及[V1 迁移说明](https://opencode.ai/docs/migrate-v1/)
- [Qoder 自定义模型](https://docs.qoder.com/cli/custom-models)，本地结构另参考[社区记录](https://www.cnblogs.com/foxcharon/p/23242160)与[官方论坛讨论](https://forum.qoder.com/t/ide-base-url-model-id/13203)
- [Magpie Agent 插件说明](https://usemagpie.ai/docs/plugins#agents)及[接口参考](https://github.com/yetone/magpie/blob/main/docs/reference.md)
- Magpie 固定提交 `1b4c40009ef9dc094ea96b28a7c75f56e8cf1d67` 的[专属窗口优先级](https://github.com/yetone/magpie/blob/1b4c40009ef9dc094ea96b28a7c75f56e8cf1d67/internal/provider/agentwindow.go)、[有效模型列表](https://github.com/yetone/magpie/blob/1b4c40009ef9dc094ea96b28a7c75f56e8cf1d67/internal/agent/route.go)及[插件 connect 输入](https://github.com/yetone/magpie/blob/1b4c40009ef9dc094ea96b28a7c75f56e8cf1d67/internal/agent/plugged.go)

1.4.00 检查清单中的 Magpie 元数据、导出身份及窗口处理 4/4 是历史证据；当前 1.4.02 已随版本同步更新身份断言，最终检查见 [1.4.02 验证记录](VALIDATION_1.4.02.md)。1.3.91 的 11 条真实 Magpie CLI 命令，以及 [1.3.81 验证记录](VALIDATION_1.3.81.md)和 [1.3.8 验证记录](VALIDATION_1.3.8.md)中的历史测试只作基线，不能替代当前 CLI、GUI 或真实供应商验收。
