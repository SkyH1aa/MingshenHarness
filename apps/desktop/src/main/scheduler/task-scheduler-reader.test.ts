import { EventEmitter } from "node:events";
import { basename, isAbsolute, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Worker, WorkerOptions } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentTeamRunRecord } from "../../shared/agent-team";
import type { SchedulerPage, SchedulerTaskDetail } from "../../shared/scheduler";
import { openDatabase } from "../storage/database";
import {
  SCHEDULER_READER_CACHE_LIMIT,
  SCHEDULER_READER_CACHE_MS,
  SCHEDULER_READER_IDLE_MS,
  SCHEDULER_READER_MAX_PENDING,
  SCHEDULER_READER_TIMEOUT_MS,
  TaskSchedulerReader,
} from "./task-scheduler-reader";
import {
  SCHEDULER_WORKER_KIND,
  type SchedulerWorkerRequest,
} from "./task-scheduler-worker-protocol";

function page(total = 0): SchedulerPage {
  return {
    tasks: [],
    nextCursor: null,
    hasMore: false,
    generatedAt: "2026-12-04T10:00:00Z",
    counts: {
      total,
      active: 0,
      waiting: 0,
      completed: 0,
      partial: 0,
      failed: 0,
      interrupted: 0,
      single: 0,
      subagent: 0,
      team: 0,
    },
  };
}

function detail(parentRunId: string | null = null): SchedulerTaskDetail {
  return {
    task: {
      runId: "run-1",
      sessionId: "session-1",
      title: "Task",
      agentMode: "code",
      mode: "single",
      status: "completed",
      runtimeStatus: "completed",
      completionDecision: null,
      source: "test",
      agentProfileId: "primary",
      agentName: "Mingshen",
      parentSessionId: null,
      parentRunId,
      workspacePath: null,
      createdAt: "2026-12-04T10:00:00Z",
      startedAt: null,
      updatedAt: "2026-12-04T10:00:00Z",
      completedAt: null,
      durationMs: 0,
      terminalReason: null,
      childCount: 0,
      team: null,
    },
    events: [],
    steps: [],
    claims: [],
    children: [],
    team: null,
    truncated: { events: false, children: false, steps: false, claims: false },
  };
}

class FakeWorker extends EventEmitter {
  readonly requests: SchedulerWorkerRequest[] = [];
  readonly unref = vi.fn();
  readonly terminate = vi.fn(async () => 0);
  readonly postMessage = vi.fn((request: SchedulerWorkerRequest) => {
    this.requests.push(request);
  });

  respond(result: SchedulerPage | SchedulerTaskDetail = page()): void {
    const request = this.requests.at(-1);
    if (!request) throw new Error("No active worker request");
    this.emit("message", { id: request.id, operation: request.operation, ok: true, result });
  }
}

const readers: TaskSchedulerReader[] = [];
function fixture(getTeamRunRecord?: (runId: string) => AgentTeamRunRecord | null) {
  const prepare = vi.fn((sql: string) => {
    if (sql !== "pragma database_list") throw new Error("Main-thread query was not delegated");
    return { get: () => ({ file: resolve("fixture.sqlite") }) };
  });
  const workers: FakeWorker[] = [];
  const createWorker = vi.fn((_file: string, _options: WorkerOptions) => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  });
  const reader = new TaskSchedulerReader({ prepare } as unknown as DatabaseSync, {
    createWorker,
    ...(getTeamRunRecord ? { getTeamRunRecord } : {}),
  });
  readers.push(reader);
  return { reader, workers, createWorker, prepare, worker: () => workers.at(-1) as FakeWorker };
}

beforeEach(() => vi.useFakeTimers());
afterEach(async () => {
  for (const reader of readers.splice(0)) await reader.dispose();
  vi.useRealTimers();
});

describe("TaskSchedulerReader", () => {
  it("starts lazily from the trusted database path with bounded worker resources", async () => {
    const current = fixture();
    expect(current.createWorker).not.toHaveBeenCalled();
    const pending = current.reader.list({ search: "code" });
    expect(current.createWorker).toHaveBeenCalledOnce();
    const [file, options] = current.createWorker.mock.calls[0] ?? [];
    expect(basename(file ?? "")).toBe("task-scheduler-worker.js");
    expect(isAbsolute(file ?? "")).toBe(true);
    expect(options).toEqual({
      workerData: { kind: SCHEDULER_WORKER_KIND, databasePath: resolve("fixture.sqlite") },
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 128 },
    });
    expect(current.worker().unref).toHaveBeenCalledOnce();
    expect(current.worker().requests[0]).toMatchObject({
      operation: "list",
      input: { search: "code" },
      invalidate: true,
    });
    current.worker().respond();
    await expect(pending).resolves.toEqual(page());
    expect(current.prepare).toHaveBeenCalledExactlyOnceWith("pragma database_list");
  });

  it("coalesces duplicate reads, serializes unique queries and bounds queued requests", async () => {
    const current = fixture();
    const first = current.reader.list({ search: "0" });
    const same = current.reader.list({ search: "0" });
    const pending = Array.from({ length: SCHEDULER_READER_MAX_PENDING - 1 }, (_, index) =>
      current.reader.list({ search: String(index + 1) }),
    );
    expect(current.worker().requests).toHaveLength(1);
    await expect(current.reader.list({ search: "overflow" })).rejects.toThrow("busy");
    current.worker().respond(page(1));
    const [a, b] = await Promise.all([first, same]);
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    expect(current.worker().requests).toHaveLength(2);
    for (let index = 0; index < pending.length; index++) {
      current.worker().respond(page(index + 2));
      await expect(pending[index]).resolves.toMatchObject({ counts: { total: index + 2 } });
    }
    expect(current.worker().requests).toHaveLength(SCHEDULER_READER_MAX_PENDING);
    expect(
      current
        .worker()
        .requests.slice(1)
        .every((request) => !request.invalidate),
    ).toBe(true);
  });

  it("clones bounded cached pages, expires them and never caches a stale revision", async () => {
    const current = fixture();
    let pending = current.reader.list();
    current.worker().respond(page(1));
    const result = await pending;
    result.counts.total = 999;
    expect(await current.reader.list()).toEqual(page(1));
    expect(current.worker().requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(SCHEDULER_READER_CACHE_MS);
    pending = current.reader.list();
    current.reader.invalidate();
    current.worker().respond(page(2));
    await expect(pending).resolves.toEqual(page(2));
    pending = current.reader.list();
    expect(current.worker().requests.at(-1)?.invalidate).toBe(true);
    current.worker().respond(page(3));
    await expect(pending).resolves.toEqual(page(3));
    for (let index = 0; index < SCHEDULER_READER_CACHE_LIMIT; index++) {
      const next = current.reader.list({ search: `cache-${index}` });
      current.worker().respond();
      await next;
    }
    const count = current.worker().requests.length;
    pending = current.reader.list();
    expect(current.worker().requests).toHaveLength(count + 1);
    current.worker().respond();
    await pending;
  });

  it("reconciles only a detail run on the host and falls back to its parent receipt", async () => {
    const team = { snapshot: { runId: "parent-run" } } as AgentTeamRunRecord;
    const reconcile = vi.fn((id: string) => (id === "parent-run" ? team : null));
    const current = fixture(reconcile);
    const list = current.reader.list();
    current.worker().respond();
    await list;
    expect(reconcile).not.toHaveBeenCalled();
    const pending = current.reader.detail("run-1");
    current.worker().respond(detail("parent-run"));
    await expect(pending).resolves.toMatchObject({ team });
    expect(reconcile.mock.calls).toEqual([["run-1"], ["parent-run"]]);
  });

  it("kills timed-out work and recovers using a fresh worker", async () => {
    const current = fixture();
    const pending = current.reader.list();
    const rejected = expect(pending).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(SCHEDULER_READER_TIMEOUT_MS);
    await rejected;
    expect(current.workers[0]?.terminate).toHaveBeenCalledOnce();
    const retry = current.reader.list();
    expect(current.workers).toHaveLength(2);
    current.workers[0]?.respond(page(999));
    current.worker().respond(page(2));
    await expect(retry).resolves.toEqual(page(2));
  });

  it.each(["malformed", "error", "exit"])(
    "rejects %s worker output and resumes queued reads",
    async (mode) => {
      const current = fixture();
      const pending = current.reader.list();
      const rejected = expect(pending).rejects.toThrow("stopped");
      const queued = current.reader.list({ search: "next" });
      const worker = current.worker();
      if (mode === "malformed") worker.emit("message", { id: -1, ok: true });
      else worker.emit(mode, ...(mode === "error" ? [new Error("private internal message")] : [1]));
      await rejected;
      await Promise.resolve();
      expect(worker.terminate).toHaveBeenCalledOnce();
      expect(current.workers).toHaveLength(2);
      worker.respond(page(999));
      current.worker().respond(page(2));
      await expect(queued).resolves.toEqual(page(2));
    },
  );

  it("reclaims idle workers and disposes pending requests without accepting new work", async () => {
    const current = fixture();
    const complete = current.reader.list();
    current.worker().respond();
    await complete;
    await vi.advanceTimersByTimeAsync(SCHEDULER_READER_IDLE_MS);
    expect(current.workers[0]?.terminate).toHaveBeenCalledOnce();
    const pending = current.reader.list({ search: "next" });
    expect(current.workers).toHaveLength(2);
    const rejected = expect(pending).rejects.toThrow("closed");
    await current.reader.dispose();
    await rejected;
    expect(current.worker().terminate).toHaveBeenCalledOnce();
    await expect(current.reader.list()).rejects.toThrow("closed");
    await current.reader.dispose();
  });

  it("handles worker startup failure without leaving requests or timers alive", async () => {
    const current = fixture();
    current.createWorker.mockImplementationOnce(() => {
      throw new Error("missing bundle");
    });
    await expect(current.reader.list()).rejects.toThrow("could not start");
    const retry = current.reader.list();
    current.worker().respond();
    await expect(retry).resolves.toEqual(page());
  });

  it("recovers a queued read after postMessage throws synchronously", async () => {
    const current = fixture();
    const first = current.reader.list();
    const queued = current.reader.list({ search: "fails-to-post" });
    const rejected = expect(queued).rejects.toThrow("could not start");
    const last = current.reader.list({ search: "continues" });
    current.worker().postMessage.mockImplementationOnce(() => {
      throw new Error("closed port");
    });
    current.worker().respond();
    await first;
    await rejected;
    await Promise.resolve();
    expect(current.workers).toHaveLength(2);
    current.worker().respond(page(3));
    await expect(last).resolves.toEqual(page(3));
  });

  it("expires waiting reads without dispatching them while an earlier read is stopping", async () => {
    const current = fixture();
    const first = current.reader.list();
    const firstRejected = expect(first).rejects.toThrow("timed out");
    const queued = current.reader.list({ search: "will-expire" });
    const queuedRejected = expect(queued).rejects.toThrow("timed out");
    let terminate!: (exitCode: number) => void;
    current.worker().terminate.mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          terminate = resolve;
        }),
    );
    await vi.advanceTimersByTimeAsync(SCHEDULER_READER_TIMEOUT_MS);
    await Promise.all([firstRejected, queuedRejected]);
    expect(current.workers).toHaveLength(1);
    expect(current.worker().requests).toHaveLength(1);
    terminate(0);
    await Promise.resolve();
  });

  it("awaits the same in-progress termination for repeated disposal", async () => {
    const current = fixture();
    const pending = current.reader.list();
    const rejected = expect(pending).rejects.toThrow("closed");
    let terminate!: (exitCode: number) => void;
    current.worker().terminate.mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          terminate = resolve;
        }),
    );
    const settled = vi.fn();
    const first = current.reader.dispose().then(settled);
    const second = current.reader.dispose().then(settled);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    expect(current.worker().terminate).toHaveBeenCalledOnce();
    terminate(0);
    await Promise.all([first, second, rejected]);
    expect(settled).toHaveBeenCalledTimes(2);
  });

  it("preserves isolated in-memory source fixtures without creating a worker", async () => {
    const database = openDatabase(":memory:");
    const createWorker = vi.fn();
    const reader = new TaskSchedulerReader(database, { createWorker });
    readers.push(reader);
    try {
      await expect(reader.list()).resolves.toMatchObject({ tasks: [], counts: { total: 0 } });
      expect(createWorker).not.toHaveBeenCalled();
      reader.invalidate();
      await expect(reader.list()).resolves.toMatchObject({ tasks: [] });
    } finally {
      await reader.dispose();
      database.close();
    }
  });
});
