import { describe, expect, it, vi } from "vitest";
import { reportStartupAfterPaint, waitForBootstrapPaint } from "./startup-renderer-paint";

function frameHost() {
  const callbacks = new Map<number, FrameRequestCallback>();
  let nextHandle = 1;
  return {
    callbacks,
    host: {
      requestAnimationFrame: vi.fn((callback: FrameRequestCallback) => {
        const handle = nextHandle++;
        callbacks.set(handle, callback);
        return handle;
      }),
      cancelAnimationFrame: vi.fn((handle: number) => callbacks.delete(handle)),
    },
    runNext() {
      const next = callbacks.entries().next().value as [number, FrameRequestCallback] | undefined;
      if (!next) throw new Error("No animation frame is pending.");
      callbacks.delete(next[0]);
      next[1](performance.now());
    },
  };
}

describe("startup renderer paint acknowledgement", () => {
  it("allows an occluded reload to load the app without fabricating a paint", async () => {
    vi.useFakeTimers();
    try {
      const frames = frameHost();
      const report = vi.fn();
      const load = vi.fn();
      const ready = waitForBootstrapPaint(report, frames.host).then(load);
      await vi.advanceTimersByTimeAsync(249);
      expect(load).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await ready;
      expect(load).toHaveBeenCalledOnce();
      expect(report).not.toHaveBeenCalled();
      frames.runNext();
      expect(report).not.toHaveBeenCalled();
      frames.runNext();
      expect(report).toHaveBeenCalledOnce();
      expect(load).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("loads immediately after normal paint without leaving a pending timer", async () => {
    vi.useFakeTimers();
    try {
      const frames = frameHost();
      const report = vi.fn();
      const ready = waitForBootstrapPaint(report, frames.host);
      frames.runNext();
      frames.runNext();
      await ready;
      expect(report).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports only after two committed animation frames", () => {
    const frames = frameHost();
    const report = vi.fn();
    reportStartupAfterPaint(report, frames.host);

    frames.runNext();
    expect(report).not.toHaveBeenCalled();
    frames.runNext();
    expect(report).toHaveBeenCalledOnce();
  });

  it("cancels the pending frame and suppresses acknowledgement", () => {
    const frames = frameHost();
    const report = vi.fn();
    const cancel = reportStartupAfterPaint(report, frames.host);

    frames.runNext();
    cancel();
    expect(frames.host.cancelAnimationFrame).toHaveBeenCalledOnce();
    expect(frames.callbacks.size).toBe(0);
    expect(report).not.toHaveBeenCalled();
  });
});
