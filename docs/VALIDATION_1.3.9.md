# Mingshen Harness 1.3.9 界面验证

适用于 Windows x64。简约和光轨各提供日间、夜间两套配色。设计规范见仓库根目录的 `DESIGN.md`，源码位于 `apps/desktop/src/renderer/src/v139`。

## 首次启动

自动化测试使用独立临时配置启动真实 Electron，等待主窗口的 `renderer/index.html`，在协议界面勾选确认框，进入使用手册并确认，随后检查主工作区。此前脚本按第一个网页目标连接，可能选中短暂显示的 `startup.html`，主窗口便会一直停在协议页。本次在实验版实际通过了这两个页面。正常安装的首次启动仍由使用者本人确认协议。

## 界面与性能

- `node scripts/interface-style-smoke.mjs` 覆盖实际风格切换、输入草稿、流式显示与重载保护。粘贴富文本后继续编辑，点击“格式预览”才切换显示。
- `node scripts/v138-selection-workflow-smoke.mjs` 检查划词、侧聊、输入框可达性及窗口溢出。运行光带的宽度和位移以标题栏为界。
- `node scripts/v138-history-performance-smoke.mjs` 使用临时数据库和长会话检查窗口化加载。性能数据取决于机器、并发负载、数据和显示设置。
- `node scripts/orbit-workbench-smoke.mjs` 与 `node scripts/v138-sidebar-smoke.mjs` 检查工作区导航、侧栏和任务计划。光轨的任务视图在检查器中打开。

## 打包与更新

`pnpm typecheck`、`pnpm lint` 与 `package-win.cmd --check` 已通过。资源预检覆盖 13,893 项，打包路径、Windows 复制回退和 ASAR 提示词校验的 14 项专项检查已通过。本版正式构建、图形回归和产物校验的最终结果见仓库 `AGENT.md` 第 118 节。

版本比较器按数字分段判断更新。1.3.8 可检测到已发布的 1.3.9；对于已经安装 1.3.81 的用户，1.3.9 的末段 `9` 小于 `81`，自动更新不会提示。安装器运行、覆盖安装、卸载和真实供应商请求属于独立验收场景。
