import { DOMImplementation } from "@xmldom/xmldom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent } from "../../../shared/domain";
import type {
  GoalAggregate,
  GoalCreateInput,
  GoalProposalConfirmationInput,
} from "../../../shared/goal";
import type { PlanApprovalView, SetPlanModeInput } from "../../../shared/plan-approval";
import { GoalControl } from "./GoalControl";

vi.mock("../i18n/index", () => ({
  getLocale: () => "en",
  tr: (source: string) => source,
  useLocale: () => "en",
}));
vi.mock("../i18n/runtime", () => ({ runtimeText: (source: string) => source }));

function goal(id: string, objective: string): GoalAggregate {
  return {
    goal: {
      id,
      sessionId: "session-1",
      objective,
      constraints: [],
      status: "draft",
      revision: 1,
      createdBy: "agent_proposal",
      confirmedAt: null,
      createdAt: "2026-12-06T00:00:00.000Z",
      updatedAt: "2026-12-06T00:00:00.000Z",
    },
    acceptanceCriteria: [
      {
        id: `${id}-criterion`,
        goalId: id,
        statement: "Focused tests pass.",
        verifierKind: "command_exit",
        specJson: { command: "pnpm test" },
        mandatory: true,
        ordinal: 0,
        revision: 1,
      },
    ],
    budget: {
      maxSteps: null,
      maxToolCalls: null,
      maxRetries: null,
      maxDurationMs: null,
      maxParallelAgents: null,
      maxTokens: null,
    },
  };
}

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<Value>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function planView(mode: "autonomous" | "plan"): PlanApprovalView {
  return {
    planGeneration: 1,
    planRevision: 1,
    mode: {
      schemaVersion: 1,
      mode,
      updatedAt: "2026-12-06T00:00:00.000Z",
      approvedPlanGeneration: null,
      approvedPlanRevision: null,
      approvedApprovalKey: null,
    },
    gate: {
      allowed: mode === "autonomous",
      status: "missing",
      approval: null,
      currentApprovalKey: null,
      definitionSha256: null,
      reason: null,
    },
    approval: null,
  };
}

describe("GoalControl runtime refresh", () => {
  let root: Root;
  let body: HTMLBodyElement;
  let active: globalThis.Element | null;
  let runtimeListeners: Set<(event: ChatStreamEvent) => void>;
  let listGoals: ReturnType<typeof vi.fn<(sessionId: string) => Promise<GoalAggregate[]>>>;
  let updateRunningGoal: ReturnType<
    typeof vi.fn<
      (input: {
        sessionId: string;
        goalId: string;
        expectedRevision: number;
        expectedUpdatedAt: string;
        objective: string;
        constraints: string[];
      }) => Promise<GoalAggregate>
    >
  >;
  let onSelectedGoalIdChange: ReturnType<typeof vi.fn<(goalId: string | null) => void>>;
  let createGoal: ReturnType<typeof vi.fn<(input: GoalCreateInput) => Promise<GoalAggregate>>>;
  let proposeGoal: ReturnType<typeof vi.fn<(input: GoalCreateInput) => Promise<GoalAggregate>>>;
  let confirmGoalProposal: ReturnType<
    typeof vi.fn<(input: GoalProposalConfirmationInput) => Promise<GoalAggregate>>
  >;
  let setPlanMode: ReturnType<typeof vi.fn<(input: SetPlanModeInput) => Promise<PlanApprovalView>>>;
  let getPlanApproval: ReturnType<typeof vi.fn<(sessionId: string) => Promise<PlanApprovalView>>>;

  const find = (testId: string) =>
    Array.from(body.getElementsByTagName("*")).find(
      (element) => element.getAttribute("data-testid") === testId,
    ) as HTMLElement | undefined;
  const required = (testId: string) => {
    const element = find(testId);
    if (!element) throw new Error(`Missing ${testId}`);
    return element;
  };
  const reactProps = (element: globalThis.Element) => {
    const property = Object.keys(element).find((key) => key.startsWith("__reactProps"));
    if (!property) throw new Error("Element has no React event props");
    return (element as unknown as Record<string, Record<string, (event?: unknown) => void>>)[
      property
    ] as Record<string, (event?: unknown) => void>;
  };
  const disabled = (element: globalThis.Element) =>
    (reactProps(element) as unknown as { disabled?: boolean }).disabled;
  const render = async (element: ReactElement) => act(async () => root.render(element));
  const goalControl = () =>
    createElement(GoalControl, {
      sessionId: "session-1",
      selectedGoalId: null,
      runId: "run-1",
      runStatus: "running",
      onSelectedGoalIdChange,
    });
  const emit = async (event: ChatStreamEvent) =>
    act(async () => {
      for (const listener of runtimeListeners) listener(event);
    });

  beforeEach(async () => {
    active = null;
    runtimeListeners = new Set();
    listGoals = vi.fn(async () => [goal("goal-existing", "Existing goal")]);
    updateRunningGoal = vi.fn(async (input) => {
      const existing = goal(input.goalId, input.objective);
      return {
        ...existing,
        goal: {
          ...existing.goal,
          constraints: input.constraints,
          revision: input.expectedRevision,
          status: "active",
          createdBy: "user",
          confirmedAt: "2026-12-06T00:00:00.000Z",
          updatedAt: "2026-12-06T00:01:00.000Z",
        },
      };
    });
    onSelectedGoalIdChange = vi.fn();
    createGoal = vi.fn(async () => goal("created-goal", "Created"));
    proposeGoal = vi.fn(async () => goal("auto-proposal", "Drafted objective"));
    confirmGoalProposal = vi.fn(async () => ({
      ...goal("auto-proposal", "Drafted objective"),
      goal: {
        ...goal("auto-proposal", "Drafted objective").goal,
        status: "active",
        confirmedAt: "2026-12-06T00:00:01.000Z",
      },
    }));
    let currentPlanView = planView("autonomous");
    getPlanApproval = vi.fn(async () => currentPlanView);
    setPlanMode = vi.fn(async ({ mode }) => {
      currentPlanView = planView(mode);
      return currentPlanView;
    });

    const page = new DOMImplementation().createDocument("http://www.w3.org/1999/xhtml", "html");
    const create = page.createElementNS.bind(page);
    const browser = Object.assign(new EventTarget(), {
      document: page,
      HTMLIFrameElement: class {},
      mingshen: {
        listGoals,
        updateRunningGoal,
        createGoal,
        proposeGoal,
        confirmGoalProposal,
        getPlanApproval,
        setPlanMode,
        generateGoalContractDraft: vi.fn(async () => ({
          objective: "Drafted objective",
          constraints: ["Keep existing work"],
          acceptanceCriteria: [
            {
              statement: "User inspects the result",
              verifierKind: "manual_confirmation",
              specJson: {},
              mandatory: true,
            },
          ],
          model: { providerId: "provider-1", modelId: "model-1" },
          modelDisplayName: "Fixture model",
        })),
        onRuntimeEvent: (listener: (event: ChatStreamEvent) => void) => {
          runtimeListeners.add(listener);
          return () => runtimeListeners.delete(listener);
        },
      },
    });
    const prepare = <Target extends globalThis.Element>(element: Target): Target => {
      const target = new EventTarget();
      Object.defineProperties(element, {
        addEventListener: { value: target.addEventListener.bind(target) },
        removeEventListener: { value: target.removeEventListener.bind(target) },
        style: { value: { setProperty: vi.fn(), removeProperty: vi.fn() } },
        options: { get: () => element.getElementsByTagName("option") },
        isConnected: { get: () => true },
        getClientRects: { value: () => [{}] },
        focus: { value: () => (active = element) },
        contains: {
          value: (candidate: Node | null) => {
            for (let ancestor = candidate; ancestor; ancestor = ancestor.parentNode)
              if (ancestor === element) return true;
            return false;
          },
        },
      });
      return element;
    };
    Object.defineProperties(page, {
      createElement: {
        value: (tag: string) => prepare(create("http://www.w3.org/1999/xhtml", tag)),
      },
      createElementNS: {
        value: (namespace: string | null, tag: string) => prepare(create(namespace, tag)),
      },
      defaultView: { value: browser },
      activeElement: { get: () => active ?? page.documentElement },
      addEventListener: { value: vi.fn() },
      removeEventListener: { value: vi.fn() },
    });
    body = page.createElement("body");
    Object.defineProperty(page, "body", { value: body });
    page.documentElement.appendChild(body);
    const container = page.createElement("div");
    body.appendChild(container);
    vi.stubGlobal("window", browser);
    vi.stubGlobal("document", page);
    vi.stubGlobal("HTMLElement", container.constructor);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const { createRoot } = await import("react-dom/client");
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("refreshes a matching proposal event without clearing the current list", async () => {
    await render(goalControl());
    await act(async () => reactProps(required("goal-control-trigger")).onClick?.());
    expect(
      Array.from(body.getElementsByTagName("option")).map((option) => option.textContent),
    ).toEqual(["不使用持久目标", "Existing goal · Awaiting confirmation"]);

    const refresh = deferred<GoalAggregate[]>();
    listGoals.mockReturnValueOnce(refresh.promise);
    await emit({
      type: "goal_updated",
      sessionId: "session-1",
      goalId: "goal-proposal",
      reason: "proposed",
    });

    expect(listGoals).toHaveBeenCalledTimes(2);
    expect(required("goal-select").textContent).toContain("Existing goal");
    expect(body.textContent).not.toContain("正在读取目标…");

    await act(async () =>
      refresh.resolve([
        goal("goal-proposal", "Fresh agent proposal"),
        goal("goal-existing", "Existing goal"),
      ]),
    );
    expect(required("goal-select").textContent).toContain("Fresh agent proposal");
    expect(onSelectedGoalIdChange).toHaveBeenCalledWith("goal-proposal");
    expect(runtimeListeners.size).toBe(1);
  });

  it("ignores proposal events for another session", async () => {
    await render(goalControl());
    await emit({
      type: "goal_updated",
      sessionId: "session-2",
      goalId: "goal-other-session",
      reason: "proposed",
    });

    expect(listGoals).toHaveBeenCalledTimes(1);
    expect(onSelectedGoalIdChange).not.toHaveBeenCalled();
  });

  it("saves an automatic contract as a proposal and requires a separate confirmation", async () => {
    const element = (selectedGoalId: string | null) =>
      createElement(GoalControl, {
        sessionId: "session-1",
        selectedGoalId,
        runId: null,
        runStatus: null,
        onSelectedGoalIdChange,
      });
    await render(element(null));
    await act(async () => reactProps(required("goal-control-trigger")).onClick?.());
    await act(async () => reactProps(required("goal-create")).onClick?.());
    await act(async () => reactProps(required("goal-template-auto")).onClick?.());
    await act(async () =>
      reactProps(required("goal-objective")).onChange?.({
        target: { value: "Deliver a result" },
      }),
    );
    await act(async () => reactProps(required("goal-auto-draft")).onClick?.());
    listGoals.mockResolvedValueOnce([goal("auto-proposal", "Drafted objective")]);
    await act(async () =>
      reactProps(required("goal-form")).onSubmit?.({ preventDefault: vi.fn() }),
    );

    expect(proposeGoal).toHaveBeenCalledTimes(1);
    expect(proposeGoal.mock.calls[0]?.[0]).toMatchObject({
      sessionId: "session-1",
      objective: "Drafted objective",
      acceptanceCriteria: [{ verifierKind: "manual_confirmation", specJson: {} }],
    });
    expect(proposeGoal.mock.calls[0]?.[0]).not.toHaveProperty("budget");
    expect(createGoal).not.toHaveBeenCalled();
    expect(confirmGoalProposal).not.toHaveBeenCalled();
    expect(onSelectedGoalIdChange).toHaveBeenCalledWith("auto-proposal");

    await render(element("auto-proposal"));
    expect(find("goal-proposal-review")).toBeDefined();
    await act(async () => reactProps(required("goal-proposal-confirm")).onClick?.());
    expect(confirmGoalProposal).toHaveBeenCalledWith({
      sessionId: "session-1",
      goalId: "auto-proposal",
      expectedRevision: 1,
    });
  });

  it("enters real Plan mode and surfaces an unapproved exit without creating a Goal", async () => {
    await render(
      createElement(GoalControl, {
        sessionId: "session-1",
        selectedGoalId: null,
        runId: null,
        runStatus: null,
        onSelectedGoalIdChange,
      }),
    );
    await act(async () => reactProps(required("goal-control-trigger")).onClick?.());
    await act(async () => reactProps(required("goal-create")).onClick?.());
    await act(async () => reactProps(required("goal-template-plan")).onClick?.());
    expect(setPlanMode).toHaveBeenCalledWith({ sessionId: "session-1", mode: "plan" });
    expect(find("goal-plan-wait")).toBeDefined();

    setPlanMode.mockRejectedValueOnce(new Error("Plan approval is required."));
    await act(async () => reactProps(required("goal-template-goal")).onClick?.());
    expect(setPlanMode).toHaveBeenCalledWith({ sessionId: "session-1", mode: "autonomous" });
    expect(body.textContent).toContain("Plan approval is required.");
    expect(find("goal-plan-wait")).toBeDefined();
    expect(createGoal).not.toHaveBeenCalled();
    expect(proposeGoal).not.toHaveBeenCalled();
    expect(confirmGoalProposal).not.toHaveBeenCalled();
  });

  it("switches from an empty Plan to the Goal template after the backend accepts the exit", async () => {
    await render(
      createElement(GoalControl, {
        sessionId: "session-1",
        selectedGoalId: null,
        runId: null,
        runStatus: null,
        onSelectedGoalIdChange,
      }),
    );
    await act(async () => reactProps(required("goal-control-trigger")).onClick?.());
    await act(async () => reactProps(required("goal-create")).onClick?.());
    await act(async () => reactProps(required("goal-template-plan")).onClick?.());
    expect(find("goal-plan-wait")).toBeDefined();

    await act(async () => reactProps(required("goal-template-goal")).onClick?.());

    expect(setPlanMode).toHaveBeenCalledWith({ sessionId: "session-1", mode: "autonomous" });
    expect(find("goal-plan-wait")).toBeUndefined();
    expect(reactProps(required("goal-criterion"))).toMatchObject({
      value: "交付结果满足目标且用户能够复核",
    });
    expect(createGoal).not.toHaveBeenCalled();
    expect(proposeGoal).not.toHaveBeenCalled();
  });

  it("updates only a running Goal objective and constraints and adopts the returned aggregate", async () => {
    listGoals.mockResolvedValueOnce([
      {
        ...goal("goal-existing", "Existing goal"),
        goal: {
          ...goal("goal-existing", "Existing goal").goal,
          status: "active",
          createdBy: "user",
          confirmedAt: "2026-12-06T00:00:00.000Z",
        },
      },
    ]);
    const element = createElement(GoalControl, {
      sessionId: "session-1",
      selectedGoalId: "goal-existing",
      runId: "run-1",
      runStatus: "running",
      onSelectedGoalIdChange,
    });
    await render(element);
    await act(async () => reactProps(required("goal-control-trigger")).onClick?.());
    await act(async () => reactProps(required("goal-edit")).onClick?.());

    expect(body.textContent).toContain("更新目标并通知当前运行");
    expect(find("goal-criteria")).toBeUndefined();
    const objective = required("goal-objective");
    await act(async () => {
      reactProps(objective).onChange?.({
        target: { value: "A newly steered deliverable" },
      });
    });
    const constraints = required("goal-constraints");
    await act(async () => {
      reactProps(constraints).onChange?.({
        target: { value: "Keep local data\nUpdate the active run" },
      });
    });
    await act(async () => {
      reactProps(required("goal-form")).onSubmit?.({ preventDefault: vi.fn() });
    });

    expect(updateRunningGoal).toHaveBeenCalledWith({
      sessionId: "session-1",
      goalId: "goal-existing",
      expectedRevision: 1,
      expectedUpdatedAt: "2026-12-06T00:00:00.000Z",
      objective: "A newly steered deliverable",
      constraints: ["Keep local data", "Update the active run"],
    });
    expect(body.textContent).toContain("A newly steered deliverable");
  });

  it("keeps live target editing available while other Goal controls remain locked", async () => {
    listGoals.mockResolvedValueOnce([
      {
        ...goal("goal-existing", "Existing goal"),
        goal: {
          ...goal("goal-existing", "Existing goal").goal,
          status: "active",
          createdBy: "user",
          confirmedAt: "2026-12-06T00:00:00.000Z",
        },
      },
    ]);
    await render(
      createElement(GoalControl, {
        sessionId: "session-1",
        selectedGoalId: "goal-existing",
        runId: "run-1",
        runStatus: "running",
        onSelectedGoalIdChange,
        allowRunningTargetEdit: true,
        disabled: true,
      }),
    );

    const trigger = required("goal-control-trigger");
    expect(disabled(trigger)).toBe(false);
    await act(async () => reactProps(trigger).onClick?.());
    expect(disabled(required("goal-create"))).toBe(true);

    const edit = required("goal-edit");
    expect(disabled(edit)).toBe(false);
    await act(async () => reactProps(edit).onClick?.());
    expect(disabled(required("goal-save"))).toBe(false);
    expect(find("goal-criteria")).toBeUndefined();
  });

  it("shows a running Goal update error without closing the edit form", async () => {
    listGoals.mockResolvedValueOnce([
      {
        ...goal("goal-existing", "Existing goal"),
        goal: {
          ...goal("goal-existing", "Existing goal").goal,
          status: "active",
          createdBy: "user",
          confirmedAt: "2026-12-06T00:00:00.000Z",
        },
      },
    ]);
    updateRunningGoal.mockRejectedValueOnce(new Error("Goal revision moved."));
    await render(
      createElement(GoalControl, {
        sessionId: "session-1",
        selectedGoalId: "goal-existing",
        runId: "run-1",
        runStatus: "running",
        onSelectedGoalIdChange,
      }),
    );
    await act(async () => reactProps(required("goal-control-trigger")).onClick?.());
    await act(async () => reactProps(required("goal-edit")).onClick?.());
    const objective = required("goal-objective");
    await act(async () => reactProps(objective).onChange?.({ target: { value: "Stale update" } }));
    await act(async () => {
      reactProps(required("goal-form")).onSubmit?.({
        preventDefault: vi.fn(),
      });
    });
    expect(body.textContent).toContain("Goal revision moved.");
    expect(find("goal-form")).toBeDefined();
  });
});
