import { describe, expect, it } from "vitest";
import type { ActivityEvent } from "../../../shared/domain";
import {
  ActivityEventBatcher,
  type ActivityEventBatcherHost,
  HIDDEN_ACTIVITY_FLUSH_DELAY_MS,
  MAX_PENDING_ACTIVITY_EVENTS,
} from "./activity-event-batcher";

class FakeBatcherHost implements ActivityEventBatcherHost {
  hidden = false;
  frames = new Map<number, () => void>();
  timers = new Map<number, { callback: () => void; delayMs: number }>();
  private nextHandle = 1;

  isDocumentHidden(): boolean {
    return this.hidden;
  }

  requestFrame(callback: () => void): number {
    const handle = this.nextHandle++;
    this.frames.set(handle, callback);
    return handle;
  }

  cancelFrame(handle: number): void {
    this.frames.delete(handle);
  }

  setTimer(callback: () => void, delayMs: number): ReturnType<typeof setTimeout> {
    const handle = this.nextHandle++;
    this.timers.set(handle, { callback, delayMs });
    return handle as unknown as ReturnType<typeof setTimeout>;
  }

  clearTimer(handle: ReturnType<typeof setTimeout>): void {
    this.timers.delete(handle as unknown as number);
  }

  runFrames(): void {
    const callbacks = [...this.frames.values()];
    this.frames.clear();
    for (const callback of callbacks) callback();
  }

  runTimers(): void {
    const callbacks = [...this.timers.values()].map(({ callback }) => callback);
    this.timers.clear();
    for (const callback of callbacks) callback();
  }
}

function event(
  id: string,
  status: ActivityEvent["status"] = "running",
  identity: Pick<ActivityEvent, "sessionId" | "runId"> = {
    sessionId: "session-1",
    runId: "run-1",
  },
): ActivityEvent {
  return {
    id,
    ...identity,
    toolName: "exec",
    kind: "command",
    title: id,
    detail: "",
    status,
    startedAt: "2026-12-10T00:00:00.000Z",
    completedAt: status === "running" ? null : "2026-12-10T00:00:01.000Z",
    durationMs: status === "running" ? null : 1_000,
    fileChange: null,
  };
}

describe("ActivityEventBatcher", () => {
  it("uses a bounded timer instead of a stalled rAF while hidden", () => {
    const host = new FakeBatcherHost();
    host.hidden = true;
    const batches: ActivityEvent[][] = [];
    const batcher = new ActivityEventBatcher({
      host,
      flush: (events) => batches.push(events),
    });

    batcher.enqueue(event("a"));
    batcher.enqueue(event("b"));

    expect(host.frames).toHaveLength(0);
    expect(host.timers.size).toBe(1);
    expect([...host.timers.values()][0]?.delayMs).toBe(HIDDEN_ACTIVITY_FLUSH_DELAY_MS);

    host.runTimers();
    expect(batches).toEqual([
      [expect.objectContaining({ id: "a" }), expect.objectContaining({ id: "b" })],
    ]);
  });

  it("flushes immediately when visibility changes from hidden to visible", () => {
    const host = new FakeBatcherHost();
    host.hidden = true;
    const batches: ActivityEvent[][] = [];
    const batcher = new ActivityEventBatcher({
      host,
      flush: (events) => batches.push(events),
    });

    batcher.enqueue(event("a"));
    expect(host.timers.size).toBe(1);

    host.hidden = false;
    batcher.visibilityChanged();

    expect(host.timers).toHaveLength(0);
    expect(batches).toEqual([[expect.objectContaining({ id: "a" })]]);
  });

  it("switches a visible rAF batch to the hidden timer without waiting for the frame", () => {
    const host = new FakeBatcherHost();
    const batches: ActivityEvent[][] = [];
    const batcher = new ActivityEventBatcher({
      host,
      flush: (events) => batches.push(events),
    });

    batcher.enqueue(event("a"));
    expect(host.frames.size).toBe(1);

    host.hidden = true;
    batcher.visibilityChanged();

    expect(host.frames).toHaveLength(0);
    expect(host.timers.size).toBe(1);
    expect(batches).toHaveLength(0);
    host.runTimers();
    expect(batches).toEqual([[expect.objectContaining({ id: "a" })]]);
  });

  it("does not coalesce the same activity ID across sessions or runs", () => {
    const host = new FakeBatcherHost();
    const batches: ActivityEvent[][] = [];
    const batcher = new ActivityEventBatcher({
      host,
      flush: (events) => batches.push(events),
    });

    batcher.enqueue(event("shared-id", "running", { sessionId: "session-1", runId: "run-1" }));
    batcher.enqueue(event("shared-id", "running", { sessionId: "session-2", runId: "run-1" }));
    batcher.enqueue(event("shared-id", "running", { sessionId: "session-1", runId: "run-2" }));
    host.runFrames();

    expect(batches).toEqual([
      [
        expect.objectContaining({ id: "shared-id", sessionId: "session-1", runId: "run-1" }),
        expect.objectContaining({ id: "shared-id", sessionId: "session-2", runId: "run-1" }),
        expect.objectContaining({ id: "shared-id", sessionId: "session-1", runId: "run-2" }),
      ],
    ]);
  });

  it("flushes a terminal update immediately even when rAF never runs", () => {
    const host = new FakeBatcherHost();
    const batches: ActivityEvent[][] = [];
    const batcher = new ActivityEventBatcher({
      host,
      flush: (events) => batches.push(events),
    });

    batcher.enqueue(event("a"));
    batcher.enqueue(event("a", "completed"));

    expect(host.frames).toHaveLength(0);
    expect(batches).toEqual([[expect.objectContaining({ id: "a", status: "completed" })]]);
  });

  it("keeps the remaining event indexes correct after discarding a session", () => {
    const host = new FakeBatcherHost();
    const batches: ActivityEvent[][] = [];
    const batcher = new ActivityEventBatcher({ host, flush: (events) => batches.push(events) });

    batcher.enqueue(event("discard", "running", { sessionId: "old", runId: "run-1" }));
    batcher.enqueue(event("keep", "running", { sessionId: "new", runId: "run-1" }));
    batcher.discardSession("old");
    batcher.enqueue({
      ...event("keep", "running", { sessionId: "new", runId: "run-1" }),
      detail: "updated",
    });
    batcher.enqueue(event("next", "running", { sessionId: "new", runId: "run-1" }));
    host.runFrames();

    expect(batches).toEqual([
      [
        expect.objectContaining({ id: "keep", detail: "updated" }),
        expect.objectContaining({ id: "next" }),
      ],
    ]);
  });

  it("starts a fresh index after a flush", () => {
    const host = new FakeBatcherHost();
    const batches: ActivityEvent[][] = [];
    const batcher = new ActivityEventBatcher({ host, flush: (events) => batches.push(events) });

    batcher.enqueue(event("a"));
    host.runFrames();
    batcher.enqueue(event("b"));
    batcher.enqueue(event("a"));
    host.runFrames();

    expect(batches.map((batch) => batch.map(({ id }) => id))).toEqual([["a"], ["b", "a"]]);
  });

  it("flushes at the pending limit so a hidden burst remains bounded", () => {
    const host = new FakeBatcherHost();
    host.hidden = true;
    const delivered: string[] = [];
    const batcher = new ActivityEventBatcher({
      host,
      flush: (events) => {
        expect(events.length).toBeLessThanOrEqual(5);
        delivered.push(...events.map(({ id }) => id));
      },
      maxPending: 5,
    });

    for (let index = 0; index < 12; index += 1) batcher.enqueue(event(`activity-${index}`));

    expect(delivered).toHaveLength(10);
    expect(host.timers.size).toBe(1);
    host.runTimers();
    expect(delivered).toEqual(Array.from({ length: 12 }, (_, index) => `activity-${index}`));
  });

  it("keeps the default queue bounded by the configured public limit", () => {
    expect(MAX_PENDING_ACTIVITY_EVENTS).toBeGreaterThan(0);
    expect(MAX_PENDING_ACTIVITY_EVENTS).toBeLessThanOrEqual(2_000);
  });
});
