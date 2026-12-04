import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { WorkspaceFilePreview } from "../../../shared/workspace-preview";
import { WorkspacePreviewPane } from "./WorkspacePreviewPane";

vi.mock("./MarkdownLite", () => ({
  MarkdownLite: ({ text }: { text: string }) => createElement("article", null, text),
}));

const textFile: WorkspaceFilePreview = {
  path: "C:/workspace/readme.txt",
  relativePath: "readme.txt",
  kind: "text",
  content: "first line\nsecond line",
  size: 22,
  editable: true,
  warnings: [],
};

function render(
  file: WorkspaceFilePreview | null,
  options: { error?: string; loadingPath?: string; value?: string } = {},
) {
  return renderToStaticMarkup(
    createElement(WorkspacePreviewPane, {
      file,
      root: "C:/workspace",
      value: options.value ?? file?.content ?? "",
      loadingPath: options.loadingPath ?? null,
      error: options.error ?? null,
      saving: false,
      en: true,
      onChange: vi.fn(),
      onSave: vi.fn(),
      onRetry: vi.fn(),
      onPdfPage: vi.fn(),
      onOpenFile: vi.fn(),
    }),
  );
}

describe("workspace preview surface", () => {
  it("keeps text readable and editable with an explicit save action", () => {
    const html = render(textFile, { value: "changed content" });
    expect(html).toContain('data-preview-kind="text"');
    expect(html).toContain('aria-label="File source editor"');
    expect(html).toContain("changed content");
    expect(html).toContain("Unsaved");
    expect(html).toContain('aria-label="Save file"');
  });

  it("shows file-load failure and an actual retry action rather than a silent tree failure", () => {
    const html = render(null, { error: "Access denied" });
    expect(html).toContain('role="alert"');
    expect(html).toContain("Access denied");
    expect(html).toContain("Retry preview");
    expect(render(null, { loadingPath: "budget.xlsx" })).toContain('aria-busy="true"');
  });

  it("renders real spreadsheet names, coordinates and empty cells", () => {
    const html = render({
      ...textFile,
      kind: "document",
      editable: false,
      document: {
        kind: "spreadsheet",
        sheets: [
          {
            name: "Quarterly data",
            startRow: 5,
            startColumn: 3,
            totalRows: 8,
            totalColumns: 6,
            rows: [
              ["Revenue", "", "42"],
              ["Cost", "9", ""],
            ],
          },
        ],
      },
    });
    expect(html).toContain("Quarterly data");
    expect(html).toContain('scope="col">C</th>');
    expect(html).toContain('scope="col">E</th>');
    expect(html).toContain('scope="row">5</th>');
    expect(html).toContain("Revenue");
    expect(html).toContain("<td></td>");
    expect(html).not.toContain('aria-label="Save file"');
  });

  it("shows PDF page images and bounded previous/next controls", () => {
    const html = render({
      ...textFile,
      kind: "document",
      editable: false,
      document: { kind: "pdf", startPage: 2, endPage: 2, totalPages: 3 },
      pageImages: [{ page: 2, dataUrl: "data:image/png;base64,AAA=" }],
    });
    expect(html).toContain("Page 2 / 3");
    expect(html).toContain('alt="PDF page 2"');
    expect(html).toContain('aria-label="Previous PDF page"');
    expect(html).toContain('aria-label="Next PDF page"');
  });

  it("retains Word paragraphs and tables as separate readable structures", () => {
    const html = render({
      ...textFile,
      kind: "document",
      editable: false,
      document: {
        kind: "word",
        blocks: [
          { type: "paragraph", text: "Project overview" },
          {
            type: "table",
            rows: [
              ["Owner", "Status"],
              ["Team", "Ready"],
            ],
          },
          { type: "paragraph", text: "Next action" },
        ],
      },
    });
    expect(html.indexOf("Project overview")).toBeLessThan(html.indexOf("<table"));
    expect(html.indexOf("<table")).toBeLessThan(html.indexOf("Next action"));
    expect(html).toContain("Ready");
  });

  it("renders presentation page titles and paragraphs rather than one merged string", () => {
    const html = render({
      ...textFile,
      kind: "document",
      editable: false,
      document: {
        kind: "presentation",
        totalPages: 2,
        slides: [
          { page: 1, title: "Architecture", paragraphs: ["Worker isolation"] },
          { page: 2, title: "Release", paragraphs: ["Experimental acceptance"] },
        ],
      },
    });
    expect(html).toContain("Slide 1");
    expect(html).toContain("Slide 1 / 2");
    expect(html).toContain('aria-label="Next slide"');
    expect(html).not.toContain("<h3>Release</h3>");
    expect(html).toContain("<h3>Architecture</h3>");
    expect(html).toContain("<p>Worker isolation</p>");
  });

  it("keeps unsupported files read-only and states a non-destructive fallback", () => {
    const html = render({
      ...textFile,
      kind: "unsupported",
      editable: false,
      warnings: ["File exceeds the preview budget"],
    });
    expect(html).toContain("File exceeds the preview budget");
    expect(html).toContain("original file has not been changed");
    expect(html).toContain("Open in system application");
    expect(html).not.toContain("<textarea");
  });

  it("routes SVG text through a separate safe image preview with source switching", () => {
    const html = render({
      ...textFile,
      relativePath: "logo.svg",
      content: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
    });
    expect(html).toContain('data-preview-kind="image"');
    expect(html).toContain("Preparing SVG preview");
    expect(html).toContain("Safe SVG image preview");
    expect(html).toContain(">Source</button>");
    expect(html).not.toContain('<rect width="10" height="10"');
  });

  it("labels RTF as source-only rather than pretending to reproduce rich-text layout", () => {
    const html = render({ ...textFile, relativePath: "notes.rtf", content: "{\\rtf1 Hello}" });
    expect(html).toContain("RTF is shown as source text");
    expect(html).toContain("<textarea");
  });

  it("renders spreadsheet cell markup as literal text", () => {
    const html = render({ ...textFile, kind: "csv", content: "<script>alert(1)</script>,safe" });
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>");
  });
});
