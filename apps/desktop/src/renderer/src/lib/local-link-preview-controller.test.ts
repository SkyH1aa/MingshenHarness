import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type LocalLinkPreviewTarget,
  registerLocalLinkPreview,
} from "./local-link-preview-controller";

class TestElement extends EventTarget {
  parent: TestElement | null = null;
  isConnected = true;
  textContent = "Actual workflow source";
  attributes = new Map<string, string>();
  rect = { left: 40, top: 80, width: 120, height: 24 };
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  closest<T>(): T | null {
    return this.hasAttribute("href") ? (this as unknown as T) : (this.parent?.closest<T>() ?? null);
  }
  contains(other: TestElement): boolean {
    return other === this || Boolean(other.parent && this.contains(other.parent));
  }
  getBoundingClientRect() {
    return {
      ...this.rect,
      bottom: this.rect.top + this.rect.height,
      right: this.rect.left + this.rect.width,
    };
  }
}
class TestIntersection {
  static instances: TestIntersection[] = [];
  disconnect = vi.fn();
  observe = vi.fn();
  constructor(
    readonly callback: (entries: Pick<IntersectionObserverEntry, "isIntersecting">[]) => void,
  ) {
    TestIntersection.instances.push(this);
  }
  emit(isIntersecting: boolean): void {
    this.callback([{ isIntersecting }]);
  }
}
class TestMutation {
  static instances: TestMutation[] = [];
  disconnect = vi.fn();
  observe = vi.fn();
  constructor(readonly callback: () => void) {
    TestMutation.instances.push(this);
  }
}

describe("local link preview event lifecycle", () => {
  let node: TestElement;
  let anchor: TestElement;
  let page: EventTarget & { activeElement: TestElement | null; hidden: boolean };
  let surface: EventTarget & { innerWidth: number; innerHeight: number };
  let frames: Map<number, FrameRequestCallback>;
  let update: ReturnType<typeof vi.fn<(value: LocalLinkPreviewTarget | null) => void>>;
  let cleanup: () => void;
  const fire = (type: string, target = anchor, relatedTarget: TestElement | null = null): void => {
    const event = new Event(type);
    Object.defineProperties(event, {
      target: { value: target },
      relatedTarget: { value: relatedTarget },
    });
    node.dispatchEvent(event);
  };
  const flush = (): void => {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback(0);
  };
  const focus = (): void => {
    page.activeElement = anchor;
    fire("focusin");
    flush();
  };
  const current = (): LocalLinkPreviewTarget | null | undefined => update.mock.lastCall?.[0];

  beforeEach(() => {
    TestIntersection.instances = [];
    TestMutation.instances = [];
    node = new TestElement();
    anchor = new TestElement();
    anchor.parent = node;
    anchor.setAttribute("href", "https://example.com/actual-workflow");
    page = Object.assign(new EventTarget(), { activeElement: null, hidden: false });
    surface = Object.assign(new EventTarget(), { innerWidth: 800, innerHeight: 600 });
    frames = new Map();
    let sequence = 0;
    Object.assign(surface, {
      requestAnimationFrame: vi.fn((callback: FrameRequestCallback) => {
        frames.set(++sequence, callback);
        return sequence;
      }),
      cancelAnimationFrame: vi.fn((id: number) => frames.delete(id)),
    });
    vi.stubGlobal("window", surface);
    vi.stubGlobal("document", page);
    vi.stubGlobal("Node", TestElement);
    vi.stubGlobal("Element", TestElement);
    vi.stubGlobal("IntersectionObserver", TestIntersection);
    vi.stubGlobal("MutationObserver", TestMutation);
    vi.stubGlobal("fetch", vi.fn());
    update = vi.fn();
    cleanup = registerLocalLinkPreview(node as unknown as HTMLElement, "preview-id", update);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("retains a focused actual link through auto-scroll and coalesces relocation to one frame", () => {
    focus();
    expect(current()).toMatchObject({ left: 40, top: 112 });
    expect(anchor.getAttribute("aria-describedby")).toBe("preview-id");
    anchor.rect.top = 260;
    anchor.rect.left = 620;
    for (let index = 0; index < 40; index += 1) surface.dispatchEvent(new Event("scroll"));
    expect(frames.size).toBe(1);
    expect(current()).not.toBeNull();
    flush();
    expect(current()).toMatchObject({ left: 452, top: 292 });
    expect(update).toHaveBeenCalledTimes(2);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("waits for focus default scrolling before measuring an initially offscreen link", () => {
    anchor.rect.top = 900;
    page.activeElement = anchor;
    fire("focusin");
    expect(update).not.toHaveBeenCalled();
    anchor.rect.top = 100;
    surface.dispatchEvent(new Event("scroll"));
    flush();
    expect(current()).toMatchObject({ top: 132 });
  });

  it("does not dismiss keyboard focus when automatic scrolling also emits pointerout", () => {
    focus();
    fire("pointerout");
    expect(current()).not.toBeNull();
    expect(anchor.getAttribute("aria-describedby")).toBe("preview-id");
  });

  it("retains pointer dismissal and promotes the same link from pointer to keyboard", () => {
    fire("pointerover");
    expect(current()).not.toBeNull();
    surface.dispatchEvent(new Event("scroll"));
    expect(current()).toBeNull();
    fire("pointerover");
    focus();
    surface.dispatchEvent(new Event("scroll"));
    flush();
    expect(current()).not.toBeNull();
  });

  it("switches keyboard focus to a pointer link and ignores stale callbacks after reopening", () => {
    focus();
    const previousIntersection = TestIntersection.instances[0];
    const next = new TestElement();
    next.parent = node;
    next.setAttribute("href", "https://example.com/pointer-source");
    fire("pointerover", next);
    expect(current()?.metadata.path).toBe("/pointer-source");
    expect(anchor.getAttribute("aria-describedby")).toBeNull();
    fire("pointerout", next);
    expect(current()).toBeNull();
    focus();
    previousIntersection?.emit(false);
    expect(current()?.metadata.path).toBe("/actual-workflow");
    expect(anchor.getAttribute("aria-describedby")).toBe("preview-id");
  });

  it("has no idle observers or pending frame before a real eligible link is entered", () => {
    expect(TestMutation.instances).toHaveLength(0);
    expect(TestIntersection.instances).toHaveLength(0);
    expect(frames.size).toBe(0);
    surface.dispatchEvent(new Event("scroll"));
    surface.dispatchEvent(new Event("resize"));
    expect(update).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["focusout", "blur", "escape", "offscreen", "intersection", "unmount", "hidden"])(
    "restores descriptions and cancels pending relocation after %s",
    (reason) => {
      anchor.setAttribute("aria-describedby", "existing-help");
      focus();
      surface.dispatchEvent(new Event("scroll"));
      expect(frames.size).toBe(1);
      if (reason === "focusout") {
        page.activeElement = null;
        fire("focusout");
      }
      if (reason === "blur") surface.dispatchEvent(new Event("blur"));
      if (reason === "escape") {
        const event = new Event("keydown");
        Object.defineProperty(event, "key", { value: "Escape" });
        surface.dispatchEvent(event);
      }
      if (reason === "offscreen") {
        anchor.rect.top = 800;
        flush();
      }
      if (reason === "intersection") TestIntersection.instances[0]?.emit(false);
      if (reason === "unmount") {
        anchor.isConnected = false;
        TestMutation.instances[0]?.callback();
      }
      if (reason === "hidden") {
        page.hidden = true;
        page.dispatchEvent(new Event("visibilitychange"));
      }
      expect(current()).toBeNull();
      expect(frames.size).toBe(0);
      expect(anchor.getAttribute("aria-describedby")).toBe("existing-help");
      expect(TestIntersection.instances[0]?.disconnect).toHaveBeenCalledTimes(1);
      expect(TestMutation.instances[0]?.disconnect).toHaveBeenCalledTimes(1);
    },
  );

  it("removes listeners on cleanup and never registers observers for file links", () => {
    anchor.setAttribute("data-mingshen-file", "true");
    focus();
    expect(update).not.toHaveBeenCalled();
    expect(TestIntersection.instances).toHaveLength(0);
    anchor.removeAttribute("data-mingshen-file");
    focus();
    cleanup();
    update.mockClear();
    fire("focusin");
    fire("pointerover");
    surface.dispatchEvent(new Event("scroll"));
    expect(frames.size).toBe(0);
    expect(update).not.toHaveBeenCalled();
  });
});
