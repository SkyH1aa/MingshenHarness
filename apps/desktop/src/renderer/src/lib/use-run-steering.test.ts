import { describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent } from "../../../shared/domain";
import type { RunSteeringState } from "../../../shared/run-steering";
import { watchRunSteering } from "./use-run-steering";

const sessionId = "session";
const state: RunSteeringState = {
  sessionId,
  runId: "first",
  accepting: true,
  messages: [
    {
      id: "m",
      createdAt: "now",
      deliveredAt: "now",
      text: "delivered",
      status: "delivered",
      reason: null,
    },
  ],
};

function fixture() {
  const publish = vi.fn();
  const dispose = vi.fn();
  const reads: ((next: RunSteeringState | null) => void)[] = [];
  let emit!: (event: ChatStreamEvent) => void;
  const close = watchRunSteering(sessionId, publish, {
    getRunSteering: () => new Promise((resolve) => reads.push(resolve)),
    onRuntimeEvent: (listener) => {
      emit = listener;
      return dispose;
    },
  });
  return { publish, dispose, reads, emit, close };
}

describe("composer steering subscription", () => {
  it("handles a runtime-only terminal event even if the initial read needs one retry", async () => {
    vi.useFakeTimers();
    const publish = vi.fn();
    const getRunSteering = vi
      .fn()
      .mockRejectedValueOnce(new Error("IPC interrupted"))
      .mockResolvedValueOnce(state)
      .mockResolvedValue(null);
    let emit!: (event: ChatStreamEvent) => void;
    const close = watchRunSteering(sessionId, publish, {
      getRunSteering,
      onRuntimeEvent: (listener) => {
        emit = listener;
        return () => {};
      },
    });
    try {
      await vi.advanceTimersByTimeAsync(350);
      expect(publish).toHaveBeenLastCalledWith(state);
      emit({
        type: "runtime_run_updated",
        sessionId,
        runId: state.runId,
        run: {
          sessionId,
          runId: state.runId,
          status: "blocked_policy",
          source: "chat",
          createdAt: "now",
          startedAt: null,
          updatedAt: "now",
          completedAt: "now",
          terminalReason: "policy",
          policyRevision: "1",
          delegatedRunId: null,
          lastEventId: 1,
        },
      });
      expect(publish).toHaveBeenLastCalledWith(null);
      await vi.advanceTimersByTimeAsync(1000);
      expect(getRunSteering).toHaveBeenCalledTimes(3);
    } finally {
      close();
      vi.useRealTimers();
    }
  });
  it("ignores stale reads and does not re-query after a normal close", async () => {
    const f = fixture();
    f.emit({ type: "run_steering_updated", sessionId, state });
    f.emit({ type: "run_steering_updated", sessionId, state: null });
    f.emit({ type: "run_completed", sessionId, runId: state.runId });
    f.reads[0]?.(state);
    await Promise.resolve();
    expect(f.reads).toHaveLength(1);
    expect(f.publish.mock.calls).toEqual([[state], [null]]);
    f.close();
    expect(f.dispose).toHaveBeenCalledOnce();
  });

  it("recovers a missed close and protects the next run against delayed replies", async () => {
    const f = fixture();
    f.emit({ type: "run_steering_updated", sessionId, state });
    f.emit({ type: "run_failed", sessionId: "other", runId: state.runId, error: "fixture" });
    f.emit({ type: "run_completed", sessionId, runId: "older" });
    expect(f.publish).toHaveBeenCalledTimes(1);
    f.emit({ type: "run_interrupted", sessionId, runId: state.runId });
    expect(f.publish).toHaveBeenLastCalledWith(null);
    expect(f.reads).toHaveLength(2);
    const next = { ...state, runId: "next", messages: [] };
    f.emit({ type: "run_steering_updated", sessionId, state: next });
    f.reads[1]?.(null);
    f.reads[0]?.(state);
    await Promise.resolve();
    expect(f.publish).toHaveBeenLastCalledWith(next);
    f.close();
  });

  it("invalidates initial reads when a terminal event arrives first and on unmount", async () => {
    const f = fixture();
    f.emit({ type: "run_failed", sessionId, runId: state.runId, error: "fixture" });
    f.reads[0]?.(state);
    await Promise.resolve();
    expect(f.publish).not.toHaveBeenCalled();
    f.close();
    f.reads[1]?.(null);
    await Promise.resolve();
    expect(f.publish).not.toHaveBeenCalled();
  });
});
