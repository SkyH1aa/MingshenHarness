import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountCreativeWorkstationReveal } from "./creative-workstation-reveal";

class TestDocument extends EventTarget {
  hidden = false;
}

class TestMedia extends EventTarget {
  matches = false;
}

class TestIntersectionObserver {
  static current: TestIntersectionObserver;
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(private readonly callback: IntersectionObserverCallback) {
    TestIntersectionObserver.current = this;
  }
  deliver(target: HTMLElement, isIntersecting: boolean) {
    const bounds: DOMRectReadOnly = {
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      top: 0,
      right: 1,
      bottom: 1,
      left: 0,
      toJSON: () => ({}),
    };
    this.callback(
      [
        {
          target,
          isIntersecting,
          intersectionRatio: isIntersecting ? 1 : 0,
          time: 0,
          boundingClientRect: bounds,
          intersectionRect: bounds,
          rootBounds: null,
        },
      ],
      this as unknown as IntersectionObserver,
    );
  }
}

class TestAnimation {
  onfinish: (() => void) | null = null;
  oncancel: (() => void) | null = null;
  cancel = vi.fn(() => this.oncancel?.());
}

describe("Creative workstation title reveal", () => {
  let page: TestDocument;
  let motion: TestMedia;
  let flatMaterial: TestMedia;
  let surface: EventTarget;
  let children: { animate: ReturnType<typeof vi.fn> }[];
  let animations: TestAnimation[];
  let element: HTMLElement;
  let publishPower: (state: unknown) => void;
  let unsubscribe: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    page = new TestDocument();
    motion = new TestMedia();
    flatMaterial = new TestMedia();
    surface = new EventTarget();
    animations = [new TestAnimation(), new TestAnimation()];
    children = animations.map((animation) => ({ animate: vi.fn(() => animation) }));
    element = { dataset: {}, children } as unknown as HTMLElement;
    unsubscribe = vi.fn();
    Object.assign(surface, {
      matchMedia: (query: string) => (query.includes("forced-colors") ? flatMaterial : motion),
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      mingshen: {
        getScenePowerState: async () => ({ revision: 0, allowed: true, backdropBudget: "full" }),
        onScenePowerState: (listener: typeof publishPower) => {
          publishPower = listener;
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

  async function begin() {
    const lifetime = { entered: false };
    const unmount = mountCreativeWorkstationReveal(element, lifetime);
    TestIntersectionObserver.current.deliver(element, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.revealState).toBe("running");
    return { lifetime, unmount };
  }

  it("keeps the existing children and finishes the bounded stagger without replay", async () => {
    const originalChildren = element.children;
    const { lifetime, unmount } = await begin();
    expect(element.children).toBe(originalChildren);
    expect(children[0]?.animate).toHaveBeenCalledWith(
      [
        { opacity: 0, filter: "blur(3px)", transform: "translateY(6px)" },
        { opacity: 1, filter: "blur(0px)", transform: "translateY(0px)" },
      ],
      expect.objectContaining({ duration: 320, delay: 0, fill: "backwards" }),
    );
    expect(children[1]?.animate).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ duration: 320, delay: 60 }),
    );
    animations[0]?.onfinish?.();
    expect(element.dataset.revealState).toBe("running");
    animations[1]?.onfinish?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.revealState).toBe("settled");
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(TestIntersectionObserver.current.disconnect).toHaveBeenCalledOnce();
    expect(animations.every((animation) => animation.cancel.mock.calls.length === 1)).toBe(true);
    const unmountAgain = mountCreativeWorkstationReveal(element, lifetime);
    expect(children.every((child) => child.animate.mock.calls.length === 1)).toBe(true);
    unmountAgain();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["hidden", "reduced", "flat", "offscreen", "interaction", "economy"] as const)(
    "settles immediately on %s and does not replay when eligibility returns",
    async (gate) => {
      const { lifetime, unmount } = await begin();
      if (gate === "hidden") {
        page.hidden = true;
        page.dispatchEvent(new Event("visibilitychange"));
      } else if (gate === "reduced") {
        motion.matches = true;
        motion.dispatchEvent(new Event("change"));
      } else if (gate === "flat") {
        flatMaterial.matches = true;
        flatMaterial.dispatchEvent(new Event("change"));
      } else if (gate === "offscreen") {
        TestIntersectionObserver.current.deliver(element, false);
      } else if (gate === "interaction") {
        surface.dispatchEvent(new Event("keydown"));
      } else {
        publishPower({ revision: 1, allowed: false, backdropBudget: "economy" });
      }
      expect(element.dataset.revealState).toBe("settled");
      expect(animations.every((animation) => animation.cancel.mock.calls.length === 1)).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(unsubscribe).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
      publishPower({ revision: 2, allowed: true, backdropBudget: "full" });
      const unmountAgain = mountCreativeWorkstationReveal(element, lifetime);
      expect(children.every((child) => child.animate.mock.calls.length === 1)).toBe(true);
      unmountAgain();
      unmount();
    },
  );

  it("uses the cleanup for app run, motion or static disable without restarting on re-enable", async () => {
    const { lifetime, unmount } = await begin();
    unmount();
    expect(element.dataset.revealState).toBe("settled");
    expect(unsubscribe).toHaveBeenCalledOnce();
    const unmountAgain = mountCreativeWorkstationReveal(element, lifetime);
    expect(children.every((child) => child.animate.mock.calls.length === 1)).toBe(true);
    unmountAgain();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps complete static content when only the economy power budget is available", async () => {
    const lifetime = { entered: false };
    const unmount = mountCreativeWorkstationReveal(element, lifetime);
    publishPower({ revision: 1, allowed: false, backdropBudget: "economy" });
    TestIntersectionObserver.current.deliver(element, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(lifetime.entered).toBe(true);
    expect(element.dataset.revealState).toBe("settled");
    expect(children.every((child) => child.animate.mock.calls.length === 0)).toBe(true);
    expect(unsubscribe).toHaveBeenCalledOnce();
    unmount();
  });

  it("falls back to static text and cancels any started sibling if animation creation fails", async () => {
    children[1]?.animate.mockImplementation(() => {
      throw new Error("Animation unavailable");
    });
    const unmount = mountCreativeWorkstationReveal(element, { entered: false });
    TestIntersectionObserver.current.deliver(element, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(element.dataset.revealState).toBe("settled");
    expect(animations[0]?.cancel).toHaveBeenCalledOnce();
    expect(unsubscribe).toHaveBeenCalledOnce();
    unmount();
  });
});
