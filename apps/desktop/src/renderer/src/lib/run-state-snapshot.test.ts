import { describe, expect, it, vi } from "vitest";
import type { SessionRunState } from "../../../shared/domain";
import {
  hasBusyWorkbenchSession,
  isSessionRunActive,
  mergeRunStateReceipt,
  mergeSelectedSessionRunReceipt,
} from "./run-state-snapshot";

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
  it("hides a stale running session after Runtime reaches a terminal state", () => {
    const failed = {
      ...run("stale", "failed-run", "failed"),
      completedAt: "2026-12-05T01:02:03.000Z",
    };
    expect(
      isSessionRunActive({ status: "running", updatedAt: "2026-12-05T01:02:02.000Z" }, failed),
    ).toBe(false);
  });

  it("keeps a newly admitted run visible until its Runtime receipt arrives", () => {
    const settled = {
      ...run("admitted", "settled-run", "failed"),
      completedAt: "2026-12-05T01:02:03.000Z",
    };
    expect(
      isSessionRunActive({ status: "running", updatedAt: "2026-12-05T01:02:04.000Z" }, settled),
    ).toBe(true);
  });

  it("prefers active Runtime state and preserves pending questions", () => {
    expect(
      isSessionRunActive(
        { status: "idle", updatedAt: "2026-12-05T01:02:00.000Z" },
        run("active", "active-run", "preparing"),
      ),
    ).toBe(true);
    expect(
      isSessionRunActive({ status: "running", updatedAt: "2026-12-05T01:02:00.000Z" }, null, true),
    ).toBe(true);
  });

  it("falls back to session state only without a Runtime receipt", () => {
    expect(
      isSessionRunActive(
        { status: "waiting_approval", updatedAt: "2026-12-05T01:02:00.000Z" },
        undefined,
      ),
    ).toBe(true);
    expect(
      isSessionRunActive(
        { status: "interrupted", updatedAt: "2026-12-05T01:02:00.000Z" },
        undefined,
      ),
    ).toBe(false);
  });

  it("hydrates the terminal run when reopening a paginated conversation", () => {
    const reopened = {
      ...run("old-session", "receipt-run", "completed"),
      completedAt: "2026-12-05T01:02:03.000Z",
    };
    expect(mergeSelectedSessionRunReceipt({}, {}, "old-session", reopened)).toEqual({
      "old-session": reopened,
    });
  });

  it("does not let a delayed paginated run replace a newer runtime event", () => {
    const newer = run("old-session", "new-run", "running", "2026-12-05T02:00:00.000Z");
    const delayed = run("old-session", "old-run", "completed", "2026-12-05T01:00:00.000Z");
    expect(
      mergeSelectedSessionRunReceipt({ "old-session": newer }, {}, "old-session", delayed),
    ).toEqual({ "old-session": newer });
  });

  it("does not resurrect a completed run when an idempotent replay returns an active receipt", () => {
    const completed = {
      ...run("replayed", "same-run", "completed"),
      completedAt: "2026-12-05T01:02:03.000Z",
    };
    expect(
      mergeSelectedSessionRunReceipt(
        { replayed: completed },
        { replayed: completed },
        "replayed",
        run("replayed", "same-run", "running"),
      ),
    ).toEqual({ replayed: completed });
  });

  it("keeps a terminal event that arrives while the replay receipt is loading", () => {
    const requested = run("race", "same-run", "running");
    const terminal = {
      ...requested,
      status: "completed" as const,
      completedAt: "2026-12-05T01:02:03.000Z",
    };
    expect(
      mergeSelectedSessionRunReceipt({ race: terminal }, { race: requested }, "race", {
        ...requested,
        status: "running",
      }),
    ).toEqual({ race: terminal });
  });

  it("ignores a run receipt for another session", () => {
    const current = { selected: run("selected", "current-run", "running") };
    expect(
      mergeSelectedSessionRunReceipt(
        current,
        current,
        "selected",
        run("other-session", "other-run", "completed"),
      ),
    ).toEqual(current);
  });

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
