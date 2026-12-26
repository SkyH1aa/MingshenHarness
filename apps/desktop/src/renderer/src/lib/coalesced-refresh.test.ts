import { describe, expect, it } from "vitest";
import { createCoalescedRefresh } from "./coalesced-refresh";

interface ControlledRun {
  promise: Promise<number>;
  resolve: (value: number) => void;
  reject: (reason: unknown) => void;
}

function controlledRun(): ControlledRun {
  let resolve!: (value: number) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<number>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

describe("coalesced refresh", () => {
  it("coalesces concurrent refreshes into one trailing run", async () => {
    const runs: ControlledRun[] = [];
    const refresh = createCoalescedRefresh(() => {
      const run = controlledRun();
      runs.push(run);
      return run.promise;
    });

    const first = refresh();
    const second = refresh();
    const third = refresh();

    expect(runs).toHaveLength(1);
    runs[0]?.resolve(1);
    await expect(first).resolves.toBe(1);

    expect(runs).toHaveLength(2);
    runs[1]?.resolve(2);
    await expect(Promise.all([second, third])).resolves.toEqual([2, 2]);
    expect(runs).toHaveLength(2);
  });

  it("continues the trailing refresh after an active refresh fails", async () => {
    const runs: ControlledRun[] = [];
    const refresh = createCoalescedRefresh(() => {
      const run = controlledRun();
      runs.push(run);
      return run.promise;
    });

    const failed = refresh();
    const trailing = refresh();
    const error = new Error("temporary refresh failure");
    expect(runs).toHaveLength(1);
    runs[0]?.reject(error);

    await expect(failed).rejects.toBe(error);
    expect(runs).toHaveLength(2);
    runs[1]?.resolve(2);
    await expect(trailing).resolves.toBe(2);
  });

  it("starts a fresh immediate refresh after the coordinator is idle", async () => {
    let nextValue = 1;
    const refresh = createCoalescedRefresh(async () => nextValue++);

    await expect(refresh()).resolves.toBe(1);
    await expect(refresh()).resolves.toBe(2);
  });
});
