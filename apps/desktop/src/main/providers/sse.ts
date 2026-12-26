import { readResponseChunks } from "./response-reader";

export interface ParsedSseEvent {
  event: string | null;
  data: string;
}

const DEFAULT_MAX_SSE_EVENT_CHARS = 16 * 1024 * 1024;

export interface ParseServerSentEventsOptions {
  signal?: AbortSignal;
  /** Upper bound for one SSE line and the accumulated data of one event. */
  maxEventChars?: number;
}

function dispatchEvent(event: string | null, dataLines: string[]): ParsedSseEvent | null {
  if (dataLines.length === 0) {
    return null;
  }

  return {
    event,
    data: dataLines.join("\n"),
  };
}

export async function* parseServerSentEvents(
  body: ReadableStream<Uint8Array>,
  options: ParseServerSentEventsOptions = {},
): AsyncGenerator<ParsedSseEvent> {
  const maxEventChars =
    typeof options.maxEventChars === "number" &&
    Number.isFinite(options.maxEventChars) &&
    options.maxEventChars > 0
      ? Math.floor(options.maxEventChars)
      : DEFAULT_MAX_SSE_EVENT_CHARS;
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent: string | null = null;
  let dataLines: string[] = [];
  let eventChars = 0;

  const consumeLine = (rawLine: string): ParsedSseEvent | null => {
    if (rawLine.length > maxEventChars) {
      throw new Error("模型流事件超过安全上限，已中止读取。");
    }
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;

    if (!line) {
      const event = dispatchEvent(currentEvent, dataLines);
      currentEvent = null;
      dataLines = [];
      eventChars = 0;
      return event;
    }

    if (line.startsWith(":")) {
      return null;
    }

    const separator = line.indexOf(":");
    const field = separator === -1 ? line : line.slice(0, separator);
    let value = separator === -1 ? "" : line.slice(separator + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }

    if (field === "event") {
      currentEvent = value;
    } else if (field === "data") {
      // Include field framing so empty data lines cannot grow an oversized array.
      eventChars += rawLine.length + 1;
      if (eventChars > maxEventChars) {
        throw new Error("模型流事件超过安全上限，已中止读取。");
      }
      dataLines.push(value);
    }

    return null;
  };

  for await (const value of readResponseChunks(body, options.signal)) {
    // Only scan newly arrived bytes. A long split line otherwise rescans the
    // entire accumulated prefix every time the server sends a small chunk.
    const chunk = decoder.decode(value, { stream: true });
    let start = 0;
    for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
      const event = consumeLine(buffer + chunk.slice(start, end));
      buffer = "";
      start = end + 1;
      if (event) {
        yield event;
        options.signal?.throwIfAborted();
      }
    }
    buffer += chunk.slice(start);
    if (buffer.length > maxEventChars) throw new Error("模型流事件超过安全上限，已中止读取。");
  }
  buffer += decoder.decode();
  if (buffer) {
    const event = consumeLine(buffer);
    if (event) yield event;
  }
  const finalEvent = dispatchEvent(currentEvent, dataLines);
  if (finalEvent) yield finalEvent;
}
