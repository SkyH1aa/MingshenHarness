import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ReasoningOptionWheel } from "./ReasoningOptionWheel";

vi.mock("../i18n/index", () => ({ tr: (value: string) => value }));
const props = {
  levels: ["low", "balanced", "custom extended"],
  value: 1,
  valueLabel: "balanced",
  onChange: vi.fn(),
};
describe("real Orbit reasoning control", () => {
  it("renders actual provider options with one active-descendant listbox", () => {
    const html = renderToStaticMarkup(createElement(ReasoningOptionWheel, props));
    expect(html.match(/role="listbox"/g)).toHaveLength(1);
    expect(html.match(/role="option"/g)).toHaveLength(3);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html).toContain("custom extended");
    expect(html).toContain('aria-label="思考强度"');
    expect(html).toContain("aria-activedescendant=");
    expect(html).not.toContain("<input");
  });
  it("uses a discoverable compact trigger without duplicating hidden controls", () => {
    const html = renderToStaticMarkup(
      createElement(ReasoningOptionWheel, { ...props, collapsible: true }),
    );
    expect(html).toContain('aria-haspopup="listbox"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-label="思考强度：balanced"');
    expect(html).not.toContain('role="listbox"');
    expect(html).not.toContain('role="option"');
  });
  it("keeps missing and busy model states genuinely unavailable", () => {
    const empty = renderToStaticMarkup(
      createElement(ReasoningOptionWheel, { ...props, levels: [], valueLabel: "不设置" }),
    );
    expect(empty).toContain('aria-disabled="true"');
    expect(empty).not.toContain('role="option"');
    expect(empty).not.toContain("aria-activedescendant=");
    const busy = renderToStaticMarkup(
      createElement(ReasoningOptionWheel, { ...props, disabled: true, collapsible: true }),
    );
    expect(busy).toContain('disabled=""');
  });
});
