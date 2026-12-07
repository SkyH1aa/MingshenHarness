import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "./database";
import { Repository } from "./repository";

describe("literal setting namespaces in a database with team history", () => {
  let database: ReturnType<typeof openDatabase>;
  let repository: Repository;
  beforeEach(() => {
    database = openDatabase(":memory:");
    repository = new Repository(database);
  });
  afterEach(() => database.close());

  it("uses the primary key range and still reports malformed recovery rows", () => {
    const prefix = "workbench.writerBarrier.";
    for (const key of [
      "agentTeams.run.1",
      `${prefix}a`,
      "workbench.writerBarrier/b",
      "Workbench.writerBarrier.c",
    ])
      repository.setSetting(key, key);
    database
      .prepare("insert into app_settings(key,value_json,updated_at) values(?,?,?)")
      .run(`${prefix}broken`, "{broken", "now");
    const prepare = vi.spyOn(database, "prepare");
    expect(repository.listSettingsIncludingInvalid(prefix)).toEqual([
      { key: `${prefix}a`, value: `${prefix}a`, invalid: false },
      { key: `${prefix}broken`, value: null, invalid: true },
    ]);
    const sql = prepare.mock.calls[0]?.[0];
    expect(sql).toBeTruthy();
    prepare.mockRestore();
    const plan = database
      .prepare(`explain query plan ${sql}`)
      .all(prefix, "workbench.writerBarrier/");
    expect(plan.some((row) => /SEARCH app_settings USING INDEX/.test(String(row.detail)))).toBe(
      true,
    );
    expect(repository.listSettings(prefix)).toEqual([{ key: `${prefix}a`, value: `${prefix}a` }]);
  });

  it("treats punctuation, multibyte characters and arbitrary prefixes literally", () => {
    const prefix = "review.%_\u{20000}";
    for (const key of [`${prefix}.step`, `${prefix}/step`, "review.other.step"])
      repository.setSetting(key, true);
    expect(repository.listSettings(prefix).map((row) => row.key)).toEqual([
      `${prefix}.step`,
      `${prefix}/step`,
    ]);
    expect(repository.listSettings(`${prefix}.`)).toEqual([{ key: `${prefix}.step`, value: true }]);
  });
});
