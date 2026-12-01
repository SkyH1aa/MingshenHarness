export const MAX_SELECTION_CHARS = 12_000;
export const MAX_SELECTION_MARKDOWN_CHARS = 20_000;

function escapeText(text: string): string {
  return text.replaceAll("\u0000", "").replace(/([\\`*_[\]])/g, "\\$1");
}

function wrapInline(value: string, before: string, after = before): string {
  const match = /^(\s*)([\s\S]*?\S)(\s*)$/.exec(value);
  return match ? `${match[1]}${before}${match[2]}${after}${match[3]}` : value;
}

function inlineCode(value: string): string {
  if (!value) return "";
  const longest = Math.max(0, ...[...value.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  const padded = /^`|`$|^ | $/.test(value) ? ` ${value} ` : value;
  return `${fence}${padded}${fence}`;
}

function fencedCode(value: string, language: string): string {
  const longest = Math.max(2, ...[...value.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  return `\n\n${fence}${language.replace(/[^\w+-]/g, "")}\n${value.replace(/\n$/, "")}\n${fence}\n\n`;
}

function elementAttribute(node: Node, name: string): string {
  return (node as Element).getAttribute(name) ?? "";
}

/** Convert the cloned, already-sanitized rendered selection without its action controls. */
export function selectionFragmentToMarkdown(fragment: Node): string {
  const codeBlocks: string[] = [];
  const walk = (node: Node, inPre = false): string => {
    if (node.nodeType === 3)
      return inPre ? (node.nodeValue ?? "") : escapeText(node.nodeValue ?? "");
    if (node.nodeType !== 1 && node.nodeType !== 11) return "";
    if (node.nodeType === 11) return Array.from(node.childNodes, (child) => walk(child)).join("");
    const element = node as Element;
    const tag = element.tagName.toLowerCase();
    const classes = elementAttribute(node, "class").split(/\s+/);
    if (
      ["button", "input", "textarea", "select", "script", "style", "svg"].includes(tag) ||
      classes.includes("markdown-code-toolbar") ||
      classes.includes("markdown-code-copy-slot") ||
      elementAttribute(node, "aria-hidden") === "true"
    )
      return "";
    if (tag === "br") return "\n";
    if (tag === "img") return escapeText(elementAttribute(node, "alt"));
    if (tag === "pre") {
      const code = Array.from(element.childNodes).find(
        (child) => child.nodeType === 1 && (child as Element).tagName.toLowerCase() === "code",
      );
      const language = /(?:^|\s)language-([^\s]+)/.exec(
        code ? elementAttribute(code, "class") : "",
      )?.[1];
      const value = Array.from(element.childNodes, (child) => walk(child, true)).join("");
      const marker = `\u0000MSH_CODE_${codeBlocks.length}\u0000`;
      codeBlocks.push(fencedCode(value, language ?? "").trim());
      return `\n\n${marker}\n\n`;
    }
    if (tag === "ul" || tag === "ol") {
      const start = Number.parseInt(elementAttribute(node, "start"), 10);
      let index = Number.isFinite(start) ? start : 1;
      const items = Array.from(element.childNodes)
        .filter(
          (child) => child.nodeType === 1 && (child as Element).tagName.toLowerCase() === "li",
        )
        .map((item) => {
          const explicit = Number.parseInt(elementAttribute(item, "value"), 10);
          if (Number.isFinite(explicit)) index = explicit;
          const prefix = tag === "ol" ? `${index++}. ` : "- ";
          return `${prefix}${walk(item).trim().replace(/\n/g, "\n  ")}`;
        });
      return `\n\n${items.join("\n")}\n\n`;
    }
    if (tag === "table") {
      const rows: Element[] = [];
      const collectRows = (parent: Node) => {
        for (const child of Array.from(parent.childNodes)) {
          if (child.nodeType !== 1) continue;
          const childTag = (child as Element).tagName.toLowerCase();
          if (childTag === "tr") rows.push(child as Element);
          else if (["thead", "tbody", "tfoot"].includes(childTag)) collectRows(child);
        }
      };
      collectRows(element);
      const cells = rows
        .map((row) =>
          Array.from(row.childNodes)
            .filter(
              (child) =>
                child.nodeType === 1 &&
                ["th", "td"].includes((child as Element).tagName.toLowerCase()),
            )
            .map((cell) => walk(cell).trim().replace(/\|/g, "\\|").replace(/\n+/g, " ")),
        )
        .filter((row) => row.length > 0);
      if (!cells.length) return "";
      const columns = Math.max(...cells.map((row) => row.length));
      const formatRow = (row: string[]) =>
        `| ${Array.from({ length: columns }, (_, index) => row[index] ?? "").join(" | ")} |`;
      return `\n\n${formatRow(cells[0] ?? [])}\n${formatRow(Array.from({ length: columns }, () => "---"))}\n${cells.slice(1).map(formatRow).join("\n")}\n\n`;
    }
    const children = Array.from(element.childNodes, (child) => walk(child, inPre)).join("");
    if (inPre) return children;
    if (tag === "code") return inlineCode(element.textContent ?? "");
    if (tag === "strong" || tag === "b") return wrapInline(children, "**");
    if (tag === "em" || tag === "i") return wrapInline(children, "*");
    if (tag === "del" || tag === "s") return wrapInline(children, "~~");
    if (tag === "a") {
      const href = elementAttribute(node, "href");
      if (!/^https?:\/\//i.test(href) || !children.trim()) return children;
      return wrapInline(children, "[", `](<${href.replace(/</g, "%3C").replace(/>/g, "%3E")}>)`);
    }
    if (/^h[1-6]$/.test(tag)) return `\n\n${"#".repeat(Number(tag[1]))} ${children.trim()}\n\n`;
    if (tag === "blockquote")
      return `\n\n${children
        .trim()
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")}\n\n`;
    if (tag === "li") return children;
    if (tag === "p" || tag === "tr") return `\n\n${children.trim()}\n\n`;
    if (tag === "td" || tag === "th") return children.trim();
    if (tag === "hr") return "\n\n---\n\n";
    return children;
  };
  let result = walk(fragment)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  for (const [index, value] of codeBlocks.entries())
    result = result.replaceAll(`\u0000MSH_CODE_${index}\u0000`, value);
  return result;
}

/** Retain semantic ancestors that Range.cloneContents omits for a partial selection. */
export function cloneSelectionContent(range: Range, boundary: Element): DocumentFragment {
  let contents = range.cloneContents();
  let ancestor: Node | null = range.commonAncestorContainer;
  if (ancestor.nodeType !== 1) ancestor = ancestor.parentNode;
  const semantic = new Set([
    "a",
    "b",
    "strong",
    "em",
    "i",
    "s",
    "del",
    "code",
    "pre",
    "p",
    "blockquote",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "li",
    "ul",
    "ol",
    "table",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "th",
    "td",
  ]);
  while (ancestor && ancestor !== boundary) {
    if (ancestor.nodeType === 1 && semantic.has((ancestor as Element).tagName.toLowerCase())) {
      const wrapper = ancestor.cloneNode(false) as Element;
      if (wrapper.tagName.toLowerCase() === "ol") {
        let selected: Node | null = range.startContainer;
        while (selected?.parentNode && selected.parentNode !== ancestor)
          selected = selected.parentNode;
        if (selected?.parentNode === ancestor) {
          const declared = Number.parseInt(elementAttribute(ancestor, "start"), 10);
          let index = Number.isFinite(declared) ? declared : 1;
          for (const child of Array.from(ancestor.childNodes)) {
            if (child.nodeType !== 1 || (child as Element).tagName.toLowerCase() !== "li") continue;
            const explicit = Number.parseInt(elementAttribute(child, "value"), 10);
            if (Number.isFinite(explicit)) index = explicit;
            if (child === selected) break;
            index += 1;
          }
          wrapper.setAttribute("start", String(index));
        }
      }
      wrapper.appendChild(contents);
      contents = boundary.ownerDocument.createDocumentFragment();
      contents.appendChild(wrapper);
    }
    ancestor = ancestor.parentNode;
  }
  return contents;
}

export function quoteSelection(markdown: string): string {
  return markdown
    .trim()
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

export function selectionToolbarPosition(
  rect: Pick<DOMRect, "left" | "right" | "top" | "bottom">,
  viewport: { width: number; height: number },
): { left: number; top: number } {
  const width = Math.min(340, Math.max(0, viewport.width - 16));
  return {
    left: Math.max(
      8,
      Math.min((rect.left + rect.right) / 2 - width / 2, viewport.width - width - 8),
    ),
    top: Math.max(
      8,
      Math.min(rect.top > 58 ? rect.top - 48 : rect.bottom + 8, viewport.height - 48),
    ),
  };
}
