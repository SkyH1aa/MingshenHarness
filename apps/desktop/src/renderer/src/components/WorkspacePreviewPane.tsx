// biome-ignore-all lint/suspicious/noArrayIndexKey: Bounded document rows and blocks are immutable positional records, with no row-local component state or sorting.
import DOMPurify from "dompurify";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  LoaderCircle,
  RefreshCw,
  Save,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { WorkspaceFilePreview } from "../../../shared/workspace-preview";
import {
  parseCsvPreview,
  spreadsheetColumnName,
  workspaceHtmlAssetPath,
} from "../lib/workspace-preview";
import { MarkdownLite } from "./MarkdownLite";
import "./WorkspacePreviewPane.css";

interface WorkspacePreviewPaneProps {
  file: WorkspaceFilePreview | null;
  root: string | null;
  value: string;
  loadingPath: string | null;
  error: string | null;
  saving: boolean;
  en: boolean;
  onChange: (value: string) => void;
  onSave: () => void;
  onRetry: () => void;
  onPdfPage: (page: number) => void;
  onOpenFile: (path: string) => void;
}

const HTML_CSP =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; media-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const RASTER_DATA = /^data:image\/(?:png|jpeg|gif|webp|bmp|avif|vnd\.microsoft\.icon);base64,/;
const MARKUP_PREVIEW_CHARACTERS = 500_000;

function inertPreviewRoot(source: string): HTMLDivElement {
  // Template contents have an inert owner document: no script, custom-element upgrade or subresource loading before sanitization.
  const template = window.document.createElement("template");
  const root = template.content.appendChild(window.document.createElement("div"));
  root.innerHTML = source;
  return root;
}

function SvgPreview({ source, name, en }: { source: string; name: string; en: boolean }) {
  const [image, setImage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    if (source.length > MARKUP_PREVIEW_CHARACTERS) {
      setImage(null);
      setFailed(true);
      return;
    }
    const fragment = inertPreviewRoot(source);
    DOMPurify.sanitize(fragment, {
      IN_PLACE: true,
      USE_PROFILES: { html: true, svg: true, svgFilters: true },
      FORBID_TAGS: [
        "script",
        "style",
        "foreignObject",
        "foreignobject",
        "image",
        "use",
        "a",
        "animate",
        "set",
        "animateMotion",
        "animatemotion",
        "animateTransform",
        "animatetransform",
        "mpath",
        "feImage",
        "feimage",
      ],
      FORBID_ATTR: ["href", "xlink:href", "src", "style"],
    });
    const svg = fragment.querySelector("svg");
    if (!svg || svg.querySelectorAll("*").length > 10_000) {
      setImage(null);
      setFailed(true);
      return;
    }
    for (const element of [svg, ...svg.querySelectorAll("*")]) {
      for (const attribute of [...element.attributes]) {
        if (
          /url\(/i.test(attribute.value) &&
          !/^url\(\s*(['"]?)#[\w:.-]+\1\s*\)$/i.test(attribute.value)
        )
          element.removeAttribute(attribute.name);
      }
    }
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    setImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.outerHTML)}`);
  }, [source]);
  return (
    <>
      <p className="workspace-preview__notice">
        {en
          ? "Safe SVG image preview: scripts, external resources, embedded content and animation are removed. The editable source stays unchanged."
          : "安全 SVG 图像预览：移除脚本、外部资源、嵌入内容与动画；可编辑源码保持原样。"}
      </p>
      {failed ? (
        <p className="workspace-preview__notice" role="alert">
          {en
            ? "This SVG is invalid or exceeds the safe preview budget (500,000 characters / 10,000 elements). Read its unchanged source or open it in a system application."
            : "此 SVG 无效或超过安全预览预算（500,000 字符 / 10,000 元素），请查看完整源码或使用系统应用打开。"}
        </p>
      ) : image ? (
        <div className="workspace-preview__media">
          <img src={image} alt={name} onError={() => setFailed(true)} />
        </div>
      ) : (
        <div className="workspace-preview__status" role="status">
          <LoaderCircle className="spin" size={18} />
          {en ? "Preparing SVG preview…" : "正在准备 SVG 预览…"}
        </div>
      )}
    </>
  );
}

function HtmlPreview({
  file,
  root,
  en,
}: {
  file: WorkspaceFilePreview;
  root: string | null;
  en: boolean;
}) {
  const [document, setDocument] = useState("");
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setDocument("");
    setLoading(true);
    setFailed(false);
    const render = async () => {
      if (file.content.length > MARKUP_PREVIEW_CHARACTERS)
        throw new Error("HTML preview budget exceeded");
      const fragment = inertPreviewRoot(file.content);
      DOMPurify.sanitize(fragment, {
        IN_PLACE: true,
        ADD_TAGS: ["link", "style"],
        ADD_ATTR: ["rel"],
        FORBID_TAGS: [
          "script",
          "iframe",
          "frame",
          "object",
          "embed",
          "base",
          "meta",
          "form",
          "input",
          "button",
          "textarea",
          "select",
          "svg",
          "math",
          "audio",
          "video",
          "source",
        ],
        FORBID_ATTR: [
          "srcset",
          "ping",
          "action",
          "formaction",
          "target",
          "background",
          "poster",
          "autofocus",
          "contenteditable",
        ],
      });
      if (fragment.querySelectorAll("*").length > 10_000)
        throw new Error("HTML element budget exceeded");
      let assetCount = 0;
      let assetBytes = 0;
      const assets = new Map<string, Promise<WorkspaceFilePreview | null>>();
      const asset = (reference: string, from: string) => {
        const path = root ? workspaceHtmlAssetPath(from, reference, file.relativePath) : null;
        if (!path || !current) return Promise.resolve(null);
        const existing = assets.get(path);
        if (existing) return existing;
        if (assetCount >= 12 || assetBytes >= 8 * 1024 * 1024) return Promise.resolve(null);
        assetCount += 1;
        const request = window.mingshen
          .previewWorkspaceFile(root as string, path)
          .then((result) => {
            assetBytes += result.size;
            return assetBytes <= 8 * 1024 * 1024 && !result.truncated ? result : null;
          })
          .catch(() => null);
        assets.set(path, request);
        return request;
      };
      const css = async (source: string, from: string) => {
        // Escaped function names/imports are deliberately not accepted in preview stylesheets.
        if (source.includes("\\")) return "";
        const clean = source.slice(0, 250_000).replace(/@import[^;]*(?:;|$)/gi, "");
        const pattern = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
        const pieces: string[] = [];
        let cursor = 0;
        let count = 0;
        for (const match of clean.matchAll(pattern)) {
          if (count++ >= 64) break;
          const image = await asset(match[2] ?? "", from);
          if (!current) return "";
          const replacement =
            image?.kind === "image" && image.dataUrl && RASTER_DATA.test(image.dataUrl)
              ? `url("${image.dataUrl}")`
              : "none";
          pieces.push(clean.slice(cursor, match.index), replacement);
          cursor = match.index + match[0].length;
        }
        pieces.push(clean.slice(cursor).replace(pattern, "none"));
        return pieces.join("").replaceAll("<", "\\3c ");
      };
      for (const element of [...fragment.querySelectorAll("*")]) {
        if (!current) return;
        const source = element.getAttribute("src");
        const href = element.getAttribute("href");
        const inlineStyle = element.getAttribute("style");
        element.removeAttribute("src");
        element.removeAttribute("href");
        element.removeAttribute("xlink:href");
        if (inlineStyle) element.setAttribute("style", await css(inlineStyle, file.relativePath));
        if (element.tagName === "IMG" && source) {
          const image = await asset(source, file.relativePath);
          if (image?.kind === "image" && image.dataUrl && RASTER_DATA.test(image.dataUrl))
            element.setAttribute("src", image.dataUrl);
          else
            element.setAttribute(
              "alt",
              element.getAttribute("alt") ||
                (en ? "Image unavailable in isolated preview" : "隔离预览未加载此图片"),
            );
        } else if (element.tagName === "LINK") {
          if (href && element.getAttribute("rel")?.toLowerCase() === "stylesheet") {
            const stylesheet = await asset(href, file.relativePath);
            if (stylesheet?.kind === "text" && /\.css$/i.test(stylesheet.relativePath)) {
              const style = window.document.createElement("style");
              style.textContent = await css(stylesheet.content, stylesheet.relativePath);
              element.replaceWith(style);
              continue;
            }
          }
          element.remove();
        } else if (element.tagName === "STYLE")
          element.textContent = await css(element.textContent ?? "", file.relativePath);
      }
      if (!current) return;
      const container = window.document.createElement("div");
      container.append(...fragment.childNodes);
      setDocument(
        `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${HTML_CSP}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{overflow-wrap:anywhere}img{max-width:100%;height:auto}</style></head><body>${container.innerHTML}</body></html>`,
      );
    };
    void render()
      .catch(() => {
        if (current) setFailed(true);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [file.content, file.relativePath, root, en]);
  if (loading)
    return (
      <div className="workspace-preview__status" role="status">
        <LoaderCircle className="spin" size={18} />
        {en ? "Preparing isolated HTML preview…" : "正在准备隔离 HTML 预览…"}
      </div>
    );
  if (failed)
    return (
      <p className="workspace-preview__notice" role="alert">
        {en
          ? "HTML preview is invalid or exceeds its budget (500,000 characters / 10,000 elements). Use Source to read or edit the complete file."
          : "HTML 预览无效或超过预算（500,000 字符 / 10,000 元素），请切换源码阅读或编辑完整文件。"}
      </p>
    );
  return (
    <div className="workspace-preview__html">
      <p className="workspace-preview__notice">
        {en
          ? "Isolated preview: scripts, network, forms and navigation are disabled. Up to 12 local stylesheet/image assets (8 MiB total) can be loaded beside this file."
          : "隔离预览：禁用脚本、网络、表单和导航；可加载此文件同目录内最多 12 个本地样式/图片资源，总计不超过 8 MiB。"}
      </p>
      <iframe
        title={en ? "Isolated HTML preview" : "隔离 HTML 预览"}
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={document}
      />
    </div>
  );
}

function DataTable({
  rows,
  startRow = 0,
  startColumn = 0,
  en,
}: {
  rows: string[][];
  startRow?: number;
  startColumn?: number;
  en: boolean;
}) {
  const columns = Math.max(0, ...rows.map((row) => row.length));
  return (
    <div className="workspace-preview__table-scroll">
      <table className="workspace-preview__table">
        <thead>
          <tr>
            <th scope="col">{en ? "Row" : "行"}</th>
            {Array.from({ length: columns }, (_, index) => (
              <th key={index} scope="col">
                {spreadsheetColumnName(startColumn + index)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={startRow + index}>
              <th scope="row">{startRow + index + 1}</th>
              {Array.from({ length: columns }, (_, column) => (
                <td key={column}>{row[column] ?? ""}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function WorkspacePreviewPane({
  file,
  root,
  value,
  loadingPath,
  error,
  saving,
  en,
  onChange,
  onSave,
  onRetry,
  onPdfPage,
  onOpenFile,
}: WorkspacePreviewPaneProps) {
  const [source, setSource] = useState(false);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [slideIndex, setSlideIndex] = useState(0);
  const [openError, setOpenError] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new file resets only local view selection and system-open feedback.
  useEffect(() => {
    setSource(false);
    setSheetIndex(0);
    setSlideIndex(0);
    setOpenError(null);
  }, [file?.path]);
  const csv = useMemo(
    () =>
      file?.kind === "csv"
        ? parseCsvPreview(value, /\.tsv$/i.test(file.relativePath) ? "\t" : ",")
        : null,
    [file?.kind, file?.relativePath, value],
  );
  const dirty = Boolean(file?.editable && value !== file.content);
  const svgFile = file?.kind === "text" && /\.svg$/i.test(file.relativePath);
  const formatted = file && (["markdown", "html", "csv"].includes(file.kind) || svgFile);
  const document = file?.document;
  const sheet =
    document?.kind === "spreadsheet" ? (document.sheets[sheetIndex] ?? document.sheets[0]) : null;
  const slide =
    document?.kind === "presentation" ? (document.slides[slideIndex] ?? document.slides[0]) : null;
  const openInSystem = () => {
    if (!file) return;
    setOpenError(null);
    void window.mingshen
      .openLocalPath(file.path, root)
      .catch((cause) => setOpenError(cause instanceof Error ? cause.message : String(cause)));
  };
  const mediaFailed = () =>
    setOpenError(
      en
        ? "This media encoding could not be decoded. Use the system application to open the original file."
        : "无法解码此媒体文件，请使用系统应用打开原文件。",
    );
  return (
    <section
      className="editor-pane workspace-preview"
      data-preview-kind={svgFile ? "image" : (file?.kind ?? (loadingPath ? "loading" : "error"))}
      aria-label={en ? "File preview" : "文件预览"}
      aria-busy={Boolean(loadingPath)}
    >
      <header className="editor-pane__header workspace-preview__header">
        <div>
          <strong title={file?.path ?? loadingPath ?? ""}>
            {(file?.relativePath ?? loadingPath ?? (en ? "File preview" : "文件预览"))
              .split(/[\\/]/)
              .at(-1)}
          </strong>
          {dirty ? <span>{en ? "Unsaved" : "未保存"}</span> : null}
          {file ? (
            <small>
              {file.format?.toUpperCase() ?? file.kind} ·{" "}
              {file.size.toLocaleString(en ? "en-US" : "zh-CN")} B
            </small>
          ) : null}
        </div>
        <div className="workspace-preview__actions">
          {formatted ? (
            <fieldset
              className="workspace-preview__modes"
              aria-label={en ? "Preview mode" : "预览模式"}
            >
              <button type="button" aria-pressed={!source} onClick={() => setSource(false)}>
                {en ? "Preview" : "预览"}
              </button>
              <button type="button" aria-pressed={source} onClick={() => setSource(true)}>
                {en ? "Source" : "源码"}
              </button>
            </fieldset>
          ) : null}
          {file?.editable ? (
            <button
              className="icon-button"
              type="button"
              onClick={onSave}
              disabled={saving || !dirty}
              aria-label={en ? "Save file" : "保存文件"}
              title={en ? "Save file" : "保存文件"}
            >
              {saving ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />}
            </button>
          ) : null}
          {file ? (
            <button
              type="button"
              className="icon-button"
              onClick={openInSystem}
              aria-label={en ? "Open in system application" : "使用系统应用打开"}
              title={en ? "Open in system application" : "使用系统应用打开"}
            >
              <ExternalLink size={15} />
            </button>
          ) : null}
        </div>
      </header>
      <div className="workspace-preview__body">
        {loadingPath ? (
          <div className="workspace-preview__status" role="status">
            <LoaderCircle className="spin" size={18} />
            {en ? "Loading file…" : "正在加载文件…"}
          </div>
        ) : null}
        {error ? (
          <div className="workspace-preview__notice workspace-preview__notice--error" role="alert">
            <p>{error}</p>
            <button className="btn btn--secondary" type="button" onClick={onRetry}>
              <RefreshCw size={14} />
              {en ? "Retry preview" : "重试预览"}
            </button>
          </div>
        ) : null}
        {openError ? (
          <p className="workspace-preview__notice workspace-preview__notice--error" role="alert">
            {openError}
          </p>
        ) : null}
        {file?.warnings.map((warning) => (
          <p className="workspace-preview__notice" key={warning}>
            {warning}
          </p>
        ))}
        {file?.kind === "text" && /\.rtf$/i.test(file.relativePath) ? (
          <p className="workspace-preview__notice">
            {en
              ? "RTF is shown as source text, not a formatted document. Use the system application for rich-text layout."
              : "RTF 仅显示源码文本，不还原富文本排版；请使用系统应用查看完整文档。"}
          </p>
        ) : null}
        {file && !loadingPath && !error ? (
          <>
            {(file.kind === "text" && !svgFile) || (formatted && source) ? (
              <textarea
                className="editor-textarea workspace-preview__source"
                value={value}
                onChange={(event) => onChange(event.target.value)}
                readOnly={!file.editable}
                spellCheck={false}
                aria-label={en ? "File source editor" : "文件源码编辑器"}
              />
            ) : null}
            {svgFile && !source ? (
              <SvgPreview source={value} name={file.relativePath} en={en} />
            ) : null}
            {file.kind === "markdown" && !source ? (
              <div className="workspace-preview__reading">
                <MarkdownLite
                  text={value}
                  workspacePath={root}
                  onOpenFile={onOpenFile}
                  onOpenError={setOpenError}
                />
              </div>
            ) : null}
            {file.kind === "html" && !source ? (
              <HtmlPreview file={{ ...file, content: value }} root={root} en={en} />
            ) : null}
            {file.kind === "csv" && !source && csv ? (
              <>
                <p className="workspace-preview__notice">
                  {en
                    ? `${csv.totalRows} rows · ${csv.totalColumns} columns`
                    : `${csv.totalRows} 行 · ${csv.totalColumns} 列`}
                  {csv.truncated
                    ? en
                      ? " · Table preview limited to 200 rows, 64 columns and 5,000 characters per cell. Source is preserved."
                      : " · 表格预览最多 200 行、64 列，每格 5,000 字；源码保留完整内容。"
                    : ""}
                  {csv.incompleteQuote
                    ? en
                      ? " · Unclosed quoted field."
                      : " · 存在未闭合的引号字段。"
                    : ""}
                </p>
                <DataTable rows={csv.rows} en={en} />
              </>
            ) : null}
            {file.kind === "image" && file.dataUrl ? (
              <div className="workspace-preview__media">
                <img src={file.dataUrl} alt={file.relativePath} onError={mediaFailed} />
              </div>
            ) : null}
            {file.kind === "audio" && file.dataUrl ? (
              <div className="workspace-preview__media">
                <audio controls preload="metadata" src={file.dataUrl} onError={mediaFailed}>
                  <track kind="captions" />
                </audio>
              </div>
            ) : null}
            {file.kind === "video" && file.dataUrl ? (
              <div className="workspace-preview__media">
                <video controls preload="metadata" src={file.dataUrl} onError={mediaFailed}>
                  <track kind="captions" />
                </video>
              </div>
            ) : null}
            {document?.kind === "pdf" ? (
              <>
                <div className="workspace-preview__pagination">
                  <button
                    type="button"
                    className="icon-button"
                    disabled={document.startPage <= 1}
                    onClick={() => onPdfPage(document.startPage - 1)}
                    aria-label={en ? "Previous PDF page" : "上一页 PDF"}
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <span>
                    {en
                      ? `Page ${document.startPage} / ${document.totalPages}`
                      : `第 ${document.startPage} / ${document.totalPages} 页`}
                  </span>
                  <button
                    type="button"
                    className="icon-button"
                    disabled={document.endPage >= document.totalPages}
                    onClick={() => onPdfPage(document.endPage + 1)}
                    aria-label={en ? "Next PDF page" : "下一页 PDF"}
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
                {file.pageImages?.length ? (
                  file.pageImages.map((page) => (
                    <div className="workspace-preview__pdf-page" key={page.page}>
                      <img
                        src={page.dataUrl}
                        alt={en ? `PDF page ${page.page}` : `PDF 第 ${page.page} 页`}
                      />
                    </div>
                  ))
                ) : (
                  <pre className="workspace-preview__document-text">{file.content}</pre>
                )}
              </>
            ) : null}
            {document?.kind === "spreadsheet" ? (
              <>
                <fieldset
                  className="workspace-preview__sheet-tabs"
                  aria-label={en ? "Worksheets" : "工作表"}
                >
                  {document.sheets.map((item, index) => (
                    <button
                      type="button"
                      key={item.name}
                      aria-pressed={item === sheet}
                      onClick={() => setSheetIndex(index)}
                    >
                      {item.name}
                    </button>
                  ))}
                </fieldset>
                {sheet ? (
                  <>
                    <p className="workspace-preview__notice">
                      {en
                        ? `${sheet.name} · ${sheet.totalRows} rows × ${sheet.totalColumns} columns. Values only; formulas, charts and formatting are not recalculated or reproduced.`
                        : `${sheet.name} · ${sheet.totalRows} 行 × ${sheet.totalColumns} 列。仅预览单元格值，不重算公式，不还原图表和排版。`}
                    </p>
                    <DataTable
                      rows={sheet.rows}
                      startRow={sheet.startRow - 1}
                      startColumn={sheet.startColumn - 1}
                      en={en}
                    />
                  </>
                ) : null}
              </>
            ) : null}
            {document?.kind === "presentation" ? (
              <div className="workspace-preview__reading workspace-preview__slides">
                <p className="workspace-preview__notice">
                  {en
                    ? `${document.totalPages} slides · Structured text preview, not original slide layout.`
                    : `${document.totalPages} 张幻灯片 · 结构化文本预览，不还原原始幻灯片排版。`}
                </p>
                <div className="workspace-preview__pagination">
                  <button
                    type="button"
                    className="icon-button"
                    disabled={slideIndex <= 0}
                    onClick={() => setSlideIndex((index) => Math.max(0, index - 1))}
                    aria-label={en ? "Previous slide" : "上一张幻灯片"}
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <span>
                    {en
                      ? `Slide ${slide?.page ?? 0} / ${document.totalPages}`
                      : `第 ${slide?.page ?? 0} / ${document.totalPages} 张幻灯片`}
                  </span>
                  <button
                    type="button"
                    className="icon-button"
                    disabled={slideIndex >= document.slides.length - 1}
                    onClick={() =>
                      setSlideIndex((index) => Math.min(document.slides.length - 1, index + 1))
                    }
                    aria-label={en ? "Next slide" : "下一张幻灯片"}
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
                {slide ? (
                  <section className="workspace-preview__slide" key={slide.page}>
                    <small>{en ? `Slide ${slide.page}` : `第 ${slide.page} 页`}</small>
                    <h3>{slide.title || (en ? "Untitled slide" : "无标题幻灯片")}</h3>
                    {slide.paragraphs.map((paragraph, index) => (
                      <p key={index}>{paragraph}</p>
                    ))}
                  </section>
                ) : null}
              </div>
            ) : null}
            {document?.kind === "word" ? (
              <div className="workspace-preview__reading workspace-preview__word">
                <p className="workspace-preview__notice">
                  {en
                    ? "Paragraph and table preview. Page layout, embedded objects and document styling are not reproduced."
                    : "段落与表格预览，不还原页面排版、嵌入对象和文档样式。"}
                </p>
                {document.blocks.map((block, index) =>
                  block.type === "paragraph" ? (
                    <p key={index}>{block.text}</p>
                  ) : (
                    <DataTable key={index} rows={block.rows} en={en} />
                  ),
                )}
              </div>
            ) : null}
            {file.kind === "document" && !document ? (
              <pre className="workspace-preview__document-text">
                {file.content ||
                  (en
                    ? "No readable text was extracted. Open the original file in a system application."
                    : "未提取到可读文本，请使用系统应用打开原文件。")}
              </pre>
            ) : null}
            {file.kind === "unsupported" ? (
              <div className="workspace-preview__status">
                <p>
                  {en
                    ? "This format or file size is not supported by the local preview. The original file has not been changed."
                    : "此格式或文件大小不支持本地预览，原文件未被修改。"}
                </p>
                <button type="button" className="btn btn--secondary" onClick={onRetry}>
                  <RefreshCw size={15} />
                  {en ? "Retry preview" : "重试预览"}
                </button>
                <button type="button" className="btn btn--secondary" onClick={openInSystem}>
                  <ExternalLink size={15} />
                  {en ? "Open in system application" : "使用系统应用打开"}
                </button>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
