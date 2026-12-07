import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  truncate,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WORKSPACE_MEDIA_PREVIEW_BYTES,
  WORKSPACE_TEXT_PREVIEW_BYTES,
} from "../../shared/workspace-preview";
import { extractDocumentBuffer } from "../documents/document-extractor";
import { WorkspacePreviewService } from "./workspace-preview-service";

vi.mock("../documents/document-extractor", () => ({ extractDocumentBuffer: vi.fn() }));
const extract = vi.mocked(extractDocumentBuffer);
const roots: string[] = [];

async function root(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "mingshen-preview-test-"));
  roots.push(path);
  return path;
}

beforeEach(() => {
  extract.mockReset();
});
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map(async (path) => {
      const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
      await Promise.all(
        entries
          .filter((entry) => entry.isSymbolicLink())
          .map((entry) => unlink(join(path, entry.name)).catch(() => undefined)),
      );
      await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }),
  );
});

describe("WorkspacePreviewService", () => {
  it("routes signed RTF through the isolated read-only document preview", async () => {
    const directory = await root();
    await writeFile(join(directory, "report.rtf"), String.raw`{\rtf1\ansi Report\par Ready}`);
    extract.mockResolvedValue({
      format: "RTF",
      text: "Report\nReady",
      warnings: [],
      document: {
        kind: "word",
        blocks: [
          { type: "paragraph", text: "Report" },
          { type: "paragraph", text: "Ready" },
        ],
      },
    });
    const preview = await new WorkspacePreviewService().readFile(directory, "report.rtf");
    expect(preview).toMatchObject({
      kind: "document",
      format: "RTF",
      editable: false,
      content: "Report\nReady",
    });
    expect(extract.mock.calls[0]?.[5]).toBe(true);
    extract.mockClear();
    await writeFile(join(directory, "fake.rtf"), "<html>not an RTF document</html>");
    expect((await new WorkspacePreviewService().readFile(directory, "fake.rtf")).kind).toBe(
      "unsupported",
    );
    expect(extract).not.toHaveBeenCalled();
  });

  it.each([
    ["README.md", "markdown"],
    ["index.html", "html"],
    ["table.csv", "csv"],
    ["settings.custom", "text"],
    ["image.svg", "text"],
    ["script.js", "text"],
  ])("returns editable source for %s", async (name, kind) => {
    const directory = await root();
    await writeFile(join(directory, name), "<script>untrusted but inert source</script>");
    const preview = await new WorkspacePreviewService().readFile(directory, name);
    expect(preview).toMatchObject({
      kind,
      editable: true,
      content: "<script>untrusted but inert source</script>",
      warnings: [],
    });
    expect(preview.dataUrl).toBeUndefined();
    expect(extract).not.toHaveBeenCalled();
  });

  it.each([
    Buffer.from("Unicode \u4e2d\u6587"),
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Unicode \u4e2d\u6587", "utf16le")]),
    Buffer.concat([
      Buffer.from([0xfe, 0xff]),
      Buffer.from("Unicode \u4e2d\u6587", "utf16le").swap16(),
    ]),
  ])("decodes valid Unicode source without losing content", async (bytes) => {
    const directory = await root();
    await writeFile(join(directory, "source.txt"), bytes);
    expect(await new WorkspacePreviewService().readFile(directory, "source.txt")).toMatchObject({
      kind: "text",
      content: "Unicode \u4e2d\u6587",
      size: bytes.length,
    });
  });

  it.each([
    Buffer.from([0, 1, 2]),
    Buffer.from([0xff, 0xff, 0xff]),
    Buffer.from([0xff, 0xfe, 0x61]),
  ])(
    "returns an explicit unsupported result for binary or invalid encoded source",
    async (bytes) => {
      const directory = await root();
      await writeFile(join(directory, "unknown.bin"), bytes);
      const preview = await new WorkspacePreviewService().readFile(directory, "unknown.bin");
      expect(preview).toMatchObject({ kind: "unsupported", editable: false, content: "" });
      expect(preview.warnings[0]).toContain("二进制");
    },
  );

  it("returns trusted raster data URLs only after signature validation", async () => {
    const directory = await root();
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(16)]);
    await writeFile(join(directory, "picture.png"), png);
    const preview = await new WorkspacePreviewService().readFile(directory, "picture.png");
    expect(preview).toMatchObject({
      kind: "image",
      editable: false,
      content: "",
      mimeType: "image/png",
      dataUrl: `data:image/png;base64,${png.toString("base64")}`,
    });
    await writeFile(join(directory, "renamed.png"), "<svg onload='alert(1)'/>");
    const mismatch = await new WorkspacePreviewService().readFile(directory, "renamed.png");
    expect(mismatch.kind).toBe("unsupported");
    expect(mismatch.dataUrl).toBeUndefined();
    expect(mismatch.warnings[0]).toContain("不匹配");
  });

  it.each([
    ["large.txt", WORKSPACE_TEXT_PREVIEW_BYTES + 1, "2 MB"],
    ["large.png", WORKSPACE_MEDIA_PREVIEW_BYTES + 1, "25 MiB"],
    ["large.pdf", WORKSPACE_MEDIA_PREVIEW_BYTES + 1, "25 MiB"],
  ])("does not load oversized %s files", async (name, size, label) => {
    const directory = await root();
    await writeFile(join(directory, name), "");
    await truncate(join(directory, name), size);
    const preview = await new WorkspacePreviewService().readFile(directory, name);
    expect(preview.kind).toBe("unsupported");
    expect(preview.warnings[0]).toContain(label);
    expect(extract).not.toHaveBeenCalled();
  });

  it.each([
    "../outside.txt",
    "sub/../../outside.txt",
    "C:\\outside.txt",
    "C:outside.txt",
    "file.txt:secret",
    "bad\0.txt",
  ])("rejects unsafe relative paths: %s", async (path) => {
    await expect(new WorkspacePreviewService().readFile(await root(), path)).rejects.toThrow(
      "相对路径",
    );
  });

  it("rejects directory links to an outside root", async () => {
    const directory = await root(),
      outside = await root();
    await writeFile(join(outside, "secret.txt"), "outside");
    await symlink(
      outside,
      join(directory, "linked"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await expect(
      new WorkspacePreviewService().readFile(directory, "linked/secret.txt"),
    ).rejects.toThrow(/超出|联接/);
  });

  it("rejects even in-root directory links rather than following an editable alias", async () => {
    const directory = await root();
    await mkdir(join(directory, "real"));
    await writeFile(join(directory, "real", "inside.txt"), "inside");
    await symlink(
      join(directory, "real"),
      join(directory, "alias"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await expect(
      new WorkspacePreviewService().readFile(directory, "alias/inside.txt"),
    ).rejects.toThrow("联接");
  });

  it("does not parse a document with a spoofed extension", async () => {
    const directory = await root();
    await writeFile(join(directory, "fake.pdf"), "<html>not a PDF</html>");
    expect((await new WorkspacePreviewService().readFile(directory, "fake.pdf")).kind).toBe(
      "unsupported",
    );
    expect(extract).not.toHaveBeenCalled();
  });

  it.each(["slides.ppt"])("does not parse a spoofed legacy document %s", async (name) => {
    const directory = await root();
    await writeFile(join(directory, name), "not parsed");
    const result = await new WorkspacePreviewService().readFile(directory, name);
    expect(result.kind).toBe("unsupported");
    expect(result.warnings[0]).toContain("不匹配");
    expect(extract).not.toHaveBeenCalled();
  });

  it("routes legacy PPT through the bounded worker and preserves system-open failure fallback", async () => {
    const directory = await root();
    await writeFile(join(directory, "slides.ppt"), Buffer.from("d0cf11e0a1b11ae1", "hex"));
    extract.mockResolvedValue({
      format: "PPT",
      text: "Live slide",
      warnings: ["Legacy PPT text only"],
      document: {
        kind: "presentation",
        totalPages: 1,
        slides: [{ page: 1, title: "Live slide", paragraphs: [] }],
      },
    });
    const service = new WorkspacePreviewService();
    expect(await service.readFile(directory, "slides.ppt")).toMatchObject({
      kind: "document",
      editable: false,
      format: "PPT",
      document: { kind: "presentation", totalPages: 1 },
    });
    expect(extract.mock.calls[0]?.[5]).toBe(true);
    extract.mockRejectedValue(new Error("Unsupported or malformed legacy PPT: encrypted"));
    const unsupported = await service.readFile(directory, "slides.ppt");
    expect(unsupported).toMatchObject({ kind: "unsupported", editable: false });
    expect(unsupported.warnings[0]).toContain("系统应用");
  });

  it.each(["ods", "odp"])(
    "routes %s archives to the structured document worker",
    async (extension) => {
      const directory = await root();
      const name = `document.${extension}`;
      await writeFile(join(directory, name), Buffer.from([0x50, 0x4b, 3, 4]));
      extract.mockResolvedValue({
        format: extension.toUpperCase(),
        text: "Safe local content",
        warnings: [],
      });
      const result = await new WorkspacePreviewService().readFile(directory, name);
      expect(result).toMatchObject({
        kind: "document",
        content: "Safe local content",
        editable: false,
      });
      expect(extract).toHaveBeenCalledWith(
        expect.any(Buffer),
        join(directory, name),
        expect.any(AbortSignal),
        "native",
        expect.objectContaining({ pageLimit: 1 }),
        true,
      );
    },
  );

  it("requests a bounded local PDF page and preserves pagination", async () => {
    const directory = await root();
    await writeFile(join(directory, "scan.pdf"), "%PDF-1.7");
    extract.mockResolvedValue({
      format: "PDF",
      text: "page four",
      warnings: [],
      pdf: { totalPages: 30, inspectedPages: 1, ocrPages: 0 },
      document: { kind: "pdf", totalPages: 30, startPage: 4, endPage: 4 },
      pageImages: [{ page: 4, dataUrl: "data:image/png;base64,cGFnZQ==" }],
    });
    const result = await new WorkspacePreviewService().readFile(directory, "scan.pdf", { page: 4 });
    expect(extract).toHaveBeenCalledWith(
      expect.any(Buffer),
      join(directory, "scan.pdf"),
      expect.any(AbortSignal),
      "vision",
      { startPage: 4, pageLimit: 1, maxImageBytes: 3 * 1024 * 1024 },
      true,
    );
    expect(result.document).toEqual({ kind: "pdf", totalPages: 30, startPage: 4, endPage: 4 });
    expect(result.pageImages).toHaveLength(1);
    expect(result.editable).toBe(false);
    expect(result.truncated).toBe(true);
  });

  it("explicitly falls back to text when a PDF page cannot render", async () => {
    const directory = await root();
    await writeFile(join(directory, "scan.pdf"), "%PDF-1.7");
    extract.mockRejectedValueOnce(new Error("raster unavailable")).mockResolvedValueOnce({
      format: "PDF",
      text: "available text",
      warnings: [],
      document: { kind: "pdf", totalPages: 1, startPage: 1, endPage: 1 },
    });
    const preview = await new WorkspacePreviewService().readFile(directory, "scan.pdf");
    expect(preview.content).toBe("available text");
    expect(preview.pageImages).toBeUndefined();
    expect(preview.warnings.join(" ")).toContain("未能生成图像");
    expect(extract.mock.calls[1]?.[3]).toBe("native");
  });

  it("reports parser failure without pretending the preview completed", async () => {
    const directory = await root();
    await writeFile(join(directory, "bad.docx"), Buffer.from([0x50, 0x4b, 3, 4]));
    extract.mockRejectedValue(new Error("archive is unsafe"));
    const preview = await new WorkspacePreviewService().readFile(directory, "bad.docx");
    expect(preview.kind).toBe("unsupported");
    expect(preview.warnings[0]).toContain("archive is unsafe");
  });

  it("bounds active previews and releases capacity after completion", async () => {
    const directory = await root();
    await writeFile(join(directory, "busy.docx"), Buffer.from([0x50, 0x4b, 3, 4]));
    const release: Array<() => void> = [];
    extract.mockImplementation(
      () =>
        new Promise((resolve) => {
          release.push(() => resolve({ format: "DOCX", text: "ready", warnings: [] }));
        }),
    );
    const service = new WorkspacePreviewService();
    const first = service.readFile(directory, "busy.docx");
    await vi.waitFor(() => expect(extract).toHaveBeenCalledTimes(1));
    const second = service.readFile(directory, "busy.docx");
    await vi.waitFor(() => expect(extract).toHaveBeenCalledTimes(2));
    const busy = await service.readFile(directory, "busy.docx");
    expect(busy.kind).toBe("unsupported");
    expect(busy.warnings[0]).toContain("稍后重试");
    expect(extract).toHaveBeenCalledTimes(2);
    for (const finish of release) finish();
    await Promise.all([first, second]);
    await writeFile(join(directory, "ready.txt"), "ready");
    expect((await service.readFile(directory, "ready.txt")).content).toBe("ready");
  });

  it.each([0, -1, 1.5, Number.NaN, 100001])("rejects invalid PDF page %s", async (page) => {
    await expect(
      new WorkspacePreviewService().readFile(await root(), "scan.pdf", { page }),
    ).rejects.toThrow("页码");
  });
});
