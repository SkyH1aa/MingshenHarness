import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ContextCountUp } from "./ContextCountUp";
import countSource from "./ContextCountUp.tsx?raw";
import meterSource from "./ContextMeter.tsx?raw";

describe("context count presentation", () => {
  it("renders the actual value from first paint with a separate authoritative accessible label", () => {
    const html = renderToStaticMarkup(
      createElement(ContextCountUp, {
        identity: "session",
        value: 42,
        format: "percent",
        running: false,
      }),
    );
    expect(html).toContain('data-reactbits-count-up="percent"');
    expect(html).toContain('data-count-value="42"');
    expect(html).toContain('class="visually-hidden">42%</span>');
    expect(html).toContain('aria-hidden="true">42%</span>');
    expect(html).not.toContain(">0%<");
  });
  it("never labels unknown context as zero", () => {
    const html = renderToStaticMarkup(
      createElement(ContextCountUp, {
        identity: "session",
        value: null,
        format: "tokens",
        running: true,
      }),
    );
    expect(html).toContain('data-count-value="unknown"');
    expect(html).toContain('aria-hidden="true">—</span>');
  });
  it("connects both natural context surfaces without per-frame React state or theme branching", () => {
    expect(meterSource.match(/<ContextCountUp/g)).toHaveLength(2);
    expect(meterSource).toContain("JSON.stringify([sessionId, provider?.id, model?.id, source])");
    expect(countSource).toContain("export const ContextCountUp = memo");
    expect(countSource).not.toContain("useState");
    expect(countSource).not.toContain("interfaceStyle");
    expect(countSource).toContain('element.dataset.flowPowerSource === "ac"');
    expect(countSource).toContain('element.dataset.flowState === "economy"');
  });
});
