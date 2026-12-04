import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { extractDocumentBuffer } from "../documents/document-extractor";

const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const PRESENTATION = "http://schemas.openxmlformats.org/presentationml/2006/main";
const DRAWING = "http://schemas.openxmlformats.org/drawingml/2006/main";
const RELATIONSHIP = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const ODF_OFFICE = "urn:oasis:names:tc:opendocument:xmlns:office:1.0";
const ODF_DRAWING = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0";
const ODF_TEXT = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
const ODF_PRESENTATION = "urn:oasis:names:tc:opendocument:xmlns:presentation:1.0";

function archive(entries: Record<string, string>): Buffer {
  return Buffer.from(
    zipSync(Object.fromEntries(Object.entries(entries).map(([name, xml]) => [name, strToU8(xml)]))),
  );
}

function pdfFixture(): Buffer {
  const newline = String.fromCharCode(10);
  const stream = (text: string) => {
    const value = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`;
    return `<< /Length ${Buffer.byteLength(value)} >>${newline}stream${newline}${value}${newline}endstream`;
  };
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 7 0 R >> >> >>",
    stream("First local page"),
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>",
    stream("Second local page"),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = `%PDF-1.4${newline}`;
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj${newline}${object}${newline}endobj${newline}`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref${newline}0 8${newline}0000000000 65535 f ${newline}`;
  pdf += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n ${newline}`)
    .join("");
  pdf += `trailer${newline}<< /Size 8 /Root 1 0 R >>${newline}startxref${newline}${xref}${newline}%%EOF`;
  return Buffer.from(pdf);
}

describe("structured workspace document worker", () => {
  it("preserves Word paragraph/table order without executable HTML", async () => {
    const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const bytes = archive({
      "word/document.xml": `<w:document xmlns:w="${WORD}"><w:body>${paragraph("Before")}<w:tbl><w:tr><w:tc>${paragraph("A1")}</w:tc><w:tc>${paragraph("B1")}</w:tc></w:tr></w:tbl>${paragraph("After &amp; safe")}</w:body></w:document>`,
    });
    const result = await extractDocumentBuffer(bytes, "test.docx", undefined, "native", {}, true);
    expect(result.document).toEqual({
      kind: "word",
      blocks: [
        { type: "paragraph", text: "Before" },
        { type: "table", rows: [["A1", "B1"]] },
        { type: "paragraph", text: "After & safe" },
      ],
    });
    expect(result.warnings.join(" ")).toContain("not pagination");
  });

  it("preserves sheet names, source coordinates, and empty spreadsheet cells", async () => {
    const workbook = XLSX.utils.book_new();
    const sheet: XLSX.WorkSheet = {
      B3: { t: "s", v: "A" },
      D3: { t: "s", v: "C" },
      D4: { t: "s", v: "D" },
      "!ref": "B3:D4",
    };
    XLSX.utils.book_append_sheet(workbook, sheet, "Results");
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Second"]]), "Details");
    const bytes = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const result = await extractDocumentBuffer(bytes, "test.xlsx", undefined, "native", {}, true);
    expect(result.document).toEqual({
      kind: "spreadsheet",
      sheets: [
        {
          name: "Results",
          startRow: 3,
          startColumn: 2,
          totalRows: 4,
          totalColumns: 4,
          rows: [
            ["A", "", "C"],
            ["", "", "D"],
          ],
        },
        {
          name: "Details",
          startRow: 1,
          startColumn: 1,
          totalRows: 1,
          totalColumns: 1,
          rows: [["Second"]],
        },
      ],
    });
  });

  it("reads real ODS sheets through the bounded spreadsheet preview", async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet([
        ["A", null, "C"],
        ["", "B", 42],
      ]),
      "Results",
    );
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Second"]]), "Details");
    const bytes = XLSX.write(workbook, { type: "buffer", bookType: "ods" }) as Buffer;
    const result = await extractDocumentBuffer(bytes, "test.ods", undefined, "native", {}, true);
    expect(result.format).toBe("ODS");
    expect(result.document).toEqual({
      kind: "spreadsheet",
      sheets: [
        {
          name: "Results",
          startRow: 1,
          startColumn: 1,
          totalRows: 2,
          totalColumns: 3,
          rows: [
            ["A", "", "C"],
            ["", "B", "42"],
          ],
        },
        {
          name: "Details",
          startRow: 1,
          startColumn: 1,
          totalRows: 1,
          totalColumns: 1,
          rows: [["Second"]],
        },
      ],
    });
  });

  it("preserves ODP page order, titles and explicit text spacing", async () => {
    const page = (name: string, title: string, body: string) =>
      `<draw:page draw:name="${name}"><draw:frame presentation:class="title"><draw:text-box><text:p>${title}</text:p></draw:text-box></draw:frame><draw:frame><draw:text-box><text:p>${body}</text:p></draw:text-box></draw:frame><presentation:notes><text:p>Private speaker note</text:p></presentation:notes></draw:page>`;
    const bytes = archive({
      mimetype: "application/vnd.oasis.opendocument.presentation",
      "content.xml": `<office:document-content xmlns:office="${ODF_OFFICE}" xmlns:draw="${ODF_DRAWING}" xmlns:text="${ODF_TEXT}" xmlns:presentation="${ODF_PRESENTATION}"><office:body><office:presentation>${page("Z-first", "First &amp; safe", 'A<text:s text:c="2"/>B<text:tab/>C<text:line-break/>D')}${page("A-second", "Second", "Body two")}</office:presentation></office:body></office:document-content>`,
    });
    const result = await extractDocumentBuffer(bytes, "test.odp", undefined, "native", {}, true);
    expect(result.format).toBe("ODP");
    expect(result.document).toEqual({
      kind: "presentation",
      totalPages: 2,
      slides: [
        { page: 1, title: "First & safe", paragraphs: ["First & safe", "A  B\tC\nD"] },
        { page: 2, title: "Second", paragraphs: ["Second", "Body two"] },
      ],
    });
    expect(result.text).not.toContain("Private speaker note");
  });

  it.each(["ods", "odp"])("rejects active XML in %s before native parsing", async (extension) => {
    const bytes = archive({
      "content.xml":
        '<!DOCTYPE document [<!ENTITY xxe SYSTEM "file:///secret">]><document>&xxe;</document>',
    });
    await expect(
      extractDocumentBuffer(bytes, `bad.${extension}`, undefined, "native", {}, true),
    ).rejects.toThrow("Active XML");
  });

  it("caps large spreadsheet structures and reports truncation", async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet(Array.from({ length: 205 }, (_, index) => [index, "row"])),
      "Large",
    );
    const result = await extractDocumentBuffer(
      XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer,
      "large.xlsx",
      undefined,
      "native",
      {},
      true,
    );
    expect(result.document?.kind).toBe("spreadsheet");
    if (result.document?.kind !== "spreadsheet") throw new Error("Missing spreadsheet structure");
    expect(result.document.sheets[0]?.rows).toHaveLength(200);
    expect(result.document.sheets[0]?.totalRows).toBe(205);
    expect(result.warnings.join(" ")).toContain("truncated");
  });

  it("uses presentation relationship order rather than physical slide filenames", async () => {
    const slide = (title: string, body: string) =>
      `<p:sld xmlns:p="${PRESENTATION}" xmlns:a="${DRAWING}"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:txBody><a:p><a:r><a:t>${body}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
    const bytes = archive({
      "ppt/presentation.xml": `<p:presentation xmlns:p="${PRESENTATION}" xmlns:r="${RELATIONSHIP}"><p:sldIdLst><p:sldId id="256" r:id="second"/><p:sldId id="257" r:id="first"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="first" Target="slides/slide1.xml"/><Relationship Id="second" Target="slides/slide2.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": slide("Physical first", "Body one"),
      "ppt/slides/slide2.xml": slide("Displayed first", "Body two"),
    });
    const result = await extractDocumentBuffer(bytes, "test.pptx", undefined, "native", {}, true);
    expect(result.document).toEqual({
      kind: "presentation",
      totalPages: 2,
      slides: [
        { page: 1, title: "Displayed first", paragraphs: ["Displayed first", "Body two"] },
        { page: 2, title: "Physical first", paragraphs: ["Physical first", "Body one"] },
      ],
    });
  });

  it("rejects active XML instead of interpreting external entities", async () => {
    const bytes = archive({
      "word/document.xml": `<!DOCTYPE w:document [<!ENTITY xxe SYSTEM "file:///secret">]><w:document xmlns:w="${WORD}"><w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body></w:document>`,
    });
    await expect(
      extractDocumentBuffer(bytes, "bad.docx", undefined, "native", {}, true),
    ).rejects.toThrow("Active XML");
  });

  it("renders only the requested PDF page locally with page metadata", async () => {
    const result = await extractDocumentBuffer(
      pdfFixture(),
      "test.pdf",
      undefined,
      "vision",
      { startPage: 2, pageLimit: 1, maxImageBytes: 3 * 1024 * 1024 },
      true,
    );
    expect(result.document).toEqual({ kind: "pdf", totalPages: 2, startPage: 2, endPage: 2 });
    expect(result.text).toContain("Second local page");
    expect(result.pageImages).toHaveLength(1);
    expect(result.pageImages?.[0]?.page).toBe(2);
    expect(result.pageImages?.[0]?.dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(result.pageImages?.[0]?.bytes).toBeLessThan(3 * 1024 * 1024);
  }, 30_000);
});
