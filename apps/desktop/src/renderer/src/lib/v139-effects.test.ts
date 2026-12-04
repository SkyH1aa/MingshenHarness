import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("theme transition cleanup", () => {
  it("keeps the newer reveal marker until its own transition finishes", async () => {
    const dataset: Record<string, string> = {};
    const finished: Array<() => void> = [];
    const update = vi.fn();
    vi.stubGlobal("document", {
      documentElement: { dataset, style: { setProperty: vi.fn() } },
      startViewTransition: (callback: () => void) => {
        callback();
        return { finished: new Promise<void>((resolve) => finished.push(resolve)) };
      },
    });
    vi.stubGlobal("window", {
      innerWidth: 1000,
      innerHeight: 800,
      matchMedia: () => ({ matches: false }),
    });
    const { revealThemeChange } = await import("./v139-effects");
    revealThemeChange(update);
    revealThemeChange(update);
    expect(update).toHaveBeenCalledTimes(2);
    expect(finished).toHaveLength(2);
    finished[0]?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(dataset.v9Transition).toBe("theme");
    finished[1]?.();
    await vi.waitFor(() => expect(dataset.v9Transition).toBeUndefined());
  });
});

describe("pointer spotlight", () => {
  it("does not measure or paint when disabled, hidden or outside a target", async () => {
    const dataset: Record<string, string> = { interfaceStyle: "orbit" };
    const reducedMotion = { matches: false };
    const finePointer = { matches: true };
    const style = { setProperty: vi.fn() };
    const getBoundingClientRect = vi.fn(() => ({ left: 10, top: 20 }));
    let callback: ((event: unknown) => void) | undefined;
    let frame: (() => void) | undefined;
    class FakeElement {
      isConnected = true;
      running = false;
      style = style;
      getBoundingClientRect = getBoundingClientRect;
      closest = (selector: string) => (selector === "[data-v9-spot]" || this.running ? this : null);
    }
    const target = new FakeElement();
    vi.stubGlobal("Element", FakeElement);
    vi.stubGlobal("document", { documentElement: { dataset } });
    vi.stubGlobal("window", {
      matchMedia: (query: string) =>
        query.includes("pointer: fine") ? finePointer : reducedMotion,
      addEventListener: (_name: string, listener: (event: unknown) => void) => {
        callback = listener;
      },
      requestAnimationFrame: (listener: () => void) => {
        frame = listener;
        return 1;
      },
    });
    const { registerPointerSpotlight } = await import("./v139-effects");
    registerPointerSpotlight();
    const move = (eventTarget: unknown) =>
      callback?.({ pointerType: "mouse", target: eventTarget, clientX: 50, clientY: 60 });
    move(target);
    move({});
    frame?.();
    expect(getBoundingClientRect).not.toHaveBeenCalled();
    dataset.motion = "off";
    move(target);
    delete dataset.motion;
    dataset.pageVisible = "false";
    move(target);
    delete dataset.pageVisible;
    reducedMotion.matches = true;
    move(target);
    expect(getBoundingClientRect).not.toHaveBeenCalled();
    expect(style.setProperty).not.toHaveBeenCalled();
    reducedMotion.matches = false;
    dataset.interfaceStyle = "simple";
    move(target);
    frame?.();
    expect(getBoundingClientRect).not.toHaveBeenCalled();
    dataset.interfaceStyle = "orbit";
    finePointer.matches = false;
    move(target);
    frame?.();
    finePointer.matches = true;
    move(target);
    target.running = true;
    frame?.();
    move(target);
    frame?.();
    expect(style.setProperty).not.toHaveBeenCalled();
    target.running = false;
    move(target);
    frame?.();
    expect(getBoundingClientRect).toHaveBeenCalledTimes(1);
    expect(style.setProperty).toHaveBeenCalledTimes(2);
  });
});
