import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { TaskSchedulerService } from "./task-scheduler-service";
import {
  SCHEDULER_WORKER_KIND,
  type SchedulerWorkerData,
  type SchedulerWorkerRequest,
  type SchedulerWorkerResponse,
  schedulerWorkerQuery,
  schedulerWorkerRunId,
} from "./task-scheduler-worker-protocol";

/** Projection reads use only a read-only connection. Derived indexes are
 * initialized by openDatabase before writers or workers can run concurrently. */
export function createSchedulerWorkerRuntime(
  data: SchedulerWorkerData,
  openDatabase: (path: string, options: { readOnly: boolean }) => DatabaseSync = (path, options) =>
    new DatabaseSync(path, options),
) {
  if (
    data?.kind !== SCHEDULER_WORKER_KIND ||
    typeof data.databasePath !== "string" ||
    !isAbsolute(data.databasePath) ||
    data.databasePath.includes("\0")
  )
    throw new Error("Invalid scheduler worker database.");
  let database: DatabaseSync | undefined;
  let service: TaskSchedulerService | undefined;
  let closed = false;
  const initialize = () => {
    if (closed) throw new Error("Task scheduler reader is closed.");
    if (service) return service;
    // Opening read-only also guarantees a missing database is never created.
    database = openDatabase(data.databasePath, { readOnly: true });
    try {
      database.exec("pragma query_only=on; pragma busy_timeout=1500");
      service = new TaskSchedulerService(database, null, { initializeIndexes: false });
    } catch (error) {
      database.close();
      database = undefined;
      throw error;
    }
    return service;
  };
  return {
    handle(message: SchedulerWorkerRequest): SchedulerWorkerResponse {
      const id = message?.id;
      if (!Number.isSafeInteger(id) || id < 1)
        return { id: 0, ok: false, error: "Invalid scheduler reader request." };
      try {
        if (typeof message.invalidate !== "boolean")
          throw new Error("Invalid scheduler reader request.");
        if (message.operation !== "list" && message.operation !== "detail")
          throw new Error("Invalid scheduler reader operation.");
        const query =
          message.operation === "list" ? schedulerWorkerQuery(message.input) : undefined;
        const runId =
          message.operation === "detail" ? schedulerWorkerRunId(message.runId) : undefined;
        const reader = initialize();
        if (message.invalidate) reader.invalidate();
        database?.exec("begin");
        try {
          const response: SchedulerWorkerResponse =
            message.operation === "list"
              ? { id, ok: true, operation: "list", result: reader.list(query) }
              : { id, ok: true, operation: "detail", result: reader.detail(runId ?? "") };
          database?.exec("commit");
          return response;
        } catch (error) {
          database?.exec("rollback");
          throw error;
        }
      } catch (error) {
        return {
          id,
          ok: false,
          error: (error instanceof Error ? error.message : "Task scheduler read failed.").slice(
            0,
            800,
          ),
        };
      }
    },
    close(): void {
      closed = true;
      service = undefined;
      database?.close();
      database = undefined;
    },
  };
}

if (!isMainThread && parentPort) {
  const port = parentPort;
  const runtime = createSchedulerWorkerRuntime(workerData as SchedulerWorkerData);
  port.on("message", (message: SchedulerWorkerRequest) =>
    port.postMessage(runtime.handle(message)),
  );
  port.once("close", () => runtime.close());
}
