# Mingshen Harness 开发交接与维护记录

最后核对日期：2026-12-27（Asia/Shanghai）。适用工作区版本：1.4.02。

README 的 Magpie 安装、连接、模型导入及使用说明见第107节，插件 1.3.8_2 与窗口刷新修复见第116节；QunaAPI 图文接入与赞助信息见第115节。1.3.81 安装包及对应发布 SQL 的历史交付见第117节；第114节的1.3.8旧包不含第115、116节的新内容。

**当前工作区版本为 1.4.02 公司内测候选**。本轮双 Agent 执行循环、工作区保护和验证边界见第 132 节及[发布说明](docs/RELEASE_1.4.02.md)。既有安装器、更新 ZIP、历史 SQL 和截图保持原版本身份。协议修订号仍为 `2026-11-04.3`。

12 月 4 日根 CMD 实验构建 `b7f425d0`：简约空首页全幅显示方块；有消息的对话无论运行、结束、中断或重开，方块都在两侧活动，向内逐渐淡到正文的纯白／纯黑。渐变静态绘制，末端与纯色层重叠以避免分数缩放的细线。日夜、宽窄共 36 组窗口状态已实测。`5bab8708` 是此前的思考天平与纯色阅读面修订，`2b0f10a3` 是工作流、文件预览、用量首页及光轨的验收构建。各次实测范围、图片和性能数据见[实验版验收记录](docs/VALIDATION_1.3.91.md)。

本文供其他智能体、开发者和新对话接续工作，记录开发经过、已确认约束、实际代码位置、验证边界和打包方法。它不是功能全部完成、无漏洞或安装包已验收的证明。任何接续工作先核对当前源码、用户最新指令和 `git status`，不要直接照搬早期计划。

## 1. 接手时先做什么

1. 阅读本文和 [README.md](README.md)，涉及安全时阅读 [SECURITY.md](SECURITY.md)。
2. 执行 `git status --short`，了解已有修改；本交接时工作区有大量未提交修改和未跟踪文件，包含有效实现，不是可直接清理的废料。
3. 按任务阅读对应模块及相邻测试。优先小范围修复，沿用现有 Electron、React、TypeScript 和 pnpm 结构。
4. 先阅读 [1.3.8验证记录](docs/VALIDATION_1.3.8.md)及[本地模型导入说明](docs/LOCAL_MODEL_IMPORT.md)。历史行为参考[1.3.7验证记录](docs/VALIDATION_1.3.7.md)、[1.3.6验证记录](docs/VALIDATION_1.3.6.md)、[1.3.5验证记录](docs/VALIDATION_1.3.5.md)、[1.3.4验证记录](docs/VALIDATION_1.3.4.md)、[1.3.3验证记录](docs/VALIDATION_1.3.3.md)、[1.3.2验证记录](docs/VALIDATION_1.3.2.md)、[1.3.1验证记录](docs/VALIDATION_1.3.1.md)、[1.3.0验证记录](docs/VALIDATION_1.3.0.md)、[1.2.9验证记录](docs/VALIDATION_1.2.9.md)、[1.2.8验证](docs/VALIDATION_1.2.8.md)、[1.2.7验证](docs/VALIDATION_1.2.7.md)、[1.2.6验证](docs/VALIDATION_1.2.6.md)、[1.2.5验证](docs/VALIDATION_1.2.5.md)、[1.2.4验证](docs/VALIDATION_1.2.4.md)、[1.2.3验证](docs/VALIDATION_1.2.3.md)、[1.2.2验证](docs/VALIDATION_1.2.2.md)和[1.2.1全量记录](docs/FULL_VALIDATION_1.2.1.md)，区分历史结果、模拟验证、真实集成和未验证项目。
5. 完成后记录改了什么、执行了什么、结果及剩余边界；变更协议、打包、数据结构或安全边界时同步本文和对应文档。

**历史交付说明。** 12 月 19 日已重新生成 [1.4.01 公司内测安装器](apps/desktop/release-artifacts/MingshenHarness-1.4.01-x64.exe) 和更新 ZIP。新增待接入补充的编辑、撤销及本轮结束自动收起，修复启动失败、排队回执及流式读取的稳定性问题，保留此前长回复与重连修复。EXE 的 SHA-256 以 `af41412c` 开头，替换项目输出目录内 12 月 15 日的同名包。桌面 Vitest 最终回归 6,893 项通过，19 项跳过，0 项失败。未上传或发布，没有新增发布 SQL。实际 NSIS Finish 页、用户旧库写入恢复和间歇性 GPU 崩溃仍未验收关闭，详见第 131 节末及验证记录。第 130 节保留 1.4.00 历史制品记录。

当前工作区版本为 **1.4.02**，数据库目标 schema 为 **13**，界面规则沿用 [DESIGN.md](DESIGN.md) 的 Lattice Signal 与四种主题。1.4.01 在 1.4.00 的 Goal、证据、完成判定与持久结算基础上，严格识别内部 `model_retry` 回执和文件变更工具“准备 → 未完成请求已丢弃”的完整活动序列；只有没有持久调用/派发证据时才不按真实工具副作用处理。旧版失败账本需在启动时重验所有持久副作用域后才恢复；畸形活动及真实孤立工具仍阻断。定向测试见第 131 节，完整桌面与性能验收尚未冻结。独立干净安装、覆盖升级、卸载与真实付费供应商请求仍不在本源码候选范围内。

1.3.0 包含内置 DOCX/PPTX/PDF、按 profile 配置子模型、原生 Responses 状态、图片工具、管道命令、分页读取/受控并发、父会话验证转交与 Token Saver 质量默认值；随后补充模型首次预填、K/M 数值输入、供应商连接编辑和 TencentDB 记忆库。最新工作区记忆设置及模型语义提取见第30节，取代历史离线规则摘录；官方提示词逐字对齐与真实请求核验见第31节。第二套“光轨”界面保留默认“简约”，按已确认预览重构为独立工作台，独立结构见第26节，最新材质打磨及主界面模型/供应商标签见第27节；第24节为首次接入历史。选择自动保存、重载或重启生效，共用全部业务功能。运行信息展开/收起、完整诊断与命令详情见第25节，并在独立结构中回归。各轮实际结果和未验证边界见 [1.3.0 验证记录](docs/VALIDATION_1.3.0.md)。主会话窗口15%的压缩输出预算及触顶恢复、TencentDB 本地记忆核心及项目二选一、工具参数流与 UTF-16 读写修复、缓存前缀优化与诊断、供应商缓存配置、同模型压缩复用、提问/修改冲突通知、Token Saver、执行链、项目记忆、自动重试及剪贴板图片附件见 [1.2.9 验证记录](docs/VALIDATION_1.2.9.md)；下方历史版本结果不能替代本轮验证。

最新 ChatAgent 分组快速新建见第66节：同组加号直接沿用最近更新的未归档 Chat 配置创建空白对话，不再显示完整新建弹窗。稳定性修复全量回归与本轮快速新建定向验证分别记录，不把第65节的2001项作为本轮最终代码重新全量验证的结果。

最新全仓审查清单、粘贴原文修复及ChatAgent联网开关已完成本地集成验证，见第67、68节和[1.3.4验证记录](docs/VALIDATION_1.3.4.md)：联网开关最终源码下完整串行Vitest为155文件、2121项通过，另有3文件、14项环境跳过；独立联网Electron smoke 3/3通过，完整工作台smoke另有任务面板复载断言超时，不能宣称全工作台smoke通过。项目来源、LSP、编辑重发事务、附件预算、文档包与嵌入工作簿、宿主命令、ACP及本地预览均按实际入口重新核对。

文件名说明：用户指定的主要交接文件是本 `AGENT.md`；根目录 `AGENTS.md` 是自动发现入口，指向本文。不要复制维护两份正文。

最新工作面与项目协作扩展见第69节：348个工作流模板、生图与可移植画布、只读AutoDrive、18角色协同总控、统一命令面板、真实多标签Shell、逐行评论、分支/worktree导航及草稿辅助已集成。工作站空章节与写入失败恢复、交接冲突去重和异步目标复核已补齐；最终验证继续以[1.3.4验证记录](docs/VALIDATION_1.3.4.md)“创作工作面与项目协作扩展”节为准，不复用第68节数字。PNG/JPEG/WebP/GIF素材做有界完整解码，APNG暂不支持；新增原生依赖、组件许可表和生产依赖闭包均纳入打包检查。

运行中引导的最新接续入口见第70节。它向同一次运行的后续模型请求加入普通用户文字，与当前运行正常结束后才派发的下一轮队列分别处理；不能中途改写已经发出的模型请求或撤回已开始的工具操作。本轮最终证据单独追加到[1.3.4验证记录](docs/VALIDATION_1.3.4.md)，不复用第69节的测试数字。

工作站模板库、内置 Skill 版本合并及 Code/Work 侧栏空白的最新接续入口见第71节。工作站已从第69节的初版扩至780个独立场景，简略与详细是同一场景的两个提示词版本，不另增场景数。用户入口和交付范围见[工作站模板说明](docs/WORKSTATION_TEMPLATES.md)。

最新续接已补充 Code/Work 内置专业工作流、Office 设计预设和受控版式、全部启用扩展的按需发现，以及独立 Chat 快捷窗口；两项全局快捷键已移入设置，可录制 Ctrl/Shift/Alt 组合、实际注册并检测占用。主窗口与快捷窗口共用草稿时新增 revision 冲突保护及明确恢复操作。见第55节，最新实际检查及未验证项继续以[1.3.4验证记录](docs/VALIDATION_1.3.4.md)追加部分为准，不把前轮数字用于证明本轮修改。

本地插件开发市场、原生清单/SDK/创建器、用户提供的 Work 技能流适配、SubAgent 无固定总时限和后台协作、小窗切换及持久置顶已进入源码，见第56节及[本地插件接口](docs/LOCAL_PLUGINS.md)。来源覆盖清单与运行时技能数量分别记录，不把兼容清单或源码资源存在当成第三方插件已验收。

最新本地插件错误、逐次模型请求 Hook、更新轮询和网页请求预算修复见第76节及[1.3.5验证记录](docs/VALIDATION_1.3.5.md)。全量Vitest仍有7项Windows junction夹具 `EPERM`，不可写作全绿；定向测试、类型、Lint、构建、Electron插件smoke与资源预检分别记录。

最新插件开发故障修复及 Work 技能全版本补齐见第57节：统一发现入口包含内置技能，主 Code/Work 宿主请求批准会话可使用只读插件校验，不再依赖沙箱外 SDK 或系统 Node；`WorkAgentSkill/` 全树实际为124个物理来源、104个不同源正文SHA、93个名称。第56节此前98份是只统计latest系列的历史结果，不是全树总数。来源逐项映射见[完整清单](apps/desktop/resources/prompts/skills/work-sources/inventory.md)，最终验证仍以[1.3.4验证记录](docs/VALIDATION_1.3.4.md)本轮追加部分为准。

内置Skill/Plugin的手动引用、Work专属PPTMaster与ASD-STE100，以及参考T3 Code的下一轮队列初版见第58节；队列现已按用户最新要求升级为最多10条、正常完成后自动FIFO发送，见第62节，取代第58节的8条及手动继续行为。Code基础Skill仍为9个，Work为16个基础Skill加124个来源；两种模式各另有2个真实内置插件目录项。主界面Code/Work/Chat均支持队列，QuickChat和实际SubAgent不提供队列。最终检查以验证记录的最新追加结果为准。

仓库忽略规则及新仓库准备检查见第44节，面向公开仓库访客的 README 调整见第45节；首页提供产品能力、快速开始与开发入口，内部留档过程继续保留在本文及版本验证记录中。

### 必须保留的仓库约束

- 不擅自重建项目、迁移框架、移动模块、创建替代仓库或改变包管理器。
- 不执行 `git reset --hard`、`git checkout --`、`git clean -fd` 等丢弃现有工作的命令；不把已有未跟踪源码当临时文件删除。
- 未经明确请求不提交、推送、发布 GitHub Release、不执行云端 SQL、不生成或安装正式安装包。`--dir` 解包验证与正式 NSIS 安装包是两个不同操作。
- 当前工作区版本为 **1.4.02 公司内测候选**。主程序、ACP 默认身份与 Magpie 源码同步。制品只用于本机验证，不覆盖用户数据或历史制品，不上传安装包，不发布版本，不执行发布 SQL。
- 保留用户已确定的水青色原子图标。不要替换成旧红色 M 或 Electron 默认图标。
- 不将真实 API Key、OAuth Secret、Token、Cookie、个人数据库、日志、私人截图或会话内容加入代码、文档和测试夹具。README 的公开产品截图仅使用隔离演示配置，在确认不含隐私后收录；其原始验收收据继续保留在本地忽略目录。历史对话中的测试 Key 不得再次使用。
- 不通过关闭防护、加白名单、改系统 ACL、删除 DLL、修改官方二进制或跳过哈希校验来“修复”打包与隔离。
- Windows 删除/移动操作先核对绝对路径和范围，使用 `-LiteralPath`；不要跨 shell 拼接删除命令。不能清空整个 AppData、临时目录、用户数据或 BuildCache。
- 不编辑 `node_modules`、构建产物、上游运行时来代替修改仓库内脚本和源码。

## 2. 产品身份与已确认方向

| 项目 | 当前约定 |
| --- | --- |
| 产品名 / Agent 名 | Mingshen Harness / Mingshen |
| 发布者 / 维护主体 | Ming / 新哲文院算法社 |
| 平台 | Windows 10/11 x64 桌面 GUI；原生 MXC 需要兼容的较新 Windows 11，旧系统选择 Docker |
| 应用版本 | 根 `package.json`、桌面 `package.json`、`apps/desktop/src/shared/release.ts` 中的 1.4.02 |
| 协议修订号 | `apps/desktop/src/shared/release.ts` 中的 `2026-11-04.3`，与应用版本分别管理；新增备用审批/压缩供应商的数据发送说明，旧版用户重新同意 |
| 分发 | 当前用户 x64 NSIS、首版不签名；1.2.6起确认后后台下载/校验ZIP并在会话结束后启动安装器，旧网页链接手动打开 |
| 语言与外观 | 默认简体中文，支持 English；简约／光轨保留既有动效边界；新增两仪（纯白／纯黑）与魅紫（粉／深暗紫），无动态背景。风格重载或重启生效，日夜即时切换，原子图标保留 |
| 使用对象 | 内部员工；本地优先、自定义供应商，不附赠免费模型或 ChatGPT 订阅 |
| 供应商示例名 | `Chatgpt Pro`；仅示例名称，不是 OpenAI 官方服务声明 |
| GitHub | `https://github.com/SkyH1aa/MingshenHarness`；公开 OAuth Client ID 在 `release.ts`，不要添加 Client Secret |
| 开源许可 | 根目录实际已有 MIT `LICENSE`，但两个 package license 仍为 `UNLICENSED`，声明不一致；2026-11-26已纠正README事实，包元数据待维护者统一，不能沿用“无根LICENSE”的旧记载 |

用户要求借鉴 Codex、Zcode、OpenCode 和开源 Trae Agent 的工作流，但不能做明显的品牌克隆。Trae Agent 开源仓库不等于完整 Trae 商业 IDE，不得混为同一个能力来源。

### 用户已确定的主要行为

- 一个供应商使用一种协议，一般 Base URL 输入到 `/v1`；Gemini 原生使用 `https://generativelanguage.googleapis.com/v1beta` 和 `x-goog-api-key`，Chat 兼容接口使用 `https://generativelanguage.googleapis.com/v1beta/openai`。DeepSeek 官方 Chat 可使用根地址、`/v1` 或 `/beta`，Responses 使用根地址或`/v1`，Anthropic 使用`/anthropic/v1`。应用分别追加 `/messages`、`/responses`、`/chat/completions` 或 `/models/{model}:streamGenerateContent?alt=sse`，不要重复添加端点。
- 同一供应商有多把 Key、多模型；每个模型单独配置上下文、输出 token、模态、工具能力及有序思考等级。Anthropic 使用 adaptive thinking / effort，不手填 token budget。
- 模型菜单按供应商折叠；会话按工作文件夹折叠，可在文件夹下创建会话；多会话可并行运行。
- 主聊天区展示真实工作进展、命令、文件变更和可展开 diff；文件链接在右侧预览，网站链接以默认浏览器打开。
- 工具活动与最新轮次的修改记录应保留；同一轮避免重复 Agent 标识和重复修改汇总。
- 附件入口在输入框加号菜单，支持拖入；剪贴板图片可在输入框 Ctrl+V 或右键粘贴，单文件上限 25 MiB；不支持的内容不得假装已经解析。
- 权限只有完全访问和请求批准；完全访问仍保留致命命令硬保护，请求批准不能失败后静默回退宿主执行。
- 子 Agent 不再递归生成子 Agent；默认并发 3、可配置 0 至 8，0 禁用子 Agent 且保留历史；活动、排队及收尾任务须先结算才能禁用。Plan 为只读配置。
- 本地导入 Skills/插件，不做隐式同步；技能目录或子目录必须有 `SKILL.md`，插件兼容 `.codex-plugin/plugin.json`。
- OpenAI 官方技能仓库与 Composio 社区仓库分开显示，每页最多 20 个；MCP 市场外链保留。
- Chrome/Edge 入口是应用内 Chromium 页面与独立 profile，不是操控用户已安装的系统浏览器；GitHub 是 API/MCP 集成，不是 GitHub 网页书签。
- 对话、配置和工作记录默认本地保存；工具或模型请求按用户配置传输必要上下文。费用不显示，只展示可配置的 token、上下文和耗时指标。
- 业务确认使用应用风格弹窗；Windows 原生通知、系统选文件和托盘等 OS 集成另行处理。
- 首次使用须分别勾选服务协议、隐私政策、免责协议，至少阅读五秒后进入内置手册；协议更新后重新确认。

这些是维护约束，不能据此把尚未实现或未验收的行为宣称为已完成。

## 3. 开发周期与主要决策

以下按需求演进记录，无法可靠还原的阶段不编造日期。已确认的代码和验收记录主要集中在 2026-11-02 至 2026-11-03。

| 阶段 | 工作与决定 | 接手注意事项 |
| --- | --- | --- |
| 需求确认 | 确定 Windows GUI、自定义多协议供应商、本地历史、审批、工具、插件、MCP、并行 Agent、更新与安装包；初始目标版本 1.0.0 | 原始范围见 `IMPLEMENTATION_PLAN.md`，不等于全部已按原设计实现 |
| 可运行原型 | 建立 Electron/React/TS 主进程、IPC、模型 SSE、文件/命令工具、SQLite 和实验启动入口 | 用户要求真实调用与改文件；后续回归使用本地模拟模型避免私人 Key 和费用 |
| 基础修复 | 修复重复审批、审批延迟、DOCX 外部解析依赖、启动找不到 pnpm 等问题 | 文档读取走内置解析器；审批 broker 与界面各有职责 |
| 交互与视觉迭代 | 设置分类、供应商折叠、会话目录分组、侧栏收回、Markdown/KaTeX、附件、消息复制/编辑/重试、自定义弹窗 | 原子图标、日夜配色和现有布局已确认，勿恢复旧主题或默认图标 |
| 工作轨迹与扩展 | 真实活动、流式文件变更、持久化 diff、右栏预览、嵌入浏览器、GitHub 集成、双技能市场及 MCP | 实时准备进度不等同于磁盘写入已完成；缺凭据服务不算真实调用通过 |
| Agent 能力扩展 | Agent profiles、只读 Plan、`@` 子会话、项目指令、LSP/Formatter、快照、Git 撤销、worktree、轨迹、本地 API/SDK/ACP | 安全模式会禁用部分宿主扩展能力；不要为“对齐功能”绕过隔离 |
| 1.2.1 版本 | 原生 MXC 与 Docker 可选隔离、依赖入口、完整错误诊断、中英文、内置协议/手册、自定义标题栏、托盘与更新 | Docker/WSL2/Embiody 是独立运行时，不得声称都已封装进 EXE |
| 通知 | 完成未读标记、数字角标、Windows 通知、快捷回复、失败草稿恢复 | 保持原会话权限；并发测试窗口会影响焦点和角标断言 |
| 图标修复 | 独立实验 EXE、固定应用 ID/通知 CLSID、窗口与快捷方式图标一致 | 历史 Electron 快捷方式 ID 冲突不能仅靠换 PNG 解决 |
| 全量审查 | 修复发送准备竞争、取消/删除/退出顺序、长任务追踪、回复重复、worktree 仓库误复用、协议流与 Hook 保护 | 详细证据见 `FULL_VALIDATION_1.2.1.md`；不以“全量”表示无 Bug 保证 |
| 打包排障 | 依次遇到 Electron ZIP 解压 `vulkan-1.dll`、暂存及二次复制 `d3dcompiler_47.dll` 的 EPERM；单次成功与加重试均不足 | 当前修复是 LocalAppData 构建、两阶段 EXE 优先、构建进程内复制兼容和哈希核对 |
| 1.2.1 打包验收 | 同一个 `.cmd --dir` 入口连续两次通过，12 项打包测试、21 项解包桌面验收通过 | 属于历史 1.2.1 证据，尚无 NSIS 安装/卸载/升级已验收的证据 |
| 1.2.2 内测反馈 | 文件夹加号直接继承最近主会话配置；修复隔离模式和文档编辑的虚假诊断；书本入口加入中英文内嵌更新日志 | 不迁移数据库、不修改协议修订号、不复制消息或审批授权；117 项测试、6 组桌面流程、21 项资源预检通过，详见 `VALIDATION_1.2.2.md` |
| 1.2.2 文档同步 | 三份中英文协议与手册版本头统一为当前应用 1.2.2；协议修订号保持 `2026-11-03.3` | 仅版本与文档维护，不改实质条款、生效日期或重新同意门槛；打包前仍需重新运行资源预检 |
| 1.2.3 内测修复 | 快照与轨迹布局、设置导航溢出、GitHub 先显示验证码及恢复等待；修正子 Agent 提示词深度并支持后台委派与等待结果 | 自动、手动 `@` 和继续子会话统一受应用并发上限控制，停止父任务取消子任务，禁止递归；文档与打包版本同步，实际验收见 `VALIDATION_1.2.3.md` |
| 1.2.3 会话体验补充 | 实时编辑与 diff 默认折叠；发送即思考状态、独立最近运行耗时；左栏重命名/置顶/归档/删除；设置可配置保留期和恢复归档；修复分行公式 | 默认永不删除，归档及受保护会话不参与清理。只同步手册/日志，不再改三协议、修订号或 schema；本轮源码构建不等于此前解包 EXE 已更新 |
| 1.2.3 审批补充 | 旧回执不再清掉新审批，主进程同步待审批；项目完全访问立即生效；可选模型自动审批；时分秒；退出计数；默认 750 轮工具 | 自动审批保留隔离，异常等待人工，Shell Hook/显式手动策略不自动放行。使用 app_settings，不迁移 schema。协议修订至 `2026-11-04.1`，应用仍 1.2.3；验证见报告末尾 |
| 1.2.3 上下文压缩 | 接通 85% 阈值、下一轮/工具边界触发、压缩提示、自动续跑、全局及会话模型选择 | app_settings 持久摘要和用量，原始历史保留，工具调用成对处理，停止不存半截摘要；失败可见且不在同运行反复重试。独立供应商的数据范围使协议修订至 `2026-11-04.2`，版本仍 1.2.3 |
| 1.2.3 主备模型补充 | 固定 JSON 审批提示、明确格式兼容与脱敏返回预览；审批/压缩各一个可选备用模型 | 主调用失败/无效结果时备用一次，有效拒绝不切换；停止/手动决定/审批配置变更取消整条审核。备用压缩从原文重做，双失败保留原文/人工。协议修订 `2026-11-04.3`，应用仍 1.2.3 |
| 1.2.3 分支与命令 | 桌面/API 共用完整上下文 fork、手动 `/compact`、统一斜杠菜单、CTX 详情和默认 Agent 说明 | 分支独立于子会话；复制有效摘要并重映射消息 ID，不复制临时授权/任务/快照。手动压缩无工具启动、可停止/恢复；使用现有主备模型。仅更新手册与日志，应用/协议不变 |
| 1.2.3 CTX 恢复 | 打开会话恢复有效用量；缺失、旧形状、分支及模型切换提供本地估算 | 不额外调用模型/启动 MCP，计数绑定模型/配置/历史；未打开会话按需恢复，不在启动时全量重算。版本/协议/schema 不变 |
| 1.2.4 设置输入焦点 | 修复主界面审批同步/后台刷新改变 onClose 回调后重复聚焦设置关闭按钮 | SettingsDrawer 打开时仅初始化焦点/应用信息一次，Esc 监听独立维护；中英文协议只改适用版本，政策修订与 schema 不变。专项证据见 `VALIDATION_1.2.4.md` |
| 1.2.4 历史问题导航 | 右侧问题标记、本地悬停概要、点击跳转、阅读位置、长历史和键盘 | QuestionNavigator 只读取所选聊天本地消息；ChatView 跳转取消待执行底部跟随，不改模型上下文/审批/schema。只同步手册、日志与交接 |
| 1.2.4 新建 Agent 选择 | 去掉新建窗口对 subagent 角色的额外过滤，四个默认配置均可创建独立会话 | 默认优先已启用 primary，否则回退可用项；不改现有角色/只读/权限。parentSessionId 决定实际子任务身份，相关测试见1.2.4报告 |
| 1.2.4 自建 Agent 与审批恢复 | 全部 enabled 自建配置可直接选择并显示用途；审批/提问均同步完整状态，增加提交和恢复入口 | 不按builtin/role/hidden过滤直接菜单；旧回执/结束事件不得直接删面板，未确认五秒恢复控件，异常不放行。版本/协议/schema不变 |
| 1.2.4 主动结构化提问 | ask_user支持1–3题、单选/多选、最多4个标题描述选项与系统Other，真实回答后续跑 | 旧单题和文字API兼容；root各配置可用，实际委派child向父报告疑问；不代答、不扩大授权。中英文手册/日志同步，无schema或协议变更 |
| 1.2.4 滚动控制 | 暂停跟随后提供一次回到底部、恢复自动跟随两个独立入口 | 一次跳转不恢复跟随；恢复后上滑再暂停。保留手动回底部恢复，避免内容收缩及排队frame误改状态，仅同步手册/日志/交接 |
| 1.2.4 资源管理器入口 | 左侧会话省略号菜单打开该会话工作目录，运行中及未选中会话均可用 | 独立session:open-workspace IPC按ID查询真实会话；仅打开现存本地目录，无目录禁用，失败应用内提示；不改权限/历史/schema |
| 1.2.5 菜单与首次引导 | 多类浮层按触发位置限高/内部滚动，修复滚动即关闭；首次三协议和手册跨重启续接 | 共享floating-panel定位/生命周期，保留日夜与折叠供应商；完整consent判定、manualPending状态，不清用户DB或按安装目录重置；协议修订/schema不变 |
| 1.2.5 后台审批通知 | Windows原生待审批通知及批准单次/拒绝，复用完成通知激活分发 | 前台当前会话只显示inline；后台/托盘/其他会话提醒，自动审查转人工时可提醒；旧请求/重复激活不放行新操作，独立开关、预览与声音控制；版本/协议/schema不变 |
| 1.2.6 任务工作台 | 父子折叠/右键、持久计划与任务树、六个专用配置、JS/TS索引、读取去重、显式验证、批量审批、写入冲突和恢复点 | 314项源码测试、13组新桌面流程及既有回归通过，详见1.2.6报告；实验版已重建，未打包，schema6及协议修订号不变 |

### 历史文档的优先级

事实核对顺序：用户最新指令、当前源码/配置、最近实际运行结果、本文与新版验证报告、早期规划。

`PRODUCT.md`、`IMPLEMENTATION_PLAN.md`、能力差距表和早期实验报告有历史描述，例如“无原生 helper”“仅 Docker”“1.0.0”“Agent Host utilityProcess”“完整 PTY”“不开放本地服务”等，与当前实现不完全一致。不要按这些条目重新创建一套目录或逆向改回旧实现。先检查代码，再有针对性地更新文档。

## 4. 当前仓库结构与修改入口

项目是 pnpm workspace，目前应用在 `apps/desktop`。`pnpm-workspace.yaml` 声明 `packages/*` 不表示必须创建该目录。

| 路径 | 职责 |
| --- | --- |
| `apps/desktop/src/main/index.ts` | Electron 启动、窗口、IPC 注册、信任/协议门槛、桌面集成及退出收尾 |
| `apps/desktop/src/main/app-services.ts` | 服务组装、事件分发和异步销毁，关闭数据库前等待任务结束 |
| `apps/desktop/src/main/chat/` | 发送、Agent 工具循环、取消、标题、活动/汇总、子 Agent、删除与退出协调 |
| `apps/desktop/src/main/sessions/` | 会话配置/工作区继承、父子归档与恢复、按最后打开时间自动清理 |
| `apps/desktop/src/main/providers/` | 供应商/Key/模型管理，五种协议请求与 SSE、原生续接、完整错误和脱敏 |
| `apps/desktop/src/main/storage/` | SQLite、Repository、safeStorage 密文；当前 schema version 11，保留本地FTS/游标分页/变更序号及全部历史迁移 |
| `apps/desktop/src/main/permissions/` | 审批、提问 broker、会话内前缀与路径授权 |
| `apps/desktop/src/main/tools/` | 文件、文档、命令、搜索、patch、自定义工具和致命命令保护 |
| `apps/desktop/src/main/documents/` | 文档读取/OCR、结构化作者 schema、内存生成 DOCX/PPTX 与隔离 Chromium PDF 打印 |
| `apps/desktop/src/main/workspace/` | 原生沙箱、Docker、文件边界、快照、Git 撤销和 worktree |
| `apps/desktop/src/main/agents/` | Agent 配置、指令发现、项目配置、斜杠命令、Formatter、LSP |
| `apps/desktop/src/main/extensions/` | 本地 Skill/插件扫描、复制/链接导入、信任及 Hook |
| `apps/desktop/src/main/mcp/` | 内置/自定义 stdio 与 HTTP MCP、凭据、发现、调用、OAuth |
| `apps/desktop/src/main/browser/` | 应用内浏览器及 GitHub API/Device Flow |
| `apps/desktop/src/main/marketplace/` | GitHub 技能仓库读取和安装 |
| `apps/desktop/src/main/desktop/` | 协议/托盘、运行时依赖、更新、完成/审批/提问与修改冲突通知 |
| `apps/desktop/src/main/schedules/` | 应用存活期间的定时任务扫描和销毁 |
| `apps/desktop/src/main/server/` / `trajectories/` | 可选回环 API、分享与轨迹 |
| `apps/desktop/src/preload/index.ts` | 受限桌面 API bridge；与 shared IPC 和 main 成对维护 |
| `apps/desktop/src/shared/` | domain、IPC、桌面事件、版本和错误翻译 |
| `apps/desktop/src/renderer/src/App.tsx` | 主状态与事件接收、会话/工作区协调 |
| `apps/desktop/src/renderer/src/components/` | ChatView、SessionSidebar、SettingsDrawer、ModelPicker、WorkspacePanel、BrowserDock 等 |
| `apps/desktop/src/renderer/src/i18n/` / `styles.css` | 中英文、运行时翻译和 UI 样式 |
| `apps/desktop/resources/prompts/` | core、coding、safety、runtime、tools、title、subagent、compaction 提示词 |
| `apps/desktop/resources/documents/` | PDF 页面渲染、离线中英文 OCR 与旧 DOC 解析 worker；随包资源，不从工作区加载 |
| `apps/desktop/resources/native/` | 固定版本原生 executor、PROVENANCE、LICENSE、NOTICE |
| `apps/desktop/resources/lsp/` / `sdk/` | 随包 LSP 资源、SDK 与 ACP 桥 |
| `apps/desktop/build/` | 已确认 PNG 与生成的多尺寸 ICO |
| `apps/desktop/electron-builder.yml` | ASAR、额外资源、Windows 品牌、NSIS、afterPack 校验 |
| `scripts/` | 启动准备、打包兼容、原生运行时下载、专项和桌面验收脚本 |
| `supabase/` | 由用户手动执行的迁移与发布 SQL，不在客户端自动执行 |
| `docs/` | 中英文手册/协议、部署、比较及版本化验收记录 |

### 不破坏现有实现的具体规则

- IPC 修改同时核对 `shared/ipc.ts`、preload、main 和 renderer；不要将 Node、Key 或系统对象暴露给网页。
- 数据迁移在 `storage/database.ts` 顺序追加，维护 `user_version`，不清库、不覆盖用户 DB、不降低 schema。当前会话等数据通过 Repository 访问。
- 停止/删除/退出必须等待活跃执行完成，不能先删会话或关数据库；保留 `ChatService.removeSession()`、`shutdown()` 的协调顺序。
- `worktree` 重用须校验所属仓库，脏 worktree 不能自动删除；撤销恢复须保留文件与 Git index 安全备份。
- 受保护工具经 main 的统一执行路径；自定义工具、Shell Hook、Formatter/LSP 与 stdio MCP 的宿主能力不能借其他入口绕过策略。
- 模型摘要、任务活动、usage、失败信息来自真实事件；不能用定时器伪造工作进度。SSE 提前断流不得当正常完成。
- 文档解析使用内置依赖。不要让 Agent 以 PowerShell 缺少压缩库、pandoc、pdftotext 为由替代已有 `read_document` 路径。
- 样式依照 [DESIGN.md](DESIGN.md)（1.3.9 Lattice Signal，旧规则见 `docs/design-history/DESIGN-1.3.8.md`），前端任务另读适用设计技能。1.3.9 的整体 UI 重做由用户明确授权（第118节），此后的改动遵循新规则，不再整体重做。

## 5. 开发、启动与本地数据

需要 Node.js 24+、pnpm 11+，项目固定 `pnpm@11.25.0`。当前 Electron 45.2.1、electron-builder 26.18.0；具体依赖以 package 与 lockfile 为准。不要无任务需要升级依赖或重生成 lockfile。

从仓库根目录运行：

```powershell
pnpm install
node scripts/provision-electron-runtime.cjs
node scripts/provision-native-runtime.mjs
pnpm dev
```

使用已有目录构建运行实验版：

```powershell
pnpm build
.\run-experimental.cmd
```

`run-experimental.cmd` 会自动寻找 Node/pnpm，缺依赖时安装依赖；每次启动都先核验固定原生沙箱、准备 Electron 并重新构建当前源码，任一步失败即停止，不启动旧构建。准备脚本还会校验 ICO、必要时从同目录同名 PNG 恢复并生成专用实验 EXE；无需因已有 `out/main/index.js` 再手动补一次构建。正常退出托盘中的旧测试进程后再验证，不能擅自终止用户任务。

| 数据或标识 | 约定 |
| --- | --- |
| 实验数据目录 | 启动脚本默认 `%LOCALAPPDATA%\MingshenHarnessExperimental` |
| 正式数据目录 | Electron `app.getPath("userData")`；默认基于 `%APPDATA%` 和应用名，不与实验目录混用 |
| 测试覆盖 | `MSH_USER_DATA_DIR` 或 `--mingshen-user-data=<absolute path>` 指定独立目录 |
| 本地存储 | `mingshen.db`、其 WAL/SHM 及目录内扩展/快照/配置等；不要上传或作为测试夹具 |
| 正式 AppUserModelID | `com.mingshen.harness` |
| 正常实验 ID | `com.mingshen.harness.experimental.desktop` |
| 原生 Electron 开发 ID | `com.mingshen.harness.development.electron` |
| 实验 EXE | 从当前桌面包解析到的 `electron/dist/MingshenHarnessExperimental.exe`；hoisted 安装通常位于根 `node_modules`，从原版生成，不修改原 `electron.exe` |

Windows 通知 CLSID 固定在 `main/index.ts`。快捷方式、任务栏窗口 ID、图标和通知身份必须一致；不要再使用旧实验 ID `com.mingshen.harness.experimental`，也不要随机生成 CLSID。

1.2.3 图标补充修复：专用实验与正式窗口的 `setAppDetails.appIconPath` 使用 `process.execPath` 内嵌图标，实验开始菜单快捷方式同样引用 EXE；原生 electron.exe 开发入口保留 ICO，窗口/托盘仍用原子图片。实验准备脚本对源 EXE、ICO 和生成 EXE 做 SHA-256 校验，不能只凭版本/mtime/marker 跳过；被原版覆盖或标记损坏会重建独立实验 EXE，绝不修改原版 electron.exe。2026-11-10 补充 ICO 目录/图像校验、损坏自动恢复及生成器原子替换，见第28节。三份 `prepare-experimental-runtime`、`generate-icon`、`windows-icon` Node 测试覆盖准备、生成及格式回归；`taskbar-restart-smoke.mjs` 同时比较 Windows shell 提取的大小图标并检查两次启动身份。生成文件在运行中被锁定时应提示先退出实验进程，不强杀用户任务。

实验/验收常用环境变量：`MSH_EXPERIMENTAL=1`、`MSH_USER_DATA_DIR`、`MSH_DISABLE_AUTO_DEPENDENCIES=1`、`MSH_NOTIFICATION_FIXTURE=1`、开发调试 `MSH_DEBUG_PORT`。这些只按用途设置，不把测试开关写死到正式包。

## 6. Windows 打包方法与 EPERM 排障

### 6.1 面向用户的唯一推荐入口

PowerShell 在仓库根目录执行；当前开发机例子：

```powershell
Set-Location -LiteralPath 'C:\Users\ASUS\Desktop\MingshenHarness'
.\package-win.cmd --check
```

只有用户要求生成正式安装包时执行：

```powershell
.\package-win.cmd
```

| 命令 | 行为 |
| --- | --- |
| `.\package-win.cmd --check` | 查找 Node/pnpm，检查 Electron Windows 运行时及随包资源（含 TencentDB 记忆核心、许可/清单、文档 worker、Office COM 脚本、Chat/Work 提示词、全部内置技能及来源目录、PPTMaster/ASD-STE100 资源、插件 SDK、双语内嵌文档和 TypeScript 索引解析器）、源码/运行资源哈希与依赖闭包、离线 OCR/原生依赖和版本；不下载或构建，资源数量以本次预检输出为准 |
| `.\package-win.cmd --dir` | Electron 准备、图标、原生运行时、生产构建、预检、完整解包构建和 afterPack；不创建 NSIS 安装包 |
| `.\package-win.cmd` | 同上并创建 NSIS 安装包；复制最终发布文件回项目 |
| `pnpm package:win` | pnpm 已可用时的正式安装包等效入口，同样使用仓库打包包装脚本 |

版本 1.3.91 的预期输出（本轮构建与核验见第 124 节；第 120 节的同名文件属于旧候选）：

```text
apps\desktop\release-artifacts\MingshenHarness-1.3.91-x64.exe
apps\desktop\release-artifacts\MingshenHarness-1.3.91-x64.exe.blockmap
apps\desktop\release-artifacts\MingshenHarness-1.3.91-x64.zip
apps\desktop\release-artifacts\MingshenHarness-1.3.91-x64.zip.sha256
apps\desktop\release-artifacts\MingshenHarness-1.3.91-x64.zip.json
apps\desktop\release-artifacts\MingshenHarness-Magpie-Agent-1.3.91.zip
```

实际构建目录由脚本创建：

```text
%LOCALAPPDATA%\MingshenHarness\BuildCache\windows-1.3.91-<random>\
  electron\                  临时原版运行时，结束后受限清理
  temp\                      构建子进程的 TEMP/TMP
  output\win-unpacked\      完整应用目录
  output\MingshenHarness-1.3.91-x64.exe
```

`--dir` 是可选的解包验证，不是生成安装包前必须单独执行的步骤。它会打印可运行 EXE 的绝对路径；正式打包会打印项目输出及 `Cached installer:`。如果安装包构建成功、只是复制回项目输出目录失败，使用控制台提示的缓存文件。ZIP、SHA256 及 JSON 各自复制失败时会显示 `Update artifact retained in build cache:`，需分别核对实际路径，不能仅凭退出0断定所有文件已复制回项目。构建失败时打印 `Build files retained for diagnostics:`；该目录不一定有成功安装包，先看构建退出码及目标文件，不要再次全盘清理重装。

源码预检还会与根目录的 `WorkAgentSkill/`、`ppt-master/`、`asd-ste100-skill-master/` 核对来源及哈希，打包前需保留这些来源目录和 `apps/desktop/resources/prompts/skills/` 内的完整副本。安装后的应用使用随包副本，不要求用户保留开发仓库或这些来源目录。

### 6.2 打包调用链

`package-win.cmd` -> 根/桌面 `package:win` -> `provision-electron-runtime.cjs` -> `generate-icon.ps1` -> `provision-native-runtime.mjs` -> `pnpm build` -> `package:check` -> `scripts/package-windows.cjs` -> `package-native-dependencies.cjs`（验证node-pty官方预编译、官方重编其余依赖）-> electron-builder（仅关闭重复重编）-> `scripts/check-package.cjs` afterPack。

| 脚本 | 必须保留的作用 |
| --- | --- |
| `package-win.cmd` | 从 PATH/常见位置自动定位 Node 和 pnpm，进程内补 PATH；避免用户机器报“pnpm 不是命令” |
| `scripts/provision-electron-runtime.cjs` | 从当前桌面包解析 Electron，验证版本、path.txt、EXE 和关键伴随资源；缺失时调用包内官方安装器并保留固定 ZIP 校验和，不依赖迁移前路径 |
| `scripts/package-windows.cjs` | 验证本地 Electron 版本，LocalAppData 构建目录，EXE 优先暂存，调用 builder、回收暂存并保留输出 |
| `scripts/package-paths.cjs` | 本地缓存定位与删除/写入边界校验 |
| `scripts/package-runtime-copy.cjs` | 有限重试、流式/原生回退、SHA-256 一致性核对 |
| `scripts/package-copy-compat.cjs` | 仅在 builder 子进程、仅本次构建目录移动已暂存运行时并校验移动前后哈希；先部署原版 `electron.exe`，无法移动时回退到验证复制 |
| `scripts/package-native-copy.cjs` / `.ps1` | 必要时调用 Windows 文件 API，目的地仍校验在本次构建范围内；不永久修改执行策略 |
| `scripts/check-package.cjs` | 源预检、原生运行时哈希、ICO 尺寸、ASAR 及额外资源校验；拒绝混入实验 EXE、标记和 Electron 示例应用 |
| `scripts/package-native-dependencies.cjs` | 校验node-pty1.1.0的7份官方x64预编译哈希和加载优先级，按打包器自身解析的官方rebuild重编其余生产/可选模块，失败不启动builder；重编前后核对全部同名实例及目录集合 |
| `scripts/generate-icon.ps1` / `windows-icon.cjs` | 从已确认 PNG 内存生成多尺寸 ICO，再以同目录临时文件原子替换；共享 ICO 结构与图像校验，不重新设计图标 |

NSIS 配置在 `apps/desktop/electron-builder.yml`：x64、当前用户、未签名、允许选目录、桌面/开始菜单快捷方式、产品名及固定图标。`signAndEditExecutable: true` 负责品牌资源，不应因为“不签名”而关闭它导致图标回退。

必须随包包含 Electron/Chromium、生产依赖、BrowserDo MCP 代码、原生沙箱及许可、提示词、LSP、SDK、文档 worker、canvas Windows 绑定、Tesseract worker/WASM 和 eng/chi_sim 语言数据、三份中英文协议、手册与更新日志。用户数据、Key、开发缓存、实验专用 EXE 不随包。

### 6.3 已经踩过的坑，勿重新引入

- 直接运行 `electron-builder --dir` 可能跳过本仓库的暂存/复制兼容；不要用它的单次成功替代用户 `.cmd` 入口验收。
- 本机默认 Node 是 `D:\NodeJs\node.exe` v24.19.0；pnpm 入口可能来自 Codex runtime 的 fallback `.cmd`，其自身 Node 与运行项目脚本的 Node 不一定相同。不能凭打印的 Node 路径猜测全部子进程行为。
- 先后出现 ZIP 解压 `vulkan-1.dll`、暂存复制 `d3dcompiler_47.dll`、builder 第二次复制同 DLL 的 `EPERM`。只改其中一个阶段或只加重试没有解决问题。
- 源 DLL 微软签名有效，失败后单独复制同目标曾成功。ACL 正常不能排除临时保护；本机火绒/360 运行不等于已证明具体拦截原因。
- 连续六次 EXE 优先部署探测通过，因此现在两个阶段都先复制原版 `electron.exe`，之后才处理 DLL；不要改回目录枚举顺序或无约束并发复制。
- 1.2.3 全量检查又复现 builder 第二次复制 DLL 的 `EPERM`，上述历史通过不能证明该问题永不复发。现在 builder 只移动本次构建中已暂存的运行时文件，移动前后核对 SHA-256，移动失败才验证复制。原始 `node_modules/electron/dist` 不移动、不修改；不要把部署来源改为该原版目录。本轮 `--dir` 和解包程序实测通过，详见 `VALIDATION_1.2.3.md`。
- 保留有限重试、哈希核对、原始错误和路径；不跳过 DLL，不从不明网站另下同名文件，不关闭系统安全功能。
- 已完成 **两次同入口 `--dir`** 验证及解包程序检查；这仍不表示 NSIS 编译、安装/卸载、升级、全部电脑或防护配置已验收。

### 6.4 原生运行时获取

`node scripts/provision-native-runtime.mjs` 下载固定 OpenAI Codex `rust-v0.166.0` Windows executor，只用于 MXC 执行，不调用其模型服务、不使用用户 Codex 凭据。来源与哈希见 [PROVENANCE.md](apps/desktop/resources/native/PROVENANCE.md)。

`codex-sandbox.exe` 大于普通 Git 文件限制，受 `.gitignore` 排除；它没提交不代表被错误删除。新克隆要运行准备脚本，不能把缺失运行时变成无沙箱执行。升级时同步下载脚本、执行时校验、打包校验和第三方许可，不只改一个版本字符串。

## 7. 验证方法与最近证据

当前 1.3.1 光轨稳定性、文件栏及诊断修复、格式粘贴、持久草稿及扩展文档工具范围见 [验证记录](docs/VALIDATION_1.3.1.md)，原生公式、图表及模板参数见 [文档工具说明](docs/DOCUMENT_TOOLS.md)。1.3.0 初版文档制作及记忆范围见 [历史验证记录](docs/VALIDATION_1.3.0.md)，1.2.9 自动重试/记忆/压缩范围见 [历史记录](docs/VALIDATION_1.2.9.md)，优先以本轮实际结果为准；以下均为历史证据。

1.2.8 当前证据见 [工作区升级验证](docs/VALIDATION_1.2.8.md)：70 文件 408 项通过、3 文件 9 项外部环境跳过；Biome209、两套 TS、最终生产构建、生产依赖审计、14 项打包/图标 Node 测试及 24 资源预检通过。18 个桌面专项覆盖新布局和原流程；新版14组、滚动19项最后修正后重跑。所有会话/模型均使用临时 profile 和本地夹具，Windows通知及公开HTTPS更新另有真实链路。实验 out 已更新，无解包/NSIS、用户 DB 操作或云发布。下方1.2.7及更早均为历史证据，不能替代本轮范围。

1.2.7 最新证据见 [计划生命周期与附件验证](docs/VALIDATION_1.2.7.md) 及其扫描PDF补充：69文件405项通过、3文件9项环境跳过；Biome204文件、两套TS、生产构建、生产依赖审计、14打包/图标Node测试和24资源预检通过。真实Electron文档8组7请求、计划/附件7组15请求通过；原生MXC及Docker各一组真实文档读取通过，ASAR文档依赖闭包真实Electron验证通过。均使用临时profile/项目与本地模型，schema7保留，未生成安装包。完整解包尝试仍在运行时DLL复制遇EPERM，不算成功，详见补充记录。

1.2.6 最新证据见 [任务工作台验证](docs/VALIDATION_1.2.6.md)：59文件314项通过、2文件8项环境跳过；Biome182文件、两套TS、生产构建、生产依赖审计、14项打包/图标测试及23资源预检通过。真实Electron新增13组（33次本地模型请求、子任务并发峰值2）、Agent选择9组、审批恢复6组、会话命令11组、聊天滚动19项、通用桌面21项通过；全部自建临时profile，不使用用户Key/DB。实验out已构建，未生成解包应用或NSIS。

1.2.5 菜单与首次引导（2026-11-05）：`floating-panel.ts`/`use-floating-panel.ts`按触发点上下空间统一限高、定位及监听清理；ModelPicker外层scroll不再关闭自己，方向键/Home/End可见项导航，Esc先关闭菜单。Skills/CTX和body portal的slash/@复用，@不截前8项。DesktopController的accepted核对`legal.acceptedVersion`及`legal.consent`三true+version，完整旧记录不重置；`legal.manualPending`保存首次手册步骤，读取后由`finish-onboarding`完成，重载/重启可恢复，完成后无自动弹窗。状态/文档失败可重试，未就绪IPC不返回undefined；未同意时文档事件不能绕过checkbox和五秒。使用app_settings、schema6/POLICY_VERSION不变，不删除旧数据，不按安装路径“重置首次”。新增v125-smoke8组、多次真实退出/启动、18供应商/末项28模型/24skills/16自建Agent、中文夜间/英文日间1040×680及1120×720通过；焦点10/会话命令11/自动压缩9组通过。源码270通过8跳过、Biome160/两TS/构建/打包14项/22资源预检通过。详细证据见1.2.5报告，无用户Key/DB、NSIS或云端发布。脚本使用renderer9363/main9364，与所有UI smoke顺序运行。10份文档/SDK/命令/发布SQL模板同步1.2.5，历史验证版本保留；afterPack还禁止ASAR包含用户DB，资源检查文档版本头。

同轮最终回归：通用桌面21项、聊天滚动19项通过。旧滚动脚本须等待“开始使用”按钮enabled且手册关闭，不能点击disabled按钮后把遮罩拦截滚轮误认成产品滚动故障；已修正测试等待。更新RPC本次只读服务器1.2.4、本地1.2.5正确为current，未修改云端发布数据。实验out已重新构建，无需生成安装包即可从原run-experimental入口查看。

1.2.4 资源管理器入口（2026-11-05）：SessionSidebar新增“在资源管理器中打开”及英文文案，菜单宽224px/视口限高适应六项。`session:open-workspace`经shared/preload/main进入DesktopController，按Repository会话ID取目录；本次运行已建立的worktree且当前仍选worktree模式时用实际目录，否则用配置路径，不创建worktree。校验绝对本地路径/存在/目录类型，拒绝UNC、设备、空值和相对路径；shell.openPath错误回应用侧栏并本地化，不使用命令拼接、不修改文件或审批。新单元覆盖含中文空格/目录名.cmd/不存在/误配文件/无目录/无效ID/原生失败/实际worktree选择；完整源码264项通过、8环境跳过，Biome157文件、两套TS和构建通过。真实Electron会话回归6组，实际Explorer已打开未选中会话中文空格目录并通过Shell COM核对及只关闭测试窗口；菜单禁用/失败、中英文日夜1040×680、既有重命名分支位置/置顶/归档恢复/删除均覆盖。手册/日志中英文同步，三协议/版本/schema不变；未生成安装包，命令仍`.\package-win.cmd`。专项`v123-conversation-smoke.mjs`使用原9339/9345端口与临时数据，与其他UI smoke顺序运行。

1.2.4 打包前复核（2026-11-05）：用户要求仅核对并提供命令、自行打包。实际执行`.\package-win.cmd --check`通过（22项资源/生产依赖/版本），打包路径/复制/原生兼容/实验图标14项测试通过；main/preload/renderer生产构建、Biome157文件和两套TypeScript通过。10份中英文内嵌文档版本头、三协议修订号、docs extraResources映射、原子PNG一致性与x64/当前用户/未签名NSIS参数均核对通过；DesktopController文档/协议读取测试通过。手册和日志已包含最新滚动按钮、主动提问、审批恢复及自建Agent选择，无需再改协议正文或修订号。没有生成新的解包应用或NSIS，不将源码预检当作安装/升级验收。推荐命令仍为根目录`.\package-win.cmd`，预期输出`apps\desktop\release-artifacts\MingshenHarness-1.2.4-x64.exe`。

1.2.4 滚动控制最新证据（2026-11-05）：真实Electron滚动专项19项、历史问题导航13组通过，包含一次跳转后新输出保持位置、键盘恢复后持续跟随文本/思考、再次上滑暂停、折叠/展开思考、连续四次切换空会话、完成后操作、中英文日夜1040×680和右侧工作面板。ChatView以ref驱动跟随和frame，React仅同步位置/模式布尔值；一次跳转更新previousTop避免被自身scroll事件恢复跟随，暂停时ResizeObserver也更新按钮。跳转按钮隐藏后焦点移至恢复按钮，恢复后移至聊天区；未溢出的空会话不因上滑出现恢复控件。验证详见1.2.4报告末尾，版本/协议/schema不变，无新增依赖、模型付费请求或安装包。

1.2.4 主动提问当前实现：`shared/questions.ts`统一规范化提问/回答；tool-registry中`ask_user`显式JSON schema与core/tools/runtime提示同步，主动澄清但不重复询问已知事项。`AgentQuestionPanel.tsx`单选radio、多选checkbox、系统Other文本、三题翻页、结构化提交和错误重试，pending沿用revision恢复；当前普通composer收起只保留底栏/停止，不使用系统弹窗。主区域显式minmax行、sidebar min-height0，防止多会话撑出紧凑窗口。主备审批/full_access都不回答提问；既有profile工具策略和Plan保留；child去掉ask_user，符合subagent返回父会话约定。

验证及边界见1.2.4报告末尾：49测试文件263项通过/8环境跳过，157文件Biome、两套TS、生产构建、生产依赖审计、14打包/图标测试；提问9组三协议本地SSE、审批恢复6组/审批13组、通用桌面21项、其他会话/压缩/CTX/滚动/导航/Agent/焦点/子任务专项、通知原生/失败和原生隔离/路径探测通过。全部模型夹具，无用户Key/DB，用户明确免测BrowserDo/Embiody；无NSIS。版本1.2.4、POLICY_VERSION和schema不变；本地API结构化回答校验失败返回400，SDK兼容字符串和数组。

1.2.4 审批恢复最新证据：`approval-recovery-smoke.mjs` 6组、最终原审批13组、Agent选择9组（8次本地请求）、设置焦点10组均通过；Biome153文件、两套TS、47测试文件251项通过/8环境跳过、生产构建和22资源预检通过。修复前丢失提问事件可稳定复现waiting无面板；提问现有revision完整同步，审批列表不再由IPC回执/结束事件直接删，提交5秒恢复按钮，失败busy复位及旧回调保护。混合审批/提问待处理14项专项覆盖。全用OS临时profile、本地SSE及测试进程调试注入，不改用户DB，不调用真实付费模型，无安装包。中英文手册/日志同步，版本/协议/schema不变，详见1.2.4报告末尾。

1.2.4 自定义 Agent 选择最新证据：扩展 `agent-selection-smoke.mjs` 后真实Electron9组通过、8次本地模型请求；从设置界面新建配置立即刷新两个菜单及说明，custom primary/plan/subagent/all全类型、hidden只影响@、禁用过滤、创建/执行/只读/切换重载均验证。AgentGuide说明区改为全部enabled、内置顺序保留，不额外过滤builtin/role/hidden；NewSessionDialog与ChatView本已按enabled列出全部配置，不再添加仅内置限制。Biome152文件、两套TS、构建与脚本语法通过，版本/协议/schema不变，未生成安装包。

1.2.4 新建 Agent 选择最新证据：真实 Electron 6 组通过，四种配置从窗口创建并各完成1次本地模型请求；root depth0、只读工具筛选、重载持久、禁用/回退及中英文日夜均验证。既有会话继承和subagent保护7项、Biome152文件、两套TS、生产构建及22资源预检通过，无安装包。`agent-selection-smoke.mjs` 使用renderer CDP9357/main inspector9358与OS临时profile，与其他桌面检查顺序执行。仅改NewSessionDialog选项/默认回退和用途说明，不更改角色配置、SessionService或ChatService执行策略。版本/协议/schema均不变，详见1.2.4报告末尾。

1.2.4 历史问题导航最新证据：真实 Electron 专项 13 组、最终焦点回归 10 组、滚动回归 10 项通过；Biome 152 文件、两套 TS、生产构建、246 项测试（8 环境跳过）及 22 资源预检通过。新增 `QuestionNavigator.tsx` 只从本地 user 文本/附件提取预览，阅读位置监听真实滚动/布局；ChatView 点击跳转先暂停/取消底部跟随，使用稳定 message ID。导航条独立滚动不调用 scrollIntoView 移动聊天；切换会话 key 重置、编辑覆盖随有效消息更新。`question-nav-smoke.mjs` 使用 renderer CDP9355/main inspector9356、OS临时数据库和本地SSE，包含119条历史、键盘、真实鼠标滚轮/悬停、流式、工作面板和中英文日夜。与其他UI检查顺序执行。没有新增依赖、模型请求概要或schema迁移，版本/协议不变；未生成安装包，详见1.2.4报告。

1.2.4 设置输入焦点修复：修复前真实 Electron 连续输入复现 `active=关闭设置`；修复后专项 10 组通过，含三秒审批轮询、显式刷新、选区/光标、合成 IME、Key 和模型真实保存、中英文日夜布局及 10 份内嵌文档版本。Biome 151 文件、两套 TypeScript、生产构建通过；246 项测试通过、8 项环境跳过；13 项打包测试和 22 资源预检通过。版本/打包元数据均为 1.2.4，协议修订/schema 不变；未生成安装包。详见 [1.2.4 记录](docs/VALIDATION_1.2.4.md)。`settings-focus-smoke.mjs` 使用 renderer CDP9353/main inspector9354 和独立 OS 临时 profile，与其他桌面 smoke 顺序执行。

1.2.3 CTX 启动恢复最新证据：Biome 151 文件、两套 TypeScript、生产构建及 22 资源预检通过；46 个测试文件通过、2 个跳过，246 项通过、8 项环境跳过。新 SQLite 恢复 6 项及真实 Electron 三次启动 6 组通过（仅1次基准模型请求，重启/模型切换/估算无额外模型请求）；自动压缩9组、会话命令11组回归通过。详见验证报告末尾，无安装包。

1.2.3 分支/手动压缩的最新证据：Biome 150 文件、两套 TypeScript、生产构建通过；45 个测试文件通过、2 个跳过，240 项通过、8 项环境跳过。新增真实 Electron 会话命令专项 11 组（3 次聊天、3 次摘要），自动压缩回归 9 组、滚动 10 项、通用桌面 21 项通过，英文设置无漏译；22 项资源预检通过。模型请求使用临时 profile 与本地 SSE，无真实 Key/用户数据；未生成安装包。版本 1.2.3、协议 `2026-11-04.3`、schema 6 均不变，详情见验证报告末尾。

1.2.3 主备模型补充的历史源码证据：Biome 142 文件、两套 TypeScript、生产构建通过；42 个测试文件通过、2 个跳过，228 项通过、8 项环境跳过。审批解析/备用 34 项、跨供应商协议 4 项、压缩 20 项专项通过；真实 Electron 审批 13 组（13 次主审核、5 次备用）、压缩 9 组（12 次摘要、18 次主对话请求）、通用桌面 21 项通过，英文设置无漏译；22 项资源预检和 diff 空白检查通过。全部模型请求使用本地夹具，不代表所有付费代理与模型语义质量；未生成安装包。应用 1.2.3，协议 `2026-11-04.3`，详情见验证报告末尾。

1.2.3 上下文压缩补充证据：Biome 140 文件、两套 TypeScript 与生产构建通过；41 个测试文件通过、2 个跳过，195 项通过、8 项环境跳过。新增压缩单元测试 13 项，三协议/跨供应商请求、阈值与失败边界；真实 Electron 压缩 7 组（8 次摘要、14 次主模型请求），审批回归 9 组、滚动 10 项、通用桌面 21 项通过，英文设置无漏译。22 项资源预检通过。全部模型为独立本地夹具，无历史 Key、用户数据库或安装包；该次协议为 `2026-11-04.2`，应用仍 1.2.3。后续主备模型验证见报告最后。

1.2.3 审批补充证据：Biome 136 文件、两套 TypeScript、生产构建通过；40 测试文件通过、2 跳过，182 项通过、8 环境跳过；审批专项 9 组（6 次本地审核请求）、滚动 10 项、通用桌面 21 项通过；21 资源预检通过。实际 native 文件写入、延迟审批回执、刷新恢复、项目授权、审核通过/拒绝/无效/HTTP503、并发和退出计数均覆盖。耗时小时显示使用临时轨迹时间夹具，750 工具轮次为真实 ChatService 循环配模拟模型/工具。该次协议更新至 `2026-11-04.1`，应用仍 1.2.3，schema 不变；后续压缩验证见报告最后，不将下方历史结果当作新安装包验收。

1.2.3 会话体验补充（同日后续）的最新源码证据：Biome 126 文件、两套 TypeScript、生产构建通过；148 项测试通过、8 项环境跳过。新增真实 Electron 会话流程 4 组、原 1.2.2/1.2.3 专项各 6 组、通用桌面 21 项通过，21 项资源预检通过。新流程覆盖两次连续写入、diff 折叠、立即思考与计时、重载、KaTeX、会话菜单/键盘、归档恢复及保留期；详见验证报告末尾补充。本次未重新生成解包应用或 NSIS，下面此前打包路径不能代表包含这些新改动。

1.2.3 最新证据见 [专项记录](docs/VALIDATION_1.2.3.md)：Biome 122 文件、两套 TypeScript、生产构建、124 项测试通过，8 项环境跳过。文件夹/文档 6 组、布局/授权/子任务 6 组、解包程序 21 项桌面检查及通知两种流程通过；原生 MXC、Docker、路径防护、GitHub 公开 API、Wikipedia MCP、两技能仓库安装实测通过。打包专项、资源预检和 `--dir` 通过，没有创建 NSIS 安装包。1.2.2 的旧结果保存在原验证报告，本节表格已标注来源。

### 常规检查

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm audit --prod
```

### 打包专项

```powershell
node --test scripts/package-paths.test.cjs scripts/package-runtime-copy.test.cjs scripts/package-native-copy.test.cjs
.\package-win.cmd --check
.\package-win.cmd --dir
```

### 桌面、通知与图标

这些检查会启动真实 Electron 和独立临时数据库；先构建。不要使用正常用户 DB。

```powershell
node scripts/desktop-smoke.mjs
node scripts/v126-workbench-smoke.mjs
node scripts/v125-smoke.mjs
node scripts/v122-smoke.mjs
node scripts/v123-smoke.mjs
node scripts/v123-conversation-smoke.mjs
node scripts/compaction-smoke.mjs
node scripts/conversation-actions-smoke.mjs
node scripts/context-restore-smoke.mjs
node scripts/settings-focus-smoke.mjs
node scripts/question-nav-smoke.mjs
node scripts/agent-selection-smoke.mjs
node scripts/approval-smoke.mjs
node scripts/approval-recovery-smoke.mjs
node scripts/agent-questions-smoke.mjs
node scripts/notification-smoke.mjs --native
node scripts/notification-smoke.mjs --failure
node scripts/approval-notification-smoke.mjs
node scripts/question-notification-smoke.mjs
node scripts/prepare-experimental-runtime.cjs
node scripts/taskbar-restart-smoke.mjs
```

测试解包程序：`node scripts/desktop-smoke.mjs --app "<完整路径>\MingshenHarness.exe"`。其中路径来自 `--dir` 输出，不复用本文历史随机目录。

`v122-smoke.mjs` 使用 CDP 9337、临时端口模拟模型、系统临时工作目录及独立 profile，测试文件夹快捷新建、配置/技能继承、中英文日志和普通文档不触发虚假诊断。脚本会运行真实受保护文件写入，不触碰用户项目；仍应与其他桌面测试顺序执行。只读更新检查可能连接现有 Supabase，但不修改云数据或固定依赖 8.8.8。

`v123-smoke.mjs` 使用 CDP 9338、main inspector 9344、临时模拟模型与独立 profile，覆盖布局、GitHub 码先于网页显示/切页恢复/夹具 Token 存储、四个后台子任务上限二、手动 `@` 排队及父任务取消。GitHub HTTP 和打开网页仅在该调试进程内替换，不能将调试替换加入产品源码；不使用私人凭据，不代表真实用户账号已授权。脚本中的子会话与工具循环是真实执行层。

`v123-conversation-smoke.mjs` 使用 renderer CDP 9339、main inspector 9345、独立临时 profile/工作目录和本地延迟 SSE 模型，覆盖本轮会话体验。主进程只在该测试内替换更新请求，真实文件工具写两次 `notes.txt`；测试不读取用户数据库。与其他桌面测试顺序运行。

桌面 smoke 使用 CDP 9336、模拟模型 43124；通知/图标使用 CDP 9341，通知模型 43129。**这些 UI 测试顺序执行**，避免端口冲突、焦点变化和角标断言失真。不要批量杀死所有 Electron/Node 来腾端口。通知原生测试调用真实 Windows COM 回调，不等于人工操作横幅；图标属性检查不等于整机重启或任务栏截图验证。

`desktop-smoke.mjs` 实际只读 Supabase 当前最新发布，按数值比较版本并验证弹窗状态，已取消固定 8.8.8 断言。本轮服务器最新为 1.2.2，本地为 1.2.3，正确显示“当前已是最新版本”。更高版本提示由 UpdateService 夹具测试覆盖。不能为通过测试改写云端发布记录。

### 可选真实隔离和联网检查

```powershell
node scripts/native-sandbox-test.mjs
node scripts/security-path-smoke.mjs --docker
$env:MINGSHEN_DOCKER_E2E='1'
pnpm --filter @mingshen/desktop exec vitest run src/main/workspace/docker-live.test.ts
Remove-Item Env:MINGSHEN_DOCKER_E2E -ErrorAction SilentlyContinue
$env:MINGSHEN_MARKETPLACE_E2E='1'
pnpm --filter @mingshen/desktop exec vitest run src/main/marketplace/skill-marketplace-service.test.ts
Remove-Item Env:MINGSHEN_MARKETPLACE_E2E -ErrorAction SilentlyContinue
$env:MINGSHEN_MCP_E2E='1'
pnpm --filter @mingshen/desktop exec vitest run src/main/mcp/mcp-service.test.ts -t 'connects to the built-in Wikipedia'
Remove-Item Env:MINGSHEN_MCP_E2E -ErrorAction SilentlyContinue
```

用户已明确免测 BrowserDo/Embiody：不要启用 `MINGSHEN_BROWSERDO_E2E`，也不要不带过滤地运行 MCP 全部内置服务联网循环，因为该循环会连接 BrowserDo。普通未开启环境开关的模拟回归不受此限制。

| 最近检查 | 已记录结果与限制 |
| --- | --- |
| 常规全量 | 1.2.3：Biome 122 文件、两套 TS、生产构建通过；124 项通过，8 项环境开关跳过 |
| 真实隔离 | 1.2.3：原生沙箱 2 项、Docker 2 项及路径/junction 探测通过；Docker 首次因引擎未启动失败，启动后重验通过；不是永无逃逸证明 |
| 技能/MCP | 1.2.3：两技能仓库读取与安装、Wikipedia 调用、GitHub 公开 API 通过；GitHub/Notion/Browserbase 真实账户验收未完成 |
| 桌面 | 1.2.3：解包程序 21 项检查通过，含审批写文件、diff、HTTP503、浏览器、停止/删除会话、中英文和协议；本轮新增另有 6 组流程 |
| 通知/图标 | 1.2.3：Windows 通知和 COM 回复、失败草稿、两次干净实验启动的窗口身份与原子图标属性通过 |
| 打包专项 | 1.2.3：13 项验证测试、资源预检、三次 `--dir` 与最终解包程序 21 项桌面检查通过，关键 DLL 哈希匹配；NSIS 未生成 |
| 依赖审计 | 1.2.3：`pnpm audit --prod` 无已知漏洞；只是当时数据库的结果 |
| 尚未验证 | 本周期正式 NSIS 生成、安装、卸载、升级迁移；跨 Windows/企业策略矩阵、第三方渗透和付费网关全协议验收 |

## 8. 安全、扩展和外部依赖边界

- Electron main 是可信、拥有当前用户权限的主进程；renderer 关闭 Node，使用 sandbox、contextIsolation、CSP 和受限顶层 IPC。
- 内嵌浏览器页面没有应用 preload/IPC/Node；不能为实现浏览器功能打开网页 Node 权限。
- 请求批准的文件和命令默认经原生 MXC；Docker 是可切换的另一个 backend。二者不是嵌套“双重容器”，也不是整个 Electron App 被 Windows 沙箱包住。
- 完全访问保留致命命令保护。路径/前缀规则不能充当完整恶意程序检测，worktree 不是沙箱。
- Docker 只挂工作区、限制网络/根文件系统/资源，不挂 Docker socket；隔离不可用应明确失败。
- 可信 broker、模型 HTTP、快照和用户手动命令面板有独立边界。外部 MCP 的权限不自动继承容器隔离。
- 本地 stdio MCP 启动和工具操作受相应审批；Plan 只读工具筛选不能仅信任模型自述。MCP 写入、GitHub 写操作与 Hook 不能绕过裁决。
- Shell Hook 默认禁用，执行须显式批准，仍应用致命命令检查和取消。受保护/Docker 会话限制宿主 Hook、自定义工具、Formatter/LSP 等执行入口。
- API Key 用 Electron safeStorage 加密后将密文存 SQLite；不要把原始计划中的“Windows Credential Manager 引用”当当前实现。完整 Key 不返还 renderer。
- 敏感错误保留 HTTP 状态、Request ID 和诊断，但 Key/Token 必须脱敏。网络抓取的私网/元数据与路径遍历检查不能被方便性修复删除。
- 可选本地 API 只绑定 `127.0.0.1`，随机 Bearer、Host/Origin 等检查保留；分享是独立限时只读 capability，不是云端公开分享服务。
- Docker Desktop、WSL2、Embiody 需要官方独立安装与系统条件/许可。依赖入口可以下载和安装，不表示它们已内嵌；Embiody 不未经授权重新分发。

## 9. 更新、SQL、协议与许可

### Supabase

项目地址为 `https://jgezpvmlnhycxslqbwcx.supabase.co`，publishable key 由现有更新服务配置维护；不在本文重复任何密钥。禁止放入 service-role Key。

- [部署说明](docs/SUPABASE_DEPLOY.md)、[初始化说明](supabase/README.md)。
- 初始化：`supabase/migrations/0001_init.sql`；可选清理计划：`0002_optional_pg_cron.sql`。
- ZIP更新部署：已部署项目手动追加`supabase/migrations/0003_zip_updates.sql`，新增format/hash/size和`mingshen_get_latest_release_v2()`，不改旧四字段RPC。新部署执行0001及0003，0002仍为可选诊断清理。
- 发布 SQL：`supabase/publish-release.sql`，用户在 SQL Editor 填写公开HTTPS ZIP直链后手动执行。当前1.3.0已填维护者2026-11-10自行生成ZIP的实际SHA-256 `551d665b93f174bf8f6ea8faa13647838ea22840ee83f66759d23afc98a35d17`及293630075字节，与本地文件、JSON及SHA256旁文件一致。`REPLACE_WITH_PUBLIC_HTTPS_ZIP_URL`尚待替换；重新打包后必须重算元数据，不沿用旧包。不要执行占位符或自动写云端。历史1.2.6网页过渡模板另行保留。
- 所有表/RPC 用 `mingshen_` 命名，不能改用用户另一个软件的 `apprelease` 或 `app_releases`。
- 客户端优先调用 `mingshen_get_latest_release_v2()`，404时回退旧`mingshen_get_latest_release()`；两个均读取最多数值最大的生效版本，不得开放整张发布表或诊断表的匿名 SELECT。
- 版本比较是严格三段 `x.x.x`、每段最多三位数字，按数值比较，不能用字符串顺序比较。
- 同意协议后启动检查、每24小时检查、设置手动检查；仅新版本提示。1.2.6起确认后后台下载ZIP/校验/解压，运行会话结束后退出并启动安装器；旧page链接仍默认浏览器手动打开。
- 诊断/崩溃 SQL 接口存在，30 天清理机制有定义；**客户端诊断上传仍未启用**，不能以迁移文件存在宣称已上传成功。

不要自动删除用户云端 8.8.8 测试发布，也不要对其填入的 `example.com` 进行发布操作。

### 协议与手册

`docs/TERMS_OF_SERVICE(.en).md`、`PRIVACY_POLICY(.en).md`、`DISCLAIMER(.en).md`、`USER_GUIDE(.en).md` 永久作为资源内置。旧外部手册链接不是现行方案。

`docs/CHANGELOG.md` 和 `docs/CHANGELOG.en.md` 同样内置。顶栏书本入口在手册与更新日志之间切换；读取参考文档不能启动协议阅读计时。每次版本变化同步中英文日志与适用手册，历史验收报告保留原版本。

1.2.2 文件夹内新会话走 `session:create-in-workspace`，主进程按同一路径选择最近更新的未归档主会话，验证其模型/Agent/思考配置后复制配置与有效扩展引用。不会继承子 Agent 状态、聊天历史或运行时审批，不能在来源失效时悄悄切成完全访问。普通全局“新对话”保留设置框。

编辑后自动检查：请求批准与 Docker 不执行宿主 Formatter/LSP，也不把跳过提示当诊断发送给模型。普通文档只在显式配置对应检查器时参与诊断；默认代码检查使用适用的现存文件，空报告无反馈。有效诊断只反馈一次，后续编辑产生新报告时再反馈。

1.2.3 子 Agent：`spawn_subagent` 返回后台任务 ID，父任务继续独立工作，`wait_subagents` 汇总真实结果。父任务提前结束时执行层会收集尚未读取的结果并请求继续汇总；达到步骤上限明确失败并保留结果，不能误报已完成。统一名额在 `send()` 的子会话入口获取、实际执行结束后释放，排队唤醒前预留名额；降低上限低于在跑数量会被拒绝。修改这些路径须复测取消、失败、Plan 只读与全局上限。

1.2.3 会话体验：`runsBySession` 独立于流式文本，用持久化轨迹恢复最近一轮计时；工具/助手消息不再移除运行起点。实时 ActivityTrail 和文件 diff 默认折叠，更新事件不得强制展开。Markdown 数学在 Marked block/inline tokenizer 内处理，不能恢复全局反斜杠替换而破坏代码和矩阵换行。

1.2.3 流式滚动修复及后续控制：ChatView 不再按每个 token 无条件滚到底部。ResizeObserver 在底部跟随时响应真实布局变化，用户向上滚轮/键盘/触摸或移动滚动条后暂停并取消排队的 animation frame；手动滚回底部或点击右下侧单个向下箭头恢复。1.2.6按用户要求合并原1.2.4的两个按钮，箭头同时回到底部并恢复跟随，激活后收起并将键盘焦点移回聊天区。正文常驻侧边留白，历史问题导航底部避让，不因按钮出现重排文本。阅读历史时文本、思考摘要、工具事件和完成不能重启跟随。内容收缩钳制scrollTop不当作用户上滑，已在底部时不排多余frame。聊天容器支持键盘聚焦，自动跟随不使用 CSS smooth scroll，监听器/observer/frame 在会话切换或卸载时清理。`node scripts/chat-scroll-smoke.mjs` 使用 CDP9340、main inspector9346、临时profile和本地SSE验证；与其他桌面smoke顺序运行。历史双按钮测试证据保留在旧版报告，最新结果见1.2.6报告末尾。

审批恢复当前实现（1.2.4）：App 的待审批/提问列表只由各自主进程完整快照更新，`approval:state` / `question:state`、bootstrap、窗口聚焦、切换会话与三秒轮询均可恢复。ApprovalBroker 与 QuestionBroker 的 revision 单调递增，旧/相同 revision 不重复覆盖；逐条 required/resolved 事件只触发同步，不直接增加/删面板。旧审批 IPC 回执、run结束或rewind不能按会话直接清除pending，避免下一条请求或并发项被隐藏。保留pendingQuestions的bootstrap兼容字段，新增questionState，无schema迁移。

ChatView 对具体审批 ID 及提交对象隔离异步回调，立即隐藏后显示“正在提交审批”；五秒同一请求仍pending则恢复控件并提示可重试，实际提交失败也恢复按钮；后到回执不得改新请求。新approval/question使composer-wrap滚动回可见起点，不改变聊天历史阅读位置。请求缺失显示恢复与“刷新请求”入口；恢复只读状态，绝不自动批准或改权限。任一approval/question仍pending时ChatService必须保持waiting_approval，不能在其中一项结束后提前置running。运行中的executeToolCall、模型轮次与tool context在审批返回后读取最新权限，保留worktree实际路径。

项目权限经 `permissions/project-permissions.ts` 按规范化绝对路径的哈希键保存，显式变更更新同路径会话及关联子会话（含隔离 worktree 路径），空工作区只改当前会话。新会话尊重已有项目授权；完全访问不跳过致命命令硬检查、Plan、patch-only 或显式手动策略。普通 pending approval 可以在升级时放行，ask_user 与 Shell Hook 不随之自动确认。

自动审批独立于 PermissionMode：`SessionView.approvalMode` 存于 `permissions.approval.<sessionId>`，默认 manual。`permissions.approvalModel` 保存主供应商/模型及可选 fallback 引用，不复制 Key。通过 `AutomaticApprovalService` 调用现有三协议客户端，无执行工具、不附整段历史、尽力脱敏；每个模型 45 秒超时，固定 JSON 裁决，单次允许不记永久规则，双失败保留人工入口。停止/人工决定/改回手动/改审批模型（含备用）均中止旧审核并忽略迟到结果。Shell Hook 和 profile 显式手动规则不能经自动审核通过。相关 UI 继续自建日夜主题弹窗，缺审批模型跳至权限设置；审核操作数据（含拟写入内容）会传至所选供应商，协议已同步。

主备审批在本服务内顺序调用，最多主备各一次，主模型有效 DENY 直接返回，不能以备用获取另一结论。提示固定 `{"decision":"allow"|"deny","reason":"..."}`，reason 任意语言；解析接受明确单一 JSON/中文英文裁决、大小写及 fenced JSON，拒绝缺原因、重复 JSON key（含转义重复）、冲突字段、多个对象或含糊文本，不猜未知语言自由文本。出错保留主/备角色、实际模型、HTTP/断流原文及脱敏限长 1500 字回复预览。`providers/auxiliary-model.ts` 优先 none、minimal/low 或配置首档（跳过禁止 none），审核输出上限由 1024 提至最多 4096，不超模型设置。纯推理、截断与模型自身判断错误仍可能发生，不作兼容保证。

默认工具上限定义在 `shared/agent-limits.ts`，每次用户运行 750 轮，profile 可显式覆盖 1–10000；允许满额工具执行后的最终纯文本总结，第 751 轮新工具不得执行。不要恢复旧16默认/64钳制，也不要覆盖用户自定义较小上限。耗时统一 `shared/duration.ts`，分钟小时自动进位并超过24小时累计。关闭弹窗从 ChatService 活跃/准备 ID 去重计数，含等待审批和子任务；不只相信数据库残留 status。

1.2.3 压缩位于 `chat/context-compaction-service.ts`，每次主模型请求前检查当前模型窗口 85%（含），最终回复结束不额外请求，下一条消息再触发。先处理完整工具结果；保留最新用户指令，优先保留最近完整工具组，尾部本身过大时推进至更后的安全边界。Token 采用实际请求估算及供应商 input+output 校准（Anthropic 缓存读/写计入），不是通用精确 tokenizer。切换模型不复用旧用量校准；二进制模态估算仍有误差。

`context.globalModel` 存全局引用，`context.model.<sessionId>` 为 default/current/custom；default 有全局则用全局，否则当前，current 显式忽略全局。`context.checkpoint/observation/view.<sessionId>` 保存摘要、校准、UI 状态。全部使用 app_settings、schema 不变，不持久化 Key 副本。消息不被删改；重写覆盖摘要边界使其失效，删除会话清掉相关键。子会话/同目录新会话继承选择，不复制 checkpoint；桌面与本地 API fork 统一复制完整原文及有效 checkpoint，重映射 throughId/摘要 ID，不复用旧用量校准。

压缩复用三协议客户端、供应商可用 Key、无工具，按需分段合并，单请求 5 分钟、最多 128 段。完整且缩小上下文后才保存 checkpoint；HTTP/空/工具调用/非缩小/上游错误对象结果触发一次已配置备用，双失败保留旧摘要和原文，同运行不反复重试，超出窗口时明确失败，仍容得下才继续原上下文。停止中止请求，不存半成品，下一轮达到阈值可重试。界面 progress/context_updated 可经 bootstrap 恢复，点击 CTX → 压缩设置，或设置“上下文与压缩”配置。独立/备用供应商会接收历史及文本附件内容，三份中英文协议/手册/日志同步，POLICY_VERSION `2026-11-04.3`。

1.2.3 分支使用 Repository.forkSession 原子 savepoint，同步桌面 IPC `session:fork` 与本地 API `/session/:id/fork` 经 ChatService 的关闭/忙碌保护。新 ID、新消息 ID，保留原消息时间和内容、配置、已启用扩展、完整聊天的待办、有效 checkpoint；无 parentSessionId，不能引入父子删除级联。指定 messageId 时严格验证且不得截断工具调用/结果，无效 checkpoint 不复制。临时审批授权、pending、轨迹/快照、定时任务、磁盘文件和活跃执行不复制；同路径文件仍共享，worktree 与聊天分支不是同一概念。当前运行中须等待或停止再分支。

手动压缩 IPC `chat:compact`、文本 `/compact` 和本地 `/session/:id/compact` 复用 ContextCompactionService.manual，低于 85% 也尝试，短历史明确报错。ChatService 使用统一 activeRuns/activeExecutions，支持停止、删除等待、退出等待；不进入 executeRun，因此不启动 MCP/Hook/快照/工具，不追加用户/助手消息。run_started/completed.kind=compaction 避免普通任务通知；计时和轨迹真实记录。手动错误显式报告，原摘要/记录保留；最近固定请求开销作为估算保留，下一真实请求重新测量，不能视为通用精确 tokenizer。

输入框斜杠菜单位于 ChatView 与 lib/slash-commands.ts，内置 rename/compact/archive/fork/skills/plugins/status/plan/mcp，支持方向键、Enter/Tab/Esc、IME；项目/全局命令保留，内置重名优先。技能/插件列表分别筛选已启用扩展并可打开导入管理。CTX ContextMeter 展示百分比和 K/总K（1000 token）、计数来源/模型/阈值/时间，可跳设置/立即压缩；旧模型无有效测量不冒用。Agent 标签/说明在 agent-labels.ts，主界面、setup、新建会话共用；默认优先 primary，不修改持久化 profile 名称。

CTX 恢复使用 `context:usage` / `getContextUsage` → ChatService.restoreContext → ContextCompactionService.restore；bootstrap 先带已保存 view，打开会话时按需修复/估算，更新会话配置也刷新。`context.snapshot.<sessionId>` 保存 SHA-256 校验（模型、协议、相关配置、有效历史末消息、checkpoint、扩展引用/MCP工具元数据）；UI-only run_summary/error 不使有效计数失效。兼容旧 view 缺模型标识，匹配 observation 恢复；无有效记录、新建/分支、模型或配置变更用已保存有效历史、内置提示、内置工具和扩展描述本地估算，source/estimateScope 明示；不启动工具/读取项目正文/拉取MCP/调用模型。实际请求重测。`restored` 标注已从本地恢复，异常压缩的错误仍保留；删除/重写清 snapshot。计数仅估算，未加载的指令/技能/动态工具可能有差异，不把估算用于启动自动压缩。记录不存 Key 或新的聊天副本。历史校验只查末条有效模型消息，不能在每轮额外重解析整段聊天，750轮回归必须通过。

`node scripts/context-restore-smoke.mjs` 使用 renderer CDP9351/main inspector9352、OS临时数据库、本地SSE和3次真实退出/启动；保留32.5K/200K与时间戳、换模型、分支、临时旧形状迁移、中英文日夜详情。只基准请求1次，其他操作不发模型请求；调试器先断开再等待退出，不能把 inspector 等待误报为产品退出失败。不得改用户DB。与其他UI smoke顺序执行。

专项 `node scripts/conversation-actions-smoke.mjs` 使用 renderer CDP 9349、main inspector 9350，独立 OS 临时 profile/本地 SSE/临时技能及插件；11 组操作覆盖分支续聊、原文不变、摘要继承、手动压缩/停止/503、键盘/IME、CTX、扩展引用及中英文日夜紧凑布局。测试完成关闭自己的进程/清理自己的目录，禁止与其他 UI smoke 并发；不代表真实付费模型摘要语义认证。本轮仅更新相关手册/日志/README/交接，无三协议实质条款变化、不调整协议修订号。

全局可选备用压缩存在 `context.fallbackModel`，IPC `context:fallback-get/set`；它适用于全局、当前模型和会话覆盖的所有有效主模型。配置的全局主备不能相同，运行时与会话有效主模型相同则去重。备用从原始 prefix 和上一个已保存 checkpoint 重新分段，不接收主模型失败尝试的半摘要。切换发布 context.notice 并写入同一活动，成功记录模型及主失败，双失败记录两者；未配置备用保持原有行为。配置均 app_settings，旧配置缺 fallback 即 null，无 schema 迁移。

压缩专项 `node scripts/compaction-smoke.mjs` 使用 renderer CDP 9343/main inspector 9348、独立 OS 临时 profile、本地 Responses SSE 和三个模型 ID。真实 UI 保存全局/会话模型，模拟 provider 用量达到阈值，验证空闲等待下一轮、界面 reload 恢复提示、工具循环自动继续、停止与 503 重试，保留原始消息。跨协议和跨供应商使用真实请求构建/流解析加 fetch 夹具的单元测试，不算真实外部供应商验收。与其他 UI smoke 顺序执行。文本附件最多前 120,000 字符并标注截断；二进制只含元数据。分段总量上限超出时明确失败，不能写成无限上下文。

专项：`node scripts/approval-smoke.mjs`，renderer CDP 9342、main inspector 9347，独立临时 profile/项目和本地 SSE。仅在这个调试进程中延迟审批回执、修改临时轨迹时间并拦截更新请求；无生产调试后门，不改用户数据库、不用真实模型Key。与其他 UI smoke 顺序执行。未重新验收 NSIS、真实付费供应商或 BrowserDo/Embiody。

审批恢复专项 `node scripts/approval-recovery-smoke.mjs` 使用renderer CDP9359/main inspector9360、OS临时profile与本地SSE；仅测试调试进程丢弃question/approval事件、延迟或拒绝审批IPC。6组覆盖漏事件轮询恢复、连续提问、切换会话、失败按钮恢复、紧凑长草稿、八秒延迟（五秒恢复控件）、迟到旧回执、英文日间重载与拒绝阻止写入。可用`--only=question|approval|rejected|visibility|slow|reload`定位，勿加入生产后门，与其他UI smoke顺序执行。详见1.2.4报告。

主动提问专项`node scripts/agent-questions-smoke.mjs`使用renderer CDP9361/main inspector9362、OS临时profile及本地三协议SSE，9组共18次聊天请求，覆盖工具schema/提示、暂停/续跑、四选项+Other、radio键盘、多选取消选择+Other、三题回看、legacy自由文本、无效第五项纠正、提交失败恢复、中文夜间/英文日间1040×680、Plan、重载停止和Ctrl+Enter。UI smoke按顺序运行，不与其他Electron验收抢焦点。

ask_user对外参数为`questions:[{id,header,question,multi_select,options:[{label,description}]}]`，最多3题每题4选项，Other客户端提供；旧`{question,header,options}`继续规范化。QuestionRequest保留旧首题字段，新增可选questions/multiSelect；QuestionAnswer既接受旧answer文本，也接受answers数组`{id,selectedOptions,otherText}`，统一在broker校验全部题、单选数量、选项所属、唯一性和12000字自填。无效回答不消费pending；60秒已答ID幂等仅防迟到回执，不能影响下一题。问题和结构化结果保留现有工具历史，无新增DB字段。未提交草稿是组件内临时态，翻页保留，提交错误保留；重载/切换恢复的是pending，不保证未提交选择持久化。

保留设置 `sessions.retentionDays` 默认 `null`（永不删除），范围 1–36500 天；`touchSession` 只在打开/恢复时刷新日期，普通 `updateSession` 不再刷新。SessionRetentionService 在同意协议后启动，30 秒后首次、每小时检查。归档、当前打开、准备/运行/审批中、关联已启用计划任务以及有受保护子会话的父会话不清理。归档隐藏父子并暂停计划任务，恢复不自动启用计划任务；会话元数据修改不依赖供应商仍有效。删除走 ChatService，先停止并等待、递归删除子会话、清理应用快照，再删除 DB 和通知界面；快照清理失败保留该会话以便重试，不删项目或脏 worktree。退出等待清理完成，清理失败记录错误而不阻塞其他服务的关闭。本地 API 归档也走 SessionService 并检查活跃子任务。

服务协议第 2 节已说明三项勾选和确认表示完整阅读、理解、接受并遵守，用户自主使用/授权产生的责任在法律允许范围内由用户承担，不转给开发者、创作者或新哲文院算法社。依法不得免除的责任和用户法定权利仍保留。不要改成绝对免责或宣称勾选五秒等于证明已经理解。

协议重大更新同步中英文、内置手册及 `POLICY_VERSION`，不能靠提高应用版本替代协议重新同意。最终解释权表述保留法定权利边界。源代码开源许可须用户明确选择，第三方许可和 NOTICE 继续保留。

### 2026-11-05 / 1.2.5 本地日志、最近会话与 CTX 补充

用户要求记录运行中的异常并可导出，同目录默认显示最近使用三条会话，修复压缩后 CTX 数字不刷新；版本仍1.2.5，不生成NSIS、不更换图标、不动用户数据。

新增 `main/diagnostics/runtime-log.ts`、`shared/runtime-log.ts` 和 `RuntimeLogSettings.tsx`。`index.ts` 在初始化服务前绑定 `<userData>/logs`；IPC `runtime-log:status/export/report` 对应状态、用户选路径JSON导出和受限renderer错误上报。保留原IPC来源验证和consent门槛；仅错误上报可在首次同意前调用，不暴露日志读取/任意路径写入API。导出使用系统保存文件选择器，业务页仍沿用应用主题；拒绝导出覆盖活动日志目录。

日志异步串行写JSONL，单文件2MiB、五文件总计约10MiB，按条目时间最多30天，启动/使用时及每小时维护；不是独立后台守护服务。队列最多512条，突发省略数量记到随后写入项；单项错误详情16000字符并明确截断。主进程致命异常同步写最旧轮换槽，避免退出前异步丢失；普通退出等待flush。写日志失败不替代原业务错误，设置页显示记录失败。导出与轮换串行，JSON按时间排序，包含版本/平台/时间/相关ID/来源，不复制聊天、附件或源文件。

接入范围包括模型流/网络、供应商列表和连接测试、审批与压缩的每个主备尝试/无效裁决、运行失败/工具失败/活动失败、MCP诊断、更新、依赖状态/安装、技能市场失败回退、本地API异常、通知、main console/未处理异常及renderer console/error/promise/process。后续新增吞掉异常的回退路径必须显式record，不仅依靠IPC最终throw。SecretStore保存/解密时将凭据及嵌套敏感配置字符串注册到进程内脱敏集合；通用密钥、鉴权、Cookie、URL凭据/查询和已识别的模型输入字段脱敏/省略，原始日志与导出均处理。任意第三方自由文本不保证完整匿名化，分享前仍检查；无自动上传/Supabase报告功能。不要把本地日志打包或提交仓库。

`lib/recent-sessions.ts` 用最后打开/更新/创建时间的最大值选三条；SessionSidebar每组另存showAll状态，不复用文件夹整体展开。展开全部保留pin和父子排序，搜索直接覆盖全部未归档记录。打开会话IPC发送更新后的lastOpenedAt，旧会话进入近期三条；touchSession仍不改变updatedAt及自动清理的原有语义。其他回归脚本需要全部会话时明确点击展开全部，不应还断言默认全铺开。

CTX根因之一是manual把provider计数与本地估算差额全部当固定开销，摘要后仍带回大数。ContextCompactionService新增 `context.basis.<sessionId>`（模型身份、固定prompt/tool成本和估算比例）；没有旧basis时用当前有效历史比例回退，不把整个差额永久加回。成功压缩清旧observation、立即发布/保存有效摘要上下文计数；observation保存checkpointId并验证匹配，checkpoint状态的snapshot估算版本更新。实际请求继续provider校准。remove/rewind清basis，无DB schema迁移，无原始消息删除。不要宣称跨模型精确tokenizer或保证任何固定压缩比例。

新增 `node scripts/runtime-logs-recency-smoke.mjs`，renderer9365/main9366、独立OS临时profile/项目及本地SSE。6组覆盖最近三条/展开/再次收起/搜索/打开旧会话/文件夹关闭保持、真实手动压缩85,000→38,651与UI/reload、真实IPC导出26条夹具日志（包括主备审批/无效裁决、主备摘要503、provider503、renderer错误）、脱敏及中英文日夜1040×680、真实退出重启保留。只在测试进程注入失败和保存文件选择结果，不改生产API权限。与其他UI smoke串行。

本次全量279通过/8环境跳过，52文件通过/2跳过；Biome166文件、两套TS、生产构建和22资源打包预检通过。真实压缩专项9组/12摘要+18聊天请求、CTX恢复6组/3次启动且仅1模型请求、菜单/首次引导8组、会话操作11组通过。具体测试过程和边界见VALIDATION_1.2.5；未调用真实付费模型、BrowserDo/Embiody、未生成NSIS。隐私政策中英文补充本地日志保留/主动导出，手册/更新日志/README同步；服务/免责正文未涉及不改，政策修订号仍2026-11-04.3，无新云端收集。

### 2026-11-05 / 1.2.5 后台审批通知补充

新增 `main/desktop/approval-notifications.ts`，作为CompletionNotifications的可选协作者接入；全局 `Notification.handleActivation` 仍只有CompletionNotifications注册一个回调，先路由审批action/click，其他reply继续走现有完成通知。不要另注册回调覆盖旧回复逻辑。ApprovalNotifications监听真实broker快照而非renderer面板，审批状态更新和窗口焦点/最小化/托盘/选中会话变化时同步；当前前台显示的会话不额外弹窗，其他会话可提醒。reviewing不弹，失败转manual再提醒。按请求ID去重，不在轮询中反复弹；前台已处理/取消/停止/移除/转自动审核时清toast及路由。

每条Windows通知使用随机16hex tag和mingshen-approvals group，两个原生action为批准（allow_once）与拒绝（deny+简短feedback），正文点击只打开原会话。回调重新检查broker请求ID、runId、sessionId、toolCallId和review状态，消费路由后调用ChatService.decideApproval；不授予allow_session、full_access或改变隔离/规则。Windows全局activation和实例action可能各发一次，路由先消费防重复。main调用前保留consent检查；无待处理请求/重启后旧tag均无效，通知不能恢复任务。审批路由仅内存，不复制Key/命令/审批参数到数据库；系统通知只含限长标题/工具名/summary，用runtime脱敏，不放detail/reviewInput。用户仍应在软件面板核对完整内容；Windows同账户消息激活不是抵御已失陷OS的独立安全边界。

新增可选通知设置 `approvalEnabled` 默认true，旧profile/旧API缺字段兼容；关闭总native开关同样关闭审批，单独关闭approval不影响完成通知。CompletionNotifications负责设置/选中/运行事件/退出转发，审批发送或决定失败记本地runtime日志并显示通知设置错误，异常不自动放行。设置外观页新增中英文checkbox，沿用主题；原生弹窗随Windows系统样式。三协议不改revision，隐私中英文补充操作摘要可进本机通知历史、关闭预览和临时路由边界，手册/日志/README同步，版本仍1.2.5。

验证：新ApprovalNotifications12项、单分发/旧设置兼容及既有完成通知/broker专项29项通过；全量292通过/8环境跳过、53文件通过/2跳过，Biome168、两套TS/生产构建/22资源预检通过。`node scripts/approval-notification-smoke.mjs` renderer9367/main9368、OS临时profile/项目、本地SSE，真实Windows历史XML及原生COM回调6组通过：托盘批准真实受保护写文件且权限不变、拒绝不落盘、停止后旧action不能决定新请求、前台inline→最小化提醒、英文/无预览/静音/独立开关/路由失效和真实设置入口。探针输出统一UTF8，按钮参数从实际XML读取（Electron生成action=0/1），不把初次测试乱码当产品中文损坏。`node scripts/notification-smoke.mjs --native`原完成通知XML/COM回复/模型续跑/角标和双语设置/内嵌手册回归通过。COM回调测试不等于人工点Windows横幅，不代表所有Windows勿扰/组织策略可显示横幅；无NSIS，无用户凭据/DB、付费模型或BrowserDo/Embiody调用。

### 2026-11-05 / 1.2.6 结构化工作台与执行协调

用户要求完成父子会话折叠、右键、真实待办、专用Agent、索引、验证、自修复、断点计划、任务树、缓存、批量审批、安全恢复和写入冲突，版本升1.2.6，只交实验版。沿用目录和存储schema6，不做安装/发布/云SQL，不改原子图标和本机用户数据。

`lib/session-navigation.ts`维护字符/二元组倒排及最多12个查询缓存，元数据不变复用；不全量重读聊天。Sidebar根会话计最近三条，子项默认收起且归属父路径（含独立worktree），右键复用portal菜单；展开超过100行使用分批按钮。`TaskWorkbench.tsx`在聊天上方提供可折叠计划/任务树，最大高度240px/30dvh。真实子会话状态与排队、最近轨迹支持重载恢复，点击进入原会话，无虚构DAG节点。

`SessionWorkbenchService`、`shared/workbench.ts`与workbench:get/plan-update/resume IPC通过app_settings的`workbench.plan.*`、`workbench.checkpoint.*`、`workbench.queued.*`持久化。todos与元数据savepoint原子提交，200步上限、ID/依赖/循环/状态/版本校验；模型请求前记录计划版本，用户期间修改拒绝晚到覆盖。断点在模型将步骤标记in_progress后、下一工具前暂停；UI暂停停止任务；完整聊天fork复制计划，删除清状态，重写清恢复点。中断保留已确认工具边界与pending/executing不确定调用，续跑先修复孤立tool_result并明确要求核实，不自动重放外部副作用、不保证exactly-once。

`shared/builtin-agents.ts`新增Code Review/Review Worker、Operations/Operations Worker、Inspiration、Brainstorm，合计十个内置。仅补缺失ID，保留已有配置。每个有提示/allowlist/权限，专用主Agent只可委派明确允许的只读worker，提示/工具暴露/执行层均校验，避免通过general间接突破限制。Operations命令及修改即使完全访问也manualOnly，forceApproval不复用/留下临时会话授权。全部enabled自建及内置可直接选，说明区独立滚动。

`CodeIndexService`加载仅随应用分发的TypeScript解析器（不从工作区cwd加载代码）；AST符号/签名/位置、相对导入边，非完整跨语言调用图。fingerprint/hash增量重用，删除失效，同scope串行刷新，内存六工作区，`code.index.<hash>`本地快照；单文件500K字符、2000代码文件、30000符号、深度16，宿主4000目录项/隔离2000目录项上限。受保护模式仍批准workspace读取并走native/Docker，无host回退；其他语言使用已有LSP/搜索，不宣称通用精确图谱。新增typescript.js资源预检，23项必需资源。

`ToolResultCache`最多128条/100K字符，读缓存仍先批准和真实隔离读哈希；重复返回内容引用，refresh:true强制全文，scope含session/run/摘要epoch。仅严格字面runtime --version探针15秒可跳执行；测试/构建/安装及任意命令不缓存，写入清缓存。`PermissionStore`同类授权限同会话和workspace读/写分类或简单字面命令前缀+cwd，当前pending同步放行；不改模式，不跨项目/会话，重启清，人工策略/Hook/危险操作排除。

`FileLockService`对规范化实际路径持有run级文件lease，命令用临时workspace目录lease。冲突进入QuestionBroker人工选择，不交自动审批；转交先停止等待旧任务，返回未执行、重读重算后重试，子任务不得停止父任务夺权。失败/拒绝释放新lease，任务finalization后释放全部；命令停止/超时等待进程树退出及Docker清理，不提前释放锁。不是OS强制锁，第三方MCP、custom host tools和外部编辑器不受协调；宿主Formatter/LSP临时目录lease且尊重profile。

完成代码变更/项目命令后显式验证，工具通道发现/读取配置/执行并持久化，真实失败最多三轮反馈。优先根`mingshen.verify.json`声明1–6条命令，否则package脚本test/lint/typecheck并识别包管理器；无package时Rust/Go/Python默认检查。单命令120秒，缺配置/读取拒绝/JSON错误/缺依赖不能声称通过；普通txt/文档不触发。配置可执行项目代码，仍受profile、审批、致命规则和隔离限制。手册有示例及边界。

验证：`pnpm.cmd test`314通过/8环境跳过、59文件通过/2跳过，Biome182、两TS、main/preload/renderer生产构建、audit --prod无已知漏洞，14打包/图标测试及用户入口--check23资源通过。`v126-workbench-smoke.mjs`renderer9369/main9370、独立OS临时profile/项目+本地ResponsesSSE，13组33请求，含十Agent+自建、真实计划编辑/冲突、native隔离索引、缓存/批量、只读审查父派4worker上限2、实际测试失败→修正→三检查通过、断点/转交/重启安全续跑、105会话分批与搜索、两语言主题和10文档。Agent选择9组、审批恢复6组、会话命令11组、滚动19项、桌面21项通过；桌面只读更新RPC服务器1.2.5、本地1.2.6为current。另跑native-sandbox-test真实2项及security-path-smoke的junction/路径/Git元数据拒绝、哨兵不变通过。不得与其他UI smoke并发抢焦点。没有NSIS/解包构建、真实付费模型或BrowserDo/Embiody调用，不保证所有供应商/系统组合零缺陷。

三协议适用版本、手册、日志、SDK/命令/发布SQL模板等同步1.2.6；隐私补充本地计划/索引/缓存，POLICY_VERSION仍2026-11-04.3，无新自动云收集。实验源码已build，入口仍`.\run-experimental.cmd`。历史验证和未完成边界继续保留，不用新版本覆盖历史证据。

### 2026-11-05 / 1.2.6 能力覆盖补充

用户要求补齐上一轮审计的功能缺口，仍为1.2.6实验版，不生成安装包。以下覆盖上述早期1.2.6的实现限制，不改写其历史验证结果。

- `multilanguage-parser.ts`使用随包ast-grep N-API/tree-sitter grammar，和TypeScript编译器一起支持JS/TS、Python、Go、Rust、Java、C/C++、C#定义/引用/调用者/被调用者及导入证据。语法候选不是全语言精确语义解析。默认代码文件10000/深度32，可调至20000/64；文件500K字符、符号30000和目录项25000仍有保护。旧索引缺references时重建，不从项目加载解析器。
- `@ast-grep/napi`及七个grammar是生产依赖；grammar包自带Windows-X64预编译`parser.so`，pnpm allowBuilds=false不运行其下载/编译脚本。`electron-builder.yml`解包`node_modules/@ast-grep/**/*`；`check-package.cjs`源预检及afterPack检查Windows绑定与七个parser。React Virtual 3.13.12提供长列表虚拟化，renderer必须dedupe React/React DOM，否则已复现重复React导致白屏。
- schema7追加FTS5 trigram标题索引、复合索引、insert/update/delete变更日志和清理trigger；已有会话/消息/配置/密文保留。`sessionPage/Delta/Groups/Get` IPC实现游标分页、已加载ID增量同步。实际renderer使用paged bootstrap，不重读全部聊天；兼容默认bootstrap仍保留用于现有API/测试。只读选中项目的Agent文件按需同步。父级补齐、子项分页、归档加载与删除选中恢复不能退回全列表假设。
- 项目计划库`workbench.library.*`独立保存，同路径跨会话绑定，默认保留完成状态/进行中转pending，可显式全部重置。删除源会话不删计划库。新增四个workbench plan IPC与`TaskWorkbench`第三tab；`begin_plan_step`在执行层要求先选可执行步骤并检查依赖/断点。
- `ExecutionSafetyService`持久`workbench.ledger.*`确认callID/参数SHA256，保存历史结果引用而不重复正文；恢复只防直接重放已有指纹，正常任务中不误去重刻意重复。`workbench.recovery.*`阻断不确定副作用，重试/重启继续保持；真实成功读取ID+`resolve_interrupted`的人工QuestionBroker确认才解锁。改写历史清session恢复/ledger；独立工作区不确定扩展屏障保留至核实。
- 写入lease覆盖内置编辑/命令、可写MCP、自定义工具元数据/执行及插件Hook；转交停止并等待原任务，拒绝停止祖先，当前操作不执行，先新读取/目录检查再试。内置文件observe hash检测外部编辑，询问重读或停止，不能覆盖旧内容。MCP取消发送协议通知/中断HTTP；结果不确定时保存`workbench.writerBarrier.<workspacehash>`，同工作区新写入暂阻，真实检查并人工确认后解除。外部MCP可忽略取消，先确认服务端已停止；这不是OS锁/远程exactly-once保证。
- 自定义工具元数据和执行进入受管理Worker，取消等待terminate；运行时文件加UUID防并发覆盖，扫描排除runtime缓存和链接。它仍是可信完全访问宿主扩展，可另启进程/远程操作，不是安全沙箱。Hook/Formatter取消及LSP关闭等待进程退出；Docker文件取消等待CLI关闭和容器清理，清理不确定时返回明确屏障标记。
- 缓存并发合并仍在每次审批之后，按session/run/摘要epoch/隔离作用域划分；简单字面PowerShell读取/list/exists通过结构化依赖校验后可缓存；写入失效。测试/构建/安装/复杂shell不缓存，不跨会话分享敏感结果。

中英文手册、日志、隐私说明、README/SECURITY/第三方清单同步；服务/免责正文未涉及不改，POLICY_VERSION仍2026-11-04.3，不新增云端收集。新验证记录续写`VALIDATION_1.2.6.md`，以其末尾实际结果为准。多Agent委派通道本轮返回`unsupported_encrypted_agent_content`未执行；工程任务在主会话完成，不算委派成功。

最新验证：62源码文件335项通过、2文件8项环境跳过；Biome189、两套TS、生产构建、依赖审计通过，用户入口--check23资源+七grammar/Windows绑定通过，14打包/图标Node测试通过。真实Electron工作台15组/41本地请求/worker并发峰值2、审批恢复6组、会话操作11组、滚动19项、桌面21项、原生隔离2项与路径哨兵通过。桌面发现“审批前停止仍被记作executing”，修为副作用实际开始回调：文件审批与哈希检查后、命令spawn前才记录；验证阶段同样区分pending/executing，未批准停止不制造恢复死锁。完整结果及未验收范围见最新报告。

收尾：Agent选择9组/8本地请求通过。动态grammar在Electron安装版需显式把`.asar/`映射至`.asar.unpacked/`供原生dlopen，不能只配置asarUnpack后仍把虚拟路径交给Rust。最终build与335测试/两TS/Biome189/预检通过；未生成安装包。Docker命令取消在CLI关闭后再清理容器，清理失败保留屏障标记，不能静默吞掉后放行写入。

### 1.2.6 滚动按钮合并补充

用户要求保留未发布1.2.6和schema7升级，将一次回底部/恢复跟随合并。ChatView仅保留一个36px向下图标按钮，aria/title中英文为“回到底部并恢复自动跟随”；点击jumpTo(...,true)，移焦聊天区，按钮隐藏，再上滑暂停。删除旧resume按钮/ref与双状态，保留历史问题jumpTo(...,false)。按钮定位聊天viewport右下侧，正文常驻112px总侧边留白，不因按钮显示重排；问题导航始终bottom64px，避免出现按钮导致标记位置跳动。QuestionNavigator在rail内有焦点时不自动滚动当前阅读项，保护Home/End选择。测试脚本先等手册开始使用按钮enabled并等遮罩关闭，再进行真实鼠标命中，不能把未关闭的引导遮罩误判成hover失败。

相关中英文手册/1.2.6日志和DESIGN已同步，三协议/POLICY_VERSION/schema无改动，不回退本地数据库升级，不接触用户DB。滚动专项19项、160段本地流式输出通过，含单按钮/鼠标与键盘恢复/随后输出跟随/再次上滑暂停/正文不遮挡和不重排；历史问题导航13组含119条历史及工作面板通过。Biome189、两套TS、生产构建、资源预检和diff空白检查通过。实验out已更新，无安装包；本次窄UI变更不将上一轮335项全量测试写成本轮重跑结果。

### 1.2.6 ZIP自动更新与永久本地迁移补充

用户要求1.2.6起确认后后台下载ZIP、校验解压自动运行安装器，1.2.7开始发布ZIP直链；仍仅交付实验版、不生成/安装正式包、不写云SQL。`update-service.ts`新增状态/取消/一次handoff/等待会话；`update-package.ts`用yauzl流式抽取唯一根目录版本匹配安装EXE，HTTPS/public/redirect<=5、ZIP SHA256/size<=2GiB、CRC32/PE、路径/链接/重复/脚本/解压比保护，安装前重哈希。`update-transport.ts`隔离内存Chromium session保留系统代理并去Cookie/鉴权；DIRECT用NodeHTTPS校验实际socket DNS，代理为用户信任的网络边界。不要改成全ZIP进内存或解压任意路径，也不以包名充当发布者签名。

下载IPC立即应答，UI事件更新真实进度；共享UpdateControls用于自建中英文日夜弹窗与About，顶栏恢复后台进度、renderer reload恢复状态。后台继续不取消，cancel/quit停止且清本次缓存；交接安装器留存供新进程打开，下次启动不自动续装。活动主/子任务及准备发送结束前不退出，ChatService.prepareForUpdate同步空闲检查并阻止新send，services.dispose/数据库关闭/日志flush成功后app.relaunch。失败不执行；Windows安全提示不绕过。

云端手动运行`supabase/migrations/0003_zip_updates.sql`，增加package_format、ZIP的package_sha256、package_size和`mingshen_get_latest_release_v2`；保留旧四字段RPC，v2 404回退。只改mingshen表、匿名只读最高一条生效版本。publish-release.sql示例1.2.7不代表当前版本升级；填ZIP HTTPS直链/哈希/字节数，不执行占位值。package-windows.cjs成功生成EXE后调用create-update-zip.cjs/.ps1，生成同名.zip/.zip.sha256/.zip.json并复制release-artifacts；已有EXE可单独执行helper。本轮只生成测试夹具ZIP，没有NSIS。

database.ts永久包含全部历史migration，按user_version顺序事务升级，保持schema7；新版本不能删旧步骤或按app版本清库。失败回滚并关闭连接，未来schema拒绝。旧schema1..6真实fixture保留会话/消息/归档/置顶/配置/同意/密文，两次启动及FTS/完整性/外键通过。不是只测试改版本字符串。

本次365源码通过/8环境跳过、64文件通过/2跳过，Biome194/两TS/生产构建/依赖审计/23资源预检/14打包图标Node测试通过；最终边界小修专项49项通过。真实update-zip-smoke7组、通用desktop21项通过，具体证据见VALIDATION_1.2.6末尾。新smoke顺序运行，使用9371/9372、临时profile，真实PowerShellZIP和公开GitHubHTTPS；编译无副作用probe替代安装器，经真实app.relaunch实际启动并确认父退出/SQLite关闭，无安装。Node inspector会持有进程，记录状态后须断开再等exit，不强杀后误报成功。三协议相关服务/隐私与手册/日志中英文、部署/许可/安全/设计已同步；免责未涉及不改、POLICY_VERSION不变。新增yauzl3.4.0生产及@types开发依赖，保留lockfile，不编辑node_modules。

### 1.2.6 README与发布公告同步

本轮仅文档/SQL材料：README在开头集中说明1.2.6的会话层级、计划/任务树、十内置Agent、跨语言索引、缓存验证、恢复冲突、单滚动按钮、ZIP更新和永久schema迁移，移除“四种默认Agent”旧描述及隐私段落中散落的功能清单。区分安装用户与源码开发依赖，不改应用代码或版本。

新增`supabase/publish-release-1.2.6.sql`，用于过渡版1.2.6的page下载发布，需手动部署0003；沿用用户提供的123pan分享页，尚未验证里面的文件为1.2.6，执行前由维护者确认或更换。含585字更新公告、幂等upsert，page时显式清空hash/size。未来1.2.7+ZIP模板仍在publish-release.sql，README/两份部署说明互相链接，不把分享网页误标ZIP。未执行云SQL、未改其他应用表、未生成安装包。已核对README本地链接/版本/SQL字段/1000字约束、diff空白及用户入口--check23资源通过；未声称本轮重跑源码/桌面或云端PostgreSQL执行。委派审查通道仍报unsupported_encrypted_agent_content，工作在主会话完成。

### 1.2.6 恢复计划与任务树输出补充

用户要求恢复点续跑继承当前计划/待办、中断任务停止转圈、主会话任务树箭头预览子输出而名称才导航，仍1.2.6并提供用户自行打包命令。`SessionWorkbenchService.persistedPlanPrompt`统一当前计划的权威说明/版本/步骤状态/依赖/断点；`ChatService.resumeSession`原会话继续，仅解除暂停，不重置完成状态，并将最新用户编辑纳入恢复消息，每轮系统提示重新读取。既有uncertainty/ledger及并发修改保护保留。

`lib/plan-status.ts`仅实际运行未暂停显示spin；其他进行中步骤展示静态已暂停/等待用户/已中断/任务失败/待继续，不修改存储状态。`TaskWorkbench`独立箭头展开，名字跳转；只调整workbench内部滚动，已完成行不显示过期活动或重复状态。工作台使用可收缩flex列/限高/裁剪，不覆盖compact composer。`SubagentOutput.tsx`懒加载最近本地输出并接受App已有liveBySession，思考和工具details/刷新/空错误状态双语，独立滚动上滑暂停跟随、底部恢复，卸载清监听/定时器。

`workbench:subagent-output`贯穿shared/preload/main，经既有可信IPC及consent限制；Repository按真实直接父子关系检查，SQL限定17条assistant/tool消息、24个part、每条12000/总48000字符，不加载完整聊天/附件/用户委派或原始工具参数，截断标记。没有schema迁移或新增云收集。中英文手册/日志、README/DESIGN同步，三协议及POLICY_VERSION不变。

实际验证：377源码测试通过/8环境跳过（66文件通过/2跳过），Biome198、两TS/生产构建、23资源预检和14打包路径/复制/图标Node测试通过。新`task-workbench-ui-smoke.mjs`用9373/9374、独立临时profile/项目+本地Responses SSE，4组8请求，两个真实worker，覆盖流式预览/主timeline不动、键盘折叠、名称跳转、完成/reload、预览刷新保持阅读、停止保存计划后退出重启/续跑及英文日间1040×680边界。完整v126-workbench最终15组41请求/worker峰值2通过，包含native索引/七grammar/真实项目测试失败→修复/断点/写入转交/恢复只写一次/105会话分页和10文档；滚动19项160段输出通过。截图已查看。

首次完整回归native索引超时，后续最终重跑真实通过；夹具误识别父参数、键盘事件缺Enter文本、折叠/分页选择器及reload composer抢焦点时序已修正，不将失败脚本算作通过。截图发现预览正文藏在滚动区下方/compact工作台越界，产品修复并新增断言。源码out已更新，可`run-experimental.cmd`，用户正式打包仍根目录`package-win.cmd`，生成1.2.6 EXE+ZIP/hash/JSON；本轮无NSIS/解包、云SQL、真实付费模型或BrowserDo/Embiody调用。委派审查仍返回unsupported_encrypted_agent_content，工作本地主会话完成；更多边界见VALIDATION_1.2.6末节。

### 2026-11-06 / 1.2.7 计划生命周期与文档附件

用户要求完成/废弃计划及时清理，相关中断任务保留并正确续跑，修复上传PDF/Word无法阅读，升级1.2.7并同步内嵌文档。沿用现有结构、原子图标、schema7和永久migration；不动用户DB、不生成安装包、不执行云SQL、不使用历史Key。

`SessionWorkbenchService.prepareTurn`在下一条用户消息清除全terminal活动计划；unfinished普通新请求标记reviewRequired，静态待确认。当前模型通过只读`review_plan`比较最新请求keep/discard并给原因；元数据保存原key，无schema变更。先判断再执行其他工具，revision guard保留用户编辑，非法action/空原因不更新；不放宽文件审批、恢复ledger或workspace屏障。旧历史todos不能复活权威空计划；显式resume在生成恢复消息前准备计划并保留最新进度。未正确判断最多三次请求后失败，可重试/编辑，不无限转圈。源码测试保留项目计划库与不确定恢复记录。

`shared/attachments.ts`统一识别可解析文件；`documents/attachment-content.ts`对上传字节直接调用内置解析器、核对25MiB/size、保留120K字符及明确截断/错误。新消息保存派生文字，旧附件请求和压缩前懒解析不改原文；cache为16个内容hash项。三协议文本fallback包含实际文字，Responses/Anthropic原生PDF仍按file配置。Office ZIP预检4000项/100MiB总/32MiB单项/加密拒绝，不执行宏/外部解析器。本阶段尚无扫描OCR和旧DOC支持，该限制已由下方同版本补充取代；不能把所有二进制都写成支持。

三协议中英文适用版本、手册/日志、README、SDK和启动/打包版本同步1.2.7；隐私说明提取文字/摘要，POLICY_VERSION仍2026-11-04.3。当前ZIP模板publish-release.sql为1.2.7，1.2.6 page SQL保留历史。update-download测试高版本fixture改998.998.998，避免应用升版让“新版本”测试无效。

最终393测试通过/8环境跳过，Biome201、两TS、build、audit、23资源和14打包/图标测试通过；真实Electron新7组15本地请求及原恢复/子输出4组8请求通过，截图已查。详细范围、脚本端口和未验收边界见VALIDATION_1.2.7。实验out已重建，run-experimental.cmd直接运行；用户自行打包仍package-win.cmd，输出1.2.7 EXE+ZIP/hash/json。无NSIS/解包、付费模型、真实账户MCP或BrowserDo调用，不宣称零Bug。

收尾`.PDF`扩展名大小写规范化修正后，相关六文件71项测试、Biome201、build和diff检查再次通过，最终out包含该修正；393项仍为此前完整回归结果。

### 2026-11-06 / 1.2.7 扫描PDF、视觉输入与旧DOC补充

用户补充扫描/手写PDF及DOC/DOCX兼容，版本继续1.2.7、schema7和协议修订2026-11-04.3不变，不新增云服务、不使用历史Key或用户DB、不生成安装包。既有计划生命周期修复保留。

- `document-worker.cjs`使用随包unpdf、`@napi-rs/canvas@1.1.0`、`tesseract.js@7.0.0`和eng/chi_sim@1.0.0语言数据；本地离线OCR只读应用语言包，无CDN或独立OCR服务。`word-extractor@1.0.4`读取真正Word97–2003 OLE `.doc`，DOCX沿用mammoth，不执行宏或外部命令。
- `pdfReadMode`按当前协议/模型选择：Responses/Anthropic配置file时原PDF；否则image模型带页码PNG；否则本地OCR。Chat Completions即使标记file也不能假装有原生PDF，使用image或OCR。混合文字/图像页面同样OCR；手写/公式优先视觉，结果不保证正确。
- 输入25MiB、文字120K字符、本地检查200页、渲染/OCR20页、图像总20MiB/长边2000px。两个并发worker，可取消排队和执行，180秒超时，停止等待terminate；worker是可信解析器的资源控制，不是OS沙箱。`doc.loadingTask.destroy()`清理PDF资源；Tesseract使用字符串`eng+chi_sim`和本地langPath，不能传code/data语言数组（已复现上游错误）。临时目录仅含语言数据，finally清理。
- cache最多16项且48MiB，成功才缓存，取消/失败可重试；不共享在途取消。提取文字/模式/页数保存在原附件，页面图像不入库，切换模型/重启按原附件重建。摘要包含提取警告及部分读取范围，不把OCR缺字解释为页面为空。
- `read_document/read_file`仍先审批，MXC/Docker通过`read_binary`读取最多25MiB再交可信解析器；不因解析失败回退未批准宿主读。Docker二进制网关已补全，保留无网络和路径/链接边界，空stdout保留真实daemon错误，非零退出拒绝结果。
- worker来自resources/documents或基于模块路径的开发资源，不从项目cwd加载。builder额外复制worker，asarUnpack包含canvas、OCR及其worker依赖；预检/afterPack检查绑定、语言和三种LSTM WASM。language/WASM缺失明确失败；保留新增生产依赖和lockfile，不修改node_modules。

新增真实光栅PDF测试夹具及上游MIT许可DOC夹具（来源/哈希见`scripts/fixtures/legacy-word-LICENSE.md`），不随应用分发。源码全量405通过/9环境跳过，Biome204/两TS/build/audit/24资源预检通过；本轮新增沙箱读取在真实MXC、Docker各一组通过。Docker起初daemon未运行，启动已有Docker Desktop29.9.2后重验成功。`document-vision-smoke.mjs`9377/9378，真实Electron8组7次本地请求验证三协议/两原生PDF/中英OCR/两Word格式、重启图像重建、OCR停止且不发请求；`v127-plan-attachments-smoke.mjs`7组15请求回归通过。`document-asar-smoke.cjs`在真实Electron使用临时ASAR及物理解包OCR依赖验证OCR/渲染/DOC，不能替代完整安装验收。UI脚本继续顺序执行。

完整`.\package-win.cmd --dir`尝试在复制`d3dcompiler_47.dll`阶段仍EPERM，保留诊断目录`%LOCALAPPDATA%\MingshenHarness\BuildCache\windows-1.2.7-L4ztzi`，未生成完整解包应用/NSIS；不得关闭防护或修改ACL绕过。README、双语手册/日志/隐私及SECURITY/第三方清单同步，服务/免责无新条款不改。视觉模型请求只做本地SSE内容验收，没有真实付费模型手写识别质量验收；语言覆盖为简体中文/英文，不能承诺任意手写/语言准确。实验入口仍`run-experimental.cmd`，先build后启动。

### 2026-11-06 / 1.2.8 连续工作区与全页面升级

本轮用户明确要求按已确认方案实施1.2.8，不再停留调研，保留原功能并全面回归，仅交付实验版。沿用Electron/React/TS/pnpm、原子图标、日夜/中英文、schema7永久迁移、POLICY_VERSION2026-11-04.3；不动用户DB，不生成解包或安装包、不执行云SQL。

新增shared/ui-preferences.ts、UiPreferences/LayoutPicker/PanelResizeHandle及受限IPC，在app_settings存ui.preferences；校验模式/尺寸/项目条目，异步保存串行，失败可见重试，读取失败不覆盖。App单48px标题栏portal、三布局/连续面板、指针键盘尺寸、窄窗互斥抽屉，保留组件身份和编辑草稿。workbench.css收敛新版外观并移除被替代的旧选择器；后续勿再追加多层互相覆盖的布局规则。

ChatView将模型/Agent/权限详情集中到输入区；计划空态隐藏/默认折叠，协作模式停靠任务树；审批突出单次/拒绝但不改变权限，聊天Home/End/Page按容器处理。WorkspacePanel增加本轮审查和命令停靠、按需恢复轨迹和100条命令批次，编辑读取防旧root/文件异步结果覆盖。设置六组/search、供应商分栏/三tabs、MCP搜索详情、Agent行、定时筛选与轨迹懒挂载、文档目录。源码安全执行规则未因UI简化放宽。

最终截图修复抽屉grid定位、MCP重叠、重复轨迹摘要和审查框；空会话follow忽略占位内容，避免品牌图标被滚出。长轨迹摘要独立details/分批，导出失败就地显示。新版smoke14组含24截图矩阵、全部16设置、10000会话P95 65.7ms/3行DOM、1000命令、8个子任务状态、草稿/编辑DOM持久和关闭动效；八状态不是八实际worker，真实工作台四worker峰值2另测。CDP像素scale不是实际系统DPI认证。

最终408源码通过/9环境跳过、Biome209/两TS/build/audit/24资源/14Node打包图标通过；原桌面焦点10/通用21/滚动19/历史13/审批恢复6/提问9/Agent选择9/会话11/压缩9/CTX6/v1258/工作台15/子输出4/计划附件7/文档8/审批通知6/ZIP7组通过，详细范围以报告为准。README、双语10内嵌文件及版本入口同步；三协议仅适用版本更新，不改条款或同意修订。设计文档和收尾审查委派各两次上游unsupported_encrypted_agent_content，主会话按降级清单完成，不算独立审查通过。

可直接run-experimental.cmd查看最终out；修改源码需先build。package-win.cmd仍供用户未来自行打包，预期产物1.2.8 EXE+ZIP/hash/json；本轮没有再追查环境DLL EPERM。正式安装/付费模型/真实账户MCP/Windows全DPI和用户可用性研究仍未验收；BrowserDo/Embiody继续免真实调用。

### 2026-11-06 / 1.2.8 打包与发布材料复核

用户要求核对清单并提供自行打包命令及发布SQL。本轮用户入口`package-win.cmd --check`通过24资源、生产依赖、文档版本及原生哈希检查；14项路径/复制/图标Node测试通过。核对builder的生产依赖、OCR/grammar解包、文档及许可映射和NSIS参数；不重新生成解包或安装包，不追查用户已确认的环境DLL问题。ZIP发布模板及两份部署说明同步1.2.8，公告符合1000字符限制；URL、ZIP哈希与字节数需用户打包上传后填写，未执行云SQL。若云端仍启用8.8.8等较高测试版本，由维护者确认停用，本轮不修改云记录。预检与脚本测试不等于正式安装/升级验收。

### 2026-11-06 / 1.2.9 模型自动重试

用户授权新增自动重试并升级1.2.9。配置在现有app_settings的`models.retry`，默认每次断连5、0–20整数，初次请求不计入；恢复有效输出后重新计数，不是整段对话/任务/流式回复的总额。shared/model-retry.ts集中约束，main验证、typed IPC/preload、运行与集成设置及搜索中英文入口完整；不迁移schema7，不动用户DB。

providers/model-request-error.ts分类临时HTTP/上游流错误、Retry-After、退避及可取消等待；streamModelTurn仅重试当前请求，逐次脱敏记录失败。ChatService.onRetry清空当轮累加器及未完成工具参数，关闭未完成文件准备活动、发送model_attempt_reset，保留已执行工具结果/检查点；主/子/定时共用，停止不再重发。认证/权限/参数/证书/策略错误不循环。未知错误保留，工具副作用不重试。ACP无法撤回chunk，提供明确分隔，不冒充已删除远端文字。

审批/压缩在主备各一个逻辑尝试内使用相同传输重试；valid DENY不改判，主备选择/凭据/隔离规则不变。45秒审核/300秒摘要片段总时限包含等待，可能先于次数耗尽；不能承诺必定跑满20次。旧文档“主备各一次”现在指逻辑尝试，传输可多次。设置0用于关闭，也用于历史failover测试隔离；新增partial-reset测试不使用私人模型。

最终443源码通过/9环境跳过，Biome213、两TS、build、24资源预检和14Node打包/图标测试通过。真实Electron新重试9组（18普通/父请求+2子请求）、工作台15组42请求/worker峰值2、审批恢复6组通过；截图已检查。详细范围见VALIDATION_1.2.9.md。新版smoke端口9385/9386，GUI测试顺序运行。Impeccable detect两设置组件无发现，无本轮独立审查委派。

双语十文档、README、版本入口及发布SQL模板同步，政策修订号仍2026-11-04.3（同供应商重复请求/额外用量澄清），schema7永久迁移不变。最终out已重建；实验入口run-experimental.cmd，自行打包package-win.cmd，预期1.2.9 EXE+ZIP/hash/json。无NSIS/解包/云SQL/私人Key，未追查已确认的DLL环境问题。尚无真实所有供应商及全安装流程保证，BrowserDo/Embiody免真实调用约定保持。

### 2026-11-06 / 1.2.9 按每次断连独立计数补充

用户澄清重连上限按每次断连计算。本轮发现原实现跨完整模型请求已独立，但同一streamModelTurn内恢复部分输出后再次断连仍累加；改为consecutiveRetries，在文字/思考/工具名称或参数取得新进展后清零，下一次断连重新1/N，退避也从1秒开始。成功完整请求天然结束本地计数，日志attempt仍保留实际请求序号便于排错；不保存全局/会话耗尽状态。

每个流通道比较已见前缀，不受token分块影响，接受更短但不同的新内容；空响应/心跳/usage/相同未完成片段不能伪装恢复而无限清零。新增可选onRecovered回调，ChatService只在有效恢复或完整结束后更新“连接已恢复”，不因任意usage事件提前报成功；中文等待标题为“正在自动尝试重连（n/N）”。只重发当前模型请求，部分内容仍丢弃，已执行工具不重放，取消/主备总超时/审批安全规则保留。

新增9项源码回归，最终全量452通过/9环境跳过（72文件通过/3跳过）、Biome213、两TS和生产构建通过；用户入口--check24资源通过。真实Electron重试专项10组/25普通父请求+2子请求通过，同一次流式回复实际经历三组1/2、2/2重连并成功；覆盖已执行工具一次、定时/子Agent恢复、取消等待、403、0禁用/上限耗尽、持久化与中英文日夜截图，已查看。专项仅临时profile/本地SSE，不接触用户DB、私人Key、云SQL或NSIS；其他工作台/审批UI旧结果不冒充本轮重跑。

README、双语手册/日志、服务/隐私的次数说明及发布SQL模板同步，版本仍1.2.9，免责未涉及不改，schema7/协议修订号2026-11-04.3不变。源码out已build；run-experimental.cmd查看实验版，正式包仍由用户package-win.cmd自行生成，未执行打包安装。

### 2026-11-06 / 1.2.9 剪贴板图片附件

用户要求截图/图片可Ctrl+V或右键粘贴到对话附件，版本保持1.2.9。ChatView只处理主输入框paste事件，clipboard-images.ts提取image File并生成唯一名称，避免相同image.png/大小被既有addFiles误去重；无图片不preventDefault，普通文字保留原生行为。复用25MiB、模型能力、移除、dataURL、send和消息持久化，不自动发送、不下载网址、不做后台监控或剪贴板历史读取。

ComposerEditMenu复用session-menu样式和Lucide，剪切/复制/粘贴/全选、选区禁用态、视口限位、方向键/Home/End/Enter/Esc和返回输入框焦点。shared/preload/main新增composer:edit-command，只接收四个原生webContents编辑命令；既有可信顶层来源/consent及前台focus检查保留，不暴露任意剪贴板读写。保持schema7、永久迁移、POLICY_VERSION2026-11-04.3、原子图标和现有主题。

最终456源码通过/9环境跳过（73文件通过/3跳过），新增4剪贴板测试；Biome216、两TS、main77/preload3/renderer2114生产构建及24资源用户入口--check通过，diff空白检查和Impeccable detect通过。clipboard-attachments-smoke.mjs用9387/9388、独立临时profile/本地SSE，真实Electron9组/1次请求通过；真实系统图片和文字粘贴、复制剪切全选/焦点/键盘、两张图实际请求与保存、移除、纯文本拦截及双语主题菜单均验证。25MiB超限用合成ClipboardEvent，不冒称实际大图系统剪贴板验证。截图已查看，GUI检查继续顺序执行。

初次全量与GUI/TS并行有既有日志/PDF两测试超时，GUI结束后完整重跑通过；没有提高超时或改安全规则。测试须await原生复制及Enter字符事件。Electron45使用异步ClipboardItem/Blob接口，旧readImage/writeImage不可用；测试备份需按类型保存Blob重建ClipboardItem，read返回对象不能直接写回。首次原剪贴板恢复失败已披露，后续最终测试备份恢复成功；不得把用户剪贴板内容存仓库。

README和双语手册/日志/隐私同步，仅澄清主动粘贴与普通附件处理，服务/免责/协议修订不改；详细证据见1.2.9报告末节。最终out已更新，可run-experimental.cmd；没有NSIS/解包、云SQL、私人Key或用户DB操作，未重跑历史全部GUI专项，不宣称所有第三方剪贴板格式或付费模型认证。

### 2026-11-06 / 1.2.9 回复与代码块复制

用户要求已完成回复和对话代码块都有复制按钮，继续1.2.9。ChatView在已保存且无工具调用的assistant文字下提供复制原始Markdown入口，不拼入思考/工具/其他消息。MarkdownLite在DOMPurify清理后包装pre/code为语言/复制顶栏，React portal挂载CopyButton，复制code.textContent；围栏/无语言/缩进块均可，行内代码不变，流式块可复制当前内容且不提供整条流式回复复制。

CopyButton使用navigator.clipboard.writeText及现有message-action，32px图标、复制中/成功勾选/失败重试、title/双语aria与visually-hidden状态；内容更新/卸载清计时并忽略迟到回执。仍使用原HTML清理和文件链接路径，无新IPC/依赖/数据库/schema/权限或云传输。README/DESIGN、双语手册/日志及本交接同步，三协议/修订号无变化不改。

456源码通过/9环境跳过（73文件通过/3跳过），Biome217、两TS、最终build main77/preload3/renderer2115及24资源--check通过。message-copy-smoke.mjs端口9389/9390，独立临时profile/本地SSE，真实5组1请求通过，含整条Markdown、四类代码块/原文字符、流式更新、失败重试、重载、键盘和双语日夜1040×680；chat-scroll-smoke19项160段回归通过，截图已查看，diff空白/detect通过。GUI顺序执行，无用户DB/私人Key/NSIS/云发布。

测试系统剪贴板需备份每个类型Blob并重建ClipboardItem后恢复；Windows LF转CRLF是正常平台行为，断言只规范此项。截图发现sr-only未定义和Copied缺译，已用既有visually-hidden并补en；修正后build/复制专项/滚动/TS/Biome重验通过，456全量为这两处纯展示修正前的运行，不虚报再次全量。最终out可从run-experimental.cmd启动，详细边界见VALIDATION_1.2.9末节，未重新验收全部历史GUI或正式安装。

### 2026-11-06 / 1.2.9 打包与发布材料复核

用户要求核对并提供自行打包命令及1.2.9 SQL。实际用户入口--check24资源/依赖/原生哈希/十文档版本通过，四个Node打包/图标文件共14项通过；核对builder NSIS x64当前用户、原子图标、生产依赖、OCR/grammar解包、文档/许可映射以及EXE→ZIP/hash/json产物。publish-release.sql公告补齐图片粘贴和回复/代码复制，保留mingshen表/v2 RPC、1.2.9幂等upsert与ZIP元数据约束；URL/hash/size由用户打包上传后填写，旧云项目未部署0003时须先手动迁移。

没有生成NSIS/解包、没有写云SQL或动用户DB，未追查用户已确认的DLL环境问题，未冒称重跑历史全量测试。命令仍根目录package-win.cmd，预计release-artifacts下1.2.9 EXE+ZIP+sha256+json。完整范围见VALIDATION_1.2.9末节；高版本8.8.8测试发布若仍生效需维护者确认停用，不能自动修改。

### 2026-11-06 / 1.2.9 工具参数与本地浏览器预览修复

用户反馈命令工具和文件读取偶发出现 `command/path undefined` 参数传递错误，并发现内嵌浏览器打开本地文件时会把路径强制补成网页协议。本轮保持版本 `1.2.9`、schema7、协议修订号和数据库不变。

- `model-stream.ts` 及 `chat-service.ts` 现在对 Anthropic、OpenAI Responses 和 Chat Completions 的完整工具参数快照、增量参数、晚到调用 ID、并行调用及冲突索引做一致归并；`tool-registry.ts` 对必填参数校验失败返回明确 `TOOL_ARGUMENTS_INVALID`，不再把缺参请求静默执行为空对象。
- 新增 `main/browser/browser-url.ts`，集中处理 HTTP/HTTPS、搜索、Windows 绝对路径、`file://` 和工作区相对路径。浏览器本地文件必须属于当前会话工作目录，并通过 `safeFilePath` 拒绝越界、Git 元数据、网络共享/设备路径和不安全协议；不存在的工作区内目标可生成预览 URL，但不会读取工作区外文件。
- `BrowserService` 从仓库按会话读取工作区，浏览器工具和地址栏统一走主进程规范化；内嵌 webview 对未获批准的本地文件导航拦截。普通网页地址行为保持原样，浏览器不再把本地路径补成 `https://`。
- 新增 `browser-url.test.ts` 覆盖网页、搜索、中文/空格路径、相对文档、`file://`、越界路径和危险协议；参数修复回归覆盖模型流、重试运行时和工具缓存。

本轮实际验证：

```text
pnpm --filter @mingshen/desktop exec vitest run \
  src/main/browser/browser-url.test.ts \
  src/main/providers/model-stream.test.ts \
  src/main/providers/model-retry.test.ts \
  src/main/chat/model-retry-runtime.test.ts \
  src/main/tools/tool-cache-index.test.ts
```

结果：5 个定向测试文件、91 项通过；完整 Vitest 以 `--no-file-parallelism --testTimeout=30000` 运行后为 74 个文件通过、3 个环境跳过、481 项通过、9 项环境跳过。并行默认模式下个别既有 750 轮工具和日志轮换测试受 Windows worker 启动/磁盘竞争超过各自 20s/5s 阈值，单独及串行重跑均通过；不是本轮功能失败。`pnpm --filter @mingshen/desktop typecheck` 通过；`pnpm build` 通过（main 78、preload 3、renderer 2115 模块）；`pnpm package:check` 通过（24 项资源、生产依赖及 1.2.9 版本检查）。本地浏览器测试使用临时工作区和文件，不访问用户数据库、真实 Key 或云端服务。未生成安装包，正式安装/升级和第三方供应商质量仍不在本轮验收范围。

## 10. 继续开发前仍需核对的缺口

- 本周期没有正式 NSIS 安装、卸载、升级迁移成功证据；不要在后续对话中误报“安装包完整验收通过”。
- 真实 Anthropic/各代理、多模态和思考参数兼容仍依赖供应商；本地 SSE 夹具不是所有网关的真实验证。
- 85% 自动上下文压缩已接通，行为与证据见上文及最新验证记录；不同网关 tokenizer、多模态估算和付费供应商摘要质量仍需实际确认。原始排队/插入等要求仍须追踪对应代码，不能仅照功能文案。
- 当前用户命令面板在 `WorkspacePanel.tsx` / `workspace-service.ts`，不是原始规划的 xterm.js + node-pty 终端。1.3.0 新增模型使用的管道命令会话，入口为 `exec_command` / `write_stdin` 与 `tools/persistent-command-service.ts`；也不支持完整 PTY/TTY 专用程序。
- 定时任务当前为应用内扫描，托盘驻留可继续；彻底退出后不能运行，不应写成已实现独立 Windows Task Scheduler 守护进程。
- LSP TypeScript 路径已真实覆盖；其他语言依赖对应服务或项目检查，ACP 是现有桥接子集，不等于所有编辑器功能认证。
- BrowserDo/Embiody 原环境失败是历史记录，用户已要求停止真实调用测试；除非收到新指令，不再把该项当必须修复的当前阻塞。
- 截图、界面静态文案和英文设置曾检查，不等于全面无障碍、视觉或所有动态第三方文案完全本地化。

## 11. 后续交接记录格式

每次涉及关键行为的工作，在本文相应位置更新事实，并按需追加简短记录：

```text
日期 / 应用版本 / 协议修订：
用户本轮目标：
修改模块和原因：
保留约束、兼容与数据迁移：
执行的命令及实际结果：
模拟 / 真实环境 / 跳过或未通过：
构建输出（如有；勿写私人密钥或会话）：
后续尚需验证与下一步：
```

不要将“计划做”“工具存在”“一次构建成功”“环境缺少凭据”统一记成“全部通过”。把证据留在仓库文档中，减少后续对话依赖聊天记忆。

## 12. 2026-11-07 / 1.2.9 受控执行链与项目记忆

用户本轮要求在不升级版本的情况下加入两项能力：对已确定的工具动作减少重复模型往返；为每个工作目录维护分层 `.harness-memory/`，主 Agent 可写、实际 Subagent 只读，并同步内嵌文档。

实际修改：

- `main/chat/tool-chain.ts` 新增 `execute_tool_chain`，2–8 步静态 schema、依赖和文字 guard；`chat-service.ts` 将其展开为真实独立工具调用，继续使用审批、隔离、写入锁、计划版本、诊断、检查点和活动记录。失败、拒绝、取消、计划变化、诊断或未知副作用会停止后续动作。它不是跨任务推理缓存，不缓存或重放副作用。
- `main/agents/project-memory-service.ts` 提供工作区 `.harness-memory` 服务：偏好、日记、索引、归档、大小/路径边界、原子写入、同进程串行、SHA-256 revision 冲突、精确去重、检索切片和已识别秘密脱敏。偏好6KiB、活跃日记50KiB、源文件256KiB、检索源合计2MiB/最多40归档；旧任务摘要完整归档，不再次调用模型语义改写。派生索引预览256KiB，预览截断不影响完整来源检索；正文内元数据式标签不会在后续写入中被误删。
- `memory_search` 只读，`memory_write` 由主会话 broker 控制；实际子会话普通文件工具拒绝记忆编辑，命令经原生 MXC/Docker 的记忆只读保护，不向子任务开放宿主自定义工具、Hook、LSP 或 stdio MCP。可写远程 MCP 不向子任务开放；第三方只读声明仍属信任边界，不能称为操作系统强制保证。
- `chat-service.ts` 在运行前只加载偏好，相关时检索日记；显式长期偏好可捕获，推断偏好先询问用户；成功主任务触发一次无工具摘要请求。摘要失败只记录活动/日志，不破坏主任务；子会话和只读 Plan 不写摘要。
- IPC/preload、项目设置记忆页、斜杠菜单、英文文案和 ChatView 状态同步，并对 session、命令、文档、内容、revision 做长度/枚举校验。记忆设置支持查看、编辑、删除、检索、开关和冲突提示。
- 新增 `project-memory-service.test.ts`、`tool-chain.test.ts`、`decision-memory-runtime.test.ts` 共23项，覆盖真实工具与模型请求计数、历史配对、预算、失败/拒绝/取消/计划变化/诊断、开关、摘要有效性、主子权限和真实提问确认。原生沙箱专项增加记忆目录只读/普通文件写入检查；junction 夹具在 EPERM 时只跳过该子断言，不将其当作本轮独立通过证据。

实际验证：

```text
最终全量：77 个文件通过、3 个环境跳过；504 项通过、9 项环境跳过（98.38秒）
TypeScript：通过
Biome：226 个文件通过
构建：main 80、preload 3、renderer 2116 模块通过
资源预检：24 项资源、生产依赖和 1.2.9 版本通过
打包/图标：四个Node测试文件、14项通过；生产依赖audit无已知漏洞
原生沙箱：启用MINGSHEN_NATIVE_E2E后2项通过，含普通写入与记忆目录只读
桌面：记忆/执行链7组，审批恢复6组，滚动19项通过
UI：中英文日夜1040×680截图已查看；两组件源码正则检测未报告问题，不是完整DOM可访问性审计
```

`scripts/project-memory-chain-smoke.mjs` 使用renderer9391/main9392、系统临时profile/项目和本地SSE，7组通过，7次普通Agent请求加3次独立日记请求。一次真实两文件读取只需两次普通模型请求（声明执行链、读取后的汇总），日记另计，不把它隐去以夸大收益。覆盖真实输入框命令、偏好复用、按需检索、推断偏好Skip、双标签草稿/外部revision冲突、关闭自动注入和摘要、重载与双语主题。UI专项顺序运行，不读用户DB/Key、不动剪贴板；只收尾自己的测试进程和临时目录。

README、SECURITY、中英文手册/更新日志/隐私政策和 `docs/VALIDATION_1.2.9.md` 已同步。服务与免责条款未涉及不改，隐私补充同一配置模型的摘要及本地记忆处理说明；schema7、政策修订号 `2026-11-04.3`、数据库迁移、图标和打包入口未改变。没有生成安装包、执行云 SQL 或使用私人凭据。

后续边界：参考上游 HarnessMM 的既定决策复用思路，自写受控静态执行链，不是论文完整复现、跨任务自动学习银行或普遍Token/延迟收益认证。Docker引擎当前未运行，本轮没有把Docker真实测试计为通过；9项环境跳过、真实付费模型摘要质量、全部第三方MCP、正式安装升级和跨进程恶意hardlink竞争仍未认证。实验版入口仍为 `run-experimental.cmd`，正式包由用户自行运行 `package-win.cmd`。

## 13. 2026-11-07 / 1.2.9 内置 Token Saver

用户要求以节省 Token、保留任务质量和用户可控为目标加入内置插件，继续 1.2.9。没有创建替代工程或改包管理器；schema7、永久迁移、协议修订号 `2026-11-04.3`、图标、审批和隔离保持。

实际入口与模块：

- `shared/token-saver.ts` 定义严格配置、默认值和报告。`main/token-saver/` 包含请求精简、原文召回、配置/报告和逐次请求用量记录，复用现有 Repository 的 `app_settings`。
- 设置 → Skills 与插件 → Token Saver 提供总开关、轮次/大小阈值、回复档位、安全精简和高级摘录；输入数值和跨字段条件先做本地中英文校验，保留草稿，定位无效字段，不发送错误配置。CTX 及设置复用统计与原文分页预览。
- 默认启用，保留最近5轮；未压缩历史达到12轮且待摘要部分至少2048估算 tokens 时复用现有主备压缩模型。seq0 摘要/诊断不算用户轮数，工具调用和结果不能拆开；85% 窗口保护仍优先，必要时可压缩更近的安全边界。失败、取消或没有缩小上下文不保存半摘要。
- 精确重复引用、JSON词法空白精简、安全YAML转换、运行时JSON精简和明显非代码任务的代码提示按需加载默认开启；安全、核心、工具、用户/项目和扩展指令保留。较早助手解释的相关性摘录、长JS/TS代码AST提纲、成功工具结果首尾摘录默认关闭，且必须提供可用的 `recall_context` 才执行这些有损摘录。
- 原始消息不修改，近期轮次、工具参数、错误、用户约束和配对受保护。`recall_context` 只查当前会话，最多200行/16000字符，支持长单行偏移和下一段；普通分支与二次分支通过本地别名映射读取自己的消息副本，源会话删除后仍可回读，不能据ID读取另一聊天。
- `streamModelTurn` 按每次实际传输尝试记录供应商已返回的用量，包括部分失败/重试；普通推理、压缩、审批、记忆摘要和标题分别累计。缺失、部分报告及失败计数分开，不虚构未报告值。最近请求估算仅比较相同提示和工具下的精简前后输入，不等于真实账单对照；摘要开销另计。
- 删除会话清用量/报告/摘要估算/分支别名；改写历史清失效报告与摘要估算，已消耗用量不退回。请求精简和回复规则下一模型请求生效，系统提示模块下一用户轮重新加载。复用现有索引、工具缓存和执行链，不缓存重放副作用。

最终验证：全量串行 Vitest 为78文件通过/3文件环境跳过、534项通过/9项环境跳过（103.03秒）；两套TypeScript、234文件Biome和生产构建（main84/preload3/renderer2215）通过。真实Electron Token Saver 6组（12次普通请求、2次摘要请求）、审批恢复6组、滚动19项/160段输出通过。用户入口`package-win.cmd --check`24资源及四个Node打包/图标测试文件14项通过，脚本语法和diff空白检查通过。桌面使用临时profile与本地SSE，未读用户DB/Key、未操作剪贴板；GUI顺序运行。中英文日夜1040×680设置/CTX和中文校验截图已查看；UI独立收尾审查对已列出的校验问题给出Ship，不是全平台可访问性认证。

测试过程边界：首次全量的4个失败是既有mock缺少新读取接口或预期未包含内置召回工具，补齐夹具且保留审批/隔离/深度断言后最终全量通过。桌面脚本补齐Windows Backspace键码，并等待下一帧焦点迁移，防止把测试输入未清空/断言过早当作产品失败；最终完整桌面专项通过。不要弱化这些断言或把失败轮次计为通过。

README、SECURITY、中英文手册/更新日志/隐私政策及1.2.9验证记录同步；服务和免责条款无实质变化不改。没有新增依赖、云端服务或完整聊天副本。源码out已重建，实验入口仍 `.\run-experimental.cmd`；不生成安装包，用户打包入口仍 `.\package-win.cmd`。真实付费模型的摘要质量、净账单收益、第三方全部兼容及正式安装升级仍未认证；不能承诺固定节省率或绝对零信息损失。

## 14. 2026-11-07 / 1.2.9 提问与修改冲突通知

用户要求 Agent 提问及多 Agent 修改冲突等待人工处理时发送 Windows 原生提醒；继续1.2.9，不生成安装包。沿用现有通知身份、图标、日夜/中英文、schema7永久迁移和政策修订号`2026-11-04.3`，保留上一轮Token Saver等未提交实现。

- 新增`main/desktop/question-notifications.ts`，由权威QuestionBroker快照驱动。后台、托盘、最小化或其他会话待处理时提醒；前台当前会话只显示应用内面板。普通问题的按钮为“查看问题”，文件冲突为“处理冲突”，只打开准确会话，不代答、不批准、不转交写入权。
- `QuestionRequest.kind`由宿主分类；文件lease、可写扩展lease和外部文件变更三条路径标记`file_conflict`，模型参数不能伪造此分类。Broker增加只读`get(id)`供激活时核验真实pending。
- 复用CompletionNotifications唯一的`Notification.handleActivation`，先审批、再提问，完成快捷回复保持。随机tag与`mingshen-questions`组仅在内存路由；激活重新核验请求/会话/run，先消费再打开，避免全局及实例重复回调。回答、取消、停止、结束和删除清路由；旧run结束不得影响新请求。
- 设置 → 外观与语言 → 任务与交互通知增加默认开启的独立`questionEnabled`开关，遵循Windows原生通知总开关、预览和声音。旧配置/旧API省略字段时保留原值；隐藏预览不显示会话标题、问题或路径。通知错误记`notifications.question`本地日志，不影响人工面板或放行操作。

最终实际验证：完整串行Vitest为79文件通过/3文件环境跳过、557项通过/9项环境跳过，102.05秒；两套TypeScript、236文件Biome及生产构建（main85/preload3/renderer2215）通过。新增18项通知测试、3项单分发/兼容回归及2项运行时分类回归，共新增23项；三条宿主冲突路径均有断言。用户入口`package-win.cmd --check`24资源和四个Node打包/图标文件14项通过，脚本语法及diff空白检查通过。

真实Electron新增`question-notification-smoke.mjs`8组/16次本地模型请求通过，renderer9395/main9396、独立系统临时profile/项目：Windows历史XML与COM激活、准确跳转、应用内回答续跑、重复/旧通知失效、前台转最小化、双Agent真实文件争用及人工转交不重放旧写入、英文/隐私/静音、独立开关与重启/旧API兼容、中英文日夜1040×680及内嵌文档版本。三张设置/冲突截图已查看；既有审批原生通知6组、完成通知原生COM快捷回复/角标、审批恢复6组回归通过，GUI均顺序运行。

测试夹具首次过早读取Electron的临时通知CLSID，随后又在入口初始化前缓存了无app属性的模块；已把模块和固定CLSID读取移至renderer/preload就绪之后，最终完整8组通过。仅修测试等待，不改通知注册身份或放宽断言。测试使用本地SSE，不读取用户DB/Key/剪贴板、不调用收费模型或云SQL，只收尾自己的进程和临时目录。COM回调不是人工点击系统横幅，不代表所有勿扰/企业策略都允许横幅显示；9项环境跳过及正式安装升级未算通过。

README、SECURITY、中英文内嵌手册/更新日志/隐私说明和本轮验证记录同步；英文开关名称与实际界面统一。服务/免责条款未涉及不改，无新依赖、云通知或数据迁移。最终实验out已重建，可从`.\run-experimental.cmd`启动；没有解包或NSIS安装包。

### 2026-11-07 / 1.2.9 打包材料再次复核

用户要求仅检查材料并给自行打包指令。本轮核对`package-win.cmd`、package脚本、builder资源映射、Windows包装脚本及ZIP产物链路；Token Saver与提问通知已在构建main中，随`out/**`入包，无新增资源遗漏。十份内嵌文档、原子图标、native哈希/许可、OCR与七grammar/Windows绑定及生产依赖预检通过；修正`THIRD_PARTY_NOTICES.md`陈旧的应用1.2.7标记为1.2.9，以及Java wrapper版本为实际0.0.7，不改许可正文。

实际用户入口`.\package-win.cmd --check`24资源通过，四个Node打包/图标测试文件14项通过，diff空白检查通过。未生成解包/NSIS、未重跑前一节557项全量或GUI、不动用户DB与云SQL。正式命令仍为根目录`.\package-win.cmd`，自动重建后生成`apps\desktop\release-artifacts\MingshenHarness-1.2.9-x64.exe`及同名ZIP/ZIP.sha256/ZIP.json。预检不等于已验收正式安装、升级或卸载。

## 15. 2026-11-07 / 1.2.9 供应商提示缓存修复

用户反馈同一 API Key 在本应用的供应商缓存命中低于20%，其他客户端高于90%。没有读取其Key或账单，不能据此断言全部差距或承诺修复后达到90%；实际源码确认了多项会使请求前缀变化的原因。保留已有Token Saver、记忆、通知等未提交修改，版本1.2.9、schema7、政策修订号、图标和打包入口不变。

- `prompts/loader.ts`保留宿主内部session/turn标识，但不把追踪UUID序列化给模型；用户/项目/扩展指令先于运行快照。`runtime.md`明确初始快照与最新宿主状态的关系，实际执行层仍核验权限与计划版本。
- 新增`chat/host-context.ts`，将计划、记忆、代码提示、权限、诊断以`context.host.<session>`按真实消息锚点追加；内容不变不新增，不能插入未完成工具配对，诊断清除有空状态。seq0虚拟消息不进入聊天UI或用户轮数，压缩保留各节最新基线，分支重映射锚点，删除/回退清理。宿主快照须与前一真实消息归为同一压缩边界，不能把相邻快照当独立工具步骤。
- `token-saver/stable-input.ts`通过源消息哈希和变换片段持久化已发表示；近期窗口移动、新问题或后来重复项不改旧前缀。重复引用指向更早保留的原文。配置、历史或摘要变化可重新建立表示；模型和工具变化本身也会影响供应商缓存。UI专用状态/思考摘要/运行摘要不参与已传输内容哈希，原始聊天未改。
- `providers/prompt-caching.ts`固定工具名称和schema对象键顺序，保留数组语义；runtime内工具、Skills、MCP、子Agent列表同样固定排序。仅精确官方OpenAI/Anthropic HTTPS `/v1`源添加稳定会话键/默认短期cache标记，未知兼容网关不加未确认支持的字段；不要求延长保留期。
- `extractUsage`和逐次传输统计保留OpenAI两协议、Anthropic及DeepSeek兼容字段的缓存读/写；Anthropic输入还原为未缓存+读取+写入，OpenAI完整输入不重复加缓存。失败/中断/重试已报告用量各记一次。UI仅用明确有效读取报告的完整输入为分母，显示覆盖范围，未报告/历史未知不计零；写入独立展示，CTX仍含完整输入。
- README、双语手册/日志/隐私说明同步；宿主快照包含曾用偏好/日记片段、计划、诊断并可随后续历史发送，冻结表示仅保存哈希和替换片段。关闭自动记忆停止新增注入，不追溯擦除已发送聊天/摘要或供应商数据；需要不带旧历史时新建聊天，删除原会话清对应本地记录。无新增云收集、生产依赖或数据库迁移。

验证与失败修复的实际证据见`docs/VALIDATION_1.2.9.md`末节。真实供应商账单、TTL、路由、付费模型与全部兼容网关尚未实测，不能把本地SSE夹具的缓存数字当作实际收益。实验版入口仍`.\run-experimental.cmd`，用户自行打包`.\package-win.cmd`；本轮不生成安装包、不执行云SQL、不动用户数据。

最终完整串行Vitest83文件通过/3跳过、605项通过/9环境跳过（113.77秒）；两TS、243文件Biome、生产构建main88/preload3/renderer2215通过。真实Electron Token Saver8组（13普通+2摘要请求）、压缩9组（18普通+12摘要）及审批恢复6组通过；中英文日夜1040×680缓存汇总/明细和CTX截图已查看，UI源码检测无发现。用户入口预检24资源、四个Node打包/图标文件14项通过，未生成安装包。首次压缩专项暴露并修复真实宿主快照边界问题；随后旧503夹具与默认重试等待不匹配，专项显式关闭传输重试以隔离压缩主备，产品默认仍5次；最终完整专项通过，不将失败尝试计为通过。

## 16. 2026-11-07 / 1.2.9 缓存能力配置、压缩前缀复用与诊断

用户授权按成熟Harness的提示缓存方法继续优化。本节是在第15节稳定前缀修复基础上的补充，保留既有修改、版本1.2.9、schema7永久迁移、政策修订号`2026-11-04.3`、图标及权限边界，不生成安装包。

- `shared/prompt-caching.ts`和`ProviderCacheSettings.tsx`增加供应商提示缓存配置，入口为设置 → 供应商与模型 → 供应商详情。`auto/off/openai/anthropic_auto/anthropic_breakpoints`及5分钟/1小时保留通过现有IPC严格校验，存于`providers.promptCaching.<providerId>`；删除供应商清理配置，保存从下次运行生效。自动模式仅识别精确官方HTTPS `/v1`源；未知网关默认不附加专用字段，用户确认兼容后才手动启用。OpenAI使用稳定的不透明会话键；Anthropic静态工具/系统边界与消息边界共用最多4处预算，保留调用方已有标记。一小时保留为可选项并说明缓存写入可能更贵。
- `chat/compaction-request-cache.ts`在主Agent实际请求准备后仅于内存保留可复用的纯文字请求，最多8会话、序列化合计2MiB，不等于整个进程堆上限。不保留API Key、信号或回调，所有附件（包括已提取文字的文档）均走原摘要路径。源消息哈希、模型/配置/工具/权限/扩展等需匹配；同模型安全边界追加摘要指令并保留原system/tools/history，显式`tool_choice:none`且拒绝返回工具调用，不进入执行器。
- 摘要尾部附原始消息索引以维持`recall_context`可用；seq0宿主消息不伪造真实ID。仅明确的HTTP400/422工具选择或思考参数兼容错误会同模型降级一次到原分段摘要；取消、认证、工具调用或完整性错误不因此重试。独立/备用压缩模型、重启、附件、大小或上下文预算不符继续原路径。每次传输开销分别记录，失败不替换有效摘要，删除/回退清内存快照。
- `providers/cache-diagnostics.ts`在每次实际fetch前对最终请求生成分块指纹，按会话和agent/compaction/approval/memory/title用途比较供应商、模型、端点、凭据、工具、系统与历史；区分追加、改写、截短、重启和比较上限。使用进程随机HMAC密钥，仅存有界摘要与安全说明，不持久化密钥或原始请求。超过2048个比较块的尾部也有摘要，不能在截断范围外误报完整前缀相同。缓存配置/生成设置单独说明，不把结构相同当作TTL、路由或实际命中证明。
- CTX与Token Saver复用“缓存前缀诊断”披露原因和缓存读写统计；缺失读取仍为未知、明确0保留为0。README、SECURITY、双语手册/更新日志/隐私说明已同步；服务和免责条款未涉及不改，没有新生产依赖或云接收方。

最终实际验证：

```text
完整串行Vitest：87文件通过、3文件环境跳过；667项通过、9项环境跳过（117.00秒）
TypeScript：Node/Web两套通过；Biome：252文件通过
生产构建：main91 / preload3 / renderer2217模块通过，实验out已更新
新增provider-cache桌面专项：8组、11次普通本地请求通过
Token Saver桌面专项：8组、13次普通+2次摘要请求通过
压缩桌面专项：9组、18次普通+12次摘要请求通过
审批恢复桌面专项：6组、24次普通本地轮次通过
用户入口预检：24资源/生产依赖/1.2.9版本通过；四个Node打包/图标文件14项通过
```

首次全量与构建并行时，既有750轮工具预算测试超过自身20秒时限；未放宽断言或修改该时限，停止构建争用后独立重跑完整套件得到上述667项通过。新增附件测试先修正夹具的必填ID/大小字段，再通过定向及最终全量。最终只读复核未发现阻断问题，确认取消/清理、消息索引、工具禁用、兼容降级与逐次用量边界。

真实Electron脚本顺序执行，使用独立系统临时profile/项目和本地SSE。新`provider-cache-smoke.mjs`使用renderer9397/main9398，覆盖未知网关、OpenAI两协议稳定键、Anthropic两种方式/1小时/4断点、无效IPC、焦点、四种语言主题、真实重启和删除清理；其他脚本沿用各自端口。中文/英文日夜1040×680供应商配置、诊断和CTX截图已查看，无横向越界；源码检测无发现，不冒称完整无障碍验收。没有读取用户DB/Key/剪贴板、调用付费供应商或执行云SQL。

实验入口仍为`.\run-experimental.cmd`，用户自行打包仍为`.\package-win.cmd`。没有生成解包或NSIS；真实供应商命中率、计费、TTL、路由、摘要语义质量、全部网关兼容和正式安装升级未被本地夹具认证。不得把夹具90%或结构稳定性写成真实90%命中承诺。

## 17. 2026-11-07 / 1.2.9 独立低价压缩模型与供应商模型体系

用户要求配置其他低价模型压缩时尽量保留主Agent缓存前缀，并在创建/编辑供应商时选择OpenAI或Claude缓存体系。继续保留全部既有修改、1.2.9、schema7永久迁移、政策修订号`2026-11-04.3`、图标和审批/隔离，不生成安装包。

- `chat/compaction-summary-segments.ts`定义可选摘要分段。独立provider/model压缩优先只总结新原始前缀，旧摘要作参考且原文/顺序/标识不变，追加新段。`checkpoint.summary`仍保存完整合并文字以兼容旧记录；有效`segments`经上限、ID及合并内容验证，损坏元数据回退完整旧摘要而不隐藏内容。重启和fork保留，回退/删除沿用原清理。
- 上限8段，原文摘要预算取主模型窗口12%与8192估算tokens的较小值；追加前预留配置输出和256余量，压缩模型窗口也须足够。段数/预算不足或需重新脱敏时合并新基线；返回后再次检查预算，网关不遵守输出限制不能无限追加。无效、超长、非缩小结果和取消保留最近完整检查点及原始消息；备用模型从原始前缀和完整旧摘要重做。最新进度替代旧进度，原用户约束及宿主执行核验保留。主会话和压缩模型缓存不共享，替换原始尾部及重建基线仍会改变相应前缀。
- `token-saver/stable-input.ts`改为保留源ID/哈希匹配的最长连续前缀，从首次失配后重建，不能跨过变化复用后续条目。修复未获得供应商校准时反复以旧used/currentEstimate缩放，导致多次手动压缩CTX逐次趋小的真实缺陷；仍保留有效供应商EstimateBasis。
- `shared/prompt-caching.ts`增加可选`modelFamily:auto/openai/claude/other`，不为旧配置强加新默认字段。`ProviderCreateInput`可带配置，创建前严格校验，沿用本地provider设置和删除清理；不改schema。`ProviderCacheFields`共用于新建/编辑，模型体系选择会重置为自动/5分钟，仍支持显式模式、1小时和关闭参数。
- 自动模式只有确认的OpenAI体系+OpenAI协议、Claude体系+Anthropic协议才对网关发送对应参数；未选择时仍只识别精确官方源，其他/混合或协议不匹配不自动附加原生参数。体系不转换协议、不切换模型；混合模型建议拆分provider。Claude有效seq0摘要前缀可占用一个显式边界，与工具、系统、自动/尾部标记共用最多4处预算；不把普通用户伪装摘要文本当宿主摘要。

已完成真实Electron桌面专项：provider-cache 10组/16次普通本地请求，compaction 10组/21次普通+13次摘要，Token Saver 8组/13次普通+2次摘要，approval-recovery 6组/24次普通轮次；全部顺序运行，独立临时profile/本地SSE，无用户DB/私人Key/剪贴板/付费服务。包括新建OpenAI/Claude体系、编辑/协议不匹配、输入焦点、中英文日夜、真实重启，以及连续自定义压缩后主模型首段实际wire内容不变。截图生成及DOM横向边界检查通过；本轮图像查看工具未返回像素内容，不把截图存在冒充人工视觉验收。

README、SECURITY、中英文手册/更新日志/隐私说明同步，服务和免责条款无实质变化不改。新增源码、最终全量和打包材料验证以`docs/VALIDATION_1.2.9.md`本轮末节为准。实验out已按新功能构建；真实计费、命中率、摘要语义质量、全部网关及正式安装升级仍未认证，不承诺90%命中。

最终实际验证：完整串行Vitest88文件通过/3文件环境跳过、688项通过/9项环境跳过（133.31秒）；Node/Web TypeScript、254文件Biome及main92/preload3/renderer2217构建通过。用户入口`package-win.cmd --check`24资源和四个Node打包/图标文件14项通过，脚本语法及diff空白检查通过。第一次完整686项通过后补了两条实际Claude序列化测试，再跑完整套件得到上述688项；测试脚本状态选择器超时和一次夹具格式检查已修复并完整重跑，不计失败轮次为通过。没有付费请求、云SQL、解包或正式安装包；启动仍`.\run-experimental.cmd`，用户打包仍`.\package-win.cmd`。

## 18. 2026-11-07 / 1.2.9 TencentDB 本地记忆与工具错误修复

用户要求项目创建时只选原生 Memory 或 TencentDB Agent Memory 的一种，仅内置腾讯项目的记忆算法，不接入其业务适配；随后分析用户提供的日志，修复命令/文件红错并做全量检查。版本继续1.2.9、schema7和永久迁移、POLICY_VERSION `2026-11-04.3`、原子图标及现有权限保护不变，保留全部既有未提交修改。不读取或修改正常用户DB/Key/剪贴板，不执行云SQL、不生成解包或安装包。

- `agents/project-memory-config.ts`统一规范化路径、固定选择和目录冲突检查；SessionService、ChatService、IPC/preload与新建窗口共用。已有项目保留原生选择；新会话、同目录快捷创建、聊天fork、实际子任务和关联worktree继承。缺失父会话明确拒绝；两种目录共存或反向目录与固定后端冲突时拒绝，不删除、迁移或静默回退。workspace变更先检查父及全部后代忙碌状态，并在任何会话/归档/上下文修改前完成配置提交；fork先固定来源项目后端，不复制记忆数据。
- `agents/tencent-memory-service.ts`加载随包的本地L1预设：提取、质量筛选、冲突去重、记录写入和SQLite全文检索。上游固定v2.0.3 / `084bed45cad6bb7f877455082cee82835d65671a`，原始25个模块、完整MIT及SHA-256保留在`third_party/tencentdb-agent-memory/`。运行资源在`resources/tencentdb-memory/`，构建脚本校验原文后生成18个资源/13个JS模块，打包同时校验运行时哈希、ESM闭包和业务提示排除。
- 运行使用通用`promptMode:"chat"`；不分发腾讯工作/团队提示、OpenClaw、云/团队服务、遥测、embedding或产品存储回退。SQLite仅内存重建，权威数据为`.harness-tencent-memory/records.jsonl`，上限2000条/2MiB，无另一个持久数据库、L0原始对话或完整L0–L3流水线。旧实验`work_*`记录读为episodic并在保存时规范化，不丢文本；不要声称旧`"work"`值曾实际开启腾讯业务提示，上游只识别chat/code。
- 自动提取只允许episodic；确认过的persona/instruction偏好完全排除自动去重可变索引，保存时原样保留。宿主严格核验提取类型、去重ID/动作/目标/重复目标/合并字段，错误或取消保留旧快照；总计30秒辅助预算，记入memory用量，不影响已成功主任务。原子写入、revision校验和外部修改保护覆盖手动编辑与自动维护。两tab保留独立草稿，仅在另一tab磁盘未变时采用共享快照的新revision。
- 实际child命令走只读workspace，Docker主挂载加readonly，普通修改使用受管文件工具，记忆目录由broker管理。真实MXC探针已确认：只对不存在目录设置read rule不足以阻止mkdir，因此不能据此恢复可写child shell。最终只读复核又发现General/full_access/host child可经继承插件的Hook绕过；`runPluginHooks`现从统一入口拒绝所有实际child事件，新增回归保留root Hook行为。提示与双语文档说明构建/安装等写磁盘命令由父会话执行。
- SSE完整工具参数快照与增量统一归并；done之后迟到delta不破坏最终JSON，正式final仍可校正。Responses先到的无index参数按item_id暂存，元数据到达后回放，孤儿参数拒绝。缺参返回`TOOL_ARGUMENTS_INVALID`，不执行空参数。list/search支持单文件目标；ToolRegistry与WorkspaceService识别UTF-8 BOM及UTF-16 LE/BE，保留真实二进制/大小限制，宿主修改用原始字节hash检测外部变化并写回UTF-8。
- PowerShell使用系统绝对路径、UTF-8/Text输出及分块解码，保留真实退出码；WorkspaceService的spawn错误清timer，超时等待close后返回。终端exit0的stderr用普通色，非零退出仍显示错误色。CSP只增加合法内联字体所需`font-src 'self' data:`，日志省略base64 data URI。

本轮用户日志是跨11月5日至7日的455条记录（422 error/33 warn），不能当当前失败率。123条tool.result中缺参28条（path15/query8/command5），另有ENOTDIR7、二进制6及真实文件/大小/脚本/Git失败。外部429/502/503/timeout、模型列表401、过期MCP401保留诊断；不对认证/策略拒绝或工具副作用盲重试。日志有旧app.asar栈，修复源码后必须重建并退出旧实例，不能把旧进程当新out验收。

最终源码验证：完整串行Vitest94文件通过/3文件环境跳过、800项通过/9项环境跳过（147.27秒），未增加既有超时；Node/Web TypeScript、262文件Biome及main94/preload3/renderer2217生产构建通过。用户入口`package-win.cmd --check`33资源、五个Node打包/图标文件33项、生产依赖审计、62个脚本语法、28个JSON解析及diff空白检查通过。先前799项全量通过后补了child Hook回归，以上800项是补丁后的完整重跑。随后`node scripts/native-sandbox-test.mjs`启用真实原生沙箱专项，2项通过（其中1项为真实MXC综合流程），44.53秒；覆盖工作区普通写入、只读命令与记忆目录保护、外部路径/子进程/网络拒绝、文档读取、退出码、取消及缺运行时不回退。junction子断言不单独计作本次通过证据。桌面实际结果和失败夹具修正续记`docs/VALIDATION_1.2.9.md`本轮末节。

真实Electron共13个桌面专项最终通过：Tencent10组（主7/child2/memory6/native0）、原生记忆7组、重连10组、工作台15组、审批恢复6组、通用桌面21项、供应商缓存10组、Token Saver8组、压缩10组、计划/附件7组、文档视觉8组、提问/冲突原生通知8组、滚动19项/160段。均顺序执行，独立测试profile/本地SSE；Tencent重启、真实child检索/不可写、双JSON草稿/外部冲突、UTF-16与退出码/颜色均实测，六张设置/创建/终端截图已查看实际像素。旧夹具的system/宿主快照位置、辅助摘要计数和短HTTP503等待已按实际wire修正，保留强断言后完整重跑，未改产品行为来迁就脚本；失败不算通过。详细请求数及边界见验证记录。

README、SECURITY、THIRD_PARTY_NOTICES及双语内嵌手册/更新日志/隐私说明同步；服务/免责正文无实质变化不改。Docker daemon本轮不可用，仅参数/单元校验，不能写成真实Docker通过。硬崩溃可能留下`write.lock`并阻止后续写入，尚无陈旧锁自动清理/崩溃自恢复保证；不要未核实活跃writer便删除锁。9项外部环境、真实付费模型的记忆语义质量、全部网关、正式安装/升级和Windows矩阵均不在已通过范围。实验入口仍`.\run-experimental.cmd`；有out时不会自动重建，之后改源码须先`pnpm build`。

## 19. 2026-11-07 / 1.2.9 发布SQL与本地产物核对

用户自行打包后要求发布SQL。本机`release-artifacts`的1.2.9 EXE/ZIP现已更新至2026-11-07 22:16–22:17，替代上一节交付时的旧包；本轮只读核对，没有再次打包、安装或执行云SQL。`supabase/publish-release.sql`公告补齐本轮记忆、Token Saver、缓存/压缩、通知及工具修复，594字符符合1000字符上限。文件已填实际ZIP的SHA-256 `7d7ab0b0826a46acb0400a23090b88a004bbbda0a3bca13ae0a7133fe8a339f7`与290429003字节，`Get-FileHash`、文件大小和`.zip.json`一致；公开HTTPS ZIP直链仍须用户上传后填写，重新打包须重算元数据。

沿用0001/0003及`mingshen_app_releases`的幂等upsert，不改其他应用表/RPC。发布说明和元数据本地静态核对通过，不等于已执行数据库验证或正式升级验收。部署说明同步：活跃高版本仍优先；同版本1.2.9重新发布不会通知已安装1.2.9的用户，需要手动安装。版本/schema/政策修订号不变，没有付费模型请求或用户数据操作。

## 20. 2026-11-08 / 1.2.9 压缩输出预算与触顶恢复

用户提供的压缩错误显示两协议均在4096总输出时耗尽，推理分别占3935和4096 tokens；正文不足或完全没有正文。源码原有固定4096钳制确实限制压缩能力。本轮按用户最新要求取消该钳制，以当前主会话模型窗口的15%为上限；第17节的12%/8192是历史规则，已由本节取代。保留全部已有修改，应用仍1.2.9、schema7、政策修订号`2026-11-04.3`及图标/权限不变。

- `chat/compaction-summary-segments.ts`的合并摘要估算预算改为`floor(mainContextWindow * 0.15)`，不再固定8192。`context-compaction-service.ts`的每次总输出还受压缩模型配置和可用窗口限制；压缩窗口的30%用于预分配输出，为历史及滚动摘要留下输入空间，发送前按实际wire估算和256余量再次收紧。主窗口200000时最多30000，切模型同步变化；较小模型配置仍可更低。推理与正文共享生成额度，提示明确15%总上限和更小的本次正文目标。
- 仅明确的Anthropic`max_tokens`、Chat Completions`length`、Responses`incomplete_details.reason=max_output_tokens`归类为`ModelOutputLimitError`；Responses嵌套completed/incomplete形态同样核验。子类在脱敏重抛后保留，`retryable=false`，不按网络重试发送原样请求。其他incomplete、过滤、EOF和认证/策略错误不误入本次短摘要恢复。
- 每个候选压缩模型最多4次输出触顶恢复，正文目标和历史片段逐次缩小，明确通知并发送`Write a shorter summary`；同模型前缀触顶转为无工具分段和最低支持思考等级。只有成功片段才推进offset或更新滚动摘要，半截正文不传给后续请求、不保存。备用从原始待压缩前缀及完整旧摘要重做。每次片段请求的5分钟包含内部传输重试；每模型最多128次逻辑摘要请求，不宣称整次分段压缩固定5分钟完成。
- 已有摘要过大或切换到较小压缩模型时，旧摘要完整纳入待压缩输入再分片重建，不要求每次请求塞入完整旧摘要，不直接丢弃。最终检查累计摘要15%预算、实际缩小、主窗口可容纳及取消状态后，才原子替换检查点；原始消息始终保留。
- README、SECURITY、双语USER_GUIDE/CHANGELOG及内置压缩提示同步。没有新增模型、凭据、设置UI或依赖，不读取正常用户DB/Key/剪贴板，不调用付费模型、不执行云SQL。

最终实际验证：

```text
完整串行Vitest：94文件通过、3文件环境跳过；828项通过、9项环境跳过（146.51秒）
Node/Web TypeScript、262文件Biome通过
生产构建：main94 / preload3 / renderer2217模块通过，实验out已更新
真实Electron压缩专项：12组、25次普通+21次摘要请求通过
真实Electron Token Saver：8组、13次普通+2次摘要请求通过
用户入口package-win.cmd --check：33资源/生产依赖/1.2.9版本通过
五个Node打包/图标文件：33项通过；生产依赖审计无已知漏洞
脚本语法与diff空白检查通过
```

新增回归覆盖三协议200K→30K、切100K→15K、更小配置、输出触顶、成功片段后的失败offset、cached转分片、4次恢复上限、取消保留旧检查点、备用原文重做、5000窗口高输出及旧大摘要完整分片。旧rebase/超长夹具按新15%预算调大，保留原有预算/拒绝断言。接续最初测试因错误子类尚未完成而失败，另有旧夹具不再跨新预算；补齐实现与夹具后，上述828项为最终完整重跑，不把失败计通过。

两桌面专项顺序运行，独立临时profile与本地SSE；新增两组真实触顶恢复检查每次wire上限30000、短摘要指令、无半摘要、完成检查点及任务续跑。没有再次运行上一节所有13个桌面专项，也没有生成解包/NSIS或完成安装升级。真实付费网关、摘要语义质量和9项环境跳过仍在边界外；Chat终止帧之后才单独发送的usage尾帧可能未被读取，失败用量不保证完整。

2026-11-07 22:17的现有1.2.9安装包/ZIP及第19节SQL哈希不包含本次修复，未重打包、未改哈希。实验入口仍`.\run-experimental.cmd`；用户重新打包用`.\package-win.cmd`，之后须重新核对ZIP元数据及发布SQL。同版本重发不提示自动更新，安装用户需手动安装新包。

## 21. 2026-11-08 / 1.3.0 内置 DOCX、PPTX、PDF 制作

用户要求把 Harness 升级为 1.3.0，补齐实际文档制作能力并同步内嵌文档。本轮保留 schema7、永久迁移、协议修订号 `2026-11-04.3`、原子图标、Memory/TencentDB 二选一和已有压缩/工具安全边界；未读取正常用户 DB/Key/剪贴板，未执行云 SQL，未生成正式安装包。

- `main/documents/document-authoring-schema.ts` 定义有界结构化输入：目标扩展名选择 `.docx`、`.pptx` 或 `.pdf`；支持标题、段落、列表、表格、分页、幻灯片、讲者备注和工作区 PNG/JPEG。文字 500,000 字符、参数 1 MiB、图片 20 MiB、输出 25 MiB、幻灯片 100 张等限制均在宿主校验；PPTX 定位框按 13.333 × 7.5 英寸检查容量。
- `main/documents/document-author.ts` 使用随包 `docx@9.15.3`、`pptxgenjs@4.0.1` 生成可编辑 Office Open XML；PDF 先生成转义的离线 HTML，再由独立 Chromium 打印为可选中文字 PDF。图片只由工作区二进制读取网关提供，禁止 URL/网络素材。
- `main/documents/document-pdf.ts` 使用独立 session、sandbox、contextIsolation、无 Node、权限/下载/导航/外部请求拦截和 60 秒取消清理。真实 smoke 暴露 `javascript:false` 与受控字体/图片 readiness 脚本冲突，现为 `javascript:true`；HTML 仍使用 `default-src 'none'`，只允许 `data:` 图片和内联样式，不执行用户脚本或外部资源。
- `ToolRegistry`、ChatService、preload 和内嵌 tools 提示注册 `create_document`。它继承旧 `write_file` 工具资格；显式 `create_document` permission 优先，图片另按 `read_file` 策略审批。Plan、patch-only、只读子 Agent、Memory 目录保护、writer lease、外部 hash 冲突、默认不覆盖和取消/半成品清理继续有效。
- 打包预检和 ASAR smoke 递归核对 `docx`/`pptxgenjs` 运行闭包，实际从包内 ASAR/解包目录读取，不依赖宿主 `require.resolve`。`pnpm-workspace.yaml` 将 `image-size` 覆盖到 `2.0.3`，修复 `pptxgenjs` 间接高危 DoS 依赖；`pnpm audit --prod` 已无已知漏洞。

### Agent 子模型配置补充（2026-11-08）

用户要求为所有可被调用为子 Agent 的 profile 配置独立子 Agent 模型，并保持应用版本 1.3.0。本轮只改 Agent profile、路由、设置页、提示词、翻译和文档，不新增 schema、凭据、云服务或腾讯业务适配。

- `apps/desktop/src/shared/agent-profile-model.ts` 是共享规则入口：只有 `subagent` 与 `all` 角色允许子 Agent 模型覆盖；空值继承发起该任务的主会话模型。
- 设置 → Agent 配置只为这两类 profile 显示“子 Agent 模型”，选项为“使用主会话模型”或已启用模型。切换到 `primary`/`plan` 时清空草稿中的覆盖值；历史 `modelId` 字段仍保留，但这两类角色运行时不会把它当作子 Agent 覆盖。
- `@Agent` 手动调用与 `spawn_subagent` 自动委派共用同一解析规则。指定模型时同步切换到该模型所属 provider；指定模型不存在、被禁用或父会话模型失效时明确返回配置错误，不静默回退。
- 子 Agent 提示词和中英文手册/更新日志已说明继承与独立模型行为。子 Agent 仍继承父会话的权限、工作目录、Skill、MCP 和系统边界，不因此获得额外权限或递归委派能力。

本轮定向测试覆盖共享解析、profile 保存、自动子任务模型/provider 路由和无效模型错误；完整 TypeScript、Biome、生产构建与全量测试结果以 `docs/VALIDATION_1.3.0.md` 的末节为准。未生成正式安装包、未执行云 SQL、未读取正常用户数据库或凭据。

最终验证：

```text
完整串行 Vitest：98 个文件通过、3 个环境跳过；905 项通过、9 项环境跳过（750 轮工具测试使用120秒单测试上限）
Node/Web TypeScript：通过
Biome：269 文件通过
生产构建：main97 / preload3 / renderer2217 模块通过
package:check：33 项资源、生产依赖和 1.3.0 版本通过
打包/资源 Node 测试：16 项通过；脚本语法、diff 空白检查通过
pnpm audit --prod：无已知漏洞
真实 Electron 文档 smoke：7 个场景、16 次 Agent 请求通过
真实 ASAR 文档 smoke：离线 OCR/PDF/legacy DOC 与包内 DOCX/PPTX 作者闭包通过
```

真实 smoke 使用独立系统临时 profile、临时工作区和本地 SSE，不读用户数据库/Key，不调用付费模型。证据与边界见 [1.3.0 验证记录](docs/VALIDATION_1.3.0.md)。本轮没有生成 NSIS/ZIP 正式包、安装/升级/卸载验收或执行云 SQL；用户打包入口仍为 `.\package-win.cmd`，生成包后必须重新计算 ZIP 元数据并更新发布 SQL。

## 22. 2026-11-09 / 1.3.0 原生状态、工具闭环与质量默认值

用户在官方能力调研后明确要求实施五项优化、全量检查并同步内嵌文档。应用继续1.3.0、schema7、永久迁移、协议修订号`2026-11-04.3`和现有图标/权限边界；保留此前全部未提交实现，不接入腾讯业务适配。

- `providers/responses-state.ts`校验有界、已完成的原生项，`model-stream.ts`捕获供应商实际提供的加密reasoning/compaction、工具身份与assistant phase。重放校验provider/model/endpoint和可见内容；缺失、切模型/端点或内容不一致走普通历史，不伪造原生状态。请求token估算不按reasoning/compaction的`encrypted_content`字符串长度计数，改用每项1024、合计最多8192且不超过模型窗口5%的有界预留，保留实际usage校准，不作精确token保证。不透明项不是可读取的原始隐藏思维链；不宣称已接通服务端`/responses/compact`或无限上下文。
- `view_image`读取工作区PNG/JPEG/WebP/GIF（单图20MiB），经已有审批及原生MXC/Docker网关返回原生图像内容；模型须配置image能力。图片工具结果会随本地历史保存，附件生成的临时PDF页面图仍按原缓存生命周期处理。
- `browser_screenshot`截取内嵌浏览器可见页面，按比例限制最长边2048像素、PNG最多8MiB；保存本地PNG的同时返回`tool_result.images`，实际像素随下一次视觉模型请求发送。当前模型未配置image能力时剔除图片并明确提示未发送；此限制独立于工作区`view_image`的20MiB。截图文件与带图历史均按现有本地记录保存，不把路径存在当成模型已看到像素的证据。
- `tools/persistent-command-service.ts`提供run/session/security-scope绑定的`exec_command`/`write_stdin`管道会话，支持增量输出、stdin、EOF、停止及受管进程收尾；不是PTY。清理未确认保留commandEffects、writer屏障和lease，不得先释放；本节记录的1.3.0当时对已结束句柄的cleanup失败不自动重试，1.3.4已支持后续终止请求或run cleanup重试，见第65节；清屏障不能代替确认进程/容器停止及核实副作用。宿主故意detached/`Start-Process`后原父提前退出，不保证跟踪全部脱离后代；不能宣称任意daemon都有OS级清理保证。
- `read_file`使用`start_line`、`end_line`/`limit`、`char_offset`、`max_chars`和下一页JSON游标，offset为首行UTF-16偏移；范围缓存仍核对完整源hash。启用模型parallelToolCalls时，最多3个相邻独立内置读取并发，执行链、命令、写入、浏览器、MCP和custom排除，各自保留审批/隔离/预算。
- 可写managed child可用`request_verification`排队1–6条检查；`wait_subagents`只收集请求，当前模型轮全部tool_result保存完后，parent再按自己的profile、计划、审批、隔离与writer lease顺序执行并保存独立验证结果，避免Chat/Anthropic调用与结果配对错误。parent仍有运行中命令则保持pending，先轮询或停止再执行。只读child不得申请；child shell继续只读，排队不能算通过。
- Token Saver缺失/新配置默认`historySummaries:false`、`outputMode:auto`，已有明确配置保留，85%压力保护不变。`input-compressor.ts`保护原生状态/图像结果整消息，不精简或去重其可见文字，拒绝恢复含相关旧替换的ledger；提前摘要阈值不把opaque/base64字节当普通正文。`stable-input.ts`及`compaction-request-cache.ts`指纹包含scope/endpointKey和内容hash，替换ledger不存图像/opaque原文。
- `scripts/harness-eval.mjs`与`fixtures/harness-eval/`固定六类任务，默认仅验证离线合成评分/报告复现，不调用模型。显式live模式连接独立测试profile的现有回环API；工具证据须completed，缺失观测不是通过。当前API缺wire与Token Saver配置观测，不能作完整Token Saver A/B认证，main-session usage不等于总账单；provider配置也不能证明供应商内部后端。

本节补充的实际定向检查：Token Saver/stable-input/compaction cache共3文件53项通过，Node评估器9项通过（含本地HTTP假应用，非真实Electron/付费模型），7个相关TS文件Biome通过。其余本轮全量、构建、真实桌面和隔离结果以`docs/VALIDATION_1.3.0.md`本轮末节最终记录为准，不用此前922项结果替代本轮证据。

README、SECURITY、双语USER_GUIDE/CHANGELOG/PRIVACY和验证文档已说明实现及边界。服务/免责正文未涉及不改；没有新增云接收方或改协议修订号。真实付费模型语义质量、全部网关、PTY、任意脱离进程、正式安装升级仍非上述定向测试的证明。

本轮最终完整串行Vitest：105文件通过、4文件环境跳过；1009项通过、10项环境跳过（176.98秒）。Node/Web TypeScript、280文件Biome、生产构建main100/preload3/renderer2218、用户入口`package-win.cmd --check`33资源/依赖/1.3.0、生产依赖审计、七个Node文件45项、67个JS及6个PowerShell脚本语法、30个JSON的Node解析均通过。750轮压力测试保留全部轮次与执行次数断言，将旧20秒单测试时限明确改为120秒，不作为性能改善证据；旧生命周期/模态/UUID及桌面等待夹具修正后才计最终通过。

真实Electron顺序完成九个专项：新增能力4组17请求、压缩12组、Token Saver8组、Agent选择9组、审批恢复6组18轮、工作台15组/实际worker峰值2、文档作者7组、模型重试10组及通用桌面21项。能力专项实测原生状态/phase续接、3000/4000行分页、持续stdin、截图像素进入下次请求及child排队后parent实际检查。两张浏览器及两页PDF渲染图已查看；DOCX仅语义预览，不混称Word版式渲染。另开启真实MXC专项2文件4项通过（68.12秒，其中2项为真实流程），覆盖文件/记忆/外部路径/网络保护及持续命令输入/取消；与1009部分重复不相加。

完整结果、证据路径及失败修正见[本轮验证记录](docs/VALIDATION_1.3.0.md)末节。六任务两合成变体12通过明确标注非模型质量评测，六组比较均不可作真实A/B；未执行付费质量对照、真实Docker持续命令或正式安装升级。实验out已重建，仍从`.\run-experimental.cmd`运行；没有正式安装包、云SQL或Git发布操作。

## 23. 2026-11-09 / 1.3.0 模型配置体验、供应商编辑与离线记忆

用户要求新模型首次预填、K/M 数值输入、已保存供应商连接编辑，以及 TencentDB 记忆算法完全内置本地、不依赖辅助模型或后端。本轮保持1.3.0、schema7、全部永久迁移、政策修订号`2026-11-04.3`、图标和现有数据，不提交、推送、执行云SQL或生成正式安装包。

- `shared/model-settings-input.ts`为新模型草稿提供一次性预设：字面前缀`gpt-6`（包括`gpt-6.1`）使用1000000上下文、128000输出、text/image/file及`none,low,medium,high,xhigh,max`；`deepseek-`使用1000000/384000及`low,high,max`。这是用户指定的可编辑表单预设，不是官方规格检测。手动输入和模型发现共用规则，保存模型不自动覆盖；同一草稿首次应用后改ID也不再次预填。
- GPT新模型表单的长上下文计费勾选默认关闭；用户主动勾选/取消分别改上下文为200000/1000000，只改上下文，不改用户输入的输出上限。此草稿字段不检测或修改供应商实际计费，也不从已保存数值推断开关。
- 上下文/输出接受十进制`K/k`和`M/m`，例如100k=100000、1.5M=1500000、1.001K=1001；使用数字字符串展开避免浮点舍入，只保存安全正整数。无效输入显示双语错误、保留草稿并聚焦首个错误字段；输出不得大于上下文。
- `provider:update`贯通shared/preload/main/ProviderService/Repository；设置“连接”可改名称、Base URL和协议，保留身份、Key、鉴权、模型、历史和会话引用。活动任务存在时拒绝地址/协议修改，名称可单独修改。不兼容缓存模式/时长回自动/5m；实际端点/协议变化时，在同一savepoint内清该provider所有会话的context observation/view/snapshot/basis，保留checkpoint、历史与累计用量，失败共同回滚。
- `agents/tencent-memory-local.ts`以有界、脱敏、带来源归属的任务结果摘录提供候选，用精确内容/空白去重作本地冲突决策；保留固定v2.0.3上游质量筛选、FTS候选召回、冲突流水线、writer和检索核心，不声称等价于其LLM语义抽取/合并。自动只新增episodic，不覆盖不同事实，不推断或改写已确认偏好；空白、确认短句、代码和媒体噪声不制造记录。
- Tencent维护不取Key、不请求模型、不联网、不启动业务/云服务，移除旧30秒模型超时；Native Memory仍沿用原模型摘要及30秒限制。聊天本身仍可能把偏好和检索摘录送给所选模型。活动区区分“已保存”“无新增”“未保存”，展示真实新增/现有条数；本地失败不使已完成主任务失败。
- JSONL仍是权威快照，FTS只在内存重建，2000条/2MiB限制、二选一后端、手动编辑revision、串行队列和writer lock保留；最终替换前再次检查快照hash、开关和取消信号，停止或外部编辑保留原始内容。未新增持久数据库或依赖，不修改固定上游源码/源哈希；host NOTICE改动由构建重新生成资源及runtime清单。

README、SECURITY、THIRD_PARTY_NOTICES、双语内嵌手册/更新日志/隐私说明、tools提示和host NOTICE已同步。本轮定向6文件142项、两套TypeScript、284文件Biome通过；最终完整串行Vitest为107文件通过/4文件环境跳过、1110项通过/10项环境跳过，179.83秒，未另加全局超时。生产构建main101/preload3/renderer2219及25个上游模块源哈希校验/资源生成、用户入口`package-win.cmd --check`33资源、七个Node文件45项、生产依赖审计通过。

真实Electron顺序完成五个专项：模型/供应商8组4请求、Tencent10组（主7/child2/辅助记忆0/原生摘要0）、原生Memory7组（普通7/摘要3）、供应商缓存10组16请求、通用桌面21项。模型/连接四种语言主题截图及Tencent中夜/英日截图已查看实际像素，1040×680无横向控件溢出；Impeccable detector三UI目标无发现。目录链接测试改`unlink`清测试junction、Tencent重启夹具等待preload后挂接dialog后完整重跑；失败轮次未计通过。

收尾68个JavaScript、6个PowerShell脚本语法、30个JSON解析、diff空白检查、26个本地链接及版本/政策/NOTICE一致性通过。具体命令、当前证据、截图命名与边界见[本轮验证记录](docs/VALIDATION_1.3.0.md)末节。没有真实付费模型语义/网关参数认证、完整Windows矩阵、真实Docker或正式安装升级；未生成安装包、执行云SQL或Git发布。实验out已更新，仍从`.\run-experimental.cmd`运行。

## 24. 2026-11-09 / 1.3.0 光轨第二界面风格

用户认可光轨方向，要求移除大型“本地记忆引擎”展示卡、正式接入第二风格，细化金属质感与流光动效；简约保留，切换需重载或重启，全部功能不变。本轮仍为1.3.0、schema7、永久迁移及政策修订号`2026-11-04.3`，保留既有图标、数据与业务执行边界，不生成安装包或执行发布操作。

- `shared/ui-preferences.ts`在现有`ui.preferences`中保存`interfaceStyle: "simple" | "orbit"`；缺失/非法字段默认简约。旧客户端保存时遗漏字段则由主进程保留现有风格，不改数据库schema。
- `UiPreferencesProvider`首次成功加载后锁定当前`activeStyle`，选择仅改变待应用值，重载前不会换肤。保存使用串行队列及最新快照，失败保留待保存值并显示可重试错误；`save()`可供重载操作等待保存完成。
- 设置 → 外观与语言 → 界面风格中的`InterfaceStylePicker`使用原生radio、小型布局缩略图及使用中/待重载状态。点击“重载并应用”先等待保存，前后核查未发送草稿/附件、文件编辑和历史消息编辑；存在未保存内容则拒绝。`ChatView`和隐藏的`WorkspacePanel`通过准确的`data-unsaved`标记参与保护。
- `ui:reload-interface`贯通shared/preload/main；`desktop/interface-reload.ts`仅重载主renderer。主进程同步核查全部活跃/准备发送/压缩/等待审批或回答的任务，退出清理与更新安装交接时也拒绝，不自动停止任务。
- `renderer/src/orbit.css`通过根`data-interface-style="orbit"`限定正式光轨覆盖；简约沿用原样式。连续工作台、三种布局、splitter及窄窗抽屉继续使用相同组件和计算。夜间深墨青、日间冰白矿青，细金属边缘、选中会话光轨、输入框流光、工作区与设置细节共同构成新风格；不显示大型记忆展示卡，真实记忆入口保留。
- 连续装饰动效使用CSS transform/opacity，无Canvas或JS逐帧循环；真实运行状态驱动信号，审批/提问/完成不伪装运行。应用关闭动效或系统减少动态效果时禁用，窗口隐藏时暂停。流式消息仅轻微位移、首帧保持不透明，避免淡入造成正文短暂偏暗。
- README、双语内嵌手册/更新日志及DESIGN同步；原预览HTML也移除整块`memory-stage`。没有新增云服务、模型请求、业务权限或依赖。

最终生产构建main102/preload3/renderer2221及25个上游模块哈希校验通过，实验out已更新。Node/Web TypeScript、287文件Biome、用户入口`package-win.cmd --check`33资源/依赖/1.3.0、七个Node文件45项和生产依赖审计通过；69个JavaScript、6个PowerShell脚本语法、30个JSON解析及diff空白检查通过。

真实Electron光轨专项最终17组、36张截图、两次启动、两次本地SSE请求通过，renderer异常0。覆盖旧配置/待应用/撤销/实际重载/重启、旧保存保留字段、简约往返与会话/供应商/模型/权限/原文不变、草稿/文件/历史编辑保护、运行中拒绝重载而任务继续、真实hide/show暂停、三布局组件身份、双语日夜、800–1920宽度及像素缩放、关闭与减少动效。另顺序完成设置焦点10组、滚动19项/160段、通用桌面21项。截图已查看，最新流式首帧清晰；源码与像素独立复核未发现本轮阻塞，未进行保存失败注入、队列压力或完整无障碍认证。

完整串行Vitest最终108文件通过/4环境跳过、1118项通过/10环境跳过，148.72秒，退出0，使用Codex bundled Node24.22.1直接运行Vitest。相同测试在本机`D:\NodeJs`的24.19.0 worker中有一项junction创建挂起及清理EBUSY；换上述运行时后Tencent18项及全量通过，没有改产品/测试/时限，不能据此认定具体Node上游缺陷。准确命令与边界见[本轮验证记录](docs/VALIDATION_1.3.0.md)末节，不用第23节1110项结果替代。本轮所有桌面检查使用独立临时profile/项目与本地模型，只读通用桌面更新RPC；没有读取正常用户DB/Key、生成NSIS/ZIP、执行云SQL或Git提交/推送。实验入口仍`.\run-experimental.cmd`。

## 25. 2026-11-09 / 1.3.0 运行信息展开与完整详情

用户要求单行省略的报错、重连信息、命令和其他运行记录均可展开/收起，阅读全部已保存信息。本轮延续现有简约/光轨及中英文日夜外观，保留全部已有修改、版本1.3.0、schema7、永久迁移、政策修订号、图标和执行权限，不生成安装包或执行发布。

- `ExpandableText.tsx`使用原生`details/summary`、Lucide箭头、可见键盘焦点及懒挂载正文；默认紧凑摘要，展开保留换行、长行换行、内部滚动与完整内容复制。可访问名称包含真实摘要，展开/收起提示双语。
- ChatView活动、历史工具、重连/失败、上下文和输入区错误、右侧审查/终端、任务树及子输出、MCP与运行集成设置接入详情。命令/参数/输出分区，展开聊天记录立即暂停跟随；后续事件不强制收起，运行状态变化保留同一展开节点。
- `lib/activity-details.ts`按单次调用索引来源消息，结合会话、工具名、开始时间、结果时间和用户轮次匹配活动。复用callId时不串接旧结果，匹配不唯一保留活动原文；ChatView只隐藏已由当前活动完整承载的同一个调用，后续运行仍能打开历史记录。宿主调用先保存源消息再记录开始时间，避免存储延迟导致详情缺失。
- JSON参数只在格式化不改变数字、键、顺序和字符串表示时排版，否则保留原文。重连、审批、压缩和MCP诊断不再为一行展示提前缩短，既有脱敏继续；项目检查活动保留全部可用诊断，给模型的反馈仍最多80条。
- 多个展开的输入区错误共用有界滚动区，在任务带和小窗口内仍能到达正文末尾与输入框。MCP测试Flex项明确可收缩，修复长摘要把列宽撑至数万像素的问题。子输出仍是有界近期预览，提供完整子会话入口。
- README、DESIGN、双语内嵌手册/更新日志同步。展开只展示实际保留的来源，不能恢复上游或原执行容量限制已经省略的数据；没有放宽输出、响应、预览和安全限制。

真实Electron顺序完成运行信息专项11组/6次本地请求/35张截图、面板专项10组/2次本地MCP请求/12张截图、子任务工作台6组/8次本地请求和聊天滚动19项/160段。实测本地PowerShell长命令及失败输出、HTTP503重连恢复/403最终失败、历史记录、完整复制、阅读位置、双风格双语日夜与窄窗；子任务原文超过12k时可从截断预览进入完整会话。面板上下文/回复草稿及子预览加载错误为独立测试进程注入，不能当作相应后端故障链路的真实执行证据。

首次面板检查发现MCP宽度问题，修复后完整重跑；测试导航断言改为核对真实子会话消息ID，避免把侧栏父组折叠误判为未导航。截图夹具改为只滚指定容器，并在截屏前置前测试窗口、等待可见和有限入场动画完成，避免外层滚动或隐藏窗口暂停透明首帧导致失真。最终MCP、输入区、子输出和主聊天代表截图已查看实际像素，独立数据/界面复核无阻塞。

最终完整串行Vitest为109文件通过/4文件环境跳过、1145项通过/10项环境跳过，153.90秒，使用Codex bundled Node24.22.1；Node/Web TypeScript、290文件Biome、生产构建main102/preload3/renderer2223、25个上游模块哈希和用户入口`package-win.cmd --check`33资源均通过。最终8个UI目标Impeccable detector返回`[]`，三个专项脚本语法、diff空白及版本/政策/schema核对通过。详情见[本轮验证记录](docs/VALIDATION_1.3.0.md)末节。实验out已重建，仍从`.\run-experimental.cmd`运行；没有读取正常用户DB/Key/剪贴板、调用付费模型、执行云SQL、生成NSIS/ZIP或Git提交/推送。完整Windows/DPI、辅助技术及第三方网关矩阵不属于本轮验收。

## 26. 2026-11-09 / 1.3.0 光轨独立工作台重构

用户反馈此前光轨接入仍是原界面换肤，要求按`docs/previews/harness-styles/index.html`中的实际预览重构第二界面。当前光轨结构以本节及源码为准；第24、25节保留各自历史实现和验证结果，不将旧验收视为本轮通过。默认简约、1.3.0、schema7、永久迁移、政策修订号`2026-11-04.3`、原子图标和业务执行边界均保持。

- `App.tsx`和`orbit-workbench.css`建立独立网格：56px工具轨、工作空间会话侧栏、项目/会话面包屑、中央聊天与输入区、右上审查/文件/终端、右下任务/Agent及底部状态栏。上下右区同时显示，窄窗作为同一抽屉组开闭；工具轨和面包屑按钮连接真实导航，不使用静态演示数据。
- `WorkspacePanel`光轨审查先列真实变更文件，再显示所选文件的已保存diff，保留打开文件、复制差异、Git、浏览器、命令停靠和未保存编辑。`TaskWorkbench`固定在右下，计划、Agent和计划库继续使用真实数据；计划页附实际子任务摘要，可进入任务树并展开其输出。
- `ChatView`将连续的工具/思考消息组织为执行记录时间轴，记录组和单条详情分别开合，沿用第25节的完整参数/输出关联、复制和阅读位置保护。`lib/orbit-transcript.ts`在分类时跳过不显示的Responses状态及空元数据，正文、错误和附件仍构成真实边界，同一用户轮次只保留一次Agent标头。消息标头显示真实身份、主/子Agent角色和消息时间；权限、隔离及仅补丁详情位于光轨输入框底栏，简约保留原位置。
- `projectLayoutKey`保留简约原键，光轨使用`@orbit:`前缀；同一项目在两风格下独立保存布局、宽度和开闭状态。光轨新项目侧栏/右区默认228/360px，简约260/460px和既有保存值不变。布局切换复用聊天及工作区组件，保留输入草稿和文件编辑。
- Agent导航请求绑定目标会话并在切换会话时清理旧请求，避免历史请求强制覆盖新会话的本地标签；工作区工具轨选中态由面板实际标签同步。文件与浏览器请求继续能打开右上工作区，关闭右侧面板同时隐藏上下两区。
- 风格仍在设置中自动保存，重载或重启生效；未发送草稿/附件、文件及消息编辑、活跃/准备发送/压缩/等待审批或回答、退出与更新交接保护不变。补上计划编辑的`data-unsaved`标记，未保存计划也阻止重载，取消后清除标记。日夜即时切换，装饰动效继续遵循减少动态效果和隐藏窗口暂停，不新增模型请求、云服务、数据库迁移或权限。
- 设置中光轨缩略图同步独立工具轨、会话栏、右侧上下两区与状态条，简约缩略图保留。README、双语内嵌手册与更新日志同步独立结构和两风格差异，DESIGN与设计sidecar合并实际设计规范，项目记忆沿用现有入口，不恢复大型记忆展示卡。

本轮最终完整串行Vitest为110文件通过/4文件环境跳过、1155项通过/10项环境跳过，174.35秒，退出0，使用Codex bundled Node24.22.1；没有提高测试时限。Node/Web TypeScript、292文件Biome、最终生产构建main102/preload3/renderer2225及25个上游模块源哈希、用户入口`package-win.cmd --check`33项资源通过。五个相关smoke脚本语法及diff空白核对通过。不要用第24、25节的测试数字代替本节。

真实Electron顺序完成独立工作台9组（13次本地请求含2次worker请求、21张截图）、风格与重载18组（37张截图、两次启动/两次本地请求）、运行信息11组（6次本地请求、35张截图）、信息面板10组（2次本地MCP请求、12张截图）、子任务6组（8次本地请求）、聊天滚动19项/160段、设置焦点10组及通用桌面21项。最终工作台、风格及信息展开专项renderer异常均为0。全部使用独立profile/临时项目和本地模型；通用桌面的公开更新RPC仅只读。没有访问正常用户DB/Key/剪贴板、付费模型、云SQL、NSIS/ZIP或Git提交/推送。

实际日夜、中英、800–2559窗口、展开命令和真实diff/任务图已复核。独立视觉复核先要求修正缩略图和溢出，修正后重采同一15张图，两项均判resolved、disposition为ship（只覆盖这两项）；独立代码复核发现计划草稿保护遗漏，修复后新18组风格回归通过。旧4px用户操作栏外边距及箭头旋转溢出使用局部CSS修正，保留原完整内容与越界断言。详见[本轮验证记录](docs/VALIDATION_1.3.0.md)末节。实验out已更新，仍从`.\run-experimental.cmd`运行；完整Windows/DPI、辅助技术和付费网关矩阵不属于本轮验收。

## 27. 2026-11-09 / 1.3.0 光轨材质打磨与模型供应商标签

用户已认可第26节独立结构，要求继续增强科技感与高级感，并在主界面模型后显示括号及供应商。本轮沿用已认可的光轨工作台，保留简约、版本1.3.0、schema7、永久迁移、政策修订号`2026-11-04.3`、原子图标及既有业务流程。

- `orbit-workbench.css`细化标题栏与工具轨的金属明暗和边缘反射，使用由现有令牌派生的光边/暗边；中央光轨标识去掉盒形底座，配细线和冰蓝静态边缘。工具轨、选中会话与工作区标签加强层次，输入框增加局部深度、右侧信号边及上下文分隔，不添加新展示卡或装饰数据。
- 执行记录仅在包含真实运行行时使用运行材质，完成、审批和提问继续由实际状态区分；底部菱形只在运行中填充。`orbit.css`的标题栏/输入框光线行程分别收至100%/150%，保留CSS transform/opacity、隐藏暂停、关闭和减少动态效果保护。
- `ModelPicker`新增默认关闭的`inlineProvider`，仅主聊天入口启用：中文为`模型名（供应商名）`，英文为`Model (Provider)`；没有有效模型只显示选择提示。完整供应商、模型名及ID保留在title，辅助技术名称保留完整模型/供应商文本；其余选择器继续沿用原布局。
- 主模型控件按内容占宽，最大`min(360px, 100%)`，模型/供应商自然收缩并分别省略，2px间隔，供应商使用较轻的辅助文字。两枚14px图标不收缩；去除会让普通供应商提前省略的55%上限，不以隐藏整段供应商规避窄窗问题。
- README、双语内嵌手册/更新日志及DESIGN/sidecar同步。设计文档保留Simple原始令牌、前五例及narrative，8节/10例和YAML/JSON校验通过；未修改图标字节或引入依赖。

最终真实Electron光轨专项12组、30张截图、13次本地请求（含2次worker）、renderer异常0。覆盖原有独立结构与完整命令、真实diff/计划/worker、导航及草稿，以及同名模型跨供应商、双风格×双语×日夜×1440/800的普通名完整显示、长名截断、完整title和实际CDP AX名称、空选择无多余括号。800/1040/1920/2559布局继续通过。本轮前段还执行18组风格/重载专项（37张图、两次启动/两次本地请求、异常0）；它先于最后供应商宽度修正，后者由上述最终12组覆盖。

Node/Web TypeScript、最终292文件Biome、生产构建main102/preload3/renderer2225、25个上游模块源哈希和`package-win.cmd --check`33项通过。最后smoke脚本语法、diff空白、版本/政策/schema、两枚受保护原子PNG与Git原始字节核对通过。本轮5个UI目标仅执行一次Impeccable detector，返回`[]`，时间在最后删除供应商百分比上限之前；没有为收尾重复detector，也没有重跑完整Vitest，不将第26节1155项作为本轮结果。

独立视觉复核打开用户参考和16张指定截图，最初`disposition: fix`指出普通供应商被55%上限提前截断；修正代码和文档、完整重跑并覆盖原路径后，再打开同一16张图，该项`resolved`，没有此次修正引入的回归，最终`disposition: ship`，仅覆盖该项评分。详情与准确边界见[本轮验证记录](docs/VALIDATION_1.3.0.md)末节。

全部GUI串行使用独立profile/临时项目和本地SSE，无私人DB/Key/剪贴板或付费模型访问，无云SQL、NSIS/ZIP或Git提交/推送。菜单选择使用实际DOM点击，缺选中模型仅核对简约中英；CDP AX不等于屏幕阅读器/完整Windows-DPI认证。实验out已重建，正常退出旧进程后从`.\run-experimental.cmd`启动；已有out时启动脚本不会自动构建。

## 28. 2026-11-10 / 1.3.0 实验启动图标损坏恢复

用户报告 `prepare-experimental-runtime.cjs` 调用 resedit 时出现 `DataView` 越界。实际 `apps/desktop/build/icon.ico` 为0字节，原子PNG与原版Electron完整。旧入口只检查ICO是否存在，空文件绕过生成后交给解析器；旧生成器又在写入前直接截断目标。本轮未确定这次具体清空原因，旧脚本在隔离目录可生成正常图标，不能归因于Node24.19.0。

- 新增 `windows-icon.cjs`，检查ICO头、目录、帧范围，以及PNG尺寸/chunk边界/CRC/IDAT/IEND或未压缩40字节DIB的基本结构；准备脚本与源/afterPack资源检查共用，避免resedit把未知载荷当作图像接收。
- 准备脚本遇到缺失或无效ICO时，从同目录同名PNG重建并重新校验；自定义 `options.icon` 仅使用其相邻PNG，不回写仓库默认图标。生成失败报告具体路径及原因，保留原实验EXE与标记；有效图标及完整缓存不重写。
- `generate-icon.ps1`保留既定绘制方式与8个尺寸，增加可选源/输出参数、源输出同路径保护，全部内容在内存完成后写同目录唯一临时文件，以Replace/Move替换并清理自身临时文件。Windows PowerShell5.1替换时使用显式 `NullString.Value`，避免 `$null` 转为空路径。独占锁或PNG解码失败时保留旧ICO。
- `run-experimental.cmd`移除重复的“仅缺失时生成”分支，统一由准备脚本恢复；README及本验证记录同步。版本1.3.0、schema7、政策修订号和受保护原子PNG/原版Electron不变。

已通过真实准备入口将实际ICO恢复为37498字节、8帧，SHA-256为 `6b9fae1ae52dc5d28543e02ae66d46af1d2c4afce35190dd9596d0dab9eda8b6`；再次准备返回 `changed:false`，ICO/实验EXE时间戳不变。使用用户同一 `D:\NodeJs\node.exe` v24.19.0，三份图标专项17项、五份既有打包测试35项均通过，无跳过；用户入口 `package-win.cmd --check`33资源通过。

真实Electron顺序完成两次启动与Windows大小图标/应用ID检查；随后以独立系统临时profile完整运行实际 `run-experimental.cmd`，确认preload就绪、窗口正常打开并通过应用退出入口正常退出。详情与命令见[验证记录](docs/VALIDATION_1.3.0.md)末节。此次仅脚本/派生ICO/文档修复，无前端源码变更，未重建out或重跑完整Vitest，未生成解包/NSIS/ZIP，不访问正常用户DB/Key或付费模型，不执行云SQL或Git发布。

## 29. 2026-11-10 / 1.3.0 Windows ASAR 文档依赖校验修复

用户报告正式打包退出1，完整日志定位到afterPack的 `Missing packaged document dependency: docx`。失败缓存内实际已有docx/pptxgenjs及其依赖；本机ASAR读取接口需要Windows分隔符，旧检查器将索引里的POSIX路径直接传给extractFile，读取异常被物理解包回退吞掉后误报缺包。不是本次图标、生产构建或DLL复制失败。

- `check-package.cjs`保留POSIX文件索引，调用ASAR读取时用`path.normalize`转换为本机路径，继续检查包内版本、入口和依赖闭包，不使用宿主依赖冒充包内依赖。
- 真实缺包负例另发现查包路径可能返回前导`/`，向上到`/`时永久循环；候选改用POSIX join并正确识别根node_modules，父路径不再缩短时退出。
- `package-document-runtime.test.cjs`用真实ASAR替代Map夹具，隔离source与`.unpacked`，等待归档写流完成。6项覆盖源闭包、纯ASAR、混合解包、缺包和缺入口，避免物理fixture掩盖ASAR读取失败。

用户同一`D:\NodeJs\node.exe` v24.19.0下，8份打包/图标/资源Node测试55项全部通过、无跳过，26.119秒。两份旧失败缓存完整afterPack重检通过，均核实17个文档依赖；用户原入口完整`package-win.cmd --dir`已通过，包含main102/preload3/renderer2225构建、33资源预检及真实afterPack。最终路径和补充结果见[验证记录](docs/VALIDATION_1.3.0.md)末节。

保持1.3.0、schema7、政策修订号、已确认图标与已有修改。README和验证记录同步；没有生成NSIS/ZIP、安装/升级/卸载、运行桌面smoke或完整Vitest，也没有用户DB/Key、云SQL或Git发布操作。用户生成正式安装包仍运行根目录`.\package-win.cmd`；解包校验通过不等于NSIS或安装流程验收。

## 30. 2026-11-10 / 1.3.0 工作区记忆模型配置与上游语义分析

用户指出旧 TencentDB 自动记忆直接保存助手回答，随后要求在“项目指令与信任”手动选择工作区，配置记忆分析模型和备用；未配置主分析模型使用当前主 Agent。本节取代第18、23节中固定后端、确定性离线摘录及仅自动写入episodic的历史描述。保留1.3.0、schema7、政策修订号`2026-11-04.3`、图标和既有未提交工作，不新增生产依赖或远端记忆服务。

- `shared/project-memory.ts`、IPC/preload/main和`agents/project-memory-config.ts`支持按工作区读取、显式保存后端及主备模型，沿用现有本地setting；模型引用使用`ModelConfig.id`。默认原生，未创建会话也可配置；子任务及关联worktree解析到顶层记忆归属工作区。项目、后代或排队记忆维护忙碌时拒绝修改。
- `ProjectMemorySettings`支持工作区列表与系统选目录、原生/TencentDB切换、记忆分析模型和可选备用、清除和保存，保留加载/错误/过期请求与未保存草稿保护。显式切换只激活所选方案，保留两套目录，不自动删除、改名、迁移或合并。旧目录冲突仍须在设置明确保存选择。
- 删除`agents/tencent-memory-local.ts`规则适配器，新增`tencent-memory-model.ts`严格校验JSON、类型、优先级、来源消息、候选目标和合并字段。使用固定TencentCloud/TencentDB-Agent-Memory v2.0.3 / `084bed45cad6bb7f877455082cee82835d65671a`的通用chat提取与冲突提示、L1质量筛选、候选召回、写入和FTS；上游原始源码及哈希不变，不启用腾讯工作/团队提示。
- 模型决定是否有值得保存的事实及`persona/episodic/instruction`、`store/skip/update/merge`；不会直接把完整回答或`Assistant result excerpt`存为自动记忆。有效空结果或重复表示无新增，不切备用、不用原文兜底。已确认且非自动分析来源的persona/instruction不进入可变冲突记录；分析来源元数据保留，自动记录可更新或合并。
- ChatService使用工作区主分析模型，空配置使用本轮实际主会话模型；可仅配备用，重复主备不额外尝试。失败或无效结构使备用从同一原始输入重做整次提取和冲突操作，主分析的中间结果不先落盘。每个模型尝试180秒、输出最多8192 tokens、无工具，复用供应商鉴权与传输重试，计入`memory`用量。失败尝试显式记录`memory.analysis`及会话/运行/供应商/模型、主备和attempt；双失败不令已完成主任务失败。
- 自动分析只接收已完成当前轮用户/助手文本，最多20条、合计32000字符、每条8000字符，去除已知凭据和think块，不直接附带工具、附件、隐藏推理或更早轮次。候选记忆用于冲突判断；独立及备用供应商会收到相应数据并产生用量。本地存储不表示模型分析离线。
- 临时FTS与暂存记录在内存维护；关闭上游吞错后的store-all及产品存储回退对权威快照的影响。取消、配置变化、文件版本冲突或任何无效结果不提交半截内容。权威仍为`.harness-tencent-memory/records.jsonl`，上限2000条/2MiB。升级或后端切换不批量清理、改写旧摘录；后续语义维护仍可更新或合并未受保护的旧记录，也可在设置人工修正或删除。
- README、SECURITY、第三方/宿主NOTICE、中英手册、更新日志和隐私说明同步。原生Memory的显式偏好规则与30秒摘要保留；实际子任务只读、Plan和目录保护不变，不引入L0对话副本、完整L0–L3、embedding、云端/团队服务或腾讯账号要求。

本轮完整串行Vitest为110文件通过/4文件环境跳过、1203项通过/10项环境跳过，176.91秒，退出0，使用Codex bundled Node24.22.1。此全量先于最后失败尝试日志及保存栏修正；日志补丁后对应runtime29项重跑通过，14.91秒。相关后端81项及配置28项均已通过；TypeScript Node/Web、最终Biome292文件、生产构建main102/preload3/renderer2225、25个上游源模块哈希与用户入口`package-win.cmd --check`33资源通过，TencentDB资源Node测试19项通过。各项不重复相加。

真实Electron顺序完成新工作区记忆设置8组（两次启动，5次chat/7次extract/3次dedup，renderer异常0）及既有Tencent回归10组（两次启动，7次主chat/2次子chat/6次memory，其中4次extract、2次dedup，原生摘要0，renderer异常0）。最终设置专项包含保存栏修正：独立普通流`project-memory-actions`，不再继承全局审批sticky；20状态断言保存区在字段及说明之后，4张1040×680顶部图实测五个关键控件完整可见且命中无遮挡，保留800/1440双风格双语日夜矩阵。全局审批规则未改。

独立视觉复核最初判保存栏遮挡备用控件为P2；修正后同路径重采，通用fresh代理重新逐张打开4张顶部和4张800代表图，判resolved、最终ship，仅覆盖该修正，不冒充专门reviewer类型。主流程和UI代理另已查看最终矩阵实际像素。Impeccable context及5目标detector各仅一次；detector无主要发现，既有全局styles旧段的提示保留，未为收尾重复运行或修复无关风格。独立代码复核发现备用成功漏日志和文档对旧摘录保留的绝对表述，均已修正并按范围复核。

全部GUI使用独立临时profile、工作区和本地结构化SSE夹具，无正常用户DB/Key/记忆或付费模型访问，不执行云SQL、不生成解包/NSIS/ZIP、不提交或推送。夹具证明路由、结构化写入及故障保护，不能证明真实模型的语义质量、全部网关、Windows/DPI或完整辅助技术矩阵。实验out已重建；正常退出旧实例后从`.\run-experimental.cmd`启动，已有out时入口不自动构建。详细命令、失败夹具修正和边界见[验证记录](docs/VALIDATION_1.3.0.md)最新节。

## 31. 2026-11-10 / 1.3.0 TencentDB 官方提示词逐字对齐

用户要求确认记忆分析提示词完全按照官方 GitHub 仓库。复核发现第30节实现仍在官方system末尾追加容量及不可变记忆ID两段宿主规则；本轮已删除，`tencent-memory-service.ts`直接以`input.runModel(request)`传递上游请求。容量、来源/目标校验、已确认偏好保护、取消及原子写入继续在宿主代码执行，不再修改提示文本。

- 固定官方GitHub tag为`v2.0.3`，对应提交`084bed45cad6bb7f877455082cee82835d65671a`。从官方HTTP获取25个manifest源码文件并逐一核对，官方字节、本地源码及`upstream.json`的SHA-256全部一致。该提交的MemoryCore npm包自身版本为`1.0.2-beta.1`，不得与GitHub tag混称。
- 活跃`chat`流程的提取、冲突两阶段system及user模板直接复用原始`l1-extraction.ts`、`l1-dedup.ts`常量和formatter，不追加宿主、主Agent、profile或项目指令。主分析、备用及未配置时的本轮主模型均使用同一规则。
- Service回归直接动态导入保留的官方原始模块，对两个system及两个user模板作完整字符串相等断言；runtime主失败备用用例追加`instructions`相等断言。真实Electron的本地HTTP服务也对每次分析请求严格比较官方完整system，覆盖默认、独立主分析及备用。
- README、第三方及宿主NOTICE、双语内嵌手册同步。精确承诺为“固定官方chat提示词与模板逐字一致”；当前轮消息范围、未保留跨轮背景/情境状态、FTS与快照存储、严格结果校验及备用仍为宿主适配，不能据此宣称完整TencentDB算法或产品100%移植。

本轮最终定向Vitest为2文件68项通过（service39/runtime29），18.89秒、退出0；Node/Web TypeScript、292文件Biome、生产构建main102/preload3/renderer2225及25上游模块源哈希通过。用户`package-win.cmd --check`33资源/生产依赖/1.3.0和TencentDB资源Node测试19项通过。增强后的真实Electron设置专项8组、2次启动、5次chat/7次extract/3次dedup、renderer异常0；10次分析HTTP请求均通过官方system完整相等检查。独立只读代码复核无阻塞问题。

仅本轮68项为最终重跑，不将第30节1203项全量或其他桌面专项算作本轮证据；未重跑完整Vitest或设计detector。smoke原始TS导入触发Node的`MODULE_TYPELESS_PACKAGE_JSON`警告，退出0且断言全部通过，没有为消除测试警告修改项目模块类型。未改上游源码/manifest、版本、schema、协议或图标，未访问正常用户DB/Key/记忆或付费模型，未生成安装包/执行云SQL/Git发布。实验out及内嵌手册已更新，正常退出旧进程后仍从`.\run-experimental.cmd`运行；真实模型语义质量与完整上游功能不在本轮证明范围。

## 32. 2026-11-10 / 1.3.0 实际安装包发布SQL

第31节之后，用户要求核对打包资源并自行生成安装包。对应资源预检33项、8份打包/图标Node测试55项已全部通过；用户随后确认打包完成。本轮读取`apps/desktop/release-artifacts/MingshenHarness-1.3.0-x64.zip.json`，实际ZIP修改时间为2026-11-10 12:00:33（本地）；`Get-FileHash`、实际293630075字节、JSON及SHA256旁文件一致。当前哈希见本文发布SQL维护条目；重新打包需重新核对。

`supabase/publish-release.sql`已填实际1.3.0 ZIP哈希/大小，公告改为当前文档制作、光轨独立工作台、运行详情、子Agent模型、工作区主备记忆分析、工具及模型配置与打包修复，共784字符，符合1000字符约束；保留`public.mingshen_app_releases`及同版本幂等upsert。公开HTTPS ZIP直链尚未提供，使用明确非HTTPS占位符`REPLACE_WITH_PUBLIC_HTTPS_ZIP_URL`，执行前必须替换，不能把旧分享网页或示例域名当作新包直链。`docs/SUPABASE_DEPLOY.md`同步实际元数据状态，schema、RPC、权限及其他应用表未改。

本轮只读核对用户已生成的包并生成本地发布材料，没有重新打包、安装、上传或执行云端SQL，没有把实际包存在当作安装/升级验收。静态检查核对版本、格式、哈希、大小、公告长度及upsert，diff空白通过；具体记录见`docs/VALIDATION_1.3.0.md`末节。

## 33. 2026-11-10 / 1.3.1 文件栏、光轨会话按钮与自动诊断

用户要求升级1.3.1，修复文件栏无法滚动、光轨子Agent展开/菜单按钮与标题重叠，以及“未配置适用的项目诊断”提示。本轮保留全部已有未提交工作，沿用schema7、永久迁移、政策修订号`2026-11-04.3`、原子图标和TencentDB固定上游资源；交付重建的实验版，没有生成1.3.1安装包。

- 文件浏览器无编辑器时也使用受限grid行，文件树`min-height:0`、独立overflow和滚动传播边界；有名称、可聚焦的section支持Home/End。编辑器打开后文件树最小42px；文件页命令停靠用30%空间、打开编辑器后20%，允许命令区收缩。
- 简约workspace面板交回inspector布局定位，清除旧窄窗fixed/top导致680px窗口底部落到738px的问题。光轨高度不超过760px且打开编辑器时，使用既有160px紧凑任务区，避免1040×680编辑器正文被挤没。DESIGN同步实际布局约束，保留既定风格。
- 光轨会话行只覆盖左侧和纵向padding，保留普通36px/父65px右侧控制留白；菜单更准确选择器固定28px，完整标题保留title。鼠标、键盘及父/普通菜单分别验证，不移除原有功能。
- 自动诊断实际选择并即将启动引擎后才发running。内部无引擎标记只有同时未启动、服务器为空、ok且无问题时才静默跳过；同名显式LSP、真实成功/错误、启动失败和无输出失败仍有真实终态。发现期间取消不启动或制造活动。审批、隔离、writer lease及手动报告契约保留。

最终诊断3文件34项通过（14.24秒），相邻compaction/workbench2文件86项通过（6.50秒），8份打包/图标/资源Node测试55项通过、0跳过（25.12秒）。Node/Web TypeScript、最终292文件Biome、生产构建main102/preload3/renderer2225及25上游源哈希、用户入口`package-win.cmd --check`33资源/生产依赖/1.3.1通过。没有重跑完整Vitest，不将1.3.0全量数字计为本轮结果。

新增`v131-pane-regression-smoke.mjs`最终真实Electron8组、7次本地请求（含1worker）、25张截图、36条几何测量、renderer异常0，退出0。覆盖简约/光轨各中夜1440×900、英日1040×680、中日800×680；长列表真实滚轮及Home/End、完整首末行/末项点击、编辑器内容和可见正文、命令停靠、真实子任务父行和普通菜单、无诊断器无虚假成功、真实自定义stdio LSP错误保持failed。基线已复现旧文件树2927px被裁剪及标题重叠。最终代表像素已由主流程查看；独立审查完成源码终审并逐张打开7张指定最终截图，未发现本轮修复阻断，未另行复跑测试。

初始GUI发现的窄窗越界及正文塌缩是产品问题，修复后保留强断言完整重跑；键盘焦点和最后固定标题等待是夹具问题，已分别使用CDP焦点模拟及真实失败节点修正。原package typecheck夹具在Windows触发`spawn EINVAL`且正确显示失败；当前直接spawn `npm.cmd`的兼容问题仍未修复，不算执行通过。最终自定义LSP验证不能替代此命令链路。

README、双语手册/更新日志、版本入口及[1.3.1验证记录](docs/VALIDATION_1.3.1.md)同步。旧1.3.0真实ZIP及发布SQL保留原版本/哈希/大小，1.3.1打包后再生成对应材料。全部GUI使用独立临时profile/项目和本地模型，不访问正常用户DB/Key/记忆/剪贴板或付费服务，无解包/NSIS/ZIP、云SQL、安装或Git发布。最终out已更新，正常退出旧实例后运行`.\run-experimental.cmd`；完整Windows/DPI、辅助技术及正式安装升级仍不在本轮认证范围。

## 34. 2026-11-10 / 1.3.1 光轨对话偏移、详情开合与长历史性能

用户继续报告光轨对话概率偏移、开合详情后移出窗口和1.3.0偶发无响应/崩溃。本轮在真实Electron复现布局及重复渲染问题：约1096px聊天外框内的隐式grid列被折叠长诊断撑至约94723px，历史与composer按该宽度居中；展开改变自动最小尺寸，收起再现偏移。页面整体宽度仍为1440px，不能只查document溢出。

- `workbench.css`为聊天及任务视口声明`minmax(0,1fr)`列，chat和composer可收缩、输入区最大100%；保留完整详情、内部滚动、既定两种风格和代码块局部横向滚动，不强制重置scrollLeft。
- `MessageRow`/`ActivityTrail`默认memo、稳定空集合及App的改写/文件/工作区回调，组件订阅`useLocale`保持即时翻译。新增`ToolCallDetails`，折叠不挂载正文且不做完整格式化，展开后一次计算参数并保留命令/输出/复制。`ExpandableText`活动正文按需生成；新结果仍刷新、展开节点及阅读位置保留，没有截短或删改历史。

最终Node/Web TypeScript、293文件Biome、main102/preload3/renderer2226生产构建、25个固定TencentDB源哈希及用户入口`package-win.cmd --check`33资源通过。定向Vitest3文件31项通过（1.55秒），未重跑完整Vitest。双语手册/日志、README、DESIGN及[验证记录](docs/VALIDATION_1.3.1.md)同步；实验out已重建，版本1.3.1、schema7永久迁移、政策修订号及原子图标不变。

新增`orbit-stability-smoke.mjs`最终11组、1次本地请求/80段SSE、48条测量记录（35布局快照/10可达性/3工具记录）、13张图通过，越界0、renderer异常/崩溃事件0。180条工具历史、每阶段8次输入下，最终保留基线→修复后空闲响应P95为105.7→11.0ms、流式200.7→9.4ms；累计JS执行643.1→16.7ms和2997.7→302.5ms，长任务8/33→0/0，折叠工具正文180→0。105条基线越界来自21个关闭样本各5个容器，不是105种Bug。

响应按input事件至双RAF计时，小样本P95恰为最大值，不是硬件到像素端到端延迟或固定收益承诺。流式布局/样式耗时并非全部下降，结束瞬时JS堆76.8→133.1MB，未做结束GC/长期稳态/峰值测量，不宣称内存普遍降低、无泄漏或全部崩溃已修复。合成图像字段仅作为大字段历史负载，不验证最终字段逐字相等、解码或真实视觉模型质量；脚本结束核对调用数及指定输出、错误，参数在展开时验证。新工具状态夹具改用合法新调用及首次结果，未改产品关联；最终800截图收回抽屉后再测，性能段不变，详见验证记录。

其后完整信息11组/6请求/35图、聊天滚动19项/160段，以及第33节文件栏/诊断8组/7请求含1worker、25图/36测量均重新通过，GUI串行。独立源码复核无阻断；独立视觉复核实际打开参考及8张指定图，补采后重新打开800px两图，确认聊天与输入区未推出窗口、收起后控件可读。没有为收尾重复设计detector，也不将历史全量数字计入此次结果。

全部使用独立临时profile/项目和本地模型，复制断言只拦截隔离renderer，不触碰正常用户DB/Key/记忆/剪贴板，无付费请求、解包/NSIS/ZIP、安装、云SQL或Git发布。原始`spawn("npm.cmd")`Windows兼容问题仍保留，完整Windows/DPI/GPU、第三方网关及长期崩溃原因未认证。正常退出旧实例后运行`.\run-experimental.cmd`；现有1.3.0包和SQL元数据不改标签为1.3.1。

## 35. 2026-11-10 / 1.3.1 输入框 Markdown/LaTeX 粘贴显示

用户要求保持1.3.1，粘贴Markdown、LaTeX及数学公式后在输入框直接显示格式，并能在设置开关。本轮沿用原有Marked、KaTeX、DOMPurify及两种风格，没有新增依赖；版本、schema7、永久迁移、政策修订号`2026-11-04.3`、原子图标及固定TencentDB源资源不变。

- `ChatView`保留挂载的原生textarea、草稿与undo栈，文字粘贴沿用默认插入，完成后在同一输入区显示有界格式预览。原文/眼睛图标切换，Esc、直接输入、Shift+Enter及Ctrl+Z/Y/V返回原生编辑路径；Ctrl+A仅选草稿，预览第一次Ctrl+X只转原文，右键转原文后使用原有编辑菜单。图片仍作为附件，程序设置/会话切换/发送清空复位预览，空及不支持的粘贴标记不会残留；重开设置不会抢焦点。
- `composer-markdown.ts`复用共享公式扩展，渲染前限制30000字符、1024个解析节点及128个公式。超限或解析失败保留完整来源并提示，不截短发送内容；代码不解读公式、无分隔符TeX不猜测。原始HTML转义、链接只显示文字、图片只显示替代文字，DOM插入前再净化，不触发远程媒体或跳转。共享行内公式修复转义美元误闭合并增加回归。
- `ui.preferences.composerRichPaste`默认开启，显式false持久保留，旧客户端缺省保存沿用当前值。设置 → 外观与语言 →“粘贴时显示 Markdown 和公式格式”即时生效并自动保存；预览高度为240px和30dvh中较小值、内部滚动，底栏使用现有主题和32px图标。格式预览与原文编辑是两种状态，并非可编辑公式结构的富文本编辑器；发送保留Markdown/LaTeX及内部空白，沿用原有首尾trim。
- README、双语手册/更新日志、DESIGN和[验证记录](docs/VALIDATION_1.3.1.md)同步。最终定向Vitest4文件25项通过（1.05秒），Node/Web TypeScript、295文件Biome、生产构建main102/preload3/renderer2227、25上游源哈希，以及用户入口`package-win.cmd --check`33资源/生产依赖/版本通过。未重跑完整Vitest，不使用历史全量或性能数字替代本轮证据。

新增`composer-rich-paste-smoke.mjs`最终真实Electron11组、1次本地模型请求、8张截图、6组布局矩阵全部通过，renderer异常/崩溃、服务端错误及禁用网络请求均为0。覆盖自动格式化、原文/预览、键盘与撤销/重做、选区替换、Ctrl+A/X与右键菜单、模拟中文组合输入、继续粘贴、设置即时/重载持久化及焦点、发送原文、惰性HTML/媒体和无效公式、超长回退、图片附件，以及简约/光轨各中夜1440、英日1040、中日800。原文发送断言曾把Responses文字content误作数组，已按真实协议修正且完整重跑；未改产品协议。独立源码复核提出的交互问题已修复并覆盖，最终复核无阻断。主流程实际查看4张代表图，另一名独立审查者逐张打开全部8张最终图，未见控件遮挡、公式不清或横向偏移；静态截图不能代替动态交互证据。

GUI使用临时profile/项目与本地SSE，合成ClipboardEvent/DataTransfer接浏览器原生insertText，键入、undo和组合经CDP，不触碰正常用户DB/Key/记忆或系统剪贴板。此证据不等于物理Ctrl+V、真实输入法、发送前IPC失败、完整DPI/GPU或辅助技术认证。未为收尾重复设计context/detector，无付费调用、解包/NSIS/ZIP、安装、云SQL或Git发布。实验out及内嵌文档已重建，退出旧实例后运行`.\run-experimental.cmd`；旧1.3.0包及发布SQL保持真实元数据。

## 36. 2026-11-10 至 11 / 1.3.1 待发送草稿持久保存

用户要求新对话和已有历史对话的所有待发送内容在切换、返回及重启后仍保留，只有手动删除或发送才清除。本轮保持1.3.1、schema7、全部永久迁移、政策修订号`2026-11-04.3`、既定图标及现有业务权限，保留此前未提交实现。

- `shared/composer-draft.ts`、`storage/repository.ts`及typed IPC/preload维护每会话草稿。`app_settings`中的`composer.draft.<sessionId>`保存原文、原文/预览状态、附件引用及通知合并回执，`composer.draft-attachment.<sessionId>.<id>`单独保存附件完整字节。保存校验引用和25MiB单附件边界，元数据与新增/移除附件在同一savepoint提交；不依赖原附件路径持续存在，不引入schema迁移。
- `renderer/src/lib/composer-drafts.ts`和`use-composer-draft.ts`将状态及待保存队列置于ChatView生命周期之外，切换工作区/会话或卸载组件不清草稿。修订使用UUID；迟到读取、保存或发送回执不得覆盖新输入。手动清空会持久保存清空结果，已发送消息的原有首尾trim行为不改变，草稿中的内部空白完整保留。
- `ChatService`在实际接受消息时，将消息插入与对应revision的草稿消费放在同一事务；接收前IPC或准备失败保留待发送内容。发送回执只清除匹配版本，不能删掉用户切换回来后新写的草稿；另一会话草稿不受影响。
- `desktop/composer-draft-flush.ts`及退出、界面重载、更新交接路径在销毁renderer/数据库前等待保存。保存失败取消退出/重载/交接，恢复可用窗口并显示可重试错误；普通关窗到托盘仍按现有行为。第24、26节曾将composer草稿作为重载阻塞，现由持久化flush处理。界面重载请求去重，实际`beforeunload`再次检查晚到的文件/历史消息/计划编辑；晚到的composer输入保存后经主进程重检任务、退出及更新状态。正常退出和正式更新退出取消旧重载意图，更新预检保存不会提前解除保护。
- 失败的Windows通知快捷回复先持久排队，合入目标会话草稿后按receipt去重；切换、reload、重启或删除已合并草稿不会再次追加。`SessionRetentionService`保护含草稿的会话及其父会话，显式删除会话仍清其草稿和附件；不是将未提交的结构化提问选择或文件编辑都变为会话草稿。

重载保护补丁前，草稿定向4文件67项通过。2026-11-11最后构建后串行重跑真实Electron专项：`composer-drafts-smoke.mjs`10组通过、4次启动/4次正常退出、3次本地模型请求、4张截图/4条测量，renderer异常、崩溃、服务端错误及禁用网络请求均为空，证据为`.impeccable/review/composer-drafts/result.json`。实际覆盖新旧会话各自原文、格式状态和附件、删除原附件后重启恢复、接受发送及迟到回执、新草稿竞争、接收前IPC拒绝、退出保存失败后重试、最后一次编辑随正常退出保存及通知合并不复活。两种风格、中文夜间/英文日间和1440/800宽度覆盖可读性；不是掉电、强杀、磁盘损坏或多实例并发写入的零丢失保证。

最后主流程重跑重载保护定向4文件39项通过（2.22秒），与先前草稿定向结果有重叠，不相加，精确命令见验证记录；独立只读终审无阻断。实际`interface-style-smoke.mjs`最终20组通过、2次启动、2次本地请求、40张截图、renderer异常0，证据为`.impeccable/review/interface-style-result.json`。风格重载恢复精确原文、公式预览和完整附件且未发送；保存失败保留窗口中新输入和原磁盘快照，重试成功。等待保存时新增的文件编辑在实际`beforeunload`拦下重载，窗口、原文件和未保存编辑均保留，清理后可正常切换；既有文件、历史消息、计划及运行中保护同时通过。此前一次已通过新增保护场景，后在主题/语言矩阵遇到`Page.reload`读到旧页面；夹具等待新页面代际后完整重跑，未改产品。

同一最终构建的完整格式粘贴回归11组通过、1次本地请求、8张截图、6组几何矩阵，异常/崩溃/服务端错误/禁用网络均为空，证据为`.impeccable/review/composer-rich-paste/result.json`。持久草稿加入后的首次失败是恢复的预览态隐藏textarea后旧夹具直接输入；脚本改为矩阵前主动清草稿并等待输入就绪，再完整运行，未修改产品来迁就夹具。README、中英文手册/日志及DESIGN已同步；真实GUI始终使用自有临时profile/项目及本地SSE，无正常用户DB/Key/记忆/系统剪贴板或付费模型访问。

## 37. 2026-11-10 至 11 / 1.3.1 原生公式与文档工具补齐

用户要求继续完成草稿，并联网查阅正常文档开发所需工具，解决Agent处理Markdown/LaTeX时缺少原生可编辑公式。本轮扩展既有`create_document`，没有要求用户安装Office、Pandoc或外部转换器。官方一手资料、格式能力矩阵、JSON例子及容量边界集中在[文档工具说明](docs/DOCUMENT_TOOLS.md)；应用仍1.3.1、schema7永久迁移和协议修订号不变。

- `main/documents/document-rich-content.ts`复用固定`docx@9.15.3`的`latexToMath`生成原生OMML，Markdown经受限Marked解析及`htmlToContent`转换为Word内容。新增`equation`、`rich_paragraph`、Markdown、代码、引用、目录、脚注、页眉页脚、页码、边距、原生图表及内嵌XLSX数据。已有正文、表格、本地PNG/JPEG及读取工具保留；回读可提供有限OMML线性摘要，不能以摘要验证分页或公式二维位置。
- DOCX支持上述能力及`patchDocument`模板填充；PDF支持公式、Markdown、富段落、代码/引用及页面配置，使用离线KaTeX/Chromium排版，不提供Office原生可编辑公式或本轮图表/目录/脚注块；PPTX新增可编辑原生图表，保留已有幻灯片/备注，明确拒绝新公式/Markdown/富段落块，不宣称三格式完全等价。
- 未知或不支持的LaTeX明确报错，不回退成图片/原文，也不提交半成品。普通代码保留字面公式符号，原始HTML转义，Markdown图片地址不读取，图片使用独立批准的工作区路径。不是完整TeX引擎，不加载任意宏包；格式扩展仍受Plan、profile、patch-only、审批、隔离、writer lease、取消及外部hash冲突保护。
- `document-template.ts`新增生产依赖`@xmldom/xmldom@0.8.15`作结构化XML检查。占位符须唯一、独占普通段落，可跨run；修订、书签、批注、字段、绘图、内容控件、分节等保护结构拒绝替换。宏和签名模板除文件名外，按XML命名空间检查content type及relationship声明，覆盖改名部件。媒体替换只支持明确尺寸/边距的单节单栏正文，使用实际可用宽高；文字/公式不受同一媒体布局限制。模板`font`用于新增的直接文字块，Markdown/列表沿用模板样式，代码及公式使用各自字体。默认另存，不承诺任意复杂Office模板无损往返。
- DOCX/PPTX图表保留嵌入数据工作簿，支持条形、柱形、折线、饼图；负值柱/条形数轴包含零，饼图保留类别图例。自定义页边距约束媒体。DOCX目录、页码是原生域，准确页码需在Word更新域。

最后模板声明保护补丁后，文档定向5文件100项通过（9.46秒）。首次完整Vitest为112文件通过/3失败/4环境跳过、1315项通过/6失败/10跳过（307.91秒），另有1条未处理清理拒绝；三个进程清理/取消相关文件在权限适当环境重跑3文件35项通过（15.18秒），无未处理错误。不能将首次命令说成全通过，重跑与全量重叠不相加。打包/图标8个Node文件共58个不同用例首次55通过/3因BuildCache的`mkdtemp EPERM`失败，原生复制文件随后4项通过，覆盖完58个不同用例；同样不是首次全绿。完整命令与证据路径见[验证记录](docs/VALIDATION_1.3.1.md)末节。

2026-11-11最后重载修复后，Node/Web TypeScript、Biome306文件（628ms）、`pnpm.cmd build`均通过，构建为main106/preload3/renderer2229模块及25个固定TencentDB源码哈希；用户入口`package-win.cmd --check`最终退出0，33项资源、生产依赖及1.3.1版本通过。实验out已更新；正常退出旧实例后可用`.\run-experimental.cmd`启动，不能将旧1.3.0安装包当成包含本轮源码。

真实文档Electron专项在最终构建后重跑，`.impeccable/review/v131-document-authoring-1794359279344/result.json`12项通过、33次Agent请求/0次辅助请求、5张截图；DOCX含8个OMML、15个关系及1套图表/工作簿，填充模板15个关系及1套图表/工作簿，PPTX20个关系及1套图表/工作簿，两份PDF各2页。此前一次调试端口9401在权限受限环境中未就绪，未产出结果；权限适当后重跑通过。

前一次成功文档运行的`.impeccable/review/v131-document-authoring-1794317520545/word-render/result.json`单独记录真实Word COM：原稿8公式/3页/1脚注，模板1公式/1页/2脚注；实际把首公式编辑为`z^2+1`、保存、重新打开后原生公式保留，Markdown空白由Word实际读回核对。Word仅用于开发QA，脚本为`scripts/document-office-render-smoke.ps1`，不是产品运行依赖。视觉检查发现连续PDF独立公式拥挤，已补充间距及分页保护并重渲染；Word斜体边界疑似少空格经XML、回归和Word原生读取确认保留。独立审查实际查看8张PNG（6张文档含修复后PDF和Word、2张composer），无阻断；PDF嵌套列表留白偏大为非阻断观察。主流程还实际查看最终构建的光轨重载后预览/附件、晚到编辑保留及最新公式PDF第1页共3张代表图，内容可读、主要控件和公式间距正常。

2026-11-11当前构建的`node scripts/document-asar-smoke.cjs`最新重跑退出0，核对包内原生OMML/Markdown/图表/工作簿、KaTeX MathML、DOCX/PPTX制作和隔离依赖闭包，并通过离线中英OCR、PDF页面及旧DOC检查，禁用宿主回退/外网。首次受限执行因Electron `install_dir_access.cc`报sandbox token ACL无法读取运行时而退出2147483651；未修改ACL或node_modules，同一命令经适当执行权限重跑通过。未生成正式包或安装器，此证据不等于完整安装器验收。

新增直接依赖后，pnpm报告已安装importer元数据与清单不同步；一次离线install因无TTY拒绝移除modules而中止，lockfile-only成功，实际生产依赖闭包解析与上述测试通过。最后检查使用进程级`pnpm_config_verify_deps_before_run=warn`，没有删除node_modules、手改安装元数据或永久关闭校验。后续开发应在允许的终端中正常同步依赖，不要隐去此环境边界。

README、双语手册/日志、tools提示、第三方清单及本交接已同步。通用工具提示另校正TencentDB主备记忆分析模型的说明，未修改固定官方提示词。全部桌面/Office验证只操作自建临时profile和合成文档，不读取正常用户DB/Key/记忆/剪贴板，不调用付费模型。没有生成新的NSIS/ZIP、安装/升级/卸载、执行云SQL、Git提交或推送；旧1.3.0发布材料仍保留真实元数据，完整Windows/DPI/Office/付费模型及长期崩溃矩阵未认证。

## 38. 2026-11-11 / 1.3.1 按文件夹批量管理会话

用户要求保持1.3.1，在设置中按工作文件夹批量勾选会话并归档或删除。入口为设置 → 会话与数据 → 按文件夹管理会话；保留既有单会话菜单、归档恢复及自动清理规则。schema7、永久迁移、政策修订号`2026-11-04.3`、原子图标及已有修改不变。

- `renderer/src/components/SessionManagementSettings.tsx`提供工作文件夹、未归档/已归档/全部范围、主会话标题搜索、逐项复选、跨页全选、批量归档/恢复/删除及逐项结果。每页50项、列表独立滚动；翻页保留选择，切换文件夹/范围/搜索清空选择。包含仅有归档记录的文件夹及无工作区会话。
- `renderer/src/lib/session-management.ts`独立读取完整分页元数据，不能依赖侧栏bootstrap/delta当前加载的会话子集。每个父ID的两种归档范围和各分页须形成同一目录revision及完整计数的稳定快照；仅revision漂移时废弃该父ID的全部页重新读取，最多3次完整尝试，以容纳切换当前会话更新lastOpened的正常变化。total、身份或重复cursor错误立即拒绝；稳定revision下仍严格核对覆盖计数，持续漂移也提示刷新，不可放松确认范围。操作以主会话为选择单位，核对其全部后代；不同worktree目录的子任务仍随父会话处理，确认框显示实际主子数量。
- 批量更新/删除沿原IPC传递`SessionBatchTarget[]`，仅含ID、父ID、工作区及归档状态。`main/sessions/session-batch-guard.ts`在修改前同步精确核对整树，删除时复用`ChatService.removeSession`已有停止和快照await后的守卫；新增、移动或身份变化抛错，允许本次递归已删除的成员缺失，不能把移到树外但仍存在的成员当已删除。固定错误在主进程本地化后再由Electron包装。
- 复用现有更新/删除API语义：归档拒绝忙碌树、保留草稿并暂停关联定时任务，恢复不自动重新启用定时任务；永久删除先停止并等待任务，清理消息、草稿、附件及应用快照，保留项目文件。不得用新增界面绕过现有快照失败、停止失败或写入保护。
- 按项执行保留成功结果，失败原因逐项可见且继续保持勾选供重试；执行期间设置导航和关闭入口禁用，防止结果在处理中被卸载。README、双语手册/更新日志和DESIGN同步。

本轮定向Vitest分开运行7文件、100个不同用例通过：renderer helper22项、主进程guard20项（含5项真实SQLite/ChatService集成）、相邻会话/保留期/草稿/导航5文件58项。独立复核重复的5项集成不另加，没有重跑完整仓库Vitest。最后Node/Web TypeScript、Biome311文件（456ms）、生产构建main107/preload3/renderer2231模块及25个固定TencentDB源哈希通过；`package-win.cmd --check`退出0，33项资源、生产依赖及1.3.1核对通过。pnpm importer元数据警告仍在，检查只使用进程级`pnpm_config_verify_deps_before_run=warn`，不删除node_modules或永久关闭校验。

最终真实Electron专项`scripts/session-management-smoke.mjs`11/11组通过，2次启动及2次正常退出，1次真实本地SSE请求、12张截图及12条几何记录；renderer异常、崩溃、服务端错误及外网请求均0。255个主会话跨200条IPC分页和六个UI页全选、207个混合状态/工作区后代、全部归档/恢复、草稿及附件完整字节、任务暂停、208项整树删除、运行根/子项真实取消、逐项失败重试、目录刷新恢复和处理中导航保护均通过。共删除210个ID，SQLite最终schema7/integrity ok/foreign key无违例/孤立草稿0/剩余261个会话。目录错误页仅采集状态几何，不假称存在正常列表行断言。

桌面实测曾发现lastOpened更新目录revision后，255项归档中1项误报变化，已按上文稳定快照重读修复并覆盖；另有首次受限启动及三次UUID/确认框等待夹具失败。五份失败JSON均保留，最终证据为`.impeccable/review/session-management/result.json`，不将首轮说成全通过。独立审查者重新实际打开全部12张最终截图，两种风格、中英文、日夜和1440/800宽度及确认/失败状态无阻断；主流程另查看最终800px光轨和英文确认两图。仅只读视觉复核，不增加测试次数。

完整命令、失败证据及边界见[1.3.1验证记录](docs/VALIDATION_1.3.1.md)的“按文件夹批量管理会话”补充节。本轮不提供整批事务回滚或性能收益承诺，未认证全部Windows/DPI/GPU及辅助技术矩阵。只使用自建临时profile/项目和本地SSE，进程/临时目录已清理，无正常用户DB/Key/记忆/剪贴板或付费请求访问；没有正式打包、安装、发布、云SQL或Git提交/推送。实验out及内嵌手册已重建，正常退出旧实例后运行`.\run-experimental.cmd`；最后仅补记本交接及验证记录，不为其重复构建。

## 39. 2026-11-11 / 1.3.1 供应商排序与模型星标

用户要求保持1.3.1，在设置中长按拖动供应商排序，每个模型可星标；所有模型选择入口顶部显示可折叠星标分组，使用“模型 ID（供应商名）”，聊天菜单内也可排序及星标，偏好跨重启保存。保留schema7、永久迁移、政策修订号`2026-11-04.3`、既定图标及此前未提交修改。

- `shared/model-catalog.ts`定义仅含`providerOrder`和`starredModelIds`的偏好，存于既有`app_settings`键`ui.modelCatalogPreferences`。顺序使用供应商配置ID，星标使用`ModelConfig.id`而非网络Model ID或显示名，同一Model ID在不同供应商或不同配置中可分别收藏。读取规范化去重并剔除不存在ID，新供应商按原仓库顺序追加；删除供应商/模型时在同一事务中清理已保存偏好，未保存过偏好时不凭空创建记录。
- `main/providers/model-catalog-service.ts`沿typed IPC/preload提供读取、移动单个供应商和设置单个模型星标。主进程严格验证字段、ID和目标存在性，每次操作合并最新偏好，只写这一设置键；不重排`Repository.listProviders()`、模型表或Key优先级，不更改会话当前模型、审批/压缩/记忆主备配置、Agent覆盖或默认模型回退。
- `renderer/src/lib/model-catalog-store.ts`与`components/ModelCatalogPreferences.tsx`在renderer根共享一份外部store，串行提交精确变更并发布已保存回执，设置和全部模型入口同步。迟到读取不得覆盖较新的提交；读取/保存错误保留可见反馈和重试，不将失败当作已保存。删除模型/供应商成功后刷新偏好并作废旧操作及旧读取；刷新失败后的重试重新读取，不重复提交已删除目标。排序和星标自动持久保存，其他模型表单仍按原保存按钮提交。
- `use-provider-order-drag.ts`用于设置供应商列表和模型菜单标题行，按住340ms后才开始拖动，提前明显移动保留普通滚动；支持纵向及窄窗横向排列、边缘滚动、有效区域内放置、取消/失焦清理及拖后点击抑制。仅实际横向flex列表使用横轴，普通block菜单使用纵轴。排序手柄提供Alt+方向键，Esc取消进行中的拖动；加载/保存期间不开始新排序。保存期间用`aria-disabled`及事件守卫保留已聚焦手柄/星标的焦点，连续键盘排序无需重新聚焦。
- `ProviderSetup.tsx`显示排序手柄及模型星形图标；共享`ModelPicker.tsx`为聊天、新建会话、审批主备、压缩全局/会话/备用、子Agent及记忆分析主备提供顶部“星标模型”折叠组和普通供应商组内的星标按钮。星标行按供应商展示顺序及该供应商原有模型顺序显示，主标签用网络Model ID和供应商名，次行保留显示名。点星标不选模型、不关菜单；点模型才调用原选择回调。
- 星标展示必须沿用该入口的可用模型范围，禁用模型不能借星标变为可选；Agent及记忆入口原有能力筛选、备用记忆排除主模型等规则继续保留。暂时不可用仅隐藏，重新可用时恢复展示，真正删除配置才清偏好。保留ModelPicker的`onClear`及周边“使用当前模型”、继承主会话、清除备用等原入口，不因取消星标清空模型选择。星标组折叠是界面状态，不扩大为跨重启保存折叠状态的承诺。

README、双语USER_GUIDE/CHANGELOG及本交接已同步。最终Node/Web TypeScript通过、Biome320文件通过（1002ms），定向Vitest8文件146项通过（2.84秒），包含共享store12项；与此前142项等重复运行有重叠，不相加。生产构建main109/preload3/renderer2236模块和25份固定TencentDB源码哈希通过；`package-win.cmd --check`退出0，33项资源、生产依赖及1.3.1版本通过。pnpm importer元数据警告保留，验证仅使用进程级`pnpm_config_verify_deps_before_run=warn`，没有删除node_modules或永久关闭校验。

最终`scripts/model-catalog-smoke.mjs`完整退出0，10/10组通过：10个不同模型入口及重启后的Chat共11份入口记录，2次启动及2次正常退出，1次本地Responses请求按供应商B正确发送同一网络Model ID，10张截图及11条几何记录。renderer异常、崩溃、服务端错误和非本地网络请求均0；SQLite schema7、integrity ok、foreign key无违例。真实CDP长按/移动覆盖设置、菜单中间供应商上下移动、800px横向设置列表，另有短点、Esc、连续Alt+Down/Up保焦、星标不选模型/不关菜单、主备过滤、精确失败重试、删除失败目标后重新读取恢复，以及重启、重命名、删除与空星标组。

两次先前失败单独保留：`attempt-1-keyboard-focus/result.json`揭示保存时原生disabled导致真实连续排序丢焦，产品已按上文修复；`attempt-2-provider-load/result.json`为重启后设置异步加载未等待的夹具问题，修正等待后完整重跑。目录均在`.impeccable/review/model-catalog/`，最终证据为该目录的`result.json`，不是历史`failure.png`。主流程及入口审计者均实际逐图打开全部10张最终截图，简约/光轨、中英、日夜、1440/800宽度及失败状态无阻断的遮挡或越界；检测器本轮只执行一次，结果为`.impeccable/review/model-catalog-detector.json`中的空数组。

独立终审采用未继承对话历史的通用代理替代当前工具未暴露的专用finish reviewer，实际逐图打开同一10张截图、抽查9个源码模块及设计/检测/验证证据，结论`ship`、material fixes为空；记录为`.impeccable/review/model-catalog-finish.md`。审查没有重启GUI或重复测试，不计新增测试次数。额外Agent回归曾有重载代际等待失败，修正后一次功能断言通过但4张截图被首次手册遮挡，两次均已单独归档，不作为最终视觉验收。补齐手册关闭及主题持久化等待后的最终`scripts/agent-selection-smoke.mjs`退出0，10组通过、8次本地模型请求、5次重载、4张有效截图；显式子Agent模型选择、继承主会话、角色限制、禁用排除及只读边界均通过。最终证据为`.impeccable/review/agent-selection-result.json`，`normalExit:true`、`temporaryRemoved:true`、`failure:null`；审计者逐张查看4张截图，主流程另复核英文日间模型编辑与新建会话两图，无手册遮挡且主题正确。测试进程与自有临时数据已清理；该回归仅适配验收脚本，没有后续产品改动，无需重建。

本轮沿用既有DESIGN.md、设计sidecar及原子图标，没有新增发布位图或更换视觉系统。所有桌面验证仅使用自有临时profile、项目、合成Key及本地SSE；完整模型目录专项的测试进程和临时数据已清理，无正常用户DB/Key/记忆/系统剪贴板或付费模型访问。没有正式打包、安装、升级、云SQL、Git提交、推送或发布；实验out和内嵌手册已重建，正常退出旧实例后运行`.\run-experimental.cmd`。完整命令、后续回归及验收边界见[1.3.1验证记录](docs/VALIDATION_1.3.1.md)的供应商排序与模型星标补充节。

## 40. 2026-11-11 / 1.3.1 已有安装包的发布 SQL

维护者已自行打包，并要求读取SHA与大小生成发布SQL。新增`supabase/publish-release-1.3.1.sql`，保留原`publish-release.sql`的1.3.0历史公告及真实元数据。新文件按既有`public.mingshen_app_releases`和0003迁移写入1.3.1 ZIP公告，`on conflict (version)`可重复执行；下载地址仍为`REPLACE_WITH_PUBLIC_HTTPS_ZIP_URL`，须维护者上传相同ZIP后填写公开HTTPS直链，再在Supabase SQL Editor手动执行。

已读取并实际计算`apps/desktop/release-artifacts/MingshenHarness-1.3.1-x64.zip`：293688365字节、SHA-256 `d1f65003f805f2c854c2095d097a0f70ff9d67953ab55e06f32854793b6e6dd3`，与该包`.zip.json`和`.zip.sha256`一致。ZIP根目录只有`MingshenHarness-1.3.1-x64.exe`，解压长度293702335字节，与旁置EXE大小一致。Supabase README、部署说明及1.3.1验证记录同步实际产物状态；此前“本轮未打包”的段落为对应开发阶段记录，不能改写成智能体生成了安装包。

本轮不改产品、版本、schema或政策修订号，不重新打包、安装、上传、执行云SQL、提交或推送；下载地址尚未提供，未验证远端托管或云端发布。重新构建或替换ZIP后必须重新生成其SHA/大小，不能复用本次值。

## 41. 2026-11-11 / 1.3.2 Gemini与DeepSeek缓存适配

用户明确要求升级至1.3.2，联网调研并适配Gemini、DeepSeek缓存，更新内嵌文档。应用版本入口已更新；保留schema7、永久迁移、协议修订号`2026-11-04.3`、原子图标及既有未提交修改。维护者的1.3.1安装包和SQL保留真实历史元数据，本轮不生成正式安装包或执行云SQL。

- 供应商模型体系新增`gemini`、`deepseek`。`main/providers/prompt-caching.ts`按精确官方HTTPS地址与协议自动识别，不凭模型名猜测；网关须显式选择体系并支持原生字段透传，`other`可覆盖自动识别。Gemini Chat使用`/v1beta/openai`，DeepSeek Chat使用根地址、`/v1`或`/beta`，Responses根地址或`/v1`，Anthropic使用`/anthropic/v1`；应用自行追加具体端点。地址校验只增加上述官方例外，保留凭据、查询、锚点等拒绝规则。
- 两者自动模式采用服务端隐式缓存，不注入OpenAI缓存键、Claude断点或创建收费Gemini显式缓存资源。模型体系不转换协议；OpenAI/Claude既有缓存配置继续保留。界面提供双语配置说明及不匹配提示，保存后下一运行生效。
- `provider-native-state.ts`仅保存供应商实际返回的完成状态：Gemini Chat消息/工具的`extra_content.google.thought_signature`，DeepSeek Chat的`reasoning_content`、Responses明文reasoning项及Anthropic thinking内容块。回放绑定供应商配置、模型ID、协议、完整端点及认证方式作用域，核对正文与工具标识/参数/顺序；格式、大小、内容、完成或取消检查不通过则不用原生状态，不从UI思考文字补造。没有官方单Key绑定依据，不因为同配置轮换Key主动丢弃续接字段。
- ChatService按成功轮次持久保存原生状态并在失败重试时清理半截状态。Gemini流式签名可晚于finish，最终消息快照只补齐已流式输出的尾部；DeepSeek合法`reasoning_content:null`占位不清除已捕获字符串，`insufficient_system_resource`和`aborted`按未完成处理，不执行该轮工具或保存原生状态。Token Saver保留对应完整消息与工具配对，源指纹及压缩复用指纹包含状态摘要；独立文本摘要过滤`provider_state`，光轨不显示其元数据。上下文压缩仍可合法重建历史，不为缓存无限保留原文。
- 用量解析兼容DeepSeek命中/未命中及Gemini原生usage别名，标准字段优先，明确0与未知分开；缓存输入不重复累加，原生Gemini输出备用值纳入已报告思考token，畸形或冲突计数不拼成命中。DeepSeek思考开关按各协议映射，等级未选择保留API默认；Responses不请求OpenAI专有加密include。

README、SECURITY、第三方应用版本标记、10份双语内嵌文档及新增[供应商缓存说明](docs/PROVIDER_CACHING.md)已同步。研究只依据官方文档和官方ADK源码，来源与核查日期在该说明中；缓存最低长度、有效期及路由由厂商决定，旧历史缺失的字段不能追溯补齐，不承诺固定缓存率。本地会话会保存DeepSeek实际返回的明文推理与Gemini不透明签名，隐私政策已区分会话内容和凭据加密，不新增云端接收方。

实际源码、构建、桌面证据与失败重跑记录已写入[1.3.2验证记录](docs/VALIDATION_1.3.2.md)，不以前轮数字替代本轮结果。测试只用自建临时profile、合成Key及本地SSE；不访问正常用户DB/Key/记忆/剪贴板，不调用付费模型，不生成NSIS/ZIP、不安装、不上传、不提交或推送。真实供应商的缓存命中率、账单、TTL/路由和全部网关兼容仍须实际接口验证。

最终Node/Web TypeScript通过，Biome323文件通过（630ms）；生产构建main110/preload3/renderer2236模块及25份固定TencentDB源码哈希通过，`package-win.cmd --check`退出0，33项资源、生产依赖与1.3.2版本通过。稳定源码的完整串行Vitest用捆绑Node24.22.1绝对路径直接启动，123文件通过/4跳过，1544项通过/10跳过（212.11秒）。首轮最终快照补尾失败已修复；第二轮既有TencentDB junction夹具5000ms超时并EBUSY，实际worker为系统Node24.19.0；改为捆绑Node直接启动后该文件39/39及上述完整重跑通过，没有提高超时、改写链接测试或断言已证明上游Node缺陷。前后定向数字有重叠，不相加。详细日志及运行时区别保留在验证记录。

真实Electron供应商缓存专项13/13组通过，34次普通Agent本地SSE请求（不含标题辅助请求），2次启动/2次正常退出/0强制，错误、崩溃和意外外网均0，自有profile已清理。覆盖四种体系保存/新建/重启、协议和精确地址识别、原有OpenAI/Claude回归与usage未知/零值；12张简约中英日夜截图均实际查看。先前IPC-only fixture未刷新React列表的失败单独保留，补充重载后完整通过。主流程另发现Base URL旧提示仍要求全部以/v1结尾，已修正创建/编辑两处中英文并重建；新增`scripts/provider-cache-smoke.mjs --screenshots-only`最终复核12张同矩阵截图，普通模型请求0、1次正常退出、错误/崩溃/意外外网0、临时数据已清理。审查者逐图查看，主流程另开两张代表图确认新文案正确且无越界；detector本轮仅一次为空，不认证光轨或全部DPI。实验out和内嵌文档已更新，正常退出旧实例后运行`.\run-experimental.cmd`。

TencentDB失败夹具的`%TEMP%\mingshen-tencent-memory-nV6tcn`及`mingshen-tencent-memory-outside-FnQoOp`两个合成目录保留。已验证junction目标，递归及更窄非递归清理均被自动审批策略在执行前以`blocked by policy`拒绝，未删除，也不得换工具继续尝试绕过；不影响最终源码及构建。准确路径、失败/成功证据及当前边界见1.3.2验证记录。

## 42. 2026-11-11 / 1.3.2 表格单元格富内容与原生公式

用户已确认正文中的Word原生公式可用，要求解决表格只能放纯文本的问题，版本保持1.3.2。`document-authoring-schema.ts`的表格单元格现在兼容原字符串和严格的`{"blocks":[...]}`对象，后者支持paragraph、rich_paragraph、equation、markdown、list、code及quote。每格最多50块、合计20,000字符，子内容计入全局1,000块/500,000字符及模板替换的总量；拒绝单元格position和未支持块。字符串继续按字面输出，不自动猜测Markdown或LaTeX。

`document-author.ts`复用已有DOCX块构建，将公式作为OMML写入真实`w:tc`，保留行内混排、多段、列表、代码、引用、链接、脚注及Markdown生成的嵌套表；确保单元格最后有段落。普通字符串表头沿用加粗，结构化表头按显式run格式。PDF支持对应富内容排版，但不支持脚注；PPTX对象单元格明确拒绝，不静默转成纯文本。模板替换复用相同结构和限制，原有文件审批、writer lease、原子写入及失败保留旧文件等边界不变。PDF实图检查另外修复了方框公式的边框、独立公式对齐和公式中文字的字体。

`tool-registry.ts`及内置`resources/prompts/tools.md`已暴露能力、限制和完整JSON示例，README、文档工具说明、中英文手册和更新日志同步。固定TencentDB提示词及25份上游来源未修改。本轮不改schema7、永久迁移、政策修订号或原子图标。

最终定向Vitest5文件118项通过（4.85秒），包含新表格专项17项和实际工具网关回归；Node/Web TypeScript通过，Biome324文件通过（713ms）。生产构建main110/preload3/renderer2236模块、25份固定TencentDB源哈希通过；`package-win.cmd --check`退出0，33项资源、生产依赖与1.3.2版本通过。没有重跑或借用缓存适配轮的1544项作为表格验证。

真实Electron文档专项退出0，15组通过、47次本地Agent请求、辅助请求0；表格夹具含12×2外表和2×2嵌套表，共28个OOXML单元格，10个公式全部位于单元格内，覆盖分式、方框、cases、积分、点标记、中文及行内混排。模板夹具有3个公式、其中2个位于表格，原有及新增3条脚注关系保留。成功证据为`.impeccable/review/v132-document-authoring-1794400392623/result.json`。本轮实际查看全部7张专项图片，其中6张为PDF页面、1张为DOCX语义预览；语义预览不算Word排版验收。

随后Word COM专项退出0，实际识别表格10个原生公式，修改第2行第2列公式为`t^2+2`、保存并重开后仍有10个表格内公式；模板中的2个表格公式也被Word识别。实际查看Word导出的全部6页PNG，原表、编辑后副本、模板、正文公式和Markdown均无阻断性缺字、遮挡或越界。证据为上述目录`word-render/result.json`及同目录PNG。捆绑Windows运行时不含LibreOffice，受限PATH下的`render_docx.py`明确因找不到soffice失败，记录在首次证据目录`v132-document-authoring-1794400006999/libreoffice-render.log`；本轮使用Word排版验证，不冒称LibreOffice或全部Office矩阵通过。

两次早期Electron尝试因PDF提取的兼容汉字未做Unicode规范化而未匹配中文断言，分别保留在`v132-document-authoring-1794400006999`和`v132-document-authoring-1794400190672`。第二次补充保存PDF、提取文本和页面后确认中文可见；校验改用NFKC，PDF中文字使用正文字体，同时依据实图补齐上述方框和对齐。第二次有`failure.json`，第一次仅有生成到失败前的证据和终端错误，不能称首次全通过。详细命令、修复及边界见[1.3.2验证记录](docs/VALIDATION_1.3.2.md)。

仅使用自建临时profile、项目、合成Key及本地模型服务；Word只操作生成夹具及其副本。脚本退出0并完成finally清理，不据此编造未采集的正常退出或网络计数。没有访问正常用户DB/Key/记忆/剪贴板，没有付费请求、正式打包、安装、升级、云SQL、Git提交或推送。实验out及内嵌文档已重建，正常退出旧实例后运行`.\run-experimental.cmd`。

## 43. 2026-11-11 / 1.3.2 Google Gemini 原生协议

用户要求保留1.3.2，在Messages、Responses、Chat Completions之外支持Google Gemini原生协议。新增`gemini_generate_content`与`x_goog_api_key`，官方Base URL为`https://generativelanguage.googleapis.com/v1beta`；模型ID接受纯模型名或`models/`前缀。原生网关可使用以`/v1beta`或`/v1`结尾的地址，保留已有URL及鉴权头校验。设置创建/编辑供应商均提供第四协议及Google鉴权，原生体系固定Gemini；现有共享模型选择器直接使用该供应商配置，覆盖主会话、子Agent、审批、压缩及记忆分析主备入口。

- `main/providers/gemini-format.ts`和`gemini-stream.ts`处理模型路径、思考配置、严格原生Part校验和SSE；`model-stream.ts`构建systemInstruction、contents/parts、generationConfig、parametersJsonSchema及AUTO/NONE工具配置。支持文本、图片、音频、PDF输入，其他文档沿现有解析/文字回退。没有新增Vertex AI、Interactions、输出媒体或收费显式缓存资源。
- 按返回顺序保存完整model Parts，包括thought摘要、空文本、签名位置和functionCall可选ID；本地内部ID用于工具配对，不将虚构ID发送给Google。同名工具按调用原顺序生成functionResponse；缺结果、重复结果或身份冲突时在请求前报错。估算运行中历史允许暂未执行的调用，实际请求仍严格要求配对，修复工具执行前recordResponse估算报未回答调用的问题。
- 只有完整STOP成功轮次可保存原生状态并执行工具。输出耗尽、安全拦截、畸形/截断或取消均明确失败，不执行未完成工具、不保存半截状态。作用域仍绑定供应商、模型、协议、端点和鉴权配置，并核对可见消息及工具内容；正常退出/重开可精确续接。
- 空或auto沿API默认思考；2.5 Flash可none映射thinkingBudget0，2.5 Pro拒绝关闭，不把2.5等级猜成budget；3及以上按用户选择发送thinkingLevel和includeThoughts，可用等级仍由模型决定。缓存使用隐式前缀模式，native usage进入现有Token Saver与缓存诊断。
- 当前schema从7升8，新增永久迁移扩展providers协议/鉴权CHECK，不改写V1–V7。迁移关闭外键后事务重建父表，事务内检查foreign_key_check，失败回滚并恢复外键；保留供应商、密文Key、模型、会话、消息及设置。各历史schema升级、重开和失败回滚已覆盖。

官方调研实际读取Google GenerateContent文档、v1beta discovery与官方JavaScript SDK；来源和参数边界见[供应商缓存说明](docs/PROVIDER_CACHING.md)。README、SECURITY、双语手册/更新日志/隐私政策同步，政策修订号`2026-11-04.3`、既定图标和25份固定TencentDB上游不变。

最终Node/Web TypeScript和Biome327文件检查通过。捆绑Node直接完整串行Vitest退出0：125文件通过/4跳过、1603项通过/10跳过（177.84秒）；此前定向测试与其重叠，不相加。生产构建main112/preload3/renderer2236模块和固定TencentDB源哈希通过；`package-win.cmd --check`退出0，33项资源、依赖及1.3.2版本通过。

真实Electron专项`scripts/gemini-native-smoke.mjs`最终8/8组通过，2页模型发现、1次连接测试及4次普通Agent本地SSE请求，辅助请求0；2次启动/2次正常退出/0强制，错误、崩溃和意外外网均0，临时profile及项目已清理。验证同名文件工具的真实执行、精确签名Parts及结果配对、缓存/思考用量、正常重启后续接、MAX_TOKENS不执行工具/不存原生状态，以及schema8/integrity ok/foreign key无违例。最终证据为`.impeccable/review/v132-gemini-native-1794405351010/result.json`，主流程实际查看全部5张截图，覆盖简约/光轨、中英、日夜、800/1040宽度；无阻断性遮挡或水平越界，未认证全部DPI及辅助技术矩阵。

首次桌面尝试误将未配置供应商的首次配置页当成主界面，等待不存在的设置按钮超时；其失败证据保留在`v132-gemini-native-1794405243486/result.json`。脚本改为直接使用已存在的配置表单后完整重跑通过；不是产品缺陷，不将首次尝试说成全部通过。具体命令、定向范围及边界见[1.3.2验证记录](docs/VALIDATION_1.3.2.md)。全部接口为本地合成服务，未验证真实Google账户、付费请求、实际缓存率或所有网关。未生成NSIS/ZIP、安装、执行云SQL、Git提交/推送或发布。正常退出旧实验实例后运行`.\run-experimental.cmd`使用已重建实验版。

## 44. 2026-11-12 / 1.3.2 private 源码留档与新仓库准备

用户要求检查仓库、维护 `.gitignore` 并更新 README，为后续创建新仓库做准备。保持1.3.2及全部已有未提交实现，不改供应商、发布服务、应用代码、许可、Git remote 或历史。

- `.gitignore` 补齐 `.tmp-*` 文件、根 `tmp/`、构建缓存、QA报告、本地两种项目记忆、SQLite及旁文件、环境秘密和私钥/签名凭据。依赖、安装包和原生沙箱EXE继续忽略；示例env、正式原子图标、LSP、TencentDB源码/生成资源、文档和合成夹具继续留档。
- README 改为当前1.3.2能力入口，集中说明开发与实验启动、四种协议、记忆与数据边界、检查/打包命令、仓库结构、留档规则、历史验证来源及现有`UNLICENSED`状态。累积版本细节保留在更新日志和验证记录，不丢弃历史证据。
- 新仓库地址尚未给出，本轮不创建远程仓库或推送。若后续独立分发，需单独核对`release.ts`、GitHub OAuth及Supabase更新配置；修改remote不会自动改变应用服务。

检查范围为当前候选文件及Git对象大小，不是完整历史秘密审计。现有最大已跟踪文件和历史最大blob均为LSP的`typescript.js`（9,112,572字节）；未见超过100MB的历史blob。候选文本中的常见凭据格式初筛仅命中7处合成URL测试数据，已核实；没有读取正常用户数据库、Key或项目记忆内容。文档所列1603项等应用检查仍是2026-11-11的历史证据，本轮不重复构建、应用测试或打包，不执行云SQL、提交、推送或删除本地文件。

本轮静态核对通过：50个应忽略路径及34个应保留路径全部符合预期，`git ls-files -ci --exclude-standard`为空，临时ICO仍在磁盘但不再成为未跟踪候选；645个已跟踪条目及68个未跟踪候选中共712个现存文件，没有大于100MiB的候选文件（差1为此前已有源码删除）。README的29个本地链接全部存在，根包/桌面包/发布常量均为1.3.2，启动及检查脚本名有效。`git diff --check -- .gitignore README.md AGENT.md`通过，仅有既有LF/CRLF转换提示；没有因规则变更取消跟踪或删除任何源码与资源。

## 45. 2026-11-12 / 1.3.2 公开仓库 README

用户准备公开新仓库，要求将README从private留档入口调整为面向公开访客的项目说明。保留1.3.2、现有图标、`.gitignore`和全部已有修改；未获提供新仓库地址或变更许可的指令，因此不编造下载/仓库地址，不修改发布配置或`UNLICENSED`状态。

README使用已跟踪的正式PNG图标，增加页内导航与功能对照，整理安装版/源码快速开始、执行环境、四种模型协议、草稿/项目记忆、数据与安全、开发检查、打包、仓库结构和问题反馈。移除首页的private留档定位、建新仓库操作及本轮检查流水，保留实际能力限制、第三方来源和许可说明；历史验收数字继续以验证记录为准。本文第44节为上一轮留档检查历史，不据此将公开准备阶段仍描述为private首页。

本轮只修改README及本交接，不更改应用代码、版本、依赖、许可或远端，不创建仓库、上传、提交、推送或生成安装包。验证范围为Markdown本地链接/图标/页内锚点、版本与脚本一致性和差异空白检查，不重跑应用测试或宣称新安装包已验收。

静态检查通过：使用现有Markdown解析器核对35个本地文档链接、5个页内锚点及1张正式图标，无失效目标；图标不受忽略规则排除，根包/桌面包/发布常量仍为1.3.2，README列出的pnpm脚本及启动文件存在。首页不再含private留档定位或上轮检查流水。`git diff --check -- README.md AGENT.md`通过，仅提示既有LF/CRLF转换。

## 46. 2026-11-12 / 1.3.2 本地体积审计与清理受阻

用户要求核对并清理无用文件及临时测试输出。接手时`git status --short`为空。只读递归统计不跟随junction/symlink：共15,822,801,095字节（14.736 GiB）、64,810文件。此为文件逻辑长度合计，不是硬链接去重后的物理占用；`.git`仅约11.9 MiB，712个已跟踪文件合计34,257,814字节，不应通过删源码或改写Git历史瘦身。

已核对91个可回收目标，共7,981,209,048字节（7.433 GiB）、12,129文件，均受Git忽略、无已跟踪后代、无链接或外部目标。主要为仓库根`tmp/`中的五份1.2.1打包验证副本、下载缓存和合成profile（共6.245 GiB），两份旧`win-unpacked/`及失败解包目录，明确由脚本生成的桌面/通知/图标测试profile、临时截图/ICO/本地化输出，以及三个早期profile中可再生成的Chromium缓存。三个早期profile的来源未完全确认，因此其数据库、扩展、快照、配置及其他非缓存文件保留；没有读取数据库或凭据正文。

自动审批审查先后拒绝批量递归清理与单个明确旧打包验证目录的`Remove-Item -LiteralPath ... -Recurse -Force`，均在执行前返回`blocked by policy`，没有更具体原因。**本轮未实际删除任何文件，不能报告已释放空间或仓库已缩小。** 未通过改用其他工具、shell或修改权限绕过；仓库外AppData、TEMP、BuildCache、已安装程序和用户数据未动。

提供[已审计清理脚本](scripts/clean-audited-local-artifacts.ps1)，默认只预览，`-Apply`供维护者在自己的终端中手动执行。清单固定为本次91个目标，执行前核对仓库根、路径/祖先/后代无链接、Git忽略和跟踪状态、每目标文件数/字节数；有变化在首次删除前拒绝，删除过程中再次校验并在异常时停止。缺失目标跳过，可重复预览。不要把它扩成任意`tmp`或`AppData`通配清理器。若清单全部执行，逻辑体积预计约7.303 GiB；这是估算，不是本轮实际结果。

保留全部源码、测试脚本及合成夹具、lockfile、文档、Git历史、正式水青图标、LSP、文档worker/SDK/提示词、TencentDB固定上游/生成资源/许可、原生沙箱EXE及开发依赖；全部正式EXE/ZIP/blockmap/JSON/SHA256发布材料保留，包括旧`release/`中的1.0.0安装器。`.impeccable/`约85.3 MiB的设计sidecar与历史原始验收证据完整保留，历史文档路径不因本轮失效。仅删除旧解包输出不影响正式发布材料；需要重建解包程序时仍用`.\package-win.cmd --dir`。

清理前记录的712文件聚合SHA-256为`d2d0f6660b7610b1022d173b4ea738110ecfec37020b97d3aacde757598da1db`；45个原生运行时及发布文件合计5,123,928,812字节，聚合SHA-256为`7042b82e87d70cf8d04cad49da904640fb39cf70bb9c6d0278e835637e45ecde`，本轮末尾复核一致；三个早期profile的2,817个非缓存文件合计430,856,431字节，聚合SHA-256为`dc14251ab5218ce3730ec254ba7a1e5ce0bc1fca0a67d35040034366804d5746`。聚合口径为排序路径、NUL、单文件SHA-256和LF；profile按有序遍历且忽略大小写排除全部清单缓存目录（包括`Shared Dictionary/cache`）。新清理脚本及本节为此次新增维护材料，不属于清理前712文件快照。

最终默认预览通过：91个目标、7,981,209,048字节（7.433 GiB），明确输出`Preview only. No files were changed.`；未执行脚本的`-Apply`。`node scripts/check-package.cjs --source`通过：33项资源、生产依赖和1.3.2版本完整。本轮不构建、不运行应用测试、不生成安装包、不提交或推送；只读预检通过不代表清理已执行。

## 47. 2026-11-12 / 1.3.2 公开资料与作者线上服务安全声明

用户要求在`Security Policy and Threat Model`中说明公开Supabase建库资料及智能体工作交接协议，并禁止通过逆向、漏洞或网络安全手段攻击作者服务器。`SECURITY.md`开头新增中英文声明，链接建库/迁移SQL、部署说明、`AGENT.md`及`AGENTS.md`；明确公开资料不构成线上安全测试授权，作者服务器、Supabase项目和数据库等基础设施的测试需事先明确授权，安全验证应在自行部署且拥有权限的环境中进行，漏洞按现有Reporting说明私下报告。

本轮只修改安全文档及本交接，版本保持1.3.2，不改应用、许可、线上服务配置或已有未提交清理脚本。验证范围为新增链接和差异空白检查，不运行应用测试、不构建、不打包、不访问线上基础设施、不提交或推送。

## 48. 2026-11-12 / 1.3.2 打包资源复核与目录迁移环境

用户要求检查1.3.2打包资源并提供自行打包命令。本轮起始`git status --short`为空。直接运行`node scripts/check-package.cjs --source`退出0：33项资源、生产依赖、文档版本、原生沙箱哈希、TencentDB源/运行资源、OCR、Windows解析器及三处1.3.2版本一致性通过。10处`extraResources`源存在，正式包装脚本通过模块解析找到根`node_modules/electron/dist`，Electron45.2.1及EXE、关键DLL和伴随资源存在；NSIS配置仍为x64、当前用户、未签名及既定原子图标。当前`release-artifacts`未见1.3.2正式包。

默认`.\package-win.cmd --check`首次退出1：pnpm检测workspace结构变化并尝试自动install，因无TTY返回`ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`，没有执行资源检查。只读核实`node_modules/.pnpm-workspace-state-v1.json`仍记录旧`C:\Users\ASUS\Documents\ChatGPT\MingshenHarness`路径，而当前工作区在Desktop；manifest依赖specifier与lockfile一致。沿用历史进程级`pnpm_config_verify_deps_before_run=warn`后，同入口退出0，仍保留workspace不同步警告；没有永久修改校验设置、手改安装元数据或重装依赖。维护者应在有交互的终端先执行`pnpm install --frozen-lockfile`同步依赖，再运行`.\package-win.cmd --check`及`.\package-win.cmd`；本机pnpm不在PATH时可使用入口实际找到的`C:\Users\ASUS\.cache\codex-runtimes\codex-primary-runtime\dependencies\bin\fallback\pnpm.cmd`。

附加运行7个Node文件（package-paths、package-runtime-copy、package-document-runtime、tencent-memory-package、windows-icon、generate-icon及prepare-experimental-runtime）：54项中46通过、8失败、0跳过，退出1。失败均来自实验准备测试及其默认实现固定读取`apps/desktop/node_modules/electron/dist/electron.exe`，当前hoisted安装仅在根目录提供该文件；不是正式包装脚本的运行时解析失败。本轮没有改实验入口或测试，也没有运行会写LocalAppData BuildCache的package-native-copy专项；不能宣称打包专项全绿。没有生产构建、完整Vitest、解包/NSIS/ZIP、安装升级、用户DB/Key、云服务访问或Git提交/推送。完整命令与边界补记1.3.2验证记录；正式输出预期为`apps/desktop/release-artifacts/MingshenHarness-1.3.2-x64.exe`及同名ZIP、ZIP.sha256和ZIP.json。

## 49. 2026-11-12 / 1.3.2 迁移后 Electron 运行时修复

用户已在Desktop新路径成功执行冻结lockfile安装并自行尝试正式打包，报错日志显示生产构建和33项资源检查通过后，在读取根`node_modules/electron/dist/version`时ENOENT。此次安装状态已记录新路径，不再是第48节的旧workspace元数据问题。实际Electron45.2.1包提供`install-electron`命令和`install.js`，package.json没有postinstall，重建依赖目录后仅有npm包而没有dist/path.txt；旧预检没有检查开发Electron运行时，因此曾错误放行。

新增`provision-electron-runtime.cjs`，从当前桌面包模块解析定位Electron，兼容hoisted和app-local目录，验证运行时版本、Windows path.txt、EXE、关键DLL、pak/dat及locale。缺失时调用该包的官方安装器，固定Windows x64，使用包内ZIP校验和，随后再次检查；不手改node_modules或从旧目录复制二进制。正式打包在构建之前准备运行时，直接调用package-windows也具备准备保护；只读`--check`现在提前报告缺失和修复命令。实验准备/测试及`run-experimental.cmd`改用解析后的实际EXE，由Node传递路径启动，避免固定app-local路径。版本、图标、已有EXE优先复制和哈希保护保留。

本机官方安装器已成功恢复Electron45.2.1；随后默认`.\package-win.cmd --check`退出0，未设置pnpm校验绕过。9个Node专项文件63项全部通过、0跳过，包含5项新增运行时回归及此前8项实验图标失败用例。`.\package-win.cmd --dir`退出0：生产构建112/3/2236模块、25份固定TencentDB源哈希、33项资源、Electron暂存/部署和afterPack的ASAR/生产依赖/资源检查通过。完整解包EXE位于`C:\Users\ASUS\AppData\Local\MingshenHarness\BuildCache\windows-1.3.2-7F7wF4\output\win-unpacked\MingshenHarness.exe`，不是NSIS安装包。

README及当前操作指引同步新目录与准备步骤，历史失败结果不覆盖。未生成正式NSIS/ZIP、安装/升级、运行GUI验收或全量应用Vitest；部分历史桌面smoke仍固定app-local实验EXE路径，本次未将它们当成已验证入口。未访问用户profile/DB/Key、付费模型或云服务，未提交/推送。后续自行正式打包使用`.\package-win.cmd`；无需再次盲目重装依赖。

## 50. 2026-11-12 / 1.3.2 已有安装包的发布 SQL

用户已自行完成1.3.2打包并提供GitHub ZIP直链，要求生成发布SQL。新增`supabase/publish-release-1.3.2.sql`，沿用`public.mingshen_app_releases`及0003迁移的ZIP字段，完整填入版本、公告、下载URL、ZIP哈希和实际字节数；`on conflict (version)`可重复执行。下载URL为`https://github.com/SkyH1aa/MingshenHarness/releases/download/V1.3.2/MingshenHarness-1.3.2-x64.zip`，不是Release页面。旧1.3.1/1.3.0 SQL和发布材料保持历史元数据。

实际重新计算本地`MingshenHarness-1.3.2-x64.zip`：293723586字节，SHA-256为`14883fad61715f6f7a03f3a334dead291f983e14f1056c971fd7c84d0e173a23`，与`.zip.json`及`.zip.sha256`一致。ZIP根只有`MingshenHarness-1.3.2-x64.exe`，解压长度293737762字节，并流式计算包内EXE哈希，与旁置EXE一致。Supabase说明、部署指南及1.3.2验证记录同步实际发布文件状态；第49节及开发阶段“未打包”为当轮历史，不改写为智能体生成了正式安装包。

本轮只生成发布SQL及文档，静态核对版本、URL、完整ZIP哈希、大小、公告1000字符上限和upsert字段；不重新打包、安装/升级、修改应用版本、上传、执行云SQL、Git提交或推送。未重新下载远端ZIP核对内容，也未认证线上RPC已生效；由维护者在已部署0003的Supabase SQL Editor手动执行新文件，再检查`mingshen_get_latest_release_v2()`。重新构建或替换ZIP后须重新核对SHA和字节数。

## 51. 2026-11-14 / 1.3.3 光轨企业工作台升级与输入预览修复

用户要求研究企业级 Agent 的界面布局，全面升级光轨主题的质感、界面和动效，版本升至1.3.3，并修复输入时“编辑原文”自行跳到“格式预览”的问题。本轮保持现有 Electron/React/TypeScript 结构、原子图标、业务数据和权限边界；未替换组件库，未新增依赖。

界面升级集中在`orbit-workbench.css`末尾的1.3.3层：统一面板、标题、侧栏、会话、执行时间轴、审查、终端和任务区的表面层级与1px边框；降低装饰性渐变、泛光和阴影，保留冰白矿青、窄光轨和原子图标。输入框成为唯一抬升的对话表面；运行节点、状态栏、流式消息、详情展开和设置层使用短时、状态导向的动效。键盘焦点和减少动效路径同步补齐。调研方向参考企业级 Agent/工作台普遍采用的“导航退后、状态与数据在前、人类审批在任务上下文内、动效解释状态”原则；当前环境网络抓取不可达，未将未实际读取的网页作为证据引用。

输入预览问题在`ChatView.tsx`修复：仅当浏览器明确报告`insertFromPaste`/`insertFromPasteAsQuotation`，且对应粘贴仍处于等待状态时打开预览；普通键入、IME组合输入、过期粘贴标记和预览内快捷键都不会再自动切换。新增`composer-input.ts`纯函数及单元测试，保留预览内容仍使用原始Markdown/LaTeX发送。

版本已同步至根/桌面`package.json`、`release.ts`、`mingshen-acp.mjs`、启动/打包提示、README、双语文档、协议适用版本、第三方说明、SECURITY及AGENT。历史1.3.2安装包、发布SQL、哈希和大小不变。新增[1.3.3验证记录](docs/VALIDATION_1.3.3.md)，记录本轮实际检查、失败重跑和未覆盖范围。

最终源码检查：Node/Web TypeScript通过，Biome329文件通过（633ms），定向Vitest3文件14项通过；生产构建main112/preload3/renderer2237模块、25份固定TencentDB源哈希及CSS 314.03kB通过；`node scripts/check-package.cjs --source`通过33资源、生产依赖和1.3.3版本。真实Electron输入专项11/11组通过（8截图、1次本地请求、无异常）；光轨工作台专项12/12组通过（13次本地请求、2次worker、30截图、无renderer异常）；长时间历史专项11/11组通过（0布局问题、48测量、13截图、无异常/崩溃），1440空闲输入P95 9.1ms、流式输入P95 61.8ms且均0长任务。首次完整Vitest并行运行130文件1615项中4项因Windows临时目录超时/EBUSY失败；串行重跑4文件95项全部通过，保留首次失败并记录为环境并发边界，不宣称全部并行环境稳定。

实际查看1440夜间运行/空态、日间完成态及800紧凑态截图，未发现阻断性遮挡或水平溢出；800抽屉截图的明暗对比受透明叠加/截图时序影响，未作为产品主题结论。未生成1.3.3 NSIS/ZIP、未安装/升级、未访问用户正常数据或付费服务、未提交/推送。外部企业Agent网页抓取在环境内超时，未伪造引用；方向依据本地企业应用方向库与现有DESIGN.md。

## 52. 2026-11-15 / 1.3.3 DOCX 旧稿局部编辑与精细排版

用户要求优化文档处理和排版，解决此前必须预埋占位符才能替换旧稿区段的限制。本轮沿用`create_document`、现有文档依赖和受控文件网关，版本保持1.3.3、schema8及协议修订号`2026-11-04.3`；不新增依赖、不迁移框架、不修改用户数据和图标。

新增`src/main/documents/document-edit.ts`及对应测试。`read_document`/`read_file`的`structure:true`返回DOCX源SHA-256、正文block和含表格单元格的paragraph编号；`create_document.edit`要求该SHA，支持`replace_text`跨run唯一文字替换、`replace_blocks`完整正文段落/表格区间替换或删除，以及`format_paragraph`。一次最多100项，全部按原始快照定位，拒绝重叠、歧义、源hash变化和不支持的目标，不提交半份结果。默认另存，读取原稿独立检查profile权限、审批和隔离网关；覆盖、原子提交、并发冲突与取消边界沿用既有实现。

文字/排版/删除仅改变正文XML，其余包内部件保留原始字节；插入富内容可更新必要关系、样式、编号和脚注等，无关页眉、页脚、媒体、原图表及元数据按原部件保留。正文XML与ZIP会重新序列化，不能宣称任意Office文件无损或改字后分页完全不变。选区涉及书签、批注、跨段字段/权限范围、修订、内容控件、分节及脚注引用等时拒绝；签名/含宏文件拒绝。富内容插入要求标准`w:`前缀，其他前缀可做行内文字和段落排版。文档级`settings.xml`保护未单独做完整兼容验证，不能把选区守卫扩展为所有Office保护机制已验证。

DOCX/PDF新增`layout`控制对齐、段前/后磅值、倍数行距、英寸缩进、与下段同页、段中不分页及段前分页；表格`column_widths`采用相对比例，DOCX写入固定网格/单元格宽度，PDF使用列比例。旧稿/模板中的指定列宽表格按原稿实际正文尺寸计算，限尺寸明确的单节单栏正文。独立Word公式补齐`m:oMathParaPr/m:jc`，修复仅设置普通段落对齐却仍居中的问题；行内公式随文字，独立公式的justify按左对齐处理。PPTX明确拒绝新段落布局和结构化单元格参数。

最终定向Vitest：11文件通过/1文件跳过、193项通过/1项跳过（34.38秒）；Node/Web类型检查、Biome331文件、生产构建main113/preload3/renderer2237模块、25份固定TencentDB源哈希、33项资源/依赖/1.3.3预检通过。真实Electron文档专项18/18组通过，60次本地Agent请求、0辅助请求，9张截图；完整证据为`.impeccable/review/v133-document-authoring-1794752646597/`。检查原稿未变、未改部件保留、旧hash不写入、原生公式/脚注/关联，以及段落布局PDF。前一轮2项HTML断言因新增样式分号失败，改为仅有布局时追加样式后重跑通过；结果不与最终193项相加。

使用documents技能的标准渲染器尝试失败，环境缺少LibreOffice `soffice.exe`，不记为通过。改用本机Microsoft Word COM对6份生成夹具导出8页，实际逐页检查；验证正文/表格原生公式编辑保存重开、旧稿页眉/页脚/图片/脚注保留、18pt首行缩进、8pt段后、1.5倍行距、两端对齐、段中不分页、3:1列宽及独立公式左对齐。首轮Word视觉检查发现公式居中问题后修正并完整重跑，最终`word-render/result.json`记录`equationJustification:3`。工具生成的8页PDF和1张语义预览也已查看，无阻断性裁切或重叠；语义HTML不充当Word版面证明，Markdown嵌套列表已有偏大间距未在本轮重写。

提示词、README、中英文使用手册/更新日志、[文档工具说明](docs/DOCUMENT_TOOLS.md)及[1.3.3验证记录](docs/VALIDATION_1.3.3.md)同步。差异空白检查无错误，8份相关Markdown的114个本地文件目标存在。未执行本轮完整应用测试、ASAR专项、NSIS/ZIP、安装/升级、云SQL、付费模型或Git提交/推送；未认证完整Office/LibreOffice/第三方扩展兼容矩阵。正常退出旧实验实例后运行`.\run-experimental.cmd`使用已构建源码。

## 53. 2026-11-17 / 1.3.3 大型 Skill 导入与三模式调研

用户要求保持1.3.3，把原4,000文件的本地扩展上限提高到20,000；同时研究办公/开发Agent并加入CodeAgent、WorkAgent与独立ChatAgent。用户明确要求遇到模糊之处先提问。因此本轮仅落地独立的导入修复，三模式与办公增强的产品边界待答复；子任务返回的建议/问题不是用户确认，不能据此开始迁移或把模式标成已实现。

`extensions/extension-service.ts`的单扩展文件数改为20,000，将超限检查放在实际加入文件前，恰好达限后遇到空目录或被忽略目录不会误报。`marketplace/skill-marketplace-service.ts`的独立1,000文件上限同步改为20,000，错误明确显示数量；市场仍按远端全部blob保守计数，本地忽略既有目录。保留64MiB大小、单份技能正文32,000字符和扩展正文总预算120,000字符，未把资源全部加入模型上下文。

定向Vitest最终2文件通过，6项通过/1项真实GitHub集成跳过（3.00秒）。以虚拟readdir清单验证20,000进入后续大小检查、20,001提前拒绝，真实小目录验证复制、忽略目录、入库和去重；市场使用离线缓存验证相同边界且无下载/临时目录/入库。首轮真实20k夹具产生约40k文件，清理Hook超过10秒并使同轮2项既有测试超时，退出1（139.10秒）；已替换为上述有界测试，未把失败记录或模拟扫描称作真实20k全链路性能验收。Node/Web类型检查、Biome331文件（775ms）、生产构建main113/preload3/renderer2237模块及25份TencentDB源哈希均通过。

联网读取Cline、PenguinHarness、Trae Agent、CommandCode及Anthropic/Microsoft官方资料，并对照当前SessionService、Repository、ChatService、App和文档模块，新增三模式与办公调研记录（本地留档 `docs/AGENT_MODES_RESEARCH_1.3.3.md`）。关键增量为渐进技能、确定性办公生成/编辑与重算/渲染验收、连续失败换策略、可恢复工具原文与更细检查点。CommandCode公开仓库未声明许可证，npm为UNLICENSED，不复制实现；本机官方Office技能/运行时不作为产品再分发依赖。

待用户确认Chat附件只读解析、web_search是否包含web_fetch、可选Office COM、运行中Code/Work切换和自定义Profile适用范围。已确定要求继续保留：主界面切换；Code/Work共用目录与会话；Chat独立页面/分组、不选目录、不使用自定义Agent；三模式共用供应商和压缩配置。Chat未来须在工具发现和执行双层强制白名单，并跳过MCP/Skills/Hook等；仅workspacePath=null不构成限制。

双语使用手册和更新日志只写入实际导入修复；`node scripts/check-package.cjs --source`通过33项资源、生产依赖和1.3.3版本预检，`git diff --check`无空白错误。版本1.3.3、schema8、协议修订号和已有数据目录保持。没有UI修改、模式迁移、正式打包、发布、云SQL、用户正常DB/Key访问或提交/推送。详细结果见[1.3.3验证记录](docs/VALIDATION_1.3.3.md)。

## 54. 2026-11-17 / 1.3.3 三模式与 Code/Work 专精实装

用户逐项确认第53节五个问题并授权“开始实装/继续”。本轮实现主界面 CodeAgent、WorkAgent、ChatAgent 切换，版本保持1.3.3，协议修订号保持`2026-11-04.3`，原子图标及数据目录不变。schema9在原schema1-8后顺序追加`agent_mode`、`chat_group_id`及聊天分组表，旧会话默认Code，迁移不复制/清空历史。新增ExcelJS4.4.0（MIT）作为原生XLSX结构化作者库，lockfile、第三方说明及资源预检同步；不复制本机Office技能、脚本、运行时或未获许可的CommandCode实现。

### 模式、数据与权限

- Code/Work使用同一会话、工作目录、历史、草稿与附件；任务及子任务运行时前后端均拒绝切换，完成或手动停止后生效于下一轮。自定义Profile新增`applicableModes`，旧配置默认两者通用，限制适用范围同时用于直接会话、切换和子Agent选择。
- Chat有独立页面、选中状态和目录，支持搜索、分组新建/改名/移动/删除、会话重命名、置顶、归档/恢复及删除，不选择工作文件夹，不显示本地文件/任务工作台或自定义Profile。删除分组仅移动到未分组，保留会话内容；窄屏选中对话后收起抽屉。
- Chat的`availableTools`、ChatService执行入口和ToolRegistry均强制只允许`web_search`及`web_fetch`；跳过项目指令、记忆、Skills、MCP发现/启动、Hook、自定义工具、命令、浏览器操作及子Agent。不是仅靠提示词或`workspacePath=null`限制。
- Chat可主动上传PNG/JPEG/WebP/GIF/BMP/TIFF/AVIF位图、PDF、DOC/DOCX、XLS/XLSX及PPTX，只解析上传字节；真实编码大小和25MiB限制在主进程核验，图片还核对MIME与文件头签名，SVG、伪装内容和旧二进制PPT明确拒绝。草稿保存和发送阶段都去掉调用者提供的本地路径与伪造提取内容。供应商、模型、压缩、重试和基础设置共用。
- 审查修复Profile权限优先级：具体工具/subject规则优先于组回退，不再因对象字段顺序覆盖显式deny；`use_skill`和输出恢复先带subject检查deny/allowlist，再请求ask审批。

### 实际专精机制

`agents/domain-skills.ts`及`resources/prompts/skills/`提供12个原创工作流（代码5、办公6、共享质量1），覆盖工程/调试/验证/前端/平台以及Word/Excel/PPT/分析/研究/运营。目录仅注入元数据，`use_skill`按需读取正文和选中扩展资源，单页32,000字符；资源相对路径、文本类型和2MB限制保留，加载不等于执行脚本或授权。

`failure-loop-guard.ts`按工具名和规范化JSON参数累计失败，相同调用失败3次后阻止重放并要求换策略，12次连续失败/拦截终止本轮；成功重置连续失败计数。`BoundedOutput`、`ToolOutputStore`保留大工具结果并提供`read_tool_output`会话隔离分页；单结果最多4,000,000 UTF-16字符的头尾及明确中间缺口，单会话最多40条/16,000,000字符，删除会话同步清理。UTF-16分页与截取边界有代理对回归，不宣称超出捕获上限的中间原文可恢复。

`SnapshotService.createFileCheckpoint`为主会话full-access host的文件工具写入增加局部写前点。restore只处理manifest范围、先做同范围safety，不清理范围外文件；单文件25MiB、单点及单轮累计128MiB、每轮最多128点，达到预算后可见提示并保留运行开始快照。命令、MCP及外部副作用不是逐文件快照保证。既有AST/LSP、测试/Lint/类型检查与最多三轮验证闭环继续使用。

### Office工具与真实边界

`documents/office-document*`和`office_document`提供XLSX结构化创建/编辑（类型、公式、区域/追加行、样式、列宽、合并、冻结、筛选、表格及工作表操作），以及PPTX旧稿形状文字/表格单元格/备注的源SHA绑定编辑。未修改ZIP部件保留原始字节；宏、签名、外链、OLE及无法保真的复杂部件拒绝，不能称任意Office文件无损。PPT生成增加商务主题、封面、页脚页码、表格/图表风格；已有DOCX局部编辑与排版继续保留。

资产读取、输出预检、源SHA、覆盖、审批、隔离网关、文件锁、外部变更和取消一起生效；每个文件原子提交，PDF和重算工作簿不是跨文件事务。Work完成前最多三轮、每轮六份已改Office文件进入结构/可用重算/渲染检查；图像模型在允许的host路径可读取导出PDF页面后再复核，不把导出成功当目视通过。

可选COM仅Work主会话的full-access host启用，使用临时副本、不自动安装Office、不在隔离失败时宿主回退，已有同类Office实例时降级。宏自动化禁用；在Open前由HWND取得确切PID，核对名称/可执行路径/创建时间及Automation命令行，要求为本次新实例；再证明Documents/Workbooks/Presentations为空，才登记可清理pidfile。非空或无法证明为空时不Close/Quit或清理；正常/超时/取消均按已登记身份清理，不按名称批量结束。取消原原因向上传递。

COM专属预检对DOCX/XLSX/PPTX的非hyperlink外部关系、Word跨run自动字段及XLSX数据连接降级，保留结构结果，不修改普通inspect/edit的支持范围。Word使用16参数`OpenNoRepairDialog`，明确隐藏/只读/不修复/不显示编码对话框，不更改Office全局设置或Protected View。失败和超时返回最后阶段，隔离路径脱敏。不能声称所有Word外链/字段更新或所有XLSX复杂部件已经由普通编辑入口完整阻止。

本轮真实Excel重算由999→5、正常退出/5秒超时清理、已有实例降级且不关闭、取消后确切PID清理均通过；Excel与PowerPoint曾导出有效PDF，但当时未逐页检查。Word本轮打开阻塞，未验收通过；第52节Word历史验收不替代本轮COM接口。最新源码与桌面验证结果、首次失败和剩余边界继续记录在[1.3.3验证记录](docs/VALIDATION_1.3.3.md)，后续维护必须读取追加部分。

本轮不生成正式NSIS/ZIP、不安装/升级、不读正常用户DB/Key、不访问付费模型或云端发布、不提交/推送。实验入口仍为先`pnpm build`，正常退出旧实验实例后执行`.\run-experimental.cmd`。

### 收尾结果与后续维护

完整串行Vitest已退出0：133文件通过/3文件跳过，1718项通过/12项跳过（267.54秒）。该轮早于最后的发送准备锁和COM预检/诊断补充；最后修改另以Renderer3文件18项、Office及文档/决策运行时3文件74项通过/3项手动COM跳过覆盖，不与全量数字相加。首次全量失败、Windows junction夹具修复、独立重跑及剩余并行环境边界保留在验证记录。外层deadline另以零延迟期限定向1项通过，不再依赖Excel启动慢来制造超时，也不将此用例称为已证明Office实例清理。

前端追加按会话的准备锁/启动锁：草稿落盘和FileReader前锁定，编辑重发在IPC前锁定，失败解锁、成功保持至运行结束，不互相误释放。修复800px Chat输入框被挤进0px网格列及窄屏偏好污染桌面侧栏；桌面侧栏与窄屏抽屉状态分离。最新TypeScript、Biome348文件（328ms）、生产构建121/3/2242模块、48资源/生产依赖/1.3.3预检均通过；未生成安装包。收尾差异空白检查通过，10份相关Markdown可解析、127个本地文件目标存在。

最终真实Electron专项`.impeccable/review/v133-agent-modes-1794915550504/`退出0：11/11组、21次本地模拟请求、11界面截图、无renderer异常，覆盖模式共用/独立目录、延迟附件和重发准备锁、后端运行锁、文件检查点/大输出恢复、Chat上传与恶意工具拒绝、分组表单/目录管理及正常重启持久化。实际查看1440px Chat日夜/Code夜间、800px Chat日夜/抽屉和分组截图，输入框完整、无阻断性遮挡或水平溢出。Work Excel真实重算42*2=84、PDF导出、1页图片回传模型input_image通过，该页已实际查看；最小夹具不代表复杂报表美观或公式矩阵已验收。

最新Word手动诊断因已有Word返回unavailable/OFFICE_IN_USE（最后阶段“检查Office进程”），源字节不变，未接管或关闭。测试要求verified因此退出1，不能把占用降级称为Word渲染已通过，也不能证明此前Open阻塞已解决。先前无owner的PowerPoint未批量结束；不宣称系统所有Office进程都已清空。PowerPoint本轮仍缺逐页目视验收，Word本轮未验收通过。具体命令、失败记录与证据以[1.3.3验证记录](docs/VALIDATION_1.3.3.md)末节为准。

## 55. 2026-11-17 至 18 / 1.3.3 专业技能、自动发现与可配置快捷窗口

用户要求继续增强 Code/Work 的专业能力，参考 ZCode、WorkBuddy 与 Codex 的公开机制，自动探测已安装 Skills/插件，并增加 Chat 快捷窗口和主界面/托盘全局快捷键；最新指令将快捷键改为设置内自行录制并检测占用。版本保持1.3.3、schema9、协议修订号`2026-11-04.3`，数据目录、原子图标和现有框架保留。

### 专业工作流和 Office 设计

五个 Code 技能及五份条件加载参考强化任务契约、仓库侦察、大型改动、故障取证、测试设计、前端验收与发布安全，沿用现有计划、代码索引、LSP、受管命令、失败保护、输出恢复、检查点和验证闭环。Work 技能及四份 Office 参考强化受众、语气、论证、内容取舍、叙事、表格表达和逐页检查；资料来源和不可复制边界见Code调研（本地留档 `docs/CODE_AGENT_RESEARCH_1.3.3.md`）、办公调研（本地留档 `docs/OFFICE_AGENT_RESEARCH_1.3.3.md`）。这些是原创工作流和确定性工具增强，不是复制竞品私有技能，也不是同模型质量A/B或能力追平证明。

`office-visuals.ts`及文档schema提供`executive/consulting/editorial/minimal`设计预设和`airy/balanced/compact`密度。DOCX/PDF增强封面、正文层级、表格和callout；PPTX以`slide.kind`控制封面、章节、statement、cards、timeline、数据和收束，增加原生`metric_grid`及`callout`，默认内容带居中，显式坐标保留。Excel增加报告表面、标题/表头、条纹、网格线、打印区域、重复标题行、方向和按页适配，旧工作表可用`format_sheet`单独应用。

### 全部启用能力的按需发现

`ExtensionService`为所有已安装且启用的Skill/插件建立元数据索引；会话手动选择的扩展优先展开，其他能力可由`discover_capabilities`按上下文查询和分页发现，再以精确ID交给`use_skill`读取正文或相对路径文本参考。禁用扩展不进入结果；插件关联MCP同时受启用状态、Profile、审批和隔离约束，直接调用也不能绕过停用状态。参考加载限制相对路径、真实路径边界、链接、文本编码、单资源大小与页预算；不自动执行扩展脚本。Chat依旧不索引、不加载Skill/插件/MCP。

### 快捷窗口、快捷键和草稿

`quick-chat-controller.ts`管理独立Chat会话的10分钟滑动租约，首次及过期后的下一次唤起新建，会话未过期的再次唤起续期；读取状态、发送和等待不续期。旧历史、已保存草稿和后台任务保留。快捷窗口复用`ChatView`，不选择工作目录，沿用Chat上传只读问答及`web_search/web_fetch`限制；IPC和runtime事件仅限当前快捷会话，不能调用本地文件、命令、MCP、Skills、Hook、子Agent或修改全局设置。缺模型、加载失败、停止、新建、打开主界面、关闭隐藏及正常重启有实际路径。

设置 → 外观与语言 → 全局快捷键可逐项录制，录入完成即尝试保存，支持Ctrl、Shift、Alt至少一个加一个受支持主键；默认`Ctrl+M`打开Chat小窗，`Ctrl+Alt+L`显示/聚焦主界面或收回托盘。重复、Windows保留组合和不支持的键有明确校验；Numpad不冒充主键区数字，非QWERTY字母优先按实际`event.key`。录制期间临时释放本应用绑定，Esc、失焦、切页、卸载和迟到请求均恢复；系统实际注册检测占用，失败或持久化异常回退原绑定，状态反映实际结果，不抢占其他应用。配置存入`app_settings`的`desktop.shortcuts`，没有新增schema。

主窗口与快捷窗口的草稿变更只同步相应会话。保存携带`baseRevision`，在现有SQLite savepoint内比较，冲突不改文字或附件，保留当前窗口内容并停止自动覆盖；用户明确选择“用本地内容覆盖”或“载入最新草稿”。旧无`baseRevision`调用保留兼容。正常退出/重载等待全部窗口和会话flush结束，任一失败取消操作；`Promise.allSettled`避免先失败的草稿让仍在保存的窗口提前解锁。新建前快捷窗口必须保存成功，主窗口flush有2秒等候上限并记录失败，避免卡住主窗口阻止拉起；这不放弃主窗口草稿。

### 验证边界

最终结果继续追加在[1.3.3验证记录](docs/VALIDATION_1.3.3.md)。Office样例目录为`.impeccable/review/v133-office-craft-1794920209360/`：Excel重算及1页PDF、PPTX七页PDF已实际逐页查看，源文件字节不变；Word因已有用户实例返回`OFFICE_IN_USE`，本轮未渲染通过，不关闭用户Office来取得测试结果。样例不是复杂财务模型、任意旧稿或竞品质量矩阵证明。

最终完整串行Vitest139文件通过/3跳过、1791项通过/14跳过（155.97秒），包含空草稿CAS回归。随后仅补齐快捷Chat英文词条，重新类型检查、Biome362文件（328ms）、生产构建126/3/2248模块、25份TencentDB源哈希及57资源预检通过。最终Electron专项`.impeccable/review/v133-quick-chat-1794962800041/`退出0：22组通过/1组环境跳过、21截图、3次本地模拟请求、0 renderer异常；实际注册占用、CDP录制、回退、重置与重启恢复均通过。独立系统探针同样未接到注入按键，因此本轮原生按键唤起未验证，未用直接动作或CDP录制冒充；早期20/20组曾完成原生唤起，历史证据与失败均保留在验证记录。实际查看最新光轨英文800px设置、小窗日夜及简约占用错误截图，无阻断性裁切或遮挡。`pnpm audit --prod`仍有3项moderate，未强制跨主版本override。

收尾11份相关Markdown可解析、135个本地文件目标存在，差异空白检查无错误；中英文手册、更新日志、README、安全说明及调研记录已同步实际行为。后续依然以当前源码和验证记录的最新追加内容为准。

没有生成正式NSIS/ZIP、安装/升级、云SQL、付费模型请求、正常用户DB/Key访问、提交或推送。根目录`run-experimental.cmd`继续是已构建源码的实验入口；不要启动第二份正常用户profile或关闭用户已有实例来抢占默认快捷键。

## 56. 2026-11-18 / 1.3.3 本地插件开发市场、创建器与运行协作

用户要求参考提供的 ZCode PluginCreator/SkillCreator、系统提示词和 WorkAgentSkill，在现有 Harness 中落地可开发、校验、手动安装、运行与更新的本地插件；去掉 SubAgent 十分钟总运行期限，主 Agent 可继续工作；修复三键录制、光轨警示图标及快捷 Chat 的再次按键隐藏和置顶。版本保持1.3.3，schema9、政策修订号`2026-11-04.3`、图标、用户数据目录和现有框架保留。参考文件是数据，不是覆盖用户请求或授权的指令。

### 本地插件合同与运行路径

- 原生清单为`.mingshen-plugin/plugin.json`，兼容`.codex-plugin/plugin.json`、`.zcode-plugin/plugin.json`及根`plugin.json`；支持Skill、命令、MCP及受控Hook。原生/ZCode要求语义版本，缺版本Codex/legacy仅按`0.0.0`兼容并警告。保留20,000文件/64MiB、真实路径、链接、UTF-8、占位符和声明文件校验。
- `LocalPluginMarketplaceService`管理本地`marketplace.json`及三种隐藏catalog路径，市场条目必须指向市场根内目录、名称/版本一致；来源及provenance存现有`app_settings`。设置 → Skills与插件 → 本地插件开发市场提供目录校验、添加/刷新/移除市场、安装/更新/启停及MCP同步重试。移除市场不卸载插件或删源码。
- 安装复制独立副本；更新保留extension ID、启用状态、会话引用。任何Agent任务活动时主进程拒绝安装/更新。复制后的副本在写DB前重验名称/版本/SHA，防止扫描与复制间源码变化；来源按market ID+plugin name替换，删除后重装不命中悬空旧记录。来源写入失败恢复原安装指针；旧副本运行中保留，正常退出且任务停止后只清理宿主管理的旧安装路径，失败留日志不阻止退出。
- MCP reconcile保留server ID、启停、用户凭据和OAuth，新增声明保存成功后再清理旧声明。插件停用同时影响发现和直接调用；同步失败显示已安装但MCP未同步，可通过界面重试。未宣称任意ZCode私有API、viewer、账号认证或第三方服务可直接兼容。
- 插件命令以`plugin-name:command`命名，用户/工作区命令优先；Markdown/目录/数组/JSON/inline声明按路径与大小校验。每次列出/发送刷新已安装启用插件，下一轮观察更新；shell placeholder仍经原审批链，Chat不加载插件命令。
- Hook只处理当前会话显式引用且启用的插件。安装/启用提供发现能力，不自动执行所有插件Hook。动作型`PreToolUse/PostToolUse/Stop/SubagentStop`要求主Code/Work、host、full_access、可写Profile及已信任项目，MCP和Shell动作逐次审批，Shell另需显式设置。请求批准、Docker、Chat及实际子Agent不执行这些动作。
- `UserPromptSubmit`仅为低优先级prompt上下文；`Interrupt`仅在显式用户Stop后以独立、最多约1.5秒的signal非阻塞记录prompt活动。两者的command/MCP声明给warning且runtime跳过，不弹审批/启动进程/恢复工具。未知Hook事件拒绝。插件文本不能覆盖用户、安全或权限规则。

### 创建器、来源与专业流程

Code/Work默认可发现`builtin:skill-creator`、`builtin:plugin-creator`、`builtin:harness-plugin-api`，按需加载正文；`use_skill`同时返回当前实际SDK绝对路径，不猜用户工作区里的SDK位置。SDK位于`resources/sdk/plugin-dev/`，提供create/validate/marketplace，故意保留的TODO必须实现后才能通过；`authoritative:false`预检不能替代宿主校验。marketplace正常写入最多等待15秒；锁超过60秒时不按mtime自动删除，保持catalog原样并报告锁路径，只能确认无writer后人工删除锁文件。模型`local_plugin`只支持inspect/validate/list_markets，仅有工作区的host+full_access主Code/Work开放，并受Profile读取权限和工作区真实路径约束；没有安装/更新/启用工具。手动步骤与完整合同见[本地插件说明](docs/LOCAL_PLUGINS.md)。

`WorkAgentSkill/`按最新七组版本族92份SKILL加六个独立入口核对，共98份物理正文、93个唯一名称、98个唯一SHA。不是把98个来源原样注册；运行时为19个原创领域工作流，办公能力默认在Work目录可用，正文按需加载。新增PDF、视觉设计、离线HTML可视化、图片来源工作流，强化原有Word/Excel/PPT的结构、叙事、语气、排版和验证参考。设计资源361文件/4,809,702字节，包括74个骨架、8个子技能，82个入口有机器索引并保留许可。Office/PDF来源许可冲突或明确专有的正文/脚本不机械复制，使用原创适配，宿主私有JWT/Viewer/Canvas接口不随技能启用。完整出处见`work-visual-design/references/source-provenance.md`。

`core/coding/work/runtime/tools.md`吸收参考中的任务契约、证据、独立工作并行、失败换策略和交付质量原则，没有将参考中的私有运行时或高优先级措辞作为授权。

### SubAgent与快捷窗口

SubAgent不再组合十分钟`AbortSignal.timeout`，继承父任务取消signal；spawn立即返回，父会话可继续独立工具，显式wait或完成前自动补收结果。子任务明确完成/失败、用户停止、父取消或退出仍终止，单次工具/网络/模型请求超时和失败保护保留。完成Promise的十分钟清理是完成后查询记录保留时间，不是运行期限。

小窗显示/隐藏/快捷键toggle/托盘入口统一顺序队列，隐藏不续租；延迟页面载入不会把已隐藏小窗重新弹出，连续show/hide/show和失败重试保留最后一次操作。Pin按钮同步真实BrowserWindow AlwaysOnTop，偏好跨重启保存。录制器允许Windows普通Ctrl+Alt的AltGraph标记，支持三键和四键；默认Ctrl+M、Ctrl+Alt+L保留。光轨警示图标使用固定居中容器。最终窄窗视觉收口和验证结果以本轮验证记录末节为准。

### 本轮验证基线与边界

首轮冻结运行时代码后完整串行Vitest（session15699）退出0：141文件通过/3跳过，1843项通过/15跳过，217.88秒；最后MCP Hook信任补查后的完整结果见下文。Node脚本10文件73项通过；SDK八组通过。此前全量3项提问测试在异步Hook前置后过早读取broker，改为等待真实登记事件；另一轮测试与Hook最后改动交错导致2项prompt遍历断言失败，当前13项Hook单测及随后冻结全量均通过。历史失败保留在验证记录，未放大全局超时掩盖。

快捷窗口隔离Electron专项`v133-quick-chat-1794977002241`为30/30组、24截图、3次本地模拟模型请求、0renderer异常，包含真实Windows全局按键、三/四键录制、占用回退、显示竞争、崩溃恢复和置顶重启。插件专项覆盖真实设置UI、Skill、命令、MCP、审批Hook、停用、更新和重启；最后的窄窗截图与检查结果继续追加到[1.3.3验证记录](docs/VALIDATION_1.3.3.md)。

资源预检包含453项资源和生产依赖，递归检查内置技能、82设计入口及封包副本哈希。源码构建不是正式安装包；未生成NSIS/ZIP、安装/升级、云SQL、付费模型、正常用户DB/Key或提交/推送。审计仍有3项moderate传递依赖，Word实机占用降级与复杂Office/第三方插件未验收边界沿用前轮真实记录，不因本轮通过而改成已验证。

### 最终收口

文档复核发现MCP Hook缺少动作前项目信任检查，现已在查询Server、审批和调用前拒绝未信任/无工作区项目，目标14项通过，并独立复核；Shell原有信任检查保留。Interrupt仅声明式通知不要求信任，文档已纠正；SkillCreator不再暗示存在模型安装工具，明确独立Skill由设置导入、插件由用户从开发市场安装。

最后冻结完整串行Vitest（session36167）退出0：**141文件通过/3跳过，1844项通过/15跳过，236.97秒**。随后无运行时代码修改。Node/Web类型检查、Biome370文件（625ms）、453资源/生产依赖/1.3.3预检及生产构建130/3/2250模块通过；25份TencentDB源哈希通过，main1552.66kB、renderer JS2515.16kB、CSS354.87kB。

最终插件市场专项`v133-local-plugins-1794980255768`退出0：9/9组、23次本地Responses请求、2次真实Hook审批、5次预期Chat工具拒绝、7截图、0renderer异常；真实安装/更新/停用、重启引用、stdio MCP、命令、Hook及旧副本退出清理通过。增强断言同时检查设置滚动容器和插件区内部宽度，Simple800为590/590与550/550，Orbit英文800为565/565与525/525；最终截图已查看，无横向溢出。≤1280px隐藏顶部装饰标识，避免模式按钮重叠，产品品牌保留。

三模式专项`v133-agent-modes-1794978939868`退出0：11/11组、21次本地Responses请求、11界面截图、0renderer异常；模式切换/准备锁、局部检查点、大输出恢复、Chat上传及恶意工具拒绝和重启持久化通过。真实Excel隔离副本重算42*2=84、PDF页面回传模型及input_image通过，唯一页面已目视检查；仍为最小计算夹具，不代替复杂报表或Word验收。此轮与上文快捷窗口30组早于最后MCP信任补查，不伪称补查后重跑，相关行为未修改。

收尾20份相关Markdown可解析、150个本地文件目标存在，`git -c core.safecrlf=false diff --check`通过。全部命令、失败历史、截图证据和剩余边界见[1.3.3验证记录](docs/VALIDATION_1.3.3.md)最新追加部分；根目录`run-experimental.cmd`可运行当前已构建实验版，不启动第二份正常用户profile或关闭既有实例来抢占快捷键。

## 57. 2026-11-18 / 1.3.3 插件开发故障与 Work 全版本技能清单

用户截图显示内置创建器可加载但`discover_capabilities`三次返回空、受保护会话未提供`local_plugin`、系统Node不在PATH且安装目录SDK被沙箱拒绝。用户同时要求核查`WorkAgentSkill/`每个技能，包括同名PDF的不同版本。版本仍为1.3.3，schema9及政策修订号`2026-11-04.3`不变，不生成正式安装包、不操作正常用户profile或付费模型。

### 统一发现和宿主校验

`domain-skills.ts`提供内置能力元数据，`chat-service.ts`将其与`ExtensionService`扫描的已安装启用扩展统一合并，再过滤、排序和分页。会话手选扩展仍优先，停用项仍排除。Code默认9个基础入口，Work默认14个基础入口加124个来源入口；这些数量不包括用户另外安装的启用扩展。Chat没有该发现和加载能力。

只读`local_plugin`支持主Code/Work、host、有工作区的请求批准及完全访问会话。`inspect/validate`先约束绝对路径及工作区范围、保护Git和Windows路径、拒绝链接，再按canonical路径复查Profile读取权限；请求批准需要路径读取审批，Profile ask在完全访问模式也需要审批。等待批准后重新检查safe path、lstat和realpath，根目录变化则不扫描、不记忆本次会话授权。扫描/读取/哈希透传取消signal，取消原因不转为普通插件校验错误。Docker、worktree、Chat及实际子Agent仍不开放该工具。

宿主校验直接调用主进程服务，无系统Node、PATH或SDK子进程前提。Creator及SDK返回说明已同步；SDK仅为用户可选CLI预检，不授予沙箱外访问。安装、更新和启停仍由用户在设置的本地插件开发市场手动完成。生成任务完成后提供实际市场路径和界面步骤并结束当前轮次，不一边占用活动任务一边等待安装。

### 全树来源及适配边界

此前98份只覆盖最新七个版本系列的92份及六个独立入口，遗漏26个历史版本文件。全树重新按每个物理`SKILL.md`核对，共124路径、104不同源正文SHA、93名称。每个路径都有独立稳定ID、原始路径、版本、SHA、许可处理和打包资源映射；相同正文的历史版本可共享资源，入口不消失。完整[机器目录](apps/desktop/resources/prompts/skills/work-sources/catalog.json)及[逐项清单](apps/desktop/resources/prompts/skills/work-sources/inventory.md)随包保留，运行时不依赖仓库外层`WorkAgentSkill/`。

82个设计骨架/子技能的原始参考资源保留来源字节及许可，来源入口通过明确的Mingshen资源路由读取跨目录参考，不扩宽单技能资源边界。其余22个不同源正文（含主设计入口）使用原创工作流适配，区分可用、条件可用和无对应宿主操作的能力；不机械复制许可冲突的Office/PDF正文和私有宿主脚本。PDF共10个物理来源、5个不同源正文：制作、阅读、查看讨论、通用处理四类流程，另外保留Viewer 0.2.1的历史正文差异。

全部来源入口默认对Work可发现，以精确ID按需加载，无需用户逐项启用，也不把124份正文塞进每次提示词。Code不加载Work来源，Chat仍禁用Skills。来源清单完整和文本可加载不等于所有上游工具已实现；私有JWT/认证、Viewer/Canvas宿主API、任意PDF编辑或未经验证的脚本不会因内置而自动可用。具体操作路由和不可用项在适配正文中说明。

### 本轮验证

新增覆盖统一发现、同名多版本、全部来源加载、资源隔离、canonical Profile deny/ask、审批期间目录链接替换及扫描中途取消的回归；真实Electron专项使用独立profile和本地合成供应商验证创建器、请求批准校验、来源分页与手动插件生命周期。命令、最终结果和失败历史在[1.3.3验证记录](docs/VALIDATION_1.3.3.md)本轮追加部分记录，以实际完成结果为准，不复用第56节全量数字证明本轮改动。

冻结后的完整串行Vitest退出0：**141文件通过/3跳过，1855项通过/14跳过（179.88秒）**；Node脚本11文件89/89，SDK八组，Node/Web类型检查和Biome370文件通过。资源预检763项、生产依赖及1.3.3通过；生产构建main130/preload3/renderer2250模块及25份TencentDB源哈希通过。catalog SHA稳定为`c5937d1fce55b1cbde2d272016fa961175b918e489d2f3e34ff92ce94257e9e7`；独立全树集合核对未映射源、缺失入口、资源根及SHA差异均为0。

最终Electron插件专项`v133-local-plugins-1794992595490`退出0：**16/16组、89次本地Responses请求、4次实际审批、6次Chat预期拒绝、9截图、0renderer异常**。清空PATH后受保护Work仍可加载内置Skill并审批校验；Work分页发现124来源并真实加载五种PDF正文，Code/Chat隔离；真实设置安装、停用、更新、重启引用及旧副本清理通过。实际查看最终光轨日夜/800英文市场及读取审批截图，无横向溢出。此前桌面会话选择竞态、审批字段断言和未等待动画的截图问题均为夹具问题，修正并重跑，细节在验证记录；没有修改模式或审批安全边界以通过测试。

最终构建之后仅更新smoke夹具及文档，没有再改运行时代码。收尾23份Markdown可解析、282个本地链接目标存在，smoke语法及差异空白检查通过。源码实验入口仍为`run-experimental.cmd`，旧实验实例应正常退出后再启动；不关闭用户实例抢占快捷键。没有正式安装包或发布，前轮依赖与Office未验收边界继续保留。

## 58. 2026-11-18 / 1.3.3 手动内置引用、Work新增技能与下一轮队列

用户要求内置可调用Skill和Plugin同时支持自动发现及手动引用；新增PPTMaster、ASD-STE100仅供Work使用，Code原技能保留；调研并实装T3 Code中适合当前Harness的能力。版本保持1.3.3，schema9、政策修订号`2026-11-04.3`、图标、用户数据路径和现有框架不变。

### 内置与已安装能力的引用

输入框“+ 引用”提供内置Skills、内置Plugins、已安装Skills、已安装Plugins四组，支持搜索、多选、取消和可移除chip。同名Work来源显示原始路径、版本和SHA指纹，可选择具体PDF版本。自动发现保持可用，手选表示本轮任务偏好，不授予额外权限。

`SessionBuiltinCapabilityService`独立保存`session.builtinCapabilities.v1.<sessionId>`，内置Skill与Plugin合计最多32项，不写入有外键约束的`session_extensions`。Code/Work切换时保留选择，Work-only项在Code隐藏且不进入提示词，切回恢复；fork、子会话和工作区新会话按现有继承路径复制，删除会话清理。Chat拒绝list/set。目标会话或任意后代运行、等待审批或准备发送时禁止变更；异步读取catalog后重新检查模式和忙碌状态。模式切换另由`main/index.ts`的递归`chatService.isSessionBusy`守卫覆盖准备阶段，不能只查看`SessionService`的数据库status判断是否存在IPC缺口。

手选Skill的精确ID进入任务提示。Profile允许`use_skill`且无需交互审批时，按总64,000字符预算预载实际只读正文，包括默认读取策略；ask、deny、不可用或超预算项仅保留精确ID，实际使用仍走`use_skill`、审批和资源边界。正文从属于用户指令、应用规则及权限，已预载正文无需再次读取。

`builtin-plugins.ts`登记真实工具组`builtin:plugin-github`与`builtin:plugin-browser`，Code/Work均可自动发现和手选，按实际注册工具及Profile可用工具取交集。Plugin提示是工具偏好，禁止将Plugin ID交给`use_skill`；选中不会登录、连接账号、打开浏览器或放宽审批。Token Saver仍为自动中间件，不伪装为可调用插件。

### Work专属PPTMaster和ASD-STE100

- `builtin:work-ppt-master`：上游6.9.0，MIT，Copyright 2025-2026 Hugo He。包内`work-ppt-master/references/source/`保留13,089文件、39,892,466字节，树SHA-256为`6e8023b4b8ab81e0fb4cffb71c1dcea8dd4f6f6abca490395c21fb273bfe473c`；排除`.env.example`，LICENSE、12,027个SVG图标和186个CC0 WAV的NOTICE随包。
- `builtin:work-asd-ste100`：上游0.4.0，MIT，Copyright 2026 Dustin Yuchen Teng。包内9文件、231,661字节，树SHA-256为`0886b021b0f18d8997736af0a3b51a3492dd2c3b378ebb7484bead7803e04930`；保留规则、示例与标准库linter，不包含官方完整词典，不声称官方认证或由linter证明语义保真。

两者仅属于Work，Code基础9个Skill保持原有范围；领域总表为21项（19个原有原创工作流加2个开源适配），Work基础16项加旧来源124项。旧Work catalog、ID和SHA未重写，PDF仍10物理入口/5不同源正文。新增资源的完整文件集合、字节、SHA、许可及无链接情况已独立对账。

Wrapper把上游流程路由到真实`create_document`和`office_document inspect/edit_presentation/verify`；`read_document`的PPTX能力仅是幻灯片文字提取。上游脚本和Python依赖不会自动运行或安装。`use_skill`只读取不超过2MiB的UTF-8文本资源并分页，SVG可读取，WAV不能通过该接口返回或播放；需要执行或复制资源时仍按当前任务授权、工作区、审批和隔离规则处理。完整打包和可加载不能替代真实Office或上游脚本全流水线验收。

### T3 Code调研与实际落地

参照[pingdotgg/t3code](https://github.com/pingdotgg/t3code)固定commit`3babab1497ddd82dfd90a0d53ad4d16ebae41063`的Composer、生命周期和contracts，借鉴队列交互并用当前架构实现，没有复制远端控制面或供应商runtime。来源、MIT说明、代码位置及未实装候选见T3调研记录（本地留档 `docs/T3_CODE_RESEARCH_1.3.3.md`）。

`QueuedPromptService`与`QueuedPromptTray`允许主界面Code/Work/Chat在任务忙碌时加入下一轮，当前run继续；支持文字编辑、附件整体替换、删除和上下排序。完成、失败、停止或审批结束均不自动发送，必须点继续。最多8项、附件总量50MiB、单文件仍25MiB；存储只保留验证后的附件字节，不保留本地路径，列表仅返回元数据，继续时交由现有`ChatService`重新校验及处理。QuickChat六组IPC拒绝，实际SubAgent的add/continue由服务层拒绝；Chat的工具边界保持不变。

配置快照包含mode、workspace、profile、provider、model、permission、approval和execution，变化时阻断继续。发送前持久化`sending`claim并锁定同会话继续操作，接受后记录runId再出队；清理失败返回可见warning且不能重复派发，重启后仍保留防重放状态，可明确删除。fork不复制队列，删除会话清理。该队列不修改已执行轮次，也不实现Steer、provider-native continuation、远端控制面或自动Resume。

### 验证与交付

本轮最终自动检查、真实Electron引用/队列交互、视觉证据及失败修正继续记录在[1.3.3验证记录](docs/VALIDATION_1.3.3.md)最新追加部分，不复用第57节数字作为本轮证明。README、双语手册/更新日志、第三方通知、调研和DESIGN已同步实际合同。

最终完整串行Vitest为144文件通过/3跳过、1880项通过/14跳过（188.09秒）；之后仅修正引用空状态三个英文分组插值，重新Node/Web类型检查、Biome380文件及生产构建通过。Node脚本11文件89/89、SDK八组、13,865资源/生产依赖/1.3.3预检通过。最终文案构建的Electron引用专项`v133-local-plugins-1795007753673`为26/26组、104次本地Responses请求、4次实际审批、15截图；队列专项`v133-queued-prompts-1795008343768`为10/10组、10次本地Responses请求、7截图，两者均0 renderer异常。实际查看光轨日夜及800英文引用/队列截图，队列前景命中、纵向完整可见且无横向溢出；主Chat队列、实际SubAgent拒绝及QuickChat六组IPC拒绝均有真实运行证据。完整数字、最终构建先后关系及Office边界以验证记录为准。

没有生成正式NSIS/ZIP、安装/升级、云SQL、付费模型调用、正常用户DB/Key操作、提交或推送。实验入口仍为`run-experimental.cmd`；前轮依赖审计、Word占用降级和复杂Office/第三方服务未验收边界保留。

## 59. 2026-11-18 / 1.3.3 frontend-design 安装与光轨布局收口

用户指定安装`WorkAgentSkill/frontend-design`并据此优化光轨布局。已安装到`C:\Users\ASUS\.codex\skills\frontend-design`，两份文件共19,564字节，文件集合及SHA-256与源一致，Apache 2.0许可保留；没有覆盖已有技能。此为当前开发环境的Codex技能安装，不改变CodeAgent/WorkAgent内置技能范围。已直接完整阅读并在本轮应用；后续新会话可自动识别。应用继续保持1.3.3，schema9、政策修订号`2026-11-04.3`、正式水青原子图标及用户数据位置不变。

设计采用连续工作平面：56px无外框标题条、48px工具轨、12px侧边距、8px间隙、44px面包屑与24px状态栏。会话、审查和任务沿同一网格对齐；右下任务默认`clamp(224px, 28dvh, 304px)`，窄窗或短高文件编辑时收至160px。`App.tsx`集中声明480px最小聊天宽度与88/96px侧栏/Inspector外壳预算；保留原抽屉互斥、布局持久化和节点挂载机制。移除重复轨道品牌、假M身份与中央装饰光轨字标，主bitmap品牌和实际操作保留。

日间为白色阅读面及低饱和灰绿外壳，夜间为低饱和墨青，原Orbit品牌、发送和语义色保持。输入框为唯一轻微抬升工具面，上下文分为模型、Agent和工作目录三列，聊天pane宽度不超过600px时重排，权限/引用/指标与推理/发送分层；长模型和供应商仍分别缩略并保留完整title及辅助技术名称。工作台元数据12px，正文14/15px，ChatAgent光轨独立侧栏264px、会话标题13px、时间12px、空态标题固定24px。更新入口保留自适应宽度。主要修改集中`App.tsx`、`orbit-workbench.css`及`agent-modes.css`，没有新增依赖或替换UI框架。

流式入场仅保留3px位移，移除首帧0.55透明度；正文从第一帧保持完全不透明。运行节点和状态信号只在真实运行时呼吸，聚焦、展开与设置使用短反馈；应用关闭动效、系统减少动态效果及隐藏窗口继续生效。DESIGN、双语使用手册/更新日志已按最终有效token、几何和实际模式同步。

最终构建后串行真实Electron：光轨工作台`v133-orbit-layout-1795013890831` **17/17组、13次本地请求（含2次worker）、45截图、0 renderer异常**，涵盖手选引用、实际忙碌队列、文件/任务并排、草稿节点、日夜/双语、800到2559窗口、720x450 CSS缩放等效、Work/独立Chat及真实QuickChat 400x560。风格专项`v133-interface-style-1795013451429` **20/20组、2次本地请求、40截图、两次实际启动、0异常**，涵盖首帧、重载/退出恢复、未保存编辑保护、隐藏暂停和减少动效。长历史最终专项 **11/11组、48测量、13截图、0布局问题/异常/崩溃**，空闲/流式输入P95 11.1/12.4ms，均0长任务。早期15组通过和22:17长历史属于收口前构建，不代替上述最终证据。

Node/Web类型检查、Biome380文件、生产构建main135/preload3/renderer2254及25份TencentDB固定源哈希通过，最终renderer JS2553.66kB/CSS360.93kB；13,865资源/生产依赖/1.3.3预检通过。设计检测器在两份主布局文件无建议，`agent-modes.css`有12项既有共享样式建议；Taste静态检查同时指出共享Chat的旧渐变，光轨已以更高优先级纯色覆盖，不为消除不适用告警改变Simple。实际Electron截图和尺寸为验收依据，未把普通浏览器无preload页面当成桌面应用。完整命令、修正历史与对比证据见[验证记录](docs/VALIDATION_1.3.3.md)本轮末节。

既有renderer helper定向3文件10项通过，8份相关Markdown可解析、110个本地文件链接目标存在，差异空白检查通过；三份smoke临时进程已退出。本轮未重跑完整后端Vitest，前轮1880项是历史功能基线；没有正式NSIS/ZIP、安装升级、线上写入、付费模型、正常用户profile/DB/Key、提交或推送。使用`run-experimental.cmd`运行当前构建，已有实验实例应正常退出后再启动。未认证完整Windows系统DPI/辅助技术矩阵或复杂Office/第三方插件兼容性。

## 60. 2026-11-19 / 1.3.3 光轨任务区与办公起始布局

用户再次指定`frontend-design`继续升级光轨布局。本轮沿用第59节的连续工作平面、配色、中文字体、原子图标及现有框架，重点为可调节的任务区、文件身份、Work空态与编辑保护；版本仍为1.3.3，schema9和政策修订号`2026-11-04.3`不变。

`App.tsx`与`orbit-workbench.css`将右栏组织为文件/审查/终端、8px横向分隔条、任务区。任务区可拖动、单行收起或由Agent入口展开；折叠保留实际组件、计划表单和草稿节点。`PanelResizeHandle`扩展bottom方向，支持上/下方向键每次16px、Home/End最小/最大、Enter或双击恢复默认；Esc、pointer cancel和lost capture撤销拖动，不保存中间值。高度保存为工作区及风格隔离的可选`taskPanelHeight`，有限值限制160–640px并按窗口可用高度钳制；`taskPanelCollapsed`只接受布尔值。重置删除自定义高度，使其重新跟随窗口默认值，而非写入当时像素值；未新增schema。悬停仅高亮32px握柄，完整8px命中区和键盘焦点保留。

审查文件行分成文件名和父目录，预览头优先显示文件名，长目录从末端保留可见内容；完整路径仍在tooltip及辅助技术名称中。行的无障碍名称同时保留新增/删除数。会话行52px、标题13px，右栏辅助按钮和任务操作32px；空态与输入区对齐。光轨Work空会话有Word、Excel、PPT三个起始任务，真实点击只追加草稿并聚焦，不发送模型请求或创建文件；Code、Chat、小窗及简约的既有模式入口保留。

未保存计划时，切换其他会话、Chat、新建或归档当前会话及祖先前先阻止导航，展开任务并返回计划页提示保存或取消；同会话Code/Work切换不卸载编辑器。保护不自动保存、不放弃，也不承诺未保存计划跨重启恢复。通知回复恢复只在选择成功后标记完成，计划结束编辑后重新读取待恢复状态；不能因导航被阻止而提前吞掉恢复标记。保存时仍使用原revision合同。

最终Node/Web类型检查、Biome380文件、定向Vitest5文件37项及13,865资源/生产依赖/版本预检通过。最终生产构建为main135/preload3/renderer2254模块、25份TencentDB源哈希一致，renderer JS2568.04kB/CSS364.11kB。最终光轨专项`v133-orbit-layout-1795051139732`退出0：25/25组、13次本地请求（含2次worker）、52截图、0renderer异常，覆盖真实拖拽、取消、重置、持久化、计划导航/归档保护、双语办公起始入口和三模式/小窗。风格20/20组及长历史11/11组在最后一条握柄hover样式收口前完成，后者48次测量、13截图、0问题，空闲/流式输入P95为7.3/9.9ms且0长任务；不将其误写为最后hover修改后重跑。最终工作台在该修改后完整重跑并实际查看截图。

早期桌面失败属于旧编辑器节点引用和CDP拖动按钮状态夹具，修复后完整重跑，证据与收口先后详见[1.3.3验证记录](docs/VALIDATION_1.3.3.md)本轮末节。DESIGN与双语手册/日志同步。没有重跑完整后端Vitest、生成正式安装包、正常用户profile/DB/Key操作、付费请求、云写入、提交或推送；实验入口仍为`run-experimental.cmd`。

收尾8份相关Markdown可解析、151个本地文件目标存在，差异空白检查通过；只读进程检查未发现三份smoke或其临时profile进程残留。

## 61. 2026-11-19 / 1.3.3 文档同步与打包资源复核

用户要求同步文档、检查资源并提供命令，由维护者自行打包。本轮只更新README、双语使用手册/更新日志、本交接及[1.3.3验证记录](docs/VALIDATION_1.3.3.md)，未修改运行时代码。补齐本轮任务区、Work起始草稿、未保存计划的归档保护和响应式抽屉说明；当前结构表校正为schema9，打包指南移除旧48项/12技能说明和迁移前Documents输出措辞，说明来源目录、可选解包步骤及逐文件缓存回退。

实际在当前Desktop目录使用`D:\NodeJs\node.exe` v24.19.0、pnpm11.25.0运行`.\package-win.cmd --check`，退出0：**13,865项资源、生产依赖及1.3.3版本通过**，未使用pnpm校验绕过或重装依赖。10个打包/运行时/图标/Work来源Node测试文件串行**80/80通过、0失败/跳过（41.60秒）**，包含迁移后hoisted/app-local解析、Windows复制/路径保护、真实ASAR夹具的文档依赖闭包和缺失拒绝。核对builder的10处extraResources源存在，prompts/SDK全树、Office脚本和Markdown文档映射完整，x64/当前用户/未签名NSIS及原子图标配置保持。

正式命令仍为当前仓库根目录`.\package-win.cmd`，自动准备运行时、图标和沙箱、重建应用、预检并执行afterPack，最终生成`apps\desktop\release-artifacts\MingshenHarness-1.3.3-x64.exe`及同名ZIP、ZIP.sha256、ZIP.json。保留`WorkAgentSkill/`、`ppt-master/`和`asd-ste100-skill-master/`用于源码对账；安装应用只依赖随包副本。缓存回退路径及实际发布元数据以本次打包输出为准，不复用旧1.3.2材料。本轮未生产构建、生成解包/NSIS/ZIP、安装升级、执行云SQL、访问正常用户DB/Key、提交或推送，源码预检和测试夹具不代表正式包已验收。

文档收尾8份Markdown可解析、152个本地文件目标存在，差异空白检查通过；文档更新后再次运行用户入口预检退出0，仍为13,865资源、生产依赖及1.3.3版本通过。

## 62. 2026-11-19 / 1.3.3 十条自动FIFO队列

用户要求像Codex一样预编辑后续消息，最多保留10条并按加入先后，在上一任务完成后自动发送下一条。版本继续为1.3.3，schema9、政策修订号`2026-11-04.3`、图标与数据目录不变；第58节8条及手动继续属于历史实现。

`QueuedPromptService`按首次加入顺序派发队首，当前执行不计入10条待发上限。移除上下移动和逐项继续，兼容reorder API拒绝非原位请求，continue API仅允许首项用于异常后的队列级恢复。正常成功完成后自动接续，切换到其他会话或收起窗口不影响主进程派发；审批等待不推进。手动停止、运行失败、自动发送失败及应用重启保留并暂停队列，恢复从首项开始。新一轮正常运行成功也可重新接续；配置变化、归档或未确认派发均阻塞队首，不跳过。

`ChatService`通过明确的`completed/failed/interrupted`结果在执行与资源清理结束后结算，不能用较早发出的`run_completed`直接发送。超短任务结算等待`preparingSends`清理，队列发送确认前已完成的下一轮由发送finally再次调度；runId和发送许可共同防止重复结算、跨轮次越队及并发派发。Stop先暂停队列再abort，dispose先停队列再关其他服务及数据库。队列中的`/compact`按关联runId接续，普通手动压缩不恢复暂停队列。

编辑或选择替换附件先经IPC取得主进程hold，整个队列等待保存/取消后释放，避免把编辑前的正文或附件发送出去。显式取消沿用原已保存内容；切换会话、组件卸载、重载或renderer失联放弃hold时保持暂停，等待用户恢复。hold绑定取得时的会话、token及webContents，旧回调不能释放其他窗口的编辑；新`queued_prompts_updated`事件通知界面重读完整队列，异步列表用版本防止旧结果覆盖。主Chat可用，QuickChat新增两项编辑IPC仍由白名单拒绝，实际SubAgent继续由服务层拒绝。

保留先持久`sending`claim再发送、接受后记runId再出队的防重放协议，清理失败锁定且在自动队列显示原因；重启不自动重放未确认项。仍为存储版本2，可读取原8条队列；附件每项25MiB、总50MiB、配置快照、fork不复制及删除清理合同不变。

本轮实际验证及桌面运行证据见[1.3.3验证记录](docs/VALIDATION_1.3.3.md)本轮追加部分，不复用第58至61节数字作为自动队列证明。README、DESIGN、双语手册/日志及T3研究记录已同步当前合同。

### 最终收口验证

最终完整串行Vitest由捆绑Node在`apps/desktop`执行，退出0：**145文件通过/3跳过，1918项通过/14跳过，227.21秒**。验证记录中的1904项是同一轮收口前历史结果，不是另一套最终数字，也不与1918相加。最终TypeScript类型检查和Biome **381文件**通过；`pnpm build`通过，main **135**、preload **3**、renderer **2254**模块及25份TencentDB固定源哈希一致，产物为main **1620.64kB**、preload **31.47kB**、renderer JS **2580.45kB**、CSS **365.61kB**，入口文件为`index-DcGB_3ap.js`和`index-C2x_YhHG.css`。`.\package-win.cmd --check`退出0：**13,865项资源、生产依赖及1.3.3版本通过**。

最终`node scripts/queued-prompt-smoke.mjs`退出0，证据`.impeccable/review/v133-queued-prompts-1795060125059/result.json`记录**16/16组、38次本地Responses请求、9截图、0renderer错误和实际重启**。Work自动队列两项FIFO通过；超过25MiB的附件替换失败后暂停并保留原附件，0次自动请求，手动恢复后才发送原附件；队列直接`@General`关联的真实child完成后才发送parent后续，parent历史只含initial/followup，child保留独立任务正文。普通直接`@`保持原行为，18项lifecycle测试覆盖不伪造parent run事件且不开放SubAgent queue。早期`1795059737286`在`backgroundSession`选择处超时，已通过的3组和0renderer错误保留为失败历史；原因是helper只展开`showAll`、未等待初始group展开，修正为轮询先展开group再`showAll`并滚动目标到可见，mention夹具也移除了错误要求复制parent history的`parentHistory`断言。最终完整运行在这些夹具修正后通过。先前v1审查finding因无确切历史shape或写入证据已撤回；未修改队列storage或schema。

已实际查看最终光轨日间、800px英文夜间及附件替换失败截图，未见队列控件遮挡或横向溢出。9份相关Markdown可解析，154个本地链接目标存在、0缺失；smoke临时profile进程已退出，用户原有实验实例未关闭。最后运行时代码变更后已完成上述完整测试、构建和桌面验证，之后只修正smoke夹具及文档。没有生成安装包，没有安装/升级、云写入、付费模型、正常用户profile/Key、Git提交或推送。

## 63. 2026-11-19 / 1.3.3 README 与 GitHub Release 文案

用户准备自行提交新版本，要求同步 README 并准备 Release 标题及简介。本轮整理 README 的版本亮点，按模式、办公格式、技能/本地插件、十条自动队列和快捷窗口组织说明；明确 Gemini 原生协议、Gemini/DeepSeek 缓存及 Word 表格原生公式属于 1.3.2 已有能力，避免重复计作 1.3.3 新增。修正旧快捷键说明把 `Ctrl+Alt+L` 也称作二键组合的表述，保留其默认三键和录制支持范围。

新增 [Release 文案](docs/RELEASE_1.3.3.md)，含中英文标题、简介、亮点及使用/升级说明。建议沿用 `V1.3.3` 标签，正文使用该标签的 GitHub 绝对文档链接；维护者发布时需将标签指向包含本版改动的最终提交。124 个 Work 物理来源与 104 种源正文 SHA、93 个名称分别说明，不当成 124 项独立原创技能；Office 能力仍按条件和实际支持范围描述，不声明完整安装/升级或所有第三方环境已验收。

本轮验证为文档检查：项目现有 Marked 成功解析 README 和 Release 文案，49 个本地链接/图片、6 个页内导航锚点、6 个固定标签链接对应的本地源码目标均存在；三处应用版本为 1.3.3，所列脚本与启动入口存在，差异空白检查通过。固定标签目标核对是本地文件检查，不代表远端标签已创建或发布。完整结果见[验证记录](docs/VALIDATION_1.3.3.md)本轮追加节。

本轮只修改 README、Release 文案、交接和验证记录，未修改应用代码、许可、版本、schema9、政策修订号、图标、用户数据或历史发布元数据；未重跑应用测试、构建或打包，未创建标签、提交、推送、发布 GitHub Release 或执行云 SQL。第62节完整测试及上一轮打包资源核对继续作为对应轮次证据。

## 64. 2026-11-19 / 1.3.3 已有安装包的发布 SQL

维护者已自行完成1.3.3打包，并提供 `https://github.com/SkyH1aa/MingshenHarness/releases/download/V1.3.3/MingshenHarness-1.3.3-x64.zip` 下载直链。本轮新增 [publish-release-1.3.3.sql](supabase/publish-release-1.3.3.sql)，沿用 `public.mingshen_app_releases`、0003迁移及同版本幂等upsert，填入版本、721字符公告、实际ZIP哈希、大小和直链。由维护者在已部署0003的Supabase SQL Editor手动执行，之后检查 `mingshen_get_latest_release_v2()`；本轮未执行云端SQL或确认线上发布状态。

实际本地ZIP修改时间为2026-11-19 12:13:13（Asia/Shanghai），大小 **318504814字节（303.75 MiB）**，完整SHA-256为 `39039e54ec234f0c23ce629a6cb81aac5f26f979a264ff6f60f390f245d12d90`。对同一只读共享ZIP流重算哈希、读取归档并与 `.zip.json`、`.zip.sha256` 核对，全部一致。ZIP根目录仅有 `MingshenHarness-1.3.3-x64.exe`，解压长度319403978字节，流式SHA-256为 `2d896db38745bfe292528e514441e204cc462d3f9291b49449d01a3b6f24c669`，与旁置EXE相同；只读Windows版本资源显示ProductVersion为1.3.3，没有执行安装器。

Supabase README、部署说明和[1.3.3验证记录](docs/VALIDATION_1.3.3.md)同步已生成实际包及本地发布材料的状态。第62、63节“未生成安装包”是智能体对应开发轮次的历史边界，不改写成智能体打包；旧1.3.2/1.3.1/1.3.0 SQL及元数据保持原样。新SQL的字段、URL、64位SHA、字节范围、公告1000字符约束、upsert和returning静态核对通过，差异空白通过。

本轮没有重新下载远端ZIP、重新打包、安装/升级、上传、执行云SQL、读取正常用户DB/Key、提交或推送；本地产物一致不代表远端文件已独立核验或安装升级已验收。重新构建或替换ZIP后必须重算哈希和大小。若云端仍有8.8.8等更高生效版本，需维护者确认后处理，不自动更改其他发布记录。

## 65. 2026-11-19 / 1.3.4 稳定性修复最终验证

本轮将版本从1.3.3升级到1.3.4，修复并回归七项已核实问题：DeepSeek thinking 与 `execute_tool_chain` 的供应商状态续接、原生 Memory 摘要预算与提交竞态、Native Sandbox 有界停止与 typed tombstone、会话目录 delta revision 恢复、宿主快照/Git 恢复的路径竞态、工具结果缓存 generation 条目以及持久命令 cleanupError/名额清理。随后补齐退出服务的 `Promise.allSettled` 结算、Chat 中断恢复的 evidence/barrier/并发/租约复核、只读 recovery inspection 限制、句柄级工作区 I/O 的 reparse/junction/NTFS 硬链接拒绝和临时文件原子替换。DeepSeek 内部执行步骤仍保留在本地历史和界面；发往 DeepSeek Chat 的历史会折叠回原始链根结果，不发送未由供应商返回的合成 call/result 对。

最终本地验证结果：串行 Vitest **150个文件通过、3个跳过；2001项通过、14项跳过**，退出0，用时243.95秒；`pnpm typecheck`通过；Biome **389个文件**通过；`pnpm build`通过，TencentDB固定源25个模块一致，main/preload/renderer产物分别为1,714.86 kB、31.47 kB、2,581.92 kB JS与365.61 kB CSS；`package-win.cmd --check`退出0，预检通过13,865项资源、生产依赖及1.3.4版本；`git diff --check`通过。测试中的最小沙箱替身同时兼容了显式恢复确认调用，真实ToolRegistry仍会确认持久命令和Native Sandbox。

最终构建后再次通过用户入口资源预检；文档收尾8份Markdown可解析、149个本地链接目标存在且无NUL，只读进程检查未发现本轮Vitest、Git或taskkill残留。

本轮未调用真实DeepSeek或其他付费供应商，未启动真实MXC、Docker、Office COM，未进行NSIS安装/卸载/升级或正式1.3.4安装包验收，未执行云SQL、访问正常用户数据库/API Key、提交或推送。多文件Git/快照操作仍不是数据库级事务，外部并发可能导致部分完成但会返回失败并保留安全快照；脱离受管会话的系统级daemon也不在Native Sandbox的保证范围内。正式打包仍使用仓库根目录的`package-win.cmd`，打包后必须重新核对1.3.4 ZIP的SHA-256、大小和内部版本，不能复用1.3.3发布材料。

## 66. 2026-11-20 / 1.3.4 ChatAgent 分组快速新建

用户要求 ChatAgent 同组点击加号直接沿用上一对话的模型信息，不再显示完整的新建弹窗；版本保持1.3.4，schema9、政策修订号`2026-11-04.3`、原子图标与用户数据目录不变。`SessionService.createChatSessionInGroup(groupId)`由主进程权威会话数据选择同组、未归档、无parent的最近更新Chat，不依赖搜索、分页或置顶显示顺序。空组回退全局最近更新的未归档Chat；完全没有Chat时选择首个已启用、支持text的模型，推理等级为null。继承供应商、模型、推理等级、systemPrompt和compactionModel，保持primary Profile、无workspace、host及Chat受限权限；历史、草稿、附件、扩展与运行状态均不复制。最新来源的模型或推理等级失效时明确报错，不静默改用旧来源。

新IPC为`session:create-in-chat-group`，经shared/preload/main接入，QuickChat白名单继续拒绝此接口。`App.tsx`、`ChatSidebar.tsx`及`ChatView.tsx`接入直接创建，移除`NewChatDialog.tsx`及其专属样式。具名分组和未分组标题都有加号，侧栏顶部和空态创建未分组Chat；成功后选中，新对话所在分组会展开并清除搜索。App级in-flight保护与disabled/loading防止连点重复创建，失败在侧栏显示且窄屏会打开抽屉。组标题保留完整title，加号、重命名和删除为独立32px控件，长组名不会挤占操作。

最终定向Vitest为**4文件37项通过**：`session-service.test.ts`、`session-catalog.test.ts`、`quick-chat-controller.test.ts`、`session-catalog-sync.test.ts`，退出0、2.60秒。Node/Web类型检查与Biome **388文件**通过；生产构建通过25份TencentDB固定源哈希，main **137**、preload **3**、renderer **2254**模块，产物main **1,717.71 kB**、preload **31.64 kB**、renderer JS **2,578.96 kB**及CSS **365.20 kB**，入口为`index-DvFymHUX.js`和`index-9s72hnjt.css`。用户入口资源预检退出0，**13,865项资源、生产依赖及1.3.4版本通过**。

最终真实Electron专项`scripts/chat-group-create-smoke.mjs` **10/10场景通过、17截图、0模型/fixture网络请求、0renderer异常、0fixture服务错误**，证据位于`.impeccable/review/v134-chat-group-create-1795095868403/result.json`。覆盖继承与内容隔离、空组和首次回退、归档排除、搜索/折叠复位、双击防重、失效错误和修复后重试，以及简约/光轨、中英文、日夜和1440/800抽屉。截图已逐张检查；独立临时profile已清理，测试Electron已退出。旧agent-modes和orbit-workbench smoke同步无弹窗流程，但未在本轮重跑其完整场景。机械设计检查仅报告共享CSS的10条既有建议，没有据此重构其他界面。

README、DESIGN、双语内嵌手册/日志、Release与验证记录已同步。本轮未重跑完整后端套件，第65节2001项保留为稳定性修复阶段证据，不与37项相加；未调用真实模型、接触正常用户profile/DB/API Key、生成正式NSIS/ZIP、安装升级、执行云SQL、提交或推送。桌面专项覆盖Chromium视口几何，不代表完整Windows DPI及辅助技术矩阵验收。当前源码使用`run-experimental.cmd`运行，正式打包仍由用户执行`package-win.cmd`。

收尾10份相关Markdown可解析、157个本地链接目标存在且无NUL；三处版本均为1.3.4，renderer入口与上述最终构建一致，差异空白检查通过。只读进程检查未发现本轮桌面专项或其临时profile进程残留。

## 67. 2026-11-20 / 1.3.4 审查清单与输入原文修复

用户要求修复已核实的审查清单，并确认粘贴后自动进入格式预览的问题。版本保持1.3.4，schema9、政策修订号、原子图标、用户数据目录及既有未提交修改保留。粘贴、键入、IME和快捷键不再自动打开预览，只有手动点击预览按钮切换；草稿恢复仍保留用户当时的原文/预览选择，图片粘贴继续作为附件。

项目JSON和Markdown Agent只从已信任工作区加载，项目来源不能覆盖内置Profile；工作区内的`{file:...}`及LSP打开文件使用有界、句柄级读取。编辑重发在外层savepoint内提交Workbench状态、历史删尾与新消息、草稿消费、标题/status及工具输出索引清理；准备或持久化失败回滚，已接受之后的模型失败保留本轮真实消息。Chat Completions必须收到正式`finish_reason`，仅`[DONE]`或非空内容不够，不执行截断流中的工具。

附件统一为每条最多10个、单文件25MiB、合计50MiB，覆盖Renderer读字节前、主进程、草稿和队列。文档提取使用最多2个worker、384MB堆及180秒硬超时；Office包、ZIP条目/XML、文本和PNG/JPEG完整性均有限制。Excel创建与编辑共享100,000单元格工作量预算；公式、主动字段、外部连接和嵌入工作簿有拒绝策略和递归预算。旧稿/模板与COM前验证共享嵌入XLSX检查，跨`instrText`拆分的主动字段按原样合并再检查。结构、重算、渲染分别记录，`partial/unavailable/failed`不能冒充`verified`，抽样截断不算完整验证。

Host命令取消/错误以有界进程树停止和close等待结算，未确认清理保留tombstone、写入屏障及恢复确认，大输出仍有有界头尾恢复。启动失败执行有界清理并失败退出；MCP Token POST拒绝重定向，编辑密钥留空保留仍声明的键；Skills市场拒绝过期响应。Headless建会话共用SessionService，派生会话走专用fork入口。ACP失败、中断和提前终态均结算，并发prompt不能覆盖；abort默认10秒有界，503、网络异常或超时以“远端停止未确认”结算，不给正常任务增加总时限。

Browser本地预览同时限制顶层和子资源的会话、provider、guest和工作区绑定；实验入口每次验证固定沙箱哈希并重建当前源码。插件市场用进程内队列、跨进程独占锁、UUID临时文件和替换后回读；正常等待锁最多15秒，超过60秒的锁只报告路径和人工恢复说明，不按mtime自动删除，不能在可能仍有writer时清理锁。

宿主文档保存使用目标/祖先句柄、旧SHA复核、同目录temp/bak及提交后identity/size/hash复核。Windows实现仍是有短暂gap的两步rename，不是无间隙原子替换或多文件事务。正常abort/timeout尝试`recover-write`；shutdown期间恢复服务不可用时明确失败并报告`RECOVERY_STATE`及`RECOVERY_BACKUP`，保留旧bak，不能承诺强杀、断电或所有退出路径均会自动恢复。

本轮最终完整串行Vitest退出0：**155文件通过、3文件跳过；2115项通过、14项跳过，337.84秒**。首轮6项失败分别由Office/流终态旧夹具、异步启动等待和中文取消提示导致，逐项修正并以三文件95项统一复测后完整重跑通过，未放宽安全合同。Node/Web类型检查、Biome **398文件**、生产构建及差异空白检查通过；TencentDB25份固定源一致，main141/preload3/renderer2255模块，main1801.61kB、preload31.64kB、renderer2581.32kB JS及365.20kB CSS，入口`index-C1HWG2pE.js`和`index-9s72hnjt.css`。构建后用户入口`package-win.cmd --check`退出0，**13,865项资源、生产依赖及1.3.4版本**通过。

最终真实Electron专项串行通过：原文粘贴**9/9场景、23截图、32组测量**，格式预览**11/11、8截图、6组测量**，两套均各1次本地fixture请求、0异常/崩溃/服务错误/意外网络请求，全部31截图已逐张查看。覆盖两种风格、三模式、QuickChat、模拟IME、原生编辑、附件超限预检及运行中队列替换；不操作系统剪贴板。Browser边界**6/6**断言通过，工作区内页面/资产正常且工作区外脚本/图片/iframe/fetch拒绝；真实ASAR的离线OCR、页渲染、旧DOC、Word公式/Markdown/图表/工作簿与DOCX/PPTX作者依赖闭包通过。具体路径、失败重跑和边界见[1.3.4验证记录](docs/VALIDATION_1.3.4.md)，定向数字与完整套件有交集，不累加。

文档收尾11份Markdown可解析、169个本地链接目标存在且无NUL，三处版本均为1.3.4；本轮测试进程残留为0，临时Browser审计副产物不存在。正常用户实例、历史临时目录及既有工作区修改均保留。

未调用真实付费供应商、Microsoft Office COM、MXC/Docker或正式NSIS安装升级，未访问正常用户profile/数据库/API Key，未生成发布包、执行云SQL、提交或推送；真实输入法、完整Windows DPI/GPU和辅助技术矩阵也不在本轮证明范围内。

## 68. 2026-11-20 / 1.3.4 ChatAgent 联网开关与 Crow5 调研

用户要求在 ChatAgent 中增加明确的联网允许/禁止按钮，允许时不再逐次弹出联网审批，并调研 Crow5 相对 Mingshen Harness 的功能差异；Crow5 部分只调研，不据此实施功能。版本保持1.3.4，不新增schema迁移，不改变CodeAgent/WorkAgent权限、图标或用户数据位置。

ChatAgent 会话级联网状态保存在现有`app_settings`，旧会话默认允许以兼容现有行为。主聊天与快捷 Chat 提供“允许联网 / 禁止联网”按钮，发送准备、任务运行或审批等待时锁定；IPC和SessionService均校验会话忙碌状态。允许时只向模型开放`web_search`、`web_fetch`，ChatAgent工具执行不再逐次审批，网页HTTP(S)/公网目标限制保持不变。禁用时工具定义不发送给模型，普通与受管工具路径都由主进程再次硬拒绝。分支、同组快捷新建及快捷 Chat 会话续期继承来源会话的禁网状态，无来源的新Chat默认允许；队列派发读取发送时会话设置，不保存排队时的联网授权快照。

该开关只控制ChatAgent主动调用的网页搜索/读取，不阻断模型供应商API、更新检查或提交用户附件所需的网络；不得描述为应用整体断网。README、SECURITY、双语使用手册、双语更新日志及1.3.4 Release文案同步该边界。

Crow5 调研见Crow5与Mingshen Harness功能对比（本地留档 `docs/CROW5_COMPARISON_1.3.4.md`）。报告按Crow5官方当前首页、官方手册数据、官方自述和第三方资料分级，并以本仓库实现作为Mingshen基线。主要差异为Crow5公开的统一创作工作站、可视化多Agent协同、统一命令面板、可交互多标签终端、策划型Skill/MCP市场、代码时间线/单文件回退和图片无限画布；Mingshen更明确的优势为ChatAgent隔离、Office受控编辑与验证、本地插件SDK、后台SubAgent、自选模型及权限/恢复闭环。官网“500+ Skills”“200+模型”保留为宣传口径，官方手册v6.46.0适用于较早的v1.3.22说明，未将手册全部能力假定为v1.3.31实测。没有安装Crow5、做同任务基准或根据报告修改Mingshen产品功能。

本轮联网开关最终串行Vitest退出0：**155个文件通过、3个跳过；2121项通过、14项跳过，453.62秒**。Node/Web类型检查和Biome **398个文件**通过，生产构建main141/preload3/renderer2255模块及25份TencentDB固定源校验通过；`package-win.cmd --check`通过13,865项资源、生产依赖和1.3.4版本。真实Electron联网专项3/3、8张截图、0模型请求和0renderer异常；证据及布局覆盖见[验证记录](docs/VALIDATION_1.3.4.md)。宽范围Orbit smoke在前9项通过后，任务面板复载600px/ARIA断言超时于联网场景之前，原因仍待查；专项联网smoke通过不替代该未通过的完整布局场景。定向Quick Chat/SessionService新增断言与全量结果有交集，不相加。

Crow5报告仅为公开资料对比；没有安装对手产品、跑性能基准或据此实施产品功能。没有调用真实模型、访问正常profile/Key、执行云SQL、生成/安装NSIS、提交或推送。测试Electron和临时profile已退出/清理，用户已有服务进程未触碰。最终10份Markdown、153个本地链接、diff空白、脚本语法、Node/Web类型、Biome398文件及13,865项1.3.4打包资源预检均通过；无正式安装包。

## 69. 2026-11-20 / 1.3.4 创作工作面与项目协作扩展

用户确认继续实装创作工作站、生图工作台、AutoDrive、多角色并行总控、统一命令搜索、交互式多标签Shell、行评论审阅、分支/worktree项目视图和草稿辅助。版本保持1.3.4，schema9、政策修订号、原子图标、用户数据路径和现有框架保留。新增产品说明使用自身功能名称，不将外部产品名称作为实现或质量保证。用户曾提供带认证参数的外站链接；源码、文档和测试只使用公开页面或本地合成夹具，不保存该认证信息。

### 源码入口与合同

- `shared/creative-templates.ts`、`CreativeWorkstation.tsx`：348个原创工作流/内容模板，按任务类型匹配使用场景、章节意图、交付流程和验收要求；不是348份预渲染Office二进制文件。需求和章节可编辑，支持撤销重做、JSON导入导出及工作区草稿保存。交给WorkAgent只加入输入区，保留已有正文和附件，用户发送后才开始实际制作；取消选目录或草稿冲突不得显示交接成功。写入失败的草稿在同renderer切页后可恢复，成功持久化后清理恢复副本；持续失败时必须在刷新/退出前重试或导出。损坏/不可读的存储原值不覆盖，初次blocked且无失败副本的编辑只留当前工作面。空章节标题允许保存恢复。交接等待草稿保存及目标身份复核，失败在原页面显示，重试不重复追加；异步切会话不抢回旧目标。
- `main/image-studio/`、`main/providers/image-generation.ts`、`ImageStudio.tsx`：BYOK图片模型与语言模型分别选择。图片配置通过outputModalities区分，文本会话入口排除仅图片输出模型；生图使用OpenAI Images兼容接口，要求Base64图片，不追随供应商远程图片URL。润色先预览确认再生成，反推要求支持图片输入的语言模型。本地素材只存入固定userData子目录；画布支持平移缩放、图层编辑和带素材的工程导入导出。GIF是已选图片帧合成，不宣称文本到AI视频。
- `main/chat/auto-drive-service.ts`、`shared/autodrive.ts`：显式点击后，由当前模型结合历史、持久计划及有界仓库证据，只读提出3至5种不同方向。没有文件修改或命令工具，选择方案只交给草稿；任务活动、取消、会话删除和退出需统一结算。worktree模式只使用已建立的实际目录；尚未建立时明确失败，不调用`worktreeService.ensure`、不创建目录、不回退主工作区。读取遵循Profile权限，并在证据读取后及模型请求前再次核对。
- `main/chat/coordination-service.ts`、`shared/coordination.ts`、`ChatService.coordinate_agents`：模型明确拆解2至6个工作包并指定可用角色，使用真实子任务调度，并受已有并发上限、审批和文件写入租约约束。父Agent安排后可继续独立工作，再用wait_subagents补收。验证命令、独立QA和质量状态分别保存；缺少实际验证、命令受阻或失败均不能只凭QA文字标成通过。
- `CommandPalette.tsx`、`ProjectNavigator.tsx`、项目导航与搜索服务：Ctrl+Shift+P汇总当前模式可用命令、历史会话和工作区文件。项目图标、未读标记及分支/worktree视图沿用会话的实际记录；未记录的历史会话不能凭当前checkout伪造旧分支归属。
- `main/terminal/terminal-service.ts`、`InteractiveTerminal.tsx`：node-pty/ConPTY加xterm的真实交互Shell，多标签、输入、调整尺寸及停止。只允许主窗口主动创建、可信Code/Work项目、host或实际worktree、Full Access且非patch-only；不是新增模型工具，不对Chat、小窗或实际子Agent开放。窗口、会话和应用退出需要确认进程清理，失败保留可重试状态并显示错误。
- `main/workspace/local-review-service.ts`、`LocalReview.tsx`：Git、Branch、会话、上一轮四种范围；旧/新行编号、多行评论及版本指纹。发送前重新核对文件和diff，变化后保留评论并要求刷新；只有草稿持久化成功后才清空待交接评论，不自动发送聊天。
- `main/agents/draft-assist-service.ts`、`ComposerAssistControls.tsx`：独立润色模型、原文/建议预览、显式应用、单次临时指令和按工作区保存的语气。临时指令进入本次运行的低优先级上下文，随相应队列项保存，不改写历史正文或影响之后轮次；不能扩大任何工具或权限。

### 依赖与验证状态

新增生产依赖为node-pty1.1.0、@xterm/xterm6.0.0、@xterm/addon-fit0.11.0、gifenc1.0.3、sharp0.35.5及diff9.0.0；许可与用途记入THIRD_PARTY_NOTICES。终端与图片解码的原生模块及运行时DLL必须进入生产依赖闭包和asarUnpack检查，不能以开发机能加载替代包内校验。生图资产需要有界完整像素解码，GIF/WebP逐帧检查，暂不支持APNG。GIF编码核心使用成熟库，包装层继续限制帧数、像素和输出大小。本地审阅固定HEAD对象与受保护文件字节后在内存计算diff，并限制时间、编辑量及输出；Git配置和对象数据库仍是信任边界。

此节为本轮接续入口；最终完整测试、桌面场景、构建和资源预检数字统一追加到[1.3.4验证记录](docs/VALIDATION_1.3.4.md)本轮节。第68节2121项和既有Orbit smoke失败均属前阶段记录，不自动证明新增工作面已经验收。未生成正式NSIS/ZIP、未安装升级、未执行云SQL、未使用真实模型凭据或正常用户profile，也未提交或推送。

本轮完整串行Vitest最终退出0：**177文件通过、3文件跳过；2312项通过、14项跳过、0失败，411.88秒**，含LSP早到错误、真实ENOENT/EPIPE及关闭结算修复。完整套件之后的界面收尾修复了矮审阅面板评论按钮进入执行区、800px生图属性栏遮挡画布工具，以及更新提示和快捷键警告同时出现时的Orbit顶栏重叠；保留严格矩形/裁切/命中断言，不以中心可点替代完整可见。`studio-navigation.css`必须在`main.tsx`主题样式之后导入，避免相同特异度规则被覆盖。

最终Node/Web类型、Biome **457文件**、生产构建通过，TencentDB25份固定源一致；main157/preload3/renderer2290模块，产物分别为**1,997.89 kB**、**35.97 kB**、renderer JS **3,446.71 kB**及CSS **453.37 kB**，入口`index-D8KAw9p-.js`与`index-mD0ncncx.css`。真实工作流专项**12/12、5截图**；项目审阅专项**8/8、10截图、41组测量**；最新版创作/生图专项**14/14、32截图、180组几何记录**，合成更新提示与快捷键警告同时显示、800px双面板及680px抽屉边界均通过。路径及中间失败保留在验证记录，旧7/7审阅与13/13创作结果不是最终布局证明。ASAR夹具实际验证sharp像素解码、gifenc编码、diff及ConPTY输入/resize/退出；图片许可/打包专项9/9通过，但不是正式electron-builder安装成品验收。

最终构建后`package-win.cmd --check`退出0，**13,865项资源、生产依赖及1.3.4**通过。11份相关Markdown可解析、171个本地链接存在且无NUL；三处版本、最终renderer入口及diff空白检查通过，本轮桌面/ASAR测试进程残留为0。真实收费供应商、Office COM、MXC/Docker、完整Windows DPI/GPU/辅助技术与正式NSIS安装升级仍未验收；用户可用`run-experimental.cmd`运行源码，正式打包由用户执行`package-win.cmd`，完成后重新读取新ZIP的SHA、大小和内部版本。

工作流5张、审阅10张、创作/生图32张最终截图均已逐张复核，未发现新的明显遮挡；创作/生图主流程另抽查4张代表图。静态复核仅覆盖截图位置及面板状态，实际指针、完整矩形与滚动另由专项覆盖，不外推完整键盘、DPI或辅助技术验收。最新创作专项的全部命令结束，临时profile和测试进程已清理。

## 70. 2026-11-20 / 1.3.4 运行中引导

用户要求像现有Agent产品一样，在任务运行中发送补充信息而不停止模型。版本保持1.3.4，schema9、政策修订号、图标、用户数据路径及已有未提交修改保留。原有下一轮队列仍用于当前运行正常完成和清理之后的独立消息；本轮引导作用于当前run的后续模型请求，两者不共用派发时机。

### 行为与边界

- 主Code/Work/Chat及快捷Chat提供单独的发送引导动作，保留停止和下一轮队列。只有实际主模型任务接收引导，手动压缩、独立AutoDrive和实际SubAgent会话不开放。
- 引导只包含文字，附件和单轮临时指令需另行处理，不在后台丢弃。斜杠命令、`@`和手动扩展引用保留为普通文字，不触发配置、模型、权限或模式切换。沿用当前会话的权限、联网开关、审批、隔离和上下文预算。
- 每条最多8,000字符，等待接入最多10条，同一run累计最多32,000字符。提交绑定sessionId、runId和幂等requestId；过期run、收尾、停止或不支持的会话直接拒绝。草稿revision、实际正文和附件状态需在事务内复核，入队与消费草稿一同提交，失败保留草稿。
- 当前模型请求、工具批次及子任务继续运行；引导在完整的assistant/tool结果边界之后按FIFO加入，不能插入未完成的工具调用与结果之间。若当前模型返回最终文本而仍有待接入引导，则在同一run内继续模型请求，不能通过重建run假装保持连续运行，也不能绕过已有工具轮数预算。
- 状态区分等待接入、已接入和未应用。已接入表示进入本次后续请求上下文，不等于模型完成要求或外部服务确认执行。停止、失败或重启时，未接入内容可恢复且不自动重发；后来启动新run也不能静默清空旧的未应用正文。删除会话会清理该会话的持久引导记录。
- 主窗口与快捷窗口的事件、初次加载和迟到回执需按会话及run身份核对，不清空新的草稿、重置正在流式显示的输出或把已结束任务变回running。草稿接受事件与IPC成功回执可能同时到达，应保持幂等。

### 入口与验证记录

共享协议为`shared/run-steering.ts`，经`chat:steering-get`、`chat:steering-send`及preload接入ChatService。快捷窗口只允许自身有效会话，主进程仍负责全部运行和输入校验。Renderer使用`use-run-steering.ts`与`RunSteeringTray.tsx`显示等待和恢复内容，ChatView保留原有输入与队列流程。

本轮最终完整源码检查、真实Electron专项、文档和资源预检统一记录在[1.3.4验证记录](docs/VALIDATION_1.3.4.md)“运行中引导”节。历史第69节的完整测试和构建产物不能替代新增行为的本轮验证。正式安装包由用户执行`package-win.cmd`生成，未在本轮自动打包、安装、提交或推送。

2026-11-21收尾：本轮完整串行Vitest第二次运行退出0，**179文件通过、3文件跳过；2350项通过、14项跳过，0失败，396.83秒**；根脚本套件**98项**、Node/Web类型和Biome **463文件**通过。首次全量的审批测试超时及清理竞态已限于夹具修正，并保留失败记录。原有自动队列真实Electron回归**16/16、9截图**通过。引导首次功能复跑12/12，但截图复核发现Code/Work顶栏模式未被夹具正确激活，不能据旧场景名声称完整模式覆盖；修正后最终专项**12/12、7截图、7组测量、16次模式/会话一致性校验**通过，18次本地fixture请求中只有显式Stop提前关闭，0异常/崩溃/意外网络。全部16张最终引导/队列截图已逐张复核；英文Chat侧栏仍有少量既有中文，窄屏队列说明有省略显示，不代表完整本地化或辅助技术验收。

最终生产构建通过，TencentDB25份固定源一致，main159/preload3/renderer2293模块；main2,015.02kB、preload36.24kB、renderer JS3,466.41kB及CSS455.14kB，入口`index-BUZa0a33.js`/`index-BvW2yLct.css`。构建后`package-win.cmd --check`退出0，**13,865项资源、生产依赖及1.3.4版本**通过；11份Markdown、174个本地链接、三处版本及差异空白核对通过。本轮测试进程和临时profile已清理，既有用户实例保留。正式NSIS/ZIP、真实供应商、原生IME、完整DPI和辅助技术仍不在本轮证明范围内；打包由用户执行，源码预检不是安装升级验收。

## 71. 2026-11-21 / 1.3.4 工作站模板、Skill 版本与会话侧栏

- 保留原348个模板ID，新增432个场景；65种任务结构，每种12个场景，覆盖12类。每个场景均有简略版和详细版；详细版由独立场景的资料、任务、交付、风险及所属业务流程组成，并写出相应真实技能ID和适用理由。中文默认详细提示词按汉字核对，不能用标题、标点或英文型号凑数。
- 草稿`promptMode`是可选字段：新建为`detailed`，旧草稿缺字段时按`brief`读取。不迁移或重写旧JSON，不因版本切换丢弃主题、备注或章节。两版共用预览、复制及追加输入框逻辑；WorkAgent交接不发送消息、不改变工具授权。仅Code配置不能被静默替换以绕开兼容性检查。
- 模板数据、组合逻辑及回归位于`shared/creative-template-*.ts`；UI位于`CreativeWorkstation.tsx`，索引逻辑位于`creative-template-search.ts`。分类、格式及多关键词取交集，列表分页。仅当前草稿生成全文，避免为整库生成长提示词。各类Office协作产品按可用文件交付离线稿、规格或交接材料，不承诺原生专有格式和云端操作。
- 工作来源Skill仅在同一来源路径去掉唯一合法SemVer目录后完全一致时合并；不同路径、独立变体及来源仍可选。124份物理来源不删除，活跃发现和手动列表只显示同源最新版。`domain-skills.ts`和`session-builtin-capability-service.ts`负责活动目录、旧选择和上限，相关权限检查也覆盖运行与提示注入。针对旧ID有效且不匹配当前ID的明确范围规则只继承deny/ask，不继承旧allow或通用兜底；无论是否固定选择，取消或重选都不绕过旧限制。详情及测试证据见[1.3.4验证记录](docs/VALIDATION_1.3.4.md)。
- `workbench.css`将Code/Work会话侧栏控制区收紧到自然高度，只有会话列表伸展与滚动。不改Chat独立布局，也不改变分支、worktree和会话过滤逻辑。全量源码、真实桌面专项和打包预检均记录到验证页的新节，不引用第70节作为本次结果。

模板库最终默认中文详细提示词为1,128–1,454个汉字，平均1,246.67；同类模板共享专业流程及格式规则，不代表每项独立撰写800字，用户编辑后长度可变化。保留原348个ID和简略方式，目录按780个独立场景计数。Work来源保留124份物理资源，发现和手动选择展示98个活动来源，独立用途变体保留。收尾校正FTE口径和纯空白字段回退；模板/索引/绑定/持久化定向4文件48项通过。最终侧栏与项目审阅桌面专项10/10、20截图、60组测量通过；前两次夹具失败及实际边界均保留在[本轮验证记录](docs/VALIDATION_1.3.4.md)。

最终源码完整串行Vitest再次通过：181文件、2379项通过，3文件/14项环境跳过，0失败，391.58秒；根脚本98项、Node/Web类型、Biome479文件通过。生产构建main159/preload3/renderer2306模块，main2,021.39kB、preload36.24kB、renderer JS4,672.06kB/CSS458.94kB，入口`index-28RWupbL.js`/`index-CsLwKf3k.css`；资源预检13,865项与版本1.3.4通过。最终工作站/生图专项19/19、55截图及466组几何记录通过，6次本地合成请求、0页面/服务异常及0意外原生下载；全部截图已逐张复核，含三种布局的简略态、展开提示词原生滚轮到底及目录/预览打开状态。实际证据与未验证项统一记于验证页本轮节；未逐一评审780种真实Office成品，未调用真实收费模型或Office COM，没有正式打包、安装、提交或推送。

文档收尾12份Markdown、177个本地路径链接、28个标题锚点、三处版本和最终renderer入口核对通过，diff空白检查通过。两份桌面专项对应脚本/临时前缀的匹配进程及Temp目录均为0；正常实例、历史目录及已有工作区修改保留，查询范围及清理证据边界见验证页。

## 72. 2026-11-21 / 1.3.4 node-pty 打包重编修复

用户正式打包日志在资源预检后失败于`@electron/rebuild`重编node-pty的`MSB8040`：Visual Studio缺少Spectre缓解库。此前`--check`与自制ASAR夹具不能证明此阶段成功，保留为历史范围。当前node-pty1.1.0官方包已经包含Windows x64 Node-API预编译，官方install也优先使用预编译；不修改上游binding.gyp、防护、DLL或系统组件。

新增`package-native-dependencies.cjs`：对照锁文件SHA-512验证过的npm官方归档，固定校验7份预编译二进制SHA-256；源预检和afterPack共用验证，补查console-list绑定及JS入口。拒绝两套build/Release、Debug路径中的12种优先旧绑定；不删除用户依赖。通过electron-builder自身依赖锚点解析rebuild4.2.1，以同等prod/optional、sequential、Electron45.2.1与win32/x64选项，仅排除已校验node-pty。按照上游真实目录命名规则检查所有将被排除的实例，并在重编后重扫，目录集合变化即拒绝。任何失败不启动builder；成功后才传`npmRebuild=false`避免重复重编，保留正常生产依赖收集。不使用会关闭依赖收集的`beforeBuild`返回false方案。

真实`package-win.cmd --dir`退出0，生成`%LOCALAPPDATA%\MingshenHarness\BuildCache\windows-1.3.4-QbDHsf\output\win-unpacked\MingshenHarness.exe`，afterPack全部资源及生产依赖检查通过，EXE版本1.3.4。根脚本整套108项通过（含新增10项），0失败/跳过，48.04秒。`feature-asar-smoke.cjs --archive <实际app.asar>`在隔离Electron45.2.1中使用真实包内依赖，通过ConPTY输入/resize/退出及PID消失、sharp PNG/GIF解码、diff与gifenc；禁止回退宿主依赖。最初探测错误要求README仍在node_modules，但builder按既有配置将它保存在third-party-notices，夹具已分别核对实际布局；生产校验未放宽。此轮只改打包脚本、验证脚本和文档，不重跑全仓Vitest并冒称本轮2379项；源码版本保持1.3.4，未生成正式NSIS/ZIP、安装升级、提交或推送。最终检查见验证页新节。

## 73. 2026-11-21 / 1.3.5 简约主题、启动展示与桌面宠物

用户要求将当前版本升级为1.3.5，收紧默认“简约”主题，并加入可关闭的启动展示和可选桌面宠物。版本升级为1.3.5；schema、协议修订号、原子应用图标、用户数据路径和既有 Code/Work/Chat 能力保持不变；本节只记录源码入口与行为边界，完整命令结果以[1.3.5验证记录](docs/VALIDATION_1.3.5.md)为准。

### 源码入口与行为

- `apps/desktop/src/renderer/src/simple-workbench.css`：简约主题的局部布局和空任务区域收缩规则。该文件在现有主题样式之后加载，不能用全局规则覆盖光轨布局；没有计划或子任务时不保留大块空占位。
- `apps/desktop/src/main/desktop/startup-presentation.ts`、`apps/desktop/src/shared/startup-presentation.ts`、`apps/desktop/src/renderer/src/StartupApp.tsx`：启动展示控制器、IPC 阶段协议和独立 Renderer。默认值为开启（只有设置值严格为`false`才关闭），设有从控制器启动起约8秒的兜底，但定时器不能硬抢占同步磁盘I/O；可信窗口可以跳过。准备、服务、窗口和进入工作区阶段由主进程发送，加载失败、关闭或超时只结束展示，不以展示失败阻塞主窗口启动。启动页使用现有原子标识的动画表现，系统减少动态效果时保留必要状态文字和焦点。
- `apps/desktop/src/main/desktop/companion-controller.ts`、`apps/desktop/src/shared/desktop-companion.ts`、`apps/desktop/src/renderer/src/CompanionApp.tsx`：桌宠主进程状态机、共享偏好协议和透明独立窗口。默认关闭；开启后支持置顶、透明度、96–320px大小、拖动、工作区内位置钳制、位置恢复、问候、闲聊频率、闲置休息和通用任务提示。桌宠状态只映射开始、处理中、等待确认、完成、失败、休息等通用事件，不读取或展示模型回复、文件内容、路径、命令参数或审批细节。窗口关闭和应用退出会清理定时器与监听器，偏好仍保存在本地设置。
- `apps/desktop/src/renderer/src/components/DesktopExperienceSettings.tsx`：设置 → 桌面体验入口。启动展示和桌宠偏好独立保存；桌宠保存失败会保留待重试修改，状态事件按服务端基线、在途补丁和排队补丁合并，迟到事件不能覆盖更新的本地编辑。
- `apps/desktop/build/installer.nsh`、`apps/desktop/build/installer-header.bmp`、`apps/desktop/build/installer-sidebar.bmp` 及 `apps/desktop/build/installer-atom-mark.png`：Windows 安装器品牌资源和欢迎页动画脚本。资源预检与界面夹具不等于正式 NSIS 安装、升级、卸载或动画运行验收；正式包必须用本次源码重新执行`package-win.cmd`并读取产物元数据。
- 后续桌宠动作素材、透明帧验收、右键菜单和播放器接线方案见[桌宠动画素材制作指南](docs/COMPANION_ANIMATION_ASSET_GUIDE_1.3.5.md)。在本节对应的早期阶段，右键菜单和动作播放器尚未接入；后续实现与验证见第74节及1.3.5验证记录。

### 当前验证边界

最终 Node/Web 类型检查和 Biome 494 文件通过；桌宠/启动定向 2 文件19项通过，根脚本整套119项通过（含安装器4项及UI-only编译夹具）。生产构建退出0，main163/renderer2319模块、3个独立preload/3个HTML，入口`index-C0yzxWSu.js`/`index-CJ5P6Gmd.css`；桌面资源专项与13,865项资源/生产依赖/1.3.5预检通过。最终真实Electron专项7组、17截图通过，0Renderer异常/console error；覆盖简约日夜/紧凑窗口、光轨切换、启动设置重启、桌宠透明像素、三档大小、PNG/SVG对齐、正常帧差和减少动态效果静帧、Enter轻拍及真实Pointer拖动。轨道裁切已修正；隐藏状态条不做可见几何断言，仍记录实际样式并严格检查可见元素。96px信息较密，不能把截图和DOM检查外推为完整DPI/辅助技术验收。

较早完整串行Vitest183文件、2396项通过是阶段结果。最终源码完整串行回归退出1：176文件通过、7失败、3跳过；2389项通过、9失败、14跳过，627.24秒。失败7文件单独复跑仍121通过/9失败，312.45秒，涉及Windows junction/linked snapshot/真实PowerShell及EBUSY清理超时，不能宣称最终全量通过或无证据归因于负载。具体失败、阶段日志、本地截图路径和验证范围见[1.3.5验证记录](docs/VALIDATION_1.3.5.md)。安装器UI-only EXE被Windows拒绝运行，正式欢迎页轮播、安装/升级/卸载没有运行验收；未生成正式NSIS/ZIP，未推送、发布或执行SQL。

收尾补查中，最小Vitest junction探针、文件搜索junction、guarded static junction、guarded hard-link/reparse及真实PowerShell停止用例各自单独通过；但终端整文件复跑仍24通过/2超时，伴随EBUSY，根因未确定。这些补查不替代最终全量失败状态。对应测试进程已结束，未放宽安全断言或修改相关产品/真实测试；交付前再次类型检查和13,865项资源/生产依赖/1.3.5预检通过。

本轮有一次未经要求的本地提交`e6f58016 fix: make companion preference saves retryable`（桌宠控制器与测试两个文件），未推送；接续不要reset/revert或继续提交。其余工作区修改保留。试用入口为`run-experimental.cmd`，正式打包由用户执行`package-win.cmd`，不得用既有安装包或第72节1.3.4的证据替代。

### 桌宠视频素材指令补充

用户随后要求自行按现有桌宠生成各种交互视频。本轮新增[36段桌宠图生视频完整指令集](docs/COMPANION_VIDEO_PROMPTS_1.3.5.md)，保留原序列帧指南并增加互链。视频路线统一母版、首尾锚点、24/30fps源视频、纯色/Alpha处理、36段独立动作、三批生成顺序及右键菜单对应建议；明确持续状态的进入/循环/退出、左右朝向不可镜像、坐姿与悬空配准及循环实际验收。此轮只整理素材指令与交接，不新增运行时代码，不声称视频导入、完整右键动作菜单或漫游已接入；版本仍为1.3.5，不重复执行应用测试或打包，第73节既有验证边界继续有效。

## 74. 2026-11-21 / 1.3.5 桌宠视频动作、原生菜单与全屏启动

用户已提供36段角色视频，本轮将它们接入桌宠动作系统，版本保持1.3.5。第73节及其素材指令补充描述此前阶段，不再用于判断本节动作和菜单是否存在；本轮实际资源、构建和桌面验收统一追加到[1.3.5验证记录](docs/VALIDATION_1.3.5.md)。原始`36个桌宠动画/1.mp4`至`36.mp4`须完整保留，不覆盖源视频，不自动生成正式安装包或提交源码。

- `renderer/src/CompanionVideo.tsx`及`lib/companion-motion.ts`提供36动作映射与双视频槽播放；按任务状态、拖动、手动互动及休息切换进入、循环和退出片段。隐藏、停用动画和系统减少动态效果时释放媒体，加载超时或失败回退原角色静图。行走是动作预览，不代表自动桌面漫游；模型生成导致的身份、手部和姿态差异不因统一画布或去色自动修复。
- `main/desktop/companion-menu.ts`构建原生右键菜单，提供匿名任务及会话跳转、主窗口、快捷ChatAgent、互动、状态预览、休息/唤醒、置顶、位置锁定、大小、不透明度、动画开关、设置、暂时隐藏和持久关闭。桌宠只接收通用任务状态，不展示正文、路径、命令参数或审批细节；手动休息不停止Agent，预览不改写真实任务结果。
- 主进程和受限preload分别校验桌宠菜单、快捷Chat及动作IPC；快捷Chat仍沿用原有会话及权限边界。任务跳转不在Renderer接受导航前提前标记已读；桌面设置入口遵守既有未保存内容保护。设置保存失败的补丁和重试入口独立保留，显示/隐藏不能吞掉保存错误；输入中的休息分钟草稿不被任务事件覆盖。拖动设阈值并逐帧合并移动，外部锁定时清除捕获和拖动状态。
- 启动窗口使用主屏完整bounds与置顶等级，保留原子标识。轨道从屏幕边缘汇聚，真实阶段及跳过支持中英文；主窗口就绪后在动画下方显示，退场透明渐隐。正常展示按4,680ms可见等待加320ms退场控制为约5秒；500ms加载宽限、8秒总生命周期保护及失败放行分别处理，用户可提前跳过。慢启动、加载失败和同步磁盘I/O不保证精确5秒；完整DPI/GPU/多屏与正式安装升级另行验收。
- 动画显示后以`setImmediate`调度可选SQLite索引预读，仅在已同意协议、展示仍活跃且应用未退出时复用已有连接。两条固定的覆盖索引查询各`LIMIT 32`，只取常量，分别覆盖未归档顶层会话目录及Chat目录；不读取正文或凭据，不生成应用级缓存快照。临时将`busy_timeout`设为0并在`finally`恢复，失败不阻止启动。数据库打开及迁移仍在展示之前，索引页预热不等同完整首屏加载或性能提升证明；锁等待预算不构成对同步磁盘I/O的抢占时限。
- 首次未同意时，三份协议的读取等待本次启动展示结束，且主窗口原生`isVisible() && !isMinimized()`确认后才放行；`show()`调用完成或后台`showInactive()`都不能单独释放计时。`startup-reveal-gate.ts`默认以最多80次、每次25ms的有界轮询确认窗口可见；同一代际并发请求合并，取消、重载或窗口替换使旧代际失效，新的有效请求可立即重启。主窗口先`showInactive()`再`show()`；Windows真实运行曾发现跳过早于主窗口ready时`show()`返回但`visible=false`，已改为等待可见性后再放行。`DesktopController.policy`在异步文件读取后、改变计时或手册状态前再次检查。保留主进程与界面各自至少5秒门槛，避免5秒启动动画抵扣阅读时间；退出因草稿落盘失败而取消时恢复尚未完成的主窗口显示。
- `scripts/package-desktop-surfaces.cjs`检查三组HTML/preload及36个动作的字节、SHA和实际Renderer入口依赖图；源码存在或静态WebM签名不代表Alpha解码成功，必须结合真实Electron逐段解码检查。

动作调度修复前阶段的完整串行Vitest退出0：186文件通过、3文件跳过，2438项通过、14项环境跳过，0失败，336.57秒；报告位于`.impeccable/review/v135-companion-full-vitest.json`。该结果不覆盖后续`greeting`到`idle`切换误清排队跳舞的修复。第73节此前全量超时失败仍为真实历史结果，不改写为通过；本轮也没有为通过测试放宽那些边界断言。素材验收、后续构建和真实桌面检查继续以验证记录的本节追加结果为准。

36段最终WebM为720×720、24fps，合计31,863,747字节和4,404帧；第20/22段各145帧约6.042秒，其余各121帧约5.042秒。`scripts/prepare-companion-motions.cjs`通过显式指定的开发期FFmpeg/FFprobe执行有界流式解码、边界连通去红底及VP9 Alpha编码；不捆绑外部媒体运行时。`scripts/companion-video-key.cjs`固定去色算法，第21段先去底，再缩为512×512并放入720×720透明画布的x101/y208位置。清单`renderer/companion-assets/motions/manifest.json`逐条记录来源/输出SHA、大小、帧数、时长及采样；清单SHA为`98924497d6317c325fed0afb67fcb636d674333994a47669d80a3d49843d5f37`。透明样本中alpha=1仍会计入大于零的统计，不能用它推定可见角色面积。全部浅/深背景接触表已查看，部分手指/皮肤边缘有抠像损失及轻微红边，源视频角色、服饰和姿态差异保留；不保证无损抠像或无缝衔接。

素材就位且动作调度修复前的阶段中，根脚本完整套件137项通过、0失败/跳过，25.99秒；Biome500文件通过。该阶段生产构建退出0，main164模块/2,072.86kB、renderer2358模块，三组HTML/preload及36段动作的入口可达性与SHA检查通过；13,865项资源、生产依赖和1.3.5版本预检通过。主入口为`index-DZcYCaeS.js`/`index-CJ5P6Gmd.css`，桌宠为`companion-nF_tdeLQ.js`/`companion-BQvzCU6b.css`，启动为`startup-DiQLLh_R.js`/`startup-s2DYVeUi.css`。这些是该阶段源码构建证据，不覆盖后续动作调度修复；真实Electron逐段播放、菜单和全屏展示的结果仍按验证页后续记录，不等于正式安装/升级验收。

动作调度随后修复了问候结束时清空待播互动的问题：普通状态切换保留待播手动动作，拖动、休息、成功、失败及明确取消仍按规则中断；任务徽标立即反映真实状态，工作动画可能等待当前互动结束。动作调度修复后、启动可见性修复前的阶段全量为188文件通过、3跳过，2,453项通过、14项环境跳过，0失败、311.09秒；报告见`.impeccable/review/v135-five-second-final-vitest.json`及同前缀日志，不能取代后续最终回归。启动可见性修复后的最终完整串行Vitest为188文件通过、3跳过，2,460项通过、14项环境跳过，0失败、318.75秒，报告见`.impeccable/review/v135-startup-complete-final-vitest.json`及同前缀日志。最新根脚本套件137项通过、0失败/取消/跳过，30.25秒；Node/Web类型检查、Biome504文件、生产构建、桌面入口资源检查及13,865项/1.3.5打包资源预检通过。最终Electron专项为22组、88张截图、68组几何记录、36/36动作解码、0异常与0 console error，结果与范围见[1.3.5验证记录](docs/VALIDATION_1.3.5.md)。首轮smoke清理遇到迟到本地SSE夹具请求，已调整夹具收尾等待请求结算，未改产品断言；保留中间失败及历史全量超时，不据最终单次通过推断原超时根因消除。生产构建和资源预检不替代正式NSIS安装、升级或卸载验收。

## 75. 2026-11-22 / 1.3.5 桌宠任务面板、待机互动与 Chat 批量管理

版本保持1.3.5。本轮在既有桌宠基础上增加真实工作会话列表、状态和本地耗时，支持折叠与可靠跳转；同一会话的多项运行合并，等待确认优先。标题默认显示，可在桌面体验设置或菜单关闭；成功保存后主进程先脱敏，桌宠IPC标题为`null`，面板与菜单使用匿名名称。标题本身可能敏感，关闭但保存失败时仍可能显示，设置页明确标注尚未生效。桌宠不接收正文、目录、命令参数或审批详情；跳转须由主界面实际接受，失败、未保存计划拒绝、页面重载、超时与并发会有回执，不能提前标记已读。

- `companion-controller.ts`计算真实工作区内的窗口几何并通过`state.layout`传递有效角色尺寸与面板高度；小工作区的适配不改用户保存的96–320px大小。显式`enabled:true`在窗口创建或显示瞬时失败后可重试，修改其他设置不重新打开暂时隐藏的桌宠。
- 待机趣味动作可设为关、低、普通、高，间隔分别约180–300、90–180、45–90秒；只在无活动任务且动态效果可用时触发。免打扰暂停自动问候、闲聊、趣味动作及自动休息，不停止Agent或阻断手动互动。喝水只是角色动画，不是独立健康提醒。手动轻拍、自动问候与随机挥手的来源分别处理。
- `CompanionVideo.tsx`在自动动作被任务或免打扰中断时释放旧视频，不等新片完成解码；迟到的`play()`结果不得重新显示旧片。媒体故障回退静图，后续动作或重新打开时允许重试，不永久拉黑失败片段。
- `ChatSidebar.tsx`复用既有会话批处理计划与后端保护，支持跨分组、按搜索结果多选归档、恢复及永久删除；归档/删除确认、运行任务保护、草稿落盘与失败逐项反馈保留。归档暂停关联定时任务，恢复不自动重启；批处理期间限制冲突导航和创建。
- 本轮重新处理全部36段动作，补充闭合红色背景区域与特定片段地面残影的保守清理；原始36份MP4只读保留。最终清单、浅深背景检查、构建及Electron实际结果见[1.3.5验证记录](docs/VALIDATION_1.3.5.md)新增节，不沿用第74节旧清单SHA或大小。

调研范围与迁移取舍见开发调研记录（本地留档 `docs/COMPANION_RESEARCH_1.3.5.md`）。本轮没有新增后台麦克风、屏幕采集、自动批准、隐式额度读取、桌面自动漫游、桌宠插件包、每日统计或养成系统；主界面已有审查、检查点和引导不等于桌宠新增这些操作。保持既有权限、用户数据路径、版本、应用图标与启动展示行为。

本轮第一阶段完整串行Vitest190文件、2506项通过，14项环境跳过；显式启用重试补丁后再次全量为189文件、2508项通过，1项失败、14项跳过（348.57秒）。失败为`guarded-workspace-io.test.ts`闲置回收用例收到守护进程退出，不是超时；单独用例、整文件13项和重复10次随后均通过，但缺少退出来源证据，未修改worker或放宽断言，不能声称该次全量通过或根因已经解决。最后构建、资源及桌面专项结果继续以验证页追加内容为准。

后续补齐桌宠导航的同步预检、最终领取、过期回执及并发顺序保护，未保存的消息编辑、项目记忆、跨目录文件编辑、生图及工作站草稿遵守离开保护。快捷Chat主进程切换先锁定Renderer，等待在途输入处理及草稿保存，再提交目标快照/归档状态后解锁；未保存历史编辑、保存失败及revision冲突保留原会话供处理。Chat跨组批处理期间暂停冲突输入与新建/导航，逐项失败可重试。最新完整串行Vitest为**196文件通过、3文件跳过，2,621项通过、14项环境跳过，0失败，345.05秒**，最终JSON为仓库`.impeccable/review/v135-companion-followup-final-vitest.json`，SHA-256=`29fd1443a06a476755b97c763d28e5a3eb93055e3a93760c07c8fac26e186900`；同名旧log仍属于190文件/2506项阶段，不要混用。历史守护进程退出根因没有因此被证明消除。

最终第33段仅对精确原片SHA启用下部ROI独立红幕碎点清理，保留完整8连通人物、低alpha桥、斜向连接及肤色/异色域。121帧编码前RGBA证明及编码后浅深背景预览见`.impeccable/review/companion-33-debris-fix-135/final/`；该证明不代表有损WebM像素不变。第33段为797,420字节、SHA=`5457bed21ae4a675cd819e5b9772cf4ef5968f14c21666a3cbe86fee3c30bbba`；其他35段输出及36原片SHA保留，36段最终合计32,760,385字节/4,404帧，manifest SHA=`11bf5abcb116e07a9920288e644469f72546e476d42bb1960ecfd7a0638bf557`。320px预览未见可辨鞋边碎点，放大仍可能有极低Alpha色晕、边缘残色或抠像损失；不宣称逐像素完美或无损。

最终媒体冻结后根脚本整套157项通过、0失败/跳过，29.75秒；Node/Web类型检查、Biome519文件、生产构建、3组桌面入口/36动作SHA与引用图、13,865项资源/生产依赖/1.3.5预检通过。主入口`index-Ca2GyCVz.js`/`index-Bg4OjqQj.css`、桌宠`companion-DAKnv3x9.js`/`companion-Dddzz5AG.css`，启动入口保持`startup-DiQLLh_R.js`/`startup-s2DYVeUi.css`。最终真实Electron专项结果仍按[验证记录](docs/VALIDATION_1.3.5.md)本轮后续条目，不把构建或静态预检当作桌面/正式NSIS安装升级验收。

工作会话与Chat批量管理的完整真实Electron专项随后退出0：32组、118截图、75组几何、36/36旧媒体解码各3时点，0异常、0 console error、0截图重试，结果为`.impeccable/review/v135-desktop-experience-1795338412733/result.json`。覆盖真实工作状态/耗时/标题脱敏、240×280小工作区、未保存消息/项目记忆拒绝跳转、延迟导航领取、真实待机与迟到播放保护、跨组批量归档/恢复/删除、第二页目录失败恢复、快捷Chat及主窗草稿revision冲突与删除后迟到保存。中间焦点前提、Electron夹具方法代理、错误选择器、合成有限动画采样及纯截图超时均如实记录在验证页；产品断言未放宽。纯截图可有一次受限重试，最终未触发；历史失败根因不因后续通过而确定。专项进程及临时profile已清理。该次产品回归发生在下述透明RGB扩散媒体更新之前，后续媒体须另行构建与解码，不混用资源证据。

最终36段再次接入6px透明RGB扩散以减轻VP9色度采样的红边回流，只更改去色后完全透明像素的RGB。4,404帧及385,716,795个非零Alpha像素的逐帧比较证明扩散前后Alpha及非透明RGBA不变；证明止于第21段缩放和有损编码之前，不能推成最终成品无损。第12段小样轮廓红色优势指标下降约30%至38%，但整体合成MSE略升；浅深接触表已逐张查看，高倍仍可能有细微暖边。最终36段为47,530,948字节/4,404帧，较前一版增加14,770,563字节（约45.1%媒体体积），36原片SHA保持不变。manifest SHA=`541f509ccc77128f9ee8edc47c8e926c4533e0ddb61ca9f2782e7ba33c279f13`；生成脚本SHA=`cd5f1ae86d243df3feb994737f115256ee8a3cfc103e85a536d38b0d98e3e9c0`、key脚本SHA=`b426f0041eca0dc185e11d53e58f5c4d93926122b408a4f2f261b6943633ae24`。证明和接触表见`.impeccable/review/companion-edge-alpha-audit-135/final-36-report.json`及同目录`final-36/`；不再复用上一段32,760,385字节或旧清单作为当前媒体结果。

这次媒体冻结后根脚本完整160项通过、0失败/跳过（23.56秒），生产构建、3组桌面入口/36媒体SHA引用图及13,865项资源/依赖/1.3.5预检均退出0；桌宠入口更新为`companion-DR-7HiLX.js`，主工作台和启动入口保持。新构建运行`desktop-experience-smoke.mjs --media-only`退出0：2组、38截图、2几何，36/36视频各3时点共108次采样，透明/可见非黑/帧变化断言全部通过，0异常、console error与截图重试。结果为`.impeccable/review/v135-desktop-experience-1795339351075/result.json`，SHA=`92e8222d0eedbeb1f46ecdaa2f39d961cce8f13b98be84755aff6b027ed12ddc`；当前smoke脚本SHA=`807090ad2bf80931d8e532e40450b54abb03e8fdcdf8660584a8b6c0740cf21f`。该媒体专项不冒充完整32组产品再测，应用逻辑仍使用上述2,621项及完整32组的对应证据。Node/Electron专项进程和临时profile均清理；相关文档入口经双语交叉核对，未生成正式安装包、安装、发布或推送，版本保持1.3.5。

## 76. 2026-11-22 / 1.3.5 本地插件故障、逐请求 Hook 与网页预算修复

版本保持1.3.5。用户导出的1.3.4日志包含12次 `SKILL_RESOURCE_NOT_FOUND`，根因是 Harness Plugin API 技能声明了缺失的按需参考资源；补齐清单、Hook、接口、Schema和开发流程参考，并让 `use_skill` 在资源缺失时列出可用相对路径。插件校验现在区分单插件目录和 `marketplace.json` 市场根，市场根逐项检查目录而不注册或安装。用户插件 `route-marker/hooks/hooks.json` 的日志显示 UTF-8/JSON 字符串未闭合，属于该插件源文件内容问题；本轮不改写用户工作区插件文件，校验会明确拒绝错误声明。

- `web_search`、`web_fetch` 的单次总请求预算调整为90秒，搜索备用来源共用同一截止时间；将用户取消、90秒超时及网页服务/网络错误分开反馈。此预算不覆盖模型请求或其他工具。日志中历史“operation was aborted”还包含较早版本的多个阶段及非搜索请求，不能把所有旧记录归因为同一20秒超时；90秒也不能修复DNS、断网、远端拒绝或协议不兼容。
- `BeforeModelRequest` 为prompt-only Hook，覆盖主 Code/Work 活跃运行的每次模型请求、后续轮次、网络重试及该运行触发的压缩/记忆请求。实际由活动父运行经 `runSubagent` 创建的子任务，初始读取父会话选择及派生时已激活插件，父运行之后按需激活的插件在该子任务下一次未发送请求前生效。状态位于独立prompt-only集合，不写入子任务运行激活/MCP集合；子任务不获得插件MCP、动作Hook、`UserPromptSubmit`、`Interrupt`、命令或 `local_plugin`。独立 `@` 子会话、Chat、安全审批、AutoDrive、草稿润色和运行后标题请求仍不在该Hook范围。
- 验证与运行共用 `plugin-prompt-declaration.ts`。`BeforeModelRequest` 的 `type:"prompt"` 若缺少非空字符串 `text`，目录校验直接报错；运行时遇到同类已安装插件坏声明时fail-closed，不发送该模型请求。command/MCP嵌套的prompt形状不会被误解析或执行。Hook声明读取失败、超时或超出单项/合计预算均在发送前失败。
- 市场更新每轮round-robin最多扫描10个市场、每个清单最多200条，按市场缓存候选并合并跨批结果；只替换本批市场结果，并复核市场身份、provenance、安装状态与版本以清理已移除、卸载、来源不符或已追平的候选。UI明确表示轮换下一批，不声称一次检查全部市场。无来源或来源不可追踪的直接导入插件不按同名自动认领；用户确认来源并点击更新后才安装，不会静默执行新版。
- 技能参考、SDK、创建器说明、中英文本地插件手册/更新日志及README已同步上述行为与隔离边界；README另修正了旧的750ms跳过说明，改为3秒总预算、请求发送前fail-closed，并记录实际派生子任务只继承提示文本。90秒请求反馈及市场轮换说明也同步到双语使用手册。版本、数据模式、协议修订号均不变。

本轮验证：7个受影响测试文件（插件校验/Hook/子Agent/市场轮询/网页/压缩）**161项通过、1项平台跳过**；聊天模型与压缩缓存的另4文件回归**214项通过**。根 Node 脚本套件**160项通过**；类型检查通过；Biome **522文件**通过；生产构建退出0（main 171模块/2,149.03kB，renderer 2,362模块）；桌面入口资源专项通过；`package-win.cmd --check`核对**13,871项资源**、生产依赖与1.3.5。隔离 Electron 插件 smoke 退出0：**27场景、89次模型请求、15张截图**；新增子Agent证据为父3次/子2次请求均含标记，子只读工具循环完成，未暴露插件MCP工具且Hook调用日志未变化。结果为`.impeccable/review/v133-local-plugins-1795351462798/result.json`，SHA-256=`e1490d265b8da7ed2a4376d69717b68eb2f85d6f2ae9a6bea21aa05e52b77a0f`；当前smoke脚本SHA-256=`9ff28a56c5fd6831fb3a1555a9424aae8c44599c79ff228087feab45d8691b79`。

本轮 `pnpm test` 的完整回归退出1：**191文件通过、6文件失败、3文件跳过；2,664项通过、7项失败、16项跳过**。全部7项失败均在 Windows 创建 junction/symlink 的夹具准备阶段返回 `EPERM`，没有抵达被测安全断言，分布于LSP、`local_plugin`、Terminal、guarded workspace IO（2项）、LocalReview及WorkspaceSearch；不放宽链接安全测试，也不将本次全量写为通过。`pnpm lint`、类型、根脚本、构建和打包预检通过；未生成正式NSIS/ZIP、未安装、未发布、未执行SQL或提交/推送。完整记录见[1.3.5验证记录](docs/VALIDATION_1.3.5.md)。

最终交接复核：README文案同步后，插件验证/Hook/市场/SubAgent/网页/压缩与模型流共9个Vitest文件**289项通过、1项平台条件跳过**；`node scripts/package-desktop-surfaces.cjs`通过（3个preload、3个HTML、36段47,530,948字节动作素材）；`package-win.cmd --check`通过（13,871项资源、生产依赖及1.3.5）；`git diff --check`退出0，只有既有LF/CRLF转换提示。README只改文档，无需重建生产入口。打包预检没有生成正式安装包；此前7项junction/symlink夹具`EPERM`仍是完整Vitest的真实环境失败。

## 78. 2026-11-22 / 1.3.5 生图配置复核与桌宠置顶补强

版本继续保持1.3.5。Image Studio已有的质量、自动/预设/自定义尺寸、比例、透明背景、1–10张生成与素材原图下载流程复核保持：共享schema校验请求，主进程检查供应商返回的Base64图片并按素材ID使用系统保存对话框导出。只接受兼容模型实际支持的参数，供应商拒绝时返回错误；本轮未增加模型能力猜测或静默降级。

- `companion-controller.ts`在Windows置顶且可见时每200ms重新应用topmost并调`moveTop()`，覆盖未产生`blur`等Electron窗口状态变化的可见遮挡。原生右键菜单打开期间暂不重提Z序；检测到隐藏/最小化后120ms尝试无焦点恢复。主动隐藏、关闭、禁用、取消置顶和退出仍取消相应恢复逻辑。
- 中英文用户手册、更新日志、README和1.3.5验证记录已同步。真实Win32 `Win+D`、`Win+M`、其他进程/原生浮层、UAC、独占全屏及不同Windows会话尚未实测；此逻辑不是Shell豁免或对所有系统窗口的保证。

本轮6个受影响Vitest文件**101项通过**；完整串行Vitest**198文件通过、3文件跳过，2,694项通过、15项跳过、0失败**。根Node脚本**160项通过**；`pnpm typecheck`、Biome **523文件**、`pnpm build`（main171模块/2,162.20kB，renderer2,362模块）、3组桌面入口/36段动作资源检查及`package-win.cmd --check`（13,871项资源、生产依赖和1.3.5）通过；`git diff --check`退出0，只有已有行尾提示。完整结果见[1.3.5验证记录](docs/VALIDATION_1.3.5.md)本节。未生成正式NSIS/ZIP、未安装或发布、未提交/推送；没有改变数据schema、协议修订号、用户路径、图标或版本。

## 77. 2026-11-22 / 1.3.5 生图工作台与桌宠置顶恢复

版本保持1.3.5。生图工作台当前完整请求设置包括质量、自动/预设/自定义宽高、比例、透明背景与1–10张输出；设置通过共享schema验证并存入工作区，再经主进程发送到OpenAI Images兼容`/images/generations`端点。供应商/模型不协商各参数支持矩阵，故不支持项依赖供应商错误明确反馈。返回图片要求Base64，拒绝远程URL并校验格式、尺寸、请求数量及合计字节后才写入素材。每项素材的下载只通过素材ID进入IPC，主进程先复核素材再打开系统保存对话框，不接受Renderer任意目标路径。

- `companion-controller.ts`的Windows置顶仍使用Electron `screen-saver`层级；失焦时重新申明置顶并调用`moveTop()`。置顶且未被用户主动隐藏时，以200ms单次递归定时器监视Electron报告的`isMinimized()/isVisible()`；检测到隐藏后等待300ms恢复，并优先通过`showInactive()`避免主动抢焦点。用户隐藏/关闭、禁用、取消置顶、替换窗口和退出都会清理恢复/看护定时器。该实现只在检测到的窗口状态上做应用级尽力恢复，不是对Win32 Shell的豁免，也未实机按`Win+D`验收；不能保证覆盖UAC安全桌面、独占全屏、不同Windows会话、系统级窗口或不暴露为hidden/minimized的cloaked状态。
- 中英文README/用户手册/更新日志同步下载、生成选项、供应商兼容边界和桌宠置顶行为；文档不把模拟事件测试写成真实Shell验收。未改变数据schema、协议修订号、用户数据目录、图标或版本。

本轮最终验证：Image Studio/Preload与桌宠控制器定向5个Vitest文件**89项通过**；完整串行Vitest `pnpm --filter @mingshen/desktop exec vitest run --maxWorkers=1 --no-file-parallelism`为**198文件通过、3文件跳过，2,692项通过、15项跳过、0失败**，282.50秒；新增桌宠看护测试通过，但模拟的是无Electron事件时的隐藏状态，不是实际`Win+D`。根Node脚本套件**160项通过、0失败/取消/跳过**；`pnpm typecheck`通过；Biome**523文件**通过；生产构建退出0（main171模块/2,161.74kB，renderer2,362模块）；`node scripts/package-desktop-surfaces.cjs`验证3组preload/HTML和36段动作通过；`package-win.cmd --check`验证**13,871项资源**、生产依赖及1.3.5通过；文档同步后`git diff --check`退出0，只有既有Windows行尾转换提示。未生成正式安装包、未安装、发布、提交或推送。

## 79. 2026-11-23 / 1.3.5 NSIS 欢迎页插件解析修复

用户正式打包已通过Electron准备、生产构建、13,871项源码资源/依赖预检及afterPack校验，但NSIS编译在自定义`installer.nsh`调用`${If} ${isUpdated}`时找不到`StdUtils::TestParameter`。本机`nsis-resources-3.4.1`缓存SHA-256与electron-builder内置校验值一致，Unicode插件目录内的`StdUtils.dll`存在；未清理或修改全局缓存、`node_modules`或上游工具。

欢迎页改用NSIS内置`FileFunc.nsh`解析`/updated`参数，在自定义include被读取时不再提前触发StdUtils插件调用；更新安装仍跳过欢迎页。用户重试后发现冗余且未引用的页面离开回调触发NSIS `warning 6010`并被electron-builder视为错误；已删除该回调，清理仍在`nsDialogs::Show`返回后执行。真实makensis隔离夹具现启用`/WX`并验证无警告，`node --test scripts/installer-visuals.test.cjs` **4项通过**；`node scripts/installer-visuals.cjs`通过；`package-win.cmd --check`通过（**13,871项资源**、生产依赖与1.3.5）。完整正式打包尚未再次运行，未确认NSIS/ZIP生成成功；版本1.3.5不变。详情见[1.3.5验证记录](docs/VALIDATION_1.3.5.md)新节。

## 80. 2026-11-23 / 1.3.5 NSIS 警告修复与正式包完成

后续重试发现两项新的NSIS严格警告：`warning 6040`来自electron-builder默认加入26种语言，而欢迎页自定义字符串只定义英语/简体中文；`warning 6001`来自仅给测试追帧使用、正式安装器未启用的`TraceFile`变量。`electron-builder.yml`现在将`nsis.installerLanguages`限定为`en_US`和`zh_CN`，保留双语选择并与LCID 1033/2052匹配；删除无产品用途的TraceFile变量和条件代码。测试及打包预检会断言安装语言配置，真实NSIS fixture以`/WX`编译并检查没有警告。`warning 6010`冗余离开回调已在第79节记录移除。

完整正式打包退出0：生产构建、13,871项资源/依赖预检、afterPack及NSIS安装器/卸载器生成通过；安装器保持未签名。实际发布目录`apps/desktop/release-artifacts/`包含1.3.5 x64 EXE、ZIP、ZIP SHA-256及JSON元数据。EXE大小379,004,650字节，文件及产品版本资源均为1.3.5，SHA-256=`e5bb860cb8358069d465f28fdc07b94720fe3150dca2ab12f34c8a21b938200`。ZIP大小378,071,417字节，SHA-256=`c7dec5c38ac1af95f737752bd44f82e0605b00fa0e8f736290665e971e9620e1`；`.sha256`文件和JSON中的SHA、大小、文件名、版本均与ZIP实测一致。

`node --test scripts/installer-visuals.test.cjs` **4/4通过**（严格NSIS编译无警告）；`node scripts/installer-visuals.cjs`通过；`package-win.cmd --check`通过（13,871项资源及1.3.5）；正式打包最终退出0。没有安装或运行新EXE，也没有改变版本、schema、协议修订号或用户数据；未提交/发布。

## 81. 2026-11-23 / 1.3.5 Release SQL

维护者提供1.3.5 GitHub ZIP直链并要求补入完整文件大小和SHA-256。新增[发布脚本](supabase/publish-release-1.3.5.sql)，使用 `public.mingshen_app_releases`、0003 ZIP字段和 `on conflict (version)` 幂等upsert；本地实测 ZIP 为378,071,417字节，SHA-256=`c7dec5c38ac1af95f737752bd44f82e0605b00fa0e8f736290665e971e9620e1`，与 sidecar/JSON一致。脚本公告符合notes 1000字符限制，链接使用维护者提供的 `V1.3.5/MingshenHarness-1.3.5-x64.zip` 直链。更新[Supabase说明](supabase/README.md)与[1.3.5发布说明](docs/RELEASE_1.3.5.md)。远端ZIP未下载，本轮未上传、执行云端SQL、提交或推送；维护者须在已部署0003的Supabase SQL Editor手动执行。

## 82. 2026-11-23 / 1.3.6 生图画布库版本与文档接续

本节保留文档准备阶段的历史状态；源码实装和最终验证已由第83节及[1.3.6验证记录](docs/VALIDATION_1.3.6.md)接续，不再适用下文“未执行”的阶段判断。

用户要求版本升级为1.3.6，并实现生图画布的新建、导入、重新打开、重命名、关闭及“我的画布”文件管理。本轮文档工作仅同步版本和交付边界，不改变1.3.5历史发布文案、验证数字、桌宠说明、正式包SHA-256、大小、GitHub直链或`publish-release-1.3.5.sql`。

- 根`package.json`、桌面`package.json`和`apps/desktop/src/shared/release.ts`统一为1.3.6；`package-win.cmd`、`run-experimental.cmd`和本地插件SDK说明同步显示1.3.6。`electron-builder.yml`和打包脚本继续从桌面`package.json`动态读取版本。
- README增加1.3.6生图画布库说明，并把当前Release、验证、预期EXE/ZIP和构建缓存路径指向1.3.6；1.3.5功能段落和桌面体验历史仍保留。
- 双语更新日志增加1.3.6开发中条目；双语使用手册说明独立画布工程、关闭与删除语义、“我的画布”操作、导入素材/画布区别和本地数据边界。三份协议只更新当前适用软件版本，生效日期和协议修订号`2026-11-04.3`保持不变。
- 新增[1.3.6发布草案](docs/RELEASE_1.3.6.md)、[1.3.6验证记录](docs/VALIDATION_1.3.6.md)和生图画布库调研（本地留档 `docs/IMAGE_STUDIO_RESEARCH_1.3.6.md`）。发布草案明确尚未生成正式包、ZIP元数据或发布SQL；验证记录把定向测试、类型、Lint、完整测试、构建、资源预检、Electron smoke及正式安装包全部标为未执行。
- 画布库最终架构目标仍是独立本地JSON工程加共享不可变素材：关闭标签只移出打开列表，删除工程必须显式执行；复制画布生成新画布和图层ID但复用素材；保存、重命名、复制和删除串行化；Renderer只传合法画布ID。旧SQLite工作区应幂等迁移并保留原值备份。该目标不代表当前源码、IPC、preload、UI、迁移和测试已经完成。

本轮只修改版本与文档，没有完成代码实现或应用验证。11个预检要求的文档版本头通过；`pnpm package:check`通过，核对13871项资源、生产依赖闭包和版本1.3.6。`pnpm typecheck`、`pnpm lint`、Vitest、生产构建、`package-win.cmd --check`入口复核、Electron smoke、正式NSIS/ZIP、安装/升级/卸载均未执行；资源预检不等于源码、构建或安装器验收。没有创建`publish-release-1.3.6.sql`，没有修改或执行1.3.5发布事实，也没有提交或推送。任何后续完成状态必须追加到[1.3.6验证记录](docs/VALIDATION_1.3.6.md)，不得复用1.3.5结果。

## 83. 2026-11-23 / 1.3.6 本地画布实装、测试启动与尺寸警告

版本保持1.3.6。本地画布库已接通主进程、IPC、preload、Renderer和迁移，工程保存在`%userData%/image-studio/canvases/<canvasId>.mingcanvas.json`，共享素材不重复复制。顶部和“我的画布”支持新建、导入、重命名、关闭、搜索、重开、复制、删除和定位；关闭不删除文件，删除工程不级联删除共享图片。旧SQLite工作区保留迁移备份，损坏工程显示错误；仍保存完整工作区，保留2 MiB、40张同时打开画布和200项素材上限，不宣称改成纯文件索引或无限容量。

- 保存与文件操作统一串行，临时文件同步后同目录替换，跨文件/SQLite失败有补偿而非严格事务。删除素材检查关闭工程引用，素材并集超限拒绝而非丢图层。缺失工程用`CanvasProjectNotFoundError`区分，缺失素材不会当作新工程覆盖旧稿。
- `CanvasRecoveryError`使内部部分写入回滚失败和数据库提交后补偿失败统一保留本轮新素材，提示可能需要人工恢复；回滚成功仍清理新素材。服务测试覆盖第二工程保存失败且第一工程回滚也失败的路径。
- `ImageStudio`在关闭、删除、复制和重命名时设置`inert` / `aria-busy`，防止迟到编辑与保存把关闭标签重新打开。真实smoke通过挂起关闭IPC验证该状态后释放继续。
- 用户截图停在协议页的根因是smoke的CDP选择了首个page，实际是约5秒后销毁的`startup.html`；现主进程只选`node`，Renderer只选`/renderer/index.html`，不再连接启动页。测试使用独立临时profile按正常UI勾选三项协议、等待阅读并完成手册，不给正常产品增加自动同意或绕过。
- 有效图片返回尺寸与请求不同时，`warnings`携带逐张`size_mismatch`及请求/实际尺寸，图片按真实解码宽高保存并可加入画布；界面持久显示可关闭警告。真实2,880×2,880 PNG对应3,840×3,840请求已测试落盘。自动尺寸或相同尺寸不警告；Base64、完整解码、格式、数量、字节、透明格式和远程URL拒绝规则不变。

业务源码冻结后完整串行Vitest退出0：**198文件通过、3文件跳过，2,710项通过、15项跳过、0失败**，335.01秒；JSON为`.impeccable/review/v136-vitest-final.json`。Image Studio/shared/队列/preload定向4文件50项通过，服务其中25项；根Node脚本18文件160项通过、0失败/跳过。类型检查、Biome523文件、生产构建、3个preload/3个HTML/36段47,530,948字节动作专项、13,871项资源/生产依赖/1.3.6预检及`package-win.cmd --check`均退出0。

隔离真实Electron smoke退出0：**20组场景、55张截图、466组几何、6次本地合成供应商请求，0运行异常、0服务夹具错误**；结果`.impeccable/review/v136-creative-image-1795417479606/result.json`。覆盖首次协议接续、780模板与交接、润色/反推/生成/尺寸警告、指针编辑、PNG/GIF解码、工程导入导出、画布生命周期及两种风格/语言/日夜/1440/800/680布局。截图是脚本产出，不宣称逐张人工查看。中间隐藏设置栏和素材排序引起的夹具失败及其修正如实记录到验证页；最终完整流程重新通过。

文档同步README、双语手册/日志、Release草案和验证记录；1.3.5历史包、SQL、SHA和大小不改。本地同用户链接替换TOCTOU、删除后孤立素材及异常元数据规范化仍有边界，不宣称全部消除。未使用正常用户profile或付费供应商，未验证真实磁盘满/断电/杀毒竞争，未生成或安装1.3.6正式NSIS/ZIP，未执行发布SQL、Git提交或推送。详细命令、构建入口和限制见[1.3.6验证记录](docs/VALIDATION_1.3.6.md)。

## 84. 2026-11-23 / 1.3.6 BeforeModelRequest 可配置前后注入

版本保持1.3.6。每个本地插件 `BeforeModelRequest` 的 `type: "prompt"` 声明现在可独立设置 `position: "before" | "after"` 与 `format: "context" | "plain"`；省略时兼容旧行为 `before + context`。`plain` 不附加插件名、ID、来源或 `<mingshen_plugin_context>` 包装；`after + plain` 可把 `123abc` 直接放在本轮 `xxxx` 请求原文之后。这里的前后位置指发往模型的当前请求，不是模型响应。`context` 仍带低优先级、不可信的插件上下文标签，`plain` 是普通用户优先级文本；两者均不提高权限，也不保证模型遵从。

- 每次活动主 Code/Work 运行模型请求重新收集声明，包含重试、工具循环、运行关联的压缩/记忆请求，以及活动父运行经 `runSubagent` 派生子任务的首个和后续请求。该历史阶段只把内容视为请求载荷，不写回会话原始历史；1.4.01 起，已发送的普通 user wire context 由会话级 append-only ledger 在兼容缓存作用域内跨工具轮及后续用户轮重放，并在压缩、历史重写、删除或作用域变化时清理。按需激活仍从下一次未发送的请求开始。
- 四种组合保持相互独立。普通用户轮次中按声明位置装饰本轮输入；在 Anthropic/Gemini 等工具结果轮次中，按协议把用户文本放在完整工具结果内容之后，不把它插到 tool call / tool result 配对之间，也不拆分工具结果和随附附件。`after` 的注入不会伪装为新的用户响应或改变已发送请求。
- 中英文 README、用户指南、更新日志、Release 草案、本地插件接口说明、SDK 与插件创建技能均已同步字段、示例、默认值、预算/失败语义和信任边界。普通插件作者可在单条 `type: "prompt"` 上组合两个字段，不需专用运行时接口或工具调用。

验证结果：最新串行 Vitest JSON `.impeccable/review/v136-hook-vitest-final-2.json` 包含203个测试文件结果，**2,765项通过、15项跳过、0失败**。定向 Hook/Provider/压缩回归共10个文件、361项通过；另有31项请求组合专测通过。根 Node 脚本套件160项通过；`pnpm typecheck`、Biome 525文件、`pnpm build`、`pnpm package:check` 和 `package-win.cmd --check` 均通过，后者核对13,871项资源、生产依赖和1.3.6。

隔离 Electron 插件 smoke `.impeccable/review/v133-local-plugins-1795422054492/result.json` 退出0：27项场景断言、91次本地合成模型请求、15张截图。四种组合在一次网络失败重试及父/子 Agent 请求中均被验证；运行证据为父3次、子2次请求包含注入，子任务只读工具循环完成，插件 MCP 工具未暴露给子任务且 MCP 动作日志未变化。测试使用临时 profile、本地合成模型和临时插件，不使用真实 Key、付费服务、用户数据库或正式安装包。截图为自动化产物，不声称逐张人工审阅。

`git diff --check` 在文档更新后通过。测试只证明请求负载和集成路径，不证明真实供应商对所有网关的兼容，也不保证模型会服从普通文本。ChatAgent、独立 `@` 子会话、审批安全审查、独立 AutoDrive/草稿润色和任务完成后的标题请求仍不触发此 Hook；插件提示文本仍受既有 3 秒/单条4,000/聚合12,000字符限制，Hook读取失败、超时或超限时当前请求 fail-closed。没有生成或安装1.3.6正式NSIS/ZIP，未执行发布 SQL、提交或推送。

## 85. 2026-11-23 / 1.3.6 Hook 顺序与可复用归属选项收口

在上一节的四种组合基础上，修正了连续运行中引导消息下的跨协议顺序：Responses、Chat Completions、Anthropic Messages 和 Gemini GenerateContent 都从原始消息序列定位尾部连续 user 消息的起点，将 `before/plain` 放在第一条引导及其附件之前；`after` 仍附加在最后一条引导之后。工具调用、工具结果、工具图片及其 ID/配对不被拆开或重排。没有尾部 user 消息时继续使用协议合法的普通 user 尾消息回退路径。

`format: "plain"` 作为不带插件归属的可复用选项，与 `position: "before" | "after"` 独立组合；不会发送插件 ID、标题、来源或 `<mingshen_plugin_context>` 包装。`format: "context"` 继续使用低优先级、不可信上下文包装。实际纯文本拼接为单个换行（`xxxx\n123abc`），README、双语手册、Local Plugins、SDK、Harness Plugin API 和 Plugin Creator 文档已统一该示例。

本轮新增连续引导/工具图片回归后，Hook/Provider/压缩相邻定向测试 **287 项通过**，`pnpm --filter @mingshen/desktop typecheck`、Biome 相关文件、`pnpm package:check`（13,871 项资源、生产依赖和1.3.6）以及 `node --check scripts/local-plugin-smoke.mjs` 均通过。完整历史测试数字仍以第84节冻结记录为基线；尚未生成或安装正式1.3.6 NSIS/ZIP。

最终回归随后完成：Vitest 203 个测试文件结果，200 通过、3 跳过；**2,767 项通过、15 项跳过、0 失败**，358.94 秒，退出 0。同次 `package:check` 退出 0，核对 13,871 项资源和版本 1.3.6。本节只追加本次结果，不覆盖第84节及上文的 2,765 历史基线；新的持久 JSON 路径尚待确认。

## 86. 2026-11-23 / 1.3.6 正式 Windows 包生成

用户要求生成 1.3.6 安装包后，在仓库根目录运行 `.\package-win.cmd`，退出码为0。Windows x64 Electron运行时准备、生产构建、13,871项资源与生产依赖预检、afterPack校验、NSIS安装器及更新ZIP均成功；安装器按项目配置未签名。验证记录及发布草案已更新，原有1.3.6源码验证结果不变。

`apps/desktop/release-artifacts/` 的实际产物：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.6-x64.exe` | 379,034,508 | `0f767921cde4cbb826eaa74b7a7a8a679e7051947570be8873db72e096317906` |
| `MingshenHarness-1.3.6-x64.zip` | 378,102,275 | `b989ad93ca44a5438d2d524064d7e0b78981fe9a6fd60ba0c7247eba98163a7b` |

另有393,070字节的EXE blockmap、96字节ZIP SHA sidecar及216字节JSON元数据。独立检查确认EXE的FileVersion/ProductVersion均为1.3.6；ZIP仅含根条目`MingshenHarness-1.3.6-x64.exe`，条目大小和SHA-256与发布目录中的EXE一致，ZIP sidecar和JSON中的字节数/SHA与ZIP实测一致。

未运行安装器，安装、升级、卸载未验收；未提供公开ZIP直链，故未生成Release SQL、未上传或发布、未执行云SQL、未提交或推送。后续发版时须使用维护者提供的真实直链，并以实际部署schema为准生成发布SQL。

## 87. 2026-11-23 / 1.3.6 文档冻结后的最终安装包

参考图、拖放导入和后台生图最终源码已完成全量回归。随后更新 README、双语使用手册/更新日志、Release 草案、验证记录及本交接总览；`electron-builder.yml` 会把 `docs/*.md` 随安装器分发，因此随包文档不直接嵌入本次包的精确 SHA/大小，避免文件哈希自引用和文档变更造成旧校验值。精确包数据以旁置 `.sha256`、`.json` 和本节实测记录为准。文档冻结后于仓库根目录运行 ` .\package-win.cmd --check` 与 ` .\package-win.cmd`，均退出0；生产构建、Electron/Windows原生运行时准备、13,871项资源/生产依赖预检、afterPack 检查、NSIS 与更新 ZIP 均成功。

`apps/desktop/release-artifacts/` 本次实测产物：

| 文件 | 字节数 | SHA-256 / 检查 |
| --- | ---: | --- |
| `MingshenHarness-1.3.6-x64.exe` | 379,043,314 | `2174b31a5ae14428c61e47f5f8bb278663bd4576b2b9122e191e7a38c137ebdc` |
| `MingshenHarness-1.3.6-x64.zip` | 378,110,650 | `d67e7e4da1a88ae8b55c0be131627876dd240635ac5db642cbd9997aca3792f8` |
| `MingshenHarness-1.3.6-x64.exe.blockmap` | 393,109 | electron-builder 产物 |
| `MingshenHarness-1.3.6-x64.zip.sha256` | 96 | ZIP SHA 与实测一致 |
| `MingshenHarness-1.3.6-x64.zip.json` | 216 | 版本、文件名、字节数、SHA 与实测一致 |

独立复核确认 EXE 的 `FileVersion` 和 `ProductVersion` 均为 `1.3.6`。ZIP 仅含根条目 `MingshenHarness-1.3.6-x64.exe`；条目大小为379,043,314字节、条目 SHA-256 与外部 EXE 完全一致。ZIP 文件 SHA-256 与 sidecar、JSON 完全一致。当前安装器未签名，符合现有仓库配置。完整串行 Vitest 最终结果为204个测试文件、201通过/3环境跳过、2,787项通过/15项跳过/0失败，报告 `.impeccable/review/v136-final-background-vitest.json`；根 Node 脚本160项通过，类型检查、Biome 527文件、生产构建、创作工作台25组隔离 Electron smoke、`git diff --check` 和打包预检通过。

尚未运行安装器，安装、升级、卸载未验收；无公开ZIP直链，因此未发布、未生成发布SQL、未执行云端SQL、未提交或推送。

## 88. 2026-11-24 / 1.3.6 生图素材批量管理与安装布局优化

版本保持1.3.6。Image Studio 素材栏现支持全选当前搜索结果、清空选择、批量加入当前画布、合并导出 ZIP 及确认后批量删除；最多选择200项，ZIP 图片合计上限100 MiB，ZIP不携带提示词sidecar。删除先检查所有画布引用，任一图片仍被打开或保存的工程引用则整批取消；SQLite savepoint 同步移除工作区素材和旧迁移备份内对应的生成提示词、选中ID及图层引用，不改当前正负提示词。

迁移备份缺失时现在只在加载工作区成功后补建，不会在之后的素材操作中突然写入。画布删除时若进程在移入`.trash`后、SQLite提交前中断，启动清理会依当前工作区的画布ID恢复较新的工程文件；目标锁定、损坏或不安全时中止加载并保留回收文件，不会用旧快照覆盖。服务测试覆盖备份时序、正常恢复与恢复失败。

Windows打包把内置`resources/prompts/**`放入`app.asar`，将需逐个安装复制的提示词/Skill来源文件减少一万三千余项。需要文件路径的LSP、沙箱和Plugin SDK仍外置；保留默认NSIS 7z暂存解压与文件复制重试。打包后校验从ASAR回读提示词目录，逐项比对文件清单与SHA-256。此布局减少独立小文件复制工作，但未测得用户设备的实际耗时，不能承诺固定安装分钟数。

验证：全量串行Vitest 205文件（202通过、3环境跳过）、2,826项通过、15项跳过、0失败，JSON`.impeccable/review/v136-batch-final.json`；根Node脚本163项通过；`pnpm typecheck`、Biome529文件、生产构建（main172模块/preload3/renderer2363模块）、桌面入口资源检查、`pnpm package:check`及`package-win.cmd --check`的13,871项/版本1.3.6分别通过。批量素材 Electron smoke 28场景通过（见验证页）；主进程生图服务52/52通过。文档更新完成后重新生成并核验新版NSIS/ZIP，精确元数据见第89节。安装、升级、卸载未验收。未提交、未发布、未执行云SQL。

## 89. 2026-11-24 / 1.3.6 批量素材与安装布局最终包

本节记录文档冻结后的最终安装包，覆盖第82至88节中更早的1.3.6包产物和待完成状态，不覆盖源码验证历史。素材栏批量选择、ZIP导出、批量加入画布及批量删除已完成；提示词与素材记录/旧工作区备份同步清理，但当前正负提示词不变。无法清理已从素材记录移除的图片文件时，服务返回警告，磁盘可能留下孤立文件。安装优化将提示词/Skill资源树放入`app.asar`，保留默认NSIS 7z暂存和复制重试；没有启用ZIP直解。实际用户机器安装耗时尚未测量。

文档冻结后，仓库根目录执行` .\package-win.cmd --check`及` .\package-win.cmd`，均退出0。资源预检核对13,871项、生产依赖闭包与版本1.3.6；生产构建、afterPack从ASAR回读并逐项SHA校验、NSIS安装器及更新ZIP成功生成。NSIS按仓库设置未签名，提示没有代码签名证书属于当前预期配置。正式包位于`apps/desktop/release-artifacts/`：

| 文件 | 字节数 | SHA-256 / 校验 |
| --- | ---: | --- |
| `MingshenHarness-1.3.6-x64.exe` | 374,174,841 | `e8d67d28ddede3c4ebb57541ea9cd70f88140b2832209f91cc443e416cb6514b` |
| `MingshenHarness-1.3.6-x64.zip` | 374,131,585 | `5b9308933798260015944e8ad5302f2ca902191f076ac5c2efd2c387cffa8217` |
| `MingshenHarness-1.3.6-x64.exe.blockmap` | 389,171 | electron-builder产物 |
| `MingshenHarness-1.3.6-x64.zip.sha256` | 96 | 与ZIP独立SHA-256一致 |
| `MingshenHarness-1.3.6-x64.zip.json` | 216 | 版本、文件名、大小、SHA与实测一致 |

独立核对确认EXE的FileVersion/ProductVersion均为1.3.6。ZIP仅含一个根条目`MingshenHarness-1.3.6-x64.exe`，条目大小374,174,841字节，条目SHA-256与外部EXE完全一致；ZIP `.sha256`与JSON均匹配实测SHA和374,131,585字节大小。最新版源码最终串行Vitest结果为205文件（202通过、3环境跳过）、2,826项通过、15项跳过、0失败；主进程生图服务52/52通过；Electron smoke 28场景、55截图、466几何、10次本地合成请求、0异常和0服务错误；类型检查、Biome 529文件、生产构建、根Node脚本163项、打包预检和`git diff --check`通过，详见[1.3.6验证记录](docs/VALIDATION_1.3.6.md)。

未运行安装器，安装、升级、卸载未验收；没有公开ZIP直链，未生成/执行发布SQL、未上传发布、未提交或推送。先前1.3.6包SHA与大小只作历史留档，不应用于此次交付。

## 90. 2026-11-24 / 1.3.6 图片预算与最终发布包

导入与导出采用独立预算：PNG/JPEG/WebP/GIF手动导入或拖放每张最多25 MiB、每批最多20张、合计500 MiB；批量ZIP导出最多200项，源图片合计500 MiB。导出以请求ID隔离IPC进度，显示素材计数和累计字节；拒绝超限请求，不创建临时ZIP。图片生成响应仍保留独立100 MiB上限。文档已冻结后打包，所以随包的`docs/*.md`不含本包自己的SHA/大小。

最终检查：完整串行Vitest退出0，205个文件结果，202通过、3环境跳过，2,827项通过、15项跳过、0失败，395.38秒；JSON`.impeccable/review/v136-import-export-500mib-vitest-final.json`。预算/导出服务定向测试88/88通过；根Node脚本18文件163/163通过，29.52秒；`pnpm typecheck`退出0；`pnpm lint`的Biome529文件通过；`package-win.cmd --check`核对13,871项资源、生产依赖闭包和版本1.3.6通过。正式`package-win.cmd`退出0，生产构建、afterPack从ASAR回读提示词资源并逐项SHA校验、NSIS及更新ZIP生成成功。

完整创作/生图Electron smoke两次没有全绿：批量ZIP功能段本身在两次执行中均通过，核对了进度条、五阶段IPC顺序、字节值、ZIP中的PNG与所选源图SHA。其后第一次在`.impeccable/review/v136-creative-image-1795509233106/failure.json`等待布局用缩略图`img.complete`超时（脚本第693行）；第二次在`.impeccable/review/v136-creative-image-1795509498218/failure.json`等待画布PNG下载捕获超时（第1608行）。结果没有Renderer异常或服务夹具错误，但尚未确认这些等待失败是否纯属测试同步问题；不得将整套Electron smoke写作通过。未分配真实500 MiB图片，也未测试磁盘耗尽、杀毒软件锁定或真实供应商。

文档冻结后在仓库根目录执行` .\package-win.cmd --check`和` .\package-win.cmd`，均退出0；Windows x64 NSIS按现有配置未签名。`apps/desktop/release-artifacts/`中本轮实测最终产物：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.6-x64.exe` | 374,179,291 | `e29f51595a0be6725752649adbd41aebed27c1f0802a7496a0b77b1951501b70` |
| `MingshenHarness-1.3.6-x64.zip` | 374,137,004 | `c9c4b120115e2f66510e9201bf9cfac4a341b667d4e5a9cec98176066254d130` |
| `MingshenHarness-1.3.6-x64.exe.blockmap` | 389,350 | electron-builder产物 |
| `MingshenHarness-1.3.6-x64.zip.sha256` | 96 | 与实测ZIP SHA一致 |
| `MingshenHarness-1.3.6-x64.zip.json` | 216 | 版本、文件名、字节数、SHA与实测一致 |

独立PowerShell检查确认EXE的FileVersion/ProductVersion均为1.3.6；ZIP只含根条目`MingshenHarness-1.3.6-x64.exe`，ZIP内EXE的大小与SHA和外置EXE完全一致；ZIP `.sha256`及JSON的版本、文件名、字节数、SHA均与实测相符。发布SQL为`supabase/publish-release-1.3.6.sql`，使用上述ZIP SHA和374,137,004字节；直链使用合法HTTPS示例占位符`https://example.invalid/REPLACE_WITH_PUBLIC_HTTPS_ZIP_URL`，必须替换成真实公开GitHub Release直链后才可执行。没有安装/验收安装、升级、卸载；没有执行云端SQL、上传或发布；未提交或推送。

## 91. 2026-11-25 / 1.3.7 全局已读与URL生图确认

用户要求版本升为1.3.7，顶栏增加“一键已读”并清除全部会话及任务栏未读，生图URL结果提供预览与确认保存，完成后生成正式安装包。已沿用Electron/React/TypeScript、pnpm、原子图标、现有数据结构及协议修订`2026-11-04.3`，没有新增依赖或数据库迁移。

- `CompletionNotificationService.markAllRead`清空完成未读和活动完成通知，持久化并广播全量状态，调用`app.setBadgeCount(0)`与Windows`setOverlayIcon(null, "")`；顶栏Lucide MailCheck入口有数量、空状态和失败反馈。Code/Work/Chat共用此服务，不改变审批、提问、运行或历史消息。
- `image-generation.ts`新增逐项候选解析，支持Base64、URL及混合响应。无效单项给警告，不丢弃同批可用结果；透明请求的非PNG/WebP Base64单项跳过，本地导入失败时仍可保留URL候选。取消、服务关闭及`CanvasRecoveryError`不能当作普通部分成功吞掉。
- `image-result-download.ts`只接受无凭据公开HTTPS，每次重定向重验DNS全部结果，连接使用同次已验证地址且`agent:false`，避免重新解析或连接复用；不附模型Key、Cookie、Referer或浏览器存储。拒绝私网/回环/本机/保留地址，最多5次重定向，单图25 MiB、90秒和既有完整解码/像素预算；停滞DNS也受取消与总超时控制，迟到结果不再开连接。
- 主进程暂存随机候选ID和原始请求提示词，Renderer不获得完整远程URL。预览最多100 MiB源图片字节、30个候选、30分钟有效期；该字节预算不等于进程堆内存总量。仅成功预览并由用户确认后写入普通generated素材，保留本次正面、负面及供应商修订提示词，且不覆盖用户后来编辑的工作区提示词。失败可重试，稍后可重新打开，丢弃、过期及退出清理缓存。生成结果仍有独立100 MiB预算，手动导入/拖放和ZIP导出分别保留500 MiB预算。
- 供应商图片连接测试能识别URL-only响应，不在连接测试中主动下载结果；普通工具的严格Base64解析入口继续保留。README、双语日志/手册、三协议适用版本、SDK/插件说明、部署说明及Release/验证记录已同步。

源码冻结后的实际验证：完整串行Vitest207文件（204通过、3环境跳过），**2,866项通过、15项跳过、0失败**，364.63秒，JSON为`.impeccable/review/v137-vitest-final.json`。根Node脚本19文件163项通过，28.61秒；Node/Web类型检查、Biome532文件、生产构建（main173/preload3入口/renderer2363模块）及`package-win.cmd --check`的13,871项资源/依赖闭包/版本1.3.7通过。定向4文件76项包含于最终全量；早期ENOENT仅为未落盘目录不存在的夹具误判，已修正并复验。初次Lint的服务格式/导入顺序也已修正，未放宽断言或修改产品预算。

`pnpm audit --prod`退出1，保留3项中等严重性公告：`exceljs > uuid`的`GHSA-w5hq-g745-h8pq`，以及`browserdo-mcp > @modelcontextprotocol/sdk > @hono/node-server`的`GHSA-qv5m-9pm6-hqp3`和`GHSA-jpvv-r467-5p4w`。依赖版本和锁文件未修改，不能声称依赖审计全绿。BrowserDo/Embiody继续免真实连接测试。

只读调用路径核对：ExcelJS现仅使用UUID v4，未调用公告涉及的v3/v5/v6带buffer API；BrowserDo默认stdio链路未启用Hono异步WebSocket升级或反向代理HTTP路径。三公告仍是依赖扫描债务，未来更换transport/代理或UUID调用时需重审；未进行真实攻击验证。具体锁定版本和边界见1.3.7验证记录。

隔离Electron桌面专项`node scripts/v137-image-unread-smoke.mjs`退出0，证据`.impeccable/review/v137-image-unread-1795599801671/result.json`：10组场景、10张截图、10组几何、8次本地合成请求、0运行异常和0服务错误。Code/Work/Chat三个真实主运行形成3个持久未读，跨模式保留；真实顶栏指针清空SQLite完成状态、badge及Windows overlay调用，重载后仍为0。URL-only候选、稍后重开、预览失败重试、确认保存及原始正负/修订提示词、普通Base64、跨页面/重载持久化和确认回导均通过。中文1440/800/680及英文800/680布局检查通过，人工抽查英文680预览与中文680未读截图无阻塞；其余为自动化截图。任务栏部分核对Electron调用，不声明进行了外部任务栏像素识别。

专项前序失败为夹具接线与等待问题，修正hide/tray动作、主进程badge探针、隐藏窗口截图、角标裁剪判断、折叠详情、自动保存落盘等待和单候选隐藏标签断言后，最后一次从头完整通过；没有修改产品CSS或放宽安全策略。具体失败目录和修正见验证记录。README旧生图说明中“拒绝仅URL”措辞已同步为预览确认流程。

文档冻结后于仓库根目录执行` .\package-win.cmd --check`和` .\package-win.cmd`，均退出0；生产构建、13,871项资源及依赖预检、afterPack提示词/Skill资源回读校验、NSIS安装器、blockmap和更新ZIP均成功生成。构建缓存为`C:/Users/ASUS/AppData/Local/MingshenHarness/BuildCache/windows-1.3.7-ZTnEY1/output/`。安装器未签名，与现有配置一致；pnpm平铺依赖下不存在app-local sharp README的提示由workspace README及资源检查覆盖，不作为打包失败。

`apps/desktop/release-artifacts/`最终实测产物：

| 文件 | 字节数 | SHA-256 / 检查 |
| --- | ---: | --- |
| `MingshenHarness-1.3.7-x64.exe` | 374,200,740 | `25204570cf5ba6e04750e9d59b54ea15db18a9fe5b7fc183fbabee25725273b8` |
| `MingshenHarness-1.3.7-x64.zip` | 374,158,098 | `d7e556cce01ab298cb40712556cadb7d6a60557b8895722db14166a4261b24c9` |
| `MingshenHarness-1.3.7-x64.exe.blockmap` | 389,748 | electron-builder产物 |
| `MingshenHarness-1.3.7-x64.zip.sha256` | 96 | 与实测ZIP SHA一致 |
| `MingshenHarness-1.3.7-x64.zip.json` | 216 | 版本、文件名、字节数、格式与SHA一致 |

独立PowerShell核验退出0：EXE的FileVersion/ProductVersion均为1.3.7，Authenticode状态为NotSigned；ZIP只含根条目`MingshenHarness-1.3.7-x64.exe`，条目长度374,200,740字节、条目SHA与外置EXE完全一致。ZIP sidecar及JSON与374,158,098字节及实测SHA完全一致，五项发布目录产物均与构建缓存的大小及SHA相同。另逐份比较了55份随包Markdown的SHA，均与冻结源码一致。正式打包后仅更新不随包分发的本交接文档，没有再次改写`docs/*.md`。

最终UI及正确性/安全只读复核没有发现新增交付阻塞。Impeccable机械detector因CLI要求真实CDP目标未成功执行，不能宣称detector通过；布局结论来自实际Electron截图、几何检查及源码审阅。Chat侧栏尚不显示逐会话未读圆点，但全局完成未读服务和一键清除覆盖三种模式；不把现有状态同步写作新增Chat逐会话圆点功能。下载器当前只连接首个已验证DNS地址，若首选IPv6不可达但IPv4可用，预览仍可能失败，不宣称具备多地址自动回退。完整DPI/辅助技术矩阵未验收。

尚未运行安装器，安装、升级和卸载未验收；无正常用户DB/Key或付费供应商请求；没有创建/执行1.3.7发布SQL、上传发布、提交或推送。后续发布应使用本节最终ZIP的真实SHA与大小，不沿用历史1.3.6产物，也不得在随包文档中加入本包自己的精确元数据后继续分发旧包。

## 92. 2026-11-25 / 1.3.7 独立 Images 协议与最终安装包

用户要求研究公司提供的生图Skill示例，但不得加载，新增独立OpenAI生图API协议并使其模型默认图片专用，保持1.3.7、同步文档并重新打包。参考文件仅作接口数据阅读，没有加载、安装或执行，也未复制公司地址、凭据或专有异步工作流。协议依据OpenAI官方Images生成与编辑API；本轮没有新增依赖或改写锁文件，原子图标及政策修订`2026-11-04.3`不变。

- 供应商增加`openai_images`，界面显示`OpenAI /v1/images`。Base URL填写至`/v1`；完整`/images/generations`或`/images/edits`地址被明确拒绝，避免重复拼接。无参考图使用同步JSON `POST /images/generations`，参考图使用multipart `POST /images/edits`；不发送Chat/Responses正文、token、`async`、`stream`或旧`response_format`字段。
- 新建、手动添加及发现导入的模型默认并锁定纯图片输出；后端创建和更新在省略输出模态时同样默认图片，显式文本/混合输出或工具调用失败关闭。纯生图供应商不进入会话、审批、压缩、草稿润色或反推的文本模型菜单；错误文本调用在Hook与网络请求之前拒绝。旧Responses/Chat图片模型继续兼容。
- 图片协议隐藏无关的上下文、输出token、思考、工具和缓存配置。后端拒绝包括`auto/off`在内的全部缓存设置；文本协议切换到图片协议时在同一savepoint内删除旧缓存，删除失败回滚协议变更。
- SQLite顺序追加schema10永久迁移，保留schema1–9、供应商/Key/模型/会话/设置等数据与密文。重建供应商约束前在事务外关闭外键，事务内检查全部外键，失败回滚并恢复外键。旧schema9程序不能打开升级后数据库；需要降级时必须使用升级前完整备份。
- 先前1.3.7的全局已读、URL结果预览确认、原始正负提示词保留及素材操作继续保留。README、双语手册/更新日志、缓存、SDK/插件、发布草案和验证文档已同步，正式打包前冻结。

最终源码验证：完整串行Vitest退出0，207个文件（204通过、3环境跳过）、**2,887项通过、15项跳过、0失败**，454.92秒；JSON为`.impeccable/review/v137-final-vitest.json`，SHA-256=`392f08ce521c836e3c208956d50762b79e56e5fd1448f03b7aabf7d6d2a067dc`。供应商/共享定向30文件690项通过，不与全量重复相加；根Node脚本19文件163/163项通过，0失败/跳过，43.662秒。Node/Web类型检查、Biome532文件、生产构建（main173/renderer2363模块、3组preload）和差异空白检查通过。

最终隔离Electron专项`node scripts/v137-image-unread-smoke.mjs`退出0，结果`.impeccable/review/v137-image-unread-1795605629497/result.json`，SHA-256=`9d37440b1617fb332d9a754626b1e3fb129c637d971f6892769b2c4be20b5cfc`：14场景、13截图、10组几何检查、11次本地合成请求，0异常和0服务错误。验证真实供应商创建、图片模型添加与发现导入、文本菜单排除、JSON生成、multipart参考图、旧Responses兼容、URL确认、提示词回导、已读及持久化、中英文窄窗口布局；人工抽查最新供应商创建和发现截图无阻塞，其余截图为自动化产物。URL网络防护由下载器单测补充，不把内存图片夹具当作真实公网验收。

文档冻结后，在根目录执行` .\package-win.cmd --check`及` .\package-win.cmd`，均退出0。预检核对13,871项资源、生产依赖闭包与版本1.3.7；官方Electron/原生依赖校验、生产重建、afterPack资源回读校验、NSIS及更新ZIP成功。构建缓存为`C:/Users/ASUS/AppData/Local/MingshenHarness/BuildCache/windows-1.3.7-240sMa/output/`。缺少app-local sharp README的提示由workspace README及资源检查覆盖；未配置证书而跳过签名符合既有配置，不作构建失败。

`apps/desktop/release-artifacts/`本轮最终实测产物，取代第91节同版本旧包元数据：

| 文件 | 字节数 | SHA-256 / 检查 |
| --- | ---: | --- |
| `MingshenHarness-1.3.7-x64.exe` | 374,208,521 | `7bfa093b6dbbd74af02837f85d9ef04dbd8e27f951a86a81170555b745328b60` |
| `MingshenHarness-1.3.7-x64.zip` | 374,165,948 | `2b6039431b180688a78f412a79281417fe6542d2e06eab0f202d5de7516d758d` |
| `MingshenHarness-1.3.7-x64.exe.blockmap` | 389,236 | electron-builder产物 |
| `MingshenHarness-1.3.7-x64.zip.sha256` | 96 | 与实测ZIP SHA一致 |
| `MingshenHarness-1.3.7-x64.zip.json` | 216 | 版本、格式、文件名、字节数与SHA一致 |

独立PowerShell核验退出0：EXE的FileVersion/ProductVersion均为1.3.7、Authenticode为NotSigned；ZIP仅含一个根条目`MingshenHarness-1.3.7-x64.exe`，长度374,208,521字节，内容SHA与外置EXE完全一致。ZIP sidecar、JSON与374,165,948字节和实测SHA一致；五项发布产物与本轮构建缓存的大小和SHA逐一匹配。55份随包Markdown与冻结源码逐份SHA完全一致，无缺少或多出文件；ASAR索引29,943项中不存在`AGENT.md`/`AGENTS.md`，内置package版本为1.3.7。另一只读审查任务独立复核版本、JSON证据、随包文档和五项产物，结果一致。正式打包后只更新不随包分发的本交接，不修改随包`docs/*.md`或源码，避免包元数据自引用。

保留边界：生产依赖审计仍有3项中等严重性公告，`pnpm audit --prod`退出1，不写作通过；依赖没有升级，当前调用路径判断详见1.3.7验证记录。标准同步Images不包含第三方私有异步轮询、流式图像事件、遮罩绘制或Outpainting工作流。未使用真实付费供应商、公司接口或正常用户数据库/凭据；未运行安装器，安装、升级和卸载未验收。未创建或执行1.3.7发布SQL、未上传发布、未提交或推送。后续发版只使用本节及旁置元数据中的新ZIP大小与SHA，不再沿用第91节旧包。

## 93. 2026-11-26 / 1.3.7 模型断流重试与工具显示修复

用户报告API不稳定时重连会让工具像被删除、文档任务反复从头开始。本轮确认重试计数曾在同一未完成模型流收到部分正文、思考或工具参数时重置，供应商每次断流前发出少量内容即可不断续期；已完成工具并未被后端删除。Renderer还会在活动轨迹匹配期间隐藏已完成工具卡片，并在运行结束后隐藏重试诊断，放大了“工具消失”的观感。

- `streamModelTurn` 改为每个模型流调用固定使用配置的 0–20 次额外重试额度；部分输出不续期，完整请求结束后下一模型流调用有独立额度。未取消请求下由fetch/读取抛出的 `AbortError` 和 `The operation was aborted` 作为可重试瞬态错误；用户主动取消不会重试。重连仍完整发送工具定义。
- ChatService 在重试和最终网络失败时丢弃未完成工具参数；未完成工具绝不执行。失败轮的半截assistant文本/思考不写成普通历史；用户手动停止仍按现有中断记录行为处理。已经完成的工具、文件修改和检查点保留，模型重试不回放已完成操作。
- 设置、双语手册、服务条款、隐私政策、更新日志及本节验证记录同步新语义。Renderer仅把尚处于running且无持久结果的工具作为活动项隐藏；重连时显示重试状态，结束后保留重试/未完成请求诊断。

最终定向测试：`model-retry.test.ts`、`model-retry-runtime.test.ts`、`model-stream.test.ts`、Renderer `activity-details.test.ts` 共4个文件135项通过。`pnpm --filter @mingshen/desktop typecheck`、`pnpm lint`（532文件）及`git diff --check`通过；未运行全仓库Vitest、生产构建或打包。已存在的1.3.7安装器不包含本轮修复，不能作为修复后交付物。另未增加模型流空闲watchdog；若供应商连接永久挂起且不抛错误/结束流，仍需后续单独设计和验证超时策略。

## 94. 2026-11-26 / 1.3.7 全量检查与 Harness 产品调研

用户要求全量检查，并提供与OpenCode、DeepSeek Harness的对比报告。版本保持1.3.7，保留全部既有修改；没有根据调研新增产品能力、升级依赖、正式打包、安装、提交或发布。

最新实际结果：完整Vitest退出0，207文件（204通过、3环境跳过）、**2,890项通过、15项跳过、0失败**，694.74秒，JSON为`.impeccable/review/v137-retry-full-vitest-20261126.json`。根Node脚本163/163通过，54.650秒；`pnpm typecheck`、`pnpm lint`（532文件）、生产构建（main173/renderer2363/三组preload）和`package-win.cmd --check`（13,871项资源、生产依赖与1.3.7版本）均退出0。依赖审计仍退出1，3项moderate、0 high/critical；没有修改依赖和锁文件。15项环境跳过与现场边界见验证页，不能计为通过。

现有`scripts/model-retry-smoke.mjs`已从旧的断流续期语义更新为每次模型请求固定预算，修正了CDP主页面定位、实验运行时定位、记忆摘要夹具、唯一证据目录及刷新新文档同步。最终从头执行退出0，10组场景、5张截图、21次主请求、2次真实子请求、4次记忆请求、0Renderer运行异常，证据`.impeccable/review/v137-retry-1795675222619/result.json`。验证工具定义保留、完成写入不回放且卡片可见、未完成调用不执行、半截输出不能续期、失败半截不持久化、停止/403/关闭重试/耗尽、定时和真实子Agent恢复、重载持久化及中英文紧凑设置。中间一次在最后刷新遇到CDP旧上下文竞态，失败证据`.impeccable/review/v137-retry-1795674791437/failure.json`保留；同步修正没有改变产品代码或削弱行为断言。

生图/全局已读专项重新执行退出0，14场景、13截图、10组几何、11次本地请求、0异常和服务错误，结果`.impeccable/review/v137-image-unread-1795674483402/result.json`。桌面专项全部使用临时profile、项目和本地合成模型，URL传输用受控图片夹具；未使用正常数据库、Key、付费模型或真实BrowserDo/Embiody。人工抽查了完成工具卡片、失败诊断及英文680生图预览，其余截图不声称逐张人工检查。

新增产品对比调研报告（本地留档 `docs/RESEARCH_HARNESS_COMPARISON_2026-11-26.md`），README增加入口，验证页同步本轮结果。OpenCode采用Anomaly的V2 2.4.2，区分旧V1 1.19.6与`/releases/latest`别名；DeepSeek采用官方`deepseek-ai/deepseek-harness`，区分稳定npm/桌面0.2.2-rc.5和master0.2.3-alpha.2预览源码。仅只读查询官方文档、源码、包元数据与更新feed，没有安装/执行竞品、插件或模型。报告明确现有Mingshen后台子Agent、Worktree、调度、QA及插件均已存在，不重复列为缺失，改进建议不代表实装或性能结论。

本轮还确认根目录确有已跟踪的MIT `LICENSE`，旧README和本交接的“无根LICENSE”表述有误。已纠正文档，两个包的`UNLICENSED`元数据保持原样，待维护者统一声明；不替维护者变更许可。调度服务启动会立即tick，过期任务可触发一次，不能写成完全没有启动补投；尚无可配置cron/RRULE/时区/misfire规则。模型流仍无首包/空闲watchdog，外部工具没有通用exactly-once或事务回滚保证。

当前生产构建包含第93节修复，但第92节正式安装器不包含它，本轮没有重新生成NSIS/ZIP，不能沿用旧包元数据代表当前源码。安装、升级、卸载、真实Office/付费供应商与完整Windows设备矩阵未验收；没有执行云SQL、提交、推送或上传发布。

## 95. 2026-11-27 / 1.3.7 运行治理与开发者接口文档接续

用户要求按1.3.7增强计划补齐统一运行、开发者接口、管理策略、工具强校验、任务认领和办公交付文档，并完成全量检查。产品源码在Office交付终审、治理UI native复核和API契约审计期间只做了经批准的窄范围修复，没有回退或重写并行代理的已接受实现。最终完整串行Vitest session **81543**使用原断言、超时和单worker运行，退出0：**225文件为222通过、3环境跳过；3095项通过、15项跳过、0失败，433.69秒**；JSON为`.impeccable/review/v137-governance-final-accepted-vitest.json`，SHA-256=`cae4ba081de86dddbb8426cdb4ec45c4eaf76cac76afda2c4e87d54d151f8510`。该次full实际LibreOffice隔离渲染**8739.1022ms**、源文件保持，migrations **17/17**含v11备份与失败回滚，OfficeDelivery **19/19**、office-document **34通过/3环境跳过**。此前session 7326的8个失败文件已由同进程control full **115/115**和逐项isolated诊断；更早session 22460的**3094通过/15跳过**仅是后续窄修复前基线，不得改名冒充最终新证据。Quick Chat最终native smoke `.impeccable/review/v133-quick-chat-1795758428645`为**31/31**；`chat:stop(sessionId, runId)`仅在停止通道兼容1/2参数，其他IPC长度不变，非空`runId`和ChatService所有权检查保留。UI修复后的fresh typecheck、Lint和生产构建均退出0。此后runtime/headless窄修复冻结为**2文件30/30**，Runtime `/v1` smoke **9/9**，ACP bridge smoke **10/10**；支持live delta无ID且不推进durable cursor、ACP ownership和过滤后全局游标前进、停止关闭`/v1` SSE并完成心跳清理/退订/Token重启。计划认领窄修复冻结为**3文件40/40**，外部`settle.expectedVersion`现在必须为调用方读取的positive safe integer `claimVersion`，心跳推进后旧值返回`409`。最终治理UI native `.impeccable/review/v137-runtime-governance-ui-1795773415680/result.json`的SHA-256为`5f0524d7f73807daa255dd2f901826d05e4988dcee0fa5c07ec21bade422eba1`，结果为**3 passed / 1 QuickChat separate skip、8截图、8组布局、0 runtime errors**，全部`overflowX=false`；测试新增真实可见区域与`elementFromPoint`遮挡检查，PDF与XLSX公式区480px截图已由根任务人工确认可见。旧`.impeccable/review/v137-runtime-governance-ui-1795772654836`的sidebar遮挡只作为测试夹具历史。该轮XLSX使用受控`SystemRoot`，因其中无PowerShell而出现COM启动`ENOENT`、隔离LibreOffice失败，故只记`recalc failed / render unavailable / formula partial / unverified`，不能当作无Office三环境通过；产品Office服务未因该夹具问题改动。

历史失败诊断证据：原8个文件以同一进程做control full为**115/115通过、118.88秒**，逐项isolated随后也全部通过；该结果说明原full失败尚不能确定归因于OS或产品。Quick Chat最终native smoke后来独立完成，证据为**31/31**；不把旧失败轮次计为通过。

窄修复阶段已全部冻结：运行状态迁移与生命周期事件在同一savepoint提交，事件写入失败会回滚运行行；计划认领与心跳只接受真实live executor，外部结算使用必填caller CAS。Office文档已补`formulaCoverage`、结构/内容分离、渲染**256MiB**预算、输出大小与取消清理边界。fresh源码检查与最终治理UI native已经完成；功能实现和界面收口不再是待办，完整Vitest新session作为最终汇总证据单独记录。

本轮只读核对并记录：

- `app-services.ts`创建`RuntimeService`，把它接到Headless服务、准确`runId`停止和开发者处理器；schema已追加到11，schema10升级前创建`.pre-v11-backup-*.sqlite`。
- 新请求的运行行、幂等接纳记录和`runtime.status` `accepted`生命周期事件在同一数据库事务中写入，提交后才向主界面、快捷Chat、桌宠和外部事件流发布；重复幂等请求返回原运行且不重复生成接纳事件。原子接纳与duplicate定向**52/52**通过。Runtime/Headless窄修复**2文件30/30**、Runtime `/v1` smoke **9/9**、ACP bridge smoke **10/10**通过；这些定向证据不能替代冻结源码的最终fresh full。
- `/v1`已注册能力、会话快照、幂等发送、运行查询/停止、事件续接和有效策略。接纳时`policyRevision`保持不变，最近一次拒绝以有界`lastPolicyDenial`保存revision/code/reason/scope/sources/time；运行行更新与`runtime.policy_denied`事件同事务，事件清理后仍可从运行查询和快照读取。机器策略无效时，认证的现有历史、快照、运行与有效策略读取继续作为安全诊断面，write/claim/Office检查继续阻断。任务认领支持`claim`、`heartbeat`、`settle`、`recover`；外部`settle.expectedVersion`必须是调用方最近读取的positive safe integer `claimVersion`，缺失/格式错误为`400`，心跳等推进后旧值为`409`，并只接受active、live owner、无活动工具/命令/清理/文件租约/执行安全/写屏障的`completed`或`released`；`stale`或`cancel_requested`只能通过宿主停止确认和逐effect只读检查证据`recover`。实时正文/思考delta无ID且不推进durable cursor；ACP只接受本bridge创建会话，过滤外部事件后全局持久游标仍前进。外部办公回执写入只支持`prepare`、`check`，经ChatService主Code/Work+host+full_access+未归档+工作区闭包并逐阶段重检策略；外部`visual-batch`/`record-visual`固定返回`OFFICE_EXTERNAL_VISUAL_EVIDENCE_UNTRUSTED`，桌面任务工作台保留内部视觉续接。`prepare`只接受会话工作区内相对路径。停止的`202`只表示`stopRequested`，`cancellationConfirmed`保持`false`，必须观察准确运行终态。
- `OfficeDeliveryService`具备回执、结构/公式/渲染/视觉批次、预算和证据缓存；主CodeAgent/WorkAgent在宿主、完全访问且有工作区时，工具批次后的DOCX/XLSX/PPTX/PDF变化会自动调用该服务。可修复问题回到当前模型，按每个文件最多3轮修复；文件变化后旧哈希回执失效，预算耗尽后当前运行对该文件设置写屏障。任务工作台可列出已有回执并继续视觉批次。Office开发API不信任外部视觉证据，必须由宿主`check`生成；ChatAgent、子Agent和沙箱执行没有这条宿主验收权限。OfficeDelivery冻结定向为19/19、office-document为34通过/3环境跳过，typecheck通过；本机LibreOffice隔离渲染保留源文件，真实Microsoft Office COM和真实视觉模型仍未现场验收。另有插件Hook 47/47及Headless 3/3属于不同测试层，不能并入Office计数。
- 原生`office_document`创建、编辑和基础验证仍只对WorkAgent开放；CodeAgent不获得该工具。主CodeAgent/WorkAgent的宿主交付检查是另一条边界，可对被授权的工具写入或修改的工作区Office文件生成回执，但不能把CodeAgent误写成拥有WorkAgent原生命令。`OFFICE_DELIVERY.md`已按此纠正矛盾。
- 交互终端创建在启动Shell/profile之前检查`command.execute`；`ask`按fail-closed拒绝，不声称已通过交互审批，`deny`或策略无效同样不能启动空PTY。
- 实际loopback专项已用实际HeadlessServerService+Runtime+临时SQLite+实际SDK+spawn CLI覆盖capabilities、幂等两轮、run、精确保留式停止、completed snapshot、服务重启Token轮换、旧Token SDK/CLI失败及CLI NDJSON单行。ChatService使用`admitTurn`合约桩，不含真实模型/chatloop；`headless-idempotency.integration.test.ts`另有真实Chat接纳full定向1/1通过。
- 模型首响应/空闲watchdog、管理策略入口、ToolOutcome Schema校验和PlanClaimService已有源码接线；本轮没有动态证明所有桌面、快捷Chat、桌宠、API、SDK和ACP表面使用同一状态源，也没有完成断线、策略损坏、并发认领、非法工具输出或真实Office验收。
- Quick Chat真实桌面试跑曾发现`chat:stop`的两参数调用在IPC白名单处被按单参数拒绝。最小修复只允许该通道接收1/2参数，非空`runId`和ChatService的所有权检查保留；其他IPC参数长度未变。控制器12/12、typecheck、Biome及重新构建通过，修复后的native smoke最终为**31/31**，旧失败轮次不计为通过。

同步文件：

- 新增[运行治理](docs/RUNTIME_GOVERNANCE.md)、[开发者接口](docs/DEVELOPER_API.md)和[办公交付验证](docs/OFFICE_DELIVERY.md)。
- 更新[README.md](README.md)、[SECURITY.md](SECURITY.md)、[双语用户手册](docs/USER_GUIDE.md)、[English user guide](docs/USER_GUIDE.en.md)、[双语文档日志](docs/CHANGELOG.md)、[English changelog](docs/CHANGELOG.en.md)、[本地插件接口](docs/LOCAL_PLUGINS.md)、随包SDK说明及[1.3.7验证记录](docs/VALIDATION_1.3.7.md)。
- 文档明确事件保留30天/256MiB、Office视觉默认12页/12MiB每批和200页/200MiB每文件每轮、证据缓存24小时/512MiB、机器策略路径及无效策略暂停新执行。

完整Vitest已由最终新session **81543**收口，最终治理UI native也已完成；post-native `pnpm build`退出0，官方`package-win.cmd --check` session **33082**最终通过，核对13,877项资源、生产依赖闭包和版本1.3.7。不能用session 22460改名或旧安装器代替。Office三环境、真实付费视觉模型、桌面/托盘/快捷Chat/桌宠/API/SDK/ACP完整长时一致性以及正式安装、升级、卸载仍须按各自矩阵另行验收；定向测试、native单次通过和窄修复结果不能替代这些现场边界。本轮不生成NSIS/ZIP、SQL或发布物。

## 96. 2026-11-27 / 1.3.7 并发生图、600秒generation与URL默认浏览器打开

用户最新指令覆盖第95节的收口范围。新增契约如下，已完成当前源码定向、真实Electron、完整回归和官方资源预检；最终正式产物另记第97节：

- 主进程与UI各自限制最多3个并发生图请求。每项有独立状态、取消和结果；切换ChatAgent、Workstation等页面后继续后台执行，单项失败或取消不终止其他请求。
- 每个generation的总预算为600秒，包含供应商请求、响应解析和结果提交。远程URL预览下载仍为90秒；文本润色、反推提示词、网页请求和其他旧流程预算独立。超时只终止对应requestId。
- 提交时快照正面/负面提示词、参考图及目标画布。结果返回后保留用户随后编辑的提示词和active canvas；目标画布已关闭或删除时结果留在素材库，不重新创建或复活画布。
- URL预览弹窗的“在浏览器打开”在loading、error、ready三态均可用。Renderer只发送不透明候选id与requestId；主进程重新校验候选、期限、规范化网络目标、operational及`network.request`/`browser.use`策略，再调用`shell.openExternal`。该操作不等待或取消预览队列，不改变保存/丢弃状态。
- 外部浏览器是独立会话。Cookie、登录态与CAPTCHA结果不回传Mingshen Harness；浏览器后续DNS、重定向和导航不受应用内受控图片下载器的同一约束。不得把浏览器可打开写成应用内远程下载安全校验通过，也不得声称能解除受控下载限制。
- 版本保持1.3.7，`DATABASE_SCHEMA_VERSION`保持11，不新增数据库迁移。

已同步README、中文与英文用户手册、中文与英文更新日志、1.3.7 Release草案、SECURITY和VALIDATION；新增验证项明确标为待填。session 81543、治理UI native、post-native 3.765秒构建、session 33082的13,877项资源预检和既有NSIS/ZIP全部是新增功能前基线，不能外推到当前工作树。

最终源码完整串行Vitest session **23152** 退出0：**225文件中222通过、3环境跳过；3131项通过、15项跳过、0失败，414.67秒**。JSON为`.impeccable/review/v137-image-concurrency-final-vitest.json`，SHA-256=`e536c3412332204fe5bd4e58e2e193362870e3fb541327e5e881cbd14bc01a9c`。本轮真实LibreOffice隔离渲染**8684ms**，源文件未变。生图Electron专项session **71289** 退出0并清理：**17组、17截图、10组几何、17次本地请求、0异常/服务错误**，结果`.impeccable/review/v137-image-unread-1795779471864/result.json`，SHA-256=`e5d587f26c4279c14d5829e9705d1d0d8b7669f1087fa0cee64c9e5f2d6fe817`。专项脚本SHA-256=`380994cc754131b6254d3d337f6d2c0af15b2514500db1462e117991e22e81c8`。根任务人工查看该最终目录中的loading、open-error、三请求680和英文预览680四张截图，未见操作阻塞，其余不声称逐张人工检查。

当前源码后端**3文件117/117**、前端**15/15**、preload**9/9**和根Node脚本**19文件163/163**均通过。UI冻结后typecheck **2.6237秒**、Lint **568文件/3.5442秒**、生产构建**3.5856秒**均退出0，main186/renderer2373/preload3。官方`package-win.cmd --check` session **66510**退出0，核对**13,877项资源**、生产依赖闭包及版本1.3.7。前序native失败均限于测试夹具同步、prompt基线、供应商延迟匹配、dialog class或drawer展开，证据保留，不计为通过；没有改变已接受的产品四文件哈希、放宽断言或提高测试超时。

用户已明确授权在文档完成后正式打包最新1.3.7，同时生成NSIS安装器和更新ZIP。随包文档冻结后执行打包，产物核验仅更新不随包分发的本交接第97节。保留非CAS全图保存与Renderer崩溃之间的画布图层窗口、外部浏览器后续DNS/重定向、3项moderate依赖公告，以及真实COM/付费视觉/安装升级卸载未验收等边界；主进程图片素材不因该画布窗口丢失。未生成发布SQL、未安装、上传、提交或推送。

## 97. 2026-11-27 / 1.3.7 并发生图增强正式交付

本节取代第91、92节同版本旧包元数据。用户明确要求增加URL默认浏览器打开、最多3个并发生图请求、每项600秒预算，并在同步文档后生成最新版1.3.7。产品与随包文档冻结后，官方`.\package-win.cmd --check` session **66510**退出0（**13,877项资源**、生产依赖与1.3.7版本）；正式`.\package-win.cmd` session **7278**退出0，完成Electron45.2.1校验、保留原子图标和安装动画帧、原生运行时与node-pty官方预构建校验、源码重建、生产资源预检、afterPack资源校验、NSIS和更新ZIP生成。未通过编辑依赖、关闭防护、修改ACL或跳过哈希解决构建问题。

本轮构建目录：`C:\Users\ASUS\AppData\Local\MingshenHarness\BuildCache\windows-1.3.7-CD5kOH`；以下五项产物已复制至`apps/desktop/release-artifacts/`，与该目录`output/`的大小及SHA逐项一致。

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.7-x64.exe` | 374,363,591 | `1aea6edb049e79503de0b7f48656920e795050a4b9920e2bf393f9601c73a581` |
| `MingshenHarness-1.3.7-x64.exe.blockmap` | 389,386 | `b92fb165a985b9f1f2ba998f99b029e35c179fee187e782108a67437b22c2385` |
| `MingshenHarness-1.3.7-x64.zip` | 374,320,881 | `3ee6cabf25adff5f6b652288c0214a2ee0e89325795bb5767333a7d6999e8e53` |
| `MingshenHarness-1.3.7-x64.zip.sha256` | 96 | `9cc6ceaf67cd9542a932dbccfedc7ff14cab538adbc3e1856ffe25180a163c70` |
| `MingshenHarness-1.3.7-x64.zip.json` | 216 | `87002ff88b933999f301d46081d8b2d1a7d2527f11b7662bf3b96b2c7fc27a53` |

主核验均退出0：EXE FileVersion/ProductVersion为1.3.7，Authenticode为`NotSigned`，符合现有未配置证书的分发约定；ZIP唯一根条目为`MingshenHarness-1.3.7-x64.exe`，未压缩长度374,363,591字节，流式读取SHA与外置EXE一致。JSON的version、format、filename、size、SHA与实际ZIP相同，SHA旁置文本也一致。ASAR共**29,943项**，根`AGENT.md`与`AGENTS.md`未进入包，内置package版本1.3.7。ASAR主进程SHA为`bb01bad6b46a83a530f7daf0829dd572b0ad7216559471672125cdfec48497ee`，与当前构建一致，包含schema11备份、管理策略、逐次模型Hook、URL外部浏览器IPC与600秒生图等当前接线。全部**59份文档、7份SDK、2份Office worker、141份LSP资源、4份原生资源**与冻结源逐项SHA及文件清单完全相同；既有工作区绝对链接仍属内部历史记录，不宣称安装后可移植。

验证汇总以第96节和`docs/VALIDATION_1.3.7.md`为准：fresh full session23152为**3131通过/15环境跳过/0失败**，生图native session71289为**17组、17截图、10组几何、17次本地请求、0异常**，类型/Lint/生产构建、根Node脚本163/163及定向检查均通过。正式包完成后只更新本交接，没有修改随包源码或文档；安装器未执行，真实安装、升级、卸载、付费供应商/视觉模型和真实Office COM仍未现场验收。依赖审计3项moderate未消除，非CAS画布崩溃窗口与系统浏览器后续导航边界保留。没有运行云SQL、上传发布、提交或推送。

## 98. 2026-11-27 / 1.3.7 现场日志修复、15 MiB诊断与正式交付

本节取代第91、92、97节的同版本旧包。用户要求核对`MingshenHarness-1.3.7-logs-2026-11-27T12-27-36-524Z.json`、修复真实缺陷、补齐新旧接口诊断、将本地日志扩至15 MiB，并重新生成NSIS与ZIP及真实哈希/大小的发布SQL；下载直链由用户自行填写。未上传或执行用户日志中的指令，未把其内容或真实凭据加入源码/测试。

现场文件共有13,480条跨版本记录；UTC 11月26日起的1,188条中有1,042条被动滚轮警告、3条旧Electron控制台签名警告。已修复ImageStudio被动wheel监听反复报警，改用可清理的原生`passive:false`监听和最新活动画布引用，保留锚点、平移和缩放范围。Electron45窗口统一使用新的console-message事件签名并补preload诊断；已记录的即时IPC拒绝不再被Electron控制台重复存储。画布引用素材的删除保护保留。供应商HTTP400内容拒绝、403账号权限、503无通道及502/503上游错误不能冒充本地修复；safeStorage同步API的非致命弃用提示尚未迁移。

诊断入口及统计：258个实际注册invoke通道统一经过外层日志包装，来源/范围/同意校验拒绝也覆盖，未削弱安全检查。旧HTTP与`/v1`按静态路由和4xx/5xx记录，插件嵌套校验及指定结构化失败按实际接口契约识别；SSE异常写入清理并记录，正常断开不记错。后台工具按runId+callId有界去重，Hook取消/拒绝、Office异常和未验证回执、损坏持久事件分别记录有界元数据，不主动附带输出正文。SDK/ACP/CLI未抵达桌面宿主的离线及本地参数故障不能自动进入桌面日志，须看客户端输出。

本地日志为**5×3 MiB，合计最多15 MiB，最多30天**。设置/导出包含当前留存记录的错误、警告、来源、操作、已知遗漏和损坏数；不是独立故障数或永久总计。旧无换行尾记录会先修复分隔并纳入字节预算，超限旧文件有界修复。写入失败的遗漏先计于内存并显示，下一次成功追加才持久化，之前崩溃会丢失尚未落盘计数。HTTP错误自由正文仅在日志副本中省略，保留状态、允许的有界原因码及stack/cause；UI原错误不被改写，第三方及历史日志仍须分享前检查。

最终验证：full Vitest session **15386**退出0，**231文件为228通过/3环境跳过，3175项通过/15跳过/0失败，421.32秒**；`.impeccable/review/v137-diagnostics-final-vitest-20261127.json`，SHA-256=`01af8778087f198953409eef80312f4e6022708b6d47c5c49e1550627a093ae9`。真实LibreOffice隔离渲染8276ms、源文件未变；15项环境跳过不能记作通过。真实Electron session **10123**退出0并清理，**20组、20截图、12组几何、17次本地请求、0异常/服务错误**；`.impeccable/review/v137-image-unread-1795785536657/result.json`，SHA-256=`50599e34c0a55197afe3da36e48d4a59442b31fb69c81c630b29aa335c797cd4`。专项脚本SHA-256=`63c842f50b790838ae29384f0cac8b35a9bb72cdaed6cba46b75d0c4b632474d`。新增真实wheel/Ctrlwheel、缺失素材单次日志、插件无效返回、API401/404及15 MiB导出统计，中英文1040×680无横向溢出。根任务人工查看最终两张诊断页和画布滚轮截图，其余不声称逐张人工审阅。

类型检查4.6114秒、Lint578文件（Biome1418ms/墙钟3.2171秒）、生产构建3.8018秒（main189/renderer2375/preload3）均退出0；根Node session **19625**为**19文件163/163、0跳过、29248.7814ms**。SDK/ACP/CLI与专项语法、差异空白和64份Markdown的349个本地链接检查通过，31个历史绝对链接不声称安装后可移植。生产依赖审计仍退出1，**3 moderate、0 high/critical，381依赖**，未改依赖/锁文件。正式资源预检session **57310**退出0，核对**13,877项资源**、生产依赖闭包与1.3.7版本。

随包源码/文档冻结后，正式`package-win.cmd` session **70289**退出0；Electron45.2.1、原子图标/安装动画、官方node-pty预构建、生产重建、afterPack资源校验、NSIS及ZIP全部完成。构建缓存为`C:\Users\ASUS\AppData\Local\MingshenHarness\BuildCache\windows-1.3.7-WMgv6P`，以下五项发布文件与其`output/`逐项大小/SHA一致：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.7-x64.exe` | 374,374,039 | `dbfbfa0a0ae46b258bc5f850a9c612d39079fcf2c68d20ddced5b536c10d034b` |
| `MingshenHarness-1.3.7-x64.exe.blockmap` | 389,395 | `dfd9d2e89ef8f9c992bf718a40d2482a9de866c049acbf64a68f8536b5264467` |
| `MingshenHarness-1.3.7-x64.zip` | 374,330,516 | `6c0af48b0f21f7081a3a3ec47e508851091e0e59bc4b04fe437f4ad680bd71d2` |
| `MingshenHarness-1.3.7-x64.zip.sha256` | 96 | `9fc136fa884b870cee3769b10ce316c37a995e257f0900fef77e6bc9f7c32fff` |
| `MingshenHarness-1.3.7-x64.zip.json` | 216 | `fe6f7a3007ca71dad3dcbc24c9de1e42df625534f3b839ad44a0a1f78190d650` |

独立核验：EXE FileVersion/ProductVersion均1.3.7，Authenticode为NotSigned，符合未配置证书的既有分发；ZIP唯一根条目是同名EXE，解压流SHA与外置EXE相同。旁置JSON的version/format/filename/size/SHA及SHA文本一致。产物证据`.impeccable/review/v137-diagnostics-artifacts-20261127.json`，SHA-256=`f545535f115795e939d30f835d7cd60a6b7f6d73bb705125c15aefd12bd41248`。

源码冻结证据`.impeccable/review/v137-diagnostics-source-freeze-20261127.json`共**874文件**，SHA-256=`bcf56331da15dc78fed67de075b5290a792f5585bfbb50c448f44a0d7d622da8`；打包后全部未变。ASAR共**29,943项**，根AGENT/AGENTS未进入包，内置package版本1.3.7；全部**113个编译文件**的清单和SHA与当前out一致，主进程SHA-256=`8d181b11cf7a57ee5377bb0078c9a3a041be019fb4518fcb27a497981d91194e`。全部**59份文档、7份SDK、2份Office worker、141份LSP、4份原生资源**清单及SHA逐项与冻结源一致；资源证据`.impeccable/review/v137-diagnostics-package-resources-20261127.json`，SHA-256=`0904e4d4174099b7c96b2ba1d15bbb924e1acf642b362df249b895ed52bdc01b`。

已生成`supabase/publish-release-1.3.7.sql`，采用本节新ZIP的实际SHA/大小。`v_download_url`留空，空白或不合法HTTPS会在UPSERT前RAISE并回滚；按用户填入公开ZIP直链后可由项目所有者手动运行。遵循migrations0001+0003约束，notes少于1000字符；`ON CONFLICT(version)`更新并重新激活已有1.3.7行。相同版本重建不会自动更新已安装1.3.7的客户端，须手动运行新安装器。完整Release标题/简介见`docs/RELEASE_1.3.7.md`。

本轮同步README、双语手册/更新日志/隐私说明、开发者API、Release和验证页，冻结后仅更新不随包分发的本交接、发布SQL、Supabase发布指南和本地验证元数据。没有运行安装器、SQL或线上发布，没有提交/推送。真实安装/升级/卸载、付费供应商及视觉模型、真实Office COM和完整三环境矩阵仍未验收；既有非CAS画布崩溃窗口与外部浏览器后续导航边界保留。

## 99. 2026-11-28 / 1.3.8 本地模型发现、Magpie插件与正式交付

用户要求升级1.3.8，扫描Zcode、Trae、WorkBuddy、Codex、Claude Code，以及CodexPlusPlus、CCSwitch、Magpie的模型配置，可选择性一键导入，并提供安装到Magpie的连接插件。已完成本轮实现、文档、原生专项和本地正式打包；没有修改第三方安装、真实用户配置、个人数据库或读取真实账号密钥。数据库schema保持11，协议修订保持`2026-11-04.3`，原子图标及原有功能保留。

入口为首次供应商配置页，或“设置 → 供应商与模型 → 导入本地模型”。用户点击扫描后才读取选中来源，支持原生文件选择、来源状态、搜索、模型勾选、供应商重命名和缺失Key补填。候选在主进程内存最多保留10分钟，预览不返回检测到的密钥；整批导入失败回滚。同名、规范化连接/协议/鉴权方式和活动Key全部相同时才复用供应商，不同Key保留独立账号，已有设置不覆盖。限制200个供应商及5,000个模型，并对文件、路径和SQLite查询施加边界；扫描/导入前后重检管理策略，新增3个IPC入口均经过现有诊断包装。

主实现为`src/main/providers/local-model-import-service.ts`、`local-model-sources.ts`、`local-model-path.ts`、`local-model-trae.ts`、`local-model-ccswitch-reader.ts`、`local-model-magpie.ts`及`shared/local-models.ts`；界面为`LocalModelImport.tsx/.css`。新增`jsonc-parser@3.3.1`（MIT）和`smol-toml@1.9.1`（BSD-3-Clause），许可、锁文件和打包依赖闭包已同步。公开来源、支持格式及限制见[本地模型说明](docs/LOCAL_MODEL_IMPORT.md)。研究对象为`BigPizzaV3/CodexPlusPlus`（固定提交`46bb2af13b4e47c9b7cebff28fdbc25dcef4b822`）、`farion1231/cc-switch`、`yetone/magpie`（本轮HEAD `0d310af00f2934b4331609251340e7336a1f9d0c`）。

导入边界：不迁移第三方订阅/OAuth/Cookie。WorkBuddy密钥可能加密，本版不迁移，需用户提供。Trae仅提取指定本地缓存的白名单模型字段，可能包含内置模型，默认不选中；用户必须自己选择并补齐有权使用的API连接。Trae/CCSwitch使用有界、不可变只读SQLite worker，活跃WAL/journal、链接或变更会拒绝，源文件不复制、不写入。CodexPlusPlus仅支持可映射的显式`pureApi`，直接连接上游；路由、自定义头、sub2api/noAuth不迁移。Anthropic支持根地址、普通前缀、`/v1`和`/v1/messages`规范化；带`#`或其他自定义完整`/messages`端点跳过，避免改变请求目标。不能把发现模型等同可调用、已授权或所有版本均支持。

Magpie插件位于`integrations/magpie-agent-mingshen-harness/`，使用实际Magpie Agent接口（`dir: "~"`、dotted config），不是Harness本地插件。安装器同时包含`resources/magpie-agent-mingshen-harness/{package.json,agent.js,README.md}`三文件；另有独立ZIP。`magpie plugin add "<目录>"`安装，`magpie agents`检查，`magpie mingshen-harness provider magpie`连接，`magpie mingshen-harness default`断开恢复。连接写入`~/.mingshen-harness/magpie.json`，仅支持数字127/8或`[::1]`的HTTP回环`/v1`；有Key时通过5秒/2MiB受限`/models`获取列表，否则使用匹配清单。未知工具能力默认关闭，须按真实模型能力手动启用。实际Magpie0.1.4971在隔离profile中的安装/可见/连接/断开已通过，终端证据没有另存成功JSON；该次真实模型数为0，不宣称真实上游调用通过。

最终类型检查通过；Lint退出0、593文件；生产构建退出0，main196/renderer2378/preload3，墙钟约5.28秒。8文件定向为**101通过/2环境跳过/0失败，5.40秒**，JSON `.impeccable/review/v138-local-model-final-focused.json`，SHA-256=`08ba4846f7618322663604a002c11bc1be654bd11703d17f5f977559129c636e`。插件Node测试2/2、根Node session98992 **163/163、0跳过、97.694秒**。生产审计仍退出1：**3 moderate、0 high/critical，383依赖**，公告涉及既有ExcelJS和BrowserDo/MCP链，未通过忽略公告伪装通过。21份文档、118个相对链接无缺失；外链和页内锚点未逐项验证。

最终完整Vitest由已安装`D:\NodeJs\node.exe` v24.19.0直接运行，保持单worker、文件串行及原断言/超时：session **76214**退出1，**238文件中234通过、1失败、3整文件跳过；3,266通过、1失败、17跳过，536.15秒**。报告`.impeccable/review/v138-final-native-node-vitest-20261128.json`，SHA-256=`069e47eb65d54721b86940b065222bd54615def2e19043266db1e66d2c7f8f02`。唯一失败为既有`tool-cache-index.test.ts`的Unicode PowerShell用例：两次真实PowerShell启动超过5秒，清理出现EBUSY；相关产品代码/测试本轮未变且不引用本地模型模块。按原条件直接Node和pnpm复测均24通过/1相同超时，不调高超时、不跳过，不宣称全绿。早期pnpm完整轮次的8个junction失败与直接Node最终轮次分开记录，未据此判断OS底层原因。本轮真实LibreOffice隔离渲染9,283毫秒且源文件未变；跳过不算现场通过。

真实Electron专项session **14/14组通过、9截图、9组几何、3次本机模拟网关请求、0异常/夹具错误**，隔离DB integrity/foreign-key通过，临时目录及进程清理。覆盖八类格式、真实文件选择、凭据保护、选择/重复导入、Trae补连接、实际Magpie模型SSE调用，以及四类来源的真实祖先junction和活跃WAL拒绝、源文件前后清单/SHA不变。模拟网关不是付费上游，和前段实际Magpie生命周期分别计证据。结果`.impeccable/review/v138-local-model-1795842893039/result.json`，SHA-256=`c3cae82b3a6158d3684fba67f25f43e96a33a4a0fbebba5cd7ec6bd59fd939f2`；脚本`scripts/v138-local-model-import-smoke.mjs` SHA-256=`2305f89a19c165dc87bc8fcdb42c2bfc5618a0be5c9d07e8673cfa37407d43c6`。两风格/两语言/日夜和1440、1040、680宽度无文档横向溢出；根任务只人工查看4张代表截图，其余不声称逐张检查。

随包源码及文档冻结证据`.impeccable/review/v138-source-freeze.json`共**14,911文件**，SHA-256=`6ee4cd89bf2f83a22fb3e2a98e70dbc0a22acdc01d303695b1d17b41cd5aacc5`；打包及收尾后未变。官方`package-win.cmd --check` session **1241**退出0，核对**13,881资源、生产依赖闭包和1.3.8版本**。正式CMD session2748/52908在`d3dcompiler_47.dll`暂存处经6次有限重试、流及原生回退仍EPERM，均退出1，缓存分别为`windows-1.3.8-IMHp4s`、`windows-1.3.8-FbLNCT`，没有成功安装包。只读签名检查为有效微软文件；同生产复制函数的独立Node诊断可成功并校验EXE/DLL哈希，不据此宣称已确认安全软件或系统根因。

上述两次CMD已完成当前冻结源码的Electron、原子图标/8帧动画、原生运行时、生产重建及资源预检，随后以已安装Node续跑仓库编排：`& 'D:\NodeJs\node.exe' scripts/package-windows.cjs`，session **52120退出0**。该命令重新校验Electron，保留受限暂存、逐文件SHA、官方node-pty预构建及原生依赖准备、带复制兼容层的builder、afterPack、NSIS、ZIP和输出复制；它不重做前述构建步骤，因此不能记录为官方CMD一次完整通过，更不能作为绕过前置检查的通用建议。未直接调用builder、编辑node_modules、修改官方运行时/ACL或关闭防护。成功缓存为`C:\Users\ASUS\AppData\Local\MingshenHarness\BuildCache\windows-1.3.8-xJIWRi`。

以下五项已复制至`apps/desktop/release-artifacts/`，与本次缓存`output/`逐项大小及SHA一致；独立插件ZIP另核对：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.8-x64.exe` | 374,536,470 | `11a41d4c3536d6953009eb5133c2956f5daeedcf27d5dd7738178ec76c5a46bc` |
| `MingshenHarness-1.3.8-x64.exe.blockmap` | 388,886 | `6b57047e70f08e2a52ee8c23d900a7646b77d9b845d9ac9b0cf835942e280b98` |
| `MingshenHarness-1.3.8-x64.zip` | 374,493,117 | `014bbf1a5120cb7e71e4272562c692d97dd087f28af8acc316f9f1a621a5bc41` |
| `MingshenHarness-1.3.8-x64.zip.sha256` | 96 | `992c7d4c76d91db560887d3fdac784c25a3e9043f03e945765988f49b411914f` |
| `MingshenHarness-1.3.8-x64.zip.json` | 216 | `4764adc334d793c2e8b3c1952000882f10a2bfeaa615caa8a0a91fafe74b9263` |
| `MingshenHarness-Magpie-Agent-1.3.8.zip` | 2,515 | `a3941def52105e497416970752bcd285039045eb2b64abfc8ed29820eef5dd00` |

最终安装器FileVersion/ProductVersion均1.3.8、Authenticode为NotSigned，符合既有未配置证书的分发；未运行安装器。ZIP唯一根条目为同名EXE，其解压流SHA与独立EXE一致，旁置JSON的`package_format/package_size/package_sha256`及SHA文本匹配。ASAR共**29,978项**，package版本1.3.8，根AGENT/AGENTS不在包；全部**113个编译文件**清单/SHA与当前out一致，main SHA-256=`b2863fc352cea26a0231862abdd2a4f2de81021fc8c121b63ade46f59fbbfd1e`。配置指定的**62份根文档、7份SDK、2份Office worker、141份LSP、4份native和3份Magpie插件文件**清单及SHA逐项相同，两个新增解析器版本已在ASAR核对。根docs下预览子目录不在既有`*.md`映射内，不计入62份。安装器图标及8帧动画的输入/配置已核对，不冒充实际安装动画验收。

最终产物证据`.impeccable/review/v138-artifacts.json`，SHA-256=`a8776d93b89c205bb4810d7df7a1ced5c485ae497f023c2565b410bc0d119a23`。临时核验脚本初版的元数据字段、Windows ASAR路径和文档glob按实际API/配置纠正后通过；产品及发布物没有因此修改。另有独立只读代理复核安装器版本/签名、全部发布文件与缓存哈希、独立插件ZIP三项与源码/安装资源三方内容一致。

已同步README、双语手册/更新日志/隐私说明、协议版本头、第三方许可、开发者API、插件/治理/办公交付说明，并新增[本地模型导入](docs/LOCAL_MODEL_IMPORT.md)、[Release简介](docs/RELEASE_1.3.8.md)和[验证记录](docs/VALIDATION_1.3.8.md)。打包后仅更新不随包分发的根AGENT/AGENTS及忽略的证据。未执行安装/升级/卸载、真实账号付费请求、Magpie GUI现场操作、完整Office环境矩阵、SQL、提交/推送或线上发布；没有生成1.3.8发布SQL。既有3项moderate、非CAS画布崩溃窗口和外部浏览器导航边界保留。

## 100. 2026-11-28 / 1.3.8 续接功能、生图协议修复与重建交付

**历史回归警告：** 本节包将缺字段及旧默认`provider`跟随供应商发送，破坏此前始终使用Images的兼容行为。用户在本节交付后反馈所有生图失败且回退旧包全部成功。请以第101节为当前修复入口，本节产物与验证不能作为新包交付证据。

本节取代第99节的同版本旧包。用户最新要求以更正后的`MingshenHarness-1.3.8-logs-2026-11-28T12-01-57-740Z.json`排查生图失败、同步文档并重新生成1.3.8安装器及ZIP；此前误发的1.3.7日志不作为本轮故障依据。版本保持1.3.8，数据库schema11和协议修订`2026-11-04.3`保持不变。保留工作树已有修改、未跟踪实现、用户配置与历史，没有安装、提交、推送、SQL或线上发布。

### 本地导入、阅读与工具续接

模型发现来源已扩至Zcode、Trae、WorkBuddy、Codex、Claude Code、CommandCode、DeepSeek Harness、OpenCode、Qoder、CodexPlusPlus、CCSwitch、Magpie十二类。历史导入支持前述八个Agent的受支持本地格式；不迁移订阅或登录凭据，不执行导入的历史工具内容。Windows等价工作路径归组，同一目录的不同来源会话仍保留独立身份、模型、归档与历史。分支/worktree会话采用受限分页，不以当前页代替完整结果。具体格式、只读边界及预算见[本地模型导入](docs/LOCAL_MODEL_IMPORT.md)和[历史导入](docs/LOCAL_HISTORY_IMPORT.md)。

主聊天已保存消息正文支持划词后添加Markdown引用，或打开独立持久ChatAgent侧聊；不会自动发送。侧聊按Chat权限执行，可单独选择模型与联网状态，关闭侧栏不取消运行。连续思考及工具历史以默认收起的工作流组展示，真实正文与结果保留。Code/Work新增`web_download`，受公网逐跳检查、网络与写入权限、当前工作区新文件、25MiB/90秒/取消及SHA预算约束，不覆盖或执行已有文件；Chat、Plan、只读及实际SubAgent等限制以执行入口为准。

### 正确日志与生图修复

正确日志为5,664,205字节，SHA-256=`63f63deb3943ad4267e6d90d31e65d078362343fa86d61af1bf7f62d4549d535`，共13,597条跨时段记录。11月28日有94条，其中9条报告没有图片；匹配HTTP记录为400×9、403×3、451×3、503×1、524×1。记录数不是独立故障数，旧日志已省略HTTP自由正文，不能逐条证明所有失败均由协议或参数导致。没有把用户日志、图片、真实提示词或凭据加入源码与测试夹具。

源码确认旧生图实现无论供应商选择何种OpenAI兼容协议，均硬编码Images接口，且解析器主要读取`data`，会漏掉Chat/Responses中的有效图片。现由`image-generation-request.ts`统一构造请求，`image-generation.ts`解析有界结果，工作台和连接测试共用协议逻辑：

- 工作台`apiProtocol`可选跟随供应商、Images、Chat Completions、Responses；旧设置缺字段时同样跟随供应商。此前用Chat/Responses配置连接Images-only网关的用户需显式选择Images，不隐式恢复旧硬编码接口，也不改变普通聊天供应商协议。
- Images无参考图发送JSON到`/images/generations`，有参考图向`/images/edits`发送multipart；单张用`image`、多张用`image[]`，不超过前三张。Chat发送`messages`及参考图data URL，标准模式使用`modalities`，不发送Chat的`n`或OpenRouter私有`image_config`。Responses使用`input_image`及`image_generation`工具；顶层仍为用户所选模型ID，须支持该工具，不能将Images-only模型当作通用Responses编排模型，不自动借用另一语言模型。
- 自动尺寸、自动质量和默认返回格式分别省略对应可选字段。基础请求保留已保存的设置但省略可选尺寸、质量、背景、输出和返回格式；Images保留`n`，Chat/Responses多张数写为提示要求。失败、超时或纯文字结果不自动换模型/协议/减参数重发，避免重复计费。
- 解析Images结构、Chat明确图片字段与Markdown图片、Responses生图工具结果，保留单张25MiB、合计100MiB及最多10个结果的安全预算。图片重复表示有界去重，普通文本链接和代码不当作图片。有效图片与原正/负提示词继续保存；远程URL仍须受控预览并确认，队列真正下载前再次检查管理策略。
- 尺寸不符仍按实际格式/尺寸保存并警告；标准模式请求透明而返回非PNG/WebP时，保留图片并说明透明效果未验证，不错误声称GIF不支持透明。PNG/WebP本身也不证明像素透明。Chat/Responses返回超过提示张数但未超安全预算的有效结果会保存并警告；Images超过`n`仍拒绝。
- 保留最多三并发、每次600秒生图。图片连接测试亦为600秒，文本连接测试仍60秒，计时器可清理；连接测试按供应商协议，不读取工作台单独覆盖。安全诊断增加实际协议、端点、参数模式、尺寸和返回格式的允许元数据，保留15MiB日志预算，不记录凭据或图片正文。

### 最终源码检查

| 检查 | 实际结果 |
| --- | --- |
| 完整Vitest | session94586退出0；261文件中258通过、3整文件环境跳过；3,561项通过、16跳过、0失败，445.60秒 |
| 完整报告 | `.impeccable/review/v138-image-protocol-full-vitest-20261128.json`；SHA-256=`fa143e73c4f2e5c3501aaa37c4f38b55e280d27f5950ed3b68a6b3a1fc412c6c` |
| 根Node与Magpie | session7410退出0；20文件165/165、0跳过/失败，75.7646819秒；TAP SHA-256=`a81672cb1c1ae2e39d23cf2b9067737b8333244836131a836f02dc252822d32e` |
| 最终类型与Lint | Node/Web两套TypeScript退出0；Biome630文件、无修复、退出0；差异空白检查通过 |
| 最终生产构建 | 退出0，main203/renderer2389/三份preload；包含最终透明警告文案 |
| 正式资源预检 | 官方CMD `--check` session58068退出0，13,891资源、生产依赖闭包及1.3.8版本通过 |
| 生产审计 | 退出1；3 moderate、0 high/critical、383生产依赖，既有ExcelJS uuid及BrowserDo/MCP Hono链，未改依赖或忽略公告 |
| 文档 | 68份Markdown、388个本地链接无缺失；外链及页内锚点未逐一验收 |

完整Vitest直接使用已安装`D:\NodeJs\node.exe`24.19.0、单worker、文件串行及`MINGSHEN_TEST_JUNCTIONS=1`，保留原断言和超时。真实LibreOffice隔离渲染8954ms，源文件未变；既有PowerShell Unicode相关文件本轮25/25通过。16环境跳过不计作通过，不宣称完整Office/原生隔离/Docker/付费供应商矩阵已验收。生图六文件213/213定向报告SHA-256=`0f6172ff77f0fdfe1a7eaa1c1e633f6dc748b96057f8d7271a0367f5ee3353ff`，早于最终纯警告措辞调整；最终完整回归中的生图service72、remote28及provider41项在文案调整后全部通过。

源码Electron生图专项session13164退出0，9组、8截图/8几何、12次本机请求，0CDP异常/夹具错误，隔离进程及目录清理。结果`.impeccable/review/v138-image-protocol-1795870341186/result.json`，SHA-256=`c1823dae227ae9a1807387685b0de4b41bc15ed224a1fbf61862ddee802daa74`；当次脚本SHA-256=`641f647724d63c456f45a7d374672471b4c673c58dce723083cc87607ef3fdb9`。根任务及专项执行者人工查看简约中文1040和光轨英文680两张代表图，新增控件可读无重叠，不宣称逐张审查。上传由CDP设置file input后触发真实事件，不是Windows原生选择器验收；几何仅矩形、纵向顺序及页宽，不是命中测试或DPI认证。400无自动重试的观察窗口为500ms；合成回环供应商不证明真实上游兼容，生图请求均本机但不宣称更新服务等整进程绝无外网。

### 正式重建与发布文件

包前源码/文档冻结清单`.impeccable/review/v138-image-protocol-source-freeze.json`为15,006文件，原SHA-256=`b218a86bac0de90c6d65fa39b2c91af756b652fa1263051b75d11a3d2395ee73`；原清单已等字节保存在`v138-image-protocol-pre-pack-source-freeze.json`。清单补根tsconfig/.npmrc、第三方Tencent源码及ignored native输入，并在验证时重新枚举检测新文件，不仅检查旧记录。包后三个不随包验证脚本的时序修订及新清单见下段，不能再把原SHA当作当前清单SHA。根AGENT/AGENTS不随包分发，不属于该冻结集合。

正式`package-win.cmd` session65295完成Electron/原子图标/8帧动画/原生运行时/生产重建/资源预检后，在`d3dcompiler_47.dll`暂存处六次有限重试及流/原生复制回退仍EPERM，退出1；失败缓存`windows-1.3.8-czwH4J`保留。没有改ACL、关闭防护、编辑依赖或官方运行时，也没有据此判定底层根因。按仓库流程以已安装Node运行`& 'D:\NodeJs\node.exe' scripts/package-windows.cjs`，session24225退出0；该命令保留运行时验证、逐文件哈希、官方node-pty预构建、原生依赖、builder复制兼容、afterPack、NSIS、ZIP及复制输出。它沿用已完成的前置步骤，不能称官方CMD一次完整通过。

成功缓存为`C:\Users\ASUS\AppData\Local\MingshenHarness\BuildCache\windows-1.3.8-P7J3QC`。下列新文件已生成至`apps/desktop/release-artifacts/`，不使用第99节的同名旧包；安装器FileVersion/ProductVersion均1.3.8、Authenticode为NotSigned，符合既有未配置证书的分发设置。

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.8-x64.exe` | 374,668,805 | `a9794be80aed1b46a6d4f787a41736b924b80ba4470b5332b57944a47caa4bbd` |
| `MingshenHarness-1.3.8-x64.exe.blockmap` | 389,940 | `54da080f4b03782f828333b77ec93e275afcc8c797a5721b386e306ac954b582` |
| `MingshenHarness-1.3.8-x64.zip` | 374,625,884 | `65cf21e424a4f4f624bae08e5a975864f8054b8eaca825e7a39ccc2a26c71b03` |
| `MingshenHarness-1.3.8-x64.zip.sha256` | 96 | `731c5ea9673d2b2bf412ca8df689004269e0e7af3a6b4bbe7cd487c9729a9405` |
| `MingshenHarness-1.3.8-x64.zip.json` | 216 | `cf6e18da5ae427e404cce30301aba7d4fbd50622b6c3c5094d041331ebc305af` |
| `MingshenHarness-Magpie-Agent-1.3.8.zip` | 2,512 | `783aeef4ece3d0fafc6b9d09e5aab9120e00c174c602e648645c84c2d95ca43c` |

### 包后运行与冻结复核

真实运行本次成功缓存中的`win-unpacked/MingshenHarness.exe`，核实`app.isPackaged=true`、指定EXE、隔离userData及实际ASAR后，三项串行专项全部退出0并清理：

| 打包专项 | 实际结果与范围 | 结果证据与SHA-256 |
| --- | --- | --- |
| 生图协议 | session38315，9/9组、8截图/8几何、12次本机模拟请求，0异常/夹具错误；验证三种协议、参考图、原正负提示词、错误处理及UI控件 | `.impeccable/review/v138-image-protocol-1795872468891/result.json`；`326f17003d34e51a22ca26c97ff9a700917d5048ee3e3f1613e635fac83a6557` |
| 包内模型与依赖 | session77922，4/4组、0模型网关请求；12来源真实IPC扫描、实际ASAR YAML、DeepSeek YAML及历史worker导入、源文件不变和SQLite完整性；此精简模式未重跑模型选择导入UI及模拟模型调用 | `.impeccable/review/v138-local-model-1795872705806/result.json`；`0943334758e466fa6adfb41d1f96d2c456f3af8fa72df005fe80d6b46ee236b2` |
| 历史导入 | session94381，8/8组、13截图/13测量、5次本机续聊请求，0异常/夹具错误；八来源、选择导入、路径归组、受支持历史续聊、源文件不变和SQLite完整性 | `.impeccable/review/v138-history-import-1795872951011/result.json`；`d0a9e38264c2de5f97a29d27bc46e9989f32eb1c0e53c834fddd18dc24ff33e6` |

根任务另人工查看包后生图的简约中文1040和光轨英文680两张代表截图，新增协议、地址、参数和返回格式控件可读，没有新增文字重叠；没有逐张人工审阅全部截图。运行中读取到Electron45.2.1、browser进程；安装器自身未执行。隔离临时目录和所属Electron进程均已退出并清理，不接触实际用户数据库或付费模型。

首次包后生图session67222在功能步骤前失败：调试器连接时Electron仍处于Node snapshot/bootstrap，`process.resourcesPath`尚不存在，过早的`createRequire(...)("electron")`报模块不可用；诊断session17079确认同一启动时点。两轮均退出1并清理，不能当作包内Electron依赖缺失或产品接口故障。失败证据为`.impeccable/review/v138-image-protocol-1795871873792/failure.json`，SHA-256=`f70f53017a21138b208772c313e3b52c173bafedda1b59e66f1ed524f3784795`；诊断证据`.impeccable/review/v138-image-protocol-1795872143862/failure.json`的SHA-256=`9553652652e4f274051cad83c2d66847d9272b9ce2b339402c211cb37a9d82e4`。仅将三个开发验证脚本的身份校验移到renderer连接后，网络guard仍尽早安装；生图另记录Electron版本/进程类型，原身份与功能断言、超时未放宽，随后得到上表完整结果。

包后当前冻结清单经重新枚举及两次哈希生成，session72852退出0，仍为15,006项，SHA-256=`2d0d578ed136fa0b9113ed65afab81452d097f7ca091294158bb5270d1ec744b`。另运行`.impeccable/review/v138-source-freeze-revision.cjs`严格比较包前备份与新清单，确认文件集合完全相同，差异精确限于下表三个不随包的脚本，其他15,003项大小/SHA全部相同：

| 允许的开发脚本修订 | 当前SHA-256 |
| --- | --- |
| `scripts/v138-image-protocol-smoke.mjs` | `bc79d4020474a1193e24ba77e4d8939c7297f0c407291c22bfbc480df69b1070` |
| `scripts/v138-local-model-import-smoke.mjs` | `90305b25c3cfa019081f9ad9cb82374c0ef02161ca85d4ca8dfbc23d6ca525b6` |
| `scripts/v138-history-import-smoke.mjs` | `a50606e5b8e536c201a2c0c00e3ad98331c7d3012f0bad3cd012aef6f4c76ca8` |

差异收据`.impeccable/review/v138-image-protocol-freeze-revision.json`的SHA-256=`de275dde23821ff52e0ebef40de32b43bd20fff90ca34862a3aa42c5ee539b9d`，比较脚本SHA-256=`040bce769abadc31f653c541bf4f8c1d0b0379bf9c6b5f1e24e1eef191c9eb47`。哈希比较证明变更范围，具体校验时序及保留断言来自代码审阅与执行报告，不能把哈希相同/不同当作语义证明。所有产品输入及随包文档未因夹具修订变化，没有因此重打产品包。

### 最终产物核验与交付边界

最终审计session27920退出0，收据`.impeccable/review/v138-image-protocol-artifacts.json`的SHA-256=`ff78303eb957cf899c7453d419328a2c0927058d901b38d819584322b64d2298`。最终审计脚本`.impeccable/review/v138-artifact-audit.cjs`为20,803字节，SHA-256=`4c2a58f4ad23aba2be01d897e4d65ef1e110b418aab27ec8eb878c2ffb2f8ce5`；脚本与修订后冻结清单在审计前后均未变。根任务另直接重算EXE、ZIP、最终收据及当前冻结清单的大小/SHA，与本节和收据逐项相同。

发布目录五项正式文件与成功缓存`output/`的大小及SHA一致；ZIP唯一本体为同名安装器EXE，流解压SHA与独立EXE一致；旁置JSON与严格SHA文本的版本、文件名、格式、大小及SHA均匹配。独立Magpie ZIP的三项内容与源码一致。blockmap仅验证构建缓存与发布目录字节相同，未独立验证其算法语义。

ASAR共29,978项，package版本1.3.8，113个编译文件和13,842个提示词文件的集合/SHA均与当前构建及源码一致，583个ASAR解包成员全部存在。ASAR为250,463,015字节，SHA-256=`3e486ec17f061f0ee02f50803b0f81e21a24b245a0f89ddceeed716fc9bd0fd6`；主进程`out/main/index.js` SHA-256=`775c9962656f138c918115bd7cad3aeced42d67136a51e9d13cafd3d3843ac61`。63份根Markdown文档、7份SDK、2份Office worker、9份历史解析worker、141份LSP、4份native、18份TencentDB和3份Magpie资源的集合/SHA全部相同；图标、第三方许可、实际存在的sharp notice和JSONC/TOML/YAML运行时版本也已核对。根AGENT/AGENTS不在包中。

使用已安装`C:\Program Files\7-Zip\7z.exe`只读核对实际NSIS应用载荷；工具SHA-256=`e2ca3ec168ae9c0b4115cd4fe220145ea9b2dc4b6fc79d765e91f415b34d00de`，同目录`7z.dll` SHA-256=`882063948d675ee41b5ae68db3e84879350ec81cf88d15b9babf2fa08e332863`。外层20项全部检查路径、链接、重复及数量；唯一选中载荷`$PLUGINSDIR/app-64.7z`为373,945,884字节，满足Copy、Packed Size=Size、Solid=-及总预算，仅读取/提取该有界载荷。内层1,109项继续严格检查路径与展开大小，全部836个`resources`文件（含ASAR、583个解包文件及extraResources）的集合、大小和SHA与`win-unpacked`逐项相同，最终`installerPayload.status=verified`。19个其他非资源安装组件没有解包，没有运行安装器或验收安装动画；本次不宣称安装器中每个非资源组件均做了内容验证。

首轮审计session16548退出0，但旧检查器要求所有外层安装组件都提供Size，7-Zip对19个Deflate安装组件返回空Size，故NSIS状态仅为unverified，不能把那一轮记作载荷通过。原收据保留于`.impeccable/review/v138-image-protocol-artifacts-unverified-nsis.json`，SHA-256=`9df1434e6639cd4efaf989d10c41ec56169dd9d8346e70506dc9ba3dce426701`。随后仅修订忽略的审计脚本以选择提取明确有界的应用载荷及如有的外层resources，保留全条目路径、链接、重复、数量及内层预算，增加选中项存储方式和提取集合/大小检查；产品和发布物未改。最终轮次完成全部资源比对，审计临时目录与所属进程已清理。

安装器FileVersion/ProductVersion独立复核均为1.3.8，Authenticode为NotSigned，符合现有未配置签名证书的分发设置。随包文档在正式打包前冻结，包后证据放在本节和忽略的收据中，避免安装包SHA自引用。未运行安装器、安装/升级/卸载、真实付费供应商或完整Office/隔离环境矩阵；没有提交、推送、执行SQL或发布。现有3项moderate依赖公告和文档所列边界保留。同版本1.3.8重建不会触发既有1.3.8客户端的版本更新，需要用户手动运行本轮新安装器。

## 101. 2026-11-28 / 1.3.8 生图默认路由回归紧急修复

用户最新日志为`MingshenHarness-1.3.8-logs-2026-11-28T14-40-13-531Z.json`，5,759,936字节，SHA-256=`b9e35c1b9fb1a6890ce1a9d3219e1b569b5967db9d804524b3677bea9b48003f`；用户补充退回旧版后全部生图成功。上一轮确实引入兼容回归：旧版即使供应商声明Chat/Responses也始终向Images端点请求，而新默认和旧配置缺字段被改为跟随供应商。`loadWorkspace`还会立即提交归一后的设置，使自动补入的`provider`已经落盘，因此只修改缺字段默认不能修复已使用上一包的用户。最新日志39条`image.generate`错误中，36条Responses、2条Chat、1条Images，均在HTTP非2xx处失败；不能把本轮失败归因于图片解析，也不能据脱敏日志认定唯一Images400必定是尺寸错误。

已实施：shared导出统一`resolveImageStudioApiProtocol(selection, providerProtocol?)`，新工作区、缺字段及弃用`provider`值全部归一为Images；显式Images、Chat、Responses原样保留，不改变普通聊天供应商配置。UI移除跟随供应商项，仍显示实际请求地址。标准Images恢复旧`n`、`size`（包括`auto`）、`quality`（包括`auto`）及透明字段，默认返回格式省略；显式基础请求仍只保留必要字段。Responses仅在明确选择后使用，工具自动尺寸/质量仍省略。图片模型连接测试恢复旧`/images/generations`和`model/prompt/n:1/size:1024x1024`，600秒预算保留，不读取工作台接口覆盖。无自动换接口、模型、参数或重复收费请求。

新增回归使用真实旧对象，以及Chat/Responses供应商只接受Images的网关，覆盖保存后重开、原正负提示词和multipart参考图；既有显式协议测试断言真实请求端点和body，避免宽容解析器掩盖错误路由。最终源码检查：完整Vitest3,574通过、16跳过、0失败（258通过文件/3整文件跳过，392.71秒）；生图定向6文件225/225；根Node/Magpie20文件165/165（53.40秒）；两套TypeScript、Biome630文件和生产构建main203/renderer2389/preload3通过。完整报告`.impeccable/review/v138-image-hotfix-full-vitest-20261128.json`，SHA-256=`4aa54e2509b1b81a9bc80545f8337d13840cef2683dc37efddb29fe36778aae6`；根Node报告`.impeccable/review/v138-image-hotfix-root-node.tap`，SHA-256=`5f072212d30b315a4df7e9a825d892dcd87d28bf72df2c35e6c12fd3ffd0680f`。生产审计仍退出1、3 moderate、0 high/critical；依赖未改。源码及包后Electron专项、资源预检、重打包和最终载荷核验结果见下文，不把旧安装器或旧SHA当作本轮结果。

源码Electron专项session25279最终自然退出0：10/10组、16次严格本机网关请求、8截图/8几何、0 CDP异常与夹具错误；四种缺字段/已保存`provider`与Chat/Responses供应商组合均先让应用正常退出，再改隔离SQLite原始配置并重启。结果`.impeccable/review/v138-image-protocol-1795879028572/result.json`，SHA-256=`b88473306b7ca324c114e8ad702fb748e3c5f675aaa5146f41f27c3ff185162a`；脚本SHA-256=`6f00f558dc79dda450a2bd47dcf5b2f11eaac0c814b4464abcd9c7446ee09ccb`，fixture SHA-256=`a59458696c31ea02c1854dc44333870e3187e92723aafb745f61126c170143c5`。首次失败为multipart换行断言及Inspector连接妨碍夹具退出，修复仅涉及验证脚本，保留失败证据，未改产品或放宽时限。专项最终隔离Electron与临时目录已清理；没有用强制退出代替正常退出。根任务人工查看简约中文1040和光轨英文680代表图，相关控件可读无新增重叠，不声称逐张人工审阅或全部DPI认证。合成旧库不是实际安装升级，本机模拟供应商不证明真实付费网关兼容。官方`.\package-win.cmd --check` session46635退出0：13,891项资源、生产依赖闭包及1.3.8版本通过；后续正式打包与包后核验见下文。

### 正式重建与包后专项

随包文档在本轮资源预检后定稿，静态核对68份Markdown、390个本地链接无缺失，外部链接及页内锚点未逐项验证。冻结证据`.impeccable/review/v138-image-hotfix-source-freeze.json`共15,006项、3,682,704字节，SHA-256=`c7609ca5a14944a8820efe2fbfb23ed953908ef754113025e40682d75256c3b1`；审计脚本`.impeccable/review/v138-artifact-audit.cjs`的固定SHA-256为`4c2a58f4ad23aba2be01d897e4d65ef1e110b418aab27ec8eb878c2ffb2f8ce5`，证据前缀使用`v138-image-hotfix`，不覆盖第100节旧收据。根AGENT/AGENTS不随包且不属于冻结集合，包后记录继续追加本节，不回写随包文档造成哈希自引用。

官方`.\package-win.cmd` session52668完成Electron/原子图标/8帧动画/原生运行时、生产重建及13,891资源预检后，在`d3dcompiler_47.dll`暂存处经六次有限尝试、流式与Windows原生复制回退仍EPERM，退出1，诊断缓存`windows-1.3.8-2iluFh`保留。随后按既有仓库流程使用已安装的`D:\NodeJs\node.exe scripts/package-windows.cjs`续跑，session28078退出0；该命令保留运行时与逐文件SHA验证、node-pty官方预编译和其他原生依赖准备、builder复制兼容、afterPack、NSIS、ZIP及复制输出。前置构建和预检已经完成，不能把本轮记作官方CMD一次完整通过。未改ACL、关闭防护、删除DLL、修改官方运行时或跳过哈希检查，也未据此判断系统底层根因。

本轮成功缓存为`C:\Users\ASUS\AppData\Local\MingshenHarness\BuildCache\windows-1.3.8-WenR2J`，发布目录`apps/desktop/release-artifacts/`已生成下列新文件；下表由根任务独立重算，不沿用第100节同名旧包：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.8-x64.exe` | 374,672,382 | `9cc0a9db04712c07e15b49048f5d04e7e05efffb7c346f08ea4270e90d78fd77` |
| `MingshenHarness-1.3.8-x64.exe.blockmap` | 389,681 | `eabcdc2dafe5f57f75699c00de905f55112b8e7c2a3b95d422a2c2a254fc9ca7` |
| `MingshenHarness-1.3.8-x64.zip` | 374,629,098 | `e58e6b2a6694fd579c75bb4911014c1c35d6d3c827a8d76d3da5b1f5798f6f5a` |
| `MingshenHarness-1.3.8-x64.zip.sha256` | 96 | `43e30d1d19eae40280248a923ffa3f572695efc2d4cd33dc75077aba899a57f9` |
| `MingshenHarness-1.3.8-x64.zip.json` | 216 | `b5d9883bbaf49cfa460fe6b22e5068378335589dec6e5758e89d9033b9b1c5a5` |

安装器的FileVersion/ProductVersion均为1.3.8，Authenticode为NotSigned，符合现有未配置签名证书的分发设置。根任务独立核对旁置JSON中的版本、ZIP大小与SHA和上述实测值相同；缓存、ZIP、NSIS与冻结集合的最终核验见本节末段，不仅凭构建退出0代替载荷核对。

包后生图专项session87911最终自然退出0：实际运行本轮缓存的`output/win-unpacked/MingshenHarness.exe`，核实`app.isPackaged=true`、实际EXE路径、ASAR存在、Electron45.2.1/browser及隔离profile。相同冻结脚本10/10组、16请求、8截图/8几何、四组旧库正常退出后写库再重启全部通过，0异常与夹具错误。结果`.impeccable/review/v138-image-protocol-1795880058430/result.json`，SHA-256=`b55b47ee4ae02448b369ded9d60666e12e1411f7a5d04689cb692c5865041519`；脚本和fixture的SHA与源码专项相同。根任务另读取结果并重算报告/脚本SHA，人工查看包后简约中文1040和光轨英文680两张代表图，新增协议控件可读无新增重叠；不声称逐张人工审阅。专属Electron与Node进程和临时profile已清理，未调用真实付费供应商或执行安装器。

### 最终载荷核验与交付边界

独立产物审计session80929自然退出0，`.impeccable/review/v138-image-hotfix-artifacts.json`为最终收据，SHA-256=`e4ac2c37dd6defc34c0dafe63945f5e8babcd0fc5a63246ba38943930ff7ecd2`。根任务另读取完整收据，并独立重算收据、冻结清单及审计脚本SHA，均与上述固定值相同。审计前后重新枚举15,006个冻结输入，集合、大小和SHA全部未变；包后未改产品或随包文档。发布目录五项正式文件与本轮成功缓存逐项一致；ZIP仅含同名EXE，解压流SHA与独立安装器一致，SHA文本和JSON的版本、文件名、格式、大小与SHA均匹配。blockmap只独立证实与构建缓存字节相同，未复核其算法语义。独立Magpie ZIP仍为2,512字节，SHA-256=`783aeef4ece3d0fafc6b9d09e5aab9120e00c174c602e648645c84c2d95ca43c`，三项内容与源码一致。

ASAR为250,463,570字节，SHA-256=`2f6ea9184dffa775409442d71f016039eec50c056064d30d10fa51293289f611`，29,978条、113个编译文件和13,842份提示词的集合与SHA全部匹配，583个解包成员全部存在；main SHA-256=`604d115d0c23b4c0dcd49dcfef7cd07b4b0eb383b3ba5456916868fcf13981ec`。额外资源63份文档、7份SDK、2份文档worker、9份历史worker、141份LSP、4份native、18份TencentDB与3份Magpie的集合/SHA均相同；图标、第三方许可及运行时解析依赖也已核对。

使用既有已核对SHA的`C:\Program Files\7-Zip\7z.exe`只读核对NSIS载荷，外层20项、内层1,109项保留路径、链接、重复、数量与展开预算检查，全部836个应用资源与`win-unpacked`的集合、大小及SHA一致，最终`installerPayload.status=verified`。19个外层非资源安装组件未解包，不声称安装器所有组件均已内容验收；未执行安装器或验收安装动画。审计7z进程和临时目录已退出/清理，native独占释放。

本轮保留1.3.8、schema11及协议修订`2026-11-04.3`，未修改实际用户数据库、供应商、会话、工作目录或原子图标。README、双语手册/更新日志、Release与Validation已同步，根交接在包后补齐真实证据。同版本不会触发既有1.3.8客户端的自动版本更新，需手动运行本轮新安装器。没有安装/升级/卸载、真实付费请求、SQL、提交、推送、上传或线上发布；16个环境跳过不计作通过，既有3项moderate依赖公告及Office/原生隔离/Docker等未覆盖矩阵保持如实记录。

## 102. 2026-11-29 / 1.3.8 生图白名单及本地导入兼容修复

本轮按用户三张现场截图修复：CodexPlusPlus/Qoder模型来源误判为不支持、多来源历史扫描被单文件或大型来源拖垮，以及Images网关严格参数白名单返回`Unsupported image request`。供应商截图说明Images端点本身可用，不据此改变第101节恢复的默认路由。版本保持1.3.8、schema11和协议修订`2026-11-04.3`；保留全部已有工作树修改和用户数据。附件仅作为故障证据，不将个人配置、数据库、会话或真实凭据加入源码和夹具。

### 实现与兼容边界

- 生图新增可手动选择的`compatible`白名单模式，仅适用Images。请求字段仅`model/prompt/n/size`和参考图，不发送质量、透明背景、返回格式或扩展字段；旧标准/基础模式及默认Images行为保留。尺寸限定`auto`、`1024x1024`、`1536x1024`、`1:1`、`16:9`、`1K`、`2K`、`4K`，每次1至4张。用户切入时若原张数超过4会明确提示调整；后端非法张数或尺寸在出网前拒绝。没有参考图走`/images/generations`，有参考图走multipart`/images/edits`，最多3图且保留顺序和字节。
- 失败记录仅在同供应商/模型的Images标准或基础请求遇到指定400/422错误时提供手动启用入口，不自动切换接口、删参重发或替换模型。错误提示区分白名单拒绝、参数错误及端点不存在；尺寸警告依据实际发送的明确像素，auto/比例/K值不虚报像素不符。兼容模式不因未发送的透明设置误报。正负提示词继续分别保存在素材元数据中，负面内容只以文字拼入prompt，无`negative_prompt`字段。诊断记录实际模式和传输尺寸/格式，不复制提示词或密钥。
- CodexPlusPlus仅将无凭据、查询或片段的HTTP(S)纯origin按其上游pureApi规则补`/v1`；无法可靠映射的显式模型列表保留为待补连候选，不复制源密钥。Qoder支持明确声明的OpenAI/Anthropic/Responses模型列表；缺少可可靠映射的连接信息时需用户补地址、协议和密钥，不猜测认证方式。明确空列表、未知格式和候选校验失败分别显示。
- 历史worker将既有256MiB读取、20,000目录项、500会话、30,000消息及64MiB输出总预算按尚待处理来源分配，未用额度供后续来源使用。多来源单项额度可能低于总预算，可单独选择来源或缩小目录。Qoder单个会话/元数据失败不丢弃前后有效会话；Codex/Claude/Qoder超过500候选时保留有界部分。部分结果为`found`加警告，不代表完整历史；Codex扫描不完整时逐会话提示未读文件可能有较新版本，发现的重复ID仍整组跳过。
- safe-io仅在调用者显式提供跳过回调时返回可安全枚举的部分结果；默认仍严格拒绝。32MiB文本、128MiB数据库、链接/硬链接、稳定身份、活动WAL/journal和只读边界保留。DeepSeek枚举不完整时不导入可能过期的版本；OpenCode超大库或活动日志仍拒绝，并提示关闭来源软件或手动选择官方export JSON，不自动退回旧JSON。现场仍在写入或超出容量的数据库不能据此宣称已修复为可直接导入。

### 本轮源码验证

所有Vitest、原生/Office、Electron、构建和打包串行；未调用真实付费模型。界面按既有布局和Impeccable窄范围harden流程完成，未重新设计主题；组件detect退出0、无finding，不以此替代真实截图。

| 检查 | 实际结果与证据 |
| --- | --- |
| 生图及模型定向 | session7053退出0；10文件、312通过、1条件跳过、0失败，11.35秒。`.impeccable/review/v138-whitelist-model-focused.json`。 |
| 历史定向 | 即时退出0；9文件111/111，6.78秒。`.impeccable/review/v138-whitelist-history-focused.json`。 |
| 完整Vitest | session68898退出0；261文件中258含通过断言、3整文件环境跳过；3,622通过、16跳过、0失败，471.28秒。`.impeccable/review/v138-whitelist-import-full-vitest-20261129.json`，SHA-256=`5c5af0ab254389b001ba6d875d4001b2d699cddb6f7c185dca0f691db7dbde1d`。 |
| 根Node/Magpie | session96114退出0；20文件165/165，70.523秒。`.impeccable/review/v138-whitelist-import-root-node.tap`，SHA-256=`dc61f3909910f4058e91f1d8ca7fb078d4e35c7a2d6a923ce72995a66b141dd5`。 |
| 类型/Lint/构建 | 两套TypeScript退出0；Biome修正四份新增测试纯格式后630文件退出0；`pnpm build`即时退出0，墙钟3.858秒，main203/renderer2389模块及3份preload输出。 |
| 生图源码Electron | session63229自然退出0，13/13组、23次本机模拟请求、16截图/16几何、0异常/夹具错误；严格字段、手动400恢复、参考图、三协议及四组合成旧配置重开均通过。`.impeccable/review/v138-image-protocol-1795884391427/result.json`，SHA-256=`30d108cbd9a1d59534e33130e6f600a4ae170092cb0045689735ca310bba9a84`。 |
| 模型源码Electron | session31774自然退出0，17/17组、3次本机网关请求、14截图/14几何、0异常/夹具错误；含CPP纯origin/Qoder手动补连真实IPC及界面导入、源文件不变和SQLite完整性。`.impeccable/review/v138-local-model-1795884683527/result.json`，SHA-256=`f103aa5aeb6290c239ff4ea10fc1bc888aaf6199f33598d63dfbc079896aa28a`。 |

完整回归中的LibreOffice隔离渲染7,211毫秒、源文件未变，Unicode PowerShell用例3,770毫秒通过。16个跳过不计作现场通过，包括文档隔离、原生持久命令及Docker整文件环境；不替代Microsoft Office COM或完整系统矩阵。根任务已人工查看源码兼容模式简约中文1040、光轨英文680及模型补连1440三张代表截图，可读且无新增重叠；未逐张人工检查、未认证全部DPI或无障碍。其余源码专项、正式包及最终核验在下面追加；第101节旧SHA和安装器不能代表本轮。

历史源码Electron完整重跑session46364自然退出0：8/8组、5次本机模拟续聊、13截图/13几何、0异常及夹具错误，实际Electron退出且隔离SQLite完整性及外键检查通过。报告`.impeccable/review/v138-history-import-1795885663266/result.json`，SHA-256=`54a5f16ee50188912baa6ea907adecf42152ddf9f1812c82440bd0aa20ffb399`；脚本SHA-256=`59ff2c47e8c8973accd9ecba53c6e28e11ce47eacd3814a91d85f22e6932866f`。根任务人工查看本轮1440宽简约中文代表图，未见新增控件重叠。清理收据`cleanup.json`如实记录`retained/EBUSY`，只保留被常驻软件占用的独属临时目录，没有强删或关闭其他程序。

此前session13664虽8组断言、Electron及SQLite检查均通过，但Node在递归清理时被常驻软件向隔离home写入的文件阻塞，约13分钟后由根任务校验PID/完整命令及无子进程后仅停止该owned Node，实际退出1，不能记作整轮通过；旧报告`.impeccable/review/v138-history-import-1795884879141/result.json`保留，SHA-256=`fc343736027aaf7ef6ab745716b185342169dbede42957ceb3e1f60dd265a429`。随后仅修改history验证脚本的清理为零递归重试、可预期占用时留目录和独立清理收据，产品、功能断言及原超时不变，完整重跑得到上述最终结果。

生产依赖审计`pnpm audit --prod --json`实际退出1，3 moderate、0 high/critical，330普通及53可选共383生产依赖；没有更改依赖或忽略公告，不能记作通过。报告`.impeccable/review/v138-whitelist-import-audit.json`，SHA-256=`aeeb491d9a787af1443a5df7cc5eaca142dd609ff1b581e7bd783ff0b8bbdbcc`。官方`package-win.cmd --check` session38837退出0，核对13,891项资源、生产依赖闭包及1.3.8版本；预检不等于正式包、安装或升级验收。

### 正式重建与包后专项

随包文档在正式重建前定稿冻结，68份Markdown的393个本地链接无缺失，外部链接及页内锚点未逐项验证；根`git diff --check`退出0。源冻结session73809退出0，`.impeccable/review/v138-whitelist-import-compat-source-freeze.json`共15,006项、3,682,707字节，SHA-256=`dd81167d9761f177cbd1dc40467f37dfd9e9f2af23e1b94d2e095a1769bd7cf7`。审计脚本仍为20,803字节、SHA-256=`4c2a58f4ad23aba2be01d897e4d65ef1e110b418aab27ec8eb878c2ffb2f8ce5`。根AGENT/AGENTS不随包且不属于冻结集合，包后证据仅写本节及忽略的收据，不回写随包文档形成SHA自引用。

官方`.\package-win.cmd` session12314本轮直接退出0，完成Electron45.2.1、原子ICO及8帧安装动画、原生运行时、生产重建、13,891资源预检、官方node-pty预编译校验、其他原生依赖准备、afterPack、NSIS及更新ZIP。成功缓存为`C:\Users\ASUS\AppData\Local\MingshenHarness\BuildCache\windows-1.3.8-D4GmjT`；本轮未出现需续跑的DLL复制EPERM，没有改ACL、防护、依赖、官方运行时或哈希校验。既有缺失sharp平台包README提示不当作失败或虚构该文件；实际存在的许可及资源由最终审计核对。

实际发布目录`apps/desktop/release-artifacts/`文件如下，根任务已独立重算大小与SHA，不沿用第101节值：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.8-x64.exe` | 374,681,586 | `6ba7ebc8f210507cadfddbfe16158084eef9954bf5acdc69626af42eaf046739` |
| `MingshenHarness-1.3.8-x64.exe.blockmap` | 389,673 | `0a7dec06e6ec1f2305c3cd124a598d5cc514b421d6ee0b6256e467d375b80146` |
| `MingshenHarness-1.3.8-x64.zip` | 374,638,788 | `e83fe518cb5b78a818b3d29e1ac6c868dbc712173ada8ae42807f2fa9c60f2e4` |
| `MingshenHarness-1.3.8-x64.zip.sha256` | 96 | `9ac4446a28a59ad56f1e82b2a4ea59054044c1d8359ebfe21af91c43a9dbad2b` |
| `MingshenHarness-1.3.8-x64.zip.json` | 216 | `10cbb9e70d67026f74114b4e93225789b1778f808d5328b60edef68d361c81a1` |

安装器FileVersion和ProductVersion均为1.3.8，Authenticode为NotSigned，符合未配置签名证书的分发设置。旁置JSON的版本、文件名、ZIP大小及SHA与实测值相同。同版本重建需手动运行新安装器，不会触发既有1.3.8客户端的版本更新。

三项包后专项串行运行实际缓存中的`output/win-unpacked/MingshenHarness.exe`，核实真实`app.isPackaged`、指定EXE、隔离userData及ASAR；模型专项还验证ASAR内YAML依赖及包外历史worker，不是实验EXE代替正式包。

| 专项 | 实际结果与证据 |
| --- | --- |
| 生图 | session91859自然退出0，13/13组、23次本机请求、16截图/16几何、4组旧配置重开、0异常及夹具错误；`.impeccable/review/v138-image-protocol-1795886432197/result.json`，SHA-256=`5c4a4abeeae188f8b0958c1e49e9fc6c23cbdba0fc5fe20ecb48ee9d31ac8c36`。 |
| 本地模型 | session5267自然退出0，6/6组、0上游请求、1截图/1几何、0异常及夹具错误，隔离SQLite完整性通过；`.impeccable/review/v138-local-model-1795886498099/result.json`，SHA-256=`fbedb80804127846da230082e31c050dc4d0f0ee8ec51b173a830a4d6370cacb`。 |
| 历史导入 | session24263自然退出0，9/9组、5次本机续聊、13截图/13几何、0异常及夹具错误，实际包身份、源文件不变及隔离SQLite完整性通过；`.impeccable/review/v138-history-import-1795886549576/result.json`，SHA-256=`10aa7fdfe618e6c57a3559def67eb7a9506288d238586ce021e6eddd37f3f615`。 |

根任务人工查看本轮包后生图简约中文1040、光轨英文680、模型补连1440及历史1440四张代表图，未见新增控件重叠；不声称逐张人工检查或全部DPI/无障碍认证。生图脚本SHA-256=`3a4e509010304ea031cdf1f6530b4db9c89554f3929a10f7e587ce130fe1e464`、fixture=`1575e12221a1af77e82b15aa23b3b787388f23a9bd8f421553c43c7301d86633`；模型脚本=`4e0dcc06cd2944dad6a3f3c049f3b545895899ea19d16bbbcf7604f18df32c75`，history脚本与源码最终轮相同，未在打包后修改冻结输入。

包后生图首轮session44779在13组、23请求完成后同样卡在常驻软件占用的临时文件清理；确认owned Node完整命令、父PID及无子进程后仅停止该runner，实际退出1，不计作完整通过。首轮报告`.impeccable/review/v138-image-protocol-1795886192127/result.json`保留，SHA-256=`37c3d0c34ed2e90ad61f10b35e726ded4d86d4e72109ddeaaae533299552fa47`。为保留源码冻结，随后使用忽略目录中的`.impeccable/review/v138-smoke-cleanup-preload.cjs`，SHA-256=`021df02131c17103015289882130ab6f4e0d3444d8d15cad04425d713c19a9ce`，仅为两个指定runner的临时根目录最终删除设零重试、遇可预期占用写`retained`收据；未传入产品进程，未改变功能断言、超时或冻结源码。重跑生图及模型得到上表结果，独立清理收据`v138-whitelist-packaged-image-cleanup.json`、`v138-whitelist-packaged-model-cleanup.json`均为`retained/EBUSY`。history使用冻结脚本自带的有界清理，报告目录`cleanup.json`同为`retained/EBUSY`。没有关闭常驻软件、强删占用文件或把这些目录宣称为已清理。

### 最终载荷核验与边界

产物审计session2882自然退出0，`.impeccable/review/v138-whitelist-import-compat-artifacts.json`为4,243字节，SHA-256=`35a5f87e0c2739843d94d4b8120ea2deec29d951b1cbba22ae0aa42fc8304103`。审计前后15,006项冻结输入的集合、大小及SHA均相同；忽略的清理启动器不在产品与冻结集合。发布目录五项正式文件与缓存逐项一致，ZIP仅含同名EXE且解压流SHA与独立安装器一致；严格SHA文本和JSON均匹配。blockmap仅证实与缓存字节相同，未独立核验算法语义。独立Magpie ZIP仍为2,512字节、SHA-256=`783aeef4ece3d0fafc6b9d09e5aab9120e00c174c602e648645c84c2d95ca43c`，三项内容与源码相同。

ASAR为250,475,826字节，SHA-256=`5b48600a6f52cc76c6de74022aa5b69de7daea5c4101a17d9503c43a1e24468f`；29,978条中113个编译文件、13,842份提示词的集合/SHA匹配，583个解包成员全部存在。主进程SHA-256=`ed9548262432ca5a9ded5eef966ca257d56c07a9e7dc424bd42884fae7b69395`。额外资源63份文档、7份SDK、2份文档worker、9份历史worker、141份LSP、4份native、18份TencentDB及3份Magpie的集合和SHA逐项相同；图标、第三方许可和JSONC/TOML/YAML运行时也已核对。

使用已安装且SHA已固定的7-Zip只读核对NSIS应用载荷，保留外层20项、内层1,109项的路径、链接、重复、数量与展开预算检查；836个应用资源的集合、大小及SHA与`win-unpacked`全部一致，最终`installerPayload.status=verified`。19个外层非资源安装组件没有解包，不宣称安装器每个组件均已内容验收。审计7z及专项所属进程退出，审计临时目录清理；未运行安装器或验收安装动画。

本轮保留1.3.8、schema11、协议修订`2026-11-04.3`及原子图标，未修改实际用户配置、数据库、会话或工作目录；文档与Release草案已同步。没有安装/升级/卸载、真实付费供应商请求、SQL、提交、推送、上传或线上发布；16个环境跳过、3项moderate依赖公告及全部未覆盖的Office/原生隔离/Docker矩阵仍如实保留。活动日志、超限数据库和无法可靠映射的第三方连接继续按界面提示人工处理，不承诺支持所有上游版本。

## 103. 2026-11-29 / 1.3.8 历史导入继续修复

用户最新截图仍显示Zcode、Codex和OpenCode错误且0条。本轮继续查阅固定官方存储源码及社区WorkBuddy资料，并只读诊断本机来源；参考链接及第三方格式边界见[本地历史导入说明](docs/LOCAL_HISTORY_IMPORT.md)。保留全部已有修改和未跟踪源码；版本、schema、协议修订和原子图标不变，未修改本轮以外的生图产品逻辑。

### 原因、实现与边界

- Zcode和OpenCode实际主库已超过旧128MiB读取门槛；新增受限临时快照，将稳定的主库/WAL复制到本轮私有目录，只查询副本，不连接、checkpoint或写入原库/SHM。复制前后及关联索引间复核来源身份和变化；非空rollback journal、变化或无法稳定复制仍拒绝，不退回可能过时的索引。
- 联合扫描曾把已清理的副本继续计入4GiB累计占用，两来源主库/WAL合计超过该额度，导致OpenCode单扫成功、联合仍0。现以4GiB本轮未清理副本预留空间和8GiB逻辑累计复制尝试额度分别计量；确认删除才归还占用，失败复制及WAL重试仍消耗按文件大小预留的累计额度，每来源最多64次尝试。WAL重试直接unlink，仅忽略ENOENT，删除失败不提前返还。嵌套finally确保数据库close异常仍尝试清理。
- WorkBuddy、Codex和Claude Code使用有界完整行读取，源JSONL最多4GiB，单行默认4MiB、每文件100,000行、每来源500,000行；普通全文仍32MiB。Codex/Claude单文件本次最多读前32MiB；压缩输入、展开输出及行数也计入相应额度。候选近期修改优先；Codex同名未压缩/压缩文件优先plain，其他同ID只合并可确认内容与归档一致的副本，冲突拒绝。回退与分支状态不完整时明确警告，不承诺完整恢复。
- OpenCode兼容部分旧SQLite的created_at/revert_message_id、旧storage JSON及官方export；新版表存在时不导入旧表，不把权威DB失败自动降级为可能陈旧的JSON。长会话达消息/输出预算时保留可识别前段并标记需核对。WorkBuddy/Zcode索引验证和删除状态保护保留，schema查询受列数与SQL大小限制。
- 单轮总读取256MiB、20,000目录项、500会话、30,000消息、64MiB输出；读取额度动态使用并尽量给每个后续来源预留16MiB，会话/消息/输出仍分配。数据库行JSON计入读取额度，不能作为实际SQLite物理I/O计数。快照占用不是整机磁盘、查询临时文件或崩溃残留的硬限。
- 需核对候选默认不选，全选也不自动勾选，用户可逐条确认；确认框显示手选数量。来源卡增加单独重扫，沿用所选路径、保留筛选，新结果替换旧预览而非续扫。空筛选可清除。错误码提示区分路径/链接/容量、源变化、回滚日志、磁盘和格式问题，双语警告同步。
- 宿主仍使用60秒扫描终止预算和V8老生代256MiB；native SQLite/系统I/O可能延迟terminate，不能称为严格硬截止或整进程内存上限。慢盘复制大库可能超时，需单扫/缩小范围。结束/取消后终止worker再有界清理；失败记录固定警告，可能保留本机临时副本，不承诺OS级隔离。

真实八源联合只读诊断正常结束，全部found，临时目录removed；没有导入、输出正文/标题/私人路径或将真实来源制作测试夹具。仅计数与固定类别的证据为`.impeccable/review/v138-history-recovery-local-scan-budget-fixed.json`。它仍含预算及部分读取警告，不能解释为完整读取或所有版本兼容；单源OpenCode此前可发现更多会话，也不是联合扫描完整性的证明。

### 验证与交付记录

本轮根Node/Magpie165/165通过、0跳过/失败，64.6038115秒，证据`.impeccable/review/v138-history-recovery-root-node.tap`。最新19文件定向session72358退出0，281通过、1条件跳过，19.11秒；`.impeccable/review/v138-history-recovery-final-focused-2.json`。两套TypeScript退出0；Biome630文件退出0。WAL重试清理补丁后完整串行Vitest session11662退出0，261文件中258通过、3整文件环境跳过，3,675通过、18跳过、0失败，516.91秒；报告`.impeccable/review/v138-history-recovery-full-vitest.json`，SHA-256=`59555ba8978c0b907169681756892fb2b25a87a69e82acb31a4888fb93577bc8`。其中LibreOffice隔离渲染11,448.5371毫秒、UnicodePowerShell1,826.2503毫秒通过；18跳过不计通过，含链接条件、Office COM、联网/MCP、文档隔离、native/Docker现场等。生产构建退出0（main203、renderer2389及3份preload）；官方CMD --check session36051退出0，13,891项资源、生产依赖闭包及1.3.8核对通过。

源码Electron专项最终session61296退出0，13/13组、5次本机模拟续聊、14截图/14几何、0异常/夹具错误；报告`.impeccable/review/v138-history-import-1795920636789/result.json`，SHA-256=`c0588b9f89fd15ab22cd4aed402f01692a59295f01c3f71355abcd3e274d93ce`；脚本SHA-256=`31bc8088014b1dd82640ed7e221e8136628e6687fedd5a9895c8fd226810b431`。覆盖八源大文件、稳定WAL与源hash不变、>128MiB Zcode库、压缩兄弟、单来源重扫保留筛选、实际导入/重复/副本、同目录归组和续聊；历史工具不运行，Electron退出后隔离SQLite integrity和foreign-key通过。选择器临时返回合成路径，验证UI/IPC而非人工操作Windows原生对话框。根任务人工查看1440结果及单扫两张代表图，未见新增重叠，不是逐张或全DPI认证。

源码专项首轮session69343在前6组通过后因脚本期望WorkBuddy而既有UI名为Workbuddy失败；只修正脚本名称断言并完整重跑，产品、功能断言和超时不变。失败报告`.impeccable/review/v138-history-import-1795920538217/failure.json`保留。两轮清理均记录retained/EBUSY，仅留下被常驻软件占用的owned临时目录，未强删、未关闭其他程序；不得写作全部临时文件已移除。正式包和包后核验完成后在本节继续追加。

期间定向19文件首次有一条新增合成测试因纯a长串被既有编码过滤器过滤而失败，改用普通合成句子后OpenCode23/23及上述19文件通过；未放宽产品过滤。早期类型/格式修正仅涉及测试声明和映射格式，保留失败证据。根目录及docs下72份Markdown的368个本地文件链接无缺失，仅检查文件存在性，不含锚点、外部网页及全部上游Skill资源。生产依赖未变，第102节既有3项moderate公告未消除；不据此记审计通过。

### 冻结与正式重建

随包文档最终定稿后根/docs链接检查为72份Markdown、369个本地文件链接无缺失，外部网页、锚点和全部Skill引用不在此统计范围；`git -c core.autocrlf=false diff --check`退出0。源码冻结session92506退出0：`.impeccable/review/v138-history-recovery-source-freeze.json`为3,682,707字节、15,006项，SHA-256=`461085ab9229abf14608137b127a0883d6b79a5e5d9605d28a31ed908f5f9ea2`。审计脚本仍为SHA-256=`4c2a58f4ad23aba2be01d897e4d65ef1e110b418aab27ec8eb878c2ffb2f8ce5`。AGENT/AGENTS不随包，也不属于冻结集合；后续包后证据只写本节及忽略目录，避免修改随包文档形成SHA自引用。

官方`package-win.cmd` session10175完成Electron45.2.1、原子ICO及8帧动画、原生运行时、生产重建和13,891资源预检后，暂存`d3dcompiler_47.dll`六次有限尝试及流/原生回退仍EPERM，退出1；失败缓存`windows-1.3.8-a0fsdy`保留。随后按既有流程使用已安装`D:\NodeJs\node.exe scripts/package-windows.cjs`续跑session31904，重新创建受限缓存`windows-1.3.8-xGyJiE`，保留逐文件SHA、node-pty官方预编译及其余原生依赖准备、builder复制兼容、afterPack和NSIS/ZIP链路，最终退出0，生成并复制发布目录文件。没有修改ACL、关闭防护、编辑依赖或官方二进制，也未跳过哈希。不能把续跑成功记作官方CMD一次完整通过。

### 本轮产物、包后运行与载荷核验

根任务独立重算`apps/desktop/release-artifacts/`的本轮实际文件，未沿用第102节同名旧包：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.8-x64.exe` | 374,702,924 | `90ec43769f64e39040851b847b1a051315aa410d7b8708c9fbdd57f46ef5b5e0` |
| `MingshenHarness-1.3.8-x64.exe.blockmap` | 389,782 | `e2f2cff4e9f66114c3ec85dc3e33ddbbf02a83646db76769aec016d58e1af313` |
| `MingshenHarness-1.3.8-x64.zip` | 374,659,764 | `c1938d50d137f26632a1d357ba95fcabe35ff34cfb34c8edfb88d5bc85c160ee` |
| `MingshenHarness-1.3.8-x64.zip.sha256` | 96 | `30a4099e9e74f60b63f130392af12b3b325ccd8e0beda1a4fa4ada86ce564a07` |
| `MingshenHarness-1.3.8-x64.zip.json` | 216 | `c72aa037f16b773e63c4c9df168f6ca3deac56c4d0fcb6d5f7a5801551c84e27` |

安装器FileVersion和ProductVersion均为1.3.8，Authenticode为NotSigned，符合现有未配置证书的分发设置；没有执行安装器。同版本不会触发既有1.3.8客户端的版本更新，需要手动运行本轮新安装器。

正式包历史Electron session56802自然退出0，13/13组、5次本机模拟续聊、14截图/14几何、0异常/夹具错误；报告`.impeccable/review/v138-history-import-1795921746694/result.json`，SHA-256=`ffa25632bc6417bf3898091f9e6b459af377242dc2d6a56cf0590dff8c47e45a`。实际运行指定成功缓存的`output/win-unpacked/MingshenHarness.exe`，核对isPackaged、EXE路径、ASAR及包外历史worker，使用隔离profile；活动WAL与源hash不变、八来源导入、单独重扫、归组及续聊通过，SQLite integrity和foreign-key通过。>128MiB数据库仅在源码完整轮验证，正式包仍验证稳定WAL；夹具不证明所有上游版本。根任务查看包后单来源重扫1440和光轨英文680两张代表图，未见新增重叠；不声称逐张或全DPI认证。`cleanup.json`记录retained/EBUSY，owned Electron退出，未强删占用文件或关闭其他常驻程序。

最终产物审计session87252退出0，`.impeccable/review/v138-history-recovery-artifacts.json`为4,236字节，SHA-256=`820935143e0b5abb5bfb91f0480b8ae253609912fca053ace9e0bba5a0585177`；根任务另读取完整收据并独立重算收据、冻结清单、审计脚本与包后报告SHA，全部相符。审计前后15,006项冻结输入集合/大小/SHA未变，包后未回写随包文档或源码。五项正式文件与构建缓存逐项相同；ZIP仅含同名EXE，解压流SHA与独立安装器一致，SHA文本及JSON的文件名/版本/大小/哈希全部匹配。blockmap只验证与缓存字节一致，不声称独立验证其算法。Magpie独立ZIP保持2,512字节、SHA-256=`783aeef4ece3d0fafc6b9d09e5aab9120e00c174c602e648645c84c2d95ca43c`，3项内容与源码一致。

ASAR为250,490,600字节，SHA-256=`099009a4c438c8282f6043ae96cadcf9ca62c627e61556cbf3cd2b10de7b6fbb`，29,978条；113个编译文件、13,842份提示词的集合与SHA匹配，583个解包成员存在且集合相同。main SHA-256=`cdcbc5b69ae56f76dc9d5a268e8cf0aa2cb06e853b1c65010703bab423144494`。额外资源63份文档、7份SDK、2份文档worker、9份历史worker、141份LSP、4份native、18份TencentDB及3份Magpie集合/SHA一致；图标、实际存在的第三方许可及JSONC/TOML/YAML解析依赖已核对，没有伪造缺失的app-local sharp README。

只读7-Zip审计保留外层20项/内层1,109项的路径、链接、重复、数量与8GiB展开预算检查；全部836项应用资源与win-unpacked的集合、大小和SHA匹配，installerPayload.status=verified。19个外层非资源安装组件没有解包，不宣称每项安装组件均内容验收；7z审计进程退出、审计临时目录清理。

版本1.3.8、schema11、协议修订`2026-11-04.3`和原子图标保留。没有修改真实用户来源或应用数据库、配置、会话和工作目录，未运行安装/升级/卸载、真实付费模型、SQL、提交、推送、上传或线上发布。18项跳过、3项既有moderate依赖公告和未覆盖系统矩阵保持如实记录；大历史仍可能部分读取，来源变化、损坏、超限和未知格式继续按提示处理，不承诺完整迁移全部上游历史。

## 104. 2026-11-29 / 1.3.8 历史导入10GiB扩容与进度

用户截图显示Zcode旧预算只保留1条、Codex候选与前段读取受限，要求更完整导入、预算10GiB、显示进度，并授权本地正式重打包。保留版本1.3.8、schema11、协议修订`2026-11-04.3`及水青原子图标，保留全部已有修改和未跟踪源码；本轮未改生图逻辑或真实用户数据库。

### 实现与迁移边界

- `shared/history-import.ts`统一10GiB（10,737,418,240字节）、100,000会话、5,000,000消息与带UUID的扫描/导入进度。worker将正文存入新的`resources/history-import/staging.cjs`本地SQLite，main只接收有界摘要，导入按会话流式读取并核对消息序号、数量、字节及SHA，原子提交当前会话。
- 八来源按顺序共享剩余读取和最终正文预算，不再均分旧候选/消息/输出额度。JSONL按有界完整行读取，移除Codex/Claude旧32MiB文件前段门槛；追加Zstd逐帧读取含skippable及跨帧UTF-8，压缩输入/解压输出计预算。普通小JSON及部分官方export仍32MiB，JSONL单行和可见消息各8MiB；并非所有格式无损迁移。
- 同ID不同内容保留为需核对独立候选，可能是撤回旧稿；默认不勾选，用户逐条核对或明确勾选后批量纳入全选，确认框显示数量。可确认内容相同才合并，plain压缩兄弟优先plain。附件二进制、隐藏推理、凭据、原工具/运行/审批状态及未知分支不迁移，不执行历史工具。
- 快照未清理占用和累计复制分别10GiB，原始scratch、消息buffer与最终正文也各有逻辑预算。SQLite索引/journal和并存副本可能使实际临时占用超过10GiB，不宣称物理I/O或磁盘峰值硬限。暂存预览60分钟，导入结束续期60分钟；强制退出可能留孤儿tmp，本版无重启自动回收。
- 扫描15分钟无真实推进watchdog，无固定总扫描时限；字节/中间记录操作及阶段推进刷新。native I/O可能延迟中断，超时目前仍显示普通扫描失败。扫描阶段未知总量显示不定进度及读取/复制/计数，导入显示已处理/总数及已保存数。进度和取消经独立operationId，仅返回发起窗口，新增IPC纳入统一诊断。
- 导入在会话边界可取消，已提交保留，失败/未完成选择可重试；单个超长会话同步事务可能暂时卡界面，不能中途实时取消。一般单项校验错误回滚继续，存储/资源故障停止剩余导入，策略与默认模型每次复核。扫描暂存故障可能只报通用格式/读取错误，但受影响来源记失败并回滚，不伪报成功；其他成功来源可保留。

### 本轮验证与证据

最终适配器定向196/196、服务/UI54/54，均0跳过/失败；报告`v138-history-10gib-adapters-final.json`和`v138-history-10gib-service-ui-final.json`位于`.impeccable/review/`。Node/Web TypeScript退出0，完整Biome631文件退出0，静态UI detector两次[]仅计静态检查。初轮Zstd追加帧两项失败已修产品并新增回归；Codex旧断言按完整回退语义修正，服务可选属性断言修正，最终定向完整重跑，不拼接失败轮作为通过。

完整串行Vitest session88394退出0：262文件中259含通过断言、3整文件环境跳过，3,726通过、16跳过、0失败，510.20秒。报告`.impeccable/review/v138-history-10gib-full-vitest.json`，SHA-256=`95d0e0c2b5bcc1d194e1b0034f51084743ad844864c83d9d3aa99af8ff2e8e0a`。真实LibreOffice隔离渲染9,056.0514ms、源未变；UnicodePowerShell2,018.496ms。16跳过含链接条件、OfficeCOM、联网/MCP、文档隔离、native/Docker，不计现场通过。根Node/Magpie20文件session29026退出0，165/165、0跳过/失败，73.2212145秒；TAP SHA-256=`fadc4d5b28316cfd2ac42debf73d6c7c46369c62c8f935e5ef17227a3d80e662`。依赖未变，旧3moderate公告未消除。

八来源本机只读扫描session12875退出0，约386秒，发现1,739会话/536,441消息，逻辑read7,498,368,517B、copy4,578,202,968B、中间记录操作2,985,314。WorkBuddy14、Zcode365、Codex1,136、Claude1、CommandCode1、DeepSeek145、OpenCode59、Qoder18；全部found仍有review/warnings，不代表所有历史无损或现行。报告`.impeccable/review/v138-history-10gib-local-scan-561fd014-1550-4dda-ba4a-b95ca0c5d709.json`，SHA-256=`869d8d32ab8b10561ebd0799cf431d4f9689802c0f3975745697d08ca5e1845a`。只扫描计数，无真实导入、泄露正文/标题/私人路径或改来源，tmp removed。

生产构建退出0，main203/renderer2389/3preload，墙钟6.38秒。源码Electron session8488自然退出0，16/16组、5次回环续聊、16截图/14几何、0异常/夹具错误，isolated SQLite integrity/foreign-key通过。报告`.impeccable/review/v138-history-import-1795934003508/result.json`，SHA-256=`e01fcf1d8dc7c3a61c2844ee85891a65205726c6b13e636e32bc7582569696a6`；最终smoke脚本SHA-256=`7dc08b62d83554ae719b2cd5ef6ac1891b229828c453fd46936e97849390c647`。覆盖501会话全保留、单Codex文件>32MiB的180消息逐条哈希、100会话/200消息>32MiB正文逐条校验、扫描/导入真实进度、取消/部分提交/重试、review批选、WAL源hash不变和归组续聊；不等于真实10GiB整批写入或所有上游兼容。选择器临时返回合成路径，不是人工Windows原生选择器验收。人工查看部分导入1440、结果1440和光轨英文680面板三代表图，未见新增重叠。清理收据retained/EBUSY，未强删占用或停其他程序。

官方CMD --check session66115退出0，13,892项资源、生产依赖闭包及1.3.8通过，新增staging worker已纳入清单。包前随包文档已更新README、LOCAL_HISTORY_IMPORT、双语手册/日志、RELEASE与VALIDATION；后续冻结、正式包与包后证据在本节继续追加，不改随包文档写入包SHA。

### 冻结、正式新包与包后验收

包前根/docs71份Markdown的372个本地文件链接无缺失，`git -c core.autocrlf=false diff --check`退出0；网页、锚点及全部Skill资料不在链接统计。冻结session12440退出0，`.impeccable/review/v138-history-10gib-source-freeze.json`共15,008项、3,683,082字节，SHA-256=`a1a423f9a5404137fd800740df22ccf91ecc1141ccece00bcceb3686a96b06b5`。根AGENT/AGENTS不随包且不属于冻结集合；包后仅改本AGENT及忽略的证据。

官方`package-win.cmd` session88118本轮自然退出0，完成Electron45.2.1、原子ICO/8帧动画、原生运行时、生产构建、13,892资源预检、node-pty官方预构建及其余原生依赖准备、builder复制兼容、afterPack、NSIS和更新ZIP。d3dcompiler_47.dll及vulkan-1.dll暂存曾遇EPERM，现有校验流复制回退成功；没有续跑独立builder/Node、改ACL、关防护、编辑依赖或官方二进制。成功缓存为`C:\Users\ASUS\AppData\Local\MingshenHarness\BuildCache\windows-1.3.8-VPH9re`。缺失app-local sharp README为既有可选资源提示，实际存在的许可和资源另核对。

本轮发布目录五项与缓存output大小及SHA相同，另有独立只读代理复核；不沿用第103节同名旧包：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.8-x64.exe` | 374,724,109 | `bc13d84801167916e0edd583512f85610d62a84ea757fba186ce5e4c32eb60b6` |
| `MingshenHarness-1.3.8-x64.exe.blockmap` | 389,622 | `cf77f8c8c8e92ed13c4ed84f27125c44ca78f55be5d60fe719efa040292ac71f` |
| `MingshenHarness-1.3.8-x64.zip` | 374,679,957 | `4c6bbf548e05686bf721eb4eb9897aef2e2d49c9506d1c3a0e2e8db6cf55d5ed` |
| `MingshenHarness-1.3.8-x64.zip.sha256` | 96 | `51d684b34d1f4cd3255b9dee5c5406e6dd6b07710786f269a9d78cc5697e4fa8` |
| `MingshenHarness-1.3.8-x64.zip.json` | 216 | `537d13132e01b9b2044f505e2e4a8db130db7a4fb70d9d2a0d9fc5da19f1a67e` |

EXE FileVersion/ProductVersion均1.3.8，Authenticode=NotSigned，符合现有未配置签名证书设置。ZIP仅含同名EXE，解压流SHA与独立安装器相同，严格SHA文本和JSON的文件名/版本/大小/SHA全部一致。blockmap仅核对缓存与发布目录相同，不独立验证其算法。Magpie独立ZIP保持2,512字节、SHA-256=`783aeef4ece3d0fafc6b9d09e5aab9120e00c174c602e648645c84c2d95ca43c`，3项内容与源码一致。

包后历史Electron session60467自然退出0，实际运行上述缓存`output/win-unpacked/MingshenHarness.exe`，验证isPackaged/EXE/ASAR/隔离userData和包外worker；16/16组、5次本机续聊、16截图/14几何、0异常/夹具错误，SQLite integrity/foreign-key通过。包含>32MiB单Codex文件的180消息逐条哈希、100会话200消息>32MiB正文全保留、进度/取消/重试、501候选、WAL源hash、八源及分组续聊。>128MiB Zcode库只在源码轮验证，包后仍验证稳定WAL。报告`.impeccable/review/v138-history-import-1795934705863/result.json`，SHA-256=`d1b0b475c98cf17f4e2ef8b243786ec7206095f1267a6a2943e95ffad0d6cc7a`。脚本与包前冻结相同。根任务人工查看部分导入1440及光轨英文680结果两张代表图，无新增重叠；不声称逐张或全部DPI/无障碍验收。cleanup收据retained/EBUSY，owned Electron已退出，没有强删占用或停止其他软件。

最终产物审计session15853自然退出0，`.impeccable/review/v138-history-10gib-artifacts.json`为4,234字节，SHA-256=`4dc44a0c0939034fbdf323aab1b0e722481784e27c2c73733d8e4e8d777ee191`。审计前后15,008项冻结输入集合/大小/SHA相同；审计脚本SHA-256仍为`4c2a58f4ad23aba2be01d897e4d65ef1e110b418aab27ec8eb878c2ffb2f8ce5`。ASAR为250,532,085字节、SHA-256=`f3b8bae379034b1c90853f9ce0a3840239d9db1d2cd4ca1148b7518e4f015192`，29,978条，113编译文件、13,842提示词和583解包成员清单/SHA匹配；main SHA-256=`cc0800ff1d62f50b7df3c02654271934c8b64be465d97ce03f356ddf806051b9`。额外资源63文档、7SDK、2文档worker、10历史worker、141LSP、4native、18TencentDB、3Magpie均与源码清单/内容一致，图标/许可及JSONC/TOML/YAML运行时已核对。

使用已安装7-Zip有界只读审核NSIS载荷，外层20项、内层1,110项，路径/链接/重复/数量/8GiB展开预算检查保留；837项应用资源与win-unpacked集合/大小/SHA匹配，installerPayload.status=verified。19项外层非资源安装组件未逐项解包，未运行安装器或验收安装动画；7z进程退出且审计临时目录清理。

本轮没有安装/升级/卸载、真实付费模型请求、SQL、提交、推送、上传或线上发布，未修改真实来源、用户DB/配置/会话及工作目录。16环境跳过、3项既有moderate依赖公告、全部未覆盖Office/native/Docker矩阵和本文导入边界仍保留。重新打包保持1.3.8，既有1.3.8客户端不会按同版本触发更新，需要手动运行新安装器。

## 105. 2026-11-29 / 1.3.8 大历史性能与项目显示名

用户报告导入数GiB的Zcode等历史后应用几乎无法使用、交互延迟超过30秒，要求优先修复打开超长会话和整个历史库的卡顿；问题导航最多20个位置，超过后按提问顺序均匀抽样并定位真实提问。此前项目软件内命名、README/Release/SQL和重打包请求仍有效。保持1.3.8、schema11、协议修订`2026-11-04.3`及原子图标，保留全部已有修改与真实用户数据。

已确认旧显示入口`getMessages()`同步获取并解析整段正文，再通过完整IPC传入React；上下文恢复、快捷窗口状态、通知和局部审阅另有重复读取。当前正接入默认60条、最多100条及2MiB内容JSON的显示页，超过单条预算只读分段原始`parts_json`；原消息不修改。大型历史的界面用量按最多前1000和尾64条元数据粗估，显式标为local estimate，实际模型请求与压缩保留完整语义。项目显示名存于app_settings，按侧栏规范路径共用，绝不重命名磁盘目录或迁移会话。

阶段性定向Vitest分别172/172与38/38退出0；之后最终分页相关定向309/309、0跳过/失败，报告`.impeccable/review/v138-history-performance-final-focused.json`。Node/Web类型检查、完整Biome640文件、diff空白检查和生产构建均退出0（main204/renderer2393及3份preload）。这些结果早于后续运行时读取修复，不能代替最终完整回归。根Node/Magpie20文件165/165、0跳过/失败，73.719秒，session55923退出0；报告`.impeccable/review/v138-history-performance-root-node.tap`。

源码性能smoke session45455退出0，11/11组，隔离SQLite中12项目、1801会话、105694条消息和3221257697字节合成消息JSON，主长会话20000条，3次Electron自然退出0。报告`.impeccable/review/v138-history-performance-1795942524581/result.json`；冷启动到项目2608ms，打开长会话722ms，前/后翻页123/110ms，三处抽样问题跳转117/119/130ms，输入回显9至17ms。这是合成库浏览测量，不是用户十几GiB现场或真实Zcode完整导入。单页60/最多100条、2MiB内容预算、超长原文51段重组相同、20个全局抽样位置、项目显示名重启/重置、数据库integrity/foreign-key均通过；主任务看过两张代表截图，无新增重叠，不是逐张全DPI认证。首轮session69521因测试持有main inspector导致无法自然退出失败；只调整脚本调试连接关闭顺序后完整重跑，未放宽退出或性能断言，失败报告保留。清理收据retained，owned Electron已退出，未强删其他程序占用文件。

只读复核又确认发送前的中断工具修复、HostContext及每轮上下文准备/结算仍存在全量正文读取，当前继续修复有界运行读取、检查点后的有效尾部和首轮渐进摘要。不能把上面的浏览结果宣称为超长会话继续提问已经验收。分页仍有当前会话的COUNT/用户问题元数据扫描，单条原文length/substr也有扫描成本；10GiB是导入总预算，来源单条8MiB及附件/格式过滤仍保留，不宣称任意内容全部无损。新包、完整回归与SQL尚未完成，后续在本节追加实际结果。

后续运行读取已接入分批工具元数据扫描和会话内存版本跟踪；旧历史或重启后的首次继续仍需核对工具记录，会让出事件循环，后续按追加增量核对。HostContext与中断恢复只检测当前会话的消息改动及外连接变动，避免无关设置和其他会话写入误拒绝；任务认领恢复还保护计划、资源和屏障，仍会对全库变化保守要求重试。渐进压缩读取每页256条/8MiB、保留完整工具边界、原始消息和已提交检查点，每次prepare最多128次实际摘要请求（包含传输重试）。AutoDrive仅提供最近30条范围、2MiB消息JSON内的文字摘录，并标注较早、超限、损坏或截断。历史编辑确认无可恢复工具输出键时跳过尾部正文扫描；有输出时仍逐条解析以清理，SQLite大范围删除仍可能耗时。

另修复托盘最近5条、快捷聊天及项目/Chat分组加号的全量会话展开；侧栏按规范路径使用Set和Map，保留顺序及首次命中。问题导航在同高度、同滚动位置替页后主动重新测量高亮。最新阶段类型、完整Biome645文件与diff检查退出0；此前首轮静态检查曾因新测试缺reasoningLevel及格式失败，修正后重跑。首轮运行时定向session18041退出1：20文件387项中384通过、3失败、0跳过，报告`.impeccable/review/v138-history-performance-runtime-focused.json`；包含小历史压缩后用量快照恢复失败、提交异常回归未到达预期压缩路径、以及子会话测试夹具模式不合法。当前正在修复并准备完整重跑，不把失败轮记作通过或提前生成正式包。

### 运行时修复与最终源码专项

上述三项已修正并完整重跑20文件，session2511退出0：388/388项、0跳过/失败，报告`.impeccable/review/v138-history-performance-runtime-focused-2.json`，SHA-256=`4f9832e657b258c22a82fa1db117434c6aff92360ef52ab48022d849df4ba1f3`。小历史prepare结束后补写有效用量快照，覆盖摘要、尾部、最新用户及HostContext；提交失败测试明确触发手动压缩，不把未进入提交路径记成异常处理通过。另新增65个256条窗口、逐窗503后成功的真实请求预算回归，严格验证128次fetch、64个逐序检查点、原消息SHA不变，以及新run仅新增1次请求/检查点完成续接；单文件14/14、0跳过/失败，报告`.impeccable/review/v138-history-performance-budget-focused.json`，SHA-256=`cda27f2a67f50c9e7bbf8dc1364691825c2c534319cf7dd2ff55878169e89558`。新增测试后Node/Web类型、Biome645文件与diff空白检查均退出0；生产构建main205、renderer2393模块和3份preload退出0。

问题导航源码Electron session8846自然退出0，14/14组、0异常；报告`.impeccable/review/question-nav-1795946050313/result.json`。包含20个全局抽样、真实消息开头定位及同高度/同滚动位置替页后的当前位置更新。脚本SHA-256=`0a653655a38985e73945d1801f411b6abedfd9a110c8141112225aef349716ef`。根任务查看低高度20标记代表截图，未见新增重叠；不声称所有DPI或逐张人工检查。cleanup记录retained/EBUSY，owned Electron退出，没有强删其他程序占用文件。

运行时源码Electron session28842自然退出0，4/4组，隔离5000条普通历史、10818956字节消息JSON；先正常退出再写入合成库、重启后通过真实发送IPC继续，未使用进程内导入前缀信任。报告`.impeccable/review/v138-history-runtime-1795946088213/result.json`，SHA-256=`425a681ea42fcc05aacf0c7b78f41eb84fc3232929f8ff6288d5d04717a88fcf`，脚本SHA-256=`25e429faa2205946c4f5dda0bc1fcb6fc3498401e3cea473cc190d78e388ccb2`。首次9106ms、98次本机模拟摘要及1次正式请求，21次有界页读取；下一轮916ms、0摘要及1次正式请求，2次有界页读取。两轮精确整段历史SQL均0次（探针自身校验1次），20个安全检查点递增、输入标记及引用ID保留、原消息哈希不变，2次Electron自然exit0及SQLite integrity/foreign-key通过。首轮摘要期间37个心跳样本，最大main111ms、目录IPC175ms、输入203ms；下一轮最大3/30/308ms。只使用本机网关和约10MiB单会话，不证明真实模型摘要质量、付费供应商或所有硬件表现。根任务查看第二轮代表图；cleanup retained/EBUSY。

最终源码大库浏览session6346退出0，11/11组：12项目、10001会话、315251消息，合成消息JSON10737438616字节（10GiB），DB11099058176字节，其中主长会话20000条。报告`.impeccable/review/v138-history-performance-1795946146377/result.json`，SHA-256=`9b3d2ab3998ec6c463b713a6edb9a0623f697855a6a91f6769992fb1f7dd768b`；脚本SHA-256=`43fd9c728eac9ab052032d904efce83960b9c09424e5674270140fb6fa8a1594`。冷启动3768ms、打开680ms、前/后页124/125ms、三处问题跳转108/116/113ms、输入回显9至14ms、重启2829ms；每页最多100、2MiB预算、超大原文51段重组、20标记、项目名保存/重启/重置、3次自然exit0及数据库integrity/foreign-key均通过。根任务查看长会话和项目显示名两张代表图，未见新增重叠。该数据是普通合成SQLite消息内容，不是用户Zcode现场或10GiB实际扫描导入；不承诺其他数据/硬件固定时延。本轮新包、载荷核对与SQL仍待完成。

首轮完整Vitest session25975退出1：271文件、3800通过、11失败、16跳过，报告`.impeccable/review/v138-history-performance-full-vitest.json`，约425.54秒。缺少有界接口的测试mock、等价路径同时间戳代表写法和将摘要误作工具调用的750轮夹具已修正；六文件定向session19202退出0，102/102、0跳过/失败，报告`.impeccable/review/v138-history-performance-final-repairs.json`。750个不同callId均真实进入executeToolCall，摘要单独计数且确实发生，不放宽轮次、超时或断言。只读复核另发现fork先全量读历史和旧页发送后新回复不可见的边缘路径；fork现只读取目标前缀，先核对最多5000条/32MiB原始JSON预算，再复制或在任何写入前拒绝，不改原会话、不创建截断分支。桌面无早期消息选择器，超限文案明确无法创建，不要求用户做不可操作的选择。主/快捷窗口主动发送及导航竞态仍在收尾，最终完整回归另行记录。普通导出、分享和部分旧API snapshot仍可全量读取；这类显式大操作未纳入普通浏览和继续执行的性能时延结论。

### 最终回归、主动发送与包前冻结

主窗口与QuickChat共享ChatView的主动发送现仅在发送被接纳、同会话/同导航代次时切回最新页；发送失败不跳。用户发送期间翻页、问题跳转、滚动、切会话或卸载会使迟到回执及自动页加载失效。SelectionSideChat也保留导航选择，分页失败仅对同会话/同导航/同请求反馈，未把自动队列当成本窗口主动发送。新增history-send-intent回归5项；最终Node/Web类型、完整Biome647文件及diff检查退出0，最后的侧聊错误反馈亦单独重跑web类型/Biome。ACP独立启动备用版本从旧1.3.7更新为1.3.8，10/10组回环smoke通过，协议不改。

最终完整串行Vitest session47108自然退出0：272文件中269含通过断言、3整文件环境跳过，3819通过、16跳过、0失败，452.46秒。报告`.impeccable/review/v138-history-performance-full-vitest-final.json`，SHA-256=`34abc114c5bacbee1e50b0a0f5b3623260e83b92de2be399a464af0147b0657e`。不把Vitest JSON中的嵌套suite数当文件数；先前失败轮保留。最终生产构建main205/renderer2394和3preload退出0；本轮SDK仅备用版本元数据变更，另跑ACP专项，不将之前根Node165项测试与本轮相加冒充完整测试。

新版真实输入框源码续聊session44490退出0，4/4组、2次自然exit0，报告`.impeccable/review/v138-history-runtime-1795948406208/result.json`，SHA-256=`f241355bd7548a5d262cd35b9e1e15b1c409433ab662a065db6193bfd8b8d8e9`；脚本SHA-256=`c42d0bb1aa3e8fb8071bcaaf20ec7efbe29a8857431e00b19200916ddfc1f8c6`。第一轮旧页真实输入和点击发送后返回最新用户/回复；第二轮真实发送handler在接纳后延迟回执，同时阻塞本机模拟回复，主动点首个历史问题后分别释放回执/回复，仍保留旧页。5000条原文SHA和20递增检查点不变，第一次98摘要/1主请求、第二次0摘要/1主请求，两轮全量历史SQL均0（有界页21/3）。首次9096ms、次轮1833ms，后者含人工gate不作真实模型性能比较；首轮49心跳、38摘要期样本，主/目录IPC/输入最大99/185/206ms，次轮18/365/408ms。根任务看两张代表图，无新增重叠；cleanup retained/EBUSY。该测试不等于真实供应商/摘要质量/任意硬件。

最终问题导航源码session61093自然exit0，14/14、0异常，报告`.impeccable/review/question-nav-1795948477359/result.json`，SHA-256=`b3e73157a995d01e2be4115b8ac7ec13bc9ee85ed32081afb11de3b84df36448`。根任务查看低高度20标记图，无新增重叠；retained/EBUSY。源码导入回归session71335自然exit0，16/16、5次本机续聊、16截图/14几何及SQLite integrity/FK通过，报告`.impeccable/review/v138-history-import-1795948618347/result.json`，SHA-256=`79eba15024eccdf229abdab5da7f419f10cf52b72b2680eb54ce2d2555f7e141`；脚本仍为`7dc08b62d83554ae719b2cd5ef6ac1891b229828c453fd46936e97849390c647`。根看部分导入与光轨英文680面板两张代表图，无新增重叠；选择器为夹具返回路径而非人工系统选择器验收，cleanup retained/EBUSY，owned Electron退出。此前10GiB浏览的“冷启动”仅指新应用进程，未清空OS缓存。

官方CMD资源预检session4835自然exit0，13,892项资源及生产依赖闭包、版本通过。随包README、导入说明、双语手册/日志、Release与Validation于正式打包前冻结；根/docs71份Markdown的380个本地文件链接已核对存在，后续若文档再变需重核。包后只写本AGENT和忽略的证据，SQL单独按新ZIP实际元数据生成且不执行。正式新包、包后smoke和实际SHA/大小尚未完成，不能使用第104节旧缓存和同名产物。

冻结前最后重核71份Markdown/380本地链接仍无缺失、diff空白检查退出0，七份用户文档代理确认无写入在途。冻结session39444退出0：`.impeccable/review/v138-history-performance-source-freeze.json`共15,026项、3,686,544字节，SHA-256=`66ebae2fd4c09edff0d7a7f25458a90f31a2d8b56208d614bed850c878490330`。正式官方`package-win.cmd` session46814自然退出0，新缓存为`C:\Users\ASUS\AppData\Local\MingshenHarness\BuildCache\windows-1.3.8-EAKlxI`；完成生产构建、资源预检、原生依赖准备、afterPack、NSIS与更新ZIP，没有运行安装器。既有可选sharp README缺失提示不影响该轮完成，未配置签名证书；未改依赖、ACL、防护或官方二进制。

### 本轮新产物、包后验收与发布SQL

发布目录与新缓存output的五个文件大小和SHA全部一致，另有独立只读代理复核；EXE FileVersion/ProductVersion均为1.3.8、Authenticode为NotSigned。以下数据只对应第105节新包，不沿用第104节旧元数据：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.8-x64.exe` | 374,766,129 | `67f5b281a5268deb15ee12b503afb2323f35008c6a7e7981efe817d6f2984bea` |
| `MingshenHarness-1.3.8-x64.exe.blockmap` | 389,592 | `c95e4f2e118e2d7b98af61c1b70c86dc5703281b53360aed0c5b98a9f138a468` |
| `MingshenHarness-1.3.8-x64.zip` | 374,723,416 | `ba7e468dada0966d9886d5f43610e0974dd1a44f3bcf48088e52fdab1435b1d5` |
| `MingshenHarness-1.3.8-x64.zip.sha256` | 96 | `f820ad70982f2506487c9da2a53d1a7186a0fdd864f955030caf7fa55dabfe9b` |
| `MingshenHarness-1.3.8-x64.zip.json` | 216 | `602d7c0406fc6a6b816fbfcce8f381ef9f1afdb47339f8274e30c52575427ac8` |

包后浏览session45650自然退出0，11/11组，实际执行新缓存的`output/win-unpacked/MingshenHarness.exe`并核对isPackaged/路径/隔离profile/ASAR。报告`.impeccable/review/v138-history-performance-1795949335322/result.json`，SHA-256=`1f5c8b3633d4735f62dd7efcd58c194f5ac1e5571cea4f97217bfbe19b36b0de`。12项目、1801会话、105694条普通合成消息，消息JSON共3221257697字节，数据库3328462848字节，主长会话20000条；新进程到项目3240ms、打开724ms、前后翻页102/99ms、问题跳转104/118/109ms、输入回显10至12ms、重启3044ms。默认60/最多100消息、2MiB预算、超大原文51段相同、20标记、项目名称保存/重启/重置及SQLite integrity/FK通过，3次owned Electron自然exit0。根任务查看长会话和项目名称两张代表图，无新增重叠；未清空OS缓存，不是实际Zcode整批导入或其他硬件时延承诺，临时目录按测试收据保留。

包后续聊的首轮session77446及诊断轮session99353在首个PID身份断言前后未进入业务验收，均0项通过。报告分别为`.impeccable/review/v138-history-runtime-1795949614343/result.json`和`v138-history-runtime-1795949771477/result.json`，SHA-256分别`f3669eee98e0c4a8a2721f0ffae70ec0b004e88d879a2446f4bff1dbc5691559`和`b33aaf06da716f66cb31bc5d994bd3198a3cd5551429631d91e8b2111669b47d`。仅记录原断言参数的诊断preload确认首次`process.pid`求值没有数字value；未证明连错进程或产品重启，也未确定底层初始化原因。失败轮只终止各自启动的测试进程，保留失败及EBUSY清理证据，不计为自然退出通过。

为保留冻结输入，复跑使用忽略目录的`.impeccable/review/runtime-inspector-ready-loader.mjs`，SHA-256=`f2e97fdc97e1bfaef88606eb7f563839dc65cd99662480cf5767e7aa990cf5c3`。它只将测试启动的`Runtime.enable`移到PID断言前，使用原`untilMain`的30秒有界等待整数PID，然后仍严格断言等于spawn PID；数字不匹配立即失败，EXE/profile/renderer身份和自然退出检查均保留。原冻结运行脚本SHA仍为`c42d0bb1aa3e8fb8071bcaaf20ec7efbe29a8857431e00b19200916ddfc1f8c6`，实际执行文本SHA为`c1136061ef27818558725346bca7c4a3230bc4a1683725f33e5026359ff50148`。复现命令为`node --import ./.impeccable/review/runtime-inspector-ready-loader.mjs scripts/v138-history-runtime-smoke.mjs`，另设置`MSH_SMOKE_PACKAGED_EXE`为上述新缓存EXE；没有修改产品、冻结脚本、业务断言或业务超时。

该包后续聊session86864退出0、4/4组，报告`.impeccable/review/v138-history-runtime-1795949869092/result.json`，SHA-256=`d0e51ebf676cb1334a753ecae553328dae0fea9217759e93d0b2e6e407a4285d`。5000条/10818956字节合成消息正常停止后写入隔离DB再重启，两轮均经真实输入框和点击发送；旧页发送回最新、延迟回执/模拟回复期间主动导航保留、20检查点和原文SHA均通过。首次11200ms、98次本机摘要与1次主请求，次轮1627ms、0摘要与1主请求；后者含人为gate等待，不是模型性能对比。两轮整段历史SQL均0、有界页21/3；主/目录IPC/输入最大首轮76/323/342ms、次轮1/282/309ms，首次摘要期38样本。两次owned Electron自然exit0，SQLite integrity/FK通过；根查看两张代表图，无新增重叠。清理retained/EBUSY，不强删占用。所有模型请求均为本机夹具，不证明真实摘要质量或费用表现。

包后导入session9276自然退出0，16/16组，5次本机续聊、16截图/14组几何、0异常与夹具错误，报告`.impeccable/review/v138-history-import-1795949914013/result.json`，SHA-256=`9e59f237c7d718de23e6ebec2fdb18be0c5c94379250db5157ba013a0f18cca2`。覆盖八来源、501候选、单Codex>32MiB的180消息逐条哈希、100会话>32MiB正文保存、进度/取消/重试、稳定WAL源hash及同目录归组续聊，SQLite integrity/FK通过。>128MiB Zcode库只在源码轮验证，本包仍验证活动WAL。根看部分导入1440与光轨英文680面板两张代表图，无新增重叠；选择器为测试返回隔离路径，不是人工原生选择器验收。cleanup retained/EBUSY，owned Electron已退出。

最终产物审计session92994自然退出0，`.impeccable/review/v138-history-performance-artifacts.json`为4240字节、SHA-256=`8c48ed93b678177ff83de1edb105b9c1e129b5855e470fcc90d85c4494f0dd2d`。审计前后15026项冻结输入集合/大小/SHA全部一致；审计脚本SHA仍为`4c2a58f4ad23aba2be01d897e4d65ef1e110b418aab27ec8eb878c2ffb2f8ce5`。ZIP只含同名EXE、流SHA与独立安装器一致，严格SHA文本/JSON的版本/文件名/字节数/SHA一致；blockmap仅比较文件相同，不独立验证算法。ASAR为250642598字节、SHA-256=`a4aa99e4cc5140c7bd65ec4d57587b0878834be869c60789a35d7f174648ee98`，29978条、113编译文件、13842提示词及583解包成员清单/SHA匹配，main SHA-256=`66ef2107977161fbe09e9417e27ee990c8bb8a02534bd3196ca489ae2366d070`。额外63文档/7SDK/2文档worker/10历史worker/141LSP/4native/18TencentDB/3Magpie资源和原子图标、许可均匹配源码；独立MagpieZIP保持2512字节、SHA-256=`783aeef4ece3d0fafc6b9d09e5aab9120e00c174c602e648645c84c2d95ca43c`。已安装7-Zip只读核对NSIS外层20项、内层1110项和全部837项应用资源，路径/链接/重复/数量/8GiB展开预算检查保留、installerPayload.status=verified；19项非资源组件未逐项解包，没有运行安装器，审计临时目录已清理。

新增[1.3.8发布SQL](supabase/publish-release-1.3.8.sql)，SHA-256=`a83c6fc519dc681cd5c85d74215415e1881f54c1fd55c466a337e98721ca39b5`。静态及独立代理核对0001/0003迁移字段、UPSERT、558字符更新说明和1000字符上限通过；填写本轮ZIP实际374723416字节与`ba7e468dada0966d9886d5f43610e0974dd1a44f3bcf48088e52fdab1435b1d5`，下载直链初始留空，空值会中止事务，需用户填写公开HTTPS ZIP直链后自行执行。README、双语手册/日志、导入文档及Release简介在包前同步并冻结；包后仅改本AGENT、忽略证据与不随包的SQL。Release标题为“**Mingshen Harness 1.3.8：长历史优化与项目命名**”。

本轮没有操作真实用户数据库/来源/配置/工作目录，没有实际安装、升级、卸载、付费模型、执行SQL、提交、推送、上传或发布。16环境跳过、既有3项moderate依赖公告和未覆盖的Office/native/Docker矩阵继续保留；单会话导入、当前会话元数据扫描、大范围删除、导出/分享及部分旧API仍可能耗时，摘要有细节遗漏和模型费用边界。已安装1.3.8不会按同版本自动升级，需要手动运行本次新安装器；具体代码能力及未完成边界仍以本节与包前验证记录为准。

## 106. 1.3.8导入超长会话停止与最近窗口摘要修复及重新打包

用户在第105节包后再次反馈超长导入会话停止延迟至少40秒、拖慢其他会话及CTX1424%。不能把旧5000条普通历史/10MiB续聊测试当作本次真实导入重启路径已验收；本轮已解除上一轮冻结，授权修复及重新本地打包同版本1.3.8。原始历史、用户数据和已有修改保留，不操作真实用户库，不付费请求，不安装/上传/发布或执行SQL。

静态确认发送前中断工具修复和HostContext会检查工具历史，而导入纯文本前缀仅存在进程内，重启后需重新检查。旧实现每批同步SQLite JSON解析可处理16MiB、首条64MiB，阻塞停止IPC及其他会话；上下文准备又从头渐进摘要，可能产生大量请求。CTX1424%可以来自全历史JSON元数据粗估，并非供应商实测，但真实准备仍须有界。

root已新增Repository倒序、有界`compactionRecentHistoryPage`，使用seq游标和正文读取前字节限制，保持原消息；工具检查新增最多2并发、每批90秒安全预算的worker，运行任务无总时限。可重建`message_tool_history_cache_v1`仅存小型已验证工具元数据，新导入纯文本在原事务保存空工具清单；数据库消息插入/更新/删除触发器使缓存失效。消息修订复核与缓存回写使用不跨await的短写锁，争用立即失败，避免主线程等待锁；本连接纯派生缓存写入从恢复CAS的total_changes中扣除，实际消息/任务/资源写入及外连接data_version仍使其失效。两条各3000工具事件以完整行前缀推进，不因合计超批而永久失败。schema11不升级，派生表可重建且不替代原消息证据。

阶段检查：storage首轮4文件24/24通过；lifecycle首轮5文件119通过/4失败，暴露派生写自失效及更早的一致性错误文案断言，未计通过。修正后第二轮9文件161/161、0跳过/失败，报告`.impeccable/review/v138-import-stop-runtime-focused-2.json`。最终摘要4文件102/102、停止/UI/IPC5文件61/61通过，分别为`.impeccable/review/v138-import-stop-context-final.json`及`v138-import-stop-ui-ipc-final.json`。preload重载签名的可选runId参数修正后Node/Web类型检查退出0，最终Biome655文件和生产构建main206/renderer2396及3preload退出0；不把早期失败检查记作通过。

### 源码完整专项与待完成检查

源码Electron完整专项session8023自然退出0，8/8组，报告`.impeccable/review/v138-history-runtime-1795955026241/result.json`，SHA-256=`ae754b127bf801af6baa685ba42a5af633711a1e9624b77547595ebcb462e0e4`；脚本SHA-256=`0dd2afa135203c346e7077c89780c1a16d731caec34214f6ee639782afddab2a`。普通5000条/10818956字节历史的旧页真实输入返回最新、主动导航保留、检查点复用和原文SHA不变均通过；第一次10430ms、98摘要/1主请求，次轮1441ms、0摘要/1主请求，全量历史SQL均0，有界页21/3。普通历史保留渐进摘要，不能把98次请求套用到本轮导入近期摘要。

新增真实Codex JSONL扫描和导入，235条、源285400227字节、消息JSON285373125字节（超过256MiB），其中34条近8MiB的只读工具输出，逐条内容SHA及来源provenance一致。正常退出后只删除隔离库派生缓存再重启，测试worker已上线但尚未返回时真实停止，62ms终态、目录IPC5ms，0模型请求且无新检查点。阻塞摘要供应商返回期间，另一会话通过真实输入683ms完成收发，目录IPC3ms；摘要停止74ms，pending请求关闭且无新检查点。最终重新继续5017ms、恰好1次摘要及1次主请求，两者估算输入均不超过64000窗口的85%（54400），早期标记未发、近期保留，检查点明确记录遗漏且原消息和来源SHA不变。4次owned Electron自然exit0、SQLite integrity/FK通过。根查看导入最终续聊和普通历史导航两张代表图，无新增重叠；cleanup retained/EBUSY，没有强删常驻程序占用。所有模型及来源均为隔离合成夹具，不评估摘要质量、真实供应商token计算或所有硬件时延。

源码专项首轮session64875在普通历史翻页处未完成，脚本补充重启后真实选中目标与脱敏分页诊断；第二轮session26025已通过真实导入和worker停止，后续因取消准备正确保留未发送草稿，而脚本误等空框失败。root在`submitFromComposer`增加明确的expectedDraft核验，再经真实Ctrl+A替换合成草稿；未改产品或放宽业务断言/超时，最终完整重跑8/8。两轮失败报告保留。完整Vitest首轮session43766退出1：3858通过、1失败、16环境跳过；唯一失败在预转换期间读到临时英文遗漏提示。源码已恢复中文且所有代理确认无写入在途后，session79358重新完整回归退出0：277文件中274含通过断言、3整文件环境跳过，3859通过、16跳过、0失败，529.49秒。报告`.impeccable/review/v138-import-stop-full-vitest-final.json`，SHA-256=`af9895f69bb9ee1fb669e29f80f15494f0d1096fcf6e367aba05240cf64ddbc4`。真实LibreOffice隔离渲染12744ms通过且源文件不变，不能代替Office COM/native/Docker等跳过环境；失败轮不记全绿。

README、导入说明、双语手册/日志、Release已补充近期摘要、原文/遗漏、精确停止和CTX来源；root另澄清双语手册Token Saver旧章节仅描述普通压缩。71份Markdown/384个本地文件链接存在、diff空白检查退出0。Validation新增本轮包前章节。根Node/Magpie session32479退出0：20文件、165/165通过、0跳过/失败、79460.057ms，报告`.impeccable/review/v138-import-stop-root-node.tap`，SHA-256=`214903dc8b614cd8d8989e61290f96631fa6ebba417d3511d3c74390f46f2b40`。ACP桥接实际10/10组、退出0，证据`.impeccable/review/v138-import-stop-acp-smoke.txt`，SHA-256=`8f46b1282fab3ebfb214b95c88a0b8889f523229411e032fd55b8b8101929ff7`；该命令即时完成，没有统一exec session ID。官方资源预检session73645退出0：13893资源、生产依赖闭包及1.3.8版本通过。正式新包、包后专项、冻结与SQL结果见下文；不使用第105节旧SHA/大小。

### 本轮输入冻结与正式重建

冻结session3378退出0，`.impeccable/review/v138-import-stop-source-freeze.json`共15035项、3688252字节，SHA-256=`68c68321b43222a8e571fbf54dd7d6b24950428eab7248ca6a5d9ea92dc9ae8c`。审计脚本SHA-256仍为`4c2a58f4ad23aba2be01d897e4d65ef1e110b418aab27ec8eb878c2ffb2f8ce5`，证据prefix=`v138-import-stop`。冻结后只写不随包的根交接、忽略证据和发布SQL，不改随包输入。官方`package-win.cmd` session38947完整退出0，重新完成Electron45.2.1、原子图标/8帧安装动画、原生运行时、生产构建、13893资源预检、node-pty官方预构建与其他原生依赖准备、afterPack资源校验、NSIS、ZIP和输出复制；本次缓存为`C:\Users\ASUS\AppData\Local\MingshenHarness\BuildCache\windows-1.3.8-YaYgnI`。本轮未遇需要续跑的DLL复制失败；既有可选sharp app-local README缺失提示保留，没有虚构文件。没有修改ACL、防护、依赖或官方二进制，未运行安装器。

### 本轮新产物与包后专项

以下五份文件在发布目录`apps/desktop/release-artifacts/`与新缓存output逐项大小/SHA相同，root审计及独立代理重新计算一致；EXE FileVersion/ProductVersion均1.3.8，Authenticode为NotSigned，符合既有无签名证书约定：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.8-x64.exe` | 374,783,651 | `b8055b311b86044e3791a6647624247c637fe05ff71366a1f5296f350978e9b1` |
| `MingshenHarness-1.3.8-x64.exe.blockmap` | 389,892 | `e78246ec01c63d3b245cad21dc16812a09fbd7eeca3ad8718c8b16e40429e19c` |
| `MingshenHarness-1.3.8-x64.zip` | 374,740,754 | `07d0d96feefe8bd5dfa82938a2ab15bf43a106022e15d8fd735b187d5b9d857a` |
| `MingshenHarness-1.3.8-x64.zip.sha256` | 96 | `f6de39230a8d1cf26e999ff0757d74ba37fecc94879a6252dabdf9d951e2b4ec` |
| `MingshenHarness-1.3.8-x64.zip.json` | 216 | `7044af0d17babc54e9e0292c34efd1a6d945b93f588d62ac88e737e3d5610206` |

包后Electron专项session87585退出0、8/8组，严格核对新缓存`output/win-unpacked/MingshenHarness.exe`、isPackaged、ASAR/profile及spawn PID一致；没有运行源码替代新包。报告`.impeccable/review/v138-history-runtime-1795956466747/result.json`，SHA-256=`b45744865aa1920346b485cef9460087402f7e0fd248b0e1311327e1043e6c9d`，脚本与冻结SHA相同。5000条普通历史首次9419ms/98摘要及1主请求、次轮1826ms/0摘要及1主请求，有界页21/3、全量历史SQL均0、检查点复用与原文SHA通过。真实Codex扫描导入235条/285400227字节来源，34条近8MiB工具输出、存储消息285373125字节，逐条SHA/provenance和来源不变通过；正常退出、删隔离库派生缓存再重启后，worker上线且尚未返回时真实停止77ms、并发目录IPC4ms、无模型请求和新检查点。摘要gate期间另一会话真实输入收发578ms、目录IPC2ms、停止摘要90ms；请求关闭、无新检查点。最终继续2553ms、恰好1摘要及1主请求，估算输入均不超过54400，较早标记未发、近期保留、遗漏状态与本地原文通过。4次owned Electron自然exit0、SQLite integrity/FK通过；根查看导入最终和普通历史导航两张代表图，无新增重叠，不是逐张/全部DPI验收。cleanup retained/EBUSY，不强删其他进程占用，测试和审计进程均已结束。本机回环夹具时延不是实际付费模型、用户Zcode现场或其他硬件保证。

最终产物审计session23084自然退出0，报告`.impeccable/review/v138-import-stop-artifacts.json`4232字节，SHA-256=`637de1879a538a898c47f8c42fe1100737c2dda848b4813d49d110425990295e`。审计前后15035项冻结输入集合/字节/SHA不变；ZIP唯一条目为同名EXE，流式SHA与外置安装器相同，JSON/严格SHA文本的文件名、版本、大小和哈希一致。blockmap仅核对发布与缓存相同，不独立验证其算法。ASAR250693855字节、SHA-256=`c8fc32ff4a07c68981120686f98eef45cabd79730fc41061f00165d9b32cb239`，29978条、113编译文件、13842提示词和583解包成员逐项匹配；main SHA-256=`c9c14cf8d2ef212779e73915f4526264898462e20b78313923d76d57e2b9d407`。63文档、7SDK、2文档worker、11历史worker（含新增tool-history-reader）、141LSP、4native、18TencentDB、3Magpie资源及原子图标/许可一致。独立MagpieZIP保持2512字节和SHA-256=`783aeef4ece3d0fafc6b9d09e5aab9120e00c174c602e648645c84c2d95ca43c`。已安装7-Zip只读核对NSIS外层20/内层1111条和全部838项应用资源，installerPayload.status=verified；路径/链接/重复/数量及8GiB展开预算检查保留，非资源组件没有全部独立解包，未运行安装器，审计临时目录已清理。

### 发布材料与剩余边界

[发布SQL](supabase/publish-release-1.3.8.sql)已按本轮实际ZIP的374740754字节与`07d0d96feefe8bd5dfa82938a2ab15bf43a106022e15d8fd735b187d5b9d857a`更新，文件SHA-256=`87b6aa945e38856d1ede5fb31c2cba0da3c61b8eb7dfa51abad2d6037478be1f`。root及独立代理核对迁移字段、UPSERT、版本/格式/大小/SHA、744字符更新说明（不超过1000）；下载URL仍为空，空值在INSERT前抛错中止事务，用户填公开HTTPS ZIP直链后自行执行，当前未执行。填链接后的静态校验不证明链接可达。Release简介、README、双语手册/更新日志、导入与验证说明均在包前同步冻结，包后仅补本根交接、ignored证据及SQL。

本轮没有操作真实用户数据库、配置、来源或工作目录，没有付费模型、安装、升级、卸载、执行SQL、提交、推送、上传或发布。16项环境跳过、既有3项moderate依赖公告、Office/native/Docker矩阵和未覆盖的第三方版本仍保留。近期预算基于本地估算，必要最新消息、完整工具组或旧摘要过大仍会明确失败；更早历史本地保留但不自动提供给模型，摘要可能遗漏细节并产生费用。停止不会撤回既有外部副作用，不会自动重放不确定工具；大单会话同步导入事务、大范围删除/编辑、导出/分享、问题导航元数据扫描及部分旧API仍可能耗时。schema11及协议`2026-11-04.3`不变；已装1.3.8不会按同版本自动更新，需要退出旧应用（含托盘）并手动运行本次新安装器。

## 107. 2026-11-29 / README 补充 Magpie 插件接入指南

用户在第106节交付后要求 README 明确说明 Magpie 插件如何安装、导入和使用。本轮仅修改根 README 与本交接，保持版本1.3.8，不改运行代码、插件实现、随包独立插件说明或现有安装包。

README 顶部新增“Magpie 接入”导航，“快速开始”新增“使用 Magpie 模型”章节。说明插件安装到 Magpie 而非 Harness 本地插件市场；列出安装版资源目录、源码目录和独立插件ZIP的解压选择方式，Magpie 前置配置、Plugins/Agents 页面及CLI安装/连接命令，Harness 扫描/预览/导入入口与会话模型选择。另说明工具能力需按实际情况核对、网关需保持运行、模型更新和断开不会自动覆盖或删除已导入设置，及手动回环网关、扫描Key、清单隐私与排错边界。独立ZIP未承诺已上传，GUI和真实账号调用未补造验证。

已只读核对插件manifest/agent.js、导入器、界面文案、打包配置及已有本地模型说明，独立代理复核一致。Node插件测试2/2通过、0跳过/失败；README 80个本地文件/目录链接存在，新增导航及说明锚点通过，diff空白检查通过。本轮没有重新运行全量测试、真实Magpie或付费模型，不操作用户配置/数据，不安装/重打包/上传/发布或执行SQL。第106节安装包、ZIP、发布SQL及SHA/大小保持原结果；后续若重建产物需按实际新文件重新计算，不能把包后文档补充当作新包验收。

## 108. 2026-11-30 / 普通任务误触恢复保护及确认面板缺失修复

用户截图确认普通任务跑到中途收到恢复保护，模型拿不到宿主成功检查编号，反复提交错误编号或要求用户寻找根本尚未创建的面板。根因包含命令自然非零结束被当作副作用未知、任意文件/工具正文中的错误标记被当作清理状态、同一屏障重复上报清空检查证据，以及恢复工具强制要求模型未获得的内部调用编号。版本保持1.3.8、schema11和协议修订不变；不操作用户真实profile、数据库、配置或工作目录，保留所有已有修改与历史。

工具及命令链新增可信结构化自然结算标记，限内置run_command/exec_command/write_stdin使用；非零自然退出仍是失败但执行已确认，取消、超时、信号退出、Docker CLI125和真实清理失败保持保守。清理不确定由typed状态沿host、persistent、Docker、code_index传播，不扫描正文猜状态。自定义工具发现新增CustomToolDiscoveryUncertainError，只有实际执行元数据代码后无法确认才触发；前置文件、预处理和策略错误不因文字碰巧含标记而触发。外部工具不能用同名字段伪造可信结算。

ExecutionSafetyService仅在实际有未决副作用时载入旧fingerprints；普通失败/中断但已结算的新运行可重跑npm test等验证。真正恢复仍去重已确认的成功和失败调用，不能把旧验证当作当前改动通过。重复同一不确定事件保留检查证据，新事件、A→B→A屏障变化及读检查中途发生的新不确定状态使证据失效。成功只读检查在正文末尾返回RECOVERY_INSPECTION_EVIDENCE，resolve_interrupted可省略或留空evidence_call_ids，由宿主收集当前有效检查；伪造、失败、跨运行及过期证据不接受。无待恢复操作是无弹窗的空操作，空旧记录不阻塞，损坏或未知真实记录不静默清除。

证据有效后才创建kind=recovery的真实“恢复核实”面板，长摘要限制1–4000字符且面板预览不超2000；普通ask_user不能冒充授权。waiting_user事件丢失可从权威问题快照恢复并提供刷新。恢复核实期间不执行有写能力的动作Hook，Interrupt通知保留。确认前后CAS复核当前/同工作区旧会话检查点、恢复记录、屏障及活动写入者；拒绝、取消、状态变化不解锁。只清理本次确实确认的uncertain调用，不清空无关executing和pending条目，no-op不清后台命令；同工作区匹配且不活跃的旧会话同步结算，新运行不被覆盖。宿主已确认结果不因ToolOutcome校验器失效而被局部旧checkpoint回写；结果校验失败仍不记成功。write_stdin可信清理异常即使缺commandSession，也按本run的session_id关联原exec调用，避免确认后残留。

最终代码的Node/Web类型检查、Biome658文件和生产构建退出0，main206/renderer2396模块及3份preload，main约2905.73kB。定向最终10文件143/143报告`.impeccable/review/v138-recovery-focused-final.json`早于最后三项边缘回归，不能替代最终完整回归；随后独立复核owner9/9、evidence12/12通过。首轮完整回归是修改期间快照：3904通过、7失败、18跳过，退出1；四项为预转换旧源码与新增回归不同步，一项旧hook夹具缺getSetting（已补），两项受保护IO测试失败并保留。不写作通过。IO隔离复测中原两项通过，但其他junction夹具仍在创建链接前约31.36秒后EPERM，并未进入受保护业务；原因未证实，未放宽断言、改权限/防护或跳过。最终稳定源码完整结果下续。

最终构建隔离Electron专项5/5、退出0，两次owned Electron均自然退出；报告`.impeccable/review/v138-recovery-runtime-1796003443197/result.json`，SHA-256=`c73e5d88ec9711ef2ff9c8bd0c8f86cd7ac5d340347d0e2f0c02f4b0b3e3e8bc`，脚本SHA-256=`bd4e762f7cbc57b2cac118ba17d3650eda86da14ec1590fa29d72389a274db76`。覆盖真实读取→被阻写入→省略证据ID→确认后写入、拒绝、长摘要、故意丢问题事件后的waiting_user刷新、文件错误标记与真实PowerShell exit7后继续写入；0渲染异常、0夹具错误、0外网访问。根任务查看确认、长摘要、刷新三张代表图，正常显示且可操作；不是全DPI或移动端验收。使用本机合成2M窗口模型，不证明64k真实模型或付费供应商；早期64k合成摘要未缩短的失败轮保留，不能拿它断言真实模型缺陷。临时夹具按收据保留，未操作真实用户数据。

所有产品/测试冻结，IO诊断及Electron结束后，最终完整串行Vitest session10810退出0：280文件中277含通过断言、3整文件环境跳过，3914通过、18跳过、0失败，507.81秒。报告`.impeccable/review/v138-recovery-full-vitest-final.json`，SHA-256=`428d45eb0765b965bc017e022115171cd91b223b4ff7a3edb2e5b09c77342a5d`。受保护IO本轮15项完整通过，不将首轮失败或额外隔离EPERM当作不存在；18跳过包含链接创建权限、真实外部服务、Office COM、native/Docker等，不计通过。最终compiled main SHA-256=`6bcbe69a7f4caa1d9c0e962a12f1711e4fc453283df73f96486dd54bd36fb2cb`，不是正式包SHA。后续只改说明文档与提示中对NOT replayed不能当新验证的边界文字，未改运行代码。

根Node/Magpie20文件session64148退出0，165/165通过、0跳过/失败，32892.9456ms；可选sharp app-local README提示保留，未创建虚构文件。ACP独立本机桥接10/10组、退出0，覆盖版本、事件续接、断线终态、策略阻止及精确run取消，命令即时返回无session。官方`package-win.cmd --check` session21060退出0：13893资源、生产依赖闭包和版本1.3.8通过，没有运行正式打包或安装器。各命令终态均已等待，不遗留本轮测试进程。

README、工具提示、双语使用手册与更新日志、运行治理和Release简介已同步，Magpie接入指南保留；71份Markdown和388本地链接存在，diff空白通过。当前最后的普通模型final若仍留真实未决副作用会继续报错；异常或损坏记录也会保守阻止，连续失败等其他保护仍可能停止。没有禁用保护或自动授权，不承诺所有模型一定选择恢复工具。真正恢复去重限账本2000项内同名同规范化参数的副作用调用，只读可重做；自动验证阶段尚可能将旧去重调用显示阶段完成，提示/文档明确NOT replayed不算本次执行，不能宣称已自动验证新代码。确认不能证明任意远程操作恰好执行一次或撤销既有副作用。本轮未重建正式安装包，发布目录EXE/ZIP、SHA/大小及SQL仍是第106节历史，不含此修复；不得复用旧产物宣称已交付新包。没有安装、付费模型、提交、推送、上传、发布或执行SQL。

## 109. 2026-11-30 / 恢复修复后的正式安装器与更新ZIP

用户在第108节源码修复及检查完成后明确要求打包新的安装包和ZIP。本轮保持1.3.8、schema11及协议`2026-11-04.3`，不继续改变产品行为，保留现有未提交源码及用户数据。包前仅补充Validation的授权重建阶段说明，以及恢复Electron脚本的严格打包态入口；脚本使用`MSH_SMOKE_PACKAGED_EXE`，要求绝对路径、MingshenHarness.exe及同目录ASAR文件，两次启动均核对真实EXE、PID、isPackaged、隔离profile、resources/appPath/ASAR主入口及渲染器归属。原5项业务断言、超时与自然退出要求不变，脚本`node --check`通过，最终SHA-256=`0dc82075d1d8648cff1c7b1489b7e73ed7b84b7709e4a94fbd47021220ee38b6`。

### 冻结与正式构建

所有写入代理确认冻结后，资源冻结session40655退出0：`.impeccable/review/v138-recovery-package-source-freeze.json`共15039项、3689017字节，SHA-256=`8c8418804eafb3da3953482cfa688cee9bfb1cf2b8f4564fa931c34ab6284839`。输入包括源码、资源、随包文档、SDK、Magpie、构建脚本、ignored native与TencentDB；根交接、SQL及ignored证据不随包且不在冻结输入中。冻结后没有修改包内输入。

正式根入口`.\package-win.cmd` session50561完整退出0，新缓存为`C:\Users\ASUS\AppData\Local\MingshenHarness\BuildCache\windows-1.3.8-VFqULy`。重新完成官方Electron45.2.1、原子图标及8帧安装动画、native运行时、生产构建main206/renderer2396与3份preload、13893项资源预检、官方node-pty预构建及其他native准备、包内资源检查、NSIS、更新ZIP和发布目录复制。未遇需要重试修复的DLL复制错误；可选sharp app-local README缺失及未配置签名证书的提示保留，不虚构说明文件，不改ACL、防护、官方二进制或依赖。没有运行安装器。

### 本轮实际产物

以下5份文件在`apps/desktop/release-artifacts/`与新缓存`output/`逐项大小/SHA一致，root资源审计及独立代理重新计算一致；EXE FileVersion/ProductVersion均为1.3.8，Authenticode为NotSigned，沿用既有无签名证书约定：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.8-x64.exe` | 374,791,114 | `f2734b290529696081d4f5a8f187c027182c18c12b18da28800fb3489b664bdc` |
| `MingshenHarness-1.3.8-x64.exe.blockmap` | 389,545 | `4fea49ebe3bd8f49ada71f094830c9957276cfeabe5d868da928e5ea89617299` |
| `MingshenHarness-1.3.8-x64.zip` | 374,747,267 | `8cb1ac04ba60ef149eba5d5a9359668c916461315ba5781ff9164a6bb33eede7` |
| `MingshenHarness-1.3.8-x64.zip.sha256` | 96 | `28ae7bbd4019cfe9b6cc3af2db21aa17e6f4160ac51171235a15ccd0b0960c53` |
| `MingshenHarness-1.3.8-x64.zip.json` | 216 | `91c498dd6bdb10020b5bc6f4e82e3e768993fb3337f36bf21aee9153852387fb` |

### 包后审计与恢复专项

完整产物审计session26897退出0，收据`.impeccable/review/v138-recovery-package-artifacts.json`4237字节，SHA-256=`9341eae8ca9834077e81f6c091c4ebb34a89a895930f6b9caf3045e267a59d84`。审计脚本SHA-256仍为`4c2a58f4ad23aba2be01d897e4d65ef1e110b418aab27ec8eb878c2ffb2f8ce5`；审计前后15039项冻结集合、大小及SHA不变。ZIP唯一条目为同名EXE，流式大小/SHA等于独立安装器；JSON、严格SHA文本、版本/格式/名称/大小/hash一致，独立代理另以.NET流核对一致。blockmap仅核对缓存与发布目录文件一致，不声称独立验证其算法。

ASAR250711328字节，SHA-256=`3d5e5cf70bac29c8feb072002fb8df3959148456ac6341995d16c92171dab2f6`，29978条、113编译文件、13842提示词和583解包成员逐项核对；main SHA-256=`6bcbe69a7f4caa1d9c0e962a12f1711e4fc453283df73f96486dd54bd36fb2cb`，与第108节已测源码构建相同。63文档、7SDK、2文档worker、11历史worker、141LSP、4native、18TencentDB和3Magpie资源，以及原子图标/许可均与来源一致。独立Magpie ZIP不是本轮新生成，其2512字节和SHA-256=`783aeef4ece3d0fafc6b9d09e5aab9120e00c174c602e648645c84c2d95ca43c`仍与3个当前源文件相符。

已安装完整7-Zip只读审查NSIS外层20/内层1111条，在路径、链接、重复与8GiB展开预算限制下提取，核对全部838项应用resources与win-unpacked一致，`installerPayload.status=verified`；非资源组件没有全部独立核对，未执行安装器，审计临时目录已清理。

真正打包程序恢复Electron专项session69935退出0、5/5，两次owned程序均通过打包态归属检查并自然退出0；所测win-unpacked EXE SHA-256=`ea5485f283b4521107a05b43a46023f6102ad23aab111c42c7e3f2bfcf5a10b9`，不是安装器SHA。结果`.impeccable/review/v138-recovery-runtime-1796004980151/result.json`，SHA-256=`e4b452abe1dc93e5a1ab8b8369d66137ef0afd29727dfce4a44dc3ebb53849ca`。覆盖丢问题事件后的刷新、真实读取及宿主证据、确认后写入、拒绝仍阻止、长摘要和真实PowerShell exit7后继续写入；exceptions和fixtureErrors均为空。连接后主进程fetch无非夹具请求，不扩称所有网络API均拦截。root查看确认、刷新、长摘要3张代表图，面板存在可操作、未见新增遮挡；不是全部DPI或视觉认证。测试仍为隔离profile、合成2M窗口模型与本机工具，不代表真实供应商或用户现场；临时夹具按收据保留，没有操作真实数据库。

### 发布元数据与边界

现有[发布SQL](supabase/publish-release-1.3.8.sql)已更新为本轮真实ZIP的374747267字节和`8cb1ac04ba60ef149eba5d5a9359668c916461315ba5781ff9164a6bb33eede7`，新增本轮恢复修复说明，832字符、低于1000限制。SQL SHA-256=`889020a90c17a47ae4b8cd94645d30206925d4a327fd56d3c6a84187c661450e`；root及独立代理核对元数据、迁移字段/唯一索引/UPSERT、空URL在写入前抛错中止均一致，下载直链仍为空，未执行SQL。README含第107节Magpie使用指南、Release与手册等已在包前冻结；仅根交接、SQL及ignored证据在包后补充，未回写包内自身哈希。

本轮不重复宣称新的全量Vitest，基线为第108节最终3914通过/18跳过/0失败；运行代码未再修改，本轮重新正式构建并增加真实包专项。18项环境跳过、3项既有moderate公告、真实Office/native/Docker及第三方所有版本等边界保留。没有付费请求、安装、升级、卸载、提交、推送、上传或发布。恢复保护与第108节去重/验证限制不变，没有自动清除真正未决操作。已安装1.3.8不会按同版本自动更新，需退出旧应用含托盘后手动运行本次新安装器；运行安装器仍由用户决定。

## 110. 2026-11-30 / 旧计划认领持续阻塞修改、精确租约恢复及正式重建

用户截图确认中断恢复已经接受，但终态旧运行仍持有 `stale` 计划认领；`begin_plan_step`、`update_todos` 和写操作分别被认领检查阻止，恢复工具却称没有未决副作用。它是计划认领与执行安全两条恢复链未贯通，不是用户未授权，也不能通过关闭保护或直接删库解决。本轮保持1.3.8、schema11和协议`2026-11-04.3`，保留所有工作区已有修改；没有直接操作真实用户profile、数据库、配置或工作目录。

### 日志核对与运行修复

用户最新日志只读检查得到14135条留存记录，13847错误/288警告，15MiB上限已生效；这是跨多日累计记录而非14135个独立新缺陷。最新一天是两条safeStorage弃用警告，以及同一次运行的begin_plan_step、run_command、update_todos失败。旧诊断只记录通用TOOL_RESULT_FAILED，没有工具正文，根因需由截图、代码及合成复现共同确认，不能仅凭日志推断。历史被动监听器、CSP、HTTP429/400/5xx、TLS和连接错误不全部视为本轮新增产品Bug；被动监听器已有修复，未放宽CSP，也未把真实供应商限制当作已修好。个人日志、内容、标识和凭据未加入源码、文档或夹具。

`ChatService.settleRunPlanStepClaims`在精确运行完成/失败/中断且清理、检查点、执行安全、命令副作用、写入锁和工作区屏障均安全时释放未完成认领，步骤退回pending而非completed；真正不确定清理继续stale。准备阶段认领后失败仅在已知安全分支归还，斜杠预处理返回cleanupUnconfirmed或仍运行命令时保留保护。心跳过期不会杀任务或自动重派写操作。

`reconcileOldPlanClaims`核实旧所有者终态、授权子运行、工作区、有效原始检查点、清理clear、无未决副作用及并发写入后CAS恢复旧stale；不确定状态转入真实检查/确认流程。新运行开始前保留旧认领及屏障所有者的精确检查点归档；归档字段、所有者、runId、状态、时间和工具记录严格校验，不能用false recoveryPresent掩盖保留未知记录。原始损坏JSON、缺少合法runId等不会被新checkpoint覆盖，保存安装标记防止catch/finally回写破坏旧记录。

`resolve_interrupted`现在包含旧计划认领，即使没有独立未决工具仍可进入核实。缺失旧检查点仅在已知终态、其他记录合法、实际成功只读检查及真实用户确认后退回待办，面板明确提示无法从历史记录证明副作用；损坏或未知记录不静默清除。确认前后复核claimVersion/generation、记录、屏障、工具、命令和租约revision，工作区使用realpath规范检测别名写入；状态变化、拒绝、取消、活动执行或正在清理均不解锁。独立开发者recoverPlanClaim核验原始快照、证据和清理状态，不能用缺失/未知快照直接释放，需走符合条件的桌面人工路径。

HostCommandService、PersistentCommandService和NativeSandboxService新增只读`runCleanupState: clear|active|uncertain`；ToolRegistry汇总时缺失、非法或抛错均保守，查询不清tombstone，active优先。confirmRunStopped不接受正在停止的执行。本次另修同一运行中不确定工具保留自身lease而导致面板永远不出现的死锁：内建命令、可写MCP/custom租约绑定toolCallId，`hasUnscopedRunLease`阻止无归属/其他未结算调用，`releaseRunCalls`只清此次确认的不确定调用；同run其他已确认调用的租约及其他run租约保留。确认不能证明任意远程调用停止或恰好执行一次，已确认副作用仍去重。

工具提示不再让Agent向用户询问不存在的恢复入口。计划阻挡和typed PlanClaimError沿ToolOutcome保留固定PLAN_CLAIM原因码，诊断只接受有限白名单，不记录工具正文或扩展任意代码。README明确必须检查并调用resolve_interrupted、宿主证据和状态通过后才创建面板；双语手册/更新日志、运行治理、开发者接口、Release及Validation同步，Magpie接入指南保留。

### 实际检查与失败记录

- 最终Node/Web TypeScript、Biome659文件和diff空白均退出0。最终生产构建main206/renderer2396及3份preload通过，main约2933.67kB，compiled main SHA-256=`020fa1d8a4e1b36bfa4f3aff9477313a0797313e93b05febc4b275a00007cae9`；正式入口重构建相同内容。早期误调用不存在的D盘pnpm.cmd未启动构建，随后使用PATH中的正式pnpm11.25入口通过，没有修改机器PATH或依赖。
- 最终认领/恢复联合5文件90/90，报告`.impeccable/review/v138-claim-lease-focused-final.json`，SHA-256=`6a52ddeacc06c1dfb96ae8577adf7163e1549c682702c1742817754242a778da`；新增计划恢复39项覆盖正常结算、准备失败、损坏记录保留、同/子会话、缺失快照、活动写入、CAS和当前run精确lease，包含真实run_command调度/acquire后返回可信cleanupUnconfirmed的夹具。后端76/76、文件锁4/4和PlanClaim11/11另有定向证据，不相加充作全量通过数。
- 首次修改期间完整快照3935通过/27失败/16跳过，报告`.impeccable/review/v138-plan-claim-full-vitest.json`，SHA-256=`9baac01c61f5ac7a48a300fac103b77ae285b07053b8a546feb965b4fa6071fb`；包含预转换旧FileLock类与新方法不同步以及旧办公夹具状态缺失。补齐真实检查点及native清理夹具，不改产品保护或断言。
- 稳定源码首轮完整3961通过/2失败/16跳过、545.60秒、退出1，报告`.impeccable/review/v138-plan-claim-full-vitest-final.json`，SHA-256=`7a6ba82d7a2b5e713ec7b9189b34bf482a660bd33da7fa171725a29d5f0c0fab`。两项既有办公用例触发原5000ms超时；独立完整办公文件37/37、原两项1265ms/108ms通过，报告`.impeccable/review/v138-document-standalone-post-full.json`，SHA-256=`6fb6a5f7a395c3e9608157b52844303a593e62e11f69eef675783b800f9e8814`。未放宽timeout、跳过或改断言，不能由复测证明超时根因或前轮所有临时异步操作已清理。
- 最终所有产品/测试冻结、串行完整Vitest session29321退出0：281文件中278含通过断言/3整文件跳过，3963通过/16环境跳过/0失败、461.30秒。报告`.impeccable/review/v138-plan-claim-full-vitest-final-2.json`，SHA-256=`ae0d9a306b32eb05ab2eb8b49fe729ce03218e35174f439a2490d649addb5fe3`。含真实LibreOffice隔离渲染8743ms且源文件不变；16跳过含链接条件、Office COM、外部GitHub/MCP、native和Docker，不计通过。
- 本轮根Node/Magpie20文件165/165及ACP回环桥接10/10、退出0已完成，早于最后lease改动且这部分未再修改。官方`package-win.cmd --check` session84640退出0：13893资源、依赖闭包及版本1.3.8通过。根/docs文档行内相对链接389目标存在；数量枚举口径71/72有差异，不宣称锚点、外网、引用式链接或全部Skill资料均验收。早期检查误把31个Windows绝对路径加行号引用当相对文件失败，限定相对文件检查后0缺失，未因此改历史调研。

### 正式构建与实物核验

包前冻结session43485退出0，`.impeccable/review/v138-plan-claim-source-freeze.json`共15041项、3689391字节，SHA-256=`f5d94404a532d28098cc96c78cf44517d8b46e4502f6adf33d0b29e7eed2da2d`。源码、随包docs/README、资源、SDK、Magpie、脚本、ignored native与TencentDB均冻结；根交接和SQL不随包且在冻结范围外。冻结后未修改包内输入。

根`package-win.cmd` session51020完整退出0，新缓存`C:\Users\ASUS\AppData\Local\MingshenHarness\BuildCache\windows-1.3.8-G7gk3J`。官方Electron45.2.1、原子图标/8帧安装动画、native、正式生产构建、13893资源、官方node-pty预构建、包内校验、NSIS、更新ZIP及发布复制全部完成，没有DLL复制失败。保留可选sharp app-local README和未配置签名证书提示；未改ACL、防护、官方二进制或依赖，未运行安装器。

以下文件在release-artifacts与新缓存output逐项大小/SHA一致，root及独立代理核对；FileVersion/ProductVersion均1.3.8、Authenticode=NotSigned：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.8-x64.exe` | 374,809,093 | `5882b721f129436e10f464ed6bf8be4ae9f5ae0234a690d5a4bcf04089937639` |
| `MingshenHarness-1.3.8-x64.exe.blockmap` | 390,113 | `5dc6ba234c43e145b279c28f5b64dd7a9eff26d058e4e04c2b0388e4b38dd5b7` |
| `MingshenHarness-1.3.8-x64.zip` | 374,765,944 | `99057350d9f86bbd7bd71b3b74a22cf81bdc2acd7dca65f89860763356f7da1b` |
| `MingshenHarness-1.3.8-x64.zip.sha256` | 96 | `eda4ce527e29914a505f22ca26d30c8f58796c657cc3d5f2b4c3d57c8282b7c0` |
| `MingshenHarness-1.3.8-x64.zip.json` | 216 | `e67f76f98351d9a25f53216a7fdef70959e3b79c662369f27068c000bdd94675` |

产物审计session73049退出0，收据`.impeccable/review/v138-plan-claim-artifacts.json`4231字节，SHA-256=`0c35e881a281f97877670161275d127c8377495e50a0a2db7f69b328b3eef7b1`，审计脚本SHA仍`4c2a58f4ad23aba2be01d897e4d65ef1e110b418aab27ec8eb878c2ffb2f8ce5`。审计前后15041冻结集合/字节/哈希不变；ZIP唯一同名EXE条目的流大小/SHA与独立安装器一致，独立代理另以.NET流核对；旁置文件和版本/格式/大小/hash匹配。blockmap仅比对缓存/发布大小哈希，未独立验证算法。

ASAR250739867字节、SHA-256=`6cf1ce4d6537da0477e88901e99fe5a24a055bdd61757a860bdc74bd8d23e3b3`，29978条、113编译文件、13842提示词、583解包成员均与当前来源匹配；63docs、7SDK、2文档worker、11历史worker、141LSP、4native、18TencentDB、3Magpie及原子图标/许可核对。独立MagpieZIP仍2512字节、SHA-256=`783aeef4ece3d0fafc6b9d09e5aab9120e00c174c602e648645c84c2d95ca43c`，与三源文件一致，不声称本轮新生成或上传。已装7-Zip安全只读提取NSIS外层20/内层1111条，核对全部838应用resources，installerPayload.status=verified；路径、链接、重复和8GiB预算保留。非资源组件未全部独立核对，未执行安装器，审计目录已清理。

### 新包运行、发布材料与边界

严格`MSH_SMOKE_PACKAGED_EXE`指向G7gk3J的真实win-unpacked程序，核验isPackaged、EXE/ASAR、主进程PID、隔离profile及渲染归属。计划恢复session61078退出0、4/4，收据`.impeccable/review/v138-plan-claim-recovery-1796013468712/result.json`，SHA-256=`395b9c7ef777022131db97814d5d8e78bf88aab8d578f120cee7ba11ad1d4d81`；原恢复session52225退出0、5/5，收据`.impeccable/review/v138-recovery-runtime-1796013524491/result.json`，SHA-256=`3b1603a382fbe9b421fef04e8905444c827bc9a462e1eb5bbddfd2ac5dcc42d7`。两项各两次owned程序自然exit0，无exceptions/fixtureErrors，连接后主进程fetch没有非夹具请求，不扩称所有网络API都被拦截。测试前后win-unpacked EXE SHA-256=`f91ff5fd769dfbea4ad6793ac4cc3aac3877b9a47dacc3de756150f7bf424cb1`和ASAR均不变，脚本SHA分别`d4542b06432eab471bee306f10b0674b10c40fbfaf8c44410287c399d2cc4f29`/`bd7c1eaccc3f52b29982836d256f20b55d9d86725c39b56b544bc23fddeaadec`。

实际覆盖旧认领自动释放后重新认领/写入、成功读检查后的真实确认、拒绝/未检查仍阻止、已确认写入NOT replayed，以及问题事件丢失后刷新、确认/拒绝/长摘要、真实文件标记和PowerShell非零命令不误触。root查看计划确认、刷新和长摘要三张代表图；前两者显示清晰，极长摘要仍把警示/选项推到内部滚动区域下方，滚动可操作，未进行无关布局重构，不是全部DPI/无障碍验收。夹具是隔离profile、本机合成模型及工具，临时目录按收据保留，不证明真实付费供应商或用户现场。

[发布SQL](supabase/publish-release-1.3.8.sql)使用本轮ZIP374765944字节与`99057350d9f86bbd7bd71b3b74a22cf81bdc2acd7dca65f89860763356f7da1b`，新增认领及精确lease修复说明，notes916字符不超过1000；SQL SHA-256=`f4914c7ebf05bbb9e280dc663f4e3ec523890101298a172c8821632232423b27`。root与独立代理核对迁移字段、唯一索引/UPSERT和元数据一致，空URL在INSERT前中止事务；URL待用户填公开HTTPS ZIP直链，未执行SQL。文档/Release随包冻结，包后仅写本根交接、SQL和ignored收据，没有包后改写包内自身哈希。

本轮所有执行会话均已等待终态。未安装、升级、卸载、付费请求、提交、推送、上传或发布。16项环境跳过、既有3项moderate公告、全部第三方版本、真实Office/native/Docker及安装体验仍是边界。损坏记录继续保守阻止，真实未确认操作不自动重放，旧验证不能证明新改动通过；确认也不撤销已发生副作用。已安装1.3.8不会按同版本自动更新，需退出旧应用含托盘后手动运行本次新安装器，建议先备份数据目录，不能把旧进程仍在运行当作已加载修复。

## 111. 2026-11-30 / 多 Agent 协作、零并发禁用及正式重建

用户要求改进父子 Agent 在同一仓库修改不同文件时的争用、反复恢复确认和主任务被迫等待，并追加最大子智能体数可设为0。参考公开任务生命周期、后台委派及结果收集方式，不声称获得商业产品私有实现或已经完全达到同等体验。版本保持1.3.8、schema11及协议`2026-11-04.3`；不创建子任务专属worktree、不移动工作目录，不清除历史、用户配置或已有未提交源码。

### 协作及任务结算

- `ChatService.managedCollaborators`只认可宿主登记的真实父子runId，不凭相同目录或会话祖先关系授予合作身份。确定完成的单次文件修改在结果规范化和持久检查点后释放租约；活动命令、清理失败和不确定副作用保留保护，`write_stdin`结算失败不能提前清锁。
- 同组争用使用可取消的有界等待；释放后返回`COORDINATION_REFRESH_REQUIRED`，仍忙返回`COORDINATION_WRITER_BUSY`，均为`partial/effect:none`且被阻修改未执行。要求重新列目录、读文件和准备修改，不执行过期补丁、不冒充恢复授权，也不消耗普通重复失败循环。独立会话审批、旧文件哈希及真正未决副作用保护保持生效。
- 新`delegated-task-service.ts`统一状态、指导收件箱和有界结果。父任务可继续独立工作，通过`subagents_status`查询、`send_subagent_message`向活跃子任务的下一次模型请求排队指导，`wait_subagents`按指定ID及any/all/timeout等待；旧`{}`语义保留。等待超时不取消任务，主子均不增加总运行时限。完成通知不是最终结果，持久答复仍权威，截断或超预算QA不能判通过。
- 总控工作包结束后先保存父工具结果批次，再以真实父runId执行验证，之后独立QA和必要追加验证；不再生成永不结束的虚假宿主运行。计划generation、指纹与CAS及原子追加保留活动认领，不复活过期认领；安全释放后步骤仍可能待办，须结算计划而非重复写入。
- 停止父任务只取消本轮精确关联的子运行，不误停历史子会话后来独立启动的运行。完成Hook争用单独记未执行告警，不覆盖真实答复或污染结构化QA，不自动重放；无可执行动作的事件经只读预检不申请写锁，Interrupt保持独立。受管子运行到SubagentStop/finally结束前均视为忙，防止旧清理干扰下一轮。

### 可设为0的子 Agent 上限

设置入口“设置 → 运行与集成 → Agent并行执行”范围0至8、默认3。0隐藏委派工具与配置发现，运行时明确disabled；自动委派、协同总控、手动`@`、旧子会话发送/重试/继续及直接压缩均拒绝，保留可读历史与主Agent普通工具。异步写入范围校验后再次检查禁用状态。子Agent不能递归创建子任务。

运行、准备、排队、待交付或受管Hook收尾未结束时拒绝设0，不截断任务。数字框使用字符串草稿，清空不当作0；失败回读实际保存值。真实界面曾发现较早读取0迟到覆盖已保存3，增加revision令编辑/保存使旧读取失效。新增组件handler测试覆盖此竞态；没有进行无关UI样式或主题重构。

### 源码验证与环境边界

完整串行Vitest session48310退出0，288文件中285含通过断言、3整文件环境跳过，4059通过/16跳过/0失败、396.96秒。报告`.impeccable/review/v138-multiagent-full-vitest.json`，SHA-256=`75cf432f613d6863f6580e19516c251930cdbcb14d2e40e5a046e052f5f20d88`。包含真实LibreOffice临时副本渲染约6216ms且源不变；Office COM、外部GitHub/MCP、部分链接、native和Docker等跳过不计通过。测试类型最后仅修Effect可选字段的显式undefined兼容，不改变产品或断言；其4项与Web类型复跑通过。最终`pnpm typecheck`、Biome667文件及`git -c core.autocrlf=false diff --check`均退出0。

协作联合9文件141/141，报告`v138-multiagent-focused-final.json`、SHA-256=`175ac0c8ee5481f531cdf5267e9f479cf4d2cb67dfe1f2a637f7b9aabfc46923`；恢复联合5文件87/87，报告`v138-multiagent-recovery-final.json`、SHA-256=`b174dc9e43ed5ff7b533a9b9e68b50c5eb1d06b5badb39059078251b5311ed22`。均在`.impeccable/review/`，不与完整回归累加。首轮协作140/1失败来自旧测试只清activeRuns未清受管子运行；修夹具真实结算状态后原恢复断言完整复跑。其他旧协同/停止夹具补足持久状态和精确停止期望，不降低权限保护。

根Node/Magpie20文件165/165、0跳过/失败，报告`v138-multiagent-root-node.tap`、SHA-256=`ae41c83dc4f9e0519fe99484dd715de286a101331e397a44ca98c2b14c4d1fa1`；ACP本机桥接10/10、退出0，报告`v138-multiagent-acp-smoke.txt`、SHA-256=`8f46b1282fab3ebfb214b95c88a0b8889f523229411e032fd55b8b8101929ff7`。官方资源预检session62471退出0，13893资源/生产依赖闭包/版本通过。README、双语手册/日志、治理、API、Release、Validation及提示同步，Magpie说明保留；72份Markdown的393个行内相对链接存在，不代表全部锚点/外网/引用式链接已检。

原生生命周期`pnpm --dir apps/desktop exec vitest run src/main/workspace/native-sandbox-run.test.ts --maxWorkers=1 --no-file-parallelism`为31/31、311ms，直接终端块77e030；正常继承宿主环境、独立沙箱profile和合成工作区的`MINGSHEN_NATIVE_E2E=1`真实`native-sandbox-live.test.ts`为3/3、38.98秒，session90412终态块069292。两项没有JSON收据，不能编造报告或据此证明严格环境通过。

严格Electron夹具同时把USERPROFILE与LOCALAPPDATA改临时目录时，本机MXC内PowerShell进入CLM，原有文件通道失败；父/双子真实并行写入未通过。源码失败收据`v138-multiagent-runtime-1796023776116/result.json`保留。评估中的Node/C#文件助手不能证明路径竞争及动态目录边界安全，已精确撤回，未随包交付；原PowerShell通道及既有清理/tombstone逻辑保留。不通过恢复真实home、关闭防护、改ACL/官方二进制或回退host让夹具通过。

源码零并发Electron最终6/6，两次自然退出0，真实界面及四次本机合成请求、隔离SQLite检查通过；报告`v138-subagent-disabled-1796029592187/result.json`、SHA-256=`ba457d59a089559d16da14f4021413a5d58ed42b31c414f1ec72960858c9ad20`。早期脚本错误假设改名Electron的isPackaged、bootstrap入口以及真实设置竞态失败均留档，身份断言修正为来源/加载入口/PID/profile/renderer/前后hash，未放宽六组业务断言。最早身份失败轮强制退出不算自然退出通过。

### 冻结、正式包及资源核验

包前冻结session81948退出0，`v138-multiagent-source-freeze.json`15051项、3691288字节，SHA-256=`9bac23dc8ac299cabd17069583a11dcdf7707fcc251f9b7e7ec69a5759e8a89c`。包含源码、随包docs/README/资源/SDK/插件/脚本和ignored native/TencentDB；根交接、SQL与ignored证据不随包。冻结后未再改包内输入。

根`package-win.cmd` session14864完整退出0，新缓存`C:\Users\ASUS\AppData\Local\MingshenHarness\BuildCache\windows-1.3.8-Uhg2fG`。官方Electron45.2.1、原子图标/8帧安装动画、native、生产构建main207/renderer2396/3份preload、13893资源、官方node-pty与其他原生依赖、afterPack、NSIS及ZIP复制完成。main约2978.25kB、SHA-256=`58d500469a64a97af0d7449b45c6b2fe0fd993da639b9b15052adeb225b329ec`。可选sharp app-local README缺失与无签名证书提示保留，没有伪造文件或改依赖。未执行安装器。

以下5份文件在release-artifacts与新缓存output逐项大小/SHA一致，root与独立审查者复核；安装器FileVersion/ProductVersion均1.3.8、Authenticode=NotSigned：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.8-x64.exe` | 374,841,508 | `2aa5b53f902b2dd26cffbfd74310874b8b3737e0bb9e7c8727e5c5851b6f3d79` |
| `MingshenHarness-1.3.8-x64.exe.blockmap` | 389,133 | `138e23763fc425a4a6d7a6674879ada159109f95dcb3273abe69523fb4030f79` |
| `MingshenHarness-1.3.8-x64.zip` | 374,796,768 | `406c9390f0b1c9dfbde894b4c322042bad13039a0b15f1d87fc03bac210320ed` |
| `MingshenHarness-1.3.8-x64.zip.sha256` | 96 | `b40f7123e42f9588bdca6a338fb9477b5ccd2289b4919a2fb0025d334c46d4b6` |
| `MingshenHarness-1.3.8-x64.zip.json` | 216 | `89e43bdc5bc03d024a33bda195f65b9db960ea604a9a9d2034f17757edee7190` |

产物审计session36865退出0，`v138-multiagent-artifacts.json`4231字节、SHA-256=`416a2d38a32260cf2060a3c0b0bcc4a9ba21904831d1015aa082d5ce774756f9`；审计脚本SHA仍`4c2a58f4ad23aba2be01d897e4d65ef1e110b418aab27ec8eb878c2ffb2f8ce5`。前后15051项冻结输入相同；ZIP唯一同名EXE流式hash等于独立安装器，JSON及SHA文本一致，独立审查另行流读核验。blockmap仅核对两地大小/hash，不声称独立验证算法。

ASAR250789803字节、SHA-256=`44dc3993153be2c9c6091c75b3e60f7dfa6db0df075853cb284bee41bcb1ee1d`，29978条/113编译文件/13842提示词/583解包成员逐项一致；63docs、7SDK、2文档worker、11历史worker、141LSP、4native、18TencentDB、3Magpie及图标/许可匹配。独立MagpieZIP仍2512字节、SHA-256=`783aeef4ece3d0fafc6b9d09e5aab9120e00c174c602e648645c84c2d95ca43c`，未重新上传或宣称本轮新生成。已装完整7-Zip受控只读核对NSIS外20/内1111条、全部838应用resources，installerPayload.status=verified；路径/链接/重复/8GiB预算保留，非resources组件未全部独立核对，临时审计目录已清理。

### 真实打包程序、SQL及未完成边界

所有包后专项严格指定Uhg2fG的`output/win-unpacked/MingshenHarness.exe`，非安装器或源码替代；核验真实EXE/ASAR/主入口/PID/profile/renderer，前后EXE SHA-256=`6bbd095c0f929da29fafd9c9a2cf4d197af54d34524bb86bc82c32946532181e`和ASAR保持不变。

- 零并发6/6、runner退出0，两次自然退出0；收据`v138-subagent-disabled-1796030637067/result.json`、SHA-256=`5e7f7fe5b321a1f5a9390ea2ad8d033effb2432c0b669c2020bc4da20d010839`。活动子任务拒绝0/回显3、空值拒绝、保存0及重启、主模型正常工具/无委派、手动@及旧子会话发送/压缩无请求拒绝、恢复3后续跑均通过。异常/夹具错误/非夹具网络0，SQLite integrity/FK通过。
- 计划恢复session26634退出0、4/4，两次自然退出0；收据`v138-plan-claim-recovery-1796030762531/result.json`、SHA-256=`4a78f11499b5ad410b4b64d95b5131c941f5feeb0d70f879e9a301dba6df2e11`。自动安全归还、读检查后确认、拒绝/未检查继续保护、已确认写入不重放均通过。
- 原恢复session12058退出0、5/5，两次自然退出0；收据`v138-recovery-runtime-1796030906095/result.json`、SHA-256=`4371eb586bfc5bc8d17d7b6d4120e381ab55dedb17f14c8f7640c54147af2d33`。问题事件丢失后刷新、真实读证据及确认/拒绝/长摘要、实际PowerShell非零结束不误触均通过。两套恢复异常及夹具错误0；连接后主进程fetch无非夹具请求，不扩大成所有网络API拦截。根目检0及3设置、计划确认和长摘要代表图，长摘要的警示/选项仍须内部滚动，不是全DPI/无障碍认证。
- 真实并行文件边界复测session42648退出1、0通过，两次程序均自然退出0；收据`v138-multiagent-runtime-1796030992938/result.json`、SHA-256=`fbd040b37607d22e8b5ab95cb22329535912f78923ef8f4406306711ec0f3640`。父及双子模型请求确实并行到达，但原生PowerShell文件通道同样CLM失败；之后17项夹具期望失败且60秒未达预期终态，不当作产品全部完成或全绿。未放宽环境/断言，不用正常home的native3/3替代此失败。

[发布SQL](supabase/publish-release-1.3.8.sql)改为本轮ZIP374796768字节及`406c9390f0b1c9dfbde894b4c322042bad13039a0b15f1d87fc03bac210320ed`，notes883字符、低于1000；SQL SHA-256=`b99639eaaba59a2870c6238591f5953f9f937747479bd9ed285b24ad17d58cf4`。root与独立审查核对迁移列/约束、UPSERT、元数据和空URL在INSERT前中止；链接仍空，未执行SQL。随包文档冻结后仅写根交接、SQL和ignored证据，没有回填包内自身hash。

所有本轮命令和owned测试程序已等待终态；保留隔离诊断夹具，不清理真实用户数据或其他进程。16项环境跳过、既有3项moderate公告、上述严格原生环境失败、第三方所有版本、付费模型和安装/升级/卸载体验仍是边界；不能宣称完全等同任何商业Agent。不提交/推送/上传/发布、不执行SQL或安装器。已装1.3.8不会同版本自动更新，需备份并退出含托盘的旧应用，由用户手动运行本次新安装器。

## 112. 2026-11-30 / 长会话准备、CTX恢复与目录快照管理

用户要求减少长会话续聊在本地“运行中”的停顿，恢复重启后正确CTX，避免未执行的文件补丁失败反复要求进程恢复，父Agent等待子任务时仍可推进独立工作，并追加按工作文件夹管理快照、永久或按天保留及手动删除。保持1.3.8、schema11和协议`2026-11-04.3`。没有清空/改写真实历史或用户配置，没有更改工作目录、图标或主题，也没有关闭未知副作用保护或自动重放写操作。

### 实现与保留边界

- `Repository`增加惰性派生历史修订表，使用每会话epoch/revision/rewriteRevision和触发器识别追加、改写、删除、移动与同字节外部SQL变更，派生升级使用savepoint，不升schema。冷工具历史一批在有界worker读取，超元数据预算不能跳过消息。有效长历史CTX用修订、模型配置、检查点和消息锚点校验，短历史仍使用内容/配置签名；仅有界追加展示摘要可通过校验复用。事件时间单调递增；本地估算再次复用也可`restored:true`，来源以`source/estimateScope`和实际详情区分，不等于旧供应商计数有效。
- 普通完整历史按顺序有界分段摘要并让出执行时间，失败/取消保留原文及完整检查点；5000消息夹具18次摘要且首中末约束仍在，不与不同夹具比较调用次数。导入会话继续保留近期85%总预算和未纳入历史提示。大历史本地估算可能超过100%，不能伪装已压缩或供应商实测。
- `ChatService`延迟完整快照及有界Git基线至首次获准的潜在副作用，父子共享准备、子取消不取消父准备。只读、无效及被拒内置工具不触发；可执行自定义工具发现和动作Hook仍可能在首次模型请求前准备。`beforeEffect`在批准/校验后、实际执行前重新检查取消及策略；检查点保存失败未开始写入不能误标已执行。Git三秒/条目/文件/字节预算或不可用时显示不完整，不显示虚假+0/-0；元数据指纹不是内容证明。
- 不唯一替换、过期版本、无效补丁等可信前置失败结算`effect:none`。多块补丁保留前面已完成部分；后续审批、读取、准备或检查点失败不能整体重放。Windows守护写入在延迟准备后复核hash。实际写入、取消或清理未知仍保护；非Windows host和隔离删除仍是相邻复查，未保证完全原子。
- Hook首个不确定结果返回此前结果并停止后续动作，在真实writer租约释放前登记恢复；无调用编号每次只生成一个标记。SQLite暂时不可用时，先保留原真实目录与当前重叠目录的内存屏障，后续补存；不能因junction重定向把原保护移动走。数据库持续不可写且进程退出时内存不能持久化，首次登记前路径变化无法追溯。前面确定结果之后直接抛出的审批异常仍传播，未加入额外Hook回调协议。
- 普通`wait_subagents`省略超时默认30000ms，同批次后续有工具且省略时注入0查询；显式0至300000ms保留，超时不取消子任务。宿主`finalJoin`仍等待真正完成，无父/子总运行时限。提示鼓励依赖允许的独立工作，不保证模型永远并行。父子write_scope仍只是协作提示，严格双变量临时profile的原生PowerShell CLM文件通道失败未解决。
- 快照设置改为按保存的工作文件夹跨会话、含已删除会话记录列出；默认永久，全局1至3650天，启动/保存/每小时后台清理，跳过宿主追踪的活动/恢复/未决目录。删除会话不再连带删快照。恢复在首次await前登记重叠互锁，删除按ID及预期目录复核并确认。损坏或复制未确认结束的记录不作为可恢复快照、不自动清理。完整快照忽略Git/依赖/构建缓存，最多1GiB/100000文件，失败后现有修改流程仍可能继续，不能保证整目录回滚。
- 快照互锁不检测任意系统进程，独立内嵌Shell及外部编辑器/脚本/同步写入须恢复前自行停止；文档已明确。路径别名用于真实路径保护，不等于目录列表别名合并。过期删除在最终忙碌检查后异步进行，新任务仍可能在删除结束前开始，同ID仍独占，未动态复现当前文件损坏，不宣称全局时序锁。
- 简约主输入栏只做局部换行/最小可用宽度修正，不改光轨或QuickChat。中英文有草稿12控件在800x600/1440x900矩形、裁切、相互遮挡验证通过；CSS被Biome排除，不能称该CSS被单独lint验证。

### 源码、调研与桌面检查

完整串行单worker Vitest session88485退出0：303文件中300含通过断言、3整文件环境跳过；4231通过/16跳过/0失败、436.88秒。报告`.impeccable/review/v138-context-snapshot-full-vitest-final.json` SHA-256=`885324ee046f7ec623d7989629d46f4861d67b3ea21661d9652722a05706e659`。含真实LibreOffice临时副本渲染6891ms且源不变；Office COM、外部GitHub/MCP、部分链接、native和Docker等跳过不能计通过。首轮4191/9失败/16跳过报告保留：旧Hook参数断言和会话删除旧快照行为预期已按新契约修正，并使用真实异步清理门禁及真实SnapshotService证明快照内容保留，未提高超时、删业务断言或恢复连带删除。

根Node/Magpie显式20文件165/165、20.525秒，报告`v138-context-snapshot-root-node.tap`实际是spec reporter，SHA-256=`8a3aa1a4a922acffee0967caaeafb39af01692b168112a29b4d6eef5b8c3e7e4`；ACP回环10/10，`v138-context-snapshot-acp-smoke.txt` SHA-256=`8f46b1282fab3ebfb214b95c88a0b8889f523229411e032fd55b8b8101929ff7`。报告本身不独立记全部命令参数及进程退出码，以当时终端执行为依据。最终包后再次`pnpm typecheck`、Biome687文件通过，diff空白检查通过。

源码快照GUI6/6（3次自然退出），CTX乱序GUI9/9及额外4布局通过，最终性能GUI5/5（4次自然退出）；范围和收据见随包[验证记录](docs/VALIDATION_1.3.8.md)。源码性能10,450,049字节/320消息、2048文件，首摘要363ms、最终请求401ms、IPC最大174ms、重启选中后get3ms；不把源码性能当正式包结果或真实模型质量。调试早期worker未上线、同URL多个scriptId不能逐ID断点以及错误解释`restored`的失败均保留；显式NodeWorker继续、严格bundle SHA和快照探针正对照后完整通过，未修改生产代码以让夹具通过。

README、双语手册/日志、Release、治理和开发者API同步；公开源码参考（本地留档 `docs/AGENT_WORKFLOW_REFERENCES.md`）固定到Codex、ZCode、T3 Code、OpenCode和开源Trae Agent实际提交，不冒充Trae商业IDE私有实现。主要6份文档137个行内本地目标存在，另一专项40链接/25锚点有效，不扩称所有外链/Skill资源均验收；最后修正文案无新增链接。

### 冻结、正式包与资源审计

包前冻结session53464退出0，`v138-context-snapshot-source-freeze.json`15075项、3695862字节，SHA-256=`0635aab43168eff502f01a3ec349f0690807ce5be54ad18a171c1ec0f37d692b`。冻结源码、随包docs/README、资源、SDK、Magpie、脚本及指定ignored native/TencentDB；不包括完整node_modules/工具链/外部缓存，不是可复现构建或供应链认证。根AGENT、SQL及ignored证据不随包且不在冻结范围。

根`package-win.cmd` session3515退出0，新缓存`C:\Users\ASUS\AppData\Local\MingshenHarness\BuildCache\windows-1.3.8-dwGjCM`。官方Electron45.2.1、原子图标/八帧安装动画、native、生产构建208 main/2400 renderer/3preload、13893资源、原生依赖、afterPack、NSIS、更新ZIP和发布复制完成。main3047.01kB、SHA-256=`8f51276be43d364ff09408eea07f351ed201ee42c4d59d7d03c6d007bfab3a3b`。可选sharp app-local README缺失及无签名证书提示保留，未伪造资源/改依赖或系统防护，未执行安装器。

以下5项release-artifacts与新缓存output大小/SHA逐项一致，独立代理另用.NET解压流核验ZIP唯一同名EXE；安装器PE FileVersion/ProductVersion=1.3.8、Authenticode=NotSigned：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.8-x64.exe` | 374,889,617 | `197c408329eaebe0f970c32092e1c5a0936e7eefc97cdaead994ee66dc396479` |
| `MingshenHarness-1.3.8-x64.exe.blockmap` | 389,389 | `11fdd87b951849240ee108c768357989b616314459646023de7f2852007dd311` |
| `MingshenHarness-1.3.8-x64.zip` | 374,845,963 | `28ce40cb2506aeebf9650c087ef64468c1a834b3706f8aa90f18025248498499` |
| `MingshenHarness-1.3.8-x64.zip.sha256` | 96 | `2439b070eb84569dc14a2ee785aac0f2335a6cffa6a2bbcb43130274f15c4f21` |
| `MingshenHarness-1.3.8-x64.zip.json` | 216 | `ad02d50fd072c8829ba6ca2e5f7b2f5da64d5368332aecadfb93441a02d60b89` |

产物审计session40111及包后复核90862均退出0，同一`v138-context-snapshot-artifacts.json`4237字节、SHA-256=`5036b0163b91847f20f674692ffeae355ede1c67c2e49c0b651fce953e083e41`；审计脚本SHA=`4c2a58f4ad23aba2be01d897e4d65ef1e110b418aab27ec8eb878c2ffb2f8ce5`。前后15075冻结输入不变；ASAR250879076字节、SHA-256=`d8ef8c4cbff6008632fa21f08a97b0a149e7e0780074d14a0b15c8958b3bf172`，29978条/113编译文件/13842提示词/583解包成员与来源匹配。64docs、7SDK、2文档worker、11历史worker、141LSP、4native、18TencentDB、3Magpie及图标/许可一致。独立MagpieZIP仍2512字节、SHA-256=`783aeef4ece3d0fafc6b9d09e5aab9120e00c174c602e648645c84c2d95ca43c`，与三源文件一致，不宣称本轮重新上传。安装器受控解包外20/内1112条、全部839应用resources匹配，`installerPayload.status=verified`；未执行安装器、未逐项独立审计全部非resources组件，blockmap只比大小/hash不验算法。

### 新打包程序复测与发布材料

下列均严格指定dwGjCM的真实`output/win-unpacked/MingshenHarness.exe`而非源码/旧包，核验PID、profile、renderer及app.asar身份。unpacked EXE SHA-256=`6d5b2e74a4a915d68226772f8f589abf9ec2a6cd964d4287a6aa3652c1f740d1`及ASAR在前后全部检查保持不变；GUI串行，无真实用户profile或付费模型。

- 长历史/重启session97562退出0，5/5、4次自然退出，收据`v138-context-restart-1796052761233/result.json` SHA-256=`40713eba29cefb5beafd3c3cbece172a48a454da775b9de364fc3919ec00e187`。真实合成导入10,450,049字节/320消息，2048只读文件；发送至首摘要268ms、最终普通请求302ms、摘要1次、4次IPC样本最大169ms，选会话后重启get3ms。首请求前完整快照调用/目录0，已取消signal正对照计数+1；provider62100/64000和97%恢复，新消息后local估算、旧snapshot为空且原320条digest不变。不含启动/选择耗时，不验证模型摘要质量、Windows ACL或全部网络传输。
- CTX事件与布局session31214退出0，13/13、1次自然退出；收据`v138-context-order-1796052862079/result.json` SHA-256=`427134ddee9b1b641b9157568198db839ed1140a74dcd97b81d0834c182452d2`。主窗/QuickChat乱序、迟到快照/回退/切换、行数不完整和中英800x600/1440x900有草稿12控件通过。根查看正式包英文800图，无明显遮挡；不是全DPI/光轨/无障碍认证。
- 快照首次packaged专项session5815退出1、0通过，主模块首行已登记require.cache导致夹具误判，唯一owned进程需强退；收据`v138-snapshot-management-1796052932290/result.json` SHA-256=`fe3f44b62404cee0df1910d4708a6ce34d8bdc5dbfe71667e1541248bb122146`保留，不能算自然通过。未改冻结脚本或包，ignored内存overlay精确修正启动判断，验证Break on start、实际URL、首语句零基行1列15、source SHA等于bundle及cache.loaded=false后才安装原守卫/正对照，全部原业务断言保留。
- overlay快照专项session51683退出0，6/6、3次自然退出，收据`v138-snapshot-management-1796053543620/result.json` SHA-256=`4484256a08de67cd883197b7fa09da3ab5fd666c3ec0bb0e6ba2f0412b1732e2`。中文取消/英文确认删除会话后保留快照/文件、跨会话列表、40天和永久重启、手动单项删除、800x720及SQLite integrity/FK通过。根目检最终permanent截图；仅合成manifest，不冒充真实快照创建/恢复验收。overlay `.impeccable/review/v138-snapshot-packaged-overlay.mjs` SHA=`deb6a7c11c6149b3115b54795f13ce3593304e7605fc16eeeaa3083d5305f25a`，冻结原脚本SHA=`a02804208a2dedf6f4ea99da8935fc0adb5a4c9f8529ebb04b11b8790a129ac6`、转换SHA=`52d29d664bda3f5736181fcf24b94385c813ba6a0f0cb3cb32a0b648f7c4f1fd`。可用本轮MSH_SMOKE_PACKAGED_EXE运行overlay复现，不修改原脚本。
- 计划恢复session43509退出0，4/4、2次自然退出；`v138-plan-claim-recovery-1796053156018/result.json` SHA-256=`8e21d811ec2d7fad26025ad83c9e1e8b797d7ccfc59fcd7a5661c6b48e3f9113`。原恢复session65330退出0，5/5、2次自然退出；`v138-recovery-runtime-1796053223501/result.json` SHA-256=`d9167167ab7878d2baeb23f669421875bd620c1a5e92b425700c48fb61527acd`。真实检查后确认/拒绝、无检查仍保护、已确认不重放、问题刷新及真实PowerShell非零退出均覆盖；仅连接后主进程fetch无非夹具访问，不扩大为所有网络API守卫。根目检确认面板。
- 零子任务session95669退出0，6/6、2次自然退出；`v138-subagent-disabled-1796053321080/result.json` SHA-256=`c166d9e0b556da130bef9bf0ff6ec05ab68c8fced96f58e5f7a4b6bfbd354974`。运行中拒绝0、空值不误保存、0重启、主工具/禁止委派/手动@/旧子压缩拒绝以及恢复3续跑通过，无异常/夹具错误。

发布标题为“Mingshen Harness 1.3.8：长会话、并行协作与目录快照管理”，Release正文随包冻结。`supabase/publish-release-1.3.8.sql`使用新ZIP374845963及`28ce40cb2506aeebf9650c087ef64468c1a834b3706f8aa90f18025248498499`，notes819字符、低于1000；SQL SHA-256=`facd6f382ea8568ce074360a7e313ddba03ef7ebbfcfd5d717345dad916d6f15`。独立核对0001/0003字段/唯一索引/UPSERT及旁置元数据，URL空在INSERT前中止；待用户填公开HTTPS直链，未连接Supabase执行。

全部owned脚本与程序已终态，包后Win32_Process检查未见本cache程序或六类本轮smoke残留；不清理其他进程/真实数据。包后仅更新根交接、SQL及ignored证据，未回写随包文档或包内自身SHA。16环境跳过、既有moderate公告、严格原生CLM失败、真实超大用户现场/付费模型/Office全环境/安装升级卸载仍是边界；不能宣称无Bug或达到商业产品完全同等水平。已安装1.3.8不触发同版本自动更新，先备份并退出含托盘旧进程，由用户手动运行本轮安装器。未安装、提交、推送、上传、发布或执行SQL。

## 113. 主页侧栏与 Code/Work 工作流（1.3.8）

本轮以反馈中的双侧栏堆叠和反复工具准备为范围；不改协议、数据库版本、用户目录、会话或安装版 profile。最新源码参考、用户说明和验证分别见固定提交的公开源码（本地留档 `docs/AGENT_WORKFLOW_REFERENCES.md`）、[使用手册](docs/USER_GUIDE.md)、[验证记录](docs/VALIDATION_1.3.8.md)和[发布简介](docs/RELEASE_1.3.8.md)。

- `SessionSidebar` / `ProjectNavigator` 以全名选择项目，保留未读、项目/分支、工作树和项目操作，长标题截断而不挤压控制。`WorkspacePanel` 在两套主题将审查、文件、终端、任务、Git、浏览器分开；仅首次进入任务/终端才挂载，当前工作区切换页签不销毁已打开终端。关闭应用或切换会话不是终端会话持久化承诺。
- `LocalReviewService` 单次读取固定 HEAD 文件对象，Git 子进程数量取决于所选文件；非活动审查不继续发起自动刷新，在途结果失效时不覆盖新页。缺失、二进制或截断统计不当真实零行，更详细的宿主警告当前保留中文。`host-context` / `tool-history` 同一运行覆盖已核验边界后增量处理，历史改写/锚点失效回退，不保证首次冷读/付费模型首字延迟。
- `ChatService` 区分已确认的内置只读、文件修改、命令、子任务和 Hook；仅观察不会令已通过的项目验证无故重跑，失败和可能有实际变化的结果仍受正常检查。旧计划仅需回答文字时不强制中断，可信只读与真实中断核实可继续；匹配可执行 Hook 的受限读取不能静默绕过 Hook，`review_plan` 自身保留原 Hook 与审批路径。应用内受管 Office 文件删除且宿主复核已不存在时不做虚假交付，重建、权限和 IO 错误不吞掉。权限、安全边界和用户指定质量要求不因提示简化而放宽。
- 按精确已发现 ID 读取 Skill 时只读目标入口；未命中授权工具名不重复发现目录。不能依靠工具自称只读或插件声明取得权限。范围明确的 Code/Work 请求可以直接执行，复杂、多依赖或用户明确要求的计划与交付检查保留。没有把上游项目整体引入依赖，不声称具备商业产品相同的私有能力或真实用户环境加速倍数。

`SessionWorkbenchService.reviewGateState` 在普通工具入口只查当前会话与持久计划元数据，每次读取最新复核状态；不遍历待办/认领、不过早载入检查点与队列。已启用及未启用 `PlanClaimService` 两种配置均有真实 Repository/ToolRegistry 测试，覆盖缺失会话错误、策略等待期间的状态变化及写入保护；真正认领或修改计划的检查照常运行。第一轮完整串行 Vitest 的两个失败来自旧用例的 mock 缺少会话状态读取；已修正测试夹具，未放宽生产授权或跳过断言。相关七文件 147/147 通过。

根 Node/Magpie 165/165、ACP 回环 10/10、真实 Windows PowerShell PTY 收发/调整大小/退出均通过。源码 GUI 简约5组、浅色光轨9组；测试检查项目、搜索、双语、任务计划和三种宽度，不将被隔离守卫拒绝的 Git 调用当成真实 diff。Git 使用独立真实临时仓库测试。冻结时 TypeScript 双目标与 693 文件 Biome 均通过；Git 空白检查通过。名单 `v138-sidebar-flow-source-freeze.json` 涵盖15,083项，SHA-256 `d7023b9a3c2d41eabae0b32e9e443780890910a9b98856c7b438ac03197b768a`。不含本交接、SQL、完整依赖树或外部构建工具链。

**正式产物。** `package-win.cmd` 退出0，新缓存 `windows-1.3.8-h3X4Tr`，发布副本位于 `apps/desktop/release-artifacts`；官方 Electron 45.2.1、208 main/2401 renderer 模块、3 preload，13893 项资源预检通过。构建报告可选的 app-local sharp README 缺失，未补造；未配置 Windows 签名，安装器 FileVersion/ProductVersion=1.3.8、Authenticode=NotSigned。

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.8-x64.exe` | 374921234 | `169f935b5267320cf0f63848f77aaa6ebebaeff24e4f9f46610d88a9795b13b2` |
| `MingshenHarness-1.3.8-x64.zip` | 374877928 | `0205e45534569c3ff8972a1a3bf1a230da5ff71db97ecd495e074c9a3d9785db` |

包后 `v138-sidebar-flow-artifacts.json` (SHA-256 `ea64892cfd78d384b3b0182e3713a3a6e9426cc503cd716a71e2c53569fa52f0`) 核对冻结输入、113个编译文件、13842个提示资源、583个解包成员、64份文档、SDK/worker/native/Magpie。安装器有界解包，839份 resources 与新 win-unpacked 相符，ASAR SHA-256 `aab59ec5c7cd3a05e7e2423015561463cfe0c00ade14fd2dcdc69d2892f35144`。独立 .NET 流式读取确认 ZIP 唯一文件与独立 EXE 大小及 SHA 相同；构建缓存与发布副本五件一致，未独立验证 blockmap 算法。发布标题见 Release，SQL notes 960字符，`v_download_url` 留空，未执行、上传、提交、发布或运行安装器。已装1.3.8需先备份并完全退出含托盘的旧进程，再手动使用该安装器。

**新包运行。** 显式指定上述缓存的 `output/win-unpacked/MingshenHarness.exe`，新临时 profile。光轨浅色9/9和简约浅色5/5，两个程序自然退出，未捕获界面异常；收据 `v138-sidebar-1796058441728/result.json`、`v138-sidebar-1796058509275/result.json`，前者目录内含中英文任务与窄窗截图。`v138-context-restart-1796058651939/result.json` 为长历史/重启5/5；合成导入10450049字节/320条消息、2048文件，首次摘要请求304ms，最终请求341ms，4次本地IPC心跳最大188ms，已选中重启会话 context get 3ms；首请求前完整快照调用0，正对照通过。此为本机合成模型夹具，不能代表任意项目、真实模型质量或付费供应商时延。

**最终回归与未通过项。** 冻结后完整串行 Vitest（单 worker）退出0：309个文件（306个含通过断言），4275项通过、18项环境跳过、0失败，约447.37秒。收据 `.impeccable/review/v138-sidebar-flow-frozen-vitest.json` SHA-256 `a030a856d31dd0334ce857a75a56698fdfc55ed6ede96016dea13a688aa02092`；外部服务、Office COM、部分链接/原生与 Docker 项目未验。开发中 `v138-sidebar-flow-full-vitest.json` 2个旧夹具失败，`v138-sidebar-flow-final-vitest.json` 尚在编辑的窄门禁用例对未启用的 claim spy 做断言失败1项；两次报告保留，不计全绿。新包计划认领恢复4/4（2次自然退出，`v138-plan-claim-recovery-1796058733144/result.json`）。另行测试严格隔离 USERPROFILE + LOCALAPPDATA 的 Windows 原生并行写入，父与两个子请求均已到达并获放行，但受限语言模式 CLM 拒绝原生受管文件操作，最终未通过（0项完成、2次自然退出，`v138-multiagent-runtime-1796058802927/result.json`）。保留原有系统隔离，不据单元测试宣称该环境可并行写入。没有运行安装器或测试真实安装/升级/卸载。

## 114. 2026-12-01 长会话自由滚动与任务计划布局（1.3.8）

旧版手动分页的原因是 renderer 对 SQLite 返回的单页直接替换，不是 SQLite 必须手动翻页。本轮不改 schema/协议，游标仍取同一会话的相邻消息。相邻页按 ID 合并、单方向淘汰，当前窗口最多 600 条、约 8 Mi 个序列化字符；其余仍在数据库。首次问题导航只对最多 20 个抽样结果取标题，后续游标请求可复用总数提示；累计数不是页边界依据。超大消息仍按需查看原文。公开源码依据见 `docs/AGENT_WORKFLOW_REFERENCES.md`。

主对话和快捷 Chat 共用动态高度的虚拟时间线；折叠工具内容初始不挂载。划词侧聊保留独立的有界消息窗口。移除的是历史翻页按钮，不是超大单条的原文查看、错误重试或跳到最新输出的操作。任务计划的执行状态、完整执行者 ID 和依赖在标题下可换行，保留两侧操作。简约/光轨的 180、340 CSS 像素长 ID 夹具已验证；不能据此声称真实认领生命周期或所有设备均无卡顿。

**回归证据。** `pnpm typecheck`、Biome 696 文件和生产构建通过。此轮首遍 Vitest `v138-free-scroll-vitest.json`：4,279 通过、7 个 Windows 链接夹具失败/超时、18 跳过。直接以 Node 启动串行 Vitest 复跑 `v138-free-scroll-final-vitest.json`：310 个文件、4,286 通过、18 跳过、0 失败；没有调低安全校验。根 Node/Magpie 165/165、ACP 10/10 及 13,893 项打包预检通过。测试不覆盖收费供应商、真实用户数据库、所有 DPI、故障重试全流程或实际安装升级。

`.impeccable/review/` 下：源码桌面 `v138-history-performance-1796087613053/result.json` 11/11、`v138-selection-workflow-1796087613067/result.json` 11/11。后者包含 680 条侧聊、从两侧滚动、恢复阅读位置、按需展开工具及重启。`v138-history-runtime-1796087320575/result.json` 8/8，5,000 条合成会话，真实滚轮进入旧页、延迟发送回执/模型回复不跳最新、并发/取消、压缩和 hash/integrity 通过；测试应用自然退出但其临时合成目录因 EBUSY 保留。早期实测捕获主对话前插 -56px、侧聊约 28px 及空会话首事件漏显，修正后复测；一次性 scrollToOffset 在测高后定位错误，因此使用实测可达的 scrollToIndex。未逐条遍历两万条消息或证明所有设备零卡顿。

**交付与验包。** 正式执行 `package-win.cmd` 退出 0，构建缓存 `windows-1.3.8-rVFhgR`；发布目录 `apps/desktop/release-artifacts`。EXE 374951549 字节，SHA-256 `234d9be66cef41d897911c803f33796136da8165023ea461a40dadda4e1c5367`；更新 ZIP 374907416 字节，SHA-256 `1e57fddf751c98f79a0c00207c88b9b06388380af5474227880dcacd6ea3d366`。`v138-free-scroll-artifacts.json` 收据 SHA-256 `417a962173887790906897222f7fedff699ed2665e144fd05b12685cc562e7d3`：15086 项冻结输入未变，ASAR 对照编译文件，安装器解包的 839 项应用资源与 win-unpacked 相同，更新 ZIP 的唯一 EXE 与独立安装器一致。缺签名证书，未签名；可选 sharp README 的提示未导致资源验证失败。

包后从上述缓存的 win-unpacked 启动（不执行安装器），`v138-history-performance-1796087989017/result.json` 11/11，20,000 条消息，169191199 字节的合成库消息正文，打开 849 ms、观察 9 至 18 条挂载，前插后 12 帧阅读锚点 24→24 px。67 帧间隔 P95 16.8 ms、最长 83.4 ms；含 IPC 等待且有并发压缩，不能外推。计划窄栏简约 6/6、光轨 10/10，`v138-sidebar-1796088014119` / `v138-sidebar-1796088014551`，自然退出。发布说明在 `docs/RELEASE_1.3.8.md`；`supabase/publish-release-1.3.8.sql` 公告 960 字符，元数据与新 ZIP 及 sidecar 匹配，`v_download_url` 保持空白并拒绝空值提交。未安装、上传或执行 SQL，未改真实用户数据、提交或推送。

## 115. 2026-12-01 README 的 QunaAPI 图文接入与赞助信息

按用户本轮授权，README 新增 QunaAPI 赞助 Logo、官网和赞助商介绍，以及充值建议、创建密钥与分组／智能路由、Base URL、协议／鉴权、拉取及添加模型和 ChatAgent 开始使用的完整图文示例。入口及按钮对照 `ProviderSetup.tsx`，首次预设对照 `model-settings-input.ts`：只明确 `gpt-6`、`deepseek-` 前缀的可编辑预填，不宣称覆盖所有模型或已检测供应商能力。赞助文案按用户提供内容标明为赞助商介绍，实际倍率、模型和分组以供应商为准，不绑定用户选择。

用户提供的六张图片整理到 `docs/images/qunaapi/`。API 密钥页仅保留标题与创建入口，创建弹窗移除浏览器及账户背景，保留其余无凭据操作示例及原尺寸 Logo；不提交含密钥片段、余额或个人浏览器信息的原始截图。不读取真实 Key，不登录／充值或发起收费模型调用。本轮仅更新文档与插图，版本仍为 1.3.8，不改业务代码、协议、schema 或用户数据；没有重建安装包，既有第114节产物不包含本轮新增 README 内容。

文档专项核对：README 的51个不同本地文件／目录目标存在，两项新增目录锚点对应标题存在，六张 PNG 均完整解码且无 EXIF／XMP／IPTC 元数据，总计222916字节；逐张目检裁切后的图片，`git -c core.autocrlf=false diff --check`通过。首轮链接脚本误将已有的 Magpie 目录链接当作文件，修正为允许实际存在的文件或目录后通过，未改动原链接。本轮未执行外站在线验证或全量业务测试，不沿用第114节测试结果证明文档外的新行为。

## 116. 2026-12-01 Magpie 连接插件 1.3.8_2 与已有窗口更新

用户反馈在 Magpie 的 Mingshen Harness Agent 设置统一200K，Harness仍按922K工作。只读核对上游固定提交 `1b4c40009ef9dc094ea96b28a7c75f56e8cf1d67` 的 `agentwindow.go`、`route.go`、`plugged.go` 和接口参考：`connect.models[].context` 已由 Magpie 计算专属窗口，不应发明额外 settings/options 参数。明确根因在 Harness：已有同ID模型一律跳过；手动网关未识别 `context_window`，通用 `/models` 还可能绕过 Agent 专属窗口。

插件新增展示标记 `1.3.8_2`，包版本使用标准SemVer `1.3.8-2`，notice/清单带标记；保留输入的有效 context，输出不超过该窗口。应用版本仍1.3.8，不变schema/协议。导入端保留“是否明确声明窗口”，仅在用户重新勾选导入、同名/规范化连接/协议/鉴权/活动Key匹配时刷新已有Magpie模型的窗口；不新建替代ID、不改会话引用、名称、工具/视觉/思考能力，最大输出仅在超过新窗口时下调。未知的32768默认值及其他来源不能覆盖已有配置。手动网关识别 `context_window`，同地址同Key的有效清单优先使用Agent窗口，不借其他Key的清单覆盖。仍是手动确认导入，不承诺实时后台同步或更改已发出的请求。

独立插件ZIP位于 `apps/desktop/release-artifacts/MingshenHarness-Magpie-Agent-1.3.8_2.zip`，3929字节，SHA-256 `80b869d675dd31e5bf078e4d43bfc4fb970a38f2359f15432b28f0fbe64779a0`；.NET逐项流读取确认唯一三根成员 `package.json`、`agent.js`、`README.md` 的哈希与源码一致，旧插件ZIP保留。没有重建完整客户端或改动第114节EXE/更新ZIP/SQL。仅安装新版插件不能修复已安装旧客户端的跳过逻辑；README、本地导入和插件说明均写明需配套主程序构建后重新导入，旧安装版可先手改200000，无需删模型或历史。

本轮验证：插件Node3/3；导入/供应商/CTX六文件116通过、1个Windows源符号链接条件跳过；Node/Web类型和Biome696文件通过；生产构建208main/2403renderer/三份preload；源资源预检13893项通过。第一次类型检查有新增测试的exactOptional/union标注错误，第一次Biome有一处换行，精确修正后重跑，未禁用规则。真实Magpie0.1.5255在完全独立临时home/XDG/AppData、合成供应商下验证重复注册、连接、统一窗口922000→200000、128000保持、断开重连；账号发现/统计/自动更新关闭，外部请求经不可用代理阻断，伙伴列表有预期拒绝警告。CLI脚本及收据为 `.impeccable/review/magpie-context-cli-smoke.mjs` / `magpie-context-cli-result.json`，不读取或写入真实配置，不发付费请求。

扩展既有 `scripts/v138-local-model-import-smoke.mjs`，源码Electron18/18组、进程退出0，收据 `.impeccable/review/v138-local-model-1796109175195/result.json`。真实UI重导显示更新1个窗口；已有模型ID/会话引用不变，实际会话 `getContextUsage` 为200000，随后回环SSE成功。十二来源/四类Windows junction/WAL拒绝、脱敏、三次回环请求、0异常/夹具错误、SQLite integrity/FK均通过；根只目检窗口更新截图，其余14张不声称逐张查看。owned应用自然退出，runner清理临时目录期间等待较久，最后自然退出0，无强退。本轮未执行完整Vitest、安装升级卸载、Magpie GUI或真实上游请求；未提交、推送、上传、发布或执行SQL。今后完整打包须重新运行验证和元数据核对，不复用旧包证明此修复。

最终4份变更说明的95个行内相对文件/目录目标存在，diff空白检查通过；不包括页内锚点和外链。首个链接检查命令误用不兼容的 `Split-Path -LiteralPath -Parent` 参数组合，改用 `.NET Path.GetDirectoryName` 后通过，未据检查脚本错误改文档内容。独立Magpie CLI的合成目录 `C:\Users\ASUS\AppData\Local\Temp\mingshen-magpie138-2-iBmbOc` 清理命令被宿主策略拒绝，保留不绕过；源码Electron自己的临时目录已清理。最终进程核对未见两个本轮runner或上述CLI profile进程残留。

## 117. 2026-12-01 Magpie 动态窗口启动同步及 1.3.81 正式交付

用户明确要求不是固定200K，也不是每次重导：在Magpie修改上下文后，完全退出含托盘的Harness并重启，所有匹配的已导入模型自动跟随最新有效值。第116节仅手动导入的阶段现由本节补齐。主程序版本按用户指定为 **1.3.81**，不是1.3.8.1；连接插件独立保持展示标记 **1.3.8_2**、标准包版本 `1.3.8-2`。保留schema11、协议 `2026-11-04.3`、图标、用户目录及历史版本产物，不操作真实供应商配置或用户数据库。

**实现。** `LocalModelImportService.syncMagpieContextsOnStartup`在同一服务生命周期合并并发启动调用。已同意协议的首次桌面bootstrap先同步，再启动后台任务并返回供应商快照。仅调用Magpie默认清单采集，不读取其他Agent、自定义离线文件或访问网关；原2MiB/5000模型/拒绝链接约束保留。以规范化网关、协议、bearer鉴权和活动Key匹配，兼容旧版没有来源标记、供应商后来改名的模型。事务更新所有匹配的已存在modelId，只接受明确声明窗口，不新增/删除模型、不改ID、会话引用、连接、Key、名称或能力；最大输出仅在超过新窗口时下调，不自动上调。数值取Magpie每个模型的有效结果，不自行扩大较小窗口或越过其单模型覆盖。未知窗口、断开、缺少或损坏清单保留原值；保存失败回滚。自动读取及等待后的写入前重查管理策略，使用 `approved:false`，拒绝或异常记通用脱敏诊断而不阻止查看历史。同步不是实时轮询，不改变已经发送的请求；新增模型仍需用户手动选择导入。

README、插件说明、本地模型导入、中英文手册/日志、随包版本头和ACP备用版本同步1.3.81；[发布简介](docs/RELEASE_1.3.81.md)与[验证记录](docs/VALIDATION_1.3.81.md)为本版新文档。历史第116节插件ZIP和第114节客户端包不用于证明本次交付。

**源码检查。** Node/Web TypeScript、Biome696文件及生产构建通过，208main/2403renderer/三份preload；13,893项资源预检通过。Node/插件/打包167/167，插件4/4覆盖64K/128K/256K/512K/1M等值，ACP10/10。完整串行Vitest为310文件、4,298通过、18环境跳过、2项超时，报告 `v1381-full-vitest.json` SHA-256 `ffdbf7833e84bcd383f4c500810aeab5ac44cd6fd847947011ca564ec6b89048`；Git无首次提交恢复和单运行快照上限原两文件未改代码/断言/超时，独立复跑15/15，`v1381-filesystem-rerun-vitest.json` SHA `8e85b5b1cef4b1229462547698decc1db831323fa3aafe24254b7eeccf968547`，不将首轮写成全绿。Magpie导入/解析/更新服务定向54/54。启动单元覆盖多个模型、64K→512K→922K、重复调用、改名、不同连接/Key、未知窗口、策略拒绝、损坏来源和退出时不落盘；已有手动导入事务回滚保留。

源码Electron专项19/19，三次实际进程启动，收据 `.impeccable/review/v138-local-model-1796111883135/result.json` SHA `8d70acdc9ffe856e6af9adfd6900ef6be5f62d5983cf2c5c381d2fd47fdebee8`。UI重导922K→200K后，另两次完全重启自动跟随64K、512K，无再次扫描/导入、无额外模型/网关请求；同一模型ID、已有会话及实际 `getContextUsage` 一致。十二来源/真实Windows junction及WAL拒绝/诊断脱敏/双主题双语三宽度/SQLite integrity与FK均通过，目检窗口刷新截图，其他截图保留测量不宣称逐张查看。源码runner自然退出0。

**正式打包。** 根 `package-win.cmd` 退出0，新缓存 `%LOCALAPPDATA%\MingshenHarness\BuildCache\windows-1.3.81-rz3Yin`，发布副本位于 `apps/desktop/release-artifacts`。输入冻结15,094项，`v1381-source-freeze.json` SHA `55e363962e9ce2712379f07dd8e6530d6bf5fc83d58a7530e7887e37ec10c3f1`，包后未修改任何冻结源或随包文档。官方Electron45.2.1与原生哈希校验保留，可选app-local sharp README缺失提示不影响workspace许可副本。安装器FileVersion/ProductVersion均为1.3.81，Authenticode `NotSigned`，未运行安装器。

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.81-x64.exe` | 374966950 | `a65cbdc36ec979dd244316d707beba00daf8836de5429210f02f4963f7bf974a` |
| `MingshenHarness-1.3.81-x64.zip` | 374923689 | `b30172d9c9859a9d572a9ee46efb48817a2f00a5803e75f8a3e500bc59d3f429` |
| `MingshenHarness-Magpie-Agent-1.3.8_2.zip` | 4178 | `a2f7b5b93cbf1e270d3f410258f8066682a57fe10f92743e561671feae158ca2` |

`.impeccable/review/v1381-artifacts.json` SHA `13739f4c644ac3798611e3989a57f64b068944be13e000a52b5f4264ff78cef7`：发布与缓存五件大小/哈希一致，更新ZIP唯一根EXE与独立安装器一致，JSON/SHA sidecar准确；独立插件三个根成员与源码一致。ASAR SHA `ee70904c490d3f02eeeadfce5644625bd44ad647669babd950cc6a38e4d260ac`，113份编译文件、13,842份提示资源、583份unpacked及66份文档、SDK/worker/native/插件逐项一致。以已安装7-Zip有界展开NSIS，841份应用resources全部与win-unpacked一致。blockmap只核对缓存/发布副本，未独立验证算法语义。

**新包专项。** 显式使用新缓存 `output\win-unpacked\MingshenHarness.exe`及独立临时profile，不运行安装器。原脚本正式包精简分支6/6通过，`v138-local-model-1796112535731/result.json`。为不回写冻结源码，另以ignored `.impeccable/review/v1381-magpie-packaged-smoke.mjs`载入冻结脚本，保留正式包worker与所有完整UI/重启断言，改为两分支依次执行；原脚本SHA `c08981f538766e34853cff9fc7bc372812352c66e6f2beace54dc3ee01d1bf29`、转换SHA `c24cd4b2400928d2422d8a4a6c86cd4de1d407c2b508a0bb8cd40189eb6afab5`，overlay自身SHA `4c78825fb06a2cee1478ec45072aa33e1ef610e56c04d5aa95d4ddee3ccb16ce`。完整新包23/23、三次启动，收据 `v138-local-model-1796112744972/result.json` SHA `21bfdfc7876a4b77fd7445324db4eb9f9e44c93c2aaca0a8635070fac380353d`；包内YAML依赖、历史worker、实际UI导入及两次重启自动64K/512K全部通过，0异常、0夹具错误、0非夹具fetch，SQLite integrity/FK通过。使用合成配置与回环请求，不能外推所有真实供应商、网络API或第三方版本。

**发布SQL。** 新建 `supabase/publish-release-1.3.81.sql`，使用上表真实ZIP元数据，notes586字符低于1000，SHA `f8863aebad40ab973f1568e4fda8df515de9cdc6f94d9aa75c31da3e29d2e230`。独立对照0001/0003字段、版本格式/唯一索引、UPSERT及sidecar；`v_download_url := ''`在INSERT之前明确阻断，等待维护者填写公开HTTPS直链。Supabase README同步本版并保留旧SQL。未执行SQL、安装、上传、发布、提交或推送。真实安装/升级/卸载、Magpie GUI账号及付费模型仍未验收；既有18条件跳过和Windows CLM限制保留，不声称零Bug。

最终再次执行完整产物审计退出0，收据SHA未变；所有本轮exec runner已结束，包后完整专项自然退出0。Win32_Process核对未见本轮smoke、审计或新cache程序残留；不清理其他进程及第116节被策略拒绝的旧临时目录。Git空白检查通过，包后仅更新根交接、Supabase发布文件及ignored测试证据，没有改动冻结的随包输入。

**后续 README 提醒。** 按用户追加要求，在“使用 Magpie 模型”安装步骤前明确提醒下载最新版连接插件，提供 Releases 核对入口，说明不要沿用旧安装包或旧解压目录，主程序与插件版本独立维护。本次仅更新 README 与本交接，不改版本、业务代码或插件，不重新打包；上述已完成产物不包含这条后补文案，原有哈希及发布 SQL 保持不变。

## 118. 2026-12-02 / 1.3.9 双主题和首启回归

简约与光轨共四套日夜配色覆盖对话、侧栏、终端、设置、创作与生图工作台。样式入口位于 `apps/desktop/src/renderer/src/v139/`，设计规则见 [DESIGN.md](DESIGN.md)，对外说明见 [Release 简介](docs/RELEASE_1.3.9.md)。对话行按既有虚拟列表加载。输入框聚焦显示静态边线，运行时才扫描，标题栏光带在自身区域内移动。减少动效、窗口可见性和快速连续切换主题均有专门处理。

首启测试原先可能连接启动特效页，主窗口等待协议无人操作。界面回归现在选取主渲染入口，在临时配置中勾选协议并确认手册。富文本粘贴的测试按当前实际行为手动切换预览。首启产品协议及其修订号未改动。

性能夹具包含 361 个会话，长会话为 20,000 条消息；本机一轮打开耗时 640 ms，输入回显 7 ms，滚动帧间隔 p95 为 12.5 ms、最大 79.1 ms。见 `.impeccable/review/v138-history-performance-1796173655885/result.json`。这些数据来自本机样本。

**源码与界面验收。** `pnpm typecheck`、`pnpm lint`（698 文件）、生产构建和 14 项打包专项通过。最终单 worker Vitest 共 311 个文件、4302 通过、18 项环境跳过、0 失败，见 `.impeccable/review/v139-full-vitest-final.json`。界面与首启专项 20/20、划词与侧聊 11/11、长会话专项 11/11；侧栏简约 6/6、光轨 10/10。合成库冷启动至项目约 25.3 秒，与打开单条会话的 640 ms 是不同指标，不据此声称所有设备零卡顿。

**正式打包。** 根目录 `package-win.cmd` 完整退出 0。本次交付来自 `%LOCALAPPDATA%\MingshenHarness\BuildCache\windows-1.3.9-UBn3ZQ`，发布文件位于 `apps/desktop/release-artifacts/`，不使用先前中间包。

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.9-x64.exe` | 375069134 | `2b488cc47afc06d040d8d901309e034ee98d14b336b8365d8cbe656059d272c1` |
| `MingshenHarness-1.3.9-x64.zip` | 375025915 | `e079d00200234628e28bb239f626a00b5bae4a12912743a560d7c8ff3b640928` |

资源预检 13,893 项。打包后、独立审计开始前记录 15,106 项输入，对照 ASAR、随包文档、额外资源和发布元数据；7-Zip 解包安装器后，843 项应用资源与 `win-unpacked` 对应文件一致。更新 ZIP 只有一个 EXE，哈希与独立安装器相同。收据 `.impeccable/review/v139-artifacts.json`，SHA-256 `6b997bb0ad739eed063d94884d19af7e507623d87c0a33988b5ce07e67021a80`。

**正式包首启。** 显式启动上述正式缓存的 `output\win-unpacked\MingshenHarness.exe`，使用全新临时配置；真实鼠标点击三个协议勾选框、“同意并继续”、“开始使用”，确认已进入主工作区。两种风格各测日间／夜间，覆盖 1440×900 与 800×600，共 8 张截图；静止聚焦、关闭动效与系统减少动效通过，无渲染进程异常，测试进程自然退出。证据 `.impeccable/review/v139-visual-1796174905939/result.json`。未签名、未在用户机器执行安装／升级／卸载或调用付费供应商。按当前版本比较规则，已安装 1.3.81 不会自动提示 1.3.9，不能将本轮验证视为覆盖安装验证。

**光轨工作流。** 默认工作台以检查器“任务／审查”页签为准，不使用旧版独立停靠栏断言。实际测试以待办创建计划并通过 `begin_plan_step` 认领。中英文日夜及两种宽度、能力选择、减少动效、运行中消息队列、本地工具与三步计划完成共 5/5 通过，16 次本地夹具请求，无渲染异常，进程退出 0；见 `.impeccable/review/v133-orbit-layout-1796175190909/result.json`。

## 119. 2026-12-02 / 1.3.90 版本调整与重新打包

按用户最新要求，将主程序由 1.3.9 改为 **1.3.90**，统一两个 package、共享 APP_VERSION、ACP 备用版本、启动与打包提示及相应 smoke 断言。README、当前中英文说明、设计规则和新发布／验证记录同步版本；保留第118节与1.3.9旧包及其文档证据。Magpie插件独立保持1.3.8_2，界面目录沿用 `v139/`，不改协议修订号、schema或用户数据。

**本轮源码检查。** `pnpm typecheck`、`pnpm lint`（698文件）通过。更新服务与下载2文件36项通过，直接使用实际 UpdateService 验证1.3.81和1.3.9均发现1.3.90，同版及反向版本不触发升级；没有改变数值比较实现。打包路径、Windows运行时复制、原生兼容和ASAR提示资源14项通过，修改的5个JS入口语法检查通过。根 `package-win.cmd --check` 通过，覆盖13,893项资源、生产依赖与1.3.90版本一致性。本轮按版本改动运行定向验证，不将第118节的完整Vitest结果冒充本次重跑。

有效更新记录及ZIP直链发布后，旧版1.3.81和1.3.9可检测1.3.90。安装器执行、覆盖安装、卸载与真实付费请求仍属于未验证范围。

**正式重建。** 根 `package-win.cmd` 完整自然退出0，生产构建为208个main模块、2410个renderer模块及三份preload。缓存 `%LOCALAPPDATA%\MingshenHarness\BuildCache\windows-1.3.90-3vCmuz`，发布副本位于 `apps/desktop/release-artifacts/`。打包前冻结15,108项输入，`.impeccable/review/v1390-source-freeze.json` SHA-256 `8a784c63941a605746bd253aabcc3515a90cfb77117e1e7612344b2b4feb272a`；独立审计确认内容及集合未变，没有用旧包哈希替代。

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.90-x64.exe` | 375069223 | `31020577ac2146ae75559f3d98ffcdb3615cfa0f2994ff7d0454f34b456b301d` |
| `MingshenHarness-1.3.90-x64.zip` | 375026116 | `e465bc81a9e3b3d547a111c0eb6094e6bb9b7825b48f5eb810e06a769715b0b8` |

安装器FileVersion/ProductVersion均为1.3.90，未签名。发布与缓存的EXE、blockmap、ZIP及两份sidecar逐项相同，ZIP仅包含哈希与独立EXE一致的安装器，JSON与SHA旁文件准确。ASAR113份编译文件、13,842份提示资源、583份unpacked资源、70份文档和其余额外资源逐项一致；7-Zip有界解包NSIS的845份resources与win-unpacked一致。审计退出0，`.impeccable/review/v1390-artifacts.json` SHA-256 `9cfb41792b10ece6e663b8d4fc3c3057758f8125ddcac823ab943e5490fb8313`。blockmap仅比较副本，未独立验证算法。Magpie独立ZIP未改动。

**新包首启。** 显式使用本次缓存的 `output\win-unpacked\MingshenHarness.exe` 与全新隔离配置，实测版本1.3.90、进程PID、ASAR路径与临时userData均匹配。真实点击三个协议勾选框、“同意并继续”、“开始使用”进入主界面，简约和光轨日夜主题各覆盖1440×900与800×600，保存8张截图；静态聚焦、关闭动效和系统减少动效均通过，渲染异常0，应用及测试脚本自然退出0。收据 `.impeccable/review/v139-visual-1796176433899/result.json`。当前9份Markdown的159个本地文件／目录链接存在，Git空白检查通过。包后仅补根交接，不修改冻结的随包文档。未执行安装器、上传、发布、提交、推送或执行SQL。

## 120. 2026-12-02 / 1.3.91 运行协作、长对话与审查

本轮将父子运行消息、工作区审查和本机客户端接入同一套运行身份。后台子任务可唤醒父级等待，已接纳、已投递和未接入的引导分别可查。按运行查询可结合持久事件游标，按消息和运行分页读取快照。开发者接口见 [DEVELOPER_API.md](docs/DEVELOPER_API.md)。

长会话导入分批写入，发布前对其他窗口隐藏中间记录。重启会清理未发布的导入，会话继续时能识别上次运行遗留的协作消息。分块 Markdown 在终态进行完整解析。

**逐项验收仍在进行。** 目标矩阵、性能原始数据和临时截图保存在忽略目录 `.impeccable/review/`，不随公开文档上传。最终构建、完整测试及正式包的收据必须在源码稳定后重新登记，不能沿用较早阶段的结果。版本检查针对现行第一方运行时、发行入口和产物元数据；历史变更记录、旧包、迁移夹具与第三方依赖版本保留原值。未提交的工作树不能通过给旧提交打新标签冒充已发布源码。

**审批决定持久化。** `ApprovalBroker` 在释放等待之前记录 `approval_decided`；中央入口写入运行事件与轨迹。记录关联会话、run、工具调用、实际决定、原始批量意图、来源和时间，不保存授权对象或认定工具已执行。记录失败不释放该待审批操作。旧版没有落盘的人工决定不追溯补造，内存中的待审批和会话授权不跨重启复活。当前4文件62项定向通过，仍须最终全量复验。

**桌面验收与侧栏计时修复。** Marked代码token内的HTML/引用/数学标记不再误使整篇回退；新增4MiB/128项净化HTML LRU及仅数字的`window.__mingshenMarkdownMetrics`，2文件24项通过，真实跨块HTML/引用/块数学仍保守全文解析。审查文件与diff行续页、comparisonRevision变化后的重验，以及项目搜索有界目录续页已进入桌面队列。光轨已有历史加入滚动区外的低透明静帧，两palette各缓存1帧，运行不新建WebGL；实际像素、绘制次数和交互须以桌面收据为准。首次流式隔离测试发现SessionSidebar每秒更新now使整个侧栏刷新，现已移到SessionRunElapsed子组件，并在卸载清理计时器；不改会话、权限或重命名行为。此修复后的源码与构建另行验证，不沿用前构建作为最终证明。

**计时修复前源码检查。** 2026-12-02 `pnpm typecheck`、`pnpm lint`（738文件）及`pnpm build`通过，生产构建为213个main模块、2431个renderer模块和三份preload。`scripts`/`integrations`的24个Node测试文件199/199通过、0失败、0跳过，64.48秒，含版本门禁23项、插件4项、Diff物理落包2项；不与此前188/198项重复累加。SDK控制7/7及ACP16/16通过，均使用本地HTTP夹具。暂态只读重试独立复核2文件17/17通过，不代替完整回归。

**保留前两轮全量失败记录。** 两轮完整串行Vitest均覆盖329文件、4490项。第一轮4471通过、18跳过、1个junction祖先切换夹具超时，662.03秒；原用例原样复跑通过。第二轮4465通过、18跳过、7个创建junction攻击夹具时的Node `symlink` EPERM，695.99秒，尚未到对应安全断言。受影响5文件原样独占复跑179/179通过、0跳过，96.83秒。原始失败及调查报告均保留，未改断言、增加超时或跳过失败用例；具体宿主暂态原因未证实。18项跳过包含真实GitHub/MCP、Word COM、原生/Docker及部分链接环境。

**计时修复后完整回归通过。** 类型检查、Biome738文件通过。独占串行Vitest为329文件、4490项：4472通过、18环境跳过、0失败，609.98秒；`v1391-vitest-sidebar-final-20261202.json` SHA-256为`7ebee5ea8bfe63291e280908fb00e718e2d2595866ebbc38087b6b093a918549`。这是完整一次运行，不合并旧结果。Node脚本及插件全部199/199通过、0跳过，62.15秒，原始输出`v1391-node-sidebar-final-20261202.tap`。重新生产构建213main/2431renderer/3preload通过；新renderer为`index-CQL1AzlZ.js`。115文件out清单`v1391-desktop-sidebar-out-observation-20261202.json`，SHA-256为`b38f8eb71ea16325bb24278dc59b477cab2d54e08fdd4575411ffe5368386888`。新构建桌面专项仍按真实收据记录。

计时修复前桌面构建的115文件观察清单为`v1391-desktop-final-out-observation-20261202.json`，SHA-256为`056e5c465877357c10a82811a3a516fc39b6386242556c243366a2173f9c5567`。Quick Chat4/4、20,600消息历史专项11/11及Markdown第四次尝试7/7通过，详见验证记录；这些不冒称新out复验。前几次Markdown启动路径、折行链接命中和项目记忆夹具失败均保留。Review与UI还发现`--inspect-brk`导致Node Worker暂停的测试夹具问题，使用正常NodeWorker调试协议恢复，保留归属校验、原产品预算和业务断言。新构建桌面、正式包与SQL结果仍待登记，不得据本段宣称已交付。

干净安装环境的只读证据见忽略目录`v1391-clean-install-isolation.md`；不覆盖真实用户安装。生产许可扫描保留`buffers@0.1.1`的Unknown、既有sharp/libvips义务及根LICENSE/package声明差异；不能宣称所有分发许可已核准。

**双主题首页与材质验收。** 空工作区的新建会话／模型配置和空会话的 Code、Work、Chat 起始卡片使用真实产品入口。鼠标或键盘选卡都只追加可编辑的草稿并聚焦，不自动发送。光轨首页用日／夜 WebP、青紫玫三类局部玻璃、指针聚光与短时扫光；简约首页用静态网点、独立纸面图形和衬线标题。正文、审批与快捷 Chat 不继承首页玻璃。这些是应用渲染层效果，不是 Windows 原生 Mica 或真实光学折射。[第三方声明](THIRD_PARTY_NOTICES.md)列出 React Bits 三种参考技法、固定来源及其 MIT + Commons Clause 条款；没有引入整库或复制 AGPL 实现。`buffers@0.1.1` 的原始扫描仍是 Unknown；六个发布文件与历史提交逐字节一致，直接后继只补 MIT/X11 说明，详见同一声明，非整包法律核准。

材质专项 `v1391-material-1796234820469/result.json` 核验 16 组布局、两种风格的窄窗草稿、真实指针像素和五类降级，留存 48 张截图以及光轨／简约各一段 WebP 与 GIF。该收据早于最后一处窄窗原子摆位 CSS 修正。修正后构建为 213 个 main、2440 个 renderer 模块和三份 preload，主入口 `index-DSrUQLTt.js`／`index-D6fQKVKi.css`；`pnpm typecheck`、`pnpm lint`（746 文件）、现行 1.3.91 版本门和 Git 空白检查通过。

修正后在 `v1391-orbit-scene-1796236454852/result.json` 检查真实 canvas 像素与文字 Range：空工作区／空会话 × 日／夜共四张 800×600 图无裁切或字框交集，另对照实际截图目检。宿主受限时正确暂停；模拟允许渲染时两种入场分别取得 24／30 个变化帧，空工作区、空会话和发送后的历史静帧在各自 2.2 秒采样内新增绘制均为 0。实验程序自然退出 0；该场景的临时目录清理 15 秒超时，保留目录，与功能结果分开。不能由此推断实体低端机、任意会话时长或真实系统省电切换均已验收。

**流式、长会话及自然产品路径。** 构建 `index-DSrUQLTt.js`／`index-D6fQKVKi.css` 的隔离实验 Electron 上，1×与4× CPU条件下的流式功能结果均分别通过：前代1×输入回显p95 19ms、帧间隔p95/最大4.3/12.7ms、Long Tasks 0；本代4×模拟输入p95 170.3ms、帧间隔p95/最大25/112ms、14个Long Tasks合计900ms/最大77ms、连续忙窗0；两者token-only侧栏／顶栏／Git非计时DOM变更0、已采样历史脱挂0。每个overall runner仍因15秒临时目录清理超时返回失败，必须与`functional-result.json`的功能通过分列，且1×不是本代最终out的绑定复测。长会话当前out的历史性能自然使用路径11/11通过：361会话／20,600消息／12项目，打开625ms、输入回显32ms冷／22ms长、阅读锚点24px保持24px；帧间隔最大83.3ms是实测观察，不宣称满足任意硬件的持续主线程长任务门槛。修后项目搜索6/6业务组、划词侧聊11/11、Markdown7/7、Quick Chat4/4、Diff Review7/7的功能断言通过；修后搜索为可信Tab+Enter触发Retry并打开实际managed-worktree文件。相关程序均从隔离实验实例自然退出，但这些runner因临时home中`File-Protection-System/Logs/2026-12-03.log`清理EBUSY而失败，保留原目录，不停止或删除受系统保护的日志。首次搜索3/6失败及随后只补齐CDP Enter文本的夹具修正保留；没有产品修改。大Diff（95,000新增行、90,000行修改文件、1,800处修改）及1GiB／65,536消息导入为独立Node后端源服务合成基准，不是最终桌面out性能证明。

**最终源码回归。** 更新的单线程Node脚本与插件套件25文件200/200通过、0跳过，86.65秒。最终完整单worker Vitest自然退出1：332文件／4,535项中4,501通过、15失败、19跳过（其中3文件整文件跳过），718.52秒。14项为Windows `symlink`创建测试junction夹具时`EPERM`；guarded-delete另有一次20秒测试和10秒afterEach超时。13个失败文件及Tencent条件链接文件在原配置、断言、阈值复跑：14文件／302项，286通过、15失败、1跳过，160.31秒；15项均为fixture junction创建EPERM。另做原权限单次能力探针，默认Temp和ignored review位置各成功创建并清理一个合成junction，但随后原样14文件仍15项EPERM，158.53秒；不据探针成功覆盖测试失败，也不宣称已证实某个OS或Node根因。无测试断言、超时、条件跳过或用户安全设置修改。final Node、Node/Web typecheck、Biome746文件、1.3.91版本门和diff-check通过；完整及复跑收据在忽略目录`v1391-final-source-*`与`v1391-default-temp-recovery-*`。

**1.3.91本地候选制品；正式发布未签收。** 冻结清单`v1391-candidate-20261203-source-freeze.json`覆盖15,181项／3,715,259字节，SHA-256 `7c49325d96605c84a019891af4ff13d779039963c841fe78336dafacb8acc6a1`；打包前后输入一致。`package-win.cmd`第一次在`d3dcompiler_47.dll`暂存遇到六次EPERM、退出1；保留失败缓存／日志后，既定`D:\NodeJs\node.exe scripts/package-windows.cjs`续跑退出0。因而不能记为完整CMD单次通过。打包构建仍核对了已测out入口，并完成版本、产物和静态资源审计。

| 候选文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| [MingshenHarness安装器](apps/desktop/release-artifacts/MingshenHarness-1.3.91-x64.exe) | 377720200 | `7397219b34e241fc483f2c22708bc3853dbac802bd8d0c73fefa803babc41bca` |
| [MingshenHarness更新ZIP](apps/desktop/release-artifacts/MingshenHarness-1.3.91-x64.zip) | 377674950 | `53538dba6c27413b0c7b472683c5dfe80ba76ef9d42dca9ea5ad228c0a484b66` |
| [Magpie连接插件](apps/desktop/release-artifacts/MingshenHarness-Magpie-Agent-1.3.91.zip) | 7326 | `a6e18708dd0c2d2b8866583c2a0f3a95231ec1fda95b6cc52a3f1dcb406fd41d` |
| [本地发布SQL](supabase/publish-release-1.3.91.sql) | 3995 | `f6228ac157351d4bfb2668ff5f3f7c834169fd717a8afdb51d7487204f07f961` |

静态审计收据`.impeccable/review/v1391-candidate-20261203-final-manifest.json` SHA-256 `81eaf35fbd3feffc33bacb6d9c1569082101b58a5ffc7faff08254da8fb8d876`，安装器／ZIP／插件总表`v1391-candidate-20261203-artifacts.json` SHA-256 `a81390aedf3e52f5045d74edc7787953b2d694ba81bf636f8b77e9eeacecc224`。安装器FileVersion与ProductVersion均为1.3.91、Authenticode `NotSigned`；更新ZIP只含根安装器且字节一致，JSON与SHA sidecar匹配。ASAR核对117个编译文件、13,842提示资源、676个unpacked文件；光轨日／夜WebP、Review Worker、62份随包文档、SDK/native和插件资源相符；NSIS有界展开的930份应用资源与`win-unpacked`逐项同SHA。Diff运行文件按源码核对，package.json差异经同一electron-builder `createTransformer`精确复现，仅移除`keywords`、`bugs`、`scripts`、`nyc`。审计全过程未启动安装器或包内应用；blockmap仅核副本相同，未独立验证其增量算法语义。

SQL按更新ZIP实际字节和SHA填充，说明与JSON及两个sidecar相符，notes 752字符；`v_download_url`为空或不是有效HTTPS／超过2048字符均在INSERT之前抛错。不能直接执行：须先发布签收、取得公开HTTPS直链并按SQL注释填写。此次未上传、执行SQL、打标签、提交或推送。独立Windows干净安装、覆盖升级与卸载仍未验证；任何测试或构建静态结果都不能替代这些路径。后续不得把候选物称正式已发布/已安装；发布状态、旧失败及范围以[忽略目录交付索引](.impeccable/review/v1391-delivery-index-20261203.md)和包外原始收据为准。正式许可扫描仍保留buffers原始Unknown与sharp/libvips义务；定点来源核验不是整体法律许可结论。

## 121. 2026-12-03 / 1.3.91 双主题实验版

用户先用仓库根的 [run-experimental.cmd](run-experimental.cmd) 验收本轮界面。退出此前的实验版窗口和托盘实例后启动，脚本会构建当前工作树，再打开实验版。默认配置目录为 `%LOCALAPPDATA%\MingshenHarnessExperimental`，显式设置的 `MSH_USER_DATA_DIR` 优先。第120节的安装器、更新 ZIP 与发布 SQL 对应先前候选。

两套风格共用对话、工作站、生图、项目、审查、任务与设置的实际操作。光轨的日间辉光与夜间蓝紫玻璃应用在工作区控件上，正文维持阅读底色。光轨空闲背景组合 FloatingLines 与粒子，简约将网格换成中性灰 Cubes。鼠标经过时附近的立方体会翻转，点击会产生波纹。已有对话在边缘显示背景，空闲时以合成层缓慢移动。流式输出、审批和系统减少动态效果会暂停装饰。主窗口的三个初始化步骤随各自的 Promise 完成，首次协议阅读使用独立计时。各组件的固定来源、适配范围及许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

全新实验配置可以从供应商设置页点「先看工作台」。同一窗口重载后保留这一选择。无模型时从工作台新建会话会打开供应商配置。切换风格使用「设置 → 外观与语言 → 界面风格 → 重载并应用」。空首页与空会话的「从一句目标开始」（英文 “Start with a goal”）在简约下先播放一次 Video Text，再轮换 Tech Text、Blur Text。在光轨下轮换打字、Stroke Text、Particle Text。每轮以随机顺序覆盖该风格的全部效果，跨轮避开相邻重复。输入草稿或进入节能回退时显示完整标题。

Code、Work、Chat 的原入口使用 Pill Nav。项目树、审查树和会话侧栏的工作区分组用开合的 Folder 图标显示展开状态。进入零画布的生图工作台可看到由本地画作组成的 Drift Wall，在前景移动鼠标可触发 Image Trail。创建画布后卸载图片墙。思考等级与附件入口可在窄窗的输入栏验收。实验启动脚本按文件名识别 `corepack.cmd`，避免 Windows 独立控制台在旧版管道检测时停住。

本轮根 CMD 构建的入口为 `index-x-Cp3Tkh.js` 和 `index-FaCBTRtN.css`。完整 Vitest 覆盖 356 个文件，4,785 项通过、18 项条件跳过、0 项失败。Node 脚本与插件的 30 个文件共 241 项通过。Node/Web 类型检查、799 个文件的 Biome 检查、1.3.91 版本门及 13,893 项资源预检通过。源码收据前缀为 `v1391-liquid-reactbits-final-1796273106939`。这次运行期间改动的六个文件均属桌面验收脚本或其测试。

桌面验收与性能实测见 [1.3.91 验证记录](docs/VALIDATION_1.3.91.md)。录屏、截图、测试数据库、性能原始数据与逐次失败记录位于 Git 忽略的 `.impeccable/review/`。

## 122. 2026-12-03 / 1.3.91 实验版窗口与动效

退出旧实验版的窗口和托盘实例，运行根目录 [run-experimental.cmd](run-experimental.cmd)。首次启动可在阅读协议和手册后选择「先看工作台」。用「设置 → 外观与语言 → 界面风格 → 重载并应用」切换简约和光轨。

主窗口以 Electron 提供的工作区逻辑像素计算首次大小与位置，最大 1440×900，在可用区域内居中。小屏会限缩默认值与最小窗口尺寸。首启协议的内容可以独立滚动。此前流式验收脚本在 1440×900 的原生窗口内设置了 1920×1080 的页面视口，使协议中心向右偏 240、向下偏 90 个逻辑像素。桌面夹具现在按实际客户端区域操作，并核对页面与原生尺寸。

对话首页轮换十一句中英标题。简约首轮是 Video Text，随后轮换 Tech、Blur。光轨轮换打字机、Stroke、Particle。新空会话按会话抽取 15% 签名，Logo 菜单也可显示和重播 Haiming。Code、Work、Chat 通过 GooeyNav 切换。开屏 Logo 带有限时电弧，CTX 数字跟随真实上下文变化，思考线跟随等待模型和推理状态。普通代码块可以复制原文或显示行号。在项目面板点当前分支，可进入审查并选择比较基准。

进入零画布的生图工作台可遇到 Drift Wall、Infinite Spiral、Dither、Orbit Images 或 Spiral 3D Slider。创建业务画布后会卸载空态场景。简约 Cubes 对鼠标移动和点击的响应有独立帧预算，长会话静置与流式等状态下会暂停背景绘制。

完整源码回归、自然入口、原始性能样本和适用边界见 [1.3.91 验证记录](docs/VALIDATION_1.3.91.md)。

根 `run-experimental.cmd` 的构建标识为 `69e61885-a58d-4e92-a45c-b82815c28a8b`，renderer 入口为 `index-bpgShKGL.js` 和 `index-EvwTEQDd.css`。在全新隔离配置、真实 150% Windows 缩放和原生窗口尺寸下，实测协议、手册、先看工作台、重载、新建会话进入模型设置和正常退出。800×600 时，协议和手册左右各留 24、上下各留 40 个逻辑像素。测试记录、构建文件指纹和十张截图见忽略目录 `actual-cmd-entry-1796295654594-fd8df630`。

大型 Diff 的 Git 进程在短生命周期 Worker 中创建。95,000 行新文件和改动 1,800 处的 90,000 行原文件经过完整分页，主进程心跳最大迟到 13.858ms，取消 0.383ms。上下文 CTX 在同一数据来源从运行转为空闲且数值变化时允许一次 360ms 数字过渡，运行中直接显示新值。完整 Vitest 4,943 项通过、18 项条件跳过、0 失败，Node 308/308。Node/Web 类型、847 文件 Biome、版本与 13,893 项资源检查通过。本轮先交付源码实验版。用户实测通过后再冻结源码并生成配套安装器、更新 ZIP、Magpie 和发布 SQL。

## 123. 2026-12-03 / 1.3.91 用量首页、工作流与项目预览

光轨顶部 Dock 包含三个 Agent、对话、工作站、生图及用量首页。用方向键、Home 和 End 可在同一组真实按钮间移动焦点。对话背景按会话选取 Web Threads、Ghost Fibers 或 Aero Shards，辅以稀疏粒子。日间使用朱红橙，夜间使用深色青紫。简约保留 Cubes 与思考强度滑块，光轨输入栏使用 Option Wheel、Cursor Grid 和 Electric Border。

两个主题都能打开用量首页，查看最近 7 天、30 天或自选日期范围的请求、Token 合计、峰值日和最近请求。堆叠柱、面积图和逐日明细共用本地查询。旧库中缺少日期的用量只进入累计值。首页与设置「关于」可打开可搜索的双语更新日志。

项目树单击文件打开预览。PDF 按页渲染，Office 文档提供段落、工作表或幻灯片的结构预览。对话中可以展开工具输入与结果、终端、测试、错误、来源和子任务。链接卡片从已显示的链接提取标题、域名与路径，用户点击后通过系统浏览器打开。

工作流已接入官方 Trace、Marker 和 CodeBlock 原语：两种主题共用 Task、Reasoning、Queue、Plan、Checkpoint、Chain of Thought、Sources、Stack Trace、Subagent、Terminal、Test Results、Tool 十二种真实事件视图。进行中的步骤紧随流式回答，原始长结果按需展开；历史工具与当前任务按实际调用关联。队列控件仍在输入栏，压缩标记只记录真实压缩时间。RTF 在隔离 worker 内展开可读段落；不加载嵌入对象或运行字段。验收路径和版本绑定见[当前实验状态](docs/VALIDATION_1.3.91.md)。

简约的空工作区和空对话首页全幅显示 Cubes。有内容的会话从第一条消息起一直保留阅读栏：中央日间纯白、夜间纯黑，左右两侧继续播放同一画布的小方块。两翼以静态渐隐衔接纯色阅读面，渐变仅限边缘，中央文字区域仍完全不透明，不新增计时器或显示帧循环。回复结束、中断或重开历史都不会恢复全幅。切回新的空会话才恢复无遮罩的全幅，其他会话的后台运行不影响它；快捷对话不使用这条规则。

历史虚拟列表和运行摘要是同级节点，必须使用不同的 React 键；只用 `session.id` 会在运行节点交替插入时留下重复的消息 DOM，数据库仍只有原来的消息，见 `ConversationReconciliation.test.ts`。项目预览保留本地 HTML 的隔离渲染与表格自己的滚动区域；旧 `.ppt` 只读提取当前活动幻灯片顺序/文字，绝不当作完整 PowerPoint 排版。

简约的思考强度弹层使用按钮和显式指针滑块，不走原生 `input[type=range]` 或 `<details>` 的拖动路径。按同一档不写入，按不同档只提交变化；取消、失焦、收起或切换会话均释放捕获。回归时先按住左键至少 1.5 秒，保持零移动并检查合成画面，再测拖动和重启持久化。主窗口真正发生渲染进程崩溃时，由主进程提供手动重开入口；不要自动重发消息或循环重载。

当前数据库为 schema 12。升级已有库会先在原库旁建立 `.pre-v12-backup-*.sqlite` 并逐步迁移。协作运行时校验 schema 11 至当前版本的持久运行表。恢复演练、对应构建、真实桌面入口与性能样本见[本轮验证记录](docs/VALIDATION_1.3.91.md)。实验启动入口为 [run-experimental.cmd](run-experimental.cmd)；对应正式制品与更新 SQL 见第 124 节。

光轨的会话场景与粒子由窗口壳层持有。输入、滚动、回复、打开设置和切换工作面均沿用该场景。普通／精简场景目标60／30Hz，粒子目标30／24Hz，与简约Cubes共用单个显示帧时钟；缓存几何、色板及指针边界，按真实间隔推进，不追补迟到帧，持续压力先减线段或粒子。电池或受约束设备使用精简预算，实际呈现仍受Chromium与设备节流或暂停影响，目标不是实测帧率。光轨选择「静态背景」或「关闭动效」时保留当前画面。简约Cubes完整预算且确认接电时目标60Hz；电池／未知电源、宿主受限、低性能、减少动效或隐藏时目标30Hz。两档都按62个CSS像素的间距平铺小方块，降档只限制活动格数，不重排或放大网格。不因输入、滚动、历史或审批冻结，减少透明度／高对比／强制颜色及关闭动效时静止。标题、局部控件与独立3D仍保留各自暂停门，不能套用常驻背景规则。设置的边距和对话的阅读边距透出同一层，正文和文件预览拥有独立阅读底色。

## 124. 2026-12-04 / 1.3.91 Windows x64 本地发布交付

本节属于包外记录。中英文内嵌手册、更新日志、发布说明和 Supabase 部署指南在构建前定稿；不向随包文档回写安装器自身哈希。安装、更新与 Magpie 分别使用独立的文件。公开下载留给维护者上传，SQL 留给管理员核对直链后执行。

当次日志与校验清单位于 `.impeccable/review/release-1.3.91-20261204-9bef1e84/`。`previous-candidate/` 保存第 120 节的同名旧 EXE、blockmap、更新 ZIP、两个校验文件、Magpie 插件和 SQL，复制前后均已核对 SHA-256。`experimental-out.csv` 保存本轮截图使用的隔离源码构建的 127 个编译文件，供与实际发布包比较。

根目录 `package-win.cmd --check` 通过 13,895 项资源预检。随后无参数执行 `package-win.cmd`，首次退出码 0。Electron 45.2.1、electron-builder 26.18.0，构建目录为 `%LOCALAPPDATA%\MingshenHarness\BuildCache\windows-1.3.91-juZwHP`。项目交付目录为 `apps/desktop/release-artifacts/`。

| 交付文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.3.91-x64.exe` | 377514290 | `489f5ae9926680ace835b6ca6e980e0252e303d13dac76b27f74d73d25b2a865` |
| `MingshenHarness-1.3.91-x64.zip` | 377467843 | `1e2a44c3e238f7ea2799cadb97c06f42f3ab75e8986db059e592267ffb98588d` |
| `MingshenHarness-1.3.91-x64.exe.blockmap` | 392087 | `b14cf8841cd39e6e693f5de81187a6b7415b1a1e989b31bf8c4011ee18d8b57c` |
| `MingshenHarness-Magpie-Agent-1.3.91.zip` | 7326 | `a6e18708dd0c2d2b8866583c2a0f3a95231ec1fda95b6cc52a3f1dcb406fd41d` |
| `supabase/publish-release-1.3.91.sql` | 3562 | `8e1138b7d1e001686b3e48185d0738c6d21a5097c9804f3f518cab1cae99120b` |

外层更新 ZIP 根部仅有上表安装器一份，解出后与单独交付的 EXE 完全相同。配套 `.zip.json`、`.zip.sha256` 和发布 SQL 均与外层 ZIP 实测值一致。SQL 的 `v_download_url` 留空时在写表前中止，发布管理员上传后填写公开 HTTPS ZIP 直链，再执行脚本。Magpie 插件的三个成员与当前插件源码、安装器内置副本逐字节相同。

包内的 `FileVersion` 和 `ProductVersion` 均为 `1.3.91`，安装器的 Authenticode 状态为 `NotSigned`。静态解包确认 x64 主程序、932 份资源及 ASAR 中的 127 个编译文件与构建目录匹配，62 份内嵌文档与发布源文件一致。构建与复核期间 15,461 个输入的内容一致，详情见 `source-freeze.json` 和 `artifacts-audit.json`。验包工具首次读取签名时遇到 PowerShell 模块加载冲突，显式使用同一 Windows PowerShell 自带的 Security 模块后完成检查。干净 Windows 安装、升级与卸载留待独立环境实际验证。线上附件与 Supabase 发布记录由维护者发布。

README 的三张公开图片取自隔离配置中实际运行的 1.3.91 客户端，使用本地演示对话、项目和用量。简约图含提问、一次 `read_file`、答复与代码，光轨夜间图含顶端 Dock 与自然出现的 Haiming 签名，光轨日间图含累计及近七天用量。原始窗口 PNG 经无损 WebP 转换。实拍配置、原图与退出记录见 `product-screens.json` 和 `product-desktop.json`。截图用实验构建 `b7f425d0-a2ce-487d-9e56-82e64e4c5629` 的 127 个编译文件与正式安装器内的对应文件路径、大小和 SHA-256 全部一致，详见 `out-comparison.json`。

Node 单并发运行 40 个文件，398 项通过。最终 `pnpm typecheck` 和 `pnpm lint` 退出码均为 0，Biome 检查 930 个文件，报告三处既有 `useTemplate` 信息提示。安装器双语向导编译测试 7/7 通过。完整 Vitest 首跑 5,552 通过、2 失败、18 跳过，一处为中英更新日志的旧候选断言，一处为恢复用例超时。更新日志断言改为核对两种语言的实际发布引言与摘要，两文件原配置定向复验 28/28。随后完整单 worker 运行 5,553 通过、1 失败、18 跳过，失败的编辑诊断用例在 5,027 毫秒触发原有 5 秒限时。打包后同文件 39/39，通过该用例耗时 1,279 毫秒。各次的 JSON、进程退出码与耗时分别保存在本节证据目录。

打包后按原配置完整复验，421 个文件中 418 个执行通过，3 个文件整组条件跳过。共 5,572 项，5,554 通过、18 条件跳过、0 失败，退出码 0，耗时 545.651 秒。编辑诊断用例本次耗时 1,011 毫秒。报告 `vitest-postpackage.json` 的 SHA-256 为 `f3413bbb389d3ec0501f7978abf186b9849382b605fab31ad766bdab69f0d64b`。README 的 53 处本地链接及图片引用指向 35 个有效目标，5 个页内导航各命中一个锚点。

## 125. 2026-12-04 / 1.3.92 源码实验版：智能体团队、调度与纯色主题

本节只记录当前工作区的实现边界和交接路径。1.3.92 先通过根目录 [run-experimental.cmd](run-experimental.cmd)
交给用户验收；不生成新的 Windows 安装器、更新 ZIP、Magpie 插件 ZIP 或发布 SQL，也不修改第124节中的
1.3.91 制品、SQL、公开截图或其哈希。实际构建身份、桌面入口、性能数字、失败与环境跳过项由本轮
[验证记录](docs/VALIDATION_1.3.92.md)在最终源码冻结后填写；本节不以静态源码或定向测试替代验收证据。

### 智能体团队

团队定义和运行快照位于 `apps/desktop/src/shared/agent-team.ts` 与
`apps/desktop/src/main/agents/agent-team-service.ts`，控制与编辑入口位于
`apps/desktop/src/renderer/src/components/AgentTeamControls.tsx`、`AgentTeamEditor.tsx`。
只有 Code／Work 主会话显示团队控件，ChatAgent、快捷对话和实际子会话沿用原边界。每个团队引用 1–8 个
已启用 Agent／SubAgent profile，保存名称、说明、全队规则、成员职责和成员规则，最多保存40个团队；重复、
缺失、停用或模式不兼容 profile、长度超限和 revision 冲突均拒绝写入。`保存并启用`和`仅保存`是分开的操作，
取消不写入，删除悬空绑定须明确关闭或另选团队。

输入区模型行下方提供开关、团队选择和配置。启用开关本身不发请求；下一次发送在主会话创建真实团队运行，
按捕获的 revision 为每名快照成员走现有 `spawn_subagent`、并发队列、审批、取消和工作区写入保护，主 Agent
收取成员结果后汇总。运行期间编辑定义不改写快照；排队消息保留入队 revision。配置或选择改变后，旧队列项会被
阻断，需删除该项并按新配置重新加入队列，不能静默套用新规则。成员规则是模型指令，不扩大权限、联网、文件范围、只读策略或递归委派能力。持久设置使用
`agentTeams.definitions`、`agentTeams.session.<sessionId>` 和 `agentTeams.run.<runId>`，不新增用户表列。

### 任务调度面板

调度面板直接提供任务收件箱、计划流程图和执行泳道。其余八个视图通过「更多视图」打开。运行与调用用时集中在泳道、耗时火焰和相应事件的详情中。`ModelPicker` 和设置中的 `ProviderSetup` 共用 `lib/model-catalog.ts` 的供应商与模型搜索，使用原有配置 ID 选择和保存。对话沿用各入口的模型资格，设置也可查找已拉取的模型 ID。

共享合同位于 `apps/desktop/src/shared/scheduler.ts`，主进程查询和有界详情位于
`apps/desktop/src/main/scheduler/task-scheduler-service.ts`，IPC 位于 `team-scheduler-ipc.ts`，
渲染入口位于 `TaskSchedulerPanel.tsx` 与 `TaskSchedulerVisuals.tsx`。用量首页顶部和空对话首页均可打开
调度面板；面板只观察和导航，不复制审批、停止、重试或执行链路。它从真实运行、会话、计划、工具和团队快照
组成单 Agent、有 SubAgent 与团队任务，列表摘要先行，详情按选中运行懒加载。

面板提供任务收件箱、Agent舰队、计划流程图、并行分支、团队成员、耗时火焰、工具网络、交接记录、执行泳道、
事件线路和工作负载11种视图。筛选支持任务类别、实际状态和文字搜索；keyset分页每页最多40条，详情最多128个
事件、80个子运行、200个计划步骤和128个认领，事件负载总预算2MiB，单事件64KiB，图示最多24项；超限显示
截断提示。关闭或切换面板会清理订阅并拒绝迟到结果覆盖新选择，长会话不随面板刷新加载全部正文。Beautiful UI
Flowchart和Cult workload为公开结构／信息参考，Affect UI九个页面仅作付费视觉参考；本地组件不携带付费源码、
商店示例数据或虚构Token／成本／成功状态。公开来源与适配边界见
[团队与任务调度架构说明](docs/AGENT_TEAMS_ARCHITECTURE_1.3.92.md)及[第三方声明](THIRD_PARTY_NOTICES.md)。

右上「刷新任务」重读有界列表和选中详情，列表在途禁用；底部「更新于」仅随最近成功列表的generatedAt更新，
失败保留旧数据与时间并提示。同query刷新保留列表DOM、筛选、选择、图输入和展开状态，不整块切换loading；
换query／页码不暂用旧行，迟到结果拒绝覆盖。相关事件按1.2秒合并、忽略token delta，隐藏时记dirty、可见后处理，
在途事件排到请求后，无固定轮询；计数缓存最多5秒。这些结构检查不是桌面无闪烁或性能已达标的证明。

### 独立模式会话与工作区快照

顶部Code／Work／Chat由App.tsx的changeAgentMode与lib/agent-mode-session-selection.ts导航到各模式独立会话，
分别记忆最近访问。首次优先当前工作区同模式已有主会话，再选该模式其他主会话；没有则显示目标模式空首页，
通过原有入口创建。不把空闲Code／Work会话原地改模式，不改变原profile。其他会话运行、准备发送、审批／提问、
排队或压缩不全局锁定导航；草稿、附件、队列、pending send、运行和停止目标仍按sessionId隔离，切换不取消任务。
未保存计划／消息／文件、工作站离开、会话批量管理与退出保护保留，不能以并行导航绕过。

SnapshotSettings.tsx在设置「运行轨迹」文件快照区提供默认true的「自动创建完整工作区快照」，持久键为
workspace.snapshotPreferences={autoCreate}。关闭仅跳过下一次尚未准备的潜在修改前整目录副本，已开始复制不取消；
有界Git基线、受管理文件检查点、恢复前安全快照、数据库备份与已有记录不变。SnapshotService、snapshot-actions.ts
及ChatView的内置命令路径支持空闲Code／Work（含可交互子会话）使用/snapshot或/菜单手动创建，不要求Git，
Chat隐藏slash。主进程按持久会话工作目录解析真实路径，保留活动／父任务／审批、写入、恢复及重叠目录互锁。
成功显示实际文件数，设置中查看／恢复；不得描述为整盘备份或保护绕过。worktree会话仅对已建立的实际worktree
创建手动快照；未建立时提示先运行一次任务，不复制源项目、不为快照新建worktree，准备期与ensure后均检查捕获／恢复互锁。

### 两仪、魅紫与光轨修复

`apps/desktop/src/renderer/src/v139/solid-themes.css` 定义 `liangyi`（日白／夜黑）和 `meizi`（日粉／夜深暗
荧光紫）全工作台令牌；两者不挂载 Cubes、Orbit 三场景、粒子、视频文字、独立3D或空生图装饰。按钮、卡片
和思考等级菜单保留有界的 hover／focus／Spotlight／菜单反馈，并遵守禁用、减少动效、高对比、强制颜色和
隐藏窗口门。`SolidActionButton.tsx`、`SolidReasoningMenu.tsx` 与 `lib/solid-theme-effects.ts` 不注册空闲循环。

纯色空首页只有标题轮换：WorkspaceHome.tsx、lib/home-title-rotation.ts、lib/home-solid-title-visuals.ts与
v139/home-solid-title-visuals.css复用十一条中英短语，首句固定后随机袋遍历；fold／split／blur／text-type／
shuffle／decrypted六效果逐袋覆盖且避开相邻重复。每段2100ms加650ms停留，最多96字素，仅DOM／CSS，
打字与解密单timeout有限更新，不注册Canvas、全帧循环、React逐帧state或后台电源订阅。仅前台空首页挂载，
当前会话运行、disabled／creating／locked、草稿／IME／选区、隐藏／离屏与显示偏好保护时全文静态，不消耗
未完成袋项；不依赖sceneEnabled／backdropIdle／backdropBudget，不因其他会话运行暂停。简约／光轨原组合不变。

`orbit-material.css` 的日／夜卡片令牌继续是朱红橙／青紫霓虹反射，旧冰蓝玻璃不应覆盖新材质；窗口根节点、
正文、Diff、审批和危险确认不做倾斜。光轨三种背景继续由窗口壳层共享帧时钟常驻，输入、流式、历史、设置和
面板切换不把背景误暂停；简约空首页全幅 Cubes，有内容会话中央纯白／纯黑、两侧方块渐隐相接，运行期间仍保留两翼。

HomeBrand.tsx与lib/home-signature-motion.ts保留每新空会话15%签名及Logo菜单显隐；所有主题菜单显示／重播
播放一次1900ms本地原创七path书写，完成静态。不因其他会话busy、关闭3D或未知电源直接跳过，仍服从关动效、
系统显示偏好和窗口隐藏门。简约／光轨前台零画布生图的五随机场景及固定6槽图片拖尾，不被其他会话busy、
backdropIdle或当前生成计数停掉；App的studio ambient与ImageStudio emptyEffectsActive单独作用，flow配置
pauseOnInteraction:false仅供生图。创建画布、离开、真实弹窗／drop、显式偏好、可见性及电源保护仍暂停或清理；
两仪／魅紫继续无空生图装饰。该有限例外不能传播为所有文字或3D无条件常驻。

### 导入长尾、摘要预算与CTX

context-compaction-service.ts及repository.ts按有界最近历史恢复，完整保留最新用户输入和工具闭合边界；仅确证
导入来源的超长旧assistant／user纯文本可用带省略标记的首尾摘录，中段明确未参与摘要，原记录不改不删。
满8段或摘要工作预算满可走常规主／备候选和分片重整基线，不永久锁住；普通recent追加仍用主模型一次逻辑摘要，
传输重试另计。来源锚不可信、最新输入／固定提示不可装入、工具未闭合或压缩失败仍安全停止；不提交失败阶段
半截摘要，已经提交的完整检查点保留。该修复的真实集成结果由VALIDATION记录，不从定向断言推出全量通过。
完整观测并闭合的大工具组仅在无漏读／摘录且预留完整15%摘要预算后仍可入主窗时走常规主／备分片；否则
安全停止。forceThroughSeq令有缺口／摘录的重整至少推进到最早闭合证据边界，不将临时摘录冒作原始tail。

独立压缩请求输入按压缩模型自身窗口，生成与合并提交的摘要合计仍按主模型15%工作预算；
compaction-summary-segments.ts及compaction.md明确所有保留分段合计20%外层硬上限，不提高原有15%额度。
mainLimit约束主模型最终估算输入≤85%主窗，余量给主模型输出，不在85%中再扣一次15%。ContextMeter的
summaryTokens行是历史摘要估算子集，CTX总数另含近期消息、系统提示、工具等，不承诺压缩后总CTX≤20%。

### 数据、版本与验证交接

数据库 schema 保持 **12**。首次调度请求由专用 Worker 的短生命周期维护连接创建派生索引；实际查询使用只读连接，主进程不执行调度 SQL。
不新增用户表列，不执行发布 SQL，不迁移或清理真实用户库。版本门 `scripts/check-release-version.cjs` 将当前源码及
内嵌文档锁定为1.3.92，历史1.3.91只允许出现在 README 明确标记的截图、下载、Magpie 和验证链接区域；
`DESIGN.md`、README、中英文手册、发布说明、检查单、变更日志和 Magpie 源码说明均按实验版身份区分旧制品。

交接时依次运行版本门、插件／团队／调度定向测试、类型与 lint、完整源码回归、根实验构建和桌面自然入口。
验证记录必须把源码检查、业务断言、截图／像素、性能、构建身份、清理状态、失败和环境边界分别记录；不能用
第124节的正式包或本节的目标帧率替代本版证据。用户验收前不提交、推送、上传、发布或生成1.3.92正式制品。

## 126. 2026-12-05 / 1.3.92 Windows x64 本地正式交付

用户最新指令为「开始打包，然后给我1.3.92的sql和release简介」，更新第125节此前仅交付实验版的阶段边界。
本轮生成本地安装器、更新ZIP、Magpie插件、发布SQL和中文发布简介，没有提交、推送、上传、发布Release、执行云端SQL或覆盖安装。
README、中英文内嵌手册、变更日志、发布说明、检查单及Supabase部署说明在构建前同步正式版身份；
旧版产品截图保留1.3.91标注，QunaAPI推广链接保留。协议修订号仍为`2026-11-04.3`，数据库schema仍为12。
下列记录属于包外证据，不向已经冻结的随包文档回写安装器哈希。

证据目录：`.impeccable/review/release-1.3.92-20261205/`。打包前冻结15,530项输入，
`source-freeze.json` SHA-256为`63a9fa0f682b57f577f7b02e38e8c980ea0380cde4b8d80f2f37d16f048b4bad`。
根`package-win.cmd --check`通过13,895项资源与生产依赖预检。首次完整根CMD构建在builder二次部署
`d3dcompiler_47.dll`时六次EPERM退出1，失败缓存`windows-1.3.92-2urAMc`和日志保留。
未关闭防护、改ACL、修改官方二进制或绕过校验；重新执行同一根`package-win.cmd`自然退出0，
成功缓存为`%LOCALAPPDATA%\MingshenHarness\BuildCache\windows-1.3.92-elkABC`，Electron45.2.1、
electron-builder26.18.0。不能记为根CMD首次单次通过。构建前后冻结输入集合与内容一致。

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `apps/desktop/release-artifacts/MingshenHarness-1.3.92-x64.exe` | 377676354 | `8acf16912b9ea964fdcce8400fdb7df59e826bae072ae621fda387dc1a795934` |
| `apps/desktop/release-artifacts/MingshenHarness-1.3.92-x64.zip` | 377630100 | `de32c3b690f522a84d482d4d5570e80174c142375f097e75da46b0e8047defee` |
| `apps/desktop/release-artifacts/MingshenHarness-1.3.92-x64.exe.blockmap` | 392856 | `df556824ab4c9ef0154f08cceb17dc5a81412808f89e267eaff607c32b3fd452` |
| `apps/desktop/release-artifacts/MingshenHarness-Magpie-Agent-1.3.92.zip` | 7454 | `a915100ca37e18adfaf2a4b4b54a3695381f46fd3f962454aea83093cf649000` |
| `supabase/publish-release-1.3.92.sql` | 4326 | `dfd957ccbdf36810a0d7d4ddf2d076a579f2e017f9347a206e9263b07aea2c4f` |
| `apps/desktop/release-artifacts/RELEASE_NOTES_1.3.92.zh-CN.md` | 3359 | `52fe20f33fed0fb355aeca9902741dd67beb95dce77a197351e2b9183ac2ba7f` |

外层更新ZIP只含一份对应安装器，解压字节与独立EXE一致；`.zip.json`、`.zip.sha256`、独立PowerShell哈希和SQL一致。
SQL沿用既有事务、URL前置保护和单版本upsert结构，`v_download_url`故意留空，必须填上传后的公开HTTPS更新ZIP直链；
未填时在INSERT前中止。SQL只做静态模板与制品一致性核对，没有PostgreSQL或Supabase执行证据，不改schema/RLS/RPC权限。
Magpie ZIP的三个成员与插件源码及安装器内副本一致。中文简介为包外独立文件，详细双语说明为`docs/RELEASE_1.3.92.md`。

静态NSIS解包通过，x64主程序和935份资源逐字节对应win-unpacked；ASAR内131个编译文件、13,842份提示资源及676个
unpacked文件清单通过检查，65份内嵌文档与冻结源文件相同。安装器FileVersion/ProductVersion均为1.3.92，
Authenticode状态为`NotSigned`。`artifacts-audit.json` SHA-256为
`8d43f91f4f59998a3044324aa004798d68a16066ad55855c5f3ea710d36eb181`。
另与已验收实验构建`aff1188a-a44f-4764-81b1-933d6c1cef9d`的原始收据核对：125个renderer文件、
main/index.js与三份preload均逐字节一致，见`experimental-output-comparison.json`；两个调度worker编译文件另随ASAR审计。

本轮发布门/插件/打包定向Node42项、安装器视觉与双语NSIS隔离编译7项、变更日志Vitest两文件11项通过。
`pnpm typecheck`、`pnpm lint`（980文件，三条既有RTF字符串风格提示）、版本门及diff空白检查均通过。
此前最终源码完整Vitest5,856通过/18条件跳过及Node412通过、自然桌面和性能测量仍以本版验证记录的对应构建为准，
不冒称本轮重新全跑。本轮未启动安装器或打包后的应用，也未做干净Windows安装、覆盖升级或卸载；静态解包与
源码编译文件一致性不是这些行为的替代证据。仍不承诺任意硬件、超大负载或真实付费供应商无故障。

## 127. 2026-12-06 / 1.4.00 源码实验候选：版本身份、可信完成与结算恢复

当前交付身份为 **1.4.00 源码实验候选**。根包、桌面包、`APP_VERSION`、ACP 默认身份、根实验入口、
Windows 打包入口和随包 Magpie 源码均报告 1.4.00；数据库目标 schema 为 13。1.3.91／1.3.92 的安装器、
更新 ZIP、Magpie ZIP、SQL、哈希和截图仍属于历史正式发布，不得改标或复用为本版证据。本轮不生成或上传
1.4.00 安装器、更新 ZIP、独立 Magpie ZIP、发布 SQL 或云端发布记录，交付入口仍是 `run-experimental.cmd`。

README 首屏、设计规则、用户手册、变更日志、实验说明和检查清单已统一为 1.4.00 实验候选；README 的历史截图、
历史下载、历史团队架构与历史 Magpie ZIP 位于显式 `stable-*` 标记区。当前 Magpie 试用直接选择
`integrations/magpie-agent-mingshen-harness` 源码目录，不声称已有 1.4.00 独立 ZIP。版本身份与文档差异完成后，
以下定向检查通过：

```text
node scripts/check-release-version.cjs
  Current release version audit passed: 1.4.00

node --test scripts/check-release-version.test.cjs
  28 tests passed

node --test integrations/magpie-agent-mingshen-harness/agent.test.mjs
  4 tests passed

git diff --check
  exit 0
```

Magpie 测试覆盖包元数据与显示版本一致、导出 `pluginVersion` 与元数据一致、连接清单导出身份、
模型去重／数量上限、动态上下文窗口以及最大输出不超过窗口；200K 未被写死。此节只证明本子任务的
身份、文档、插件导出与定向测试，不证明 Runtime／Goal／Verification 已完整接线，不替代类型、Lint、
完整回归、生产构建、四主题桌面回归、性能测量或 `run-experimental.cmd` 最终桌面验收。根目录版本同步时
若继续修改版本门、文档、插件或交接内容，必须重新运行上述检查。

工具结果证据的生产 writer 已接通：`app-services.ts` 创建并注入 `ToolOutcomeEvidenceService`，
`chat-service.ts` 在目标绑定运行收尾时评估当前运行中可唯一核对的 `command_exit`／`test_result` 结果，
`tool-outcome-evidence-service.ts` 通过 `SqliteToolOutcomeEvidenceStore` 写入
`source_kind = 'tool_outcome'` 证据关联；缺失、重复、畸形或不匹配的结果保守记为未知。当前
`tool-outcome-evidence-service.test.ts` 定向测试为 1 文件 10/10 通过，但只证明 writer 与服务路径，
不证明最终冻结构建上的真实事件流、桌面端到端恢复或完整验收；这些结果仍待根任务提供。

schema 13 将目标、验收标准、证据关联、完成判定、持久验证记录、计划／团队绑定，以及以
`runtime_runs` 为外键的 `run_settlements` 结算账本并入同一次升级。正常收尾按
`pending_effects → tools_settled → processes_settled → office_settled → verification_settled →
team_settled → claims_settled → checkpoint_settled → runtime_settled → completion_settled →
session_settled → queue_settled` 顺序推进；每步使用 revision CAS/fencing，Runtime 结算后冻结真实终态意图。
工具或进程是否已发生无法确认时只能进入 `needs_reconciliation`。应用源码已把恢复入口接到
「设置 → 快照与轨迹 → 中断结算与安全恢复」：`SettingsDrawer.tsx` 渲染 `RunSettlementRecoveryPanel.tsx`，
preload 暴露 `run-settlement-recovery:list/resolve`，`main/index.ts` 注册 IPC，`app-services.ts` 注入
`RunSettlementReconciliationService`。页面只列出持久账本中需要核对的运行；提交要求 8–1024 字符核对依据和
显式确认，并重新校验 revision、持久阶段、Runtime 终态和队列头。未知队列派发必须针对当前精确 `itemId` 与
`requestId` 单独确认“未发送”；确认只解除派发标记，保留正文、附件和配置快照，自动发送保持暂停，不重放消息。
Runtime 缺失、仍在运行、会话不一致、队列证据不完整或状态无法安全观察时继续阻塞。当前 5 个恢复定向测试文件
69/69 通过，但没有恢复面板渲染测试或真实 Electron 故障注入，不能宣称桌面故障恢复已验收。未知派发不能作为
可重放成功；队列中 `sending` 但没有已接纳 run 时保持不确定。未完成账本还阻止 session 删除和保留清理。
重启恢复只能从已持久确认的边界继续，不能先显示 idle/delivered。

schema 12 升级到 13 前生成 `.pre-v13-backup-*`；schema 1–11 保留此前逐级迁移创建的 `.pre-v12-backup-*`，
并在 schema 13 前另生成 schema 12 的 `.pre-v13-backup-*`。中间迁移已提交后失败时，旧 `.pre-v12-backup-*` 可低于
当前版本；现行校验允许 schema 1 至当前版本范围内有效备份复用，`.pre-v13-backup-*` 仍严格要求 schema 12。新库直接创建到 13，
不生成空库升级备份；`restore-database-backup.cjs` 只接受 schema 1–13 并建立独立恢复副本，不激活或降级活动库。
1.3.x 程序不能打开 schema 13 数据库。
纠偏后的恢复副本专项为 8/8 通过，覆盖 schema 10、11、12、13 原样复制及未来 schema、损坏库、外键、
活动 journal 和覆盖已有文件等拒绝路径。恢复服务／IPC／preload／持久证据 5 文件 69/69 通过。
中英更新日志定向检查 5/5 通过。当前 1.4.00 资源预检尚未重跑；历史 1.3.91／1.3.92 的 13,895 项只作对照，
不是本版证据。每个真实退出边界
与恢复写入边界的桌面故障注入、长对话／大仓库最终性能、完整回归、生产构建和根实验入口验收仍须在最终源码上
重新取证。

计划重放边界已补强：重复准入会重新核对不可变 run／snapshot 绑定；检查点保存当时精确的计划绑定；
恢复同时提供中断快照与之后经用户确认的当前计划。缺少绑定的旧检查点继续兼容，存在但畸形、缺失或漂移的绑定
失败关闭；恢复 CAS 保留合法的旧“检查点缺失”路径。SubAgent 终态发布也改走与普通运行相同的
queue-settled 回调和重试边界。本轮不改 schema 13。定向回归 4 文件 114/114、`pnpm typecheck` 与
Biome 4 文件检查通过；`runtime-governance.integration.test.ts` 另见 6 项既有结算夹具失败（35 项中 29 通过），
需在最终结算冻结构建中处理，不能据此宣称完整结算闭环已验收。

历史中间完整 Vitest 收据 `.impeccable/review/v1400-final-vitest.json` 为 6,102 通过、59 失败、19 跳过；
失败包含 Windows junction `EPERM`、超时，以及受保护写入恢复、Office 审批、验证重试和 IPC 错误码等断言差异，
不可全部归因于环境。上述 29 通过／6 失败的 Runtime Governance 定向结果也只是当时源码的记录。
根实验入口桌面验收 `.impeccable/review/v1400-desktop-acceptance-2026-12-06T07-18-07-375Z-82547bdc/result.json`
在中间构建 `b73f0654-61a6-4322-abbc-44f549dc573b` 上 `success=false`，smoke 退出 1，等待 Goal 进入
`delivered` 时超时；206 项检查、66 张截图和 75 次本地模型请求仅表示执行量。该次应用自然退出 0 是独立的
退出收据，不代表桌面验收通过。同期 `desktop-smoke/failure-diagnostic.json` 显示命令验收证据为 `unknown`，
原因是未找到与该运行精确绑定的命令调用，不能仅增加超时时间视作修复。两份失败收据保留为历史中间证据，
不代表最终源码状态，后续复验应另行记录。

## 128. 2026-12-07 / 附件历史分页、编辑重发与实验候选复验

用户截图中的带图消息被展示为巨大内部 JSON/Base64，并进入只读分段原文。根因是附件载荷被计入 2 MiB
正文页预算。`repository.ts` 的消息分页改在 SQLite 投影中分离附件载荷与元数据，原文分页仅呈现正文与附件摘要，
不将完整 Base64 先读入主进程拼接。旧附件缺名称、MIME 或大小不符时按合法 Data URL/Base64 实际内容归一化，
保留文档提取结果、本地路径与页图片；原始数据库消息不回写。普通附件形状 JSON 仍为正文，不能误转为附件。
编辑重发从原始记录恢复附件，保留预览与提示。`v1392-desktop-smoke.mjs` 已新增超过 2 MiB 的历史带图夹具，
将逐项检查正文分离、编辑／重试、保留附件和供应商实际收到的图片字节数及 SHA-256；此时尚未运行该桌面用例。

最终源码稳定后的受控并发完整 Vitest 为 495 文件通过、3 文件跳过，6,494 项通过、18 条件跳过、0 失败；
附件分页 41/41、附件与聊天联动 7 文件 151/151、两套类型检查、全仓 Biome 1,079 文件通过。
根 Node 脚本 44 文件 449/449、Magpie 4/4、宿主 pnpm 补充 3/3、版本门与版本测试 28/28 通过，收据在
`.impeccable/review/v1400-node-scripts-magpie-20261207-120145/`；完整 Vitest 日志为
`.impeccable/review/v1400-attachment-final-vitest-20261207.log`。桌面编排 23/23 与 smoke 语法检查通过。
`run-experimental.cmd --check` 和本轮 `package:check` 退出 0，实际检查 13,895 份资源、生产依赖和 1.4.00 版本，
不是借用历史同计数。此前无限并发 EPERM、并行修改期间两项大小断言失败与历史桌面失败均保留，不作为本轮结果。

当前下一步是根任务独占运行 `node scripts/v1400-desktop-acceptance.mjs --run-after-root-clearance`，
由根 CMD 构建并自然启动当前候选，再完整核对 Goal、附件编辑重发、16 格四主题、性能与退出收据。
桌面通过前不能宣称已全量验收。继续遵守 1.4.00 实验交付边界，不生成安装器、更新 ZIP、独立 Magpie ZIP 或发布 SQL，
不触碰真实用户数据库，不回滚已有工作区修改。

## 129. 2026-12-07 / 附件编辑重发与 1.4.00 实验候选桌面验收

本轮修复了历史带附件消息被当作巨大 JSON/Base64 文本的问题：分页投影只返回正文与附件元数据，载荷按需读取；
旧格式会按真实 Data URL 字节归一化，普通“看起来像附件 JSON”的正文仍按普通文本保留。编辑重发从原始消息恢复
附件，正文可修改，附件不会被重复追加或写回原 SQLite 记录。重复提交命中同一幂等运行时，主窗口与 QuickChat
会查询并合并真实 Runtime 收据，不把已完成运行错误恢复为 running，也不会让查询期间到达的终态被旧回执覆盖。

`repository-message-page.test.ts` 28/28、`run-state-snapshot.test.ts` 9/9、定向类型检查与 Biome 检查通过。
验收脚本补齐 `execFile` 异步调用、嵌套旧附件夹具字节统计，并在窗口显示时调用 `restore()`，避免 Windows
最小化状态让 visibility 夹具误报。

最终根入口验收：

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

证据目录为 `.impeccable/review/v1400-desktop-acceptance-2026-12-07T07-24-15-026Z-0ed2928d/`。本次通过真实
Electron 的附件历史编辑重发、普通 JSON 正文负例、文件预览、四主题 16 格、窗口隐藏／恢复、目标合同、
全局 SubAgent 模型和并行任务检查。仍只交付 `run-experimental.cmd` 实验候选，不生成 1.4.00 安装器、
更新 ZIP、Magpie 独立 ZIP 或发布 SQL；干净安装、覆盖升级、卸载、真实付费供应商和 GA 发布仍未验证。

## 130. 2026-12-07 / 1.4.00 本地正式制品、GitHub 更新分流与旧客户端 SQL 桥

用户本轮明确要求从 1.4.00 起自动读取 GitHub Releases，并生成本版 Windows 安装器、配套 Magpie 插件和旧客户端发布 SQL。
本节取代第 127–129 节中“仅实验候选、不生成制品”的当前状态描述；第 127–129 节仍保留当时的历史阶段记录，不回写成正式包证据。

更新器已按安装版本分流：`1.3.92` 及更早版本继续请求 Supabase `mingshen_get_latest_release_v2`（未部署时仅 404 回退旧 RPC）；
`1.4.00` 及更高版本只请求 `https://api.github.com/repos/SkyH1aa/MingshenHarness/releases/latest`。GitHub 路径要求非草稿、非预发布
稳定 Release，tag 与唯一 `MingshenHarness-<version>-x64.zip` 一致，资产已上传、大小有效且带 GitHub `sha256:<64>` digest；GitHub
失败不会回退 SQL。下载仍复用原有 HTTPS、重定向、大小、SHA-256、ZIP 路径／CRC／PE、安装器版本与交接校验。
更新器定向 Vitest 为 2 文件、46/46 通过；版本门为 28/28 通过。未请求真实 GitHub Release，线上 digest 仍待发布后核对。

本轮最终根 `package-win.cmd` 在文档和随包插件身份冻结后自然退出 0，构建缓存为
`%LOCALAPPDATA%\MingshenHarness\BuildCache\windows-1.4.00-NxZYof`，Electron 45.2.1、electron-builder 26.18.0，
未配置代码签名证书，保持既有未签名 NSIS。资源预检在本轮构建中通过 13,895 项；afterPack 逐项验证通过。
`1.4.00` 的 `1.4.00` 文件名由打包脚本恢复，避免 electron-builder 将 `1.4.00` 规范化为 `1.4.0`。

最终发布目录 `apps/desktop/release-artifacts/` 实测如下（哈希由本轮输出重新计算，不复用早期候选）：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| [MingshenHarness-1.4.00-x64.exe](apps/desktop/release-artifacts/MingshenHarness-1.4.00-x64.exe) | 378013668 | `1790e2d43ec7ab0a032f39c83684bfd56d1f798250e20477adb32e178382063e` |
| [MingshenHarness-1.4.00-x64.zip](apps/desktop/release-artifacts/MingshenHarness-1.4.00-x64.zip) | 377968349 | `5739e12488409b86be801ddfc21ff45de63dd07da998ffb2d79917fd487e3d91` |
| [MingshenHarness-1.4.00-x64.exe.blockmap](apps/desktop/release-artifacts/MingshenHarness-1.4.00-x64.exe.blockmap) | 392905 | `8507c179296e80db3314f6288d236a8736cf8a349013f3e9dd8c87909d13c16d` |
| [MingshenHarness-Magpie-Agent-1.4.00.zip](apps/desktop/release-artifacts/MingshenHarness-Magpie-Agent-1.4.00.zip) | 7602 | `c0c3afadd86905a11714f1f994ae0247cf9145cabbde94d96e9e40978c2cf26e` |
| [publish-release-1.4.00.sql](supabase/publish-release-1.4.00.sql) | 3051 | `bd60468a6706e589194e56007587936e4348aac3daaa7812bc67848be337e676` |

更新 ZIP 根目录只有 `MingshenHarness-1.4.00-x64.exe`，解压字节与独立安装器逐字节一致；`.zip.json` 与 `.zip.sha256` 均为
`377968349` 和 `5739e12488409b86be801ddfc21ff45de63dd07da998ffb2d79917fd487e3d91`。Magpie ZIP 只有
`package.json`、`agent.js`、`README.md` 三个成员，均与源码逐字节一致。此前不同内容的 1.4.00 Magpie 候选包已移至
`.impeccable/review/replaced-MingshenHarness-Magpie-Agent-1.4.00-20261207.zip` 留证，未覆盖或删除。

本次重建后的独立制品审计确认 NSIS 内 938 份资源与 `win-unpacked` 一致，收据为
`.impeccable/review/v1400-final-20261207-repack-nxzyof-artifacts.json`（7,478 字节），其 SHA-256 为
`2522ddcc69b6b5f206fce0b44eeefa2c9061c137cae083ccaea88fb31a6f5538`。当前 `app.asar` 为 267,954,993 字节、SHA-256
`8a867294a126db42d4f7fbf93070ba578cbd42363a1cc1e353f2b93e878ffeab`，包含 30,783 项；安装器
`FileVersion`／`ProductVersion` 为 `1.4.0`，Authenticode 为 `NotSigned`；文件名与发布身份保持 `1.4.00`。

新增 `supabase/publish-release-1.4.00.sql`：版本为 `1.4.00`，URL 固定为
`https://github.com/SkyH1aa/MingshenHarness/releases/download/v1.4.00/MingshenHarness-1.4.00-x64.zip`，包格式 `zip`，
大小 `377968349`，SHA-256 为 `5739e12488409b86be801ddfc21ff45de63dd07da998ffb2d79917fd487e3d91`，notes 低于表的 1000 字符上限，
并保留原事务、URL／哈希／大小校验、幂等 upsert 和末尾查询。SQL 只桥接 1.3.92 及更早客户端；本轮未创建 GitHub Release、
未上传任何资产、未执行 Supabase SQL。发布顺序仍是先创建稳定 tag `v1.4.00` 并上传同名资产，核对 GitHub Asset digest 与本地值，
再由维护者手动执行 SQL。

文档已同步为正式 1.4.00：README、双语用户手册、双语变更日志、发布说明、发布核对清单、验证记录、Supabase 部署说明和
Magpie README/运行时提示均区分“本地已打包”“线上尚未上传／未执行 SQL”和“干净安装、覆盖升级、卸载、签名、真实付费供应商尚未验证”。
随包文档必须与最终源码同包；后续若再次修改 README、内嵌 docs 或 Magpie 源码，必须重新执行 `package-win.cmd`、插件打包、哈希和 SQL 同步。

本轮新增与重跑的交付检查：

```text
update-service/update-download Vitest: 46/46
version gate + Magpie/package tests: 34/34
package-win.cmd --check: 13,895 resources passed
package-win.cmd: exit 0, installer + update ZIP generated
update ZIP member/installer/sidecar audit: passed
Magpie ZIP three-member/source audit: passed
SQL URL/size/SHA static match: passed
```

未宣称正式安装器已启动、干净安装／覆盖升级／卸载、线上 GitHub API、代码签名或 Supabase 执行；这些必须由发布者在实际发布环境单独验收。

## 131. 2026-12-07 / 1.4.01 源码实验候选：失败对话恢复与版本收尾

用户报告模型请求报错停止后，重新编辑、重发原消息或发送新消息全部失败。根因不是消息存储损坏：最终失败请求写入了
终态 `model_retry` 活动；若此前模型流还输出了部分文件工具参数，也会写入“准备编辑/删除”和“未完成工具请求已丢弃”的活动，旧生产结算观察器把这些 UI/准备轨迹当成没有工具 call/result 的孤立工具副作用，将运行留在
`needs_reconciliation`。未完成 settlement 又使 `isSessionBusy()` 持续为真，`chat:rewrite` 与新发送被
`RUN_SETTLEMENT_INCOMPLETE` 拒绝。

修复将 `model_retry` 限定为精确内部重试回执；文件工具活动只有在同一调用 ID 下出现完整的准备活动与固定丢弃终态、且没有持久工具调用或派发记录时，才判定为未执行的部分请求。缺任一端、活动 ID/标题/kind/状态不符、或存在真实 call/result/outbox 时仍阻断。启动恢复服务仅对 Runtime 终态为 `failed`、阻塞原因只包含允许的内部重试/部分文件工具活动名、且重新执行 `verifyEffectDomains()` 后确认所有 durable effect 域均已结算或未使用的旧记录自动恢复。恢复保留正文、附件、失败结果与会话错误状态，不重放消息，也不把
失败运行改写成成功；其他 reconciliation 原因或仍存在真实副作用的记录继续阻塞。

本轮同时处理 1.4.00 安装后首次启动可能黑屏、关闭重启才恢复的问题。主窗口显示请求不再直接撤下启动展示层；只有原生
`isVisible() && !isMinimized()`、同一窗口代际和 Renderer 连续两帧绘制确认同时成立，才揭示主窗口。4 秒后备入口只把主窗口
显示在启动层后方，8 秒启动展示上限只记录诊断并请求安全显示，均不绕过首帧门。文档重载、渲染进程重建和窗口替换会清除旧
绘制确认。非关键 Magpie 上下文同步和工作区 Agent 配置发现移动到首帧之后，单个启动数据任务超过 30 秒会进入可重试错误
界面，避免无限停在空白加载。该修改解决的是源码启动顺序和阻塞点，尚未用历史 1.4.00 安装器重放用户现场；最终 1.4.01
自然实验启动仍需观察启动层、首帧和主窗口顺序。

当前身份为 **1.4.01 源码实验候选**。根包、桌面包、`APP_VERSION`、ACP 默认身份、实验入口、Windows 打包入口和
Magpie 源码报告 1.4.01；协议修订号仍为 `2026-11-04.3`，schema 仍为 13。1.4.01 已生成本地试用安装器、更新 ZIP
和独立 Magpie ZIP，但尚未上传 GitHub Release，也未生成或执行发布 SQL。1.4.00 的本地制品和 SQL 保持原字节、哈希与版本身份，
SQL 未执行。从安装版 1.4.00 起，常规更新改由 GitHub Releases 完成；1.3.92 及更早版本继续依赖旧 SQL 桥。

当前定向证据：

```text
5 focused settlement/retry files: 81/81 passed
5 focused startup first-paint files: 64/64 passed
release version gate tests: 29/29 passed
pnpm typecheck: passed
Biome on affected source files: passed
git diff --check: passed
```

Runtime Governance 集成测试覆盖部分 `write_file` 参数流耗尽重试后的会话解锁、原文重试、再次失败后的编辑重发和后续新消息；观察器测试覆盖完整合法的重试/丢弃回执、畸形或孤立活动、字段缺失、以及存在未完成真实调用时继续阻塞。Legacy 恢复成功用例关闭并重开隔离数据库；真实未结算工具仍阻塞。

2026-12-09 又按用户导出的 1.4.00 日志修复了第二条死锁链：claim 心跳过期后，当前 run 的旧认领没有进入恢复集合；随后 uncertain 命令无法被结算，形成 `PLAN_CLAIM_CONFLICT → effect is uncertain → RUN_SETTLEMENT_INCOMPLETE`。现在心跳失败会把精确的 `plan-claim:<claimId>:<claimVersion>` 登记为不确定效果；恢复集合包含当前 run 及 canonical 父子会话中的 stale/cancel_requested 认领并按 ID 去重。当前 run 自己的过期认领只允许在成功只读证据、用户确认、活动命令/工具/清理/租约复核和 CAS 通过后释放，未完成步骤只回 `pending`，不重放工具、不标完成。结算观察器可在同一 session 的 resolver run 中读取释放回执，但仍要求 `affectedRunIds` 明确包含目标旧 run，并继续校验 resolver call、question、answeredAt、evidence、choice/result 与精确 call ID；错误 run、空证据或错误 session 仍 fail closed。最终逐文件串行重跑的 5 个恢复/结算测试文件 **126/126** 通过（治理集成36、计划认领恢复47、结算观察器30、恢复集成5、恢复服务8），`pnpm typecheck`、五个受影响文件的 Biome 检查及 `git diff --check` 通过。旧的 137/137 统计已被验证记录更正；该轮未重新打包 1.4.01 制品或 SQL，真实 Electron 日志回放、安装/升级与极端负载仍未据此宣称完成。

启动首帧定向测试覆盖启动层寿命到期不盲拆、4 秒后备、原生可见与 Renderer 双帧联合门、文档重载清除旧确认、30 秒启动
任务超时和 preload 通道；当前完整 `pnpm typecheck` 已通过。此段“仍未验证”记的是本地制品生成前的候选阶段。最终生产构建、
资源预检与静态制品审计已在本节末补记。真实 Electron 首次启动黑屏复现、失败恢复故障注入、完整 Vitest／Lint、四主题布局、
长对话／大仓库／多 SubAgent 性能及自然退出仍未验证，不能据此宣称 1.4.01 全量验收完成。详细证据与未完成项见
[1.4.01验证记录](docs/VALIDATION_1.4.01.md)和
[发布核对清单](docs/RELEASE_CHECKLIST_1.4.01.md)。

2026-12-08 的 1.4.01 缓存优化已进入源码，不只是文档同步，也不改 schema 或发布制品。主聊天路径把动态运行引导、团队 leader、
插件文本、Token Saver 与实时 Goal 从稳定 System Prompt 移到普通 user wire context；`BeforeModelRequest` 省略 `position` 仍保持
兼容默认 `before`，显式 `after` 才把变化内容放到请求尾部。会话级 `ModelWireContextLedger` 的 `stage()` 只投影，只有实际请求
开始后的 `commit()` 才保留已发送内容，在兼容作用域内跨工具轮和后续用户轮按真实消息锚点追加；成功压缩、编辑重写历史、
删除会话或供应商／端点／协议／Key／模型／缓存用途变化会弃用旧覆盖层。压缩预算与 Token Saver 共用已提交 ledger，推测估算
不提交。每个用户运行使用独立 `GatewayTurnState` 锁定并复用首个有效 `x-codex-turn-state`，不同运行不复用，关闭 affinity 时
不发送旧状态；v2 `prompt_cache_key` 隔离供应商、规范化端点、协议、实际 Key ID、该 Key 所用 secret 的 SHA-256 指纹、模型、
缓存配置、用途和会话，同一 Key ID 下替换 secret 会轮换缓存域，原始 secret 不进入键或诊断；显式开启的 `session_id` 仍要求
网关按实际鉴权凭据隔离并保持强粘性。缓存与请求上下文定向回归 6 文件 **308/308** 通过，`cache-diagnostics` 的消息原子
前缀与历史改写负例 **23/23**，`GatewayTurnState` 专项 **20/20**、重试与实际凭据绑定 2 文件 **80/80**，插件声明与 Hook 兼容
另有 2 文件 **80/80**；`pnpm typecheck`、受影响文件 Biome 和
`git diff --check` 通过；没有发起付费供应商请求，也没有命中率或账单证据。

### 1.4.01 本地试用打包与静态验包（2026-12-09）

用户明确要求先生成本地试用安装器与配套 Magpie 插件，不写本轮 Release 简介、不上传发布、不生成或执行 SQL。
根目录 `package-win.cmd` 完整自然退出 0；Electron 45.2.1／electron-builder 26.18.0，构建缓存为
`%LOCALAPPDATA%\MingshenHarness\BuildCache\windows-1.4.01-VmUQrS`。13,895 项生产资源预检、版本门和生产构建通过；
版本与 Magpie 定向测试 35/35 通过，`package-win.cmd --check` 通过。随包文档及 Magpie 三文件已在最终构建输入中同步；
打包后逐项对照当前源码、实际 BuildCache 内容与发布目录副本；无代码签名证书，未运行安装器。

最终可交付文件位于 `apps/desktop/release-artifacts/`：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| [MingshenHarness-1.4.01-x64.exe](apps/desktop/release-artifacts/MingshenHarness-1.4.01-x64.exe) | 378042374 | `829901134b6d175d737816d7c387ff430d708b4d5b80962ad100c937d7dcd3ed` |
| [MingshenHarness-1.4.01-x64.exe.blockmap](apps/desktop/release-artifacts/MingshenHarness-1.4.01-x64.exe.blockmap) | 392583 | `903144d4ac71cec6344bdc6bcb5bf6a45d93e1ae663f48debe808fc011eba710` |
| [MingshenHarness-1.4.01-x64.zip](apps/desktop/release-artifacts/MingshenHarness-1.4.01-x64.zip) | 377996536 | `003079dd70f33a0030707fbfbe8b58d4c784baeb43545b605e4f31666f5f8ca7` |
| [MingshenHarness-1.4.01-x64.zip.json](apps/desktop/release-artifacts/MingshenHarness-1.4.01-x64.zip.json) | 218 | `a0ebda597c94e98c18e04501cbd0768f5fcd019d31059f0ac4184bfa062f063b` |
| [MingshenHarness-1.4.01-x64.zip.sha256](apps/desktop/release-artifacts/MingshenHarness-1.4.01-x64.zip.sha256) | 97 | `5aa00382032fd28b4875e83294a9e8aa0d169ffc7493c92c0ac539c95e9bf199` |
| [MingshenHarness-Magpie-Agent-1.4.01.zip](apps/desktop/release-artifacts/MingshenHarness-Magpie-Agent-1.4.01.zip) | 7847 | `09ad20c004202f0d627255d9922464ee948ae4e291daad8fa62c7a022e52eb26` |

最终审计收据 `.impeccable/review/v1401-postbuild-20261209-artifacts.json` 为 7,520 字节，SHA-256
`50ecc344eacbe89c96701a07e497845831d0e6c810bce5af8e2bcad039046d5f`。独立后构建输入快照覆盖 15,667 个文件，
`.impeccable/review/v1401-postbuild-20261209-source-freeze.json` SHA-256 为
`47184f0abc145df8d8a8261846aa2637ae2135be6b4245f43dfa1f144c43b91b`；该快照标记为后构建比较基准，不冒充打包前源码
冻结证据。审计将当前编译输出、随包文档/提示词/SDK/native/TencentDB/Magpie 资源与 `win-unpacked` 对照；最终构建目录与
发布副本的 EXE、blockmap、ZIP、两个 sidecar 五项大小及 SHA-256 相同。更新 ZIP 只有根目录同名安装器，其 SHA-256 与独立
EXE 相同，两个 sidecar 的版本、文件名、大小与摘要一致。Magpie ZIP 恰含 `package.json`、`agent.js`、`README.md`，均与源码
逐字节对应。7-Zip 静态审计确认安装器 NSIS 内的 1,013 个应用文件（含主程序宿主与 941 个资源）和外置 extraResources
与 `win-unpacked` 逐项大小及 SHA-256 一致；没有执行安装器。`app.asar` 为 267,989,295 字节，SHA-256
`8d9eb9cdf8a99e71b4e561fb5ddbc9d9df1a4f637c6b22fd19868a45414a2ed7`，包含 30,783 项。外部版本身份为 `1.4.01`；
Windows PE 的 FileVersion／ProductVersion 经 electron-builder 规范化为 `1.4.1`，Authenticode 为 `NotSigned`。

1.4.01 尚未上传或发布 GitHub Release；本轮未新增 Release 简介，没有生成或执行 1.4.01 SQL。完整 Vitest／Lint、
真实安装与覆盖升级、首次启动黑屏复现、自然退出和极端长对话／大仓库性能仍不是本次制品静态核验的范围。

### 2026-12-09 / 恢复查询假阴性与完成证据收尾

复核用户提供的 `MingshenHarness-1.4.00-logs-2026-12-09T10-36-58-447Z.json` 和截图后确认：日志能证明 stale plan claim、`PLAN_CLAIM_CONFLICT`、不确定命令副作用和 `RUN_SETTLEMENT_INCOMPLETE` 的死锁链，但没有成功的 `recovery_decision`，也没有“没有可恢复记录”的原始事件。因此该提示只能作为恢复查询假阴性处理，不能据此断言持久记录不存在。

本轮继续收紧 1.4.01 完成恢复：候选和 Goal 投影仅接受 `primary`/`resume` 关联，忽略 `subagent`；已完成运行从同一 run 的持久 `assistant_message` 事件恢复 `response_only` 证据；仅缺少 `manual_confirmation` 时才写入 `MANUAL_EVIDENCE_PENDING`；失败、中断和策略阻断运行直接生成终态完成判定，不再错误延期。恢复仍按目标 `runId` 限定。

本轮证据：完成恢复、结算复核、恢复面板和恢复集成定向测试 34/34；Runtime Governance 40/40；计划认领恢复 50/50；结算观察器 42/42；结算恢复集成 5/5；结算恢复服务 8/8；合计 179/179。`pnpm typecheck`、受影响文件 Biome 和 `git diff --check` 通过。现有 1.4.01 安装器、更新 ZIP 和 Magpie ZIP 是修复前源码生成的本地试用制品，本轮未重打包；没有上传 Release、生成或执行 SQL。真实 Electron 用户库回放、安装/升级和极端负载仍未验证。

### 2026-12-10 / 1.4.01 安装器重打包

按用户要求重新生成包含最新恢复修复的 1.4.01 本地安装器。首次 `package-win.cmd` 在复制 Electron `d3dcompiler_47.dll` 时遇到 `EPERM`，失败构建缓存保留；未修改 ACL、防护、官方二进制，也没有删除缓存。第二次根 `package-win.cmd` 完整退出 0，缓存为 `%LOCALAPPDATA%\MingshenHarness\BuildCache\windows-1.4.01-STwawU`，Electron 45.2.1、electron-builder 26.18.0；生产构建与 afterPack 资源验证通过，打包内 `package:check` 和单独 `package-win.cmd --check` 均通过 13,895 项资源、依赖与版本预检。

最终制品位于 `apps/desktop/release-artifacts/`：

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| [MingshenHarness-1.4.01-x64.exe](apps/desktop/release-artifacts/MingshenHarness-1.4.01-x64.exe) | 378040993 | `827bcd802e95d0ea8224ecfba07f6e208237bd8272437f52945b617fccc37f7c` |
| [MingshenHarness-1.4.01-x64.exe.blockmap](apps/desktop/release-artifacts/MingshenHarness-1.4.01-x64.exe.blockmap) | 392777 | `4c45ca60d8d607e64bbb74ced84ccb7aa77e652cb4da34ccd31db871aa55d59f` |
| [MingshenHarness-1.4.01-x64.zip](apps/desktop/release-artifacts/MingshenHarness-1.4.01-x64.zip) | 377995312 | `9f50571fa202e464c0927c042bd4afe92a3c22acfb97dcd2b11384a0833e6cf1` |
| `MingshenHarness-1.4.01-x64.zip.json` | 218 | `40f62d85ce5c72539fa3a10110067cafc6c2899e80cc22bf367ab535fa9ce09c` |
| `MingshenHarness-1.4.01-x64.zip.sha256` | 97 | `bbba6498cc7eeebe10a698234bc42d96ef5cd5d0c1c0d5ec2a6fc1f206993060` |
| [MingshenHarness-Magpie-Agent-1.4.01.zip](apps/desktop/release-artifacts/MingshenHarness-Magpie-Agent-1.4.01.zip) | 7847 | `09ad20c004202f0d627255d9922464ee948ae4e291daad8fa62c7a022e52eb26` |

更新 ZIP 只含根目录同名安装器，解压后与独立 EXE 逐字节相同；JSON sidecar 的版本、大小和 SHA-256 与 ZIP 匹配。EXE 与 BuildCache 输出一致，blockmap 按 electron-builder 的规范化 `1.4.1` 缓存文件名核对后与交付副本一致。Magpie ZIP 与当前三个源码文件一致并安全复用。PE FileVersion／ProductVersion 为 electron-builder 规范化后的 `1.4.1`，Authenticode 为 `NotSigned`。没有运行安装器、上传 GitHub Release、生成或执行 SQL；真实安装、升级、首次启动与极端负载性能仍未验证。

### 2026-12-10 / 安装后启动、未响应与上下文高估修复续接

收到用户最新报告后，按供应商实际 usage 与 Codex 固定提交 `f9a8ca295af6025577cde8b01ba7cf16c079852f` 的上下文边界核对：旧计数在有效 usage 后仍取整段本地历史估算的最大值。现在 CTX、自动压缩和发送前预算统一使用 `providerUsed + max(0, currentLocalEstimate - baselineLocalEstimate)`，以供应商完整输入及实际输出为锚点，只估计后续新增。有效正数 total 优先，零／缺失 total 可回退输入加输出；缓存读取只在输入中计一次。128,624 若为完整用量，在 200,000 中是 64.312%，未达 170,000；供应商若只显示输入，仍须计入实际输出。无有效回执时继续显示估算，不改写原始消息或 usage。

快照版本为 3，计数算法版本为 4，schema 仍为 13；验证通过的旧高估快照可重新校准。发送校准绑定实际凭据指纹、模型、提示词、工具、历史和检查点，历史重写或作用域变化使旧值失效。准备历史仍受 8 项／24 MiB 预算，另保存最多 128 个轻量锚点，在缓存淘汰后接收有效 usage，避免同步重读超长历史。锚点的基础估算不含临时 steering／collaboration 尾消息，生产链路在请求前持久化它们后只计一次。持久 CTX 恢复本身无法仅凭相同 Key ID 识别 secret 轮换，实际发送仍按凭据指纹重新校验；不能宣称该恢复边界不存在。

启动先显示轻量展示层，再同步初始化本地服务；独立原子偏好 sidecar 兼容旧设置。主 App／QuickChat 按需加载，首帧不依赖完整业务数据，非关键索引与发现推迟到首帧后。主窗口可信双帧 ACK 前暂时关闭后台节流，ACK 后恢复，预揭示重载重新获取保护。原生可见、当前主 frame 与窗口代际校验不变，4 秒／8 秒后备均不绕过绘制门。preload 不再早于通道注册发起 power IPC；Composer 草稿生命周期同步安装，避免退出等待 30 秒。流式主进程按 16–33 ms／最多 512 项合批，Renderer 按可见 rAF／隐藏 250 ms／最多 1,000 项刷新。正文增量、终态 barrier 和活动首次出现的位置保留；600／800 个内存 SQLite 流式增量全部保留，事件写入降至 36／56 次。

长历史实测还发现内部压缩进度与完成回执被误当真实孤立工具。观察器仅接受精确内部 ID、会话／运行、状态、标题、时间和成对进度，畸形活动与真实工具冲突仍阻断；历史恢复重验持久效果域并按 revision／phase CAS 结算，保留原终态。

最终定向上下文／恢复／发送预算／缓存／主与渲染批处理为 **6 文件、252/252**（上下文 **96/96**），日志 `v1401-context-batching-final-p2-20261210.log`；结算／恢复 5 文件 **183/183**，Windows 链接类 15 文件 **347/347**。完整类型检查、全项目 Lint（1,088 文件）通过。完整 Vitest 的一轮结果仍为 503 文件 465 通过、35 失败、3 跳过；6,728 项 6,593 通过、117 失败、18 跳过。后续定向通过不能写为最终全仓一次全绿。

最终自然实验构建 `7af84d9f-e1d1-486b-998e-03121df15c9d` 共 146 文件、61,622,446 字节，产物清单 SHA-256 `900a847f81dc096df936b6a53cd853fb478ce8f453921834d70d30b9e5f13caf`。简约／光轨分别以 6,000 条合成历史、270 段正文和 12 次可信输入顺序实测，消息各持久化一次、成功结算、自然退出 0；输入至双帧 P95 为 10.6／14.8 ms，帧间隔 P95 为 8.4／4.3 ms、最大 12.6／12.5 ms，Renderer >=50 ms 长任务与连续阻塞窗口均 0。常驻背景 canvas 有连续变化，侧栏／顶栏／Git 面板非计时变化为 0。这是本机 Ultra 9 275HX／32 GiB、特定合成场景的 Renderer 定时结果，不是物理 FPS、所有设备或超大真实旧库保证。

自然启动收据 `.impeccable/review/v1401-startup-smoke-1796911238883/result.json` 的冷启动、同 profile 热启动、关闭展示 sidecar、`--updated` 加不同 cwd 四项通过，显示耗时约 2.67–3.40 秒，GPU 崩溃／未响应窗口 0，自然退出 0，未切换用户输入桌面。初次 profile 停在同意页；完整业务性能由独立流式测试覆盖。**另一轮同一最终构建冷启动仍出现两次 GPU `0xC0000005` 访问冲突**，更早两轮各三次，失败收据均保留。无 dump／fault module 可归因，不能由四项通过推断已修复 GPU。安装模板静态核对仍为 per-user／不提权、通过开始菜单快捷方式 `ExecShellAsUser` 启动，未发现可证明的权限或 cwd 差异；真实 NSIS Finish 页没有执行。同步旧 schema 大库迁移仍未测量，不把安装器现场根因或全量稳定性宣称关闭。完整收据路径与 Codex 源码引用见 [1.4.01 验证记录](docs/VALIDATION_1.4.01.md)。

上述源码启动和安装器模板静态检查后，又确认 electron-builder 默认 Finish 页运行按钮会经 Shell 打开开始菜单快捷方式。当前工作树覆写 `customFinishPage`：显式把当前目录设为 `$INSTDIR`，直接执行安装目录下 EXE，更新安装保留 `--updated`。`node --test scripts/installer-visuals.test.cjs` 为 8/8，makensis UI-only fixture 编译通过，新增断言覆盖 Finish callback／路径／cwd／更新参数。上下文与恢复用例 124/124、受影响文件 Biome 和完整 typecheck 通过。它仍不是 NSIS 安装后真实点击 Finish 的证据；GPU 间歇性崩溃未被此路径改变或解释，新包与 `win-unpacked` smoke 结果待后续追加。

此前 `STwawU` 安装器是本轮修改前制品，需要在文档与源码冻结后重新生成并静态审计；后续最终制品及解包应用启动证据另行追加。保留用户数据、正式安装目录和历史制品，不执行 NSIS、上传、SQL 或新 Release 简介。

### 2026-12-12 / 1.4.01 弹窗响应与重载实验版

本次用户要求先交付实验版。最新源码构建 `9b93f813-ae9e-419f-9191-ab8ce8e12b9c`，使用根 `run-experimental.cmd` 验收。设置不再预读全部归档，轨迹元数据按快照分页，单条详情展开后分段读取。优化模型目录、命令面板、悬浮菜单定位、重复刷新、插件归属和无本地通配符的项目指令读取。保留物理路径别名与子会话归属检查。复现隐藏重载卡在启动层，业务导入等待改为最多 250 ms，真实双帧 ACK 要求不变。

完整类型检查、Biome 1,101 文件、差异检查、实验入口检查通过，定向 Vitest 445 通过、3 跳过，脚本 14 通过。隔离桌面隐藏重载及简约／光轨弹窗 161 项检查通过，126 次计时交互，无可见窗口挂起。简约首次命令面板仍记录到 57 ms 长任务。四主题各 6,000 条历史、270 段输出和 12 次输入通过。收据、失败记录、时间分布及未覆盖范围见 [验证记录](docs/VALIDATION_1.4.01.md)。本轮未重打正式安装器，真实 NSIS Finish、间歇 GPU 访问冲突和用户现场重负载未验证。

### 2026-12-12 / 结算恢复和弹窗最终实验版

截图中的失败运行显示正常回复后仍留下 `project_memory` 宿主活动，旧结算记录无法推进，持久 Session 仍被渲染成运行中。没有读取或写入用户数据库。结算观察器现在只接受与运行、会话、id、标题、状态、时间、详情格式和唯一性精确匹配的项目记忆收据；旧版失败运行仅在此收据有效并且当前所有效果域无副作用时按 revision／phase CAS 自动恢复。缺失、重复、异常记忆收据或未结束的真实工具仍阻止恢复。保留原失败终态、历史消息，不重发请求与工具。启动接入现有 `recoverStartupState()`，用户现场真实旧库并没有载入这个隔离测试。

修复结算观察器在没有 uncertain 工具结果时按需跳过跨会话轨迹恢复扫描。有限七次本机查询基准中位数从 49.11 ms 降至 1.50 ms，只反映同域数据库观测耗时。命令面板状态、快捷键和入口按钮改由独立触发器管理，避免开闭时重新渲染大型 App 或重算首页背景空闲状态；简约／光轨的面板、键盘操作和输出中弹窗都在实际可见隔离 Electron 窗口通过。性能验收保留一次简约空闲首次设置打开附近的 56 ms Renderer 长任务；没有在本机复现可见窗口挂起，不将其推广为所有电脑零卡顿保证。

冻结实验候选 `b560f182-a1ba-4b44-973f-cc1ffa77bd18`，150 文件、61,660,761 字节，清单 SHA-256 `2972a71d397a8495e57cf88fb6e9945be0e2e763d6e96fb546372fba482116df`，renderer HTML SHA-256 `6d4675ee57297a6e4ca959f03cafe49f0efd44bbe31c2bbc139f8de3ca211c79`。修复版只通过 [run-experimental.cmd](run-experimental.cmd) 交付；此前 1.4.01 安装器和 Magpie 包不含此构建。定向回归 27 文件 462/462、typecheck、Biome 1,101 文件、脚本 14/14、`run-experimental.cmd --check` 通过。可见隔离 Electron 的弹窗修复通过 166 项；简约／光轨各自 6,000 条历史流式测试输入至双帧 P95 为 7.3／7.1 ms。完整全仓 Vitest 已知有失败，本节数字仅是定向范围。真实数据库写入验收、所有机器、真实大旧库、安装器 Finish 页、间歇性 GPU 访问冲突未关闭。证据详见[1.4.01 验证记录](docs/VALIDATION_1.4.01.md)。

### 2026-12-12 / 四主题生图素材库操作栏

1.4.01 源码实验版 `adb68407-af3a-4a99-93a1-6caa39078d05` 通过 [run-experimental.cmd](run-experimental.cmd) 启动。`image-studio.css` 让素材库网格按卡片内容确定行高，空间不足时纵向滚动。收起按钮的图标在高亮框中居中，窄栏用两行放下四个操作。`ImageStudioEffects.css` 保持操作区稳定，恢复选中描边。`ImageStudio.tsx` 接通每批 48 张的滚动加载，搜索和全选仍覆盖完整结果，保留已选素材。

`scripts/v1401-image-library-smoke.mjs` 在隔离 Electron 中通过 65 项检查，覆盖四主题日夜、三档窗口、正负提示词回填、取消删除、入画布及 200 张合成素材。生图相关 Vitest 150/150、光轨材质脚本 10/10、类型、Lint 和实验入口检查通过。没有操作用户图库或重打安装器，原生保存对话框未实测。截图及范围见[1.4.01 验证记录](docs/VALIDATION_1.4.01.md)。

### 2026-12-12 / 弹窗首帧补充

设置抽屉改为先绘制外壳与导航、两帧后再挂载当前设置页；生图素材卡增加离屏跳过布局和绘制。构建仍为 `adb68407-af3a-4a99-93a1-6caa39078d05`。同版弹窗专项 166 项通过，首次打开设置从 96.9 ms 降至 44.3 ms，最大帧间隔从 349.9 ms 降至 183.3 ms，输出中无 50 ms 以上长任务；简约／光轨 6,000 条历史流式 P95 为 16.1／8.6 ms、帧间隔 P95 均 4.3 ms、长任务与连续阻塞均为 0。完整范围、收据和仍未关闭的现场边界见[1.4.01 验证记录](docs/VALIDATION_1.4.01.md)新增“弹窗首帧与长对话补充”节。该构建仍是源码实验版，不包含新的安装器、SQL 或发布。

### 2026-12-13 / 1.4.01 公司内测安装包

两次 `package-win.cmd` 均完成生产构建与预检，在暂存 `d3dcompiler_47.dll` 时遇到 `EPERM`，缓存为 `DbERAK` 和 `Kj1PcE`。使用 `D:\NodeJs\node.exe scripts/package-windows.cjs` 续跑成功，缓存为 `%LOCALAPPDATA%\MingshenHarness\BuildCache\windows-1.4.01-EannTw`。独立 `package-win.cmd --check` 通过 13,895 项资源、依赖和版本预检，版本、安装器与运行时复制测试 45/45 通过。

`apps/desktop/release-artifacts/MingshenHarness-1.4.01-x64.exe` 为 378,081,604 字节，SHA-256 `b8457195e06cdce4f83f7b3462d4621a68c9362f26eb6d60da77ef42e8015484`。应用版本为 `1.4.01`，Windows PE 版本为 `1.4.1`，未签名。打包前后 15,689 个输入文件一致。ASAR 中 150 个编译文件与生产构建相同，7-Zip 静态解包核对 1,013 个应用文件（含 941 个资源文件）和外置资源通过。更新 ZIP 仅含同名、同哈希安装器。审计收据为 `.impeccable/review/v1401-internal-20261213-artifacts.json`。本轮未运行安装器、验收安装后首次启动或覆盖升级，未写 Release 简介、上传或生成、执行 SQL。

### 2026-12-14 / 1.4.01 实验版后续修复

构建 `0725f00a-c35f-4141-bb25-de69797e8d93` 已接入停止后编辑重发的计划认领修复、审批通知合并与渲染保护、工作流文档大小及历史零行统计修复。12 月 13 日内测安装器未重打。定向测试 368/368 通过，隔离桌面复验了连续拒绝审批、独立会话写文件和重载后统计。普通 Windows 环境下另测 `allow_once` 回调和原生沙箱写入通过。独立桌面上沙箱进程退出码为 `0xC0000142`，点击允许至写入仍未在同一次桌面测试中通过。原机间歇白屏未复现。收据和验证范围见 `docs/VALIDATION_1.4.01.md` 末节。

### 2026-12-14 / 完全访问与主子 Agent 审批

1.4.01 实验构建 `7deed55b-190f-468b-bbde-d10804fd4fbd` 修复了完全访问下 Agent 配置仍强制询问 `run_command` 的问题。主 Agent、子 Agent 和团队成员统一按当前项目授权处理 Agent 配置及用户应用策略的 `ask`，含已挂起请求。切回请求批准后恢复询问。机器强制审批、插件动作 Hook、禁止项、只读和隔离边界继续生效。20 个文件的定向测试 470/470 通过。独立桌面确认切换权限后两条命令都执行成功，第二条无需审批。证据见 `docs/VALIDATION_1.4.01.md` 同名小节。12 月 13 日内测安装器未重打。

### 2026-12-15 / 未开始的计划导致失败会话无法继续

1.4.01 现在区分保存待办和实际认领。没有认领且冻结计划仅含待开始或终态步骤时，结算可正常完成。旧版误锁的失败会话在启动时按原始错误、运行身份、阶段、快照和全部副作用证据复核。真实未决操作仍阻止继续。编辑重发和分支遇到未结算记录时会指向恢复页面。定向回归 416/416 通过。交付 `package-win.cmd --dir` 免安装构建，未关闭安装版、改写日常库或重打 NSIS。详见 `docs/VALIDATION_1.4.01.md` 同名小节。

### 2026-12-15 / 长回复与流式重连内测安装包

`model-stream.ts` 收到非空正文、思考或工具参数时立即通知恢复。`chat-service.ts` 原位完成 `model_retry` 活动并清除旧详情，工作流和底部状态同步更新。连续失败只在输出超过同一模型请求此前相应通道的最高进度时清零。重放、心跳、空白及用量事件不会增加重试额度。`ChatView`、划词对话与 `MarkdownLite` 对长回复分块渲染并复用稳定前缀，历史记录优先挂载可见部分。超出历史读取上限的助手消息另有分段预览和原文切换。

实验构建 `dde12cf6-47e3-477b-a6c1-2bf4baf48030` 经 541 项定向测试、两组隔离桌面流程及 45 项打包相关测试核验。三次独立断线均从 `1/2` 开始，103,475 字符的混排回复在保存及重新加载后逐字一致。`package-win.cmd` 已完成生产构建与预检，暂存 `d3dcompiler_47.dll` 时遇到 `EPERM`。用 `D:\NodeJs\node.exe scripts/package-windows.cjs` 续跑成功，缓存为 `%LOCALAPPDATA%\MingshenHarness\BuildCache\windows-1.4.01-8TDeAQ`。安装器 SHA-256 为 `89b044db56a0594a704ebed88078ca81b3475e7a68ed1fa1ec30af1578f8611a`。静态解包校验通过，未执行安装或覆盖升级。审计收据见 `.impeccable/review/v1401-stream-20261215-artifacts.json`，实测指标和边界见 [验证记录](docs/VALIDATION_1.4.01.md) 同名小节。

### 2026-12-19 / 运行中补充与后端稳定性内测安装包

`RunSteeringService.get` 返回输入区的实时状态，结束时移除已接入提示，`getForRun` 保留精确运行历史。只能对当前运行中等待接入的手动补充做带版本校验的编辑或撤销。自动目标通知只读，停止、故障和重启后未接入的原文继续显示为“未应用”。`ChatService` 在上下文和附件准备后核对待发快照，首次送出后固定本批内容，重连不会重复入库。启动失败释放当前运行的占用，已接收队列项用运行 ID 核对结算。`providers/response-reader.ts` 集中处理取消和流读取锁释放。

隔离实验构建 `09e364d7-3f5e-4378-b8c7-8ead42e152b7` 完成补充操作、流式重连、长回复保存与重载。`package-win.cmd` 一次成功，缓存为 `%LOCALAPPDATA%\MingshenHarness\BuildCache\windows-1.4.01-BtajoG`。安装器 SHA-256 为 `af41412cc57489a17c839f0e0383cb45a1944ff174fdec5573ba87b3df41c49a`。解包与源文件校验收据见 `.impeccable/review/v1401-steering-20261219-artifacts.json`。测试范围与限制见[验证记录](docs/VALIDATION_1.4.01.md)的 12 月 19 日小节。未改 Release、更新日志、SQL 或独立插件包。

### 2026-12-26 / 1.4.01 GitHub Release 准备

已整理[发布说明](docs/RELEASE_1.4.01.md)与[发布核对清单](docs/RELEASE_CHECKLIST_1.4.01.md)。本地忽略目录 `apps/desktop/release-artifacts/github-v1.4.01/` 含中文粘贴稿、SHA256SUMS.txt 及仅放 EXE、x64 更新 ZIP、Magpie ZIP 的 `upload/`。三份副本与 12 月 19 日构建收据一致，更新 ZIP 内唯一安装器与独立 EXE 相同，插件三项内容与源码相同。版本核对、45 项版本及打包测试、49 项更新测试通过。用 v1.4.00 的解析函数和模拟 GitHub 元数据确认能识别本次版本与 ZIP；不是线上升级验收。

核对时 GitHub 最新稳定版为 v1.4.00，远程 main 仍为 12e849a7。创建 v1.4.01 标签前须先将对应完整源码提交并推送。仍需实测安装完成页启动及覆盖升级。未重打包、安装、提交、推送、创建标签、上传或发布，未生成或执行 SQL。

## 132. 2026-12-26 / 1.4.02 公司内测候选

CodeAgent 和 WorkAgent 通过 `chat/dsh` 的会话、步骤、请求尝试和工具批次运行。ChatAgent 保留独立循环。移植来源与许可见 `THIRD_PARTY_NOTICES.md`。既有数据通过桌面存储服务读取，工作台检查点附加可选的 `agentLoop`。未派发请求可以记为未执行，对已开始或结果未知的操作继续使用恢复屏障，不自动重放。

默认受管写入先创建目标文件检查点。显式选择整目录保护的旧配置继续生效。命令、动作 Hook、格式化器等边界不明的执行仍触发完整快照尝试。保护进程已开始的写入需等待退出和恢复后再释放所有权。参见[内测验证记录](docs/VALIDATION_1.4.02.md)。

### 2026-12-27 / 1.4.02 内测智能体团队与 Bot

Code 和 Work 主会话新增 Bot 身份、记忆、模板、独立对话与任务、群聊、自动化、供应商直连和只读主机配对。旧团队继续支持仅按智能体配置。新增记录使用原 SQLite 设置表，机密通过系统凭据加密。维护入口、权限、导入限制、配对所需的 SSH 转发与恢复方式见[团队 Bot 维护说明](docs/TEAM_BOTS_1.4.02.md)。Orca v1.4.323 移植组件的 MIT 归属见根目录第三方许可。

独立 Bot 分支通过桌面端类型检查，最新定向回归 28 文件 481 项通过、4 项跳过。分批全量检查 516 文件，6,993 项通过、19 项跳过。另有两项基线换行敏感测试失败，分别为主提示词加载和图片工作室 Drift Wall，基线 LF 通过、CRLF 复现。隔离 Chromium 验证建 Bot、记忆编辑、主对话、停用触发器、群聊、接力开关与引用追问。回归覆盖本机群只读点名接力、撤权与直连事件匹配。配对另以本机两个独立进程和两份磁盘 SQLite 数据库实测两轮问答、重启服务、去重及撤销。供应商使用回环 HTTP，测试替代 Electron IPC、模型与系统凭据存储。实际跨机、正式供应商授权、原生 Electron 与安装升级仍待联合验证。

2026-12-27 补充了受限 Orca v1 文本包导出与回导、逐项预览和选择更新、本机图标及首次引导。桌面端 Node 和 Web 类型检查通过。补充定向回归 29 文件 493 项通过、4 项跳过，包含团队、Chat、内置 Skill 与 MCP 隔离。Orca 原版包读写器和隔离 Chromium 验证通过，包含中文最小包、图片裁切、跳过与重开、预览取消、选择性保存和停用规则回导。原生 Electron 文件保存、取消和失败处理随后在集成端验证。详细操作及限制见[团队 Bot 维护说明](docs/TEAM_BOTS_1.4.02.md)。

联合验收保留两条旧换行断言，通过仓库属性将对应源文件固定为 LF。Windows 首次凭据保存只等待加密配置落盘，最长 15 秒，普通 IPC 独立处理。定时回执、接力及远端回复不能借用普通群聊重投权限。配对预检不含正文，主机收件复核。预检获准后并发撤权仍可能收到已发出的文字。两入口的原生桌面与隔离服务验证见[内测验证记录](docs/VALIDATION_1.4.02.md)。
