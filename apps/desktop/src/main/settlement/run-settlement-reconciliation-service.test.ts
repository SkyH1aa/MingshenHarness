import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunSettlementQueueEvidence } from "../../shared/run-settlement-recovery";
import type { RuntimeRunView } from "../../shared/runtime";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { RunSettlementReconciliationService } from "./run-settlement-reconciliation-service";
import {
  type RunSettlementRecoveryInput,
  RunSettlementRecoveryService,
} from "./run-settlement-recovery-service";
import { type RunSettlementEffectObserver, RunSettlementService } from "./run-settlement-service";
import { SqliteRunSettlementStore } from "./sqlite-run-settlement-store";

const databases = new Set<DatabaseSync>();

const settledEffectObserver: RunSettlementEffectObserver = {
  observe: (_runId, domain) => ({
    state: "settled",
    refs: [`fixture:${domain}:settled`],
  }),
};

function runtimeView(patch: Partial<RuntimeRunView> = {}): RuntimeRunView {
  return {
    runId: "run",
    sessionId: "session",
    status: "completed",
    source: "fixture",
    createdAt: "2026-01-01T00:00:00.000Z",
    startedAt: "2026-01-01T00:00:01.000Z",
    updatedAt: "2026-01-01T00:00:02.000Z",
    completedAt: "2026-01-01T00:00:02.000Z",
    terminalReason: "Fixture completed.",
    policyRevision: "",
    delegatedRunId: null,
    lastEventId: 0,
    ...patch,
  };
}

function queueEvidence(
  state: RunSettlementQueueEvidence["state"] = "dispatch_unknown",
): RunSettlementQueueEvidence {
  return {
    state,
    itemId: state === "none" ? null : "queue-item",
    requestId: state === "dispatch_unknown" ? "dispatch-request" : null,
    startedAt: state === "dispatch_unknown" ? "2026-01-01T00:00:01.000Z" : null,
    acceptedAt: null,
    runId: null,
  };
}

function automaticRetryFixture(runtimeStatus: "completed" | "failed" = "failed") {
  const database = openDatabase(":memory:");
  databases.add(database);
  const time = "2026-01-01T00:00:00.000Z";
  database.exec(`
    insert into sessions(
      id, title, permission_mode, created_at, updated_at, last_opened_at
    ) values ('session', 'Automatic retry fixture', 'request_approval',
      '${time}', '${time}', '${time}');
    insert into runtime_runs(
      id, session_id, status, source, created_at, updated_at, completed_at,
      terminal_reason
    ) values ('run', 'session', '${runtimeStatus}', 'fixture',
      '${time}', '${time}', '${time}', '${runtimeStatus} terminal');
  `);
  const settlements = new RunSettlementService(
    new SqliteRunSettlementStore(database),
    () => new Date(time),
    settledEffectObserver,
  );
  settlements.begin({ runId: "run", sessionId: "session", intendedTerminalStatus: "failed" });
  settlements.advanceThrough("run", "checkpoint_settled");
  const recovery = new RunSettlementRecoveryService(database, settlements);
  const recoverCompletions = vi.fn();
  const run = runtimeView({
    runId: "run",
    sessionId: "session",
    status: runtimeStatus,
    completedAt: time,
    terminalReason: `${runtimeStatus} terminal`,
  });
  const service = new RunSettlementReconciliationService(
    settlements,
    recovery,
    new Repository(database),
    { getRun: () => run },
    {
      getRun: () => run,
      setSessionTerminal: (sessionId, status) => {
        database.prepare("update sessions set status = ? where id = ?").run(status, sessionId);
      },
      inspectQueue: () => queueEvidence("none"),
      cleanupAcceptedQueue: () => "none",
    },
    recoverCompletions,
  );
  return { recoverCompletions, recovery, service, settlements };
}

async function fixture() {
  const database = openDatabase(":memory:");
  databases.add(database);
  const time = "2026-01-01T00:00:00.000Z";
  database.exec(`
    insert into sessions(
      id, title, permission_mode, created_at, updated_at, last_opened_at
    ) values ('session', 'Recovery fixture', 'request_approval',
      '${time}', '${time}', '${time}');
    insert into runtime_runs(
      id, session_id, status, source, created_at, updated_at, completed_at,
      terminal_reason
    ) values ('run', 'session', 'completed', 'fixture',
      '${time}', '${time}', '${time}', 'Fixture completed.');
  `);
  const settlements = new RunSettlementService(
    new SqliteRunSettlementStore(database),
    () => new Date("2026-01-01T00:00:00.000Z"),
    settledEffectObserver,
  );
  settlements.begin({ runId: "run", sessionId: "session" });
  settlements.advanceThrough("run", "checkpoint_settled");
  const recovery = new RunSettlementRecoveryService(database, settlements);
  const queue = queueEvidence();
  const confirmQueueDispatchNotSent = vi.fn(() => {
    queue.state = "ready";
    queue.requestId = null;
    queue.startedAt = null;
    return "released" as const;
  });
  const recoveryInput: RunSettlementRecoveryInput = {
    getRun: () => runtimeView(),
    setSessionTerminal: (sessionId, status) => {
      database.prepare("update sessions set status = ? where id = ?").run(status, sessionId);
    },
    inspectQueue: () => ({ ...queue }),
    cleanupAcceptedQueue: () => "none",
    confirmQueueDispatchNotSent,
  };
  const initial = recovery.recover(recoveryInput);
  expect(initial).toMatchObject({ needsReconciliation: 1, settled: 0 });
  const repository = new Repository(database);
  const service = new RunSettlementReconciliationService(
    settlements,
    recovery,
    repository,
    { getRun: () => runtimeView() },
    recoveryInput,
  );
  return {
    service,
    settlements,
    confirmQueueDispatchNotSent,
    queue,
  };
}

afterEach(() => {
  for (const database of databases) database.close();
  databases.clear();
});

describe("RunSettlementReconciliationService", () => {
  it("lists every blocking settlement and prioritizes manual and terminal-stuck rows", () => {
    const database = openDatabase(":memory:");
    databases.add(database);
    const time = "2026-01-01T00:00:00.000Z";
    database.exec(`
      insert into sessions(
        id, title, permission_mode, created_at, updated_at, last_opened_at
      ) values ('session', 'Diagnostic fixture', 'request_approval',
        '${time}', '${time}', '${time}');
      insert into runtime_runs(
        id, session_id, status, source, created_at, updated_at, completed_at,
        terminal_reason
      ) values
        ('active-live', 'session', 'running', 'fixture', '${time}', '${time}', null, null),
        ('diagnostic-terminal', 'session', 'failed', 'fixture', '${time}', '${time}', '${time}', 'Timed out'),
        ('manual-needed', 'session', 'completed', 'fixture', '${time}', '${time}', '${time}', 'Completed');
    `);
    const settlements = new RunSettlementService(
      new SqliteRunSettlementStore(database),
      () => new Date(time),
      settledEffectObserver,
    );
    settlements.begin({ runId: "active-live", sessionId: "session" });
    settlements.begin({
      runId: "diagnostic-terminal",
      sessionId: "session",
      intendedTerminalStatus: "failed",
    });
    settlements.begin({
      runId: "manual-needed",
      sessionId: "session",
      intendedTerminalStatus: "completed",
    });
    const manual = settlements.get("manual-needed");
    if (!manual) throw new Error("Expected the manual settlement fixture.");
    settlements.markNeedsReconciliation({
      runId: manual.runId,
      expectedRevision: manual.revision,
      reason: "Fixture recovery requires an explicit decision.",
    });

    const runs = new Map(
      [
        runtimeView({ runId: "active-live", status: "running", completedAt: null }),
        runtimeView({ runId: "diagnostic-terminal", status: "failed" }),
        runtimeView({ runId: "manual-needed", status: "completed" }),
      ].map((run) => [run.runId, run]),
    );
    const recovery = new RunSettlementRecoveryService(database, settlements);
    const service = new RunSettlementReconciliationService(
      settlements,
      recovery,
      new Repository(database),
      {
        getRun: (runId) => {
          const run = runs.get(runId);
          if (!run) throw new Error(`Runtime run ${runId} was not found.`);
          return run;
        },
      },
      {
        getRun: (runId) => runs.get(runId) ?? null,
        setSessionTerminal: vi.fn(),
        inspectQueue: () => queueEvidence("none"),
        cleanupAcceptedQueue: () => "none",
      },
    );

    const firstPage = service.list({ limit: 1 });
    const [first] = firstPage.items;
    expect(firstPage).toMatchObject({ offset: 0, limit: 1, total: 3 });
    expect(first).toMatchObject({
      runId: "manual-needed",
      reconciliationState: "needs_reconciliation",
      canResume: true,
    });
    expect(service.list().items.map((item) => item.runId)).toEqual([
      "manual-needed",
      "diagnostic-terminal",
      "active-live",
    ]);
    expect(service.list({ limit: 1, offset: 1 }).items[0]).toMatchObject({
      runId: "diagnostic-terminal",
    });
    expect(service.list().items.find((item) => item.runId === "diagnostic-terminal")).toMatchObject(
      {
        reconciliationState: "active",
        runtimeStatus: "failed",
        canResume: false,
        canRetryAutomaticRecovery: true,
        blocker: expect.stringContaining("Automatic settlement has not completed"),
      },
    );
    expect(service.list().items.find((item) => item.runId === "active-live")).toMatchObject({
      reconciliationState: "active",
      runtimeStatus: "running",
      canResume: false,
      canRetryAutomaticRecovery: false,
    });
  });

  it("settles an unbound terminal run without invoking Goal completion recovery", () => {
    const { recoverCompletions, service } = automaticRetryFixture();

    const active = service.list().items[0];
    if (!active) throw new Error("Expected an active settlement.");
    expect(() => service.retry({ runId: "run", expectedRevision: active.revision + 1 })).toThrow(
      /revision/i,
    );
    expect(recoverCompletions).not.toHaveBeenCalled();

    const result = service.retry({
      runId: "run",
      expectedRevision: active.revision,
    });
    expect(recoverCompletions).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      outcome: "settled",
      settlement: {
        runId: "run",
        phase: "queue_settled",
        reconciliationState: "settled",
      },
    });
  });

  it("delegates a deferred Goal-bound retry to completion recovery for only the target run", () => {
    const { recoverCompletions, recovery, service, settlements } = automaticRetryFixture();
    const events: string[] = [];
    const deferred = {
      candidates: 1,
      settled: 0,
      needsReconciliation: 0,
      alreadySettled: 0,
      deferredForCompletion: 1,
    };
    const settled = {
      candidates: 1,
      settled: 1,
      needsReconciliation: 0,
      alreadySettled: 0,
      deferredForCompletion: 0,
    };
    const recoverRun = vi
      .spyOn(recovery, "recoverRun")
      .mockImplementationOnce(() => {
        events.push("effects");
        return deferred;
      })
      .mockImplementationOnce(() => {
        events.push("recheck");
        return settled;
      });
    recoverCompletions.mockImplementation((runId: string) => {
      events.push(`completion:${runId}`);
      settlements.advanceThrough("run", "runtime_settled", {
        intendedTerminalStatus: "failed",
        terminalReason: "failed terminal",
      });
      settlements.advanceThrough("run", "completion_settled");
      settlements.advanceThrough("run", "session_settled");
      settlements.advanceThrough("run", "queue_settled");
    });

    const active = service.list().items[0];
    if (!active) throw new Error("Expected an active settlement.");
    const result = service.retry({ runId: "run", expectedRevision: active.revision });

    expect(events).toEqual(["effects", "completion:run", "recheck"]);
    expect(recoverRun.mock.calls).toEqual([
      ["run", expect.any(Object)],
      ["run", expect.any(Object)],
    ]);
    expect(recoverCompletions).toHaveBeenCalledExactlyOnceWith("run");
    expect(result).toMatchObject({
      outcome: "settled",
      settlement: {
        runId: "run",
        phase: "queue_settled",
        reconciliationState: "settled",
      },
    });
  });

  it("does not invoke completion recovery when the terminal intent cannot be reconciled", () => {
    const { recoverCompletions, recovery, service } = automaticRetryFixture("completed");
    const active = service.list().items[0];
    if (!active) throw new Error("Expected an active settlement.");
    const recoverRun = vi.spyOn(recovery, "recoverRun");

    expect(active).toMatchObject({
      runtimeStatus: "completed",
      canRetryAutomaticRecovery: false,
    });
    expect(() => service.retry({ runId: "run", expectedRevision: active.revision })).toThrow(
      /reconciliation cannot upgrade failed to completed/i,
    );
    expect(recoverRun).not.toHaveBeenCalled();
    expect(recoverCompletions).not.toHaveBeenCalled();
  });

  it("keeps live and uncertain effects fail-closed during automatic retry", () => {
    const database = openDatabase(":memory:");
    databases.add(database);
    const time = "2026-01-01T00:00:00.000Z";
    database.exec(`
      insert into sessions(
        id, title, permission_mode, created_at, updated_at, last_opened_at
      ) values ('session', 'Fail closed fixture', 'request_approval',
        '${time}', '${time}', '${time}');
      insert into runtime_runs(
        id, session_id, status, source, created_at, updated_at, completed_at,
        terminal_reason
      ) values
        ('live', 'session', 'running', 'fixture', '${time}', '${time}', null, null),
        ('uncertain', 'session', 'failed', 'fixture',
          '${time}', '${time}', '${time}', 'Timed out');
    `);
    const settlements = new RunSettlementService(
      new SqliteRunSettlementStore(database),
      () => new Date(time),
      {
        observe: (runId) =>
          runId === "uncertain"
            ? {
                state: "blocked",
                blocker: "The command has no durable result evidence.",
              }
            : { state: "settled", refs: ["fixture:settled"] },
      },
    );
    settlements.begin({ runId: "live", sessionId: "session" });
    settlements.begin({
      runId: "uncertain",
      sessionId: "session",
      intendedTerminalStatus: "failed",
    });
    const runs = new Map([
      ["live", runtimeView({ runId: "live", status: "running", completedAt: null })],
      ["uncertain", runtimeView({ runId: "uncertain", status: "failed" })],
    ]);
    const recovery = new RunSettlementRecoveryService(database, settlements);
    const recoverCompletions = vi.fn();
    const service = new RunSettlementReconciliationService(
      settlements,
      recovery,
      new Repository(database),
      {
        getRun: (runId) => {
          const run = runs.get(runId);
          if (!run) throw new Error("Missing fixture run.");
          return run;
        },
      },
      {
        getRun: (runId) => runs.get(runId) ?? null,
        setSessionTerminal: vi.fn(),
        inspectQueue: () => queueEvidence("none"),
        cleanupAcceptedQueue: () => "none",
      },
      recoverCompletions,
    );

    const live = settlements.get("live");
    const uncertain = settlements.get("uncertain");
    if (!live || !uncertain) throw new Error("Expected fail-closed fixture settlements.");
    expect(() => service.retry({ runId: "live", expectedRevision: live.revision })).toThrow(
      /terminal|still running/i,
    );
    expect(() =>
      service.resolve({
        runId: "live",
        expectedRevision: live.revision,
        observedPhase: live.phase,
        reason: "This note must not replace the automatic settlement path.",
        confirmed: true,
      }),
    ).toThrow(/Only run settlements marked needs_reconciliation/);

    expect(
      service.retry({ runId: "uncertain", expectedRevision: uncertain.revision }),
    ).toMatchObject({
      outcome: "needs_reconciliation",
      settlement: {
        runId: "uncertain",
        reconciliationState: "needs_reconciliation",
        canRetryAutomaticRecovery: false,
      },
    });
    expect(settlements.get("uncertain")?.reconciliationReason).toContain(
      "no durable result evidence",
    );
    expect(recoverCompletions).not.toHaveBeenCalled();
  });

  it("does not let a resolution note clear a blocked effect", async () => {
    const database = openDatabase(":memory:");
    databases.add(database);
    const time = "2026-01-01T00:00:00.000Z";
    database.exec(`
      insert into sessions(
        id, title, permission_mode, created_at, updated_at, last_opened_at
      ) values ('session', 'Blocked effect fixture', 'request_approval',
        '${time}', '${time}', '${time}');
      insert into runtime_runs(
        id, session_id, status, source, created_at, updated_at, completed_at,
        terminal_reason
      ) values ('run', 'session', 'completed', 'fixture',
        '${time}', '${time}', '${time}', 'Fixture completed.');
    `);
    const settlements = new RunSettlementService(
      new SqliteRunSettlementStore(database),
      () => new Date(time),
      {
        observe: () => ({
          state: "blocked",
          blocker: "The tool has no durable result message.",
        }),
      },
    );
    settlements.begin({ runId: "run", sessionId: "session" });
    expect(() =>
      settlements.advance({
        runId: "run",
        expectedRevision: 1,
        phase: "tools_settled",
      }),
    ).toThrow(/no durable result message/i);
    const blocked = settlements.get("run");
    if (!blocked) throw new Error("Expected the blocked settlement record.");
    const confirmQueueDispatchNotSent = vi.fn();
    const recovery = new RunSettlementRecoveryService(database, settlements);
    const service = new RunSettlementReconciliationService(
      settlements,
      recovery,
      new Repository(database),
      { getRun: () => runtimeView() },
      {
        getRun: () => runtimeView(),
        setSessionTerminal: vi.fn(),
        inspectQueue: () => queueEvidence("none"),
        cleanupAcceptedQueue: () => "none",
        confirmQueueDispatchNotSent,
      },
    );

    expect(() =>
      service.resolve({
        runId: "run",
        expectedRevision: blocked.revision,
        observedPhase: blocked.phase,
        reason: "I reviewed the logs and believe the tool completed successfully.",
        confirmed: true,
      }),
    ).toThrow(/no durable result message/i);
    expect(confirmQueueDispatchNotSent).not.toHaveBeenCalled();
    expect(settlements.get("run")).toMatchObject({
      phase: "pending_effects",
      reconciliationState: "needs_reconciliation",
      revision: blocked.revision,
    });
  });

  it("requires an exact not-sent confirmation for an unknown queue dispatch", async () => {
    const { service, settlements, confirmQueueDispatchNotSent } = await fixture();
    const [view] = service.list().items;
    expect(view).toMatchObject({
      phase: "session_settled",
      reconciliationState: "needs_reconciliation",
      requiresNotSentConfirmation: true,
      queue: {
        state: "dispatch_unknown",
        itemId: "queue-item",
        requestId: "dispatch-request",
      },
    });
    if (!view) throw new Error("Expected a reconciliation row.");

    expect(() =>
      service.resolve({
        runId: "run",
        expectedRevision: view.revision,
        observedPhase: view.phase,
        reason: "Checked provider records and confirmed no request was accepted.",
        confirmed: true,
      }),
    ).toThrow(/unknown queued dispatch/i);
    expect(() =>
      service.resolve({
        runId: "run",
        expectedRevision: view.revision,
        observedPhase: view.phase,
        reason: "Checked provider records and confirmed no request was accepted.",
        confirmed: true,
        queueDispatchNotSent: {
          itemId: "queue-item",
          requestId: "wrong-request",
          confirmed: true,
        },
      }),
    ).toThrow(/current head item/i);
    expect(confirmQueueDispatchNotSent).not.toHaveBeenCalled();
    expect(settlements.get("run")?.reconciliationState).toBe("needs_reconciliation");
  });

  it("releases the queue marker before resuming settlement and never replays", async () => {
    const { service, settlements, confirmQueueDispatchNotSent, queue } = await fixture();
    const [view] = service.list().items;
    if (!view) throw new Error("Expected a reconciliation row.");

    const result = service.resolve({
      runId: "run",
      expectedRevision: view.revision,
      observedPhase: view.phase,
      reason: "Checked provider records and confirmed no request was accepted.",
      confirmed: true,
      queueDispatchNotSent: {
        itemId: "queue-item",
        requestId: "dispatch-request",
        confirmed: true,
      },
    });

    expect(confirmQueueDispatchNotSent).toHaveBeenCalledExactlyOnceWith({
      sessionId: "session",
      itemId: "queue-item",
      requestId: "dispatch-request",
      ignoredSettlementRunId: "run",
      confirmed: true,
      reason: "Checked provider records and confirmed no request was accepted.",
    });
    expect(queue.state).toBe("ready");
    expect(result.outcome).toBe("settled");
    expect(result.settlement.queue.state).toBe("ready");
    expect(settlements.get("run")).toMatchObject({
      phase: "queue_settled",
      reconciliationState: "settled",
    });
  });

  it("rejects a stale settlement revision before touching the unknown queue marker", async () => {
    const { service, settlements, confirmQueueDispatchNotSent, queue } = await fixture();
    const [view] = service.list().items;
    if (!view) throw new Error("Expected a reconciliation row.");

    expect(() =>
      service.resolve({
        runId: "run",
        expectedRevision: view.revision + 1,
        observedPhase: view.phase,
        reason: "Checked provider records and confirmed no request was accepted.",
        confirmed: true,
        queueDispatchNotSent: {
          itemId: "queue-item",
          requestId: "dispatch-request",
          confirmed: true,
        },
      }),
    ).toThrow(/revision/i);
    expect(confirmQueueDispatchNotSent).not.toHaveBeenCalled();
    expect(queue.state).toBe("dispatch_unknown");
    expect(settlements.get("run")?.reconciliationState).toBe("needs_reconciliation");

    const [retry] = service.list().items;
    if (!retry) throw new Error("Expected the reconciliation row to remain.");
    const result = service.resolve({
      runId: "run",
      expectedRevision: retry.revision,
      observedPhase: retry.phase,
      reason: "Retry after confirming the queue dispatch was never sent.",
      confirmed: true,
      queueDispatchNotSent: {
        itemId: "queue-item",
        requestId: "dispatch-request",
        confirmed: true,
      },
    });
    expect(result.outcome).toBe("settled");
    expect(confirmQueueDispatchNotSent).toHaveBeenCalledOnce();
  });

  it("rejects a stale observed phase before touching the unknown queue marker", async () => {
    const { service, settlements, confirmQueueDispatchNotSent, queue } = await fixture();
    const [view] = service.list().items;
    if (!view) throw new Error("Expected a reconciliation row.");

    expect(() =>
      service.resolve({
        runId: "run",
        expectedRevision: view.revision,
        observedPhase: "runtime_settled",
        reason: "Checked provider records and confirmed no request was accepted.",
        confirmed: true,
        queueDispatchNotSent: {
          itemId: "queue-item",
          requestId: "dispatch-request",
          confirmed: true,
        },
      }),
    ).toThrow(/observed phase/i);
    expect(confirmQueueDispatchNotSent).not.toHaveBeenCalled();
    expect(queue.state).toBe("dispatch_unknown");
    expect(settlements.get("run")).toMatchObject({
      revision: view.revision,
      reconciliationState: "needs_reconciliation",
      phase: view.phase,
    });
  });
});
