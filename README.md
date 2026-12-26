<p align="center"><img src="apps/desktop/build/icon.png" width="88" height="88" alt="Mingshen Harness" /></p>

# Mingshen Harness

**1.4.02 源码实验候选 / Source experimental candidate · Windows 10/11 x64 · 简体中文 / English**

**[历史稳定版下载 / Stable release downloads](https://github.com/SkyH1aa/MingshenHarness/releases)** · [从源码启动 / Run from source](run-experimental.cmd)

1.4.02 是公司内测候选版。CodeAgent 和 WorkAgent 共用移植自 DeepSeek Harness 的执行循环。首次受管写入默认只备份目标文件，执行可能修改其他文件的命令或插件时再尝试完整快照。ChatAgent 保留独立聊天执行路径。详见[版本说明](docs/RELEASE_1.4.02.md)和[验证记录](docs/VALIDATION_1.4.02.md)。

Version 1.4.02 is an internal test candidate. CodeAgent and WorkAgent use a shared execution loop adapted from DeepSeek Harness. Managed writes checkpoint their targets by default. Commands and plugins that can affect other files trigger a full snapshot attempt. ChatAgent retains its own chat loop. See the [release notes](docs/RELEASE_1.4.02.md) and [validation record](docs/VALIDATION_1.4.02.md).

在 Code 或 Work 主会话中打开「团队 Bot」，可以设置身份、分配任务、组织话题群聊及检查自动化。导入规则默认停用。详见[团队 Bot 维护说明](docs/TEAM_BOTS_1.4.02.md)。

Open **Bots** in a root Code or Work conversation to configure identities, assign tasks, start group topics and review automations. Imported rules start disabled. See the [user guide](docs/USER_GUIDE.en.md#agent-teams-and-scheduler).

**1.4.02 已生成本地试用安装器、更新 ZIP 和独立 Magpie 连接插件 ZIP，供实验验收；尚未上传、发布或执行 SQL。**

**1.4.02 has local trial installer, update ZIP and standalone Magpie connector ZIP artifacts for evaluation; nothing is uploaded or published and no release SQL is generated or executed.**

Mingshen Harness 是本地优先的 AI 编程、办公和对话工作台。连接自己的模型供应商，就能在一个工作区中修改代码、审阅变更、制作 Office 文档，或与模型单独对话。由新哲文院算法社维护，发布者为 Ming。

Mingshen Harness is a local-first desktop workspace for coding, office work and chat. Connect your own model provider to edit code, review changes, create Office documents or start a separate conversation. The project is maintained by 新哲文院算法社 and published by Ming.

[下载安装 / Downloads](https://github.com/SkyH1aa/MingshenHarness/releases) · [快速开始 / Quick start](#quick-start) · [QunaAPI](#qunaapi) · [Magpie](#使用-magpie-模型) · [开发与构建 / Development](#development) · [文档 / Docs](#docs)

<!-- stable-screenshots:start -->
<a href="docs/images/product-1.3.91/simple-conversation.webp"><img src="docs/images/product-1.3.91/simple-conversation.webp" width="100%" alt="简约主题的对话阅读界面 / Conversation reading in the Simple theme" /></a>

<a href="docs/images/product-1.3.91/orbit-workspace.webp"><img src="docs/images/product-1.3.91/orbit-workspace.webp" width="49%" alt="光轨夜间对话首页 / Orbit conversation home at night" /></a>
<a href="docs/images/product-1.3.91/usage-dashboard.webp"><img src="docs/images/product-1.3.91/usage-dashboard.webp" width="49%" alt="Harness Token 用量首页 / Harness token usage dashboard" /></a>

以上为 1.3.91 实拍：简约对话的纯色阅读面与两侧小方块、光轨夜间对话首页，以及日间 Token 用量首页，不是 1.4.00 新功能的验收截图。对话、项目与用量均为隔离配置中的演示数据。点击图片查看原图。

These are actual 1.3.91 screenshots, not acceptance screenshots of the new 1.4.00 features: Simple's reading surface, Orbit's night conversation home and the day usage dashboard. All conversations, projects and usage are demonstration data from an isolated profile. Click an image for full size.
<!-- stable-screenshots:end -->

<a id="quick-start"></a>

## 快速开始 / Quick start

### 安装与更新 / Install and update

当前 1.4.02 可通过根目录 `run-experimental.cmd` 从源码构建和启动，也已生成本地试用安装器、更新 ZIP 与独立 Magpie 连接插件 ZIP。它们仅供本机实验验收，尚未上传或发布；本版不生成、不执行发布 SQL。此前已存在的历史制品保持原字节和原版本身份，不会因为当前源码候选改标。

Version 1.4.02 is built and launched from source with the root `run-experimental.cmd`, and local trial installer, update ZIP and standalone Magpie connector ZIP artifacts are available. Nothing has been uploaded or published and no release SQL is generated or executed. Existing historical artifacts keep their original bytes and version identities and are never relabeled for this source candidate.

<!-- stable-downloads:start -->
以下是保留的历史资产，不是 1.4.02 源码候选的制品。1.4.00 的本地安装器、更新 ZIP、Magpie ZIP 与 SQL 保持原有字节数、哈希、URL 和版本身份；1.4.00 版 SQL 未执行。客户端 1.4.00 及更高版本从 GitHub Releases 检查永久更新路径，1.3.92 及更早版本仍依赖旧 SQL 桥。1.4.02 没有新 SQL。在 [Releases](https://github.com/SkyH1aa/MingshenHarness/releases) 核对实际已上传附件；安装版已包含桌面运行时，日常使用不需要安装 Node.js 或 pnpm。

The historical assets below are not outputs of the 1.4.02 source candidate. The local 1.4.00 installer, update ZIP, Magpie ZIP, hashes and SQL retain their original bytes, URLs and version identities; the 1.4.00 SQL remains unexecuted. Clients on 1.4.00 and later use GitHub Releases for the permanent update path, while 1.3.92 and earlier still depend on the legacy SQL bridge. There is no 1.4.02 SQL. Check actual uploaded assets on [Releases](https://github.com/SkyH1aa/MingshenHarness/releases). The installer includes the desktop runtime; normal use needs neither Node.js nor pnpm.

| 附件 / Asset | 用途 / Purpose |
| --- | --- |
| `MingshenHarness-1.4.00-x64.exe` | 1.4.00 历史本地安装器，保持原字节 / Historical local 1.4.00 installer, unchanged |
| `MingshenHarness-1.4.00-x64.zip` | 1.4.00 历史更新 ZIP 与 SQL 桥记录，保持原字节 / Historical 1.4.00 update ZIP and SQL bridge record, unchanged |
| `MingshenHarness-Magpie-Agent-1.4.00.zip` | 1.4.00 历史 Magpie 连接插件，保持原字节 / Historical 1.4.00 Magpie connector, unchanged |
| `MingshenHarness-1.3.92-x64.exe` | Windows 当前用户安装器，首次安装或手动升级时运行。 / Per-user Windows installer for first installation or manual upgrades. |
| `MingshenHarness-1.3.92-x64.zip` | 更新服务使用的安装器 ZIP，不是便携版；校验值与字节数见配套 `.zip.sha256` 和 `.zip.json`。 / Installer ZIP for the update service, not a portable app; matching `.zip.sha256` and `.zip.json` record its hash and byte size. |
| `MingshenHarness-Magpie-Agent-1.3.92.zip` | 可独立安装到 Magpie 的配套连接插件；不使用 Magpie 时无需下载。 / Matching connector for Magpie; unnecessary when using other providers. |
<!-- stable-downloads:end -->

升级前先保存工作并完全退出旧程序，包括 Windows 托盘中的实例。建议先备份本地数据，不要通过删除配置或历史目录来升级。

Save your work and fully exit the old app, including its Windows tray instance, before upgrading. Back up local data first; do not delete settings or history directories as an upgrade step.

### 首次使用 / First start

首次启动时，阅读并确认协议和使用手册。尚未配置模型时，可在连接页选择“先看工作台”，不填写密钥也能查看首页、主题和本地页面；此时新建 Code／Work／Chat 会话会打开供应商设置。

On first start, review the agreements and user guide. Without a configured model, select **Explore workspace** on the connection screen to view the home, themes and local pages without a key. Creating a Code/Work/Chat session then opens provider settings.

打开 **设置 → 外观与语言 → 界面风格** 选择简约、光轨、两仪或魅紫，再点“重载并应用”；日间／夜间可直接切换。两仪日白夜黑，魅紫日粉夜紫，二者无动态背景。简约与光轨的背景、局部动效、透明度和 3D 各自遵循显示及电源偏好；关闭动效或选择静态背景会保留静止画面。完整行为见下方工作台说明。

Open **Settings → Appearance & language → Interface style**, choose Simple, Orbit, Liangyi or Meizi, then use **Reload & apply**. Day/night switches immediately. Liangyi uses white/black and Meizi pink/dark violet, both without animated backgrounds. Simple and Orbit backgrounds, local effects, transparency and 3D retain their display and power preferences; motion-off or static-background retains a still image. The workspace section below describes the behavior in detail.

在 **设置 → 供应商与模型** 中填写供应商的 Base URL、API Key 和协议，拉取模型列表并添加所需模型。已有本地配置可以使用“导入本地模型”，预览后按需勾选。模型服务和费用由所选供应商提供。

Under **Settings → Providers & models**, enter the service’s base URL and API key, choose its protocol, fetch the model list and add the models you need. Use **Import local models** to preview an existing configuration. Model availability and billing depend on the provider you select.

| 模式 / Mode | 使用场景 | Use it for |
| --- | --- | --- |
| **CodeAgent** | 选择工作文件夹，查阅代码、编辑文件、运行测试和审阅 diff。 | Choose a project folder to inspect code, edit files, run tests and review diffs. |
| **WorkAgent** | 在工作文件夹中分析资料、制作 Word、Excel、PowerPoint 或 PDF，并查看交付检查结果。 | Analyze source materials, prepare Office documents or PDFs and inspect delivery checks in a project folder. |
| **ChatAgent** | 独立分组对话，可上传文档和图片，并按会话决定是否联网。 | Chat in independent groups, attach documents or images and choose web access for each conversation. |

顶部三种模式分别导航到各自最近访问的独立会话，其他对话运行时仍可切换和发送，不改变原会话模式、草稿或停止目标。Code／Work 默认按写入范围创建检查点，可在「设置 → 运行轨迹」选择首次修改即备份整个工作区或关闭自动完整快照；空闲时也可用 `/snapshot` 手动创建，现有工作区保护仍生效。

Top-level modes navigate to separate last-visited conversations while other work continues, preserving each conversation's mode, draft and stop target. Code/Work checkpoints managed targets by default. Choose full backup on the first write or disable automatic full snapshots in **Settings → Run traces**. Idle conversations can also run `/snapshot` manually without bypassing workspace protection.

<a id="qunaapi"></a>

## 使用 QunaAPI / Connect QunaAPI

**1. 注册并充值。** 登录 [QunaAPI](https://qunaapi.com/sign-up?aff=iwxD) 后在控制台钱包中充值。可先用 10 元体验，再根据模型、分组和实际用量决定是否追加。

**1. Fund your account.** Sign in to QunaAPI and top up the wallet in its console. An initial ¥10 gives you a small trial budget. Check the rates for your chosen model and routing group before adding more.

**2. 创建密钥。** 在 **API 密钥 → 创建 API 密钥** 中输入名称，例如 `Mingshen Harness`，选定分组或智能路由后创建。复制完整的 API Key 并妥善保存。下图使用已遮挡敏感信息的实际操作截图。

**2. Create a key.** Under **API keys → Create API key**, enter a name such as `Mingshen Harness`, choose a group or smart route, and create the key. Copy the full key and store it privately. These screenshots show the actual setup with sensitive information removed.

![QunaAPI 密钥列表 / QunaAPI key list](docs/images/qunaapi/api-keys.png)
![创建密钥与选择路由 / Create a key and choose a route](docs/images/qunaapi/create-api-key.png)

**3. 保存连接。** 在 Mingshen Harness 中打开 **设置 → 供应商与模型 → 添加供应商**。以下配置对应截图中支持 Responses 的路由。使用其他分组时按该分组支持的协议配置。

**3. Save the connection.** In Mingshen Harness, open **Settings → Providers & models → Add provider**. The example uses a route that supports Responses. For another group, select a protocol supported by that route.

| 字段 / Field | 示例 / Example |
| --- | --- |
| 名称 / Name | `Quna API` |
| Base URL | `https://qunaapi.com/v1` |
| 协议 / Protocol | `OpenAI /v1/responses` |
| 鉴权 / Authentication | `Authorization: Bearer` |
| API Key | 粘贴完整密钥本身 / Paste the full key itself |

应用会在 Base URL 后追加请求路径，并为密钥添加认证前缀。点击 **保存连接** 后，在供应商页面管理密钥和模型。

The app appends the endpoint to the base URL and supplies the authentication prefix. Click **Save connection** to manage keys and models on the provider page.

![供应商连接、密钥和模型页签 / Provider connection, keys and models](docs/images/qunaapi/provider-settings.png)

**4. 拉取并导入模型。** 在 **模型 → 拉取模型列表** 中点击所需模型旁的 **+**，核对配置后点击 **添加模型**。没有模型列表的网关可以手动填写精确的模型 ID。以 `deepseek-` 或 `gpt-6` 开头的 ID 在首次添加时会预填可编辑的参数，请按分组核对上下文、工具和视觉能力。

**4. Fetch and import models.** Open **Models → Fetch model list**, choose **+** next to a model, check its settings and click **Add model**. You can also enter the exact model ID manually. New IDs starting with `deepseek-` or `gpt-6` receive editable presets. Check context, tools and image input against the route’s documented capabilities.

![拉取并导入模型 / Fetch and import models](docs/images/qunaapi/fetch-models.png)

**5. 发出第一条消息。** 新建 ChatAgent 对话，选中 **Quna API** 和刚添加的模型，发送一句 `hi` 确认连接。编程或办公时切换到 CodeAgent 或 WorkAgent 并选择目录。

**5. Send a message.** Start a ChatAgent conversation, choose **Quna API** and the model you added, and send `hi` to check the connection. For coding or office work, switch to CodeAgent or WorkAgent and choose a folder.

![选择模型开始对话 / Start a conversation with the selected model](docs/images/qunaapi/start-chat.png)

<a id="使用-magpie-模型"></a>

## 使用 Magpie 模型 / Use Magpie models

当前 1.4.02 已生成独立 Magpie ZIP 与安装器内副本，均为本地试用制品，尚未上传或发布。验收时也可直接选择 [插件源码目录](integrations/magpie-agent-mingshen-harness/)；其当前源码身份为 1.4.02。以下标记块只记录历史正式版 ZIP，不会把历史文件改标到当前版本。

The 1.4.02 source candidate also has a standalone Magpie ZIP and bundled installer copy for local evaluation only; neither has been uploaded or published. Point Magpie at the [connector source directory](integrations/magpie-agent-mingshen-harness/), whose current source identity is 1.4.02. The marked block below records historical release ZIPs only and never relabels them for the current candidate.

<!-- stable-magpie:start -->
1.4.00 历史连接插件为 `MingshenHarness-Magpie-Agent-1.4.00.zip`，保持原有制品身份；它不是 1.4.02 输出。

The historical 1.4.00 connector is `MingshenHarness-Magpie-Agent-1.4.00.zip` and retains its original artifact identity; it is not a 1.4.02 output.

配套连接插件为 `1.3.92`，独立文件名为 `MingshenHarness-Magpie-Agent-1.3.92.zip`；安装器也附带同版副本。在 [Releases](https://github.com/SkyH1aa/MingshenHarness/releases) 核对实际附件版本。

The matching connector is `1.3.92`, distributed as `MingshenHarness-Magpie-Agent-1.3.92.zip` and bundled with the installer. Check actual asset versions on [Releases](https://github.com/SkyH1aa/MingshenHarness/releases).
<!-- stable-magpie:end -->

**1. 准备连接。** 在 Magpie 配置上游模型，启动本机网关并保持运行。当前版本请选择包含 `package.json` 和 `agent.js` 的 [插件源码目录](integrations/magpie-agent-mingshen-harness/)；使用历史正式版 ZIP 时，按对应版本文档解压后选择目录。

**1. Prepare the connection.** Configure upstream models in Magpie and start its local gateway. Keep the gateway running while using its models. For the current version, select the [connector source directory](integrations/magpie-agent-mingshen-harness/) containing `package.json` and `agent.js`.

**2. 在 Magpie 中安装。** 打开 **Plugins** 安装该本地目录，然后在 **Agents → Mingshen Harness** 启用连接。也可以使用以下 PowerShell 命令，将引号内的路径替换为实际解压目录。升级插件可使用同一组命令。

**2. Install in Magpie.** Add that local directory under **Plugins** and enable the connection under **Agents → Mingshen Harness**. Alternatively, run the following commands with the absolute path to the extracted folder. The same commands update an existing installation.

```powershell
magpie plugin add "C:\path\to\magpie-agent-mingshen-harness"
magpie agents
magpie mingshen-harness provider magpie
```

**3. 导入并使用。** 在 Mingshen Harness 打开 **设置 → 供应商与模型 → 导入本地模型**，选择 **Magpie → 扫描**，核对协议、网关和模型后点击 **导入所选模型**。回到会话选择导入的模型。用于编程时，请按实际能力检查工具调用设置。

**3. Import and use your models.** In Mingshen Harness, go to **Settings → Providers & models → Import local models**, select **Magpie → Scan**, review the protocol, gateway and models, then import your selection. Choose the imported model in a conversation. Check tool-call support before using it for coding.

**同步上下文窗口。** 在 Magpie 更改窗口后，等连接清单 `%USERPROFILE%\.mingshen-harness\magpie.json` 更新，再完全退出 Mingshen Harness（含托盘）并重启。已导入的匹配模型会采用清单里的有效窗口，同一模型可随时更改该数值。扫描不到时，可在导入页填写 Magpie 的本机回环网关和 Key。更多命令见[插件说明](integrations/magpie-agent-mingshen-harness/README.md)。

**Sync the context window.** Change the window in Magpie and wait for its connection manifest at `%USERPROFILE%\.mingshen-harness\magpie.json` to update. Fully exit Mingshen Harness, including the tray, and restart it. Matching imported models pick up the effective value from the manifest. If discovery fails, enter the loopback gateway address and key in the import panel. See the [connector guide](integrations/magpie-agent-mingshen-harness/README.md) for additional commands.

## 工作台 / Inside the workspace

**工作台首页。** 未选中会话时，可以从首页新建会话或打开供应商与模型设置；CodeAgent / WorkAgent 进入工作目录流程，ChatAgent 直接创建独立对话。空会话显示当前模型，Code / Work 同时显示工作目录。三个模式各有起始任务：代码分析与修复、Word / Excel / PPT、问题梳理与研究。选择起始任务只把建议文字追加到当前草稿并聚焦输入区，检查和修改后由你发送；已有草稿和附件继续保留。“联网研究”等起始项不会自动开启联网或改变会话权限，实际运行仍沿用当前配置。

**Workspace home.** With no conversation selected, create a session or open provider and model settings from the home screen. CodeAgent and WorkAgent use the workspace-folder flow; ChatAgent creates a separate conversation directly. Empty sessions show the selected model, plus the folder for Code and Work. Each mode offers relevant starters for code analysis and fixes, Word / Excel / PowerPoint, or questions and research. Choosing a starter appends editable text to the current draft and focuses the composer. It preserves existing text and attachments and waits for you to send. Starters such as online research do not enable network access or change session permissions; execution retains the current configuration.

**智能体团队与调度。** Code／Work 主会话的模型行下方提供「智能体团队」。打开配置，新建团队并从已有 Agent／SubAgent 中添加 1–8 名成员，设置全队规则、个人职责和规则；「保存并启用」应用到当前对话，普通 SubAgent 入口继续保留。运行使用发送时的团队快照，编辑规则影响后续发送；配置或选择改变后，旧队列项会被阻断，需删除该项并按新配置重新加入队列，不静默套用新规则。首页可打开「调度面板」，以收件箱、舰队、流程图、分支、成员、耗时、工具网络、交接、泳道、事件线路和工作负载查看真实任务。列表先读摘要，选择后才读取有界详情；返回对话继续使用原有审批和停止入口。[使用手册](docs/USER_GUIDE.md#智能体团队与调度)

**Agent Teams and scheduling.** Below the model row in a root Code/Work conversation, open **Agent teams**, create a team and choose 1–8 existing Agent/SubAgent profiles. Set team rules and each member's role and rules, then **Save and enable** for this conversation. Ordinary SubAgent delegation remains available. A run uses the captured team revision; edits affect later sends. A configuration or selection change blocks an older queued item: remove it and enqueue it again under the new configuration; its rules are never silently replaced. Open **Task scheduler** from Home for the inbox, fleet, flowchart, branches, crew, timing, tool network, handoffs, lanes, event routes and workload views. Lists load summaries first and bounded detail on selection; return to the conversation for its existing approval and stop controls. [User guide](docs/USER_GUIDE.en.md#agent-teams-and-scheduler)

**查看 Token 用量。** 四种主题都可以从顶部的「首页」选择最近七天、三十天或自定日期，查看每日用量、峰值日、最近一次请求和全部历史累计。每日统计使用有时间戳的本地模型请求。早期记录只有累计值时，首页会单列无日期请求，并将已知值计入历史总计。首页和「设置 → 关于」都可打开可检索的双语更新日志。

**View token usage.** Open **Dashboard** in any style and choose seven days, thirty days or a custom range. Inspect daily totals, the peak day, the most recent request and lifetime usage. Daily figures use timestamped local requests. Earlier undated requests appear separately and their known usage contributes to the lifetime total. Open the searchable bilingual changelog from Dashboard or **Settings → About**.

**工作台外观。** 光轨日间使用朱红与橙色，夜间使用深石墨底色和青紫强调色。反光卡片与金属按钮响应指针和键盘。空对话从标题和模型信息进入输入区，下方是起始任务。简约使用纸墨层次、细分隔线和纸面卡片。两仪日白夜黑，魅紫日粉夜紫，使用纯色表面与局部交互反馈。四种主题都为正文、Diff 与审批保留稳定的阅读面。[界面设计](DESIGN.md)

**Workbench appearance.** Orbit combines vermilion and amber by day and charcoal, cyan and violet by night. Reflective cards and metal buttons provide pointer and keyboard feedback. An empty conversation places its title and model above the composer, followed by starter actions. Simple uses paper surfaces and fine rules. Liangyi uses white/black and Meizi pink/dark violet with solid surfaces and local interaction feedback. Conversation text, diffs and approvals retain dedicated reading surfaces in all four styles. [Design guide](DESIGN.md)

**键盘与显示偏好。** 顶部 Dock 支持 Tab、左右方向键、Home 和 End。起始任务、文件预览与输入控件支持键盘操作。局部反馈、标题与独立 3D 仍遵守各自的关闭动效、系统偏好和可见性门。光轨常驻 2D 层在系统减少动效、减少透明度、高对比、强制颜色或隐藏窗口时降为精简预算，显式关闭动效或选择静态背景才停止循环。简约 Cubes 在减少动效或隐藏时降档，在减少透明度、高对比或强制颜色时静止；关闭动效同样停止。Chromium 仍可能进一步节流或暂停隐藏窗口的显示帧回调。阅读面和控件保留实色、系统色与焦点环。

**Keyboard and display preferences.** Use Tab, the arrow keys, Home and End to move through the dock. Starter tasks, file previews and input controls support keyboard operation. Local feedback, titles and separate 3D scenes retain their own motion, preference and visibility gates. Orbit's persistent 2D layer uses an economy budget for reduced motion/transparency, contrast, forced colors or a hidden window; explicit motion-off or static-background stops its loop. Simple Cubes reduces its budget for reduced motion or hidden state and stays static for reduced transparency, high contrast or forced colors; motion-off also stops it. Chromium may further throttle or suspend display-frame callbacks in hidden windows. Reading surfaces and controls retain solid/system colors and focus rings.

**背景。** 光轨在应用外壳独立挂载一次 Web Threads、Ghost Fibers 或 Aero Shards，叠加稀疏粒子；会话键稳定选择场景，工作区无会话时使用工作台键，快捷 Chat 选择光轨时也独立挂载一层。切换工作面、繁忙、长历史、输入、滚动或打开浮层不会暂停该层，也不随流式消息重挂。场景普通／精简预算分别以 60／30Hz 为目标，粒子分别以 30／24Hz 为目标，共用显示帧时钟。几何与色板缓存，运动按真实间隔推进；持续受压先减少线段或粒子，不追补迟到帧。简约使用同一时钟绘制响应鼠标的灰阶 Cubes，完整预算且确认接电时目标 60Hz，受限时目标 30Hz并减少活动格数；两档方块间距均固定为 62 个 CSS 像素，窗口缩放或预算切换不放大方块。空工作区和空对话首页显示全幅 Cubes；当前对话从第一条消息出现起，中间始终使用日间纯白或夜间纯黑阅读底色，两边保留小方块动效。两翼以静态渐隐衔接阅读面，仅边缘过渡，中央文字区域保持完全不透明，不增加新的动画循环。已有内容的对话在运行、等待确认、完成、中断和重新打开历史时均保留阅读面；切到空会话恢复无此遮罩的全幅，不取决于后台其他会话是否运行。Quick Chat 不变。目标调度不等于实际帧率或零掉帧保证；本版性能数据必须在最终冻结实验构建上重新取证，见[实验版检查清单](docs/RELEASE_CHECKLIST_1.4.02.md)。

**Backgrounds.** Orbit mounts one independent shell backdrop: Web Threads, Ghost Fibers or Aero Shards with sparse particles. Conversation keys select a stable scene; the no-session workspace uses a workbench key, and Quick Chat mounts its own single layer when Orbit is selected. Workspace switches, busy states, long history, typing, scrolling and overlays do not pause it, and token updates do not remount it. Normal/economy scenes target 60/30 Hz and particles target 30/24 Hz on one shared display-frame clock. Geometry and palettes are cached, motion uses real elapsed time, and sustained pressure reduces segments or particles before cadence without replaying late frames. Simple uses the same clock for pointer-responsive grayscale Cubes, targeting 60 Hz with a full budget and confirmed AC, or 30 Hz with fewer active cells when constrained. Both budgets retain 62 CSS pixel spacing, so window resizing and budget changes do not enlarge the cubes. The no-session workspace and empty-conversation home use the full field. From the first message onward, a conversation keeps a pure-white day or pure-black night reading center with animated small cubes on both sides. Static fades connect the side fields to the reading surface only at its edges; the central text area stays fully opaque, with no additional animation loop. Running, pending confirmation, completion, interruption and reopening history all retain that reading surface. Selecting an empty conversation restores the unmasked full field regardless of background activity in other sessions. Quick Chat is unchanged. Scheduling targets are not measured frame rates or a zero-drop guarantee. Version 1.4.02 performance measurements must be tied to the exact build in the [validation record](docs/VALIDATION_1.4.02.md).

**可读的标题动效。** 从首句起循环十一对短语，每次新效果开始推进一句，不等待整袋结束。H1保留当句全文且不使用`aria-live`播报，隐藏占位为全部句子预留尺寸；真实会话名不被替换。简约Video Text只播首句一次，之后从React Bits Tech／Blur随机袋轮换；光轨从Inspira打字机和React Bits Stroke／Particle随机袋轮换，每段完成后停留650ms，不连播同种。两仪／魅紫只有标题使用折叠、分片、模糊、打字、乱序和解密六种有界DOM／CSS效果，保留纯色无动态背景，不加载视频或粒子。局部字效不是完整上游演示；选区、IME、草稿、当前会话运行、隐藏及适用显示门暂停不推进，纯色标题不因其他会话运行而暂停。

**Readable title motion.** Eleven paired phrases advance whenever a new effect starts, not only after a complete bag. H1 retains the complete current phrase with `aria-live` off; hidden sizing copies reserve all phrases, while the real session name remains separate. Simple plays Video Text once on the first phrase, then shuffles React Bits Tech/Blur. Orbit shuffles Inspira typewriter and React Bits Stroke/Particle, holding 650ms after completion without adjacent repeats. Liangyi and Meizi animate only the title through six bounded DOM/CSS effects: fold, split, blur, typing, shuffle and decryption. Their backgrounds stay solid, with no video or particles. Local effects are not complete upstream demos. Selection, IME, drafts, the current run, hidden state and applicable display gates pause without advancing; other conversations' runs do not pause a solid-style title.

**原子标记与签名。** 空会话首次显示有15%机会出现Haiming笔迹，选择回执按会话写入当前窗口sessionStorage，重载不重新抽取；没有会话的首页不自动显示。所有主题都可点击空首页原子Logo的菜单查看、重播或隐藏，不靠概率寻找入口。显示或重播时以原创七段SVG路径完成一次约1.9秒书写，随后静止；不因其他会话繁忙、关闭3D或电源未知而跳过书写，关闭／减少动效、隐藏窗口及显示保护仍有效。不携带上游Lastoria字体或远程字库；系统限制存储时仅保留最近256个内存回执。

**Atom mark and signature.** First display of an empty conversation has a 15% Haiming-signature chance. Per-conversation receipts in the window's sessionStorage survive reload without rerolling; the no-session home does not show it automatically. Every style offers show, replay and hide through the empty home's keyboard-accessible atom-logo menu. Showing or replaying draws seven original SVG pen paths once over about 1.9 seconds, then stays static. Background work, disabled 3D and unknown power do not by themselves skip the drawing; motion-off, reduced-motion, hidden-window and display protections still apply. No upstream Lastoria or remote font is used. Storage-restricted windows retain at most 256 fallback receipts in memory.

**视频文字、启动与CTX。** 简约首句Video Text仅在可见空闲的full或确认AC economy下播放一次本地原创2.5秒片段，3.4秒硬上限后释放；运行、历史、快捷Chat、电池／unknown不解码，播放中转为受限状态清源且不重播。启动Multi Step Loader跟随真实初始化，就绪即结束；原子Electric Logo用最多5秒的有界2D短弧，不等待它播完，首次协议五秒阅读不变。CTX双弧只显示已知实际占用，CountUp对真实百分比与token作360ms局部过渡，首值不从0伪造；运行、来源切换或减少动效立即显示真实值，未知为“—”。

**Video text, startup and CTX.** Simple's first phrase plays one original local 2.5-second video while visible/idle on full or confirmed-AC economy, releasing within 3.4 seconds. Running, history, Quick Chat, battery/unknown and fallbacks do not decode it; newly restricted playback clears without replay. Multi Step Loader follows real initialization and ends on readiness. The atom's bounded 2D Electric Logo lasts at most five seconds without delaying readiness; the agreement reading gate is unchanged. CTX's arcs show known actual usage. CountUp gives real percent/token values a local 360ms transition, never inventing a first zero; running, source changes or reduced motion show the real value immediately, and unknown stays “—”.

**电源预算。** 光轨常驻 2D 背景与独立 3D、文字及交互动效分开调度。宿主报告非完整预算或不允许高耗能场景、低性能设备、电池、低电量、系统减少动效或窗口隐藏时，常驻层使用场景 30Hz／粒子 24Hz 目标和较少几何；不会因忙碌、历史或节能自动冻结。显式“关闭动效／静态背景”仍可停止循环。简约 Cubes 在电池、电源未知、低性能、宿主受限、减少动效或隐藏时采用 30Hz 和较少活动格，保留 62 个 CSS 像素间距；输入、滚动、历史和审批不使它停机，减少透明度／高对比／强制颜色与关闭动效仍可使其静止。后台窗口的实际绘制可能被 Chromium 与操作系统进一步节流或暂停。标题和局部控件保留独立保护；独立原子 3D 仍只在允许的空闲预算运行。

**Power budget.** Orbit's persistent 2D backdrop is scheduled separately from 3D, text and interaction effects. A non-full/denied host scene budget, low-end device, battery or low battery, reduced motion or a hidden window selects 30 Hz scenes and 24 Hz particles with less geometry; busy, history and economy do not freeze it. Explicit motion-off/static-background still stops the loop. Simple Cubes targets 30 Hz with fewer active cells on battery, unknown power, low-end hardware, a constrained host, reduced motion or hidden state, while retaining 62 CSS pixel spacing. Typing, scrolling, history and approvals do not stop it, while reduced transparency/high contrast/forced colors and motion-off can make it static. Chromium and the operating system may further throttle or suspend actual background drawing. Titles and local controls retain separate guards, and the independent 3D atom still runs only within an eligible idle budget.

**输入控件。** 光轨通过 Option Wheel 选择思考强度，简约使用 Balance Slider：低档左端下沉、中档水平、高档右端下沉。倾斜只作用于可见杆身，鼠标按压与拖动区域始终水平，档位仍按模型的实际能力提供。快捷 Chat 保持既有控件。输入区可使用附件按钮或拖入文件。光轨的 Cursor Grid 跟随指针，Electric Border 描绘输入边缘。键盘焦点、中文输入法、草稿、发送和停止沿用现有输入区。

**Input controls.** Choose reasoning effort with Orbit's Option Wheel or Simple's Balance Slider. The beam lowers its left end at low effort, levels at the middle and lowers its right end at high effort. Only the visible beam tilts; the press and drag target stays horizontal, and the available levels come from the model's actual capabilities. Quick Chat retains its existing controls. Attach files through the picker or drag and drop. Orbit's Cursor Grid responds to pointer movement and Electric Border outlines the composer. The same input handles keyboard focus, IME composition, drafts, sending and stopping.

**3D 原子场景。** 光轨空首页可在空闲时短暂显示独立 3D 原子场景，结束后保留静态画面并释放 WebGL。有历史时复用低透明 3D 静帧，日夜合计最多两帧；缺帧时仅在空闲阶段生成，运行或流式输出期间不新建 WebGL，也不维持 3D 绘制循环。减少动效、隐藏、未知电源或电池供电时保守降级，宿主能报告时也响应降频和热状态，不宣称能直接识别所有 Windows 省电模式。简约主题和快捷窗口不加载光轨流线或原子场景。

**3D atom scene.** An empty Orbit home can briefly display an independently loaded 3D atom scene during idle time, then retain a still frame and release WebGL. History reuses a low-opacity 3D frame, with at most two cached frames across day and night. A missing frame is generated only while idle; running or streaming neither creates WebGL nor maintains a 3D draw loop. Reduced motion, hidden windows, unknown power state and battery power trigger conservative fallback, as do reported speed limits and thermal states. Not every Windows power-saving mode can be directly detected. Simple and Quick Chat load neither the Orbit waves nor the atom scene.

**代码与协作。** CodeAgent 和 WorkAgent 按工作文件夹组织会话。用 `Ctrl+Shift+P` 搜索项目文件、命令和历史对话。在受信任的项目中可以打开多标签 Shell，委派后台子任务，或向正在运行的任务发出引导。子任务活动可区分准备、等待模型、流式输出、重试、审批、用户提问、工作区写锁和工具执行；下一轮队列最多容纳 10 条消息。

**Code and collaboration.** CodeAgent and WorkAgent group conversations by working folder. Press `Ctrl+Shift+P` to search files, commands and conversations. In a trusted project you can open terminal tabs, delegate background tasks or steer a running turn. Child activity distinguishes preparation, model wait, streaming, retry, approvals, user questions, workspace locks and tool execution. The follow-up queue holds up to ten messages.

**等待、思考与代码。** 无正文等待和流式思考摘要使用ThoughtLine的局部光扫与字形脉冲，状态来自真实运行，不增加假步骤、进度或时钟；思考全文仍可原样展开，历史思考不重播，正文、工具、审批和终态会停止装饰。普通回复的围栏代码直接显示Cult UI风格语言栏、复制和可选行号，键盘可横向滚动；继续使用原Markdown净化与块缓存，不引入编辑器或整套UI库。

**Waiting, reasoning and code.** A local ThoughtLine sheen/glyph pulse marks real no-body waiting and streamed-reasoning summaries without fake steps, progress or clocks. Complete reasoning still expands normally, history never replays, and body text, tools, approvals or terminal states stop decoration. Ordinary fenced code uses a Cult UI-style language bar, copy action and optional line numbers, with keyboard horizontal scrolling. The existing sanitized Markdown/block cache remains, without an editor or entire UI library.

**审查修改。** 审查可以按 Git 工作区、分支、当前会话或上一轮查看，目录树汇总变更文件并按需加载差异。选中改动行可添加评论，再一次送入输入框。会话历史按需滚动加载，流式正文按会话合并更新。文件快照按工作目录管理，支持保留天数和手动恢复。

**Review changes.** Inspect the Git working tree, branch changes, current conversation or last turn. A directory tree summarizes changed files and loads diffs on demand. Select changed lines, write comments and add them to the composer together. Conversation history loads as you scroll and streamed text is batched per conversation. Workspace snapshots have configurable retention and can be restored manually.

**文件树与生图工作室。** 项目树按目录续页，长列表虚拟化并保留键盘焦点；审查仍沿用四种范围、Diff分页和逐行评论。Folder只适配翻盖／纸页装饰，真实按钮控制开合，不移植拖放预览或Zoom。空生图的五场景随机袋复用3份本地Met CC0资产：DriftWall最多75张装饰图；InfiniteSpiral／OrbitImages各15张图走合成层；Dither以160×96的有界2D场适配Bayer阈值与分级；Spiral3DSlider按门延迟加载15张曲面卡的Three场景，并保留静态DOM回退，不移植完整上游交互或着色器。创建画布即卸载，释放动画、观察器和已建GPU资源。有限图片拖尾与项目卡近边反馈仍为本地独立实现。这些生图局部装饰保留运行、输入、滚动、弹层、显示及电源门，不改变真实操作；它们的暂停不控制应用壳层常驻 2D 背景。

**File trees and Image Studio.** Project trees page by directory and virtualize long lists with retained focus; review keeps four scopes, Diff paging and line comments. Folder adapts cover/paper decoration only, with real expansion buttons and no upstream drag-preview or Zoom. The empty Studio's five-scene bag reuses three local Met CC0 assets: up to 75 DriftWall images; 15 compositor-driven images each for InfiniteSpiral/OrbitImages; a bounded 160×96 Canvas2D Bayer-threshold/quantization adaptation for Dither; and a gated, lazy Three scene with 15 curved Spiral3DSlider cards plus static DOM fallback. These are scoped adaptations, not the full upstream interactions or shader pipelines. Creating a canvas releases animations, observers and allocated GPU resources. Finite image trails and nearest-edge card feedback remain independent local implementations. These Studio-local decorations keep their run, input, scrolling, overlay, display and power gates without changing working controls; pausing them does not control the persistent shell 2D backdrop.

**长内容与恢复。** Markdown 使用有界内存缓存复用净化结果，稳定块不随尾部每个增量重新解析；真正跨块的 HTML、引用和块数学保守使用完整解析。项目搜索、运行快照和审查提供续页，预算提示不等于内容已全部检查。恢复归档会话须确认，只移回列表并保留消息、草稿和附件，不修改工作文件或继续任务，关联定时任务保持暂停。任务的“从恢复点继续”另行确认新的模型请求和按已有权限执行工具；它不自动恢复或回滚文件，文件检查点仍需单独恢复。旧版本没有记录的审批决定不会补造。具体操作见[使用手册](docs/USER_GUIDE.md)。

**Long content and recovery.** Markdown reuses sanitized output within a bounded memory cache, keeping stable blocks out of per-delta parsing. Actual cross-block HTML, references and display math conservatively use complete parsing. Project search, run snapshots and review support continuation; a budget notice does not mean all content was checked. Restoring an archived conversation requires confirmation and only returns it to the list, retaining messages, drafts and attachments. It changes no working files, resumes no task and keeps linked scheduled tasks paused. Continuing a task from its recovery point separately confirms new model requests and tool use under existing permissions. It does not automatically restore or roll back files; file checkpoints require their own restore action. Missing historical approval decisions are never fabricated. See the [user guide](docs/USER_GUIDE.en.md) for the controls and their behavior.

**办公与创作。** 工作站提供 780 个可搜索场景，包括演示、文档、表格、海报和教案。每个场景有简略与详细提示词及适用技能。WorkAgent 生成或修改 Office/PDF 文件后，交付回执显示实际执行的结构、公式或渲染检查。

**Office and creative work.** Search 780 scenarios for presentations, documents, spreadsheets, posters, lesson plans and more. Each has a short prompt, a detailed prompt and suggested skills. For Office or PDF deliverables, the receipt identifies which structure, formula and rendering checks actually ran.

**生图。** 工作台可分别配置语言和图片模型，润色提示词、上传或拖入素材、选择最多三张参考图。最多三个生成请求可在后台并行。结果可保存到素材库、批量导出或加入本地画布。供应商返回的图片链接可以预览，并由用户决定是否保存。

**Image studio.** Choose separate text and image models, refine prompts and drag in local assets. A request can use up to three reference images, and up to three requests can run in the background. Save results to the library, export a batch or add them to a local canvas. Preview provider-returned image links before deciding whether to save them.

**模型与历史迁移。** 供应商支持 Responses、Chat Completions、OpenAI Images、Anthropic Messages 和 Gemini 原生协议。模型发现与历史导入是两个入口。历史导入可预览受支持来源，单次逻辑读取上限为 10 GiB，同一工作目录中的会话会归到同一项目。导入分批写入，已完成会话在取消或恢复时保留。支持的格式和预算见[模型导入](docs/LOCAL_MODEL_IMPORT.md)和[会话导入](docs/LOCAL_HISTORY_IMPORT.md)。

**Model and history import.** Providers can use Responses, Chat Completions, OpenAI Images, Anthropic Messages or the native Gemini protocol. Model discovery and conversation import are separate actions. Preview supported history sources before importing. A scan can read up to 10 GiB of logical content, and conversations with a common working folder are grouped under the same project. Imports write in batches and retain completed conversations after cancellation or recovery. See the [model import guide](docs/LOCAL_MODEL_IMPORT.md) and [history import guide](docs/LOCAL_HISTORY_IMPORT.md) for format-specific limits.

**隐私与扩展。** 会话、草稿、项目记忆和素材默认保存在本机。调用模型时，所需上下文会发给你选择的供应商。API Key 使用系统凭据保护。Code/Work 支持 Skills、本地插件、MCP 和可选的本机开发者 API。为可信项目选择合适的审批和执行环境。访问边界见[安全说明](SECURITY.md)。

**Privacy and extensions.** Conversations, drafts, project memory and assets are stored locally by default. Model calls send the relevant context to your chosen provider. The app uses OS-backed protection for API keys. Code and Work support Skills, local plugins, MCP and an optional local developer API. Choose approval and execution settings appropriate to the project. See [Security](SECURITY.md).

<a id="development"></a>

## 开发与构建 / Development

从源码试用当前工作树，可先退出旧实验版的窗口和托盘，再双击根目录 [run-experimental.cmd](run-experimental.cmd)。脚本会核验运行时、补齐依赖并构建启动；需要下述 Node.js 和 pnpm 环境。实验配置默认保存在 `%LOCALAPPDATA%\MingshenHarnessExperimental`；设置 `MSH_USER_DATA_DIR` 时请使用独立实验目录，不要指向日常配置。

To try the current checkout, exit any old experimental window and tray instance, then double-click [run-experimental.cmd](run-experimental.cmd) at the repository root. It verifies the runtime, installs missing dependencies, builds and launches the source using the Node.js and pnpm environment below. The default profile is `%LOCALAPPDATA%\MingshenHarnessExperimental`. Keep an overridden `MSH_USER_DATA_DIR` separate from your everyday profile.

在 Windows 10/11 x64 上使用 Node.js 24+ 和 pnpm 11+。项目固定 `pnpm@11.25.0`。从仓库根目录安装依赖、准备 Electron 与原生沙箱，再启动开发版。

Use Node.js 24+ and pnpm 11+ on Windows 10/11 x64. The repository pins `pnpm@11.25.0`. From the repository root, install dependencies, provision Electron and the native sandbox, then start the app.

```powershell
pnpm install --frozen-lockfile
node scripts/provision-electron-runtime.cjs
node scripts/provision-native-runtime.mjs
pnpm dev
```

源码检查包括格式与静态检查、类型检查、单元测试和生产构建。运行合成夹具或 GUI 专项时，使用独立测试配置。原生 MXC 沙箱需要兼容版本的 Windows 11，其他受支持机器可配置 Docker。

Run the following checks and production build. Use a separate test profile for fixtures or GUI smoke tests. The native MXC sandbox requires a compatible Windows 11 host. Docker is an alternative on other supported systems.

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

`--check` 检查打包资源，`--dir` 生成解包程序，省略参数生成当前用户安装器和更新 ZIP。产物位于 `apps/desktop/release-artifacts/`，按当前版本命名为 `MingshenHarness-<version>-x64.exe` 和 `MingshenHarness-<version>-x64.zip`。更新服务必须使用同一次构建的 ZIP 大小及 SHA-256；打包不会自动上传附件或执行发布 SQL。

`--check` verifies resources, `--dir` builds an unpacked app, and no arguments produces the installer/update ZIP. Files under `apps/desktop/release-artifacts/` use `MingshenHarness-<version>-x64.exe` and `MingshenHarness-<version>-x64.zip`. Update metadata must use the exact build's ZIP size and SHA-256. Packaging neither uploads assets nor executes SQL.

```powershell
.\package-win.cmd --check
.\package-win.cmd --dir
.\package-win.cmd
```

<a id="docs"></a>

## 文档 / Documentation

| 入口 / Resource | 内容 / Contents |
| --- | --- |
| 使用手册 / User guide · [中文](docs/USER_GUIDE.md) · [English](docs/USER_GUIDE.en.md) | 设置、权限和日常操作 / Setup, permissions and everyday use |
| 更新日志 / Changelog · [中文](docs/CHANGELOG.md) · [English](docs/CHANGELOG.en.md) | 各版本功能变化 / Changes by version |
| [API 与 SDK / Developer API](docs/DEVELOPER_API.md) · [本地插件 / Plugins](docs/LOCAL_PLUGINS.md) | 接入本机服务、CLI 和扩展 / Connect local clients, the CLI and extensions |
| [工作站模板 / Templates](docs/WORKSTATION_TEMPLATES.md) · [办公交付 / Office delivery](docs/OFFICE_DELIVERY.md) | 选择模板、检查交付物 / Choose a workflow and check its deliverables |
| 协议 / Terms · [中文](docs/TERMS_OF_SERVICE.md) · [English](docs/TERMS_OF_SERVICE.en.md) | 隐私 / Privacy · [中文](docs/PRIVACY_POLICY.md) · [English](docs/PRIVACY_POLICY.en.md) |
| [项目交接 / Contributor guide](AGENT.md) · [界面设计 / Design](DESIGN.md) | 代码结构、设计约定与构建说明 / Project layout, design and build conventions |
| [1.4.02 发布说明 / 1.4.02 release notes](docs/RELEASE_1.4.02.md) | 本版修复、源码候选与更新边界 / Fix scope, source candidate and update boundary |
| [1.4.02 发布核对 / 1.4.02 release verification](docs/RELEASE_CHECKLIST_1.4.02.md) | 修复证据、迁移、性能、动效与桌面检查 / Fix evidence, migration, performance, motion and desktop checks |
<!-- stable-architecture:start -->
| [1.3.92 团队与调度架构 / 1.3.92 teams and scheduler architecture](docs/AGENT_TEAMS_ARCHITECTURE_1.3.92.md) | T3 Code、WorkBuddy和组件来源核对及历史架构 / Historical architecture and source boundaries |
<!-- stable-architecture:end -->

## 赞助商 / Sponsor

<a href="https://qunaapi.com/sign-up?aff=iwxD"><img src="docs/images/qunaapi/qunaapi-logo.png" width="249" height="60" alt="QunaAPI" /></a>

感谢供应商 **QunaAPI** 的赞助。赞助商介绍为“ChatGPT 0.08 倍率全模型不降智！”。适用模型、分组与实际倍率以 [QunaAPI 官网](https://qunaapi.com/sign-up?aff=iwxD) 为准。

Thank you to **QunaAPI** for sponsoring Mingshen Harness. The sponsor advertises a 0.08× ChatGPT rate and full model quality. Check [QunaAPI](https://qunaapi.com/sign-up?aff=iwxD) for the applicable models, routing groups and current pricing.

## 许可 / License

根目录提供 [MIT 许可证](LICENSE)。根包与桌面包元数据仍标为 `UNLICENSED`。第三方组件、技能和资源各自的许可及归属见[第三方说明](THIRD_PARTY_NOTICES.md)。

The repository includes an [MIT license](LICENSE). The root and desktop package metadata currently read `UNLICENSED`. Third-party components, skills and assets have their own licensing and attribution details in [Third-party notices](THIRD_PARTY_NOTICES.md).
