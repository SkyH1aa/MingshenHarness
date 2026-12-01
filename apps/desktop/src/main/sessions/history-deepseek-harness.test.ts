import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ParsedHistorySession } from "../../shared/history-import";

const require = createRequire(import.meta.url);
const { collectSource } = require("../../../resources/history-import/deepseek_harness.cjs") as {
  collectSource: (
    source: string,
    context: { home: string; env: Record<string, string> },
    customPath: string | undefined,
    io: unknown,
  ) => Promise<{ sessions: ParsedHistorySession[]; status: string; warnings: string[] }>;
};
const { createSafeIo } = require("../../../resources/history-import/safe-io.cjs") as {
  createSafeIo: () => { readZstdText: (file: string) => Promise<string> };
};
const PREFIX = "mingshen-deepseek-history-test-";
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

function header(id: string, version = 4, cwd = join(directory, "shared-workspace")) {
  return {
    type: "session",
    version,
    id,
    createdAt: 1_760_000_000_000,
    cwd,
    isSeeded: false,
    delegationDepth: 0,
  };
}

function user(text: string, source = "user") {
  return {
    type: "user/message",
    surfaceOp: "append",
    data: { role: "user", source: { kind: source }, content: [{ type: "text", text }] },
  };
}

function assistant(text: string) {
  return {
    type: "assistant/message",
    surfaceOp: "append",
    data: {
      message: {
        role: "assistant",
        source: { kind: "model" },
        content: [
          { type: "reasoning", text: "hidden reasoning" },
          { type: "text", text },
        ],
      },
    },
  };
}

async function transcript(
  home: string,
  id: string,
  version: number,
  events: unknown[],
  compressed = false,
) {
  const file = join(
    home,
    "sessions",
    "project",
    id,
    `session.v${version}.jsonl${compressed ? ".zstd" : ""}`,
  );
  await mkdir(dirname(file), { recursive: true });
  const text = `${[header(id, version), ...events].map((item) => JSON.stringify(item)).join("\n")}\n`;
  await writeFile(file, compressed ? zstdCompressSync(Buffer.from(text)) : text);
  return file;
}

async function index(home: string, archivedIds: string[]) {
  const file = join(home, "storages", "workspace.json");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(
    file,
    JSON.stringify({
      unit: { name: "workspace", version: 2 },
      global: { initialized: true, workspaceIds: [], archivedSessionIds: archivedIds },
      tables: { workspaces: {} },
    }),
  );
  return file;
}

describe("DeepSeek Harness history reader", () => {
  it("propagates staging failures while parsing conversation events", async () => {
    const file = join(directory, "fixture", "session.v4.jsonl");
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
      readJsonLines: async (
        _file: string,
        onLine: (line: string, number: number, framing: { terminated: boolean }) => boolean,
      ) => {
        onLine(JSON.stringify(header("fixture")), 1, { terminated: true });
        onLine(JSON.stringify(user("synthetic")), 2, { terminated: true });
        return { skippedLines: 0, truncated: false };
      },
    };

    await expect(collectSource("deepseek_harness", context(), file, io)).rejects.toBe(failure);
    expect(disposed).toBe(true);
  });

  it.each([2, 3, 4])(
    "imports v%i event framing and preserves actual event timestamps",
    async (version) => {
      const home = join(directory, `v${version}`);
      const resultMessage =
        version === 4
          ? {
              role: "tool",
              source: { kind: "tool", callId: "call-1" },
              toolCallId: "call-1",
              content: [{ type: "text", text: "OK" }],
              isError: false,
              id: "tool-message",
            }
          : {
              role: "user",
              content: [
                {
                  type: "tool-result",
                  toolCallId: "call-1",
                  content: [{ type: "text", text: "OK" }],
                  isError: false,
                },
              ],
            };
      const events = [
        { ...user("run a command"), data: { ...user("run a command").data, id: "message-1" } },
        {
          type: "assistant/message",
          surfaceOp: "append",
          data: {
            turn: 1,
            step: 1,
            message: {
              role: "assistant",
              source: { kind: "model", provider: "deepseek-official", model: "deepseek-v4-flash" },
              id: "message-2",
              content: [
                { type: "reasoning", text: "private" },
                {
                  type: "tool-call",
                  id: "call-1",
                  name: "bash",
                  arguments: '{"command":"echo OK"}',
                },
              ],
            },
            stream: [],
          },
        },
        {
          type: "tool/call",
          data: {
            turn: 1,
            step: 1,
            callId: "call-1",
            name: "bash",
            arguments: '{"command":"echo OK"}',
          },
        },
        {
          type: "tool/result",
          surfaceOp: "append",
          data: { turn: 1, step: 1, message: resultMessage },
        },
        assistant("DONE"),
        { type: "session/title", data: { title: "Command example", source: { kind: "fallback" } } },
      ].map((event, seq) => ({ ...event, seq, time: 1_760_000_000_000 + seq * 1000 }));
      const file = await transcript(home, `version-${version}`, version, events);
      const result = await collectSource("deepseek_harness", context(), file, createSafeIo());
      const session = result.sessions[0];
      expect(session?.title).toBe("Command example");
      expect(session?.createdAt).toBe("2025-10-09T08:53:20.000Z");
      expect(session?.updatedAt).toBe("2025-10-09T08:53:25.000Z");
      expect(session?.messages.map(({ text, createdAt }) => [text, createdAt])).toEqual([
        ["run a command", "2025-10-09T08:53:20.000Z"],
        ['[历史工具调用：bash]\n{"command":"echo OK"}', "2025-10-09T08:53:22.000Z"],
        ["[历史工具结果]\nOK", "2025-10-09T08:53:23.000Z"],
        ["DONE", "2025-10-09T08:53:24.000Z"],
      ]);
      expect(JSON.stringify(result)).not.toContain("private");
    },
  );

  it("uses DSH_HOME, selects the newest generation and retains verified archive state", async () => {
    const home = join(directory, "selected-home");
    await transcript(home, "same", 2, [user("old generation")]);
    const latest = await transcript(home, "same", 4, [
      user("current user"),
      assistant("current reply"),
    ]);
    await transcript(home, "archive", 3, [user("archived message")]);
    const indexFile = await index(home, ["archive"]);
    const before = await Promise.all([readFile(latest), readFile(indexFile)]);

    const result = await collectSource(
      "deepseek_harness",
      context({ DSH_HOME: home }),
      undefined,
      createSafeIo(),
    );
    expect(result.status).toBe("found");
    expect(result.sessions).toHaveLength(2);
    const current = result.sessions.find((item) => item.messages[0]?.text === "current user");
    expect(current).toMatchObject({
      workspacePath: join(directory, "shared-workspace"),
      archived: false,
    });
    expect(current?.messages.map((message) => message.text)).toEqual([
      "current user",
      "current reply",
    ]);
    expect(
      result.sessions.find((item) => item.messages[0]?.text === "archived message")?.archived,
    ).toBe(true);
    expect(JSON.stringify(result)).not.toContain("old generation");
    expect(await Promise.all([readFile(latest), readFile(indexFile)])).toEqual(before);
  });

  it("imports only visible messages and static tool history, and skips replacement copies", async () => {
    const home = join(directory, "chosen");
    const file = await transcript(home, "one", 4, [
      user("visible"),
      user("runtime secret", "runtime-context"),
      user("plugin secret", "plugin"),
      {
        type: "system/message",
        surfaceOp: "append",
        data: { message: { role: "system", content: [{ type: "text", text: "system secret" }] } },
      },
      { ...user("replacement copy"), surfaceOp: { op: "replace", startSeq: 1, endSeq: 2 } },
      assistant("answer"),
      { type: "tool/call", data: { name: "read", arguments: '{"path":"file.txt"}' } },
      {
        type: "tool/result",
        surfaceOp: "append",
        data: { message: { role: "tool", content: [{ type: "text", text: "read result" }] } },
      },
      { type: "session/title", data: { title: "会话标题" } },
    ]);
    const result = await collectSource("deepseek_harness", context(), file, createSafeIo());
    const session = result.sessions[0];
    expect(session?.title).toBe("会话标题");
    expect(session?.messages.map((item) => item.text)).toEqual([
      "visible",
      "answer",
      '[历史工具调用：read]\n{"path":"file.txt"}',
      "[历史工具结果]\nread result",
    ]);
    expect(session?.messages.slice(-2).every((item) => item.kind === "tool")).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(
      /runtime secret|plugin secret|system secret|hidden reasoning|replacement copy/,
    );
    expect(session?.warnings.join(" ")).toContain("不会重新执行");
    expect(result.warnings.join(" ")).toContain("无法验证归档");
  });

  it("supports compressed histories and legacy tool-result blocks", async () => {
    const home = join(directory, "compressed");
    const file = await transcript(
      home,
      "old",
      2,
      [
        user("question"),
        {
          type: "tool/result",
          surfaceOp: "append",
          data: {
            message: {
              role: "user",
              content: [
                { type: "tool-result", content: [{ type: "text", text: "legacy result" }] },
              ],
            },
          },
        },
      ],
      true,
    );
    const result = await collectSource("deepseek_harness", context(), file, createSafeIo());
    expect(result.sessions[0]?.messages.map((item) => item.text)).toEqual([
      "question",
      "[历史工具结果]\nlegacy result",
    ]);
  });

  it("reads every appended zstd frame and preserves later DeepSeek messages", async () => {
    const home = join(directory, "appended");
    const file = join(home, "sessions", "project", "frames", "session.v4.jsonl.zstd");
    await mkdir(dirname(file), { recursive: true });
    const frames = [
      header("frames"),
      user("first frame message"),
      assistant("later frame reply"),
    ].map((event) => zstdCompressSync(Buffer.from(`${JSON.stringify(event)}\n`)));
    await writeFile(file, Buffer.concat(frames));
    const result = await collectSource("deepseek_harness", context(), file, createSafeIo());
    expect(result.status).toBe("found");
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual([
      "first frame message",
      "later frame reply",
    ]);
  });

  it("rejects truncated or invalid trailing frames and enforces one output limit across frames", async () => {
    const file = join(directory, "history.zst");
    const first = zstdCompressSync(Buffer.from("first"));
    const second = zstdCompressSync(Buffer.from("second"));
    await writeFile(file, Buffer.concat([first, second]));
    expect(await createSafeIo().readZstdText(file)).toBe("firstsecond");
    await writeFile(file, Buffer.concat([first, second.subarray(0, second.length - 1)]));
    await expect(createSafeIo().readZstdText(file)).rejects.toThrow();
    await writeFile(file, Buffer.concat([first, Buffer.from("junk")]));
    await expect(createSafeIo().readZstdText(file)).rejects.toThrow();
    await writeFile(
      file,
      Buffer.concat([
        zstdCompressSync(Buffer.alloc(16 * 1024 * 1024, 65)),
        zstdCompressSync(Buffer.alloc(16 * 1024 * 1024 + 1, 66)),
      ]),
    );
    await expect(createSafeIo().readZstdText(file)).rejects.toThrow();
  });

  it("decodes text split across frames and bounds skippable frames", async () => {
    const file = join(directory, "split.zst");
    const text = Buffer.from("你好", "utf8");
    const skippable = Buffer.alloc(8);
    skippable.writeUInt32LE(0x184d2a50);
    await writeFile(
      file,
      Buffer.concat([
        zstdCompressSync(text.subarray(0, 2)),
        skippable,
        zstdCompressSync(text.subarray(2)),
      ]),
    );
    expect(await createSafeIo().readZstdText(file)).toBe("你好");
    await writeFile(file, Buffer.concat(Array.from({ length: 20_001 }, () => skippable)));
    await expect(createSafeIo().readZstdText(file)).rejects.toThrow();
  });

  it("refuses stale JSONL when a SQLite backend or unsafe archive index is present", async () => {
    const home = join(directory, "sqlite");
    await transcript(home, "one", 4, [user("old")]);
    await mkdir(join(home, "sessions", ".segments"), { recursive: true });
    await writeFile(join(home, "sessions", ".segments", "sessions.sqlite"), "fixture");
    const sqlite = await collectSource("deepseek_harness", context(), home, createSafeIo());
    expect(sqlite.status).toBe("unsupported");
    expect(sqlite.sessions).toHaveLength(0);
    expect(sqlite.warnings.join(" ")).toContain("旧快照");

    const badHome = join(directory, "bad-index");
    await transcript(badHome, "one", 4, [user("secret")]);
    const file = await index(badHome, []);
    await writeFile(file, "{bad json");
    const invalid = await collectSource("deepseek_harness", context(), badHome, createSafeIo());
    expect(invalid.status).toBe("error");
    expect(invalid.sessions).toHaveLength(0);
  });

  it("does not fall back to an older generation or guess a conflicting encoding", async () => {
    const home = join(directory, "mixed");
    await transcript(home, "mixed", 2, [user("old")]);
    await transcript(home, "mixed", 4, [user("compressed")], true);
    await transcript(home, "unsupported", 4, [user("also old")]);
    const newer = join(home, "sessions", "project", "unsupported", "session.v5.jsonl");
    await writeFile(newer, `${JSON.stringify(header("unsupported", 5))}\n`);
    const result = await collectSource("deepseek_harness", context(), home, createSafeIo());
    expect(result.sessions).toHaveLength(0);
    expect(result.warnings.join(" ")).toContain("压缩和未压缩");
    expect(result.warnings.join(" ")).toContain("版本不受支持");
  });

  it("handles a torn tail, hides automatically discovered subagents and warns for direct selections", async () => {
    const home = join(directory, "tail");
    const file = await transcript(home, "tail", 4, [user("complete")]);
    await writeFile(file, `${await readFile(file, "utf8")}{"type":`, "utf8");
    const sub = await transcript(home, "child", 4, [user("child message")]);
    const child = (await readFile(sub, "utf8")).split("\n");
    child[0] = JSON.stringify({ ...header("child"), delegationDepth: 1 });
    await writeFile(sub, child.join("\n"));
    const result = await collectSource("deepseek_harness", context(), home, createSafeIo());
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.messages[0]?.text).toBe("complete");
    expect(result.sessions[0]?.warnings.join(" ")).toContain("末尾不完整");
    const direct = await collectSource("deepseek_harness", context(), sub, createSafeIo());
    expect(direct.sessions[0]?.warnings.join(" ")).toContain("子 Agent");
  });

  it("stages more than 500 sessions without retaining their bodies in the result", async () => {
    const files = Array.from({ length: 501 }, (_, index) =>
      join(directory, "sessions", "project", `s${index}`, "session.v4.jsonl"),
    );
    let staged = 0;
    const io = {
      statPath: async () => "directory",
      exists: async () => false,
      listFiles: async () => files,
      readJsonLines: async (
        file: string,
        onLine: (line: string, number: number, framing: { terminated: boolean }) => boolean,
      ) => {
        onLine(JSON.stringify(header(basename(dirname(file)))), 1, { terminated: true });
        onLine(JSON.stringify(user("synthetic")), 2, { terminated: true });
        return { skippedLines: 0, truncated: false };
      },
      stageSession: (session: ParsedHistorySession) => {
        expect(session.messages[0]?.text).toBe("synthetic");
        staged++;
      },
    };
    const result = await collectSource(
      "deepseek_harness",
      context(),
      join(directory, "sessions"),
      io,
    );
    expect(result.status).toBe("found");
    expect(result.sessions).toEqual([]);
    expect(staged).toBe(501);
  });

  it("reads a transcript with more than 200000 empty lines", async () => {
    const home = join(directory, "many-lines");
    const file = await transcript(home, "empty-lines", 4, [user("visible")]);
    await writeFile(file, `${await readFile(file, "utf8")}${"\n".repeat(200_000)}`);
    const result = await collectSource("deepseek_harness", context(), file, createSafeIo());
    expect(result.sessions[0]?.messages[0]?.text).toBe("visible");
  });
});
