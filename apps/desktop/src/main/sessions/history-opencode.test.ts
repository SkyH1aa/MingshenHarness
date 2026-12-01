import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ParsedHistorySession } from "../../shared/history-import";

type Result = { sessions: ParsedHistorySession[]; status: string; warnings: string[] };
type FixtureIo = {
  exists: (file: string) => Promise<boolean>;
  statPath: (file: string) => Promise<"file" | "directory" | null>;
  listFiles: (
    directory: string,
    options?: {
      depth?: number;
      extensions?: string[];
      onSkipped?: (reason: string, path: string) => void;
    },
  ) => Promise<string[]>;
  readText: (file: string) => Promise<string>;
  readDatabase: <T>(file: string, callback: (db: DatabaseSync) => T) => Promise<T>;
  readDatabaseSnapshot?: <T>(file: string, callback: (db: DatabaseSync) => T) => Promise<T>;
  limits?: () => { sessions?: number; messages?: number; outputBytes?: number; readBytes?: number };
  remaining?: () => { readBytes: number };
  createMessages?: () => ParsedHistorySession["messages"] & { dispose: () => void };
  stageSession?: (session: ParsedHistorySession) => void;
};

const { collectSource } = createRequire(import.meta.url)(
  "../../../resources/history-import/opencode.cjs",
) as {
  collectSource: (
    source: string,
    context: { home: string; env: Record<string, string> },
    customPath: string | undefined,
    io: FixtureIo,
  ) => Promise<Result>;
};

const home = resolve(tmpdir(), "mingshen-opencode-synthetic-home");
const root = join(home, ".local", "share", "opencode");
const historyPath = join(root, "opencode.db");
const workspace = join(home, "workspace");
const opened: DatabaseSync[] = [];

function database(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  opened.push(db);
  return db;
}

function currentDatabase(): DatabaseSync {
  const db = database();
  db.exec(`
    CREATE TABLE session_v2 (id TEXT, directory TEXT, title TEXT, time_created INTEGER,
      time_updated INTEGER, time_archived INTEGER, time_deleted INTEGER, parent_id TEXT,
      fork_session_id TEXT, revert TEXT);
    CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER,
      time_created INTEGER, data TEXT);
    CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, data TEXT);
  `);
  return db;
}

function legacyDatabase(withArchive = true): DatabaseSync {
  const db = database();
  db.exec(`
    CREATE TABLE session (id TEXT, directory TEXT, title TEXT, time_created INTEGER,
      time_updated INTEGER${withArchive ? ", time_archived INTEGER" : ""});
    CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
    CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, data TEXT);
  `);
  return db;
}

function addCurrentSession(
  db: DatabaseSync,
  id: string,
  options: {
    parent?: string;
    revert?: string;
    archived?: number;
    deleted?: number;
    fork?: string;
  } = {},
): void {
  db.prepare("INSERT INTO session_v2 VALUES (?,?,?,?,?,?,?,?,?,?)").run(
    id,
    workspace,
    id,
    1000,
    5000,
    options.archived ?? null,
    options.deleted ?? null,
    options.parent ?? null,
    options.fork ?? null,
    options.revert ?? null,
  );
}

function addCurrentMessage(
  db: DatabaseSync,
  session: string,
  id: string,
  type: string,
  seq: number,
  data: object,
): void {
  db.prepare("INSERT INTO session_message VALUES (?,?,?,?,?,?)").run(
    id,
    session,
    type,
    seq,
    2000 + seq,
    JSON.stringify(data),
  );
}

function addCurrentPart(
  db: DatabaseSync,
  session: string,
  message: string,
  ordinal: number,
  type: string,
  data: object,
): void {
  db.prepare("INSERT INTO session_part VALUES (?,?,?,?,?)").run(
    message,
    session,
    ordinal,
    type,
    JSON.stringify(data),
  );
}

function addLegacyMessage(
  db: DatabaseSync,
  session: string,
  id: string,
  time: number,
  role: string,
  extra: object = {},
): void {
  db.prepare("INSERT INTO message VALUES (?,?,?,?)").run(
    id,
    session,
    time,
    JSON.stringify({ role, ...extra }),
  );
}

function addLegacyPart(
  db: DatabaseSync,
  session: string,
  message: string,
  id: string,
  part: object,
): void {
  db.prepare("INSERT INTO part VALUES (?,?,?,?)").run(id, message, session, JSON.stringify(part));
}

function fixtureIo(
  databases: Map<string, DatabaseSync>,
  files = new Map<string, string>(),
): FixtureIo {
  const names = [...databases.keys(), ...files.keys()].map((file) => resolve(file));
  const directories = new Set<string>();
  for (const file of names) {
    let directory = dirname(file);
    while (directory.length >= home.length && directory.startsWith(home)) {
      directories.add(directory);
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  return {
    exists: async (file) => directories.has(resolve(file)) || names.includes(resolve(file)),
    statPath: async (file) =>
      names.includes(resolve(file)) ? "file" : directories.has(resolve(file)) ? "directory" : null,
    listFiles: async (directory, options) =>
      names.filter((file) => {
        const name = relative(resolve(directory), file);
        return (
          name !== "" &&
          !isAbsolute(name) &&
          !name.startsWith(`..${sep}`) &&
          name !== ".." &&
          name.split(sep).length - 1 <= (options?.depth ?? 0) &&
          (!options?.extensions || options.extensions.some((extension) => file.endsWith(extension)))
        );
      }),
    readText: async (file) => {
      const text = files.get(resolve(file));
      if (text === undefined) throw new Error("fixture file missing");
      return text;
    },
    readDatabase: async (file, callback) => {
      const db = databases.get(resolve(file));
      if (!db) throw new Error("fixture database missing");
      return callback(db);
    },
  };
}

function scan(
  databases: Map<string, DatabaseSync>,
  options: {
    customPath?: string;
    env?: Record<string, string>;
    files?: Map<string, string>;
    io?: FixtureIo;
  } = {},
): Promise<Result> {
  return collectSource(
    "opencode",
    { home, env: options.env ?? {} },
    options.customPath,
    options.io ?? fixtureIo(databases, options.files),
  );
}

afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

describe("OpenCode historical conversation reader", () => {
  it("imports ordered current messages and split parts, filtering hidden and internal content", async () => {
    const db = currentDatabase();
    addCurrentSession(db, "session", { archived: 4000 });
    addCurrentMessage(db, "session", "assistant", "assistant", 2, {
      content: [
        { type: "text", text: "inline" },
        { type: "reasoning", text: "private reasoning" },
      ],
    });
    addCurrentMessage(db, "session", "user", "user", 1, { text: "问题", files: [{ id: "image" }] });
    addCurrentMessage(db, "session", "system", "system", 0, { text: "system secret" });
    addCurrentMessage(db, "session", "synthetic", "synthetic", 3, { text: "synthetic secret" });
    addCurrentMessage(db, "session", "hidden", "user", 4, {
      text: "hidden secret",
      synthetic: true,
    });
    addCurrentMessage(db, "session", "context", "user", 5, {
      text: "<environment_context>internal",
    });
    addCurrentPart(db, "session", "assistant", 3, "tool", {
      name: "read",
      state: {
        status: "completed",
        input: { path: "a" },
        content: [{ type: "text", text: "done" }],
      },
    });
    addCurrentPart(db, "session", "assistant", 1, "text", { text: "part one" });
    addCurrentPart(db, "session", "assistant", 2, "reasoning", { text: "hidden reasoning" });
    addCurrentPart(db, "session", "assistant", 4, "text", {
      text: "hidden part",
      metadata: { uiVisibility: "hidden" },
    });

    const result = await scan(new Map([[historyPath, db]]));
    expect(result.status).toBe("found");
    const session = result.sessions[0];
    expect(session).toMatchObject({
      title: "session",
      workspacePath: workspace,
      archived: true,
      createdAt: "1970-01-01T00:00:01.000Z",
    });
    expect(session?.messages.map(({ role, kind, text }) => [role, kind, text])).toEqual([
      ["user", "text", "问题"],
      ["assistant", "text", "part one"],
      ["assistant", "tool", '工具：read\n状态：completed\n参数：{"path":"a"}\n结果：done'],
      ["assistant", "text", "inline"],
    ]);
    expect(session?.warnings.join(" ")).toContain("附件引用未导入");
    expect(session?.warnings.join(" ")).toContain("不会重新执行");
    expect(session?.requiresReview).toBe(true);
    expect(JSON.stringify(session?.messages)).not.toMatch(/secret|reasoning|internal|hidden part/);
  });

  it("reads the legacy message and part tables and marks an unknown archive state", async () => {
    const db = legacyDatabase(false);
    db.prepare("INSERT INTO session VALUES (?,?,?,?,?)").run(
      "legacy",
      workspace,
      "Old session",
      1000,
      5000,
    );
    addLegacyMessage(db, "legacy", "a", 2000, "user");
    addLegacyMessage(db, "legacy", "b", 3000, "assistant");
    addLegacyMessage(db, "legacy", "c", 4000, "assistant", { summary: true });
    addLegacyMessage(db, "legacy", "d", 5000, "system");
    addLegacyPart(db, "legacy", "a", "p1", { type: "text", text: "question" });
    addLegacyPart(db, "legacy", "b", "p2", { type: "text", text: "answer" });
    addLegacyPart(db, "legacy", "b", "p3", { type: "file", url: "unused" });
    addLegacyPart(db, "legacy", "c", "p4", { type: "text", text: "private summary" });
    addLegacyPart(db, "legacy", "d", "p5", { type: "text", text: "system prompt" });
    const result = await scan(new Map([[historyPath, db]]));
    const session = result.sessions[0];
    expect(session?.messages.map((message) => message.text)).toEqual(["question", "answer"]);
    expect(session).not.toHaveProperty("archived");
    expect(session?.warnings.join(" ")).toContain("归档状态未验证");
    expect(session?.warnings.join(" ")).toContain("附件引用未导入");
  });

  it("accepts the official older created_at column and skips sessions with a pending revert", async () => {
    const db = database();
    db.exec(`
      CREATE TABLE session (id TEXT, directory TEXT, title TEXT, time_created INTEGER,
        time_updated INTEGER, time_archived INTEGER, revert_message_id TEXT);
      CREATE TABLE message (id TEXT, session_id TEXT, created_at INTEGER, data TEXT);
      CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, data TEXT);
    `);
    db.prepare("INSERT INTO session VALUES (?,?,?,?,?,?,?)").run(
      "kept",
      workspace,
      "kept",
      1000,
      5000,
      null,
      null,
    );
    db.prepare("INSERT INTO session VALUES (?,?,?,?,?,?,?)").run(
      "reverted",
      workspace,
      "reverted",
      1000,
      6000,
      null,
      "old-message",
    );
    addLegacyMessage(db, "kept", "later", 3000, "assistant");
    addLegacyMessage(db, "kept", "earlier", 2000, "user");
    addLegacyMessage(db, "reverted", "old-message", 1000, "user");
    addLegacyPart(db, "kept", "later", "p2", { type: "text", text: "answer" });
    addLegacyPart(db, "kept", "earlier", "p1", { type: "text", text: "question" });
    addLegacyPart(db, "reverted", "old-message", "p3", { type: "text", text: "stale" });

    const result = await scan(new Map([[historyPath, db]]));
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.messages.map((item) => item.text)).toEqual(["question", "answer"]);
    expect(result.warnings.join(" ")).toContain("回退状态");
  });

  it("uses the bounded database snapshot reader when available", async () => {
    const db = currentDatabase();
    addCurrentSession(db, "session");
    addCurrentMessage(db, "session", "message", "user", 1, { text: "snapshot" });
    const io = fixtureIo(new Map([[historyPath, db]]));
    let snapshots = 0;
    io.readDatabaseSnapshot = async (_file, callback) => {
      snapshots++;
      return callback(db);
    };
    io.readDatabase = async () => {
      throw new Error("the source database must not be opened directly");
    };
    const result = await scan(new Map([[historyPath, db]]), { io });
    expect(snapshots).toBe(1);
    expect(result.sessions[0]?.messages[0]?.text).toBe("snapshot");
  });

  it("deduplicates generations and filters deleted, child and pending-revert sessions", async () => {
    const db = currentDatabase();
    db.exec(
      "CREATE TABLE session (id TEXT, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER)",
    );
    for (const id of ["same", "child", "reverted", "deleted", "fork"]) {
      addCurrentSession(db, id, {
        ...(id === "child" ? { parent: "same" } : {}),
        ...(id === "reverted" ? { revert: "{}" } : {}),
        ...(id === "deleted" ? { deleted: 1 } : {}),
        ...(id === "fork" ? { fork: "same" } : {}),
      });
      addCurrentMessage(db, id, `${id}-message`, "user", 1, { text: id });
    }
    db.prepare("INSERT INTO session VALUES (?,?,?,?,?,?)").run(
      "same",
      workspace,
      "old duplicate",
      1000,
      4000,
      null,
    );
    db.prepare("INSERT INTO session VALUES (?,?,?,?,?,?)").run(
      "deleted",
      workspace,
      "old soft deleted",
      1000,
      4000,
      null,
    );
    db.prepare("INSERT INTO session VALUES (?,?,?,?,?,?)").run(
      "physically-deleted",
      workspace,
      "old physically deleted",
      1000,
      4000,
      null,
    );
    addCurrentMessage(db, "physically-deleted", "old-message", "user", 1, {
      text: "must not be restored",
    });
    const result = await scan(new Map([[historyPath, db]]));
    expect(result.sessions.map((session) => session.title).sort()).toEqual(["fork", "same"]);
    expect(
      result.sessions.find((session) => session.title === "fork")?.warnings.join(" "),
    ).toContain("分支关系");
    expect(result.sessions.find((session) => session.title === "fork")?.requiresReview).toBe(true);
    expect(result.warnings.join(" ")).toContain("子 Agent");
    expect(result.warnings.join(" ")).toContain("回退状态");
    expect(result.warnings.join(" ")).toContain("已跳过保留的旧版历史");
    expect(JSON.stringify(result.sessions)).not.toContain("must not be restored");
  });

  it("does not validate obsolete tables after the current session table becomes authoritative", async () => {
    const db = currentDatabase();
    addCurrentSession(db, "current");
    addCurrentMessage(db, "current", "message", "user", 1, { text: "kept" });
    db.exec(`
      CREATE TABLE session (obsolete TEXT);
      CREATE VIEW message AS SELECT 'obsolete' AS value;
      CREATE TABLE part (obsolete TEXT);
    `);
    const result = await scan(new Map([[historyPath, db]]));
    expect(result.status).toBe("found");
    expect(result.sessions[0]?.messages[0]?.text).toBe("kept");
    expect(result.warnings.join(" ")).toContain("已跳过保留的旧版历史");
  });

  it("reads the transitional session table with session_message and inline assistant content", async () => {
    const db = database();
    db.exec(`
      CREATE TABLE session (id TEXT, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER);
      CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
    `);
    db.prepare("INSERT INTO session VALUES (?,?,?,?,?,?)").run(
      "transitional",
      workspace,
      "Transitional",
      1000,
      5000,
      null,
    );
    addCurrentMessage(db, "transitional", "one", "user", 1, { text: "hello" });
    addCurrentMessage(db, "transitional", "two", "assistant", 2, {
      content: [{ type: "text", text: "world" }],
    });
    const result = await scan(new Map([[historyPath, db]]));
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual(["hello", "world"]);
    expect(result.sessions[0]?.archived).toBe(false);
  });

  it("imports an explicitly selected official JSON export as static history", async () => {
    const file = join(home, "export.json");
    const content = JSON.stringify({
      info: {
        id: "export-id",
        title: "Export",
        directory: workspace,
        time: { created: 1000, updated: 4000, archived: 3500 },
      },
      messages: [
        {
          info: { role: "user", time: { created: 2000 } },
          parts: [{ type: "text", text: "question" }],
        },
        {
          info: { role: "assistant", time: { created: 3000 } },
          parts: [
            { type: "tool", tool: "read", state: { status: "completed", input: {}, output: "ok" } },
            { type: "text", text: "answer" },
          ],
        },
      ],
    });
    const result = await scan(new Map(), { customPath: file, files: new Map([[file, content]]) });
    expect(result.sessions[0]).toMatchObject({
      title: "Export",
      workspacePath: workspace,
      archived: true,
    });
    expect(result.sessions[0]?.messages.map((message) => message.kind)).toEqual([
      "text",
      "tool",
      "text",
    ]);
    expect(result.sessions[0]?.warnings.join(" ")).toContain("无法核实");
  });

  it("imports legacy JSON storage after verifying project, session, message and part ownership", async () => {
    const storage = join(root, "storage");
    const files = new Map<string, string>();
    const record = (file: string, value: object) => files.set(resolve(file), JSON.stringify(value));
    record(join(storage, "session", "project", "session.json"), {
      id: "session",
      projectID: "project",
      directory: workspace,
      title: "Legacy storage",
      time: { created: 1000, updated: 5000 },
    });
    record(join(storage, "message", "session", "message-b.json"), {
      id: "message-b",
      sessionID: "session",
      role: "assistant",
      time: { created: 3000 },
    });
    record(join(storage, "message", "session", "message-a.json"), {
      id: "message-a",
      sessionID: "session",
      role: "user",
      time: { created: 2000 },
    });
    record(join(storage, "message", "session", "foreign.json"), {
      id: "foreign",
      sessionID: "another-session",
      role: "user",
      time: { created: 2500 },
    });
    record(join(storage, "part", "message-a", "part-a.json"), {
      id: "part-a",
      sessionID: "session",
      messageID: "message-a",
      type: "text",
      text: "question",
    });
    record(join(storage, "part", "message-b", "part-b.json"), {
      id: "part-b",
      sessionID: "session",
      messageID: "message-b",
      type: "text",
      text: "answer",
    });
    record(join(storage, "part", "message-b", "wrong.json"), {
      id: "wrong",
      sessionID: "other",
      messageID: "message-b",
      type: "text",
      text: "wrong session",
    });
    record(join(storage, "session", "project", "mismatch.json"), {
      id: "mismatch",
      projectID: "other",
      title: "wrong project",
      time: {},
    });
    const result = await scan(new Map(), { files });
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.messages.map((item) => item.text)).toEqual(["question", "answer"]);
    expect(result.sessions[0]?.warnings.join(" ")).toContain("归属不匹配");
    expect(result.sessions[0]?.requiresReview).toBe(true);
    expect(result.warnings.join(" ")).toContain("项目归属不匹配");
    expect(result.warnings.join(" ")).toContain("不是事务快照");
    const selectedStorage = await scan(new Map(), { customPath: storage, files });
    expect(selectedStorage.sessions[0]?.sourceId).toBe(result.sessions[0]?.sourceId);
    const selectedParent = await scan(new Map(), { customPath: root, files });
    expect(selectedParent.sessions[0]?.sourceId).toBe(result.sessions[0]?.sourceId);
  });

  it("never falls back to legacy storage after an authoritative database fails", async () => {
    const storage = join(root, "storage");
    const sessionFile = join(storage, "session", "project", "old.json");
    const files = new Map([[sessionFile, JSON.stringify({ id: "old", projectID: "project" })]]);
    const db = currentDatabase();
    const io = fixtureIo(new Map([[historyPath, db]]), files);
    io.readDatabaseSnapshot = async () => {
      throw new Error("database unavailable");
    };
    let readOldStorage = false;
    io.readText = async () => {
      readOldStorage = true;
      return "{}";
    };
    const result = await scan(new Map([[historyPath, db]]), { io });
    expect(result.status).toBe("error");
    expect(result.sessions).toEqual([]);
    expect(readOldStorage).toBe(false);
  });

  it("does not import a legacy session when a message's part directory is unavailable", async () => {
    const storage = join(root, "storage");
    const files = new Map<string, string>();
    const record = (file: string, value: object) => files.set(resolve(file), JSON.stringify(value));
    record(join(storage, "session", "project", "session.json"), {
      id: "session",
      projectID: "project",
      directory: workspace,
      time: { created: 1000 },
    });
    record(join(storage, "message", "session", "first.json"), {
      id: "first",
      sessionID: "session",
      role: "user",
      time: { created: 2000 },
    });
    record(join(storage, "message", "session", "second.json"), {
      id: "second",
      sessionID: "session",
      role: "assistant",
      time: { created: 3000 },
    });
    record(join(storage, "part", "first", "part.json"), {
      id: "part",
      sessionID: "session",
      messageID: "first",
      type: "text",
      text: "partial",
    });
    const result = await scan(new Map(), { files });
    expect(result.status).toBe("error");
    expect(result.sessions).toEqual([]);
    expect(result.warnings.join(" ")).toContain("无法完整读取");
  });

  it("reports invalid JSON, unsupported schemas and unsafe database reads", async () => {
    const file = join(home, "broken.json");
    const broken = await scan(new Map(), { customPath: file, files: new Map([[file, "{broken"]]) });
    expect(broken.status).toBe("unsupported");
    expect(broken.sessions).toEqual([]);

    const db = currentDatabase();
    db.exec(
      "DROP TABLE session_message; CREATE VIEW session_message AS SELECT 'x' id, 'x' session_id, 'user' type, 0 seq, 0 time_created, '{}' data",
    );
    const schema = await scan(new Map([[historyPath, db]]));
    expect(schema.status).toBe("error");
    expect(schema.sessions).toEqual([]);
    const io = fixtureIo(new Map([[historyPath, db]]));
    io.readDatabase = async () => {
      throw new Error("active WAL");
    };
    const active = await scan(new Map([[historyPath, db]]), { io });
    expect(active.status).toBe("error");
    expect(active.warnings.join(" ")).toContain("关闭原软件");
  });

  it("rejects oversized schema definitions and tables with too many columns", async () => {
    const oversized = database();
    oversized.exec(`
      CREATE TABLE session_v2 (id TEXT, directory TEXT, title TEXT, time_created INTEGER,
        time_updated INTEGER /* ${"padding".repeat(19000)} */);
    `);
    const oversizedResult = await scan(new Map([[historyPath, oversized]]));
    expect(oversizedResult.status).toBe("error");
    expect(oversizedResult.sessions).toEqual([]);

    const wide = database();
    const extra = Array.from({ length: 252 }, (_, index) => `extra_${index} TEXT`).join(", ");
    wide.exec(`
      CREATE TABLE session_v2 (id TEXT, directory TEXT, title TEXT, time_created INTEGER,
        time_updated INTEGER, ${extra});
    `);
    const wideResult = await scan(new Map([[historyPath, wide]]));
    expect(wideResult.status).toBe("error");
    expect(wideResult.sessions).toEqual([]);
  });

  it("does not silently substitute an older JSON export when a database cannot be scanned", async () => {
    const exported = join(root, "export.json");
    const io = fixtureIo(new Map(), new Map([[exported, "{}"]]));
    io.listFiles = async (_directory, options) => {
      options?.onSkipped?.("unsafe", historyPath);
      return [exported];
    };
    let read = false;
    io.readText = async () => {
      read = true;
      return "{}";
    };
    const result = await scan(new Map(), { customPath: root, io });
    expect(result.status).toBe("error");
    expect(result.sessions).toEqual([]);
    expect(result.warnings.join(" ")).toContain("官方 export");
    expect(read).toBe(false);
  });

  it("explains the active database journal without weakening the check", async () => {
    const db = currentDatabase();
    const io = fixtureIo(new Map([[historyPath, db]]));
    io.readDatabase = async () => {
      throw new Error("Close the source Agent before importing its active history database.");
    };
    const result = await scan(new Map([[historyPath, db]]), { io });
    expect(result.status).toBe("error");
    expect(result.warnings.join(" ")).toContain("活动日志");
    expect(result.warnings.join(" ")).toContain("官方 export");
  });

  it("honors explicit database and XDG paths without consulting real user files", async () => {
    const db = currentDatabase();
    addCurrentSession(db, "session");
    addCurrentMessage(db, "session", "message", "user", 1, { text: "hello" });
    const alternateRoot = join(home, "xdg", "opencode");
    const alternateDb = join(alternateRoot, "opencode.db");
    const configuredDb = join(home, "explicit.db");
    const databases = new Map([
      [alternateDb, db],
      [configuredDb, db],
    ]);
    const xdg = await scan(databases, { env: { XDG_DATA_HOME: dirname(alternateRoot) } });
    const explicit = await scan(databases, { env: { OPENCODE_DB: configuredDb } });
    const memory = await scan(databases, { env: { OPENCODE_DB: ":memory:" } });
    expect(xdg.sessions[0]?.origin).toBe(alternateDb);
    expect(explicit.sessions[0]?.origin).toBe(configuredDb);
    expect(memory.status).toBe("not_found");
    expect(memory.warnings.join(" ")).toContain("内存数据库");
  });

  it("keeps complete sessions beyond the former 500-session limit", async () => {
    const db = currentDatabase();
    db.exec("BEGIN");
    for (let i = 0; i < 501; i++) {
      addCurrentSession(db, `session-${i}`);
      addCurrentMessage(db, `session-${i}`, `message-${i}`, "user", 1, { text: "x" });
    }
    db.exec("COMMIT");
    const result = await scan(new Map([[historyPath, db]]));
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(501);
    expect(result.warnings.join(" ")).not.toContain("仅显示已读取的部分");
  });

  it("marks a partially read session for review when the message budget runs out", async () => {
    const db = currentDatabase();
    addCurrentSession(db, "z-first");
    addCurrentSession(db, "a-second");
    addCurrentMessage(db, "z-first", "one", "user", 1, { text: "complete" });
    addCurrentMessage(db, "a-second", "two", "user", 1, { text: "partial" });
    addCurrentMessage(db, "a-second", "three", "assistant", 2, {
      content: [{ type: "text", text: "missing" }],
    });
    const io = fixtureIo(new Map([[historyPath, db]]));
    io.limits = () => ({
      sessions: 500,
      messages: 2,
      outputBytes: 1024 * 1024,
      readBytes: 1024 * 1024,
    });
    const result = await scan(new Map([[historyPath, db]]), { io });
    expect(result.status).toBe("found");
    expect(result.sessions.map((session) => session.title)).toEqual(["z-first", "a-second"]);
    const partial = result.sessions[1];
    expect(partial?.messages.map((message) => message.text)).toEqual(["partial"]);
    expect(partial?.requiresReview).toBe(true);
    expect(partial?.warnings.join(" ")).toContain("其余记录未读取或未保留");
    expect(result.warnings.join(" ")).toContain("仅显示已读取的部分");
  });

  it("retains a review-only prefix when the first database session exceeds the message budget", async () => {
    const db = currentDatabase();
    addCurrentSession(db, "large");
    addCurrentMessage(db, "large", "one", "user", 1, { text: "first" });
    addCurrentMessage(db, "large", "two", "user", 2, { text: "second" });
    addCurrentMessage(db, "large", "three", "user", 3, { text: "unread" });
    const io = fixtureIo(new Map([[historyPath, db]]));
    io.limits = () => ({ messages: 2, outputBytes: 1024 * 1024, readBytes: 1024 * 1024 });
    const result = await scan(new Map([[historyPath, db]]), { io });
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual([
      "first",
      "second",
    ]);
    expect(result.sessions[0]?.requiresReview).toBe(true);
    expect(result.sessions[0]?.warnings.join(" ")).toContain("其余记录未读取或未保留");
    expect(result.warnings.join(" ")).toContain("仅显示已读取的部分");
  });

  it("retains a review-only prefix when the first legacy JSON session exceeds its budget", async () => {
    const storage = join(root, "storage");
    const files = new Map<string, string>();
    const record = (file: string, value: object) => files.set(resolve(file), JSON.stringify(value));
    record(join(storage, "session", "project", "session.json"), {
      id: "session",
      projectID: "project",
      directory: workspace,
      time: { created: 1000, updated: 5000 },
    });
    for (const [index, id] of ["first", "second", "third"].entries()) {
      record(join(storage, "message", "session", `${index}.json`), {
        id: String(index),
        sessionID: "session",
        role: "user",
        time: { created: 2000 + index },
      });
      record(join(storage, "part", String(index), "part.json"), {
        id: "part",
        sessionID: "session",
        messageID: String(index),
        type: "text",
        text: id,
      });
    }
    const io = fixtureIo(new Map(), files);
    io.limits = () => ({ messages: 2, outputBytes: 1024 * 1024, readBytes: 1024 * 1024 });
    const result = await scan(new Map(), { files, io });
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual([
      "first",
      "second",
    ]);
    expect(result.sessions[0]?.requiresReview).toBe(true);
    expect(result.sessions[0]?.warnings.join(" ")).toContain("其余记录未读取或未保留");
    expect(result.warnings.join(" ")).toContain("仅显示已读取的部分");
  });

  it("retains a review-only prefix when serialized session overhead exceeds the output budget", async () => {
    const db = currentDatabase();
    addCurrentSession(db, "large");
    addCurrentMessage(db, "large", "one", "user", 1, { text: "a".repeat(1000) });
    addCurrentMessage(db, "large", "two", "user", 2, { text: "b".repeat(1000) });
    const io = fixtureIo(new Map([[historyPath, db]]));
    io.limits = () => ({ messages: 10, outputBytes: 2100, readBytes: 1024 * 1024 });
    const result = await scan(new Map([[historyPath, db]]), { io });
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual(["a".repeat(1000)]);
    expect(result.sessions[0]?.requiresReview).toBe(true);
    expect(result.sessions[0]?.warnings.join(" ")).toContain("其余记录未读取或未保留");
    expect(result.warnings.join(" ")).toContain("仅显示已读取的部分");
  });

  it("keeps long text and marks malformed message content as requiring review", async () => {
    const db = currentDatabase();
    addCurrentSession(db, "session");
    addCurrentMessage(db, "session", "long", "user", 1, { text: "long message ".repeat(4000) });
    db.prepare("INSERT INTO session_message VALUES (?,?,?,?,?,?)").run(
      "bad",
      "session",
      "user",
      2,
      2002,
      "{broken",
    );
    const result = await scan(new Map([[historyPath, db]]));
    expect(result.sessions[0]?.messages[0]?.text).toBe("long message ".repeat(4000));
    expect(result.sessions[0]?.requiresReview).toBe(true);
    expect(result.sessions[0]?.warnings.join(" ")).not.toContain("内容已截断");
    expect(result.sessions[0]?.warnings.join(" ")).toContain("部分消息无法解析");
  });

  it("does not describe an incomplete legacy directory as an exhausted budget", async () => {
    const storage = join(root, "storage");
    const files = new Map<string, string>();
    const record = (file: string, value: object) => files.set(resolve(file), JSON.stringify(value));
    record(join(storage, "session", "project", "session.json"), {
      id: "session",
      projectID: "project",
      directory: workspace,
      time: { created: 1000 },
    });
    record(join(storage, "message", "session", "message.json"), {
      id: "message",
      sessionID: "session",
      role: "user",
      time: { created: 2000 },
    });
    record(join(storage, "part", "message", "part.json"), {
      id: "part",
      sessionID: "session",
      messageID: "message",
      type: "text",
      text: "available",
    });
    const io = fixtureIo(new Map(), files);
    const listFiles = io.listFiles;
    io.listFiles = async (directory, options) => {
      if (resolve(directory) === resolve(storage, "session"))
        options?.onSkipped?.("unsafe", "omitted");
      return listFiles(directory, options);
    };
    const result = await scan(new Map(), { files, io });
    expect(result.status).toBe("found");
    expect(result.sessions[0]?.requiresReview).toBe(true);
    expect(result.warnings.join(" ")).toContain("旧版 JSON 历史未能完整扫描");
    expect(result.warnings.join(" ")).not.toContain("达到本次扫描预算");
  });

  it("stages large database conversations individually without returning their bodies", async () => {
    const db = currentDatabase();
    const value = "Long synthetic fixture text. ".repeat(40000);
    db.exec("BEGIN");
    for (let index = 0; index < 21; index++) {
      addCurrentSession(db, `large-${index}`);
      addCurrentMessage(db, `large-${index}`, `message-${index}`, "user", 1, { text: value });
    }
    db.exec("COMMIT");
    const io = fixtureIo(new Map([[historyPath, db]]));
    let active = 0;
    const lengths: number[] = [];
    io.createMessages = () => {
      active++;
      return Object.assign([] as ParsedHistorySession["messages"], {
        dispose: () => {
          active--;
        },
      });
    };
    io.stageSession = (item) => {
      lengths.push(item.messages[0]?.text.length ?? 0);
      (item.messages as ParsedHistorySession["messages"] & { dispose: () => void }).dispose();
    };
    const result = await scan(new Map([[historyPath, db]]), { io });
    expect(result.status).toBe("found");
    expect(result.sessions).toEqual([]);
    expect(lengths).toEqual(Array(21).fill(value.length));
    expect(active).toBe(0);
    expect(result.warnings.join(" ")).not.toContain("仅显示已读取的部分");
  }, 30000);

  it.each(["fixture", "HISTORY_SOURCE_BUDGET_EXCEEDED"])(
    "propagates staging failures with message %s and releases the current message buffer",
    async (message) => {
      const db = currentDatabase();
      addCurrentSession(db, "one");
      addCurrentMessage(db, "one", "message", "user", 1, { text: "example" });
      const io = fixtureIo(new Map([[historyPath, db]]));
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
        throw Object.assign(new Error(message), { code: "HISTORY_STAGING_FAILED" });
      };
      await expect(scan(new Map([[historyPath, db]]), { io })).rejects.toMatchObject({
        code: "HISTORY_STAGING_FAILED",
      });
      expect(active).toBe(0);
    },
  );
});
