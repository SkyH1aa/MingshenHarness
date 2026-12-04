import { describe, expect, it } from "vitest";
import { extractDocumentBuffer, isDocumentPath } from "./document-extractor";

function preview(source: string) {
  return extractDocumentBuffer(
    Buffer.from(source, "latin1"),
    "report.rtf",
    undefined,
    "native",
    {},
    true,
  );
}

describe("isolated RTF preview", () => {
  it("routes RTF documents and preserves escaped text and paragraphs", async () => {
    expect(isDocumentPath("REPORT.RTF")).toBe(true);
    const result = await preview(
      String.raw`{\rtf1\ansi Hello \{world\}\par Path: C:\\docs\tab ready\line Done}`,
    );
    expect(result).toMatchObject({
      format: "RTF",
      text: "Hello {world}\nPath: C:\\docs\tready\nDone",
    });
    expect(result.document).toEqual({
      kind: "word",
      blocks: [
        { type: "paragraph", text: "Hello {world}" },
        { type: "paragraph", text: "Path: C:\\docs\tready" },
        { type: "paragraph", text: "Done" },
      ],
    });
    expect(result.warnings.join(" ")).toContain("read-only");
  });

  it("decodes Unicode fallback and surrogate pairs without duplicating fallback text", async () => {
    const result = await preview(
      String.raw`{\rtf1\ansi\uc1 \u20013?\u25991? \u-10179?\u-8704? {\uc0\u233} \u233\'e9}`,
    );
    expect(result.text).toBe("\u4e2d\u6587 \ud83d\ude00 \u00e9 \u00e9");
  });

  it.each([
    String.raw`{\rtf1\ansi\ansicpg936 \'d6\'d0\'ce\'c4}`,
    String.raw`{\rtf1\ansi\ansicpg1252\deff0{\fonttbl{\f0\fcharset134 SimSun;}}\f0 \'d6\'d0\'ce\'c4}`,
    String.raw`{\rtf1\ansi\ansicpg936\deff0{\fonttbl{\f0\fcharset0 Font;}}\'d6\'d0\'ce\'c4}`,
  ])("decodes Chinese document and font code pages", async (source) => {
    expect((await preview(source)).text).toBe("\u4e2d\u6587");
  });

  it("omits embedded objects, images, field instructions and hidden destinations", async () => {
    const result = await preview(
      String.raw`{\rtf1 Visible {\object\objdata 010203}{\pict aabbcc}{\field{\*\fldinst INCLUDETEXT secret}{\fldrslt secret}}{\*\unknown hidden}{\v hidden}{\info private}{\header hidden} after}`,
    );
    expect(result.text).toBe("Visible  after");
    expect(result.text).not.toMatch(/secret|hidden|010203|aabbcc|private/);
    expect(result.warnings.join(" ")).toContain("not executed");
  });

  it("skips binary payload using its byte length rather than parsing its braces", async () => {
    const result = await preview(String.raw`{\rtf1 A{\pict\bin4 {\}x}B}`);
    expect(result.text).toBe("AB");
  });

  it("bounds long text and paragraph output without corrupting split multibyte sequences", async () => {
    const chinese = String.raw`\'d6\'d0`.repeat(65_000);
    const result = await preview(String.raw`{\rtf1\ansi\ansicpg936 ` + chinese + "}");
    expect(result.text).toBe("\u4e2d".repeat(65_000));
    const limited = await preview(
      String.raw`{\rtf1 ` +
        "a".repeat(120_010) +
        String.raw`\par ` +
        String.raw`b\par `.repeat(600) +
        "}",
    );
    expect(limited.text).toHaveLength(120_000);
    expect(limited.warnings.join(" ")).toContain("truncated");
    const paragraphs = await preview(String.raw`{\rtf1 ` + String.raw`a\par `.repeat(600) + "}");
    expect(paragraphs.document?.kind === "word" && paragraphs.document.blocks).toHaveLength(500);
    expect(paragraphs.warnings.join(" ")).toContain("truncated");
  });

  it.each([
    "not RTF",
    String.raw`{\rtf1 unclosed`,
    String.raw`{\rtf1 bad \'zz}`,
    String.raw`{\rtf1 \bin100 short}`,
    String.raw`{\rtf1\uc999 huge}`,
    String.raw`{\rtf1\u999999?}`,
    String.raw`{\rtf1\ansicpg99999 text}`,
    String.raw`{\rtf1 }trailing`,
    String.raw`{\rtf1 ` + "{".repeat(256) + "x" + "}".repeat(257),
  ])(
    "rejects malformed or unsupported RTF instead of returning an invented preview",
    async (source) => {
      await expect(preview(source)).rejects.toThrow(/RTF/);
    },
  );
});
