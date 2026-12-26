import { describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent } from "../../shared/domain";
import {
  canQueueRuntimeEvent,
  RUNTIME_EVENT_BATCH_MAX,
  RUNTIME_EVENT_BATCH_MAX_MS,
  RUNTIME_EVENT_BATCH_MIN_MS,
  RuntimeEventDelivery,
} from "./runtime-event-delivery";

function activity(id: string, status: "running" | "completed" = "running"): ChatStreamEvent {
  return {
    type: "activity",
    activity: {
      id,
      sessionId: "session-1",
      runId: "run-1",
      toolName: "exec",
      kind: "command",
      title: id,
      detail: "",
      status,
      startedAt: "2026-12-06T00:00:00.000Z",
      completedAt: status === "running" ? null : "2026-12-06T00:00:01.000Z",
      durationMs: status === "running" ? null : 1_000,
      fileChange: null,
    },
  };
}

function terminal(): ChatStreamEvent {
  return {
    type: "run_completed",
    sessionId: "session-1",
    runId: "run-1",
  };
}

function harness() {
  let now = 0;
  let nextHandle = 1;
  const callbacks = new Map<number, { at: number; callback: () => void }>();
  const persisted: ChatStreamEvent[] = [];
  const emitted: ChatStreamEvent[] = [];
  const delivery = new RuntimeEventDelivery({
    now: () => now,
    schedule: (callback, delayMs) => {
      const handle = nextHandle++;
      callbacks.set(handle, { at: now + delayMs, callback });
      return handle;
    },
    cancel: (handle) => callbacks.delete(handle as number),
    persist: (event) => persisted.push(event),
    emit: (event) => emitted.push(event),
  });
  return {
    delivery,
    emitted,
    persisted,
    advance(ms: number) {
      now += ms;
      for (const [handle, item] of callbacks) {
        if (item.at > now) continue;
        callbacks.delete(handle);
        item.callback();
      }
    },
    setNow(value: number) {
      now = value;
    },
    pendingTimers: () => callbacks.size,
  };
}

describe("RuntimeEventDelivery", () => {
  it("queues stream deltas without allowing them to flush activity persistence", () => {
    expect(
      canQueueRuntimeEvent({
        type: "assistant_delta",
        sessionId: "session-1",
        runId: "run-1",
        text: "chunk",
      }),
    ).toBe(true);
    expect(
      canQueueRuntimeEvent({
        type: "reasoning_delta",
        sessionId: "session-1",
        runId: "run-1",
        text: "thought",
      }),
    ).toBe(true);
    expect(canQueueRuntimeEvent(activity("a"))).toBe(true);
    expect(canQueueRuntimeEvent(terminal())).toBe(false);
  });

  it("coalesces a burst until the bounded batch window", () => {
    const h = harness();
    h.delivery.enqueue(activity("a"));
    h.delivery.enqueue(activity("b"));
    expect(h.emitted).toEqual([]);
    h.advance(RUNTIME_EVENT_BATCH_MIN_MS);
    expect(h.emitted.map((event) => event.type === "activity" && event.activity.id)).toEqual([
      "a",
      "b",
    ]);
    expect(h.persisted).toEqual(h.emitted);
  });

  it("replaces a coalesced activity in its first-seen slot", () => {
    const h = harness();
    h.delivery.enqueue(activity("a"));
    h.delivery.enqueue(activity("b"));
    h.delivery.enqueue(activity("a", "completed"));

    h.delivery.flush();

    expect(
      h.emitted.map((event) =>
        event.type === "activity" ? `${event.activity.id}:${event.activity.status}` : event.type,
      ),
    ).toEqual(["a:completed", "b:running"]);
    expect(h.persisted).toEqual(h.emitted);
  });

  it("does not drop or reorder non-activity events across coalescing", () => {
    const h = harness();
    const firstDelta: ChatStreamEvent = {
      type: "assistant_delta",
      sessionId: "session-1",
      runId: "run-1",
      text: "first",
    };
    const secondDelta: ChatStreamEvent = {
      type: "reasoning_delta",
      sessionId: "session-1",
      runId: "run-1",
      text: "second",
    };
    h.delivery.enqueue(activity("a"));
    h.delivery.enqueue(firstDelta);
    h.delivery.enqueue(activity("b"));
    h.delivery.enqueue(secondDelta);
    h.delivery.enqueue(activity("a", "completed"));

    h.delivery.flush();

    expect(
      h.emitted.map((event) =>
        event.type === "activity"
          ? `${event.activity.id}:${event.activity.status}`
          : event.type === "assistant_delta"
            ? `assistant:${event.text}`
            : event.type === "reasoning_delta"
              ? `reasoning:${event.text}`
              : event.type,
      ),
    ).toEqual(["a:completed", "assistant:first", "b:running", "reasoning:second"]);
    expect(h.persisted).toEqual(h.emitted);
  });

  it("flushes pending activities before a terminal barrier", () => {
    const h = harness();
    h.delivery.enqueue(activity("a"));
    h.delivery.enqueue(activity("a", "completed"));
    h.delivery.enqueueBarrier(terminal());
    expect(h.emitted.map((event) => event.type)).toEqual(["activity", "run_completed"]);
    const first = h.emitted[0];
    expect(first?.type === "activity" && first.activity.status).toBe("completed");
    expect(h.pendingTimers()).toBe(0);
    expect(h.persisted).toEqual(h.emitted);
  });

  it("does not coalesce matching activity IDs from different runs", () => {
    const h = harness();
    const first = activity("shared");
    const other = activity("shared");
    if (other.type !== "activity") throw new Error("Expected activity");
    other.activity.sessionId = "session-2";
    other.activity.runId = "run-2";
    const completed = activity("shared", "completed");
    h.delivery.enqueue(first);
    h.delivery.enqueue(other);
    h.delivery.enqueue(completed);

    h.delivery.flush();
    expect(h.persisted).toEqual([completed, other]);
    expect(h.emitted).toEqual([completed, other]);
  });

  it("flushes on capacity and preserves exact FIFO order", () => {
    const h = harness();
    for (let index = 0; index < RUNTIME_EVENT_BATCH_MAX; index += 1) {
      h.delivery.enqueue(activity(`activity-${index}`));
    }
    expect(h.emitted).toHaveLength(RUNTIME_EVENT_BATCH_MAX);
    expect(h.emitted.map((event) => (event.type === "activity" ? event.activity.id : ""))).toEqual(
      Array.from({ length: RUNTIME_EVENT_BATCH_MAX }, (_, index) => `activity-${index}`),
    );
  });

  it("handles a high-volume burst without retaining an unbounded queue", () => {
    const h = harness();
    for (let index = 0; index < 10_000; index += 1) h.delivery.enqueue(activity(`${index}`));
    h.delivery.flush();
    expect(h.delivery.size).toBe(0);
    expect(h.emitted).toHaveLength(10_000);
  });

  it("propagates a barrier persistence failure and blocks subsequent delivery", () => {
    const failure = new Error("database unavailable");
    const persist = vi.fn(() => {
      throw failure;
    });
    const emit = vi.fn();
    const onError = vi.fn();
    const delivery = new RuntimeEventDelivery({ persist, emit, onError });

    expect(() => delivery.enqueueBarrier(terminal())).toThrow(failure);
    expect(() => delivery.enqueue(activity("later"))).toThrow(failure);
    expect(() => delivery.enqueueBarrier(terminal())).toThrow(failure);
    expect(() => delivery.flush()).toThrow(failure);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(emit).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(delivery.size).toBe(0);
  });

  it("does not let a barrier overtake a failed pending activity", () => {
    const failure = new Error("activity persistence failed");
    const persisted: ChatStreamEvent[] = [];
    const emitted: ChatStreamEvent[] = [];
    const onError = vi.fn();
    const delivery = new RuntimeEventDelivery({
      schedule: () => 1,
      cancel: () => {},
      persist: (event) => {
        if (event.type === "activity" && event.activity.id === "failed") throw failure;
        persisted.push(event);
      },
      emit: (event) => emitted.push(event),
      onError,
    });
    const first = activity("first");
    delivery.enqueue(first);
    delivery.enqueue(activity("failed"));
    delivery.enqueue(activity("later"));

    expect(() => delivery.enqueueBarrier(terminal())).toThrow(failure);
    expect(persisted).toEqual([first]);
    expect(emitted).toEqual([first]);
    expect(delivery.size).toBe(0);
    expect(() => delivery.enqueueBarrier(terminal())).toThrow(failure);
    expect(persisted).toEqual([first]);
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
  });

  it("records timer failures without throwing from the timer and rejects later events", () => {
    const failure = new Error("timer persistence failed");
    let timer: (() => void) | undefined;
    let now = 0;
    const persist = vi.fn(() => {
      throw failure;
    });
    const emit = vi.fn();
    const onError = vi.fn();
    const delivery = new RuntimeEventDelivery({
      now: () => now,
      schedule: (callback) => {
        timer = callback;
        return 1;
      },
      cancel: () => {},
      persist,
      emit,
      onError,
    });
    delivery.enqueue(activity("failed"));
    now = RUNTIME_EVENT_BATCH_MIN_MS;

    expect(() => timer?.()).not.toThrow();
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(delivery.size).toBe(0);
    expect(() => delivery.enqueue(activity("later"))).toThrow(failure);
    expect(() => delivery.enqueueBarrier(terminal())).toThrow(failure);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(emit).not.toHaveBeenCalled();
  });

  it("does not repeat a successful persistence when emission fails", () => {
    const failure = new Error("emission failed");
    const persist = vi.fn();
    const emit = vi.fn(() => {
      throw failure;
    });
    const onError = vi.fn(() => {
      throw new Error("diagnostics failed");
    });
    const delivery = new RuntimeEventDelivery({ persist, emit, onError });

    expect(() => delivery.enqueueBarrier(terminal())).toThrow(failure);
    expect(() => delivery.enqueueBarrier(terminal())).toThrow(failure);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
  });

  it("uses a bounded 16-33ms window under sustained load", () => {
    const delays: number[] = [];
    let now = 0;
    const delivery = new RuntimeEventDelivery({
      now: () => now,
      schedule: (_callback, delayMs) => {
        delays.push(delayMs);
        return 1;
      },
      cancel: () => {},
      persist: () => {},
      emit: () => {},
    });
    for (let batch = 0; batch < 10; batch += 1) {
      for (let index = 0; index < 20; index += 1) delivery.enqueue(activity(`${batch}-${index}`));
      if (batch > 0) delivery.flush();
      now += RUNTIME_EVENT_BATCH_MIN_MS;
    }
    expect(delays.some((delay) => delay === RUNTIME_EVENT_BATCH_MIN_MS)).toBe(true);
    expect(delays.some((delay) => delay === RUNTIME_EVENT_BATCH_MAX_MS)).toBe(true);
    expect(delays.every((delay) => delay >= 0 && delay <= RUNTIME_EVENT_BATCH_MAX_MS)).toBe(true);
    expect(delivery.size).toBe(0);
  });
});
