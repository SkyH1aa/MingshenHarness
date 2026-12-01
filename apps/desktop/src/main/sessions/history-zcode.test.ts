import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ParsedHistorySession } from "../../shared/history-import";

type Result = {
  sessions: ParsedHistorySession[];
  status: string;
  warnings: string[];
};
type FixtureIo = {
  exists: (file: string) => Promise<boolean>;
  statPath: (file: string) => Promise<"file" | "directory" | null>;
  readDatabase: <T>(file: string, callback: (db: DatabaseSync) => T) => Promise<T>;
  readDatabaseSnapshot?: <T>(file: string, callback: (db: DatabaseSync) => T) => Promise<T>;
  limits?: () => { sessions: number; messages: number; outputBytes: number };
  createMessages?: () => ParsedHistorySession["messages"] & { dispose: () => void };
  stageSession?: (session: ParsedHistorySession) => void;
};
const { collectSource } = createRequire(import.meta.url)(
  "../../../resources/history-import/zcode.cjs",
) as {
  collectSource: (
    source: string,
    context: { home: string },
    customPath: string | undefined,
    io: FixtureIo,
  ) => Promise<Result>;
};

const home = resolve(tmpdir(), "mingshen-zcode-synthetic-home");
const root = join(home, ".zcode");
const historyPath = join(root, "cli", "db", "db.sqlite");
const indexPath = join(root, "v2", "tasks-index.sqlite");
const workspace = resolve(home, "synthetic-workspace");
const opened: DatabaseSync[] = [];

function database(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  opened.push(db);
  return db;
}

function history(): DatabaseSync {
  const db = database();
  db.exec(`
    CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_created INTEGER,
      time_updated INTEGER, time_deleted INTEGER, time_archived INTEGER, task_type TEXT, parent_id TEXT);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT, sequence INTEGER);
    CREATE TABLE part (id TEXT PRIMARY KEY, session_id TEXT, message_id TEXT, time_created INTEGER, data TEXT, sequence INTEGER);
    CREATE TABLE session_purge (session_id TEXT PRIMARY KEY, state TEXT);
  `);
  return db;
}

function index(): DatabaseSync {
  const db = database();
  db.exec(`CREATE TABLE tasks (
    task_id TEXT, workspace_path TEXT, title TEXT, acp_session_id TEXT, deleted INTEGER, archived INTEGER
  )`);
  return db;
}

function ioFor(databases: Map<string, DatabaseSync>, directories = new Set<string>()): FixtureIo {
  return {
    exists: async (file) => databases.has(file),
    statPath: async (file) =>
      databases.has(file) ? "file" : directories.has(file) ? "directory" : null,
    readDatabase: async (file, callback) => {
      const db = databases.get(file);
      if (!db) throw new Error("fixture database missing");
      return callback(db);
    },
  };
}

function addSession(
  db: DatabaseSync,
  id: string,
  options: {
    deleted?: number | null;
    archived?: number | null;
    type?: string;
    parent?: string | null;
    title?: string;
    directory?: string;
    updated?: number;
  } = {},
): void {
  db.prepare("INSERT INTO session VALUES (?,?,?,?,?,?,?,?,?)").run(
    id,
    options.directory ?? workspace,
    options.title ?? id,
    1000,
    options.updated ?? 5000,
    options.deleted ?? null,
    options.archived ?? null,
    options.type ?? "interactive",
    options.parent ?? null,
  );
}

function addMessage(
  db: DatabaseSync,
  session: string,
  id: string,
  role: string,
  sequence: number,
  extra = {},
): void {
  db.prepare("INSERT INTO message VALUES (?,?,?,?,?)").run(
    id,
    session,
    2000 + sequence,
    JSON.stringify({ role, ...extra }),
    sequence,
  );
}

function addPart(
  db: DatabaseSync,
  session: string,
  message: string,
  id: string,
  sequence: number,
  data: object,
): void {
  db.prepare("INSERT INTO part VALUES (?,?,?,?,?,?)").run(
    id,
    session,
    message,
    3000 + sequence,
    JSON.stringify(data),
    sequence,
  );
}

function addText(db: DatabaseSync, session: string, message: string, value: string): void {
  addMessage(db, session, message, "user", 0);
  addPart(db, session, message, `${message}-part`, 0, { type: "text", text: value });
}

function scan(
  databases: Map<string, DatabaseSync>,
  customPath?: string,
  directories?: Set<string>,
): Promise<Result> {
  return collectSource("zcode", { home }, customPath, ioFor(databases, directories));
}

afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

describe("Zcode historical conversation reader", () => {
  it("preserves ordered user/assistant text and static tool history, excluding hidden content", async () => {
    const db = history();
    const idx = index();
    addSession(db, "one");
    idx
      .prepare("INSERT INTO tasks VALUES (?,?,?,?,?,?)")
      .run("one", workspace, "项目会话", "one", 0, 1);
    addMessage(db, "one", "second", "assistant", 1, {
      semantics: {
        origin: "agent_runtime",
        kind: "assistant_response",
        uiVisibility: "visible",
        transcriptVisibility: "visible",
        providerVisibility: "visible",
      },
    });
    addMessage(db, "one", "first", "user", 0);
    addMessage(db, "one", "hidden", "user", 2, { semantics: { transcriptVisibility: "hidden" } });
    addMessage(db, "one", "system", "system", 3);
    addMessage(db, "one", "model-only", "user", 4, { visibility: "model-only" });
    addMessage(db, "one", "synthetic-message", "assistant", 5, { synthetic: true });
    addMessage(db, "one", "summary", "assistant", 6, { semantics: { kind: "compact_summary" } });
    addMessage(db, "one", "ignored", "user", 7);
    addMessage(db, "one", "model-only-part", "user", 8);
    addMessage(db, "one", "internal-source", "user", 9, { metadata: { source: "subagent" } });
    addPart(db, "one", "first", "question", 0, { type: "text", text: "问题" });
    addPart(db, "one", "first", "synthetic", 1, {
      type: "text",
      text: "generated",
      synthetic: true,
    });
    addPart(db, "one", "second", "answer", 0, { type: "text", text: "答复", blockIndex: 1 });
    addPart(db, "one", "second", "tool", 1, {
      type: "tool",
      tool: "read",
      blockIndex: 0,
      state: { status: "completed", input: { file: "a" }, output: "done" },
    });
    addPart(db, "one", "second", "reasoning", 2, {
      type: "reasoning",
      text: "private",
      blockIndex: 2,
    });
    addPart(db, "one", "second", "file", 3, { type: "file", url: "ignored" });
    addPart(db, "one", "hidden", "hidden-part", 0, { type: "text", text: "not visible" });
    addPart(db, "one", "system", "system-part", 0, { type: "text", text: "system prompt" });
    addPart(db, "one", "model-only", "model-only-text", 0, { type: "text", text: "model hidden" });
    addPart(db, "one", "synthetic-message", "synthetic-text", 0, {
      type: "text",
      text: "synthetic message",
    });
    addPart(db, "one", "summary", "summary-text", 0, { type: "text", text: "private summary" });
    addPart(db, "one", "ignored", "ignored-part", 0, {
      type: "text",
      text: "ignored text",
      ignored: true,
    });
    addPart(db, "one", "model-only-part", "model-only-hidden", 0, {
      type: "text",
      text: "model-only-part",
      metadata: { visibility: "model-only" },
    });
    addPart(db, "one", "internal-source", "internal-text", 0, {
      type: "text",
      text: "internal source",
    });

    const result = await scan(
      new Map([
        [historyPath, db],
        [indexPath, idx],
      ]),
    );
    expect(result.status).toBe("found");
    const session = result.sessions[0];
    if (!session) throw new Error("Expected a Zcode fixture session");
    expect(session).toMatchObject({
      title: "项目会话",
      workspacePath: workspace,
      createdAt: "1970-01-01T00:00:01.000Z",
      updatedAt: "1970-01-01T00:00:05.000Z",
      archived: true,
    });
    expect(session.messages.map((message) => [message.role, message.kind, message.text])).toEqual([
      ["user", "text", "问题"],
      ["assistant", "tool", '工具：read\n状态：completed\n参数：{"file":"a"}\n结果：done'],
      ["assistant", "text", "答复"],
    ]);
    expect(session.messages[0]?.createdAt).toBe("1970-01-01T00:00:03.000Z");
    expect(session.warnings.join(" ")).toContain("附件引用未导入");
    expect(session.warnings.join(" ")).toContain("非文本或未知类型");
    expect(JSON.stringify(session.messages)).not.toMatch(
      /private|generated|not visible|system prompt|model hidden|synthetic message|ignored text|model-only-part|internal source/,
    );
  });

  it("filters deleted, purge and internal sessions while matching legacy IDs and archive state", async () => {
    const db = history();
    const idx = index();
    for (const id of ["visible", "legacy", "soft", "purged", "index-deleted", "child", "fork"]) {
      addSession(db, id, {
        deleted: id === "soft" ? 123 : null,
        type: id === "child" ? "subagent_child" : id === "fork" ? "fork" : "interactive",
        parent: id === "child" || id === "fork" ? "visible" : null,
        archived: id === "fork" ? 123 : null,
      });
      addText(db, id, `m-${id}`, id);
    }
    db.prepare("INSERT INTO session_purge VALUES (?,?)").run("purged", "deleting");
    const insert = idx.prepare("INSERT INTO tasks VALUES (?,?,?,?,?,?)");
    insert.run("visible", workspace, "Visible", null, 0, 0);
    insert.run("new-task", workspace, "Legacy", "legacy", 0, 1);
    insert.run("index-deleted", workspace, "Deleted", null, 1, 0);
    insert.run("fork", workspace, "Fork", null, 0, 0);
    const result = await scan(
      new Map([
        [historyPath, db],
        [indexPath, idx],
      ]),
    );
    expect(result.sessions.map((item) => item.title).sort()).toEqual(["Fork", "Legacy", "Visible"]);
    expect(result.sessions.find((item) => item.title === "Legacy")?.archived).toBe(true);
    expect(result.sessions.find((item) => item.title === "Fork")?.archived).toBe(true);
    expect(result.warnings.join(" ")).toContain("子 Agent");
  });

  it("warns for missing, unreadable or unmatched index, missing delete state, and sanitizes titles", async () => {
    const db = history();
    addSession(db, "one", { title: `a\n${"b".repeat(300)}`, directory: "relative" });
    addText(db, "one", "m", "hello");
    db.exec("DROP TABLE session_purge");
    const missing = await scan(new Map([[historyPath, db]]));
    const first = missing.sessions[0];
    if (!first) throw new Error("Expected a Zcode fixture session");
    expect(first.title.length).toBe(256);
    expect(first.title).not.toMatch(/[\n\r]/);
    expect(first.workspacePath).toBeNull();
    expect(first.warnings.join(" ")).toContain("删除状态未验证");
    expect(first.warnings.join(" ")).toContain("标题");
    expect(first.warnings.join(" ")).toContain("工作目录");
    expect(missing.warnings.join(" ")).toContain("未找到");

    const broken = database();
    broken.exec(
      "CREATE VIEW tasks AS SELECT 'x' AS task_id, 'x' AS workspace_path, 0 AS deleted, 0 AS archived",
    );
    const unreadable = await scan(
      new Map([
        [historyPath, db],
        [indexPath, broken],
      ]),
    );
    expect(unreadable.status).toBe("error");
    expect(unreadable.sessions).toEqual([]);
    expect(unreadable.warnings.join(" ")).toContain("不可安全读取");
  });

  it("rejects a view, virtual table, generated required column, and unknown schema", async () => {
    for (const variant of ["view", "virtual", "generated", "unknown"]) {
      const db = history();
      if (variant === "view")
        db.exec(
          "DROP TABLE message; CREATE VIEW message AS SELECT 'm' id, 's' session_id, 0 time_created, '{}' data",
        );
      if (variant === "virtual")
        db.exec(
          "DROP TABLE session; CREATE VIRTUAL TABLE session USING fts5(id, directory, title, time_created, time_updated)",
        );
      if (variant === "generated")
        db.exec(
          "DROP TABLE part; CREATE TABLE part (id TEXT, session_id TEXT, message_id TEXT, time_created INTEGER, data TEXT GENERATED ALWAYS AS ('{}') STORED)",
        );
      if (variant === "unknown") db.exec("DROP TABLE part; CREATE TABLE part (different TEXT)");
      const result = await scan(new Map([[historyPath, db]]));
      expect(result.status, variant).toBe("error");
      expect(result.sessions, variant).toEqual([]);
    }
  });

  it("rejects an excessively wide schema without materializing all column metadata", async () => {
    const db = history();
    db.exec("DROP TABLE part");
    const extras = Array.from({ length: 257 }, (_, index) => `extra_${index} TEXT`).join(", ");
    db.exec(
      `CREATE TABLE part (id TEXT, session_id TEXT, message_id TEXT, time_created INTEGER, data TEXT, ${extras})`,
    );
    const result = await scan(new Map([[historyPath, db]]));
    expect(result.status).toBe("error");
    expect(result.sessions).toEqual([]);
  });

  it("does not restore deleted content when the existing task index cannot be checked", async () => {
    const db = history();
    addSession(db, "one");
    addText(db, "one", "m", "hello");
    const databases = new Map([[historyPath, db]]);
    const io = ioFor(databases);
    io.exists = async (file) => {
      if (file === indexPath) throw new Error("linked or unreadable index");
      return databases.has(file);
    };
    const result = await collectSource("zcode", { home }, undefined, io);
    expect(result.status).toBe("error");
    expect(result.sessions).toEqual([]);
    expect(result.warnings.join(" ")).toContain("关闭 Zcode");
  });

  it("retains explicitly visible user text that quotes an internal marker", async () => {
    const db = history();
    addSession(db, "one");
    addMessage(db, "one", "m", "user", 0, {
      semantics: { origin: "real_user", providerVisibility: "visible" },
    });
    addPart(db, "one", "m", "p", 0, {
      type: "text",
      text: "Please explain: Conversation rewind applied.",
    });
    const result = await scan(new Map([[historyPath, db]]));
    expect(result.sessions[0]?.messages[0]?.text).toContain("Conversation rewind applied.");
  });

  it("finds a user session behind many internal child sessions", async () => {
    const db = history();
    for (let i = 0; i < 501; i++)
      addSession(db, `child-${i}`, { type: "subagent_child", updated: 6000 });
    addSession(db, "visible", { updated: 5000 });
    addText(db, "visible", "visible-message", "kept");
    const result = await scan(new Map([[historyPath, db]]));
    expect(result.sessions.map((item) => item.title)).toEqual(["visible"]);
    expect(result.warnings.join(" ")).toContain("子 Agent");
  });

  it("keeps all sessions beyond the former 500-session limit", async () => {
    const db = history();
    db.exec("BEGIN");
    for (let i = 0; i < 501; i++) {
      addSession(db, `s-${i}`);
      addText(db, `s-${i}`, `m-${i}`, "x");
    }
    db.exec("COMMIT");
    const result = await scan(new Map([[historyPath, db]]));
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(501);
    expect(result.sessions.every((item) => !item.requiresReview)).toBe(true);
    expect(result.warnings.join(" ")).not.toContain("安全预算");
  });

  it("retains a partial session within the source message allowance", async () => {
    const db = history();
    addSession(db, "one");
    addText(db, "one", "first", "first");
    addText(db, "one", "second", "second");
    addText(db, "one", "third", "third");
    const io = ioFor(new Map([[historyPath, db]]));
    io.limits = () => ({ sessions: 3, messages: 2, outputBytes: 10_000 });

    const result = await collectSource("zcode", { home }, undefined, io);
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.messages.map((item) => item.text)).toEqual(["first", "second"]);
    expect(result.sessions[0]?.requiresReview).toBe(true);
    expect(result.sessions[0]?.warnings.join(" ")).toContain("安全预算");
    expect(result.warnings.join(" ")).toContain("安全预算");
  });

  it("applies the source session and serialized output allowances", async () => {
    const db = history();
    addSession(db, "first", { updated: 6000 });
    addSession(db, "second", { updated: 5000 });
    addText(db, "first", "first-message", "one");
    addText(db, "second", "second-message", "two");
    const io = ioFor(new Map([[historyPath, db]]));
    io.limits = () => ({ sessions: 1, messages: 10, outputBytes: 10_000 });
    const limitedSessions = await collectSource("zcode", { home }, undefined, io);
    expect(limitedSessions.sessions.map((item) => item.title)).toEqual(["first"]);
    expect(limitedSessions.warnings.join(" ")).toContain("安全预算");

    io.limits = () => ({ sessions: 10, messages: 10, outputBytes: 1 });
    const limitedBytes = await collectSource("zcode", { home }, undefined, io);
    expect(limitedBytes.status).toBe("error");
    expect(limitedBytes.sessions).toEqual([]);
    expect(limitedBytes.warnings.join(" ")).toContain("安全预算");
  });

  it("uses the snapshot reader for both task index and session database when supplied", async () => {
    const db = history();
    const idx = index();
    addSession(db, "one");
    addText(db, "one", "m", "hello");
    const io = ioFor(
      new Map([
        [historyPath, db],
        [indexPath, idx],
      ]),
    );
    const snapshotPaths: string[] = [];
    const readDatabase = io.readDatabase;
    io.readDatabaseSnapshot = async (file, callback) => {
      snapshotPaths.push(file);
      return readDatabase(file, callback);
    };
    io.readDatabase = async () => {
      throw new Error("Legacy database reader should not be used");
    };
    const result = await collectSource("zcode", { home }, undefined, io);
    expect(result.status).toBe("found");
    expect(snapshotPaths).toEqual([indexPath, historyPath]);
  });

  it("retains completed sessions when the snapshot read budget expires between sessions", async () => {
    const db = history();
    addSession(db, "first", { updated: 6000 });
    addSession(db, "second", { updated: 5000 });
    addText(db, "first", "first-message", "one");
    addText(db, "second", "second-message", "two");
    const io = ioFor(new Map([[historyPath, db]]));
    let messageQueries = 0;
    const metered = new Proxy(db, {
      get(target, property) {
        if (property === "prepare") {
          return (sql: string) => {
            const statement = target.prepare(sql);
            return new Proxy(statement, {
              get(prepared, member) {
                if (member === "iterate" && sql.includes("FROM message WHERE session_id=")) {
                  return function* (...args: SQLInputValue[]) {
                    if (++messageQueries === 2)
                      throw Object.assign(new Error("read budget"), {
                        code: "HISTORY_READ_BUDGET",
                      });
                    yield* prepared.iterate(...args);
                  };
                }
                const value: unknown = Reflect.get(prepared, member, prepared);
                return typeof value === "function" ? value.bind(prepared) : value;
              },
            });
          };
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    io.readDatabaseSnapshot = async (_file, callback) => callback(metered);

    const result = await collectSource("zcode", { home }, undefined, io);
    expect(result.status).toBe("found");
    expect(result.sessions.map((item) => item.title)).toEqual(["first"]);
    expect(result.sessions[0]?.requiresReview).not.toBe(true);
    expect(result.warnings.join(" ")).toContain("安全预算");
  });

  it.each([
    ["HISTORY_SOURCE_CHANGED", "扫描期间发生变化"],
    ["HISTORY_READ_BUDGET", "读取预算"],
    ["HISTORY_SNAPSHOT_BUDGET", "快照大小预算"],
    ["HISTORY_DATABASE_JOURNAL", "回滚日志"],
  ])("explains a snapshot failure %s without exposing its internal message", async (code, hint) => {
    const db = history();
    const io = ioFor(new Map([[historyPath, db]]));
    io.readDatabaseSnapshot = async () => {
      throw Object.assign(new Error("private details"), { code });
    };
    const result = await collectSource("zcode", { home }, undefined, io);
    expect(result.status).toBe("error");
    expect(result.warnings.join(" ")).toContain(hint);
    expect(result.warnings.join(" ")).not.toContain("private details");
  });

  it("accepts explicit database/root paths and keeps the source ID stable across equivalent paths", async () => {
    const db = history();
    addSession(db, "one");
    addText(db, "one", "m", "hello");
    const databases = new Map([[historyPath, db]]);
    const defaultResult = await scan(databases);
    const direct = await scan(databases, join(root, "cli", "db", "..", "db", "db.sqlite"));
    const folder = await scan(databases, root, new Set([root]));
    expect(direct.sessions[0]?.sourceId).toBe(defaultResult.sessions[0]?.sourceId);
    expect(folder.sessions[0]?.sourceId).toBe(defaultResult.sessions[0]?.sourceId);
    expect(direct.sessions[0]?.origin).toBe(historyPath);
    expect(defaultResult.sessions[0]?.sourceId).toMatch(/^[0-9a-f]{64}$/);
  });

  it("keeps more than 10000 messages and continues to later sessions", async () => {
    const db = history();
    addSession(db, "long", { updated: 6000 });
    addSession(db, "other", { updated: 5000 });
    db.exec("BEGIN");
    const message = db.prepare("INSERT INTO message VALUES (?,?,?,?,?)");
    const part = db.prepare("INSERT INTO part VALUES (?,?,?,?,?,?)");
    for (let i = 0; i < 10001; i++) {
      const id = `m-${i}`;
      message.run(id, "long", i, '{"role":"user"}', i);
      part.run(`p-${i}`, "long", id, i, '{"type":"text","text":"x"}', i);
    }
    addText(db, "other", "last", "later");
    db.exec("COMMIT");
    const result = await scan(new Map([[historyPath, db]]));
    expect(result.sessions.find((item) => item.title === "long")?.messages).toHaveLength(10001);
    expect(result.sessions.find((item) => item.title === "long")?.requiresReview).not.toBe(true);
    expect(result.sessions.find((item) => item.title === "other")?.messages[0]?.text).toBe("later");
    expect(result.sessions.find((item) => item.title === "other")?.requiresReview).not.toBe(true);
    expect(result.warnings.join(" ")).not.toContain("安全预算");
  }, 20000);

  it("reports omitted oversized cells rather than failing the whole scan", async () => {
    const db = history();
    addSession(db, "one");
    addText(db, "one", "good", "kept");
    addMessage(db, "one", "large", "assistant", 1);
    addPart(db, "one", "large", "large-part", 0, {
      type: "text",
      text: "x".repeat(8 * 1024 * 1024),
    });
    const result = await scan(new Map([[historyPath, db]]));
    expect(result.sessions[0]?.messages.map((item) => item.text)).toEqual(["kept"]);
    expect(result.sessions[0]?.requiresReview).toBe(true);
    expect(result.sessions[0]?.warnings.join(" ")).toContain("过大或格式无效");
  });

  it("stages multiple conversations exceeding the former 20 MiB content limit", async () => {
    const db = history();
    const value = "Long synthetic fixture text. ".repeat(40000);
    db.exec("BEGIN");
    for (let index = 0; index < 21; index++) {
      addSession(db, `large-${index}`);
      addText(db, `large-${index}`, `message-${index}`, value);
    }
    db.exec("COMMIT");
    const io = ioFor(new Map([[historyPath, db]]));
    const counts: number[] = [];
    let active = 0;
    io.createMessages = () => {
      active++;
      return Object.assign([] as ParsedHistorySession["messages"], {
        dispose: () => {
          active--;
        },
      });
    };
    io.stageSession = (item) => {
      counts.push(item.messages[0]?.text.length ?? 0);
      (item.messages as ParsedHistorySession["messages"] & { dispose: () => void }).dispose();
    };
    const result = await collectSource("zcode", { home }, undefined, io);
    expect(result.status).toBe("found");
    expect(result.sessions).toEqual([]);
    expect(counts).toEqual(Array(21).fill(value.length));
    expect(active).toBe(0);
    expect(result.warnings.join(" ")).not.toContain("安全预算");
  }, 30000);

  it("propagates staging failures and releases the current message buffer", async () => {
    const db = history();
    addSession(db, "one");
    addText(db, "one", "message", "example");
    const io = ioFor(new Map([[historyPath, db]]));
    let active = 0;
    io.createMessages = () => {
      active++;
      return Object.assign([] as ParsedHistorySession["messages"], {
        dispose: () => {
          active--;
        },
      });
    };
    io.stageSession = () => {
      throw Object.assign(new Error("fixture"), { code: "HISTORY_STAGING_FAILED" });
    };
    await expect(collectSource("zcode", { home }, undefined, io)).rejects.toMatchObject({
      code: "HISTORY_STAGING_FAILED",
    });
    expect(active).toBe(0);
  });
});
