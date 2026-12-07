import { describe, expect, it } from "vitest";
import type { ChatStreamEvent, SessionTodo } from "../../../shared/domain";
import type { SchedulerEvent, SchedulerTask, SchedulerTaskStatus } from "../../../shared/scheduler";
import {
  SCHEDULER_DIAGRAM_LIMIT,
  SCHEDULER_EVENT_PAGE,
  SCHEDULER_PAGE_SIZE,
  SCHEDULER_VIEWS,
  schedulerDeliveryStatusLabel,
  schedulerDuration,
  schedulerEventInvalidates,
  schedulerEventRoute,
  schedulerIntervals,
  schedulerPlanGraph,
  schedulerStatusLabel,
  schedulerStatusTone,
  schedulerTaskName,
  schedulerTime,
  schedulerTools,
} from "./task-scheduler";

const createdAt = "2026-12-04T10:00:00.000Z";
function task(patch: Partial<SchedulerTask> = {}): SchedulerTask {
  return {
    runId: "run-1",
    sessionId: "session-1",
    title: "Inspect repository",
    agentMode: "code",
    mode: "single",
    status: "completed",
    runtimeStatus: "completed",
    completionDecision: {
      id: "decision-run-1",
      deliveryStatus: "delivered",
      reasonCode: "VERIFIED",
      createdAt,
    },
    source: "user",
    agentProfileId: "profile-1",
    agentName: "Reviewer",
    parentSessionId: null,
    parentRunId: null,
    workspacePath: null,
    createdAt,
    startedAt: createdAt,
    updatedAt: "2026-12-04T10:01:00.000Z",
    completedAt: "2026-12-04T10:01:00.000Z",
    durationMs: 60_000,
    terminalReason: null,
    childCount: 0,
    team: null,
    ...patch,
  };
}
function step(id: string, dependsOn?: string[]): SessionTodo {
  return {
    id,
    content: `Step ${id}`,
    status: "pending",
    priority: "medium",
    updatedAt: createdAt,
    ...(dependsOn ? { dependsOn } : {}),
  };
}
function event(id: number, patch: Partial<SchedulerEvent> = {}): SchedulerEvent {
  return {
    id,
    type: "activity",
    createdAt,
    title: `Event ${id}`,
    summary: "Recorded execution event",
    status: "info",
    ...patch,
  };
}
const runtimeEvent = (type: ChatStreamEvent["type"]) => ({ type }) as ChatStreamEvent;

describe("scheduler display bounds and labels", () => {
  it("keeps all eleven views and the explicit page and diagram budgets", () => {
    expect(SCHEDULER_VIEWS).toEqual([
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
    ]);
    expect(new Set(SCHEDULER_VIEWS).size).toBe(11);
    expect(SCHEDULER_PAGE_SIZE).toBe(40);
    expect(SCHEDULER_DIAGRAM_LIMIT).toBe(24);
    expect(SCHEDULER_EVENT_PAGE).toBe(24);
  });

  it.each<readonly [SchedulerTaskStatus, string, string]>([
    ["accepted", "Accepted", "active"],
    ["preparing", "Preparing", "active"],
    ["running", "Running", "active"],
    ["waiting_approval", "Awaiting approval", "waiting"],
    ["waiting_user", "Awaiting your reply", "waiting"],
    ["completed", "Completed", "success"],
    ["partial", "Partially delivered", "warning"],
    ["failed", "Failed", "error"],
    ["interrupted", "Interrupted", "neutral"],
    ["blocked_policy", "Blocked by policy", "error"],
  ])("localizes %s without replacing its real status", (status, english, tone) => {
    expect(schedulerStatusLabel(status, "en")).toBe(english);
    expect(schedulerStatusLabel(status, "zh-CN")).not.toBe(english);
    expect(schedulerStatusTone(status)).toBe(tone);
  });

  it("localizes completion delivery decisions independently from runtime status", () => {
    expect(schedulerDeliveryStatusLabel("delivered", "en")).toBe("Delivered");
    expect(schedulerDeliveryStatusLabel("partial", "en")).toBe("Partially delivered");
    expect(schedulerDeliveryStatusLabel("partial", "zh-CN")).toBe("部分交付");
  });

  it("uses the actual profile name and honest identity fallbacks", () => {
    expect(schedulerTaskName(task())).toBe("Reviewer");
    expect(schedulerTaskName(task({ agentName: "" }))).toBe("profile-1");
    expect(schedulerTaskName(task({ agentName: "", agentProfileId: "" }))).toBe("Mingshen");
  });

  it.each([null, undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1])(
    "does not turn absent or invalid duration %s into a measured value",
    (value) => {
      expect(schedulerDuration(value, "en")).toBe("\u2014");
      expect(schedulerDuration(value, "zh-CN")).toBe("\u2014");
    },
  );

  it("formats reported zero and second, minute and hour boundaries", () => {
    expect(schedulerDuration(0, "en")).toBe("0s");
    expect(schedulerDuration(999, "en")).toBe("0s");
    expect(schedulerDuration(59_999, "en")).toBe("59s");
    expect(schedulerDuration(60_000, "en")).toBe("1m 0s");
    expect(schedulerDuration(3_599_999, "en")).toBe("59m 59s");
    expect(schedulerDuration(3_600_000, "en")).toBe("1h 0m");
    expect(schedulerDuration(7_325_000, "en")).toBe("2h 2m");
    expect(schedulerDuration(61_000, "zh-CN")).toBe("1分1秒");
    expect(schedulerDuration(3_660_000, "zh-CN")).toBe("1时1分");
  });

  it("leaves missing dates unreported and uses locale calendar formatting", () => {
    for (const value of [null, undefined, "", "not-a-date"])
      expect(schedulerTime(value, "en")).toBe("\u2014");
    for (const locale of ["en", "zh-CN"] as const) {
      const expected = new Intl.DateTimeFormat(locale, {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(createdAt));
      expect(schedulerTime(createdAt, locale)).toBe(expected);
      expect(schedulerTime(createdAt, locale)).toBe(expected);
    }
  });
});

describe("scheduler recorded time intervals", () => {
  it("normalizes real timestamps to one finite scale without using duration estimates", () => {
    const result = schedulerIntervals([
      task({ runId: "lead", durationMs: 999_999 }),
      task({
        runId: "child",
        startedAt: "2026-12-04T10:00:30.000Z",
        completedAt: "2026-12-04T10:02:00.000Z",
      }),
    ]);
    expect(result.start).toBe(Date.parse(createdAt));
    expect(result.end).toBe(Date.parse("2026-12-04T10:02:00.000Z"));
    expect(result.intervals).toEqual([
      {
        id: "lead",
        start: Date.parse(createdAt),
        end: Date.parse("2026-12-04T10:01:00.000Z"),
        durationMs: 60_000,
        left: 0,
        width: 50,
      },
      {
        id: "child",
        start: Date.parse("2026-12-04T10:00:30.000Z"),
        end: Date.parse("2026-12-04T10:02:00.000Z"),
        durationMs: 90_000,
        left: 25,
        width: 75,
      },
    ]);
  });

  it("falls back to creation and latest update for unstarted or unfinished records", () => {
    const result = schedulerIntervals([
      task({ startedAt: null, completedAt: null }),
      task({ runId: "bad-start", startedAt: "invalid", completedAt: "invalid" }),
    ]);
    expect(result.intervals.map(({ start, durationMs }) => ({ start, durationMs }))).toEqual([
      { start: Date.parse(createdAt), durationMs: 60_000 },
      { start: Date.parse(createdAt), durationMs: 60_000 },
    ]);
  });

  it("clamps reverse and absent ends and skips invalid starts", () => {
    const result = schedulerIntervals([
      task({ runId: "reverse", completedAt: "2026-12-04T09:00:00.000Z" }),
      task({ runId: "no-end", completedAt: null, updatedAt: "invalid" }),
      task({ runId: "no-start", startedAt: null, createdAt: "invalid" }),
    ]);
    expect(
      result.intervals.map(({ id, durationMs, width, left }) => ({ id, durationMs, width, left })),
    ).toEqual([
      { id: "reverse", durationMs: 0, width: 0, left: 0 },
      { id: "no-end", durationMs: 0, width: 0, left: 0 },
    ]);
    expect(result.start).toBe(result.end);
    expect(JSON.stringify(result)).not.toMatch(/NaN|Infinity|null/);
    expect(schedulerIntervals([])).toEqual({ start: 0, end: 0, intervals: [] });
    expect(schedulerIntervals([task({ startedAt: null, createdAt: "invalid" })])).toEqual({
      start: 0,
      end: 0,
      intervals: [],
    });
  });

  it("never plots more than the first 24 supplied records", () => {
    const result = schedulerIntervals(
      Array.from({ length: 10_000 }, (_, index) => task({ runId: `run-${index}` })),
    );
    expect(result.intervals).toHaveLength(24);
    expect(result.intervals.at(-1)?.id).toBe("run-23");
    for (const interval of result.intervals) {
      for (const value of [
        interval.start,
        interval.end,
        interval.left,
        interval.width,
        interval.durationMs,
      ])
        expect(Number.isFinite(value)).toBe(true);
      expect(interval.left).toBeGreaterThanOrEqual(0);
      expect(interval.width).toBeGreaterThanOrEqual(0);
      expect(interval.left + interval.width).toBeLessThanOrEqual(100);
    }
  });
});

describe("scheduler bounded dependency graphs", () => {
  it("preserves source order and true dependencies, including a parent listed later", () => {
    const steps = [step("review", ["build"]), step("read"), step("build", ["read"])];
    const graph = schedulerPlanGraph(steps);
    expect(graph.nodes.map(({ step: value, column, row }) => [value.id, column, row])).toEqual([
      ["review", 2, 0],
      ["read", 0, 0],
      ["build", 1, 0],
    ]);
    expect(graph.edges).toEqual([
      { from: "build", to: "review" },
      { from: "read", to: "build" },
    ]);
    expect(graph.nodes[0]?.step).toBe(steps[0]);
  });

  it("does not invent sequential dependencies and omits unknown, duplicate and self edges", () => {
    const graph = schedulerPlanGraph([
      step("a", ["a", "missing"]),
      step("b"),
      step("c", ["a", "a", "missing", "c"]),
      step("d"),
    ]);
    expect(graph.edges).toEqual([{ from: "a", to: "c" }]);
    expect(graph.nodes.map(({ step: value, column, row }) => [value.id, column, row])).toEqual([
      ["a", 0, 0],
      ["b", 0, 1],
      ["c", 1, 0],
      ["d", 0, 2],
    ]);
  });

  it("terminates on cyclic recorded dependencies without hiding those relationships", () => {
    const graph = schedulerPlanGraph([step("a", ["b"]), step("b", ["c"]), step("c", ["a"])]);
    expect(graph.nodes).toHaveLength(3);
    expect(graph.edges).toEqual([
      { from: "b", to: "a" },
      { from: "c", to: "b" },
      { from: "a", to: "c" },
    ]);
    for (const node of graph.nodes) {
      expect(Number.isInteger(node.column)).toBe(true);
      expect(node.column).toBeGreaterThanOrEqual(0);
      expect(node.column).toBeLessThan(24);
    }
  });

  it("bounds deep plans before graph layout and omits references outside that slice", () => {
    const steps = Array.from({ length: 10_000 }, (_, index) =>
      step(`step-${index}`, index ? [`step-${index - 1}`] : ["step-9999"]),
    );
    const graph = schedulerPlanGraph(steps);
    expect(graph.nodes).toHaveLength(24);
    expect(graph.edges).toHaveLength(23);
    expect(graph.nodes.at(-1)?.column).toBe(23);
    expect(graph.edges).not.toContainEqual({ from: "step-9999", to: "step-0" });
    expect(schedulerPlanGraph([])).toEqual({ nodes: [], edges: [] });
  });
});

describe("scheduler retained events", () => {
  it("groups reported tool events, not deduplicated calls, and retains the latest event", () => {
    const events = [
      event(1, { toolName: "read_file" }),
      event(2, { toolName: "exec_command" }),
      event(3, { toolName: "read_file", status: "success" }),
      event(4),
      event(5, { toolName: "exec_command", status: "error" }),
    ];
    expect(schedulerTools(events)).toEqual([
      { name: "exec_command", count: 2, latest: events[4] },
      { name: "read_file", count: 2, latest: events[2] },
    ]);
    expect(schedulerTools([])).toEqual([]);
  });

  it("routes actual attention and delegation evidence before generic tool activity", () => {
    expect(schedulerEventRoute(event(1))).toBe("agent");
    expect(schedulerEventRoute(event(2, { toolName: "read_file" }))).toBe("tool");
    for (const type of ["handoff", "agent_team_started", "subagent_spawned", "delegate_task"])
      expect(schedulerEventRoute(event(3, { type, toolName: "delegate" }))).toBe("handoff");
    expect(schedulerEventRoute(event(4, { childSessionId: "child-session" }))).toBe("handoff");
    for (const status of ["warning", "error"] as const)
      expect(
        schedulerEventRoute(
          event(5, { status, childSessionId: "child", toolName: "exec_command" }),
        ),
      ).toBe("attention");
  });

  it.each<ChatStreamEvent["type"]>([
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
    "activity",
  ])("refreshes the projection for %s", (type) => {
    expect(schedulerEventInvalidates(runtimeEvent(type))).toBe(true);
  });

  it.each<ChatStreamEvent["type"]>([
    "assistant_delta",
    "reasoning_delta",
    "context_updated",
    "usage",
    "composer_draft_consumed",
    "queued_prompts_updated",
  ])("does not issue scheduler reads for each %s token or composer event", (type) => {
    expect(schedulerEventInvalidates(runtimeEvent(type))).toBe(false);
  });
});
