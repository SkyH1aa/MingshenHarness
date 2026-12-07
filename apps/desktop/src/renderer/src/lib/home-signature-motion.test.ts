import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import homeSource from "../components/WorkspaceHome.tsx?raw";
import { HOME_SIGNATURE_DURATION, mountHomeSignature } from "./home-signature-motion";

class TestMedia extends EventTarget {
  matches = false;
}
class TestMutation {
  static current: TestMutation;
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(readonly callback: () => void) {
    TestMutation.current = this;
  }
}
class TestIntersection {
  static current: TestIntersection;
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(readonly callback: IntersectionObserverCallback) {
    TestIntersection.current = this;
  }
  visible(target: HTMLElement, visible: boolean) {
    this.callback(
      [
        { target, isIntersecting: visible, intersectionRatio: visible ? 1 : 0 },
      ] as unknown as IntersectionObserverEntry[],
      this as unknown as IntersectionObserver,
    );
  }
}

describe("finite foreground Haiming signature", () => {
  let page: EventTarget & { hidden: boolean; documentElement: { dataset: Record<string, string> } };
  let media: TestMedia;
  let element: HTMLElement;
  let motion: ReturnType<typeof mountHomeSignature> | undefined;
  const telemetry = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    page = Object.assign(new EventTarget(), {
      hidden: false,
      documentElement: { dataset: { motion: "system", pageVisible: "true" } },
    });
    media = new TestMedia();
    element = { dataset: {} } as HTMLElement;
    telemetry.mockClear();
    vi.stubGlobal("document", page);
    vi.stubGlobal(
      "window",
      Object.assign(new EventTarget(), {
        matchMedia: () => media,
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        mingshen: { getScenePowerState: telemetry, onScenePowerState: telemetry },
      }),
    );
    vi.stubGlobal("MutationObserver", TestMutation);
    vi.stubGlobal("IntersectionObserver", TestIntersection);
  });
  afterEach(() => {
    motion?.dispose();
    motion = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const mount = (enabled = true) => {
    motion = mountHomeSignature(element, enabled);
    TestIntersection.current.visible(element, true);
  };

  it("draws across all four themes without subscribing to background task power or ambient flow", async () => {
    for (const style of ["simple", "orbit", "liangyi", "meizi"]) {
      page.documentElement.dataset.interfaceStyle = style;
      mount();
      expect(element.dataset.signatureState).toBe("drawing");
      page.documentElement.dataset.runState = "running";
      TestMutation.current.callback();
      expect(element.dataset.signatureState).toBe("drawing");
      expect(telemetry).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(HOME_SIGNATURE_DURATION);
      expect(element.dataset.signatureState).toBe("static");
      expect(vi.getTimerCount()).toBe(0);
      motion?.dispose();
    }
  });

  it("replays on remount but never loops after completion or a harmless preference receipt", async () => {
    mount();
    await vi.advanceTimersByTimeAsync(HOME_SIGNATURE_DURATION);
    TestMutation.current.callback();
    expect(element.dataset.signatureState).toBe("static");
    expect(vi.getTimerCount()).toBe(0);
    motion?.dispose();
    mount();
    expect(element.dataset.signatureState).toBe("drawing");
    expect(vi.getTimerCount()).toBe(1);
  });

  it.each(["motion", "page", "hidden", "reduced", "offscreen", "disabled"])(
    "settles immediately for %s without a runaway timer",
    (gate) => {
      mount();
      if (gate === "motion") page.documentElement.dataset.motion = "off";
      if (gate === "page") page.documentElement.dataset.pageVisible = "false";
      if (gate === "hidden") page.hidden = true;
      if (gate === "reduced") media.matches = true;
      if (gate === "offscreen") TestIntersection.current.visible(element, false);
      if (gate === "disabled") motion?.setEnabled(false);
      TestMutation.current.callback();
      expect(element.dataset.signatureState).toBe("static");
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("waits until an initially disabled or offscreen signature becomes eligible", () => {
    motion = mountHomeSignature(element, false);
    expect(element.dataset.signatureState).toBe("static");
    motion.setEnabled(true);
    expect(element.dataset.signatureState).toBe("static");
    TestIntersection.current.visible(element, true);
    expect(element.dataset.signatureState).toBe("drawing");
  });

  it("cleans observers and ignores late visibility receipts after menu replay or navigation", () => {
    mount();
    const observer = TestMutation.current;
    const intersection = TestIntersection.current;
    motion?.dispose();
    motion?.dispose();
    expect(observer.disconnect).toHaveBeenCalledOnce();
    expect(intersection.disconnect).toHaveBeenCalledOnce();
    observer.callback();
    intersection.visible(element, true);
    expect(element.dataset.signatureState).toBe("static");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not wire the founder menu to ambient video or conversation idle state", () => {
    const brand = homeSource.split("<HomeBrand")[1]?.split("/>")[0];
    expect(brand).toContain("sessionIdentity={sessionIdentity}");
    expect(brand).not.toContain("videoEnabled");
    expect(brand).not.toContain("sceneEnabled");
  });
});
