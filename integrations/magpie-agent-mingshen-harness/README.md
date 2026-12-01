# MingshenHarness 的 Magpie 连接插件

这个本地 Agent 插件让 Magpie 在启用连接后向 MingshenHarness 提供本机网关地址、网关访问密钥和模型列表。它不改变其他应用的配置。插件使用 Magpie 的 Agent 插件接口，无需安装 Node.js 依赖。

1. 启动 Magpie，在 Plugins 页面选择本插件目录安装；也可执行 `magpie plugin add "<插件目录绝对路径>"`，将尖括号和其中的文字替换为实际目录。MingshenHarness 安装包中的目录位于 `<Mingshen Harness 安装目录>\resources\magpie-agent-mingshen-harness`。
2. 在 Magpie 的 Agents 页面启用 **Mingshen Harness** 连接；也可执行 `magpie agents` 检查列表，再执行 `magpie mingshen-harness provider magpie` 打开连接。确认本机网关正在运行，并已配置可用的上游供应商和模型。
3. 在 MingshenHarness 的首次供应商配置页或“设置 → 供应商与模型 → 导入本地模型”勾选 Magpie，扫描后选择需要的模型并导入。若清单没有模型，先检查 Magpie 的模型配置。
4. Magpie 模型变化后，可返回 MingshenHarness 重新扫描和选择导入。在 Magpie 关闭连接，或执行 `magpie mingshen-harness default` 恢复连接前的配置；已导入的供应商和模型不会自动删除。

Magpie 生成的 `~/.mingshen-harness/magpie.json` 包含网关密钥，请保护该文件，不要提交或分享。MingshenHarness 仅接受本机 HTTP 回环网关；模型列表或能力信息由 Magpie 提供，来源缺少的能力不会自动认定。插件不会自动修改或删除 MingshenHarness 中已导入的供应商和模型。

部分 Magpie 版本不声明模型是否支持工具调用，导入时这项会保持关闭并显示提示。请根据模型实际能力，在 MingshenHarness 的供应商设置中编辑对应模型，按需勾选“支持工具调用”和“支持并行工具调用”。

命令行安装、Agent 列表及连接启停已在隔离用户目录中的 Magpie 0.1.4971 验证；页面操作和真实账号的模型网络请求仍需按实际环境核对。扫描成功不代表网关、上游服务及模型已完成连通验证。
