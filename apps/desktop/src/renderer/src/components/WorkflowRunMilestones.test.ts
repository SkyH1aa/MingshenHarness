import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ContextUsageView } from "../../../shared/domain";
import type { QueuedPromptView } from "../../../shared/queued-prompt";
import type { WorkbenchState } from "../../../shared/workbench";
import WorkflowRunMilestones, {
  sameMilestoneProps,
  WorkflowRunMilestoneData,
  type WorkflowRunMilestonesProps,
} from "./WorkflowRunMilestones";

vi.mock("../i18n", () => ({ useLocale: () => "zh-CN" }));

const props: WorkflowRunMilestonesProps = {
  sessionId: "s",
  runState: null,
  context: null,
  queuedPrompts: [],
};
function render(
  overrides: Partial<WorkflowRunMilestonesProps> = {},
  workbench: WorkbenchState | null = null,
) {
  return renderToStaticMarkup(
    createElement(WorkflowRunMilestoneData, { ...props, ...overrides, workbench, locale: "en" }),
  );
}
function plan(): WorkbenchState {
  return {
    plan: {
      revision: 3,
      generation: 1,
      paused: false,
      updatedAt: "2026-12-03T10:00:00Z",
      breakpoints: [],
      steps: [
        {
          id: "verify",
          content: "Verify actual project",
          status: "in_progress",
          priority: "medium",
          updatedAt: "2026-12-03T10:00:00Z",
        },
      ],
    },
    checkpoint: null,
  };
}

describe("Workflow run milestone compositions", () => {
  it("does not invent an initial task, plan, queue, checkpoint, or restore action", () => {
    expect(render()).toBe("");
    expect(renderToStaticMarkup(createElement(WorkflowRunMilestones, props))).toBe("");
    expect(render({}, { ...plan(), plan: { ...plan().plan, steps: [] } })).toBe("");
  });

  it("renders the persisted plan and exact current run with native disclosures", () => {
    const html = render(
      {
        runState: {
          sessionId: "s",
          runId: "real-run",
          startedAt: "2026-12-03T10:00:00Z",
          completedAt: null,
          status: "waiting_approval",
        },
      },
      plan(),
    );
    expect(html).toContain('data-testid="workflow-run-milestones"');
    expect(html).toContain('data-ai-element="task"');
    expect(html).toContain('data-ai-element="plan"');
    expect(html).toContain('data-run-id="real-run"');
    expect(html).toContain('data-plan-revision="3"');
    expect(html).toContain('data-plan-step-id="verify"');
    expect(html).toContain("Awaiting approval");
    expect(html).toContain("Verify actual project");
    expect(html).toContain("<summary");
    expect(html).not.toContain("Manage plan");
    expect(html).not.toContain('data-ai-element="queue"');
  });

  it("pages every plan step without marking hidden steps completed", () => {
    const state = plan();
    const first = state.plan.steps[0];
    if (!first) throw new Error("Missing plan test fixture");
    state.plan.steps = Array.from({ length: 41 }, (_, index) => ({
      ...first,
      id: `step-${index}`,
      content: `Step ${index}`,
      status: "pending",
    }));
    const html = render({}, state);
    expect(html.match(/data-plan-step-id=/g)).toHaveLength(8);
    expect(html).toContain("0/41");
    expect(html).toContain("1 / 6");
    expect(html).toContain("Next");
    expect(html).not.toContain("Completed");
  });

  it("does not confuse an execution settlement record with actual context compaction", () => {
    const state = plan();
    state.checkpoint = {
      runId: "old-run",
      state: "completed",
      updatedAt: "2026-12-03T10:00:00Z",
      lastSafeTool: "read_file",
      lastSafeCallId: "call",
      completedTools: 1,
      uncertainTools: [],
    };
    expect(render({}, state)).not.toContain('data-ai-element="checkpoint"');
    const html = render(
      { context: { sessionId: "s", lastCompactedAt: "2026-12-03T10:00:00Z" } as ContextUsageView },
      state,
    );
    expect(html.match(/data-ai-element="checkpoint"/g)).toHaveLength(1);
    expect(html).toContain('data-checkpoint-scope="context-compaction"');
    expect(html).toContain("not a file checkpoint restore");
    expect(html).not.toContain("ai-checkpoint-trigger");
  });

  it("keeps another session's run and compaction out after navigation", () => {
    const html = render({
      sessionId: "next",
      runState: {
        sessionId: "s",
        runId: "old-run",
        startedAt: "2026-12-03T10:00:00Z",
        completedAt: null,
        status: "running",
      },
      context: { sessionId: "s", lastCompactedAt: "2026-12-03T10:00:00Z" } as ContextUsageView,
    });
    expect(html).toBe("");
  });

  it("keeps the real queue separate from the running task and defers its detail mount", () => {
    const item: QueuedPromptView = {
      id: "queue-real",
      sessionId: "s",
      text: "A real next-turn prompt",
      attachments: [],
      snapshot: {
        agentMode: "code",
        workspacePath: null,
        agentProfileId: "default",
        providerId: null,
        modelId: null,
        permissionMode: "request_approval",
        approvalMode: "manual",
        executionMode: "host",
      },
      changedConfigurationFields: [],
      dispatchState: null,
      canContinue: false,
      continuationBlocker: "session_busy",
      automaticPauseReason: null,
      automaticError: null,
      createdAt: "2026-12-03T10:00:00Z",
      updatedAt: "2026-12-03T10:00:00Z",
    };
    const html = render({
      queuedPrompts: [item, { ...item, id: "elsewhere", sessionId: "other" }],
    });
    expect(html.match(/data-ai-element="queue"/g)).toHaveLength(1);
    expect(html).toContain("Next-turn queue");
    expect(html).not.toContain("A real next-turn prompt");
    expect(html).not.toContain('data-ai-element="task"');
    expect(html).not.toContain("elsewhere");
  });

  it("does not rerender on token-only context updates but retains semantic updates", () => {
    const context = { sessionId: "s", usedTokens: 10, lastCompactedAt: null } as ContextUsageView;
    const before = { ...props, context };
    expect(
      sameMilestoneProps(before, { ...before, context: { ...context, usedTokens: 2000 } }),
    ).toBe(true);
    expect(
      sameMilestoneProps(before, {
        ...before,
        context: { ...context, lastCompactedAt: "2026-12-03T10:00:00Z" },
      }),
    ).toBe(false);
    expect(sameMilestoneProps(before, { ...before, sessionId: "next" })).toBe(false);
    expect(sameMilestoneProps(before, { ...before, onOpenWorkbench: vi.fn() })).toBe(false);
  });
});
