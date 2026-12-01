import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import type { ParsedHistorySession } from "../../shared/history-import";

const require = createRequire(import.meta.url);
const { collectSource } = require("../../../resources/history-import/commandcode.cjs") as {
  collectSource: (
    source: string,
    context: { home: string },
    customPath: string | undefined,
    io: unknown,
  ) => Promise<{ sessions: ParsedHistorySession[]; status: string; warnings: string[] }>;
};
const { createSafeIo } = require("../../../resources/history-import/safe-io.cjs") as {
  createSafeIo: () => unknown;
};

const home = resolve(tmpdir(), "mingshen-commandcode-synthetic-home");
const workspace = join(home, "shared-workspace");
const date = "2026-01-01T00:00:00.000Z";
const lines = (...records: unknown[]) => records.map((record) => JSON.stringify(record)).join("\n");
const header = (id = "one") => ({
  type: "session",
  version: 3,
  id,
  timestamp: date,
  cwd: workspace,
});
const message = (
  id: string,
  parentId: string | null,
  role: string,
  content: unknown,
  meta = {},
) => ({
  type: "message",
  id,
  parentId,
  timestamp: date,
  message: { role, content, meta },
});
const info = (id: string, parentId: string, name: string) => ({
  type: "session_info",
  id,
  parentId,
  timestamp: date,
  name,
});
const context = { home };

async function cleanup(directory: string, prefix: string) {
  const scope = relative(resolve(tmpdir()), directory);
  if (
    !scope ||
    scope.startsWith("..") ||
    isAbsolute(scope) ||
    !basename(directory).startsWith(prefix)
  ) {
    throw new Error("Unsafe test cleanup path");
  }
  await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

function memoryIo(files: Record<string, string>) {
  const entries = new Map(Object.entries(files));
  const directories = new Set<string>();
  const reads: string[] = [];
  for (const file of entries.keys()) {
    let directory = dirname(file);
    while (!directories.has(directory)) {
      directories.add(directory);
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  return {
    reads,
    async exists(file: string) {
      return entries.has(file) || directories.has(file);
    },
    async statPath(file: string) {
      return entries.has(file) ? "file" : directories.has(file) ? "directory" : null;
    },
    async listFiles(directory: string, options: { depth: number; extensions: string[] }) {
      return [...entries.keys()].filter((file) => {
        const rel = relative(directory, file);
        return (
          Boolean(rel) &&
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
  };
}

describe("CommandCode read-only history import", () => {
  it("propagates staging failures while indexing a conversation branch", async () => {
    const file = join(home, "selected", "fixture.jsonl");
    const failure = Object.assign(new Error("staging write failed"), {
      code: "HISTORY_STAGING_FAILED",
    });
    let disposed = 0;
    const io = {
      statPath: async (candidate: string) => (candidate === file ? "file" : null),
      exists: async () => false,
      createScratchStore: () => ({
        get: () => undefined,
        put: () => {
          throw failure;
        },
        dispose: () => {
          disposed++;
        },
      }),
      readJsonLines: async (_file: string, onLine: (line: string) => boolean) => {
        onLine(JSON.stringify(header()));
        onLine(JSON.stringify(message("u", null, "user", "synthetic")));
        return { skippedLines: 0, truncated: false };
      },
    };

    await expect(collectSource("commandcode", context, file, io)).rejects.toBe(failure);
    expect(disposed).toBe(2);
  });

  it("discovers default project histories, preserves titles and ignores sidecars", async () => {
    const root = join(home, ".commandcode");
    const file = join(root, "projects", "project", "one.jsonl");
    const dottedFile = join(root, "projects", "project", "other.copy.jsonl");
    const meta = file.replace(/\.jsonl$/, ".meta.json");
    const io = memoryIo({
      [file]: lines(
        header(),
        message("u1", null, "user", [{ type: "text", text: "问题" }]),
        message("a1", "u1", "assistant", [{ type: "text", text: "回答" }]),
      ),
      [meta]: JSON.stringify({ title: "项目会话" }),
      [dottedFile]: lines(header("other"), message("u", null, "user", "另一会话")),
      [file.replace(/\.jsonl$/, ".checkpoints.jsonl")]: "not a transcript",
      [file.replace(/\.jsonl$/, ".prompts.jsonl")]: "not a transcript",
    });
    const result = await collectSource("commandcode", context, undefined, io);
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(2);
    const first = result.sessions.find((session) => session.title === "项目会话");
    expect(first).toMatchObject({
      source: "commandcode",
      origin: file,
      workspacePath: workspace,
      archived: false,
      createdAt: date,
      updatedAt: date,
    });
    expect(first?.sourceId).toMatch(/^[0-9a-f]{64}$/);
    expect(first?.messages.map((item) => [item.role, item.kind, item.text])).toEqual([
      ["user", "text", "问题"],
      ["assistant", "text", "回答"],
    ]);
    expect(first?.warnings.join(" ")).toContain("归档状态无法验证");
    expect(io.reads.some((read) => /\.(?:checkpoints|prompts)\.jsonl$/.test(read))).toBe(false);
    const direct = await collectSource("commandcode", context, file, io);
    const folder = await collectSource("commandcode", context, root, io);
    expect(direct.sessions[0]?.sourceId).toBe(first?.sourceId);
    expect(folder.sessions.find((session) => session.title === "项目会话")?.sourceId).toBe(
      first?.sourceId,
    );
  });

  it("imports only the last stored branch and retains tools as inert historical text", async () => {
    const file = join(home, "selected", "session.jsonl");
    const io = memoryIo({
      [file]: lines(
        header(),
        message("u", null, "user", "共同问题"),
        message("old", "u", "assistant", "旧分支"),
        message("call", "u", "assistant", [
          { type: "tool_use", name: "read", input: { path: "file.txt" } },
        ]),
        message("result", "call", "user", [
          { type: "tool_result", content: [{ type: "text", text: "读取结果" }] },
        ]),
        message("answer", "result", "assistant", [{ type: "text", text: "新分支回答" }]),
        info("name", "answer", "树形会话"),
      ),
      [file.replace(/\.jsonl$/, ".meta.json")]: JSON.stringify({ title: "过期的旁置标题" }),
    });
    const result = await collectSource("commandcode", context, file, io);
    const session = result.sessions[0];
    expect(session?.title).toBe("树形会话");
    expect(session?.messages.map((item) => [item.kind, item.text])).toEqual([
      ["text", "共同问题"],
      ["tool", '[历史工具调用：read]\n{"path":"file.txt"}'],
      ["tool", "[历史工具结果]\n读取结果"],
      ["text", "新分支回答"],
    ]);
    expect(session?.warnings.join(" ")).toContain("仅导入最后记录所在分支");
    expect(session?.warnings.join(" ")).toContain("不会重新执行");
    expect(JSON.stringify(session)).not.toContain("旧分支");
  });

  it("imports explicitly marked v2 records while leaving the undocumented workspace unset", async () => {
    const file = join(home, "selected", "old.jsonl");
    const record = (role: string, content: unknown, extra: Record<string, unknown> = {}) => ({
      id: `record-${role}`,
      sessionId: "old-session",
      timestamp: date,
      role,
      content,
      metadata: { version: 2, ...extra },
    });
    const io = memoryIo({
      [file]: lines(
        record("user", [{ type: "text", text: "旧提问" }]),
        record("assistant", [
          { type: "reasoning", text: "private reasoning" },
          { type: "tool-call", toolName: "read", input: { path: "example.txt" } },
        ]),
        record("tool", [
          { type: "tool-result", output: { type: "text", value: "结果" } },
          { type: "text", text: "tool text must not become a user message" },
        ]),
        record("user", "internal summary", { isSummary: true }),
        record("assistant", "旧回答"),
      ),
      [file.replace(/\.jsonl$/, ".meta.json")]: JSON.stringify({ title: "旧会话" }),
    });
    const result = await collectSource("commandcode", context, file, io);
    const session = result.sessions[0];
    expect(session).toMatchObject({
      title: "旧会话",
      workspacePath: null,
      createdAt: date,
      updatedAt: date,
      archived: false,
    });
    expect(session?.messages.map((item) => [item.kind, item.text])).toEqual([
      ["text", "旧提问"],
      ["tool", '[历史工具调用：read]\n{"path":"example.txt"}'],
      ["tool", "[历史工具结果]\n结果"],
      ["text", "旧回答"],
    ]);
    expect(session?.warnings.join(" ")).toContain("未记录可靠的工作目录");
    expect(JSON.stringify(session?.messages)).not.toMatch(
      /private reasoning|internal summary|tool text must not/,
    );
  });

  it("does not guess v1 records or combine v2 records from different sessions", async () => {
    const file = join(home, "selected", "old.jsonl");
    const old = {
      sessionId: "one",
      timestamp: date,
      role: "user",
      content: "one",
      metadata: { version: 2 },
    };
    const mismatched = memoryIo({ [file]: lines(old, { ...old, sessionId: "different" }) });
    expect((await collectSource("commandcode", context, file, mismatched)).sessions).toEqual([]);
    const v1 = memoryIo({ [file]: lines({ ...old, metadata: {} }) });
    expect((await collectSource("commandcode", context, file, v1)).status).toBe("error");
  });

  it("filters hidden internal text, summaries and reasoning, including split marker blocks", async () => {
    const file = join(home, "selected", "session.jsonl");
    const io = memoryIo({
      [file]: lines(
        header(),
        message("u", null, "user", "真实问题"),
        message("summary", "u", "user", "secret summary", { isSummary: true }),
        message("auto", "summary", "user", "internal automation", { isAutomated: true }),
        message("hidden", "auto", "user", "hidden instruction", { isMeta: true }),
        message("split", "hidden", "user", [
          { type: "text", text: "<system-" },
          { type: "text", text: "reminder>secret</system-reminder>" },
        ]),
        message(
          "command",
          "split",
          "user",
          "<local-command-stdout>secret output</local-command-stdout>",
        ),
        message("answer", "command", "assistant", [
          { type: "thinking", thinking: "private thought" },
          { type: "text", text: "可见回答" },
        ]),
        {
          type: "compaction",
          id: "compact",
          parentId: "answer",
          timestamp: date,
          summary: "secret compaction",
        },
      ),
    });
    const result = await collectSource("commandcode", context, file, io);
    expect(result.sessions[0]?.messages.map((item) => item.text)).toEqual(["真实问题", "可见回答"]);
    expect(JSON.stringify(result.sessions[0]?.messages)).not.toMatch(
      /secret|internal|hidden|private/,
    );
    expect(result.sessions[0]?.warnings.join(" ")).toContain("内部");
  });

  it("reports missing or corrupt metadata and rejects invalid trees or unsupported headers", async () => {
    const directory = join(home, "picked");
    const missingMeta = join(directory, "missing.jsonl");
    const corruptMeta = join(directory, "bad.jsonl");
    const invalidTree = join(directory, "tree.jsonl");
    const invalidHeader = join(directory, "wrong.jsonl");
    const good = lines(header(), message("u", null, "user", "保留"));
    const io = memoryIo({
      [missingMeta]: good,
      [corruptMeta]: good,
      [corruptMeta.replace(/\.jsonl$/, ".meta.json")]: "{broken",
      [invalidTree]: lines(header("tree"), message("a", "absent", "user", "must skip")),
      [invalidHeader]: lines(
        { ...header("old"), version: 2 },
        message("u", null, "user", "must skip"),
      ),
    });
    const result = await collectSource("commandcode", context, directory, io);
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.warnings.join(" ")).toContain("元信息未找到");
    expect(result.warnings.join(" ")).toContain("元信息不可安全读取");
    expect(result.warnings.join(" ")).toContain("格式不受支持");
    expect(
      (await collectSource("commandcode", context, join(home, "missing.jsonl"), io)).status,
    ).toBe("error");
    expect((await collectSource("other", context, undefined, io)).status).toBe("unsupported");
  });

  it("warns for damaged lines while retaining more than 10000 messages", async () => {
    const file = join(home, "selected", "large.jsonl");
    const many = Array.from({ length: 10001 }, (_, index) =>
      message(`m${index}`, index === 0 ? null : `m${index - 1}`, "user", `message ${index}`),
    );
    const io = memoryIo({ [file]: `${lines(header(), ...many)}\n{broken` });
    const result = await collectSource("commandcode", context, file, io);
    expect(result.sessions[0]?.messages).toHaveLength(10001);
    expect(result.sessions[0]?.warnings.join(" ")).not.toContain("10000");
    expect(result.sessions[0]?.warnings.join(" ")).toContain("无法解析");
  });

  it("scans more than 500 source files and retains more than 30000 aggregate messages", async () => {
    const directory = join(home, "bulk");
    const countIo = memoryIo(
      Object.fromEntries(
        Array.from({ length: 501 }, (_, index) => [join(directory, `${index}.jsonl`), ""]),
      ),
    );
    const counted = await collectSource("commandcode", context, directory, countIo);
    expect(counted.status).toBe("error");
    expect(countIo.reads).toHaveLength(501);

    const entries = Array.from({ length: 10000 }, (_, index) =>
      message(`m${index}`, index === 0 ? null : `m${index - 1}`, "user", `message ${index}`),
    );
    const bulkIo = memoryIo(
      Object.fromEntries(
        Array.from({ length: 4 }, (_, index) => [
          join(directory, `${index}.jsonl`),
          lines(header(`id${index}`), ...entries),
        ]),
      ),
    );
    const bulk = await collectSource("commandcode", context, directory, bulkIo);
    expect(bulk.sessions).toHaveLength(4);
    expect(bulk.sessions.reduce((sum, session) => sum + session.messages.length, 0)).toBe(40000);
  });

  it("retains a conversation followed by more than 100000 empty lines", async () => {
    const file = join(home, "selected", "padding.jsonl");
    const io = memoryIo({
      [file]: `${lines(header(), message("u", null, "user", "keep"))}\n${"\n".repeat(100_001)}`,
    });
    const result = await collectSource("commandcode", context, file, io);
    expect(result.sessions[0]?.messages[0]?.text).toBe("keep");
  });

  it("streams a long branched conversation and stages the selected branch", async () => {
    const file = join(home, "selected", "long.jsonl");
    let staged = 0;
    const io = {
      statPath: async (candidate: string) => (candidate === file ? "file" : null),
      exists: async () => false,
      createScratchStore: () => {
        const values = new Map<string, unknown>();
        return {
          get: (key: string) => values.get(key),
          put: (key: string, value: unknown) => values.set(key, value),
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
        onLine(JSON.stringify(header()));
        onLine(JSON.stringify(message("old", null, "user", "old branch")));
        for (let index = 0; index < 10_001; index++) {
          onLine(
            JSON.stringify(
              message(`m${index}`, index ? `m${index - 1}` : null, "user", `message ${index}`),
            ),
          );
        }
        return { skippedLines: 0, truncated: false };
      },
      stageSession: (session: {
        messages: Iterable<{ text: string }> & { length: number; dispose: () => void };
        warnings: string[];
      }) => {
        expect(session.messages.length).toBe(10_001);
        expect([...session.messages][0]?.text).toBe("message 0");
        expect([...session.messages].at(-1)?.text).toBe("message 10000");
        expect(session.warnings.join(" ")).toContain("其他历史分支");
        session.messages.dispose();
        staged++;
      },
    };
    const result = await collectSource("commandcode", context, file, io);
    expect(result.status).toBe("found");
    expect(result.sessions).toEqual([]);
    expect(staged).toBe(1);
  });

  it("reads a real synthetic transcript without modifying it or its metadata", async () => {
    const prefix = "mingshen-commandcode-history-test-";
    const directory = await mkdtemp(join(tmpdir(), prefix));
    try {
      const file = join(directory, "projects", "project", "one.jsonl");
      const meta = file.replace(/\.jsonl$/, ".meta.json");
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, `${lines(header(), message("u", null, "user", "原始数据"))}\n`);
      await writeFile(meta, JSON.stringify({ title: "原始标题" }));
      const before = await Promise.all([readFile(file), readFile(meta)]);
      const result = await collectSource(
        "commandcode",
        { home: directory },
        directory,
        createSafeIo(),
      );
      expect(result.sessions[0]?.title).toBe("原始标题");
      expect(result.sessions[0]?.messages[0]?.text).toBe("原始数据");
      expect(await Promise.all([readFile(file), readFile(meta)])).toEqual(before);
    } finally {
      await cleanup(directory, prefix);
    }
  });
});
