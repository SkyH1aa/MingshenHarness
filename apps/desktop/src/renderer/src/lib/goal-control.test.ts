import { describe, expect, it } from "vitest";
import { type GoalAggregate, MAX_GOAL_CRITERIA } from "../../../shared/goal";
import {
  appendGoalCriterion,
  buildGoalCreateInput,
  buildGoalEditInput,
  buildGoalProposalConfirmationInput,
  emptyGoalCriterionDraft,
  emptyGoalDraft,
  goalDisplayStatusLabel,
  goalDraftFromAggregate,
  goalOriginLabel,
  goalSpecValue,
  goalTemplateDraft,
  isGoalPlanAwaitingApproval,
  isPendingAgentProposal,
  removeGoalCriterion,
  updateGoalCriterion,
  updateGoalSpecValue,
} from "./goal-control";

const aggregate: GoalAggregate = {
  goal: {
    id: "goal-1",
    sessionId: "session-1",
    objective: "Ship 1.4.00",
    constraints: ["Local first"],
    status: "active",
    revision: 4,
    createdBy: "user",
    confirmedAt: "2026-12-05T00:00:00.000Z",
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
  },
  acceptanceCriteria: [
    {
      id: "criterion-1",
      goalId: "goal-1",
      statement: "Tests pass",
      verifierKind: "command_exit",
      specJson: { command: "pnpm test" },
      mandatory: true,
      ordinal: 0,
      revision: 2,
    },
    {
      id: "criterion-2",
      goalId: "goal-1",
      statement: "Receipt exists",
      verifierKind: "artifact_exists",
      specJson: { path: "release.txt" },
      mandatory: false,
      ordinal: 1,
      revision: 1,
    },
  ],
  budget: {
    maxSteps: 20,
    maxToolCalls: null,
    maxRetries: 3,
    maxDurationMs: 600_000,
    maxParallelAgents: null,
    maxTokens: null,
  },
};

describe("Goal composer form", () => {
  it("builds every explicit criterion and converts minutes to milliseconds", () => {
    const draft = emptyGoalDraft();
    draft.objective = "  Complete the upgrade  ";
    draft.constraints = " Local data \nLocal data\nNo cloud ";
    draft.criteria = [
      {
        ...emptyGoalCriterionDraft("command_exit"),
        statement: "Focused tests pass",
        specJson: JSON.stringify({ command: "pnpm test" }),
      },
      {
        ...emptyGoalCriterionDraft("artifact_exists"),
        statement: "Release receipt exists",
        specJson: JSON.stringify({ path: "release.txt" }),
        mandatory: false,
      },
    ];

    expect(buildGoalCreateInput("session-1", draft)).toMatchObject({
      sessionId: "session-1",
      objective: "Complete the upgrade",
      constraints: ["Local data", "No cloud"],
      acceptanceCriteria: [
        {
          statement: "Focused tests pass",
          verifierKind: "command_exit",
          mandatory: true,
        },
        {
          statement: "Release receipt exists",
          verifierKind: "artifact_exists",
          mandatory: false,
        },
      ],
    });
  });

  it("round-trips all existing criteria in order and preserves their IDs", () => {
    const draft = goalDraftFromAggregate(aggregate);
    expect(draft.criteria).toHaveLength(2);
    expect(draft.criteria.map((criterion) => criterion.id)).toEqual(["criterion-1", "criterion-2"]);

    const [first, second] = draft.criteria;
    if (!first || !second) throw new Error("Expected two criteria.");
    draft.criteria = [
      {
        ...first,
        statement: "Focused tests pass",
        verifierKind: "test_result",
      },
      {
        ...second,
        statement: "Release receipt is present",
      },
    ];

    expect(buildGoalEditInput(draft).acceptanceCriteria).toEqual([
      {
        id: "criterion-1",
        statement: "Focused tests pass",
        verifierKind: "test_result",
        specJson: { command: "pnpm test" },
        mandatory: true,
      },
      {
        id: "criterion-2",
        statement: "Release receipt is present",
        verifierKind: "artifact_exists",
        specJson: { path: "release.txt" },
        mandatory: false,
      },
    ]);
  });

  it("fences Agent proposal confirmation to the pending draft and its current revision", () => {
    const proposal: GoalAggregate = {
      ...aggregate,
      goal: {
        ...aggregate.goal,
        status: "draft",
        createdBy: "agent_proposal",
        confirmedAt: null,
        revision: 7,
      },
    };
    expect(isPendingAgentProposal(proposal)).toBe(true);
    expect(goalDisplayStatusLabel(proposal, false)).toBe("待确认");
    expect(goalOriginLabel(proposal.goal.createdBy, true)).toBe("Agent proposal");
    expect(buildGoalProposalConfirmationInput(proposal, "session-1")).toEqual({
      sessionId: "session-1",
      goalId: "goal-1",
      expectedRevision: 7,
    });
    expect(() => buildGoalProposalConfirmationInput(proposal, "session-2")).toThrow(
      "不属于当前会话",
    );
    expect(() =>
      buildGoalProposalConfirmationInput(
        {
          ...proposal,
          goal: { ...proposal.goal, status: "active", confirmedAt: "2026-12-05T00:00:00.000Z" },
        },
        "session-1",
      ),
    ).toThrow("已经确认");
  });

  it("supports adding, editing and removing bounded criteria drafts", () => {
    const initial = emptyGoalDraft().criteria;
    const added = appendGoalCriterion(initial, "artifact_exists");
    expect(added).toHaveLength(2);
    const [, addedCriterion] = added;
    if (!addedCriterion) throw new Error("Expected an added criterion.");
    expect(addedCriterion).toMatchObject({
      verifierKind: "artifact_exists",
      mandatory: true,
    });
    expect(addedCriterion.id).toBeUndefined();

    const updated = updateGoalCriterion(added, addedCriterion.key, {
      statement: "Release artifact exists",
      specJson: JSON.stringify({ path: "dist/release.zip" }),
      mandatory: false,
    });
    const [firstUpdated, secondUpdated] = updated;
    if (!firstUpdated || !secondUpdated) throw new Error("Expected two updated criteria.");
    expect(secondUpdated).toMatchObject({
      statement: "Release artifact exists",
      specJson: JSON.stringify({ path: "dist/release.zip" }),
      mandatory: false,
    });

    expect(removeGoalCriterion(updated, firstUpdated.key)).toEqual([secondUpdated]);
    expect(removeGoalCriterion([firstUpdated], firstUpdated.key)).toHaveLength(1);

    let bounded = initial;
    while (bounded.length < MAX_GOAL_CRITERIA) bounded = appendGoalCriterion(bounded);
    expect(appendGoalCriterion(bounded)).toHaveLength(MAX_GOAL_CRITERIA);
  });

  it("rejects malformed criterion JSON before IPC", () => {
    const malformed = emptyGoalDraft();
    malformed.objective = "Valid objective";
    const [malformedCriterion] = malformed.criteria;
    if (!malformedCriterion) throw new Error("Expected a criterion.");
    malformed.criteria = [{ ...malformedCriterion, specJson: "[]" }];
    expect(() => buildGoalCreateInput("session-1", malformed)).toThrow("JSON 对象");
  });

  it("offers built-in Goal and Plan templates without any hard budget", () => {
    const goalTemplate = goalTemplateDraft("goal");
    const planTemplate = goalTemplateDraft("plan");
    expect(goalTemplate.criteria).toHaveLength(1);
    expect(goalTemplate.criteria[0]?.verifierKind).toBe("manual_confirmation");
    expect(planTemplate.objective).toContain("计划");
    expect(planTemplate.constraints).toContain("批准");
    expect(buildGoalCreateInput("session-1", planTemplate)).not.toHaveProperty("budget");
  });

  it("waits only for an unapproved Plan mode gate", () => {
    const mode = {
      schemaVersion: 1 as const,
      mode: "plan" as const,
      updatedAt: "2026-12-06T00:00:00.000Z",
      approvedPlanGeneration: null,
      approvedPlanRevision: null,
      approvedApprovalKey: null,
    };
    expect(
      isGoalPlanAwaitingApproval({
        planGeneration: 1,
        planRevision: 1,
        mode,
        gate: {
          allowed: false,
          status: "missing",
          approval: null,
          currentApprovalKey: null,
          definitionSha256: null,
          reason: "missing",
        },
        approval: null,
      }),
    ).toBe(true);
    expect(
      isGoalPlanAwaitingApproval({
        planGeneration: 1,
        planRevision: 1,
        mode,
        gate: {
          allowed: true,
          status: "approved",
          approval: {
            schemaVersion: 1,
            sessionId: "session-1",
            generation: 1,
            revision: 1,
            definitionSha256: "a".repeat(64),
            approvalKey: "approval-1",
            status: "approved",
            approvedAt: "2026-12-06T00:00:00.000Z",
            approvedBy: "user",
            revokedAt: null,
            revokedBy: null,
            reason: null,
          },
          currentApprovalKey: "approval-1",
          definitionSha256: "a".repeat(64),
          reason: null,
        },
        approval: null,
      }),
    ).toBe(false);
    expect(isGoalPlanAwaitingApproval(null)).toBe(false);
  });

  it("updates ordinary verifier fields while retaining unknown advanced keys", () => {
    const command = {
      ...emptyGoalCriterionDraft("command_exit"),
      specJson: JSON.stringify({ command: "pnpm test", advanced: { keep: true } }),
    };
    const changed = updateGoalSpecValue(command, "command", "pnpm run check");
    expect(JSON.parse(changed)).toEqual({
      command: "pnpm run check",
      advanced: { keep: true },
    });
    expect(goalSpecValue({ ...command, specJson: changed }, "command")).toBe("pnpm run check");

    const page = {
      ...emptyGoalCriterionDraft("visual_render"),
      specJson: JSON.stringify({ page: 2, deliveryId: "delivery-1" }),
    };
    expect(JSON.parse(updateGoalSpecValue(page, "page", "3", "number"))).toMatchObject({
      page: 3,
      deliveryId: "delivery-1",
    });
    expect(() => updateGoalSpecValue(page, "page", "0", "number")).toThrow("正整数");
  });

  it("requires mandatory criteria and prevents response-only mixing", () => {
    const missingMandatory = emptyGoalDraft();
    missingMandatory.objective = "Valid objective";
    const [mandatoryCriterion] = missingMandatory.criteria;
    if (!mandatoryCriterion) throw new Error("Expected a criterion.");
    missingMandatory.criteria = [{ ...mandatoryCriterion, mandatory: false }];
    expect(() => buildGoalCreateInput("session-1", missingMandatory)).toThrow("至少需要一条");

    const mixed = emptyGoalDraft();
    mixed.objective = "Valid objective";
    mixed.criteria = [
      {
        ...emptyGoalCriterionDraft("response_only"),
        statement: "Return a response",
        specJson: "{}",
      },
      {
        ...emptyGoalCriterionDraft("command_exit"),
        statement: "Tests pass",
      },
    ];
    expect(() => buildGoalCreateInput("session-1", mixed)).toThrow("不能与其他验收方式混用");

    const empty = emptyGoalDraft();
    empty.objective = "Valid objective";
    empty.criteria = [];
    expect(() => buildGoalCreateInput("session-1", empty)).toThrow(`1-${MAX_GOAL_CRITERIA}`);
  });
});
