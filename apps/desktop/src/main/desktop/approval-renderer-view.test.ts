import { describe, expect, it } from "vitest";
import type { ApprovalRequest, ApprovalState } from "../../shared/domain";
import {
  rendererApprovalEvent,
  rendererApprovalRequest,
  rendererApprovalState,
} from "./approval-renderer-view";

function request(id: string, extra: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    id,
    sessionId: "session-a",
    runId: "run-a",
    toolCallId: `call-${id}`,
    toolName: "write_file",
    summary: "Write notes.txt",
    detail: "PRIVATE_FULL_DETAIL",
    pathScope: "C:\\fixture\\notes.txt",
    commandPrefix: null,
    risk: "elevated",
    manualOnly: true,
    review: { state: "manual", reason: "Fixture reviewer" },
    similarScope: "workspace:C:\\fixture",
    createdAt: "2026-12-13T00:00:00.000Z",
    ...extra,
  };
}

describe("renderer approval view", () => {
  it("strips reviewInput without mutating or dropping approval fields", () => {
    const original = request("first", {
      reviewInput: '{"path":"notes.txt","content":"PRIVATE_FILE_CONTENT"}',
    });
    const projected = rendererApprovalRequest(original);
    expect("reviewInput" in projected).toBe(false);
    expect(original.reviewInput).toContain("PRIVATE_FILE_CONTENT");
    expect(projected).toMatchObject({
      id: "first",
      toolName: "write_file",
      summary: "Write notes.txt",
      detail: "PRIVATE_FULL_DETAIL",
      risk: "elevated",
      manualOnly: true,
      review: { state: "manual", reason: "Fixture reviewer" },
      similarScope: "workspace:C:\\fixture",
    });
  });

  it("projects every request in a snapshot and preserves revision and order", () => {
    const first = request("first", { reviewInput: '{"command":"npm test"}' });
    const second = request("second", { reviewInput: null });
    const state: ApprovalState = { revision: 7, requests: [first, second] };
    const projected = rendererApprovalState(state);
    expect(projected.revision).toBe(7);
    expect(projected.requests).toHaveLength(2);
    expect(projected.requests.map((item) => item.id)).toEqual(["first", "second"]);
    expect(projected.requests.every((item) => !("reviewInput" in item))).toBe(true);
    expect("reviewInput" in first).toBe(true);
    expect("reviewInput" in second).toBe(true);
  });

  it("returns an already-safe snapshot unchanged", () => {
    const state: ApprovalState = { revision: 3, requests: [request("safe")] };
    expect(rendererApprovalState(state)).toBe(state);
  });

  it("projects approval runtime events without touching other renderer events", () => {
    const approval = request("event", { reviewInput: '{"command":"npm test"}' });
    const input = {
      type: "approval_required" as const,
      sessionId: "session-a",
      runId: "run-a",
      approval,
    };
    const projected = rendererApprovalEvent(input);
    expect(projected).not.toBe(input);
    if (projected.type !== "approval_required") throw new Error("Unexpected projected event");
    expect("reviewInput" in projected.approval).toBe(false);
    expect(projected.approval.detail).toBe("PRIVATE_FULL_DETAIL");
    expect(approval.reviewInput).toContain("npm test");
    const activity = {
      type: "activity" as const,
      activity: {
        id: "activity-a",
        sessionId: "session-a",
        runId: "run-a",
        toolName: "read_file",
        kind: "tool" as const,
        title: "Read",
        detail: "notes.txt",
        status: "running" as const,
        startedAt: "2026-12-13T00:00:00.000Z",
        completedAt: null,
        durationMs: null,
        fileChange: null,
      },
    };
    expect(rendererApprovalEvent(activity)).toBe(activity);
  });
});
