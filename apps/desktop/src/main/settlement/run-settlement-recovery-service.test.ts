import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeRunView } from "../../shared/runtime";
import { openDatabase } from "../storage/database";
import {
  type RunSettlementRecoveryInput,
  RunSettlementRecoveryService,
} from "./run-settlement-recovery-service";
import { type RunSettlementEffectObserver, RunSettlementService } from "./run-settlement-service";
import { SqliteRunSettlementStore } from "./sqlite-run-settlement-store";

const roots = new Set<string>();

const settledEffectObserver: RunSettlementEffectObserver = {
  observe: (_runId, domain) => ({
    state: "settled",
    refs: [`fixture:${domain}:settled`],
  }),
};

async function fixture(
  status: RuntimeRunView["status"] = "completed",
  observer: RunSettlementEffectObserver = settledEffectObserver,
): Promise<{
  root: string;
  path: string;
  database: DatabaseSync;
  settlements: RunSettlementService;
}> {
  const root = await mkdtemp(join(tmpdir(), "mingshen-settlement-recovery-"));
  roots.add(root);
  const path = join(root, "recovery.sqlite");
  const database = openDatabase(path);
  const time = "2026-01-01T00:00:00.000Z";
  database.exec(`
    insert into sessions(
      id, title, permission_mode, created_at, updated_at, last_opened_at
    ) values ('session', 'Recovery fixture', 'request_approval',
      '${time}', '${time}', '${time}');
    insert into runtime_runs(
      id, session_id, status, source, created_at, updated_at, completed_at,
      terminal_reason
    ) values ('run', 'session', '${status}', 'fixture',
      '${time}', '${time}',
      ${status === "completed" ? `'${time}'` : "null"},
      ${status === "completed" ? "'Recovered terminal run.'" : "null"});
  `);
  const settlements = new RunSettlementService(
    new SqliteRunSettlementStore(database),
    () => new Date("2026-01-01T00:00:00.000Z"),
    observer,
  );
  return { root, path, database, settlements };
}

function runtimeView(
  status: RuntimeRunView["status"],
  runId = "run",
  sessionId = "session",
): RuntimeRunView {
  return {
    runId,
    sessionId,
    status,
    source: "fixture",
    createdAt: "2026-01-01T00:00:00.000Z",
    startedAt: "2026-01-01T00:00:01.000Z",
    updatedAt: "2026-01-01T00:00:02.000Z",
    completedAt: "2026-01-01T00:00:02.000Z",
    terminalReason: status === "completed" ? "Recovered terminal run." : null,
    policyRevision: "",
    delegatedRunId: null,
    lastEventId: 0,
  };
}

function queueEvidence(
  state: "none" | "ready" | "dispatch_accepted" | "dispatch_unknown",
  overrides: Partial<ReturnType<typeof emptyQueueEvidence>> = {},
) {
  return {
    ...emptyQueueEvidence(state),
    ...overrides,
  };
}

function emptyQueueEvidence(
  state: "none" | "ready" | "dispatch_accepted" | "dispatch_unknown" = "none",
) {
  return {
    state,
    itemId: state === "none" ? null : "queue-item",
    requestId: state === "ready" ? null : state === "none" ? null : "dispatch-request",
    startedAt: state === "ready" || state === "none" ? null : "2026-01-01T00:00:01.000Z",
    acceptedAt: state === "dispatch_accepted" ? "2026-01-01T00:00:02.000Z" : null,
    runId: state === "dispatch_accepted" ? "run" : null,
  };
}

const LEGACY_SYNTHETIC_ACTIVITY_PREFIX =
  "Settlement cannot advance past tools: Tool activity exists without durable call and result evidence: ";
const LEGACY_SYNTHETIC_ACTIVITIES = ["context_compaction", "completion_decision"] as const;
const TERMINAL_RUNTIME_STATUSES = ["completed", "failed", "interrupted", "blocked_policy"] as const;

function markLegacySyntheticActivityBlocker(
  settlements: RunSettlementService,
  activities: readonly string[],
) {
  const current = settlements.begin({ runId: "run", sessionId: "session" });
  return settlements.markNeedsReconciliation({
    runId: "run",
    expectedRevision: current.revision,
    reason: `${LEGACY_SYNTHETIC_ACTIVITY_PREFIX}${activities.join(", ")}`,
  });
}

afterEach(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
  roots.clear();
});

describe("RunSettlementRecoveryService", () => {
  for (const activity of LEGACY_SYNTHETIC_ACTIVITIES) {
    for (const status of TERMINAL_RUNTIME_STATUSES) {
      it(`recovers a legacy ${activity} blocker while preserving ${status} terminal state`, async () => {
        const { database, settlements } = await fixture(status);
        try {
          markLegacySyntheticActivityBlocker(settlements, [activity]);
          const setSessionTerminal = vi.fn((sessionId: string, nextStatus: string) => {
            database
              .prepare("update sessions set status = ? where id = ?")
              .run(nextStatus, sessionId);
          });
          const recovery = new RunSettlementRecoveryService(database, settlements);

          expect(
            recovery.recover({
              getRun: () => runtimeView(status),
              setSessionTerminal,
              inspectQueue: () => queueEvidence("none"),
              cleanupAcceptedQueue: () => "none" as const,
            }),
          ).toMatchObject({
            candidates: 1,
            settled: 1,
            needsReconciliation: 0,
          });
          expect(settlements.get("run")).toMatchObject({
            phase: "queue_settled",
            reconciliationState: "settled",
            intendedTerminalStatus: status,
            lastReconciliationReason: expect.stringContaining(activity),
          });
          expect(setSessionTerminal).toHaveBeenCalledWith(
            "session",
            status === "completed" ? "idle" : status === "interrupted" ? "interrupted" : "error",
          );
        } finally {
          database.close();
        }
      });
    }
  }

  it("keeps a legacy synthetic blocker locked when its persisted terminal intent conflicts", async () => {
    const { database, settlements } = await fixture("failed");
    try {
      markLegacySyntheticActivityBlocker(settlements, ["context_compaction"]);
      database
        .prepare(
          "update run_settlements set intended_terminal_status = 'completed' where run_id = 'run'",
        )
        .run();
      const blocked = settlements.get("run");
      if (!blocked) throw new Error("Expected the blocked settlement record.");
      const setSessionTerminal = vi.fn((sessionId: string, status: string) => {
        database.prepare("update sessions set status = ? where id = ?").run(status, sessionId);
      });
      const recovery = new RunSettlementRecoveryService(database, settlements);

      expect(
        recovery.recover({
          getRun: () => runtimeView("failed"),
          setSessionTerminal,
          inspectQueue: () => queueEvidence("none"),
          cleanupAcceptedQueue: () => "none" as const,
        }),
      ).toMatchObject({ candidates: 1, settled: 0, needsReconciliation: 1 });
      expect(settlements.get("run")).toEqual(blocked);
      expect(setSessionTerminal).toHaveBeenCalledWith("session", "error");
    } finally {
      database.close();
    }
  });

  it("keeps a synthetic blocker locked when an unknown real tool is mixed into its reason", async () => {
    const { database, settlements } = await fixture("completed");
    try {
      markLegacySyntheticActivityBlocker(settlements, ["context_compaction", "run_command"]);
      const blocked = settlements.get("run");
      if (!blocked) throw new Error("Expected the blocked settlement record.");
      const setSessionTerminal = vi.fn((sessionId: string, status: string) => {
        database.prepare("update sessions set status = ? where id = ?").run(status, sessionId);
      });
      const recovery = new RunSettlementRecoveryService(database, settlements);

      expect(
        recovery.recover({
          getRun: () => runtimeView("completed"),
          setSessionTerminal,
          inspectQueue: () => queueEvidence("none"),
          cleanupAcceptedQueue: () => "none" as const,
        }),
      ).toMatchObject({ candidates: 1, settled: 0, needsReconciliation: 1 });
      expect(settlements.get("run")).toEqual(blocked);
      expect(setSessionTerminal).toHaveBeenCalledWith("session", "error");
    } finally {
      database.close();
    }
  });

  it("keeps a legacy synthetic blocker locked when a real effect domain is unresolved", async () => {
    const { database, settlements } = await fixture("completed", {
      observe: (_runId, domain) =>
        domain === "processes"
          ? { state: "blocked", blocker: "A process cleanup receipt is still pending." }
          : { state: "settled", refs: [`fixture:${domain}:settled`] },
    });
    try {
      markLegacySyntheticActivityBlocker(settlements, ["completion_decision"]);
      const blocked = settlements.get("run");
      if (!blocked) throw new Error("Expected the blocked settlement record.");
      const setSessionTerminal = vi.fn((sessionId: string, status: string) => {
        database.prepare("update sessions set status = ? where id = ?").run(status, sessionId);
      });
      const recovery = new RunSettlementRecoveryService(database, settlements);

      expect(
        recovery.recover({
          getRun: () => runtimeView("completed"),
          setSessionTerminal,
          inspectQueue: () => queueEvidence("none"),
          cleanupAcceptedQueue: () => "none" as const,
        }),
      ).toMatchObject({ candidates: 1, settled: 0, needsReconciliation: 1 });
      expect(settlements.get("run")).toEqual(blocked);
      expect(setSessionTerminal).toHaveBeenCalledWith("session", "error");
    } finally {
      database.close();
    }
  });

  it("settles a post-cleanup crash exactly once against the real database", async () => {
    const { database, settlements } = await fixture();
    try {
      settlements.begin({ runId: "run", sessionId: "session" });
      settlements.advanceThrough("run", "checkpoint_settled");
      const setSessionTerminal = vi.fn((sessionId: string, status: string) => {
        database.prepare("update sessions set status = ? where id = ?").run(status, sessionId);
      });
      const recovery = new RunSettlementRecoveryService(database, settlements);
      const input = {
        getRun: () => runtimeView("completed"),
        setSessionTerminal,
        inspectQueue: () => queueEvidence("none"),
        cleanupAcceptedQueue: () => "none" as const,
      };

      expect(recovery.recover(input)).toMatchObject({
        candidates: 1,
        settled: 1,
        needsReconciliation: 0,
      });
      expect(settlements.get("run")).toMatchObject({
        phase: "queue_settled",
        reconciliationState: "settled",
        intendedTerminalStatus: "completed",
      });
      expect(
        database.prepare("select status from sessions where id = 'session'").get()?.status,
      ).toBe("idle");
      expect(recovery.recover(input)).toMatchObject({
        candidates: 0,
        alreadySettled: 0,
        settled: 0,
      });
    } finally {
      database.close();
    }
  });

  it("rolls back the recovered session status when session settlement fails", async () => {
    const { database, settlements } = await fixture();
    try {
      settlements.begin({ runId: "run", sessionId: "session" });
      settlements.advanceThrough("run", "completion_settled", {
        intendedTerminalStatus: "completed",
        terminalReason: "Recovered terminal run.",
      });
      database.prepare("update sessions set status = 'running' where id = 'session'").run();
      const recovery = new RunSettlementRecoveryService(database, settlements);
      const input = {
        getRun: () => runtimeView("completed"),
        setSessionTerminal: (sessionId: string, status: string) => {
          database.prepare("update sessions set status = ? where id = ?").run(status, sessionId);
        },
        inspectQueue: () => queueEvidence("none"),
        cleanupAcceptedQueue: () => "none" as const,
      };
      const advanceThrough = settlements.advanceThrough.bind(settlements);
      vi.spyOn(settlements, "advanceThrough").mockImplementation((runId, phase, options) => {
        if (phase === "session_settled")
          throw new Error("Fixture rejected the session settlement CAS.");
        return advanceThrough(runId, phase, options);
      });
      const settleSessionTerminal = (
        recovery as unknown as {
          settleSessionTerminal: (
            record: NonNullable<ReturnType<RunSettlementService["get"]>>,
            intent: "completed",
            input: RunSettlementRecoveryInput,
          ) => unknown;
        }
      ).settleSessionTerminal.bind(recovery);
      const blocked = settlements.get("run");
      if (!blocked) throw new Error("Expected the blocked settlement record.");

      expect(() => settleSessionTerminal(blocked, "completed", input)).toThrow(
        "Fixture rejected the session settlement CAS.",
      );
      expect(
        database.prepare("select status from sessions where id = 'session'").get()?.status,
      ).toBe("running");
      expect(settlements.get("run")?.phase).toBe("completion_settled");
    } finally {
      database.close();
    }
  });

  it("closes the matching interrupted checkpoint once after verifying all effect domains", async () => {
    const { database, settlements } = await fixture("interrupted");
    try {
      settlements.begin({ runId: "run", sessionId: "session" });
      const recovery = new RunSettlementRecoveryService(database, settlements);
      const closeInterruptedCheckpoint = vi.fn();
      const input = {
        getRun: () => runtimeView("interrupted"),
        setSessionTerminal: vi.fn(),
        closeInterruptedCheckpoint,
        inspectQueue: () => queueEvidence("none"),
        cleanupAcceptedQueue: () => "none" as const,
      };
      expect(recovery.recover(input)).toMatchObject({ settled: 1, needsReconciliation: 0 });
      recovery.recover(input);
      expect(closeInterruptedCheckpoint).toHaveBeenCalledExactlyOnceWith("session", "run");
    } finally {
      database.close();
    }
  });

  it("keeps pre-cleanup crashes blocked for explicit reconciliation without replay", async () => {
    const { database, settlements } = await fixture("interrupted", {
      observe: () => ({
        state: "blocked",
        blocker: "The interrupted tool has no durable completion proof.",
      }),
    });
    try {
      settlements.begin({ runId: "run", sessionId: "session" });
      const setSessionTerminal = vi.fn((sessionId: string, status: string) => {
        database.prepare("update sessions set status = ? where id = ?").run(status, sessionId);
      });
      const recovery = new RunSettlementRecoveryService(database, settlements);
      const input = {
        getRun: () => runtimeView("interrupted"),
        setSessionTerminal,
        closeInterruptedCheckpoint: vi.fn(),
        inspectQueue: () => queueEvidence("none"),
        cleanupAcceptedQueue: () => "none" as const,
      };

      const first = recovery.recover(input);
      expect(first).toMatchObject({ needsReconciliation: 1, settled: 0 });
      expect(input.closeInterruptedCheckpoint).not.toHaveBeenCalled();
      expect(settlements.get("run")).toMatchObject({
        phase: "pending_effects",
        reconciliationState: "needs_reconciliation",
        reconciliationReason: expect.stringContaining(
          "The interrupted tool has no durable completion proof.",
        ),
      });

      const second = recovery.recover(input);
      expect(second.needsReconciliation).toBe(1);
      expect(settlements.get("run")?.revision).toBe(2);
      expect(setSessionTerminal).toHaveBeenCalledWith("session", "error");
    } finally {
      database.close();
    }
  });

  it("re-observes from the persisted phase and does not trust a prior reconciliation timestamp", async () => {
    const observed: string[] = [];
    const { database, settlements } = await fixture("completed", {
      observe: (_runId, domain) => {
        observed.push(domain);
        return domain === "office"
          ? { state: "blocked", blocker: "An office delivery remains pending." }
          : { state: "settled", refs: [`fixture:${domain}:settled`] };
      },
    });
    try {
      let settlement = settlements.begin({ runId: "run", sessionId: "session" });
      settlement = settlements.advance({
        runId: "run",
        expectedRevision: settlement.revision,
        phase: "tools_settled",
      });
      expect(settlement.phase).toBe("tools_settled");
      database
        .prepare(
          `update run_settlements
           set last_reconciled_at = ?, last_reconciliation_reason = ?
           where run_id = 'run'`,
        )
        .run("2026-01-01T00:00:03.000Z", "Earlier evidence appeared to settle this domain.");
      observed.length = 0;
      const recovery = new RunSettlementRecoveryService(database, settlements);

      expect(
        recovery.recover({
          getRun: () => runtimeView("completed"),
          setSessionTerminal: vi.fn(),
          inspectQueue: () => queueEvidence("none"),
          cleanupAcceptedQueue: () => "none" as const,
        }),
      ).toMatchObject({ settled: 0, needsReconciliation: 1 });

      expect(observed).toEqual(["tools", "processes", "office"]);
      expect(settlements.get("run")).toMatchObject({
        phase: "tools_settled",
        reconciliationState: "needs_reconciliation",
      });
    } finally {
      database.close();
    }
  });

  it("recovers independent post-cleanup crashes once and never re-settles them", async () => {
    const { database, settlements } = await fixture();
    try {
      const time = "2026-01-01T00:00:02.000Z";
      database.exec(`
        insert into sessions(
          id, title, permission_mode, created_at, updated_at, last_opened_at
        ) values ('session-2', 'Second recovery fixture', 'request_approval',
          '${time}', '${time}', '${time}');
        insert into runtime_runs(
          id, session_id, status, source, created_at, updated_at, completed_at,
          terminal_reason
        ) values ('run-2', 'session-2', 'completed', 'fixture',
          '${time}', '${time}', '${time}', 'Recovered terminal run.');
      `);
      settlements.begin({ runId: "run", sessionId: "session" });
      settlements.begin({ runId: "run-2", sessionId: "session-2" });
      settlements.advanceThrough("run", "checkpoint_settled");
      settlements.advanceThrough("run-2", "checkpoint_settled");
      const setSessionTerminal = vi.fn((sessionId: string, status: string) => {
        database.prepare("update sessions set status = ? where id = ?").run(status, sessionId);
      });
      const recovery = new RunSettlementRecoveryService(database, settlements);
      const input = {
        getRun: (runId: string) =>
          runId === "run"
            ? runtimeView("completed")
            : runtimeView("completed", "run-2", "session-2"),
        setSessionTerminal,
        inspectQueue: () => queueEvidence("none"),
        cleanupAcceptedQueue: () => "none" as const,
      };

      expect(recovery.recover(input)).toMatchObject({
        candidates: 2,
        settled: 2,
        needsReconciliation: 0,
      });
      expect(settlements.get("run")?.reconciliationState).toBe("settled");
      expect(settlements.get("run-2")?.reconciliationState).toBe("settled");
      expect(
        database.prepare("select count(*) as count from sessions where status = 'idle'").get()
          ?.count,
      ).toBe(2);
      expect(recovery.recover(input)).toMatchObject({
        candidates: 0,
        settled: 0,
        alreadySettled: 0,
      });
    } finally {
      database.close();
    }
  });

  it("does not finalize a sending queue dispatch with an unknown result", async () => {
    const { database, settlements } = await fixture();
    try {
      settlements.begin({ runId: "run", sessionId: "session" });
      settlements.advanceThrough("run", "checkpoint_settled");
      const setSessionTerminal = vi.fn((sessionId: string, status: string) => {
        database.prepare("update sessions set status = ? where id = ?").run(status, sessionId);
      });
      const recovery = new RunSettlementRecoveryService(database, settlements);

      expect(
        recovery.recover({
          getRun: () => runtimeView("completed"),
          setSessionTerminal,
          inspectQueue: () => queueEvidence("dispatch_unknown"),
          cleanupAcceptedQueue: () => "none",
        }),
      ).toMatchObject({ needsReconciliation: 1, settled: 0 });
      expect(settlements.get("run")).toMatchObject({
        phase: "session_settled",
        reconciliationState: "needs_reconciliation",
        intendedTerminalStatus: "completed",
      });
      expect(setSessionTerminal).toHaveBeenLastCalledWith("session", "error");
    } finally {
      database.close();
    }
  });

  it("removes an accepted queue receipt before final settlement", async () => {
    const { database, settlements } = await fixture();
    try {
      settlements.begin({ runId: "run", sessionId: "session" });
      settlements.advanceThrough("run", "checkpoint_settled");
      const cleanupAcceptedQueue = vi.fn(() => "removed" as const);
      const recovery = new RunSettlementRecoveryService(database, settlements);

      expect(
        recovery.recover({
          getRun: () => runtimeView("completed"),
          setSessionTerminal: vi.fn(),
          inspectQueue: () => queueEvidence("dispatch_accepted"),
          cleanupAcceptedQueue,
        }),
      ).toMatchObject({ settled: 1, needsReconciliation: 0 });
      expect(cleanupAcceptedQueue).toHaveBeenCalledExactlyOnceWith("session", "run");
      expect(settlements.get("run")).toMatchObject({
        phase: "queue_settled",
        reconciliationState: "settled",
      });
    } finally {
      database.close();
    }
  });

  it("keeps an accepted queue receipt unresolved when cleanup cannot be proven", async () => {
    const { database, settlements } = await fixture();
    try {
      settlements.begin({ runId: "run", sessionId: "session" });
      settlements.advanceThrough("run", "checkpoint_settled");
      const recovery = new RunSettlementRecoveryService(database, settlements);

      expect(
        recovery.recover({
          getRun: () => runtimeView("completed"),
          setSessionTerminal: vi.fn(),
          inspectQueue: () => queueEvidence("dispatch_accepted"),
          cleanupAcceptedQueue: () => "unresolved",
        }),
      ).toMatchObject({ settled: 0, needsReconciliation: 1 });
      expect(settlements.get("run")).toMatchObject({
        phase: "session_settled",
        reconciliationState: "needs_reconciliation",
      });
    } finally {
      database.close();
    }
  });
});
