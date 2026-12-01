import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { HISTORY_IMPORT_BYTE_BUDGET } from "../../shared/history-import";

const require = createRequire(import.meta.url);
const { createStaging, BYTE_BUDGET } = require(
  resolve(__dirname, "../../../resources/history-import/staging.cjs"),
);
const roots: string[] = [];
const writers: Array<{ close(): void }> = [];
afterEach(() => {
  for (const writer of writers.splice(0)) writer.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 0 });
});
function fixture(onProgress?: (progress: Record<string, number>) => void) {
  const root = mkdtempSync(join(tmpdir(), "mingshen-history-staging-test-"));
  roots.push(root);
  const file = join(root, "history-stage.sqlite");
  const writer = createStaging(file, onProgress);
  writers.push(writer);
  return { writer, file };
}
function session(messages: unknown) {
  return {
    source: "codex",
    sourceId: "fixture",
    origin: "synthetic",
    title: "Example",
    workspacePath: null,
    createdAt: "2026-01-01T02:00:00+02:00",
    updatedAt: null,
    archived: false,
    warnings: [],
    messages,
  };
}
function rows(file: string, sql: string) {
  const database = new DatabaseSync(file, { readOnly: true, allowExtension: false });
  try {
    return database.prepare(sql).all();
  } finally {
    database.close();
  }
}

describe("disk-backed history staging", () => {
  it("reports intermediate records separately from historical messages and propagates storage failures", () => {
    const updates: Array<Record<string, number>> = [];
    const { writer, file } = fixture((progress) => updates.push(progress));
    const buffer = writer.createMessages();
    for (let index = 0; index < 256; index++) buffer.push({ event: index });
    expect(updates.at(-1)).toMatchObject({ sessions: 0, messages: 0, recordsProcessed: 256 });
    const scratch = writer.createScratchStore();
    for (let index = 0; index < 256; index++) scratch.put(String(index), { ancestor: index });
    expect(updates.at(-1)).toMatchObject({ sessions: 0, messages: 0, recordsProcessed: 512 });
    const database = new DatabaseSync(file, { allowExtension: false });
    try {
      database.exec("DROP TABLE scratch");
      expect(() => scratch.put("failure", {})).toThrowError(
        expect.objectContaining({
          code: "HISTORY_STAGING_FAILED",
          historyCode: "ERR_SQLITE_ERROR",
        }),
      );
      expect(scratch.size).toBe(256);
    } finally {
      database.close();
    }
    // The missing table deliberately prevents disposal in this fixture.
    writers.splice(writers.indexOf(writer), 1);
    expect(() => writer.close()).toThrowError(
      expect.objectContaining({ code: "HISTORY_STAGING_FAILED" }),
    );
  });

  it("uses the same 10 GiB content budget as the host and hashes a streamed session exactly like the old implementation", () => {
    expect(BYTE_BUDGET).toBe(HISTORY_IMPORT_BYTE_BUDGET);
    expect(BYTE_BUDGET).toBe(10_737_418_240);
    const { writer, file } = fixture();
    const messages = writer.createMessages();
    const first = { role: "user", text: "Synthetic question", createdAt: null, kind: "text" };
    const second = {
      role: "assistant",
      text: "Synthetic tool output",
      createdAt: null,
      kind: "tool",
    };
    messages.push(first, second);
    writer.beginSource();
    writer.stageSession(session(messages));
    writer.commitSource();
    expect(messages.length).toBe(0);
    const metadata = JSON.parse(String(rows(file, "SELECT data FROM sessions")[0]?.data));
    const expected = createHash("sha256")
      .update(
        JSON.stringify([
          "codex",
          "fixture",
          null,
          "Example",
          "2026-01-01T00:00:00.000Z",
          null,
          false,
          [first, second],
        ]),
      )
      .digest("hex");
    expect(metadata).toMatchObject({
      digest: expected,
      messageCount: 2,
      excerpt: "Synthetic question",
      byteCount: Buffer.byteLength(`${first.text}[历史工具记录，仅供阅读]\n${second.text}`),
    });
    expect(
      rows(file, "SELECT data FROM messages").map((row) => JSON.parse(String(row.data))),
    ).toEqual([first, second]);
  });

  it("supports rollback, replacement and ordered scratch traversal without accumulating message bodies in arrays", () => {
    const { writer } = fixture();
    const messages = writer.createMessages();
    messages.push({ text: "first" }, { text: "obsolete" }, { text: "remove" });
    expect(messages.pop()).toEqual({ text: "remove" });
    messages.set(1, { text: "replacement" });
    expect(messages[1]).toEqual({ text: "replacement" });
    messages.truncate(1);
    expect([...messages]).toEqual([{ text: "first" }]);
    messages.dispose();
    expect(() => messages.get(0)).toThrow("disposed");
    const scratch = writer.createScratchStore();
    scratch.put("b", { position: 0 });
    scratch.put("a", { position: 1 });
    scratch.put("b", { position: 2 });
    expect([...scratch.entries()]).toEqual([
      ["b", { position: 2 }],
      ["a", { position: 1 }],
    ]);
    expect([...scratch.values({ reverse: true })]).toEqual([{ position: 1 }, { position: 2 }]);
    expect(scratch.get("missing")).toBeUndefined();
    scratch.delete("b");
    expect(scratch.size).toBe(1);
    scratch.dispose();
  });

  it("rolls back an inconsistent source and removes conflicting duplicate sessions", () => {
    const { writer, file } = fixture();
    writer.beginSource();
    const first = writer.stageSession(session([{ role: "user", text: "first" }]));
    const duplicate = writer.stageSession({
      ...session([{ role: "user", text: "duplicate" }]),
      sourceId: "duplicate",
    });
    writer.removeStagedSession(duplicate);
    writer.markStagedSessionsForReview([first], "Verify this source.");
    writer.commitSource();
    writer.beginSource();
    writer.stageSession({
      ...session([{ role: "user", text: "unverified source" }]),
      sourceId: "unverified",
    });
    writer.rollbackSource();
    expect(writer.usage()).toMatchObject({ sessions: 1, messages: 1 });
    const metadata = rows(file, "SELECT data FROM sessions").map((row) =>
      JSON.parse(String(row.data)),
    );
    expect(metadata).toHaveLength(1);
    expect(metadata[0]).toMatchObject({ requiresReview: true, warnings: ["Verify this source."] });
    expect(rows(file, "SELECT data FROM messages")).toHaveLength(1);
  });

  it("does not leave a half-written session after malformed output or an oversized message", () => {
    const { writer, file } = fixture();
    writer.beginSource();
    expect(() =>
      writer.stageSession(
        session([
          { role: "user", text: "valid" },
          { role: "system", text: "invalid" },
        ]),
      ),
    ).toThrow();
    try {
      writer.stageSession(session([{ role: "user", text: "x".repeat(8 * 1024 * 1024 + 1) }]));
    } catch (error) {
      expect(error).toMatchObject({ code: "HISTORY_STAGING_FAILED" });
    }
    writer.commitSource();
    expect(rows(file, "SELECT data FROM sessions")).toEqual([]);
    expect(rows(file, "SELECT data FROM messages")).toEqual([]);
  });
});
