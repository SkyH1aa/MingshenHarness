import { isAbsolute, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Worker, type WorkerOptions } from "node:worker_threads";
import type { AgentTeamRunRecord } from "../../shared/agent-team";
import type { SchedulerPage, SchedulerQuery, SchedulerTaskDetail } from "../../shared/scheduler";
import { TaskSchedulerService } from "./task-scheduler-service";
import {
  SCHEDULER_WORKER_KIND,
  type SchedulerWorkerRequest,
  type SchedulerWorkerResponse,
  schedulerWorkerQuery,
  schedulerWorkerRunId,
} from "./task-scheduler-worker-protocol";

export const SCHEDULER_READER_MAX_PENDING = 8;
export const SCHEDULER_READER_CACHE_LIMIT = 8;
export const SCHEDULER_READER_CACHE_MS = 750;
export const SCHEDULER_READER_TIMEOUT_MS = 15_000;
export const SCHEDULER_READER_IDLE_MS = 30_000;

export interface SchedulerReadService {
  list(input?: SchedulerQuery): Promise<SchedulerPage>;
  detail(runId: string): Promise<SchedulerTaskDetail>;
  invalidate(): void;
  dispose(): Promise<void>;
}

interface ReaderOptions {
  getTeamRunRecord?: (runId: string) => AgentTeamRunRecord | null;
  createWorker?: (file: string, options: WorkerOptions) => Worker;
  now?: () => number;
}

type Result = SchedulerPage | SchedulerTaskDetail;
type RequestInput =
  | { operation: "list"; input: SchedulerQuery | undefined }
  | { operation: "detail"; runId: string };

interface Pending {
  id: number;
  key: string;
  revision: number;
  input: RequestInput;
  promise: Promise<Result>;
  resolve(value: Result): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/** File-backed projections never execute synchronous SQLite on Electron's main
 * thread. One trusted-path Worker serializes bounded, credential-free reads. */
export class TaskSchedulerReader implements SchedulerReadService {
  private readonly databasePath: string | null;
  private readonly now: () => number;
  private readonly createWorker: (file: string, options: WorkerOptions) => Worker;
  private local: TaskSchedulerService | undefined;
  private worker: Worker | undefined;
  private stopping: Promise<void> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly queue: Pending[] = [];
  private readonly pending = new Map<string, Pending>();
  private readonly cache = new Map<string, { at: number; value: Result }>();
  private active: Pending | undefined;
  private nextId = 0;
  private revision = 0;
  private workerRevision = -1;
  private disposed = false;

  constructor(
    private readonly database: DatabaseSync,
    private readonly options: ReaderOptions = {},
  ) {
    const path = database.prepare("pragma database_list").get()?.file;
    this.databasePath = typeof path === "string" && path ? path : null;
    if (this.databasePath && (!isAbsolute(this.databasePath) || this.databasePath.includes("\0")))
      throw new Error("Invalid scheduler database path.");
    this.now = options.now ?? Date.now;
    this.createWorker = options.createWorker ?? ((file, input) => new Worker(file, input));
  }

  async list(input?: SchedulerQuery): Promise<SchedulerPage> {
    return (await this.read({
      operation: "list",
      input: schedulerWorkerQuery(input),
    })) as SchedulerPage;
  }

  async detail(runId: string): Promise<SchedulerTaskDetail> {
    const detail = (await this.read({
      operation: "detail",
      runId: schedulerWorkerRunId(runId),
    })) as SchedulerTaskDetail;
    // Reconciliation can write one team's receipt and therefore belongs only to
    // the host, never to the read-only projection Worker or an all-runs scan.
    const team =
      this.options.getTeamRunRecord?.(detail.task.runId) ??
      (detail.task.parentRunId ? this.options.getTeamRunRecord?.(detail.task.parentRunId) : null) ??
      null;
    return { ...detail, team };
  }

  invalidate(): void {
    this.revision++;
    this.cache.clear();
    this.local?.invalidate();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return await this.stopping;
    this.disposed = true;
    this.cache.clear();
    const error = new Error("Task scheduler reader is closed.");
    for (const item of [...this.pending.values()]) this.finish(item, error);
    await this.stopWorker();
    this.local = undefined;
  }

  private async read(input: RequestInput): Promise<Result> {
    if (this.disposed) throw new Error("Task scheduler reader is closed.");
    if (!this.databasePath) {
      this.local ??= new TaskSchedulerService(this.database, null);
      return input.operation === "list"
        ? this.local.list(input.input)
        : this.local.detail(input.runId);
    }
    const key = JSON.stringify(input);
    const cached = this.cache.get(key);
    if (cached && this.now() - cached.at < SCHEDULER_READER_CACHE_MS)
      return structuredClone(cached.value);
    if (cached) this.cache.delete(key);
    const pendingKey = `${this.revision}:${key}`;
    const previous = this.pending.get(pendingKey);
    if (previous) return structuredClone(await previous.promise);
    if (this.pending.size >= SCHEDULER_READER_MAX_PENDING)
      throw new Error("Task scheduler is busy. Retry after the current query finishes.");
    let resolve!: (value: Result) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<Result>((complete, fail) => {
      resolve = complete;
      reject = fail;
    });
    const item: Pending = {
      id: ++this.nextId,
      key,
      revision: this.revision,
      input,
      promise,
      resolve,
      reject,
      timer: setTimeout(() => this.expire(item), SCHEDULER_READER_TIMEOUT_MS),
    };
    this.pending.set(pendingKey, item);
    this.queue.push(item);
    this.drain();
    return structuredClone(await promise);
  }

  private drain(): void {
    if (this.disposed || this.active || this.stopping) return;
    const item = this.queue.shift();
    if (!item) {
      this.scheduleIdle();
      return;
    }
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    this.active = item;
    try {
      const worker = this.worker ?? this.startWorker();
      const request: SchedulerWorkerRequest = {
        ...item.input,
        id: item.id,
        invalidate: this.workerRevision !== item.revision,
      };
      this.workerRevision = item.revision;
      worker.postMessage(request);
    } catch {
      this.finish(
        item,
        new Error("Task scheduler reader could not start. Rebuild or restart the application."),
      );
      void this.stopWorker();
    }
  }

  private startWorker(): Worker {
    const worker = this.createWorker(join(__dirname, "task-scheduler-worker.js"), {
      workerData: { kind: SCHEDULER_WORKER_KIND, databasePath: this.databasePath },
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 128 },
    });
    this.worker = worker;
    this.workerRevision = -1;
    worker.unref();
    worker.on("message", (message: unknown) => this.receive(worker, message));
    worker.once("error", () => this.failed(worker));
    worker.once("exit", () => this.failed(worker));
    return worker;
  }

  private receive(worker: Worker, value: unknown): void {
    if (worker !== this.worker || !this.active) return;
    const message = value as Partial<SchedulerWorkerResponse> | null;
    const item = this.active;
    if (!message || typeof message !== "object" || message.id !== item.id) {
      this.failed(worker);
      return;
    }
    if (message.ok === false && typeof message.error === "string") {
      this.finish(item, new Error(message.error.slice(0, 800)));
    } else if (
      message.ok === true &&
      message.operation === item.input.operation &&
      message.result
    ) {
      this.finish(item, undefined, message.result);
    } else {
      this.failed(worker);
      return;
    }
    this.drain();
  }

  private finish(item: Pending, error?: Error, value?: Result): void {
    const key = `${item.revision}:${item.key}`;
    if (this.pending.get(key) !== item) return;
    this.pending.delete(key);
    clearTimeout(item.timer);
    const index = this.queue.indexOf(item);
    if (index >= 0) this.queue.splice(index, 1);
    if (this.active === item) this.active = undefined;
    if (error || !value) item.reject(error ?? new Error("Task scheduler read failed."));
    else {
      if (item.revision === this.revision && !this.disposed) {
        if (this.cache.size >= SCHEDULER_READER_CACHE_LIMIT)
          this.cache.delete(this.cache.keys().next().value ?? "");
        this.cache.set(item.key, { at: this.now(), value });
      }
      item.resolve(value);
    }
  }

  private expire(item: Pending): void {
    const wasActive = this.active === item;
    this.finish(item, new Error("Task scheduler query timed out. Retry with a narrower filter."));
    if (wasActive) void this.stopWorker();
    else this.drain();
  }

  private failed(worker: Worker): void {
    if (worker !== this.worker) return;
    if (this.active)
      this.finish(this.active, new Error("Task scheduler reader stopped. Retry the query."));
    void this.stopWorker();
  }

  private scheduleIdle(): void {
    if (!this.worker || this.idleTimer || this.disposed) return;
    this.idleTimer = setTimeout(() => {
      void this.stopWorker();
    }, SCHEDULER_READER_IDLE_MS);
    this.idleTimer.unref();
  }

  private async stopWorker(): Promise<void> {
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    if (this.stopping) return await this.stopping;
    const worker = this.worker;
    this.worker = undefined;
    this.workerRevision = -1;
    if (!worker) {
      this.drain();
      return;
    }
    const stopping = worker.terminate().then(
      () => undefined,
      () => undefined,
    );
    this.stopping = stopping;
    await stopping;
    if (this.stopping === stopping) this.stopping = undefined;
    this.drain();
  }
}
