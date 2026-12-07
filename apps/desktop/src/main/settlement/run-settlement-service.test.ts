import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../storage/database";
import {
  RUN_SETTLEMENT_PHASES,
  RunSettlementError,
  type RunSettlementPhase,
} from "./run-settlement";
import { type RunSettlementEffectObserver, RunSettlementService } from "./run-settlement-service";
import { SqliteRunSettlementStore } from "./sqlite-run-settlement-store";

const roots = new Set<string>();

async function openFixture(): Promise<{
  root: string;
  path: string;
  database: DatabaseSync;
}> {
  const root = await mkdtemp(join(tmpdir(), "mingshen-settlement-"));
  roots.add(root);
  const path = join(root, "settlement.sqlite");
  const database = openDatabase(path);
  const time = "2026-01-01T00:00:00.000Z";
  database.exec(`
    insert into sessions(
      id, title, permission_mode, created_at, updated_at, last_opened_at
    ) values ('session', 'Settlement fixture', 'request_approval',
      '${time}', '${time}', '${time}');
    insert into runtime_runs(
      id, session_id, status, source, created_at, updated_at
    ) values ('run', 'session', 'running', 'fixture', '${time}', '${time}');
  `);
  return { root, path, database };
}

const settledEffectObserver: RunSettlementEffectObserver = {
  observe: (_runId, domain) => ({
    state: "settled",
    refs: [`fixture:${domain}:settled`],
  }),
};

function serviceAt(
  database: DatabaseSync,
  timestamp: () => Date,
  observer: RunSettlementEffectObserver = settledEffectObserver,
): RunSettlementService {
  return new RunSettlementService(new SqliteRunSettlementStore(database), timestamp, observer);
}

function fixedClock(values: string[]): () => Date {
  let index = 0;
  return () => new Date(values[index++] ?? values.at(-1) ?? "2026-01-01T00:00:00.000Z");
}

async function expectCode(
  operation: () => unknown,
  code: RunSettlementError["code"],
): Promise<void> {
  try {
    operation();
    throw new Error(`Expected RunSettlementError ${code}.`);
  } catch (error) {
    expect(error).toBeInstanceOf(RunSettlementError);
    expect((error as RunSettlementError).code).toBe(code);
  }
}

afterEach(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
  roots.clear();
});

describe("RunSettlementService", () => {
  it("records every effect domain before the checkpoint boundary", async () => {
    const { database } = await openFixture();
    try {
      const service = serviceAt(database, fixedClock(["2026-01-01T00:00:00.000Z"]));
      service.begin({ runId: "run", sessionId: "session" });

      expect(service.advanceThroughEffectDomains("run")).toMatchObject({
        phase: "claims_settled",
        revision: 7,
        reconciliationState: "active",
      });
      expect(service.get("run")?.phase).toBe("claims_settled");
    } finally {
      database.close();
    }
  });

  it.each([
    ["tools", "tools_settled"],
    ["processes", "processes_settled"],
    ["office", "office_settled"],
    ["verification", "verification_settled"],
    ["team", "team_settled"],
    ["claims", "claims_settled"],
  ] as const)("does not advance %s without durable evidence", async (domain, blockedPhase) => {
    const { database } = await openFixture();
    try {
      const observer: RunSettlementEffectObserver = {
        observe: (_runId, observedDomain) =>
          observedDomain === domain
            ? { state: "blocked", blocker: `${domain} evidence is still active.` }
            : { state: "settled", refs: [`fixture:${observedDomain}:settled`] },
      };
      const service = serviceAt(database, fixedClock(["2026-01-01T00:00:00.000Z"]), observer);
      let settlement = service.begin({ runId: "run", sessionId: "session" });
      const targetIndex = RUN_SETTLEMENT_PHASES.indexOf(blockedPhase);
      for (const phase of RUN_SETTLEMENT_PHASES.slice(1, targetIndex))
        settlement = service.advance({
          runId: "run",
          expectedRevision: settlement.revision,
          phase,
        });

      expect(() =>
        service.advance({
          runId: "run",
          expectedRevision: settlement.revision,
          phase: blockedPhase,
        }),
      ).toThrow(new RegExp(`${domain} evidence is still active`, "i"));

      expect(service.get("run")).toMatchObject({
        phase: RUN_SETTLEMENT_PHASES[targetIndex - 1],
        reconciliationState: "needs_reconciliation",
        reconciliationReason: expect.stringContaining(domain),
      });
    } finally {
      database.close();
    }
  });

  it("fails closed when no durable observer is configured", async () => {
    const { database } = await openFixture();
    try {
      const service = new RunSettlementService(
        new SqliteRunSettlementStore(database),
        fixedClock(["2026-01-01T00:00:00.000Z"]),
      );
      service.begin({ runId: "run", sessionId: "session" });

      expect(() =>
        service.advance({
          runId: "run",
          expectedRevision: 1,
          phase: "tools_settled",
        }),
      ).toThrow(/no durable tools effect observer/i);

      expect(service.get("run")).toMatchObject({
        phase: "pending_effects",
        reconciliationState: "needs_reconciliation",
      });
    } finally {
      database.close();
    }
  });

  it("rejects settled and unused observations without evidence references", async () => {
    const { database } = await openFixture();
    try {
      const service = serviceAt(database, fixedClock(["2026-01-01T00:00:00.000Z"]), {
        observe: () => ({ state: "unused", refs: [] }),
      });
      service.begin({ runId: "run", sessionId: "session" });

      expect(() =>
        service.advance({
          runId: "run",
          expectedRevision: 1,
          phase: "tools_settled",
        }),
      ).toThrow(/without durable evidence references/i);
      expect(service.get("run")).toMatchObject({
        phase: "pending_effects",
        reconciliationState: "needs_reconciliation",
      });
    } finally {
      database.close();
    }
  });

  it("does not let advanceThroughEffectDomains skip a blocked domain", async () => {
    const { database } = await openFixture();
    try {
      const service = serviceAt(database, fixedClock(["2026-01-01T00:00:00.000Z"]), {
        observe: (_runId, domain) =>
          domain === "office"
            ? { state: "blocked", blocker: "Office delivery is still pending." }
            : { state: "settled", refs: [`fixture:${domain}:settled`] },
      });
      service.begin({ runId: "run", sessionId: "session" });

      expect(() => service.advanceThroughEffectDomains("run")).toThrow(
        /office delivery is still pending/i,
      );
      expect(service.get("run")).toMatchObject({
        phase: "processes_settled",
        reconciliationState: "needs_reconciliation",
      });
    } finally {
      database.close();
    }
  });

  it("re-verifies every effect when crossing a persisted claims boundary", async () => {
    const { database } = await openFixture();
    try {
      const service = serviceAt(database, fixedClock(["2026-01-01T00:00:00.000Z"]));
      service.begin({ runId: "run", sessionId: "session" });
      const claims = service.advanceThroughEffectDomains("run");
      expect(claims).toMatchObject({
        phase: "claims_settled",
        reconciliationState: "active",
      });

      const blockedService = serviceAt(database, fixedClock(["2026-01-01T00:00:01.000Z"]), {
        observe: (_runId, domain) =>
          domain === "office"
            ? { state: "blocked", blocker: "Office delivery is still pending." }
            : { state: "settled", refs: [`fixture:${domain}:settled`] },
      });
      await expectCode(
        () =>
          blockedService.advance({
            runId: "run",
            expectedRevision: claims.revision,
            phase: "checkpoint_settled",
          }),
        "SETTLEMENT_NEEDS_RECONCILIATION",
      );

      expect(blockedService.get("run")).toMatchObject({
        phase: "claims_settled",
        reconciliationState: "needs_reconciliation",
        reconciliationReason: expect.stringContaining("office"),
        revision: claims.revision + 1,
      });
    } finally {
      database.close();
    }
  });

  it("keeps prose-only reconciliation blocked until every effect has fresh evidence", async () => {
    const { database } = await openFixture();
    try {
      const service = serviceAt(database, fixedClock(["2026-01-01T00:00:00.000Z"]), {
        observe: () => ({
          state: "blocked",
          blocker: "Tool dispatch has no durable result.",
        }),
      });
      service.begin({ runId: "run", sessionId: "session" });
      expect(() =>
        service.advance({
          runId: "run",
          expectedRevision: 1,
          phase: "tools_settled",
        }),
      ).toThrow(/no durable result/i);
      const blocked = service.get("run");
      if (!blocked) throw new Error("Expected the blocked settlement record.");

      expect(() =>
        service.resumeAfterReconciliation({
          runId: "run",
          expectedRevision: blocked.revision,
          observedPhase: blocked.phase,
          reason: "I inspected the logs and believe the tool finished successfully.",
        }),
      ).toThrow(/no durable result/i);
      expect(service.get("run")).toMatchObject({
        phase: "pending_effects",
        reconciliationState: "needs_reconciliation",
        revision: blocked.revision,
      });
    } finally {
      database.close();
    }
  });

  it("validates run ownership, makes begin idempotent, and rejects illegal transitions", async () => {
    const { database } = await openFixture();
    try {
      const service = serviceAt(database, fixedClock(["2026-01-01T00:00:00.000Z"]));
      expect(service.begin({ runId: "run", sessionId: "session" })).toMatchObject({
        phase: "pending_effects",
        revision: 1,
        reconciliationState: "active",
      });
      expect(service.begin({ runId: "run", sessionId: "session" })).toMatchObject({
        phase: "pending_effects",
        revision: 1,
      });

      await expectCode(
        () => service.begin({ runId: "missing", sessionId: "session" }),
        "RUN_NOT_FOUND",
      );
      await expectCode(
        () => service.begin({ runId: "run", sessionId: "other" }),
        "RUN_SESSION_MISMATCH",
      );
      await expectCode(
        () =>
          service.advance({
            runId: "run",
            expectedRevision: 1,
            phase: "processes_settled",
          }),
        "SETTLEMENT_PHASE_INVALID",
      );
      await expectCode(
        () =>
          service.advance({
            runId: "run",
            expectedRevision: 99,
            phase: "tools_settled",
          }),
        "SETTLEMENT_CAS_CONFLICT",
      );
    } finally {
      database.close();
    }
  });

  it("persists every phase across close/reopen and requires queue settlement last", async () => {
    const { path, database } = await openFixture();
    const times = RUN_SETTLEMENT_PHASES.map(
      (_, index) => `2026-01-01T00:00:${String(index).padStart(2, "0")}.000Z`,
    );
    let db = database;
    let service = serviceAt(db, fixedClock(times));
    let settlement = service.begin({ runId: "run", sessionId: "session" });
    try {
      for (const phase of RUN_SETTLEMENT_PHASES.slice(1)) {
        db.close();
        db = openDatabase(path);
        service = serviceAt(db, fixedClock(times));
        if (phase === "runtime_settled")
          db.prepare(
            "update runtime_runs set status = 'completed', terminal_reason = ? where id = 'run'",
          ).run("All checks passed.");
        settlement = service.advance({
          runId: "run",
          expectedRevision: settlement.revision,
          phase,
          ...(phase === "runtime_settled"
            ? {
                intendedTerminalStatus: "completed" as const,
                terminalReason: "All checks passed.",
              }
            : {}),
        });
        expect(settlement.phase).toBe(phase);
        expect(settlement.revision).toBe(
          RUN_SETTLEMENT_PHASES.indexOf(phase as RunSettlementPhase) + 1,
        );
      }
      expect(settlement).toMatchObject({
        phase: "queue_settled",
        reconciliationState: "settled",
        intendedTerminalStatus: "completed",
        terminalReason: "All checks passed.",
      });
      expect(settlement.runtimeSettledAt).not.toBeNull();
      expect(settlement.completionSettledAt).not.toBeNull();
      expect(settlement.sessionSettledAt).not.toBeNull();
      expect(settlement.settledAt).not.toBeNull();
      expect(service.listIncomplete()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("freezes a known terminal intent during normal advance", async () => {
    const { database } = await openFixture();
    try {
      const service = serviceAt(database, fixedClock(["2026-01-01T00:00:00.000Z"]));
      let settlement = service.begin({ runId: "run", sessionId: "session" });
      for (const phase of RUN_SETTLEMENT_PHASES.slice(
        1,
        RUN_SETTLEMENT_PHASES.indexOf("runtime_settled"),
      )) {
        settlement = service.advance({
          runId: "run",
          expectedRevision: settlement.revision,
          phase,
        });
      }
      database.prepare("update runtime_runs set status = 'completed' where id = 'run'").run();
      settlement = service.advance({
        runId: "run",
        expectedRevision: settlement.revision,
        phase: "runtime_settled",
        intendedTerminalStatus: "completed",
      });
      await expectCode(
        () =>
          service.advance({
            runId: "run",
            expectedRevision: settlement.revision,
            phase: "completion_settled",
            intendedTerminalStatus: "interrupted",
          }),
        "SETTLEMENT_TERMINAL_FROZEN",
      );
    } finally {
      database.close();
    }
  });

  it("blocks ordinary advance after an uncertain effect and records explicit recovery evidence", async () => {
    const { database } = await openFixture();
    try {
      const service = serviceAt(database, fixedClock(["2026-01-01T00:00:00.000Z"]));
      let settlement = service.begin({ runId: "run", sessionId: "session" });
      settlement = service.advance({
        runId: "run",
        expectedRevision: settlement.revision,
        phase: "tools_settled",
      });
      settlement = service.markNeedsReconciliation({
        runId: "run",
        expectedRevision: settlement.revision,
        reason: "Tool process exit could not be observed.",
      });
      expect(settlement.reconciliationState).toBe("needs_reconciliation");
      await expectCode(
        () =>
          service.advance({
            runId: "run",
            expectedRevision: settlement.revision,
            phase: "processes_settled",
          }),
        "SETTLEMENT_NEEDS_RECONCILIATION",
      );

      settlement = service.resumeAfterReconciliation({
        runId: "run",
        expectedRevision: settlement.revision,
        reason: "Process listing proves the tool already exited.",
        observedPhase: "tools_settled",
      });
      expect(settlement).toMatchObject({
        reconciliationState: "active",
        reconciliationReason: null,
        lastReconciliationReason: "Process listing proves the tool already exited.",
      });
    } finally {
      database.close();
    }
  });

  it("rejects runtime_settled while the Runtime is still running", async () => {
    const { database } = await openFixture();
    try {
      const service = serviceAt(database, fixedClock(["2026-01-01T00:00:00.000Z"]));
      let settlement = service.begin({ runId: "run", sessionId: "session" });
      settlement = service.advanceThrough(settlement.runId, "checkpoint_settled");

      await expectCode(
        () =>
          service.advance({
            runId: "run",
            expectedRevision: settlement.revision,
            phase: "runtime_settled",
            intendedTerminalStatus: "completed",
          }),
        "SETTLEMENT_RUNTIME_NOT_TERMINAL",
      );
      expect(service.get("run")).toMatchObject({
        phase: "checkpoint_settled",
        revision: settlement.revision,
        intendedTerminalStatus: "pending",
      });
    } finally {
      database.close();
    }
  });

  it("rejects a frozen intent that differs from the observed Runtime terminal status", async () => {
    const { database } = await openFixture();
    try {
      const service = serviceAt(database, fixedClock(["2026-01-01T00:00:00.000Z"]));
      let settlement = service.begin({ runId: "run", sessionId: "session" });
      settlement = service.advanceThrough(settlement.runId, "checkpoint_settled");
      database
        .prepare(
          "update runtime_runs set status = 'interrupted', terminal_reason = ? where id = 'run'",
        )
        .run("Application was interrupted.");

      await expectCode(
        () =>
          service.advance({
            runId: "run",
            expectedRevision: settlement.revision,
            phase: "runtime_settled",
            intendedTerminalStatus: "completed",
          }),
        "SETTLEMENT_RUNTIME_INTENT_MISMATCH",
      );
      expect(service.get("run")).toMatchObject({
        phase: "checkpoint_settled",
        revision: settlement.revision,
        intendedTerminalStatus: "pending",
      });
    } finally {
      database.close();
    }
  });

  it("persists the observed Runtime terminal reason when the caller omits one", async () => {
    const { database } = await openFixture();
    try {
      const service = serviceAt(database, fixedClock(["2026-01-01T00:00:00.000Z"]));
      let settlement = service.begin({ runId: "run", sessionId: "session" });
      settlement = service.advanceThrough(settlement.runId, "checkpoint_settled");
      database
        .prepare(
          "update runtime_runs set status = 'completed', terminal_reason = ? where id = 'run'",
        )
        .run("Observed completion reason.");

      settlement = service.advance({
        runId: "run",
        expectedRevision: settlement.revision,
        phase: "runtime_settled",
        intendedTerminalStatus: "completed",
      });

      expect(settlement).toMatchObject({
        phase: "runtime_settled",
        intendedTerminalStatus: "completed",
        terminalReason: "Observed completion reason.",
      });
    } finally {
      database.close();
    }
  });

  it("allows an explicitly reasoned terminal downgrade only through reconciliation", async () => {
    const { database } = await openFixture();
    try {
      const service = serviceAt(database, fixedClock(["2026-01-01T00:00:00.000Z"]));
      let settlement = service.begin({
        runId: "run",
        sessionId: "session",
        intendedTerminalStatus: "completed",
      });
      settlement = service.markNeedsReconciliation({
        runId: "run",
        expectedRevision: settlement.revision,
        reason: "Application closed before runtime settlement.",
      });
      settlement = service.resumeAfterReconciliation({
        runId: "run",
        expectedRevision: settlement.revision,
        reason: "Restart recovery observed the runtime was interrupted.",
        observedPhase: settlement.phase,
        intendedTerminalStatus: "interrupted",
        terminalReason: "Recovered after process exit.",
      });
      expect(settlement).toMatchObject({
        intendedTerminalStatus: "interrupted",
        terminalReason: "Recovered after process exit.",
        reconciliationState: "active",
      });

      settlement = service.markNeedsReconciliation({
        runId: "run",
        expectedRevision: settlement.revision,
        reason: "A later restart rechecked the terminal runtime.",
      });
      await expectCode(
        () =>
          service.resumeAfterReconciliation({
            runId: "run",
            expectedRevision: settlement.revision,
            reason: "Invalid upgrade attempt.",
            observedPhase: settlement.phase,
            intendedTerminalStatus: "completed",
          }),
        "SETTLEMENT_RECONCILIATION_INVALID",
      );
      await expectCode(
        () =>
          service.resumeAfterReconciliation({
            runId: "run",
            expectedRevision: settlement.revision,
            reason: "Blind resume attempt.",
            observedPhase: "runtime_settled",
          }),
        "SETTLEMENT_RECONCILIATION_INVALID",
      );
    } finally {
      database.close();
    }
  });

  it("makes repeated uncertainty reports idempotent and rejects corrupted stale writes", async () => {
    const { database } = await openFixture();
    try {
      const service = serviceAt(database, fixedClock(["2026-01-01T00:00:00.000Z"]));
      let settlement = service.begin({ runId: "run", sessionId: "session" });
      settlement = service.markNeedsReconciliation({
        runId: "run",
        expectedRevision: settlement.revision,
        reason: "Effects were not acknowledged.",
      });
      expect(
        service.markNeedsReconciliation({
          runId: "run",
          expectedRevision: settlement.revision,
          reason: "Effects were not acknowledged.",
        }),
      ).toEqual(settlement);
      await expectCode(
        () =>
          service.markNeedsReconciliation({
            runId: "run",
            expectedRevision: settlement.revision + 1,
            reason: "Stale caller.",
          }),
        "SETTLEMENT_CAS_CONFLICT",
      );
      await expectCode(
        () =>
          service.markNeedsReconciliation({
            runId: "run",
            expectedRevision: settlement.revision,
            reason: "   ",
          }),
        "SETTLEMENT_INVALID",
      );
    } finally {
      database.close();
    }
  });
});
