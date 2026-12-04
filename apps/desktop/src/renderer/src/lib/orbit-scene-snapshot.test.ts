import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOrbitSceneSnapshotCache } from "./orbit-scene-snapshot";

describe("Light Trails bounded static snapshots", () => {
  let theme: { theme: string };
  const makeCanvas = (width = 640, height = 360) => {
    const image = { width, height } as ImageData;
    const context = { getImageData: vi.fn(() => image), putImageData: vi.fn() };
    return {
      canvas: { width, height, getContext: () => context } as unknown as HTMLCanvasElement,
      context,
      image,
    };
  };

  beforeEach(() => {
    theme = { theme: "night" };
    vi.stubGlobal("document", { documentElement: { dataset: theme } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reuses frames by palette and replaces rather than accumulates same-palette snapshots", () => {
    const cache = createOrbitSceneSnapshotCache();
    const night = makeCanvas();
    const nextNight = makeCanvas();
    const day = makeCanvas();
    const target = makeCanvas();
    cache.save(night.canvas);
    cache.save(nextNight.canvas);
    theme.theme = "day";
    expect(cache.restore(target.canvas)).toBe(false);
    cache.save(day.canvas);
    expect(cache.restore(target.canvas)).toBe(true);
    expect(target.context.putImageData).toHaveBeenLastCalledWith(day.image, 0, 0);
    theme.theme = "night";
    expect(cache.restore(target.canvas)).toBe(true);
    expect(target.context.putImageData).toHaveBeenLastCalledWith(nextNight.image, 0, 0);
  });

  it("rejects over-budget and mismatched surfaces", () => {
    const cache = createOrbitSceneSnapshotCache();
    const oversized = makeCanvas(641, 360);
    cache.save(oversized.canvas);
    expect(oversized.context.getImageData).not.toHaveBeenCalled();
    const normal = makeCanvas();
    cache.save(normal.canvas);
    expect(cache.restore(makeCanvas(320, 180).canvas)).toBe(false);
  });

  it("degrades to no decoration when a context is lost", () => {
    const cache = createOrbitSceneSnapshotCache();
    const source = makeCanvas();
    cache.save(source.canvas);
    const target = makeCanvas();
    target.context.putImageData.mockImplementation(() => {
      throw new Error("Context lost");
    });
    expect(cache.restore(target.canvas)).toBe(false);
    source.context.getImageData.mockImplementation(() => {
      throw new Error("Context lost");
    });
    expect(() => cache.save(source.canvas)).not.toThrow();
  });
});
