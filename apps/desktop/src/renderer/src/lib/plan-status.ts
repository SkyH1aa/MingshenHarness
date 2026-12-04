import type { SessionTodo, SessionView } from "../../../shared/domain";
import type { WorkbenchState } from "../../../shared/workbench";

export function planFocus(planState: WorkbenchState | null, status: SessionView["status"]) {
  if (!planState) return null;
  const { plan, checkpoint } = planState;
  const active = plan.steps.find((step) => step.status === "in_progress");
  if (plan.reviewRequired)
    return { label: "待确认沿用", detail: active?.content ?? "", blocked: true };
  if (plan.paused) return { label: "已暂停", detail: active?.content ?? "", blocked: true };
  const unresolved = plan.activeClaims?.find(
    (claim) => claim.status === "stale" || claim.status === "cancel_requested",
  );
  if (unresolved)
    return {
      label: unresolved.status === "stale" ? "等待核实执行状态" : "正在停止步骤",
      detail:
        plan.steps.find((step) => step.id === unresolved.stepId)?.content ?? unresolved.summary,
      blocked: true,
    };
  if ((status === "interrupted" || status === "error") && checkpoint?.uncertainTools.length) {
    return {
      label: "等待核实工具结果",
      detail: checkpoint.uncertainTools
        .map((item) => item.name)
        .slice(0, 3)
        .join(", "),
      blocked: true,
    };
  }
  if (active)
    return {
      label: planStepState(active, { status }, false).label,
      detail: active.content,
      blocked: status !== "running",
    };
  const pending = plan.steps.filter((step) => step.status === "pending");
  if (!pending.length) return null;
  const done = new Set(
    plan.steps.filter((step) => step.status === "completed").map((step) => step.id),
  );
  const ready = pending.find((step) => step.dependsOn?.every((id) => done.has(id)) ?? true);
  return ready
    ? { label: "下一步", detail: ready.content, blocked: false }
    : { label: "等待依赖步骤", detail: pending[0]?.content ?? "", blocked: true };
}

export function planStepState(
  step: SessionTodo,
  session: Pick<SessionView, "status">,
  paused: boolean,
  reviewRequired = false,
): { label: string; spinning: boolean } {
  if (step.status === "completed") return { label: "已完成", spinning: false };
  if (step.status === "cancelled") return { label: "已取消", spinning: false };
  if (step.status === "pending") return { label: "待开始", spinning: false };
  if (reviewRequired) return { label: "待确认沿用", spinning: false };
  if (paused) return { label: "已暂停", spinning: false };
  if (session.status === "waiting_approval") return { label: "等待用户处理", spinning: false };
  if (session.status === "interrupted") return { label: "已中断", spinning: false };
  if (session.status === "error") return { label: "任务失败", spinning: false };
  if (session.status !== "running") return { label: "待继续", spinning: false };
  return { label: "进行中", spinning: true };
}
