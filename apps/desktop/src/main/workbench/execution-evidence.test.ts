import { describe, expect, it } from "vitest";
import type { PlanSnapshot, TeamMemberBinding } from "../../shared/execution-evidence";
import {
  appendRunPlanBinding,
  createPlanSnapshot,
  createRunPlanBinding,
  createTeamMemberBinding,
  ExecutionEvidenceError,
  evaluateTeamRunCompletion,
  markTeamMemberBindingUnknown,
  planSnapshotMatchesBinding,
  resolveRunPlanHistory,
  teamMemberMayStartDispatch,
  transitionTeamMemberBinding,
  validateTeamMemberBindings,
  verifyPlanSnapshot,
} from "./execution-evidence";

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 5, 0, 0, seconds)).toISOString();

function snapshot(overrides: Partial<Parameters<typeof createPlanSnapshot>[0]> = {}) {
  return createPlanSnapshot({
    id: "snapshot-a",
    sessionId: "session-parent",
    generation: 2,
    revision: 7,
    createdAt: at(1),
    steps: [
      {
        id: "verify",
        content: "Run the mandatory check.",
        status: "pending",
        priority: "high",
        dependsOn: ["inspect"],
        updatedAt: at(0),
      },
      {
        id: "inspect",
        content: "Inspect the artifact.",
        status: "completed",
        priority: "medium",
        dependsOn: [],
        updatedAt: at(0),
      },
    ],
    ...overrides,
  });
}

function intent(overrides: Partial<Parameters<typeof createTeamMemberBinding>[0]> = {}) {
  return createTeamMemberBinding({
    id: "binding-a",
    runId: "parent-run",
    memberId: "member-a",
    callId: "call-a",
    createdAt: at(1),
    ...overrides,
  });
}

function started(binding = intent()): TeamMemberBinding {
  const dispatched = transitionTeamMemberBinding(binding, {
    expectedVersion: binding.version,
    state: "dispatched",
    at: at(2),
  });
  return transitionTeamMemberBinding(dispatched, {
    expectedVersion: dispatched.version,
    state: "child_started",
    at: at(3),
    childSessionId: "child-session-a",
    childRunId: "child-run-a",
  });
}

describe("immutable plan snapshots", () => {
  it("creates a stable content fingerprint and looks up only the exact bound snapshot", () => {
    const frozen = snapshot();
    expect(frozen.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(verifyPlanSnapshot(frozen)).toEqual(frozen);
    expect(planSnapshotFingerprintInvariant(frozen)).toBe(true);

    const binding = createRunPlanBinding(frozen, {
      id: "run-binding-a",
      runId: "run-a",
      sessionId: "session-parent",
      ownerSessionId: "session-parent",
      createdAt: at(2),
    });
    expect(
      resolveRunPlanHistory({ runId: "run-a", bindings: [binding], snapshots: [frozen] }),
    ).toEqual([frozen]);

    const currentPlanOnly = snapshot({ id: "snapshot-current", revision: 8, createdAt: at(3) });
    expect(() =>
      resolveRunPlanHistory({
        runId: "run-a",
        bindings: [binding],
        snapshots: [currentPlanOnly],
      }),
    ).toThrowError(/missing historical plan snapshot/i);
  });

  it("rejects mutation and does not fall back by generation or revision", () => {
    const frozen = snapshot();
    const tampered = {
      ...frozen,
      steps: frozen.steps.map((step) =>
        step.id === "verify" ? { ...step, content: "Different criteria" } : step,
      ),
    } as PlanSnapshot;
    let error: unknown;
    try {
      verifyPlanSnapshot(tampered);
    } catch (cause) {
      error = cause;
    }
    expect(error).toBeInstanceOf(ExecutionEvidenceError);
    expect((error as ExecutionEvidenceError).code).toBe("fingerprint_mismatch");

    const binding = createRunPlanBinding(frozen, {
      id: "run-binding-a",
      runId: "run-a",
      sessionId: "session-parent",
      ownerSessionId: "session-parent",
      createdAt: at(2),
    });
    expect(planSnapshotMatchesBinding(tampered, binding)).toBe(false);
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(Object.isFrozen(frozen.steps)).toBe(true);
  });

  it("allows append-only revisions while preserving the original binding", () => {
    const first = snapshot();
    const second = snapshot({
      id: "snapshot-b",
      revision: 8,
      createdAt: at(4),
      steps: first.steps.map((step) => ({ ...step, dependsOn: [...step.dependsOn] })),
    });
    const firstBinding = createRunPlanBinding(first, {
      id: "run-binding-a",
      runId: "run-a",
      sessionId: "session-parent",
      ownerSessionId: "session-parent",
      createdAt: at(2),
    });
    const secondBinding = createRunPlanBinding(second, {
      id: "run-binding-b",
      runId: "run-a",
      sessionId: "session-parent",
      ownerSessionId: "session-parent",
      createdAt: at(5),
    });
    const history = appendRunPlanBinding(appendRunPlanBinding([], firstBinding), secondBinding);
    expect(history).toEqual([firstBinding, secondBinding]);
    expect(history[0]).toEqual(firstBinding);
    expect(
      resolveRunPlanHistory({ runId: "run-a", bindings: history, snapshots: [first, second] }),
    ).toEqual([first, second]);

    expect(appendRunPlanBinding(history, firstBinding)).toBe(history);
    expect(() =>
      appendRunPlanBinding(history, {
        ...firstBinding,
        ownerSessionId: "session-other",
      }),
    ).toThrowError(/different content/i);
    expect(() =>
      appendRunPlanBinding(history, {
        ...secondBinding,
        id: "run-binding-duplicate-revision",
      }),
    ).toThrowError(/already has a binding/i);
  });
});

describe("team member bindings", () => {
  it("requires the explicit dispatch/child/settlement progression and one-to-one identities", () => {
    const dispatched = transitionTeamMemberBinding(intent(), {
      expectedVersion: 1,
      state: "dispatched",
      at: at(2),
    });
    expect(dispatched).toMatchObject({ state: "dispatched", version: 2 });
    const childStarted = transitionTeamMemberBinding(dispatched, {
      expectedVersion: 2,
      state: "child_started",
      at: at(3),
      childSessionId: "child-session-a",
      childRunId: "child-run-a",
    });
    const settled = transitionTeamMemberBinding(childStarted, {
      expectedVersion: 3,
      state: "settled",
      at: at(4),
      outcome: "completed",
      resultRef: "artifact:sha256:abc",
    });
    expect(settled).toMatchObject({
      state: "settled",
      outcome: "completed",
      childSessionId: "child-session-a",
      childRunId: "child-run-a",
      version: 4,
    });
    expect(evaluateTeamRunCompletion([settled], "parent-run")).toEqual({
      readyForDelivered: true,
      blockers: [],
    });
    expect(validateTeamMemberBindings([settled])).toEqual([settled]);

    expect(() =>
      transitionTeamMemberBinding(settled, {
        expectedVersion: 4,
        state: "settled",
        at: at(5),
        outcome: "completed",
        resultRef: "late",
      }),
    ).toThrowError(/not allowed/i);
  });

  it("treats intent as potentially dispatched and unknown as terminal", () => {
    const pending = intent();
    expect(teamMemberMayStartDispatch([pending], "parent-run", "member-a")).toBe(false);
    expect(teamMemberMayStartDispatch([], "parent-run", "member-a")).toBe(true);

    const dispatch = transitionTeamMemberBinding(pending, {
      expectedVersion: 1,
      state: "dispatched",
      at: at(2),
    });
    const unknown = markTeamMemberBindingUnknown(dispatch, {
      expectedVersion: 2,
      at: at(3),
      reason: "The dispatch write succeeded but child admission was not observable.",
    });
    expect(teamMemberMayStartDispatch([unknown], "parent-run", "member-a")).toBe(false);
    expect(evaluateTeamRunCompletion([unknown], "parent-run")).toEqual({
      readyForDelivered: false,
      blockers: ["TEAM_MEMBER_UNKNOWN:member-a"],
    });
    expect(() =>
      transitionTeamMemberBinding(unknown, {
        expectedVersion: 3,
        state: "dispatched",
        at: at(4),
      }),
    ).toThrowError(/not allowed/i);
  });

  it("makes partial, failed and duplicate bindings visible blockers", () => {
    const partial = transitionTeamMemberBinding(started(intent()), {
      expectedVersion: 3,
      state: "settled",
      at: at(4),
      outcome: "partial",
      resultRef: "artifact:sha256:partial",
    });
    expect(evaluateTeamRunCompletion([partial], "parent-run")).toEqual({
      readyForDelivered: false,
      blockers: ["TEAM_MEMBER_NOT_DELIVERED:member-a:partial"],
    });

    const duplicateChild = createTeamMemberBinding({
      id: "binding-b",
      runId: "parent-run",
      memberId: "member-b",
      callId: "call-b",
      createdAt: at(1),
    });
    const secondStarted = transitionTeamMemberBinding(
      transitionTeamMemberBinding(duplicateChild, {
        expectedVersion: 1,
        state: "dispatched",
        at: at(2),
      }),
      {
        expectedVersion: 2,
        state: "child_started",
        at: at(3),
        childSessionId: "child-session-a",
        childRunId: "child-run-b",
      },
    );
    expect(() => validateTeamMemberBindings([started(intent()), secondStarted])).toThrowError(
      /child session .* more than one/i,
    );
  });
});

function planSnapshotFingerprintInvariant(frozen: PlanSnapshot): boolean {
  return (
    frozen.fingerprint ===
    createPlanSnapshot({
      id: frozen.id,
      sessionId: frozen.sessionId,
      generation: frozen.generation,
      revision: frozen.revision,
      steps: frozen.steps,
      createdAt: frozen.createdAt,
    }).fingerprint
  );
}
