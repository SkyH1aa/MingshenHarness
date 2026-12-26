import { describe, expect, it } from "vitest";
import {
  appendStreamText,
  LIVE_PREVIEW_MARKDOWN_UNITS,
  LIVE_TEXT_CHUNK_UNITS,
  type StreamedText,
  streamedTextContent,
} from "../../../shared/streamed-text";

const content = (value: StreamedText) =>
  value.text + (value.chunks ?? []).join("") + (value.tail ?? "");

describe("complete chunked live text", () => {
  it("keeps ordinary Markdown intact and preserves every character beyond its prefix", () => {
    expect(appendStreamText("first", undefined, " second")).toEqual({ text: "first second" });
    const prefix = "x".repeat(LIVE_PREVIEW_MARKDOWN_UNITS);
    const overflow = "z".repeat(3 * LIVE_TEXT_CHUNK_UNITS + 7);
    const result = appendStreamText(prefix, undefined, overflow);
    expect(result.text).toBe(prefix);
    expect(result.chunks).toHaveLength(3);
    expect(result.chunks?.every((chunk) => chunk.length <= LIVE_TEXT_CHUNK_UNITS)).toBe(true);
    expect(result.tail).toBe("z".repeat(7));
    expect(content(result)).toBe(prefix + overflow);
  });

  it("retains split emoji at prefix and completed-block boundaries without sealing half a pair", () => {
    let state: StreamedText = { text: "" };
    const deltas = [
      "x".repeat(LIVE_PREVIEW_MARKDOWN_UNITS - 1),
      "\ud83d",
      "\ude00",
      "y".repeat(LIVE_TEXT_CHUNK_UNITS - 3),
      "\ud83d",
      "\ude00more",
    ];
    for (const delta of deltas)
      state = appendStreamText(state.text, state.chunks, delta, state.tail);
    expect(content(state)).toBe(deltas.join(""));
    expect(state.text).toHaveLength(LIVE_PREVIEW_MARKDOWN_UNITS - 1);
    expect(state.chunks?.every((chunk) => !/[\ud800-\udbff]$/.test(chunk))).toBe(true);
    expect(state.chunks?.every((chunk) => !/^[\udc00-\udfff]/.test(chunk))).toBe(true);
  });

  it("reuses completed block references while a very long unclosed code fence grows", () => {
    const prefix = `\`\`\`typescript\n${"const value = 1;\n".repeat(20_000)}`;
    let state = appendStreamText("", undefined, prefix);
    const previous = state;
    for (let index = 0; index < 1000; index++)
      state = appendStreamText(state.text, state.chunks, "x", state.tail);
    expect(state.text).toBe(previous.text);
    expect(state.chunks).toBe(previous.chunks);
    expect(previous.tail).not.toBe(state.tail);
    expect(content(state)).toBe(prefix + "x".repeat(1000));
    expect(state.text.length).toBeLessThanOrEqual(LIVE_PREVIEW_MARKDOWN_UNITS);
    expect(state.tail?.length).toBeLessThan(LIVE_TEXT_CHUNK_UNITS);
  });

  it("materializes every immutable chunk as one Markdown source for rich rendering", () => {
    let state: StreamedText = {
      text: "intro\n\n",
      chunks: ["\\[\na+b\n\\]\n\n", "## Heading\n\n"],
      tail: "final **paragraph**",
    };
    expect(streamedTextContent(state.text, state.chunks, state.tail)).toBe(
      "intro\n\n\\[\na+b\n\\]\n\n## Heading\n\nfinal **paragraph**",
    );
    const chunks = state.chunks;
    state = appendStreamText(state.text, chunks, " grows", state.tail);
    expect(state.chunks).toBe(chunks);
    expect(streamedTextContent(state.text, state.chunks, state.tail)).toBe(
      "intro\n\n\\[\na+b\n\\]\n\n## Heading\n\nfinal **paragraph** grows",
    );
  });
});
