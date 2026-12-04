import type { ContextUsageView, SessionRunState, SessionTodo } from "../../../shared/domain";
import type { MingshenDesktopApi } from "../../../shared/ipc";
import type { QueuedPromptView } from "../../../shared/queued-prompt";
import type { RuntimeRunStatus } from "../../../shared/runtime";
import type { SessionPlan, WorkbenchState } from "../../../shared/workbench";

export type MilestoneLocale = "zh-CN" | "en";
type WorkbenchApi = Pick<MingshenDesktopApi, "getWorkbench" | "onRuntimeEvent">;

export type WorkbenchObservation =
  | { state: "loading"; sessionId: string }
  | { state: "ready"; sessionId: string; workbench: WorkbenchState }
  | { state: "failed"; sessionId: string; error: string };

export function observeSessionWorkbench(
  api: WorkbenchApi,
  sessionId: string,
  onChange: (value: WorkbenchObservation) => void,
): () => void {
  let active = true;
  let receivedEvent = false;
  onChange({ state: "loading", sessionId });
  const unsubscribe = api.onRuntimeEvent((event) => {
    if (!active || event.type !== "workbench_updated" || event.sessionId !== sessionId) return;
    receivedEvent = true;
    onChange({ state: "ready", sessionId, workbench: event.state });
  });
  // Subscribe first: a newer persisted event must win over the initial read.
  void Promise.resolve()
    .then(() => (active ? api.getWorkbench(sessionId) : null))
    .then(
      (workbench) => {
        if (active && !receivedEvent && workbench)
          onChange({ state: "ready", sessionId, workbench });
      },
      (cause: unknown) => {
        if (active && !receivedEvent)
          onChange({
            state: "failed",
            sessionId,
            error: cause instanceof Error ? cause.message : String(cause),
          });
      },
    );
  return () => {
    active = false;
    unsubscribe();
  };
}

const runLabels: Record<RuntimeRunStatus, readonly [string, string]> = {
  accepted: ["已接收", "Accepted"],
  preparing: ["正在准备", "Preparing"],
  running: ["执行中", "Running"],
  waiting_approval: ["等待审批", "Awaiting approval"],
  waiting_user: ["等待你的回复", "Awaiting your reply"],
  completed: ["已完成", "Completed"],
  failed: ["失败", "Failed"],
  interrupted: ["已中断", "Interrupted"],
  blocked_policy: ["被策略阻止", "Blocked by policy"],
};

export function milestoneRunLabel(status: RuntimeRunStatus, locale: MilestoneLocale): string {
  return runLabels[status][locale === "en" ? 1 : 0];
}

export function milestoneRunTone(
  status: RuntimeRunStatus | undefined,
): "running" | "error" | "pending" | undefined {
  if (status === "running" || status === "preparing") return "running";
  if (status === "failed" || status === "blocked_policy") return "error";
  if (status && status !== "completed") return "pending";
  return undefined;
}

export function milestonePlanStepLabel(
  step: SessionTodo,
  plan: SessionPlan,
  run: SessionRunState | null,
  locale: MilestoneLocale,
): string {
  const text = (zh: string, en: string) => (locale === "en" ? en : zh);
  if (step.status === "completed") return text("已完成", "Completed");
  if (step.status === "cancelled") return text("已取消", "Cancelled");
  if (plan.reviewRequired) return text("待确认沿用", "Reuse needs confirmation");
  if (plan.paused) return text("已暂停", "Paused");
  const claim = plan.activeClaims?.find(
    (item) =>
      item.stepId === step.id && (item.status === "stale" || item.status === "cancel_requested"),
  );
  if (claim?.status === "stale") return text("等待核实执行状态", "Execution needs verification");
  if (claim) return text("正在停止步骤", "Stopping step");
  if (step.status === "pending") {
    const done = new Set(
      plan.steps.filter((item) => item.status === "completed").map((item) => item.id),
    );
    return step.dependsOn?.some((id) => !done.has(id))
      ? text("等待依赖步骤", "Awaiting dependencies")
      : text("待开始", "Pending");
  }
  if (run?.status === "waiting_approval") return text("等待审批", "Awaiting approval");
  if (run?.status === "waiting_user") return text("等待你的回复", "Awaiting your reply");
  if (run?.status === "failed") return text("任务失败", "Task failed");
  if (run?.status === "interrupted") return text("已中断", "Interrupted");
  if (run?.status === "blocked_policy") return text("被策略阻止", "Blocked by policy");
  return run?.status === "running"
    ? text("进行中", "In progress")
    : text("待继续", "Awaiting continuation");
}

export function sessionMilestoneSources({
  sessionId,
  runState,
  context,
  queuedPrompts,
}: {
  sessionId: string;
  runState: SessionRunState | null;
  context: ContextUsageView | null;
  queuedPrompts: readonly QueuedPromptView[];
}) {
  const compactedAt = context?.sessionId === sessionId ? context.lastCompactedAt : null;
  return {
    run: runState?.sessionId === sessionId ? runState : null,
    queue: queuedPrompts.filter((item) => item.sessionId === sessionId),
    compactedAt: compactedAt && Number.isFinite(Date.parse(compactedAt)) ? compactedAt : null,
  };
}

export function milestoneQueueLabel(item: QueuedPromptView, locale: MilestoneLocale): string {
  const text = (zh: string, en: string) => (locale === "en" ? en : zh);
  if (item.automaticError) return text("发送失败，查看队列", "Send failed; see queue");
  if (item.dispatchState === "sending") return text("正在发送", "Sending");
  if (item.dispatchState === "accepted") return text("已接收", "Accepted");
  if (item.automaticPauseReason) return text("自动发送已暂停", "Automatic send paused");
  if (item.continuationBlocker === "dispatch_pending")
    return text("等待发送回执", "Awaiting send receipt");
  if (item.continuationBlocker === "configuration_changed")
    return text("配置已变更，等待确认", "Configuration changed; confirmation needed");
  if (item.continuationBlocker === "editing") return text("正在编辑", "Being edited");
  if (item.continuationBlocker === "session_archived")
    return text("会话已归档", "Session archived");
  if (item.continuationBlocker === "session_missing")
    return text("会话不可用", "Session unavailable");
  return item.canContinue
    ? text("待发送", "Ready to send")
    : text("等待当前轮次", "Awaiting current turn");
}
