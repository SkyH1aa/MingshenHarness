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
import { legacyUnclaimedPlanReason, type RunSettlementService } from "./run-settlement-service";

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
  ignoredSettlementRunId?: string;
  confirmed: true;
  reason: string;
}

export interface RunSettlementRecoveryInput {
  getRun(runId: string): RuntimeRunView | null;
  closeInterruptedCheckpoint?(sessionId: string, runId: string): void;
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

function terminalIntent(
  status: RuntimeRunStatus,
): Exclude<RunSettlementTerminalIntent, "pending"> | null {
  return status === "completed" ||
    status === "failed" ||
    status === "interrupted" ||
    status === "blocked_policy"
    ? status
    : null;
}

const LEGACY_SYNTHETIC_ACTIVITY_PREFIX =
  "Settlement cannot advance past tools: Tool activity exists without durable call and result evidence: ";
const LEGACY_FAILED_SYNTHETIC_ACTIVITIES = new Set([
  "project_memory",
  "model_retry",
  "write_file",
  "replace_in_file",
  "apply_patch",
  "delete_file",
  "create_document",
  "web_download",
]);
const LEGACY_RUNTIME_TERMINAL_SYNTHETIC_ACTIVITIES = new Set([
  "context_compaction",
  "completion_decision",
]);

interface LegacySyntheticActivityRecovery {
  activities: string[];
  intendedTerminalStatus: Exclude<RunSettlementTerminalIntent, "pending">;
}

function legacySyntheticActivityRecovery(
  settlement: RunSettlement,
  run: RuntimeRunView,
): LegacySyntheticActivityRecovery | null {
  const prefix = LEGACY_SYNTHETIC_ACTIVITY_PREFIX;
  const reason = settlement.reconciliationReason ?? "";
  if (settlement.reconciliationState !== "needs_reconciliation" || !reason.startsWith(prefix))
    return null;

  const blockedActivities = reason
    .slice(prefix.length)
    .split(",")
    .map((toolName) => toolName.trim());
  if (
    blockedActivities.length === 0 ||
    !blockedActivities.every(
      (toolName) =>
        LEGACY_FAILED_SYNTHETIC_ACTIVITIES.has(toolName) ||
        LEGACY_RUNTIME_TERMINAL_SYNTHETIC_ACTIVITIES.has(toolName),
    )
  )
    return null;

  const runtimeIntent = terminalIntent(run.status);
  if (!runtimeIntent || run.runId !== settlement.runId || run.sessionId !== settlement.sessionId)
    return null;
  if (
    blockedActivities.includes("project_memory") &&
    (settlement.phase !== "pending_effects" ||
      run.status !== "failed" ||
      blockedActivities.filter((name) => name === "project_memory").length !== 1)
  )
    return null;
  if (
    settlement.intendedTerminalStatus !== "pending" &&
    settlement.intendedTerminalStatus !== runtimeIntent
  )
    return null;

  const containsRuntimeTerminalSynthetic = blockedActivities.some((toolName) =>
    LEGACY_RUNTIME_TERMINAL_SYNTHETIC_ACTIVITIES.has(toolName),
  );
  if (!containsRuntimeTerminalSynthetic && run.status !== "failed") return null;

  return {
    activities: [...new Set(blockedActivities)],
    intendedTerminalStatus: runtimeIntent,
  };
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
      let settlement = this.settlements.get(candidate.runId);
      if (!settlement || settlement.reconciliationState === "settled") {
        summary.alreadySettled += 1;
        continue;
      }
      if (settlement.reconciliationState === "needs_reconciliation") {
        const observedRun = input.getRun(settlement.runId);
        const unstartedPlan =
          settlement.phase === "team_settled" &&
          settlement.intendedTerminalStatus === "pending" &&
          settlement.reconciliationReason === legacyUnclaimedPlanReason(settlement.runId) &&
          observedRun?.runId === settlement.runId &&
          observedRun.sessionId === settlement.sessionId &&
          observedRun.status === "failed";
        const recovery = observedRun
          ? legacySyntheticActivityRecovery(settlement, observedRun)
          : null;
        if (!observedRun || (!unstartedPlan && !recovery)) {
          input.setSessionTerminal(settlement.sessionId, "error");
          summary.needsReconciliation += 1;
          continue;
        }
        try {
          // Only reopen recognized legacy blockers after verifying their evidence.
          this.settlements.verifyEffectDomains(
            settlement.runId,
            recovery?.activities.filter((name) => name === "project_memory"),
          );
          settlement = this.settlements.resumeAfterReconciliation({
            runId: settlement.runId,
            expectedRevision: settlement.revision,
            observedPhase: settlement.phase,
            reason: recovery
              ? `Automatically cleared the legacy synthetic activity blocker (${recovery.activities.join(", ")}) after rechecking durable effect evidence.`
              : "Verified the pending plan was never claimed and rechecked all durable effects.",
            intendedTerminalStatus: recovery?.intendedTerminalStatus ?? "failed",
            terminalReason: observedRun.terminalReason,
          });
        } catch {
          input.setSessionTerminal(settlement.sessionId, "error");
          summary.needsReconciliation += 1;
          continue;
        }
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
        if (intent === "interrupted")
          input.closeInterruptedCheckpoint?.(settlement.sessionId, settlement.runId);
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
