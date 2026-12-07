import { describe, expect, it } from "vitest";
import type { ActivityEvent } from "../../../shared/domain";
import { latestAgentActivity } from "./agent-activity";

function activity(index: number, status: ActivityEvent["status"]): ActivityEvent {
  return {
    id: `activity-${index}`,
    sessionId: "session-1",
    runId: "run-1",
    toolName: "exec",
    kind: "command",
    title: `activity-${index}`,
    detail: "",
    status,
    startedAt: "2026-12-06T00:00:00.000Z",
    completedAt: status === "running" ? null : "2026-12-06T00:00:01.000Z",
    durationMs: status === "running" ? null : 1_000,
    fileChange: null,
  };
}

describe("latestAgentActivity", () => {
  it("uses the newest completed activity when none are running", () => {
    const values = [activity(1, "completed"), activity(2, "failed")];
    expect(latestAgentActivity(values)?.id).toBe("activity-2");
  });

  it("uses the newest running activity even if later activities completed", () => {
    const values = [activity(1, "running"), activity(2, "running"), activity(3, "completed")];
    expect(latestAgentActivity(values)?.id).toBe("activity-2");
  });

  it("falls back to restored data and handles a large retained burst", () => {
    const restored = activity(0, "completed");
    expect(latestAgentActivity(undefined, restored)).toBe(restored);
    const values = Array.from({ length: 5_000 }, (_, index) =>
      activity(index, index === 4_321 ? "running" : "completed"),
    );
    expect(latestAgentActivity(values)?.id).toBe("activity-4321");
  });
});
