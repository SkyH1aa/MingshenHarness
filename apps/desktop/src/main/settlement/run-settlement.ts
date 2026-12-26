import type { RuntimeRunStatus } from "../../shared/runtime";

export const RUN_SETTLEMENT_PHASES = [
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

export type RunSettlementPhase = (typeof RUN_SETTLEMENT_PHASES)[number];

export const RUN_SETTLEMENT_EFFECT_PHASES = [
  "tools_settled",
  "processes_settled",
  "office_settled",
  "verification_settled",
  "team_settled",
  "claims_settled",
] as const satisfies readonly RunSettlementPhase[];

export const RUN_SETTLEMENT_TERMINAL_INTENTS = [
  "pending",
  "completed",
  "failed",
  "interrupted",
  "blocked_policy",
] as const;

export type RunSettlementTerminalIntent = (typeof RUN_SETTLEMENT_TERMINAL_INTENTS)[number];
export type RunSettlementReconciliationState = "active" | "needs_reconciliation" | "settled";

export interface RunSettlement {
  runId: string;
  sessionId: string;
  phase: RunSettlementPhase;
  intendedTerminalStatus: RunSettlementTerminalIntent;
  reconciliationState: RunSettlementReconciliationState;
  reconciliationReason: string | null;
  lastReconciliationReason: string | null;
  revision: number;
  terminalReason: string | null;
  startedAt: string;
  updatedAt: string;
  needsReconciliationAt: string | null;
  lastReconciledAt: string | null;
  runtimeSettledAt: string | null;
  completionSettledAt: string | null;
  sessionSettledAt: string | null;
  settledAt: string | null;
}

export interface BeginRunSettlementInput {
  runId: string;
  sessionId: string;
  intendedTerminalStatus?: RunSettlementTerminalIntent;
}

export interface AdvanceRunSettlementInput {
  runId: string;
  expectedRevision: number;
  phase: RunSettlementPhase;
  intendedTerminalStatus?: RunSettlementTerminalIntent;
  terminalReason?: string | null;
}

export interface MarkRunSettlementNeedsReconciliationInput {
  runId: string;
  expectedRevision: number;
  reason: string;
  terminalReason?: string | null;
}

export interface ResumeRunSettlementInput {
  runId: string;
  expectedRevision: number;
  reason: string;
  observedPhase: RunSettlementPhase;
  intendedTerminalStatus?: RunSettlementTerminalIntent;
  terminalReason?: string | null;
}

export interface ListIncompleteRunSettlementsInput {
  sessionId?: string;
  limit?: number;
  offset?: number;
}

export interface RunSettlementRuntimeObservation {
  status: RuntimeRunStatus;
  terminalReason: string | null;
}

export interface RunSettlementStore {
  runtimeSessionId(runId: string): string | null;
  /**
   * Optional for legacy in-memory stores. Hosted stores should expose the
   * durable Runtime status so runtime_settled can enforce terminal consistency.
   */
  runtimeObservation?(runId: string): RunSettlementRuntimeObservation | null;
  get(runId: string): RunSettlement | null;
  insert(record: RunSettlement): boolean;
  compareAndSwap(record: RunSettlement, expectedRevision: number): boolean;
  listIncomplete(input: ListIncompleteRunSettlementsInput): RunSettlement[];
  countIncomplete(input?: Pick<ListIncompleteRunSettlementsInput, "sessionId">): number;
}

export type RunSettlementErrorCode =
  | "RUN_NOT_FOUND"
  | "RUN_SESSION_MISMATCH"
  | "SETTLEMENT_NOT_FOUND"
  | "SETTLEMENT_EXISTS"
  | "SETTLEMENT_CAS_CONFLICT"
  | "SETTLEMENT_PHASE_INVALID"
  | "SETTLEMENT_TERMINAL_PENDING"
  | "SETTLEMENT_TERMINAL_FROZEN"
  | "SETTLEMENT_RUNTIME_NOT_TERMINAL"
  | "SETTLEMENT_RUNTIME_INTENT_MISMATCH"
  | "SETTLEMENT_NEEDS_RECONCILIATION"
  | "SETTLEMENT_RECONCILIATION_INVALID"
  | "SETTLEMENT_INVALID";

export class RunSettlementError extends Error {
  constructor(
    readonly code: RunSettlementErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RunSettlementError";
  }
}

export function settlementPhaseIndex(phase: RunSettlementPhase): number {
  return RUN_SETTLEMENT_PHASES.indexOf(phase);
}

export function nextSettlementPhase(phase: RunSettlementPhase): RunSettlementPhase | null {
  return RUN_SETTLEMENT_PHASES[settlementPhaseIndex(phase) + 1] ?? null;
}

export function isRunSettlementPhase(value: unknown): value is RunSettlementPhase {
  return typeof value === "string" && RUN_SETTLEMENT_PHASES.includes(value as RunSettlementPhase);
}

export function isRunSettlementTerminalIntent(
  value: unknown,
): value is RunSettlementTerminalIntent {
  return (
    typeof value === "string" &&
    RUN_SETTLEMENT_TERMINAL_INTENTS.includes(value as RunSettlementTerminalIntent)
  );
}
