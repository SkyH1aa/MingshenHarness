import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createActionGlassMap, mountActionGlass } from "./orbit-action-glass";

describe("bounded action refraction map", () => {
  it("keeps the label center neutral and bends opposite edges in opposite directions", () => {
    const map = createActionGlassMap(240, 108, 8);
    expect(map).not.toBeNull();
    if (!map) return;
    const pixel = (x: number, y: number) =>
      Array.from(map.pixels.slice((y * map.width + x) * 4, (y * map.width + x) * 4 + 4));
    expect(pixel(120, 54)).toEqual([128, 128, 0, 255]);
    const left = pixel(1, 54);
    const right = pixel(238, 54);
    expect(left[0]).toBeGreaterThan(128);
    expect(right[0]).toBeLessThan(128);
    expect(left[1]).toBe(128);
    expect(right[1]).toBe(128);
    expect(map.bezel).toBeLessThanOrEqual(10);
    expect(map.scale).toBeGreaterThan(0);
    expect(map.scale).toBeLessThanOrEqual(24);
  });

  it("caps map allocation even for very large geometry", () => {
    const map = createActionGlassMap(4096, 1536, 64);
    expect(map?.width).toBe(512);
    expect(map?.height).toBe(192);
    expect(map?.pixels.byteLength).toBe(512 * 192 * 4);
    for (const [width, height, radius] of [
      [NaN, 108, 8],
      [240, Infinity, 8],
      [15, 108, 8],
      [240, 108, 1],
      [1e308, 108, 8],
    ] as const) {
      expect(createActionGlassMap(width, height, radius)).toBeNull();
    }
  });
});

class TestMedia extends EventTarget {
  matches = false;
}
class TestMutation {
  static all: TestMutation[] = [];
  targets = new Set<unknown>();
  constructor(readonly callback: () => void) {
    TestMutation.all.push(this);
  }
  observe(target: unknown) {
    this.targets.add(target);
  }
  disconnect() {
    this.targets.clear();
  }
  static deliver(target: unknown) {
    for (const observer of TestMutation.all) if (observer.targets.has(target)) observer.callback();
  }
}
class TestResize {
  static current: TestResize;
  constructor(readonly callback: () => void) {
    TestResize.current = this;
  }
  observe() {}
  disconnect = vi.fn();
}
class TestIntersection {
  static current: TestIntersection;
  constructor(readonly callback: (entries: { isIntersecting: boolean }[]) => void) {
    TestIntersection.current = this;
  }
  observe() {}
  disconnect = vi.fn();
}

describe("action refraction lifecycle", () => {
  let root: { dataset: Record<string, string> };
  let page: EventTarget & { hidden: boolean };
  let media: TestMedia;
  let button: {
    parentElement: typeof root;
    getBoundingClientRect: () => { width: number; height: number };
    matches: () => boolean;
    closest: () => object | null;
  };
  let effects: {
    dataset: Record<string, string>;
    isConnected: boolean;
    closest: () => typeof button;
    querySelector: (selector: string) => unknown;
    querySelectorAll: () => typeof channels;
  };
  let lens: { dataset: Record<string, string> };
  let image: { setAttribute: ReturnType<typeof vi.fn>; removeAttribute: ReturnType<typeof vi.fn> };
  let channels: { setAttribute: ReturnType<typeof vi.fn> }[];
  let power: (state: unknown) => void;
  let disabled: boolean;
  let running: boolean;
  let canvasReads: ReturnType<typeof vi.fn>;
  let unsubscribe: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    TestMutation.all = [];
    root = { dataset: { interfaceStyle: "orbit" } };
    page = Object.assign(new EventTarget(), { hidden: false, documentElement: root });
    media = new TestMedia();
    disabled = false;
    running = false;
    button = {
      parentElement: root,
      getBoundingClientRect: () => ({ width: 240, height: 108 }),
      matches: () => disabled,
      closest: () => (running ? {} : null),
    };
    lens = { dataset: {} };
    image = { setAttribute: vi.fn(), removeAttribute: vi.fn() };
    channels = [0, 1, 2].map(() => ({ setAttribute: vi.fn() }));
    effects = {
      dataset: {},
      isConnected: true,
      closest: () => button,
      querySelector: (selector) => (selector === "feImage" ? image : lens),
      querySelectorAll: () => channels,
    };
    canvasReads = vi.fn(() => ({
      getContext: () => ({
        createImageData: (width: number, height: number) => ({
          data: new Uint8ClampedArray(width * height * 4),
        }),
        putImageData: vi.fn(),
      }),
      toDataURL: () => "data:image/png;base64,test-map",
    }));
    Object.assign(page, { createElement: canvasReads });
    unsubscribe = vi.fn();
    vi.stubGlobal("MutationObserver", TestMutation);
    vi.stubGlobal("ResizeObserver", TestResize);
    vi.stubGlobal("IntersectionObserver", TestIntersection);
    vi.stubGlobal("navigator", { userAgent: "Chrome/140.0 Electron/45.0" });
    vi.stubGlobal("CSS", { supports: () => true });
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", {
      matchMedia: () => media,
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      getComputedStyle: () => ({ borderTopLeftRadius: "8px" }),
      mingshen: {
        onScenePowerState: (callback: typeof power) => {
          power = callback;
          return unsubscribe;
        },
        getScenePowerState: () =>
          Promise.resolve({ revision: 0, allowed: true, backdropBudget: "full" }),
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const mount = async () => {
    const dispose = mountActionGlass(effects as unknown as HTMLElement);
    TestIntersection.current.callback([{ isIntersecting: true }]);
    await Promise.resolve();
    return dispose;
  };

  it("defers allocation until visible and allowed, reuses geometry, and never starts a frame loop", async () => {
    const dispose = await mount();
    expect(canvasReads).not.toHaveBeenCalled();
    vi.advanceTimersByTime(64);
    expect(canvasReads).toHaveBeenCalledTimes(1);
    expect(lens.dataset.glassReady).toBe("true");
    expect(channels[1]?.setAttribute).toHaveBeenCalledWith("scale", expect.any(String));
    TestResize.current.callback();
    vi.advanceTimersByTime(64);
    expect(canvasReads).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60000);
    expect(canvasReads).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    dispose();
    expect(image.removeAttribute).toHaveBeenCalledWith("href");
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(TestResize.current.disconnect).toHaveBeenCalledOnce();
    expect(TestIntersection.current.disconnect).toHaveBeenCalledOnce();
  });

  it.each(["static", "disabled", "running", "flat", "hidden", "power"])(
    "cancels pending work immediately for %s and restores only when allowed",
    async (gate) => {
      const dispose = await mount();
      if (gate === "static") root.dataset.orbitBackground = "static";
      if (gate === "disabled") disabled = true;
      if (gate === "running") running = true;
      if (gate === "flat") media.matches = true;
      if (gate === "hidden") page.hidden = true;
      if (gate === "power") power({ revision: 1, allowed: false, backdropBudget: "off" });
      TestMutation.deliver(root);
      expect(effects.dataset.effectsAllowed).toBeUndefined();
      vi.advanceTimersByTime(1000);
      expect(canvasReads).not.toHaveBeenCalled();
      delete root.dataset.orbitBackground;
      disabled = false;
      running = false;
      media.matches = false;
      page.hidden = false;
      if (gate === "power") {
        power({ revision: 0, allowed: true, backdropBudget: "full" });
        expect(effects.dataset.effectsAllowed).toBeUndefined();
        power({ revision: 2, allowed: true, backdropBudget: "economy" });
      }
      TestMutation.deliver(root);
      vi.advanceTimersByTime(64);
      expect(canvasReads).toHaveBeenCalledTimes(1);
      dispose();
      expect(lens.dataset.glassReady).toBeUndefined();
    },
  );

  it("ignores late resize, visibility and power callbacks after disposal", async () => {
    const dispose = await mount();
    dispose();
    power({ revision: 2, allowed: true });
    TestResize.current.callback();
    TestIntersection.current.callback([{ isIntersecting: true }]);
    vi.advanceTimersByTime(5000);
    expect(canvasReads).not.toHaveBeenCalled();
    expect(effects.dataset.effectsAllowed).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
