import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  DATABASE_MIGRATIONS,
  DATABASE_SCHEMA_VERSION,
  openDatabase,
  PRE_V13_BACKUP_MARKER,
} from "./database";
import { RUN_WITHOUT_SETTLEMENT_RECONCILIATION_REASON } from "./upgrade-schema-v13";

const V13_TABLES = [
  "goals",
  "acceptance_criteria",
  "goal_acceptance_current",
  "acceptance_contracts",
  "goal_budgets",
  "goal_run_links",
  "evidence_links",
  "verification_jobs",
  "verification_commands",
  "verification_receipts",
  "plan_snapshots",
  "plan_claim_snapshots",
  "plan_claim_snapshot_exemptions",
  "run_plan_bindings",
  "team_member_bindings",
  "completion_decisions",
  "run_settlements",
] as const;

const V13_INDEXES = [
  ["goals_session_updated_idx", "goals"],
  ["acceptance_criteria_goal_idx", "acceptance_criteria"],
  ["goal_run_links_run_idx", "goal_run_links"],
  ["evidence_links_goal_idx", "evidence_links"],
  ["evidence_links_criterion_idx", "evidence_links"],
  ["verification_jobs_status_lease_idx", "verification_jobs"],
  ["plan_claim_snapshots_snapshot_idx", "plan_claim_snapshots"],
  ["team_member_bindings_parent_idx", "team_member_bindings"],
  ["completion_decisions_goal_idx", "completion_decisions"],
  ["run_settlements_incomplete_idx", "run_settlements"],
  ["run_settlements_session_incomplete_idx", "run_settlements"],
] as const;

const V13_FOREIGN_KEYS = [
  ["goals", "session_id", "sessions", "id", "CASCADE"],
  ["acceptance_criteria", "goal_id", "goals", "id", "CASCADE"],
  ["goal_acceptance_current", "goal_id", "goals", "id", "CASCADE"],
  ["goal_acceptance_current", "criterion_id", "acceptance_criteria", "id", "RESTRICT"],
  ["acceptance_contracts", "goal_id", "goals", "id", "CASCADE"],
  ["goal_budgets", "goal_id", "goals", "id", "CASCADE"],
  ["goal_run_links", "goal_id", "goals", "id", "CASCADE"],
  ["goal_run_links", "runtime_run_id", "runtime_runs", "id", "CASCADE"],
  ["evidence_links", "goal_id", "goals", "id", "CASCADE"],
  ["evidence_links", "runtime_run_id", "runtime_runs", "id", "SET NULL"],
  ["evidence_links", "criterion_id", "acceptance_criteria", "id", "RESTRICT"],
  ["verification_jobs", "goal_id", "goals", "id", "CASCADE"],
  ["verification_jobs", "parent_run_id", "runtime_runs", "id", "CASCADE"],
  ["verification_commands", "job_id", "verification_jobs", "id", "CASCADE"],
  ["verification_receipts", "job_id", "verification_jobs", "id", "CASCADE"],
  ["verification_receipts", "command_id", "verification_commands", "id", "CASCADE"],
  ["plan_snapshots", "session_id", "sessions", "id", "CASCADE"],
  ["plan_claim_snapshots", "claim_id", "plan_step_claims", "id", "CASCADE"],
  ["plan_claim_snapshots", "snapshot_id", "plan_snapshots", "id", "RESTRICT"],
  ["plan_claim_snapshots", "plan_session_id", "plan_snapshots", "session_id", "RESTRICT"],
  ["plan_claim_snapshot_exemptions", "claim_id", "plan_step_claims", "id", "CASCADE"],
  ["run_plan_bindings", "run_id", "runtime_runs", "id", "CASCADE"],
  ["run_plan_bindings", "owner_session_id", "sessions", "id", "CASCADE"],
  ["run_plan_bindings", "plan_session_id", "sessions", "id", "CASCADE"],
  ["run_plan_bindings", "snapshot_id", "plan_snapshots", "id", "RESTRICT"],
  ["team_member_bindings", "parent_run_id", "runtime_runs", "id", "CASCADE"],
  ["team_member_bindings", "parent_session_id", "sessions", "id", "CASCADE"],
  ["team_member_bindings", "child_session_id", "sessions", "id", "SET NULL"],
  ["team_member_bindings", "child_run_id", "runtime_runs", "id", "SET NULL"],
  ["completion_decisions", "runtime_run_id", "runtime_runs", "id", "CASCADE"],
  ["completion_decisions", "session_id", "sessions", "id", "CASCADE"],
  ["completion_decisions", "goal_id", "goals", "id", "SET NULL"],
  ["run_settlements", "run_id", "runtime_runs", "id", "CASCADE"],
  ["run_settlements", "session_id", "sessions", "id", "CASCADE"],
] as const;

interface LegacyData {
  sessions: unknown[];
  messages: unknown[];
  todos: unknown[];
  claims: unknown[];
  settings: unknown[];
}

function createSchema12(path: string): DatabaseSync {
  const database = new DatabaseSync(path);
  for (const migration of DATABASE_MIGRATIONS.slice(0, 12)) database.exec(migration);
  database.exec("pragma user_version = 12; pragma foreign_keys = on;");
  return database;
}

function insertLegacyData(database: DatabaseSync): void {
  const time = "2026-01-01T00:00:00.000Z";
  database
    .prepare(
      `insert into sessions (
         id, title, workspace_path, permission_mode, archived, pinned,
         created_at, updated_at, last_opened_at
       ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      "legacy-session",
      "Legacy project",
      "C:\\LegacyProject",
      "request_approval",
      0,
      1,
      time,
      time,
      time,
    );
  database
    .prepare(
      `insert into messages (id, session_id, seq, role, parts_json, created_at)
       values (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      "legacy-message",
      "legacy-session",
      1,
      "user",
      '[{"type":"text","text":"Keep this history"}]',
      time,
    );
  database
    .prepare(
      `insert into session_todos (
         session_id, id, content, status, priority, updated_at
       ) values (?, ?, ?, ?, ?, ?)`,
    )
    .run("legacy-session", "legacy-step", "Keep this task", "completed", "high", time);
  database
    .prepare(
      `insert into plan_step_claims (
         id, session_id, generation, step_id, owner_session_id, owner_run_id,
         agent_profile_id, status, lease_until, heartbeat_at, attempt, revision,
         claim_version, summary, evidence_json, created_at, updated_at, completed_at
       ) values (
         'legacy-claim', ?, 1, 'legacy-step', ?, 'legacy-run',
         'primary', 'stale', ?, ?, 1, 0, 1, '', '[]', ?, ?, null
       )`,
    )
    .run("legacy-session", "legacy-session", time, time, time, time);
  const insertSetting = database.prepare(
    "insert into app_settings (key, value_json, updated_at) values (?, ?, ?)",
  );
  insertSetting.run("legacy.setting", '{"value":"keep"}', time);
  insertSetting.run("legacy.consent", '{"terms":true,"privacy":true}', time);
}

function readLegacyData(database: DatabaseSync): LegacyData {
  return {
    sessions: database.prepare("select * from sessions order by id").all(),
    messages: database.prepare("select * from messages order by session_id, seq").all(),
    todos: database.prepare("select * from session_todos order by session_id, id").all(),
    claims: database.prepare("select * from plan_step_claims order by session_id, id").all(),
    settings: database.prepare("select * from app_settings order by key").all(),
  };
}

function evidenceForeignKeys(database: DatabaseSync): Array<{
  table: string;
  pairs: string[];
}> {
  const constraints = new Map<number, Array<{ from: string; table: string; to: string }>>();
  for (const row of database.prepare("pragma foreign_key_list(evidence_links);").all() as Array<{
    id: number;
    from: string;
    table: string;
    to: string;
  }>) {
    const columns = constraints.get(row.id) ?? [];
    columns.push(row);
    constraints.set(row.id, columns);
  }
  return [...constraints.values()].map((columns) => ({
    table: columns[0]?.table ?? "",
    pairs: columns
      .sort((left, right) => left.from.localeCompare(right.from))
      .map((column) => `${column.from}->${column.to}`),
  }));
}

function replaceEvidenceLinksWithLegacySchema(database: DatabaseSync): void {
  database.exec(`
    drop table evidence_links;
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
      foreign key(criterion_id, criterion_revision)
        references acceptance_criteria(id, revision) on delete restrict
    );
    create index evidence_links_goal_idx on evidence_links(goal_id, created_at desc);
    create index evidence_links_criterion_idx on evidence_links(criterion_id, created_at desc);
  `);
}

function insertGoalCriteriaPair(database: DatabaseSync): void {
  const time = "2026-01-01T00:00:00.000Z";
  database
    .prepare(
      `insert into sessions(
        id, title, permission_mode, created_at, updated_at, last_opened_at
      ) values(?,?,?,?,?,?)`,
    )
    .run("evidence-session", "Evidence session", "request_approval", time, time, time);
  const insertGoal = database.prepare(
    `insert into goals(
      id, session_id, objective, constraints_json, status, revision,
      created_by, confirmed_at, created_at, updated_at
    ) values(?,?,?,?, 'active', 1, 'user', ?, ?, ?)`,
  );
  for (const goalId of ["goal-a", "goal-b"])
    insertGoal.run(goalId, "evidence-session", `Objective ${goalId}`, "[]", time, time, time);
  const insertCriterion = database.prepare(
    `insert into acceptance_criteria(
      id, goal_id, statement, verifier_kind, spec_json, mandatory,
      ordinal, revision
    ) values(?,?,?,?,?,?,?,?)`,
  );
  insertCriterion.run(
    "criterion-a",
    "goal-a",
    "Goal A criterion",
    "manual_confirmation",
    "{}",
    1,
    0,
    1,
  );
  insertCriterion.run(
    "criterion-b",
    "goal-b",
    "Goal B criterion",
    "manual_confirmation",
    "{}",
    1,
    0,
    1,
  );
}

function insertLegacyRuntimeRuns(database: DatabaseSync): void {
  const insert = database.prepare(
    `insert into runtime_runs(
       id, session_id, status, source, created_at, started_at, updated_at, completed_at
     ) values(?,?,?,?,?,?,?,?)`,
  );
  const statuses = [
    "accepted",
    "preparing",
    "running",
    "waiting_approval",
    "waiting_user",
    "completed",
  ] as const;
  for (const [index, status] of statuses.entries()) {
    const createdAt = `2026-01-01T00:0${index}:00.000Z`;
    const updatedAt = `2026-01-01T00:1${index}:00.000Z`;
    const terminal = status === "completed";
    insert.run(
      `legacy-${status}`,
      "legacy-session",
      status,
      "legacy",
      createdAt,
      createdAt,
      updatedAt,
      terminal ? updatedAt : null,
    );
  }
}

function expectV13Schema(database: DatabaseSync): void {
  expect(database.prepare("pragma user_version").get()?.user_version).toBe(13);
  expect(DATABASE_SCHEMA_VERSION).toBe(13);
  expect(DATABASE_MIGRATIONS).toHaveLength(13);

  for (const table of V13_TABLES) {
    expect(
      database
        .prepare("select name from sqlite_master where type = 'table' and name = ?")
        .get(table)?.name,
    ).toBe(table);
  }

  for (const [index, table] of V13_INDEXES) {
    expect(
      database
        .prepare("select name, tbl_name from sqlite_master where type = 'index' and name = ?")
        .get(index),
    ).toMatchObject({ name: index, tbl_name: table });
  }

  for (const [table, from, referencedTable, to, onDelete] of V13_FOREIGN_KEYS) {
    expect(database.prepare(`pragma foreign_key_list(${table})`).all()).toContainEqual(
      expect.objectContaining({
        table: referencedTable,
        from,
        to,
        on_delete: onDelete,
      }),
    );
  }
  expect(evidenceForeignKeys(database)).toContainEqual({
    table: "acceptance_criteria",
    pairs: ["criterion_id->id", "criterion_revision->revision", "goal_id->goal_id"],
  });
  expect(database.prepare("pragma table_info(goal_run_links)").all()).toContainEqual(
    expect.objectContaining({ name: "budget_json", type: "TEXT", notnull: 1 }),
  );
  expect(database.prepare("pragma foreign_key_check").all()).toEqual([]);
  expect(database.prepare("pragma integrity_check").get()?.integrity_check).toBe("ok");
}

describe("schema 12 through 13 migration", () => {
  it("creates a fresh database directly at schema 13 without a migration backup", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-schema13-fresh-"));
    const path = join(root, "fresh.db");
    let database: DatabaseSync | null = null;
    try {
      database = openDatabase(path);
      expectV13Schema(database);
      database.close();
      database = null;

      expect((await readdir(root)).filter((name) => name.includes(PRE_V13_BACKUP_MARKER))).toEqual(
        [],
      );
    } finally {
      database?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("repairs an experimental schema 13 database that predates claim and settlement tables", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-schema13-claim-bindings-"));
    const path = join(root, "experimental.db");
    let database: DatabaseSync | null = null;
    try {
      const time = "2026-01-01T00:00:00.000Z";
      database = openDatabase(path);
      database
        .prepare(
          `insert into sessions (
             id, title, workspace_path, permission_mode, archived, pinned,
             created_at, updated_at, last_opened_at
           ) values (?, ?, ?, ?, 0, 0, ?, ?, ?)`,
        )
        .run(
          "early-session",
          "Early experiment",
          "C:\\Early",
          "request_approval",
          time,
          time,
          time,
        );
      database
        .prepare(
          `insert into plan_step_claims (
             id, session_id, generation, step_id, owner_session_id, owner_run_id,
             agent_profile_id, status, lease_until, heartbeat_at, attempt, revision,
             claim_version, summary, evidence_json, created_at, updated_at, completed_at
           ) values (?, ?, 1, ?, ?, ?, 'primary', 'stale', ?, ?, 1, 0, 1, '', '[]', ?, ?, null)`,
        )
        .run(
          "early-claim",
          "early-session",
          "early-step",
          "early-session",
          "early-run",
          time,
          time,
          time,
          time,
        );
      database.exec(`
        drop table plan_claim_snapshot_exemptions;
        drop table plan_claim_snapshots;
        drop table run_settlements;
        pragma user_version = 13;
      `);
      database.close();
      database = null;

      database = openDatabase(path);
      expect(database.prepare("pragma user_version").get()?.user_version).toBe(13);
      expect(
        database
          .prepare(
            "select name from sqlite_master where type = 'table' and name = 'plan_claim_snapshots'",
          )
          .get()?.name,
      ).toBe("plan_claim_snapshots");
      expect(
        database
          .prepare(
            "select name from sqlite_master where type = 'table' and name = 'run_settlements'",
          )
          .get()?.name,
      ).toBe("run_settlements");
      expect(
        database
          .prepare(
            `select reason from plan_claim_snapshot_exemptions where claim_id = 'early-claim'`,
          )
          .get()?.reason,
      ).toContain("predates immutable claim snapshot bindings");
      database.close();
      database = null;

      database = openDatabase(path);
      expect(
        database.prepare("select count(*) as count from plan_claim_snapshot_exemptions").get()
          ?.count,
      ).toBe(1);
      expectV13Schema(database);
    } finally {
      database?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("backs up schema 12 before upgrading and preserves user data in both databases", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-schema13-backup-"));
    const path = join(root, "legacy.db");
    let database: DatabaseSync | null = null;
    try {
      const schema12 = createSchema12(path);
      database = schema12;
      insertLegacyData(schema12);
      const before = readLegacyData(schema12);
      schema12.close();
      database = null;

      database = openDatabase(path);
      expectV13Schema(database);
      expect(readLegacyData(database)).toEqual(before);
      expect(
        database
          .prepare(
            `select reason from plan_claim_snapshot_exemptions where claim_id = 'legacy-claim'`,
          )
          .get()?.reason,
      ).toContain("predates immutable claim snapshot bindings");

      const backups = (await readdir(root)).filter((name) => name.includes(PRE_V13_BACKUP_MARKER));
      expect(backups).toHaveLength(1);
      const backupName = backups[0];
      if (!backupName) throw new Error("Expected a pre-v13 database backup.");

      const backup = new DatabaseSync(join(root, backupName), { readOnly: true });
      try {
        expect(backup.prepare("pragma user_version").get()?.user_version).toBe(12);
        expect(readLegacyData(backup)).toEqual(before);
        expect(
          backup
            .prepare("select name from sqlite_master where type = 'table' and name = 'goals'")
            .get(),
        ).toBeUndefined();
        expect(backup.prepare("pragma integrity_check").get()?.integrity_check).toBe("ok");
      } finally {
        backup.close();
      }
    } finally {
      database?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reuses one validated backup when a failed migration is retried", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-schema13-backup-retry-"));
    const path = join(root, "legacy.db");
    let database: DatabaseSync | null = null;
    try {
      const schema12 = createSchema12(path);
      insertLegacyData(schema12);
      schema12.exec(
        "create table completion_decisions_goal_idx (fixture text not null);" +
          "insert into completion_decisions_goal_idx(fixture) values ('retry-conflict');",
      );
      schema12.close();

      expect(() => openDatabase(path)).toThrow(/completion_decisions_goal_idx/i);
      const backupsBefore = (await readdir(root)).filter((name) =>
        name.includes(PRE_V13_BACKUP_MARKER),
      );
      expect(backupsBefore).toHaveLength(1);
      const backupName = backupsBefore[0];
      if (!backupName) throw new Error("Expected the first migration attempt to create a backup.");
      const backupBefore = await stat(join(root, backupName));

      database = new DatabaseSync(path);
      database.exec("drop table completion_decisions_goal_idx;");
      database.close();
      database = null;

      database = openDatabase(path);
      expectV13Schema(database);
      const backupsAfter = (await readdir(root)).filter((name) =>
        name.includes(PRE_V13_BACKUP_MARKER),
      );
      expect(backupsAfter).toEqual(backupsBefore);
      const backupAfter = await stat(join(root, backupName));
      expect(backupAfter.size).toBe(backupBefore.size);
      expect(backupAfter.mtimeMs).toBe(backupBefore.mtimeMs);
    } finally {
      database?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reuses a validated pending backup after interruption before the atomic rename", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-schema13-backup-pending-"));
    const path = join(root, "legacy.db");
    const pendingPath = `${path}${PRE_V13_BACKUP_MARKER}.pending.sqlite`;
    let database: DatabaseSync | null = null;
    try {
      const schema12 = createSchema12(path);
      insertLegacyData(schema12);
      const before = readLegacyData(schema12);
      schema12.prepare("vacuum into ?").run(pendingPath);
      schema12.close();

      database = openDatabase(path);
      expectV13Schema(database);
      expect(readLegacyData(database)).toEqual(before);

      const backups = (await readdir(root)).filter((name) => name.includes(PRE_V13_BACKUP_MARKER));
      expect(backups).toHaveLength(1);
      expect(backups[0]).not.toContain("pending.sqlite");
      expect(await readdir(root)).not.toContain(
        `${basename(path)}${PRE_V13_BACKUP_MARKER}.pending.sqlite`,
      );
    } finally {
      database?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("replaces an incomplete pending backup instead of creating an ambiguous recovery point", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-schema13-backup-invalid-pending-"));
    const path = join(root, "legacy.db");
    const pendingPath = `${path}${PRE_V13_BACKUP_MARKER}.pending.sqlite`;
    let database: DatabaseSync | null = null;
    try {
      const schema12 = createSchema12(path);
      insertLegacyData(schema12);
      const before = readLegacyData(schema12);
      schema12.close();
      await writeFile(pendingPath, "interrupted-vacuum", "utf8");

      database = openDatabase(path);
      expectV13Schema(database);
      expect(readLegacyData(database)).toEqual(before);

      const backups = (await readdir(root)).filter((name) => name.includes(PRE_V13_BACKUP_MARKER));
      expect(backups).toHaveLength(1);
      expect(backups[0]).not.toContain("pending.sqlite");
      if (!backups[0]) throw new Error("Expected a validated pre-v13 database backup.");
      const backup = new DatabaseSync(join(root, backups[0]), { readOnly: true });
      try {
        expect(backup.prepare("pragma user_version").get()?.user_version).toBe(12);
        expect(readLegacyData(backup)).toEqual(before);
        expect(backup.prepare("pragma integrity_check").get()?.integrity_check).toBe("ok");
      } finally {
        backup.close();
      }
    } finally {
      database?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("repairs a valid experimental evidence table to the Goal-scoped composite key", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-schema13-evidence-repair-"));
    const path = join(root, "experimental.db");
    let database: DatabaseSync | null = null;
    try {
      database = openDatabase(path);
      insertGoalCriteriaPair(database);
      replaceEvidenceLinksWithLegacySchema(database);
      database
        .prepare(
          `insert into evidence_links(
            id, goal_id, criterion_id, criterion_revision, runtime_run_id,
            goal_revision, acceptance_contract_sha256, source_kind, source_ref,
            artifact_revision, verdict, summary, created_at
          ) values(?,?,?,?,null,?,?,?,?,?,?,?,?)`,
        )
        .run(
          "valid-evidence",
          "goal-a",
          "criterion-a",
          1,
          1,
          "contract-a",
          "manual",
          "manual:valid-evidence",
          null,
          "passed",
          "Goal A is complete.",
          "2026-01-01T00:00:00.000Z",
        );
      database.close();
      database = null;

      database = openDatabase(path);
      expectV13Schema(database);
      expect(
        database
          .prepare(
            `select goal_id, criterion_id, criterion_revision, verdict
             from evidence_links where id = 'valid-evidence'`,
          )
          .get(),
      ).toEqual({
        goal_id: "goal-a",
        criterion_id: "criterion-a",
        criterion_revision: 1,
        verdict: "passed",
      });
    } finally {
      database?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses to repair evidence that links a Goal to another Goal's criterion", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-schema13-evidence-reject-"));
    const path = join(root, "experimental.db");
    let database: DatabaseSync | null = null;
    try {
      database = openDatabase(path);
      insertGoalCriteriaPair(database);
      replaceEvidenceLinksWithLegacySchema(database);
      database
        .prepare(
          `insert into evidence_links(
            id, goal_id, criterion_id, criterion_revision, runtime_run_id,
            goal_revision, acceptance_contract_sha256, source_kind, source_ref,
            artifact_revision, verdict, summary, created_at
          ) values(?,?,?,?,null,?,?,?,?,?,?,?,?)`,
        )
        .run(
          "cross-goal-evidence",
          "goal-a",
          "criterion-b",
          1,
          1,
          "contract-a",
          "manual",
          "manual:cross-goal-evidence",
          null,
          "passed",
          "This row must not be silently reassigned.",
          "2026-01-01T00:00:00.000Z",
        );
      database.close();
      database = null;

      expect(() => openDatabase(path)).toThrow(/cross-Goal|missing criterion/i);

      database = new DatabaseSync(path);
      expect(
        database
          .prepare(
            `select goal_id, criterion_id, criterion_revision
             from evidence_links where id = 'cross-goal-evidence'`,
          )
          .get(),
      ).toEqual({
        goal_id: "goal-a",
        criterion_id: "criterion-b",
        criterion_revision: 1,
      });
      expect(evidenceForeignKeys(database)).toContainEqual({
        table: "acceptance_criteria",
        pairs: ["criterion_id->id", "criterion_revision->revision"],
      });
    } finally {
      database?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("backfills legacy nonterminal runs as explicit reconciliation records without changing run status", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-schema13-settlements-"));
    const path = join(root, "legacy-runs.db");
    let database: DatabaseSync | null = null;
    try {
      const schema12 = createSchema12(path);
      database = schema12;
      insertLegacyData(schema12);
      insertLegacyRuntimeRuns(schema12);
      schema12.close();
      database = null;

      database = openDatabase(path);
      const settlements = database
        .prepare(
          `select run_id, session_id, phase, intended_terminal_status,
                  reconciliation_state, reconciliation_reason, revision,
                  terminal_reason, started_at, updated_at, needs_reconciliation_at
           from run_settlements order by run_id`,
        )
        .all() as Array<Record<string, unknown>>;

      expect(settlements).toHaveLength(5);
      expect(settlements.map((row) => row.run_id)).toEqual([
        "legacy-accepted",
        "legacy-preparing",
        "legacy-running",
        "legacy-waiting_approval",
        "legacy-waiting_user",
      ]);
      for (const row of settlements) {
        expect(row).toMatchObject({
          session_id: "legacy-session",
          phase: "pending_effects",
          intended_terminal_status: "pending",
          reconciliation_state: "needs_reconciliation",
          reconciliation_reason: RUN_WITHOUT_SETTLEMENT_RECONCILIATION_REASON,
          revision: 1,
          terminal_reason: RUN_WITHOUT_SETTLEMENT_RECONCILIATION_REASON,
          needs_reconciliation_at: row.updated_at,
        });
      }
      expect(settlements.find((row) => row.run_id === "legacy-waiting_user")?.started_at).toBe(
        "2026-01-01T00:04:00.000Z",
      );

      expect(
        database.prepare("select id, status from runtime_runs order by id").all() as Array<
          Record<string, unknown>
        >,
      ).toEqual([
        { id: "legacy-accepted", status: "accepted" },
        { id: "legacy-completed", status: "completed" },
        { id: "legacy-preparing", status: "preparing" },
        { id: "legacy-running", status: "running" },
        { id: "legacy-waiting_approval", status: "waiting_approval" },
        { id: "legacy-waiting_user", status: "waiting_user" },
      ]);
      expect(
        database.prepare("select 1 from run_settlements where run_id = 'legacy-completed'").get(),
      ).toBeUndefined();
      expectV13Schema(database);
    } finally {
      database?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rolls back every partial v13 change and keeps both the original and backup intact", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-schema13-failure-"));
    const path = join(root, "legacy.db");
    let database: DatabaseSync | null = null;
    try {
      const schema12 = createSchema12(path);
      database = schema12;
      insertLegacyData(schema12);
      const before = readLegacyData(schema12);
      // The v13 migration creates this index last. The conflict forces failure after
      // earlier v13 tables and triggers have already run inside the transaction.
      schema12.exec(
        "create table completion_decisions_goal_idx (fixture text not null);" +
          "insert into completion_decisions_goal_idx(fixture) values ('keep-conflict');",
      );
      schema12.close();
      database = null;

      expect(() => openDatabase(path)).toThrow(/completion_decisions_goal_idx/i);

      database = new DatabaseSync(path);
      expect(database.prepare("pragma user_version").get()?.user_version).toBe(12);
      expect(readLegacyData(database)).toEqual(before);
      expect(
        database.prepare("select fixture from completion_decisions_goal_idx").get()?.fixture,
      ).toBe("keep-conflict");
      for (const table of V13_TABLES) {
        expect(
          database
            .prepare("select name from sqlite_master where type = 'table' and name = ?")
            .get(table),
        ).toBeUndefined();
      }
      expect(database.prepare("pragma integrity_check").get()?.integrity_check).toBe("ok");

      const backups = (await readdir(root)).filter((name) => name.includes(PRE_V13_BACKUP_MARKER));
      expect(backups).toHaveLength(1);
      const backupName = backups[0];
      if (!backupName) throw new Error("Expected a pre-v13 database backup.");
      const backup = new DatabaseSync(join(root, backupName), { readOnly: true });
      try {
        expect(backup.prepare("pragma user_version").get()?.user_version).toBe(12);
        expect(readLegacyData(backup)).toEqual(before);
        expect(
          backup.prepare("select fixture from completion_decisions_goal_idx").get()?.fixture,
        ).toBe("keep-conflict");
        for (const table of V13_TABLES) {
          expect(
            backup
              .prepare("select name from sqlite_master where type = 'table' and name = ?")
              .get(table),
          ).toBeUndefined();
        }
        expect(backup.prepare("pragma integrity_check").get()?.integrity_check).toBe("ok");
      } finally {
        backup.close();
      }
    } finally {
      database?.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
