import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LocalLinkPreviewCard } from "./SafeLinkPreview";

vi.mock("../i18n", () => ({ useLocale: () => "zh-CN" }));
describe("local link preview", () => {
  it("renders local metadata as inert escaped text without remote resources", () => {
    const html = renderToStaticMarkup(
      createElement(LocalLinkPreviewCard, {
        target: {
          metadata: {
            href: "https://example.com/actual",
            host: "example.com",
            title: "<img src=x onerror=alert(1)>",
            path: "/actual",
          },
          left: 12,
          top: 24,
        },
      }),
    );
    expect(html).toContain('role="tooltip"');
    expect(html).toContain('data-preview-policy="local-metadata-only"');
    expect(html).toContain("未联网预览");
    expect(html).toContain("&lt;img");
    expect(html).not.toMatch(/<(?:img|iframe|video|script)\b/i);
    expect(html.match(/<[^>]+>/g)?.join("")).not.toMatch(/\s(?:src|srcdoc)=/i);
    expect(html).not.toContain("href=");
  });
});
