import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMPOSER_EFFECT_DURATION,
  composerBorderPoint,
  composerGridLevel,
  composerRingNoise,
  mountOrbitComposerEffects,
} from "./orbit-composer-effects";

class Observer {
  static all: Observer[] = [];
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(readonly callback: () => void) {
    Observer.all.push(this);
  }
}
class VisibilityObserver {
  static all: VisibilityObserver[] = [];
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(readonly callback: (entries: unknown[]) => void) {
    VisibilityObserver.all.push(this);
  }
}
class MediaPreference extends EventTarget {
  constructor(public matches: boolean) {
    super();
  }
}

describe("bounded React Bits composer sampling", () => {
  it("preserves smooth radial activation and finite hold/fade", () => {
    expect(composerGridLevel(0, 0)).toBe(1);
    expect(composerGridLevel(62, 0)).toBeCloseTo(0.5);
    expect(composerGridLevel(125, 0)).toBe(0);
    expect(composerGridLevel(0, 160)).toBe(1);
    expect(composerGridLevel(0, 680)).toBe(0);
  });
  it("has periodic electric noise with no random global state", () => {
    expect(composerRingNoise(0.26, 0.8, 18, 3)).toBe(composerRingNoise(0.26, 0.8, 18, 3));
    expect(composerRingNoise(0.26, 0.8, 18, 3)).toBeCloseTo(composerRingNoise(18.26, 0.8, 18, 3));
    expect(composerRingNoise(0.26, 0.8, 18, 3)).not.toBe(composerRingNoise(0.26, 1.2, 18, 3));
  });
  it("keeps the rounded closed electric path inside the local raster", () => {
    for (const [width, height] of [
      [748, 180],
      [320, 440],
      [12, 12],
    ]) {
      for (let step = 0; step <= 128; step++) {
        const point = composerBorderPoint(width ?? 0, height ?? 0, step / 128);
        expect(point.x).toBeGreaterThanOrEqual(-0.00001);
        expect(point.x).toBeLessThanOrEqual((width ?? 0) + 0.00001);
        expect(point.y).toBeGreaterThanOrEqual(-0.00001);
        expect(point.y).toBeLessThanOrEqual((height ?? 0) + 0.00001);
        expect(Math.hypot(point.nx, point.ny)).toBeCloseTo(1);
      }
      expect(composerBorderPoint(width ?? 0, height ?? 0, 0)).toEqual(
        composerBorderPoint(width ?? 0, height ?? 0, 1),
      );
    }
  });
});

describe("Orbit composer independent effect lifecycle", () => {
  let composer: EventTarget & {
    getBoundingClientRect: ReturnType<typeof vi.fn>;
    closest: () => unknown;
  };
  let layer: { dataset: Record<string, string>; closest: () => typeof composer };
  let context: {
    clearRect: ReturnType<typeof vi.fn>;
    stroke: ReturnType<typeof vi.fn>;
    strokeRect: ReturnType<typeof vi.fn>;
    fillRect: ReturnType<typeof vi.fn>;
    beginPath: ReturnType<typeof vi.fn>;
    moveTo: ReturnType<typeof vi.fn>;
    lineTo: ReturnType<typeof vi.fn>;
    globalAlpha: number;
    strokeStyle: string;
    lineWidth: number;
    fillStyle: string;
  };
  let canvas: { width: number; height: number; getContext: () => typeof context };
  let page: EventTarget & {
    hidden: boolean;
    documentElement: { dataset: Record<string, string> };
  };
  let runtime: EventTarget;
  let reducedMotion: MediaPreference;
  let flatMaterial: MediaPreference;
  let fine: MediaPreference;
  let blockedAncestor: boolean;
  let acceptPower: (state: unknown) => void;
  let releasePower: ReturnType<typeof vi.fn>;
  let controller: ReturnType<typeof mountOrbitComposerEffects>;
  beforeEach(() => {
    vi.useFakeTimers();
    Observer.all = [];
    VisibilityObserver.all = [];
    blockedAncestor = false;
    reducedMotion = new MediaPreference(false);
    flatMaterial = new MediaPreference(false);
    fine = new MediaPreference(true);
    releasePower = vi.fn();
    composer = Object.assign(new EventTarget(), {
      getBoundingClientRect: vi.fn(() => ({ left: 12, top: 20, width: 748, height: 188 })),
      closest: () => (blockedAncestor ? composer : null),
    });
    layer = { dataset: {}, closest: () => composer };
    context = {
      clearRect: vi.fn(),
      stroke: vi.fn(),
      strokeRect: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      globalAlpha: 1,
      strokeStyle: "",
      lineWidth: 1,
      fillStyle: "",
    };
    canvas = { width: 0, height: 0, getContext: () => context };
    page = Object.assign(new EventTarget(), {
      hidden: false,
      documentElement: { dataset: { interfaceStyle: "orbit" } },
    });
    const initialPower = { revision: 1, allowed: true, backdropBudget: "full", powerSource: "ac" };
    runtime = Object.assign(new EventTarget(), {
      setTimeout,
      clearTimeout,
      matchMedia: (query: string) =>
        query.includes("pointer: fine")
          ? fine
          : query.includes("reduced-motion")
            ? reducedMotion
            : flatMaterial,
      mingshen: {
        getScenePowerState: async () => initialPower,
        onScenePowerState: (callback: (state: unknown) => void) => {
          acceptPower = callback;
          callback(initialPower);
          return releasePower;
        },
      },
    });
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", runtime);
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "#4ddbe8" }));
    vi.stubGlobal("MutationObserver", Observer);
    vi.stubGlobal("ResizeObserver", Observer);
    vi.stubGlobal("IntersectionObserver", VisibilityObserver);
    vi.stubGlobal("requestAnimationFrame", vi.fn());
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    controller = mountOrbitComposerEffects(
      layer as unknown as HTMLElement,
      canvas as unknown as HTMLCanvasElement,
    );
    VisibilityObserver.all[0]?.callback([
      { target: composer, isIntersecting: true, intersectionRatio: 1 },
    ]);
    controller.setEnabled(true);
  });
  afterEach(() => {
    controller.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const pointer = () =>
    composer.dispatchEvent(
      Object.assign(new Event("pointermove"), { clientX: 100, clientY: 100, pointerType: "mouse" }),
    );
  it("keeps a gentle border alive at four timer frames per second without idle RAF or layout", () => {
    expect(vi.getTimerCount()).toBe(1);
    expect(context.stroke).toHaveBeenCalledTimes(2);
    expect(layer.dataset.composerEffectState).toBe("static");
    expect(layer.dataset.composerEffectRestState).toBe("running");
    composer.getBoundingClientRect.mockClear();
    vi.advanceTimersByTime(1000);
    expect(Number(layer.dataset.composerEffectRestDraws)).toBe(5);
    expect(context.stroke).toHaveBeenCalledTimes(10);
    expect(context.strokeRect).not.toHaveBeenCalled();
    expect(composer.getBoundingClientRect).not.toHaveBeenCalled();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
  });
  it("keeps the pointer enhancement finite while the resting outline continues", () => {
    pointer();
    vi.advanceTimersByTime(100);
    expect(context.strokeRect).toHaveBeenCalled();
    expect(context.stroke).toHaveBeenCalled();
    expect(Number(layer.dataset.composerEffectDraws)).toBeLessThanOrEqual(3);
    vi.advanceTimersByTime(COMPOSER_EFFECT_DURATION - 100);
    expect(layer.dataset.composerEffectState).toBe("static");
    expect(vi.getTimerCount()).toBe(1);
    const pointerDraws = layer.dataset.composerEffectDraws;
    const restDraws = Number(layer.dataset.composerEffectRestDraws);
    vi.advanceTimersByTime(1000);
    expect(layer.dataset.composerEffectDraws).toBe(pointerDraws);
    expect(Number(layer.dataset.composerEffectRestDraws)).toBe(restDraws + 4);
    expect(requestAnimationFrame).not.toHaveBeenCalled();
  });
  it("does not stop or reset for editing, streaming or approval interaction events", () => {
    for (let step = 0; step < 20; step++) {
      for (const type of ["input", "keydown", "scroll", "pointerdown"]) {
        runtime.dispatchEvent(new Event(type));
        composer.dispatchEvent(new Event(type));
      }
      vi.advanceTimersByTime(100);
    }
    expect(Number(layer.dataset.composerEffectRestDraws)).toBe(9);
    expect(layer.dataset.composerEffectRestState).toBe("running");
    expect(vi.getTimerCount()).toBe(1);
    composer.dispatchEvent(new Event("focusin"));
    vi.advanceTimersByTime(100);
    expect(layer.dataset.composerEffectState).toBe("active");
  });
  it("uses the independent economy budget even when the host disallows 3D", () => {
    acceptPower({ revision: 2, allowed: false, backdropBudget: "economy", powerSource: "battery" });
    vi.advanceTimersByTime(1000);
    expect(layer.dataset.composerEffectRestState).toBe("economy");
    const restDraws = Number(layer.dataset.composerEffectRestDraws);
    vi.advanceTimersByTime(1000);
    expect(Number(layer.dataset.composerEffectRestDraws)).toBe(restDraws + 2);
    expect(layer.dataset.flowPowerSource).toBe("battery");
    pointer();
    vi.advanceTimersByTime(COMPOSER_EFFECT_DURATION);
    expect(Number(layer.dataset.composerEffectDraws)).toBeLessThanOrEqual(12);
    expect(layer.dataset.composerEffectState).toBe("static");
    expect(vi.getTimerCount()).toBe(1);
  });
  it("ignores invalid and stale host power snapshots", () => {
    acceptPower({ revision: 3, allowed: true, backdropBudget: "full", powerSource: "ac" });
    acceptPower({ revision: 2, allowed: false, backdropBudget: "off", powerSource: "battery" });
    acceptPower({ revision: 4, allowed: false, backdropBudget: "unbounded" });
    vi.advanceTimersByTime(500);
    expect(layer.dataset.composerEffectRestState).toBe("running");
    expect(layer.dataset.flowPowerSource).toBe("ac");
    expect(vi.getTimerCount()).toBe(1);
  });
  it("resumes the resting outline without reviving expired pointer pixels", () => {
    pointer();
    vi.advanceTimersByTime(100);
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(0);
    const pointerDraws = layer.dataset.composerEffectDraws;
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(layer.dataset.composerEffectState).toBe("static");
    expect(layer.dataset.composerEffectRestState).toBe("running");
    vi.advanceTimersByTime(1000);
    expect(layer.dataset.composerEffectDraws).toBe(pointerDraws);
    expect(vi.getTimerCount()).toBe(1);
  });
  it("coalesces pointer bursts and ignores touch or coarse-pointer feedback", () => {
    for (let step = 0; step < 100; step++) pointer();
    vi.advanceTimersByTime(100);
    expect(Number(layer.dataset.composerEffectDraws)).toBeLessThanOrEqual(3);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(COMPOSER_EFFECT_DURATION);
    const pointerDraws = layer.dataset.composerEffectDraws;
    composer.dispatchEvent(
      Object.assign(new Event("pointermove"), {
        clientX: 100,
        clientY: 100,
        pointerType: "touch",
      }),
    );
    fine.matches = false;
    pointer();
    vi.advanceTimersByTime(1000);
    expect(layer.dataset.composerEffectDraws).toBe(pointerDraws);
    expect(layer.dataset.composerEffectRestState).toBe("running");
  });
  it("pauses for pending and low battery, resumes on charge, and releases battery listeners", async () => {
    controller.dispose();
    const battery = Object.assign(new EventTarget(), { charging: false, level: 0.2 });
    const remove = vi.spyOn(battery, "removeEventListener");
    vi.stubGlobal("navigator", { getBattery: async () => battery });
    controller = mountOrbitComposerEffects(
      layer as unknown as HTMLElement,
      canvas as unknown as HTMLCanvasElement,
    );
    VisibilityObserver.all[1]?.callback([
      { target: composer, isIntersecting: true, intersectionRatio: 1 },
    ]);
    controller.setEnabled(true);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(layer.dataset.composerEffectRestState).toBe("paused");
    expect(vi.getTimerCount()).toBe(0);
    battery.charging = true;
    battery.dispatchEvent(new Event("chargingchange"));
    expect(layer.dataset.composerEffectRestState).toBe("running");
    expect(vi.getTimerCount()).toBe(1);
    controller.dispose();
    expect(remove.mock.calls.map(([name]) => name).sort()).toEqual([
      "chargingchange",
      "levelchange",
    ]);
    battery.dispatchEvent(new Event("levelchange"));
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each([
    "disabled",
    "hidden",
    "motion",
    "static",
    "power",
    "style",
    "page",
    "inert",
    "viewport",
    "reduced-motion",
    "flat-material",
  ])("cancels and clears immediately for %s", (gate) => {
    pointer();
    vi.advanceTimersByTime(32);
    expect(vi.getTimerCount()).toBe(1);
    if (gate === "disabled") controller.setEnabled(false);
    if (gate === "hidden") page.hidden = true;
    if (gate === "motion") page.documentElement.dataset.motion = "off";
    if (gate === "static") page.documentElement.dataset.orbitBackground = "static";
    if (gate === "power") acceptPower({ revision: 2, allowed: false, backdropBudget: "off" });
    if (gate === "style") page.documentElement.dataset.interfaceStyle = "simple";
    if (gate === "page") page.documentElement.dataset.pageVisible = "false";
    if (gate === "inert") blockedAncestor = true;
    if (gate === "viewport")
      VisibilityObserver.all[0]?.callback([
        { target: composer, isIntersecting: false, intersectionRatio: 0 },
      ]);
    if (gate === "reduced-motion") reducedMotion.matches = true;
    if (gate === "flat-material") flatMaterial.matches = true;
    Observer.all[0]?.callback();
    expect(vi.getTimerCount()).toBe(0);
    expect(layer.dataset.composerEffectState).toBe("static");
    expect(layer.dataset.composerEffectRestState).toBe("paused");
    const draws = context.stroke.mock.calls.length;
    pointer();
    vi.advanceTimersByTime(1000);
    expect(context.stroke).toHaveBeenCalledTimes(draws);
  });
  it("bounds huge draft rasters and disposes every scheduled callback", () => {
    composer.getBoundingClientRect.mockReturnValue({
      left: 0,
      top: 0,
      width: 100000,
      height: 100000,
    });
    Observer.all[1]?.callback();
    expect(canvas.width).toBe(1440);
    expect(canvas.height).toBe(640);
    pointer();
    controller.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);
    expect(releasePower).toHaveBeenCalledOnce();
    expect(Observer.all.every((item) => item.disconnect.mock.calls.length === 1)).toBe(true);
    expect(VisibilityObserver.all.every((item) => item.disconnect.mock.calls.length === 1)).toBe(
      true,
    );
    acceptPower({ revision: 10, allowed: true, backdropBudget: "full" });
    reducedMotion.dispatchEvent(new Event("change"));
    page.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(1000);
    expect(vi.getTimerCount()).toBe(0);
  });
});
