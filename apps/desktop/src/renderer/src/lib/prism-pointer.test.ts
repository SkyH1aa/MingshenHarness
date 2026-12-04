import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  prismChromeTargetSelector,
  prismProtectedSelector,
  registerPrismPointer,
} from "./prism-pointer";

const targetSelector =
  ':root[data-interface-style="orbit"] .chat-view[data-workspace-home="true"] [data-prism-glass]';

class TestElement extends EventTarget {
  parentElement: TestElement | null = null;
  dataset: Record<string, string> = {};
  properties = new Map<string, string>();
  style = {
    setProperty: vi.fn((name: string, value: string) => this.properties.set(name, value)),
    removeProperty: vi.fn((name: string) => this.properties.delete(name)),
  };
  isConnected = true;
  prism = false;
  shellButton = false;
  running = false;
  inHome = true;
  disabled = false;
  hovered = false;
  hidden = false;
  protectedSurface = false;
  ariaDisabled = false;
  getBoundingClientRect = vi.fn(() => ({ left: 10, top: 20, width: 200, height: 100 }));

  matches(selector: string): boolean {
    if (selector === targetSelector) return this.prism && this.inHome;
    if (selector === ":disabled") return this.disabled;
    if (selector === ":hover") return this.hovered;
    if (selector === `[data-prism-glass], ${prismChromeTargetSelector}`)
      return this.prism || this.shellButton;
    if (selector === prismChromeTargetSelector) return this.shellButton;
    if (selector === prismProtectedSelector) return this.protectedSurface;
    if (selector === '[data-run-state="running"]') return this.running;
    if (selector === "[hidden], [inert]") return this.hidden;
    return false;
  }

  getAttribute(name: string): string | null {
    return name === "aria-disabled" && this.ariaDisabled ? "true" : null;
  }

  closest(selector: string): TestElement | null {
    return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null);
  }

  contains(target: TestElement): boolean {
    return (
      this === target || (target.parentElement !== null && this.contains(target.parentElement))
    );
  }
}

class TestDocument extends EventTarget {
  documentElement = new TestElement();
  hidden = false;
}

class TestMedia extends EventTarget {
  constructor(public matches = false) {
    super();
  }
}

class TestObserver {
  static instances: TestObserver[] = [];
  observations: Array<{ target: TestElement; options: MutationObserverInit }> = [];
  disconnect = vi.fn(() => {
    this.observations = [];
  });

  constructor(readonly callback: (records: MutationRecord[]) => void) {
    TestObserver.instances.push(this);
  }

  observe(target: TestElement, options: MutationObserverInit): void {
    this.observations.push({ target, options });
  }
}

describe("desktop prism pointer", () => {
  let page: TestDocument;
  let surface: EventTarget;
  let target: TestElement;
  let child: TestElement;
  let home: TestElement;
  let finePointer: TestMedia;
  let reducedMotion: TestMedia;
  let flatMaterial: TestMedia;
  let frames: Map<number, FrameRequestCallback>;
  let requestFrame: ReturnType<typeof vi.fn>;
  let cancelFrame: ReturnType<typeof vi.fn>;
  let cleanup: (() => void) | undefined;

  const fire = (name: string, fields: Record<string, unknown> = {}): void => {
    const event = new Event(name);
    for (const [key, value] of Object.entries(fields)) {
      Object.defineProperty(event, key, { value });
    }
    surface.dispatchEvent(event);
  };
  const move = (eventTarget: unknown = child, pointerType = "mouse", x = 70, y = 60): void =>
    fire("pointermove", { target: eventTarget, pointerType, clientX: x, clientY: y });
  const flush = (): void => {
    const pending = [...frames.values()];
    frames.clear();
    for (const callback of pending) callback(0);
  };
  const start = (): void => {
    cleanup = registerPrismPointer();
  };
  const expectCleared = (): void => {
    expect(target.dataset.prismLit).toBeUndefined();
    expect(target.properties.has("--prism-x")).toBe(false);
    expect(target.properties.has("--prism-y")).toBe(false);
    expect(frames.size).toBe(0);
  };

  beforeEach(() => {
    TestObserver.instances = [];
    page = new TestDocument();
    page.documentElement.dataset.interfaceStyle = "orbit";
    surface = new EventTarget();
    home = new TestElement();
    home.parentElement = page.documentElement;
    target = new TestElement();
    target.prism = true;
    target.parentElement = home;
    child = new TestElement();
    child.parentElement = target;
    finePointer = new TestMedia(true);
    reducedMotion = new TestMedia();
    flatMaterial = new TestMedia();
    frames = new Map();
    let frameId = 0;
    requestFrame = vi.fn((callback: FrameRequestCallback) => {
      frames.set(++frameId, callback);
      return frameId;
    });
    cancelFrame = vi.fn((id: number) => frames.delete(id));
    Object.assign(surface, {
      matchMedia: (query: string) =>
        query.includes("pointer: fine")
          ? finePointer
          : query.includes("forced-colors")
            ? flatMaterial
            : reducedMotion,
      requestAnimationFrame: requestFrame,
      cancelAnimationFrame: cancelFrame,
    });
    vi.stubGlobal("Element", TestElement);
    vi.stubGlobal("Node", TestElement);
    vi.stubGlobal("MutationObserver", TestObserver);
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", surface);
  });

  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
    vi.unstubAllGlobals();
  });

  it("paints only the latest local coordinates in a single event-driven frame", () => {
    start();
    move(child, "mouse", 30, 40);
    move(child, "mouse", 90.4, 80.6);
    expect(requestFrame).toHaveBeenCalledTimes(1);
    expect(target.getBoundingClientRect).not.toHaveBeenCalled();
    expect(target.style.setProperty).not.toHaveBeenCalled();
    flush();
    expect(target.getBoundingClientRect).toHaveBeenCalledTimes(1);
    expect(target.properties.get("--prism-x")).toBe("80px");
    expect(target.properties.get("--prism-y")).toBe("61px");
    expect(target.dataset.prismLit).toBe("");
    expect(frames.size).toBe(0);
    flush();
    expect(target.getBoundingClientRect).toHaveBeenCalledTimes(1);
  });

  it("ignores non-home targets and the existing sidebar spotlight", () => {
    start();
    move(new TestElement());
    move({});
    target.inHome = false;
    move();
    target.inHome = true;
    target.disabled = true;
    move();
    target.disabled = false;
    home.hidden = true;
    move();
    expect(requestFrame).not.toHaveBeenCalled();
    expect(target.getBoundingClientRect).not.toHaveBeenCalled();
  });

  it("lights an opted-in workbench button outside the home and releases it when the run starts", () => {
    start();
    target.inHome = false;
    target.prism = false;
    target.shellButton = true;
    move();
    flush();
    expect(target.dataset.prismLit).toBe("");
    expect(target.getBoundingClientRect).toHaveBeenCalledTimes(1);
    home.running = true;
    TestObserver.instances[0]?.callback([{ type: "attributes" } as MutationRecord]);
    move();
    flush();
    expectCleared();
    expect(target.getBoundingClientRect).toHaveBeenCalledTimes(1);
  });

  it("never measures protected reading, Diff, approval or aria-disabled chrome", () => {
    start();
    target.inHome = false;
    target.prism = false;
    target.shellButton = true;
    home.protectedSurface = true;
    move();
    flush();
    expect(requestFrame).not.toHaveBeenCalled();
    home.protectedSurface = false;
    target.ariaDisabled = true;
    move();
    flush();
    expect(requestFrame).not.toHaveBeenCalled();
    expect(target.getBoundingClientRect).not.toHaveBeenCalled();
    target.ariaDisabled = false;
    move();
    flush();
    expect(target.dataset.prismLit).toBe("");
    home.protectedSurface = true;
    TestObserver.instances[0]?.callback([{ type: "attributes" } as MutationRecord]);
    expectCleared();
  });

  it.each(["simple", "motion", "page", "document", "coarse", "reduced", "flat", "touch"])(
    "does not schedule or measure for the %s gate",
    (gate) => {
      start();
      if (gate === "simple") page.documentElement.dataset.interfaceStyle = "simple";
      if (gate === "motion") page.documentElement.dataset.motion = "off";
      if (gate === "page") page.documentElement.dataset.pageVisible = "false";
      if (gate === "document") page.hidden = true;
      if (gate === "coarse") finePointer.matches = false;
      if (gate === "reduced") reducedMotion.matches = true;
      if (gate === "flat") flatMaterial.matches = true;
      move(child, gate === "touch" ? "touch" : "mouse");
      expect(requestFrame).not.toHaveBeenCalled();
      expect(target.getBoundingClientRect).not.toHaveBeenCalled();
      expect(target.style.setProperty).not.toHaveBeenCalled();
    },
  );

  it("rechecks preferences and connection before the queued frame", () => {
    start();
    move();
    reducedMotion.matches = true;
    flush();
    expect(target.getBoundingClientRect).not.toHaveBeenCalled();
    expectCleared();
    reducedMotion.matches = false;
    move();
    target.isConnected = false;
    flush();
    expect(target.getBoundingClientRect).not.toHaveBeenCalled();
    expectCleared();
  });

  it("clears the previous target immediately when moving to another prism", () => {
    start();
    move();
    flush();
    const next = new TestElement();
    next.prism = true;
    next.parentElement = home;
    move(next);
    expect(target.dataset.prismLit).toBeUndefined();
    expect(target.properties.size).toBe(0);
    expect(next.getBoundingClientRect).not.toHaveBeenCalled();
    flush();
    expect(next.dataset.prismLit).toBe("");
    expect(frames.size).toBe(0);
  });

  it("preserves light within the target and clears it on leave, blur and touch", () => {
    start();
    move();
    flush();
    fire("pointerout", { relatedTarget: child });
    expect(target.dataset.prismLit).toBe("");
    fire("pointerout", { relatedTarget: null });
    expectCleared();
    for (const name of ["blur", "pointerleave", "pointercancel"]) {
      move();
      flush();
      fire(name);
      expectCleared();
    }
    move();
    flush();
    fire("pointerdown", { pointerType: "touch" });
    expectCleared();
    move();
    move(new TestElement());
    expect(cancelFrame).toHaveBeenCalled();
    expectCleared();
  });

  it("reacts to media, root preference and page visibility changes without another move", () => {
    start();
    for (const media of [finePointer, reducedMotion, flatMaterial]) {
      move();
      flush();
      media.dispatchEvent(new Event("change"));
      expectCleared();
    }
    move();
    flush();
    TestObserver.instances[1]?.callback([]);
    expectCleared();
    move();
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    expectCleared();
  });

  it("observes only direct ancestors while hovered and clears detached or invalid home targets", () => {
    start();
    const removalObserver = TestObserver.instances[0];
    expect(removalObserver?.observations).toHaveLength(0);
    move();
    flush();
    expect(removalObserver?.observations.map(({ target: observed }) => observed)).toEqual([
      target,
      home,
      page.documentElement,
    ]);
    for (const observer of TestObserver.instances) {
      expect(observer.observations.every(({ options }) => !options.subtree)).toBe(true);
    }
    target.isConnected = false;
    removalObserver?.callback([]);
    expectCleared();
    expect(removalObserver?.observations).toHaveLength(0);
    target.isConnected = true;
    move();
    flush();
    target.inHome = false;
    removalObserver?.callback([]);
    expectCleared();
  });

  it("refreshes the direct ancestor watch after reparenting without measuring on mutations", () => {
    start();
    move();
    flush();
    const newParent = new TestElement();
    newParent.parentElement = home;
    target.parentElement = newParent;
    const removalObserver = TestObserver.instances[0];
    removalObserver?.callback([{ type: "childList" } as MutationRecord]);
    expect(removalObserver?.observations.map(({ target: observed }) => observed)).toEqual([
      target,
      newParent,
      home,
      page.documentElement,
    ]);
    expect(target.getBoundingClientRect).toHaveBeenCalledTimes(1);
    removalObserver?.callback([{ type: "attributes" } as MutationRecord]);
    expectCleared();
    expect(target.getBoundingClientRect).toHaveBeenCalledTimes(1);
  });

  it("does not light a zero-sized target and clamps coordinates within a visible target", () => {
    start();
    target.getBoundingClientRect.mockReturnValueOnce({ left: 0, top: 0, width: 0, height: 0 });
    move();
    flush();
    expectCleared();
    move(child, "mouse", -100, 1000);
    flush();
    expect(target.properties.get("--prism-x")).toBe("0px");
    expect(target.properties.get("--prism-y")).toBe("100px");
  });

  it("keeps a stationary reflection when unrelated workbench attributes update", () => {
    start();
    move();
    flush();
    target.hovered = true;
    TestObserver.instances[0]?.callback([{ type: "attributes" } as MutationRecord]);
    expect(target.dataset.prismLit).toBe("");
    expect(target.getBoundingClientRect).toHaveBeenCalledTimes(1);
  });

  it("registers once and fully removes listeners, pending work and observers on disposal", () => {
    start();
    expect(registerPrismPointer()).toBe(cleanup);
    move();
    expect(requestFrame).toHaveBeenCalledTimes(1);
    cleanup?.();
    expectCleared();
    expect(TestObserver.instances.every((observer) => observer.observations.length === 0)).toBe(
      true,
    );
    move();
    expect(requestFrame).toHaveBeenCalledTimes(1);
    cleanup?.();
    start();
    move();
    expect(requestFrame).toHaveBeenCalledTimes(2);
  });
});
