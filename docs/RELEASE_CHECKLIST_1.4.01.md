# Mingshen Harness 1.4.01 发布核对清单 / Release Verification Checklist

范围：**1.4.01 发布准备**。2026-12-26 复核现有安装器、更新包及插件，未重打或上传。以下复选框记录准备时的状态，不代表已经发布。

## GitHub Release 填写与核验 / Publishing

- [ ] 核对并推送含完整 1.4.01 源码（包括新增文件）的提交。准备时远程 `main` 仍是 `12e849a7`（`v1.4.00`），不能给该提交打新标签。先核对安装完成页勾选启动、旧版覆盖升级及数据保留情况。
- [ ] [新建 Release](https://github.com/SkyH1aa/MingshenHarness/releases/new)：Tag 填 `v1.4.01`，Target 选上述新提交，Previous tag 如需指定则选 `v1.4.00`。标题为 `Mingshen Harness 1.4.01 | 运行中补充、会话恢复与长对话优化`。
- [x] [发布正文](RELEASE_1.4.01.md)的中文部分已单独整理为 `apps/desktop/release-artifacts/github-v1.4.01/RELEASE_NOTES_1.4.01.zh-CN.md`。将文件全文粘贴到 Description，无需自动生成。
- [x] 上述本地目录的 `upload/` 仅有下表三项，大小与 SHA-256 匹配构建记录，更新包根目录只有同一安装器，独立插件三个文件匹配源码。目录外层的 `SHA256SUMS.txt` 供核对。现有包未签名，随包文档保留打包时的候选版说明，此次外部文档更新不会改写包内文件。
- [ ] 保持三项文件名和内容不变，上传并等待全部完成。不要用 GitHub 自动生成的源码 ZIP 代替更新 ZIP。无需上传 blockmap、校验旁文件、latest.yml 或 SQL。
- [ ] 确认不勾选 **Set as a pre-release**，勾选 **Set as the latest release**。未完成验收时仅存草稿。正式发布后检查 [latest 接口](https://api.github.com/repos/SkyH1aa/MingshenHarness/releases/latest) 的标签、稳定状态和附件，并用安装版检查更新。
- [ ] 接口应只有一个匹配的 x64 更新 ZIP，`state` 为 `uploaded`，`size` 为 `378042268`，`digest` 为 `sha256:` 加下表 ZIP 哈希。摘要由 GitHub 提供，写在正文里不能代替它。1.4.00 起读取此接口，旧版 Supabase 通道本轮不改动。

| 附件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `MingshenHarness-1.4.01-x64.exe` | 378088281 | `af41412cc57489a17c839f0e0383cb45a1944ff174fdec5573ba87b3df41c49a` |
| `MingshenHarness-1.4.01-x64.zip` | 378042268 | `93df7d3bcc4355f925a4441d31ebeb9d0e745331679d556bfbb1e9e425cf8ff8` |
| `MingshenHarness-Magpie-Agent-1.4.01.zip` | 7847 | `09ad20c004202f0d627255d9922464ee948ae4e291daad8fa62c7a022e52eb26` |

## 失败会话恢复 / Failed-conversation recovery

- [x] `model_retry` 仅完整匹配 run-scoped 回执形状时排除；部分文件工具仅在同一 ID 下完整出现“准备 → 明确丢弃”、无持久调用/派发时排除，畸形或孤立活动仍阻塞。
- [x] 真实孤立工具活动仍会使结算停在 `needs_reconciliation`；安全边界没有因忽略 `model_retry` 而整体放宽。
- [x] 失败模型请求完成结算后，会话不再处于 busy；集成测试覆盖原文重试、再次失败后的编辑重发和新消息。
- [x] 旧 1.4.00 仅对终态 `failed`、原因只含允许的内部重试/部分文件工具活动且 durable effects 重验通过的记录自动恢复；成功用例覆盖关闭并重开数据库。
- [x] 同一旧文案下仍有真实工具活动时继续阻塞，不执行“按错误文案直接放行”。
- [x] 恢复不清空正文或附件、不重放消息、不将失败运行改写成成功。
- [x] 定向观察器、Runtime Governance 和 legacy recovery 测试已运行；精确结果见[验证记录](VALIDATION_1.4.01.md)。

## 启动首帧恢复 / Startup first-paint recovery

- [x] 主窗口原生可见与 Renderer 连续两帧绘制确认同时满足前，不撤下启动展示层。
- [x] 4 秒后备入口只请求将主窗口显示在启动层后方，不自行释放首帧门。
- [x] 8 秒展示上限记录诊断并请求安全显示，不绕过 Renderer 绘制确认直接露出空白主窗口。
- [x] 文档重载或渲染进程重启会清除旧绘制确认，后续页面必须重新报告。
- [x] 单个启动数据任务具有 30 秒边界；超时进入可重试错误界面，并清理计时器。
- [x] 非关键 Magpie 上下文同步与工作区 Agent 配置发现移到首帧之后，不阻塞首次绘制。
- [x] 启动展示、显示协调、启动任务、Renderer 绘制和 preload 5 个定向测试文件 64/64 通过；当前全量 TypeScript 检查通过。
- [ ] 在最终 `run-experimental.cmd` 自然构建上复现“1.4.00 首次安装后黑屏”场景，确认启动层、首帧和主窗口显示顺序；源码测试不能替代真实 Electron 验收。

## 身份与交付边界 / Identity and delivery boundary

- [x] 根包、桌面包、`APP_VERSION`、ACP 默认身份、根实验入口、Windows 打包入口和 Magpie 源码身份同步为 1.4.01。
- [x] 协议修订号仍为 `2026-11-04.3`，数据库目标 schema 仍为 13。
- [x] 1.4.00 安装器、更新 ZIP、Magpie ZIP、SQL、哈希与历史截图保持原样。
- [x] 已生成 1.4.01 本地试用安装器、更新 ZIP 和独立 Magpie ZIP；未生成或执行发布 SQL。
- [x] 未上传 GitHub Release、未执行 Supabase SQL、未创建 1.4.01 发布记录。
- [x] README 明确当前是源码候选，并将 1.4.00 作为历史本地制品保留；协议号与包版本分别管理。

## 定向质量门 / Focused quality gates

- [x] 版本身份审计通过，版本门测试 29/29 通过。
- [x] 失败恢复、结算观察器与恢复相关 5 个定向测试文件 81/81 通过，覆盖部分 `write_file` 参数流耗尽重试后的原文重试、编辑和新发送。
- [x] 启动首帧相关 5 个定向测试文件 64/64 通过，`pnpm typecheck` 通过。
- [x] 受影响源码通过 Biome 检查；当前改动通过 `git diff --check`。
- [x] 文档状态同步后，通过 `package-win.cmd` 完成本地试用生产构建；13,895 项资源预检通过。独立 ZIP、sidecar、Magpie 源码与包内文档审计结果见验证记录及交接记录。
- [x] 12 月 19 日桌面 Vitest：511 个文件，6,893 项通过，19 项依赖环境跳过，0 项失败；类型检查、Lint 和 45 项版本与打包测试通过。详见[验证记录](VALIDATION_1.4.01.md)末节。

## 桌面与性能 / Desktop and performance

- [x] 12 月 19 日隔离 Electron 与模拟供应商验证待接入补充编辑、撤销、自动收起和重载，三次断线后分别重新计数，十万字符量级的长回复保留公式、表格和代码。高负载时仍可能短暂停顿。
- [ ] 真实 Electron 中复现“模型最终失败 → 编辑重发 → 新消息发送”并核对无重复消息、无自动重放、附件保留。
- [ ] 对已有 1.4.00 legacy 记录和含真实未知副作用的负例执行桌面恢复故障注入。
- [ ] 四主题日夜布局、文件预览、工作流事件、连接预览和长对话渲染无溢出或异常。
- [ ] 长对话、大仓库、多 SubAgent 和常驻背景记录帧间隔、长任务响应、内存、启动与自然退出；不以调度目标代替测量结果。
- [ ] 干净安装、覆盖升级、卸载、签名、真实供应商与线上更新不在本源码候选范围内，发布前另行验收。

---

Scope: **1.4.01 release preparation**. The table above identifies the existing unsigned installer, the required update ZIP and the optional connector. No upload or publication was performed. Push the matching source commit before creating the tag. Publish only after installation checks, mark the release as latest and stable, then verify the GitHub-supplied ZIP digest and update discovery.

## Failed-conversation recovery

- [x] Only exact `model_retry` receipts and a complete same-ID file-tool “preparation → explicitly discarded” sequence without durable call/dispatch evidence are excluded; malformed or orphan activity remains blocking.
- [x] Genuinely orphaned real tools still enter `needs_reconciliation`; the security rule is not weakened globally.
- [x] After failure, integration covers retrying the original, a second failure followed by edit-and-resend, and a subsequent fresh message.
- [x] A legacy 1.4.00 record auto-recovers only when Runtime is terminal `failed`, the blocker lists only allow-listed internal retry/partial-file activity names, and durable effects pass revalidation; the passing case closes and reopens its database.
- [x] The same legacy blocker remains blocking when a real tool effect is unresolved; matching error text alone never authorizes recovery.
- [x] Recovery retains body and attachments, does not replay a message, and does not convert failure into success.
- [x] Observer, Runtime Governance and legacy-recovery tests ran; exact results are in the [validation record](VALIDATION_1.4.01.md).

## Startup first-paint recovery

- [x] The startup layer stays above the main window until native visibility and two committed renderer frames are both confirmed.
- [x] The four-second fallback only requests a show behind the splash and does not release the first-paint gate.
- [x] The eight-second presentation bound records a diagnostic and requests a safe show without exposing an unpainted main window.
- [x] A document reload or renderer restart clears the previous paint acknowledgement and requires a fresh report.
- [x] Each startup data task has a 30-second bound; timeout produces a retryable error and clears its timer.
- [x] Non-critical Magpie synchronization and workspace Agent discovery move after first paint instead of blocking it.
- [x] Five startup-presentation, reveal-coordination, startup-task, renderer-paint and preload test files pass 64/64; the current full TypeScript check passes.
- [ ] Reproduce the “1.4.00 first-install black screen” scenario through a naturally built `run-experimental.cmd` app and verify splash, first frame and main-window ordering; source tests do not replace real Electron acceptance.

## Identity and delivery boundary

- [x] Root/desktop packages, `APP_VERSION`, ACP fallback identity, experimental launcher, packaging entry and Magpie source report 1.4.01.
- [x] The policy revision remains `2026-11-04.3`, and the database target remains schema 13.
- [x] Historical 1.4.00 installer, update ZIP, Magpie ZIP, SQL, hashes and screenshots remain unchanged.
- [x] The 1.4.01 local trial installer, update ZIP and standalone Magpie ZIP are generated; no release SQL is generated or executed.
- [x] No GitHub Release is uploaded, no Supabase SQL is executed, and no 1.4.01 release record is created.
- [x] README identifies the source candidate, preserves historical 1.4.00 artifacts, and keeps policy revision separate from package version.

## Focused quality gates

- [x] Version identity audit and version gate tests pass against 1.4.01 (29/29).
- [x] Five focused failure-recovery/settlement test files pass (81/81), including partial `write_file` streaming followed by exhausted retries and all three follow-up send paths.
- [x] Five focused startup first-paint tests pass 64/64, and `pnpm typecheck` passes.
- [x] Affected source passes Biome; current changes pass `git diff --check`.
- [x] After documentation status was synchronized, `package-win.cmd` completed a local-trial production build; the 13,895-resource preflight passed. The independent ZIP, sidecars, Magpie source and embedded-document audit are recorded in the validation and handoff records.
- [x] December 19 desktop Vitest: 511 files, 6,893 passed, 19 environment-dependent skips, no failures. Typecheck, lint and 45 version and packaging checks passed.

## Desktop and performance

- [x] Isolated Electron tests with a simulated provider covered editing, withdrawing and clearing pending instructions, three separate reconnections and a 100k-character mixed-format reply after reload. Short pauses under load remain possible.
- [ ] Real Electron reproduces terminal model failure → edit/resend → new send and verifies no duplicate message, no automatic replay and retained attachments.
- [ ] Desktop fault injection covers the legacy 1.4.00 record and a negative case with unresolved real effects.
- [ ] Four-theme day/night layouts, file preview, workflow events, link preview and long history show no overflow or rendering failure.
- [ ] Long history, large repositories, concurrent SubAgents and persistent backgrounds record frame intervals, long-task response, memory, startup and natural exit; scheduling targets are not measurements.
- [ ] Clean install, in-place upgrade, uninstall, signing, paid providers and online update are outside this source-candidate claim and remain release checks.
