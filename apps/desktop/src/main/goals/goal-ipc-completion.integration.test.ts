import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionView } from "../../shared/domain";
import { settleCompletedRunAndProjectGoal } from "../app-services";
import {
  CompletionDecisionService,
  SqliteCompletionDecisionStore,
} from "../completion/completion-decision-service";
import { CompletionRecoveryService } from "../completion/completion-recovery-service";
import {
  type RunSettlementEffectObserver,
  RunSettlementService,
} from "../settlement/run-settlement-service";
import { SqliteRunSettlementStore } from "../settlement/sqlite-run-settlement-store";
import { openDatabase } from "../storage/database";
import {
  persistFinalArtifactRevision,
  readPersistedFinalArtifactRevision,
} from "../verification/artifact-evidence-service";
import { GoalIpcService, type GoalIpcServices } from "./goal-ipc";
import { GoalService } from "./goal-service";
import { ManualEvidenceService } from "./manual-evidence-service";
import { SqliteGoalStore } from "./sqlite-goal-store";

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: vi.fn(),
    decryptString: vi.fn(),
  },
  webContents: {
    fromId: vi.fn(),
  },
}));

const NOW = "2026-12-05T12:00:00.000Z";
const databases: DatabaseSync[] = [];
const settledEffects: RunSettlementEffectObserver = {
  observe: (_runId, domain) => ({
    state: "settled",
    refs: [`fixture:${domain}`],
  }),
};

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("Goal IPC completion integration", () => {
  it("projects immediately when the production run-settlement callback reaches queue settlement", () => {
    const database = openDatabase(":memory:");
    databases.push(database);
    database
      .prepare(
        `insert into sessions(
          id, title, permission_mode, created_at, updated_at, last_opened_at
        ) values(?,?,?,?,?,?)`,
      )
      .run("session-live", "Live Goal completion", "request_approval", NOW, NOW, NOW);
    database
      .prepare(
        `insert into runtime_runs(
          id, session_id, status, source, created_at, updated_at, completed_at
        ) values(?,?,?,?,?,?,?)`,
      )
      .run("run-live", "session-live", "completed", "desktop", NOW, NOW, NOW);

    const goals = new GoalService(new SqliteGoalStore(database));
    const goal = goals.createUserGoal({
      sessionId: "session-live",
      objective: "Project the finished result without waiting for restart.",
      constraints: [],
      acceptanceCriteria: [
        {
          statement: "The owner confirmed the delivered result.",
          verifierKind: "manual_confirmation",
          specJson: {},
          mandatory: true,
        },
      ],
      budget: {},
    });
    const link = goals.linkRun({
      goalId: goal.goal.id,
      runtimeRunId: "run-live",
      relation: "primary",
    });
    const criterion = goal.acceptanceCriteria[0];
    if (!criterion) throw new Error("Live Goal fixture is missing a criterion.");
    const manualEvidence = new ManualEvidenceService(database);
    manualEvidence.submit({
      sessionId: "session-live",
      goalId: goal.goal.id,
      runId: "run-live",
      expectedGoalRevision: goal.goal.revision,
      expectedAcceptanceContractSha256: link.acceptanceContractSha256,
      criterionId: criterion.id,
      expectedCriterionRevision: criterion.revision,
      verdict: "passed",
      summary: "The owner accepted the finished result.",
    });

    const settlements = new RunSettlementService(
      new SqliteRunSettlementStore(database),
      () => new Date(NOW),
      settledEffects,
    );
    settlements.begin({ runId: "run-live", sessionId: "session-live" });
    settlements.advanceThrough("run-live", "runtime_settled", {
      intendedTerminalStatus: "completed",
    });
    let recovery: CompletionRecoveryService | null = null;
    const decisions = new CompletionDecisionService(new SqliteCompletionDecisionStore(database), {
      onDecisionAvailable: (decision) => {
        if (decision.goalId) recovery?.projectGoal(decision.goalId);
      },
    });
    recovery = new CompletionRecoveryService(database, decisions, manualEvidence, goals, {
      readArtifactRevision: () => null,
    });
    expect(
      decisions.decide({
        runtimeRunId: "run-live",
        artifactRevision: null,
      }),
    ).toMatchObject({
      runtimeRunId: "run-live",
      goalId: goal.goal.id,
      deliveryStatus: "delivered",
    });
    expect(settlements.get("run-live")).toMatchObject({
      phase: "runtime_settled",
      reconciliationState: "active",
    });
    expect(goals.get(goal.goal.id).goal.status).toBe("active");

    const advanceQueue = vi.fn(() => {
      expect(settlements.get("run-live")).toMatchObject({
        phase: "queue_settled",
        reconciliationState: "settled",
      });
      expect(goals.get(goal.goal.id).goal.status).toBe("active");
    });
    if (!recovery) throw new Error("Completion recovery fixture was not initialized.");
    settleCompletedRunAndProjectGoal(
      {
        sessionId: "session-live",
        runId: "run-live",
        outcome: "completed",
      },
      {
        settlements,
        goalService: goals,
        completionRecoveryService: recovery,
        advanceQueue,
      },
    );

    expect(advanceQueue).toHaveBeenCalledExactlyOnceWith({
      sessionId: "session-live",
      runId: "run-live",
      outcome: "completed",
    });
    expect(goals.get(goal.goal.id).goal.status).toBe("delivered");
  });

  it("does not project evidence for an earlier target onto an edited target", () => {
    const database = openDatabase(":memory:");
    databases.push(database);
    const sessionId = "session-target-change";
    database
      .prepare(
        `insert into sessions(
          id, title, permission_mode, created_at, updated_at, last_opened_at
        ) values(?,?,?,?,?,?)`,
      )
      .run(sessionId, "Goal target change", "request_approval", NOW, NOW, NOW);
    const insertCompletedRun = (runId: string) => {
      database
        .prepare(
          `insert into runtime_runs(
            id, session_id, status, source, created_at, updated_at, completed_at
          ) values(?,?,?,?,?,?,?)`,
        )
        .run(runId, sessionId, "completed", "desktop", NOW, NOW, NOW);
    };
    let clockTime = Date.parse(NOW);
    const goals = new GoalService(new SqliteGoalStore(database), {
      clock: () => {
        clockTime += 1_000;
        return new Date(clockTime);
      },
    });
    const goalA = goals.createUserGoal({
      sessionId,
      objective: "Deliver outcome A.",
      constraints: ["Keep outcome A in the original format."],
      acceptanceCriteria: [
        {
          statement: "The owner confirms the delivered outcome.",
          verifierKind: "manual_confirmation",
          specJson: {},
          mandatory: true,
        },
      ],
    });
    const criterion = goalA.acceptanceCriteria[0];
    if (!criterion) throw new Error("Target change fixture is missing a criterion.");

    const runA = "run-target-a";
    insertCompletedRun(runA);
    const linkA = goals.linkRun({ goalId: goalA.goal.id, runtimeRunId: runA, relation: "primary" });
    const contractA = goals.getRunAcceptanceContract(runA);
    const manualEvidence = new ManualEvidenceService(database);
    const evidenceA = manualEvidence.submit({
      sessionId,
      goalId: goalA.goal.id,
      runId: runA,
      expectedGoalRevision: linkA.goalRevision,
      expectedAcceptanceContractSha256: linkA.acceptanceContractSha256,
      criterionId: criterion.id,
      expectedCriterionRevision: criterion.revision,
      verdict: "passed",
      summary: "The owner confirmed outcome A before the target changed.",
    });
    const persistedEvidenceA = database
      .prepare("select * from evidence_links where id = ?")
      .get(evidenceA.id);
    const goalB = goals.updateTarget(goalA.goal.id, goalA.goal.revision, goalA.goal.updatedAt, {
      objective: "Deliver outcome B.",
      constraints: ["Use the revised format for outcome B."],
    });

    const settlements = new RunSettlementService(
      new SqliteRunSettlementStore(database),
      () => new Date(NOW),
      settledEffects,
    );
    let recovery: CompletionRecoveryService | null = null;
    const decisions = new CompletionDecisionService(new SqliteCompletionDecisionStore(database), {
      onDecisionAvailable: (decision) => {
        if (decision.goalId) recovery?.projectGoal(decision.goalId);
      },
    });
    recovery = new CompletionRecoveryService(database, decisions, manualEvidence, goals, {
      readArtifactRevision: () => null,
    });
    const settle = (runId: string) => {
      settlements.begin({ runId, sessionId });
      settlements.advanceThrough(runId, "runtime_settled", {
        intendedTerminalStatus: "completed",
      });
      const decision = decisions.decide({ runtimeRunId: runId, artifactRevision: null });
      if (!recovery) throw new Error("Completion recovery fixture was not initialized.");
      settleCompletedRunAndProjectGoal(
        { sessionId, runId, outcome: "completed" },
        {
          settlements,
          goalService: goals,
          completionRecoveryService: recovery,
          advanceQueue: vi.fn(),
        },
      );
      return decision;
    };

    const decisionA = settle(runA);
    expect(goals.get(goalA.goal.id).goal).toMatchObject({
      objective: "Deliver outcome B.",
      constraints: ["Use the revised format for outcome B."],
      status: "active",
    });
    expect(decisionA.deliveryStatus).not.toBe("delivered");
    expect(recovery.projectGoal(goalA.goal.id)).toBeNull();
    expect(recovery.recover().failures).toEqual([]);
    expect(goals.get(goalA.goal.id).goal.status).toBe("active");
    expect(goals.getRunLink(runA)).toEqual(linkA);
    expect(goals.getRunAcceptanceContract(runA)).toBe(contractA);
    expect(database.prepare("select * from evidence_links where id = ?").get(evidenceA.id)).toEqual(
      persistedEvidenceA,
    );

    const runB = "run-target-b";
    insertCompletedRun(runB);
    const linkB = goals.linkRun({ goalId: goalB.goal.id, runtimeRunId: runB, relation: "resume" });
    expect(linkB.goalRevision).not.toBe(linkA.goalRevision);
    expect(linkB.acceptanceContractSha256).not.toBe(linkA.acceptanceContractSha256);
    const criterionB = goalB.acceptanceCriteria[0];
    if (!criterionB) throw new Error("Updated target is missing its criterion.");
    const evidenceB = manualEvidence.submit({
      sessionId,
      goalId: goalB.goal.id,
      runId: runB,
      expectedGoalRevision: linkB.goalRevision,
      expectedAcceptanceContractSha256: linkB.acceptanceContractSha256,
      criterionId: criterionB.id,
      expectedCriterionRevision: criterionB.revision,
      verdict: "passed",
      summary: "The owner confirmed the new outcome B.",
    });
    const decisionB = settle(runB);
    expect(decisionB).toMatchObject({ deliveryStatus: "delivered", reasonCode: "VERIFIED" });
    expect(decisionB.evidenceSnapshot.criteria).toContainEqual(
      expect.objectContaining({ evidenceId: evidenceB.id, covered: true }),
    );
    expect(goals.get(goalB.goal.id).goal).toMatchObject({
      objective: "Deliver outcome B.",
      status: "delivered",
    });
    expect(recovery.recover().failures).toEqual([]);
    expect(goals.get(goalB.goal.id).goal.status).toBe("delivered");
    expect(database.prepare("select * from evidence_links where id = ?").get(evidenceA.id)).toEqual(
      persistedEvidenceA,
    );
  });

  it("waits for manual evidence, then uses the persisted artifact revision to deliver and project the Goal", () => {
    const database = openDatabase(":memory:");
    databases.push(database);
    database
      .prepare(
        `insert into sessions(
          id, title, permission_mode, created_at, updated_at, last_opened_at
        ) values(?,?,?,?,?,?)`,
      )
      .run("session-1", "Goal completion", "request_approval", NOW, NOW, NOW);
    database
      .prepare(
        `insert into runtime_runs(
          id, session_id, status, source, created_at, updated_at, completed_at
        ) values(?,?,?,?,?,?,?)`,
      )
      .run("run-1", "session-1", "completed", "desktop", NOW, NOW, NOW);
    database
      .prepare(
        `insert into run_settlements(
          run_id, session_id, phase, intended_terminal_status, reconciliation_state,
          revision, terminal_reason, started_at, updated_at, runtime_settled_at,
          completion_settled_at, session_settled_at, settled_at
        ) values(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        "run-1",
        "session-1",
        "queue_settled",
        "completed",
        "settled",
        12,
        null,
        NOW,
        NOW,
        NOW,
        NOW,
        NOW,
        NOW,
      );

    const goals = new GoalService(new SqliteGoalStore(database));
    const goal = goals.createUserGoal({
      sessionId: "session-1",
      objective: "Deliver the response, artifact and owner confirmation.",
      constraints: [],
      acceptanceCriteria: [
        {
          statement: "The owner confirmed the delivered result.",
          verifierKind: "manual_confirmation",
          specJson: {},
          mandatory: true,
        },
        {
          statement: "The final artifact exists.",
          verifierKind: "artifact_exists",
          specJson: { path: "deliverable.txt" },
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
    const manualCriterion = goal.acceptanceCriteria.find(
      (criterion) => criterion.verifierKind === "manual_confirmation",
    );
    const artifactCriterion = goal.acceptanceCriteria.find(
      (criterion) => criterion.verifierKind === "artifact_exists",
    );
    if (!manualCriterion || !artifactCriterion)
      throw new Error("Goal fixture is missing an acceptance criterion.");

    const manualEvidence = new ManualEvidenceService(database);

    const artifactRevision = "a".repeat(64);
    persistFinalArtifactRevision(database, "run-1", artifactRevision, new Date(NOW));
    database
      .prepare(
        `insert into evidence_links(
          id, goal_id, criterion_id, criterion_revision, runtime_run_id,
          goal_revision, acceptance_contract_sha256, source_kind, source_ref,
          artifact_revision, verdict, summary, created_at
        ) values(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        "artifact-evidence-1",
        goal.goal.id,
        artifactCriterion.id,
        artifactCriterion.revision,
        "run-1",
        goal.goal.revision,
        link.acceptanceContractSha256,
        "eval",
        "artifact-probe-1",
        artifactRevision,
        "passed",
        "The final artifact exists.",
        NOW,
      );

    let recovery: CompletionRecoveryService | null = null;
    const decisions = new CompletionDecisionService(new SqliteCompletionDecisionStore(database), {
      onDecisionAvailable: (decision) => {
        if (decision.goalId) recovery?.projectGoal(decision.goalId);
      },
    });
    recovery = new CompletionRecoveryService(database, decisions, manualEvidence, goals, {
      readArtifactRevision: (runId) => readPersistedFinalArtifactRevision(database, runId),
    });
    const ipc = new GoalIpcService({
      goalService: goals,
      completionDecisionService: decisions,
      manualEvidenceService: manualEvidence,
      readFinalArtifactRevision: (runId) => readPersistedFinalArtifactRevision(database, runId),
      runtimeService: {
        getRun: () => ({
          runId: "run-1",
          sessionId: "session-1",
          status: "completed",
        }),
      } as unknown as GoalIpcServices["runtimeService"],
      repository: {
        getSession: () => ({ id: "session-1" }) as SessionView,
      },
    });

    expect(
      manualEvidence.hasOutstandingMandatoryCriteria({
        sessionId: "session-1",
        runId: "run-1",
      }),
    ).toBe(true);
    expect(decisions.getByRuntimeRunId("run-1")).toBeNull();

    const result = ipc.submitManualEvidence({
      sessionId: "session-1",
      goalId: goal.goal.id,
      runId: "run-1",
      expectedGoalRevision: goal.goal.revision,
      expectedAcceptanceContractSha256: link.acceptanceContractSha256,
      criterionId: manualCriterion.id,
      expectedCriterionRevision: manualCriterion.revision,
      verdict: "passed",
      summary: "The owner inspected and accepted the delivered result.",
    });

    expect(result.completionDecision).toMatchObject({
      runtimeRunId: "run-1",
      goalId: goal.goal.id,
      deliveryStatus: "delivered",
      reasonCode: "VERIFIED",
      artifactRevision,
    });
    expect(
      result.completionDecision?.evidenceSnapshot.criteria.every((criterion) => criterion.covered),
    ).toBe(true);
    expect(goals.get(goal.goal.id).goal.status).toBe("delivered");
  });
});
