import type { DatabaseSync } from "node:sqlite";

export const PLAN_CLAIM_SNAPSHOT_COMPATIBILITY_REASON =
  "Existing claim predates immutable claim snapshot bindings.";

export const PLAN_CLAIMS_MIGRATION_SQL = `
  create table if not exists plan_generations (
    session_id text primary key references sessions(id) on delete cascade,
    generation integer not null default 1 check (generation > 0),
    updated_at text not null
  );

  create table if not exists plan_step_claims (
    id text primary key,
    session_id text not null references sessions(id) on delete cascade,
    generation integer not null check (generation > 0),
    step_id text not null,
    owner_session_id text not null,
    owner_run_id text not null,
    agent_profile_id text,
    status text not null check (
      status in ('active', 'stale', 'cancel_requested', 'completed', 'released')
    ),
    lease_until text not null,
    heartbeat_at text not null,
    attempt integer not null default 1 check (attempt > 0),
    revision integer not null check (revision >= 0),
    claim_version integer not null default 1 check (claim_version > 0),
    summary text not null default '',
    evidence_json text not null default '[]',
    created_at text not null,
    updated_at text not null,
    completed_at text
  );

  create unique index if not exists plan_step_claims_unresolved_unique
    on plan_step_claims(session_id, generation, step_id)
    where status in ('active', 'stale', 'cancel_requested');

  create index if not exists plan_step_claims_session_idx
    on plan_step_claims(session_id, generation, created_at desc);

  create index if not exists plan_step_claims_owner_idx
    on plan_step_claims(owner_session_id, owner_run_id, status);

  create index if not exists plan_step_claims_lease_idx
    on plan_step_claims(status, lease_until);
`;

export const PLAN_CLAIM_SNAPSHOTS_MIGRATION_SQL = `
  create table if not exists plan_claim_snapshots (
    claim_id text primary key references plan_step_claims(id) on delete cascade,
    snapshot_id text not null,
    plan_session_id text not null,
    snapshot_sha256 text not null,
    plan_generation integer not null check (plan_generation > 0),
    plan_revision integer not null check (plan_revision >= 0),
    snapshot_created_at text not null,
    bound_at text not null,
    foreign key(snapshot_id, plan_session_id)
      references plan_snapshots(id, session_id) on delete restrict
  );

  create index if not exists plan_claim_snapshots_snapshot_idx
    on plan_claim_snapshots(snapshot_id);

  create trigger if not exists plan_claim_snapshots_no_update
  before update on plan_claim_snapshots
  begin
    select raise(abort, 'plan claim snapshot bindings are immutable');
  end;

  create table if not exists plan_claim_snapshot_exemptions (
    claim_id text primary key references plan_step_claims(id) on delete cascade,
    reason text not null,
    created_at text not null
  );

  create trigger if not exists plan_claim_snapshot_exemptions_no_update
  before update on plan_claim_snapshot_exemptions
  begin
    select raise(abort, 'plan claim snapshot exemptions are immutable');
  end;
`;

export const PLAN_CLAIM_SNAPSHOT_EXEMPTION_BACKFILL_SQL = `
  insert or ignore into plan_claim_snapshot_exemptions (
    claim_id, reason, created_at
  )
  select claims.id, '${PLAN_CLAIM_SNAPSHOT_COMPATIBILITY_REASON}', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  from plan_step_claims claims
  where not exists (
    select 1 from plan_claim_snapshots bindings
    where bindings.claim_id = claims.id
  );
`;

function hasTable(database: DatabaseSync, table: string): boolean {
  return Boolean(
    database
      .prepare("select 1 as found from sqlite_master where type = 'table' and name = ?")
      .get(table),
  );
}

/**
 * Schema 13 predates claim-to-snapshot bindings in early experimental builds.
 * Repair that shape without changing user_version, and mark only claims that
 * existed when a binding table was absent as legacy. New claims never receive
 * an exemption, so a missing binding remains a hard integrity failure.
 */
export function ensurePlanClaimSnapshotSchema(database: DatabaseSync): void {
  const needsLegacyAudit =
    !hasTable(database, "plan_claim_snapshots") ||
    !hasTable(database, "plan_claim_snapshot_exemptions");
  database.exec("begin immediate;");
  try {
    database.exec(PLAN_CLAIM_SNAPSHOTS_MIGRATION_SQL);
    if (needsLegacyAudit) {
      database
        .prepare(
          `insert or ignore into plan_claim_snapshot_exemptions (
             claim_id, reason, created_at
           )
           select claims.id, ?, ?
           from plan_step_claims claims
           where not exists (
             select 1 from plan_claim_snapshots bindings
             where bindings.claim_id = claims.id
           )`,
        )
        .run(PLAN_CLAIM_SNAPSHOT_COMPATIBILITY_REASON, new Date().toISOString());
    }
    database.exec("commit;");
  } catch (error) {
    try {
      database.exec("rollback;");
    } catch {
      // Preserve the schema repair failure.
    }
    throw error;
  }
}
