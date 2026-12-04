import { describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, SessionRunState } from "../../../shared/domain";
import type { LiveRun } from "./chat-types";
import { MAX_LIVE_PREVIEW_UNITS } from "./chat-types";
import { LivePreviewStore } from "./live-preview-store";
import { QuickChatPreview } from "./quick-chat-preview";

vi.mock("../i18n/index", () => ({ getLocale: () => "zh-CN", tr: (text: string) => text }));

function fixture() {
  const frames = new Map<number, () => void>();
  let nextFrame = 0;
  const store = new LivePreviewStore(
    (callback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    },
    (frame) => frames.delete(frame),
  );
  return {
    store,
    preview: new QuickChatPreview(store),
    flush() {
      for (const [key, callback] of [...frames]) {
        frames.delete(key);
        callback();
      }
    },
  };
}

function run(sessionId: string, runId: string): SessionRunState {
  return {
    sessionId,
    runId,
    startedAt: "2026-01-01T00:00:00.000Z",
    completedAt: null,
    status: "running",
  };
}

function started(sessionId: string, runId: string, quickPreviewRevision: number): ChatStreamEvent {
  return { type: "run_started", sessionId, runId, quickPreviewRevision };
}

function delta(
  sessionId: string,
  runId: string,
  text: string,
  quickPreviewRevision: number,
  type: "assistant_delta" | "reasoning_delta" = "assistant_delta",
): ChatStreamEvent {
  return { type, sessionId, runId, text, quickPreviewRevision };
}

function snapshot(runId: string, text: string, reasoning = "") {
  return { runId, text, reasoning, startedAt: 100 };
}

const fullText = (value: LiveRun | null) =>
  value ? value.text + (value.textChunks ?? []).join("") + (value.textTail ?? "") : null;

describe("Quick Chat live preview recovery", () => {
  it("merges events delivered before a snapshot and ignores a stale snapshot", () => {
    const { store, preview, flush } = fixture();
    preview.receive(delta("a", "r1", " received", 12));
    preview.receive(delta("a", "r1", " now", 13, "reasoning_delta"));
    preview.acceptSnapshot("a", 11, snapshot("r1", "prefix", "thinking"), run("a", "r1"));
    flush();
    expect(store.getSnapshot("a")).toMatchObject({
      runId: "r1",
      text: "prefix received",
      reasoning: "thinking now",
    });
    preview.acceptSnapshot("a", 10, snapshot("r1", "obsolete"), run("a", "r1"));
    expect(store.getSnapshot("a")?.text).toBe("prefix received");
  });

  it("replays a new run and a committed message when the snapshot predates both", () => {
    const { store, preview, flush } = fixture();
    preview.receive(started("a", "r1", 2));
    preview.receive(delta("a", "r1", "committed", 3));
    preview.receive({
      type: "model_attempt_reset",
      sessionId: "a",
      runId: "r1",
      quickPreviewRevision: 4,
    });
    preview.receive(delta("a", "r1", "retry", 5));
    preview.acceptSnapshot("a", 1, null, null);
    flush();
    expect(store.getSnapshot("a")?.text).toBe("retry");
  });

  it("keeps run and session identities separate and never revives a terminal preview", () => {
    const { store, preview, flush } = fixture();
    preview.acceptSnapshot("a", 1, snapshot("old", "earlier"), run("a", "old"));
    preview.receive(started("a", "new", 2));
    preview.receive(delta("a", "old", "late old output", 3));
    preview.receive({
      type: "run_completed",
      sessionId: "a",
      runId: "old",
      quickPreviewRevision: 4,
    });
    preview.receive(delta("a", "new", "new output", 5));
    preview.acceptSnapshot("a", 1, snapshot("old", "stale"), run("a", "old"));
    flush();
    expect(store.getSnapshot("a")).toMatchObject({ runId: "new", text: "new output" });

    preview.receive(started("b", "other", 6));
    preview.receive(delta("b", "other", "other output", 7));
    preview.acceptSnapshot("b", 5, null, null);
    flush();
    expect(store.getSnapshot("a")).toBeNull();
    expect(store.getSnapshot("b")).toMatchObject({ runId: "other", text: "other output" });

    preview.receive({
      type: "run_completed",
      sessionId: "b",
      runId: "other",
      quickPreviewRevision: 8,
    });
    preview.receive(delta("b", "other", "late", 9));
    preview.acceptSnapshot("b", 7, snapshot("other", "stale"), run("b", "other"));
    flush();
    expect(store.getSnapshot("b")).toBeNull();
  });

  it("ignores unaccepted events and a terminal event received before its snapshot", () => {
    const { store, preview, flush } = fixture();
    preview.receive(started("a", "current", 2));
    preview.receive(delta("a", "current", "partial", 3));
    preview.receive({ type: "run_started", sessionId: "a", runId: "old" });
    preview.receive({ type: "assistant_delta", sessionId: "a", runId: "old", text: "stale" });
    preview.acceptSnapshot("a", 1, null, null);
    flush();
    expect(store.getSnapshot("a")).toMatchObject({ runId: "current", text: "partial" });

    const second = fixture();
    second.preview.receive({
      type: "run_completed",
      sessionId: "a",
      runId: "current",
      quickPreviewRevision: 5,
    });
    second.preview.acceptSnapshot("a", 4, snapshot("current", "finished"), run("a", "current"));
    second.flush();
    expect(second.store.getSnapshot("a")).toBeNull();
  });

  it("retains every pre-snapshot character beyond the old clipping threshold and resets cleanly", () => {
    const { store, preview, flush } = fixture();
    preview.receive(started("a", "r", 1));
    for (let i = 0; i < MAX_LIVE_PREVIEW_UNITS + 500; i++) {
      preview.receive(delta("a", "r", "x", i + 2));
    }
    preview.acceptSnapshot("a", 0, null, null);
    flush();
    expect(fullText(store.getSnapshot("a"))).toBe("x".repeat(MAX_LIVE_PREVIEW_UNITS + 500));
    expect(store.getSnapshot("a")?.text.length).toBeLessThanOrEqual(MAX_LIVE_PREVIEW_UNITS);
    preview.receive({
      type: "model_attempt_reset",
      sessionId: "a",
      runId: "r",
      quickPreviewRevision: MAX_LIVE_PREVIEW_UNITS + 502,
    });
    preview.receive(delta("a", "r", "fresh", MAX_LIVE_PREVIEW_UNITS + 503));
    flush();
    expect(store.getSnapshot("a")).toMatchObject({ text: "fresh" });
    expect(fullText(store.getSnapshot("a"))).toBe("fresh");
  });

  it("preserves a split surrogate across the buffered prefix boundary without dropping later text", () => {
    const { store, preview, flush } = fixture();
    preview.receive(started("a", "r", 1));
    preview.receive(delta("a", "r", "x".repeat(MAX_LIVE_PREVIEW_UNITS - 1), 2));
    preview.receive(delta("a", "r", "\ud83d", 3));
    preview.receive(delta("a", "r", "\ude00more", 4));
    preview.acceptSnapshot("a", 0, null, null);
    flush();
    expect(fullText(store.getSnapshot("a"))).toBe(
      `${"x".repeat(MAX_LIVE_PREVIEW_UNITS - 1)}😀more`,
    );
  });

  it("deduplicates a long chunked snapshot and pending deltas by exact revision", () => {
    const { store, preview, flush } = fixture();
    const prefix = "p".repeat(MAX_LIVE_PREVIEW_UNITS);
    preview.receive(delta("a", "r", "already included", 20));
    preview.receive(delta("a", "r", " after snapshot", 22));
    preview.acceptSnapshot(
      "a",
      21,
      {
        ...snapshot("r", prefix),
        textChunks: ["first full block"],
        textTail: "already included",
      },
      run("a", "r"),
    );
    flush();
    expect(fullText(store.getSnapshot("a"))).toBe(
      `${prefix}first full blockalready included after snapshot`,
    );
    preview.receive(delta("a", "r", " duplicate", 22));
    flush();
    expect(fullText(store.getSnapshot("a"))).toBe(
      `${prefix}first full blockalready included after snapshot`,
    );
  });
});
