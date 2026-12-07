# 1.3.92 验证记录

以下记录 12 月 4 日通过仓库根目录 [run-experimental.cmd](../run-experimental.cmd) 完成的源码验收。各项结果适用于明确注明的构建和测试数据。12 月 5 日用户要求构建 1.3.92 正式安装器、更新 ZIP、连接插件和发布 SQL，发布文档据此同步；实际制品身份和静态核验在包外交接记录中单独留存。测试沿用隔离配置和本机合成数据。

## 12 月 4 日用户实测后的修订

本次交付包括模型与供应商搜索、调度布局、导入续聊、摘要预算、工作区快照、跨 Agent 并行和后台动效。下文「实验构建身份」记录了较早的对照构建 `88bd14a3`。

- 根 CMD 在隔离 Windows 桌面构建并启动 `1.3.92.0`。本次交付的构建 ID 为 `aff1188a-a44f-4764-81b1-933d6c1cef9d`，`out/renderer/index.html` SHA-256 为 `003eba1fff2eba3662855963ad07d08b851241ad58bc2c0bf32e07396dca2787`。首次协议、手册、800×600 窄窗、重载、进入工作台及自然退出均通过。构建和应用均退出 0。[根 CMD 实测](../.impeccable/review/v1392-cmd-entry-1796392871936-e46db9e4/result.json)
- 从 Codex JSONL 导入两份约 1.40 MB 的会话，分别含超长旧用户消息、超长旧助手消息。通过普通发送入口各补问一个短问题，SQLite 与本地 HTTP Responses 服务收到了一个摘要请求和一个主请求。最新问题各入库一次，主请求读到完整问题和摘要，原 JSONL、导入的消息行哈希一致。32,000 窗口的请求写明合计摘要上限 6,400、工作预算 4,800 tokens。该用例验证有界首尾摘录和续聊传输，摘要文字由本地回环服务提供。导入、压缩和读取边界六文件 125 项通过。[导入实测](../.impeccable/review/v1392-import-chat-runtime-1796390331958.json)
- 文件快照五文件 45 项通过，涵盖磁盘副本、恢复前备份、持久开关、并发写入和隔离工作树的目录选择。在最终构建中，首次修改按默认设置创建了快照。随后通过设置关闭自动快照，重启后读回关闭状态。通过 `/snapshot` 的菜单点击与回车分别创建了可在设置中找到的手动快照，已核对磁盘文件清单和副本。[快照服务回归](../.impeccable/review/v1392-snapshot-preferences-vitest.json) · [设置和重载](../.impeccable/review/v1392-desktop-1796393100364-3f020678/result.json) · [重启和手动快照](../.impeccable/review/v1392-desktop-1796393120247-d63018e3/result.json)
- 普通三模式并行：用内存 SQLite、真实会话／队列运行服务和可逐路控制的 SSE，同时保持 Code、Work、Chat 三个主会话。停下 Work 时只有其请求、审批和提问被取消，另两路继续接收并分别写入；普通会话不借用 SubAgent 槽，同一会话仍拒绝重复运行。五个相关测试文件 62/62 通过。它不是三个进程并行写同一个文件的实验。
- 大目录：32,769 个合成条目，每页 128，完整遍历两遍无重复、无遗漏。529 次调用耗时 P95 **106.497 ms**、最大 **154.643 ms**；16 ms 宿主心跳迟到 P95 **0.211 ms**、最大 **15.570 ms**。本次测的是 `WorkspaceService.listPage`，不是 Electron 帧率。临时目录已清理，本机收据 `.impeccable/review/v1391-file-tree-1796388917147.json`。
- 十万运行与 20,000 条历史消息同时存在时，调度 Worker 热读 P95 **0.370 ms**，计数过期刷新 P95 **137.313 ms**，单次详情 P95 **41.255 ms**。冷态子任务筛选加无匹配文字搜索耗时 **2.509 秒**。同条件的 16 个并发读取合并为一次请求。主线程 16 ms 心跳迟到 P95 **15.567 ms**。分页完整性和历史内容哈希核对通过，合成库已清理。[调度负载收据](../.impeccable/review/v1392-scheduler-performance-1796390003949.json)

## 验收范围

- 在 CodeAgent / WorkAgent 主会话创建团队、选择已有成员、设定规则，检查真实派发、回收和停止；与原有单 Agent、普通 SubAgent 路径对照。
- 从空对话和「首页」打开调度面板，以实际运行记录核对任务分类、成员、交接、运行时间和返回会话。
- 检查两仪、魅紫日夜、光轨日夜反射卡片，以及简约原有对话阅读面。用隔离 Electron 窗口检查操作、窄窗、渲染异常和主题重载。
- 分别测量大目录分页、长历史流式输入与调度读取；服务查询的耗时不用于推断桌面帧率。未执行的环境不计作通过。

## 实验构建身份

根目录 `run-experimental.cmd` 在隔离 Windows 桌面完成构建，CMD 退出码为 0。构建 ID 为 `88bd14a3-66ab-4d75-98b3-1fd9a3ec23e0`，原始收据为 `.impeccable/review/experimental-build-attempts/88bd14a3-66ab-4d75-98b3-1fd9a3ec23e0.json`。

| 对象 | 对应本次构建 |
| --- | --- |
| Renderer 入口 | `index-DMZ33E1S.js`、`index-DsS6tEwT.css`；`out/renderer/index.html` SHA-256：`e49e36982899baac6b1a4be4892f752dc9a6929b56497be741d995e1a26a7311` |
| 主进程调度 Worker | `out/main/task-scheduler-worker.js`，3,689 字节；SHA-256：`2f286544af4ab9077079e43c3c7bab23d1f9ca8d01f04ed47c4dc4836bc310c2` |
| 实验进程 | 根 CMD 启动的可执行文件／产品版本均为 `1.3.92.0`。首次启动验收器仍断言旧版本 `1.3.91`，因此它在确认窗口归属后报错并回收自己的进程。该轮不是应用自然退出证据，见 `v1392-cmd-entry-1796385340995-18dd0939/result.json`。后续业务和性能检查复用同一构建，不重打包。 |

## 冻结源码检查

| 检查 | 本轮结果 |
| --- | --- |
| 完整桌面 Vitest：`pnpm --filter @mingshen/desktop exec vitest run --maxWorkers=1 --fileParallelism=false` | 439 文件：436 通过、3 整组条件跳过；5,760 项通过、18 条件跳过、0 失败。退出 0，578.04 秒；未延长测试限时。 |
| `node --test --test-concurrency=1`（`scripts` 与 `integrations` 的全部 41 个测试文件） | 增加纯色背景观测的 9 项回归后，重新枚举并全跑：412 通过，0 失败、跳过或取消，72.63 秒，退出 0。收据 `.impeccable/review/v1392-node-final-including-solid.log`；未将此前 403 项与此轮累加。 |
| `pnpm typecheck`、`pnpm lint` | Node/Web 两套 TS 均通过。Biome 检查 968 文件，0 错误；已有 RTF 测试的三条字符串风格提示保留。 |
| `node scripts/check-release-version.cjs`、`pnpm package:check`、`git diff --check` | 1.3.92 身份、13,895 项源资源与生产依赖、差异空白检查通过。未生成安装包。 |

首次全量时，拆分的团队 IPC 未被诊断测试识别，且双语更新日志测试样本没有当前版，共 6 项失败。诊断测试现在实际执行分模块注册、枚举新通道，并核对与直接注册相同的宿主诊断保护；日志样本同时覆盖当前和历史版本。之后，从根目录误跑的 Vitest 因测试资源相对路径错误中断；一次默认并行的桌面运行有 11 项超时／进程清理等失败及 1 个测试环境异常，不作为通过证据。上表完整串行结果来自桌面工作目录，和这些轮次不累加。

## 桌面业务实测

根 CMD 对应的实验程序在隔离配置下使用本地 Responses 回环服务：回复可控，权限检查、工具调用、成员执行、持久化、调度 Worker 和界面均走实际应用。没有调用付费模型。

- 在 Code 对话中通过编辑器选入一个已有主 Agent 和一个已有 SubAgent，填写各自职责与规则；保存并启用，重载后保留，取消未保存编辑不改定义。
- 分别发送单 Agent、普通委派、团队任务。两个团队成员有不同的真实子会话和子运行，两者完成后其结果都进入了主 Agent 的汇总请求。运行中把规则从修订 1 改到 2，既有快照保持修订 1，新一轮实际采用修订 2；另一次点击停止，主运行中断，两名成员最终均为 `cancelled`。
- 从空对话首页进入调度，三个分类与实际数据一致（该组含子运行在内共 15 条：单 Agent 1、普通委派 2、团队 12）。先前整段夹具在提交精确 Run ID 后误读了**搜索前**的列表，未把该次整段计为通过。以上业务证据见 `.impeccable/review/v1392-desktop-1796386029458-74658407/result.json`：49 次回环请求、15 项已记录检查，应用自然退出 0，渲染和回环异常均为 0。
- 调度界面续测复用了这批已持久化的运行，未发起新模型请求。先前夹具模拟 Enter 未提交表单；改用界面上可见的搜索按钮后，精确 Run ID 只返回目标运行，清除条件后可重新选中它。逐个切换 11 个视图，在宽窗、800×600 窄窗检查布局，从团队详情点「打开对话」成功返回原会话。22 项检查、4 张截图，应用自然退出 0，无渲染或回环错误。收据：`.impeccable/review/v1392-desktop-1796386871268-5131d916/result.json`；[宽窗团队成员](../.impeccable/review/v1392-desktop-1796386871268-5131d916/scheduler-view-crew-wide.png)、[窄窗团队成员](../.impeccable/review/v1392-desktop-1796386871268-5131d916/scheduler-team-narrow.png)为本地实验截图，不是 1.3.91 的公开产品图。
- 两仪的思考等级菜单以真实键盘事件核对焦点：展开即聚焦 `low`，方向键移至 `medium`，确认后菜单关闭、触发按钮显示 `medium` 并重新取得焦点。前一次 CDP 的 Enter 缺少 `text` 和 `unmodifiedText`，不会产生原生按钮需要的回车字符；独立复验记录打开、定位后、方向键后、确认后四个真实焦点状态，应用自然退出 0。收据：`v1392-desktop-1796387220231-dedd9ec0/result.json`。

## 四主题与工作流实拍

每次重载风格后新开一轮真实工作流，依次更新计划、领取步骤、读取测试文件、完成计划。回环服务暂缓最终回复，在窗口中实际可见的 `成功` 上逐字取 DOM Range，核对两字的纵坐标差不超过 2 个 CSS 像素；同一行必须有实际耗时。没有从已结束的历史或伪造的状态标签代替运行时截图。

| 验收对象 | 实际结果 |
| --- | --- |
| 简约、两仪、魅紫的工作流 | 日夜均测，窄窗约 800、宽窗约 1440 CSS 像素，桌面缩放 150%。活动行与工具标题均高 32 CSS 像素，耗时与「成功」在右侧同一单元格。窄窗切到英文界面也未换行；这项检查只验证布局，不是全界面的翻译审计。 |
| 光轨的工作流与卡片 | 同样覆盖日夜与宽窄。活动行 42、工具标题 32 CSS 像素，状态不换行；设置内两个日夜选项、光轨缩略图与真实生图空卡片均读到新材质。日间强调色 `#C34525`，夜间 `#4DDBE8`，卡片 `backdrop-filter` 为 `none`。 |
| 两仪与魅紫 | 空首页、含消息的会话、空生图页和真实思考菜单均从应用入口检查。两仪日／夜底色 `#FFFFFF`／`#000000`，魅紫 `#FFF1F7`／`#100619`。这些检查点没有挂载装饰背景；思考菜单的方向键和确认均生效。 |

[简约夜间宽窗工作流](../.impeccable/review/v1392-desktop-1796386940092-4ebf4ad3/simple-night-workflow-success-wide.png) · [简约日间窄窗工作流](../.impeccable/review/v1392-desktop-1796386940092-4ebf4ad3/simple-day-workflow-success-narrow.png) · [光轨日间设置](../.impeccable/review/v1392-desktop-1796386940092-4ebf4ad3/orbit-settings-day.png) · [光轨夜间设置](../.impeccable/review/v1392-desktop-1796386940092-4ebf4ad3/orbit-settings-night.png) · [两仪日间首页](../.impeccable/review/v1392-desktop-1796387327296-5e0beec6/liangyi-day-empty-home.png) · [魅紫夜间首页](../.impeccable/review/v1392-desktop-1796387327296-5e0beec6/meizi-night-empty-home.png)。

简约、光轨的上述断言和图片来自 `.impeccable/review/v1392-desktop-1796386940092-4ebf4ad3/result.json`；该整轮后来在两仪的模拟键盘处超时，未计为整轮通过。两仪与魅紫的独立续测 `.impeccable/review/v1392-desktop-1796387327296-5e0beec6/result.json` 为 66 项检查、30 张截图、10 次本地请求，退出 0，无渲染或回环错误。

## 本次模型搜索与调度布局验收

- 最终源码实验构建为 1.3.92.0，构建 ID `aff1188a-a44f-4764-81b1-933d6c1cef9d`，Renderer HTML SHA-256 `003eba1fff2eba3662855963ad07d08b851241ad58bc2c0bf32e07396dca2787`。CMD、应用自然退出均为 0，renderer 错误 0。验收入口仍为 `run-experimental.cmd`。
- 在对话和设置中分别搜索供应商名称、模型显示名、模型 ID，以及跨字段组合词。两个供应商提供同一模型 ID 时，回车选择了目标供应商的模型配置。宽窄窗口均验证了无结果、清空、方向键、Esc、图片模式资格及未保存表单的恢复。[对话搜索实拍](../.impeccable/review/v1392-desktop-1796392932290-4b72bbb9/catalog-composer-narrow.png) · [设置搜索实拍](../.impeccable/review/v1392-desktop-1796392932290-4b72bbb9/catalog-settings-wide.png)
- 1440×900 和 800×600 窗口均能打开全部 11 个调度视图。执行泳道、耗时火焰和展开的执行事件显示时间。宽窄窗均核对了图表刻度和布局边界。以首次采样为基准，在 Chat 完成、Work 完成、手动刷新、所选任务结束这四次更新后，选中的任务、详情和流程节点均保留。整轮桌面验收完成 60 项检查，留存 39 张截图。[执行泳道实拍](../.impeccable/review/v1392-desktop-1796392932290-4b72bbb9/scheduler-lanes-wide.png) · [桌面验收记录](../.impeccable/review/v1392-desktop-1796392932290-4b72bbb9/result.json)
- 最终源码全量桌面 Vitest 共 446 个文件，5,856 项通过、18 项条件跳过、0 项失败。定向 UI 58 项通过。Node 与 Web TypeScript、Biome 980 个文件检查、版本检查和 13,895 项资源的打包预检均通过。Biome 保留 3 条既有格式建议。[全量 Vitest 记录](../.impeccable/review/v1392-catalog-layout-final-vitest.json)

## 大数据测量

Windows x64、Intel Core Ultra 9 275HX，独立合成数据库和目录，无日常会话、真实模型密钥或已安装程序参与。P95 为本机对应样本的第 95 百分位；数据库耗时、Node 心跳和桌面呈现延迟是不同指标。

| 工作负载 | 实测 |
| --- | --- |
| 100,000 条运行，真实调度 Worker | 冷启动含测试源码加载器 332.825 ms；热查询 P95 0.368 ms；计数过期后的刷新 P95 97.649 ms；子任务／团队筛选 P95 78.312／34.591 ms；详情 P95 33.583 ms。 |
| 宿主隔离与分页正确性 | Worker 查询期间，16 ms 宿主心跳迟到 P95 15.604 ms、最大 21.158 ms。16 个相同并发请求只发一条消息，8 项排队上限生效，关闭回收 3.88 ms。4,895 个子任务、4,800 个团队任务完整分页无重复、无遗漏。 |
| 搜索边界 | 十万条数据中，首次无匹配子串搜索含精确计数约 1.31 秒；查询在 Worker 内执行，不能把等待写成“瞬时搜索”。计数失效后最多约 5 秒才刷新。 |
| 长历史对调度的影响 | 20,000 条、约 160 MiB 的历史消息在调度前后内容哈希相同；调度不会加载全部消息。单详情截断到 128 个事件、80 个子运行、200 个步骤、128 个认领，样本约 289 KiB。此项不测渲染帧率。 |
| 单条长文本 | 中文 Markdown、代码围栏和单行文本各测 1.5 MiB、8 MiB。六组流式追加均保全原文，持久化后按页重组的内容哈希均与入库记录一致。[服务层测量](../.impeccable/review/v1392-long-text-performance-1796391408722.json) |
| 大目录 | 32,769 个条目、每页最多 128 项；两次完整遍历无重复、无遗漏。529 次请求的服务耗时 P95 89.426 ms、最大 111.454 ms。 |

可复验：`scripts/v1392-scheduler-performance.cjs`（`MSH_1392_SCHEDULER_WORKER=1`）和 `scripts/v1391-file-tree-performance.cjs`。本地收据为 `.impeccable/review/v1392-scheduler-performance-1796383838567.json`、`.impeccable/review/v1391-file-tree-1796381884377.json`；后者的历史脚本名没有改变，收据内部版本是 1.3.92。两项性能夹具均已清理。

## 长对话与输入

同一构建、实际 Electron 原生 1920×1080 客户区、独立配置。每次在 6,000 条历史消息上发送新消息，同时接收 270 个本地 SSE 分块并输入 12 次。回显从 renderer 收到输入事件算到其后第二次 `requestAnimationFrame`，不是物理键盘到屏幕的延迟；帧回调间隔也不等于显示器实际呈现的帧率。

| 风格 / CPU | 输入回显 P95 | 帧间隔 P95 / 最大值 | ≥50 ms 渲染主线程任务 |
| --- | ---: | ---: | ---: |
| [简约 / 本机，最终构建](../.impeccable/review/v1392-stream-simple-1x-1796393237769.json) | 7.7 ms | 4.3 / 4.8 ms | 0 |
| [光轨 / 本机，最终构建](../.impeccable/review/v1392-stream-orbit-1x-1796393331234.json) | 10.3 ms | 4.3 / 12.4 ms | 0 |
| [两仪 / 本机，最终构建](../.impeccable/review/v1392-stream-liangyi-1x-1796393690317.json) | 10.5 ms | 4.3 / 8.5 ms | 0 |
| [魅紫 / 本机，最终构建](../.impeccable/review/v1392-stream-meizi-1x-1796393763021.json) | 7.4 ms | 4.3 / 8.4 ms | 0 |
| 光轨 / 本机，Aero Shards，软件合成（早期对照构建） | 27.7 ms | 25.1 / 54.2 ms | 0 |

流式输出期间，简约两翼的方块、光轨场景和粒子持续变化，两仪和魅紫的日夜背景保持纯色。简约与光轨的受观察历史消息维持同一 DOM 节点，侧栏、顶栏和 Git 面板在仅接收 Token 时只更新了计时内容。四轮的应用退出码均为 0，渲染与本机服务错误均为 0。

最终构建四轮的 Electron 状态均报告 `gpu_compositing=enabled`。早期光轨构建报告 `disabled_software`，该轮 695 个帧间隔中有 17 个超过 33.3 ms，最长 54.2 ms。[早期软件合成测量](../.impeccable/review/v1392-stream-orbit-1796386351564.json)

