import { describe, expect, it, vi } from "vitest";
import { SessionChoiceQueue, type SessionChoiceValue } from "./use-session-choice";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function choice(level: string | null, revision: string): SessionChoiceValue {
  return { level, revision };
}

function commitGate() {
  const result = deferred<SessionChoiceValue>();
  const started = deferred<void>();
  const commit = vi.fn(() => {
    started.resolve(undefined);
    return result.promise;
  });
  return { ...result, commit, started: started.promise };
}

describe("session choice queue", () => {
  it("rejects snapshots before configuration and ignores unscoped requests", async () => {
    const queue = new SessionChoiceQueue();
    const commit = vi.fn(async () => choice("high", "002"));
    const failure = vi.fn();
    expect(() => queue.snapshot()).toThrow("scope is unavailable");
    expect(() => queue.cancel()).not.toThrow();
    await expect(queue.choose("high", commit, failure)).resolves.toBe(false);
    await expect(queue.replaceModel(commit, failure)).resolves.toBe(false);
    expect(commit).not.toHaveBeenCalled();
    expect(failure).not.toHaveBeenCalled();
    queue.configure("one:model-a", choice(null, "001"));
    expect(queue.snapshot()).toEqual({ level: null, changingModel: false });
  });

  it("publishes the optimistic value synchronously before persistence starts", async () => {
    const queue = new SessionChoiceQueue();
    queue.configure("one:model-a", choice("medium", "001"));
    const gate = commitGate();
    const observed: ReturnType<SessionChoiceQueue["snapshot"]>[] = [];
    const unsubscribe = queue.subscribe(() => observed.push(queue.snapshot()));
    const pending = queue.choose("low", gate.commit, vi.fn());
    expect(queue.snapshot()).toEqual({ level: "low", changingModel: false });
    expect(observed).toEqual([{ level: "low", changingModel: false }]);
    expect(gate.commit).not.toHaveBeenCalled();
    await gate.started;
    gate.resolve(choice("low", "002"));
    await expect(pending).resolves.toBe(true);
    expect(observed.at(-1)).toEqual({ level: "low", changingModel: false });
    unsubscribe();
    queue.configure("one:model-a", choice("high", "003"));
    const count = observed.length;
    await queue.choose("medium", async () => choice("medium", "004"), vi.fn());
    expect(observed).toHaveLength(count);
  });

  it("serializes rapid choices without letting the first receipt roll back the latest value", async () => {
    const queue = new SessionChoiceQueue();
    queue.configure("one:model-a", choice("medium", "001"));
    const first = commitGate();
    const second = commitGate();
    const failure = vi.fn();
    const firstPending = queue.choose("low", first.commit, failure);
    expect(queue.snapshot().level).toBe("low");
    const secondPending = queue.choose("medium", second.commit, failure);
    expect(queue.snapshot().level).toBe("medium");
    await first.started;
    expect(second.commit).not.toHaveBeenCalled();
    queue.configure("one:model-a", choice("low", "002"));
    expect(queue.snapshot().level).toBe("medium");
    first.resolve(choice("low", "002"));
    await expect(firstPending).resolves.toBe(true);
    expect(queue.snapshot().level).toBe("medium");
    await second.started;
    second.resolve(choice("medium", "003"));
    await expect(secondPending).resolves.toBe(true);
    expect(queue.snapshot()).toEqual({ level: "medium", changingModel: false });
    expect(first.commit).toHaveBeenCalledTimes(1);
    expect(second.commit).toHaveBeenCalledTimes(1);
    expect(failure).not.toHaveBeenCalled();
  });

  it.each(["two:model-a", "one:model-b"])(
    "isolates a switched scope %s from old failures and unsent choices",
    async (nextKey) => {
      const queue = new SessionChoiceQueue();
      queue.configure("one:model-a", choice("medium", "001"));
      const first = commitGate();
      const oldFailure = vi.fn();
      const oldRecover = vi.fn(async () => choice("low", "002"));
      const firstPending = queue.choose("low", first.commit, oldFailure, oldRecover);
      const firstOutcome = firstPending.catch((error: unknown) => error);
      await first.started;
      const unsent = vi.fn(async () => choice("high", "003"));
      const unsentPending = queue.choose("high", unsent, oldFailure);
      queue.configure(nextKey, choice("medium", "010"));
      const next = commitGate();
      const nextFailure = vi.fn();
      const nextPending = queue.choose("high", next.commit, nextFailure);
      expect(queue.snapshot().level).toBe("high");
      expect(next.commit).not.toHaveBeenCalled();
      const error = new Error("late failure in the old scope");
      first.reject(error);
      expect(await firstOutcome).toBe(error);
      await expect(unsentPending).resolves.toBe(false);
      expect(unsent).not.toHaveBeenCalled();
      expect(oldFailure).not.toHaveBeenCalled();
      expect(oldRecover).not.toHaveBeenCalled();
      expect(queue.snapshot().level).toBe("high");
      await next.started;
      next.resolve(choice("high", "011"));
      await expect(nextPending).resolves.toBe(true);
      expect(queue.snapshot()).toEqual({ level: "high", changingModel: false });
      expect(nextFailure).not.toHaveBeenCalled();
    },
  );

  it("cancels unsent work and ignores a late successful receipt from the cancelled scope", async () => {
    const queue = new SessionChoiceQueue();
    queue.configure("one:model-a", choice("medium", "001"));
    const first = commitGate();
    const failure = vi.fn();
    const firstPending = queue.choose("low", first.commit, failure);
    await first.started;
    const unsent = vi.fn(async () => choice("high", "003"));
    const unsentPending = queue.choose("high", unsent, failure);
    queue.cancel();
    expect(queue.snapshot()).toEqual({ level: "medium", changingModel: false });
    first.resolve(choice("low", "002"));
    await expect(firstPending).resolves.toBe(true);
    await expect(unsentPending).resolves.toBe(false);
    expect(queue.snapshot()).toEqual({ level: "medium", changingModel: false });
    expect(unsent).not.toHaveBeenCalled();
    expect(failure).not.toHaveBeenCalled();
  });

  it("ignores recovery that finishes after the user switches to another scope", async () => {
    const queue = new SessionChoiceQueue();
    queue.configure("one:model-a", choice("medium", "001"));
    const recovery = deferred<SessionChoiceValue>();
    const recoveryStarted = deferred<void>();
    const failure = vi.fn();
    const error = new Error("old receipt failed");
    const pending = queue.choose(
      "low",
      async () => {
        throw error;
      },
      failure,
      () => {
        recoveryStarted.resolve(undefined);
        return recovery.promise;
      },
    );
    const outcome = pending.catch((reason: unknown) => reason);
    await recoveryStarted.promise;
    queue.configure("two:model-a", choice("high", "010"));
    recovery.resolve(choice("low", "011"));
    expect(await outcome).toBe(error);
    expect(queue.snapshot()).toEqual({ level: "high", changingModel: false });
    expect(failure).not.toHaveBeenCalled();
  });

  it("keeps a newer optimistic choice queued when an earlier request fails", async () => {
    const queue = new SessionChoiceQueue();
    queue.configure("one:model-a", choice("medium", "001"));
    const first = commitGate();
    const failure = vi.fn();
    const firstPending = queue.choose("low", first.commit, failure);
    const outcome = firstPending.catch((reason: unknown) => reason);
    await first.started;
    const next = commitGate();
    const nextPending = queue.choose("high", next.commit, vi.fn());
    const error = new Error("earlier request failed");
    first.reject(error);
    expect(await outcome).toBe(error);
    expect(queue.snapshot().level).toBe("high");
    expect(failure).toHaveBeenCalledExactlyOnceWith(error);
    await next.started;
    next.resolve(choice("high", "002"));
    await expect(nextPending).resolves.toBe(true);
    expect(queue.snapshot()).toEqual({ level: "high", changingModel: false });
  });

  it("restores the latest confirmed value after a failed latest choice and accepts a retry", async () => {
    const queue = new SessionChoiceQueue();
    queue.configure("one:model-a", choice("medium", "001"));
    await queue.choose("low", async () => choice("low", "002"), vi.fn());
    const failure = vi.fn();
    const error = new Error("choice failed");
    const pending = queue.choose(
      "high",
      async () => {
        throw error;
      },
      failure,
    );
    expect(queue.snapshot().level).toBe("high");
    await expect(pending).rejects.toBe(error);
    expect(queue.snapshot()).toEqual({ level: "low", changingModel: false });
    expect(failure).toHaveBeenCalledExactlyOnceWith(error);
    await expect(
      queue.choose("medium", async () => choice("medium", "003"), vi.fn()),
    ).resolves.toBe(true);
    expect(queue.snapshot().level).toBe("medium");
  });

  it("recovers the persisted choice on failure before restoring the displayed value", async () => {
    const queue = new SessionChoiceQueue();
    queue.configure("one:model-a", choice("medium", "001"));
    const recovery = deferred<SessionChoiceValue>();
    const failure = vi.fn();
    const error = new Error("receipt was lost");
    const recover = vi.fn(() => recovery.promise);
    const pending = queue.choose(
      "low",
      async () => {
        throw error;
      },
      failure,
      recover,
    );
    const outcome = pending.catch((reason: unknown) => reason);
    await Promise.resolve();
    await Promise.resolve();
    expect(recover).toHaveBeenCalledTimes(1);
    expect(queue.snapshot().level).toBe("low");
    expect(failure).not.toHaveBeenCalled();
    recovery.resolve(choice("high", "002"));
    expect(await outcome).toBe(error);
    expect(queue.snapshot()).toEqual({ level: "high", changingModel: false });
    expect(failure).toHaveBeenCalledExactlyOnceWith(error);
  });

  it.each(["missing", "failed"])(
    "preserves the last confirmation when recovery is %s",
    async (mode) => {
      const queue = new SessionChoiceQueue();
      queue.configure("one:model-a", choice("medium", "003"));
      const error = new Error("choice failed");
      const failure = vi.fn();
      const recover = vi.fn(async () => {
        if (mode === "failed") throw new Error("recovery failed");
        return null;
      });
      await expect(
        queue.choose(
          "low",
          async () => {
            throw error;
          },
          failure,
          recover,
        ),
      ).rejects.toBe(error);
      expect(queue.snapshot()).toEqual({ level: "medium", changingModel: false });
      expect(failure).toHaveBeenCalledExactlyOnceWith(error);
    },
  );

  it("does not replace a newer confirmation with an older configured revision", async () => {
    const queue = new SessionChoiceQueue();
    queue.configure("one:model-a", choice("medium", "001"));
    await queue.choose("high", async () => choice("high", "003"), vi.fn());
    queue.configure("one:model-a", choice("low", "002"));
    expect(queue.snapshot()).toEqual({ level: "high", changingModel: false });
    queue.configure("one:model-a", choice("medium", "004"));
    expect(queue.snapshot()).toEqual({ level: "medium", changingModel: false });
  });

  it("does not replace a newer confirmation with an older successful receipt", async () => {
    const queue = new SessionChoiceQueue();
    queue.configure("one:model-a", choice("medium", "003"));
    await queue.choose("high", async () => choice("low", "002"), vi.fn());
    expect(queue.snapshot()).toEqual({ level: "medium", changingModel: false });
  });

  it("does not replace a newer confirmation with an older recovery revision", async () => {
    const queue = new SessionChoiceQueue();
    queue.configure("one:model-a", choice("high", "003"));
    const error = new Error("receipt failed");
    await expect(
      queue.choose(
        "medium",
        async () => {
          throw error;
        },
        vi.fn(),
        async () => choice("low", "002"),
      ),
    ).rejects.toBe(error);
    expect(queue.snapshot()).toEqual({ level: "high", changingModel: false });
  });

  it("queues a model change after inflight work while cancelling old queued choices", async () => {
    const queue = new SessionChoiceQueue();
    queue.configure("one:model-a", choice("medium", "001"));
    const first = commitGate();
    const oldFailure = vi.fn();
    const firstPending = queue.choose("low", first.commit, oldFailure);
    const firstOutcome = firstPending.catch((error: unknown) => error);
    await first.started;
    const unsent = vi.fn(async () => choice("high", "003"));
    const unsentPending = queue.choose("high", unsent, oldFailure);
    const model = commitGate();
    const modelFailure = vi.fn();
    const modelPending = queue.replaceModel(model.commit, modelFailure);
    expect(queue.snapshot()).toEqual({ level: "medium", changingModel: true });
    const blocked = vi.fn(async () => choice("low", "004"));
    await expect(queue.choose("low", blocked, vi.fn())).resolves.toBe(false);
    expect(blocked).not.toHaveBeenCalled();
    expect(model.commit).not.toHaveBeenCalled();
    const error = new Error("old inflight request failed");
    first.reject(error);
    expect(await firstOutcome).toBe(error);
    await expect(unsentPending).resolves.toBe(false);
    expect(unsent).not.toHaveBeenCalled();
    expect(oldFailure).not.toHaveBeenCalled();
    await model.started;
    expect(queue.snapshot().changingModel).toBe(true);
    model.resolve(choice("high", "005"));
    await expect(modelPending).resolves.toBe(true);
    expect(queue.snapshot()).toEqual({ level: "high", changingModel: false });
    expect(modelFailure).not.toHaveBeenCalled();
  });
});
