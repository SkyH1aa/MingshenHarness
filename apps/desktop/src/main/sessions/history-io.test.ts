import {
  link,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

interface SafeIo {
  usage(): {
    bytesRead: number;
    entriesRead: number;
    copiedBytes: number;
    byteLimitReached: boolean;
    entryLimitReached: boolean;
    lineLimitReached: boolean;
  };
  exists(path: string): Promise<boolean>;
  statPath(path: string): Promise<"file" | "directory" | null>;
  fileInfo(path: string): Promise<{ size: number; mtimeMs: number } | null>;
  limits(): {
    sessions: number;
    messages: number;
    outputBytes: number;
    readBytes: number;
    entries: number;
  };
  remaining(): { readBytes: number; entries: number };
  verifySnapshots(): void;
  readText(path: string): Promise<string>;
  readJsonLines(
    path: string,
    onLine: (line: string, lineNumber: number, meta: { terminated: boolean }) => unknown,
    options?: { maxBytes?: number; maxLineBytes?: number; maxLines?: number },
  ): Promise<{ bytesRead: number; linesRead: number; skippedLines: number; truncated: boolean }>;
  readZstdLines(
    path: string,
    onLine: (line: string, lineNumber: number, meta: { terminated: boolean }) => unknown,
    options?: { maxBytes?: number; maxLineBytes?: number; maxLines?: number },
  ): Promise<{ bytesRead: number; linesRead: number; skippedLines: number; truncated: boolean }>;
  readZstdText(path: string, options?: { maxBytes?: number }): Promise<string>;
  listFiles(
    path: string,
    options?: {
      depth?: number;
      names?: string[];
      extensions?: string[];
      order?: "asc" | "desc";
      onSkipped?: (reason: string, path: string) => void;
    },
  ): Promise<string[]>;
  readDatabase<T>(path: string, callback: (database: DatabaseSync) => T | Promise<T>): Promise<T>;
  readDatabaseSnapshot<T>(
    path: string,
    callback: (database: DatabaseSync) => T | Promise<T>,
  ): Promise<T>;
}

const require = createRequire(import.meta.url);
const { createSafeIo, validPath } = require("../../../resources/history-import/safe-io.cjs") as {
  createSafeIo: (options?: {
    readLimit?: number;
    entryLimit?: number;
    sourceLineLimit?: number;
    sessions?: number;
    messages?: number;
    outputBytes?: number;
    snapshotRoot?: string;
    snapshotBudget?: { remainingBytes: number; remainingCopyBytes?: number };
    snapshotLimit?: number;
    onProgress?: (progress: {
      stage: "discover" | "copy" | "parse";
      bytesRead: number;
      entriesRead: number;
      copiedBytes: number;
    }) => void;
  }) => SafeIo;
  validPath: (path: unknown) => boolean;
};

const PREFIX = "mingshen-history-io-test-";
const MIB = 1024 * 1024;
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), PREFIX));
});

afterEach(async () => {
  const root = resolve(tmpdir());
  const scope = relative(root, directory);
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

function createDatabase(file: string): void {
  const database = new DatabaseSync(file);
  try {
    database.exec(
      "CREATE TABLE messages (text TEXT NOT NULL); INSERT INTO messages VALUES ('fixture message');",
    );
  } finally {
    database.close();
  }
}

describe("history import safe IO", () => {
  it("reads a closed database read-only without changing files or creating sidecars", async () => {
    const file = join(directory, "history.sqlite");
    createDatabase(file);
    const before = await readFile(file);
    const names = await readdir(directory);
    const io = createSafeIo();
    const result = await io.readDatabase(file, (database) => {
      expect(() => database.exec("INSERT INTO messages VALUES ('not writable')")).toThrow();
      return database.prepare("SELECT text FROM messages").all();
    });
    expect(result).toEqual([{ text: "fixture message" }]);
    expect(await readFile(file)).toEqual(before);
    expect(await readdir(directory)).toEqual(names);
  });

  it("snapshots a stable active WAL without changing the source database or its sidecars", async () => {
    const file = join(directory, "snapshot-wal.sqlite");
    const snapshotRoot = join(directory, "snapshots");
    await mkdir(snapshotRoot);
    const database = new DatabaseSync(file);
    try {
      database.exec(
        "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE sample (text TEXT); INSERT INTO sample VALUES ('committed in WAL');",
      );
      const beforeMain = await readFile(file);
      const beforeWal = await readFile(`${file}-wal`);
      const beforeShm = await readFile(`${file}-shm`);
      expect(beforeWal.byteLength).toBeGreaterThan(0);
      const io = createSafeIo({ snapshotRoot });
      await expect(
        io.readDatabaseSnapshot(file, (snapshot) => {
          expect(() => snapshot.exec("INSERT INTO sample VALUES ('not writable')")).toThrow();
          return snapshot.prepare("SELECT text FROM sample").all();
        }),
      ).resolves.toEqual([{ text: "committed in WAL" }]);
      io.verifySnapshots();
      expect(await readFile(file)).toEqual(beforeMain);
      expect(await readFile(`${file}-wal`)).toEqual(beforeWal);
      expect(await readFile(`${file}-shm`)).toEqual(beforeShm);
      expect(await readdir(snapshotRoot)).toEqual([]);
    } finally {
      database.close();
    }
  });

  it("discovers an oversized database and meters snapshot query results instead of its disk size", async () => {
    const file = join(directory, "large.sqlite");
    const snapshotRoot = join(directory, "snapshots");
    await mkdir(snapshotRoot);
    createDatabase(file);
    const handle = await open(file, "r+");
    try {
      await handle.truncate(128 * MIB + 1);
    } finally {
      await handle.close();
    }
    const io = createSafeIo({ readLimit: 100, snapshotRoot });
    expect(await io.exists(file)).toBe(true);
    expect(await io.statPath(file)).toBe("file");
    expect((await io.fileInfo(file))?.size).toBe(128 * MIB + 1);
    expect(await io.listFiles(directory, { extensions: [".sqlite"] })).toEqual([file]);
    expect(io.usage().bytesRead).toBe(0);
    const row = { text: "fixture message" };
    await expect(
      io.readDatabaseSnapshot(file, (snapshot) =>
        snapshot.prepare("SELECT text FROM messages").get(),
      ),
    ).resolves.toEqual(row);
    expect(io.usage().bytesRead).toBe(Buffer.byteLength(JSON.stringify(row), "utf8"));
    expect(await readdir(snapshotRoot)).toEqual([]);
  });

  it("charges every snapshot result row and rejects query output exceeding the read budget", async () => {
    const file = join(directory, "metered.sqlite");
    const snapshotRoot = join(directory, "snapshots");
    await mkdir(snapshotRoot);
    createDatabase(file);
    const row = { text: "fixture message" };
    const rowBytes = Buffer.byteLength(JSON.stringify(row), "utf8");
    const io = createSafeIo({ readLimit: rowBytes, snapshotRoot });
    await expect(
      io.readDatabaseSnapshot(file, (snapshot) => {
        expect(snapshot.prepare("SELECT text FROM messages").get()).toEqual(row);
        return snapshot.prepare("SELECT text FROM messages").all();
      }),
    ).rejects.toMatchObject({ code: "HISTORY_READ_BUDGET" });
    expect(io.usage()).toMatchObject({ bytesRead: rowBytes, byteLimitReached: true });
    expect(await readdir(snapshotRoot)).toEqual([]);
  });

  it("rejects insufficient snapshot budget and a live rollback journal before invoking the query", async () => {
    const file = join(directory, "budgeted.sqlite");
    const snapshotRoot = join(directory, "snapshots");
    await mkdir(snapshotRoot);
    createDatabase(file);
    const before = await readFile(file);
    let invoked = false;
    await expect(
      createSafeIo({
        snapshotRoot,
        snapshotBudget: { remainingBytes: before.byteLength - 1 },
      }).readDatabaseSnapshot(file, () => {
        invoked = true;
      }),
    ).rejects.toMatchObject({ code: "HISTORY_SNAPSHOT_BUDGET" });
    expect(invoked).toBe(false);
    expect(await readdir(snapshotRoot)).toEqual([]);
    await writeFile(`${file}-journal`, "synthetic journal");
    await expect(
      createSafeIo({ snapshotRoot }).readDatabaseSnapshot(file, () => {
        invoked = true;
      }),
    ).rejects.toMatchObject({ code: "HISTORY_DATABASE_JOURNAL" });
    expect(invoked).toBe(false);
    expect(await readFile(file)).toEqual(before);
    expect(await readFile(`${file}-journal`, "utf8")).toBe("synthetic journal");
    expect(await readdir(snapshotRoot)).toEqual([]);
  });

  it("rejects source changes during a snapshot or between related snapshots", async () => {
    const first = join(directory, "first.sqlite");
    const second = join(directory, "second.sqlite");
    const snapshotRoot = join(directory, "snapshots");
    await mkdir(snapshotRoot);
    createDatabase(first);
    createDatabase(second);
    const changedDuring = createSafeIo({ snapshotRoot });
    await expect(
      changedDuring.readDatabaseSnapshot(first, async (snapshot) => {
        snapshot.prepare("SELECT text FROM messages").get();
        await writeFile(`${first}-wal`, "new sidecar");
      }),
    ).rejects.toMatchObject({ code: "HISTORY_SOURCE_CHANGED" });
    expect(await readdir(snapshotRoot)).toEqual([]);

    const io = createSafeIo({ snapshotRoot });
    await io.readDatabaseSnapshot(second, (snapshot) =>
      snapshot.prepare("SELECT text FROM messages").get(),
    );
    await writeFile(`${second}-wal`, "new sidecar");
    try {
      io.verifySnapshots();
      throw new Error("Expected source-change detection");
    } catch (error) {
      expect(error).toMatchObject({ code: "HISTORY_SOURCE_CHANGED" });
    }
    await expect(io.readDatabaseSnapshot(first, () => 1)).rejects.toMatchObject({
      code: "HISTORY_SOURCE_CHANGED",
    });
    expect(await readdir(snapshotRoot)).toEqual([]);
  });

  it("cleans up a snapshot when its callback throws", async () => {
    const file = join(directory, "callback.sqlite");
    const snapshotRoot = join(directory, "snapshots");
    await mkdir(snapshotRoot);
    createDatabase(file);
    const before = await readFile(file);
    await expect(
      createSafeIo({ snapshotRoot }).readDatabaseSnapshot(file, () => {
        throw new Error("synthetic callback failure");
      }),
    ).rejects.toThrow("synthetic callback failure");
    expect(await readFile(file)).toEqual(before);
    expect(await readdir(snapshotRoot)).toEqual([]);
  });

  it("returns released disk space to later snapshots while retaining a cumulative copy limit", async () => {
    const file = join(directory, "reusable.sqlite");
    const snapshotRoot = join(directory, "snapshots");
    await mkdir(snapshotRoot);
    createDatabase(file);
    const size = (await readFile(file)).byteLength;
    const snapshotBudget = { remainingBytes: size, remainingCopyBytes: size * 2 };
    const io = createSafeIo({ snapshotRoot, snapshotBudget });
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(
        io.readDatabaseSnapshot(file, (snapshot) =>
          snapshot.prepare("SELECT text FROM messages").get(),
        ),
      ).resolves.toEqual({ text: "fixture message" });
      expect(snapshotBudget.remainingBytes).toBe(size);
      expect(snapshotBudget.remainingCopyBytes).toBe(size * (1 - attempt));
      expect(await readdir(snapshotRoot)).toEqual([]);
    }
    await expect(io.readDatabaseSnapshot(file, () => 1)).rejects.toMatchObject({
      code: "HISTORY_SNAPSHOT_COPY_BUDGET",
    });
    expect(snapshotBudget.remainingBytes).toBe(size);
    expect(await readdir(snapshotRoot)).toEqual([]);
    expect(() => createSafeIo({ snapshotBudget: { remainingBytes: Number.NaN } })).toThrow();
    expect(() =>
      createSafeIo({ snapshotBudget: { remainingBytes: size, remainingCopyBytes: -1 } }),
    ).toThrow();
  });

  it("bounds snapshot attempts, including failures, and rejects invalid snapshot limits", async () => {
    const file = join(directory, "snapshot-count.sqlite");
    const snapshotRoot = join(directory, "snapshots");
    await mkdir(snapshotRoot);
    createDatabase(file);
    const io = createSafeIo({ snapshotRoot, snapshotLimit: 1 });
    await expect(
      io.readDatabaseSnapshot(file, () => {
        throw new Error("synthetic query error");
      }),
    ).rejects.toThrow("synthetic query error");
    await expect(io.readDatabaseSnapshot(file, () => 1)).rejects.toMatchObject({
      code: "HISTORY_SNAPSHOT_COUNT",
    });
    expect(await readdir(snapshotRoot)).toEqual([]);
    const zero = createSafeIo({ snapshotRoot, snapshotLimit: 0 });
    await expect(zero.readDatabaseSnapshot(file, () => 1)).rejects.toMatchObject({
      code: "HISTORY_SNAPSHOT_COUNT",
    });
    expect(() => createSafeIo({ snapshotLimit: 65 })).toThrow();
    expect(() => createSafeIo({ snapshotLimit: -1 })).toThrow();
  });

  it("refuses an active WAL without altering the source or its sidecars", async () => {
    const file = join(directory, "active.sqlite");
    const database = new DatabaseSync(file);
    try {
      database.exec(
        "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE sample (text TEXT); INSERT INTO sample VALUES ('fixture');",
      );
      const beforeMain = await readFile(file);
      const beforeWal = await readFile(`${file}-wal`);
      const beforeFiles = (await readdir(directory)).sort();
      expect(beforeWal.byteLength).toBeGreaterThan(0);
      await expect(createSafeIo().readDatabase(file, () => 1)).rejects.toThrow();
      expect(await readFile(file)).toEqual(beforeMain);
      expect(await readFile(`${file}-wal`)).toEqual(beforeWal);
      expect((await readdir(directory)).sort()).toEqual(beforeFiles);
    } finally {
      database.close();
    }
    const checkpointed = await readFile(file);
    const files = (await readdir(directory)).sort();
    await expect(
      createSafeIo().readDatabase(file, (db) => db.prepare("SELECT text FROM sample").all()),
    ).resolves.toEqual([{ text: "fixture" }]);
    expect(await readFile(file)).toEqual(checkpointed);
    expect((await readdir(directory)).sort()).toEqual(files);
  });

  it("refuses a nonempty rollback journal without opening the database", async () => {
    const file = join(directory, "journal.sqlite");
    createDatabase(file);
    await writeFile(`${file}-journal`, "synthetic journal");
    const before = await readFile(file);
    let invoked = false;
    await expect(
      createSafeIo().readDatabase(file, () => {
        invoked = true;
      }),
    ).rejects.toThrow();
    expect(invoked).toBe(false);
    expect(await readFile(file)).toEqual(before);
    expect(await readFile(`${file}-journal`, "utf8")).toBe("synthetic journal");
  });

  it("rejects a sidecar created or changed while reading", async () => {
    const file = join(directory, "changing.sqlite");
    createDatabase(file);
    const before = await readFile(file);
    await expect(
      createSafeIo().readDatabase(file, async (database) => {
        database.prepare("SELECT text FROM messages").all();
        await writeFile(`${file}-wal`, "synthetic change");
      }),
    ).rejects.toThrow();
    expect(await readFile(file)).toEqual(before);
    expect(await readFile(`${file}-wal`, "utf8")).toBe("synthetic change");
  });

  it("rejects a database that changes while reading", async () => {
    const file = join(directory, "changed.sqlite");
    createDatabase(file);
    await expect(
      createSafeIo().readDatabase(file, async (database) => {
        database.prepare("SELECT text FROM messages").all();
        const handle = await open(file, "a");
        try {
          await handle.write("x");
        } finally {
          await handle.close();
        }
      }),
    ).rejects.toThrow();
  });

  it("rejects hard-linked source files", async () => {
    const file = join(directory, "original.txt");
    const alias = join(directory, "alias.txt");
    await writeFile(file, "fixture");
    await link(file, alias);
    const io = createSafeIo();
    await expect(io.readText(file)).rejects.toThrow();
    await expect(io.readText(alias)).rejects.toThrow();
    expect(await readFile(file, "utf8")).toBe("fixture");
  });

  it("isolates an unsafe candidate only when partial enumeration is explicitly requested", async () => {
    const good = join(directory, "good.jsonl");
    const bad = join(directory, "bad.jsonl");
    const alias = join(directory, "hardlink.jsonl");
    await writeFile(good, "good");
    await writeFile(bad, "bad");
    await link(bad, alias);
    await expect(createSafeIo().listFiles(directory, { extensions: [".jsonl"] })).rejects.toThrow();
    const skipped: string[] = [];
    const io = createSafeIo();
    expect(
      await io.listFiles(directory, {
        extensions: [".jsonl"],
        onSkipped: (reason) => skipped.push(reason),
      }),
    ).toEqual([good]);
    expect(skipped).toEqual(["unsafe", "unsafe"]);
    await expect(io.readText(bad)).rejects.toThrow();
    await expect(io.statPath(alias)).rejects.toThrow();
    expect(await io.readText(good)).toBe("good");
  });

  it("keeps independent read allowances and never charges an over-budget request", async () => {
    const file = join(directory, "small.txt");
    await writeFile(file, "abc");
    const first = createSafeIo({ readLimit: 4, entryLimit: 10 });
    const second = createSafeIo({ readLimit: 4, entryLimit: 10 });
    expect(await first.readText(file)).toBe("abc");
    await expect(first.readText(file)).rejects.toThrow("read budget");
    expect(first.usage()).toMatchObject({ bytesRead: 3, byteLimitReached: true });
    expect(await second.readText(file)).toBe("abc");
    expect(second.usage()).toMatchObject({ bytesRead: 3, byteLimitReached: false });
    expect(() => createSafeIo({ readLimit: 10 * 1024 * MIB + 1 })).toThrow();
    expect(() => createSafeIo({ entryLimit: 1_000_001 })).toThrow();
  });

  it("returns a bounded partial directory scan only with an explicit skip callback", async () => {
    await Promise.all(
      ["one.txt", "two.txt", "three.txt"].map((name) => writeFile(join(directory, name), "")),
    );
    await expect(createSafeIo({ entryLimit: 2 }).listFiles(directory)).rejects.toThrow(
      "entry budget",
    );
    const skipped: string[] = [];
    const io = createSafeIo({ entryLimit: 2 });
    const files = await io.listFiles(directory, { onSkipped: (reason) => skipped.push(reason) });
    expect(files).toHaveLength(2);
    expect(skipped).toContain("entry_budget");
    expect(io.usage()).toMatchObject({ entriesRead: 2, entryLimitReached: true });
  });

  it.skipIf(process.platform === "win32" && process.env.MINGSHEN_TEST_JUNCTIONS !== "1")(
    "rejects paths through an ancestor directory link",
    async (context) => {
      const real = join(directory, "actual");
      const linked = join(directory, "linked");
      await mkdir(real);
      await writeFile(join(real, "history.txt"), "fixture");
      try {
        await symlink(real, linked, process.platform === "win32" ? "junction" : "dir");
      } catch (error) {
        if (
          process.platform === "win32" &&
          ["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")
        ) {
          context.skip("This Windows environment does not permit creation of a junction.");
          return;
        }
        throw error;
      }
      const io = createSafeIo();
      await expect(io.readText(join(linked, "history.txt"))).rejects.toThrow();
      await expect(io.statPath(linked)).rejects.toThrow();
      await expect(io.listFiles(directory, { depth: 2 })).rejects.toThrow();
      expect(await readFile(join(real, "history.txt"), "utf8")).toBe("fixture");
    },
  );

  it("bounds each file and rejects invalid UTF-8", async () => {
    const oversized = join(directory, "oversized.txt");
    const handle = await open(oversized, "w");
    try {
      await handle.truncate(32 * MIB + 1);
    } finally {
      await handle.close();
    }
    await expect(createSafeIo().readText(oversized)).rejects.toThrow();
    const databaseHandle = await open(oversized, "r+");
    try {
      await databaseHandle.truncate(128 * MIB + 1);
    } finally {
      await databaseHandle.close();
    }
    await expect(createSafeIo().readDatabase(oversized, () => 1)).rejects.toThrow();
    const malformed = join(directory, "invalid.txt");
    await writeFile(malformed, Buffer.from([0xff, 0xfe]));
    await expect(createSafeIo().readText(malformed)).rejects.toThrow();
  });

  it("discovers and streams a text history larger than the whole-file limit", async () => {
    const file = join(directory, "large.jsonl");
    const firstLine = `${JSON.stringify({ type: "message", text: "synthetic" })}\n`;
    const handle = await open(file, "w");
    try {
      await handle.write(firstLine);
      await handle.truncate(32 * MIB + 1);
    } finally {
      await handle.close();
    }
    const io = createSafeIo({ readLimit: 64 });
    expect(await io.exists(file)).toBe(true);
    expect(await io.statPath(file)).toBe("file");
    expect((await io.fileInfo(file))?.size).toBe(32 * MIB + 1);
    await expect(io.readText(file)).rejects.toThrow();
    const lines: string[] = [];
    const result = await io.readJsonLines(
      file,
      (line) => {
        lines.push(line);
      },
      { maxBytes: firstLine.length },
    );
    expect(lines).toEqual([firstLine.trimEnd()]);
    expect(result).toMatchObject({
      bytesRead: firstLine.length,
      linesRead: 1,
      skippedLines: 0,
      truncated: true,
    });
    expect(io.usage().bytesRead).toBe(firstLine.length);
    expect(io.usage().byteLimitReached).toBe(false);
  });

  it("reads beyond 32 MiB and 100,000 lines without retaining the whole JSONL file", async () => {
    const file = join(directory, "large-stream.jsonl");
    const line = "x".repeat(320);
    const block = Buffer.from(`${line}\n`.repeat(1_000));
    const handle = await open(file, "w");
    try {
      for (let index = 0; index < 110; index++) await handle.write(block);
    } finally {
      await handle.close();
    }
    let count = 0;
    let last = "";
    const result = await createSafeIo().readJsonLines(file, (value, _line, meta) => {
      count++;
      last = value;
      expect(meta.terminated).toBe(true);
    });
    expect(result.bytesRead).toBeGreaterThan(32 * MIB);
    expect(result).toMatchObject({ linesRead: 110_000, skippedLines: 0, truncated: false });
    expect(count).toBe(110_000);
    expect(last).toBe(line);
  });

  it("marks a final unterminated plain line for formats with torn-write detection", async () => {
    const file = join(directory, "termination.jsonl");
    await writeFile(file, "first\nlast", "utf8");
    const lines: Array<[string, boolean]> = [];
    await createSafeIo().readJsonLines(file, (line, _number, meta) => {
      lines.push([line, meta.terminated]);
    });
    expect(lines).toEqual([
      ["first", true],
      ["last", false],
    ]);
  });

  it("decodes UTF-8 split across chunks, CRLF, an empty line, and a final line without newline", async () => {
    const file = join(directory, "split.jsonl");
    const first = `${"a".repeat(65_535)}汉`;
    const source = `${first}\r\n\n尾行`;
    await writeFile(file, source, "utf8");
    const lines: Array<[number, string]> = [];
    const io = createSafeIo();
    const result = await io.readJsonLines(file, async (line, number) => {
      lines.push([number, line]);
    });
    expect(lines).toEqual([
      [1, first],
      [2, ""],
      [3, "尾行"],
    ]);
    expect(result).toEqual({
      bytesRead: Buffer.byteLength(source),
      linesRead: 3,
      skippedLines: 0,
      truncated: false,
    });
    expect(io.usage().bytesRead).toBe(Buffer.byteLength(source));
  });

  it("skips a whole oversized line across chunks and resumes with later valid lines", async () => {
    const file = join(directory, "oversized-line.jsonl");
    const oversize = Buffer.alloc(128 * 1024, 65);
    oversize[65_536] = 0xff;
    await writeFile(
      file,
      Buffer.concat([Buffer.from("first\n"), oversize, Buffer.from("\nlast\n")]),
    );
    const lines: string[] = [];
    const result = await createSafeIo().readJsonLines(
      file,
      (line) => {
        lines.push(line);
      },
      { maxLineBytes: 64 * 1024 },
    );
    expect(lines).toEqual(["first", "last"]);
    expect(result).toMatchObject({ linesRead: 3, skippedLines: 1, truncated: false });
  });

  it("does not deliver a partially read line and distinguishes read quota from per-call limits", async () => {
    const file = join(directory, "truncated.jsonl");
    await writeFile(file, "one\ntwo\nthree\n", "utf8");
    const lines: string[] = [];
    const quota = createSafeIo({ readLimit: 6 });
    const result = await quota.readJsonLines(file, (line) => {
      lines.push(line);
    });
    expect(lines).toEqual(["one"]);
    expect(result).toEqual({ bytesRead: 6, linesRead: 1, skippedLines: 0, truncated: true });
    expect(quota.usage()).toMatchObject({ bytesRead: 6, byteLimitReached: true });
    const limited = createSafeIo({ readLimit: 100 });
    await limited.readJsonLines(file, () => {}, { maxBytes: 6 });
    expect(limited.usage()).toMatchObject({ bytesRead: 6, byteLimitReached: false });
  });

  it("bounds empty and non-message lines and keeps each complete line delivered before the limit", async () => {
    const file = join(directory, "many-nonmessages.jsonl");
    await writeFile(
      file,
      `\n${JSON.stringify({ type: "session-meta" })}\n\n${JSON.stringify({ type: "message" })}\n`,
      "utf8",
    );
    const lines: string[] = [];
    const io = createSafeIo();
    const result = await io.readJsonLines(
      file,
      (line) => {
        lines.push(line);
      },
      { maxLines: 3 },
    );
    expect(lines).toEqual(["", JSON.stringify({ type: "session-meta" }), ""]);
    expect(result).toMatchObject({ linesRead: 3, skippedLines: 0, truncated: true });
    expect(io.usage().lineLimitReached).toBe(true);
  });

  it("honors an explicit per-file line limit even when all lines are empty", async () => {
    const file = join(directory, "empty-lines.jsonl");
    await writeFile(file, "\n".repeat(100_001), "utf8");
    const io = createSafeIo();
    let calls = 0;
    const result = await io.readJsonLines(
      file,
      () => {
        calls++;
      },
      { maxLines: 100_000 },
    );
    expect(calls).toBe(100_000);
    expect(result).toMatchObject({ linesRead: 100_000, truncated: true });
    expect(io.usage().lineLimitReached).toBe(true);
  });

  it("bounds the cumulative line count across files even when none contain messages", async () => {
    const file = join(directory, "many-empty-lines.jsonl");
    await writeFile(file, "\n".repeat(500_001), "utf8");
    const io = createSafeIo({ sourceLineLimit: 500_000 });
    for (let index = 0; index < 5; index++) {
      const result = await io.readJsonLines(file, () => {}, { maxLines: 100_000 });
      expect(result).toMatchObject({ linesRead: 100_000, truncated: true });
    }
    const exhausted = await io.readJsonLines(file, () => {}, { maxLines: 100_000 });
    expect(exhausted).toMatchObject({ linesRead: 0, bytesRead: 0, truncated: true });
    expect(io.usage().lineLimitReached).toBe(true);
  });

  it("stops callbacks without delivering later pre-read lines and accounts for the whole read chunk", async () => {
    const file = join(directory, "stop.jsonl");
    const source = "first\nsecond\nthird\n";
    await writeFile(file, source, "utf8");
    const lines: string[] = [];
    const io = createSafeIo();
    const result = await io.readJsonLines(file, (line) => {
      lines.push(line);
      return false;
    });
    expect(lines).toEqual(["first"]);
    expect(result).toEqual({
      bytesRead: Buffer.byteLength(source),
      linesRead: 1,
      skippedLines: 0,
      truncated: true,
    });
    expect(io.usage().bytesRead).toBe(Buffer.byteLength(source));
    expect(io.usage().byteLimitReached).toBe(false);
  });

  it("does not report an incomplete history when stopping at its final complete line", async () => {
    const file = join(directory, "last-stop.jsonl");
    await writeFile(file, "first\nlast\n", "utf8");
    const lines: string[] = [];
    const result = await createSafeIo().readJsonLines(file, (line) => {
      lines.push(line);
      return line !== "last";
    });
    expect(lines).toEqual(["first", "last"]);
    expect(result).toMatchObject({ linesRead: 2, truncated: false });
  });

  it("rejects invalid UTF-8 in an accepted line and a source that changes while streaming", async () => {
    const malformed = join(directory, "invalid.jsonl");
    await writeFile(malformed, Buffer.from([0xff, 0xfe, 0x0a]));
    await expect(createSafeIo().readJsonLines(malformed, () => {})).rejects.toThrow();
    const file = join(directory, "changing.jsonl");
    await writeFile(file, "first\nsecond\n", "utf8");
    await expect(
      createSafeIo().readJsonLines(file, async () => {
        const handle = await open(file, "a");
        try {
          await handle.write("new\n");
        } finally {
          await handle.close();
        }
        return false;
      }),
    ).rejects.toMatchObject({ code: "HISTORY_SOURCE_CHANGED" });
  });

  it("rejects compressed history that expands beyond the text limit", async () => {
    const compressed = join(directory, "oversized.jsonl.zst");
    await writeFile(compressed, zstdCompressSync(Buffer.alloc(32 * MIB + 1, 65)));
    await expect(createSafeIo().readZstdText(compressed)).rejects.toThrow();
  });

  it("streams concatenated and skippable Zstandard frames and marks the final partial line", async () => {
    const file = join(directory, "frames.jsonl.zst");
    const skippable = Buffer.from([0x50, 0x2a, 0x4d, 0x18, 3, 0, 0, 0, 1, 2, 3]);
    await writeFile(
      file,
      Buffer.concat([
        zstdCompressSync(Buffer.from("first\nsec")),
        skippable,
        zstdCompressSync(Buffer.from("ond\nlast")),
      ]),
    );
    const lines: Array<[string, boolean]> = [];
    const result = await createSafeIo().readZstdLines(file, (line, _number, meta) => {
      lines.push([line, meta.terminated]);
    });
    expect(result).toMatchObject({ linesRead: 3, skippedLines: 0, truncated: false });
    expect(lines).toEqual([
      ["first", true],
      ["second", true],
      ["last", false],
    ]);
  });

  it("continues after a large skippable frame and preserves UTF-8 split between data frames", async () => {
    const file = join(directory, "large-skippable.jsonl.zst");
    const skippable = Buffer.alloc(8 + 128 * 1024 + 1, 65);
    skippable.writeUInt32LE(0x184d2a5f, 0);
    skippable.writeUInt32LE(skippable.length - 8, 4);
    const word = Buffer.from("你好", "utf8");
    await writeFile(
      file,
      Buffer.concat([
        zstdCompressSync(Buffer.concat([Buffer.from("first\n"), word.subarray(0, 2)])),
        skippable,
        zstdCompressSync(Buffer.concat([word.subarray(2), Buffer.from("\nlast\n")])),
      ]),
    );
    const lines: string[] = [];
    const result = await createSafeIo().readZstdLines(file, (line) => {
      lines.push(line);
    });
    expect(result).toMatchObject({ linesRead: 3, skippedLines: 0, truncated: false });
    expect(lines).toEqual(["first", "你好", "last"]);
  });

  it("streams compressed history past 100,000 records", async () => {
    const file = join(directory, "many-lines.jsonl.zst");
    await writeFile(file, zstdCompressSync(Buffer.from(`${"x\n".repeat(110_000)}last\n`)));
    let count = 0;
    let last = "";
    const result = await createSafeIo().readZstdLines(file, (line) => {
      count++;
      last = line;
    });
    expect(result).toMatchObject({ linesRead: 110_001, skippedLines: 0, truncated: false });
    expect(count).toBe(110_001);
    expect(last).toBe("last");
  });

  it("skips an oversized compressed record and reports a bounded partial decode", async () => {
    const file = join(directory, "bounded-lines.jsonl.zst");
    const compressed = zstdCompressSync(Buffer.from("abcd\nabcdef\nok\nlast"));
    await writeFile(file, compressed);
    const lines: Array<[string, boolean]> = [];
    const result = await createSafeIo().readZstdLines(
      file,
      (line, _number, meta) => lines.push([line, meta.terminated]),
      { maxLineBytes: 4 },
    );
    expect(result).toMatchObject({ linesRead: 4, skippedLines: 1, truncated: false });
    expect(lines).toEqual([
      ["abcd", true],
      ["ok", true],
      ["last", false],
    ]);

    const partial: string[] = [];
    const limited = await createSafeIo().readZstdLines(file, (line) => partial.push(line), {
      maxBytes: compressed.length + 5,
    });
    expect(limited.truncated).toBe(true);
    expect(partial).toEqual(["abcd"]);
  });

  it("reports exhausted global budget even when too few bytes remain for a frame header", async () => {
    const file = join(directory, "frame-header-budget.jsonl.zst");
    await writeFile(file, zstdCompressSync(Buffer.from("first\n")));
    const io = createSafeIo({ readLimit: 2 });
    await expect(io.readZstdLines(file, () => {})).resolves.toMatchObject({
      bytesRead: 0,
      linesRead: 0,
      truncated: true,
    });
    expect(io.usage().byteLimitReached).toBe(true);
  });

  it("rejects truncated or malformed compressed frames and detects source changes", async () => {
    const file = join(directory, "unsafe-frames.jsonl.zst");
    const compressed = zstdCompressSync(Buffer.from("first\nsecond\n"));
    await writeFile(file, compressed.subarray(0, compressed.length - 1));
    await expect(createSafeIo().readZstdLines(file, () => {})).rejects.toThrow();
    await writeFile(file, Buffer.concat([compressed, Buffer.from("garbage")]));
    await expect(createSafeIo().readZstdLines(file, () => {})).rejects.toThrow();
    await writeFile(file, compressed);
    await expect(
      createSafeIo().readZstdLines(file, async () => {
        await writeFile(file, Buffer.from("changed"));
      }),
    ).rejects.toMatchObject({ code: "HISTORY_SOURCE_CHANGED" });
  });

  it("reports only throttled aggregate progress and excludes snapshot copies from logical reads", async () => {
    const file = join(directory, "progress.sqlite");
    const plain = join(directory, "progress.jsonl");
    const snapshotRoot = join(directory, "snapshots");
    await mkdir(snapshotRoot);
    createDatabase(file);
    await writeFile(plain, "first\n", "utf8");
    const events: Array<{
      stage: string;
      bytesRead: number;
      entriesRead: number;
      copiedBytes: number;
    }> = [];
    const io = createSafeIo({ snapshotRoot, onProgress: (event) => events.push(event) });
    await io.listFiles(directory, { extensions: [".jsonl"] });
    await io.readJsonLines(plain, () => {});
    const beforeCopy = io.usage().bytesRead;
    await io.readDatabaseSnapshot(file, () => {});
    const usage = io.usage();
    expect(usage.bytesRead).toBe(beforeCopy);
    expect(usage.copiedBytes).toBe((await readFile(file)).byteLength);
    expect(events.map((event) => event.stage)).toEqual(
      expect.arrayContaining(["discover", "parse", "copy"]),
    );
    expect(
      events.every(
        (event) =>
          Object.keys(event).sort().join(",") === "bytesRead,copiedBytes,entriesRead,stage",
      ),
    ).toBe(true);
  });

  it("accepts a compressed history at the per-file line limit and rejects a larger one", async () => {
    const atLimit = join(directory, "at-line-limit.jsonl.zst");
    const overLimit = join(directory, "over-line-limit.jsonl.zst");
    const allowed = "\n".repeat(100_000);
    await writeFile(atLimit, zstdCompressSync(Buffer.from(allowed)));
    await writeFile(overLimit, zstdCompressSync(Buffer.from(`${allowed}\n`)));
    await expect(createSafeIo().readZstdText(atLimit)).resolves.toBe(allowed);
    const io = createSafeIo();
    await expect(io.readZstdText(overLimit)).rejects.toMatchObject({ code: "HISTORY_LINE_BUDGET" });
    expect(io.usage().lineLimitReached).toBe(true);
  });

  it("shares the source line budget between compressed and plain histories", async () => {
    const plain = join(directory, "plain-lines.jsonl");
    const compressed = join(directory, "compressed-lines.jsonl.zst");
    await writeFile(plain, "\n".repeat(100_000), "utf8");
    await writeFile(compressed, zstdCompressSync(Buffer.from("\n".repeat(100_000))));
    const io = createSafeIo({ sourceLineLimit: 450_000 });
    for (let index = 0; index < 2; index++) {
      await expect(io.readJsonLines(plain, () => {})).resolves.toMatchObject({
        linesRead: 100_000,
        truncated: false,
      });
      await expect(io.readZstdText(compressed)).resolves.toHaveLength(100_000);
    }
    const partial = join(directory, "plain-fifty-thousand.jsonl");
    await writeFile(partial, "\n".repeat(50_000), "utf8");
    await expect(io.readJsonLines(partial, () => {})).resolves.toMatchObject({
      linesRead: 50_000,
      truncated: false,
    });
    const tooMany = join(directory, "compressed-over-remaining.jsonl.zst");
    await writeFile(tooMany, zstdCompressSync(Buffer.from("\n".repeat(60_000))));
    await expect(io.readZstdText(tooMany)).rejects.toMatchObject({ code: "HISTORY_LINE_BUDGET" });
    expect(io.usage().lineLimitReached).toBe(true);
  });

  it("bounds the total amount scanned across multiple database reads", async () => {
    const file = join(directory, "budget.sqlite");
    const database = new DatabaseSync(file);
    try {
      database.exec(
        "CREATE TABLE payload (value BLOB); INSERT INTO payload VALUES (zeroblob(33554432));",
      );
    } finally {
      database.close();
    }
    const handle = await open(file, "r");
    let size: number;
    try {
      size = (await handle.stat()).size;
    } finally {
      await handle.close();
    }
    const allowance = Math.floor((256 * MIB) / size);
    expect(allowance).toBeGreaterThan(0);
    const io = createSafeIo({ readLimit: 256 * MIB });
    for (let index = 0; index < allowance; index++) {
      await expect(
        io.readDatabase(
          file,
          (db) => db.prepare("SELECT COUNT(*) AS count FROM payload").get()?.count,
        ),
      ).resolves.toBe(1);
    }
    await expect(io.readDatabase(file, () => 1)).rejects.toThrow();
  });

  it("bounds directory entries across repeated listings", async () => {
    const files = Array.from({ length: 200 }, (_, index) => join(directory, `file-${index}.txt`));
    await Promise.all(files.map((file) => writeFile(file, "")));
    const io = createSafeIo({ entryLimit: 20_000 });
    for (let index = 0; index < 100; index++) {
      await expect(io.listFiles(directory, { names: ["no-match"] })).resolves.toEqual([]);
    }
    await expect(io.listFiles(directory, { names: ["no-match"] })).rejects.toThrow();
  });

  it.skipIf(process.platform !== "win32")(
    "rejects unsafe Windows paths and accepts ordinary drive-absolute paths",
    () => {
      const invalid = [
        "\\\\server\\share\\history.jsonl",
        "//server/share/history.jsonl",
        "\\\\?\\C:\\history.jsonl",
        "\\\\?\\UNC\\server\\share\\history.jsonl",
        "\\\\.\\pipe\\example",
        "\\??\\C:\\history.jsonl",
        "\\Device\\HarddiskVolume1\\history.jsonl",
        "\\GLOBALROOT\\Device\\history.jsonl",
        "\\history.jsonl",
        "/history.jsonl",
        "C:history.jsonl",
        "history.jsonl",
        "C:\\data\\NUL.json",
        "C:\\data\\COM1.txt",
        "C:\\data\\history.jsonl:stream",
        "C:\\data\\bad\0name",
        "",
      ];
      for (const path of invalid) expect(validPath(path), path).toBe(false);
      for (const path of [
        "C:\\Users\\Example\\history.jsonl",
        "D:/history/会话.jsonl",
        "Z:\\data\\history.db",
      ]) {
        expect(validPath(path), path).toBe(true);
      }
    },
  );
});
