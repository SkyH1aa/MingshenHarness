import type { CompletionDecision } from "./completion-decision";
import type { GoalJsonObject } from "./goal";
import type { RuntimeRunStatus } from "./runtime";

export const MANUAL_EVIDENCE_VERDICTS = ["passed", "failed"] as const;
export type ManualEvidenceVerdict = (typeof MANUAL_EVIDENCE_VERDICTS)[number];

export const MAX_MANUAL_EVIDENCE_ID_CHARS = 240;
export const MAX_MANUAL_EVIDENCE_SUMMARY_CHARS = 8_000;
export const MAX_MANUAL_EVIDENCE_ARTIFACT_REVISION_CHARS = 512;

export interface GoalManualEvidenceSubmission {
  sessionId: string;
  goalId: string;
  runId: string;
  expectedGoalRevision: number;
  expectedAcceptanceContractSha256: string;
  criterionId: string;
  expectedCriterionRevision: number;
  verdict: ManualEvidenceVerdict;
  summary: string;
}

export interface ManualEvidenceContextInput {
  sessionId: string;
  runId: string;
}

export interface ManualEvidenceCriterion {
  id: string;
  statement: string;
  specJson: GoalJsonObject;
  mandatory: boolean;
  revision: number;
}

export interface ManualEvidenceContext {
  sessionId: string;
  goalId: string;
  runId: string;
  runStatus: RuntimeRunStatus;
  goalRevision: number;
  acceptanceContractSha256: string;
  currentGoalRevision: number;
  currentAcceptanceContractSha256: string | null;
  stale: boolean;
  artifactRevision: string | null;
  criteria: ManualEvidenceCriterion[];
}

export interface RecordResponseOnlyEvidenceInput {
  sessionId: string;
  runId: string;
  assistantMessageId: string;
}

export interface ManualEvidenceRecord {
  id: string;
  goalId: string;
  sessionId: string;
  runtimeRunId: string;
  goalRevision: number;
  acceptanceContractSha256: string;
  criterionId: string;
  criterionRevision: number;
  sourceKind: "manual" | "eval";
  sourceRef: string;
  artifactRevision: string | null;
  verdict: ManualEvidenceVerdict;
  summary: string;
  createdAt: string;
}

export interface GoalManualEvidenceResult {
  evidence: ManualEvidenceRecord;
  completionDecision: CompletionDecision | null;
}
