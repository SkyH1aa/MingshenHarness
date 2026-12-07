import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountSolidThemeEffects } from "./solid-theme-effects";

describe("pointer-only Spotlight Card delegation", () => {
  let handlers: Map<string, EventListener>;
  let frames: Map<number, FrameRequestCallback>;
  let dataset: Record<string, string>;
  let nextFrame: number;
  let raf: ReturnType<typeof vi.fn>;
  let stop: (() => void) | undefined;
  const record = (key: string) => ({
    addEventListener: (type: string, handler: EventListener) =>
      handlers.set(`${key}:${type}`, handler),
    removeEventListener: (type: string) => handlers.delete(`${key}:${type}`),
  });
  class Card {
    dataset: Record<string, string> = {};
    properties = new Map<string, string>();
    style = {
      setProperty: (name: string, value: string) => this.properties.set(name, value),
      removeProperty: (name: string) => this.properties.delete(name),
    };
    disabled = false;
    isConnected = true;
    closest(selector: string) {
      return selector.startsWith("[hidden]") ? (this.disabled ? this : null) : this;
    }
    getBoundingClientRect() {
      return { left: 20, top: 30, width: 100, height: 100 };
    }
    removeAttribute(name: string) {
      if (name === "data-solid-spotlight") delete this.dataset.solidSpotlight;
    }
  }
  const move = (target: Card, clientX = 25, clientY = 40, pointerType = "mouse") =>
    handlers.get("window:pointermove")?.({
      target,
      clientX,
      clientY,
      pointerType,
    } as unknown as Event);
  const flush = () => {
    const pending = [...frames.values()];
    frames.clear();
    for (const callback of pending) callback(0);
  };
  beforeEach(() => {
    handlers = new Map();
    frames = new Map();
    nextFrame = 0;
    dataset = { interfaceStyle: "liangyi" };
    raf = vi.fn((callback: FrameRequestCallback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.stubGlobal("Element", Card);
    vi.stubGlobal("document", {
      documentElement: { dataset },
      hidden: false,
      ...record("document"),
    });
    vi.stubGlobal("window", {
      ...record("window"),
      matchMedia: (query: string) => ({ matches: query.startsWith("(hover:"), ...record(query) }),
      requestAnimationFrame: raf,
      cancelAnimationFrame: (id: number) => frames.delete(id),
    });
  });
  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.unstubAllGlobals();
  });

  it("has no idle frame loop, coalesces pointer work to one frame and retires the previous card", () => {
    stop = mountSolidThemeEffects();
    expect(raf).not.toHaveBeenCalled();
    const first = new Card();
    const second = new Card();
    move(first);
    move(first, 35, 55);
    expect(raf).toHaveBeenCalledTimes(1);
    flush();
    expect(first.dataset.solidSpotlight).toBe("true");
    expect(first.properties.get("--solid-pointer-x")).toBe("15px");
    expect(first.properties.get("--solid-pointer-y")).toBe("25px");
    expect(frames.size).toBe(0);
    move(second);
    flush();
    expect(first.dataset.solidSpotlight).toBeUndefined();
    expect(first.properties.size).toBe(0);
    expect(second.dataset.solidSpotlight).toBe("true");
    stop();
    expect(second.properties.size).toBe(0);
    expect(handlers.size).toBe(0);
    expect(frames.size).toBe(0);
  });

  it("removes pending work when disabled or hidden and never tracks other themes or touch", () => {
    stop = mountSolidThemeEffects();
    const card = new Card();
    move(card, 30, 40, "touch");
    expect(frames.size).toBe(0);
    dataset.interfaceStyle = "orbit";
    move(card);
    expect(frames.size).toBe(0);
    dataset.interfaceStyle = "meizi";
    move(card);
    expect(frames.size).toBe(1);
    dataset.motion = "off";
    flush();
    expect(card.dataset.solidSpotlight).toBeUndefined();
    expect(frames.size).toBe(0);
    delete dataset.motion;
    card.disabled = true;
    move(card);
    expect(frames.size).toBe(0);
    card.disabled = false;
    move(card);
    handlers.get("document:visibilitychange")?.(new Event("visibilitychange"));
    expect(frames.size).toBe(0);
    expect(card.properties.size).toBe(0);
  });
});
