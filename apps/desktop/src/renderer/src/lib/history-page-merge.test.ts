import { describe, expect, it } from "vitest";
import type { SessionMessage } from "../../../shared/domain";
import type { SessionMessagePage } from "../../../shared/session-catalog";
import {
  appendHistoryEvent,
  HISTORY_WINDOW_LIMIT,
  mergeHistoryPage,
  mergeHistoryReceipt,
} from "./history-page-merge";

function page(first: number, last: number, text = "x"): SessionMessagePage {
  return {
    messages: Array.from({ length: last - first + 1 }, (_, index) => {
      const seq = first + index;
      return {
        id: String(seq),
        sessionId: "s",
        seq,
        role: "user" as const,
        parts: [{ type: "text" as const, text }],
        createdAt: "",
      };
    }),
    firstSeq: first,
    lastSeq: last,
    hasEarlier: true,
    hasLater: true,
    total: 1000,
    truncatedMessageIds: [],
  };
}

describe("history page merge", () => {
  it("keeps newer commits on a delayed latest-page receipt while respecting explicit anchor jumps", () => {
    const current = { ...page(3, 10), hasLater: false };
    const late = { ...page(1, 8), hasLater: false };
    const merged = mergeHistoryReceipt(current, late, {}, true);
    expect(merged.messages.map((message) => message.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(merged.messages.at(-1)).toBe(current.messages.at(-1));
    expect(mergeHistoryReceipt(current, late, { aroundMessageId: "3" }, true)).toBe(late);
    expect(mergeHistoryReceipt(current, late, {}, false)).toBe(late);
    expect(mergeHistoryReceipt(current, page(1, 1), {}, true)).toBe(current);
  });
  it("shows the first event in an empty session and tracks its total", () => {
    const empty = {
      ...page(1, 1),
      messages: [],
      firstSeq: null,
      lastSeq: null,
      total: 0,
      hasEarlier: false,
      hasLater: false,
    };
    const event = page(1, 1).messages[0];
    if (!event) throw new Error("missing event");
    const next = appendHistoryEvent(empty, event);
    expect(next.messages).toEqual([event]);
    expect(next.total).toBe(1);
    expect(next.hasLater).toBe(false);
  });
  it("retains an oversized event as a bounded expandable message", () => {
    const event = page(2, 2, "中".repeat(750000)).messages[0];
    if (!event) throw new Error("missing event");
    const next = appendHistoryEvent(page(1, 1), event);
    expect(next.truncatedMessageIds).toEqual(["2"]);
    expect(JSON.stringify(next.messages[1]).length).toBeLessThan(1000);
  });
  it("keeps realtime attachments separate and never retains their base64 payload in the page", () => {
    const event: SessionMessage = {
      id: "2",
      sessionId: "s",
      seq: 2,
      role: "user",
      createdAt: "",
      parts: [
        { type: "text" as const, text: "Review the image." },
        {
          type: "attachment" as const,
          attachment: {
            name: "screen.png",
            mimeType: "image/png",
            size: 2_000_000,
            kind: "image" as const,
            dataUrl: `data:image/png;base64,${"a".repeat(3 * 1024 * 1024)}`,
            extractedContent: { text: "derived", format: "PNG", warnings: [], truncated: false },
          },
        },
      ],
    };
    const next = appendHistoryEvent(page(1, 1), event);
    const rendered = next.messages[1];
    expect(next.truncatedMessageIds).toEqual([]);
    expect(rendered?.parts).toMatchObject([
      { type: "text", text: "Review the image." },
      {
        type: "attachment",
        storedPartIndex: 1,
        attachment: { name: "screen.png", dataUrl: "" },
      },
    ]);
    expect(JSON.stringify(next)).not.toContain("base64");
    expect(event.parts[1]?.type === "attachment" && event.parts[1].attachment.dataUrl).toContain(
      "base64",
    );
  });
  it("merges in order, deduplicates, preserves question metadata and traverses back", () => {
    const current = {
      ...page(100, 200),
      questions: [{ id: "100", seq: 100, ordinal: 1, title: "Question" }],
      totalQuestions: 1,
    };
    const earlier = mergeHistoryPage(current, page(1, 100), { beforeSeq: 100 });
    expect(earlier.messages.map((message) => message.seq)).toEqual(
      Array.from({ length: 200 }, (_, i) => i + 1),
    );
    expect(earlier.questions).toEqual(current.questions);
    expect(earlier.totalQuestions).toBe(1);
    expect(mergeHistoryPage(earlier, page(201, 220), { afterSeq: 200 }).lastSeq).toBe(220);
  });
  it("bounds the window and exposes the discarded side", () => {
    const merged = mergeHistoryPage(page(101, 700), page(1, 100), { beforeSeq: 101 });
    expect(merged.messages).toHaveLength(HISTORY_WINDOW_LIMIT);
    expect(merged.firstSeq).toBe(1);
    expect(merged.hasLater).toBe(true);
    const back = mergeHistoryPage(merged, page(601, 700), { afterSeq: 600 });
    expect(back.firstSeq).toBe(101);
    expect(back.hasEarlier).toBe(true);
  });
  it("also limits the retained content for large messages", () => {
    const merged = mergeHistoryPage(
      page(5, 8, "x".repeat(1024 * 1024)),
      page(1, 4, "x".repeat(1024 * 1024)),
      { beforeSeq: 5 },
    );
    expect(merged.messages.length).toBeLessThan(8);
    expect(merged.hasLater).toBe(true);
  });
  it("keeps an edge anchor and can traverse back across large pages without oscillating", () => {
    // A page is limited to 2 MiB by the repository, so the edge message and a
    // newly fetched page both fit within the renderer's larger window budget.
    const text = "x".repeat(1900 * 1024);
    const current = page(5, 8, text);
    const older = mergeHistoryPage(current, page(4, 4, text), { beforeSeq: 5 });
    expect(older.messages.some((message) => message.seq === 5)).toBe(true);
    expect(older.firstSeq).toBe(4);
    expect(older.hasLater).toBe(true);
    const newer = mergeHistoryPage(older, page(8, 8, text), { afterSeq: 7 });
    expect(newer.messages.some((message) => message.seq === 7)).toBe(true);
    expect(newer.lastSeq).toBe(8);
    expect(newer.hasEarlier).toBe(true);
  });
  it("stops at an empty page and replaces on a jump", () => {
    const current = page(10, 20);
    expect(
      mergeHistoryPage(current, { ...page(1, 1), messages: [] }, { beforeSeq: 10 }).hasEarlier,
    ).toBe(false);
    expect(mergeHistoryPage(current, page(30, 40), {})).toEqual(page(30, 40));
  });
});
