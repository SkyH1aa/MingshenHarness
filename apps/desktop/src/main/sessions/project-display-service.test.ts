import { describe, expect, it, vi } from "vitest";
import { DATABASE_SCHEMA_VERSION, openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { ProjectDisplayService } from "./project-display-service";

function fixture() {
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  const service = new ProjectDisplayService(repository);
  const create = (workspacePath: string) =>
    repository.insertSession({
      title: "Synthetic project conversation",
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
  return { database, repository, service, create };
}

describe("software-only project display names", () => {
  it("persists one alias for equivalent Windows paths and restores the directory label", () => {
    const f = fixture();
    try {
      const first = f.create("C:\\Synthetic\\Project");
      const second = f.create("c:/synthetic/PROJECT/");
      f.create("C:\\Synthetic\\Other");
      f.repository.appendMessage({
        sessionId: first.id,
        role: "user",
        parts: [{ type: "text", text: "Preserve history" }],
      });
      const sessionsBefore = f.database.prepare("select * from sessions order by id").all();
      const messagesBefore = f.database.prepare("select * from messages order by id").all();
      const scan = vi.spyOn(f.repository, "listSessions");
      const renamed = f.service.rename({
        workspacePath: "c:/SYNTHETIC/project//",
        displayName: "  项目周报  ",
      });
      expect(renamed).toHaveLength(2);
      const renamedProject = renamed.find((group) => group.total === 2);
      expect(renamedProject).toMatchObject({ displayName: "项目周报", total: 2 });
      expect([first.workspacePath, second.workspacePath]).toContain(renamedProject?.path);
      const restarted = new ProjectDisplayService(new Repository(f.database));
      expect(restarted.groups().find((group) => group.total === 2)?.displayName).toBe("项目周报");
      expect(restarted.groups().find((group) => group.total === 1)?.displayName).toBeNull();
      expect(
        restarted
          .rename({ workspacePath: second.workspacePath ?? "", displayName: null })
          .find((group) => group.total === 2)?.displayName,
      ).toBeNull();
      expect(f.database.prepare("select * from sessions order by id").all()).toEqual(
        sessionsBefore,
      );
      expect(f.database.prepare("select * from messages order by id").all()).toEqual(
        messagesBefore,
      );
      expect(scan).not.toHaveBeenCalled();
      expect(f.database.prepare("pragma user_version").get()?.user_version).toBe(
        DATABASE_SCHEMA_VERSION,
      );
    } finally {
      f.database.close();
    }
  });

  it("validates names and project identity without creating phantom projects", () => {
    const f = fixture();
    try {
      f.create("C:\\Synthetic\\Project");
      for (const displayName of ["", "   ", "x".repeat(121), "line\nbreak", 12])
        expect(() =>
          f.service.rename({ workspacePath: "C:\\Synthetic\\Project", displayName } as never),
        ).toThrow("显示名称");
      for (const workspacePath of [null, "", "relative/folder", "C:\\Synthetic\0path"])
        expect(() => f.service.rename({ workspacePath, displayName: "Name" } as never)).toThrow(
          "工作目录",
        );
      expect(() =>
        f.service.rename({ workspacePath: "C:\\Synthetic\\Missing", displayName: "Name" }),
      ).toThrow("不存在");
      expect(f.repository.listSettings("project.display-name.")).toEqual([]);
    } finally {
      f.database.close();
    }
  });
});
