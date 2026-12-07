import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DATABASE_SCHEMA_VERSION, openDatabase } from "./database";
import { Repository } from "./repository";

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function fixture(disk = false) {
  let file = ":memory:";
  if (disk) {
    const directory = mkdtempSync(join(tmpdir(), "mingshen-history-runtime-test-"));
    file = join(directory, "app.sqlite");
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  }
  const database = openDatabase(file);
  cleanups.push(() => database.close());
  const repository = new Repository(database);
  const session = repository.insertImportedSession({
    title: "Synthetic imported conversation",
    agentMode: "work",
    providerId: "fixture-provider",
    modelId: "fixture-model",
    workspacePath: null,
    createdAt: null,
    updatedAt: null,
    messages: [
      { role: "user", text: "old question" },
      { role: "assistant", text: "old answer" },
    ],
    provenance: {
      source: "codex",
      sourceId: "synthetic",
      digest: "a".repeat(64),
      origin: "synthetic",
      warnings: [],
    },
  });
  return { database, repository, session, file };
}

describe("recent compaction history reads", () => {
  it("uses an exclusive reverse cursor and returns messages in original order", () => {
    const { database, repository, session } = fixture();
    for (let index = 0; index < 4; index++)
      repository.appendMessage({
        sessionId: session.id,
        role: "assistant",
        parts: [{ type: "text", text: `recent-${index}` }],
      });
    database.prepare("delete from messages where session_id = ? and seq = 4").run(session.id);
    const first = repository.compactionRecentHistoryPage(
      session.id,
      Number.MAX_SAFE_INTEGER,
      2,
      1024,
    );
    expect(first.messages.map((message) => message.seq)).toEqual([5, 6]);
    expect(first).toMatchObject({ hasMore: true, blockedBySize: false });
    const second = repository.compactionRecentHistoryPage(session.id, 5, 2, 1024);
    expect(second.messages.map((message) => message.seq)).toEqual([2, 3]);
    const last = repository.compactionRecentHistoryPage(session.id, 2, 2, 1024);
    expect(last.messages.map((message) => message.seq)).toEqual([1]);
    expect(last.hasMore).toBe(false);
  });

  it("checks bytes before loading a huge old message and keeps a contiguous recent tail", () => {
    const { repository, session } = fixture();
    repository.appendMessage({
      sessionId: session.id,
      role: "assistant",
      parts: [{ type: "text", text: "x".repeat(2 * 1024 * 1024) }],
    });
    const latest = repository.appendMessage({
      sessionId: session.id,
      role: "user",
      parts: [{ type: "text", text: "continue" }],
    });
    const page = repository.compactionRecentHistoryPage(
      session.id,
      Number.MAX_SAFE_INTEGER,
      256,
      1024,
    );
    expect(page.messages.map((message) => message.id)).toEqual([latest.id]);
    expect(page.bytes).toBeLessThan(1024);
    expect(page).toMatchObject({ hasMore: true, blockedBySize: true });
    expect(repository.compactionRecentHistoryPage(session.id, latest.seq, 256, 1024)).toEqual({
      messages: [],
      bytes: 0,
      hasMore: true,
      blockedBySize: true,
    });
  });
});

describe("persistent, invalidated tool evidence", () => {
  it("checks a bounded cold page in one worker instead of starting a worker per message", async () => {
    const { repository, session } = fixture(true);
    for (let index = 0; index < 32; index++)
      repository.appendMessage({
        sessionId: session.id,
        role: "assistant",
        parts: [{ type: "text", text: `${index}: ${"s".repeat(6 * 1024)}` }],
      });
    const first = await repository.toolHistoryBatchAsync(session.id, 2);
    expect(first).toEqual({ events: [], lastSeq: 34, exhausted: true });
  });

  it("retains verified plaintext evidence across repository restart without reading message bodies", async () => {
    const { database, session } = fixture();
    const reopened = new Repository(database);
    expect(reopened.verifiedPlainTextPrefix(session.id)).toBe(0);
    const prepare = database.prepare.bind(database);
    const reads = vi.fn();
    vi.spyOn(database, "prepare").mockImplementation((sql) => {
      const statement = prepare(sql);
      if (sql.startsWith("select parts_json from messages")) {
        statement.get = () => {
          reads();
          throw new Error("Cached plaintext must not read the message body.");
        };
      }
      return statement;
    });
    expect(await reopened.toolHistoryBatchAsync(session.id, 0)).toMatchObject({
      events: [],
      lastSeq: 2,
      exhausted: true,
    });
    expect(reads).not.toHaveBeenCalled();
  });

  it("invalidates cached evidence on external rewrites and discovers actual tools", async () => {
    const { database, repository, session, file } = fixture(true);
    const external = openDatabase(file);
    cleanups.push(() => external.close());
    external
      .prepare("update messages set parts_json = ? where session_id = ? and seq = 1")
      .run(
        JSON.stringify([
          { type: "tool_call", callId: "must-reconcile", name: "write_file", arguments: "{}" },
        ]),
        session.id,
      );
    expect(
      database.prepare("select count(*) as n from message_tool_history_cache_v1").get()?.n,
    ).toBe(1);
    const result = await repository.toolHistoryBatchAsync(session.id, 0);
    expect(result.events).toMatchObject([
      { seq: 1, type: "tool_call", callId: "must-reconcile", name: "write_file" },
    ]);
  });

  it("does not trust provenance after corruption, deletion or replacement", async () => {
    const { database, repository, session } = fixture();
    database
      .prepare("update messages set parts_json = 'bad-json' where session_id = ? and seq = 1")
      .run(session.id);
    await expect(repository.toolHistoryBatchAsync(session.id, 0)).rejects.toThrow("损坏");
    database.prepare("delete from messages where session_id = ? and seq = 1").run(session.id);
    expect((await repository.toolHistoryBatchAsync(session.id, 0)).events).toEqual([]);
    repository.removeSession(session.id);
    expect(
      database.prepare("select count(*) as n from message_tool_history_cache_v1").get()?.n,
    ).toBe(0);
  });

  it("checks old large rows in a worker and persists only their tool metadata", async () => {
    const { database, repository, session } = fixture(true);
    const message = repository.appendMessage({
      sessionId: session.id,
      role: "assistant",
      parts: [
        { type: "text", text: "Synthetic old imported text. ".repeat(180_000) },
        {
          type: "tool_call",
          callId: "actual-call",
          name: "read_file",
          arguments: "{}",
          status: "completed",
        },
      ],
    });
    const sync = vi.spyOn(repository, "toolHistoryBatch");
    const result = await repository.toolHistoryBatchAsync(session.id, 2);
    expect(sync).not.toHaveBeenCalled();
    expect(result.events).toMatchObject([
      { type: "tool_call", callId: "actual-call", seq: message.seq },
    ]);
    expect(
      database
        .prepare(
          "select source_bytes, octet_length(events_json) as n from message_tool_history_cache_v1 where message_id = ?",
        )
        .get(message.id),
    ).toMatchObject({ n: expect.any(Number) });
    sync.mockClear();
    expect((await repository.toolHistoryBatchAsync(session.id, 2)).events).toEqual(result.events);
    expect(sync).toHaveBeenCalledOnce();
  });

  it("excludes only derived-cache writes from semantic recovery stamps", async () => {
    const { database, repository, session } = fixture();
    repository.appendMessage({
      sessionId: session.id,
      role: "user",
      parts: [{ type: "text", text: "Uncached synthetic row" }],
    });
    const before = repository.messageMutationStamp();
    await repository.toolHistoryBatchAsync(session.id, 0);
    expect(repository.messageMutationStamp()).toBe(before);
    repository.setSetting("synthetic.authoritative.claim", { state: "changed" });
    expect(repository.messageMutationStamp()).not.toBe(before);
    const afterSetting = repository.messageMutationStamp();
    database
      .prepare("update messages set parts_json = '[]' where session_id = ? and seq = 1")
      .run(session.id);
    expect(repository.messageMutationStamp()).not.toBe(afterSetting);
  });

  it("holds a short writer reservation between source recheck and cache commit", async () => {
    const { database, repository, session, file } = fixture(true);
    const message = repository.appendMessage({
      sessionId: session.id,
      role: "assistant",
      parts: [
        { type: "text", text: "Large synthetic row. ".repeat(20_000) },
        {
          type: "tool_call",
          callId: "before-call",
          name: "read_file",
          arguments: "{}",
          status: "completed",
        },
      ],
    });
    const external = openDatabase(file);
    cleanups.push(() => external.close());
    external.exec("pragma busy_timeout = 0");
    const original = String(
      database.prepare("select parts_json from messages where id = ?").get(message.id)?.parts_json,
    );
    const rewrite = original.replace("before-call", "after--call");
    expect(Buffer.byteLength(rewrite)).toBe(Buffer.byteLength(original));
    const update = () =>
      external.prepare("update messages set parts_json = ? where id = ?").run(rewrite, message.id);
    const track = repository.trackSessionMessageRevision.bind(repository);
    let stamps = 0;
    vi.spyOn(repository, "trackSessionMessageRevision").mockImplementation((id) => {
      if (++stamps === 2) expect(update).toThrow(/locked/i);
      return track(id);
    });
    expect((await repository.toolHistoryBatchAsync(session.id, 2)).events[0]?.callId).toBe(
      "before-call",
    );
    expect(stamps).toBe(2);
    update();
    expect((await repository.toolHistoryBatchAsync(session.id, 2)).events[0]?.callId).toBe(
      "after--call",
    );
    expect(database.prepare("pragma busy_timeout").get()?.timeout).toBe(5000);
  });

  it("keeps the configured timeout when the evidence savepoint cannot be created", () => {
    const { database, repository, session } = fixture();
    const originalExec = database.exec.bind(database);
    const exec = vi.spyOn(database, "exec").mockImplementation((sql) => {
      if (sql === "savepoint tool_history_evidence;") {
        throw new Error("Injected tool-history savepoint failure.");
      }
      return originalExec(sql);
    });

    expect(() => repository.toolHistoryBatch(session.id, 0)).toThrow(
      "Injected tool-history savepoint failure.",
    );
    expect(database.prepare("pragma busy_timeout").get()?.timeout).toBe(5000);
    expect(exec).not.toHaveBeenCalledWith("pragma busy_timeout = 0;");

    exec.mockRestore();
    database.exec("begin immediate");
    database.exec("rollback");
    repository.setSetting("synthetic.timeout.fault-injection", { recovered: true });
  });

  it("advances between individually valid rows when their combined event count exceeds a batch", async () => {
    const { repository, session } = fixture(true);
    for (let row = 0; row < 2; row++)
      repository.appendMessage({
        sessionId: session.id,
        role: "tool",
        parts: Array.from({ length: 3000 }, (_, index) => ({
          type: "tool_result" as const,
          callId: `synthetic-${row}-${index}`,
          output: "Only tool metadata is recovered.",
          isError: false,
        })),
      });
    const first = await repository.toolHistoryBatchAsync(session.id, 2);
    expect(first).toMatchObject({ lastSeq: 3, exhausted: false });
    expect(first.events).toHaveLength(3000);
    const second = await repository.toolHistoryBatchAsync(session.id, first.lastSeq);
    expect(second).toMatchObject({ lastSeq: 4, exhausted: true });
    expect(second.events).toHaveLength(3000);
    const cachedFirst = await repository.toolHistoryBatchAsync(session.id, 2);
    expect(cachedFirst).toEqual(first);
    expect(await repository.toolHistoryBatchAsync(session.id, cachedFirst.lastSeq)).toEqual(second);
  });
});

describe("durable per-session history revision", () => {
  it("upgrades the earlier derived revision table without changing its identity", () => {
    const { database, session } = fixture(true);
    database.exec(`
      create table session_message_revisions_v1 (
        session_id text primary key, epoch text not null, revision integer not null
      );
      create trigger session_message_revision_update_v1 after update on messages
      begin
        update session_message_revisions_v1 set revision = revision + 1
        where session_id = old.session_id;
      end;
    `);
    const epoch = "a".repeat(32);
    database
      .prepare("insert into session_message_revisions_v1 values (?, ?, ?)")
      .run(session.id, epoch, 7);
    const repository = new Repository(database);
    expect(repository.getSessionHistoryRevision(session.id)).toEqual({
      epoch,
      revision: 7,
      rewriteRevision: 0,
    });
    const message = repository.appendMessage({
      sessionId: session.id,
      role: "user",
      parts: [{ type: "text", text: "synthetic upgrade" }],
    });
    database.prepare("update messages set role = 'assistant' where id = ?").run(message.id);
    expect(repository.getSessionHistoryRevision(session.id)).toEqual({
      epoch,
      revision: 9,
      rewriteRevision: 1,
    });
    expect(database.prepare("pragma user_version").get()?.user_version).toBe(
      DATABASE_SCHEMA_VERSION,
    );
  });

  it("survives close and reopen without depending on unrelated settings", () => {
    const directory = mkdtempSync(join(tmpdir(), "mingshen-history-revision-test-"));
    const file = join(directory, "app.sqlite");
    let database = openDatabase(file);
    cleanups.push(() => {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const repository = new Repository(database);
    const sessionId = "revision-fixture";
    const original = repository.getSessionHistoryRevision(sessionId);
    repository.setSetting("synthetic.unrelated", 1);
    expect(repository.getSessionHistoryRevision(sessionId)).toEqual(original);
    database.close();
    database = openDatabase(file);
    expect(new Repository(database).getSessionHistoryRevision(sessionId)).toEqual(original);
    expect(database.prepare("pragma user_version").get()?.user_version).toBe(
      DATABASE_SCHEMA_VERSION,
    );
  });

  it("invalidates appends, same-size external rewrites, moves and deletes only for affected sessions", () => {
    const { repository, database, session, file } = fixture(true);
    const original = repository.getSessionHistoryRevision(session.id);
    const other = repository.getSessionHistoryRevision("unrelated-session");
    const message = repository.appendMessage({
      sessionId: session.id,
      role: "user",
      parts: [{ type: "text", text: "AAAA" }],
    });
    const appended = repository.getSessionHistoryRevision(session.id);
    expect(appended).toEqual({
      epoch: original.epoch,
      revision: original.revision + 1,
      rewriteRevision: original.rewriteRevision,
    });
    const external = openDatabase(file);
    cleanups.push(() => external.close());
    external
      .prepare("update messages set parts_json = replace(parts_json, 'AAAA', 'BBBB') where id = ?")
      .run(message.id);
    expect(repository.getSessionHistoryRevision(session.id).revision).toBe(appended.revision + 1);
    expect(repository.getSessionHistoryRevision(session.id).rewriteRevision).toBe(
      original.rewriteRevision + 1,
    );
    expect(repository.getSessionHistoryRevision("unrelated-session")).toEqual(other);
    const target = repository.insertSession({
      title: "Revision move target",
      providerId: null,
      modelId: null,
      agentProfileId: "primary",
      workspacePath: null,
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "full_access",
      executionMode: "host",
      patchOnly: false,
    });
    const targetBefore = repository.getSessionHistoryRevision(target.id);
    database.prepare("update messages set session_id = ? where id = ?").run(target.id, message.id);
    expect(repository.getSessionHistoryRevision(target.id).revision).toBe(
      targetBefore.revision + 1,
    );
    expect(repository.getSessionHistoryRevision(session.id).revision).toBe(appended.revision + 2);
    expect(repository.getSessionHistoryRevision(session.id).rewriteRevision).toBe(
      original.rewriteRevision + 2,
    );
    external.prepare("delete from messages where id = ?").run(message.id);
    expect(repository.getSessionHistoryRevision(target.id).revision).toBe(
      targetBefore.revision + 2,
    );
    expect(repository.getSessionHistoryRevision(target.id).rewriteRevision).toBe(
      targetBefore.rewriteRevision + 2,
    );
  });
});
