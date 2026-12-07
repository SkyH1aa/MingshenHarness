import type {
  RunSettlementQueueEvidence,
  RunSettlementRecoveryListInput,
  RunSettlementRecoveryResolveInput,
  RunSettlementRecoveryResult,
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
  ) {}

  list(input: RunSettlementRecoveryListInput = {}): RunSettlementRecoveryView[] {
    return this.settlements
      .listIncomplete({
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        limit: input.limit ?? 100,
      })
      .filter((settlement) => settlement.reconciliationState === "needs_reconciliation")
      .map((settlement) => this.view(settlement));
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
    const settlement = this.settlements.get(resumed.runId);
    if (!settlement) throw new Error(`Run settlement ${input.runId} disappeared during recovery.`);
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
        "Settlement requires explicit recovery.",
      revision: settlement.revision,
      updatedAt: settlement.updatedAt,
      runtimeStatus: run?.status ?? null,
      runtimeTerminalReason: run?.terminalReason ?? null,
      resolvedTerminalIntent,
      queue,
      requiresNotSentConfirmation: queue.state === "dispatch_unknown",
      canResume: blocker === null && settlement.reconciliationState === "needs_reconciliation",
      blocker,
    };
  }
}
