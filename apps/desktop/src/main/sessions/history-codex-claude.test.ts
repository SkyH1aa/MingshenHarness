import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { ParsedHistorySession } from "../../shared/history-import";

const require = createRequire(import.meta.url);
const { collectSource } = require("../../../resources/history-import/codex-claude.cjs") as {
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
const { createStaging } = require("../../../resources/history-import/staging.cjs") as {
  createStaging: (path: string) => {
    beginSource: () => void;
    commitSource: () => void;
    close: () => void;
    usage: () => { sessions: number; messages: number };
    createMessages: () => unknown;
    createScratchStore: () => unknown;
    stageSession: (session: ParsedHistorySession) => number;
    removeStagedSession: (handle: number) => void;
    markStagedSessionsForReview: (handles: number[], warning: string) => void;
  };
};

const home = join(process.cwd(), "synthetic-history-home-never-read");
const date = "2026-01-01T00:00:00.000Z";
const lines = (...records: unknown[]) => records.map((record) => JSON.stringify(record)).join("\n");
const meta = (id = "fixture") => ({
  timestamp: date,
  type: "session_meta",
  payload: { id, cwd: "C:/synthetic-project", timestamp: date },
});
const response = (role: string, text: string) => ({
  timestamp: date,
  type: "response_item",
  payload: {
    type: "message",
    role,
    content: [{ type: role === "user" ? "input_text" : "output_text", text }],
  },
});
const event = (type: string, message: string) => ({
  timestamp: date,
  type: "event_msg",
  payload: { type, message },
});
const completed = (type: string, id: string, text: string, ordinal?: number) => ({
  timestamp: date,
  ordinal,
  type: "event_msg",
  payload: { type: "item_completed", item: { type, id, content: [{ type: "text", text }] } },
});
const claude = (
  type: string,
  uuid: string,
  parentUuid: string | null,
  content: unknown,
  extra: Record<string, unknown> = {},
) => ({
  type,
  uuid,
  parentUuid,
  sessionId: "claude-fixture",
  timestamp: date,
  cwd: "C:/synthetic-project",
  message: { role: type, content },
  ...extra,
});

function memoryIo(
  files: Record<string, string>,
  options: { mtimes?: Record<string, number>; readLimit?: number; sessions?: number } = {},
) {
  const entries = new Map(Object.entries(files));
  const directories = new Set<string>();
  const reads: string[] = [];
  const readLimit = options.readLimit ?? 256 * 1024 * 1024;
  let bytesRead = 0;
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
    limits() {
      return {
        sessions: options.sessions ?? 100_000,
        messages: 5_000_000,
        outputBytes: 10 * 1024 ** 3,
        readBytes: readLimit,
        entries: 20_000,
      };
    },
    remaining() {
      return { readBytes: Math.max(0, readLimit - bytesRead), entries: 20_000 };
    },
    async exists(file: string) {
      return entries.has(file) || directories.has(file);
    },
    async statPath(file: string) {
      return entries.has(file) ? "file" : directories.has(file) ? "directory" : null;
    },
    async fileInfo(file: string) {
      const content = entries.get(file);
      if (content === undefined) throw new Error("Missing synthetic fixture");
      return { size: Buffer.byteLength(content), mtimeMs: options.mtimes?.[file] ?? 0 };
    },
    async listFiles(directory: string, options: { depth: number; extensions: string[] }) {
      return [...entries.keys()].filter((file) => {
        const rel = relative(directory, file);
        if (!rel || rel.startsWith("..") || rel.split(sep).length - 1 > options.depth) return false;
        return options.extensions.some((extension) => file.toLowerCase().endsWith(extension));
      });
    },
    async readText(file: string) {
      reads.push(file);
      const content = entries.get(file);
      if (content === undefined) throw new Error("Missing synthetic fixture");
      return content;
    },
    async readJsonLines(
      file: string,
      onLine: (line: string) => boolean | undefined,
      limits: { maxBytes?: number; maxLineBytes?: number; maxLines?: number },
    ) {
      reads.push(file);
      const content = entries.get(file);
      if (content === undefined) throw new Error("Missing synthetic fixture");
      const rows = content.split("\n");
      if (rows.at(-1) === "") rows.pop();
      const budget = Math.min(limits.maxBytes ?? readLimit, readLimit - bytesRead);
      let consumed = 0;
      let linesRead = 0;
      let skippedLines = 0;
      let truncated = false;
      for (const [index, line] of rows.entries()) {
        const length =
          Buffer.byteLength(line) + (index < rows.length - 1 || content.endsWith("\n") ? 1 : 0);
        if (consumed + length > budget) {
          truncated = true;
          break;
        }
        consumed += length;
        linesRead++;
        if (Buffer.byteLength(line) > (limits.maxLineBytes ?? 8 * 1024 * 1024)) skippedLines++;
        else if (onLine(line) === false) {
          truncated = index < rows.length - 1;
          break;
        }
        if (linesRead >= (limits.maxLines ?? 5_000_000)) {
          truncated = index < rows.length - 1;
          break;
        }
      }
      bytesRead += consumed;
      return { bytesRead: consumed, linesRead, skippedLines, truncated };
    },
    async readZstdText(file: string, settings: { maxBytes?: number } = {}) {
      reads.push(`zstd:${file}`);
      const content = entries.get(file);
      if (content === undefined) throw new Error("Missing synthetic fixture");
      const charged = Buffer.byteLength(content) * 2;
      if (charged > (settings.maxBytes ?? readLimit) || charged > readLimit - bytesRead) {
        throw new Error("Synthetic compressed file exceeds its candidate budget");
      }
      bytesRead += charged;
      return content;
    },
  };
}

const context = { home, env: {} };

describe("Codex and Claude Code read-only history import", () => {
  it("preserves mixed Codex event formats, removes adjacent copies and applies rollback", async () => {
    const root = join(home, ".codex");
    const file = join(root, "sessions", "2026", "01", "01", "rollout-one.jsonl");
    const index = join(root, "session_index.jsonl");
    const io = memoryIo({
      [index]: lines(
        { id: "fixture", thread_name: "first title" },
        { id: "fixture", thread_name: "last title" },
      ),
      [file]: lines(
        meta(),
        response("user", "保留问题"),
        event("user_message", "保留问题"),
        response("assistant", "保留回答"),
        event("agent_message", "保留回答"),
        response("user", "回退问题"),
        response("assistant", "回退回答"),
        { type: "event_msg", payload: { type: "thread_rolled_back", num_turns: 1 } },
        completed("UserMessage", "u2", "新问题"),
        completed("AgentMessage", "a2", "新回答"),
      ),
    });
    const result = await collectSource("codex", context, undefined, io);
    expect(result.status).toBe("found");
    expect(result.sessions[0]?.title).toBe("last title");
    expect(result.sessions[0]?.archived).toBe(false);
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual([
      "保留问题",
      "保留回答",
      "新问题",
      "新回答",
    ]);
    expect(
      result.sessions[0]?.warnings.some((warning) => warning.includes("多种历史记录格式")),
    ).toBe(true);
    expect(io.reads).toEqual([index, file]);
  });

  it("imports explicit Codex JSONL names, selected child ordinals, and updated completed items", async () => {
    const file = join(home, "explicit", "my-session.jsonl");
    const sourceMeta = meta("selected-child");
    sourceMeta.payload = {
      ...sourceMeta.payload,
      subagent_history_start_ordinal: 3,
    } as typeof sourceMeta.payload;
    const io = memoryIo({
      [file]: lines(
        sourceMeta,
        completed("UserMessage", "inherited", "不应合并父会话", 2),
        completed("UserMessage", "user", "子代理任务", 3),
        completed("AgentMessage", "answer", "初稿", 4),
        completed("AgentMessage", "answer", "更新稿", 5),
      ),
    });
    const result = await collectSource("codex", context, file, io);
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual([
      "子代理任务",
      "更新稿",
    ]);
    expect(result.sessions[0]?.warnings.join(" ")).toContain("可能是已撤回或过期的旧稿");
    expect(io.reads).toEqual([file]);
  });

  it("requires review when an automatic Codex scan finds unmerged inherited history", async () => {
    const file = join(home, ".codex", "sessions", "2026", "01", "01", "rollout-branch.jsonl");
    const branch = meta("branch");
    branch.payload = {
      ...branch.payload,
      history_base: { thread_id: "parent" },
    } as typeof branch.payload;
    const result = await collectSource(
      "codex",
      context,
      undefined,
      memoryIo({
        [file]: lines(branch, response("user", "branch message")),
      }),
    );
    expect(result.sessions[0]?.requiresReview).toBe(true);
    expect(result.sessions[0]?.warnings.join(" ")).toContain("继承历史未自动合并");
  });

  it("prefers the official plain rollout over its compressed sibling and reads separate compressed sessions", async () => {
    const dir = join(home, ".codex", "archived_sessions");
    const plain = join(dir, "rollout-plain.jsonl");
    const duplicate = `${plain}.zst`;
    const compressed = join(dir, "rollout-compressed.jsonl.zst");
    const io = memoryIo({
      [plain]: lines(meta("plain"), response("user", "plain")),
      [duplicate]: lines(meta("plain"), response("user", "duplicate")),
      [compressed]: lines(meta("compressed"), response("user", "compressed")),
    });
    const result = await collectSource("codex", context, undefined, io);
    expect(result.sessions.map((session) => session.sourceId).sort()).toEqual([
      "compressed",
      "plain",
    ]);
    expect(result.sessions.find((session) => session.sourceId === "plain")?.messages[0]?.text).toBe(
      "plain",
    );
    expect(result.sessions.every((session) => session.archived === true)).toBe(true);
    expect(io.reads).toContain(`zstd:${compressed}`);
    expect(io.reads).not.toContain(`zstd:${duplicate}`);
    expect(result.warnings.join(" ")).not.toContain("已跳过整组");
    expect(
      result.sessions.find((session) => session.sourceId === "compressed")?.warnings,
    ).toContain("该历史来自压缩 JSONL 文件。");
  });

  it("keeps conflicting Codex versions for explicit review without guessing the current one", async () => {
    const dir = join(home, ".codex", "sessions", "2026", "01", "01");
    const old = join(dir, "rollout-old.jsonl");
    const current = join(dir, "rollout-new.jsonl");
    const third = join(dir, "rollout-third.jsonl");
    const independent = join(dir, "rollout-independent.jsonl");
    const io = memoryIo({
      [old]: lines(meta("same"), response("user", "撤回内容")),
      [current]: lines(meta("same")),
      [third]: lines(meta("same"), response("user", "后续内容")),
      [independent]: lines(meta("separate"), response("user", "保留内容")),
    });
    const result = await collectSource("codex", context, undefined, io);
    const conflicts = result.sessions.filter((session) => session.sourceId === "same");
    expect(conflicts).toHaveLength(2);
    expect(conflicts.every((session) => session.requiresReview)).toBe(true);
    expect(conflicts.map((session) => session.messages[0]?.text).sort()).toEqual([
      "后续内容",
      "撤回内容",
    ]);
    expect(result.sessions.some((session) => session.sourceId === "separate")).toBe(true);
    expect(result.warnings.join(" ")).toContain("无法确认现行版本");

    const selected = await collectSource("codex", context, old, io);
    expect(selected.sessions[0]?.messages[0]?.text).toBe("撤回内容");
    expect(selected.sessions[0]?.warnings.join(" ")).toContain("可能是已撤回或过期的旧稿");
  });

  it("merges identical duplicates and retains conflicting same-ID rollouts for review", async () => {
    const dir = join(home, "copies");
    const first = join(dir, "rollout-a.jsonl");
    const second = join(dir, "rollout-b.jsonl");
    const third = join(dir, "rollout-c.jsonl");
    const common = lines(meta("same"), response("user", "same content"));
    const copies = await collectSource(
      "codex",
      context,
      dir,
      memoryIo({
        [first]: common,
        [second]: `${common}\n`,
      }),
    );
    expect(copies.sessions.map((session) => session.sourceId)).toEqual(["same"]);
    expect(copies.sessions[0]?.requiresReview).not.toBe(true);
    expect(copies.warnings.join(" ")).toContain("相同内容的历史副本已合并");

    const conflicting = await collectSource(
      "codex",
      context,
      dir,
      memoryIo({
        [first]: common,
        [second]: common,
        [third]: lines(meta("same"), response("user", "reverted content")),
      }),
    );
    expect(conflicting.status).toBe("found");
    expect(conflicting.sessions).toHaveLength(2);
    expect(conflicting.sessions.every((session) => session.requiresReview)).toBe(true);
    expect(conflicting.warnings.join(" ")).toContain("无法确认现行版本");
  });

  it("uses mtime only to prioritize candidates and reports the incomplete scan", async () => {
    const dir = join(home, "recent");
    const old = join(dir, "rollout-z.jsonl");
    const recent = join(dir, "rollout-a.jsonl");
    const io = memoryIo(
      {
        [old]: lines(meta("old"), response("user", "old")),
        [recent]: lines(meta("recent"), response("user", "recent")),
      },
      { mtimes: { [old]: 1, [recent]: 2 }, sessions: 1 },
    );
    const result = await collectSource("codex", context, dir, io);
    expect(result.sessions.map((session) => session.sourceId)).toEqual(["recent"]);
    expect(io.reads).toEqual([recent]);
    expect(result.sessions[0]?.requiresReview).toBe(true);
    expect(result.sessions[0]?.warnings.join(" ")).toContain("无法核实现行版本");
    expect(result.warnings.join(" ")).toContain("候选文件预算");
  });

  it("marks a bounded JSONL prefix as incomplete and respects a fully read rollback", async () => {
    const selected = join(home, "selected", "large.jsonl");
    const prefix = lines(
      meta("partial"),
      response("user", "可能稍后回退的内容"),
      ...Array.from({ length: 400 }, (_, index) =>
        response("assistant", `${index}:${"x".repeat(1000)}`),
      ),
      { type: "event_msg", payload: { type: "thread_rolled_back", num_turns: 1 } },
    );
    const selectedResult = await collectSource(
      "codex",
      context,
      selected,
      memoryIo({ [selected]: prefix }, { readLimit: 300 * 1024 }),
    );
    expect(selectedResult.status).toBe("found");
    expect(selectedResult.sessions[0]?.messages[0]?.text).toBe("可能稍后回退的内容");
    expect(selectedResult.sessions[0]?.requiresReview).toBe(true);
    expect(selectedResult.sessions[0]?.warnings.join(" ")).toContain("后续分支或回退可能未读取");

    const dir = join(home, "partial-copies");
    const first = join(dir, "rollout-a.jsonl");
    const second = join(dir, "rollout-b.jsonl");
    const copies = await collectSource(
      "codex",
      context,
      dir,
      memoryIo({ [first]: prefix, [second]: prefix }, { readLimit: 600 * 1024 }),
    );
    // The first copy is read completely and rolls back every visible message.
    // Only the second copy is partial, so it must remain a review candidate.
    expect(copies.sessions).toHaveLength(1);
    expect(copies.sessions[0]?.messages[0]?.text).toBe("可能稍后回退的内容");
    expect(copies.sessions[0]?.requiresReview).toBe(true);
    expect(copies.warnings.join(" ")).toContain("无法确认现行版本");
  });

  it("never treats two files with skipped oversized records as identical", async () => {
    const dir = join(home, "oversized-copies");
    const first = join(dir, "rollout-a.jsonl");
    const second = join(dir, "rollout-b.jsonl");
    const content = lines(
      meta("partial"),
      response("user", "visible question"),
      { type: "unsupported", payload: "x".repeat(8 * 1024 * 1024) },
      response("assistant", "visible answer"),
    );
    const copies = await collectSource(
      "codex",
      context,
      dir,
      memoryIo({ [first]: content, [second]: content }, { readLimit: 18 * 1024 * 1024 }),
    );
    expect(copies.sessions).toHaveLength(2);
    expect(copies.sessions.every((session) => session.requiresReview)).toBe(true);
    expect(
      copies.sessions.map((session) => session.messages.map((message) => message.text)),
    ).toEqual([
      ["visible question", "visible answer"],
      ["visible question", "visible answer"],
    ]);
    expect(copies.warnings.join(" ")).toContain("无法确认现行版本");
  });

  it("continues beyond duplicate files until the allotted distinct sessions are found", async () => {
    const dir = join(home, "many-copies");
    const files = Array.from({ length: 4 }, (_, index) => join(dir, `rollout-${index}.jsonl`));
    const common = lines(meta("duplicate"), response("user", "same"));
    const io = memoryIo(
      Object.fromEntries(
        files.map((file, index) => [
          file,
          index < 2
            ? common
            : lines(
                meta(index === 2 ? "distinct" : "unscanned"),
                response("user", index === 2 ? "next" : "later"),
              ),
        ]),
      ),
      { sessions: 2, mtimes: Object.fromEntries(files.map((file, index) => [file, 4 - index])) },
    );
    const result = await collectSource("codex", context, dir, io);
    expect(result.sessions.map((session) => session.sourceId)).toEqual(["duplicate", "distinct"]);
    expect(io.reads).toEqual(files.slice(0, 3));
    expect(result.sessions.every((session) => session.requiresReview === true)).toBe(true);
  });

  it("does not retain withdrawn turns when a Codex rollback exceeds the display limit", async () => {
    const file = join(home, "selected", "long-rollback.jsonl");
    const io = memoryIo({
      [file]: lines(
        meta("rollback"),
        ...Array.from({ length: 10_001 }, (_, index) => response("user", `withdrawn ${index}`)),
        { type: "event_msg", payload: { type: "thread_rolled_back", num_turns: 10_001 } },
        response("user", "current"),
      ),
    });
    const result = await collectSource("codex", context, file, io);
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual(["current"]);
  });

  it("does not reuse a withdrawn completed-item index after later messages occupy it", async () => {
    const file = join(home, "selected", "reused-index.jsonl");
    const io = memoryIo({
      [file]: lines(
        meta("reused"),
        response("user", "old user"),
        completed("AgentMessage", "reused-id", "old answer"),
        { type: "event_msg", payload: { type: "thread_rolled_back", num_turns: 1 } },
        completed("UserMessage", "u1", "new user one"),
        completed("UserMessage", "u2", "new user two"),
        completed("AgentMessage", "reused-id", "new answer"),
      ),
    });
    const result = await collectSource("codex", context, file, io);
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual([
      "new user one",
      "new user two",
      "new answer",
    ]);
  });

  it("flags skipped oversized records for explicit review", async () => {
    const file = join(home, "selected", "oversized-line.jsonl");
    const io = memoryIo({
      [file]: `${lines(meta("oversized"), response("user", "readable"))}\n${"x".repeat(8 * 1024 * 1024 + 1)}`,
    });
    const result = await collectSource("codex", context, file, io);
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual(["readable"]);
    expect(result.sessions[0]?.requiresReview).toBe(true);
    expect(result.sessions[0]?.warnings.join(" ")).toContain("跳过了超长记录");
  });

  it("scans both compressed and later plain rollouts when they fit within the read budget", async () => {
    const dir = join(home, "compressed-budget");
    const compressed = join(dir, "rollout-large.jsonl.zst");
    const small = join(dir, "rollout-small.jsonl");
    const io = memoryIo(
      {
        [compressed]: lines(meta("large"), response("user", "x".repeat(200_000))),
        [small]: lines(meta("small"), response("user", "readable")),
      },
      { readLimit: 600 * 1024, mtimes: { [compressed]: 2, [small]: 1 } },
    );
    const result = await collectSource("codex", context, dir, io);
    expect(result.sessions.map((session) => session.sourceId)).toEqual(["large", "small"]);
    expect(result.sessions[1]?.requiresReview).not.toBe(true);
    expect(io.reads).toEqual([`zstd:${compressed}`, small]);
  });

  it("reads records beyond the former 100,000-line limit, including after empty lines", async () => {
    const codex = join(home, "selected", "codex.jsonl");
    const claudeFile = join(home, "selected", "claude.jsonl");
    const io = memoryIo({
      [codex]: `${JSON.stringify(meta())}\n${"\n".repeat(100_000)}${JSON.stringify(response("user", "beyond"))}`,
      [claudeFile]: `${JSON.stringify(claude("user", "u", null, "kept"))}\n${"\n".repeat(100_000)}${JSON.stringify(claude("assistant", "a", "u", "beyond"))}`,
    });
    const codexResult = await collectSource("codex", context, codex, io);
    expect(codexResult.status).toBe("found");
    expect(codexResult.sessions[0]?.messages.map((message) => message.text)).toEqual(["beyond"]);
    const claudeResult = await collectSource("claude_code", context, claudeFile, io);
    expect(claudeResult.status).toBe("found");
    expect(claudeResult.sessions[0]?.messages.map((message) => message.text)).toEqual([
      "kept",
      "beyond",
    ]);
  });

  it("recognizes explicit archived Codex files and warns when their archive status is unknown", async () => {
    const archived = join(home, "backup", "archived_sessions", "selected.jsonl");
    const unknown = join(home, "backup", "selected.jsonl");
    const io = memoryIo({
      [archived]: lines(meta("archived"), response("user", "archived")),
      [unknown]: lines(meta("unknown"), response("user", "unknown")),
    });
    const archivedResult = await collectSource("codex", context, archived, io);
    const unknownResult = await collectSource("codex", context, unknown, io);
    expect(archivedResult.sessions[0]?.archived).toBe(true);
    expect(unknownResult.sessions[0]?.archived).toBe(false);
    expect(
      unknownResult.sessions[0]?.warnings.some((warning) => warning.includes("归档状态无法确认")),
    ).toBe(true);
  });

  it("reads a genuine zstd fixture through the bounded I/O layer", async () => {
    const folder = await mkdtemp(join(tmpdir(), "mingshen-history-zstd-"));
    try {
      const file = join(folder, "selected.jsonl.zst");
      await writeFile(
        file,
        zstdCompressSync(Buffer.from(lines(meta(), response("user", "压缩历史")))),
      );
      const result = await collectSource("codex", { home: folder, env: {} }, file, createSafeIo());
      expect(result.sessions[0]?.messages[0]?.text).toBe("压缩历史");
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("reads a complete JSONL file larger than the former 32 MiB prefix", async () => {
    const folder = await mkdtemp(join(tmpdir(), "mingshen-history-large-jsonl-"));
    try {
      const file = join(folder, "selected.jsonl");
      const text = lines(
        meta("large-file"),
        ...Array.from({ length: 1_050 }, (_, index) =>
          response("assistant", `message ${index} ${"ordinary text ".repeat(2_400)}`),
        ),
        response("user", "message after 32 MiB"),
      );
      expect(Buffer.byteLength(text)).toBeGreaterThan(32 * 1024 * 1024);
      await writeFile(file, text);
      const result = await collectSource("codex", { home: folder, env: {} }, file, createSafeIo());
      expect(result.sessions[0]?.messages).toHaveLength(1_051);
      expect(result.sessions[0]?.messages.at(-1)?.text).toBe("message after 32 MiB");
      expect(result.sessions[0]?.warnings.join(" ")).not.toContain("文件前段");
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }, 60_000);

  it("stages conflicting duplicate IDs separately and applies rollback on disk", async () => {
    const folder = await mkdtemp(join(tmpdir(), "mingshen-history-stage-fixture-"));
    const databaseFile = join(folder, "staging.sqlite");
    const directory = join(home, "disk-stage");
    const a = join(directory, "rollout-a.jsonl");
    const b = join(directory, "rollout-b.jsonl");
    const c = join(directory, "rollout-c.jsonl");
    const io = memoryIo({
      [a]: lines(meta("duplicate"), response("user", "old content")),
      [b]: lines(meta("duplicate"), response("user", "new content")),
      [c]: lines(
        meta("independent"),
        response("user", "withdrawn"),
        { type: "event_msg", payload: { type: "thread_rolled_back", num_turns: 1 } },
        response("user", "current"),
      ),
    });
    const staging = createStaging(databaseFile);
    try {
      Object.assign(io, {
        createMessages: staging.createMessages,
        createScratchStore: staging.createScratchStore,
        stageSession: staging.stageSession,
        removeStagedSession: staging.removeStagedSession,
        markStagedSessionsForReview: staging.markStagedSessionsForReview,
      });
      staging.beginSource();
      const result = await collectSource("codex", context, directory, io);
      expect(result.sessions).toEqual([]);
      expect(result.status).toBe("found");
      expect(staging.usage()).toMatchObject({ sessions: 3, messages: 3 });
      staging.commitSource();
    } finally {
      staging.close();
    }
    try {
      const database = new DatabaseSync(databaseFile, { readOnly: true });
      try {
        const rows = database
          .prepare("SELECT data FROM messages ORDER BY session_seq, ordinal")
          .all();
        expect(rows.map((row) => JSON.parse(String(row.data)).text).sort()).toEqual([
          "current",
          "new content",
          "old content",
        ]);
        const sessions = database.prepare("SELECT data FROM sessions").all();
        const conflicts = sessions
          .map((row) => JSON.parse(String(row.data)))
          .filter((row) => row.sourceId === "duplicate");
        expect(conflicts).toHaveLength(2);
        expect(conflicts.every((row) => row.requiresReview)).toBe(true);
      } finally {
        database.close();
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("propagates a staging failure after an earlier session was staged", async () => {
    const directory = join(home, "failed-stage");
    const io = memoryIo({
      [join(directory, "rollout-a.jsonl")]: lines(meta("first"), response("user", "first")),
      [join(directory, "rollout-b.jsonl")]: lines(meta("second"), response("user", "second")),
    });
    const failure = Object.assign(new Error("staging failed"), { code: "HISTORY_STAGING_FAILED" });
    let staged = 0;
    Object.assign(io, {
      stageSession() {
        staged++;
        if (staged === 2) throw failure;
        return staged;
      },
    });

    await expect(collectSource("codex", context, directory, io)).rejects.toBe(failure);
    expect(staged).toBe(2);
  });

  it.each(["scratch", "messages"])(
    "propagates a %s storage failure during parsing",
    async (kind) => {
      const file = join(home, "failed-buffer", "session.jsonl");
      const io = memoryIo({ [file]: lines(meta(), response("user", "question")) });
      const failure = Object.assign(new Error("storage failed"), {
        code: "HISTORY_STAGING_FAILED",
      });
      if (kind === "scratch") {
        Object.assign(io, {
          createScratchStore: () => ({
            put: () => {
              throw failure;
            },
            dispose: () => undefined,
          }),
        });
      } else {
        Object.assign(io, {
          createMessages: () => ({
            length: 0,
            push: () => {
              throw failure;
            },
            dispose: () => undefined,
          }),
        });
      }
      await expect(collectSource("codex", context, file, io)).rejects.toBe(failure);
    },
  );

  it("never imports Codex analysis or reasoning message variants", async () => {
    const file = join(home, "selected", "session.jsonl");
    const io = memoryIo({
      [file]: lines(
        meta(),
        response("user", "question"),
        {
          ...response("assistant", "hidden response"),
          payload: { ...response("assistant", "hidden response").payload, phase: "analysis" },
        },
        {
          ...completed("AgentMessage", "reasoning", "hidden item"),
          payload: {
            type: "item_completed",
            item: {
              type: "AgentMessage",
              id: "reasoning",
              phase: "reasoning",
              content: [{ type: "text", text: "hidden item" }],
            },
          },
        },
        {
          ...event("agent_message", "hidden event"),
          payload: { type: "agent_message", message: "hidden event", phase: "analysis" },
        },
        response("assistant", "visible answer"),
      ),
    });
    const result = await collectSource("codex", context, file, io);
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual([
      "question",
      "visible answer",
    ]);
  });

  it("chooses the latest main Claude branch and warns about sibling tool results", async () => {
    const file = join(home, ".claude", "projects", "fixture", "session.jsonl");
    const io = memoryIo({
      [file]: lines(
        claude("user", "u1", null, "调查"),
        claude("assistant", "a1", "u1", [
          { type: "tool_use", name: "search", input: { query: "ignored" } },
        ]),
        claude("user", "r1", "a1", [{ type: "tool_result", content: "结果一" }]),
        claude("user", "r2", "a1", [{ type: "tool_result", content: "结果二" }]),
        claude("assistant", "a2", "r1", [{ type: "text", text: "结论" }]),
        claude("assistant", "side", "a1", "其他分支", { isSidechain: true }),
      ),
    });
    const result = await collectSource("claude_code", context, undefined, io);
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual([
      "调查",
      "[只读历史工具记录] search（参数或结果未导入）",
      "[只读历史工具记录] 工具结果\n结果一",
      "结论",
    ]);
    expect(result.sessions[0]?.messages.filter((message) => message.kind === "tool")).toHaveLength(
      2,
    );
    expect(result.sessions[0]?.warnings.some((warning) => warning.includes("并行工具结果"))).toBe(
      true,
    );
    expect(result.sessions[0]?.warnings.some((warning) => warning.includes("多个分支"))).toBe(true);
  });

  it("only imports explicitly selected Claude subagents and reports missing parents", async () => {
    const file = join(
      home,
      ".claude",
      "projects",
      "fixture",
      "root",
      "subagents",
      "agent-worker.jsonl",
    );
    const io = memoryIo({
      [file]: lines(
        claude("user", "u", "missing", "子任务", { isSidechain: true }),
        claude("assistant", "a", "u", "完成", { isSidechain: true }),
      ),
    });
    expect((await collectSource("claude_code", context, undefined, io)).sessions).toEqual([]);
    const result = await collectSource("claude_code", context, file, io);
    expect(result.sessions[0]?.sourceId).toBe("agent-worker");
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual(["子任务", "完成"]);
    expect(result.sessions[0]?.warnings.some((warning) => warning.includes("缺失的父记录"))).toBe(
      true,
    );
    expect(result.sessions[0]?.requiresReview).toBe(true);
    expect(result.sessions[0]?.warnings.some((warning) => warning.includes("子代理历史"))).toBe(
      true,
    );
  });

  it("excludes compact summaries and internal Claude prompts without losing a clear user query", async () => {
    const file = join(home, "selected", "session.jsonl");
    const io = memoryIo({
      [file]: lines(
        claude("user", "u1", null, "正常问题"),
        claude("user", "summary", "u1", "hidden compact summary", { isCompactSummary: true }),
        claude("user", "meta", "summary", "hidden meta", { isMeta: true }),
        claude("user", "internal", "meta", [
          { type: "text", text: "<system-" },
          { type: "text", text: "reminder>hidden instruction</system-reminder>" },
        ]),
        claude("user", "query", "internal", [
          { type: "text", text: "<system-reminder>hidden context</system-reminder>" },
          { type: "text", text: "<user_query>真正的问题</user_query>" },
        ]),
        claude(
          "user",
          "command",
          "query",
          "<local-command-caveat>hidden command</local-command-caveat>",
        ),
        claude("assistant", "a1", "command", "回答"),
      ),
    });
    const result = await collectSource("claude_code", context, file, io);
    const session = result.sessions[0];
    expect(session?.messages.map((message) => message.text)).toEqual([
      "正常问题",
      "真正的问题",
      "回答",
    ]);
    expect(session?.messages.every((message) => message.kind !== "note")).toBe(true);
    expect(session?.warnings.some((warning) => warning.includes("压缩摘要"))).toBe(true);
    expect(session?.warnings.some((warning) => warning.includes("内部"))).toBe(true);
    expect(session?.requiresReview).toBe(true);
  });

  it("reports omitted attachments, long content and encoded data while excluding hidden reasoning", async () => {
    const file = join(home, "selected", "session.jsonl");
    const io = memoryIo({
      [file]: lines(
        claude("user", "u", null, [
          { type: "text", text: "请检查" },
          { type: "image", source: { data: "private-image" } },
          { type: "text", text: `data:image/png;base64,${"Q".repeat(2048)}` },
        ]),
        claude("assistant", "a", "u", [
          { type: "thinking", thinking: "hidden-reasoning" },
          { type: "text", text: "中".repeat(40_001) },
          { type: "tool_result", content: "word ".repeat(1_000) },
        ]),
      ),
    });
    const result = await collectSource("claude_code", context, file, io);
    const session = result.sessions[0];
    const visible = session?.messages.map((message) => message.text).join("\n") ?? "";
    expect(visible).toContain("[附件未导入]");
    expect(visible).toContain("[附件数据已省略]");
    expect(visible).not.toContain("private-image");
    expect(visible).not.toContain("hidden-reasoning");
    expect(session?.warnings.some((warning) => warning.includes("附件未导入"))).toBe(true);
    expect(visible).toContain("中".repeat(40_001));
    expect(session?.warnings.some((warning) => warning.includes("长度限制"))).toBe(false);
    expect(session?.warnings.some((warning) => warning.includes("编码内容"))).toBe(true);
  });

  it("warns on unreadable files and unsupported or malformed records", async () => {
    const file = join(home, "selected", "session.jsonl");
    const io = memoryIo({ [file]: `${lines(meta(), response("user", "hello"))}\n{broken` });
    const result = await collectSource("codex", context, file, io);
    expect(result.sessions[0]?.warnings.some((warning) => warning.includes("无法解析"))).toBe(true);
    expect((await collectSource("codex", context, join(home, "missing.jsonl"), io)).status).toBe(
      "error",
    );
    expect((await collectSource("unknown", context, file, io)).status).toBe("unsupported");
  });

  it("reads more than the former 500-candidate cap", async () => {
    const dir = join(home, "bulk");
    const files = Object.fromEntries(
      Array.from({ length: 501 }, (_, index) => [
        join(dir, `rollout-${String(index).padStart(3, "0")}.jsonl`),
        lines(meta(`fixture-${index}`), response("user", `question ${index}`)),
      ]),
    );
    const io = memoryIo(files);
    const result = await collectSource("codex", context, dir, io);
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(501);
    expect(result.sessions.some((session) => session.sourceId === "fixture-500")).toBe(true);
    expect(result.sessions.some((session) => session.sourceId === "fixture-0")).toBe(true);
    expect(result.warnings.some((warning) => warning.includes("候选文件预算"))).toBe(false);
    expect(io.reads).toHaveLength(501);
  });

  it("keeps histories beyond the former 10,000 per-session and 30,000 source limits", async () => {
    const dir = join(home, "bulk");
    const single = join(home, "selected", "large.jsonl");
    const repeated = Array.from({ length: 10_001 }, (_, index) =>
      response("user", `message ${index}`),
    );
    const one = memoryIo({ [single]: lines(meta(), ...repeated) });
    const oneResult = await collectSource("codex", context, single, one);
    expect(oneResult.sessions[0]?.messages).toHaveLength(10_001);

    const body = repeated
      .slice(0, 10_000)
      .map((item) => JSON.stringify(item))
      .join("\n");
    const files = Object.fromEntries(
      Array.from({ length: 4 }, (_, index) => [
        join(dir, `rollout-${index}.jsonl`),
        `${JSON.stringify(meta(`bulk-${index}`))}\n${body}`,
      ]),
    );
    const result = await collectSource("codex", context, dir, memoryIo(files));
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(4);
    expect(result.sessions.reduce((sum, item) => sum + item.messages.length, 0)).toBe(40_000);
  });

  it("reads the complete source beyond the former 64 MiB output budget", async () => {
    const dir = join(home, "bulk");
    const longLine = JSON.stringify(response("user", "word ".repeat(800)));
    const body = Array.from({ length: 1_000 }, () => longLine).join("\n");
    const files = Object.fromEntries(
      Array.from({ length: 18 }, (_, index) => [
        join(dir, `rollout-${index}.jsonl`),
        `${JSON.stringify(meta(`large-${index}`))}\n${body}`,
      ]),
    );
    const result = await collectSource("codex", context, dir, memoryIo(files));
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(18);
    expect(result.warnings.some((warning) => warning.includes("预算"))).toBe(false);
  });
});
