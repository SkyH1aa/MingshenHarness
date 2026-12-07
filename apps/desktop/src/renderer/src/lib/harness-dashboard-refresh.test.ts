import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DashboardUsageRefreshController,
  dashboardUsageRefreshEvent,
} from "./harness-dashboard-refresh";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, reject, resolve };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Harness dashboard usage refresh", () => {
  it("accepts only terminal run events", () => {
    expect(dashboardUsageRefreshEvent({ type: "run_completed" })).toBe(true);
    expect(dashboardUsageRefreshEvent({ type: "run_failed" })).toBe(true);
    expect(dashboardUsageRefreshEvent({ type: "run_interrupted" })).toBe(true);
    expect(dashboardUsageRefreshEvent({ type: "run_started" })).toBe(false);
    expect(dashboardUsageRefreshEvent({ type: "usage" })).toBe(false);
    expect(dashboardUsageRefreshEvent({ type: "runtime_run_updated" })).toBe(false);
  });

  it("coalesces a terminal event burst and reads the range current at flush time", async () => {
    vi.useFakeTimers();
    const load = vi.fn(async (input: string) => input);
    const controller = new DashboardUsageRefreshController<string, string>({
      load,
      onStart: () => undefined,
      coalesceMs: 900,
    });
    let currentRange = "7 days";
    controller.schedule(() => currentRange);
    controller.schedule(() => currentRange);
    currentRange = "365 days";

    await vi.advanceTimersByTimeAsync(899);
    expect(load).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith("365 days");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(load).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it("defers hidden-window refreshes until visibility returns", async () => {
    vi.useFakeTimers();
    let hidden = true;
    const load = vi.fn(async () => "usage");
    const controller = new DashboardUsageRefreshController<string, string>({
      load,
      isHidden: () => hidden,
      coalesceMs: 900,
    });
    controller.schedule(() => "7 days");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(load).not.toHaveBeenCalled();

    hidden = false;
    controller.visibilityChanged();
    await vi.advanceTimersByTimeAsync(900);
    expect(load).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it("lets an explicit refresh replace a scheduled terminal event refresh", async () => {
    vi.useFakeTimers();
    const load = vi.fn(async (input: string) => input);
    const controller = new DashboardUsageRefreshController<string, string>({
      load,
      coalesceMs: 900,
    });
    controller.schedule(() => "old range");
    controller.load("new range");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith("new range");
    controller.dispose();
  });

  it("can cancel a scheduled refresh when the usage view is left", async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => "usage");
    const controller = new DashboardUsageRefreshController<string, string>({
      load,
      coalesceMs: 900,
    });
    controller.schedule(() => "7 days");
    controller.cancelScheduled();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(load).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("invalidates an active read when a terminal event schedules a trailing read", async () => {
    vi.useFakeTimers();
    const first = deferred<string>();
    const trailing = deferred<string>();
    const load = vi
      .fn<(input: string) => Promise<string>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(trailing.promise);
    const succeeded = vi.fn<(result: string) => void>();
    const controller = new DashboardUsageRefreshController<string, string>({
      load,
      onSuccess: (result) => succeeded(result),
      coalesceMs: 900,
    });

    controller.load("pre-event", { silent: false });
    controller.schedule(() => "post-event");
    first.resolve("stale usage");
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    expect(succeeded).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(900);
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenLastCalledWith("post-event");
    trailing.resolve("fresh usage");
    await vi.waitFor(() => expect(succeeded).toHaveBeenCalledWith("fresh usage"));
    expect(succeeded).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it("keeps one request in flight and skips superseded intermediate inputs and results", async () => {
    const first = deferred<string>();
    const latest = deferred<string>();
    const load = vi
      .fn<(input: string) => Promise<string>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(latest.promise);
    const started: Array<{ input: string; silent: boolean }> = [];
    const succeeded = vi.fn<(result: string) => void>();
    const failed = vi.fn();
    const controller = new DashboardUsageRefreshController<string, string>({
      load,
      onStart: ({ input, silent }) => started.push({ input, silent }),
      onSuccess: (result) => succeeded(result),
      onError: failed,
    });

    controller.load("first", { silent: false });
    controller.load("superseded", { silent: true });
    controller.load("latest", { silent: true });
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenLastCalledWith("first");

    first.resolve("stale result");
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(load).toHaveBeenLastCalledWith("latest");
    expect(succeeded).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();

    latest.resolve("fresh result");
    await vi.waitFor(() => expect(succeeded).toHaveBeenCalledWith("fresh result"));
    expect(succeeded).toHaveBeenCalledTimes(1);
    expect(started).toEqual([
      { input: "first", silent: false },
      { input: "latest", silent: true },
    ]);
    controller.dispose();
  });
});
