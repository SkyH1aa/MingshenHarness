import { describe, expect, it } from "vitest";
import type { SessionTodo, SessionView } from "../../../shared/domain";
import type { PlanStepClaimView, WorkbenchState } from "../../../shared/workbench";
import { planFocus, planStepState } from "./plan-status";

describe("plan step presentation follows actual execution", () => {
  const step: SessionTodo = {
    id: "current",
    content: "Keep progress",
    status: "in_progress",
    priority: "medium",
    updatedAt: "",
  };
  it.each([
    ["running", false, "进行中", true],
    ["running", true, "已暂停", false],
    ["waiting_approval", false, "等待用户处理", false],
    ["interrupted", false, "已中断", false],
    ["error", false, "任务失败", false],
    ["idle", false, "待继续", false],
  ] as const)(
    "shows %s/paused=%s without changing saved progress",
    (status, paused, label, spinning) => {
      expect(planStepState(step, { status } as SessionView, paused)).toEqual({ label, spinning });
      expect(step.status).toBe("in_progress");
    },
  );
  it.each(["completed", "cancelled", "pending"] as const)("never animates a %s step", (status) => {
    expect(
      planStepState({ ...step, status }, { status: "running" } as SessionView, false).spinning,
    ).toBe(false);
  });
  it("does not animate stale progress while the model decides whether the new request still uses it", () => {
    expect(planStepState(step, { status: "running" } as SessionView, false, true)).toEqual({
      label: "待确认沿用",
      spinning: false,
    });
  });
});

describe("plan focus", () => {
  const step = (id: string, status: SessionTodo["status"], dependsOn?: string[]): SessionTodo => ({
    id,
    content: `Task ${id}`,
    status,
    priority: "medium",
    updatedAt: "",
    ...(dependsOn ? { dependsOn } : {}),
  });
  const state = (steps: SessionTodo[]): WorkbenchState => ({
    plan: { revision: 1, generation: 1, paused: false, updatedAt: "", steps, breakpoints: [] },
    checkpoint: null,
  });

  it("prioritizes pending review and paused plans over the current step", () => {
    const value = state([step("a", "in_progress")]);
    value.plan.reviewRequired = true;
    expect(planFocus(value, "running")).toEqual({
      label: "待确认沿用",
      detail: "Task a",
      blocked: true,
    });
    value.plan.reviewRequired = false;
    value.plan.paused = true;
    expect(planFocus(value, "running")).toEqual({
      label: "已暂停",
      detail: "Task a",
      blocked: true,
    });
  });

  it("distinguishes a running step, uncertain claims and uncertain tool results", () => {
    const value = state([step("a", "in_progress")]);
    expect(planFocus(value, "running")).toEqual({
      label: "进行中",
      detail: "Task a",
      blocked: false,
    });
    value.plan.activeClaims = [{ status: "stale", stepId: "a", summary: "" } as PlanStepClaimView];
    expect(planFocus(value, "running")?.label).toBe("等待核实执行状态");
    value.plan.activeClaims = [
      { status: "cancel_requested", stepId: "a", summary: "" } as PlanStepClaimView,
    ];
    expect(planFocus(value, "running")?.label).toBe("正在停止步骤");
    value.plan.activeClaims = [];
    value.checkpoint = {
      runId: "r",
      state: "interrupted",
      updatedAt: "",
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [{ callId: "c", name: "write_file", state: "executing" }],
    };
    expect(planFocus(value, "interrupted")).toEqual({
      label: "等待核实工具结果",
      detail: "write_file",
      blocked: true,
    });
  });

  it("selects a ready pending step and reports blocked dependencies", () => {
    const value = state([step("a", "pending", ["missing"]), step("b", "pending")]);
    expect(planFocus(value, "idle")).toEqual({ label: "下一步", detail: "Task b", blocked: false });
    value.plan.steps = [step("a", "pending", ["missing"])];
    expect(planFocus(value, "idle")).toEqual({
      label: "等待依赖步骤",
      detail: "Task a",
      blocked: true,
    });
    value.plan.steps = [step("a", "completed")];
    expect(planFocus(value, "idle")).toBeNull();
    expect(planFocus(null, "idle")).toBeNull();
  });
});
