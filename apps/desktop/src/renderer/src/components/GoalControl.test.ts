import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CompletionDecision } from "../../../shared/completion-decision";
import type { AcceptanceCriterion, GoalAggregate } from "../../../shared/goal";
import type { GoalCriterionDraft } from "../lib/goal-control";
import {
  GoalCompletionReceipt,
  GoalCompletionReceiptStatus,
  GoalCriteriaEditor,
  GoalManualConfirmation,
  GoalProposalReview,
} from "./GoalControl";

vi.mock("../i18n/index", () => ({
  getLocale: () => "en",
  tr: (source: string) => source,
  useLocale: () => "en",
}));
vi.mock("../i18n/runtime", () => ({ runtimeText: (source: string) => source }));

const decision: CompletionDecision = {
  id: "decision-1",
  runtimeRunId: "run-1",
  sessionId: "session-1",
  goalId: "goal-1",
  runtimeStatus: "completed",
  deliveryStatus: "partial",
  reasonCode: "ACCEPTANCE_INCOMPLETE",
  criteriaSnapshotSha256: "a".repeat(64),
  evidenceSnapshot: {
    schemaVersion: 1,
    criteria: [
      {
        criterionId: "criterion-1",
        criterionRevision: 2,
        mandatory: true,
        verifierKind: "command_exit",
        evidenceId: "evidence-1",
        sourceKind: "verification_receipt",
        sourceRef: "receipt-1",
        verdict: "passed",
        artifactRevision: "revision-1",
        createdAt: "2026-12-05T01:00:00.000Z",
        covered: true,
        issue: null,
      },
      {
        criterionId: "criterion-2",
        criterionRevision: 1,
        mandatory: true,
        verifierKind: "artifact_exists",
        evidenceId: null,
        sourceKind: null,
        sourceRef: null,
        verdict: "missing",
        artifactRevision: null,
        createdAt: null,
        covered: false,
        issue: "No matching artifact evidence",
      },
    ],
    teams: [],
  },
  unresolvedRisks: [
    {
      code: "ARTIFACT_MISSING",
      summary: "The release artifact is not present for this revision.",
    },
  ],
  artifactRevision: "revision-1",
  createdAt: "2026-12-05T01:02:03.000Z",
};

describe("Goal completion receipt", () => {
  it("renders the durable delivery status, reason and mandatory coverage", () => {
    const html = renderToStaticMarkup(
      createElement(GoalCompletionReceipt, { decision, english: true }),
    );
    expect(html).toContain('data-testid="goal-completion-receipt"');
    expect(html).toContain('data-status="partial"');
    expect(html).toContain("Partial");
    expect(html).toContain("Acceptance evidence is incomplete");
    expect(html).toContain("ACCEPTANCE_INCOMPLETE");
    expect(html).toContain("1/2");
    expect(html).toContain("ARTIFACT_MISSING");
    expect(html).toContain("No matching artifact evidence");
    expect(html).toContain(`dateTime="2026-12-05T01:02:03.000Z"`);
  });

  it("does not infer success when no mandatory criteria are covered", () => {
    const failed: CompletionDecision = {
      ...decision,
      deliveryStatus: "blocked",
      reasonCode: "ACCEPTANCE_FAILED",
      unresolvedRisks: [],
      evidenceSnapshot: {
        ...decision.evidenceSnapshot,
        criteria: decision.evidenceSnapshot.criteria.map((criterion) => ({
          ...criterion,
          covered: false,
          verdict: "failed",
        })),
      },
    };
    const html = renderToStaticMarkup(
      createElement(GoalCompletionReceipt, { decision: failed, english: false }),
    );
    expect(html).toContain('data-status="blocked"');
    expect(html).toContain("证据不足");
    expect(html).toContain("验收未通过");
    expect(html).toContain("0/2");
    expect(html).toContain("未覆盖");
    expect(html).not.toContain(">已验收<");
  });

  it("shows a terminal receipt without a Goal selection, including a null goal ID", () => {
    const blockedWithoutGoal: CompletionDecision = {
      ...decision,
      goalId: null,
      runtimeStatus: "blocked_policy",
      deliveryStatus: "blocked",
      reasonCode: "GOAL_BINDING_MISSING",
      unresolvedRisks: [],
    };
    const html = renderToStaticMarkup(
      createElement(GoalCompletionReceiptStatus, {
        runId: "run-1",
        decision: blockedWithoutGoal,
        loading: false,
        error: null,
        english: false,
      }),
    );
    expect(html).toContain('data-testid="goal-completion-receipt"');
    expect(html).toContain('data-status="blocked"');
    expect(html).toContain("证据不足");
    expect(html).toContain("缺少目标绑定");
  });
});

describe("Goal manual confirmation", () => {
  const criterion: AcceptanceCriterion = {
    id: "manual-1",
    goalId: "goal-1",
    statement: "Confirm the exported workbook opens with expected totals.",
    verifierKind: "manual_confirmation",
    specJson: {},
    mandatory: true,
    ordinal: 0,
    revision: 3,
  };

  it("requires an explicit verdict and factual summary", () => {
    const html = renderToStaticMarkup(
      createElement(GoalManualConfirmation, {
        criteria: [criterion],
        busy: false,
        error: null,
        success: null,
        onSubmit: vi.fn(),
        english: true,
      }),
    );
    expect(html).toContain('data-testid="goal-manual-confirmation"');
    expect(html).toContain("Confirm pass");
    expect(html).toContain("Record failure");
    expect(html).toContain("Observed result and evidence");
    expect(html).toContain("disabled");
  });

  it("renders nothing when the Goal has no manual criterion", () => {
    const html = renderToStaticMarkup(
      createElement(GoalManualConfirmation, {
        criteria: [],
        busy: false,
        error: null,
        success: null,
        onSubmit: vi.fn(),
        english: false,
      }),
    );
    expect(html).toBe("");
  });
});

describe("Goal criteria editor", () => {
  it("renders bounded mandatory and verifier fields for every criterion", () => {
    const criteria: GoalCriterionDraft[] = [
      {
        key: "draft-1",
        id: "criterion-1",
        statement: "Focused tests pass",
        verifierKind: "command_exit",
        specJson: '{"command":"pnpm test"}',
        mandatory: true,
      },
      {
        key: "draft-2",
        id: "criterion-2",
        statement: "Release receipt exists",
        verifierKind: "artifact_exists",
        specJson: '{"path":"release.txt"}',
        mandatory: false,
      },
    ];
    const html = renderToStaticMarkup(
      createElement(GoalCriteriaEditor, {
        criteria,
        disabled: false,
        english: true,
        onChange: vi.fn(),
        onAdd: vi.fn(),
        onRemove: vi.fn(),
      }),
    );

    expect(html.match(/data-testid="goal-criterion-row"/g)).toHaveLength(2);
    expect(html).toContain("已添加 {0} 条 · 最多 {1} 条");
    expect(html).toContain("32 条上限");
    expect(html).toContain("普通字段");
    expect(html).toContain("高级 JSON");
    expect(html).toContain("cwd");
    expect(html).toContain("expectExit");
    expect(html).toContain("timeoutMs");
    expect(html).toContain("npm test");
    expect(html).toContain("pnpm run test:unit");
    expect(html).toContain("pytest tests/");
    expect(html).toContain("go test ./...");
    expect(html).toContain("npm run build");
    expect(html).toContain("自定义脚本");
    expect(html).toContain("条上限");
    expect(html).toContain("最多可添加 32 条验收标准");
    expect(html).toContain("必须满足");
    expect(html).toContain("Focused tests pass");
    expect(html).toContain("Release receipt exists");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('data-testid="goal-verifier"');
    expect(html).toContain('data-testid="goal-spec"');
    expect(html).toContain('data-testid="goal-advanced-json"');
    expect(html).toContain('data-testid="goal-spec-command"');
    expect(html).toContain('data-testid="goal-spec-path"');
    expect(html).toContain("退出码 0 还需要有效验证证据");
    expect(html).toContain('data-testid="goal-criterion-remove"');
    expect(html).toContain('data-testid="goal-add-criterion"');
  });
});

describe("Agent proposal review", () => {
  const proposal: GoalAggregate = {
    goal: {
      id: "goal-proposal-1",
      sessionId: "session-1",
      objective: "Deliver a verified proposal preview.",
      constraints: ["Do not start the run before confirmation."],
      status: "draft",
      revision: 6,
      createdBy: "agent_proposal",
      confirmedAt: null,
      createdAt: "2026-12-05T01:00:00.000Z",
      updatedAt: "2026-12-05T01:00:00.000Z",
    },
    acceptanceCriteria: [
      {
        id: "criterion-1",
        goalId: "goal-proposal-1",
        statement: "Focused tests pass.",
        verifierKind: "command_exit",
        specJson: { command: "pnpm test" },
        mandatory: true,
        ordinal: 0,
        revision: 1,
      },
    ],
    budget: {
      maxSteps: 10,
      maxToolCalls: null,
      maxRetries: null,
      maxDurationMs: null,
      maxParallelAgents: null,
      maxTokens: null,
    },
  };

  it("shows the pending proposal, its revision-fenced confirmation and review action", () => {
    const html = renderToStaticMarkup(
      createElement(GoalProposalReview, {
        aggregate: proposal,
        english: true,
        busy: false,
        disabled: false,
        error: null,
        onEdit: vi.fn(),
        onConfirm: vi.fn(),
      }),
    );
    expect(html).toContain('data-testid="goal-proposal-review"');
    expect(html).toContain('data-goal-id="goal-proposal-1"');
    expect(html).toContain('data-revision="6"');
    expect(html).toContain("Agent proposal");
    expect(html).toContain("Awaiting confirmation");
    expect(html).toContain("Deliver a verified proposal preview.");
    expect(html).toContain("Focused tests pass.");
    expect(html).toContain('data-testid="goal-proposal-spec"');
    expect(html).toContain("pnpm test");
    expect(html).toContain('data-testid="goal-proposal-confirm"');
    expect(html).toContain('data-testid="goal-proposal-edit"');
  });

  it("disables repeated confirmation while a request is in flight", () => {
    const html = renderToStaticMarkup(
      createElement(GoalProposalReview, {
        aggregate: proposal,
        english: false,
        busy: true,
        disabled: false,
        error: "Stale proposal revision.",
        onEdit: vi.fn(),
        onConfirm: vi.fn(),
      }),
    );
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("正在确认…");
    expect(html).toContain("Stale proposal revision.");
    expect(html.match(/disabled=""/g)?.length).toBe(2);
  });
});
