import { describe, expect, it } from "vitest";
import type { UsageDashboardDay } from "../../../shared/usage-dashboard";
import {
  dashboardAreaSegments,
  dashboardAxisMaximum,
  dashboardDateTickIndices,
  dashboardLocalDate,
  dashboardPresetRange,
  dashboardRangeProblem,
  dashboardTokenLabel,
} from "./harness-dashboard";

function day(date: string, totalTokens: number | null): UsageDashboardDay {
  return {
    date,
    totalTokens,
    inputTokens: null,
    outputTokens: null,
    cachedInputTokens: null,
    cacheCreationInputTokens: null,
    requestCount: 0,
    reportedCount: 0,
    unknownCount: 0,
    partialCount: 0,
    failedCount: 0,
    coverage: totalTokens === null ? "unavailable" : "complete",
  };
}

describe("dashboard calendar ranges", () => {
  it("uses local calendar fields and includes the current day", () => {
    const now = new Date(2026, 0, 3, 23, 59);
    expect(dashboardLocalDate(now)).toBe("2026-01-03");
    expect(dashboardPresetRange(7, now)).toEqual({ from: "2025-12-28", to: "2026-01-03" });
    expect(dashboardPresetRange(30, now)).toEqual({ from: "2025-12-05", to: "2026-01-03" });
  });

  it("handles leap days and daylight-saving calendar boundaries", () => {
    expect(dashboardPresetRange(7, new Date(2024, 2, 3, 12))).toEqual({
      from: "2024-02-26",
      to: "2024-03-03",
    });
    expect(dashboardPresetRange(7, new Date(2026, 2, 30, 12))).toEqual({
      from: "2026-03-24",
      to: "2026-03-30",
    });
    expect(dashboardRangeProblem("2024-01-01", "2024-12-31")).toBeNull();
    expect(dashboardRangeProblem("2024-01-01", "2025-01-01")).toBe("limit");
  });

  it.each([
    ["2026-02-29", "2026-03-01"],
    ["2026-13-01", "2026-12-03"],
    ["2026-2-01", "2026-12-03"],
    ["", "2026-12-03"],
    ["2026-12-03", "invalid"],
  ])("rejects invalid dates %s / %s", (from, to) => {
    expect(dashboardRangeProblem(from, to)).toBe("date");
  });

  it("keeps one day valid and rejects reverse ranges", () => {
    expect(dashboardRangeProblem("2026-12-03", "2026-12-03")).toBeNull();
    expect(dashboardRangeProblem("2026-12-03", "2026-12-02")).toBe("order");
  });
});

describe("dashboard chart formatting", () => {
  it("distinguishes unknown values, reported zero and non-finite inputs", () => {
    expect(dashboardTokenLabel(null, "en")).toBe("—");
    expect(dashboardTokenLabel(0, "en")).toBe("0");
    expect(dashboardTokenLabel(Number.NaN, "en")).toBe("—");
    expect(dashboardTokenLabel(Number.POSITIVE_INFINITY, "en")).toBe("—");
    expect(dashboardTokenLabel(12345, "en")).toBe("12,345");
    expect(dashboardTokenLabel(12345, "en", true)).toBe("12.3K");
  });

  it("uses a positive finite nice axis for zero, unknown and reported data", () => {
    expect(dashboardAxisMaximum([])).toBe(1);
    expect(dashboardAxisMaximum([null, 0, Number.NaN])).toBe(1);
    expect(dashboardAxisMaximum([12, 201, null])).toBe(250);
    expect(dashboardAxisMaximum([0.12])).toBe(0.2);
  });

  it("splits missing days instead of bridging or zero-filling them", () => {
    const days = [day("2026-12-01", 10), day("2026-12-02", null), day("2026-12-03", 0)];
    expect(dashboardAreaSegments(days, 100, 80, 20)).toEqual(["0.00,40.00", "100.00,80.00"]);
    expect(dashboardAreaSegments([day("2026-12-01", null)], 100, 80, 1)).toEqual([]);
    expect(dashboardAreaSegments([day("2026-12-01", 0)], 100, 80, 1)).toEqual(["50.00,80.00"]);
  });

  it("bounds chart coordinates and emits sparse date ticks", () => {
    expect(dashboardAreaSegments([day("2026-12-01", 500)], 100, 80, 100)).toEqual(["50.00,0.00"]);
    expect(dashboardDateTickIndices(0)).toEqual([]);
    expect(dashboardDateTickIndices(1)).toEqual([0]);
    expect(dashboardDateTickIndices(2)).toEqual([0, 1]);
    expect(dashboardDateTickIndices(366)).toEqual([0, 122, 243, 365]);
  });
});
