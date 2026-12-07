import type { DatabaseSync } from "node:sqlite";
import {
  isRunSettlementPhase,
  isRunSettlementTerminalIntent,
  type ListIncompleteRunSettlementsInput,
  type RunSettlement,
  RunSettlementError,
  type RunSettlementReconciliationState,
  type RunSettlementRuntimeObservation,
  type RunSettlementStore,
} from "./run-settlement";

type Row = Record<string, unknown>;

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function nullableText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function integer(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : 0;
}

function reconciliationState(value: unknown): RunSettlementReconciliationState {
  if (value === "active" || value === "needs_reconciliation" || value === "settled") return value;
  throw new RunSettlementError(
    "SETTLEMENT_INVALID",
    "Stored run settlement has an invalid reconciliation state.",
  );
}

function mapRow(row: Row): RunSettlement {
  const phase = row.phase;
  const terminalIntent = row.intended_terminal_status;
  if (!isRunSettlementPhase(phase) || !isRunSettlementTerminalIntent(terminalIntent))
    throw new RunSettlementError(
      "SETTLEMENT_INVALID",
      "Stored run settlement has an invalid phase or terminal intent.",
    );
  const revision = integer(row.revision);
  const runId = text(row.run_id);
  const sessionId = text(row.session_id);
  const startedAt = text(row.started_at);
  const updatedAt = text(row.updated_at);
  if (!runId || !sessionId || revision <= 0 || !startedAt || !updatedAt)
    throw new RunSettlementError(
      "SETTLEMENT_INVALID",
      "Stored run settlement is missing required fields.",
    );
  return {
    runId,
    sessionId,
    phase,
    intendedTerminalStatus: terminalIntent,
    reconciliationState: reconciliationState(row.reconciliation_state),
    reconciliationReason: nullableText(row.reconciliation_reason),
    lastReconciliationReason: nullableText(row.last_reconciliation_reason),
    revision,
    terminalReason: nullableText(row.terminal_reason),
    startedAt,
    updatedAt,
    needsReconciliationAt: nullableText(row.needs_reconciliation_at),
    lastReconciledAt: nullableText(row.last_reconciled_at),
    runtimeSettledAt: nullableText(row.runtime_settled_at),
    completionSettledAt: nullableText(row.completion_settled_at),
    sessionSettledAt: nullableText(row.session_settled_at),
    settledAt: nullableText(row.settled_at),
  };
}

interface ChangesResult {
  changes: number | bigint;
}

export class SqliteRunSettlementStore implements RunSettlementStore {
  constructor(private readonly database: DatabaseSync) {}

  runtimeSessionId(runId: string): string | null {
    const row = this.database
      .prepare("select session_id from runtime_runs where id = ?")
      .get(runId) as Row | undefined;
    return row ? text(row.session_id) || null : null;
  }

  runtimeObservation(runId: string): RunSettlementRuntimeObservation | null {
    const row = this.database
      .prepare("select status, terminal_reason from runtime_runs where id = ?")
      .get(runId) as Row | undefined;
    if (!row) return null;
    return {
      status: text(row.status) as RunSettlementRuntimeObservation["status"],
      terminalReason: nullableText(row.terminal_reason),
    };
  }

  get(runId: string): RunSettlement | null {
    const row = this.database
      .prepare("select * from run_settlements where run_id = ?")
      .get(runId) as Row | undefined;
    return row ? mapRow(row) : null;
  }

  insert(record: RunSettlement): boolean {
    const result = this.database
      .prepare(
        `insert into run_settlements (
           run_id, session_id, phase, intended_terminal_status,
           reconciliation_state, reconciliation_reason, last_reconciliation_reason,
           revision, terminal_reason, started_at, updated_at, needs_reconciliation_at,
           last_reconciled_at,
           runtime_settled_at, completion_settled_at, session_settled_at, settled_at
         ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(run_id) do nothing`,
      )
      .run(
        record.runId,
        record.sessionId,
        record.phase,
        record.intendedTerminalStatus,
        record.reconciliationState,
        record.reconciliationReason,
        record.lastReconciliationReason,
        record.revision,
        record.terminalReason,
        record.startedAt,
        record.updatedAt,
        record.needsReconciliationAt,
        record.lastReconciledAt,
        record.runtimeSettledAt,
        record.completionSettledAt,
        record.sessionSettledAt,
        record.settledAt,
      ) as ChangesResult;
    return Number(result.changes) === 1;
  }

  compareAndSwap(record: RunSettlement, expectedRevision: number): boolean {
    const result = this.database
      .prepare(
        `update run_settlements set
           phase = ?,
           intended_terminal_status = ?,
           reconciliation_state = ?,
           reconciliation_reason = ?,
           last_reconciliation_reason = ?,
           revision = ?,
           terminal_reason = ?,
           updated_at = ?,
           needs_reconciliation_at = ?,
           last_reconciled_at = ?,
           runtime_settled_at = ?,
           completion_settled_at = ?,
           session_settled_at = ?,
           settled_at = ?
         where run_id = ? and revision = ?`,
      )
      .run(
        record.phase,
        record.intendedTerminalStatus,
        record.reconciliationState,
        record.reconciliationReason,
        record.lastReconciliationReason,
        record.revision,
        record.terminalReason,
        record.updatedAt,
        record.needsReconciliationAt,
        record.lastReconciledAt,
        record.runtimeSettledAt,
        record.completionSettledAt,
        record.sessionSettledAt,
        record.settledAt,
        record.runId,
        expectedRevision,
      ) as ChangesResult;
    return Number(result.changes) === 1;
  }

  listIncomplete(input: ListIncompleteRunSettlementsInput = {}): RunSettlement[] {
    const limit =
      Number.isSafeInteger(input.limit) && Number(input.limit) > 0
        ? Math.min(Number(input.limit), 1_000)
        : 100;
    const rows = (
      input.sessionId
        ? this.database
            .prepare(
              `select * from run_settlements
               where reconciliation_state <> 'settled' and session_id = ?
               order by updated_at, run_id
               limit ?`,
            )
            .all(input.sessionId, limit)
        : this.database
            .prepare(
              `select * from run_settlements
               where reconciliation_state <> 'settled'
               order by updated_at, run_id
               limit ?`,
            )
            .all(limit)
    ) as Row[];
    return rows.map(mapRow);
  }
}
