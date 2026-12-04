import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { assertStreamBackgroundEvidence, installStreamBackgroundObservation } from "./stream-background-observation.mjs";

function evidence(selectedScene = "web-threads") {
  const structure = { rootCount: 1, orbitRootCount: 1, sceneCanvasCount: 1, particleCanvasCount: 1,
    sameRoot: true, sameScene: true, sameParticles: true, coversShell: true, selectedScene, canvasScene: selectedScene,
    otherScenes: ["web-threads", "ghost-fibers", "aero-shards"].filter((name) => name !== selectedScene).map((scene) => ({ scene, count: 0 })),
    ariaHidden: "true", pointerEvents: "none", position: "fixed", zIndex: "0",
    targets: Array.from({ length: 5 }, () => ({ visible: true, reachable: true })) };
  return { selectedScene, samples: 100, violations: [], omittedViolations: 0,
    checkpoints: ["baselineStart", "baselineEnd", "tokenOnlyStart", "tokenOnlyEnd", "typingStart", "typingEnd"].map((phase, index) => ({
      phase, atMs: index * 1600, structure: structuredClone(structure),
      counters: { scene: { clearCalls: index * 20 }, particles: { clearCalls: index * 8 } },
    })),
    pixels: ["idleStart", "idleEnd", "activeAfterTimingStart", "activeAfterTimingEnd", "finishedDayStart", "finishedDayEnd"].map((phase, index) => ({ phase,
      images: { scene: { nonTransparent: 50, hash: index + 100 }, particles: { nonTransparent: 2, hash: index + 200 } } })),
  };
}

function simpleEvidence(messageCount = 6_000) {
  const data = evidence("cubes");
  data.interfaceStyle = "simple"; data.initialPalette = "day"; data.fixtureMessageCount = messageCount;
  const phases = ["installed", "idleStart", "idleEnd", "baselineStart", "baselineEnd",
    "tokenOnlyStart", "tokenOnlyEnd", "typingStart", "typingEnd",
    "activeNightStart", "activeNightEnd", "finishedNightStart", "finishedNightEnd", "finishedDayStart", "finishedDayEnd"];
  const template = data.checkpoints[0].structure;
  data.checkpoints = phases.map((phase, index) => {
    const hasMessages = messageCount > 0;
    const palette = /Night/.test(phase) ? "night" : "day";
    return { phase, expectations: { messageCount, palette }, counters: { cubes: { clearCalls: index * 20 } },
      structure: { ...structuredClone(template), orbitRootCount: 0, sceneCanvasCount: 0, particleCanvasCount: 0, cubesCanvasCount: 1,
        position: "absolute", otherScenes: [], render: { cubes: { display: "block", visibility: "visible", opacity: "0.8",
          selfReportedMetrics: { changedFrames: index * 10, activeTimeMs: index * 1000 } } },
        reading: { marker: hasMessages ? "true" : null, palette, home: !hasMessages,
          groundLuminance: palette === "day" ? 1 : 0, text: [{ ratio: 12 }], maskImage: "none",
          material: { content: hasMessages ? '""' : "none", display: "block", opacity: "1", position: "absolute", zIndex: "-1", pointerEvents: "none",
            backgroundColor: palette === "day" ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)",
            backgroundImage: "none", filter: "none", mixBlendMode: "normal", boxShadow: "none" },
          wings: { content: hasMessages ? '""' : "none", display: "block", opacity: "1", position: "absolute", zIndex: "-1", pointerEvents: "none",
            backgroundImage: "linear-gradient(to right, transparent, white), linear-gradient(to left, transparent, white)",
            backgroundRepeat: "no-repeat", backgroundPosition: "left, right", backgroundSize: "48px 100%" } } } };
  });
  data.pixels = ["idleStart", "idleEnd", "activeAfterTimingStart", "activeAfterTimingEnd",
    "activeNightStart", "activeNightEnd", "finishedNightStart", "finishedNightEnd", "finishedDayStart", "finishedDayEnd"].map((phase, index) => ({
    phase, images: { cubes: { nonTransparent: 50, hash: 100 + index,
      sides: { left: { nonTransparent: 10, hash: 200 + index }, right: { nonTransparent: 10, hash: 300 + index } } } },
  }));
  return data;
}

test("accepts the seeded Simple conversation reading center while idle, streaming and completed", () => {
  assertStreamBackgroundEvidence(simpleEvidence());
});

test("rejects a permanently dark Simple day reading center and unknown colors", () => {
  for (const value of [0, 0.01, null, Number.NaN]) {
    const data = simpleEvidence(); data.checkpoints[3].structure.reading.groundLuminance = value;
    assert.throws(() => assertStreamBackgroundEvidence(data), /pure white by day and pure black at night/);
  }
});

test("rejects Simple reading center that does not follow the natural app palette", () => {
  const data = simpleEvidence(); data.checkpoints[9].structure.reading.palette = "day";
  assert.throws(() => assertStreamBackgroundEvidence(data), /requested app palette/);
});

test("requires an empty Simple home or conversation to retain a full-field canvas", () => {
  for (const index of [0, 1, 11, 13]) {
    const data = simpleEvidence(0); data.checkpoints[index].structure.reading.marker = "true";
    assert.throws(() => assertStreamBackgroundEvidence(data), /empty Simple home must remove the reading marker/);
    data.checkpoints[index].structure.reading.marker = null;
    data.checkpoints[index].structure.reading.material.content = '""';
    assert.throws(() => assertStreamBackgroundEvidence(data), /remove the center paper layer/);
    data.checkpoints[index].structure.reading.material.content = "none";
    data.checkpoints[index].structure.reading.wings.content = '""';
    assert.throws(() => assertStreamBackgroundEvidence(data), /remove the gradient wings/);
  }
  const data = simpleEvidence(0);
  assertStreamBackgroundEvidence(data);
  for (const checkpoint of data.checkpoints) checkpoint.structure.reading.home = false;
  assertStreamBackgroundEvidence(data);
});

test("requires existing history to retain its reading center while idle and after completion", () => {
  for (const index of [0, 1, 2, 11, 12, 13, 14]) {
    const missingMarker = simpleEvidence(); missingMarker.checkpoints[index].structure.reading.marker = null;
    assert.throws(() => assertStreamBackgroundEvidence(missingMarker), /conversation with messages must retain a reading center/);
    const missingPaper = simpleEvidence(); missingPaper.checkpoints[index].structure.reading.material.content = "none";
    assert.throws(() => assertStreamBackgroundEvidence(missingPaper), /reading center paper layer must be present/);
  }
});

test("requires a valid fixture count and refuses a DOM-derived empty-history expectation", () => {
  for (const count of [undefined, -1, 0.5, Number.NaN]) {
    const data = simpleEvidence(); data.fixtureMessageCount = count;
    assert.throws(() => assertStreamBackgroundEvidence(data), /independent fixture message count/);
  }
  const data = simpleEvidence();
  data.checkpoints[0].structure.reading.marker = null;
  data.checkpoints[0].expectations.messageCount = 0;
  assert.throws(() => assertStreamBackgroundEvidence(data), /independent Simple message-count/);
});

test("reads the actual center paper layer instead of trusting a main background token", () => {
  const data = simpleEvidence();
  data.checkpoints[3].structure.reading.material.backgroundColor = "rgb(254, 255, 255)";
  assert.throws(() => assertStreamBackgroundEvidence(data), /exact opaque palette color/);
  data.checkpoints[3].structure.reading.material.backgroundColor = "rgb(255, 255, 255)";
  data.checkpoints[3].structure.reading.material.backgroundImage = "linear-gradient(rgb(255, 255, 255), rgb(255, 255, 255))";
  assert.throws(() => assertStreamBackgroundEvidence(data), /solid RGB instead/);
  data.checkpoints[3].structure.reading.material.backgroundImage = "none";
  data.checkpoints[3].structure.reading.backgroundImage = "linear-gradient(rgb(0, 0, 0), rgb(0, 0, 0))";
  assertStreamBackgroundEvidence(data);
});

test("rejects translucent or color-processed center paper even when its CSS color is correct", () => {
  for (const [key, value] of [["opacity", "0.999"], ["filter", "brightness(0.99)"], ["mixBlendMode", "multiply"]]) {
    const data = simpleEvidence(); data.checkpoints[3].structure.reading.material[key] = value;
    assert.throws(() => assertStreamBackgroundEvidence(data), /paper layer must be present|must not color-filter|must not blend/);
  }
});

test("allows separate gradient wings without accepting gradient or missing center paper", () => {
  const data = simpleEvidence();
  const reading = data.checkpoints[3].structure.reading;
  assertStreamBackgroundEvidence(data);
  reading.material.backgroundImage = reading.wings.backgroundImage;
  assert.throws(() => assertStreamBackgroundEvidence(data), /solid RGB instead/);
  reading.material.backgroundImage = "none";
  reading.material.content = "none";
  assert.throws(() => assertStreamBackgroundEvidence(data), /reading center paper layer must be present/);
});

test("accepts computed gradient angles and nested color-mix/calc without splitting their commas", () => {
  const data = simpleEvidence();
  const wings = data.checkpoints[3].structure.reading.wings;
  wings.backgroundImage = "linear-gradient(90deg, transparent calc(100% - min(72%, 112px)), color-mix(in srgb, rgb(255, 255, 255) 84%, transparent) 100%), linear-gradient(270deg, transparent calc(100% - min(72%, 112px)), rgb(255, 255, 255) 100%)";
  wings.backgroundRepeat = "no-repeat, no-repeat";
  wings.backgroundPosition = "0% 50%, 100% 50%";
  assertStreamBackgroundEvidence(data);
});

test("rejects missing, hidden or foreground gradient wings for an existing conversation", () => {
  for (const [key, value] of [["content", "none"], ["display", "none"], ["opacity", "0.99"], ["position", "fixed"], ["zIndex", "1"], ["pointerEvents", "auto"]]) {
    const data = simpleEvidence(); data.checkpoints[3].structure.reading.wings[key] = value;
    assert.throws(() => assertStreamBackgroundEvidence(data));
  }
  const data = simpleEvidence(); delete data.checkpoints[3].structure.reading.wings;
  assert.throws(() => assertStreamBackgroundEvidence(data), /reading edge wings must be present/);
});

test("rejects one-directional, repeated or center-placed gradient wings", () => {
  for (const [key, value, message] of [
    ["backgroundImage", "linear-gradient(to right, transparent, white)", /two opposing linear gradients/],
    ["backgroundImage", "linear-gradient(to right, transparent, white), linear-gradient(90deg, transparent, white)", /two opposing linear gradients/],
    ["backgroundRepeat", "repeat-x, no-repeat", /must not repeat across the center/],
    ["backgroundPosition", "50% 50%, 100% 50%", /left and right edges/],
    ["backgroundPosition", "left, left", /left and right edges/],
  ]) {
    const data = simpleEvidence(); data.checkpoints[3].structure.reading.wings[key] = value;
    assert.throws(() => assertStreamBackgroundEvidence(data), message);
  }
  const data = simpleEvidence(); data.checkpoints[3].structure.reading.material.boxShadow = "rgb(255, 255, 255) 0px 0px 10px 0px";
  assert.throws(() => assertStreamBackgroundEvidence(data), /must not substitute a shadow/);
});

test("requires actual Simple geometry and independent side motion through idle and completion", () => {
  const frozen = simpleEvidence();
  frozen.checkpoints[8].structure.render.cubes.selfReportedMetrics.changedFrames = frozen.checkpoints[7].structure.render.cubes.selfReportedMetrics.changedFrames;
  assert.throws(() => assertStreamBackgroundEvidence(frozen), /Cubes geometry did not advance/);
  for (const first of [0, 2, 4, 6, 8]) for (const side of ["left", "right"]) {
    const data = simpleEvidence(); data.pixels[first + 1].images.cubes.sides[side].hash = data.pixels[first].images.cubes.sides[side].hash;
    assert.throws(() => assertStreamBackgroundEvidence(data), /Cubes side never changed/);
  }
  const missingFinish = simpleEvidence(); missingFinish.pixels = missingFinish.pixels.slice(0, 6);
  assert.throws(() => assertStreamBackgroundEvidence(missingFinish), /Missing finished day pixel sample pair/);
});

test("accepts local full-field Cubes motion on an empty home without requiring both sides to move", () => {
  const data = simpleEvidence(0);
  for (const first of [0, 2, 4, 6, 8]) for (const side of ["left", "right"])
    data.pixels[first + 1].images.cubes.sides[side].hash = data.pixels[first].images.cubes.sides[side].hash;
  assertStreamBackgroundEvidence(data);
});

test("still rejects empty sides or a frozen full field in every Simple state", () => {
  for (const first of [0, 2, 4, 6, 8]) {
    const frozen = simpleEvidence(); frozen.pixels[first + 1].images.cubes.hash = frozen.pixels[first].images.cubes.hash;
    assert.throws(() => assertStreamBackgroundEvidence(frozen), /pixels never changed/);
    for (const offset of [0, 1]) for (const side of ["left", "right"]) {
      const empty = simpleEvidence(); empty.pixels[first + offset].images.cubes.sides[side].nonTransparent = 0;
      assert.throws(() => assertStreamBackgroundEvidence(empty), /Cubes side is empty/);
    }
  }
});

test("does not accept hidden Simple side motion as visible evidence", () => {
  for (const [key, value] of [["display", "none"], ["visibility", "hidden"], ["opacity", "0"]]) {
    const data = simpleEvidence(); data.checkpoints[0].structure.render.cubes[key] = value;
    assert.throws(() => assertStreamBackgroundEvidence(data), /Simple Cubes are/);
  }
});

for (const scene of ["web-threads", "ghost-fibers", "aero-shards"])
  test("accepts persistent real activity for " + scene, () => assertStreamBackgroundEvidence(evidence(scene)));

test("rejects transient detachments even if later checkpoints look connected", () => {
  const data = evidence(); data.violations.push({ reason: "captured-background-detached" });
  assert.throws(() => assertStreamBackgroundEvidence(data), /Persistent background detached/);
});

test("rejects the old active-run canvas-unmounted behavior", () => {
  const data = evidence(); data.checkpoints[2].structure.sceneCanvasCount = 0;
  assert.throws(() => assertStreamBackgroundEvidence(data), /exactly one sceneCanvasCount/);
});

test("rejects duplicate and non-selected scenes", () => {
  const data = evidence(); data.checkpoints[3].structure.otherScenes[0].count = 1;
  assert.throws(() => assertStreamBackgroundEvidence(data), /non-selected background/);
  data.checkpoints[3].structure.otherScenes[0].count = 0;
  data.checkpoints[3].structure.orbitRootCount = 2;
  assert.throws(() => assertStreamBackgroundEvidence(data), /exactly one orbitRootCount/);
});

test("requires scene and particles to draw in every original performance phase", () => {
  for (const name of ["scene", "particles"]) {
    const data = evidence(); data.checkpoints[5].counters[name].clearCalls = data.checkpoints[4].counters[name].clearCalls;
    assert.throws(() => assertStreamBackgroundEvidence(data), /typing: .* did not perform repeated native drawing calls/);
  }
});

test("does not mistake drawing counters for non-empty changing pixels", () => {
  const data = evidence(); data.pixels[1].images.scene.hash = data.pixels[0].images.scene.hash;
  assert.throws(() => assertStreamBackgroundEvidence(data), /scene idle pixels never changed/);
  data.pixels[1].images.scene.hash++; data.pixels[1].images.particles.nonTransparent = 0;
  assert.throws(() => assertStreamBackgroundEvidence(data), /particles pixels are empty/);
});

test("idle motion cannot mask a frozen bitmap repeatedly redrawn during an active stream", () => {
  for (const name of ["scene", "particles"]) {
    const data = evidence(); data.pixels[3].images[name].hash = data.pixels[2].images[name].hash;
    assert.throws(() => assertStreamBackgroundEvidence(data), /active stream pixels never changed/);
  }
});

test("rejects partial coverage, foreground stacking and blocked business controls", () => {
  for (const [key, value, message] of [["coversShell", false, /coversShell/], ["zIndex", "2", /stacking layer/],
    ["pointerEvents", "auto", /Expected values to be strictly equal/]]) {
    const data = evidence(); data.checkpoints[0].structure[key] = value;
    assert.throws(() => assertStreamBackgroundEvidence(data), message);
  }
  const data = evidence(); data.checkpoints[1].structure.targets[0].reachable = false;
  assert.throws(() => assertStreamBackgroundEvidence(data), /cannot receive pointer input/);
});

function rendererEnvironment(t, interfaceStyle = "orbit") {
  const simple = interfaceStyle === "simple";
  class Element {
    constructor() { this.isConnected = true; this.dataset = {}; this.parentElement = null; }
    getBoundingClientRect() { return this.rect ?? { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }; }
    getAttribute() { return "true"; }
    closest() { return null; }
    contains(element) { return element === this; }
    matches() { return false; }
    querySelector() { return null; }
  }
  class CanvasRenderingContext2D {
    constructor(canvas) { this.canvas = canvas; this.nativeCalls = []; }
    clearRect(...args) {
      if (args[0] === "throw") throw new Error("native failure");
      this.nativeCalls.push(args); return 42;
    }
  }
  const shell = new Element(), root = new Element(), scene = new Element(), particles = new Element();
  root.dataset.orbitScene = scene.dataset.orbitScene = "web-threads";
  root.parentElement = shell; scene.parentElement = particles.parentElement = root;
  const sceneContext = new CanvasRenderingContext2D(scene), particleContext = new CanvasRenderingContext2D(particles);
  scene.getContext = () => sceneContext; particles.getContext = () => particleContext;
  root.querySelector = (selector) => selector.includes(simple ? "workbench-field__cubes" : "orbit-scene__canvas") ? scene : simple ? null : particles;
  const target = new Element(); target.contains = () => true;
  const document = { documentElement: new Element(),
    querySelector: (selector) => selector.startsWith(simple ? "main.chat-view:not" : ".app-shell--orbit >") ? root : target,
    querySelectorAll: (selector) => selector.includes('[data-orbit-scene=') || simple && /orbit-scenes|orbit-scene__canvas|workbench-field__pattern/.test(selector) ? [] : [root],
    elementFromPoint: () => target };
  document.documentElement.dataset.theme = "day";
  const samplePixels = new Uint8ClampedArray(96 * 54 * 4);
  document.createElement = () => ({ width: 0, height: 0, getContext: () => ({
    drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(samplePixels) }),
  }) });
  const observers = [];
  class MutationObserver {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
  }
  const globals = { document, Element, CanvasRenderingContext2D, MutationObserver, innerWidth: 100, innerHeight: 100,
    getComputedStyle: (element, pseudo) => ({ display: "block", visibility: "visible", opacity: "1", pointerEvents: "none", position: pseudo ? "absolute" : "fixed", zIndex: pseudo ? "-1" : "0",
      content: pseudo && element.dataset.simpleReading === "true" ? '""' : "none",
      getPropertyValue: () => "#fff", backgroundImage: "none", backgroundColor: "rgba(0, 0, 0, 0)", maskImage: "none", boxShadow: "none", color: "rgb(17, 17, 17)", ...element.computedStyle,
      ...(pseudo === "::before" ? element.beforeStyle : pseudo === "::after" ? element.afterStyle : undefined) }) };
  const descriptors = Object.fromEntries(Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => { for (const [name, descriptor] of Object.entries(descriptors)) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name];
  } });
  return { root, shell, scene, particles, sceneContext, particleContext, CanvasRenderingContext2D, observers, samplePixels };
}

test("Orbit fixed field may cover a smaller shell but must stay inside the viewport", (t) => {
  const env = rendererEnvironment(t);
  env.shell.rect = { left: 12, top: 10, right: 96, bottom: 100, width: 84, height: 90 };
  const observation = installStreamBackgroundObservation();
  t.after(observation.stop);
  assert.equal(observation.data.checkpoints[0].structure.coversShell, true);
  assert.deepEqual(observation.data.checkpoints[0].structure.viewport, { width: 100, height: 100 });
  for (const rect of [
    { left: 15, top: 0, right: 100, bottom: 100, width: 85, height: 100 },
    { left: 0, top: 13, right: 100, bottom: 100, width: 100, height: 87 },
    { left: 0, top: 0, right: 93, bottom: 100, width: 93, height: 100 },
    { left: 0, top: 0, right: 100, bottom: 97, width: 100, height: 97 },
    { left: -3, top: 0, right: 100, bottom: 100, width: 103, height: 100 },
    { left: 0, top: -3, right: 100, bottom: 100, width: 100, height: 103 },
    { left: 0, top: 0, right: 103, bottom: 100, width: 103, height: 100 },
    { left: 0, top: 0, right: 100, bottom: 103, width: 100, height: 103 },
  ]) {
    env.root.rect = rect;
    assert.equal(observation.checkpoint("badGeometry").structure.coversShell, false, JSON.stringify(rect));
  }
  env.root.rect = undefined; env.root.computedStyle = { position: "absolute" };
  assert.equal(observation.checkpoint("notFixed").structure.coversShell, false);
});

test("Simple field must still equal its chat viewport rather than merely cover it", (t) => {
  const env = rendererEnvironment(t, "simple");
  const rect = { left: 12, top: 10, right: 96, bottom: 100, width: 84, height: 90 };
  env.shell.rect = rect; env.root.rect = { ...rect }; env.root.computedStyle = { position: "absolute" };
  const observation = installStreamBackgroundObservation("simple", "day");
  t.after(observation.stop);
  assert.equal(observation.data.checkpoints[0].structure.coversShell, true);
  env.root.rect = undefined;
  assert.equal(observation.checkpoint("oversized").structure.coversShell, false);
  env.root.rect = { ...rect, left: 15, width: 81 };
  assert.equal(observation.checkpoint("incomplete").structure.coversShell, false);
});

test("installs Simple empty-home expectations independently of the current DOM marker", (t) => {
  const env = rendererEnvironment(t, "simple"), observation = installStreamBackgroundObservation("simple", "day");
  t.after(observation.stop);
  const initial = observation.data.checkpoints[0];
  assert.equal(initial.structure.sameRoot, true);
  assert.equal(initial.structure.reading.marker, null);
  assert.deepEqual(initial.expectations, { messageCount: 0, palette: "day" });
  env.shell.dataset.simpleReading = "true";
  const unexpectedPaper = observation.checkpoint("finishedNight", { palette: "night" });
  assert.equal(unexpectedPaper.structure.sameRoot, true);
  assert.equal(unexpectedPaper.structure.reading.marker, "true");
  assert.deepEqual(unexpectedPaper.expectations, { messageCount: 0, palette: "night" });
});

test("keeps seeded Simple history expectations during idle and completed phases", (t) => {
  const env = rendererEnvironment(t, "simple"), observation = installStreamBackgroundObservation("simple", "day", 6_000);
  t.after(observation.stop);
  assert.equal(observation.data.fixtureMessageCount, 6_000);
  for (const phase of ["installed", "idleStart", "idleEnd", "finishedDayStart", "finishedDayEnd"]) {
    const checkpoint = observation.checkpoint(phase);
    assert.equal(checkpoint.structure.reading.marker, null);
    assert.deepEqual(checkpoint.expectations, { messageCount: 6_000, palette: "day" });
  }
  env.shell.dataset.simpleReading = "true";
  assert.deepEqual(observation.checkpoint("finishedNight", { palette: "night" }).expectations,
    { messageCount: 6_000, palette: "night" });
});

test("records gradient edge wings independently of the exact solid center paper", (t) => {
  const env = rendererEnvironment(t, "simple");
  env.shell.dataset.simpleReading = "true";
  env.shell.beforeStyle = { content: '""', display: "block", opacity: "1", position: "absolute", zIndex: "-1", pointerEvents: "none",
    backgroundColor: "rgba(0, 0, 0, 0)", backgroundImage: "linear-gradient(to right, transparent, white), linear-gradient(to left, transparent, white)",
    backgroundRepeat: "no-repeat", backgroundSize: "48px 100%, 48px 100%", backgroundPosition: "left top, right top",
    left: "0px", right: "0px", width: "100px", filter: "none", mixBlendMode: "normal" };
  env.shell.afterStyle = { backgroundColor: "rgb(255, 255, 255)", backgroundImage: "none" };
  const observation = installStreamBackgroundObservation("simple", "day", 6_000);
  t.after(observation.stop);
  const reading = observation.data.checkpoints[0].structure.reading;
  assert.deepEqual(reading.wings, env.shell.beforeStyle);
  assert.equal(reading.material.backgroundColor, "rgb(255, 255, 255)");
  assert.equal(reading.material.backgroundImage, "none");
});

test("rejects invalid fixture counts before installing renderer observation", () => {
  for (const count of [-1, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, null])
    assert.throws(() => installStreamBackgroundObservation("simple", "day", count), /Invalid fixture message count/);
});

test("reports changed pixel area and magnitude separately from drawing calls", (t) => {
  const env = rendererEnvironment(t), observation = installStreamBackgroundObservation();
  t.after(observation.stop);
  env.samplePixels[3] = 255;
  const first = observation.capturePixels("before");
  assert.equal(first.images.scene.changedPixels, null);
  env.samplePixels[0] = 90;
  const second = observation.capturePixels("after");
  assert.equal(second.images.scene.comparedTo, "before");
  assert.equal(second.images.scene.changedPixels, 1);
  assert.equal(second.images.scene.changedPixelRatio, 1 / (96 * 54));
  assert.equal(second.images.scene.meanChannelDelta, 90 / (96 * 54 * 4));
  assert.equal(second.images.scene.maxChannelDelta, 90);
  assert.equal(observation.data.counters.scene.clearCalls, 0);
});

test("drawing observation forwards native calls and restores the exact descriptor", (t) => {
  const env = rendererEnvironment(t), prototype = env.CanvasRenderingContext2D.prototype;
  const before = Object.getOwnPropertyDescriptor(prototype, "clearRect");
  const observation = installStreamBackgroundObservation();
  t.after(observation.stop);
  assert.equal(env.sceneContext.clearRect(1, 2, 3, 4), 42);
  env.particleContext.clearRect(5, 6, 7, 8);
  new env.CanvasRenderingContext2D({}).clearRect(9, 10, 11, 12);
  assert.deepEqual(env.sceneContext.nativeCalls, [[1, 2, 3, 4]]);
  assert.equal(observation.data.counters.scene.clearCalls, 1);
  assert.equal(observation.data.counters.particles.clearCalls, 1);
  assert.throws(() => env.sceneContext.clearRect("throw"), /native failure/);
  assert.equal(observation.data.counters.scene.clearCalls, 1, "failed native operations must not count");
  observation.stop(); observation.stop();
  assert.deepEqual(Object.getOwnPropertyDescriptor(prototype, "clearRect"), before);
  assert.equal(env.observers[0].disconnected, true);
});

test("captures transient canvas removals and bounds violation evidence", (t) => {
  const env = rendererEnvironment(t), observation = installStreamBackgroundObservation();
  t.after(observation.stop);
  env.observers[0].callback([{ addedNodes: [], removedNodes: [env.scene] }]);
  assert.equal(observation.data.mutations, 1);
  assert.equal(observation.data.violations[0].reason, "background-tree-mutation");
  env.scene.isConnected = false;
  for (let index = 0; index < 100; index++) observation.sample("typing");
  assert.equal(observation.data.violations.length, 40);
  assert.ok(observation.data.omittedViolations > 0);
});

test("stream smoke retains original performance gates and keeps pixel reads outside timing", async () => {
  const source = await readFile(new URL("./v1391-stream-isolation-performance-smoke.mjs", import.meta.url), "utf8");
  assert.match(source, /inputP95Ms: 1500, maxFrameMs: 4000, maxLongTaskMs: 1500, nonTimerTokenOnlyMutations: 0/);
  assert.match(source, /longTaskMinimumMs: 50, busyWindowMs: 1000, busyWindowBlockedMs: 500, sustainedBusyWindowCount: 3/);
  assert.match(source, /cpuThrottleSetting === "1" \|\| cpuThrottleSetting === "4"/);
  assert.match(source, /interfaceStyle === "simple" \|\| interfaceStyle === "orbit"/);
  assert.match(source, /key\.slice\('@orbit:'\.length\)/);
  assert.match(source, /assertStreamBackgroundEvidence\(measurements\.backdropGuard\)/);
  assert.match(source, /installStreamBackgroundObservation\.toString\(\)\}\)\(\$\{quote\(interfaceStyle\)\},\$\{quote\(initialPalette\)\},\$\{historyCount\}\)/);
  assert.match(source, /dataset\.simpleReading==='true'/);
  assert.doesNotMatch(source, /working-only centers|then returned to full-field|captureBackdropStatePair\([^\n]*, (?:true|false)\)/);
  assert.doesNotMatch(source, /backdropGuard\.(?:maxMounted|mountRecords)/);
  const start = source.indexOf('const installed = await installObservers()');
  const end = source.indexOf('measurements = await renderer.evaluate', start);
  assert.ok(start > 0 && end > start);
  assert.doesNotMatch(source.slice(start, end), /capturePixels|captureScreenshot|getImageData|toDataURL/);
  assert.ok(source.indexOf("state.active=false") < source.indexOf("capturePixels('activeAfterTimingStart')"));
  assert.ok(source.indexOf("capturePixels('activeAfterTimingStart')") < source.indexOf("capturePixels('activeAfterTimingEnd')"));
  assert.ok(source.indexOf('await captureBackdropStatePair("finishedDay"') < source.indexOf("assertStreamBackgroundEvidence(measurements.backdropGuard)"));
});
