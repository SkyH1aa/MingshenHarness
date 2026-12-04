import { Marked } from "marked";
import { describe, expect, it } from "vitest";
import { type MarkdownStreamBlock, MarkdownStreamBlocks } from "./markdown-stream";
import { blockMath, inlineMath } from "./math-markdown";

const markdown = new Marked({ gfm: true, breaks: true, extensions: [blockMath, inlineMath] });
const parse = (source: string) => markdown.parse(source, { async: false });
const parseBlocks = (blocks: MarkdownStreamBlock[]) =>
  blocks
    .map((block) => (block.tokens ? markdown.parser(block.tokens) : parse(block.text)))
    .join("");

describe("streamed Markdown blocks", () => {
  it.each([
    "# Heading\n\nParagraph with **bold** and `file.ts`.\n\nNext paragraph.",
    "- one\n\n- two\n\n  continued\n\nAfter the list.",
    "1. first\n\n2. second\n\nText\n\n3) restarted",
    "- a\n\n  ```\n  x\n\ny\n\n  ```\n\nb",
    "a\n\n    indented code\n\nnext",
    "Title\n===\n\nnext\n---\n\n- [ ] task\n- [x] done",
    "> quoted\n\n> again\n\nNext.",
    "```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter.",
    "Before.\n\n```html\n<img onerror='bad()'>\n\n[x]: javascript:bad()\n$$\n```\n\nAfter.",
    "Before.\n\n~~~js\nif (a < b) { console.log('$$'); }\n~~~\n\nAfter.",
    "| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter.",
    "See [link][target].\n\nLater.\n\n[target]: https://example.com",
    "`src/main.ts` and C:\\work\\example.ts\n\n$x^2$\n\nMore.",
    "Before\n\n$$\na+b\n\n=c\n$$\n\nAfter.",
    "Before\n\n<script>alert(1)</script>\n\nAfter.",
    "Before\r\n\r\nAfter.",
  ])("preserves complete-render output at every streamed prefix: %s", (source) => {
    const cache = new MarkdownStreamBlocks((text) => markdown.lexer(text));
    for (let end = 0; end <= source.length; end++) {
      const prefix = source.slice(0, end);
      const blocks = cache.splitWithTokens(prefix);
      expect(blocks.map((block) => block.text).join("")).toBe(prefix);
      expect(parseBlocks(blocks)).toBe(parse(prefix));
      expect(parseBlocks(blocks)).toBe(parse(prefix));
    }
  });

  it("resets cached boundaries if the message is replaced", () => {
    const cache = new MarkdownStreamBlocks((text) => markdown.lexer(text));
    expect(cache.split("first\n\nsecond")).toEqual(["first\n\n", "second"]);
    expect(cache.split("new text")).toEqual(["new text"]);
  });

  it("reuses the same snapshot and stable token blocks without lexing again", () => {
    const inputs: string[] = [];
    const cache = new MarkdownStreamBlocks((source) => {
      inputs.push(source);
      return markdown.lexer(source);
    });
    const first = cache.splitWithTokens("First **block**.\n\nTail");
    expect(first.every((block) => block.tokens)).toBe(true);
    expect(cache.splitWithTokens("First **block**.\n\nTail")).toBe(first);
    expect(inputs).toHaveLength(1);
    const next = cache.splitWithTokens("First **block**.\n\nTail grows");
    expect(next[0]).toBe(first[0]);
    expect(next[0]?.tokens).toBe(first[0]?.tokens);
    expect(inputs).toEqual(["First **block**.\n\nTail", "Tail grows"]);
    expect(parseBlocks(next)).toBe(parse("First **block**.\n\nTail grows"));
  });

  it("keeps context-sensitive documents on the full parser after snapshot reuse", () => {
    const cache = new MarkdownStreamBlocks((source) => markdown.lexer(source));
    for (const source of [
      "See [x][ref].\n\n[ref]: https://example.com",
      "Before.\n\n<img src=x onerror=bad()>",
      "Before.\n\n$$\na+b\n$$",
    ]) {
      const blocks = cache.splitWithTokens(source);
      expect(blocks).toEqual([{ text: source }]);
      expect(cache.splitWithTokens(source)).toBe(blocks);
      expect(parseBlocks(blocks)).toBe(parse(source));
    }
  });

  it("renders a growing single paragraph from the already-lexed tokens", () => {
    let lexes = 0;
    const cache = new MarkdownStreamBlocks((source) => {
      lexes += 1;
      return markdown.lexer(source);
    });
    let source = "";
    for (let index = 0; index < 260; index++) {
      source += `stream_${String(index).padStart(4, "0")} `;
      const blocks = cache.splitWithTokens(source);
      expect(blocks).toHaveLength(1);
      expect(blocks[0]?.tokens).toBeDefined();
      expect(parseBlocks(blocks)).toBe(parse(source));
    }
    expect(lexes).toBe(260);
  });

  it("lexes only the growing tail after a block closes", () => {
    const inputs: string[] = [];
    const cache = new MarkdownStreamBlocks((text) => {
      inputs.push(text);
      return markdown.lexer(text);
    });
    const prefix = `${"A".repeat(20_000)}\n\n`;
    cache.split(`${prefix}B`);
    for (let count = 2; count <= 50; count++) cache.split(`${prefix}${"B".repeat(count)}`);
    expect(inputs.slice(1).every((input) => input.length <= 50)).toBe(true);
    expect(cache.split(`${prefix}B${"B".repeat(49)}`)[0]).toBe(prefix);
  });

  it("keeps closed code containing context markers out of later tail parses", () => {
    const inputs: string[] = [];
    const cache = new MarkdownStreamBlocks((text) => {
      inputs.push(text);
      return markdown.lexer(text);
    });
    const code = "```html\n<img src=x onerror=bad()>\n[x]: bad\n$$\n```\n\n";
    const prefix = `Heading\n\n${code}`;
    cache.split(`${prefix}Tail`);
    for (let count = 1; count <= 20; count++) {
      const source = `${prefix}Tail${".".repeat(count)}`;
      expect(cache.split(source).map(parse).join("")).toBe(parse(source));
    }
    expect(inputs.slice(1).every((input) => input.startsWith("Tail"))).toBe(true);
  });

  it("keeps matching a complete parse across varied incremental syntax", () => {
    const pieces = [
      "a",
      "\n",
      "\n\n",
      " ",
      "  ",
      "- ",
      "> ",
      "# ",
      "***",
      "```",
      "~",
      "_",
      "[x]",
      "](a)",
      "|",
      "---",
      "&amp;",
      "!",
      "$x$",
      "`a`",
    ];
    let seed = 773;
    for (let sample = 0; sample < 400; sample++) {
      const cache = new MarkdownStreamBlocks((text) => markdown.lexer(text));
      let source = "";
      for (let step = 0; step < 60; step++) {
        seed = (seed * 48271) % 2147483647;
        source += pieces[seed % pieces.length];
        expect(parseBlocks(cache.splitWithTokens(source)), JSON.stringify(source)).toBe(
          parse(source),
        );
      }
    }
  });
});
