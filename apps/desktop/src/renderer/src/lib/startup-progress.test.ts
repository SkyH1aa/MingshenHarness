import { describe, expect, it, vi } from "vitest";
import { initialStartupProgress, loadStartupTasks } from "./startup-progress";

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("startup progress", () => {
  it("starts all existing tasks in parallel without assuming any completed stage", async () => {
    const task = deferred();
    const tasks = {
      workspace: vi.fn(() => task.promise),
      chats: vi.fn(() => task.promise),
      groups: vi.fn(() => task.promise),
    };
    const onStep = vi.fn();
    expect(initialStartupProgress()).toEqual({
      workspace: "loading",
      chats: "loading",
      groups: "loading",
    });
    const load = loadStartupTasks(tasks, onStep);
    expect(Object.values(tasks).every((run) => run.mock.calls.length === 1)).toBe(true);
    expect(onStep).not.toHaveBeenCalled();
    task.resolve();
    await load;
    expect(onStep).toHaveBeenCalledTimes(3);
  });

  it("marks only settled requests complete, in their actual resolution order", async () => {
    const workspace = deferred();
    const chats = deferred();
    const groups = deferred();
    const onStep = vi.fn();
    const load = loadStartupTasks(
      {
        workspace: () => workspace.promise,
        chats: () => chats.promise,
        groups: () => groups.promise,
      },
      onStep,
    );
    groups.resolve();
    await vi.waitFor(() => expect(onStep.mock.calls).toEqual([["groups", "complete"]]));
    chats.resolve();
    await vi.waitFor(() => expect(onStep.mock.calls.at(-1)).toEqual(["chats", "complete"]));
    workspace.resolve();
    await load;
    expect(onStep.mock.calls.at(-1)).toEqual(["workspace", "complete"]);
  });

  it("preserves the original error for the existing boot error and retry flow", async () => {
    const chats = deferred();
    const error = new Error("catalog unavailable");
    const onStep = vi.fn();
    const load = loadStartupTasks(
      {
        workspace: async () => undefined,
        chats: () => chats.promise,
        groups: async () => undefined,
      },
      onStep,
    );
    const rejected = expect(load).rejects.toBe(error);
    chats.reject(error);
    await rejected;
    expect(onStep).toHaveBeenCalledWith("chats", "error");
    expect(onStep).not.toHaveBeenCalledWith("chats", "complete");
  });

  it("observes synchronous bridge failures without skipping other task starts", async () => {
    const error = new Error("bridge unavailable");
    const chats = vi.fn(async () => undefined);
    const groups = vi.fn(async () => undefined);
    const onStep = vi.fn();
    await expect(
      loadStartupTasks(
        {
          workspace: () => {
            throw error;
          },
          chats,
          groups,
        },
        onStep,
      ),
    ).rejects.toBe(error);
    expect(chats).toHaveBeenCalledOnce();
    expect(groups).toHaveBeenCalledOnce();
    expect(onStep).toHaveBeenCalledWith("workspace", "error");
  });

  it("finishes as soon as real tasks resolve without scheduling artificial waits", async () => {
    const timer = vi.spyOn(globalThis, "setTimeout");
    const onStep = vi.fn();
    try {
      await loadStartupTasks(
        {
          workspace: async () => undefined,
          chats: async () => undefined,
          groups: async () => undefined,
        },
        onStep,
      );
      expect(timer).not.toHaveBeenCalled();
      expect(onStep.mock.calls).toEqual([
        ["workspace", "complete"],
        ["chats", "complete"],
        ["groups", "complete"],
      ]);
    } finally {
      timer.mockRestore();
    }
  });

  it("turns a stalled task into a recoverable startup error and clears its timer", async () => {
    vi.useFakeTimers();
    const stalled = deferred();
    const onStep = vi.fn();
    const load = loadStartupTasks(
      {
        workspace: () => stalled.promise,
        chats: async () => undefined,
        groups: async () => undefined,
      },
      onStep,
      25,
    );
    const rejected = expect(load).rejects.toThrow("Startup task timed out: workspace");
    await vi.advanceTimersByTimeAsync(25);
    await rejected;
    expect(onStep).toHaveBeenCalledWith("workspace", "error");
    expect(vi.getTimerCount()).toBe(0);
    stalled.resolve();
  });
});
