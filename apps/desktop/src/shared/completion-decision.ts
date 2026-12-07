import type { GoalAcceptanceVerifierKind, GoalJsonObject } from "./goal";

export const COMPLETION_DECISION_SCHEMA_VERSION = 1;
export const MAX_COMPLETION_DECISION_ID_CHARS = 160;
export const MAX_COMPLETION_ARTIFACT_REVISION_CHARS = 512;
export const MAX_COMPLETION_UNRESOLVED_RISKS = 64;
export const MAX_COMPLETION_RISK_CODE_CHARS = 96;
export const MAX_COMPLETION_RISK_SUMMARY_CHARS = 2_000;

export type CompletionRuntimeStatus = "completed" | "failed" | "interrupted" | "blocked_policy";

export type CompletionDeliveryStatus = "delivered" | "partial" | "failed" | "blocked" | "unknown";

export type CompletionReasonCode =
  | "VERIFIED"
  | "RUNTIME_FAILED"
  | "RUNTIME_INTERRUPTED"
  | "RUNTIME_BLOCKED_POLICY"
  | "SETTLEMENT_NOT_READY"
  | "GOAL_BINDING_MISSING"
  | "GOAL_BINDING_STALE"
  | "GOAL_NOT_ACTIVE"
  | "ACCEPTANCE_CONTRACT_INVALID"
  | "ACCEPTANCE_INCOMPLETE"
  | "ACCEPTANCE_FAILED"
  | "TEAM_INCOMPLETE"
  | "TEAM_FAILED"
  | "UNRESOLVED_RISKS";

export type CompletionEvidenceSourceKind =
  | "tool_outcome"
  | "office_receipt"
  | "eval"
  | "verification_receipt"
  | "manual";

export type CompletionEvidenceVerdict =
  | "passed"
  | "failed"
  | "blocked"
  | "not_covered"
  | "skipped"
  | "not_applicable"
  | "unknown";

export interface CompletionUnresolvedRisk {
  code: string;
  summary: string;
}

export interface CreateCompletionDecisionInput {
  runtimeRunId: string;
  artifactRevision?: string | null;
  unresolvedRisks?: readonly CompletionUnresolvedRisk[];
}

export interface CompletionCriterionEvidenceSnapshot {
  criterionId: string;
  criterionRevision: number;
  mandatory: boolean;
  verifierKind: GoalAcceptanceVerifierKind;
  evidenceId: string | null;
  sourceKind: CompletionEvidenceSourceKind | null;
  sourceRef: string | null;
  verdict: CompletionEvidenceVerdict | "missing";
  artifactRevision: string | null;
  createdAt: string | null;
  covered: boolean;
  issue: string | null;
}

export interface CompletionTeamEvidenceSnapshot {
  bindingId: string;
  memberId: string;
  state: string;
  outcome: string | null;
  resultRef: string | null;
  issue: string | null;
}

export interface CompletionEvidenceSnapshot {
  schemaVersion: typeof COMPLETION_DECISION_SCHEMA_VERSION;
  criteria: CompletionCriterionEvidenceSnapshot[];
  teams: CompletionTeamEvidenceSnapshot[];
}

export interface CompletionDecision {
  id: string;
  runtimeRunId: string;
  sessionId: string;
  goalId: string | null;
  runtimeStatus: CompletionRuntimeStatus;
  deliveryStatus: CompletionDeliveryStatus;
  reasonCode: CompletionReasonCode;
  criteriaSnapshotSha256: string;
  evidenceSnapshot: CompletionEvidenceSnapshot;
  unresolvedRisks: CompletionUnresolvedRisk[];
  artifactRevision: string | null;
  createdAt: string;
}

export interface CompletionAcceptanceCriterionSnapshot {
  id: string;
  statement: string;
  verifierKind: GoalAcceptanceVerifierKind;
  specJson: GoalJsonObject;
  mandatory: boolean;
  ordinal: number;
  revision: number;
}
