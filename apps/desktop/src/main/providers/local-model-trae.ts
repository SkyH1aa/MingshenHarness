import { homedir } from "node:os";
import { extname, join, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import type { LocalModelScanInput, LocalModelSourceStatus } from "../../shared/local-models";
import type { DetectedLocalProvider } from "./local-model-import-service";
import { isLocalModelPath } from "./local-model-path";
import type { LocalModelSourceOptions } from "./local-model-sources";

const TRAE_SCAN_TIMEOUT_MS = 8_000;

// The worker returns only the fields needed for model previews, never raw rows or account keys.
const traeCacheWorker = String.raw`
const { parentPort, workerData } = require("node:worker_threads");
const { lstatSync } = require("node:fs");
const { dirname, resolve } = require("node:path");
const { pathToFileURL } = require("node:url");
const { DatabaseSync } = require("node:sqlite");
const MAX_DATABASE_BYTES = 64 * 1024 * 1024;
const MAX_VALUE_BYTES = 2 * 1024 * 1024;
const MAX_MODELS_PER_FILE = 500;
const MAX_MODELS_TOTAL = 4000;
const SUFFIX = "AI.agent.model.model_list_map";

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function text(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length <= 256 && !/[\u0000-\u001f\u007f-\u009f]/.test(trimmed) ? trimmed : "";
}
function positiveInteger(value, fallback) {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 100000000 ? parsed : fallback;
}
function arrays(payload) {
  if (!record(payload)) return [];
  const lists = [];
  if (Array.isArray(payload.solo_agent)) lists.push(payload.solo_agent);
  if (Array.isArray(payload.models)) lists.push(payload.models);
  if (record(payload.data) && Array.isArray(payload.data.list)) lists.push(payload.data.list);
  return lists;
}
function model(raw) {
  if (!record(raw) || raw.status === false || raw.selectable === false) return;
  const id = text(raw.config_name) || text(raw.name);
  if (!id) return;
  const name = text(raw.display_name) || id;
  const window = record(raw.context_window_tokens) ? raw.context_window_tokens.max : undefined;
  const contextWindow = positiveInteger(window, positiveInteger(raw.prompt_max_tokens, 32768));
  const maxOutputTokens = Math.min(positiveInteger(raw.max_tokens, 4096), contextWindow);
  return { modelId: id, displayName: name, contextWindow, maxOutputTokens };
}
function fileInfo(path, required) {
  try {
    const components = [];
    let current = resolve(path);
    for (;;) {
      components.push(current);
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
    components.reverse();
    for (let index = 0; index < components.length; index++) {
      const info = lstatSync(components[index]);
      if (info.isSymbolicLink()) throw new Error("linked path");
      if (index < components.length - 1 && !info.isDirectory()) throw new Error("invalid directory");
      if (index === components.length - 1) {
        if (!info.isFile()) throw new Error("invalid file");
        return { size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, ino: info.ino };
      }
    }
    throw new Error("invalid file");
  } catch (error) {
    if (!required && error && error.code === "ENOENT") return undefined;
    throw error;
  }
}
const results = [];
let errors = 0;
let total = 0;
for (const item of workerData.files) {
  if (total >= MAX_MODELS_TOTAL) break;
  let original;
  try {
    original = fileInfo(item.path, true);
  } catch (error) {
    if (item.required || !error || error.code !== "ENOENT") errors++;
    continue;
  }
  let db;
  try {
    const wal = fileInfo(item.path + "-wal", false);
    const journal = fileInfo(item.path + "-journal", false);
    const shm = fileInfo(item.path + "-shm", false);
    if (original.size + (wal?.size || 0) + (journal?.size || 0) + (shm?.size || 0) > MAX_DATABASE_BYTES || wal?.size || journal?.size) {
      errors++;
      continue;
    }
    // Immutable mode never creates or updates the source database's sidecars.
    // A non-empty journal is rejected above because immutable SQLite ignores it.
    const uri = pathToFileURL(item.path);
    uri.searchParams.set("immutable", "1");
    db = new DatabaseSync(uri.href, { readOnly: true, allowExtension: false });
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=1000;");
    const schema = db.prepare("SELECT type, sql FROM sqlite_schema WHERE name = ? COLLATE NOCASE LIMIT 1").get("ItemTable");
    if (!schema || schema.type !== "table" || typeof schema.sql !== "string" || !/^\s*CREATE\s+TABLE\b/i.test(schema.sql)) {
      throw new Error("model cache table is unavailable");
    }
    const columns = db.prepare("PRAGMA table_xinfo('ItemTable')").all();
    if (!["key", "value"].every(name => columns.some(column => String(column.name).toLowerCase() === name && column.hidden === 0))) {
      throw new Error("model cache columns are unavailable");
    }
    const rows = db.prepare(
      "SELECT value FROM ItemTable WHERE substr(key, -length(?)) = ? AND typeof(value) = 'text' AND length(CAST(value AS BLOB)) <= ? LIMIT 64"
    ).iterate(SUFFIX, SUFFIX, MAX_VALUE_BYTES);
    const models = [];
    const seen = new Set();
    for (const row of rows) {
      let payload;
      try { payload = JSON.parse(row.value); } catch { continue; }
      for (const list of arrays(payload)) {
        for (const raw of list) {
          const entry = model(raw);
          if (!entry || seen.has(entry.modelId)) continue;
          seen.add(entry.modelId);
          models.push(entry);
          total++;
          if (models.length >= MAX_MODELS_PER_FILE || total >= MAX_MODELS_TOTAL) break;
        }
        if (models.length >= MAX_MODELS_PER_FILE || total >= MAX_MODELS_TOTAL) break;
      }
      if (models.length >= MAX_MODELS_PER_FILE || total >= MAX_MODELS_TOTAL) break;
    }
    const after = fileInfo(item.path, true);
    const afterWal = fileInfo(item.path + "-wal", false);
    const afterJournal = fileInfo(item.path + "-journal", false);
    fileInfo(item.path + "-shm", false);
    if (original.size !== after.size || original.mtimeMs !== after.mtimeMs || original.ctimeMs !== after.ctimeMs || original.ino !== after.ino || afterWal?.size || afterJournal?.size) {
      throw new Error("model cache changed during reading");
    }
    if (models.length) results.push({ name: item.name, models });
  } catch {
    errors++;
  } finally {
    try { db?.close(); } catch {}
  }
}
parentPort.postMessage({ results, errors });
`;

interface TraeWorkerResult {
  results: {
    name: string;
    models: {
      modelId: string;
      displayName: string;
      contextWindow: number;
      maxOutputTokens: number;
    }[];
  }[];
  errors: number;
}

function readTraeCaches(
  files: { path: string; name: string; required: boolean }[],
): Promise<TraeWorkerResult> {
  return new Promise((resolveResult, reject) => {
    const worker = new Worker(traeCacheWorker, {
      eval: true,
      workerData: { files },
      resourceLimits: { maxOldGenerationSizeMb: 128 },
    });
    let finished = false;
    const finish = (result?: TraeWorkerResult) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      void worker.terminate();
      if (result) resolveResult(result);
      else reject(new Error("Trae cache reader failed."));
    };
    const timer = setTimeout(() => finish(), TRAE_SCAN_TIMEOUT_MS);
    worker.once("message", (result: TraeWorkerResult) => finish(result));
    worker.once("error", () => finish());
    worker.once("exit", () => finish());
  });
}

export async function collectTraeSource(
  input: LocalModelScanInput,
  options: LocalModelSourceOptions,
): Promise<{ candidates: DetectedLocalProvider[]; sources: LocalModelSourceStatus[] }> {
  if (!input.sources.includes("trae")) return { candidates: [], sources: [] };
  const env = options.env ?? process.env;
  const home = options.homeDir ?? env.USERPROFILE ?? env.HOME ?? homedir();
  const appData = options.appData ?? env.APPDATA ?? join(home, "AppData", "Roaming");
  const files = ["Trae", "Trae CN", "TRAE SOLO CN"].map((name) => ({
    name,
    path: join(appData, name, "User", "globalStorage", "state.vscdb"),
    required: false,
  }));
  for (const file of input.customFiles ?? []) {
    if (file.source !== "trae") continue;
    const extension = extname(file.path).toLowerCase();
    if (extension === ".vscdb" || extension === ".db") {
      files.push({ name: "Trae（手动选择）", path: file.path, required: true });
    }
  }
  const seen = new Set<string>();
  let invalidPath = false;
  const uniqueFiles = files.filter((file) => {
    if (!isLocalModelPath(file.path)) {
      invalidPath = true;
      return false;
    }
    const path = resolve(file.path);
    const identity = process.platform === "win32" ? path.toLowerCase() : path;
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
  let result: TraeWorkerResult;
  try {
    result = await readTraeCaches(uniqueFiles);
  } catch {
    return {
      candidates: [],
      sources: [
        { source: "trae", status: "error", candidates: 0, message: "Trae 模型缓存读取失败。" },
      ],
    };
  }
  const hasErrors = result.errors > 0 || invalidPath;
  const candidates: DetectedLocalProvider[] = result.results.map((entry) => ({
    source: "trae",
    name: entry.name,
    baseUrl: "",
    protocol: "openai_chat_completions",
    authMode: "bearer",
    origin: "Trae 本地模型列表缓存",
    connectionRequired: true,
    models: entry.models.map((model) => ({
      ...model,
      inputModalities: ["text"],
      outputModalities: ["text"],
      toolCalls: false,
      parallelToolCalls: false,
      reasoningLevels: [],
    })),
    warnings: [
      "缓存可能包含内置模型，无法确认其是否为自定义模型或可供外部调用；请选择模型并填写供应商地址、协议和密钥。",
      "模型能力使用保守默认值，请在导入后核对。",
      ...(hasErrors ? ["部分缓存无法安全读取；若 Trae 正在运行，请关闭后重试。"] : []),
    ],
  }));
  const status: LocalModelSourceStatus["status"] = hasErrors
    ? "error"
    : candidates.length
      ? "found"
      : "not_found";
  return {
    candidates,
    sources: [
      {
        source: "trae",
        status,
        candidates: candidates.length,
        message: hasErrors
          ? "部分 Trae 缓存无法安全读取；若 Trae 正在运行，请关闭后重试。"
          : "Trae 本地模型缓存扫描完成。",
      },
    ],
  };
}
