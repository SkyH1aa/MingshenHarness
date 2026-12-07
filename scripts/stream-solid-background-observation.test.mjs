import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { assertStreamSolidBackgroundEvidence, installStreamSolidBackgroundObservation } from "./stream-solid-background-observation.mjs";

const phases = ["installed", "idleStart", "idleEnd", "afterWarmup", "baselineStart", "baselineEnd",
  "tokenOnlyStart", "tokenOnlyEnd", "typingStart", "typingEnd", "measurementEnd", "activeAfterTimingEnd",
  "activeNightStart", "activeNightEnd", "finishedNightStart", "finishedNightEnd", "finishedDayStart", "finishedDayEnd"];
const pairPhases = ["idleStart", "idleEnd", "activeAfterTimingStart", "activeAfterTimingEnd",
  "activeNightStart", "activeNightEnd", "finishedNightStart", "finishedNightEnd", "finishedDayStart", "finishedDayEnd"];
const colors = { liangyi: { day: "rgb(255, 255, 255)", night: "rgb(0, 0, 0)" },
  meizi: { day: "rgb(255, 241, 247)", night: "rgb(16, 6, 25)" } };
function evidence(interfaceStyle = "liangyi") {
  return { kind: "solid-no-decorative-background", interfaceStyle, initialPalette: "day", fixtureMessageCount: 6_000,
    samples: 100, mutations: 0, violations: [], omittedViolations: 0,
    checkpoints: phases.map((phase) => {
      const palette = /Night/.test(phase) ? "night" : "day";
      return { phase, expectations: { messageCount: 6_000, palette }, structure: { interfaceStyle, palette,
        decorativeCount: 0, shellCount: 1, sameShell: true,
        materials: ["body", ".app-shell", "main.chat-view:not(.chat-view--quick)"].map(selector => ({ selector, mounted: true,
          backgroundColor: colors[interfaceStyle][palette], backgroundImage: "none", opacity: "1", filter: "none", backdropFilter: "none", mixBlendMode: "normal" })),
        targets: Array.from({ length: 5 }, () => ({ visible: true, reachable: true })) } };
    }),
    pixels: pairPhases.map(phase => ({ phase, kind: "resolved-solid-material", pixelReadback: false, images: {}, decorativeCount: 0 })),
  };
}

test("accepts independently sampled day/night materials for both solid styles", () => {
  for (const style of ["liangyi", "meizi"]) assertStreamSolidBackgroundEvidence(evidence(style));
});

test("rejects steady, hidden and transient decorative background mounts", () => {
  const data = evidence(); data.checkpoints[5].structure.decorativeCount = 1;
  assert.throws(() => assertStreamSolidBackgroundEvidence(data), /contains a decorative layer/);
  data.checkpoints[5].structure.decorativeCount = 0; data.mutations = 1;
  assert.throws(() => assertStreamSolidBackgroundEvidence(data), /mounted transiently/);
  data.mutations = 0; data.violations.push({ reason: "solid-decorative-background-tree-mutation", connected: false });
  assert.throws(() => assertStreamSolidBackgroundEvidence(data), /mounted a decorative background/);
});

test("rejects palette, material, opacity and filter regressions rather than accepting tokens alone", () => {
  for (const [key, value] of [["backgroundColor", "rgb(254, 255, 255)"], ["backgroundImage", "linear-gradient(white, white)"],
    ["opacity", "0.999"], ["filter", "brightness(0.99)"], ["backdropFilter", "blur(1px)"], ["mixBlendMode", "multiply"], ["mounted", false]]) {
    const data = evidence(); data.checkpoints[6].structure.materials[1][key] = value;
    assert.throws(() => assertStreamSolidBackgroundEvidence(data), /solid/);
  }
  const data = evidence("meizi"); data.checkpoints[12].structure.palette = "day";
  assert.throws(() => assertStreamSolidBackgroundEvidence(data), /requested app palette/);
});

test("requires every lifecycle boundary and keeps CSS samples distinct from pixel claims", () => {
  for (const phase of phases) {
    const data = evidence(); data.checkpoints = data.checkpoints.filter(entry => entry.phase !== phase);
    assert.throws(() => assertStreamSolidBackgroundEvidence(data), /Missing solid background lifecycle/);
  }
  const data = evidence(); data.pixels[0].pixelReadback = true;
  assert.throws(() => assertStreamSolidBackgroundEvidence(data), /impersonate changing pixel/);
  data.pixels[0].pixelReadback = false; data.pixels.pop();
  assert.throws(() => assertStreamSolidBackgroundEvidence(data), /every out-of-timing material pair/);
});

test("requires retained shell, known style, history expectation and reachable business panels", () => {
  for (const [key, value] of [["sameShell", false], ["shellCount", 2], ["interfaceStyle", "simple"]]) {
    const data = evidence(); data.checkpoints[3].structure[key] = value;
    assert.throws(() => assertStreamSolidBackgroundEvidence(data), /solid shell|solid style/);
  }
  const data = evidence(); data.checkpoints[5].structure.targets[1].reachable = false;
  assert.throws(() => assertStreamSolidBackgroundEvidence(data), /cannot receive pointer input/);
  data.checkpoints[5].structure.targets[1].reachable = true; data.fixtureMessageCount = -1;
  assert.throws(() => assertStreamSolidBackgroundEvidence(data), /independent fixture count/);
});

function rendererEnvironment(t) {
  class Element {
    constructor(decorative = false) { this.decorative = decorative; this.isConnected = true; this.dataset = {}; }
    matches() { return this.decorative; }
    querySelector() { return null; }
    closest() { return null; }
    contains() { return true; }
    getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }; }
  }
  const root = new Element(), shell = new Element(), target = new Element(), observations = [];
  let decorativeCount = 0;
  root.dataset = { interfaceStyle: "liangyi", theme: "day" };
  const document = { documentElement: root, querySelector: selector => selector === ".app-shell" ? shell : target,
    querySelectorAll: selector => selector === ".app-shell" ? [shell] : Array.from({ length: decorativeCount }, () => new Element(true)),
    elementFromPoint: () => target };
  class MutationObserver {
    constructor(callback) { this.callback = callback; this.records = []; observations.push(this); }
    observe() {}
    takeRecords() { return this.records.splice(0); }
    disconnect() { this.disconnected = true; }
  }
  const globals = { document, Element, MutationObserver, innerWidth: 100, innerHeight: 100,
    getComputedStyle: () => ({ backgroundColor: colors.liangyi[root.dataset.theme], backgroundImage: "none",
      filter: "none", backdropFilter: "none", opacity: "1", mixBlendMode: "normal", display: "block", visibility: "visible" }) };
  const descriptors = Object.fromEntries(Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => { for (const [name, descriptor] of Object.entries(descriptors)) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name];
  } });
  return { Element, root, shell, observations, setDecorativeCount: count => { decorativeCount = count; } };
}

test("renderer helper uses bounded lifecycle observation without a timer, RAF or native canvas patch", t => {
  const env = rendererEnvironment(t);
  const observation = installStreamSolidBackgroundObservation("liangyi", "day", 6_000);
  assert.equal(env.observations.length, 1);
  assert.equal(observation.data.checkpoints[0].structure.materials[0].backgroundColor, colors.liangyi.day);
  env.root.dataset.theme = "night";
  assert.equal(observation.checkpoint("activeNightStart", { palette: "night" }).structure.materials[0].backgroundColor, colors.liangyi.night);
  assert.equal(observation.capturePixels("night").pixelReadback, false);
  const detached = new env.Element(true); detached.isConnected = false;
  env.observations[0].callback([{ addedNodes: [detached], removedNodes: [detached] }]);
  assert.equal(observation.data.mutations, 2);
  for (let index = 0; index < 100; index++) env.observations[0].callback([{ addedNodes: [detached], removedNodes: [] }]);
  assert.equal(observation.data.violations.length, 40);
  assert.ok(observation.data.omittedViolations > 0);
  env.observations[0].records.push({ addedNodes: [detached], removedNodes: [] });
  const before = observation.data.mutations; observation.stop(); observation.stop();
  assert.equal(observation.data.mutations, before + 1, "stop must drain transient records exactly once");
  assert.equal(env.observations[0].disconnected, true);
});

test("renderer helper rejects invalid setup and already mounted decoration", t => {
  const env = rendererEnvironment(t);
  for (const style of ["simple", "orbit", "unknown"]) assert.throws(() => installStreamSolidBackgroundObservation(style), /Unknown solid style/);
  assert.throws(() => installStreamSolidBackgroundObservation("liangyi", "auto"), /Unknown solid palette/);
  for (const count of [-1, 0.1, Number.NaN]) assert.throws(() => installStreamSolidBackgroundObservation("liangyi", "day", count), /Invalid fixture message count/);
  env.setDecorativeCount(1);
  assert.throws(() => installStreamSolidBackgroundObservation("liangyi"), /must not start with decorative/);
  assert.equal(env.observations[0].disconnected, true);
});

test("shared runner preserves measured workload, trusted send and original two-style evidence", async () => {
  const source = await readFile(new URL("./v1391-stream-isolation-performance-smoke.mjs", import.meta.url), "utf8");
  assert.match(source, /const historyCount = 6_000/);
  assert.match(source, /const warmupChunks = 10/);
  assert.match(source, /const observedChunks = 160/);
  assert.match(source, /const typingChunks = 100/);
  assert.match(source, /const inputSamples = 12/);
  assert.match(source, /await pointerClick\(renderer, 'document\.querySelector\("\[data-testid=chat-composer-send\]"\)'\)/);
  assert.match(source, /assertStreamSolidBackgroundEvidence\(measurements\.backdropGuard\)/);
  assert.match(source, /else assertStreamBackgroundEvidence\(measurements\.backdropGuard\)/);
  assert.ok(source.indexOf("installStreamSolidBackgroundObservation.toString()") < source.indexOf('stage = "session selection"'));
});

test("binding wrapper accepts only explicit 1x/4x rates and verifies the selected receipt", async () => {
  const source = await readFile(new URL("./v1392-stream-performance.mjs", import.meta.url), "utf8");
  assert.match(source, /MSH_1392_STREAM_CPU_THROTTLE \?\? "1"/);
  assert.match(source, /\["1", "4"\]\.includes\(cpuThrottleSetting\)/);
  assert.match(source, /process\.env\.MSH_STREAM_CPU_THROTTLE = cpuThrottleSetting/);
  assert.match(source, /benchmarkResult\.cpuThrottleRate, cpuThrottleRate/);
  assert.match(source, /style\}-\$\{cpuThrottleRate\}x-/);
  assert.match(source, /not a physical low-end-machine/);
  assert.match(source, /not proof of zero frame drops/);
});
