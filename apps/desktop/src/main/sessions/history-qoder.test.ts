import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ParsedHistorySession } from "../../shared/history-import";

type Context = { home: string; env: Record<string, string>; appData?: string };
type Result = { sessions: ParsedHistorySession[]; status: string; warnings: string[] };
const require = createRequire(import.meta.url);
const { collectSource } = require("../../../resources/history-import/qoder.cjs") as {
  collectSource: (
    source: string,
    context: Context,
    customPath: string | undefined,
    io: unknown,
  ) => Promise<Result>;
};
const { createSafeIo } = require("../../../resources/history-import/safe-io.cjs") as {
  createSafeIo: () => unknown;
};

const home = resolve(tmpdir(), "mingshen-qoder-synthetic-home");
const appData = join(home, "AppData", "Roaming");
const workspace = join(home, "synthetic-workspace");
const timestamp = "2026-01-01T00:00:00.000Z";
const context: Context = { home, appData, env: {} };
const lines = (...records: unknown[]) => records.map((record) => JSON.stringify(record)).join("\n");
const opened: DatabaseSync[] = [];

function memoryIo(files: Record<string, string>, databases = new Map<string, DatabaseSync>()) {
  const entries = new Map(Object.entries(files));
  const directories = new Set<string>();
  const reads: string[] = [];
  const deniedDatabases = new Set<string>();
  for (const file of [...entries.keys(), ...databases.keys()]) {
    let directory = dirname(file);
    while (!directories.has(directory)) {
      directories.add(directory);
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  return {
    entries,
    reads,
    deniedDatabases,
    async exists(file: string) {
      return entries.has(file) || databases.has(file) || directories.has(file);
    },
    async statPath(file: string) {
      return entries.has(file) || databases.has(file)
        ? "file"
        : directories.has(file)
          ? "directory"
          : null;
    },
    async listFiles(directory: string, options: { depth: number; extensions: string[] }) {
      return [...entries.keys()].filter((file) => {
        const rel = relative(directory, file);
        return (
          !!rel &&
          !rel.startsWith("..") &&
          rel.split(sep).length - 1 <= options.depth &&
          options.extensions.some((extension) => file.toLowerCase().endsWith(extension))
        );
      });
    },
    async readText(file: string) {
      reads.push(file);
      const content = entries.get(file);
      if (content === undefined) throw new Error("Missing synthetic fixture");
      return content;
    },
    async readDatabase<T>(file: string, callback: (db: DatabaseSync) => T) {
      reads.push(file);
      const db = databases.get(file);
      if (!db || deniedDatabases.has(file)) throw new Error("Unreadable synthetic index");
      return callback(db);
    },
  };
}

function indexDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  opened.push(db);
  db.exec("CREATE TABLE chat_sessions (session_id TEXT, title TEXT)");
  return db;
}

function uuidRecord(
  type: string,
  uuid: string,
  parentUuid: string | null,
  content: unknown,
  extra = {},
) {
  return {
    type,
    uuid,
    parentUuid,
    sessionId: "fixture",
    timestamp,
    cwd: workspace,
    message: { role: type, content },
    ...extra,
  };
}

afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

describe("Qoder read-only historical conversation import", () => {
  it("propagates staging failures through the session and source handlers", async () => {
    const file = join(home, "selected", "fixture.jsonl");
    const failure = Object.assign(new Error("staging write failed"), {
      code: "HISTORY_STAGING_FAILED",
    });
    let disposed = false;
    const io = {
      statPath: async (candidate: string) => (candidate === file ? "file" : null),
      exists: async () => false,
      createScratchStore: () => ({
        put: () => {
          throw failure;
        },
        dispose: () => {
          disposed = true;
        },
      }),
      readJsonLines: async (_file: string, onLine: (line: string) => boolean) => {
        onLine(JSON.stringify(uuidRecord("user", "u", null, "synthetic")));
        return { skippedLines: 0, truncated: false };
      },
    };

    await expect(collectSource("qoder", context, file, io)).rejects.toBe(failure);
    expect(disposed).toBe(true);
  });

  it("reads the official chronological IDE transcript and its safe title index", async () => {
    const file = join(home, ".qoder", "projects", "project", "transcript", "fixture.jsonl");
    const indexFile = join(appData, "com.qoder.app.stable", "main.sqlite");
    const index = indexDb();
    index.prepare("INSERT INTO chat_sessions VALUES (?, ?)").run("fixture", "项目讨论");
    const io = memoryIo(
      {
        [file]: lines(
          { type: "session_meta", sessionId: "fixture", cwd: workspace },
          { type: "progress", data: { hookEvent: "UserPromptSubmit" } },
          uuidRecord("user", "u", null, "整理方案"),
          uuidRecord("assistant", "a", null, [
            { type: "text", text: "先读取。" },
            { type: "tool_use", name: "read_file", input: { secret: "not imported" } },
          ]),
          uuidRecord("user", "r", null, [{ type: "tool_result", content: "文件内容" }]),
          uuidRecord("assistant", "b", null, [
            { type: "thinking", thinking: "private reasoning" },
            { type: "text", text: "已完成。" },
          ]),
        ),
      },
      new Map([[indexFile, index]]),
    );
    const result = await collectSource("qoder", context, undefined, io);
    expect(result.status).toBe("found");
    expect(result.sessions[0]).toMatchObject({
      title: "项目讨论",
      workspacePath: workspace,
      archived: false,
      createdAt: timestamp,
    });
    expect(
      result.sessions[0]?.messages.map((message) => [message.role, message.kind, message.text]),
    ).toEqual([
      ["user", "text", "整理方案"],
      ["assistant", "text", "先读取。"],
      ["assistant", "tool", "[只读历史工具记录] read_file（参数或结果未导入）"],
      ["assistant", "tool", "[只读历史工具记录] 工具结果\n文件内容"],
      ["assistant", "text", "已完成。"],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/private reasoning|not imported|UserPromptSubmit/);
    expect(result.sessions[0]?.warnings.join(" ")).toContain("归档状态无法完整验证");
    expect(io.reads).toEqual([indexFile, file]);
  });

  it("chooses the latest visible CLI branch and latest snapshot without losing main agent records", async () => {
    const file = join(home, "selected", "fixture.jsonl");
    const io = memoryIo({
      [file]: lines(
        { type: "session_meta", sessionId: "fixture", cwd: workspace },
        uuidRecord("user", "u", null, "问题"),
        uuidRecord("assistant", "other", "u", "旧分支"),
        uuidRecord("assistant", "a", "u", "初稿", { agentName: "primary" }),
        uuidRecord("assistant", "a", "u", "最终稿", { agentName: "primary" }),
        uuidRecord("assistant", "b", "a", "结论"),
        uuidRecord("assistant", "side", "b", "子代理", { isSidechain: true, subagentId: "child" }),
        { type: "assistant", message: { role: "assistant", content: "未关联消息" } },
      ),
    });
    const result = await collectSource("qoder", context, file, io);
    expect(result.sessions[0]?.workspacePath).toBe(workspace);
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual([
      "问题",
      "最终稿",
      "结论",
    ]);
    expect(result.sessions[0]?.warnings.join(" ")).toMatch(/多个快照/);
    expect(result.sessions[0]?.warnings.join(" ")).toMatch(/多个分支/);
    expect(result.sessions[0]?.warnings.join(" ")).toMatch(/没有分支标识/);
  });

  it("accepts the id/parent_id CLI format, sidecar metadata and bounded textual tool output", async () => {
    const file = join(home, "selected", "cli.jsonl");
    const io = memoryIo({
      [file]: lines(
        {
          id: "u",
          session_id: "cli",
          parent_id: "",
          role: "user",
          created_at: 1767225600000,
          parts: [{ type: "text", data: { text: "制作报告" } }],
        },
        {
          id: "m",
          session_id: "cli",
          parent_id: "u",
          role: "user",
          is_meta: true,
          created_at: 1767225601000,
          parts: [{ type: "text", data: { text: "hidden instructions" } }],
        },
        {
          id: "a",
          session_id: "cli",
          parent_id: "m",
          role: "assistant",
          created_at: 1767225602000,
          parts: [
            { type: "tool_call", data: { name: "read" } },
            { type: "tool_result", data: { content: "完成" } },
          ],
        },
        {
          id: "b",
          session_id: "cli",
          parent_id: "a",
          role: "model",
          created_at: 1767225603000,
          parts: [
            { text: "结果" },
            {
              functionResponse: {
                name: "search",
                response: { output: "已找到", token: "not disclosed" },
              },
            },
          ],
        },
      ),
      [join(home, "selected", "cli-session.json")]: JSON.stringify({
        title: "已归档报告",
        working_dir: workspace,
        archived: true,
      }),
    });
    const result = await collectSource("qoder", context, file, io);
    expect(result.sessions[0]).toMatchObject({
      title: "已归档报告",
      workspacePath: workspace,
      archived: true,
      createdAt: timestamp,
      updatedAt: "2026-01-01T00:00:03.000Z",
    });
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual([
      "制作报告",
      "[只读历史工具记录] read（参数或结果未导入）",
      "[只读历史工具记录] 工具结果\n完成",
      "结果",
      "[只读历史工具记录] search\n已找到",
    ]);
    expect(JSON.stringify(result)).not.toMatch(/hidden instructions|not disclosed/);
    expect(result.sessions[0]?.warnings.join(" ")).toContain(
      "结构化工具结果仅导入可识别的文本字段",
    );
  });

  it("filters system content, split internal prompts and attachments, while retaining long visible text", async () => {
    const file = join(home, "selected", "safe.jsonl");
    const io = memoryIo({
      [file]: lines(
        uuidRecord("user", "u", null, [
          { type: "text", text: "<system-" },
          { type: "text", text: "reminder>internal</system-reminder>" },
        ]),
        uuidRecord("assistant", "s", null, "system content", {
          message: { role: "system", content: "system content" },
        }),
        uuidRecord("user", "v", null, [
          { type: "text", text: "保留" },
          { type: "image", source: { data: "private-image" } },
          { type: "text", text: `data:image/png;base64,${"A".repeat(1100)}` },
        ]),
        uuidRecord("assistant", "a", null, "文".repeat(40001)),
      ),
    });
    const result = await collectSource("qoder", context, file, io);
    const combined = JSON.stringify(result.sessions[0]);
    expect(combined).not.toMatch(/internal|system content|private-image/);
    expect(combined).toContain("[附件数据已省略]");
    expect(result.sessions[0]?.messages.at(-1)?.text).toHaveLength(40001);
    expect(result.sessions[0]?.warnings.join(" ")).toMatch(/内部上下文|附件/);
  });

  it("finds international, CN and legacy custom roots while ignoring subagent files", async () => {
    const globalRoot = join(home, "global-config");
    const cnRoot = join(home, "cn-config");
    const legacy = join(home, "legacy-projects");
    const paths = [
      join(globalRoot, "projects", "p", "global.jsonl"),
      join(cnRoot, "projects", "p", "cn.jsonl"),
      join(legacy, "p", "legacy.jsonl"),
    ];
    const ignored = [
      join(globalRoot, "projects", "p", "agent-child.jsonl"),
      join(cnRoot, "projects", "p", "subagents", "child.jsonl"),
    ];
    const fixture = lines(uuidRecord("user", "u", null, "可见"));
    const io = memoryIo(Object.fromEntries([...paths, ...ignored].map((file) => [file, fixture])));
    const customContext = {
      home,
      env: { QODER_CONFIG_DIR: globalRoot, QODERCN_CONFIG_DIR: cnRoot, QODER_PROJECTS_DIR: legacy },
    };
    const result = await collectSource("qoder", customContext, undefined, io);
    expect(result.status).toBe("found");
    expect(result.sessions.map((session) => session.origin).sort()).toEqual(paths.sort());
    expect(io.reads.some((file) => ignored.includes(file))).toBe(false);
    expect(new Set(result.sessions.map((session) => session.sourceId)).size).toBe(3);
  });

  it("does not use a hidden record's workspace for a visible conversation", async () => {
    const file = join(home, "selected", "workspace.jsonl");
    const io = memoryIo({
      [file]: lines(
        { type: "system", cwd: join(home, "wrong-workspace") },
        uuidRecord("user", "u", null, "问题"),
      ),
    });
    const result = await collectSource("qoder", context, file, io);
    expect(result.sessions[0]?.workspacePath).toBe(workspace);
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual(["问题"]);
  });

  it("skips mixed session identities without discarding other files in the directory", async () => {
    const directory = join(home, "selected", "mixed");
    const bad = join(directory, "bad.jsonl");
    const other = join(directory, "other.jsonl");
    const io = memoryIo({
      [bad]: lines(
        { type: "session_meta", sessionId: "one", cwd: join(home, "wrong-workspace") },
        uuidRecord("user", "u", null, "另一会话", { sessionId: "two" }),
      ),
      [other]: lines(uuidRecord("user", "u", null, "正常会话")),
    });
    const result = await collectSource("qoder", context, directory, io);
    expect(result.sessions.map((session) => session.messages[0]?.text)).toEqual(["正常会话"]);
    expect(result.warnings.join(" ")).toContain("包含不同会话标识");

    const conflictingFields = memoryIo({
      [bad]: lines(uuidRecord("user", "u", null, "冲突", { session_id: "other" })),
    });
    const conflictResult = await collectSource("qoder", context, bad, conflictingFields);
    expect(conflictResult.sessions).toEqual([]);
    expect(conflictResult.warnings.join(" ")).toContain("包含不同会话标识");

    const conflictingSidecar = memoryIo({
      [bad]: lines(uuidRecord("user", "u", null, "冲突")),
      [join(directory, "bad-session.json")]: JSON.stringify({
        session_id: "other",
        working_dir: workspace,
      }),
    });
    const sidecarResult = await collectSource("qoder", context, bad, conflictingSidecar);
    expect(sidecarResult.sessions).toEqual([]);
    expect(sidecarResult.warnings.join(" ")).toContain("包含不同会话标识");
  });

  it("retains readable sessions on both sides of a damaged metadata file", async () => {
    const directory = join(home, "selected", "partial");
    const first = join(directory, "a.jsonl");
    const damaged = join(directory, "b.jsonl");
    const last = join(directory, "c.jsonl");
    const io = memoryIo({
      [first]: lines(uuidRecord("user", "u", null, "第一条")),
      [damaged]: lines(uuidRecord("user", "u", null, "不可导入")),
      [join(directory, "b-session.json")]: "{invalid",
      [last]: lines(uuidRecord("user", "u", null, "第三条")),
    });
    const result = await collectSource("qoder", context, directory, io);
    expect(result.status).toBe("found");
    expect(result.sessions.map((session) => session.messages[0]?.text)).toEqual([
      "第一条",
      "第三条",
    ]);
    expect(io.reads).not.toContain(damaged);
    expect(result.warnings.join(" ")).toContain("元信息无法安全读取");
  });

  it("does not bind unidentifiable session metadata to an identified conversation", async () => {
    const file = join(home, "selected", "metadata.jsonl");
    const io = memoryIo({
      [file]: lines(
        { type: "session_meta", cwd: join(home, "wrong-workspace") },
        uuidRecord("user", "u", null, "问题"),
      ),
    });
    const result = await collectSource("qoder", context, file, io);
    expect(result.sessions[0]?.workspacePath).toBe(workspace);
    expect(result.sessions[0]?.messages[0]?.text).toBe("问题");
  });

  it("counts overlapping configured roots only once before applying the session budget", async () => {
    const projectRoot = join(home, "shared-config", "projects");
    const fixture = lines(uuidRecord("user", "u", null, "保留"));
    const io = memoryIo(
      Object.fromEntries(
        Array.from({ length: 251 }, (_, index) => [
          join(projectRoot, "p", `${index}.jsonl`),
          fixture,
        ]),
      ),
    );
    const result = await collectSource(
      "qoder",
      { home, env: { QODER_CONFIG_DIR: dirname(projectRoot), QODER_PROJECTS_DIR: projectRoot } },
      undefined,
      io,
    );
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(251);
    expect(io.reads).toHaveLength(251);
  });

  it("reports missing parents and discarded malformed records without reading unrelated files", async () => {
    const file = join(home, "selected", "missing.jsonl");
    const io = memoryIo({
      [file]: `${lines(uuidRecord("user", "u", "unknown", "问题"), uuidRecord("assistant", "a", "u", "回答"))}\n{invalid`,
      [join(home, "unrelated.txt")]: "do not read",
    });
    const result = await collectSource("qoder", context, file, io);
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual(["问题", "回答"]);
    expect(result.sessions[0]?.warnings.join(" ")).toMatch(/父记录缺失/);
    expect(result.sessions[0]?.warnings.join(" ")).toMatch(/无法解析/);
    expect(io.reads).toEqual([file]);
    expect((await collectSource("qoder", context, join(home, "missing.jsonl"), io)).status).toBe(
      "error",
    );
    expect((await collectSource("another", context, file, io)).status).toBe("unsupported");
  });

  it("fails closed when an existing IDE index or matching metadata cannot be safely read", async () => {
    const file = join(home, ".qoder", "projects", "project", "transcript", "fixture.jsonl");
    const indexFile = join(appData, "com.qoder.app.stable", "main.sqlite");
    const index = indexDb();
    const io = memoryIo(
      { [file]: lines(uuidRecord("user", "u", null, "问题")) },
      new Map([[indexFile, index]]),
    );
    io.deniedDatabases.add(indexFile);
    const denied = await collectSource("qoder", context, undefined, io);
    expect(denied.status).toBe("error");
    expect(denied.sessions).toEqual([]);
    expect(io.reads).not.toContain(file);

    const custom = join(home, "selected", "session.jsonl");
    const invalid = memoryIo({
      [custom]: lines(uuidRecord("user", "u", null, "问题")),
      [join(home, "selected", "session-session.json")]: "{bad",
    });
    const rejected = await collectSource("qoder", context, custom, invalid);
    expect(rejected.status).toBe("error");
    expect(rejected.sessions).toEqual([]);
  });

  it("scans more than the former 500-candidate limit", async () => {
    const directory = join(home, "bulk");
    const io = memoryIo(
      Object.fromEntries(
        Array.from({ length: 501 }, (_, index) => [join(directory, `${index}.jsonl`), ""]),
      ),
    );
    const result = await collectSource("qoder", context, directory, io);
    expect(result.status).toBe("unsupported");
    expect(result.warnings.join(" ")).not.toContain("仅扫描一部分");
    expect(io.reads).toHaveLength(501);
  });

  it("retains records after more than 100000 empty lines", async () => {
    const file = join(home, "selected", "lines.jsonl");
    const io = memoryIo({
      [file]: `${lines(uuidRecord("user", "u", null, "保留"))}\n${"\n".repeat(100000)}${lines(uuidRecord("user", "v", null, "超出预算"))}`,
    });
    const result = await collectSource("qoder", context, file, io);
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual([
      "保留",
      "超出预算",
    ]);
    expect(result.sessions[0]?.warnings.join(" ")).not.toContain("记录过多");
  });

  it("streams and stages a long session using scratch-backed branch indexes", async () => {
    const file = join(home, "selected", "long.jsonl");
    let staged = 0;
    let scratchCount = 0;
    const io = {
      statPath: async (candidate: string) => (candidate === file ? "file" : null),
      exists: async () => false,
      createScratchStore: () => {
        scratchCount++;
        const values = new Map<string, unknown>();
        return {
          get: (key: string) => values.get(key),
          put: (key: string, value: unknown) => values.set(key, value),
          entries: () => values.entries(),
          values: () => values.values(),
          dispose: () => values.clear(),
        };
      },
      createMessages: () => {
        const values: unknown[] = [];
        return {
          get length() {
            return values.length;
          },
          push: (value: unknown) => values.push(value),
          [Symbol.iterator]: () => values[Symbol.iterator](),
          values: (options?: { reverse?: boolean }) =>
            options?.reverse ? [...values].reverse().values() : values.values(),
          dispose: () => values.splice(0),
        };
      },
      readJsonLines: async (_file: string, onLine: (line: string) => boolean) => {
        for (let index = 0; index < 10_001; index++) {
          onLine(JSON.stringify(uuidRecord("user", `u${index}`, null, `message ${index}`)));
        }
        return { skippedLines: 0, truncated: false };
      },
      stageSession: (session: {
        messages: Iterable<{ text: string }> & { length: number; dispose: () => void };
      }) => {
        expect(session.messages.length).toBe(10_001);
        expect([...session.messages].at(-1)?.text).toBe("message 10000");
        session.messages.dispose();
        staged++;
      },
    };
    const result = await collectSource("qoder", context, file, io);
    expect(result.status).toBe("found");
    expect(result.sessions).toEqual([]);
    expect(staged).toBe(1);
    expect(scratchCount).toBeGreaterThan(0);
  });

  it("uses real read-only I/O without changing the selected source", async () => {
    const folder = await mkdtemp(join(tmpdir(), "mingshen-qoder-fixture-"));
    try {
      const file = join(folder, "fixture.jsonl");
      const original = lines(
        uuidRecord("user", "u", null, "问题"),
        uuidRecord("assistant", "a", "u", "回答"),
      );
      await writeFile(file, original, "utf8");
      const result = await collectSource("qoder", { home: folder, env: {} }, file, createSafeIo());
      expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual(["问题", "回答"]);
      expect(await readFile(file, "utf8")).toBe(original);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
