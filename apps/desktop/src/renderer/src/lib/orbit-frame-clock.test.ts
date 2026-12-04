import { afterEach, describe, expect, it, vi } from "vitest";
import { createOrbitRenderPressure, subscribeOrbitFrames } from "./orbit-frame-clock";

function fakeDisplay() {
  let now = 0;
  let id = 0;
  const pending = new Map<number, FrameRequestCallback>();
  const host = {
    requestAnimationFrame: vi.fn((callback: FrameRequestCallback) => {
      pending.set(++id, callback);
      return id;
    }),
    cancelAnimationFrame: vi.fn((frame: number) => pending.delete(frame)),
  };
  vi.stubGlobal("window", host);
  vi.spyOn(performance, "now").mockImplementation(() => now);
  return {
    pending,
    tick(timestamp: number) {
      now = timestamp;
      const callbacks = [...pending.values()];
      pending.clear();
      for (const callback of callbacks) callback(timestamp);
    },
  };
}

describe("shared Orbit display clock", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([60, 120, 144])("preserves 60/30/24 Hz cadence on a %s Hz display", (refreshRate) => {
    const display = fakeDisplay();
    const fast = vi.fn();
    const medium = vi.fn();
    const economy = vi.fn();
    const a = subscribeOrbitFrames(fast);
    const b = subscribeOrbitFrames(medium);
    const c = subscribeOrbitFrames(economy);
    a.setRate(60);
    b.setRate(30);
    c.setRate(24);
    expect(display.pending.size).toBe(1);
    for (let frame = 1; frame <= refreshRate * 2; frame++)
      display.tick((frame * 1000) / refreshRate);
    expect(fast.mock.calls.length).toBeGreaterThanOrEqual(119);
    expect(fast.mock.calls.length).toBeLessThanOrEqual(120);
    expect(medium.mock.calls.length).toBe(60);
    expect(economy.mock.calls.length).toBe(48);
    expect(economy.mock.calls.reduce((sum, call) => sum + call[1], 0)).toBeCloseTo(2000, 6);
    a.dispose();
    b.dispose();
    c.dispose();
    expect(display.pending.size).toBe(0);
  });

  it("drops overdue frames without catch-up and reports real elapsed time", () => {
    const display = fakeDisplay();
    const draw = vi.fn();
    const client = subscribeOrbitFrames(draw);
    client.setRate(60);
    display.tick(1000);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(draw).toHaveBeenLastCalledWith(1000, 1000);
    display.tick(1017);
    expect(draw).toHaveBeenCalledTimes(2);
    client.dispose();
  });

  it("cancels the last subscriber and ignores an already queued stale callback", () => {
    const display = fakeDisplay();
    const draw = vi.fn();
    const client = subscribeOrbitFrames(draw);
    client.setRate(30);
    const stale = [...display.pending.values()][0];
    client.setRate(30);
    expect(display.pending.size).toBe(1);
    client.dispose();
    stale?.(1000);
    expect(draw).not.toHaveBeenCalled();
    expect(display.pending.size).toBe(0);
    client.setRate(60);
    expect(display.pending.size).toBe(0);
  });

  it("reduces geometry on sustained pressure and recovers with hysteresis", () => {
    const pressure = createOrbitRenderPressure();
    expect(pressure.sample(50, 0.5, 60)).toBe(false);
    expect(pressure.sample(50, 0.5, 60)).toBe(false);
    expect(pressure.sample(50, 0.5, 60)).toBe(true);
    for (let index = 0; index < 89; index++) expect(pressure.sample(16.67, 0.5, 60)).toBe(true);
    expect(pressure.sample(16.67, 0.5, 60)).toBe(false);
    pressure.sample(16.67, 8, 60);
    pressure.sample(16.67, 8, 60);
    expect(pressure.sample(16.67, 8, 60)).toBe(true);
    pressure.reset();
    expect(pressure.sample(16.67, 0.5, 60)).toBe(false);
  });
});
