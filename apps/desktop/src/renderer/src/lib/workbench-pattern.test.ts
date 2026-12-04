import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountFloatingLines } from "./floating-lines";
import { createOrbitFrameHarness, readOrbitBackdropMetrics } from "./orbit-frame-test-support";
import { createFieldParticle, mountWorkbenchParticles } from "./workbench-pattern";

function makeCanvas() {
  const gradient = { addColorStop: vi.fn() };
  const context = {
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    fill: vi.fn(),
    arc: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    createLinearGradient: () => gradient,
  };
  const canvas = {
    width: 96,
    height: 48,
    dataset: {},
    getContext: () => context,
    getBoundingClientRect: vi.fn(() => ({ left: 0, top: 0, width: 96, height: 48 })),
  } as unknown as HTMLCanvasElement;
  return { canvas, context, gradient };
}

describe("bounded workbench canvas budgets", () => {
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

  it("caps full idle waves at sixteen draws per second and releases the timer as work starts", () => {
    const { canvas, context, gradient } = makeCanvas();
    const lines = mountFloatingLines(canvas, false);
    expect(context.clearRect).not.toHaveBeenCalled();
    lines.setState("running");
    vi.advanceTimersByTime(999);
    expect(context.clearRect).toHaveBeenCalledTimes(16);
    expect(context.stroke).toHaveBeenCalledTimes(16 * 9);
    expect(gradient.addColorStop).toHaveBeenCalledTimes(3);
    lines.setState("paused");
    vi.advanceTimersByTime(1000);
    expect(vi.getTimerCount()).toBe(0);
    expect(context.clearRect).toHaveBeenCalledTimes(16);
    lines.dispose();
  });

  it("renders cached waves once and recolors a stationary history on theme change", () => {
    const { canvas, context, gradient } = makeCanvas();
    const lines = mountFloatingLines(canvas, true);
    lines.setState("running");
    lines.setState("running");
    vi.advanceTimersByTime(2000);
    expect(context.clearRect).toHaveBeenCalledTimes(1);
    root.dataset.theme = "night";
    notifyTheme();
    expect(context.clearRect).toHaveBeenCalledTimes(2);
    expect(gradient.addColorStop).toHaveBeenCalledTimes(6);
    lines.dispose();
    notifyTheme();
    expect(context.clearRect).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("runs full particles at thirty fps and economy particles at twenty-four fps without freezing", () => {
    const { canvas, context } = makeCanvas();
    const pattern = mountWorkbenchParticles(canvas, false);
    pattern.setState("running");
    expect(context.clearRect).toHaveBeenCalledTimes(1);
    frames.advance(1000);
    expect(context.clearRect).toHaveBeenCalledTimes(31);
    expect(context.arc).toHaveBeenCalledTimes(31 * 48);
    pattern.setState("economy");
    frames.advance(1000);
    expect(context.clearRect).toHaveBeenCalledTimes(55);
    expect(context.arc).toHaveBeenCalledTimes(31 * 48 + 24 * 24);
    expect(canvas.dataset).toMatchObject({ renderMode: "animated", frameBudget: "24" });
    expect(frames.pending.size).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    pattern.setState("paused");
    notifyTheme();
    expect(context.clearRect).toHaveBeenCalledTimes(56);
    pattern.dispose();
    expect(frames.pending.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps economy trails advancing on history and releases the shared frame on disposal", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.75);
    const { canvas, context } = makeCanvas();
    const pattern = mountWorkbenchParticles(canvas, true);
    pattern.setState("economy");
    expect(context.arc).toHaveBeenCalledTimes(48);
    expect(context.stroke).toHaveBeenCalledTimes(48);
    expect(context.lineTo).toHaveBeenCalledTimes(48);
    expect(context).toMatchObject({ fillStyle: "#e18632", lineWidth: 0.85 });
    frames.advance(1000);
    expect(context.arc).toHaveBeenCalledTimes(48 + 24 * 24);
    expect(frames.pending.size).toBe(1);
    pattern.setState("paused");
    root.dataset.theme = "night";
    notifyTheme();
    expect(context.clearRect).toHaveBeenCalledTimes(26);
    pattern.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(frames.pending.size).toBe(0);
  });

  it("uses visible but bounded particles rather than adding more work for larger surfaces", () => {
    expect(createFieldParticle(640, 384, () => 0)).toMatchObject({
      radius: 1,
      opacity: 0.48,
    });
    const particle = createFieldParticle(640, 384, () => 0.999);
    expect(particle.radius).toBeLessThan(2.4);
    expect(particle.opacity).toBeLessThan(0.88);
  });

  it.each([60, 120, 144])(
    "preserves twenty-four real paints per second on a %i Hz browser clock",
    (refreshRate) => {
      const { canvas, context } = makeCanvas();
      const pattern = mountWorkbenchParticles(canvas, false);
      pattern.setState("economy");
      frames.advance(1000, refreshRate);
      expect(context.clearRect).toHaveBeenCalledTimes(25);
      expect(readOrbitBackdropMetrics(canvas)).toMatchObject({
        framesPerSecond: 24,
        primitives: 24,
        detail: "standard",
      });
      pattern.dispose();
    },
  );

  it("normalizes particle movement by elapsed time rather than number of draws", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.75);
    const full = makeCanvas();
    const economy = makeCanvas();
    const fullPattern = mountWorkbenchParticles(full.canvas, false);
    const economyPattern = mountWorkbenchParticles(economy.canvas, false);
    fullPattern.setState("running");
    economyPattern.setState("economy");
    frames.advance(1000, 120);
    const fullPoint = full.context.arc.mock.calls.at(-48);
    const economyPoint = economy.context.arc.mock.calls.at(-24);
    expect(fullPoint).toBeDefined();
    expect(economyPoint).toBeDefined();
    expect(Number(fullPoint?.[0])).toBeCloseTo(Number(economyPoint?.[0]), 1);
    expect(Number(fullPoint?.[1])).toBeCloseTo(Number(economyPoint?.[1]), 1);
    expect(Number(fullPoint?.[0])).toBeCloseTo(72 + 0.175 * 8, 5);
    expect(Number(fullPoint?.[1])).toBeCloseTo(36 + 0.125 * 8, 5);
    expect(full.context.clearRect.mock.calls.length).toBeGreaterThan(
      economy.context.clearRect.mock.calls.length,
    );
    fullPattern.dispose();
    economyPattern.dispose();
  });

  it("does not move a paused particle population while recoloring or add a second browser frame", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.75);
    const { canvas, context } = makeCanvas();
    const pattern = mountWorkbenchParticles(canvas, false);
    pattern.setState("running");
    frames.advance(500);
    const requests = frames.requestAnimationFrame.mock.calls.length;
    root.dataset.theme = "night";
    notifyTheme();
    expect(frames.requestAnimationFrame).toHaveBeenCalledTimes(requests);
    expect(frames.pending.size).toBe(1);
    pattern.setState("paused");
    const points = context.arc.mock.calls.slice(-48);
    frames.advance(10_000);
    root.dataset.theme = "day";
    notifyTheme();
    expect(context.arc.mock.calls.slice(-48)).toEqual(points);
    expect(frames.pending.size).toBe(0);
    const paints = context.clearRect.mock.calls.length;
    pattern.dispose();
    notifyTheme();
    frames.advance(1000);
    expect(context.clearRect).toHaveBeenCalledTimes(paints);
  });

  it("records measured particle intervals and geometry independently of its configured target", () => {
    const { canvas } = makeCanvas();
    const pattern = mountWorkbenchParticles(canvas, false);
    pattern.setState("running");
    frames.advance(1000, 120);
    const metrics = readOrbitBackdropMetrics(canvas);
    expect(metrics.framesPerSecond).toBe(30);
    expect(metrics.lastFrameIntervalMs).toBeCloseTo(1000 / 30, 4);
    expect(metrics.meanFrameIntervalMs).toBeCloseTo(1000 / 30, 4);
    expect(metrics.lastDrawDurationMs).toBeGreaterThanOrEqual(0);
    expect(metrics.vertices).toBeGreaterThanOrEqual(metrics.primitives);
    expect(metrics.vertices).toBeLessThanOrEqual(metrics.primitives * 3);
    pattern.dispose();
  });

  it("coalesces pointer bursts and measures bounds only after initial input or resize", () => {
    const { canvas } = makeCanvas();
    const measure = vi.mocked(canvas.getBoundingClientRect);
    const pattern = mountWorkbenchParticles(canvas, false);
    pattern.setState("running");
    const point = () => {
      const event = Object.assign(new Event("pointermove"), {
        pointerType: "mouse",
        buttons: 0,
        clientX: 80,
        clientY: 30,
      });
      window.dispatchEvent(event);
    };
    for (let index = 0; index < 20; index++) point();
    expect(measure).not.toHaveBeenCalled();
    frames.advance(100);
    expect(measure).toHaveBeenCalledTimes(1);
    for (let index = 0; index < 20; index++) point();
    frames.advance(100);
    expect(measure).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("resize"));
    expect(measure).toHaveBeenCalledTimes(1);
    point();
    frames.advance(100);
    expect(measure).toHaveBeenCalledTimes(2);
    pattern.dispose();
    point();
    frames.advance(100);
    expect(measure).toHaveBeenCalledTimes(2);
  });

  it("keeps magnetic attraction consistent across browser refresh rates", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.75);
    const sample = (refreshRate: number) => {
      frames = createOrbitFrameHarness();
      Object.assign(window, {
        requestAnimationFrame: frames.requestAnimationFrame,
        cancelAnimationFrame: frames.cancelAnimationFrame,
      });
      const { canvas, context } = makeCanvas();
      const pattern = mountWorkbenchParticles(canvas, false);
      pattern.setState("running");
      window.dispatchEvent(
        Object.assign(new Event("pointermove"), {
          pointerType: "mouse",
          buttons: 0,
          clientX: 80,
          clientY: 30,
        }),
      );
      frames.advance(1000, refreshRate);
      const point = context.arc.mock.calls.at(-48);
      pattern.dispose();
      return point;
    };
    const standard = sample(60);
    const highRefresh = sample(144);
    expect(Number(standard?.[0])).toBeCloseTo(Number(highRefresh?.[0]), 5);
    expect(Number(standard?.[1])).toBeCloseTo(Number(highRefresh?.[1]), 5);
  });
});
