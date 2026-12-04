import type { Token, TokensList } from "marked";

const metrics = { splits: 0, lexedCharacters: 0, stableBlockReuses: 0, fullDocumentFallbacks: 0 };

export interface MarkdownStreamBlock {
  text: string;
  /** Present only when this block can be rendered without document-wide context. */
  tokens?: TokensList;
}

export function getMarkdownStreamMetrics() {
  return { ...metrics };
}

function needsDocumentContext(token: Token): boolean {
  // Marked treats both closed and growing fences as code. Their contents cannot
  // introduce HTML, reference definitions or math into another block.
  if (token.type === "code") return false;
  const source = token.raw;
  return (
    source.includes("]:") ||
    source.includes("<") ||
    source.includes("$$") ||
    /\\{1,2}\[/.test(source) ||
    /(?:^|\n)[ \t]{0,3}\$[ \t]*(?:\n|$)/.test(source)
  );
}

/**
 * Retains closed Markdown blocks while an assistant response is being appended.
 * Definitions, HTML and display math may affect other blocks, so they use the
 * regular whole-document renderer instead. Marked remains the authority for
 * finding block boundaries, including nested lists and fenced code.
 */
export class MarkdownStreamBlocks {
  private previous = "";
  private stableLength = 0;
  private stableBlocks: MarkdownStreamBlock[] = [];
  private result: MarkdownStreamBlock[] | null = null;

  constructor(private readonly lex: (source: string) => TokensList) {}

  split(source: string): string[] {
    return this.splitWithTokens(source).map((block) => block.text);
  }

  splitWithTokens(source: string): MarkdownStreamBlock[] {
    metrics.splits += 1;
    if (source === this.previous && this.result) return this.result;
    if (!source.startsWith(this.previous)) this.reset();
    this.previous = source;

    // A later reference definition can change links in an earlier paragraph.
    // Raw HTML and display math can also span boundaries outside Marked's
    // ordinary block rules. Prefer exact rendering for these documents.
    if (source.includes("\r") || source.startsWith("\ufeff")) return this.fallback(source);

    const tail = source.slice(this.stableLength);
    metrics.lexedCharacters += tail.length;
    const tokens = this.lex(tail);
    // If token raw text doesn't reproduce the input exactly, do not guess at
    // offsets. Incomplete or unusual syntax stays on the full renderer.
    if (
      tokens.some(needsDocumentContext) ||
      tokens.map((token: Token) => token.raw).join("") !== tail
    )
      return this.fallback(source);
    metrics.stableBlockReuses += this.stableBlocks.length;

    let offset = 0;
    let blockStart = 0;
    let tokenStart = 0;
    const closed: MarkdownStreamBlock[] = [];
    const block = (text: string, start: number, end: number): MarkdownStreamBlock => ({
      text,
      tokens: Object.assign(tokens.slice(start, end), { links: tokens.links }),
    });
    tokens.forEach((token, index) => {
      offset += token.raw.length;
      if (token.type === "space" && /\n[ \t]*\n/.test(token.raw) && index < tokens.length - 1) {
        // A partial list marker can still grow into an item belonging to the
        // previous list, e.g. "1. first\n\n2." followed by a space.
        const following = tokens[index + 1]?.raw ?? "";
        if (/^(?:\d{1,9}[.)]?|[-+*])$/.test(following)) return;
        closed.push(block(tail.slice(blockStart, offset), tokenStart, index + 1));
        blockStart = offset;
        tokenStart = index + 1;
      }
    });
    if (closed.length) {
      this.stableBlocks = [...this.stableBlocks, ...closed];
      this.stableLength += blockStart;
    }
    this.result = [...this.stableBlocks, block(tail.slice(blockStart), tokenStart, tokens.length)];
    return this.result;
  }

  private fallback(source: string): MarkdownStreamBlock[] {
    metrics.fullDocumentFallbacks += 1;
    this.stableLength = 0;
    this.stableBlocks = [];
    this.result = [{ text: source }];
    return this.result;
  }

  private reset(): void {
    this.previous = "";
    this.stableLength = 0;
    this.stableBlocks = [];
    this.result = null;
  }
}
