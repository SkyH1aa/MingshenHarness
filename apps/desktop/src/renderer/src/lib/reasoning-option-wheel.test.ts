import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mountReasoningOptionWheel,
  reasoningWheelIndex,
  reasoningWheelKey,
  reasoningWheelPose,
} from "./reasoning-option-wheel";

class Observer {
  static all: Observer[] = [];
  disconnect = vi.fn();
  observe = vi.fn();
  constructor(readonly callback: (entries?: { isIntersecting: boolean }[]) => void) {
    Observer.all.push(this);
  }
}
class Media extends EventTarget {
  matches = false;
}
class Element extends EventTarget {
  id = "";
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  options: Element[] = [];
  captured = new Set<number>();
  querySelectorAll() {
    return this.options;
  }
  setAttribute(key: string, value: string) {
    this.attributes.set(key, value);
  }
  removeAttribute(key: string) {
    this.attributes.delete(key);
  }
  hasPointerCapture(id: number) {
    return this.captured.has(id);
  }
  setPointerCapture(id: number) {
    this.captured.add(id);
  }
  releasePointerCapture(id: number) {
    this.captured.delete(id);
  }
  contains(value: unknown) {
    return value === this || this.options.includes(value as Element);
  }
  closest() {
    return this.dataset.optionIndex === undefined ? null : this;
  }
  focus() {
    page.activeElement = this;
  }
}
let page: EventTarget & {
  hidden: boolean;
  documentElement: { dataset: Record<string, string> };
  activeElement: Element | null;
};
function event(type: string, properties: Record<string, unknown> = {}) {
  return Object.assign(new Event(type, { cancelable: true }), properties);
}

describe("reasoning OptionWheel bounded geometry", () => {
  it("clamps actual model indices without manufacturing levels", () => {
    expect(reasoningWheelIndex(Number.NaN, 3)).toBe(0);
    expect(reasoningWheelIndex(-50, 3)).toBe(0);
    expect(reasoningWheelIndex(100, 3)).toBe(2);
    expect(reasoningWheelIndex(10, 0)).toBe(0);
    expect(reasoningWheelKey("Home", 2, 3)).toBe(0);
    expect(reasoningWheelKey("End", 0, 3)).toBe(2);
    expect(reasoningWheelKey("Enter", 0, 3)).toBeNull();
    expect(reasoningWheelKey("ArrowDown", 0, 0)).toBeNull();
  });
  it("keeps the selected item centered and neighbor arc mirrored", () => {
    expect(reasoningWheelPose(0)).toMatchObject({ x: -0, y: 0, rotation: 0, opacity: 1 });
    const before = reasoningWheelPose(-1);
    const after = reasoningWheelPose(1);
    expect(before.y).toBeCloseTo(-after.y);
    expect(before.x).toBeCloseTo(after.x);
    expect(before.opacity).toBe(after.opacity);
    expect(reasoningWheelPose(10000).opacity).toBe(0);
    expect(Number.isFinite(reasoningWheelPose(10000).y)).toBe(true);
  });
});

describe("reasoning OptionWheel native control", () => {
  let element: Element;
  let media: Media;
  let changed: ReturnType<typeof vi.fn<(index: number) => void>>;
  let controller: ReturnType<typeof mountReasoningOptionWheel>;
  beforeEach(() => {
    vi.useFakeTimers();
    Observer.all = [];
    media = new Media();
    element = new Element();
    element.options = ["minimal", "balanced", "extended"].map((_, index) => {
      const option = new Element();
      option.id = `level-${index}`;
      option.dataset.optionIndex = String(index);
      return option;
    });
    page = Object.assign(new EventTarget(), {
      hidden: false,
      documentElement: { dataset: {} },
      activeElement: null,
    });
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", { matchMedia: () => media });
    vi.stubGlobal("MutationObserver", Observer);
    vi.stubGlobal("IntersectionObserver", Observer);
    vi.stubGlobal("requestAnimationFrame", (callback: (now: number) => void) =>
      setTimeout(() => callback(performance.now()), 16),
    );
    vi.stubGlobal("cancelAnimationFrame", clearTimeout);
    changed = vi.fn();
    controller = mountReasoningOptionWheel(element as unknown as HTMLElement, changed);
    controller.configure(1, false);
    Observer.all[1]?.callback([{ isIntersecting: true }]);
  });
  afterEach(() => {
    controller.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const key = (name: string, extra: Record<string, unknown> = {}) => {
    const value = event("keydown", { key: name, ...extra });
    element.dispatchEvent(value);
    return value;
  };
  const pointer = (type: string, y: number) =>
    element.dispatchEvent(event(type, { pointerId: 9, clientY: y, button: 0, isPrimary: true }));

  it("handles rapid Home/arrows/End immediately before controlled IPC receipts", () => {
    key("Home");
    key("ArrowDown");
    key("ArrowRight");
    key("End");
    expect(changed.mock.calls.flat()).toEqual([0, 1, 2]);
    expect(element.dataset.wheelIndex).toBe("2");
    expect(element.attributes.get("aria-activedescendant")).toBe("level-2");
    expect(element.options[2]?.attributes.get("aria-selected")).toBe("true");
    vi.advanceTimersByTime(500);
    expect(vi.getTimerCount()).toBe(0);
    expect(element.dataset.wheelState).toBe("settled");
  });
  it("leaves IME, modifiers and unrelated key events untouched", () => {
    expect(key("Home", { isComposing: true }).defaultPrevented).toBe(false);
    expect(key("ArrowDown", { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(key("Enter").defaultPrevented).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  });
  it("only consumes wheel events when the real listbox is focused", () => {
    const pass = event("wheel", { deltaY: 100, deltaMode: 0 });
    element.dispatchEvent(pass);
    expect(pass.defaultPrevented).toBe(false);
    element.focus();
    for (let index = 0; index < 5; index++)
      element.dispatchEvent(event("wheel", { deltaY: -5, deltaMode: 0 }));
    expect(changed).toHaveBeenCalledExactlyOnceWith(0);
    element.dispatchEvent(event("wheel", { deltaY: 10000, deltaMode: 0 }));
    expect(changed.mock.calls.flat()).toEqual([0, 1]);
    const zoom = event("wheel", { deltaY: 100, deltaMode: 0, ctrlKey: true });
    element.dispatchEvent(zoom);
    expect(zoom.defaultPrevented).toBe(false);
  });
  it("supports clicks and captures only an actual pointer drag", () => {
    const click = event("click");
    Object.defineProperty(click, "target", { value: element.options[2] });
    element.dispatchEvent(click);
    expect(changed).toHaveBeenLastCalledWith(2);
    pointer("pointerdown", 100);
    pointer("pointermove", 103);
    expect(element.captured.size).toBe(0);
    pointer("pointermove", 125);
    expect(element.captured.has(9)).toBe(true);
    expect(changed).toHaveBeenLastCalledWith(1);
    pointer("pointermove", 150);
    expect(changed).toHaveBeenLastCalledWith(0);
    pointer("pointercancel", 150);
    expect(element.captured.size).toBe(0);
    expect(element.dataset.wheelDragging).toBeUndefined();
    pointer("pointermove", 0);
    expect(changed).toHaveBeenCalledTimes(3);
  });
  it.each(["pointerup", "pointercancel"])("ends an uncaptured drag after external %s", (type) => {
    pointer("pointerdown", 100);
    pointer("pointermove", 103);
    expect(element.captured.size).toBe(0);
    page.dispatchEvent(event(type, { pointerId: 9, clientY: 103 }));
    pointer("pointermove", 150);
    expect(changed).not.toHaveBeenCalled();
    expect(element.dataset.wheelDragging).toBeUndefined();
  });
  it.each(["disabled", "hidden", "offscreen", "motion", "reduced"])(
    "settles and clears all frame work when %s",
    (gate) => {
      key("End");
      expect(vi.getTimerCount()).toBe(1);
      if (gate === "disabled") controller.configure(2, true);
      if (gate === "hidden") {
        page.hidden = true;
        page.dispatchEvent(new Event("visibilitychange"));
      }
      if (gate === "offscreen") Observer.all[1]?.callback([{ isIntersecting: false }]);
      if (gate === "motion") {
        page.documentElement.dataset.motion = "off";
        Observer.all[0]?.callback();
      }
      if (gate === "reduced") {
        media.matches = true;
        media.dispatchEvent(new Event("change"));
      }
      expect(vi.getTimerCount()).toBe(0);
      expect(element.dataset.wheelState).toBe("settled");
      expect(element.dataset.wheelIndex).toBe("2");
    },
  );
  it("accepts controlled recovery and does not emit a second persistence call", () => {
    key("End");
    controller.configure(1, false);
    expect(changed.mock.calls.flat()).toEqual([2]);
    expect(element.dataset.wheelIndex).toBe("1");
    vi.advanceTimersByTime(400);
    expect(element.dataset.wheelIndex).toBe("1");
    controller.dispose();
    key("Home");
    expect(changed.mock.calls.flat()).toEqual([2]);
    expect(vi.getTimerCount()).toBe(0);
    expect(Observer.all.every((item) => item.disconnect.mock.calls.length === 1)).toBe(true);
  });
});
