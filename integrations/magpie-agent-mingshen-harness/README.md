# MingshenHarness 的 Magpie 连接插件

插件标记：**1.3.8_2**（包版本 `1.3.8-2`，保持标准 SemVer）；随 Mingshen Harness **1.3.81** 附带，与主程序分别管理版本。

这个本地 Agent 插件让 Magpie 在启用连接后向 MingshenHarness 提供本机网关地址、网关访问密钥和模型列表。它不改变其他应用的配置。插件使用 Magpie 的 Agent 插件接口，无需安装 Node.js 依赖。

1. 启动 Magpie，在 Plugins 页面选择本插件目录安装；也可执行 `magpie plugin add "<插件目录绝对路径>"`，将尖括号和其中的文字替换为实际目录。MingshenHarness 安装包中的目录位于 `<Mingshen Harness 安装目录>\resources\magpie-agent-mingshen-harness`。
2. 在 Magpie 的 Agents 页面启用 **Mingshen Harness** 连接；也可执行 `magpie agents` 检查列表，再执行 `magpie mingshen-harness provider magpie` 打开连接。确认本机网关正在运行，并已配置可用的上游供应商和模型。
3. 在 MingshenHarness 的首次供应商配置页或“设置 → 供应商与模型 → 导入本地模型”勾选 Magpie，扫描后选择需要的模型并导入。若清单没有模型，先检查 Magpie 的模型配置。
4. 首次导入之后，在 Magpie 修改上下文窗口，等待其更新连接清单，再完全退出含托盘的 MingshenHarness 并重启，1.3.81 会自动同步所有匹配的已有模型，不需要再次勾选导入。窗口不限于200K，按 Magpie 本次计算的有效值更新，不改模型 ID、会话关联、名称、视觉、工具或思考等级；最大输出仅在超过新窗口时下调，不自动上调。新增模型仍需主动扫描导入。在 Magpie 关闭连接，或执行 `magpie mingshen-harness default` 恢复连接前的配置；已导入的供应商和模型不会自动删除。

## 更新与上下文窗口

用更新后的同一个插件目录重新执行 `magpie plugin add` 即可注册更新，不必先删除插件或供应商。示例为本源码工作区；安装在其他位置时改用实际目录：

```powershell
Set-Location -LiteralPath 'C:\Users\ASUS\Desktop\MingshenHarness'
$magpie = Join-Path $env:LOCALAPPDATA 'Programs\magpie\magpie.com'
& $magpie plugin add (Join-Path (Get-Location).Path 'integrations\magpie-agent-mingshen-harness')
& $magpie agents
& $magpie mingshen-harness provider magpie
```

若 Magpie CLI 已加入 PATH，也可直接使用 `magpie`。若通过独立 ZIP 更新，先解压 `MingshenHarness-Magpie-Agent-1.3.8_2.zip`，将 `plugin add` 的参数改为解压后含 `package.json` 和 `agent.js` 的目录。保留该目录供 Magpie 读取，不要指向 ZIP 本身。

修改 Magpie 全局或 **Mingshen Harness** Agent 的窗口后，Magpie 会随目录变化重新写入连接清单。**完全退出 Harness（包括托盘）并重新启动即可自动沿用最新窗口**，无需重新扫描导入；200K、64K、512K 等只是可选数值的例子，没有固定值。启动时以同网关、协议、鉴权和活动 Key 匹配所有已有模型，供应商改名不影响同步；不新增模型或更改连接、Key 和其他能力。首次导入和新增模型仍须手动选择。Magpie 的统一上限不扩大原本更小的窗口，更具体的单模型覆盖仍由 Magpie 决定。插件直接保留其有效窗口，不根据模型名称恢复原始值。

如果 Magpie 未及时更新连接清单，可执行最后一条连接命令再重启 Harness；也保留在 **设置 → 供应商与模型 → 导入本地模型** 中手动重导刷新。自动同步只读取插件默认的 `~/.mingshen-harness/magpie.json`，不发网络或模型请求。断开、缺少或损坏清单、Key 不匹配、管理策略拒绝时保留原模型设置，异常记入运行日志；自定义离线清单仍通过手动导入处理。

**兼容性：仅更新插件不能修复旧 Harness 安装版的导入与启动行为。** Mingshen Harness **1.3.81** 已包含启动同步和重导修复，请同时更新主程序。旧版可先在模型编辑界面手动填写当前需要的窗口（最大输出不能超过它）；无需删除供应商、模型或历史会话。同步在启动时执行，不是后台实时轮询，也不更改已发出的请求。

Magpie 生成的 `~/.mingshen-harness/magpie.json` 包含网关密钥，请保护该文件，不要提交或分享。MingshenHarness 仅接受本机 HTTP 回环网关；模型列表或能力信息由 Magpie 提供，来源缺少的能力不会自动认定。插件本身不连接或修改 Harness 数据库。

部分 Magpie 版本不声明模型是否支持工具调用，导入时这项会保持关闭并显示提示。请根据模型实际能力，在 MingshenHarness 的供应商设置中编辑对应模型，按需勾选“支持工具调用”和“支持并行工具调用”。

1.3.8_2 已在隔离用户目录中的 Magpie 0.1.5255 验证重复安装、Agent 列表、连接启停、统一 200K 的非空合成模型清单及重连。未操作真实账号或调用付费模型；页面操作和真实账号的模型网络请求仍需按实际环境核对。扫描成功不代表网关、上游服务及模型已完成连通验证。
