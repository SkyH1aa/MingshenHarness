import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountHomeTypewriter } from "./home-typewriter";

const lifecycle = vi.hoisted(() => ({
  update: undefined as
    | undefined
    | ((state: "running" | "economy" | "paused", source: "ac" | "battery" | "unknown") => void),
  unmount: vi.fn(),
}));
vi.mock("./orbit-flow-lifecycle", () => ({
  mountOrbitFlow: (_element: unknown, callback: typeof lifecycle.update) => {
    lifecycle.update = callback;
    return lifecycle.unmount;
  },
}));

class TestMedia extends EventTarget {
  matches = false;
}

class TestObserver {
  static all: TestObserver[] = [];
  target: unknown;
  disconnect = vi.fn(() => {
    this.target = undefined;
  });
  constructor(readonly callback: () => void) {
    TestObserver.all.push(this);
  }
  observe(target: unknown) {
    this.target = target;
  }
  static deliver(target: unknown) {
    for (const observer of TestObserver.all) {
      if (observer.target === target) observer.callback();
    }
  }
}

class TestIntersectionObserver {
  static all: TestIntersectionObserver[] = [];
  target: unknown;
  disconnect = vi.fn(() => {
    this.target = undefined;
  });
  constructor(readonly callback: IntersectionObserverCallback) {
    TestIntersectionObserver.all.push(this);
  }
  observe(target: unknown) {
    this.target = target;
  }
  deliver(isIntersecting: boolean, intersectionRatio = isIntersecting ? 1 : 0) {
    this.callback(
      [{ target: this.target, isIntersecting, intersectionRatio }] as IntersectionObserverEntry[],
      this as unknown as IntersectionObserver,
    );
  }
}

describe("local home title typing loop", () => {
  let root: { dataset: Record<string, string> };
  let page: EventTarget & { hidden: boolean };
  let media: TestMedia;
  let composer: { value: string };
  let view: EventTarget & {
    dataset: Record<string, string>;
    querySelector: (selector: string) => typeof composer | null;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    TestObserver.all = [];
    TestIntersectionObserver.all = [];
    root = { dataset: { interfaceStyle: "orbit", orbitBackground: "dynamic" } };
    page = Object.assign(new EventTarget(), { hidden: false, documentElement: root });
    media = new TestMedia();
    lifecycle.update = undefined;
    lifecycle.unmount.mockClear();
    composer = { value: "" };
    view = Object.assign(new EventTarget(), {
      dataset: { runState: "idle" } as Record<string, string>,
      querySelector: (selector: string) => (selector === ".composer textarea" ? composer : null),
    });
    vi.stubGlobal("MutationObserver", TestObserver);
    vi.stubGlobal("IntersectionObserver", TestIntersectionObserver);
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", {
      matchMedia: () => media,
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const mount = (
    title: string,
    enabled?: boolean,
    options?: Parameters<typeof mountHomeTypewriter>[3],
  ) => {
    let textContent = title;
    const writes: string[] = [];
    const element = {
      dataset: {} as Record<string, string>,
      closest: () => view,
      get textContent() {
        return textContent;
      },
      set textContent(value: string) {
        textContent = value;
        writes.push(value);
      },
    };
    const dispose = mountHomeTypewriter(element as unknown as HTMLElement, title, enabled, options);
    return { element, writes, dispose };
  };

  const activate = (
    state: "running" | "economy" | "paused" = "running",
    source: "ac" | "battery" | "unknown" = "ac",
  ) => lifecycle.update?.(state, source);

  const enterViewport = () => TestIntersectionObserver.all.at(-1)?.deliver(true);

  const begin = () => {
    activate();
    enterViewport();
    vi.advanceTimersByTime(450);
  };

  const expectSettled = (mounted: ReturnType<typeof mount>, title: string) => {
    expect(mounted.element.textContent).toBe(title);
    expect(mounted.element.dataset.titleIntro).toBe("settled");
    expect(mounted.element.dataset.titlePhase).toBe("settled");
    expect(vi.getTimerCount()).toBe(0);
  };

  it("keeps the full title until flow and viewport gates permit its 450ms introduction", () => {
    const mounted = mount("你好");
    expectSettled(mounted, "你好");
    activate();
    vi.advanceTimersByTime(1000);
    expectSettled(mounted, "你好");
    enterViewport();
    expect(mounted.element.dataset.titlePhase).toBe("waiting");
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(449);
    expect(mounted.element.textContent).toBe("你好");
    vi.advanceTimersByTime(1);
    expect(mounted.element.textContent).toBe("");
    expect(mounted.element.dataset.titleIntro).toBe("active");
    expect(mounted.element.dataset.titlePhase).toBe("typing");
    vi.advanceTimersByTime(69);
    expect(mounted.element.textContent).toBe("");
    vi.advanceTimersByTime(1);
    expect(mounted.element.textContent).toBe("你");
    expect(vi.getTimerCount()).toBe(1);
    mounted.dispose();
    expectSettled(mounted, "你好");
  });

  it("types, holds, deletes and restarts two complete grapheme cycles with only one timer", () => {
    const graphemes = ["你", "👩‍💻", "é", "🇨🇳"];
    const title = graphemes.join("");
    const mounted = mount(title);
    begin();
    for (let cycle = 0; cycle < 2; cycle++) {
      for (let count = 1; count <= graphemes.length; count++) {
        if (cycle === 0 || count > 1) vi.advanceTimersByTime(70);
        expect(mounted.element.textContent).toBe(graphemes.slice(0, count).join(""));
        expect(vi.getTimerCount()).toBe(1);
      }
      expect(mounted.element.dataset.titleIntro).toBe("complete");
      expect(mounted.element.dataset.titlePhase).toBe("holding");
      expect(mounted.element.dataset.titleCycles).toBe(String(cycle));
      vi.advanceTimersByTime(1799);
      expect(mounted.element.textContent).toBe(title);
      vi.advanceTimersByTime(1);
      expect(mounted.element.textContent).toBe(graphemes.slice(0, -1).join(""));
      expect(mounted.element.dataset.titleIntro).toBe("active");
      expect(mounted.element.dataset.titlePhase).toBe("deleting");
      for (let count = graphemes.length - 2; count >= 0; count--) {
        vi.advanceTimersByTime(44);
        expect(mounted.element.textContent).toBe(graphemes.slice(0, count + 1).join(""));
        vi.advanceTimersByTime(1);
        expect(mounted.element.textContent).toBe(graphemes.slice(0, count).join(""));
        expect(vi.getTimerCount()).toBe(1);
      }
      expect(mounted.element.dataset.titleCycles).toBe(String(cycle + 1));
      expect(mounted.element.dataset.titlePhase).toBe("waiting");
      vi.advanceTimersByTime(649);
      expect(mounted.element.textContent).toBe("");
      vi.advanceTimersByTime(1);
      expect(mounted.element.textContent).toBe(graphemes[0]);
      expect(mounted.element.dataset.titlePhase).toBe("typing");
    }
    const prefixes = new Set(graphemes.map((_, index) => graphemes.slice(0, index + 1).join("")));
    expect(mounted.writes.every((value) => value === "" || prefixes.has(value))).toBe(true);
    mounted.dispose();
    expectSettled(mounted, title);
  });

  it("keeps long titles within forty reveal updates without splitting complete graphemes", () => {
    const grapheme = "👩‍💻";
    const title = grapheme.repeat(97);
    const mounted = mount(title);
    begin();
    let previous = 0;
    let updates = 0;
    while (mounted.element.dataset.titlePhase === "typing" && updates <= 40) {
      vi.advanceTimersByTime(70);
      const segments = Array.from(
        new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
          mounted.element.textContent,
        ),
        (value) => value.segment,
      );
      expect(segments.every((value) => value === grapheme)).toBe(true);
      expect(segments.length).toBeGreaterThan(previous);
      previous = segments.length;
      updates++;
      expect(vi.getTimerCount()).toBe(1);
    }
    expect(updates).toBeLessThanOrEqual(40);
    expect(mounted.element.textContent).toBe(title);
    expect(mounted.element.dataset.titlePhase).toBe("holding");
    mounted.dispose();
  });

  it.each([
    "interface",
    "motion",
    "page",
    "visibility",
    "display",
    "static background",
    "input",
    "run state",
    "flow",
    "battery economy",
    "viewport",
  ])("clears pending work and restarts a fresh loop after the %s gate recovers", (gate) => {
    const title = "从一句目标开始";
    const mounted = mount(title);
    begin();
    vi.advanceTimersByTime(70);
    expect(mounted.element.textContent).toBe("从");
    const changeGate = (blocked: boolean) => {
      if (gate === "visibility") {
        page.hidden = blocked;
        page.dispatchEvent(new Event("visibilitychange"));
      } else if (gate === "display") {
        media.matches = blocked;
        media.dispatchEvent(new Event("change"));
      } else if (gate === "input") {
        composer.value = blocked ? "An editable draft" : "";
        view.dispatchEvent(new Event("input"));
      } else if (gate === "run state") {
        view.dataset.runState = blocked ? "running" : "idle";
        TestObserver.deliver(view);
      } else if (gate === "flow") {
        activate(blocked ? "paused" : "running");
      } else if (gate === "battery economy") {
        activate("economy", blocked ? "battery" : "ac");
      } else if (gate === "viewport") {
        TestIntersectionObserver.all.at(-1)?.deliver(!blocked);
      } else {
        const settings: Record<string, [string, string, string]> = {
          interface: ["interfaceStyle", "simple", "orbit"],
          motion: ["motion", "off", "system"],
          page: ["pageVisible", "false", "true"],
          "static background": ["orbitBackground", "static", "dynamic"],
        };
        const setting = settings[gate];
        if (!setting) throw new Error(`Unknown test gate: ${gate}`);
        const [key, denied, permitted] = setting;
        root.dataset[key] = blocked ? denied : permitted;
        TestObserver.deliver(root);
      }
    };
    changeGate(true);
    expectSettled(mounted, title);
    vi.advanceTimersByTime(10_000);
    expectSettled(mounted, title);
    changeGate(false);
    expect(mounted.element.dataset.titlePhase).toBe("waiting");
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(449);
    expect(mounted.element.textContent).toBe(title);
    vi.advanceTimersByTime(1);
    expect(mounted.element.textContent).toBe("");
    vi.advanceTimersByTime(70);
    expect(mounted.element.textContent).toBe("从");
    mounted.dispose();
    expectSettled(mounted, title);
  });

  it.each(["running", "queued", "waiting", "blocked", "stopping", "failed", "cancelled"])(
    "does not schedule title work for the non-idle %s run state",
    (state) => {
      view.dataset.runState = state;
      const mounted = mount("A complete heading");
      begin();
      expectSettled(mounted, "A complete heading");
      mounted.dispose();
    },
  );

  it.each([undefined, "idle", "completed"])(
    "allows the %s run state without a new polling timer",
    (state) => {
      if (state === undefined) delete view.dataset.runState;
      else view.dataset.runState = state;
      const mounted = mount("Ready");
      begin();
      vi.advanceTimersByTime(70);
      expect(mounted.element.textContent).toBe("R");
      expect(vi.getTimerCount()).toBe(1);
      mounted.dispose();
    },
  );

  it("keeps a disabled title static and permits a new enabled mount", () => {
    const disabled = mount("Ready", false);
    begin();
    vi.advanceTimersByTime(10_000);
    expectSettled(disabled, "Ready");
    disabled.dispose();
    const enabled = mount("Ready", true);
    activate();
    enterViewport();
    vi.advanceTimersByTime(520);
    expect(enabled.element.textContent).toBe("R");
    expect(vi.getTimerCount()).toBe(1);
    enabled.dispose();
  });

  it("uses its own lifecycle without a background node and resumes only its eligible AC budget", () => {
    const mounted = mount("Ready");
    begin();
    vi.advanceTimersByTime(70);
    activate("paused");
    expectSettled(mounted, "Ready");
    activate("economy", "battery");
    expectSettled(mounted, "Ready");
    activate("economy", "ac");
    vi.advanceTimersByTime(520);
    expect(mounted.element.textContent).toBe("R");
    mounted.dispose();
    expect(lifecycle.unmount).toHaveBeenCalledTimes(1);
  });

  it("reuses its owner's active gate without mounting a second lifecycle", () => {
    let active = true;
    const completed = vi.fn();
    const mounted = mount("你好", true, { active: () => active, onCycle: completed });
    expect(lifecycle.update).toBeUndefined();
    enterViewport();
    vi.advanceTimersByTime(2500);
    expect(completed).toHaveBeenCalledTimes(1);
    active = false;
    vi.advanceTimersByTime(650);
    expectSettled(mounted, "你好");
    mounted.dispose();
    expect(lifecycle.unmount).not.toHaveBeenCalled();
  });

  it("falls back to visible when IntersectionObserver is unavailable", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const mounted = mount("Ready");
    activate();
    vi.advanceTimersByTime(520);
    expect(mounted.element.textContent).toBe("R");
    expect(vi.getTimerCount()).toBe(1);
    mounted.dispose();
    expectSettled(mounted, "Ready");
  });

  it("shows the full title after sleep and waits 450ms before restarting without catch-up frames", () => {
    const title = "A complete title after wake";
    const mounted = mount(title);
    begin();
    vi.advanceTimersByTime(70);
    expect(mounted.element.textContent).toBe("A");
    const before = mounted.writes.length;
    vi.setSystemTime(Date.now() + 60_000);
    vi.advanceTimersByTime(70);
    expect(mounted.element.textContent).toBe(title);
    expect(mounted.writes.slice(before)).toEqual([title]);
    expect(mounted.element.dataset.titlePhase).toBe("waiting");
    expect(mounted.element.dataset.titleCycles).toBe("0");
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(449);
    expect(mounted.element.textContent).toBe(title);
    vi.advanceTimersByTime(1);
    expect(mounted.element.textContent).toBe("");
    vi.advanceTimersByTime(70);
    expect(mounted.element.textContent).toBe("A");
    mounted.dispose();
  });

  it("disposes its only timer, observers and listeners and ignores late callbacks", () => {
    const schedule = vi.spyOn(window, "setTimeout");
    const mounted = mount("A new title");
    begin();
    const callbacks = schedule.mock.calls.map(([callback]) => callback);
    const mutations = [...TestObserver.all];
    const intersections = [...TestIntersectionObserver.all];
    expect(vi.getTimerCount()).toBe(1);
    mounted.dispose();
    mounted.dispose();
    expectSettled(mounted, "A new title");
    const before = [...mounted.writes];
    for (const callback of callbacks) if (typeof callback === "function") callback();
    for (const observer of mutations) observer.callback();
    for (const observer of intersections) observer.deliver(true);
    page.dispatchEvent(new Event("visibilitychange"));
    media.dispatchEvent(new Event("change"));
    view.dispatchEvent(new Event("input"));
    vi.advanceTimersByTime(10_000);
    expect(mounted.writes).toEqual(before);
    expect(vi.getTimerCount()).toBe(0);
    expect(mutations.every((observer) => observer.target === undefined)).toBe(true);
    expect(intersections.every((observer) => observer.target === undefined)).toBe(true);
  });

  it("hands off one completed deletion cycle without scheduling another after disposal", () => {
    const completed = vi.fn();
    let dispose: () => void = () => undefined;
    const mounted = mount("你好", true, {
      onCycle: () => {
        completed();
        dispose();
      },
    });
    dispose = mounted.dispose;
    begin();
    vi.advanceTimersByTime(10_000);
    expect(completed).toHaveBeenCalledTimes(1);
    expect(mounted.element.dataset.titleCycles).toBe("1");
    expectSettled(mounted, "你好");
  });
});
