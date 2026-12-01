import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join } from "node:path";
import { Worker } from "node:worker_threads";
import type { ToolHistoryEvent } from "./repository";

const MAX_WORKERS = 2;
const MAX_ROWS = 32;
const MAX_ROW_BYTES = 64 * 1024 * 1024;
const MAX_BATCH_BYTES = 1024 * 1024;
const MAX_ARGUMENT_BYTES = 1024 * 1024;
const MAX_METADATA_BYTES = 2 * 1024 * 1024;
const MAX_EVENTS = 4096;
const WORKER_TIMEOUT_MS = 90_000;

export interface ToolHistoryRow {
  id: string;
  sessionId: string;
  seq: number;
  createdAt: string;
  bytes: number;
}

export interface ToolHistoryRowResult {
  id: string;
  seq: number;
  events: ToolHistoryEvent[];
}

interface Waiter {
  signal: AbortSignal | undefined;
  resolve: (release: () => void) => void;
  reject: (error: unknown) => void;
  abort: () => void;
}

let activeWorkers = 0;
const waiters: Waiter[] = [];

function abortReason(signal?: AbortSignal): unknown {
  return signal?.reason ?? new Error("历史工具检查已取消。");
}

function dispatch(): void {
  while (activeWorkers < MAX_WORKERS && waiters.length) {
    const waiter = waiters.shift();
    if (!waiter) break;
    waiter.signal?.removeEventListener("abort", waiter.abort);
    if (waiter.signal?.aborted) {
      waiter.reject(abortReason(waiter.signal));
      continue;
    }
    activeWorkers++;
    let released = false;
    waiter.resolve(() => {
      if (released) return;
      released = true;
      activeWorkers--;
      dispatch();
    });
  }
}

function acquire(signal?: AbortSignal): Promise<() => void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const waiter: Waiter = {
      signal,
      resolve,
      reject,
      abort: () => {
        const index = waiters.indexOf(waiter);
        if (index < 0) return;
        waiters.splice(index, 1);
        signal?.removeEventListener("abort", waiter.abort);
        reject(abortReason(signal));
      },
    };
    waiters.push(waiter);
    signal?.addEventListener("abort", waiter.abort, { once: true });
    if (signal?.aborted) waiter.abort();
    else dispatch();
  });
}

function workerFile(): string {
  const packaged = join(process.resourcesPath ?? "", "history-import", "tool-history-reader.cjs");
  if (process.resourcesPath && existsSync(join(process.resourcesPath, "app.asar"))) {
    if (existsSync(packaged)) return packaged;
    throw new Error("历史工具检查组件缺失，请重新安装应用。");
  }
  const candidate = [
    join(__dirname, "../../resources/history-import/tool-history-reader.cjs"),
    join(__dirname, "../../../resources/history-import/tool-history-reader.cjs"),
  ].find(existsSync);
  if (!candidate) throw new Error("历史工具检查组件缺失，请重新构建应用。");
  return candidate;
}

function historyError(code: unknown): Error {
  const messages: Record<string, string> = {
    TOOL_HISTORY_CORRUPT: "历史消息损坏，无法确认工具状态。",
    TOOL_HISTORY_INVALID_CALL_ID: "历史工具调用缺少有效标识，无法确认工具状态。",
    TOOL_HISTORY_INVALID_CALL: "历史工具调用无效或参数超过安全检查预算。",
    TOOL_HISTORY_METADATA_LIMIT: "历史工具元数据超过单批安全检查预算。",
    TOOL_HISTORY_CHANGED: "历史消息在检查时发生变化，请重试。",
    TOOL_HISTORY_INVALID_ROWS: "历史消息检查请求无效。",
    TOOL_HISTORY_BATCH_LIMIT: "历史消息超过单批安全检查预算。",
  };
  const error = new Error(
    (typeof code === "string" && messages[code]) || "历史工具检查失败，请检查数据库后重试。",
  );
  return Object.assign(error, {
    code: typeof code === "string" && code in messages ? code : "TOOL_HISTORY_READ_FAILED",
  });
}

type Parser = (partsJson: string, row: { seq: number; createdAt: string }) => ToolHistoryEvent[];
let parser: Parser | undefined;

export function parseToolHistoryParts(
  partsJson: string,
  row: { seq: number; createdAt: string },
): ToolHistoryEvent[] {
  try {
    parser ??= (createRequire(import.meta.url)(workerFile()) as { parseToolHistoryParts: Parser })
      .parseToolHistoryParts;
    return parser(partsJson, row);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error) throw historyError(error.code);
    throw error;
  }
}

function validRows(rows: ToolHistoryRow[]): boolean {
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) return false;
  let bytes = 0;
  const ids = new Set<string>();
  for (const row of rows) {
    if (
      !row ||
      typeof row !== "object" ||
      typeof row.id !== "string" ||
      !row.id ||
      row.id.length > 1024 ||
      ids.has(row.id) ||
      typeof row.sessionId !== "string" ||
      !row.sessionId ||
      row.sessionId.length > 1024 ||
      !Number.isSafeInteger(row.seq) ||
      row.seq < 1 ||
      typeof row.createdAt !== "string" ||
      row.createdAt.length > 1024 ||
      !Number.isSafeInteger(row.bytes) ||
      row.bytes < 0 ||
      row.bytes > MAX_ROW_BYTES
    )
      return false;
    ids.add(row.id);
    bytes += row.bytes;
  }
  return bytes <= MAX_BATCH_BYTES || rows.length === 1;
}

function validateResult(value: unknown, rows: ToolHistoryRow[]): ToolHistoryRowResult[] {
  if (!Array.isArray(value) || value.length !== rows.length) throw historyError(null);
  let count = 0;
  let bytes = 0;
  return value.map((item: unknown, index: number) => {
    const row = rows[index];
    if (!row || !item || typeof item !== "object") throw historyError(null);
    const result = item as ToolHistoryRowResult;
    if (result.id !== row.id || result.seq !== row.seq || !Array.isArray(result.events))
      throw historyError(null);
    const events = result.events.map((event): ToolHistoryEvent => {
      if (
        !event ||
        typeof event !== "object" ||
        event.seq !== row.seq ||
        event.createdAt !== row.createdAt ||
        typeof event.callId !== "string" ||
        !event.callId
      )
        throw historyError(null);
      let safe: ToolHistoryEvent;
      if (event.type === "tool_call") {
        if (
          typeof event.name !== "string" ||
          !event.name ||
          typeof event.arguments !== "string" ||
          Buffer.byteLength(event.arguments) > MAX_ARGUMENT_BYTES
        )
          throw historyError(null);
        safe = {
          seq: row.seq,
          createdAt: row.createdAt,
          type: "tool_call",
          callId: event.callId,
          name: event.name,
          arguments: event.arguments,
        };
      } else if (event.type === "tool_result") {
        if (
          typeof event.isError !== "boolean" ||
          (event.effect !== undefined && typeof event.effect !== "string")
        )
          throw historyError(null);
        safe = {
          seq: row.seq,
          createdAt: row.createdAt,
          type: "tool_result",
          callId: event.callId,
          isError: event.isError,
          ...(event.effect !== undefined ? { effect: event.effect } : {}),
        };
      } else throw historyError(null);
      count++;
      bytes +=
        128 +
        Buffer.byteLength(safe.callId) +
        Buffer.byteLength(safe.createdAt) +
        Buffer.byteLength(safe.name ?? "") +
        Buffer.byteLength(safe.arguments ?? "") +
        Buffer.byteLength(safe.effect ?? "");
      if (count > MAX_EVENTS || bytes > MAX_METADATA_BYTES)
        throw historyError("TOOL_HISTORY_METADATA_LIMIT");
      return safe;
    });
    return { id: row.id, seq: row.seq, events };
  });
}

export async function readToolHistoryRows(
  databasePath: string,
  rows: ToolHistoryRow[],
  signal?: AbortSignal,
): Promise<ToolHistoryRowResult[]> {
  signal?.throwIfAborted();
  if (typeof databasePath !== "string" || !isAbsolute(databasePath) || !validRows(rows))
    throw historyError("TOOL_HISTORY_INVALID_ROWS");
  if (!rows.length) return [];
  const requestedRows = rows.map((row) => ({ ...row }));
  const release = await acquire(signal);
  let worker: Worker;
  try {
    signal?.throwIfAborted();
    worker = new Worker(workerFile(), {
      workerData: { kind: "mingshen-tool-history-v1", databasePath, rows: requestedRows },
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
  } catch (error) {
    release();
    throw error;
  }

  return await new Promise<ToolHistoryRowResult[]>((resolve, reject) => {
    let settled = false;
    const finish = (error?: unknown, result?: ToolHistoryRowResult[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      void worker
        .terminate()
        .catch(() => undefined)
        .finally(release);
      if (error !== undefined) reject(error);
      else if (result) resolve(result);
      else reject(historyError(null));
    };
    const abort = () => finish(abortReason(signal));
    const timer = setTimeout(
      () => finish(new Error("历史工具检查超过90秒，请重试。")),
      WORKER_TIMEOUT_MS,
    );
    worker.once("message", (message: unknown) => {
      if (!message || typeof message !== "object") return finish(historyError(null));
      const response = message as { ok?: unknown; code?: unknown; rows?: unknown };
      if (response.ok !== true) return finish(historyError(response.code));
      try {
        finish(undefined, validateResult(response.rows, requestedRows));
      } catch (error) {
        finish(error);
      }
    });
    worker.once("error", () => finish(historyError(null)));
    worker.once("exit", () => finish(historyError(null)));
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}
