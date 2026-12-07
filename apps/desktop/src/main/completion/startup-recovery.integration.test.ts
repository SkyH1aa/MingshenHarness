import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeRunView } from "../../shared/runtime";
import { GoalService } from "../goals/goal-service";
import { ManualEvidenceService } from "../goals/manual-evidence-service";
import { SqliteGoalStore } from "../goals/sqlite-goal-store";
import { RunSettlementRecoveryService } from "../settlement/run-settlement-recovery-service";
import {
  type RunSettlementEffectObserver,
  RunSettlementService,
} from "../settlement/run-settlement-service";
import { SqliteRunSettlementStore } from "../settlement/sqlite-run-settlement-store";
import { openDatabase } from "../storage/database";
import {
  CompletionDecisionService,
  SqliteCompletionDecisionStore,
} from "./completion-decision-service";
import { CompletionRecoveryService } from "./completion-recovery-service";
import { recoverStartupState } from "./startup-recovery";

const TIME = "2026-12-06T00:00:00.000Z";
const databases: ReturnType<typeof openDatabase>[] = [];
const settledEffects: RunSettlementEffectObserver = {
  observe: (_runId, domain) => ({
    state: "settled",
    refs: [`fixture:${domain}`],
  }),
};

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

function runtimeView(runId = "run-1", sessionId = "session-1"): RuntimeRunView {
  return {
    runId,
    sessionId,
    status: "completed",
    source: "fixture",
    createdAt: TIME,
    startedAt: TIME,
    updatedAt: TIME,
    completedAt: TIME,
    terminalReason: "Fixture completed.",
    policyRevision: "",
    delegatedRunId: null,
    lastEventId: 0,
  };
}

describe("startup recovery", () => {
  it("settles Runtime state before creating a delivered completion, then resumes settlement", () => {
    const database = openDatabase(":memory:");
    databases.push(database);
    database
      .prepare(
        `insert into sessions(
          id, title, permission_mode, created_at, updated_at, last_opened_at
        ) values(?,?,?,?,?,?)`,
      )
      .run("session-1", "Startup recovery", "request_approval", TIME, TIME, TIME);
    database
      .prepare(
        `insert into runtime_runs(
          id, session_id, status, source, created_at, updated_at, completed_at,
          terminal_reason
        ) values(?,?,?,?,?,?,?,?)`,
      )
      .run("run-1", "session-1", "completed", "fixture", TIME, TIME, TIME, "Fixture completed.");

    let nextGoalId = 0;
    const goals = new GoalService(new SqliteGoalStore(database), {
      clock: () => new Date(TIME),
      idFactory: () => {
        nextGoalId += 1;
        return nextGoalId === 1 ? "goal-1" : `criterion-${nextGoalId}`;
      },
    });
    const goal = goals.createUserGoal({
      sessionId: "session-1",
      objective: "Prove the startup completion ordering.",
      constraints: [],
      acceptanceCriteria: [
        {
          statement: "The manual acceptance evidence is complete.",
          verifierKind: "manual_confirmation",
          specJson: {},
          mandatory: true,
        },
      ],
      budget: {},
    });
    const link = goals.linkRun({
      goalId: goal.goal.id,
      runtimeRunId: "run-1",
      relation: "primary",
    });
    const criterion = goal.acceptanceCriteria[0];
    if (!criterion) throw new Error("Missing startup recovery criterion.");

    const manualEvidence = new ManualEvidenceService(database, {
      now: () => new Date(TIME),
      idFactory: () => "manual-1",
    });
    manualEvidence.submit({
      sessionId: "session-1",
      goalId: goal.goal.id,
      runId: "run-1",
      expectedGoalRevision: goal.goal.revision,
      expectedAcceptanceContractSha256: link.acceptanceContractSha256,
      criterionId: criterion.id,
      expectedCriterionRevision: criterion.revision,
      verdict: "passed",
      summary: "All manual acceptance evidence is complete.",
    });

    const decisions = new CompletionDecisionService(new SqliteCompletionDecisionStore(database), {
      now: () => new Date(TIME),
      idFactory: () => "decision-1",
    });
    const completionRecovery = new CompletionRecoveryService(
      database,
      decisions,
      manualEvidence,
      goals,
      { readArtifactRevision: () => null },
    );
    const settlements = new RunSettlementService(
      new SqliteRunSettlementStore(database),
      () => new Date(TIME),
      settledEffects,
    );
    settlements.begin({ runId: "run-1", sessionId: "session-1" });
    settlements.advanceThrough("run-1", "checkpoint_settled");
    const settlementRecovery = new RunSettlementRecoveryService(database, settlements);
    const setSessionTerminal = vi.fn((sessionId: string, status: string) => {
      database.prepare("update sessions set status = ? where id = ?").run(status, sessionId);
    });
    const settlementInput = {
      getRun: () => runtimeView(),
      setSessionTerminal,
      inspectQueue: () => "none" as const,
      cleanupAcceptedQueue: () => "none" as const,
    };

    const result = recoverStartupState({
      recoverSettlements: () => settlementRecovery.recover(settlementInput),
      recoverCompletions: () => {
        expect(settlements.get("run-1")).toMatchObject({
          phase: "runtime_settled",
          reconciliationState: "active",
        });
        expect(decisions.getByRuntimeRunId("run-1")).toBeNull();
        return completionRecovery.recover();
      },
    });

    expect(result.settlementBeforeCompletion).toMatchObject({
      candidates: 1,
      settled: 0,
      needsReconciliation: 0,
      deferredForCompletion: 1,
    });
    expect(result.completion).toMatchObject({
      candidates: 1,
      decisionsCreated: 1,
      skippedUnreadySettlement: 0,
      failures: [],
    });
    expect(result.settlementAfterCompletion).toMatchObject({
      candidates: 1,
      settled: 1,
      needsReconciliation: 0,
      deferredForCompletion: 0,
    });
    expect(decisions.getByRuntimeRunId("run-1")).toMatchObject({
      runtimeStatus: "completed",
      deliveryStatus: "delivered",
      reasonCode: "VERIFIED",
    });
    expect(settlements.get("run-1")).toMatchObject({
      phase: "queue_settled",
      reconciliationState: "settled",
    });
    expect(setSessionTerminal).toHaveBeenCalledWith("session-1", "idle");
  });

  it("quarantines a Goal-bound run already past completion settlement without a decision", () => {
    const database = openDatabase(":memory:");
    databases.push(database);
    database
      .prepare(
        `insert into sessions(
          id, title, permission_mode, created_at, updated_at, last_opened_at
        ) values(?,?,?,?,?,?)`,
      )
      .run("session-corrupt", "Corrupt settlement", "request_approval", TIME, TIME, TIME);
    database
      .prepare(
        `insert into runtime_runs(
          id, session_id, status, source, created_at, updated_at, completed_at,
          terminal_reason
        ) values(?,?,?,?,?,?,?,?)`,
      )
      .run(
        "run-corrupt",
        "session-corrupt",
        "completed",
        "fixture",
        TIME,
        TIME,
        TIME,
        "Fixture completed.",
      );
    database
      .prepare(
        `insert into goals(
          id, session_id, objective, constraints_json, status, revision,
          created_by, confirmed_at, created_at, updated_at
        ) values(?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        "goal-corrupt",
        "session-corrupt",
        "Simulate a ledger that advanced without its completion decision.",
        "[]",
        "active",
        1,
        "user",
        TIME,
        TIME,
        TIME,
      );
    database
      .prepare(
        `insert into goal_run_links(
          id, goal_id, runtime_run_id, relation, goal_revision,
          acceptance_contract_sha256, budget_json, created_at
        ) values(?,?,?,?,?,?,?,?)`,
      )
      .run("link-corrupt", "goal-corrupt", "run-corrupt", "primary", 1, "a".repeat(64), "{}", TIME);

    const settlements = new RunSettlementService(
      new SqliteRunSettlementStore(database),
      () => new Date(TIME),
      settledEffects,
    );
    settlements.begin({ runId: "run-corrupt", sessionId: "session-corrupt" });
    settlements.advanceThrough("run-corrupt", "completion_settled", {
      intendedTerminalStatus: "completed",
    });
    const settlementRecovery = new RunSettlementRecoveryService(database, settlements);
    const setSessionTerminal = vi.fn((sessionId: string, status: string) => {
      database.prepare("update sessions set status = ? where id = ?").run(status, sessionId);
    });
    const settlementInput = {
      getRun: () => runtimeView("run-corrupt", "session-corrupt"),
      setSessionTerminal,
      inspectQueue: () => "none" as const,
      cleanupAcceptedQueue: () => "none" as const,
    };
    const decisions = new CompletionDecisionService(new SqliteCompletionDecisionStore(database), {
      now: () => new Date(TIME),
      idFactory: () => "decision-corrupt",
    });
    const completionRecovery = new CompletionRecoveryService(
      database,
      decisions,
      new ManualEvidenceService(database),
      new GoalService(new SqliteGoalStore(database)),
      { readArtifactRevision: () => null },
    );

    const result = recoverStartupState({
      recoverSettlements: () => settlementRecovery.recover(settlementInput),
      recoverCompletions: () => completionRecovery.recover(),
    });

    expect(result.settlementBeforeCompletion).toMatchObject({
      candidates: 1,
      settled: 0,
      needsReconciliation: 1,
      deferredForCompletion: 0,
    });
    expect(result.completion).toMatchObject({
      candidates: 1,
      decisionsCreated: 0,
      skippedUnreadySettlement: 1,
      failures: [],
    });
    expect(result.settlementAfterCompletion).toMatchObject({
      candidates: 1,
      settled: 0,
      needsReconciliation: 1,
      deferredForCompletion: 0,
    });
    expect(decisions.getByRuntimeRunId("run-corrupt")).toBeNull();
    expect(settlements.get("run-corrupt")).toMatchObject({
      phase: "completion_settled",
      reconciliationState: "needs_reconciliation",
      reconciliationReason:
        "Goal-bound run reached completion settlement without a durable completion decision.",
    });
    expect(setSessionTerminal).toHaveBeenCalledWith("session-corrupt", "error");
  });
});
