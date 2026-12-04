import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type HomeTitleVisualKind, mountHomeTitleVisual } from "./home-title-visuals";

class TestStyle {
  [name: string]: unknown;
  values = new Map<string, string>();
  setProperty(name: string, value: string) {
    this.values.set(name, value);
  }
  getPropertyValue(name: string) {
    return this.values.get(name) ?? "";
  }
  removeProperty(name: string) {
    const value = this.values.get(name) ?? "";
    this.values.delete(name);
    delete this[name];
    return value;
  }
}

class TestElement {
  dataset: Record<string, string> = {};
  style = new TestStyle();
  attributes = new Map<string, string>();
  children: TestElement[] = [];
  parentElement: TestElement | null = null;
  className = "";
  ownText = "";
  private textNode: TestElement | null = null;
  rect = { x: 24, y: 80, left: 24, top: 80, right: 444, bottom: 144, width: 420, height: 64 };
  ownerDocument: unknown;
  nodeType = 1;
  readonly classList = {
    add: (...values: string[]) => {
      this.className = [
        ...new Set([...this.className.split(/\s+/).filter(Boolean), ...values]),
      ].join(" ");
    },
    remove: (...values: string[]) => {
      this.className = this.className
        .split(/\s+/)
        .filter((value) => value && !values.includes(value))
        .join(" ");
    },
    contains: (value: string) => this.className.split(/\s+/).includes(value),
  };
  constructor(readonly tagName = "SPAN") {}
  get textContent(): string {
    return this.ownText + this.children.map((child) => child.textContent).join("");
  }
  set textContent(value: string | null) {
    this.replaceChildren();
    this.ownText = value ?? "";
  }
  set innerHTML(_value: string) {
    throw new Error("Title effects must construct nodes, never parse innerHTML");
  }
  get childNodes() {
    return this.children;
  }
  get firstChild(): TestElement | null {
    if (this.nodeType === 3) return null;
    if (this.ownText) {
      if (!this.textNode || this.textNode.ownText !== this.ownText) {
        this.textNode = Object.assign(new TestElement("#text"), {
          ownText: this.ownText,
          nodeType: 3,
          parentElement: this,
          ownerDocument: this.ownerDocument,
        });
      }
      return this.textNode;
    }
    return this.children[0] ?? null;
  }
  get parentNode(): TestElement | null {
    return this.parentElement;
  }
  get isConnected() {
    return true;
  }
  append(...values: Array<TestElement | string>) {
    for (const value of values) {
      const child =
        typeof value === "string"
          ? Object.assign(new TestElement("#text"), { ownText: value })
          : value;
      if (child.nodeType === 11) {
        this.append(...[...child.children]);
        continue;
      }
      child.remove();
      child.parentElement = this;
      this.children.push(child);
    }
  }
  appendChild(child: TestElement) {
    this.append(child);
    return child;
  }
  replaceChildren(...values: Array<TestElement | string>) {
    if (this.textNode) this.textNode.parentElement = null;
    this.textNode = null;
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this.ownText = "";
    this.append(...values);
  }
  remove() {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
      this.parentElement = null;
    }
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
    if (name === "class") this.className = value;
  }
  getAttribute(name: string) {
    return name === "class" ? this.className : (this.attributes.get(name) ?? null);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "class") this.className = "";
  }
  getBoundingClientRect() {
    return this.rect;
  }
  getClientRects() {
    return [this.rect];
  }
  querySelectorAll(selector: string): TestElement[] {
    return this.children.flatMap((child) => [
      ...(selector === "*" || child.tagName.toLowerCase() === selector.toLowerCase()
        ? [child]
        : selector.startsWith(".") && child.classList.contains(selector.slice(1))
          ? [child]
          : []),
      ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class TestContext {
  font = "600 36px sans-serif";
  fillStyle: unknown = "";
  strokeStyle: unknown = "";
  globalAlpha = 1;
  textAlign = "left";
  textBaseline = "alphabetic";
  clearRect = vi.fn();
  fillRect = vi.fn();
  drawImage = vi.fn();
  fillText = vi.fn((_text: string, _x: number, _y: number) => {});
  strokeText = vi.fn((_text: string, _x: number, _y: number) => {});
  beginPath = vi.fn();
  closePath = vi.fn();
  arc = vi.fn();
  fill = vi.fn();
  stroke = vi.fn();
  save = vi.fn();
  restore = vi.fn();
  translate = vi.fn();
  scale = vi.fn();
  setTransform = vi.fn();
  moveTo = vi.fn();
  lineTo = vi.fn();
  rect = vi.fn();
  clip = vi.fn();
  setLineDash = vi.fn();
  measureText = vi.fn((text: string) => ({
    width: [...text].length * 28,
    actualBoundingBoxLeft: 0,
    actualBoundingBoxRight: [...text].length * 28,
    actualBoundingBoxAscent: 28,
    actualBoundingBoxDescent: 8,
  }));
  getImageData = vi.fn((_x: number, _y: number, width: number, height: number) => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 4; y < height - 4; y++) {
      for (let x = 4; x < width - 4; x++) {
        if ((x + y) % 7 === 0 && x < width * 0.8) data[(y * width + x) * 4 + 3] = 255;
      }
    }
    return { data, width, height };
  });
}

class TestCanvas extends TestElement {
  width = 300;
  height = 150;
  context: TestContext | null = new TestContext();
  getContext = vi.fn(() => this.context);
  constructor() {
    super("CANVAS");
  }
}

class TestResizeObserver {
  static all: TestResizeObserver[] = [];
  target: unknown;
  observe = vi.fn((target: unknown) => {
    this.target = target;
  });
  disconnect = vi.fn(() => {
    this.target = undefined;
  });
  constructor(readonly callback: () => void) {
    TestResizeObserver.all.push(this);
  }
}

class TestRange {
  private start: TestElement | null = null;
  private offset = 0;
  setStart = vi.fn((text: TestElement, offset: number) => {
    this.start = text;
    this.offset = offset;
  });
  setEnd = vi.fn((_text: TestElement, _offset: number) => {});
  getBoundingClientRect = vi.fn(() => {
    const text = this.start?.textContent ?? "";
    const letters = Array.from(
      new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text),
    );
    const index = letters.findIndex((part) => part.index === this.offset);
    const row = Math.floor(index / 4);
    const column = index % 4;
    const left = 24 + column * 28;
    const top = 80 + row * 32;
    return {
      x: left,
      y: top,
      left,
      top,
      right: left + 28,
      bottom: top + 32,
      width: 28,
      height: 32,
    };
  });
  detach = vi.fn();
}

const kinds: HomeTitleVisualKind[] = ["tech", "blur", "stroke", "particle"];
const ownedDataset = {
  titleEffect: "particle",
  titleStage: "introducing",
  titleBag: "stroke,particle,typewriter",
  titlePosition: "1",
  titleCycles: "7",
  titleEffectStage: "introducing",
  titleEffectBag: "stroke,particle,typewriter",
  titleEffectPosition: "1",
  titleEffectCycles: "7",
};

describe("bounded home title visual lifecycle", () => {
  let canvases: TestCanvas[];
  let created: TestElement[];
  let pendingFrames: Map<number, FrameRequestCallback>;
  let allFrames: FrameRequestCallback[];
  let peakFrames: number;
  let frameId: number;
  let contextAvailable: boolean;
  let measurementFails: boolean;
  const disposers: Array<() => void> = [];

  beforeEach(() => {
    vi.useFakeTimers();
    canvases = [];
    created = [];
    pendingFrames = new Map();
    allFrames = [];
    peakFrames = 0;
    frameId = 0;
    contextAvailable = true;
    measurementFails = false;
    TestResizeObserver.all = [];
    const page = {
      createElement: (name: string) => {
        const element = name === "canvas" ? new TestCanvas() : new TestElement(name.toUpperCase());
        element.ownerDocument = page;
        created.push(element);
        if (element instanceof TestCanvas) {
          if (!contextAvailable) element.context = null;
          canvases.push(element);
        }
        return element;
      },
      createElementNS: (_namespace: string, name: string) => page.createElement(name),
      createTextNode: (text: string) =>
        Object.assign(new TestElement("#text"), { ownText: text, nodeType: 3 }),
      createDocumentFragment: () => Object.assign(new TestElement("#fragment"), { nodeType: 11 }),
    };
    const requestAnimationFrame = (callback: FrameRequestCallback) => {
      const id = ++frameId;
      pendingFrames.set(id, callback);
      allFrames.push(callback);
      peakFrames = Math.max(peakFrames, pendingFrames.size);
      return id;
    };
    const cancelAnimationFrame = (id: number) => pendingFrames.delete(id);
    const getComputedStyle = () => {
      if (measurementFails) throw new Error("Unavailable font measurement");
      return {
        font: "600 36px sans-serif",
        fontSize: "36px",
        fontWeight: "600",
        fontFamily: "sans-serif",
        lineHeight: "44px",
        letterSpacing: "0px",
        color: "rgb(20, 30, 40)",
        direction: "ltr",
        getPropertyValue: () => "",
      };
    };
    vi.stubGlobal("document", page);
    vi.stubGlobal("getComputedStyle", getComputedStyle);
    vi.stubGlobal("requestAnimationFrame", requestAnimationFrame);
    vi.stubGlobal("cancelAnimationFrame", cancelAnimationFrame);
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    const view = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      requestAnimationFrame,
      cancelAnimationFrame,
      getComputedStyle,
      devicePixelRatio: 2,
      performance: globalThis.performance,
    };
    Object.assign(page, { defaultView: view });
    vi.stubGlobal("window", view);
  });

  afterEach(() => {
    for (const dispose of disposers.splice(0)) dispose();
    expect(pendingFrames.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(TestResizeObserver.all.every((observer) => observer.target === undefined)).toBe(true);
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const mount = (kind: HomeTitleVisualKind, title = "从一句目标开始", width = 420) => {
    const parent = new TestElement("H1");
    parent.dataset = { ...ownedDataset };
    const copy = new TestElement();
    copy.ownerDocument = document;
    copy.className = "workspace-home__title-gradient user-owned";
    copy.dataset = { ...ownedDataset };
    copy.style.setProperty("--user-owned", "preserve");
    copy.rect = { ...copy.rect, width, right: copy.rect.left + width };
    copy.textContent = title;
    parent.append(copy);
    const onComplete = vi.fn();
    const dispose = mountHomeTitleVisual(copy as unknown as HTMLElement, title, kind, onComplete);
    disposers.push(dispose);
    return { copy, parent, title, onComplete, dispose };
  };

  const nextFrame = (time = 80) => {
    const callbacks = [...pendingFrames.values()];
    pendingFrames.clear();
    for (const callback of callbacks) callback(time);
  };

  const expectParentState = (mounted: ReturnType<typeof mount>) => {
    for (const [key, value] of Object.entries(ownedDataset)) {
      expect(mounted.copy.dataset[key]).toBe(value);
      expect(mounted.parent.dataset[key]).toBe(value);
    }
    expect(mounted.copy.classList.contains("user-owned")).toBe(true);
    expect(mounted.copy.style.getPropertyValue("--user-owned")).toBe("preserve");
  };

  it.each(kinds)(
    "finishes %s once within 3200ms without taking ownership of parent state",
    async (kind) => {
      const mounted = mount(kind);
      expect(mounted.onComplete).not.toHaveBeenCalled();
      expect(mounted.copy.classList.contains("home-title-visual")).toBe(true);
      expect(mounted.copy.dataset.titleVisual).toBe(kind);
      expectParentState(mounted);
      nextFrame();
      expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
      expect(peakFrames).toBeLessThanOrEqual(1);
      await vi.advanceTimersByTimeAsync(3200);
      expect(mounted.onComplete).toHaveBeenCalledTimes(1);
      expect(mounted.copy.textContent).toBe(mounted.title);
      expect(pendingFrames.size).toBe(0);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(mounted.onComplete).toHaveBeenCalledTimes(1);
      expectParentState(mounted);
    },
  );

  it.each(kinds)("cancels %s idempotently and ignores already queued callbacks", async (kind) => {
    const mounted = mount(kind);
    nextFrame();
    const lateFrames = [...allFrames];
    mounted.dispose();
    mounted.dispose();
    expect(mounted.copy.textContent).toBe(mounted.title);
    expect(mounted.copy.children).toHaveLength(0);
    expect(mounted.copy.classList.contains("home-title-visual")).toBe(false);
    expect(mounted.copy.dataset.titleVisual).toBeUndefined();
    expect(mounted.copy.dataset.titleVisualState).toBeUndefined();
    expectParentState(mounted);
    for (const callback of lateFrames) callback(3000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mounted.onComplete).not.toHaveBeenCalled();
    expect(mounted.copy.textContent).toBe(mounted.title);
    expect(pendingFrames.size).toBe(0);
  });

  it.each(["tech", "blur", "stroke"] as const)(
    "keeps complete graphemes in the real %s structure",
    async (kind) => {
      const title = "中e\u0301👩‍💻文<>&";
      const graphemes = Array.from(
        new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(title),
        (part) => part.segment,
      );
      const mounted = mount(kind, title);
      const textLeaves = mounted.copy
        .querySelectorAll("*")
        .filter((node) => !node.children.length && node.textContent);
      expect(textLeaves.length).toBeGreaterThan(0);
      for (const node of textLeaves) {
        expect(node.textContent === title || graphemes.includes(node.textContent)).toBe(true);
      }
      if (!textLeaves.some((node) => node.textContent === title)) {
        let position = 0;
        for (const node of textLeaves) if (node.textContent === graphemes[position]) position++;
        expect(position).toBe(graphemes.length);
      }
      expect(created.every((node) => node.tagName !== "SCRIPT" && node.tagName !== "IMG")).toBe(
        true,
      );
      await vi.advanceTimersByTimeAsync(3200);
      expect(mounted.copy.textContent).toBe(title);
    },
  );

  it("samples actual particle title glyphs with bounded raster and one animation frame", async () => {
    const title = "真实字形 👩‍💻";
    const mounted = mount("particle", title, 8000);
    expect(canvases.length).toBeGreaterThan(0);
    expect(canvases.length).toBeLessThanOrEqual(2);
    for (const canvas of canvases) {
      expect(canvas.width).toBeGreaterThan(0);
      expect(canvas.width).toBeLessThanOrEqual(1024);
      expect(canvas.height).toBeGreaterThan(0);
      expect(canvas.height).toBeLessThanOrEqual(256);
    }
    const contexts = canvases.flatMap((canvas) => (canvas.context ? [canvas.context] : []));
    expect(
      contexts
        .flatMap((context) => context.fillText.mock.calls)
        .map((call) => String(call[0]))
        .join(""),
    ).toContain(title);
    expect(contexts.some((context) => context.getImageData.mock.calls.length > 0)).toBe(true);
    for (const context of contexts) {
      context.arc.mockClear();
      context.fillRect.mockClear();
      context.drawImage.mockClear();
    }
    nextFrame(160);
    const pointDraws = contexts.reduce(
      (sum, context) =>
        sum +
        context.arc.mock.calls.length +
        context.fillRect.mock.calls.length +
        context.drawImage.mock.calls.length,
      0,
    );
    expect(pointDraws).toBeGreaterThan(0);
    expect(pointDraws).toBeLessThanOrEqual(1200);
    expect(peakFrames).toBeLessThanOrEqual(1);
    expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
    await vi.advanceTimersByTimeAsync(3200);
    expect(mounted.onComplete).toHaveBeenCalledTimes(1);
    expect(mounted.copy.textContent).toBe(title);
  });

  it.each(["missing context", "failed measurement"])(
    "falls back to complete particle text for %s and completes asynchronously",
    async (failure) => {
      if (failure === "missing context") contextAvailable = false;
      else measurementFails = true;
      const mounted = mount("particle");
      expect(mounted.copy.textContent).toBe(mounted.title);
      expect(mounted.onComplete).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(3200);
      expect(mounted.onComplete).toHaveBeenCalledTimes(1);
      expect(mounted.copy.textContent).toBe(mounted.title);
      expect(pendingFrames.size).toBe(0);
    },
  );

  it.each(kinds)(
    "keeps an over-budget %s title complete without animated allocation",
    async (kind) => {
      const title = "👩‍💻".repeat(97);
      const mounted = mount(kind, title);
      expect(mounted.copy.textContent).toBe(title);
      expect(mounted.copy.children).toHaveLength(0);
      expect(canvases).toHaveLength(0);
      expect(pendingFrames.size).toBe(0);
      expect(mounted.onComplete).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(3200);
      expect(mounted.onComplete).toHaveBeenCalledTimes(1);
      expectParentState(mounted);
    },
  );

  it.each(["stroke", "particle"] as const)(
    "does not finish %s for unchanged geometry or subpixel observer notifications",
    async (kind) => {
      const mounted = mount(kind);
      const observer = TestResizeObserver.all.at(-1);
      expect(observer?.target).toBe(mounted.copy);
      observer?.callback();
      mounted.copy.rect = {
        ...mounted.copy.rect,
        width: mounted.copy.rect.width + 1,
        height: mounted.copy.rect.height - 1,
      };
      observer?.callback();
      expect(mounted.onComplete).not.toHaveBeenCalled();
      expect(mounted.copy.dataset.titleVisual).toBe(kind);
      expect(observer?.disconnect).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(3200);
      expect(mounted.onComplete).toHaveBeenCalledTimes(1);
      expect(observer?.disconnect).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["stroke", "width"],
    ["stroke", "height"],
    ["particle", "width"],
    ["particle", "height"],
  ] as const)(
    "settles %s immediately when measured %s changes and releases all work",
    async (kind, dimension) => {
      const mounted = mount(kind);
      const observer = TestResizeObserver.all.at(-1);
      expect(observer).toBeDefined();
      nextFrame();
      const lateFrames = [...allFrames];
      mounted.copy.rect = { ...mounted.copy.rect, [dimension]: mounted.copy.rect[dimension] + 2 };
      observer?.callback();
      expect(mounted.onComplete).toHaveBeenCalledTimes(1);
      expect(mounted.copy.textContent).toBe(mounted.title);
      expect(mounted.copy.children).toHaveLength(0);
      expect(mounted.copy.dataset.titleVisual).toBeUndefined();
      expect(pendingFrames.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(observer?.disconnect).toHaveBeenCalledTimes(1);
      expectParentState(mounted);
      observer?.callback();
      for (const callback of lateFrames) callback(4000);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(mounted.onComplete).toHaveBeenCalledTimes(1);
      expect(pendingFrames.size).toBe(0);
    },
  );

  it.each(["stroke", "particle"] as const)(
    "disconnects the %s geometry observer on cancellation and ignores its late notification",
    async (kind) => {
      const mounted = mount(kind);
      const observer = TestResizeObserver.all.at(-1);
      expect(observer?.target).toBe(mounted.copy);
      mounted.dispose();
      expect(observer?.disconnect).toHaveBeenCalledTimes(1);
      expect(observer?.target).toBeUndefined();
      mounted.copy.rect = { ...mounted.copy.rect, width: 800 };
      observer?.callback();
      await vi.advanceTimersByTimeAsync(4000);
      expect(mounted.onComplete).not.toHaveBeenCalled();
      expect(mounted.copy.textContent).toBe(mounted.title);
      expectParentState(mounted);
    },
  );

  it.each(["stroke", "particle"] as const)(
    "measures actual UTF-16 text ranges and preserves both %s title lines",
    async (kind) => {
      const title = "一e\u0301👩‍💻二三四五六";
      const segments = Array.from(
        new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(title),
      );
      const lineTexts = [segments.slice(0, 4), segments.slice(4)].map((line) =>
        line.map((part) => part.segment).join(""),
      );
      const range = new TestRange();
      const createRange = vi.fn(() => range);
      Object.assign(document, { createRange });
      const mounted = mount(kind, title);
      expect(createRange).toHaveBeenCalledTimes(1);
      expect(range.setStart.mock.calls.map((call) => call[1])).toEqual(
        segments.map((part) => part.index),
      );
      expect(range.setEnd.mock.calls.map((call) => call[1])).toEqual(
        segments.map((part) => part.index + part.segment.length),
      );
      const textNode = range.setStart.mock.calls[0]?.[0];
      expect(textNode?.nodeType).toBe(3);
      expect(textNode?.textContent).toBe(title);
      expect(range.setStart.mock.calls.every((call) => call[0] === textNode)).toBe(true);
      expect(range.detach).toHaveBeenCalledTimes(1);
      if (kind === "stroke") {
        const svgText = mounted.copy.querySelectorAll("text");
        expect(svgText.map((node) => node.textContent)).toEqual(
          lineTexts.flatMap((line) => [line, line]),
        );
        const firstLineY = Number(svgText[0]?.getAttribute("y"));
        const secondLineY = Number(svgText[2]?.getAttribute("y"));
        expect(secondLineY - firstLineY).toBeCloseTo(32, 10);
      } else {
        const paintedLines = canvases.flatMap(
          (canvas) => canvas.context?.fillText.mock.calls ?? [],
        );
        expect(paintedLines.map((call) => call[0])).toEqual(lineTexts);
        expect(Number(paintedLines[1]?.[2]) - Number(paintedLines[0]?.[2])).toBeCloseTo(32, 10);
      }
      await vi.advanceTimersByTimeAsync(3200);
      expect(mounted.onComplete).toHaveBeenCalledTimes(1);
      expect(mounted.copy.textContent).toBe(title);
    },
  );

  it.each(["tech", "blur"] as const)(
    "keeps CJK %s wrapping opportunities without splitting combined glyphs",
    (kind) => {
      const title = "中文 カタ 한글 e\u0301👩‍💻 English";
      const mounted = mount(kind, title);
      const words = mounted.copy.querySelectorAll(".home-title-visual__word");
      const seen: string[] = [];
      for (const word of words) {
        const glyphs = word.querySelectorAll(".home-title-visual__glyph");
        const letters = glyphs.map(
          (glyph) =>
            glyph.querySelector(".home-title-visual__outline")?.textContent ?? glyph.textContent,
        );
        seen.push(...letters);
        if (
          letters.some((letter) =>
            /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(letter),
          )
        ) {
          expect(letters).toHaveLength(1);
        }
      }
      const expected = Array.from(
        new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(title),
        (part) => part.segment,
      ).filter((letter) => !/\s/u.test(letter));
      expect(seen).toEqual(expected);
      expect(seen).toContain("e\u0301");
      expect(seen).toContain("👩‍💻");
    },
  );
});
