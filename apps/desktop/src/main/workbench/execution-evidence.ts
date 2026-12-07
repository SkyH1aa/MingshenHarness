import { createHash } from "node:crypto";
import {
  type CreatePlanSnapshotInput,
  type CreateRunPlanBindingInput,
  type CreateTeamMemberBindingInput,
  PLAN_SNAPSHOT_FINGERPRINT_VERSION,
  type PlanSnapshot,
  type PlanSnapshotStep,
  type RunPlanBinding,
  type TeamMemberBinding,
  type TeamMemberBindingOutcome,
  type TeamMemberBindingState,
  type TeamMemberCompletionEvaluation,
} from "../../shared/execution-evidence";

const MAX_ID_CHARS = 240;
const MAX_TEXT_CHARS = 16_000;
const MAX_REASON_CHARS = 4_000;
const MAX_RESULT_REF_CHARS = 4_000;
const FINGERPRINT_PATTERN = /^[a-f0-9]{64}$/;
const PLAN_STEP_STATUSES = new Set(["pending", "in_progress", "completed", "cancelled"]);
const PLAN_STEP_PRIORITIES = new Set(["high", "medium", "low"]);

export type ExecutionEvidenceErrorCode =
  | "invalid"
  | "fingerprint_mismatch"
  | "binding_conflict"
  | "snapshot_missing"
  | "transition_invalid"
  | "version_conflict"
  | "team_binding_conflict"
  | "team_dispatch_replay"
  | "team_completion_blocked";

export class ExecutionEvidenceError extends Error {
  constructor(
    readonly code: ExecutionEvidenceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ExecutionEvidenceError";
  }
}

export interface TeamMemberBindingTransitionInput {
  expectedVersion: number;
  state: Extract<TeamMemberBindingState, "dispatched" | "child_started" | "settled">;
  at: string;
  childSessionId?: string;
  childRunId?: string;
  outcome?: TeamMemberBindingOutcome;
  resultRef?: string | null;
  reason?: string | null;
}

export interface TeamMemberBindingUnknownInput {
  expectedVersion: number;
  at: string;
  reason: string;
}

interface PlanSnapshotFingerprintPayload {
  fingerprintVersion: typeof PLAN_SNAPSHOT_FINGERPRINT_VERSION;
  id: string;
  sessionId: string;
  generation: number;
  revision: number;
  steps: PlanSnapshotStep[];
  createdAt: string;
}

function fail(code: ExecutionEvidenceErrorCode, message: string): never {
  throw new ExecutionEvidenceError(code, message);
}

function text(value: unknown, name: string, maximum: number, required = true): string {
  if (typeof value !== "string" || value.includes("\u0000"))
    return fail("invalid", `${name} must be text without null characters.`);
  const normalized = value.trim();
  if ((required && !normalized) || normalized.length > maximum)
    return fail("invalid", `${name} must contain ${required ? "1" : "0"}-${maximum} characters.`);
  return normalized;
}

function id(value: unknown, name: string): string {
  return text(value, name, MAX_ID_CHARS);
}

function timestamp(value: unknown, name: string): string {
  const normalized = text(value, name, 80);
  const parsed = Date.parse(normalized);
  if (!Number.isFinite(parsed)) return fail("invalid", `${name} must be an ISO timestamp.`);
  return new Date(parsed).toISOString();
}

function positiveInteger(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1)
    return fail("invalid", `${name} must be a positive integer.`);
  return Number(value);
}

function nonNegativeInteger(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0)
    return fail("invalid", `${name} must be a non-negative integer.`);
  return Number(value);
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function freezeSnapshot(snapshot: PlanSnapshot): PlanSnapshot {
  const steps = snapshot.steps.map((step) =>
    Object.freeze({
      ...step,
      dependsOn: Object.freeze([...step.dependsOn]) as unknown as readonly string[],
    }),
  );
  return Object.freeze({
    ...snapshot,
    steps: Object.freeze(steps) as unknown as readonly PlanSnapshotStep[],
  });
}

function normalizeSteps(input: readonly PlanSnapshotStep[]): PlanSnapshotStep[] {
  if (!Array.isArray(input)) return fail("invalid", "Plan snapshot steps must be an array.");
  const source: readonly PlanSnapshotStep[] = input;
  const seen = new Set<string>();
  const normalized = source.map((step) => {
    const stepId = id(step.id, "Plan step ID");
    if (seen.has(stepId))
      return fail("invalid", `Plan snapshot step IDs must be unique (${stepId}).`);
    seen.add(stepId);
    if (!PLAN_STEP_STATUSES.has(step.status))
      return fail("invalid", `Plan step ${stepId} has an unsupported status.`);
    if (!PLAN_STEP_PRIORITIES.has(step.priority))
      return fail("invalid", `Plan step ${stepId} has an unsupported priority.`);
    if (!Array.isArray(step.dependsOn))
      return fail("invalid", `Plan step ${stepId} dependencies must be an array.`);
    const dependencies = [
      ...new Set(step.dependsOn.map((dependency) => id(dependency, "Plan dependency ID"))),
    ].sort();
    if (dependencies.includes(stepId))
      return fail("invalid", `Plan step ${stepId} cannot depend on itself.`);
    return {
      id: stepId,
      content: text(step.content, "Plan step content", MAX_TEXT_CHARS),
      status: step.status,
      priority: step.priority,
      dependsOn: dependencies,
      updatedAt: timestamp(step.updatedAt, "Plan step updatedAt"),
    } satisfies PlanSnapshotStep;
  });
  for (const step of normalized) {
    for (const dependency of step.dependsOn)
      if (!seen.has(dependency))
        fail("invalid", `Plan step ${step.id} references missing dependency ${dependency}.`);
  }
  return normalized;
}

function snapshotPayload(snapshot: PlanSnapshot): PlanSnapshotFingerprintPayload {
  if (snapshot.fingerprintVersion !== PLAN_SNAPSHOT_FINGERPRINT_VERSION)
    return fail("invalid", "Plan snapshot fingerprint version is unsupported.");
  return {
    fingerprintVersion: PLAN_SNAPSHOT_FINGERPRINT_VERSION,
    id: id(snapshot.id, "Plan snapshot ID"),
    sessionId: id(snapshot.sessionId, "Plan snapshot session ID"),
    generation: positiveInteger(snapshot.generation, "Plan generation"),
    revision: nonNegativeInteger(snapshot.revision, "Plan revision"),
    steps: normalizeSteps(snapshot.steps),
    createdAt: timestamp(snapshot.createdAt, "Plan snapshot createdAt"),
  };
}

export function planSnapshotFingerprint(
  input:
    | Omit<PlanSnapshot, "fingerprint">
    | Omit<CreatePlanSnapshotInput, never>
    | PlanSnapshotFingerprintPayload,
): string {
  const payload = snapshotPayload({
    ...input,
    fingerprintVersion: PLAN_SNAPSHOT_FINGERPRINT_VERSION,
    fingerprint: "",
    steps: normalizeSteps(input.steps),
  });
  return digest(JSON.stringify(payload));
}

export function createPlanSnapshot(input: CreatePlanSnapshotInput): PlanSnapshot {
  const payload = snapshotPayload({
    ...input,
    fingerprintVersion: PLAN_SNAPSHOT_FINGERPRINT_VERSION,
    fingerprint: "",
  });
  return freezeSnapshot({
    ...payload,
    fingerprint: digest(JSON.stringify(payload)),
  });
}

export function verifyPlanSnapshot(snapshot: PlanSnapshot): PlanSnapshot {
  const payload = snapshotPayload(snapshot);
  if (typeof snapshot.fingerprint !== "string" || !FINGERPRINT_PATTERN.test(snapshot.fingerprint))
    return fail("invalid", "Plan snapshot fingerprint must be lowercase SHA-256.");
  const expected = digest(JSON.stringify(payload));
  if (snapshot.fingerprint !== expected)
    return fail(
      "fingerprint_mismatch",
      `Plan snapshot ${payload.id} failed its content fingerprint check.`,
    );
  return freezeSnapshot({ ...payload, fingerprint: expected });
}

export function createRunPlanBinding(
  snapshot: PlanSnapshot,
  input: CreateRunPlanBindingInput,
): RunPlanBinding {
  const verified = verifyPlanSnapshot(snapshot);
  const sessionId = id(input.sessionId, "Run plan session ID");
  if (sessionId !== verified.sessionId)
    return fail(
      "binding_conflict",
      "The run plan binding session does not match the frozen plan snapshot.",
    );
  return Object.freeze({
    id: id(input.id, "Run plan binding ID"),
    runId: id(input.runId, "Run ID"),
    sessionId,
    ownerSessionId: id(input.ownerSessionId, "Run plan owner session ID"),
    snapshotId: verified.id,
    snapshotFingerprint: verified.fingerprint,
    generation: verified.generation,
    revision: verified.revision,
    createdAt: timestamp(input.createdAt, "Run plan binding createdAt"),
  });
}

function sameRunPlanBinding(left: RunPlanBinding, right: RunPlanBinding): boolean {
  return (
    left.id === right.id &&
    left.runId === right.runId &&
    left.sessionId === right.sessionId &&
    left.ownerSessionId === right.ownerSessionId &&
    left.snapshotId === right.snapshotId &&
    left.snapshotFingerprint === right.snapshotFingerprint &&
    left.generation === right.generation &&
    left.revision === right.revision &&
    left.createdAt === right.createdAt
  );
}

/**
 * Returns a new immutable-in-practice history. Exact retries are idempotent;
 * conflicting IDs and duplicate run/snapshot pairs are rejected.
 */
export function appendRunPlanBinding(
  bindings: readonly RunPlanBinding[],
  binding: RunPlanBinding,
): readonly RunPlanBinding[] {
  if (!Array.isArray(bindings)) return fail("invalid", "Run plan bindings must be an array.");
  const normalizedBinding = Object.freeze({
    id: id(binding.id, "Run plan binding ID"),
    runId: id(binding.runId, "Run ID"),
    sessionId: id(binding.sessionId, "Run plan session ID"),
    ownerSessionId: id(binding.ownerSessionId, "Run plan owner session ID"),
    snapshotId: id(binding.snapshotId, "Plan snapshot ID"),
    snapshotFingerprint: text(binding.snapshotFingerprint, "Plan snapshot fingerprint", 64),
    generation: positiveInteger(binding.generation, "Plan generation"),
    revision: nonNegativeInteger(binding.revision, "Plan revision"),
    createdAt: timestamp(binding.createdAt, "Run plan binding createdAt"),
  });
  if (!FINGERPRINT_PATTERN.test(normalizedBinding.snapshotFingerprint))
    return fail("invalid", "Plan snapshot fingerprint must be lowercase SHA-256.");

  for (const existing of bindings) {
    if (existing.id === normalizedBinding.id) {
      if (sameRunPlanBinding(existing, normalizedBinding)) return bindings;
      return fail(
        "binding_conflict",
        `Run plan binding ${normalizedBinding.id} already exists with different content.`,
      );
    }
  }
  const forRun = bindings.filter((existing) => existing.runId === normalizedBinding.runId);
  if (
    forRun.some(
      (existing) =>
        existing.sessionId !== normalizedBinding.sessionId ||
        existing.ownerSessionId !== normalizedBinding.ownerSessionId,
    )
  )
    return fail(
      "binding_conflict",
      "One run cannot change its canonical or owner session across plan revisions.",
    );
  if (
    forRun.some(
      (existing) =>
        existing.snapshotId === normalizedBinding.snapshotId ||
        (existing.generation === normalizedBinding.generation &&
          existing.revision === normalizedBinding.revision),
    )
  )
    return fail(
      "binding_conflict",
      "The run already has a binding for this plan generation/revision.",
    );
  return Object.freeze([...bindings, normalizedBinding]) as readonly RunPlanBinding[];
}

export function planSnapshotMatchesBinding(
  snapshot: PlanSnapshot,
  binding: RunPlanBinding,
): boolean {
  let verified: PlanSnapshot;
  try {
    verified = verifyPlanSnapshot(snapshot);
  } catch (error) {
    if (error instanceof ExecutionEvidenceError) return false;
    throw error;
  }
  return (
    verified.id === binding.snapshotId &&
    verified.fingerprint === binding.snapshotFingerprint &&
    verified.sessionId === binding.sessionId &&
    verified.generation === binding.generation &&
    verified.revision === binding.revision
  );
}

/**
 * Resolves only exact, fingerprinted snapshot IDs. Revision-only fallback is
 * intentionally impossible, so a current plan cannot explain an old run.
 */
export function resolveRunPlanHistory(input: {
  runId: string;
  bindings: readonly RunPlanBinding[];
  snapshots: readonly PlanSnapshot[];
}): readonly PlanSnapshot[] {
  const runId = id(input.runId, "Run ID");
  if (!Array.isArray(input.bindings) || !Array.isArray(input.snapshots))
    return fail("invalid", "Run history and snapshots must be arrays.");
  const snapshots = new Map<string, PlanSnapshot>();
  for (const snapshot of input.snapshots) {
    const verified = verifyPlanSnapshot(snapshot);
    if (snapshots.has(verified.id))
      return fail("invalid", `Duplicate plan snapshot ID ${verified.id}.`);
    snapshots.set(verified.id, verified);
  }
  const resolved: PlanSnapshot[] = [];
  for (const binding of input.bindings.filter((item) => item.runId === runId)) {
    const snapshot = snapshots.get(binding.snapshotId);
    if (!snapshot)
      return fail(
        "snapshot_missing",
        `Run ${runId} references missing historical plan snapshot ${binding.snapshotId}.`,
      );
    if (!planSnapshotMatchesBinding(snapshot, binding))
      return fail(
        "fingerprint_mismatch",
        `Run ${runId} plan snapshot ${binding.snapshotId} does not match its binding.`,
      );
    resolved.push(snapshot);
  }
  return Object.freeze(resolved);
}

function nullableId(value: unknown, name: string): string | null {
  return value === null ? null : id(value, name);
}

function nullableText(value: unknown, name: string, maximum: number): string | null {
  return value === null ? null : text(value, name, maximum);
}

function assertTeamMemberBinding(binding: TeamMemberBinding): TeamMemberBinding {
  id(binding.id, "Team binding ID");
  id(binding.runId, "Team parent run ID");
  id(binding.memberId, "Team member ID");
  id(binding.callId, "Team call ID");
  const childSessionId = nullableId(binding.childSessionId, "Team child session ID");
  const childRunId = nullableId(binding.childRunId, "Team child run ID");
  const resultRef = nullableText(binding.resultRef, "Team result reference", MAX_RESULT_REF_CHARS);
  const reason = nullableText(binding.reason, "Team binding reason", MAX_REASON_CHARS);
  const version = positiveInteger(binding.version, "Team binding version");
  const createdAt = timestamp(binding.createdAt, "Team binding createdAt");
  const updatedAt = timestamp(binding.updatedAt, "Team binding updatedAt");
  if (Date.parse(updatedAt) < Date.parse(createdAt))
    return fail("invalid", "Team binding updatedAt cannot precede createdAt.");
  if (binding.state === "intent" || binding.state === "dispatched") {
    if (childSessionId !== null || childRunId !== null)
      return fail("invalid", "A pre-dispatch team binding cannot claim a child session or run.");
    if (binding.outcome !== null || resultRef !== null)
      return fail("invalid", "A pre-dispatch team binding cannot claim an outcome.");
    if (reason !== null)
      return fail("invalid", "Only an unknown team binding may carry a failure reason.");
  } else if (binding.state === "child_started") {
    if (!childSessionId || !childRunId)
      return fail("invalid", "A child_started team binding requires both child identities.");
    if (binding.outcome !== null || resultRef !== null)
      return fail("invalid", "A running team binding cannot claim a settled outcome.");
    if (reason !== null)
      return fail("invalid", "A running team binding cannot carry a terminal reason.");
  } else if (binding.state === "settled") {
    if (!childSessionId || !childRunId)
      return fail("invalid", "A settled team binding requires both child identities.");
    if (!binding.outcome)
      return fail("invalid", "A settled team binding requires a terminal outcome.");
    if (binding.outcome === "completed" || binding.outcome === "partial") {
      if (!resultRef)
        return fail("invalid", "A delivered team binding requires a durable result reference.");
      if (reason !== null)
        return fail("invalid", "A completed or partial binding cannot carry a failure reason.");
    } else if (!reason) {
      return fail("invalid", "A failed or cancelled team binding requires a factual reason.");
    }
  } else if (binding.state === "unknown") {
    if (!reason) return fail("invalid", "An unknown team binding requires a factual reason.");
    if (binding.outcome !== null || resultRef !== null)
      return fail("invalid", "An unknown team binding cannot claim a delivered outcome.");
    if ((childSessionId === null) !== (childRunId === null))
      return fail("invalid", "An unknown team binding cannot contain a partial child identity.");
  } else {
    return fail("invalid", "Team binding state is unsupported.");
  }
  return Object.freeze({
    id: binding.id,
    runId: binding.runId,
    memberId: binding.memberId,
    callId: binding.callId,
    childSessionId,
    childRunId,
    state: binding.state,
    outcome: binding.outcome,
    resultRef,
    reason,
    version,
    createdAt,
    updatedAt,
  });
}

export function createTeamMemberBinding(input: CreateTeamMemberBindingInput): TeamMemberBinding {
  const createdAt = timestamp(input.createdAt, "Team binding createdAt");
  return Object.freeze({
    id: id(input.id, "Team binding ID"),
    runId: id(input.runId, "Team parent run ID"),
    memberId: id(input.memberId, "Team member ID"),
    callId: id(input.callId, "Team call ID"),
    childSessionId: null,
    childRunId: null,
    state: "intent",
    outcome: null,
    resultRef: null,
    reason: null,
    version: 1,
    createdAt,
    updatedAt: createdAt,
  });
}

export function transitionTeamMemberBinding(
  current: TeamMemberBinding,
  input: TeamMemberBindingTransitionInput,
): TeamMemberBinding {
  const verified = assertTeamMemberBinding(current);
  const expectedVersion = positiveInteger(input.expectedVersion, "Expected team binding version");
  if (verified.version !== expectedVersion)
    return fail(
      "version_conflict",
      `Team binding changed after inspection (expected ${expectedVersion}, found ${verified.version}).`,
    );
  const at = timestamp(input.at, "Team binding transition time");
  if (Date.parse(at) < Date.parse(verified.updatedAt))
    return fail("invalid", "Team binding transition time cannot move backwards.");

  let childSessionId = verified.childSessionId;
  let childRunId = verified.childRunId;
  let outcome = verified.outcome;
  let resultRef = verified.resultRef;
  let reason = verified.reason;

  if (verified.state === "intent" && input.state === "dispatched") {
    if (input.childSessionId !== undefined || input.childRunId !== undefined)
      return fail(
        "transition_invalid",
        "A dispatch receipt is not a child run and cannot set child identities.",
      );
  } else if (verified.state === "dispatched" && input.state === "child_started") {
    childSessionId = id(input.childSessionId, "Team child session ID");
    childRunId = id(input.childRunId, "Team child run ID");
  } else if (verified.state === "child_started" && input.state === "settled") {
    if (!input.outcome) return fail("transition_invalid", "Settlement requires an outcome.");
    outcome = input.outcome;
    resultRef = nullableText(
      input.resultRef ?? null,
      "Team result reference",
      MAX_RESULT_REF_CHARS,
    );
    reason = nullableText(input.reason ?? null, "Team binding reason", MAX_REASON_CHARS);
  } else {
    return fail(
      "transition_invalid",
      `Team binding transition ${verified.state} → ${input.state} is not allowed.`,
    );
  }

  return assertTeamMemberBinding({
    ...verified,
    childSessionId,
    childRunId,
    state: input.state,
    outcome,
    resultRef,
    reason,
    version: verified.version + 1,
    updatedAt: at,
  });
}

/**
 * Unknown is terminal on purpose. Recovery must inspect persisted evidence and
 * create a new turn; it may not silently resume the same uncertain dispatch.
 */
export function markTeamMemberBindingUnknown(
  current: TeamMemberBinding,
  input: TeamMemberBindingUnknownInput,
): TeamMemberBinding {
  const verified = assertTeamMemberBinding(current);
  const expectedVersion = positiveInteger(input.expectedVersion, "Expected team binding version");
  if (verified.version !== expectedVersion)
    return fail(
      "version_conflict",
      `Team binding changed after inspection (expected ${expectedVersion}, found ${verified.version}).`,
    );
  if (verified.state === "settled" || verified.state === "unknown")
    return fail(
      "transition_invalid",
      `Team binding state ${verified.state} cannot become unknown.`,
    );
  const at = timestamp(input.at, "Team binding unknown time");
  if (Date.parse(at) < Date.parse(verified.updatedAt))
    return fail("invalid", "Team binding transition time cannot move backwards.");
  return assertTeamMemberBinding({
    ...verified,
    state: "unknown",
    outcome: null,
    resultRef: null,
    reason: text(input.reason, "Team binding unknown reason", MAX_REASON_CHARS),
    version: verified.version + 1,
    updatedAt: at,
  });
}

/**
 * Validates call, member, child session and child run one-to-one identities.
 */
export function validateTeamMemberBindings(
  bindings: readonly TeamMemberBinding[],
): readonly TeamMemberBinding[] {
  if (!Array.isArray(bindings)) return fail("invalid", "Team bindings must be an array.");
  const memberKeys = new Set<string>();
  const bindingIds = new Set<string>();
  const callIds = new Set<string>();
  const childSessions = new Set<string>();
  const childRuns = new Set<string>();
  const normalized = bindings.map(assertTeamMemberBinding);
  for (const binding of normalized) {
    const memberKey = `${binding.runId}\u0000${binding.memberId}`;
    for (const [set, key, name] of [
      [bindingIds, binding.id, "binding ID"],
      [memberKeys, memberKey, "run/member pair"],
      [callIds, binding.callId, "call ID"],
    ] as const) {
      if (set.has(key))
        return fail(
          "team_binding_conflict",
          `Duplicate team ${name}: ${key.replace("\u0000", "/")}.`,
        );
      set.add(key);
    }
    if (binding.childSessionId) {
      if (childSessions.has(binding.childSessionId))
        return fail(
          "team_binding_conflict",
          `Child session ${binding.childSessionId} is bound to more than one team member.`,
        );
      childSessions.add(binding.childSessionId);
    }
    if (binding.childRunId) {
      if (childRuns.has(binding.childRunId))
        return fail(
          "team_binding_conflict",
          `Child run ${binding.childRunId} is bound to more than one team member.`,
        );
      childRuns.add(binding.childRunId);
    }
  }
  return Object.freeze(normalized);
}

/**
 * Any persisted binding, including intent, is evidence that dispatch may have
 * happened. Only a member with no binding may begin a new dispatch.
 */
export function teamMemberMayStartDispatch(
  bindings: readonly TeamMemberBinding[],
  runId: string,
  memberId: string,
): boolean {
  const normalizedRunId = id(runId, "Team parent run ID");
  const normalizedMemberId = id(memberId, "Team member ID");
  return !validateTeamMemberBindings(bindings).some(
    (binding) => binding.runId === normalizedRunId && binding.memberId === normalizedMemberId,
  );
}

export function assertTeamMemberMayStartDispatch(
  bindings: readonly TeamMemberBinding[],
  runId: string,
  memberId: string,
): void {
  if (!teamMemberMayStartDispatch(bindings, runId, memberId))
    fail(
      "team_dispatch_replay",
      `Team member ${memberId} already has a dispatch binding under run ${runId}.`,
    );
}

/**
 * Delivery requires every bound member to settle as completed with a durable
 * result reference. Partial/failed/cancelled/unknown outcomes remain visible as
 * blockers for the parent completion receipt.
 */
export function evaluateTeamRunCompletion(
  bindings: readonly TeamMemberBinding[],
  runId: string,
): TeamMemberCompletionEvaluation {
  const normalizedRunId = id(runId, "Team parent run ID");
  const normalized = validateTeamMemberBindings(bindings).filter(
    (binding) => binding.runId === normalizedRunId,
  );
  const blockers: string[] = [];
  if (normalized.length === 0) blockers.push("TEAM_MEMBERS_NOT_BOUND");
  for (const binding of normalized) {
    if (binding.state === "unknown") {
      blockers.push(`TEAM_MEMBER_UNKNOWN:${binding.memberId}`);
    } else if (binding.state !== "settled") {
      blockers.push(`TEAM_MEMBER_UNSETTLED:${binding.memberId}:${binding.state}`);
    } else if (binding.outcome !== "completed") {
      blockers.push(`TEAM_MEMBER_NOT_DELIVERED:${binding.memberId}:${binding.outcome}`);
    } else if (!binding.resultRef) {
      blockers.push(`TEAM_MEMBER_RESULT_MISSING:${binding.memberId}`);
    }
  }
  return Object.freeze({
    readyForDelivered: blockers.length === 0,
    blockers: Object.freeze(blockers) as unknown as string[],
  });
}

export function cloneExecutionEvidence<T>(value: T): T {
  return clone(value);
}
