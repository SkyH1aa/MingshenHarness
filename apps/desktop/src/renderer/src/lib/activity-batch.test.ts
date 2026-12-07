import { describe, expect, it } from "vitest";
import type { ActivityEvent } from "../../../shared/domain";
import {
  MAX_RETAINED_ACTIVITIES_PER_SESSION,
  mergeActivityEvents,
  removeActivitySession,
  resetActivitySession,
} from "./activity-batch";

function event(id: string, status: ActivityEvent["status"] = "running"): ActivityEvent {
  return {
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
  };
}

describe("activity batching", () => {
  it("updates by id inside one batched session copy", () => {
    const initial = mergeActivityEvents({}, [event("a")]);
    const updated = mergeActivityEvents(initial, [{ ...event("a", "completed"), title: "done" }]);
    expect(updated["session-1"]).toEqual([
      expect.objectContaining({ id: "a", status: "completed", title: "done" }),
    ]);
  });

  it("merges a burst in order and caps retained history", () => {
    const events = Array.from({ length: 800 }, (_, index) =>
      event(`activity-${index}`, index % 2 ? "completed" : "running"),
    );
    const state = mergeActivityEvents({}, events);
    const retained = state["session-1"];
    expect(retained).toHaveLength(MAX_RETAINED_ACTIVITIES_PER_SESSION);
    expect(retained?.at(-1)).toMatchObject({ id: "activity-799", status: "completed" });
  });

  it("resets and removes only the targeted session", () => {
    const first = mergeActivityEvents({}, [event("a")]);
    const second = mergeActivityEvents(first, [{ ...event("b"), sessionId: "session-2" }]);
    expect(resetActivitySession(second, "session-1")["session-1"]).toEqual([]);
    expect(removeActivitySession(second, "session-2")["session-2"]).toBeUndefined();
    expect(second["session-1"]).toHaveLength(1);
  });
});
