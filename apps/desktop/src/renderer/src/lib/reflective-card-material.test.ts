import { afterEach, describe, expect, it, vi } from "vitest";
import {
  installReflectiveEnvironment,
  REFLECTIVE_ENVIRONMENT_SIZE,
  reflectiveEnvironmentPixels,
  sampleReflectiveEnvironment,
} from "./reflective-card-material";

describe("source-adapted ReflectiveCard offline environment", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("retains the upstream diagonal key, top and side softboxes", () => {
    expect(sampleReflectiveEnvironment(-0.1, -0.16).key).toBeGreaterThan(0.4);
    expect(sampleReflectiveEnvironment(0, -0.6).top).toBeGreaterThan(0.8);
    expect(sampleReflectiveEnvironment(0.46, 0).side).toBeGreaterThan(0.5);
    const sample = sampleReflectiveEnvironment(0.1, 0.1);
    expect(sample.softbox).toBe(sample.key + sample.top * 0.8 + sample.side * 0.35);
  });

  it("retains room falloff and the diagonal negative reflection flag", () => {
    expect(sampleReflectiveEnvironment(-0.6, -0.6).room).toBeGreaterThan(
      sampleReflectiveEnvironment(-0.6, 0.6).room,
    );
    expect(sampleReflectiveEnvironment(0.24, -0.02).room).toBeLessThan(
      sampleReflectiveEnvironment(-0.5, -0.02).room,
    );
  });

  it("produces one deterministic bounded neutral raster without DOM or frame work", () => {
    const pixels = reflectiveEnvironmentPixels();
    expect(pixels).toHaveLength(96 * 64 * 4);
    expect(REFLECTIVE_ENVIRONMENT_SIZE).toEqual({ width: 96, height: 64 });
    expect(pixels).toEqual(reflectiveEnvironmentPixels());
    let maximumAlpha = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      expect(pixels[index]).toBe(pixels[index + 1]);
      expect(pixels[index]).toBe(pixels[index + 2]);
      maximumAlpha = Math.max(maximumAlpha, pixels[index + 3] ?? 0);
    }
    expect(maximumAlpha).toBeGreaterThan(30);
    expect(maximumAlpha).toBeLessThanOrEqual(77);
  });

  it("installs one shared raster and releases its source canvas and root property", () => {
    const setProperty = vi.fn();
    const removeProperty = vi.fn();
    const createImageData = vi.fn((width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4),
    }));
    const putImageData = vi.fn();
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ createImageData, putImageData })),
      toDataURL: vi.fn(() => "data:image/png;base64,fixture"),
    };
    const createElement = vi.fn(() => canvas);
    vi.stubGlobal("document", {
      documentElement: {
        dataset: { interfaceStyle: "orbit" },
        style: { setProperty, removeProperty },
      },
      createElement,
    });
    const dispose = installReflectiveEnvironment();
    expect(createElement).toHaveBeenCalledExactlyOnceWith("canvas");
    expect(createImageData).toHaveBeenCalledExactlyOnceWith(96, 64);
    expect(putImageData).toHaveBeenCalledTimes(1);
    expect(setProperty).toHaveBeenCalledExactlyOnceWith(
      "--om-reflective-environment",
      'url("data:image/png;base64,fixture")',
    );
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);
    dispose();
    expect(removeProperty).toHaveBeenCalledExactlyOnceWith("--om-reflective-environment");
  });

  it("does not allocate outside Orbit or when no Canvas2D context is available", () => {
    const createElement = vi.fn();
    const page = { documentElement: { dataset: { interfaceStyle: "simple" } }, createElement };
    vi.stubGlobal("document", page);
    expect(() => installReflectiveEnvironment()()).not.toThrow();
    expect(createElement).not.toHaveBeenCalled();
    page.documentElement.dataset.interfaceStyle = "orbit";
    createElement.mockReturnValue({ getContext: () => null });
    expect(() => installReflectiveEnvironment()()).not.toThrow();
  });
});
