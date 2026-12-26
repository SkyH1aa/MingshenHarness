import { afterEach, describe, expect, it } from "vitest";
import type { GoalAggregate, GoalCreateInput } from "../../shared/goal";
import { GoalService } from "../goals/goal-service";
import { ManualEvidenceService } from "../goals/manual-evidence-service";
import { SqliteGoalStore } from "../goals/sqlite-goal-store";
import { openDatabase } from "../storage/database";
import {
  CompletionDecisionService,
  SqliteCompletionDecisionStore,
} from "./completion-decision-service";
import { CompletionRecoveryService } from "./completion-recovery-service";

const START = "2026-12-05T12:00:00.000Z";
const databases: ReturnType<typeof openDatabase>[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

function input(
  sessionId: string,
  verifierKind: "manual_confirmation" | "response_only" = "manual_confirmation",
): GoalCreateInput {
  return {
    sessionId,
    objective: `Recover the ${verifierKind} Goal.`,
    constraints: [],
    acceptanceCriteria: [
      {
        statement: `The ${verifierKind} evidence is complete.`,
        verifierKind,
        specJson: {},
        mandatory: true,
      },
    ],
    budget: {},
  };
}

function fixture(finalArtifactRevision: string | null = null) {
  const database = openDatabase(":memory:");
  databases.push(database);
  for (const sessionId of ["session-1", "session-2"]) {
    database
      .prepare(
        `insert into sessions(
          id, title, permission_mode, created_at, updated_at, last_opened_at
        ) values(?,?,?,?,?,?)`,
      )
      .run(sessionId, sessionId, "request_approval", START, START, START);
  }
  let goalId = 0;
  let criterionId = 0;
  let decisionId = 0;
  const goals = new GoalService(new SqliteGoalStore(database), {
    clock: () => new Date(START),
    idFactory: () => {
      goalId += 1;
      if (goalId % 2 === 1) return `goal-${Math.ceil(goalId / 2)}`;
      criterionId += 1;
      return `criterion-${criterionId}`;
    },
  });
  const manualEvidence = new ManualEvidenceService(database, {
    now: () => new Date(START),
    idFactory: () => `manual-${++criterionId}`,
  });
  const decisions = new CompletionDecisionService(new SqliteCompletionDecisionStore(database), {
    now: () => new Date(START),
    idFactory: () => `decision-${++decisionId}`,
  });
  const recovery = new CompletionRecoveryService(database, decisions, manualEvidence, goals, {
    readArtifactRevision: () => finalArtifactRevision,
  });
  return {
    database,
    goals,
    manualEvidence,
    decisions,
    recovery,
  };
}

function addRun(
  database: ReturnType<typeof openDatabase>,
  input: { id: string; sessionId: string; status: string; createdAt: string },
): void {
  database
    .prepare(
      `insert into runtime_runs(
        id, session_id, status, source, created_at, updated_at, completed_at
      ) values(?,?,?,?,?,?,?)`,
    )
    .run(
      input.id,
      input.sessionId,
      input.status,
      "chat",
      input.createdAt,
      input.createdAt,
      ["completed", "failed", "interrupted", "blocked_policy"].includes(input.status)
        ? input.createdAt
        : null,
    );
  const terminal = ["completed", "failed", "interrupted", "blocked_policy"].includes(input.status);
  database
    .prepare(
      `insert into run_settlements(
        run_id, session_id, phase, intended_terminal_status, reconciliation_state,
        revision, terminal_reason, started_at, updated_at, runtime_settled_at,
        completion_settled_at, session_settled_at, settled_at
      ) values(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      input.id,
      input.sessionId,
      terminal ? "queue_settled" : "pending_effects",
      terminal ? input.status : "pending",
      terminal ? "settled" : "active",
      1,
      null,
      input.createdAt,
      input.createdAt,
      terminal ? input.createdAt : null,
      terminal ? input.createdAt : null,
      terminal ? input.createdAt : null,
      terminal ? input.createdAt : null,
    );
}

function createLinkedGoal(
  f: ReturnType<typeof fixture>,
  inputValue: {
    goal?: GoalCreateInput;
    runId: string;
    status?: string;
    createdAt?: string;
  },
): { goal: GoalAggregate; link: ReturnType<GoalService["linkRun"]> } {
  const sessionId = inputValue.goal?.sessionId ?? "session-1";
  const createdAt = inputValue.createdAt ?? START;
  addRun(f.database, {
    id: inputValue.runId,
    sessionId,
    status: inputValue.status ?? "completed",
    createdAt,
  });
  const goal = f.goals.createUserGoal(inputValue.goal ?? input(sessionId));
  const link = f.goals.linkRun({
    goalId: goal.goal.id,
    runtimeRunId: inputValue.runId,
    relation: "primary",
  });
  return { goal, link };
}

function addAssistantMessage(
  database: ReturnType<typeof openDatabase>,
  inputValue: { runId: string; sessionId: string; messageId: string },
): void {
  const message = {
    id: inputValue.messageId,
    sessionId: inputValue.sessionId,
    seq: 1,
    role: "assistant",
    parts: [{ type: "text", text: "Completed the requested work." }],
    createdAt: START,
  };
  database
    .prepare(
      `insert into messages(id, session_id, seq, role, parts_json, created_at)
       values(?,?,?,?,?,?)`,
    )
    .run(
      message.id,
      message.sessionId,
      message.seq,
      message.role,
      JSON.stringify(message.parts),
      message.createdAt,
    );
  const event = {
    type: "assistant_message",
    sessionId: inputValue.sessionId,
    runId: inputValue.runId,
    message,
  };
  const payloadJson = JSON.stringify(event);
  database
    .prepare(
      `insert into runtime_events(session_id, run_id, seq, type, payload_json, byte_size, created_at)
       values(?,?,?,?,?,?,?)`,
    )
    .run(
      inputValue.sessionId,
      inputValue.runId,
      1,
      event.type,
      payloadJson,
      Buffer.byteLength(payloadJson),
      START,
    );
  const completed = {
    type: "run_completed",
    sessionId: inputValue.sessionId,
    runId: inputValue.runId,
  };
  const completedPayload = JSON.stringify(completed);
  database
    .prepare(
      `insert into runtime_events(session_id, run_id, seq, type, payload_json, byte_size, created_at)
       values(?,?,?,?,?,?,?)`,
    )
    .run(
      inputValue.sessionId,
      inputValue.runId,
      2,
      completed.type,
      completedPayload,
      Buffer.byteLength(completedPayload),
      START,
    );
}

function insertDecision(
  f: ReturnType<typeof fixture>,
  inputValue: {
    id: string;
    goal: GoalAggregate;
    link: ReturnType<GoalService["linkRun"]>;
    runId: string;
    deliveryStatus: "delivered" | "partial" | "failed" | "blocked" | "unknown";
    createdAt: string;
  },
): void {
  const run = f.database
    .prepare("select status from runtime_runs where id = ?")
    .get(inputValue.runId) as { status?: string } | undefined;
  f.database
    .prepare(
      `insert into completion_decisions(
        id, runtime_run_id, session_id, goal_id, runtime_status, delivery_status,
        reason_code, criteria_snapshot_sha256, evidence_snapshot_json,
        unresolved_risks_json, artifact_revision, created_at
      ) values(?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      inputValue.id,
      inputValue.runId,
      inputValue.goal.goal.sessionId,
      inputValue.goal.goal.id,
      run?.status ?? "completed",
      inputValue.deliveryStatus,
      inputValue.deliveryStatus === "delivered" ? "VERIFIED" : "UNRESOLVED_RISKS",
      inputValue.link.acceptanceContractSha256,
      JSON.stringify({ schemaVersion: 1, criteria: [], teams: [] }),
      "[]",
      null,
      inputValue.createdAt,
    );
}

function setLinkTime(
  database: ReturnType<typeof openDatabase>,
  runId: string,
  createdAt: string,
): void {
  database
    .prepare("update goal_run_links set created_at = ? where runtime_run_id = ?")
    .run(createdAt, runId);
}

describe("CompletionRecoveryService", () => {
  it("uses the persisted terminal artifact revision when rebuilding evidence", () => {
    const f = fixture("artifact-1");
    const { goal, link } = createLinkedGoal(f, {
      runId: "run-artifact",
      goal: {
        sessionId: "session-1",
        objective: "Recover artifact evidence.",
        constraints: [],
        acceptanceCriteria: [
          {
            statement: "The final artifact exists.",
            verifierKind: "artifact_exists",
            specJson: { path: "dist/result.txt" },
            mandatory: true,
          },
        ],
        budget: {},
      },
    });
    const criterion = goal.acceptanceCriteria[0];
    if (!criterion) throw new Error("Missing artifact criterion.");
    f.database
      .prepare(
        `insert into evidence_links(
          id, goal_id, criterion_id, criterion_revision, runtime_run_id,
          goal_revision, acceptance_contract_sha256, source_kind, source_ref,
          artifact_revision, verdict, summary, created_at
        ) values(?,?,?,?,?,?,?,'eval',?,?,? ,?,?)`,
      )
      .run(
        "artifact-evidence",
        goal.goal.id,
        criterion.id,
        criterion.revision,
        link.runtimeRunId,
        goal.goal.revision,
        link.acceptanceContractSha256,
        "artifact-eval:fixture",
        "artifact-1",
        "passed",
        "The final artifact exists.",
        START,
      );

    const result = f.recovery.recover();

    expect(result).toMatchObject({
      candidates: 1,
      decisionsCreated: 1,
      goalsProjected: 1,
      failures: [],
    });
    expect(f.decisions.getByRuntimeRunId("run-artifact")).toMatchObject({
      deliveryStatus: "delivered",
      artifactRevision: "artifact-1",
    });
  });

  it("recovers one missing terminal decision and projects the Goal idempotently", () => {
    const f = fixture();
    const { goal, link } = createLinkedGoal(f, { runId: "run-1" });
    const criterion = goal.acceptanceCriteria[0];
    if (!criterion) throw new Error("Missing Goal criterion.");
    f.manualEvidence.submit({
      sessionId: goal.goal.sessionId,
      goalId: goal.goal.id,
      runId: link.runtimeRunId,
      expectedGoalRevision: goal.goal.revision,
      expectedAcceptanceContractSha256: link.acceptanceContractSha256,
      criterionId: criterion.id,
      expectedCriterionRevision: criterion.revision,
      verdict: "passed",
      summary: "The manual acceptance evidence is complete.",
    });

    const first = f.recovery.recover();
    expect(first).toMatchObject({
      candidates: 1,
      decisionsCreated: 1,
      skippedOutstandingEvidence: 0,
      goalsProjected: 1,
      failures: [],
    });
    const projected = f.goals.get(goal.goal.id);
    expect(projected.goal).toMatchObject({
      status: "delivered",
      revision: goal.goal.revision,
      updatedAt: START,
    });

    const second = f.recovery.recover();
    expect(second).toMatchObject({
      candidates: 0,
      decisionsCreated: 0,
      goalsProjected: 0,
      failures: [],
    });
    expect(f.goals.get(goal.goal.id)).toEqual(projected);
    expect(
      f.database.prepare("select count(*) as count from completion_decisions").get()?.count,
    ).toBe(1);
  });

  it("limits targeted recovery and projection to the requested Runtime run", () => {
    const f = fixture();
    const target = createLinkedGoal(f, { runId: "run-target" });
    const untouched = createLinkedGoal(f, { runId: "run-untouched" });
    const criterion = target.goal.acceptanceCriteria[0];
    if (!criterion) throw new Error("Missing target Goal criterion.");
    f.manualEvidence.submit({
      sessionId: target.goal.goal.sessionId,
      goalId: target.goal.goal.id,
      runId: target.link.runtimeRunId,
      expectedGoalRevision: target.goal.goal.revision,
      expectedAcceptanceContractSha256: target.link.acceptanceContractSha256,
      criterionId: criterion.id,
      expectedCriterionRevision: criterion.revision,
      verdict: "passed",
      summary: "The targeted acceptance evidence is complete.",
    });

    expect(f.recovery.recoverRun("run-target")).toMatchObject({
      candidates: 1,
      decisionsCreated: 1,
      skippedOutstandingEvidence: 0,
      goalsProjected: 1,
      failures: [],
    });
    expect(f.decisions.getByRuntimeRunId("run-target")).not.toBeNull();
    expect(f.decisions.getByRuntimeRunId("run-untouched")).toBeNull();
    expect(f.goals.get(target.goal.goal.id).goal.status).toBe("delivered");
    expect(f.goals.get(untouched.goal.goal.id).goal.status).toBe("active");
  });

  it("restores completed response-only evidence and defers only missing manual confirmation", () => {
    const f = fixture();
    const manual = createLinkedGoal(f, {
      runId: "run-manual",
      goal: input("session-1", "manual_confirmation"),
    });
    const response = createLinkedGoal(f, {
      runId: "run-response",
      goal: input("session-1", "response_only"),
    });
    addAssistantMessage(f.database, {
      runId: "run-response",
      sessionId: "session-1",
      messageId: "assistant-response",
    });

    const result = f.recovery.recover();

    expect(result).toMatchObject({
      candidates: 2,
      decisionsCreated: 1,
      skippedOutstandingEvidence: 1,
      goalsProjected: 1,
      failures: [],
    });
    expect(f.goals.get(manual.goal.goal.id).goal.status).toBe("active");
    expect(f.goals.get(response.goal.goal.id).goal.status).toBe("delivered");
    expect(f.decisions.getByRuntimeRunId("run-response")).toMatchObject({
      deliveryStatus: "delivered",
      evidenceSnapshot: {
        criteria: [{ sourceRef: "assistant-response", covered: true }],
      },
    });
    expect(
      f.database
        .prepare(
          "select runtime_run_id, reason_code from completion_decision_deferrals order by runtime_run_id",
        )
        .all(),
    ).toEqual([{ runtime_run_id: "run-manual", reason_code: "MANUAL_EVIDENCE_PENDING" }]);
  });

  it("does not turn failed runtime outcomes into manual-evidence deferrals", () => {
    const f = fixture();
    const { goal, link } = createLinkedGoal(f, {
      runId: "run-failed-manual",
      goal: input("session-1", "manual_confirmation"),
      status: "failed",
    });

    expect(f.recovery.recoverRun(link.runtimeRunId)).toMatchObject({
      candidates: 1,
      decisionsCreated: 1,
      skippedOutstandingEvidence: 0,
      failures: [],
    });
    expect(f.decisions.getByRuntimeRunId(link.runtimeRunId)).toMatchObject({
      runtimeStatus: "failed",
      deliveryStatus: "failed",
    });
    expect(
      f.database
        .prepare(
          "select count(*) as count from completion_decision_deferrals where runtime_run_id = ?",
        )
        .get(link.runtimeRunId),
    ).toEqual({ count: 0 });
    expect(f.goals.get(goal.goal.id).goal.status).toBe("failed");
  });

  it("does not infer response-only evidence without a durable final assistant message", () => {
    const f = fixture();
    const { link } = createLinkedGoal(f, {
      runId: "run-no-response-message",
      goal: input("session-1", "response_only"),
    });

    expect(f.recovery.recoverRun(link.runtimeRunId)).toMatchObject({
      candidates: 1,
      decisionsCreated: 1,
      skippedOutstandingEvidence: 0,
      failures: [],
    });
    expect(f.decisions.getByRuntimeRunId(link.runtimeRunId)).toMatchObject({
      deliveryStatus: "blocked",
      evidenceSnapshot: { criteria: [{ covered: false }] },
    });
    expect(
      f.database
        .prepare(
          "select count(*) as count from completion_decision_deferrals where runtime_run_id = ?",
        )
        .get(link.runtimeRunId),
    ).toEqual({ count: 0 });
  });

  it("ignores Goal links owned only by SubAgent runs", () => {
    const f = fixture();
    const { goal, link } = createLinkedGoal(f, { runId: "run-subagent" });
    f.database
      .prepare("update goal_run_links set relation = 'subagent' where runtime_run_id = ?")
      .run(link.runtimeRunId);

    expect(f.recovery.recoverRun(link.runtimeRunId)).toMatchObject({
      candidates: 0,
      decisionsCreated: 0,
      goalsProjected: 0,
      failures: [],
    });
    expect(f.decisions.getByRuntimeRunId(link.runtimeRunId)).toBeNull();
    expect(f.goals.get(goal.goal.id).goal.status).toBe("active");
  });

  it("retries completion recovery after deferring for manual evidence", () => {
    const f = fixture();
    const { goal, link } = createLinkedGoal(f, { runId: "run-manual-evidence" });

    expect(f.recovery.recoverRun(link.runtimeRunId)).toMatchObject({
      candidates: 1,
      decisionsCreated: 0,
      skippedOutstandingEvidence: 1,
      failures: [],
    });
    expect(f.decisions.getByRuntimeRunId(link.runtimeRunId)).toBeNull();
    expect(
      f.database
        .prepare("select reason_code from completion_decision_deferrals where runtime_run_id = ?")
        .get(link.runtimeRunId),
    ).toEqual({ reason_code: "MANUAL_EVIDENCE_PENDING" });

    const criterion = goal.acceptanceCriteria[0];
    if (!criterion) throw new Error("Missing Goal criterion.");
    f.manualEvidence.submit({
      sessionId: goal.goal.sessionId,
      goalId: goal.goal.id,
      runId: link.runtimeRunId,
      expectedGoalRevision: goal.goal.revision,
      expectedAcceptanceContractSha256: link.acceptanceContractSha256,
      criterionId: criterion.id,
      expectedCriterionRevision: criterion.revision,
      verdict: "passed",
      summary: "The manual acceptance evidence is complete.",
    });

    expect(f.recovery.recoverRun(link.runtimeRunId)).toMatchObject({
      candidates: 1,
      decisionsCreated: 1,
      skippedOutstandingEvidence: 0,
      failures: [],
    });
    expect(f.decisions.getByRuntimeRunId(link.runtimeRunId)).not.toBeNull();
  });

  it("does not create or project a delivered decision for a legacy run without settlement history", () => {
    const f = fixture();
    const { goal } = createLinkedGoal(f, { runId: "run-legacy" });
    f.database.prepare("delete from run_settlements where run_id = ?").run("run-legacy");

    const result = f.recovery.recover();

    expect(result).toMatchObject({
      candidates: 1,
      decisionsCreated: 0,
      skippedUnreadySettlement: 1,
      goalsProjected: 0,
      failures: [],
    });
    expect(f.decisions.getByRuntimeRunId("run-legacy")).toBeNull();
    expect(f.goals.get(goal.goal.id).goal.status).toBe("active");
  });

  it("defers Goal projection until the final queue settlement is durable", () => {
    const f = fixture();
    const { goal, link } = createLinkedGoal(f, { runId: "run-finality" });
    const criterion = goal.acceptanceCriteria[0];
    if (!criterion) throw new Error("Missing Goal criterion.");
    f.manualEvidence.submit({
      sessionId: goal.goal.sessionId,
      goalId: goal.goal.id,
      runId: link.runtimeRunId,
      expectedGoalRevision: goal.goal.revision,
      expectedAcceptanceContractSha256: link.acceptanceContractSha256,
      criterionId: criterion.id,
      expectedCriterionRevision: criterion.revision,
      verdict: "passed",
      summary: "The final acceptance evidence is complete.",
    });
    f.database
      .prepare(
        `update run_settlements
         set phase = 'runtime_settled',
             reconciliation_state = 'active',
             completion_settled_at = null,
             session_settled_at = null,
             settled_at = null
         where run_id = ?`,
      )
      .run("run-finality");

    expect(f.recovery.recover()).toMatchObject({
      candidates: 1,
      decisionsCreated: 1,
      goalsProjected: 0,
      failures: [],
    });
    expect(f.decisions.getByRuntimeRunId("run-finality")).toMatchObject({
      deliveryStatus: "delivered",
    });
    expect(f.goals.get(goal.goal.id).goal.status).toBe("active");

    f.database
      .prepare(
        `update run_settlements
         set phase = 'queue_settled',
             reconciliation_state = 'settled',
             completion_settled_at = ?,
             session_settled_at = ?,
             settled_at = ?
         where run_id = ?`,
      )
      .run(START, START, START, "run-finality");

    expect(f.recovery.recover()).toMatchObject({
      candidates: 0,
      decisionsCreated: 0,
      goalsProjected: 1,
      failures: [],
    });
    expect(f.goals.get(goal.goal.id).goal.status).toBe("delivered");
  });

  it("skips a Goal-bound run whose settlement has not reached the runtime phase", () => {
    const f = fixture();
    const { goal } = createLinkedGoal(f, { runId: "run-pre-runtime" });
    f.database
      .prepare(
        `update run_settlements
         set phase = 'checkpoint_settled',
             reconciliation_state = 'active',
             runtime_settled_at = null,
             completion_settled_at = null,
             session_settled_at = null,
             settled_at = null
         where run_id = ?`,
      )
      .run("run-pre-runtime");

    const result = f.recovery.recover();

    expect(result).toMatchObject({
      candidates: 1,
      decisionsCreated: 0,
      skippedUnreadySettlement: 1,
      failures: [],
    });
    expect(f.decisions.getByRuntimeRunId("run-pre-runtime")).toBeNull();
    expect(f.goals.get(goal.goal.id).goal.status).toBe("active");
  });

  it("does not project an older decision while a current run is active", () => {
    const f = fixture();
    const old = createLinkedGoal(f, { runId: "run-old" });
    insertDecision(f, {
      id: "decision-old",
      goal: old.goal,
      link: old.link,
      runId: "run-old",
      deliveryStatus: "delivered",
      createdAt: START,
    });
    addRun(f.database, {
      id: "run-active",
      sessionId: old.goal.goal.sessionId,
      status: "running",
      createdAt: "2026-12-05T12:01:00.000Z",
    });
    f.goals.linkRun({
      goalId: old.goal.goal.id,
      runtimeRunId: "run-active",
      relation: "resume",
    });
    setLinkTime(f.database, "run-old", START);
    setLinkTime(f.database, "run-active", "2026-12-05T12:01:00.000Z");

    expect(f.recovery.projectGoal(old.goal.goal.id)).toBeNull();
    expect(f.goals.get(old.goal.goal.id).goal.status).toBe("active");
  });

  it("projects the latest current terminal decision instead of an older status", () => {
    const f = fixture();
    const old = createLinkedGoal(f, {
      runId: "run-older",
      createdAt: "2026-12-05T12:00:00.000Z",
    });
    insertDecision(f, {
      id: "decision-older",
      goal: old.goal,
      link: old.link,
      runId: "run-older",
      deliveryStatus: "failed",
      createdAt: "2026-12-05T12:01:00.000Z",
    });
    addRun(f.database, {
      id: "run-newer",
      sessionId: old.goal.goal.sessionId,
      status: "completed",
      createdAt: "2026-12-05T12:02:00.000Z",
    });
    const newer = f.goals.linkRun({
      goalId: old.goal.goal.id,
      runtimeRunId: "run-newer",
      relation: "resume",
    });
    insertDecision(f, {
      id: "decision-newer",
      goal: old.goal,
      link: newer,
      runId: "run-newer",
      deliveryStatus: "delivered",
      createdAt: "2026-12-05T12:03:00.000Z",
    });

    expect(f.recovery.projectGoal(old.goal.goal.id)?.goal.status).toBe("delivered");
    expect(f.goals.get(old.goal.goal.id).goal.revision).toBe(old.goal.goal.revision);
  });

  it("does not let an older decision override a newer terminal run without a decision", () => {
    const f = fixture();
    const old = createLinkedGoal(f, {
      runId: "run-older-with-decision",
      createdAt: "2026-12-05T12:00:00.000Z",
    });
    insertDecision(f, {
      id: "decision-older",
      goal: old.goal,
      link: old.link,
      runId: "run-older-with-decision",
      deliveryStatus: "failed",
      createdAt: "2026-12-05T12:01:00.000Z",
    });
    addRun(f.database, {
      id: "run-newer-pending",
      sessionId: old.goal.goal.sessionId,
      status: "interrupted",
      createdAt: "2026-12-05T12:02:00.000Z",
    });
    f.goals.linkRun({
      goalId: old.goal.goal.id,
      runtimeRunId: "run-newer-pending",
      relation: "resume",
    });
    setLinkTime(f.database, "run-older-with-decision", START);
    setLinkTime(f.database, "run-newer-pending", "2026-12-05T12:02:00.000Z");

    expect(f.recovery.projectGoal(old.goal.goal.id)).toBeNull();
    expect(f.goals.get(old.goal.goal.id).goal.status).toBe("active");
  });

  it("ignores runs bound to a stale Goal revision", () => {
    const f = fixture();
    const stale = createLinkedGoal(f, { runId: "run-stale" });
    insertDecision(f, {
      id: "decision-stale",
      goal: stale.goal,
      link: stale.link,
      runId: "run-stale",
      deliveryStatus: "delivered",
      createdAt: START,
    });
    const criterion = stale.goal.acceptanceCriteria[0];
    if (!criterion) throw new Error("Missing Goal criterion.");
    f.goals.update(stale.goal.goal.id, stale.goal.goal.revision, {
      objective: stale.goal.goal.objective,
      constraints: stale.goal.goal.constraints,
      acceptanceCriteria: [
        {
          id: criterion.id,
          statement: "A revised manual acceptance contract.",
          verifierKind: "manual_confirmation",
          specJson: {},
          mandatory: true,
        },
      ],
      budget: stale.goal.budget,
    });

    expect(f.recovery.projectGoal(stale.goal.goal.id)).toBeNull();
    expect(f.goals.get(stale.goal.goal.id).goal).toMatchObject({
      status: "active",
      revision: 2,
    });
  });
});
