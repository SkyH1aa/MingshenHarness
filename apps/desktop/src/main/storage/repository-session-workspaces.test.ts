import { describe, expect, it } from "vitest";
import { openDatabase } from "./database";
import { Repository } from "./repository";

type FixtureMode = "code" | "work" | "chat";

function createSession(
  repository: Repository,
  workspacePath: string | null,
  options: { mode?: FixtureMode; parentId?: string; title?: string } = {},
) {
  return repository.insertSession({
    title: options.title ?? "Synthetic workspace session",
    agentMode: options.mode ?? "code",
    parentSessionId: options.parentId ?? null,
    providerId: null,
    modelId: null,
    agentProfileId: "primary",
    workspacePath,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "request_approval",
    executionMode: "host",
    patchOnly: false,
  });
}

describe("workspace session catalog path variants", () => {
  it("counts and pages every lexical variant without changing stored paths or combining separate folders", () => {
    const database = openDatabase(":memory:");
    const repository = new Repository(database);
    try {
      const variants = [
        "C:\\Project\\TEAM",
        "c:/project/team/",
        "C:\\PROJECT\\Team\\\\",
        "c:/ProJecT/TEAM",
      ] as const;
      const roots = Array.from({ length: 135 }, (_, index) =>
        createSession(repository, variants[index % variants.length] ?? "", {
          mode: index % 2 ? "work" : "code",
          title: `Imported fixture ${index}`,
        }),
      );
      const child = createSession(repository, variants[1] ?? "", {
        parentId: roots[0]?.id ?? "",
      });
      const archivedChild = createSession(repository, variants[2] ?? "", {
        parentId: roots[0]?.id ?? "",
      });
      repository.updateSession(archivedChild.id, { archived: true });
      const archivedRoot = createSession(repository, variants[3] ?? "");
      repository.updateSession(archivedRoot.id, { archived: true });
      createSession(repository, "C:\\Project\\TEAM-worktree");
      createSession(repository, "C:\\Project\\TEAM-link");
      const chat = createSession(repository, variants[0] ?? "", { mode: "chat" });

      const before = database.prepare("select id, workspace_path from sessions order by id").all();
      const groups = repository.sessionGroups();
      expect(groups).toHaveLength(3);
      const merged = groups.find((group) => group.total === 135);
      expect(merged).toMatchObject({ total: 135, children: 1 });
      expect(variants).toContain(merged?.path);

      const first = repository.sessionPage({ workspacePath: variants[0], limit: 100 });
      expect(first.total).toBe(135);
      expect(first.sessions).toHaveLength(100);
      expect(first.nextCursor).not.toBeNull();
      const second = repository.sessionPage({
        workspacePath: variants[1],
        cursor: first.nextCursor,
        limit: 100,
      });
      expect(second.total).toBe(135);
      expect(second.sessions).toHaveLength(35);
      expect(second.nextCursor).toBeNull();
      expect(new Set([...first.sessions, ...second.sessions].map((session) => session.id))).toEqual(
        new Set(roots.map((session) => session.id)),
      );
      expect(repository.sessionPage({ workspacePath: variants[0], agentMode: "code" }).total).toBe(
        68,
      );
      expect(repository.sessionPage({ workspacePath: variants[0], agentMode: "work" }).total).toBe(
        67,
      );
      expect(
        repository.sessionPage({ workspacePath: variants[0], parentId: roots[0]?.id ?? "" })
          .sessions,
      ).toMatchObject([{ id: child.id }]);
      expect(
        repository.sessionPage({ workspacePath: variants[0], agentMode: "chat" }).sessions,
      ).toMatchObject([{ id: chat.id }]);
      expect(repository.sessionPage({ workspacePath: variants[1], agentMode: "chat" }).total).toBe(
        0,
      );
      expect(() =>
        repository.sessionPage({
          workspacePath: "C:\\Project\\TEAM-worktree",
          cursor: first.nextCursor,
        }),
      ).toThrow("Invalid session page cursor");
      expect(() =>
        repository.sessionPage({
          workspacePath: variants[0],
          agentMode: "work",
          cursor: first.nextCursor,
        }),
      ).toThrow("Invalid session page cursor");
      expect(() =>
        repository.sessionPage({
          workspacePath: variants[0],
          parentId: null,
          cursor: first.nextCursor,
        }),
      ).toThrow("Invalid session page cursor");
      expect(() =>
        repository.sessionPage({
          workspacePath: variants[0],
          chatGroupId: null,
          cursor: first.nextCursor,
        }),
      ).toThrow("Invalid session page cursor");
      expect(() =>
        repository.sessionPage({
          workspacePath: variants[0],
          query: "Imported",
          cursor: first.nextCursor,
        }),
      ).toThrow("Invalid session page cursor");
      expect(database.prepare("select id, workspace_path from sessions order by id").all()).toEqual(
        before,
      );
    } finally {
      database.close();
    }
  });

  it("uses the sidebar's Unicode and empty-path grouping while keeping cursor scopes distinct", () => {
    const database = openDatabase(":memory:");
    const repository = new Repository(database);
    try {
      const root = createSession(repository, "C:\\ÉCOLE\\Reports");
      const child = createSession(repository, "c:/école/reports/", { parentId: root.id });
      createSession(repository, "c:/école/reports//", { parentId: child.id });
      createSession(repository, null);
      createSession(repository, null);
      createSession(repository, "");
      createSession(repository, "", { mode: "chat" });

      const groups = repository.sessionGroups();
      expect(groups).toHaveLength(2);
      expect(groups.find((group) => group.path?.includes("ÉCOLE"))).toMatchObject({
        total: 1,
        children: 2,
      });
      expect(groups.find((group) => !group.path)).toMatchObject({ total: 3, children: 0 });
      expect(repository.sessionPage({ workspacePath: "c:/école/REPORTS/" }).total).toBe(1);
      const noFolder = repository.sessionPage({ workspacePath: null, limit: 1 });
      expect(noFolder.total).toBe(3);
      expect(
        repository.sessionPage({ workspacePath: "", cursor: noFolder.nextCursor, limit: 1 }).total,
      ).toBe(3);
      expect(() => repository.sessionPage({ cursor: noFolder.nextCursor, limit: 1 })).toThrow(
        "Invalid session page cursor",
      );
      const all = repository.sessionPage({ limit: 1 });
      expect(() =>
        repository.sessionPage({ workspacePath: null, cursor: all.nextCursor, limit: 1 }),
      ).toThrow("Invalid session page cursor");
    } finally {
      database.close();
    }
  });

  it("supports more path variants than a typical SQLite parameter budget", () => {
    const database = openDatabase(":memory:");
    const repository = new Repository(database);
    try {
      const letters = "abcdefghijk";
      const paths = Array.from(
        { length: 1100 },
        (_, number) =>
          `C:\\${[...letters]
            .map((letter, bit) => (number & (1 << bit) ? letter.toUpperCase() : letter))
            .join("")}`,
      );
      for (const path of paths) createSession(repository, path);
      expect(repository.sessionGroups()).toMatchObject([{ total: 1100 }]);
      let cursor: string | null = null;
      const ids = new Set<string>();
      do {
        const page = repository.sessionPage({ workspacePath: paths[0] ?? "", limit: 200, cursor });
        expect(page.total).toBe(1100);
        for (const session of page.sessions) ids.add(session.id);
        cursor = page.nextCursor;
      } while (cursor);
      expect(ids.size).toBe(1100);
      expect(
        database.prepare("select count(distinct workspace_path) as n from sessions").get()?.n,
      ).toBe(1100);
    } finally {
      database.close();
    }
  });
});
