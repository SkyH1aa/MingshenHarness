import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ContextUsageGauge } from "./ContextUsageGauge";

function meter(percent: number) {
  return renderToStaticMarkup(
    createElement(ContextUsageGauge, { percent, label: "Context usage", motion: false }),
  );
}

describe("context detail gauge", () => {
  it("renders the measured value and an independent remaining arc", () => {
    const html = meter(36);
    expect(html).toContain("<meter");
    expect(html).toContain('value="36"');
    expect(html).toContain("context-usage-gauge__used");
    expect(html).toContain("context-usage-gauge__rest");
    expect(html).toContain('data-motion="off"');
  });

  it("does not light an arc at zero and retains the actual percentage past capacity", () => {
    expect(meter(0)).not.toContain("context-usage-gauge__used");
    const over = meter(115);
    expect(over).not.toContain("context-usage-gauge__rest");
    expect(over).toContain('value="100"');
    expect(over).toContain('aria-valuetext="115%"');
  });
});
