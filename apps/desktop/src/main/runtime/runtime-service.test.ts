import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, SessionMessage, SessionView } from "../../shared/domain";
import * as runtimeLog from "../diagnostics/runtime-log";
import type { Repository } from "../storage/repository";
import { DATABASE_SCHEMA_VERSION } from "../storage/schema-version";
import {
  RUN_SETTLEMENTS_MIGRATION_SQL,
  RUN_WITHOUT_SETTLEMENT_RECONCILIATION_REASON,
} from "../storage/upgrade-schema-v13";
import {
  MIGRATION_RUNTIME_V11,
  RuntimeCursorExpiredError,
  RuntimeIdempotencyConflictError,
  RuntimeNotFoundError,
  RuntimeService,
  RuntimeValidationError,
} from "./runtime-service";

const databases: DatabaseSync[] = [];

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function fixture(
  options: {
    now?: () => Date;
    messages?: SessionMessage[];
    eventRetentionDays?: number;
    eventRetentionBytes?: number;
    settlementLedger?: boolean;
  } = {},
): {
  database: DatabaseSync;
  repository: Repository;
  runtime: RuntimeService;
} {
  const database = new DatabaseSync(":memory:");
  databases.push(database);
  database.exec(`
    create table sessions (id text primary key);
    insert into sessions(id) values ('session-1'), ('session-2');
  `);
  database.exec(MIGRATION_RUNTIME_V11);
  if (options.settlementLedger) database.exec(RUN_SETTLEMENTS_MIGRATION_SQL);
  database.exec(
    `pragma user_version = ${options.settlementLedger ? DATABASE_SCHEMA_VERSION : 11};`,
  );
  const sessions = new Map(
    ["session-1", "session-2"].map((id) => [
      id,
      {
        id,
        title: "Runtime fixture",
      } as SessionView,
    ]),
  );
  const repository = {
    getSession: (id: string) => sessions.get(id) ?? null,
    getMessages: () => {
      throw new Error("A runtime snapshot must not read all messages.");
    },
    messagePage: () => ({
      messages: options.messages ?? [],
      firstSeq: options.messages?.[0]?.seq ?? null,
      lastSeq: options.messages?.at(-1)?.seq ?? null,
      hasEarlier: false,
      hasLater: false,
      total: options.messages?.length ?? 0,
      truncatedMessageIds: [],
    }),
    listSessionTodos: () => [],
  } as unknown as Repository;
  return {
    database,
    repository,
    runtime: new RuntimeService(database, repository, options),
  };
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("RuntimeService", () => {
  it("accepts the current database and rejects unsupported schemas before touching runtime data", () => {
    const { database, repository } = fixture();
    database.exec(`pragma user_version = ${DATABASE_SCHEMA_VERSION}`);
    expect(() => new RuntimeService(database, repository)).not.toThrow();
    for (const unsupported of [10, DATABASE_SCHEMA_VERSION + 1]) {
      database.exec(`pragma user_version = ${unsupported}`);
      expect(() => new RuntimeService(database, repository)).toThrow(`received ${unsupported}`);
    }
  });

  it("replays a guidance receipt only for the run that received it", () => {
    const { runtime } = fixture();
    const { runId } = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "steer",
      requestHash: hash("steer"),
      source: "test",
    });
    const receipt = runtime.recordEvent({
      type: "run_steering_updated",
      sessionId: "session-1",
      state: { sessionId: "session-1", runId, messages: [], accepting: true },
    });
    expect(receipt.runId).toBe(runId);
    expect(runtime.listEvents({ runId }).events.at(-1)?.eventId).toBe(receipt.eventId);
    expect(runtime.listEvents({ runId: "other-run" }).events).toEqual([]);
  });

  it("records a safe diagnostic when a persisted event is unreadable", () => {
    const { database, runtime } = fixture();
    const report = vi.spyOn(runtimeLog, "recordRuntimeError").mockImplementation(() => undefined);
    try {
      const accepted = runtime.admitTurn({
        sessionId: "session-1",
        idempotencyKey: "damaged-event",
        requestHash: hash("damaged-event"),
        source: "test",
      });
      database
        .prepare("update runtime_events set payload_json = ? where run_id = ?")
        .run("{private fixture content", accepted.runId);
      const page = runtime.listEvents({ runId: accepted.runId });
      expect(page.events[0]?.event).toMatchObject({
        type: "runtime.status",
        status: "failed",
        reason: "Stored runtime event payload was unreadable.",
      });
      expect(report).toHaveBeenCalledWith(
        "runtime.events",
        "Stored runtime event payload was unreadable.",
        { operation: "event-read", code: "RUNTIME_EVENT_PAYLOAD_INVALID" },
      );
      expect(JSON.stringify(report.mock.calls)).not.toContain("private fixture content");
    } finally {
      report.mockRestore();
    }
  });

  it("admits a turn once and conflicts when a key is reused for different input", () => {
    const { database, runtime } = fixture();
    const notifications: Array<{ type: string; status?: string }> = [];
    const unsubscribe = runtime.subscribe((event) => notifications.push(event.event));
    const requestHash = hash("hello");
    try {
      const first = runtime.admitTurn({
        sessionId: "session-1",
        idempotencyKey: "turn-1",
        requestHash,
        source: "test",
        policyRevision: "policy-sha",
      });
      const duplicate = runtime.admitTurn({
        sessionId: "session-1",
        idempotencyKey: "turn-1",
        requestHash,
        source: "test",
      });

      expect(first.duplicate).toBe(false);
      expect(runtime.getRun(first.runId).policyRevision).toBe("policy-sha");
      expect(duplicate).toMatchObject({
        duplicate: true,
        runId: first.runId,
        turnId: first.turnId,
      });
      expect(runtime.findAcceptedTurn("session-1", "turn-1")).toMatchObject({
        runId: first.runId,
        requestHash,
        source: "test",
        duplicate: true,
      });
      expect(runtime.findAcceptedTurn("session-1", "missing")).toBeNull();
      expect(() =>
        runtime.admitTurn({
          sessionId: "session-1",
          idempotencyKey: "turn-1",
          requestHash: hash("different"),
          source: "test",
        }),
      ).toThrow(RuntimeIdempotencyConflictError);
      expect(notifications).toEqual([
        expect.objectContaining({ type: "runtime.status", status: "accepted" }),
      ]);
      expect(runtime.listEvents({ runId: first.runId }).events).toEqual([
        expect.objectContaining({ type: "runtime.status" }),
      ]);
      expect(
        database
          .prepare("select count(*) as count from runtime_events where run_id = ?")
          .get(first.runId)?.count,
      ).toBe(1);
    } finally {
      unsubscribe();
    }
  });

  it("commits an idempotent initial settlement row with a newly admitted turn", () => {
    const { database, runtime } = fixture({ settlementLedger: true });
    const requestHash = hash("settled-admission");
    const first = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "settled-turn",
      requestHash,
      source: "test",
    });
    const duplicate = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "settled-turn",
      requestHash,
      source: "test",
    });

    expect(duplicate).toMatchObject({
      duplicate: true,
      runId: first.runId,
      turnId: first.turnId,
    });
    expect(
      database
        .prepare(
          `select session_id, phase, intended_terminal_status,
                  reconciliation_state, revision, started_at, updated_at
           from run_settlements where run_id = ?`,
        )
        .get(first.runId),
    ).toEqual({
      session_id: "session-1",
      phase: "pending_effects",
      intended_terminal_status: "pending",
      reconciliation_state: "active",
      revision: 1,
      started_at: first.createdAt,
      updated_at: first.createdAt,
    });
    expect(database.prepare("select count(*) as count from run_settlements").get()?.count).toBe(1);
  });

  it("accounts for a schema-13 run implicitly created by a persisted event", () => {
    const { database, runtime } = fixture({ settlementLedger: true });

    runtime.recordEvent({
      type: "run_started",
      sessionId: "session-1",
      runId: "implicit-event-run",
    });

    expect(runtime.getRun("implicit-event-run")).toMatchObject({
      sessionId: "session-1",
      status: "running",
    });
    expect(
      database
        .prepare(
          `select session_id, phase, intended_terminal_status,
                  reconciliation_state, reconciliation_reason, terminal_reason,
                  revision, needs_reconciliation_at
           from run_settlements where run_id = ?`,
        )
        .get("implicit-event-run"),
    ).toMatchObject({
      session_id: "session-1",
      phase: "pending_effects",
      intended_terminal_status: "pending",
      reconciliation_state: "needs_reconciliation",
      reconciliation_reason: RUN_WITHOUT_SETTLEMENT_RECONCILIATION_REASON,
      terminal_reason: RUN_WITHOUT_SETTLEMENT_RECONCILIATION_REASON,
      revision: 1,
      needs_reconciliation_at: expect.any(String),
    });
    expect(
      database
        .prepare("select count(*) as count from run_settlements where run_id = ?")
        .get("implicit-event-run")?.count,
    ).toBe(1);
  });

  it("accounts for a schema-13 run implicitly created by a persisted control", () => {
    const { database, runtime } = fixture({ settlementLedger: true });

    runtime.recordControl("session-1", "implicit-control-run", "running", null);

    expect(runtime.getRun("implicit-control-run")).toMatchObject({
      sessionId: "session-1",
      status: "running",
    });
    expect(
      database
        .prepare(
          `select reconciliation_state, reconciliation_reason
           from run_settlements where run_id = ?`,
        )
        .get("implicit-control-run"),
    ).toEqual({
      reconciliation_state: "needs_reconciliation",
      reconciliation_reason: RUN_WITHOUT_SETTLEMENT_RECONCILIATION_REASON,
    });
  });

  it("rolls back an implicit run, event and settlement when accounting cannot be persisted", () => {
    const { database, runtime } = fixture({ settlementLedger: true });
    database.exec(`
      create trigger fail_runtime_settlement
      before insert on run_settlements
      begin
        select raise(abort, 'fixture settlement failure');
      end;
    `);

    expect(() =>
      runtime.recordEvent({
        type: "run_started",
        sessionId: "session-1",
        runId: "failed-implicit-run",
      }),
    ).toThrow("fixture settlement failure");
    expect(
      database.prepare("select 1 from runtime_runs where id = ?").get("failed-implicit-run"),
    ).toBeUndefined();
    expect(
      database.prepare("select 1 from runtime_events where run_id = ?").get("failed-implicit-run"),
    ).toBeUndefined();
    expect(
      database.prepare("select 1 from run_settlements where run_id = ?").get("failed-implicit-run"),
    ).toBeUndefined();
  });

  it("rejects cross-session events and controls before changing the run", () => {
    const { database, runtime } = fixture({ settlementLedger: true });
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "cross-session",
      requestHash: hash("cross-session"),
      source: "test",
    });
    const beforeRun = runtime.getRun(accepted.runId);
    const beforeEvents = database
      .prepare("select count(*) as count from runtime_events where run_id = ?")
      .get(accepted.runId)?.count;
    const beforeSettlement = database
      .prepare("select * from run_settlements where run_id = ?")
      .get(accepted.runId);

    expect(() =>
      runtime.recordEvent({
        type: "run_started",
        sessionId: "session-2",
        runId: accepted.runId,
      }),
    ).toThrow(RuntimeValidationError);
    expect(() =>
      runtime.recordControl("session-2", accepted.runId, "running", "wrong session"),
    ).toThrow(RuntimeValidationError);

    expect(runtime.getRun(accepted.runId)).toEqual(beforeRun);
    expect(
      database
        .prepare("select count(*) as count from runtime_events where run_id = ?")
        .get(accepted.runId)?.count,
    ).toBe(beforeEvents);
    expect(
      database.prepare("select * from run_settlements where run_id = ?").get(accepted.runId),
    ).toEqual(beforeSettlement);
  });

  it("commits the accepted event with the run and acceptance or rolls all of them back", () => {
    const { database, runtime } = fixture({ settlementLedger: true });
    const notifications: string[] = [];
    const unsubscribe = runtime.subscribe((event) => notifications.push(event.type));
    database.exec(`
      create trigger fail_runtime_event
      before insert on runtime_events
      begin
        select raise(abort, 'fixture runtime event failure');
      end;
    `);
    try {
      expect(() =>
        runtime.admitTurn({
          sessionId: "session-1",
          idempotencyKey: "atomic-turn",
          requestHash: hash("atomic"),
          source: "test",
        }),
      ).toThrow("fixture runtime event failure");
      expect(database.prepare("select count(*) as count from runtime_runs").get()?.count).toBe(0);
      expect(database.prepare("select count(*) as count from accepted_turns").get()?.count).toBe(0);
      expect(database.prepare("select count(*) as count from runtime_events").get()?.count).toBe(0);
      expect(database.prepare("select count(*) as count from run_settlements").get()?.count).toBe(
        0,
      );
      expect(notifications).toEqual([]);
    } finally {
      unsubscribe();
    }
  });

  it("persists lifecycle events, assigns per-run sequence numbers and infers terminal state", () => {
    const { runtime } = fixture();
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "turn-1",
      requestHash: hash("hello"),
      source: "test",
    });
    runtime.markPreparing(accepted.runId);
    runtime.recordEvent({
      type: "run_started",
      sessionId: "session-1",
      runId: accepted.runId,
    });
    runtime.recordEvent({
      type: "run_completed",
      sessionId: "session-1",
      runId: accepted.runId,
    });

    const run = runtime.getRun(accepted.runId);
    expect(run.status).toBe("completed");
    expect(run.completedAt).not.toBeNull();
    const page = runtime.listEvents({ sessionId: "session-1" });
    expect(page.events.map((entry) => entry.seq)).toEqual([1, 2, 3, 4]);
    expect(page.events.map((entry) => entry.event.type)).toEqual([
      "runtime.status",
      "runtime.status",
      "run_started",
      "run_completed",
    ]);
  });

  it("rolls back a lifecycle transition when its event cannot be persisted", () => {
    const { database, runtime } = fixture();
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "atomic-transition",
      requestHash: hash("atomic-transition"),
      source: "test",
    });
    const before = runtime.getRun(accepted.runId);
    const notifications: string[] = [];
    const unsubscribe = runtime.subscribe((event) => notifications.push(event.type));
    database.exec(`
      create trigger fail_transition_event
      before insert on runtime_events
      begin
        select raise(abort, 'fixture transition event failure');
      end;
    `);
    try {
      expect(() => runtime.markPreparing(accepted.runId)).toThrow(
        "fixture transition event failure",
      );
      expect(runtime.getRun(accepted.runId)).toEqual(before);
      expect(runtime.listEvents({ runId: accepted.runId }).events).toHaveLength(1);
      expect(notifications).toEqual([]);
    } finally {
      unsubscribe();
    }
  });

  it("does not duplicate a lifecycle event when a terminal run is transitioned again", () => {
    const { runtime } = fixture();
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "terminal-no-duplicate",
      requestHash: hash("terminal-no-duplicate"),
      source: "test",
    });
    const completed = runtime.transitionRun(accepted.runId, "completed", "Completed.");
    const notificationCount = runtime.listEvents({ runId: accepted.runId }).events.length;
    const notifications: string[] = [];
    const unsubscribe = runtime.subscribe((event) => notifications.push(event.type));
    try {
      expect(runtime.transitionRun(accepted.runId, "failed", "Late failure.")).toEqual(completed);
      expect(runtime.listEvents({ runId: accepted.runId }).events).toHaveLength(notificationCount);
      expect(notifications).toEqual([]);
    } finally {
      unsubscribe();
    }
  });

  it("bounds an oversized lifecycle event without changing the terminal run state", () => {
    const { runtime } = fixture();
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "oversized-transition",
      requestHash: hash("oversized-transition"),
      source: "test",
    });
    const reason = "x".repeat(1024 * 1024 + 1);
    const completed = runtime.transitionRun(accepted.runId, "completed", reason);
    const event = runtime.listEvents({ runId: accepted.runId }).events.at(-1);

    expect(completed).toMatchObject({ status: "completed", terminalReason: reason });
    expect(event?.event).toMatchObject({
      type: "runtime.status",
      status: "completed",
      reason:
        "OVERSIZED_EVENT_OMITTED: runtime.status event omitted from runtime replay; use the session snapshot.",
    });
    expect((JSON.stringify(event?.event) ?? "").length).toBeLessThan(1024 * 1024);
  });

  it("persists bounded policy denial metadata without replacing the admission revision", () => {
    const { runtime } = fixture();
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "policy-denial-turn",
      requestHash: hash("policy-denial"),
      source: "test",
      policyRevision: "admission-policy-revision",
    });
    runtime.transitionRun(accepted.runId, "running", null);
    const run = runtime.recordPolicyDenial(accepted.runId, {
      revision: "r".repeat(300),
      code: "c".repeat(180),
      reason: "reason".repeat(1_000),
      scope: "s".repeat(300),
      sources: Array.from({ length: 20 }, (_, index) => ({
        layer: index % 2 ? "user" : "machine",
        revision: "source-revision",
        decision: "deny",
        reason: "source-reason".repeat(200),
        path: `C:\\policies\\${index}\\`.padEnd(1_500, "x"),
      })),
    });

    expect(run.status).toBe("running");
    expect(run.policyRevision).toBe("admission-policy-revision");
    expect(run.lastPolicyDenial).toMatchObject({
      revision: "r".repeat(240),
      code: "c".repeat(120),
      scope: "s".repeat(240),
    });
    expect(run.lastPolicyDenial?.reason).toHaveLength(4_096);
    expect(run.lastPolicyDenial?.sources).toHaveLength(16);
    expect(run.lastPolicyDenial?.sources[0]?.reason).toHaveLength(1_024);
    expect(run.lastPolicyDenial?.sources[0]?.path).toHaveLength(1_024);

    const event = runtime.listEvents({ runId: accepted.runId }).events.at(-1);
    expect(event).toMatchObject({
      type: "runtime.policy_denied",
      event: {
        type: "runtime.policy_denied",
        sessionId: "session-1",
        runId: accepted.runId,
        denial: run.lastPolicyDenial,
      },
    });
  });

  it("keeps the latest policy denial in the run snapshot after event retention removes its event", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const { runtime } = fixture({ now: () => now, eventRetentionDays: 1 });
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "retained-policy-denial",
      requestHash: hash("retained-policy-denial"),
      source: "test",
    });
    runtime.recordPolicyDenial(accepted.runId, {
      revision: "policy-revision",
      code: "POLICY_BLOCKED",
      reason: "Managed policy denied the operation.",
      scope: "tool.execute",
      sources: [],
    });
    const persisted = runtime.getRun(accepted.runId).lastPolicyDenial;

    now = new Date("2026-01-03T00:00:00.000Z");
    runtime.cleanup();

    expect(runtime.listEvents().events).toEqual([]);
    expect(runtime.getRun(accepted.runId).lastPolicyDenial).toEqual(persisted);
  });

  it("rejects policy denial metadata for a missing run without recreating it", () => {
    const { database, runtime } = fixture();

    expect(() =>
      runtime.recordPolicyDenial("missing-run", {
        revision: "policy-revision",
        code: "POLICY_BLOCKED",
        reason: "Managed policy denied the operation.",
        scope: "tool.execute",
      }),
    ).toThrow(RuntimeNotFoundError);
    expect(
      database.prepare("select 1 from runtime_runs where id = ?").get("missing-run"),
    ).toBeUndefined();
    expect(
      database.prepare("select 1 from runtime_events where run_id = ?").get("missing-run"),
    ).toBeUndefined();
  });

  it("adds the policy denial column to an existing schema 11 database in place", () => {
    const { database, repository } = fixture();
    database.exec("alter table runtime_runs drop column policy_denial_json");
    expect(
      (
        database.prepare("pragma table_info(runtime_runs)").all() as Array<Record<string, unknown>>
      ).some((column) => column.name === "policy_denial_json"),
    ).toBe(false);

    const repaired = new RuntimeService(database, repository);

    expect(
      (
        database.prepare("pragma table_info(runtime_runs)").all() as Array<Record<string, unknown>>
      ).some((column) => column.name === "policy_denial_json"),
    ).toBe(true);
    expect(database.prepare("pragma user_version").get()?.user_version).toBe(11);
    repaired.recordPolicyDenial(
      repaired.admitTurn({
        sessionId: "session-1",
        idempotencyKey: "repaired-schema-turn",
        requestHash: hash("repaired-schema"),
        source: "test",
      }).runId,
      {
        revision: "policy-revision",
        code: "POLICY_BLOCKED",
        reason: "Managed policy denied the operation.",
        scope: "tool.execute",
      },
    );
  });

  it("keeps the first terminal state and does not revive it from late events", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const { runtime } = fixture({ now: () => now });
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "terminal-turn",
      requestHash: hash("terminal"),
      source: "test",
    });
    runtime.markPreparing(accepted.runId);
    runtime.recordControl(accepted.sessionId, accepted.runId, "waiting_user", "Need input");
    expect(runtime.getRun(accepted.runId).status).toBe("waiting_user");

    runtime.recordEvent({
      type: "run_completed",
      sessionId: "session-1",
      runId: accepted.runId,
    });
    const completedAt = runtime.getRun(accepted.runId).completedAt;
    now = new Date("2026-01-01T00:05:00.000Z");
    runtime.recordEvent({
      type: "run_started",
      sessionId: "session-1",
      runId: accepted.runId,
    });
    runtime.recordEvent({
      type: "run_failed",
      sessionId: "session-1",
      runId: accepted.runId,
      error: "late failure",
    });
    runtime.recordControl(accepted.sessionId, accepted.runId, "running", "late resume");

    expect(runtime.getRun(accepted.runId)).toMatchObject({
      status: "completed",
      completedAt,
    });
  });

  it("keeps blocked_policy terminal when cleanup later emits run_failed", () => {
    const { runtime } = fixture();
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "blocked-turn",
      requestHash: hash("blocked"),
      source: "test",
    });
    runtime.transitionRun(accepted.runId, "running", null);
    const blocked = runtime.transitionRun(
      accepted.runId,
      "blocked_policy",
      "Managed policy denied the request.",
    );
    runtime.recordEvent({
      type: "run_failed",
      sessionId: accepted.sessionId,
      runId: accepted.runId,
      error: "Cleanup failed after policy denial.",
    });

    expect(runtime.getRun(accepted.runId)).toMatchObject({
      status: "blocked_policy",
      terminalReason: "Managed policy denied the request.",
      completedAt: blocked.completedAt,
    });
  });

  it("does not regress a running run back to accepted or preparing", () => {
    const { runtime } = fixture();
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "monotonic-turn",
      requestHash: hash("monotonic"),
      source: "test",
    });
    runtime.markPreparing(accepted.runId);
    runtime.transitionRun(accepted.runId, "running", null);
    runtime.markPreparing(accepted.runId);
    runtime.recordControl(accepted.sessionId, accepted.runId, "accepted", "late admission");

    expect(runtime.getRun(accepted.runId).status).toBe("running");
  });

  it("keeps waiting states until an explicit control transition", () => {
    const { runtime } = fixture();
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "waiting-state-turn",
      requestHash: hash("waiting-state"),
      source: "test",
    });
    runtime.markPreparing(accepted.runId);
    runtime.transitionRun(accepted.runId, "waiting_approval", "Approval required.");

    runtime.recordEvent({
      type: "activity",
      activity: {
        id: "parallel-activity",
        sessionId: accepted.sessionId,
        runId: accepted.runId,
        toolName: "read_file",
        kind: "read",
        title: "Parallel read",
        detail: "Another tool remains active.",
        status: "running",
        startedAt: "2026-01-01T00:00:00.000Z",
        completedAt: null,
        durationMs: null,
        fileChange: null,
      },
    });
    expect(runtime.getRun(accepted.runId).status).toBe("waiting_approval");

    runtime.recordControl(accepted.sessionId, accepted.runId, "waiting_user", "Need input.");
    runtime.recordEvent({
      type: "assistant_delta",
      sessionId: accepted.sessionId,
      runId: accepted.runId,
      text: "temporary output",
    });
    expect(runtime.getRun(accepted.runId).status).toBe("waiting_user");

    runtime.transitionRun(accepted.runId, "running", null);
    expect(runtime.getRun(accepted.runId).status).toBe("running");
  });

  it("preserves terminal state when an oversized late event falls back to control replay", () => {
    const { runtime } = fixture();
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "oversized-turn",
      requestHash: hash("oversized"),
      source: "test",
    });
    runtime.recordEvent({
      type: "run_completed",
      sessionId: "session-1",
      runId: accepted.runId,
    });

    runtime.recordEvent({
      type: "run_failed",
      sessionId: "session-1",
      runId: accepted.runId,
      error: "x".repeat(1_100_000),
    });

    expect(runtime.getRun(accepted.runId).status).toBe("completed");
    expect(runtime.listEvents({ runId: accepted.runId }).events.at(-1)?.event).toMatchObject({
      type: "runtime.status",
      status: "completed",
    });
  });

  it("keeps token deltas transient while preserving replayable committed messages", () => {
    const { runtime } = fixture();
    const notifications: Array<{ eventId: number | null; type: string }> = [];
    const unsubscribe = runtime.subscribe((event) =>
      notifications.push({ eventId: event.eventId, type: event.type }),
    );
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "turn-1",
      requestHash: hash("hello"),
      source: "test",
    });
    const delta = runtime.recordEvent({
      type: "assistant_delta",
      sessionId: "session-1",
      runId: accepted.runId,
      text: "temporary",
    });
    try {
      expect(delta.eventId).toBeNull();
      expect(notifications).toContainEqual({ eventId: null, type: "assistant_delta" });
      expect(runtime.listEvents().events).toEqual([
        expect.objectContaining({
          runId: accepted.runId,
          type: "runtime.status",
          event: expect.objectContaining({ status: "accepted" }),
        }),
      ]);
    } finally {
      unsubscribe();
    }
  });

  it("derives session and run identity from activity events", () => {
    const { runtime } = fixture();
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "activity-turn",
      requestHash: hash("activity"),
      source: "test",
    });
    const envelope = runtime.recordEvent({
      type: "activity",
      activity: {
        id: "activity-1",
        sessionId: "session-1",
        runId: accepted.runId,
        toolName: "read_file",
        kind: "read",
        title: "Read fixture",
        detail: "Fixture detail",
        status: "completed",
        startedAt: "2026-01-01T00:00:00.000Z",
        completedAt: "2026-01-01T00:00:01.000Z",
        durationMs: 1_000,
        fileChange: null,
      },
    });

    expect(envelope).toMatchObject({
      sessionId: "session-1",
      runId: accepted.runId,
      type: "activity",
    });
    expect(runtime.listEvents({ runId: accepted.runId }).events).toContainEqual(envelope);
  });

  it("pages runs with identical update times using a stable tie-breaker", () => {
    const { runtime } = fixture({ now: () => new Date("2026-01-01T00:00:00.000Z") });
    const expected = new Set<string>();
    for (let index = 0; index < 7; index += 1) {
      expected.add(
        runtime.admitTurn({
          sessionId: "session-1",
          idempotencyKey: `run-page-${index}`,
          requestHash: hash(`request-${index}`),
          source: "test",
        }).runId,
      );
    }
    const found = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = runtime.listRunsPage("session-1", {
        limit: 2,
        ...(cursor ? { cursor } : {}),
      });
      expect(page.runs.length).toBeLessThanOrEqual(2);
      for (const run of page.runs) {
        expect(found.has(run.runId)).toBe(false);
        found.add(run.runId);
        expect(runtime.getRun(run.runId).runId).toBe(run.runId);
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(found).toEqual(expected);
    expect(() => runtime.listRunsPage("session-1", { cursor: "not-valid" })).toThrow(
      "Invalid run page cursor.",
    );
  });

  it("checks for a run at or after a timestamp with a bounded fail-closed query", () => {
    const createdAt = "2026-01-01T00:00:00.000Z";
    const { runtime } = fixture({ now: () => new Date(createdAt) });
    runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "run-since",
      requestHash: hash("run-since"),
      source: "test",
    });

    expect(runtime.hasRunSince("session-1", "2025-12-31T23:59:59.999Z")).toBe(true);
    expect(runtime.hasRunSince("session-1", createdAt)).toBe(true);
    expect(runtime.hasRunSince("session-1", "2026-01-01T00:00:00.001Z")).toBe(false);
    expect(runtime.hasRunSince("session-2", "2025-12-31T23:59:59.999Z")).toBe(false);
    expect(runtime.hasRunSince("", createdAt)).toBe(true);
    expect(runtime.hasRunSince("session-1", "not-a-timestamp")).toBe(true);
  });

  it("replays byte-bounded pages without skipping an oversized event", () => {
    const { runtime } = fixture();
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "byte-budget",
      requestHash: hash("byte-budget"),
      source: "test",
    });
    for (let index = 0; index < 3; index += 1) {
      runtime.recordEvent({
        type: "run_failed",
        sessionId: "session-1",
        runId: accepted.runId,
        error: "x".repeat(4096),
      });
    }
    const expected = runtime
      .listEvents({ runId: accepted.runId })
      .events.map((event) => event.eventId);
    const seen: Array<number | null> = [];
    let cursor = 0;
    let hasMore = true;
    while (hasMore) {
      const page = runtime.listEvents({ runId: accepted.runId, after: cursor, maxBytes: 512 });
      expect(page.events).toHaveLength(1);
      seen.push(...page.events.map((event) => event.eventId));
      cursor = page.cursor;
      hasMore = page.hasMore;
    }
    expect(seen).toEqual(expected);
  });

  it("reports an expired cursor after retention removes the beginning of the log", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const { runtime } = fixture({ now: () => now });
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "turn-1",
      requestHash: hash("hello"),
      source: "test",
    });
    runtime.recordEvent({
      type: "run_started",
      sessionId: "session-1",
      runId: accepted.runId,
    });
    const firstCursor = runtime.listEvents().events[0]?.eventId ?? 0;
    runtime.recordEvent({
      type: "usage",
      sessionId: "session-1",
      runId: accepted.runId,
      inputTokens: 1,
      outputTokens: 1,
      totalTokens: 2,
    });
    now = new Date("2026-03-01T00:00:00.000Z");
    runtime.recordEvent({
      type: "run_completed",
      sessionId: "session-1",
      runId: accepted.runId,
    });
    runtime.cleanup();

    expect(firstCursor).toBeGreaterThan(0);
    expect(runtime.listEvents().events.map((entry) => [entry.eventId, entry.createdAt])).toEqual([
      [4, now.toISOString()],
    ]);
    expect(() => runtime.listEvents({ after: firstCursor })).toThrow(RuntimeCursorExpiredError);
  });

  it("protects events for incomplete settlements from age retention", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const { database, runtime } = fixture({
      now: () => now,
      eventRetentionDays: 1,
      settlementLedger: true,
    });
    const incomplete = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "retention-incomplete",
      requestHash: hash("retention-incomplete"),
      source: "test",
    });
    const settled = runtime.admitTurn({
      sessionId: "session-2",
      idempotencyKey: "retention-settled",
      requestHash: hash("retention-settled"),
      source: "test",
    });
    database
      .prepare(
        `update run_settlements
         set phase = 'queue_settled',
             intended_terminal_status = 'completed',
             reconciliation_state = 'settled',
             settled_at = ?,
             updated_at = ?
         where run_id = ?`,
      )
      .run(now.toISOString(), now.toISOString(), settled.runId);

    now = new Date("2026-01-03T00:00:00.000Z");
    runtime.cleanup();

    expect(
      database
        .prepare("select count(*) as count from runtime_events where run_id = ?")
        .get(incomplete.runId)?.count,
    ).toBe(1);
    expect(
      database
        .prepare("select count(*) as count from runtime_events where run_id = ?")
        .get(settled.runId)?.count,
    ).toBe(0);
  });

  it("prunes only eligible rows when incomplete settlement evidence exceeds the byte budget", () => {
    const { database, runtime } = fixture({
      eventRetentionBytes: 8 * 1024 * 1024,
      settlementLedger: true,
    });
    const incomplete = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "byte-retention-incomplete",
      requestHash: hash("byte-retention-incomplete"),
      source: "test",
    });
    const settled = runtime.admitTurn({
      sessionId: "session-2",
      idempotencyKey: "byte-retention-settled",
      requestHash: hash("byte-retention-settled"),
      source: "test",
    });
    database
      .prepare(
        `update run_settlements
         set phase = 'queue_settled',
             intended_terminal_status = 'completed',
             reconciliation_state = 'settled',
             settled_at = ?,
             updated_at = ?
         where run_id = ?`,
      )
      .run(new Date().toISOString(), new Date().toISOString(), settled.runId);
    const insert = database.prepare(
      `insert into runtime_events(
        session_id, run_id, seq, type, payload_json, byte_size, created_at
      ) values(?,?,?,?,?,?,?)`,
    );
    const createdAt = new Date().toISOString();
    for (let index = 0; index < 9; index += 1) {
      insert.run(
        "session-2",
        settled.runId,
        10 + index,
        "runtime.status",
        JSON.stringify({ type: "runtime.status", padding: "x".repeat(1024 * 1024) }),
        1024 * 1024,
        createdAt,
      );
    }

    runtime.cleanup();

    expect(
      database
        .prepare("select count(*) as count from runtime_events where run_id = ?")
        .get(incomplete.runId)?.count,
    ).toBe(1);
    expect(
      database
        .prepare("select count(*) as count from runtime_events where run_id = ?")
        .get(settled.runId)?.count,
    ).toBe(0);
  });

  it("reports an expired cursor when retention removes the complete event log", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const { runtime } = fixture({ now: () => now });
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "turn-1",
      requestHash: hash("hello"),
      source: "test",
    });
    runtime.recordEvent({
      type: "run_started",
      sessionId: "session-1",
      runId: accepted.runId,
    });
    const cursor = runtime.listEvents().cursor;

    now = new Date("2026-03-01T00:00:00.000Z");
    runtime.cleanup();

    expect(runtime.listEvents().events).toEqual([]);
    expect(() => runtime.listEvents({ after: cursor })).toThrow(RuntimeCursorExpiredError);
  });

  it("reports an expired filtered cursor when one run's events are removed", () => {
    const { database, runtime } = fixture();
    const first = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "filtered-first",
      requestHash: hash("filtered-first"),
      source: "test",
    });
    const second = runtime.admitTurn({
      sessionId: "session-2",
      idempotencyKey: "filtered-second",
      requestHash: hash("filtered-second"),
      source: "test",
    });
    runtime.recordEvent({
      type: "run_started",
      sessionId: first.sessionId,
      runId: first.runId,
    });
    const secondStarted = runtime.recordEvent({
      type: "run_started",
      sessionId: second.sessionId,
      runId: second.runId,
    });
    runtime.recordEvent({
      type: "run_completed",
      sessionId: first.sessionId,
      runId: first.runId,
    });

    database.prepare("delete from runtime_events where run_id = ?").run(first.runId);

    expect(() => runtime.listEvents({ runId: first.runId, after: 2 })).toThrow(
      RuntimeCursorExpiredError,
    );
    expect(() => runtime.listEvents({ sessionId: first.sessionId, after: 2 })).toThrow(
      RuntimeCursorExpiredError,
    );
    expect(runtime.listEvents({ runId: second.runId, after: 2 }).events).toEqual([secondStarted]);
  });

  it("accepts a filtered cursor after the latest run event", () => {
    const { runtime } = fixture();
    const first = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "filtered-latest-first",
      requestHash: hash("filtered-latest-first"),
      source: "test",
    });
    const second = runtime.admitTurn({
      sessionId: "session-2",
      idempotencyKey: "filtered-latest-second",
      requestHash: hash("filtered-latest-second"),
      source: "test",
    });
    runtime.recordEvent({
      type: "run_started",
      sessionId: first.sessionId,
      runId: first.runId,
    });
    runtime.recordEvent({
      type: "run_started",
      sessionId: second.sessionId,
      runId: second.runId,
    });
    const latest = runtime.recordEvent({
      type: "run_completed",
      sessionId: first.sessionId,
      runId: first.runId,
    });

    expect(runtime.listEvents({ runId: first.runId, after: latest.eventId ?? 0 })).toEqual({
      events: [],
      cursor: latest.eventId,
      hasMore: false,
    });
  });

  it("reports an expired filtered cursor when an earlier run event was removed", () => {
    const { database, runtime } = fixture();
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "filtered-middle",
      requestHash: hash("filtered-middle"),
      source: "test",
    });
    const first = runtime.recordEvent({
      type: "run_started",
      sessionId: accepted.sessionId,
      runId: accepted.runId,
    });
    runtime.recordEvent({
      type: "run_completed",
      sessionId: accepted.sessionId,
      runId: accepted.runId,
    });

    database.prepare("delete from runtime_events where event_id = ?").run(first.eventId);

    expect(() => runtime.listEvents({ runId: accepted.runId, after: 0 })).toThrow(
      RuntimeCursorExpiredError,
    );
  });

  it("recovers unfinished runs as interrupted without replaying them", () => {
    const { runtime } = fixture();
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "turn-1",
      requestHash: hash("hello"),
      source: "test",
    });
    runtime.markPreparing(accepted.runId);

    expect(runtime.recoverInterruptedRuns()).toBe(1);
    expect(runtime.getRun(accepted.runId)).toMatchObject({
      status: "interrupted",
      terminalReason: "Application restarted before the run settled.",
    });
    expect(runtime.recoverInterruptedRuns()).toBe(0);
  });

  it("creates conservative accounting before restart recovery interrupts an untracked run", () => {
    const { database, runtime } = fixture({ settlementLedger: true });
    const createdAt = "2026-01-01T00:00:00.000Z";
    database
      .prepare(
        `insert into runtime_runs (
           id, session_id, status, source, created_at, started_at, updated_at
         ) values (?, ?, 'running', 'legacy-event', ?, ?, ?)`,
      )
      .run("untracked-restart-run", "session-1", createdAt, createdAt, createdAt);

    expect(runtime.recoverInterruptedRuns()).toBe(1);

    expect(runtime.getRun("untracked-restart-run")).toMatchObject({
      status: "interrupted",
      terminalReason: "Application restarted before the run settled.",
    });
    expect(
      database
        .prepare(
          `select phase, intended_terminal_status, reconciliation_state,
                  reconciliation_reason, terminal_reason, needs_reconciliation_at
           from run_settlements where run_id = ?`,
        )
        .get("untracked-restart-run"),
    ).toMatchObject({
      phase: "pending_effects",
      intended_terminal_status: "pending",
      reconciliation_state: "needs_reconciliation",
      reconciliation_reason: RUN_WITHOUT_SETTLEMENT_RECONCILIATION_REASON,
      terminal_reason: RUN_WITHOUT_SETTLEMENT_RECONCILIATION_REASON,
      needs_reconciliation_at: expect.any(String),
    });
    expect(runtime.listEvents({ runId: "untracked-restart-run" }).events).toEqual([
      expect.objectContaining({
        type: "runtime.recovered",
        event: expect.objectContaining({
          status: "interrupted",
          reason: "Application restarted before the run settled.",
        }),
      }),
    ]);
  });

  it("persists the delegated child run on its accepted parent run", () => {
    const { runtime } = fixture();
    const parent = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "parent-turn",
      requestHash: hash("parent"),
      source: "coordination",
    });
    expect(runtime.linkDelegatedRun(parent.runId, "child-run")).toMatchObject({
      runId: parent.runId,
      delegatedRunId: "child-run",
    });
    expect(runtime.getRun(parent.runId).delegatedRunId).toBe("child-run");
    expect(runtime.linkDelegatedRun(parent.runId, "child-run").delegatedRunId).toBe("child-run");
    expect(() => runtime.linkDelegatedRun(parent.runId, "different-child")).toThrow(
      /already linked/,
    );
  });

  it("persists UI-only runtime updates without changing the run state", () => {
    const { runtime } = fixture();
    const accepted = runtime.admitTurn({
      sessionId: "session-1",
      idempotencyKey: "ui-turn",
      requestHash: hash("ui"),
      source: "test",
    });
    runtime.recordEvent({
      type: "run_started",
      sessionId: "session-1",
      runId: accepted.runId,
    });
    runtime.recordEvent({
      type: "runtime_run_updated",
      sessionId: "session-1",
      runId: accepted.runId,
      run: runtime.getRun(accepted.runId),
    } as unknown as ChatStreamEvent);

    expect(runtime.getRun(accepted.runId).status).toBe("running");
    expect(runtime.listEvents({ runId: accepted.runId }).events.at(-1)?.type).toBe(
      "runtime_run_updated",
    );
  });

  it("returns the final persisted message and provider references in a snapshot", () => {
    const finalMessage: SessionMessage = {
      id: "final-message",
      sessionId: "session-1",
      seq: 1,
      role: "assistant",
      parts: [
        { type: "text", text: "Final answer" },
        {
          type: "responses_state",
          providerId: "provider-1",
          modelId: "model-1",
          endpointKey: "responses-primary",
          items: [
            {
              type: "reasoning",
              id: "reasoning-1",
              encrypted_content: "opaque-provider-reference",
            },
          ],
        },
        {
          type: "tool_result",
          callId: "call-1",
          output: "[large output retained separately]",
          isError: false,
          outcome: {
            status: "success",
            effect: "confirmed",
            retryable: false,
            codes: [],
            validation: { status: "validated", source: "builtin" },
            evidence: [
              {
                kind: "recovery",
                summary: "Full output is available through the host recovery reference.",
                digest: "sha256:fixture",
              },
            ],
          },
        },
      ],
      createdAt: "2026-01-01T00:00:02.000Z",
    };
    const { runtime } = fixture({ messages: [finalMessage] });

    expect(runtime.snapshot("session-1").messages).toEqual([finalMessage]);
  });

  it("reports host capability availability injected after construction", () => {
    const { runtime } = fixture();
    expect(runtime.capabilities()).toMatchObject({
      policy: false,
      taskClaims: false,
      officeReceipts: false,
    });
    runtime.setCapabilities({
      policy: true,
      taskClaims: true,
      officeReceipts: true,
    });
    expect(runtime.capabilities()).toMatchObject({
      policy: true,
      taskClaims: true,
      officeReceipts: true,
    });
  });
});
