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

function runtimeView(): RuntimeRunView {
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
    const [view] = service.list();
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
    const [view] = service.list();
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
    const [view] = service.list();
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

    const [retry] = service.list();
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
    const [view] = service.list();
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
