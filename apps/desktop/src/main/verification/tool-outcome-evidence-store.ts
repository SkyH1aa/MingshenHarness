import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  type AcceptanceCriterion,
  canonicalAcceptanceContract,
  GOAL_CONTRACT_SCHEMA_VERSION,
  type GoalAcceptanceVerifierKind,
  type GoalJsonObject,
  MAX_GOAL_CRITERIA,
} from "../../shared/goal";
import { finalArtifactRevisionSettingKey } from "./artifact-evidence-service";

export type ToolOutcomeEvidenceVerdict = "passed" | "failed" | "blocked" | "unknown";

export interface ToolOutcomeEvidenceBinding {
  goalId: string;
  goalSessionId: string;
  goalStatus: string;
  goalConfirmedAt: string | null;
  goalRevision: number;
  currentGoalRevision: number;
  acceptanceContractSha256: string;
  currentAcceptanceContractSha256: string | null;
  contractJson: string;
  sessionId: string;
  runId: string;
  relation: string;
  criteria: AcceptanceCriterion[];
}

export interface ToolOutcomeRuntimeMessageEvent {
  eventId: number;
  sessionId: string;
  runId: string;
  seq: number;
  payloadJson: string;
}

export interface ToolOutcomeTrajectoryMessageEvent {
  id: string;
  sessionId: string;
  runId: string;
  sequence: number;
  payloadJson: string;
}

export interface ToolOutcomeStoredMessage {
  id: string;
  sessionId: string;
  seq: number;
  role: string;
  parts: unknown;
  createdAt: string;
}

export interface ToolOutcomeEvidenceRecord {
  goalId: string;
  criterionId: string;
  criterionRevision: number;
  sessionId: string;
  runId: string;
  goalRevision: number;
  acceptanceContractSha256: string;
  sourceRef: string;
  artifactRevision: string | null;
  verdict: ToolOutcomeEvidenceVerdict;
  summary: string;
  createdAt: string;
}

export interface ToolOutcomeEvidenceStore {
  readBinding(input: { sessionId: string; runId: string }): ToolOutcomeEvidenceBinding | null;
  readFinalArtifactRevision(runId: string): string | null;
  listCommandCallEvents(input: {
    sessionId: string;
    runId: string;
  }): ToolOutcomeRuntimeMessageEvent[];
  listToolResultEvents(input: {
    sessionId: string;
    runId: string;
    callIds: readonly string[];
  }): ToolOutcomeRuntimeMessageEvent[];
  findAssistantMessageTrajectory(input: {
    sessionId: string;
    runId: string;
    messageId: string;
  }): ToolOutcomeTrajectoryMessageEvent[];
  readMessage(messageId: string): ToolOutcomeStoredMessage | null;
  persist(records: readonly ToolOutcomeEvidenceRecord[]): void;
}

function requiredIdentifier(value: string, label: string): string {
  if (typeof value !== "string" || !value || value.length > 256 || value.includes("\u0000"))
    throw new Error(`${label} is invalid.`);
  return value;
}

function parseParts(value: unknown): unknown {
  try {
    return JSON.parse(String(value ?? ""));
  } catch {
    return null;
  }
}

const GOAL_VERIFIERS = new Set<GoalAcceptanceVerifierKind>([
  "command_exit",
  "test_result",
  "artifact_exists",
  "artifact_hash",
  "artifact_content",
  "office_receipt",
  "visual_render",
  "manual_confirmation",
  "response_only",
]);

function parseFrozenCriteria(input: {
  goalId: string;
  goalRevision: number;
  acceptanceContractSha256: string;
  contractJson: string;
}): AcceptanceCriterion[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.contractJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const contract = parsed as Record<string, unknown>;
  if (
    contract.schemaVersion !== GOAL_CONTRACT_SCHEMA_VERSION ||
    contract.goalId !== input.goalId ||
    Number(contract.goalRevision) !== input.goalRevision ||
    !Array.isArray(contract.acceptanceCriteria) ||
    contract.acceptanceCriteria.length === 0 ||
    contract.acceptanceCriteria.length > MAX_GOAL_CRITERIA
  )
    return null;
  const criteria: AcceptanceCriterion[] = [];
  const ids = new Set<string>();
  for (const raw of contract.acceptanceCriteria) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const row = raw as Record<string, unknown>;
    if (
      typeof row.id !== "string" ||
      !row.id ||
      ids.has(row.id) ||
      typeof row.statement !== "string" ||
      !row.statement ||
      typeof row.verifierKind !== "string" ||
      !GOAL_VERIFIERS.has(row.verifierKind as GoalAcceptanceVerifierKind) ||
      !row.specJson ||
      typeof row.specJson !== "object" ||
      Array.isArray(row.specJson) ||
      typeof row.mandatory !== "boolean" ||
      !Number.isSafeInteger(row.ordinal) ||
      Number(row.ordinal) < 0 ||
      !Number.isSafeInteger(row.revision) ||
      Number(row.revision) < 1
    )
      return null;
    ids.add(row.id);
    criteria.push({
      id: row.id,
      goalId: input.goalId,
      statement: row.statement,
      verifierKind: row.verifierKind as GoalAcceptanceVerifierKind,
      specJson: structuredClone(row.specJson) as GoalJsonObject,
      mandatory: row.mandatory,
      ordinal: Number(row.ordinal),
      revision: Number(row.revision),
    });
  }
  criteria.sort((left, right) => left.ordinal - right.ordinal || left.id.localeCompare(right.id));
  const canonical = canonicalAcceptanceContract(input.goalId, input.goalRevision, criteria);
  if (
    canonical !== input.contractJson ||
    createHash("sha256").update(canonical, "utf8").digest("hex") !== input.acceptanceContractSha256
  )
    return null;
  return criteria;
}

export class SqliteToolOutcomeEvidenceStore implements ToolOutcomeEvidenceStore {
  constructor(private readonly database: DatabaseSync) {}

  readBinding(input: { sessionId: string; runId: string }): ToolOutcomeEvidenceBinding | null {
    const sessionId = requiredIdentifier(input.sessionId, "Session ID");
    const runId = requiredIdentifier(input.runId, "Runtime run ID");
    const row = this.database
      .prepare(
        `select links.goal_id, links.goal_revision, links.relation,
                links.acceptance_contract_sha256,
                runs.session_id as runtime_session_id,
                goals.session_id as goal_session_id,
                goals.status as goal_status,
                goals.confirmed_at,
                goals.revision as current_goal_revision,
                frozen.contract_json,
                current_contract.contract_sha256 as current_contract_sha256
         from goal_run_links links
         join runtime_runs runs on runs.id = links.runtime_run_id
         join goals on goals.id = links.goal_id
         join acceptance_contracts frozen
           on frozen.goal_id = links.goal_id
          and frozen.goal_revision = links.goal_revision
          and frozen.contract_sha256 = links.acceptance_contract_sha256
         left join acceptance_contracts current_contract
           on current_contract.goal_id = goals.id
          and current_contract.goal_revision = goals.revision
         where links.runtime_run_id = ?`,
      )
      .get(runId) as
      | {
          goal_id: string;
          goal_revision: number;
          relation: string;
          acceptance_contract_sha256: string;
          runtime_session_id: string;
          goal_session_id: string;
          goal_status: string;
          confirmed_at: string | null;
          current_goal_revision: number;
          contract_json: string;
          current_contract_sha256: string | null;
        }
      | undefined;
    if (
      !row ||
      row.runtime_session_id !== sessionId ||
      row.goal_session_id !== sessionId ||
      !["primary", "resume", "verification"].includes(row.relation)
    )
      return null;
    const criteria = parseFrozenCriteria({
      goalId: row.goal_id,
      goalRevision: Number(row.goal_revision),
      acceptanceContractSha256: row.acceptance_contract_sha256,
      contractJson: row.contract_json,
    });
    if (!criteria) return null;
    return {
      goalId: row.goal_id,
      goalSessionId: row.goal_session_id,
      goalStatus: row.goal_status,
      goalConfirmedAt: row.confirmed_at,
      goalRevision: Number(row.goal_revision),
      currentGoalRevision: Number(row.current_goal_revision),
      acceptanceContractSha256: row.acceptance_contract_sha256,
      currentAcceptanceContractSha256: row.current_contract_sha256,
      contractJson: row.contract_json,
      sessionId,
      runId,
      relation: row.relation,
      criteria,
    };
  }

  readFinalArtifactRevision(runId: string): string | null {
    const row = this.database
      .prepare("select value_json from app_settings where key = ?")
      .get(finalArtifactRevisionSettingKey(requiredIdentifier(runId, "Runtime run ID"))) as
      | { value_json?: unknown }
      | undefined;
    if (!row) return null;
    try {
      const parsed = JSON.parse(String(row.value_json)) as {
        schemaVersion?: unknown;
        revision?: unknown;
      };
      return parsed.schemaVersion === 1 &&
        typeof parsed.revision === "string" &&
        /^[a-f0-9]{64}$/i.test(parsed.revision)
        ? parsed.revision
        : null;
    } catch {
      return null;
    }
  }

  listCommandCallEvents(input: {
    sessionId: string;
    runId: string;
  }): ToolOutcomeRuntimeMessageEvent[] {
    const rows = this.database
      .prepare(
        `select events.event_id, events.session_id, events.run_id,
                events.seq, events.payload_json
         from runtime_events events
         where events.session_id = ? and events.run_id = ?
           and events.type = 'assistant_message'
           and exists (
             select 1
             from json_each(events.payload_json, '$.message.parts') part
             where json_extract(part.value, '$.type') = 'tool_call'
               and json_extract(part.value, '$.name') in ('run_command', 'exec_command')
           )
         order by events.seq asc, events.event_id asc`,
      )
      .all(
        requiredIdentifier(input.sessionId, "Session ID"),
        requiredIdentifier(input.runId, "Runtime run ID"),
      ) as Array<{
      event_id: number;
      session_id: string;
      run_id: string;
      seq: number;
      payload_json: string;
    }>;
    return rows.map((row) => ({
      eventId: Number(row.event_id),
      sessionId: row.session_id,
      runId: row.run_id,
      seq: Number(row.seq),
      payloadJson: row.payload_json,
    }));
  }

  listToolResultEvents(input: {
    sessionId: string;
    runId: string;
    callIds: readonly string[];
  }): ToolOutcomeRuntimeMessageEvent[] {
    const callIds = [
      ...new Set(input.callIds.map((value) => requiredIdentifier(value, "Call ID"))),
    ];
    if (!callIds.length) return [];
    const placeholders = callIds.map(() => "?").join(",");
    const rows = this.database
      .prepare(
        `select events.event_id, events.session_id, events.run_id,
                events.seq, events.payload_json
         from runtime_events events
         where events.session_id = ? and events.run_id = ?
           and events.type = 'assistant_message'
           and exists (
             select 1
             from json_each(events.payload_json, '$.message.parts') part
             where json_extract(part.value, '$.type') = 'tool_result'
               and json_extract(part.value, '$.callId') in (${placeholders})
           )
         order by events.seq asc, events.event_id asc`,
      )
      .all(
        requiredIdentifier(input.sessionId, "Session ID"),
        requiredIdentifier(input.runId, "Runtime run ID"),
        ...callIds,
      ) as Array<{
      event_id: number;
      session_id: string;
      run_id: string;
      seq: number;
      payload_json: string;
    }>;
    return rows.map((row) => ({
      eventId: Number(row.event_id),
      sessionId: row.session_id,
      runId: row.run_id,
      seq: Number(row.seq),
      payloadJson: row.payload_json,
    }));
  }

  findAssistantMessageTrajectory(input: {
    sessionId: string;
    runId: string;
    messageId: string;
  }): ToolOutcomeTrajectoryMessageEvent[] {
    const rows = this.database
      .prepare(
        `select id, session_id, run_id, sequence, payload_json
         from trajectories
         where session_id = ? and run_id = ? and type = 'assistant_message'
           and json_extract(payload_json, '$.message.id') = ?
         order by sequence asc, id asc`,
      )
      .all(
        requiredIdentifier(input.sessionId, "Session ID"),
        requiredIdentifier(input.runId, "Runtime run ID"),
        requiredIdentifier(input.messageId, "Message ID"),
      ) as Array<{
      id: string;
      session_id: string;
      run_id: string;
      sequence: number;
      payload_json: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      runId: row.run_id,
      sequence: Number(row.sequence),
      payloadJson: row.payload_json,
    }));
  }

  readMessage(messageId: string): ToolOutcomeStoredMessage | null {
    const row = this.database
      .prepare(
        `select id, session_id, seq, role, parts_json, created_at
         from messages where id = ?`,
      )
      .get(requiredIdentifier(messageId, "Message ID")) as
      | {
          id: string;
          session_id: string;
          seq: number;
          role: string;
          parts_json: string;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      sessionId: row.session_id,
      seq: Number(row.seq),
      role: row.role,
      parts: parseParts(row.parts_json),
      createdAt: row.created_at,
    };
  }

  persist(records: readonly ToolOutcomeEvidenceRecord[]): void {
    if (!records.length) return;
    this.database.exec("begin immediate");
    try {
      for (const record of records) {
        const existing = this.database
          .prepare(
            `select criterion_revision, goal_revision,
                    acceptance_contract_sha256, artifact_revision, verdict, summary
             from evidence_links
             where goal_id = ? and criterion_id = ? and runtime_run_id = ?
               and source_kind = 'tool_outcome' and source_ref = ?`,
          )
          .get(record.goalId, record.criterionId, record.runId, record.sourceRef) as
          | {
              criterion_revision: number;
              goal_revision: number;
              acceptance_contract_sha256: string;
              artifact_revision: string | null;
              verdict: string;
              summary: string;
            }
          | undefined;
        if (existing) {
          if (
            Number(existing.criterion_revision) !== record.criterionRevision ||
            Number(existing.goal_revision) !== record.goalRevision ||
            existing.acceptance_contract_sha256 !== record.acceptanceContractSha256 ||
            existing.artifact_revision !== record.artifactRevision ||
            existing.verdict !== record.verdict ||
            existing.summary !== record.summary
          )
            throw new Error("Existing tool-outcome evidence conflicts with the new evaluation.");
          continue;
        }
        this.database
          .prepare(
            `insert into evidence_links (
               id, goal_id, criterion_id, criterion_revision, runtime_run_id,
               goal_revision, acceptance_contract_sha256, source_kind, source_ref,
               artifact_revision, verdict, summary, created_at
             ) values (?, ?, ?, ?, ?, ?, ?, 'tool_outcome', ?, ?, ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            record.goalId,
            record.criterionId,
            record.criterionRevision,
            record.runId,
            record.goalRevision,
            record.acceptanceContractSha256,
            record.sourceRef,
            record.artifactRevision,
            record.verdict,
            record.summary,
            record.createdAt,
          );
      }
      this.database.exec("commit");
    } catch (error) {
      try {
        this.database.exec("rollback");
      } catch {
        // Preserve the original write failure.
      }
      throw error;
    }
  }
}
