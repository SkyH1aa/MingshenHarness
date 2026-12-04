import { describe, expect, it, vi } from "vitest";
import { createHomeSignatureDecisions } from "./home-signature-decision";

describe("first empty-session signature decision", () => {
  it("uses the exact fifteen-percent interval, never a visual-test override", () => {
    const decide = createHomeSignatureDecisions();
    const shown = Array.from({ length: 1000 }, (_, index) =>
      decide(String(index), () => index / 1000),
    );
    expect(shown.filter(Boolean)).toHaveLength(150);
    expect(decide("at-boundary", () => 0.15)).toBe(false);
    expect(decide("below-boundary", () => 0.149999)).toBe(true);
  });
  it.each([true, false])("does not reroll a %s receipt on a render or remount", (visible) => {
    const random = vi.fn(() => (visible ? 0.1 : 0.8));
    const decide = createHomeSignatureDecisions();
    for (let render = 0; render < 50; render++)
      expect(decide("same-session", random)).toBe(visible);
    expect(random).toHaveBeenCalledTimes(1);
  });
  it("restores its receipt after renderer reload without drawing another random value", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };
    expect(createHomeSignatureDecisions(() => storage)("persisted", () => 0.14)).toBe(true);
    const random = vi.fn(() => 0.99);
    expect(createHomeSignatureDecisions(() => storage)("persisted", random)).toBe(true);
    expect(random).not.toHaveBeenCalled();
  });
  it("makes a distinct one-time decision for the next empty session", () => {
    const random = vi.fn().mockReturnValueOnce(0.1).mockReturnValueOnce(0.8);
    const decide = createHomeSignatureDecisions();
    expect(decide("first", random)).toBe(true);
    expect(decide("first", random)).toBe(true);
    expect(decide("next", random)).toBe(false);
    expect(decide("next", random)).toBe(false);
    expect(decide("first", random)).toBe(true);
    expect(random).toHaveBeenCalledTimes(2);
  });
  it("keeps one in-memory receipt when storage is unavailable and rejects invalid samples", () => {
    const decide = createHomeSignatureDecisions(() => {
      throw new Error("denied");
    });
    const random = vi.fn(() => 0.1);
    expect(decide("restricted", random)).toBe(true);
    expect(decide("restricted", random)).toBe(true);
    expect(random).toHaveBeenCalledTimes(1);
    for (const sample of [Number.NaN, Number.POSITIVE_INFINITY, -0.01, 1])
      expect(decide(String(sample), () => sample)).toBe(false);
    expect(decide("", random)).toBe(false);
    expect(random).toHaveBeenCalledTimes(1);
  });
});
