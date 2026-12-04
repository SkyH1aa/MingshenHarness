import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  aeroShardPoint,
  chooseOrbitBackground,
  createAeroShards,
  ghostFiberPoint,
  mountOrbitBackground,
  ORBIT_BACKGROUND_SCENES,
  readOrbitScenePalette,
  webThreadPoint,
} from "./orbit-background-scenes";
import { createOrbitFrameHarness, readOrbitBackdropMetrics } from "./orbit-frame-test-support";
import { mountWorkbenchParticles } from "./workbench-pattern";

function makeCanvas() {
  const gradient = { addColorStop: vi.fn() };
  const context = {
    lineWidth: 0,
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    createLinearGradient: vi.fn(() => gradient),
  };
  const canvas = {
    width: 768,
    height: 432,
    dataset: {},
    getContext: () => context,
  } as unknown as HTMLCanvasElement;
  return { canvas, context, gradient };
}

describe("Orbit scene identity and source-adapted geometry", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("assigns a stable scene per conversation without an ever-growing session map", () => {
    const first = chooseOrbitBackground("session-a", 1927);
    const seen = new Set(
      Array.from({ length: 100 }, (_, index) => chooseOrbitBackground(`session-${index}`, 1927)),
    );
    expect(seen).toEqual(new Set(ORBIT_BACKGROUND_SCENES));
    expect(chooseOrbitBackground("session-a", 1927)).toBe(first);
    expect(chooseOrbitBackground("session-a", 1927)).toBe(chooseOrbitBackground("session-a", 1927));
  });

  it("persists one renderer seed so remounts and renderer reloads do not re-roll", async () => {
    const values = new Map<string, string>();
    const getItem = vi.fn((key: string) => values.get(key) ?? null);
    const setItem = vi.fn((key: string, value: string) => values.set(key, value));
    vi.stubGlobal("window", { sessionStorage: { getItem, setItem } });
    const random = vi.spyOn(Math, "random").mockReturnValue(0.37);
    vi.resetModules();
    const initial = await import("./orbit-background-scenes");
    const first = initial.getOrbitBackgroundSelection("same-conversation");
    initial.getOrbitBackgroundSelection("other-conversation");
    expect(initial.getOrbitBackgroundSelection("same-conversation")).toEqual(first);
    vi.resetModules();
    const reloaded = await import("./orbit-background-scenes");
    expect(reloaded.getOrbitBackgroundSelection("same-conversation")).toEqual(first);
    expect(random).toHaveBeenCalledTimes(1);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(getItem).toHaveBeenCalledTimes(2);
  });

  it("keeps a stable in-memory seed if session storage is unavailable", async () => {
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: () => {
          throw new Error("disabled");
        },
      },
    });
    const random = vi.spyOn(Math, "random").mockReturnValue(0.62);
    vi.resetModules();
    const runtime = await import("./orbit-background-scenes");
    const first = runtime.getOrbitBackgroundSelection("private-session");
    expect(runtime.getOrbitBackgroundSelection("private-session")).toEqual(first);
    expect(random).toHaveBeenCalledTimes(1);
  });

  it("preserves moving pinched thread and twisted ribbon geometry within fixed bounds", () => {
    const target = { x: 0, y: 0 };
    expect(webThreadPoint(0.4, 4, 2, 768, 432, target)).toBe(target);
    expect(webThreadPoint(0.4, 4, 2, 768, 432)).not.toEqual(webThreadPoint(0.4, 4, 12, 768, 432));
    expect(ghostFiberPoint(0.4, 1, 4, 2, 768, 432)).not.toEqual(
      ghostFiberPoint(0.4, 1, 4, 12, 768, 432),
    );
    for (let index = 0; index <= 96; index++) {
      for (const point of [
        webThreadPoint(index / 96, 17, 10, 768, 432),
        ghostFiberPoint(index / 96, 2, 13, 10, 768, 432),
      ]) {
        expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
        expect(point.x).toBeGreaterThan(-32);
        expect(point.x).toBeLessThan(800);
        expect(point.y).toBeGreaterThan(-32);
        expect(point.y).toBeLessThan(464);
      }
    }
  });

  it("mirrors threads at their pinches without a vertical seam through the center", () => {
    for (const u of [0.25, 0.5, 0.75]) {
      for (let lane = 0; lane < 18; lane++) {
        const before = webThreadPoint(u - 0.00001, lane, 7, 768, 432);
        const after = webThreadPoint(u + 0.00001, lane, 7, 768, 432);
        expect(Math.abs(before.y - after.y)).toBeLessThan(0.05);
      }
    }
  });

  it("creates a fixed deterministic shard population with visible time-varying depth paths", () => {
    const shards = createAeroShards(873);
    expect(shards).toHaveLength(84);
    expect(shards).toEqual(createAeroShards(873));
    expect(new Set(shards.map((shard) => shard.level)).size).toBe(5);
    expect(shards.every((shard) => shard.outline.length >= 3 && shard.outline.length <= 5)).toBe(
      true,
    );
    const shard = shards[20];
    if (!shard) throw new Error("The fixed shard population is incomplete");
    expect(aeroShardPoint(shard, 0, 768, 432)).not.toEqual(aeroShardPoint(shard, 10, 768, 432));
  });
});

describe("Orbit scene painting budgets", () => {
  let notifyTheme: () => void;
  let frames: ReturnType<typeof createOrbitFrameHarness>;
  const root = { dataset: { theme: "day" } };
  beforeEach(() => {
    vi.useFakeTimers();
    root.dataset.theme = "day";
    vi.stubGlobal("document", { documentElement: root });
    frames = createOrbitFrameHarness();
    vi.stubGlobal(
      "window",
      Object.assign(new EventTarget(), {
        setTimeout,
        clearTimeout,
        requestAnimationFrame: frames.requestAnimationFrame,
        cancelAnimationFrame: frames.cancelAnimationFrame,
      }),
    );
    vi.stubGlobal(
      "MutationObserver",
      class {
        constructor(notify: () => void) {
          notifyTheme = notify;
        }
        observe() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(ORBIT_BACKGROUND_SCENES)(
    "runs %s at sixty fixed-resolution frames and preserves its explicit static frame",
    (scene) => {
      const { canvas, context } = makeCanvas();
      const runtime = mountOrbitBackground(canvas, scene, false, 127);
      expect(context.clearRect).toHaveBeenCalledTimes(1);
      runtime.setState("running");
      expect(context.clearRect).toHaveBeenCalledTimes(1);
      expect(frames.pending.size).toBe(1);
      frames.advance(1000);
      expect(context.clearRect).toHaveBeenCalledTimes(61);
      expect(canvas.dataset).toMatchObject({ orbitScene: scene, renderMode: "animated" });
      expect(readOrbitBackdropMetrics(canvas)).toMatchObject({
        framesPerSecond: 60,
        detail: "standard",
        primitives: scene === "web-threads" ? 18 : scene === "ghost-fibers" ? 42 : 84,
      });
      runtime.setState("paused");
      frames.advance(10_000);
      notifyTheme();
      expect(context.clearRect).toHaveBeenCalledTimes(62);
      expect(vi.getTimerCount()).toBe(0);
      expect(frames.pending.size).toBe(0);
      expect(canvas.dataset.renderMode).toBe("static");
      runtime.dispose();
      runtime.setState("running");
      expect(context.clearRect).toHaveBeenCalledTimes(62);
    },
  );

  it.each(ORBIT_BACKGROUND_SCENES)(
    "keeps %s moving across history and recolors without multiplying frame clocks",
    (scene) => {
      const { canvas, context, gradient } = makeCanvas();
      const runtime = mountOrbitBackground(canvas, scene, true, 127);
      runtime.setState("running");
      runtime.setState("running");
      frames.advance(1000);
      expect(context.clearRect).toHaveBeenCalledTimes(61);
      expect(canvas.dataset.renderMode).toBe("animated");
      expect(vi.getTimerCount()).toBe(0);
      expect(frames.pending.size).toBe(1);
      const requests = frames.requestAnimationFrame.mock.calls.length;
      root.dataset.theme = "night";
      notifyTheme();
      expect(context.clearRect).toHaveBeenCalledTimes(62);
      expect(frames.pending.size).toBe(1);
      expect(frames.requestAnimationFrame).toHaveBeenCalledTimes(requests);
      expect(gradient.addColorStop).toHaveBeenCalledWith(0, "#4ddbe8");
      runtime.dispose();
      notifyTheme();
      expect(context.clearRect).toHaveBeenCalledTimes(62);
      expect(vi.getTimerCount()).toBe(0);
      expect(frames.pending.size).toBe(0);
    },
  );

  it.each(ORBIT_BACKGROUND_SCENES)(
    "advances %s in economy at thirty fps with half the primitive population",
    (scene) => {
      const { canvas, context } = makeCanvas();
      const runtime = mountOrbitBackground(canvas, scene, false, 127);
      runtime.setState("economy");
      expect(context.clearRect).toHaveBeenCalledTimes(1);
      frames.advance(1000);
      expect(context.clearRect).toHaveBeenCalledTimes(31);
      expect(frames.pending.size).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
      expect(canvas.dataset).toMatchObject({
        renderMode: "animated",
        renderQuality: "economy",
        frameBudget: "30",
      });
      const metrics = (
        canvas as HTMLCanvasElement & {
          __mingshenBackdropMetrics: { paints: number; primitives: number };
        }
      ).__mingshenBackdropMetrics;
      expect(metrics.paints).toBe(31);
      expect(metrics.primitives).toBe(
        scene === "web-threads" ? 9 : scene === "ghost-fibers" ? 21 : 42,
      );
      runtime.dispose();
    },
  );

  it("keeps an explicit static background visible and repaints only for its palette", () => {
    const { canvas, context } = makeCanvas();
    const runtime = mountOrbitBackground(canvas, "web-threads", true, 127);
    runtime.setState("paused");
    frames.advance(60_000);
    expect(context.clearRect).toHaveBeenCalledTimes(1);
    expect(canvas.dataset).toMatchObject({ renderMode: "static", frameBudget: "0" });
    notifyTheme();
    expect(context.clearRect).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    expect(frames.pending.size).toBe(0);
    runtime.dispose();
  });

  it("retains one moving highlight per economy ribbon throughout its changing fiber selection", () => {
    const { canvas, context } = makeCanvas();
    const widths: number[] = [];
    context.stroke.mockImplementation(() => {
      widths.push(context.lineWidth);
    });
    const runtime = mountOrbitBackground(canvas, "ghost-fibers", true, 127);
    widths.length = 0;
    runtime.setState("economy");
    frames.advance(3000);
    expect(widths).toHaveLength(90 * 21);
    expect(widths.filter((width) => width === 1.5)).toHaveLength(90 * 3);
    runtime.dispose();
  });

  it("resolves current material tokens only while recoloring rather than each frame", () => {
    const getPropertyValue = vi.fn((name: string) => (name === "--orbit-accent" ? "#ca481f" : ""));
    const computed = vi.fn(() => ({ getPropertyValue }));
    vi.stubGlobal("getComputedStyle", computed);
    expect(readOrbitScenePalette().accent).toBe("#ca481f");
    computed.mockClear();
    const { canvas } = makeCanvas();
    const runtime = mountOrbitBackground(canvas, "web-threads", false, 127);
    runtime.setState("running");
    frames.advance(1000);
    expect(computed).toHaveBeenCalledTimes(1);
    runtime.dispose();
  });

  it("shares one pending browser frame across scenes and particles and releases it after both dispose", () => {
    const scene = makeCanvas();
    const particle = makeCanvas();
    Object.assign(particle.context, { arc: vi.fn() });
    const background = mountOrbitBackground(scene.canvas, "web-threads", true, 127);
    const particles = mountWorkbenchParticles(particle.canvas, true);
    background.setState("running");
    particles.setState("running");
    expect(frames.pending.size).toBe(1);
    expect(frames.requestAnimationFrame).toHaveBeenCalledTimes(1);
    frames.advance(1000);
    expect(scene.context.clearRect).toHaveBeenCalledTimes(61);
    expect(particle.context.clearRect).toHaveBeenCalledTimes(31);
    expect(frames.pending.size).toBe(1);
    background.dispose();
    expect(frames.pending.size).toBe(1);
    particles.dispose();
    expect(frames.pending.size).toBe(0);
    expect(readOrbitBackdropMetrics(scene.canvas).disposed).toBe(true);
    expect(readOrbitBackdropMetrics(particle.canvas).disposed).toBe(true);
    frames.advance(1000);
    expect(scene.context.clearRect).toHaveBeenCalledTimes(61);
    expect(particle.context.clearRect).toHaveBeenCalledTimes(31);
  });

  it("keeps a paused geometry unchanged when only its theme changes", () => {
    const { canvas, context } = makeCanvas();
    const runtime = mountOrbitBackground(canvas, "web-threads", false, 127);
    runtime.setState("running");
    frames.advance(500);
    runtime.setState("paused");
    const points = context.moveTo.mock.calls.slice(-18);
    frames.advance(10_000);
    root.dataset.theme = "night";
    notifyTheme();
    expect(context.moveTo.mock.calls.slice(-18)).toEqual(points);
    expect(frames.pending.size).toBe(0);
    runtime.dispose();
  });

  it("records measured frame intervals, draw duration and bounded geometry independently of target fps", () => {
    const { canvas } = makeCanvas();
    const runtime = mountOrbitBackground(canvas, "ghost-fibers", false, 127);
    runtime.setState("running");
    frames.advance(1000);
    const metrics = readOrbitBackdropMetrics(canvas);
    expect(metrics.framesPerSecond).toBe(60);
    expect(metrics.lastFrameIntervalMs).toBeCloseTo(1000 / 60, 4);
    expect(metrics.meanFrameIntervalMs).toBeCloseTo(1000 / 60, 4);
    expect(metrics.lastDrawDurationMs).toBeGreaterThanOrEqual(0);
    expect(metrics.vertices).toBeGreaterThanOrEqual(metrics.primitives * 2);
    expect(metrics.vertices).toBeLessThanOrEqual(42 * 97);
    runtime.dispose();
  });

  it.each([120, 144])("caps its sixty fps target on a %i Hz display", (refreshRate) => {
    const { canvas, context } = makeCanvas();
    const runtime = mountOrbitBackground(canvas, "web-threads", false, 127);
    runtime.setState("running");
    frames.advance(1000, refreshRate);
    expect(context.clearRect).toHaveBeenCalledTimes(61);
    expect(frames.pending.size).toBe(1);
    runtime.dispose();
  });

  it("records actual long frame gaps without catch-up bursts and reduces geometry before its target", () => {
    const { canvas, context } = makeCanvas();
    const runtime = mountOrbitBackground(canvas, "web-threads", false, 127);
    runtime.setState("running");
    frames.tick(1000 / 60);
    const vertices = readOrbitBackdropMetrics(canvas).vertices;
    frames.tick(1000 + 1000 / 60);
    expect(context.clearRect).toHaveBeenCalledTimes(3);
    expect(readOrbitBackdropMetrics(canvas).lastFrameIntervalMs).toBeCloseTo(1000, 5);
    const lastFirstPoint = context.moveTo.mock.calls.at(-18);
    const bounded = webThreadPoint(0, 0, 9.7 + 1 / 60 + 0.25, 768, 432);
    expect(Number(lastFirstPoint?.[0])).toBeCloseTo(bounded.x, 5);
    expect(Number(lastFirstPoint?.[1])).toBeCloseTo(bounded.y, 4);
    frames.tick(2000 + 1000 / 60);
    frames.tick(3000 + 1000 / 60);
    frames.tick(4000 + 1000 / 60);
    expect(context.clearRect).toHaveBeenCalledTimes(6);
    expect(readOrbitBackdropMetrics(canvas)).toMatchObject({
      framesPerSecond: 60,
      detail: "reduced",
      primitives: 18,
    });
    expect(readOrbitBackdropMetrics(canvas).vertices).toBeLessThan(vertices);
    expect(frames.pending.size).toBe(1);
    runtime.dispose();
  });
});
