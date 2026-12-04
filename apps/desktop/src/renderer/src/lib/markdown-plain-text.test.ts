import { DOMParser } from "@xmldom/xmldom";
import { Marked, type Tokens } from "marked";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { plainMarkdownParagraph } from "./markdown-plain-text";
import { blockMath, inlineMath } from "./math-markdown";

const markdown = new Marked({ gfm: true, breaks: true, extensions: [blockMath, inlineMath] });
const paragraphShape = (html: string) => {
  const root = new DOMParser().parseFromString(`<root>${html}</root>`, "text/xml").documentElement;
  const paragraph = root.firstChild;
  return {
    count: root.childNodes.length,
    name: paragraph?.nodeName,
    childCount: paragraph?.childNodes.length,
    text: paragraph?.textContent,
    trailing: paragraph?.nextSibling?.nodeValue,
  };
};

describe("plain streamed Markdown paragraph guard", () => {
  it.each([
    "Ordinary growing paragraph 123.",
    "中文段落与符号。",
    "Quotes: \"double\" and 'single'.",
    "Tabs\tand trailing spaces  ",
    "Compare a < b > c.",
    "Unclosed **emphasis",
    "Unclosed `code",
    "A [missing reference] stays text.",
    "Text with emoji 🚀 and accents café.",
  ])("matches Marked's paragraph and text DOM for %j", (source) => {
    const tokens = markdown.lexer(source);
    expect(plainMarkdownParagraph(source, tokens)).toBe(source);
    const direct = `${renderToStaticMarkup(createElement("p", null, source))}\n`;
    expect(paragraphShape(direct)).toEqual(paragraphShape(markdown.parser(tokens)));
  });

  it.each([
    "&amp;",
    "&copy;",
    "&notit;",
    "&#65;",
    "&#x41;",
    "A & B",
    "a\u0000b",
    "a\nb",
    "a\r\nb",
    "a\n",
    "\\*escaped",
    "**bold**",
    "_emphasis_",
    "~~deleted~~",
    "`code`",
    "[link](https://example.com)",
    "https://example.com",
    "a@example.com",
    "![image](image.png)",
    "<img src=x onerror=bad()>",
    "$x^2$",
    "\\(x^2\\)",
    "# heading",
    "- item",
    "- [x] task",
    "> quote",
    "first\n\nsecond",
    "```js\ncode\n```",
    "| a | b |\n| - | - |\n| 1 | 2 |",
    "",
  ])("keeps non-verbatim or rich content on the existing path: %j", (source) => {
    expect(plainMarkdownParagraph(source, markdown.lexer(source))).toBeNull();
  });

  it("requires existing tokens and rejects escaped or nested text tokens", () => {
    const source = "existing plain token";
    expect(plainMarkdownParagraph(source)).toBeNull();
    const tokens = markdown.lexer(source);
    const paragraph = tokens[0] as Tokens.Paragraph;
    const child = paragraph.tokens[0] as Tokens.Text;
    expect(plainMarkdownParagraph(source, tokens)).toBe(source);
    child.escaped = true;
    expect(plainMarkdownParagraph(source, tokens)).toBeNull();
    child.escaped = false;
    child.tokens = [{ type: "text", raw: source, text: source }];
    expect(plainMarkdownParagraph(source, tokens)).toBeNull();
    delete child.tokens;
    paragraph.raw = `${source} `;
    expect(plainMarkdownParagraph(source, tokens)).toBeNull();
  });
});
