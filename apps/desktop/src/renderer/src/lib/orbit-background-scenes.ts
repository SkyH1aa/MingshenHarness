// Geometry adapted from React Bits WebThreads/GhostFibers/AeroShards and NxUI AeroShards.
// Pinned revisions, inherited terms, and adaptation limits: THIRD_PARTY_NOTICES.md.
import type { FlowState } from "./orbit-flow-lifecycle";
import { createOrbitRenderPressure, subscribeOrbitFrames } from "./orbit-frame-clock";

export const ORBIT_BACKGROUND_SCENES = ["web-threads", "ghost-fibers", "aero-shards"] as const;
export type OrbitBackgroundScene = (typeof ORBIT_BACKGROUND_SCENES)[number];
type Point = { x: number; y: number };
export type OrbitScenePalette = { accent: string; secondary: string; reflector: string };
export type OrbitBackdropMetrics = {
  kind: "scene" | "particles";
  paints: number;
  lastPaintAt: number;
  framesPerSecond: number;
  quality: "full" | "economy" | "static";
  primitives: number;
  vertices: number;
  lastFrameIntervalMs: number;
  meanFrameIntervalMs: number;
  lastDrawDurationMs: number;
  detail: "standard" | "reduced";
  disposed: boolean;
};
export function createOrbitBackdropMetrics(
  canvas: HTMLCanvasElement,
  kind: OrbitBackdropMetrics["kind"],
) {
  const metrics: OrbitBackdropMetrics = {
    kind,
    paints: 0,
    lastPaintAt: 0,
    framesPerSecond: 0,
    quality: "static",
    primitives: 0,
    vertices: 0,
    lastFrameIntervalMs: 0,
    meanFrameIntervalMs: 0,
    lastDrawDurationMs: 0,
    detail: "standard",
    disposed: false,
  };
  Object.defineProperty(canvas, "__mingshenBackdropMetrics", {
    configurable: true,
    value: metrics,
  });
  return metrics;
}
const TAU = Math.PI * 2;
const SESSION_SEED_KEY = "mingshen.orbit-background-seed.v1";
let rendererSeed: number | undefined;

export function hashOrbitSceneKey(key: string, seed: number): number {
  let hash = (seed ^ 2166136261) >>> 0;
  for (let index = 0; index < key.length; index++) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  return hash >>> 0;
}

export function chooseOrbitBackground(key: string, seed: number): OrbitBackgroundScene {
  const index = (hashOrbitSceneKey(key, seed) % ORBIT_BACKGROUND_SCENES.length) as 0 | 1 | 2;
  return ORBIT_BACKGROUND_SCENES[index];
}

// Called after commit. A renderer seed prevents StrictMode/remount/reload re-rolls.
export function getOrbitBackgroundSelection(key: string) {
  if (rendererSeed === undefined) {
    try {
      const stored = window.sessionStorage.getItem(SESSION_SEED_KEY);
      const parsed = stored === null ? NaN : Number(stored);
      rendererSeed = Number.isSafeInteger(parsed) && parsed >= 0 ? parsed >>> 0 : undefined;
      if (rendererSeed === undefined) {
        rendererSeed = (Math.random() * 0x1_0000_0000) >>> 0;
        window.sessionStorage.setItem(SESSION_SEED_KEY, String(rendererSeed));
      }
    } catch {
      rendererSeed ??= (Math.random() * 0x1_0000_0000) >>> 0;
    }
  }
  return {
    scene: chooseOrbitBackground(key, rendererSeed),
    seed: hashOrbitSceneKey(key, rendererSeed),
  };
}

export function readOrbitScenePalette(): OrbitScenePalette {
  const day = document.documentElement.dataset.theme === "day";
  const fallback = day
    ? { accent: "#c34525", secondary: "#e18632", reflector: "rgba(255,255,255,0.74)" }
    : { accent: "#4ddbe8", secondary: "#a18bff", reflector: "rgba(224,238,255,0.28)" };
  if (typeof getComputedStyle !== "function") return fallback;
  const style = getComputedStyle(document.documentElement);
  return {
    accent: style.getPropertyValue("--orbit-accent").trim() || fallback.accent,
    secondary: style.getPropertyValue("--orbit-accent-secondary").trim() || fallback.secondary,
    reflector: style.getPropertyValue("--orbit-reflector").trim() || fallback.reflector,
  };
}

export function webThreadPoint(
  u: number,
  lane: number,
  time: number,
  width: number,
  height: number,
  out: Point = { x: 0, y: 0 },
) {
  const x = u - 0.5;
  const envelope = 0.5 * Math.abs(Math.cos(Math.PI * 2 * (x + 0.5)));
  // Mirroring changes only at zero-width pinches, never across a visible ribbon.
  const cell = Math.floor(u * 2 - 0.5);
  const side = ((cell % 2) + 2) % 2 === 0 ? -1 : 1;
  const angle =
    x * 5.5 + (time * 0.13 + (lane * TAU) / 18) * side + Math.sin(time * 0.19 + lane * 1.3) * 0.12;
  out.x = u * width;
  out.y = height * (0.5 + x * 0.16 - envelope * (0.28 + lane * 0.016) * Math.sin(angle));
  return out;
}

export function ghostFiberPoint(
  u: number,
  ribbon: number,
  fiber: number,
  time: number,
  width: number,
  height: number,
  out: Point = { x: 0, y: 0 },
) {
  const x = (u - 0.5) * 24;
  const phase = ribbon * 2.4;
  const center =
    0.52 * Math.sin(x * 0.43 + time * 0.31 + phase) +
    0.26 * Math.sin(x * 0.79 - time * 0.23 + 1.3 + phase * 0.7);
  const twist = 0.483 * x + phase * 0.6 + 0.5 * Math.sin(x * 0.26 + time * 0.27 + phase);
  const halfWidth = 0.78 + 0.22 * Math.cos((u - 0.5) * Math.PI);
  const across = (fiber / 13 - 0.5) * halfWidth;
  const depth = Math.sin(x * 0.33 + time * 0.19 + 0.7 + phase * 1.3);
  out.x = u * width + across * Math.sin(twist) * width * 0.028;
  out.y =
    height *
    (0.36 + ribbon * 0.15 + center * 0.14 + across * Math.cos(twist) * 0.16 + depth * 0.035);
  return out;
}

type Shard = {
  level: 0 | 1 | 2 | 3 | 4;
  phase: number;
  lane: number;
  size: number;
  roll: number;
  outline: Point[];
};
function randomSequence(seed: number) {
  let value = seed >>> 0;
  return () => {
    value += 0x6d2b79f5;
    let next = Math.imul(value ^ (value >>> 15), 1 | value);
    next ^= next + Math.imul(next ^ (next >>> 7), 61 | next);
    return ((next ^ (next >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

export function createAeroShards(seed: number): Shard[] {
  const random = randomSequence(seed);
  return Array.from({ length: 84 }, (_, index) => {
    const family = random();
    const count = family < 0.55 ? 3 : family < 0.8 ? 4 : 5;
    const phase = (index + random()) / 84;
    const spread = 0.17 + random() * 0.15;
    const outline =
      count === 3
        ? [
            { x: 1, y: (random() - 0.5) * 0.08 },
            { x: -0.5 - random() * 0.25, y: spread },
            { x: -0.5 - random() * 0.25, y: -spread },
          ]
        : Array.from({ length: count }, (_, corner) => {
            const angle = (corner / count) * TAU;
            return { x: Math.cos(angle) * (0.7 + random() * 0.3), y: Math.sin(angle) * spread };
          });
    const flat = random() * 2 - 1;
    return {
      level: (index % 5) as Shard["level"],
      phase,
      lane: Math.sign(flat) * Math.abs(flat) ** 0.85,
      size: 0.6 + random() * random() * 1.25,
      roll: random() * TAU,
      outline,
    };
  });
}

const SHARD_SLOPES = [
  [0.2, -0.78],
  [-0.72, 0.02],
  [0.58, -0.06],
  [-0.24, 0.62],
  [0.8, 0.3],
] as const;
const SHARD_GROWTH = [1, 1.3, 1.8, 2.6, 3.6] as const;
export function aeroShardPoint(
  shard: Shard,
  time: number,
  width: number,
  height: number,
  out: Point = { x: 0, y: 0 },
) {
  const s = (shard.phase + time * (0.009 + shard.level * 0.001)) % 1;
  const slope = SHARD_SLOPES[shard.level];
  const v =
    slope[0] +
    (slope[1] - slope[0]) * s +
    0.1 * Math.sin(s * TAU * 0.7 + shard.level * 2.3) +
    0.045 * Math.sin(s * TAU * 1.9 + shard.level);
  out.x = (-0.16 + s * 1.32) * width;
  out.y = height * (0.5 + v * 0.62 + shard.lane * 0.13);
  return out;
}

function threadSamples(samples: number, width: number, height: number) {
  const data = new Float64Array((samples + 1) * 6);
  for (let index = 0; index <= samples; index++) {
    const u = index / samples;
    const x = u - 0.5;
    const offset = index * 6;
    data[offset] = u * width;
    data[offset + 1] = height * (0.5 + x * 0.16);
    data[offset + 2] = height * 0.5 * Math.abs(Math.cos(TAU * (x + 0.5)));
    data[offset + 3] = Math.sin(x * 5.5);
    data[offset + 4] = Math.cos(x * 5.5);
    data[offset + 5] = ((Math.floor(u * 2 - 0.5) % 2) + 2) % 2 === 0 ? -1 : 1;
  }
  return data;
}

function fiberSamples(samples: number, width: number) {
  const data = new Float64Array((samples + 1) * 11);
  for (let index = 0; index <= samples; index++) {
    const u = index / samples;
    const x = (u - 0.5) * 24;
    const offset = index * 11;
    data[offset] = u * width;
    data[offset + 1] = 0.78 + 0.22 * Math.cos((u - 0.5) * Math.PI);
    data[offset + 2] = Math.sin(x * 0.43);
    data[offset + 3] = Math.cos(x * 0.43);
    data[offset + 4] = Math.sin(x * 0.79);
    data[offset + 5] = Math.cos(x * 0.79);
    data[offset + 6] = Math.sin(x * 0.26);
    data[offset + 7] = Math.cos(x * 0.26);
    data[offset + 8] = Math.sin(x * 0.33);
    data[offset + 9] = Math.cos(x * 0.33);
    data[offset + 10] = x * 0.483;
  }
  return { data, projection: new Float64Array((samples + 1) * 3) };
}

// The five depth trajectories are stable; interpolate a shared lookup instead of
// evaluating both path waves separately for every shard on every display frame.
const SHARD_PATHS = SHARD_SLOPES.map((slope, level) => {
  const values = new Float64Array(257);
  for (let index = 0; index <= 256; index++) {
    const s = index / 256;
    values[index] =
      slope[0] +
      (slope[1] - slope[0]) * s +
      0.1 * Math.sin(s * TAU * 0.7 + level * 2.3) +
      0.045 * Math.sin(s * TAU * 1.9 + level);
  }
  return values;
});

// Fixed bitmap size, shared display clock and cached geometry; no message subscription.
// biome-ignore-start lint/style/noNonNullAssertion: Fixed-stride buffers are sized and populated together above; bounds do not change in the render loop.
export function mountOrbitBackground(
  canvas: HTMLCanvasElement,
  scene: OrbitBackgroundScene,
  _history: boolean,
  seed: number,
) {
  const { width, height } = canvas;
  const shards =
    scene === "aero-shards"
      ? createAeroShards(seed).map((source) => {
          const size = (8 + SHARD_GROWTH[source.level] * 5.5) * source.size;
          const cosine = Math.cos(source.roll);
          const sine = Math.sin(source.roll);
          const outline = new Float64Array(source.outline.length * 2);
          for (let index = 0; index < source.outline.length; index++) {
            const corner = source.outline[index];
            if (!corner) continue;
            outline[index * 2] = (corner.x * cosine - corner.y * sine) * size;
            outline[index * 2 + 1] = (corner.x * sine + corner.y * cosine) * size;
          }
          return {
            source,
            outline,
            sine: Math.sin(source.phase * TAU),
            cosine: Math.cos(source.phase * TAU),
          };
        })
      : [];
  const threads =
    scene === "web-threads" ? [72, 36, 48, 24].map((n) => threadSamples(n, width, height)) : [];
  const fibers =
    scene === "ghost-fibers" ? [48, 24, 32, 16].map((n) => fiberSamples(n, width)) : [];
  let context: CanvasRenderingContext2D | null = null;
  let palette: OrbitScenePalette | undefined;
  let gradient: CanvasGradient | undefined;
  let state: FlowState = "paused";
  let time = 7 + (seed % 100) / 10;
  let disposed = false;
  let reduced = false;
  const pressure = createOrbitRenderPressure();
  const metrics = createOrbitBackdropMetrics(canvas, "scene");
  canvas.dataset.orbitScene = scene;
  canvas.dataset.renderMode = "static";
  canvas.dataset.renderQuality = "static";
  canvas.dataset.frameBudget = "0";

  function paint(now: number, elapsedMs: number, force = false) {
    if (disposed || (state === "paused" && !force)) return;
    const started = performance.now();
    context ??= canvas.getContext("2d");
    if (!context) return;
    const ctx = context;
    if (!palette) {
      palette = readOrbitScenePalette();
      gradient = ctx.createLinearGradient(0, height, width, 0);
      gradient.addColorStop(0, palette.accent);
      gradient.addColorStop(0.62, palette.secondary);
      gradient.addColorStop(1, palette.accent);
    }
    const ink = gradient;
    if (!ink) return;
    time += Math.min(250, elapsedMs) / 1000;
    const economy = state === "economy";
    const step = economy ? 2 : 1;
    let primitives = 0;
    let vertices = 0;
    const cacheIndex = (economy ? 2 : 0) + (reduced ? 1 : 0);
    ctx.clearRect(0, 0, width, height);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = ink;
    if (scene === "web-threads") {
      const samples = threads[cacheIndex];
      if (!samples) return;
      for (let lane = 0; lane < 18; lane += step) {
        const phase = time * 0.13 + (lane * TAU) / 18;
        const wobble = Math.sin(time * 0.19 + lane * 1.3) * 0.12;
        const positiveSin = Math.sin(phase + wobble);
        const positiveCos = Math.cos(phase + wobble);
        const negativeSin = Math.sin(-phase + wobble);
        const negativeCos = Math.cos(-phase + wobble);
        ctx.beginPath();
        for (let offset = 0; offset < samples.length; offset += 6) {
          const positive = samples[offset + 5] === 1;
          const wave =
            samples[offset + 3]! * (positive ? positiveCos : negativeCos) +
            samples[offset + 4]! * (positive ? positiveSin : negativeSin);
          const x = samples[offset]!;
          const y = samples[offset + 1]! - samples[offset + 2]! * (0.28 + lane * 0.016) * wave;
          if (!offset) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.globalAlpha = lane % 6 === 0 ? 0.72 : 0.32;
        ctx.lineWidth = lane % 6 === 0 ? 1.7 : 0.75;
        ctx.stroke();
        primitives++;
        vertices += samples.length / 6;
      }
    } else if (scene === "ghost-fibers") {
      const cached = fibers[cacheIndex];
      if (!cached) return;
      const { data, projection } = cached;
      for (let ribbon = 0; ribbon < 3; ribbon++) {
        const phase = ribbon * 2.4;
        const ca = Math.cos(time * 0.31 + phase);
        const sa = Math.sin(time * 0.31 + phase);
        const cb = Math.cos(-time * 0.23 + 1.3 + phase * 0.7);
        const sb = Math.sin(-time * 0.23 + 1.3 + phase * 0.7);
        const cc = Math.cos(time * 0.27 + phase);
        const sc = Math.sin(time * 0.27 + phase);
        const cd = Math.cos(time * 0.19 + 0.7 + phase * 1.3);
        const sd = Math.sin(time * 0.19 + 0.7 + phase * 1.3);
        for (let offset = 0, p = 0; offset < data.length; offset += 11, p += 3) {
          const center =
            0.52 * (data[offset + 2]! * ca + data[offset + 3]! * sa) +
            0.26 * (data[offset + 4]! * cb + data[offset + 5]! * sb);
          const twist =
            data[offset + 10]! +
            phase * 0.6 +
            0.5 * (data[offset + 6]! * cc + data[offset + 7]! * sc);
          const depth = data[offset + 8]! * cd + data[offset + 9]! * sd;
          projection[p] = data[offset + 1]! * Math.sin(twist) * width * 0.028;
          projection[p + 1] = data[offset + 1]! * Math.cos(twist) * height * 0.16;
          projection[p + 2] = height * (0.36 + ribbon * 0.15 + center * 0.14 + depth * 0.035);
        }
        const highlightedFiber = economy ? (Math.floor(time * 0.45 + ribbon) % 7) * 2 : 7;
        for (let fiber = 0; fiber < 14; fiber += step) {
          const across = fiber / 13 - 0.5;
          ctx.beginPath();
          for (let offset = 0, p = 0; offset < data.length; offset += 11, p += 3) {
            const x = data[offset]! + across * projection[p]!;
            const y = projection[p + 2]! + across * projection[p + 1]!;
            if (!offset) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.globalAlpha = fiber === highlightedFiber ? 0.68 : 0.22;
          ctx.lineWidth = fiber === highlightedFiber ? 1.5 : 0.7;
          ctx.stroke();
          primitives++;
          vertices += data.length / 11;
        }
      }
    } else {
      const orbitSin = Math.sin(time * 0.17);
      const orbitCos = Math.cos(time * 0.17);
      for (let index = 0; index < shards.length; index += reduced ? step * 2 : step) {
        const cached = shards[index];
        if (!cached) continue;
        const shard = cached.source;
        const s = (shard.phase + time * (0.009 + shard.level * 0.001)) % 1;
        const sample = s * 256;
        const floor = Math.floor(sample);
        const path = SHARD_PATHS[shard.level]!;
        const v = path[floor]! + (path[floor + 1]! - path[floor]!) * (sample - floor);
        const centerX = (-0.16 + s * 1.32) * width;
        const centerY = height * (0.5 + v * 0.62 + shard.lane * 0.13);
        const angle = (orbitSin * cached.cosine + orbitCos * cached.sine) * 0.35;
        const cosine = Math.cos(angle);
        const sine = Math.sin(angle);
        ctx.beginPath();
        const outline = cached.outline;
        for (let corner = 0; corner < outline.length; corner += 2) {
          const x = centerX + outline[corner]! * cosine - outline[corner + 1]! * sine;
          const y = centerY + outline[corner]! * sine + outline[corner + 1]! * cosine;
          if (!corner) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fillStyle = shard.level % 2 ? palette.secondary : palette.accent;
        ctx.globalAlpha = 0.16 + (4 - shard.level) * 0.045;
        ctx.fill();
        ctx.globalAlpha = 0.64;
        ctx.lineWidth = 0.7;
        ctx.stroke();
        ctx.strokeStyle = palette.reflector;
        ctx.globalAlpha = 0.65;
        ctx.beginPath();
        ctx.moveTo(
          centerX + outline[0]! * cosine - outline[1]! * sine,
          centerY + outline[0]! * sine + outline[1]! * cosine,
        );
        ctx.lineTo(
          centerX + outline[2]! * cosine - outline[3]! * sine,
          centerY + outline[2]! * sine + outline[3]! * cosine,
        );
        ctx.stroke();
        ctx.strokeStyle = ink;
        primitives++;
        vertices += outline.length / 2 + 2;
      }
    }
    ctx.globalAlpha = 1;
    metrics.paints++;
    metrics.lastPaintAt = now;
    metrics.primitives = primitives;
    metrics.vertices = vertices;
    metrics.detail = reduced ? "reduced" : "standard";
    metrics.lastDrawDurationMs = Math.max(0, performance.now() - started);
    if (elapsedMs > 0) {
      metrics.lastFrameIntervalMs = elapsedMs;
      metrics.meanFrameIntervalMs = metrics.meanFrameIntervalMs
        ? metrics.meanFrameIntervalMs * 0.9 + elapsedMs * 0.1
        : elapsedMs;
      reduced = pressure.sample(elapsedMs, metrics.lastDrawDurationMs, metrics.framesPerSecond);
    }
  }
  const clock = subscribeOrbitFrames((now, elapsedMs) => paint(now, elapsedMs));

  const setState = (next: FlowState) => {
    if (disposed || next === state) return;
    state = next;
    reduced = false;
    pressure.reset();
    metrics.meanFrameIntervalMs = 0;
    metrics.lastFrameIntervalMs = 0;
    metrics.framesPerSecond = next === "paused" ? 0 : next === "economy" ? 30 : 60;
    metrics.quality = next === "paused" ? "static" : next === "economy" ? "economy" : "full";
    canvas.dataset.frameBudget = String(metrics.framesPerSecond);
    canvas.dataset.renderMode = next === "paused" ? "static" : "animated";
    canvas.dataset.renderQuality = metrics.quality;
    clock.setRate(metrics.framesPerSecond);
  };
  const theme = new MutationObserver(() => {
    palette = undefined;
    gradient = undefined;
    paint(performance.now(), 0, true);
  });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  paint(performance.now(), 0, true);
  return {
    setState,
    dispose() {
      setState("paused");
      disposed = true;
      clock.dispose();
      metrics.disposed = true;
      theme.disconnect();
    },
  };
}
// biome-ignore-end lint/style/noNonNullAssertion: End of the fixed-stride renderer.
