import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const q = JSON.stringify;
const triggerSelector = '[data-testid="home-brand-menu-trigger"]';
const menuSelector = '[data-home-brand-menu="open"][role="menu"]';
const itemSelector = `${menuSelector} [role="menuitem"]`;
const signatureSelector = '[data-testid="home-haiming-signature"]';
const themeToggleSelector = [
  '.app-topbar button[aria-label="\u5207\u6362\u5230\u65e5\u95f4\u4e3b\u9898"]',
  '.app-topbar button[aria-label="\u5207\u6362\u5230\u591c\u95f4\u4e3b\u9898"]',
  '.app-topbar button[aria-label="Switch to light theme"]',
  '.app-topbar button[aria-label="Switch to dark theme"]',
].join(",");

function inspectStartupElectric(selector) {
  const host = document.querySelector(selector);
  const image = host?.querySelector("img");
  const canvas = host?.querySelector("canvas");
  const rect = (element) => {
    if (!element) return null;
    const value = element.getBoundingClientRect();
    return { x: value.x, y: value.y, width: value.width, height: value.height };
  };
  let pixels = null;
  if (canvas) {
    try {
      const context = canvas.getContext("2d");
      if (context) {
        const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let nonzeroAlpha = 0;
        let maxAlpha = 0;
        let hash = 2166136261;
        for (let index = 0; index < data.length; index++) {
          hash = Math.imul(hash ^ data[index], 16777619);
          if (index % 4 === 3) {
            if (data[index] > 0) nonzeroAlpha++;
            maxAlpha = Math.max(maxAlpha, data[index]);
          }
        }
        pixels = { nonzeroAlpha, maxAlpha, hash: hash >>> 0 };
      } else pixels = { error: "Canvas2D context unavailable" };
    } catch (error) {
      pixels = { error: String(error) };
    }
  }
  return {
    at: performance.now(),
    exists: !!host,
    state: host?.dataset.electricState ?? null,
    draws: Number(host?.dataset.electricDraws || 0),
    flowState: host?.dataset.flowState ?? null,
    powerSource: host?.dataset.flowPowerSource ?? null,
    root: { ...document.documentElement.dataset },
    visibility: document.visibilityState,
    rect: rect(host),
    img: image ? {
      currentSrc: image.currentSrc, src: image.src, complete: image.complete,
      naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight, rect: rect(image),
    } : null,
    canvas: canvas ? {
      width: canvas.width, height: canvas.height, rect: rect(canvas),
      cssVisibility: getComputedStyle(canvas).visibility, ...pixels,
    } : null,
  };
}

// Serializable in either the owned main renderer or the native startup renderer.
export function startupElectricExpression(
  selector = "[data-startup-loader] [data-reactbits-electric-logo]",
) {
  return `(${inspectStartupElectric.toString()})(${q(selector)})`;
}

export async function readStartupElectric(renderer, selector) {
  return renderer.evaluate(startupElectricExpression(selector));
}

function inspectHomeBrand() {
  const trigger = document.querySelector('[data-testid="home-brand-menu-trigger"]');
  const menu = document.querySelector('[data-home-brand-menu="open"][role="menu"]');
  const signature = document.querySelector('[data-testid="home-haiming-signature"]');
  const items = [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])];
  const surface = (element) => {
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    const css = getComputedStyle(element);
    return {
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom },
      styles: {
        color: css.color, background: css.backgroundColor, borderColor: css.borderColor,
        display: css.display, visibility: css.visibility, opacity: css.opacity,
        outlineStyle: css.outlineStyle, outlineWidth: css.outlineWidth, outlineColor: css.outlineColor,
      },
    };
  };
  return {
    at: performance.now(), root: { ...document.documentElement.dataset },
    viewport: { width: innerWidth, height: innerHeight }, visibility: document.visibilityState,
    hidden: document.hidden, documentFocused: document.hasFocus(),
    focused: { trigger: document.activeElement === trigger, itemIndex: items.indexOf(document.activeElement),
      composer: document.activeElement === document.querySelector(".composer textarea") },
    trigger: trigger ? { ...surface(trigger), label: trigger.getAttribute("aria-label"),
      haspopup: trigger.getAttribute("aria-haspopup"), expanded: trigger.getAttribute("aria-expanded"),
      controls: trigger.getAttribute("aria-controls") } : null,
    menu: menu ? { ...surface(menu), id: menu.id, role: menu.getAttribute("role"),
      label: menu.getAttribute("aria-label"), items: items.map((item) => ({ text: item.textContent.trim(), ...surface(item) })) } : null,
    signature: signature ? { ...surface(signature), state: signature.dataset.signatureState,
      flowState: signature.dataset.flowState, powerSource: signature.dataset.flowPowerSource,
      role: signature.getAttribute("role"), label: signature.getAttribute("aria-label"),
      paths: [...signature.querySelectorAll("path")].map((path) => {
        const css = getComputedStyle(path);
        return { d: path.getAttribute("d"), dasharray: css.strokeDasharray, dashoffset: css.strokeDashoffset,
          animation: css.animationName, animationState: css.animationPlayState, stroke: css.stroke };
      }) } : null,
    media: Object.fromEntries([
      "prefers-reduced-motion: reduce", "prefers-reduced-transparency: reduce",
      "prefers-contrast: more", "forced-colors: active",
    ].map((query) => [query, matchMedia(`(${query})`).matches])),
  };
}

export async function runHomeBrandControls({
  renderer, click, key, waitFor, sleep, capture, reload, selectSession, fixture, setStage = () => {},
}) {
  assert.ok(fixture?.known, "Natural brand controls require an existing synthetic empty session");
  const read = () => renderer.evaluate(`(${inspectHomeBrand.toString()})()`);
  const wait = (expression) => waitFor(renderer, expression);
  const receipt = {
    name: "home-brand-natural-controls",
    scope: "Natural menu and keyboard controls in simple/orbit and day/night; not the complete startup/title matrix.",
    boundaries: [
      "Only real preference APIs, topbar theme controls, reloads, session selection, clicks and keys change product state.",
      "No scene-power/media override, random override, signature state write or canvas draw is performed.",
      "A static signature under actual motion constraints is recorded, not relabelled as observed animation.",
      "Menu show/hide is local component state, not a persisted visibility preference or probability test.",
    ],
    cases: [], restoration: null,
  };
  const original = await renderer.evaluate("(async()=>({preferences:await window.mingshen.getUiPreferences(),theme:document.documentElement.dataset.theme,storedTheme:localStorage.getItem('mingshen.theme'),selectedSession:document.querySelector('.session-row--selected')?.closest('[data-session-id]')?.dataset.sessionId??null}))()");
  receipt.original = original;
  assert.ok(["day", "night"].includes(original.theme), "The actual original day/night theme must be measurable");
  let failure;
  const savePreferences = (preferences) => renderer.evaluate(`window.mingshen.saveUiPreferences(${q(preferences)})`);
  const changeTheme = async (theme) => {
    if (await renderer.evaluate("document.documentElement.dataset.theme") !== theme) await click(themeToggleSelector);
    await wait(`document.documentElement.dataset.theme===${q(theme)}`);
    await waitFor(renderer, "!document.documentElement.dataset.v9Transition", 5_000);
    await renderer.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
  };
  const expectClosed = async (signatureVisible, triggerFocused = true) => {
    await wait(`!document.querySelector(${q(menuSelector)})&&!!document.querySelector(${q(signatureSelector)})===${signatureVisible}`);
    const state = await read();
    assert.equal(state.trigger?.expanded, "false");
    assert.equal(state.trigger.controls, null);
    assert.equal(state.focused.trigger, triggerFocused);
    return state;
  };
  const expectFocus = async (index) => {
    await wait(`document.activeElement===document.querySelectorAll(${q(itemSelector)})[${index}]`);
    const state = await read();
    assert.equal(state.trigger?.expanded, "true");
    assert.equal(state.trigger.controls, state.menu?.id);
    assert.equal(state.focused.itemIndex, index);
    return { index, items: state.menu.items.map((item) => item.text), expanded: state.trigger.expanded };
  };
  const assertVisible = (surface, viewport, label) => {
    assert.ok(surface?.rect.width > 0 && surface.rect.height > 0, `${label} must have a real layout rectangle`);
    assert.notEqual(surface.styles.display, "none");
    assert.notEqual(surface.styles.visibility, "hidden");
    assert.ok(Number(surface.styles.opacity) > 0, `${label} must not be fully transparent`);
    assert.ok(surface.rect.x >= -1 && surface.rect.y >= -1
      && surface.rect.right <= viewport.width + 1 && surface.rect.bottom <= viewport.height + 1,
    `${label} must remain within the actual renderer viewport`);
  };
  const screenshot = async (name) => {
    const result = await capture(name);
    if (Buffer.isBuffer(result) || result instanceof Uint8Array) {
      return { name, bytes: result.byteLength, sha256: createHash("sha256").update(result).digest("hex") };
    }
    return { name, ...(typeof result === "string" ? { file: result } : {}) };
  };
  try {
    for (const style of ["simple", "orbit"]) {
      await savePreferences({ ...original.preferences, interfaceStyle: style, defaultLayout: "chat" });
      for (const theme of ["day", "night"]) {
        setStage(`natural home-brand controls/${style}/${theme}`);
        await reload();
        await wait(`document.documentElement.dataset.interfaceStyle===${q(style)}&&!document.querySelector('.app-loading')`);
        await selectSession(fixture.known);
        await wait(`!!document.querySelector(${q(triggerSelector)})`);
        await changeTheme(theme);
        const entry = { style, theme, status: "running", keyboard: [], screenshots: [] };
        receipt.cases.push(entry);
        entry.initial = await read();
        entry.hostPower = await renderer.evaluate("window.mingshen.getScenePowerState()");
        assert.equal(entry.initial.root.interfaceStyle, style);
        assert.equal(entry.initial.root.theme, theme);
        assert.equal(entry.initial.trigger?.haspopup, "menu");
        assert.equal(entry.initial.trigger.expanded, "false");
        assertVisible(entry.initial.trigger, entry.initial.viewport, "Brand trigger");
        await click(triggerSelector);
        await wait(`!!document.querySelector(${q(menuSelector)})`);
        entry.open = await read();
        assert.equal(entry.open.trigger.expanded, "true");
        assert.equal(entry.open.menu?.role, "menu");
        assert.equal(entry.open.trigger.controls, entry.open.menu.id);
        assert.equal(entry.open.menu.label, entry.open.trigger.label);
        assert.equal(entry.open.menu.items.length, entry.initial.signature ? 2 : 1);
        await expectFocus(0);
        assertVisible(entry.open.menu, entry.open.viewport, "Appearance menu");
        entry.screenshots.push(await screenshot(`home-brand-${style}-${theme}-menu`));
        await click(triggerSelector);
        entry.triggerClosed = await expectClosed(!!entry.initial.signature);
        await click(triggerSelector);
        await expectFocus(0);
        await click(`${menuSelector} button:first-of-type`);
        entry.shown = await expectClosed(true);
        assert.equal(entry.shown.signature.role, "img");
        assert.equal(entry.shown.signature.label, "Haiming");
        assert.equal(entry.shown.signature.paths.length, 7);
        assert.ok(entry.shown.signature.paths.every((path) => path.d));
        assertVisible(entry.shown.signature, entry.shown.viewport, "Haiming signature");
        entry.motionSamples = [entry.shown];
        await sleep(180);
        entry.motionSamples.push(await read());
        await sleep(900);
        entry.motionSamples.push(await read());
        await sleep(2100);
        await wait(`document.querySelector(${q(signatureSelector)})?.dataset.signatureState==='static'`);
        entry.settled = await read();
        entry.motionSamples.push(entry.settled);
        assert.equal(entry.settled.signature.paths.length, 7);
        const strokeSamples = entry.motionSamples.map((sample) => q(sample.signature.paths.map((path) => path.dashoffset)));
        entry.motion = {
          states: entry.motionSamples.map((sample) => sample.signature.state),
          observedStrokeChange: new Set(strokeSamples).size > 1,
          result: new Set(strokeSamples).size > 1 ? "Observed finite SVG stroke change and static completion"
            : "Static signature observed under the recorded actual motion conditions; animation not certified",
        };
        entry.screenshots.push(await screenshot(`home-brand-${style}-${theme}-signature`));
        await key("ArrowDown", "ArrowDown", 40);
        entry.keyboard.push({ key: "ArrowDown opens", ...await expectFocus(0) });
        assert.equal((await read()).menu.items.length, 2);
        for (const [name, virtualKey, index] of [["End", 35, 1], ["ArrowDown", 40, 0],
          ["ArrowUp", 38, 1], ["Home", 36, 0], ["End", 35, 1]]) {
          await key(name, name, virtualKey);
          entry.keyboard.push({ key: name, ...await expectFocus(index) });
        }
        await key("Escape", "Escape", 27);
        entry.escaped = await expectClosed(true);
        await key("ArrowDown", "ArrowDown", 40);
        await expectFocus(0);
        await key("Enter", "Enter", 13);
        entry.keyboardReplay = await expectClosed(true);
        await key("ArrowDown", "ArrowDown", 40);
        await expectFocus(0);
        await key("End", "End", 35);
        await expectFocus(1);
        await key("Enter", "Enter", 13);
        entry.hidden = await expectClosed(false);
        await click(triggerSelector);
        await expectFocus(0);
        assert.equal((await read()).menu.items.length, 1);
        await click(".composer textarea");
        entry.outsideClosed = await expectClosed(false, false);
        assert.equal(entry.outsideClosed.focused.composer, true);
        entry.status = "passed";
      }
    }
  } catch (error) {
    failure = error;
    const running = receipt.cases.findLast((entry) => entry.status === "running");
    if (running) { running.status = "failed"; running.failure = String(error.stack || error); }
  } finally {
    setStage("restore original home-brand preferences and theme");
    try {
      await savePreferences(original.preferences);
      await reload();
      await wait("!document.querySelector('.app-loading')&&!!document.querySelector('.app-topbar')");
      await changeTheme(original.theme);
      if (original.selectedSession) await selectSession(original.selectedSession);
      const restored = await renderer.evaluate("(async()=>({preferences:await window.mingshen.getUiPreferences(),theme:document.documentElement.dataset.theme,storedTheme:localStorage.getItem('mingshen.theme'),style:document.documentElement.dataset.interfaceStyle,selectedSession:document.querySelector('.session-row--selected')?.closest('[data-session-id]')?.dataset.sessionId??null}))()");
      assert.deepEqual(restored.preferences, original.preferences, "The helper must restore the original real preferences");
      assert.equal(restored.theme, original.theme);
      assert.equal(restored.storedTheme, original.storedTheme, "Natural theme controls must restore the original stored theme");
      assert.equal(restored.style, original.preferences.interfaceStyle);
      if (original.selectedSession) assert.equal(restored.selectedSession, original.selectedSession);
      receipt.restoration = { status: "passed", ...restored };
    } catch (error) {
      receipt.restoration = { status: "failed", error: String(error.stack || error) };
      failure = failure ? new AggregateError([failure, error], "Controls and preference restoration failed") : error;
    }
  }
  if (failure) {
    failure.controlsReceipt = receipt;
    throw failure;
  }
  assert.equal(receipt.cases.length, 4);
  receipt.success = true;
  return receipt;
}
