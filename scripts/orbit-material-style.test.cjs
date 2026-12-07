const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const renderer = path.resolve(__dirname, "../apps/desktop/src/renderer/src");
const css = fs.readFileSync(path.join(renderer, "v139/orbit-material.css"), "utf8");
const homeCss = fs.readFileSync(path.join(renderer, "v139/prismatic-glass.css"), "utf8");
const studioCss = fs.readFileSync(path.join(renderer, "components/ImageStudioEffects.css"), "utf8");
const pointer = fs.readFileSync(path.join(renderer, "lib/prism-pointer.ts"), "utf8");
const environment = fs.readFileSync(path.join(renderer, "lib/reflective-card-material.ts"), "utf8");
const compact = css.replace(/\s+/g, "");
const compactHome = homeCss.replace(/\s+/g, "");
const compactStudio = studioCss.replace(/\s+/g, "");

function contrast(first, second) {
  const luminance = (hex) => {
    const channel = hex.match(/[a-f\d]{2}/gi).map((value) => {
      const encoded = Number.parseInt(value, 16) / 255;
      return encoded <= 0.04045 ? encoded / 12.92 : ((encoded + 0.055) / 1.055) ** 2.4;
    });
    return channel[0] * 0.2126 + channel[1] * 0.7152 + channel[2] * 0.0722;
  };
  const values = [luminance(first), luminance(second)].sort((left, right) => right - left);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

test("Orbit has one coherent vermilion-day and cyber-night material palette", () => {
  for (const declaration of [
    "--orbit-accent:#4DDBE8;",
    "--orbit-accent-secondary:#A18BFF;",
    "--orbit-surface:#181921;",
    "--orbit-accent:#C34525;",
    "--orbit-accent-secondary:#E18632;",
    "--orbit-surface:#FFFDFC;",
    "--om-blue:var(--orbit-accent);",
    "--om-violet:var(--orbit-accent-secondary);",
  ]) assert.ok(compact.includes(declaration), declaration);
  for (const formerColor of ["#93b4ff", "#4365ad", "#6f9ded", "#a18aeb"]) {
    assert.ok(!css.toLowerCase().includes(formerColor));
  }
  assert.ok(!css.includes(':root[data-interface-style="simple"]'));
});

test("solid material text roles retain WCAG AA contrast before local reflection", () => {
  for (const [foreground, background] of [
    ["#F5F4F8", "#181921"],
    ["#BDC0CD", "#22232F"],
    ["#A5A8B8", "#22232F"],
    ["#09262C", "#4DDBE8"],
    ["#2C211E", "#FFFDFC"],
    ["#685A54", "#FFFFFF"],
    ["#786A63", "#FFFFFF"],
    ["#FFFFFF", "#C34525"],
    ["#8E321C", "#FAEAE2"],
  ]) assert.ok(contrast(foreground, background) >= 4.5, `${foreground} on ${background}`);
});

test("reflection never relies on blur or a permanent animation loop", () => {
  assert.ok(!/backdrop-filter:\s*(?:blur|url)\(/.test(css));
  assert.ok(!/animation:[^;]*infinite/.test(css));
  assert.ok(compact.includes(".desktop-caption{backdrop-filter:none;}"));
  assert.ok(compact.includes("--om-card-material:var(--v9-float);"));
  for (const preference of [
    "prefers-reduced-motion",
    "prefers-reduced-transparency",
    "prefers-contrast",
    "forced-colors",
  ]) assert.ok(css.includes(preference));
});

test("card reflection is opt-in and protected surfaces remain outside the pointer path", () => {
  for (const selector of [
    ".conversation-scroll",
    ".message",
    ".local-review",
    ".approval-card",
    ".approval-request",
    ".policy-dialog",
    ".autodrive-dialog",
  ]) assert.ok(pointer.includes(`"${selector}"`), selector);
  assert.ok(pointer.includes('!target.closest(prismProtectedSelector)'));
  assert.ok(pointer.includes('target.getAttribute("aria-disabled") !== "true"'));
  assert.ok(pointer.includes('!target.closest(\'[data-run-state="running"]\')'));
  assert.ok(pointer.includes("window.cancelAnimationFrame(frame)"));
  assert.ok(pointer.includes('window.addEventListener("blur", reset)'));
  assert.ok(pointer.includes('document.addEventListener("visibilitychange", reset)'));
});

test("home action materials inherit the canonical palette without a second glass world", () => {
  for (const declaration of [
    "--glass-blue:var(--orbit-accent);",
    "--glass-violet:var(--orbit-accent-secondary);",
    "--glass-ice:var(--orbit-reflector);",
    "--glass-face:var(--orbit-surface-raised);",
    "--glass-ink:var(--orbit-ink);",
    "--lens-a:var(--orbit-accent);",
    "--lens-b:var(--orbit-accent-secondary);",
  ]) assert.ok(compactHome.includes(declaration), declaration);
  const hardcodedColors = [...homeCss.matchAll(/#[a-f\d]{3,8}\b/gi)].map((match) => match[0]);
  assert.deepEqual([...new Set(hardcodedColors)], ["#000"]);
  assert.ok(!homeCss.includes(':root[data-interface-style="simple"]'));
  assert.ok(!/backdrop-filter:\s*(?:blur|url)\(/.test(homeCss));
  assert.ok(!homeCss.includes("conic-gradient("));
  assert.ok(!/animation:[^;]*infinite/.test(homeCss));
});

test("home reflections own only real action buttons, never the composer or reading surface", () => {
  assert.ok(homeCss.includes('button[data-prism-glass]'));
  for (const protectedSelector of [".composer", ".conversation-scroll", ".message", ".local-review", ".approval-card"]) {
    assert.ok(!homeCss.includes(protectedSelector), protectedSelector);
  }
  for (const gate of [
    "(hover: hover)",
    "(pointer: fine)",
    "prefers-reduced-motion",
    "prefers-reduced-transparency",
    "prefers-contrast",
    "forced-colors",
    ':not([data-motion="off"])',
    ':not([data-page-visible="false"])',
    ':not([data-run-state="running"] *)',
    ":not(:disabled)",
    ":focus-visible",
  ]) assert.ok(homeCss.includes(gate), gate);
});

test("upstream softbox environment is shared by real home and business card materials", () => {
  assert.ok(environment.includes("react-bits@5427a690"));
  assert.ok(environment.includes("width: 96, height: 64"));
  for (const part of ["function erf(", "function band(", "function strip(", "const softbox =", "const room ="]) {
    assert.ok(environment.includes(part), part);
  }
  assert.ok(environment.includes('canvas.toDataURL("image/png")'));
  assert.ok(!/requestAnimationFrame|setInterval|getUserMedia|getContext\("webgl/.test(environment));
  assert.equal((css.match(/--om-card-material:\s*var\(--om-reflective-environment/g) ?? []).length, 2);
  assert.ok(compactHome.includes("background:var(--om-card-material);"));
  for (const card of [".theme-card", ".creative-template", ".image-canvas-project", ".image-asset", ".task-focus"]) {
    assert.ok(css.includes(card), card);
  }
  assert.ok(pointer.includes("installReflectiveEnvironment()"));
  assert.ok(pointer.includes("syncEnvironment();"));
  assert.ok(pointer.includes("disposeEnvironment?.();"));
});

test("studio card effects inherit the current material instead of a more-specific legacy glass skin", () => {
  assert.ok(compactStudio.includes(':root[data-interface-style="orbit"].image-studio[data-inspira-card]{border-color:var(--line);background:var(--om-card-material);'));
  assert.ok(compactStudio.includes(':root[data-interface-style="orbit"].image-studio[data-inspira-card].image-asset--selected{border-color:var(--orbit-accent);background:var(--om-selected-material);'));
  assert.ok(compactStudio.includes(':root[data-interface-style="orbit"].image-studio[data-inspira-card].image-canvas-project--unavailable{border-color:color-mix(insrgb,var(--danger)44%,var(--line));background:var(--om-reading);'));
  const orbitEffects = studioCss.slice(studioCss.indexOf(':root[data-interface-style="orbit"] .image-studio [data-inspira-card]'), studioCss.indexOf(':root[data-interface-style="simple"]'));
  assert.deepEqual([...orbitEffects.matchAll(/#[a-f\d]{3,8}\b/gi)], []);
  for (const token of ["--orbit-reflector", "--orbit-accent", "--orbit-accent-secondary", "--om-rim", "--om-shadow"]) {
    assert.ok(orbitEffects.includes(`var(${token})`), token);
  }
  assert.ok(!/backdrop-filter|animation:|requestAnimationFrame/.test(orbitEffects));
  assert.ok(studioCss.includes('transform: perspective(800px) translateY(-4px) rotateX(var(--studio-rotate-x)) rotateY(var(--studio-rotate-y));'));
});

test("settings previews show the current independent day and night palettes", () => {
  const previews = css.slice(css.indexOf("/* Both mode previews"), css.indexOf("/* Low-frequency product commands"));
  for (const declaration of [
    "--preview-ground: #F5F3F1;", "--preview-glass: #FFFDFC;", "--preview-accent: #C34525;",
    "--preview-ground: #101115;", "--preview-glass: #181921;", "--preview-accent: #4DDBE8;",
  ]) assert.ok(previews.includes(declaration), declaration);
  for (const selector of [".theme-card__preview--day", ".theme-card__preview--night", ".interface-style-thumbnail--orbit"]) {
    assert.ok(previews.includes(selector), selector);
  }
  const orbitThumbnail = previews.slice(previews.indexOf(':root[data-interface-style] .interface-style-thumbnail--orbit'));
  assert.ok(orbitThumbnail.includes(':root[data-interface-style][data-theme="day"] .interface-style-thumbnail--orbit'));
  assert.ok(orbitThumbnail.includes("background: var(--preview-ground);"));
  assert.ok(orbitThumbnail.includes("var(--preview-raised)"));
  assert.ok(!orbitThumbnail.includes("var(--orbit-"));
  assert.ok(!orbitThumbnail.includes("var(--om-"));
  assert.ok(!previews.includes('data-interface-style="simple"'));
  assert.ok(!/animation:|transform:|backdrop-filter:/.test(previews));
  assert.ok(css.includes("--preview-accent: Highlight;"));
  assert.ok(css.includes("--orbit-reflector: transparent;"));
});

test("source-adapted hover expansion includes bare and focus buttons without idle work", () => {
  const accent = css.slice(css.indexOf("/* Source adaptation: Inspira InteractiveHoverButton.vue"));
  assert.ok(accent.includes("cc384ec9"));
  assert.ok(accent.includes('button:not(:disabled)'));
  assert.ok(accent.includes(":is(:hover, :focus-visible)"));
  assert.ok(accent.includes("from { background-size: 8px 8px; }"));
  assert.ok(accent.includes("to { background-size: 600% 600%; }"));
  assert.ok(accent.includes("300ms var(--v9-ease-out) 1 both"));
  assert.ok(accent.includes("var(--primary) 16%, transparent"));
  assert.ok(!/background-color:|color:|transform:|width:|height:|content:|infinite/.test(accent));
  for (const exception of [
    '[aria-disabled="true"]', '[class*="danger"]', '[class*="delete"]',
    '[class*="destructive"]', '[data-variant="destructive"]',
    '[data-orbit-protected="true"]', '.desktop-caption *', '.approval-card *',
    '.approval-request *', '.policy-dialog *', '.autodrive-dialog *',
    '[role="alertdialog"] *', '[hidden] *', '[inert] *',
    "prefers-reduced-motion: no-preference", "prefers-reduced-transparency: no-preference",
    "prefers-contrast: no-preference", "forced-colors: none",
  ]) assert.ok(accent.includes(exception), exception);
});
