# Mingshen Harness 1.3.91

## 1.3.91 发布版 / Release 1.3.91

发布文档日期：**2026-12-04**。本版主程序、Windows x64 安装器、更新 ZIP 与 Magpie 连接插件统一为 **1.3.91**。本地发布交付不代表已经上传 GitHub Release 或执行线上发布 SQL；公开下载以 Releases 实际附件为准。安装前请退出应用并保留数据备份，Windows 干净安装、覆盖升级与卸载的实际验证范围见[验证记录](VALIDATION_1.3.91.md)。

Release documentation date: **2026-12-04**. The app, Windows x64 installer, update ZIP and Magpie connector share version **1.3.91**. Local release delivery does not mean a GitHub Release has been uploaded or online release SQL executed; public downloads are limited to actual Releases assets. Quit and retain a data backup before installation. See the [validation record](VALIDATION_1.3.91.md) for the actual scope of Windows clean-install, upgrade and uninstall checks.

简约主题的思考天平恢复低档左沉、中档水平、高档右沉。可直接按住或拖动，也可用方向键调整。空对话首页全幅显示方块；已有内容的对话在回复时、结束后和重开历史时都保持日白夜黑的纯色阅读栏，左右方块继续活动。两翼用静态渐隐衔接阅读面，中央文字区域仍完全不透明，不新增动画循环；空首页保持无遮罩的全幅。方块间距固定为 62 个逻辑像素，切换窗口尺寸或节能模式不会放大。如果主界面渲染进程意外退出，原生对话框提供「重新打开界面」；不会自动重发消息。

Simple's reasoning beam tips left for lower effort and right for higher effort without tilting the pointer target. Empty conversation homes show the full cube field. Once a conversation has content, its center stays white by day or black by night, with moving cubes on both sides, including after a reply finishes or history is reopened. Static edge fades connect the side fields to the fully opaque text area without another animation loop; empty homes retain the unmasked full field. Cube spacing stays at 62 CSS pixels across window sizes and power modes. If the main renderer crashes, a native dialog offers to reopen the interface without resending messages.

从顶部「首页」查看近期与累计 Token 用量，从「项目」单击文件打开预览，从首页或「设置 → 关于」浏览双语更新记录。对话里的工作流展示实际工具、终端、来源、测试及子任务。光轨在顶端 Dock 收纳 Agent 和工作面，日间使用朱红橙，夜间使用深色青紫。对话按会话选择背景，输入区提供 Option Wheel、Cursor Grid 与 Electric Border。[使用手册](USER_GUIDE.md) · [更新日志](CHANGELOG.md) · [验收记录](VALIDATION_1.3.91.md)

Open Dashboard for recent and lifetime token usage, click a project file to preview it, or open the bilingual release timeline from Dashboard or Settings → About. Conversation workflow details show recorded tools, terminal output, sources, tests and child tasks. Orbit combines the agents and workspaces in a top dock. It uses vermilion by day and charcoal with cyan and violet by night, a scene selected per conversation and a composer with Option Wheel, Cursor Grid and Electric Border. [User guide](USER_GUIDE.en.md) · [Changelog](CHANGELOG.en.md) · [Validation](VALIDATION_1.3.91.md)

每个光轨会话选择 Web Threads、Ghost Fibers 或 Aero Shards 中的一种，叠加粒子。窗口在输入、滚动、流式回复和切换工作面时持续绘制，电池或受约束设备减少帧率与场景细节。外观设置可选择静态背景或关闭动效。

Each Orbit conversation selects Web Threads, Ghost Fibers or Aero Shards, with a particle layer. The scene continues during typing, scrolling, streaming and workspace navigation. Battery and constrained devices use a lower cadence and fewer shapes. Appearance settings provide static-background and motion-off options.

### 配套交付 / Distribution

- `MingshenHarness-1.3.91-x64.exe`：Windows x64 安装器 / Windows x64 installer。
- `MingshenHarness-1.3.91-x64.zip`：与安装器对应的更新归档 / Matching update archive。
- `MingshenHarness-Magpie-Agent-1.3.91.zip`：Magpie 配套插件 / Matching Magpie connector。
- `supabase/publish-release-1.3.91.sql`：更新目录发布 SQL，需管理员核对 URL、SHA-256、大小和渠道后手动执行；它不是本地 SQLite 迁移脚本 / Update-catalog SQL for an administrator to review and execute manually, not the local SQLite migration。

首次安装请运行 Windows x64 安装器，按向导完成安装。升级前请保存工作并退出应用（包括托盘实例）。协议修订号维持 `2026-11-04.3`，原子图标与既有数据目录不变；应用启动时如需迁移到本地 schema 12，会先备份旧库。

For a first installation, run the Windows x64 installer and follow the prompts. Before upgrading, save your work and quit the app, including its tray instance. Policy revision `2026-11-04.3`, the atom icon and existing data directories remain unchanged. If migration to local schema 12 is needed at startup, the app backs up the old database first.

## 历史：实验阶段验证 / History: experimental-stage checks

本节保留各实验阶段的原始结果与当时的待办描述；其中“等待体验后打包”等状态已由本页上方的发布交付说明取代。不同阶段的构建身份、失败与限制不改写成发布版通过，也不累加为一轮验证。

This section preserves each experimental stage's results and outstanding-work wording from that time. Statements such as waiting for feedback before packaging are superseded by the distribution section above. Build identities, failures and limitations are not rewritten as release passes, nor combined into one run.

### 前一轮启动与 Diff 基准 / Earlier launcher and diff benchmark

**实验启动入口已验证。** 根目录 `run-experimental.cmd` 在全新实验配置中构建并打开 `index-bpgShKGL.js` 和 `index-EvwTEQDd.css`。Windows 显示缩放 150% 时，800×600 窗口中的协议和手册均居中，左右各留 24、上下各留 40 个逻辑像素。实测从协议、手册进入工作台，重载后在新建会话时进入模型设置，最后正常退出。[验证记录](VALIDATION_1.3.91.md)

**The experimental launcher passed.** The root `run-experimental.cmd` built and opened `index-bpgShKGL.js` and `index-EvwTEQDd.css` with a fresh experimental profile. At 150% Windows scaling, the agreement and handbook both centered in an 800×600 window with 24 device-independent pixels on each side and 40 above and below. The test entered the workspace, reloaded, opened model settings from New conversation and exited normally. [Validation](VALIDATION_1.3.91.md)

**大型 Diff。** 本地审查把 Windows 上的 Git 进程创建移入短生命周期 Worker。使用 95,000 行新增文件，以及有 1,800 处变更的 90,000 行原文件复测，完整分页和取消均通过。七组样本中主进程心跳最大迟到 13.858 毫秒，取消耗时 0.383 毫秒。源码实验验收完成后先交给用户试用，再按体验结果生成对应安装包、更新 ZIP、Magpie 插件和发布 SQL。

**Large diffs.** Local review now starts the Windows Git process in a short-lived worker. Complete paging and cancellation passed with a 95,000-line added file and 1,800 changes to a 90,000-line original. Maximum main-process heartbeat lateness across seven samples was 13.858 ms. Cancellation took 0.383 ms. The user will try the validated experimental build before the matching installer, update ZIP, Magpie connector and release SQL are prepared.

### 历次实验结果 / Previous experimental runs

**前一八项为基线，不是本轮追加的最终通过。** 简约Tech／Blur、光轨打字机／Stroke／Particle、Folder、DriftWall和灰阶Cubes保留真实入口；旧PillNav已改为GooeyNav，标题短语、Cubes预算和生图场景继续扩展。下方较早`index-Bej3yDly.js`／`index-CisSVBa5.css`与八项`index-x-Cp3Tkh.js`／`index-FaCBTRtN.css`结果均保留各自阶段，不移作本轮通过证明。

**The preceding eight effects are a baseline, not final acceptance of the additions.** Simple Tech/Blur, Orbit typewriter/Stroke/Particle, Folder, DriftWall and grayscale Cubes keep real entry points. GooeyNav replaces PillNav while title phrases, Cubes budgets and Studio scenes expand. Results for the earlier `index-Bej3yDly.js`/`index-CisSVBa5.css` and eight-effect `index-x-Cp3Tkh.js`/`index-FaCBTRtN.css` retain their original stage rather than certifying this round.

**先实验验收，用户体验验收后生成本轮安装包与SQL。** [启动本地实验版](../run-experimental.cmd)；主程序与Magpie插件均为1.3.91。只运行隔离实验配置，不启动安装器、已安装程序或发布包。新增范围必须重跑完整源套件并保留条件跳过；最终桌面与性能逐项登记，正式发布未签收。

**Experimental acceptance first; generate this round's installer and SQL after user experience acceptance.** [Start the local experimental app](../run-experimental.cmd). App/connector use 1.3.91 with a separate profile, not an installer, installed app or release binary. Additional scope requires new full source suites with existing skips retained. Final desktop/performance checks remain itemized; formal release acceptance is incomplete.

**前一八项基线完整源回归。** `v1391-liquid-reactbits-final-1796273106939-summary.json`为一次完整默认执行：Vitest356文件、4,803项中4,785通过／18既有条件跳过／0失败，子进程748.250秒；Node30文件241/241、0失败／跳过，77.879秒，两子进程自然退出0。双类型、Biome799文件、1.3.91版本门及13,893资源打包预检通过。总快照保留`sourceUnchanged=false`：6处变更仅为桌面验收脚本和相关测试，业务源码、配置及lock无漂移；不称整仓逐字节冻结，不覆盖当前追加。

**Preceding eight-effect baseline full regression.** One complete default run in `v1391-liquid-reactbits-final-1796273106939-summary.json` passes 4,785 of 4,803 Vitest cases across 356 files, with 18 existing conditional skips and no failures, in 748.250 seconds. Node passes 241/241 across 30 files without failures/skips in 77.879 seconds; both children exit naturally with code 0. Both type checks, Biome across 799 files, the 1.3.91 gate and 13,893-resource preflight pass. The inventory retains `sourceUnchanged=false` for six desktop scripts/related-test changes without product/config/lock drift, not an every-byte freeze or acceptance of current additions.

**新增组件媒体范围。** 真实React／产品CSS的独立Chromium录像已观察简约Video Text→Blur→Tech和光轨Typewriter→Particle→Stroke自然序列，另有日夜／窄窗文字拼图与Cubes两指针像素变化。媒体采用受控AC／关闭3D，不是最终Electron全流程、实体低性能机或整窗GPU性能证明；文件和失败收据都放在Git忽略目录，不成为README图片依赖。详细证据名与边界见[验证记录](VALIDATION_1.3.91.md)。

**Scope of new component media.** Isolated Chromium recordings of real React/product CSS show natural Simple Video Text→Blur→Tech and Orbit typewriter→Particle→Stroke sequences, with day/night/narrow contact sheets and two-position Cubes pixel changes. Controlled AC/3D-off media are not final Electron end-to-end, physical low-end or whole-window GPU performance evidence. Media and failure receipts stay ignored rather than becoming README image dependencies. [Validation](VALIDATION_1.3.91.md) records exact evidence names and limits.

本次收口增加无模型连接页的“先看工作台”；协议和手册仍先确认，新建会话仍要求真实模型。简约／光轨空首页与空会话从“从一句目标开始”（英文为“Start with a goal”）进入十一句中英配对短语，每个新效果开始推进一句，真实会话名留在顶栏。主题从“设置 → 外观与语言 → 界面风格 → 重载并应用”切换，日夜即时切换；完整手工路线见[README](../README.md#quick-start)。

This revision adds **Explore workspace** to the no-model connection screen. Agreements/handbook remain required, and creating a conversation still requires a real model. Simple/Orbit homes start with **Start with a goal** (Chinese: **从一句目标开始**) and advance through eleven paired phrases at each new effect, keeping the real session name in the topbar. Change styles under **Settings → Appearance & language → Interface style → Reload & apply**; day/night switches immediately. See [README](../README.md#quick-start) for the full manual route.

**八项新增前的实验构建与完整源验证。** 根CMD生成 `index-Bej3yDly.js`／`index-CisSVBa5.css`，125文件out清单SHA-256为 `44d2b66ed7ad4dea36f58516d38eed4dede841d9c6681241ec61027427b73593`。完整Vitest350文件中347执行通过、3整文件条件跳过；4,734项为4,716通过、18跳过、0失败，709.500秒。Node27文件205/205，63.681秒；均自然退出0。产品、测试、配置和lock无漂移，总清单因2个桌面观察脚本变化仍记录 `sourceUnchanged=false`。

**Experimental build and complete source checks before the eight additions.** The root CMD generates `index-Bej3yDly.js`/`index-CisSVBa5.css`; its 125-file inventory SHA-256 is above. Complete Vitest covers 350 files: 347 execute successfully and 3 whole files retain conditional skips; 4,716 of 4,734 cases pass, 18 are skipped and none fail, in 709.500 seconds. Node passes 205/205 across 27 files in 63.681 seconds; both exit naturally with code 0. Product/test source, configuration and lock files do not drift; the overall inventory retains `sourceUnchanged=false` for changes to two desktop-observation scripts.

**桌面结果分项，不是全绿。** 同构建录屏已显示光轨两次完整标题循环（49帧／6.981秒、标题框266×45.59375px不变），简约原生AC economy录屏为19帧／2.516秒，字形内1,805／2,947采样像素变化。标题专项随后在最小化／可见性断言超时，整体仍失败待查；其他材质、生图与性能结果继续分别登记。录屏不替代未完成断言，实验配置不代表干净安装。

**Desktop subchecks, not an all-pass result.** Same-build recordings show two complete Orbit-title cycles (49 frames/6.981 seconds, stable 266×45.59375px heading box) and Simple video text on native AC economy (19 frames/2.516 seconds, 1,805/2,947 sampled glyph pixels changing). The title run later times out at the minimize/visibility assertion, retaining an overall failure pending investigation. Materials, Image Studio and performance remain separately recorded. Recordings do not replace incomplete assertions, and an experimental profile does not establish clean installation.

**12月3日较早静态阶段，不是本次最终out：** Node／Web类型、Biome786文件、版本门、diff-check及实验构建通过，213main／2,481renderer／3preload。125文件清单为 `v1391-exp-fOggrjYE-out.json`，SHA-256 `2a7ef9fdfbd9334b68aa7e38733d253c9a1ded84a69391513652b126b9ced815`。

**Earlier December 3 static stage, not this revision's final out:** Node/Web types, Biome across 786 files, version gate, diff-check and experimental build pass: 213 main/2,481 renderer/three preloads. The 125-file inventory and SHA-256 are above; this is not desktop or final full-suite acceptance.

该阶段入口：`index-fOggrjYE.js`、`index-C_ubXp_X.css`、`StartupStepList-Dn3gXl6g.css`。日间空输入文字叠加、短窗草稿后卡片裁切及小工作站按钮日间指针光照已有源码修复；随后又增加标题、输入、背景及首次进入修改，不能用该清单绑定本次最终实验界面。

That stage's entries are listed above. Source fixes address overlapping day-mode empty-input text, starter clipping below a draft in short windows and day-mode pointer light on compact workstation buttons. Later title, input, background and first-entry changes require a new final inventory. Neither this inventory, earlier `v1391-exp-ui-1023-out.json` nor the preceding package freeze binds this revision's final experimental UI.

### 新增效果完整源阶段（后续修复前） / Effect-source stage before the later fix

`v1391-liquid-exp-1796264624767-assessment.md` 登记新增效果后的完整源套件：Vitest349文件（346执行通过、3整文件条件跳过），4,679项中4,661通过、18条件跳过、0失败，613.600秒；Node25文件201/201、0失败／跳过，63.816秒，均自然退出0。运行期间3个桌面smoke入口变动，因此 `sourceUnchanged=false`；该轮实际src、测试、配置和lock无漂移，也未执行那些桌面smoke。该阶段早于后续App.tsx重试与AC economy电源／视频调整，不能称为这些修复后的最终回归；最终复验另记。assessment SHA-256为 `63c2578b3e67b961ba51f2c86b92fbb12ef46ac5bfcb097062ecc6c23fcaef50`。

`v1391-liquid-exp-1796264624767-assessment.md` records a complete source-suite stage after the added effects: Vitest covers 349 files, with 346 executed successfully and 3 whole-file conditional skips; 4,661 of 4,679 cases pass, 18 are conditionally skipped and none fail, in 613.600 seconds. Node passes 201/201 across 25 files with no failures/skips in 63.816 seconds; both exit naturally with code 0. Three desktop-smoke entry scripts change during the run, so `sourceUnchanged=false`; actual src, tests, configuration and lock files do not drift, and those desktop smokes are not executed. This predates the later App.tsx retry fix and AC-economy power/video adjustment, not their final regression. Final revalidation is separate; the assessment hash is above.

### 较早主题阶段完整源验证 / Earlier theme-stage complete source validation

包外收据 `v1391-liquid-final-20261203-validation.md` 登记一次完整默认源验证：Vitest为333文件，330通过、3个整文件按既有环境条件跳过；4,542项中4,524通过、18环境条件跳过、0失败，663.45秒。全部Node脚本／插件测试为25文件、200/200通过、0失败、0跳过，66.461秒；两个子进程及外层运行器均自然退出0。此前13个失败文件及Tencent条件链接断言本次实际通过，不是合并旧全量结果或定向复跑。

The external receipt `v1391-liquid-final-20261203-validation.md` records one complete default source-validation execution. Vitest covers 333 files: 330 pass and 3 files retain existing environment-dependent skips; 4,524 of 4,542 tests pass, with 18 conditional environmental skips and 0 failures, in 663.45 seconds. All Node script/plugin tests cover 25 files and pass 200/200, with 0 failures and 0 skips, in 66.461 seconds. Both child processes and the enclosing runner exit naturally with code 0. The 13 previously failing files and Tencent's conditional link assertion actually pass in this execution; earlier full runs and focused reruns are not combined.

该阶段以普通权限使用Node 24.19.0，只为测试子进程将TEMP／TMP指向专属、预先确认空白的LocalAppData临时目录，保留原配置、断言、超时与跳过条件。旧失败及其未确认的宿主原因仍保留。收据记录运行期间材质CSS与视觉夹具存在变动，不声称视觉源码整轮冻结；CSS最终视觉行为及随后追加的组件源码适配须另有最终静态及桌面收据，不能借本阶段结果预填通过。

That stage uses Node 24.19.0 with ordinary permissions, redirecting only the test children's TEMP/TMP variables to a dedicated, verified-empty LocalAppData temporary directory while retaining the original configuration, assertions, timeouts and skip conditions. Earlier failures and their unconfirmed host causes remain recorded. The receipt notes material-CSS and visual-fixture changes during execution and does not claim that visual source stayed frozen throughout the run. Final CSS visuals and subsequent component-source adaptations require separate final static and desktop receipts; this stage does not prefill their acceptance.

## 发布版功能 / Release functionality

本版集中改进长会话、协作运行时、开发工作区和双主题体验。主程序与 Magpie 连接插件统一为 **1.3.91**；保留原有用户数据、工作目录、文件检查点和原子图标。

This release improves long conversations, collaboration, the development workspace and both interface styles. The app and Magpie connector use **1.3.91**, retaining existing user data, project folders, file checkpoints and the atom icon.

**长会话与流式输出。** 主界面和快捷 Chat 分离流式正文与会话元数据，按会话合批更新，终态以持久消息为准。运行耗时更新隔离在单独组件，不再每秒刷新整个会话侧栏。历史继续自由滚动加载，稳定 Markdown 块复用；新增有界净化 HTML 缓存及数字诊断计数。代码围栏中的 HTML 或公式标记不再误触发整篇解析。真实跨块引用、HTML 和块数学仍以完整解析确保正确性。

**Long conversations and streaming.** The main window and Quick Chat separate streamed content from session metadata, batch updates by session and treat persisted final messages as authoritative. Elapsed-time updates are isolated in a dedicated component instead of refreshing the entire session sidebar each second. History continues to load through free scrolling, with stable Markdown block reuse and a bounded sanitized-HTML cache with numeric diagnostics. HTML or math markers inside code fences no longer force whole-document parsing. Actual cross-block references, HTML and display math retain complete parsing for correctness.

**流式重建与界面恢复。** 修复发送内容反复叠加、回滚的重建问题，按持久快照与实际增量恢复已有消息，不重新发起已接纳的模型请求。主渲染进程意外退出时只提供手动重开界面，不自动重载、重发或把运行中任务标为成功；恢复后须核对真实记录，未保存的界面编辑不保证恢复。

**Stream reconstruction and interface recovery.** Reconstruction no longer repeatedly stacks and rolls back sent content. Existing messages reconnect through durable snapshots and actual deltas without starting an accepted model request again. An unexpected main-renderer exit offers manual reopening only, without automatic reload, resend or a fabricated successful task state. Inspect actual records after recovery; unsaved interface edits are not guaranteed to return.

**开发工作区与审查。** 保留 Git 工作区、分支、当前会话和上一轮四种审查范围。变更树、统计、逐行评论和待发送评论汇总形成完整工作面；文件列表与差异行分批读取，过期响应丢弃，切换时可取消后台工作。大型差异由 Worker 处理，超预算或二进制文件明确提示，不将截断当作完整审阅。项目搜索采用有界扫描与续页，不再把首批结果当作全部结果。

**Workspace and review.** Review retains working-tree, branch, current-session and previous-turn scopes. File trees, change counts, line comments and pending-comment summaries share one workspace. File and diff pages load incrementally; stale responses are ignored and background work can be cancelled on switching. Workers process larger diffs. Binary and over-budget files are identified instead of presenting truncated output as complete review. Project search uses bounded scanning and continuation rather than treating its first batch as the whole result set.

**文件预览。** 单击项目文件打开本地预览；文本和代码可编辑，Markdown、HTML、CSV 可切换源码与渲染，PDF 分页显示，图片与音视频使用本地媒体预览。Office 提供段落、表格、工作表及幻灯片文字的结构化预览；旧 `.ppt` 按当前幻灯片顺序提取文字，不承诺还原原生排版。HTML 使用净化内容、空 sandbox、禁止脚本／网络／表单的 CSP，并只在有界预算内加载同目录 CSS 和栅格图片。

**File previews.** Single-click project files for local previews. Text and code are editable; Markdown, HTML and CSV switch between source and rendered views. PDFs are paged, and images, audio and video use local media previews. Office shows structured paragraphs, tables, worksheets and slide text. Legacy `.ppt` extracts text in the current slide order rather than promising native layout fidelity. HTML combines sanitization, an empty sandbox and a CSP blocking scripts, networking and forms, with bounded same-directory CSS and raster images.

**真实工作流。** 回答下方直接显示本轮实际步骤，Task、Reasoning、Queue、Plan、Checkpoint、Chain of Thought、Sources、Stack Trace、Subagent、Terminal、Test Results、Tool 随对应事件出现且分别可折叠。无对应事件不造演示记录；工具成功、结构校验和业务验收保持区分。网页链接预览只使用已有标题与地址，不静默抓取外部页面。

**Actual workflows.** Current steps appear directly below the reply. Task, Reasoning, Queue, Plan, Checkpoint, Chain of Thought, Sources, Stack Trace, Subagent, Terminal, Test Results and Tool follow corresponding events and remain individually collapsible. Missing events do not produce demonstration records. Tool success, structure checks and business acceptance remain distinct. Link previews use available titles and addresses without silently fetching external pages.

**用量与版本首页。** Dashboard 以保留会话的本地逐请求记录提供累计、7／30 天或最多 366 天自定义区间、峰值日、最近请求、立体输入／输出堆叠图、趋势图及分页明细。缓存不重复计入合计，缺报显示“—”，未覆盖日期保留断点；无日期的旧累加器仅计入累计。双语更新时间线从真实文档读取，首页和关于页复用同一入口。

**Usage and release home.** Dashboard uses retained local per-request records for lifetime usage, 7/30-day or custom ranges up to 366 days, peak days, recent requests, isometric input/output bars, trends and paged details. Cache is not added twice, missing reports show a dash, and uncovered dates remain gaps. Undated legacy accumulators contribute only to lifetime totals. The bilingual version timeline reads actual documents and shares its entry between Home and About.

**协作与恢复。** 父子运行、协作邮箱和引导回执沿用统一身份；复用原有等待 any/all，区分模型、审批、写锁、工具和收尾状态。审批决定在释放等待前落盘；恢复确认记录来源、时间、证据和结果。自动暂时读重试仅用于仍在运行的宿主完全访问主会话中，内置 `read_file` 的普通本地文本读取：仅 EBUSY/EAGAIN，最多两次，退避75/150ms，每次重验身份、权限及取消状态并先记录。它不重放外围工具、Hook 或崩溃前的调用；已完成或结果不确定的写入不会盲目重放。会话继续与文件检查点恢复保持独立入口。

**Collaboration and recovery.** Parent and child runs, mailboxes and guidance receipts share consistent identities. Existing any/all waits are retained, with distinct model, approval, lock, tool and cleanup states. Approval decisions are persisted before releasing waits; recovery records channel, time, evidence and outcome. Automatic transient-read retry is limited to ordinary local-text reads by the built-in `read_file` tool in a live, host-mode, full-access root session: only EBUSY/EAGAIN, at most two retries, with 75/150ms backoff, identity/permission/cancellation checks and a prior receipt each time. Surrounding tools, Hooks and pre-crash calls are not replayed; completed or uncertain writes are not blindly repeated. Continuing a conversation and restoring a file checkpoint remain separate actions.

**归档与恢复确认。** 恢复归档会话前明确确认：保留消息、草稿和附件，不修改文件，也不继续任务；相关定时任务保持暂停。TaskWorkbench 的“从恢复点继续”使用独立确认，确认后会发起模型请求并按既有权限使用工具，不自动恢复或回滚文件。文件检查点恢复保持独立操作。

**Archive and recovery confirmations.** Restoring an archived session requires confirmation: messages, drafts and attachments are retained, files are not changed and tasks do not resume; related scheduled tasks remain paused. TaskWorkbench's “Continue from recovery point” has a separate confirmation. Confirming it sends a model request and can use tools under the existing permissions, without automatically restoring or rolling back files. Restoring a file checkpoint remains a separate action.

**工作台首页与实际输入区。** 无会话的空工作台提供新建会话与供应商设置入口：Code / Work 选择工作目录，Chat 直接创建独立对话。光轨空会话按标题与真实上下文、唯一实际输入区、下方起始动作卡的顺序排列；显示当前模型及适用的工作目录，沿用真实会话的草稿、附件、模型选择、发送和停止操作。按模式提供代码分析与修复、Word / Excel / PPT、问题梳理与研究等起始任务。点击起始任务只追加可编辑草稿、保留已有文字和附件并聚焦输入区，仍由用户发送；不会自动开启联网或改变会话权限。

**Workspace home and the working composer.** The no-session workspace provides real session-creation and provider-settings actions: Code and Work use the folder flow, while Chat directly creates a separate conversation. Orbit's empty session places its title and actual context above the single working composer, with starter cards below. It shows the selected model and applicable folder and retains the actual session's drafts, attachments, model selection, send and stop actions. Mode-specific starters cover code analysis and fixes, Word / Excel / PowerPoint, and questions or research. Starters append an editable prompt, preserve existing text and attachments, and focus the composer; the user still sends it. They do not enable network access or change session permissions.

**主题与反光。** 朱红橙与深色青紫两套光轨色板贯穿工作台，标题栏采用实色材质。指针只更新命中的反光表面。简约保留纸墨层次。正文、Diff 和审批采用不透明阅读面。

**Themes and reflections.** Orbit applies vermilion and amber or graphite, cyan and violet across the workbench, with a solid titlebar and local pointer reflections. Simple uses paper-and-ink surfaces. Conversation text, diffs and approvals retain opaque reading surfaces.

**显示与无障碍。** 首页使用语义按钮、可见键盘焦点及真实的禁用／创建状态。减少动效和窗口可见性门控制装饰动画；减少透明度、高对比与强制颜色采用实色回退。原有静态背景与关闭 3D 设置保留，场景继续遵循电源状态，长会话及流式输出优先保持交互稳定。这些实现边界不等于所有窗口尺寸、系统主题或显示设备的视觉验收。

**Display and accessibility.** Home controls use semantic buttons, visible keyboard focus and actual disabled/creating states. Reduced-motion and visibility gates control decorative motion; reduced transparency, increased contrast and forced colors use solid fallback surfaces. Static-background and 3D-off settings remain, and the scene retains its power-state gates to prioritize long conversations and streaming. These implementation boundaries do not certify every window size, system theme or display.

### 有界动态效果 / Bounded visual effects

**背景。** 光轨以 Web Threads、Ghost Fibers、Aero Shards 三选一的有界 2D 场景替换早期 FloatingLines，并叠加 Inspira ParticlesBg。普通／节能目标分别为场景 60／30Hz、粒子 30／24Hz，帧压升高时减少细节，而非重新创建整幅场景。简约采用 React Bits 历史 Cubes 的双轴倾斜、游走吸引点和波纹，以 Three 数学和灰阶 Canvas 图集绘制，不创建 WebGL；接电完整预算目标 60Hz，受限预算目标 30Hz。62 个逻辑像素的方块间距不随预算改变。空首页全幅，已有内容的对话始终保留纯色中心和渐隐两翼，不改消息行或滚动高度。以上是调度目标，不是所有设备的实测帧率承诺。

**Backgrounds.** Orbit replaces the earlier FloatingLines with a bounded 2D Web Threads, Ghost Fibers or Aero Shards scene plus Inspira ParticlesBg. Normal/economy scheduling targets 60/30Hz for scenes and 30/24Hz for particles; render pressure reduces detail instead of rebuilding the whole scene. Simple uses historical React Bits Cubes dual-axis tilt, wandering attraction and rings through Three math and a grayscale Canvas atlas, without WebGL. It targets 60Hz on plugged-in full budget or 30Hz when constrained. Cube spacing stays at 62 CSS pixels across budgets. Empty homes show the full field; conversations with content always retain the solid center and faded side fields without changing message rows or scroll height. These are scheduling targets, not measured-FPS promises for every device.

持续 2D 背景独立于任务状态，输入、滚动、发送、流式、审批、提问、设置和工作面切换不会将其卸载。隐藏、低端设备、供电与显示偏好可降低预算；显式关闭动效使背景静止，光轨的静态背景选项也停止其 2D 动效。简约的减少透明度、高对比或强制颜色采用静态回退。原子 3D、首页标题和空生图各有独立的可见性、活动与电源门，不把它们的暂停条件误用于常驻 2D 背景。Quick Chat 不挂载这些背景。

Persistent 2D backgrounds are independent of task state. Typing, scrolling, sending, streaming, approvals, questions, settings and surface changes do not unmount them. Hidden windows, constrained devices, power and display preferences can lower their budgets. Explicit motion-off freezes backgrounds, as does Orbit's static-background choice. Simple falls back to static visuals for reduced transparency, high contrast and forced colors. Atom 3D, home titles and empty-Studio scenes have separate visibility, activity and power gates; their pause conditions do not apply to persistent 2D layers. Quick Chat mounts none of these backgrounds.

**可读文字与签名。** 十一句配对短语保留完整当句语义H1和统一尺寸占位，首句为“从一句目标开始”；每个新效果推进一句，不等效果袋结束。简约首句Video Text只播放一次，随后Tech／Blur随机轮换；光轨打字机／Stroke／Particle随机轮换，段后650ms停留，袋内与边界不重复。选区、IME、草稿、运行、隐藏和显示／电源门暂停不推进。首个空会话15%机会显示原创七笔Haiming签名，会话sessionStorage回执不重抽；Logo菜单可查看／重播／隐藏，拒绝存储时内存回执上限256。无上游Lastoria字体或远程字库。GradientText、独立产品名Radiant、实际模式名Flip及工作站Blur Reveal各守原范围。

**Readable text and signature.** Eleven paired phrases retain a complete current H1 and common sizing, beginning with Start with a goal and advancing at every new effect. Simple plays first-phrase Video Text once before shuffling Tech/Blur; Orbit shuffles typewriter/Stroke/Particle with 650ms holds and no adjacent repeats. Selection, IME, draft, run, visibility and display/power gates pause without advancing. The first empty-conversation display has a 15% chance of the original seven-path Haiming signature, with sessionStorage receipts preventing rerolls. Its Logo menu can show/replay/hide it; denied storage uses at most 256 memory receipts. No upstream Lastoria or remote font ships. GradientText, separate-wordmark Radiant, actual-mode Flip and workstation Blur Reveal keep distinct scopes.

**真实控件。** 简约 Balance Slider 使用实际思考档位和自定义指针／键盘滑块，移除曾触发黑屏的原生 range；横梁低档左倾、中档水平、高档右倾，命中区域保持不转动。光轨使用 Option Wheel。File Upload 沿用系统选文件流程，没有第二套附件读取或发送入口。Placeholders / Vanishing Input 只围绕原 textarea 提供空输入提示与发送被接纳后的短反馈，不延迟发送、清空草稿或改变 IME 语义。光轨反光卡片与交互按钮采用当前日夜配色，保留 Gradient Button、Interactive Hover Button、Shimmer Button 和 Glow Border 的局部反馈；视觉层不改变真实标签、权限或命令。

**Working controls.** Simple's Balance Slider uses actual effort levels with a custom pointer/keyboard slider instead of the native range that triggered a black screen. Low effort tips left, the middle stays level and high effort tips right while the hit target stays still. Orbit uses Option Wheel. File Upload retains the system picker without a second attachment-reading or send path. Placeholders / Vanishing Input adds empty-input hints and brief feedback after the original send is accepted, without delaying send, clearing drafts or changing IME semantics. Orbit's reflective cards and interactive buttons use the current day/night palette while retaining local Gradient Button, Interactive Hover Button, Shimmer Button and Glow Border feedback. Visual layers do not change real labels, permissions or commands.

**简约视频文字、启动步骤与CTX。** 简约首句Video Text适配固定Inspira的SVG文字mask与视频覆盖，使用本地原创2.5秒WebM并保留完整标题；可见、空闲且full或确认AC economy时单次播放，3.4秒硬上限释放。电池／unknown、运行／历史／Quick Chat及静态降级不解码，来源变化即清源且不重播。真实初始化推进Multi Step Loader；Electric Logo在原子图周围使用144×144栅格、最多384边样本和三条13点弧，确认AC/full时最高24fps／5秒，绝不延迟ready。协议五秒阅读不变。CTX双弧只显示实际已知占用，CountUp给真实百分比／token作360ms局部过渡；首值不伪造0，来源／会话切换、运行或减少动效立即落到实际值，未知为“—”。

**Simple video text, startup steps and CTX.** First-phrase Video Text adapts pinned Inspira SVG masks/video with an original local 2.5-second WebM and complete title. Visible idle full or confirmed-AC economy permits one playback, released within 3.4 seconds. Battery/unknown, running/history/Quick Chat and static fallbacks do not decode; source changes clear without replay. Real initialization drives Multi Step Loader. Electric Logo uses a 144×144 raster, at most 384 edge samples and three 13-point arcs around the original atom, capped at 24fps/five seconds on confirmed AC/full without delaying ready. The agreement gate is unchanged. CTX's arcs show actual known usage. CountUp gives real percentages/tokens a local 360ms transition; first values never invent zero, while source/session changes, running or reduced motion settle immediately and unknown stays “—”.

**电源与资源。** 持续 2D 层通过共享帧时钟调度，接电完整预算使用较高帧率，电池、未知供电、较低限速、热状态或低端设备进入较低预算并减少细节，不因任务忙碌改为旧式静态位图。原子 3D、有限标题和空生图仍使用各自更严格的电源门；关闭 3D 不会关闭 2D Cubes 或光轨场景。每个模块退出时释放订阅、计时器和渲染资源。实测与设备边界见验证记录，不能把目标帧率等同整窗实测流畅度。

**Power and resources.** Persistent 2D layers share a frame clock. Plugged-in full budget permits higher cadence; battery or unknown power, lower reported speed, thermal limits and constrained devices use lower budgets and fewer details rather than reverting busy tasks to the old static bitmap. Atom 3D, finite titles and empty-Studio scenes retain their own stricter power gates. Turning off 3D does not disable 2D Cubes or Orbit scenes. Modules release subscriptions, timers and render resources when disposed. Validation records state measured results and device limits; target cadence is not whole-window measured smoothness.

**文件树、导航与生图。** 项目／审查File Tree保留分页、键盘、虚拟化、四范围和行评论；Folder只装饰真实开合。GooeyNav以固定历史源的10粒子／≤820ms alpha融合替换旧PillNav，不新增入口或常驻RAF。Git BranchedMenu只选审查比较基准，搜索覆盖全部refs、每页40项，不checkout或创建分支。两主题零画布入口用随机袋覆盖五场景，不因普通重渲染重抽：DriftWall最多75图，InfiniteSpiral／OrbitImages各15图＋WAAPI，Dither为160×96有界2D场，Spiral3DSlider为15曲面卡的延迟Three场景与DOM回退。均复用3份Met CC0图，不请求远程演示素材；创建画布即释放。原卡片反馈与有限图片拖尾为独立本地实现。

**Trees, navigation and Image Studio.** Project/review File Trees retain paging, keyboard navigation, virtualization, four scopes and comments; Folder decorates real expansion only. Historical-source GooeyNav replaces PillNav with ten particles/≤820ms alpha merging, without duplicate entry points or continuous RAF. Git BranchedMenu only selects the review base, searches all refs and pages 40 at a time, with no checkout or branch creation. Both styles shuffle five no-canvas scenes without rerender rerolls: up to 75 DriftWall images, 15 WAAPI images each for InfiniteSpiral/OrbitImages, a bounded 160×96 Dither field and a lazy 15-curved-card Spiral3DSlider Three scene with DOM fallback. All reuse three Met CC0 images without remote demo media; creating a canvas releases them. Card feedback and finite trails remain independent local work.

**真实等待与普通代码块。** ThoughtLine只装饰无正文等待和流式思考摘要，沿用真实运行状态、已有计时和原生details全文；正文、工具、审批、压缩及终态停止装饰，不增加假步骤或自动完成。普通Markdown围栏代码接入Cult UI语言栏、原复制回执与可选行号，继续净化和稳定块缓存，不引入编辑器、整库或全行包装。

**Real waiting and ordinary code blocks.** ThoughtLine decorates only no-body waiting and streamed-reasoning summaries, retaining actual run state, existing elapsed time and full native details. Body, tool, approval, compaction and terminal states stop decoration without fake steps or auto-completion. Ordinary fenced Markdown code adapts Cult UI's language header, existing copy feedback and optional line numbers while retaining sanitization/stable-block caching, without an editor, full library or per-line wrapping.

这些是固定版本的局部源码适配，不引入整套 Vue 库；独立指针、生图反馈与本地艺术资产另行归属。React Bits 新增 2026 来源的完整 MIT + Commons Clause 与历史 2025 文本分别保留，不把两者混作纯 MIT。完整来源见[第三方声明](../THIRD_PARTY_NOTICES.md)，完整源回归及桌面分项见[验证记录](VALIDATION_1.3.91.md)，不同阶段和重叠定向组不相加。发布产物与 SQL 以本次本地交付为准，未自动上传或执行。

These are scoped pinned-source adaptations, not the entire Vue library; independent pointer/Image Studio feedback and local artwork retain separate attribution. Complete 2026 React Bits MIT + Commons Clause terms are retained separately from the historical 2025 text, not described as pure MIT. [Notices](../THIRD_PARTY_NOTICES.md) retain sources/credits, while [Validation](VALIDATION_1.3.91.md) separates complete source regression and desktop subchecks without summing stages or overlapping groups. Release artifacts and SQL refer to this local delivery, without automatic upload or execution.

**本地数据与接入。** 默认运行快照有界，支持消息及运行分页；SSE 对慢消费者使用有界队列和背压。导入分批写入，完成前隐藏中间会话，失败或重启不伪装为导入成功。旧库迁移保留备份，提供恢复脚本。配套 Magpie 插件继续支持重启 Harness 后同步有效上下文窗口，不固定为200K。

**Local data and integrations.** Default run snapshots are bounded with message and run pagination; SSE applies bounded queues and backpressure for slow consumers. Imports write in batches and hide intermediate sessions until committed; failure or restart is not presented as successful import. Database migrations retain backups and include a recovery script. The matching Magpie connector continues to synchronize effective context windows after restarting Harness, without a fixed 200K limit.

**阅读位置与安装说明。** 聊天滚动容器明确关闭浏览器的自动滚动锚定，由现有虚拟列表测量、历史导航及跟随控制管理位置；不禁用自由滚动或固定显示内容。配套插件的独立 README 补齐中英对照，安装命令改用实际解压目录，不依赖开发者机器路径。

**Reading position and installation guidance.** The chat scroller explicitly disables browser scroll anchoring, leaving position management to existing virtual-list measurements, history navigation and follow controls. Free scrolling and access to the full history remain available. The connector's standalone README now provides paired Chinese and English instructions and uses the actual extraction directory instead of a developer-machine path.

实际性能仍取决于机器、格式、系统 I/O、模型供应商和数据规模。本版不承诺任意设备零卡顿或外部操作恰好执行一次。检查结果、环境跳过与未验证能力见[验证记录](VALIDATION_1.3.91.md)；使用与边界见[开发者接口](DEVELOPER_API.md)、[运行治理](RUNTIME_GOVERNANCE.md)和[会话导入](LOCAL_HISTORY_IMPORT.md)。更新前请保留本地数据备份。

Performance depends on hardware, content, system I/O, model providers and data scale. This release does not promise zero latency on every device or exactly-once external effects. See the [validation record](VALIDATION_1.3.91.md) for actual results, environmental skips and unverified paths, plus the [developer API](DEVELOPER_API.md), [runtime governance](RUNTIME_GOVERNANCE.md) and [history import](LOCAL_HISTORY_IMPORT.md) guides. Retain a local data backup before updating.

## 历史：上一候选及更早阶段 / History: preceding candidate and earlier stages

以下实现描述、数字与检查结果只属于上一候选及更早构建。旧构建的CSS入口标识 `index-D6fQKVKi.css` 只作历史身份记录，不绑定本轮源码、桌面或新包；各轮结果不拼接，也不替代本轮待登记的新收据。

The implementation descriptions, numbers and checks below belong only to the preceding candidate and earlier builds. The earlier CSS entrypoint `index-D6fQKVKi.css` remains a historical build identifier, without binding this revision's source, desktop checks or new package. Separate runs are not combined or substituted for the new receipts pending for this revision.

**上一候选双主题与材质。** 简约首页采用黑白网点、独立的 folio 纸面图块、衬线标题和细分隔线；光轨首页采用青、紫、玫三色的局部棱镜玻璃，呈现曲线折光外观、亮边与局部指针反光。这些材质是渲染层近似效果，不进行实时光学折射。其余导航、输入、菜单、聚焦和审批行为一致。指针反光由本项目本地代码独立实现，参考 SpotlightCard 指针定位与 GlareHover 方向扫光技法，未使用上游 React 组件。玻璃与 3D／静帧背景由应用渲染层绘制，不启用 Windows Mica、系统 Acrylic 或原生窗口透明；光轨材质只限空桌面首页及其输入区，不进入历史消息行或快捷 Chat。固定技术来源和 MIT + Commons Clause 说明见[第三方声明](../THIRD_PARTY_NOTICES.md)。

**The preceding candidate's styles and materials.** Simple's home has black-and-white halftone, distinct folio tiles, serif headings and fine rules. Orbit's home uses local prismatic glass in cyan, violet and rose, with curved refraction effects, bright edges and local pointer reflections. These materials are renderer approximations, without real-time optical refraction. Navigation, composing, menus, focus and approvals retain the same behavior. The pointer reflections are independently implemented in local project code, referencing SpotlightCard's pointer-position and GlareHover's directional-sweep techniques without using the upstream React components. Glass and 3D/still-frame backdrops are rendered inside the app; they do not enable Windows Mica, Acrylic or native window transparency. Home glass is limited to the empty desktop home and its composer, outside history rows and Quick Chat. [Third-party notices](../THIRD_PARTY_NOTICES.md) identify the fixed references and MIT + Commons Clause terms.

**上一候选签名状态。** 上一候选安装器未签名；该事实不预填本轮新包的签名状态。

**The preceding candidate's signature status.** Its installer is unsigned; this does not prefill the new package's signature status.

**上一候选阶段的回归状态。** 该轮最终Node为25文件、200/200通过、0失败／取消／跳过，86.6517秒。完整串行Vitest为332文件、4,535项：4,501通过、15失败、19跳过，718.52秒；14项为junction夹具创建symlink EPERM，另1项guarded-delete测试及afterEach超时。13失败文件加Tencent共14文件保持原配置复跑，302项中286通过、15失败、1跳过，160.31秒，15失败全为junction夹具创建EPERM，不是成功或跳过。该轮最终完整Vitest未取得零失败。此前首页／材质阶段4,517通过／18跳过／0失败及Node199/199仍保留为阶段结果，各轮不拼接。该阶段类型检查、Biome746文件、1.3.91版本门、Git空白检查与213main／2440renderer／3preload构建通过；这些不是本轮新布局的回归结果。

**Regression status of the preceding candidate stage.** Its final Node checks cover 25 files and pass 200/200, without failures, cancellations or skips, in 86.6517 seconds. Complete serial Vitest covers 332 files and 4,535 tests: 4,501 pass, 15 fail and 19 are skipped, in 718.52 seconds. Fourteen failures are symlink EPERM errors creating junction fixtures; one guarded-delete test and its afterEach time out. An unchanged-configuration rerun of the 13 failing files plus Tencent covers 14 files and 302 tests: 286 pass, 15 fail and one is skipped, in 160.31 seconds. All 15 failures are junction-fixture creation EPERM errors, not passes or skips. That stage's final complete Vitest is not zero-failure. Earlier home/material results of 4,517 passes/18 skips/no failures and Node 199/199 remain stage evidence without combining runs. That stage's type checks, Biome across 746 files, the 1.3.91 gate, Git whitespace checks and the 213-main/2,440-renderer/three-preload build pass; these are not regression results for the revised layout.

**上一候选制品范围。** 上一候选的本文与验证记录已随其输入清单冻结；当前源码及文档修订发生在该冻结之后，不改写上一包的字节身份。本轮布局与文案对应的新包需要其自身的冻结、打包和精确制品身份收据。当前正式发布未签收，不启动发布包；独立干净Windows安装、升级和卸载仍未验证。

**The preceding candidate's artifact scope.** The preceding candidate froze this document and its validation record with its input inventory. Current source and document revisions follow that freeze without changing the preceding package's byte identity. The package corresponding to this revision's layout and text needs its own freeze, packaging and exact artifact-identity receipts. Formal release acceptance is pending. Release packages are not launched in the current scope; independent clean-Windows installation, upgrade and uninstall remain unverified.

**既有桌面证据。** 材质实验版16组布局保留48张PNG及简约／光轨两段renderer录屏，覆盖真实指针像素、键盘起始任务和模拟显示偏好；它早于最后一处窄窗场景CSS修正。随后原构建scene四张800×600图通过alpha像素边界与文字避让断言，三处2.2秒静置采样新增绘制均为0；应用自然退出0，临时夹具15秒清理超时保留。原构建20,600消息历史专项11/11完整通过，冷启15.81秒、打开长会话625ms、长会话输入22ms。这些旧收据不覆盖本轮新布局；本机合成样本也不代表整库导入渲染、所有GPU或无限期零绘制。

**Existing desktop evidence.** Sixteen material layouts retain 48 PNGs and two Simple/Orbit renderer recordings, covering actual pointer pixels, keyboard starters and emulated display preferences; they precede the last compact-window scene CSS correction. The subsequent original-build scene views pass four 800×600 alpha-pixel-boundary and text-avoidance checks; three 2.2-second settled samples have zero additional draws. Natural application exit 0 is separate from retention of its fixture after a 15-second cleanup timeout. The original-build 20,600-message history scenario passes 11/11, with 15.81-second cold startup, 625ms conversation opening and 22ms long-conversation input echo. These earlier receipts do not cover the new layout, and local synthetic samples do not certify whole-import rendering, every GPU or indefinite zero drawing.

**功能与清理边界。** 上一候选阶段记录的前代正常速度及随后4倍CDP CPU降速流式的功能／既定性能断言通过；划词侧聊11项、Markdown7项、Quick Chat4项、Review7项及修后搜索6组也完成业务断言。这些历史runner当时因临时目录清理超时或日志EBUSY而失败，不称全流程零错误，正常速度收据也不冒称当时最新out绑定。旧搜索3/6的键盘Retry失败、中间构建流式／scene失败及Windows junction失败均保留，各轮不合并或抵消。4倍降速属于高端宿主模拟；这些收据均不覆盖本轮新布局。当前不启动发布包，独立干净Windows安装、升级与卸载尚未验证，不能称全部验收完成。

**Functional and cleanup boundaries.** The preceding candidate stage records functional and defined performance passes for the earlier normal-speed and subsequent four-times CDP CPU-throttled streams. Selection/side chat has 11 business passes, Markdown seven, Quick Chat four, Review seven and repaired search six groups. These recorded runners failed because temporary-directory cleanup timed out or log deletion returned EBUSY, so a zero-error whole run is not claimed; the normal-speed receipt is also not promoted to that stage's latest-out binding. The older 3/6 search keyboard-Retry failure, intermediate stream/scene failures and Windows junction failures remain separate without combining or overriding results. Four-times throttling is emulation on a high-end host; none of these receipts covers the revised layout. Release packages are not launched in the current scope; independent clean-Windows installation, upgrade and uninstall remain unverified, so complete acceptance is not claimed.

**性能与许可证据。** 本机Node后端源服务样本中，1GiB正文、65,536条消息分批导入37.17秒，导入期间另一会话探测p95为3.69ms；大Diff基准的95,000新增行与90,000行原文件共7个样本通过功能及既定阈值，10ms heartbeat最大迟到26.54ms、取消0.53ms。这些不是整库renderer或任意机器结果。`buffers@0.1.1`原始自动扫描仍是Unknown；后续逐文件历史核验与Debian版本专属版权记录支持的MIT/X11来源和完整条款已载入[第三方声明](../THIRD_PARTY_NOTICES.md)，不把Debian年份冒充npm原文件声明，也不据此宣称整体法律核准。sharp/libvips义务及根LICENSE／package差异继续披露。

**Performance and licensing evidence.** In a local Node backend source-service fixture, batched import of 1GiB of text across 65,536 messages takes 37.17 seconds, while concurrent probes of another session have a 3.69ms p95. Seven large-Diff samples covering 95,000 added lines and a 90,000-line original file pass functional checks and the defined thresholds, with maximum 10ms-heartbeat lateness of 26.54ms and cancellation in 0.53ms. These are not whole-database renderer or arbitrary-hardware results. The original automated buffers@0.1.1 scan remains Unknown. File-by-file historical review and Debian's version-specific copyright record support the MIT/X11 sources and complete terms retained in the [third-party notices](../THIRD_PARTY_NOTICES.md); Debian's year is not presented as a statement in the npm files, nor as overall legal clearance. Existing sharp/libvips obligations and the root/package license mismatch remain disclosed.
