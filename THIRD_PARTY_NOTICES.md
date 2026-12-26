# Third-party software and runtime distributions

Mingshen Harness 1.3.92 retains third-party rights. A source license selected for this
project does not relicense third-party components, names or logos. This document is
a distribution inventory, not a replacement for the licenses shipped by dependencies.

## Application dependencies

| Component | License / source |
| --- | --- |
| Electron | MIT and bundled Chromium/Node notices; https://www.electronjs.org/ |
| React / React DOM | MIT; https://github.com/facebook/react |
| Three.js 0.180.0 | MIT, Copyright 2010-2025 three.js authors; https://github.com/mrdoob/three.js. Lazy-loaded for the bounded Light Trails empty-state scene and one-frame history backdrops; the Simple Cubes adaptation separately uses math projection into a finite Canvas2D atlas without a WebGL renderer. Streaming and scrolling do not run the scene renderer. `@types/three` 0.180.0 is a development-only dependency. |
| React Bits SpotlightCard / GlareHover / StarBorder techniques | David Haz, MIT + Commons Clause License Condition v1.0 in the upstream [LICENSE.md](https://github.com/DavidHDev/react-bits/blob/c83b5e7e026f003af33ff9ebc3d93afb5c86ad22/LICENSE.md), pinned revision `c83b5e7e026f003af33ff9ebc3d93afb5c86ad22`. Independently implemented element-local pointer light on Orbit's empty desktop home and explicitly marked workbench controls; the bounded transform-only starter sweep and single run-start composer acknowledgement retain their own scopes. No upstream React components are imported, and no upstream component bundle or AGPL code is copied into these effects. [SpotlightCard](https://github.com/DavidHDev/react-bits/tree/c83b5e7e026f003af33ff9ebc3d93afb5c86ad22/src/ts-default/Components/SpotlightCard), [GlareHover](https://github.com/DavidHDev/react-bits/tree/c83b5e7e026f003af33ff9ebc3d93afb5c86ad22/src/ts-default/Animations/GlareHover), [StarBorder](https://github.com/DavidHDev/react-bits/tree/c83b5e7e026f003af33ff9ebc3d93afb5c86ad22/src/ts-default/Animations/StarBorder). |
| React Bits GradientText source adaptation | David Haz, MIT + Commons Clause License Condition v1.0; the title text rules are adapted from [GradientText.css](https://github.com/DavidHDev/react-bits/blob/c83b5e7e026f003af33ff9ebc3d93afb5c86ad22/src/ts-default/TextAnimations/GradientText/GradientText.css) at pinned revision `c83b5e7e026f003af33ff9ebc3d93afb5c86ad22`, under the same retained [LICENSE.md](https://github.com/DavidHDev/react-bits/blob/c83b5e7e026f003af33ff9ebc3d93afb5c86ad22/LICENSE.md). Local title palette, markup and motion gates are application adaptations; the upstream blur wrapper and optional border overlay are not included. |
| React Bits FloatingLines source adaptation | David Haz, MIT + Commons Clause License Condition v1.0; wave equations are adapted from [FloatingLines.tsx](https://github.com/DavidHDev/react-bits/blob/7d4233f8e6efa60bfed6f52ef07b12ca6dbe77a9/src/ts-default/Backgrounds/FloatingLines/FloatingLines.tsx) at its initial revision `7d4233f8e6efa60bfed6f52ef07b12ca6dbe77a9`. This revision's [LICENSE.md](https://github.com/DavidHDev/react-bits/blob/7d4233f8e6efa60bfed6f52ef07b12ca6dbe77a9/LICENSE.md) has the same 2025 license text retained below. The local bounded Canvas2D layer, palette, composition and lifecycle gates adapt the original wave algorithm for this application. |
| React Bits Cubes source adaptation | David Haz, MIT + Commons Clause License Condition v1.0, Copyright (c) 2025; [historical Cubes.tsx](https://github.com/DavidHDev/react-bits/blob/c83b5e7e026f003af33ff9ebc3d93afb5c86ad22/src/ts-default/Animations/Cubes/Cubes.tsx), pinned to `c83b5e7e026f003af33ff9ebc3d93afb5c86ad22`. The radius-based dual-axis tilt, wandering attractor and radial response are adapted into the Simple workbench background. Three.js math projections, a finite grayscale Canvas2D atlas and the host-budget scheduler are local adaptations; the historical DOM/GSAP renderer is not imported, and the current upstream WebGL2 implementation is not the source. The retained 2025 license below applies. |
| React Bits PillNav historical adaptation | David Haz, MIT + Commons Clause License Condition v1.0, Copyright (c) 2026; [PillNav.tsx](https://github.com/DavidHDev/react-bits/blob/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/Components/PillNav/PillNav.tsx) and [PillNav.css](https://github.com/DavidHDev/react-bits/blob/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/Components/PillNav/PillNav.css), pinned to `f6ca0448b525380bf8ee724df0dbe368cf3aaaac`. The preceding stage adapted circular fill and two-face label roll. Current mode navigation replaces it with GooeyNav below; the distinct complete 2026 license remains for historical attribution. |
| React Bits TechText / BlurText / StrokeText / ParticleText source adaptations | David Haz, MIT + Commons Clause License Condition v1.0, Copyright (c) 2026; [TechText](https://github.com/DavidHDev/react-bits/tree/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/TextAnimations/TechText), [BlurText](https://github.com/DavidHDev/react-bits/tree/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/TextAnimations/BlurText), [StrokeText](https://github.com/DavidHDev/react-bits/tree/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/TextAnimations/StrokeText), [ParticleText](https://github.com/DavidHDev/react-bits/tree/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/TextAnimations/ParticleText), pinned to `f6ca0448b525380bf8ee724df0dbe368cf3aaaac`. Bounded glyph clipping, blur/offset reveal, SVG dash drawing and Canvas text sampling are adapted into the fixed home heading. The finite local renderer, wrapping, palette, random-bag scheduler and lifecycle gates are application work. Full upstream draggable, continuous-pointer, GSAP and Motion implementations are not bundled. The complete 2026 text below applies. |
| React Bits solid-theme FoldText / SplitText / BlurText / TextType / Shuffle / DecryptedText source adaptations | David Haz, MIT + Commons Clause License Condition v1.0, Copyright (c) 2026, pinned to the same `f6ca0448b525380bf8ee724df0dbe368cf3aaaac` revision: [FoldText](https://github.com/DavidHDev/react-bits/tree/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/TextAnimations/FoldText), [SplitText](https://github.com/DavidHDev/react-bits/tree/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/TextAnimations/SplitText), [BlurText](https://github.com/DavidHDev/react-bits/tree/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/TextAnimations/BlurText), [TextType](https://github.com/DavidHDev/react-bits/tree/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/TextAnimations/TextType), [Shuffle](https://github.com/DavidHDev/react-bits/tree/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/TextAnimations/Shuffle), [DecryptedText](https://github.com/DavidHDev/react-bits/tree/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/TextAnimations/DecryptedText). `home-solid-title-visuals.ts` and its CSS adapt the hinge/crease, staggered rise, blur/offset, grapheme typing/deleting, rolling glyph reel and progressively resolved scramble techniques into Liangyi/Meizi's decorative home heading only. Each play is bounded to 96 graphemes and 2.1 seconds; the local shuffle-bag scheduler, wrapping, fixed-size ghost glyphs, accessibility and visibility/input lifecycle are application work. There is no background, Canvas, GSAP, Motion, SplitText plugin, continuous hover physics or imported upstream component bundle. The complete 2026 license below applies. |
| React Bits Folder source adaptation | David Haz, MIT + Commons Clause License Condition v1.0, Copyright (c) 2026; [Folder.tsx](https://github.com/DavidHDev/react-bits/blob/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/Components/Folder/Folder.tsx) and [Folder.css](https://github.com/DavidHDev/react-bits/blob/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/Components/Folder/Folder.css), at the same pinned 2026 revision. Only the hinged cover/paper-fan visual is adapted to an 18×17px decorative glyph on real project/review directories and session workspace groups. Existing buttons own expansion; upstream drag/drop, page preview, zoom and document UI are not included. |
| React Bits DriftWall source adaptation | David Haz, MIT + Commons Clause License Condition v1.0, Copyright (c) 2026; [DriftWall.tsx](https://github.com/DavidHDev/react-bits/blob/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/Components/DriftWall/DriftWall.tsx) and [DriftWall.css](https://github.com/DavidHDev/react-bits/blob/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/Components/DriftWall/DriftWall.css), at the same pinned 2026 revision. Round-robin columns, varied speed, alternating drift and perspective are adapted into the no-canvas Image Studio in both styles. Local CSS transforms, repeated bundled CC0 previews and lifecycle gates replace the upstream per-frame RAF, focus tile and external links. |
| Inspira UI Typewriter Text source adaptation | MIT, Copyright (c) 2024-2026 rahulv.dev; [TypewriterText.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/typewriter-text/TypewriterText.vue), pinned revision `cc384ec9d240bbbadb6b8e7375d20d3657f071a7`. The local title retains the single-text incremental timer and reset/cancellation pattern. The upstream documentation credits Fancy Components Typewriter; that credit and its MIT notice are retained below. |
| Inspira UI FlickeringGrid historical algorithm adaptation | MIT, Copyright (c) 2024-2026 rahulv.dev; [FlickeringGrid.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/flickering-grid/FlickeringGrid.vue), at the same pinned revision. The preceding experimental stage adapted chance-based cell-opacity updates; Cubes now replaces it in the Simple background. This notice and earlier receipts remain for historical attribution, not as a current entry point. The upstream documentation credits Magic UI Flickering Grid. |
| Inspira UI ParticlesBg algorithm adaptation | MIT, Copyright (c) 2024-2026 rahulv.dev; [ParticlesBg.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/particles-bg/ParticlesBg.vue), at the same pinned revision. The local particle renderer adapts edge-distance alpha and magnetism/ease interpolation. The upstream documentation credits Magic UI particles and Prodromos Pantos for the Vue/Nuxt port. |
| Inspira UI action-button source adaptations | MIT, Copyright (c) 2024-2026 rahulv.dev; [GradientButton.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/gradient-button/GradientButton.vue), [InteractiveHoverButton.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/interactive-hover-button/InteractiveHoverButton.vue), and [ShimmerButton.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/shimmer-button/ShimmerButton.vue), at the same pinned revision. Local feedback adapts the rotating gradient rim, expanding hover mark/text transition and moving shimmer track; the upstream documentation credits Whbbit1999 and Magic UI where indicated below. |
| Inspira UI LiquidGlass / GlowBorder source adaptations | MIT, Copyright (c) 2024-2026 rahulv.dev; [LiquidGlass.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/liquid-glass/LiquidGlass.vue) and [GlowBorder.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/glow-border/GlowBorder.vue), at the same pinned revision. These adapt selected decorative filter and border-light rules for the local action effects. GlowBorder's upstream documentation credits Magic UI Shine Border. |
| Inspira UI FlipWords / RadiantText source adaptations | MIT, Copyright (c) 2024-2026 rahulv.dev; [FlipWords.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/flip-words/FlipWords.vue) and [RadiantText.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/radiant-text/RadiantText.vue), at the same pinned revision. The real home mode label receives a short letter entrance; the adjacent product wordmark receives a single clipped-background sweep. Upstream credits name M Atif / Aceternity UI and Magic UI respectively. |
| Inspira UI BlurReveal source adaptation | MIT, Copyright (c) 2024-2026 rahulv.dev; [BlurReveal.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/blur-reveal/BlurReveal.vue), at the same pinned revision. The existing Creative Workstation heading and template-count subtitle adapt opacity, blur, Y-offset and child-delay entrance rules for a single short reveal. The upstream documentation credits Magic UI Blur Fade. |
| Inspira UI TextHighlight source adaptation | MIT, Copyright (c) 2024-2026 rahulv.dev; [TextHighlight.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/text-highlight/TextHighlight.vue), at the same pinned revision. Its background-size expansion is adapted to actual command-palette query matches. The upstream documentation credits Aceternity UI Hero Highlight and Nathan De Pachtere. |
| Inspira UI BalanceSlider / FileUpload source adaptations | MIT, Copyright (c) 2024-2026 rahulv.dev; [BalanceSlider.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/balance-slider/BalanceSlider.vue), [FileUpload.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/file-upload/FileUpload.vue), and [FileUploadGrid.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/file-upload/FileUploadGrid.vue), at the same pinned revision. Split-track and lifted file-tile/grid rules are adapted to the existing model-effort control and native attachment picker. Upstream credits name Jhey, Malay Vasa, kalix127 and Aceternity UI as detailed below. |
| Inspira UI VanishingInput interaction adaptation | MIT, Copyright (c) 2024-2026 rahulv.dev; [VanishingInput.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/vanishing-input/VanishingInput.vue), at the same pinned revision. Placeholder rotation and post-acceptance submitted-text disappearance are adapted around the existing composer textarea, without the upstream canvas scan or frame loop. The upstream documentation credits M Atif and Aceternity UI Placeholders And Vanish Input. |
| Inspira UI File Tree source adaptation | MIT, Copyright (c) 2024-2026 rahulv.dev; [Tree.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/file-tree/Tree.vue), [Folder.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/file-tree/Folder.vue), [File.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/file-tree/File.vue), and [TreeIndicator.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/file-tree/TreeIndicator.vue), at the same pinned revision. Expansion, selection and ancestor-line structure are adapted into the existing React project and Diff trees. The upstream documentation credits Magic UI and kalix127. |
| Inspira UI Multi Step Loader state-presentation adaptation | MIT, Copyright (c) 2024-2026 rahulv.dev; [MultiStepLoader.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/multi-step-loader/MultiStepLoader.vue), at the same pinned revision. The shared local startup step list adapts state-dependent icons and optional completion-text presentation; real host state replaces the upstream timed progression. The upstream documentation credits M Atif and Aceternity UI Multi Step Loader. |
| Inspira UI Video Text source adaptation | MIT, Copyright (c) 2024-2026 rahulv.dev; [VideoText.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/video-text/VideoText.vue), at the same pinned revision. The local home-title effect adapts SVG text into CSS `maskImage` / `WebkitMaskImage` over an object-cover video; line measurement, safe serialization, lifecycle and media are local application work. The upstream documentation credits SivaReddy Uppathi and Magic UI Video Text, as detailed below. |
| Inspira UI Animated Circular Progress Bar geometry adaptation | MIT, Copyright (c) 2024-2026 rahulv.dev; [AnimatedCircularProgressBar.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/animated-circular-progressbar/AnimatedCircularProgressBar.vue), at the same pinned revision. The local context-usage detail gauge adapts the radius-45 circumference, two-arc dash and reversed remaining-arc geometry, not a simulated progress timer. The upstream documentation credits Magic UI and SivaReddy Uppathi. |
| LiquidGlassUI refraction and credited Snell implementation | MIT, Copyright (c) 2026 Wei-Zhang09; [refraction.ts](https://github.com/Wei-Zhang09/LiquidGlassUI/blob/b3b8c2bd82c3499e96d46e1edaa9a7819a7f5157/packages/web/src/refraction.ts), pinned revision `b3b8c2bd82c3499e96d46e1edaa9a7819a7f5157`. That source explicitly credits [archisvaze/liquid-glass](https://github.com/archisvaze/liquid-glass/tree/dd9e4acdbd614fa4335e51da0540f3b5e5811296), retained here at revision `dd9e4acdbd614fa4335e51da0540f3b5e5811296`, MIT, Copyright (c) 2026 Archis Vaze. The local bounded edge-displacement adaptation and both complete MIT texts are described below. |
| Image Studio pointer effects (independent implementation; technique references only) | Local React, native DOM and CSS implementation. Inspira UI Image Trail Cursor, Card 3D, Direction Aware Hover, Floating Card and Glare Card at revision `cc384ec9d240bbbadb6b8e7375d20d3657f071a7` are technique references, not imported or adapted component code. Their credited Aceternity UI / Codrops references and the precise local scope are recorded below. |
| Image Studio decorative artwork previews | The Metropolitan Museum of Art Open Access, CC0-1.0: Vincent van Gogh's *Wheat Field with Cypresses* and *Irises*, and Joseph Mallord William Turner's *Venice, from the Porch of Madonna della Salute*. The local center-cropped 320 by 240 WebP previews, official object pages and provenance manifest are recorded below; they are not user-generated image history. |
| BrowserDo 0.9.3 | Apache-2.0; https://github.com/zhaijunlong/browserdo |
| Lucide | ISC; https://github.com/lucide-icons/lucide |
| KaTeX | MIT; https://github.com/KaTeX/KaTeX (chat/composer rendering and offline document MathML) |
| DOMPurify | Apache-2.0 OR MPL-2.0; https://github.com/cure53/DOMPurify |
| Marked | MIT; https://github.com/markedjs/marked (chat/composer and document Markdown conversion) |
| fflate | MIT; https://github.com/101arrowz/fflate |
| yauzl 3.4.0 / pend | MIT; https://github.com/thejoshwolfe/yauzl (streaming update ZIP extraction) |
| Mammoth | BSD-2-Clause; https://github.com/mwilliamson/mammoth.js |
| docx 9.15.3 | MIT; https://github.com/dolanmiu/docx (DOCX authoring, native OMML, HTML conversion, charts and template patcher) |
| @xmldom/xmldom 0.8.15 | MIT; https://github.com/xmldom/xmldom (bounded DOCX template XML inspection) |
| PptxGenJS 4.0.1 | MIT; https://github.com/gitbrent/PptxGenJS (editable PPTX authoring) |
| ExcelJS 4.4.0 | MIT; https://github.com/exceljs/exceljs (native XLSX cells, styles, formulas and tables; no built-in calculation engine) |
| buffers 0.1.1 (via binary 0.3.0) | MIT/X11 is explicitly declared in the matching historical source at [commit `1b745ee35d33eb166e15ef1866073a07c6d7de87`](https://github.com/bitpay/node-buffers/commit/1b745ee35d33eb166e15ef1866073a07c6d7de87). The npm package omits license metadata and a LICENSE file, so the original metadata scan reports Unknown. Attribution, source evidence and retained terms are below. |
| unpdf | MIT and PDF.js component notices; https://github.com/unjs/unpdf |
| word-extractor 1.0.4 | MIT; https://github.com/morungos/node-word-extractor |
| @napi-rs/canvas 1.1.0 | MIT and Skia component notices; https://github.com/Brooooooklyn/canvas |
| sharp 0.35.5 / Windows libvips 8.18.7 | Apache-2.0 and LGPL-3.0-or-later; https://github.com/lovell/sharp (bounded image validation; packaging is configured to retain the native package's component license summary separately, with redistribution obligations still requiring review) |
| Tesseract.js / Tesseract.js-core 7 | Apache-2.0 and bundled engine notices; https://github.com/naptha/tesseract.js |
| @tesseract.js-data/eng and chi_sim 1.0.0 | MIT package / upstream Tesseract traineddata Apache-2.0; https://github.com/naptha/tessdata |
| SheetJS CE 0.20.3 | Apache-2.0; official distribution https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz |
| YAML | ISC; https://github.com/eemeli/yaml |
| jsonc-parser 3.3.1 | MIT; https://github.com/microsoft/node-jsonc-parser (JSON with comments parsing for user-selected local model configuration) |
| smol-toml 1.9.1 | BSD-3-Clause; https://github.com/squirrelchat/smol-toml (TOML parsing for user-selected local model configuration) |
| Zod | MIT; https://github.com/colinhacks/zod |
| cross-spawn | MIT; https://github.com/moxystudio/node-cross-spawn |
| diff 9.0.0 | BSD-3-Clause; https://github.com/kpdecker/jsdiff (bounded, in-memory line comparison for local review) |
| node-pty 1.1.0 | MIT; https://github.com/microsoft/node-pty (user-created interactive Shell / Windows ConPTY; verified upstream Windows x64 Node-API prebuilds, notices and native runtime files are retained) |
| @xterm/xterm 6.0.0 / @xterm/addon-fit 0.11.0 | MIT; https://github.com/xtermjs/xterm.js (terminal rendering and viewport fitting) |
| gifenc 1.0.3 | MIT; https://github.com/mattdesl/gifenc (GIF encoding for user-selected image frames) |
| TypeScript | Apache-2.0; https://github.com/microsoft/TypeScript |
| TypeScript Language Server | Apache-2.0, with MIT-licensed portions retained from Microsoft VS Code; both notices are in the dependency's LICENSE. https://github.com/typescript-language-server/typescript-language-server |
| TanStack Virtual / React Virtual 3.13.12 | MIT; https://github.com/TanStack/virtual |
| ast-grep N-API 0.51.1 | MIT; https://github.com/ast-grep/ast-grep |
| ast-grep language wrappers (Python/Go/C/C++/C# 0.0.6, Java/Rust 0.0.7) | ISC; https://github.com/ast-grep/ast-grep-nursery |
| Bundled tree-sitter language grammars | MIT upstream grammar licenses: https://github.com/tree-sitter/tree-sitter-python, https://github.com/tree-sitter/tree-sitter-go, https://github.com/tree-sitter/tree-sitter-rust, https://github.com/tree-sitter/tree-sitter-java, https://github.com/tree-sitter/tree-sitter-c, https://github.com/tree-sitter/tree-sitter-cpp, https://github.com/tree-sitter/tree-sitter-c-sharp |
| TencentDB Agent Memory 2.0.3 local L1 subset | MIT; Copyright (C) 2026 Tencent. All rights reserved. https://github.com/TencentCloud/TencentDB-Agent-Memory, pinned commit `084bed45cad6bb7f877455082cee82835d65671a`; original license, subset notice and hashes are retained under `third_party/tencentdb-agent-memory/` and copied into the runtime resource |

Retain dependency LICENSE/NOTICE files, Chromium notices and Electron license files
when preparing a redistributable. Inclusion in this inventory does not certify that
a particular package has preserved every required notice.

## buffers 0.1.1 license and attribution

The published [npm package](https://registry.npmjs.org/buffers/0.1.1) contains no
`license` or `licenses` field and no LICENSE file. Its six files match
[historical commit `51ac8d0324008b0d0ed5759b1466402a77ff8dc8`](https://github.com/bitpay/node-buffers/commit/51ac8d0324008b0d0ed5759b1466402a77ff8dc8)
byte for byte. Its direct successor,
[commit `1b745ee35d33eb166e15ef1866073a07c6d7de87`](https://github.com/bitpay/node-buffers/commit/1b745ee35d33eb166e15ef1866073a07c6d7de87),
adds only `"license" : "MIT/X11"` to package.json and an `MIT/X11` section to the
README; the program, examples and tests remain identical.

The fixed history is available in the bitpay fork; the original
`substack/node-buffers` repository was unavailable during this review. Git author
and committer metadata name James Halliday <mail@substack.net>, matching the npm
author field. Both commits are unsigned; this is a source-based manual license
resolution, not cryptographic verification of authorship. The original automated
Unknown result remains an accurate description of the npm metadata.

The [Debian node-buffers 0.1.1-2 copyright record](https://sources.debian.org/data/main/n/node-buffers/0.1.1-2/debian/copyright)
cites the same license commit and supplies the attribution and MIT permission
text retained below. Its `2015 James Halliday` line is Debian's recorded
attribution, not a copyright-year notice present in the original npm package or
the inspected upstream commits. Those upstream files contain neither a standalone
license text nor a copyright year. Other redistribution obligations remain
subject to review.

MIT

Copyright: 2015 James Halliday <mail@substack.net> (http://substack.net)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## Three.js license

The MIT License

Copyright © 2010-2025 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## React Bits visual techniques, source adaptations and license

### Independently implemented pointer and composer effects

The upstream SpotlightCard pointer-position technique and GlareHover directional
sweep were inspected at the pinned revision above. The Mingshen pointer and composer
acknowledgement effects use application-specific TypeScript/CSS and pointer lifecycle
code: local color and edge tokens, delegated rAF-throttled pointer tracking,
explicit cleanup of prismatic
pointer state, and a bounded transform sweep. Pointer reflections are limited to
Orbit's empty desktop home and explicitly marked workbench controls. The empty-home
cards also combine a pointer-centered light with an opposite color reflection; the
home composer uses a lower-intensity version. These independently implemented effects
do not import the upstream React components, an upstream component package, component
bundle, website assets or AGPL source. The existing StarBorder-style run-start
acknowledgement is also application-specific. This attribution records those visual references and
retains the upstream license text; it does not claim that Commons Clause components
can be resold or redistributed as a component library.

光轨空桌面首页及明确标记的工作台控件的局部指针反光，以及既有起始动作的方向光扫，
参考上述固定版本的 SpotlightCard / GlareHover 技法，由本应用在本地 TypeScript/CSS 中
独立实现，未使用上游 React 组件；首页卡片把指针中心聚光与对向双色反光结合，首页输入区
使用较低强度。没有复制上游组件 bundle 或 AGPL 源码。工作台主题使用静态 CSS 色板与叠层，
光轨标题栏在显示偏好允许时使用受控背景模糊，当前会话视觉状态为 `running` 时停用。
玻璃、背景及工作台材质均为应用渲染层效果，不是 Windows Mica、Acrylic 或系统窗口材质，
也不读取桌面壁纸或其他窗口。Quick Chat 共享主题色板，但不注册指针控制器。
MIT + Commons Clause 仍保留上游组件不得作为独立组件或组件包出售、再许可或分发的限制。

Workbench theme materials use static CSS palettes and layers. The Orbit titlebar
uses controlled backdrop-filter only when transparency/contrast preferences allow;
it is disabled when the current session's visual state is `running`. Empty-home
prismatic glass and bundled day/night WebP backdrops keep their home-specific scope.
These and the scene backdrops are renderer effects inside the application, not
Windows Mica, Acrylic or native window materials. They do not sample the desktop
wallpaper or other windows. Pointer reflections remain outside message-history
rows. Quick Chat shares theme palettes but does not register the pointer controllers
or inherit the home prismatic layer. The effects respect motion/transparency/contrast
preferences and do not imply platform-wide visual certification. The existing
starter sweep and StarBorder-style run-start acknowledgement retain their separate
scopes.

### Orbit material source adaptations and references

`lib/reflective-card-material.ts` 现实际适配
[React Bits Reflective Card固定源码](https://github.com/DavidHDev/react-bits/blob/5427a690fb5f489113f83cbfbde0f29e7f345e0c/src/ts-default/Components/ReflectiveCard/ReflectiveCard.tsx)
中 PLATE 环境的 `erf`／`band`／斜向 `strip`、key／top／side 软箱权重、room 渐变和
负反射 flag。它一次生成 96×64（源像素 24 KiB）的离线中性 PNG，由
`v139/orbit-material.css` 的共享材质令牌用于首页及业务卡片；主题切换清理缓存令牌。
这是受上述 React Bits MIT + Commons Clause 许可约束的部分算法适配，不是完整组件或
实时光学反射移植，不含 camera／webcam／video、逐卡片 WebGL、额外动画循环或新依赖。

`v139/orbit-material.css` 的普通按钮扩张高光实际适配
[Inspira UI InteractiveHoverButton.vue固定源码](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/interactive-hover-button/InteractiveHoverButton.vue)
的“微小主色圆点在 300ms 内扩张”机制（MIT，完整许可已在本文件保留）。本地版本采用
有界背景层而非重复标签／箭头，保留真实文本、语义、现有伪元素与布局，覆盖 bare button
及键盘焦点。原生标题栏、disabled／aria-disabled、危险／审批／权限确认面显式排除；
减少动效／透明度、高对比及强制颜色下不启用。只在单次悬停／焦点过渡中运行，不常驻绘制。

The Reflective Card adaptation ports only the pinned PLATE lighting equations to
one shared 96×64 Canvas2D-generated PNG, with no per-card renderer, media sampling
or frame loop. The Interactive Hover Button adaptation retains the pinned Inspira
source's 300ms expanding accent through a background-only operational-control
variant. Labels, handlers, native dimensions and safety/accessibility exceptions
remain local application responsibilities. These are partial source adaptations,
not claims of pixel-identical complete components.

[Cult UI Metal Button官方页面](https://www.cult-ui.com/docs/components/metal-button)
仍仅是金属边缘的视觉参考，不引入 `metal-fx`，不构成其许可声明，不将另节 Cult Code
Block 已核许可外推至它们。这些都是应用渲染器内部材质，不是 Windows Mica／Acrylic
或原生窗口玻璃。局部指针反馈和既有动作组件保留各自范围及出处。

### Adapted background and title sources

The historical background in `apps/desktop/src/renderer/src/lib/floating-lines.ts` ports
the original FloatingLines time progression, sine amplitude, phase and line-spacing
equations from the pinned initial source above. The wave profile is sampled into a
bounded Canvas2D surface. The surrounding day/night filament layers, palette and
composition are local application work, as are the cached-bitmap compositor motion
and lifecycle gates. This adapted layer does not initialize an additional WebGL
renderer. Its running, static, visibility and display-preference behavior is recorded
against the implementation source separately; this notice does not establish desktop,
performance or new-package acceptance. This source and attribution are retained for
the preceding stage; the current persistent Orbit shell uses the three geometry
adaptations documented below, not this FloatingLines layer.

本地流动背景实际移植 FloatingLines 初版的时间、正弦振幅、相位和线间距算法，并适配为
有界的 2D canvas；日／夜 filament 叠层、配色、构图、缓存位图的合成层移动和生命周期门
由本项目另行适配。该层不额外初始化 WebGL。此处登记实际算法来源，运行、静态、可见性
与显示偏好边界按本轮源码另行记录，不代表桌面、性能或新包已验收。

The home title includes source adapted from the pinned GradientText.css above:
the linear-gradient text background, background-clip text, 300% background size,
and the original 0% to 100% to 0% background-position keyframes. The local
implementation is `apps/desktop/src/renderer/src/v139/home-title.css`, applied to
`span.workspace-home__title-gradient` inside the WorkspaceHome heading. The palette,
inline markup and motion gates are adapted for this application; the upstream
blur wrapper and optional border overlay are not included. This records source
provenance and does not establish desktop validation or inclusion in a new package.

首页标题实际适配上述固定版本的 GradientText.css 文字层源码，不属于前述独立实现的指针
效果。仅移植渐变文字背景、文字裁切、300% 背景尺寸和原背景位置关键帧；本项目另行适配
配色、行内标记与动效门，不包含上游模糊外框或可选边框叠层。

### Retained license text

The same complete license text was verified in the upstream `LICENSE.md` at
revisions `c83b5e7e026f003af33ff9ebc3d93afb5c86ad22` and
`7d4233f8e6efa60bfed6f52ef07b12ca6dbe77a9` linked above. It is retained below
for those pinned sources:

MIT + Commons Clause License Condition v1.0

Copyright (c) 2025 David Haz

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, and distribute the Software **as part of an application, website, or product**, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

### Commons Clause Restriction

You may use this Software, including for any commercial purpose, **so long as you do not sell, sublicense, or redistribute the components themselves-whether alone, in a bundle, or as a ported version.**

### No Warranty

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### Newly adapted React Bits scopes

光轨输入区的 Cursor Grid、Electric Border 与推理强度 Option Wheel 固定采用
React Bits [`5427a690fb5f489113f83cbfbde0f29e7f345e0c`](https://github.com/DavidHDev/react-bits/tree/5427a690fb5f489113f83cbfbde0f29e7f345e0c)，
Copyright (c) 2026 David Haz，按该版
[LICENSE.md](https://github.com/DavidHDev/react-bits/blob/5427a690fb5f489113f83cbfbde0f29e7f345e0c/LICENSE.md)
的 **MIT + Commons Clause License Condition v1.0** 保留版权与条件；其完整2026条款与下方
保留文本一致，不是纯MIT，也不作为独立组件库、素材包或托管工具分发。
本节仅登记实际源码适配范围，不代表新桌面视觉、性能或整包发布验收通过。

Orbit's composer Cursor Grid, Electric Border and reasoning Option Wheel use
React Bits revision [`5427a690fb5f489113f83cbfbde0f29e7f345e0c`](https://github.com/DavidHDev/react-bits/tree/5427a690fb5f489113f83cbfbde0f29e7f345e0c),
Copyright (c) 2026 David Haz, under that revision's
[MIT + Commons Clause License Condition v1.0](https://github.com/DavidHDev/react-bits/blob/5427a690fb5f489113f83cbfbde0f29e7f345e0c/LICENSE.md).
Its complete 2026 terms match the retained text below; this is not plain MIT or
a standalone component-library, asset-pack or hosted-tool distribution. These
are source-scope records, not a new desktop visual, performance or release pass.

`components/OrbitComposerEffects.tsx`与`lib/orbit-composer-effects.ts`从该版
[CursorGrid.tsx](https://github.com/DavidHDev/react-bits/blob/5427a690fb5f489113f83cbfbde0f29e7f345e0c/src/ts-default/Animations/CursorGrid/CursorGrid.tsx)
及配套CSS适配光标径向smoothstep激活、短暂保持与淡出；从
[ElectricBorder.tsx](https://github.com/DavidHDev/react-bits/blob/5427a690fb5f489113f83cbfbde0f29e7f345e0c/src/ts-default/Animations/ElectricBorder/ElectricBorder.tsx)
及配套CSS适配首尾连续的周期梯度噪声、多频双线及圆角周界。允许动效的空闲间隔保留
静态主题网格与双线，
交互最多唤醒900ms、24Hz／节能12Hz；1440×640、DPR1、最多512段周界采样的
Canvas2D、缓存几何、材质、生命周期门与清理均为本地实现，不移植上游WebGL2着色器、
整套渲染器或新增GPU依赖。流式／运行、隐藏、视口外、减少动效、静态背景及电源门控
暂停动态层；装饰不接管文本输入、选区、发送、停止或审批命中。

`components/OrbitComposerEffects.tsx` and `lib/orbit-composer-effects.ts` adapt
CursorGrid's radial smoothstep activation, hold and fade, and ElectricBorder's
wrapped periodic gradient noise, multi-frequency double strands and rounded
perimeter from the pinned sources and companion CSS above. When eligible, the
theme grid and double outline remain static between finite interactions, capped at 900ms and
24fps, or 12fps in economy mode. The local Canvas2D implementation caps its raster
at 1,440 by 640, DPR1 and 512 perimeter samples, with cached geometry, local
material, lifecycle gates and disposal. It does not import the upstream WebGL2
shaders, full renderer or a new GPU dependency. Busy/streaming, hidden, offscreen,
reduced-motion, static-background and power gates pause the dynamic layer;
decoration does not own textarea, selection, send, stop or approval input.

`components/ReasoningOptionWheel.tsx`与`lib/reasoning-option-wheel.ts`从该版
[OptionWheel.tsx](https://github.com/DavidHDev/react-bits/blob/5427a690fb5f489113f83cbfbde0f29e7f345e0c/src/ts-default/Components/OptionWheel/OptionWheel.tsx)
及配套CSS适配圆弧排布和帧率无关的指数平滑，仅展示模型实际支持的推理档位。
真实listbox／option语义、方向键／Home／End、仅聚焦时滚轮、拖动、窄窗portal、
最多280ms过渡、立即本地选择和既有串行持久化队列连接为本地实现；不移植音效、
循环虚构档位、外部运行时或持续空闲帧循环。它仅替换光轨样式的推理控件，简约仍用
既有BalanceSlider；不更改会话／模型选择的存储协议，也不监听textarea的IME事件。

`components/ReasoningOptionWheel.tsx` and `lib/reasoning-option-wheel.ts` adapt
the pinned OptionWheel's circular placement and frame-independent exponential
smoothing, using only reasoning levels actually supported by the selected model.
The real listbox/option semantics, arrows/Home/End, focus-only wheel, pointer
dragging, narrow-window portal, bounded 280ms transition, immediate local choice
and connection to the existing serialized persistence queue are local work. No
audio, invented looping levels, external runtime or continuous idle frame loop
is included. This replaces only Orbit's effort control; Simple retains the
existing BalanceSlider. It does not change the session/model storage protocol
or subscribe to textarea IME events.

本轮简约背景的 `lib/workbench-cubes.ts` 从上述2025固定版Cubes适配径向距离到双轴倾斜的
响应、自动游走吸引点及径向反馈。Three数学预投影、有限灰阶Canvas图集、局部重绘、
宿主预算与清理是本地实现，不使用原DOM／GSAP，也不借当前HEAD的WebGL2与门控能力
为历史源背书。它替换简约此前的FlickeringGrid，旧阶段来源与收据继续保留。
本地实现共用窗口显示帧时钟：完整预算且确认接电时目标60Hz；宿主受限、
电池／未知电源、低性能、减少动效或隐藏时目标30Hz。两档都按固定62个CSS像素的间距平铺，最多同时更新266／140个活动格，另清除上一帧退出活动区的格子。输入、滚动、历史和审批
不暂停，减少透明度、高对比、强制颜色或关闭动效时静止。48角度图集、脏格重绘、真实间隔推进、
压力先减活动格数与电源迟到回执保护均是本地工程，不是上游渲染器或实测帧率声明。

The Simple background in `lib/workbench-cubes.ts` adapts the pinned 2025 Cubes
radius-to-dual-axis response, wandering attractor and radial feedback. Three.js
math projection, the finite grayscale Canvas atlas, changed-cell painting and
host-budget/cleanup behavior are local work, not the historical DOM/GSAP renderer
or the current upstream WebGL2 implementation. It replaces Simple's preceding
FlickeringGrid; the earlier source and receipts remain historical records.
The local implementation shares the window's display-frame clock: a full budget
with confirmed AC targets 60Hz; constrained hosts, battery or unknown power,
low-end hardware, reduced motion or hidden state target 30Hz. Both tile a fixed
62-CSS-pixel grid. Only the active-cell budget changes (266 or 140), plus cleanup
of previously active tiles. Typing, scrolling, history and approvals do not pause it; reduced
transparency, high contrast, forced colors or motion-off make it static. The
48-angle atlas, dirty-cell painting, real-elapsed motion, active-cell pressure
response and late power-receipt protection are local engineering, not the upstream
renderer or a measured frame-rate claim.

此前实验阶段的双主题Code／Work／Chat导航 `components/AgentModeSwitcher.tsx`／`.css` 从
上述2026固定版PillNav适配圆形填充扩张及双层文字翻面。该阶段来源保留为历史；当前追加
改为下述GooeyNav，不把两者描述为同时存在的主要导航。原PillNav阶段选中
胶囊用本地transform过渡；不移植上游logo、折叠菜单、入场编排或弹簧rAF，不新增动画
依赖。原模式切换、权限及键盘语义保留。此处为来源和源码范围，不宣称新桌面视觉验收通过。

The preceding Code/Work/Chat navigation in `components/AgentModeSwitcher.tsx` and
its CSS adapted circular fill expansion and the two-face label roll from the fixed
2026 PillNav source in both styles. That source is retained historically; the
additional stage replaces it with GooeyNav below, not two primary navigations. The
preceding selected pill used a local transform transition. No upstream logo, mobile menu,
entrance sequence, spring-rAF controller or new animation dependency is included.
Existing modes, permissions and keyboard semantics remain. These are provenance
and source-scope statements, not a new desktop visual pass.

`lib/home-title-visuals.ts`与`v139/home-title-visuals.css`从上述2026四文字来源局部适配：
Tech为轮廓／填充、四带错峰裁切及有限导引，Blur为10→5→0px模糊与-32→5→0y，
Stroke为真实SVG dash绘制后填充，Particle为Canvas文字alpha采样后的确定性散开／聚拢。
不包含完整可拖拽Tech Canvas、GSAP、Motion、持续idleDrift或pointer spring。每段
最多96字素，粒子最多1200个、1024×256位图、30Hz；时长与完成清理由本地控制。
自然折行、ResizeObserver取消、完整语义标题、日夜重启和随机袋调度均为本地应用逻辑。

`lib/home-title-visuals.ts` and `v139/home-title-visuals.css` locally adapt glyph
outline/fill, staggered four-band clipping and finite guides from Tech; blur/offset
reveal from Blur; real SVG dash/fill drawing from Stroke; and alpha-sampled,
deterministic Canvas scattering/gathering from Particle. They do not bundle the
full draggable Tech Canvas, GSAP, Motion, persistent idle drift or pointer spring.
The local effects cap text at 96 graphemes and particles at 1,200 on a 1,024×256
bitmap/30Hz. Timings, disposal, natural wrapping, resize cancellation, semantic
text, palette restarts and the random-bag scheduler are application work.

`components/FolderGlyph.tsx`与`FileTree.css`仅将2026 Folder的翻盖与纸页扇形适配为
18×17px的`aria-hidden`装饰，跟随项目树、审查树和会话工作区组既有按钮的
`aria-expanded`。不引入上游拖放、文档页预览或Zoom，Git分支模式仍用分支图标。

`components/FolderGlyph.tsx` and `FileTree.css` adapt only the 2026 Folder's hinged
cover and paper fan as an 18×17px aria-hidden decoration, following existing
directory buttons in the project/review trees and session workspace groups. The
original buttons own expansion. Upstream drag/drop, page preview and zoom are
not included, and Git branch mode retains its branch icon.

`ImageStudioDriftWall.tsx`及`lib/image-studio-drift-wall.ts`适配2026 DriftWall的
round-robin列、黄金比速度差、交错方向／相位和透视。5列×3项×5份共75个装饰img
复用下方3份Met CC0预览，CSS合成移动而非上游逐帧RAF；无focus-tile、外链、新网络
素材、Canvas或WebGL。仅两主题未创建画布的生图入口挂载，创建后卸载；可见性、
运行、输入、滚动、动效与电源门属于本地应用实现，不将其称作上游性能保证。

`ImageStudioDriftWall.tsx` and `lib/image-studio-drift-wall.ts` adapt the fixed
2026 DriftWall's round-robin columns, golden-ratio speed variation, alternating
directions/phases and perspective. Five columns × three items × five copies
produce 75 decorative images reusing the three Met CC0 previews below, moved
through CSS rather than upstream per-frame RAF. No focus tile, external links,
new remote media, Canvas or WebGL is included. It mounts only in the no-canvas
Image Studio in both themes and unmounts when a canvas is created. Visibility,
run/input/scroll, motion and power gates are local work, not upstream guarantees.

### Retained 2026 license text

The following complete text was read from [LICENSE.md at the fixed 2026 revision](https://github.com/DavidHDev/react-bits/blob/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/LICENSE.md).
It applies to the new sources explicitly pinned to that revision, separately from
the retained 2025 sources above. This notice does not license the components as a
standalone component library or establish overall distribution approval.

以下完整条款对应明确固定在2026版本的新增来源，不把它与上方保留的2025全文混为
同一版本，也不将组件作为独立组件库分发或声称整包法律核准。

MIT + Commons Clause License Condition v1.0

Copyright (c) 2026 David Haz

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, and distribute the Software **as part of an application, website, or product**, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

#### Commons Clause Restriction

You may use this Software, including for any commercial purpose, **so long as you do not sell, sublicense, or redistribute the components themselves-whether alone, in a bundle, or as a ported version.**

The same restriction covers the React Bits tools (Background Studio, Texture Lab, Shape Magic, Center Stage, Sound Lab and any tools added later) and the sounds in the sound library. **You may not sell, sublicense, or redistribute the tools or the sounds themselves, or offer the tools or a substantially similar copy of them as a hosted service-whether alone, in a bundle, or as a ported version.**

What you make with the tools is yours to use. You can use exported code, images, videos, and audio files in any personal or commercial application, website, or product, including paid ones. **You may not sell or redistribute the exports on their own, either individually or as the product itself, such as a sound, texture, background, or template pack.**

#### No Warranty

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Orbit persistent 2D background geometry adaptations

光轨的 Web Threads、Ghost Fibers、Aero Shards 三种常驻 2D 场景由本地
`apps/desktop/src/renderer/src/lib/orbit-background-scenes.ts` 适配，不是只引用名称的
效果清单。React Bits 固定为 `DavidHDev/react-bits@f6ca0448b525380bf8ee724df0dbe368cf3aaaac`：
[WebThreads.tsx](https://github.com/DavidHDev/react-bits/blob/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/Backgrounds/WebThreads/WebThreads.tsx)
的多节点收束包络、交错镜像与线程相位；
[GhostFibers.tsx](https://github.com/DavidHDev/react-bits/blob/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/Backgrounds/GhostFibers/GhostFibers.tsx)
的多正弦中心线、随深度变化的扭带宽度与纤维横截面；以及
[AeroShards.tsx](https://github.com/DavidHDev/react-bits/blob/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/Backgrounds/AeroShards/AeroShards.tsx)
的分层轨迹与多边形碎片思想。上述采样部分保留 David Haz 的 **2026 MIT + Commons Clause**
完整许可，见本文前方的对应全文；不是纯 MIT，也不允许将适配组件或背景素材包单独再分发。

The local `orbit-background-scenes.ts` adapts actual geometry, not only component names, from
the pinned React Bits revision above: WebThreads' multi-node pinched envelope, alternating
mirroring and thread phases; GhostFibers' multi-sine centerline, depth-varying twisted width
and fiber cross-section; and AeroShards' layered paths and polygon-shard geometry. The
sampled portions retain David Haz's complete **2026 MIT + Commons Clause** text reproduced
above. This is not plain MIT or permission to redistribute component/background packs.

Aero Shards 同时核对并适配
`vinayakkulkarni/nxui@cdcade414e86e6ce71783f9fda19d31410570cbb` 的
[aero-shards-math.ts](https://github.com/vinayakkulkarni/nxui/blob/cdcade414e86e6ce71783f9fda19d31410570cbb/registry/new-york/aero-shards/aero-shards-math.ts)
与[官方说明](https://github.com/vinayakkulkarni/nxui/blob/cdcade414e86e6ce71783f9fda19d31410570cbb/content/docs/backgrounds/aero-shards.md)：
采样五层斜向带路径、确定性随机、三至五角碎片外形及尺寸变化。官方说明明确标注
“Ported from React Bits”。NxUI 自有部分保留 Vinayak Kulkarni 的 MIT 许可全文（见后文），
不会取代或解除所继承 React Bits 部分的 MIT + Commons Clause 条件。未引入 NxUI/Vue
运行时、`vgpu`、完整上游 WebGPU/WebGL 着色器、bloom 或真实折射管线。

Aero Shards also samples the five diagonal layer paths, deterministic random sequence,
three-to-five-corner outlines and size variation from the pinned NxUI math source above.
Its official documentation explicitly credits a port from React Bits. The NxUI-owned
portions retain Vinayak Kulkarni's complete MIT text below; that grant does not replace or
remove inherited React Bits conditions. No NxUI/Vue runtime, `vgpu`, full upstream
WebGPU/WebGL shaders, bloom or physically refracted rendering pipeline is imported.

三个场景使用本地固定768×432 Canvas2D：普通预算下Web Threads为18线程×72线段，
Ghost Fibers为3扭带×14纤维×48线段，Aero Shards为84个确定性碎片，目标60Hz。
精简预算为9线程×48线段、3×7×32线段或42碎片，目标30Hz且继续实际运动。固定波形项、
共享扭带投影、碎片轨迹与轮廓及主题渐变缓存为本地优化，不逐帧分配几何对象。
本地`orbit-frame-clock.ts`以单个共享显示帧回调调度，保留期限相位但不追补迟到帧。
真实间隔推进、单次运动间隔250ms上限、压力3次先减半几何及90健康帧恢复亦为本地实现。
`WorkbenchField.tsx` 的 `OrbitBackdrop` 在应用壳层单独挂载，
`orbit-backdrop-lifecycle.ts` 不订阅输入、滚动、焦点、浮层、忙碌或历史暂停；
这些状态不会把本层换成静帧。系统减少动效／透明度、对比度／强制颜色、低性能设备、
电池、宿主非完整预算和隐藏状态仅降档；代码不主动冻结，后台实际调度仍可能受 Chromium
与操作系统节流或暂停显示帧回调。显式关闭动效或静态背景才停止循环，关闭独立3D不关闭该Canvas2D层。
持久 renderer seed 与会话键稳定选定场景，无会话时使用工作台键。日夜色板、阅读面、
帧预算、会话归属和生命周期均为 Mingshen 适配，不宣称与上游 GPU 演示逐像素相同，
也不将调度目标称为实际帧率或性能验收。

The bounded 768×432 Canvas2D renderer uses 18 threads × 72 segments, three ribbons ×
14 fibers × 48 segments, or 84 deterministic shards targeting 60Hz on its normal budget.
Economy reduces this to 9 threads × 48 segments, 3×7×32 segments or 42 shards targeting
30Hz with actual motion. Cached wave terms, shared ribbon projections, shard
trajectories/outlines and theme gradients are local optimizations without per-frame
geometry objects. The app-authored shared display-frame clock retains deadline
phase without replaying late frames. Real-elapsed motion capped at 250ms per update,
geometry reduction after three pressure samples and recovery after 90 healthy frames
are also local adaptations.
The shell mounts one independent `OrbitBackdrop`; its lifecycle does not subscribe to
input, scrolling, focus, overlays, busy or history pauses and does not substitute a still
image for those states. Reduced motion/transparency, contrast/forced colors, low-end
devices, battery, non-full host budgets and hidden state lower quality/rate rather than
freezing it. Chromium or the operating system may further throttle or suspend hidden display-frame callbacks.
Only explicit motion-off/static-background stops the loop; disabling separate 3D does
not disable this Canvas2D layer. A persisted renderer seed and conversation key select
the scene, with a workbench key when no conversation is selected. Local palettes, reading
surfaces, frame budgets, ownership and lifecycle are application adaptations, not
pixel-identical upstream GPU demos or a claim that target scheduling is measured performance.

每个光轨场景另保留现有 Inspira UI ParticlesBg 附加层，固定
`unovue/inspira-ui@cc384ec9d240bbbadb6b8e7375d20d3657f071a7` 的
[ParticlesBg.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/particles-bg/ParticlesBg.vue)。
实际采样边缘距离透明度与鼠标磁性/缓动算法，保留其 MIT、rahulv.dev 署名及上游
Magic UI / Prodromos Pantos归属。附加层普通预算为48粒子、目标30Hz，
精简预算为24粒子、目标24Hz并继续运动；精简不注册指针磁性跟随。最新指针用标量保存、
边界在resize后缓存，位移与吸引阻尼按真实间隔归一化，单次运动间隔上限250ms；持续压力
先减半粒子数。这些及共享显示帧时钟为本地适配。该层与三场景
共用上述常驻生命周期，历史不再强制静帧，颜色消费同一套主题 token。旧 FloatingLines、filaments、spectrum 图片背景
不再挂入本轮光轨工作区；历史来源与许可仍保留。

Each scene retains the existing Inspira UI ParticlesBg overlay, sampling
edge-distance alpha and pointer magnetism/easing from the pinned source above. Its MIT
notice, rahulv.dev copyright and upstream Magic UI / Prodromos Pantos credits remain.
The normal overlay uses 48 particles targeting 30Hz; economy uses 24 targeting 24Hz
and keeps moving without registering pointer magnetism. Scalar latest-pointer
coordinates, resize-cached bounds, elapsed-normalized movement/attraction with a
250ms update cap, pressure-driven population reduction and the shared display-frame
clock are local adaptations. It shares the persistent
lifecycle above, no longer forces history to a cached still, and uses shared palette
tokens. Legacy FloatingLines, filament and spectrum image backgrounds no longer mount
in this Orbit workbench iteration; their historical attribution remains.

## Additional experimental component provenance

以下固定源登记服务于1.3.91追加实验，不是桌面、性能或发布通过声明。React Bits按各自
2025／2026固定版保留完整 **MIT + Commons Clause**，不是纯MIT；NxUI的根MIT不取消其
移植组件的继承来源和条件。实际适配范围、未移植能力和本机验收分别记录。

The fixed sources below support the additional 1.3.91 experiment, not a desktop,
performance or release pass. The complete retained **2025/2026 MIT + Commons Clause**
above covers the corresponding pinned React Bits portions; it is not plain MIT. NxUI's root MIT does
not remove inherited attribution or conditions from ported components. Local
adaptation scopes, omitted capabilities and acceptance are recorded separately.

### React Bits additional fixed sources

Unless explicitly marked historical, React Bits paths in this subsection use
[`f6ca0448b525380bf8ee724df0dbe368cf3aaaac`](https://github.com/DavidHDev/react-bits/tree/f6ca0448b525380bf8ee724df0dbe368cf3aaaac),
2026-12-02, Copyright (c) 2026 David Haz, with the complete 2026 terms above.

- [ElectricLogo.tsx](https://github.com/DavidHDev/react-bits/blob/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/Animations/ElectricLogo/ElectricLogo.tsx)
  and its companion CSS: raster coverage, edge sampling and bowed luminous arcs.
  The local startup adaptation uses a bounded Canvas2D around Mingshen's existing
  atom artwork, not upstream OGL/SDF shaders or demo third-party brand logos.
  Its 144×144 raster, at most 384 edge samples and three 13-point arcs run at
  up to 24fps for no more than five seconds under confirmed AC/full shared-flow
  eligibility. Readiness never waits for animation; the original image remains.
- [CountUp.tsx](https://github.com/DavidHDev/react-bits/blob/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/TextAnimations/CountUp/CountUp.tsx):
  ref-based presentation and normalized-exponential progression, adapted into
  local 360ms transitions for real ContextMeter percent/token values without
  Motion or a React-state frame loop. First values display directly; session,
  provider, model or source changes and running/reduced-motion states settle
  immediately. Unknown stays “—”, not zero or fabricated supplier measurement.
- [Dither.tsx](https://github.com/DavidHDev/react-bits/blob/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/Backgrounds/Dither/Dither.tsx)
  and CSS: the pinned source is native WebGL2, not the older R3F demo. The local
  empty-Studio variant adapts ordered Bayer thresholds and four-level
  quantization into an original bounded 160×96 Canvas2D wave field, capped at
  30fps/full or 12fps/confirmed-AC economy. It does not ship the complete
  upstream WebGL2 shader pipeline, R3F or a new graphics dependency.
- **Historical** [GooeyNav.tsx](https://github.com/DavidHDev/react-bits/blob/c83b5e7e026f003af33ff9ebc3d93afb5c86ad22/src/ts-default/Components/GooeyNav/GooeyNav.tsx)
  and CSS at `c83b5e7e026f003af33ff9ebc3d93afb5c86ad22`, Copyright (c) 2025
  David Haz, use the complete **2025** MIT + Commons Clause above. The local
  `agent-mode-gooey.ts` adapts radial particle start/end positions, scale timing
  and particle/point keyframes into ten deterministic particles, at most 820ms,
  a 32px pill and SVG alpha merging. It replaces PillNav on the real controlled
  mode buttons. It does not use the researched 2026 WebGL2 SDF renderer,
  introduce an extra navigation or replace mode/permission/keyboard behavior.
- [ThoughtLine.tsx](https://github.com/DavidHDev/react-bits/blob/f6ca0448b525380bf8ee724df0dbe368cf3aaaac/src/ts-default/Micro/ThoughtLine/ThoughtLine.tsx)
  and CSS: local sheen/glyph-pulse material on actual no-body waiting and
  streamed-reasoning summaries. Real run/approval/question/tool/stop states
  replace demo automatic completion; the existing elapsed label is reused,
  without Motion, Hugeicons, fake steps or an extra clock. Full reasoning/native
  details and history remain; body/tool/approval/compaction/terminal states,
  offscreen/hidden conditions and display preferences stop the decoration.

These fixed upstream examples use OGL, Motion or Hugeicons in differing scopes;
those example dependencies are not automatically dependencies of this product.
In particular, upstream `ogl@1.0.11` metadata says **Unlicense**, not MIT. Local
adaptations using existing Canvas/DOM/CSS/Lucide code must not be described as
shipping those packages. No rights to upstream demo Apple, Tesla or OpenAI
marks, Unsplash/Picsum images or unrelated fonts are inferred from the code terms.

### NxUI and inherited component sources

Harness Dashboard 的桌面电脑插画取自下列固定 NxUI 修订的
[`public/library/desk-computer.svg`](https://github.com/vinayakkulkarni/nxui/blob/cdcade414e86e6ce71783f9fda19d31410570cbb/public/library/desk-computer.svg)，
并使用同版
[`DeskComputer.vue`](https://github.com/vinayakkulkarni/nxui/blob/cdcade414e86e6ce71783f9fda19d31410570cbb/registry/new-york/desk-computer/DeskComputer.vue)
的日夜颜色 token。原始 SVG 的 SHA-256 为
`26e48f1bd4330e60c63892faa44489777bb54e23ff86bf3354d5f26dcad551a8`；
本地转换为两张 680 像素宽 WebP，不引入上游 Vue、音效或持续交互引擎。
源文件注明它是 Pin UI Desk Computer 的 MIT 移植版，并注明 Anatomy kit、Ryan 的 MIT 来源。
插画保留的小型上游图形细节不是 Mingshen 的品牌标识，亦不表示这些作者为本产品背书。

The Harness Dashboard desk illustration adapts the pinned NxUI drawing and its
day/night color tokens above into two local 680-pixel-wide WebP images. No upstream
Vue runtime, audio or continuously running interaction engine is shipped. The
source credits the MIT-licensed Pin UI Desk Computer and the MIT-licensed Anatomy
kit by Ryan. Small upstream drawing details are not Mingshen product marks and do
not imply endorsement. NxUI's exact copyright and MIT permission text are retained
later in this subsection.

Pin UI 的固定核对来源为
[`shadcn-labs/Pin-UI@f82ac374118aaea151c0b824c908c024a39c4f3b`](https://github.com/shadcn-labs/Pin-UI/tree/f82ac374118aaea151c0b824c908c024a39c4f3b)。
其 [README](https://github.com/shadcn-labs/Pin-UI/blob/f82ac374118aaea151c0b824c908c024a39c4f3b/README.md)
注明作者 **Rachit Thakur**，
[`app/terms/page.tsx`](https://github.com/shadcn-labs/Pin-UI/blob/f82ac374118aaea151c0b824c908c024a39c4f3b/app/terms/page.tsx)
的授权原文为：
“Every component published on this site is offered under the MIT licence.”
该条款不包含 Pin UI 名称/标记及演示用照片或录像；本地未采用这些演示媒体。
同版
[`components/library/desk-computer/DeskComputer.tsx`](https://github.com/shadcn-labs/Pin-UI/blob/f82ac374118aaea151c0b824c908c024a39c4f3b/components/library/desk-computer/DeskComputer.tsx)
明确把 `public/library/desk-computer.svg` 作为组件图形加载，并说明由 Anatomy kit 构建。
此固定仓库未提供独立的根 LICENSE 或额外版权行，不编造其版权年份或声称存在该文件。

Pin UI credits **Rachit Thakur** as its creator at the fixed revision above and
expressly grants MIT terms for every published component. Its exclusions cover
the Pin UI name/mark and demonstration photographs or recordings, none of which
are used here. The fixed DeskComputer source loads the drawing as a component
asset and identifies the Anatomy kit. The pinned repository supplies no standalone
root LICENSE or additional copyright line; none is invented here. The standard MIT
permission and disclaimer text retained below remains reproduced in full.

Anatomy 的固定许可来源为
[`wheresryan22/anatomy@1482e8469b0a9e0d8cc18ea2740a01423d29ae80/LICENSE`](https://github.com/wheresryan22/anatomy/blob/1482e8469b0a9e0d8cc18ea2740a01423d29ae80/LICENSE)。
以下保留其原始版权、授权与免责全文。

The inherited Anatomy kit retains its exact copyright, permission and disclaimer
from the fixed LICENSE above:

MIT License

Copyright (c) 2026 Ryan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Fixed official source:
[`vinayakkulkarni/nxui@cdcade414e86e6ce71783f9fda19d31410570cbb`](https://github.com/vinayakkulkarni/nxui/tree/cdcade414e86e6ce71783f9fda19d31410570cbb),
2026-12-02. Root [LICENSE](https://github.com/vinayakkulkarni/nxui/blob/cdcade414e86e6ce71783f9fda19d31410570cbb/LICENSE)
is MIT, Copyright (c) 2026-current Vinayak Kulkarni <inbox.vinayak@gmail.com>.

- `registry/new-york/branched-menu/BranchedMenu.vue` and
  `registry/new-york/infinite-spiral/InfiniteSpiral.vue` explicitly credit
  React Bits/David Haz in their documentation. Inherited fixed React Bits
  sources are `src/ts-default/Micro/BranchedMenu/BranchedMenu.tsx` and
  `src/ts-default/Components/InfiniteSpiral/InfiniteSpiral.tsx` at the 2026
  revision above; retain its MIT + Commons Clause for adapted portions.
- `registry/new-york/orbit-images/OrbitImages.vue` explicitly credits React
  Bits. Its inherited `src/ts-default/Animations/OrbitImages/OrbitImages.tsx`
  additionally states **Component created by Dominik Koch**,
  https://x.com/dominikkoch, in both TS and JS source headers. This credit
  remains alongside NxUI/David Haz, not replaced by either.
- `registry/new-york/spiral-3d-slider/Spiral3dSlider.vue` and its shader helpers
  credit **componentry.fun/componentry.dev, Harsh Jadhav**. The underlying
  [`harshjdhv/componentry@12026e250aad985eeaaea01d0710b0e3a13dbd04`](https://github.com/harshjdhv/componentry/tree/12026e250aad985eeaaea01d0710b0e3a13dbd04)
  source is `packages/ui/src/components/spiral-3d-slider.tsx`; its
  [LICENSE](https://github.com/harshjdhv/componentry/blob/12026e250aad985eeaaea01d0710b0e3a13dbd04/LICENSE)
  is MIT, Copyright (c) 2026 Harsh Jadhav. Both notices are retained below.
- `registry/new-york/signature/Signature.vue` is a finite SVG stroke-reveal
  reference. The local Haiming signature uses original pen paths, not the
  upstream Lastoria font, OpenType parser or external font fallback. No font
  redistribution rights are inferred from these repositories' code licenses.

Local `ImageStudioEmptyBackground` chooses one of five variants only at a
committed empty-Studio entry, using a no-repeat shuffle bag. DriftWall remains
one variant, with at most 75 decorative images. InfiniteSpiral and OrbitImages
adapt bounded wrapped/sinusoidal or elliptical/perspective geometry into 15
local image nodes and 121 WAAPI keyframes, not full upstream interactive
galleries. Spiral3DSlider adapts helical placement, wrapped travel and curved
cards into a lazy Three scene: 15 planes, shared 12×1 geometry, three bundled
textures, DPR≤1.25 and at most 30fps on confirmed-AC full. Economy does not
load Three and keeps a static fallback; disabling 3D also retains the same
mode's static cards without rerolling. It is not the complete
upstream shader slider. Static DOM remains when graphics cannot run; context
loss stops RAF, and eligible restoration may restart it. All image variants
reuse the three Met CC0 assets credited above, with no demo/remote image
requests. Runtime gates and unmount disposal of WAAPI/RAF, observers, textures,
materials, geometry and renderer are local product integration, not an
upstream performance guarantee.

NxUI retained MIT license:

MIT License

Copyright (c) 2026-current Vinayak Kulkarni <inbox.vinayak@gmail.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

componentry retained MIT license:

MIT License

Copyright (c) 2026 Harsh Jadhav

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### Cult UI Code Block and Organic Button

Source:
[`nolly-studio/cult-ui@d71b1428b811c2779d46ea41b7ef8c9f9c9991c2`](https://github.com/nolly-studio/cult-ui/tree/d71b1428b811c2779d46ea41b7ef8c9f9c9991c2),
`apps/www/registry/default/ui/code-block.tsx`, with the fixed
[`LICENSE.md`](https://github.com/nolly-studio/cult-ui/blob/d71b1428b811c2779d46ea41b7ef8c9f9c9991c2/LICENSE.md).
The ordinary-conversation fenced-code adaptation uses a nested bordered reading
surface, compact language header, horizontal overflow and accessible clipboard
feedback. Optional line numbers are generated on request. It preserves Mingshen's
sanitized Markdown/cache pipeline and existing copy control; upstream Motion,
fake tabs, editor and heavyweight syntax packages are not included.

The 1.3.92 solid-theme action button additionally adapts the ascending/descending
SVG wall paths and split-surface structure from
[`apps/www/registry/default/ui/organic-button.tsx`](https://github.com/nolly-studio/cult-ui/blob/d71b1428b811c2779d46ea41b7ef8c9f9c9991c2/apps/www/registry/default/ui/organic-button.tsx)
at that same fixed revision. The public
[`organic-button.json`](https://cult-ui.com/r/organic-button.json) registry read on
2026-12-04 has UTF-8 response SHA-256
`9185ed14dba544db5308ee6f06cc16063115e12d4fbf0751d880d9d679392e74`;
its component content matches that fixed source after line-ending/trailing-space
normalization. `SolidActionButton.tsx` and its CSS supply the existing application's
native button semantics, sizing, palette and finite hover feedback. Upstream
Radix Slot, CVA, link wrapper, demo labels and runtime dependencies are not copied
or added. The following complete Cult UI MIT notice applies to both adaptations.

MIT License

Copyright (c) 2023 Jordan-Gilliam

Permission is hereby granted, free of charge, to any person obtaining a copy of this
software and associated documentation files (the "Software"), to deal in the Software
without restriction, including without limitation the rights to use, copy, modify,
merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE
OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Inspira UI visual source adaptations and licenses

The Inspira UI sources linked above are pinned to
`cc384ec9d240bbbadb6b8e7375d20d3657f071a7` in the official
[unovue/inspira-ui repository](https://github.com/unovue/inspira-ui/tree/cc384ec9d240bbbadb6b8e7375d20d3657f071a7).
They use the root [MIT license](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/LICENSE)
retained below. The [official Typewriter Text page](https://inspira-ui.com/docs/en/components/text-animations/typewriter-text)
and the fixed documentation identify these components; their upstream credits are
preserved separately from the application's local adaptations.

### Adaptation scopes

The title implementation in
`apps/desktop/src/renderer/src/lib/home-typewriter.ts` adapts Typewriter Text's
single-text incremental `setTimeout` sequence, reset and unmount cancellation.
It does not include the Vue component, `motion-v` cursor, deletion or text-array
rotation. The local implementation segments graphemes with `Intl.Segmenter`,
limits the introduction to at most 40 typing updates and writes only the title's
local DOM text. `WorkspaceHome.tsx` and `v139/home-title.css` provide a hidden
full-title sizing layer and a complete screen-reader title. Local lifecycle and
display-preference gates share the flow state and restore the complete static
title when animation is suspended. The GradientText adaptation and its separate
React Bits license remain as recorded above.

The preceding experimental stage adapted FlickeringGrid's probabilistic per-cell
opacity updates into a small scheduled grid with unchanged pixels retained. This
grid is no longer the current Simple background; Cubes replaces it. The source
and license record are retained for that earlier stage. The current
`apps/desktop/src/renderer/src/lib/workbench-pattern.ts` adapts ParticlesBg's edge-distance alpha
remapping and magnetism/ease interpolation for the local particles. Particle
counts, bounds, palette, normal/economy cadence, pointer scope, explicitly static presentation and
lifecycle gates are application adaptations. These are selected algorithm
adaptations; the upstream Vue components and their complete animation loops are
not bundled. Source attribution does not establish desktop, performance or
new-package acceptance.

`WorkspaceHome.tsx`, `components/OrbitActionEffects.tsx`,
`lib/orbit-action-glass.ts` and `v139/orbit-actions.css` adapt selected action
feedback from GradientButton, InteractiveHoverButton and ShimmerButton. The local
effects retain a rotating conic-gradient rim, expanding hover mark with translated
text, and a translated/rotating shimmer track. GlowBorder contributes the masked
radial border-light background and its background-position timeline; LiquidGlass
contributes its three RGB displacement branches, channel color matrices and screen
blends. The displacement image is replaced by the locally adapted Snell RG map.
They are applied to the two home launch actions and first non-compact starter,
with local colors, finite feedback timing and lifecycle gates.
The refraction map has the separate LiquidGlassUI/Snell attribution below. The
decoration does not filter the real button text.

`WorkspaceHome.tsx` and `v139/home-title.css` also adapt FlipWords' split-letter
entrance and `FadeInLetter` opacity, 10px Y-offset and 8px blur keyframes for the
real current mode label. Automatic word-array rotation is not used. RadiantText's
clipped-background sweep timeline is adapted to the adjacent product wordmark as
a single sweep, separately from the heading's Typewriter Text and GradientText.
The local introduction and flow/display-preference gates bound these effects.

`components/CreativeWorkstationReveal.tsx`, its local CSS and
`lib/creative-workstation-reveal.ts` adapt BlurReveal's opacity, blur, Y-offset and
per-child entrance delay for the existing Creative Workstation title and real
template-count subtitle. The React host retains the complete text and layout;
the local one-time Web Animations sequence uses 320ms duration and 60ms child
stagger, then removes the animation. Local run, visibility, motion, static and
display-preference gates settle the text immediately. The upstream Vue wrapper,
Motion runtime and an indefinite reveal loop are not included.

`components/CommandPalette.tsx` and `components/CommandPalette.css` adapt Text
Highlight's `background-expand` background-size keyframes for actual query matches
in command names, file names and paths. The local 180ms CSS treatment marks only
matched text and uses no JavaScript animation loop. The upstream text-color
animation and Vue wrapper are not included.

`components/ComposerControls.tsx` and its CSS adapt BalanceSlider's split track
and FileUpload/FileUploadGrid's lifted tile and grid decoration to the existing
composer controls. Model effort uses the model's discrete levels, an accessible
slider with pointer capture and keyboard controls, and a button disclosure on
narrow layouts. The local balance beam tips with the selected level; its pointer
target remains horizontal. The attachment action calls the existing native picker. The
local adaptation does not add file reading, an independent drop queue, Vue or a
Motion dependency. Quick Chat retains its existing hidden effort control, and
local motion/contrast gates remove movement or flatten the decoration.

`components/ComposerPromptEffects.tsx`, its CSS and
`lib/composer-prompt-effects.ts` adapt VanishingInput's placeholder rotation and
submission-disappearance interaction around the existing `ChatView.tsx` textarea.
Visible idle empty input visits each prompt on a 4.2-second schedule for one cycle,
then stops its rotation timer. After the existing send and draft acceptance, the
same session's empty composer may show one 420ms CSS disappearance, bounded to
96 graphemes and at most 12 pieces. This acknowledges input acceptance, not task
success, and does not delay sending. Input/IME, session changes, unmount, hiding and
motion/contrast preferences cancel the effects. Running disables placeholder
rotation while preserving only the single foreground acknowledgement. The upstream
800 by 800 canvas text scan and requestAnimationFrame particle loop are not used.

The existing React project tree and Diff tree in `components/WorkspacePanel.tsx`
and `components/ReviewFileTree.tsx`, with `FileTree.css` and
`FileTreeNavigation.ts`, adapt File Tree's selection/expansion states, Lucide
open/closed-folder presentation and 1px ancestor guide-line structure. Keyboard
navigation, bounded paging and visible-row virtualization in the local project
tree are application work. The upstream Vue tree components and component-library
runtime are not dependencies. This source record does not establish completion or
desktop validation of those workflows.

`components/StartupStepList.tsx` and its CSS adapt Multi Step Loader's mapped
step-list presentation, completed/active/pending check, spinner and outline icons,
and optional completion text. The local startup hosts supply actual completion
state; the concurrent Promise helper in `lib/startup-progress.ts` is local
application logic, not duration-based progress. The upstream 1500ms/defaultDuration
advancement, Vue watch/action mechanism, whole-list translation, distance-based
opacity, overlay blur and close button are not included. The local list retains
only a CSS spinner while a step is actually active and a 180ms color transition,
with static display-preference fallbacks. No upstream keyframes, artificial
waiting period or JavaScript animation loop is used. This source attribution does
not establish startup desktop, performance or new-package acceptance.

`lib/home-video-mask.ts` adapts Video Text's SVG text-to-CSS
`maskImage` / `WebkitMaskImage` technique for an object-cover video layer in the
home title. Unlike the upstream single viewport-sized line, the local mask
follows the actual DOM typography and wrapped lines. Bounded DOM Range/grapheme
measurement, XML escaping and validity checks, fallback behavior and playback
lifecycle are application work, not upstream component logic. The upstream Vue
component and demonstration video are not bundled. The local
`home-title-ink.webm` is generated by `scripts/build-home-title-video.cjs`: 640 by
256, 24fps, 60 frames / 2.5 seconds, without audio, 51,513 bytes, SHA-256
`cf755ace84d913b5c14778b4d714e8c48e94460f4cb9f1914f41fa35f79ee70e`.
It is original local media, not an upstream video or a third-party artwork copy.
This attribution does not establish desktop, visual, performance or new-package
acceptance.

`components/ContextUsageGauge.tsx` and its CSS adapt Animated Circular Progress
Bar's radius-45 circumference and paired `stroke-dasharray` arc geometry. The used
arc starts at -90 degrees; the remaining arc is reversed and starts at 252
degrees, leaving the local gap. `components/ContextMeter.tsx` renders the gauge
only when an occupancy percentage is available. Existing context calculations and
source labels remain authoritative; no unknown value is represented as zero or
as fabricated progress. The local CSS permits a 180ms dash transition only when
not running and motion preferences allow it; running or reduced-motion states
do not animate value changes. Local `<meter>` semantics, palette and preference/forced-color
presentation are application work. No Vue component or JavaScript animation
loop is included, and this source record is not desktop or performance acceptance.

首页标题只适配 Typewriter Text 的单文本逐步定时、重置和卸载取消模式，不包含上游
Vue组件或Motion光标，不使用多文本轮换。本地另加同一句标题的打字／停留／删除循环、
字素分段、每阶段最多40次局部DOM写入、完整标题占位与屏阅文本；这些循环和宿主门控
是本项目的行为适配，当前由随机袋调度与Stroke／Particle分别轮播而不是只循环打字。
生命周期暂停时恢复完整静态标题，重新允许后不补跑漏掉的字符。先前网格和当前粒子
分别适配透明度更新、边界 alpha 和 magnetism/ease 算法；配色、调度、范围及生命周期
由本项目另行适配。Inspira UI 及下列已核得的 MIT 许可分别保留；外部署名不意味着将
Inspira 的许可套用于外站的其他软件。React Bits 的 MIT + Commons Clause 条款另行登记，
以上来源说明不代表桌面、性能或新包已验收。

The heading adapts the pinned Typewriter Text's single-text scheduling, reset and
unmount cancellation, without its Vue component, Motion cursor or multi-text
rotation. The local typing/hold/delete cycle for the same heading, grapheme
segmentation, at most 40 local DOM writes per phase, complete-title sizer and
screen-reader text are application adaptations. Lifecycle pauses restore the
complete title; renewed eligibility does not catch up missed characters. The
current application schedules it in a random bag alongside Stroke/Particle,
rather than running only typewriter cycles. Historical grid/current particle
colors, scheduling, scope and lifecycle remain distinct from the
credited opacity, edge-alpha and magnetism/ease algorithms. Source attribution
does not certify desktop, performance or package acceptance.

The pinned [Typewriter Text documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/text-animations/typewriter-text.md)
credits [Fancy Components Typewriter](https://www.fancycomponents.dev/docs/components/text/typewriter).
The pinned [Flickering Grid documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/backgrounds/flickering-grid.md)
credits [Magic UI Flickering Grid](https://magicui.design/docs/components/flickering-grid).
The pinned [Particles Bg documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/backgrounds/particles-bg.md)
credits [Magic UI particles](https://magicui.design/docs/components/particles) and
[Prodromos Pantos](https://github.com/prpanto) for the Vue/Nuxt port.

The fixed [Interactive Hover Button documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/buttons/interactive-hover-button.md)
credits [Whbbit1999](https://github.com/Whbbit1999) and
[Magic UI Interactive Hover Button](https://magicui.design/docs/components/interactive-hover-button).
The fixed [Shimmer Button documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/buttons/shimmer-button.md)
credits [Magic UI Shimmer Button](https://magicui.design/docs/components/shimmer-button),
and the fixed [Glow Border documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/special-effects/glow-border.md)
credits [Magic UI Shine Border](https://magicui.design/docs/components/shine-border).
The fixed [Flip Words documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/text-animations/flip-words.md)
credits [M Atif](https://github.com/atif0075) and
[Aceternity UI Flip Words](https://ui.aceternity.com/components/flip-words).
The fixed [Radiant Text documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/text-animations/radiant-text.md)
credits [Magic UI Animated Shiny Text](https://magicui.design/docs/components/animated-shiny-text).
The fixed [Blur Reveal documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/text-animations/blur-reveal.md)
credits [Magic UI Blur Fade](https://magicui.design/docs/components/blur-fade).
The fixed [Text Highlight documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/text-animations/text-highlight.md)
credits [Aceternity UI Hero Highlight](https://ui.aceternity.com/components/hero-highlight)
and [Nathan De Pachtere](https://nathandepachtere.com) for the port.
The fixed [Balance Slider documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/input-and-forms/balance-slider.md)
credits [Jhey's CSS-only version](https://x.com/jh3yy/status/1748809599598399792?s=46)
and [Malay Vasa's original concept](https://x.com/MalayVasa/status/1748726374079381930).
The fixed [File Upload documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/input-and-forms/file-upload.md)
credits [kalix127](https://github.com/kalix127) and
[Aceternity UI File Upload](https://ui.aceternity.com/components/file-upload).
The fixed [Placeholders And Vanish Input documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/input-and-forms/placeholders-and-vanish-input.md)
credits [M Atif](https://github.com/atif0075) and
[Aceternity UI Placeholders And Vanish Input](https://ui.aceternity.com/components/placeholders-and-vanish-input).
The fixed [File Tree documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/visualization/file-tree.md)
credits [Magic UI File Tree](https://magicui.design/docs/components/file-tree) and
[kalix127](https://github.com/kalix127) for the port. These credits are retained
with the Inspira source; they do not assign Inspira's MIT license to an external
website's unrelated or separately offered software.
The fixed [Multi Step Loader documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/miscellaneous/multi-step-loader.md)
credits [M Atif](https://github.com/atif0075) and
[Aceternity UI Multi Step Loader](https://ui.aceternity.com/components/multi-step-loader);
the same separation between the retained Inspira source license and external
reference software applies.
The fixed [Video Text documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/backgrounds/video-text.md)
credits [SivaReddy Uppathi](https://github.com/sivareddyuppathi) and states that it
was ported from [Magic UI Video Text](https://magicui.design/docs/components/video-text).
The fixed [Animated Circular Progress Bar documentation](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/content/en/2.components/miscellaneous/animated-circular-progressbar.md)
credits [Magic UI Animated Circular Progress Bar](https://magicui.design/docs/components/animated-circular-progress-bar)
and SivaReddy Uppathi for the port. Neither document pins the original Magic UI
port revision. These credits do not extend Inspira's license to external
software, videos, fonts or other separately offered media; the Magic UI reference
snapshot and retained MIT text below are not asserted to be the original port.

### Inspira UI retained MIT license

The complete text below is retained from the pinned root `LICENSE` linked above.

MIT License

Copyright (c) 2024-2026 rahulv.dev

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### Fancy Components credit and retained MIT license

The upstream Typewriter Text documentation does not identify a Fancy Components
revision for its original port. The [Fancy Typewriter source](https://github.com/danielpetho/fancy/blob/adde0decb77b0e7e12886f9bbdab9eee1660fae5/src/fancy/components/text/typewriter.tsx)
and [root LICENSE](https://github.com/danielpetho/fancy/blob/adde0decb77b0e7e12886f9bbdab9eee1660fae5/LICENSE)
were verified at snapshot `adde0decb77b0e7e12886f9bbdab9eee1660fae5` for this
attribution. This snapshot is a reference for the retained credit and complete
license text, not a claim about the original port's revision.

MIT License

Copyright (c) 2024 Daniel Petho

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### Magic UI credit and retained MIT license

The [Magic UI Dock](https://magicui.design/docs/components/dock) informed the
pointer-distance magnification in the Orbit workspace navigation. Mingshen's
`WorkspaceNavigation.tsx` implements this interaction with fixed-size native
buttons, keyboard focus and pointer-triggered animation frames. The dock uses
the existing Agent and workspace commands. It adds no upstream runtime or assets.

The application changelog in
`apps/desktop/src/renderer/src/components/ChangelogTimeline.tsx` is an independent
implementation. The [Magic UI Changelog Template documentation](https://magicui.design/docs/templates/changelog)
and [Inspira UI Timeline documentation](https://docs.inspira-ui.com/docs/en/components/miscellaneous/timeline)
were consulted only for the ideas of a readable release rail, version navigation
and progressive disclosure. No template or timeline source, assets, sample
release dates or motion runtime was copied, and no new dependency was added.
The records come from this repository's localized changelog documents. This
design-reference credit does not assert that a commercial template is covered
by the open-source MIT license retained below.

The Inspira documentation credits the Magic UI components linked above but does
not pin their original port revisions. The [Magic UI source snapshot](https://github.com/magicuidesign/magicui/tree/2ef6969696aa8ddea19dbaf9a77536285e318694)
and [root LICENSE.md](https://github.com/magicuidesign/magicui/blob/2ef6969696aa8ddea19dbaf9a77536285e318694/LICENSE.md)
were verified at `2ef6969696aa8ddea19dbaf9a77536285e318694` for source attribution
and the complete MIT text below. This reference snapshot does not claim to be
the original revision ported by Inspira UI.

MIT License

Copyright (c) Magic UI

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## LiquidGlassUI and Snell refraction sources and licenses

The local action-edge implementation in
`apps/desktop/src/renderer/src/lib/orbit-action-glass.ts` adapts the surface-profile,
normal, Snell-refraction and rounded-edge displacement-map calculations from
[LiquidGlassUI refraction.ts](https://github.com/Wei-Zhang09/LiquidGlassUI/blob/b3b8c2bd82c3499e96d46e1edaa9a7819a7f5157/packages/web/src/refraction.ts).
That file explicitly identifies the MIT implementation in
[archisvaze/liquid-glass](https://github.com/archisvaze/liquid-glass/blob/dd9e4acdbd614fa4335e51da0540f3b5e5811296/index.html)
as its mathematical source. Both source notices are retained here.

The local map uses 128 profile samples and bounded dimensions of at most
512 by 192 pixels. Map generation is scheduled when eligible and on size changes;
it is not a continuous refraction animation loop. A mounted action retains at most
its own current map, with no global unbounded cache. The displacement applies to a
decorative backdrop layer, with the center neutral and actual button text outside
the filter. Local lifecycle, power-budget, visibility, preference and compatibility gates govern
the effect. This records the selected source adaptation, not adoption of either
complete upstream product or desktop/performance acceptance.

The liquidglassdesign.com gallery and its articles
[/blog/liquid-glass-css-svg.md](https://liquidglassdesign.com/blog/liquid-glass-css-svg.md)
and [/blog/liquid-glass-button.md](https://liquidglassdesign.com/blog/liquid-glass-button.md)
were visual references only. Gallery images and article code are not distributed
or registered here as adopted source.

### LiquidGlassUI retained MIT license

The complete text below is retained from the pinned
[LiquidGlassUI LICENSE](https://github.com/Wei-Zhang09/LiquidGlassUI/blob/b3b8c2bd82c3499e96d46e1edaa9a7819a7f5157/LICENSE).

MIT License

Copyright (c) 2026 Wei-Zhang09

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### Snell implementation retained MIT license

The complete text below is retained from the pinned
[archisvaze/liquid-glass LICENSE](https://github.com/archisvaze/liquid-glass/blob/dd9e4acdbd614fa4335e51da0540f3b5e5811296/LICENSE).

MIT License

Copyright (c) 2026 Archis Vaze

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Image Studio technique references and decorative artwork

`components/ImageStudioEffects.tsx`, `components/ImageStudioEffects.css` and
`lib/image-studio-effects.ts` implement the local image-card feedback and
empty-state image trail independently in React, native DOM and CSS. The following
Inspira UI sources at revision `cc384ec9d240bbbadb6b8e7375d20d3657f071a7` were
consulted for techniques, not copied or adapted as component code:

- [ImageTrailCursor.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/image-trail-cursor/ImageTrailCursor.vue)
  and [trail-variants.ts](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/image-trail-cursor/trail-variants.ts):
  fixed-pool, distance-triggered image trails. The local event-driven implementation
  uses six preallocated image slots, a 72px distance threshold and finite 760ms
  Web Animations, with no perpetual trail frame loop or growing image DOM.
- [CardContainer.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/card-3d/CardContainer.vue),
  [CardBody.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/card-3d/CardBody.vue)
  and [CardItem.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/card-3d/CardItem.vue):
  small pointer-relative perspective feedback.
- [DirectionAwareHover.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/direction-aware-hover/DirectionAwareHover.vue):
  direction-aware presentation. Local entry detection selects the nearest
  normalized edge rather than using the upstream angle calculation.
- [FloatingCard.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/floating-card/FloatingCard.vue):
  small pointer-relative card displacement.
- [GlareCard.vue](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/glare-card/GlareCard.vue):
  glare/foil presentation. The local radial glare and colored foil use local CSS,
  without the upstream 26px SVG texture.

The upstream Card documentation credits Aceternity UI; the Image Trail Cursor
documentation credits Codrops (2023). Those credits are retained as reference
provenance. No upstream Vue, GSAP or `motion-v` component or animation bundle,
demonstration image or Codrops source is included in these local effects. The
ancestral Codrops implementation's license has not been established here, and
this record does not claim that its code has been adopted or licensed for this
application. Local `data-inspira-*` attributes identify the technique mapping,
not an integration of the upstream component bundle. These reference entries are
separate from the actual Inspira source adaptations and retained MIT text above.

Three local decorative artwork previews use official public-domain images from
[The Metropolitan Museum of Art Open Access documentation](https://metmuseum.github.io/),
using the [CC0 1.0 Public Domain Dedication](https://creativecommons.org/publicdomain/zero/1.0/).
Their official collection records and retained credit lines are:

| Local preview | Artist / work / date | Official collection record / credit |
| --- | --- | --- |
| `cypresses.webp` | Vincent van Gogh, *Wheat Field with Cypresses*, 1889 | [Met object 436535](https://www.metmuseum.org/art/collection/search/436535); Purchase, The Annenberg Foundation Gift, 1993 |
| `irises.webp` | Vincent van Gogh, *Irises*, 1890 | [Met object 436528](https://www.metmuseum.org/art/collection/search/436528); Gift of Adele R. Levy, 1958 |
| `venice.webp` | Joseph Mallord William Turner, *Venice, from the Porch of Madonna della Salute*, ca. 1835 | [Met object 437853](https://www.metmuseum.org/art/collection/search/437853); Bequest of Cornelius Vanderbilt, 1899 |

The files are in `apps/desktop/src/renderer/src/assets/image-studio-art/`. They
are center-cropped and resized to 320 by 240 from official public-domain JPEGs,
then encoded locally as WebP; the three outputs total 66,396 bytes. The colocated
`sources.json` preserves the official API, collection page, original/download
image and CC0 URLs, public-domain flags, credit lines, verification time, encoding
parameters and SHA-256 values. `scripts/build-image-studio-art.cjs` produces the
bounded previews. They are decorative references, not generated-image history,
and do not imply museum endorsement. This inventory makes no desktop, visual,
performance or new-package acceptance claim.

## jsonc-parser license

The MIT License (MIT)

Copyright (c) Microsoft

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## smol-toml license

Copyright (c) Squirrel Chat et al., All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors
   may be used to endorse or promote products derived from this software without
   specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## jsdiff license

BSD 3-Clause License

Copyright (c) 2009-2015, Kevin Decker <kpdecker@gmail.com>
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## Creative templates and image services

The 780 built-in creative workflow templates are authored in this repository as
65 task structures, each with 12 family-specific scenarios. Each scenario offers
brief and detailed prompts, counted once in the catalog. They contain domain
methods, outlines, audience guidance, acceptance criteria, delivery steps and
recommendations for existing Skills. See `docs/WORKSTATION_TEMPLATES.md` for the
catalog and its scope. The collection contains original prompts and does not
redistribute third-party Office binaries. The user-provided WorkAgent
Skill resources below retain their separate provenance and licensing.

Image generation uses the user's configured OpenAI Images-compatible provider.
Prompt refinement and reverse prompting use the selected text or vision model.
No third-party studio account, private token, authenticated webpage, image library
or model weights are bundled. Generated assets remain subject to the provider's
terms and any source-material rights. GIF output combines selected local image
frames with the listed encoder; it does not include a video-generation service.

## TencentDB local memory algorithm preset

Original TypeScript dependency-closure modules are retained in
`third_party/tencentdb-agent-memory/src/`, with original SHA-256 values in
`upstream.json`. The complete upstream MIT text, including Tencent's 2026 copyright
and permission notice, is in `third_party/tencentdb-agent-memory/LICENSE`;
`NOTICE.md` identifies the pinned source and host modifications. The license,
notice and source manifest ship under `resources/tencentdb-memory/` with the
transpiled runtime; original TypeScript remains in the vendored source tree. The build
script verifies source hashes before bundling; ordinary builds do not prune or
rewrite original source. `runtime.json` records hashes for distributed runtime and
notice files. Packaging preflight and afterPack verify source/runtime/license
hashes, the complete MIT text and the emitted ESM dependency closure; missing or
inconsistent files fail validation. Updating upstream requires reviewing source,
hashes and notices together rather than changing a version string alone.

The embedded subset provides local L1 extraction, quality filtering, conflict
deduplication, writing and full-text retrieval. Generic-only prompt adapters retain
the conversation prompts and omit inactive Tencent work/team prompts from the
runtime. Mingshen host adapters provide a configured model runner, bounds,
cancellation, Chinese tokenization, atomic JSONL
snapshots and editing. The pinned extraction scheduling, quality filtering,
deduplication/writer and retrieval code remains in use; the host model runner
executes the original generic conversation extraction and conflict prompts with
both system text and user templates passed through unchanged, without appended
host rules or primary Agent instructions. Bounds, provenance and confirmed-memory
protection remain host-side validation. The runner accepts strictly validated
`store/skip/update/merge` decisions. Primary and fallback
analysis models are configurable per workspace, with an unset primary using the
current primary conversation model. A failed call or invalid result restarts the
whole operation with the fallback; valid empty results do not trigger fallback,
and no raw-answer excerpt fallback is used. Necessary conversation text and
candidate memories are sent to the configured model providers using user
credentials and incurring API usage. Local storage does not imply offline model
processing or guaranteed semantic quality.
Host snapshots are authoritative;
upstream product-storage fallback is disabled. SQLite FTS is reconstructed in
memory through Node's built-in SQLite without optional external vector extensions.
Automatic extraction can produce `persona`, `episodic` and `instruction` records.
Confirmed preferences remain protected from automatic updates and merges, while
automatic analysis records may change. Explicit backend switching retains both
local directories and activates only the selected backend without migration.
Tencent/OpenClaw business adapters and runtime, cloud/team services, telemetry,
L0 raw-transcript capture, the full L0–L3 pipeline and vector/embedding services are
not enabled. This is a local algorithm preset, not the complete upstream product,
an official Tencent service integration or an endorsement. Tencent's MIT grant
applies to its retained code only and does not change this application's current
`UNLICENSED` project setting or grant rights to third-party marks.

## WorkAgent visual-design resource pack

The WorkAgent visual-design catalog includes a copied, license-preserving subset
of the user-supplied `WorkAgentSkill.7z` archive. The archive is 23,456,637 bytes
with SHA-256
`D7AEAEE62CF99E3E49391A581B16C8F4E1091A6D9DCB46FB20E9F83769FD9A17`.
The active source package versions are:

| Package | Active version |
| --- | --- |
| design | 0.7.2 |
| documents | 0.2.2 |
| image-search | 0.1.1 |
| pdf | 0.2.3 |
| presentations | 0.2.2 |
| spreadsheets | 0.2.2 |
| visualize | 0.1.2 |

From the design package, 361 files totaling 4,809,702 bytes were copied unchanged
under
`apps/desktop/resources/prompts/skills/work-visual-design/references/design-resources/`.
The source inventory contains 124 physical `SKILL.md` paths across the active
package versions, retained historical versions and loose candidates. They resolve
to 104 unique source-body SHA values and 93 unique frontmatter names. The copied
design catalog contains 74 design-skeleton `SKILL.md` files and 8 subordinate
design `SKILL.md` files. Their 82 original resource bodies are preserved byte for
byte; `design-entry-manifest.json` and the work-source catalog use wrapper
remappings rather than treating the wrapper itself as the copied resource. The
other 22 unique bodies are original Mingshen
adaptations for the primary design source and non-design Word, PDF, spreadsheet,
presentation and visualization material. The remaining physical paths preserve
historical aliases or reuse an adapted body by source SHA rather than becoming
124 independently authored workflows.

`apps/desktop/resources/prompts/skills/work-sources/catalog.json` records every
physical source path, its source SHA value and its loadable host-relative entry.
WorkAgent exposes 98 current source entries as discoverable, on-demand resources.
For a matching source and full path with only the version directory removed,
semantic-version selection hides 26 historical entries in nine groups from both
discovery and manual selection. Different sources or workflow variants remain
separate, and all 124 physical records and source files remain for provenance.
The resources are not injected wholesale into the default prompt. A source SHA identifies source
material and is not a promise that an adapted host-authored body is byte-identical
to the source. Only the 82 design resources described above are copied unchanged.
PDF-related material totals ten physical sources and five unique source-body SHA
values. It covers four workflow roles: production, viewer, reading and loose
general-purpose PDF handling. The additional body is the retained historical
Viewer 0.2.1 source, not a fifth workflow role.

Licensing and provenance:

- The design package declares Apache-2.0. Its primary Open Design resources are
  Apache-2.0, Copyright 2026 Open Design contributors. The preserved
  `design-resources/LICENSE.md` and `NOTICE.md` identify the upstream snapshot,
  local path mapping, modifications and brand disclaimers.
- The retained html-ppt family is MIT, Copyright 2026 lewis. Zhangzara template
  directories retain their MIT notices. Anthropic brand/frontend-design resources
  retain Apache-2.0; taste and selected gstack-derived resources retain MIT and
  their per-directory license/notice files.
- Design-system documents may describe third-party brands for style reference.
  Those names, trademarks, fonts and design languages remain with their owners and
  do not imply affiliation or a trademark license.
- Office/PDF production scripts, source application bundles, JWT/authentication
  flows and competitor viewer/canvas integrations are not shipped or executed as
  part of this adaptation. Some source Office/PDF skill frontmatter labels content
  proprietary even though its package contains an Apache-2.0 file; Mingshen
  therefore uses original host instructions and its own document tools rather than
  mechanically redistributing those bodies or scripts. The `pdf-reading` material
  is retained only as a capability reference where its restrictive licence
  prevents copying.

The preserved license and notice files under `design-resources/` are authoritative
for the copied resource families. Packaging checks enumerate the design manifest
targets and verify the copied Skill tree rather than treating the top-level Skill
as a substitute license inventory.

## PPT Master and ASD-STE100 WorkAgent skills

`work-ppt-master` packages PPT Master 6.9.0 as a WorkAgent-only on-demand skill.
The source is Copyright (c) 2025-2026 Hugo He and licensed under MIT. The packaged
snapshot contains 13,089 files totaling 39,892,466 bytes under
`apps/desktop/resources/prompts/skills/work-ppt-master/references/source/`. Its
deterministic tree SHA-256 is
`6e8023b4b8ab81e0fb4cffb71c1dcea8dd4f6f6abca490395c21fb273bfe473c`.
The local provider configuration template is excluded. The upstream MIT text,
icon notices and sound notices remain in that directory. The 12,027 icons retain
their CC BY 4.0, MIT, CC0, and brand-trademark boundaries. The 186 WAV assets are
documented CC0 copies. Mingshen does not install or execute the packaged Python
helpers, and optional dependencies retain their own licenses. SVG icons can be
read as text resources by the skill runtime. Binary WAV files, scripts and
optional runtime dependencies are packaged references only: `use_skill` does not
return, play or execute them, and using them requires an authorized workspace copy
through the normal tools and approvals.

`work-asd-ste100` packages the ASD-STE100 skill 0.4.0 as a WorkAgent-only on-demand
skill. The source is Copyright (c) 2026 Dustin Yuchen Teng and licensed under MIT.
The packaged snapshot contains nine files totaling 231,661 bytes under
`apps/desktop/resources/prompts/skills/work-asd-ste100/references/source/`. Its
deterministic tree SHA-256 is
`0886b021b0f18d8997736af0a3b51a3492dd2c3b378ebb7484bead7803e04930`.
It contains a paraphrased rule summary and a structural linter, not ASD's official
approved-word dictionary. It is a general controlled-language aid, not an official
ASD certification product.

The full `SOURCE.md`, MIT license and third-party notices are packaged with each
skill. Packaging preflight verifies both snapshots against their file count, byte
count, deterministic tree hash and repository source when building from a checkout.

## Separately installed runtimes

- OpenAI Codex 0.166.0 Windows executable is bundled solely as an MXC process
  sandbox launcher under Apache-2.0. Source, archive/executable hashes and original
  LICENSE/NOTICE are in `apps/desktop/resources/native/`. A separate CODEX_HOME and
  sanitized environment prevent reuse of the user's Codex account. No Codex model
  service is invoked. The binary is ignored in Git due to its size; cloning requires
  running the pinned integrity-verified provisioning script before building.

- Docker Desktop is downloaded from https://desktop.docker.com/ and installed by its
  official signed installer. Docker's subscription terms and Windows prerequisites
  apply. It is not a vendored Mingshen runtime, and commercial use may need a paid
  subscription. See https://www.docker.com/legal/docker-subscription-service-agreement/.
- The default PowerShell image is published by Microsoft at
  `mcr.microsoft.com/powershell:lts-alpine`; image content retains its component
  licenses. Mutable tags can change. Pin a tested digest for controlled deployments.
- Embiody is separately licensed: https://embiody.com/eula. The reviewed EULA does
  not authorize redistribution. Mingshen downloads its official installer rather
  than embedding or rehosting its binary. BrowserDo's Apache license does not grant
  rights to redistribute Embiody.
- GitHub, Notion, Browserbase and other MCP services retain their service terms.
  MCP packages fetched using npx may download executable code; enabling a server is
  a trust decision, not a security certification.
- Skills downloaded from GitHub retain each repository's license and notices.
  Market listing does not imply an audit, endorsement or permission to redistribute
  every included asset.

## Release checklist

Before distributing an installer: select the project's LICENSE, retain the exact
lockfile, collect transitive notices, verify runtime rights, review signatures and
hashes, and test the resulting package on clean supported Windows machines.

## Workflow evidence and local-only link previews (1.3.91)

### Current source-based shadcn AI Elements adaptation

The current workflow UI vendors and adapts the actual shadcn/ui **Trace**,
**Marker** and the output portions of **Code Block**, plus the twelve AI Elements
base documentation compositions (Chain of Thought, Sources, Stack Trace,
Subagent, Terminal, Test Results, Tool, Task, Reasoning, Queue, Plan, Checkpoint).
These supersede the reference-only implementation described below. The source
is pinned to `shadcn-ui/ui@785028269797bb650d76465df23536869651bf3b`, read on
2026-12-03. The source paths, Git blob IDs and local changes are recorded in
`apps/desktop/src/renderer/src/components/ai-elements/SOURCE.md`; the complete
MIT license, `Copyright (c) 2023 shadcn`, is retained beside it as
`LICENSE.shadcn`. The current upstream base documentation builds eleven of
these patterns from Trace, and Checkpoint from Marker with a native action;
it does not distribute twelve independent registry components.

Local changes replace the upstream Base UI adapter with native accessible
`details`/`summary` and bounded/lazy React output, Tailwind and class utilities
with the existing theme CSS tokens, and IconPlaceholder with existing lucide
icons. The Trace slots, status values, nested summary/steps, Code Block output
and Marker separator compositions are retained. Demo AI SDK data/transports
are excluded. No shadcn, Base UI, AI SDK or additional runtime package is added.
Only actual persisted/live application events and supplied visible provider
summaries are rendered; this source adaptation adds no hidden-reasoning
generation, automatic network preview, remote asset or fake successful result.
It is a source adaptation, not a claim of pixel-identical demo parity.

The following license text is also included here because this notice is copied
into the desktop distribution:

```text
MIT License

Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Previous reference-only iteration and local-only link previews

本轮工作流展示参考 shadcn AI Elements 的 Chain of Thought、Sources、Stack Trace、Subagent、Terminal、Test Results 和 Tool 的信息组织方式。固定参考修订为 `shadcn-ui/ui@f4f76b7312791a89155f562e0ee0670cf7017221`（2026-12-03 核对）。[组件文档](https://ui.shadcn.com/docs/ai-elements)及该修订 `apps/v4/content/docs/ai-elements/base/` 中对应七份文档用于交互参考；[原文许可](https://github.com/shadcn-ui/ui/blob/f4f76b7312791a89155f562e0ee0670cf7017221/LICENSE.md)为 MIT，`Copyright (c) 2023 shadcn`。Mingshen 的 `WorkflowRecords`、`ToolCallDetails`、`WorkflowEvidence` 和子 Agent 输出页眉为独立 React/CSS 实现，没有复制上游组件源码，没有新增 shadcn、AI Elements 或 UI 原语依赖。

The workflow views reference the information hierarchy of shadcn AI Elements Chain of Thought, Sources, Stack Trace, Subagent, Terminal, Test Results and Tool. The pinned reference is `shadcn-ui/ui@f4f76b7312791a89155f562e0ee0670cf7017221`, checked on 2026-12-03. The [component documentation](https://ui.shadcn.com/docs/ai-elements) and the seven matching documents under `apps/v4/content/docs/ai-elements/base/` are interaction references. The [original license](https://github.com/shadcn-ui/ui/blob/f4f76b7312791a89155f562e0ee0670cf7017221/LICENSE.md) is MIT, `Copyright (c) 2023 shadcn`. Mingshen's `WorkflowRecords`, `ToolCallDetails`, `WorkflowEvidence` and subagent output header are independent React/CSS implementations. No upstream component source, shadcn/AI Elements package or new UI primitive dependency is included.

历史 Vercel AI Elements 仓库另行核对为 `vercel/ai-elements@ca8be600bfd01b3131f9bf6134b51602a71f4374`；其[原文许可](https://github.com/vercel/ai-elements/blob/ca8be600bfd01b3131f9bf6134b51602a71f4374/LICENSE)声明 Apache License 2.0、`Copyright 2023 Vercel, Inc.`，不能与当前 shadcn 仓库的 MIT 声明混称。本轮没有复制或分发该历史仓库源码。

The historical Vercel AI Elements repository was separately checked at `vercel/ai-elements@ca8be600bfd01b3131f9bf6134b51602a71f4374`. Its [original license](https://github.com/vercel/ai-elements/blob/ca8be600bfd01b3131f9bf6134b51602a71f4374/LICENSE) declares Apache License 2.0, `Copyright 2023 Vercel, Inc.`, and must not be conflated with the current shadcn repository's MIT declaration. No source from that historical repository is copied or distributed in this change.

外链提示参考 Inspira UI [Link Preview](https://inspira-ui.com/docs/cn/components/miscellaneous/link-preview) 的悬停卡片交互，固定修订为 `unovue/inspira-ui@cc384ec9d240bbbadb6b8e7375d20d3657f071a7`。对应[原文许可](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/LICENSE)为 MIT，`Copyright (c) 2024-2026 rahulv.dev`；上游文档将组件归功于 M Atif，并注明源于 Aceternity UI。Mingshen 没有复制该 Vue 组件或其上游代码；本地 `SafeLinkPreview` 只用已经存在的标题、URL 主机和路径，不使用上游的远程截图服务、远程图片、favicon、iframe 或 HTML。悬停和键盘聚焦不访问目标网站，只有明确点击才经现有受控外链入口打开。

External-link tooltips reference the hover-card interaction of Inspira UI [Link Preview](https://inspira-ui.com/docs/cn/components/miscellaneous/link-preview), pinned to `unovue/inspira-ui@cc384ec9d240bbbadb6b8e7375d20d3657f071a7`. Its [original license](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/LICENSE) is MIT, `Copyright (c) 2024-2026 rahulv.dev`; its documentation credits M Atif and Aceternity UI. Mingshen copies neither that Vue component nor its upstream code. The independent `SafeLinkPreview` uses only an existing local title, URL host and path, not the upstream remote screenshot service, remote images, favicons, iframes or HTML. Hover and keyboard focus do not contact the destination. Only an explicit click uses the existing controlled external-link opener.

以上展示只重组已经返回的可见摘要、工具事件和结果，不生成内部思维。来源列表不是独立事实核验；测试统计只识别输出明确报告的计数，不把命令成功冒充测试通过；错误栈及增强摘要有界处理，完整原始输出仍保留。此声明不声称与参考组件逐像素相同，也不代表整包许可或发布验收已通过。

These views reorganize only already-returned visible summaries, tool events and results; they do not generate hidden reasoning. Source lists are not independent fact verification. Test results use explicitly reported counts rather than treating command success as a passing test run. Error-frame and enhanced-summary analysis is bounded and preserves complete raw output. This notice does not claim pixel-identical parity with the reference components or full-package licensing/release acceptance.

## Agent teams, scheduler and solid themes (1.3.92)

The source investigation and the distinction between verified implementation and
documentary product claims are recorded in
[`docs/AGENT_TEAMS_ARCHITECTURE_1.3.92.md`](docs/AGENT_TEAMS_ARCHITECTURE_1.3.92.md).
T3 Code is inspected at
[`pingdotgg/t3code@8b88237213be616d336712f800f3c2bfef7524e3`](https://github.com/pingdotgg/t3code/tree/8b88237213be616d336712f800f3c2bfef7524e3).
Its command/event/projection/outbox and delegated-thread behavior are architecture
references; no T3 source file, provider runtime, service or brand asset is vendored.
The inspected [MIT license](https://github.com/pingdotgg/t3code/blob/8b88237213be616d336712f800f3c2bfef7524e3/LICENSE)
names Copyright (c) 2026 T3 Tools Inc. This is not a T3 protocol-compatibility claim.

WorkBuddy/CodeBuddy's official
[CLI Agent Teams](https://www.workbuddy.cn/docs/cli/agent-teams),
[IDE Team](https://www.workbuddy.cn/docs/ide/Features/Team) and
[Team Declaration](https://www.workbuddy.cn/docs/ide/Features/Team-Declaration)
documentation informs reusable lead/member rules, per-conversation activation and
the distinction from ordinary subagents. These are behavior references. No
proprietary runtime, plugin manifest implementation, prompt, screenshot or brand
asset is redistributed, and no open-source license for that runtime is asserted.

### Beautiful UI Flowchart source adaptation

The publicly downloadable
[`flowchart.json`](https://www.beautifului.dev/r/flowchart.json) registry contains
`components/primitives/Flowchart.tsx`. The UTF-8 response read on 2026-12-04 has
SHA-256 `e63ecaca58d5254899772523ef6681ff6220b986cc186ade82563cf5885aa1e9`.
The site publishes its complete MIT license at
[`beautifului.dev/license`](https://www.beautifului.dev/license), reproduced below.
No public Git commit is supplied by the registry; the dated response hash pins the
inspected source without inventing a revision.

`TaskSchedulerVisuals.tsx` / `Flowchart` and the `.scheduler-flow` rules adapt
the dotted canvas, trigger/condition node arrangement and connector-path structure
around actual local task/plan dependencies. Mingshen supplies the data projection,
React interactions, styles, keyboard behavior and bounded rendering. Upstream demo
tasks, draggable editor state, example icons and the registry's global foundation
stylesheet are not bundled. This is a partial source adaptation, not the complete
editor or a pixel-identical copy of its demo.

```text
MIT License

Copyright (c) 2026 Shane Levine

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### AffectUI and Cult scheduler visual references

The following public AffectUI Pro showcase pages are visual and information-layout
references for the independent local task scheduler:
[Agent Branches](https://www.affectui.com/components/agent-branches),
[Agent Crew](https://www.affectui.com/components/agent-crew),
[Agent Flame Graph](https://www.affectui.com/components/agent-flame-graph),
[Agent Fleet](https://www.affectui.com/components/agent-fleet),
[Agent Graph](https://www.affectui.com/components/agent-graph),
[Agent Handoff](https://www.affectui.com/components/agent-handoff),
[Agent Inbox](https://www.affectui.com/components/agent-inbox),
[Agent Lanes](https://www.affectui.com/components/agent-lanes) and
[Agent Metro Map](https://www.affectui.com/components/agent-metro-map).
Their paid source is neither obtained nor copied. Local React/CSS renders actual
persisted/live tasks, members, parent-child relationships, waiting states and
timestamps. No AffectUI image, logo, avatar, demo dataset or premium component
bundle is redistributed. A public preview is not treated as an open-source grant;
this section records references and does not assert an AffectUI license.

Cult UI's public
[Fluid AI Workloads](https://www.cult-ui.com/docs/components/fluid-ai-workloads),
[Illustration Fluid Rendering](https://www.cult-ui.com/docs/components/illustration-fluid-rendering)
and [Illustration Card Grid](https://www.cult-ui.com/docs/components/illustration-card-grid)
pages inform the scheduler's workload/node/grid presentation. Those scheduler
views are independently implemented data projections, not copies of Cult's SVGs,
animation source, screenshots or demonstration values. The Organic Button and
existing Code Block adaptations are separate source uses covered by the complete
Cult MIT license above; that license is not inferred for unrelated reference-only
material.

### Solid-theme source adaptations and pointer reference

The solid themes use Inspira UI's
[`InteractiveHoverButton.vue`](https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/interactive-hover-button/InteractiveHoverButton.vue)
at the already-retained revision `cc384ec9d240bbbadb6b8e7375d20d3657f071a7`.
`SolidActionButton` adapts its expanding dot, dual-label translation and replacement
arrow. The public
[`interactive-hover-button.json`](https://inspira-ui.com/r/interactive-hover-button.json)
read on 2026-12-04 has UTF-8 response SHA-256
`f56763a61515ff8f0ecf15608861eeee3b251f5501da6f6bc3707ba6ba751f0f`;
its Vue content matches that fixed source after line-ending/trailing-space
normalization. Native button semantics, labels, callbacks and focus handling remain
local. The Inspira MIT license and its upstream credits retained earlier in this
document also apply to this new scope.

The effort chooser adapts arrow entrance/opacity and label translation from Animata
[Menu Animation](https://animata.design/docs/list/menu-animation). The public
[`menu-animation.json`](https://animata.design/r/list/menu-animation.json) response
read on 2026-12-04 has UTF-8 SHA-256
`c3d9cd61b8e212605ee0aded2544b1f5a90f5767a1a26adca3c5b0a7cf7f5f02`.
Its component content matches
[`codse/animata@593eeab172a7c592b7d4ba995178f30fac46e262/animata/list/menu-animation.tsx`](https://github.com/codse/animata/blob/593eeab172a7c592b7d4ba995178f30fac46e262/animata/list/menu-animation.tsx)
after line-ending/trailing-space normalization. The source's documentation credits
Sumin Gurung. `SolidReasoningMenu` replaces the source's heading-based demo with a
local native `menuitemradio` chooser, Portal, focus/keyboard handling and actual
model-effort values. No additional Animata, motion or UI runtime dependency is
added. The complete
[MIT notice](https://github.com/codse/animata/blob/593eeab172a7c592b7d4ba995178f30fac46e262/LICENSE.md)
from that fixed revision follows.

```text
MIT License

Copyright (c) Animata

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

React Bits
[SpotlightCard](https://github.com/DavidHDev/react-bits/tree/5427a690fb5f489113f83cbfbde0f29e7f345e0c/src/ts-default/Components/SpotlightCard)
at `5427a690fb5f489113f83cbfbde0f29e7f345e0c` is a pointer-local radial-light
technique reference for the solid themes. The local delegated pointer listener and
single-frame update use application-specific TypeScript/CSS; they do not import or
copy that upstream component, its ambient effects or animation algorithm. This
extends the independently implemented SpotlightCard scope already recorded above;
it does not add a dynamic theme background. React Bits' complete MIT + Commons
Clause text is retained above and is not described as plain MIT.

## DeepSeek Harness (DSH)

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/tree/22f5e5ba5fe4990824a6d5101e75d752763d9ac0), version 0.4.0-alpha.2. The desktop implementation in `apps/desktop/src/main/chat/dsh/` adapts the ReAct loop, streaming, inbox, tool step and batch, session repair, compaction selection, approval and retry logic for local services, SQLite, existing provider transports and Windows workspace controls. This product does not include the upstream CLI, Cordis plugin host, models or third-party dependencies of that repository.

```text
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Orca Bot components

Team Bot memory, identity, templates, tasks, group mentions, scheduling, connector
helpers, picture cropping and colors, first-run behavior, text scanning and the
text package reader and writer (including ustar headers) are adapted from
[stablyai/orca v1.4.323](https://github.com/stablyai/orca/tree/d0ea8932dcc60124d16507afa9c7b3b31a541d27).

MIT License

Copyright (c) 2026 Lovecast Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
