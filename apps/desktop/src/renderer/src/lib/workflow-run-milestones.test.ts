import { describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, ContextUsageView, SessionRunState } from "../../../shared/domain";
import type { QueuedPromptView } from "../../../shared/queued-prompt";
import type { WorkbenchState } from "../../../shared/workbench";
import {
  milestonePlanStepLabel,
  milestoneQueueLabel,
  milestoneRunLabel,
  milestoneRunTone,
  observeSessionWorkbench,
  sessionMilestoneSources,
} from "./workflow-run-milestones";

function workbench(): WorkbenchState {
  return {
    plan: {
      revision: 1,
      generation: 1,
      paused: false,
      updatedAt: "2026-12-03T10:00:00Z",
      steps: [
        {
          id: "a",
          content: "Check project",
          status: "in_progress",
          priority: "medium",
          updatedAt: "2026-12-03T10:00:00Z",
        },
        {
          id: "b",
          content: "Report result",
          status: "pending",
          priority: "low",
          dependsOn: ["a"],
          updatedAt: "2026-12-03T10:00:00Z",
        },
      ],
      breakpoints: [],
    },
    checkpoint: null,
  };
}
function run(status: SessionRunState["status"] = "running"): SessionRunState {
  return {
    sessionId: "s",
    runId: "r",
    startedAt: "2026-12-03T10:00:00Z",
    completedAt: null,
    status,
  };
}
function queued(overrides: Partial<QueuedPromptView> = {}): QueuedPromptView {
  return {
    id: "q",
    sessionId: "s",
    text: "Next real prompt",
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
    ...overrides,
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function observationFixture() {
  const read = deferred<WorkbenchState>();
  let listener!: (event: ChatStreamEvent) => void;
  const unsubscribe = vi.fn();
  const api = {
    getWorkbench: vi.fn(() => read.promise),
    onRuntimeEvent: vi.fn((callback: (event: ChatStreamEvent) => void) => {
      listener = callback;
      return unsubscribe;
    }),
  };
  const onChange = vi.fn();
  const stop = observeSessionWorkbench(api, "s", onChange);
  return {
    api,
    onChange,
    read,
    stop,
    unsubscribe,
    emit: (event: ChatStreamEvent) => listener(event),
  };
}

describe("session workbench observation", () => {
  it("subscribes before reading and resolves a single bounded initial request", async () => {
    const f = observationFixture();
    expect(f.onChange).toHaveBeenCalledExactlyOnceWith({ state: "loading", sessionId: "s" });
    expect(f.api.onRuntimeEvent).toHaveBeenCalledOnce();
    expect(f.api.getWorkbench).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(f.api.getWorkbench).toHaveBeenCalledExactlyOnceWith("s");
    const value = workbench();
    f.read.resolve(value);
    await vi.waitFor(() =>
      expect(f.onChange).toHaveBeenLastCalledWith({
        state: "ready",
        sessionId: "s",
        workbench: value,
      }),
    );
    f.stop();
    expect(f.unsubscribe).toHaveBeenCalledOnce();
  });

  it("ignores every token event and other sessions' workbench events", async () => {
    const f = observationFixture();
    for (let index = 0; index < 1000; index++)
      f.emit({ type: "assistant_delta", sessionId: "s", runId: "r", text: "token" });
    f.emit({ type: "workbench_updated", sessionId: "other", state: workbench() });
    expect(f.onChange).toHaveBeenCalledTimes(1);
    f.stop();
    await Promise.resolve();
    expect(f.api.getWorkbench).not.toHaveBeenCalled();
  });

  it.each(["resolve", "reject"] as const)(
    "a matching event wins over a stale initial %s",
    async (outcome) => {
      const f = observationFixture();
      await Promise.resolve();
      const latest = workbench();
      latest.plan.revision = 9;
      f.emit({ type: "workbench_updated", sessionId: "s", state: latest });
      if (outcome === "resolve") f.read.resolve(workbench());
      else f.read.reject(new Error("old read failed"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(f.onChange).toHaveBeenCalledTimes(2);
      expect(f.onChange).toHaveBeenLastCalledWith({
        state: "ready",
        sessionId: "s",
        workbench: latest,
      });
      f.stop();
    },
  );

  it("does not deliver late reads or retained callbacks after session teardown", async () => {
    const f = observationFixture();
    await Promise.resolve();
    f.stop();
    f.read.resolve(workbench());
    f.emit({ type: "workbench_updated", sessionId: "s", state: workbench() });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(f.onChange).toHaveBeenCalledTimes(1);
  });

  it("reports real failures and supports a fresh retry without inherited event state", async () => {
    const f = observationFixture();
    f.read.reject(new Error("Read denied"));
    await vi.waitFor(() =>
      expect(f.onChange).toHaveBeenLastCalledWith({
        state: "failed",
        sessionId: "s",
        error: "Read denied",
      }),
    );
    f.stop();
    const next = observationFixture();
    next.read.resolve(workbench());
    await vi.waitFor(() =>
      expect(next.onChange).toHaveBeenLastCalledWith(expect.objectContaining({ state: "ready" })),
    );
    next.stop();
  });

  it("reports synchronous read exceptions through the same retryable error surface", async () => {
    const onChange = vi.fn();
    const stop = observeSessionWorkbench(
      {
        getWorkbench: () => {
          throw new Error("IPC read unavailable");
        },
        onRuntimeEvent: () => vi.fn(),
      },
      "s",
      onChange,
    );
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith({
        state: "failed",
        sessionId: "s",
        error: "IPC read unavailable",
      }),
    );
    stop();
  });
});

describe("truthful milestone data", () => {
  it("never carries run, queued messages, or compression across sessions", () => {
    const context = {
      sessionId: "other",
      lastCompactedAt: "2026-12-03T10:00:00Z",
    } as ContextUsageView;
    expect(
      sessionMilestoneSources({
        sessionId: "next",
        runState: run(),
        context,
        queuedPrompts: [queued()],
      }),
    ).toEqual({ run: null, queue: [], compactedAt: null });
    expect(
      sessionMilestoneSources({
        sessionId: "s",
        runState: run(),
        context: { ...context, sessionId: "s", lastCompactedAt: "invalid" },
        queuedPrompts: [queued()],
      }).compactedAt,
    ).toBeNull();
  });

  it("records only a valid actual context compression timestamp", () => {
    const context = { sessionId: "s", lastCompactedAt: "2026-12-03T10:00:00Z" } as ContextUsageView;
    expect(
      sessionMilestoneSources({ sessionId: "s", runState: run(), context, queuedPrompts: [] })
        .compactedAt,
    ).toBe(context.lastCompactedAt);
  });

  it("does not complete unfinished plans when the run is complete", () => {
    const { plan } = workbench();
    const [first, second] = plan.steps;
    if (!first || !second) throw new Error("Missing plan test fixture");
    expect(milestonePlanStepLabel(first, plan, run("completed"), "en")).toBe(
      "Awaiting continuation",
    );
    expect(milestonePlanStepLabel(second, plan, run(), "en")).toBe("Awaiting dependencies");
    expect(milestonePlanStepLabel(first, plan, run("waiting_user"), "zh-CN")).toBe("等待你的回复");
    expect(milestonePlanStepLabel(first, { ...plan, paused: true }, run(), "en")).toBe("Paused");
    expect(
      milestonePlanStepLabel(
        { ...first, status: "completed" },
        { ...plan, paused: true },
        run(),
        "en",
      ),
    ).toBe("Completed");
  });

  it("distinguishes every receipt without presenting accepted work as execution", () => {
    for (const status of [
      "accepted",
      "preparing",
      "running",
      "waiting_approval",
      "waiting_user",
      "completed",
      "failed",
      "interrupted",
      "blocked_policy",
    ] as const) {
      expect(milestoneRunLabel(status, "en")).toBeTruthy();
      expect(milestoneRunLabel(status, "zh-CN")).toBeTruthy();
    }
    expect(milestoneRunTone("accepted")).toBe("pending");
    expect(milestoneRunTone("failed")).toBe("error");
    expect(milestoneRunTone("completed")).toBeUndefined();
    expect(milestoneQueueLabel(queued({ dispatchState: "accepted" }), "en")).toBe("Accepted");
    expect(
      milestoneQueueLabel(queued({ automaticError: "Denied", dispatchState: "accepted" }), "en"),
    ).toContain("failed");
    expect(
      milestoneQueueLabel(queued({ continuationBlocker: "configuration_changed" }), "zh-CN"),
    ).toContain("等待确认");
  });
});
