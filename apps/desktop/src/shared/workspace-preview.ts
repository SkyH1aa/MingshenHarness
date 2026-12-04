export type WorkspaceFilePreviewKind =
  | "text"
  | "markdown"
  | "html"
  | "csv"
  | "image"
  | "audio"
  | "video"
  | "document"
  | "unsupported";

export interface WorkspaceFilePreviewOptions {
  page?: number;
}

export type WorkspaceDocumentPreview =
  | { kind: "pdf"; totalPages: number; startPage: number; endPage: number }
  | {
      kind: "spreadsheet";
      sheets: Array<{
        name: string;
        /** One-based source row; renderer table offsets are zero-based. */
        startRow: number;
        /** One-based source column; renderer table offsets are zero-based. */
        startColumn: number;
        totalRows: number;
        totalColumns: number;
        rows: string[][];
      }>;
    }
  | {
      kind: "presentation";
      totalPages: number;
      slides: Array<{ page: number; title: string; paragraphs: string[] }>;
    }
  | {
      kind: "word";
      blocks: Array<{ type: "paragraph"; text: string } | { type: "table"; rows: string[][] }>;
    };

export interface WorkspaceFilePreview {
  path: string;
  relativePath: string;
  size: number;
  kind: WorkspaceFilePreviewKind;
  content: string;
  warnings: string[];
  editable: boolean;
  mimeType?: string;
  dataUrl?: string;
  truncated?: boolean;
  format?: string;
  pageImages?: Array<{ page: number; dataUrl: string }>;
  document?: WorkspaceDocumentPreview;
}

export const WORKSPACE_TEXT_PREVIEW_BYTES = 2_000_000;
export const WORKSPACE_MEDIA_PREVIEW_BYTES = 25 * 1024 * 1024;

export interface WorkspacePreviewFormat {
  kind: WorkspaceFilePreviewKind;
  extension: string;
  mimeType?: string;
}

const MEDIA_FORMATS: Record<string, readonly ["image" | "audio" | "video", string]> = {
  png: ["image", "image/png"],
  jpg: ["image", "image/jpeg"],
  jpeg: ["image", "image/jpeg"],
  gif: ["image", "image/gif"],
  webp: ["image", "image/webp"],
  bmp: ["image", "image/bmp"],
  ico: ["image", "image/vnd.microsoft.icon"],
  avif: ["image", "image/avif"],
  mp3: ["audio", "audio/mpeg"],
  wav: ["audio", "audio/wav"],
  ogg: ["audio", "audio/ogg"],
  oga: ["audio", "audio/ogg"],
  opus: ["audio", "audio/ogg"],
  flac: ["audio", "audio/flac"],
  m4a: ["audio", "audio/mp4"],
  aac: ["audio", "audio/aac"],
  mp4: ["video", "video/mp4"],
  m4v: ["video", "video/mp4"],
  mov: ["video", "video/quicktime"],
  webm: ["video", "video/webm"],
  ogv: ["video", "video/ogg"],
};

const DOCUMENT_EXTENSIONS = new Set([
  "doc",
  "docx",
  "pdf",
  "xlsx",
  "xls",
  "pptx",
  "ppt",
  "odt",
  "ods",
  "odp",
  "rtf",
]);
const UNSUPPORTED_EXTENSIONS = new Set([
  "exe",
  "com",
  "dll",
  "msi",
  "msp",
  "scr",
  "cpl",
  "lnk",
  "url",
  "zip",
  "7z",
  "rar",
  "gz",
  "bz2",
  "xz",
  "tar",
  "db",
  "sqlite",
  "sqlite3",
  "wasm",
  "ttf",
  "woff",
  "woff2",
  "eot",
  "psd",
  "ai",
  "sketch",
]);

export function workspacePreviewFormat(path: string): WorkspacePreviewFormat {
  const name = path.replaceAll(String.fromCharCode(92), "/").split("/").at(-1) ?? "";
  const extension = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";
  const media = MEDIA_FORMATS[extension];
  if (media) return { kind: media[0], mimeType: media[1], extension };
  if (DOCUMENT_EXTENSIONS.has(extension)) return { kind: "document", extension };
  if (UNSUPPORTED_EXTENSIONS.has(extension)) return { kind: "unsupported", extension };
  if (extension === "md" || extension === "markdown" || extension === "mdown")
    return { kind: "markdown", extension, mimeType: "text/markdown" };
  if (extension === "html" || extension === "htm")
    return { kind: "html", extension, mimeType: "text/html" };
  if (extension === "csv" || extension === "tsv")
    return {
      kind: "csv",
      extension,
      mimeType: extension === "csv" ? "text/csv" : "text/tab-separated-values",
    };
  // SVG is intentionally source text, never an image or executable document.
  return { kind: "text", extension, mimeType: "text/plain" };
}

function ascii(bytes: Uint8Array, offset: number, value: string): boolean {
  return [...value].every((character, index) => bytes[offset + index] === character.charCodeAt(0));
}

/** Extension alone is never sufficient to create a renderable media data URL. */
export function workspacePreviewMediaMatches(
  format: WorkspacePreviewFormat,
  bytes: Uint8Array,
): boolean {
  if (bytes.length < 4) return false;
  const second = bytes[1] ?? 0;
  switch (format.extension) {
    case "png":
      return (
        bytes.length >= 24 &&
        [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)
      );
    case "jpg":
    case "jpeg":
      return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    case "gif":
      return bytes.length >= 10 && (ascii(bytes, 0, "GIF87a") || ascii(bytes, 0, "GIF89a"));
    case "webp":
      return bytes.length >= 16 && ascii(bytes, 0, "RIFF") && ascii(bytes, 8, "WEBP");
    case "bmp":
      return bytes.length >= 26 && ascii(bytes, 0, "BM");
    case "ico":
      return (
        bytes.length >= 22 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0
      );
    case "avif":
      return (
        bytes.length >= 16 &&
        ascii(bytes, 4, "ftyp") &&
        (ascii(bytes, 8, "avif") || ascii(bytes, 8, "avis"))
      );
    case "mp3":
      return (
        ascii(bytes, 0, "ID3") ||
        (bytes[0] === 255 && (second & 0xe0) === 0xe0 && (second & 6) !== 0)
      );
    case "wav":
      return bytes.length >= 12 && ascii(bytes, 0, "RIFF") && ascii(bytes, 8, "WAVE");
    case "ogg":
    case "oga":
    case "opus":
    case "ogv":
      return ascii(bytes, 0, "OggS");
    case "flac":
      return ascii(bytes, 0, "fLaC");
    case "aac":
      return bytes[0] === 255 && (second & 0xf6) === 0xf0;
    case "m4a":
    case "mp4":
    case "m4v":
    case "mov":
      return (
        bytes.length >= 16 &&
        ascii(bytes, 4, "ftyp") &&
        !ascii(bytes, 8, "avif") &&
        !ascii(bytes, 8, "avis")
      );
    case "webm":
      return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
    default:
      return false;
  }
}
