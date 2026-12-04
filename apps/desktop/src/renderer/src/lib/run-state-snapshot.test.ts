import { describe, expect, it, vi } from "vitest";
import type { SessionRunState } from "../../../shared/domain";
import { hasBusyWorkbenchSession, mergeRunStateReceipt } from "./run-state-snapshot";

vi.mock("../i18n/index", () => ({ getLocale: () => "zh-CN", tr: (text: string) => text }));

function run(
  sessionId: string,
  runId: string,
  status: SessionRunState["status"],
  startedAt = "2026-12-02T00:00:00.000Z",
): SessionRunState {
  return { sessionId, runId, status, startedAt, completedAt: null };
}

describe("run snapshot receipts", () => {
  it("pauses ambient work across sessions and orders a catalog status against a terminal receipt", () => {
    const catalog = { id: "a", status: "running" as const, updatedAt: "2026-12-02T00:00:01Z" };
    const settled = { ...run("a", "old", "completed"), completedAt: "2026-12-02T00:00:02Z" };
    expect(hasBusyWorkbenchSession([catalog], {})).toBe(true);
    expect(hasBusyWorkbenchSession([catalog], { a: settled })).toBe(false);
    expect(
      hasBusyWorkbenchSession([{ ...catalog, updatedAt: "2026-12-02T00:00:03Z" }], { a: settled }),
    ).toBe(true);
    expect(hasBusyWorkbenchSession([], { other: run("other", "child", "waiting_approval") })).toBe(
      true,
    );
    expect(hasBusyWorkbenchSession([], { a: settled })).toBe(false);
  });
  it("retains events and new sessions that arrived while the snapshot was loading", () => {
    const preparing = run("a", "run-a", "preparing");
    const running = run("a", "run-a", "running");
    const added = run("new", "run-new", "running");
    const stale = run("a", "run-a", "preparing");
    expect(
      mergeRunStateReceipt({ a: running, new: added }, { a: preparing }, new Set(["a"]), [stale]),
    ).toEqual({ a: running, new: added });
  });

  it("does not resurrect deleted state, roll back terminal state, or overwrite a newer run", () => {
    const removed = run("removed", "run-removed", "running");
    const completed = run("finished", "run-finished", "completed");
    const newer = run("newer", "run-new", "running", "2026-12-02T01:00:00.000Z");
    const current = { finished: completed, newer };
    const result = mergeRunStateReceipt(
      current,
      { ...current, removed },
      new Set(["removed", "finished", "newer"]),
      [removed, run("finished", "run-finished", "running"), run("newer", "run-old", "running")],
    );
    expect(result).toEqual(current);
  });

  it("updates unchanged scoped entries and prunes only unchanged out-of-scope entries", () => {
    const old = run("scoped", "old", "completed");
    const next = run("scoped", "new", "running", "2026-12-02T01:00:00.000Z");
    const orphan = run("orphan", "old", "completed");
    const current = { scoped: old, orphan };
    expect(mergeRunStateReceipt(current, current, new Set(["scoped"]), [next])).toEqual({
      scoped: next,
    });
  });
});
