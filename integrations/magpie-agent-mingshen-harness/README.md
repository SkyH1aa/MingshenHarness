# MingshenHarness 的 Magpie 连接插件 / Magpie connector for MingshenHarness

插件版本：**1.4.02 本地试用实验候选**。独立 Magpie ZIP 已生成供本地验收，但尚未上传 Release；安装器内副本与独立 ZIP 均为本地试用制品。

Connector version: **1.4.02 local trial experimental candidate**. The standalone Magpie ZIP is available for local evaluation only; no Release asset has been uploaded. Earlier standalone ZIPs and installer copies retain their historical artifact identities.

## 1.4.02 源码候选与历史 1.4.00 插件包 / 1.4.02 source candidate and historical 1.4.00 package

当前 1.4.02 同时提供源码目录和本地试用 ZIP；请直接把本仓库的 `integrations/magpie-agent-mingshen-harness` 目录注册给 Magpie，或使用已生成的 `MingshenHarness-Magpie-Agent-1.4.02.zip` 解压后注册。
该 ZIP 仅供本机实验验收，不代表已发布的稳定版本。
1.4.00 的 `apps/desktop/release-artifacts/MingshenHarness-Magpie-Agent-1.4.00.zip` 与安装器内副本保持原版本、原哈希；
1.3.92 的历史 ZIP 和安装器副本继续属于更早正式发布。

The current 1.4.02 deliverable includes the source directory and a local-trial ZIP.
Register this checkout's `integrations/magpie-agent-mingshen-harness` directory directly,
or extract `MingshenHarness-Magpie-Agent-1.4.02.zip` and register the extracted directory.
The ZIP is for local evaluation only and is not a published stable release. The 1.4.00
standalone ZIP and installer copy keep their original version and hash; the 1.3.92 assets
belong to the preceding stable release.

这个本地 Agent 插件让 Magpie 在启用连接后向 MingshenHarness 提供本机网关地址、网关访问密钥和模型列表。它不改变其他应用的配置。插件使用 Magpie 的 Agent 插件接口，无需安装 Node.js 依赖。

This local Agent connector lets Magpie provide its local gateway address, gateway key and model list to MingshenHarness after the connection is enabled. It does not change other applications' configuration. It uses Magpie's Agent plugin interface and requires no Node.js dependency installation.

1. 启动 Magpie，在 Plugins 页面选择本仓库的插件目录安装；也可执行 `magpie plugin add "<仓库绝对路径>\integrations\magpie-agent-mingshen-harness"`，将尖括号和其中的文字替换为实际仓库路径。

   Start Magpie and install the connector directory from this checkout in the Plugins page. Alternatively, run `magpie plugin add "<CHECKOUT_ROOT>\integrations\magpie-agent-mingshen-harness"`, replacing the angle brackets and their contents with the actual checkout path.

2. 在 Magpie 的 Agents 页面启用 **Mingshen Harness** 连接；也可执行 `magpie agents` 检查列表，再执行 `magpie mingshen-harness provider magpie` 打开连接。确认本机网关正在运行，并已配置可用的上游供应商和模型。

   Enable **Mingshen Harness** from Magpie's Agents page. You can also check the list with `magpie agents`, then enable the connection with `magpie mingshen-harness provider magpie`. Confirm that the local gateway is running and has usable upstream providers and models configured.

3. 在 MingshenHarness 的首次供应商配置页或“设置 → 供应商与模型 → 导入本地模型”勾选 Magpie，扫描后选择需要的模型并导入。若清单没有模型，先检查 Magpie 的模型配置。

   Select Magpie on MingshenHarness's first-run provider setup page or under **Settings → Providers & models → Import local models**. Scan, select the models you need and import them. If the manifest contains no models, check Magpie's model configuration first.

4. 首次导入之后，在 Magpie 修改上下文窗口，等待其更新连接清单，再完全退出含托盘的 MingshenHarness 并重启，应用会自动同步所有匹配的已有模型，不需要再次勾选导入。窗口不限于200K，按 Magpie 本次计算的有效值更新，不改模型 ID、会话关联、名称、视觉、工具或思考等级；最大输出仅在超过新窗口时下调，不自动上调。新增模型仍需主动扫描导入。在 Magpie 关闭连接，或执行 `magpie mingshen-harness default` 恢复连接前的配置；已导入的供应商和模型不会自动删除。

   After the first import, change the context window in Magpie and wait for its connection manifest to update. Fully exit MingshenHarness, including the tray, then restart it. The app synchronizes all matching existing models without another import selection. The window is not fixed at 200K: it follows Magpie's current effective value without changing model IDs, conversation associations, names, vision support, tool support or reasoning levels. Maximum output is reduced only if it exceeds the new window and is never automatically raised. New models still require an explicit scan and import. Disable the connection in Magpie or run `magpie mingshen-harness default` to restore the pre-connection configuration; already imported providers and models are not automatically deleted.

以下命令使用当前源码目录，并假定 Magpie CLI 已加入 PATH。**必须将 `<CHECKOUT_ROOT>` 连同尖括号替换为实际仓库绝对路径**；最终目录应直接包含 `package.json` 和 `agent.js`，不能指向 ZIP。用同一源码目录再次执行注册即可更新，不必先删除插件或供应商。

The commands below use the current source directory and assume that the Magpie CLI is on PATH. **Replace `<CHECKOUT_ROOT>`, including the angle brackets, with the actual checkout path.** The final directory must directly contain `package.json` and `agent.js`; do not point to a ZIP. Run registration again against the same source directory to update it, without first deleting the connector or provider.

```powershell
$pluginDirectory = '<CHECKOUT_ROOT>\integrations\magpie-agent-mingshen-harness'
magpie plugin add $pluginDirectory
magpie agents
magpie mingshen-harness provider magpie
```

若 Magpie CLI 未加入 PATH，请通过自己实际安装位置中的 CLI 执行相同命令，不要照抄其他机器的路径。保留该源码目录供 Magpie 读取；只有后续正式打包时才另附同版 ZIP。

If the Magpie CLI is not on PATH, invoke it from its actual installation location. Keep this source directory available for Magpie. A matching ZIP is added only during a later formal packaging flow.

从源码工作区制作独立插件包时，先安装仓库依赖，再运行 `node scripts/create-magpie-plugin-zip.cjs`。脚本核验版本与 ZIP 成员，输出到 `apps/desktop/release-artifacts/`；如果同名文件内容不同，会保留已有文件并要求先处理，而不会静默覆盖。

To recreate the standalone connector package from the source workspace, install the repository dependencies, then run `node scripts/create-magpie-plugin-zip.cjs`. The script validates versions and ZIP members and writes to `apps/desktop/release-artifacts/`. If a same-named file has different contents, it preserves the existing file and requires explicit handling rather than silently overwriting it. Local packaging does not mean the GitHub Release asset has been uploaded.

## 历史正式版与安装器内副本 / Historical stable release and bundled copy

1.4.00 的独立 ZIP、哈希及安装器 `resources\magpie-agent-mingshen-harness` 副本属于历史本地发布制品；
1.3.92 的文件属于更早正式发布。验收历史版本时，请按对应版本的发布文档核对文件名与哈希；
不要把历史 ZIP 或安装器内副本描述为 1.4.02，也不要用它们替代当前源码试用的验收结果。

The 1.4.00 standalone ZIP, hash and installer
`resources\magpie-agent-mingshen-harness` copy are historical local release artifacts;
the 1.3.92 files belong to an earlier stable release. When validating a historical
version, verify its filename and hash against that version's release documentation.
Do not describe any historical ZIP or installer copy as 1.4.02, and do not use it as
evidence for the current source trial.

## 更新与上下文窗口 / Updates and context windows

修改 Magpie 全局或 **Mingshen Harness** Agent 的窗口后，Magpie 会随目录变化重新写入连接清单。**完全退出 Harness（包括托盘）并重新启动即可自动沿用最新窗口**，无需重新扫描导入；200K、64K、512K 等只是可选数值的例子，没有固定值。启动时以同网关、协议、鉴权和活动 Key 匹配所有已有模型，供应商改名不影响同步；不新增模型或更改连接、Key 和其他能力。首次导入和新增模型仍须手动选择。Magpie 的统一上限不扩大原本更小的窗口，更具体的单模型覆盖仍由 Magpie 决定。插件直接保留其有效窗口，不根据模型名称恢复原始值。

After changing Magpie's global window or its **Mingshen Harness** Agent window, Magpie rewrites the connection manifest when its catalog changes. **Fully exit Harness, including the tray, then restart it to adopt the latest window automatically**, without rescanning or reimporting. Values such as 200K, 64K and 512K are examples, not fixed limits. Startup matches all existing models by gateway, protocol, authentication and active key; renaming a provider does not affect synchronization. It does not add models or change connections, keys or other capabilities. First-time imports and newly added models still require manual selection. Magpie's global cap does not enlarge an already smaller window, and Magpie still determines more-specific per-model overrides. The connector preserves that effective value instead of restoring a value inferred from the model name.

如果 Magpie 未及时更新连接清单，可执行最后一条连接命令再重启 Harness；也保留在 **设置 → 供应商与模型 → 导入本地模型** 中手动重导刷新。自动同步只读取插件默认的 `~/.mingshen-harness/magpie.json`，不发网络或模型请求。断开、缺少或损坏清单、Key 不匹配、管理策略拒绝时保留原模型设置，异常记入运行日志；自定义离线清单仍通过手动导入处理。

If Magpie has not updated the manifest, run the final connection command again before restarting Harness. Manual reimport under **Settings → Providers & models → Import local models** remains available. Automatic synchronization only reads the connector's default `~/.mingshen-harness/magpie.json`; it makes no network or model requests. A disconnected, missing or invalid manifest, a key mismatch or a management-policy denial leaves existing model settings unchanged, with errors recorded in the runtime log. Custom offline manifests still use manual import.

**兼容性：仅更新插件不能修复旧 Harness 安装版的导入与启动行为。** Mingshen Harness **1.3.81** 已包含启动同步和重导修复，请同时更新主程序。旧版可先在模型编辑界面手动填写当前需要的窗口（最大输出不能超过它）；无需删除供应商、模型或历史会话。同步在启动时执行，不是后台实时轮询，也不更改已发出的请求。

**Compatibility: updating only the connector cannot fix import or startup behavior in an older Harness installation.** Mingshen Harness **1.3.81** introduced the startup-sync and reimport fixes, so update the app as well. On an older version, you can temporarily enter the desired window in the model editor, keeping maximum output within that window; there is no need to delete providers, models or conversation history. Synchronization runs at startup, not through continuous background polling, and does not change requests already sent.

Magpie 生成的 `~/.mingshen-harness/magpie.json` 包含网关密钥，请保护该文件，不要提交或分享。MingshenHarness 仅接受本机 HTTP 回环网关；模型列表或能力信息由 Magpie 提供，来源缺少的能力不会自动认定。插件本身不连接或修改 Harness 数据库。

Magpie's `~/.mingshen-harness/magpie.json` contains the gateway key. Protect it and do not commit or share it. MingshenHarness only accepts a local HTTP loopback gateway. Magpie supplies model lists and capabilities; missing capability information is not assumed. The connector itself does not connect to or modify the Harness database.

部分 Magpie 版本不声明模型是否支持工具调用，导入时这项会保持关闭并显示提示。请根据模型实际能力，在 MingshenHarness 的供应商设置中编辑对应模型，按需勾选“支持工具调用”和“支持并行工具调用”。

Some Magpie versions do not declare tool-call support. Import leaves that capability disabled and displays a notice. Check the model's actual capabilities, then edit it in MingshenHarness's provider settings and enable tool calls or parallel tool calls where supported.

**历史验证。** 1.3.91 在隔离配置下执行11条真实 Magpie CLI 命令，全部退出0，覆盖重复注册、连接、断开，以及统一窗口200,000→64,000→512,000的变化。未操作真实账号或调用付费模型；Magpie GUI 和真实供应商网络请求仍未验收。扫描成功不代表上游模型已经完成连通验证。此处保留历史结果，不将其作为 1.4.00 或 1.4.02 重新执行 CLI 的证明；本轮仅同步源码身份，连接协议和窗口处理逻辑不变。

**Historical validation.** Version 1.3.91 passed 11 real Magpie CLI commands using isolated configuration, including repeated registration, connection/disconnection and global-window changes from 200,000 to 64,000 to 512,000 tokens. No real account or paid model was used. Magpie GUI and real-provider network requests remain unverified; a successful scan is not proof of upstream connectivity. These results do not establish a CLI run for 1.4.00 or 1.4.02. This round synchronizes source identity without changing the connection protocol or context-window logic.
