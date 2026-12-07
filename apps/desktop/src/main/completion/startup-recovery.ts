import type { RunSettlementRecoverySummary } from "../settlement/run-settlement-recovery-service";
import type { CompletionRecoverySummary } from "./completion-recovery-service";

export interface StartupRecoverySummary {
  settlementBeforeCompletion: RunSettlementRecoverySummary;
  completion: CompletionRecoverySummary;
  settlementAfterCompletion: RunSettlementRecoverySummary;
}

/**
 * Completion is a settlement phase. Recover Runtime state first, create only
 * decisions whose ledger is ready, then resume the deferred settlement work.
 */
export function recoverStartupState(input: {
  recoverSettlements: () => RunSettlementRecoverySummary;
  recoverCompletions: () => CompletionRecoverySummary;
}): StartupRecoverySummary {
  const settlementBeforeCompletion = input.recoverSettlements();
  const completion = input.recoverCompletions();
  const settlementAfterCompletion = input.recoverSettlements();
  return {
    settlementBeforeCompletion,
    completion,
    settlementAfterCompletion,
  };
}
