import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountOrbitScene } from "./orbit-scene-lifecycle";
import { orbitSceneSnapshots } from "./orbit-scene-snapshot";

class TestDocument extends EventTarget {
  hidden = false;
  documentElement = { dataset: { theme: "night" } };
}

class TestMotion extends EventTarget {
  matches = false;
}

class TestBattery extends EventTarget {
  charging = false;
  level = 0.2;
}

class TestObserver {
  static callback: (() => void) | undefined;
  constructor(callback: () => void) {
    TestObserver.callback = callback;
  }
  observe() {}
  disconnect() {}
}

describe("Light Trails scene lifecycle", () => {
  let page: TestDocument;
  let motion: TestMotion;
  let flatMaterial: TestMotion;
  let surface: EventTarget;
  let canvas: HTMLCanvasElement;
  let clear: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    page = new TestDocument();
    motion = new TestMotion();
    flatMaterial = new TestMotion();
    surface = new EventTarget();
    clear = vi.fn();
    canvas = {
      width: 640,
      height: 360,
      dataset: {},
      getContext: () => ({ clearRect: clear }),
    } as unknown as HTMLCanvasElement;
    Object.assign(surface, {
      matchMedia: (query: string) => (query.includes("forced-colors") ? flatMaterial : motion),
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      mingshen: {
        getScenePowerState: async () => ({ revision: 0, allowed: true }),
        onScenePowerState: () => () => undefined,
      },
    });
    vi.stubGlobal("window", surface);
    vi.stubGlobal("document", page);
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("MutationObserver", TestObserver);
  });

  afterEach(() => {
    TestObserver.callback = undefined;
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("defers loading and tears down immediately on interaction or hiding", async () => {
    const stop = vi.fn();
    const startOrbitScene = vi.fn(() => stop);
    const load = vi.fn(async () => ({ startOrbitScene }));
    const unmount = mountOrbitScene(canvas, load);
    expect(load).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(650);
    expect(load).toHaveBeenCalledTimes(1);
    expect(canvas.dataset.orbitSceneState).toBe("rendering");
    surface.dispatchEvent(new Event("keydown"));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(650);
    expect(startOrbitScene).toHaveBeenCalledTimes(2);
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(stop).toHaveBeenCalledTimes(2);
    expect(canvas.dataset.orbitSceneState).toBe("paused");
    await vi.advanceTimersByTimeAsync(2000);
    expect(startOrbitScene).toHaveBeenCalledTimes(2);
    unmount();
  });

  it("never starts while reduced motion or a known low battery is active", async () => {
    const battery = new TestBattery();
    vi.stubGlobal("navigator", { getBattery: async () => battery });
    const stop = vi.fn();
    const startOrbitScene = vi.fn(() => stop);
    const unmount = mountOrbitScene(canvas, async () => ({ startOrbitScene }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(startOrbitScene).not.toHaveBeenCalled();
    battery.charging = true;
    battery.dispatchEvent(new Event("chargingchange"));
    motion.matches = true;
    motion.dispatchEvent(new Event("change"));
    await vi.advanceTimersByTimeAsync(2000);
    expect(startOrbitScene).not.toHaveBeenCalled();
    motion.matches = false;
    motion.dispatchEvent(new Event("change"));
    await vi.advanceTimersByTimeAsync(650);
    expect(startOrbitScene).toHaveBeenCalledTimes(1);
    battery.charging = false;
    battery.dispatchEvent(new Event("chargingchange"));
    expect(stop).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("keeps a flat material free of WebGL and avoids writes on scroll before rendering", async () => {
    flatMaterial.matches = true;
    const stop = vi.fn();
    const load = vi.fn(async () => ({ startOrbitScene: vi.fn(() => stop) }));
    const unmount = mountOrbitScene(canvas, load);
    await vi.advanceTimersByTimeAsync(2000);
    surface.dispatchEvent(new Event("scroll"));
    expect(load).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    flatMaterial.matches = false;
    flatMaterial.dispatchEvent(new Event("change"));
    await vi.advanceTimersByTimeAsync(400);
    surface.dispatchEvent(new Event("scroll"));
    await vi.advanceTimersByTimeAsync(400);
    expect(load).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(250);
    expect(load).toHaveBeenCalledTimes(1);
    flatMaterial.matches = true;
    flatMaterial.dispatchEvent(new Event("change"));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(canvas.dataset.orbitSceneState).toBe("paused");
    unmount();
  });

  it("ignores a renderer that resolves after the scene was unmounted", async () => {
    let resolve!: (value: { startOrbitScene: () => () => void }) => void;
    const startOrbitScene = vi.fn(() => vi.fn());
    const load = () =>
      new Promise<{ startOrbitScene: () => () => void }>((done) => (resolve = done));
    const unmount = mountOrbitScene(canvas, load);
    await vi.advanceTimersByTimeAsync(650);
    unmount();
    resolve({ startOrbitScene });
    await Promise.resolve();
    expect(startOrbitScene).not.toHaveBeenCalled();
  });

  it("keeps a finished snapshot without scheduling more rendering", async () => {
    let finish!: (rendered: boolean) => void;
    const startOrbitScene = vi.fn((_canvas, done: (rendered: boolean) => void) => {
      finish = done;
      return vi.fn();
    });
    const unmount = mountOrbitScene(canvas, async () => ({ startOrbitScene }));
    await vi.advanceTimersByTimeAsync(650);
    finish(true);
    expect(canvas.dataset.orbitSceneState).toBe("settled");
    surface.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(startOrbitScene).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("does not rewrite a finished frame for repeated power, visibility or motion gates", async () => {
    let publish!: (state: { revision: number; allowed: boolean }) => void;
    Object.assign(surface, {
      mingshen: {
        getScenePowerState: async () => ({ revision: 0, allowed: true }),
        onScenePowerState: (listener: typeof publish) => {
          publish = listener;
          return () => undefined;
        },
      },
    });
    let finish!: (rendered: boolean) => void;
    const startOrbitScene = vi.fn((_canvas, done: (rendered: boolean) => void) => {
      finish = done;
      return vi.fn();
    });
    const restore = vi.spyOn(orbitSceneSnapshots, "restore");
    const unmount = mountOrbitScene(canvas, async () => ({ startOrbitScene }));
    await vi.advanceTimersByTimeAsync(650);
    finish(true);
    clear.mockClear();
    restore.mockClear();
    publish({ revision: 1, allowed: false });
    publish({ revision: 2, allowed: false });
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    page.dispatchEvent(new Event("visibilitychange"));
    motion.matches = true;
    motion.dispatchEvent(new Event("change"));
    motion.dispatchEvent(new Event("change"));
    await vi.advanceTimersByTimeAsync(2200);
    expect(canvas.dataset.orbitSceneState).toBe("cached");
    expect(clear).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
    expect(startOrbitScene).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("ignores same-palette mutations but updates a genuinely changed palette", async () => {
    let finish!: (rendered: boolean) => void;
    const startOrbitScene = vi.fn((_canvas, done: (rendered: boolean) => void) => {
      finish = done;
      return vi.fn();
    });
    const restore = vi.spyOn(orbitSceneSnapshots, "restore");
    const unmount = mountOrbitScene(canvas, async () => ({ startOrbitScene }));
    await vi.advanceTimersByTimeAsync(650);
    finish(true);
    clear.mockClear();
    restore.mockClear();
    TestObserver.callback?.();
    TestObserver.callback?.();
    await vi.advanceTimersByTimeAsync(2200);
    expect(clear).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
    expect(startOrbitScene).toHaveBeenCalledTimes(1);
    page.documentElement.dataset.theme = "day";
    TestObserver.callback?.();
    expect(clear).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(650);
    expect(startOrbitScene).toHaveBeenCalledTimes(2);
    finish(true);
    unmount();
  });

  it("fails closed when the host power bridge is unavailable", async () => {
    Object.assign(surface, { mingshen: undefined });
    const startOrbitScene = vi.fn(() => vi.fn());
    const unmount = mountOrbitScene(canvas, async () => ({ startOrbitScene }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(startOrbitScene).not.toHaveBeenCalled();
    unmount();
  });

  it("stays free of scene work and power subscriptions while a conversation run is active", async () => {
    const load = vi.fn(async () => ({ startOrbitScene: vi.fn(() => vi.fn()) }));
    const powerQuery = vi.spyOn(window.mingshen, "getScenePowerState");
    const subscribe = vi.spyOn(window.mingshen, "onScenePowerState");
    const unmount = mountOrbitScene(canvas, load, { still: true, suspended: true });
    await vi.advanceTimersByTimeAsync(10000);
    expect(load).not.toHaveBeenCalled();
    expect(canvas.dataset.orbitSceneState).toBe("paused");
    unmount();
    expect(powerQuery).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("requests only one static frame for an idle history backdrop", async () => {
    const startOrbitScene = vi.fn(() => vi.fn());
    const unmount = mountOrbitScene(canvas, async () => ({ startOrbitScene }), { still: true });
    await vi.advanceTimersByTimeAsync(650);
    expect(startOrbitScene).toHaveBeenCalledWith(canvas, expect.any(Function), false);
    unmount();
  });

  it("stops when the host switches to battery and ignores an older query", async () => {
    let publish!: (state: { revision: number; allowed: boolean }) => void;
    let completeQuery!: (state: { revision: number; allowed: boolean }) => void;
    const unsubscribe = vi.fn();
    Object.assign(surface, {
      mingshen: {
        getScenePowerState: () =>
          new Promise((resolve) => {
            completeQuery = resolve;
          }),
        onScenePowerState: (listener: typeof publish) => {
          publish = listener;
          return unsubscribe;
        },
      },
    });
    const stop = vi.fn();
    const startOrbitScene = vi.fn(() => stop);
    const unmount = mountOrbitScene(canvas, async () => ({ startOrbitScene }));
    publish({ revision: 2, allowed: true });
    await vi.advanceTimersByTimeAsync(650);
    expect(startOrbitScene).toHaveBeenCalledTimes(1);
    publish({ revision: 3, allowed: false });
    expect(stop).toHaveBeenCalledTimes(1);
    completeQuery({ revision: 1, allowed: true });
    await vi.advanceTimersByTimeAsync(2000);
    expect(startOrbitScene).toHaveBeenCalledTimes(1);
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
