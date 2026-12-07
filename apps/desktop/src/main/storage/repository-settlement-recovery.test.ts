import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "./database";
import { Repository } from "./repository";

const roots = new Set<string>();

async function fixture(): Promise<{ database: DatabaseSync; repository: Repository }> {
  const root = await mkdtemp(join(tmpdir(), "mingshen-settlement-session-protection-"));
  roots.add(root);
  const database = openDatabase(join(root, "fixture.sqlite"));
  const time = "2026-01-01T00:00:00.000Z";
  for (const id of ["protected", "ordinary"]) {
    database.exec(`
      insert into sessions(
        id, title, permission_mode, status, created_at, updated_at, last_opened_at
      ) values ('${id}', '${id}', 'request_approval', 'running',
        '${time}', '${time}', '${time}');
    `);
    database
      .prepare("insert into app_settings(key, value_json, updated_at) values (?, ?, ?)")
      .run(`workbench.queued.${id}`, "true", time);
    database
      .prepare("insert into app_settings(key, value_json, updated_at) values (?, ?, ?)")
      .run(
        `workbench.checkpoint.${id}`,
        JSON.stringify({ state: "running", runId: `${id}-run`, updatedAt: time }),
        time,
      );
  }
  return { database, repository: new Repository(database) };
}

afterEach(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
  roots.clear();
});

describe("Repository settlement-aware interruption recovery", () => {
  it("preserves session queue and checkpoint evidence for incomplete settlements", async () => {
    const { database, repository } = await fixture();
    try {
      repository.recoverInterruptedRuns(new Set(["protected"]));
      expect(
        database.prepare("select status from sessions where id = 'protected'").get()?.status,
      ).toBe("running");
      expect(
        database.prepare("select status from sessions where id = 'ordinary'").get()?.status,
      ).toBe("interrupted");
      expect(
        database
          .prepare("select value_json from app_settings where key = 'workbench.queued.protected'")
          .get()?.value_json,
      ).toBe("true");
      expect(
        database
          .prepare(
            "select value_json from app_settings where key = 'workbench.checkpoint.protected'",
          )
          .get()?.value_json,
      ).toContain('"state":"running"');
      expect(
        database
          .prepare("select value_json from app_settings where key = 'workbench.queued.ordinary'")
          .get(),
      ).toBeUndefined();
      expect(
        database
          .prepare(
            "select value_json from app_settings where key = 'workbench.checkpoint.ordinary'",
          )
          .get()?.value_json,
      ).toContain('"state":"interrupted"');
    } finally {
      database.close();
    }
  });
});
