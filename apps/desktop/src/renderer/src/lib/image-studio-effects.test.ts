import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  IMAGE_STUDIO_TRAIL_DURATION,
  IMAGE_STUDIO_TRAIL_SLOTS,
  imageCardPointer,
  imageStudioEffectsAllowed,
  imageTrailPosition,
  mountImageStudioCards,
  mountImageStudioTrail,
} from "./image-studio-effects";

const power = vi.hoisted(() => ({
  listeners: [] as Array<(state: "running" | "economy" | "paused") => void>,
  initial: "running" as "running" | "economy" | "paused",
  dispose: vi.fn(),
}));
vi.mock("./orbit-flow-lifecycle", () => ({
  mountOrbitFlow: (
    host: HTMLElement,
    listener: (state: "running" | "economy" | "paused") => void,
  ) => {
    const update = (state: "running" | "economy" | "paused") => {
      host.dataset.flowState = state;
      listener(state);
    };
    power.listeners.push(update);
    update(power.initial);
    return power.dispose;
  },
}));

class TestMedia extends EventTarget {
  constructor(public matches: boolean) {
    super();
  }
}
class TestMutation {
  static observers: TestMutation[] = [];
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(readonly callback: () => void) {
    TestMutation.observers.push(this);
  }
}
class TestElement extends EventTarget {
  dataset: Record<string, string> = {};
  properties = new Map<string, string>();
  style = {
    opacity: "0",
    left: "0",
    top: "0",
    zIndex: "0",
    setProperty: (key: string, value: string) => this.properties.set(key, value),
    removeProperty: (key: string) => this.properties.delete(key),
  };
  children: TestElement[] = [];
  parent: TestElement | null = null;
  animations: Array<{ cancel: ReturnType<typeof vi.fn>; onfinish: (() => void) | null }> = [];
  animate = vi.fn(() => {
    const animation = { cancel: vi.fn(), onfinish: null as (() => void) | null };
    this.animations.push(animation);
    return animation;
  });
  getBoundingClientRect() {
    return { left: 10, top: 20, width: 600, height: 400 };
  }
  querySelectorAll() {
    return this.children;
  }
  querySelector() {
    return this.children.find((child) => child.dataset.inspiraCard === "empty") ?? null;
  }
  contains(element: unknown): boolean {
    return element === this || this.children.some((child) => child.contains(element));
  }
  closest(selector: string): TestElement | null {
    return selector === "[data-inspira-card]" && this.dataset.inspiraCard ? this : null;
  }
}

describe("image studio card/trail effects", () => {
  let root: TestElement;
  let host: TestElement;
  let layer: TestElement;
  let page: EventTarget & { hidden: boolean };
  let reduced: TestMedia;
  let frames: Map<number, FrameRequestCallback>;
  let nextFrame: number;
  let cleanups: Array<() => void>;

  beforeEach(() => {
    power.listeners = [];
    power.initial = "running";
    power.dispose.mockClear();
    TestMutation.observers = [];
    root = new TestElement();
    root.dataset = {
      motion: "full",
      orbitBackground: "dynamic",
      pageVisible: "true",
      interfaceStyle: "orbit",
    };
    host = new TestElement();
    layer = new TestElement();
    layer.children = Array.from({ length: 10 }, () => new TestElement());
    host.children = [layer];
    reduced = new TestMedia(false);
    frames = new Map();
    nextFrame = 1;
    cleanups = [];
    page = Object.assign(new EventTarget(), { hidden: false, documentElement: root });
    vi.stubGlobal("document", page);
    vi.stubGlobal(
      "window",
      Object.assign(new EventTarget(), {
        matchMedia: (query: string) =>
          query.includes("hover: hover") ? new TestMedia(true) : reduced,
        requestAnimationFrame: (callback: FrameRequestCallback) => {
          const id = nextFrame++;
          frames.set(id, callback);
          return id;
        },
        cancelAnimationFrame: (id: number) => frames.delete(id),
      }),
    );
    vi.stubGlobal("MutationObserver", TestMutation);
    vi.stubGlobal("Element", TestElement);
    vi.stubGlobal("Node", TestElement);
  });

  afterEach(() => {
    for (const cleanup of cleanups) cleanup();
    vi.unstubAllGlobals();
  });

  const pointer = (target: TestElement, x: number, y: number, type = "pointermove") => {
    target.dispatchEvent(
      Object.assign(new Event(type), {
        clientX: x,
        clientY: y,
        pointerType: "mouse",
        buttons: 0,
      }),
    );
  };
  const flush = () => {
    const pending = [...frames.values()];
    frames.clear();
    for (const frame of pending) frame(0);
  };
  const trail = () => {
    const cleanup = mountImageStudioTrail(
      host as unknown as HTMLElement,
      layer as unknown as HTMLElement,
    );
    cleanups.push(cleanup);
    return cleanup;
  };

  it("normalizes bounded tilt and chooses the nearest incoming edge", () => {
    const rect = { left: 10, top: 20, width: 200, height: 100 };
    expect(imageCardPointer(rect, 10, 70).entry).toBe("left");
    expect(imageCardPointer(rect, 210, 70).entry).toBe("right");
    expect(imageCardPointer(rect, 110, 20).entry).toBe("top");
    expect(imageCardPointer(rect, 110, 120).entry).toBe("bottom");
    expect(imageCardPointer(rect, 999, -999)).toMatchObject({
      x: 100,
      y: 0,
      rotateX: 4,
      rotateY: 5,
    });
    expect(
      Object.values(imageCardPointer({ left: 0, top: 0, width: 0, height: 0 }, 0, 0))
        .filter((value) => typeof value === "number")
        .every(Number.isFinite),
    ).toBe(true);
  });

  it("keeps trail art beside the create-canvas action and inside its viewport", () => {
    const viewport = { width: 800, height: 600 };
    const action = { left: 240, top: 200, width: 320, height: 200 };
    const position = imageTrailPosition(viewport, { x: 400, y: 300 }, action);
    expect(position).toEqual({ x: 400, y: 131 });
    expect(position.y + 57).toBeLessThan(action.top);
    expect(imageTrailPosition(viewport, { x: -200, y: 900 })).toEqual({ x: 76, y: 543 });
    const compact = imageTrailPosition({ width: 240, height: 180 }, { x: 10, y: 10 });
    expect(compact.x).toBeCloseTo(28.8);
    expect(compact.y).toBeCloseTo(21.6);
  });

  it("blocks static, hidden, touch-like and accessibility preference paths", () => {
    const allowed = {
      hidden: false,
      pageVisible: "true",
      motion: "full",
      background: "dynamic",
      interfaceStyle: "orbit",
      finePointer: true,
      reducedMotion: false,
      flatMaterial: false,
    };
    expect(imageStudioEffectsAllowed(allowed)).toBe(true);
    for (const patch of [
      { hidden: true },
      { pageVisible: "false" },
      { motion: "off" },
      { background: "static" },
      { finePointer: false },
      { reducedMotion: true },
      { flatMaterial: true },
    ]) {
      expect(imageStudioEffectsAllowed({ ...allowed, ...patch })).toBe(false);
    }
  });

  it("does not apply the orbit static-background preference to simple cards or trails", () => {
    root.dataset.interfaceStyle = "simple";
    root.dataset.orbitBackground = "static";
    trail();
    pointer(host, 100, 100);
    expect(frames.size).toBe(1);
    flush();
    expect(layer.children[0]?.animate).toHaveBeenCalledOnce();
    root.dataset.interfaceStyle = "orbit";
    TestMutation.observers[0]?.callback();
    expect(layer.dataset.trailState).toBe("idle");
    pointer(host, 500, 300);
    expect(frames.size).toBe(0);
  });

  it("allows bounded pointer feedback with the known economy power budget", () => {
    power.initial = "economy";
    trail();
    expect(host.dataset.flowState).toBe("economy");
    pointer(host, 100, 100);
    flush();
    expect(layer.dataset.trailState).toBe("moving");
    expect(frames.size).toBe(0);
    power.listeners[0]?.("paused");
    expect(layer.dataset.trailState).toBe("idle");
    expect(layer.children[0]?.animations[0]?.cancel).toHaveBeenCalledOnce();
  });

  it("keeps the minimum pointer distance when art is displaced around the empty action", () => {
    const action = new TestElement();
    action.dataset.inspiraCard = "empty";
    action.getBoundingClientRect = () => ({ left: 150, top: 120, width: 320, height: 200 });
    host.children.push(action);
    trail();
    pointer(host, 300, 200);
    flush();
    expect(layer.children[0]?.style.left).not.toBe("290px");
    pointer(host, 301, 201);
    expect(frames.size).toBe(0);
  });

  it("coalesces moves and reuses only six slots with finite animations", () => {
    trail();
    pointer(host, 100, 100);
    pointer(host, 120, 120);
    expect(frames.size).toBe(1);
    flush();
    expect(frames.size).toBe(0);
    expect(layer.children[0]?.animate).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ duration: IMAGE_STUDIO_TRAIL_DURATION, fill: "none" }),
    );
    pointer(host, 125, 125);
    expect(frames.size).toBe(0);
    for (let index = 0; index < 25; index++) {
      pointer(host, index % 2 ? 500 : 100, index % 2 ? 300 : 100);
      flush();
    }
    expect(layer.children.filter((image) => image.animate.mock.calls.length > 0)).toHaveLength(
      IMAGE_STUDIO_TRAIL_SLOTS,
    );
    expect(
      layer.children
        .slice(IMAGE_STUDIO_TRAIL_SLOTS)
        .every((image) => image.animate.mock.calls.length === 0),
    ).toBe(true);
    for (const image of layer.children) image.animations.at(-1)?.onfinish?.();
    expect(layer.dataset.trailState).toBe("idle");
    expect(frames.size).toBe(0);
  });

  it("cancels pending and active work on leave, power pause and cleanup", () => {
    const cleanup = trail();
    pointer(host, 100, 100);
    flush();
    pointer(host, 500, 300);
    host.dispatchEvent(new Event("pointerleave"));
    expect(frames.size).toBe(0);
    expect(layer.children[0]?.animations[0]?.cancel).toHaveBeenCalledOnce();
    pointer(host, 100, 100);
    flush();
    power.listeners[0]?.("paused");
    expect(layer.dataset.trailState).toBe("idle");
    pointer(host, 500, 300);
    expect(frames.size).toBe(0);
    power.listeners[0]?.("running");
    pointer(host, 500, 300);
    expect(frames.size).toBe(1);
    cleanup();
    expect(frames.size).toBe(0);
    expect(power.dispose).toHaveBeenCalledOnce();
    cleanups = [];
    pointer(host, 100, 100);
    expect(frames.size).toBe(0);
  });

  it("does not animate before known power permission or after preference changes", () => {
    power.initial = "paused";
    trail();
    pointer(host, 100, 100);
    expect(frames.size).toBe(0);
    power.listeners[0]?.("running");
    pointer(host, 100, 100);
    flush();
    reduced.matches = true;
    reduced.dispatchEvent(new Event("change"));
    expect(layer.children[0]?.animations[0]?.cancel).toHaveBeenCalledOnce();
    pointer(host, 500, 300);
    expect(frames.size).toBe(0);
  });

  it("updates one delegated card without a recurring frame and resets on scroll", () => {
    const card = new TestElement();
    card.dataset.inspiraCard = "asset";
    host.children.push(card);
    cleanups.push(mountImageStudioCards(host as unknown as HTMLElement));
    const event = Object.assign(new Event("pointermove"), {
      clientX: 40,
      clientY: 200,
      pointerType: "mouse",
      buttons: 0,
    });
    Object.defineProperty(event, "target", { value: card });
    host.dispatchEvent(event);
    expect(frames.size).toBe(1);
    flush();
    expect(card.dataset.cardEntry).toBe("left");
    expect(card.dataset.cardActive).toBe("true");
    expect(card.properties.size).toBe(6);
    expect(frames.size).toBe(0);
    host.dispatchEvent(new Event("scroll"));
    expect(card.dataset.cardActive).toBeUndefined();
    expect(card.properties.size).toBe(0);
  });
});
