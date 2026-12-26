import DOMPurify from "dompurify";
import { Marked, type TokenizerAndRendererExtension, type TokensList } from "marked";
import {
  memo,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { LIVE_PREVIEW_MARKDOWN_UNITS } from "../../../shared/streamed-text";
import { tr } from "../i18n/index";
import { IncrementalCodeGutter, renderMarkdownCodeBlock } from "../lib/markdown-code-block";
import { plainMarkdownParagraph } from "../lib/markdown-plain-text";
import { MarkdownRenderCache } from "../lib/markdown-render-cache";
import {
  getMarkdownStreamMetrics,
  type MarkdownStreamBlock,
  MarkdownStreamBlocks,
} from "../lib/markdown-stream";
import { blockMath, inlineMath } from "../lib/math-markdown";
import { MarkdownCodeTools } from "./MarkdownCodeTools";
import { useLocalLinkPreview } from "./SafeLinkPreview";
import "./MarkdownLite.css";

interface MarkdownLiteProps {
  text: string;
  workspacePath?: string | null;
  onOpenError?: (message: string) => void;
  onOpenFile?: (path: string) => void;
  documentNavigation?: boolean;
  allowLocalFiles?: boolean;
  /** Enables bounded incremental rendering for an actively streaming message. */
  streaming?: boolean;
  streamingTail?: string | undefined;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const localFilePath: TokenizerAndRendererExtension = {
  name: "localFilePath",
  level: "inline",
  start(source) {
    const match = /(?:[A-Za-z]:[\\/]|\\\\[^\\/\s]+[\\/]|file:\/\/\/)/.exec(source);
    return match?.index;
  },
  tokenizer(source) {
    const quoted = /^(["'])((?:[A-Za-z]:[\\/]|\\\\[^\\/\s]+[\\/]|file:\/\/\/)[^"'\r\n]+)\1/.exec(
      source,
    );
    const rawPath =
      quoted?.[2] ??
      /^((?:[A-Za-z]:[\\/]|\\\\[^\\/\s]+[\\/]|file:\/\/\/)[^\r\n<>"|?*`]+?)(?=[\s，。；;、）)\]}>]|$)/.exec(
        source,
      )?.[1];
    if (!rawPath) {
      return undefined;
    }
    return {
      type: "localFilePath",
      raw: quoted?.[0] ?? rawPath,
      text: rawPath.replace(/[.,，。；;]+$/, ""),
    };
  },
  renderer(token) {
    const path = String(token.text ?? "");
    return `<a class="file-link" href="#" data-mingshen-file="${escapeHtml(
      path,
    )}"><code>${escapeHtml(path)}</code></a>`;
  },
};

const markdown = new Marked({ gfm: true, breaks: true });
const renderCache = new MarkdownRenderCache();
if (typeof window !== "undefined") {
  Object.defineProperty(window, "__mingshenMarkdownMetrics", {
    configurable: true,
    get: () => ({ render: renderCache.snapshot(), stream: getMarkdownStreamMetrics() }),
  });
}
const noCodeTargets: { element: HTMLElement; text: string }[] = [];
markdown.use({
  extensions: [blockMath, inlineMath, localFilePath],
  renderer: {
    code: renderMarkdownCodeBlock,
    codespan({ text }) {
      if (
        /^(?:[A-Za-z]:[\\/]|\\\\|file:\/\/\/)/.test(text) ||
        /^(?:[\w .@-]+[\\/])*[\w .@-]+\.[A-Za-z0-9]{1,16}$/.test(text)
      ) {
        return `<a class="file-link" href="#" data-mingshen-file="${escapeHtml(
          text,
        )}"><code>${escapeHtml(text)}</code></a>`;
      }
      return `<code>${escapeHtml(text)}</code>`;
    },
  },
});

function filePathFromHref(href: string): string | null {
  if (/^(?:[A-Za-z]:[\\/]|\\\\|file:\/\/\/)/.test(href)) {
    return href.replace(/^file:\/\/\//i, "");
  }
  if (
    href &&
    !/^[a-z][a-z\d+.-]*:|^#|^\/\//i.test(href) &&
    /[\\/]|\.[a-z\d]{1,16}(?:[?#]|$)/i.test(href)
  ) {
    try {
      return decodeURIComponent(href.split(/[?#]/)[0] ?? href);
    } catch {
      return href;
    }
  }
  return null;
}

const MarkdownBlock = memo(function MarkdownBlock({
  text,
  tokens,
  documentNavigation,
}: {
  text: string;
  tokens?: TokensList;
  documentNavigation: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [codeTargets, setCodeTargets] = useState(noCodeTargets);
  const [numberedBlocks, setNumberedBlocks] = useState<ReadonlySet<number>>(() => new Set());
  const gutters = useRef(new Map<number, IncrementalCodeGutter>());
  const plainText = useMemo(
    () => (documentNavigation ? null : plainMarkdownParagraph(text, tokens)),
    [text, tokens, documentNavigation],
  );
  const html = useMemo(
    () =>
      plainText !== null
        ? null
        : renderCache.render(text, documentNavigation ? "document" : "message", () => {
            const generated = tokens
              ? markdown.parser(tokens)
              : markdown.parse(text, { async: false });
            const clean = DOMPurify.sanitize(generated, {
              USE_PROFILES: { html: true },
              ADD_ATTR: ["data-mingshen-file"],
            });
            if ((!documentNavigation && !clean.includes("<pre")) || typeof document === "undefined")
              return clean;
            const template = document.createElement("template");
            template.innerHTML = clean;
            // Keep tools on already-sanitized raw HTML <pre><code>, as before. Fenced
            // code already has its escaped, cached shell and must not be wrapped twice.
            for (const pre of template.content.querySelectorAll("pre")) {
              if (pre.parentElement?.classList.contains("markdown-code-block")) continue;
              const code = pre.querySelector(":scope > code");
              if (!code) continue;
              const block = document.createElement("div");
              block.className = "markdown-code-block markdown-code-block--cult";
              block.dataset.lineNumbers = "false";
              const toolbar = document.createElement("div");
              toolbar.className = "markdown-code-toolbar";
              const language = document.createElement("span");
              language.className = "markdown-code-language";
              language.textContent =
                /(?:^|\s)language-([^\s]+)/.exec(code.className)?.[1] || "text";
              language.title = language.textContent;
              const slot = document.createElement("span");
              slot.className = "markdown-code-copy-slot";
              const gutter = document.createElement("span");
              gutter.className = "markdown-code-gutter";
              gutter.setAttribute("aria-hidden", "true");
              pre.prepend(gutter);
              pre.tabIndex = 0;
              pre.setAttribute("aria-label", language.textContent);
              toolbar.append(language, slot);
              pre.replaceWith(block);
              block.append(toolbar, pre);
            }
            const used = new Map<string, number>();
            for (const heading of documentNavigation
              ? template.content.querySelectorAll("h1,h2,h3,h4,h5,h6")
              : []) {
              const base = (heading.textContent || "section")
                .trim()
                .toLowerCase()
                .replace(/[^\p{L}\p{N}\s_-]/gu, "")
                .replace(/\s/g, "-");
              const count = used.get(base) || 0;
              used.set(base, count + 1);
              heading.id = count ? `${base}-${count}` : base;
            }
            return template.innerHTML;
          }),
    [text, tokens, documentNavigation, plainText],
  );

  useLayoutEffect(() => {
    if (html === null || !html.includes("markdown-code-copy-slot")) {
      setCodeTargets(noCodeTargets);
      return;
    }
    setCodeTargets(
      Array.from(
        containerRef.current?.querySelectorAll<HTMLElement>(".markdown-code-copy-slot") ?? [],
      ).map((element) => ({
        element,
        text: element.parentElement?.nextElementSibling?.querySelector("code")?.textContent ?? "",
      })),
    );
  }, [html]);

  useLayoutEffect(() => {
    for (const [index, { element, text: code }] of codeTargets.entries()) {
      const block = element.closest<HTMLElement>(".markdown-code-block");
      const gutter = block?.querySelector<HTMLElement>(".markdown-code-gutter");
      const shown = numberedBlocks.has(index);
      if (block) block.dataset.lineNumbers = String(shown);
      if (gutter && shown) {
        let cached = gutters.current.get(index);
        if (!cached) {
          cached = new IncrementalCodeGutter();
          gutters.current.set(index, cached);
        }
        gutter.textContent = cached.update(code);
      } else if (gutter) gutter.textContent = "";
    }
    for (const index of gutters.current.keys()) {
      if (!numberedBlocks.has(index) || index >= codeTargets.length) gutters.current.delete(index);
    }
  }, [codeTargets, numberedBlocks]);

  return (
    <>
      {plainText !== null ? (
        <div ref={containerRef} className="markdown-stream-block">
          <p>{plainText}</p>
          {"\n"}
        </div>
      ) : (
        <div
          ref={containerRef}
          className="markdown-stream-block"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: Marked output is sanitized by DOMPurify.
          dangerouslySetInnerHTML={{ __html: html ?? "" }}
        />
      )}
      {codeTargets.map(({ element, text: code }, index) =>
        createPortal(
          <MarkdownCodeTools
            text={code}
            lineNumbers={numberedBlocks.has(index)}
            onToggleLineNumbers={() =>
              setNumberedBlocks((previous) => {
                const next = new Set(previous);
                if (next.has(index)) next.delete(index);
                else next.add(index);
                return next;
              })
            }
          />,
          element,
          String(index),
        ),
      )}
    </>
  );
});

const batchSize = 16;

// A saved answer remounts in the virtual history. Give the visible sections
// priority and spread the remaining KaTeX and code toolbar mounts across frames.
const pendingBatches = new Set<() => void>();
let pendingFrame: number | undefined;
function scheduleBatch() {
  if (!pendingBatches.size || pendingFrame !== undefined) return;
  pendingFrame = requestAnimationFrame(() => {
    pendingFrame = undefined;
    pendingBatches.values().next().value?.();
    scheduleBatch();
  });
}

// Keep a completed batch mounted while new tokens change the last block. The
// lexer reuses a block only if every block before it is also unchanged.
const MarkdownBatch = memo(
  function MarkdownBatch({ blocks, eager }: { blocks: MarkdownStreamBlock[]; eager: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    const [ready, setReady] = useState(eager || typeof window === "undefined");
    useEffect(() => {
      if (ready || eager || !ref.current) return;
      const reveal = () => {
        pendingBatches.delete(reveal);
        setReady(true);
      };
      const observer = new IntersectionObserver(
        ([entry]) => {
          if (entry?.isIntersecting) reveal();
        },
        { rootMargin: "600px 0px" },
      );
      observer.observe(ref.current);
      pendingBatches.add(reveal);
      scheduleBatch();
      return () => {
        observer.disconnect();
        pendingBatches.delete(reveal);
      };
    }, [ready, eager]);
    if (!ready && !eager)
      return <div ref={ref} className="markdown-stream-batch" aria-busy="true" />;
    return (
      <div className="markdown-stream-batch">
        {blocks.map((block, index) => (
          <MarkdownBlock
            // biome-ignore lint/suspicious/noArrayIndexKey: Stable blocks retain their position.
            key={index}
            {...block}
            documentNavigation={false}
          />
        ))}
      </div>
    );
  },
  (previous, next) =>
    previous.eager === next.eager && previous.blocks.at(-1) === next.blocks.at(-1),
);

export function MarkdownLite({
  text,
  streamingTail = "",
  workspacePath,
  onOpenError,
  onOpenFile,
  documentNavigation = false,
  allowLocalFiles = true,
  streaming = false,
}: MarkdownLiteProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const linkPreview = useLocalLinkPreview(containerRef);
  const streamBlocks = useRef(new MarkdownStreamBlocks((source) => markdown.lexer(source)));
  // Keep the transport/scroll loop responsive while a formula-heavy tail is
  // parsed and rendered. The text and its growing tail must be deferred as one
  // value so a chunk rotation can never expose a newer tail without its prefix.
  const source = useMemo(() => ({ text, tail: streamingTail }), [text, streamingTail]);
  const deferred = useDeferredValue(source);
  const visible = streaming && !documentNavigation ? deferred : source;
  // Navigation assigns document-wide heading IDs and therefore needs the full document.
  const content = useMemo(() => {
    const blocks =
      !documentNavigation && (streaming || visible.text.length >= LIVE_PREVIEW_MARKDOWN_UNITS)
        ? streamBlocks.current.splitWithTokens(visible.text, visible.tail)
        : [{ text: visible.text + visible.tail }];
    if (blocks.length <= batchSize) {
      return blocks.map((block, index) => (
        <MarkdownBlock
          // biome-ignore lint/suspicious/noArrayIndexKey: Stable prefix blocks retain their position.
          key={index}
          {...block}
          documentNavigation={documentNavigation}
        />
      ));
    }
    const batches = [];
    for (let offset = 0; offset < blocks.length; offset += batchSize) {
      batches.push(
        <MarkdownBatch
          key={offset}
          eager={streaming || offset === 0 || offset + batchSize >= blocks.length}
          blocks={blocks.slice(offset, offset + batchSize)}
        />,
      );
    }
    return batches;
  }, [visible, streaming, documentNavigation]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    const openTarget = (event: MouseEvent) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>("a");
      if (!target) {
        return;
      }
      const href = target.getAttribute("href") ?? "";
      if (documentNavigation && href.startsWith("#")) {
        event.preventDefault();
        let anchor = href.slice(1);
        try {
          anchor = decodeURIComponent(anchor);
        } catch {
          return;
        }
        [...container.querySelectorAll<HTMLElement>("[id]")]
          .find((element) => element.id === anchor)
          ?.scrollIntoView({ block: "start" });
        return;
      }
      const filePath = target.dataset.mingshenFile || filePathFromHref(href);
      if (filePath) {
        event.preventDefault();
        if (!allowLocalFiles) {
          onOpenError?.(tr("当前模式不支持打开本地文件。"));
          return;
        }
        if (onOpenFile) {
          onOpenFile(filePath);
          return;
        }
        void window.mingshen.openLocalPath(filePath, workspacePath).catch((error) => {
          onOpenError?.(error instanceof Error ? error.message : String(error));
        });
        return;
      }
      if (/^https?:\/\//i.test(href)) {
        event.preventDefault();
        void window.mingshen.openExternalUrl(href).catch((error) => {
          onOpenError?.(error instanceof Error ? error.message : String(error));
        });
      }
    };
    container.addEventListener("click", openTarget);
    return () => container.removeEventListener("click", openTarget);
  }, [allowLocalFiles, onOpenError, onOpenFile, workspacePath, documentNavigation]);

  return (
    <div ref={containerRef} className="rich-text markdown-body">
      {content}
      {linkPreview}
    </div>
  );
}
