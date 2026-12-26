import DOMPurify from "dompurify";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownLite } from "./MarkdownLite";

vi.mock("../i18n/index", () => ({ tr: (value: string) => value }));
// SSR checks dispatch and Marked equivalence. Browser security acceptance still
// runs the real DOMPurify configuration and sandbox checks.
vi.mock("dompurify", () => ({ default: { sanitize: vi.fn((html: string) => html) } }));

const render = (text: string, streaming: boolean, documentNavigation = false) =>
  renderToStaticMarkup(createElement(MarkdownLite, { text, streaming, documentNavigation }));
const normalizeStreamMarkup = (html: string) =>
  html.replaceAll("&#x27;", "&#39;").replaceAll('</div><div class="markdown-stream-block">', "");

describe("MarkdownLite streamed plain-text rendering", () => {
  beforeEach(() => vi.mocked(DOMPurify.sanitize).mockClear());

  it("does not invoke HTML generation or sanitization for a verified growing plain paragraph", () => {
    let source = "Pure streamed paragraph";
    for (let index = 0; index < 40; index++) {
      source += ` token${index}`;
      expect(render(source, true)).toContain(`<p>${source}</p>\n`);
    }
    expect(DOMPurify.sanitize).not.toHaveBeenCalled();
  });

  it("keeps settled and document-navigation rendering on the existing sanitizer path", () => {
    render("Settled sanitizer contract", false);
    expect(DOMPurify.sanitize).toHaveBeenCalledTimes(1);
    render("Document navigation sanitizer contract", true, true);
    expect(DOMPurify.sanitize).toHaveBeenCalledTimes(2);
  });

  it.each([
    "plain then **bold** then `code`",
    "first paragraph\n\nsecond paragraph",
    "plain &amp; then &#x41; with 'quotes'",
    "plain\nnext line\n\n- [x] task",
    "before $x^2$ after",
    "open C:\\work\\example.ts file",
    "read `src/main.ts` before [link](https://example.com)",
    "before <img src=x onerror=bad()> after",
    "before\n\n```ts\nconst a = 1;\n```\n\nafter",
  ])("preserves the complete-render output across every streaming boundary: %j", (source) => {
    for (let end = 0; end <= source.length; end++) {
      const prefix = source.slice(0, end);
      expect(normalizeStreamMarkup(render(prefix, true)), JSON.stringify(prefix)).toBe(
        normalizeStreamMarkup(render(prefix, false)),
      );
    }
  });

  it("retains extension rendering and sanitized HTML fallback", () => {
    const file = render("Open C:\\workspace\\guard-contract.ts now", true);
    expect(file).toContain('data-mingshen-file="C:\\workspace\\guard-contract.ts"');
    const math = render("Guard extension $a+b$", true);
    expect(math).toContain('class="katex"');
    render("Guard fallback &copy; content", true);
    expect(DOMPurify.sanitize).toHaveBeenCalledTimes(3);
  });

  it("keeps long Markdown and KaTeX rich beyond the former plain-text overflow budget", () => {
    const blocks: string[] = [];
    const explanation =
      "这一段用于模拟真实的长篇物理解答，包含推导、结论、边界条件、单位检查，以及足够多的中文说明来形成持续增长的流式正文。";
    for (let index = 0; index < 140; index++) {
      blocks.push(
        `## 长回复第 ${index + 1} 段\n\n${explanation.repeat(4)} 正文包含 **重点** 与 $a_${index}+b_${index}$。\n\n\\[\n\\frac{${index + 1}}{x-${index}} = y\n\\]\n\n`,
      );
    }
    const source = blocks.join("");
    expect(source.length).toBeGreaterThan(32 * 1024);
    const html = renderToStaticMarkup(
      createElement(MarkdownLite, {
        text: source.slice(0, 32768),
        streaming: true,
        streamingTail: source.slice(32768),
      }),
    );
    expect(html).toBe(render(source, false));
    expect(html).toContain("<h2>长回复第 1 段</h2>");
    expect(html).toContain("<h2>长回复第 140 段</h2>");
    expect(html).toContain("<strong>重点</strong>");
    expect(html.match(/class="math-block"/g)?.length).toBe(140);
    expect(html.match(/katex-display/g)?.length).toBeGreaterThanOrEqual(140);
  });
});
