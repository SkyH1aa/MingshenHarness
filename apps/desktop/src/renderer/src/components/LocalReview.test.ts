import { describe, expect, it, vi } from "vitest";
import { reviewCountsUnavailable } from "./LocalReview";

vi.mock("../i18n", () => ({ useLocale: () => "zh-CN" }));

describe("review line count availability", () => {
  it("distinguishes an unavailable diff from a legitimate zero-line change", () => {
    const empty = { diff: null, additions: 0, deletions: 0 };
    expect(reviewCountsUnavailable({ ...empty, countsAvailable: false }, [])).toBe(true);
    expect(reviewCountsUnavailable({ ...empty, countsAvailable: true }, [])).toBe(false);
    expect(reviewCountsUnavailable({ ...empty, countsAvailable: true }, ["file warning"])).toBe(
      false,
    );
    expect(reviewCountsUnavailable(empty, ["legacy warning"])).toBe(true);
    expect(reviewCountsUnavailable(empty, [])).toBe(false);
  });

  it("marks a truncated diff unavailable even when partial counts are nonzero", () => {
    expect(
      reviewCountsUnavailable(
        {
          diff: { lines: [], truncated: true },
          additions: 5,
          deletions: 2,
          countsAvailable: false,
        },
        [],
      ),
    ).toBe(true);
  });
});
