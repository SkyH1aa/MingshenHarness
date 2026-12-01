import { isAbsolute, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { isLocalModelPath } from "./local-model-path";

const READ_TIMEOUT_MS = 8_000;
const READ_ERROR = "CC Switch database could not be read safely. Close CC Switch and retry.";

// Immutable SQLite does not create or update the source's sidecars; active journals are rejected.
const workerSource = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { DatabaseSync } = require("node:sqlite");
const { parentPort, workerData } = require("node:worker_threads");
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_VALUE_BYTES = 1024 * 1024;
const MAX_ROWS = 500;

function sameFile(a, b) {
  return !!a && !!b && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}
function inspect(file, required) {
  const parts = [];
  let current = path.resolve(file);
  for (;;) {
    parts.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  parts.reverse();
  try {
    for (let index = 0; index < parts.length; index++) {
      const info = fs.lstatSync(parts[index]);
      if (info.isSymbolicLink()) throw new Error("linked path");
      if (index < parts.length - 1 && !info.isDirectory()) throw new Error("invalid parent");
      if (index === parts.length - 1) {
        if (!info.isFile() || info.nlink > 1 || info.size > MAX_FILE_BYTES) throw new Error("invalid file");
        return info;
      }
    }
  } catch (error) {
    if (error && error.code === "ENOENT") return required ? { missing: true } : null;
    throw error;
  }
  throw new Error("invalid file");
}
function main() {
  const original = inspect(workerData.file, true);
  if (original.missing) return { missing: true };
  const wal = inspect(workerData.file + "-wal", false);
  const journal = inspect(workerData.file + "-journal", false);
  const shm = inspect(workerData.file + "-shm", false);
  if (original.size + (wal?.size || 0) + (journal?.size || 0) + (shm?.size || 0) > MAX_FILE_BYTES || wal?.size || journal?.size)
    throw new Error("active journal or budget exceeded");
  const uri = pathToFileURL(workerData.file);
  uri.searchParams.set("immutable", "1");
  let db;
  try {
    db = new DatabaseSync(uri.href, { readOnly: true, allowExtension: false });
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=1000;");
    const table = db.prepare("SELECT type, sql FROM sqlite_schema WHERE name = 'providers' COLLATE BINARY").get();
    if (!table || table.type !== "table" || typeof table.sql !== "string" || !/^\s*CREATE\s+TABLE\b/i.test(table.sql))
      throw new Error("invalid schema");
    const columns = db.prepare("PRAGMA table_xinfo('providers')").all();
    if (!["app_type","name","settings_config"].every(name =>
      columns.some(column => column.name === name && column.hidden === 0))) throw new Error("invalid columns");
    const statement = db.prepare("SELECT " +
      "CASE WHEN typeof(app_type)='text' AND length(CAST(app_type AS BLOB))<=128 THEN app_type END AS app_type, " +
      "CASE WHEN typeof(name)='text' AND length(CAST(name AS BLOB))<=1024 THEN name END AS name, " +
      "CASE WHEN typeof(settings_config)='text' AND length(CAST(settings_config AS BLOB))<=? THEN settings_config END AS settings_config " +
      "FROM providers LIMIT ?");
    const rows = [];
    let bytes = 0;
    for (const row of statement.iterate(MAX_VALUE_BYTES, MAX_ROWS + 1)) {
      if (rows.length >= MAX_ROWS || [row.app_type,row.name,row.settings_config].some(value => typeof value !== "string"))
        throw new Error("row budget or type");
      bytes += Buffer.byteLength(row.app_type) + Buffer.byteLength(row.name) + Buffer.byteLength(row.settings_config);
      if (bytes > MAX_OUTPUT_BYTES) throw new Error("output budget");
      rows.push({app_type:row.app_type,name:row.name,settings_config:row.settings_config});
    }
    const after = inspect(workerData.file, true);
    const afterWal = inspect(workerData.file + "-wal", false);
    const afterJournal = inspect(workerData.file + "-journal", false);
    const afterShm = inspect(workerData.file + "-shm", false);
    if (!sameFile(original, after) || afterWal?.size || afterJournal?.size ||
        Boolean(wal) !== Boolean(afterWal) || Boolean(journal) !== Boolean(afterJournal) ||
        Boolean(shm) !== Boolean(afterShm) || (wal && !sameFile(wal,afterWal)) ||
        (journal && !sameFile(journal,afterJournal)) || (shm && !sameFile(shm,afterShm)))
      throw new Error("database changed");
    return { rows };
  } finally { if (db) db.close(); }
}
try { parentPort.postMessage({ ok:true, ...main() }); }
catch { parentPort.postMessage({ ok:false }); }
`;

export async function readCcSwitchDatabase(file: string): Promise<unknown[]> {
  if (!isLocalModelPath(file) || !isAbsolute(file)) {
    throw new Error(READ_ERROR);
  }
  let worker: Worker | undefined;
  try {
    worker = new Worker(workerSource, {
      eval: true,
      workerData: { file: resolve(file) },
      resourceLimits: { maxOldGenerationSizeMb: 128 },
    });
    return await new Promise<unknown[]>((resolveRows, reject) => {
      let settled = false;
      const finish = (rows?: unknown[]) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (rows) resolveRows(rows);
        else reject(new Error(READ_ERROR));
      };
      const timer = setTimeout(() => finish(), READ_TIMEOUT_MS);
      worker?.once("message", (message: unknown) => {
        if (!message || typeof message !== "object") return finish();
        const result = message as { ok?: unknown; missing?: unknown; rows?: unknown };
        if (result.ok === true && result.missing === true) return finish([]);
        if (result.ok === true && Array.isArray(result.rows)) return finish(result.rows);
        finish();
      });
      worker?.once("error", () => finish());
      worker?.once("exit", () => finish());
    });
  } catch {
    throw new Error(READ_ERROR);
  } finally {
    await worker?.terminate().catch(() => undefined);
  }
}
