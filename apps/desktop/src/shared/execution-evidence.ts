export const PLAN_SNAPSHOT_FINGERPRINT_VERSION = 1;

export type PlanSnapshotStepStatus = "pending" | "in_progress" | "completed" | "cancelled";
export type PlanSnapshotStepPriority = "high" | "medium" | "low";

export interface PlanSnapshotStep {
  id: string;
  content: string;
  status: PlanSnapshotStepStatus;
  priority: PlanSnapshotStepPriority;
  dependsOn: readonly string[];
  updatedAt: string;
}

export interface PlanSnapshot {
  id: string;
  sessionId: string;
  generation: number;
  revision: number;
  fingerprintVersion: typeof PLAN_SNAPSHOT_FINGERPRINT_VERSION;
  fingerprint: string;
  steps: readonly PlanSnapshotStep[];
  createdAt: string;
}

export interface CreatePlanSnapshotInput {
  id: string;
  sessionId: string;
  generation: number;
  revision: number;
  steps: readonly PlanSnapshotStep[];
  createdAt: string;
}

/**
 * A binding is append-only. A run may bind more than one frozen plan revision,
 * but every lookup must use the exact snapshot ID and fingerprint recorded here.
 */
export interface RunPlanBinding {
  id: string;
  runId: string;
  sessionId: string;
  ownerSessionId: string;
  snapshotId: string;
  snapshotFingerprint: string;
  generation: number;
  revision: number;
  createdAt: string;
}

export interface CreateRunPlanBindingInput {
  id: string;
  runId: string;
  sessionId: string;
  ownerSessionId: string;
  createdAt: string;
}

export type TeamMemberBindingState =
  | "intent"
  | "dispatched"
  | "child_started"
  | "settled"
  | "unknown";

export type TeamMemberBindingOutcome = "completed" | "partial" | "failed" | "cancelled";

export interface TeamMemberBinding {
  id: string;
  runId: string;
  memberId: string;
  /** Stable parent tool-call identity, allocated before dispatch. */
  callId: string;
  childSessionId: string | null;
  childRunId: string | null;
  state: TeamMemberBindingState;
  outcome: TeamMemberBindingOutcome | null;
  /** Durable child result/evidence reference, never the child's display text. */
  resultRef: string | null;
  reason: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTeamMemberBindingInput {
  id: string;
  runId: string;
  memberId: string;
  callId: string;
  createdAt: string;
}

export interface TeamMemberCompletionEvaluation {
  readyForDelivered: boolean;
  blockers: string[];
}
