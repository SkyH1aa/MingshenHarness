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
  // introduce HTML or reference definitions into another block.
  if (token.type === "code" || token.type === "blockMath") return false;
  if (token.type === "html") return true;
  return hasDocumentContextSource(token.raw);
}

function hasDocumentContextSource(source: string): boolean {
  return (
    /(?:^|\n)[ \t]{0,3}\[[^\]\n]+\]:[^\n]*(?:\n|$)/.test(source) ||
    /(?:^|\n)[ \t]{0,3}(?:<!--|<\/?[A-Za-z][A-Za-z0-9-]*(?:\s|\/?>|$))/.test(source)
  );
}

/**
 * An incomplete display formula is a plain paragraph until its closing
 * delimiter arrives. Keep that paragraph mutable so a blank line inside the
 * formula cannot seal it as ordinary text.
 */
function beginsUnclosedBlockMath(token: Token): boolean {
  if (token.type === "blockMath" || token.type === "code") return false;
  return /(?:^|\n)[ \t]{0,3}(?:\$\$|\\{1,2}\[|\$[ \t]*(?:\r?\n|$))/.test(token.raw);
}

/**
 * Retains closed Markdown blocks while an assistant response is being appended.
 * Definitions and HTML may affect other blocks, so they use the regular
 * whole-document renderer instead. Display math is isolated as its own block:
 * KaTeX output depends only on the closed formula token, so long formula-heavy
 * responses can keep their already-rendered prefix instead of reparsing the
 * whole answer on every streaming frame. Marked remains the authority for
 * finding block boundaries, including nested lists and fenced code.
 */
export class MarkdownStreamBlocks {
  private previous = "";
  private previousTail = "";
  private stableLength = 0;
  private stableBlocks: MarkdownStreamBlock[] = [];
  private result: MarkdownStreamBlock[] | null = null;

  constructor(private readonly lex: (source: string) => TokensList) {}

  split(source: string): string[] {
    return this.splitWithTokens(source).map((block) => block.text);
  }

  splitWithTokens(prefix: string, growingTail = ""): MarkdownStreamBlock[] {
    metrics.splits += 1;
    // The completed transport chunks are immutable. Compare only the small
    // growing part between chunk rotations, even for a multi-megabyte reply.
    if (prefix === this.previous) {
      if (growingTail === this.previousTail && this.result) return this.result;
      if (!growingTail.startsWith(this.previousTail)) this.reset();
    } else if (!(prefix + growingTail).startsWith(this.previous + this.previousTail)) {
      this.reset();
    }
    this.previous = prefix;
    this.previousTail = growingTail;

    // A later reference definition can change links in an earlier paragraph.
    // HTML can also span boundaries outside Marked's ordinary block rules.
    // Prefer exact rendering for these documents.
    const tail =
      this.stableLength < prefix.length
        ? prefix.slice(this.stableLength) + growingTail
        : growingTail.slice(this.stableLength - prefix.length);
    if (tail.includes("\r") || (!this.stableLength && tail.startsWith("\ufeff")))
      return this.fallback(prefix + growingTail);
    metrics.lexedCharacters += tail.length;
    const tokens = this.lex(tail);
    if (Object.keys(tokens.links).length || tokens.some(needsDocumentContext))
      return this.fallback(prefix + growingTail);
    metrics.stableBlockReuses += this.stableBlocks.length;
    // Marked can rewrite an incomplete `$$` or list marker. Its tokens are
    // valid, but their lengths cannot safely establish a new source offset.
    if (tokens.map((token) => token.raw).join("") !== tail) {
      if (hasDocumentContextSource(tail)) return this.fallback(prefix + growingTail);
      this.result = [...this.stableBlocks, { text: tail, tokens }];
      return this.result;
    }
    const unclosedMath = tokens.findIndex(beginsUnclosedBlockMath);
    const sealUntil = unclosedMath === -1 ? tokens.length : unclosedMath;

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
      if (index >= sealUntil || index === tokens.length - 1) return;
      if (token.type === "blockMath") {
        // A delimiter at end-of-input can be invalidated by another character
        // on the same line. Wait for the next token before sealing it.
        closed.push(block(tail.slice(blockStart, offset), tokenStart, index + 1));
        blockStart = offset;
        tokenStart = index + 1;
        return;
      }
      if (token.type === "space" && /\n[ \t]*\n/.test(token.raw)) {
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
    this.previousTail = "";
    this.stableLength = 0;
    this.stableBlocks = [];
    this.result = null;
  }
}
