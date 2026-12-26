import type { DatabaseSync } from "node:sqlite";
import type {
  CompletionDeliveryStatus,
  CompletionRuntimeStatus,
} from "../../shared/completion-decision";
import type { GoalAggregate, GoalStatus } from "../../shared/goal";
import type { GoalService } from "../goals/goal-service";
import type { ManualEvidenceService } from "../goals/manual-evidence-service";
import {
  RUN_SETTLEMENT_PHASES,
  type RunSettlementPhase,
  type RunSettlementReconciliationState,
} from "../settlement/run-settlement";
import type { CompletionDecisionService } from "./completion-decision-service";

type Row = Record<string, unknown>;

const TERMINAL_RUNTIME_STATUSES = new Set<CompletionRuntimeStatus>([
  "completed",
  "failed",
  "interrupted",
  "blocked_policy",
]);
const PROJECTABLE_DELIVERY_STATUSES = new Set<CompletionDeliveryStatus>([
  "delivered",
  "partial",
  "failed",
  "blocked",
  "unknown",
]);

export interface CompletionRecoveryFailure {
  scope: "decision" | "projection";
  goalId: string;
  runId: string | null;
  message: string;
}

export interface CompletionRecoverySummary {
  candidates: number;
  decisionsCreated: number;
  decisionsAlreadyPresent: number;
  skippedOutstandingEvidence: number;
  skippedUnreadySettlement: number;
  goalsProjected: number;
  failures: CompletionRecoveryFailure[];
}

export interface CompletionRecoveryServiceOptions {
  readArtifactRevision(runtimeRunId: string): string | null;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberValue(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number(value ?? Number.NaN);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function settlementReadyForCompletion(
  phaseValue: unknown,
  reconciliationStateValue: unknown,
): boolean {
  const phase = stringValue(phaseValue) as RunSettlementPhase | null;
  const reconciliationState = stringValue(
    reconciliationStateValue,
  ) as RunSettlementReconciliationState | null;
  if (!phase || !reconciliationState || reconciliationState === "needs_reconciliation")
    return false;
  return RUN_SETTLEMENT_PHASES.indexOf(phase) >= RUN_SETTLEMENT_PHASES.indexOf("runtime_settled");
}

function settlementFinalized(phaseValue: unknown, reconciliationStateValue: unknown): boolean {
  return (
    stringValue(phaseValue) === "queue_settled" &&
    stringValue(reconciliationStateValue) === "settled"
  );
}

/**
 * Repairs only Goal-bound terminal runs created by the schema 13 contract
 * model. It intentionally does not backfill unrelated historical runs.
 */
export class CompletionRecoveryService {
  constructor(
    private readonly database: DatabaseSync,
    private readonly decisions: CompletionDecisionService,
    private readonly manualEvidence: ManualEvidenceService,
    private readonly goals: GoalService,
    private readonly options: CompletionRecoveryServiceOptions,
  ) {}

  recover(): CompletionRecoverySummary {
    return this.recoverCandidates();
  }

  recoverRun(runId: string): CompletionRecoverySummary {
    if (!runId.trim()) throw new Error("A Runtime run ID is required for completion recovery.");
    return this.recoverCandidates(runId);
  }

  private recoverCandidates(runtimeRunId?: string): CompletionRecoverySummary {
    const summary: CompletionRecoverySummary = {
      candidates: 0,
      decisionsCreated: 0,
      decisionsAlreadyPresent: 0,
      skippedOutstandingEvidence: 0,
      skippedUnreadySettlement: 0,
      goalsProjected: 0,
      failures: [],
    };
    const candidateSql = `select links.runtime_run_id, links.goal_id, runs.session_id,
              runs.status as runtime_status,
              settlements.phase, settlements.reconciliation_state
       from goal_run_links links
       join runtime_runs runs on runs.id = links.runtime_run_id
       left join run_settlements settlements on settlements.run_id = runs.id
       left join completion_decisions decisions
         on decisions.runtime_run_id = links.runtime_run_id
       where runs.status in ('completed','failed','interrupted','blocked_policy')
         and links.relation in ('primary','resume')
         and decisions.id is null
         ${runtimeRunId ? "and links.runtime_run_id = ?" : ""}
       order by links.created_at, links.runtime_run_id`;
    const candidates = (
      runtimeRunId
        ? this.database.prepare(candidateSql).all(runtimeRunId)
        : this.database.prepare(candidateSql).all()
    ) as Row[];
    summary.candidates = candidates.length;

    for (const row of candidates) {
      const runId = stringValue(row.runtime_run_id);
      const goalId = stringValue(row.goal_id);
      const sessionId = stringValue(row.session_id);
      if (!runId || !goalId || !sessionId) continue;
      if (!settlementReadyForCompletion(row.phase, row.reconciliation_state)) {
        summary.skippedUnreadySettlement += 1;
        continue;
      }
      if (this.decisions.getByRuntimeRunId(runId)) {
        summary.decisionsAlreadyPresent += 1;
        continue;
      }
      try {
        if (row.runtime_status === "completed") {
          this.manualEvidence.recordLatestResponseOnlyFromRun({ sessionId, runId });
        }
        if (
          row.runtime_status === "completed" &&
          this.manualEvidence.hasOutstandingMandatoryManualCriteria({ sessionId, runId })
        ) {
          try {
            this.decisions.deferForManualEvidence(runId);
            summary.skippedOutstandingEvidence += 1;
          } catch (error) {
            summary.failures.push({
              scope: "decision",
              goalId,
              runId,
              message: error instanceof Error ? error.message : String(error),
            });
          }
          continue;
        }
        this.decisions.decide({
          runtimeRunId: runId,
          artifactRevision: this.options.readArtifactRevision(runId),
        });
        summary.decisionsCreated += 1;
      } catch (error) {
        summary.failures.push({
          scope: "decision",
          goalId,
          runId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const goalSql = `select distinct links.goal_id
       from goal_run_links links
       join completion_decisions decisions
         on decisions.runtime_run_id = links.runtime_run_id
       where links.relation in ('primary','resume')
       ${runtimeRunId ? "and links.runtime_run_id = ?" : ""}
       order by links.goal_id`;
    const goalRows = (
      runtimeRunId
        ? this.database.prepare(goalSql).all(runtimeRunId)
        : this.database.prepare(goalSql).all()
    ) as Row[];
    for (const row of goalRows) {
      const goalId = stringValue(row.goal_id);
      if (!goalId) continue;
      try {
        const before = this.goals.get(goalId);
        const after = this.projectGoal(goalId);
        if (after && after.goal.status !== before.goal.status) summary.goalsProjected += 1;
      } catch (error) {
        summary.failures.push({
          scope: "projection",
          goalId,
          runId: null,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return summary;
  }

  projectGoal(goalId: string): GoalAggregate | null {
    const row = this.database
      .prepare(
        `select links.runtime_run_id, links.goal_revision,
                links.acceptance_contract_sha256,
                runs.status as runtime_status,
                goals.status as goal_status,
                goals.revision as current_goal_revision,
                current_contract.contract_sha256 as current_contract_sha256,
                decisions.delivery_status,
                settlements.phase as settlement_phase,
                settlements.reconciliation_state as settlement_reconciliation_state
         from goal_run_links links
         join runtime_runs runs on runs.id = links.runtime_run_id
         join goals on goals.id = links.goal_id
         left join acceptance_contracts current_contract
           on current_contract.goal_id = goals.id
          and current_contract.goal_revision = goals.revision
         left join completion_decisions decisions
           on decisions.runtime_run_id = links.runtime_run_id
         left join run_settlements settlements
           on settlements.run_id = links.runtime_run_id
         where links.goal_id = ?
           and links.relation in ('primary','resume')
         order by links.created_at desc,
                  decisions.created_at desc,
                  decisions.id desc
         limit 1`,
      )
      .get(goalId) as Row | undefined;
    if (!row) return null;
    const currentRevision = numberValue(row.current_goal_revision);
    const linkedRevision = numberValue(row.goal_revision);
    const currentContract = stringValue(row.current_contract_sha256);
    const linkedContract = stringValue(row.acceptance_contract_sha256);
    const runtimeStatus = stringValue(row.runtime_status);
    const deliveryStatus = stringValue(row.delivery_status);
    const goalStatus = stringValue(row.goal_status);
    if (
      currentRevision === null ||
      linkedRevision !== currentRevision ||
      !currentContract ||
      linkedContract !== currentContract ||
      !runtimeStatus ||
      !TERMINAL_RUNTIME_STATUSES.has(runtimeStatus as CompletionRuntimeStatus) ||
      !deliveryStatus ||
      !PROJECTABLE_DELIVERY_STATUSES.has(deliveryStatus as CompletionDeliveryStatus) ||
      !settlementFinalized(row.settlement_phase, row.settlement_reconciliation_state) ||
      goalStatus === "draft"
    )
      return null;
    return this.goals.projectCompletionStatus(
      goalId,
      currentRevision,
      currentContract,
      deliveryStatus as GoalStatus,
    );
  }
}
