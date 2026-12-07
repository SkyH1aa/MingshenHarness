import { DOMImplementation } from "@xmldom/xmldom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, SessionView } from "../../../shared/domain";
import type {
  ApprovePlanInput,
  PlanApproval,
  PlanApprovalView,
  RevokePlanApprovalInput,
  SetPlanModeInput,
} from "../../../shared/plan-approval";
import type { WorkbenchState } from "../../../shared/workbench";
import type { LivePreviewStore } from "../lib/live-preview-store";
import { TaskWorkbench } from "./TaskWorkbench";

vi.mock("../i18n", () => ({ useLocale: () => "en", tr: (source: string) => source }));
vi.mock("../i18n/index", () => ({ useLocale: () => "en", tr: (source: string) => source }));
vi.mock("../i18n/runtime", () => ({ runtimeText: (source: string) => source }));
vi.mock("./DialogProvider", () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock("./UiPreferences", () => ({ useUiPreferences: () => ({ activeStyle: "simple" }) }));
vi.mock("./OfficeDeliveryPanel", () => ({ OfficeDeliveryPanel: () => null }));
vi.mock("./AgentWorkflowPanel", () => ({ AgentWorkflowPanel: () => null }));
vi.mock("./SubagentOutput", () => ({ SubagentOutput: () => null }));
vi.mock("./ExpandableText", () => ({
  ExpandableText: ({ text }: { text: string }) => createElement("span", null, text),
}));

const digest = "a".repeat(64);
const at = "2026-12-06T00:00:00.000Z";

function workbench(content = "Review the change", revision = 7): WorkbenchState {
  return {
    plan: {
      generation: 3,
      revision,
      paused: false,
      reviewRequired: true,
      updatedAt: at,
      breakpoints: [],
      steps: content
        ? [{ id: "step-1", content, status: "pending", priority: "medium", updatedAt: at }]
        : [],
    },
    checkpoint: null,
  };
}

function approvalView(
  status: PlanApprovalView["gate"]["status"] = "missing",
  mode: "plan" | "autonomous" = "plan",
  revision = 7,
): PlanApprovalView {
  const approval: PlanApproval | null =
    status === "approved" || status === "revoked" || status === "superseded"
      ? {
          schemaVersion: 1,
          sessionId: "session-1",
          generation: 3,
          revision,
          definitionSha256: digest,
          approvalKey: "actual-approval-key",
          status,
          approvedAt: at,
          approvedBy: "user",
          revokedAt: status === "revoked" ? at : null,
          revokedBy: status === "revoked" ? "user" : null,
          reason: null,
        }
      : null;
  return {
    planGeneration: 3,
    planRevision: revision,
    mode: {
      schemaVersion: 1,
      mode,
      updatedAt: at,
      approvedPlanGeneration: mode === "autonomous" && approval ? 3 : null,
      approvedPlanRevision: mode === "autonomous" && approval ? revision : null,
      approvedApprovalKey: mode === "autonomous" && approval ? approval.approvalKey : null,
    },
    gate: {
      allowed: status === "approved" || (status === "missing" && mode === "autonomous"),
      status,
      approval,
      currentApprovalKey: approval?.approvalKey ?? null,
      definitionSha256: digest,
      reason:
        status === "revoked"
          ? "计划审批已撤销。"
          : status === "mismatch"
            ? "计划已变更，旧审批不能用于当前计划。"
            : null,
    },
    approval,
  };
}

function session(id: string): SessionView {
  return {
    id,
    title: id,
    parentSessionId: null,
    providerId: null,
    modelId: null,
    agentProfileId: "agent",
    workspacePath: null,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "full_access",
    executionMode: "host",
    patchOnly: false,
    status: "idle",
    archived: false,
    pinned: false,
    createdAt: at,
    updatedAt: at,
    lastOpenedAt: at,
  };
}

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("TaskWorkbench plan approval", () => {
  let root: Root;
  let body: HTMLBodyElement;
  let active: globalThis.Element | null;
  let listeners: Set<(event: ChatStreamEvent) => void>;
  let current: PlanApprovalView;
  let getWorkbench: ReturnType<typeof vi.fn<(id: string) => Promise<WorkbenchState>>>;
  let getPlanApproval: ReturnType<typeof vi.fn<(id: string) => Promise<PlanApprovalView>>>;
  let setPlanMode: ReturnType<typeof vi.fn<(input: SetPlanModeInput) => Promise<PlanApprovalView>>>;
  let approvePlan: ReturnType<typeof vi.fn<(input: ApprovePlanInput) => Promise<PlanApprovalView>>>;
  let revokePlanApproval: ReturnType<
    typeof vi.fn<(input: RevokePlanApprovalInput) => Promise<PlanApprovalView>>
  >;

  const find = (testId: string) =>
    Array.from(body.getElementsByTagName("*")).find(
      (element) => element.getAttribute("data-testid") === testId,
    );
  const required = (testId: string) => {
    const element = find(testId);
    if (!element) throw new Error(`Missing ${testId}`);
    return element;
  };
  const reactProps = (element: globalThis.Element) => {
    const property = Object.keys(element).find((key) => key.startsWith("__reactProps"));
    if (!property) throw new Error("Element has no React event props");
    const props = (element as unknown as Record<string, Record<string, unknown>>)[property];
    if (!props) throw new Error("Element has no React event props");
    return props;
  };
  const click = async (testId: string) =>
    act(async () => (reactProps(required(testId)).onClick as () => void)());
  const render = async (id = "session-1", docked = true) =>
    act(async () =>
      root.render(
        createElement(TaskWorkbench, {
          session: session(id),
          sessions: [],
          activities: {},
          liveStore: {} as LivePreviewStore,
          docked,
          onSelect: vi.fn(),
          onOpenFile: vi.fn(),
        }),
      ),
    );
  const emit = async (sessionId: string, state: WorkbenchState) =>
    act(async () => {
      for (const listener of listeners) listener({ type: "workbench_updated", sessionId, state });
    });

  beforeEach(async () => {
    active = null;
    listeners = new Set();
    current = approvalView();
    getWorkbench = vi.fn(async () => workbench());
    getPlanApproval = vi.fn(async () => current);
    setPlanMode = vi.fn(async () => (current = approvalView()));
    approvePlan = vi.fn(async () => (current = approvalView("approved", "autonomous")));
    revokePlanApproval = vi.fn(async () => (current = approvalView("revoked", "autonomous")));

    const page = new DOMImplementation().createDocument("http://www.w3.org/1999/xhtml", "html");
    const create = page.createElementNS.bind(page);
    const browser = Object.assign(new EventTarget(), {
      document: page,
      HTMLIFrameElement: class {},
      mingshen: {
        getWorkbench,
        getPlanApproval,
        setPlanMode,
        approvePlan,
        revokePlanApproval,
        listSessionPage: vi.fn(async () => ({ sessions: [], nextCursor: null, total: 0 })),
        onRuntimeEvent: (listener: (event: ChatStreamEvent) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    });
    const prepare = <Target extends globalThis.Element>(element: Target): Target => {
      const target = new EventTarget();
      Object.defineProperties(element, {
        addEventListener: { value: target.addEventListener.bind(target) },
        removeEventListener: { value: target.removeEventListener.bind(target) },
        style: { value: { setProperty: vi.fn(), removeProperty: vi.fn() } },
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

  it.each([
    ["missing", "Approval missing"],
    ["revoked", "Revoked"],
    ["superseded", "Superseded"],
    ["mismatch", "Approval mismatch"],
    ["approved", "Approved"],
  ] as const)("shows the real %s gate status", async (status, label) => {
    current = approvalView(status, status === "approved" ? "autonomous" : "plan");
    await render();
    expect(required("plan-approval").getAttribute("data-approval-status")).toBe(status);
    expect(required("plan-approval").textContent).toContain(label);
  });

  it("does not label an approved, matching plan as still awaiting review", async () => {
    current = approvalView("approved", "autonomous");
    await render();
    expect(required("plan-approval").textContent).toContain("Approved");
    expect(body.textContent).not.toContain("待确认沿用");
  });

  it("keeps Plan mode visible with an empty plan and disables approval", async () => {
    getWorkbench.mockResolvedValue(workbench(""));
    await render("session-1", false);
    const toggle = Array.from(body.getElementsByTagName("button")).find((button) =>
      button.getAttribute("class")?.includes("task-workbench__toggle"),
    );
    if (!toggle) throw new Error("Missing workbench toggle");
    expect(toggle.textContent).toContain("Plan mode");
    await act(async () => (reactProps(toggle).onClick as () => void)());
    expect(required("plan-approval").textContent).toContain("Plan mode");
    expect(required("plan-approval").textContent).toContain("Add a plan step before approval.");
    expect(reactProps(required("approve-plan")).disabled).toBe(true);
  });

  it("enters Plan mode and approves the exact rendered plan and host digest", async () => {
    current = approvalView("missing", "autonomous");
    await render();
    await click("enter-plan-mode");
    expect(setPlanMode).toHaveBeenCalledWith({ sessionId: "session-1", mode: "plan" });
    await click("approve-plan");
    expect(approvePlan).toHaveBeenCalledWith({
      sessionId: "session-1",
      expectedGeneration: 3,
      expectedRevision: 7,
      expectedDefinitionSha256: digest,
    });
    expect(required("plan-approval").textContent).toContain("Approved");
  });

  it("revokes using the actual approval key", async () => {
    current = approvalView("approved", "autonomous");
    await render();
    await click("revoke-plan-approval");
    expect(revokePlanApproval).toHaveBeenCalledWith({
      sessionId: "session-1",
      expectedApprovalKey: "actual-approval-key",
    });
    expect(required("plan-approval").textContent).toContain("Revoked");
    expect(required("plan-approval-reason").textContent).toBe("Plan approval was revoked.");
  });

  it("refreshes both views and preserves the error when approval fails", async () => {
    approvePlan.mockRejectedValueOnce(new Error("Plan changed."));
    await render();
    getWorkbench.mockResolvedValue(workbench("New plan", 8));
    current = approvalView("mismatch", "plan", 8);
    await click("approve-plan");
    expect(body.textContent).toContain("Plan changed.");
    expect(body.textContent).toContain("New plan");
    expect(required("plan-approval").textContent).toContain("Approval mismatch");
    expect(required("plan-approval-reason").textContent).toBe(
      "The plan changed; the previous approval no longer applies.",
    );
    expect(getWorkbench).toHaveBeenCalledTimes(2);
    expect(getPlanApproval).toHaveBeenCalledTimes(2);
  });

  it("retains the last view on refresh failure, disables actions, and retries", async () => {
    await render();
    getPlanApproval.mockRejectedValueOnce(new Error("Read failed."));
    await emit("session-1", workbench());
    expect(required("plan-approval").textContent).toContain("Approval missing");
    expect(required("plan-approval").textContent).toContain("Read failed.");
    expect(reactProps(required("approve-plan")).disabled).toBe(true);
    current = approvalView("revoked");
    await click("retry-plan-approval");
    expect(required("plan-approval").textContent).toContain("Revoked");
    expect(find("retry-plan-approval")).toBeUndefined();
  });

  it("ignores older approval and workbench responses after an event refresh", async () => {
    const oldWorkbench = deferred<WorkbenchState>();
    const oldApproval = deferred<PlanApprovalView>();
    getWorkbench.mockReturnValueOnce(oldWorkbench.promise);
    getPlanApproval.mockReturnValueOnce(oldApproval.promise);
    await render();
    current = approvalView("revoked", "plan", 8);
    getWorkbench.mockResolvedValue(workbench("New plan", 8));
    await emit("session-1", workbench("New plan", 8));
    expect(body.textContent).toContain("New plan");
    expect(required("plan-approval").textContent).toContain("Revoked");
    await act(async () => {
      oldWorkbench.resolve(workbench("Old plan"));
      oldApproval.resolve(approvalView());
    });
    expect(body.textContent).toContain("New plan");
    expect(body.textContent).not.toContain("Old plan");
    expect(required("plan-approval").textContent).toContain("Revoked");
  });

  it("disables approval and refreshes both views when plan and digest revisions differ", async () => {
    const refreshedPlan = deferred<WorkbenchState>();
    const refreshedApproval = deferred<PlanApprovalView>();
    getWorkbench.mockResolvedValueOnce(workbench("Old plan", 7));
    getWorkbench.mockReturnValueOnce(refreshedPlan.promise);
    getPlanApproval.mockResolvedValueOnce(approvalView("missing", "plan", 8));
    getPlanApproval.mockReturnValueOnce(refreshedApproval.promise);
    await render();
    expect(required("plan-scope-mismatch").textContent).toContain("out of sync");
    expect(reactProps(required("approve-plan")).disabled).toBe(true);
    expect(getWorkbench).toHaveBeenCalledTimes(2);
    expect(getPlanApproval).toHaveBeenCalledTimes(2);
    await act(async () => {
      refreshedPlan.resolve(workbench("Current plan", 8));
      refreshedApproval.resolve(approvalView("missing", "plan", 8));
    });
    expect(find("plan-scope-mismatch")).toBeUndefined();
    expect(reactProps(required("approve-plan")).disabled).toBe(false);
    await click("approve-plan");
    expect(approvePlan).toHaveBeenCalledWith({
      sessionId: "session-1",
      expectedGeneration: 3,
      expectedRevision: 8,
      expectedDefinitionSha256: digest,
    });
  });

  it("offers a manual retry when automatic scope synchronization fails", async () => {
    getWorkbench.mockResolvedValueOnce(workbench("Old plan", 7));
    getWorkbench.mockRejectedValueOnce(new Error("Plan refresh failed."));
    getPlanApproval.mockResolvedValue(approvalView("missing", "plan", 8));
    await render();
    expect(body.textContent).toContain("Plan refresh failed.");
    expect(reactProps(required("approve-plan")).disabled).toBe(true);
    expect(getWorkbench).toHaveBeenCalledTimes(2);
    getWorkbench.mockResolvedValue(workbench("Current plan", 8));
    await click("retry-plan-approval");
    expect(find("plan-scope-mismatch")).toBeUndefined();
    expect(reactProps(required("approve-plan")).disabled).toBe(false);
  });

  it("ignores unrelated events and superseded event refreshes", async () => {
    await render();
    const oldRefresh = deferred<PlanApprovalView>();
    getPlanApproval.mockReturnValueOnce(oldRefresh.promise);
    await emit("other-session", workbench("Other plan"));
    expect(getPlanApproval).toHaveBeenCalledTimes(1);
    await emit("session-1", workbench("Earlier event"));
    current = approvalView("mismatch");
    await emit("session-1", workbench("Latest event"));
    await act(async () => oldRefresh.resolve(approvalView("revoked")));
    expect(required("plan-approval").textContent).toContain("Approval mismatch");
    expect(body.textContent).toContain("Latest event");
  });

  it("does not let a late approval operation change the newly selected session", async () => {
    const pending = deferred<PlanApprovalView>();
    approvePlan.mockReturnValueOnce(pending.promise);
    await render("session-1");
    await click("approve-plan");
    current = approvalView("superseded");
    getWorkbench.mockResolvedValue(workbench("Second session plan"));
    await render("session-2");
    await act(async () => pending.resolve(approvalView("approved", "autonomous")));
    expect(body.textContent).toContain("Second session plan");
    expect(required("plan-approval").textContent).toContain("Superseded");
    expect(getPlanApproval.mock.calls.filter(([id]) => id === "session-2")).toHaveLength(1);
  });

  it("rejects late results from a session that has been switched away", async () => {
    const oldWorkbench = deferred<WorkbenchState>();
    const oldApproval = deferred<PlanApprovalView>();
    getWorkbench.mockReturnValueOnce(oldWorkbench.promise);
    getPlanApproval.mockReturnValueOnce(oldApproval.promise);
    await render("session-1");
    current = approvalView("superseded");
    getWorkbench.mockResolvedValue(workbench("Second session plan"));
    await render("session-2");
    await act(async () => {
      oldWorkbench.resolve(workbench("First session plan"));
      oldApproval.resolve(approvalView("approved", "autonomous"));
    });
    expect(body.textContent).toContain("Second session plan");
    expect(body.textContent).not.toContain("First session plan");
    expect(required("plan-approval").textContent).toContain("Superseded");
    expect(listeners.size).toBe(1);
  });
});
