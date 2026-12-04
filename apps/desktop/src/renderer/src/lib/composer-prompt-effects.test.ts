import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMPOSER_PLACEHOLDER_DELAY,
  COMPOSER_VANISH_DURATION,
  mountComposerPromptEffects,
} from "./composer-prompt-effects";

class TestElement extends EventTarget {
  dataset: Record<string, string> = {};
  hidden = false;
  disabled = false;
  value = "";
  textContent = "";
  clientLeft = 1;
  clientTop = 1;
  clientWidth = 500;
  children: TestElement[] = [];
  style = { left: "", right: "", top: "", width: "", setProperty: vi.fn() };
  parent: TestElement | undefined;
  closest = () => this.parent;
  bounds = { left: 20, top: 40, right: 520 };
  get firstChild() {
    return this.children[0];
  }
  getBoundingClientRect() {
    return this.bounds;
  }
  removeAttribute(name: string) {
    if (name === "data-placeholder-cycle") delete this.dataset.placeholderCycle;
  }
  append(...children: TestElement[]) {
    this.children.push(...children);
  }
  replaceChildren(...children: TestElement[]) {
    this.children = children.flatMap((child) =>
      child instanceof TestFragment ? child.children : [child],
    );
  }
}
class TestFragment extends TestElement {}
class TestMedia extends EventTarget {
  matches = false;
}
class TestIntersection {
  static current: TestIntersection;
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(readonly callback: IntersectionObserverCallback) {
    TestIntersection.current = this;
  }
  deliver(target: unknown, isIntersecting = true) {
    this.callback(
      [
        { target, isIntersecting, intersectionRatio: isIntersecting ? 1 : 0 },
      ] as IntersectionObserverEntry[],
      this as unknown as IntersectionObserver,
    );
  }
}
class TestMutation {
  static current: TestMutation;
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(readonly callback: () => void) {
    TestMutation.current = this;
  }
}
class TestResize {
  observe = vi.fn();
  disconnect = vi.fn();
}

describe("bounded native-composer prompt effects", () => {
  let root: TestElement;
  let field: TestElement;
  let placeholder: TestElement;
  let vanished: TestElement;
  let page: EventTarget & { hidden: boolean };
  let flat: TestMedia;

  beforeEach(() => {
    vi.useFakeTimers();
    root = new TestElement();
    root.dataset = { interfaceStyle: "simple", motion: "full", pageVisible: "true" };
    field = new TestElement();
    field.parent = new TestElement();
    placeholder = new TestElement();
    vanished = new TestElement();
    flat = new TestMedia();
    page = Object.assign(new EventTarget(), {
      hidden: false,
      documentElement: root,
      createElement: () => new TestElement(),
      createDocumentFragment: () => new TestFragment(),
    });
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", {
      matchMedia: () => flat,
      getComputedStyle: () => ({
        paddingLeft: "12px",
        paddingRight: "12px",
        paddingTop: "10px",
        fontFamily: "system-ui",
        fontSize: "14px",
        fontWeight: "400",
        lineHeight: "22px",
      }),
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
    vi.stubGlobal("IntersectionObserver", TestIntersection);
    vi.stubGlobal("MutationObserver", TestMutation);
    vi.stubGlobal("ResizeObserver", TestResize);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const mount = (prompts = ["original", "second", "third"]) =>
    mountComposerPromptEffects(
      field as unknown as HTMLTextAreaElement,
      placeholder as unknown as HTMLElement,
      vanished as unknown as HTMLElement,
      prompts,
    );

  it.each(["simple", "orbit"])(
    "cycles only the empty visible idle %s field once, with one timer",
    (style) => {
      root.dataset.interfaceStyle = style;
      const effect = mount();
      effect.setIdle(true);
      expect(placeholder.hidden).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      TestIntersection.current.deliver(field);
      expect(placeholder.firstChild?.textContent).toBe("original");
      expect(placeholder.children[1]?.children.map((dot) => dot.dataset.active)).toEqual([
        "true",
        "false",
        "false",
      ]);
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(COMPOSER_PLACEHOLDER_DELAY);
      expect(placeholder.firstChild?.textContent).toBe("second");
      expect(placeholder.children[1]?.children.map((dot) => dot.dataset.active)).toEqual([
        "false",
        "true",
        "false",
      ]);
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(COMPOSER_PLACEHOLDER_DELAY * 2);
      expect(placeholder.firstChild?.textContent).toBe("original");
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(60000);
      expect(placeholder.firstChild?.textContent).toBe("original");
      effect.dispose();
      expect(field.dataset.placeholderCycle).toBeUndefined();
    },
  );

  it("cancels rotation while typing, composing, running or outside the viewport", () => {
    const effect = mount();
    TestIntersection.current.deliver(field);
    effect.setIdle(true);
    field.value = "草稿";
    field.dispatchEvent(new Event("input"));
    expect(placeholder.hidden).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    field.value = "";
    field.dispatchEvent(new Event("compositionstart"));
    expect(vi.getTimerCount()).toBe(0);
    field.dispatchEvent(new Event("compositionend"));
    expect(vi.getTimerCount()).toBe(1);
    effect.setIdle(false);
    expect(vi.getTimerCount()).toBe(0);
    effect.setIdle(true);
    TestIntersection.current.deliver(field, false);
    expect(vi.getTimerCount()).toBe(0);
    effect.dispose();
  });

  it("anchors both effect layers to responsive field edges without retaining a pixel width", () => {
    const composer = new TestElement();
    field.parent = composer;
    composer.bounds = { left: 0, top: 20, right: 920 };
    field.bounds = { left: 16, top: 60, right: 904 };
    placeholder.style.width = "887px";
    vanished.style.width = "887px";
    const effect = mount();
    TestIntersection.current.deliver(field);
    effect.setIdle(true);
    for (const layer of [placeholder, vanished]) {
      expect(layer.style.left).toBe("27px");
      expect(layer.style.right).toBe("27px");
      expect(layer.style.width).toBe("");
    }
    // Reproduce home max-width contraction before any resize notification.
    composer.bounds.right = 748;
    field.bounds.right = 732;
    for (const layer of [placeholder, vanished]) {
      const available =
        composer.bounds.right -
        composer.bounds.left -
        composer.clientLeft * 2 -
        Number.parseFloat(layer.style.left) -
        Number.parseFloat(layer.style.right);
      expect(available).toBe(field.bounds.right - field.bounds.left - 24);
      expect(layer.style.width).toBe("");
    }
    effect.accepted("submitted message");
    vi.advanceTimersByTime(0);
    expect(vanished.dataset.state).toBe("vanishing");
    expect(vanished.style.right).toBe("27px");
    expect(vanished.style.width).toBe("");
    effect.dispose();
  });

  it.each(["hidden", "motion", "page", "flat"])("cancels both effects for the %s gate", (gate) => {
    const effect = mount();
    TestIntersection.current.deliver(field);
    effect.setIdle(true);
    effect.accepted("submitted message");
    vi.advanceTimersByTime(0);
    expect(vanished.dataset.state).toBe("vanishing");
    if (gate === "hidden") {
      page.hidden = true;
      page.dispatchEvent(new Event("visibilitychange"));
    } else if (gate === "flat") {
      flat.matches = true;
      flat.dispatchEvent(new Event("change"));
    } else {
      root.dataset[gate === "motion" ? "motion" : "pageVisible"] =
        gate === "motion" ? "off" : "false";
      TestMutation.current.callback();
    }
    expect(vanished.hidden).toBe(true);
    expect(vanished.children).toHaveLength(0);
    expect(placeholder.hidden).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    effect.dispose();
  });

  it("shows one bounded accepted-text feedback while running, then removes all text and timers", () => {
    const effect = mount();
    TestIntersection.current.deliver(field);
    effect.setIdle(false);
    const grapheme = "\u{1f469}\u200d\u{1f4bb}";
    const text = `${grapheme.repeat(200)}\nsecond private line`;
    effect.accepted(text);
    expect(vanished.hidden).toBe(true);
    vi.advanceTimersByTime(0);
    expect(vanished.dataset.state).toBe("vanishing");
    expect(field.dataset.placeholderCycle).toBe("vanishing");
    effect.setIdle(false);
    expect(field.dataset.placeholderCycle).toBe("vanishing");
    expect(vanished.children).toHaveLength(12);
    expect(vanished.children.map((part) => part.textContent).join("")).toBe(grapheme.repeat(96));
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(COMPOSER_VANISH_DURATION);
    expect(vanished.dataset.state).toBe("idle");
    expect(field.dataset.placeholderCycle).toBeUndefined();
    expect(vanished.hidden).toBe(true);
    expect(vanished.children).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    effect.dispose();
  });

  it("keeps submitted HTML inert and never reflects the next draft", () => {
    const effect = mount();
    TestIntersection.current.deliver(field);
    effect.accepted("<img src=x onerror=alert(1)>\nsecond line");
    vi.advanceTimersByTime(0);
    expect(vanished.children.map((part) => part.textContent).join("")).toBe(
      "<img src=x onerror=alert(1)>",
    );
    field.value = "new draft";
    field.dispatchEvent(new Event("input"));
    expect(vanished.children).toHaveLength(0);
    effect.accepted("stale submitted text");
    vi.advanceTimersByTime(0);
    expect(vanished.hidden).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    effect.dispose();
  });

  it("disposes pending feedback, listeners and observers on session switch", () => {
    const effect = mount();
    TestIntersection.current.deliver(field);
    effect.setIdle(true);
    effect.accepted("submitted");
    effect.dispose();
    vi.advanceTimersByTime(60000);
    expect(vanished.children).toHaveLength(0);
    expect(placeholder.hidden).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(TestIntersection.current.disconnect).toHaveBeenCalledOnce();
    expect(TestMutation.current.disconnect).toHaveBeenCalledOnce();
  });

  it("leaves native placeholder intact when no suggestions are supplied", () => {
    const effect = mount([]);
    effect.setIdle(true);
    effect.accepted("text");
    expect(field.dataset.placeholderCycle).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    effect.dispose();
  });
});
