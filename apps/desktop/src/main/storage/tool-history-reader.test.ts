import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseToolHistoryParts, readToolHistoryRows } from "./tool-history-reader";

type HistoryRow = {
  id: string;
  sessionId: string;
  seq: number;
  createdAt: string;
  bytes: number;
};

describe("isolated tool history reader", () => {
  let directory: string;
  let databasePath: string;
  let db: DatabaseSync;

  const createdAt = "2026-01-01T00:00:00.000Z";

  function insert(id: string, sessionId: string, seq: number, json: string): HistoryRow {
    db.prepare(
      "insert into messages (id, session_id, seq, created_at, parts_json) values (?, ?, ?, ?, ?)",
    ).run(id, sessionId, seq, createdAt, json);
    return { id, sessionId, seq, createdAt, bytes: Buffer.byteLength(json, "utf8") };
  }

  function parseInserted(row: HistoryRow) {
    const parts = db
      .prepare("select parts_json from messages where id = ?")
      .get(row.id)?.parts_json;
    if (typeof parts !== "string") throw new Error("Missing test fixture");
    return parseToolHistoryParts(parts, row);
  }

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "mingshen-tool-reader-"));
    databasePath = join(directory, "fixture.sqlite");
    db = new DatabaseSync(databasePath);
    db.exec(`create table messages (
      id text primary key,
      session_id text not null,
      seq integer not null,
      created_at text not null,
      parts_json text not null,
      unique(session_id, seq)
    )`);
  });

  afterEach(async () => {
    db.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("returns ordered tool metadata without exposing text or result bodies", async () => {
    const first = insert(
      "first",
      "session-one",
      1,
      JSON.stringify([
        { type: "text", text: "PRIVATE_SYNTHETIC_INPUT" },
        { type: "tool_call", callId: "call-一", name: "write_file", arguments: '{"path":"a"}' },
        {
          type: "tool_result",
          callId: "call-一",
          isError: false,
          outcome: { effect: "none" },
          output: "PRIVATE_SYNTHETIC_OUTPUT",
        },
      ]),
    );
    const second = insert(
      "second",
      "session-two",
      9,
      JSON.stringify([
        { type: "tool_call", callId: "call-2", name: "read_file", arguments: { path: "乙" } },
        { type: "tool_result", callId: "call-2" },
      ]),
    );
    const actual = await readToolHistoryRows(databasePath, [first, second]);
    expect(actual).toEqual([
      {
        id: "first",
        seq: 1,
        events: [
          {
            seq: 1,
            createdAt,
            type: "tool_call",
            callId: "call-一",
            name: "write_file",
            arguments: '{"path":"a"}',
          },
          {
            seq: 1,
            createdAt,
            type: "tool_result",
            callId: "call-一",
            isError: false,
            effect: "none",
          },
        ],
      },
      {
        id: "second",
        seq: 9,
        events: [
          {
            seq: 9,
            createdAt,
            type: "tool_call",
            callId: "call-2",
            name: "read_file",
            arguments: '{"path":"乙"}',
          },
          { seq: 9, createdAt, type: "tool_result", callId: "call-2", isError: true },
        ],
      },
    ]);
    expect(parseInserted(first)).toEqual(actual[0]?.events);
    expect(parseInserted(second)).toEqual(actual[1]?.events);
    expect(JSON.stringify(actual)).not.toContain("PRIVATE_SYNTHETIC");
    expect(await readToolHistoryRows(databasePath, [])).toEqual([]);
  });

  it("preserves existing result-error semantics for false, zero and unknown values", async () => {
    const row = insert(
      "flags",
      "session-one",
      1,
      JSON.stringify([
        { type: "tool_result", callId: "false", isError: false },
        { type: "tool_result", callId: "zero", isError: 0 },
        { type: "tool_result", callId: "true", isError: true },
        { type: "tool_result", callId: "null", isError: null },
      ]),
    );
    const result = await readToolHistoryRows(databasePath, [row]);
    expect(result[0]?.events.map((event) => event.isError)).toEqual([false, false, true, true]);
    expect(parseInserted(row)).toEqual(result[0]?.events);
  });

  it("fails closed for corrupt JSON and invalid tool metadata", async () => {
    const cases: Array<[string, string]> = [
      ["bad-json", "not-json"],
      ["not-array", JSON.stringify({ type: "text", text: "not a message array" })],
      ["missing-call-id", JSON.stringify([{ type: "tool_result", isError: false }])],
      [
        "invalid-name",
        JSON.stringify([{ type: "tool_call", callId: "x", name: 7, arguments: "{}" }]),
      ],
      [
        "invalid-arguments",
        JSON.stringify([{ type: "tool_call", callId: "x", name: "read", arguments: 7 }]),
      ],
      [
        "non-finite-arguments",
        '[{"type":"tool_call","callId":"x","name":"office_document","arguments":{"output_path":1e400}}]',
      ],
    ];
    for (const [id, json] of cases) {
      const row = insert(id, id, 1, json);
      expect(() => parseInserted(row)).toThrow();
      await expect(readToolHistoryRows(databasePath, [row])).rejects.toThrow();
    }
  });

  it("rechecks the row identity and UTF-8 byte length against the database", async () => {
    const row = insert(
      "unicode",
      "session-one",
      4,
      JSON.stringify([{ type: "text", text: "中文😀" }]),
    );
    expect(row.bytes).toBeGreaterThan(JSON.stringify([{ type: "text", text: "中文😀" }]).length);
    for (const changed of [
      { ...row, id: "wrong-id" },
      { ...row, sessionId: "wrong-session" },
      { ...row, seq: 5 },
      { ...row, bytes: row.bytes - 1 },
    ]) {
      await expect(readToolHistoryRows(databasePath, [changed])).rejects.toThrow();
    }
    db.prepare("update messages set parts_json = ? where id = ?").run(
      JSON.stringify([{ type: "text", text: "变更后的消息" }]),
      row.id,
    );
    await expect(readToolHistoryRows(databasePath, [row])).rejects.toThrow();
    expect(db.prepare("select parts_json from messages where id = ?").get(row.id)?.parts_json).toBe(
      JSON.stringify([{ type: "text", text: "变更后的消息" }]),
    );
  });

  it("bounds per-row, batch, argument and returned-event budgets", async () => {
    const one = insert(
      "one",
      "one",
      1,
      JSON.stringify([{ type: "text", text: "a".repeat(600_000) }]),
    );
    const two = insert(
      "two",
      "two",
      1,
      JSON.stringify([{ type: "text", text: "b".repeat(600_000) }]),
    );
    await expect(readToolHistoryRows(databasePath, [one, two])).rejects.toThrow();
    const overRow = { ...one, bytes: 64 * 1024 * 1024 + 1 };
    await expect(readToolHistoryRows(databasePath, [overRow])).rejects.toThrow();
    await expect(
      readToolHistoryRows(
        databasePath,
        Array.from({ length: 33 }, () => one),
      ),
    ).rejects.toThrow();

    const overArguments = insert(
      "arguments",
      "arguments",
      1,
      JSON.stringify([
        { type: "tool_call", callId: "x", name: "read", arguments: "中".repeat(350_000) },
      ]),
    );
    expect(() => parseInserted(overArguments)).toThrow();
    await expect(readToolHistoryRows(databasePath, [overArguments])).rejects.toThrow();

    const overEvents = insert(
      "events",
      "events",
      1,
      JSON.stringify(
        Array.from({ length: 4097 }, (_, index) => ({
          type: "tool_result",
          callId: `call-${index}`,
          isError: false,
        })),
      ),
    );
    expect(() => parseInserted(overEvents)).toThrow();
    await expect(readToolHistoryRows(databasePath, [overEvents])).rejects.toThrow();
  });

  it("allows a single row over the batch threshold and enforces the returned-metadata budget", async () => {
    const largeText = insert(
      "large",
      "large",
      1,
      JSON.stringify([{ type: "text", text: "a".repeat(1_100_000) }]),
    );
    expect(await readToolHistoryRows(databasePath, [largeText])).toEqual([
      { id: "large", seq: 1, events: [] },
    ]);
    expect(parseInserted(largeText)).toEqual([]);
    const next = insert("next", "next", 1, JSON.stringify([{ type: "text", text: "next" }]));
    await expect(readToolHistoryRows(databasePath, [largeText, next])).rejects.toThrow();
    const largeMetadata = insert(
      "large-metadata",
      "large-metadata",
      1,
      JSON.stringify(
        Array.from({ length: 3 }, (_, index) => ({
          type: "tool_call",
          callId: `call-${index}`,
          name: "read",
          arguments: "a".repeat(750_000),
        })),
      ),
    );
    expect(() => parseInserted(largeMetadata)).toThrow();
    await expect(readToolHistoryRows(databasePath, [largeMetadata])).rejects.toThrow();
  });

  it("rejects cancellation both before starting and after a read is requested", async () => {
    const row = insert("cancel", "cancel", 1, JSON.stringify([{ type: "text", text: "data" }]));
    const alreadyCancelled = new AbortController();
    alreadyCancelled.abort();
    await expect(
      readToolHistoryRows(databasePath, [row], alreadyCancelled.signal),
    ).rejects.toThrow();
    const running = new AbortController();
    const result = readToolHistoryRows(databasePath, [row], running.signal);
    running.abort();
    await expect(result).rejects.toThrow();
  });

  it("removes a cancelled waiter without starting a third worker", async () => {
    const row = insert("queued", "queued", 1, JSON.stringify([{ type: "text", text: "data" }]));
    const workers: ControlledWorker[] = [];
    class ControlledWorker extends EventEmitter {
      constructor() {
        super();
        workers.push(this);
      }

      terminate(): Promise<number> {
        return Promise.resolve(1);
      }
    }
    vi.resetModules();
    vi.doMock("node:worker_threads", () => ({ Worker: ControlledWorker }));
    const controllers = Array.from({ length: 3 }, () => new AbortController());
    const pending: Promise<unknown>[] = [];
    try {
      const isolated = await import("./tool-history-reader");
      pending.push(isolated.readToolHistoryRows(databasePath, [row], controllers[0]?.signal));
      pending.push(isolated.readToolHistoryRows(databasePath, [row], controllers[1]?.signal));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(workers).toHaveLength(2);
      pending.push(isolated.readToolHistoryRows(databasePath, [row], controllers[2]?.signal));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(workers).toHaveLength(2);
      controllers[2]?.abort();
      await expect(pending[2]).rejects.toThrow();
      expect(workers).toHaveLength(2);
    } finally {
      for (const controller of controllers) controller.abort();
      await Promise.allSettled(pending);
      vi.doUnmock("node:worker_threads");
      vi.resetModules();
    }
  });
});
