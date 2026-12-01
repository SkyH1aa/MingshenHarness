import { describe, expect, it } from "vitest";
import { StopRequestsController, StopRequestTracker } from "./use-stop-requests";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe("stop request tracking", () => {
  it("deduplicates a run while leaving other runs and sessions independent", () => {
    const tracker = new StopRequestTracker();
    expect(tracker.begin("one", "run-a")).toBe(true);
    expect(tracker.begin("one", "run-a")).toBe(false);
    expect(tracker.begin("one", "run-b")).toBe(true);
    expect(tracker.begin("two", "run-a")).toBe(true);
    expect(tracker.finish("one", "run-a")).toBe(true);
    expect(tracker.has("one", "run-b")).toBe(true);
    expect(tracker.has("two", "run-a")).toBe(true);
  });

  it("allows retry after failure or a terminal event without affecting the next run", () => {
    const tracker = new StopRequestTracker();
    tracker.begin("one", "old");
    tracker.begin("one", "new");
    expect(tracker.finish("one", "old")).toBe(true);
    expect(tracker.finish("one", "old")).toBe(false);
    expect(tracker.has("one", "new")).toBe(true);
    expect(tracker.begin("one", "old")).toBe(true);
  });
});

describe("stop requests across send and runtime events", () => {
  it("transfers an accepted pending stop to its run and clears it on the matching terminal event", async () => {
    const stop = deferred<boolean>();
    const calls: string[] = [];
    const controller = new StopRequestsController({
      stopChatRequest: async (session, key) => {
        calls.push(`${session}:${key}`);
        return stop.promise;
      },
      stopChat: async () => {
        throw new Error("unexpected run stop");
      },
    });
    controller.beginSubmission("session", "key");
    const pending = controller.requestStop("session", "old-run");
    await controller.requestStop("session", "old-run");
    expect(calls).toEqual(["session:key"]);
    controller.endSubmission("session", "key", "new-run");
    expect(controller.stoppingRunId("session")).toBe("new-run");
    controller.observeRun("session", "old-run", false);
    expect(controller.isStopping("session", "new-run")).toBe(true);
    stop.resolve(true);
    await pending;
    controller.observeRun("session", "new-run", false);
    expect(controller.stoppingRunId("session")).toBeUndefined();
  });

  it("does not restore a terminal run when its send receipt or failed stop arrives late", async () => {
    const stop = deferred<boolean>();
    const controller = new StopRequestsController({
      stopChatRequest: () => stop.promise,
      stopChat: async () => true,
    });
    controller.beginSubmission("session", "first");
    const pending = controller.requestStop("session");
    controller.observeRun("session", "done", false);
    controller.endSubmission("session", "first", "done");
    controller.beginSubmission("session", "next");
    stop.reject(new Error("late stop failure"));
    await expect(pending).resolves.toBeUndefined();
    expect(controller.stoppingRunId("session")).toBeUndefined();
    expect(controller.isStopping("session")).toBe(false);
    expect(controller.hasPendingSubmission("session")).toBe(true);
  });

  it("allows retry when a stop fails after the send receipt while preserving another session", async () => {
    const stop = deferred<boolean>();
    const controller = new StopRequestsController({
      stopChatRequest: (session) => (session === "one" ? stop.promise : Promise.resolve(true)),
      stopChat: async () => true,
    });
    controller.beginSubmission("one", "key-1");
    controller.beginSubmission("two", "key-2");
    const failed = controller.requestStop("one");
    await controller.requestStop("two");
    controller.endSubmission("one", "key-1", "run-1");
    stop.reject(new Error("stop failed"));
    await expect(failed).rejects.toThrow("stop failed");
    expect(controller.isStopping("one", "run-1")).toBe(false);
    expect(controller.isStopping("two")).toBe(true);
    await controller.requestStop("one", "run-1");
    expect(controller.isStopping("one", "run-1")).toBe(true);
  });

  it("clears a missing run without stopping or unlocking a newer run", async () => {
    const stop = deferred<boolean>();
    const controller = new StopRequestsController({
      stopChatRequest: async () => true,
      stopChat: (session, run) =>
        session === "one" && run === "old" ? stop.promise : Promise.resolve(true),
    });
    const missing = controller.requestStop("one", "old");
    await controller.requestStop("one", "new");
    stop.resolve(false);
    await expect(missing).rejects.toThrow("already finished");
    expect(controller.isStopping("one", "old")).toBe(false);
    expect(controller.isStopping("one", "new")).toBe(true);
  });
});
