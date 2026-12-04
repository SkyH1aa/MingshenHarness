import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cubeLayout, cubeTilt, mountWorkbenchCubes } from "./workbench-cubes";

function fixture(history = false) {
  const surface = Object.assign(new EventTarget(), { dataset: {} as { simpleReading?: string } });
  const rect = { left: 80, top: 20, width: 920, height: 580 };
  const pattern = { setTransform: vi.fn() };
  const ctx = {
    drawImage: vi.fn(),
    clearRect: vi.fn(),
    createPattern: vi.fn(() => pattern),
    fillRect: vi.fn(),
  };
  const tile = {
    drawImage: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
  };
  const root = { dataset: { theme: "day" } };
  const createElement = vi.fn(() => ({ getContext: () => tile }));
  vi.stubGlobal("document", { documentElement: root, createElement });
  vi.stubGlobal("window", {
    devicePixelRatio: 2,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: vi.fn((callback: FrameRequestCallback) =>
      setTimeout(() => callback(performance.now()), 8),
    ),
    cancelAnimationFrame: clearTimeout,
  });
  const observers: (() => void)[] = [];
  class Observer {
    constructor(callback: () => void) {
      observers.push(callback);
    }
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("MutationObserver", Observer);
  const canvas = {
    getContext: () => ctx,
    getBoundingClientRect: () => rect,
    parentElement: { parentElement: surface },
  } as unknown as HTMLCanvasElement;
  const cubes = mountWorkbenchCubes(canvas, history);
  function point(x: number, y: number, type = "pointermove") {
    surface.dispatchEvent(
      Object.assign(new Event(type), {
        pointerType: "mouse",
        button: 0,
        clientX: x,
        clientY: y,
        buttons: 0,
      }),
    );
  }
  return {
    cubes,
    ctx,
    tile,
    pattern,
    createElement,
    rect,
    observers,
    point,
    root,
    canvas,
    surface,
  };
}

describe("Simple cube field", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps square 62 CSS pixel cells on native, large and narrow surfaces", () => {
    for (const [width, height] of [
      [1119, 853],
      [430, 820],
      [9000, 5000],
      [2600, 75],
    ] as const) {
      const { pitch, columns, rows } = cubeLayout(width, height);
      expect(pitch).toBe(62);
      expect(columns * pitch).toBeGreaterThanOrEqual(width);
      expect(rows * pitch).toBeGreaterThanOrEqual(height);
      expect((columns - 1) * pitch).toBeLessThan(width);
      expect((rows - 1) * pitch).toBeLessThan(height);
    }
    expect(cubeTilt(0, 0, 0, 0)).toBe(1);
    expect(cubeTilt(1, 1, 0, 0)).toBeGreaterThan(0);
    expect(cubeTilt(5, 0, 0, 0)).toBe(0);
  });

  it("animates indefinitely on AC, reuses projected tiles and stops work on suspension", () => {
    const { cubes, ctx, createElement, root, observers } = fixture();
    cubes.setState("economy", "ac");
    expect(createElement).toHaveBeenCalledTimes(2);
    ctx.drawImage.mockClear();
    vi.advanceTimersByTime(3500);
    expect(ctx.drawImage).toHaveBeenCalled();
    expect(createElement).toHaveBeenCalledTimes(2);
    root.dataset.theme = "night";
    observers[1]?.();
    vi.advanceTimersByTime(170);
    expect(createElement).toHaveBeenCalledTimes(4);
    expect(cubes.getMetrics().basePaints).toBe(2);
    cubes.setState("paused", "ac");
    ctx.drawImage.mockClear();
    vi.advanceTimersByTime(60_000);
    expect(ctx.drawImage).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    cubes.dispose();
  });

  it("advances history geometry without pointer input and tears down its drawing timer", () => {
    const { cubes, ctx, point } = fixture(true);
    cubes.setState("running", "ac");
    ctx.drawImage.mockClear();
    vi.advanceTimersByTime(5500);
    expect(ctx.drawImage).toHaveBeenCalled();
    expect(ctx.drawImage.mock.calls.some((args) => args[1] > 0)).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    ctx.drawImage.mockClear();
    point(-1, -1);
    expect(ctx.drawImage).not.toHaveBeenCalled();
    point(100, 45);
    vi.advanceTimersByTime(50);
    expect(ctx.drawImage).toHaveBeenCalled();
    vi.advanceTimersByTime(3000);
    expect(vi.getTimerCount()).toBe(1);
    cubes.setState("economy", "battery");
    ctx.drawImage.mockClear();
    point(400, 300);
    vi.advanceTimersByTime(5000);
    expect(ctx.drawImage).toHaveBeenCalled();
    cubes.dispose();
    ctx.drawImage.mockClear();
    point(300, 400);
    vi.advanceTimersByTime(5000);
    expect(ctx.drawImage).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps both reading gutters moving with the pointer on the paper through completion", () => {
    const { cubes, canvas, surface, rect, ctx, createElement, point } = fixture();
    cubes.setState("running", "ac");
    const { pitch, columns } = cubeLayout(rect.width, rect.height);
    surface.dataset.simpleReading = "true";
    point(rect.left + rect.width / 2, rect.top + rect.height / 2);
    vi.advanceTimersByTime(120);
    ctx.drawImage.mockClear();
    vi.advanceTimersByTime(800);
    const changes = ctx.drawImage.mock.calls.map((call) => call[5]);
    expect(changes).toContain(0);
    expect(changes).toContain(Math.round((columns - 1) * pitch * (canvas.width / rect.width)));
    const during = cubes.getMetrics().changedFrames;
    surface.dataset.simpleReading = "true";
    ctx.drawImage.mockClear();
    vi.advanceTimersByTime(120);
    expect(cubes.getMetrics().changedFrames).toBeGreaterThan(during);
    expect(surface.dataset.simpleReading).toBe("true");
    expect(ctx.drawImage.mock.calls.some((args) => args[5] === 0)).toBe(true);
    expect(createElement).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
    cubes.dispose();
  });

  it.each([
    ["running", "ac", 60],
    ["economy", "ac", 30],
    ["running", "battery", 30],
    ["running", "unknown", 30],
    ["economy", "battery", 30],
  ] as const)(
    "caps painted frames and coalesces pointer events on a fast display under %s",
    (budget, source, cap) => {
      const { cubes, ctx, point } = fixture();
      const timestamps = new Set<number>();
      ctx.drawImage.mockImplementation(() => timestamps.add(performance.now()));
      cubes.setState(budget, source);
      timestamps.clear();
      for (let time = 0; time < 1000; time += 5) {
        point(100 + time * 0.7, 120);
        vi.advanceTimersByTime(5);
      }
      expect(timestamps.size).toBeGreaterThan(cap - 4);
      expect(timestamps.size).toBeLessThanOrEqual(cap + 1);
      expect(cubes.getMetrics().targetRate).toBe(cap);
      expect(vi.getTimerCount()).toBe(1);
      cubes.dispose();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("advances economy geometry by actual elapsed time rather than clamped frame steps", () => {
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const { cubes, ctx, rect } = fixture(true);
    const { columns, rows, pitch } = cubeLayout(rect.width, rect.height);
    const latest = new Map<string, number>();
    ctx.drawImage.mockImplementation((...args: number[]) => {
      if (typeof args[1] === "number") latest.set(`${args[5]},${args[6]}`, args[1] / 96);
    });
    cubes.setState("economy", "unknown");
    clock = 1000;
    vi.advanceTimersByTime(167);
    const x = (0.5 + 0.41 * Math.sin(0.57 - 1.1)) * (columns - 1);
    const y = (0.5 + 0.38 * Math.sin(0.87 + 0.8)) * (rows - 1);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const key = `${Math.round(col * pitch * 1.5)},${Math.round(row * pitch * 1.5)}`;
        expect(latest.get(key) ?? 0).toBe(Math.round(47 * cubeTilt(col, row, x, y)));
      }
    }
    expect(cubes.getMetrics().lastElapsedMs).toBe(1000);
    cubes.dispose();
  });

  it("coalesces resize and theme receipts without bypassing the painting budget", () => {
    const { cubes, ctx, observers, root } = fixture(true);
    cubes.setState("running", "ac");
    ctx.drawImage.mockClear();
    root.dataset.theme = "night";
    for (let i = 0; i < 100; i++) {
      observers[0]?.();
    }
    expect(ctx.drawImage).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(50);
    expect(ctx.drawImage).toHaveBeenCalled();
    cubes.dispose();
    observers[0]?.();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reduces the animated cell budget without changing geometry and shares one display clock", () => {
    const { cubes, canvas } = fixture(true);
    const other = mountWorkbenchCubes(canvas, true);
    cubes.setState("running", "ac");
    const full = cubes.getMetrics();
    other.setState("economy", "battery");
    expect(other.getMetrics().cells).toBe(full.cells);
    expect(other.getMetrics().pitch).toBe(full.pitch);
    expect(other.getMetrics().animationCellLimit).toBe(14 * 10);
    expect(other.getMetrics().animationCellLimit).toBeLessThan(full.animationCellLimit);
    expect(other.getMetrics().reducedDetail).toBe(true);
    expect(other.getMetrics().reducedGeometry).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(cubes.getMetrics().paintedFrames).toBeGreaterThan(56);
    expect(other.getMetrics().paintedFrames).toBeGreaterThan(26);
    cubes.dispose();
    expect(vi.getTimerCount()).toBe(1);
    other.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("exposes read-only on-demand diagnostics and drops the canvas closure on disposal", () => {
    const { cubes, canvas } = fixture(true);
    const property = Object.getOwnPropertyDescriptor(canvas, "__mingshenCubesMetrics");
    expect(property?.value).toBe(cubes.getMetrics);
    expect(property?.writable).toBe(false);
    expect(property?.configurable).toBe(true);
    cubes.setState("running", "ac");
    vi.advanceTimersByTime(1000);
    expect(cubes.getMetrics().paintedFrames).toBeGreaterThan(56);
    cubes.dispose();
    expect(Object.hasOwn(canvas, "__mingshenCubesMetrics")).toBe(false);
    expect(cubes.getMetrics().disposed).toBe(true);
  });

  it("reduces animated detail under pressure while preserving pitch, raster and cadence", () => {
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const { cubes } = fixture(true);
    cubes.setState("running", "ac");
    const full = cubes.getMetrics();
    for (let frame = 0; frame < 3; frame++) {
      clock += 100;
      vi.advanceTimersByTime(8);
    }
    expect(cubes.getMetrics().reducedDetail).toBe(true);
    expect(cubes.getMetrics().reducedGeometry).toBe(false);
    expect(cubes.getMetrics().animationCellLimit).toBe(14 * 10);
    expect(cubes.getMetrics().cells).toBe(full.cells);
    expect(cubes.getMetrics().pitch).toBe(62);
    expect(cubes.getMetrics().rasterWidth).toBe(full.rasterWidth);
    expect(cubes.getMetrics().rasterHeight).toBe(full.rasterHeight);
    expect(cubes.getMetrics().basePaints).toBe(1);
    expect(cubes.getMetrics().targetRate).toBe(60);
    expect(cubes.getMetrics().lastElapsedMs).toBe(100);
    cubes.dispose();
  });

  it("keeps the same small field across power changes, suspension and native-window resize", () => {
    const { cubes, canvas, ctx, rect, observers, point, pattern } = fixture();
    const layout = () => ({
      pitch: cubes.getMetrics().pitch,
      columns: cubes.getMetrics().columns,
      rows: cubes.getMetrics().rows,
      rasterWidth: canvas.width,
      rasterHeight: canvas.height,
    });
    cubes.setState("economy", "unknown");
    const initial = layout();
    for (const [state, source] of [
      ["running", "ac"],
      ["economy", "battery"],
      ["economy", "ac"],
      ["running", "unknown"],
      ["paused", "ac"],
      ["running", "ac"],
    ] as const) {
      cubes.setState(state, source);
      vi.advanceTimersByTime(60);
      expect(layout()).toEqual(initial);
    }
    expect(cubes.getMetrics().basePaints).toBe(1);
    expect(ctx.fillRect).toHaveBeenCalledTimes(1);
    rect.width = 1119;
    rect.height = 853;
    observers[0]?.();
    expect(cubes.getMetrics().pitch).toBe(62);
    expect(cubes.getMetrics().columns).toBe(19);
    expect(cubes.getMetrics().rows).toBe(14);
    vi.advanceTimersByTime(50);
    expect(cubes.getMetrics().basePaints).toBe(2);
    const { rasterScale, rasterScaleY } = cubes.getMetrics();
    expect(pattern.setTransform).toHaveBeenLastCalledWith({
      a: (62 * rasterScale) / 96,
      d: (62 * rasterScaleY) / 96,
    });
    point(rect.left + 6.5 * 62, rect.top + 3.5 * 62);
    vi.advanceTimersByTime(350);
    expect(
      ctx.drawImage.mock.calls.some(
        (args) => args[1] === 47 * 96 && args[5] === 6 * 62 * rasterScale,
      ),
    ).toBe(true);
    cubes.dispose();
  });

  it("bounds repaint and candidate work on a huge field without enlarging or dropping the base", () => {
    const { cubes, canvas, ctx, rect, observers, point, surface } = fixture();
    rect.width = 9000;
    rect.height = 5000;
    cubes.setState("running", "ac");
    expect(cubes.getMetrics().cells).toBe(146 * 81);
    expect(cubes.getMetrics().pitch).toBe(62);
    expect(ctx.fillRect).toHaveBeenCalledOnce();
    expect(ctx.fillRect).toHaveBeenLastCalledWith(0, 0, canvas.width, canvas.height);
    expect(cubes.getMetrics().rasterWidth).toBeLessThanOrEqual(1440);
    expect(cubes.getMetrics().rasterHeight).toBeLessThanOrEqual(960);
    surface.dataset.simpleReading = "true";
    for (const [source, state] of [
      ["ac", "running"],
      ["battery", "economy"],
    ] as const) {
      cubes.setState(state, source);
      for (let time = 0; time < 1000; time += 25) {
        point(rect.left + 4500 + time * 4, rect.top + 2500, "pointerup");
        vi.advanceTimersByTime(25);
      }
      vi.advanceTimersByTime(850);
      expect(cubes.getMetrics().animatedCells).toBeLessThanOrEqual(
        cubes.getMetrics().animationCellLimit,
      );
      expect(cubes.getMetrics().maxTilesPerFrame).toBeLessThanOrEqual(2 * 19 * 14);
      expect(cubes.getMetrics().maxCandidateCells).toBeLessThanOrEqual(19 * 19 + 3 * 8 * 8);
    }
    expect(ctx.fillRect).toHaveBeenCalledOnce();
    expect(cubes.getMetrics().basePaints).toBe(1);
    observers[0]?.();
    expect(cubes.getMetrics().pitch).toBe(62);
    cubes.dispose();
  });

  it("paints the initial static field and keeps its pitch during paused resize without a clock", () => {
    const { cubes, canvas, ctx, rect, observers } = fixture();
    cubes.setState("paused", "unknown");
    expect(cubes.getMetrics().basePaints).toBe(1);
    expect(cubes.getMetrics().pitch).toBe(62);
    expect(cubes.getMetrics().targetRate).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    const initialActiveTime = cubes.getMetrics().activeTimeMs;
    rect.width = 1119;
    rect.height = 853;
    observers[0]?.();
    expect(cubes.getMetrics().basePaints).toBe(2);
    expect(cubes.getMetrics().columns).toBe(19);
    expect(cubes.getMetrics().rows).toBe(14);
    expect(ctx.fillRect).toHaveBeenLastCalledWith(0, 0, canvas.width, canvas.height);
    expect(cubes.getMetrics().activeTimeMs).toBe(initialActiveTime);
    ctx.drawImage.mockClear();
    vi.advanceTimersByTime(60_000);
    observers[0]?.();
    expect(ctx.drawImage).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    cubes.dispose();
  });

  it("paints a click wave beyond the settled hover radius before the idle pause interval", () => {
    const { cubes, ctx, point, rect } = fixture();
    const { pitch } = cubeLayout(rect.width, rect.height);
    const x = rect.left + 6.5 * pitch;
    const y = rect.top + 3.5 * pitch;
    cubes.setState("running", "ac");
    point(x, y);
    vi.advanceTimersByTime(350);
    ctx.drawImage.mockClear();
    point(x, y, "pointerup");
    vi.advanceTimersByTime(550);
    expect(
      ctx.drawImage.mock.calls.some(
        (args) => args[1] > 0 && args[5] === Math.round(11 * pitch * 1.5),
      ),
    ).toBe(true);
    cubes.dispose();
  });
});
