import { constants, type Stats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, win32 } from "node:path";
import {
  WORKSPACE_MEDIA_PREVIEW_BYTES,
  WORKSPACE_TEXT_PREVIEW_BYTES,
  type WorkspaceFilePreview,
  type WorkspaceFilePreviewOptions,
  workspacePreviewFormat,
  workspacePreviewMediaMatches,
} from "../../shared/workspace-preview";
import { extractDocumentBuffer } from "../documents/document-extractor";

const MAX_ACTIVE_PREVIEWS = 2;
const MAX_DOCUMENT_PREVIEW_TEXT = 120_000;

function inside(root: string, target: string): void {
  const part = relative(root, target);
  if (
    part === ".." ||
    part.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
    isAbsolute(part)
  )
    throw new Error("预览路径超出工作目录。");
}

function validatePaths(root: string, relativePath: string): void {
  if (
    typeof root !== "string" ||
    typeof relativePath !== "string" ||
    !root.trim() ||
    !relativePath.trim() ||
    root.length > 32_768 ||
    relativePath.length > 32_768 ||
    root.includes("\0") ||
    relativePath.includes("\0") ||
    !isAbsolute(root) ||
    /^(?:\\\\|\/\/)/.test(root) ||
    isAbsolute(relativePath) ||
    win32.isAbsolute(relativePath) ||
    relativePath.includes(":") ||
    relativePath.split(/[\\/]/).some((part) => part === "..")
  )
    throw new Error("文件预览必须使用工作目录内的相对路径。");
}

async function assertScope(root: string, target: string): Promise<void> {
  inside(root, target);
  const pathSegments = relative(root, target).split(/[\\/]/).filter(Boolean);
  const rejectLinks = async () => {
    let current = root;
    for (const segment of pathSegments) {
      current = join(current, segment);
      if ((await lstat(current)).isSymbolicLink())
        throw new Error("文件预览不读取符号链接或目录联接。请在真实工作目录中打开文件。");
    }
  };
  // Check reparse points before realpath. On Windows, resolving a junction first can
  // block behind antivirus/indexing and makes an otherwise valid file click look frozen.
  await rejectLinks();
  const [physicalRoot, physicalTarget] = await Promise.all([realpath(root), realpath(target)]);
  inside(physicalRoot, physicalTarget);
  // Recheck after resolution to close a junction-swap race while the paths were resolving.
  await rejectLinks();
}

function sameFile(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino && right.isFile();
}

async function boundedRead(root: string, target: string, limit: number): Promise<Buffer | null> {
  const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await handle.stat();
    if (!before.isFile()) throw new Error("请选择工作目录中的普通文件。");
    if (before.size > limit) return null;
    await assertScope(root, target);
    if (!sameFile(before, await lstat(target)))
      throw new Error("文件在读取前发生变化，请重新打开。");
    // Read at most limit + 1 even if another process grows the file after stat.
    const bytes = Buffer.allocUnsafe(Math.min(before.size + 1, limit + 1));
    let length = 0;
    while (length < bytes.length) {
      const result = await handle.read(bytes, length, bytes.length - length, length);
      if (!result.bytesRead) break;
      length += result.bytesRead;
    }
    const after = await handle.stat();
    await assertScope(root, target);
    if (!sameFile(after, await lstat(target)))
      throw new Error("文件在读取时发生变化，请重新打开。");
    if (length > limit || after.size > limit) return null;
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || length !== after.size)
      throw new Error("文件在读取时发生变化，请重新打开。");
    return bytes.subarray(0, length);
  } finally {
    await handle.close();
  }
}

function textContent(bytes: Buffer): string | null {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  if (encoding !== "utf-8" && bytes.length % 2 !== 0) return null;
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    for (const character of text) {
      const code = character.codePointAt(0) ?? 0;
      if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127) return null;
    }
    return text;
  } catch {
    return null;
  }
}

function documentSignature(extension: string, bytes: Buffer): boolean {
  if (extension === "pdf") return bytes.subarray(0, 5).toString("ascii") === "%PDF-";
  if (extension === "rtf")
    return /^(?:\xef\xbb\xbf)?\s*\{\\rtf1(?:[^0-9]|$)/.test(
      bytes.subarray(0, 64).toString("latin1"),
    );
  if (["docx", "xlsx", "pptx", "odt", "ods", "odp"].includes(extension))
    return (
      bytes.length >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      bytes[2] === 3 &&
      bytes[3] === 4
    );
  return (
    bytes.length >= 8 &&
    [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((value, index) => bytes[index] === value)
  );
}

function unsupported(base: WorkspaceFilePreview, warning: string): WorkspaceFilePreview {
  return { ...base, kind: "unsupported", content: "", editable: false, warnings: [warning] };
}

export class WorkspacePreviewService {
  private active = 0;

  async readFile(
    root: string,
    relativePath: string,
    options?: WorkspaceFilePreviewOptions,
  ): Promise<WorkspaceFilePreview> {
    validatePaths(root, relativePath);
    if (
      options !== undefined &&
      (!options ||
        typeof options !== "object" ||
        Array.isArray(options) ||
        (options.page !== undefined &&
          (!Number.isSafeInteger(options.page) || options.page < 1 || options.page > 100_000)))
    )
      throw new Error("文档预览页码无效。");
    const target = resolve(root, relativePath);
    await assertScope(root, target);
    const metadata = await lstat(target);
    if (!metadata.isFile()) throw new Error("请选择工作目录中的普通文件。");
    const format = workspacePreviewFormat(target);
    const base: WorkspaceFilePreview = {
      path: target,
      relativePath: relative(root, target),
      size: metadata.size,
      kind: format.kind,
      content: "",
      warnings: [],
      editable: false,
      ...(format.mimeType ? { mimeType: format.mimeType } : {}),
    };
    if (format.kind === "unsupported")
      return unsupported(base, "此格式暂不支持本地预览，请使用系统应用打开。");
    const binary = ["image", "audio", "video", "document"].includes(format.kind);
    const limit = binary ? WORKSPACE_MEDIA_PREVIEW_BYTES : WORKSPACE_TEXT_PREVIEW_BYTES;
    const oversized = () =>
      unsupported(
        base,
        binary
          ? "文件超过 25 MiB 预览上限，请使用系统应用打开。"
          : "文件超过 2 MB 文本预览上限，请使用系统应用打开。",
      );
    if (metadata.size > limit) return oversized();
    if (this.active >= MAX_ACTIVE_PREVIEWS)
      return unsupported(base, "文件预览正在处理其他文件，请稍后重试。");
    this.active++;
    try {
      const bytes = await boundedRead(root, target, limit);
      if (!bytes) return oversized();
      base.size = bytes.length;
      if (format.kind === "document") {
        if (!documentSignature(format.extension, bytes))
          return unsupported(base, "文件内容与文档扩展名不匹配，未执行文档解析。");
        try {
          const page = options?.page ?? 1;
          const isPdf = format.extension === "pdf";
          let fallback = false;
          const result = await extractDocumentBuffer(
            bytes,
            target,
            AbortSignal.timeout(30_000),
            isPdf ? "vision" : "native",
            { startPage: page, pageLimit: 1, maxImageBytes: 3 * 1024 * 1024 },
            true,
          ).catch(async (error: unknown) => {
            if (!isPdf) throw error;
            fallback = true;
            return extractDocumentBuffer(
              bytes,
              target,
              AbortSignal.timeout(15_000),
              "native",
              { startPage: page, pageLimit: 1 },
              true,
            );
          });
          const warnings = [
            "文档预览仅提取内容，不保留完整排版；编辑请使用原文档应用。",
            ...result.warnings.slice(0, 20),
          ];
          if (isPdf)
            warnings.push(
              fallback || !result.pageImages?.length
                ? "当前页未能生成图像，仅显示可提取文本；扫描内容可能不可见，请重试或使用系统应用打开。"
                : "PDF 按需在本地渲染单页，不执行脚本、外部链接或 OCR。",
            );
          return {
            ...base,
            content: result.text.slice(0, MAX_DOCUMENT_PREVIEW_TEXT),
            warnings,
            format: result.format,
            ...(result.document ? { document: result.document } : {}),
            ...(result.pageImages?.length
              ? { pageImages: result.pageImages.map(({ page, dataUrl }) => ({ page, dataUrl })) }
              : {}),
            truncated:
              result.text.length > MAX_DOCUMENT_PREVIEW_TEXT ||
              Boolean(result.pdf && result.pdf.inspectedPages < result.pdf.totalPages) ||
              result.warnings.some((warning) => /truncat|omitted|covers the first/i.test(warning)),
          };
        } catch (error) {
          const detail = error instanceof Error ? error.message.slice(0, 400) : "未知解析错误";
          return unsupported(base, `无法提取文档预览：${detail}。请重试或使用系统应用打开。`);
        }
      }
      if (binary) {
        if (!workspacePreviewMediaMatches(format, bytes) || !format.mimeType)
          return unsupported(base, "文件内容与媒体扩展名不匹配，未创建媒体预览。");
        return {
          ...base,
          dataUrl: `data:${format.mimeType};base64,${bytes.toString("base64")}`,
          warnings:
            format.kind === "audio" || format.kind === "video"
              ? ["播放能力取决于文件编码；不支持时请使用系统应用打开。"]
              : [],
        };
      }
      const content = textContent(bytes);
      return content === null
        ? unsupported(base, "该文件包含二进制数据或不支持的文本编码，不能作为文本预览。")
        : { ...base, content, editable: true };
    } finally {
      this.active--;
    }
  }
}

export const workspacePreviewService = new WorkspacePreviewService();
