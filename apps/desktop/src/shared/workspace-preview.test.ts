import { describe, expect, it } from "vitest";
import { workspacePreviewFormat, workspacePreviewMediaMatches } from "./workspace-preview";

describe("workspace preview format classification", () => {
  it.each([
    ["README.MD", "markdown"],
    ["page.htm", "html"],
    ["rows.csv", "csv"],
    ["rows.tsv", "csv"],
    ["photo.PNG", "image"],
    ["clip.mp4", "video"],
    ["music.flac", "audio"],
    ["report.docx", "document"],
    ["book.xlsx", "document"],
    ["slides.pptx", "document"],
    ["scan.pdf", "document"],
    ["unknown.custom", "text"],
    ["icon.svg", "text"],
    ["archive.zip", "unsupported"],
    ["installer.exe", "unsupported"],
    ["book.ods", "document"],
    ["slides.odp", "document"],
    ["slides.ppt", "document"],
    ["source.rtf", "document"],
  ])("classifies %s as %s", (path, kind) => {
    expect(workspacePreviewFormat(path).kind).toBe(kind);
  });

  it("does not interpret an extension in a parent directory as the file type", () => {
    expect(workspacePreviewFormat("pictures.png/README").kind).toBe("text");
    expect(workspacePreviewFormat("C:\\pictures.png\\README")).toEqual({
      kind: "text",
      extension: "",
      mimeType: "text/plain",
    });
    expect(workspacePreviewFormat("C:\\pictures.png\\README.MD").kind).toBe("markdown");
  });

  it.each([
    ["photo.png", new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...Array<number>(16).fill(0)])],
    ["photo.jpg", new Uint8Array([255, 216, 255, 224])],
    ["photo.gif", new TextEncoder().encode("GIF89a0123")],
    ["photo.webp", new TextEncoder().encode("RIFF0000WEBP0000")],
    ["sound.wav", new TextEncoder().encode("RIFF0000WAVE")],
    ["sound.mp3", new TextEncoder().encode("ID3x")],
    ["sound.flac", new TextEncoder().encode("fLaC")],
    ["clip.mp4", new TextEncoder().encode("0000ftypisom0000")],
    ["clip.webm", new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])],
  ])("validates the expected media signature for %s", (name, bytes) => {
    expect(workspacePreviewMediaMatches(workspacePreviewFormat(name), bytes)).toBe(true);
  });

  it.each(["photo.png", "photo.gif", "photo.jpg", "clip.mp4", "sound.mp3", "icon.svg"])(
    "rejects HTML disguised as %s",
    (name) => {
      expect(
        workspacePreviewMediaMatches(
          workspacePreviewFormat(name),
          new TextEncoder().encode("<html><script>alert(1)</script></html>"),
        ),
      ).toBe(false);
    },
  );

  it("does not mislabel an AVIF container as playable MP4", () => {
    expect(
      workspacePreviewMediaMatches(
        workspacePreviewFormat("movie.mp4"),
        new TextEncoder().encode("0000ftypavif0000"),
      ),
    ).toBe(false);
  });
});
