import { DOMParser } from "@xmldom/xmldom";
import { Marked } from "marked";
import { describe, expect, it, vi } from "vitest";
import {
  codeLineCount,
  codeLineGutter,
  IncrementalCodeGutter,
  renderMarkdownCodeBlock,
} from "./markdown-code-block";
import { MarkdownRenderCache } from "./markdown-render-cache";
import { MarkdownStreamBlocks } from "./markdown-stream";
import { selectionFragmentToMarkdown } from "./selection-markdown";

const markdown = new Marked({
  gfm: true,
  breaks: true,
  renderer: { code: renderMarkdownCodeBlock },
});
const parse = (source: string) => markdown.parse(source, { async: false });
const documentFrom = (html: string) =>
  new DOMParser().parseFromString(`<main>${html}</main>`, "application/xhtml+xml");

describe("Cult-style fenced Markdown code blocks", () => {
  it("renders an inset reading surface with a language label and native scroll focus", () => {
    const doc = documentFrom(parse("```typescript title=example.ts\nconst answer = 42;\n```"));
    const block = doc.getElementsByTagName("div")[0];
    const pre = doc.getElementsByTagName("pre")[0];
    const code = doc.getElementsByTagName("code")[0];
    expect(block?.getAttribute("class")).toBe("markdown-code-block markdown-code-block--cult");
    expect(block?.getAttribute("data-line-numbers")).toBe("false");
    expect(doc.getElementsByTagName("span")[0]?.textContent).toBe("typescript");
    expect(pre?.getAttribute("tabindex")).toBe("0");
    expect(pre?.getAttribute("aria-label")).toBe("typescript");
    expect(code?.parentNode).toBe(pre);
    expect(code?.getAttribute("class")).toBe("language-typescript");
    expect(code?.textContent).toBe("const answer = 42;\n");
  });

  it.each(["", "not-a-registered-language", "c++", "custom/agent.v2", "中文"])(
    "does not reject unknown or omitted languages: %s",
    (lang) => {
      const doc = documentFrom(renderMarkdownCodeBlock({ text: "one\n\ntwo", lang }));
      expect(doc.getElementsByTagName("code")[0]?.textContent).toBe("one\n\ntwo\n");
      expect(doc.getElementsByTagName("span")[0]?.textContent).toBe(lang || "text");
    },
  );

  it("escapes malicious code and info strings before the outer sanitizer runs", () => {
    const source =
      '<script>globalThis.bad=1</script>\n<img src=x onerror=bad()>\n&amp; <a href="javascript:bad()">x</a>';
    const doc = documentFrom(
      renderMarkdownCodeBlock({ text: source, lang: 'html"/><img-onerror="bad()' }),
    );
    expect(doc.getElementsByTagName("script")).toHaveLength(0);
    expect(doc.getElementsByTagName("img")).toHaveLength(0);
    expect(doc.getElementsByTagName("a")).toHaveLength(0);
    expect(doc.getElementsByTagName("code")[0]?.textContent).toBe(`${source}\n`);
    for (const element of Array.from(doc.getElementsByTagName("*"))) {
      expect(Array.from(element.attributes).some((attribute) => /^on/i.test(attribute.name))).toBe(
        false,
      );
    }
  });

  it("keeps the whole long code as one text node, with no per-line or animation nodes", () => {
    const source = Array.from(
      { length: 20_000 },
      (_, index) => `line_${index} ${"x".repeat(80)}`,
    ).join("\n");
    const doc = documentFrom(renderMarkdownCodeBlock({ text: source, lang: "text" }));
    const code = doc.getElementsByTagName("code")[0];
    expect(code?.childNodes).toHaveLength(1);
    expect(code?.textContent).toBe(`${source}\n`);
    expect(doc.getElementsByTagName("span")).toHaveLength(3);
    expect(codeLineCount(code?.textContent ?? "")).toBe(20_000);
  });

  it.each([
    "Before.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter.",
    "~~~unknown-agent-language\n<script>alert(1)</script>\n$$ literal math\n~~~\n",
    "- a\n\n  ```bash\n  echo one\n  echo two\n  ```\n\n- b",
  ])("matches the complete parser at every streaming prefix: %s", (source) => {
    const blocks = new MarkdownStreamBlocks((text) => markdown.lexer(text));
    for (let end = 0; end <= source.length; end += 1) {
      const prefix = source.slice(0, end);
      const html = blocks
        .splitWithTokens(prefix)
        .map((block) => (block.tokens ? markdown.parser(block.tokens) : parse(block.text)))
        .join("");
      expect(html).toBe(parse(prefix));
    }
  });

  it("reuses a closed code block through tail growth and sanitized-output cache hits", () => {
    const blocks = new MarkdownStreamBlocks((text) => markdown.lexer(text));
    const cache = new MarkdownRenderCache();
    const generate = vi.fn((text: string) => parse(text));
    const first = blocks.splitWithTokens("```ts\nconst a = 1;\n```\n\nTail");
    const closed = first[0];
    expect(closed).toBeDefined();
    const cached = cache.render(closed?.text ?? "", "message", () => generate(closed?.text ?? ""));
    const next = blocks.splitWithTokens("```ts\nconst a = 1;\n```\n\nTail grows");
    expect(next[0]).toBe(closed);
    expect(cache.render(next[0]?.text ?? "", "message", () => generate(next[0]?.text ?? ""))).toBe(
      cached,
    );
    expect(generate).toHaveBeenCalledTimes(1);
    expect(cache.snapshot()).toMatchObject({ hits: 1, misses: 1 });
  });

  it("keeps gutter numbers and toolbar labels out of selection Markdown", () => {
    const doc = documentFrom(renderMarkdownCodeBlock({ text: "one\n\ntwo", lang: "custom" }));
    const gutter = doc.getElementsByTagName("span")[2];
    if (gutter) gutter.textContent = codeLineGutter("one\n\ntwo\n");
    expect(gutter?.getAttribute("aria-hidden")).toBe("true");
    expect(selectionFragmentToMarkdown(doc.documentElement as unknown as Node)).toBe(
      "```custom\none\n\ntwo\n```",
    );
  });

  it.each([
    ["", 0, ""],
    ["one", 1, "1"],
    ["one\n", 1, "1"],
    ["one\n\n", 2, "1\n2"],
    ["one\n\ntwo\n", 3, "1\n2\n3"],
  ])("counts optional gutter rows without an extra terminal row: %s", (text, count, gutter) => {
    expect(codeLineCount(String(text))).toBe(count);
    expect(codeLineGutter(String(text))).toBe(gutter);
  });

  it("extends enabled gutters for every growing prefix and resets on replacement", () => {
    const gutter = new IncrementalCodeGutter();
    const source = "first\n\nthird\nfourth\n";
    for (let end = 0; end <= source.length; end += 1) {
      const prefix = source.slice(0, end);
      expect(gutter.update(prefix)).toBe(codeLineGutter(prefix));
      expect(gutter.update(prefix)).toBe(codeLineGutter(prefix));
    }
    expect(gutter.update("new")).toBe("1");
    expect(gutter.update("new\nnext\n")).toBe("1\n2");
    expect(gutter.update("")).toBe("");
    for (let end = 0; end <= source.length; end += 1) {
      const code = `${source.slice(0, end).replace(/\n$/, "")}\n`;
      expect(gutter.update(code)).toBe(codeLineGutter(code));
    }
  });
});
