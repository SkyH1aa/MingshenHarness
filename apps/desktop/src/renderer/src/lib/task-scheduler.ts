import type { CompletionDeliveryStatus } from "../../../shared/completion-decision";
import type { ChatStreamEvent, SessionTodo } from "../../../shared/domain";
import type { SchedulerEvent, SchedulerTask, SchedulerTaskStatus } from "../../../shared/scheduler";

export const SCHEDULER_PAGE_SIZE = 40;
export const SCHEDULER_DIAGRAM_LIMIT = 24;
export const SCHEDULER_EVENT_PAGE = 24;
export const SCHEDULER_VIEWS = [
  "inbox",
  "fleet",
  "flowchart",
  "branches",
  "crew",
  "flame",
  "graph",
  "handoff",
  "lanes",
  "metro",
  "workloads",
] as const;
export type SchedulerView = (typeof SCHEDULER_VIEWS)[number];
export type SchedulerLocale = "zh-CN" | "en";
export type SchedulerTone = "active" | "waiting" | "warning" | "success" | "error" | "neutral";
const timeFormatters = new Map<SchedulerLocale, Intl.DateTimeFormat>();
const invalidatingEvents = new Set([
  "runtime_run_updated",
  "run_started",
  "run_completed",
  "run_failed",
  "run_interrupted",
  "session_removed",
  "workbench_updated",
  "approval_required",
  "approval_decided",
  "question_required",
  "question_resolved",
  "agent_team_updated",
  "activity",
]);

const runLabels: Record<SchedulerTaskStatus, readonly [string, string]> = {
  accepted: ["已接收", "Accepted"],
  preparing: ["正在准备", "Preparing"],
  running: ["执行中", "Running"],
  waiting_approval: ["等待审批", "Awaiting approval"],
  waiting_user: ["等待回复", "Awaiting your reply"],
  completed: ["已完成", "Completed"],
  partial: ["部分交付", "Partially delivered"],
  failed: ["失败", "Failed"],
  interrupted: ["已中断", "Interrupted"],
  blocked_policy: ["策略阻止", "Blocked by policy"],
};

const deliveryLabels: Record<CompletionDeliveryStatus, readonly [string, string]> = {
  delivered: ["已交付", "Delivered"],
  partial: ["部分交付", "Partially delivered"],
  failed: ["交付失败", "Delivery failed"],
  blocked: ["交付受阻", "Delivery blocked"],
  unknown: ["交付状态未知", "Delivery unknown"],
};

export function schedulerStatusLabel(status: SchedulerTaskStatus, locale: SchedulerLocale): string {
  return runLabels[status][locale === "en" ? 1 : 0];
}

export function schedulerStatusTone(status: SchedulerTaskStatus): SchedulerTone {
  if (["accepted", "preparing", "running"].includes(status)) return "active";
  if (["waiting_approval", "waiting_user"].includes(status)) return "waiting";
  if (status === "completed") return "success";
  if (status === "partial") return "warning";
  if (status === "failed" || status === "blocked_policy") return "error";
  return "neutral";
}

export function schedulerDeliveryStatusLabel(
  status: CompletionDeliveryStatus,
  locale: SchedulerLocale,
): string {
  return deliveryLabels[status][locale === "en" ? 1 : 0];
}

export function schedulerDuration(ms: number | null | undefined, locale: SchedulerLocale): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return "—";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return locale === "en" ? `${seconds}s` : `${seconds}秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60)
    return locale === "en" ? `${minutes}m ${seconds % 60}s` : `${minutes}分${seconds % 60}秒`;
  return locale === "en"
    ? `${Math.floor(minutes / 60)}h ${minutes % 60}m`
    : `${Math.floor(minutes / 60)}时${minutes % 60}分`;
}

export function schedulerTime(value: string | null | undefined, locale: SchedulerLocale): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  let formatter = timeFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    timeFormatters.set(locale, formatter);
  }
  return formatter.format(date);
}

export function schedulerTaskName(task: SchedulerTask): string {
  return task.agentName || task.agentProfileId || "Mingshen";
}

function epoch(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export interface SchedulerInterval {
  id: string;
  start: number;
  end: number;
  left: number;
  width: number;
  durationMs: number;
}

export function schedulerIntervals(tasks: readonly SchedulerTask[]): {
  start: number;
  end: number;
  intervals: SchedulerInterval[];
} {
  const dated = tasks.slice(0, SCHEDULER_DIAGRAM_LIMIT).flatMap((task) => {
    const start = epoch(task.startedAt) ?? epoch(task.createdAt);
    if (start === null) return [];
    const end = Math.max(start, epoch(task.completedAt) ?? epoch(task.updatedAt) ?? start);
    return [{ id: task.runId, start, end, durationMs: end - start }];
  });
  const start = dated.length ? Math.min(...dated.map((item) => item.start)) : 0;
  const end = dated.length ? Math.max(...dated.map((item) => item.end)) : 0;
  const span = Math.max(1, end - start);
  return {
    start,
    end,
    intervals: dated.map((item) => ({
      ...item,
      left: Math.max(0, Math.min(100, ((item.start - start) / span) * 100)),
      width: Math.max(0, Math.min(100, ((item.end - item.start) / span) * 100)),
    })),
  };
}

export interface SchedulerPlanNode {
  step: SessionTodo;
  column: number;
  row: number;
}

export function schedulerPlanGraph(steps: readonly SessionTodo[]): {
  nodes: SchedulerPlanNode[];
  edges: Array<{ from: string; to: string }>;
} {
  const visible = steps.slice(0, SCHEDULER_DIAGRAM_LIMIT);
  const byId = new Map(visible.map((step) => [step.id, step]));
  const depths = new Map<string, number>();
  const depth = (id: string, visiting: Set<string>): number => {
    const known = depths.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    const next = new Set(visiting).add(id);
    const dependencies = (byId.get(id)?.dependsOn ?? []).filter(
      (item) => byId.has(item) && item !== id && !next.has(item),
    );
    const value = dependencies.length
      ? Math.min(
          SCHEDULER_DIAGRAM_LIMIT - 1,
          1 + Math.max(...dependencies.map((item) => depth(item, next))),
        )
      : 0;
    depths.set(id, value);
    return value;
  };
  const rows = new Map<number, number>();
  const nodes = visible.map((step) => {
    const column = depth(step.id, new Set());
    const row = rows.get(column) ?? 0;
    rows.set(column, row + 1);
    return { step, column, row };
  });
  const edges = visible.flatMap((step) =>
    [...new Set(step.dependsOn ?? [])]
      .filter((id) => byId.has(id) && id !== step.id)
      .map((from) => ({ from, to: step.id })),
  );
  return { nodes, edges };
}

export function schedulerTools(events: readonly SchedulerEvent[]): Array<{
  name: string;
  count: number;
  latest: SchedulerEvent;
}> {
  const tools = new Map<string, { name: string; count: number; latest: SchedulerEvent }>();
  for (const event of events) {
    if (!event.toolName) continue;
    const known = tools.get(event.toolName);
    tools.set(event.toolName, {
      name: event.toolName,
      count: (known?.count ?? 0) + 1,
      latest: event,
    });
  }
  return [...tools.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export function schedulerEventRoute(
  event: SchedulerEvent,
): "agent" | "tool" | "handoff" | "attention" {
  if (event.status === "error" || event.status === "warning") return "attention";
  if (event.childSessionId || /handoff|team|subagent|delegate/.test(event.type)) return "handoff";
  return event.toolName ? "tool" : "agent";
}

export function schedulerEventInvalidates(event: ChatStreamEvent): boolean {
  return invalidatingEvents.has(event.type);
}
