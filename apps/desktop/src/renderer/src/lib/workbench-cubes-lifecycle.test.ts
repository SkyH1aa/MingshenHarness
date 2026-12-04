import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountPersistentCubesBackdrop } from "./workbench-cubes-lifecycle";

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

describe("persistent Simple cubes lifecycle", () => {
  let page: TestDocument;
  let media: Record<string, TestMedia>;
  let surface: EventTarget;
  let element: HTMLElement;
  let publish: (state: unknown) => void;
  let unsubscribe: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    page = new TestDocument();
    media = Object.fromEntries(
      [
        "(prefers-reduced-motion: reduce)",
        "(prefers-reduced-transparency: reduce)",
        "(prefers-contrast: more)",
        "(forced-colors: active)",
      ].map((query) => [query, new TestMedia()]),
    );
    surface = new EventTarget();
    element = { dataset: {} } as HTMLElement;
    unsubscribe = vi.fn();
    Object.assign(surface, {
      matchMedia: (query: string) => media[query],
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

  it("uses an animated economy state until reliable AC power arrives", async () => {
    const render = vi.fn();
    const unmount = mountPersistentCubesBackdrop(element, render);
    expect(render).toHaveBeenLastCalledWith("economy", "unknown");
    expect(element.dataset.flowReason).toBe("unknown-power");
    await vi.advanceTimersByTimeAsync(0);
    expect(render).toHaveBeenLastCalledWith("running", "ac");
    expect(element.dataset.flowReason).toBe("full-budget");
    expect(element.dataset.flowPowerRevision).toBe("0");
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });

  it("keeps business activity, history, overlays and the separate Orbit switch independent", async () => {
    const addWindowListener = vi.spyOn(surface, "addEventListener");
    const intersection = vi.fn();
    vi.stubGlobal("IntersectionObserver", intersection);
    const render = vi.fn();
    const unmount = mountPersistentCubesBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    expect(TestMutationObserver.current.observe).toHaveBeenCalledWith(page.documentElement, {
      attributes: true,
      attributeFilter: ["data-motion"],
    });
    render.mockClear();
    for (const type of ["input", "scroll", "keydown", "pointerdown", "pointermove", "focusin"])
      surface.dispatchEvent(new Event(type));
    Object.assign(page.documentElement.dataset, {
      runState: "streaming",
      approval: "pending",
      history: "long",
      overlay: "settings",
      orbitBackground: "static",
      orbit3d: "off",
    });
    TestMutationObserver.current.deliver();
    await vi.advanceTimersByTimeAsync(5000);
    expect(render).not.toHaveBeenCalled();
    expect(element.dataset.flowState).toBe("running");
    expect(addWindowListener).not.toHaveBeenCalled();
    expect(intersection).not.toHaveBeenCalled();
    unmount();
  });

  it("lowers busy, hidden, battery and unknown power to economy without stopping", async () => {
    const render = vi.fn();
    const unmount = mountPersistentCubesBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    publish({ revision: 1, allowed: false, backdropBudget: "off", powerSource: "ac" });
    expect(render).toHaveBeenLastCalledWith("economy", "ac");
    expect(element.dataset.flowReason).toContain("host-budget");
    publish({ revision: 2, allowed: true, backdropBudget: "full", powerSource: "battery" });
    expect(render).toHaveBeenLastCalledWith("economy", "battery");
    publish({ revision: 3, allowed: true, backdropBudget: "full", powerSource: "unknown" });
    expect(render).toHaveBeenLastCalledWith("economy", "unknown");
    publish({ revision: 4, allowed: true, backdropBudget: "full", powerSource: "ac" });
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(render).toHaveBeenLastCalledWith("economy", "ac");
    expect(element.dataset.flowReason).toBe("hidden");
    expect(render.mock.calls.every(([state]) => state !== "paused")).toBe(true);
    unmount();
  });

  it("honors motion off immediately, lowers reduced motion and restores full AC budget", async () => {
    page.documentElement.dataset.motion = "off";
    const render = vi.fn();
    const unmount = mountPersistentCubesBackdrop(element, render);
    expect(render).toHaveBeenLastCalledWith("paused", "unknown");
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.flowReason).toBe("motion-off");
    page.documentElement.dataset.motion = "reduced";
    TestMutationObserver.current.deliver();
    expect(render).toHaveBeenLastCalledWith("economy", "ac");
    delete page.documentElement.dataset.motion;
    TestMutationObserver.current.deliver();
    expect(render).toHaveBeenLastCalledWith("running", "ac");
    const query = media["(prefers-reduced-motion: reduce)"];
    if (!query) throw new Error("Missing motion fixture");
    query.matches = true;
    query.dispatchEvent(new Event("change"));
    expect(element.dataset.flowState).toBe("economy");
    expect(element.dataset.flowReason).toBe("reduced-motion");
    unmount();
  });

  it.each([
    ["(prefers-reduced-transparency: reduce)", "reduced-transparency"],
    ["(prefers-contrast: more)", "high-contrast"],
    ["(forced-colors: active)", "forced-colors"],
  ])("records a static accessibility fallback for %s", async (query, reason) => {
    const render = vi.fn();
    const unmount = mountPersistentCubesBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    const preference = media[query];
    if (!preference) throw new Error("Missing media fixture");
    preference.matches = true;
    preference.dispatchEvent(new Event("change"));
    expect(element.dataset.flowState).toBe("paused");
    expect(element.dataset.flowReason).toBe(reason);
    preference.matches = false;
    preference.dispatchEvent(new Event("change"));
    expect(element.dataset.flowState).toBe("running");
    unmount();
  });

  it.each([
    { hardwareConcurrency: 4, deviceMemory: 8 },
    { hardwareConcurrency: 8, deviceMemory: 4 },
  ])("records economy on bounded hardware %j", async (device) => {
    vi.stubGlobal("navigator", device);
    const unmount = mountPersistentCubesBackdrop(element, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.flowState).toBe("economy");
    expect(element.dataset.flowReason).toBe("low-end-device");
    unmount();
  });

  it("rejects stale, equal and malformed receipts including a late initial response", async () => {
    let complete!: (state: unknown) => void;
    Object.assign(surface, {
      mingshen: {
        getScenePowerState: () => new Promise((resolve) => (complete = resolve)),
        onScenePowerState: (listener: typeof publish) => {
          publish = listener;
          return unsubscribe;
        },
      },
    });
    const render = vi.fn();
    const unmount = mountPersistentCubesBackdrop(element, render);
    publish({ revision: 3, allowed: false, backdropBudget: "economy", powerSource: "battery" });
    complete({ revision: 0, allowed: true, backdropBudget: "full", powerSource: "ac" });
    await vi.advanceTimersByTimeAsync(0);
    render.mockClear();
    for (const receipt of [
      { revision: 2, allowed: true },
      { revision: 3, allowed: true, powerSource: "ac" },
      { revision: 4, allowed: true, backdropBudget: "unlimited" },
      { revision: 4, allowed: true, powerSource: "solar" },
      null,
    ])
      publish(receipt);
    expect(render).not.toHaveBeenCalled();
    expect(element.dataset.flowPowerRevision).toBe("3");
    publish({ revision: 4, allowed: true, backdropBudget: "full", powerSource: "ac" });
    expect(render).toHaveBeenCalledOnce();
    expect(render).toHaveBeenLastCalledWith("running", "ac");
    publish({ revision: 5, allowed: true, backdropBudget: "full", powerSource: "ac" });
    expect(render).toHaveBeenCalledOnce();
    expect(element.dataset.flowPowerRevision).toBe("5");
    unmount();
  });

  it("keeps pending battery telemetry moving and lowers discharge or inclusive low battery", async () => {
    let complete!: (value: TestBattery) => void;
    const battery = new TestBattery();
    vi.stubGlobal("navigator", {
      getBattery: () => new Promise<TestBattery>((resolve) => (complete = resolve)),
    });
    const render = vi.fn();
    const unmount = mountPersistentCubesBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.flowState).toBe("running");
    battery.charging = false;
    complete(battery);
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.flowReason).toBe("battery-discharging");
    battery.charging = true;
    battery.level = 0.25;
    battery.dispatchEvent(new Event("chargingchange"));
    expect(element.dataset.flowReason).toBe("low-battery");
    battery.level = 0.26;
    battery.dispatchEvent(new Event("levelchange"));
    expect(element.dataset.flowState).toBe("running");
    unmount();
  });

  it("keeps unknown power animated when bridge or browser telemetry is missing or rejects", async () => {
    Object.assign(surface, { mingshen: undefined });
    vi.stubGlobal("navigator", {});
    let unmount = mountPersistentCubesBackdrop(element, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.flowState).toBe("economy");
    unmount();
    Object.assign(surface, {
      startupPresentation: {
        getScenePowerState: async () => Promise.reject(new Error("offline")),
        onScenePowerState: () => unsubscribe,
      },
    });
    vi.stubGlobal("navigator", { getBattery: async () => Promise.reject(new Error("blocked")) });
    unmount = mountPersistentCubesBackdrop(element, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.flowReason).toBe("unknown-power");
    unmount();
  });

  it("disposes all listeners once and ignores every later delivery", async () => {
    const battery = new TestBattery();
    vi.stubGlobal("navigator", { getBattery: async () => battery });
    const removeBattery = vi.spyOn(battery, "removeEventListener");
    const removeDocument = vi.spyOn(page, "removeEventListener");
    const removeMedia = Object.values(media).map((query) => vi.spyOn(query, "removeEventListener"));
    const render = vi.fn();
    const unmount = mountPersistentCubesBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    unmount();
    unmount();
    expect(render).toHaveBeenLastCalledWith("paused", "ac");
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(TestMutationObserver.current.disconnect).toHaveBeenCalledOnce();
    expect(removeBattery).toHaveBeenCalledTimes(2);
    expect(removeDocument).toHaveBeenCalledOnce();
    for (const remove of removeMedia) expect(remove).toHaveBeenCalledOnce();
    render.mockClear();
    publish({ revision: 9, allowed: true, backdropBudget: "full", powerSource: "ac" });
    TestMutationObserver.current.deliver();
    page.dispatchEvent(new Event("visibilitychange"));
    for (const query of Object.values(media)) query.dispatchEvent(new Event("change"));
    battery.dispatchEvent(new Event("chargingchange"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(render).not.toHaveBeenCalled();
    expect(element.dataset.flowReason).toBe("disposed");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never attaches late battery listeners or applies a receipt after disposal", async () => {
    let completeBattery!: (value: TestBattery) => void;
    let completePower!: (value: unknown) => void;
    const battery = new TestBattery();
    const addBattery = vi.spyOn(battery, "addEventListener");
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
    const unmount = mountPersistentCubesBackdrop(element, render);
    await vi.advanceTimersByTimeAsync(0);
    unmount();
    render.mockClear();
    completeBattery(battery);
    completePower({ revision: 1, allowed: true, powerSource: "ac" });
    await vi.advanceTimersByTimeAsync(0);
    expect(addBattery).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
    expect(element.dataset.flowState).toBe("paused");
  });
});
