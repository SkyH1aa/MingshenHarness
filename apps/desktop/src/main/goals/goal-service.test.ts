import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type {
  AcceptanceCriterionInput,
  GoalAcceptanceVerifierKind,
  GoalBudgetInput,
  GoalCreateInput,
  GoalJsonObject,
} from "../../shared/goal";
import { canonicalAcceptanceContract } from "../../shared/goal";
import { GoalError, GoalService, MemoryGoalStore } from "./goal-service";

const FIXED_TIME = new Date("2026-12-05T12:00:00.000Z");

function fixture() {
  let nextId = 0;
  const store = new MemoryGoalStore();
  const service = new GoalService(store, {
    clock: () => new Date(FIXED_TIME),
    idFactory: () => `id-${++nextId}`,
  });
  return { store, service };
}

function criterion(overrides: Partial<AcceptanceCriterionInput> = {}): AcceptanceCriterionInput {
  return {
    statement: "The requested artifact exists.",
    verifierKind: "artifact_exists",
    specJson: { path: "dist/result.txt" },
    mandatory: true,
    ...overrides,
  };
}

function input(
  overrides: Partial<GoalCreateInput> & { budget?: GoalBudgetInput } = {},
): GoalCreateInput {
  return {
    sessionId: "session-1",
    objective: "Deliver a verified result.",
    constraints: ["Preserve existing work."],
    acceptanceCriteria: [criterion()],
    budget: {
      maxSteps: 12,
      maxToolCalls: 30,
      maxRetries: 2,
      maxDurationMs: 60_000,
      maxParallelAgents: 3,
      maxTokens: 50_000,
    },
    ...overrides,
  };
}

function expectGoalError(code: GoalError["code"], action: () => unknown): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(GoalError);
    expect((error as GoalError).code).toBe(code);
    return;
  }
  throw new Error(`Expected ${code}.`);
}

describe("GoalService", () => {
  it("creates a user-confirmed Goal with normalized criteria and strict budgets", () => {
    const { service } = fixture();
    const goal = service.createUserGoal(input());
    expect(goal.goal).toMatchObject({
      id: "id-1",
      sessionId: "session-1",
      status: "active",
      revision: 1,
      createdBy: "user",
      confirmedAt: FIXED_TIME.toISOString(),
    });
    expect(goal.acceptanceCriteria).toEqual([
      expect.objectContaining({
        id: "id-2",
        goalId: "id-1",
        ordinal: 0,
        revision: 1,
        mandatory: true,
      }),
    ]);
    expect(goal.budget).toEqual(input().budget);
    expect(service.listBySession("session-1")).toEqual([goal]);
  });

  it("keeps Agent proposals unconfirmed until an explicit CAS confirmation", () => {
    const { service } = fixture();
    const proposal = service.proposeGoal(input());
    expect(proposal.goal.status).toBe("draft");
    expect(proposal.goal.confirmedAt).toBeNull();
    expectGoalError("GOAL_CONFIRMATION_REQUIRED", () =>
      service.linkRun({
        goalId: proposal.goal.id,
        runtimeRunId: "run-before-confirm",
        relation: "primary",
      }),
    );
    const confirmed = service.confirmProposal(proposal.goal.id, proposal.goal.revision);
    expect(confirmed.goal).toMatchObject({
      status: "active",
      revision: 2,
      confirmedAt: FIXED_TIME.toISOString(),
    });
    expectGoalError("GOAL_REVISION_CONFLICT", () =>
      service.confirmProposal(proposal.goal.id, proposal.goal.revision),
    );
  });

  it("uses CAS for edits and preserves old run contracts after acceptance changes", () => {
    const { service } = fixture();
    const goal = service.createUserGoal(input());
    const oldLink = service.linkRun({
      goalId: goal.goal.id,
      runtimeRunId: "run-old",
      relation: "primary",
    });
    const criterionId = goal.acceptanceCriteria[0]?.id;
    if (!criterionId) throw new Error("Missing fixture criterion.");
    const edited = service.update(goal.goal.id, goal.goal.revision, {
      objective: "Deliver a revised verified result.",
      constraints: ["Preserve existing work."],
      acceptanceCriteria: [
        criterion({
          id: criterionId,
          verifierKind: "artifact_hash",
          specJson: { path: "dist/result.txt", sha256: "a".repeat(64) },
        }),
      ],
      budget: { maxSteps: 24 },
    });
    expect(edited.goal.revision).toBe(2);
    expect(edited.acceptanceCriteria[0]?.revision).toBe(2);
    expect(service.getRunLink("run-old")).toEqual(oldLink);
    expect(oldLink.budgetSnapshot).toEqual(input().budget);
    const newLink = service.linkRun({
      goalId: goal.goal.id,
      runtimeRunId: "run-new",
      relation: "resume",
    });
    expect(newLink.goalRevision).toBe(2);
    expect(newLink.budgetSnapshot).toEqual({
      maxSteps: 24,
      maxToolCalls: null,
      maxRetries: null,
      maxDurationMs: null,
      maxParallelAgents: null,
      maxTokens: null,
    });
    expect(newLink.acceptanceContractSha256).not.toBe(oldLink.acceptanceContractSha256);
    expectGoalError("GOAL_REVISION_CONFLICT", () =>
      service.update(goal.goal.id, goal.goal.revision, {
        objective: goal.goal.objective,
        constraints: goal.goal.constraints,
        acceptanceCriteria: input().acceptanceCriteria,
        budget: goal.budget,
      }),
    );
  });

  it("versions a running Goal target without changing its bound acceptance evidence", () => {
    const { service } = fixture();
    const goal = service.createUserGoal(input());
    const runLink = service.linkRun({
      goalId: goal.goal.id,
      runtimeRunId: "run-target-update",
      relation: "primary",
    });

    const updated = service.updateTarget(goal.goal.id, goal.goal.revision, goal.goal.updatedAt, {
      objective: "Deliver the revised outcome while the run continues.",
      constraints: ["Keep existing user changes.", "Notify the model immediately."],
    });

    expect(updated.goal).toMatchObject({
      objective: "Deliver the revised outcome while the run continues.",
      constraints: ["Keep existing user changes.", "Notify the model immediately."],
      revision: goal.goal.revision + 1,
    });
    expect(updated.goal.updatedAt).not.toBe(goal.goal.updatedAt);
    expect(updated.acceptanceCriteria).toEqual(goal.acceptanceCriteria);
    expect(updated.budget).toEqual(goal.budget);
    const originalRevisionContract = createHash("sha256")
      .update(
        canonicalAcceptanceContract(
          updated.goal.id,
          runLink.goalRevision,
          updated.acceptanceCriteria,
        ),
      )
      .digest("hex");
    expect(originalRevisionContract).toBe(runLink.acceptanceContractSha256);
    expect(service.getRunLink(runLink.runtimeRunId)).toEqual(runLink);
    expect(service.getRunAcceptanceContract(runLink.runtimeRunId)).toBe(
      canonicalAcceptanceContract(goal.goal.id, goal.goal.revision, goal.acceptanceCriteria),
    );
    const newLink = service.linkRun({
      goalId: goal.goal.id,
      runtimeRunId: "run-updated-target",
      relation: "resume",
    });
    expect(newLink.goalRevision).toBe(updated.goal.revision);
    expect(newLink.acceptanceContractSha256).not.toBe(runLink.acceptanceContractSha256);
    expectGoalError("GOAL_REVISION_CONFLICT", () =>
      service.projectCompletionStatus(
        goal.goal.id,
        updated.goal.revision,
        runLink.acceptanceContractSha256,
        "delivered",
      ),
    );
    expectGoalError("GOAL_REVISION_CONFLICT", () =>
      service.updateTarget(goal.goal.id, goal.goal.revision, goal.goal.updatedAt, {
        objective: "A stale competing edit must not overwrite the newer target.",
        constraints: [],
      }),
    );
  });

  it("keeps no-op target edits at the same revision and never reuses a prior target revision", () => {
    const { service } = fixture();
    const goal = service.createUserGoal(input());
    const originalLink = service.linkRun({
      goalId: goal.goal.id,
      runtimeRunId: "run-before-constraint-update",
      relation: "primary",
    });
    const unchanged = service.updateTarget(goal.goal.id, goal.goal.revision, goal.goal.updatedAt, {
      objective: ` ${goal.goal.objective} `,
      constraints: goal.goal.constraints.map((constraint) => ` ${constraint} `),
    });
    expect(unchanged).toEqual(goal);

    const changed = service.updateTarget(goal.goal.id, goal.goal.revision, goal.goal.updatedAt, {
      objective: goal.goal.objective,
      constraints: ["A different constraint."],
    });
    expect(changed.goal.revision).toBe(goal.goal.revision + 1);
    expectGoalError("GOAL_REVISION_CONFLICT", () =>
      service.updateTarget(goal.goal.id, changed.goal.revision, goal.goal.updatedAt, {
        objective: goal.goal.objective,
        constraints: goal.goal.constraints,
      }),
    );
    const restored = service.updateTarget(
      goal.goal.id,
      changed.goal.revision,
      changed.goal.updatedAt,
      { objective: goal.goal.objective, constraints: goal.goal.constraints },
    );
    expect(restored.goal.revision).toBe(goal.goal.revision + 2);
    const restoredLink = service.linkRun({
      goalId: goal.goal.id,
      runtimeRunId: "run-restored-target",
      relation: "resume",
    });
    expect(restoredLink.acceptanceContractSha256).not.toBe(originalLink.acceptanceContractSha256);
    expect(service.getRunLink(originalLink.runtimeRunId)).toEqual(originalLink);
  });

  it("rejects stale or terminal live-target edits", () => {
    const { service } = fixture();
    const goal = service.createUserGoal(input());
    const updated = service.updateTarget(goal.goal.id, goal.goal.revision, goal.goal.updatedAt, {
      objective: "New target.",
      constraints: goal.goal.constraints,
    });
    const revisedContract = service.update(goal.goal.id, updated.goal.revision, {
      objective: updated.goal.objective,
      constraints: updated.goal.constraints,
      acceptanceCriteria: input().acceptanceCriteria,
      budget: updated.budget,
    });
    expectGoalError("GOAL_REVISION_CONFLICT", () =>
      service.updateTarget(goal.goal.id, goal.goal.revision, goal.goal.updatedAt, {
        objective: "Stale target.",
        constraints: [],
      }),
    );
    const terminal = service.projectCompletionStatus(
      goal.goal.id,
      revisedContract.goal.revision,
      createHash("sha256")
        .update(
          canonicalAcceptanceContract(
            revisedContract.goal.id,
            revisedContract.goal.revision,
            revisedContract.acceptanceCriteria,
          ),
        )
        .digest("hex"),
      "delivered",
    );
    expectGoalError("GOAL_STATUS_INVALID", () =>
      service.updateTarget(goal.goal.id, terminal.goal.revision, terminal.goal.updatedAt, {
        objective: "Too late.",
        constraints: [],
      }),
    );
  });

  it("makes run binding idempotent for the same contract and rejects reuse", () => {
    const { service } = fixture();
    const goal = service.createUserGoal(input());
    const first = service.linkRun({
      goalId: goal.goal.id,
      runtimeRunId: "run-1",
      relation: "primary",
    });
    expect(
      service.linkRun({
        goalId: goal.goal.id,
        runtimeRunId: "run-1",
        relation: "primary",
      }),
    ).toEqual(first);
    expectGoalError("GOAL_RUN_CONFLICT", () =>
      service.linkRun({
        goalId: goal.goal.id,
        runtimeRunId: "run-1",
        relation: "verification",
      }),
    );
  });

  it("rejects response-only mixing, missing mandatory criteria and unsafe budgets", () => {
    const { service } = fixture();
    expectGoalError("GOAL_INVALID", () =>
      service.createUserGoal(
        input({
          acceptanceCriteria: [
            criterion({
              verifierKind: "response_only",
              specJson: {},
            }),
            criterion(),
          ],
        }),
      ),
    );
    expectGoalError("GOAL_INVALID", () =>
      service.createUserGoal(input({ acceptanceCriteria: [criterion({ mandatory: false })] })),
    );
    expectGoalError("GOAL_INVALID", () =>
      service.createUserGoal(input({ budget: { maxParallelAgents: 9 } })),
    );
    expectGoalError("GOAL_INVALID", () =>
      service.createUserGoal(input({ budget: { maxDurationMs: 1.5 } })),
    );
  });

  it("rejects mandatory command verifiers without a bounded non-empty command", () => {
    const { service } = fixture();
    for (const specJson of [
      {},
      { command: "" },
      { command: "   " },
      { command: 42 },
      { command: "x".repeat(2_001) },
    ]) {
      expectGoalError("GOAL_INVALID", () =>
        service.createUserGoal(
          input({
            acceptanceCriteria: [
              criterion({
                verifierKind: "command_exit",
                specJson,
              }),
            ],
          }),
        ),
      );
    }
  });

  it("enforces exact verifier parameter shapes for every new Goal", () => {
    const { service } = fixture();
    const cases: Array<{ verifierKind: GoalAcceptanceVerifierKind; specJson: GoalJsonObject }> = [
      { verifierKind: "command_exit", specJson: { command: "pnpm test" } },
      { verifierKind: "test_result", specJson: { command: "npm test" } },
      { verifierKind: "artifact_exists", specJson: { path: "dist/result.txt" } },
      {
        verifierKind: "artifact_hash",
        specJson: { path: "dist/result.txt", sha256: "a".repeat(64) },
      },
      { verifierKind: "artifact_content", specJson: { path: "dist/result.txt", expected: "ok" } },
      { verifierKind: "office_receipt", specJson: { deliveryId: "delivery-1" } },
      { verifierKind: "visual_render", specJson: { deliveryId: "delivery-1", page: 1 } },
      { verifierKind: "manual_confirmation", specJson: {} },
      { verifierKind: "response_only", specJson: {} },
    ];
    for (const { verifierKind, specJson } of cases) {
      const makeInput = (spec: GoalJsonObject) =>
        input({ acceptanceCriteria: [criterion({ verifierKind, specJson: spec })] });
      expect(service.createUserGoal(makeInput(specJson)).acceptanceCriteria[0]?.specJson).toEqual(
        specJson,
      );
      expectGoalError("GOAL_INVALID", () =>
        service.createUserGoal(makeInput({ ...specJson, extra: true })),
      );
      for (const field of Object.keys(specJson)) {
        const missing = Object.fromEntries(
          Object.entries(specJson).filter(([key]) => key !== field),
        );
        expectGoalError("GOAL_INVALID", () => service.createUserGoal(makeInput(missing)));
      }
    }
  });

  it("defaults omitted budget to unlimited and preserves legacy values when editing", () => {
    const { service } = fixture();
    const { budget: _legacyBudget, ...withoutBudget } = input();
    const unlimited = service.createUserGoal(withoutBudget);
    expect(unlimited.budget).toEqual({
      maxSteps: null,
      maxToolCalls: null,
      maxRetries: null,
      maxDurationMs: null,
      maxParallelAgents: null,
      maxTokens: null,
    });
    const legacy = service.createUserGoal(input());
    const edited = service.update(legacy.goal.id, legacy.goal.revision, {
      objective: "Update only the objective and contract.",
      constraints: [],
      acceptanceCriteria: [criterion()],
    });
    expect(edited.budget).toEqual(legacy.budget);
  });

  it("supports a response-only Goal without inventing engineering evidence", () => {
    const { service } = fixture();
    const goal = service.createUserGoal(
      input({
        acceptanceCriteria: [
          criterion({
            verifierKind: "response_only",
            specJson: {},
            mandatory: true,
          }),
        ],
        budget: {},
      }),
    );
    expect(goal.acceptanceCriteria).toHaveLength(1);
    expect(goal.acceptanceCriteria[0]).toMatchObject({
      verifierKind: "response_only",
      mandatory: true,
    });
    expect(goal.budget).toEqual({
      maxSteps: null,
      maxToolCalls: null,
      maxRetries: null,
      maxDurationMs: null,
      maxParallelAgents: null,
      maxTokens: null,
    });
  });

  it("allows disabling retries and subagents while keeping consumption limits positive", () => {
    const { service } = fixture();
    const goal = service.createUserGoal(input({ budget: { maxRetries: 0, maxParallelAgents: 0 } }));
    expect(goal.budget).toMatchObject({ maxRetries: 0, maxParallelAgents: 0 });
    const link = service.linkRun({
      goalId: goal.goal.id,
      runtimeRunId: "run-without-retries-or-subagents",
      relation: "primary",
    });
    expect(link.budgetSnapshot).toEqual(goal.budget);

    for (const field of ["maxSteps", "maxToolCalls", "maxDurationMs", "maxTokens"] as const)
      expectGoalError("GOAL_INVALID", () =>
        service.createUserGoal(input({ budget: { [field]: 0 } })),
      );
    for (const field of ["maxRetries", "maxParallelAgents"] as const)
      expectGoalError("GOAL_INVALID", () =>
        service.createUserGoal(input({ budget: { [field]: -1 } })),
      );
  });

  it("supports pause and resume while blocking edits after a terminal status", () => {
    const { store, service } = fixture();
    const goal = service.createUserGoal(input());
    const paused = service.pause(goal.goal.id, goal.goal.revision);
    expect(paused.goal.status).toBe("paused");
    const resumed = service.resume(goal.goal.id, paused.goal.revision);
    expect(resumed.goal.status).toBe("active");
    const terminal = structuredClone(resumed);
    terminal.goal.status = "delivered";
    terminal.goal.revision = 4;
    expect(store.save(terminal, resumed.goal.revision)).toBe(true);
    expectGoalError("GOAL_STATUS_INVALID", () =>
      service.update(goal.goal.id, terminal.goal.revision, {
        objective: "Must not mutate.",
        constraints: [],
        acceptanceCriteria: input().acceptanceCriteria,
        budget: {},
      }),
    );
  });

  it("projects completion without changing the Goal or contract revision", () => {
    const { service } = fixture();
    const goal = service.createUserGoal(input());
    const link = service.linkRun({
      goalId: goal.goal.id,
      runtimeRunId: "run-projected",
      relation: "primary",
    });

    const projected = service.projectCompletionStatus(
      goal.goal.id,
      goal.goal.revision,
      link.acceptanceContractSha256,
      "delivered",
    );

    expect(projected.goal).toMatchObject({
      status: "delivered",
      revision: goal.goal.revision,
      updatedAt: FIXED_TIME.toISOString(),
    });
    expect(projected.acceptanceCriteria).toEqual(goal.acceptanceCriteria);
    expect(
      service.projectCompletionStatus(
        goal.goal.id,
        goal.goal.revision,
        link.acceptanceContractSha256,
        "delivered",
      ),
    ).toEqual(projected);
  });

  it("rejects completion projections from a stale acceptance contract", () => {
    const { service } = fixture();
    const goal = service.createUserGoal(input());
    const oldLink = service.linkRun({
      goalId: goal.goal.id,
      runtimeRunId: "run-before-edit",
      relation: "primary",
    });
    const criterionId = goal.acceptanceCriteria[0]?.id;
    if (!criterionId) throw new Error("Missing fixture criterion.");
    const edited = service.update(goal.goal.id, goal.goal.revision, {
      objective: goal.goal.objective,
      constraints: goal.goal.constraints,
      acceptanceCriteria: [
        criterion({ id: criterionId, statement: "A revised deliverable exists." }),
      ],
      budget: goal.budget,
    });

    expectGoalError("GOAL_REVISION_CONFLICT", () =>
      service.projectCompletionStatus(
        edited.goal.id,
        edited.goal.revision,
        oldLink.acceptanceContractSha256,
        "delivered",
      ),
    );
  });
});
