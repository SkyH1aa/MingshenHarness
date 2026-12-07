import assert from "node:assert/strict";

// Serialized into the verified fixture renderer. No timers, RAF loop or native API patching.
export function installStreamSolidBackgroundObservation(interfaceStyle, initialPalette = "day", fixtureMessageCount = 0) {
  if (!["liangyi", "meizi"].includes(interfaceStyle)) throw new Error("Unknown solid style");
  if (!["day", "night"].includes(initialPalette)) throw new Error("Unknown solid palette");
  if (!Number.isSafeInteger(fixtureMessageCount) || fixtureMessageCount < 0) throw new Error("Invalid fixture message count");
  const root = document.documentElement;
  const shell = document.querySelector(".app-shell");
  if (!shell || root.dataset.interfaceStyle !== interfaceStyle) throw new Error("The requested solid shell must be ready before observation");
  const decorativeSelector = ".workbench-field, .orbit-scene, .orbit-composer-effects, .home-video-text, .image-studio-scene, canvas, video";
  const targets = [".composer textarea", ".sidebar-host", ".app-topbar", ".workspace-panel .side-panel", ".conversation-scroll"];
  const surfaceSelectors = ["body", ".app-shell", "main.chat-view:not(.chat-view--quick)"];
  const started = performance.now();
  const data = {
    kind: "solid-no-decorative-background", interfaceStyle, initialPalette, fixtureMessageCount,
    samples: 0, mutations: 0, violations: [], omittedViolations: 0, checkpoints: [], pixels: [],
    counters: {}, decorativeSelector,
    scope: "The selected solid shell is observed before historical session selection and continuously through send, reading, token output, typing, palette switches and completion.",
    activityBoundary: "No decorative background is expected. Child-list observation rejects even transient detached/hidden canvas, video or decorative layer mounts. The shared runner owns frame/input/long-task timing; this helper adds no idle loop or Canvas interception.",
    occlusionBoundary: "Resolved opaque surface styles and pointer hit tests are structural evidence, not composited pixel, accessibility or GPU utilization measurements. Full-workspace screenshots are captured separately outside performance timing. The canvas/video absence rule is specific to this text-only synthetic conversation.",
  };
  let stopped = false;
  const record = (reason, detail = {}) => {
    const entry = { atMs: performance.now() - started, reason, ...detail };
    if (data.violations.length < 40) data.violations.push(entry);
    else data.omittedViolations++;
  };
  const countDecorations = () => document.querySelectorAll(decorativeSelector).length;
  const sample = (phase) => {
    data.samples++;
    if (!shell.isConnected || document.querySelector(".app-shell") !== shell) record("solid-shell-detached-or-replaced", { phase });
    if (root.dataset.interfaceStyle !== interfaceStyle) record("solid-style-changed", { phase, actual: root.dataset.interfaceStyle });
  };
  const consumeMutations = (records) => {
    for (const mutation of records) for (const node of [...mutation.addedNodes, ...mutation.removedNodes]) {
      if (!(node instanceof Element)) continue;
      if (node.matches(decorativeSelector) || node.querySelector(decorativeSelector)) {
        data.mutations++;
        record("solid-decorative-background-tree-mutation", { connected: node.isConnected });
      }
    }
    sample("mutation");
  };
  const observer = new MutationObserver(consumeMutations);
  observer.observe(root, { subtree: true, childList: true });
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
    const visible = right > left && bottom > top && style.display !== "none" && style.visibility === "visible" &&
      Number(style.opacity) > 0 && !element.closest("[hidden]");
    const points = visible ? [0.35, 0.5, 0.65].map((fraction) => {
      const x = left + (right - left) * fraction, y = top + (bottom - top) * fraction;
      const hit = document.elementFromPoint(x, y);
      return { x, y, reachable: Boolean(hit && (hit === element || element.contains(hit))) };
    }) : [];
    return { selector, visible, reachable: points.some((point) => point.reachable), points, rect };
  };
  const materials = () => surfaceSelectors.map((selector) => {
    const element = document.querySelector(selector);
    if (!element) return { selector, mounted: false };
    const style = getComputedStyle(element);
    return { selector, mounted: element.isConnected, backgroundColor: style.backgroundColor,
      backgroundImage: style.backgroundImage, filter: style.filter, backdropFilter: style.backdropFilter,
      opacity: style.opacity, mixBlendMode: style.mixBlendMode };
  });
  const checkpoint = (phase, expectations) => {
    sample(phase);
    const entry = { phase, atMs: performance.now() - started,
      expectations: { messageCount: fixtureMessageCount, palette: expectations?.palette ?? initialPalette },
      structure: { interfaceStyle: root.dataset.interfaceStyle, palette: root.dataset.theme,
        decorativeCount: countDecorations(), sameShell: document.querySelector(".app-shell") === shell,
        shellCount: document.querySelectorAll(".app-shell").length, materials: materials(), targets: targets.map(reachable) },
      counters: {} };
    if (data.checkpoints.length >= 32) throw new Error("Solid background checkpoint bound exceeded");
    data.checkpoints.push(entry);
    return entry;
  };
  // Same runner protocol, explicitly not pixel readback; real screenshots remain external.
  const capturePixels = (phase) => {
    sample(phase);
    const entry = { phase, atMs: performance.now() - started, kind: "resolved-solid-material",
      pixelReadback: false, images: {}, decorativeCount: countDecorations(), materials: materials() };
    if (data.pixels.length >= 12) throw new Error("Solid material sample bound exceeded");
    data.pixels.push(entry);
    return entry;
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    consumeMutations(observer.takeRecords());
    observer.disconnect();
    sample("stopped");
    if (countDecorations()) record("solid-decorative-background-at-stop");
  };
  try {
    if (countDecorations()) throw new Error("A solid fixture must not start with decorative backgrounds");
    checkpoint("installed");
  } catch (error) { stop(); throw error; }
  return { data, sample, checkpoint, capturePixels, stop };
}

export function assertStreamSolidBackgroundEvidence(data, phases = ["baseline", "tokenOnly", "typing"]) {
  assert.equal(data.kind, "solid-no-decorative-background");
  assert.ok(["liangyi", "meizi"].includes(data.interfaceStyle), "Expected a known solid style");
  assert.ok(Number.isSafeInteger(data.fixtureMessageCount) && data.fixtureMessageCount >= 0, "Solid backgrounds require an independent fixture count");
  assert.ok(data.samples >= 10, "Solid background observation did not collect enough lifecycle samples");
  assert.equal(data.mutations, 0, "A decorative background mounted transiently in the solid conversation");
  assert.deepEqual(data.violations, [], "Solid shell detached, changed style or mounted a decorative background");
  assert.equal(data.omittedViolations, 0);
  const colors = { liangyi: { day: "rgb(255, 255, 255)", night: "rgb(0, 0, 0)" },
    meizi: { day: "rgb(255, 241, 247)", night: "rgb(16, 6, 25)" } };
  for (const checkpoint of data.checkpoints) {
    const value = checkpoint.structure, expected = checkpoint.expectations;
    assert.equal(value.interfaceStyle, data.interfaceStyle, checkpoint.phase + ": solid style changed");
    assert.equal(value.shellCount, 1, checkpoint.phase + ": expected exactly one solid shell");
    assert.equal(value.sameShell, true, checkpoint.phase + ": solid shell identity changed");
    assert.equal(value.decorativeCount, 0, checkpoint.phase + ": solid background contains a decorative layer");
    assert.ok(expected?.messageCount === data.fixtureMessageCount && ["day", "night"].includes(expected.palette),
      checkpoint.phase + ": missing independent solid palette/history expectation");
    assert.equal(value.palette, expected.palette, checkpoint.phase + ": solid palette differs from the requested app palette");
    assert.equal(value.materials.length, 3);
    for (const material of value.materials) {
      assert.equal(material.mounted, true, checkpoint.phase + ": missing solid material " + material.selector);
      assert.equal(material.backgroundColor, colors[data.interfaceStyle][expected.palette], checkpoint.phase + ": incorrect opaque solid color");
      assert.equal(material.backgroundImage, "none", checkpoint.phase + ": a solid material has a decorative image/gradient");
      assert.equal(material.opacity, "1", checkpoint.phase + ": solid material is translucent");
      assert.equal(material.filter, "none", checkpoint.phase + ": solid material is filtered");
      assert.equal(material.backdropFilter, "none", checkpoint.phase + ": solid material samples a backdrop");
      assert.equal(material.mixBlendMode, "normal", checkpoint.phase + ": solid material blends its background");
    }
    if (checkpoint.phase !== "installed") assert.ok(value.targets.length === 5 && value.targets.every(target => target.visible && target.reachable),
      checkpoint.phase + ": a business surface is hidden or cannot receive pointer input");
  }
  for (const phase of ["installed", "idleStart", "idleEnd", "afterWarmup", "measurementEnd", "activeAfterTimingEnd",
    ...phases.flatMap(phase => [phase + "Start", phase + "End"]),
    "activeNightStart", "activeNightEnd", "finishedNightStart", "finishedNightEnd", "finishedDayStart", "finishedDayEnd"])
    assert.ok(data.checkpoints.some(checkpoint => checkpoint.phase === phase), "Missing solid background lifecycle checkpoint: " + phase);
  assert.equal(data.pixels.length, 10, "The solid branch must retain every out-of-timing material pair");
  for (const sample of data.pixels) {
    assert.equal(sample.kind, "resolved-solid-material");
    assert.equal(sample.pixelReadback, false, "Solid material samples must not impersonate changing pixel evidence");
    assert.deepEqual(sample.images, {});
    assert.equal(sample.decorativeCount, 0, sample.phase + ": a decorative layer mounted between checkpoints");
  }
}
