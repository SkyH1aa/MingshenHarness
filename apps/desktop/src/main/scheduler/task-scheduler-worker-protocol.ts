import type { SchedulerPage, SchedulerQuery, SchedulerTaskDetail } from "../../shared/scheduler";

export const SCHEDULER_WORKER_KIND = "mingshen-task-scheduler-read-v1";

export interface SchedulerWorkerData {
  kind: typeof SCHEDULER_WORKER_KIND;
  databasePath: string;
}

export type SchedulerWorkerRequest =
  | { id: number; operation: "list"; input: SchedulerQuery | undefined; invalidate: boolean }
  | { id: number; operation: "detail"; runId: string; invalidate: boolean };

export type SchedulerWorkerResponse =
  | { id: number; ok: true; operation: "list"; result: SchedulerPage }
  | { id: number; ok: true; operation: "detail"; result: SchedulerTaskDetail }
  | { id: number; ok: false; error: string };

/** Forward only bounded public query fields, never an IPC-supplied path or extra payload. */
export function schedulerWorkerQuery(input: unknown): SchedulerQuery | undefined {
  if (input === undefined) return undefined;
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid scheduler query.");
  const raw = input as Record<string, unknown>;
  const result: SchedulerQuery = {};
  for (const [key, maximum] of [
    ["mode", 16],
    ["status", 32],
    ["search", 200],
    ["cursor", 2048],
  ] as const) {
    const value = raw[key];
    if (value === undefined) continue;
    if (key === "cursor" && value === null) {
      result.cursor = null;
      continue;
    }
    if (typeof value !== "string" || value.length > maximum || value.includes("\0"))
      throw new Error(`Invalid scheduler ${key}.`);
    Object.assign(result, { [key]: value });
  }
  if (raw.limit !== undefined) {
    if (!Number.isSafeInteger(raw.limit) || Number(raw.limit) < 1)
      throw new Error("Invalid scheduler page limit.");
    result.limit = Math.min(80, Number(raw.limit));
  }
  return result;
}

export function schedulerWorkerRunId(input: unknown): string {
  if (typeof input !== "string" || !input || input.length > 240 || input.includes("\0"))
    throw new Error("Invalid scheduler run id.");
  return input;
}
