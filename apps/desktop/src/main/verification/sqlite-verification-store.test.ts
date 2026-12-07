import { afterEach, describe, expect, it } from "vitest";
import type {
  VerificationCommand,
  VerificationCoverage,
  VerificationExecutionReceipt,
} from "../../shared/verification";
import { RuntimeService } from "../runtime/runtime-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import {
  type SqliteVerificationJobContext,
  SqliteVerificationRecordStore,
} from "./sqlite-verification-store";
import { VerificationRecordService } from "./verification-records";

const NOW = "2026-12-05T12:00:00.000Z";
const STDOUT_DIGEST = "a".repeat(64);
const STDERR_DIGEST = "b".repeat(64);
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const close of cleanups.splice(0)) close();
});

function fixture(coverage: VerificationCoverage = "covered") {
  const database = openDatabase(":memory:");
  cleanups.push(() => database.close());
  const repository = new Repository(database);
  const provider = repository.insertProvider({
    name: "Verification fixture",
    baseUrl: "https://fixture.invalid/v1",
    protocol: "openai_responses",
    authMode: "bearer",
    customHeaderName: null,
  });
  repository.insertModel({
    providerId: provider.id,
    modelId: "verification-fixture",
    displayName: "Verification fixture",
    contextWindow: 128_000,
    maxOutputTokens: 2_048,
    inputModalities: ["text"],
    outputModalities: ["text"],
    toolCalls: true,
    parallelToolCalls: true,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  });
  const model = repository.getProvider(provider.id)?.models[0];
  if (!model) throw new Error("Missing fixture model.");
  repository.saveAgentProfile({
    id: "verification-agent",
    name: "Verification agent",
    description: "Fixture",
    instructions: "",
    role: "primary",
    enabled: true,
    readOnly: false,
    modelId: null,
  });
  const session = repository.insertSession({
    title: "Verification fixture",
    agentProfileId: "verification-agent",
    agentMode: "code",
    providerId: provider.id,
    modelId: model.id,
    workspacePath: null,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "request_approval",
    executionMode: "host",
    patchOnly: true,
  });
  const admitted = new RuntimeService(database, repository).admitTurn({
    sessionId: session.id,
    idempotencyKey: "verification-fixture",
    requestHash: "d".repeat(64),
    source: "chat",
  });
  database
    .prepare(
      `insert into goals (
         id, session_id, objective, constraints_json, status, revision,
         created_by, confirmed_at, created_at, updated_at
       ) values (?, ?, ?, '[]', 'active', 1, 'user', ?, ?, ?)`,
    )
    .run("goal-one", session.id, "Exercise durable verification.", NOW, NOW, NOW);
  const contractJson = JSON.stringify({
    schemaVersion: 1,
    goalId: "goal-one",
    goalRevision: 1,
    acceptanceCriteria: [
      {
        id: "criterion-one",
        statement: "Unit tests pass.",
        verifierKind: "test_result",
        specJson: { command: "pnpm test" },
        mandatory: true,
        ordinal: 0,
        revision: 1,
      },
    ],
  });
  database
    .prepare(
      `insert into acceptance_criteria (
         id, goal_id, statement, verifier_kind, spec_json, mandatory, ordinal, revision
       ) values ('criterion-one', 'goal-one', 'Unit tests pass.', 'test_result', ?, 1, 0, 1)`,
    )
    .run(JSON.stringify({ command: "pnpm test" }));
  database
    .prepare(
      `insert into acceptance_contracts (
         goal_id, goal_revision, contract_sha256, contract_json, created_at
       ) values ('goal-one', 1, ?, ?, ?)`,
    )
    .run("c".repeat(64), contractJson, NOW);
  database
    .prepare(
      `insert into goal_run_links (
         id, goal_id, runtime_run_id, relation, goal_revision,
         acceptance_contract_sha256, budget_json, created_at
       ) values ('goal-run-one', 'goal-one', ?, 'primary', 1, ?, ?, ?)`,
    )
    .run(
      admitted.runId,
      "c".repeat(64),
      JSON.stringify({
        maxSteps: null,
        maxToolCalls: null,
        maxRetries: null,
        maxDurationMs: null,
        maxParallelAgents: null,
        maxTokens: null,
      }),
      NOW,
    );

  const context: SqliteVerificationJobContext = {
    goalId: "goal-one",
    planStepId: null,
    goalRevision: 1,
    acceptanceContractSha256: "c".repeat(64),
    attempt: 1,
  };
  let generatedId = 0;
  const store = new SqliteVerificationRecordStore(database, () => context);
  const service = new VerificationRecordService(
    store,
    () => new Date(NOW),
    () => `generated-${++generatedId}`,
  );
  const job = service.createJob({
    goalId: "goal-one",
    sessionId: session.id,
    runId: admitted.runId,
    goalRevision: 1,
    acceptanceContractSha256: "c".repeat(64),
    attempt: 1,
    artifactRevision: "artifact-revision-7",
  });
  const command = service.addCommand({
    jobId: job.id,
    label: "Unit tests",
    command: "pnpm test",
    mandatory: true,
    coverage,
    toolCallId: "tool-call-one",
    resultReference: "tool-result:verification-one",
  });
  return { database, context, store, service, job, command };
}

function dispatch(command: VerificationCommand, service: VerificationRecordService) {
  const reading = service.transitionCommand(command.id, 1, "reading");
  return service.transitionCommand(reading.id, reading.revision, "dispatched");
}

function receipt(
  command: VerificationCommand,
  input: {
    id?: string;
    status?: VerificationExecutionReceipt["status"];
    termination?: VerificationExecutionReceipt["termination"];
    dispatchPhase?: VerificationExecutionReceipt["dispatchPhase"];
  } = {},
): VerificationExecutionReceipt {
  return {
    id: input.id ?? "receipt-one",
    commandId: command.id,
    toolCallId: command.toolCallId,
    resultReference: command.resultReference,
    artifactRevision: command.artifactRevision,
    coverage: command.coverage,
    status: input.status ?? "passed",
    termination: input.termination ?? { kind: "exit", exitCode: 0 },
    output: {
      stdoutDigest: STDOUT_DIGEST,
      stderrDigest: STDERR_DIGEST,
      summary: "Durable verification passed.",
      truncated: false,
    },
    dispatchPhase: input.dispatchPhase ?? "settled",
    observedAt: NOW,
  };
}

describe("SQLite verification records", () => {
  it("rejects a second job for the same Goal run and attempt", () => {
    const f = fixture();

    expect(() =>
      f.service.createJob({
        goalId: f.job.goalId,
        sessionId: f.job.sessionId,
        runId: f.job.runId,
        planStepId: null,
        goalRevision: f.job.goalRevision,
        acceptanceContractSha256: f.job.acceptanceContractSha256,
        attempt: f.job.attempt,
        artifactRevision: f.job.artifactRevision,
      }),
    ).toThrow("already exists for this Goal run and attempt");
  });

  it("composes its transaction with an external savepoint", () => {
    const f = fixture();
    f.database.exec("savepoint outer_verification_test");
    try {
      expect(f.store.transaction(() => 42)).toBe(42);
      f.database.exec("release outer_verification_test");
    } catch (error) {
      f.database.exec("rollback to outer_verification_test; release outer_verification_test");
      throw error;
    }
  });

  it("round-trips jobs, commands and receipts across store instances", () => {
    const f = fixture();
    const reopenedBefore = new VerificationRecordService(
      new SqliteVerificationRecordStore(f.database, () => f.context),
    );
    expect(reopenedBefore.getJob(f.job.id)).toEqual(f.job);
    expect(reopenedBefore.getCommand(f.command.id)).toEqual(f.command);

    const dispatched = dispatch(f.command, f.service);
    const expectedReceipt = f.service.finalizeCommand(f.command.id, {
      expectedRevision: dispatched.revision,
      receipt: receipt(f.command),
    });

    const reopenedAfter = new VerificationRecordService(
      new SqliteVerificationRecordStore(f.database, () => f.context),
    );
    expect(reopenedAfter.getCommand(f.command.id)).toMatchObject({
      status: "passed",
      dispatchPhase: "settled",
      revision: 4,
    });
    expect(reopenedAfter.getReceipt(f.command.id)).toEqual(expectedReceipt);
    expect(
      f.database.prepare("select status from verification_jobs where id = ?").get(f.job.id),
    ).toEqual({ status: "passed" });
    expect(
      f.database
        .prepare("select exit_status, exit_code from verification_commands where id = ?")
        .get(f.command.id),
    ).toEqual({ exit_status: "exited", exit_code: 0 });
  });

  it("links only an exact persisted tool result to its run-bound acceptance criterion", () => {
    const f = fixture();
    const dispatched = dispatch(f.command, f.service);
    const expectedReceipt = f.service.finalizeCommand(f.command.id, {
      expectedRevision: dispatched.revision,
      receipt: receipt(f.command),
    });
    f.database
      .prepare(
        `insert into messages (id, session_id, seq, role, parts_json, created_at)
         values (?, ?, 1, 'tool', ?, ?)`,
      )
      .run(
        expectedReceipt.resultReference,
        f.command.sessionId,
        JSON.stringify([
          {
            type: "tool_result",
            callId: f.command.toolCallId,
            output: "ok",
            isError: false,
            outcome: {
              status: "success",
              effect: "confirmed",
              retryable: false,
              codes: [],
              validation: { status: "validated", source: "builtin" },
              evidence: [
                {
                  kind: "process-termination",
                  summary: "Observed exit.",
                  commandTermination: { kind: "exit", exitCode: 0 },
                },
              ],
            },
          },
        ]),
        NOW,
      );

    f.service.linkEvidence({
      jobId: f.job.id,
      receiptId: expectedReceipt.id,
      criterionId: "criterion-one",
      criterionRevision: 1,
      verdict: "passed",
      summary: "Unit tests exited successfully.",
    });
    expect(
      f.database
        .prepare(
          `select source_kind, source_ref, verdict, runtime_run_id
           from evidence_links where source_ref = ?`,
        )
        .get(expectedReceipt.id),
    ).toEqual({
      source_kind: "verification_receipt",
      source_ref: expectedReceipt.id,
      verdict: "passed",
      runtime_run_id: f.job.runId,
    });
    expect(() =>
      f.service.linkEvidence({
        jobId: f.job.id,
        receiptId: expectedReceipt.id,
        criterionId: "criterion-one",
        criterionRevision: 1,
        verdict: "failed",
        summary: "Forged failure verdict.",
      }),
    ).toThrow("Evidence verdict");
  });

  it("rejects a persisted tool result whose outcome termination differs from the receipt", () => {
    const f = fixture();
    const dispatched = dispatch(f.command, f.service);
    const expectedReceipt = f.service.finalizeCommand(f.command.id, {
      expectedRevision: dispatched.revision,
      receipt: receipt(f.command),
    });
    f.database
      .prepare(
        `insert into messages (id, session_id, seq, role, parts_json, created_at)
         values (?, ?, 1, 'tool', ?, ?)`,
      )
      .run(
        expectedReceipt.resultReference,
        f.command.sessionId,
        JSON.stringify([
          {
            type: "tool_result",
            callId: f.command.toolCallId,
            output: "mismatched fixture",
            isError: false,
            outcome: {
              status: "success",
              effect: "confirmed",
              retryable: false,
              codes: [],
              validation: { status: "validated", source: "builtin" },
              evidence: [
                {
                  kind: "process-termination",
                  summary: "Observed exit.",
                  commandTermination: { kind: "exit", exitCode: 1 },
                },
              ],
            },
          },
        ]),
        NOW,
      );

    expect(() =>
      f.service.linkEvidence({
        jobId: f.job.id,
        receiptId: expectedReceipt.id,
        criterionId: "criterion-one",
        criterionRevision: 1,
        verdict: "passed",
        summary: "Forged pass.",
      }),
    ).toThrow("outcome or termination");
  });

  it("rejects evidence when the run link no longer matches the job contract", () => {
    const f = fixture();
    const dispatched = dispatch(f.command, f.service);
    const expectedReceipt = f.service.finalizeCommand(f.command.id, {
      expectedRevision: dispatched.revision,
      receipt: receipt(f.command),
    });
    f.database
      .prepare(
        `insert into messages (id, session_id, seq, role, parts_json, created_at)
         values (?, ?, 1, 'tool', ?, ?)`,
      )
      .run(
        expectedReceipt.resultReference,
        f.command.sessionId,
        JSON.stringify([
          {
            type: "tool_result",
            callId: f.command.toolCallId,
            output: "ok",
            isError: false,
            outcome: {
              status: "success",
              effect: "confirmed",
              retryable: false,
              codes: [],
              validation: { status: "validated", source: "builtin" },
              evidence: [
                {
                  kind: "process-termination",
                  summary: "Observed exit.",
                  commandTermination: { kind: "exit", exitCode: 0 },
                },
              ],
            },
          },
        ]),
        NOW,
      );
    f.database
      .prepare(
        `update goal_run_links
         set goal_revision = 2, acceptance_contract_sha256 = ?
         where runtime_run_id = ?`,
      )
      .run("e".repeat(64), f.job.runId);

    expect(() =>
      f.service.linkEvidence({
        jobId: f.job.id,
        receiptId: expectedReceipt.id,
        criterionId: "criterion-one",
        criterionRevision: 1,
        verdict: "passed",
        summary: "Detached pass.",
      }),
    ).toThrow("not bound");
  });

  it("enforces command CAS and unique tool-call binding in SQLite", () => {
    const f = fixture();
    const dispatched = dispatch(f.command, f.service);
    expect(() =>
      f.store.transaction(() =>
        f.store.saveCommand(
          {
            ...f.command,
            dispatchPhase: "reading",
            status: "running",
            revision: 2,
            updatedAt: NOW,
          },
          1,
        ),
      ),
    ).toThrow("revision changed");
    expect(
      f.database
        .prepare("select dispatch_phase, revision from verification_commands where id = ?")
        .get(f.command.id),
    ).toEqual({ dispatch_phase: "dispatched", revision: dispatched.revision });

    expect(() =>
      f.service.addCommand({
        jobId: f.job.id,
        label: "Duplicate tool call",
        command: "pnpm lint",
        mandatory: false,
        coverage: "covered",
        toolCallId: f.command.toolCallId,
        resultReference: "tool-result:verification-two",
      }),
    ).toThrow("already bound");
    expect(
      f.database
        .prepare("select count(*) as count from verification_commands where job_id = ?")
        .get(f.job.id),
    ).toEqual({ count: 1 });
  });

  it("rolls back command settlement when receipt identity cannot be committed", () => {
    const f = fixture();
    const second = f.service.addCommand({
      jobId: f.job.id,
      label: "Type check",
      command: "pnpm typecheck",
      mandatory: true,
      coverage: "covered",
      toolCallId: "tool-call-two",
      resultReference: "tool-result:verification-two",
    });
    const firstDispatched = dispatch(f.command, f.service);
    f.service.finalizeCommand(f.command.id, {
      expectedRevision: firstDispatched.revision,
      receipt: receipt(f.command),
    });
    const secondDispatched = dispatch(second, f.service);

    expect(() =>
      f.service.finalizeCommand(second.id, {
        expectedRevision: secondDispatched.revision,
        receipt: receipt(second, { id: "receipt-one" }),
      }),
    ).toThrow("identity already exists");
    expect(
      f.database
        .prepare("select dispatch_phase, revision from verification_commands where id = ?")
        .get(second.id),
    ).toEqual({
      dispatch_phase: "dispatched",
      revision: secondDispatched.revision,
    });
    expect(
      f.database
        .prepare("select count(*) as count from verification_receipts where command_id = ?")
        .get(second.id),
    ).toEqual({ count: 0 });
  });

  it("defends covered-only pass semantics at the persistence boundary", () => {
    const f = fixture("not-covered");
    const dispatched = dispatch(f.command, f.service);
    const terminal = {
      ...dispatched,
      dispatchPhase: "settled" as const,
      status: "passed" as const,
      revision: dispatched.revision + 1,
      updatedAt: NOW,
    };
    expect(() =>
      f.store.transaction(() => {
        f.store.saveCommand(terminal, dispatched.revision);
        f.store.insertReceipt(receipt(f.command));
      }),
    ).toThrow("Only a covered zero-exit command");
    expect(
      f.database
        .prepare("select dispatch_phase, revision from verification_commands where id = ?")
        .get(f.command.id),
    ).toEqual({
      dispatch_phase: "dispatched",
      revision: dispatched.revision,
    });
    expect(
      f.database
        .prepare("select count(*) as count from verification_receipts where command_id = ?")
        .get(f.command.id),
    ).toEqual({ count: 0 });
  });

  it.each([
    ["not-covered", "not_covered"],
    ["unsupported", "blocked"],
  ] as const)("round-trips terminal %s receipts and links %s evidence", (coverage, verdict) => {
    const f = fixture(coverage);
    const terminalReceipt = f.service.finalizeCommand(f.command.id, {
      expectedRevision: f.command.revision,
      receipt: receipt(f.command, {
        status: "blocked",
        termination: { kind: "unknown", reason: "No supported verifier is available." },
        dispatchPhase: "unknown",
      }),
    });
    f.database
      .prepare(
        `insert into messages (id, session_id, seq, role, parts_json, created_at)
           values (?, ?, 1, 'tool', ?, ?)`,
      )
      .run(
        terminalReceipt.resultReference,
        f.command.sessionId,
        JSON.stringify([
          {
            type: "tool_result",
            callId: f.command.toolCallId,
            output: "No supported verifier is available.",
            isError: true,
            synthetic: true,
            outcome: {
              status: "failed",
              effect: "none",
              retryable: false,
              codes: ["VERIFICATION_UNAVAILABLE"],
              validation: { status: "unverified", source: "builtin" },
              evidence: [],
            },
          },
        ]),
        NOW,
      );

    f.service.linkEvidence({
      jobId: f.job.id,
      receiptId: terminalReceipt.id,
      criterionId: "criterion-one",
      criterionRevision: 1,
      verdict,
      summary: "No supported verifier is available.",
    });

    const reopened = new VerificationRecordService(
      new SqliteVerificationRecordStore(f.database, () => f.context),
    );
    expect(reopened.getCommand(f.command.id)).toMatchObject({
      coverage,
      status: "blocked",
      dispatchPhase: "unknown",
    });
    expect(reopened.getReceipt(f.command.id)).toMatchObject({
      coverage,
      status: "blocked",
      dispatchPhase: "unknown",
    });
    expect(
      f.database
        .prepare(
          `select commands.dispatch_phase, receipts.exit_status, evidence.verdict
             from verification_commands commands
             join verification_receipts receipts on receipts.command_id = commands.id
             join evidence_links evidence on evidence.source_ref = receipts.id
             where commands.id = ?`,
        )
        .get(f.command.id),
    ).toEqual({
      dispatch_phase: "unknown",
      exit_status: "unknown",
      verdict,
    });
  });
});
