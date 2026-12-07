import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mountStudioDither,
  mountStudioGallery,
  mountStudioSpiral3d,
} from "./image-studio-background-runtime";
import type { FlowState } from "./orbit-flow-lifecycle";

const flow = vi.hoisted(() => ({
  next: undefined as ((state: FlowState) => void) | undefined,
  cleanup: vi.fn(),
  initial: "running" as FlowState,
}));
const three = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), dispose: vi.fn() }));
vi.mock("./image-studio-spiral3d", () => ({ createStudioSpiral3d: three.create }));
vi.mock("./image-studio-drift-wall", () => ({
  mountImageStudioDriftWall: (
    _layer: HTMLElement,
    enabled: boolean,
    listener?: (state: FlowState) => void,
  ) => {
    flow.next = listener;
    listener?.(enabled ? flow.initial : "paused");
    return flow.cleanup;
  },
}));

class TestObserver {
  static entries: TestObserver[] = [];
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(readonly callback: () => void) {
    TestObserver.entries.push(this);
  }
}

describe("empty studio background runtime", () => {
  let cleanup: (() => void) | undefined;
  let scheduled: ((now: number) => void) | undefined;
  const request = vi.fn((callback: (now: number) => void) => {
    scheduled = callback;
    return 1;
  });
  const cancel = vi.fn();
  beforeEach(() => {
    TestObserver.entries = [];
    flow.cleanup.mockClear();
    flow.next = undefined;
    flow.initial = "running";
    three.create.mockReset().mockReturnValue({ update: three.update, dispose: three.dispose });
    three.update.mockClear();
    three.dispose.mockClear();
    request.mockClear();
    cancel.mockClear();
    scheduled = undefined;
    vi.stubGlobal("window", { requestAnimationFrame: request, cancelAnimationFrame: cancel });
    vi.stubGlobal("document", { documentElement: { dataset: { theme: "day" } } });
    vi.stubGlobal("MutationObserver", TestObserver);
    vi.stubGlobal("ResizeObserver", TestObserver);
  });
  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
    vi.unstubAllGlobals();
  });

  it("runs gallery geometry on the compositor, pauses all animations and cancels on unmount", () => {
    const animations: Array<{
      pause: ReturnType<typeof vi.fn>;
      play: ReturnType<typeof vi.fn>;
      cancel: ReturnType<typeof vi.fn>;
      currentTime: number;
      playbackRate: number;
    }> = [];
    const items = Array.from({ length: 15 }, () => ({
      style: {},
      animate: vi.fn(() => {
        const animation = {
          pause: vi.fn(),
          play: vi.fn(),
          cancel: vi.fn(),
          currentTime: 0,
          playbackRate: 1,
        };
        animations.push(animation);
        return animation;
      }),
    }));
    const layer = {
      dataset: {},
      clientWidth: 800,
      clientHeight: 600,
      querySelectorAll: () => items,
    };
    cleanup = mountStudioGallery(layer as unknown as HTMLElement, "infinite-spiral", true);
    expect(animations).toHaveLength(15);
    expect(animations.every((animation) => animation.play.mock.calls.length === 1)).toBe(true);
    expect(new Set(animations.map((animation) => animation.currentTime)).size).toBe(15);
    flow.next?.("economy");
    expect(animations.every((animation) => animation.playbackRate === 0.4)).toBe(true);
    flow.next?.("paused");
    expect(animations.every((animation) => animation.pause.mock.calls.length >= 2)).toBe(true);
    expect(request).not.toHaveBeenCalled();
    cleanup();
    cleanup = undefined;
    expect(animations.every((animation) => animation.cancel.mock.calls.length === 1)).toBe(true);
    expect(TestObserver.entries.every((entry) => entry.disconnect.mock.calls.length === 1)).toBe(
      true,
    );
    expect(flow.cleanup).toHaveBeenCalledOnce();
  });

  it("leaves galleries static without animation allocations when disabled", () => {
    const item = { style: {}, animate: vi.fn() };
    const layer = {
      dataset: {},
      clientWidth: 800,
      clientHeight: 600,
      querySelectorAll: () => [item],
    };
    cleanup = mountStudioGallery(layer as unknown as HTMLElement, "orbit-images", false);
    expect(item.animate).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("caps dither allocation at 160x96 and never paints from a stale frame after pause", () => {
    const context = {
      createImageData: vi.fn((width, height) => ({
        data: new Uint8ClampedArray(width * height * 4),
      })),
      putImageData: vi.fn(),
    };
    const canvas = { width: 0, height: 0, getContext: () => context };
    const layer = { dataset: {}, querySelector: () => canvas };
    cleanup = mountStudioDither(layer as unknown as HTMLElement, true);
    expect(context.createImageData).toHaveBeenCalledWith(160, 96);
    expect(context.putImageData).toHaveBeenCalledTimes(1);
    scheduled?.(100);
    expect(context.putImageData).toHaveBeenCalledTimes(2);
    const stale = scheduled;
    flow.next?.("paused");
    stale?.(200);
    expect(context.putImageData).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalled();
    cleanup();
    cleanup = undefined;
    stale?.(300);
    expect(context.putImageData).toHaveBeenCalledTimes(2);
    expect(flow.cleanup).toHaveBeenCalledOnce();
  });

  it("moves the same helical gallery in economy and switches back only after a WebGL frame", async () => {
    flow.initial = "economy";
    const animation = {
      play: vi.fn(),
      pause: vi.fn(),
      cancel: vi.fn(),
      currentTime: 0,
      playbackRate: 1,
    };
    const layer = {
      dataset: {} as Record<string, string>,
      clientWidth: 800,
      clientHeight: 600,
      querySelectorAll: () => [{ style: {}, animate: () => animation }],
    };
    cleanup = mountStudioSpiral3d(layer as unknown as HTMLElement, true);
    await vi.dynamicImportSettled();
    expect(three.create).not.toHaveBeenCalled();
    expect(layer.dataset.backgroundRenderer).toBe("compositor-fallback");
    expect(animation.play).toHaveBeenCalledOnce();
    expect(animation.playbackRate).toBe(0.4);
    flow.next?.("running");
    await vi.dynamicImportSettled();
    expect(three.create).toHaveBeenCalledOnce();
    const present = three.create.mock.calls[0]?.[2] as (visible: boolean) => void;
    present(true);
    expect(layer.dataset.backgroundRenderer).toBe("webgl");
    flow.next?.("economy");
    expect(three.update).toHaveBeenLastCalledWith("paused");
    expect(layer.dataset.backgroundRenderer).toBe("compositor-fallback");
    flow.next?.("running");
    expect(three.create).toHaveBeenCalledOnce();
    expect(three.update).toHaveBeenLastCalledWith("running");
    present(true);
    present(false);
    expect(layer.dataset.backgroundRenderer).toBe("compositor-fallback");
    flow.next?.("paused");
    expect(layer.dataset.backgroundRenderer).toBe("static-fallback");
    cleanup();
    cleanup = undefined;
    expect(three.dispose).toHaveBeenCalledOnce();
    expect(animation.cancel).toHaveBeenCalledOnce();
    present(true);
    expect(layer.dataset.backgroundRenderer).toBe("static-fallback");
  });

  it("never loads a WebGL renderer while the 3D setting is disabled", async () => {
    const layer = { dataset: {}, clientWidth: 800, clientHeight: 600, querySelectorAll: () => [] };
    cleanup = mountStudioSpiral3d(layer as unknown as HTMLElement, false);
    await vi.dynamicImportSettled();
    expect(three.create).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });
});
