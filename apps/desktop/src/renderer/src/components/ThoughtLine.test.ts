import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ThoughtLine } from "./ThoughtLine";

vi.mock("../i18n/index", () => ({ tr: (label: string) => label, useLocale: () => "en" }));

describe("thought line presentation", () => {
  it("retains the host's translated label without inventing trace steps or a clock", () => {
    const html = renderToStaticMarkup(
      createElement(ThoughtLine, { label: "Thinking summary", working: true }),
    );
    expect(html).toContain("Thinking summary");
    expect(html).toContain('data-working="true"');
    expect(html).toContain('data-in-view="false"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("button");
    expect(html).not.toContain("role=");
    expect(html).not.toContain("timer");
  });

  it("renders a static settled summary under the same native disclosure", () => {
    const html = renderToStaticMarkup(
      createElement(ThoughtLine, { label: "Summary", working: false }),
    );
    expect(html).toContain('data-working="false"');
    expect(html).toContain("Summary");
  });
});
