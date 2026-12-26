import type {
  RunSettlementQueueEvidence,
  RunSettlementRecoveryListInput,
  RunSettlementRecoveryPage,
  RunSettlementRecoveryResolveInput,
  RunSettlementRecoveryResult,
  RunSettlementRecoveryRetryInput,
  RunSettlementRecoveryView,
} from "../../shared/run-settlement-recovery";
import { RUNTIME_TERMINAL_STATUSES, type RuntimeRunView } from "../../shared/runtime";
import type { Repository } from "../storage/repository";
import type {
  RunSettlement,
  RunSettlementPhase,
  RunSettlementTerminalIntent,
} from "./run-settlement";
import {
  queueSettlementEvidence,
  type RunSettlementRecoveryInput,
  type RunSettlementRecoveryService,
} from "./run-settlement-recovery-service";
import { canReconcileTerminalIntent, type RunSettlementService } from "./run-settlement-service";

function terminalIntent(status: RuntimeRunView["status"]): RunSettlementTerminalIntent | null {
  return RUNTIME_TERMINAL_STATUSES.has(status) ? (status as RunSettlementTerminalIntent) : null;
}

function requiredResolution(value: string): string {
  const reason = value.trim();
  if (reason.length < 8 || reason.length > 1_024)
    throw new Error("Reconciliation evidence must contain between 8 and 1024 characters.");
  return reason;
}

const EMPTY_QUEUE: RunSettlementQueueEvidence = {
  state: "none",
  itemId: null,
  requestId: null,
  startedAt: null,
  acceptedAt: null,
  runId: null,
};

export class RunSettlementReconciliationService {
  constructor(
    private readonly settlements: RunSettlementService,
    private readonly recovery: RunSettlementRecoveryService,
    private readonly repository: Pick<Repository, "getSession">,
    private readonly runtimeService: { getRun(runId: string): RuntimeRunView },
    private readonly recoveryInput: RunSettlementRecoveryInput,
    private readonly recoverCompletions?: (runId: string) => unknown,
  ) {}

  list(input: RunSettlementRecoveryListInput = {}): RunSettlementRecoveryPage {
    const limit =
      Number.isSafeInteger(input.limit) && Number(input.limit) > 0
        ? Math.min(Number(input.limit), 100)
        : 100;
    const offset =
      Number.isSafeInteger(input.offset) && Number(input.offset) >= 0
        ? Math.min(Number(input.offset), 1_000_000_000)
        : 0;
    const filter = input.sessionId ? { sessionId: input.sessionId } : {};
    const items = this.settlements
      .listIncomplete({ ...filter, limit, offset })
      .map((settlement) => this.view(settlement));
    return {
      items,
      offset,
      limit,
      total: this.settlements.countIncomplete(filter),
    };
  }

  resolve(input: RunSettlementRecoveryResolveInput): RunSettlementRecoveryResult {
    if (input.confirmed !== true)
      throw new Error("Explicit user confirmation is required for settlement recovery.");
    const reason = requiredResolution(input.reason);
    const current = this.settlements.get(input.runId);
    if (!current) throw new Error(`Run settlement ${input.runId} was not found.`);
    if (current.reconciliationState !== "needs_reconciliation")
      throw new Error("Only run settlements marked needs_reconciliation can be resolved.");
    if (
      !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision !== current.revision
    )
      throw new Error(
        `Settlement revision changed from ${input.expectedRevision} to ${current.revision}; refresh and review the current evidence.`,
      );
    if (input.observedPhase !== current.phase)
      throw new Error(
        `Observed phase ${input.observedPhase} does not match persisted phase ${current.phase}; refresh and review the current evidence.`,
      );
    const before = this.view(current);
    if (!before.canResume || before.resolvedTerminalIntent === null)
      throw new Error(before.blocker ?? "Run settlement recovery is not available.");

    // Re-observe durable effects before any queue-side confirmation is applied.
    // The free-text note remains an audit record and cannot clear a blocker.
    this.settlements.verifyEffectDomains(current.runId);

    if (before.requiresNotSentConfirmation) {
      const confirmation = input.queueDispatchNotSent;
      if (
        confirmation?.confirmed !== true ||
        confirmation.itemId !== before.queue.itemId ||
        confirmation.requestId !== before.queue.requestId
      )
        throw new Error(
          "The unknown queued dispatch must be confirmed as not sent against the current head item and request.",
        );
      if (!this.recoveryInput.confirmQueueDispatchNotSent)
        throw new Error("The queued dispatch confirmation service is unavailable.");
      const queueResult = this.recoveryInput.confirmQueueDispatchNotSent({
        sessionId: current.sessionId,
        itemId: confirmation.itemId,
        requestId: confirmation.requestId,
        ignoredSettlementRunId: current.runId,
        confirmed: true,
        reason,
      });
      if (queueResult !== "released")
        throw new Error("The queued dispatch changed or could not be released safely.");
      const queue = queueSettlementEvidence(this.recoveryInput.inspectQueue(current.sessionId));
      if (queue.state === "dispatch_unknown")
        throw new Error("The queued dispatch marker is still present after confirmation.");
    } else if (input.queueDispatchNotSent) {
      throw new Error(
        "A not-sent queue confirmation is only valid while the current head dispatch is unknown.",
      );
    }

    const resumed = this.settlements.resumeAfterReconciliation({
      runId: input.runId,
      expectedRevision: input.expectedRevision,
      observedPhase: input.observedPhase as RunSettlementPhase,
      reason,
      intendedTerminalStatus: before.resolvedTerminalIntent,
      terminalReason: before.runtimeTerminalReason,
    });
    const recovery = this.recovery.recoverRun(input.runId, this.recoveryInput);
    return this.result(resumed.runId, recovery);
  }

  retry(input: RunSettlementRecoveryRetryInput): RunSettlementRecoveryResult {
    const current = this.settlements.get(input.runId);
    if (!current) throw new Error(`Run settlement ${input.runId} was not found.`);
    if (current.reconciliationState !== "active")
      throw new Error("Only active run settlements can use automatic recovery retry.");
    if (
      !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision !== current.revision
    )
      throw new Error(
        `Settlement revision changed from ${input.expectedRevision} to ${current.revision}; refresh and review the current evidence.`,
      );

    const before = this.view(current);
    if (!before.canRetryAutomaticRecovery)
      throw new Error(before.blocker ?? "Automatic settlement recovery is not available.");

    // Re-observe effects and terminal intent before completion recovery can
    // create any durable decision. Completion is a later settlement phase, so
    // it may run only when the target ledger safely reaches that boundary.
    let recovery = this.recovery.recoverRun(current.runId, this.recoveryInput);
    if (recovery.deferredForCompletion > 0) {
      if (!this.recoverCompletions)
        throw new Error("Completion recovery is unavailable for the deferred run.");
      this.recoverCompletions(current.runId);
      recovery = this.recovery.recoverRun(current.runId, this.recoveryInput);
    }
    return this.result(current.runId, recovery);
  }

  private view(settlement: RunSettlement): RunSettlementRecoveryView {
    return this.viewForState(settlement);
  }

  private viewForState(settlement: RunSettlement): RunSettlementRecoveryView {
    const session = this.repository.getSession(settlement.sessionId);
    let run: RuntimeRunView | null = null;
    let runtimeError: string | null = null;
    let queue = EMPTY_QUEUE;
    let queueError: string | null = null;
    try {
      run = this.runtimeService.getRun(settlement.runId);
    } catch (error) {
      runtimeError = error instanceof Error ? error.message : String(error);
    }
    try {
      queue = queueSettlementEvidence(this.recoveryInput.inspectQueue(settlement.sessionId));
    } catch (error) {
      queueError = error instanceof Error ? error.message : String(error);
    }
    const resolvedTerminalIntent = run ? terminalIntent(run.status) : null;
    let blocker: string | null = null;
    if (!run)
      blocker = runtimeError
        ? `The Runtime record could not be observed: ${runtimeError}`
        : "The Runtime record is missing.";
    else if (run.sessionId !== settlement.sessionId)
      blocker = "The Runtime record belongs to another conversation.";
    else if (!resolvedTerminalIntent)
      blocker = `The Runtime is still ${run.status}; wait for a terminal result.`;
    else if (!canReconcileTerminalIntent(settlement.intendedTerminalStatus, resolvedTerminalIntent))
      blocker = `Reconciliation cannot upgrade ${settlement.intendedTerminalStatus} to ${resolvedTerminalIntent}.`;
    else if (queueError)
      blocker = `The queued dispatch could not be observed safely: ${queueError}`;
    else if (settlement.reconciliationState === "active")
      blocker =
        "Automatic settlement has not completed. Retry safe automatic recovery to finish it or expose the exact evidence that requires manual review.";
    const canRetryAutomaticRecovery =
      settlement.reconciliationState === "active" &&
      run !== null &&
      run.sessionId === settlement.sessionId &&
      resolvedTerminalIntent !== null &&
      canReconcileTerminalIntent(settlement.intendedTerminalStatus, resolvedTerminalIntent) &&
      queueError === null;
    return {
      runId: settlement.runId,
      sessionId: settlement.sessionId,
      sessionTitle: session?.title || settlement.sessionId,
      workspacePath: session?.workspacePath ?? null,
      phase: settlement.phase,
      intendedTerminalStatus: settlement.intendedTerminalStatus,
      reconciliationState: settlement.reconciliationState,
      reconciliationReason:
        settlement.reconciliationReason ??
        settlement.lastReconciliationReason ??
        (settlement.reconciliationState === "active"
          ? "Automatic settlement has not completed."
          : "Settlement requires explicit recovery."),
      revision: settlement.revision,
      updatedAt: settlement.updatedAt,
      runtimeStatus: run?.status ?? null,
      runtimeTerminalReason: run?.terminalReason ?? null,
      resolvedTerminalIntent,
      queue,
      requiresNotSentConfirmation: queue.state === "dispatch_unknown",
      canResume: blocker === null && settlement.reconciliationState === "needs_reconciliation",
      canRetryAutomaticRecovery,
      blocker,
    };
  }

  private result(
    runId: string,
    recovery: ReturnType<RunSettlementRecoveryService["recoverRun"]>,
  ): RunSettlementRecoveryResult {
    const settlement = this.settlements.get(runId);
    if (!settlement) throw new Error(`Run settlement ${runId} disappeared during recovery.`);
    return {
      outcome:
        settlement.reconciliationState === "settled"
          ? "settled"
          : settlement.reconciliationState === "needs_reconciliation"
            ? "needs_reconciliation"
            : "active",
      settlement: this.viewForState(settlement),
      recovery,
    };
  }
}
