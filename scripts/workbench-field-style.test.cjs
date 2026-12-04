const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const css = fs.readFileSync(
  path.resolve(__dirname, "../apps/desktop/src/renderer/src/components/OrbitBackdrop.css"),
  "utf8",
);
const compact = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, "");
const renderer = path.resolve(__dirname, "../apps/desktop/src/renderer/src");
const chatView = fs.readFileSync(path.join(renderer, "components/ChatView.tsx"), "utf8");
const cubesLifecycle = fs.readFileSync(path.join(renderer, "lib/workbench-cubes-lifecycle.ts"), "utf8");
const homeSpectrum = fs.readFileSync(
  path.resolve(__dirname, "../apps/desktop/src/renderer/src/v139/home-spectrum.css"),
  "utf8",
);
const quickChat = fs.readFileSync(
  path.resolve(__dirname, "../apps/desktop/src/renderer/src/QuickChatApp.tsx"),
  "utf8",
);
const quickChatCss = fs.readFileSync(
  path.resolve(__dirname, "../apps/desktop/src/renderer/src/quick-chat.css"),
  "utf8",
);

test("Simple mounts the full cube field on both homes and overlays selected content independently of run state", () => {
  assert.equal((chatView.match(/<WorkbenchField kind="simple"\s*\/>/g) ?? []).length, 2);
  assert.equal((chatView.match(/data-simple-reading=/g) ?? []).length, 1);
  const reading = chatView.match(/data-simple-reading=\{([^}]+)\}/)?.[1];
  assert.ok(reading);
  assert.match(reading, /!compact\s*&&\s*!orbit/);
  const content = chatView.match(/const hasConversationContent = ([^;]+);/)?.[1];
  assert.ok(content);
  assert.match(content, /messages\.length > 0/);
  assert.match(content, /\(historyPage\?\.total \?\? 0\) > 0/);
  assert.match(reading, /hasConversationContent/);
  assert.match(reading, /historyLoading && !historyPage/);
  assert.doesNotMatch(reading, /showHome|presentedRunState|running|sending|approval|question/);
  assert.doesNotMatch(content, /historyLoading|presentedRunState|running|sending|approval|question/);
  assert.match(chatView, /const showHome =\s*!hasConversationContent &&/);
  assert.doesNotMatch(css, /mask-image|animation-play-state|color-scheme\s*:\s*dark|--(?:bg|text|surface)\s*:/);
  const readingSurface = compact.match(/\.chat-view\[data-simple-reading="true"\]\{([^}]+)\}/)?.[1];
  assert.ok(readingSurface?.includes('--reading-inset:max(clamp('));
  const overlay = compact.match(/\.chat-view\[data-simple-reading="true"\]::after\{([^}]+)\}/)?.[1];
  assert.ok(overlay?.includes('pointer-events:none;'));
  assert.ok(overlay.includes('z-index:-1;'));
  assert.ok(overlay.includes('inset:0var(--reading-inset);'));
  assert.ok(overlay.includes('background:var(--simple-reading-paper);'));
  assert.doesNotMatch(overlay, /gradient\(|opacity:|filter:|mix-blend-mode:|box-shadow:/);
  assert.ok(compact.includes('[data-theme="day"]{--simple-reading-paper:#fff;}'));
  assert.ok(compact.includes('[data-theme="night"]{--simple-reading-paper:#000;}'));
});

test("Simple feathers only its two reading gutters while preserving the opaque center and full-field homes", () => {
  const selector = ':root[data-interface-style="simple"].chat-view[data-simple-reading="true"]::before';
  const rules = [...compact.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  const gradients = rules.filter(([, , body]) => /gradient\(/.test(body));
  assert.equal(gradients.length, 1, "Only the selected Simple reading wings may paint a CSS gradient");
  assert.equal(gradients[0][1], selector, "A home, message or shell must not inherit the reading feather");
  const wings = gradients[0][2];
  assert.ok(wings.includes('content:"";'));
  assert.ok(wings.includes('position:absolute;'));
  assert.ok(wings.includes('inset:0;'));
  assert.ok(wings.includes('z-index:-1;'));
  assert.ok(wings.includes('pointer-events:none;'));
  assert.equal((wings.match(/linear-gradient\(/g) ?? []).length, 2);
  assert.ok(wings.includes('linear-gradient(toright,var(--reading-wing-stops)),linear-gradient(toleft,var(--reading-wing-stops))'));
  assert.ok(wings.includes('background-position:left,right;'));
  assert.ok(wings.includes('--reading-join:2px;'));
  assert.ok(wings.includes('--reading-edge:calc(100%-var(--reading-join));'));
  assert.ok(wings.includes('background-size:calc(var(--reading-inset)+var(--reading-join))100%;'));
  assert.ok(wings.includes('background-repeat:no-repeat;'));
  const feather = wings.match(/--reading-feather:min\(calc\(var\(--reading-edge\)\*([\d.]+)\),([\d.]+)px\);/);
  assert.ok(feather, "Feather width must be bounded by both its local gutter and a pixel cap");
  assert.ok(Number(feather[1]) > 0 && Number(feather[1]) < 1 && Number(feather[2]) > 0);
  assert.ok(wings.includes('transparentcalc(var(--reading-edge)-var(--reading-feather)),'));
  assert.ok(wings.includes('var(--simple-reading-paper)var(--reading-edge);'));
  assert.equal((wings.match(/color-mix\(insrgb,var\(--simple-reading-paper\)/g) ?? []).length, 2);
  assert.doesNotMatch(wings, /mask-image:|opacity:|filter:|mix-blend-mode:|box-shadow:|animation:/);
  for (const [, scopedSelector, body] of rules) {
    if (/--reading-(?:inset|join|edge|feather|wing-stops)/.test(body))
      assert.ok(scopedSelector.startsWith(':root[data-interface-style="simple"].chat-view[data-simple-reading="true"]'),
        "Reading geometry must never be applied to an unscoped home, text or shell: " + scopedSelector);
  }
  assert.ok(compact.includes('.chat-view[data-simple-reading="true"]>.workbench-field[data-backdrop="cubes"]{z-index:-2;}'));
});

test("Orbit scenes and particles have no compositor animation outside their explicit draw budget", () => {
  assert.ok(compact.includes('.orbit-scene__canvas{opacity:0.92;}'));
  assert.ok(compact.includes('[data-orbit-scene="ghost-fibers"]'));
  assert.ok(compact.includes('[data-orbit-scene="aero-shards"]'));
  assert.ok(!compact.includes("orbit-flow__waves"));
  assert.ok(!compact.includes("orbit-particle-drift"));
  assert.ok(!compact.includes("orbit-filament-drift"));
  assert.ok(!compact.includes("orbit-wave-drift"));
  assert.ok(!compact.includes("home-filaments"));
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/orbit-scene|workbench-field__pattern/.test(rule[1])) {
      assert.ok(!/animation\s*:|animation-play-state/.test(rule[2]));
    }
  }
});

test("persistent fields are pointer transparent; Simple preserves its explicit accessibility policies", () => {
  assert.match(css, /\.workbench-field\s*\{[^}]*z-index:\s*-1;[^}]*pointer-events:\s*none;/s);
  for (const preference of [
    "prefers-reduced-motion: reduce",
    "prefers-contrast: more",
    "prefers-reduced-transparency: reduce",
    "forced-colors: active",
  ]) assert.ok(cubesLifecycle.includes(`window.matchMedia("(${preference})")`));
  assert.ok(compact.includes('.workbench-field[data-backdrop="cubes"]{display:none;}'));
  assert.ok(compact.includes('.chat-view[data-simple-reading="true"]::before{display:none;}'));
  assert.ok(compact.includes('.chat-view[data-simple-reading="true"]::after{background:Canvas;}'));
  assert.ok(!compact.includes(".workbench-field{display:none;}"));
  assert.ok(compact.includes('.workbench-field[data-backdrop-scope="shell"]{position:fixed;z-index:0;}'));
});

test("the retired home spectrum cannot recolor or cover the selected Orbit scene", () => {
  assert.match(homeSpectrum, /background:\s*var\(--orbit-surface\);/);
  assert.match(homeSpectrum, /::before\s*\{[^}]*content:\s*none;/s);
  assert.ok(!/home-spectrum-(?:day|night)\.webp|home-spectrum-field|background-image/.test(homeSpectrum));
});

test("QuickChat follows its saved theme and owns one non-interactive Orbit background", () => {
  assert.match(quickChat, /const \{ activeStyle \} = useUiPreferences\(\);/);
  assert.equal((quickChat.match(/<OrbitBackdrop\b/g) ?? []).length, 1);
  assert.match(quickChat, /activeStyle === "orbit" \? <OrbitBackdrop sceneKey=\{session\?\.id \?\? "quick-chat"\}/);
  assert.match(quickChatCss, /\.quick-chat\s*\{[^}]*isolation:\s*isolate;/s);
  assert.match(quickChatCss, /\.quick-chat > :is\([^}]*position:\s*relative;[^}]*z-index:\s*1;/s);
  assert.match(css, /pointer-events:\s*none/);
});
