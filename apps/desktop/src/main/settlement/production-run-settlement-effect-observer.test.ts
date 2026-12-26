import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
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

function insertSession(
  database: DatabaseSync,
  sessionId: string,
  title: string,
  input: { parentSessionId?: string | null; workspacePath?: string | null } = {},
): void {
  database
    .prepare(
      `insert into sessions(
        id, title, parent_session_id, workspace_path, permission_mode,
        created_at, updated_at, last_opened_at
      ) values(?,?,?,?,?,?,?,?)
      on conflict(id) do nothing`,
    )
    .run(
      sessionId,
      title,
      input.parentSessionId ?? null,
      input.workspacePath ?? "C:\\observer-workspace",
      "request_approval",
      TIME,
      TIME,
      TIME,
    );
}

function fixture(cleanup: ToolCleanupState = "clear") {
  const database = openDatabase(":memory:");
  databases.add(database);
  insertSession(database, SESSION_ID, "Observer");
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

function insertEvent(database: DatabaseSync, type: string, payload: unknown): number {
  return insertEventForRun(database, SESSION_ID, RUN_ID, type, payload);
}

function insertMemoryActivity(database: DatabaseSync, patch: Record<string, unknown> = {}) {
  insertEvent(database, "activity", {
    type: "activity",
    activity: {
      id: `${RUN_ID}:diary`,
      sessionId: SESSION_ID,
      runId: RUN_ID,
      toolName: "project_memory",
      kind: "tool",
      status: "completed",
      title: "已保存项目记忆",
      detail: "[来自记忆#m-12345678-1234-4123-8123-123456789abc] .harness-memory/memory.md",
      startedAt: TIME,
      completedAt: TIME,
      durationMs: null,
      fileChange: null,
      ...patch,
    },
  });
}

function insertEventForRun(
  database: DatabaseSync,
  sessionId: string,
  runId: string,
  type: string,
  payload: unknown,
): number {
  database
    .prepare(
      `insert into runtime_runs(
        id, session_id, status, source, created_at, started_at, updated_at
      ) values(?,?,?,?,?,?,?)
      on conflict(id) do nothing`,
    )
    .run(runId, sessionId, "running", "chat", TIME, TIME, TIME);
  const json = JSON.stringify(payload);
  const seq = Number(
    (
      database
        .prepare("select coalesce(max(seq), 0) + 1 as seq from runtime_events where run_id = ?")
        .get(runId) as { seq: number }
    ).seq,
  );
  const result = database
    .prepare(
      `insert into runtime_events(
        session_id, run_id, seq, type, payload_json, byte_size, created_at
      ) values(?,?,?,?,?,?,?)`,
    )
    .run(sessionId, runId, seq, type, json, Buffer.byteLength(json), TIME);
  return Number(result.lastInsertRowid);
}

function insertMessage(database: DatabaseSync, role: "assistant" | "tool", parts: unknown[]): void {
  insertMessageForRun(database, SESSION_ID, RUN_ID, role, parts);
}

function insertMessageForRun(
  database: DatabaseSync,
  sessionId: string,
  runId: string,
  role: "assistant" | "tool",
  parts: unknown[],
): void {
  insertEventForRun(database, sessionId, runId, "assistant_message", {
    type: "assistant_message",
    sessionId,
    runId,
    message: {
      id: `message-${Math.random()}`,
      sessionId,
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
  insertToolExchangeForRun(database, SESSION_ID, RUN_ID, input);
}

function insertToolExchangeForRun(
  database: DatabaseSync,
  sessionId: string,
  runId: string,
  input: {
    callId: string;
    name: string;
    argumentsText?: string;
    outcome: Record<string, unknown>;
    isError?: boolean;
  },
): void {
  insertMessageForRun(database, sessionId, runId, "assistant", [
    {
      type: "tool_call",
      callId: input.callId,
      name: input.name,
      arguments: input.argumentsText ?? "{}",
      status: "pending",
    },
  ]);
  insertMessageForRun(database, sessionId, runId, "tool", [
    {
      type: "tool_result",
      callId: input.callId,
      output: "durable result",
      isError: input.isError ?? false,
      outcome: input.outcome,
    },
  ]);
}

function insertCompletionDecision(
  database: DatabaseSync,
  input: {
    decisionId?: string;
    runtimeRunId?: string;
    sessionId?: string;
    createdAt?: string;
    deliveryStatus?: "delivered" | "partial" | "failed" | "blocked" | "unknown";
    reasonCode?: string;
    evidenceSnapshot?: Record<string, unknown>;
    unresolvedRisks?: unknown[];
  } = {},
): void {
  database
    .prepare(
      `insert into completion_decisions(
        id, runtime_run_id, session_id, goal_id, runtime_status, delivery_status,
        reason_code, criteria_snapshot_sha256, evidence_snapshot_json,
        unresolved_risks_json, artifact_revision, created_at
      ) values(?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      input.decisionId ?? "completion-decision-observer",
      input.runtimeRunId ?? RUN_ID,
      input.sessionId ?? SESSION_ID,
      null,
      "completed",
      input.deliveryStatus ?? "delivered",
      input.reasonCode ?? "ACCEPTANCE_SATISFIED",
      "a".repeat(64),
      JSON.stringify(input.evidenceSnapshot ?? { schemaVersion: 1, criteria: [], teams: [] }),
      JSON.stringify(input.unresolvedRisks ?? []),
      null,
      input.createdAt ?? TIME,
    );
}

function completionDecisionActivity(
  input: {
    activityId?: string;
    decisionId?: string;
    detail?: string;
    status?: "completed" | "failed";
    startedAt?: string;
    completedAt?: string;
    durationMs?: unknown;
    fileChange?: unknown;
    deliveryStatus?: "delivered" | "partial" | "failed" | "blocked" | "unknown";
    reasonCode?: string;
    title?: string;
  } = {},
): Record<string, unknown> {
  const decisionId = input.decisionId ?? "completion-decision-observer";
  const deliveryStatus = input.deliveryStatus ?? "delivered";
  const reasonCode = input.reasonCode ?? "ACCEPTANCE_SATISFIED";
  const title =
    input.title ??
    (deliveryStatus === "delivered"
      ? "交付判定：已验收"
      : deliveryStatus === "partial"
        ? "交付判定：部分完成"
        : deliveryStatus === "failed"
          ? "交付判定：失败"
          : deliveryStatus === "blocked"
            ? "交付判定：阻塞／证据不足"
            : "交付判定：未知");
  return {
    type: "activity",
    sessionId: SESSION_ID,
    runId: RUN_ID,
    activity: {
      id: input.activityId ?? `${RUN_ID}:completion-decision`,
      sessionId: SESSION_ID,
      runId: RUN_ID,
      toolName: "completion_decision",
      kind: "tool",
      title,
      detail:
        input.detail ??
        `Receipt ${decisionId}; status=${deliveryStatus}; reason=${reasonCode}; acceptance=0/0; team_members=0; unresolved_risks=0`,
      status: input.status ?? "completed",
      startedAt: input.startedAt ?? TIME,
      completedAt: input.completedAt ?? TIME,
      durationMs: Object.hasOwn(input, "durationMs") ? input.durationMs : 0,
      fileChange: Object.hasOwn(input, "fileChange") ? input.fileChange : null,
    },
  };
}

interface ContextCompactionStage {
  activityId: string;
  throughId: string;
  throughSeq: number;
  requestCount: number;
  runningPayload: Record<string, unknown>;
  completedPayload: Record<string, unknown>;
  runningEventId: number | undefined;
  completedEventId: number | undefined;
}

function contextCompactionPayload(input: {
  activityId: string;
  status: "running" | "completed" | "failed";
  title: string;
  detail: string;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
}): Record<string, unknown> {
  return {
    type: "activity",
    activity: {
      id: input.activityId,
      sessionId: SESSION_ID,
      runId: RUN_ID,
      toolName: "context_compaction",
      kind: "tool",
      title: input.title,
      detail: input.detail,
      status: input.status,
      startedAt: input.startedAt,
      completedAt: input.completedAt,
      durationMs: input.durationMs,
      fileChange: null,
    },
  };
}

function insertContextCompactionProgress(
  database: DatabaseSync,
  input: {
    throughSeqs?: number[];
    checkpoint?: boolean;
    includeRunning?: boolean;
    includeCompleted?: boolean;
  } = {},
): ContextCompactionStage[] {
  const throughSeqs = input.throughSeqs ?? [1024, 2048, 3072, 4096, 5120];
  const base = Date.parse(TIME);
  let previousThroughSeq = 0;
  const stages: ContextCompactionStage[] = [];
  for (const [index, throughSeq] of throughSeqs.entries()) {
    const throughId = `compaction-history-${String(throughSeq).padStart(5, "0")}`;
    const activityId = `${RUN_ID}:compaction:${throughId}`;
    const startedAt = new Date(base + index * 10).toISOString();
    const completedAt = new Date(base + index * 10 + 5).toISOString();
    database
      .prepare(
        `insert into messages(id, session_id, seq, role, parts_json, created_at)
         values(?,?,?,?,?,?)`,
      )
      .run(throughId, SESSION_ID, throughSeq, "user", "[]", startedAt);
    const requestCount = index + 1;
    const runningPayload = contextCompactionPayload({
      activityId,
      status: "running",
      title: "正在自动压缩上下文",
      detail: `正在分段压缩较长历史，已处理至序号 ${previousThroughSeq}；每段会调用模型并产生用量，可以随时停止，原始记录和已完成的检查点会保留。`,
      startedAt,
      completedAt: null,
      durationMs: null,
    });
    const completedPayload = contextCompactionPayload({
      activityId,
      status: "completed",
      title: "历史压缩阶段完成",
      detail:
        `Stream fixture / Stream fixture\n\n` +
        `已保存到历史序号 ${throughSeq}，正在处理后续记录；累计压缩请求 ${requestCount}/128。`,
      startedAt,
      completedAt,
      durationMs: 5,
    });
    const runningEventId =
      input.includeRunning === false
        ? undefined
        : insertEvent(database, "activity", runningPayload);
    const completedEventId =
      input.includeCompleted === false
        ? undefined
        : insertEvent(database, "activity", completedPayload);
    stages.push({
      activityId,
      throughId,
      throughSeq,
      requestCount,
      runningPayload,
      completedPayload,
      runningEventId,
      completedEventId,
    });
    previousThroughSeq = throughSeq;
  }
  if (input.checkpoint !== false) {
    const finalStage = stages.at(-1);
    const checkpointCreatedAt = new Date(base + (throughSeqs.length - 1) * 10 + 3).toISOString();
    const settingUpdatedAt = new Date(base + (throughSeqs.length - 1) * 10 + 4).toISOString();
    if (!finalStage) throw new Error("Compaction progress fixture needs at least one stage.");
    database
      .prepare(
        `insert into app_settings(key, value_json, updated_at)
         values(?,?,?)
         on conflict(key) do update set value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        `context.checkpoint.${SESSION_ID}`,
        JSON.stringify({
          id: `checkpoint-${finalStage.throughId}`,
          summary: "Compacted history",
          createdAt: checkpointCreatedAt,
          segments: [
            {
              id: `checkpoint-${finalStage.throughId}`,
              summary: "Compacted history",
              createdAt: checkpointCreatedAt,
            },
          ],
          throughSeq: finalStage.throughSeq,
          throughId: finalStage.throughId,
        }),
        settingUpdatedAt,
      );
  }
  return stages;
}

function setContextCompactionCheckpoint(
  database: DatabaseSync,
  input: {
    throughId: string;
    throughSeq: number;
    createdAt: string;
    updatedAt: string;
  },
): void {
  database
    .prepare(
      `insert into app_settings(key, value_json, updated_at)
       values(?,?,?)
       on conflict(key) do update set value_json = excluded.value_json,
         updated_at = excluded.updated_at`,
    )
    .run(
      `context.checkpoint.${SESSION_ID}`,
      JSON.stringify({
        id: `checkpoint-${input.throughId}`,
        summary: "Compacted history",
        createdAt: input.createdAt,
        segments: [
          {
            id: `checkpoint-${input.throughId}`,
            summary: "Compacted history",
            createdAt: input.createdAt,
          },
        ],
        throughSeq: input.throughSeq,
        throughId: input.throughId,
      }),
      input.updatedAt,
    );
}

function insertContextCompactionActivity(
  database: DatabaseSync,
  input: {
    activityId: string;
    throughId: string;
    throughSeq: number;
    runningTitle: string;
    runningDetails: string[];
    terminalStatus: "completed" | "failed";
    terminalTitle: string;
    terminalDetail: string;
    startedAt: string;
    completedAt: string;
    checkpoint?: {
      throughId: string;
      throughSeq: number;
      createdAt: string;
      updatedAt: string;
    };
  },
): { runningEventIds: number[]; terminalEventId: number } {
  database
    .prepare(
      `insert into messages(id, session_id, seq, role, parts_json, created_at)
       values(?,?,?,?,?,?)`,
    )
    .run(input.throughId, SESSION_ID, input.throughSeq, "user", "[]", input.startedAt);
  const runningEventIds = input.runningDetails.map((detail) =>
    insertEvent(
      database,
      "activity",
      contextCompactionPayload({
        activityId: input.activityId,
        status: "running",
        title: input.runningTitle,
        detail,
        startedAt: input.startedAt,
        completedAt: null,
        durationMs: null,
      }),
    ),
  );
  const terminalEventId = insertEvent(
    database,
    "activity",
    contextCompactionPayload({
      activityId: input.activityId,
      status: input.terminalStatus,
      title: input.terminalTitle,
      detail: input.terminalDetail,
      startedAt: input.startedAt,
      completedAt: input.completedAt,
      durationMs: Date.parse(input.completedAt) - Date.parse(input.startedAt),
    }),
  );
  if (input.checkpoint) setContextCompactionCheckpoint(database, input.checkpoint);
  return { runningEventIds, terminalEventId };
}

function insertRecoveryDecision(
  database: DatabaseSync,
  input: {
    affectedCallIds?: unknown;
    affectedRunIds?: unknown;
    affectedCalls?: unknown;
    evidenceCallIds?: unknown;
    choice?: unknown;
    result?: unknown;
    sessionId?: string;
    runId?: string;
    resolverSessionId?: string;
    resolverRunId?: string;
    resolverToolName?: string;
    resolverIsError?: boolean;
    resolverOutcomeStatus?: string;
    resolverOutcomeEffect?: string;
    evidenceToolName?: string;
    evidenceIsError?: boolean;
    evidenceOutcomeStatus?: string;
    evidenceOutcomeEffect?: string;
    createResolverCalls?: boolean;
    createEvidenceCalls?: boolean;
    payload?: unknown;
  } = {},
): { eventId: string; sequence: number } {
  const eventId = `recovery-${Math.random()}`;
  const runId = input.runId ?? RUN_ID;
  const sessionId = input.sessionId ?? SESSION_ID;
  const resolverRunId = input.resolverRunId ?? runId;
  const resolverSessionId = input.resolverSessionId ?? sessionId;
  const sequence =
    Number(
      (
        database
          .prepare(
            "select coalesce(max(sequence), 0) + 1 as sequence from trajectories where run_id = ?",
          )
          .get(runId) as { sequence: number }
      ).sequence,
    ) || 1;
  const payload = input.payload ?? {
    callId: "resolve-interrupted-call",
    questionId: "recovery-question",
    source: "desktop",
    answeredAt: TIME,
    inspectionSummary: "The affected file and process state were inspected.",
    evidenceCallIds: input.evidenceCallIds ?? ["inspection-call"],
    ...(input.resolverRunId || input.resolverSessionId ? { resolverRunId, resolverSessionId } : {}),
    ...(input.affectedCalls !== undefined
      ? {
          affectedCalls: input.affectedCalls,
          affectedRunIds: input.affectedRunIds ?? [...new Set([runId, RUN_ID])],
        }
      : {
          affectedCallIds: input.affectedCallIds ?? ["call-recovered"],
          affectedRunIds: input.affectedRunIds ?? [RUN_ID],
        }),
    choice: input.choice ?? "continue",
    result: input.result ?? "released",
  };
  database
    .prepare(
      `insert into trajectories(
        id, session_id, run_id, sequence, type, summary, payload_json, created_at
      ) values(?,?,?,?,?,?,?,?)`,
    )
    .run(
      eventId,
      sessionId,
      runId,
      sequence,
      "recovery_decision",
      "Recovery decision",
      JSON.stringify(payload),
      TIME,
    );
  const payloadRecord =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  const resolverCallId =
    typeof payloadRecord?.callId === "string" ? payloadRecord.callId.trim() : "";
  if (resolverCallId && input.createResolverCalls !== false)
    insertToolExchangeForRun(database, resolverSessionId, resolverRunId, {
      callId: resolverCallId,
      name: input.resolverToolName ?? "resolve_interrupted",
      outcome: {
        status: input.resolverOutcomeStatus ?? "success",
        effect: input.resolverOutcomeEffect ?? "none",
      },
      isError: input.resolverIsError ?? false,
    });
  if (input.createEvidenceCalls !== false)
    for (const evidenceCallId of Array.isArray(payloadRecord?.evidenceCallIds)
      ? payloadRecord.evidenceCallIds
      : [])
      if (typeof evidenceCallId === "string")
        insertToolExchangeForRun(database, resolverSessionId, resolverRunId, {
          callId: evidenceCallId,
          name: input.evidenceToolName ?? "read_file",
          outcome: {
            status: input.evidenceOutcomeStatus ?? "success",
            effect: input.evidenceOutcomeEffect ?? "none",
          },
          isError: input.evidenceIsError ?? false,
        });
  return { eventId, sequence };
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

  it("releases only the exact uncertain tool calls listed by a durable recovery decision", () => {
    const recovered = fixture();
    insertToolExchange(recovered.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    const recovery = insertRecoveryDecision(recovered.database, {
      affectedCallIds: ["call-recovered"],
    });

    expect(recovered.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([`trajectory-recovery:${recovery.eventId}:call-recovered`]),
    });

    const partial = fixture();
    for (const callId of ["call-recovered", "call-still-unresolved"]) {
      insertToolExchange(partial.database, {
        callId,
        name: "write_file",
        outcome: { status: "unverified", effect: "uncertain" },
      });
    }
    insertRecoveryDecision(partial.database, {
      affectedCallIds: ["call-recovered"],
    });

    expect(partial.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("call-still-unresolved"),
    });
  });

  it("accepts a cross-run recovery decision only through an exact run-and-call binding", () => {
    const recovered = fixture();
    insertToolExchange(recovered.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    const recovery = insertRecoveryDecision(recovered.database, {
      runId: "resolver-run",
      affectedCalls: [{ runId: RUN_ID, callId: "call-recovered" }],
    });

    expect(recovered.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([`trajectory-recovery:${recovery.eventId}:call-recovered`]),
    });

    const legacyRecovered = fixture();
    insertToolExchange(legacyRecovered.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    const legacyRecovery = insertRecoveryDecision(legacyRecovered.database, {
      runId: "resolver-run",
      affectedCallIds: ["call-recovered"],
      affectedRunIds: ["resolver-run", RUN_ID],
    });

    expect(legacyRecovered.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([
        `trajectory-recovery:${legacyRecovery.eventId}:call-recovered`,
      ]),
    });

    const wrongBinding = fixture();
    insertToolExchange(wrongBinding.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    insertRecoveryDecision(wrongBinding.database, {
      runId: "resolver-run",
      affectedCalls: [{ runId: "another-run", callId: "call-recovered" }],
    });

    expect(wrongBinding.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("effect is uncertain"),
    });
  });

  it("finds a 1.4.00 resolver receipt across sessions and binds every affected run to its real session", () => {
    const recovered = fixture();
    const resolverSessionId = "session-resolver";
    const resolverRunId = "resolver-run";
    insertSession(recovered.database, resolverSessionId, "Resolver", {
      parentSessionId: SESSION_ID,
    });
    insertToolExchange(recovered.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    const recovery = insertRecoveryDecision(recovered.database, {
      sessionId: resolverSessionId,
      runId: resolverRunId,
      affectedCallIds: ["call-recovered"],
      affectedRunIds: [resolverRunId, RUN_ID],
    });

    expect(recovered.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([`trajectory-recovery:${recovery.eventId}:call-recovered`]),
    });

    const mirrored = fixture();
    insertSession(mirrored.database, resolverSessionId, "Resolver");
    insertToolExchange(mirrored.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    const sharedPayload = {
      callId: "resolve-interrupted-call",
      resolverSessionId,
      resolverRunId,
      questionId: "recovery-question",
      source: "desktop",
      answeredAt: TIME,
      inspectionSummary: "The affected file and process state were inspected.",
      evidenceCallIds: ["inspection-call"],
      choice: "continue",
      result: "released",
    };
    insertRecoveryDecision(mirrored.database, {
      sessionId: resolverSessionId,
      runId: resolverRunId,
      resolverSessionId,
      resolverRunId,
      affectedRunIds: [resolverRunId, RUN_ID],
      affectedCalls: [{ runId: RUN_ID, callId: "call-recovered" }],
      payload: {
        ...sharedPayload,
        affectedRunIds: [resolverRunId, RUN_ID],
        affectedCalls: [{ runId: RUN_ID, callId: "call-recovered" }],
      },
    });
    const mirror = insertRecoveryDecision(mirrored.database, {
      sessionId: SESSION_ID,
      runId: RUN_ID,
      resolverSessionId,
      resolverRunId,
      affectedRunIds: [RUN_ID],
      affectedCalls: [{ runId: RUN_ID, callId: "call-recovered" }],
      createResolverCalls: false,
      createEvidenceCalls: false,
      payload: {
        ...sharedPayload,
        affectedRunIds: [RUN_ID],
        affectedCalls: [{ runId: RUN_ID, callId: "call-recovered" }],
      },
    });

    expect(mirrored.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([`trajectory-recovery:${mirror.eventId}:call-recovered`]),
    });
  });

  it("requires a matching target-session receipt for a modern cross-session recovery", () => {
    const resolverSessionId = "session-resolver";
    const resolverRunId = "resolver-run";
    const identity = {
      callId: "resolve-interrupted-call",
      resolverRunId,
      resolverSessionId,
      questionId: "recovery-question",
      source: "desktop",
      answeredAt: TIME,
      inspectionSummary: "The affected command and workspace state were inspected.",
      evidenceCallIds: ["inspection-call"],
      choice: "continue",
      result: "released",
    };

    const unpaired = fixture();
    insertSession(unpaired.database, resolverSessionId, "Same workspace, unrelated", {
      workspacePath: "C:\\observer-workspace",
    });
    insertToolExchange(unpaired.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    insertRecoveryDecision(unpaired.database, {
      sessionId: resolverSessionId,
      runId: resolverRunId,
      resolverSessionId,
      resolverRunId,
      affectedRunIds: [resolverRunId, RUN_ID],
      affectedCalls: [{ runId: RUN_ID, callId: "call-recovered" }],
      payload: {
        ...identity,
        affectedRunIds: [resolverRunId, RUN_ID],
        affectedCalls: [{ runId: RUN_ID, callId: "call-recovered" }],
      },
    });
    expect(unpaired.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("effect is uncertain"),
    });

    const paired = fixture();
    insertSession(paired.database, resolverSessionId, "Resolver");
    insertToolExchange(paired.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    const resolverReceipt = insertRecoveryDecision(paired.database, {
      sessionId: resolverSessionId,
      runId: resolverRunId,
      resolverSessionId,
      resolverRunId,
      affectedRunIds: [resolverRunId, RUN_ID],
      affectedCalls: [{ runId: RUN_ID, callId: "call-recovered" }],
      payload: {
        ...identity,
        affectedRunIds: [resolverRunId, RUN_ID],
        affectedCalls: [{ runId: RUN_ID, callId: "call-recovered" }],
      },
    });
    insertRecoveryDecision(paired.database, {
      sessionId: SESSION_ID,
      runId: RUN_ID,
      resolverSessionId,
      resolverRunId,
      affectedRunIds: [RUN_ID],
      affectedCalls: [{ runId: RUN_ID, callId: "call-recovered" }],
      createResolverCalls: false,
      createEvidenceCalls: false,
      payload: {
        ...identity,
        affectedRunIds: [RUN_ID],
        affectedCalls: [{ runId: RUN_ID, callId: "call-recovered" }],
      },
    });
    expect(paired.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([
        `trajectory-recovery:${resolverReceipt.eventId}:call-recovered`,
      ]),
    });
  });

  it("rejects modern recovery receipts whose trajectory session does not own the recorded run", () => {
    for (const kind of ["mirror", "resolver"] as const) {
      const { database, observer } = fixture();
      const resolverSessionId = "session-resolver";
      const resolverRunId = "resolver-run";
      const unrelatedSessionId = "session-unrelated";
      insertSession(database, resolverSessionId, "Resolver");
      insertSession(database, unrelatedSessionId, "Unrelated");
      insertToolExchange(database, {
        callId: "call-recovered",
        name: "write_file",
        outcome: { status: "unverified", effect: "uncertain" },
      });
      insertRecoveryDecision(database, {
        sessionId: unrelatedSessionId,
        runId: kind === "mirror" ? RUN_ID : resolverRunId,
        resolverSessionId,
        resolverRunId,
        affectedRunIds: kind === "mirror" ? [RUN_ID] : [resolverRunId, RUN_ID],
        affectedCalls: [{ runId: RUN_ID, callId: "call-recovered" }],
      });

      expect(observer.observe(RUN_ID, "tools"), kind).toMatchObject({
        state: "blocked",
        blocker: expect.stringContaining("effect is uncertain"),
      });
    }
  });

  it("rejects modern recovery receipts with inconsistent affected runs or calls", () => {
    for (const kind of [
      "missing-target",
      "missing-resolver",
      "unlisted-run",
      "fabricated-call",
    ] as const) {
      const { database, observer } = fixture();
      const resolverRunId = "resolver-run";
      const otherRunId = "other-run";
      insertToolExchange(database, {
        callId: "call-recovered",
        name: "write_file",
        outcome: { status: "unverified", effect: "uncertain" },
      });
      if (kind === "unlisted-run")
        insertToolExchangeForRun(database, SESSION_ID, otherRunId, {
          callId: "other-call",
          name: "write_file",
          outcome: { status: "unverified", effect: "uncertain" },
        });
      if (kind === "fabricated-call")
        insertEventForRun(database, SESSION_ID, otherRunId, "run_started", {});

      const extraBinding =
        kind === "unlisted-run" || kind === "fabricated-call"
          ? [
              {
                runId: otherRunId,
                callId: kind === "unlisted-run" ? "other-call" : "fabricated-call",
              },
            ]
          : [];
      insertRecoveryDecision(database, {
        runId: kind === "missing-target" ? RUN_ID : resolverRunId,
        affectedRunIds:
          kind === "missing-target"
            ? [otherRunId]
            : kind === "missing-resolver"
              ? [RUN_ID]
              : kind === "fabricated-call"
                ? [resolverRunId, RUN_ID, otherRunId]
                : [resolverRunId, RUN_ID],
        affectedCalls: [{ runId: RUN_ID, callId: "call-recovered" }, ...extraBinding],
      });

      expect(observer.observe(RUN_ID, "tools"), kind).toMatchObject({
        state: "blocked",
        blocker: expect.stringContaining("effect is uncertain"),
      });
    }
  });

  it("rejects invalid affected-run lists and does not downgrade malformed modern receipts", () => {
    for (const kind of ["empty", "duplicate", "oversized", "malformed-modern"] as const) {
      const { database, observer } = fixture();
      insertToolExchange(database, {
        callId: "call-recovered",
        name: "write_file",
        outcome: { status: "unverified", effect: "uncertain" },
      });
      if (kind === "malformed-modern") {
        insertRecoveryDecision(database, {
          payload: {
            callId: "resolve-interrupted-call",
            questionId: "recovery-question",
            source: "desktop",
            answeredAt: TIME,
            evidenceCallIds: ["inspection-call"],
            affectedCallIds: ["call-recovered"],
            affectedRunIds: [RUN_ID],
            affectedCalls: null,
            choice: "continue",
            result: "released",
          },
        });
      } else {
        insertRecoveryDecision(database, {
          affectedRunIds:
            kind === "empty"
              ? []
              : kind === "duplicate"
                ? [RUN_ID, RUN_ID]
                : [RUN_ID, ...Array.from({ length: 128 }, (_, index) => `other-${index}`)],
          affectedCalls: [{ runId: RUN_ID, callId: "call-recovered" }],
        });
      }

      expect(observer.observe(RUN_ID, "tools"), kind).toMatchObject({
        state: "blocked",
        blocker: expect.stringContaining("effect is uncertain"),
      });
    }
  });

  it("requires exactly one durable result for every ordinary modern call binding", () => {
    for (const kind of ["missing-result", "duplicate-result"] as const) {
      const { database, observer } = fixture();
      const otherRunId = "other-run";
      insertToolExchange(database, {
        callId: "call-recovered",
        name: "write_file",
        outcome: { status: "unverified", effect: "uncertain" },
      });
      insertMessageForRun(database, SESSION_ID, otherRunId, "assistant", [
        {
          type: "tool_call",
          callId: "other-call",
          name: "write_file",
          arguments: "{}",
          status: "pending",
        },
      ]);
      if (kind === "duplicate-result")
        for (let index = 0; index < 2; index++)
          insertMessageForRun(database, SESSION_ID, otherRunId, "tool", [
            {
              type: "tool_result",
              callId: "other-call",
              output: "result",
              isError: false,
              outcome: { status: "success", effect: "none" },
            },
          ]);
      insertRecoveryDecision(database, {
        affectedRunIds: [RUN_ID, otherRunId],
        affectedCalls: [
          { runId: RUN_ID, callId: "call-recovered" },
          { runId: otherRunId, callId: "other-call" },
        ],
      });

      expect(observer.observe(RUN_ID, "tools"), kind).toMatchObject({
        state: "blocked",
        blocker: expect.stringContaining("effect is uncertain"),
      });
    }
  });

  it("rejects legacy recovery receipts with a misbound resolver or unowned call", () => {
    for (const kind of ["resolver-session", "unowned-call"] as const) {
      const { database, observer } = fixture();
      const resolverSessionId = "session-resolver";
      const unrelatedSessionId = "session-unrelated";
      const resolverRunId = "resolver-run";
      insertSession(database, resolverSessionId, "Resolver");
      insertSession(database, unrelatedSessionId, "Unrelated");
      insertToolExchange(database, {
        callId: "call-recovered",
        name: "write_file",
        outcome: { status: "unverified", effect: "uncertain" },
      });
      insertRecoveryDecision(database, {
        sessionId: resolverSessionId,
        runId: resolverRunId,
        affectedRunIds: [resolverRunId, RUN_ID],
        affectedCallIds:
          kind === "unowned-call" ? ["call-recovered", "fabricated-call"] : ["call-recovered"],
      });
      if (kind === "resolver-session")
        database
          .prepare("update runtime_runs set session_id = ? where id = ?")
          .run(unrelatedSessionId, resolverRunId);

      expect(observer.observe(RUN_ID, "tools"), kind).toMatchObject({
        state: "blocked",
        blocker: expect.stringContaining("effect is uncertain"),
      });
    }
  });

  it("keeps cross-session legacy recovery blocked for duplicate call ownership", () => {
    const duplicate = fixture();
    const resolverSessionId = "session-resolver";
    const resolverRunId = "resolver-run";
    insertSession(duplicate.database, resolverSessionId, "Resolver");
    insertToolExchange(duplicate.database, {
      callId: "call-duplicate",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    insertToolExchangeForRun(duplicate.database, resolverSessionId, resolverRunId, {
      callId: "call-duplicate",
      name: "write_file",
      outcome: { status: "success", effect: "none" },
    });
    insertRecoveryDecision(duplicate.database, {
      sessionId: resolverSessionId,
      runId: resolverRunId,
      affectedCallIds: ["call-duplicate"],
      affectedRunIds: [resolverRunId, RUN_ID],
    });

    expect(duplicate.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("effect is uncertain"),
    });
  });

  it("does not match a similar run id embedded in a legacy affected-run list", () => {
    const similar = fixture();
    const resolverSessionId = "session-resolver";
    const resolverRunId = "resolver-run";
    insertSession(similar.database, resolverSessionId, "Resolver");
    insertToolExchange(similar.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    insertRecoveryDecision(similar.database, {
      sessionId: resolverSessionId,
      runId: resolverRunId,
      affectedCallIds: ["call-recovered"],
      affectedRunIds: [resolverRunId, `prefix-${RUN_ID}`],
    });

    expect(similar.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("effect is uncertain"),
    });
  });

  it("accepts a target-run receipt only when it names the durable resolver run", () => {
    const recovered = fixture();
    insertToolExchange(recovered.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    const recovery = insertRecoveryDecision(recovered.database, {
      runId: RUN_ID,
      resolverRunId: "resolver-run",
      affectedCalls: [{ runId: RUN_ID, callId: "call-recovered" }],
    });

    expect(recovered.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([`trajectory-recovery:${recovery.eventId}:call-recovered`]),
    });

    const misbound = fixture();
    insertToolExchange(misbound.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    insertRecoveryDecision(misbound.database, {
      runId: "unrelated-run",
      resolverRunId: "resolver-run",
      affectedCalls: [{ runId: RUN_ID, callId: "call-recovered" }],
    });
    expect(misbound.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("effect is uncertain"),
    });
  });

  it("requires successful resolver and read-only inspection results before releasing a call", () => {
    const cases = [
      { createEvidenceCalls: false },
      { evidenceToolName: "write_file" },
      { evidenceIsError: true },
      { evidenceOutcomeStatus: "failed" },
      { resolverIsError: true },
      { resolverOutcomeStatus: "failed" },
      { resolverToolName: "write_file" },
    ] as const;

    for (const options of cases) {
      const { database, observer } = fixture();
      insertToolExchange(database, {
        callId: "call-recovered",
        name: "write_file",
        outcome: { status: "unverified", effect: "uncertain" },
      });
      insertRecoveryDecision(database, options);
      expect(observer.observe(RUN_ID, "tools")).toMatchObject({
        state: "blocked",
        blocker: expect.stringContaining("effect is uncertain"),
      });
    }
  });

  it("requires unique legacy call ownership and a real resolve_interrupted call", () => {
    const multipleCalls = fixture();
    for (const callId of ["call-recovered-a", "call-recovered-b"]) {
      insertToolExchange(multipleCalls.database, {
        callId,
        name: "write_file",
        outcome: { status: "unverified", effect: "uncertain" },
      });
    }
    const multipleRecovery = insertRecoveryDecision(multipleCalls.database, {
      runId: "resolver-run",
      affectedCallIds: ["call-recovered-a", "call-recovered-b"],
      affectedRunIds: ["resolver-run", RUN_ID],
    });
    expect(multipleCalls.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([
        `trajectory-recovery:${multipleRecovery.eventId}:call-recovered-a`,
        `trajectory-recovery:${multipleRecovery.eventId}:call-recovered-b`,
      ]),
    });

    const duplicateAcrossRuns = fixture();
    insertToolExchange(duplicateAcrossRuns.database, {
      callId: "call-duplicate",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    insertToolExchangeForRun(duplicateAcrossRuns.database, SESSION_ID, "resolver-run", {
      callId: "call-duplicate",
      name: "write_file",
      outcome: { status: "success", effect: "none" },
    });
    insertRecoveryDecision(duplicateAcrossRuns.database, {
      runId: "resolver-run",
      affectedCallIds: ["call-duplicate"],
      affectedRunIds: ["resolver-run", RUN_ID],
    });
    expect(duplicateAcrossRuns.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("effect is uncertain"),
    });

    const missingTargetRun = fixture();
    insertToolExchange(missingTargetRun.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    insertRecoveryDecision(missingTargetRun.database, {
      runId: "resolver-run",
      affectedCallIds: ["call-recovered"],
      affectedRunIds: ["resolver-run", "another-run"],
    });
    expect(missingTargetRun.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("effect is uncertain"),
    });

    const missingResolverRun = fixture();
    insertToolExchange(missingResolverRun.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    insertRecoveryDecision(missingResolverRun.database, {
      runId: "resolver-run",
      affectedCallIds: ["call-recovered"],
      affectedRunIds: [RUN_ID],
    });
    expect(missingResolverRun.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("effect is uncertain"),
    });

    const fakeResolverCall = fixture();
    insertToolExchange(fakeResolverCall.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    insertRecoveryDecision(fakeResolverCall.database, {
      runId: "resolver-run",
      resolverToolName: "write_file",
      affectedCallIds: ["call-recovered"],
      affectedRunIds: ["resolver-run", RUN_ID],
    });
    expect(fakeResolverCall.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("effect is uncertain"),
    });

    const duplicateResolverCall = fixture();
    insertToolExchange(duplicateResolverCall.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    insertRecoveryDecision(duplicateResolverCall.database, {
      runId: "resolver-run",
      affectedCallIds: ["call-recovered"],
      affectedRunIds: ["resolver-run", RUN_ID],
    });
    insertToolExchangeForRun(duplicateResolverCall.database, SESSION_ID, "resolver-run", {
      callId: "resolve-interrupted-call",
      name: "resolve_interrupted",
      outcome: { status: "success", effect: "none" },
    });
    expect(duplicateResolverCall.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("effect is uncertain"),
    });
  });

  it("separates durable tool bindings from non-tool recovery effect domains", () => {
    const recovered = fixture();
    insertToolExchange(recovered.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    const recovery = insertRecoveryDecision(recovered.database, {
      runId: "resolver-run",
      affectedCalls: [
        { runId: RUN_ID, callId: "call-recovered" },
        {
          runId: RUN_ID,
          callId: "workspace-external-operation:revision:00000000-0000-4000-8000-000000000000",
        },
      ],
    });

    expect(recovered.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([`trajectory-recovery:${recovery.eventId}:call-recovered`]),
    });

    const pseudoOnly = fixture();
    insertToolExchange(pseudoOnly.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    insertRecoveryDecision(pseudoOnly.database, {
      runId: "resolver-run",
      affectedCalls: [
        {
          runId: RUN_ID,
          callId: "workspace-external-operation:revision:00000000-0000-4000-8000-000000000000",
        },
      ],
    });

    expect(pseudoOnly.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("effect is uncertain"),
    });

    const unknownMixed = fixture();
    insertToolExchange(unknownMixed.database, {
      callId: "call-recovered",
      name: "write_file",
      outcome: { status: "unverified", effect: "uncertain" },
    });
    insertRecoveryDecision(unknownMixed.database, {
      runId: "resolver-run",
      affectedCalls: [
        { runId: RUN_ID, callId: "call-recovered" },
        { runId: RUN_ID, callId: "unknown-effect-binding" },
      ],
    });

    expect(unknownMixed.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("effect is uncertain"),
    });
  });

  it("fails closed for recovery evidence tied to another run, session, call, or decision", () => {
    const cases: Array<{
      prepare: (database: DatabaseSync) => void;
    }> = [
      {
        prepare: (database) =>
          void insertRecoveryDecision(database, { affectedRunIds: ["another-run"] }),
      },
      {
        prepare: (database) =>
          void insertRecoveryDecision(database, { affectedCallIds: ["another-call"] }),
      },
      {
        prepare: (database) => void insertRecoveryDecision(database, { affectedCalls: [] }),
      },
      {
        prepare: (database) =>
          void insertRecoveryDecision(database, {
            affectedCalls: [{ runId: RUN_ID, callId: "another-call" }],
          }),
      },
      {
        prepare: (database) =>
          void insertRecoveryDecision(database, {
            affectedCalls: [{ runId: RUN_ID, callId: "call-recovered", extra: true }],
          }),
      },
      {
        prepare: (database) =>
          void insertRecoveryDecision(database, {
            affectedCalls: [
              { runId: RUN_ID, callId: "call-recovered" },
              { runId: RUN_ID, callId: "call-recovered" },
            ],
          }),
      },
      {
        prepare: (database) => void insertRecoveryDecision(database, { evidenceCallIds: [] }),
      },
      {
        prepare: (database) => void insertRecoveryDecision(database, { result: "pending" }),
      },
      {
        prepare: (database) => void insertRecoveryDecision(database, { choice: "keep_paused" }),
      },
      {
        prepare: (database) => void insertRecoveryDecision(database, { payload: "malformed" }),
      },
      {
        prepare: (database) => {
          database
            .prepare(
              `insert into sessions(
                id, title, permission_mode, created_at, updated_at, last_opened_at
              ) values(?,?,?,?,?,?)`,
            )
            .run("another-session", "Other", "request_approval", TIME, TIME, TIME);
          insertRecoveryDecision(database, {
            sessionId: "another-session",
            runId: "another-session-run",
          });
        },
      },
    ];

    for (const testCase of cases) {
      const { database, observer } = fixture();
      insertToolExchange(database, {
        callId: "call-recovered",
        name: "write_file",
        outcome: { status: "unverified", effect: "uncertain" },
      });
      testCase.prepare(database);

      expect(observer.observe(RUN_ID, "tools")).toMatchObject({
        state: "blocked",
        blocker: expect.stringContaining("effect is uncertain"),
      });
    }
  });

  it("does not scan recovery history for a normal reply or a confirmed command", () => {
    const { database, observer } = fixture();
    insertMemoryActivity(database);
    const prepare = vi.spyOn(database, "prepare");
    try {
      for (const domain of ["tools", "processes"] as const)
        expect(observer.observe(RUN_ID, domain).state).toBe("unused");
      insertToolExchange(database, {
        callId: "cmd",
        name: "run_command",
        outcome: confirmedProcessOutcome(),
      });
      for (const domain of ["tools", "processes"] as const)
        expect(observer.observe(RUN_ID, domain).state).toBe("settled");
      expect(prepare.mock.calls.some(([sql]) => sql.includes("recovery_decision"))).toBe(false);
      insertToolExchange(database, {
        callId: "unknown",
        name: "write_file",
        outcome: { status: "unverified", effect: "uncertain" },
      });
      expect(observer.observe(RUN_ID, "tools").state).toBe("blocked");
      expect(prepare.mock.calls.some(([sql]) => sql.includes("recovery_decision"))).toBe(true);
    } finally {
      prepare.mockRestore();
    }
  });

  it("recognizes host memory preparation, native and Tencent diary receipts in both locales", () => {
    for (const patch of [
      {},
      {
        id: `${RUN_ID}:memory`,
        status: "failed",
        title: "项目记忆暂不可用",
        detail: "Unavailable",
        durationMs: 0,
      },
      { status: "failed", title: "项目记忆未保存", detail: "Analysis failed" },
      { status: "failed", title: "项目记忆摘要未保存", detail: "No summary" },
      {
        detail: "TencentDB 记忆分析：写入 1 条，现有 5 条。 .harness-tencent-memory/records.jsonl",
      },
      {
        detail:
          "TencentDB Agent Memory: 2 written, 6 stored. .harness-tencent-memory/records.jsonl",
      },
      {
        title: "项目记忆无新增",
        detail:
          "TencentDB 记忆分析：写入 0 条，现有 3 条。没有值得保存的新记忆，或内容已存在。 .harness-tencent-memory/records.jsonl",
      },
      {
        title: "项目记忆无新增",
        detail:
          "TencentDB Agent Memory: 0 written, 3 stored. No eligible new memories or content already stored. .harness-tencent-memory/records.jsonl",
      },
    ]) {
      const { database, observer } = fixture();
      insertMemoryActivity(database, patch);
      expect(observer.observe(RUN_ID, "tools")).toMatchObject({
        state: "unused",
        refs: expect.arrayContaining([expect.stringContaining(":activity:project_memory")]),
      });
    }
  });

  it("blocks conflicting or malformed memory receipts even beside a settled tool", () => {
    for (const patch of [
      { id: `${RUN_ID}:memory` },
      { id: `${RUN_ID}:diary ` },
      { sessionId: "different" },
      { kind: "edit" },
      { title: "项目记忆无新增" },
      { status: "running" },
      { detail: "not a receipt" },
      { status: "failed" },
      { durationMs: 0 },
      { completedAt: "invalid" },
      { startedAt: "2026-12-06T00:00:01.000Z" },
      { completedAt: null },
      { childSessionId: "child" },
      { fileChange: { path: "x" } },
    ]) {
      const { database, observer } = fixture();
      insertMemoryActivity(database, patch);
      insertToolExchange(database, {
        callId: "other",
        name: "read_file",
        outcome: { status: "success", effect: "none" },
      });
      expect(observer.observe(RUN_ID, "tools").state, JSON.stringify(patch)).toBe("blocked");
    }
    const duplicate = fixture();
    insertMemoryActivity(duplicate.database);
    insertMemoryActivity(duplicate.database);
    expect(duplicate.observer.observe(RUN_ID, "tools").state).toBe("blocked");
    const collision = fixture();
    insertMemoryActivity(collision.database);
    insertToolExchange(collision.database, {
      callId: "diary",
      name: "read_file",
      outcome: { status: "success", effect: "none" },
    });
    expect(collision.observer.observe(RUN_ID, "tools").state).toBe("blocked");
  });

  it("ignores retry-status activities without weakening orphan tool activity checks", () => {
    const { database, observer } = fixture();
    const activity = (status: "running" | "failed", completedAt: string | null) => ({
      type: "activity",
      sessionId: SESSION_ID,
      runId: RUN_ID,
      activity: {
        id: `${RUN_ID}:retry:0`,
        sessionId: SESSION_ID,
        runId: RUN_ID,
        toolName: "model_retry",
        kind: "tool",
        title: status === "running" ? "正在自动尝试重连（1/1）" : "自动重试已停止",
        detail: "Synthetic timeout",
        status,
        startedAt: TIME,
        completedAt,
        durationMs: null,
        fileChange: null,
      },
    });
    insertEvent(database, "activity", activity("running", null));
    insertEvent(database, "activity", activity("failed", "2026-12-06T00:00:01.000Z"));

    expect(observer.observe(RUN_ID, "tools")).toMatchObject({ state: "unused" });
  });

  it("accepts only complete host context-compaction progress with durable history and checkpoint evidence", () => {
    const { database, observer } = fixture();
    const stages = insertContextCompactionProgress(database);

    expect(stages).toHaveLength(5);
    for (const stage of stages) {
      expect(stage.completedPayload).not.toHaveProperty("sessionId");
      expect(stage.completedPayload).not.toHaveProperty("runId");
      expect(stage.completedPayload.activity).toMatchObject({
        sessionId: SESSION_ID,
        runId: RUN_ID,
      });
    }
    expect(observer.observe(RUN_ID, "tools")).toMatchObject({ state: "unused" });
  });

  it("fails closed when compaction progress lacks either receipt or the durable checkpoint", () => {
    const missingRunning = fixture();
    insertContextCompactionProgress(missingRunning.database, {
      throughSeqs: [1024],
      includeRunning: false,
    });
    expect(missingRunning.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("not backed by a complete host compaction"),
    });

    const missingCompleted = fixture();
    insertContextCompactionProgress(missingCompleted.database, {
      throughSeqs: [1024],
      includeCompleted: false,
    });
    expect(missingCompleted.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("not backed by a complete host compaction"),
    });

    const missingCheckpoint = fixture();
    insertContextCompactionProgress(missingCheckpoint.database, {
      throughSeqs: [1024],
      checkpoint: false,
    });
    expect(missingCheckpoint.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("not backed by a complete host compaction"),
    });
  });

  it("rejects duplicate, malformed, stale, and identity-conflicting compaction progress", () => {
    const updatePayload = (database: DatabaseSync, eventId: number, payload: unknown) => {
      database
        .prepare("update runtime_events set payload_json = ? where event_id = ?")
        .run(JSON.stringify(payload), eventId);
    };
    const cases: Array<{
      prepare: (database: DatabaseSync, stages: ContextCompactionStage[]) => void;
    }> = [
      {
        prepare: (database, stages) => {
          const completed = stages[0]?.completedPayload;
          if (completed) insertEvent(database, "activity", completed);
        },
      },
      {
        prepare: (database, stages) => {
          const stage = stages[0];
          const completed = structuredClone(stage?.completedPayload) as
            | Record<string, unknown>
            | undefined;
          const activity = completed?.activity as Record<string, unknown> | undefined;
          if (!activity || stage?.completedEventId === undefined) return;
          activity.detail = `已保存到历史序号 ${stage.throughSeq}，正在处理后续记录；累计压缩请求 129/128。`;
          updatePayload(database, stage.completedEventId, completed);
        },
      },
      {
        prepare: (database, stages) => {
          const stage = stages[0];
          const completed = structuredClone(stage?.completedPayload) as
            | Record<string, unknown>
            | undefined;
          const activity = completed?.activity as Record<string, unknown> | undefined;
          if (!activity || stage?.completedEventId === undefined) return;
          activity.durationMs = 6;
          updatePayload(database, stage.completedEventId, completed);
        },
      },
      {
        prepare: (database, stages) => {
          const stage = stages[0];
          const running = structuredClone(stage?.runningPayload) as
            | Record<string, unknown>
            | undefined;
          const completed = structuredClone(stage?.completedPayload) as
            | Record<string, unknown>
            | undefined;
          const runningActivity = running?.activity as Record<string, unknown> | undefined;
          const completedActivity = completed?.activity as Record<string, unknown> | undefined;
          if (
            !runningActivity ||
            !completedActivity ||
            stage?.runningEventId === undefined ||
            stage.completedEventId === undefined
          )
            return;
          runningActivity.completedAt = "2026-12-06T00:00:01.000Z";
          completedActivity.startedAt = "2026-12-06T00:00:01.000Z";
          completedActivity.completedAt = "2026-12-06T00:00:06.000Z";
          completedActivity.durationMs = 5_000;
          updatePayload(database, stage.runningEventId, running);
          updatePayload(database, stage.completedEventId, completed);
        },
      },
      {
        prepare: (database, stages) => {
          const stage = stages[0];
          const running = structuredClone(stage?.runningPayload) as
            | Record<string, unknown>
            | undefined;
          const completed = structuredClone(stage?.completedPayload) as
            | Record<string, unknown>
            | undefined;
          const runningActivity = running?.activity as Record<string, unknown> | undefined;
          const completedActivity = completed?.activity as Record<string, unknown> | undefined;
          if (
            !runningActivity ||
            !completedActivity ||
            stage?.runningEventId === undefined ||
            stage.completedEventId === undefined
          )
            return;
          runningActivity.id = `${RUN_ID}:compaction:wrong-history-id`;
          completedActivity.id = `${RUN_ID}:compaction:wrong-history-id`;
          updatePayload(database, stage.runningEventId, running);
          updatePayload(database, stage.completedEventId, completed);
        },
      },
      {
        prepare: (database, stages) => {
          const stage = stages[0];
          const completed = structuredClone(stage?.completedPayload) as
            | Record<string, unknown>
            | undefined;
          const activity = completed?.activity as Record<string, unknown> | undefined;
          if (!activity || stage?.completedEventId === undefined) return;
          (completed as Record<string, unknown>).runId = "another-run";
          updatePayload(database, stage.completedEventId, completed);
        },
      },
      {
        prepare: (database) => {
          const saved = database
            .prepare("select value_json from app_settings where key = ?")
            .get(`context.checkpoint.${SESSION_ID}`) as { value_json: string };
          const checkpoint = JSON.parse(saved.value_json) as Record<string, unknown>;
          checkpoint.throughSeq = 512;
          database
            .prepare("update app_settings set value_json = ? where key = ?")
            .run(JSON.stringify(checkpoint), `context.checkpoint.${SESSION_ID}`);
        },
      },
    ];

    for (const testCase of cases) {
      const { database, observer } = fixture();
      const stages = insertContextCompactionProgress(database, { throughSeqs: [1024] });
      testCase.prepare(database, stages);
      expect(observer.observe(RUN_ID, "tools")).toMatchObject({ state: "blocked" });
    }
  });

  it("accepts recent-import summaries with retries, durable completion, and exact failure receipts", () => {
    const completed = fixture();
    insertContextCompactionActivity(completed.database, {
      activityId: `${RUN_ID}:compaction:recent`,
      throughId: "recent-history",
      throughSeq: 1_024,
      runningTitle: "正在整理导入会话的最近历史",
      runningDetails: [
        "正在对导入会话的最近历史生成一次有界摘要；部分更早记录可能不会进入模型上下文，原文仍保留在本地。",
        "正在重试最近历史摘要（1/2）。\nTemporary provider failure",
      ],
      terminalStatus: "completed",
      terminalTitle: "最近历史摘要完成",
      terminalDetail: "原始记录仍保留在本地。",
      startedAt: "2026-12-06T00:00:10.000Z",
      completedAt: "2026-12-06T00:00:20.000Z",
      checkpoint: {
        throughId: "recent-history",
        throughSeq: 1_024,
        createdAt: "2026-12-06T00:00:15.000Z",
        updatedAt: "2026-12-06T00:00:16.000Z",
      },
    });
    expect(completed.observer.observe(RUN_ID, "tools")).toMatchObject({ state: "unused" });

    const failed = fixture();
    insertContextCompactionActivity(failed.database, {
      activityId: `${RUN_ID}:compaction:recent`,
      throughId: "recent-history",
      throughSeq: 1_024,
      runningTitle: "正在整理导入会话的最近历史",
      runningDetails: [
        "正在对导入会话的最近历史生成一次有界摘要；部分更早记录可能不会进入模型上下文，原文仍保留在本地。超长导入文本仅摘录首尾，中间省略部分未参与摘要。",
      ],
      terminalStatus: "failed",
      terminalTitle: "最近历史摘要未完成",
      terminalDetail: "Compression model request failed; original history remains unchanged.",
      startedAt: "2026-12-06T00:00:30.000Z",
      completedAt: "2026-12-06T00:00:31.000Z",
    });
    expect(failed.observer.observe(RUN_ID, "tools")).toMatchObject({ state: "unused" });
  });

  it("accepts normal automatic and manual compaction, fallback retries, and exact failures", () => {
    const cases = [
      {
        runningTitle: "正在自动压缩上下文",
        runningDetails: [
          "正在自动压缩上下文，可能需要几分钟。完成后将自动继续当前对话。",
          "摘要已达到模型输出上限，正在要求更简短摘要并缩小历史片段后重试（1/4）。",
          "主压缩模型失败，正在使用备用压缩模型。\nPrimary provider timed out",
        ],
      },
      {
        runningTitle: "正在手动压缩上下文",
        runningDetails: ["正在手动压缩上下文，可能需要几分钟。原始聊天记录将保留。"],
      },
    ];
    for (const [index, testCase] of cases.entries()) {
      const { database, observer } = fixture();
      const throughId = `normal-history-${index}`;
      insertContextCompactionActivity(database, {
        activityId: `${RUN_ID}:compaction:${throughId}`,
        throughId,
        throughSeq: 2_048 + index,
        ...testCase,
        terminalStatus: "completed",
        terminalTitle: "上下文压缩完成",
        terminalDetail: "Test Provider / Test Model\n\n原始记录仍保留在本地。",
        startedAt: `2026-12-06T00:00:4${index}.000Z`,
        completedAt: `2026-12-06T00:00:5${index}.000Z`,
        checkpoint: {
          throughId,
          throughSeq: 2_048 + index,
          createdAt: `2026-12-06T00:00:4${index + 5}.000Z`,
          updatedAt: `2026-12-06T00:00:4${index + 6}.000Z`,
        },
      });
      expect(observer.observe(RUN_ID, "tools")).toMatchObject({ state: "unused" });
    }

    const failed = fixture();
    const throughId = "normal-failed-history";
    insertContextCompactionActivity(failed.database, {
      activityId: `${RUN_ID}:compaction:${throughId}`,
      throughId,
      throughSeq: 3_072,
      runningTitle: "正在自动压缩上下文",
      runningDetails: ["正在自动压缩上下文，可能需要几分钟。完成后将自动继续当前对话。"],
      terminalStatus: "failed",
      terminalTitle: "上下文压缩未完成",
      terminalDetail: "Primary and fallback compaction models failed.",
      startedAt: "2026-12-06T00:00:55.000Z",
      completedAt: "2026-12-06T00:00:56.000Z",
    });
    expect(failed.observer.observe(RUN_ID, "tools")).toMatchObject({ state: "unused" });
  });

  it("accepts staged compaction resumed from a non-zero checkpoint and historical checkpoints overwritten later", () => {
    const resumed = fixture();
    resumed.database
      .prepare(
        `insert into messages(id, session_id, seq, role, parts_json, created_at)
         values(?,?,?,?,?,?)`,
      )
      .run("resumed-previous", SESSION_ID, 1_024, "user", "[]", "2026-12-06T00:00:00.000Z");
    setContextCompactionCheckpoint(resumed.database, {
      throughId: "resumed-previous",
      throughSeq: 1_024,
      createdAt: "2026-12-06T00:00:00.000Z",
      updatedAt: "2026-12-06T00:00:00.000Z",
    });
    insertContextCompactionActivity(resumed.database, {
      activityId: `${RUN_ID}:compaction:resumed-next`,
      throughId: "resumed-next",
      throughSeq: 2_048,
      runningTitle: "正在自动压缩上下文",
      runningDetails: [
        "正在分段压缩较长历史，已处理至序号 1024；每段会调用模型并产生用量，可以随时停止，原始记录和已完成的检查点会保留。",
        "正在重试压缩模型（1/2）\nTemporary provider failure",
      ],
      terminalStatus: "completed",
      terminalTitle: "历史压缩阶段完成",
      terminalDetail:
        "Test Provider / Test Model\n\n已保存到历史序号 2048，正在处理后续记录；累计压缩请求 2/128。",
      startedAt: "2026-12-06T00:00:10.000Z",
      completedAt: "2026-12-06T00:00:20.000Z",
      checkpoint: {
        throughId: "resumed-next",
        throughSeq: 2_048,
        createdAt: "2026-12-06T00:00:15.000Z",
        updatedAt: "2026-12-06T00:00:16.000Z",
      },
    });
    expect(resumed.observer.observe(RUN_ID, "tools")).toMatchObject({ state: "unused" });

    const historical = fixture();
    insertContextCompactionActivity(historical.database, {
      activityId: `${RUN_ID}:compaction:historical-stage`,
      throughId: "historical-stage",
      throughSeq: 2_048,
      runningTitle: "正在自动压缩上下文",
      runningDetails: [
        "正在分段压缩较长历史，已处理至序号 0；每段会调用模型并产生用量，可以随时停止，原始记录和已完成的检查点会保留。",
      ],
      terminalStatus: "completed",
      terminalTitle: "历史压缩阶段完成",
      terminalDetail:
        "Test Provider / Test Model\n\n已保存到历史序号 2048，正在处理后续记录；累计压缩请求 1/128。",
      startedAt: "2026-12-06T00:01:00.000Z",
      completedAt: "2026-12-06T00:01:10.000Z",
      checkpoint: {
        throughId: "historical-stage",
        throughSeq: 2_048,
        createdAt: "2026-12-06T00:01:05.000Z",
        updatedAt: "2026-12-06T00:01:06.000Z",
      },
    });
    historical.database
      .prepare(
        `insert into messages(id, session_id, seq, role, parts_json, created_at)
         values(?,?,?,?,?,?)`,
      )
      .run("later-compaction", SESSION_ID, 4_096, "user", "[]", "2026-12-06T00:02:00.000Z");
    setContextCompactionCheckpoint(historical.database, {
      throughId: "later-compaction",
      throughSeq: 4_096,
      createdAt: "2026-12-06T00:02:05.000Z",
      updatedAt: "2026-12-06T00:02:06.000Z",
    });
    expect(historical.observer.observe(RUN_ID, "tools")).toMatchObject({ state: "unused" });

    const sameAnchor = fixture();
    insertContextCompactionActivity(sameAnchor.database, {
      activityId: `${RUN_ID}:compaction:same-anchor-stage`,
      throughId: "same-anchor-stage",
      throughSeq: 2_048,
      runningTitle: "正在自动压缩上下文",
      runningDetails: [
        "正在分段压缩较长历史，已处理至序号 0；每段会调用模型并产生用量，可以随时停止，原始记录和已完成的检查点会保留。",
      ],
      terminalStatus: "completed",
      terminalTitle: "历史压缩阶段完成",
      terminalDetail:
        "Test Provider / Test Model\n\n已保存到历史序号 2048，正在处理后续记录；累计压缩请求 1/128。",
      startedAt: "2026-12-06T00:03:00.000Z",
      completedAt: "2026-12-06T00:03:10.000Z",
      checkpoint: {
        throughId: "same-anchor-stage",
        throughSeq: 2_048,
        createdAt: "2026-12-06T00:03:05.000Z",
        updatedAt: "2026-12-06T00:03:06.000Z",
      },
    });
    setContextCompactionCheckpoint(sameAnchor.database, {
      throughId: "same-anchor-stage",
      throughSeq: 2_048,
      createdAt: "2026-12-06T00:04:05.000Z",
      updatedAt: "2026-12-06T00:04:06.000Z",
    });
    expect(sameAnchor.observer.observe(RUN_ID, "tools")).toMatchObject({ state: "unused" });
  });

  it("allows same-anchor staged rebases to complete or fail, but rejects progress beyond the anchor", () => {
    const completed = fixture();
    const completedThroughId = "same-anchor-completed";
    insertContextCompactionActivity(completed.database, {
      activityId: `${RUN_ID}:compaction:${completedThroughId}`,
      throughId: completedThroughId,
      throughSeq: 2_048,
      runningTitle: "正在自动压缩上下文",
      runningDetails: [
        "正在分段压缩较长历史，已处理至序号 2048；每段会调用模型并产生用量，可以随时停止，原始记录和已完成的检查点会保留。",
      ],
      terminalStatus: "completed",
      terminalTitle: "历史压缩阶段完成",
      terminalDetail:
        "Test Provider / Test Model\n\n已保存到历史序号 2048，正在处理后续记录；累计压缩请求 1/128。",
      startedAt: "2026-12-06T00:05:00.000Z",
      completedAt: "2026-12-06T00:05:10.000Z",
      checkpoint: {
        throughId: completedThroughId,
        throughSeq: 2_048,
        createdAt: "2026-12-06T00:05:05.000Z",
        updatedAt: "2026-12-06T00:05:06.000Z",
      },
    });
    expect(completed.observer.observe(RUN_ID, "tools")).toMatchObject({ state: "unused" });

    const failed = fixture();
    const failedThroughId = "same-anchor-failed";
    insertContextCompactionActivity(failed.database, {
      activityId: `${RUN_ID}:compaction:${failedThroughId}`,
      throughId: failedThroughId,
      throughSeq: 3_072,
      runningTitle: "正在自动压缩上下文",
      runningDetails: [
        "正在分段压缩较长历史，已处理至序号 3072；每段会调用模型并产生用量，可以随时停止，原始记录和已完成的检查点会保留。",
      ],
      terminalStatus: "failed",
      terminalTitle: "上下文压缩未完成",
      terminalDetail: "Primary and fallback compaction models failed.",
      startedAt: "2026-12-06T00:06:00.000Z",
      completedAt: "2026-12-06T00:06:10.000Z",
    });
    expect(failed.observer.observe(RUN_ID, "tools")).toMatchObject({ state: "unused" });

    for (const [index, terminalStatus] of (["completed", "failed"] as const).entries()) {
      const forward = fixture();
      const throughSeq = 4_096 + index;
      const throughId = `forward-progress-${terminalStatus}`;
      const checkpoint =
        terminalStatus === "completed"
          ? {
              throughId,
              throughSeq,
              createdAt: `2026-12-06T00:07:0${index + 5}.000Z`,
              updatedAt: `2026-12-06T00:07:0${index + 6}.000Z`,
            }
          : undefined;
      insertContextCompactionActivity(forward.database, {
        activityId: `${RUN_ID}:compaction:${throughId}`,
        throughId,
        throughSeq,
        runningTitle: "正在自动压缩上下文",
        runningDetails: [
          `正在分段压缩较长历史，已处理至序号 ${throughSeq + 1}；每段会调用模型并产生用量，可以随时停止，原始记录和已完成的检查点会保留。`,
        ],
        terminalStatus,
        terminalTitle: terminalStatus === "completed" ? "历史压缩阶段完成" : "上下文压缩未完成",
        terminalDetail:
          terminalStatus === "completed"
            ? `Test Provider / Test Model\n\n已保存到历史序号 ${throughSeq}，正在处理后续记录；累计压缩请求 1/128。`
            : "Primary and fallback compaction models failed.",
        startedAt: `2026-12-06T00:07:0${index}.000Z`,
        completedAt: `2026-12-06T00:07:1${index}.000Z`,
        ...(checkpoint ? { checkpoint } : {}),
      });
      expect(forward.observer.observe(RUN_ID, "tools")).toMatchObject({ state: "blocked" });
    }
  });

  it("fails closed for incomplete, contradictory, and malformed normal/recent compaction receipts", () => {
    const cases: Array<{ prepare: (database: DatabaseSync) => void }> = [
      {
        prepare: (database) =>
          insertContextCompactionActivity(database, {
            activityId: `${RUN_ID}:compaction:missing-checkpoint`,
            throughId: "missing-checkpoint",
            throughSeq: 2_048,
            runningTitle: "正在自动压缩上下文",
            runningDetails: ["正在自动压缩上下文，可能需要几分钟。完成后将自动继续当前对话。"],
            terminalStatus: "completed",
            terminalTitle: "上下文压缩完成",
            terminalDetail: "Test Provider / Test Model",
            startedAt: "2026-12-06T00:00:10.000Z",
            completedAt: "2026-12-06T00:00:20.000Z",
          }),
      },
      {
        prepare: (database) =>
          insertContextCompactionActivity(database, {
            activityId: `${RUN_ID}:compaction:recent`,
            throughId: "recent-missing-checkpoint",
            throughSeq: 2_048,
            runningTitle: "正在整理导入会话的最近历史",
            runningDetails: [
              "正在对导入会话的最近历史生成一次有界摘要；部分更早记录可能不会进入模型上下文，原文仍保留在本地。",
            ],
            terminalStatus: "completed",
            terminalTitle: "最近历史摘要完成",
            terminalDetail: "原始记录仍保留在本地。",
            startedAt: "2026-12-06T00:00:10.000Z",
            completedAt: "2026-12-06T00:00:20.000Z",
          }),
      },
      {
        prepare: (database) => {
          insertEvent(
            database,
            "activity",
            contextCompactionPayload({
              activityId: `${RUN_ID}:compaction:running-only`,
              status: "running",
              title: "正在自动压缩上下文",
              detail: "正在自动压缩上下文，可能需要几分钟。完成后将自动继续当前对话。",
              startedAt: "2026-12-06T00:00:10.000Z",
              completedAt: null,
              durationMs: null,
            }),
          );
        },
      },
      {
        prepare: (database) =>
          insertContextCompactionActivity(database, {
            activityId: `${RUN_ID}:compaction:contradictory-failure`,
            throughId: "contradictory-failure",
            throughSeq: 2_048,
            runningTitle: "正在自动压缩上下文",
            runningDetails: ["正在自动压缩上下文，可能需要几分钟。完成后将自动继续当前对话。"],
            terminalStatus: "failed",
            terminalTitle: "上下文压缩未完成",
            terminalDetail: "Compaction failed.",
            startedAt: "2026-12-06T00:00:10.000Z",
            completedAt: "2026-12-06T00:00:20.000Z",
            checkpoint: {
              throughId: "contradictory-failure",
              throughSeq: 2_048,
              createdAt: "2026-12-06T00:00:15.000Z",
              updatedAt: "2026-12-06T00:00:16.000Z",
            },
          }),
      },
    ];
    for (const testCase of cases) {
      const { database, observer } = fixture();
      testCase.prepare(database);
      expect(observer.observe(RUN_ID, "tools")).toMatchObject({ state: "blocked" });
    }
  });

  it("does not synthesize compaction progress over a real same-name tool activity", () => {
    const { database, observer } = fixture();
    const [stage] = insertContextCompactionProgress(database, { throughSeqs: [1024] });
    if (!stage) throw new Error("Missing compaction stage fixture.");
    insertToolExchange(database, {
      callId: `compaction:${stage.throughId}`,
      name: "context_compaction",
      outcome: { status: "success", effect: "none" },
    });

    const observation = observer.observe(RUN_ID, "tools");
    expect(observation).toMatchObject({ state: "settled" });
    if (observation.state === "settled")
      expect(observation.refs.some((ref) => ref.includes("activity:context_compaction"))).toBe(
        true,
      );
  });

  it("does not hide malformed compaction progress behind an unrelated durable tool call", () => {
    const { database, observer } = fixture();
    insertContextCompactionProgress(database, { throughSeqs: [1024], checkpoint: false });
    insertToolExchange(database, {
      callId: "unrelated-read",
      name: "read_file",
      outcome: { status: "success", effect: "none" },
    });

    expect(observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("not backed by a complete host compaction"),
    });
  });

  it("ignores only a completion decision receipt bound to its durable immutable decision", () => {
    const { database, observer } = fixture();
    insertCompletionDecision(database);
    insertEvent(database, "activity", completionDecisionActivity());

    expect(observer.observe(RUN_ID, "tools")).toMatchObject({ state: "unused" });
  });

  it("does not ignore duplicate completion decision receipts", () => {
    const { database, observer } = fixture();
    insertCompletionDecision(database);
    insertEvent(database, "activity", completionDecisionActivity());
    insertEvent(database, "activity", completionDecisionActivity());

    expect(observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("without durable call and result evidence"),
    });
  });

  it("fails closed for completion decision receipts without an exact durable binding", () => {
    const cases: Array<{
      prepare: (database: DatabaseSync) => void;
      decisionId?: string;
    }> = [
      {
        prepare: () => undefined,
      },
      {
        decisionId: "missing-decision",
        prepare: (database) => void insertCompletionDecision(database),
      },
      {
        prepare: (database) => {
          insertSession(database, "completion-other-session", "Other completion session");
          insertCompletionDecision(database, { sessionId: "completion-other-session" });
        },
      },
      {
        prepare: (database) => {
          database
            .prepare(
              `insert into runtime_runs(
                id, session_id, status, source, created_at, started_at, updated_at
              ) values(?,?,?,?,?,?,?)`,
            )
            .run("completion-other-run", SESSION_ID, "running", "chat", TIME, TIME, TIME);
          insertCompletionDecision(database, { runtimeRunId: "completion-other-run" });
        },
      },
      {
        prepare: (database) =>
          void insertCompletionDecision(database, {
            createdAt: "2026-12-06T00:00:01.000Z",
          }),
      },
    ];

    for (const testCase of cases) {
      const { database, observer } = fixture();
      testCase.prepare(database);
      insertEvent(
        database,
        "activity",
        completionDecisionActivity(
          testCase.decisionId ? { decisionId: testCase.decisionId } : undefined,
        ),
      );

      expect(observer.observe(RUN_ID, "tools")).toMatchObject({
        state: "blocked",
        blocker: expect.stringContaining("without durable call and result evidence"),
      });
    }
  });

  it("does not ignore malformed or failed completion decision receipts", () => {
    const malformedActivities = [
      completionDecisionActivity({ durationMs: null }),
      completionDecisionActivity({ completedAt: "2026-12-06T00:00:01.000Z" }),
      completionDecisionActivity({
        fileChange: {
          path: "changed.txt",
          changeType: "modified",
          additions: 1,
          deletions: 0,
        },
      }),
      completionDecisionActivity({
        detail:
          "Receipt completion-decision-observer; status=delivered; reason=ACCEPTANCE_SATISFIED; acceptance=0/0; team_members=0; unresolved_risks=0; extra=true",
      }),
      completionDecisionActivity({
        activityId: `${RUN_ID}:completion-decision-error`,
        status: "failed",
      }),
    ];

    for (const activity of malformedActivities) {
      const { database, observer } = fixture();
      insertCompletionDecision(database);
      insertEvent(database, "activity", activity);

      expect(observer.observe(RUN_ID, "tools")).toMatchObject({
        state: "blocked",
        blocker: expect.stringContaining("without durable call and result evidence"),
      });
    }
  });

  it("binds every completion delivery status to the persisted decision counts and labels", () => {
    const statuses = ["delivered", "partial", "failed", "blocked", "unknown"] as const;
    for (const deliveryStatus of statuses) {
      const { database, observer } = fixture();
      const evidenceSnapshot = {
        schemaVersion: 1,
        criteria: [
          { mandatory: true, covered: true },
          { mandatory: false, covered: false },
        ],
        teams: [{ memberId: "member-1" }],
      };
      insertCompletionDecision(database, {
        deliveryStatus,
        evidenceSnapshot,
        unresolvedRisks: [{ code: "RISK", summary: "A remaining risk" }],
      });
      insertEvent(
        database,
        "activity",
        completionDecisionActivity({
          deliveryStatus,
          detail:
            "Receipt completion-decision-observer; " +
            `status=${deliveryStatus}; reason=ACCEPTANCE_SATISFIED; acceptance=1/1; ` +
            "team_members=1; unresolved_risks=1",
        }),
      );

      expect(observer.observe(RUN_ID, "tools")).toMatchObject({ state: "unused" });
    }
  });

  it("accepts only the exact synthetic completion persistence failure receipt", () => {
    const failure = (input: {
      activityId?: string;
      title?: string;
      detail?: string;
      startedAt?: string;
      completedAt?: string;
      durationMs?: unknown;
    }) =>
      completionDecisionActivity({
        activityId: input.activityId ?? `${RUN_ID}:completion-decision-error`,
        status: "failed",
        title: input.title ?? "交付判定未能保存",
        detail:
          input.detail ?? "判定服务发生错误。运行结果不会被标记为已交付，请检查本地运行日志。",
        ...(input.startedAt !== undefined ? { startedAt: input.startedAt } : {}),
        ...(input.completedAt !== undefined ? { completedAt: input.completedAt } : {}),
        durationMs: Object.hasOwn(input, "durationMs") ? input.durationMs : 0,
      });

    const exact = fixture();
    insertEvent(exact.database, "activity", failure({}));
    expect(exact.observer.observe(RUN_ID, "tools")).toMatchObject({ state: "unused" });

    const malformed = [
      failure({ activityId: `${RUN_ID}:completion-decision` }),
      failure({ title: "交付判定失败" }),
      failure({ detail: "Completion persistence failed." }),
      failure({ completedAt: "2026-12-06T00:00:01.000Z" }),
      failure({ durationMs: null }),
    ];
    for (const activity of malformed) {
      const { database, observer } = fixture();
      insertEvent(database, "activity", activity);
      expect(observer.observe(RUN_ID, "tools")).toMatchObject({
        state: "blocked",
        blocker: expect.stringContaining("without durable call and result evidence"),
      });
    }

    const duplicate = fixture();
    insertEvent(duplicate.database, "activity", failure({}));
    insertEvent(duplicate.database, "activity", failure({}));
    expect(duplicate.observer.observe(RUN_ID, "tools")).toMatchObject({ state: "blocked" });

    const contradictoryDecision = fixture();
    insertCompletionDecision(contradictoryDecision.database);
    insertEvent(contradictoryDecision.database, "activity", failure({}));
    expect(contradictoryDecision.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
    });

    const realCallConflict = fixture();
    insertEvent(realCallConflict.database, "activity", failure({}));
    insertToolExchange(realCallConflict.database, {
      callId: "completion-decision-error",
      name: "completion_decision",
      outcome: { status: "success", effect: "none" },
    });
    expect(realCallConflict.observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("conflicts with a real tool call"),
    });
  });

  it("rejects a completion receipt whose embedded decision fields disagree with persistence", () => {
    const cases = [
      completionDecisionActivity({ deliveryStatus: "partial" }),
      completionDecisionActivity({ reasonCode: "DIFFERENT_REASON" }),
      completionDecisionActivity({
        detail:
          "Receipt completion-decision-observer; status=delivered; reason=ACCEPTANCE_SATISFIED; acceptance=1/0; team_members=0; unresolved_risks=0",
      }),
    ];
    for (const activity of cases) {
      const { database, observer } = fixture();
      insertCompletionDecision(database);
      insertEvent(database, "activity", activity);
      expect(observer.observe(RUN_ID, "tools")).toMatchObject({
        state: "blocked",
        blocker: expect.stringContaining("without durable call and result evidence"),
      });
    }
  });

  it("does not ignore a completion receipt when the short call id arrives after it", () => {
    const { database, observer } = fixture();
    insertCompletionDecision(database);
    insertEvent(database, "activity", completionDecisionActivity());
    insertToolExchange(database, {
      callId: "completion-decision",
      name: "completion_decision",
      outcome: { status: "success", effect: "none" },
    });

    expect(observer.observe(RUN_ID, "tools")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([expect.stringContaining("activity:completion_decision")]),
    });
  });

  it("ignores only a complete discarded partial-file activity sequence without a tool call", () => {
    const { database, observer } = fixture();
    const callId = "partial-write-call";
    const activityId = `${RUN_ID}:${callId}`;
    const startedAt = TIME;
    const completedAt = "2026-12-06T00:00:01.000Z";
    const receipt = (input: {
      kind: "edit" | "tool";
      title: string;
      detail: string;
      status: "running" | "failed";
      completedAt: string | null;
      fileChange: Record<string, unknown> | null;
    }) => ({
      type: "activity",
      sessionId: SESSION_ID,
      runId: RUN_ID,
      activity: {
        id: activityId,
        sessionId: SESSION_ID,
        runId: RUN_ID,
        toolName: "write_file",
        kind: input.kind,
        title: input.title,
        detail: input.detail,
        status: input.status,
        startedAt,
        completedAt: input.completedAt,
        durationMs: null,
        fileChange: input.fileChange,
      },
    });
    const preparation = receipt({
      kind: "edit",
      title: "准备编辑 unfinished.txt",
      detail: "正在接收修改内容",
      status: "running",
      completedAt: null,
      fileChange: {
        path: "unfinished.txt",
        changeType: "modified",
        additions: 0,
        deletions: 0,
      },
    });
    const discarded = receipt({
      kind: "tool",
      title: "Incomplete tool request discarded",
      detail: "Not executed; the model request did not complete.",
      status: "failed",
      completedAt,
      fileChange: null,
    });
    insertEvent(database, "activity", preparation);
    insertEvent(database, "activity", discarded);

    expect(observer.observe(RUN_ID, "tools")).toMatchObject({ state: "unused" });

    const { database: unresolvedDatabase, observer: unresolvedObserver } = fixture();
    insertAssistantMessage(unresolvedDatabase, [
      {
        type: "tool_call",
        callId,
        name: "write_file",
        arguments: '{"path":"unfinished.txt"}',
        status: "pending",
      },
    ]);
    insertEvent(unresolvedDatabase, "activity", preparation);
    insertEvent(unresolvedDatabase, "activity", discarded);
    expect(unresolvedObserver.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("0 durable results"),
    });

    const { database: malformedDatabase, observer: malformedObserver } = fixture();
    insertEvent(malformedDatabase, "activity", discarded);
    expect(malformedObserver.observe(RUN_ID, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("without durable call and result evidence"),
    });
  });

  it("does not ignore a model_retry activity outside the synthetic retry receipt shape", () => {
    const invalidShapes = [
      {
        ...{
          id: "unrelated-activity",
          title: "Automatic retry stopped",
          kind: "tool",
          fileChange: null,
        },
        status: "failed",
        completedAt: "2026-12-06T00:00:01.000Z",
        durationMs: null,
      },
      {
        ...{
          id: `${RUN_ID}:retry:0`,
          title: "Unexpected operation",
          kind: "tool",
          fileChange: null,
        },
        status: "failed",
        completedAt: "2026-12-06T00:00:01.000Z",
        durationMs: null,
      },
      {
        ...{
          id: `${RUN_ID}:retry:0`,
          title: "Automatic retry stopped",
          kind: "edit",
          fileChange: null,
        },
        status: "failed",
        completedAt: "2026-12-06T00:00:01.000Z",
        durationMs: null,
      },
      {
        ...{
          id: `${RUN_ID}:retry:0`,
          title: "Automatic retry stopped",
          kind: "tool",
          fileChange: null,
        },
        status: "completed",
        completedAt: "2026-12-06T00:00:01.000Z",
        durationMs: null,
      },
      {
        id: `${RUN_ID}:retry:0`,
        title: "Automatic retry stopped",
        kind: "tool",
        status: "failed",
        completedAt: "2026-12-06T00:00:01.000Z",
        durationMs: null,
      },
      {
        id: `${RUN_ID}:retry:0`,
        title: "Reconnecting (1/1)",
        kind: "tool",
        status: "running",
        completedAt: null,
        durationMs: null,
      },
      {
        ...{
          id: `${RUN_ID}:retry:0`,
          title: "Automatic retry stopped",
          kind: "tool",
          fileChange: { path: "changed.txt", changeType: "modified", additions: 1, deletions: 0 },
        },
        status: "failed",
        completedAt: "2026-12-06T00:00:01.000Z",
        durationMs: null,
      },
    ];

    for (const invalidShape of invalidShapes) {
      const { database, observer } = fixture();
      insertEvent(database, "activity", {
        type: "activity",
        sessionId: SESSION_ID,
        runId: RUN_ID,
        activity: {
          ...invalidShape,
          sessionId: SESSION_ID,
          runId: RUN_ID,
          toolName: "model_retry",
          detail: "Must remain subject to normal call/result verification",
          startedAt: TIME,
        },
      });

      expect(observer.observe(RUN_ID, "tools")).toMatchObject({
        state: "blocked",
        blocker: expect.stringContaining("without durable call and result evidence"),
      });
    }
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

  it("releases an uncertain process only after exact recovery and confirmed cleanup", () => {
    const recovered = fixture();
    insertToolExchange(recovered.database, {
      callId: "call-recovered",
      name: "exec_command",
      argumentsText: JSON.stringify({ command: "npm test" }),
      outcome: {
        status: "unverified",
        effect: "uncertain",
        retryable: false,
        codes: ["SIDE_EFFECT_UNCERTAIN", "CLEANUP_UNCONFIRMED"],
        validation: { status: "unverified", source: "builtin" },
        evidence: [],
      },
    });
    const recovery = insertRecoveryDecision(recovered.database, {
      affectedCallIds: ["call-recovered"],
    });

    expect(recovered.observer.observe(RUN_ID, "processes")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([
        `trajectory-recovery:${recovery.eventId}:call-recovered`,
        "process-call:call-recovered:released-by-recovery",
        "process-cleanup:run-observer:clear",
      ]),
    });

    const activeCleanup = fixture("active");
    insertToolExchange(activeCleanup.database, {
      callId: "call-recovered",
      name: "exec_command",
      argumentsText: JSON.stringify({ command: "npm test" }),
      outcome: {
        status: "unverified",
        effect: "uncertain",
        retryable: false,
        codes: ["SIDE_EFFECT_UNCERTAIN", "CLEANUP_UNCONFIRMED"],
        validation: { status: "unverified", source: "builtin" },
        evidence: [],
      },
    });
    insertRecoveryDecision(activeCleanup.database, {
      affectedCallIds: ["call-recovered"],
    });

    expect(activeCleanup.observer.observe(RUN_ID, "processes")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining("cleanup state is active"),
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
