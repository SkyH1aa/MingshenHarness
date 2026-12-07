import { describe, expect, it } from "vitest";
import { elapsedSecondsBetween } from "./run-elapsed";

describe("elapsedSecondsBetween", () => {
  it("floors completed durations to whole seconds", () => {
    expect(elapsedSecondsBetween(1_000, 66_999)).toBe(65);
  });

  it("clamps clock skew and missing timestamps to zero", () => {
    expect(elapsedSecondsBetween(2_000, 1_000)).toBe(0);
    expect(elapsedSecondsBetween(null, 1_000)).toBe(0);
    expect(elapsedSecondsBetween(1_000, Number.NaN)).toBe(0);
  });
});
