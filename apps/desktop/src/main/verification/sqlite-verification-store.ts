import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  VerificationCommand,
  VerificationCommandStatus,
  VerificationCoverage,
  VerificationDispatchPhase,
  VerificationEvidenceLinkInput,
  VerificationExecutionReceipt,
  VerificationJob,
  VerificationReceiptStatus,
  VerificationTermination,
} from "../../shared/verification";
import { isLegalVerificationDispatchTransition } from "../../shared/verification";
import { VerificationRecordError, type VerificationRecordStore } from "./verification-records";

export interface SqliteVerificationJobContext {
  goalId: string;
  planStepId?: string | null;
  goalRevision: number;
  acceptanceContractSha256: string;
  attempt: number;
}

export type SqliteVerificationJobContextResolver = (
  job: VerificationJob,
) => SqliteVerificationJobContext;

interface CommandMetadata {
  version: 1;
  label: string;
  mandatory: boolean;
  coverage: VerificationCoverage;
  status: VerificationCommandStatus;
  resultReference: string;
}

interface JobDatabaseRow {
  id: string;
  goal_id: string;
  session_id: string;
  parent_run_id: string;
  plan_step_id: string | null;
  goal_revision: number;
  acceptance_contract_sha256: string;
  attempt: number;
  evidence_revision: string | null;
  created_at: string;
}

interface CommandDatabaseRow {
  id: string;
  job_id: string;
  session_id: string;
  parent_run_id: string;
  command: string;
  tool_call_id: string | null;
  outcome_message_id: string | null;
  dispatch_phase: string;
  output_summary: string | null;
  artifact_revision: string | null;
  created_at: string;
  updated_at: string;
  revision: number;
}

interface ReceiptDatabaseRow {
  id: string;
  command_id: string;
  tool_call_id: string | null;
  outcome_message_id: string | null;
  status: string;
  exit_status: string;
  exit_code: number | null;
  artifact_revision: string | null;
  created_at: string;
  receipt_json: string;
}

interface GoalRunRow {
  goal_session_id: string;
  run_session_id: string;
}

interface EvidenceSourceRow {
  id: string;
  command_id: string;
  status: string;
  exit_status: string;
  exit_code: number | null;
  tool_call_id: string;
  outcome_message_id: string;
  dispatch_phase: string;
  command_tool_call_id: string;
  command_artifact_revision: string;
  receipt_artifact_revision: string;
  job_id: string;
  goal_id: string;
  parent_run_id: string;
  goal_revision: number;
  acceptance_contract_sha256: string;
  evidence_revision: string;
  session_id: string;
}

interface ContractDatabaseRow {
  contract_json: string;
  contract_sha256: string;
}

interface ToolResultMessageRow {
  role: string;
  session_id: string;
  parts_json: string;
}

interface ExistingEvidenceRow {
  id: string;
  criterion_revision: number;
  goal_revision: number;
  acceptance_contract_sha256: string;
  artifact_revision: string;
  verdict: string;
  summary: string;
}

interface CountRow {
  count: number;
}

interface ChangesResult {
  changes: number | bigint;
}

const COMMAND_STATUSES = new Set<VerificationCommandStatus>([
  "queued",
  "running",
  "passed",
  "failed",
  "cancelled",
  "blocked",
  "unknown",
]);

const COVERAGES = new Set<VerificationCoverage>(["covered", "not-covered", "unsupported"]);

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function commandMetadata(command: VerificationCommand): string {
  const metadata: CommandMetadata = {
    version: 1,
    label: command.label,
    mandatory: command.mandatory,
    coverage: command.coverage,
    status: command.status,
    resultReference: command.resultReference,
  };
  return JSON.stringify(metadata);
}

function parseCommandMetadata(value: string | null): CommandMetadata {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value ?? "");
  } catch {
    throw new VerificationRecordError(
      "VERIFICATION_STORE_INVALID",
      "Stored verification command metadata is not valid JSON.",
    );
  }
  const source = record(parsed);
  if (
    source?.version !== 1 ||
    typeof source.label !== "string" ||
    typeof source.mandatory !== "boolean" ||
    typeof source.coverage !== "string" ||
    !COVERAGES.has(source.coverage as VerificationCoverage) ||
    typeof source.status !== "string" ||
    !COMMAND_STATUSES.has(source.status as VerificationCommandStatus) ||
    typeof source.resultReference !== "string"
  )
    throw new VerificationRecordError(
      "VERIFICATION_STORE_INVALID",
      "Stored verification command metadata is incomplete.",
    );
  return {
    version: 1,
    label: source.label,
    mandatory: source.mandatory,
    coverage: source.coverage as VerificationCoverage,
    status: source.status as VerificationCommandStatus,
    resultReference: source.resultReference,
  };
}

function schemaStatus(status: VerificationReceiptStatus): string {
  return status === "cancelled" ? "unknown" : status;
}

function exitColumns(termination: VerificationTermination): {
  exitStatus: "exited" | "signalled" | "timed_out" | "cancelled" | "unknown";
  exitCode: number | null;
  signal: string | null;
} {
  switch (termination.kind) {
    case "exit":
      return { exitStatus: "exited", exitCode: termination.exitCode, signal: null };
    case "signal":
      return { exitStatus: "signalled", exitCode: null, signal: termination.signal };
    case "timeout":
      return { exitStatus: "timed_out", exitCode: null, signal: null };
    case "cancelled":
      return { exitStatus: "cancelled", exitCode: null, signal: null };
    case "unknown":
      return { exitStatus: "unknown", exitCode: null, signal: null };
  }
}

function normalizeSqliteFailure(error: unknown, fallbackCode: string): never {
  const message = error instanceof Error ? error.message : String(error);
  if (/unique constraint failed: verification_receipts\.id/i.test(message))
    throw new VerificationRecordError(
      "VERIFICATION_RECEIPT_ID_EXISTS",
      "Verification receipt identity already exists.",
    );
  if (/unique constraint failed: verification_receipts\.command_id/i.test(message))
    throw new VerificationRecordError(
      "VERIFICATION_RECEIPT_EXISTS",
      "Verification command already has a terminal receipt.",
    );
  if (/unique constraint failed: verification_commands\.dispatch_attempt_id/i.test(message))
    throw new VerificationRecordError(
      "VERIFICATION_DISPATCH_ID_EXISTS",
      "Verification dispatch identity already exists.",
    );
  if (/unique constraint failed: verification_commands\.idempotency_key/i.test(message))
    throw new VerificationRecordError(
      "VERIFICATION_IDEMPOTENCY_KEY_EXISTS",
      "Verification command idempotency key already exists.",
    );
  if (/unique constraint failed: verification_jobs\.idempotency_key/i.test(message))
    throw new VerificationRecordError(
      "VERIFICATION_JOB_ATTEMPT_EXISTS",
      "Verification job already exists for this Goal run and attempt.",
    );
  throw new VerificationRecordError(fallbackCode, message);
}

function terminationIdentity(value: unknown): string | null {
  const termination = record(value);
  if (!termination) return null;
  switch (termination.kind) {
    case "exit":
      return Number.isSafeInteger(termination.exitCode) && Number(termination.exitCode) >= 0
        ? `exit:${termination.exitCode}`
        : null;
    case "signal":
      return typeof termination.signal === "string" && termination.signal
        ? `signal:${termination.signal}`
        : null;
    case "timeout":
      return Number.isSafeInteger(termination.timeoutMs) && Number(termination.timeoutMs) > 0
        ? `timeout:${termination.timeoutMs}`
        : null;
    case "cancelled":
    case "unknown":
      return typeof termination.reason === "string" && termination.reason
        ? `${termination.kind}:${termination.reason}`
        : null;
    default:
      return null;
  }
}

function persistedResultMatchesReceipt(
  resultPart: unknown,
  receipt: VerificationExecutionReceipt,
): boolean {
  const part = record(resultPart);
  const outcome = record(part?.outcome);
  if (!part || typeof part.isError !== "boolean" || !outcome) return false;
  const status = outcome.status;
  const validation = record(outcome.validation);
  const effect = outcome.effect;

  if (receipt.status === "blocked")
    return (
      part.isError === true &&
      ["failed", "denied", "cancelled", "unverified"].includes(String(status))
    );

  const receiptTermination = terminationIdentity(receipt.termination);
  if (!receiptTermination) return false;
  const evidence = Array.isArray(outcome.evidence) ? outcome.evidence : [];
  const terminations = [
    terminationIdentity(outcome.commandTermination),
    ...evidence.map((entry) => {
      const item = record(entry);
      return item?.kind === "process-termination"
        ? terminationIdentity(item.commandTermination)
        : null;
    }),
  ].filter((value): value is string => value !== null);
  if (terminations.length === 0 || terminations.some((value) => value !== receiptTermination))
    return false;

  switch (receipt.status) {
    case "passed":
      return (
        part.isError === false &&
        status === "success" &&
        validation?.status === "validated" &&
        effect !== "uncertain"
      );
    case "failed":
      return (
        part.isError === true &&
        ["failed", "denied", "cancelled", "unverified"].includes(String(status))
      );
    case "cancelled":
      return part.isError === true && status === "cancelled";
    case "unknown":
      return ["success", "partial", "failed", "denied", "cancelled", "unverified"].includes(
        String(status),
      );
  }
  return false;
}

export class SqliteVerificationRecordStore implements VerificationRecordStore {
  private transactionDepth = 0;
  private savepointSequence = 0;

  constructor(
    private readonly database: DatabaseSync,
    private readonly resolveJobContext: SqliteVerificationJobContextResolver,
  ) {
    const version = (
      database.prepare("pragma user_version").get() as { user_version?: number } | undefined
    )?.user_version;
    if (!version || version < 13)
      throw new VerificationRecordError(
        "VERIFICATION_SCHEMA_UNAVAILABLE",
        "Verification persistence requires database schema 13 or newer.",
      );
  }

  transaction<T>(operation: () => T): T {
    if (this.transactionDepth > 0) return operation();
    const savepoint = this.database.isTransaction
      ? `mh_verification_${++this.savepointSequence}`
      : null;
    this.database.exec(savepoint ? `savepoint ${savepoint}` : "begin immediate");
    this.transactionDepth++;
    try {
      const result = operation();
      this.database.exec(savepoint ? `release ${savepoint}` : "commit");
      return result;
    } catch (error) {
      try {
        this.database.exec(
          savepoint ? `rollback to ${savepoint}; release ${savepoint}` : "rollback",
        );
      } catch {
        // Preserve the original operation failure.
      }
      throw error;
    } finally {
      this.transactionDepth--;
    }
  }

  insertJob(job: VerificationJob): void {
    const context = this.resolveJobContext(job);
    if (
      !context.goalId ||
      !Number.isInteger(context.goalRevision) ||
      context.goalRevision <= 0 ||
      !context.acceptanceContractSha256 ||
      !Number.isInteger(context.attempt) ||
      context.attempt <= 0
    )
      throw new VerificationRecordError(
        "VERIFICATION_INVALID_SCHEMA_CONTEXT",
        "Verification job schema context is incomplete.",
      );

    const goalRun = this.database
      .prepare(
        `select goals.session_id as goal_session_id, runtime_runs.session_id as run_session_id,
                goal_run_links.goal_id, goal_run_links.goal_revision,
                goal_run_links.acceptance_contract_sha256
         from goal_run_links
         join goals on goals.id = goal_run_links.goal_id
         join runtime_runs on runtime_runs.id = goal_run_links.runtime_run_id
         where runtime_runs.id = ?`,
      )
      .get(job.runId) as
      | (GoalRunRow & {
          goal_id: string;
          goal_revision: number;
          acceptance_contract_sha256: string;
        })
      | undefined;
    if (!goalRun)
      throw new VerificationRecordError(
        "VERIFICATION_SCHEMA_LINK_NOT_FOUND",
        "Verification goal or runtime run was not found.",
      );
    if (
      goalRun.goal_session_id !== job.sessionId ||
      goalRun.run_session_id !== job.sessionId ||
      goalRun.goal_id !== job.goalId ||
      Number(goalRun.goal_revision) !== job.goalRevision ||
      goalRun.acceptance_contract_sha256 !== job.acceptanceContractSha256 ||
      context.goalId !== job.goalId ||
      context.goalRevision !== job.goalRevision ||
      context.acceptanceContractSha256 !== job.acceptanceContractSha256 ||
      (context.planStepId ?? null) !== job.planStepId ||
      context.attempt !== job.attempt
    )
      throw new VerificationRecordError(
        "VERIFICATION_SESSION_MISMATCH",
        "Verification job does not match its immutable Goal, run, contract or attempt binding.",
      );

    try {
      this.database
        .prepare(
          `insert into verification_jobs (
             id, goal_id, parent_run_id, plan_step_id, goal_revision,
             acceptance_contract_sha256, attempt, idempotency_key, status,
             claim_owner, claim_version, lease_until, heartbeat_at,
             readiness_reason, evidence_revision, created_at, updated_at
           ) values (?, ?, ?, ?, ?, ?, ?, ?, 'queued', null, 0, null, null, null, ?, ?, ?)`,
        )
        .run(
          job.id,
          job.goalId,
          job.runId,
          job.planStepId,
          job.goalRevision,
          job.acceptanceContractSha256,
          job.attempt,
          verificationJobAttemptKey(job),
          job.artifactRevision,
          job.createdAt,
          job.createdAt,
        );
    } catch (error) {
      normalizeSqliteFailure(error, "VERIFICATION_JOB_INSERT_FAILED");
    }
  }

  getJob(id: string): VerificationJob | null {
    const row = this.database
      .prepare(
        `select jobs.id, jobs.goal_id, goals.session_id, jobs.parent_run_id,
                jobs.plan_step_id, jobs.goal_revision, jobs.acceptance_contract_sha256,
                jobs.attempt, jobs.evidence_revision, jobs.created_at
         from verification_jobs jobs
         join goals on goals.id = jobs.goal_id
         where jobs.id = ?`,
      )
      .get(id) as JobDatabaseRow | undefined;
    if (!row) return null;
    if (!row.evidence_revision)
      throw new VerificationRecordError(
        "VERIFICATION_STORE_INVALID",
        "Stored verification job has no evidence revision.",
      );
    return {
      id: row.id,
      goalId: row.goal_id,
      sessionId: row.session_id,
      runId: row.parent_run_id,
      planStepId: row.plan_step_id,
      goalRevision: Number(row.goal_revision),
      acceptanceContractSha256: row.acceptance_contract_sha256,
      attempt: Number(row.attempt),
      artifactRevision: row.evidence_revision,
      createdAt: row.created_at,
    };
  }

  insertCommand(command: VerificationCommand): void {
    if (!this.getJob(command.jobId))
      throw new VerificationRecordError(
        "VERIFICATION_JOB_NOT_FOUND",
        "Verification job was not found.",
      );
    const duplicate = this.database
      .prepare("select id from verification_commands where tool_call_id = ? limit 1")
      .get(command.toolCallId) as { id: string } | undefined;
    if (duplicate)
      throw new VerificationRecordError(
        "VERIFICATION_TOOL_CALL_EXISTS",
        "The tool call is already bound to a verification command.",
      );
    const ordinal = (
      this.database
        .prepare("select count(*) as count from verification_commands where job_id = ?")
        .get(command.jobId) as unknown as CountRow
    ).count;
    try {
      this.database
        .prepare(
          `insert into verification_commands (
             id, job_id, ordinal, command, dispatch_attempt_id, tool_call_id,
             outcome_message_id, dispatch_phase, exit_status, exit_code, signal,
             output_summary, artifact_revision, idempotency_key, revision,
             created_at, updated_at
           ) values (?, ?, ?, ?, ?, ?, ?, ?, null, null, null, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          command.id,
          command.jobId,
          ordinal,
          command.command,
          `verification-attempt:${command.id}`,
          command.toolCallId,
          command.resultReference,
          command.dispatchPhase,
          commandMetadata(command),
          command.artifactRevision,
          `verification-command:${command.id}`,
          command.revision,
          command.createdAt,
          command.updatedAt,
        );
      this.refreshJobStatus(command.jobId, command.updatedAt);
    } catch (error) {
      normalizeSqliteFailure(error, "VERIFICATION_COMMAND_INSERT_FAILED");
    }
  }

  getCommand(id: string): VerificationCommand | null {
    const row = this.database
      .prepare(
        `select commands.id, commands.job_id, goals.session_id,
                jobs.parent_run_id, commands.command, commands.tool_call_id,
                commands.outcome_message_id, commands.dispatch_phase,
                commands.output_summary, commands.artifact_revision,
                commands.created_at, commands.updated_at, commands.revision
         from verification_commands commands
         join verification_jobs jobs on jobs.id = commands.job_id
         join goals on goals.id = jobs.goal_id
         where commands.id = ?`,
      )
      .get(id) as CommandDatabaseRow | undefined;
    return row ? this.commandFromRow(row) : null;
  }

  saveCommand(command: VerificationCommand, expectedRevision: number): void {
    const existing = this.getCommand(command.id);
    if (!existing)
      throw new VerificationRecordError(
        "VERIFICATION_COMMAND_NOT_FOUND",
        "Verification command was not found.",
      );
    if (existing.revision !== expectedRevision)
      throw new VerificationRecordError(
        "VERIFICATION_RECORD_CONFLICT",
        "Verification command revision changed.",
      );
    if (
      existing.jobId !== command.jobId ||
      existing.sessionId !== command.sessionId ||
      existing.runId !== command.runId ||
      existing.command !== command.command ||
      existing.toolCallId !== command.toolCallId ||
      existing.resultReference !== command.resultReference ||
      existing.artifactRevision !== command.artifactRevision ||
      existing.coverage !== command.coverage ||
      existing.mandatory !== command.mandatory ||
      existing.label !== command.label
    )
      throw new VerificationRecordError(
        "VERIFICATION_IMMUTABLE_FIELD_CHANGED",
        "Verification command immutable fields cannot change.",
      );
    if (!isLegalVerificationDispatchTransition(existing.dispatchPhase, command.dispatchPhase))
      throw new VerificationRecordError(
        "VERIFICATION_INVALID_TRANSITION",
        `Cannot move a verification command from ${existing.dispatchPhase} to ${command.dispatchPhase}.`,
      );
    if (command.revision !== expectedRevision + 1)
      throw new VerificationRecordError(
        "VERIFICATION_INVALID_REVISION",
        "Verification command revisions must advance exactly once.",
      );
    try {
      const result = this.database
        .prepare(
          `update verification_commands
           set dispatch_phase = ?, output_summary = ?, updated_at = ?, revision = ?
           where id = ? and revision = ?`,
        )
        .run(
          command.dispatchPhase,
          commandMetadata(command),
          command.updatedAt,
          command.revision,
          command.id,
          expectedRevision,
        ) as ChangesResult;
      if (Number(result.changes) !== 1)
        throw new VerificationRecordError(
          "VERIFICATION_RECORD_CONFLICT",
          "Verification command revision changed.",
        );
      this.refreshJobStatus(command.jobId, command.updatedAt);
    } catch (error) {
      if (error instanceof VerificationRecordError) throw error;
      normalizeSqliteFailure(error, "VERIFICATION_COMMAND_UPDATE_FAILED");
    }
  }

  insertReceipt(receipt: VerificationExecutionReceipt): void {
    const command = this.getCommand(receipt.commandId);
    if (!command)
      throw new VerificationRecordError(
        "VERIFICATION_COMMAND_NOT_FOUND",
        "Verification command was not found.",
      );
    if (
      command.toolCallId !== receipt.toolCallId ||
      command.resultReference !== receipt.resultReference ||
      command.artifactRevision !== receipt.artifactRevision ||
      command.coverage !== receipt.coverage ||
      command.status !== receipt.status ||
      command.dispatchPhase !== receipt.dispatchPhase
    )
      throw new VerificationRecordError(
        "VERIFICATION_IMMUTABLE_FIELD_CHANGED",
        "Verification receipt does not match its command contract.",
      );
    if (
      receipt.status === "passed" &&
      (command.coverage !== "covered" ||
        receipt.termination.kind !== "exit" ||
        receipt.termination.exitCode !== 0)
    )
      throw new VerificationRecordError(
        "VERIFICATION_UNCOVERED_CANNOT_PASS",
        "Only a covered zero-exit command can produce passed evidence.",
      );

    const existingById = this.database
      .prepare("select id from verification_receipts where id = ?")
      .get(receipt.id) as { id: string } | undefined;
    if (existingById)
      throw new VerificationRecordError(
        "VERIFICATION_RECEIPT_ID_EXISTS",
        "Verification receipt identity already exists.",
      );
    const existingForCommand = this.database
      .prepare("select id from verification_receipts where command_id = ?")
      .get(receipt.commandId) as { id: string } | undefined;
    if (existingForCommand)
      throw new VerificationRecordError(
        "VERIFICATION_RECEIPT_EXISTS",
        "Verification command already has a terminal receipt.",
      );

    const exit = exitColumns(receipt.termination);
    try {
      this.database
        .prepare(
          `insert into verification_receipts (
             id, job_id, command_id, dispatch_attempt_id, tool_call_id,
             outcome_message_id, status, exit_status, exit_code,
             output_summary, artifact_revision, created_at
           ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          receipt.id,
          command.jobId,
          receipt.commandId,
          `verification-attempt:${command.id}`,
          receipt.toolCallId,
          receipt.resultReference,
          schemaStatus(receipt.status),
          exit.exitStatus,
          exit.exitCode,
          JSON.stringify(receipt),
          receipt.artifactRevision,
          receipt.observedAt,
        );
      this.database
        .prepare(
          `update verification_commands
           set exit_status = ?, exit_code = ?, signal = ?, updated_at = ?
           where id = ? and revision = ?`,
        )
        .run(
          exit.exitStatus,
          exit.exitCode,
          exit.signal,
          receipt.observedAt,
          command.id,
          command.revision,
        );
      this.refreshJobStatus(command.jobId, receipt.observedAt);
    } catch (error) {
      if (error instanceof VerificationRecordError) throw error;
      normalizeSqliteFailure(error, "VERIFICATION_RECEIPT_INSERT_FAILED");
    }
  }

  getReceipt(commandId: string): VerificationExecutionReceipt | null {
    const row = this.database
      .prepare(
        `select id, command_id, tool_call_id, outcome_message_id, status,
                exit_status, exit_code, artifact_revision, created_at,
                output_summary as receipt_json
         from verification_receipts
         where command_id = ?`,
      )
      .get(commandId) as ReceiptDatabaseRow | undefined;
    if (!row) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.receipt_json);
    } catch {
      throw new VerificationRecordError(
        "VERIFICATION_STORE_INVALID",
        "Stored verification receipt is not valid JSON.",
      );
    }
    const candidate = record(parsed);
    const termination = record(candidate?.termination);
    if (
      !candidate ||
      !termination ||
      !["passed", "failed", "cancelled", "blocked", "unknown"].includes(String(candidate.status)) ||
      !["exit", "signal", "timeout", "cancelled", "unknown"].includes(String(termination.kind))
    )
      throw new VerificationRecordError(
        "VERIFICATION_STORE_INVALID",
        "Stored verification receipt has an invalid terminal state.",
      );
    const receipt = parsed as VerificationExecutionReceipt;
    const expectedExit = exitColumns(receipt.termination);
    if (
      !receipt ||
      receipt.id !== row.id ||
      receipt.commandId !== commandId ||
      receipt.commandId !== row.command_id ||
      typeof receipt.id !== "string" ||
      typeof receipt.toolCallId !== "string" ||
      typeof receipt.resultReference !== "string" ||
      typeof receipt.artifactRevision !== "string" ||
      receipt.toolCallId !== row.tool_call_id ||
      receipt.resultReference !== row.outcome_message_id ||
      receipt.artifactRevision !== row.artifact_revision ||
      schemaStatus(receipt.status) !== row.status ||
      receipt.observedAt !== row.created_at ||
      expectedExit.exitStatus !== row.exit_status ||
      expectedExit.exitCode !== row.exit_code
    )
      throw new VerificationRecordError(
        "VERIFICATION_STORE_INVALID",
        "Stored verification receipt is incomplete.",
      );
    return structuredClone(receipt);
  }

  linkEvidence(input: VerificationEvidenceLinkInput): void {
    const source = this.database
      .prepare(
        `select receipts.id, receipts.command_id, receipts.status,
                receipts.exit_status, receipts.exit_code,
                receipts.tool_call_id, receipts.outcome_message_id,
                receipts.artifact_revision as receipt_artifact_revision,
                commands.dispatch_phase, commands.tool_call_id as command_tool_call_id,
                commands.artifact_revision as command_artifact_revision,
                jobs.id as job_id, jobs.goal_id, jobs.parent_run_id,
                jobs.goal_revision, jobs.acceptance_contract_sha256, jobs.evidence_revision,
                runs.session_id
         from verification_receipts receipts
         join verification_commands commands on commands.id = receipts.command_id
         join verification_jobs jobs on jobs.id = receipts.job_id
         join runtime_runs runs on runs.id = jobs.parent_run_id
         join goal_run_links links
           on links.runtime_run_id = jobs.parent_run_id
          and links.goal_id = jobs.goal_id
          and links.goal_revision = jobs.goal_revision
          and links.acceptance_contract_sha256 = jobs.acceptance_contract_sha256
         where receipts.id = ? and jobs.id = ?`,
      )
      .get(input.receiptId, input.jobId) as EvidenceSourceRow | undefined;
    if (!source)
      throw new VerificationRecordError(
        "VERIFICATION_EVIDENCE_SOURCE_MISSING",
        "Evidence receipt is not bound to the requested job and runtime run.",
      );
    const status = String(source.status);
    if (
      source.dispatch_phase !==
        (status === "blocked" || status === "unknown" ? "unknown" : "settled") ||
      source.tool_call_id !== source.command_tool_call_id ||
      source.command_artifact_revision !== source.evidence_revision ||
      source.receipt_artifact_revision !== source.evidence_revision
    )
      throw new VerificationRecordError(
        "VERIFICATION_EVIDENCE_MISMATCH",
        "Evidence dispatch, tool call or artifact revision does not match its receipt.",
      );
    const persistedReceipt = this.getReceipt(source.command_id);
    if (
      !persistedReceipt ||
      persistedReceipt.id !== source.id ||
      persistedReceipt.status !== status ||
      persistedReceipt.artifactRevision !== source.receipt_artifact_revision
    )
      throw new VerificationRecordError(
        "VERIFICATION_EVIDENCE_RECEIPT_MISMATCH",
        "The persisted verification receipt JSON does not match its indexed fields.",
      );
    const expectedVerdict =
      status === "passed"
        ? "passed"
        : status === "failed"
          ? "failed"
          : persistedReceipt.coverage === "not-covered"
            ? "not_covered"
            : persistedReceipt.coverage === "unsupported"
              ? "blocked"
              : "unknown";
    if (expectedVerdict !== input.verdict)
      throw new VerificationRecordError(
        "VERIFICATION_EVIDENCE_MISMATCH",
        "Evidence verdict does not match its receipt status and coverage.",
      );

    const contractRow = this.database
      .prepare(
        `select contract_json, contract_sha256 from acceptance_contracts
         where goal_id = ? and goal_revision = ?`,
      )
      .get(source.goal_id, source.goal_revision) as ContractDatabaseRow | undefined;
    if (!contractRow || contractRow.contract_sha256 !== source.acceptance_contract_sha256)
      throw new VerificationRecordError(
        "VERIFICATION_EVIDENCE_CONTRACT_MISMATCH",
        "The immutable acceptance contract for this run is missing or mismatched.",
      );
    let contract: unknown;
    try {
      contract = JSON.parse(contractRow.contract_json);
    } catch {
      throw new VerificationRecordError(
        "VERIFICATION_EVIDENCE_CONTRACT_INVALID",
        "The immutable acceptance contract is not valid JSON.",
      );
    }
    const criteria = record(contract)?.acceptanceCriteria;
    const criterion = Array.isArray(criteria)
      ? criteria.find(
          (entry) =>
            record(entry)?.id === input.criterionId &&
            Number(record(entry)?.revision) === input.criterionRevision,
        )
      : undefined;
    if (!criterion)
      throw new VerificationRecordError(
        "VERIFICATION_EVIDENCE_CRITERION_MISMATCH",
        "Evidence criterion is not present in this run's immutable acceptance contract.",
      );

    const result = this.database
      .prepare("select role, session_id, parts_json from messages where id = ?")
      .get(source.outcome_message_id) as ToolResultMessageRow | undefined;
    let parts: unknown;
    try {
      parts = JSON.parse(result?.parts_json ?? "");
    } catch {
      parts = null;
    }
    const resultPart = Array.isArray(parts)
      ? parts.find(
          (entry) =>
            record(entry)?.type === "tool_result" && record(entry)?.callId === source.tool_call_id,
        )
      : undefined;
    if (result?.role !== "tool" || result.session_id !== source.session_id || !resultPart)
      throw new VerificationRecordError(
        "VERIFICATION_EVIDENCE_RESULT_MISSING",
        "The referenced persisted tool result message is missing or does not match its call.",
      );
    if (!persistedResultMatchesReceipt(resultPart, persistedReceipt))
      throw new VerificationRecordError(
        "VERIFICATION_EVIDENCE_RESULT_MISMATCH",
        "The persisted tool result outcome or termination does not match the verification receipt.",
      );

    const existing = this.database
      .prepare(
        `select id, criterion_revision, goal_revision, acceptance_contract_sha256,
                artifact_revision, verdict, summary
         from evidence_links
         where goal_id = ? and criterion_id = ? and runtime_run_id = ?
           and source_kind = 'verification_receipt' and source_ref = ?`,
      )
      .get(source.goal_id, input.criterionId, source.parent_run_id, input.receiptId) as
      | ExistingEvidenceRow
      | undefined;
    if (existing) {
      if (
        Number(existing.criterion_revision) === input.criterionRevision &&
        Number(existing.goal_revision) === Number(source.goal_revision) &&
        existing.acceptance_contract_sha256 === source.acceptance_contract_sha256 &&
        existing.artifact_revision === source.evidence_revision &&
        existing.verdict === input.verdict &&
        existing.summary === input.summary
      )
        return;
      throw new VerificationRecordError(
        "VERIFICATION_EVIDENCE_CONFLICT",
        "An existing evidence link for this run and receipt has conflicting content.",
      );
    }
    this.database
      .prepare(
        `insert into evidence_links (
           id, goal_id, criterion_id, criterion_revision, runtime_run_id,
           goal_revision, acceptance_contract_sha256, source_kind, source_ref,
           artifact_revision, verdict, summary, created_at
         ) values (?, ?, ?, ?, ?, ?, ?, 'verification_receipt', ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        source.goal_id,
        input.criterionId,
        input.criterionRevision,
        source.parent_run_id,
        source.goal_revision,
        source.acceptance_contract_sha256,
        input.receiptId,
        source.evidence_revision,
        input.verdict,
        input.summary.slice(0, 32_768),
        new Date().toISOString(),
      );
  }

  listCommands(jobId: string): VerificationCommand[] {
    const rows = this.database
      .prepare(
        `select commands.id, commands.job_id, goals.session_id,
                jobs.parent_run_id, commands.command, commands.tool_call_id,
                commands.outcome_message_id, commands.dispatch_phase,
                commands.output_summary, commands.artifact_revision,
                commands.created_at, commands.updated_at, commands.revision
         from verification_commands commands
         join verification_jobs jobs on jobs.id = commands.job_id
         join goals on goals.id = jobs.goal_id
         where commands.job_id = ?
         order by commands.ordinal asc, commands.id asc`,
      )
      .all(jobId) as unknown as CommandDatabaseRow[];
    return rows.map((row) => this.commandFromRow(row));
  }

  private commandFromRow(row: CommandDatabaseRow): VerificationCommand {
    const metadata = parseCommandMetadata(row.output_summary);
    if (
      !row.tool_call_id ||
      !row.outcome_message_id ||
      !row.artifact_revision ||
      metadata.resultReference !== row.outcome_message_id
    )
      throw new VerificationRecordError(
        "VERIFICATION_STORE_INVALID",
        "Stored verification command has incomplete identity fields.",
      );
    return {
      id: row.id,
      jobId: row.job_id,
      sessionId: row.session_id,
      runId: row.parent_run_id,
      label: metadata.label,
      command: row.command,
      mandatory: metadata.mandatory,
      coverage: metadata.coverage,
      toolCallId: row.tool_call_id,
      resultReference: metadata.resultReference,
      dispatchPhase: row.dispatch_phase as VerificationDispatchPhase,
      status: metadata.status,
      artifactRevision: row.artifact_revision,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      revision: row.revision,
    };
  }

  private refreshJobStatus(jobId: string, updatedAt: string): void {
    const commands = this.listCommands(jobId);
    const statuses = commands.map((command) => command.status);
    let status: string;
    if (statuses.length === 0) status = "queued";
    else if (statuses.some((entry) => entry === "running" || entry === "queued"))
      status = "running";
    else if (statuses.some((entry) => entry === "failed")) status = "failed";
    else if (statuses.some((entry) => entry === "blocked")) status = "blocked";
    else if (statuses.some((entry) => entry === "unknown")) status = "unknown";
    else if (statuses.some((entry) => entry === "cancelled")) status = "cancelled";
    else status = "passed";
    this.database
      .prepare("update verification_jobs set status = ?, updated_at = ? where id = ?")
      .run(status, updatedAt, jobId);
  }
}

function verificationJobAttemptKey(job: VerificationJob): string {
  const binding = createHash("sha256")
    .update(JSON.stringify([job.goalId, job.runId, job.attempt]), "utf8")
    .digest("hex");
  return `verification-job:${binding}`;
}
