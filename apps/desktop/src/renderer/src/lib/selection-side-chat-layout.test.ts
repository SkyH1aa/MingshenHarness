import { describe, expect, it } from "vitest";
import { selectionSideChatMaxWidth } from "./selection-side-chat-layout";

describe("selection side chat layout", () => {
  it("keeps the existing width on a wide workbench", () => {
    expect(selectionSideChatMaxWidth(1441, [264, 407.333])).toBe(420);
    expect(selectionSideChatMaxWidth(1441, [304.667, 332.333])).toBe(420);
  });

  it("preserves the main reader and composer beside an Orbit sidebar", () => {
    const viewport = 801;
    const edges = [304.66668701171875, 332.3333435058594];
    const width = selectionSideChatMaxWidth(viewport, edges);
    expect(width).toBe(332);
    for (const left of edges)
      expect(viewport - 8 - (width ?? 0) - left).toBeGreaterThanOrEqual(128);
  });

  it("handles both integer minimum windows and fractional DPI geometry", () => {
    for (const viewport of [800, 800.667, 801]) {
      const width = selectionSideChatMaxWidth(viewport, [304.667, 332.333]);
      expect(viewport - 8 - (width ?? 0) - 332.333).toBeGreaterThanOrEqual(128);
      expect(width).toBeGreaterThanOrEqual(280);
    }
  });

  it("restores the preferred width when a sidebar collapses", () => {
    expect(selectionSideChatMaxWidth(801, [304.667, 332.333])).toBe(332);
    expect(selectionSideChatMaxWidth(801, [60, 88])).toBe(420);
  });

  it("uses the farther primary edge rather than the reader alone", () => {
    expect(selectionSideChatMaxWidth(801, [304.667])).toBe(360);
    expect(selectionSideChatMaxWidth(801, [304.667, 332.333])).toBe(332);
  });

  it("keeps side-chat controls usable when the main surface is unusually narrow", () => {
    expect(selectionSideChatMaxWidth(801, [600])).toBe(280);
  });

  it("preserves the existing compact full-width sheet", () => {
    expect(selectionSideChatMaxWidth(480, [0])).toBeUndefined();
    expect(selectionSideChatMaxWidth(320, [0])).toBeUndefined();
  });

  it("ignores unavailable geometry without emitting invalid CSS", () => {
    expect(selectionSideChatMaxWidth(801, [Number.NaN, Number.POSITIVE_INFINITY])).toBe(420);
    expect(selectionSideChatMaxWidth(Number.NaN, [0])).toBeUndefined();
  });
});
