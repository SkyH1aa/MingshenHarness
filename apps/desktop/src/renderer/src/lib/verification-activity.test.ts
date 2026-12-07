import { describe, expect, it } from "vitest";
import type { VerificationActivityView } from "../../../shared/verification-activity";
import {
  forgetVerificationSession,
  MAX_VERIFICATION_ACTIVITIES_PER_RUN,
  MAX_VERIFICATION_RUNS,
  mergeVerificationActivity,
  type VerificationActivitiesByRun,
  verificationActivitiesForRun,
  verificationRunKey,
} from "./verification-activity";

function activity(
  index: number,
  overrides: Partial<VerificationActivityView> = {},
): VerificationActivityView {
  return {
    commandId: `command-${index}`,
    jobId: "job-1",
    label: `Check ${index}`,
    commandPreview: `pnpm check ${index}`,
    mandatory: true,
    coverage: "covered",
    dispatchPhase: index % 2 ? "settled" : "dispatched",
    status: index % 2 ? "passed" : "running",
    revision: index + 1,
    updatedAt: new Date(Date.UTC(2026, 11, 6, 0, 0, index)).toISOString(),
    receipt: null,
    ...overrides,
  };
}

describe("renderer verification activity state", () => {
  it("updates a command in place and ignores older revisions", () => {
    const initial = mergeVerificationActivity({}, "session-1", "run-1", activity(1));
    const running = activity(1, {
      label: "Running check",
      status: "running",
      dispatchPhase: "dispatched",
      revision: 2,
    });
    const passed = activity(1, {
      label: "Passed check",
      status: "passed",
      dispatchPhase: "settled",
      revision: 3,
    });
    const updated = mergeVerificationActivity(initial, "session-1", "run-1", passed);
    const ignored = mergeVerificationActivity(updated, "session-1", "run-1", running);

    expect(verificationActivitiesForRun(ignored, "session-1", "run-1")).toEqual([passed]);
  });

  it("bounds activities per run and runs retained in memory", () => {
    let state: VerificationActivitiesByRun = {};
    for (let index = 0; index < MAX_VERIFICATION_ACTIVITIES_PER_RUN + 8; index += 1)
      state = mergeVerificationActivity(state, "session-1", "run-1", activity(index));

    const retainedActivities = verificationActivitiesForRun(state, "session-1", "run-1");
    expect(retainedActivities).toHaveLength(MAX_VERIFICATION_ACTIVITIES_PER_RUN);
    expect(retainedActivities[0]?.commandId).toBe("command-8");
    expect(retainedActivities.at(-1)?.commandId).toBe(
      `command-${MAX_VERIFICATION_ACTIVITIES_PER_RUN + 7}`,
    );

    for (let index = 0; index < MAX_VERIFICATION_RUNS + 4; index += 1)
      state = mergeVerificationActivity(state, "session-1", `run-${index}`, activity(index));

    expect(Object.keys(state)).toHaveLength(MAX_VERIFICATION_RUNS);
    expect(state[verificationRunKey("session-1", "run-0")]).toBeUndefined();
    expect(
      state[verificationRunKey("session-1", `run-${MAX_VERIFICATION_RUNS + 3}`)],
    ).toBeDefined();
  });

  it("forgets every run owned by a removed session", () => {
    const state = mergeVerificationActivity(
      mergeVerificationActivity({}, "session-1", "run-1", activity(1)),
      "session-2",
      "run-2",
      activity(2),
    );
    const next = forgetVerificationSession(state, "session-1");

    expect(verificationActivitiesForRun(next, "session-1", "run-1")).toEqual([]);
    expect(verificationActivitiesForRun(next, "session-2", "run-2")).toHaveLength(1);
  });
});
