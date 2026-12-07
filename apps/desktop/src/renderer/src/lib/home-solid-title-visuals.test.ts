import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountSolidHomeTitleVisual, type SolidHomeTitleEffect } from "./home-solid-title-visuals";

class Piece {
  className = "";
  dataset: Record<string, string> = {};
  properties = new Map<string, string>();
  style: Record<string, unknown> & { setProperty: (key: string, value: string) => void } = {
    setProperty: (key, value) => {
      this.properties.set(key, value);
    },
  };
  children: Piece[] = [];
  ownText = "";
  ownerDocument: unknown;
  classList = {
    add: (value: string) => {
      this.className = `${this.className} ${value}`.trim();
    },
    remove: (value: string) => {
      this.className = this.className
        .split(" ")
        .filter((part) => part !== value)
        .join(" ");
    },
    toggle: (value: string, force: boolean) => {
      this.classList.remove(value);
      if (force) this.classList.add(value);
    },
  };
  get textContent(): string {
    return this.ownText + this.children.map((child) => child.textContent).join("");
  }
  set textContent(value: string) {
    this.ownText = value;
    this.children = [];
  }
  set innerHTML(_value: string) {
    throw new Error("Do not parse title markup");
  }
  append(...children: Piece[]) {
    this.children.push(...children);
  }
  replaceChildren(...children: Piece[]) {
    this.ownText = "";
    this.children = children;
  }
  find(className: string): Piece[] {
    return this.children.flatMap((child) => [
      ...(child.className.split(" ").includes(className) ? [child] : []),
      ...child.find(className),
    ]);
  }
}

const kinds: SolidHomeTitleEffect[] = [
  "fold",
  "split",
  "blur",
  "text-type",
  "shuffle",
  "decrypted",
];

describe("solid foreground title effects", () => {
  let created: Piece[];
  let doc: { createElement: ReturnType<typeof vi.fn>; defaultView: unknown };
  const title = "中e\u0301👩‍💻文 English";
  beforeEach(() => {
    vi.useFakeTimers();
    created = [];
    doc = {
      createElement: vi.fn((tag: string) => {
        expect(tag).toBe("span");
        const node = new Piece();
        node.ownerDocument = doc;
        created.push(node);
        return node;
      }),
      defaultView: { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout },
    };
  });
  afterEach(() => {
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const mount = (kind: SolidHomeTitleEffect, text = title) => {
    const copy = new Piece();
    copy.className = "user-owned";
    copy.ownerDocument = doc;
    copy.dataset.titleEffectCycles = "42";
    const completed = vi.fn();
    const dispose = mountSolidHomeTitleVisual(
      copy as unknown as HTMLElement,
      text,
      kind,
      completed,
    );
    return { copy, completed, dispose };
  };

  it.each(kinds)(
    "renders %s with bounded glyph structure and restores exact Unicode once",
    (kind) => {
      const mounted = mount(kind);
      expect(mounted.copy.dataset.titleVisual).toBe(kind);
      expect(created.length).toBeLessThan(600);
      const ghosts = mounted.copy.find("solid-title__ghost").map((piece) => piece.textContent);
      expect(ghosts).toContain("e\u0301");
      expect(ghosts).toContain("👩‍💻");
      expect(ghosts.join("")).toBe(title.replace(/\s/gu, ""));
      const animated = mounted.copy.find(
        kind === "shuffle" ? "solid-title__reel" : "solid-title__face",
      );
      expect(animated).toHaveLength(ghosts.length);
      expect(animated.every((piece) => piece.dataset.titleGlyph !== undefined)).toBe(true);
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(2200);
      expect(mounted.completed).toHaveBeenCalledTimes(1);
      expect(mounted.copy.textContent).toBe(title);
      expect(mounted.copy.children).toHaveLength(0);
      expect(mounted.copy.className).toBe("user-owned");
      expect(mounted.copy.dataset.titleEffectCycles).toBe("42");
      expect(mounted.copy.dataset.titleVisual).toBeUndefined();
      mounted.dispose();
      vi.advanceTimersByTime(20_000);
      expect(mounted.completed).toHaveBeenCalledTimes(1);
    },
  );

  it.each(kinds)("cancels %s immediately and leaves no scheduling", (kind) => {
    const mounted = mount(kind);
    vi.advanceTimersByTime(350);
    mounted.dispose();
    mounted.dispose();
    vi.advanceTimersByTime(20_000);
    expect(mounted.completed).not.toHaveBeenCalled();
    expect(mounted.copy.textContent).toBe(title);
    expect(mounted.copy.dataset.titleVisualFrame).toBeUndefined();
  });

  it.each(["text-type", "decrypted"] as const)(
    "updates real %s glyphs instead of only labeling the effect",
    (kind) => {
      const mounted = mount(kind);
      const state = () =>
        mounted.copy
          .find("solid-title__face")
          .map((piece) => [piece.textContent, piece.style.opacity, piece.className]);
      const first = state();
      vi.advanceTimersByTime(700);
      expect(state()).not.toEqual(first);
      expect(Number(mounted.copy.dataset.titleVisualFrame)).toBeGreaterThan(1);
      mounted.dispose();
    },
  );

  it("preserves complete typing hold without replacing the final glyph with a caret", () => {
    const mounted = mount("text-type", "文字");
    vi.advanceTimersByTime(1400);
    expect(
      mounted.copy.find("solid-title__face").every((piece) => piece.style.opacity === "1"),
    ).toBe(true);
    expect(mounted.copy.find("solid-title__face--caret")).toHaveLength(0);
    mounted.dispose();
  });

  it.each(kinds)("keeps an over-budget %s title static without allocating nodes", (kind) => {
    const text = "👩‍💻".repeat(97);
    const mounted = mount(kind, text);
    expect(created).toHaveLength(0);
    expect(mounted.copy.textContent).toBe(text);
    vi.advanceTimersByTime(1);
    expect(mounted.completed).toHaveBeenCalledTimes(1);
    mounted.dispose();
  });
});
