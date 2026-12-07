import { describe, expect, it } from "vitest";
import { reasoningMenuIndex, reasoningMenuNextIndex } from "./solid-reasoning-menu";

describe("discrete solid-theme reasoning options", () => {
  it.each([
    [Number.NaN, 0],
    [-4, 0],
    [1.6, 2],
    [100, 2],
  ])("bounds saved value %s to a real option", (value, expected) => {
    expect(reasoningMenuIndex(value, 3)).toBe(expected);
  });
  it("wraps keyboard focus without changing a value, including a one-option model", () => {
    expect(reasoningMenuNextIndex("ArrowDown", 2, 3)).toBe(0);
    expect(reasoningMenuNextIndex("ArrowUp", 0, 3)).toBe(2);
    expect(reasoningMenuNextIndex("Home", 2, 3)).toBe(0);
    expect(reasoningMenuNextIndex("End", 0, 3)).toBe(2);
    expect(reasoningMenuNextIndex("ArrowDown", 0, 1)).toBe(0);
    expect(reasoningMenuNextIndex("ArrowDown", 0, 0)).toBeNull();
    expect(reasoningMenuNextIndex("Enter", 1, 3)).toBeNull();
  });
});
