import { describe, expect, it } from "vitest";
import { initialMainWindowBounds } from "./main-window-bounds";

describe("initial main window in the native display work area", () => {
  it.each([
    { x: 0, y: 0, width: 1920, height: 1040 },
    { x: 32, y: 24, width: 1715, height: 981 },
    { x: -1280, y: -84, width: 1280, height: 672 },
    { x: 1920, y: 12, width: 720, height: 540 },
  ])("fits and centers in $width by $height at ($x, $y)", (area) => {
    const bounds = initialMainWindowBounds(area);
    expect(bounds.width).toBe(Math.min(1440, area.width));
    expect(bounds.height).toBe(Math.min(900, area.height));
    expect(bounds.minWidth).toBe(Math.min(800, area.width));
    expect(bounds.minHeight).toBe(Math.min(600, area.height));
    const left = bounds.x - area.x;
    const right = area.width - bounds.width - left;
    const top = bounds.y - area.y;
    const bottom = area.height - bounds.height - top;
    expect(Math.min(left, right, top, bottom)).toBeGreaterThanOrEqual(0);
    expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
    expect(Math.abs(top - bottom)).toBeLessThanOrEqual(1);
  });
});
