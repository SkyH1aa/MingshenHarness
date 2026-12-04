import assert from "node:assert/strict";

// This function is serialized into the owned synthetic renderer; keep it self-contained.
export function installStreamBackgroundObservation(interfaceStyle = "orbit", initialPalette = "day", fixtureMessageCount = 0) {
  const simple = interfaceStyle === "simple";
  if (!simple && interfaceStyle !== "orbit") throw new Error("Unknown backdrop style");
  if (!["day", "night"].includes(initialPalette)) throw new Error("Unknown backdrop palette");
  if (!Number.isSafeInteger(fixtureMessageCount) || fixtureMessageCount < 0) throw new Error("Invalid fixture message count");
  const rootSelector = simple
    ? 'main.chat-view:not(.chat-view--quick) > .workbench-field[data-backdrop="cubes"]'
    : '.app-shell--orbit > .workbench-field[data-backdrop="orbit-scenes"][data-backdrop-scope="shell"]';
  const sceneNames = ["web-threads", "ghost-fibers", "aero-shards"];
  const root = document.querySelector(rootSelector);
  const shell = root?.parentElement;
  const scene = root?.querySelector(simple ? ":scope > canvas.workbench-field__cubes" : ":scope > canvas.orbit-scene__canvas");
  const particles = root?.querySelector(":scope > canvas.workbench-field__pattern");
  if (!root || !shell || !scene || (!simple && (!particles || !sceneNames.includes(root.dataset.orbitScene))))
    throw new Error("The shell must expose one selected scene and its independent particle canvas");
  const selectedScene = simple ? "cubes" : root.dataset.orbitScene;
  const started = performance.now();
  const data = {
    interfaceStyle, initialPalette, fixtureMessageCount, selectedScene, samples: 0, mutations: 0, violations: [], omittedViolations: 0, checkpoints: [], pixels: [],
    counters: simple ? { cubes: { clearCalls: 0 } } : { scene: { clearCalls: 0 }, particles: { clearCalls: 0 } },
    scope: simple ? "One conversation-owned Cubes canvas remains mounted during natural send, history reading, token output and native typing." : "One shell-wide selected Canvas2D scene and its independent particle canvas remain mounted during natural send, history reading, token output and native typing.",
    activityBoundary: "clearCalls count successful native clearRect calls on the captured contexts, not RAF callbacks, React renders, GPU work or a frame-rate measurement. Engine diagnostics are separately labeled self-reported. Non-empty changing pixels, changed area and channel deltas are independently sampled outside the measured interval. Raw canvas samples do not include CSS masks or foreground occlusion; resolved styles and full-workspace screenshots separately cover the displayed result.",
    occlusionBoundary: "Geometry, stacking and hit tests establish background placement and input reachability, not text contrast or pixel-level visual readability; the companion full-workspace screenshots remain review evidence.",
  };
  const record = (reason, detail = {}) => {
    const value = { atMs: performance.now() - started, reason, ...detail };
    if (data.violations.length < 40) data.violations.push(value);
    else data.omittedViolations++;
  };
  const captured = simple ? { cubes: scene } : { scene, particles };
  const contexts = new WeakMap();
  for (const [name, canvas] of Object.entries(captured)) {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Missing real Canvas2D context for " + name);
    contexts.set(context, data.counters[name]);
  }
  const prototype = CanvasRenderingContext2D.prototype;
  const original = Object.getOwnPropertyDescriptor(prototype, "clearRect");
  if (!original || typeof original.value !== "function" || !original.configurable)
    throw new Error("Cannot transparently observe Canvas2D.clearRect");
  const replacement = function (...args) {
    const result = Reflect.apply(original.value, this, args);
    const counter = contexts.get(this);
    if (counter) counter.clearCalls++;
    return result;
  };
  Object.defineProperty(prototype, "clearRect", { ...original, value: replacement });
  let stopped = false;
  const sample = (phase) => {
    data.samples++;
    if (!root.isConnected || root.parentElement !== shell || Object.values(captured).some(canvas => !canvas.isConnected || canvas.parentElement !== root))
      record("captured-background-detached", { phase });
    if (!simple && (root.dataset.orbitScene !== selectedScene || scene.dataset.orbitScene !== selectedScene))
      record("selected-scene-changed", { phase });
  };
  const relevantSelector = '.workbench-field[data-backdrop="orbit-scenes"], .workbench-field[data-backdrop="cubes"], canvas.orbit-scene__canvas, canvas.workbench-field__pattern, canvas.workbench-field__cubes';
  const observer = new MutationObserver((records) => {
    for (const mutation of records) {
      for (const node of [...mutation.addedNodes, ...mutation.removedNodes]) {
        if (!(node instanceof Element)) continue;
        if (node === root || node === scene || node === particles || node.contains(root) ||
          node.contains(scene) || (particles && node.contains(particles)) || node.matches(relevantSelector) ||
          node.querySelector(relevantSelector)) {
          data.mutations++;
          record("background-tree-mutation", { connected: node.isConnected });
        }
      }
    }
    sample("mutation");
  });
  observer.observe(document.documentElement, { subtree: true, childList: true });
  const rectangle = (element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
  };
  const reachable = (selector) => {
    const element = document.querySelector(selector);
    if (!element) return { selector, visible: false, reachable: false };
    const rect = rectangle(element), style = getComputedStyle(element);
    const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
    const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
    const visible = right > left && bottom > top && style.display !== "none" &&
      style.visibility === "visible" && Number(style.opacity) > 0 && !element.closest("[hidden]");
    const points = visible ? [0.35, 0.5, 0.65].map((fraction) => {
      const x = left + (right - left) * fraction, y = top + (bottom - top) * fraction;
      const hit = document.elementFromPoint(x, y);
      return { x, y, reachable: Boolean(hit && (hit === element || element.contains(hit))) };
    }) : [];
    return { selector, visible, reachable: points.some((point) => point.reachable), points, rect };
  };
  const checkpoint = (phase, expectations) => {
    sample(phase);
    const style = getComputedStyle(root), rect = rectangle(root), shellRect = rectangle(shell);
    const tolerance = 2;
    const viewport = { width: innerWidth, height: innerHeight };
    const coversShell = simple
      ? Math.abs(rect.left - shellRect.left) <= tolerance && Math.abs(rect.top - shellRect.top) <= tolerance &&
        Math.abs(rect.right - shellRect.right) <= tolerance && Math.abs(rect.bottom - shellRect.bottom) <= tolerance
      : style.position === "fixed" && rect.width > 0 && rect.height > 0 &&
        rect.left <= shellRect.left + tolerance && rect.top <= shellRect.top + tolerance &&
        rect.right >= shellRect.right - tolerance && rect.bottom >= shellRect.bottom - tolerance &&
        rect.left >= -tolerance && rect.top >= -tolerance &&
        rect.right <= viewport.width + tolerance && rect.bottom <= viewport.height + tolerance;
    const otherScenes = sceneNames.filter((name) => name !== selectedScene).map((name) => ({
      scene: name, count: document.querySelectorAll('canvas.orbit-scene__canvas[data-orbit-scene="' + name + '"]').length,
    }));
    const structure = {
      rootCount: document.querySelectorAll(rootSelector).length,
      orbitRootCount: document.querySelectorAll('.workbench-field[data-backdrop="orbit-scenes"]').length,
      sceneCanvasCount: document.querySelectorAll("canvas.orbit-scene__canvas").length,
      particleCanvasCount: document.querySelectorAll("canvas.workbench-field__pattern").length,
      cubesCanvasCount: simple ? document.querySelectorAll("canvas.workbench-field__cubes").length : 0,
      sameRoot: document.querySelector(rootSelector) === root,
      sameScene: root.querySelector(simple ? ":scope > canvas.workbench-field__cubes" : ":scope > canvas.orbit-scene__canvas") === scene,
      sameParticles: simple || root.querySelector(":scope > canvas.workbench-field__pattern") === particles,
      selectedScene, canvasScene: simple ? "cubes" : scene.dataset.orbitScene, otherScenes,
      flowState: root.dataset.flowState, powerSource: root.dataset.flowPowerSource,
      render: Object.fromEntries(Object.entries(captured).map(([name, canvas]) => [name, {
        mode: canvas.dataset.renderMode, quality: canvas.dataset.renderQuality, declaredFrameBudget: canvas.dataset.frameBudget,
        display: getComputedStyle(canvas).display, visibility: getComputedStyle(canvas).visibility, opacity: getComputedStyle(canvas).opacity,
        selfReportedMetrics: simple ? canvas.__mingshenCubesMetrics?.() ?? null : canvas.__mingshenBackdropMetrics ? { ...canvas.__mingshenBackdropMetrics } : null,
      }])),
      ariaHidden: root.getAttribute("aria-hidden"), pointerEvents: style.pointerEvents,
      position: style.position, zIndex: style.zIndex, rect, shellRect, viewport, coversShell,
      targets: [".composer textarea", ".sidebar-host", ".app-topbar", ".workspace-panel .side-panel", ".conversation-scroll"].map(reachable),
    };
    if (simple) {
      const channels = (value) => {
        const hex = value.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
        if (hex) {
          const expanded = hex[1].length === 3 ? [...hex[1]].map(value => value + value).join("") : hex[1];
          return [0, 2, 4].map(offset => Number.parseInt(expanded.slice(offset, offset + 2), 16) / 255);
        }
        const rgb = value.match(/^rgba?\(\s*([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)/);
        return rgb ? rgb.slice(1, 4).map(Number).map(value => value / 255) : null;
      };
      const luminance = (value) => {
        const rgb = channels(value);
        if (!rgb) return null;
        const linear = rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
        return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
      };
      const mainStyle = getComputedStyle(shell), paperStyle = getComputedStyle(shell, "::after"), wingStyle = getComputedStyle(shell, "::before");
      const ground = mainStyle.getPropertyValue("--simple-reading-paper").trim();
      const groundLuminance = luminance(ground);
      structure.reading = { marker: shell.dataset.simpleReading ?? null, palette: document.documentElement.dataset.theme,
        runState: shell.dataset.runState ?? null, home: shell.dataset.workspaceHome === "true",
        ground, groundLuminance, backgroundColor: mainStyle.backgroundColor, backgroundImage: mainStyle.backgroundImage,
        material: { content: paperStyle.content, display: paperStyle.display, opacity: paperStyle.opacity,
          position: paperStyle.position, zIndex: paperStyle.zIndex, pointerEvents: paperStyle.pointerEvents,
          backgroundColor: paperStyle.backgroundColor, backgroundImage: paperStyle.backgroundImage,
          left: paperStyle.left, right: paperStyle.right, width: paperStyle.width, height: paperStyle.height,
          filter: paperStyle.filter, mixBlendMode: paperStyle.mixBlendMode, boxShadow: paperStyle.boxShadow },
        wings: { content: wingStyle.content, display: wingStyle.display, opacity: wingStyle.opacity,
          position: wingStyle.position, zIndex: wingStyle.zIndex, pointerEvents: wingStyle.pointerEvents,
          backgroundColor: wingStyle.backgroundColor, backgroundImage: wingStyle.backgroundImage,
          backgroundRepeat: wingStyle.backgroundRepeat, backgroundSize: wingStyle.backgroundSize,
          backgroundPosition: wingStyle.backgroundPosition, left: wingStyle.left, right: wingStyle.right,
          width: wingStyle.width, filter: wingStyle.filter, mixBlendMode: wingStyle.mixBlendMode },
        maskImage: getComputedStyle(scene).maskImage,
        boundary: "Resolved CSS foreground/opaque center-paper ratios and separately recorded edge-wing styles, not a full screenshot accessibility audit; center and side appearance are also saved outside timing.",
        text: [".message--assistant .message__content", ".composer textarea"].map(selector => {
          const element = document.querySelector(selector), foreground = element ? getComputedStyle(element).color : "";
          const foregroundLuminance = luminance(foreground);
          return { selector, foreground, ratio: groundLuminance === null || foregroundLuminance === null ? null : (Math.max(groundLuminance, foregroundLuminance) + 0.05) / (Math.min(groundLuminance, foregroundLuminance) + 0.05) };
        }) };
    }
    const entry = { phase, atMs: performance.now() - started, structure,
      counters: Object.fromEntries(Object.entries(data.counters).map(([name, value]) => [name, { ...value }])) };
    if (simple) entry.expectations = {
      messageCount: fixtureMessageCount,
      palette: expectations?.palette ?? initialPalette,
    };
    if (data.checkpoints.length >= 32) throw new Error("Background checkpoint bound exceeded");
    data.checkpoints.push(entry);
    return entry;
  };
  const previousPixels = new Map();
  const capturePixels = (phase) => {
    const images = Object.fromEntries(Object.entries(captured).map(([name, canvas]) => {
      const sampleCanvas = document.createElement("canvas");
      sampleCanvas.width = 96; sampleCanvas.height = 54;
      const context = sampleCanvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("Missing isolated pixel sampling context");
      context.drawImage(canvas, 0, 0, 96, 54);
      const pixels = context.getImageData(0, 0, 96, 54).data;
      let hash = 2166136261, nonTransparent = 0, changedPixels = 0, absoluteDelta = 0, maxChannelDelta = 0;
      const previous = previousPixels.get(name);
      for (let index = 0; index < pixels.length; index++) {
        hash = Math.imul(hash ^ pixels[index], 16777619);
        if (index % 4 === 3 && pixels[index] > 0) nonTransparent++;
      }
      if (previous) {
        for (let index = 0; index < pixels.length; index += 4) {
          let changed = false;
          for (let channel = 0; channel < 4; channel++) {
            const delta = Math.abs(pixels[index + channel] - previous.pixels[index + channel]);
            changed ||= delta > 0; absoluteDelta += delta; maxChannelDelta = Math.max(maxChannelDelta, delta);
          }
          if (changed) changedPixels++;
        }
      }
      previousPixels.set(name, { phase, pixels });
      const sides = simple ? Object.fromEntries(["left", "right"].map(side => {
        let sideHash = 2166136261, sideNonTransparent = 0;
        for (let y = 0; y < 54; y++) for (let x = side === "left" ? 0 : 84; x < (side === "left" ? 12 : 96); x++) {
          const offset = (y * 96 + x) * 4;
          for (let channel = 0; channel < 4; channel++) sideHash = Math.imul(sideHash ^ pixels[offset + channel], 16777619);
          if (pixels[offset + 3]) sideNonTransparent++;
        }
        return [side, { hash: sideHash >>> 0, nonTransparent: sideNonTransparent }];
      })) : null;
      return [name, { width: canvas.width, height: canvas.height, sampledWidth: 96, sampledHeight: 54,
        hash: hash >>> 0, nonTransparent, comparedTo: previous?.phase ?? null,
        changedPixels: previous ? changedPixels : null,
        changedPixelRatio: previous ? changedPixels / (96 * 54) : null,
        meanChannelDelta: previous ? absoluteDelta / pixels.length : null,
        maxChannelDelta: previous ? maxChannelDelta : null, sides }];
    }));
    const result = { phase, atMs: performance.now() - started, images };
    if (data.pixels.length >= 12) throw new Error("Background pixel sample bound exceeded");
    data.pixels.push(result);
    return result;
  };
  const stop = () => {
    if (stopped) return;
    stopped = true; observer.disconnect();
    if (Object.getOwnPropertyDescriptor(prototype, "clearRect")?.value !== replacement)
      throw new Error("Canvas observation ownership changed before restore");
    Object.defineProperty(prototype, "clearRect", original);
  };
  try { checkpoint("installed"); } catch (error) { stop(); throw error; }
  return { data, sample, checkpoint, capturePixels, stop };
}

export function assertStreamBackgroundEvidence(data, phases = ["baseline", "tokenOnly", "typing"]) {
  const simple = data.interfaceStyle === "simple", names = simple ? ["cubes"] : ["scene", "particles"];
  const cssLayers = (value) => {
    if (typeof value !== "string") return [];
    const layers = [];
    let depth = 0, start = 0;
    for (let index = 0; index < value.length; index++) {
      if (value[index] === "(") depth++;
      else if (value[index] === ")") depth--;
      else if (value[index] === "," && depth === 0) {
        layers.push(value.slice(start, index).trim()); start = index + 1;
      }
    }
    layers.push(value.slice(start).trim());
    return layers;
  };
  if (simple) assert.ok(Number.isSafeInteger(data.fixtureMessageCount) && data.fixtureMessageCount >= 0,
    "Simple background requires an independent fixture message count");
  assert.ok((simple ? ["cubes"] : ["web-threads", "ghost-fibers", "aero-shards"]).includes(data.selectedScene));
  assert.ok(data.samples >= 10, "Background lifecycle observation did not collect enough sampling points");
  assert.deepEqual(data.violations, [], "Persistent background detached, changed scene or mutated its tree");
  assert.equal(data.omittedViolations, 0);
  for (const checkpoint of data.checkpoints) {
    const value = checkpoint.structure;
    for (const key of simple ? ["rootCount", "cubesCanvasCount"] : ["rootCount", "orbitRootCount", "sceneCanvasCount", "particleCanvasCount"])
      assert.equal(value[key], 1, checkpoint.phase + ": expected exactly one " + key);
    for (const key of ["sameRoot", "sameScene", "sameParticles", "coversShell"])
      assert.equal(value[key], true, checkpoint.phase + ": " + key);
    assert.equal(value.canvasScene, data.selectedScene);
    assert.ok(value.otherScenes.every((scene) => scene.count === 0), "A non-selected background scene is mounted");
    assert.equal(value.ariaHidden, "true");
    assert.equal(value.pointerEvents, "none");
    assert.equal(value.position, simple ? "absolute" : "fixed", checkpoint.phase + ": background position must match its ownership scope");
    assert.ok(Number.isFinite(Number(value.zIndex)) && Number(value.zIndex) <= 0, "Background must stay in its non-foreground stacking layer");
    assert.ok(value.targets.every((target) => target.visible && target.reachable),
      checkpoint.phase + ": a business surface is hidden or cannot receive pointer input");
    if (simple) {
      assert.equal(value.orbitRootCount + value.sceneCanvasCount + value.particleCanvasCount, 0, "Simple must not mount Orbit canvases");
      const expected = checkpoint.expectations, reading = value.reading, canvas = value.render.cubes;
      assert.ok(expected && expected.messageCount === data.fixtureMessageCount && ["day", "night"].includes(expected.palette),
        checkpoint.phase + ": missing independent Simple message-count/palette expectation");
      assert.equal(reading.palette, expected.palette, checkpoint.phase + ": Simple palette differs from the requested app palette");
      assert.notEqual(canvas.display, "none", checkpoint.phase + ": Simple Cubes are display-hidden");
      assert.equal(canvas.visibility, "visible", checkpoint.phase + ": Simple Cubes are visibility-hidden");
      assert.ok(Number.isFinite(Number(canvas.opacity)) && Number(canvas.opacity) > 0, checkpoint.phase + ": Simple Cubes are transparent");
      if (expected.messageCount > 0) {
        assert.equal(reading.marker, "true", checkpoint.phase + ": Simple conversation with messages must retain a reading center");
        assert.equal(reading.home, false, checkpoint.phase + ": a conversation with messages must not be treated as home");
        assert.equal(reading.groundLuminance, expected.palette === "day" ? 1 : 0,
          checkpoint.phase + ": reading center must be pure white by day and pure black at night");
        const material = reading.material, color = expected.palette === "day" ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)";
        assert.ok(material && !["none", "normal", ""].includes(material.content) && material.display !== "none" && Number(material.opacity) === 1,
          checkpoint.phase + ": reading center paper layer must be present");
        assert.equal(material.position, "absolute"); assert.equal(material.zIndex, "-1"); assert.equal(material.pointerEvents, "none");
        assert.equal(material.backgroundColor, color, checkpoint.phase + ": resolved center paper must be the exact opaque palette color");
        assert.equal(material.backgroundImage, "none", checkpoint.phase + ": reading center paper must use solid RGB instead of a color-interpolated gradient");
        assert.equal(material.filter, "none", checkpoint.phase + ": reading center paper must not color-filter its solid RGB material");
        assert.equal(material.mixBlendMode, "normal", checkpoint.phase + ": reading center paper must not blend its solid RGB material");
        assert.equal(material.boxShadow, "none", checkpoint.phase + ": reading center must not substitute a shadow for the gradient wings");
        const wings = reading.wings;
        assert.ok(wings && !["none", "normal", ""].includes(wings.content) && wings.display !== "none" && Number(wings.opacity) === 1,
          checkpoint.phase + ": reading edge wings must be present");
        assert.equal(wings.position, "absolute"); assert.equal(wings.zIndex, "-1"); assert.equal(wings.pointerEvents, "none");
        const gradients = cssLayers(wings.backgroundImage), repeats = cssLayers(wings.backgroundRepeat), positions = cssLayers(wings.backgroundPosition);
        assert.ok(gradients.length === 2 && /^linear-gradient\(\s*(?:to\s+right|90deg)\s*,/i.test(gradients[0]) &&
          /^linear-gradient\(\s*(?:to\s+left|270deg|-90deg)\s*,/i.test(gradients[1]),
          checkpoint.phase + ": reading wings must use two opposing linear gradients");
        assert.ok(repeats.length >= 1 && repeats.length <= 2 && repeats.every(repeat => repeat === "no-repeat"),
          checkpoint.phase + ": reading wings must not repeat across the center");
        assert.ok(positions.length === 2 && /^(?:left|0(?:%|px))(?:\s|$)/i.test(positions[0]) && /^(?:right|100%)(?:\s|$)/i.test(positions[1]),
          checkpoint.phase + ": reading wings must be placed at the left and right edges");
        assert.ok(reading.text.every(text => Number.isFinite(text.ratio) && text.ratio >= 4.5),
          checkpoint.phase + ": conversation text must contrast with its reading material");
      } else {
        assert.equal(reading.marker, null, checkpoint.phase + ": empty Simple home must remove the reading marker");
        assert.ok(!reading.material || ["none", "normal", ""].includes(reading.material.content),
          checkpoint.phase + ": empty Simple home must remove the center paper layer");
        assert.ok(!reading.wings || ["none", "normal", ""].includes(reading.wings.content),
          checkpoint.phase + ": empty Simple home must remove the gradient wings");
      }
      assert.ok(!reading.maskImage || reading.maskImage === "none", checkpoint.phase + ": Simple Cubes must remain an unmasked full-field canvas beneath the reading paper");
    }
  }
  for (const phase of phases) {
    const before = data.checkpoints.find((entry) => entry.phase === phase + "Start");
    const after = data.checkpoints.find((entry) => entry.phase === phase + "End");
    assert.ok(before && after, "Missing background activity boundaries for " + phase);
    for (const name of names) {
      assert.ok(after.counters[name].clearCalls - before.counters[name].clearCalls >= 2,
        phase + ": " + name + " did not perform repeated native drawing calls");
      if (simple) {
        const first = before.structure.render.cubes.selfReportedMetrics, last = after.structure.render.cubes.selfReportedMetrics;
        assert.ok(first && last && last.changedFrames > first.changedFrames && last.activeTimeMs > first.activeTimeMs, phase + ": Cubes geometry did not advance");
      }
    }
  }
  assert.ok(data.pixels.length >= 4, "Idle and active stream pixel pairs must both be captured");
  for (const name of names) {
    assert.ok(data.pixels.every((entry) => entry.images[name].nonTransparent > 0), name + " pixels are empty");
    const pairs = [["idle", "idleStart", "idleEnd"],
      ["active stream", "activeAfterTimingStart", "activeAfterTimingEnd"],
      ["finished day", "finishedDayStart", "finishedDayEnd"]];
    if (simple) pairs.push(["active night", "activeNightStart", "activeNightEnd"],
      ["finished night", "finishedNightStart", "finishedNightEnd"]);
    for (const [phase, beforeName, afterName] of pairs) {
      const before = data.pixels.find((entry) => entry.phase === beforeName);
      const after = data.pixels.find((entry) => entry.phase === afterName);
      assert.ok(before && after, "Missing " + phase + " pixel sample pair");
      assert.notEqual(before.images[name].hash, after.images[name].hash, name + " " + phase + " pixels never changed");
      if (simple) for (const side of ["left", "right"]) {
        assert.ok(before.images[name].sides[side].nonTransparent > 0 && after.images[name].sides[side].nonTransparent > 0, side + " Cubes side is empty");
        if (data.fixtureMessageCount > 0) assert.notEqual(before.images[name].sides[side].hash, after.images[name].sides[side].hash, phase + ": " + side + " Cubes side never changed");
      }
    }
  }
}
