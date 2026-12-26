const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const renderer = path.resolve(__dirname, "../apps/desktop/src/renderer/src");
const read = (file) => fs.readFileSync(path.join(renderer, file), "utf8");
const compact = (css) => css.replace(/\s+/g, "");

test("full-screen dialog scrims avoid live backdrop blur", () => {
  const palette = read("components/CommandPalette.css");
  const composer = read("components/composer-assist.css");
  assert.ok(!palette.includes("backdrop-filter"), "command palette must not blur the shell canvas");
  assert.ok(!composer.includes("backdrop-filter"), "draft polish scrim must not blur the shell canvas");
});

test("shared overlay layers isolate paint and contain scroll chaining", () => {
  const css = compact(read("v139/overlays.css"));
  assert.ok(
    css.includes(
      ":root[data-interface-style]:is(.mingshen-dialog-backdrop,.dialog-backdrop,.settings-layer,.drawer-layer,.autodrive-layer,.draft-polish-layer,.command-palette__backdrop){isolation:isolate;contain:layoutpaint;overscroll-behavior:contain;}",
    ),
    "overlay layers need isolation, paint containment and contained overscroll",
  );
});

test("large dialogs enter without scaling their shadowed surface", () => {
  assert.ok(
    compact(read("styles.css")).includes(
      "@keyframesdialog-surface-in{from{opacity:0;transform:translateY(8px);}}",
    ),
  );
  assert.ok(
    compact(read("components/composer-assist.css")).includes(
      "@keyframesdraft-polish-in{from{opacity:0;transform:translateY(5px);}}",
    ),
  );
  const overlays = compact(read("v139/overlays.css"));
  assert.ok(overlays.includes("@keyframesv9-overlay-dialog-in{from{opacity:0;transform:translateY(5px);}}"));
  assert.ok(
    overlays.includes("animation:v9-overlay-dialog-invar(--v9-base)var(--v9-ease-out)backwards;"),
  );
});
