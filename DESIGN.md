---
name: Mingshen Harness
version: 1.4.02
system: Lattice Signal
description: Paper-and-ink Simple, reflective Orbit, pure white/black Liangyi and solid pink/violet Meizi workbenches.
colors:
  simple-night-ground: "#111113"
  simple-night-deck: "#18181A"
  simple-night-float: "#222224"
  simple-night-raised: "#222224"
  simple-night-line: "#303032"
  simple-night-text: "#F3F2EF"
  simple-night-muted: "#B6B5B1"
  simple-night-signal: "#E7E6E2"
  simple-night-signal-2: "#B6B5B1"
  simple-night-focus: "#8DB9EE"
  simple-night-action: "#EF6A5A"
  simple-day-ground: "#F8F8F5"
  simple-day-deck: "#FDFDFB"
  simple-day-float: "#FFFFFF"
  simple-day-line: "#DDDDD7"
  simple-day-text: "#20201E"
  simple-day-muted: "#5F5F5A"
  simple-day-signal: "#252523"
  simple-day-signal-2: "#5F5F5A"
  simple-day-focus: "#245C9E"
  simple-day-action: "#C8452F"
  orbit-night-ground: "#101115"
  orbit-night-deck: "#181921"
  orbit-night-float: "#22232F"
  orbit-night-pane: "#181921"
  orbit-night-line: "#373944"
  orbit-night-text: "#F5F4F8"
  orbit-night-muted: "#BDC0CD"
  orbit-night-signal: "#4DDBE8"
  orbit-night-signal-2: "#A18BFF"
  orbit-day-ground: "#F5F3F1"
  orbit-day-deck: "#FFFDFC"
  orbit-day-float: "#FFFFFF"
  orbit-day-line: "#DAD3CE"
  orbit-day-text: "#2C211E"
  orbit-day-muted: "#685A54"
  orbit-day-signal: "#C34525"
  orbit-day-signal-2: "#E18632"
  liangyi-night-ground: "#000000"
  liangyi-night-deck: "#080808"
  liangyi-night-text: "#F5F5F5"
  liangyi-night-signal: "#F0F0F0"
  liangyi-day-ground: "#FFFFFF"
  liangyi-day-deck: "#FFFFFF"
  liangyi-day-text: "#111111"
  liangyi-day-signal: "#151515"
  meizi-night-ground: "#100619"
  meizi-night-deck: "#170D21"
  meizi-night-text: "#F8EFFF"
  meizi-night-signal: "#D3A0FF"
  meizi-day-ground: "#FFF1F7"
  meizi-day-deck: "#FFF6FA"
  meizi-day-text: "#381326"
  meizi-day-signal: "#A32768"
radius:
  sm: 4px
  md: 6px
  lg: 8px
  pill: 999px
motion:
  ease-out: cubic-bezier(0.16, 1, 0.3, 1)
  ease-standard: cubic-bezier(0.2, 0, 0, 1)
  fast: 120ms
  base: 200ms
  slow: 320ms
  reveal: 520ms
typography:
  ui: '"Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", system-ui'
  display: '"Segoe UI Variable Display", "Segoe UI", "Microsoft YaHei UI"'
  mono: '"Cascadia Code", "Cascadia Mono", "JetBrains Mono", Consolas'
source: apps/desktop/src/renderer/src/v139/tokens.css
palette-overrides:
  - apps/desktop/src/renderer/src/v139/simple-material.css
  - apps/desktop/src/renderer/src/v139/orbit-material.css
  - apps/desktop/src/renderer/src/v139/solid-themes.css
---

# Mingshen Harness 设计规则 1.4.01 源码实验候选 · Lattice Signal

本文件是 1.3.9 起唯一有效的界面规则。1.3.8 及以前的 "Quiet Orbit" 规则完整保留在
[docs/design-history/DESIGN-1.3.8.md](docs/design-history/DESIGN-1.3.8.md)，只作历史参考，
与本文冲突时以本文为准。基础令牌在
[`tokens.css`](apps/desktop/src/renderer/src/v139/tokens.css)，当前全工作台色板与材质由最后加载的
[`simple-material.css`](apps/desktop/src/renderer/src/v139/simple-material.css)、
[`orbit-material.css`](apps/desktop/src/renderer/src/v139/orbit-material.css) 与
[`solid-themes.css`](apps/desktop/src/renderer/src/v139/solid-themes.css) 按风格覆盖；文件头色值对应正常显示偏好下的有效色板，
不代表强制颜色等降级模式。
功能层在同目录的 `shell.css`、`chat.css`、`sidebar.css`、`overlays.css`、`studio.css`，
工作台首页的结构和简约／光轨材质在 [`components/WorkspaceHome.tsx`](apps/desktop/src/renderer/src/components/WorkspaceHome.tsx)、
`workspace-home.css`、`folio.css`、`home-spectrum.css` 与 `prismatic-glass.css`，运行时效果在
[`lib/v139-effects.ts`](apps/desktop/src/renderer/src/lib/v139-effects.ts) 和
[`lib/prism-pointer.ts`](apps/desktop/src/renderer/src/lib/prism-pointer.ts)。实际适配的流线与标题源码分别在
[`lib/orbit-background-scenes.ts`](apps/desktop/src/renderer/src/lib/orbit-background-scenes.ts)、
[`components/WorkbenchField.tsx`](apps/desktop/src/renderer/src/components/WorkbenchField.tsx)、
[`lib/orbit-backdrop-lifecycle.ts`](apps/desktop/src/renderer/src/lib/orbit-backdrop-lifecycle.ts)、
[`lib/workbench-pattern.ts`](apps/desktop/src/renderer/src/lib/workbench-pattern.ts)、
[`lib/home-typewriter.ts`](apps/desktop/src/renderer/src/lib/home-typewriter.ts) 和
[`home-title.css`](apps/desktop/src/renderer/src/v139/home-title.css)，固定上游版本与许可见
[第三方声明](THIRD_PARTY_NOTICES.md)。
真实输入控件与短反馈在 `ComposerControls.tsx`、`ComposerPromptEffects.tsx` 及各自CSS／helper，
首页动作增强在 `OrbitActionEffects.tsx`、`lib/orbit-action-glass.ts` 和 `orbit-actions.css`；
文件树保留 `WorkspacePanel.tsx`、`ReviewFileTree.tsx` 的实际数据合同。
纯色主题的实际按钮与思考菜单在 `SolidActionButton.tsx`、`SolidReasoningMenu.tsx`，
单一指针聚光在 `lib/solid-theme-effects.ts`；不挂载简约或光轨的背景控制器。
团队编辑在 `AgentTeamControls.tsx`／`AgentTeamEditor.tsx`，全局调度使用 `TaskSchedulerPanel.tsx`、
`TaskSchedulerVisuals.tsx` 和 `lib/task-scheduler.ts`，均与对话正文订阅分离。

## 1. 北极星

**"清晰的工作面，让信号只在需要时亮起。"**

Mingshen Harness 是一台给长时间智能体工作用的仪器。窗口以中性色建立深度：工具轨和
项目导航安放在安静的边缘，对话阅读面与检查器各有清晰边界，浮层和输入区再向前一层。
水青色原子保留产品识别；焦点、选中、运行和待决策信号使用各风格的有效令牌和语义色。
纸墨或蓝紫材质建立工作台层次，短暂的动作反馈帮助用户理解变化，阅读时让内容成为视觉中心。

三条判断标准，冲突时按顺序取舍：

1. **状态可读**：用户一眼看出 Agent 是空闲、运行、等待审批或回答，以及完成、失败、
   策略阻止或中断。
2. **长时流畅**：控制长会话、导入历史和持续运行期间的界面开销，并以实际设备测试衡量表现。
3. **质感**：层次、光边、节奏、字体细节，让它像一件精心调校的工具。

## 2. 四个风格，八套色板

| 风格 | 内部值 | 性格 | 信号色（夜 / 日） |
|---|---|---|---|
| 简约 | `simple`（默认） | 不透明纸墨层次、细规则、局部衬线标题，朱红用于破坏性操作和错误 | `#E7E6E2` / `#252523` |
| 光轨 | `orbit` | 夜间石墨底配青紫反光，日间浅底配朱红橙，工作台卡片采用金属反射面 | `#4DDBE8` / `#C34525` |
| 两仪 | `liangyi` | 日间纯白、夜间纯黑，无图片或动态背景；细线区分表面 | `#F0F0F0` / `#151515` |
| 魅紫 | `meizi` | 日间浅粉、夜间深暗紫配荧光紫信号，无图片或动态背景 | `#D3A0FF` / `#A32768` |

**全工作台材质已接入源码。** 四种风格的日间／夜间材质覆盖标题栏、工具轨、侧栏、任务与审查工具栏、
创作、生图、设置、菜单及浮层。正文、Diff 和审批区保持实色、边界与状态可读，不加入装饰光效。
光轨顶部 Dock 合并 Agent 和工作面入口。应用外壳独立挂载一套常驻 2D 背景，按会话键选取 Web Threads、Ghost Fibers 或 Aero Shards，另叠加粒子；无会话时使用工作台键。Dashboard 使用专属 Desk Computer 插画。用量报表标明单位、时间范围和旧数据覆盖情况。
两仪与魅紫不挂载 Cubes、OrbitBackdrop、粒子、视频文字、独立3D或空生图五场景；Dashboard不显示Desk Computer。
空首页仅标题使用有界DOM／CSS字效，背景仍为纯色。用户素材、代码、图表与文件预览仍按实际数据显示，
不把业务图片视作装饰背景。

- 每套色板都完整覆盖旧令牌（`--bg`、`--surface`、`--surface-raised`、`--line`、`--text`、
  `--muted`、`--brand`、`--primary` 等），旧组件无需改代码即可换肤。
- 通用组件使用 `--v9-*` 令牌；全局材质使用 `--simple-*` 与 `--om-*`。首页专用的
  `--folio-*`、`--glass-*` 和 `--lens-*` 只在
  `data-workspace-home="true"` 作用域内定义材质，不把局部色值带入历史消息和其他面板。纯色主题单独覆盖这些表面，
  使用有效 `--bg`／`--surface`／`--surface-raised`，不继承玻璃壁纸或毛玻璃。
- 信号色优先用于焦点、选择和活动状态；控制大面积使用，确保长时间阅读舒适。
- 第二信号 `--v9-signal-2` 用于次要状态与材质渐变，光轨的静态蓝紫叠层和局部反光不编码运行
  或权限状态。简约的主信号为纸墨明度，键盘焦点使用独立的 `--focus`。
- 简约的朱红（`--accent`）用于破坏性操作和需要用户注意的错误；纯色主题保留明确的危险文字、图标与状态，
  不把品牌强调色本身等同于错误。

## 3. 深度：Ground / Deck / Float

界面只有三层，任何元素都必须明确属于其中一层：

| 层 | 令牌 | 用途 | 阴影 |
|---|---|---|---|
| Ground 地面 | `--v9-ground` | 窗口底色、对话视口。光轨可带静态点阵 | 无 |
| Deck 甲板 | `--v9-deck` | 顶栏、侧栏、面板、用户消息气泡 | `--v9-elev-1` |
| Float 浮层 | `--v9-float` | 输入区、弹窗、菜单、命令面板、提示 | `--v9-elev-2` / `--v9-elev-3` |

- 光轨浮层使用顶部内光边与柔和投影；简约 chrome 为不透明纸墨层次，弹窗等浮层可保留单层柔和投影，
  首页 folio 纸面保持无阴影。光轨首页的棱镜边缘按下述材质规则单独处理。
- 边线用 `--v9-edge`，强调边用 `--v9-edge-strong`。不使用 2px 以上的实线边框。
- 圆角统一为 4 / 6 / 8px，胶囊形 999px 只用于指示器、分段控件、滚动条和状态点。

## 4. 点阵与光

- **点阵（Lattice）**：光轨对话视口保留低对比度的22px静态刻度与有界粒子，画布使用更疏的网格；
  简约以第5节的中性灰阶Cubes替换先前FlickeringGrid，不在正文中心铺重背景。历史消息行不做视差或背景动画；
  光轨背景在应用外壳独立绘制，不加入消息行、虚拟列表或正文订阅。空首页另有短暂三维入场，
  与常驻 2D 层分开。大面积工作面以明度差区分，不靠一层统一的绿色底。
- **光边**：选中行、激活标签、聚焦输入用 1px 信号色内阴影或下划线表达，不用整块高亮。
- **聚光（Spotlight）**：既有表面使用 `data-v9-spot`，空首页光轨材质使用 `data-prism-glass`，
  新的工作台控件仅接入真实 `button[data-prism-shell]`。它们通过委托监听和 rAF 节流更新命中元素，
  不给每个会话行注册监听器；旧侧栏行排除聚光。运行、禁用、隐藏、inert 与偏好门按各控制器
  的作用域过滤。Quick Chat 加载共享色板和材质 CSS，但不注册两种指针控制器。
- 标题栏使用实色材质。卡片的反射由局部 DOM/CSS 呈现。正文、Diff 代码行和审批使用不透明阅读面。减少透明度或提高对比度时采用实色，强制颜色使用系统色。
- 两仪／魅紫的 Spotlight 仅作用于首页动作、模板、生图素材、外观选项和团队成员卡等明确表面。
  `mountSolidThemeEffects`共用一组委托指针监听，每次指针移动至多安排一个显示帧，只更新当前命中卡片，
  不保持空闲循环，不为历史消息行单独注册监听。禁用、inert、隐藏、粗指针与各系统回退不显示聚光。

## 5. 动效：反馈与受控流动

动效分六类。局部反馈与常驻背景使用独立生命周期，均须有明确的关闭入口：

| 类别 | 例子 | 时长 | 规则 |
|---|---|---|---|
| 反馈 | 悬停、按下、切换 | `--v9-fast` 120ms | 只改颜色、透明度、`transform` |
| 进入 | 弹窗、菜单、提示 | `--v9-base` 200ms | `scale(.98)` + 透明度，`--v9-ease-out` |
| 状态 | 运行光束、状态呼吸 | 局部、有限 | 仅实际运行状态可循环，状态结束立即停 |
| 揭示 | 日夜主题圆形展开 | `--v9-reveal` 520ms | 从点击位置展开，基于 View Transitions |
| 空闲环境 | 标题颜色、独立原子 3D | 空闲且可见时，按各自预算 | 仅下述明确范围，保留运行、交互及偏好门 |
| 常驻 2D | 光轨三场景及粒子、简约 Cubes | 壳层独立持有，共用显示帧时钟 | 输入、滚动和历史不冻结；按各自电源与显示偏好降档或静止 |

硬性规则：

- 通用 CSS 动效只使用 `transform`、`opacity` 和已注册的 `@property --v9-angle`。不动画宽高、
  边距、`top/left`、`box-shadow` 尺寸或 `filter`。首页标题实际适配的 GradientText 文字层为
  `background-position` 的明确例外，独立产品名Radiant轻扫和按钮GlowBorder短反馈亦如此；命令匹配
  TextHighlight仅允许180ms的背景展开。模式名字母Flip和工作站标题BlurReveal的一次短入场允许
  有界文字模糊。首页Tech／Blur／Stroke／Particle为下述有明确上限与停止点的局部文字例外，
  不将逐字模糊或Canvas粒子引入正文。有界Canvas2D三场景、Cubes和三维入场分别遵循各自预算和停机规则。
- **虚拟列表的行不做入场动画**。对话行在滚动时会重新挂载，入场动画会在滚动时反复播放。
  只有正在流式输出的消息可以有 `transform` 动画，且透明度始终为 1。
- 局部 CSS 动画、文字、指针反光与独立 3D 遵循设置、系统偏好和可见性门，
  不得以 `!important` 绕过各控制器。壳层常驻 2D 不订阅输入、滚动或历史暂停，但简约与光轨的
  偏好规则不同：光轨系统受限或隐藏时降档，只有显式 `data-motion=off` 或
  `data-orbit-background=static` 停循环；简约减少动效或隐藏时降档，减少透明度、
  高对比、强制颜色与关闭动效时静止。不把常驻背景规则传播到消息、局部反馈或审批。
- 关闭动效后 `document.getAnimations()` 中运行的动画数量必须为 0；另检查 Canvas 帧回调与绘制计数，
  不用 Web Animations 的零计数冒充 Canvas 已停。
- `orbit-status-breathe` 关键帧名称由回归测试锁定，不改名。
- **纯色主题局部反馈。** 两仪／魅紫不启动背景动效，标题按下文单独进行有限字效轮换。`SolidActionButton`在真实按钮上适配
  Inspira Interactive Hover 的标签／箭头替换和 Cult Organic Button 的分体轮廓；
  `SolidReasoningMenu`适配Animata菜单的箭头与标签位移。只有hover、focus或显式展开产生有限反馈，
  不添加持续闪烁、自动漂移或虚构思考档位。关闭／减少动效、减少透明度、高对比与强制颜色使用静态有效控件。
- React Bits 的 **SpotlightCard** 指针局部聚光和 **GlareHover** 方向光扫，经 revision
  `c83b5e7e026f003af33ff9ebc3d93afb5c86ad22` 核对后由本项目独立实现：光轨空首页的
  prismatic glass 及工作台明确标记的真实按钮只在命中元素上显示局部光；按钮反光没有自动循环，
  既有起始动作光扫只做 `transform`。输入区另有
  一次性的 StarBorder 风格运行确认（760ms），与指针反光分开；这些反光不持续空转。
  上述效果使用本项目的本地 TypeScript/CSS，不导入上游 React 组件。简约使用普通悬停
  反馈。来源、`LICENSE.md`（MIT + Commons Clause）和“未复制上游 bundle/AGPL 代码”的
  边界见[第三方声明](THIRD_PARTY_NOTICES.md)。
- **光轨常驻 2D 三背景。** `WorkbenchField.tsx` 导出的 `OrbitBackdrop` 在 App 外壳独立挂载一次，
  由 `orbit-backdrop-lifecycle.ts` 调度，不走局部 `mountOrbitFlow` 的运行、输入或滚动暂停订阅。
  `orbit-background-scenes.ts` 使用固定 768×432 Canvas2D 绘制 Web Threads、Ghost Fibers 或 Aero Shards；
  窗口保存种子，会话键稳定选择场景，无会话时用工作台键。普通／精简预算目标为 60／30Hz，
  两者都按真实间隔更新相位而非保留静帧，单次运动间隔上限250ms。普通几何为18线程×72线段、
  3扭带×14纤维×48线段或84碎片；精简为9线程×48线段、3×7×32线段或42碎片。
  固定波形项、共享扭带投影、碎片轨迹与轮廓预计算，色板及渐变缓存，不逐帧分配几何对象。
  `orbit-frame-clock.ts`为当前窗口所有活动背景共用一个`requestAnimationFrame`，保留期限相位，
  迟到只画一帧而不追补；持续压力3次先减半线段／碎片，90个健康帧后恢复几何，不先降低目标频率。
  工作面切换、忙碌／流式、审批、历史、输入、聚焦、按下、滚动与浮层不卸载或冻结该层；
  这些状态不能再被描述为三背景的零绘制保护。低性能设备（逻辑核或可报告内存不高于4）、
  电池／低电量、宿主非完整预算、系统减少动效／透明度、对比度／强制颜色与隐藏状态改为精简低帧率。
  代码不因这些状态主动冻结，但Chromium／操作系统可能进一步节流或暂停隐藏窗口的显示帧回调，目标不保证实际帧率。
  显式关闭动效或静态背景停止循环。关闭 3D 仍仅控制独立原子与空生图 Spiral3D，后者保留同 mode 静态
  卡片，不关闭此Canvas2D层或Dither。简约使用独立Cubes；Quick Chat跟随已保存主题，选择光轨时独立挂载一层。实际像素、
  主线程负载与流式延迟必须由对应最终构建的桌面收据验证，不能用源码预算代替。
- **光轨粒子预算**：Inspira UI固定revision `cc384ec9d240bbbadb6b8e7375d20d3657f071a7` 的
  ParticlesBg边缘透明度、magnetism/ease阻尼适配到`workbench-pattern.ts`，48个1–2.4px粒子
  加短光迹，普通预算目标30Hz；精简以24粒子目标24Hz持续运动，历史不再强制静态。
  与场景共用显示帧时钟，位移与吸引阻尼按真实间隔归一化，单次运动间隔上限250ms。
  精简不注册粒子指针磁性监听；普通预算用标量记录最新鼠标坐标，边界在resize后缓存，
  绘制时消费，不逐帧查询布局或触发React状态。持续压力先减半粒子数，恢复遵循同一滞回。
  先前同模块的FlickeringGrid已从现役简约背景移除，许可记录仅保留历史来源。
- **简约Cubes预算**：`workbench-cubes.ts`局部适配React Bits历史revision
  `c83b5e7e026f003af33ff9ebc3d93afb5c86ad22`的radius双轴倾斜、游走吸引点及径向响应。
  Three.js只作数学投影，使用48角度中性灰阶Canvas图集，不加载GSAP或创建WebGL渲染器；不套用现行上游
  WebGL2版的功能说明。绘图缓冲最大1440×960、DPR≤1.5；网格间距恒为62个CSS像素。
  窗口变大只增加格数，底图平铺；每帧最多维护266个活动格，精简预算为140个。完整背景预算`running`且确认AC时目标60Hz；宿主非full／不允许、
  电池或未知电源、低性能设备（逻辑核或可报告内存不高于4）、电量不高于25%、减少动效或隐藏时目标30Hz。
  与光轨共用一个显示帧时钟，真实时间推进且不累积暂停墙钟；不使用100／250ms运动间隔截断。
  累积压力达到3时先减少活动格，90个健康帧后恢复，不改变尺寸或靠CSS伪造漂移。输入、滚动、历史、审批和工作面切换不暂停；
  关闭动效、减少透明度、高对比或强制颜色时静止，不改变消息行、虚拟列表或滚动高度。
  `running`表示完整背景预算，不是Agent正在运行。光轨专用静态／3D设置不关闭简约，Quick Chat不挂载简约Cubes。
  空工作区与空对话首页使用全幅方块。已进入对话的阅读栏日间纯白、夜间纯黑，两边的Cubes持续运动；
  流式回复、等待审批、完成、中断以及重新打开历史都保留阅读面。其他会话的后台运行不得遮住当前空首页，
  两翼方块以静态渐隐衔接纯色阅读面，渐变仅限两侧过渡带，中央文字区域仍100%不透明、日白夜黑；空首页不加遮罩。
  Quick Chat不变。过渡不新增计时器或显示帧循环，不改变滚动高度、正文选区或背景调度，最终可见结果按对应构建的桌面收据核验。
  电源查询按单调revision防止迟到回执复活循环，清理移除回调与指标读取入口；真实整窗负载须另按桌面收据核对。
- **实际源码适配的标题**：`home-title.css` 使用 revision
  `c83b5e7e026f003af33ff9ebc3d93afb5c86ad22` 的 GradientText.css 文字渐变、裁切、300%
  背景尺寸及0%→100%→0%背景位置关键帧，配色和行内标记在本地适配；不包含上游模糊外框
  或边框叠层。仅桌面光轨空首页在流线 `running`／`economy` 时以12／20秒周期缓慢变色，
  其余状态保持可读实色，强制颜色用系统色；不用于正文。两项实际源码的固定许可保留在
  [第三方声明](THIRD_PARTY_NOTICES.md)，与前述独立实现的指针技法分别登记。
- **随机袋标题与一次性入场**：首页首句“从一句目标开始”（英文为“Start with a goal”），每次新效果
  开始推进十一句中英配对文案，十一句循环，不等效果袋结束。完整当句H1保持`aria-live=off`，
  十一句隐藏占位防止布局抖动；真实会话名仍在顶栏。仅`aria-hidden`装饰副本逐字改变。
  简约VideoText仅播放首句一次，等待真实settled或最长4500ms，再从下一句的Tech／Blur
  随机袋轮换；光轨从Inspira Typewriter与React Bits Stroke／Particle随机袋轮换。袋内和袋边界不连续重复，
  每段完成后停留650ms；不把不同效果叠到同一字形上。full或确认AC economy、空闲可见、空草稿、非IME且
  motion未关闭才运行；光轨还要求非静态背景。reduced motion／transparency、contrast及forced-colors均全文静态。
  草稿、IME、选区、运行、隐藏和失效epoch暂停不推进短语；迟到超过5秒恢复全文而不补跑。日夜切换销毁旧Canvas／装饰DOM，并以
  新色板重启同一个待播效果，不吞袋项。Stroke／Particle以DOM Range保留自然折行，局部ResizeObserver
  发现宽或高变化超过1px即结束本轮并恢复全文。
  React Bits四文字固定revision为`f6ca0448b525380bf8ee724df0dbe368cf3aaaac`：Tech只适配字形
  轮廓／填充、四带错峰裁切及有限虚线导引，不含上游可拖拽Canvas；Blur使用10→5→0px与-32→5→0y，
  stagger≤520ms；Stroke为真实SVG dash绘制及填充，不用GSAP或无限marching；Particle为Canvas2D
  alpha采样到确定性散开／聚拢，不含持续idleDrift或pointer spring。时长分别2300／1800／2600／2500ms，
  每次≤96字素；粒子位图≤1024×256、≤1200粒子、≤30Hz，粒子RAF在2050ms结束。一个RAF和一个完成
  timer随完成／取消清理。FlipWords仅实际模式名短入场，RadiantText仅独立产品名一次轻扫；工作站BlurReveal
  保留原一次标题／真实统计揭示。固定源、完整2026 MIT + Commons Clause与Inspira MIT分开保留。
  English: Eleven paired phrases advance at each new effect, not each bag. Simple plays first-phrase Video Text
  once before Tech/Blur; Orbit shuffles typewriter/Stroke/Particle. Complete current H1, all-phrase sizing,
  selection-safe pausing and nonrepeating bags are local work, not complete upstream demos.
- **真实动作增强**：Inspira UI同固定版GradientButton、InteractiveHoverButton、ShimmerButton和
  GlowBorder只接入光轨两个launch入口与首个非compact starter。conic边、同标签／箭头替换、
  masked radial rim和短扫光均在真实hover／focus时有限播放，不常驻循环。LiquidGlass的RGB
  三分支displacement、matrix及screen混合使用LiquidGlassUI／Snell来源的本地RG边缘图，最大
  512×192、每个已挂载按钮最多一张、无全局无界缓存或RAF；标签在滤镜外。仅可见且空闲时
  按需生成／重算，静态、运行、禁用、隐藏、显示偏好和电源off／pending不增强。简约与Quick Chat
  不挂这些视觉层；不将这种渲染近似称为系统玻璃或物理精确折射。
- 桌面首页原子身份区为 44px，保留用户已确定的原子图标。光轨入场轨道与光迹有明确结束点，
  简约保留静态标记；不把动效放进历史消息行，也不在关闭动效或隐藏窗口时启动。
- **独立 3D 原子场景（不是常驻 2D 背景）**：未选会话首屏或无内容、未运行的会话按需加载三维渲染器；
  简约和快捷窗口不挂载。空闲 650ms 后等待浏览器空闲调度，再以约 25fps 渲染
  1200ms，结束后复制为静态帧并释放 WebGL。滚动、键盘或鼠标操作会暂停入场并在重新空闲时
  择机继续；隐藏窗口、系统减少动效、电池供电、宿主电源状态未知或可用的系统限速、严重热状态
  会阻止入场。浏览器电量接口若可用，也会在未充电且电量不高于 25% 时暂停。宿主通过 Electron
  电源事件判断，不等同于直接读取 Windows 省电模式开关；事件的可用性取决于平台。设置中的
  “光轨：静态背景”或关闭“光轨：3D 背景”均不启动三维渲染器，关闭应用动效也会禁用它。
- **历史3D静帧**：有内容会话在滚动容器外展示低透明、无指针事件的原子静帧，不改变消息树、
  虚拟列表、选区或滚动高度。日夜各缓存一张640×360帧，RGBA合计约1.76MiB。缺帧时只在
  空闲阶段生成一帧并释放WebGL；运行、发送、历史加载和切换阶段不加载渲染器，不维持RAF。
  已有缓存可直接复用；减少动效、隐藏和电池状态下不新建3D，只保留已有静帧或2D回退。
  该静帧与正文流式订阅隔离。缓存上限不是浏览器全部GPU内存的承诺，真实像素与交互另验。

## 6. 招牌元素：命令输入区

输入区是整个产品的视觉中心，通用工作面按 Float 层处理。空桌面首页仍复用同一实际输入区，
但仅在 `data-workspace-home="true"` 作用域内采用第8节的局部材质：简约使用无投影纸面，
光轨使用与全局卡片同色的反射面，输入区叠加 Cursor Grid 和 Electric Border。

通用输入区规则：

- `--v9-float` 底、`--v9-elev-2`、1px `--v9-edge` 边。
- 聚焦时使用静态信号边框和焦点提示；运行开始出现一次本地实现的 StarBorder 风格掠光，随后保持静态。
- 发送按钮是实心信号色；禁用时保持实心但降低饱和度，不用半透明。
- 工具栏小标签（审批、隔离、模型）不换行，空间不足时省略号截断。
- 光轨的 Option Wheel、简约的 Balance Slider、两仪／魅紫的菜单共享思考档位和保存流程。简约的天平从低档左沉到高档右沉（−4.5° 到 +4.5°），中点水平；只有杆身随档位转动，鼠标命中区与键盘焦点始终水平。关闭或减少动效时直接显示目标角度。窄窗使用输入工具栏的档位入口。
  FileUpload／FileUploadGrid只接入系统picker入口和附件／拖入视觉，不新增读取器或独立drop队列。
- VanishingInput适配在原textarea外的一轮空闲提示轮播与accepted发送后的420ms前景反馈，最多
  96个完整字符、12片；不移植800×800像素canvas或RAF，不改变草稿、IME、多行或发送时序。
  输入、会话切换、卸载、隐藏和显示偏好立即取消；运行不再轮播，只允许该次前景反馈结束。

## 7. 排版

- 中文优先。界面文字用 `--v9-font-ui`，大标题和空状态标题用 `--v9-font-display`，
  代码、命令、模型 ID、快捷键、数字指标用 `--v9-font-mono`（Cascadia Code 优先）。
- 分组标题采用紧凑字号和 `--muted` 颜色，字距保持正常，不靠全大写或额外字距营造层级。
- 时间、计数、Token 数一律等宽数字（`font-variant-numeric: tabular-nums`）。
- 不内嵌任何远程字体（CSP 只允许本地与 `data:`）。

## 8. 组件约定

- **会话行**：标题一行、元信息一行，选中态以浮层色混合少量信号色并配 1px 精确边线；
  未读用信号色小圆点。不改行高
  （简约 ≥44px，光轨 ≥52px）。
- **运行状态**：运行用信号色，等待与中断用警示色，失败用错误色，完成用成功色；
  光轨顶栏和底栏同步文字与颜色，终态不循环闪烁。
- **真实启动步骤**：`StartupStepList`实际适配固定Inspira MultiStepLoader的步骤、状态图标与完成文案，
  由真实初始化结果推进，不用上游自动轮播伪造进度。ready即关闭准备页，无人为最短播放；
  8秒fail-open看门与首次协议5秒阅读门分别属于原有安全／流程边界，不混称动画时长。
  原生startup与主窗`StartupLoader`的原子图标叠加React Bits固定2026 ElectricLogo的coverage／
  边缘采样／短弧bow和三层crackle适配：144×144栅格、≤384采样、3弧×13点、24fps且最长5秒。
  Canvas2D替换上游OGL／SDF，已知AC且共享flow running才动，其余保留原图；不引入OGL或demo商标，
  不让首屏或真实ready等待动画。
- **上下文环**：`ContextUsageGauge`实际适配固定Inspira Animated Circular Progress Bar的半径45
  双弧与反向刻度，只在真实占用百分比已知时绘制；未知不是0。运行或reduced-motion停短过渡，
  仍更新真实值。文字和详情保留估算／供应商校准的原有来源语义，不把环形图当作供应商实测。
  真实百分比与token数字局部适配2026 React Bits CountUp的ref直写／normalized expo，最长360ms RAF，
  不用React state逐帧刷新。首值直接显示实际值；会话／供应商／模型／来源变化、运行中或减少动效立即
  显示实际值，未知显示“—”而不是0，不捏造使用量或引入Motion依赖。
  ContextMeter详情另列summaryTokens历史摘要估算及其主窗占比，是总上下文子集，不把CTX总数当摘要。
  主模型最终估算输入上限为85%主窗，余量留输出，不在85%内再扣15%。独立压缩输入用其自身窗口；
  合并摘要按主窗15%工作预算，提示词明确所有保留分段合计20%外层硬限，不能把工作额度提高到20%。
- **标签页**：激活态用信号色下划线指示，非激活态安静。
- **模式导航**：`AgentModeSwitcher`在原Code／Work／Chat唯一入口改为React Bits历史2025 GooeyNav
  的径向particle start/end、scale与particle/point时序局部适配：本地确定10粒子、≤820ms、32px胶囊、
  SVG alpha融合，受控原生按钮保留权限与键盘逻辑。不使用当前HEAD的WebGL2 SDF；旧PillNav填充／文字
  翻面已移除，不新增第二组主导航。English: Bounded historical GooeyNav particles replace PillNav on the real buttons.
  控件按模式导航至独立会话并分别记忆最近项，首次偏好当前工作区同模式主会话，再选其他同模式主会话；
  无匹配时显示空首页。运行中的其他会话不全局锁定导航，不原地变更会话mode/profile；草稿、附件、队列、
  pending send、审批与停止按sessionId隔离，未保存编辑及离开保护保留。
- **空会话与工作台首页**：保留原子标记与上述十一句起始文案，不让自定义会话名替换H1；
  真实会话名仍在顶栏，模型和适用的工作目录上下文另行展示。
  光轨空会话的实际顺序与分组见下节，桌面表现另按本轮新收据登记。
  没有选中会话时，首页另有“新建会话”和“连接模型供应商／配置模型”两个入口。
  无模型的首次连接页另提供“先看工作台”，只在当前窗口会话存储浏览选择，不虚构模型或自动发送；
  无模型时的新建操作仍进入真实供应商设置。协议和手册确认不被该入口绕过。
  空会话首开按session.id一次`sample<0.15`决定Haiming签名，sessionStorage保留回执而非每重载重抽。
  工作台无会话首页不自动显示；原子Logo真实菜单提供查看／重播／隐藏，支持方向键、Home／End、
  Escape与Tab。所有主题查看／重播均播放一次1900ms本地七path书写，完成后静态；不因其他会话busy、
  关闭3D或未知电源而直接静态，仍服从显式关动效、系统减少动效、隐藏与显示保护。签名仅参考NxUI
  的有限SVG path-length揭示，不引入Lastoria、opentype、motion-v或远程字体；拒绝存储时最多256条
  内存fallback，超出淘汰边界不承诺永久回执。实现位于HomeBrand.tsx与lib/home-signature-motion.ts。
- **代码块**：普通消息与流式fenced code自动接入Cult UI固定版阅读面／语言栏／横滚适配，等宽字体，
  可键盘横滚、可选行号与现有复制反馈。只在开启行号后生成gutter，不逐行包裹所有代码；净化缓存、
  稳定Markdown块与选区保留，不引入Motion、虚构tab、编辑器或重型语法包；行内代码仍淡信号色底。
- **工具调用与工作流**：左侧时间轴细线加节点，节点颜色表达状态。
  `ThoughtLine`只增强真实LivePreviewStore无正文等待态及流式reasoning的原生details摘要；
  根据真实runId／status、审批、提问、压缩、活动工具与停止标志呈现，不生成假步骤、进度或额外时钟，
  复用已有运行计时。原推理全文与details展开／折叠不变，历史reasoning不改；正常回复正文出现后停止
  推理特效，工具／审批／压缩／终态也禁用。适配固定2026 React Bits ThoughtLine文字sheen和glyph pulse，
  不引入Motion／Hugeicons或demo自动settle；离屏、隐藏、动效关闭、减少动效、高对比／强制颜色静态回退。
- **智能体团队**：Code／Work主会话在模型行下提供开关、实际团队选择与配置入口；编辑器使用语义字段、
  可移除成员、保存冲突与明确错误。团队只引用真实Agent配置，1–8名成员，保存定义与启用对话分别表达。
  发送时捕获revision，宿主沿原子任务路径派发真实成员任务；运行图来自持久run和事件，
  编辑定义不追改运行快照。配置或选择改变后阻断旧队列项，删除该项并按新配置重新加入队列，不静默替换规则。
  历史快照、实际权限、停止和审批不由装饰组件决定。
- **任务调度**：首页与用量总览进入同一面板；11个视图共享筛选、当前页和选中运行，分别为收件箱、舰队、
  计划流程图、分支、团队成员、耗时火焰、工具网络、交接、泳道、事件线路与工作负载。
  Beautiful UI免费Flowchart结构、本地独立的Affect公开视觉参考与Cult工作负载图形按各自来源登记，
  不含Affect付费源码。无记录时显示空态，不生成虚假Token、成本、进度或成功；
  通过原对话处理审批／停止，面板只观察与导航。四主题使用各自令牌，图节点状态同时有文字。
- **弹窗与命令面板**：Float 层、`--v9-scrim` 遮罩、200ms 缩放进入；快捷键用等宽小胶囊。
  TextHighlight仅包裹真实查询命中的命令／文件／路径文字，保留原搜索及可访问文字。
- **文件树**：Inspira UI Tree／Folder／File／TreeIndicator的开合、选中与祖先线结构适配到项目树和
  当前页Diff树；文件继续用Lucide，目录及侧栏工作区组复用18×17px的`FolderGlyph`，局部适配React Bits
  `f6ca0448b525380bf8ee724df0dbe368cf3aaaac`翻盖与纸页扇形。只装饰原按钮，由真实`aria-expanded`
  控制，不移植拖放、文档预览或Zoom；Git分支组仍用分支icon，不引入Vue。项目目录按128项自然续页，路径合并去重后
  目录优先排序；超过96可见行用既有TanStack虚拟化，30px固定行及焦点保留，不做行入场。
  方向键、Home／End、Enter／Space沿树语义操作；Diff仍保留原80文件分页与逐行评论合同。
- **Git审查基准菜单**：NxUI BranchedMenu固定版PAD6／TRUNK14／r10／indent40路径、主干与reach描边、
  折叠结构适配为既有比较基准菜单；保留NxUI及继承React Bits来源。搜索、40项分页、原生键盘／焦点／
  Escape均有真实目标。选择只改变审查比较基准，不checkout、不创建分支、不改工作树。
- **分隔条**：默认透明加 1px 线，悬停或拖动时点亮为信号色。
- **滚动条**：胶囊形细滚动条，悬停时偏向信号色。
- **选区与光标**：按各风格的有效令牌处理；简约选区混合 `--focus`，输入光标使用正文色。
- **生图局部反馈**：项目卡的立体、近边光和空画布有限图片拖尾为本地React／DOM／CSS实现，
  固定Inspira／Aceternity／Codrops来源仅为技法参考，不标成这些组件的实际源码适配。空画布
  使用已登记Met CC0资产、最多6槽／72px／760ms的有限WAAPI拖尾；保留可见性、电源、偏好及
  drop／dialog／selected-layer门，不再把其他会话busy、backdropIdle或当前generation计数作为暂停门。
  生图独用的flow配置pauseOnInteraction:false，不把这一例外传播到标题或其他局部效果。
  装饰层pointer-events:none，原操作不变。
- **空生图五场景**：仅在`active && loaded && !currentDocument`的真实进入边沿取随机袋下一项；
  五次覆盖DriftWall／InfiniteSpiral／Dither／OrbitImages／Spiral3DSlider，袋边界不相邻重复，刷新、
  StrictMode和普通重渲染不重抽。只装饰未建画布工作面，两主题可见，不扩展为全局简约重背景。
  DriftWall保留5列×3项×5份＝75个img、CSS列漂移与透视；InfiniteSpiral／OrbitImages各15个img，
  121个WAAPI几何关键帧与合成层运动，economy速率0.4。三者复用3份已登记Met CC0 WebP，无远程请求。
  Dither局部适配固定React Bits的Bayer阈值和四级量化，原创160×96有界Canvas2D场，full≤30fps／
  确认AC economy≤12fps，不声称完整WebGL2着色器。Spiral3DSlider延迟加载Three：15平面、共享12×1
  曲面几何、3纹理、DPR≤1.25，仅确认AC full≤30fps；economy不加载Three且静态回退，关闭3D
  也保留同一mode的15项静态DOM、不重抽，不移植完整上游交互。
  前台零画布不再因其他会话运行、当前生图计数、普通输入／滚动停掉五场景；真实拖放／弹窗、隐藏、
  离屏、motion-off、光轨静态、显示偏好与电源门仍暂停或静态回退，未知或电池保留静态图。
  创建画布或离开时取消WAAPI／RAF并释放观察器及Three纹理、材质、几何、renderer。
  前景ImageTrail与创建／导入入口不变。English: Five scoped, shuffled scenes decorate only the no-canvas Studio;
  lifecycle and power gates pause scheduling, while unmounting releases animation and graphics resources.
  两仪／魅紫不挂载此装饰层，仅保留纯色空态与实际创建／导入操作。

### 工作台首页 / Workspace home

- **空会话布局 / Empty-session layout**：光轨已将标题／实际上下文、唯一的真实输入区、下方起始动作卡
  按此顺序组织为一组。输入区复用现有会话草稿、附件、模型与发送／停止流程，没有额外的可编辑
  副本或装饰输入框。简约使用独立的编辑式纸卡与排版规则。源码和静态检查已完成；实际布局、
  窄窗行为和业务结果另按新桌面收据登记，上一候选的截图、测试与字节绑定不覆盖此次调整。
  Orbit's implemented empty-session group orders the title and actual context, the single working composer,
  then starter cards, reusing the real draft, attachment, model and send/stop flows. Simple has its own
  editorial paper-card composition. Static checks are complete; desktop and new-package evidence is recorded separately.
- **简约VideoText**：固定Inspira SVG文字→CSS mask实际适配，在空闲可见的full或已确认AC
  economy空首页单次播放本地原创2.5秒WebM，3.4秒解码硬上限；电池／unknown economy保持静态。
  播放中供电来源转为电池／unknown立即清源且不重播。完整语义标题保留，Range自然折行、安全XML与
  生命周期由本地实现；超出512字符／32行／4096×2048／12次几何测量预算完整静态回退。
  运行、历史、Quick Chat、隐藏或显示／电源门关闭时pause、清src、load并移除，不后台解码。
- **简约（Simple / folio）**：空首页和空会话使用纸张般的平面色块、细规则和三种
  低对比图形遮罩，形成 folio tile；不使用透明玻璃、背景模糊或 Orbit 的光扫。首个
  动作可以使用反色纸面，但仍是普通按钮，不代表运行状态。
- **纯色首页（Liangyi / Meizi）**：日夜背景沿第2节色板，无动态背景、纹理、壁纸或光轨滤镜。
  实际新建、模型配置和起始任务不变；卡片与按钮保留有界交互反馈。仅标题复用十一条中英短语，
  首句固定，随后无重复随机袋覆盖十一句；fold／split／blur／text-type／shuffle／decrypted六种效果
  逐袋覆盖并避免袋边界相邻重复，每段2100ms加650ms停留，最多96字素。仅DOM／CSS；打字与解密
  用单个有限timeout以45ms步长更新（末次按剩余时长），不注册Canvas、显示帧循环、React逐帧state或后台电源订阅。
  前台空首页才挂载；disabled／creating／locked、当前会话运行、草稿／IME／选区、hidden／offscreen、
  关闭或系统减少动效、减少透明度、高对比及强制颜色均回退全文，不消耗未完成袋项。
  不依赖sceneEnabled／backdropIdle／backdropBudget，不因其他后台会话繁忙暂停。实现位于
  WorkspaceHome.tsx、lib/home-title-rotation.ts、lib/home-solid-title-visuals.ts和home-solid-title-visuals.css。
- **光轨反光卡片。** 首页入口与工作台卡片采用 Reflective Card 的局部反射，金属按钮在悬停或键盘聚焦时给出短反馈。用户可通过系统或应用偏好获得静态呈现。Quick Chat 共享全局色板。
- **真实动作**：未选中会话时，“新建会话”在 Code/Work 打开工作目录流程，在 Chat
  直接创建并选中新对话；“连接模型供应商／配置模型”打开供应商设置。已有空会话的
  三个按模式起始项（Code、Work、Chat）只把建议文字追加到该会话草稿，并聚焦输入区；
  它们不会自动发送、创建文件、启动模型运行、开启联网或改变会话权限。按钮在交互受阻或
  草稿尚未加载时禁用，真实运行继续沿用当前配置。
- **工作上下文**：Code/Work 空会话显示实际工作目录短名和当前选择的模型；Chat 不显示
  工作目录。标题、模式、模型和入口均来自真实会话／供应商状态，不用示例指标或假任务。
- **Workspace home (English)**: Simple is a flat folio of paper-like tiles; Orbit is a
  reflective enamel or graphite surface for the empty desktop home. New-session and provider
  actions call the real session/settings flows. Starter actions append an editable prompt to
  the current per-session draft and focus the composer; they never send or start work by
  themselves, enable network access or change session permissions. This renderer chrome is
  not Windows Mica or a native window material.
- **可访问性 / Accessibility**：入口使用语义 `button`、`fieldset`/标签、原生 disabled
  和 `aria-busy`。键盘 `focus-visible` 保留 2px 焦点环，文字和状态以 WCAG AA 为目标。
  减少动效关闭光扫；减少透明度、高对比和强制颜色保留实色边界。指针跟随光只面向
  支持悬停的细指针，不以触摸事件模拟。任何视觉检查都只能说明所覆盖的浏览器/窗口条件，不能冒充所有显示器、
  Windows 主题或安装环境均已验收。

## 9. 性能目标

- 消息行、审批与静态内容避免持续循环动画；运行信号仅在实际任务活动时持续播放。第5节光轨壳层
  常驻 2D 背景是普通／低预算持续调度的明确例外；简约 Cubes、标题、局部交互与独立 3D
  仍保留各自的运行、加载、交互和电源／显示偏好门，不使用同一开关推断全部绘制状态。
- 限制同时运行的循环动画，特别注意长会话和低性能设备。
- 指针效果使用委托事件监听并以动画帧节流，避免在每个列表项分别注册监听器。
- 历史消息滚动区使用不透明阅读面，卡片反光和输入装饰限定在工作台控件上。
- 调度列表每页40条摘要，主进程请求上限80，不读取整段消息正文；详情最多128事件／2MiB负载，
  单事件64KiB、摘要2000字符，最多80子运行、200计划步骤和128认领，超限明确标示。
  右上手动刷新重读列表与已选详情，列表在途禁用；底部更新时间绑定最近成功列表，不在失败时前移。
  相关运行事件按1.2秒合并，忽略token增量；隐藏时记dirty、可见后再更新，在途事件延后再刷，无固定轮询。
  同查询刷新保留列表DOM、筛选、选择、图输入与展开状态，不用整块loading替换；换查询／分页才
  清理不再适用的旧列表，迟到响应不得覆盖新查询。该结构约束不代替真实桌面无闪烁验收。
  图示最多24项，长事件列表每批24项。统计缓存与详情加载独立，关闭面板清理订阅、计时器和迟到请求结果，
  不因流式Token更新重建全部任务。实际延迟仍须按最终构建收据测量。
- 新增视觉效果前先问：它在一万条消息的会话里滚动时会不会被重复计算？会就不加。

## 10. 无障碍

- 正文、说明文字和交互状态以 WCAG AA 为设计目标，普通文字对比度至少 4.5:1，大文字至少 3:1；逐界面检查实际前景与背景组合。
- 焦点环为 2px 对应风格焦点色外描边，偏移 2px，任何组件都不得移除。
- 所有状态不只靠颜色表达：运行同时有文字状态，未读同时计入数字。
- 动效必须提供明确关闭入口。光轨常驻 2D 可由关闭动效／静态背景停止；系统偏好与隐藏对该层降档，
  不承诺停绘。其他局部动效与独立 3D 按其设置、系统偏好和窗口可见性门关闭。

## 11. 几何检查目标

- 在 800 / 1040 / 1440 / 1920 宽度和高缩放下检查横向溢出；验证记录应标注实际覆盖的配置。
- 标题栏：光轨 48–64px（当前 56），简约 40–64px（当前 48）。
- 光轨网格：工具轨 48px、间距 8px、面板头 44px、状态条 24px。简约侧栏 260px。
- 光轨底部分隔条的背景色必须与其 `::after` 握把颜色不同。

## 12. 禁止事项

- 不做扫描线、终端仿古皮肤、满屏粒子或覆盖阅读面的霓虹。第2节光轨夜间的电蓝／蓝紫
  受控霓虹已作为材质接入，仍须遵守正文、Diff 和审批区不加装饰光效的边界。
- 不要给静止内容任意增加循环动画；第5节壳层常驻 2D、受控标题与简约背景是明确限定的例外。
  不做随滚动变化的背景视差，不把环境动效加到消息行或审批正文。
- 不要用渐变文字做正文。通用工作面的状态信号不超过两种；空桌面首页第2、4、8节限定的
  纸面和棱镜反光为局部材质例外，不能借此给历史消息、正文或审批状态增加多色光效。
- 不要为了好看改动虚拟列表的行高、行距或字号。
- 不要在 `startup.css`、`companion.css`（启动窗和桌宠窗）中引用 v139 令牌，它们是独立窗口。
