import { afterEach, describe, expect, it, vi } from "vitest";
import { floatingPanelPosition } from "./floating-panel";
import { observePanelAnchor } from "./use-floating-panel";

describe("floating menus stay within usable viewport space", () => {
  it.each([120, 340, 600, 650])("fits a long menu near viewport y=%s", (top) => {
    const viewport = { width: 1040, height: 680 };
    const position = floatingPanelPosition(
      { top, bottom: top + 36, left: 950, width: 500 },
      viewport,
      { maxHeight: 480, minWidth: 350 },
    );
    const y = position.top ?? viewport.height - (position.bottom ?? 0) - position.maxHeight;
    expect(y).toBeGreaterThanOrEqual(12);
    expect(y + position.maxHeight).toBeLessThanOrEqual(viewport.height - 12);
    expect(position.left + position.width).toBeLessThanOrEqual(viewport.width - 12);
    expect(position.maxHeight).toBeGreaterThan(200);
  });
  it("uses a bottom anchor above a tall composer and preserves bounded height", () => {
    const position = floatingPanelPosition(
      { top: 160, bottom: 650, left: 280, width: 740 },
      { width: 1040, height: 680 },
      { maxHeight: 560, width: 430, preferAbove: true },
    );
    expect(position.bottom).toBe(526);
    expect(position.maxHeight).toBe(142);
    expect(position.width).toBe(430);
  });
});

describe("floating menu invalidation", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("ignores transcript and menu scrolling, batches geometry changes and cancels on close", () => {
    const listeners = new Map<string, EventListener>();
    const frames = new Map<number, FrameRequestCallback>();
    let next = 0;
    let resize: () => void = () => {};
    const disconnect = vi.fn();
    class TestNode {
      isConnected = true;
      constructor(readonly parent?: TestNode) {}
      closest() {
        return this.parent;
      }
      contains(other: TestNode) {
        return this === other || this === other.parent;
      }
    }
    vi.stubGlobal("Node", TestNode);
    vi.stubGlobal("window", {
      addEventListener: (type: string, fn: EventListener) => listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type),
      requestAnimationFrame: (fn: FrameRequestCallback) => {
        frames.set(++next, fn);
        return next;
      },
      cancelAnimationFrame: (id: number) => frames.delete(id),
    });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe = vi.fn();
        disconnect = disconnect;
      },
    );
    const composer = new TestNode();
    const panel = new TestNode();
    const trigger = new TestNode(composer);
    const place = vi.fn();
    const close = observePanelAnchor(
      trigger as unknown as Element,
      { current: panel as unknown as HTMLElement },
      place,
    );
    const scroll = (target: TestNode) => listeners.get("scroll")?.({ target } as unknown as Event);
    for (let i = 0; i < 120; i++) scroll(new TestNode());
    scroll(new TestNode(panel));
    expect(frames.size).toBe(0);
    scroll(composer);
    expect(frames.size).toBe(1);
    resize();
    listeners.get("resize")?.(new Event("resize"));
    expect(frames.size).toBe(1);
    frames.get(1)?.(16);
    frames.delete(1);
    expect(place).toHaveBeenCalledOnce();
    resize();
    expect(frames.size).toBe(1);
    close();
    expect(frames.size).toBe(0);
    expect(listeners.size).toBe(0);
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
