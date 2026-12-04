import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MarkdownCodeTools } from "./MarkdownCodeTools";
import { MarkdownLite } from "./MarkdownLite";

vi.mock("../i18n/index", () => ({ tr: (value: string) => value }));
// This SSR contract checks pre-sanitizer fenced-code escaping, not DOMPurify itself.
// The real browser smoke retains the complete DOMPurify/XSS acceptance gate.
vi.mock("dompurify", () => ({ default: { sanitize: (html: string) => html } }));

describe("Markdown code block SSR contracts", () => {
  it("keeps code readable and focusable before toolbar portals mount", () => {
    const html = renderToStaticMarkup(
      createElement(MarkdownLite, {
        text: '```html\n<script>bad()</script>\n<img onerror="bad()">\n```',
      }),
    );
    expect(html).toContain('class="markdown-code-block markdown-code-block--cult"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('class="language-html"');
    expect(html).toContain("&lt;script&gt;bad()&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<button");
  });

  it.each([false, true])(
    "exposes native keyboard controls and pressed line state %s",
    (lineNumbers) => {
      const html = renderToStaticMarkup(
        createElement(MarkdownCodeTools, {
          text: "all code\n",
          lineNumbers,
          onToggleLineNumbers: () => {},
        }),
      );
      expect(html).toContain(`aria-pressed="${String(lineNumbers)}"`);
      expect(html).toContain(`aria-label="${lineNumbers ? "隐藏行号" : "显示行号"}"`);
      expect(html).toContain('aria-label="复制代码"');
      expect(html.match(/type="button"/g)).toHaveLength(2);
      expect(html).toContain('role="status"');
      expect(html).not.toContain('role="tab"');
    },
  );
});
