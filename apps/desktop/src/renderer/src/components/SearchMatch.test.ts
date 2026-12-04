import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SearchMatch } from "./SearchMatch";

const render = (text: string, query: string) =>
  renderToStaticMarkup(createElement(SearchMatch, { text, query }));

describe("palette match highlighting", () => {
  it("preserves case, paths and regex punctuation as literal visible text", () => {
    expect(render("src/UI/[x].ts", "  ui/[x].  ")).toBe(
      'src/<mark class="command-palette__match">UI/[x].</mark>ts',
    );
    expect(render("我的文件夹", "文件")).toContain(">文件</mark>夹");
  });

  it("renders an unmatched or empty query as unchanged accessible text and escapes markup", () => {
    expect(render("Open", "")).toBe("Open");
    expect(render("Open", ".*")).toBe("Open");
    expect(render("<draft>", "<draft>")).toContain("&lt;draft&gt;</mark>");
  });
});
