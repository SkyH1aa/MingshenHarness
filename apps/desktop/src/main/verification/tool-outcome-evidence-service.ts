import { createHash } from "node:crypto";
import type { AcceptanceCriterion, GoalAcceptanceVerifierKind } from "../../shared/goal";
import type { ToolOutcomeEvidence } from "../../shared/tool-outcome";
import type { VerificationTermination } from "../../shared/verification";
import type {
  ToolOutcomeEvidenceBinding,
  ToolOutcomeEvidenceRecord,
  ToolOutcomeEvidenceStore,
  ToolOutcomeEvidenceVerdict,
  ToolOutcomeRuntimeMessageEvent,
  ToolOutcomeStoredMessage,
} from "./tool-outcome-evidence-store";

const SUPPORTED_VERIFIERS = new Set<GoalAcceptanceVerifierKind>(["command_exit", "test_result"]);
const COMMAND_TOOL_NAMES = new Set(["run_command", "exec_command"]);
const MAX_COMMAND_CHARS = 2_000;
const MAX_SUMMARY_CHARS = 32_768;
const TOOL_OUTCOME_STATUSES = new Set([
  "success",
  "partial",
  "failed",
  "denied",
  "cancelled",
  "unverified",
]);
const TOOL_EFFECTS = new Set(["none", "confirmed", "uncertain"]);
const VALIDATION_STATUSES = new Set(["validated", "not_declared", "invalid", "unverified"]);
const EVIDENCE_KINDS = new Set<ToolOutcomeEvidence["kind"]>([
  "tool-envelope",
  "output-schema",
  "side-effect",
  "artifact-hash",
  "process-termination",
  "recovery",
]);
const UNCERTAIN_CODE =
  /(?:ABORT|CANCEL|CLEANUP|INCOMPLETE|INTERRUPT|LOST|PARTIAL|RECOVER|SYNTHETIC|TIMEOUT|TRUNC|UNCERTAIN|UNDETERMINED|UNKNOWN|UNVERIFIED)/i;
const BLOCKED_CODE = /(?:APPROVAL|BLOCKED|DENIED|FORBIDDEN|PERMISSION|POLICY)/i;
const TRUNCATION_CODE = /(?:OUTPUT_(?:LIMIT|TRUNCATED)|RESULT_TRUNCATED|TRUNCATED_OUTPUT)/i;
const TRUNCATION_TEXT =
  /(?:\[(?:output |result )?truncated\]|(?:output|result) truncated|TOOL_OUTPUT_TRUNCATED|OUTPUT_LIMIT_REACHED)/i;

export interface ToolOutcomeEvidenceResult {
  criterionId: string;
  criterionRevision: number;
  verifierKind: GoalAcceptanceVerifierKind;
  sourceRef: string;
  verdict: ToolOutcomeEvidenceVerdict;
  summary: string;
}

export interface ProduceToolOutcomeEvidenceInput {
  sessionId: string;
  runId: string;
  artifactRevision: string | null;
  signal?: AbortSignal;
}

interface ParsedToolOutcome {
  output: string;
  isError: boolean;
  status: string;
  effect: string;
  codes: string[];
  validationStatus: string;
  validationSource: string | null;
  evidence: ToolOutcomeEvidence[];
  termination: VerificationTermination | null;
  hasRecoveryEvidence: boolean;
}

interface ParsedPart {
  type: "tool_call" | "tool_result";
  callId: string;
  name?: string;
  arguments?: string;
  output?: string;
  isError?: boolean;
  outcome?: unknown;
  synthetic: boolean;
  chainRootCallId: string | null;
}

interface VerifiedMessage {
  message: {
    id: string;
    sessionId: string;
    seq: number;
    role: string;
    parts: unknown[];
    createdAt: string;
  };
  part: ParsedPart;
}

interface CommandCallCandidate {
  runtimeEvent: ToolOutcomeRuntimeMessageEvent;
  verified: VerifiedMessage;
}

interface CriterionEvaluation {
  sourceRef: string;
  verdict: ToolOutcomeEvidenceVerdict;
  summary: string;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function boundedText(value: string): string {
  return value.length <= MAX_SUMMARY_CHARS ? value : `${value.slice(0, MAX_SUMMARY_CHARS - 3)}...`;
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function stableJson(value: unknown): string {
  const ancestors = new Set<object>();
  const visit = (current: unknown): string => {
    if (current === null) return "null";
    if (typeof current === "string") return JSON.stringify(current);
    if (typeof current === "boolean") return current ? "true" : "false";
    if (typeof current === "number") {
      if (!Number.isFinite(current))
        throw new Error("Message identity contains a non-finite number.");
      return JSON.stringify(current);
    }
    if (Array.isArray(current)) {
      if (ancestors.has(current)) throw new Error("Message identity contains a cycle.");
      ancestors.add(current);
      const result = `[${current.map(visit).join(",")}]`;
      ancestors.delete(current);
      return result;
    }
    const row = record(current);
    if (!row) throw new Error("Message identity contains an unsupported value.");
    if (ancestors.has(row)) throw new Error("Message identity contains a cycle.");
    ancestors.add(row);
    const result = `{${Object.keys(row)
      .sort((left, right) => left.localeCompare(right))
      .map((key) => `${JSON.stringify(key)}:${visit(row[key])}`)
      .join(",")}}`;
    ancestors.delete(row);
    return result;
  };
  return visit(value);
}

function runtimeMessage(
  row: ToolOutcomeRuntimeMessageEvent,
): { sessionId: string; runId: string; message: Record<string, unknown> } | null {
  try {
    const event = record(JSON.parse(row.payloadJson));
    if (
      event?.type !== "assistant_message" ||
      event.sessionId !== row.sessionId ||
      event.runId !== row.runId
    )
      return null;
    const message = record(event.message);
    return message ? { sessionId: row.sessionId, runId: row.runId, message } : null;
  } catch {
    return null;
  }
}

function trajectoryMessage(
  row: ReturnType<ToolOutcomeEvidenceStore["findAssistantMessageTrajectory"]>[number],
): Record<string, unknown> | null {
  try {
    const event = record(JSON.parse(row.payloadJson));
    if (
      event?.type !== "assistant_message" ||
      event.sessionId !== row.sessionId ||
      event.runId !== row.runId
    )
      return null;
    return record(event.message);
  } catch {
    return null;
  }
}

function parsedPart(value: unknown): ParsedPart | null {
  const row = record(value);
  if (!row || (row.type !== "tool_call" && row.type !== "tool_result")) return null;
  if (typeof row.callId !== "string" || !row.callId) return null;
  if (row.type === "tool_call") {
    if (typeof row.name !== "string" || typeof row.arguments !== "string") return null;
    return {
      type: "tool_call",
      callId: row.callId,
      name: row.name,
      arguments: row.arguments,
      synthetic: row.synthetic === true,
      chainRootCallId:
        typeof row.chainRootCallId === "string" && row.chainRootCallId ? row.chainRootCallId : null,
    };
  }
  if (typeof row.output !== "string" || typeof row.isError !== "boolean") return null;
  return {
    type: "tool_result",
    callId: row.callId,
    output: row.output,
    isError: row.isError,
    outcome: row.outcome,
    synthetic: row.synthetic === true,
    chainRootCallId:
      typeof row.chainRootCallId === "string" && row.chainRootCallId ? row.chainRootCallId : null,
  };
}

function parsedParts(message: Record<string, unknown>): ParsedPart[] | null {
  if (!Array.isArray(message.parts)) return null;
  const parts: ParsedPart[] = [];
  for (const raw of message.parts) {
    const parsed = parsedPart(raw);
    if (parsed) parts.push(parsed);
  }
  return parts;
}

function messageMatchesStored(
  message: Record<string, unknown>,
  stored: ToolOutcomeStoredMessage,
  expectedRole: "assistant" | "tool",
): boolean {
  try {
    return (
      message.id === stored.id &&
      message.sessionId === stored.sessionId &&
      message.seq === stored.seq &&
      message.role === expectedRole &&
      message.createdAt === stored.createdAt &&
      stableJson(message.parts) === stableJson(stored.parts)
    );
  } catch {
    return false;
  }
}

function verifyMessageIdentity(
  store: ToolOutcomeEvidenceStore,
  runtimeEvent: ToolOutcomeRuntimeMessageEvent,
  expectedRole: "assistant" | "tool",
  callId: string,
): VerifiedMessage | null {
  const runtime = runtimeMessage(runtimeEvent);
  if (!runtime) return null;
  const messageId = runtime.message.id;
  if (typeof messageId !== "string" || !messageId) return null;
  const stored = store.readMessage(messageId);
  if (!stored || !messageMatchesStored(runtime.message, stored, expectedRole)) return null;
  const trajectories = store.findAssistantMessageTrajectory({
    sessionId: runtimeEvent.sessionId,
    runId: runtimeEvent.runId,
    messageId,
  });
  if (trajectories.length !== 1) return null;
  const trajectoryEvent = trajectories[0];
  if (!trajectoryEvent) return null;
  const trajectory = trajectoryMessage(trajectoryEvent);
  if (!trajectory || !messageMatchesStored(trajectory, stored, expectedRole)) return null;
  const matchingParts =
    parsedParts(runtime.message)?.filter((part) => part.callId === callId) ?? [];
  if (matchingParts.length !== 1) return null;
  const matchingPart = matchingParts[0];
  if (!matchingPart) return null;
  return {
    message: {
      id: stored.id,
      sessionId: stored.sessionId,
      seq: stored.seq,
      role: stored.role,
      parts: Array.isArray(stored.parts) ? stored.parts : [],
      createdAt: stored.createdAt,
    },
    part: matchingPart,
  };
}

function commandFromCall(call: VerifiedMessage, command: string): boolean {
  if (!call.part.name || !COMMAND_TOOL_NAMES.has(call.part.name) || !call.part.arguments)
    return false;
  try {
    const args = record(JSON.parse(call.part.arguments));
    return args?.command === command;
  } catch {
    return false;
  }
}

function commandCallCandidates(
  store: ToolOutcomeEvidenceStore,
  input: { sessionId: string; runId: string },
  command: string,
): CommandCallCandidate[] {
  const candidates: CommandCallCandidate[] = [];
  for (const runtimeEvent of store.listCommandCallEvents(input)) {
    const runtime = runtimeMessage(runtimeEvent);
    if (runtime?.message.role !== "assistant" || !Array.isArray(runtime.message.parts)) continue;
    for (const part of parsedParts(runtime.message) ?? []) {
      if (part.type !== "tool_call" || !part.name || !COMMAND_TOOL_NAMES.has(part.name)) continue;
      try {
        const args = record(JSON.parse(part.arguments ?? ""));
        if (args?.command !== command) continue;
      } catch {
        continue;
      }
      const verified = verifyMessageIdentity(store, runtimeEvent, "assistant", part.callId);
      if (!verified) continue;
      if (!commandFromCall(verified, command)) continue;
      candidates.push({ runtimeEvent, verified });
    }
  }
  return candidates.sort(
    (left, right) =>
      left.runtimeEvent.seq - right.runtimeEvent.seq ||
      left.verified.message.seq - right.verified.message.seq,
  );
}

function termination(value: unknown): VerificationTermination | null {
  const row = record(value);
  if (!row) return null;
  if (
    row.kind === "exit" &&
    Number.isSafeInteger(row.exitCode) &&
    Number(row.exitCode) >= 0 &&
    Number(row.exitCode) <= 4_294_967_295
  )
    return { kind: "exit", exitCode: Number(row.exitCode) };
  if (row.kind === "signal" && typeof row.signal === "string" && row.signal)
    return { kind: "signal", signal: row.signal.slice(0, 256) };
  if (row.kind === "timeout" && Number.isSafeInteger(row.timeoutMs) && Number(row.timeoutMs) >= 0)
    return { kind: "timeout", timeoutMs: Number(row.timeoutMs) };
  if (row.kind === "cancelled" && typeof row.reason === "string")
    return { kind: "cancelled", reason: row.reason.slice(0, 4_000) };
  if (row.kind === "unknown" && typeof row.reason === "string")
    return { kind: "unknown", reason: row.reason.slice(0, 4_000) };
  return null;
}

function parseEvidence(value: unknown): ToolOutcomeEvidence[] | null {
  if (!Array.isArray(value) || value.length > 64) return null;
  const evidence: ToolOutcomeEvidence[] = [];
  for (const raw of value) {
    const row = record(raw);
    if (
      !row ||
      typeof row.kind !== "string" ||
      !EVIDENCE_KINDS.has(row.kind as ToolOutcomeEvidence["kind"]) ||
      row.kind.length > 64 ||
      typeof row.summary !== "string" ||
      !row.summary ||
      row.summary.length > MAX_SUMMARY_CHARS
    )
      return null;
    if (row.digest !== undefined && (typeof row.digest !== "string" || row.digest.length > 256))
      return null;
    const parsedTermination =
      row.commandTermination === undefined ? undefined : termination(row.commandTermination);
    if (row.commandTermination !== undefined && !parsedTermination) return null;
    evidence.push({
      kind: row.kind as ToolOutcomeEvidence["kind"],
      summary: row.summary,
      ...(typeof row.digest === "string" ? { digest: row.digest } : {}),
      ...(parsedTermination ? { commandTermination: parsedTermination } : {}),
    });
  }
  return evidence;
}

function parseOutcome(part: ParsedPart): ParsedToolOutcome | null {
  const outcome = record(part.outcome);
  const validation = record(outcome?.validation);
  if (
    !outcome ||
    typeof outcome.status !== "string" ||
    !TOOL_OUTCOME_STATUSES.has(outcome.status) ||
    typeof outcome.effect !== "string" ||
    !TOOL_EFFECTS.has(outcome.effect) ||
    !Array.isArray(outcome.codes) ||
    outcome.codes.length > 128 ||
    outcome.codes.some((code) => typeof code !== "string" || !code || code.length > 256) ||
    !validation ||
    typeof validation.status !== "string" ||
    !VALIDATION_STATUSES.has(validation.status) ||
    (validation.source !== null &&
      validation.source !== "builtin" &&
      validation.source !== "mcp" &&
      validation.source !== "custom")
  )
    return null;
  const evidence = parseEvidence(outcome.evidence);
  if (!evidence) return null;
  const terminations: VerificationTermination[] = [];
  for (const entry of evidence) {
    if (entry.kind === "process-termination" && entry.commandTermination)
      terminations.push(entry.commandTermination);
  }
  const topLevelTermination =
    outcome.commandTermination === undefined ? null : termination(outcome.commandTermination);
  if (outcome.commandTermination !== undefined && !topLevelTermination) return null;
  if (topLevelTermination) terminations.push(topLevelTermination);
  const uniqueTerminations = new Map(terminations.map((value) => [stableJson(value), value]));
  if (uniqueTerminations.size > 1) return null;
  return {
    output: part.output ?? "",
    isError: part.isError === true,
    status: outcome.status,
    effect: outcome.effect,
    codes: [...new Set(outcome.codes as string[])],
    validationStatus: validation.status,
    validationSource: typeof validation.source === "string" ? validation.source : null,
    evidence,
    termination: [...uniqueTerminations.values()][0] ?? null,
    hasRecoveryEvidence: evidence.some((entry) => entry.kind === "recovery"),
  };
}

function classifyOutcome(outcome: ParsedToolOutcome): {
  verdict: ToolOutcomeEvidenceVerdict;
  reason: string;
} {
  const codes = outcome.codes;
  const blocked = outcome.status === "denied" || codes.some((code) => BLOCKED_CODE.test(code));
  if (blocked)
    return {
      verdict: "blocked",
      reason: "the persisted tool outcome was denied or blocked by approval or policy",
    };
  if (outcome.termination?.kind === "exit" && outcome.termination.exitCode !== 0)
    return {
      verdict: "failed",
      reason: `the command exited with code ${outcome.termination.exitCode}`,
    };
  const uncertain =
    outcome.status === "partial" ||
    outcome.status === "cancelled" ||
    outcome.status === "unverified" ||
    outcome.effect === "uncertain" ||
    outcome.validationStatus !== "validated" ||
    outcome.validationSource !== "builtin" ||
    outcome.termination === null ||
    outcome.termination.kind !== "exit" ||
    outcome.hasRecoveryEvidence ||
    codes.some((code) => UNCERTAIN_CODE.test(code)) ||
    codes.some((code) => TRUNCATION_CODE.test(code)) ||
    TRUNCATION_TEXT.test(outcome.output);
  if (uncertain)
    return {
      verdict: "unknown",
      reason: "termination, validation, cleanup, truncation or effect state was not exact",
    };
  if (outcome.status === "failed" || outcome.isError)
    return { verdict: "failed", reason: "the persisted tool outcome reported failure" };
  if (
    outcome.status === "success" &&
    !outcome.isError &&
    (outcome.effect === "none" || outcome.effect === "confirmed") &&
    outcome.validationStatus === "validated" &&
    outcome.validationSource === "builtin" &&
    outcome.termination?.kind === "exit" &&
    outcome.termination.exitCode === 0
  )
    return {
      verdict: "passed",
      reason: "the host observed validated success with structured exit code 0",
    };
  return { verdict: "unknown", reason: "the persisted outcome did not match a safe verdict" };
}

function sourceReference(parts: readonly unknown[]): string {
  return `tool-outcome:${digest(stableJson(parts))}`;
}

function bindingIssue(
  binding: ToolOutcomeEvidenceBinding,
  input: ProduceToolOutcomeEvidenceInput,
  persistedRevision: string | null,
): string | null {
  if (!binding.goalConfirmedAt || !["active", "delivered"].includes(binding.goalStatus))
    return "the Goal is not a confirmed active binding";
  if (
    binding.currentGoalRevision !== binding.goalRevision ||
    binding.currentAcceptanceContractSha256 !== binding.acceptanceContractSha256
  )
    return "the Goal revision or acceptance contract is stale";
  if (
    !input.artifactRevision ||
    !/^[a-f0-9]{64}$/i.test(input.artifactRevision) ||
    persistedRevision !== input.artifactRevision
  )
    return "the final artifact revision is missing or does not match durable settlement state";
  return null;
}

function criterionCommand(criterion: AcceptanceCriterion): string | null {
  const command = criterion.specJson.command;
  return typeof command === "string" &&
    command.length > 0 &&
    command.length <= MAX_COMMAND_CHARS &&
    !command.includes("\u0000")
    ? command
    : null;
}

function evaluateCriterion(input: {
  store: ToolOutcomeEvidenceStore;
  binding: ToolOutcomeEvidenceBinding;
  criterion: AcceptanceCriterion;
  sessionId: string;
  runId: string;
  artifactRevision: string | null;
  preflightIssue: string | null;
}): CriterionEvaluation {
  const command = criterionCommand(input.criterion);
  if (!command) {
    const ref = sourceReference([
      input.binding.goalId,
      input.runId,
      input.criterion.id,
      input.criterion.revision,
      input.artifactRevision,
      "invalid-command",
    ]);
    return {
      sourceRef: ref,
      verdict: "unknown",
      summary: "The frozen acceptance criterion has no valid exact command.",
    };
  }
  const calls = commandCallCandidates(
    input.store,
    { sessionId: input.sessionId, runId: input.runId },
    command,
  );
  const latest = calls.at(-1);
  if (!latest) {
    const ref = sourceReference([
      input.binding.goalId,
      input.runId,
      input.criterion.id,
      input.criterion.revision,
      input.artifactRevision,
      command,
      "missing-call",
    ]);
    return {
      sourceRef: ref,
      verdict: "unknown",
      summary: boundedText(`No persisted, run-bound command call exactly matched: ${command}`),
    };
  }
  const duplicateCalls = calls.filter(
    (candidate) =>
      candidate.runtimeEvent.seq === latest.runtimeEvent.seq &&
      candidate.verified.message.id === latest.verified.message.id &&
      candidate.verified.part.callId === latest.verified.part.callId,
  );
  const callId = latest.verified.part.callId;
  const ref = sourceReference([
    input.binding.goalId,
    input.runId,
    input.criterion.id,
    input.criterion.revision,
    input.artifactRevision,
    command,
    latest.verified.message.id,
    callId,
  ]);
  if (
    duplicateCalls.length !== 1 ||
    latest.verified.part.synthetic ||
    latest.verified.part.chainRootCallId
  )
    return {
      sourceRef: ref,
      verdict: "unknown",
      summary: "The latest matching command call has synthetic, chained or duplicate identity.",
    };
  const resultEvents = input.store.listToolResultEvents({
    sessionId: input.sessionId,
    runId: input.runId,
    callIds: [callId],
  });
  if (resultEvents.length !== 1)
    return {
      sourceRef: ref,
      verdict: "unknown",
      summary:
        resultEvents.length === 0
          ? "The latest matching command call has no durable run-bound result."
          : "The latest matching command call has multiple ambiguous durable results.",
    };
  const resultEvent = resultEvents[0];
  if (!resultEvent)
    return {
      sourceRef: ref,
      verdict: "unknown",
      summary: "The latest matching command call has no durable result event.",
    };
  const result = verifyMessageIdentity(input.store, resultEvent, "tool", callId);
  if (
    result?.part.type !== "tool_result" ||
    result.message.seq <= latest.verified.message.seq ||
    resultEvent.seq <= latest.runtimeEvent.seq ||
    result.part.synthetic ||
    result.part.chainRootCallId
  )
    return {
      sourceRef: ref,
      verdict: "unknown",
      summary:
        "The persisted result could not be tied to the call through message, Runtime event and trajectory identity.",
    };
  const parsed = parseOutcome(result.part);
  if (!parsed)
    return {
      sourceRef: ref,
      verdict: "unknown",
      summary: "The persisted tool outcome is malformed or has ambiguous structured termination.",
    };
  const classified = classifyOutcome(parsed);
  if (classified.verdict === "passed" && input.preflightIssue)
    return {
      sourceRef: ref,
      verdict: "unknown",
      summary: `A superficially successful command cannot pass: ${input.preflightIssue}.`,
    };
  const exit =
    parsed.termination?.kind === "exit"
      ? `exit=${parsed.termination.exitCode}`
      : `termination=${parsed.termination?.kind ?? "missing"}`;
  return {
    sourceRef: ref,
    verdict: classified.verdict,
    summary: boundedText(
      `Tool outcome ${classified.verdict}: ${classified.reason}; command=${command}; ${exit}; call=${callId}; result=${result.message.id}; artifactRevision=${input.artifactRevision}.`,
    ),
  };
}

export class ToolOutcomeEvidenceService {
  constructor(private readonly store: ToolOutcomeEvidenceStore) {}

  produce(input: ProduceToolOutcomeEvidenceInput): ToolOutcomeEvidenceResult[] {
    input.signal?.throwIfAborted();
    const binding = this.store.readBinding({
      sessionId: input.sessionId,
      runId: input.runId,
    });
    if (!binding) return [];
    const criteria = binding.criteria.filter((criterion) =>
      SUPPORTED_VERIFIERS.has(criterion.verifierKind),
    );
    if (!criteria.length) return [];
    const persistedRevision = this.store.readFinalArtifactRevision(input.runId);
    const preflightIssue = bindingIssue(binding, input, persistedRevision);
    const artifactRevision =
      persistedRevision && /^[a-f0-9]{64}$/i.test(persistedRevision) ? persistedRevision : null;
    const records: ToolOutcomeEvidenceRecord[] = [];
    const results: ToolOutcomeEvidenceResult[] = [];
    const createdAt = new Date().toISOString();
    for (const criterion of criteria) {
      input.signal?.throwIfAborted();
      const evaluation = evaluateCriterion({
        store: this.store,
        binding,
        criterion,
        sessionId: input.sessionId,
        runId: input.runId,
        artifactRevision,
        preflightIssue,
      });
      records.push({
        goalId: binding.goalId,
        criterionId: criterion.id,
        criterionRevision: criterion.revision,
        sessionId: input.sessionId,
        runId: input.runId,
        goalRevision: binding.goalRevision,
        acceptanceContractSha256: binding.acceptanceContractSha256,
        sourceRef: evaluation.sourceRef,
        artifactRevision,
        verdict: evaluation.verdict,
        summary: evaluation.summary,
        createdAt,
      });
      results.push({
        criterionId: criterion.id,
        criterionRevision: criterion.revision,
        verifierKind: criterion.verifierKind,
        sourceRef: evaluation.sourceRef,
        verdict: evaluation.verdict,
        summary: evaluation.summary,
      });
    }
    this.store.persist(records);
    return results;
  }
}
