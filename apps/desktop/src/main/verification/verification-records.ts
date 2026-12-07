import { randomUUID } from "node:crypto";
import type {
  ToolEffectState,
  ToolOutcomeStatus,
  ToolOutputValidationStatus,
} from "../../shared/tool-outcome";
import {
  isLegalVerificationDispatchTransition,
  type VerificationCommand,
  type VerificationCoverage,
  type VerificationDispatchPhase,
  type VerificationEvidenceLinkInput,
  type VerificationExecutionReceipt,
  type VerificationJob,
  type VerificationOutputEvidence,
  type VerificationReceiptStatus,
  type VerificationTermination,
  verificationStatusForDispatchPhase,
} from "../../shared/verification";

const MAX_IDENTIFIER_CHARS = 240;
const MAX_LABEL_CHARS = 256;
const MAX_COMMAND_CHARS = 32_768;
const MAX_REFERENCE_CHARS = 1_024;
const MAX_ARTIFACT_REVISION_CHARS = 512;
const MAX_OUTPUT_SUMMARY_CHARS = 32_768;
const MAX_REASON_CHARS = 4_096;
const MAX_SIGNAL_CHARS = 64;
const SHA_256_PATTERN = /^[a-f0-9]{64}$/i;

export class VerificationRecordError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "VerificationRecordError";
  }
}

export interface VerificationRecordStore {
  transaction<T>(operation: () => T): T;
  insertJob(job: VerificationJob): void;
  getJob(id: string): VerificationJob | null;
  insertCommand(command: VerificationCommand): void;
  getCommand(id: string): VerificationCommand | null;
  saveCommand(command: VerificationCommand, expectedRevision: number): void;
  insertReceipt(receipt: VerificationExecutionReceipt): void;
  getReceipt(commandId: string): VerificationExecutionReceipt | null;
  listCommands(jobId: string): VerificationCommand[];
  linkEvidence(input: VerificationEvidenceLinkInput): void;
}

export interface CreateVerificationJobInput {
  goalId: string;
  sessionId: string;
  runId: string;
  planStepId?: string | null;
  goalRevision: number;
  acceptanceContractSha256: string;
  attempt: number;
  artifactRevision: string;
}

export interface CreateVerificationCommandInput {
  jobId: string;
  label: string;
  command: string;
  mandatory: boolean;
  coverage: VerificationCoverage;
  toolCallId: string;
  resultReference: string;
}

export interface FinalizeVerificationCommandInput {
  expectedRevision: number;
  receipt: {
    id: string;
    status: VerificationReceiptStatus;
    termination: VerificationTermination;
    output: VerificationOutputEvidence;
    observedAt: string;
  };
}

export interface BeginVerificationCommandInput extends CreateVerificationCommandInput {}

export interface SettleVerificationCommandInput {
  commandId: string;
  expectedRevision: number;
  receiptId: string;
  observedAt: string;
  termination?: VerificationTermination;
  output: VerificationOutputEvidence;
  workspaceStable: boolean;
  result: {
    toolCallId: string;
    resultReference: string;
    artifactRevision: string;
    isError: boolean;
    running: boolean;
    cleanupUnconfirmed: boolean;
    commandExecutionSettled: boolean;
    status: ToolOutcomeStatus | null;
    effect: ToolEffectState | null;
    validationStatus: ToolOutputValidationStatus | null;
  };
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function assertIdentifier(value: string, name: string): void {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_IDENTIFIER_CHARS ||
    !value.trim()
  )
    throw new VerificationRecordError(
      "VERIFICATION_INVALID_IDENTIFIER",
      `${name} must be a non-empty stable identifier.`,
    );
}

function assertText(value: string, name: string, maxChars: number, allowEmpty = false): void {
  if (
    typeof value !== "string" ||
    value.length > maxChars ||
    (!allowEmpty && value.trim().length === 0)
  )
    throw new VerificationRecordError(
      "VERIFICATION_INVALID_TEXT",
      `${name} must contain at most ${maxChars} characters${allowEmpty ? "" : " and cannot be empty"}.`,
    );
}

function assertArtifactRevision(value: string): void {
  assertText(value, "artifactRevision", MAX_ARTIFACT_REVISION_CHARS);
}

function assertTimestamp(value: string, name: string): void {
  assertText(value, name, 64);
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp))
    throw new VerificationRecordError(
      "VERIFICATION_INVALID_TIMESTAMP",
      `${name} must be a valid ISO timestamp.`,
    );
}

function assertDigestOrNull(value: string | null, name: string): void {
  if (value !== null && !SHA_256_PATTERN.test(value))
    throw new VerificationRecordError(
      "VERIFICATION_INVALID_DIGEST",
      `${name} must be a SHA-256 digest or null.`,
    );
}

function assertOutput(output: VerificationOutputEvidence): void {
  assertDigestOrNull(output.stdoutDigest, "stdoutDigest");
  assertDigestOrNull(output.stderrDigest, "stderrDigest");
  assertText(output.summary, "output.summary", MAX_OUTPUT_SUMMARY_CHARS, true);
  if (typeof output.truncated !== "boolean")
    throw new VerificationRecordError(
      "VERIFICATION_INVALID_OUTPUT",
      "output.truncated must be boolean.",
    );
}

function assertTermination(termination: VerificationTermination): void {
  switch (termination.kind) {
    case "exit":
      if (!Number.isInteger(termination.exitCode) || termination.exitCode < 0)
        throw new VerificationRecordError(
          "VERIFICATION_INVALID_TERMINATION",
          "exitCode must be a non-negative integer.",
        );
      return;
    case "signal":
      assertText(termination.signal, "signal", MAX_SIGNAL_CHARS);
      return;
    case "timeout":
      if (!Number.isInteger(termination.timeoutMs) || termination.timeoutMs <= 0)
        throw new VerificationRecordError(
          "VERIFICATION_INVALID_TERMINATION",
          "timeoutMs must be a positive integer.",
        );
      return;
    case "cancelled":
    case "unknown":
      assertText(termination.reason, "termination.reason", MAX_REASON_CHARS);
      return;
  }
}

function receiptTerminalPhase(
  command: VerificationCommand,
  receipt: Pick<VerificationExecutionReceipt, "coverage" | "status" | "termination">,
): "settled" | "unknown" {
  if (receipt.coverage !== "covered")
    throw new VerificationRecordError(
      "VERIFICATION_EVIDENCE_NOT_COVERED",
      "A not-covered or unsupported command cannot produce execution evidence.",
    );

  switch (receipt.status) {
    case "passed":
      if (receipt.termination.kind !== "exit" || receipt.termination.exitCode !== 0)
        throw new VerificationRecordError(
          "VERIFICATION_INVALID_PASS",
          "Only a covered exit with code 0 can be marked passed.",
        );
      if (command.dispatchPhase !== "dispatched" && command.dispatchPhase !== "hook")
        throw new VerificationRecordError(
          "VERIFICATION_INVALID_PASS_PHASE",
          "A command can only pass after it has actually been dispatched.",
        );
      return "settled";
    case "failed":
      if (
        (receipt.termination.kind === "exit" && receipt.termination.exitCode === 0) ||
        receipt.termination.kind === "cancelled" ||
        receipt.termination.kind === "unknown"
      )
        throw new VerificationRecordError(
          "VERIFICATION_INVALID_FAILURE",
          "Failure evidence requires a non-zero exit, signal or timeout termination.",
        );
      return "settled";
    case "cancelled":
      if (receipt.termination.kind !== "cancelled")
        throw new VerificationRecordError(
          "VERIFICATION_INVALID_CANCELLATION",
          "A cancelled receipt requires a cancelled termination.",
        );
      return command.dispatchPhase === "queued" ? "unknown" : "settled";
    case "unknown":
      return "unknown";
    case "blocked":
      throw new VerificationRecordError(
        "VERIFICATION_INVALID_BLOCKED",
        "A covered command cannot be marked blocked by an execution receipt.",
      );
  }
}

export function validateVerificationReceipt(
  command: VerificationCommand,
  receipt: VerificationExecutionReceipt,
): void {
  assertIdentifier(receipt.id, "receipt.id");
  if (receipt.commandId !== command.id)
    throw new VerificationRecordError(
      "VERIFICATION_COMMAND_MISMATCH",
      "Receipt command identity does not match the command.",
    );
  if (receipt.toolCallId !== command.toolCallId)
    throw new VerificationRecordError(
      "VERIFICATION_TOOL_CALL_MISMATCH",
      "Receipt tool call identity is not immutable-bound to the command.",
    );
  if (receipt.resultReference !== command.resultReference)
    throw new VerificationRecordError(
      "VERIFICATION_RESULT_REFERENCE_MISMATCH",
      "Receipt result reference does not match the command.",
    );
  if (receipt.artifactRevision !== command.artifactRevision)
    throw new VerificationRecordError(
      "VERIFICATION_ARTIFACT_REVISION_MISMATCH",
      "Receipt evidence was produced for a different artifact revision.",
    );
  if (receipt.coverage !== command.coverage)
    throw new VerificationRecordError(
      "VERIFICATION_COVERAGE_MISMATCH",
      "Receipt coverage does not match the registered command.",
    );
  assertTimestamp(receipt.observedAt, "receipt.observedAt");
  assertTermination(receipt.termination);
  assertOutput(receipt.output);
  const expectedPhase = receiptTerminalPhase(command, receipt);
  if (receipt.dispatchPhase !== expectedPhase)
    throw new VerificationRecordError(
      "VERIFICATION_TERMINAL_PHASE_MISMATCH",
      `Receipt must end in ${expectedPhase} for ${receipt.status} evidence.`,
    );
}

export class InMemoryVerificationRecordStore implements VerificationRecordStore {
  private readonly jobs = new Map<string, VerificationJob>();
  private readonly jobAttemptOwners = new Map<string, string>();
  private readonly commands = new Map<string, VerificationCommand>();
  private readonly receipts = new Map<string, VerificationExecutionReceipt>();
  private readonly receiptIds = new Set<string>();
  private readonly toolCallOwners = new Map<string, string>();
  private readonly evidenceLinks = new Set<string>();
  private transactionDepth = 0;

  transaction<T>(operation: () => T): T {
    const snapshot =
      this.transactionDepth === 0
        ? {
            jobs: new Map(this.jobs),
            jobAttemptOwners: new Map(this.jobAttemptOwners),
            commands: new Map(this.commands),
            receipts: new Map(this.receipts),
            receiptIds: new Set(this.receiptIds),
            toolCallOwners: new Map(this.toolCallOwners),
            evidenceLinks: new Set(this.evidenceLinks),
          }
        : null;
    this.transactionDepth++;
    try {
      return operation();
    } catch (error) {
      if (snapshot) {
        this.restoreMap(this.jobs, snapshot.jobs);
        this.restoreMap(this.jobAttemptOwners, snapshot.jobAttemptOwners);
        this.restoreMap(this.commands, snapshot.commands);
        this.restoreMap(this.receipts, snapshot.receipts);
        this.restoreSet(this.receiptIds, snapshot.receiptIds);
        this.restoreMap(this.toolCallOwners, snapshot.toolCallOwners);
        this.restoreSet(this.evidenceLinks, snapshot.evidenceLinks);
      }
      throw error;
    } finally {
      this.transactionDepth--;
    }
  }

  insertJob(job: VerificationJob): void {
    if (this.jobs.has(job.id))
      throw new VerificationRecordError(
        "VERIFICATION_JOB_EXISTS",
        "Verification job already exists.",
      );
    const attemptKey = this.jobAttemptKey(job.goalId, job.runId, job.attempt);
    if (this.jobAttemptOwners.has(attemptKey))
      throw new VerificationRecordError(
        "VERIFICATION_JOB_ATTEMPT_EXISTS",
        "Verification job already exists for this Goal run and attempt.",
      );
    this.jobs.set(job.id, clone(job));
    this.jobAttemptOwners.set(attemptKey, job.id);
  }

  getJob(id: string): VerificationJob | null {
    const job = this.jobs.get(id);
    return job ? clone(job) : null;
  }

  insertCommand(command: VerificationCommand): void {
    if (this.commands.has(command.id))
      throw new VerificationRecordError(
        "VERIFICATION_COMMAND_EXISTS",
        "Verification command already exists.",
      );
    const toolCallKey = `${command.jobId}\u0000${command.toolCallId}`;
    if (this.toolCallOwners.has(toolCallKey))
      throw new VerificationRecordError(
        "VERIFICATION_TOOL_CALL_EXISTS",
        "The tool call is already bound to a command in this verification job.",
      );
    this.commands.set(command.id, clone(command));
    this.toolCallOwners.set(toolCallKey, command.id);
  }

  getCommand(id: string): VerificationCommand | null {
    const command = this.commands.get(id);
    return command ? clone(command) : null;
  }

  saveCommand(command: VerificationCommand, expectedRevision: number): void {
    const existing = this.commands.get(command.id);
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
    if (command.revision !== expectedRevision + 1)
      throw new VerificationRecordError(
        "VERIFICATION_INVALID_REVISION",
        "Verification command revisions must advance exactly once.",
      );
    this.commands.set(command.id, clone(command));
  }

  insertReceipt(receipt: VerificationExecutionReceipt): void {
    if (this.receiptIds.has(receipt.id))
      throw new VerificationRecordError(
        "VERIFICATION_RECEIPT_ID_EXISTS",
        "Verification receipt identity already exists.",
      );
    if (this.receipts.has(receipt.commandId))
      throw new VerificationRecordError(
        "VERIFICATION_RECEIPT_EXISTS",
        "Verification command already has a terminal receipt.",
      );
    this.receipts.set(receipt.commandId, clone(receipt));
    this.receiptIds.add(receipt.id);
  }

  getReceipt(commandId: string): VerificationExecutionReceipt | null {
    const receipt = this.receipts.get(commandId);
    return receipt ? clone(receipt) : null;
  }

  listCommands(jobId: string): VerificationCommand[] {
    return [...this.commands.values()]
      .filter((command) => command.jobId === jobId)
      .sort(
        (left, right) =>
          left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
      )
      .map(clone);
  }

  linkEvidence(input: VerificationEvidenceLinkInput): void {
    const job = this.jobs.get(input.jobId);
    const receipt = [...this.receipts.values()].find((entry) => entry.id === input.receiptId);
    const command = receipt ? this.commands.get(receipt.commandId) : null;
    if (!job || !receipt || !command || command.jobId !== input.jobId)
      throw new VerificationRecordError(
        "VERIFICATION_EVIDENCE_SOURCE_MISSING",
        "Evidence must reference a persisted job and receipt.",
      );
    this.evidenceLinks.add(
      [input.jobId, input.receiptId, input.criterionId, input.criterionRevision].join("\u0000"),
    );
  }

  private jobAttemptKey(goalId: string, runId: string, attempt: number): string {
    return [goalId, runId, attempt].join("\u0000");
  }

  private restoreMap<K, V>(target: Map<K, V>, value: Map<K, V>): void {
    target.clear();
    for (const [key, entry] of value) target.set(key, entry);
  }

  private restoreSet<T>(target: Set<T>, value: Set<T>): void {
    target.clear();
    for (const entry of value) target.add(entry);
  }
}

export class VerificationRecordService {
  constructor(
    private readonly store: VerificationRecordStore = new InMemoryVerificationRecordStore(),
    private readonly now: () => Date = () => new Date(),
    private readonly idFactory: () => string = randomUUID,
  ) {}

  createJob(input: CreateVerificationJobInput): VerificationJob {
    assertIdentifier(input.goalId, "goalId");
    assertIdentifier(input.sessionId, "sessionId");
    assertIdentifier(input.runId, "runId");
    if (!Number.isInteger(input.goalRevision) || input.goalRevision <= 0)
      throw new VerificationRecordError(
        "VERIFICATION_INVALID_JOB",
        "goalRevision must be positive.",
      );
    if (!Number.isInteger(input.attempt) || input.attempt <= 0)
      throw new VerificationRecordError("VERIFICATION_INVALID_JOB", "attempt must be positive.");
    assertDigestOrNull(input.acceptanceContractSha256, "acceptanceContractSha256");
    if (!input.acceptanceContractSha256)
      throw new VerificationRecordError(
        "VERIFICATION_INVALID_JOB",
        "Acceptance contract hash is required.",
      );
    if (input.planStepId !== undefined && input.planStepId !== null)
      assertIdentifier(input.planStepId, "planStepId");
    assertArtifactRevision(input.artifactRevision);
    const job: VerificationJob = {
      id: this.idFactory(),
      goalId: input.goalId,
      sessionId: input.sessionId,
      runId: input.runId,
      planStepId: input.planStepId ?? null,
      goalRevision: input.goalRevision,
      acceptanceContractSha256: input.acceptanceContractSha256,
      attempt: input.attempt,
      artifactRevision: input.artifactRevision,
      createdAt: this.now().toISOString(),
    };
    this.store.transaction(() => this.store.insertJob(job));
    return this.getJob(job.id);
  }

  addCommand(input: CreateVerificationCommandInput): VerificationCommand {
    assertIdentifier(input.jobId, "jobId");
    assertIdentifier(input.toolCallId, "toolCallId");
    assertText(input.label, "label", MAX_LABEL_CHARS);
    assertText(input.command, "command", MAX_COMMAND_CHARS);
    assertText(input.resultReference, "resultReference", MAX_REFERENCE_CHARS);
    if (typeof input.mandatory !== "boolean")
      throw new VerificationRecordError(
        "VERIFICATION_INVALID_COMMAND",
        "mandatory must be boolean.",
      );
    if (!["covered", "not-covered", "unsupported"].includes(input.coverage))
      throw new VerificationRecordError(
        "VERIFICATION_INVALID_COVERAGE",
        "Verification coverage must be covered, not-covered or unsupported.",
      );
    const job = this.store.getJob(input.jobId);
    if (!job)
      throw new VerificationRecordError(
        "VERIFICATION_JOB_NOT_FOUND",
        "Verification job was not found.",
      );
    const timestamp = this.now().toISOString();
    const command: VerificationCommand = {
      id: this.idFactory(),
      jobId: job.id,
      sessionId: job.sessionId,
      runId: job.runId,
      label: input.label.trim(),
      command: input.command,
      mandatory: input.mandatory,
      coverage: input.coverage,
      toolCallId: input.toolCallId,
      resultReference: input.resultReference,
      dispatchPhase: "queued",
      status: "queued",
      artifactRevision: job.artifactRevision,
      createdAt: timestamp,
      updatedAt: timestamp,
      revision: 1,
    };
    this.store.transaction(() => this.store.insertCommand(command));
    return this.getCommand(command.id);
  }

  beginCommand(input: BeginVerificationCommandInput): VerificationCommand {
    return this.store.transaction(() => {
      const queued = this.addCommand(input);
      const reading = this.transitionCommand(queued.id, queued.revision, "reading");
      return this.transitionCommand(reading.id, reading.revision, "dispatched");
    });
  }

  transitionCommand(
    commandId: string,
    expectedRevision: number,
    to: VerificationDispatchPhase,
  ): VerificationCommand {
    return this.store.transaction(() => {
      const command = this.requireCommand(commandId);
      if (command.revision !== expectedRevision)
        throw new VerificationRecordError(
          "VERIFICATION_RECORD_CONFLICT",
          "Verification command revision changed.",
        );
      if (command.dispatchPhase === "settled" || command.dispatchPhase === "unknown")
        throw new VerificationRecordError(
          "VERIFICATION_ALREADY_TERMINAL",
          "Verification command is already terminal and cannot be replayed.",
        );
      if (to === "settled" || to === "unknown")
        throw new VerificationRecordError(
          "VERIFICATION_RECEIPT_REQUIRED",
          "A terminal verification phase requires a receipt.",
        );
      if (!isLegalVerificationDispatchTransition(command.dispatchPhase, to))
        throw new VerificationRecordError(
          "VERIFICATION_INVALID_TRANSITION",
          `Cannot move a verification command from ${command.dispatchPhase} to ${to}.`,
        );
      const saved: VerificationCommand = {
        ...command,
        dispatchPhase: to,
        status: verificationStatusForDispatchPhase(to),
        updatedAt: this.now().toISOString(),
        revision: expectedRevision + 1,
      };
      this.store.saveCommand(saved, expectedRevision);
      return clone(saved);
    });
  }

  finalizeCommand(
    commandId: string,
    input: FinalizeVerificationCommandInput,
  ): VerificationExecutionReceipt {
    return this.store.transaction(() => {
      const command = this.requireCommand(commandId);
      if (command.revision !== input.expectedRevision)
        throw new VerificationRecordError(
          "VERIFICATION_RECORD_CONFLICT",
          "Verification command revision changed.",
        );
      if (command.dispatchPhase === "settled" || command.dispatchPhase === "unknown")
        throw new VerificationRecordError(
          "VERIFICATION_ALREADY_TERMINAL",
          "Verification command is already terminal and cannot be replayed.",
        );
      if (command.coverage !== "covered") {
        if (input.receipt.status !== "blocked" || input.receipt.termination.kind !== "unknown")
          throw new VerificationRecordError(
            "VERIFICATION_UNCOVERED_CANNOT_PASS",
            "Not-covered or unsupported checks must be terminal blocked/unknown evidence.",
          );
        assertIdentifier(input.receipt.id, "receipt.id");
        const receipt: VerificationExecutionReceipt = {
          id: input.receipt.id,
          commandId: command.id,
          toolCallId: command.toolCallId,
          resultReference: command.resultReference,
          artifactRevision: command.artifactRevision,
          coverage: command.coverage,
          status: "blocked",
          termination: input.receipt.termination,
          output: input.receipt.output,
          dispatchPhase: "unknown",
          observedAt: input.receipt.observedAt,
        };
        assertTimestamp(receipt.observedAt, "receipt.observedAt");
        assertOutput(receipt.output);
        const saved: VerificationCommand = {
          ...command,
          dispatchPhase: "unknown",
          status: "blocked",
          updatedAt: this.now().toISOString(),
          revision: input.expectedRevision + 1,
        };
        this.store.saveCommand(saved, input.expectedRevision);
        this.store.insertReceipt(receipt);
        return clone(receipt);
      }

      const terminalPhase = receiptTerminalPhase(command, {
        coverage: command.coverage,
        status: input.receipt.status,
        termination: input.receipt.termination,
      });
      const receipt: VerificationExecutionReceipt = {
        id: input.receipt.id,
        commandId: command.id,
        toolCallId: command.toolCallId,
        resultReference: command.resultReference,
        artifactRevision: command.artifactRevision,
        coverage: command.coverage,
        status: input.receipt.status,
        termination: input.receipt.termination,
        output: input.receipt.output,
        dispatchPhase: terminalPhase,
        observedAt: input.receipt.observedAt,
      };
      validateVerificationReceipt(command, receipt);
      const saved: VerificationCommand = {
        ...command,
        dispatchPhase: terminalPhase,
        status: input.receipt.status,
        updatedAt: this.now().toISOString(),
        revision: input.expectedRevision + 1,
      };
      this.store.saveCommand(saved, input.expectedRevision);
      this.store.insertReceipt(receipt);
      return clone(receipt);
    });
  }

  settleCommand(input: SettleVerificationCommandInput): VerificationExecutionReceipt {
    const command = this.requireCommand(input.commandId);
    if (
      input.result.toolCallId !== command.toolCallId ||
      input.result.resultReference !== command.resultReference ||
      input.result.artifactRevision !== command.artifactRevision
    )
      throw new VerificationRecordError(
        "VERIFICATION_TOOL_RESULT_MISMATCH",
        "The host tool result does not match the immutable verification command identity.",
      );

    let status: VerificationExecutionReceipt["status"];
    let reason = "";
    if (input.termination === undefined) {
      status = "unknown";
      reason = "The host did not provide structured command termination.";
    } else if (input.termination.kind === "unknown") {
      status = "unknown";
      reason = input.termination.reason;
    } else if (input.termination.kind === "cancelled") {
      status = "cancelled";
      reason = input.termination.reason;
    } else if (
      input.termination.kind === "signal" ||
      input.termination.kind === "timeout" ||
      (input.termination.kind === "exit" && input.termination.exitCode !== 0)
    ) {
      status = "failed";
      reason = "The verification process did not exit successfully.";
    } else if (!input.workspaceStable) {
      status = "unknown";
      reason = "The workspace changed between the pre- and post-verification snapshots.";
    } else if (
      !input.result.commandExecutionSettled ||
      input.result.running ||
      input.result.cleanupUnconfirmed ||
      input.result.isError ||
      input.result.status !== "success" ||
      input.result.effect === "uncertain" ||
      input.result.validationStatus !== "validated"
    ) {
      status = "unknown";
      reason =
        "The host tool result was not a settled, validated, error-free success with confirmed effects.";
    } else {
      status = "passed";
    }

    return this.finalizeCommand(command.id, {
      expectedRevision: input.expectedRevision,
      receipt: {
        id: input.receiptId,
        status,
        termination: input.termination ?? {
          kind: "unknown",
          reason: "The host did not provide structured command termination.",
        },
        output: {
          ...input.output,
          ...(reason ? { summary: reason } : {}),
        },
        observedAt: input.observedAt,
      },
    });
  }

  listCommands(jobId: string): VerificationCommand[] {
    assertIdentifier(jobId, "jobId");
    return this.store.listCommands(jobId);
  }

  getJob(jobId: string): VerificationJob {
    const job = this.store.getJob(jobId);
    if (!job)
      throw new VerificationRecordError(
        "VERIFICATION_JOB_NOT_FOUND",
        "Verification job was not found.",
      );
    return clone(job);
  }

  getCommand(commandId: string): VerificationCommand {
    return clone(this.requireCommand(commandId));
  }

  getReceipt(commandId: string): VerificationExecutionReceipt | null {
    return this.store.getReceipt(commandId);
  }

  linkEvidence(input: VerificationEvidenceLinkInput): void {
    assertIdentifier(input.jobId, "jobId");
    assertIdentifier(input.receiptId, "receiptId");
    assertIdentifier(input.criterionId, "criterionId");
    if (!Number.isInteger(input.criterionRevision) || input.criterionRevision <= 0)
      throw new VerificationRecordError(
        "VERIFICATION_INVALID_EVIDENCE",
        "criterionRevision must be positive.",
      );
    if (
      !(["passed", "failed", "blocked", "not_covered", "unknown"] as const).includes(input.verdict)
    )
      throw new VerificationRecordError(
        "VERIFICATION_INVALID_EVIDENCE",
        "Unsupported verification evidence verdict.",
      );
    assertText(input.summary, "summary", MAX_OUTPUT_SUMMARY_CHARS, true);
    this.store.transaction(() => this.store.linkEvidence(input));
  }

  private requireCommand(commandId: string): VerificationCommand {
    assertIdentifier(commandId, "commandId");
    const command = this.store.getCommand(commandId);
    if (!command)
      throw new VerificationRecordError(
        "VERIFICATION_COMMAND_NOT_FOUND",
        "Verification command was not found.",
      );
    return command;
  }
}
