const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

test("Simple title exposes playing full or AC-economy media, not battery or unknown economy", () => {
  const css = fs.readFileSync(
    path.resolve(__dirname, "../apps/desktop/src/renderer/src/v139/home-video-text.css"),
    "utf8",
  );
  assert.ok(
    css.replace(/\s+/g, "").includes(
      '.home-video-text[data-video-text-state="playing"]:is([data-flow-state="running"],[data-flow-state="economy"][data-flow-power-source="ac"])',
    ),
  );
});
