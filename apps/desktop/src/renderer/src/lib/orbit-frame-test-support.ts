import { vi } from "vitest";
import type { OrbitBackdropMetrics } from "./orbit-background-scenes";

export function createOrbitFrameHarness() {
  let now = 0;
  let sequence = 0;
  const pending = new Map<number, FrameRequestCallback>();
  const requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
    const id = ++sequence;
    pending.set(id, callback);
    return id;
  });
  const cancelAnimationFrame = vi.fn((id: number) => {
    pending.delete(id);
  });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const tick = (timestamp: number) => {
    now = timestamp;
    const callbacks = [...pending];
    for (const [id, callback] of callbacks) {
      if (pending.delete(id)) callback(timestamp);
    }
  };
  return {
    pending,
    requestAnimationFrame,
    cancelAnimationFrame,
    tick,
    advance(milliseconds: number, refreshRate = 60) {
      const start = now;
      const frames = Math.floor((milliseconds * refreshRate) / 1000 + 1e-8);
      for (let frame = 1; frame <= frames; frame++) tick(start + (frame * 1000) / refreshRate);
    },
  };
}

export function readOrbitBackdropMetrics(canvas: HTMLCanvasElement): OrbitBackdropMetrics {
  return (canvas as HTMLCanvasElement & { __mingshenBackdropMetrics: OrbitBackdropMetrics })
    .__mingshenBackdropMetrics;
}
