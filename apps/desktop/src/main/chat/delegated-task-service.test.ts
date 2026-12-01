import { describe, expect, it, vi } from "vitest";
import {
  DelegatedTaskRegistry,
  type DelegatedTaskResult,
  waitForDelegatedTasks,
} from "./delegated-task-service";

interface Result extends DelegatedTaskResult {
  output: string;
}

function deferred() {
  let resolve!: (result: Result) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<Result>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function add(
  registry: DelegatedTaskRegistry<Result>,
  id: string,
  options: { cancellationSignal?: AbortSignal } = {},
) {
  const pending = deferred();
  registry.add({ id, label: id, startedAt: "2026-11-30T00:00:00.000Z", ...pending, ...options });
  return pending;
}

describe("delegated task registry", () => {
  it("waits for all by default and only claims each completed result once", async () => {
    const registry = new DelegatedTaskRegistry<Result>();
    const first = add(registry, "first");
    const second = add(registry, "second");
    const wait = waitForDelegatedTasks(registry);
    let finished = false;
    void wait.then(() => {
      finished = true;
    });

    first.resolve({ output: "first result", isError: false });
    await Promise.resolve();
    expect(finished).toBe(false);
    expect(registry.get("first")).toMatchObject({ status: "completed", delivered: false });
    second.resolve({ output: "second result", isError: false });
    expect(await wait).toEqual({ readyIds: ["first", "second"], pendingIds: [], timedOut: false });
    expect(registry.claimReady("first")?.result?.output).toBe("first result");
    expect(registry.claimReady("first")).toBeUndefined();
    expect(await registry.wait()).toEqual({
      readyIds: ["second"],
      pendingIds: [],
      timedOut: false,
    });
    expect(registry.waiterCount).toBe(0);
  });

  it("supports any and selected tasks without including tasks added after waiting starts", async () => {
    const registry = new DelegatedTaskRegistry<Result>();
    const first = add(registry, "first");
    const second = add(registry, "second");
    const selected = registry.wait({ taskIds: ["second", "first", "second"], mode: "any" });
    const later = add(registry, "later");
    second.resolve({ output: "done", isError: false, childSessionId: "child" });
    expect(await selected).toEqual({
      readyIds: ["second"],
      pendingIds: ["first"],
      timedOut: false,
    });
    expect(registry.get("second")?.childSessionId).toBe("child");
    expect(registry.claimReady("second")?.status).toBe("completed");
    expect(await registry.wait({ taskIds: [], timeoutMs: 0 })).toEqual({
      readyIds: [],
      pendingIds: [],
      timedOut: false,
    });
    first.resolve({ output: "done", isError: false });
    later.resolve({ output: "done", isError: false });
    await Promise.all([first.promise, later.promise]);
  });

  it("times out without cancelling work and returns partial results", async () => {
    vi.useFakeTimers();
    try {
      const registry = new DelegatedTaskRegistry<Result>();
      const first = add(registry, "first");
      const second = add(registry, "second");
      expect(await registry.wait({ timeoutMs: 0 })).toEqual({
        readyIds: [],
        pendingIds: ["first", "second"],
        timedOut: true,
      });
      const wait = registry.wait({ timeoutMs: 250 });
      first.resolve({ output: "done", isError: false });
      await vi.advanceTimersByTimeAsync(250);
      expect(await wait).toEqual({
        readyIds: ["first"],
        pendingIds: ["second"],
        timedOut: true,
      });
      expect(registry.get("second")?.status).toBe("queued");
      expect(registry.waiterCount).toBe(0);
      second.resolve({ output: "later", isError: false });
      expect(await registry.wait()).toEqual({
        readyIds: ["first", "second"],
        pendingIds: [],
        timedOut: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("removes wait and abort listeners after cancellation and never cancels the task", async () => {
    vi.useFakeTimers();
    try {
      const registry = new DelegatedTaskRegistry<Result>();
      const task = add(registry, "first");
      const controller = new AbortController();
      const remove = vi.spyOn(controller.signal, "removeEventListener");
      const wait = registry.wait({ signal: controller.signal, timeoutMs: 300_000 });
      const error = new Error("wait cancelled");
      expect(registry.waiterCount).toBe(1);
      controller.abort(error);
      await expect(wait).rejects.toBe(error);
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
      expect(registry.waiterCount).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(registry.get("first")?.status).toBe("queued");
      task.resolve({ output: "finished", isError: false });
      expect((await registry.wait()).readyIds).toEqual(["first"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not add promise listeners during repeated waits and removes all waiter subscriptions", async () => {
    vi.useFakeTimers();
    try {
      const registry = new DelegatedTaskRegistry<Result>();
      const task = deferred();
      const then = vi.spyOn(task.promise, "then");
      registry.add({ id: "long", label: "long", startedAt: "now", promise: task.promise });
      expect(then).toHaveBeenCalledTimes(1);
      const waits = Array.from({ length: 100 }, () => registry.wait({ timeoutMs: 5 }));
      expect(registry.waiterCount).toBe(100);
      await vi.advanceTimersByTimeAsync(5);
      expect((await Promise.all(waits)).every((item) => item.timedOut)).toBe(true);
      expect(registry.waiterCount).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(then).toHaveBeenCalledTimes(1);
      task.resolve({ output: "done", isError: false });
      expect((await registry.wait()).readyIds).toEqual(["long"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("only reports cancellation after the task settles, and records rejected tasks", async () => {
    const registry = new DelegatedTaskRegistry<Result>();
    const controller = new AbortController();
    const cancelled = add(registry, "cancelled", { cancellationSignal: controller.signal });
    const rejected = add(registry, "rejected");
    expect(registry.markRunning("cancelled", { sessionId: "child", runId: "child-run" })).toBe(
      true,
    );
    controller.abort();
    expect(await registry.wait({ taskIds: ["cancelled"], timeoutMs: 0 })).toEqual({
      readyIds: [],
      pendingIds: ["cancelled"],
      timedOut: true,
    });
    cancelled.resolve({ output: "cleanup finished", isError: true });
    const error = new Error("child failure");
    rejected.reject(error);
    await registry.wait();
    expect(registry.claimReady("cancelled")).toMatchObject({
      status: "cancelled",
      childSessionId: "child",
      childRunId: "child-run",
    });
    expect(registry.claimReady("rejected")).toMatchObject({ status: "failed", error });
    expect(registry.markRunning("cancelled")).toBe(false);
  });

  it("allows competing waiters but atomically claims delivery once", async () => {
    const registry = new DelegatedTaskRegistry<Result>();
    const task = add(registry, "one");
    const first = registry.wait({ mode: "any" });
    const second = registry.wait({ mode: "any" });
    task.resolve({ output: "done", isError: false });
    expect((await first).readyIds).toEqual(["one"]);
    expect((await second).readyIds).toEqual(["one"]);
    expect(registry.claimReady("one")).toBeDefined();
    expect(registry.claimReady("one")).toBeUndefined();
    expect(registry.waiterCount).toBe(0);
  });

  it("rejects invalid task IDs and out-of-range wait options", async () => {
    const registry = new DelegatedTaskRegistry<Result>();
    add(registry, "one");
    await expect(registry.wait({ taskIds: ["missing"] })).rejects.toThrow("Unknown delegated task");
    for (const timeoutMs of [-1, 300_001, 1.5, Number.NaN])
      await expect(registry.wait({ timeoutMs })).rejects.toThrow("timeout");
    await expect(registry.wait({ mode: "other" as "any" })).rejects.toThrow("mode");
    expect(() => add(registry, "one")).toThrow("already exists");
    const controller = new AbortController();
    controller.abort(new Error("already stopped"));
    await expect(registry.wait({ signal: controller.signal })).rejects.toThrow("already stopped");
    expect(registry.waiterCount).toBe(0);
  });
});
