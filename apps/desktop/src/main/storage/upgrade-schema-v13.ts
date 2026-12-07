import type { DatabaseSync } from "node:sqlite";
import {
  PLAN_CLAIM_SNAPSHOT_EXEMPTION_BACKFILL_SQL,
  PLAN_CLAIM_SNAPSHOTS_MIGRATION_SQL,
} from "../workbench/plan-claim-schema";

export const RUN_SETTLEMENT_PHASES_SQL =
  "'pending_effects','tools_settled','processes_settled','office_settled','verification_settled','team_settled','claims_settled','checkpoint_settled','runtime_settled','completion_settled','session_settled','queue_settled'";

export const RUN_SETTLEMENT_TERMINAL_INTENTS_SQL =
  "'pending','completed','failed','interrupted','blocked_policy'";

export const RUN_WITHOUT_SETTLEMENT_RECONCILIATION_REASON =
  "The run has no schema 13 settlement history; prior side effects and cleanup state cannot be proven.";

export const RUN_SETTLEMENTS_MIGRATION_SQL = `
  create table if not exists run_settlements (
    run_id text primary key references runtime_runs(id) on delete cascade,
    session_id text not null references sessions(id) on delete cascade,
    phase text not null check (phase in (${RUN_SETTLEMENT_PHASES_SQL})),
    intended_terminal_status text not null
      check (intended_terminal_status in (${RUN_SETTLEMENT_TERMINAL_INTENTS_SQL})),
    reconciliation_state text not null
      check (reconciliation_state in ('active','needs_reconciliation','settled')),
    reconciliation_reason text,
    last_reconciliation_reason text,
    last_reconciled_at text,
    revision integer not null check (revision > 0),
    terminal_reason text,
    started_at text not null,
    updated_at text not null,
    needs_reconciliation_at text,
    runtime_settled_at text,
    completion_settled_at text,
    session_settled_at text,
    settled_at text,
    check (
      (reconciliation_state = 'settled'
        and phase = 'queue_settled'
        and settled_at is not null
        and reconciliation_reason is null
        and needs_reconciliation_at is null)
      or
      (reconciliation_state <> 'settled' and settled_at is null)
    ),
    check (
      (reconciliation_state = 'needs_reconciliation'
        and reconciliation_reason is not null
        and needs_reconciliation_at is not null)
      or
      (reconciliation_state <> 'needs_reconciliation'
        and reconciliation_reason is null
        and needs_reconciliation_at is null)
    ),
    check (
      (last_reconciliation_reason is null and last_reconciled_at is null)
      or
      (last_reconciliation_reason is not null and last_reconciled_at is not null)
    )
  );

  create index if not exists run_settlements_incomplete_idx
    on run_settlements(reconciliation_state, updated_at)
    where reconciliation_state <> 'settled';

  create index if not exists run_settlements_session_incomplete_idx
    on run_settlements(session_id, reconciliation_state, updated_at)
    where reconciliation_state <> 'settled';

  insert into run_settlements (
    run_id, session_id, phase, intended_terminal_status,
    reconciliation_state, reconciliation_reason, revision, terminal_reason,
    started_at, updated_at, needs_reconciliation_at
  )
  select
    runs.id,
    runs.session_id,
    'pending_effects',
    'pending',
    'needs_reconciliation',
    '${RUN_WITHOUT_SETTLEMENT_RECONCILIATION_REASON}',
    1,
    '${RUN_WITHOUT_SETTLEMENT_RECONCILIATION_REASON}',
    coalesce(runs.started_at, runs.created_at, runs.updated_at),
    coalesce(runs.updated_at, runs.created_at, runs.started_at),
    coalesce(runs.updated_at, runs.created_at, runs.started_at)
  from runtime_runs runs
  where runs.status in (
    'accepted', 'preparing', 'running', 'waiting_approval', 'waiting_user'
  )
    and not exists (
      select 1 from run_settlements settlements where settlements.run_id = runs.id
    );
`;

export const MIGRATION_UPGRADE_V13 = `
  create table goals (
    id text primary key,
    session_id text not null references sessions(id) on delete cascade,
    objective text not null,
    constraints_json text not null,
    status text not null check (status in ('draft','active','paused','delivered','partial','failed','blocked','unknown')),
    revision integer not null check (revision > 0),
    created_by text not null check (created_by in ('user','agent_proposal')),
    confirmed_at text,
    created_at text not null,
    updated_at text not null
  );
  create index goals_session_updated_idx on goals(session_id, updated_at desc);

  create table acceptance_criteria (
    id text not null,
    goal_id text not null references goals(id) on delete cascade,
    statement text not null,
    verifier_kind text not null check (verifier_kind in ('command_exit','test_result','artifact_exists','artifact_hash','artifact_content','office_receipt','visual_render','manual_confirmation','response_only')),
    spec_json text not null,
    mandatory integer not null check (mandatory in (0,1)),
    ordinal integer not null check (ordinal >= 0),
    revision integer not null check (revision > 0),
    primary key(id, revision),
    unique(goal_id, id, revision)
  );
  create index acceptance_criteria_goal_idx on acceptance_criteria(goal_id, revision, ordinal);
  create trigger acceptance_criteria_no_update before update on acceptance_criteria begin select raise(abort, 'acceptance criteria revisions are immutable'); end;

  create table goal_acceptance_current (
    goal_id text not null references goals(id) on delete cascade,
    criterion_id text not null,
    criterion_revision integer not null check (criterion_revision > 0),
    ordinal integer not null check (ordinal >= 0),
    primary key(goal_id, criterion_id),
    unique(goal_id, ordinal),
    foreign key(goal_id, criterion_id, criterion_revision)
      references acceptance_criteria(goal_id, id, revision) on delete restrict
  );

  create table acceptance_contracts (
    goal_id text not null references goals(id) on delete cascade,
    goal_revision integer not null check (goal_revision > 0),
    contract_sha256 text not null,
    contract_json text not null,
    created_at text not null,
    primary key(goal_id, goal_revision),
    unique(goal_id, contract_sha256)
  );
  create trigger acceptance_contracts_no_update before update on acceptance_contracts begin select raise(abort, 'acceptance contracts are immutable'); end;

  create table goal_budgets (
    goal_id text primary key references goals(id) on delete cascade,
    max_steps integer check (max_steps is null or max_steps > 0),
    max_tool_calls integer check (max_tool_calls is null or max_tool_calls > 0),
    max_retries integer check (max_retries is null or max_retries >= 0),
    max_duration_ms integer check (max_duration_ms is null or max_duration_ms > 0),
    max_parallel_agents integer check (max_parallel_agents is null or max_parallel_agents >= 0),
    max_tokens integer check (max_tokens is null or max_tokens > 0),
    updated_at text not null
  );

  create table goal_run_links (
    id text primary key,
    goal_id text not null references goals(id) on delete cascade,
    runtime_run_id text not null references runtime_runs(id) on delete cascade,
    relation text not null check (relation in ('primary','resume','verification','subagent')),
    goal_revision integer not null check (goal_revision > 0),
    acceptance_contract_sha256 text not null,
    budget_json text not null,
    created_at text not null,
    unique(runtime_run_id)
  );
  create index goal_run_links_run_idx on goal_run_links(runtime_run_id);

  create table evidence_links (
    id text primary key,
    goal_id text not null references goals(id) on delete cascade,
    criterion_id text not null,
    criterion_revision integer not null check (criterion_revision > 0),
    runtime_run_id text references runtime_runs(id) on delete set null,
    goal_revision integer not null check (goal_revision > 0),
    acceptance_contract_sha256 text not null,
    source_kind text not null check (source_kind in ('tool_outcome','office_receipt','eval','verification_receipt','manual')),
    source_ref text not null,
    artifact_revision text,
    verdict text not null check (verdict in ('passed','failed','blocked','not_covered','skipped','not_applicable','unknown')),
    summary text not null,
    created_at text not null,
    foreign key(goal_id, criterion_id, criterion_revision)
      references acceptance_criteria(goal_id, id, revision) on delete restrict
  );
  create index evidence_links_goal_idx on evidence_links(goal_id, created_at desc);
  create index evidence_links_criterion_idx on evidence_links(criterion_id, created_at desc);

  create table verification_jobs (
    id text primary key,
    goal_id text not null references goals(id) on delete cascade,
    parent_run_id text not null references runtime_runs(id) on delete cascade,
    plan_step_id text,
    goal_revision integer not null check (goal_revision > 0),
    acceptance_contract_sha256 text not null,
    attempt integer not null check (attempt > 0),
    idempotency_key text not null unique,
    status text not null check (status in ('queued','running','cancelling','passed','failed','blocked','unknown','cancelled')),
    claim_owner text,
    claim_version integer not null default 0 check (claim_version >= 0),
    lease_until text,
    heartbeat_at text,
    readiness_reason text,
    evidence_revision text,
    created_at text not null,
    updated_at text not null,
    unique(goal_id, parent_run_id, plan_step_id, attempt)
  );
  create index verification_jobs_status_lease_idx on verification_jobs(status, lease_until);

  create table verification_commands (
    id text primary key,
    job_id text not null references verification_jobs(id) on delete cascade,
    ordinal integer not null check (ordinal >= 0),
    command text not null,
    dispatch_attempt_id text not null unique,
    tool_call_id text,
    outcome_message_id text,
    dispatch_phase text not null check (dispatch_phase in ('queued','reading','dispatched','hook','settled','unknown')),
    exit_status text check (exit_status is null or exit_status in ('exited','signalled','timed_out','cancelled','unknown')),
    exit_code integer,
    signal text,
    output_summary text,
    artifact_revision text,
    idempotency_key text not null unique,
    revision integer not null check (revision > 0),
    created_at text not null,
    updated_at text not null,
    unique(job_id, ordinal)
  );

  create table verification_receipts (
    id text primary key,
    job_id text not null references verification_jobs(id) on delete cascade,
    command_id text not null references verification_commands(id) on delete cascade,
    dispatch_attempt_id text not null,
    tool_call_id text,
    outcome_message_id text,
    status text not null check (status in ('passed','failed','blocked','unknown')),
    exit_status text not null check (exit_status in ('exited','signalled','timed_out','cancelled','unknown')),
    exit_code integer,
    output_summary text not null,
    artifact_revision text,
    created_at text not null,
    unique(command_id, dispatch_attempt_id)
  );

  create table plan_snapshots (
    id text primary key,
    session_id text not null references sessions(id) on delete cascade,
    generation integer not null check (generation >= 0),
    revision integer not null check (revision >= 0),
    canonical_plan_json text not null,
    snapshot_sha256 text not null,
    created_at text not null,
    unique(session_id, generation, revision),
    unique(id, session_id)
  );
  create trigger plan_snapshots_no_update before update on plan_snapshots begin select raise(abort, 'plan snapshots are immutable'); end;

  create table run_plan_bindings (
    id text primary key,
    run_id text not null references runtime_runs(id) on delete cascade,
    owner_session_id text not null references sessions(id) on delete cascade,
    plan_session_id text not null references sessions(id) on delete cascade,
    snapshot_id text not null,
    binding_seq integer not null check (binding_seq > 0),
    reason text not null,
    created_at text not null,
    foreign key(snapshot_id, plan_session_id) references plan_snapshots(id, session_id) on delete restrict,
    unique(run_id, binding_seq)
  );

  create table team_member_bindings (
    id text primary key,
    parent_run_id text not null references runtime_runs(id) on delete cascade,
    parent_session_id text not null references sessions(id) on delete cascade,
    team_id text not null,
    team_revision integer not null check (team_revision > 0),
    member_id text not null,
    wave integer not null check (wave >= 0),
    dispatch_attempt_id text not null unique,
    call_id text not null unique,
    child_session_id text references sessions(id) on delete set null unique,
    child_run_id text references runtime_runs(id) on delete set null unique,
    spawn_input_sha256 text not null,
    spawn_call_message_id text,
    spawn_result_message_id text,
    result_message_id text,
    state text not null check (state in ('intent','dispatched','child_started','settled','unknown','failed','cancelled')),
    state_version integer not null default 1 check (state_version > 0),
    result_json text,
    created_at text not null,
    updated_at text not null,
    unique(parent_run_id, member_id, wave)
  );
  create index team_member_bindings_parent_idx on team_member_bindings(parent_run_id, wave);

  create table completion_decisions (
    id text primary key,
    runtime_run_id text not null unique references runtime_runs(id) on delete cascade,
    session_id text not null references sessions(id) on delete cascade,
    goal_id text references goals(id) on delete set null,
    runtime_status text not null check (runtime_status in ('completed','failed','interrupted','blocked_policy')),
    delivery_status text not null check (delivery_status in ('delivered','partial','failed','blocked','unknown')),
    reason_code text not null,
    criteria_snapshot_sha256 text not null,
    evidence_snapshot_json text not null,
    unresolved_risks_json text not null,
    artifact_revision text,
    created_at text not null
  );
  create trigger completion_decisions_no_update before update on completion_decisions begin select raise(abort, 'completion decisions are immutable'); end;
  create index completion_decisions_goal_idx on completion_decisions(goal_id, created_at desc);

  create table completion_decision_deferrals (
    runtime_run_id text primary key references runtime_runs(id) on delete cascade,
    session_id text not null references sessions(id) on delete cascade,
    goal_id text not null references goals(id) on delete cascade,
    reason_code text not null check (reason_code = 'MANUAL_EVIDENCE_PENDING'),
    created_at text not null
  );
  create trigger completion_decision_deferrals_no_update before update on completion_decision_deferrals begin select raise(abort, 'completion decision deferrals are immutable'); end;

  ${PLAN_CLAIM_SNAPSHOTS_MIGRATION_SQL}
  ${PLAN_CLAIM_SNAPSHOT_EXEMPTION_BACKFILL_SQL}
  ${RUN_SETTLEMENTS_MIGRATION_SQL}
`;

interface ForeignKeyColumn {
  id: number;
  from: string;
  table: string;
  to: string;
}

function hasCompositeEvidenceForeignKey(database: DatabaseSync): boolean {
  const rows = database
    .prepare("pragma foreign_key_list(evidence_links);")
    .all() as unknown as ForeignKeyColumn[];
  const constraints = new Map<number, ForeignKeyColumn[]>();
  for (const row of rows) {
    const columns = constraints.get(row.id) ?? [];
    columns.push(row);
    constraints.set(row.id, columns);
  }
  return [...constraints.values()].some((columns) => {
    if (columns.length !== 3) return false;
    if (columns.some((column) => column.table !== "acceptance_criteria")) return false;
    const pairs = new Set(columns.map((column) => `${column.from}\u0000${column.to}`));
    return (
      pairs.has("goal_id\u0000goal_id") &&
      pairs.has("criterion_id\u0000id") &&
      pairs.has("criterion_revision\u0000revision")
    );
  });
}

/**
 * Experimental schema-13 databases created before the composite criterion key
 * could associate evidence with a criterion owned by another Goal. Rebuild the
 * table transactionally, but fail before replacing it if any such row exists.
 */
export function ensureEvidenceLinksGoalCriterionSchema(database: DatabaseSync): void {
  const exists = database
    .prepare(
      "select 1 as present from sqlite_master where type = 'table' and name = 'evidence_links';",
    )
    .get();
  if (!exists || hasCompositeEvidenceForeignKey(database)) return;

  const foreignKeysWereEnabled =
    Number(database.prepare("pragma foreign_keys;").get()?.foreign_keys ?? 0) === 1;
  if (foreignKeysWereEnabled) database.exec("pragma foreign_keys = off;");
  let transactionOpen = false;
  try {
    database.exec("begin immediate;");
    transactionOpen = true;
    const invalid = database
      .prepare(
        `select evidence.id
         from evidence_links evidence
         left join acceptance_criteria criterion
           on criterion.goal_id = evidence.goal_id
          and criterion.id = evidence.criterion_id
          and criterion.revision = evidence.criterion_revision
         where criterion.id is null
         order by evidence.id
         limit 6`,
      )
      .all() as Array<{ id: string }>;
    if (invalid.length > 0)
      throw new Error(
        `Schema 13 evidence repair found cross-Goal or missing criterion links (${invalid
          .map((row) => row.id)
          .join(", ")}). The original table was preserved for explicit recovery.`,
      );

    database.exec(`
      alter table evidence_links rename to evidence_links_v13_legacy;
      create table evidence_links (
        id text primary key,
        goal_id text not null references goals(id) on delete cascade,
        criterion_id text not null,
        criterion_revision integer not null check (criterion_revision > 0),
        runtime_run_id text references runtime_runs(id) on delete set null,
        goal_revision integer not null check (goal_revision > 0),
        acceptance_contract_sha256 text not null,
        source_kind text not null check (source_kind in ('tool_outcome','office_receipt','eval','verification_receipt','manual')),
        source_ref text not null,
        artifact_revision text,
        verdict text not null check (verdict in ('passed','failed','blocked','not_covered','skipped','not_applicable','unknown')),
        summary text not null,
        created_at text not null,
        foreign key(goal_id, criterion_id, criterion_revision)
          references acceptance_criteria(goal_id, id, revision) on delete restrict
      );
      insert into evidence_links (
        id, goal_id, criterion_id, criterion_revision, runtime_run_id,
        goal_revision, acceptance_contract_sha256, source_kind, source_ref,
        artifact_revision, verdict, summary, created_at
      )
      select
        id, goal_id, criterion_id, criterion_revision, runtime_run_id,
        goal_revision, acceptance_contract_sha256, source_kind, source_ref,
        artifact_revision, verdict, summary, created_at
      from evidence_links_v13_legacy;
      drop table evidence_links_v13_legacy;
      create index evidence_links_goal_idx on evidence_links(goal_id, created_at desc);
      create index evidence_links_criterion_idx on evidence_links(criterion_id, created_at desc);
    `);
    if (database.prepare("pragma foreign_key_check;").all().length > 0)
      throw new Error("Schema 13 evidence repair failed foreign key validation.");
    database.exec("commit;");
    transactionOpen = false;
  } catch (error) {
    if (transactionOpen) database.exec("rollback;");
    throw error;
  } finally {
    if (foreignKeysWereEnabled) database.exec("pragma foreign_keys = on;");
  }
}
