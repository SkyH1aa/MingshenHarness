import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHomeTitleCopyBag,
  createHomeTitleEffectBag,
  mountHomeTitleRotation,
} from "./home-title-rotation";

const effects = vi.hoisted(() => ({
  flow: undefined as
    | undefined
    | ((state: "running" | "economy" | "paused", source: "ac" | "battery" | "unknown") => void),
  calls: [] as {
    kind: string;
    title: string;
    complete: () => void;
    cleanup: ReturnType<typeof vi.fn>;
  }[],
  unmount: vi.fn(),
  realTypewriter: false,
}));
vi.mock("./orbit-flow-lifecycle", () => ({
  mountOrbitFlow: (_element: unknown, callback: typeof effects.flow) => {
    effects.flow = callback;
    return effects.unmount;
  },
}));
vi.mock("./home-title-visuals", () => ({
  mountHomeTitleVisual: (
    copy: { textContent: string },
    title: string,
    kind: string,
    complete: () => void,
  ) => {
    copy.textContent = kind;
    const cleanup = vi.fn(() => {
      copy.textContent = title;
    });
    effects.calls.push({ kind, title, complete, cleanup });
    return cleanup;
  },
}));
vi.mock("./home-solid-title-visuals", () => ({
  mountSolidHomeTitleVisual: (
    copy: { textContent: string },
    title: string,
    kind: string,
    complete: () => void,
  ) => {
    copy.textContent = kind;
    const cleanup = vi.fn(() => {
      copy.textContent = title;
    });
    effects.calls.push({ kind, title, complete, cleanup });
    return cleanup;
  },
}));
vi.mock("./home-typewriter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./home-typewriter")>();
  return {
    mountHomeTypewriter: (
      copy: { textContent: string },
      title: string,
      _enabled: boolean,
      options: { onCycle: () => void; active?: () => boolean },
    ) => {
      if (effects.realTypewriter)
        return actual.mountHomeTypewriter(copy as HTMLElement, title, _enabled, options);
      copy.textContent = "typing";
      const cleanup = vi.fn(() => {
        copy.textContent = title;
      });
      effects.calls.push({ kind: "typewriter", title, complete: options.onCycle, cleanup });
      return cleanup;
    },
  };
});

class Observer {
  static all: Observer[] = [];
  target: unknown;
  options: MutationObserverInit | undefined;
  constructor(readonly callback: () => void) {
    Observer.all.push(this);
  }
  observe(target: unknown, options?: MutationObserverInit) {
    this.target = target;
    this.options = options;
  }
  disconnect() {
    this.target = undefined;
  }
  static deliver(target: unknown) {
    for (const observer of Observer.all) if (observer.target === target) observer.callback();
  }
}

describe("theme-specific home title shuffle bags", () => {
  it.each(["simple", "orbit", "solid"] as const)(
    "covers every %s effect once per bag without boundary repeats",
    (style) => {
      const expected =
        style === "simple"
          ? ["blur", "tech"]
          : style === "orbit"
            ? ["particle", "stroke", "typewriter"]
            : ["blur", "decrypted", "fold", "shuffle", "split", "text-type"];
      for (const random of [0, 0.3, 0.9, 1, Number.NaN, Number.POSITIVE_INFINITY]) {
        const bag = createHomeTitleEffectBag(style, () => random);
        let previous: string | undefined;
        for (let round = 1; round <= 20; round++) {
          const values = Array.from({ length: expected.length }, () => bag.next());
          expect(values.map((item) => item.effect).sort()).toEqual(expected);
          expect(values[0]?.effect).not.toBe(previous);
          expect(values.map((item) => item.bag)).toEqual(expected.map(() => round));
          expect(values.map((item) => item.position)).toEqual(
            expected.map((_item, index) => index + 1),
          );
          previous = values.at(-1)?.effect;
        }
      }
    },
  );

  it("starts with the original title, then shuffles all eleven phrases without repeats", () => {
    for (const random of [0, 0.25, 0.9, 1, Number.NaN]) {
      const copyBag = createHomeTitleCopyBag(11, () => random);
      const indexes = Array.from({ length: 11 * 8 }, () => copyBag.next());
      expect(indexes[0]).toBe(0);
      for (let start = 0; start < indexes.length; start += 11)
        expect(new Set(indexes.slice(start, start + 11)).size).toBe(11);
      expect(indexes.every((index, position) => !position || index !== indexes[position - 1])).toBe(
        true,
      );
    }
    const singleton = createHomeTitleCopyBag(1);
    expect(Array.from({ length: 4 }, () => singleton.next())).toEqual([0, 0, 0, 0]);
  });
});

describe("local home title rotation lifecycle", () => {
  let root: { dataset: Record<string, string> };
  let page: EventTarget & { hidden: boolean };
  let media: EventTarget & { matches: boolean };
  let composer: { value: string };
  let video: { dataset: Record<string, string> } | null;
  let view: EventTarget & {
    dataset: Record<string, string>;
    querySelector: (selector: string) => unknown;
  };
  const title = "从一句目标开始";

  beforeEach(() => {
    vi.useFakeTimers();
    Observer.all = [];
    effects.calls = [];
    effects.flow = undefined;
    effects.unmount.mockClear();
    effects.realTypewriter = false;
    root = { dataset: { interfaceStyle: "orbit", orbitBackground: "dynamic", theme: "light" } };
    page = Object.assign(new EventTarget(), { hidden: false, documentElement: root });
    media = Object.assign(new EventTarget(), { matches: false });
    composer = { value: "" };
    video = null;
    view = Object.assign(new EventTarget(), {
      dataset: { runState: "idle" } as Record<string, string>,
      querySelector: (selector: string) =>
        selector === ".composer textarea"
          ? composer
          : selector === ".home-video-text"
            ? video
            : null,
    });
    vi.stubGlobal("document", page);
    vi.stubGlobal("MutationObserver", Observer);
    vi.stubGlobal("IntersectionObserver", undefined);
    vi.stubGlobal("window", {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      matchMedia: () => media,
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const mount = (enabled = true, options: Parameters<typeof mountHomeTitleRotation>[3] = {}) => {
    const copy = Object.assign(new EventTarget(), {
      dataset: {} as Record<string, string>,
      textContent: title,
      closest: () => view,
    });
    const dispose = mountHomeTitleRotation(copy as unknown as HTMLElement, title, enabled, options);
    return { copy, dispose };
  };
  const allow = () => effects.flow?.("running", "ac");
  const latest = () => {
    const call = effects.calls.at(-1);
    if (!call) throw new Error("Expected a mounted title visual");
    return call;
  };
  const complete = () => {
    latest().complete();
    vi.advanceTimersByTime(650);
  };

  it("advances the real typewriter Hero within twenty seconds without a legacy flow node", () => {
    effects.realTypewriter = true;
    vi.spyOn(Math, "random").mockReturnValue(0.999);
    vi.stubGlobal("IntersectionObserver", undefined);
    const mounted = mount(true, { titles: [title, "下一句"] });
    allow();
    expect(mounted.copy.dataset.titleEffect).toBe("typewriter");
    vi.advanceTimersByTime(20_000);
    expect(mounted.copy.dataset.titleEffectCycles).toBe("1");
    expect(mounted.copy.dataset.titleCopyIndex).toBe("1");
    expect(latest().title).toBe("下一句");
    mounted.dispose();
    expect(effects.unmount).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cycles through complete orbit bags and keeps only twelve observation entries", () => {
    const mounted = mount();
    expect(effects.calls).toHaveLength(0);
    allow();
    for (let count = 0; count < 18; count++) complete();
    expect(mounted.copy.dataset.titleEffectCycles).toBe("18");
    expect(mounted.copy.dataset.titleEffectHistory?.split(",")).toHaveLength(12);
    for (let start = 0; start < 18; start += 3) {
      expect(
        effects.calls
          .slice(start, start + 3)
          .map((call) => call.kind)
          .sort(),
      ).toEqual(["particle", "stroke", "typewriter"]);
    }
    expect(
      effects.calls.every((call, index) => !index || call.kind !== effects.calls[index - 1]?.kind),
    ).toBe(true);
    mounted.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves simple video opening, then alternates shuffled Tech and Blur effects", () => {
    root.dataset.interfaceStyle = "simple";
    video = { dataset: { videoTextState: "static" } };
    const mounted = mount();
    allow();
    expect(mounted.copy.dataset.titleEffect).toBe("video");
    video.dataset.videoTextState = "playing";
    Observer.deliver(video);
    expect(effects.calls).toHaveLength(0);
    video.dataset.videoTextState = "settled";
    Observer.deliver(video);
    expect(effects.calls).toHaveLength(1);
    complete();
    expect(effects.calls.map((call) => call.kind).sort()).toEqual(["blur", "tech"]);
    mounted.dispose();
  });

  it("bounds a missing video completion without starting parallel effects", () => {
    root.dataset.interfaceStyle = "simple";
    video = { dataset: { videoTextState: "loading" } };
    const mounted = mount();
    allow();
    vi.advanceTimersByTime(4499);
    expect(effects.calls).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(effects.calls).toHaveLength(1);
    video.dataset.videoTextState = "settled";
    Observer.deliver(video);
    expect(effects.calls).toHaveLength(1);
    mounted.dispose();
  });

  it("does not apply a saved Orbit static-background preference to Simple titles", () => {
    root.dataset.interfaceStyle = "simple";
    root.dataset.orbitBackground = "static";
    video = { dataset: { videoTextState: "playing" } };
    const mounted = mount();
    allow();
    expect(mounted.copy.dataset.titleEffect).toBe("video");
    video.dataset.videoTextState = "settled";
    Observer.deliver(video);
    expect(["tech", "blur"]).toContain(mounted.copy.dataset.titleEffect);
    mounted.dispose();
  });

  it.each(["draft", "composition", "hidden", "running", "motion", "static", "flat", "power"])(
    "settles for the %s gate and rejects stale completion",
    (gate) => {
      const mounted = mount();
      allow();
      const first = latest();
      if (gate === "draft") {
        composer.value = "input";
        view.dispatchEvent(new Event("input"));
      }
      if (gate === "composition") view.dispatchEvent(new Event("compositionstart"));
      if (gate === "hidden") {
        page.hidden = true;
        page.dispatchEvent(new Event("visibilitychange"));
      }
      if (gate === "running") {
        view.dataset.runState = "running";
        Observer.deliver(view);
      }
      if (gate === "motion") {
        root.dataset.motion = "off";
        Observer.deliver(root);
      }
      if (gate === "static") {
        root.dataset.orbitBackground = "static";
        Observer.deliver(root);
      }
      if (gate === "flat") {
        media.matches = true;
        media.dispatchEvent(new Event("change"));
      }
      if (gate === "power") effects.flow?.("economy", "battery");
      expect(first.cleanup).toHaveBeenCalledTimes(1);
      expect(mounted.copy.textContent).toBe(title);
      expect(mounted.copy.dataset.titleEffectStage).toBe("settled");
      first.complete();
      vi.advanceTimersByTime(10_000);
      expect(effects.calls).toHaveLength(1);
      expect(mounted.copy.dataset.titleEffectCycles).toBe("0");
      mounted.dispose();
    },
  );

  it("resumes an interrupted selection without consuming an unshown bag item", () => {
    const mounted = mount();
    allow();
    const first = latest();
    view.dispatchEvent(new Event("compositionstart"));
    view.dispatchEvent(new Event("compositionend"));
    expect(effects.calls[1]?.kind).toBe(first.kind);
    expect(mounted.copy.dataset.titleEffectPosition).toBe("1");
    mounted.dispose();
    expect(effects.unmount).toHaveBeenCalledTimes(1);
    latest().complete();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["simple", "orbit"] as const)(
    "restarts the same %s selection immediately with the new palette",
    (style) => {
      root.dataset.interfaceStyle = style;
      const mounted = mount();
      allow();
      const first = latest();
      expect(
        Observer.all.find((observer) => observer.target === root)?.options?.attributeFilter,
      ).toContain("data-theme");
      root.dataset.theme = "dark";
      Observer.deliver(root);
      expect(first.cleanup).toHaveBeenCalledTimes(1);
      expect(effects.calls).toHaveLength(2);
      expect(latest().kind).toBe(first.kind);
      expect(mounted.copy.dataset.titleEffectPosition).toBe("1");
      first.complete();
      expect(mounted.copy.dataset.titleEffectCycles).toBe("0");
      complete();
      expect(mounted.copy.dataset.titleEffectCycles).toBe("1");
      mounted.dispose();
    },
  );

  it("never starts disabled or battery-economy effects but permits AC economy", () => {
    const disabled = mount(false);
    allow();
    expect(effects.calls).toHaveLength(0);
    disabled.dispose();
    const mounted = mount();
    effects.flow?.("economy", "battery");
    expect(effects.calls).toHaveLength(0);
    effects.flow?.("economy", "ac");
    expect(effects.calls).toHaveLength(1);
    mounted.dispose();
  });

  it("advances all eleven phrases on new plays and wraps without losing the effect bag", () => {
    const titles = Array.from({ length: 11 }, (_, index) => `Hero ${index}`);
    const changed = vi.fn();
    const mounted = mount(true, { titles, onTitleChange: changed });
    allow();
    for (let index = 0; index < 22; index++) {
      expect(latest().title).toBe(titles[index % 11]);
      expect(mounted.copy.dataset.titleCopyIndex).toBe(String(index % 11));
      complete();
    }
    expect(changed).toHaveBeenCalledWith("Hero 0", 0);
    mounted.dispose();
  });

  it("keeps the video on the initial phrase, then gives the next effect the next phrase", () => {
    root.dataset.interfaceStyle = "simple";
    video = { dataset: { videoTextState: "playing" } };
    const mounted = mount(true, { titles: [title, "下一句"] });
    allow();
    expect(mounted.copy.dataset.titleCopyIndex).toBe("0");
    video.dataset.videoTextState = "settled";
    Observer.deliver(video);
    expect(latest().title).toBe("下一句");
    expect(mounted.copy.dataset.titleCopyIndex).toBe("1");
    mounted.dispose();
  });

  it("retains the current phrase during IME, disabled interaction and active reading", () => {
    let active = true;
    let reading = false;
    Object.assign(page, {
      getSelection: () => ({ isCollapsed: !reading, anchorNode: composer, focusNode: composer }),
    });
    Object.assign(view, { contains: (node: unknown) => node === composer });
    const mounted = mount(true, { titles: [title, "下一句"], active: () => active });
    allow();
    view.dispatchEvent(new Event("compositionstart"));
    vi.advanceTimersByTime(5000);
    expect(mounted.copy.dataset.titleCopyIndex).toBe("0");
    view.dispatchEvent(new Event("compositionend"));
    latest().complete();
    reading = true;
    page.dispatchEvent(new Event("selectionchange"));
    vi.advanceTimersByTime(5000);
    expect(mounted.copy.textContent).toBe(title);
    expect(mounted.copy.dataset.titleCopyIndex).toBe("0");
    reading = false;
    active = false;
    page.dispatchEvent(new Event("selectionchange"));
    vi.advanceTimersByTime(5000);
    expect(mounted.copy.dataset.titleCopyIndex).toBe("0");
    active = true;
    mounted.copy.dispatchEvent(new Event("home-title-refresh"));
    expect(latest().title).toBe("下一句");
    mounted.dispose();
  });

  it.each(["liangyi", "meizi"])(
    "animates %s foreground without a backdrop/power subscription",
    (style) => {
      root.dataset.interfaceStyle = style;
      root.dataset.orbitBackground = "static";
      Object.assign(root.dataset, { sceneMode: "static", sceneBudget: "off" });
      const titles = Array.from({ length: 11 }, (_, index) => `Phrase ${index}`);
      const mounted = mount(true, { titles });
      expect(effects.flow).toBeUndefined();
      expect(effects.calls).toHaveLength(1);
      const seenTitles = new Set<string>();
      for (let count = 0; count < 12; count++) {
        seenTitles.add(latest().title);
        complete();
      }
      expect(seenTitles.size).toBe(11);
      for (let start = 0; start < 12; start += 6)
        expect(new Set(effects.calls.slice(start, start + 6).map((call) => call.kind)).size).toBe(
          6,
        );
      expect(mounted.copy.dataset.titleEffectCycles).toBe("12");
      mounted.dispose();
      expect(effects.unmount).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(["draft", "composition", "hidden", "running", "motion", "flat", "local-disabled"])(
    "settles solid foreground for %s without losing its phrase",
    (gate) => {
      root.dataset.interfaceStyle = "liangyi";
      let active = true;
      const mounted = mount(true, { active: () => active });
      const first = latest();
      if (gate === "draft") {
        composer.value = "正在输入";
        view.dispatchEvent(new Event("input"));
      }
      if (gate === "composition") view.dispatchEvent(new Event("compositionstart"));
      if (gate === "hidden") {
        page.hidden = true;
        page.dispatchEvent(new Event("visibilitychange"));
      }
      if (gate === "running") {
        view.dataset.runState = "running";
        Observer.deliver(view);
      }
      if (gate === "motion") {
        root.dataset.motion = "off";
        Observer.deliver(root);
      }
      if (gate === "flat") {
        media.matches = true;
        media.dispatchEvent(new Event("change"));
      }
      if (gate === "local-disabled") {
        active = false;
        mounted.copy.dispatchEvent(new Event("home-title-refresh"));
      }
      expect(first.cleanup).toHaveBeenCalledTimes(1);
      expect(mounted.copy.textContent).toBe(title);
      first.complete();
      vi.advanceTimersByTime(30_000);
      expect(effects.calls).toHaveLength(1);
      mounted.dispose();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("waits for the solid heading viewport and stops on its own intersection change", () => {
    root.dataset.interfaceStyle = "meizi";
    let deliver: ((entries: unknown[]) => void) | undefined;
    const disconnect = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: typeof deliver) {
          deliver = callback;
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    const mounted = mount();
    expect(effects.calls).toHaveLength(0);
    deliver?.([{ target: mounted.copy, isIntersecting: true, intersectionRatio: 1 }]);
    expect(effects.calls).toHaveLength(1);
    deliver?.([{ target: mounted.copy, isIntersecting: false, intersectionRatio: 0 }]);
    expect(mounted.copy.dataset.titleEffect).toBe("static");
    mounted.dispose();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});
