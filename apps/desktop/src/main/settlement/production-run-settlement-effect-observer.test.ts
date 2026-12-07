import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../storage/database";
import {
  ProductionRunSettlementEffectObserver,
  type ToolCleanupState,
} from "./production-run-settlement-effect-observer";
import { RUN_SETTLEMENT_EFFECT_DOMAINS } from "./run-settlement-service";

const RUN_ID = "run-observer";
const SESSION_ID = "session-observer";
const TIME = "2026-12-06T00:00:00.000Z";
const databases = new Set<DatabaseSync>();

function fixture(cleanup: ToolCleanupState = "clear") {
  const database = openDatabase(":memory:");
  databases.add(database);
  database
    .prepare(
      `insert into sessions(
        id, title, permission_mode, created_at, updated_at, last_opened_at
      ) values(?,?,?,?,?,?)`,
    )
    .run(SESSION_ID, "Observer", "request_approval", TIME, TIME, TIME);
  database
    .prepare(
      `insert into runtime_runs(
        id, session_id, status, source, created_at, started_at, updated_at
      ) values(?,?,?,?,?,?,?)`,
    )
    .run(RUN_ID, SESSION_ID, "running", "chat", TIME, TIME, TIME);
  insertEvent(database, "run_started", {
    type: "run_started",
    sessionId: SESSION_ID,
    runId: RUN_ID,
  });
  return {
    database,
    observer: new ProductionRunSettlementEffectObserver(database, {
      runCleanupState: () => cleanup,
    }),
  };
}

function insertEvent(database: DatabaseSync, type: string, payload: unknown): void {
  const json = JSON.stringify(payload);
  const seq = Number(
    (
      database
        .prepare("select coalesce(max(seq), 0) + 1 as seq from runtime_events where run_id = ?")
        .get(RUN_ID) as { seq: number }
    ).seq,
  );
  database
    .prepare(
      `insert into runtime_events(
        session_id, run_id, seq, type, payload_json, byte_size, created_at
      ) values(?,?,?,?,?,?,?)`,
    )
    .run(SESSION_ID, RUN_ID, seq, type, json, Buffer.byteLength(json), TIME);
}

function insertMessage(database: DatabaseSync, role: "assistant" | "tool", parts: unknown[]): void {
  insertEvent(database, "assistant_message", {
    type: "assistant_message",
    sessionId: SESSION_ID,
    runId: RUN_ID,
    message: {
      id: `message-${Math.random()}`,
      sessionId: SESSION_ID,
      seq: 1,
      role,
      parts,
      createdAt: TIME,
    },
  });
}

function insertAssistantMessage(database: DatabaseSync, parts: unknown[]): void {
  insertMessage(database, "assistant", parts);
}

function insertToolResultMessage(database: DatabaseSync, parts: unknown[]): void {
  insertMessage(database, "tool", parts);
}

function insertToolExchange(
  database: DatabaseSync,
  input: {
    callId: string;
    name: string;
    argumentsText?: string;
    outcome: Record<string, unknown>;
    isError?: boolean;
  },
): void {
  insertAssistantMessage(database, [
    {
      type: "tool_call",
      callId: input.callId,
      name: input.name,
      arguments: input.argumentsText ?? "{}",
      status: "pending",
    },
  ]);
  insertToolResultMessage(database, [
    {
      type: "tool_result",
      callId: input.callId,
      output: "durable result",
      isError: input.isError ?? false,
      outcome: input.outcome,
    },
  ]);
}

function confirmedProcessOutcome(): Record<string, unknown> {
  return {
    status: "success",
    effect: "confirmed",
    retryable: false,
    codes: [],
    validation: { status: "validated", source: "builtin" },
    evidence: [
      {
        kind: "process-termination",
        summary: "The process exited naturally.",
        commandTermination: { kind: "exit", exitCode: 0 },
      },
    ],
  };
}

function commandSessionOutcome(input: {
  id: string;
  running: boolean;
  termination?: { kind: "exit"; exitCode: number } | { kind: "signal"; signal: string };
}): Record<string, unknown> {
  return {
    status: input.running ? "partial" : "success",
    effect: "confirmed",
    retryable: false,
    codes: [],
    validation: { status: "validated", source: "builtin" },
    evidence: [
      {
        kind: "process-session",
        summary: "Structured command session evidence.",
        processSession: { id: input.id, running: input.running },
      },
      ...(input.termination
        ? [
            {
              kind: "process-termination",
              summary: "The process exited naturally.",
              commandTermination: input.termination,
            },
          ]
        : []),
    ],
  };
}

function officeReceipt(input: {
  id: string;
  status: string;
  checkedAt: string | null;
  verifiedStages?: boolean;
}): Record<string, unknown> {
  const stageStatus = input.verifiedStages ? "verified" : "not_requested";
  return {
    id: input.id,
    sessionId: SESSION_ID,
    runId: RUN_ID,
    status: input.status,
    checkedAt: input.checkedAt,
    stages: {
      package: stageStatus,
      structure: stageStatus,
      content: "not_requested",
      formula: "not_requested",
      recalculation: "not_requested",
      render: stageStatus,
      visual: stageStatus,
    },
    visual: {
      totalPages: null,
      inspectedPages: 0,
      complete: false,
      batchCount: 0,
      pageNumbers: [],
      modelId: null,
    },
  };
}

function insertGoalBinding(database: DatabaseSync): void {
  database
    .prepare(
      `insert into goals (
         id, session_id, objective, constraints_json, status, revision,
         created_by, confirmed_at, created_at, updated_at
       ) values (?, ?, ?, '[]', 'active', 1, 'user', ?, ?, ?)`,
    )
    .run("goal-observer", SESSION_ID, "Verify settlement evidence.", TIME, TIME, TIME);
  database
    .prepare(
      `insert into goal_run_links (
         id, goal_id, runtime_run_id, relation, goal_revision,
         acceptance_contract_sha256, budget_json, created_at
       ) values (?, ?, ?, 'primary', 1, ?, ?, ?)`,
    )
    .run(
      "goal-run-observer",
      "goal-observer",
      RUN_ID,
      "a".repeat(64),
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
}

function insertBlockedVerification(database: DatabaseSync): void {
  insertGoalBinding(database);
  database
    .prepare(
      `insert into verification_jobs (
         id, goal_id, parent_run_id, plan_step_id, goal_revision,
         acceptance_contract_sha256, attempt, idempotency_key, status,
         created_at, updated_at
       ) values (?, ?, ?, null, 1, ?, 1, ?, 'blocked', ?, ?)`,
    )
    .run(
      "verification-job-observer",
      "goal-observer",
      RUN_ID,
      "a".repeat(64),
      "verification-job-key",
      TIME,
      TIME,
    );
  const metadata = JSON.stringify({
    version: 1,
    label: "Unsupported check",
    mandatory: true,
    coverage: "unsupported",
    status: "blocked",
    resultReference: "verification-result-observer",
  });
  database
    .prepare(
      `insert into verification_commands (
         id, job_id, ordinal, command, dispatch_attempt_id, tool_call_id,
         outcome_message_id, dispatch_phase, exit_status, exit_code,
         output_summary, artifact_revision, idempotency_key, revision,
         created_at, updated_at
       ) values (?, ?, 0, ?, ?, ?, ?, 'unknown', null, null, ?, ?, ?, 2, ?, ?)`,
    )
    .run(
      "verification-command-observer",
      "verification-job-observer",
      "unsupported-check",
      "verification-dispatch-observer",
      "verification-call-observer",
      "verification-result-observer",
      metadata,
      "artifact-observer",
      "verification-command-key",
      TIME,
      TIME,
    );
  database
    .prepare(
      `insert into verification_receipts (
         id, job_id, command_id, dispatch_attempt_id, tool_call_id,
         outcome_message_id, status, exit_status, exit_code, output_summary,
         artifact_revision, created_at
       ) values (?, ?, ?, ?, ?, ?, 'blocked', 'unknown', null, ?, ?, ?)`,
    )
    .run(
      "verification-receipt-observer",
      "verification-job-observer",
      "verification-command-observer",
      "verification-dispatch-observer",
      "verification-call-observer",
      "verification-result-observer",
      "Unsupported check did not execute.",
      "artifact-observer",
      TIME,
    );
}

function insertCancelledVerification(
  database: DatabaseSync,
  dispatchPhase: "settled" | "unknown",
): void {
  insertGoalBinding(database);
  database
    .prepare(
      `insert into verification_jobs (
         id, goal_id, parent_run_id, plan_step_id, goal_revision,
         acceptance_contract_sha256, attempt, idempotency_key, status,
         created_at, updated_at
       ) values (?, ?, ?, null, 1, ?, 1, ?, 'cancelled', ?, ?)`,
    )
    .run(
      "verification-job-observer",
      "goal-observer",
      RUN_ID,
      "a".repeat(64),
      "verification-job-key",
      TIME,
      TIME,
    );
  const metadata = JSON.stringify({
    version: 1,
    label: "Cancelled check",
    mandatory: true,
    coverage: "covered",
    status: "cancelled",
    resultReference: "verification-result-observer",
  });
  database
    .prepare(
      `insert into verification_commands (
         id, job_id, ordinal, command, dispatch_attempt_id, tool_call_id,
         outcome_message_id, dispatch_phase, exit_status, exit_code,
         output_summary, artifact_revision, idempotency_key, revision,
         created_at, updated_at
       ) values (?, ?, 0, ?, ?, ?, ?, ?, 'cancelled', null, ?, ?, ?, 2, ?, ?)`,
    )
    .run(
      "verification-command-observer",
      "verification-job-observer",
      "cancelled-check",
      "verification-dispatch-observer",
      "verification-call-observer",
      "verification-result-observer",
      dispatchPhase,
      metadata,
      "artifact-observer",
      "verification-command-key",
      TIME,
      TIME,
    );
  database
    .prepare(
      `insert into verification_receipts (
         id, job_id, command_id, dispatch_attempt_id, tool_call_id,
         outcome_message_id, status, exit_status, exit_code, output_summary,
         artifact_revision, created_at
       ) values (?, ?, ?, ?, ?, ?, 'unknown', 'cancelled', null, ?, ?, ?)`,
    )
    .run(
      "verification-receipt-observer",
      "verification-job-observer",
      "verification-command-observer",
      "verification-dispatch-observer",
      "verification-call-observer",
      "verification-result-observer",
      "Cancelled check did not complete.",
      "artifact-observer",
      TIME,
    );
}

function insertUnknownVerification(database: DatabaseSync): void {
  insertGoalBinding(database);
  database
    .prepare(
      `insert into verification_jobs (
         id, goal_id, parent_run_id, plan_step_id, goal_revision,
         acceptance_contract_sha256, attempt, idempotency_key, status,
         created_at, updated_at
       ) values (?, ?, ?, null, 1, ?, 1, ?, 'unknown', ?, ?)`,
    )
    .run(
      "verification-job-observer",
      "goal-observer",
      RUN_ID,
      "a".repeat(64),
      "verification-job-key",
      TIME,
      TIME,
    );
  const metadata = JSON.stringify({
    version: 1,
    label: "Unknown check",
    mandatory: true,
    coverage: "covered",
    status: "unknown",
    resultReference: "verification-result-observer",
  });
  database
    .prepare(
      `insert into verification_commands (
         id, job_id, ordinal, command, dispatch_attempt_id, tool_call_id,
         outcome_message_id, dispatch_phase, exit_status, exit_code,
         output_summary, artifact_revision, idempotency_key, revision,
         created_at, updated_at
       ) values (?, ?, 0, ?, ?, ?, ?, 'unknown', 'unknown', null, ?, ?, ?, 2, ?, ?)`,
    )
    .run(
      "verification-command-observer",
      "verification-job-observer",
      "unknown-check",
      "verification-dispatch-observer",
      "verification-call-observer",
      "verification-result-observer",
      metadata,
      "artifact-observer",
      "verification-command-key",
      TIME,
      TIME,
    );
  database
    .prepare(
      `insert into verification_receipts (
         id, job_id, command_id, dispatch_attempt_id, tool_call_id,
         outcome_message_id, status, exit_status, exit_code, output_summary,
         artifact_revision, created_at
       ) values (?, ?, ?, ?, ?, ?, 'unknown', 'unknown', null, ?, ?, ?)`,
    )
    .run(
      "verification-receipt-observer",
      "verification-job-observer",
      "verification-command-observer",
      "verification-dispatch-observer",
      "verification-call-observer",
      "verification-result-observer",
      "Unknown check did not produce terminal execution evidence.",
      "artifact-observer",
      TIME,
    );
}

afterEach(() => {
  for (const database of databases) database.close();
  databases.clear();
});

describe("ProductionRunSettlementEffectObserver", () => {
  it("uses the durable run boundary to prove untouched domains", () => {
    const { observer } = fixture();
    for (const domain of RUN_SETTLEMENT_EFFECT_DOMAINS) {
      const observation = observer.observe(RUN_ID, domain);
      expect(observation).toMatchObject({ state: "unused" });
      if (observation.state === "unused")
        expect(observation.refs).toEqual(
          expect.arrayContaining([
            expect.stringContaining(`runtime-run:${RUN_ID}`),
            expect.stringContaining(`domain-scan:${domain}`),
          ]),
        );
    }
  });

  it("accepts a tool only when its call and terminal result are both durable", () => {
    const { database, observer } = fixture();
    insertAssistantMessage(database, [
      {
        type: "tool_call",
        callId: "call-1",
        name: "read_file",
        arguments: "{}",
        status: "pending",
      },
    ]);
    insertToolResultMessage(database, [
      {
        type: "tool_result",
        callId: "call-1",
        output: "ok",
        isError: false,
        outcome: { status: "success", effect: "none" },
      },
    ]);

    const observation = observer.observe(RUN_ID, "tools");
    expect(observation).toMatchObject({ state: "settled" });
    if (observation.state === "settled")
      expect(observation.refs.some((ref) => ref.includes("tool-result:call-1"))).toBe(true);
  });

  it("keeps tool calls and results in their durable message roles", () => {
    const { database, observer } = fixture();
    insertAssistantMessage(database, [
      {
        type: "tool_call",
        callId: "call-wrong-role",
        name: "read_file",
        arguments: "{}",
        status: "pending",
      },
    ]);
    insertAssistantMessage(database, [
      {
        type: "tool_result",
        callId: "call-wrong-role",
        output: "ok",
        isError: false,
        outcome: { status: "success", effect: "none" },
      },
    ]);

    expect(observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("outside a tool message"),
    });
  });

  it("blocks a tool call whose result is not durable", () => {
    const { database, observer } = fixture();
    insertAssistantMessage(database, [
      {
        type: "tool_call",
        callId: "call-missing",
        name: "write_file",
        arguments: "{}",
        status: "pending",
      },
    ]);
    expect(observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("call-missing"),
    });
  });

  it("does not treat activity or uncertain effects as tool results", () => {
    const activity = fixture();
    insertEvent(activity.database, "activity", {
      type: "activity",
      activity: {
        id: "activity-1",
        sessionId: SESSION_ID,
        runId: RUN_ID,
        toolName: "write_file",
        kind: "edit",
        title: "Write file",
        detail: "",
        status: "completed",
        startedAt: TIME,
        completedAt: TIME,
        durationMs: 0,
      },
    });
    expect(activity.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("without durable call and result evidence"),
    });

    const uncertain = fixture();
    insertToolExchange(uncertain.database, {
      callId: "call-uncertain",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    expect(uncertain.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("effect is uncertain"),
    });
  });

  it("requires structured process termination for process-capable calls", () => {
    const settled = fixture();
    insertToolExchange(settled.database, {
      callId: "call-process",
      name: "run_command",
      argumentsText: JSON.stringify({ command: "echo done" }),
      outcome: confirmedProcessOutcome(),
    });
    expect(settled.observer.observe(RUN_ID, "processes")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([expect.stringContaining("process-cleanup")]),
    });

    const missingTermination = fixture();
    insertToolExchange(missingTermination.database, {
      callId: "call-process-missing",
      name: "run_command",
      argumentsText: JSON.stringify({ command: "echo done" }),
      outcome: {
        ...confirmedProcessOutcome(),
        evidence: [],
      },
    });
    expect(missingTermination.observer.observe(RUN_ID, "processes")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("structured termination"),
    });
  });

  it("correlates running exec and write_stdin calls with one terminal session observation", () => {
    const settled = fixture();
    insertToolExchange(settled.database, {
      callId: "call-process-start",
      name: "exec_command",
      argumentsText: JSON.stringify({ command: "node server.js" }),
      outcome: commandSessionOutcome({ id: "command-session", running: true }),
    });
    insertToolExchange(settled.database, {
      callId: "call-process-poll",
      name: "write_stdin",
      argumentsText: JSON.stringify({ session_id: "command-session" }),
      outcome: commandSessionOutcome({ id: "command-session", running: true }),
    });
    insertToolExchange(settled.database, {
      callId: "call-process-terminal",
      name: "write_stdin",
      argumentsText: JSON.stringify({ session_id: "command-session" }),
      outcome: commandSessionOutcome({
        id: "command-session",
        running: false,
        termination: { kind: "exit", exitCode: 0 },
      }),
    });
    expect(settled.observer.observe(RUN_ID, "processes")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([
        "process-session:command-session:running",
        "process-session:command-session:terminal",
      ]),
    });

    const running = fixture();
    insertToolExchange(running.database, {
      callId: "call-process-running",
      name: "exec_command",
      argumentsText: JSON.stringify({ command: "node server.js" }),
      outcome: commandSessionOutcome({ id: "command-session", running: true }),
    });
    expect(running.observer.observe(RUN_ID, "processes")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("durable terminal observations"),
    });
  });

  it("fails closed when an incomplete settlement lost its first event", () => {
    const { database, observer } = fixture();
    database
      .prepare(
        `insert into run_settlements(
          run_id, session_id, phase, intended_terminal_status,
          reconciliation_state, revision, started_at, updated_at
        ) values(?,?,?,?,?,?,?,?)`,
      )
      .run(RUN_ID, SESSION_ID, "pending_effects", "pending", "active", 1, TIME, TIME);
    database.prepare("delete from runtime_events where run_id = ?").run(RUN_ID);

    expect(observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("first event"),
    });
  });

  it("fails closed when an oversized event was omitted from replay", () => {
    const { database, observer } = fixture();
    insertEvent(database, "runtime.status", {
      type: "runtime.status",
      sessionId: SESSION_ID,
      runId: RUN_ID,
      status: "running",
      reason:
        "OVERSIZED_EVENT_OMITTED: assistant_message event omitted from runtime replay; use the session snapshot.",
    });

    expect(observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("OVERSIZED_EVENT_OMITTED"),
    });
  });

  it("blocks active cleanup, pending Office work, and verification events without a job", () => {
    const active = fixture("active");
    expect(active.observer.observe(RUN_ID, "processes")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("active"),
    });

    const office = fixture();
    office.database
      .prepare(
        `insert into office_deliveries(
          id, session_id, run_id, artifact_path, pending_batch_json,
          receipt_json, created_at, updated_at
        ) values(?,?,?,?,?,?,?,?)`,
      )
      .run(
        "delivery-pending",
        SESSION_ID,
        RUN_ID,
        "report.docx",
        "{}",
        JSON.stringify(
          officeReceipt({
            id: "delivery-pending",
            status: "unverified",
            checkedAt: TIME,
          }),
        ),
        TIME,
        TIME,
      );
    expect(office.observer.observe(RUN_ID, "office")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("pending visual batch"),
    });

    const verification = fixture();
    insertEvent(verification.database, "verification_updated", {
      type: "verification_updated",
      sessionId: SESSION_ID,
      runId: RUN_ID,
      verification: {},
    });
    expect(verification.observer.observe(RUN_ID, "verification")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("without a durable verification job"),
    });
  });

  it("blocks prepared or malformed Office work but accepts checked terminal receipts", () => {
    const prepared = fixture();
    prepared.database
      .prepare(
        `insert into office_deliveries(
          id, session_id, run_id, artifact_path, receipt_json, created_at, updated_at
        ) values(?,?,?,?,?,?,?)`,
      )
      .run(
        "delivery-prepared",
        SESSION_ID,
        RUN_ID,
        "report.docx",
        JSON.stringify(
          officeReceipt({
            id: "delivery-prepared",
            status: "unverified",
            checkedAt: null,
          }),
        ),
        TIME,
        TIME,
      );
    expect(prepared.observer.observe(RUN_ID, "office")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("has not completed a check"),
    });

    const malformedPending = fixture();
    malformedPending.database
      .prepare(
        `insert into office_deliveries(
          id, session_id, run_id, artifact_path, pending_batch_json,
          receipt_json, created_at, updated_at
        ) values(?,?,?,?,?,?,?,?)`,
      )
      .run(
        "delivery-malformed",
        SESSION_ID,
        RUN_ID,
        "report.docx",
        "{",
        JSON.stringify(
          officeReceipt({
            id: "delivery-malformed",
            status: "unverified",
            checkedAt: TIME,
          }),
        ),
        TIME,
        TIME,
      );
    expect(malformedPending.observer.observe(RUN_ID, "office")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("unreadable pending work"),
    });

    const terminal = fixture();
    terminal.database
      .prepare(
        `insert into office_deliveries(
          id, session_id, run_id, artifact_path, receipt_json, created_at, updated_at
        ) values(?,?,?,?,?,?,?)`,
      )
      .run(
        "delivery-terminal",
        SESSION_ID,
        RUN_ID,
        "report.docx",
        JSON.stringify(
          officeReceipt({
            id: "delivery-terminal",
            status: "unverified",
            checkedAt: TIME,
          }),
        ),
        TIME,
        TIME,
      );
    expect(terminal.observer.observe(RUN_ID, "office")).toMatchObject({
      state: "settled",
    });
  });

  it("blocks confirmed Office effects without a durable delivery receipt", () => {
    const { database, observer } = fixture();
    insertToolExchange(database, {
      callId: "call-office",
      name: "office_document",
      argumentsText: JSON.stringify({
        operation: "create_spreadsheet",
        path: "report.xlsx",
      }),
      outcome: { status: "success", effect: "confirmed" },
    });
    expect(observer.observe(RUN_ID, "office")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("without a delivery receipt"),
    });
  });

  it("does not treat a regular SubAgent dispatch as an unbound team dispatch", () => {
    const { database, observer } = fixture();
    insertToolExchange(database, {
      callId: "call-subagent",
      name: "spawn_subagent",
      argumentsText: JSON.stringify({ agent: "reviewer", task: "Review the change." }),
      outcome: { status: "success", effect: "confirmed" },
    });

    expect(observer.observe(RUN_ID, "team")).toMatchObject({ state: "unused" });
  });

  it("blocks a confirmed team dispatch when its durable binding is missing", () => {
    const { database, observer } = fixture();
    database
      .prepare("insert into app_settings(key, value_json, updated_at) values(?,?,?)")
      .run(`agentTeams.run.${RUN_ID}`, JSON.stringify({ snapshot: { runId: RUN_ID } }), TIME);
    insertToolExchange(database, {
      callId: "call-team-missing-binding",
      name: "spawn_subagent",
      argumentsText: JSON.stringify({ agent: "reviewer", task: "Review the change." }),
      outcome: { status: "success", effect: "confirmed" },
    });

    expect(observer.observe(RUN_ID, "team")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("without a durable binding"),
    });
  });

  it("distinguishes Goal-bound verification from an untouched domain", () => {
    const goalBound = fixture();
    insertGoalBinding(goalBound.database);
    expect(goalBound.observer.observe(RUN_ID, "verification")).toMatchObject({
      state: "unused",
    });

    const blocked = fixture();
    insertBlockedVerification(blocked.database);
    expect(blocked.observer.observe(RUN_ID, "verification")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([expect.stringContaining("verification-receipt")]),
    });
  });

  it("accepts settled and queued-unknown cancellation evidence", () => {
    for (const dispatchPhase of ["settled", "unknown"] as const) {
      const { database, observer } = fixture();
      insertCancelledVerification(database, dispatchPhase);
      expect(observer.observe(RUN_ID, "verification")).toMatchObject({
        state: "settled",
        refs: expect.arrayContaining([expect.stringContaining("verification-receipt")]),
      });
    }
  });

  it("accepts durable unknown verification evidence without inventing an effect", () => {
    const { database, observer } = fixture();
    insertUnknownVerification(database);
    expect(observer.observe(RUN_ID, "verification")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([expect.stringContaining("verification-receipt")]),
    });
  });

  it("blocks nonterminal team and claim receipts", () => {
    const team = fixture();
    team.database
      .prepare(
        `insert into team_member_bindings(
          id, parent_run_id, parent_session_id, team_id, team_revision,
          member_id, wave, dispatch_attempt_id, call_id, spawn_input_sha256,
          state, state_version, created_at, updated_at
        ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        "binding-active",
        RUN_ID,
        SESSION_ID,
        "team-1",
        1,
        "member-1",
        0,
        "dispatch-1",
        "call-team-1",
        "a".repeat(64),
        "intent",
        1,
        TIME,
        TIME,
      );
    expect(team.observer.observe(RUN_ID, "team")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("intent"),
    });

    const claims = fixture();
    claims.database
      .prepare(
        `insert into plan_step_claims(
          id, session_id, generation, step_id, owner_session_id, owner_run_id,
          agent_profile_id, status, lease_until, heartbeat_at, attempt, revision,
          claim_version, summary, evidence_json, created_at, updated_at, completed_at
        ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        "claim-stale",
        SESSION_ID,
        1,
        "step-1",
        SESSION_ID,
        RUN_ID,
        "primary",
        "stale",
        TIME,
        TIME,
        1,
        0,
        1,
        "",
        "[]",
        TIME,
        TIME,
        null,
      );
    expect(claims.observer.observe(RUN_ID, "claims")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("stale"),
    });
  });

  it("accepts terminal team and claim outcomes with durable results", () => {
    const team = fixture();
    team.database
      .prepare(
        `insert into team_member_bindings(
          id, parent_run_id, parent_session_id, team_id, team_revision,
          member_id, wave, dispatch_attempt_id, call_id, spawn_input_sha256,
          state, state_version, result_json, created_at, updated_at
        ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        "binding-failed",
        RUN_ID,
        SESSION_ID,
        "team-1",
        1,
        "member-1",
        0,
        "dispatch-failed",
        "call-team-failed",
        "a".repeat(64),
        "failed",
        2,
        JSON.stringify({ outcome: "failed", resultRef: null, error: "Child was not started." }),
        TIME,
        TIME,
      );
    expect(team.observer.observe(RUN_ID, "team")).toMatchObject({ state: "settled" });

    const claims = fixture();
    claims.database
      .prepare(
        `insert into plan_step_claims(
          id, session_id, generation, step_id, owner_session_id, owner_run_id,
          agent_profile_id, status, lease_until, heartbeat_at, attempt, revision,
          claim_version, summary, evidence_json, created_at, updated_at, completed_at
        ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        "claim-completed",
        SESSION_ID,
        1,
        "step-1",
        SESSION_ID,
        RUN_ID,
        "primary",
        "completed",
        TIME,
        TIME,
        1,
        0,
        1,
        "Completed.",
        "[]",
        TIME,
        TIME,
        TIME,
      );
    expect(claims.observer.observe(RUN_ID, "claims")).toMatchObject({ state: "settled" });
  });

  it("does not call an unclaimed non-empty plan-bound run claim-safe", () => {
    const { database, observer } = fixture();
    database
      .prepare(
        `insert into plan_snapshots(
          id, session_id, generation, revision, canonical_plan_json,
          snapshot_sha256, created_at
        ) values(?,?,?,?,?,?,?)`,
      )
      .run(
        "snapshot-observer",
        SESSION_ID,
        1,
        0,
        JSON.stringify({
          status: "active",
          steps: [
            {
              id: "claim-required",
              content: "Execute the bound plan step.",
              status: "in_progress",
              priority: "high",
              dependsOn: [],
              updatedAt: TIME,
            },
          ],
        }),
        "a".repeat(64),
        TIME,
      );
    database
      .prepare(
        `insert into run_plan_bindings(
          id, run_id, owner_session_id, plan_session_id, snapshot_id,
          binding_seq, reason, created_at
        ) values(?,?,?,?,?,?,?,?)`,
      )
      .run(
        "plan-binding-observer",
        RUN_ID,
        SESSION_ID,
        SESSION_ID,
        "snapshot-observer",
        1,
        "Start plan work.",
        TIME,
      );
    expect(observer.observe(RUN_ID, "claims")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("no terminal claims"),
    });
  });

  it("treats an empty admission snapshot as a non-executing plan baseline", () => {
    const { database, observer } = fixture();
    database
      .prepare(
        `insert into plan_snapshots(
          id, session_id, generation, revision, canonical_plan_json,
          snapshot_sha256, created_at
        ) values(?,?,?,?,?,?,?)`,
      )
      .run(
        "snapshot-empty-baseline",
        SESSION_ID,
        1,
        0,
        JSON.stringify({ status: "active", steps: [] }),
        "b".repeat(64),
        TIME,
      );
    database
      .prepare(
        `insert into run_plan_bindings(
          id, run_id, owner_session_id, plan_session_id, snapshot_id,
          binding_seq, reason, created_at
        ) values(?,?,?,?,?,?,?,?)`,
      )
      .run(
        "plan-binding-empty-baseline",
        RUN_ID,
        SESSION_ID,
        SESSION_ID,
        "snapshot-empty-baseline",
        1,
        "run_admission",
        TIME,
      );
    expect(observer.observe(RUN_ID, "claims")).toMatchObject({
      state: "unused",
      refs: expect.arrayContaining(["run-plan-binding:plan-binding-empty-baseline"]),
    });
  });

  it("allows a later run to settle when its bound plan steps are already terminal", () => {
    const { database, observer } = fixture();
    database
      .prepare(
        `insert into plan_snapshots(
          id, session_id, generation, revision, canonical_plan_json,
          snapshot_sha256, created_at
        ) values(?,?,?,?,?,?,?)`,
      )
      .run(
        "snapshot-completed-baseline",
        SESSION_ID,
        1,
        0,
        JSON.stringify({
          status: "active",
          steps: [
            {
              id: "already-completed",
              content: "This step was completed in an earlier run.",
              status: "completed",
              priority: "high",
              dependsOn: [],
              updatedAt: TIME,
            },
            {
              id: "already-cancelled",
              content: "This step was cancelled before this run.",
              status: "cancelled",
              priority: "low",
              dependsOn: [],
              updatedAt: TIME,
            },
          ],
        }),
        "c".repeat(64),
        TIME,
      );
    database
      .prepare(
        `insert into run_plan_bindings(
          id, run_id, owner_session_id, plan_session_id, snapshot_id,
          binding_seq, reason, created_at
        ) values(?,?,?,?,?,?,?,?)`,
      )
      .run(
        "plan-binding-completed-baseline",
        RUN_ID,
        SESSION_ID,
        SESSION_ID,
        "snapshot-completed-baseline",
        1,
        "run_admission",
        TIME,
      );

    expect(observer.observe(RUN_ID, "claims")).toMatchObject({
      state: "unused",
      refs: expect.arrayContaining(["run-plan-binding:plan-binding-completed-baseline"]),
    });
  });
});
