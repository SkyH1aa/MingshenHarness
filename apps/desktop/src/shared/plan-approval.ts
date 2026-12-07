import type { SessionPlan } from "./workbench";

export const PLAN_APPROVAL_SCHEMA_VERSION = 1;
export const MAX_PLAN_APPROVAL_ID_CHARS = 200;
export const MAX_PLAN_APPROVAL_REASON_CHARS = 2_000;

export type PlanApprovalStatus = "approved" | "revoked" | "superseded";
export type PlanMode = "autonomous" | "plan";

/**
 * Approval is scoped to one immutable revision of the plan definition. The
 * digest includes the reviewed instructions and dependencies, but excludes
 * progress and timestamps so claiming an approved step does not invalidate it.
 */
export interface PlanApproval {
  schemaVersion: typeof PLAN_APPROVAL_SCHEMA_VERSION;
  sessionId: string;
  generation: number;
  revision: number;
  definitionSha256: string;
  approvalKey: string;
  status: PlanApprovalStatus;
  approvedAt: string;
  approvedBy: "user";
  revokedAt: string | null;
  revokedBy: "user" | null;
  reason: string | null;
}

export interface PlanModeState {
  schemaVersion: typeof PLAN_APPROVAL_SCHEMA_VERSION;
  mode: PlanMode;
  updatedAt: string;
  approvedPlanGeneration: number | null;
  approvedPlanRevision: number | null;
  approvedApprovalKey: string | null;
}

export interface ApprovePlanInput {
  sessionId: string;
  expectedGeneration: number;
  expectedRevision: number;
  expectedDefinitionSha256: string;
  reason?: string | null;
}

export interface RevokePlanApprovalInput {
  sessionId: string;
  expectedApprovalKey: string;
  reason?: string | null;
}

export interface SetPlanModeInput {
  sessionId: string;
  mode: PlanMode;
}

export interface BeginApprovedPlanStepInput {
  sessionId: string;
  runId: string;
  ownerSessionId: string;
  agentProfileId?: string | null;
  stepId: string;
  revision: number;
}

export interface BeginApprovedPlanStepResult {
  plan: SessionPlan;
  claim: import("./workbench").PlanStepClaimView | null;
}

export interface PlanApprovalGate {
  allowed: boolean;
  status: PlanApprovalStatus | "missing" | "mismatch";
  approval: PlanApproval | null;
  currentApprovalKey: string | null;
  definitionSha256: string | null;
  reason: string | null;
}

export interface PlanApprovalView {
  planGeneration: number;
  planRevision: number;
  mode: PlanModeState;
  gate: PlanApprovalGate;
  approval: PlanApproval | null;
}

export type PlanApprovalErrorCode =
  | "session_not_found"
  | "plan_empty"
  | "plan_changed"
  | "approval_missing"
  | "approval_revoked"
  | "approval_superseded"
  | "approval_mismatch"
  | "approval_not_required"
  | "invalid";

export class PlanApprovalError extends Error {
  constructor(
    readonly code: PlanApprovalErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PlanApprovalError";
  }
}

export interface PlanApprovalPlanInput {
  plan: SessionPlan;
  reviewRequired?: boolean;
}

export function planApprovalRevision(plan: Pick<SessionPlan, "generation" | "revision">): string {
  return `${plan.generation}:${plan.revision}`;
}

/** Stable approval identity; the definition remains bound separately by SHA-256. */
export function planApprovalKey(sessionId: string, generation: number, revision: number): string {
  if (!sessionId || sessionId.includes("\u0000")) throw new Error("Invalid plan approval session.");
  if (!Number.isSafeInteger(generation) || generation < 1)
    throw new Error("Invalid plan approval generation.");
  if (!Number.isSafeInteger(revision) || revision < 0)
    throw new Error("Invalid plan approval revision.");
  return `plan-approval:${sessionId}:${generation}:${revision}`;
}
