import { describe, expect, it } from "vitest";
import {
  parseCsvPreview,
  spreadsheetColumnName,
  workspaceHtmlAssetPath,
} from "./workspace-preview";

describe("workspace CSV preview", () => {
  it("preserves quoted separators, newlines, doubled quotes and empty cells", () => {
    expect(parseCsvPreview('name,note,last\r\n"A,B","one\ntwo ""quotes""",\r\n').rows).toEqual([
      ["name", "note", "last"],
      ["A,B", 'one\ntwo "quotes"', ""],
    ]);
  });
  it("bounds table size without changing counts or editable source", () => {
    const preview = parseCsvPreview("a,b,c\n1,2,3\n4,5,6", ",", 2, 2);
    expect(preview.rows).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
    expect(preview).toMatchObject({ totalRows: 3, totalColumns: 3, truncated: true });
  });
  it("handles TSV, empty input and incomplete quoted input", () => {
    expect(parseCsvPreview("a\tb\n1\t2", "\t").rows).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
    expect(parseCsvPreview("").rows).toEqual([]);
    expect(parseCsvPreview('"unfinished').incompleteQuote).toBe(true);
  });
});

describe("workspace local HTML assets", () => {
  it("resolves only relative sibling and child paths", () => {
    expect(workspaceHtmlAssetPath("site/index.html", "./style.css?v=1")).toBe("site/style.css");
    expect(workspaceHtmlAssetPath("site/index.html", "images/hello%20world.png")).toBe(
      "site/images/hello world.png",
    );
  });
  it("allows stylesheet-relative siblings only inside the selected HTML directory", () => {
    expect(
      workspaceHtmlAssetPath("site/styles/main.css", "../images/logo.png", "site/index.html"),
    ).toBe("site/images/logo.png");
    expect(
      workspaceHtmlAssetPath("site/styles/main.css", "../../private.png", "site/index.html"),
    ).toBeNull();
    expect(
      workspaceHtmlAssetPath("other/styles/main.css", "logo.png", "site/index.html"),
    ).toBeNull();
  });
  it.each([
    "https://example.com/a",
    "//host/a",
    "data:image/png;base64,x",
    "javascript:alert(1)",
    "../secret",
    "%2e%2e/secret",
    "C:\\secret",
    "a%00.png",
    "/absolute.png",
    "%zz",
  ])("rejects remote, absolute, traversal and malformed reference %s", (reference) => {
    expect(workspaceHtmlAssetPath("site/index.html", reference)).toBeNull();
  });
  it("produces real spreadsheet coordinates", () => {
    expect([0, 25, 26, 51, 52, 701].map(spreadsheetColumnName)).toEqual([
      "A",
      "Z",
      "AA",
      "AZ",
      "BA",
      "ZZ",
    ]);
  });
});
