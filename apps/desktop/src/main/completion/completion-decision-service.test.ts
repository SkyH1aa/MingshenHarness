import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type {
  AcceptanceCriterion,
  GoalAcceptanceVerifierKind,
  GoalJsonObject,
} from "../../shared/goal";
import { canonicalAcceptanceContract } from "../../shared/goal";
import { openDatabase } from "../storage/database";
import {
  CompletionDecisionService,
  SqliteCompletionDecisionStore,
} from "./completion-decision-service";

const TIME = "2026-12-05T12:00:00.000Z";
const databases: ReturnType<typeof openDatabase>[] = [];
const VERIFIER_KINDS = [
  "command_exit",
  "test_result",
  "artifact_exists",
  "artifact_hash",
  "artifact_content",
  "office_receipt",
  "visual_render",
  "manual_confirmation",
  "response_only",
] as const satisfies readonly GoalAcceptanceVerifierKind[];
const ARTIFACT_VERIFIER_KINDS = new Set<GoalAcceptanceVerifierKind>([
  "command_exit",
  "test_result",
  "artifact_exists",
  "artifact_hash",
  "artifact_content",
  "office_receipt",
  "visual_render",
]);

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

function fixture(
  options: {
    verifierKind?: GoalAcceptanceVerifierKind;
    withEvidence?: boolean;
    optionalCriterion?: { evidenceVerdict: "passed" | "failed" };
  } = {},
) {
  const verifierKind = options.verifierKind ?? "command_exit";
  const artifactBacked = ARTIFACT_VERIFIER_KINDS.has(verifierKind);
  const database = openDatabase(":memory:");
  databases.push(database);
  database
    .prepare(
      `insert into sessions(
        id, title, permission_mode, created_at, updated_at, last_opened_at
      ) values(?,?,?,?,?,?)`,
    )
    .run("session-1", "Completion", "request_approval", TIME, TIME, TIME);
  database
    .prepare(
      `insert into runtime_runs(
        id, session_id, status, source, created_at, updated_at, completed_at
      ) values(?,?,?,?,?,?,?)`,
    )
    .run("run-1", "session-1", "completed", "desktop", TIME, TIME, TIME);
  insertReadySettlement(database, "run-1", "session-1", "completed");

  const criterion: AcceptanceCriterion = {
    id: "criterion-1",
    goalId: "goal-1",
    statement: `The ${verifierKind} verifier has current evidence.`,
    verifierKind,
    specJson: { fixture: verifierKind } satisfies GoalJsonObject,
    mandatory: true,
    ordinal: 0,
    revision: 1,
  };
  const optionalCriterion: AcceptanceCriterion | null = options.optionalCriterion
    ? {
        id: "criterion-2",
        goalId: "goal-1",
        statement: "The optional fixture evidence is recorded.",
        verifierKind: "manual_confirmation",
        specJson: { fixture: "optional" } satisfies GoalJsonObject,
        mandatory: false,
        ordinal: 1,
        revision: 1,
      }
    : null;
  const criteria = optionalCriterion ? [criterion, optionalCriterion] : [criterion];
  const contract = canonicalAcceptanceContract("goal-1", 1, criteria);
  const contractSha256 = createHash("sha256").update(contract).digest("hex");
  database
    .prepare(
      `insert into goals(
        id, session_id, objective, constraints_json, status, revision,
        created_by, confirmed_at, created_at, updated_at
      ) values(?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      "goal-1",
      "session-1",
      "Deliver a verified fixture.",
      "[]",
      "active",
      1,
      "user",
      TIME,
      TIME,
      TIME,
    );
  const insertCriterion = database.prepare(
    `insert into acceptance_criteria(
      id, goal_id, statement, verifier_kind, spec_json, mandatory,
      ordinal, revision
    ) values(?,?,?,?,?,?,?,?)`,
  );
  const insertCurrentCriterion = database.prepare(
    `insert into goal_acceptance_current(goal_id, criterion_id, criterion_revision, ordinal)
     values(?,?,?,?)`,
  );
  for (const item of criteria) {
    insertCriterion.run(
      item.id,
      item.goalId,
      item.statement,
      item.verifierKind,
      JSON.stringify(item.specJson),
      item.mandatory ? 1 : 0,
      item.ordinal,
      item.revision,
    );
    insertCurrentCriterion.run("goal-1", item.id, item.revision, item.ordinal);
  }
  database
    .prepare(
      `insert into acceptance_contracts(
        goal_id, goal_revision, contract_sha256, contract_json, created_at
      ) values(?,?,?,?,?)`,
    )
    .run("goal-1", 1, contractSha256, contract, TIME);
  database.prepare(`insert into goal_budgets(goal_id, updated_at) values(?,?)`).run("goal-1", TIME);
  database
    .prepare(
      `insert into goal_run_links(
        id, goal_id, runtime_run_id, relation, goal_revision,
        acceptance_contract_sha256, budget_json, created_at
      ) values(?,?,?,?,?,?,?,?)`,
    )
    .run(
      "link-1",
      "goal-1",
      "run-1",
      "primary",
      1,
      contractSha256,
      JSON.stringify({
        maxSteps: null,
        maxToolCalls: null,
        maxRetries: null,
        maxDurationMs: null,
        maxParallelAgents: null,
        maxTokens: null,
      }),
      TIME,
    );
  database
    .prepare(
      `insert into verification_jobs(
        id, goal_id, parent_run_id, goal_revision, acceptance_contract_sha256,
        attempt, idempotency_key, status, created_at, updated_at
      ) values(?,?,?,?,?,?,?,?,?,?)`,
    )
    .run("job-1", "goal-1", "run-1", 1, contractSha256, 1, "job-key", "passed", TIME, TIME);
  database
    .prepare(
      `insert into verification_commands(
        id, job_id, ordinal, command, dispatch_attempt_id, tool_call_id,
        dispatch_phase, exit_status, exit_code, output_summary, artifact_revision,
        idempotency_key, revision, created_at, updated_at
      ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      "command-1",
      "job-1",
      0,
      "fixture test",
      "dispatch-1",
      "tool-call-1",
      "settled",
      "exited",
      0,
      "passed",
      "artifact-1",
      "command-key",
      2,
      TIME,
      TIME,
    );
  database
    .prepare(
      `insert into verification_receipts(
        id, job_id, command_id, dispatch_attempt_id, tool_call_id,
        status, exit_status, exit_code, output_summary, artifact_revision, created_at
      ) values(?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      "receipt-1",
      "job-1",
      "command-1",
      "dispatch-1",
      "tool-call-1",
      "passed",
      "exited",
      0,
      "passed",
      "artifact-1",
      TIME,
    );
  if (options.withEvidence !== false)
    insertEvidence(database, {
      id: "evidence-1",
      sourceKind: artifactBacked ? "verification_receipt" : "manual",
      sourceRef: artifactBacked ? "receipt-1" : `manual-${verifierKind}`,
      verdict: "passed",
      artifactRevision: artifactBacked ? "artifact-1" : null,
      createdAt: TIME,
    });
  if (optionalCriterion && options.optionalCriterion)
    insertEvidence(database, {
      id: "evidence-optional",
      criterionId: optionalCriterion.id,
      criterionRevision: optionalCriterion.revision,
      sourceKind: "manual",
      sourceRef: "manual-optional",
      verdict: options.optionalCriterion.evidenceVerdict,
      artifactRevision: null,
      createdAt: TIME,
    });
  return { database, service: serviceFor(database) };
}

function insertReadySettlement(
  database: ReturnType<typeof openDatabase>,
  runId: string,
  sessionId: string,
  intendedTerminalStatus: "completed" | "failed" | "interrupted" | "blocked_policy",
) {
  database
    .prepare(
      `insert into run_settlements(
        run_id, session_id, phase, intended_terminal_status, reconciliation_state,
        revision, terminal_reason, started_at, updated_at, runtime_settled_at
      ) values(?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      runId,
      sessionId,
      "runtime_settled",
      intendedTerminalStatus,
      "active",
      1,
      null,
      TIME,
      TIME,
      TIME,
    );
}

function serviceFor(database: ReturnType<typeof openDatabase>) {
  let id = 0;
  return new CompletionDecisionService(new SqliteCompletionDecisionStore(database), {
    now: () => new Date(TIME),
    idFactory: () => `decision-${++id}`,
  });
}

function insertEvidence(
  database: ReturnType<typeof openDatabase>,
  input: {
    id: string;
    criterionId?: string;
    criterionRevision?: number;
    sourceKind?: "verification_receipt" | "manual";
    sourceRef: string;
    verdict: string;
    artifactRevision: string | null;
    createdAt: string;
  },
) {
  database
    .prepare(
      `insert into evidence_links(
        id, goal_id, criterion_id, criterion_revision, runtime_run_id,
        goal_revision, acceptance_contract_sha256, source_kind, source_ref,
        artifact_revision, verdict, summary, created_at
      ) values(
        ?, 'goal-1', ?, ?, 'run-1', 1,
        (select contract_sha256 from acceptance_contracts where goal_id='goal-1' and goal_revision=1),
        ?, ?, ?, ?, 'fixture evidence', ?
      )`,
    )
    .run(
      input.id,
      input.criterionId ?? "criterion-1",
      input.criterionRevision ?? 1,
      input.sourceKind ?? "verification_receipt",
      input.sourceRef,
      input.artifactRevision,
      input.verdict,
      input.createdAt,
    );
}

function setJsonSetting(database: ReturnType<typeof openDatabase>, key: string, value: unknown) {
  database
    .prepare(
      `insert into app_settings(key, value_json, updated_at) values(?,?,?)
       on conflict(key) do update set value_json=excluded.value_json, updated_at=excluded.updated_at`,
    )
    .run(key, JSON.stringify(value), TIME);
}

function seedSettledTeam(
  database: ReturnType<typeof openDatabase>,
  options: { snapshotMemberIds?: readonly string[] } = {},
) {
  const childSessionId = "child-session-1";
  const childRunId = "child-run-1";
  const resultMessageId = "child-result-1";
  const snapshotMemberIds = options.snapshotMemberIds ?? ["member-1"];
  database
    .prepare(
      `insert into sessions(
        id, title, parent_session_id, permission_mode, created_at, updated_at, last_opened_at
      ) values(?,?,?,?,?,?,?)`,
    )
    .run(childSessionId, "Completion child", "session-1", "request_approval", TIME, TIME, TIME);
  database
    .prepare(
      `insert into runtime_runs(
        id, session_id, status, source, created_at, updated_at, completed_at
      ) values(?,?,?,?,?,?,?)`,
    )
    .run(childRunId, childSessionId, "completed", "team", TIME, TIME, TIME);
  database
    .prepare(
      `insert into messages(id, session_id, seq, role, parts_json, created_at)
       values(?,?,?,?,?,?)`,
    )
    .run(
      resultMessageId,
      childSessionId,
      1,
      "assistant",
      JSON.stringify([{ type: "text", text: "Durable child result" }]),
      TIME,
    );
  setJsonSetting(database, "agentTeams.run.run-1", {
    snapshot: {
      runId: "run-1",
      sessionId: "session-1",
      teamId: "team-1",
      teamRevision: 1,
      members: snapshotMemberIds.map((memberId) => ({
        id: memberId,
        agentProfileId: `profile-${memberId}`,
      })),
    },
  });
  setJsonSetting(database, `scheduler.parentRun.${childRunId}`, {
    parentRunId: "run-1",
    parentSessionId: "session-1",
    childSessionId,
    kind: "team",
  });
  database
    .prepare(
      `insert into team_member_bindings(
        id, parent_run_id, parent_session_id, team_id, team_revision,
        member_id, wave, dispatch_attempt_id, call_id, child_session_id,
        child_run_id, spawn_input_sha256, result_message_id, state,
        state_version, result_json, created_at, updated_at
      ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      "team-binding-1",
      "run-1",
      "session-1",
      "team-1",
      1,
      "member-1",
      0,
      "dispatch-team-1",
      "call-team-1",
      childSessionId,
      childRunId,
      "a".repeat(64),
      resultMessageId,
      "settled",
      3,
      JSON.stringify({ outcome: "completed", resultRef: `child-run:${childRunId}` }),
      TIME,
      TIME,
    );
  return { childSessionId, childRunId, resultMessageId };
}

describe("CompletionDecisionService", () => {
  it.each(VERIFIER_KINDS)(
    "accepts current mandatory evidence for the %s verifier",
    (verifierKind) => {
      const { service } = fixture({ verifierKind });
      const artifactRevision = ARTIFACT_VERIFIER_KINDS.has(verifierKind) ? "artifact-1" : null;

      const decision = service.decide({
        runtimeRunId: "run-1",
        artifactRevision,
      });

      expect(decision).toMatchObject({
        runtimeStatus: "completed",
        deliveryStatus: "delivered",
        reasonCode: "VERIFIED",
        artifactRevision,
      });
      expect(decision.evidenceSnapshot.criteria).toEqual([
        expect.objectContaining({
          criterionId: "criterion-1",
          verifierKind,
          verdict: "passed",
          covered: true,
          artifactRevision,
        }),
      ]);
    },
  );

  it("persists one delivered decision when a mandatory verifier and artifact are current", () => {
    const { database, service } = fixture();
    const decision = service.decide({
      runtimeRunId: "run-1",
      artifactRevision: "artifact-1",
    });
    expect(decision).toMatchObject({
      runtimeRunId: "run-1",
      runtimeStatus: "completed",
      deliveryStatus: "delivered",
      reasonCode: "VERIFIED",
      goalId: "goal-1",
      artifactRevision: "artifact-1",
    });
    expect(decision.evidenceSnapshot.criteria).toEqual([
      expect.objectContaining({
        criterionId: "criterion-1",
        verdict: "passed",
        covered: true,
      }),
    ]);
    expect(service.decide({ runtimeRunId: "run-1" })).toEqual(decision);
    expect(
      database.prepare("select count(*) as count from completion_decisions").get()?.count,
    ).toBe(1);
    expect(() =>
      database.prepare("update completion_decisions set delivery_status='failed'").run(),
    ).toThrow(/immutable/i);
  });

  it("records optional criteria without using them as a delivery gate", () => {
    const { service } = fixture({
      optionalCriterion: { evidenceVerdict: "failed" },
    });

    const decision = service.decide({
      runtimeRunId: "run-1",
      artifactRevision: "artifact-1",
    });

    expect(decision).toMatchObject({
      deliveryStatus: "delivered",
      reasonCode: "VERIFIED",
    });
    expect(decision.evidenceSnapshot.criteria).toEqual([
      expect.objectContaining({
        criterionId: "criterion-1",
        mandatory: true,
        verdict: "passed",
        covered: true,
      }),
      expect.objectContaining({
        criterionId: "criterion-2",
        mandatory: false,
        verdict: "failed",
        covered: false,
      }),
    ]);
    expect(decision.unresolvedRisks).toEqual([]);
  });

  it("fails closed when the latest evidence is a failure", () => {
    const { database, service } = fixture();
    insertEvidence(database, {
      id: "failure-1",
      sourceRef: "receipt-1",
      verdict: "failed",
      artifactRevision: "artifact-1",
      createdAt: "2026-12-05T12:01:00.000Z",
    });
    const decision = service.decide({
      runtimeRunId: "run-1",
      artifactRevision: "artifact-1",
    });
    expect(decision).toMatchObject({
      deliveryStatus: "failed",
      reasonCode: "ACCEPTANCE_FAILED",
    });
    expect(decision.evidenceSnapshot.criteria[0]).toMatchObject({
      verdict: "failed",
      covered: false,
    });
  });

  it("blocks a completed runtime that has no Goal acceptance binding", () => {
    const { database, service } = fixture();
    database
      .prepare(
        `insert into runtime_runs(
          id, session_id, status, source, created_at, updated_at, completed_at
        ) values(?,?,?,?,?,?,?)`,
      )
      .run("run-no-goal", "session-1", "completed", "desktop", TIME, TIME, TIME);
    insertReadySettlement(database, "run-no-goal", "session-1", "completed");
    const decision = service.decide({ runtimeRunId: "run-no-goal" });
    expect(decision).toMatchObject({
      deliveryStatus: "blocked",
      reasonCode: "GOAL_BINDING_MISSING",
      goalId: null,
    });
    expect(decision.criteriaSnapshotSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("blocks delivery when the receipt artifact revision is stale", () => {
    const { service } = fixture();
    const decision = service.decide({
      runtimeRunId: "run-1",
      artifactRevision: "artifact-2",
    });
    expect(decision).toMatchObject({
      deliveryStatus: "blocked",
      reasonCode: "ACCEPTANCE_INCOMPLETE",
    });
    expect(decision.evidenceSnapshot.criteria[0]).toMatchObject({
      covered: false,
      issue: expect.stringMatching(/artifact revision/i),
    });
  });

  it("blocks artifact-backed verifiers when no terminal artifact revision is supplied", () => {
    const { service } = fixture();
    const decision = service.decide({ runtimeRunId: "run-1" });
    expect(decision).toMatchObject({
      deliveryStatus: "blocked",
      reasonCode: "ACCEPTANCE_INCOMPLETE",
    });
    expect(decision.evidenceSnapshot.criteria[0]).toMatchObject({
      covered: false,
      issue: expect.stringMatching(/artifact revision/i),
    });
  });

  it("blocks a completed runtime when mandatory evidence is missing", () => {
    const { service } = fixture({ withEvidence: false });
    const decision = service.decide({
      runtimeRunId: "run-1",
      artifactRevision: "artifact-1",
    });

    expect(decision).toMatchObject({
      runtimeStatus: "completed",
      deliveryStatus: "blocked",
      reasonCode: "ACCEPTANCE_INCOMPLETE",
    });
    expect(decision.evidenceSnapshot.criteria[0]).toMatchObject({
      evidenceId: null,
      verdict: "missing",
      covered: false,
      issue: expect.stringMatching(/no evidence/i),
    });
  });

  it("blocks delivery when the frozen Goal revision and contract are stale", () => {
    const { database, service } = fixture();
    const currentCriterion: AcceptanceCriterion = {
      id: "criterion-1",
      goalId: "goal-1",
      statement: "The changed fixture test exits zero.",
      verifierKind: "command_exit",
      specJson: { command: "changed fixture test" } satisfies GoalJsonObject,
      mandatory: true,
      ordinal: 0,
      revision: 2,
    };
    const currentContract = canonicalAcceptanceContract("goal-1", 2, [currentCriterion]);
    const currentContractSha256 = createHash("sha256").update(currentContract).digest("hex");
    database
      .prepare(
        `insert into acceptance_criteria(
          id, goal_id, statement, verifier_kind, spec_json, mandatory,
          ordinal, revision
        ) values(?,?,?,?,?,?,?,?)`,
      )
      .run(
        currentCriterion.id,
        currentCriterion.goalId,
        currentCriterion.statement,
        currentCriterion.verifierKind,
        JSON.stringify(currentCriterion.specJson),
        1,
        currentCriterion.ordinal,
        currentCriterion.revision,
      );
    database
      .prepare(
        `insert into acceptance_contracts(
          goal_id, goal_revision, contract_sha256, contract_json, created_at
        ) values(?,?,?,?,?)`,
      )
      .run("goal-1", 2, currentContractSha256, currentContract, TIME);
    database.prepare("update goals set revision = 2, updated_at = ? where id = 'goal-1'").run(TIME);
    database
      .prepare(
        `update goal_acceptance_current
         set criterion_revision = ? where goal_id = 'goal-1' and criterion_id = 'criterion-1'`,
      )
      .run(currentCriterion.revision);

    const decision = service.decide({
      runtimeRunId: "run-1",
      artifactRevision: "artifact-1",
    });

    expect(decision).toMatchObject({
      goalId: "goal-1",
      deliveryStatus: "blocked",
      reasonCode: "GOAL_BINDING_STALE",
    });
    expect(decision.unresolvedRisks).toContainEqual({
      code: "GOAL_BINDING_STALE",
      summary: expect.stringMatching(/current and eligible/i),
    });
  });

  it("does not deliver when a team member has not settled", () => {
    const { database, service } = fixture();
    database
      .prepare(
        `insert into team_member_bindings(
          id, parent_run_id, parent_session_id, team_id, team_revision,
          member_id, wave, dispatch_attempt_id, call_id, child_session_id,
          child_run_id, spawn_input_sha256, state, created_at, updated_at
        ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        "binding-1",
        "run-1",
        "session-1",
        "team-1",
        1,
        "member-1",
        0,
        "dispatch-team-1",
        "call-team-1",
        "session-1",
        null,
        "spawn-hash",
        "child_started",
        TIME,
        TIME,
      );
    const decision = service.decide({
      runtimeRunId: "run-1",
      artifactRevision: "artifact-1",
    });
    expect(decision).toMatchObject({
      deliveryStatus: "partial",
      reasonCode: "TEAM_INCOMPLETE",
    });
    expect(decision.evidenceSnapshot.teams[0]).toMatchObject({
      memberId: "member-1",
      issue: expect.stringMatching(/not settled/i),
    });
  });

  it("does not pass the team gate when a team run has no durable member bindings", () => {
    const { database, service } = fixture();
    database
      .prepare("insert into app_settings(key, value_json, updated_at) values(?,?,?)")
      .run("agentTeams.run.run-1", JSON.stringify({ snapshot: { runId: "run-1" } }), TIME);

    const decision = service.decide({
      runtimeRunId: "run-1",
      artifactRevision: "artifact-1",
    });

    expect(decision).toMatchObject({
      deliveryStatus: "partial",
      reasonCode: "TEAM_INCOMPLETE",
    });
    expect(decision.evidenceSnapshot.teams).toEqual([]);
    expect(decision.unresolvedRisks).toContainEqual({
      code: "TEAM_MEMBERS_NOT_BOUND",
      summary: expect.stringMatching(/no durable member binding/i),
    });
  });

  it.each([
    {
      name: "a missing prepared member",
      memberIds: ["member-1", "member-2"],
      riskCode: "TEAM_MEMBER_SET_MISMATCH",
      riskSummary: /missing: member-2/i,
    },
    {
      name: "an unexpected durable member",
      memberIds: ["other-member"],
      riskCode: "TEAM_MEMBER_SET_MISMATCH",
      riskSummary: /unexpected: member-1/i,
    },
    {
      name: "an empty member set",
      memberIds: [],
      riskCode: "TEAM_PREPARATION_INVALID",
      riskSummary: /snapshot is missing or invalid/i,
    },
    {
      name: "a member count above the supported limit",
      memberIds: Array.from({ length: 9 }, (_, index) => `member-${index + 1}`),
      riskCode: "TEAM_PREPARATION_INVALID",
      riskSummary: /snapshot is missing or invalid/i,
    },
  ])("downgrades $name to partial", ({ memberIds, riskCode, riskSummary }) => {
    const { database, service } = fixture();
    seedSettledTeam(database, { snapshotMemberIds: memberIds });

    const decision = service.decide({
      runtimeRunId: "run-1",
      artifactRevision: "artifact-1",
    });

    expect(decision).toMatchObject({
      deliveryStatus: "partial",
      reasonCode: "TEAM_INCOMPLETE",
    });
    expect(decision.unresolvedRisks).toContainEqual({
      code: riskCode,
      summary: expect.stringMatching(riskSummary),
    });
  });

  it.each([
    {
      name: "missing",
      mutate: (database: ReturnType<typeof openDatabase>) =>
        database
          .prepare("delete from app_settings where key = 'scheduler.parentRun.child-run-1'")
          .run(),
    },
    {
      name: "bound to a different kind",
      mutate: (database: ReturnType<typeof openDatabase>) =>
        setJsonSetting(database, "scheduler.parentRun.child-run-1", {
          parentRunId: "run-1",
          parentSessionId: "session-1",
          childSessionId: "child-session-1",
          kind: "subagent",
        }),
    },
  ])("downgrades a $name delegated parent link to partial", ({ mutate }) => {
    const { database, service } = fixture();
    seedSettledTeam(database);
    mutate(database);

    const decision = service.decide({
      runtimeRunId: "run-1",
      artifactRevision: "artifact-1",
    });

    expect(decision).toMatchObject({
      deliveryStatus: "partial",
      reasonCode: "TEAM_INCOMPLETE",
    });
    expect(decision.unresolvedRisks).toContainEqual({
      code: "TEAM_member-1",
      summary: expect.stringMatching(/binding, child ownership, or result message/i),
    });
  });

  it.each([
    {
      name: "whitespace-only assistant text",
      role: "assistant",
      parts: [{ type: "text", text: "   " }],
    },
    {
      name: "a non-assistant result message",
      role: "user",
      parts: [{ type: "text", text: "Not a child assistant result" }],
    },
  ])("downgrades $name to partial", ({ role, parts }) => {
    const { database, service } = fixture();
    const seeded = seedSettledTeam(database);
    database
      .prepare("update messages set role=?, parts_json=? where id=?")
      .run(role, JSON.stringify(parts), seeded.resultMessageId);

    const decision = service.decide({
      runtimeRunId: "run-1",
      artifactRevision: "artifact-1",
    });

    expect(decision).toMatchObject({
      deliveryStatus: "partial",
      reasonCode: "TEAM_INCOMPLETE",
    });
    expect(decision.unresolvedRisks).toContainEqual({
      code: "TEAM_member-1",
      summary: expect.stringMatching(/binding, child ownership, or result message/i),
    });
  });

  it("revalidates a delivered team decision conservatively when durable evidence mutates", () => {
    const { database, service } = fixture();
    const seeded = seedSettledTeam(database);
    const delivered = service.decide({
      runtimeRunId: "run-1",
      artifactRevision: "artifact-1",
    });
    expect(delivered).toMatchObject({
      deliveryStatus: "delivered",
      reasonCode: "VERIFIED",
    });

    database.prepare("update messages set role='user' where id=?").run(seeded.resultMessageId);

    const revalidated = service.getByRuntimeRunId("run-1");
    expect(revalidated).not.toBeNull();
    if (!revalidated) throw new Error("Expected a revalidated completion decision.");
    expect(revalidated).toMatchObject({
      deliveryStatus: "partial",
      reasonCode: "TEAM_INCOMPLETE",
      evidenceSnapshot: {
        teams: [
          expect.objectContaining({
            memberId: "member-1",
            issue: expect.stringMatching(/binding, child ownership, or result message/i),
          }),
        ],
      },
    });
    expect(revalidated.unresolvedRisks).toContainEqual({
      code: "TEAM_EVIDENCE_RECHECK_FAILED",
      summary: expect.stringMatching(/no longer backed/i),
    });
    expect(service.decide({ runtimeRunId: "run-1", artifactRevision: "artifact-1" })).toEqual(
      revalidated,
    );
  });

  it.each(["failed", "interrupted"] as const)(
    "does not upgrade %s runtime status even when all mandatory evidence passes",
    (runtimeStatus) => {
      const { database, service } = fixture();
      database
        .prepare("update runtime_runs set status=?, terminal_reason='fixture' where id='run-1'")
        .run(runtimeStatus);
      database
        .prepare(
          "update run_settlements set intended_terminal_status=?, terminal_reason='fixture' where run_id='run-1'",
        )
        .run(runtimeStatus);

      const decision = service.decide({
        runtimeRunId: "run-1",
        artifactRevision: "artifact-1",
      });

      expect(decision).toMatchObject({
        runtimeStatus,
        deliveryStatus: runtimeStatus === "failed" ? "failed" : "partial",
        reasonCode: runtimeStatus === "failed" ? "RUNTIME_FAILED" : "RUNTIME_INTERRUPTED",
      });
      expect(decision.evidenceSnapshot.criteria[0]).toMatchObject({
        verdict: "passed",
        covered: true,
      });
    },
  );

  it("blocks completion until the Runtime settlement reaches runtime_settled", () => {
    const { database, service } = fixture();
    database
      .prepare(
        "update run_settlements set phase='checkpoint_settled', runtime_settled_at=null where run_id='run-1'",
      )
      .run();

    const decision = service.decide({
      runtimeRunId: "run-1",
      artifactRevision: "artifact-1",
    });

    expect(decision).toMatchObject({
      deliveryStatus: "blocked",
      reasonCode: "SETTLEMENT_NOT_READY",
    });
    expect(decision.unresolvedRisks).toContainEqual({
      code: "SETTLEMENT_NOT_READY",
      summary: expect.stringMatching(/runtime_settled/i),
    });
  });

  it.each([
    ["failed", "failed", "RUNTIME_FAILED"],
    ["interrupted", "partial", "RUNTIME_INTERRUPTED"],
  ] as const)(
    "preserves the %s runtime reason when mandatory evidence is missing",
    (runtimeStatus, deliveryStatus, reasonCode) => {
      const { database, service } = fixture({ withEvidence: false });
      database.prepare("update runtime_runs set status = ? where id = 'run-1'").run(runtimeStatus);

      const decision = service.decide({
        runtimeRunId: "run-1",
        artifactRevision: "artifact-1",
      });

      expect(decision).toMatchObject({
        runtimeStatus,
        deliveryStatus,
        reasonCode,
      });
    },
  );

  it("never overrides a policy block with otherwise complete evidence", () => {
    const { database, service } = fixture({ verifierKind: "manual_confirmation" });
    database.prepare("update runtime_runs set status = 'blocked_policy' where id = 'run-1'").run();

    const decision = service.decide({ runtimeRunId: "run-1" });

    expect(decision).toMatchObject({
      runtimeStatus: "blocked_policy",
      deliveryStatus: "blocked",
      reasonCode: "RUNTIME_BLOCKED_POLICY",
    });
  });

  it("keeps an initially incomplete decision immutable after evidence arrives", () => {
    const { database, service } = fixture({ withEvidence: false });
    const first = service.decide({
      runtimeRunId: "run-1",
      artifactRevision: "artifact-1",
    });
    expect(first).toMatchObject({
      deliveryStatus: "blocked",
      reasonCode: "ACCEPTANCE_INCOMPLETE",
    });

    insertEvidence(database, {
      id: "evidence-late",
      sourceKind: "verification_receipt",
      sourceRef: "receipt-1",
      verdict: "passed",
      artifactRevision: "artifact-1",
      createdAt: "2026-12-05T12:01:00.000Z",
    });
    const recovered = service.decide({
      runtimeRunId: "run-1",
      artifactRevision: "artifact-1",
    });

    expect(recovered).toEqual(first);
    expect(recovered).toMatchObject({
      deliveryStatus: "blocked",
      reasonCode: "ACCEPTANCE_INCOMPLETE",
    });
    expect(
      database.prepare("select count(*) as count from completion_decisions").get()?.count,
    ).toBe(1);
  });
});
