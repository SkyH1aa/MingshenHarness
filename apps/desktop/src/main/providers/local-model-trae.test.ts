import {
  closeSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { collectTraeSource } from "./local-model-trae";

const roots: string[] = [];

function fixtureRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "mingshen-trae-cache-"));
  roots.push(root);
  return root;
}

function database(path: string, entries: [string, unknown][]): void {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)");
    const insert = db.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)");
    for (const [key, value] of entries) insert.run(key, JSON.stringify(value));
  } finally {
    db.close();
  }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("Trae local model cache", () => {
  it("reads only model-list keys, removes raw fields, and never exports account or key material", async () => {
    const root = fixtureRoot();
    const appData = join(root, "Roaming");
    const path = join(appData, "Trae CN", "User", "globalStorage", "state.vscdb");
    const secret = "synthetic-private-key-for-test";
    database(path, [
      ["iCubeAuthInfo://fixture", { token: secret, name: "not-a-model" }],
      ["user:AI.agent.model.modelXlistXmap", { solo_agent: [{ config_name: "wrong-key" }] }],
      [
        "user:AI.agent.model.model_list_map",
        {
          solo_agent: [
            {
              config_name: "fixture-model",
              display_name: "Fixture model",
              context_window_tokens: { max: 32768 },
              max_tokens: 4096,
              ak: secret,
              provider: "a-private-provider",
              base_url: "https://private.invalid",
            },
            { config_name: "disabled", status: false },
            { config_name: "unselectable", selectable: false },
            { config_name: "fixture-model", display_name: "duplicate" },
          ],
          account: secret,
        },
      ],
    ]);
    const result = await collectTraeSource(
      { sources: ["trae"] },
      { homeDir: root, appData, env: {} },
    );
    expect(result.sources).toMatchObject([{ source: "trae", status: "found", candidates: 1 }]);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      name: "Trae CN",
      baseUrl: "",
      authMode: "bearer",
      protocol: "openai_chat_completions",
      connectionRequired: true,
      models: [
        {
          modelId: "fixture-model",
          displayName: "Fixture model",
          contextWindow: 32768,
          maxOutputTokens: 4096,
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(JSON.stringify(result)).not.toContain("not-a-model");
    expect(JSON.stringify(result)).not.toContain("wrong-key");
    expect(JSON.stringify(result)).not.toContain("private.invalid");
    expect(JSON.stringify(result)).not.toContain(root);
    expect(result.candidates[0]?.warnings.join(" ")).toContain("无法确认");
  });

  it("supports each fixed Windows application directory and a user-selected database", async () => {
    const root = fixtureRoot();
    const appData = join(root, "Roaming");
    for (const [index, name] of ["Trae", "Trae CN", "TRAE SOLO CN"].entries()) {
      database(join(appData, name, "User", "globalStorage", "state.vscdb"), [
        [
          `account-${index}:AI.agent.model.model_list_map`,
          { solo_agent: [{ config_name: `model-${index}` }] },
        ],
      ]);
    }
    const selected = join(root, "custom", "selected.vscdb");
    database(selected, [["AI.agent.model.model_list_map", { models: [{ name: "selected" }] }]]);
    const result = await collectTraeSource(
      { sources: ["trae"], customFiles: [{ source: "trae", path: selected }] },
      { homeDir: root, appData, env: {} },
    );
    expect(result.candidates.map((item) => item.name)).toEqual([
      "Trae",
      "Trae CN",
      "TRAE SOLO CN",
      "Trae（手动选择）",
    ]);
    expect(result.candidates.map((item) => item.models[0]?.modelId)).toEqual([
      "model-0",
      "model-1",
      "model-2",
      "selected",
    ]);
    expect(result.candidates[3]?.models[0]).toMatchObject({
      contextWindow: 32768,
      maxOutputTokens: 4096,
    });
  });

  it("preserves safe candidates while reporting a separately failed cache", async () => {
    const root = fixtureRoot();
    const appData = join(root, "Roaming");
    database(join(appData, "Trae", "User", "globalStorage", "state.vscdb"), [
      ["user:AI.agent.model.model_list_map", { solo_agent: [{ config_name: "good-model" }] }],
    ]);
    const result = await collectTraeSource(
      { sources: ["trae"], customFiles: [{ source: "trae", path: join(root, "missing.db") }] },
      { homeDir: root, appData, env: {} },
    );
    expect(result.sources[0]).toMatchObject({ status: "error", candidates: 1 });
    expect(result.candidates[0]?.models[0]?.modelId).toBe("good-model");
    expect(result.candidates[0]?.warnings.join(" ")).toContain("关闭后重试");
  });

  it("returns a not-found status for absent caches and a bounded error for corrupt or oversized files", async () => {
    const root = fixtureRoot();
    const appData = join(root, "Roaming");
    const options = { homeDir: root, appData, env: {} };
    expect((await collectTraeSource({ sources: ["trae"] }, options)).sources[0]?.status).toBe(
      "not_found",
    );
    expect(
      (
        await collectTraeSource(
          { sources: ["trae"], customFiles: [{ source: "trae", path: join(root, "missing.db") }] },
          options,
        )
      ).sources[0]?.status,
    ).toBe("error");
    const corrupt = join(root, "corrupt.db");
    writeFileSync(corrupt, "not a sqlite database");
    const corruptResult = await collectTraeSource(
      { sources: ["trae"], customFiles: [{ source: "trae", path: corrupt }] },
      options,
    );
    expect(corruptResult.sources[0]?.status).toBe("error");
    expect(JSON.stringify(corruptResult)).not.toContain(root);
    const large = join(root, "large.db");
    const fd = openSync(large, "w");
    try {
      ftruncateSync(fd, 64 * 1024 * 1024 + 1);
    } finally {
      closeSync(fd);
    }
    const largeResult = await collectTraeSource(
      { sources: ["trae"], customFiles: [{ source: "trae", path: large }] },
      options,
    );
    expect(largeResult.sources[0]?.status).toBe("error");
  });

  it("rejects a view pretending to be the cache table", async () => {
    const root = fixtureRoot();
    const path = join(root, "view.db");
    const db = new DatabaseSync(path);
    try {
      db.exec("CREATE TABLE private_data (key TEXT, value TEXT)");
      db.prepare("INSERT INTO private_data VALUES (?, ?)").run(
        "AI.agent.model.model_list_map",
        JSON.stringify({ models: [{ name: "private-model" }] }),
      );
      db.exec("CREATE VIEW ItemTable AS SELECT key, value FROM private_data");
    } finally {
      db.close();
    }
    const result = await collectTraeSource(
      { sources: ["trae"], customFiles: [{ source: "trae", path }] },
      { homeDir: root, appData: join(root, "Roaming"), env: {} },
    );
    expect(result.sources[0]?.status).toBe("error");
    expect(JSON.stringify(result)).not.toContain("private-model");
  });

  it.skipIf(process.platform === "win32" && process.env.MINGSHEN_TEST_JUNCTIONS !== "1")(
    "rejects databases reached through a directory symlink or junction",
    async ({ skip }) => {
      const root = fixtureRoot();
      const actual = join(root, "actual");
      const path = join(actual, "state.vscdb");
      database(path, [["AI.agent.model.model_list_map", { models: [{ name: "not-imported" }] }]]);
      const alias = join(root, "linked");
      try {
        symlinkSync(actual, alias, "junction");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EPERM") return skip();
        throw error;
      }
      const result = await collectTraeSource(
        { sources: ["trae"], customFiles: [{ source: "trae", path: join(alias, "state.vscdb") }] },
        { homeDir: root, appData: join(root, "Roaming"), env: {} },
      );
      expect(result.sources[0]?.status).toBe("error");
      expect(result.candidates).toHaveLength(0);
    },
  );

  it("leaves active WAL databases and sidecars untouched and reads them after clean close", async () => {
    const root = fixtureRoot();
    const path = join(root, "active.vscdb");
    const options = { homeDir: root, appData: join(root, "Roaming"), env: {} };
    const input = { sources: ["trae"] as const, customFiles: [{ source: "trae" as const, path }] };
    const db = new DatabaseSync(path);
    try {
      db.exec("PRAGMA journal_mode=WAL; CREATE TABLE ItemTable (key TEXT, value TEXT)");
      db.prepare("INSERT INTO ItemTable VALUES (?, ?)").run(
        "user:AI.agent.model.model_list_map",
        JSON.stringify({ solo_agent: [{ config_name: "wal-model" }] }),
      );
      const before = [path, `${path}-wal`, `${path}-shm`].map((file) => readFileSync(file));
      const result = await collectTraeSource({ ...input, sources: [...input.sources] }, options);
      expect(result.sources[0]?.status).toBe("error");
      expect(result.candidates).toHaveLength(0);
      expect([path, `${path}-wal`, `${path}-shm`].map((file) => readFileSync(file))).toEqual(
        before,
      );
    } finally {
      db.close();
    }
    const filesBefore = readdirSync(root);
    const databaseBefore = readFileSync(path);
    const closed = await collectTraeSource({ ...input, sources: [...input.sources] }, options);
    expect(closed.sources[0]?.status).toBe("found");
    expect(closed.candidates[0]?.models[0]?.modelId).toBe("wal-model");
    expect(readFileSync(path)).toEqual(databaseBefore);
    expect(readdirSync(root)).toEqual(filesBefore);
  });
});
