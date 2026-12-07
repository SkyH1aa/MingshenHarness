import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { MAX_AGENT_TEAM_MEMBERS } from "../../shared/agent-team";
import type { PlanSnapshot, RunPlanBinding } from "../../shared/execution-evidence";
import {
  ExecutionEvidenceError,
  planSnapshotMatchesBinding,
  resolveRunPlanHistory,
  verifyPlanSnapshot,
} from "./execution-evidence";

type Row = Record<string, unknown>;

const FINGERPRINT_PATTERN = /^[a-f0-9]{64}$/;
const PERSISTED_TEAM_STATES = new Set<PersistedTeamMemberState>([
  "intent",
  "dispatched",
  "child_started",
  "settled",
  "unknown",
  "failed",
  "cancelled",
]);

export type SqliteExecutionEvidenceErrorCode =
  | "invalid"
  | "not_found"
  | "conflict"
  | "version_conflict"
  | "transition_invalid"
  | "fingerprint_mismatch"
  | "corrupt_row";

export class SqliteExecutionEvidenceStoreError extends Error {
  constructor(
    readonly code: SqliteExecutionEvidenceErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "SqliteExecutionEvidenceStoreError";
  }
}

export interface InsertRunPlanBindingInput {
  id: string;
  runId: string;
  ownerSessionId: string;
  snapshotId: string;
  reason: string;
  createdAt: string;
  /** Omit to allocate the next sequence atomically for this run. */
  bindingSequence?: number;
}

export interface StoredRunPlanBinding {
  binding: RunPlanBinding;
  bindingSequence: number;
  reason: string;
}

export type PersistedTeamMemberState =
  | "intent"
  | "dispatched"
  | "child_started"
  | "settled"
  | "unknown"
  | "failed"
  | "cancelled";

export interface InsertTeamMemberBindingInput {
  id: string;
  parentRunId: string;
  parentSessionId: string;
  teamId: string;
  teamRevision: number;
  memberId: string;
  wave: number;
  dispatchAttemptId: string;
  callId: string;
  spawnInputSha256: string;
  spawnCallMessageId?: string | null;
  createdAt: string;
}

export interface StoredTeamMemberBinding {
  id: string;
  parentRunId: string;
  parentSessionId: string;
  teamId: string;
  teamRevision: number;
  memberId: string;
  wave: number;
  dispatchAttemptId: string;
  callId: string;
  childSessionId: string | null;
  childRunId: string | null;
  spawnInputSha256: string;
  spawnCallMessageId: string | null;
  spawnResultMessageId: string | null;
  resultMessageId: string | null;
  state: PersistedTeamMemberState;
  stateVersion: number;
  result: unknown | null;
  createdAt: string;
  updatedAt: string;
}

export interface TransitionTeamMemberBindingInput {
  id: string;
  expectedVersion: number;
  state: Exclude<PersistedTeamMemberState, "intent">;
  updatedAt: string;
  childSessionId?: string | null;
  childRunId?: string | null;
  spawnCallMessageId?: string | null;
  spawnResultMessageId?: string | null;
  resultMessageId?: string | null;
  result?: unknown;
}

interface RuntimeRow extends Row {
  id: string;
  session_id: string;
  status: string;
}

interface SessionRow extends Row {
  id: string;
  parent_session_id: string | null;
}

interface MessageRow extends Row {
  id: string;
  session_id: string;
  role: string;
  parts_json: string;
}

function fail(code: SqliteExecutionEvidenceErrorCode, message: string, cause?: unknown): never {
  throw new SqliteExecutionEvidenceStoreError(
    code,
    message,
    cause === undefined ? undefined : { cause },
  );
}

function text(value: unknown, name: string, maximum = 16_000): string {
  if (typeof value !== "string" || value.includes("\u0000"))
    return fail("invalid", `${name} must be text without null characters.`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maximum)
    return fail("invalid", `${name} must contain 1-${maximum} characters.`);
  return normalized;
}

function nullableText(value: unknown, name: string, maximum = 16_000): string | null {
  return value === null || value === undefined ? null : text(value, name, maximum);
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

function timestamp(value: unknown, name: string): string {
  const normalized = text(value, name, 80);
  const parsed = Date.parse(normalized);
  if (!Number.isFinite(parsed)) return fail("invalid", `${name} must be an ISO timestamp.`);
  return new Date(parsed).toISOString();
}

function fingerprint(value: unknown, name: string): string {
  const normalized = text(value, name, 64);
  if (!FINGERPRINT_PATTERN.test(normalized))
    return fail("invalid", `${name} must be lowercase SHA-256.`);
  return normalized;
}

function parseResultJson(value: unknown): unknown | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return fail("corrupt_row", "Team result JSON is not text.");
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed === null) return fail("invalid", "Team terminal result cannot be JSON null.");
    return parsed;
  } catch (error) {
    if (error instanceof SqliteExecutionEvidenceStoreError) throw error;
    return fail("corrupt_row", "Team result JSON is damaged.", error);
  }
}

function serializeResult(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  try {
    const serialized = JSON.stringify(value);
    if (!serialized || serialized === "null")
      return fail("invalid", "Team terminal result must be a non-null JSON value.");
    return serialized;
  } catch (error) {
    return fail("invalid", "Team terminal result must be JSON serializable.", error);
  }
}

function withSavepoint<T>(database: DatabaseSync, work: () => T): T {
  const name = `execution_evidence_${randomUUID().replaceAll("-", "")}`;
  database.exec(`savepoint ${name}`);
  try {
    const result = work();
    database.exec(`release ${name}`);
    return result;
  } catch (error) {
    try {
      database.exec(`rollback to ${name}; release ${name}`);
    } catch {
      // Preserve the original operation failure.
    }
    throw error;
  }
}

function isConstraintError(error: unknown): boolean {
  return error instanceof Error && /constraint|unique|foreign key/i.test(error.message);
}

/**
 * SQLite authority for immutable plan snapshots, append-only run plan bindings
 * and CAS-governed Agent Team member bindings.
 *
 * Snapshot and run-plan rows intentionally expose no update/delete methods.
 * Team bindings expose no delete operation either: an uncertain dispatch remains
 * durable audit evidence and must block replay of the same member/wave.
 */
export class SqliteExecutionEvidenceStore {
  constructor(private readonly database: DatabaseSync) {}

  insertPlanSnapshot(snapshot: PlanSnapshot): PlanSnapshot {
    const verified = verifyPlanSnapshot(snapshot);
    const existing = this.getPlanSnapshot(verified.id);
    if (existing) {
      if (this.sameSnapshot(existing, verified)) return existing;
      fail(
        "conflict",
        `Plan snapshot ${verified.id} already exists with different immutable content.`,
      );
    }

    const canonical = JSON.stringify(verified);
    try {
      this.database
        .prepare(
          `insert into plan_snapshots (
             id, session_id, generation, revision, canonical_plan_json,
             snapshot_sha256, created_at
           ) values (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          verified.id,
          verified.sessionId,
          verified.generation,
          verified.revision,
          canonical,
          verified.fingerprint,
          verified.createdAt,
        );
    } catch (error) {
      const raced = this.getPlanSnapshot(verified.id);
      if (raced && this.sameSnapshot(raced, verified)) return raced;
      if (isConstraintError(error))
        fail(
          "conflict",
          `Plan session ${verified.sessionId} already has revision ${verified.revision} at generation ${verified.generation}.`,
          error,
        );
      throw error;
    }
    return verified;
  }

  getPlanSnapshot(id: string): PlanSnapshot | null {
    const snapshotId = text(id, "Plan snapshot ID", 240);
    const row = this.database
      .prepare("select * from plan_snapshots where id = ?")
      .get(snapshotId) as Row | undefined;
    if (!row) return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(String(row.canonical_plan_json ?? ""));
    } catch (error) {
      return fail("corrupt_row", `Plan snapshot ${snapshotId} contains invalid JSON.`, error);
    }
    if (!parsed || typeof parsed !== "object")
      return fail("corrupt_row", `Plan snapshot ${snapshotId} JSON is not an object.`);

    let verified: PlanSnapshot;
    try {
      verified = verifyPlanSnapshot(parsed as PlanSnapshot);
    } catch (error) {
      if (error instanceof ExecutionEvidenceError)
        return fail(
          "fingerprint_mismatch",
          `Plan snapshot ${snapshotId} failed immutable content validation.`,
          error,
        );
      throw error;
    }
    if (
      verified.id !== snapshotId ||
      verified.sessionId !== row.session_id ||
      verified.generation !== row.generation ||
      verified.revision !== row.revision ||
      verified.fingerprint !== row.snapshot_sha256 ||
      verified.createdAt !== row.created_at ||
      JSON.stringify(verified) !== row.canonical_plan_json
    )
      return fail(
        "corrupt_row",
        `Plan snapshot ${snapshotId} columns do not match their canonical content.`,
      );
    return verified;
  }

  listPlanSnapshots(sessionId: string): PlanSnapshot[] {
    const normalizedSessionId = text(sessionId, "Plan snapshot session ID", 240);
    const rows = this.database
      .prepare(
        `select id from plan_snapshots
         where session_id = ?
         order by generation asc, revision asc, created_at asc`,
      )
      .all(normalizedSessionId) as Array<{ id?: unknown }>;
    return rows.map((row) => {
      const snapshot = this.getPlanSnapshot(String(row.id ?? ""));
      if (!snapshot)
        return fail("corrupt_row", "A listed plan snapshot disappeared while it was read.");
      return snapshot;
    });
  }

  insertRunPlanBinding(input: InsertRunPlanBindingInput): StoredRunPlanBinding {
    return withSavepoint(this.database, () => {
      const bindingId = text(input.id, "Run plan binding ID", 240);
      const runId = text(input.runId, "Runtime run ID", 240);
      const ownerSessionId = text(input.ownerSessionId, "Run plan owner session ID", 240);
      const snapshotId = text(input.snapshotId, "Plan snapshot ID", 240);
      const reason = text(input.reason, "Run plan binding reason", 4_000);
      const createdAt = timestamp(input.createdAt, "Run plan binding createdAt");
      const existing = this.getRunPlanBinding(bindingId);
      if (existing) {
        if (
          existing.binding.runId === runId &&
          existing.binding.ownerSessionId === ownerSessionId &&
          existing.binding.snapshotId === snapshotId &&
          existing.reason === reason &&
          existing.binding.createdAt === createdAt &&
          (input.bindingSequence === undefined ||
            existing.bindingSequence === input.bindingSequence)
        )
          return existing;
        return fail(
          "conflict",
          `Run plan binding ${bindingId} already exists with different content.`,
        );
      }

      const snapshot = this.requirePlanSnapshot(snapshotId);
      const run = this.requireRuntimeRun(runId);
      if (run.session_id !== ownerSessionId)
        return fail(
          "invalid",
          `Runtime run ${runId} belongs to session ${run.session_id}, not ${ownerSessionId}.`,
        );
      const owner = this.requireSession(ownerSessionId);
      if (owner.id !== snapshot.sessionId && owner.parent_session_id !== snapshot.sessionId)
        return fail(
          "invalid",
          "A run plan binding owner must be the canonical plan session or its direct child.",
        );

      const existingForRun = this.listRunPlanBindings(runId);
      if (
        existingForRun.some(
          (item) =>
            item.binding.sessionId !== snapshot.sessionId ||
            item.binding.ownerSessionId !== ownerSessionId,
        )
      )
        return fail(
          "conflict",
          "One run cannot change its canonical or owner session across plan revisions.",
        );
      if (
        existingForRun.some(
          (item) =>
            item.binding.snapshotId === snapshot.id ||
            (item.binding.generation === snapshot.generation &&
              item.binding.revision === snapshot.revision),
        )
      )
        return fail("conflict", "The run already has a binding for this plan generation/revision.");

      const bindingSequence =
        input.bindingSequence === undefined
          ? existingForRun.reduce((maximum, item) => Math.max(maximum, item.bindingSequence), 0) + 1
          : positiveInteger(input.bindingSequence, "Run plan binding sequence");
      const binding = Object.freeze({
        id: bindingId,
        runId,
        sessionId: snapshot.sessionId,
        ownerSessionId,
        snapshotId: snapshot.id,
        snapshotFingerprint: snapshot.fingerprint,
        generation: snapshot.generation,
        revision: snapshot.revision,
        createdAt,
      } satisfies RunPlanBinding);

      try {
        this.database
          .prepare(
            `insert into run_plan_bindings (
               id, run_id, owner_session_id, plan_session_id, snapshot_id,
               binding_seq, reason, created_at
             ) values (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            binding.id,
            binding.runId,
            binding.ownerSessionId,
            binding.sessionId,
            binding.snapshotId,
            bindingSequence,
            reason,
            binding.createdAt,
          );
      } catch (error) {
        if (isConstraintError(error))
          fail(
            "conflict",
            `Run plan binding ${bindingId} conflicts with an existing identity or sequence.`,
            error,
          );
        throw error;
      }
      const stored = this.getRunPlanBinding(bindingId);
      if (!stored) return fail("corrupt_row", "Run plan binding was not readable after insert.");
      return stored;
    });
  }

  getRunPlanBinding(id: string): StoredRunPlanBinding | null {
    const bindingId = text(id, "Run plan binding ID", 240);
    const row = this.database
      .prepare(
        `select rpb.*, ps.session_id as snapshot_session_id,
                ps.generation as plan_generation, ps.revision as plan_revision,
                ps.snapshot_sha256
         from run_plan_bindings rpb
         join plan_snapshots ps on ps.id = rpb.snapshot_id
         where rpb.id = ?`,
      )
      .get(bindingId) as Row | undefined;
    if (!row) return null;
    const snapshot = this.requirePlanSnapshot(String(row.snapshot_id ?? ""));
    const binding = Object.freeze({
      id: text(row.id, "Run plan binding ID", 240),
      runId: text(row.run_id, "Runtime run ID", 240),
      sessionId: text(row.plan_session_id, "Plan session ID", 240),
      ownerSessionId: text(row.owner_session_id, "Run plan owner session ID", 240),
      snapshotId: text(row.snapshot_id, "Plan snapshot ID", 240),
      snapshotFingerprint: fingerprint(row.snapshot_sha256, "Plan snapshot fingerprint"),
      generation: nonNegativeInteger(row.plan_generation, "Plan generation"),
      revision: nonNegativeInteger(row.plan_revision, "Plan revision"),
      createdAt: timestamp(row.created_at, "Run plan binding createdAt"),
    } satisfies RunPlanBinding);
    if (
      binding.id !== bindingId ||
      row.snapshot_session_id !== snapshot.sessionId ||
      !planSnapshotMatchesBinding(snapshot, binding)
    )
      return fail(
        "corrupt_row",
        `Run plan binding ${bindingId} does not identify its exact frozen plan snapshot.`,
      );
    return Object.freeze({
      binding,
      bindingSequence: positiveInteger(row.binding_seq, "Run plan binding sequence"),
      reason: text(row.reason, "Run plan binding reason", 4_000),
    });
  }

  listRunPlanBindings(runId: string): StoredRunPlanBinding[] {
    const normalizedRunId = text(runId, "Runtime run ID", 240);
    const rows = this.database
      .prepare(
        `select id from run_plan_bindings
         where run_id = ?
         order by binding_seq asc, created_at asc`,
      )
      .all(normalizedRunId) as Array<{ id?: unknown }>;
    return rows.map((row) => {
      const binding = this.getRunPlanBinding(String(row.id ?? ""));
      if (!binding)
        return fail("corrupt_row", "A listed run plan binding disappeared while it was read.");
      return binding;
    });
  }

  resolveRunPlanHistory(runId: string): readonly PlanSnapshot[] {
    const bindings = this.listRunPlanBindings(runId);
    const snapshots = bindings.map((item) => this.requirePlanSnapshot(item.binding.snapshotId));
    return resolveRunPlanHistory({
      runId,
      bindings: bindings.map((item) => item.binding),
      snapshots,
    });
  }

  insertTeamMemberBinding(input: InsertTeamMemberBindingInput): StoredTeamMemberBinding {
    return withSavepoint(this.database, () => this.insertTeamMemberBindingInternal(input));
  }

  private insertTeamMemberBindingInternal(
    input: InsertTeamMemberBindingInput,
  ): StoredTeamMemberBinding {
    const id = text(input.id, "Team binding ID", 240);
    const parentRunId = text(input.parentRunId, "Team parent run ID", 240);
    const parentSessionId = text(input.parentSessionId, "Team parent session ID", 240);
    const teamId = text(input.teamId, "Team ID", 240);
    const teamRevision = positiveInteger(input.teamRevision, "Team revision");
    const memberId = text(input.memberId, "Team member ID", 240);
    const wave = nonNegativeInteger(input.wave, "Team member wave");
    const dispatchAttemptId = text(input.dispatchAttemptId, "Dispatch attempt ID", 240);
    const callId = text(input.callId, "Team call ID", 240);
    const spawnInputSha256 = fingerprint(input.spawnInputSha256, "Spawn input fingerprint");
    const spawnCallMessageId = nullableText(input.spawnCallMessageId, "Spawn call message ID", 240);
    const createdAt = timestamp(input.createdAt, "Team binding createdAt");
    const parentRun = this.requireRuntimeRun(parentRunId);
    if (parentRun.session_id !== parentSessionId)
      return fail(
        "invalid",
        `Team parent run ${parentRunId} belongs to session ${parentRun.session_id}, not ${parentSessionId}.`,
      );
    this.requireSession(parentSessionId);
    this.assertTeamRunSnapshot({
      parentRunId,
      parentSessionId,
      teamId,
      teamRevision,
      memberId,
    });

    const existing = this.getTeamMemberBinding(id);
    if (existing) {
      if (
        existing.parentRunId === parentRunId &&
        existing.parentSessionId === parentSessionId &&
        existing.teamId === teamId &&
        existing.teamRevision === teamRevision &&
        existing.memberId === memberId &&
        existing.wave === wave &&
        existing.dispatchAttemptId === dispatchAttemptId &&
        existing.callId === callId &&
        existing.spawnInputSha256 === spawnInputSha256 &&
        existing.spawnCallMessageId === spawnCallMessageId &&
        existing.createdAt === createdAt
      )
        return existing;
      return fail(
        "conflict",
        `Team binding ${id} already exists with different immutable dispatch identity.`,
      );
    }

    try {
      this.database
        .prepare(
          `insert into team_member_bindings (
             id, parent_run_id, parent_session_id, team_id, team_revision,
             member_id, wave, dispatch_attempt_id, call_id, spawn_input_sha256,
             spawn_call_message_id, state, state_version, created_at, updated_at
           ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'intent', 1, ?, ?)`,
        )
        .run(
          id,
          parentRunId,
          parentSessionId,
          teamId,
          teamRevision,
          memberId,
          wave,
          dispatchAttemptId,
          callId,
          spawnInputSha256,
          spawnCallMessageId,
          createdAt,
          createdAt,
        );
    } catch (error) {
      if (isConstraintError(error))
        fail(
          "conflict",
          "The team member, wave, dispatch attempt or call identity is already bound.",
          error,
        );
      throw error;
    }
    const inserted = this.getTeamMemberBinding(id);
    if (!inserted) return fail("corrupt_row", "Team member binding was not readable after insert.");
    return inserted;
  }

  getTeamMemberBinding(id: string): StoredTeamMemberBinding | null {
    const bindingId = text(id, "Team binding ID", 240);
    const row = this.database
      .prepare("select * from team_member_bindings where id = ?")
      .get(bindingId) as Row | undefined;
    if (!row) return null;
    return this.mapTeamMemberBinding(row);
  }

  listTeamMemberBindings(parentRunId: string): StoredTeamMemberBinding[] {
    const runId = text(parentRunId, "Team parent run ID", 240);
    const rows = this.database
      .prepare(
        `select * from team_member_bindings
         where parent_run_id = ?
         order by wave asc, created_at asc, id asc`,
      )
      .all(runId) as Row[];
    return rows.map((row) => this.mapTeamMemberBinding(row));
  }

  listUnsettledTeamMemberBindings(): StoredTeamMemberBinding[] {
    const rows = this.database
      .prepare(
        `select * from team_member_bindings
         where state in ('intent', 'dispatched', 'child_started')
         order by parent_run_id asc, wave asc, created_at asc, id asc`,
      )
      .all() as Row[];
    return rows.map((row) => this.mapTeamMemberBinding(row));
  }

  /**
   * A member/wave can be dispatched only when no prior binding exists. This
   * query is advisory; insertTeamMemberBinding remains the unique-key authority.
   */
  canStartTeamMemberDispatch(parentRunId: string, memberId: string, wave: number): boolean {
    const runId = text(parentRunId, "Team parent run ID", 240);
    const normalizedMemberId = text(memberId, "Team member ID", 240);
    const normalizedWave = nonNegativeInteger(wave, "Team member wave");
    const row = this.database
      .prepare(
        `select 1 as found from team_member_bindings
         where parent_run_id = ? and member_id = ? and wave = ?
         limit 1`,
      )
      .get(runId, normalizedMemberId, normalizedWave);
    return row === undefined;
  }

  transitionTeamMemberBinding(input: TransitionTeamMemberBindingInput): StoredTeamMemberBinding {
    return withSavepoint(this.database, () => this.transitionTeamMemberBindingInternal(input));
  }

  private transitionTeamMemberBindingInternal(
    input: TransitionTeamMemberBindingInput,
  ): StoredTeamMemberBinding {
    const id = text(input.id, "Team binding ID", 240);
    const expectedVersion = positiveInteger(input.expectedVersion, "Expected team binding version");
    const updatedAt = timestamp(input.updatedAt, "Team binding updatedAt");
    const current = this.getTeamMemberBinding(id);
    if (!current) return fail("not_found", `Team binding ${id} was not found.`);
    if (current.stateVersion !== expectedVersion)
      return fail(
        "version_conflict",
        `Team binding changed after inspection (expected ${expectedVersion}, found ${current.stateVersion}).`,
      );
    if (!this.isAllowedTeamTransition(current.state, input.state))
      return fail(
        "transition_invalid",
        `Team binding transition ${current.state} → ${input.state} is not allowed.`,
      );
    if (Date.parse(updatedAt) < Date.parse(current.updatedAt))
      return fail("invalid", "Team binding transition time cannot move backwards.");

    const childSessionId = this.transitionChildId(
      current.childSessionId,
      input.childSessionId,
      "Team child session ID",
    );
    const childRunId = this.transitionChildId(
      current.childRunId,
      input.childRunId,
      "Team child run ID",
    );
    const spawnCallMessageId = this.transitionNullableText(
      current.spawnCallMessageId,
      input.spawnCallMessageId,
      "Spawn call message ID",
    );
    const spawnResultMessageId = this.transitionNullableText(
      current.spawnResultMessageId,
      input.spawnResultMessageId,
      "Spawn result message ID",
    );
    const resultMessageId = this.transitionNullableText(
      current.resultMessageId,
      input.resultMessageId,
      "Team result message ID",
    );
    const result =
      input.result === undefined ? current.result : parseResultJson(serializeResult(input.result));
    const projected: StoredTeamMemberBinding = {
      ...current,
      childSessionId,
      childRunId,
      spawnCallMessageId,
      spawnResultMessageId,
      resultMessageId,
      state: input.state,
      result,
      updatedAt,
    };
    this.assertTeamStateProjection(projected);
    this.assertTeamRunSnapshot(projected);
    if (projected.state === "settled") this.assertSettledTeamMemberEvidence(projected);

    let changes: number;
    try {
      const update = this.database
        .prepare(
          `update team_member_bindings
           set child_session_id = ?, child_run_id = ?,
               spawn_call_message_id = ?, spawn_result_message_id = ?,
               result_message_id = ?, state = ?, state_version = state_version + 1,
               result_json = ?, updated_at = ?
           where id = ? and state = ? and state_version = ?`,
        )
        .run(
          childSessionId,
          childRunId,
          spawnCallMessageId,
          spawnResultMessageId,
          resultMessageId,
          input.state,
          serializeResult(result),
          updatedAt,
          id,
          current.state,
          expectedVersion,
        );
      changes = Number(update.changes);
    } catch (error) {
      if (isConstraintError(error))
        fail(
          "conflict",
          "The child session or child run is already bound to another team member.",
          error,
        );
      throw error;
    }
    if (changes !== 1) {
      const latest = this.getTeamMemberBinding(id);
      return fail(
        "version_conflict",
        `Team binding changed during transition (current version ${latest?.stateVersion ?? "missing"}).`,
      );
    }
    const stored = this.getTeamMemberBinding(id);
    if (!stored) return fail("corrupt_row", "Team binding was not readable after its transition.");
    return stored;
  }

  markTeamMemberBindingUnknown(input: {
    id: string;
    expectedVersion: number;
    updatedAt: string;
    reason: string;
  }): StoredTeamMemberBinding {
    return this.transitionTeamMemberBinding({
      id: input.id,
      expectedVersion: input.expectedVersion,
      state: "unknown",
      updatedAt: input.updatedAt,
      result: { reason: text(input.reason, "Team binding unknown reason", 4_000) },
    });
  }

  private mapTeamMemberBinding(row: Row): StoredTeamMemberBinding {
    const state = String(row.state) as PersistedTeamMemberState;
    if (!PERSISTED_TEAM_STATES.has(state))
      return fail("corrupt_row", `Team binding ${String(row.id)} has an unsupported state.`);
    const binding: StoredTeamMemberBinding = {
      id: text(row.id, "Team binding ID", 240),
      parentRunId: text(row.parent_run_id, "Team parent run ID", 240),
      parentSessionId: text(row.parent_session_id, "Team parent session ID", 240),
      teamId: text(row.team_id, "Team ID", 240),
      teamRevision: positiveInteger(row.team_revision, "Team revision"),
      memberId: text(row.member_id, "Team member ID", 240),
      wave: nonNegativeInteger(row.wave, "Team member wave"),
      dispatchAttemptId: text(row.dispatch_attempt_id, "Dispatch attempt ID", 240),
      callId: text(row.call_id, "Team call ID", 240),
      childSessionId: nullableText(row.child_session_id, "Team child session ID", 240),
      childRunId: nullableText(row.child_run_id, "Team child run ID", 240),
      spawnInputSha256: fingerprint(row.spawn_input_sha256, "Spawn input fingerprint"),
      spawnCallMessageId: nullableText(row.spawn_call_message_id, "Spawn call message ID", 240),
      spawnResultMessageId: nullableText(
        row.spawn_result_message_id,
        "Spawn result message ID",
        240,
      ),
      resultMessageId: nullableText(row.result_message_id, "Team result message ID", 240),
      state,
      stateVersion: positiveInteger(row.state_version, "Team binding version"),
      result: parseResultJson(row.result_json),
      createdAt: timestamp(row.created_at, "Team binding createdAt"),
      updatedAt: timestamp(row.updated_at, "Team binding updatedAt"),
    };
    this.assertTeamStateProjection(binding);
    return Object.freeze(binding);
  }

  private assertTeamStateProjection(binding: StoredTeamMemberBinding): void {
    if (Date.parse(binding.updatedAt) < Date.parse(binding.createdAt))
      fail("corrupt_row", "Team binding updatedAt precedes createdAt.");
    if (binding.state === "intent" || binding.state === "dispatched") {
      if (binding.childSessionId !== null || binding.childRunId !== null)
        fail("corrupt_row", "A pre-child team binding claims a child identity.");
      if (binding.result !== null)
        fail("corrupt_row", "A nonterminal team binding contains a terminal result.");
      return;
    }
    if (binding.state === "child_started") {
      if (!binding.childSessionId || !binding.childRunId)
        fail("corrupt_row", "A child_started team binding lacks child identities.");
      if (binding.result !== null)
        fail("corrupt_row", "A child_started team binding contains a terminal result.");
      return;
    }
    if (binding.result === null)
      fail("corrupt_row", `Terminal team state ${binding.state} lacks a result.`);
    if (binding.state === "settled" && (!binding.childSessionId || !binding.childRunId))
      fail("corrupt_row", "A settled team binding lacks child identities.");
    if (
      (binding.state === "unknown" ||
        binding.state === "failed" ||
        binding.state === "cancelled") &&
      (binding.childSessionId === null) !== (binding.childRunId === null)
    )
      fail("corrupt_row", "A terminal team binding contains a partial child identity.");
  }

  private assertSettledTeamMemberEvidence(binding: StoredTeamMemberBinding): void {
    if (
      !binding.childSessionId ||
      !binding.childRunId ||
      !binding.resultMessageId ||
      !binding.result ||
      typeof binding.result !== "object" ||
      Array.isArray(binding.result)
    )
      fail(
        "invalid",
        "A settled team member requires child identities and a durable completed result.",
      );
    const result = binding.result as Record<string, unknown>;
    if (result.outcome !== "completed")
      fail("invalid", "A settled team member must have a completed outcome.");
    if (result.resultRef !== `child-run:${binding.childRunId}`)
      fail("invalid", "A settled team member result must reference its child run.");

    const parentRun = this.requireRuntimeRun(binding.parentRunId);
    if (parentRun.session_id !== binding.parentSessionId)
      fail("invalid", "The team parent run and binding parent session do not match.");
    const childSession = this.requireSession(binding.childSessionId);
    if (childSession.parent_session_id !== binding.parentSessionId)
      fail("invalid", "The team child session is not owned by the parent session.");
    const childRun = this.requireRuntimeRun(binding.childRunId);
    if (childRun.session_id !== binding.childSessionId)
      fail("invalid", "The team child run does not belong to the child session.");
    if (childRun.status !== "completed") fail("invalid", "The team child run is not completed.");
    this.assertDelegatedParentLink(binding);

    const resultMessage = this.database
      .prepare("select id, session_id, role, parts_json from messages where id = ?")
      .get(binding.resultMessageId) as MessageRow | undefined;
    if (!resultMessage) fail("invalid", "The team result message does not exist.");
    if (resultMessage.session_id !== binding.childSessionId)
      fail("invalid", "The team result message belongs to a different session.");
    if (resultMessage.role !== "assistant")
      fail("invalid", "The team result message is not an assistant message.");
    let parts: unknown;
    try {
      parts = JSON.parse(resultMessage.parts_json) as unknown;
    } catch {
      fail("invalid", "The team result message parts are damaged.");
    }
    if (
      !Array.isArray(parts) ||
      !parts.some((part) => {
        if (!part || typeof part !== "object" || Array.isArray(part)) return false;
        const value = part as Record<string, unknown>;
        return (
          value.type === "text" && typeof value.text === "string" && value.text.trim().length > 0
        );
      })
    )
      fail("invalid", "The team result message has no non-whitespace text.");
  }

  private assertTeamRunSnapshot(input: {
    parentRunId: string;
    parentSessionId: string;
    teamId: string;
    teamRevision: number;
    memberId: string;
  }): void {
    const row = this.database
      .prepare("select value_json from app_settings where key = ? limit 1")
      .get(`agentTeams.run.${input.parentRunId}`) as { value_json?: unknown } | undefined;
    if (!row) fail("invalid", "The Agent Team startup snapshot is missing.");
    let parsed: unknown;
    try {
      parsed =
        typeof row.value_json === "string"
          ? (JSON.parse(row.value_json) as unknown)
          : row.value_json;
    } catch (error) {
      fail("invalid", "The Agent Team startup snapshot is damaged.", error);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      fail("invalid", "The Agent Team startup snapshot is not an object.");
    const run = parsed as Record<string, unknown>;
    const snapshot =
      run.snapshot && typeof run.snapshot === "object" && !Array.isArray(run.snapshot)
        ? (run.snapshot as Record<string, unknown>)
        : null;
    if (
      !snapshot ||
      snapshot.runId !== input.parentRunId ||
      snapshot.sessionId !== input.parentSessionId ||
      snapshot.teamId !== input.teamId ||
      snapshot.teamRevision !== input.teamRevision ||
      !Array.isArray(snapshot.members) ||
      snapshot.members.length < 1 ||
      snapshot.members.length > MAX_AGENT_TEAM_MEMBERS
    )
      fail(
        "invalid",
        "The Agent Team startup snapshot does not match the member parent run, session, team or revision.",
      );
    const memberIds = new Set<string>();
    for (const value of snapshot.members) {
      if (!value || typeof value !== "object" || Array.isArray(value))
        fail("invalid", "The Agent Team startup snapshot contains an invalid member.");
      const member = value as Record<string, unknown>;
      if (typeof member.id !== "string" || !member.id.trim() || memberIds.has(member.id))
        fail("invalid", "The Agent Team startup snapshot member set is invalid.");
      memberIds.add(member.id);
    }
    if (memberIds.size !== snapshot.members.length || !memberIds.has(input.memberId))
      fail("invalid", "The team member binding is not part of the exact startup member set.");
  }

  private assertDelegatedParentLink(binding: StoredTeamMemberBinding): void {
    if (!binding.childRunId || !binding.childSessionId)
      fail("invalid", "A settled team member lacks child identities.");
    const row = this.database
      .prepare("select value_json from app_settings where key = ? limit 1")
      .get(`scheduler.parentRun.${binding.childRunId}`) as { value_json?: unknown } | undefined;
    if (!row) fail("invalid", "The team child runtime has no durable delegated parent link.");
    let parsed: unknown;
    try {
      parsed =
        typeof row.value_json === "string"
          ? (JSON.parse(row.value_json) as unknown)
          : row.value_json;
    } catch (error) {
      fail("invalid", "The team child runtime parent link is damaged.", error);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      fail("invalid", "The team child runtime parent link is not an object.");
    const link = parsed as Record<string, unknown>;
    if (
      link.parentRunId !== binding.parentRunId ||
      link.parentSessionId !== binding.parentSessionId ||
      link.childSessionId !== binding.childSessionId ||
      link.kind !== "team"
    )
      fail("invalid", "The team child runtime parent link does not match its binding.");
  }

  private transitionChildId(
    current: string | null,
    requested: string | null | undefined,
    name: string,
  ): string | null {
    const normalized = requested === undefined ? current : nullableText(requested, name, 240);
    if (current !== null && normalized !== current)
      return fail("transition_invalid", `${name} cannot change after it is bound.`);
    return normalized;
  }

  private transitionNullableText(
    current: string | null,
    requested: string | null | undefined,
    name: string,
  ): string | null {
    const normalized = requested === undefined ? current : nullableText(requested, name, 240);
    if (current !== null && normalized !== current)
      return fail("transition_invalid", `${name} cannot change after it is recorded.`);
    return normalized;
  }

  private isAllowedTeamTransition(
    current: PersistedTeamMemberState,
    next: PersistedTeamMemberState,
  ): boolean {
    if (
      current === "settled" ||
      current === "unknown" ||
      current === "failed" ||
      current === "cancelled"
    )
      return false;
    if (next === "unknown" || next === "failed" || next === "cancelled") return true;
    if (current === "intent") return next === "dispatched";
    if (current === "dispatched") return next === "child_started";
    return current === "child_started" && next === "settled";
  }

  private requirePlanSnapshot(id: string): PlanSnapshot {
    const snapshot = this.getPlanSnapshot(id);
    if (!snapshot) return fail("not_found", `Plan snapshot ${id} was not found.`);
    return snapshot;
  }

  private requireRuntimeRun(id: string): RuntimeRow {
    const row = this.database
      .prepare("select id, session_id, status from runtime_runs where id = ?")
      .get(text(id, "Runtime run ID", 240)) as RuntimeRow | undefined;
    if (!row) return fail("not_found", `Runtime run ${id} was not found.`);
    return row;
  }

  private requireSession(id: string): SessionRow {
    const row = this.database
      .prepare("select id, parent_session_id from sessions where id = ?")
      .get(text(id, "Session ID", 240)) as SessionRow | undefined;
    if (!row) return fail("not_found", `Session ${id} was not found.`);
    return row;
  }

  private sameSnapshot(left: PlanSnapshot, right: PlanSnapshot): boolean {
    return (
      left.id === right.id &&
      left.sessionId === right.sessionId &&
      left.generation === right.generation &&
      left.revision === right.revision &&
      left.fingerprint === right.fingerprint &&
      left.createdAt === right.createdAt &&
      JSON.stringify(left) === JSON.stringify(right)
    );
  }
}
