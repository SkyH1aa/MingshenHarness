import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { mountOrbitFlow } from "./orbit-flow-lifecycle";

class TestDocument extends EventTarget {
  hidden = false;
}

class TestMedia extends EventTarget {
  matches = false;
}

class TestBattery extends EventTarget {
  charging = false;
  level = 0.8;
}

class TestIntersectionObserver {
  static current: TestIntersectionObserver;
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(private readonly callback: IntersectionObserverCallback) {
    TestIntersectionObserver.current = this;
  }
  deliver(target: HTMLElement, isIntersecting: boolean, intersectionRatio = 1) {
    this.deliverBatch([{ target, isIntersecting, intersectionRatio }]);
  }
  deliverBatch(entries: Partial<IntersectionObserverEntry>[]) {
    this.callback(entries as IntersectionObserverEntry[], this as unknown as IntersectionObserver);
  }
}

describe("Light Trails CSS flow lifecycle", () => {
  let page: TestDocument;
  let motion: TestMedia;
  let flatMaterial: TestMedia;
  let surface: EventTarget;
  let element: HTMLElement;
  let writes: Mock<(property: string, value: string) => void>;
  let publish: (state: unknown) => void;
  let unsubscribe: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    page = new TestDocument();
    motion = new TestMedia();
    flatMaterial = new TestMedia();
    surface = new EventTarget();
    writes = vi.fn();
    unsubscribe = vi.fn();
    element = {
      dataset: new Proxy<Record<string, string>>(
        {},
        {
          set(target, property: string, value: string) {
            writes(property, value);
            target[property] = value;
            return true;
          },
        },
      ),
    } as unknown as HTMLElement;
    Object.assign(surface, {
      matchMedia: (query: string) => (query.includes("forced-colors") ? flatMaterial : motion),
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      mingshen: {
        getScenePowerState: async () => ({ revision: 0, allowed: true, backdropBudget: "full" }),
        onScenePowerState: (listener: typeof publish) => {
          publish = listener;
          return unsubscribe;
        },
      },
    });
    vi.stubGlobal("window", surface);
    vi.stubGlobal("document", page);
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("IntersectionObserver", TestIntersectionObserver);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const enterViewport = () => TestIntersectionObserver.current.deliver(element, true);

  it("notifies renderers only on effective changes and stops them on disposal", async () => {
    element.dataset.flowState = "paused";
    const render = vi.fn();
    const unmount = mountOrbitFlow(element, render);
    enterViewport();
    await vi.advanceTimersByTimeAsync(0);
    publish({ revision: 1, allowed: true, backdropBudget: "full" });
    publish({ revision: 2, allowed: false, backdropBudget: "economy" });
    unmount();
    publish({ revision: 3, allowed: true });
    expect(render.mock.calls).toEqual([
      ["paused", "unknown"],
      ["running", "unknown"],
      ["economy", "unknown"],
      ["paused", "unknown"],
    ]);
  });

  it("keeps the Windows AC 22 percent cap and charging 80 percent receipt visible as timer-free economy", async () => {
    const nativeReceipt = {
      revision: 2,
      allowed: false,
      backdropBudget: "economy",
      powerSource: "ac",
    } as const;
    const battery = new TestBattery();
    battery.charging = true;
    battery.level = 0.8;
    vi.stubGlobal("navigator", { getBattery: async () => battery });
    vi.spyOn(window.mingshen, "getScenePowerState").mockResolvedValue(nativeReceipt);
    const subscribe = vi.spyOn(window.mingshen, "onScenePowerState");
    const render = vi.fn();
    const unmount = mountOrbitFlow(element, render);
    enterViewport();
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.flowState).toBe("economy");
    expect(element.dataset.flowPowerSource).toBe("ac");
    expect(render).toHaveBeenLastCalledWith("economy", "ac");
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("notifies a source-only economy change and ignores stale receipts without new timers", async () => {
    const render = vi.fn();
    const unmount = mountOrbitFlow(element, render);
    enterViewport();
    await vi.advanceTimersByTimeAsync(0);
    publish({ revision: 1, allowed: false, backdropBudget: "economy", powerSource: "ac" });
    render.mockClear();
    writes.mockClear();
    publish({ revision: 2, allowed: false, backdropBudget: "economy", powerSource: "battery" });
    expect(render.mock.calls).toEqual([["economy", "battery"]]);
    expect(writes.mock.calls).toEqual([["flowPowerSource", "battery"]]);
    publish({ revision: 3, allowed: false, backdropBudget: "economy", powerSource: "ac" });
    expect(render).toHaveBeenLastCalledWith("economy", "ac");
    publish({ revision: 2, allowed: false, backdropBudget: "economy", powerSource: "battery" });
    expect(element.dataset.flowPowerSource).toBe("ac");
    expect(render).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });

  it("uses host budgets without reopening the existing 3D gate and accepts legacy messages", async () => {
    const unmount = mountOrbitFlow(element);
    expect(element.dataset.flowState).toBe("paused");
    enterViewport();
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.flowState).toBe("running");
    publish({ revision: 1, allowed: false, backdropBudget: "economy" });
    expect(element.dataset.flowState).toBe("economy");
    publish({ revision: 2, allowed: false, backdropBudget: "off" });
    expect(element.dataset.flowState).toBe("paused");
    publish({ revision: 3, allowed: true });
    expect(element.dataset.flowState).toBe("running");
    publish({ revision: 4, allowed: false });
    expect(element.dataset.flowState).toBe("paused");
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });

  it("fails closed without power telemetry and ignores malformed or out-of-order receipts", async () => {
    Object.assign(surface, { mingshen: undefined });
    const unmountMissing = mountOrbitFlow(element);
    enterViewport();
    await vi.advanceTimersByTimeAsync(5000);
    expect(element.dataset.flowState).toBe("paused");
    unmountMissing();

    let completeQuery!: (state: unknown) => void;
    Object.assign(surface, {
      mingshen: {
        getScenePowerState: () => new Promise((resolve) => (completeQuery = resolve)),
        onScenePowerState: (listener: typeof publish) => {
          publish = listener;
          return unsubscribe;
        },
      },
    });
    const unmount = mountOrbitFlow(element);
    enterViewport();
    publish({ revision: 3, allowed: false, backdropBudget: "economy" });
    completeQuery({ revision: 3, allowed: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.flowState).toBe("economy");
    publish({ revision: 2, allowed: true, backdropBudget: "full" });
    publish({ revision: 4, allowed: true, backdropBudget: "unlimited" });
    expect(element.dataset.flowState).toBe("economy");
    publish({ revision: 4, allowed: false, backdropBudget: "off" });
    expect(element.dataset.flowState).toBe("paused");
    unmount();
  });

  it("pauses immediately for offscreen, hidden and accessibility gates", async () => {
    const unmount = mountOrbitFlow(element);
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.flowState).toBe("paused");
    enterViewport();
    expect(element.dataset.flowState).toBe("running");
    TestIntersectionObserver.current.deliver(element, true, 0);
    expect(element.dataset.flowState).toBe("paused");
    enterViewport();
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(element.dataset.flowState).toBe("paused");
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(element.dataset.flowState).toBe("running");
    motion.matches = true;
    motion.dispatchEvent(new Event("change"));
    expect(element.dataset.flowState).toBe("paused");
    flatMaterial.matches = true;
    motion.matches = false;
    motion.dispatchEvent(new Event("change"));
    expect(element.dataset.flowState).toBe("paused");
    flatMaterial.matches = false;
    flatMaterial.dispatchEvent(new Event("change"));
    expect(element.dataset.flowState).toBe("running");
    unmount();
  });

  it("waits for battery telemetry and pauses at the inclusive 25 percent threshold", async () => {
    const battery = new TestBattery();
    let completeBattery!: (state: TestBattery) => void;
    vi.stubGlobal("navigator", {
      getBattery: () => new Promise<TestBattery>((resolve) => (completeBattery = resolve)),
    });
    const unmount = mountOrbitFlow(element);
    enterViewport();
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.flowState).toBe("paused");
    battery.level = 0.25;
    completeBattery(battery);
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.flowState).toBe("paused");
    battery.level = 0.26;
    battery.dispatchEvent(new Event("levelchange"));
    expect(element.dataset.flowState).toBe("running");
    battery.level = 0.1;
    battery.dispatchEvent(new Event("levelchange"));
    expect(element.dataset.flowState).toBe("paused");
    battery.charging = true;
    battery.dispatchEvent(new Event("chargingchange"));
    expect(element.dataset.flowState).toBe("running");
    unmount();
  });

  it("uses the latest target visibility in a batched intersection delivery", async () => {
    const unmount = mountOrbitFlow(element);
    enterViewport();
    await vi.advanceTimersByTimeAsync(0);
    TestIntersectionObserver.current.deliverBatch([
      { target: element, isIntersecting: true, intersectionRatio: 1 },
      { target: element, isIntersecting: false, intersectionRatio: 0 },
    ]);
    expect(element.dataset.flowState).toBe("paused");
    TestIntersectionObserver.current.deliverBatch([
      { target: element, isIntersecting: false, intersectionRatio: 0 },
      { target: element, isIntersecting: true, intersectionRatio: 1 },
    ]);
    expect(element.dataset.flowState).toBe("running");
    unmount();
  });

  it("preserves the input pause while initial visibility and power receipts are pending", async () => {
    const unmount = mountOrbitFlow(element);
    surface.dispatchEvent(new Event("input"));
    enterViewport();
    await vi.advanceTimersByTimeAsync(1);
    expect(element.dataset.flowState).toBe("paused");
    await vi.advanceTimersByTimeAsync(799);
    expect(element.dataset.flowState).toBe("running");
    unmount();
  });

  it("uses host telemetry if the browser battery API or intersection observer is unavailable", async () => {
    vi.stubGlobal("navigator", {
      getBattery: async () => Promise.reject(new Error("unavailable")),
    });
    vi.stubGlobal("IntersectionObserver", undefined);
    const unmount = mountOrbitFlow(element);
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.flowState).toBe("running");
    publish({ revision: 1, allowed: false, backdropBudget: "economy" });
    expect(element.dataset.flowState).toBe("economy");
    unmount();
  });

  it("coalesces repeated gates and resumes 800 milliseconds after the latest input or scroll", async () => {
    const unmount = mountOrbitFlow(element);
    enterViewport();
    await vi.advanceTimersByTimeAsync(0);
    writes.mockClear();
    enterViewport();
    page.dispatchEvent(new Event("visibilitychange"));
    publish({ revision: 1, allowed: true, backdropBudget: "full" });
    expect(writes).not.toHaveBeenCalled();
    surface.dispatchEvent(new Event("input"));
    expect(element.dataset.flowState).toBe("paused");
    expect(writes).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(600);
    surface.dispatchEvent(new Event("scroll"));
    surface.dispatchEvent(new Event("keydown"));
    surface.dispatchEvent(new Event("pointerdown"));
    expect(writes).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(799);
    expect(element.dataset.flowState).toBe("paused");
    await vi.advanceTimersByTimeAsync(1);
    expect(element.dataset.flowState).toBe("running");
    expect(writes).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });

  it("keeps a resident studio layer moving through unrelated input without weakening explicit lifecycle gates", async () => {
    const unmount = mountOrbitFlow(element, undefined, undefined, { pauseOnInteraction: false });
    enterViewport();
    await vi.advanceTimersByTimeAsync(0);
    for (const type of ["input", "scroll", "keydown", "pointerdown"])
      surface.dispatchEvent(new Event(type));
    expect(element.dataset.flowState).toBe("running");
    expect(vi.getTimerCount()).toBe(0);
    publish({ revision: 1, allowed: false, backdropBudget: "economy", powerSource: "ac" });
    expect(element.dataset.flowState).toBe("economy");
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(element.dataset.flowState).toBe("paused");
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(element.dataset.flowState).toBe("economy");
    motion.matches = true;
    motion.dispatchEvent(new Event("change"));
    expect(element.dataset.flowState).toBe("paused");
    motion.matches = false;
    motion.dispatchEvent(new Event("change"));
    expect(element.dataset.flowState).toBe("economy");
    publish({ revision: 2, allowed: false, backdropBudget: "off" });
    expect(element.dataset.flowState).toBe("paused");
    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("lets the decorative field handle its own pointer gesture while actual controls and scroll still suspend it", async () => {
    const background = new Event("pointerdown");
    const unmount = mountOrbitFlow(element, undefined, (event) => event === background);
    enterViewport();
    await vi.advanceTimersByTimeAsync(0);
    surface.dispatchEvent(background);
    expect(element.dataset.flowState).toBe("running");
    expect(vi.getTimerCount()).toBe(0);
    surface.dispatchEvent(new Event("pointerdown"));
    expect(element.dataset.flowState).toBe("paused");
    await vi.advanceTimersByTimeAsync(800);
    surface.dispatchEvent(new Event("scroll"));
    expect(element.dataset.flowState).toBe("paused");
    unmount();
  });

  it("cleans up gates and a pending interaction timer without later writes", async () => {
    const battery = new TestBattery();
    vi.stubGlobal("navigator", { getBattery: async () => battery });
    const removeBatteryListener = vi.spyOn(battery, "removeEventListener");
    const unmount = mountOrbitFlow(element);
    enterViewport();
    await vi.advanceTimersByTimeAsync(0);
    surface.dispatchEvent(new Event("input"));
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(TestIntersectionObserver.current.disconnect).toHaveBeenCalledTimes(1);
    expect(removeBatteryListener).toHaveBeenCalledTimes(2);
    writes.mockClear();
    surface.dispatchEvent(new Event("scroll"));
    surface.dispatchEvent(new Event("input"));
    page.dispatchEvent(new Event("visibilitychange"));
    motion.dispatchEvent(new Event("change"));
    flatMaterial.dispatchEvent(new Event("change"));
    battery.dispatchEvent(new Event("levelchange"));
    enterViewport();
    publish({ revision: 2, allowed: true, backdropBudget: "full" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(writes).not.toHaveBeenCalled();
  });

  it("does not attach battery listeners or accept a power query after disposal", async () => {
    const battery = new TestBattery();
    const addBatteryListener = vi.spyOn(battery, "addEventListener");
    let completeBattery!: (state: TestBattery) => void;
    let completePower!: (state: unknown) => void;
    vi.stubGlobal("navigator", {
      getBattery: () => new Promise<TestBattery>((resolve) => (completeBattery = resolve)),
    });
    Object.assign(surface, {
      mingshen: {
        getScenePowerState: () => new Promise((resolve) => (completePower = resolve)),
        onScenePowerState: () => unsubscribe,
      },
    });
    const unmount = mountOrbitFlow(element);
    enterViewport();
    await vi.advanceTimersByTimeAsync(0);
    unmount();
    writes.mockClear();
    completeBattery(battery);
    completePower({ revision: 0, allowed: true, backdropBudget: "full" });
    await vi.advanceTimersByTimeAsync(0);
    expect(addBatteryListener).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    expect(element.dataset.flowState).toBe("paused");
  });
});
