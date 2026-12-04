import type { TokensList } from "marked";

/** Reuse Marked's streamed tokens without interpreting Markdown a second time. */
export function plainMarkdownParagraph(source: string, tokens?: TokensList): string | null {
  // Entities are decoded by HTML parsing, while NUL is replaced. Neither can be
  // copied verbatim into a React text node without changing the existing output.
  if (!source || /[&\r\n]/.test(source) || source.includes("\0") || tokens?.length !== 1)
    return null;
  const paragraph = tokens[0];
  if (
    paragraph?.type !== "paragraph" ||
    paragraph.raw !== source ||
    paragraph.text !== source ||
    paragraph.tokens?.length !== 1
  )
    return null;
  const child = paragraph.tokens[0];
  return child?.type === "text" &&
    child.raw === source &&
    child.text === source &&
    child.escaped === false &&
    !child.tokens
    ? source
    : null;
}
