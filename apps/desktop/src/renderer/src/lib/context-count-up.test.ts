import { describe, expect, it } from "vitest";
import {
  CONTEXT_COUNT_DURATION_MS,
  type ContextCountSnapshot,
  contextCountText,
  countUpExpo,
  createContextCountDriver,
} from "./context-count-up";

function fixture() {
  let now = 0;
  let sequence = 0;
  let scheduled = 0;
  const frames = new Map<number, (time: number) => void>();
  const output: { text: string; state: string }[] = [];
  const driver = createContextCountDriver({
    now: () => now,
    requestFrame: (callback) => {
      frames.set(++sequence, callback);
      scheduled++;
      return sequence;
    },
    cancelFrame: (handle) => {
      frames.delete(handle);
    },
    render: (text, state) => {
      output.push({ text, state });
    },
  });
  const snapshot = (value: number | null, patch: Partial<ContextCountSnapshot> = {}) => ({
    identity: "session/model/provider",
    value,
    format: "percent" as const,
    minimum: false,
    running: false,
    ...patch,
  });
  return {
    driver,
    frames,
    output,
    snapshot,
    get scheduled() {
      return scheduled;
    },
    time: (value: number) => {
      now = value;
    },
    step: (value: number) => {
      now = value;
      const pending = [...frames.values()];
      frames.clear();
      for (const frame of pending) frame(value);
    },
  };
}

describe("authoritative context CountUp", () => {
  it("keeps unknown, zero and sub-percent values distinct", () => {
    expect(contextCountText(null, "percent")).toBe("—");
    expect(contextCountText(0, "percent")).toBe("0%");
    expect(contextCountText(0, "percent", true)).toBe("<1%");
    expect(contextCountText(Number.NaN, "tokens")).toBe("—");
    expect(contextCountText(-1, "tokens")).toBe("—");
    expect(contextCountText(12_500, "tokens")).toBe("12.5K");
    expect(countUpExpo(0)).toBe(0);
    expect(countUpExpo(1)).toBe(1);
  });

  it("does not invent a zero-to-known animation or animate between different identities", () => {
    const f = fixture();
    f.driver.setAllowed(true);
    f.driver.update(f.snapshot(null));
    f.driver.update(f.snapshot(42));
    f.driver.update(f.snapshot(75, { identity: "other-session/model/provider" }));
    expect(f.scheduled).toBe(0);
    expect(f.output.map((row) => row.text)).toEqual(["—", "42%", "75%"]);
  });

  it("interpolates settled same-authority values using bounded upstream expo easing", () => {
    const f = fixture();
    f.driver.setAllowed(true);
    f.driver.update(f.snapshot(20));
    f.time(500);
    f.driver.update(f.snapshot(60));
    expect(f.frames.size).toBe(1);
    f.step(500 + CONTEXT_COUNT_DURATION_MS / 2);
    const value = Number.parseInt(f.output.at(-1)?.text ?? "", 10);
    expect(value).toBeGreaterThan(20);
    expect(value).toBeLessThanOrEqual(60);
    f.step(500 + CONTEXT_COUNT_DURATION_MS);
    expect(f.output.at(-1)).toEqual({ text: "60%", state: "settled" });
    expect(f.frames.size).toBe(0);
  });

  it("never schedules or restarts frame work for token-stream values", () => {
    const f = fixture();
    f.driver.setAllowed(true);
    f.driver.update(f.snapshot(10));
    for (let value = 11; value < 271; value++)
      f.driver.update(f.snapshot(value, { running: true }));
    f.driver.update(f.snapshot(270, { running: false }));
    expect(f.scheduled).toBe(0);
    expect(f.output.at(-1)).toEqual({ text: "270%", state: "settled" });
  });

  it("animates a real final value change only after streaming has ended", () => {
    const f = fixture();
    f.driver.setAllowed(true);
    f.driver.update(f.snapshot(10));
    f.driver.update(f.snapshot(20, { running: true }));
    f.driver.update(f.snapshot(40, { running: true }));
    expect(f.scheduled).toBe(0);
    expect(f.output.at(-1)).toEqual({ text: "40%", state: "settled" });

    f.time(500);
    f.driver.update(f.snapshot(60));
    expect(f.frames.size).toBe(1);
    f.step(500 + CONTEXT_COUNT_DURATION_MS / 2);
    expect(Number.parseInt(f.output.at(-1)?.text ?? "", 10)).toBeGreaterThan(40);
    f.step(500 + CONTEXT_COUNT_DURATION_MS);
    expect(f.output.at(-1)).toEqual({ text: "60%", state: "settled" });
    expect(f.frames.size).toBe(0);
  });

  it("settles immediately on power/reduced-motion/visibility pause and cancels stale frames", () => {
    const f = fixture();
    f.driver.setAllowed(true);
    f.driver.update(f.snapshot(10));
    f.time(500);
    f.driver.update(f.snapshot(80));
    f.driver.setAllowed(false);
    expect(f.frames.size).toBe(0);
    expect(f.output.at(-1)?.text).toBe("80%");
    f.driver.setAllowed(true);
    expect(f.frames.size).toBe(0);
    f.time(1000);
    f.driver.update(f.snapshot(90));
    expect(f.frames.size).toBe(1);
    f.driver.dispose();
    f.driver.dispose();
    expect(f.frames.size).toBe(0);
    const count = f.output.length;
    f.driver.update(f.snapshot(100));
    expect(f.output).toHaveLength(count);
  });

  it("does not restart a running interpolation for unchanged props or rapid snapshots", () => {
    const f = fixture();
    f.driver.setAllowed(true);
    f.driver.update(f.snapshot(10));
    f.time(500);
    f.driver.update(f.snapshot(80));
    const scheduled = f.scheduled;
    for (let count = 0; count < 100; count++) f.driver.update(f.snapshot(80));
    expect(f.scheduled).toBe(scheduled);
    f.time(510);
    f.driver.update(f.snapshot(81));
    expect(f.frames.size).toBe(0);
    expect(f.output.at(-1)?.text).toBe("81%");
  });
});
