import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ELECTRIC_LOGO_RASTER,
  electricArc,
  mountElectricLogo,
  traceElectricLogo,
} from "./electric-logo";

const flow = vi.hoisted(() => ({
  layer: undefined as HTMLElement | undefined,
  listener: undefined as (() => void) | undefined,
  dispose: vi.fn(),
}));
vi.mock("./orbit-flow-lifecycle", () => ({
  mountOrbitFlow: (layer: HTMLElement, listener: () => void) => {
    flow.layer = layer;
    flow.listener = listener;
    listener();
    return flow.dispose;
  },
}));

const pixels = (size = 20, opaque = false) => {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const filled = x >= 4 && y >= 4 && x < size - 4 && y < size - 4;
      data.set(
        [filled ? 255 : 0, filled ? 255 : 0, filled ? 255 : 0, opaque || filled ? 255 : 0],
        (y * size + x) * 4,
      );
    }
  return data;
};

describe("startup Electric Logo adaptation", () => {
  it("traces the local artwork alpha or opaque coverage and bounds contour samples", () => {
    for (const opaque of [false, true]) {
      const trace = traceElectricLogo(pixels(20, opaque), 20, 20);
      expect(trace?.edges.length).toBeGreaterThan(4);
      expect(trace?.edges.length).toBeLessThanOrEqual(384);
      expect(trace?.mask.some((value) => value > 0)).toBe(true);
      expect(
        trace?.edges.every(
          (point) => point.x >= 4 && point.x <= 16 && point.y >= 4 && point.y <= 16,
        ),
      ).toBe(true);
    }
    expect(traceElectricLogo(new Uint8ClampedArray(16), 2, 2)).toBeNull();
    expect(traceElectricLogo(pixels(20), 21, 20)).toBeNull();
    expect(traceElectricLogo(new Uint8ClampedArray(), ELECTRIC_LOGO_RASTER + 1, 2)).toBeNull();
  });

  it("keeps sparks on actual contour endpoints with deterministic bounded crackle", () => {
    const trace = traceElectricLogo(pixels(), 20, 20);
    expect(trace).not.toBeNull();
    if (!trace) return;
    const arcs = Array.from({ length: 20 }, (_, seed) => electricArc(trace, seed, 1));
    const arc = arcs.find((value) => value !== null);
    expect(arc).toHaveLength(13);
    expect(trace.edges).toContainEqual(arc?.[0]);
    expect(trace.edges).toContainEqual(arc?.at(-1));
    expect(arcs).toEqual(Array.from({ length: 20 }, (_, seed) => electricArc(trace, seed, 1)));
  });
});

describe("electric startup lifecycle", () => {
  let cleanup: (() => void) | undefined;
  let layer: { dataset: Record<string, string> };
  let root: { dataset: Record<string, string> };
  let frames: Map<number, FrameRequestCallback>;
  let sequence: number;
  const getContext = vi.fn();
  const created = vi.fn();
  const clear = vi.fn();
  const disconnect = vi.fn();
  beforeEach(() => {
    frames = new Map();
    sequence = 0;
    layer = { dataset: { flowState: "paused", flowPowerSource: "unknown" } };
    root = { dataset: {} };
    created.mockClear();
    clear.mockClear();
    disconnect.mockClear();
    flow.dispose.mockClear();
    getContext.mockReturnValue({ clearRect: clear });
    vi.stubGlobal("document", { documentElement: root });
    vi.stubGlobal(
      "Image",
      class {
        constructor() {
          created();
        }
      },
    );
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++sequence, callback);
      return sequence;
    });
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => frames.delete(handle));
    vi.stubGlobal(
      "MutationObserver",
      class {
        observe() {}
        disconnect = disconnect;
      },
    );
  });
  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
    vi.unstubAllGlobals();
  });
  const mount = () => {
    cleanup = mountElectricLogo(
      layer as unknown as HTMLElement,
      { getContext } as unknown as HTMLCanvasElement,
      "local-atom.png",
    );
  };
  const state = (mode: string, source: string) => {
    layer.dataset.flowState = mode;
    layer.dataset.flowPowerSource = source;
    flow.listener?.();
  };
  it("does not read or load an image while native power is unknown, battery or economy", () => {
    mount();
    state("running", "unknown");
    state("running", "battery");
    state("economy", "ac");
    expect(created).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);
    expect(layer.dataset.electricState).toBe("static");
  });
  it("defers work by two painted frames and cancels pending work on native pause", () => {
    mount();
    state("running", "ac");
    expect(frames.size).toBe(1);
    expect(created).not.toHaveBeenCalled();
    const first = [...frames.values()][0];
    frames.clear();
    first?.(10);
    expect(created).not.toHaveBeenCalled();
    expect(frames.size).toBe(1);
    state("paused", "ac");
    expect(frames.size).toBe(0);
    expect(created).not.toHaveBeenCalled();
  });
  it("cleans subscriptions once and ignores stale callbacks after startup completion", () => {
    mount();
    state("running", "ac");
    cleanup?.();
    cleanup?.();
    expect(frames.size).toBe(0);
    expect(flow.dispose).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
    state("running", "ac");
    expect(frames.size).toBe(0);
    expect(layer.dataset.electricState).toBe("unmounted");
  });
});
