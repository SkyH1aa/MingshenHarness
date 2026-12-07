import { describe, expect, it, vi } from "vitest";
import type { SessionView, SnapshotView } from "../../shared/domain";
import { createSessionSnapshot } from "./snapshot-actions";

describe("manual session snapshot dispatch", () => {
  it("resolves the current persisted session workspace and never accepts a renderer path", async () => {
    const session = { id: "session", workspacePath: "C:\\fixture\\workspace" } as SessionView;
    const repository = { getSession: vi.fn(() => session) };
    const view = { id: "snapshot", fileCount: 2 } as SnapshotView;
    const snapshots = { createManual: vi.fn(async () => view) };
    await expect(createSessionSnapshot(repository, snapshots, "session")).resolves.toBe(view);
    expect(snapshots.createManual).toHaveBeenCalledWith({
      sessionId: session.id,
      workspacePath: session.workspacePath,
    });
    for (const input of [
      undefined,
      null,
      {},
      { sessionId: "session", workspacePath: "C:\\outside" },
      "",
      "s".repeat(201),
    ])
      await expect(createSessionSnapshot(repository, snapshots, input)).rejects.toThrow(
        "会话 ID 无效",
      );
    expect(snapshots.createManual).toHaveBeenCalledOnce();
  });

  it("rejects missing sessions and conversations without a workspace without copying", async () => {
    const snapshots = { createManual: vi.fn(async () => ({}) as SnapshotView) };
    await expect(
      createSessionSnapshot({ getSession: () => null }, snapshots, "missing"),
    ).rejects.toThrow("会话不存在");
    await expect(
      createSessionSnapshot(
        { getSession: () => ({ id: "chat", workspacePath: null }) as SessionView },
        snapshots,
        "chat",
      ),
    ).rejects.toThrow("没有工作目录");
    expect(snapshots.createManual).not.toHaveBeenCalled();
  });

  it("snapshots the established worktree instead of its source repository", async () => {
    const session = {
      id: "isolated-session",
      workspacePath: "C:\\fixture\\source",
      executionMode: "worktree",
    } as SessionView;
    const snapshots = { createManual: vi.fn(async () => ({}) as SnapshotView) };
    const worktrees = { get: vi.fn(() => "C:\\fixture\\worktrees\\isolated-session") };
    await createSessionSnapshot({ getSession: () => session }, snapshots, session.id, worktrees);
    expect(worktrees.get).toHaveBeenCalledWith(session.id);
    expect(snapshots.createManual).toHaveBeenCalledWith({
      sessionId: session.id,
      workspacePath: "C:\\fixture\\worktrees\\isolated-session",
    });
  });

  it("does not copy the source repository before an isolated worktree is established", async () => {
    const session = {
      id: "isolated-session",
      workspacePath: "C:\\fixture\\source",
      executionMode: "worktree",
    } as SessionView;
    const snapshots = { createManual: vi.fn(async () => ({}) as SnapshotView) };
    for (const worktrees of [undefined, { get: vi.fn(() => null) }])
      await expect(
        createSessionSnapshot({ getSession: () => session }, snapshots, session.id, worktrees),
      ).rejects.toThrow("隔离工作目录尚未建立");
    expect(snapshots.createManual).not.toHaveBeenCalled();
  });

  it("propagates busy, permission and copying failures without reporting a snapshot", async () => {
    const repository = {
      getSession: () => ({ id: "s", workspacePath: "C:\\fixture" }) as SessionView,
    };
    for (const message of ["SNAPSHOT_IN_USE", "EPERM fixture denied", "SNAPSHOT_COPY_INCOMPLETE"]) {
      const snapshots = {
        createManual: vi.fn(async () => {
          throw new Error(message);
        }),
      };
      await expect(createSessionSnapshot(repository, snapshots, "s")).rejects.toThrow(message);
      expect(snapshots.createManual).toHaveBeenCalledOnce();
    }
  });
});
