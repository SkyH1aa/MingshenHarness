const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const css = fs.readFileSync(
  path.resolve(__dirname, "../apps/desktop/src/renderer/src/components/ComposerSizing.css"),
  "utf8",
);

test("native sizing is scoped to the opted-in composer textarea", () => {
  assert.ok(css.includes("@supports (field-sizing: content)"));
  assert.ok(css.includes('.composer > textarea[data-composer-autosize="native"]'));
  assert.ok(css.includes("field-sizing: content;"));
  assert.ok(css.includes("height: auto;"));
});

test("native sizing retains three rows and the existing viewport minimums", () => {
  for (const floor of [
    "max(64px, calc(3lh + 12px))",
    "max(74px, calc(3lh + 20px))",
    "max(88px, calc(3lh + 12px))",
    "max(56px, calc(3lh + 12px))",
    "max(58px, calc(3lh + 20px))",
  ]) {
    assert.ok(css.includes(`min-height: ${floor};`));
  }
  assert.ok(css.includes("@media (max-height: 700px)"));
  assert.ok(css.includes("@media (max-height: 560px)"));
});

test("native sizing inherits padding, width and the normal and short-home caps", () => {
  assert.doesNotMatch(css, /(?:^|[;{])\s*(?:max-height|padding|width|overflow)[-\w]*\s*:/m);
});
