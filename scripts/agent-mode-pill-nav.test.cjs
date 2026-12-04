const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const component = path.resolve(
  __dirname,
  "../apps/desktop/src/renderer/src/components/AgentModeSwitcher",
);
const css = readFileSync(`${component}.css`, "utf8");
const source = readFileSync(`${component}.tsx`, "utf8");

test("GooeyNav uses the actual effect component and fixed upstream attribution", () => {
  assert.ok(source.includes('import "./AgentModeSwitcher.css"'));
  assert.ok(css.includes("c83b5e7e026f003af33ff9ebc3d93afb5c86ad22"));
  assert.ok(source.includes("AgentModeGooeyEffect"));
  assert.ok(css.includes("MIT + Commons Clause"));
});

test("shared selection and gooey particle feedback are finite and local", () => {
  assert.ok(css.includes("grid-template-columns: repeat(3, minmax(0, 1fr))"));
  assert.ok(css.includes("transform: translateX(calc(var(--agent-gooey-index)"));
  assert.ok(css.includes("@keyframes agent-gooey-particle"));
  assert.ok(css.includes("@keyframes agent-gooey-point"));
  assert.ok(css.includes('data-gooey-state="animating"'));
  assert.doesNotMatch(css, /infinite/);
  assert.doesNotMatch(css, /transition:\s*(?:width|height|left|top)/);
  assert.doesNotMatch(source, /requestAnimationFrame|setInterval|setTimeout|ResizeObserver/);
});

test("mode controls retain narrow, motion-off, contrast and keyboard fallback styles", () => {
  for (const value of [
    "@media (max-width: 1120px)",
    "@media (max-width: 600px)",
    "(prefers-reduced-motion: reduce)",
    '[data-motion="off"]',
    "(prefers-reduced-transparency: reduce)",
    "(forced-colors: active)",
    "outline: 2px solid var(--focus)",
  ]) {
    assert.ok(css.includes(value), value);
  }
  assert.ok(css.includes('--agent-gooey-fill: Highlight'));
  assert.ok(css.includes('--agent-gooey-ink: HighlightText'));
});
