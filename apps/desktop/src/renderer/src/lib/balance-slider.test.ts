import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { balanceTrackStyle, mountBalanceSlider } from "./balance-slider";

class SliderElement extends EventTarget {
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  captured = new Set<number>();
  properties = new Map<string, string>();
  style = {
    setProperty: vi.fn((name: string, value: string) => this.properties.set(name, value)),
    removeProperty: vi.fn((name: string) => this.properties.delete(name)),
  };
  getBoundingClientRect = vi.fn(() => ({ left: 40, top: 20, width: 200, height: 44 }));
  focus = vi.fn();
  setPointerCapture = vi.fn((pointerId: number) => this.captured.add(pointerId));
  releasePointerCapture = vi.fn((pointerId: number) => this.captured.delete(pointerId));

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
  }

  hasPointerCapture(pointerId: number) {
    return this.captured.has(pointerId);
  }
}

function inputEvent(type: string, fields: Record<string, unknown> = {}) {
  return Object.assign(new Event(type, { cancelable: true }), fields);
}

describe("reasoning balance slider interaction controller", () => {
  let element: SliderElement;
  let choose: ReturnType<typeof vi.fn<(index: number) => void>>;
  let controller: ReturnType<typeof mountBalanceSlider>;
  let page: EventTarget & { hidden: boolean };
  let surface: EventTarget;

  const key = (name: string, fields: Record<string, unknown> = {}) => {
    const event = inputEvent("keydown", { key: name, ...fields });
    element.dispatchEvent(event);
    return event;
  };
  const pointer = (type: string, clientX: number, fields: Record<string, unknown> = {}) => {
    const event = inputEvent(type, {
      pointerId: 7,
      pointerType: "mouse",
      clientX,
      clientY: 42,
      button: 0,
      buttons: type === "pointerup" || type === "pointercancel" ? 0 : 1,
      isPrimary: true,
      ...fields,
    });
    element.dispatchEvent(event);
    return event;
  };
  const values = () => choose.mock.calls.map(([index]) => index);
  const current = () => element.getAttribute("aria-valuenow");

  beforeEach(() => {
    vi.useFakeTimers();
    page = Object.assign(new EventTarget(), { hidden: false });
    surface = new EventTarget();
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", surface);
    element = new SliderElement();
    choose = vi.fn();
    controller = mountBalanceSlider(element as unknown as HTMLElement, choose);
    controller.configure(2, 5, false);
  });

  afterEach(() => {
    controller.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("sets the actual discrete bounds and accepts controlled recovery without persisting it", () => {
    expect(element.getAttribute("aria-valuemin")).toBe("0");
    expect(element.getAttribute("aria-valuemax")).toBe("4");
    expect(element.getAttribute("aria-disabled")).toBe("false");
    expect(current()).toBe("2");
    key("End");
    expect(current()).toBe("4");
    controller.configure(1, 3, false);
    expect(element.getAttribute("aria-valuemax")).toBe("2");
    expect(current()).toBe("1");
    expect(values()).toEqual([4]);
  });

  it("tips the visual beam immediately at each detent without rotating the pointer target", () => {
    const tilts = () => element.properties.get("--balance-tilt");
    expect(tilts()).toBe("0deg");
    pointer("pointerdown", 40);
    expect(tilts()).toBe("-4.5deg");
    for (const [x, tilt] of [
      [90, "-2.25deg"],
      [140, "0deg"],
      [190, "2.25deg"],
      [240, "4.5deg"],
    ] as const) {
      pointer("pointermove", x);
      expect(tilts()).toBe(tilt);
    }
    pointer("pointerup", 240);
    key("Home");
    expect(element.properties.get("--balance-position")).toBe("0%");
    expect(tilts()).toBe("-4.5deg");
    controller.configure(1, 3, false);
    expect(tilts()).toBe("0deg");
    expect(element.properties.has("transform")).toBe(false);
    expect(element.getBoundingClientRect).toHaveBeenCalledTimes(1);
  });

  it.each([0, 1])("keeps a model with %i options level on its first paint", (count) => {
    expect(balanceTrackStyle(0, count)).toEqual({
      "--balance-position": "0%",
      "--balance-tilt": "0deg",
    });
  });

  it.each([
    [Number.NaN, 0],
    [-20, 0],
    [1.6, 2],
    [100, 4],
  ])("bounds configured value %s to %s", (value, expected) => {
    controller.configure(value, 5, false);
    expect(current()).toBe(String(expected));
    expect(choose).not.toHaveBeenCalled();
  });

  it("captures one continuous drag across every stop and both outside edges", () => {
    const down = pointer("pointerdown", 40);
    expect(down.defaultPrevented).toBe(true);
    expect(element.focus).toHaveBeenCalled();
    expect(element.captured.has(7)).toBe(true);
    for (const clientX of [50, 100, 150, 200, 240, 300, -20, 140]) pointer("pointermove", clientX);
    pointer("pointerup", 240);
    expect(values()).toEqual([0, 1, 2, 3, 4, 0, 2, 4]);
    expect(current()).toBe("4");
    expect(element.captured.size).toBe(0);
    expect(element.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(7);
    pointer("pointermove", 40);
    pointer("pointerup", 40);
    expect(values()).toEqual([0, 1, 2, 3, 4, 0, 2, 4]);
  });

  it("keeps a stationary primary press captured without native default or delayed work", () => {
    const down = pointer("pointerdown", 140);
    expect(down.defaultPrevented).toBe(true);
    expect(element.focus).toHaveBeenCalled();
    expect(element.captured.has(7)).toBe(true);
    expect(choose).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(2000);
    expect(current()).toBe("2");
    expect(element.captured.has(7)).toBe(true);
    expect(choose).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    pointer("pointerup", 140);
    expect(element.captured.size).toBe(0);
    expect(choose).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses the complete root bounds and final release position without duplicate stop changes", () => {
    pointer("pointerdown", 140);
    for (const clientX of [141, 145, 150]) pointer("pointermove", clientX);
    expect(choose).not.toHaveBeenCalled();
    pointer("pointerup", 240);
    expect(values()).toEqual([4]);
    pointer("pointerdown", 240);
    pointer("pointermove", 10000);
    pointer("pointerup", 10000);
    expect(values()).toEqual([4]);
    pointer("pointerdown", -10000);
    pointer("pointerup", -10000);
    expect(values()).toEqual([4, 0]);
  });

  it("ignores nonprimary and nonleft pointers without taking focus or capture", () => {
    expect(pointer("pointerdown", 40, { isPrimary: false }).defaultPrevented).toBe(false);
    expect(pointer("pointerdown", 40, { button: 1 }).defaultPrevented).toBe(false);
    expect(pointer("pointerdown", 40, { button: 2 }).defaultPrevented).toBe(false);
    pointer("pointermove", 240);
    pointer("pointerup", 240);
    expect(element.focus).not.toHaveBeenCalled();
    expect(element.setPointerCapture).not.toHaveBeenCalled();
    expect(choose).not.toHaveBeenCalled();
  });

  it("keeps a second pointer from changing or ending the active drag", () => {
    pointer("pointerdown", 140);
    pointer("pointerdown", 40, { pointerId: 9 });
    pointer("pointermove", 40, { pointerId: 9 });
    pointer("pointerup", 40, { pointerId: 9 });
    pointer("pointercancel", 40, { pointerId: 9 });
    expect(current()).toBe("2");
    expect(element.captured.has(7)).toBe(true);
    expect(choose).not.toHaveBeenCalled();
    pointer("pointermove", 240);
    pointer("pointerup", 240);
    expect(values()).toEqual([4]);
    expect(element.captured.size).toBe(0);
  });

  it.each(["pointercancel", "lostpointercapture"])(
    "clears capture on %s without choosing its final position or resuming on hover",
    (type) => {
      pointer("pointerdown", 40);
      pointer("pointermove", 140);
      if (type === "lostpointercapture") element.captured.delete(7);
      pointer(type, 240);
      expect(element.captured.size).toBe(0);
      expect(values()).toEqual([0, 2]);
      pointer("pointermove", 240);
      pointer("pointerup", 240);
      expect(values()).toEqual([0, 2]);
      pointer("pointerdown", 240);
      pointer("pointerup", 240);
      expect(values()).toEqual([0, 2, 4]);
    },
  );

  it.each(["pointerup", "pointercancel"])(
    "ends the matching drag on external document %s and accepts the next press",
    (type) => {
      pointer("pointerdown", 40);
      page.dispatchEvent(inputEvent(type, { pointerId: 9, clientX: 240 }));
      expect(element.captured.has(7)).toBe(true);
      expect(values()).toEqual([0]);
      page.dispatchEvent(inputEvent(type, { pointerId: 7, clientX: 240 }));
      expect(element.captured.size).toBe(0);
      const expected = type === "pointerup" ? [0, 4] : [0];
      expect(values()).toEqual(expected);
      pointer("pointermove", 140);
      pointer("pointerup", 140);
      expect(values()).toEqual(expected);
      pointer("pointerdown", 140);
      pointer("pointerup", 140);
      expect(values()).toEqual([...expected, 2]);
    },
  );

  it.each(["window blur", "element blur", "document hidden"])(
    "clears a pressed drag on %s and accepts the next press",
    (gate) => {
      pointer("pointerdown", 40);
      pointer("pointermove", 140);
      if (gate === "window blur") surface.dispatchEvent(new Event("blur"));
      if (gate === "element blur") element.dispatchEvent(new Event("blur"));
      if (gate === "document hidden") {
        page.hidden = true;
        page.dispatchEvent(new Event("visibilitychange"));
      }
      expect(element.captured.size).toBe(0);
      expect(values()).toEqual([0, 2]);
      pointer("pointermove", 240);
      pointer("pointerup", 240);
      expect(values()).toEqual([0, 2]);
      page.hidden = false;
      page.dispatchEvent(new Event("visibilitychange"));
      pointer("pointerdown", 240);
      pointer("pointerup", 240);
      expect(values()).toEqual([0, 2, 4]);
      expect(element.captured.size).toBe(0);
    },
  );

  it("keeps a pressed drag active when the document remains visible", () => {
    pointer("pointerdown", 40);
    page.dispatchEvent(new Event("visibilitychange"));
    expect(element.captured.has(7)).toBe(true);
    pointer("pointerup", 240);
    expect(values()).toEqual([0, 4]);
    expect(element.captured.size).toBe(0);
  });

  it("clears a failed capture without changing the level or leaving the next press armed", () => {
    element.setPointerCapture.mockImplementationOnce(() => {
      throw new Error("pointer became inactive");
    });
    expect(pointer("pointerdown", 40).defaultPrevented).toBe(true);
    expect(element.captured.size).toBe(0);
    expect(current()).toBe("2");
    expect(choose).not.toHaveBeenCalled();
    pointer("pointermove", 240);
    pointer("pointerup", 240);
    expect(choose).not.toHaveBeenCalled();
    pointer("pointerdown", 40);
    pointer("pointerup", 40);
    expect(values()).toEqual([0]);
    expect(element.captured.size).toBe(0);
  });

  it.each(["pointercancel", "dispose"])(
    "clears drag state even when releasePointerCapture throws during %s",
    (end) => {
      pointer("pointerdown", 40);
      element.releasePointerCapture.mockImplementationOnce((pointerId) => {
        element.captured.delete(pointerId);
        throw new Error("capture was already released");
      });
      if (end === "dispose") expect(() => controller.dispose()).not.toThrow();
      else pointer("pointercancel", 240);
      expect(element.captured.size).toBe(0);
      expect(values()).toEqual([0]);
      pointer("pointermove", 240);
      pointer("pointerup", 240);
      expect(values()).toEqual([0]);
      if (end === "pointercancel") {
        pointer("pointerdown", 240);
        pointer("pointerup", 240);
        expect(values()).toEqual([0, 4]);
      }
    },
  );

  it("advances rapid keys immediately before any controlled persistence receipt", () => {
    expect(key("Home").defaultPrevented).toBe(true);
    key("ArrowRight");
    key("ArrowUp");
    key("ArrowLeft");
    key("ArrowDown");
    key("End");
    key("ArrowRight");
    expect(values()).toEqual([0, 1, 2, 1, 0, 4]);
    expect(current()).toBe("4");
  });

  it.each([
    ["Home", { ctrlKey: true }],
    ["End", { metaKey: true }],
    ["ArrowRight", { altKey: true }],
    ["ArrowLeft", { isComposing: true }],
    ["Enter", {}],
    ["Tab", {}],
  ])("leaves unrelated or modified %s input untouched", (name, fields) => {
    expect(key(name, fields).defaultPrevented).toBe(false);
    expect(current()).toBe("2");
    expect(choose).not.toHaveBeenCalled();
  });

  it.each([
    [0, false],
    [1, false],
    [5, true],
  ])("does not choose or capture for count %s and disabled %s", (count, disabled) => {
    controller.configure(0, count, disabled);
    pointer("pointerdown", 240);
    pointer("pointermove", 40);
    pointer("pointerup", 240);
    key("End");
    key("ArrowRight");
    expect(choose).not.toHaveBeenCalled();
    expect(element.setPointerCapture).not.toHaveBeenCalled();
    expect(current()).toBe("0");
    expect(element.getAttribute("aria-valuemax")).toBe(String(Math.max(0, count - 1)));
  });

  it.each(["disabled", "count"])("cancels the active drag when configure changes %s", (change) => {
    pointer("pointerdown", 40);
    if (change === "disabled") controller.configure(1, 5, true);
    else controller.configure(1, 3, false);
    expect(element.captured.size).toBe(0);
    expect(current()).toBe("1");
    pointer("pointermove", 240);
    pointer("pointerup", 240);
    expect(values()).toEqual([0]);
    controller.configure(1, 3, false);
    key("End");
    expect(values()).toEqual([0, 2]);
  });

  it("retains an active drag when the current value is confirmed at the same bounds", () => {
    pointer("pointerdown", 40);
    pointer("pointermove", 140);
    controller.configure(2, 5, false);
    expect(element.captured.has(7)).toBe(true);
    pointer("pointermove", 240);
    pointer("pointerup", 240);
    expect(values()).toEqual([0, 2, 4]);
  });

  it("releases capture and all callbacks on disposal, including repeated disposal", () => {
    pointer("pointerdown", 40);
    controller.dispose();
    controller.dispose();
    expect(element.captured.size).toBe(0);
    expect(element.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(7);
    pointer("pointermove", 240);
    pointer("pointerup", 240);
    pointer("pointerdown", 240);
    key("End");
    controller.configure(4, 5, false);
    expect(values()).toEqual([0]);
    expect(element.setPointerCapture).toHaveBeenCalledTimes(1);
    expect(current()).toBe("0");
  });

  it("removes document, window and element listeners on disposal", () => {
    const elementListeners = vi.spyOn(element, "removeEventListener");
    const documentListeners = vi.spyOn(page, "removeEventListener");
    const windowListeners = vi.spyOn(surface, "removeEventListener");
    controller.dispose();
    expect(new Set(elementListeners.mock.calls.map(([type]) => type))).toEqual(
      new Set([
        "pointerdown",
        "pointermove",
        "pointerup",
        "pointercancel",
        "lostpointercapture",
        "keydown",
        "blur",
        "dragstart",
      ]),
    );
    expect(new Set(documentListeners.mock.calls.map(([type]) => type))).toEqual(
      new Set(["pointerup", "pointercancel", "visibilitychange"]),
    );
    expect(windowListeners.mock.calls.map(([type]) => type)).toEqual(["blur"]);
    page.dispatchEvent(inputEvent("pointerup", { pointerId: 7, clientX: 240 }));
    page.dispatchEvent(inputEvent("pointercancel", { pointerId: 7 }));
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    surface.dispatchEvent(new Event("blur"));
    expect(choose).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
