import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { STARTUP_PRESENTATION_SETTING_KEY } from "../../shared/startup-presentation";
import {
  readStartupPresentationPreference,
  STARTUP_PREFERENCE_DATABASE_FILE,
  STARTUP_PREFERENCE_FILE,
  writeStartupPresentationPreference,
} from "./startup-preference";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function root(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "mingshen-startup-preference-"));
  roots.push(path);
  return path;
}

describe("startup presentation preference cache", () => {
  it("defaults to unknown when no cache exists", async () => {
    expect(readStartupPresentationPreference(await root())).toBeNull();
  });

  it("round-trips enabled and disabled values", async () => {
    const directory = await root();

    writeStartupPresentationPreference(directory, false);
    expect(readStartupPresentationPreference(directory)).toBe(false);

    writeStartupPresentationPreference(directory, true);
    expect(readStartupPresentationPreference(directory)).toBe(true);
  });

  it("ignores malformed or older preference documents", async () => {
    const directory = await root();
    await writeFile(join(directory, STARTUP_PREFERENCE_FILE), '{"version":2,"enabled":false}');

    expect(readStartupPresentationPreference(directory)).toBeNull();
  });

  it("migrates a disabled legacy SQLite preference before services start", async () => {
    const directory = await root();
    const database = new DatabaseSync(join(directory, STARTUP_PREFERENCE_DATABASE_FILE));
    try {
      database.exec(
        "create table app_settings(key text primary key, value_json text not null, updated_at text not null)",
      );
      database
        .prepare("insert into app_settings(key,value_json,updated_at) values(?,?,?)")
        .run(STARTUP_PRESENTATION_SETTING_KEY, "false", "2026-12-10T00:00:00.000Z");
    } finally {
      database.close();
    }

    expect(readStartupPresentationPreference(directory)).toBe(false);
    expect(readStartupPresentationPreference(directory)).toBe(false);
  });

  it("prefers a valid sidecar over the legacy SQLite setting", async () => {
    const directory = await root();
    writeStartupPresentationPreference(directory, true);
    const database = new DatabaseSync(join(directory, STARTUP_PREFERENCE_DATABASE_FILE));
    try {
      database.exec(
        "create table app_settings(key text primary key, value_json text not null, updated_at text not null)",
      );
      database
        .prepare("insert into app_settings(key,value_json,updated_at) values(?,?,?)")
        .run(STARTUP_PRESENTATION_SETTING_KEY, "false", "2026-12-10T00:00:00.000Z");
    } finally {
      database.close();
    }

    expect(readStartupPresentationPreference(directory)).toBe(true);
  });
});
