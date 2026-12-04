import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountPersistentOrbitBackdrop } from "./orbit-backdrop-lifecycle";

class TestDocument extends EventTarget {
  hidden = false;
  documentElement = { dataset: {} as Record<string, string> };
}

class TestMedia extends EventTarget {
  matches = false;
}

class TestBattery extends EventTarget {
  charging = true;
  level = 0.8;
}

class TestMutationObserver {
  static current: TestMutationObserver;
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(private readonly callback: MutationCallback) {
    TestMutationObserver.current = this;
  }
  deliver() {
    this.callback([], this as unknown as MutationObserver);
  }
}

describe("persistent Light Trails backdrop lifecycle", () => {
  let page: TestDocument;
  let motion: TestMedia;
  let flatMaterial: TestMedia;
  let surface: EventTarget;
  let element: HTMLElement;
  let publish: (state: unknown) => void;
  let unsubscribe: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    page = new TestDocument();
    motion = new TestMedia();
    flatMaterial = new TestMedia();
    surface = new EventTarget();
    element = { dataset: {} } as HTMLElement;
    unsubscribe = vi.fn();
    Object.assign(surface, {
      matchMedia: (query: string) => (query.includes("forced-colors") ? flatMaterial : motion),
      mingshen: {
        getScenePowerState: async () => ({
          revision: 0,
          allowed: true,
          backdropBudget: "full",
          powerSource: "ac",
        }),
        onScenePowerState: (listener: typeof publish) => {
          publish = listener;
          return unsubscribe;
        },
      },
    });
    vi.stubGlobal("window", surface);
    vi.stubGlobal("document", page);
    vi.stubGlobal("navigator", { hardwareConcurrency: 8, deviceMemory: 8 });
    vi.stubGlobal("MutationObserver", TestMutationObserver);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("runs immediately without host telemetry, battery support or a viewport observer", async () => {
    Object.assign(surface, { mingshen: undefined });
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("IntersectionObserver", undefined);
    const render = vi.fn();
    const unmount = mountPersistentOrbitBackdrop(element, render);
    expect(render).toHaveBeenLastCalledWith("running", "unknown");
    await vi.advanceTimersByTimeAsync(5000);
    expect(render).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });

  it("coalesces equivalent receipts but publishes a power-source-only change", async () => {
    const render = vi.fn();
    const unmount = mountPersistentOrbitBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    render.mockClear();
    publish({ revision: 1, allowed: true, backdropBudget: "full", powerSource: "ac" });
    expect(render).not.toHaveBeenCalled();
    publish({ revision: 2, allowed: false, backdropBudget: "economy", powerSource: "ac" });
    publish({ revision: 3, allowed: false, backdropBudget: "economy", powerSource: "battery" });
    publish({ revision: 4, allowed: false, backdropBudget: "economy", powerSource: "battery" });
    expect(render.mock.calls).toEqual([
      ["economy", "ac"],
      ["economy", "battery"],
    ]);
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });

  it.each([
    ["motion", "off"],
    ["orbitBackground", "static"],
  ])("honors initial explicit %s=%s without waiting for host receipts", async (key, value) => {
    page.documentElement.dataset[key] = value;
    const render = vi.fn();
    const unmount = mountPersistentOrbitBackdrop(element, render);
    expect(element.dataset.flowState).toBe("paused");
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.flowState).toBe("paused");
    expect(render.mock.calls.every(([state]) => state === "paused")).toBe(true);
    delete page.documentElement.dataset[key];
    TestMutationObserver.current.deliver();
    expect(render).toHaveBeenLastCalledWith("running", "ac");
    unmount();
  });

  it("reacts to explicit preferences while ignoring the independent 3D switch", async () => {
    const render = vi.fn();
    const unmount = mountPersistentOrbitBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    expect(TestMutationObserver.current.observe).toHaveBeenCalledWith(page.documentElement, {
      attributes: true,
      attributeFilter: ["data-motion", "data-orbit-background"],
    });
    page.documentElement.dataset.motion = "reduced";
    TestMutationObserver.current.deliver();
    expect(element.dataset.flowState).toBe("economy");
    page.documentElement.dataset.motion = "off";
    TestMutationObserver.current.deliver();
    expect(element.dataset.flowState).toBe("paused");
    page.documentElement.dataset.motion = "auto";
    page.documentElement.dataset.orbitBackground = "static";
    TestMutationObserver.current.deliver();
    expect(element.dataset.flowState).toBe("paused");
    delete page.documentElement.dataset.orbitBackground;
    TestMutationObserver.current.deliver();
    expect(element.dataset.flowState).toBe("running");
    render.mockClear();
    page.documentElement.dataset.orbit3d = "off";
    TestMutationObserver.current.deliver();
    expect(render).not.toHaveBeenCalled();
    expect(element.dataset.flowState).toBe("running");
    unmount();
  });

  it("lowers host off, economy and battery budgets without ever pausing", async () => {
    const render = vi.fn();
    const unmount = mountPersistentOrbitBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    publish({ revision: 1, allowed: false, backdropBudget: "off", powerSource: "ac" });
    expect(element.dataset.flowState).toBe("economy");
    publish({ revision: 2, allowed: true, backdropBudget: "economy", powerSource: "ac" });
    expect(element.dataset.flowState).toBe("economy");
    publish({ revision: 3, allowed: true, backdropBudget: "full", powerSource: "battery" });
    expect(element.dataset.flowState).toBe("economy");
    publish({ revision: 4, allowed: false });
    expect(render).toHaveBeenLastCalledWith("economy", "unknown");
    publish({ revision: 5, allowed: true, backdropBudget: "full", powerSource: "unknown" });
    expect(render).toHaveBeenLastCalledWith("running", "unknown");
    expect(render.mock.calls.every(([state]) => state !== "paused")).toBe(true);
    unmount();
  });

  it("ignores stale, equal-revision and malformed power messages including a late initial query", async () => {
    let completePower!: (state: unknown) => void;
    Object.assign(surface, {
      mingshen: {
        getScenePowerState: () => new Promise((resolve) => (completePower = resolve)),
        onScenePowerState: (listener: typeof publish) => {
          publish = listener;
          return unsubscribe;
        },
      },
    });
    const render = vi.fn();
    const unmount = mountPersistentOrbitBackdrop(element, render);
    publish({ revision: 3, allowed: false, backdropBudget: "economy", powerSource: "ac" });
    completePower({ revision: 3, allowed: true, backdropBudget: "full" });
    await vi.advanceTimersByTimeAsync(0);
    render.mockClear();
    publish({ revision: 2, allowed: true, backdropBudget: "full" });
    publish({ revision: 4, allowed: true, backdropBudget: "unlimited" });
    publish({ revision: -1, allowed: true });
    publish({ revision: 4, allowed: true, powerSource: "solar" });
    publish(null);
    expect(render).not.toHaveBeenCalled();
    expect(element.dataset.flowState).toBe("economy");
    publish({ revision: 4, allowed: true, backdropBudget: "full", powerSource: "ac" });
    expect(render).toHaveBeenLastCalledWith("running", "ac");
    publish({ revision: 4, allowed: false, backdropBudget: "off", powerSource: "battery" });
    expect(render).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("downgrades hidden pages and accessibility preferences without freezing their decoration", async () => {
    const render = vi.fn();
    const unmount = mountPersistentOrbitBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(element.dataset.flowState).toBe("economy");
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(element.dataset.flowState).toBe("running");
    motion.matches = true;
    motion.dispatchEvent(new Event("change"));
    expect(element.dataset.flowState).toBe("economy");
    flatMaterial.matches = true;
    motion.matches = false;
    motion.dispatchEvent(new Event("change"));
    expect(element.dataset.flowState).toBe("economy");
    flatMaterial.matches = false;
    flatMaterial.dispatchEvent(new Event("change"));
    expect(element.dataset.flowState).toBe("running");
    expect(render.mock.calls.every(([state]) => state !== "paused")).toBe(true);
    unmount();
  });

  it.each([
    { hardwareConcurrency: 4, deviceMemory: 8 },
    { hardwareConcurrency: 8, deviceMemory: 4 },
    { hardwareConcurrency: 2, deviceMemory: 16 },
    { hardwareConcurrency: 16, deviceMemory: 2 },
  ])("uses timer-free economy on lower-end hardware %j", async (device) => {
    vi.stubGlobal("navigator", device);
    const render = vi.fn();
    const unmount = mountPersistentOrbitBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    expect(render).toHaveBeenLastCalledWith("economy", "ac");
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });

  it("keeps pending battery telemetry animated and downgrades discharge or inclusive low battery", async () => {
    const battery = new TestBattery();
    let completeBattery!: (state: TestBattery) => void;
    vi.stubGlobal("navigator", {
      getBattery: () => new Promise<TestBattery>((resolve) => (completeBattery = resolve)),
    });
    const render = vi.fn();
    const unmount = mountPersistentOrbitBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.flowState).toBe("running");
    battery.charging = false;
    completeBattery(battery);
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.flowState).toBe("economy");
    battery.charging = true;
    battery.dispatchEvent(new Event("chargingchange"));
    expect(element.dataset.flowState).toBe("running");
    battery.level = 0.25;
    battery.dispatchEvent(new Event("levelchange"));
    expect(element.dataset.flowState).toBe("economy");
    battery.level = 0.26;
    battery.dispatchEvent(new Event("levelchange"));
    expect(element.dataset.flowState).toBe("running");
    unmount();
  });

  it("continues when native and browser telemetry reject or bridge access throws", async () => {
    vi.spyOn(window.mingshen, "getScenePowerState").mockRejectedValue(new Error("offline"));
    vi.stubGlobal("navigator", { getBattery: async () => Promise.reject(new Error("blocked")) });
    const render = vi.fn();
    const unmount = mountPersistentOrbitBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    expect(render).toHaveBeenLastCalledWith("running", "unknown");
    unmount();
    vi.spyOn(window.mingshen, "onScenePowerState").mockImplementation(() => {
      throw new Error("bridge unavailable");
    });
    const unmountThrowing = mountPersistentOrbitBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    expect(render).toHaveBeenLastCalledWith("running", "unknown");
    unmountThrowing();
  });

  it("never subscribes to interactions or viewport changes and stays active behind overlays", async () => {
    const addWindowListener = vi.spyOn(surface, "addEventListener");
    const intersection = vi.fn();
    vi.stubGlobal("IntersectionObserver", intersection);
    const render = vi.fn();
    const unmount = mountPersistentOrbitBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    render.mockClear();
    for (const type of ["input", "scroll", "keydown", "pointerdown", "pointermove", "focusin"])
      surface.dispatchEvent(new Event(type));
    page.documentElement.dataset.pageVisible = "false";
    page.documentElement.dataset.overlay = "open";
    TestMutationObserver.current.deliver();
    await vi.advanceTimersByTimeAsync(5000);
    expect(addWindowListener).not.toHaveBeenCalled();
    expect(intersection).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
    expect(element.dataset.flowState).toBe("running");
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });

  it("disposes listeners once, stops its renderer and ignores all later deliveries", async () => {
    const battery = new TestBattery();
    vi.stubGlobal("navigator", { getBattery: async () => battery });
    const removeBattery = vi.spyOn(battery, "removeEventListener");
    const removeDocument = vi.spyOn(page, "removeEventListener");
    const removeMotion = vi.spyOn(motion, "removeEventListener");
    const removeFlat = vi.spyOn(flatMaterial, "removeEventListener");
    const render = vi.fn();
    const unmount = mountPersistentOrbitBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    unmount();
    unmount();
    expect(render).toHaveBeenLastCalledWith("paused", "ac");
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(TestMutationObserver.current.disconnect).toHaveBeenCalledTimes(1);
    expect(removeBattery).toHaveBeenCalledTimes(2);
    expect(removeDocument).toHaveBeenCalledTimes(1);
    expect(removeMotion).toHaveBeenCalledTimes(1);
    expect(removeFlat).toHaveBeenCalledTimes(1);
    render.mockClear();
    publish({ revision: 2, allowed: false, backdropBudget: "off", powerSource: "battery" });
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    motion.matches = true;
    motion.dispatchEvent(new Event("change"));
    flatMaterial.dispatchEvent(new Event("change"));
    battery.dispatchEvent(new Event("chargingchange"));
    battery.dispatchEvent(new Event("levelchange"));
    TestMutationObserver.current.deliver();
    await vi.advanceTimersByTimeAsync(5000);
    expect(render).not.toHaveBeenCalled();
    expect(element.dataset.flowState).toBe("paused");
  });

  it("does not attach late battery listeners or apply a late initial receipt after disposal", async () => {
    const battery = new TestBattery();
    const addBattery = vi.spyOn(battery, "addEventListener");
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
    const render = vi.fn();
    const unmount = mountPersistentOrbitBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    unmount();
    render.mockClear();
    completeBattery(battery);
    completePower({ revision: 1, allowed: true, backdropBudget: "full" });
    await vi.advanceTimersByTimeAsync(0);
    expect(addBattery).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
    expect(element.dataset.flowState).toBe("paused");
  });
});
