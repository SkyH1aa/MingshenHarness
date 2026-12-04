# 1.3.91 验证记录

## 发布版与桌面验证 / Release And Desktop Validation

1.3.91 Windows x64 的安装文件是 `MingshenHarness-1.3.91-x64.exe`，更新文件是同名 ZIP。当次打包结果和校验值独立记录在源码仓库 `AGENT.md` 第 124 节。下文保留独立配置中测得的桌面结果：用量首页、项目文件预览、工作流证据与链接、更新日志、光轨背景、简约阅读面和输入控件。它们不是在用户现有安装上的测试，也不代替干净 Windows 安装、升级或卸载验证。

The Windows x64 installer is `MingshenHarness-1.3.91-x64.exe`; the updater consumes the matching ZIP. Artifact checksums and packaging results are recorded separately in section 124 of the source repository's `AGENT.md`. The desktop observations below used isolated profiles. They do not establish clean-install, upgrade or uninstall behavior on Windows.

### 2026-12-04 简约方块与纯色阅读面的渐变

根 [run-experimental.cmd](../run-experimental.cmd) 已构建 `b7f425d0-a2ce-487d-9e56-82e64e4c5629`，入口 HTML SHA-256 `644453f80cfd0111c148522af97da08e1a301e1eb1a2c2f105de63b070956521`。独立配置下的 10 次启动界面操作通过，渲染器无报错、应用和启动脚本均正常退出。入口收据：`actual-cmd-entry-1796349212629-5d774390`。这份收据标识实验构建，不标识更新 ZIP。

在有消息的主对话中，每侧渐变宽度为其边带的 72%，最多 112 个 CSS 像素。方块在外侧保留原对比度，靠近正文时淡到日间 `#fff` 或夜间 `#000`；两个静态渐变都不覆盖正文，不改变方块网格和显示帧调度。空首页和独立快捷对话没有渐变。强制颜色模式隐藏装饰，使用系统阅读底色。

最初的 `71a9ad5e` 在 150% Windows 缩放下有一道宽一像素的细线：例如日间宽窗的左边界为 `rgb(244,244,243)`，相邻纯白；对应夜间样本为 `rgb(8,8,8)`，相邻接近黑色。旧阅读中心取样没有覆盖这条边，不能用此前的纯色中心通过来排除它。最终样式把渐变的纯色末端延至中央底层下方 2 个 CSS 像素；阅读列和可点击区域的尺寸未改。

最终 `b7f425d0` 在同一缩放下通过 36 组真实窗口检查（20 组空首页、16 组有内容）。宽窗每翼渐变约 101 个逻辑像素，窄窗约 27 个。日间格间底色从 `(248,248,245)` 经 `(253,253,252)` 淡到纯白，夜间从 `(17,17,19)` 经 `(11,11,13)` 与 `(6,6,6)` 淡到纯黑。对照初版出现细线的左右两列，宽窗日夜图片各连续 195 行，修后与纸色的最大单通道差为 1/255。空工作区、首条消息等待回复、回复结束、重开历史、中断，以及切到空会话而另一会话仍在运行均经实际操作。有内容时每组观察至少 10.25 秒，208 帧共 1,353,014 个无遮挡的中央取样全部为精确纸色，每组两翼均观察到独立像素变化。方块间距始终是 62 CSS 像素。收据 `simple-reading-1796349317259`、`simple-reading-private-job-1796349315967-ff35dac3`；本机实测的是 800/801 和 1440/1441 逻辑像素宽的桌面窗口，不是手机或所有缩放比例。

对上述 16 组阅读状态各取一张原始合成截图，单独核对左右渐变与纯色相接的位置。16,168 个边界取样中，孤立色差峰值最大只有 1/255，未出现先淡出又突然变深的细线。日夜与宽窄截图的两侧都能取到介于方块底色和正文底色之间的颜色。原图和取样方法保存在本地收据 `simple-reading-1796349317259/reading-edge-summary.md`。

同一个 `b7f425d0` 构建从简约切至光轨再切回简约，并在关闭实验进程后重新打开同一隔离配置。通过 Chromium 输入左键按住 1.5 秒不移动、跨档拖动及键盘换挡，合成画面的杆身低、中、高分别为 −4.38°、0°、+4.38°，水平命中区不动，未出现黑屏。两个实验进程均正常退出，未操作用户的物理鼠标；热切换与冷重启收据分别为 `simple-controls-1796350502184`、`simple-controls-1796350529768`。

另外对同一构建单独做了真正的主窗口渲染进程崩溃演练（非滑条触发）。等待期间不会自动重载；模拟确认恢复对话框后，原窗口仅重载一次，恢复后的「打开设置」可操作。通过产品入口重新显示失焦隐藏的快捷对话，展开思考摘要，对照首段、后续分块及完成后的持久消息：本机回环模型只有一次业务请求，文本和摘要均未重复，完成后重载仍只留一条回答。五组功能检查全部通过，实验应用退出 0；外层脚本因临时目录里的输入法日志仍被占用（`EBUSY`）退出 1。没有强删日志，也未把该脚本记为全绿。原生恢复提示的返回值由夹具提供，并非用物理鼠标点选。最终收据 `renderer-recovery-private-1796351483983-133e557f/renderer-recovery-child-IH7jiE`；此前三次分别停在折叠摘要、初始引导页和隐藏的快捷窗口，不作为完整通过的依据。

源码回归：单 worker Vitest 5,554 项通过、18 项条件跳过（`simple-reading-final71a9-vitest.json`）；该次运行与最后调整接合处的 CSS 时间有重叠，视觉结果以重建后的桌面收据为准。最终 Node 脚本与插件回归 393/393 通过。Node/Web 类型、930 文件 Biome、版本门及 13,895 项资源预检通过。独立文件树基准遍历 4,097 项，81 次请求 P95 15.228ms（`v1391-file-tree-1796349107486.json`）；此项测的是主进程服务，不是桌面帧率。

最终简约长对话：6,000 条合成历史、1 次本地回环请求、270 块输出、12 次输入，正常 CPU、1920×1080 原生客户区，采样 10.4 秒。输入至显示帧 P95 7.3ms，renderer 帧回调间隔 P95 4.3ms／最大 4.9ms，无 ≥50ms 主线程任务，无被采样的历史节点脱挂。发消息、阅读历史、流式期间输入、自然切换日夜与结束后始终共用原有 Cubes 画布，中心和两翼行为检查通过；应用和脚本正常退出，按要求保留隔离样本。收据 `v1391-stream-isolation-simple-1x-1796349898423-4982844b-cecc-4c32-8852-8055dc4cd692`。首次尝试 `1796349687533` 在计时前的 GPU 资料查询返回错误，未产生性能数据。记录查询失败与实际计时分开后原样复测，最终 GPU 资料查询也成功；该接口及帧回调间隔均不等于物理显示帧率，不推断所有设备均无掉帧。

### 2026-12-04 简约阅读面与思考天平复验

本次按两条用户复现路径验收：思考强度菜单打开后，左键按住但完全不移动；以及在模型回复结束后继续阅读已有消息。此前实验日志有四次 `renderer.process` 退出，原因 `crashed`，退出码 `-2147483645`（`0x80000003`）。没有可定位到具体滑块代码的原生崩溃栈。用户已确认替换原生滑块后的实验版不再黑屏；本次恢复倾斜的是独立的杆身，不是接收鼠标的区域。

本次阅读面规则取代下表的旧规则：只有空首页铺满方块。只要当前对话有消息，无论是否正在回复，中央保持日间纯白或夜间纯黑，两边保留同一层小方块。下面较早的收据按当时的实现保留，不把「完成后恢复全幅」当作新规则已经通过的证据。

根目录 `run-experimental.cmd` 构建标记 `5bab8708-59cd-4e62-a979-8bc0f1aa35b6`，渲染入口 HTML SHA-256 `d46ba7080813b636608f4a92abb8abd48d10f4def12ec925da17156a274f00a5`。在隔离实验配置中完成协议、手册、工作台和新建对话的 10 次点击，窗口与 CMD 均正常退出，未报告渲染错误（`actual-cmd-entry-1796346987455-ca5a2268`）。未触及日常会话数据库、安装包或发布渠道。

窄窗口的额外修正：选择 `medium` 曾比 `low` 占更多按钮宽度，挤得上下文用量换行，连带让滑条弹层移动。现在按钮按可用档位的最大标签宽度占位，不改变水平命中区域。阅读分支使用当前会话的消息和分页总数，已知有 20,600 条历史但当前页暂空时不显示首页标题；加载完毕确认总数为零的会话仍显示全幅方块。

渐变前的 `5bab8708`：36 组桌面状态通过，16 组阅读状态的 208 帧共 1,355,588 个无遮挡取样均为精确纯色，左右边带均有像素变化（`simple-reading-1796347349995`）。`simple-controls-1796347233202`、`simple-controls-1796347262607` 通过主题重载和关闭进程后重新启动，Chromium 可信输入按住 1.5 秒不移动、跨档拖动、键盘换挡；杆身低／中／高实际为 −4.38°／0°／+4.38°，水平命中区未位移。这是 Chromium 输入回归，不是物理鼠标测试。完整 Vitest 5,554 项通过、18 项条件跳过，Node 387 项通过。以上收据不用于证明后加的边缘渐变。

### 2026-12-04 较早一轮实验版验收

退出此前实验版的窗口和托盘实例，双击仓库根目录的 [run-experimental.cmd](../run-experimental.cmd)。本轮在 Windows 的独立实验配置中由这个入口启动，依次操作了首次协议、手册、进入工作台、重载和新建对话。800×600 下也能完成这些操作。10 次控件点击通过，渲染进程异常 0，应用及启动脚本退出码均为 0。

| 检查 | 实测结果 |
| --- | --- |
| 简约首页与阅读面 | 空工作区、新会话、完成和中断后均恢复全幅 Cubes。宽窗和窄窗各测日夜两种运行状态，中央底色取样分别为 100% 纯白或纯黑。对每种运行状态连续观察至少 9.6 秒，两边露出的方块都有像素变化。A 运行时切到空会话 B，B 仍全幅显示。快捷对话也分别检查了日夜两色。 |
| 回答下方的工作流 | 简约和光轨分别从实际输入框发送消息。模型响应用本地录制数据，工作区命令、测试和子任务由应用实际执行。六组流程覆盖 12 类事件，包括计划、队列、上下文压缩、测试计数、错误栈和子任务输出。来源链接可悬停或聚焦预览。每个主题均落库 10 次工具调用与 10 个结果，退出后可读回父子任务、下一轮消息和最终回答。 |
| 划词侧聊与工作流折叠 | 11 项通过。两次真实文件读取的步骤默认可见，分别展开「参数与完整输出」可读到两个文件的正文。收起整个步骤组、重新展开或切换会话后仍可查看。另测了划词引用、保留草稿和附件、侧聊重启恢复及 680 条侧聊消息的滚动分页。三次应用启动均正常退出。收据 `v138-selection-workflow-1796315848223`。 |
| 项目文件预览 | 桌面组合检查 104/104 通过，涵盖单击项目文件、历史工作流、用量首页及背景。已打开代码、Markdown、HTML、CSV、图片、音视频、PDF、新旧 Word/Excel/PowerPoint、OpenDocument 和 RTF。HTML 在 9 个组合中实际渲染本地 CSS 和图片，面板内滚动可见底部，外部资源请求为 0。Office 采用段落、表格或幻灯片文字的结构化预览。 |
| 用量首页与版本说明 | 测试账本最近七天 125 Token，累计 355 Token，峰值日 230 Token。自选日期、三张用量图、逐日明细及设置「关于」的更新日志入口经过桌面操作。图表在两主题、日夜和宽窄布局中共检查了 32 个位置。 |
| 光轨背景 | Web Threads、Ghost Fibers 和 Aero Shards 在日夜两色、四个工作面共 24 组观察中，场景和独立粒子层都有像素变化。在 Windows 150% 缩放的会话首页，各连续测量约 2.5 秒。本机当时处于精简预算，三个场景依次实绘 29.87、29.83、29.01 Hz，粒子 23.05–23.89 Hz。在同一窗口切换至受控完整预算，三个场景分别实绘 46.12、44.59、44.24 Hz，粒子 29.82–30.29 Hz。原始计数与时长见 `v1391-orbit-cadence-1796316582689`。 |
| 开屏与首页 | 实际启动时观察到 Electric Logo 电弧变化、Multi-Step Loader 随初始化推进，启动失败后可点击重试并进入工作台。简约与光轨的日夜模式均验证了 Logo 菜单、键盘操作和 Haiming 签名。签名在本机节能条件下使用静态笔迹。36 张截图见 `v1391-startup-home-1796315159580`，应用及脚本均退出 0。 |
| 长对话 | 6,000 条历史消息，单次回答分 270 块输出。正常速度下，简约和光轨的输入延迟 P95 分别为 27.5ms、18.8ms，最长帧间隔 25.0ms、16.7ms，均未出现 50ms 以上的主线程任务。模拟四倍 CPU 降速时，输入延迟 P95 分别为 73.6ms、88.4ms，最长帧间隔分别为 66.6ms、133.3ms。四组应用及脚本均正常退出。 |
| 历史会话交互 | 在 12 个项目、361 个会话、共 20,600 条消息的隔离数据库中，从项目侧栏打开 20,000 条消息的会话耗时 675ms，输入回显 9ms。向前、向后滚动加载相邻消息页分别为 540ms、93ms。滚动、按问题跳转、超长消息分页、重启及数据库完整性等 11 项通过。收据 `v138-history-performance-1796315311029`。 |
| 大仓库与历史导入 | 遍历 4,097 项目录，81 次分页请求 P95 为 28.482ms。95,000 行新文件和 90,000 行修改文件的 Diff 测试中，主进程心跳最大迟到 15.171ms。1GiB、65,536 条历史导入用时 45.104 秒，分页 P95 为 8.5ms。 |

桌面收据位于本地 `.impeccable/review/`。根 CMD 构建标记为 `2b0f10a3-227a-4762-8143-8fd43231c872`。该构建与此前 `81bcaf7d` 构建的 14,158 项文件逐一比较，路径、大小和 SHA-256 均相同。根入口记录为 `actual-cmd-entry-1796314172036-0ee3c390`，简约截图为 `simple-composite-1796314438154`。工作流复测及截图见 `v1391-recorded-workflow-1796316086391`。应用与脚本均正常退出，保留了隔离数据库用于只读核对。较早的工作流收据 `v1391-recorded-workflow-1796312707786` 和流式数据 `v1391-stream-final-81bc-20261203.md` 同时记录了业务通过及外层清理 Windows 临时日志失败的情况。

上表的四组长对话测量在同一构建上串行运行，结果为 `v1391-stream-retained-2b0f-20261204.md`。流式输出并同时输入时，常速简约背景实绘 30.06 Hz，光轨场景与粒子分别为 30.15 Hz 和 24.00 Hz。四倍 CPU 降速时，这三项降至 28.43 Hz、24.58 Hz 和 22.24 Hz。四组均保留本轮隔离的合成数据。

另在同一个 Web Threads 夜间空会话中，对照窗口收到的 `requestAnimationFrame` 回调和实际画布绘制。窗口始终可见并聚焦，Windows 缩放为 150%，显示器报告 240 Hz。Electron 在这个独立测试桌面上报告 Canvas 2D、栅格化和页面合成均使用软件。每档采样约 3 秒，截图在计时区间外取得。

| 同一窗口的设置 | 窗口回调 Hz | 场景绘制 Hz | 粒子绘制 Hz |
| --- | ---: | ---: | ---: |
| 完整 | 44.26 | 43.26 | 29.95 |
| 精简 | 31.27 | 28.61 | 23.95 |
| 用户选择静态 | 240.24 | 0 | 0 |
| 恢复完整 | 48.79 | 48.79 | 29.87 |

完整模式的两个采样区间分别收到 133 和 147 次后续回调，场景实际绘制 130 和 147 次。此项测量覆盖软件合成环境下的绘制频率，硬件加速桌面的屏幕呈现帧率仍待实机体验。原始时间戳与绘制计数见 `v1391-orbit-raf-attribution-1796317289705/result.json`。应用和测试进程均正常退出，构建文件前后指纹一致。

产品源码完整回归覆盖 418 个文件，5,466 项通过、18 项按环境条件跳过、0 失败。Node 检查 387/387 通过。Node/Web 类型、Biome、版本、13,895 项资源、SDK、ACP 和 Git 空白检查均通过。原始记录为 `v1391-liquid-final-source-1796312650819-summary.json` 和 `v1391-liquid-final-checks-1796312501699-summary.json`。

本机可在 `.impeccable/review/v1391-composite-1796314432589/` 查看宽窄窗单击预览、HTML 顶底、三图和三种场景截图。`simple-theme-isolation-20261204.md` 汇总 16 个简约场景及补测。两个模板的日夜指针反光、正文像素及四组项目树键盘/分页操作见 `v1391-material-1796314643386`。两主题各十一句标题、五种生图空态的实际运动和减少动效分别见 `v1391-visual-upgrade-1796313146005`、`v1391-visual-upgrade-1796314462140` 和 `v1391-visual-upgrade-1796315048902`。CTX 的 360ms 读数过渡由独立组件测试覆盖八组主题和预算组合，见 `v1391-context-countup-recheck-1796314740785.md`。组件逐项对应、上游源码适配和独立实现的范围见[历史需求逐项账本](RELEASE_CHECKLIST_1.3.91.md#历史需求逐项账本--historical-requirement-ledger)。

### 亲自验收的入口 / Where to check

| 入口 | 可以实际观察到的行为 |
| --- | --- |
| Code / Work 对话 | 在有工作区的对话中要求运行本地测试。当模型实际调用工具时，回答下方立即出现本轮步骤；可以分别折叠工作流、单个工具和终端。终端默认显示命令及短输出，完整参数和日志按需展开。只有返回了测试计数、错误栈、外部来源或子 Agent 时才显示相应记录。没有工具调用的普通回答不会生成演示步骤。 |
| 运行、计划和队列 | 正在运行时从输入栏加入下一轮提示，可看到只读队列摘要；输入栏仍负责编辑、移除与发送。计划来自会话的实际计划，支持分页和打开计划工作面。压缩成功后出现带时间的上下文检查点，不是还原文件的按钮。推理区只显示供应商实际返回的可见摘要。 |
| 工作区 → 项目 | 单击文件名，在同一面板查看内容。代码/文本、Markdown、表格、HTML、图片、音视频、PDF 和办公文档分别采用相应视图。HTML 的本地图片/样式按工作区边界加载，脚本不执行。RTF 显示只读段落，不运行字段或嵌入对象；Office 结构预览不等于 Office 的完整分页排版。 |
| 首页 → 用量概览；版本说明 | 在 7 天、30 天和自选范围间切换，对照区间总量、累计值、峰值日、最近请求、立体堆叠柱、面积图、输入/输出构成条和每日记录。空数据不补零冒充已报告请求；版本说明在首页和设置「关于」共用同一时间线。 |
| 简约 / 光轨 → 对话 | 简约仅在空工作区和空会话首页全幅显示 Cubes。当前会话有消息后，无论正在运行、等待、已经结束或重开历史，中央都保持日间纯白、夜间纯黑；两翼的小方块继续活动并向中央渐隐。光轨按会话选取一种场景并叠加粒子。动效关闭及无障碍回退仍可用。切换整体风格须在设置中「重载并应用」。 |

工作流基于 [shadcn 官方来源及移植记录](../apps/desktop/src/renderer/src/components/ai-elements/SOURCE.md)。链接悬停/聚焦显示当前文本已有的地址信息，不向第三方发送网址或请求远程缩略图。简约和光轨共用事件及组件，主题仅改变样式。下列桌面操作均使用隔离的源码构建，没有运行安装器或接触已安装产品的资料。

**早期修复经过。** 简约首页发黑来自两个叠加的问题：空会话也被标成阅读态，且方块画布本身带有全局中央遮罩。第一轮修复只在运行或等待确认时增加阅读底色，左右方块不需要指针移入才活动。12 月 4 日的最终修复改按当前会话是否已有消息决定阅读面，不再随运行状态切换。

隔离桌面的真实输入还复现了消息重复。一次回放中数据库只有两条消息，界面却挂载了 34 个消息节点；历史列表与工作流摘要曾共用同一个 React 同级键。修正只区分两个列表位置，不删除数据库消息或强行过滤渲染结果。`ConversationReconciliation.test.ts` 使用真实 React 客户端与原虚拟列表，在两种风格反复切换 12 轮并测试追加和切会话；恢复旧键的对照能复现重复。相关四文件 30 项通过，收据 `conversation-reconciliation-final-vitest.json`。桌面实验仍以对应构建的实际输入与渲染结果为准。

12 月 4 日在根 CMD 构建 `2b0f10a3` 的简约夜间 CodeAgent 中，用隔离配置从输入框发送一次 `hi`，让本地测试模型延迟 4.6 秒开始回复。从首次显示到流式输出结束，1,571 次观察中始终只有同一个用户气泡。模型收到一次请求，SQLite 保存一条用户消息和一条回答，重载后气泡 ID 一致。另在一轮运行中把第二条 `hi` 加入「下一轮」，765 次观察中只在自动接续时新增一个用户气泡，之前的气泡均保留。三次主动发送最终对应三条用户消息、三条回答。桌面记录与等待首字时的截图保存在本地 `short-message-replay-1796318234811/`。

项目树预览另修复了宽内容撑出视口的问题，表格保留局部横向滚动。旧 `.ppt` 只读提取当前版本幻灯片的顺序与文字，不读取已删除版本，不运行嵌入内容；加密、损坏或超出上限时保留原文件并显示原因。旧版 PPT、RTF、预览分类、服务和界面的六组相关测试共 128 项通过，不能用来替代文件树的单击验收。

**2026-12-03，简约阅读面修正前的根 CMD 桌面实测。** 构建标记 `24cf920c-8cff-4918-aa97-6c6f5dfe36a0`，入口 `index-D99k0Pqw.js` / `index-BrHjTc-T.css`。全新隔离配置从根脚本构建、启动、经过首次协议及工作台入口，原生窗口正常退出 0，无 renderer 异常。`index.html` SHA-256 为 `3cf3dff237916395618ef221d9b56b29e5ea26bfc752a24ee2f4d4f0b74c62a5`，原始结果 `actual-cmd-entry-1796303539509-538661e0/result.json`。

### 大仓库 / Large repositories

本机合成目录包含 4,097 个文件和子目录，按 128 项分页。两轮完整遍历均与预期清单逐项相符。另取首、中、尾页各五次，共计 81 次读取，耗时 P95 为 13.270ms，最大 14.825ms。16ms 主线程心跳的最大迟到为 5.402ms。这些时间来自 `WorkspaceService.listPage` 调用。复现命令为 `node scripts/v1391-file-tree-performance.cjs`。原始数据位于本地 `.impeccable/review/v1391-file-tree-1796299097462.json`。

With 4,097 synthetic directory entries and 128 entries per page, both full traversals returned every expected file and directory. Including five additional reads of each first, middle and last page, the service completed 81 reads with a P95 of 13.270ms and a maximum of 14.825ms. Its 16ms main-thread heartbeat was at most 5.402ms late.

在本地 Git 仓库新增 95,000 行，另修改一个 90,000 行文件中的 1,800 处。七组样本的主进程心跳最大迟到 14.123ms，满足既有 50ms 上限。取消在 0.351ms 内完成，未发布部分 Diff。完整数据、输入摘要、硬件与各轮内存采样见本地 `.impeccable/review/v1391-branch-diff-performance-1796299120898.json`。同目录运行 `node v1391-branch-diff-performance.cjs` 可以复现。

The Git fixture added a 95,000-line file and modified 1,800 locations in a 90,000-line file. Across seven service samples, main-process heartbeat lateness peaked at 14.123ms against the existing 50ms budget. Cancellation settled in 0.351ms and discarded the partial diff. The raw receipt contains the machine details, input sizes and per-sample memory readings.

## 历史构建 / Earlier builds

### 窗口与滑块修复后的首启 / First launch after window and slider fixes

从根目录实际运行 `run-experimental.cmd`，在 Windows 150% 缩放的独立实验配置中完成协议、手册、「先看工作台」、重载和新建会话进入模型设置。800×600 下，协议和手册的左右留白均为 24，上下均为 40 个逻辑像素。10 次可见控件点击通过，renderer 异常为零，应用和启动脚本正常退出。构建标识为 `69e61885-a58d-4e92-a45c-b82815c28a8b`，加载 `index-bpgShKGL.js` 与 `index-EvwTEQDd.css`。完整收据及十张原窗截图位于本地 `.impeccable/review/actual-cmd-entry-1796295654594-fd8df630/`。

The root `run-experimental.cmd` opened a fresh experimental profile at 150% Windows scaling. The test accepted the agreements, read the handbook, entered the workspace, reloaded and opened model settings from New conversation. Both dialogs centered at 800×600 with 24 device-independent pixels on each side and 40 above and below. Ten clicks on visible controls succeeded, the renderer recorded zero errors and the app and launcher exited normally. The local receipt records the build identifier, both renderer assets and ten native-window screenshots.

**思考等级。** 在有两条消息的会话中，920 像素宽的输入区直接显示滑块。鼠标、Home、右方向键、End、焦点和重载后的档位均通过。此前从中档快速连按 Home 和右方向键会误存高档。修复后重复 10 轮，两键间隔为 1 至 2 毫秒，每轮都立即显示中档，读屏值和最终保存值一致。收据为 `product-path-inline-reasoning-1796295871712` 和 `v1391-inline-reasoning-1796295872109`。修复前的复现保存在 `v1391-inline-reasoning-1796294941842`。

**Reasoning level.** A two-message conversation showed the inline slider in a 920-pixel-wide composer. Pointer input, Home, Right Arrow, End, focus and persistence after reload passed. Pressing Home and Right Arrow in quick succession from Medium previously saved High. On the repaired build, ten repetitions with 1 to 2 ms between keys immediately displayed Medium. Its accessible text and persisted value also read Medium every time. The local directories above contain the original reproduction and the verified fix.

### 上一构建的基线 / Previous build baseline

下列三项使用 `index-DUsOvrwh.js` 和 `index-jVOh_UEp.css`。该版的原生首启记录保存在 `actual-cmd-entry-1796291224244-1288ca9a`。

The following three checks used `index-DUsOvrwh.js` and `index-jVOh_UEp.css`. The local directory above contains that build's first-launch record.

**源码回归。** 完整 Vitest 运行覆盖 379 个文件，4,943 项通过，18 项按环境条件跳过，0 项失败。34 个 Node 测试文件共 308 项全部通过。Node 和 Web 类型检查、847 个文件的 Biome 检查、1.3.91 版本门、13,893 项资源预检、SDK 7 组、ACP 16 组和 Git 空白检查均通过。原始记录为 `v1391-liquid-source-locked-1796291252721-summary.json` 和 `v1391-liquid-final-checks-1796291252721-summary.json`。业务源码在运行期间稳定。占位提示测试的格式整理早于该文件执行，12 项断言全部通过。

**Source regression.** Across 379 Vitest files, 4,943 cases passed, 18 kept their environment-dependent skips and zero failed. All 308 Node cases across 34 files passed. Both type checks, Biome across 847 files, the 1.3.91 version audit, 13,893-resource preflight, seven SDK groups, sixteen ACP groups and the Git whitespace check passed. The two named receipts contain the commands, timing and input changes. Product code stayed stable throughout. Formatting of the placeholder test finished before its 12 assertions ran and passed.

**Git 审查。** 从项目进入审查，在实际分支菜单中用键盘改变比较基准，加载完成后焦点回到分支按钮。三个文件页列出 188 个文件，六个 Diff 页显示 5,001 行。跨文件和跨页评论、文件变更后的冲突提示与草稿保留、重试、不同审查范围，以及切换会话后迟到回执的隔离均通过。应用正常退出，验收前后产物指纹一致。收据为 `product-path-review-1796291462359` 和 `review-interaction-1796291462606`。

**Git review.** Selecting a comparison base from the project review menu by keyboard returned focus to the trigger after loading. The desktop listed 188 files over three pages and displayed a 5,001-line diff over six pages. Cross-file and cross-page comments, conflict feedback with draft preservation, retry, scope switching and isolation of late receipts after a session switch all passed. The app exited normally and its output hashes matched before and after the run.

**同一构建的流式性能。** 在 Core Ultra 9 275HX、24 个逻辑核、31.4 GiB 内存、Windows 10.0.26300 上，各以 1× 和 4× CPU 降速顺序运行。原生内容区 1920×1080，每次载入 6,000 条历史消息，以 25ms 间隔分 270 块回复，期间输入 12 次。输入到第二帧的 P95 分别为 13.7ms 和 99.2ms。最大帧间隔为 12.5ms 和 87.6ms。常速下长任务为零，4× 模拟下有一次 51ms 长任务，两档的连续忙窗数都为零。五个在屏历史节点保持身份与正文，侧栏、顶栏、Git 面板的纯 token 非计时 DOM 更新均为零。流式期间背景卸载，最终回复完整持久化一次。原始目录为 `v1391-stream-isolation-1x-1796292315659-79594fde-c47b-4ceb-94c4-df9d3e90a1b7` 和 `v1391-stream-isolation-4x-1796292349837-e9d9f9e2-4d04-4dc9-a24f-94c31ad6fa8e`。

**Streaming performance on this build.** On Windows 10.0.26300 with a Core Ultra 9 275HX, 24 logical CPUs and 31.4 GiB RAM, each run loaded 6,000 messages at 1920×1080, received 270 chunks at 25ms intervals and accepted 12 inputs. Input-to-second-frame P95 was 13.7ms at native speed and 99.2ms at simulated 4× CPU slowdown. Maximum frame gaps were 12.5ms and 87.6ms. Native speed recorded zero long tasks. The throttled run recorded one at 51ms. Both recorded zero consecutive busy windows. Five mounted history nodes retained their identity and text. The sidebar, top bar and Git panel recorded zero non-timer DOM changes from token-only updates. The backdrop unmounted during streaming and the final reply was persisted once.

### 会话、任务与文件恢复 / Conversation, task and file recovery

从归档管理取消和确认恢复的 11 组检查通过。样本包含 255 个根会话和 207 个子会话，重启后保留了会话层级、草稿、附件和暂停的计划。对于已停止的任务，重启后取消「继续」产生 0 次模型请求，确认产生 1 次普通请求。测试计划由用户计划接口写入，审批模式保留为 `request_approval`。

Eleven archive checks exercised cancel and confirm with 255 root conversations and 207 descendants. Conversation hierarchy, drafts, attachments and paused plans survived restart. On a stopped task, cancelling the continuation prompt sent zero model requests and confirming sent one ordinary request. The test seeded its plan through the user plan API and retained the `request_approval` permission mode.

文件检查点有独立的「恢复文件快照」确认框。取消时目标文件保持原样，确认时先创建安全快照，再逐字节恢复保存内容。撤销也经过取消和确认，最后逐字节回到恢复前的内容。其间无关文件、会话历史和审批记录保持一致，模型请求为零，SQLite 完整性检查通过。原始审计位于本地 `v1391-minimal-task-file-recovery-678b491d/recovery-paths-audit.json`。这组桌面测试使用隔离的合成工作区、与本轮实验版相同的 main 文件和较早的 `_lVyBaCr` 界面构建。

File checkpoints have a separate Restore file snapshot confirmation. Cancel kept the target bytes intact. Confirm created a safety snapshot and restored the saved bytes exactly. The test then cancelled and confirmed Undo, which returned the target to its exact pre-restore bytes. Unrelated files, conversation history and approval records remained intact. The run issued zero model requests and passed SQLite integrity checks. The local audit above identifies the raw receipts, the isolated synthetic workspace, the matching main-process binary and the earlier `_lVyBaCr` renderer used for these desktop checks.

### 窄窗与协作 / Compact windows and collaboration

800×600 的整窗截图显示，旧响应式样式在隐藏 Agent 名称时同时隐藏了图标。三个切换按钮现在只在窄窗收起文字，图标与可访问名称始终保留。简约首页 Tech Text 的两条辅助线也收进标题自身的宽度内。切换按钮的桌面检查会逐一测量图标，原有标题边界检查继续覆盖 800×600 和 1440×900。

At 800×600, an inherited responsive rule hid each Agent icon along with its label. The compact switcher now keeps the icons and accessible names when it collapses the labels. Simple's Tech Text guides stay within the heading. The desktop check measures all three icons individually and checks heading bounds at 800×600 and 1440×900.

在包含 20,600 条消息的测试数据上，桌面历史验收通过全部 11 组检查，覆盖滚轮双向分页、按问题跳转、大消息分段读取、重启后的项目名称和数据库完整性。Markdown 通过全部 7 组，覆盖流式列表的标题节点复用、围栏字面量、行内及块公式、文件链接、XSS 净化、回复完成后的正文一致性和重新挂载的缓存命中。两次使用 `index-_lVyBaCr.js` 和 `index-DWyJpdzE.css`。收据为 `product-path-history-1796288854229` 与 `product-path-markdown-1796288738121`。

The desktop history check passed all 11 groups on a fixture with 20,600 messages. It exercised wheel paging in both directions, jumps to questions, chunked reading of large messages, project names after restart and database integrity. Markdown passed all seven groups, including heading reuse during streamed lists, fenced literals, inline and block math, file links, XSS sanitization, final message consistency and cache hits on remount. Both runs used the renderer files named above.

通过桌面输入框发起两个子任务，展开实际输出。等待任一子任务时先收到 A，B 继续运行，等待全部时收到 B。同轮通过停止流式回复、同会话重新发送和在运行途中切换会话。对本地 MCP 固定文档的读取分别点击「允许一次」和「拒绝」，批准后工具实际执行一次，拒绝后执行零次，两份源文件的字节都保持一致。该轮使用本地测试服务，应用正常退出。原始记录为 `runtime-control-mcp-read-natural-1796287585142/result.json`，对应下节的 DRE 构建。

Two child tasks started from the desktop composer. Waiting for either returned A while B kept running. Waiting for all then returned B. The same session exercised stopping a streamed reply, resending and switching conversations during a run. Allow once executed a local MCP document read exactly once. Deny executed zero reads. Both source files retained their original bytes. The application exited normally. The named receipt uses local test services and the DRE build described below.

### 此前桌面复验 / Earlier desktop checks

**完整源码检查。** Vitest 选中 377 个文件，其中 374 个通过，3 个按环境条件跳过。4,913 项通过，18 项跳过，0 失败。34 份 Node 脚本与插件测试共 297 项全部通过。Node 和 Web 类型检查、843 个文件的 Biome 检查、1.3.91 版本检查、13,893 项资源预检、SDK 的 7 组和 ACP 的 16 组本地协议检查均通过。详见 `v1391-liquid-final-source-1796285316513-summary.json` 和 `v1391-liquid-final-checks-1796286116780-summary.json`。

**Full source checks.** Vitest selected 377 files. Of those, 374 passed and three kept their environment-dependent skips. The run passed 4,913 cases, skipped 18 and recorded zero failures. All 297 cases across 34 Node and connector test scripts passed. The Node and Web type checks, Biome across 843 files, version check, 13,893-resource preflight, seven SDK groups and sixteen ACP groups on local test services also passed. The two summaries above contain the commands and process results.

**窗口隐藏与最小化。** 接电状态下，使用真实 Windows 主窗口播放光轨首页标题，分别最小化和隐藏窗口。每次约 2.26 秒的观测中，稳定后标题更新均为零，恢复后可继续播放。同轮验证了真实启动步骤、初始化失败后的重试、日夜 Video Text，以及已知和未知上下文用量的显示。应用正常退出。收据为 `v1391-startup-home-1796285679324/result.json`。

**Hiding and minimizing.** With the host on AC power, Orbit's headline was playing when the native Windows window was minimized and then, in a separate observation, hidden. Each observation lasted about 2.26 seconds. The title recorded zero updates after settling and resumed when the window returned. The same run exercised real startup steps, retry after an initialization failure, day and night Video Text, and known and unknown context readings. The application exited normally. The receipt is named above.

**流式与输入。** 在 Windows 10.0.26300、Core Ultra 9 275HX、24 个逻辑核、31.4 GiB 内存的机器上，DRE 版桌面加载 6,000 条历史消息，以 25ms 间隔接收 270 个分块，并在流式过程中输入 12 次。常速下输入到第二帧的 P95 为 39.8ms，最大帧间隔 29.2ms，长任务为零。四倍 CPU 降速下分别为 153.6ms 和 129.2ms，10 个长任务合计 541ms，最长 63ms。两个档位均通过既有持续阻塞门槛。纯增量阶段三个面板的非计时 DOM 变化均为零，采样历史节点保留，最终回复的 270 个分块各持久化一次。两轮应用均正常退出。

**Streaming and input.** The DRE desktop renderer ran on Windows 10.0.26300 with a Core Ultra 9 275HX, 24 logical CPUs and 31.4 GiB RAM. Each run loaded 6,000 historical messages, received 270 chunks at 25ms intervals and accepted 12 inputs while streaming. At native speed the input-to-second-frame P95 was 39.8ms and the maximum frame gap was 29.2ms, with zero long tasks. At 4× CPU throttling those values were 153.6ms and 129.2ms, with ten long tasks totaling 541ms and a maximum duration of 63ms. Both runs met the existing sustained-blocking threshold. The three panels recorded zero non-timer DOM mutations during token-only updates, sampled history nodes retained their identity, and all 270 chunks appeared exactly once in the persisted reply. Both applications exited normally.

**文件搜索。** 在命令面板输入查询，185 个预期文件经 5 页全部出现，页面同时最多挂载 29 行。取消、忽略过期结果、通过键盘重试、Chat 模式的搜索限制，以及从托管工作树里打开正确文件均通过。搜索收据为 `product-path-search-1796283450891/result.json`。两档流式原始记录位于 `.impeccable/review/` 下的 `v1391-stream-isolation-1x-1796284803288-e30d7441-823e-45c0-a9d5-dd2ea22335fc` 和 `v1391-stream-isolation-4x-1796284930952-4ee4a75c-1554-42e2-95b2-b3b5b29af257`。机器参数、阈值与复现命令见下文。

**File search.** The command palette returned all 185 expected files across five pages and mounted at most 29 rows at a time. Cancellation, stale responses, keyboard retry, the Chat search restriction and opening the correct file in a managed worktree all passed. The receipt names above identify the search and streaming samples under `.impeccable/review/`. Machine specifications, thresholds and reproduction commands appear below.

**审批与文件操作。** 在同时使用临时 `USERPROFILE` 和 `LOCALAPPDATA` 的 Windows 验收进程里，点击「允许一次」后，决定已写入轨迹。系统的 PowerShell 受限语言模式随后拒绝启动该次原生文件操作。工具记录了失败，目标文件未写入。实验版的默认入口使用当前 Windows 账户与独立的应用数据目录。此项隔离测试见 `runtime-control-natural-1796284676077/result.json`。

**Approvals and file operations.** In a Windows acceptance process with both `USERPROFILE` and `LOCALAPPDATA` redirected, clicking Allow once persisted the decision. PowerShell Constrained Language Mode then rejected initialization of the native file operation. The tool recorded the failure and the destination file was never written. The default experimental launcher uses the current Windows account and a separate application data directory. The receipt above covers the redirected-profile run.

使用实验版默认的 Windows 账户环境，为原生沙箱创建了新的隔离配置和空工作区。通过产品的 `fileOperation` 写入并读回 29 字节的中英文文件，磁盘字节逐一匹配，进程清理已确认。收据为 `v1391-native-positive-oAe2I4/result.json`。

With the launcher's normal Windows account environment, the native sandbox received a fresh profile and empty workspace. The production `fileOperation` wrote and read back a 29-byte bilingual file. Its on-disk bytes matched and process cleanup was confirmed. The receipt is named above.

### 首次 DRE 构建 / Initial DRE build

**2026-12-03：新根CMD与完整源套件通过，同代桌面专项待验。** 完整收据`actual-cmd-entry-1796281142383-b128406b/result.json`为success=true：实际运行根`run-experimental.cmd`、构建217个main／2,521个renderer模块及三份preload，加载`index-DREoxC3c.js`／`index-B0z5ltwh.css`，协议／手册、无模型本地工作台、重载保留与新建会话模型配置路径通过；launcher与所属应用分别自然退出0。新完整源套件`v1391-liquid-verified-1796281212536`已结束，Vitest4,907通过／18条件跳过／0失败，Node279/279；95,000行Diff最新源基准及SSE默认容量4项通过。较早Dasx流式／启动／复制及视觉结果保留其构建代际，不能替代新DRE的桌面特效与性能收据，也不据源码检查宣称全部验收完成。

**2026-12-03: the new root CMD and complete source suites pass; same-build desktop checks remain pending.** The complete named entry receipt has success=true after executing the actual root launcher, building 217 main/2,521 renderer modules plus three preloads, and loading `index-DREoxC3c.js`/`index-B0z5ltwh.css`. Agreements/handbook, model-free local workspace, reload persistence and new-session model setup pass; the launcher and owned app independently exit naturally with code 0. New complete source run `v1391-liquid-verified-1796281212536` has finished with 4,907 Vitest passes/18 conditional skips/no failures and Node279/279. Latest 95,000-line Diff source and four default-capacity SSE checks also pass. Earlier Dasx stream/startup/copy/visual receipts keep their generation rather than certifying new DRE desktop effects/performance; source checks do not establish complete acceptance.

**本轮完整源套件。** `v1391-liquid-verified-1796281212536-summary.json`的377文件／4,925项中4,907通过、18既有条件跳过、0失败，Vitest自然退出0／751.656秒；Node33文件279/279、0失败／跳过、自然退出0／68.626秒。原单worker与断言／超时／跳过条件保留，不与旧轮或定向组合计数。`sourceUnchanged=false`仅两处桌面观察脚本：`scripts/local-review-interaction-smoke.mjs`及`scripts/workbench-visual-upgrade-effects.mjs`；产品、断言单测、配置及lock未漂移，不称整仓每字节冻结。独立`v1391-dre-sdk-run-control-20261203.json`的7项和`v1391-dre-acp-bridge-20261203.json`的16项通过、各自然退出0，使用本地HTTP夹具，不是付费供应商或真实外部客户端验收。

**This round's complete source suites.** The named verified summary records 377 files/4,925 cases: 4,907 pass, 18 retain existing conditional skips and none fail, with natural Vitest exit0 in751.656seconds. All279 Node cases across33files pass without failures/skips, exiting naturally with code0 in68.626seconds. Original single-worker assertions/timeouts/skip conditions remain; old/focused runs are not added. `sourceUnchanged=false` is limited to the two stated desktop-observation scripts; product, assertion tests, configuration and lock files do not drift, without claiming an every-byte frozen checkout. Separate named SDK7/ACP16 local-HTTP checks pass with natural exit0, not paid-provider or actual external-client acceptance.

**Windows链接条件补验。** `v1391-final-opt-in-two-junctions-20261203.json`单独启用两项原有Windows junction opt-in，用原测试文件通过51/51、0失败／跳过：Trae数据库经目录链接的拒绝与历史导入祖先目录链接的拒绝均实际通过。它是独立定向结果；完整源套件的18项原条件跳过及计数不回改，也不把51项累加成新全套。

**Windows link opt-ins, separate check.** The named receipt enables the two existing junction opt-ins and passes all51cases in the original test files without failures/skips. It includes rejection of Trae databases reached through directory links and history-import paths through ancestor directory links. This focused result neither changes the complete suite's original18conditional skips nor adds51cases to an invented new full run.

**此前完整源失败保留。** `v1391-liquid-motion-final-1796278289525-summary.json`覆盖375文件、4,914项：4,894通过、2失败、18条件跳过，Vitest自然退出1／702.368秒；Node33文件279/279、0跳过、自然退出0／67.913秒。两失败为继承输出管道预期拒绝却完成、分片CRLF行预算返回空；运行期间7处源码／脚本变化，`sourceUnchanged=false`原值保留。新完整套件独立通过，不回改此前失败；18项条件跳过不算能力通过。

**Earlier complete-source failures remain.** The prior motion summary records375files/4,914cases:4,894pass, two fail and18are conditionally skipped, with natural Vitest exit1 in702.368seconds; Node279/279 exits0 in67.913seconds. Failures concern an inherited output pipe resolving instead of rejecting and an empty split-CRLF line-budget result. Seven changed source/script paths retain `sourceUnchanged=false`. The new independent full run does not overwrite that failure, and conditional skips are not verified capabilities.

**实际入口。** 退出旧实验版窗口和托盘后，运行根目录[run-experimental.cmd](../run-experimental.cmd)。首次完成协议与手册后可选「先看工作台」；在「设置 → 外观与语言 → 界面风格 → 重载并应用」切换简约／光轨，再分别检查日夜。空工作区／空会话查看首页文字，零画布生图查看随机场景，输入栏查看思考等级与上传，项目／审查看文件树；显示偏好、输入、运行、隐藏和电源门会暂停装饰。先交实验版供用户体验验收，再生成对应安装包和SQL。

**Actual entry.** Close the old experimental window/tray instance, then run the linked root launcher. After agreements/handbook, choose Explore workspace; change Simple/Orbit under Settings → Appearance & language → Interface style → Reload and apply, then check day/night. Empty workspaces/sessions show titles, zero-canvas Studio shows random scenes, the composer exposes effort/upload, and Project/Review expose trees. Preferences, typing, runs, visibility and power gates pause decoration. Deliver the experimental app for experience acceptance before forming its matching installer and SQL.

### 新根CMD构建绑定 / New Root-CMD Build Binding

`actual-cmd-entry-1796281142383-b128406b/result.json`记录普通继承控制台中执行`cmd.exe /d /s /c run-experimental.cmd`，未预置协议同意、未替换为直启Electron。构建完成标识为`2c63900b-7574-44da-a4ac-4fea07ab7bce`；实际加载的JS SHA-256为`4beded45f718ec3c223d399de1d89b88b41f18ddcd89c0c2e51325a3a19252a7`，CSS为`8f1d6afbc526477f8135dc4347ce52770db93e85c5a5e63ac1bc7603753d467c`，进入与退出前身份相同。协议和手册均记录正常原生尺寸与800×600逻辑像素、DPR1.5的真实resize；经UI完成阅读和同意后进入供应商配置，再选择「先看工作台」，重载后保留，新建会话仍进入模型配置。rendererErrors为空，所属进程与listener退出后均无残留；合成profile与证据按请求保留。

The named receipt executes the exact root CMD in an ordinary inherited console, preserving agreement consent rather than replacing it with a direct Electron launch. The stated build-completion marker and JS/CSS SHA-256 values bind loaded entry resources before/after the session. Both agreements and handbook are observed at normal native size and an actual 800×600-logical-pixel resize at DPR1.5. UI consent leads to provider setup, Explore workspace persists after reload, and creating a session returns to model setup. Renderer errors are empty; owned processes/listeners are gone after exit, while the synthetic profile/evidence remain intentionally retained.

该收据是源码实验程序的首启／入口验收，不是Explorer字面双击、独立控制台、无网络或所有动效验收；正常已同意启动仍可能检查更新。没有聊天／付费模型请求、真实配置、安装器或发布包。当前DRE的两主题整窗动效、长会话、流式1×／4×与审查等自然路径仍待各自同代收据；下方Dasx成功不回填为DRE成功。

This verifies source experimental first-run/entry behavior, not a literal Explorer double-click, a separate console, offline operation or every effect. Accepted startup may check updates. It uses no chat/paid-model requests, real profile, installer or release app. DRE's whole-window theme effects, long history, 1×/4× streams and review/product paths still need same-build receipts; Dasx passes below are not relabeled as DRE passes.

### 前代Dasx独占流式复测 / Preceding Dasx Exclusive Stream Reruns

本节两份已完成流式收据仅绑定前代`index-DasxA176.js`／`index-B0z5ltwh.css`；原规模、门槛和结果保留。新根CMD的JS已变为DRE，即使主CSS相同也不等于已在新构建重测。

These two completed stream receipts bind only the preceding Dasx JS/CSS generation. Their fixture, gates and results remain intact. The new root CMD changes JS to DRE; unchanged main CSS does not establish a new-build rerun.

**复现。** 持有本代out后，独占、顺序运行`node scripts/v1391-stream-isolation-performance-smoke.mjs`；`MSH_STREAM_CPU_THROTTLE`分别为`1`和`4`，`MSH_STREAM_RETAIN_FIXTURE=1`，`MSH_STREAM_PROFILE=0`、`MSH_STREAM_TRACE=0`、`MSH_SMOKE_OWNED_ALWAYS_ON_TOP=0`。原始`preflight.json`、输入／帧／长任务、像素和最终`result.json`保存在各自收据目录，不与其他桌面实验重叠。

**Reproduction.** With this output present, run the named stream script exclusively and sequentially at `MSH_STREAM_CPU_THROTTLE=1` and `4`, with requested retention and profile/trace/always-on-top disabled as stated. Keep each run's raw preflight, input/frame/long-task samples, pixel evidence and final result together, without overlapping another desktop experiment.

**机器、规模与原门槛。** Windows x64 10.0.26300、Intel Core Ultra 9 275HX、24逻辑核、33,690,329,088字节内存；实际原生内容区1920×1080、DPR1，适合2560×1600工作区，协议初始1440×900并在finally恢复、清除emulation。每次使用6,000条持久历史、270个25ms分块（10预热＋160纯token＋100输入阶段）、12次可信CDP输入，测量260个增量事件；无Profiler／trace。原严格门槛为输入到两帧nearest-rank P95<1,500ms、最大帧间隔<4,000ms、最大renderer长任务<1,500ms，强制支持≥50ms Long Tasks；1,000ms窗内阻塞≥500ms记忙，连续3忙窗失败；三个panel纯token非计时DOM变更必须为0。12样本时该P95就是最大样本。这些是既定门槛，不是60fps保证；4×是此高端宿主的CDP renderer CPU模拟，不是实体低端机。

**Machine, fixture and original gates.** Windows x64 10.0.26300, Intel Core Ultra 9 275HX, 24 logical CPUs and 33,690,329,088 bytes RAM; actual native content is 1,920×1,080 at DPR1 within a 2,560×1,600 work area. Agreement geometry starts at 1,440×900 and is restored with emulation cleared in finally. Each run retains 6,000 persisted history messages and sends 270 chunks at 25ms (10 warmup, 160 token-only, 100 typing), with 12 trusted CDP inputs and 260 measured deltas, without profiling/tracing. Unchanged strict gates require input-to-two-frames nearest-rank P95<1,500ms, maximum frame interval<4,000ms and maximum renderer long task<1,500ms. Long-task support and ≥50ms entries are mandatory; a 1,000ms window blocked for ≥500ms is busy and three consecutive busy windows fail. All three panels require zero non-timer token-only DOM mutations. P95 is the maximum of 12 samples. These are declared gates, not a 60fps guarantee; 4× is simulated renderer CPU constraint on this high-end host, not physical low-end hardware.

**正式独占样本整体通过。** `v1391-stream-isolation-1x-1796277751664-0b2f200b-ef82-457f-a7fd-508e37595942/result.json`记录输入P95 12.8ms、最大帧12.5ms，10,380.8ms测量内长任务0／0ms、最长0、连续忙窗0。`v1391-stream-isolation-4x-1796277864396-4a818e8a-eb2c-4455-8469-32d804d8a59b/result.json`记录输入P95 146.8ms、最大帧112.4ms，10,636.6ms测量内7长任务／376ms、最长64ms、连续忙窗0。二者均6条功能断言通过：真实输入／发送与有界前景像素反馈、采样历史节点保留、三个可见唯一panel非计时变更0、原性能门、空闲背景自然挂载后在运行采样帧与新增记录中保持卸载，以及唯一持久助手消息完整且恰有270分块。runtime／fixture错误为空，单次流请求，程序自然退出0、无signal，provider已关闭；夹具按请求保留，不写成删除成功。

**Formal uncontended samples pass overall.** The 1× receipt records input P95 12.8ms, maximum frame 12.5ms, no long tasks over 10,380.8ms of measurement and zero consecutive busy windows. The exclusive 4× receipt records input P95 146.8ms, maximum frame 112.4ms, seven long tasks totaling 376ms with 64ms maximum over 10,636.6ms, and zero consecutive busy windows. Both pass six functional assertions: real composer input/send and bounded foreground pixel feedback; retained sampled historical nodes; three unique visible panels with zero non-timer mutations; original performance gates; naturally mounted idle backdrops remaining unmounted in sampled active-run frames/addition records; and one complete persisted assistant message containing all 270 chunks exactly once. Runtime/fixture errors are empty, each uses one stream request, the app exits naturally with code 0/no signal and the provider closes. Fixtures are retained as requested, not reported as successfully deleted.

**构建绑定与证据边界。** 两次加载前后资源身份相同：`index-DasxA176.js` SHA-256为`a9bedbcb423dbf3a30af2491dcea8f6823af398a693a76761877d4d193e7bab1`，`index-B0z5ltwh.css`为`8f1d6afbc526477f8135dc4347ce52770db93e85c5a5e63ac1bc7603753d467c`。较早同代4×并发样本`1796277705099`与主任务`1796277694057`相互重叠，只保留对照，不计入这对独占结果。旧out原4×首败`1796275299299`的9连续忙窗仍失败，且未到完整消息持久断言，不能补记通过；旧out修正原生几何的1×也已通过，故不能把改善全部归因于新增contain。详尽复现／旧失败索引在忽略目录`v1391-stream-current-out-20261203-checklist.md`。DOM观察不是React调用／协调计数；仅覆盖已挂载采样历史，不证明所有未加载页的自由滚动、选区与跳转。输入计时从renderer事件开始，不是物理键盘／显示扫描；未证明真实供应商、通用SSE背压、真实用户数据、安装或全部自然产品路径。

**Build binding and evidence limits.** Loaded before/after resource identities match the stated JS/CSS SHA-256 values in both runs. Earlier current-output 4× sample `1796277705099` overlaps root sample `1796277694057` and remains comparison-only, excluded from this uncontended pair. Old-output first 4× failure `1796275299299` still fails with nine consecutive busy windows; it never reaches complete-message persistence and must not receive that pass retrospectively. An unchanged-old-output native-geometry 1× control also passes, so improvement cannot be attributed solely to new containment. The ignored `v1391-stream-current-out-20261203-checklist.md` retains reproduction, failures and diagnostics. DOM observation is not React render/reconciliation counting; sampled mounted history is not every unloaded page's scrolling, selection or jumps. Input timing begins at the renderer event, not physical keyboard/display scanout. This does not certify real providers, general SSE backpressure, user data, installation or all natural product paths.

### 本代数据与分页复测 / Current Data And Pagination Reruns

**4,097项文件树最新复测。** `v1391-file-tree-1796282688704.json`在上述Windows／Ultra9／Node24.19.0上调用实际WorkspaceService.listPage，3,840文件＋257目录、每页≤128项，两轮各33页均4,097唯一项、0重复／缺失，空目录与耗尽目录均0项／null游标。81请求p95 35.484ms、最大39.5ms，测量2,040.288ms；16ms心跳126样本迟到p95 0.546ms、最大6.64ms。功能与清理通过，`performanceGate.evaluated=false`，没有新设数值SLO。收据SHA-256为`8aff978d6080e14743e8bc378fec0aeff559dedba871447a29716ab779215e74`。这是同代后端源服务合成样本，不是renderer／IPC、真实任意仓库或低端实机认证，不覆盖旧测量。

**Latest 4,097-entry file-tree rerun.** On the stated Windows/Ultra9/Node24.19.0 host, real WorkspaceService.listPage traverses3,840files and257directories in pages≤128. Both33-page traversals return4,097unique entries without duplicates/missing entries; empty/exhausted directories return no entries and a null cursor. Across81requests, p95 is35.484ms and maximum39.5ms over2,040.288ms. A16ms heartbeat has126samples with0.546ms p95/6.64ms maximum lateness. Functionality/cleanup pass; `performanceGate.evaluated=false` retains no invented numerical SLO. The stated SHA binds a same-generation backend-source synthetic sample, not renderer/IPC, arbitrary real repositories or physical low-end acceptance, without overwriting old measurements.

**此前文件树复测保留。** `v1391-file-tree-1796277999251.json`同规模两轮完整、81请求p95 36.985ms／最大41.737ms，测量2,414.157ms，149心跳迟到p95 0.597ms／最大6.168ms；功能、清理与自然退出0通过，无数值SLO。其收据SHA-256为`a15efcea833b6521a749ab9077604de2acdaa3bbdc9901d20bf3f90b90be278d`，保持原值，不改写为最新复测。

**Earlier file-tree rerun retained.** The prior named receipt keeps both complete same-sized traversals,81requests at36.985ms p95/41.737ms maximum over2,414.157ms, and149heartbeat samples at0.597ms p95/6.168ms maximum lateness. Functionality, cleanup and natural exit0 pass without a numerical SLO; its stated SHA and measurements are not rewritten as the latest run.

**1GiB单会话导入新复测。** `v1391-history-import-1796278122516.json`记录Node24.19.0、65,536消息／1,073,741,824正文UTF-8字节，ZCode输入1,118,183,424字节。扫描39,864.38ms、导入47,770.78ms；导入期间另一会话1,395次读取p95 2.62ms、最大7.06ms，16ms定时器迟到p95 57.26ms、最大86.28ms。首屏含提问标记226.30ms，50次历史页p95 10.44ms、最大11.12ms；扫描／导入采样峰值RSS为293,998,592／177,078,272字节。完整正文散列`48796a19143ed24d9e4cf63dfe4b97f6f504e3c32d40cc91eaa77f6a912573d4`一致，passed／cleaned均true，进程自然退出0。收据SHA-256为`e8288faa12f2dee063e90a1f252534dcb965549b1c8c5c8dd7ad58f058bc670a`。这是本代Node后端源服务合成数据，不是10GiB、全部来源格式、真实用户数据库或整窗渲染零阻塞证明。

**New 1GiB single-session import rerun.** The receipt records Node 24.19.0, 65,536 messages/1,073,741,824 UTF-8 body bytes and a 1,118,183,424-byte ZCode input. Scan takes 39,864.38ms and import 47,770.78ms. During import, 1,395 other-session reads have 2.62ms p95/7.06ms maximum, while a 16ms timer has 57.26ms p95/86.28ms maximum lateness. First-page/question-marker reading takes 226.30ms; 50 earlier pages have 10.44ms p95/11.12ms maximum. Sampled scan/import peak RSS is 293,998,592/177,078,272 bytes. The complete body SHA-256 matches the stated value, passed/cleaned are true and the process exits naturally with code 0. The stated receipt SHA-256 binds this current Node backend-source synthetic sample, not 10GiB, all source formats, a real user database or zero-blocking whole-window rendering.

**95,000行Diff最新源基准。** `v1391-branch-diff-performance-1796281023599.json`在上述Windows／Ultra9／Node24.19.0下，以95,000新增行、90,000原行及1,800变更行完成7样本，功能与原性能门均true、errors为空。原10ms心跳最大迟到门仍50ms，7样本最大13.858ms；原取消门仍500ms，实测0.383ms且无部分快照发布。源SHA-256为`02e215b4f6421dd6d91f273268b4d812e0f96cb8a476029182b8e99fbb81fb4f`。较早`1796280064976`的51.313／50.666ms与性能总门false保留；不拿更早绿色收据覆盖。该样本是本地合成Git／Node源服务，心跳不是浏览器Long Tasks；完整有界hunk先处理后分页，超缓存预算的大detail不缓存，不证明最终renderer或安装包。

**Latest 95,000-line Diff source benchmark.** The named receipt runs seven samples on the stated Windows/Ultra9/Node 24.19.0 host with 95,000 added lines and a 90,000-line original/1,800 changed lines. Functionality and the original performance gates pass with no errors. Maximum lateness is 13.858ms against the unchanged 10ms-heartbeat/50ms ceiling; cancellation settles in 0.383ms against the original 500ms gate without publishing a partial snapshot. The stated source SHA binds this run. Earlier receipt `1796280064976` retains its 51.313/50.666ms observations and failed performance result. Synthetic local-Git/Node-service heartbeats are not browser Long Tasks; full bounded hunks precede paging and oversized detail is not cached, without certifying the final renderer or installer.

**SSE默认容量专项。** `v1391-runtime-sse-budget-20261203-typefix.json`为4/4、0失败／跳过、自然退出0；对应测试SHA-256为`11abee7029941ce07995dc56fa7fad0e5b832c37f9193f7a6873c2d3c1279abf`，独立Node类型与单文件Biome通过。两项容量测试使用真实loopback HTTP暂停消费者、原生write自然false、真实断连和同SQLite重开后按完整cursor回放，分别实际触及未改的4,096事件／4MiB默认上限；另有常量契约和受控false／drain的出队测试。首次／重复／类型修正三份收据各自保留，不相加。生产SSE逻辑和限额未改；这补齐此前容量分支缺口，不是远程慢网、长时拥塞、任意socket内存上界、随机进程崩溃或整产品验收。

**Default-capacity SSE checks.** The final type-fixed receipt passes four cases without failures/skips and exits naturally with code 0, bound to the stated test SHA; independent Node typecheck and single-file Biome pass. Two capacity cases use an actually paused loopback HTTP consumer, natural native-write backpressure, real disconnection and full-cursor replay after reopening the same SQLite database, reaching the unchanged 4,096-event and 4MiB limits separately. The other cases check constants and controlled false/drain dequeueing. Initial, repeated and type-fixed receipts remain separate rather than being added. Production SSE logic/limits are unchanged. This closes the earlier capacity-branch gap, not remote slow-network, sustained-congestion, arbitrary socket-memory, random-process-crash or whole-product acceptance.

### 前一八项效果基线 / Preceding Eight-Effect Baseline

前一八项阶段已作局部源码适配：Tech字形裁切／轮廓、Blur模糊／位移、Stroke SVG描边填充、Particle Canvas采样聚字，以及PillNav、Folder、DriftWall和灰阶Cubes。其PillNav已被本轮GooeyNav替换，DriftWall扩展为五场景之一，Cubes预算与标题短语也继续调整。实际现行范围见[设计说明](../DESIGN.md)和[完整来源](../THIRD_PARTY_NOTICES.md)。**`index-Bej3yDly.js`／`index-CisSVBa5.css`又早于该八项，不能证明任一后续效果；下面八项结果也不能证明本轮追加范围。**

The preceding stage adapted Tech glyph clipping/outlines, Blur offsets, Stroke SVG drawing/fill, Particle Canvas sampling, PillNav, Folder, DriftWall and grayscale Cubes. This stage replaces PillNav with GooeyNav, expands DriftWall to one of five scenes and changes Cubes budgets/title phrases. [Design](../DESIGN.md) and [source notices](../THIRD_PARTY_NOTICES.md) describe current scopes. **`index-Bej3yDly.js`/`index-CisSVBa5.css` predates even those eight. Neither its results nor the later eight-effect baseline certifies this additional scope.**

### 八项基线的完整源回归 / Complete Source Regression Of The Eight-Effect Baseline

`v1391-liquid-reactbits-final-1796273106939-summary.json`记录一次完整默认回归：Vitest356文件、4,803项中4,785通过、18保留既有条件跳过、0失败，子进程748.250秒；Node脚本／插件30文件241/241、0失败／跳过，77.879秒。两子进程自然退出0，未把定向组或旧轮结果相加。Node24.19.0、原单worker与原断言／超时／跳过条件保留，TEMP／TMP仅指向本轮专属目录。

`v1391-liquid-reactbits-final-1796273106939-summary.json` records one complete default regression: 4,785 of 4,803 Vitest cases pass across 356 files, with 18 existing conditional skips and no failures, in 748.250 seconds of child-process time. All 241 Node script/plugin cases across 30 files pass without failures/skips in 77.879 seconds. Both children exit naturally with code 0; focused or historical runs are not added. Node 24.19.0, one worker and original assertions/timeouts/skip conditions remain; TEMP/TMP point only to this run's dedicated directory.

根CMD阶段双类型、Biome799文件、1.3.91版本门及`pnpm package:check`的13,893资源检查通过。完整回归快照`sourceUnchanged=false`原值保留：6处变化均为`scripts/`桌面验收夹具及其中一个测试文件，业务源码、配置与lock未漂移；不是“整仓每字节冻结”。这些结果不证明GUI、低端实机或干净安装已通过。

The root-CMD stage passes both type checks, Biome across 799 files, the 1.3.91 gate and `pnpm package:check` over 13,893 resources. The full-regression inventory retains `sourceUnchanged=false`: six changed paths are desktop-observation scripts and one related test under `scripts/`, with no product/configuration/lock drift. It is not an every-byte frozen checkout. These results do not establish GUI, physical low-end or clean-install acceptance.

### 新增效果独立浏览器观察 / Isolated Browser Observations Of New Effects

**CTX CountUp离屏Electron组件观察。** `context-countup-offscreen-1796282724460/result.json`以实际ContextMeter／ContextCountUp源码及当前CSS，在不可见、不可聚焦的Electron45.2.1／Chromium156离屏窗口完成简约／光轨×日夜×确认AC full／economy共8组。两处真实计数从运行30,000到空闲60,000时出现360ms有界中间值；可访问名称、title及权威dataset立即保持60%／60K。每组20次running更新新增RAF为0，同值不重播，关闭动效立即取消并落值；10项定向测试与四文件Biome通过。passed=true、errors为空，保留一条开发夹具CSP警告。使用合成用量和供电桥，不是自然产品导航、最终DRE桌面bundle、硬件电源或性能基准；此前Chrome／Vite工装失败保留，不算产品通过。

**CTX CountUp, offscreen Electron components.** The named receipt loads actual ContextMeter/ContextCountUp source and current CSS in an invisible, nonfocusable Electron45.2.1/Chromium156 window. Eight Simple/Orbit×day/night×confirmed-AC full/economy combinations pass. Both counters show bounded360ms intermediate values for a real running30,000→idle60,000 change while accessible names, titles and authoritative datasets immediately retain60%/60K. Each20-update running sequence adds zero RAF requests; identical values do not replay, and motion-off cancels/settles immediately. Ten focused tests and four-file Biome pass. `passed=true` and empty errors retain one development-fixture CSP warning. Synthetic usage/power bridges are not natural product navigation, final DRE bundle, hardware-power or performance acceptance; earlier Chrome/Vite fixture failures remain separately recorded.

**五种生图背景组件观察。** `studio-five-backgrounds-1796277109104/result.json`在Chrome158真实源组件隔离回放中记录5场景×2风格×2色板共20组合，均有像素／transform或paint增长，external与errors均0；disabled及五种减少动效静止，电池paused。Spiral3D依次3D关闭0canvas→AC economy 0→full 1个WebGL canvas→再关闭0，mode不变；context-loss后paint5在300ms后仍5，恢复后到7。26项定向测试和web typecheck通过。这不是自然ImageStudio导航、最终bundle或整机性能认证，不与下方旧桌面结果拼接。

**Five Studio backgrounds, component observation.** `studio-five-backgrounds-1796277109104/result.json` records 20 combinations (five scenes×two styles×two palettes) using isolated actual source components in Chrome 158. Each shows pixel/transform/paint growth, with zero external requests/errors; disabled and five reduced-motion variants are stationary, and battery pauses. Spiral3D goes from zero canvases at 3D-off/economy to one WebGL canvas at full and back to zero with the same mode. Context loss holds paint count 5 for 300ms, then restoration reaches 7. All 26 directed tests and web typecheck pass. This is not natural Studio navigation, the final bundle or machine-performance certification, and is not combined with historical desktop receipts.

**十一短语与签名实时录屏。** `home-phrases-signature-videos-1796277271041/result.json`及两段1200×760、约23.3秒WebM记录自然简约日间8句／光轨夜间6句，以及各两次真实Logo菜单显示／重播Haiming。无时钟加速或产品seek；实际重开解码7帧并人工查看，errors为空。配套960×608 WebP只是4fps／22秒抽样预览，不代表动画实时帧率。条件为受控AC、关闭3D的headless实际React／CSS空会话，不是桌面、安装或真实IME证明；素材仍Git忽略，不成为README目录依赖。

**Real-time phrase/signature recordings.** `home-phrases-signature-videos-1796277271041/result.json` and two 1200×760 WebMs of about 23.3 seconds record eight natural Simple-day phrases and six Orbit-night phrases, plus two actual Logo-menu signature show/replay actions each. No clock acceleration or product seek is used; seven frames were reopened/decoded and inspected with no errors. Companion 960×608 WebPs are sampled 4fps/22-second previews, not real-time animation-rate evidence. Controlled-AC/3D-off headless actual React/CSS is not desktop, install or real-IME certification. Media remain ignored without a README directory dependency.

**普通代码块组件观察。** `code-block-browser-1796277101458/result.json`以Chromium133真实源码组件覆盖简约／光轨×日夜×680／1440宽共8变体，结果通过；56项定向测试与web typecheck通过。实际DOMPurify恶意输入样本无XSS，未知语言／大小写、行号开关、内存clipboard键盘／失败重试、4097行73459字符完整Range／复制、横向滚动均核对；60批流式每变体记录120次稳定块复用。复制夹具是内存clipboard，未冒充Windows系统剪贴板；这是源组件headless，不是自然Electron路径、全量安全或生产性能结论。

**Ordinary code blocks, component observation.** `code-block-browser-1796277101458/result.json` passes eight actual-source Chromium 133 variants (Simple/Orbit×day/night×680/1440 widths), alongside 56 directed tests and web typecheck. Samples check DOMPurify against malicious input with no XSS, unknown/case-varied languages, line toggles, in-memory clipboard keys/failure retry, complete Range/copy of 4,097 lines/73,459 characters and horizontal scrolling. Sixty streamed batches record 120 stable-block reuses per variant. The clipboard fixture is not the Windows system clipboard, and headless source components are not natural Electron, complete security or production-performance certification.

**十一文案与签名定向观察。** `home-hero-signature-1796276368504/result.json`记录5个场景、errors为空；四种风格／色板／语言组合观察到真实0→1→2自然推进、简约首句VideoText、十一句稳定几何，以及390px、减少动效、菜单键盘和4.2秒原生鼠标选区的节点／锚点保持。真随机抽样与12次重渲染／重挂载核对首个空会话签名收据；源码定向138项通过。这是受控AC、关闭3D的headless真实React组件与产品CSS，不是Electron、安装包或真实IME认证。七笔Haiming为原创SVG，未引入Lastoria／OpenType／Vue／Motion。

**Eleven phrases and signature, focused observation.** `home-hero-signature-1796276368504/result.json` records five scenarios with no errors. Four style/palette/locale combinations show natural 0→1→2 phrase progression, first-phrase Simple VideoText and stable eleven-phrase geometry. It also checks 390px, reduced motion, menu keys and 4.2-second native mouse selection with retained nodes/anchors. Real random sampling plus 12 rerenders/remounts check the first-empty-session signature receipt; 138 directed source cases pass. This controlled-AC, 3D-off headless real-React/product-CSS fixture is not Electron, package or real-IME certification. All seven Haiming paths are original SVG, without Lastoria/OpenType/Vue/Motion.

**ThoughtLine定向观察。** `thought-line-browser-1796276634586/result.json`在简约／光轨×日夜四态中，各发送720个reasoning增量／90帧，开发版Profiler的状态提交数保持2→2，原生details收起／Enter展开且保留6602字，正文到达转Generating。审批、减少动效、motion-off和隐藏时运行动画为0，390px无横溢；22项定向单测通过。实际组件／store与产品CSS的隔离Chromium不等同生产性能或Electron自然工作流E2E；真实ChatView接入仍保留完整思考和原生details，没有新时钟或演示进度。

**ThoughtLine, focused observation.** `thought-line-browser-1796276634586/result.json` sends 720 reasoning deltas across 90 frames in each Simple/Orbit×day/night combination. Development-Profiler status commits remain 2→2, native details stays collapsed/opens with Enter while retaining 6,602 characters, and body arrival switches to Generating. Approval, reduced motion, motion-off and hidden conditions have zero running animations; 390px has no horizontal overflow. All 22 directed cases pass. Actual components/store and product CSS in isolated Chromium do not establish production performance or Electron natural-workflow E2E; ChatView retains full reasoning/native details without a new clock or demo progress.

**后续Cubes帧率对照，不是整窗性能结论。** `cubes-cadence-before-1796275414540/result.json`与`cubes-cadence-after-1796275581624/result.json`在同机Windows10.0.26300／Ultra9 275HX／24逻辑核、Chromium133.0.6943.16、1380×800下，加载真实Cubes模块并合成AC预算；同一时间轴有实际`drawImage`的一帧只计一次。full空闲13.4→60.3fps、指针14.1→60.1fps，新指针间隔p95 16.8ms；AC economy空闲9.2→30.1fps、指针8.7→29.9fps，新指针p95 33.4ms。两版历史静置和暂停均0绘制；新历史指针31.4fps、p95 50ms、最大1650ms，保留该异常。指针由Node驱动，绘制间隔不等同主线程长任务；这不是最终Electron、真实电源、流式负载或实体低端机验收。源码改为48角度图集及60／30Hz预算，定向22/22通过；旧八项完整回归不覆盖本次改动。

**Later Cubes cadence comparison, not whole-window performance acceptance.** `cubes-cadence-before-1796275414540/result.json` and `cubes-cadence-after-1796275581624/result.json` load the real module under synthetic AC budgets on the same Windows 10.0.26300/Ultra9 275HX/24-logical-core machine, Chromium 133.0.6943.16 and 1,380×800 viewport. A timestamp with actual `drawImage` counts once. Full-budget idle rises from 13.4 to 60.3fps and pointer from 14.1 to 60.1fps, with new pointer-interval p95 16.8ms. AC economy idle rises from 9.2 to 30.1fps and pointer from 8.7 to 29.9fps, with new pointer p95 33.4ms. Both revisions draw zero frames during history rest/pause. New history-pointer measurements are 31.4fps/p95 50ms/maximum 1,650ms; the anomaly is retained. Node-driven input and drawing intervals are not main-thread long-task measurements, final Electron, real-power, streaming-load or physical low-end acceptance. The source uses a 48-angle atlas and 60/30Hz budgets, with 22/22 focused tests; the preceding eight-effect full regression does not cover this change.

**同工作树4,097项文件树重测。** `v1391-file-tree-1796274321875.json`使用真实WorkspaceService.listPage，3,840文件＋257目录、每页≤128项，两轮各33页完整遍历，均4,097唯一项、0重复／缺失；81次请求p95 35.619ms、最大38.213ms，测量2,448.336ms，夹具已清理。Windows10.0.26300／Node24.19.0／Ultra9 275HX。`performanceGate.evaluated=false`，未增设或放宽SLO；这是同工作树后端合成基准，不是renderer／IPC、任意真实大仓库或低端实机性能验收，不替代下方早期收据。

**Same-tree 4,097-entry file-tree rerun.** `v1391-file-tree-1796274321875.json` exercises real WorkspaceService.listPage with 3,840 files/257 directories, pages capped at 128 and two 33-page complete traversals, each returning 4,097 unique entries with no duplicates/missing entries. Across 81 requests, p95 is 35.619ms and maximum 38.213ms over 2,448.336ms of measurement; the fixture is cleaned. The machine uses Windows 10.0.26300, Node 24.19.0 and Ultra9 275HX. `performanceGate.evaluated=false`: no SLO is invented or relaxed. This same-tree backend synthetic benchmark is not renderer/IPC, arbitrary-repository or physical low-end acceptance and does not replace earlier receipts below.

`home-title-browser-1796273586654`保留真实组件日夜／窄窗及五效果拼图。`home-title-videos-1796273994796`另有真实React组件与产品CSS的20.40秒简约日间录像，实际Video Text playing→Blur→Tech；20.36秒光轨夜间录像为自然首轮Typewriter→Particle→Stroke，未强排或seek效果。均为1000×540 VP8 WebM、受控AC／关闭3D的隔离Chromium，0 pageerror；重新解码1／3／6／9／12／16／18秒七帧均不同，记录时间线、帧SHA与像素差。它们不是最终Electron全流程、整窗GPU或性能证明。

`home-title-browser-1796273586654` retains real-component day/night/narrow views and a five-effect contact sheet. `home-title-videos-1796273994796` additionally records real React/product-CSS sequences: 20.40 seconds of Simple day Video Text playing→Blur→Tech and 20.36 seconds of Orbit night typewriter→Particle→Stroke, without forced ordering or seeking. Both are 1,000×540 VP8 WebM in isolated Chromium with controlled AC and 3D disabled, with no page errors. Re-decoded frames at 1/3/6/9/12/16/18 seconds differ, with timelines, frame hashes and pixel differences retained. They do not establish final Electron end-to-end, whole-window GPU or performance acceptance.

`cubes-browser-1796272479021/result.json`保留8张真实Cubes模块／样式的1380×800与390×780日夜截图，受控AC下两个指针位置均测得像素变化，色板严格中性RGB。这是组件级像素观察，不替代完整Electron、真实电源切换或长会话负载验收。全部截图、录屏和原始收据均在Git忽略目录，不成为README图片目录依赖。

`cubes-browser-1796272479021/result.json` retains eight day/night screenshots of the real Cubes module/style at 1,380×800 and 390×780. Both pointer positions produce measured pixel changes under controlled AC, with strictly neutral RGB colors. This component-level observation is not complete Electron, real power-transition or long-history load acceptance. All screenshots, recordings and raw receipts remain Git-ignored and add no README media-directory dependency.

### 新增八项前的构建与完整源验证 / Build And Complete Source Checks Before The Eight Additions

此前根CMD实验构建入口为 `index-Bej3yDly.js`／`index-CisSVBa5.css`；125文件out清单 `v1391-exp-Bej3yDly-out.json` 的SHA-256为 `44d2b66ed7ad4dea36f58516d38eed4dede841d9c6681241ec61027427b73593`。这是历史实验构建，不是本轮追加out或上一候选安装器的身份，也不证明正式包已重建。

The preceding root-CMD experimental build used `index-Bej3yDly.js`/`index-CisSVBa5.css`. Its 125-file output inventory `v1391-exp-Bej3yDly-out.json` has SHA-256 `44d2b66ed7ad4dea36f58516d38eed4dede841d9c6681241ec61027427b73593`. This is historical, not this additional output or the preceding installer's identity, and not evidence of a rebuilt release package.

`v1391-liquid-frozen-1796269864633` 的完整默认源套件自然退出0：Vitest350文件，347执行通过、3整文件保留既有条件跳过；4,734项中4,716通过、18条件跳过、0失败，709.500秒。Node脚本／插件27文件205/205、0失败／跳过，63.681秒。产品源码、测试源码、配置与lock在运行期间不漂移；观察清单中的 `scripts/v1391-material-smoke.mjs` 与 `scripts/v1391-startup-home-smoke.mjs` 变化，所以总清单 `sourceUnchanged=false` 原值保留。不将条件跳过写成能力通过，也不与旧轮计数相加。

The complete default source suites under `v1391-liquid-frozen-1796269864633` exit naturally with code 0. Vitest covers 350 files: 347 execute successfully and 3 whole files retain existing conditional skips; 4,716 of 4,734 cases pass, 18 are conditionally skipped and none fail, in 709.500 seconds. All 205 Node script/plugin cases across 27 files pass with no failures/skips in 63.681 seconds. Product/test source, configuration and lock files do not drift during execution. The inventory includes changes to `scripts/v1391-material-smoke.mjs` and `scripts/v1391-startup-home-smoke.mjs`, so its overall `sourceUnchanged=false` is retained. Conditional skips are not verified capabilities, and separate runs are not added together.

### 新增八项前的标题与启动桌面分项 / Title And Startup Observations Before The Eight Additions

同构建 `v1391-startup-home-1796270457065` 的真实光轨空闲轨迹和录屏覆盖两次完整打字／停留／删除循环：WebP49帧、6.981秒，标题框保持266×45.59375px。该轮随后在最小化后的 `document.hidden`／完整标题断言等待超时，**整体仍为失败，原因待查**；可观看片段和先通过的分项不代替该整体结果。

On this same build, `v1391-startup-home-1796270457065` records two complete idle Orbit typing/hold/delete cycles in a 49-frame, 6.981-second WebP, with a stable 266×45.59375px heading box. That run later times out waiting for `document.hidden`/the complete title after minimizing. **Its overall result remains failed, with cause pending.** The recording and earlier passing subchecks do not replace that result.

同构建较早的 `v1391-startup-home-1796269966588` 在原生AC economy状态录得简约标题字形内视频：WebP19帧、2.516秒，2,947个字形内采样像素中1,805个变化。该轮后续光轨循环等待失败也保留，不将简约分项移写为整轮成功。启动真实阶段、错误重试等片段与全部失败收据均留在忽略目录；其他材质、生图与性能分项待各自收据。

An earlier same-build run, `v1391-startup-home-1796269966588`, records Simple's glyph-clipped video under native AC-economy conditions: a 19-frame, 2.516-second WebP and changes in 1,805 of 2,947 sampled glyph pixels. That run's later Orbit-cycle wait failure is also retained; the Simple subcheck is not an overall pass. Real startup-stage/retry captures and all failure receipts remain ignored. Materials, Image Studio and performance require their own receipts.

**较早静态阶段，不是本次最终out / Earlier static stage, not this revision's final out：** 电源调整后Node／Web类型、Biome786文件、版本门、diff-check及213main／2,481renderer／3preload构建通过。入口为 `index-fOggrjYE.js`、`index-C_ubXp_X.css`、`StartupStepList-Dn3gXl6g.css`；125文件 `v1391-exp-fOggrjYE-out.json`，SHA-256 `2a7ef9fdfbd9334b68aa7e38733d253c9a1ded84a69391513652b126b9ced815`。该阶段早于后续标题、输入、背景与首次进入改动，不能绑定本次最终实验界面。 / Post-power-fix types, lint, version/whitespace gates and build passed at this earlier stage. The listed entries and inventory predate later title, input, background and first-entry changes and do not bind the final experimental UI.

日间空输入原生文字与轮播叠加、短窗草稿后卡片裁切、小工作站按钮日间指针光照均有源码修复；只登记静态阶段，不预填新可视通过。

Source fixes address overlapping native/rotating empty-input text by day, cards clipped below drafts in short windows and day-mode pointer light on compact workstation buttons. This registers the static stage, not a new visual pass.

下列完整源验证属于较早阶段，不能覆盖随后追加的源码。各组定向测试有重叠，不累加成新一轮全量；旧截图和旧renderer字节不绑定本轮。下方历史总章、旧失败及 `index-D6fQKVKi.css` 原构建身份保留。

The complete source-validation stage below predates later additions. Focused groups overlap and are not added into a new full run. Old screenshots and renderer bytes do not bind this revision. The history chapter, earlier failures and the original `index-D6fQKVKi.css` build identity remain intact.

### 新增效果完整源阶段（后续修复前） / Effect-source stage before the later fix

包外前缀 `v1391-liquid-exp-1796264624767` 的完整源套件自然退出0。Vitest349文件为346执行通过、3整文件按既有条件跳过；4,679项中4,661通过、18条件跳过、0失败，613.600秒。Node脚本／插件25文件201/201、0失败／跳过，63.816秒。这是一轮完整执行，不合并旧全量或定向结果；它早于后续App.tsx重试及AC economy电源／视频调整，不是这些修复后的最终回归，也不覆盖新增Node CSS契约文件。

The complete source suites under the external prefix `v1391-liquid-exp-1796264624767` exit naturally with code 0. Vitest covers 349 files: 346 execute successfully and 3 whole files retain existing conditional skips; 4,661 of 4,679 cases pass, 18 are conditionally skipped and none fail, in 613.600 seconds. All 201 Node script/plugin cases across 25 files pass with no failures/skips in 63.816 seconds. This is one complete execution without merging old full or focused results. It predates the later App.tsx retry and AC-economy power/video adjustments, not their final regression, and excludes the added Node CSS-contract file.

18项跳过为3项既有Windows排除、2项Windows junction opt-in与13项外部／live opt-in，细项与原条件／行号见 `-assessment.md`，不据跳过宣称能力已测。运行期间仅3个桌面smoke入口脚本变化，所以 `sourceUnchanged` 必须记false；实际src、测试、配置与lock当轮无漂移，但这轮未执行桌面smoke。后续App.tsx及电源／视频修复超出本阶段，最终结果另记。收据在忽略目录，不随公开文档上传。

The 18 skips comprise 3 existing Windows exclusions, 2 Windows junction opt-ins and 13 external/live opt-ins. The assessment preserves each condition and source line; skipped capabilities are not treated as tested. Only 3 desktop-smoke entry scripts change during execution, requiring `sourceUnchanged=false`. Actual src, tests, configuration and lock files do not drift in that run, but desktop smokes are not executed. Later App.tsx and power/video fixes require a separate final result. Raw receipts remain ignored and are not uploaded with public documentation.

`-assessment.md` SHA-256为 `63c2578b3e67b961ba51f2c86b92fbb12ef46ac5bfcb097062ecc6c23fcaef50`；`-summary.json` 为 `7e260f36ff38e2cddd92b6fb0e3d05a5a82e453fdb279d15a35c7bf32a4e849e`，原始收据哈希汇总于 `-hashes.json`。

The assessment and summary SHA-256 values are recorded above; `-hashes.json` inventories the raw receipt hashes.

### 较早主题阶段完整源验证 / Earlier theme-stage complete source validation

包外收据 `v1391-liquid-final-20261203-validation.md` 记录完整默认Vitest与全部Node脚本／插件测试，两子进程及外层运行器均自然退出0。Vitest为333文件，330通过、3个整文件按既有环境条件跳过；4,542项中4,524通过、18环境条件跳过、0失败，663.45秒。Node为25文件、200/200通过、0失败、0跳过，66.461秒。这是一轮完整执行，不合并旧全量结果和定向复跑。

The external receipt `v1391-liquid-final-20261203-validation.md` records the complete default Vitest suite and every Node script/plugin test, with both child processes and the enclosing runner exiting naturally with code 0. Vitest covers 333 files: 330 pass and 3 files retain existing environment-dependent skips; 4,524 of 4,542 tests pass, with 18 conditional environmental skips and 0 failures, in 663.45 seconds. Node covers 25 files and passes 200/200, with 0 failures and 0 skips, in 66.461 seconds. This is one complete execution without merging earlier full runs and focused reruns.

该阶段以普通权限使用Node 24.19.0，保留原 `vitest.config.mts`、单worker、断言、超时和跳过条件，仅本轮测试子进程的TEMP／TMP指向运行前创建并确认空白的专属LocalAppData临时目录；未改全局环境、ACL或系统／安全软件设置。此前13个失败文件及Tencent条件链接断言本次实际通过，包括原junction创建断言；这证明该阶段原样场景在此临时目录配置下执行成功，不证明旧失败的OS、安全软件或Node根因，旧失败收据不覆盖、不删除、不改写。18项环境条件跳过仍不代表外部或条件能力已经实测。

That stage uses Node 24.19.0 with ordinary permissions and retains the original `vitest.config.mts`, one worker, assertions, timeouts and skip conditions. Only this run's test-child TEMP/TMP variables point to a dedicated LocalAppData temporary directory created and verified empty before execution; global environment variables, ACLs and system/security settings are unchanged. The 13 previously failing files and Tencent's conditional link assertion actually pass, including the original junction-creation assertions. This establishes successful execution of those unchanged scenarios with that stage's temporary-directory configuration, not an OS, security-software or Node root cause for the earlier failures. Earlier failure receipts are neither superseded, deleted nor rewritten. The 18 conditional environmental skips do not establish verification of the external or conditional capabilities.

收据记录运行期间只有 `apps/desktop/src/renderer/src/v139/orbit-material.css`、`scripts/v1391-material-smoke.mjs` 与 `scripts/workbench-material-surfaces.mjs` 三处已快照路径变化。CSS最后写入早于Node阶段，版本门已读取更新后文本；两份视觉夹具不被本轮Vitest／Node套件引用，其余已快照源码、测试和配置字节不变。此结果不声称视觉源码整轮冻结，最终CSS视觉行为须另有桌面收据；随后追加的组件源码适配及CSS／TSX差异也须另有最终静态和桌面验证，不从本阶段预填通过。

The receipt records changes to exactly three snapshotted paths during execution: `apps/desktop/src/renderer/src/v139/orbit-material.css`, `scripts/v1391-material-smoke.mjs` and `scripts/workbench-material-surfaces.mjs`. The CSS was last written before the Node stage, and the version gate read the updated text. The two visual fixtures are not referenced by this Vitest/Node suite; all other snapshotted source, tests and configuration bytes are unchanged. This result does not claim that visual source stayed frozen throughout the run. Final CSS visuals require separate desktop receipts. Subsequent component-source adaptations and CSS/TSX changes also require final static and desktop validation, without prefilled passes from this stage.

### 已实现产品范围 / Implemented product scope

全工作台已接入日间／夜间两套风格令牌：光轨日间为冰蓝／淡紫浅色反光，夜间为电蓝／蓝紫受控霓虹；简约使用贯穿工作台的纸墨层次与独立编辑式纸卡。`button[data-prism-shell]` 将指针反光限定在明确标记的控件局部，并按显示与动效偏好降级；旧侧栏pointer路径已过滤。`titlebar` 的blur在正常显示偏好下启用，`topbar` 处于running时禁用；正文、Diff与审批区均不使用blur或装饰光。Quick Chat共享全局CSS色板，但不注册pointer效果。

Both styles now have day/night tokens throughout the workbench: Orbit uses ice-blue/pale-violet day reflections and controlled electric-blue/blue-violet night neon, while Simple uses app-wide paper-and-ink layers and its own editorial paper cards. `button[data-prism-shell]` confines pointer reflections to explicitly marked controls, with display- and motion-preference fallbacks; the legacy sidebar pointer path is filtered. `titlebar` blur is enabled under normal display preferences and disabled while `topbar` is running. Body text, Diff and approval surfaces use neither blur nor decorative light. Quick Chat shares the global CSS palettes without registering pointer effects.

无会话首页已接入真实的新建会话与供应商设置入口。光轨空会话按标题与实际上下文、唯一实际输入区、下方起始动作卡组成一组；输入区沿用真实会话的草稿、附件、模型和发送／停止流程。起始项追加并保留已有草稿与附件、聚焦但不自动发送，不自动开启联网或改变权限。上述实现的本轮桌面收据仍待登记。

The no-session home now uses the real session-creation and provider-settings entry points. Orbit's empty conversation groups its title and actual context, the single working composer and starter cards below. The composer retains the actual session's draft, attachments, model and send/stop flows. Starters append while preserving existing drafts and attachments, focus without sending, and do not enable network access or change permissions. Desktop receipts for these implementations still await registration.

归档恢复与任务继续使用分别确认的入口。归档恢复保留消息、草稿和附件，不修改文件、不续任务，相关定时任务保持暂停。TaskWorkbench的“从恢复点继续”另行确认会发起模型请求并按既有权限使用工具，不自动恢复或回滚文件；文件检查点保持独立入口。

Archive restoration and task continuation have separate confirmations. Restoring an archive preserves messages, drafts and attachments, changes no files and resumes no task; associated scheduled tasks remain paused. TaskWorkbench's “Continue from recovery point” separately confirms that it will make a model request and use tools under the existing permissions. It does not automatically restore or roll back files; file checkpoints remain a separate action.

### 已落源码的受控效果 / Implemented bounded effects

最终选择已落源码：`floating-lines.ts` 将React Bits FloatingLines初版 `7d4233f8e6efa60bfed6f52ef07b12ca6dbe77a9` 的时间、正弦振幅、相位与间距逻辑移植到768×208的Canvas2D、9条strokes；空首页full模式的源码绘制上限为16fps。`home-filaments.svg` 与日夜WebP曲带为本地原创，未把这部分原创资产归为上游代码。

The final selection is implemented in source. `floating-lines.ts` ports the timing, sine-amplitude, phase and spacing logic from the initial React Bits FloatingLines revision `7d4233f8e6efa60bfed6f52ef07b12ca6dbe77a9` to a 768×208 Canvas2D with 9 strokes; the empty-home full mode has a source-configured 16fps drawing cap. `home-filaments.svg` and the day/night WebP curve bands are local original artwork, distinct from the upstream code.

当前`workbench-pattern.ts`只保留Inspira UI固定版ParticlesBg的边缘alpha及magnetism/ease阻尼，光轨48粒子和短光迹在full最高8Hz；economy与历史只绘缓存位图，允许的AC状态可CSS漂移。FlickeringGrid为较早实现，当前简约已改为`workbench-cubes.ts`的React Bits历史版Cubes：48角度灰阶图集／Three数学投影、无WebGL，空首页full最高60Hz、确认AC economy最高30Hz；历史只在指针／波纹活动时重绘。共享空闲、运行、输入、滚动、可见性、偏好和电源门，不改变消息列表。新帧率独立实测及其边界见本页前段，不用旧图证明更新后性能。

The current `workbench-pattern.ts` retains only pinned Inspira ParticlesBg edge alpha and magnetism/ease damping: at most 48 Orbit particles with short trails at up to 8Hz on full; economy/history use cached bitmaps and eligible AC CSS drift. FlickeringGrid belongs to an earlier stage. Simple now uses historical React Bits Cubes in `workbench-cubes.ts`: a 48-angle grayscale atlas/Three math projection without WebGL, up to 60Hz full or 30Hz confirmed-AC economy empty-home updates, and history redraws only during pointer/ring activity. Idle/run/input/scroll/visibility/preference/power gates remain shared without changing the message list. The separate cadence measurements and limits appear above; older media do not certify this revision's performance.

空闲且可见的光轨空工作区及空会话在full预算使用full；economy和空闲历史激活时绘位图，再以CSS慢漂移，不维持Canvas绘制循环。历史无filaments，waves限侧缘，滚动或输入暂停800ms。任意会话运行、审批／提问，以及设置、命令面板、新建／确认弹层阻止环境背景挂载；当前会话执行、发送、停止、准备、加载或错误也停用。AC已确认且15≤宿主限速<100使用economy但3D仍关；仅AC100允许full及独立3D门。AC<15、unknown供电来源、serious／critical热状态关闭背景；电池限速<50关闭，≥50只可economy。可用浏览器电量未充电且≤25%继续关闭。隐藏／离屏、显示偏好及交互门保留。光轨静态背景停用2D环境层，简约不受光轨专用静态设置影响，Quick Chat不挂载。共享3D开关控制原子与空生图Spiral3D，后者保留同mode静态卡片不重抽；2D Dither不受此开关影响。

Idle, visible Orbit empty workspaces/conversations use full mode only on a full budget. Economy and idle history draw a bitmap on activation, then use slow CSS drift without a Canvas drawing loop; history has no filaments, stays at the edges and pauses 800ms after scrolling/input. Active conversations, approvals/questions and overlays block ambient mounting, as do current-session execution/send/stop/preparation/loading/error states. Confirmed AC at 15≤reported speed limit<100 uses economy with 3D still off; only AC100 permits full and the separate 3D gate. AC<15, unknown power source and serious/critical thermal states disable backgrounds. Battery speed limits<50 disable them; ≥50 allows only economy. Available browser battery data at ≤25% while not charging also disables effects. Hidden/offscreen, display-preference and interaction gates remain. Orbit's static-background setting disables its 2D layers; Simple is unaffected by that Orbit-only setting and Quick Chat mounts none. The shared 3D toggle controls the atom and empty-Studio Spiral3D, retaining the same static cards without rerolling; 2D Dither is unaffected.

标题已采用GradientText `c83b5e7e026f003af33ff9ebc3d93afb5c86ad22` 的CSS文字层，落在 `home-title.css` 与WorkspaceHome span：300%渐变、background-clip及0→100→0的background-position。仅空首页flow处于running／economy活动时分别以12s／20s循环，否则实色；没有blur wrapper或border overlay。固定来源与完整原2025许可见[第三方声明](../THIRD_PARTY_NOTICES.md)。

The title uses GradientText revision `c83b5e7e026f003af33ff9ebc3d93afb5c86ad22` as a CSS text layer in `home-title.css` and a WorkspaceHome span: a 300% gradient, background-clip and 0→100→0 background-position. It cycles only on the empty home while flow is active, at 12s in running mode or 20s in economy mode, and otherwise remains solid text, without a blur wrapper or border overlay. See [third-party notices](../THIRD_PARTY_NOTICES.md) for the fixed sources and complete original 2025 license.

同固定Inspira版本的Typewriter Text计时与取消逻辑适配到首页十一句中英短语，每次新效果开始推进一句，不等整个随机袋结束；首句为“从一句目标开始”，自定义会话名不替代H1。完整当句语义H1与十一句尺寸占位保留。简约首句Video Text仅一次，随后随机轮换Tech／Blur；光轨轮换typewriter／Stroke／Particle，每段后650ms停留，袋内与边界不连续重复。选区、IME、草稿、运行、静态、隐藏、偏好和迟到回调暂停而不推进句子；换日夜重启同效果的新色板，不吞袋项。Flip Words只对真实模式名入场，Radiant Text只轻扫独立产品名；工作站Blur Reveal和真实query的180ms Text Highlight仍沿原范围。

The pinned Inspira Typewriter timing/cancellation is adapted to eleven paired home phrases, advancing at each new effect rather than each completed bag. The first is Start with a goal; a custom session name never replaces H1. A complete semantic heading and eleven-phrase sizing preserve accessibility/geometry. Simple plays first-phrase Video Text once, then shuffles Tech/Blur; Orbit shuffles typewriter/Stroke/Particle with 650ms holds and no adjacent repeats. Selection, IME, draft, run, static/hidden states, preferences and late callbacks pause without advancing. Palette changes restart the same effect without consuming a bag item. Flip Words introduces only the real mode, Radiant Text sweeps the separate product name, and workstation Blur Reveal/actual-query 180ms Text Highlight keep their scopes.

同固定版Balance Slider和File Upload接入原有思考档位、原生range键盘及系统选文件路径，不建立第二套附件队列。Vanishing Input在原textarea外提供空闲空输入4.2s提示轮播，一轮后停计时；只有原onSend被接纳、同一会话且草稿已为空才作420ms、最多96完整字符／12片的CSS反馈。不移植上游800×800像素canvas或RAF，不延迟发送或改变IME／草稿语义，输入、卸载、隐藏及显示偏好会取消。运行仅允许该次前景发送反馈，不恢复背景循环。

The same pinned Balance Slider and File Upload are connected to the existing effort choices, native range-keyboard behavior and system picker without a second attachment queue. Vanishing Input surrounds the original textarea with 4.2s idle, empty-input hints and stops after one cycle. Only an accepted original onSend, the same session and an already empty draft allow a 420ms CSS feedback using at most 96 complete characters/12 fragments. The upstream 800×800 pixel canvas and RAF are omitted; sending and IME/draft semantics are unchanged. Input, unmounting, visibility and display preferences cancel the effect. Running permits only that one foreground send feedback, not a background loop.

光轨两launch入口和首个noncompact starter实际适配Gradient Button、Interactive Hover Button、Shimmer Button、Glow Border及Liquid Glass。三个RGB位移分支、matrix、screen混合使用LiquidGlassUI／Snell来源的本地有界RG图，最大512×192、每个已挂载按钮最多一张、无全局无界缓存或RAF；标签在filter外。禁用、运行、静态、隐藏、关闭动效／显示偏好及电源off／pending不增强，简约和Quick Chat不挂增强视觉。固定来源、继承credit与完整许可见[第三方声明](../THIRD_PARTY_NOTICES.md)。

Orbit's two launch actions and first noncompact starter actually adapt Gradient Button, Interactive Hover Button, Shimmer Button, Glow Border and Liquid Glass. Three RGB-displacement branches, matrices and screen blending use local bounded RG maps derived from LiquidGlassUI/Snell sources, capped at 512×192 and at most one map per mounted button, without a global unbounded cache or RAF; labels stay outside the filter. Disabled, running, static, hidden, motion/display-preference and power-off/pending states disable enhancement. Simple and Quick Chat mount no enhanced visuals. [Third-party notices](../THIRD_PARTY_NOTICES.md) retain fixed sources, inherited credits and complete licenses.

### 新增效果定向检查 / Focused checks for added effects

以下为各自定向执行，相关用例有重叠，不相加为一轮全量；它们不加入上节4,542项结果。

These are separate focused executions with overlapping cases, not one summed full run; they are not added to the 4,542-test stage above.

| 范围 / Scope | 实际结果 / Result | 边界 / Boundary |
| --- | --- | --- |
| WorkspaceHome + home-typewriter | 2文件16/16；4个TS文件Biome通过 / 2 files, 16/16; Biome passes 4 TS files | 结构、完整字符、暂停／取消／不重播 / Structure, graphemes, pause/cancel/no replay |
| CreativeWorkstation Blur Reveal | 生命周期10/10；3个TS文件Biome通过 / Lifecycle 10/10; Biome passes 3 TS files | 一次入场、取消释放、静态全文 / One entrance, cancellation/disposal, full static text |
| Composer controls + prompt effects | 新2文件24/24；含原有草稿／粘贴／能力／模式的9文件104/104；7个文件Biome通过 / New 2-file group 24/24; 9 files including existing draft/paste/capability/mode checks 104/104; Biome passes 7 files | 原生控件、提示计时、accepted发送反馈及清理 / Native controls, hint timers, accepted-send feedback and cleanup |
| Orbit action material | 2文件17/17；4个文件Biome通过；动作CSS由PostCSS解析 / 2 files, 17/17; Biome passes 4 files; action CSS parses with PostCSS | 有界折射图、动作门和生命周期 / Bounded maps, action gates and lifecycle |
| Simple VideoText与标题 / Simple VideoText and headings | `v1391-home-videotext-20261203.json`：5文件57/57，0失败／跳过；Web类型与7文件Biome通过 / 5 files, 57/57, no failures/skips; Web type check and 7-file Biome pass | mask10、lifecycle17、WorkspaceHome10、typewriter9、flow11；早于随后caret修正，不声称post-caret复测 / Predates the later caret fix, not a post-caret rerun |
| AC economy视频修正 / AC-economy video correction | `v1391-home-video-ac-economy-20261203-typed.json`：Vitest2文件33/33；独立Node CSS契约1/1 / 2 Vitest files, 33/33; separate Node CSS contract 1/1 | full或确认AC economy单次视频；电池／unknown economy静态；不是新全量或GUI / One-shot full/confirmed-AC economy; battery/unknown economy stays static; not a new full suite or GUI check |
| 电源源门终端复验 / Terminal power-source recheck | 12月3日10:52：Vitest5文件60/60（513ms）、Node CSS1/1（159.4097ms）、双类型、7文件Biome与限定diff-check通过 / December 3, 10:52: 5 Vitest files, 60/60; Node CSS 1/1; both type checks, 7-file Biome and scoped diff-check pass | 直接终端执行，无另存JSON收据或SHA；与上行重叠，不相加；真实AC economy桌面仍待 / Direct terminal execution without a separately saved JSON/SHA receipt; overlaps the row above, not summed; real AC-economy desktop pending |
| 工作区与审查文件树 / Workspace and review trees | 2文件19/19，4文件Biome通过 / 2 files, 19/19; 4-file Biome pass | FileTree14 + LocalReview5；4,096行少于40个挂载DOM，续页焦点、唯一Tabstop和原Diff动作 / Virtualization, paged focus, one tab stop and retained Diff actions |
| 生图工作室独立效果 / Independent Image Studio effects | 6文件85/85，含6个新增效果用例；双类型与4文件Biome通过 / 6 files, 85/85 including 6 added effect cases; both type checks and 4-file Biome pass | 本地卡片／近边／有限拖尾和门控；无GUI或性能验收 / Local cards, nearest-edge feedback, finite trail and gates; not GUI/performance acceptance |
| 启动真实步骤 / Real startup steps | 步骤／进度2文件8/8；后续presentation/reveal/controller为3文件34/34，双类型与3文件Biome通过 / Step/progress 2 files, 8/8; later presentation/reveal/controller 3 files, 34/34, both type checks and 3-file Biome pass | 不合并重叠组；就绪立即结束，无人为最短时长；协议五秒阅读门不变 / Overlapping groups stay separate; ready ends immediately, no artificial minimum; agreement reading gate unchanged |
| 启动smoke契约更新 / Startup smoke contract update | 后续4个Vitest文件40/40；入口node --check、7个注入分支vm.Script编译及限定diff-check通过 / Later 4 Vitest files, 40/40; entry syntax check, 7 injected branches compiled and scoped diff-check pass | 覆盖ready后立即销毁、无迟到show和独立8秒看门；这是非GUI验证，不称desktop-experience桌面smoke已过 / Immediate ready destruction, no late show, separate 8-second watchdog; non-GUI, not a passed desktop-experience GUI smoke |

AC economy修正的typed收据SHA-256为 `a8ee0677948068d064ecea772a829ba8d43b1f4afd256b61ef63b0a14248f24f`；同前缀说明保留首轮CSS stub测试失败与中间34项结果，后者曾通过但随后Web类型发现测试中 `node:fs` 越界。CSS契约已移至 `scripts/home-video-text-style.test.cjs`，不增加全局Node类型、不修改产品逻辑；最终为typed33项及独立Node1项，不能把中间34写作最终。

The typed AC-economy receipt's SHA-256 is above. Its matching note retains the initial CSS-stub failure and intermediate 34-test pass, after which Web typing found an out-of-bound `node:fs` test import. The CSS contract moves to `scripts/home-video-text-style.test.cjs`, without global Node types or product-logic changes. The final focused count is 33 typed cases plus 1 separate Node case, not the intermediate 34.

上述较早定向阶段的Web类型检查曾被并行集成中的ImageStudio `ambientStyle` 属性缺失阻断；该集成已补齐，当前双类型基准通过，保留当时阻断而不改写为当时通过。VideoText按SVG文字→CSS双mask与object-cover适配固定Inspira源码，本地实现Range自然折行、安全XML和生命周期；完整文字始终保留。几何超过512字符／32行／4,096×2,048或12次重测预算即完整静态回退，不截断文字。2.5秒本地片段在full或已确认AC economy时一次播放，有3.4秒解码硬上限；电池／unknown economy不启解码。门关闭或供电来源转为电池／unknown时pause、清src、load并移除，不重播。CJK／emoji／RTL、fallback字体及真实可见像素仍须桌面核验。

Web type checking in those earlier focused stages was blocked by the parallel ImageStudio integration's missing `ambientStyle` prop. The integration is complete and the current baseline passes both type checks; the earlier blockage is retained rather than rewritten as an earlier pass. VideoText adapts pinned Inspira SVG text to dual CSS masks with object-cover; Range wrapping, safe XML and lifecycle are local. Complete text remains available. Exceeding 512 graphemes/32 lines/4,096×2,048 or 12 measurements falls back to full static text, never truncation. Full or confirmed-AC economy permits one local 2.5-second clip with a 3.4-second decoder ceiling; battery/unknown economy does not decode. Closing a gate or switching to battery/unknown pauses, clears src, loads and removes video without replay. CJK/emoji/RTL, fallback fonts and visible pixels still need desktop checks.

CTX实际适配同固定Inspira版Animated Circular Progress Bar的半径45双弧结构，只在真实占用百分比已知时绘制；未知不画成0，运行或减少动效只取消过渡，不冻结实时数值。源码上限及单测不等于实体设备性能或每项特效实际可见；本轮桌面和完整回归仍以新收据登记。

CTX adapts the same pinned Inspira Animated Circular Progress Bar's radius-45 dual arcs and draws only when the actual occupancy percentage is known. Unknown is not zero; running/reduced motion disables transitions without freezing live values. Source limits and unit tests are neither physical-device performance acceptance nor proof of visible rendering. This revision's desktop and complete-regression results require their new receipts.

### 本轮数据、文件树与许可证据 / Data, file-tree and license evidence

**迁移、恢复、分页、导入与SSE。** `v1391-home-recovery-1796261828488/result.json` 为8个原始文件81/81、0失败／跳过、20.33秒（7个Vitest文件76项及恢复CLI5项），不是整轮全量。覆盖schema1–11升级／失败回滚、schema10/11七类合成记录及磁盘检查点恢复、137消息／105运行的有界快照与2,005事件回放、实际暂停HTTP消费者的80×128KiB回放加第81个live事件顺序／游标恢复、30,001消息单会话导入、20,000消息中途取消并重试，以及5,000消息批量并发写入。15个相关源码SHA不变，专用短TEMP／TMP已核验并清理。恢复只产出未激活副本，不覆盖活动数据库；保留旧审批记录不等于重启后恢复授权。该早期收据只复核SSE的4,096事件／4MiB上限源码，未实际填满；本页顶部另列后续typefix专项实际触及两默认上限的4/4结果，不回改早期覆盖范围。恢复收据SHA-256为 `1e0655e3e8f0f4b7233bd1f2a267a305ac75c2bae2d382fb373a8494ef431b62`。

**Migration, recovery, paging, import and SSE.** `v1391-home-recovery-1796261828488/result.json` passes 81/81 across 8 original files with no failures/skips in 20.33 seconds: 76 cases in 7 Vitest files plus 5 recovery-CLI cases, not a complete suite. It covers synthetic schema 1–11 upgrade/failure rollback, seven schema-10/11 record types and disk checkpoints, bounded 137-message/105-run snapshots and 2,005 replay events, a genuinely paused HTTP consumer receiving 80×128KiB replay events plus ordered live event 81/cursor resume, a 30,001-message single-conversation import, mid-import cancellation/retry at 20,000 messages, and batched concurrent writes with 5,000 messages. Fifteen related source hashes remain unchanged; dedicated short TEMP/TMP is checked and cleaned. Recovery produces an inactive copy without replacing the live database; retained approval history is not revived authorization. This earlier receipt source-reviews rather than fills the 4,096-event/4MiB limits. The later four-case typefix result at the top reaches both actual defaults without retroactively extending earlier coverage. The recovery receipt's SHA-256 is recorded above.

**4,097项文件树后端基准。** `node scripts/v1391-file-tree-performance.cjs` 使用实际WorkspaceService.listPage，不mock；合成3,840文件与257空目录，每页最多128项，两次各33页完整遍历均为4,097唯一项、0重复／丢失。81次请求p95为44.853ms、最大50.618ms；16ms心跳141样本的迟到p95为0.547ms、最大2.765ms，采样2,291.867ms，含建夹具总计8.11秒。`v1391-file-tree-1796261400815.json` 为功能通过、清理完成、退出0；**未设数值SLO，performanceGate.evaluated=false**。Windows10.0.26300／Node24.19.0／Ultra9 275HX的本机源服务样本，不是renderer、IPC、最终out、真实仓库或实体低端机验收。收据SHA-256为 `6db686339d44d9e0caf0b95dfc7895b4a35ab0a6d12a5c6a6d8bfd7897672130`。

**4,097-entry file-tree backend benchmark.** The command above exercises the real WorkspaceService.listPage without mocks: 3,840 files and 257 empty directories, at most 128 entries per page, and two complete 33-page traversals each returning 4,097 unique entries without duplicates or loss. Across 81 requests, p95 is 44.853ms and maximum 50.618ms; 141 samples of a 16ms heartbeat have 0.547ms p95 and 2.765ms maximum lateness. Measurement takes 2,291.867ms, or 8.11 seconds including fixture creation. The receipt records functional success, cleanup and exit 0, but no numerical SLO and `performanceGate.evaluated=false`. This local Windows/Node/Ultra9 source-service sample does not establish renderer, IPC, final-out, real-repository or physical low-end acceptance.

**生产许可元数据。** `pnpm licenses list --prod --json` 的 `v1391-production-licenses-20261203-093541355.json` 列出328项、14种元数据表达式；唯一Unknown为已定点核验并保留原扫描值的buffers@0.1.1。新增组件的固定来源、完整许可和继承credit见[第三方声明](../THIRD_PARTY_NOTICES.md)。扫描、定点来源核验、Met CC0资产归属都不等于整体分发法律核准，sharp/libvips义务与根LICENSE／package声明差异继续披露。

**Production license metadata.** The named production-license receipt contains 328 entries and 14 metadata expressions. Its only Unknown is buffers@0.1.1, whose targeted source review retains the original scan value. [Third-party notices](../THIRD_PARTY_NOTICES.md) contain fixed component sources, full licenses and inherited credits. Neither metadata scanning, targeted provenance review nor Met CC0 attribution constitutes overall legal clearance; sharp/libvips obligations and the root/package license mismatch remain disclosed.

## 复现与打包 / Reproduction And Packaging

开发者从仓库根运行 `run-experimental.cmd` 可复现独立配置的桌面检查；`package-win.cmd` 用于生成生产安装器及更新 ZIP。两者不能互相替代。安装器、校验文件、Magpie 插件及发布 SQL 的核对步骤见[发布检查清单](RELEASE_CHECKLIST_1.3.91.md)。

From the source repository, `run-experimental.cmd` opens the desktop app with an isolated profile; `package-win.cmd` builds the production installer and update ZIP. These are distinct checks. See the [release checklist](RELEASE_CHECKLIST_1.3.91.md) for the installer, checksums, Magpie connector and release SQL.

本记录只描述列出的专项检查，不代表已经覆盖所有运行、界面、供应商或安装路径。完整构建和打包结果以源码仓库根目录 `AGENT.md` 中对应源码构建及制品的记录为准；同版本的上一候选包与历史测试也不能替代本轮证据。

This record describes only the listed checks, without certifying every runtime, interface, provider or installation path. Complete build and packaging results belong to the matching source-build and artifact records in the repository-root `AGENT.md`. A preceding candidate with the same version and historical tests do not substitute for this revision's evidence.

## 历史：上一候选及更早阶段 / History: preceding candidate and earlier stages

以下全部计数、耗时、环境和收据按各自原始阶段保留，旧结果不覆盖本轮主题、布局或恢复确认实现；历史通过、失败、跳过与清理边界不合并、不改写。

All counts, timings, environments and receipts below retain their original stage attribution. They do not validate this revision's themes, layout or recovery confirmations. Historical passes, failures, skips and cleanup boundaries remain separate and unchanged.

### 上一候选随包文档冻结时的状态（2026-12-03）

以下保留上一候选的冻结时点记录：当时按**本地候选制品、正式发布未签收**登记，本文与发布说明随后冻结，不等待制品字节或当时尚未完成的路径权限微探针；后续复验、探针、冻结清单及精确产物身份只按包外报告登记，没有在冻结文件预填通过。本次包后文档修订不改变那一快照。当时未启动发布包，独立干净Windows安装、升级和卸载未验证；本轮状态另见上节。

The following retains the preceding candidate's freeze-time record: it was recorded as **local candidate artifacts, without formal release acceptance**. This document and the release notes were then frozen without waiting for artifact bytes or the path-permission probes still pending at that time. Subsequent reruns, probes, freeze inventories and exact artifact identity were recorded outside the package, without prefilled passes in the frozen files. This post-freeze document revision does not alter that snapshot. Release packages were not launched then, and independent clean-Windows installation, upgrade and uninstall were unverified. This revision's status is recorded above.

上一候选当时的最终源码Node收据`v1391-final-source-node-20261203.tap`为25个测试文件、200/200通过、0失败／取消／跳过，86.6517秒。完整串行Vitest `v1391-final-source-vitest-20261203.json`及同名log覆盖332文件、4,535项：4,501通过、15失败、19跳过，718.52秒；14项在创建junction夹具时出现Node symlink EPERM，另1项guarded-delete测试及afterEach超时。对13个失败文件及Tencent文件共14文件保持原配置复跑，`v1391-final-source-vitest-rerun-20261203.json`记录302项：286通过、15失败、1跳过，160.31秒；15项均为junction夹具创建EPERM，不是成功或跳过。该阶段未取得最终完整Vitest零失败，原始结果保留，不编造具体宿主原因。该阶段最终Node/Web类型检查、Biome746文件、1.3.91版本门与Git空白检查通过。

The preceding candidate's final-source Node receipt `v1391-final-source-node-20261203.tap` covers 25 files and passes 200/200, with no failures, cancellations or skips, in 86.6517 seconds. Complete serial Vitest receipt `v1391-final-source-vitest-20261203.json` and its matching log cover 332 files and 4,535 tests: 4,501 pass, 15 fail and 19 are skipped, in 718.52 seconds. Fourteen failures are Node symlink EPERM errors while creating junction fixtures; one guarded-delete test and its afterEach time out. Rerunning the 13 failing files plus the Tencent file with unchanged configuration gives 14 files and 302 tests in `v1391-final-source-vitest-rerun-20261203.json`: 286 pass, 15 fail and one is skipped, in 160.31 seconds. All 15 rerun failures are junction-fixture creation EPERM errors, not passes or skips. That stage's final complete Vitest run is not zero-failure; raw outcomes remain and the specific host cause is not invented. That stage's final Node/Web type checks, Biome across 746 files, the 1.3.91 gate and Git whitespace checks pass.

此前首页／材质阶段完整串行Vitest的332文件、4,517通过／18条件跳过／0失败、539.46秒，以及24个Node文件199/199、0跳过、53.97秒仍是有效的阶段通过记录。它们不覆盖上一候选当时的最终源码、不与失败复跑拼接，也不代替上段最终结果。更早两轮junction失败、侧栏阶段完整通过及各代桌面证据继续保留。

The earlier home/material complete serial Vitest run remains a passing stage record: 332 files, 4,517 passes, 18 conditional skips, no failures and 539.46 seconds; its 24-file Node suite passes 199/199 without skips in 53.97 seconds. These do not cover the preceding candidate's final source, combine with failed reruns or replace the final outcomes above. The earlier junction failures, complete sidebar-stage pass and generation-specific desktop evidence remain retained.

桌面结果按构建代际分别记录：材质细化实验版已有16布局组合、48张截图和简约／光轨两段录屏通过，但该收据早于最后一处窄窗场景CSS修正；随后原构建scene已有8条通过记录，四张800×600图通过alpha像素边界与文字避让断言，三组settled后2.2秒采样的新增draw均为0。该应用自然退出0，临时夹具15秒清理超时后保留，两者分别记录。较早的历史、Markdown、快捷Chat通过，以及anchor构建的正常速度流式／scene失败均按原收据保留，不移记到本轮新布局或新构建。1GiB导入和大Diff基准是独立后端源服务样本。该阶段未启动发布包；产物只按各自静态身份与资源收据核对，独立干净Windows安装、升级和卸载当时未验证。

Desktop results remain tied to their build generation. The material-refinement experimental app passes 16 layout combinations, retains 48 screenshots and has two passing Simple/Orbit recordings, but its receipt precedes the last compact-window scene CSS correction. The subsequent original-build scene run has eight passing records: four 800×600 views pass alpha-pixel-boundary and text-avoidance assertions, and three 2.2-second post-settle samples contain zero additional draws. Application exit 0 and retention of the temporary fixture after a 15-second cleanup timeout are recorded separately. Earlier history, Markdown and Quick Chat passes, and anchor-build normal-speed stream/scene failures remain attributed to their original receipts rather than this revision's layout or build. The 1GiB import and large-Diff benchmarks are separate backend source-service samples. Release packages were not launched during that stage; each artifact was checked against its own static identity and resource receipts. Independent clean-Windows installation, upgrade and uninstall were unverified then.

### 较早阶段的定向检查

2026-12-02，使用本地合成数据执行：

The following earlier checks use local synthetic data on December 2, 2026:

- `pnpm --filter @mingshen/desktop exec vitest run src/main/sessions/history-import-service.test.ts src/main/storage/repository-history-import.test.ts src/main/chat/tool-dispatch-outbox.test.ts src/main/server/sdk-events.test.ts src/renderer/src/lib/live-preview-store.test.ts src/renderer/src/lib/markdown-stream.test.ts`：6 个文件、51 项通过。覆盖导入取消及重启清理、并发读写、工具派发回执、有限事件回放、流式合批和 Markdown 增量边界等定向场景。
- The six-file focused Vitest command above passes 51 tests covering import cancellation/restart cleanup, concurrent access, dispatch receipts, bounded event replay, stream batching and incremental Markdown boundaries.
- `pnpm --filter @mingshen/desktop exec vitest run src/main/desktop/update-service.test.ts src/main/desktop/update-download.test.ts`：2 个文件、39 项通过，包含 1.3.90 到 1.3.91 的版本判断。
- The two update-service/download files pass 39 tests, including the 1.3.90-to-1.3.91 version decision.
- `node scripts/acp-bridge-v1-smoke.mjs`：10 项通过，包括 ACP 备用版本显示 1.3.91。
- The earlier ACP smoke passes ten checks, including the fallback version displayed as 1.3.91.
- `package-win.cmd --check`：资源预检通过，覆盖 13,893 项资源、生产依赖及版本一致性，不生成安装器。
- Resource preflight passes for 13,893 resources, production dependencies and version consistency without creating an installer.
- 用实际 `electron-builder.yml` 和 `app-builder-lib` 文件匹配器核对顶层 Markdown：61 份公开文档匹配随包规则，11 份本地调研档案不匹配；发布说明、验证记录、用户与开发者文档均在匹配范围内。此项只检查源配置，最终安装包仍须另行核对。
- The actual `electron-builder.yml` and `app-builder-lib` matcher include 61 public Markdown documents and exclude 11 local research records. Release, validation, user and developer documents match; this checks source configuration rather than a final installer.
- 对 README 和该阶段涉及的 12 份说明执行本地文件目标检查：106 个相对文件或目录目标存在；不包括锚点和外链。
- Local-target checks across README and 12 related documents find all 106 relative file/directory targets; anchors and external links are outside this check.
- README 的 QunaAPI 图文、Magpie 连接与窗口同步说明、段落级中英对照以及本地文件和锚点进行了检查；未通过该项核验任何付费服务的实际请求或所有外链。
- README's QunaAPI media, Magpie connection/context-sync guidance, paired Chinese/English paragraphs, local targets and anchors are reviewed. This does not validate paid-service requests or every external link.

以上检查不替代生产构建、桌面 UI 交互、正式安装器/更新 ZIP 的资源与哈希核对、真实安装或升级，也不保证任意设备和数据规模下没有卡顿。历史导入的系统临时扫描副本在异常退出后可能留存；详见[会话导入说明](LOCAL_HISTORY_IMPORT.md)。

These checks do not replace production builds, desktop interactions, installer/update-ZIP resource and hash verification, installation or upgrade, nor establish zero latency for arbitrary devices or data sizes. System-temporary history-scan copies can remain after an abnormal exit; see [history import](LOCAL_HISTORY_IMPORT.md).

### 侧栏计时修复前的源码检查

前一阶段按用户要求只验证实验版，生成后静态检查发布包。2026-12-02 的继续指令重新提出干净环境安装与启动验收；当时主机未发现 Windows Sandbox、Hyper-V、VMware 或 VirtualBox 的可用命令入口，尚未建立独立安装环境。不能用实验版结果代替安装、覆盖升级或卸载验证，也不在真实用户环境静默覆盖安装。当时要求在该阶段源码冻结后记录最终实际执行范围、完整测试、构建和产物核验。

The preceding phase was limited to experimental-app tests and static release inspection. The resumed request on December 2, 2026 again included installation and startup in a clean environment. At that time, no Windows Sandbox, Hyper-V, VMware or VirtualBox command entry point was found on the host; an independent installation environment had not been established. Experimental-app results do not prove installation, in-place upgrade or uninstall. The existing user installation will not be silently replaced. That stage required final scope, full-suite, build and artifact receipts to be recorded after its source freeze.

审批持久化与运行视觉状态定向验证：`approval-broker.test.ts`、`approval-flow.test.ts`、`workbench-runtime.test.ts`、`visual-run-state.test.ts` 共4文件62项通过。包含真实 SQLite 的审批决定轨迹/运行事件、重复决定去重、持久回调失败不释放审批、原有批量审批及运行状态优先级。记录只代表决定落盘，旧版未记录的决定不补造，也不恢复待审批 Promise 或会话授权。

Focused approval and visual-run-state validation passes 62 tests across four files. It covers real SQLite decision trajectories and runtime events, duplicate handling, fail-closed persistence, existing batch-approval behavior and state precedence. A receipt records a decision only; missing historical decisions are not fabricated and pending promises or grants are not restored.

2026-12-02 该阶段最终脚本自检（`scripts` 与 `integrations` 下全部24个 `*.test.cjs` / `*.test.mjs` 文件，Node test runner单并发）为199/199通过、0失败、0跳过，耗时64.48秒。包含插件4项、Diff物理落包2项及版本门禁23项；不与此前188或198项重复累加。版本门禁补查安装器buildVersion/extraMetadata、插件次级标签、启动提示、该阶段文档标题及运行时JSON翻译标签。`node scripts/check-release-version.cjs` 通过：当时运行时、发行入口、插件与用户可见版本为1.3.91；历史文档、迁移夹具和第三方依赖版本不改写。当时Git标签尚未创建，发布尚未上传。

That stage's final single-concurrency Node suite covers all 24 `*.test.cjs` / `*.test.mjs` files under `scripts` and `integrations`: 199/199 pass, with no failures or skips, in 64.48 seconds. This includes four connector tests, two physical Diff-runtime checks and 23 version-gate tests; these are not added to the earlier 188- or 198-test results. The gate at that stage checks installer buildVersion/extraMetadata, secondary connector labels, launcher messages, that stage's document headings and runtime JSON translations. Release surfaces at that stage pass as 1.3.91. Historical records, migration fixtures and dependency versions are retained. No Git release tag was created or artifacts uploaded then.

冻结产品源码后执行两轮完整串行 Vitest，均为329文件、4,490项。第一轮4,471通过、18环境跳过、1失败，662.03秒；失败为local_plugin祖先junction切换夹具15秒超时，随后清理遇到EBUSY，原用例原样定向复跑通过。第二轮4,465通过、18跳过、7失败，695.99秒；七项均在建立junction攻击夹具时出现Node `symlink` EPERM，尚未到对应安全断言。随后不并行其他磁盘测试，原配置、原断言、原超时复跑这5个文件，179/179通过、0跳过，96.83秒。没有修改用例、增大超时或增加跳过；原始失败报告保留。具体宿主暂态原因未证实，不能归因于某个防护软件或已确认的句柄泄漏。**该阶段当时尚无完整全量零失败结果**；后续源码的完整成功运行见下节，不能将定向复跑或各轮结果拼成通过。18项条件跳过涉及真实GitHub/MCP、Word COM、原生/Docker现场及部分链接环境。

Two complete serial Vitest runs on the frozen product source each covered 329 files and 4,490 tests. The first finished with 4,471 passes, 18 environment-dependent skips and one failure in 662.03 seconds: a 15-second local-plugin ancestor-junction fixture timeout followed by EBUSY during cleanup; the unchanged individual test then passed. The second finished with 4,465 passes, 18 skips and seven failures in 695.99 seconds, all Node `symlink` EPERM errors while creating junction attack fixtures, before their safety assertions. An isolated rerun of the five affected files passed 179/179 with no skips in 96.83 seconds, using unchanged assertions, configuration and timeouts. No tests were removed, skipped or given longer deadlines, and both failure reports are retained. The transient host cause is unproven; neither security software nor a specific leaked handle is established as the cause. **There was no complete zero-failure result at that stage.** Later complete successes on revised source are recorded below; focused reruns and separate runs are not combined into a pass. The 18 conditional skips include live GitHub/MCP, Word COM, native/Docker integration and some link-environment cases.

同一源码的 `pnpm typecheck`、`pnpm lint`（738文件）和 `pnpm build` 通过；生产构建包含213个main模块、2,431个renderer模块及三份preload。该阶段最终协议专项重新执行：`sdk-run-control-smoke.mjs` 7/7、`acp-bridge-v1-smoke.mjs` 16/16通过，使用本地HTTP夹具，不是付费供应商或外部Agent客户端的现场集成验收。该阶段桌面专项在此构建上串行运行，结果另行记录；构建成功本身不证明界面、安装或升级通过。

The same source passes `pnpm typecheck`, `pnpm lint` across 738 files and `pnpm build`, producing 213 main modules, 2,431 renderer modules and three preloads. That stage's final protocol checks were rerun: `sdk-run-control-smoke.mjs` passes 7/7 and `acp-bridge-v1-smoke.mjs` passes 16/16, using local HTTP fixtures rather than paid providers or live external-agent clients. That stage's desktop checks run serially against this build and are recorded separately; a successful build alone does not validate UI behavior, installation or upgrade.

性能验收机器实际读取为 Intel Core Ultra 9 275HX、24核/24逻辑处理器、33,690,329,088字节物理内存、Windows 11家庭版10.0.26300、AMD64、Node.js24.19.0。原始环境报告保存于忽略目录。此机不是低端设备；CPU降速或模拟电源测试若执行，须单独标为模拟，不能替代实体低性能设备或 Windows 省电开关验证。

The measured machine is an Intel Core Ultra 9 275HX with 24 cores/logical processors, 33,690,329,088 bytes of physical memory, Windows 11 Home 10.0.26300, AMD64 and Node.js24.19.0. Raw environment data is retained in the ignored evidence directory. This is not a low-end machine. Any CPU-throttling or power simulation must be identified as emulation, not physical-device or Windows power-mode validation.

`pnpm licenses list --prod --json` 的生产依赖原始元数据清单保留；Three.js MIT及React Bits MIT + Commons Clause正文见[第三方声明](../THIRD_PARTY_NOTICES.md)。ExcelJS → unzipper → binary → buffers@0.1.1 的npm包缺许可字段与独立LICENSE，因此原始自动扫描仍记Unknown。后续定点核验确认其六个发布文件与历史发布提交一致，紧接的许可提交只为package／README补入MIT/X11声明，程序、示例和测试未变；随包第三方声明已记录固定来源，并保留Debian版本专属版权记录提供的归属和完整MIT条款。不得把Debian记录的年份冒充npm原文件声明。此为人工来源核验，不是签名认证或整体法律合规结论；sharp/libvips的LGPL义务及根LICENSE／package元数据差异仍披露。

The original production-license metadata inventory is retained. The [third-party notices](../THIRD_PARTY_NOTICES.md) include the Three.js MIT and React Bits MIT + Commons Clause texts. The buffers@0.1.1 npm package in ExcelJS → unzipper → binary omits license metadata and a standalone LICENSE, so the original automated scan remains Unknown. Targeted review confirms all six published files match the historical release commit; its direct successor adds only MIT/X11 declarations to package/README, leaving the program, examples and tests unchanged. The shipped notices record fixed sources and retain attribution and complete MIT terms from Debian's version-specific copyright record; Debian's year is not presented as a statement in the npm files. This is manual source verification, not signature-authenticated authorship or overall legal clearance. Existing sharp/libvips LGPL obligations and the root/package license mismatch remain disclosed.

该阶段新增Markdown定向验证为2文件24/24通过。Marked 的代码 token 内出现 HTML、引用定义或公式标记，不再误触发全文回退；跨块列表、围栏、数学、引用、HTML 和每个流式前缀仍与完整解析对照。渲染器内存 LRU 最多128项，原文加净化HTML按UTF-16计4MiB、单项512KiB，超过预算只绕过缓存，不删减显示内容。计数可从只读 `window.__mingshenMarkdownMetrics` 查看：HTML缓存命中/未命中、保留字节、淘汰，以及流式稳定块复用、词法分析字符数和全文回退次数。只暴露数字，不含消息、HTML或密钥，不上传。LRU命中率不等于React渲染次数；挂载中的稳定块由memo复用。真实跨块引用、HTML与块数学仍保守全文解析，不能宣称所有格式只解析尾块。

That stage's new Markdown checks pass 24/24 tests across two files. HTML, definition and math markers inside Marked code tokens no longer trigger unnecessary full-document fallback. Lists, fences, math, references, HTML and every streamed prefix are compared with complete parsing. The renderer-local LRU retains at most 128 entries, 4MiB of UTF-16 source plus sanitized HTML, and 512KiB per entry. Oversized content bypasses caching without truncating display. The read-only `window.__mingshenMarkdownMetrics` exposes numeric cache and stream counters, never content or credentials and without telemetry. LRU hit rate is not a React render count; mounted stable blocks are memoized. Actual cross-block references, HTML and display math conservatively use full parsing, so tail-only parsing is not claimed for every format.

### 导入性能与数据恢复

2026-12-02的Node后端源服务样本包含65,536条消息、1,073,741,824字节正文（1GiB），生成的ZCode输入库为1,118,183,424字节。使用 `scripts/v1391-history-import-performance.cjs` 在上述机器执行：扫描36,708.48ms，分批导入37,173.44ms；导入期间另一会话探测p95为3.69ms、最大5.68ms，首屏消息与问题标记读取160.70ms，50个历史页读取p95为7.59ms、最大8.32ms。导入事件循环定时器延迟p95为46.55ms、最大82.64ms。扫描／导入采样峰值RSS分别为290,758,656／171,597,824字节，消息内容哈希、顺序、角色、外键、SQLite quick_check及无残留pending检查通过，临时样本已清理。收据为`v1391-history-import-1796193714143.json`；它未绑定上一候选当时的最终out，不代表10GiB、整库渲染、全部格式或所有机器零卡顿。

The December 2 Node backend source-service fixture contains 65,536 messages with 1,073,741,824 bytes of text (1GiB), in a 1,118,183,424-byte ZCode database. On the machine above, `scripts/v1391-history-import-performance.cjs` measured 36,708.48ms for scanning and 37,173.44ms for batched import. Concurrent probes of another session had a 3.69ms p95 and 5.68ms maximum; the first message/question page took 160.70ms, and 50 earlier-page reads had a 7.59ms p95 and 8.32ms maximum. Import timer lateness had a 46.55ms p95 and 82.64ms maximum. Sampled scan/import peak RSS was 290,758,656/171,597,824 bytes. Content hashes, order, roles, foreign keys, SQLite quick_check and absence of pending imports passed; the temporary fixture was cleaned. `v1391-history-import-1796193714143.json` is not bound to the preceding candidate's final out and does not cover 10GiB, whole-import rendering, every format or arbitrary hardware.

运行快照、Headless分页、数据库迁移与恢复集成共4文件54/54通过；恢复CLI另5/5通过。默认运行快照限60条消息及100条运行记录，消息页上限100条并带2MiB预算。真实loopback测试以137条消息和105条运行记录验证跨页无丢失或重复，并禁止退回全量读取。迁移覆盖合成schema1–11数据及schema10/11的Repository重开、磁盘检查点、VACUUM备份和恢复字节校验。恢复脚本只生成未激活的副本，不替换正在使用的数据库；旧版未保存的审批决定不补造，待审批授权不跨重启复活。此项不是用户真实profile迁移验收。

Four runtime-snapshot, headless-pagination, migration and recovery-integration files pass 54/54 tests; the recovery CLI separately passes 5/5. Default snapshots are bounded to 60 messages and 100 runs, with message pages capped at 100 items and a 2MiB budget. Real loopback tests paginate 137 messages and 105 runs without loss or duplication and forbid unbounded reads. Migration fixtures cover synthetic schema versions 1–11, schema 10/11 Repository reopen, on-disk checkpoints, VACUUM backups and byte-verified recovery. The recovery script creates an inactive copy rather than replacing the live database. Missing historical approval decisions are not fabricated, and pending grants are not revived. These are synthetic-fixture results, not migration of the user's real profile.

Magpie 1.3.91 连接插件以隔离配置执行11条真实CLI命令，全部退出0，覆盖重复注册、连接、断开，以及统一窗口200,000→64,000→512,000的变更；不会扩大单模型已有的较小窗口。收据 `magpie-1391-cli-result.json` 保存在忽略目录。本项未访问真实账号或付费模型，不等同于Magpie GUI的人工验收。

The Magpie 1.3.91 connector passes 11 real CLI commands against isolated configuration, including repeated registration, connection/disconnection and global-window changes from 200,000 to 64,000 to 512,000 tokens. Smaller per-model limits are not enlarged. The receipt `magpie-1391-cli-result.json` remains in the ignored evidence directory. No real account or paid model was used, and this is not manual validation of the Magpie GUI.

### 侧栏计时修复前的桌面专项

以下使用侧栏计时隔离修复之前的同一生产构建、实验版Electron、隔离profile、合成工作区及本地模型夹具，串行执行，不读取真实用户历史或密钥。构建清单为`v1391-desktop-final-out-observation-20261202.json`。启动、精确身份与退出信息和失败尝试均留在包外忽略目录；这些结果不冒充修复后构建或安装器的验收。

The following scenarios run serially against the production build before sidebar timer isolation, identified by `v1391-desktop-final-out-observation-20261202.json`, using experimental Electron, isolated profiles, synthetic workspaces and local providers. They do not read real user history or credentials. Startup, exact identity, shutdown and failed-attempt receipts remain outside the package in the ignored evidence directory. These results are not presented as validation of the subsequent build or installer.

快捷Chat流式重建4/4通过，runner耗时184.72秒，1次主请求、0次标题请求。实际`Page.reload`后，同一run的思考与正文恢复，后续增量只追加一次；终态清除预览并保留唯一完整持久消息，再次重载仍一致。异常、夹具错误、退出错误均为0，应用自然退出0。收据为`quick-chat-stream-reconstruction-H5kiSY/result.json`；截图保留在同一目录。这验证的是页面重载，不是渲染进程崩溃或销毁后恢复；runner总耗时不是首字延迟或产品启动耗时。

Quick Chat stream reconstruction passes 4/4 checks in a 184.72-second runner execution, with one main request and no title request. A real `Page.reload` restores reasoning and text for the same run; later deltas append once. Completion clears the preview and retains one exact persisted answer, still correct after another reload. No renderer, fixture or cleanup errors were recorded, and the application exited naturally with code0. The receipt is `quick-chat-stream-reconstruction-H5kiSY/result.json`, with screenshots alongside it. This covers page reload, not renderer crash or destruction. Total runner duration is not time to first token or application startup time.

长会话专项11/11通过，34.74秒；收据为`v138-history-performance-1796208450546/result.json`。样本为361个会话、12个项目、20,600条消息，SQLite大小175,976,448字节；冷启动至项目3262ms，打开目标长会话567ms，输入回显15ms。140个帧间隔的p95为8.4ms、最大91.7ms；实测上下双向滚动分页、问题标记、3,335,065字符正文的51个分块、重命名和重启后完整性。三次应用进程自然退出0，无渲染异常。此项覆盖指定样本，不是任意设备零卡顿或整个1GiB导入库的渲染验收。

The history scenario passes 11/11 checks in 34.74 seconds; its receipt is `v138-history-performance-1796208450546/result.json`. The fixture contains 361 sessions, 12 projects and 20,600 messages in a 175,976,448-byte SQLite database. Cold startup to projects takes 3262ms, opening the target long session 567ms and input echo 15ms. Across 140 frame intervals, p95 is 8.4ms and the maximum 91.7ms. Checks include real bidirectional wheel paging, question markers, a 3,335,065-character body with 51 chunks, rename and restart integrity. All three application processes exit naturally with code0 and no renderer exceptions. This is a specific sample result, not universal zero latency or rendering validation of the entire 1GiB import fixture.

Markdown桌面专项第四次尝试7/7通过，185.92秒；收据`v1391-markdown-render-1796208923882/result.json`。一条正文请求，渲染、供应商夹具与清理错误均为空，应用自然退出0；真实指针点击折行文件链接打开预览。缓存暖重挂载命中数1→3，13项保留15,570字节，稳定块复用36次。这些是缓存计数，不是React渲染次数。前三次失败保留：启动暂停期路径检查、折行链接几何命中及额外项目记忆摘要请求；修正限于夹具，最后一轮在独立会话关闭项目记忆并回读确认，不改变正常产品默认值。

The fourth Markdown desktop attempt passes 7/7 checks in 185.92 seconds, recorded in `v1391-markdown-render-1796208923882/result.json`. It uses one main-text request, records no renderer, provider-fixture or cleanup errors, and exits naturally with code0. A real pointer click on a wrapped file link opens its preview. Warm-remount cache hits rise from1 to3, with13 entries retaining15,570 bytes and36 stable-block reuses. These counters are not React render counts. Earlier failures are retained: paused-startup path validation, wrapped-link hit geometry and an extra project-memory summarization request. Corrections were limited to the fixtures; the final attempt disables and reads back project memory only for its isolated session, without changing product defaults.

### 侧栏计时隔离后的源码复验

流式专项观察到侧栏每秒发生与正文无关的输入属性更新，实际根因是`SessionSidebar`持有每秒更新的`now`状态。该阶段改由独立`SessionRunElapsed`组件维护计时，终态、折叠或卸载时清理定时器；不修改会话状态、权限、历史、重命名或选择逻辑。该阶段源码类型检查通过，Biome738文件通过；首轮仅一处组件格式不符合规则，按现有格式修正后重新通过。

The stream fixture observed unrelated sidebar input-attribute updates every second. The cause was the per-second `now` state owned by `SessionSidebar`. That stage moved this timer into a dedicated `SessionRunElapsed` component, with cleanup on completion, collapse or unmount. Session state, permissions, history, rename and selection behavior are unchanged. That revision passes type checking and Biome across 738 files. One initial formatting-only finding was corrected to the existing style, and lint was rerun successfully.

修复后独占执行完整串行 Vitest：329文件、4,490项，4,472通过、18环境条件跳过、0失败，609.98秒，进程退出0。原始JSON为`v1391-vitest-sidebar-final-20261202.json`。这是修复后源码的一次完整零失败结果，不是把前两轮失败与定向复跑拼成通过。18项跳过及独立干净Windows安装未验的边界仍然保留。

The complete serial Vitest run after the fix covers 329 files and 4,490 tests: 4,472 pass, 18 are conditionally skipped and none fail, in 609.98 seconds with exit code0. The raw report is `v1391-vitest-sidebar-final-20261202.json`. This is one complete zero-failure run of the revised source, not a composite of earlier failures and focused reruns. The 18 skips and unverified independent clean-Windows installation remain explicit limitations.

随后再次执行全部24个Node脚本与插件测试文件，199/199通过、0失败、0跳过，62.15秒；输出`v1391-node-sidebar-final-20261202.tap`。生产构建退出0，213个main模块、2431个renderer模块、三份preload。修复后的115文件out观察清单为`v1391-desktop-sidebar-out-observation-20261202.json`。后续桌面记录须关联各自构建；不能以编译成功代替运行验收。

The subsequent rerun of all 24 Node script and connector test files passes 199/199 with no failures or skips in 62.15 seconds, recorded in `v1391-node-sidebar-final-20261202.tap`. Production build exits0 with 213 main modules, 2,431 renderer modules and three preloads. The revised 115-file out inventory is `v1391-desktop-sidebar-out-observation-20261202.json`. Subsequent desktop receipts must identify their respective build. Successful compilation does not replace runtime acceptance.

### 中间构建的桌面通过与失败

滚动锚定加固后的中间构建由`v1391-desktop-anchor-out-observation-20261202.json`标识。审查交互`review-interaction-1796213118261/result.json`的7项检查通过，runner191.12秒、应用自然退出0：实际Git夹具含186个受跟踪修改、188个初始索引文件、5,001行差异，覆盖真实指针分页、跨页评论、过期文件拒绝、Retry、范围恢复及切会话后的迟到回执隔离。报告无运行或清理错误；关闭后renderer inspector已断开，不能将该字段写成最终renderer身份复验通过。

The scroll-anchor intermediate build is identified by `v1391-desktop-anchor-out-observation-20261202.json`. Review interaction passes seven checks in `review-interaction-1796213118261/result.json`, with a 191.12-second runner and natural application exit code 0. Its real Git fixture has 186 tracked modifications, 188 initially indexed files and a 5,001-line diff. It covers pointer-operated paging, cross-page comments, stale-file rejection, Retry, scope restoration and isolation of a late receipt after switching sessions. No runtime or cleanup errors are recorded. The renderer inspector is disconnected after closing, so that field is not presented as a successful final renderer-identity recheck.

同一中间构建的`v1391-ui-state-1796213931656/result.json`记录3组通过，runner189.49秒、应用自然退出0、无renderer或夹具错误。它实际点击首启三项协议与继续按钮，并在简约／光轨、日间／夜间、宽／窄窗口运行真实plan及`read_file`工具、查看任务和设置。16张截图与3段renderer录屏不覆盖失败、策略阻止、审批或中断状态，也不是上一候选最终首页／材质构建的全状态视觉验收。

The same intermediate build records three passing groups in `v1391-ui-state-1796213931656/result.json`, with a 189.49-second runner, natural exit code 0 and no renderer or fixture errors. It pointer-clicks the three first-run agreements and continuation controls, then exercises real plan and `read_file` tools, tasks and settings in Simple/Orbit, day/night and wide/compact windows. Its 16 screenshots and three renderer recordings do not cover failure, policy-blocked, approval or interrupted states, or certify every state of the preceding candidate's final home/material build.

旧anchor构建的正常速度流式第4次尝试失败：`v1391-stream-isolation-1x-1796212056249-efc4be96-a300-4678-846d-c89b25938dc3/result.json`在token-only阶段记录一次非计时侧栏属性批次（name/type/name，共3次），当时根因未证实。输入p95为13.7ms，帧间隔p95为4.3ms、最大12.6ms，无长任务；历史无滚动事件或脱挂、5个采样节点保留身份。数值低于延迟上限不抵消该次零非计时DOM变更断言失败，也不等于React渲染计数；上一候选后续构建结果另按各自收据记录。

Normal-speed stream attempt 4 on the older anchor build fails: `v1391-stream-isolation-1x-1796212056249-efc4be96-a300-4678-846d-c89b25938dc3/result.json` records one non-timer sidebar attribute batch (name/type/name, three changes) during token-only streaming; the cause was unproven at that stage. Input p95 is 13.7ms, frame p95 4.3ms and maximum 12.6ms, with no long tasks. There are no historical scroll events or detachments, and five sampled nodes retain identity. Low latency does not override that run's zero-non-timer-DOM-mutation assertion failure and is not a React render count. The preceding candidate's subsequent build results retain their own receipts.

4倍CDP CPU降速专项`v1391-stream-isolation-4x-1796212194132-24c91977-31b3-4094-b5eb-c30bb9028afc/result.json`通过4/4，runner184.12秒、应用自然退出0；输入p95为102.2ms，帧p95为16.8ms、最大71ms，2个长任务最大54ms、合计104ms。侧栏／顶栏／Git非计时变更为0，另有10次计时DOM变更。它是高端宿主上的模拟，不覆盖正常速度失败或实体低端机器。

The four-times CDP CPU-throttled stream run, `v1391-stream-isolation-4x-1796212194132-24c91977-31b3-4094-b5eb-c30bb9028afc/result.json`, passes 4/4 in 184.12 seconds with natural exit code 0. Input p95 is 102.2ms, frame p95 16.8ms and maximum 71ms; two long tasks have a 54ms maximum and 104ms total. Sidebar/topbar/Git non-timer changes are zero, with 10 timer DOM changes recorded separately. This is emulation on a high-end host and does not override the normal-speed failure or validate physical low-end hardware.

旧anchor场景专项`v1391-orbit-scene-1796212540287/result.json`在模拟交流电／不减少动态阶段失败：settled快照后有2次draw，原断言要求0。此前协议及宿主正确暂停两项通过；该次失败保留，后续上一代scene成功记录如下，不回写旧结果。

The older anchor scene run, `v1391-orbit-scene-1796212540287/result.json`, fails in its simulated-AC/no-reduced-motion phase: two draws occur after the settled snapshot where zero are required. Its preceding agreement and correctly paused-host checks pass. That failure is retained alongside the later preceding-generation success below, without rewriting the older result.

### 上一候选阶段的桌面专项与大Diff基准

上一候选阶段源码实验版长历史收据`v138-history-performance-1796236804190/result.json`通过11/11，mode=source、packagedVerified=false，三次应用进程自然退出0、exceptions为空。合成SQLite仍为361会话、12项目、20,600总消息／20,000目标长会话消息、175,976,448字节。冷启动至项目15,809ms，打开长会话625ms；冷启动／长会话输入回显32／22ms，旧页／新页498／94ms，滚动锚点24→24px。165个帧间隔p95为8.3ms、最大83.3ms，3,335,065字符正文以51块完整重建，重启后消息、改名、integrity与外键通过。它与旧out的34.74秒runner分开，不把冷启动写成单会话打开耗时，也不覆盖端到端导入、全部DPI／辅助技术或安装包。

The preceding candidate stage's source experimental-app history receipt, `v138-history-performance-1796236804190/result.json`, passes 11/11 with mode=source, packagedVerified=false, three natural application exits 0 and no exceptions. Its synthetic SQLite fixture retains 361 sessions, 12 projects, 20,600 total messages including a 20,000-message target conversation, and 175,976,448 bytes. Cold startup to projects takes 15,809ms and opening the long session 625ms. Cold/long-session input echo is 32/22ms, earlier/later pages take 498/94ms and the scroll anchor remains at 24px. Across 165 frame intervals, p95 is 8.3ms and maximum 83.3ms; 51 chunks reconstruct all 3,335,065 characters. Messages, renaming, integrity and foreign keys remain correct after restart. This is separate from the older out's 34.74-second runner: cold startup is not conversation-opening time, and end-to-end import, every DPI/accessibility combination and release packages are outside this result.

上一候选阶段自然路径另有三份业务断言全部通过、整体runner因清理失败退出1的收据。划词侧聊`v138-selection-workflow-1796237091094/failure.json`为11/11、exceptions为空，涵盖真实选区、引用／附件草稿、独立侧聊、重启恢复、双主题双语680／1440宽度及680消息侧聊分页；临时home内日志删除EBUSY，夹具保留。Markdown `v1391-markdown-render-1796237247668/result.json`为7/7、单本地正文请求、renderer／server errors为空、应用自然退出0；缓存命中1→3、13项／15,570字节、稳定块复用36次。Quick Chat `quick-chat-stream-reconstruction-c2C2kO/result.json`为4/4、单正文请求／零标题请求／零异常、应用自然退出0，覆盖同run的Page.reload与终态单份持久消息。这三份最终success均为false，清理错误分别指向隔离home的File-Protection-System日志EBUSY；不据目录名推断具体锁定进程，也不把功能通过写成整脚本全绿。Quick Chat仍只覆盖页面重载，不覆盖renderer崩溃重建。

Three other natural workflows from the preceding candidate stage pass every business assertion but finish with runner exit 1 after cleanup fails. Selection/side chat, `v138-selection-workflow-1796237091094/failure.json`, passes 11/11 without exceptions, covering actual selection, quote/attachment drafts, independent side chat, restart restoration, both themes/languages at 680/1440 widths and paging a 680-message side chat; an EBUSY error deleting a temporary-home log retains its fixture. Markdown, `v1391-markdown-render-1796237247668/result.json`, passes 7/7 with one local main-text request, no renderer/server errors and natural application exit 0. Cache hits rise from 1 to 3, retaining 13 entries/15,570 bytes with 36 stable-block reuses. Quick Chat, `quick-chat-stream-reconstruction-c2C2kO/result.json`, passes 4/4 with one main request, no title requests or exceptions and natural application exit 0, covering same-run Page.reload and one persisted final answer. All three final receipts have success=false; cleanup errors point to EBUSY File-Protection-System logs inside the isolated homes. The directory name does not identify a locking process, and passing business checks are not complete green runners. Quick Chat still covers page reload rather than renderer-crash reconstruction.

上一候选阶段Review `review-interaction-1796237420026/result.json`记录7条业务检查、errors为空、应用自然退出0。真实Git夹具含186个受跟踪修改、188个文件跨3页、5,001行Diff跨6页，四范围、评论、Retry、revision重验及跨scope／session迟到回执保护通过；整体runner退出1、success=false，仅因隔离home日志清理EBUSY而保留临时夹具。关闭后inspector断开不冒称该构建最终renderer复验，也不虚构为产品身份故障。

Review from the preceding candidate stage, `review-interaction-1796237420026/result.json`, records seven business checks, no errors and natural application exit 0. Its real Git fixture has 186 tracked modifications, 188 files across three pages and a 5,001-line Diff across six pages. Four scopes, comments, Retry, revision revalidation and late-receipt protection across scopes/sessions pass. Overall runner exit is 1 and success=false solely because an isolated-home log returns EBUSY during cleanup, retaining the fixture. The inspector's post-close disconnection is neither promoted to that build's final renderer recheck nor invented into a product identity failure.

上一候选阶段搜索首次收据`v1391-search-pagination-vhp9n7/result.json`为3/6，185个匹配文件通过五页真实IPC全部到达、最多29行结果挂载，异步分区、迟回执丢弃和取消三组通过；第四组原生Tab／Enter触发Retry等待超时。应用退出0、exceptions／fixtureErrors／cleanupErrors为空，整体success=false；此失败保留，修后复跑另按下一份收据记录。

The first search receipt from the preceding candidate stage, `v1391-search-pagination-vhp9n7/result.json`, passes 3/6. Real IPC paging reaches all 185 matching files across five pages with at most 29 mounted rows; asynchronous sections, stale-response rejection and cancellation pass. The fourth group times out waiting for native Tab/Enter Retry. Application exit is 0 and exceptions/fixtureErrors/cleanupErrors are empty, but overall success=false. This failure remains separate from the repaired rerun below.

修后搜索`v1391-search-pagination-vRQ39V/result.json`的6组业务断言全部通过，185匹配／五页／每页上限40／最多29挂载行／75次滚动采样，trusted Tab＋Enter Retry成功；Chat自然禁用文件扫描且未发扫描IPC，实际managed worktree独有文件经UI找到并打开。exceptions／fixtureErrors为空、应用自然退出0；整体runner仍退出1、success=false，隔离home日志清理EBUSY后夹具保留。首跑与修后不合并计数；本样本不覆盖多GiB搜索吞吐、实体低端或安装包。

Repaired search, `v1391-search-pagination-vRQ39V/result.json`, passes all six business groups, with 185 matches, five pages capped at 40 entries, at most 29 mounted rows and 75 scroll samples. Trusted Tab/Enter Retry succeeds. Chat naturally disables file scanning without scan IPC, and a real managed worktree's unique file is found and opened through the UI. Exceptions/fixtureErrors are empty and application exit is naturally 0, but overall runner exit remains 1 with success=false after EBUSY log cleanup retains the isolated fixture. The original and repaired runs are not combined. This sample does not cover multi-GiB search throughput, physical low-end hardware or release packages.

上一候选阶段较早的正常速度源码流式`v1391-stream-isolation-1x-1796235999212-1e684c66-2907-4717-8afd-11ec948091f6/functional-result.json`记录4条功能／原性能阈值通过、runtimeErrors／fixtureErrors为空、应用自然退出0：输入p95为19ms，帧p95为4.3ms、最大12.7ms，长任务／连续忙窗／历史脱挂／scroll事件均为0，token-only三个可见panel非timer变更0，侧栏5次timer另计。最终result仅15秒清理helper超时retained而success=false。该脚本代际早于该阶段后续4倍测试，尚未登记与上一候选当时最终out绑定；只按该阶段较早source通过记录，不覆盖旧anchor失败或冒称上一候选最终构建完整验收。

The earlier normal-speed source stream from the preceding candidate stage, `v1391-stream-isolation-1x-1796235999212-1e684c66-2907-4717-8afd-11ec948091f6/functional-result.json`, records four passing functional/original-threshold checks, empty runtimeErrors/fixtureErrors and natural application exit 0. Input p95 is 19ms, frame p95 4.3ms and maximum 12.7ms. Long tasks, consecutive busy windows, history detachments and scroll events are zero. All three visible panels have zero non-timer changes during token-only streaming; five sidebar timer records are counted separately. The final result is success=false only after the 15-second cleanup helper times out and retains the fixture. Its script generation precedes that stage's later four-times run, without a recorded binding to the preceding candidate's final out, so it remains an earlier-source functional pass from that stage rather than overriding the old anchor failure or certifying that candidate's final build completely.

上一候选阶段后续4倍CDP CPU降速流式收据`v1391-stream-isolation-4x-1796236923875-7e454926-ba87-4f0e-99a4-18bd1fb540ff/functional-result.json`记录functionalSuccess=true、4条功能／性能断言通过、runtimeErrors／fixtureErrors为空、应用自然退出0。输入p95为170.3ms，帧p95为25ms、最大112ms；14个renderer长任务合计900ms、最大77ms，按原定义的连续忙窗为0。token-only阶段侧栏／顶栏／Git三个可见面板的非计时DOM变更均为0、历史脱挂为0。最终`result.json`的success=false仅因15秒临时夹具清理helper超时而retained，功能／性能与清理边界分开，不称全流程零错误。它在高端宿主上明确模拟4倍renderer CPU降速，不是实体低端、物理键盘延迟、React组件调用计数或发布包验收。

The later four-times CDP CPU-throttled stream receipt from the preceding candidate stage, `v1391-stream-isolation-4x-1796236923875-7e454926-ba87-4f0e-99a4-18bd1fb540ff/functional-result.json`, records functionalSuccess=true, four passing functional/performance assertions, empty runtimeErrors/fixtureErrors and natural application exit 0. Input p95 is 170.3ms, frame p95 25ms and maximum 112ms. Fourteen renderer long tasks total 900ms with a 77ms maximum; consecutive busy windows under the unchanged definition are zero. During token-only streaming, all three visible sidebar/topbar/Git panels have zero non-timer DOM mutations, and historical detachments are zero. Final `result.json` has success=false solely because the 15-second fixture-cleanup helper times out and retains the directory. Functional/performance success is distinct from cleanup, without claiming a zero-error whole run. CDP explicitly emulates constrained renderer CPU on a high-end host; it is not physical low-end, physical keyboard-latency, React-call-count or release-package acceptance.

上一候选阶段12月3日窄窗摆位修正后的生产构建通过，包含213个main模块、2,440个renderer模块及三份preload；Node/Web类型检查、Biome746文件、1.3.91版本门和Git空白检查也通过。该阶段源码实验版`v1391-orbit-scene-1796236454852/result.json`记录8条通过、errors为空、packaged=false，应用自然退出0。空工作区／空会话入场分别取得24／30个变化帧；三处640×360静帧各有33,099个非透明像素，settled后各2.2秒采样新增draw为0，发送后历史挂载cached帧不新建WebGL。日／夜×空工作区／空会话的四个800×600 placement检查均enforced=true：alpha像素映射后的边界没有裁切且与品牌／标题文字框无交集；1440宽度另记录，不冒充同一强制断言。真实宿主受限时正确暂停，允许渲染条件仍明确模拟。临时夹具在15秒清理helper预算内未删除而保留，cleanupError单列；程序退出成功不代表清理成功，也不证明任意GPU、无限期停绘、真实省电开关或发布包验收。

The preceding candidate stage's December 3 production build after the narrow-window placement correction passes with 213 main modules, 2,440 renderer modules and three preloads, alongside Node/Web type checks, Biome checks across 746 files, the 1.3.91 gate and Git whitespace checks. That stage's source experimental-app receipt, `v1391-orbit-scene-1796236454852/result.json`, records eight passes, no runtime errors, packaged=false and natural application exit 0. Empty-workspace/empty-session entrances produce 24/30 changing frames. Three 640×360 still frames each contain 33,099 nontransparent pixels and zero additional draws in separate 2.2-second post-settle samples; post-send history mounts the cached frame without creating WebGL. All four 800×600 day/night empty-workspace/empty-session placement checks are enforced: mapped alpha-pixel bounds remain unclipped and do not intersect brand/title text boxes. The 1440-wide records are not presented as the same enforced assertion. Restricted native-host conditions correctly pause the scene; enabled rendering remains explicitly simulated. Fixture deletion exceeds the cleanup helper's 15-second budget and is retained with a separate cleanupError. Successful application exit does not mean cleanup succeeds, nor establish acceptance for every GPU, indefinite draw cessation, real power-mode switches or release packages.

上一候选阶段较早的源码实验版`v1391-orbit-scene-1796235795922/result.json`记录8条通过、无运行errors、应用自然退出0。空工作区／空会话有限入场分别25帧／1009.7ms和30帧／1162.4ms；空工作区、空会话及发送后的cached历史帧，三组640×360画布均有33,099个非透明像素，settled后各2.2秒采样新增draw为0。真实宿主门控为不允许渲染；启用渲染使用明确模拟的交流电、电池、热状态与速度上限，不能代替真实Windows省电开关。该收据顶层packaged=false，内部身份字段不能用于宣称发布包通过。临时夹具删除失败，cleanup=retained且有cleanupError；不能写成零清理错误。它没有上一候选当时的最终out绑定，也不证明无限期零绘制。

The earlier source experimental-app scene run from the preceding candidate stage, `v1391-orbit-scene-1796235795922/result.json`, records eight passes, no runtime errors and natural application exit 0. Empty-workspace/empty-session entrances are bounded to 25 frames/1009.7ms and 30 frames/1162.4ms. The empty workspace, empty session and post-send cached history each have a 640×360 canvas with 33,099 nontransparent pixels and zero additional draws in a 2.2-second post-settle sample. The actual host gate disallows rendering; enabled rendering uses explicit AC, battery, thermal and speed-limit simulation, not real Windows battery-saver validation. The receipt's top-level packaged=false is not overridden by an internal identity field to claim package acceptance. Fixture deletion fails, with cleanup=retained and a cleanupError. This result is not bound to the preceding candidate's final out and does not prove indefinite zero drawing.

大Diff源服务基准`v1391-branch-diff-performance-1796234598591.json`覆盖95,000新增行及90,000行原文件／1,800变更行，7样本功能与既定性能阈值通过、errors为空。三次冷服务读取1905.953／1274.907／1233.656ms；存活service的offset 0／1000／94000分页读取1249.682／1143.095／1118.002ms，修改文件读取1393.310ms。10ms heartbeat最大迟到26.537ms（上限50ms）；取消0.529ms（上限500ms），无部分快照发布；采样峰值RSS／heap为284,250,112／126,189,992字节。该大detail超缓存预算未缓存，完整有界hunk先处理后API分页；这些是LocalReviewService源代码测量，不是renderer逐行渲染或浏览器Long Tasks。首次runner退出0但无收据，只计不完整；第二次在外部有界keepalive下保留原脚本，生成收据后自然退出0，经过留在attempts记录，不隐藏首次未完成。

The source-service large-Diff benchmark, `v1391-branch-diff-performance-1796234598591.json`, covers 95,000 added lines and a 90,000-line original file with 1,800 changed lines. Seven samples pass functional and unchanged performance thresholds, with no errors. Three cold-service reads take 1905.953/1274.907/1233.656ms; paging offsets 0/1000/94000 on an existing service take 1249.682/1143.095/1118.002ms, and the modified file takes 1393.310ms. Maximum 10ms-heartbeat lateness is 26.537ms against a 50ms ceiling; cancellation settles in 0.529ms against 500ms, without publishing a partial snapshot. Sampled peak RSS/heap is 284,250,112/126,189,992 bytes. The large detail exceeds the cache budget and is not cached; complete bounded hunks are processed before API paging. These LocalReviewService source measurements are not per-line renderer or browser Long Tasks results. The first runner exits 0 without a receipt and is incomplete. A second attempt retains the script with an external bounded keepalive, writes its receipt and exits naturally with code 0; the attempts record preserves the incomplete first run.

### 首页／材质细化阶段记录

已汇总的阶段完整源码收据为`v1391-vitest-home-material-final-20261202.json`及同名log：332文件、4,535项中4,517通过、18条件跳过、0失败，539.46秒；不是JSON内部734个suite所代表的文件数。Node收据`v1391-node-home-material-final-20261202.tap`为199/199、0失败／取消／跳过，53.97秒，不与较早结果累加。12月3日短窗口及材质细化后的静态日志分别为`v1391-short-window-*-20261203.log`及`v1391-material-refined-*-20261203.log`；后者亦为Node/Web类型检查、Biome746文件、版本1.3.91通过。上一候选后续最终完整Vitest与原配置复跑的失败在本历史总章开头单独记录，不被本段阶段通过覆盖。

The reviewed stage's complete source receipts are `v1391-vitest-home-material-final-20261202.json` and its matching log: 332 files and 4,535 tests, with 4,517 passes, 18 conditional skips, zero failures and 539.46 seconds. The JSON's 734 internal suites are not a file count. `v1391-node-home-material-final-20261202.tap` records 199/199 with no failures, cancellations or skips in 53.97 seconds, without adding earlier runs. December 3 short-window and material-refinement static logs are retained as `v1391-short-window-*-20261203.log` and `v1391-material-refined-*-20261203.log`. The latter also passes Node/Web type checks, Biome across 746 files and release version 1.3.91. The preceding candidate's later final complete Vitest and unchanged-configuration rerun failures are separately recorded at the start of this history chapter, without being overridden by these stage passes.

材质细化收据`v1391-material-1796234820469/result.json`通过：16布局组合覆盖简约／光轨、日间／夜间、1440×900／800×600的自然无会话入口与空会话首页，共48张PNG；其中18张为16张主布局加两张800×600追加草稿图。该收据早于最后一处窄窗场景CSS修正，也不覆盖本轮空会话新布局。实际新建会话入口、正常会话对话框、指针／键盘starter保留并追加草稿、持久保存、聚焦且不发送均通过。光轨材质采用青紫玫、曲线折光外观、亮边和局部鼠标光的渲染层近似；真实PNG指针比较及简约黑白网点样本分别取证，不宣称实时光学折射。减少动态／关闭动效静止，减少透明度／增加对比／强制颜色为无blur、shadow或glass层的实色回退；系统媒体偏好明确模拟。报告无运行errors、应用自然退出0；10条passed含重复starter检查，不称10个独立场景。早先45图和47图阶段收据保留。

The passing refined-material receipt, `v1391-material-1796234820469/result.json`, covers 16 layouts for Simple/Orbit, day/night and 1440×900/800×600 across the natural no-session launchpad and empty-session home, retaining 48 PNGs. The 18 main layout/draft images comprise 16 layout views and two 800×600 post-append drafts. This receipt precedes the last compact-window scene CSS correction and does not cover this revision's empty-session layout. Natural New/session-dialog entry and pointer/keyboard starters preserve and append drafts, persist text, focus the composer and send nothing. Orbit's cyan/violet/rose material, curved refraction appearance, bright edges and local pointer light are renderer approximations, verified with actual PNG pointer comparisons alongside Simple's black-and-white halftone samples; they do not simulate real-time optical refraction. Reduced motion/motion-off are static; reduced transparency, increased contrast and forced colors use flat surfaces without blur, shadow or glass layers. System media preferences are explicitly emulated. Runtime errors are empty and the app exits naturally with code 0. Its ten passing records contain repeated starter checks, not ten disjoint scenarios. Earlier 45-image and 47-image receipts remain retained.

简约／光轨两段renderer录屏均成功且未截断：编码WebP分别11帧／2.837秒、30帧／7.124秒，均960×600；GIF和WebP只含owned renderer像素，不是Windows桌面或OS指针录制。材质截图／录屏不代替另列的桌面业务、清理或上一候选最终源码结果。上一候选的最终完整Vitest与复跑失败已在本历史总章开头记录；正常速度与上一候选当时最终out的绑定仍未确认，后续路径探针／复验和EXE／更新ZIP／插件静态资源与字节身份按各自包外收据保留，不能据此回填上一冻结快照或预填本轮新布局通过，也不嵌入自hash或动态产物hash。该阶段未启动发布包，本地候选制品不等于正式发布已签收。

Both Simple/Orbit renderer recordings succeed without truncation. Encoded WebPs have 11 frames/2.837 seconds and 30 frames/7.124 seconds, both at 960×600. GIF/WebP contain owned-renderer pixels, not the Windows desktop or OS pointer. These do not replace separate business, cleanup or preceding-candidate final-source outcomes. The preceding candidate's final complete Vitest and rerun failures are recorded at the start of this history chapter. Normal-speed binding to that candidate's final out remains unconfirmed. Later path probes/reruns, EXE/update-ZIP/connector resources and byte identity retain their own external receipts; they do not backfill the preceding frozen snapshot or prefill this revision's layout acceptance. No self/dynamic artifact hashes are embedded. Release packages were not launched during that stage, and local candidate artifacts do not imply formal release acceptance.
