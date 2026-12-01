import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentMode } from "../../shared/domain";
import { openDatabase } from "./database";
import { Repository } from "./repository";

describe("bounded session inheritance candidates", () => {
  let database: ReturnType<typeof openDatabase>;
  let repository: Repository;

  function session(input: {
    mode?: AgentMode;
    title: string;
    workspace?: string | null;
    group?: string | null;
    parentId?: string | null;
    updated: string;
    created?: string;
    pinned?: boolean;
    archived?: boolean;
  }) {
    const saved = repository.insertSession({
      title: input.title,
      agentMode: input.mode ?? "code",
      parentSessionId: input.parentId ?? null,
      chatGroupId: input.group ?? null,
      workspacePath: input.workspace ?? null,
      providerId: null,
      modelId: null,
      agentProfileId: "primary",
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "request_approval",
      executionMode: "host",
      patchOnly: false,
    });
    database
      .prepare(
        "update sessions set updated_at = ?, created_at = ?, pinned = ?, archived = ? where id = ?",
      )
      .run(
        input.updated,
        input.created ?? input.updated,
        Number(input.pinned ?? false),
        Number(input.archived ?? false),
        saved.id,
      );
    return saved.id;
  }

  beforeEach(() => {
    database = openDatabase(":memory:");
    repository = new Repository(database);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    database.close();
  });

  it("loads only five non-archived tray sessions, retaining pinned ordering", () => {
    const expected: string[] = [];
    for (let index = 0; index < 12; index++) {
      const id = session({
        title: `session ${index}`,
        updated: `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
        pinned: index === 0,
        archived: index === 11,
      });
      if ([0, 7, 8, 9, 10].includes(index)) expected.unshift(id);
    }
    const list = vi.spyOn(repository, "listSessions").mockImplementation(() => {
      throw new Error("Unexpected full session listing");
    });
    const read = vi.spyOn(repository, "getSession");
    const recent = repository.listTrayRecentSessions();
    expect(recent.map((entry) => entry.id)).toEqual([
      expected[4],
      expected[0],
      expected[1],
      expected[2],
      expected[3],
    ]);
    expect(list).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(5);
  });

  it("streams mode and parent filtered candidates without materializing session settings", () => {
    const first = session({ title: "first", updated: "2026-01-02T00:00:00.000Z" });
    const pinned = session({
      title: "pinned",
      updated: "2026-01-02T08:00:00+08:00",
      pinned: true,
    });
    const child = session({
      title: "child",
      mode: "code",
      parentId: first,
      updated: "2026-01-03T00:00:00.000Z",
    });
    session({ title: "archived", archived: true, updated: "2026-01-04T00:00:00.000Z" });
    session({ title: "chat", mode: "chat", updated: "2026-01-05T00:00:00.000Z" });
    const list = vi.spyOn(repository, "listSessions").mockImplementation(() => {
      throw new Error("Unexpected full session listing");
    });
    const read = vi.spyOn(repository, "getSession");

    const roots = [
      ...repository.iterateSessionInheritanceCandidates({ agentMode: "workspace", rootOnly: true }),
    ];
    expect(roots.map((entry) => entry.id)).toEqual([pinned, first]);
    expect(
      [...repository.iterateSessionInheritanceCandidates({ agentMode: "workspace" })].map(
        (entry) => entry.id,
      ),
    ).toEqual([child, pinned, first]);
    expect(list).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("filters exact chat groups, including null, and applies chat tie ordering", () => {
    const group = repository.createChatGroup("group").id;
    const old = session({
      title: "old",
      mode: "chat",
      group,
      updated: "2026-01-03T00:00:00.000Z",
      created: "2026-01-01T00:00:00.000Z",
    });
    const recent = session({
      title: "recent",
      mode: "chat",
      group,
      updated: "2026-01-03T00:00:00.000Z",
      created: "2026-01-02T00:00:00.000Z",
    });
    const ungrouped = session({
      title: "ungrouped",
      mode: "chat",
      updated: "2026-01-04T00:00:00.000Z",
    });
    expect(
      [
        ...repository.iterateSessionInheritanceCandidates({
          agentMode: "chat",
          rootOnly: true,
          chatGroupId: group,
          order: "group",
        }),
      ].map((entry) => entry.id),
    ).toEqual([recent, old]);
    expect(
      [
        ...repository.iterateSessionInheritanceCandidates({
          agentMode: "chat",
          rootOnly: true,
          chatGroupId: null,
          order: "group",
        }),
      ].map((entry) => entry.id),
    ).toEqual([ungrouped]);
  });
});
