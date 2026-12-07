import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { TaskSchedulerService } from "./task-scheduler-service";
import { createSchedulerWorkerRuntime } from "./task-scheduler-worker";
import {
  SCHEDULER_WORKER_KIND,
  type SchedulerWorkerRequest,
} from "./task-scheduler-worker-protocol";

const START = "2026-12-04T10:00:00.000Z";
const directories: string[] = [];
const runtimes: ReturnType<typeof createSchedulerWorkerRuntime>[] = [];

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "msh-scheduler-worker-"));
  directories.push(directory);
  const path = join(directory, "fixture.sqlite");
  const database = openDatabase(path);
  const repository = new Repository(database);
  const session = repository.insertSession({
    title: "Worker projection",
    providerId: null,
    modelId: null,
    agentProfileId: "primary",
    workspacePath: "C:\\Fixture",
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "request_approval",
    executionMode: "host",
    patchOnly: false,
  });
  database
    .prepare(`insert into runtime_runs(id,session_id,status,source,created_at,started_at,updated_at,completed_at)
    values('worker-run',?,'completed','test',?,?,?,?)`)
    .run(session.id, START, START, START, START);
  try {
    const service = new TaskSchedulerService(database, null);
    const expected = { list: service.list(), detail: service.detail("worker-run") };
    return { directory, path, expected };
  } finally {
    database.close();
  }
}

afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("scheduler read-only worker", () => {
  it("uses one strict read-only projection without runtime schema writes", () => {
    const { path, expected } = fixture();
    const opened: { path: string; readOnly: boolean; database: DatabaseSync }[] = [];
    const runtime = createSchedulerWorkerRuntime(
      { kind: SCHEDULER_WORKER_KIND, databasePath: path },
      (path, options) => {
        const database = new DatabaseSync(path, options);
        opened.push({ path, readOnly: options.readOnly, database });
        return database;
      },
    );
    runtimes.push(runtime);
    expect(opened).toHaveLength(0);
    const result = runtime.handle({ id: 1, operation: "list", input: undefined, invalidate: true });
    expect(result).toMatchObject({ id: 1, ok: true, operation: "list" });
    if (!result.ok || result.operation !== "list") throw new Error("Expected list result");
    expect({ ...result.result, generatedAt: "" }).toEqual({ ...expected.list, generatedAt: "" });
    expect(opened.map(({ readOnly }) => readOnly)).toEqual([true]);
    expect(opened.every((item) => item.path === path)).toBe(true);
    const query = opened[0]?.database;
    expect(query?.prepare("pragma query_only").get()).toMatchObject({ query_only: 1 });
    expect(() => query?.exec("create table forbidden_write(value text)")).toThrow(
      /readonly|read-only/i,
    );
    expect(
      runtime.handle({ id: 2, operation: "detail", runId: "worker-run", invalidate: false }),
    ).toEqual({
      id: 2,
      ok: true,
      operation: "detail",
      result: expected.detail,
    });
    expect(opened).toHaveLength(1);
    runtime.close();
    expect(() => query?.prepare("select 1")).toThrow();
    expect(
      runtime.handle({ id: 3, operation: "list", input: undefined, invalidate: false }),
    ).toMatchObject({
      ok: false,
      error: "Task scheduler reader is closed.",
    });
  });

  it("never creates a missing database or opens a writable connection before the probe succeeds", () => {
    const directory = mkdtempSync(join(tmpdir(), "msh-scheduler-missing-"));
    directories.push(directory);
    const path = join(directory, "missing.sqlite");
    const open = vi.fn(
      (path: string, options: { readOnly: boolean }) => new DatabaseSync(path, options),
    );
    const runtime = createSchedulerWorkerRuntime(
      { kind: SCHEDULER_WORKER_KIND, databasePath: path },
      open,
    );
    runtimes.push(runtime);
    expect(
      runtime.handle({ id: 1, operation: "list", input: undefined, invalidate: false }),
    ).toMatchObject({ ok: false });
    expect(open).toHaveBeenCalledExactlyOnceWith(path, { readOnly: true });
    expect(existsSync(path)).toBe(false);
  });

  it("does not invalidate a concurrent writer's deferred snapshot", () => {
    const { path } = fixture();
    const writer = openDatabase(path);
    const runtime = createSchedulerWorkerRuntime({
      kind: SCHEDULER_WORKER_KIND,
      databasePath: path,
    });
    runtimes.push(runtime);
    try {
      writer.exec("savepoint acceptance_writer");
      writer.prepare("select count(*) from runtime_runs").get();
      expect(
        runtime.handle({ id: 1, operation: "list", input: undefined, invalidate: false }),
      ).toMatchObject({ ok: true, operation: "list" });
      expect(() =>
        writer
          .prepare("insert into app_settings(key, value_json, updated_at) values (?, ?, ?)")
          .run("scheduler.concurrent-write", "true", START),
      ).not.toThrow();
      writer.exec("release acceptance_writer");
    } finally {
      writer.close();
    }
  });

  it("creates every scheduler index during serialized database initialization", () => {
    const { directory, path } = fixture();
    const database = openDatabase(path);
    try {
      const names = database
        .prepare(
          `select name from sqlite_master
           where type = 'index' and name in (
             'runtime_runs_scheduler_created_idx',
             'runtime_runs_scheduler_session_idx',
             'runtime_runs_scheduler_status_created_idx',
             'runtime_runs_scheduler_delegated_idx',
             'sessions_scheduler_parent_idx',
             'plan_step_claims_scheduler_run_idx'
           )
           order by name`,
        )
        .all()
        .map((row) => String(row.name));
      expect(names).toEqual([
        "plan_step_claims_scheduler_run_idx",
        "runtime_runs_scheduler_created_idx",
        "runtime_runs_scheduler_delegated_idx",
        "runtime_runs_scheduler_session_idx",
        "runtime_runs_scheduler_status_created_idx",
        "sessions_scheduler_parent_idx",
      ]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects malformed data and requests before opening any database", () => {
    const open = vi.fn();
    for (const databasePath of ["relative.sqlite", "", "C:\\invalid\0.sqlite"])
      expect(() =>
        createSchedulerWorkerRuntime({ kind: SCHEDULER_WORKER_KIND, databasePath }, open),
      ).toThrow("Invalid scheduler worker");
    const runtime = createSchedulerWorkerRuntime(
      { kind: SCHEDULER_WORKER_KIND, databasePath: resolve("unused.sqlite") },
      open,
    );
    runtimes.push(runtime);
    for (const request of [
      { id: 0, operation: "list", input: undefined, invalidate: false },
      { id: 1, operation: "write", invalidate: false },
      { id: 2, operation: "list", input: { search: "x".repeat(201) }, invalidate: false },
      { id: 3, operation: "detail", runId: { databasePath: "ignored" }, invalidate: false },
      { id: 4, operation: "list", input: undefined },
    ])
      expect(runtime.handle(request as SchedulerWorkerRequest)).toMatchObject({ ok: false });
    expect(open).not.toHaveBeenCalled();
  });

  it("retains the original main entry while emitting a deterministic packaged worker entry", () => {
    const config = readFileSync(resolve("electron.vite.config.ts"), "utf8");
    expect(config).toContain('index: resolve(__dirname, "src/main/index.ts")');
    expect(config).toMatch(
      /"task-scheduler-worker":\s*resolve\(\s*__dirname,\s*"src\/main\/scheduler\/task-scheduler-worker\.ts",?\s*\)/,
    );
    expect(config).toContain('entryFileNames: "[name].js"');
  });
});
