import { describe, expect, it } from "vitest";
import type { SessionView } from "../../../shared/domain";
import {
  appendWorkspaceCatalogGroups,
  branchNavigationGroups,
  indexWorkspaceGroups,
  SessionNavigationIndex,
  visibleSessionRows,
} from "./session-navigation";

const session = (id: string, time: number, parent: string | null = null) =>
  ({
    id,
    title: id,
    parentSessionId: parent,
    workspacePath: "C:\\Project",
    archived: false,
    pinned: false,
    updatedAt: new Date(time).toISOString(),
    lastOpenedAt: new Date(time).toISOString(),
    createdAt: new Date(0).toISOString(),
  }) as SessionView;

describe("conversation hierarchy and incremental search", () => {
  it("appends distinct catalog workspaces in order without replacing loaded sessions or children", () => {
    const sessions = [
      session("root", 4),
      { ...session("child", 3, "root"), workspacePath: "D:\\Child" },
      { ...session("chat", 2), workspacePath: null, agentMode: "chat" as const },
    ];
    const loaded = new SessionNavigationIndex().groups(sessions, "");
    const summary = (path: string | null, latest = "2026-01-01T00:00:00.000Z") => ({
      path,
      latest,
      total: 1,
      children: 0,
    });
    const result = appendWorkspaceCatalogGroups(loaded, [
      summary("c:/PROJECT/"),
      summary(""),
      summary("D:\\Second"),
      summary("d:/SECOND/", "2026-02-01T00:00:00.000Z"),
      summary("E:\\Third"),
      summary(null),
    ]);
    expect(result.map((group) => group.key)).toEqual([
      "c:/project",
      "__none__",
      "d:/second",
      "e:/third",
    ]);
    expect(result[0]).toBe(loaded[0]);
    expect(result[0]?.children.get("root")?.map((item) => item.id)).toEqual(["child"]);
    expect(result[1]?.roots.map((item) => item.id)).toEqual(["chat"]);
    expect(result[2]).toMatchObject({
      path: "D:\\Second",
      workspaceKey: "d:/second",
      roots: [],
      sessions: [],
      updatedAt: Date.parse("2026-01-01T00:00:00.000Z"),
    });
    expect(
      branchNavigationGroups(result, {}).find((group) => group.workspaceKey === "d:/second"),
    ).toMatchObject({ key: "d:/second::branch:empty", roots: [], branch: null });
    expect(loaded).toHaveLength(2);
  });

  it("indexes workspace and catalog entries with the same first-match precedence as the sidebar", () => {
    const loaded = new SessionNavigationIndex().groups([session("root", 4)], "");
    const first = loaded[0];
    if (!first) throw new Error("missing workspace group");
    const duplicate = { ...first, key: "duplicate", roots: [] };
    const firstSummary = { path: "C:\\Project", latest: "2026-01-01", total: 2, children: 1 };
    const laterSummary = { path: "c:/PROJECT/", latest: "2026-02-01", total: 99, children: 4 };
    const noPath = { path: null, latest: "2026-01-01", total: 3, children: 0 };
    const emptyPath = { path: "", latest: "2026-02-01", total: 7, children: 0 };
    const index = indexWorkspaceGroups(
      [first, duplicate],
      [firstSummary, laterSummary, noPath, emptyPath],
    );
    expect(index.workspaces.get("c:/project")).toBe(first);
    expect(index.summaries.get("c:/project")).toBe(firstSummary);
    expect(index.summaries.get("__none__")).toBe(noPath);
    expect([...index.summaries.keys()]).toEqual(["c:/project", "__none__"]);
    expect(index.summaries.get("missing")).toBeUndefined();
  });

  it("counts only roots toward the recent three, hides children until expanded, and keeps matched children with parent context", () => {
    const sessions = [
      session("old", 1),
      session("a", 2),
      session("b", 3),
      session("c", 4),
      ...Array.from({ length: 30 }, (_, index) => session(`child-${index}`, 100 + index, "a")),
    ];
    const index = new SessionNavigationIndex();
    const group = index.groups(sessions, "")[0];
    if (!group) throw new Error("missing group");
    expect(visibleSessionRows(group, new Set(), false, false).map((s) => s.id)).toEqual([
      "c",
      "b",
      "a",
    ]);
    expect(visibleSessionRows(group, new Set(["a"]), false, false)).toHaveLength(33);
    expect(visibleSessionRows(group, new Set(), true, false)).toHaveLength(4);
    const search = index.groups(sessions, "child-29")[0];
    if (!search) throw new Error("missing search");
    expect(visibleSessionRows(search, new Set(), true, true).map((s) => s.id)).toEqual([
      "a",
      "child-29",
    ]);
    const renamed = sessions.map((session) =>
      session.id === "old" ? { ...session, title: "renamed" } : session,
    );
    expect(index.groups(renamed, "renamed")[0]?.roots[0]?.title).toBe("renamed");
  });
  it("bounds visible rows for thousands of sessions without normalizing unchanged titles again", () => {
    const index = new SessionNavigationIndex();
    const sessions = Array.from({ length: 12000 }, (_, number) =>
      session(`task-${number}`, number),
    );
    const group = index.groups(sessions, "")[0];
    expect(group?.roots).toHaveLength(12000);
    if (group) expect(visibleSessionRows(group, new Set(), false, false)).toHaveLength(3);
    expect(index.groups(sessions, "task-11999")[0]?.sessions).toHaveLength(1);
    expect(
      index.groups(
        sessions.map((session) => ({ ...session })),
        "",
      ),
    ).toBe(index.groups(sessions, ""));
    expect(
      index.groups(
        sessions.filter((s) => s.id !== "task-11999"),
        "task-11999",
      ),
    ).toHaveLength(0);
  });
  it("groups session families by recorded branch and keeps unrecorded history explicit", () => {
    const sessions = [
      session("main", 4),
      session("child", 3, "main"),
      session("old", 2),
      session("worktree", 1),
    ];
    const workspaceGroup = new SessionNavigationIndex().groups(sessions, "")[0];
    if (!workspaceGroup) throw new Error("missing workspace group");
    const groups = branchNavigationGroups(workspaceGroup ? [workspaceGroup] : [], {
      main: {
        sessionId: "main",
        workspacePath: "C:\\Project",
        branch: "feature/palette",
        worktree: false,
        recordedAt: "2026-11-20T00:00:00.000Z",
      },
      worktree: {
        sessionId: "worktree",
        workspacePath: "C:\\Project",
        branch: "feature/palette",
        worktree: true,
        recordedAt: "2026-11-20T00:00:00.000Z",
      },
    });
    expect(groups.map((group) => group.key)).toEqual([
      `${workspaceGroup.key}::branch:host:feature/palette`,
      `${workspaceGroup.key}::branch:host:`,
      `${workspaceGroup.key}::branch:worktree:feature/palette`,
    ]);
    expect(
      groups
        .find((group) => group.key.includes("host:feature/palette"))
        ?.sessions.map((item) => item.id),
    ).toEqual(["main", "child"]);
    expect(groups.find((group) => group.key.endsWith("host:"))).toMatchObject({
      branch: null,
      branchRecorded: false,
    });
  });
});
