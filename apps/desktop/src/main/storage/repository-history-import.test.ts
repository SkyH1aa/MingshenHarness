import { mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

  it("discards all committed batches when a later message is invalid", async () => {
    const input = fixture();
    function* messages() {
      for (let index = 0; index < 300; index++) yield { role: "user" as const, text: `${index}` };
      yield { role: "assistant" as const, text: "x".repeat(8 * 1024 * 1024 + 1) };
    }
    await expect(repository.insertImportedSessionBatched(input, messages())).rejects.toThrow(
      "超出限制",
    );
    expect(repository.listSessions()).toHaveLength(0);
    expect(database.prepare("select count(*) as n from messages").get()?.n).toBe(0);
    expect(database.prepare("select count(*) as n from history_import_pending_v1").get()?.n).toBe(
      0,
    );
  });

  it("deletes provenance with its imported session so it may be imported again", () => {
    const saved = repository.insertImportedSession(fixture());
    repository.removeSession(saved.id);
    expect(repository.getSetting(`history.import.${saved.id}`)).toBeNull();
    expect(repository.getMessages(saved.id)).toHaveLength(0);
  });

  it("cleans a crashed partial import after reopening without deleting completed sessions", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mingshen-import-recovery-"));
    const path = join(directory, "history.sqlite");
    try {
      const first = openDatabase(path);
      const beforeRestart = new Repository(first);
      const complete = beforeRestart.insertImportedSession(fixture());
      const partial = beforeRestart.insertImportedSession(fixture());
      beforeRestart.removeSetting(`history.import.${partial.id}`);
      first.prepare("insert into history_import_pending_v1 values (?)").run(partial.id);
      first.close();

      const second = openDatabase(path);
      try {
        const afterRestart = new Repository(second);
        expect(afterRestart.getSession(partial.id)).toBeNull();
        expect(afterRestart.getSession(complete.id)).not.toBeNull();
        await afterRestart.cleanupPendingHistoryImports();
        expect(afterRestart.listSessions().map((item) => item.id)).toEqual([complete.id]);
        expect(afterRestart.getMessages(complete.id)).toHaveLength(2);
        expect(
          second.prepare("select count(*) as n from messages where session_id=?").get(partial.id)
            ?.n,
        ).toBe(0);
      } finally {
        second.close();
      }
    } finally {
      unlinkSync(path);
      rmdirSync(directory);
    }
  });

  it("allows unrelated file-backed reads and writes between batches and publishes only on completion", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mingshen-import-concurrent-"));
    const path = join(directory, "history.sqlite");
    const fileDatabase = openDatabase(path);
    try {
      const fileRepository = new Repository(fileDatabase);
      const existing = fileRepository.insertImportedSession(fixture());
      const input = fixture();
      input.messages = Array.from({ length: 5000 }, (_, index) => ({
        role: "user" as const,
        text: `concurrent import ${index}`,
      }));
      const importing = fileRepository.insertImportedSessionBatched(input);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(fileRepository.getMessages(existing.id)).toHaveLength(2);
      expect(fileRepository.listSessions().map((item) => item.id)).toEqual([existing.id]);
      fileRepository.setSetting("concurrent-test", { saved: true });
      const completed = await importing;
      expect(fileRepository.getSetting("concurrent-test")).toEqual({ saved: true });
      expect(fileRepository.getMessages(completed.id)).toHaveLength(5000);
      expect(fileRepository.listSessions()).toHaveLength(2);
    } finally {
      fileDatabase.close();
      unlinkSync(path);
      rmdirSync(directory);
    }
  });
});
