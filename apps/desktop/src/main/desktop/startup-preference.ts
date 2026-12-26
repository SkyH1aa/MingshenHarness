import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { STARTUP_PRESENTATION_SETTING_KEY } from "../../shared/startup-presentation";

export const STARTUP_PREFERENCE_FILE = "startup-presentation.json";
export const STARTUP_PREFERENCE_DATABASE_FILE = "mingshen.db";

interface StartupPreferenceDocument {
  version: 1;
  enabled: boolean;
}

function preferencePath(userDataDirectory: string): string {
  return join(userDataDirectory, STARTUP_PREFERENCE_FILE);
}

function parsePreference(value: unknown): boolean | null {
  if (!value || typeof value !== "object") return null;
  const document = value as Partial<StartupPreferenceDocument>;
  return document.version === 1 && typeof document.enabled === "boolean" ? document.enabled : null;
}

/**
 * This small preference cache is read before SQLite startup so disabling the
 * startup animation does not briefly show it during slow cold starts.
 */
export function readStartupPresentationPreference(userDataDirectory: string): boolean | null {
  try {
    const cached = parsePreference(
      JSON.parse(readFileSync(preferencePath(userDataDirectory), "utf8")),
    );
    if (cached !== null) return cached;
  } catch {
    // A missing or malformed sidecar can fall back to the legacy database value.
  }
  const legacy = readLegacyStartupPresentationPreference(userDataDirectory);
  if (legacy !== null) {
    try {
      writeStartupPresentationPreference(userDataDirectory, legacy);
    } catch {
      // The SQLite setting remains authoritative; cache migration is best effort.
    }
  }
  return legacy;
}

function readLegacyStartupPresentationPreference(userDataDirectory: string): boolean | null {
  const databasePath = join(userDataDirectory, STARTUP_PREFERENCE_DATABASE_FILE);
  if (!existsSync(databasePath)) return null;
  let database: DatabaseSync | null = null;
  try {
    database = new DatabaseSync(databasePath, { readOnly: true });
    const table = database
      .prepare("select 1 as present from sqlite_master where type='table' and name='app_settings'")
      .get();
    if (!table) return null;
    const row = database
      .prepare("select value_json from app_settings where key=?")
      .get(STARTUP_PRESENTATION_SETTING_KEY) as { value_json?: unknown } | undefined;
    if (typeof row?.value_json !== "string") return null;
    const value = JSON.parse(row.value_json) as unknown;
    return typeof value === "boolean" ? value : null;
  } catch {
    return null;
  } finally {
    try {
      database?.close();
    } catch {
      // Closing a read-only preference probe must not affect startup.
    }
  }
}

export function writeStartupPresentationPreference(
  userDataDirectory: string,
  enabled: boolean,
): void {
  mkdirSync(userDataDirectory, { recursive: true });
  const target = preferencePath(userDataDirectory);
  const temporary = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(
      temporary,
      `${JSON.stringify({ version: 1, enabled } satisfies StartupPreferenceDocument)}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    renameSync(temporary, target);
  } catch (cause) {
    try {
      unlinkSync(temporary);
    } catch {
      // A failed best-effort cleanup must not mask the original write error.
    }
    throw cause;
  }
}
