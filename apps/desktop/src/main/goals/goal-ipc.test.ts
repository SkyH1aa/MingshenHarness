import { describe, expect, it, vi } from "vitest";
import type { SessionView } from "../../shared/domain";
import type { GoalCreateInput } from "../../shared/goal";
import { IPC_CHANNELS } from "../../shared/ipc";
import { type GoalIpcServices, registerGoalIpc } from "./goal-ipc";
import { GoalService, MemoryGoalStore } from "./goal-service";

type GoalIpcTestServices = GoalIpcServices & {
  manualEvidenceService: NonNullable<GoalIpcServices["manualEvidenceService"]>;
};

const createInput = (
  sessionId: string,
  objective = "Ship the trusted completion gate",
): GoalCreateInput => ({
  sessionId,
  objective,
  constraints: ["Keep user data local"],
  acceptanceCriteria: [
    {
      statement: "The focused tests pass",
      verifierKind: "command_exit",
      specJson: { command: "pnpm vitest run" },
      mandatory: true,
    },
  ],
  budget: { maxSteps: 20, maxToolCalls: 40, maxDurationMs: 600_000 },
});

function fixture() {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const sessions = new Map<string, SessionView>([
    ["session-1", { id: "session-1", title: "One" } as SessionView],
    ["session-2", { id: "session-2", title: "Two" } as SessionView],
  ]);
  const goalService = new GoalService(new MemoryGoalStore(), {
    clock: () => new Date("2026-12-05T00:00:00.000Z"),
    idFactory: (() => {
      let next = 0;
      return () => `goal-${++next}`;
    })(),
  });
  const services = {
    goalService,
    completionDecisionService: {
      getByRuntimeRunId: vi.fn(() => null),
      decide: vi.fn(),
    },
    manualEvidenceService: {
      hasOutstandingMandatoryCriteria: vi.fn(() => false),
      readContext: vi.fn(() => ({
        sessionId: "session-1",
        goalId: "goal-1",
        runId: "run-1",
        runStatus: "completed",
        goalRevision: 1,
        acceptanceContractSha256: "a".repeat(64),
        currentGoalRevision: 1,
        currentAcceptanceContractSha256: "a".repeat(64),
        stale: false,
        artifactRevision: "revision-1",
        criteria: [],
      })),
      submit: vi.fn(() => ({
        id: "manual-1",
        goalId: "goal-1",
        sessionId: "session-1",
        runtimeRunId: "run-1",
        goalRevision: 1,
        acceptanceContractSha256: "a".repeat(64),
        criterionId: "criterion-1",
        criterionRevision: 1,
        sourceKind: "manual",
        sourceRef: "manual-1",
        artifactRevision: "revision-1",
        verdict: "passed",
        summary: "Observed the expected result.",
        createdAt: "2026-12-05T00:00:00.000Z",
      })),
    },
    runtimeService: {
      getRun: vi.fn((runId: string) => ({
        runId,
        sessionId: "session-1",
        status: "completed",
      })),
    },
    repository: {
      getSession: vi.fn((id: string) => sessions.get(id) ?? null),
    },
    readFinalArtifactRevision: vi.fn(() => "revision-1"),
  } as unknown as GoalIpcTestServices;
  registerGoalIpc(
    (channel, handler) => handlers.set(channel, handler),
    () => services,
  );
  return {
    handlers,
    goalService,
    services,
    invoke(channel: string, ...args: unknown[]) {
      const handler = handlers.get(channel);
      if (!handler) throw new Error("Unregistered Goal IPC");
      return handler({}, ...args);
    },
  };
}

describe("Goal IPC", () => {
  it("registers the bounded Goal bridge and creates a user-confirmed contract", () => {
    const current = fixture();
    expect(current.handlers.size).toBe(11);
    const created = current.invoke(IPC_CHANNELS.goalCreate, createInput("session-1")) as {
      goal: { id: string; status: string; sessionId: string };
    };
    expect(created.goal).toMatchObject({
      id: "goal-1",
      status: "active",
      sessionId: "session-1",
    });
    expect(current.invoke(IPC_CHANNELS.goalsList, "session-1")).toHaveLength(1);
    expect(current.invoke(IPC_CHANNELS.goalGet, "session-1", "goal-1")).toEqual(created);
  });

  it("keeps Agent proposals unbound until an explicit revision-fenced confirmation", () => {
    const current = fixture();
    const proposal = current.invoke(
      IPC_CHANNELS.goalPropose,
      createInput("session-1", "Let the Agent propose a verified Goal"),
    ) as {
      goal: {
        id: string;
        status: string;
        revision: number;
        createdBy: string;
        confirmedAt: string | null;
      };
    };
    expect(proposal.goal).toMatchObject({
      status: "draft",
      revision: 1,
      createdBy: "agent_proposal",
      confirmedAt: null,
    });
    expect(() =>
      current.goalService.linkRun({
        goalId: proposal.goal.id,
        runtimeRunId: "run-before-confirmation",
        relation: "primary",
      }),
    ).toThrow("confirmed active Goal");
    expect(() =>
      current.invoke(IPC_CHANNELS.goalConfirmProposal, {
        sessionId: "session-1",
        goalId: proposal.goal.id,
        expectedRevision: 2,
      }),
    ).toThrow("changed");

    const confirmed = current.invoke(IPC_CHANNELS.goalConfirmProposal, {
      sessionId: "session-1",
      goalId: proposal.goal.id,
      expectedRevision: proposal.goal.revision,
    }) as {
      goal: { status: string; revision: number; confirmedAt: string | null };
    };
    expect(confirmed.goal).toMatchObject({ status: "active", revision: 2 });
    expect(confirmed.goal.confirmedAt).not.toBeNull();
    expect(
      current.goalService.linkRun({
        goalId: proposal.goal.id,
        runtimeRunId: "run-after-confirmation",
        relation: "primary",
      }),
    ).toMatchObject({ goalId: proposal.goal.id, goalRevision: 2 });
  });

  it("rejects malformed proposal confirmations and cross-conversation ownership", () => {
    const current = fixture();
    const proposal = current.invoke(
      IPC_CHANNELS.goalPropose,
      createInput("session-1", "Review only in the owning conversation"),
    ) as { goal: { id: string; revision: number } };

    expect(() =>
      current.invoke(IPC_CHANNELS.goalConfirmProposal, {
        sessionId: "session-1",
        goalId: proposal.goal.id,
        expectedRevision: 0,
      }),
    ).toThrow("Invalid Goal request");
    expect(() =>
      current.invoke(IPC_CHANNELS.goalConfirmProposal, {
        sessionId: "session-2",
        goalId: proposal.goal.id,
        expectedRevision: proposal.goal.revision,
      }),
    ).toThrow("does not belong");
    expect(() =>
      current.invoke(IPC_CHANNELS.goalConfirmProposal, {
        sessionId: "missing",
        goalId: proposal.goal.id,
        expectedRevision: proposal.goal.revision,
      }),
    ).toThrow("was not found");
  });

  it("rejects missing sessions and cross-conversation Goal reads", () => {
    const current = fixture();
    current.invoke(IPC_CHANNELS.goalCreate, createInput("session-1"));
    expect(() => current.invoke(IPC_CHANNELS.goalsList, "missing")).toThrow("was not found");
    expect(() => current.invoke(IPC_CHANNELS.goalGet, "session-2", "goal-1")).toThrow(
      "does not belong",
    );
    expect(() => current.invoke(IPC_CHANNELS.goalsList, "\0")).toThrow("Invalid Goal request");
  });

  it("uses revision CAS for edits, pause and resume", () => {
    const current = fixture();
    const created = current.invoke(IPC_CHANNELS.goalCreate, createInput("session-1")) as {
      goal: { id: string; revision: number };
      acceptanceCriteria: Array<{ id: string }>;
    };
    const updated = current.invoke(IPC_CHANNELS.goalUpdate, {
      sessionId: "session-1",
      goalId: created.goal.id,
      expectedRevision: created.goal.revision,
      input: {
        ...createInput("session-1", "Edited objective"),
        acceptanceCriteria: [
          {
            ...createInput("session-1").acceptanceCriteria[0],
            id: created.acceptanceCriteria[0]?.id,
          },
        ],
      },
    }) as { goal: { revision: number } };
    expect(updated.goal.revision).toBe(2);
    expect(() =>
      current.invoke(IPC_CHANNELS.goalUpdate, {
        sessionId: "session-1",
        goalId: created.goal.id,
        expectedRevision: 1,
        input: createInput("session-1", "Stale edit"),
      }),
    ).toThrow("changed");
    expect(
      current.invoke(IPC_CHANNELS.goalSetStatus, {
        sessionId: "session-1",
        goalId: created.goal.id,
        expectedRevision: 2,
        action: "pause",
      }),
    ).toMatchObject({ goal: { status: "paused", revision: 3 } });
    expect(
      current.invoke(IPC_CHANNELS.goalSetStatus, {
        sessionId: "session-1",
        goalId: created.goal.id,
        expectedRevision: 3,
        action: "resume",
      }),
    ).toMatchObject({ goal: { status: "active", revision: 4 } });
  });

  it("reads only a terminal completion decision owned by the requested conversation", () => {
    const current = fixture();
    const decision = {
      id: "decision-1",
      runtimeRunId: "run-1",
      sessionId: "session-1",
      deliveryStatus: "blocked",
    };
    current.services.runtimeService.getRun = vi.fn((runId: string) => ({
      runId,
      sessionId: "session-1",
      status: "completed",
    })) as never;
    current.services.completionDecisionService.getByRuntimeRunId = vi.fn(() => decision) as never;

    expect(current.invoke(IPC_CHANNELS.goalCompletionDecisionGet, "session-1", "run-1")).toEqual(
      decision,
    );
    expect(() =>
      current.invoke(IPC_CHANNELS.goalCompletionDecisionGet, "session-2", "run-1"),
    ).toThrow("does not belong");
    current.services.runtimeService.getRun = vi.fn((runId: string) => ({
      runId,
      sessionId: "session-1",
      status: "running",
    })) as never;
    expect(() =>
      current.invoke(IPC_CHANNELS.goalCompletionDecisionGet, "session-1", "run-1"),
    ).toThrow("until the run is terminal");
  });

  it("submits manual evidence and returns the newly evaluated completion decision", () => {
    const current = fixture();
    const evidence = current.services.manualEvidenceService?.submit({});
    const decision = {
      id: "decision-2",
      runtimeRunId: "run-1",
      sessionId: "session-1",
      goalId: "goal-1",
      deliveryStatus: "delivered",
    };
    current.services.completionDecisionService.decide = vi.fn(() => decision) as never;
    const input = {
      sessionId: "session-1",
      goalId: "goal-1",
      runId: "run-1",
      expectedGoalRevision: 1,
      expectedAcceptanceContractSha256: "a".repeat(64),
      criterionId: "criterion-1",
      expectedCriterionRevision: 1,
      verdict: "passed",
      summary: "Observed the expected result.",
    };

    expect(current.invoke(IPC_CHANNELS.goalManualEvidenceSubmit, input)).toEqual({
      evidence,
      completionDecision: decision,
    });
    expect(current.services.completionDecisionService.decide).toHaveBeenCalledWith({
      runtimeRunId: "run-1",
      artifactRevision: "revision-1",
    });
  });

  it("waits for every mandatory manual criterion before deciding completion", () => {
    const current = fixture();
    const hasOutstandingMandatoryCriteria = vi.fn(() => true);
    current.services.manualEvidenceService.hasOutstandingMandatoryCriteria =
      hasOutstandingMandatoryCriteria;
    const input = {
      sessionId: "session-1",
      goalId: "goal-1",
      runId: "run-1",
      expectedGoalRevision: 1,
      expectedAcceptanceContractSha256: "a".repeat(64),
      criterionId: "criterion-1",
      expectedCriterionRevision: 1,
      verdict: "passed",
      summary: "Observed the first required result.",
    };

    expect(current.invoke(IPC_CHANNELS.goalManualEvidenceSubmit, input)).toEqual({
      evidence: expect.objectContaining({
        criterionId: "criterion-1",
        runtimeRunId: "run-1",
      }),
      completionDecision: null,
    });
    expect(hasOutstandingMandatoryCriteria).toHaveBeenCalledWith({
      sessionId: "session-1",
      runId: "run-1",
    });
    expect(current.services.completionDecisionService.decide).not.toHaveBeenCalled();
  });

  it("refuses manual evidence after an immutable decision already exists", () => {
    const current = fixture();
    current.services.completionDecisionService.getByRuntimeRunId = vi.fn(() => ({
      id: "decision-1",
    })) as never;
    expect(() =>
      current.invoke(IPC_CHANNELS.goalManualEvidenceSubmit, {
        sessionId: "session-1",
        goalId: "goal-1",
        runId: "run-1",
        expectedGoalRevision: 1,
        expectedAcceptanceContractSha256: "a".repeat(64),
        criterionId: "criterion-1",
        expectedCriterionRevision: 1,
        verdict: "passed",
        summary: "Observed the expected result.",
      }),
    ).toThrow("already exists");
    expect(current.services.manualEvidenceService?.submit).not.toHaveBeenCalled();
  });
});
