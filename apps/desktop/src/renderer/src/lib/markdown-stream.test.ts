import { Marked } from "marked";
import { describe, expect, it } from "vitest";
import {
  appendStreamText,
  type StreamedText,
  streamedTextContent,
} from "../../../shared/streamed-text";
import {
  getMarkdownStreamMetrics,
  type MarkdownStreamBlock,
  MarkdownStreamBlocks,
} from "./markdown-stream";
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
    "Before\n\\[\nx < y\n\n+ z\n\\]\nAfter.",
    "Before\n\n$\nx\n\n+y\n$\n\nAfter.",
    "Before\n\n$$a+b$$ trailing text\n\nAfter.",
    "Before\n\n\\[x\\]suffix\n\nAfter.",
    "Before\n\n\\\\[x\\\\]\n\\[y\\]\n\nAfter.",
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

  it("keeps reference and HTML context-sensitive documents on the full parser after snapshot reuse", () => {
    const cache = new MarkdownStreamBlocks((source) => markdown.lexer(source));
    for (const source of [
      "See [x][ref].\n\n[ref]: https://example.com",
      "Before.\n\n<img src=x onerror=bad()>",
    ]) {
      const blocks = cache.splitWithTokens(source);
      expect(blocks).toEqual([{ text: source }]);
      expect(cache.splitWithTokens(source)).toBe(blocks);
      expect(parseBlocks(blocks)).toBe(parse(source));
    }
  });

  it("isolates closed display math instead of falling back to the whole document", () => {
    const before = getMarkdownStreamMetrics();
    const cache = new MarkdownStreamBlocks((source) => markdown.lexer(source));
    const source = "Before.\n\n$$\na+b\n$$\n\nAfter.";
    const blocks = cache.splitWithTokens(source);
    expect(blocks.length).toBeGreaterThan(1);
    expect(blocks.some((block) => block.tokens?.some((token) => token.type === "blockMath"))).toBe(
      true,
    );
    expect(getMarkdownStreamMetrics().fullDocumentFallbacks).toBe(before.fullDocumentFallbacks);
    expect(parseBlocks(blocks)).toBe(parse(source));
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

  it("retains the sealed prefix when Marked normalizes unfinished delimiters", () => {
    const cache = new MarkdownStreamBlocks((text) => markdown.lexer(text));
    const before = getMarkdownStreamMetrics();
    const head = "## Introduction\n\nStable paragraph.\n\n";
    let source = `${head}Next`;
    const prefix = cache.splitWithTokens(source)[0];
    for (const tail of ["\n\n$$\n", "x < y\n", "$$\n\n- ", "first\n- ", "second"]) {
      source += tail;
      const blocks = cache.splitWithTokens(source);
      expect(blocks[0]).toBe(prefix);
      expect(parseBlocks(blocks)).toBe(parse(source));
    }
    expect(getMarkdownStreamMetrics().fullDocumentFallbacks).toBe(before.fullDocumentFallbacks);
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

  it("keeps formula-heavy long responses incremental without whole-document reparses", () => {
    const before = getMarkdownStreamMetrics();
    const cache = new MarkdownStreamBlocks((text) => markdown.lexer(text));
    const blocks: string[] = [];
    const explanation =
      "这一段用于模拟真实的长篇物理解答，包含推导、结论、边界条件、单位检查，以及足够多的中文说明来形成持续增长的流式正文。";
    for (let index = 0; index < 280; index++) {
      blocks.push(
        `## 第 ${index + 1} 段\n\n${explanation} 这一段包含 **Markdown**、\`code\` 和行内公式 $a_${index}+b_${index}$。\n\n\\[\n\\frac{${index + 1}}{x-${index}} = R_${index} \\propto L\n\\]\n\n`,
      );
    }
    const source = blocks.join("");
    expect(source.length).toBeGreaterThan(32 * 1024);
    let rendered = cache.splitWithTokens("");
    for (let end = 31; end < source.length; end += 31) {
      rendered = cache.splitWithTokens(source.slice(0, end));
    }
    rendered = cache.splitWithTokens(source);
    const after = getMarkdownStreamMetrics();
    expect(parseBlocks(rendered)).toBe(parse(source));
    expect(rendered.filter((block) => block.tokens).length).toBeGreaterThan(140);
    expect(after.fullDocumentFallbacks - before.fullDocumentFallbacks).toBe(0);
    expect(after.stableBlockReuses - before.stableBlockReuses).toBeGreaterThan(2_000);
    expect(after.lexedCharacters - before.lexedCharacters).toBeLessThan(source.length * 12);
  });

  it("preserves rich syntax across transport boundaries and resets on a replaced tail", () => {
    const cache = new MarkdownStreamBlocks((text) => markdown.lexer(text));
    const head = `${"a".repeat(32 * 1024 - 3)}\n\n\\`;
    const middle = `${"[a<b\\]\n\n".padEnd(16 * 1024 - 3, "c")}\n\n*`;
    const source = `${head}${middle}*bold**\n\n\`\`\`ts\nconst x = 1;\n\`\`\`\n\nTail`;
    let state: StreamedText = { text: "" };
    let result: MarkdownStreamBlock[] = [];
    for (const delta of [
      head,
      middle.slice(0, 6),
      middle.slice(6),
      source.slice(head.length + middle.length),
    ]) {
      state = appendStreamText(state.text, state.chunks, delta, state.tail);
      result = cache.splitWithTokens(streamedTextContent(state.text, state.chunks), state.tail);
    }
    expect(parseBlocks(result)).toEqual(parse(source));
    const prefix = streamedTextContent(state.text, state.chunks);
    const appended = cache.splitWithTokens(prefix, `${state.tail} continues`);
    expect(appended[0]).toBe(result[0]);
    const replacement = cache.splitWithTokens(prefix, "New reply");
    expect(parseBlocks(replacement)).toBe(parse(`${prefix}New reply`));
    expect(parseBlocks(cache.splitWithTokens("Fresh"))).toBe(parse("Fresh"));
  });
});
