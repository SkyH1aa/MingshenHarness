import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  canonicalAcceptanceContract,
  canonicalGoalJson,
  type GoalAggregate,
  type GoalJsonObject,
  type GoalRunLink,
} from "../../shared/goal";
import type { GoalDatabaseIdentity, GoalStore } from "./goal-service";

type Row = Record<string, unknown>;

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function parseJson(value: unknown, field: string): unknown {
  try {
    return JSON.parse(asString(value)) as unknown;
  } catch {
    throw new Error(`Stored ${field} is not valid JSON.`);
  }
}

function parseStringArray(value: unknown, field: string): string[] {
  const parsed = parseJson(value, field);
  if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== "string"))
    throw new Error(`Stored ${field} is invalid.`);
  return parsed;
}

function parseObject(value: unknown, field: string): GoalJsonObject {
  const parsed = parseJson(value, field);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error(`Stored ${field} is invalid.`);
  return parsed as GoalJsonObject;
}

function optionalInteger(value: unknown): number | null {
  return value === null || value === undefined ? null : asNumber(value);
}

function parseBudgetSnapshot(value: unknown): GoalRunLink["budgetSnapshot"] {
  const parsed = parseObject(value, "Goal run budget snapshot");
  const budgetField = (field: keyof GoalRunLink["budgetSnapshot"]): number | null => {
    const entry = parsed[field];
    const minimum = field === "maxRetries" || field === "maxParallelAgents" ? 0 : 1;
    if (entry !== null && (!Number.isSafeInteger(entry) || Number(entry) < minimum))
      throw new Error(`Stored Goal run budget snapshot field ${field} is invalid.`);
    return entry === null ? null : Number(entry);
  };
  return {
    maxSteps: budgetField("maxSteps"),
    maxToolCalls: budgetField("maxToolCalls"),
    maxRetries: budgetField("maxRetries"),
    maxDurationMs: budgetField("maxDurationMs"),
    maxParallelAgents: budgetField("maxParallelAgents"),
    maxTokens: budgetField("maxTokens"),
  };
}

function sameCriterion(
  left: Record<string, unknown>,
  right: GoalAggregate["acceptanceCriteria"][number],
): boolean {
  return (
    asString(left.goal_id) === right.goalId &&
    asString(left.statement) === right.statement &&
    asString(left.verifier_kind) === right.verifierKind &&
    asString(left.spec_json) === canonicalGoalJson(right.specJson) &&
    asNumber(left.mandatory) === Number(right.mandatory) &&
    asNumber(left.ordinal) === right.ordinal
  );
}

export class SqliteGoalStore implements GoalStore {
  private savepointSequence = 0;

  constructor(private readonly database: DatabaseSync) {}

  sharesDatabaseWith(identity: GoalDatabaseIdentity): boolean {
    return identity.ownsDatabase(this.database);
  }

  get(goalId: string): GoalAggregate | null {
    const row = this.database.prepare("select * from goals where id = ?").get(goalId) as
      | Row
      | undefined;
    return row ? this.readAggregate(row) : null;
  }

  listBySession(sessionId: string): GoalAggregate[] {
    const rows = this.database
      .prepare("select * from goals where session_id = ? order by updated_at desc, id desc")
      .all(sessionId) as Row[];
    return rows.map((row) => this.readAggregate(row));
  }

  save(
    aggregate: GoalAggregate,
    expectedRevision: number | null,
    expectedUpdatedAt?: string,
  ): boolean {
    const goal = aggregate.goal;
    const savepoint = this.database.isTransaction
      ? `mh_goal_save_${++this.savepointSequence}`
      : null;
    this.database.exec(savepoint ? `savepoint ${savepoint}` : "begin immediate;");
    try {
      const existing = this.database
        .prepare("select revision, updated_at from goals where id = ?")
        .get(goal.id) as Row | undefined;
      if (
        expectedRevision === null
          ? existing !== undefined
          : asNumber(existing?.revision) !== expectedRevision ||
            (expectedUpdatedAt !== undefined &&
              asString(existing?.updated_at) !== expectedUpdatedAt)
      ) {
        this.database.exec(savepoint ? `release ${savepoint}` : "commit;");
        return false;
      }

      if (existing) {
        const changed = this.database
          .prepare(
            `update goals set objective = ?, constraints_json = ?, status = ?, revision = ?,
              created_by = ?, confirmed_at = ?, updated_at = ? where id = ? and revision = ?
              and updated_at = ?`,
          )
          .run(
            goal.objective,
            canonicalGoalJson(goal.constraints),
            goal.status,
            goal.revision,
            goal.createdBy,
            goal.confirmedAt,
            goal.updatedAt,
            goal.id,
            expectedRevision,
            expectedUpdatedAt ?? asString(existing?.updated_at),
          );
        if (Number(changed.changes) !== 1) {
          this.database.exec(savepoint ? `release ${savepoint}` : "commit;");
          return false;
        }
      } else {
        this.database
          .prepare(
            `insert into goals(id, session_id, objective, constraints_json, status, revision,
              created_by, confirmed_at, created_at, updated_at) values(?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            goal.id,
            goal.sessionId,
            goal.objective,
            canonicalGoalJson(goal.constraints),
            goal.status,
            goal.revision,
            goal.createdBy,
            goal.confirmedAt,
            goal.createdAt,
            goal.updatedAt,
          );
      }

      for (const criterion of aggregate.acceptanceCriteria) {
        const stored = this.database
          .prepare("select * from acceptance_criteria where id = ? and revision = ?")
          .get(criterion.id, criterion.revision) as Row | undefined;
        if (stored) {
          if (!sameCriterion(stored, criterion))
            throw new Error(`Acceptance criterion ${criterion.id} revision is immutable.`);
        } else {
          this.database
            .prepare(
              `insert into acceptance_criteria(id, goal_id, statement, verifier_kind, spec_json,
                mandatory, ordinal, revision) values(?,?,?,?,?,?,?,?)`,
            )
            .run(
              criterion.id,
              criterion.goalId,
              criterion.statement,
              criterion.verifierKind,
              canonicalGoalJson(criterion.specJson),
              Number(criterion.mandatory),
              criterion.ordinal,
              criterion.revision,
            );
        }
      }

      this.database.prepare("delete from goal_acceptance_current where goal_id = ?").run(goal.id);
      const currentCriterion = this.database.prepare(
        `insert into goal_acceptance_current(goal_id, criterion_id, criterion_revision, ordinal)
          values(?,?,?,?)`,
      );
      for (const criterion of aggregate.acceptanceCriteria)
        currentCriterion.run(goal.id, criterion.id, criterion.revision, criterion.ordinal);

      const budget = aggregate.budget;
      this.database
        .prepare(
          `insert into goal_budgets(goal_id, max_steps, max_tool_calls, max_retries,
            max_duration_ms, max_parallel_agents, max_tokens, updated_at)
            values(?,?,?,?,?,?,?,?) on conflict(goal_id) do update set
            max_steps=excluded.max_steps, max_tool_calls=excluded.max_tool_calls,
            max_retries=excluded.max_retries, max_duration_ms=excluded.max_duration_ms,
            max_parallel_agents=excluded.max_parallel_agents, max_tokens=excluded.max_tokens,
            updated_at=excluded.updated_at`,
        )
        .run(
          goal.id,
          budget.maxSteps,
          budget.maxToolCalls,
          budget.maxRetries,
          budget.maxDurationMs,
          budget.maxParallelAgents,
          budget.maxTokens,
          goal.updatedAt,
        );

      const contract = canonicalAcceptanceContract(
        goal.id,
        goal.revision,
        aggregate.acceptanceCriteria,
      );
      this.database
        .prepare(
          `insert into acceptance_contracts(goal_id, goal_revision, contract_sha256, contract_json, created_at)
            values(?,?,?,?,?) on conflict(goal_id, goal_revision) do nothing`,
        )
        .run(
          goal.id,
          goal.revision,
          createHash("sha256").update(contract, "utf8").digest("hex"),
          contract,
          goal.updatedAt,
        );
      this.database.exec(savepoint ? `release ${savepoint}` : "commit;");
      return true;
    } catch (error) {
      try {
        this.database.exec(
          savepoint ? `rollback to ${savepoint}; release ${savepoint}` : "rollback;",
        );
      } catch {
        // Keep the original database error.
      }
      throw error;
    }
  }

  getRunLink(runtimeRunId: string): GoalRunLink | null {
    const row = this.database
      .prepare("select * from goal_run_links where runtime_run_id = ?")
      .get(runtimeRunId) as Row | undefined;
    return row ? this.mapRunLink(row) : null;
  }

  getAcceptanceContract(goalId: string, revision: number): string | null {
    const row = this.database
      .prepare(
        "select contract_json from acceptance_contracts where goal_id = ? and goal_revision = ?",
      )
      .get(goalId, revision) as Row | undefined;
    return typeof row?.contract_json === "string" ? row.contract_json : null;
  }

  addRunLink(link: GoalRunLink): boolean {
    this.database.exec("begin immediate;");
    try {
      const contract = this.database
        .prepare(
          `select contract_sha256 from acceptance_contracts where goal_id = ? and goal_revision = ?`,
        )
        .get(link.goalId, link.goalRevision) as Row | undefined;
      if (asString(contract?.contract_sha256) !== link.acceptanceContractSha256) {
        this.database.exec("rollback;");
        return false;
      }
      const inserted = this.database
        .prepare(
          `insert into goal_run_links(id, goal_id, runtime_run_id, relation, goal_revision,
            acceptance_contract_sha256, budget_json, created_at) values(?,?,?,?,?,?,?,?) on conflict(runtime_run_id) do nothing`,
        )
        .run(
          `${link.runtimeRunId}:${link.goalId}`,
          link.goalId,
          link.runtimeRunId,
          link.relation,
          link.goalRevision,
          link.acceptanceContractSha256,
          canonicalGoalJson({
            maxSteps: link.budgetSnapshot.maxSteps,
            maxToolCalls: link.budgetSnapshot.maxToolCalls,
            maxRetries: link.budgetSnapshot.maxRetries,
            maxDurationMs: link.budgetSnapshot.maxDurationMs,
            maxParallelAgents: link.budgetSnapshot.maxParallelAgents,
            maxTokens: link.budgetSnapshot.maxTokens,
          }),
          link.linkedAt,
        );
      this.database.exec("commit;");
      return Number(inserted.changes) === 1;
    } catch (error) {
      try {
        this.database.exec("rollback;");
      } catch {
        // Keep the original database error.
      }
      throw error;
    }
  }

  listRunLinks(goalId: string): GoalRunLink[] {
    return (
      this.database
        .prepare(
          "select * from goal_run_links where goal_id = ? order by created_at, runtime_run_id",
        )
        .all(goalId) as Row[]
    ).map((row) => this.mapRunLink(row));
  }

  private readAggregate(row: Row): GoalAggregate {
    const goalId = asString(row.id);
    const budgetRow = this.database
      .prepare("select * from goal_budgets where goal_id = ?")
      .get(goalId) as Row | undefined;
    if (!budgetRow) throw new Error(`Stored Goal ${goalId} has no budget row.`);
    const criteria = this.database
      .prepare(
        `select c.* from goal_acceptance_current current
          join acceptance_criteria c on c.goal_id = current.goal_id
            and c.id = current.criterion_id and c.revision = current.criterion_revision
          where current.goal_id = ? order by current.ordinal`,
      )
      .all(goalId) as Row[];
    return {
      goal: {
        id: goalId,
        sessionId: asString(row.session_id),
        objective: asString(row.objective),
        constraints: parseStringArray(row.constraints_json, "Goal constraints"),
        status: asString(row.status) as GoalAggregate["goal"]["status"],
        revision: asNumber(row.revision),
        createdBy: asString(row.created_by) as GoalAggregate["goal"]["createdBy"],
        confirmedAt: typeof row.confirmed_at === "string" ? row.confirmed_at : null,
        createdAt: asString(row.created_at),
        updatedAt: asString(row.updated_at),
      },
      acceptanceCriteria: criteria.map((criterion) => ({
        id: asString(criterion.id),
        goalId,
        statement: asString(criterion.statement),
        verifierKind: asString(
          criterion.verifier_kind,
        ) as GoalAggregate["acceptanceCriteria"][number]["verifierKind"],
        specJson: parseObject(criterion.spec_json, "criterion specification"),
        mandatory: asNumber(criterion.mandatory) === 1,
        ordinal: asNumber(criterion.ordinal),
        revision: asNumber(criterion.revision),
      })),
      budget: {
        maxSteps: optionalInteger(budgetRow.max_steps),
        maxToolCalls: optionalInteger(budgetRow.max_tool_calls),
        maxRetries: optionalInteger(budgetRow.max_retries),
        maxDurationMs: optionalInteger(budgetRow.max_duration_ms),
        maxParallelAgents: optionalInteger(budgetRow.max_parallel_agents),
        maxTokens: optionalInteger(budgetRow.max_tokens),
      },
    };
  }

  private mapRunLink(row: Row): GoalRunLink {
    return {
      goalId: asString(row.goal_id),
      runtimeRunId: asString(row.runtime_run_id),
      relation: asString(row.relation) as GoalRunLink["relation"],
      goalRevision: asNumber(row.goal_revision),
      acceptanceContractSha256: asString(row.acceptance_contract_sha256),
      budgetSnapshot: parseBudgetSnapshot(row.budget_json),
      linkedAt: asString(row.created_at),
    };
  }
}
