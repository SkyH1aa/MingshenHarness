import { describe, expect, it } from "vitest";
import type { RuntimeRunStatus } from "../../../shared/runtime";
import { isWorkingRunPresentation, visualRunState } from "./visual-run-state";

const idle = { question: false, active: false, runStatus: undefined, sessionStatus: undefined };

describe("run presentation state", () => {
  it.each([
    ["idle", false],
    ["completed", false],
    ["interrupted", false],
    ["error", false],
    ["blocked", false],
    ["running", true],
    ["question", true],
    ["approval", true],
  ] as const)("classifies %s as working: %s", (state, expected) => {
    expect(isWorkingRunPresentation(state)).toBe(expected);
  });

  it.each([
    ["failed", "error"],
    ["blocked_policy", "blocked"],
    ["interrupted", "interrupted"],
    ["completed", "completed"],
    ["waiting_user", "question"],
    ["waiting_approval", "approval"],
  ] as const)("shows %s instead of ready", (runStatus, expected) => {
    expect(visualRunState({ ...idle, runStatus })).toBe(expected);
  });

  it("keeps questions and approvals above the generic active state", () => {
    expect(visualRunState({ ...idle, active: true, question: true })).toBe("question");
    expect(visualRunState({ ...idle, active: true, runStatus: "waiting_approval" })).toBe(
      "approval",
    );
    expect(visualRunState({ ...idle, active: true, runStatus: "preparing" })).toBe("running");
  });

  it("uses legacy session states only when no terminal run is available", () => {
    expect(visualRunState({ ...idle, sessionStatus: "error" })).toBe("error");
    expect(visualRunState({ ...idle, sessionStatus: "interrupted" })).toBe("interrupted");
    expect(
      visualRunState({
        ...idle,
        sessionStatus: "running",
        runStatus: "completed" as RuntimeRunStatus,
      }),
    ).toBe("completed");
    expect(visualRunState(idle)).toBe("idle");
  });
});
