import type { RuntimeRunStatus } from "./runtime";

export const RUN_SETTLEMENT_RECOVERY_PHASES = [
  "pending_effects",
  "tools_settled",
  "processes_settled",
  "office_settled",
  "verification_settled",
  "team_settled",
  "claims_settled",
  "checkpoint_settled",
  "runtime_settled",
  "completion_settled",
  "session_settled",
  "queue_settled",
] as const;

export type RunSettlementRecoveryPhase = (typeof RUN_SETTLEMENT_RECOVERY_PHASES)[number];

export const RUN_SETTLEMENT_RECOVERY_INTENTS = [
  "pending",
  "completed",
  "failed",
  "interrupted",
  "blocked_policy",
] as const;

export type RunSettlementRecoveryIntent = (typeof RUN_SETTLEMENT_RECOVERY_INTENTS)[number];

export type RunSettlementQueueRecoveryState =
  | "none"
  | "ready"
  | "dispatch_accepted"
  | "dispatch_unknown";

export interface RunSettlementQueueEvidence {
  state: RunSettlementQueueRecoveryState;
  itemId: string | null;
  requestId: string | null;
  startedAt: string | null;
  acceptedAt: string | null;
  runId: string | null;
}

export interface RunSettlementRecoveryView {
  runId: string;
  sessionId: string;
  sessionTitle: string;
  workspacePath: string | null;
  phase: RunSettlementRecoveryPhase;
  intendedTerminalStatus: RunSettlementRecoveryIntent;
  reconciliationState: "active" | "needs_reconciliation" | "settled";
  reconciliationReason: string;
  revision: number;
  updatedAt: string;
  runtimeStatus: RuntimeRunStatus | null;
  runtimeTerminalReason: string | null;
  resolvedTerminalIntent: RunSettlementRecoveryIntent | null;
  queue: RunSettlementQueueEvidence;
  requiresNotSentConfirmation: boolean;
  canResume: boolean;
  canRetryAutomaticRecovery: boolean;
  blocker: string | null;
}

export interface RunSettlementRecoveryListInput {
  sessionId?: string;
  limit?: number;
  offset?: number;
}

export interface RunSettlementRecoveryPage {
  items: RunSettlementRecoveryView[];
  offset: number;
  limit: number;
  total: number;
}

export interface RunSettlementRecoveryResolveInput {
  runId: string;
  expectedRevision: number;
  observedPhase: RunSettlementRecoveryPhase;
  reason: string;
  confirmed: true;
  queueDispatchNotSent?: {
    itemId: string;
    requestId: string;
    confirmed: true;
  };
}

export interface RunSettlementRecoveryRetryInput {
  runId: string;
  expectedRevision: number;
}

export interface RunSettlementRecoverySummaryView {
  candidates: number;
  settled: number;
  needsReconciliation: number;
  alreadySettled: number;
  deferredForCompletion: number;
}

export interface RunSettlementRecoveryResult {
  outcome: "settled" | "needs_reconciliation" | "active";
  settlement: RunSettlementRecoveryView;
  recovery: RunSettlementRecoverySummaryView;
}

export function isRunSettlementRecoveryPhase(value: unknown): value is RunSettlementRecoveryPhase {
  return (
    typeof value === "string" &&
    RUN_SETTLEMENT_RECOVERY_PHASES.includes(value as RunSettlementRecoveryPhase)
  );
}
