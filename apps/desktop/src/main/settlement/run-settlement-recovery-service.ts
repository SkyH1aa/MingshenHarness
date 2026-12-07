import type { DatabaseSync } from "node:sqlite";
import type { RunSettlementQueueEvidence } from "../../shared/run-settlement-recovery";
import {
  RUNTIME_TERMINAL_STATUSES,
  type RuntimeRunStatus,
  type RuntimeRunView,
} from "../../shared/runtime";
import {
  RUN_SETTLEMENT_PHASES,
  type RunSettlement,
  type RunSettlementTerminalIntent,
} from "./run-settlement";
import type { RunSettlementService } from "./run-settlement-service";

export type LegacyQueueSettlementInspection =
  | "none"
  | "ready"
  | "dispatch_accepted"
  | "dispatch_unknown";
export type QueueSettlementInspection =
  | RunSettlementQueueEvidence
  | LegacyQueueSettlementInspection;
export type AcceptedQueueCleanup = "removed" | "none" | "unresolved";
export type QueueDispatchNotSentResult = "released" | "unresolved";

export interface QueueDispatchNotSentConfirmation {
  sessionId: string;
  itemId: string;
  requestId: string;
  confirmed: true;
  reason: string;
}

export interface RunSettlementRecoveryInput {
  getRun(runId: string): RuntimeRunView | null;
  setSessionTerminal(sessionId: string, status: "idle" | "interrupted" | "error"): void;
  inspectQueue(sessionId: string): QueueSettlementInspection;
  cleanupAcceptedQueue(sessionId: string, expectedRunId?: string): AcceptedQueueCleanup;
  confirmQueueDispatchNotSent?(input: QueueDispatchNotSentConfirmation): QueueDispatchNotSentResult;
}

export function queueSettlementEvidence(
  inspection: QueueSettlementInspection,
): RunSettlementQueueEvidence {
  if (typeof inspection !== "string") return inspection;
  return {
    state: inspection,
    itemId: null,
    requestId: null,
    startedAt: null,
    acceptedAt: null,
    runId: null,
  };
}

export interface RunSettlementRecoverySummary {
  candidates: number;
  settled: number;
  needsReconciliation: number;
  alreadySettled: number;
  deferredForCompletion: number;
}

function terminalIntent(status: RuntimeRunStatus): RunSettlementTerminalIntent | null {
  return status === "completed" ||
    status === "failed" ||
    status === "interrupted" ||
    status === "blocked_policy"
    ? status
    : null;
}

function phaseBefore(phase: RunSettlement["phase"], later: RunSettlement["phase"]): boolean {
  return RUN_SETTLEMENT_PHASES.indexOf(phase) < RUN_SETTLEMENT_PHASES.indexOf(later);
}

export class RunSettlementRecoveryService {
  constructor(
    private readonly database: DatabaseSync,
    private readonly settlements: RunSettlementService,
  ) {}

  recover(input: RunSettlementRecoveryInput): RunSettlementRecoverySummary {
    const candidates = this.settlements.listIncomplete({ limit: 1_000 });
    return this.recoverCandidates(candidates, input);
  }

  recoverRun(runId: string, input: RunSettlementRecoveryInput): RunSettlementRecoverySummary {
    const settlement = this.settlements.get(runId);
    return this.recoverCandidates(settlement ? [settlement] : [], input);
  }

  private recoverCandidates(
    candidates: RunSettlement[],
    input: RunSettlementRecoveryInput,
  ): RunSettlementRecoverySummary {
    const summary: RunSettlementRecoverySummary = {
      candidates: candidates.length,
      settled: 0,
      needsReconciliation: 0,
      alreadySettled: 0,
      deferredForCompletion: 0,
    };
    for (const candidate of candidates) {
      const settlement = this.settlements.get(candidate.runId);
      if (!settlement || settlement.reconciliationState === "settled") {
        summary.alreadySettled += 1;
        continue;
      }
      if (settlement.reconciliationState === "needs_reconciliation") {
        input.setSessionTerminal(settlement.sessionId, "error");
        summary.needsReconciliation += 1;
        continue;
      }

      const run = input.getRun(settlement.runId);
      const intent = run ? terminalIntent(run.status) : null;
      if (!run || !intent || !RUNTIME_TERMINAL_STATUSES.has(run.status)) {
        this.markNeeds(settlement, "Restart recovery could not observe a terminal Runtime state.");
        input.setSessionTerminal(settlement.sessionId, "error");
        summary.needsReconciliation += 1;
        continue;
      }

      try {
        this.settlements.verifyEffectDomains(settlement.runId);
        let current = this.settlements.advanceThrough(settlement.runId, "checkpoint_settled");
        if (phaseBefore(current.phase, "runtime_settled")) {
          if (
            current.intendedTerminalStatus !== "pending" &&
            current.intendedTerminalStatus !== intent
          ) {
            this.markNeeds(
              current,
              `Runtime recovered as ${intent}, but the frozen intent is ${current.intendedTerminalStatus}.`,
            );
            input.setSessionTerminal(current.sessionId, "error");
            summary.needsReconciliation += 1;
            continue;
          }
          current = this.settlements.advanceThrough(current.runId, "runtime_settled", {
            intendedTerminalStatus: intent,
            terminalReason: run.terminalReason,
          });
        } else if (
          current.intendedTerminalStatus === "pending" ||
          current.intendedTerminalStatus !== intent
        ) {
          this.markNeeds(
            current,
            current.intendedTerminalStatus === "pending"
              ? `Runtime is ${intent}, but no terminal intent was durably settled.`
              : `Runtime is ${intent}, but the settled intent is ${current.intendedTerminalStatus}.`,
          );
          input.setSessionTerminal(current.sessionId, "error");
          summary.needsReconciliation += 1;
          continue;
        }

        const completionMissing = this.completionRequiredButMissing(current.runId);
        if (!phaseBefore(current.phase, "completion_settled") && completionMissing) {
          this.markNeeds(
            current,
            "Goal-bound run reached completion settlement without a durable completion decision.",
          );
          input.setSessionTerminal(current.sessionId, "error");
          summary.needsReconciliation += 1;
          continue;
        }

        if (phaseBefore(current.phase, "completion_settled")) {
          if (completionMissing) {
            summary.deferredForCompletion += 1;
            continue;
          }
          current = this.settlements.advanceThrough(current.runId, "completion_settled");
        }

        if (phaseBefore(current.phase, "session_settled")) {
          current = this.settleSessionTerminal(current, intent, input);
        }

        if (phaseBefore(current.phase, "queue_settled")) {
          const queue = queueSettlementEvidence(input.inspectQueue(current.sessionId));
          if (queue.state === "dispatch_unknown") {
            this.markNeeds(
              current,
              "Queued prompt dispatch was persisted as sending without an accepted run.",
            );
            input.setSessionTerminal(current.sessionId, "error");
            summary.needsReconciliation += 1;
            continue;
          }
          if (
            queue.state === "dispatch_accepted" &&
            input.cleanupAcceptedQueue(current.sessionId, current.runId) === "unresolved"
          ) {
            this.markNeeds(current, "An accepted queued prompt could not be removed idempotently.");
            input.setSessionTerminal(current.sessionId, "error");
            summary.needsReconciliation += 1;
            continue;
          }
          current = this.settlements.advanceThrough(current.runId, "queue_settled");
        }
        if (current.reconciliationState === "settled") summary.settled += 1;
        else {
          this.markNeeds(current, "Settlement recovery ended before final queue phase.");
          input.setSessionTerminal(current.sessionId, "error");
          summary.needsReconciliation += 1;
        }
      } catch (error) {
        const latest = this.settlements.get(settlement.runId);
        if (latest) {
          this.markNeeds(latest, error instanceof Error ? error.message : String(error));
        }
        input.setSessionTerminal(settlement.sessionId, "error");
        summary.needsReconciliation += 1;
      }
    }
    return summary;
  }

  private settleSessionTerminal(
    settlement: RunSettlement,
    intent: RunSettlementTerminalIntent,
    input: RunSettlementRecoveryInput,
  ): RunSettlement {
    this.database.exec("savepoint recover_session_settlement");
    try {
      input.setSessionTerminal(
        settlement.sessionId,
        intent === "completed" ? "idle" : intent === "interrupted" ? "interrupted" : "error",
      );
      const settled = this.settlements.advanceThrough(settlement.runId, "session_settled");
      this.database.exec("release recover_session_settlement");
      return settled;
    } catch (error) {
      this.database.exec(
        "rollback to recover_session_settlement; release recover_session_settlement",
      );
      throw error;
    }
  }

  private completionRequiredButMissing(runId: string): boolean {
    const linked = this.database
      .prepare("select 1 as present from goal_run_links where runtime_run_id = ? limit 1")
      .get(runId);
    if (!linked) return false;
    const terminalRecord = this.database
      .prepare(
        `select 1 as present
         from completion_decisions
         where runtime_run_id = ?
         union all
         select 1 as present
         from completion_decision_deferrals
         where runtime_run_id = ?
         limit 1`,
      )
      .get(runId, runId);
    return !terminalRecord;
  }

  private markNeeds(settlement: RunSettlement, reason: string): void {
    if (settlement.reconciliationState === "needs_reconciliation") return;
    this.settlements.markNeedsReconciliation({
      runId: settlement.runId,
      expectedRevision: settlement.revision,
      reason,
    });
  }
}
