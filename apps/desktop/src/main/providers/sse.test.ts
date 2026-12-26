import { describe, expect, it } from "vitest";
import { parseServerSentEvents } from "./sse";

function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe("parseServerSentEvents", () => {
  it("cancels the source when its consumer stops before the server closes", async () => {
    let canceled = false;
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: first\n\n"));
      },
      cancel() {
        canceled = true;
      },
    });
    for await (const _event of parseServerSentEvents(source)) break;
    expect(canceled).toBe(true);
  });
  it("handles chunk boundaries, CRLF and multiline data", async () => {
    const events = [];
    for await (const event of parseServerSentEvents(
      streamFromChunks(["event: message\r\nda", "ta: one\r\n\r\n", "data: two\ndata: three\n\n"]),
    )) {
      events.push(event);
    }

    expect(events).toEqual([
      { event: "message", data: "one" },
      { event: null, data: "two\nthree" },
    ]);
  });

  it("ignores comments and dispatches a final unterminated event", async () => {
    const events = [];
    for await (const event of parseServerSentEvents(
      streamFromChunks([": heartbeat\n", 'data: {"ok":true}']),
    )) {
      events.push(event);
    }

    expect(events).toEqual([{ event: null, data: '{"ok":true}' }]);
  });

  it("aborts and cancels an oversized unterminated line instead of buffering it", async () => {
    let canceled = false;
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${"x".repeat(256)}`));
      },
      cancel() {
        canceled = true;
      },
    });
    const events: unknown[] = [];
    await expect(
      (async () => {
        for await (const event of parseServerSentEvents(source, { maxEventChars: 64 })) {
          events.push(event);
        }
      })(),
    ).rejects.toThrow("安全上限");
    expect(events).toEqual([]);
    expect(canceled).toBe(true);
  });

  it("aborts an event whose accumulated data lines exceed the safety limit", async () => {
    let canceled = false;
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode("data: 12345678\ndata: 12345678\ndata: 12345678\n"),
        );
      },
      cancel() {
        canceled = true;
      },
    });
    await expect(
      (async () => {
        for await (const _event of parseServerSentEvents(source, { maxEventChars: 20 })) {
          throw new Error("unexpected event");
        }
      })(),
    ).rejects.toThrow("安全上限");
    expect(canceled).toBe(true);
  });
});
