import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { GoalJsonObject } from "../../shared/goal";
import {
  type GoalManualEvidenceSubmission,
  MANUAL_EVIDENCE_VERDICTS,
  MAX_MANUAL_EVIDENCE_ARTIFACT_REVISION_CHARS,
  MAX_MANUAL_EVIDENCE_ID_CHARS,
  MAX_MANUAL_EVIDENCE_SUMMARY_CHARS,
  type ManualEvidenceContext,
  type ManualEvidenceContextInput,
  type ManualEvidenceCriterion,
  type ManualEvidenceRecord,
  type ManualEvidenceVerdict,
  type RecordResponseOnlyEvidenceInput,
} from "../../shared/manual-evidence";
import type { RuntimeRunStatus } from "../../shared/runtime";
import { readPersistedFinalArtifactRevision } from "../verification/artifact-evidence-service";

type Row = Record<string, unknown>;

export type ManualEvidenceErrorCode =
  | "MANUAL_EVIDENCE_INVALID"
  | "MANUAL_EVIDENCE_SCHEMA_UNAVAILABLE"
  | "MANUAL_EVIDENCE_RUN_NOT_FOUND"
  | "MANUAL_EVIDENCE_RUN_NOT_TERMINAL"
  | "MANUAL_EVIDENCE_SESSION_MISMATCH"
  | "MANUAL_EVIDENCE_GOAL_MISMATCH"
  | "MANUAL_EVIDENCE_BINDING_STALE"
  | "MANUAL_EVIDENCE_CONTRACT_INVALID"
  | "MANUAL_EVIDENCE_CRITERION_MISMATCH"
  | "MANUAL_EVIDENCE_MESSAGE_INVALID"
  | "MANUAL_EVIDENCE_CONFLICT"
  | "MANUAL_EVIDENCE_WRITE_FAILED";

export class ManualEvidenceError extends Error {
  constructor(
    readonly code: ManualEvidenceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ManualEvidenceError";
  }
}

export interface ManualEvidenceServiceOptions {
  now?: () => Date;
  idFactory?: () => string;
}

interface RunBindingRow extends Row {
  run_session_id: string;
  run_status: string;
  linked_goal_id: string;
  linked_goal_revision: number;
  linked_contract_sha256: string;
  goal_session_id: string;
  current_goal_revision: number;
  current_contract_sha256: string | null;
  frozen_contract_json: string;
  decision_artifact_revision: string | null;
  latest_verification_artifact_revision: string | null;
}

interface ExistingManualRow extends Row {
  id: string;
  source_ref: string;
  artifact_revision: string | null;
  verdict: string;
  summary: string;
  created_at: string;
}

interface MessageRow extends Row {
  role: string;
  session_id: string;
  parts_json: string;
}

const SUBMISSION_KEYS = new Set([
  "sessionId",
  "goalId",
  "runId",
  "expectedGoalRevision",
  "expectedAcceptanceContractSha256",
  "criterionId",
  "expectedCriterionRevision",
  "verdict",
  "summary",
]);
const CONTEXT_KEYS = new Set(["sessionId", "runId"]);
const RESPONSE_ONLY_KEYS = new Set(["sessionId", "runId", "assistantMessageId"]);
const TERMINAL_RUN_STATUSES = new Set(["completed", "failed", "interrupted", "blocked_policy"]);
const SHA_256_PATTERN = /^[a-f0-9]{64}$/;

function fail(code: ManualEvidenceErrorCode, message: string): never {
  throw new ManualEvidenceError(code, message);
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown, name: string, maximum: number): string {
  if (typeof value !== "string" || value.includes("\0"))
    fail("MANUAL_EVIDENCE_INVALID", `${name} must be text without null characters.`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maximum)
    fail("MANUAL_EVIDENCE_INVALID", `${name} must contain 1-${maximum} characters.`);
  return normalized;
}

function revision(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1)
    fail("MANUAL_EVIDENCE_INVALID", `${name} must be a positive integer.`);
  return Number(value);
}

function verdict(value: unknown): ManualEvidenceVerdict {
  if (
    typeof value !== "string" ||
    !MANUAL_EVIDENCE_VERDICTS.includes(value as ManualEvidenceVerdict)
  )
    fail("MANUAL_EVIDENCE_INVALID", "verdict must be passed or failed.");
  return value as ManualEvidenceVerdict;
}

function contractHash(value: unknown): string {
  if (typeof value !== "string" || !SHA_256_PATTERN.test(value.toLowerCase()))
    fail("MANUAL_EVIDENCE_INVALID", "expectedAcceptanceContractSha256 must be SHA-256.");
  return value.toLowerCase();
}

function parseSubmission(value: unknown): GoalManualEvidenceSubmission {
  const source = record(value);
  if (!source) fail("MANUAL_EVIDENCE_INVALID", "Manual evidence input must be an object.");
  for (const key of Object.keys(source)) {
    if (!SUBMISSION_KEYS.has(key))
      fail("MANUAL_EVIDENCE_INVALID", `Unsupported manual evidence field: ${key}.`);
  }
  const sessionId = text(source.sessionId, "sessionId", MAX_MANUAL_EVIDENCE_ID_CHARS);
  const goalId = text(source.goalId, "goalId", MAX_MANUAL_EVIDENCE_ID_CHARS);
  const runId = text(source.runId, "runId", MAX_MANUAL_EVIDENCE_ID_CHARS);
  const criterionId = text(source.criterionId, "criterionId", MAX_MANUAL_EVIDENCE_ID_CHARS);
  const summary = text(source.summary, "summary", MAX_MANUAL_EVIDENCE_SUMMARY_CHARS);
  return {
    sessionId,
    goalId,
    runId,
    expectedGoalRevision: revision(source.expectedGoalRevision, "expectedGoalRevision"),
    expectedAcceptanceContractSha256: contractHash(source.expectedAcceptanceContractSha256),
    criterionId,
    expectedCriterionRevision: revision(
      source.expectedCriterionRevision,
      "expectedCriterionRevision",
    ),
    verdict: verdict(source.verdict),
    summary,
  };
}

function parseContextInput(value: unknown): ManualEvidenceContextInput {
  const source = record(value);
  if (!source) fail("MANUAL_EVIDENCE_INVALID", "Manual evidence context input must be an object.");
  for (const key of Object.keys(source)) {
    if (!CONTEXT_KEYS.has(key))
      fail("MANUAL_EVIDENCE_INVALID", `Unsupported manual evidence context field: ${key}.`);
  }
  return {
    sessionId: text(source.sessionId, "sessionId", MAX_MANUAL_EVIDENCE_ID_CHARS),
    runId: text(source.runId, "runId", MAX_MANUAL_EVIDENCE_ID_CHARS),
  };
}

function parseResponseOnlyInput(value: unknown): RecordResponseOnlyEvidenceInput {
  const source = record(value);
  if (!source) fail("MANUAL_EVIDENCE_INVALID", "Response-only evidence input must be an object.");
  for (const key of Object.keys(source)) {
    if (!RESPONSE_ONLY_KEYS.has(key))
      fail("MANUAL_EVIDENCE_INVALID", `Unsupported response-only evidence field: ${key}.`);
  }
  return {
    sessionId: text(source.sessionId, "sessionId", MAX_MANUAL_EVIDENCE_ID_CHARS),
    runId: text(source.runId, "runId", MAX_MANUAL_EVIDENCE_ID_CHARS),
    assistantMessageId: text(
      source.assistantMessageId,
      "assistantMessageId",
      MAX_MANUAL_EVIDENCE_ID_CHARS,
    ),
  };
}

function parseContractCriterion(
  contractJson: string,
  submission: GoalManualEvidenceSubmission,
): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contractJson);
  } catch {
    fail("MANUAL_EVIDENCE_CONTRACT_INVALID", "Frozen acceptance contract is not valid JSON.");
  }
  const contract = record(parsed);
  const criteria = contract?.acceptanceCriteria;
  if (
    !contract ||
    contract.goalId !== submission.goalId ||
    contract.goalRevision !== submission.expectedGoalRevision ||
    !Array.isArray(criteria)
  )
    fail("MANUAL_EVIDENCE_CONTRACT_INVALID", "Frozen acceptance contract identity is incomplete.");
  const criterion = criteria.find((item) => {
    const candidate = record(item);
    return (
      candidate?.id === submission.criterionId &&
      Number(candidate.revision) === submission.expectedCriterionRevision
    );
  });
  const target = record(criterion);
  if (!target)
    fail(
      "MANUAL_EVIDENCE_CRITERION_MISMATCH",
      "Manual evidence criterion is not present in the frozen contract revision.",
    );
  if (target.verifierKind !== "manual_confirmation")
    fail(
      "MANUAL_EVIDENCE_CRITERION_MISMATCH",
      "Manual evidence requires a manual_confirmation criterion.",
    );
  if (!record(target.specJson))
    fail("MANUAL_EVIDENCE_CONTRACT_INVALID", "Manual criterion specJson is not an object.");
}

function manualCriteria(contractJson: string): ManualEvidenceCriterion[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contractJson);
  } catch {
    fail("MANUAL_EVIDENCE_CONTRACT_INVALID", "Frozen acceptance contract is not valid JSON.");
  }
  const criteria = record(parsed)?.acceptanceCriteria;
  if (!Array.isArray(criteria))
    fail("MANUAL_EVIDENCE_CONTRACT_INVALID", "Frozen acceptance criteria are missing.");
  const result: ManualEvidenceCriterion[] = [];
  for (const item of criteria) {
    const criterion = record(item);
    if (
      criterion?.verifierKind !== "manual_confirmation" ||
      typeof criterion.id !== "string" ||
      typeof criterion.statement !== "string" ||
      typeof criterion.mandatory !== "boolean" ||
      !record(criterion.specJson) ||
      !Number.isSafeInteger(criterion.revision) ||
      Number(criterion.revision) < 1
    )
      continue;
    result.push({
      id: criterion.id,
      statement: criterion.statement,
      specJson: structuredClone(criterion.specJson) as GoalJsonObject,
      mandatory: criterion.mandatory,
      revision: Number(criterion.revision),
    });
  }
  return result.sort(
    (left, right) =>
      (Number(record(criteria.find((item) => record(item)?.id === left.id))?.ordinal) || 0) -
        (Number(record(criteria.find((item) => record(item)?.id === right.id))?.ordinal) || 0) ||
      left.id.localeCompare(right.id),
  );
}

function responseOnlyCriteria(
  contractJson: string,
  goalId: string,
  goalRevision: number,
): ManualEvidenceCriterion[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contractJson);
  } catch {
    fail("MANUAL_EVIDENCE_CONTRACT_INVALID", "Frozen acceptance contract is not valid JSON.");
  }
  const contract = record(parsed);
  if (
    !contract ||
    contract.goalId !== goalId ||
    Number(contract.goalRevision) !== goalRevision ||
    !Array.isArray(contract.acceptanceCriteria)
  )
    fail("MANUAL_EVIDENCE_CONTRACT_INVALID", "Frozen acceptance contract identity is incomplete.");
  const result: ManualEvidenceCriterion[] = [];
  for (const item of contract.acceptanceCriteria) {
    const criterion = record(item);
    if (
      criterion?.verifierKind !== "response_only" ||
      typeof criterion.id !== "string" ||
      !criterion.id.trim() ||
      criterion.id.includes("\0") ||
      criterion.id.length > MAX_MANUAL_EVIDENCE_ID_CHARS ||
      typeof criterion.statement !== "string" ||
      typeof criterion.mandatory !== "boolean" ||
      !record(criterion.specJson) ||
      !Number.isSafeInteger(criterion.revision) ||
      Number(criterion.revision) < 1
    )
      continue;
    result.push({
      id: criterion.id,
      statement: criterion.statement,
      specJson: structuredClone(criterion.specJson) as GoalJsonObject,
      mandatory: criterion.mandatory,
      revision: Number(criterion.revision),
    });
  }
  return result;
}

function assistantMessageHasText(partsJson: string): boolean {
  let parts: unknown;
  try {
    parts = JSON.parse(partsJson);
  } catch {
    fail("MANUAL_EVIDENCE_MESSAGE_INVALID", "Persisted assistant message parts are not JSON.");
  }
  if (!Array.isArray(parts))
    fail("MANUAL_EVIDENCE_MESSAGE_INVALID", "Persisted assistant message parts are invalid.");
  return parts.some((part) => {
    const candidate = record(part);
    return (
      candidate?.type === "text" &&
      typeof candidate.text === "string" &&
      candidate.text.trim().length > 0
    );
  });
}

function artifactRevision(
  database: DatabaseSync,
  row: RunBindingRow,
  runtimeRunId: string,
): string | null {
  const value =
    row.decision_artifact_revision ??
    row.latest_verification_artifact_revision ??
    readPersistedFinalArtifactRevision(database, runtimeRunId);
  if (value === null) return null;
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > MAX_MANUAL_EVIDENCE_ARTIFACT_REVISION_CHARS ||
    value.includes("\0")
  )
    fail("MANUAL_EVIDENCE_BINDING_STALE", "The run artifact revision is missing or invalid.");
  return value;
}

export class ManualEvidenceService {
  private readonly now: () => Date;
  private readonly idFactory: () => string;
  private transactionDepth = 0;

  constructor(
    private readonly database: DatabaseSync,
    options: ManualEvidenceServiceOptions = {},
  ) {
    const version = (
      database.prepare("pragma user_version").get() as { user_version?: number } | undefined
    )?.user_version;
    if (!version || version < 13)
      fail(
        "MANUAL_EVIDENCE_SCHEMA_UNAVAILABLE",
        "Manual evidence requires database schema 13 or newer.",
      );
    this.now = options.now ?? (() => new Date());
    this.idFactory = options.idFactory ?? randomUUID;
  }

  submit(raw: unknown): ManualEvidenceRecord {
    const submission = parseSubmission(raw);
    return this.transaction(() => {
      const row = this.database
        .prepare(
          `select runs.session_id as run_session_id, runs.status as run_status,
                  links.goal_id as linked_goal_id,
                  links.goal_revision as linked_goal_revision,
                  links.acceptance_contract_sha256 as linked_contract_sha256,
                  goals.session_id as goal_session_id,
                  goals.revision as current_goal_revision,
                  current_contract.contract_sha256 as current_contract_sha256,
                  frozen_contract.contract_json as frozen_contract_json,
                  (
                    select artifact_revision from completion_decisions
                    where runtime_run_id = runs.id limit 1
                  ) as decision_artifact_revision,
                  (
                    select evidence_revision from verification_jobs
                    where parent_run_id = runs.id and evidence_revision is not null
                    order by created_at desc, id desc limit 1
                  ) as latest_verification_artifact_revision
           from runtime_runs runs
           join goal_run_links links on links.runtime_run_id = runs.id
           join goals on goals.id = links.goal_id
           join acceptance_contracts frozen_contract
             on frozen_contract.goal_id = links.goal_id
            and frozen_contract.goal_revision = links.goal_revision
           left join acceptance_contracts current_contract
             on current_contract.goal_id = goals.id
            and current_contract.goal_revision = goals.revision
           where runs.id = ?`,
        )
        .get(submission.runId) as RunBindingRow | undefined;
      if (!row) fail("MANUAL_EVIDENCE_RUN_NOT_FOUND", "The Goal-bound runtime run was not found.");
      if (row.run_session_id !== submission.sessionId)
        fail(
          "MANUAL_EVIDENCE_SESSION_MISMATCH",
          "Runtime run does not belong to the requested conversation.",
        );
      if (!TERMINAL_RUN_STATUSES.has(String(row.run_status)))
        fail(
          "MANUAL_EVIDENCE_RUN_NOT_TERMINAL",
          "Manual confirmation is unavailable until the run is terminal.",
        );
      if (row.goal_session_id !== submission.sessionId || row.linked_goal_id !== submission.goalId)
        fail("MANUAL_EVIDENCE_GOAL_MISMATCH", "Runtime run is not bound to the requested Goal.");
      if (
        Number(row.linked_goal_revision) !== submission.expectedGoalRevision ||
        Number(row.current_goal_revision) !== submission.expectedGoalRevision ||
        row.current_contract_sha256 !== submission.expectedAcceptanceContractSha256
      )
        fail(
          "MANUAL_EVIDENCE_BINDING_STALE",
          "The Goal revision or current acceptance contract changed; reload before confirming.",
        );
      if (
        row.linked_contract_sha256 !== submission.expectedAcceptanceContractSha256 ||
        createHash("sha256").update(row.frozen_contract_json, "utf8").digest("hex") !==
          submission.expectedAcceptanceContractSha256
      )
        fail(
          "MANUAL_EVIDENCE_BINDING_STALE",
          "The run's frozen acceptance contract does not match the submitted revision.",
        );
      parseContractCriterion(row.frozen_contract_json, submission);
      const artifact = artifactRevision(this.database, row, submission.runId);

      const existing = this.database
        .prepare(
          `select id, source_ref, artifact_revision, verdict, summary, created_at
           from evidence_links
           where goal_id = ? and criterion_id = ? and criterion_revision = ?
             and runtime_run_id = ? and goal_revision = ?
             and acceptance_contract_sha256 = ? and source_kind = 'manual'
           order by created_at asc, id asc`,
        )
        .all(
          submission.goalId,
          submission.criterionId,
          submission.expectedCriterionRevision,
          submission.runId,
          submission.expectedGoalRevision,
          submission.expectedAcceptanceContractSha256,
        ) as unknown as ExistingManualRow[];
      const duplicate = existing.find(
        (entry) =>
          entry.artifact_revision === artifact &&
          entry.verdict === submission.verdict &&
          entry.summary === submission.summary,
      );
      if (duplicate) return this.mapRecord(duplicate, submission);

      const id = text(this.idFactory(), "manual evidence ID", MAX_MANUAL_EVIDENCE_ID_CHARS);
      const createdAt = this.now();
      if (!(createdAt instanceof Date) || !Number.isFinite(createdAt.getTime()))
        fail("MANUAL_EVIDENCE_INVALID", "Manual evidence clock returned an invalid date.");
      try {
        this.database
          .prepare(
            `insert into evidence_links (
               id, goal_id, criterion_id, criterion_revision, runtime_run_id,
               goal_revision, acceptance_contract_sha256, source_kind, source_ref,
               artifact_revision, verdict, summary, created_at
             ) values (?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            submission.goalId,
            submission.criterionId,
            submission.expectedCriterionRevision,
            submission.runId,
            submission.expectedGoalRevision,
            submission.expectedAcceptanceContractSha256,
            id,
            artifact,
            submission.verdict,
            submission.summary,
            createdAt.toISOString(),
          );
      } catch (error) {
        fail(
          "MANUAL_EVIDENCE_WRITE_FAILED",
          `Manual evidence could not be persisted: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return {
        id,
        goalId: submission.goalId,
        sessionId: submission.sessionId,
        runtimeRunId: submission.runId,
        goalRevision: submission.expectedGoalRevision,
        acceptanceContractSha256: submission.expectedAcceptanceContractSha256,
        criterionId: submission.criterionId,
        criterionRevision: submission.expectedCriterionRevision,
        sourceKind: "manual",
        sourceRef: id,
        artifactRevision: artifact,
        verdict: submission.verdict,
        summary: submission.summary,
        createdAt: createdAt.toISOString(),
      };
    });
  }

  readContext(raw: unknown): ManualEvidenceContext {
    const input = parseContextInput(raw);
    const row = this.readRunBinding(input.runId);
    if (row.run_session_id !== input.sessionId)
      fail(
        "MANUAL_EVIDENCE_SESSION_MISMATCH",
        "Runtime run does not belong to the requested conversation.",
      );
    if (row.goal_session_id !== input.sessionId)
      fail("MANUAL_EVIDENCE_GOAL_MISMATCH", "Runtime run is not bound to the requested Goal.");
    if (
      createHash("sha256").update(row.frozen_contract_json, "utf8").digest("hex") !==
      row.linked_contract_sha256
    )
      fail("MANUAL_EVIDENCE_CONTRACT_INVALID", "Frozen acceptance contract hash is invalid.");
    const stale =
      Number(row.current_goal_revision) !== Number(row.linked_goal_revision) ||
      row.current_contract_sha256 !== row.linked_contract_sha256;
    return {
      sessionId: input.sessionId,
      goalId: row.linked_goal_id,
      runId: input.runId,
      runStatus: String(row.run_status) as RuntimeRunStatus,
      goalRevision: Number(row.linked_goal_revision),
      acceptanceContractSha256: row.linked_contract_sha256,
      currentGoalRevision: Number(row.current_goal_revision),
      currentAcceptanceContractSha256: row.current_contract_sha256,
      stale,
      artifactRevision: artifactRevision(this.database, row, input.runId),
      criteria: manualCriteria(row.frozen_contract_json),
    };
  }

  hasOutstandingMandatoryCriteria(raw: unknown): boolean {
    return this.hasOutstandingMandatoryCriteriaFor(raw, ["manual_confirmation", "response_only"]);
  }

  hasOutstandingMandatoryManualCriteria(raw: unknown): boolean {
    return this.hasOutstandingMandatoryCriteriaFor(raw, ["manual_confirmation"]);
  }

  private hasOutstandingMandatoryCriteriaFor(
    raw: unknown,
    verifierKinds: readonly ("manual_confirmation" | "response_only")[],
  ): boolean {
    const context = this.readContext(raw);
    if (context.stale) return false;
    const frozen = this.readRunBinding(context.runId);
    const parsed = JSON.parse(frozen.frozen_contract_json) as {
      acceptanceCriteria?: unknown;
    };
    if (!Array.isArray(parsed.acceptanceCriteria)) return true;
    const required = parsed.acceptanceCriteria.filter((rawCriterion) => {
      const criterion = record(rawCriterion);
      return (
        criterion?.mandatory === true &&
        verifierKinds.includes(criterion.verifierKind as (typeof verifierKinds)[number])
      );
    });
    if (!required.length) return false;
    const submitted = this.database.prepare(
      `select 1 as found from evidence_links
       where goal_id = ? and criterion_id = ? and criterion_revision = ?
         and runtime_run_id = ? and goal_revision = ?
         and acceptance_contract_sha256 = ? and source_kind = ?
       limit 1`,
    );
    return required.some((rawCriterion) => {
      const criterion = record(rawCriterion);
      if (
        !criterion ||
        typeof criterion.id !== "string" ||
        !Number.isSafeInteger(criterion.revision)
      )
        return true;
      const sourceKind = criterion.verifierKind === "manual_confirmation" ? "manual" : "eval";
      return !submitted.get(
        context.goalId,
        criterion.id,
        Number(criterion.revision),
        context.runId,
        context.goalRevision,
        context.acceptanceContractSha256,
        sourceKind,
      );
    });
  }

  recordResponseOnly(raw: unknown): ManualEvidenceRecord[] {
    const input = parseResponseOnlyInput(raw);
    return this.transaction(() => {
      const row = this.readRunBinding(input.runId);
      if (row.run_session_id !== input.sessionId)
        fail(
          "MANUAL_EVIDENCE_SESSION_MISMATCH",
          "Runtime run does not belong to the requested conversation.",
        );
      if (!TERMINAL_RUN_STATUSES.has(String(row.run_status)))
        fail(
          "MANUAL_EVIDENCE_RUN_NOT_TERMINAL",
          "Response-only evidence is unavailable until the run is terminal.",
        );
      if (
        Number(row.linked_goal_revision) !== Number(row.current_goal_revision) ||
        row.linked_contract_sha256 !== row.current_contract_sha256
      )
        fail("MANUAL_EVIDENCE_BINDING_STALE", "The run's frozen Goal contract is not current.");
      if (
        createHash("sha256").update(row.frozen_contract_json, "utf8").digest("hex") !==
        row.linked_contract_sha256
      )
        fail("MANUAL_EVIDENCE_CONTRACT_INVALID", "Frozen acceptance contract hash is invalid.");
      const criteria = responseOnlyCriteria(
        row.frozen_contract_json,
        row.linked_goal_id,
        Number(row.linked_goal_revision),
      );
      if (criteria.length === 0) return [];

      const message = this.database
        .prepare("select role, session_id, parts_json from messages where id = ?")
        .get(input.assistantMessageId) as MessageRow | undefined;
      if (
        message?.role !== "assistant" ||
        message.session_id !== input.sessionId ||
        !assistantMessageHasText(message.parts_json)
      )
        fail(
          "MANUAL_EVIDENCE_MESSAGE_INVALID",
          "Response-only evidence requires a persisted non-empty assistant text message in this conversation.",
        );

      const artifact = artifactRevision(this.database, row, input.runId);
      const createdAt = this.now();
      if (!(createdAt instanceof Date) || !Number.isFinite(createdAt.getTime()))
        fail("MANUAL_EVIDENCE_INVALID", "Response-only evidence clock returned an invalid date.");
      return criteria.map((criterion) => {
        const existing = this.database
          .prepare(
            `select id, source_ref, artifact_revision, verdict, summary, created_at
             from evidence_links
             where goal_id = ? and criterion_id = ? and criterion_revision = ?
               and runtime_run_id = ? and goal_revision = ?
               and acceptance_contract_sha256 = ? and source_kind = 'eval'
             order by created_at asc, id asc limit 1`,
          )
          .get(
            row.linked_goal_id,
            criterion.id,
            criterion.revision,
            input.runId,
            row.linked_goal_revision,
            row.linked_contract_sha256,
          ) as ExistingManualRow | undefined;
        const summary = `Persisted assistant response ${input.assistantMessageId} contains non-empty textual content.`;
        if (existing) {
          if (
            existing.artifact_revision === artifact &&
            existing.verdict === "passed" &&
            existing.summary === summary
          )
            return this.mapRecord(
              existing,
              {
                sessionId: input.sessionId,
                goalId: row.linked_goal_id,
                runId: input.runId,
                expectedGoalRevision: Number(row.linked_goal_revision),
                expectedAcceptanceContractSha256: row.linked_contract_sha256,
                criterionId: criterion.id,
                expectedCriterionRevision: criterion.revision,
                verdict: "passed",
                summary,
              },
              "eval",
            );
          fail(
            "MANUAL_EVIDENCE_CONFLICT",
            `Response-only evidence for criterion ${criterion.id} already has conflicting content.`,
          );
        }
        const id = text(
          this.idFactory(),
          "response-only evidence ID",
          MAX_MANUAL_EVIDENCE_ID_CHARS,
        );
        try {
          this.database
            .prepare(
              `insert into evidence_links (
                 id, goal_id, criterion_id, criterion_revision, runtime_run_id,
                 goal_revision, acceptance_contract_sha256, source_kind, source_ref,
                 artifact_revision, verdict, summary, created_at
               ) values (?, ?, ?, ?, ?, ?, ?, 'eval', ?, ?, 'passed', ?, ?)`,
            )
            .run(
              id,
              row.linked_goal_id,
              criterion.id,
              criterion.revision,
              input.runId,
              row.linked_goal_revision,
              row.linked_contract_sha256,
              input.assistantMessageId,
              artifact,
              summary,
              createdAt.toISOString(),
            );
        } catch (error) {
          fail(
            "MANUAL_EVIDENCE_WRITE_FAILED",
            `Response-only evidence could not be persisted: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        return {
          id,
          goalId: row.linked_goal_id,
          sessionId: input.sessionId,
          runtimeRunId: input.runId,
          goalRevision: Number(row.linked_goal_revision),
          acceptanceContractSha256: row.linked_contract_sha256,
          criterionId: criterion.id,
          criterionRevision: criterion.revision,
          sourceKind: "eval" as const,
          sourceRef: input.assistantMessageId,
          artifactRevision: artifact,
          verdict: "passed" as const,
          summary,
          createdAt: createdAt.toISOString(),
        };
      });
    });
  }

  recordLatestResponseOnlyFromRun(raw: unknown): ManualEvidenceRecord[] {
    const input = parseContextInput(raw);
    return this.transaction(() => {
      const completionRow = this.database
        .prepare(
          `select seq, payload_json from runtime_events
           where run_id = ? and session_id = ? and type = 'run_completed'
           order by seq desc limit 1`,
        )
        .get(input.runId, input.sessionId) as Row | undefined;
      if (!completionRow) return [];
      let completionEvent: Record<string, unknown>;
      try {
        completionEvent = JSON.parse(String(completionRow.payload_json)) as Record<string, unknown>;
      } catch {
        return [];
      }
      if (
        completionEvent.type !== "run_completed" ||
        completionEvent.runId !== input.runId ||
        completionEvent.sessionId !== input.sessionId ||
        completionEvent.kind === "compaction"
      )
        return [];

      const assistantRow = this.database
        .prepare(
          `select payload_json from runtime_events
           where run_id = ? and session_id = ? and type = 'assistant_message' and seq < ?
           order by seq desc limit 1`,
        )
        .get(input.runId, input.sessionId, Number(completionRow.seq)) as Row | undefined;
      if (!assistantRow) return [];
      let assistantEvent: Record<string, unknown>;
      try {
        assistantEvent = JSON.parse(String(assistantRow.payload_json)) as Record<string, unknown>;
      } catch {
        return [];
      }
      if (
        assistantEvent.type !== "assistant_message" ||
        assistantEvent.runId !== input.runId ||
        assistantEvent.sessionId !== input.sessionId
      )
        return [];
      const message = record(assistantEvent.message);
      if (message?.role !== "assistant" || message.sessionId !== input.sessionId) return [];
      const assistantMessageId =
        typeof message.id === "string" && message.id.trim() ? message.id.trim() : null;
      if (!assistantMessageId || assistantMessageId.length > MAX_MANUAL_EVIDENCE_ID_CHARS)
        return [];
      const persisted = this.database
        .prepare("select role, session_id, parts_json from messages where id = ?")
        .get(assistantMessageId) as MessageRow | undefined;
      if (
        persisted?.role !== "assistant" ||
        persisted.session_id !== input.sessionId ||
        !this.hasTextualAssistantParts(persisted.parts_json)
      )
        return [];
      return this.recordResponseOnly({
        sessionId: input.sessionId,
        runId: input.runId,
        assistantMessageId,
      });
    });
  }

  private hasTextualAssistantParts(partsJson: string): boolean {
    try {
      return assistantMessageHasText(partsJson);
    } catch {
      return false;
    }
  }

  private readRunBinding(runId: string): RunBindingRow {
    const row = this.database
      .prepare(
        `select runs.session_id as run_session_id, runs.status as run_status,
                links.goal_id as linked_goal_id,
                links.goal_revision as linked_goal_revision,
                links.acceptance_contract_sha256 as linked_contract_sha256,
                goals.session_id as goal_session_id,
                goals.revision as current_goal_revision,
                current_contract.contract_sha256 as current_contract_sha256,
                frozen_contract.contract_json as frozen_contract_json,
                (
                  select artifact_revision from completion_decisions
                  where runtime_run_id = runs.id limit 1
                ) as decision_artifact_revision,
                (
                  select evidence_revision from verification_jobs
                  where parent_run_id = runs.id and evidence_revision is not null
                  order by created_at desc, id desc limit 1
                ) as latest_verification_artifact_revision
         from runtime_runs runs
         join goal_run_links links on links.runtime_run_id = runs.id
         join goals on goals.id = links.goal_id
         join acceptance_contracts frozen_contract
           on frozen_contract.goal_id = links.goal_id
          and frozen_contract.goal_revision = links.goal_revision
         left join acceptance_contracts current_contract
           on current_contract.goal_id = goals.id
          and current_contract.goal_revision = goals.revision
         where runs.id = ?`,
      )
      .get(runId) as RunBindingRow | undefined;
    if (!row) fail("MANUAL_EVIDENCE_RUN_NOT_FOUND", "The Goal-bound runtime run was not found.");
    return row;
  }

  private mapRecord(
    row: ExistingManualRow,
    submission: GoalManualEvidenceSubmission,
    sourceKind: ManualEvidenceRecord["sourceKind"] = "manual",
  ): ManualEvidenceRecord {
    return {
      id: row.id,
      goalId: submission.goalId,
      sessionId: submission.sessionId,
      runtimeRunId: submission.runId,
      goalRevision: submission.expectedGoalRevision,
      acceptanceContractSha256: submission.expectedAcceptanceContractSha256,
      criterionId: submission.criterionId,
      criterionRevision: submission.expectedCriterionRevision,
      sourceKind,
      sourceRef: row.source_ref,
      artifactRevision: row.artifact_revision,
      verdict: verdict(row.verdict),
      summary: row.summary,
      createdAt: row.created_at,
    };
  }

  private transaction<T>(operation: () => T): T {
    if (this.transactionDepth > 0) return operation();
    this.database.exec("begin immediate");
    this.transactionDepth++;
    try {
      const value = operation();
      this.database.exec("commit");
      return value;
    } catch (error) {
      try {
        this.database.exec("rollback");
      } catch {
        // Preserve the original validation or write error.
      }
      throw error;
    } finally {
      this.transactionDepth--;
    }
  }
}
