import { link, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readCcSwitchDatabase } from "./local-model-ccswitch-reader";

const PREFIX = "mingshen-ccswitch-reader-test-";
const safeError = "CC Switch database could not be read safely. Close CC Switch and retry.";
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

function createDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE providers (id TEXT NOT NULL, app_type TEXT NOT NULL, name TEXT NOT NULL, settings_config TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', is_current INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(id,app_type))",
  );
  return db;
}

describe("CC Switch isolated database reader", () => {
  it("returns no results when the source does not exist", async () => {
    await expect(readCcSwitchDatabase(join(directory, "missing.db"))).resolves.toEqual([]);
  });

  it("rejects active WAL and reads the checkpointed database without changing the source", async () => {
    const path = join(directory, "cc-switch.db");
    const db = new DatabaseSync(path);
    try {
      db.exec(
        "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE providers (id TEXT NOT NULL, app_type TEXT NOT NULL, name TEXT NOT NULL, settings_config TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', is_current INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(id,app_type))",
      );
      db.prepare("INSERT INTO providers VALUES(?,?,?,?,?,?)").run(
        "one",
        "workbuddy",
        "Fixture",
        '{"models":[{"id":"example"}]}',
        "{}",
        1,
      );
      const filesBefore = (await readdir(directory)).sort();
      const dbBefore = await readFile(path);
      const walBefore = await readFile(`${path}-wal`);
      await expect(readCcSwitchDatabase(path)).rejects.toThrow(safeError);
      expect(await readFile(path)).toEqual(dbBefore);
      expect(await readFile(`${path}-wal`)).toEqual(walBefore);
      expect((await readdir(directory)).sort()).toEqual(filesBefore);
      db.close();
      const checkpointed = await readFile(path);
      const closedFiles = (await readdir(directory)).sort();
      await expect(readCcSwitchDatabase(path)).resolves.toEqual([
        {
          app_type: "workbuddy",
          name: "Fixture",
          settings_config: '{"models":[{"id":"example"}]}',
        },
      ]);
      expect(await readFile(path)).toEqual(checkpointed);
      expect((await readdir(directory)).sort()).toEqual(closedFiles);
    } finally {
      try {
        db.close();
      } catch {}
    }
  });

  it("reads the needed fields when optional metadata is absent or null", async () => {
    const path = join(directory, "optional.db");
    const db = new DatabaseSync(path);
    try {
      db.exec(
        "CREATE TABLE providers (app_type TEXT, name TEXT, settings_config TEXT, meta TEXT); INSERT INTO providers VALUES ('codex','Fixture','{}',NULL)",
      );
    } finally {
      db.close();
    }
    await expect(readCcSwitchDatabase(path)).resolves.toEqual([
      { app_type: "codex", name: "Fixture", settings_config: "{}" },
    ]);
  });

  it("rejects a corrupt database and masks its path in the error", async () => {
    const path = join(directory, "sensitive-name.db");
    await writeFile(path, "not a sqlite file");
    await expect(readCcSwitchDatabase(path)).rejects.toThrow(safeError);
    await expect(readCcSwitchDatabase(path)).rejects.not.toThrow(path);
  });

  it("rejects linked files rather than following them", async () => {
    const path = join(directory, "original.db");
    const linked = join(directory, "linked.db");
    const db = createDatabase(path);
    db.close();
    await link(path, linked);
    await expect(readCcSwitchDatabase(linked)).rejects.toThrow(safeError);
  });

  it("rejects an excessive row count and oversized values", async () => {
    const path = join(directory, "budget.db");
    const db = createDatabase(path);
    try {
      const insert = db.prepare("INSERT INTO providers VALUES(?,?,?,?,?,?)");
      db.exec("BEGIN");
      for (let index = 0; index < 501; index++)
        insert.run(String(index), "workbuddy", "Fixture", "{}", "{}", 0);
      db.exec("COMMIT");
      await expect(readCcSwitchDatabase(path)).rejects.toThrow(safeError);
      db.exec("DELETE FROM providers");
      insert.run("large", "workbuddy", "Fixture", "x".repeat(1024 * 1024 + 1), "{}", 0);
      await expect(readCcSwitchDatabase(path)).rejects.toThrow(safeError);
    } finally {
      db.close();
    }
  });
});
