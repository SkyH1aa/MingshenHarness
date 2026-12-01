import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "./database";
import { type ImportedSessionInput, Repository } from "./repository";

describe("imported history persistence", () => {
  let database: ReturnType<typeof openDatabase>;
  let repository: Repository;
  const fixture = (): ImportedSessionInput => ({
    title: "Imported fixture",
    agentMode: "work",
    providerId: "fixture-provider",
    modelId: "fixture-model",
    workspacePath: "C:\\Fixture",
    createdAt: "2025-01-01T00:00:00Z",
    updatedAt: "2025-02-01T00:00:00Z",
    archived: true,
    messages: [
      { role: "user", text: "Synthetic question", createdAt: "2025-01-02T00:00:00Z" },
      { role: "assistant", text: "[历史工具记录，仅供阅读]\nRead: synthetic tool result" },
    ],
    provenance: {
      source: "workbuddy",
      sourceId: "fixture",
      digest: "a".repeat(64),
      origin: "synthetic fixture",
      warnings: [],
    },
  });

  beforeEach(() => {
    database = openDatabase(":memory:");
    repository = new Repository(database);
  });
  afterEach(() => database.close());

  it("preserves historical metadata as plain messages and creates no active execution state", () => {
    const saved = repository.insertImportedSession(fixture());
    expect(saved).toMatchObject({
      title: "Imported fixture",
      agentMode: "work",
      archived: true,
      workspacePath: "C:\\Fixture",
      createdAt: "2025-01-01T00:00:00.000Z",
      updatedAt: "2025-02-01T00:00:00.000Z",
      permissionMode: "request_approval",
      status: "idle",
      systemPrompt: "",
      parentSessionId: null,
    });
    expect(Date.parse(saved.lastOpenedAt ?? "")).toBeGreaterThan(Date.parse(saved.updatedAt));
    const messages = repository.getMessages(saved.id);
    expect(messages.map((message) => message.parts)).toEqual(
      fixture().messages.map((message) => [{ type: "text", text: message.text }]),
    );
    expect(messages[0]?.createdAt).toBe("2025-01-02T00:00:00.000Z");
    for (const table of ["runtime_runs", "plan_task_claims", "approvals"])
      if (database.prepare("select 1 from sqlite_schema where type='table' and name=?").get(table))
        expect(database.prepare(`select count(*) as n from ${table}`).get()?.n).toBe(0);
    expect(repository.getSetting(`history.import.${saved.id}`)).toMatchObject({
      source: "workbuddy",
      sessionId: saved.id,
    });
  });

  it("rolls back a partial session, messages and provenance on invalid message input", () => {
    const input = fixture();
    input.messages.push({ role: "assistant", text: "x".repeat(8 * 1024 * 1024 + 1) });
    expect(() => repository.insertImportedSession(input)).toThrow("超出限制");
    expect(repository.listSessions()).toHaveLength(0);
    expect(database.prepare("select count(*) as n from messages").get()?.n).toBe(0);
    expect(repository.listSettings("history.import.")).toHaveLength(0);
  });

  it("accepts a message iterator and rolls back when a later iterator item is invalid", () => {
    const input = fixture();
    const messages = function* () {
      yield { role: "user" as const, text: "first synthetic message" };
      yield { role: "assistant" as const, text: "x".repeat(8 * 1024 * 1024 + 1) };
    };
    expect(() => repository.insertImportedSession(input, messages())).toThrow("超出限制");
    expect(repository.listSessions()).toHaveLength(0);
    expect(database.prepare("select count(*) as n from messages").get()?.n).toBe(0);
    expect(repository.listSettings("history.import.")).toHaveLength(0);
  });

  it("deletes provenance with its imported session so it may be imported again", () => {
    const saved = repository.insertImportedSession(fixture());
    repository.removeSession(saved.id);
    expect(repository.getSetting(`history.import.${saved.id}`)).toBeNull();
    expect(repository.getMessages(saved.id)).toHaveLength(0);
  });
});
