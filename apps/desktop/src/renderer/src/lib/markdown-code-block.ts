/**
 * Cult UI Code Block material/overflow adaptation. Upstream: nolly-studio/cult-ui
 * d71b1428b811c2779d46ea41b7ef8c9f9c9991c2, MIT, Copyright (c) 2023 Jordan-Gilliam.
 * The application keeps its sanitized Markdown pipeline and existing clipboard control.
 */
function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function codeLineCount(text: string): number {
  if (!text) return 0;
  let count = text.endsWith("\n") ? 0 : 1;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) count += 1;
  }
  return count;
}

/** No per-line allocation unless the reader explicitly enables line numbers. */
export function codeLineGutter(text: string): string {
  return Array.from({ length: codeLineCount(text) }, (_, index) => String(index + 1)).join("\n");
}

/** Retains the reader's optional gutter, scanning only appended code on the hot path. */
export class IncrementalCodeGutter {
  private source = "";
  private breaks = 0;
  private rows = 0;
  private gutter = "";

  update(text: string): string {
    const appended = text.startsWith(this.source);
    // Marked appends one terminal newline even while a fence is still growing.
    const replacesTerminator =
      !appended && this.source.endsWith("\n") && text.startsWith(this.source.slice(0, -1));
    const offset = appended ? this.source.length : replacesTerminator ? this.source.length - 1 : 0;
    if (replacesTerminator) this.breaks -= 1;
    if (!appended && !replacesTerminator) {
      this.breaks = 0;
      this.rows = 0;
      this.gutter = "";
    }
    for (let index = offset; index < text.length; index += 1) {
      if (text.charCodeAt(index) === 10) this.breaks += 1;
    }
    const rows = this.breaks + (text && !text.endsWith("\n") ? 1 : 0);
    if (rows < this.rows) {
      this.rows = 0;
      this.gutter = "";
    }
    if (rows > this.rows) {
      const added: string[] = [];
      for (let row = this.rows + 1; row <= rows; row += 1) added.push(String(row));
      this.gutter += `${this.rows ? "\n" : ""}${added.join("\n")}`;
    }
    this.rows = rows;
    this.source = text;
    return this.gutter;
  }
}

export function renderMarkdownCodeBlock({ text, lang }: { text: string; lang?: string }): string {
  const language = /^\S+/.exec(lang ?? "")?.[0] ?? "";
  // Match Marked's established single terminal newline, including empty fences.
  const code = `${text.replace(/\n$/, "")}\n`;
  const label = escapeHtml(language || "text");
  const languageClass = language ? ` class="language-${escapeHtml(language)}"` : "";
  return `<div class="markdown-code-block markdown-code-block--cult" data-line-numbers="false"><div class="markdown-code-toolbar"><span class="markdown-code-language" title="${label}">${label}</span><span class="markdown-code-copy-slot"></span></div><pre tabindex="0" aria-label="${label}"><span class="markdown-code-gutter" aria-hidden="true"></span><code${languageClass}>${escapeHtml(code)}</code></pre></div>\n`;
}
