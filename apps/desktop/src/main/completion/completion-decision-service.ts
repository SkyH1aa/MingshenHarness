import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { MAX_AGENT_TEAM_MEMBERS } from "../../shared/agent-team";
import {
  COMPLETION_DECISION_SCHEMA_VERSION,
  type CompletionAcceptanceCriterionSnapshot,
  type CompletionDecision,
  type CompletionDeliveryStatus,
  type CompletionEvidenceSnapshot,
  type CompletionEvidenceSourceKind,
  type CompletionEvidenceVerdict,
  type CompletionReasonCode,
  type CompletionRuntimeStatus,
  type CompletionTeamEvidenceSnapshot,
  type CompletionUnresolvedRisk,
  type CreateCompletionDecisionInput,
  MAX_COMPLETION_ARTIFACT_REVISION_CHARS,
  MAX_COMPLETION_DECISION_ID_CHARS,
  MAX_COMPLETION_RISK_CODE_CHARS,
  MAX_COMPLETION_RISK_SUMMARY_CHARS,
  MAX_COMPLETION_UNRESOLVED_RISKS,
} from "../../shared/completion-decision";
import {
  type AcceptanceCriterion,
  canonicalAcceptanceContract,
  type GoalAcceptanceVerifierKind,
  type GoalJsonObject,
} from "../../shared/goal";
import {
  isRunSettlementPhase,
  RUN_SETTLEMENT_PHASES,
  type RunSettlementPhase,
  type RunSettlementReconciliationState,
} from "../settlement/run-settlement";

type Row = Record<string, unknown>;

export type CompletionDecisionErrorCode =
  | "COMPLETION_INVALID"
  | "COMPLETION_RUNTIME_NOT_FOUND"
  | "COMPLETION_RUNTIME_NOT_TERMINAL"
  | "COMPLETION_DECISION_CORRUPT";

export class CompletionDecisionError extends Error {
  constructor(
    readonly code: CompletionDecisionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CompletionDecisionError";
  }
}

export interface CompletionRuntimeReadModel {
  runId: string;
  sessionId: string;
  status: CompletionRuntimeStatus;
}

export interface CompletionGoalReadModel {
  goalId: string;
  sessionId: string;
  status: string;
  confirmedAt: string | null;
  goalRevision: number;
  acceptanceContractSha256: string;
  currentGoalRevision: number | null;
  currentAcceptanceContractSha256: string | null;
  criteria: CompletionAcceptanceCriterionSnapshot[];
}

export interface CompletionEvidenceReadModel {
  id: string;
  goalId: string;
  criterionId: string;
  criterionRevision: number;
  runtimeRunId: string | null;
  goalRevision: number;
  acceptanceContractSha256: string;
  sourceKind: CompletionEvidenceSourceKind;
  sourceRef: string;
  artifactRevision: string | null;
  verdict: CompletionEvidenceVerdict;
  summary: string;
  createdAt: string;
  verificationReceipt: {
    id: string;
    status: string;
    exitStatus: string;
    exitCode: number | null;
    toolCallId: string | null;
    artifactRevision: string | null;
    commandDispatchPhase: string | null;
    commandToolCallId: string | null;
    commandArtifactRevision: string | null;
    jobStatus: string | null;
    jobGoalId: string | null;
    jobGoalRevision: number | null;
    jobContractSha256: string | null;
    jobParentRunId: string | null;
  } | null;
}

export interface CompletionTeamReadModel {
  bindingId: string;
  parentRunId: string;
  parentSessionId: string;
  teamId: string;
  teamRevision: number;
  memberId: string;
  state: string;
  childSessionId: string | null;
  childRunId: string | null;
  childSessionParentId: string | null;
  childRunSessionId: string | null;
  childRunStatus: string | null;
  delegatedParentRunId: string | null;
  delegatedParentSessionId: string | null;
  delegatedParentChildSessionId: string | null;
  delegatedParentKind: string | null;
  resultMessageId: string | null;
  resultMessageSessionId: string | null;
  resultMessageRole: string | null;
  resultMessageHasText: boolean;
  resultJson: string | null;
}

export interface CompletionTeamSnapshotReadModel {
  runId: string;
  sessionId: string;
  teamId: string;
  teamRevision: number;
  memberIds: string[];
}

export interface CompletionReadModel {
  runtime: CompletionRuntimeReadModel;
  settlement: {
    phase: RunSettlementPhase;
    reconciliationState: RunSettlementReconciliationState;
  } | null;
  goal: CompletionGoalReadModel | null;
  evidence: CompletionEvidenceReadModel[];
  teamUsed: boolean;
  teamSnapshot: CompletionTeamSnapshotReadModel | null;
  teamMembers: CompletionTeamReadModel[];
}

export interface CompletionDecisionStore {
  read(runtimeRunId: string): CompletionReadModel;
  getByRuntimeRunId(runtimeRunId: string): CompletionDecision | null;
  getDeferralByRuntimeRunId(runtimeRunId: string): CompletionDecisionDeferral | null;
  insert(decision: CompletionDecision): boolean;
  insertDeferral(deferral: CompletionDecisionDeferral): boolean;
}

export interface CompletionDecisionDeferral {
  runtimeRunId: string;
  sessionId: string;
  goalId: string;
  reasonCode: "MANUAL_EVIDENCE_PENDING";
  createdAt: string;
}

export interface CompletionDecisionServiceOptions {
  now?: () => Date;
  idFactory?: () => string;
  onDecisionAvailable?: (decision: CompletionDecision) => void;
}

const SOURCE_KINDS = new Set<CompletionEvidenceSourceKind>([
  "tool_outcome",
  "office_receipt",
  "eval",
  "verification_receipt",
  "manual",
]);
const EVIDENCE_VERDICTS = new Set<CompletionEvidenceVerdict>([
  "passed",
  "failed",
  "blocked",
  "not_covered",
  "skipped",
  "not_applicable",
  "unknown",
]);
const RUNTIME_STATUSES = new Set<CompletionRuntimeStatus>([
  "completed",
  "failed",
  "interrupted",
  "blocked_policy",
]);
const SETTLEMENT_RECONCILIATION_STATES = new Set<RunSettlementReconciliationState>([
  "active",
  "needs_reconciliation",
  "settled",
]);
const VERIFIER_KINDS = new Set<GoalAcceptanceVerifierKind>([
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
const ARTIFACT_VERIFIERS = new Set<GoalAcceptanceVerifierKind>([
  "command_exit",
  "test_result",
  "artifact_exists",
  "artifact_hash",
  "artifact_content",
  "office_receipt",
  "visual_render",
]);

function fail(code: CompletionDecisionErrorCode, message: string): never {
  throw new CompletionDecisionError(code, message);
}

function text(value: unknown, name: string, maximum: number, allowEmpty = false): string {
  if (typeof value !== "string" || value.includes("\u0000"))
    return fail("COMPLETION_INVALID", `${name} must be text without null characters.`);
  const normalized = value.trim();
  if ((!allowEmpty && !normalized) || normalized.length > maximum)
    return fail(
      "COMPLETION_INVALID",
      `${name} must contain ${allowEmpty ? "0" : "1"}-${maximum} characters.`,
    );
  return normalized;
}

function nullableText(value: unknown, name: string, maximum: number): string | null {
  if (value === null || value === undefined || value === "") return null;
  return text(value, name, maximum);
}

function number(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value ?? Number.NaN);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function positiveInteger(value: unknown, name: string): number {
  const parsed = number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1)
    return fail("COMPLETION_DECISION_CORRUPT", `${name} must be a positive integer.`);
  return parsed;
}

function nullableNumber(value: unknown): number | null {
  return value === null || value === undefined ? null : number(value);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function parseJson(value: unknown, name: string): unknown {
  try {
    return JSON.parse(String(value ?? ""));
  } catch {
    return fail("COMPLETION_DECISION_CORRUPT", `Stored ${name} is not valid JSON.`);
  }
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function normalizeRisks(
  risks: readonly CompletionUnresolvedRisk[] | undefined,
): CompletionUnresolvedRisk[] {
  if (risks === undefined) return [];
  if (!Array.isArray(risks) || risks.length > MAX_COMPLETION_UNRESOLVED_RISKS)
    return fail(
      "COMPLETION_INVALID",
      `unresolvedRisks must contain at most ${MAX_COMPLETION_UNRESOLVED_RISKS} items.`,
    );
  const seen = new Set<string>();
  return risks.map((risk) => {
    const code = text(risk.code, "Risk code", MAX_COMPLETION_RISK_CODE_CHARS);
    const summary = text(risk.summary, "Risk summary", MAX_COMPLETION_RISK_SUMMARY_CHARS);
    if (seen.has(code)) return fail("COMPLETION_INVALID", `Risk code ${code} must be unique.`);
    seen.add(code);
    return { code, summary };
  });
}

function criterionFromContract(value: unknown, goalId: string): AcceptanceCriterion {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return fail(
      "COMPLETION_DECISION_CORRUPT",
      "Acceptance contract contains an invalid criterion.",
    );
  const row = value as Record<string, unknown>;
  const verifierKind = String(row.verifierKind ?? "") as GoalAcceptanceVerifierKind;
  if (!VERIFIER_KINDS.has(verifierKind))
    return fail("COMPLETION_DECISION_CORRUPT", "Acceptance contract verifier is unsupported.");
  if (!row.specJson || typeof row.specJson !== "object" || Array.isArray(row.specJson))
    return fail("COMPLETION_DECISION_CORRUPT", "Acceptance criterion spec must be an object.");
  return {
    id: text(row.id, "Criterion ID", MAX_COMPLETION_DECISION_ID_CHARS),
    goalId,
    statement: text(row.statement, "Criterion statement", 2_000),
    verifierKind,
    specJson: clone(row.specJson) as GoalJsonObject,
    mandatory: row.mandatory === true,
    ordinal: Number.isSafeInteger(row.ordinal) ? Number(row.ordinal) : -1,
    revision: positiveInteger(row.revision, "Criterion revision"),
  };
}

function parseAcceptanceContract(
  goal: Omit<CompletionGoalReadModel, "criteria">,
  contractJson: string,
): CompletionAcceptanceCriterionSnapshot[] {
  const parsed = parseJson(contractJson, "acceptance contract") as Record<string, unknown>;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    parsed.goalId !== goal.goalId ||
    parsed.goalRevision !== goal.goalRevision ||
    !Array.isArray(parsed.acceptanceCriteria)
  )
    return fail("COMPLETION_DECISION_CORRUPT", "Acceptance contract identity is invalid.");
  const criteria = parsed.acceptanceCriteria.map((item) =>
    criterionFromContract(item, goal.goalId),
  );
  const ids = new Set<string>();
  const ordinals = new Set<number>();
  for (const criterion of criteria) {
    if (criterion.ordinal < 0 || ids.has(criterion.id) || ordinals.has(criterion.ordinal))
      return fail("COMPLETION_DECISION_CORRUPT", "Acceptance contract criteria are ambiguous.");
    ids.add(criterion.id);
    ordinals.add(criterion.ordinal);
  }
  const canonical = canonicalAcceptanceContract(goal.goalId, goal.goalRevision, criteria);
  if (canonical !== contractJson || digest(canonical) !== goal.acceptanceContractSha256)
    return fail("COMPLETION_DECISION_CORRUPT", "Acceptance contract fingerprint is invalid.");
  return criteria
    .sort((left, right) => left.ordinal - right.ordinal || left.id.localeCompare(right.id))
    .map((criterion) => ({
      id: criterion.id,
      statement: criterion.statement,
      verifierKind: criterion.verifierKind,
      specJson: clone(criterion.specJson),
      mandatory: criterion.mandatory,
      ordinal: criterion.ordinal,
      revision: criterion.revision,
    }));
}

interface EvidenceEvaluation {
  snapshot: CompletionEvidenceSnapshot["criteria"][number];
  state: "passed" | "failed" | "incomplete";
}

function evaluationForCriterion(
  criterion: CompletionAcceptanceCriterionSnapshot,
  candidate: CompletionEvidenceReadModel | undefined,
  artifactRevision: string | null,
  runtimeRunId: string,
): EvidenceEvaluation {
  const base = {
    criterionId: criterion.id,
    criterionRevision: criterion.revision,
    mandatory: criterion.mandatory,
    verifierKind: criterion.verifierKind,
    evidenceId: candidate?.id ?? null,
    sourceKind: candidate?.sourceKind ?? null,
    sourceRef: candidate?.sourceRef ?? null,
    verdict: candidate?.verdict ?? ("missing" as const),
    artifactRevision: candidate?.artifactRevision ?? null,
    createdAt: candidate?.createdAt ?? null,
  };
  if (!candidate)
    return {
      snapshot: { ...base, covered: false, issue: "No evidence record exists." },
      state: "incomplete",
    };
  if (candidate.runtimeRunId !== runtimeRunId)
    return {
      snapshot: {
        ...base,
        covered: false,
        issue: "Evidence is not bound to the terminal runtime run.",
      },
      state: "incomplete",
    };
  if (candidate.verdict !== "passed")
    return {
      snapshot: {
        ...base,
        covered: false,
        issue: `Latest evidence verdict is ${candidate.verdict}.`,
      },
      state: candidate.verdict === "failed" ? "failed" : "incomplete",
    };
  if (candidate.sourceKind === "verification_receipt") {
    const receipt = candidate.verificationReceipt;
    if (
      receipt?.status !== "passed" ||
      receipt.exitStatus !== "exited" ||
      receipt.exitCode !== 0 ||
      receipt.commandDispatchPhase !== "settled" ||
      !receipt.toolCallId ||
      !receipt.commandToolCallId ||
      receipt.toolCallId !== receipt.commandToolCallId ||
      receipt.artifactRevision !== candidate.artifactRevision ||
      receipt.commandArtifactRevision !== candidate.artifactRevision ||
      receipt.jobStatus !== "passed" ||
      receipt.jobGoalId !== candidate.goalId ||
      receipt.jobGoalRevision !== candidate.goalRevision ||
      receipt.jobContractSha256 !== candidate.acceptanceContractSha256 ||
      receipt.jobParentRunId !== runtimeRunId
    )
      return {
        snapshot: {
          ...base,
          covered: false,
          issue: "Verification receipt is not a settled, goal-bound passing receipt.",
        },
        state: "incomplete",
      };
  }
  if (ARTIFACT_VERIFIERS.has(criterion.verifierKind)) {
    if (!artifactRevision || candidate.artifactRevision !== artifactRevision)
      return {
        snapshot: {
          ...base,
          covered: false,
          issue: "Evidence artifact revision does not match the completion artifact.",
        },
        state: "incomplete",
      };
  } else if (artifactRevision !== null && candidate.artifactRevision !== artifactRevision) {
    return {
      snapshot: {
        ...base,
        covered: false,
        issue: "Evidence belongs to a different artifact revision.",
      },
      state: "incomplete",
    };
  }
  return {
    snapshot: { ...base, covered: true, issue: null },
    state: "passed",
  };
}

function parseTeamResult(resultJson: string | null): {
  outcome: string | null;
  resultRef: string | null;
} {
  if (!resultJson) return { outcome: null, resultRef: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(resultJson);
  } catch {
    return { outcome: null, resultRef: null };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return { outcome: null, resultRef: null };
  const row = parsed as Record<string, unknown>;
  return {
    outcome: typeof row.outcome === "string" ? row.outcome : null,
    resultRef:
      typeof row.resultRef === "string" && row.resultRef.trim() ? row.resultRef.trim() : null,
  };
}

function parseTeamSnapshot(
  value: unknown,
  runtimeRunId: string,
  runtimeSessionId: string,
): CompletionTeamSnapshotReadModel | null {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const run = parsed as Record<string, unknown>;
  const snapshot =
    run.snapshot && typeof run.snapshot === "object" && !Array.isArray(run.snapshot)
      ? (run.snapshot as Record<string, unknown>)
      : null;
  if (
    !snapshot ||
    snapshot.runId !== runtimeRunId ||
    snapshot.sessionId !== runtimeSessionId ||
    typeof snapshot.teamId !== "string" ||
    !snapshot.teamId.trim() ||
    !Number.isSafeInteger(snapshot.teamRevision) ||
    Number(snapshot.teamRevision) < 1 ||
    !Array.isArray(snapshot.members) ||
    snapshot.members.length === 0 ||
    snapshot.members.length > MAX_AGENT_TEAM_MEMBERS
  )
    return null;
  const memberIds: string[] = [];
  for (const value of snapshot.members) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const member = value as Record<string, unknown>;
    if (
      typeof member.id !== "string" ||
      !member.id.trim() ||
      typeof member.agentProfileId !== "string" ||
      !member.agentProfileId.trim()
    )
      return null;
    memberIds.push(member.id);
  }
  if (new Set(memberIds).size !== memberIds.length) return null;
  return {
    runId: runtimeRunId,
    sessionId: runtimeSessionId,
    teamId: snapshot.teamId,
    teamRevision: Number(snapshot.teamRevision),
    memberIds,
  };
}

function evaluateTeams(
  teamMembers: readonly CompletionTeamReadModel[],
  teamUsed: boolean,
  teamSnapshot: CompletionTeamSnapshotReadModel | null,
  runtimeRunId: string,
  runtimeSessionId: string,
): {
  snapshots: CompletionTeamEvidenceSnapshot[];
  state: "passed" | "failed" | "incomplete";
  risks: CompletionUnresolvedRisk[];
} {
  let failed = false;
  const teamRelevant = teamUsed || teamMembers.length > 0;
  let incomplete = teamRelevant && !teamSnapshot;
  const risks: CompletionUnresolvedRisk[] = [];
  if (teamRelevant && !teamSnapshot)
    risks.push({
      code: "TEAM_PREPARATION_INVALID",
      summary: "The prepared Agent Team snapshot is missing or invalid.",
    });

  const bindingsByMember = new Map<string, CompletionTeamReadModel[]>();
  for (const member of teamMembers) {
    const entries = bindingsByMember.get(member.memberId) ?? [];
    entries.push(member);
    bindingsByMember.set(member.memberId, entries);
  }
  if (teamSnapshot) {
    const expected = new Set(teamSnapshot.memberIds);
    const unexpected = [...bindingsByMember.keys()].filter((memberId) => !expected.has(memberId));
    const missing = teamSnapshot.memberIds.filter((memberId) => !bindingsByMember.has(memberId));
    const duplicated = [...bindingsByMember.entries()]
      .filter(([, bindings]) => bindings.length !== 1)
      .map(([memberId]) => memberId);
    if (missing.length || unexpected.length || duplicated.length) {
      incomplete = true;
      risks.push({
        code: "TEAM_MEMBER_SET_MISMATCH",
        summary: [
          missing.length ? `missing: ${missing.join(", ")}` : "",
          unexpected.length ? `unexpected: ${unexpected.join(", ")}` : "",
          duplicated.length ? `duplicate bindings: ${duplicated.join(", ")}` : "",
        ]
          .filter(Boolean)
          .join("; "),
      });
    }
  }

  const snapshots = teamMembers
    .map((member) => {
      const result = parseTeamResult(member.resultJson);
      let issue: string | null = null;
      if (
        member.state !== "settled" ||
        result.outcome !== "completed" ||
        !result.resultRef ||
        !member.childSessionId ||
        !member.childRunId
      ) {
        if (
          member.state === "failed" ||
          member.state === "cancelled" ||
          result.outcome === "failed" ||
          result.outcome === "cancelled"
        )
          failed = true;
        else incomplete = true;
        issue = "Team member is not settled with a completed durable result.";
      } else if (
        !teamSnapshot?.memberIds.includes(member.memberId) ||
        member.parentRunId !== runtimeRunId ||
        member.parentSessionId !== runtimeSessionId ||
        member.teamId !== teamSnapshot.teamId ||
        member.teamRevision !== teamSnapshot.teamRevision ||
        result.resultRef !== `child-run:${member.childRunId}` ||
        member.childSessionParentId !== runtimeSessionId ||
        member.childRunSessionId !== member.childSessionId ||
        member.childRunStatus !== "completed" ||
        member.delegatedParentRunId !== member.parentRunId ||
        member.delegatedParentSessionId !== runtimeSessionId ||
        member.delegatedParentChildSessionId !== member.childSessionId ||
        member.delegatedParentKind !== "team" ||
        !member.resultMessageId ||
        member.resultMessageSessionId !== member.childSessionId ||
        member.resultMessageRole !== "assistant" ||
        !member.resultMessageHasText
      ) {
        incomplete = true;
        issue =
          "Team member binding, child ownership, or result message does not match the prepared team.";
      }
      return {
        bindingId: member.bindingId,
        memberId: member.memberId,
        state: member.state,
        outcome: result.outcome,
        resultRef: result.resultRef,
        issue,
      } satisfies CompletionTeamEvidenceSnapshot;
    })
    .sort((left, right) => left.memberId.localeCompare(right.memberId));
  return {
    snapshots,
    state: failed ? "failed" : incomplete ? "incomplete" : "passed",
    risks,
  };
}

function decideStatus(input: {
  runtimeStatus: CompletionRuntimeStatus;
  settlementReady: boolean;
  goal: CompletionGoalReadModel | null;
  goalBindingIssue: string | null;
  criteria: readonly EvidenceEvaluation[];
  teamState: "passed" | "failed" | "incomplete";
  risks: readonly CompletionUnresolvedRisk[];
}): { deliveryStatus: CompletionDeliveryStatus; reasonCode: CompletionReasonCode } {
  if (input.runtimeStatus === "failed")
    return { deliveryStatus: "failed", reasonCode: "RUNTIME_FAILED" };
  if (input.runtimeStatus === "interrupted")
    return { deliveryStatus: "partial", reasonCode: "RUNTIME_INTERRUPTED" };
  if (input.runtimeStatus === "blocked_policy")
    return { deliveryStatus: "blocked", reasonCode: "RUNTIME_BLOCKED_POLICY" };
  if (input.runtimeStatus !== "completed")
    return fail(
      "COMPLETION_RUNTIME_NOT_TERMINAL",
      "Runtime status is not a known terminal outcome.",
    );
  if (!input.settlementReady)
    return { deliveryStatus: "blocked", reasonCode: "SETTLEMENT_NOT_READY" };
  if (!input.goal) return { deliveryStatus: "blocked", reasonCode: "GOAL_BINDING_MISSING" };
  if (input.goalBindingIssue === "GOAL_BINDING_STALE")
    return { deliveryStatus: "blocked", reasonCode: "GOAL_BINDING_STALE" };
  if (input.goalBindingIssue === "ACCEPTANCE_CONTRACT_INVALID")
    return { deliveryStatus: "blocked", reasonCode: "ACCEPTANCE_CONTRACT_INVALID" };
  if (input.goalBindingIssue === "GOAL_NOT_ACTIVE")
    return { deliveryStatus: "blocked", reasonCode: "GOAL_NOT_ACTIVE" };
  if (input.criteria.some((criterion) => criterion.state === "failed"))
    return { deliveryStatus: "failed", reasonCode: "ACCEPTANCE_FAILED" };
  if (input.teamState === "failed") return { deliveryStatus: "partial", reasonCode: "TEAM_FAILED" };
  if (input.teamState === "incomplete")
    return { deliveryStatus: "partial", reasonCode: "TEAM_INCOMPLETE" };
  if (input.criteria.some((criterion) => criterion.state === "incomplete")) {
    return { deliveryStatus: "blocked", reasonCode: "ACCEPTANCE_INCOMPLETE" };
  }
  if (input.risks.length > 0) return { deliveryStatus: "partial", reasonCode: "UNRESOLVED_RISKS" };
  return { deliveryStatus: "delivered", reasonCode: "VERIFIED" };
}

function settlementReady(settlement: CompletionReadModel["settlement"]): boolean {
  if (!settlement || settlement.reconciliationState === "needs_reconciliation") return false;
  return (
    RUN_SETTLEMENT_PHASES.indexOf(settlement.phase) >=
    RUN_SETTLEMENT_PHASES.indexOf("runtime_settled")
  );
}

export class SqliteCompletionDecisionStore implements CompletionDecisionStore {
  constructor(private readonly database: DatabaseSync) {}

  read(runtimeRunId: string): CompletionReadModel {
    const runtimeRow = this.database
      .prepare("select id, session_id, status from runtime_runs where id = ?")
      .get(runtimeRunId) as Row | undefined;
    if (!runtimeRow)
      return fail("COMPLETION_RUNTIME_NOT_FOUND", `Runtime run ${runtimeRunId} does not exist.`);
    const runtimeStatus = String(runtimeRow.status ?? "");
    if (!RUNTIME_STATUSES.has(runtimeStatus as CompletionRuntimeStatus))
      return fail(
        "COMPLETION_RUNTIME_NOT_TERMINAL",
        `Runtime run ${runtimeRunId} is not in a terminal status.`,
      );
    const runtime: CompletionRuntimeReadModel = {
      runId: String(runtimeRow.id),
      sessionId: String(runtimeRow.session_id),
      status: runtimeStatus as CompletionRuntimeStatus,
    };
    const settlementRow = this.database
      .prepare(
        `select phase, reconciliation_state
         from run_settlements
         where run_id = ?`,
      )
      .get(runtimeRunId) as Row | undefined;
    let settlement: CompletionReadModel["settlement"] = null;
    if (settlementRow) {
      const phase = String(settlementRow.phase ?? "");
      const reconciliationState = String(
        settlementRow.reconciliation_state ?? "",
      ) as RunSettlementReconciliationState;
      if (
        !isRunSettlementPhase(phase) ||
        !SETTLEMENT_RECONCILIATION_STATES.has(reconciliationState)
      )
        return fail("COMPLETION_DECISION_CORRUPT", "Run settlement state is invalid.");
      settlement = { phase, reconciliationState };
    }

    const link = this.database
      .prepare(
        `select l.goal_id, l.goal_revision, l.acceptance_contract_sha256,
          g.session_id as goal_session_id, g.status as goal_status, g.confirmed_at,
          g.revision as current_goal_revision,
          frozen_contract.contract_json,
          current_contract.contract_sha256 as current_contract_sha256
         from goal_run_links l
         left join goals g on g.id = l.goal_id
         left join acceptance_contracts frozen_contract
           on frozen_contract.goal_id = l.goal_id
          and frozen_contract.goal_revision = l.goal_revision
         left join acceptance_contracts current_contract
           on current_contract.goal_id = g.id
          and current_contract.goal_revision = g.revision
         where l.runtime_run_id = ?`,
      )
      .get(runtimeRunId) as Row | undefined;

    let goal: CompletionGoalReadModel | null = null;
    if (link && typeof link.contract_json === "string") {
      const identity = {
        goalId: String(link.goal_id),
        sessionId: String(link.goal_session_id),
        status: String(link.goal_status),
        confirmedAt: stringOrNull(link.confirmed_at),
        goalRevision: positiveInteger(link.goal_revision, "Goal revision"),
        acceptanceContractSha256: String(link.acceptance_contract_sha256),
        currentGoalRevision: nullableNumber(link.current_goal_revision),
        currentAcceptanceContractSha256: stringOrNull(link.current_contract_sha256),
      };
      goal = {
        ...identity,
        criteria: parseAcceptanceContract(identity, link.contract_json),
      };
    }

    const evidenceRows = this.database
      .prepare(
        `select e.*,
          r.status as receipt_status, r.exit_status as receipt_exit_status,
          r.exit_code as receipt_exit_code, r.tool_call_id as receipt_tool_call_id,
          r.artifact_revision as receipt_artifact_revision,
          c.dispatch_phase as command_dispatch_phase,
          c.tool_call_id as command_tool_call_id,
          c.artifact_revision as command_artifact_revision,
          j.status as job_status, j.goal_id as job_goal_id,
          j.goal_revision as job_goal_revision,
          j.acceptance_contract_sha256 as job_contract_sha256,
          j.parent_run_id as job_parent_run_id
         from evidence_links e
         left join verification_receipts r
           on e.source_kind = 'verification_receipt' and r.id = e.source_ref
         left join verification_commands c on c.id = r.command_id
         left join verification_jobs j on j.id = r.job_id
         where e.goal_id = ?
         order by e.created_at desc, e.id desc`,
      )
      .all(goal?.goalId ?? "") as Row[];

    const evidence = evidenceRows.map((row): CompletionEvidenceReadModel => {
      const sourceKind = String(row.source_kind) as CompletionEvidenceSourceKind;
      const verdict = String(row.verdict) as CompletionEvidenceVerdict;
      if (!SOURCE_KINDS.has(sourceKind) || !EVIDENCE_VERDICTS.has(verdict))
        return fail("COMPLETION_DECISION_CORRUPT", "Stored evidence has an unsupported enum.");
      return {
        id: String(row.id),
        goalId: String(row.goal_id),
        criterionId: String(row.criterion_id),
        criterionRevision: positiveInteger(row.criterion_revision, "Evidence criterion revision"),
        runtimeRunId: stringOrNull(row.runtime_run_id),
        goalRevision: positiveInteger(row.goal_revision, "Evidence goal revision"),
        acceptanceContractSha256: String(row.acceptance_contract_sha256),
        sourceKind,
        sourceRef: String(row.source_ref),
        artifactRevision: stringOrNull(row.artifact_revision),
        verdict,
        summary: String(row.summary),
        createdAt: String(row.created_at),
        verificationReceipt:
          sourceKind === "verification_receipt"
            ? {
                id: stringOrNull(row.receipt_status) ? String(row.source_ref) : "",
                status: String(row.receipt_status ?? ""),
                exitStatus: String(row.receipt_exit_status ?? ""),
                exitCode: nullableNumber(row.receipt_exit_code),
                toolCallId: stringOrNull(row.receipt_tool_call_id),
                artifactRevision: stringOrNull(row.receipt_artifact_revision),
                commandDispatchPhase: stringOrNull(row.command_dispatch_phase),
                commandToolCallId: stringOrNull(row.command_tool_call_id),
                commandArtifactRevision: stringOrNull(row.command_artifact_revision),
                jobStatus: stringOrNull(row.job_status),
                jobGoalId: stringOrNull(row.job_goal_id),
                jobGoalRevision: nullableNumber(row.job_goal_revision),
                jobContractSha256: stringOrNull(row.job_contract_sha256),
                jobParentRunId: stringOrNull(row.job_parent_run_id),
              }
            : null,
      };
    });

    const teamMembers = (
      this.database
        .prepare(
          `select b.id, b.parent_run_id, b.parent_session_id, b.team_id, b.team_revision, b.member_id,
             b.state, b.child_session_id, b.child_run_id, b.result_message_id,
             b.result_json,
             child_session.parent_session_id as child_session_parent_id,
             child_run.session_id as child_run_session_id,
             child_run.status as child_run_status,
             case
               when delegated_parent.value_json is not null
                 and json_valid(delegated_parent.value_json)
               then json_extract(delegated_parent.value_json, '$.parentRunId')
             end as delegated_parent_run_id,
             case
               when delegated_parent.value_json is not null
                 and json_valid(delegated_parent.value_json)
               then json_extract(delegated_parent.value_json, '$.parentSessionId')
             end as delegated_parent_session_id,
             case
               when delegated_parent.value_json is not null
                 and json_valid(delegated_parent.value_json)
               then json_extract(delegated_parent.value_json, '$.childSessionId')
             end as delegated_parent_child_session_id,
             case
               when delegated_parent.value_json is not null
                 and json_valid(delegated_parent.value_json)
               then json_extract(delegated_parent.value_json, '$.kind')
             end as delegated_parent_kind,
             result_message.session_id as result_message_session_id,
             result_message.role as result_message_role,
             case
               when result_message.id is not null
                 and json_valid(result_message.parts_json)
                 and exists (
                   select 1
                   from json_each(result_message.parts_json) as part
                   where case when part.type = 'object'
                     then json_extract(part.value, '$.type') end = 'text'
                     and length(trim(json_extract(part.value, '$.text'))) > 0
                 )
               then 1 else 0
             end as result_message_has_text
           from team_member_bindings b
           left join sessions child_session on child_session.id = b.child_session_id
           left join runtime_runs child_run on child_run.id = b.child_run_id
           left join app_settings delegated_parent
             on delegated_parent.key = 'scheduler.parentRun.' || b.child_run_id
           left join messages result_message
             on result_message.id = b.result_message_id
            and result_message.session_id = b.child_session_id
           where b.parent_run_id = ?
           order by b.wave, b.member_id, b.id`,
        )
        .all(runtimeRunId) as Row[]
    ).map(
      (row): CompletionTeamReadModel => ({
        bindingId: String(row.id),
        parentRunId: String(row.parent_run_id),
        parentSessionId: String(row.parent_session_id),
        teamId: String(row.team_id),
        teamRevision: positiveInteger(row.team_revision, "Team revision"),
        memberId: String(row.member_id),
        state: String(row.state),
        childSessionId: stringOrNull(row.child_session_id),
        childRunId: stringOrNull(row.child_run_id),
        childSessionParentId: stringOrNull(row.child_session_parent_id),
        childRunSessionId: stringOrNull(row.child_run_session_id),
        childRunStatus: stringOrNull(row.child_run_status),
        delegatedParentRunId: stringOrNull(row.delegated_parent_run_id),
        delegatedParentSessionId: stringOrNull(row.delegated_parent_session_id),
        delegatedParentChildSessionId: stringOrNull(row.delegated_parent_child_session_id),
        delegatedParentKind: stringOrNull(row.delegated_parent_kind),
        resultMessageId: stringOrNull(row.result_message_id),
        resultMessageSessionId: stringOrNull(row.result_message_session_id),
        resultMessageRole: stringOrNull(row.result_message_role),
        resultMessageHasText: Number(row.result_message_has_text ?? 0) === 1,
        resultJson: stringOrNull(row.result_json),
      }),
    );
    const teamRunRow = this.database
      .prepare("select value_json from app_settings where key = ? limit 1")
      .get(`agentTeams.run.${runtimeRunId}`) as Row | undefined;
    const teamUsed = teamRunRow !== undefined;
    const teamSnapshot = teamRunRow
      ? parseTeamSnapshot(teamRunRow.value_json, runtimeRunId, runtime.sessionId)
      : null;

    return { runtime, settlement, goal, evidence, teamUsed, teamSnapshot, teamMembers };
  }

  getByRuntimeRunId(runtimeRunId: string): CompletionDecision | null {
    const row = this.database
      .prepare("select * from completion_decisions where runtime_run_id = ?")
      .get(runtimeRunId) as Row | undefined;
    return row ? this.mapDecision(row) : null;
  }

  getDeferralByRuntimeRunId(runtimeRunId: string): CompletionDecisionDeferral | null {
    const row = this.database
      .prepare("select * from completion_decision_deferrals where runtime_run_id = ?")
      .get(runtimeRunId) as Row | undefined;
    if (!row) return null;
    return {
      runtimeRunId: String(row.runtime_run_id),
      sessionId: String(row.session_id),
      goalId: String(row.goal_id),
      reasonCode: String(row.reason_code) as CompletionDecisionDeferral["reasonCode"],
      createdAt: String(row.created_at),
    };
  }

  insert(decision: CompletionDecision): boolean {
    const inserted = this.database
      .prepare(
        `insert into completion_decisions(
          id, runtime_run_id, session_id, goal_id, runtime_status, delivery_status,
          reason_code, criteria_snapshot_sha256, evidence_snapshot_json,
          unresolved_risks_json, artifact_revision, created_at
        ) values(?,?,?,?,?,?,?,?,?,?,?,?)
        on conflict(runtime_run_id) do nothing`,
      )
      .run(
        decision.id,
        decision.runtimeRunId,
        decision.sessionId,
        decision.goalId,
        decision.runtimeStatus,
        decision.deliveryStatus,
        decision.reasonCode,
        decision.criteriaSnapshotSha256,
        JSON.stringify(decision.evidenceSnapshot),
        JSON.stringify(decision.unresolvedRisks),
        decision.artifactRevision,
        decision.createdAt,
      );
    return Number(inserted.changes) === 1;
  }

  insertDeferral(deferral: CompletionDecisionDeferral): boolean {
    const inserted = this.database
      .prepare(
        `insert into completion_decision_deferrals(
          runtime_run_id, session_id, goal_id, reason_code, created_at
        ) values(?,?,?,?,?)
        on conflict(runtime_run_id) do nothing`,
      )
      .run(
        deferral.runtimeRunId,
        deferral.sessionId,
        deferral.goalId,
        deferral.reasonCode,
        deferral.createdAt,
      );
    return Number(inserted.changes) === 1;
  }

  private mapDecision(row: Row): CompletionDecision {
    const evidenceSnapshot = parseJson(row.evidence_snapshot_json, "completion evidence snapshot");
    const unresolvedRisks = parseJson(row.unresolved_risks_json, "completion unresolved risks");
    if (
      !evidenceSnapshot ||
      typeof evidenceSnapshot !== "object" ||
      Array.isArray(evidenceSnapshot) ||
      !Array.isArray(unresolvedRisks)
    )
      return fail("COMPLETION_DECISION_CORRUPT", "Stored completion decision JSON is invalid.");
    return {
      id: String(row.id),
      runtimeRunId: String(row.runtime_run_id),
      sessionId: String(row.session_id),
      goalId: stringOrNull(row.goal_id),
      runtimeStatus: String(row.runtime_status) as CompletionRuntimeStatus,
      deliveryStatus: String(row.delivery_status) as CompletionDeliveryStatus,
      reasonCode: String(row.reason_code) as CompletionReasonCode,
      criteriaSnapshotSha256: String(row.criteria_snapshot_sha256),
      evidenceSnapshot: evidenceSnapshot as CompletionEvidenceSnapshot,
      unresolvedRisks: clone(unresolvedRisks as CompletionUnresolvedRisk[]),
      artifactRevision: stringOrNull(row.artifact_revision),
      createdAt: String(row.created_at),
    };
  }
}

export class CompletionDecisionService {
  private readonly now: () => Date;
  private readonly idFactory: () => string;
  private readonly onDecisionAvailable: ((decision: CompletionDecision) => void) | null;

  constructor(
    private readonly store: CompletionDecisionStore,
    options: CompletionDecisionServiceOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.idFactory = options.idFactory ?? randomUUID;
    this.onDecisionAvailable = options.onDecisionAvailable ?? null;
  }

  getByRuntimeRunId(runtimeRunId: string): CompletionDecision | null {
    const normalized = text(runtimeRunId, "runtimeRunId", MAX_COMPLETION_DECISION_ID_CHARS);
    const decision = this.store.getByRuntimeRunId(normalized);
    if (!decision) return null;
    const model = this.store.read(normalized);
    return clone(this.revalidateDeliveredDecision(decision, model));
  }

  deferForManualEvidence(runtimeRunId: string): CompletionDecisionDeferral {
    const normalized = text(runtimeRunId, "runtimeRunId", MAX_COMPLETION_DECISION_ID_CHARS);
    if (this.store.getByRuntimeRunId(normalized))
      return fail(
        "COMPLETION_DECISION_CORRUPT",
        "A terminal completion decision already exists for this run.",
      );
    const model = this.store.read(normalized);
    if (!model.goal)
      return fail("COMPLETION_DECISION_CORRUPT", "Manual evidence deferral requires a Goal link.");
    if (!settlementReady(model.settlement))
      return fail(
        "COMPLETION_DECISION_CORRUPT",
        "Manual evidence deferral requires a runtime-settled run.",
      );
    const deferral: CompletionDecisionDeferral = {
      runtimeRunId: normalized,
      sessionId: model.runtime.sessionId,
      goalId: model.goal.goalId,
      reasonCode: "MANUAL_EVIDENCE_PENDING",
      createdAt: this.now().toISOString(),
    };
    if (this.store.insertDeferral(deferral)) return clone(deferral);
    const existing = this.store.getDeferralByRuntimeRunId(normalized);
    if (
      existing &&
      existing.sessionId === deferral.sessionId &&
      existing.goalId === deferral.goalId &&
      existing.reasonCode === deferral.reasonCode
    )
      return clone(existing);
    return fail("COMPLETION_DECISION_CORRUPT", "Manual evidence deferral could not be persisted.");
  }

  decide(input: CreateCompletionDecisionInput): CompletionDecision {
    const runtimeRunId = text(input.runtimeRunId, "runtimeRunId", MAX_COMPLETION_DECISION_ID_CHARS);
    const model = this.store.read(runtimeRunId);
    if (!RUNTIME_STATUSES.has(model.runtime.status))
      return fail(
        "COMPLETION_RUNTIME_NOT_TERMINAL",
        "Runtime status is not a known terminal outcome.",
      );
    const existing = this.store.getByRuntimeRunId(runtimeRunId);
    if (existing) {
      const revalidated = this.revalidateDeliveredDecision(existing, model);
      this.onDecisionAvailable?.(clone(revalidated));
      return revalidated;
    }

    const artifactRevision = nullableText(
      input.artifactRevision,
      "artifactRevision",
      MAX_COMPLETION_ARTIFACT_REVISION_CHARS,
    );
    const suppliedRisks = normalizeRisks(input.unresolvedRisks);
    const hasReadySettlement = settlementReady(model.settlement);
    const criteria = model.goal?.criteria ?? [];
    const contractHash =
      model.goal?.acceptanceContractSha256 ??
      digest(
        JSON.stringify({
          schemaVersion: COMPLETION_DECISION_SCHEMA_VERSION,
          goalId: null,
          goalRevision: null,
          acceptanceCriteria: [],
        }),
      );

    let goalBindingIssue: string | null = null;
    if (
      model.goal &&
      (model.goal.sessionId !== model.runtime.sessionId ||
        !model.goal.confirmedAt ||
        !["active", "delivered"].includes(model.goal.status))
    )
      goalBindingIssue = "GOAL_NOT_ACTIVE";
    if (
      model.goal &&
      (model.goal.goalRevision < 1 ||
        model.goal.acceptanceContractSha256.length !== 64 ||
        model.goal.currentGoalRevision !== model.goal.goalRevision ||
        model.goal.currentAcceptanceContractSha256 !== model.goal.acceptanceContractSha256)
    )
      goalBindingIssue = "GOAL_BINDING_STALE";

    const evidenceByCriterion = new Map<string, CompletionEvidenceReadModel>();
    for (const evidence of model.evidence) {
      const key = `${evidence.criterionId}\u0000${evidence.criterionRevision}`;
      if (
        evidence.goalId !== model.goal?.goalId ||
        evidence.goalRevision !== model.goal.goalRevision ||
        evidence.acceptanceContractSha256 !== model.goal.acceptanceContractSha256 ||
        evidenceByCriterion.has(key)
      )
        continue;
      evidenceByCriterion.set(key, evidence);
    }
    const criterionEvaluations = criteria.map((criterion) =>
      evaluationForCriterion(
        criterion,
        evidenceByCriterion.get(`${criterion.id}\u0000${criterion.revision}`),
        artifactRevision,
        runtimeRunId,
      ),
    );
    const mandatoryEvaluations = criterionEvaluations.filter(
      (criterion) => criterion.snapshot.mandatory,
    );
    const teamEvaluation = evaluateTeams(
      model.teamMembers,
      model.teamUsed,
      model.teamSnapshot,
      runtimeRunId,
      model.runtime.sessionId,
    );
    const unresolvedRisks = [...suppliedRisks, ...teamEvaluation.risks];
    if (model.teamUsed && model.teamMembers.length === 0)
      unresolvedRisks.push({
        code: "TEAM_MEMBERS_NOT_BOUND",
        summary: "The run used an Agent Team but has no durable member binding.",
      });
    if (model.goal && mandatoryEvaluations.length === 0)
      unresolvedRisks.push({
        code: "MANDATORY_ACCEPTANCE_EMPTY",
        summary: "The Goal has no mandatory acceptance criterion.",
      });
    if (!hasReadySettlement)
      unresolvedRisks.push({
        code: "SETTLEMENT_NOT_READY",
        summary:
          "The run settlement must reach runtime_settled without pending reconciliation before completion can be delivered.",
      });
    if (goalBindingIssue)
      unresolvedRisks.push({
        code: goalBindingIssue,
        summary: "The Goal binding is not current and eligible for delivery.",
      });
    for (const criterion of mandatoryEvaluations) {
      if (criterion.snapshot.issue)
        unresolvedRisks.push({
          code: `CRITERION_${criterion.snapshot.criterionId}`,
          summary: criterion.snapshot.issue,
        });
    }
    for (const team of teamEvaluation.snapshots) {
      if (team.issue)
        unresolvedRisks.push({
          code: `TEAM_${team.memberId}`,
          summary: team.issue,
        });
    }

    const status = decideStatus({
      runtimeStatus: model.runtime.status,
      settlementReady: hasReadySettlement,
      goal: model.goal,
      goalBindingIssue,
      criteria: mandatoryEvaluations,
      teamState: teamEvaluation.state,
      risks: unresolvedRisks,
    });
    const evaluationBlocksDelivered =
      model.runtime.status !== "completed" ||
      !hasReadySettlement ||
      goalBindingIssue !== null ||
      mandatoryEvaluations.length === 0 ||
      mandatoryEvaluations.some((criterion) => criterion.state !== "passed") ||
      teamEvaluation.state !== "passed" ||
      unresolvedRisks.length > 0;
    if (evaluationBlocksDelivered && status.deliveryStatus === "delivered")
      return fail("COMPLETION_DECISION_CORRUPT", "Completion delivery gate was bypassed.");

    const decision: CompletionDecision = {
      id: text(this.idFactory(), "decision ID", MAX_COMPLETION_DECISION_ID_CHARS),
      runtimeRunId,
      sessionId: model.runtime.sessionId,
      goalId: model.goal?.goalId ?? null,
      runtimeStatus: model.runtime.status,
      deliveryStatus: status.deliveryStatus,
      reasonCode: status.reasonCode,
      criteriaSnapshotSha256: contractHash,
      evidenceSnapshot: {
        schemaVersion: COMPLETION_DECISION_SCHEMA_VERSION,
        criteria: criterionEvaluations.map((criterion) => criterion.snapshot),
        teams: teamEvaluation.snapshots,
      },
      unresolvedRisks,
      artifactRevision,
      createdAt: this.now().toISOString(),
    };
    if (!this.store.insert(decision)) {
      const concurrent = this.store.getByRuntimeRunId(runtimeRunId);
      if (concurrent) {
        const revalidated = this.revalidateDeliveredDecision(concurrent, model);
        this.onDecisionAvailable?.(clone(revalidated));
        return revalidated;
      }
      return fail("COMPLETION_DECISION_CORRUPT", "Completion decision insert disappeared.");
    }
    this.onDecisionAvailable?.(clone(decision));
    return clone(decision);
  }

  private assertDeliveredRuntimeGate(
    decision: CompletionDecision,
    model: CompletionReadModel,
  ): void {
    if (decision.deliveryStatus !== "delivered") return;
    if (
      decision.runtimeStatus !== model.runtime.status ||
      model.runtime.status !== "completed" ||
      !settlementReady(model.settlement)
    )
      fail(
        "COMPLETION_DECISION_CORRUPT",
        "A delivered completion decision is not backed by a completed Runtime and a runtime-settled ledger.",
      );
  }

  private revalidateDeliveredDecision(
    decision: CompletionDecision,
    model: CompletionReadModel,
  ): CompletionDecision {
    this.assertDeliveredRuntimeGate(decision, model);
    if (decision.deliveryStatus !== "delivered") return decision;
    const recordedTeams = Array.isArray(decision.evidenceSnapshot.teams)
      ? decision.evidenceSnapshot.teams
      : [];
    const teamRelevant = model.teamUsed || model.teamMembers.length > 0 || recordedTeams.length > 0;
    if (!teamRelevant) return decision;

    const teamEvaluation = evaluateTeams(
      model.teamMembers,
      model.teamUsed,
      model.teamSnapshot,
      decision.runtimeRunId,
      model.runtime.sessionId,
    );
    const recordedMatches =
      recordedTeams.length === teamEvaluation.snapshots.length &&
      teamEvaluation.snapshots.every((current) => {
        const recorded = recordedTeams.find(
          (candidate) =>
            candidate.bindingId === current.bindingId && candidate.memberId === current.memberId,
        );
        return (
          recorded !== undefined &&
          recorded.state === current.state &&
          recorded.outcome === current.outcome &&
          recorded.resultRef === current.resultRef &&
          recorded.issue === current.issue
        );
      });
    if (teamEvaluation.state === "passed" && recordedMatches) return decision;

    const risks = [
      ...decision.unresolvedRisks,
      ...teamEvaluation.risks,
      ...teamEvaluation.snapshots.flatMap((member) =>
        member.issue ? [{ code: `TEAM_${member.memberId}`, summary: member.issue }] : [],
      ),
      {
        code: "TEAM_EVIDENCE_RECHECK_FAILED",
        summary:
          "The persisted delivered decision is no longer backed by the exact startup member set and durable child results.",
      },
    ];
    const uniqueRisks = [...new Map(risks.map((risk) => [risk.code, risk])).values()].slice(0, 64);
    return {
      ...clone(decision),
      deliveryStatus: "partial",
      reasonCode: teamEvaluation.state === "failed" ? "TEAM_FAILED" : "TEAM_INCOMPLETE",
      evidenceSnapshot: {
        ...clone(decision.evidenceSnapshot),
        teams: clone(teamEvaluation.snapshots),
      },
      unresolvedRisks: uniqueRisks,
    };
  }
}
