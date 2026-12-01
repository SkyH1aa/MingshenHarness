import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ParsedHistorySession } from "../../shared/history-import";

const require = createRequire(import.meta.url);
const { collectSource } = require("../../../resources/history-import/workbuddy.cjs") as {
  collectSource: (
    source: string,
    context: { home: string; env: Record<string, string> },
    customPath: string | undefined,
    io: unknown,
  ) => Promise<{ sessions: ParsedHistorySession[]; status: string; warnings: string[] }>;
};
const { createSafeIo } = require("../../../resources/history-import/safe-io.cjs") as {
  createSafeIo: () => unknown;
};
const PREFIX = "mingshen-workbuddy-history-test-";
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), PREFIX));
});

afterEach(async () => {
  const scope = relative(resolve(tmpdir()), directory);
  if (
    !scope ||
    scope.startsWith("..") ||
    isAbsolute(scope) ||
    !basename(directory).startsWith(PREFIX)
  ) {
    throw new Error("Unsafe test cleanup path");
  }
  await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});

function context(env: Record<string, string> = {}) {
  return { home: directory, env };
}

async function transcript(home: string, id: string, records: unknown[], project = "project") {
  const file = join(home, "projects", project, `${id}.jsonl`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, records.map((item) => JSON.stringify(item)).join("\n"), "utf8");
  return file;
}

function message(text: string, role = "user") {
  return {
    type: "message",
    role,
    timestamp: 1_760_000_000_000,
    content: [{ type: "input_text", text }],
  };
}

function firstSession(result: { sessions: ParsedHistorySession[] }): ParsedHistorySession {
  const session = result.sessions[0];
  if (!session) throw new Error("Expected a parsed session");
  return session;
}

function createIndex(home: string) {
  const db = new DatabaseSync(join(home, "workbuddy.db"));
  db.exec(`CREATE TABLE sessions (
    id TEXT, cwd TEXT, title TEXT, custom_title TEXT, status TEXT,
    created_at INTEGER, updated_at INTEGER, deleted_at, visibility TEXT
  )`);
  return db;
}

describe("WorkBuddy history reader", () => {
  it("propagates staging failures while parsing a transcript", async () => {
    const file = join(directory, "fixture.jsonl");
    const failure = Object.assign(new Error("staging write failed"), {
      code: "HISTORY_STAGING_FAILED",
    });
    let disposed = false;
    const io = {
      statPath: async (candidate: string) => (candidate === file ? "file" : null),
      createMessages: () => ({
        length: 0,
        push: () => {
          throw failure;
        },
        dispose: () => {
          disposed = true;
        },
      }),
      readJsonLines: async (_file: string, onLine: (line: string) => boolean) => {
        onLine(JSON.stringify(message("synthetic")));
        return { skippedLines: 0, truncated: false };
      },
    };

    await expect(collectSource("workbuddy", context(), file, io)).rejects.toBe(failure);
    expect(disposed).toBe(true);
  });

  it("scans both editions, matches only discovered files, and preserves verified metadata", async () => {
    const domestic = join(directory, "overridden-domestic");
    const international = join(directory, ".workbuddy-ai");
    const cwd = join(directory, "workspace");
    await transcript(domestic, "main", [message("主会话")], "first");
    await transcript(domestic, "main", [message("同 ID 的另一份正文")], "second");
    await transcript(domestic, "archived", [message("归档内容")]);
    await transcript(domestic, "deleted", [message("不应导入")]);
    await transcript(domestic, "cloud", [message("云端哨兵")]);
    await transcript(domestic, "invalid-deletion", [message("删除状态异常")]);
    await transcript(domestic, "orphan", [message("无索引")]);
    await transcript(international, "international", [message("国际版")]);
    await transcript(join(directory, ".workbuddy"), "ignored", [message("环境变量已覆盖")]);

    const db = createIndex(domestic);
    const insert = db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    insert.run(
      "main",
      cwd,
      "标题",
      "自定义\n标题",
      "completed",
      1_760_000_000_000,
      1_760_000_001_000,
      null,
      null,
    );
    insert.run(
      "archived",
      cwd,
      "归档",
      null,
      "archived",
      1_760_000_000_000,
      1_760_000_001_000,
      null,
      null,
    );
    insert.run(
      "deleted",
      cwd,
      "删除",
      null,
      "completed",
      1_760_000_000_000,
      1_760_000_001_000,
      100,
      null,
    );
    insert.run(
      "cloud",
      cwd,
      "云端",
      null,
      "completed",
      1_760_000_000_000,
      1_760_000_001_000,
      -1,
      null,
    );
    insert.run(
      "invalid-deletion",
      cwd,
      "异常",
      null,
      "completed",
      1_760_000_000_000,
      1_760_000_001_000,
      "100",
      null,
    );
    db.close();
    const indexBefore = await readFile(join(domestic, "workbuddy.db"));
    const filesBefore = await readdir(domestic);

    const result = await collectSource(
      "workbuddy",
      context({ WORKBUDDY_CONFIG_DIR: domestic }),
      undefined,
      createSafeIo(),
    );
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(7);
    expect(result.sessions.some((item) => item.title === "删除")).toBe(false);
    expect(
      result.sessions.some((item) =>
        item.messages.some((entry) => entry.text === "环境变量已覆盖"),
      ),
    ).toBe(false);
    const mains = result.sessions.filter((item) => item.title === "自定义 标题");
    expect(mains).toHaveLength(2);
    expect(new Set(mains.map((item) => item.sourceId)).size).toBe(2);
    expect(mains.every((item) => item.warnings.some((warning) => warning.includes("同 ID")))).toBe(
      true,
    );
    expect(mains[0]).toMatchObject({ workspacePath: cwd, createdAt: "2025-10-09T08:53:20.000Z" });
    expect(mains[0]).not.toHaveProperty("requiresReview");
    expect(result.sessions.find((item) => item.title === "归档")?.archived).toBe(true);
    expect(result.sessions.find((item) => item.title === "云端")?.warnings.join(" ")).not.toContain(
      "删除状态未验证",
    );
    expect(result.sessions.find((item) => item.title === "异常")?.warnings.join(" ")).toContain(
      "删除状态未验证",
    );
    expect(
      result.sessions.find((item) => item.messages[0]?.text === "无索引")?.warnings.join(" "),
    ).toContain("删除状态未验证");
    expect(
      result.sessions.find((item) => item.messages[0]?.text === "国际版")?.warnings.join(" "),
    ).toContain("删除状态未验证");
    expect(await readFile(join(domestic, "workbuddy.db"))).toEqual(indexBefore);
    expect(await readdir(domestic)).toEqual(filesBefore);
  });

  it("preserves visible text and static tools while excluding hidden system data and reasoning", async () => {
    const home = join(directory, "chosen");
    const file = await transcript(home, "visible", [
      {
        ...message(
          "<system-reminder>不应出现的上下文</system-reminder>\n<user_query>原始用户问题\n  保留换行</user_query>",
        ),
        sessionId: "visible",
        cwd: "relative/path",
      },
      message("  未包装的用户原文  "),
      message("正常回答", "assistant"),
      message("系统秘密", "system"),
      message("开发者秘密", "developer"),
      { ...message("内部元数据"), providerData: { isMeta: true } },
      { ...message("隐藏记录"), visibility: "hidden" },
      { type: "reasoning", rawContent: [{ type: "reasoning_text", text: "内部推理" }] },
      {
        type: "message",
        role: "user",
        providerData: { isCompacted: true },
        content: [{ type: "text", text: "<cb_summary>内部摘要</cb_summary>" }],
      },
      { type: "summary", summary: "未验证的内部摘要" },
      { type: "function_call", name: "Read", arguments: { path: "example.txt" } },
      { type: "function_call_result", output: { type: "text", text: "静态结果" } },
      {
        type: "function_call_result",
        output: [{ type: "reasoning_text", text: "工具中隐藏推理" }],
      },
      { type: "file-history-snapshot" },
      { ...message("其他会话"), sessionId: "other" },
      { type: "ai-title", aiTitle: "示例标题" },
    ]);
    const result = await collectSource("workbuddy", context(), file, createSafeIo());
    expect(result.status).toBe("found");
    const session = firstSession(result);
    expect(session.title).toBe("示例标题");
    expect(session.workspacePath).toBeNull();
    expect(session.messages.map((item) => item.text)).toEqual([
      "原始用户问题\n  保留换行",
      "  未包装的用户原文  ",
      "正常回答",
      '[历史工具调用：Read]\n{"path":"example.txt"}',
      "[历史工具结果]\n静态结果",
    ]);
    expect(session.messages.slice(-2).every((item) => item.kind === "tool")).toBe(true);
    expect(session.warnings.join(" ")).toContain("内部");
    expect(session.warnings.join(" ")).toContain("快照未导入");
    expect(session.warnings.join(" ")).toContain("工作目录无效");
    expect(JSON.stringify(result)).not.toContain("不应出现的上下文");
    expect(JSON.stringify(result)).not.toContain("隐藏推理");
    expect(JSON.stringify(result)).not.toContain("内部摘要");
  });

  it("skips ambiguous wrappers without exposing their contents and keeps unwrapped user text", async () => {
    const file = await transcript(join(directory, "chosen"), "wrappers", [
      message("<user_query>one</user_query><user_query>two</user_query>"),
      message("<user_query>outer<user_query>inner</user_query></user_query>"),
      message("<user_query>unclosed"),
      message("outside<user_query>valid-looking</user_query>"),
      message("<user_query>text <system-reminder>secret</system-reminder></user_query>"),
      message("<system-reminder>unclosed<user_query>cannot infer</user_query>"),
      message("<system-reminder>context</system-reminder>unwrapped"),
      message("普通用户输入"),
    ]);
    const result = await collectSource("workbuddy", context(), file, createSafeIo());
    expect(firstSession(result).messages.map((item) => item.text)).toEqual(["普通用户输入"]);
    expect(firstSession(result).warnings.join(" ")).toContain("包装不明确");
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("uses only explicitly selected files or folders and warns on corrupt transcript lines", async () => {
    const home = join(directory, "chosen");
    const file = await transcript(home, "a", [message("选择的内容")]);
    await writeFile(
      file,
      `${await readFile(file, "utf8")}\nnot-json\n${JSON.stringify(message("第二条"))}`,
    );
    await transcript(join(directory, ".workbuddy"), "default", [message("默认来源")]);
    const selected = await collectSource("workbuddy", context(), file, createSafeIo());
    expect(selected.sessions).toHaveLength(1);
    expect(firstSession(selected).messages.map((item) => item.text)).toEqual([
      "选择的内容",
      "第二条",
    ]);
    expect(firstSession(selected).warnings.join(" ")).toContain("格式无效");
    expect(firstSession(selected)).toMatchObject({ requiresReview: true });
    const selectedDir = await collectSource("workbuddy", context(), home, createSafeIo());
    expect(selectedDir.sessions).toHaveLength(1);
    expect(JSON.stringify(selectedDir)).not.toContain("默认来源");
  });

  it.each([
    ["view", "CREATE VIEW sessions AS SELECT 'x' AS id, 0 AS deleted_at"],
    ["virtual table", "CREATE VIRTUAL TABLE sessions USING fts5(id, deleted_at)"],
    ["generated id", "CREATE TABLE sessions (raw TEXT, id TEXT GENERATED ALWAYS AS (raw) VIRTUAL)"],
    ["missing id", "CREATE TABLE sessions (title TEXT, deleted_at INTEGER)"],
  ])(
    "refuses the entire directory when its %s index is unsafe or unsupported",
    async (_label, sql) => {
      const home = join(directory, "chosen");
      await transcript(home, "x", [message("保留已发现的正文")]);
      const db = new DatabaseSync(join(home, "workbuddy.db"));
      db.exec(sql);
      db.close();
      const result = await collectSource("workbuddy", context(), home, createSafeIo());
      expect(result.status).toBe("error");
      expect(result.sessions).toHaveLength(0);
      expect(result.warnings.join(" ")).toContain("该目录未导入");
    },
  );

  it("does not revive deleted records when an existing index is corrupt", async () => {
    const domestic = join(directory, ".workbuddy");
    await transcript(domestic, "possibly-deleted", [message("不应显示")]);
    await writeFile(join(domestic, "workbuddy.db"), "not a database");
    await transcript(join(directory, ".workbuddy-ai"), "other", [message("其他目录仍可导入")]);
    const result = await collectSource("workbuddy", context(), undefined, createSafeIo());
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(1);
    expect(firstSession(result).messages[0]?.text).toBe("其他目录仍可导入");
    expect(result.warnings.join(" ")).toContain("该目录未导入");
    expect(JSON.stringify(result)).not.toContain("不应显示");
  });

  it("does not treat a hidden generated deletion column as a verified field", async () => {
    const home = join(directory, "chosen");
    await transcript(home, "x", [message("正文")]);
    const db = new DatabaseSync(join(home, "workbuddy.db"));
    db.exec(
      "CREATE TABLE sessions (id TEXT, deleted_at INTEGER GENERATED ALWAYS AS (1) VIRTUAL); INSERT INTO sessions (id) VALUES ('x')",
    );
    db.close();
    const result = await collectSource("workbuddy", context(), home, createSafeIo());
    expect(result.sessions).toHaveLength(1);
    expect(firstSession(result).warnings.join(" ")).toContain("删除状态未验证");
  });

  it("refuses over-wide or oversized SQL index schemas without importing the directory", async () => {
    for (const scenario of ["columns", "ddl"] as const) {
      const home = join(directory, scenario);
      await transcript(home, "indexed", [message("保留的测试正文")]);
      const db = new DatabaseSync(join(home, "workbuddy.db"));
      try {
        const columns =
          scenario === "columns"
            ? Array.from({ length: 256 }, (_, index) => `field_${index} TEXT`).join(", ")
            : `field TEXT DEFAULT '${"x".repeat(131_072)}'`;
        db.exec(`CREATE TABLE sessions (id TEXT, ${columns})`);
      } finally {
        db.close();
      }
      const result = await collectSource("workbuddy", context(), home, createSafeIo());
      expect(result.status).toBe("error");
      expect(result.sessions).toHaveLength(0);
      expect(result.warnings.join(" ")).toContain("该目录未导入");
    }
  });

  it("retains more than the old 10000-message session and 30000-message source limits", async () => {
    const root = join(directory, ".workbuddy", "projects");
    const raw = `${JSON.stringify(message("内容"))}\n`.repeat(10_001);
    const files = Array.from({ length: 3 }, (_, index) =>
      join(root, "project", `item-${index}.jsonl`),
    );
    const io = {
      statPath: async (path: string) => (path === root ? "directory" : null),
      exists: async () => false,
      listFiles: async () => files,
      readText: async () => raw,
    };
    const result = await collectSource("workbuddy", context(), undefined, io);
    expect(result.sessions).toHaveLength(3);
    expect(result.sessions.every((item) => item.messages.length === 10_001)).toBe(true);
    expect(firstSession(result).warnings.join(" ")).not.toContain("数量上限");
  });

  it("imports more than the old 500-candidate limit", async () => {
    const root = join(directory, ".workbuddy", "projects");
    const files = Array.from({ length: 501 }, (_, index) =>
      join(root, "project", `item-${index}.jsonl`),
    );
    const io = {
      statPath: async (path: string) => (path === root ? "directory" : null),
      exists: async () => false,
      listFiles: async () => files,
      readText: async () => JSON.stringify(message("synthetic")),
    };
    const result = await collectSource("workbuddy", context(), undefined, io);
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(501);
    expect(result.warnings.join(" ")).not.toContain("仅扫描");
  });

  it("stages many sessions one at a time without keeping message buffers", async () => {
    const root = join(directory, ".workbuddy", "projects");
    const files = Array.from({ length: 501 }, (_, index) =>
      join(root, "project", `item-${index}.jsonl`),
    );
    let active = 0;
    let maxActive = 0;
    let staged = 0;
    type Message = { role: "user" | "assistant"; text: string };
    const io = {
      statPath: async (candidate: string) => (candidate === root ? "directory" : null),
      exists: async () => false,
      listFiles: async () => files,
      createMessages: () => {
        const items: Message[] = [];
        active++;
        maxActive = Math.max(maxActive, active);
        return {
          get length() {
            return items.length;
          },
          push: (value: Message) => items.push(value),
          [Symbol.iterator]: () => items[Symbol.iterator](),
          dispose: () => {
            active--;
          },
        };
      },
      readJsonLines: async (_file: string, onLine: (line: string) => boolean) => {
        onLine(JSON.stringify(message("synthetic")));
        return { skippedLines: 0, truncated: false };
      },
      stageSession: (session: { messages: Iterable<Message> & { dispose: () => void } }) => {
        expect([...session.messages][0]?.text).toBe("synthetic");
        session.messages.dispose();
        staged++;
      },
    };
    const result = await collectSource("workbuddy", context(), undefined, io);
    expect(result.status).toBe("found");
    expect(result.sessions).toEqual([]);
    expect(staged).toBe(501);
    expect(maxActive).toBe(1);
    expect(active).toBe(0);
  });

  it("uses modification order and streams complete lines within the assigned message quota", async () => {
    const root = join(directory, ".workbuddy", "projects");
    const old = join(root, "project", "old.jsonl");
    const recent = join(root, "project", "recent.jsonl");
    const calls: string[] = [];
    const io = {
      statPath: async (path: string) => (path === root ? "directory" : null),
      exists: async () => false,
      listFiles: async () => [old, recent],
      fileInfo: async (file: string) => ({
        size: 40 * 1024 * 1024,
        mtimeMs: file === recent ? 2 : 1,
      }),
      limits: () => ({ sessions: 4, messages: 2, outputBytes: 1024 * 1024 }),
      remaining: () => ({ readBytes: 1024 * 1024 }),
      readJsonLines: async (
        file: string,
        onLine: (line: string) => boolean,
        options: { maxLineBytes: number },
      ) => {
        calls.push(file);
        expect(options.maxLineBytes).toBe(8 * 1024 * 1024);
        for (const text of ["one", "two", "three"]) {
          if (onLine(JSON.stringify(message(text))) === false)
            return { bytesRead: 100, linesRead: 3, skippedLines: 0, truncated: true };
        }
        return { bytesRead: 100, linesRead: 3, skippedLines: 0, truncated: false };
      },
      readText: async () => {
        throw new Error("streaming was not used");
      },
    };
    const result = await collectSource("workbuddy", context(), undefined, io);
    expect(result.status).toBe("found");
    expect(calls).toEqual([recent]);
    expect(firstSession(result).messages.map((item) => item.text)).toEqual(["one", "two"]);
    expect(firstSession(result)).toMatchObject({ requiresReview: true });
    expect(firstSession(result).warnings.join(" ")).toContain("部分内容未导入");
    expect(result.warnings.join(" ")).toContain("预算");
  });

  it("keeps safely streamed lines when the file is truncated or contains oversized lines", async () => {
    const file = join(directory, "picked.jsonl");
    const io = {
      statPath: async (candidate: string) => (candidate === file ? "file" : null),
      exists: async () => false,
      fileInfo: async () => ({ size: 50 * 1024 * 1024, mtimeMs: 1 }),
      limits: () => ({ sessions: 10, messages: 10, outputBytes: 1024 * 1024 }),
      readJsonLines: async (_file: string, onLine: (line: string) => boolean) => {
        onLine(JSON.stringify(message("保留的安全记录")));
        return { bytesRead: 200, linesRead: 1, skippedLines: 1, truncated: true };
      },
    };
    const result = await collectSource("workbuddy", context(), file, io);
    expect(result.status).toBe("found");
    expect(firstSession(result).messages[0]?.text).toBe("保留的安全记录");
    expect(firstSession(result)).toMatchObject({ requiresReview: true });
    expect(firstSession(result).warnings.join(" ")).toContain("单行大小限制");
    expect(firstSession(result).warnings.join(" ")).toContain("未完整读取");
  });

  it("bounds serialized message output and retains earlier messages", async () => {
    const file = join(directory, "picked.jsonl");
    const line = JSON.stringify(message("汉".repeat(1_000)));
    const io = {
      statPath: async (candidate: string) => (candidate === file ? "file" : null),
      exists: async () => false,
      limits: () => ({ sessions: 10, messages: 10, outputBytes: 21 * 1024 }),
      readJsonLines: async (_file: string, onLine: (line: string) => boolean) => {
        let truncated = false;
        for (let index = 0; index < 5; index++) {
          if (onLine(line) === false) {
            truncated = true;
            break;
          }
        }
        return { bytesRead: 15_000, linesRead: 2, skippedLines: 0, truncated };
      },
    };
    const result = await collectSource("workbuddy", context(), file, io);
    expect(result.status).toBe("found");
    expect(firstSession(result).messages).toHaveLength(1);
    expect(firstSession(result)).toMatchObject({ requiresReview: true });
    expect(firstSession(result).warnings.join(" ")).toContain("输出大小上限");
    expect(Buffer.byteLength(JSON.stringify(result.sessions[0]), "utf8")).toBeLessThan(21 * 1024);
  });

  it("prefers an index snapshot when one is available", async () => {
    const home = join(directory, "chosen");
    await transcript(home, "indexed", [message("synthetic")]);
    const db = createIndex(home);
    db.prepare("INSERT INTO sessions (id, title) VALUES (?, ?)").run("indexed", "索引标题");
    let calls = 0;
    const io = {
      statPath: async (candidate: string) =>
        candidate === home || candidate === join(home, "projects") ? "directory" : null,
      listFiles: async () => [join(home, "projects", "project", "indexed.jsonl")],
      exists: async () => true,
      readDatabaseSnapshot: async (
        _file: string,
        callback: (database: DatabaseSync) => unknown,
      ) => {
        calls++;
        return callback(db);
      },
      readDatabase: async () => {
        throw new Error("unsafe database fallback");
      },
      readText: async () => JSON.stringify(message("synthetic")),
    };
    try {
      const result = await collectSource("workbuddy", context(), home, io);
      expect(calls).toBe(1);
      expect(firstSession(result).title).toBe("索引标题");
    } finally {
      db.close();
    }
  });
});
