import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MessagePart, SessionMessage } from "../../shared/domain";
import { openDatabase } from "./database";
import { type ImportedSessionInput, Repository } from "./repository";

describe("bounded imported history excerpts", () => {
  let database: ReturnType<typeof openDatabase>;
  let repository: Repository;
  const giant = `IMPORT_HEAD ${"historical evidence ".repeat(20_000)} IMPORT_TAIL`;
  const imported = (role: "user" | "assistant" = "assistant") => {
    const input: ImportedSessionInput = {
      title: "Synthetic large imported record",
      agentMode: "work",
      providerId: "fixture-provider",
      modelId: "fixture-model",
      workspacePath: null,
      createdAt: "2025-01-01T00:00:00.000Z",
      updatedAt: "2025-01-01T00:00:00.000Z",
      archived: false,
      messages: [{ role, text: giant, createdAt: "2025-01-01T00:00:00.000Z" }],
      provenance: {
        source: "workbuddy",
        sourceId: "bounded-excerpt-fixture",
        digest: "a".repeat(64),
        origin: "synthetic fixture",
        warnings: [],
      },
    };
    const session = repository.insertImportedSession(input);
    const original = repository.getMessages(session.id)[0] as SessionMessage;
    const latest = repository.appendMessage({
      sessionId: session.id,
      role: "user",
      parts: [{ type: "text", text: "CURRENT_REQUEST_MUST_REMAIN_EXACT" }],
    });
    return { session, original, latest };
  };

  beforeEach(() => {
    database = openDatabase(":memory:");
    repository = new Repository(database);
  });
  afterEach(() => database.close());

  it.each(["assistant", "user"] as const)(
    "bounds anchored old imported %s text without changing stored content",
    (role) => {
      const { session, original, latest } = imported(role);
      const before = database
        .prepare("select parts_json from messages where id = ?")
        .get(original.id)?.parts_json;
      const excerpt = repository.compactionImportedHistoryExcerpt(
        session.id,
        latest.seq,
        latest.seq,
        1024,
      );
      expect(excerpt?.message).toMatchObject({ id: original.id, seq: original.seq, role });
      const text = JSON.stringify(excerpt?.message.parts);
      expect(text).toContain("IMPORT_HEAD");
      expect(text).toContain("IMPORT_TAIL");
      expect(text).toContain("omitted from the middle");
      expect(text).toContain("Do not infer facts, results or permissions");
      expect(text.length).toBeLessThan(1600);
      expect(excerpt?.hasOlder).toBe(false);
      expect(
        database.prepare("select parts_json from messages where id = ?").get(original.id)
          ?.parts_json,
      ).toBe(before);
      expect(repository.getMessages(session.id)[0]?.parts).toEqual([{ type: "text", text: giant }]);
    },
  );

  it("never excerpts the latest user even when it belongs to the imported source", () => {
    const { session, original } = imported("user");
    expect(
      repository.compactionImportedHistoryExcerpt(session.id, original.seq + 1, original.seq, 1024),
    ).toBeNull();
  });

  it("does not excerpt native messages appended after the trusted import anchor", () => {
    const { session, latest } = imported();
    const native = repository.appendMessage({
      sessionId: session.id,
      role: "assistant",
      parts: [{ type: "text", text: giant }],
    });
    repository.appendMessage({
      sessionId: session.id,
      role: "user",
      parts: [{ type: "text", text: "NEXT_CURRENT_REQUEST" }],
    });
    expect(
      repository.compactionImportedHistoryExcerpt(session.id, native.seq + 1, native.seq + 1, 1024),
    ).toBeNull();
    repository.removeSetting(`history.import.${session.id}`);
    expect(
      repository.compactionImportedHistoryExcerpt(session.id, latest.seq, latest.seq, 1024),
    ).toBeNull();
  });

  it("rejects stale import anchors and structured tool records", () => {
    const { session, original, latest } = imported();
    const metadata = repository.getSetting(`history.import.${session.id}`) as Record<
      string,
      unknown
    >;
    repository.setSetting(`history.import.${session.id}`, {
      ...metadata,
      throughId: "missing-source-anchor",
    });
    expect(
      repository.compactionImportedHistoryExcerpt(session.id, latest.seq, latest.seq, 1024),
    ).toBeNull();
    repository.setSetting(`history.import.${session.id}`, metadata);
    const parts: MessagePart[] = [
      { type: "text", text: giant },
      {
        type: "tool_call",
        name: "read_file",
        callId: "protected",
        arguments: "{}",
        status: "completed",
      },
    ];
    database
      .prepare("update messages set parts_json = ? where id = ?")
      .run(JSON.stringify(parts), original.id);
    expect(
      repository.compactionImportedHistoryExcerpt(session.id, latest.seq, latest.seq, 1024),
    ).toBeNull();
  });

  it("only permits unambiguously pre-import records for legacy provenance", () => {
    const { session, original, latest } = imported();
    repository.setSetting(`history.import.${session.id}`, {
      importedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(
      repository.compactionImportedHistoryExcerpt(session.id, latest.seq, latest.seq, 1024)?.message
        .id,
    ).toBe(original.id);
    for (const importedAt of ["2025-01-01T00:00:00.000Z", "invalid", undefined]) {
      repository.setSetting(`history.import.${session.id}`, { importedAt });
      expect(
        repository.compactionImportedHistoryExcerpt(session.id, latest.seq, latest.seq, 1024),
      ).toBeNull();
    }
  });

  it("does not read a giant record already covered by the checkpoint", () => {
    const { session, original, latest } = imported();
    const page = repository.compactionRecentHistoryPage(
      session.id,
      Number.MAX_SAFE_INTEGER,
      256,
      4096,
      original.seq,
    );
    expect(page.messages.map((message) => message.id)).toEqual([latest.id]);
    expect(page.blockedBySize).toBe(false);
    expect(page.hasMore).toBe(false);
  });
});
