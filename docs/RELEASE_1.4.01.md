# Mingshen Harness 1.4.01

任务运行中，刚补充的要求写错了？只要还没发给模型，现在就能直接修改或撤销，不必停止任务。1.4.01 还修复了报错后无法续聊、重连次数没有重置，以及长回复丢失公式和排版的问题。

## 运行中的补充可以修改和撤销

- 主窗口和快捷 Chat 都支持编辑或撤销仍在等待接入的手动补充。修改不会改变原来的顺序，已经接入的内容保持只读。
- 本轮结束后，输入区的“已接入”提示自动收起。重新打开会话，仍能在历史里看到实际发送的内容。
- 任务中断时，未送出的文字会标为“未应用”，可以复制，不会自动发到下一轮。

## 会话恢复与重连

- 修复部分任务报错或停止后，对话仍显示占用、计划步骤无法继续的问题。可以在原会话重试、编辑重发或发送新消息。恢复时保留原文和附件，不自动重放操作。
- 模型重新返回内容后，“正在重连”提示及时结束。输出有新进展时重置连续失败次数，避免下一次断线沿用旧计数。
- 改进任务启动失败、排队发送和取消请求时的处理，减少会话卡在运行状态或重复发送的情况。

## 长对话与日常体验

- **长回复**：分段渲染 Markdown、LaTeX 公式、代码块和表格，减少长文生成时的重复排版，修复回复过长后整篇退回纯文本的问题。
- **上下文与缓存**：优先按供应商返回的实际用量校准上下文占比，减少过早压缩。多轮对话尽量保持提示词前缀稳定，降低动态内容对缓存复用的影响。实际命中率取决于模型和供应商。
- **启动与弹窗**：优化安装后首次启动的窗口显示顺序，减少设置、模型选择和审批弹窗打开时的卡顿。
- **项目权限**：主 Agent、子 Agent 和团队成员统一遵循项目的“完全访问”设置，减少重复命令审批。机器强制策略和插件独立确认仍然生效。
- **工作流与生图站**：没有行数统计的文件不再误显示 `+0 -0`，已知大小时改为显示文件大小。修复四种主题下图片选框偏移、恢复提示词等按钮被遮挡的问题。

## 下载与升级

- **Windows 10/11 x64 用户**：手动安装请下载 `MingshenHarness-1.4.01-x64.exe`。
- **应用内更新**：`MingshenHarness-1.4.01-x64.zip` 是更新包，包含同一个安装器，不是便携版。
- **Magpie 用户**：按需下载配套连接插件 `MingshenHarness-Magpie-Agent-1.4.01.zip`。

升级前请保存工作、备份本地数据，并完全退出应用（含系统托盘）。已安装早期 1.4.01 内测包的用户请手动下载安装器覆盖升级，同版本不会重复推送。安装器未签名，请从本项目的 GitHub Releases 页面下载。

---

## English

Mingshen Harness 1.4.01 lets you correct instructions while a task is running and improves recovery after interrupted conversations.

- **Mid-run instructions:** Edit or withdraw a pending manual instruction in the main window or Quick Chat without changing its position. Delivered instructions become read-only. Their live status clears at the end of the run, while the conversation retains the text. Unsent instructions remain available to copy and are not automatically sent in a later run.
- **Recovery:** Fixes cases where a failed or stopped run left a conversation or plan step incorrectly locked. Recovery preserves messages and attachments without replaying operations. Unresolved tool actions still require review.
- **Streaming:** The reconnect notice clears when output resumes. New progress resets consecutive retries; replayed output does not. Startup failures, queued sends and cancellation are handled more reliably.
- **Long replies:** Incremental rendering preserves Markdown, LaTeX, code blocks and tables. Reported provider usage calibrates context estimates to reduce premature compression. A more stable prompt prefix improves opportunities for cache reuse; actual hits depend on the provider.
- **Desktop:** Improves first-launch window handling, dialog responsiveness and project permission consistency across agents. Machine-enforced policies and independent plugin approvals still apply. Workflow entries no longer report misleading zero-line changes, and selection outlines and prompt actions are aligned across all four Image Studio themes.

### Downloads

For Windows 10/11 x64, use the EXE for manual installation. The x64 ZIP contains the same installer for in-app updates, not a portable build. The Magpie connector is optional. Save your work, back up local data and fully exit the app, including the tray, before upgrading. Earlier 1.4.01 test builds require a manual upgrade. The installer is unsigned.

[验证记录 / Validation record](VALIDATION_1.4.01.md) · [发布核对清单 / Release checklist](RELEASE_CHECKLIST_1.4.01.md)
