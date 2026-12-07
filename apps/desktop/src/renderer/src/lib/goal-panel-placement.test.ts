import { describe, expect, it } from "vitest";
import { goalPanelPlacement } from "./goal-panel-placement";

describe("goal panel viewport placement", () => {
  it("keeps a tall panel within the viewport when the trigger is near the bottom", () => {
    expect(
      goalPanelPlacement({
        anchor: { left: 490, top: 459, bottom: 489 },
        panelWidth: 680,
        panelHeight: 520,
        viewportWidth: 1440,
        viewportHeight: 900,
      }),
    ).toEqual({ left: 490, top: 12, maxHeight: 439, placement: "above" });
  });

  it("opens below when the trigger has more room underneath", () => {
    expect(
      goalPanelPlacement({
        anchor: { left: 900, top: 84, bottom: 114 },
        panelWidth: 680,
        panelHeight: 420,
        viewportWidth: 1200,
        viewportHeight: 800,
      }),
    ).toEqual({ left: 508, top: 122, maxHeight: 666, placement: "below" });
  });

  it("clamps the panel within a narrow viewport and selects the larger remaining space", () => {
    expect(
      goalPanelPlacement({
        anchor: { left: 760, top: 230, bottom: 260 },
        panelWidth: 680,
        panelHeight: 520,
        viewportWidth: 800,
        viewportHeight: 600,
      }),
    ).toEqual({ left: 108, top: 268, maxHeight: 320, placement: "below" });
  });
});
