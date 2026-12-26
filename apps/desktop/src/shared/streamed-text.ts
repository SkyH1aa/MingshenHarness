export const LIVE_PREVIEW_MARKDOWN_UNITS = 32 * 1024;
export const LIVE_TEXT_CHUNK_UNITS = 16 * 1024;

export interface StreamedText {
  /** The original, bounded Markdown prefix stays mounted after overflow. */
  text: string;
  /** Complete immutable overflow blocks; undefined until the prefix is full. */
  chunks?: readonly string[];
  /** Only this bounded overflow block changes between completed chunks. */
  tail?: string;
}

const joinedPrefixes = new WeakMap<readonly string[], { text: string; value: string }>();

function boundary(source: string, end: number): number {
  const previous = source.charCodeAt(end - 1);
  // Keep a trailing high surrogate with the next delta rather than sealing it.
  return previous >= 0xd800 && previous <= 0xdbff ? end - 1 : end;
}

/**
 * Materializes the complete response without repeatedly joining immutable
 * overflow chunks. Chunks keep their identity until another block is sealed,
 * while only the bounded tail changes between streaming frames.
 */
export function streamedTextContent(text: string, chunks?: readonly string[], tail = ""): string {
  if (!chunks) return tail ? text + tail : text;
  let cached = joinedPrefixes.get(chunks);
  if (!cached || cached.text !== text) {
    cached = { text, value: `${text}${chunks.join("")}` };
    joinedPrefixes.set(chunks, cached);
  }
  return tail ? cached.value + tail : cached.value;
}

/** Retains the whole active response without joining its completed blocks. */
export function appendStreamText(
  text: string,
  chunks: readonly string[] | undefined,
  delta: string,
  tail = "",
): StreamedText {
  if (!delta) return { text, ...(chunks ? { chunks, tail } : {}) };
  let overflow: string;
  if (!chunks) {
    const available = Math.max(0, LIVE_PREVIEW_MARKDOWN_UNITS - text.length);
    if (
      delta.length < available ||
      (delta.length === available && boundary(delta, delta.length) === delta.length)
    )
      return { text: text + delta };
    const prefixEnd = boundary(delta, Math.min(available, delta.length));
    text += delta.slice(0, prefixEnd);
    overflow = delta.slice(prefixEnd);
    chunks = [];
  } else {
    overflow = tail + delta;
  }
  let offset = 0;
  const completed: string[] = [];
  while (overflow.length - offset >= LIVE_TEXT_CHUNK_UNITS) {
    const end = boundary(overflow, offset + LIVE_TEXT_CHUNK_UNITS);
    completed.push(overflow.slice(offset, end));
    offset = end;
  }
  return {
    text,
    chunks: completed.length ? [...chunks, ...completed] : chunks,
    tail: overflow.slice(offset),
  };
}
