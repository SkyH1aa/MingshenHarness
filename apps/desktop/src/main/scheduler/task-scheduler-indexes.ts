import type { DatabaseSync } from "node:sqlite";

export const TASK_SCHEDULER_INDEX_SQL = `create index if not exists runtime_runs_scheduler_created_idx
  on runtime_runs(created_at desc, id desc);
create index if not exists runtime_runs_scheduler_session_idx
  on runtime_runs(session_id, created_at desc, id desc);
create index if not exists runtime_runs_scheduler_status_created_idx
  on runtime_runs(status, created_at desc, id desc);
create index if not exists runtime_runs_scheduler_delegated_idx
  on runtime_runs(delegated_run_id, created_at desc, id desc) where delegated_run_id is not null;
create index if not exists sessions_scheduler_parent_idx
  on sessions(parent_session_id) where parent_session_id is not null;
create index if not exists plan_step_claims_scheduler_run_idx
  on plan_step_claims(owner_run_id, created_at desc);`;

/** Derived scheduler indexes are initialized while the database is still
 * serialized, before runtime writers or read-only projection workers start. */
export function ensureTaskSchedulerIndexes(database: DatabaseSync): void {
  database.exec(TASK_SCHEDULER_INDEX_SQL);
}
