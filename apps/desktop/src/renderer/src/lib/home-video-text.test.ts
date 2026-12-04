import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountHomeVideoText } from "./home-video-text";

const controls = vi.hoisted(() => ({
  flow: (_state: string, _powerSource = "unknown") => {},
  unmountFlow: vi.fn(),
  measure: vi.fn(),
}));
vi.mock("./orbit-flow-lifecycle", () => ({
  mountOrbitFlow: (
    element: { dataset: Record<string, string> },
    callback: (state: string, powerSource: string) => void,
  ) => {
    controls.flow = (state, powerSource = "unknown") => {
      element.dataset.flowState = state;
      element.dataset.flowPowerSource = powerSource;
      callback(state, powerSource);
    };
    return controls.unmountFlow;
  },
}));
vi.mock("./home-video-mask", () => ({
  measureHomeVideoMask: controls.measure,
  serializeHomeVideoMask: () => '<svg xmlns="http://www.w3.org/2000/svg"/>',
}));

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
    for (const observer of TestObserver.all) if (observer.target === target) observer.callback();
  }
}

class TestVideo extends EventTarget {
  className = "";
  src = "";
  muted = false;
  playsInline = false;
  loop = true;
  preload = "none";
  disablePictureInPicture = false;
  tabIndex = 0;
  attributes = new Map<string, string>();
  resolvePlay: (() => void) | undefined;
  rejectPlay: ((reason: Error) => void) | undefined;
  parent: TestHost | undefined;
  play = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        this.resolvePlay = resolve;
        this.rejectPlay = reject;
      }),
  );
  pause = vi.fn();
  load = vi.fn();
  remove = vi.fn(() => {
    if (this.parent) this.parent.children = [];
    this.parent = undefined;
  });
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
    this.attributes.delete(name);
  }
}

class TestHost {
  dataset: Record<string, string> = { flowState: "paused" };
  style = { maskImage: "", webkitMaskImage: "", removeProperty: vi.fn() };
  children: TestVideo[] = [];
  append(video: TestVideo) {
    this.children.push(video);
    video.parent = this;
  }
}

describe("one-shot home video decoder lifecycle", () => {
  let root: { dataset: Record<string, string> };
  let page: EventTarget & {
    hidden: boolean;
    documentElement: typeof root;
    fonts?: EventTarget & { status: string; ready: Promise<unknown> };
  };
  let videos: TestVideo[];
  let enabled: boolean;
  let host: TestHost;
  let text: HTMLElement;
  const disposers: (() => void)[] = [];
  const mount = () => {
    const mounted = mountHomeVideoText(host as unknown as HTMLElement, text, {
      title: "完整标题 👩‍💻",
      source: "/assets/local-ink.webm",
      enabled: () => enabled,
    });
    disposers.push(mounted.dispose);
    return mounted;
  };
  const start = () => {
    controls.flow("running");
    vi.advanceTimersByTime(96);
    return videos.at(-1) as TestVideo;
  };
  const flush = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    TestObserver.all = [];
    controls.unmountFlow.mockClear();
    controls.measure.mockReset().mockReturnValue({ lines: [{ text: "完整标题 👩‍💻" }] });
    videos = [];
    enabled = true;
    host = new TestHost();
    text = {} as HTMLElement;
    root = { dataset: { interfaceStyle: "simple" } };
    page = Object.assign(new EventTarget(), {
      hidden: false,
      documentElement: root,
      createElement: () => {
        const video = new TestVideo();
        videos.push(video);
        return video;
      },
    });
    vi.stubGlobal("document", page);
    vi.stubGlobal("MutationObserver", TestObserver);
    vi.stubGlobal("ResizeObserver", TestObserver);
    vi.stubGlobal("CSS", { supports: () => true });
    vi.stubGlobal("window", {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
  });

  afterEach(() => {
    for (const dispose of disposers.splice(0)) dispose();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("has no video, src, measurement or timer until an actual eligible budget", () => {
    enabled = false;
    const mounted = mount();
    controls.flow("running");
    vi.advanceTimersByTime(5000);
    expect(videos).toHaveLength(0);
    expect(controls.measure).not.toHaveBeenCalled();
    expect(host.dataset.videoTextAttempts).toBe("0");
    enabled = true;
    mounted.refresh();
    vi.advanceTimersByTime(96);
    expect(videos).toHaveLength(1);
  });

  it("captures the actual current phrase when its one attempt becomes eligible", () => {
    mount();
    text.textContent = "当前完整句子";
    start();
    expect(controls.measure).toHaveBeenCalledWith(text, "当前完整句子");
    expect(host.dataset.videoTextTitle).toBe("当前完整句子");
    text.textContent = "后续句子";
    TestObserver.deliver(text);
    expect(controls.measure).toHaveBeenLastCalledWith(text, "当前完整句子");
    expect(host.dataset.videoTextAttempts).toBe("1");
  });

  it.each(["battery", "unknown"])(
    "keeps %s economy static and only starts after confirmed AC without changing flow state",
    (powerSource) => {
      mount();
      controls.flow("economy", powerSource);
      vi.advanceTimersByTime(5000);
      expect(videos).toHaveLength(0);
      expect(controls.measure).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      expect(host.dataset.videoTextAttempts).toBe("0");
      controls.flow("economy", "ac");
      vi.advanceTimersByTime(96);
      expect(videos).toHaveLength(1);
      const video = videos.at(-1) as TestVideo;
      expect(video.loop).toBe(false);
      expect(host.dataset.videoTextAttempts).toBe("1");
      vi.advanceTimersByTime(3400);
      expect(video.src).toBe("");
      expect(host.dataset.videoTextReason).toBe("timeout");
    },
  );

  it.each(["battery", "unknown"])(
    "releases AC-economy media on a %s source change without replaying on return",
    async (powerSource) => {
      mount();
      controls.flow("economy", "ac");
      vi.advanceTimersByTime(96);
      const video = videos.at(-1) as TestVideo;
      expect(video.src).toBe("/assets/local-ink.webm");
      controls.flow("economy", powerSource);
      expect(video.pause).toHaveBeenCalledOnce();
      expect(video.load).toHaveBeenCalledOnce();
      expect(video.src).toBe("");
      expect(host.children).toHaveLength(0);
      video.resolvePlay?.();
      await flush();
      video.dispatchEvent(new Event("playing"));
      controls.flow("economy", "ac");
      vi.advanceTimersByTime(5000);
      expect(videos).toHaveLength(1);
      expect(host.dataset.videoTextReason).toBe("interrupted");
    },
  );

  it.each(["battery", "unknown"])(
    "cancels pending AC-economy idle work on %s without consuming the one attempt",
    (powerSource) => {
      mount();
      controls.flow("economy", "ac");
      expect(vi.getTimerCount()).toBe(1);
      controls.flow("economy", powerSource);
      vi.advanceTimersByTime(5000);
      expect(videos).toHaveLength(0);
      expect(controls.measure).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      expect(host.dataset.videoTextAttempts).toBe("0");
      controls.flow("economy", "ac");
      vi.advanceTimersByTime(96);
      expect(videos).toHaveLength(1);
      expect(host.dataset.videoTextAttempts).toBe("1");
    },
  );

  it("plays a local, muted, non-looping clip and releases its source after the introduction", async () => {
    mount();
    const video = start();
    expect(video.src).toBe("/assets/local-ink.webm");
    expect(video.play).toHaveBeenCalledOnce();
    expect(video.muted && video.playsInline && video.disablePictureInPicture).toBe(true);
    expect(video.loop).toBe(false);
    expect(host.dataset.videoTextState).toBe("loading");
    video.resolvePlay?.();
    await flush();
    expect(host.dataset.videoTextState).toBe("playing");
    expect(host.style.maskImage).toContain("data:image/svg+xml");
    video.dispatchEvent(new Event("ended"));
    expect(video.pause).toHaveBeenCalledOnce();
    expect(video.src).toBe("");
    expect(video.load).toHaveBeenCalledOnce();
    expect(video.remove).toHaveBeenCalledOnce();
    expect(host.children).toHaveLength(0);
    expect(host.dataset.videoTextReason).toBe("completed");
    controls.flow("paused");
    controls.flow("running");
    vi.advanceTimersByTime(5000);
    expect(videos).toHaveLength(1);
  });

  it.each(["busy", "economy", "paused", "theme", "motion", "page", "hidden"])(
    "immediately clears the decoder on %s and never resurrects it after late promises/events",
    async (gate) => {
      const mounted = mount();
      const video = start();
      if (gate === "busy") {
        enabled = false;
        mounted.refresh();
      } else if (gate === "economy" || gate === "paused") controls.flow(gate);
      else if (gate === "hidden") {
        page.hidden = true;
        page.dispatchEvent(new Event("visibilitychange"));
      } else {
        root.dataset[
          gate === "theme" ? "interfaceStyle" : gate === "motion" ? "motion" : "pageVisible"
        ] = gate === "theme" ? "orbit" : gate === "motion" ? "off" : "false";
        TestObserver.deliver(root);
      }
      expect(video.pause).toHaveBeenCalledOnce();
      expect(video.load).toHaveBeenCalledOnce();
      expect(video.src).toBe("");
      expect(host.children).toHaveLength(0);
      video.resolvePlay?.();
      await flush();
      video.dispatchEvent(new Event("playing"));
      video.dispatchEvent(new Event("ended"));
      expect(host.dataset.videoTextState).toBe("settled");
      root.dataset = { interfaceStyle: "simple" };
      enabled = true;
      page.hidden = false;
      controls.flow("running");
      mounted.refresh();
      vi.advanceTimersByTime(5000);
      expect(videos).toHaveLength(1);
    },
  );

  it("cancels idle work before a decoder exists without consuming the one attempt", () => {
    const mounted = mount();
    controls.flow("running");
    enabled = false;
    mounted.refresh();
    vi.advanceTimersByTime(1000);
    expect(videos).toHaveLength(0);
    enabled = true;
    mounted.refresh();
    vi.advanceTimersByTime(96);
    expect(videos).toHaveLength(1);
  });

  it.each(["unsupported", "unmeasurable"])(
    "uses a complete static fallback for %s without a decoder",
    (reason) => {
      if (reason === "unsupported") vi.stubGlobal("CSS", { supports: () => false });
      else controls.measure.mockReturnValue(null);
      mount();
      start();
      expect(videos).toHaveLength(0);
      expect(host.dataset.videoTextReason).toBe(reason);
      controls.flow("paused");
      controls.flow("running");
      vi.advanceTimersByTime(5000);
      expect(videos).toHaveLength(0);
    },
  );

  it("bounds resize work and drops the decoder when rapid changes exceed the geometry budget", () => {
    mount();
    const video = start();
    for (let count = 0; count < 30; count++) TestObserver.deliver(text);
    expect(controls.measure).toHaveBeenCalledTimes(12);
    expect(host.dataset.videoTextMeasurements).toBe("12");
    expect(video.src).toBe("");
    expect(host.dataset.videoTextReason).toBe("unmeasurable");
  });

  it("releases on errors, rejects and a hard duration bound", async () => {
    mount();
    const video = start();
    video.rejectPlay?.(new Error("decoder unavailable"));
    await flush();
    expect(host.dataset.videoTextReason).toBe("error");
    expect(video.src).toBe("");
    host = new TestHost();
    mount();
    const next = start();
    vi.advanceTimersByTime(3400);
    expect(next.src).toBe("");
    expect(host.dataset.videoTextReason).toBe("timeout");
  });

  it("does not let delayed font readiness, observers or playback revive an unmounted session", async () => {
    let resolveFont: (() => void) | undefined;
    page.fonts = Object.assign(new EventTarget(), {
      status: "loading",
      ready: new Promise<void>((resolve) => {
        resolveFont = resolve;
      }),
    });
    const mounted = mount();
    controls.flow("running");
    expect(vi.getTimerCount()).toBe(0);
    const observers = [...TestObserver.all];
    mounted.dispose();
    page.fonts.status = "loaded";
    resolveFont?.();
    await flush();
    for (const observer of observers) observer.callback();
    vi.advanceTimersByTime(5000);
    expect(videos).toHaveLength(0);
    expect(controls.unmountFlow).toHaveBeenCalledOnce();
    expect(observers.every((observer) => observer.target === undefined)).toBe(true);
  });

  it("remeasures a same-size font replacement while playing without restarting the decoder", () => {
    page.fonts = Object.assign(new EventTarget(), {
      status: "loaded",
      ready: new Promise(() => {}),
    });
    mount();
    const video = start();
    expect(controls.measure).toHaveBeenCalledOnce();
    page.fonts.dispatchEvent(new Event("loadingdone"));
    expect(controls.measure).toHaveBeenCalledTimes(2);
    expect(video.play).toHaveBeenCalledOnce();
    expect(host.dataset.videoTextAttempts).toBe("1");
    expect(videos).toHaveLength(1);
  });

  it("releases the actual source at unmount even while play is pending", async () => {
    const mounted = mount();
    const video = start();
    mounted.dispose();
    mounted.dispose();
    video.resolvePlay?.();
    await flush();
    expect(video.src).toBe("");
    expect(video.pause).toHaveBeenCalledOnce();
    expect(video.load).toHaveBeenCalledOnce();
    expect(host.dataset.videoTextReason).toBe("disposed");
  });
});
