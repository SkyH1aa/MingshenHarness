import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { AcceptanceCriterionInput, GoalCreateInput } from "../../shared/goal";
import { openDatabase } from "../storage/database";
import { GoalService, MemoryGoalStore } from "./goal-service";
import { SqliteGoalStore } from "./sqlite-goal-store";

const NOW = "2026-12-05T12:00:00.000Z";

function acceptance(): AcceptanceCriterionInput {
  return {
    statement: "A delivered artifact exists.",
    verifierKind: "artifact_exists",
    specJson: { path: "dist/result.txt" },
    mandatory: true,
  };
}

function createInput(): GoalCreateInput {
  return {
    sessionId: "session-1",
    objective: "Deliver a verified artifact.",
    constraints: [],
    acceptanceCriteria: [acceptance()],
    budget: {
      maxSteps: 8,
      maxToolCalls: 20,
      maxRetries: 2,
      maxDurationMs: 60_000,
      maxParallelAgents: 2,
      maxTokens: 10_000,
    },
  };
}

function seedSession(database: DatabaseSync): void {
  database
    .prepare(
      `insert into sessions(id, title, permission_mode, created_at, updated_at, last_opened_at)
       values (?, ?, ?, ?, ?, ?)`,
    )
    .run("session-1", "Goal fixture", "request_approval", NOW, NOW, NOW);
}

function seedRun(database: DatabaseSync, runId: string): void {
  database
    .prepare(
      `insert into runtime_runs(id, session_id, status, source, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?)`,
    )
    .run(runId, "session-1", "accepted", "chat", NOW, NOW);
}

describe("SqliteGoalStore run budget snapshots", () => {
  it("proves a shared SQLite connection and rejects an unknown or different store", () => {
    const database = openDatabase(":memory:");
    const other = openDatabase(":memory:");
    try {
      const service = new GoalService(new SqliteGoalStore(database));
      const identity = { ownsDatabase: (candidate: DatabaseSync) => candidate === database };
      const otherIdentity = { ownsDatabase: (candidate: DatabaseSync) => candidate === other };
      expect(service.sharesDatabaseWith(identity)).toBe(true);
      expect(service.sharesDatabaseWith(otherIdentity)).toBe(false);
      expect(new GoalService(new MemoryGoalStore()).sharesDatabaseWith(identity)).toBe(false);
    } finally {
      database.close();
      other.close();
    }
  });

  it("rolls back nested target edits with the caller while preserving the original contract", () => {
    const database = openDatabase(":memory:");
    try {
      seedSession(database);
      seedRun(database, "run-1");
      const service = new GoalService(new SqliteGoalStore(database));
      const goal = service.createUserGoal(createInput());
      const link = service.linkRun({
        goalId: goal.goal.id,
        runtimeRunId: "run-1",
        relation: "primary",
      });
      const contract = service.getRunAcceptanceContract("run-1");
      database.exec("begin immediate;");
      const revised = service.updateTarget(goal.goal.id, goal.goal.revision, goal.goal.updatedAt, {
        objective: "A tentative revised target.",
        constraints: ["Preserve the transaction boundary."],
      });
      expect(revised.goal.revision).toBe(goal.goal.revision + 1);
      expect(database.isTransaction).toBe(true);
      database.exec("rollback;");
      expect(service.get(goal.goal.id)).toEqual(goal);
      expect(service.getRunLink("run-1")).toEqual(link);
      expect(service.getRunAcceptanceContract("run-1")).toBe(contract);
      expect(
        database
          .prepare("select count(*) as count from acceptance_contracts where goal_id = ?")
          .get(goal.goal.id)?.count,
      ).toBe(1);

      database.exec("savepoint outer_goal_test;");
      const committed = service.updateTarget(
        goal.goal.id,
        goal.goal.revision,
        goal.goal.updatedAt,
        {
          objective: "A committed revised target.",
          constraints: [],
        },
      );
      database.exec("release outer_goal_test;");
      expect(service.get(goal.goal.id)).toEqual(committed);
      expect(service.getRunAcceptanceContract("run-1")).toBe(contract);
    } finally {
      if (database.isTransaction) database.exec("rollback;");
      database.close();
    }
  });

  it("rolls back an inner Goal write failure without committing the caller's transaction", () => {
    const database = openDatabase(":memory:");
    try {
      seedSession(database);
      const service = new GoalService(new SqliteGoalStore(database));
      const goal = service.createUserGoal(createInput());
      database.exec(`
        create trigger reject_goal_budget_update before update on goal_budgets
        begin select raise(abort, 'goal budget rejected'); end;
        begin immediate;
      `);
      expect(() =>
        service.updateTarget(goal.goal.id, goal.goal.revision, goal.goal.updatedAt, {
          objective: "This target must roll back.",
          constraints: [],
        }),
      ).toThrow("goal budget rejected");
      expect(database.isTransaction).toBe(true);
      expect(service.get(goal.goal.id)).toEqual(goal);
      database.exec("rollback;");
      expect(service.get(goal.goal.id)).toEqual(goal);
    } finally {
      if (database.isTransaction) database.exec("rollback;");
      database.close();
    }
  });

  it("inherits an eligible parent run's frozen revision and budget after a target edit", () => {
    const database = openDatabase(":memory:");
    try {
      seedSession(database);
      for (const id of ["parent", "child", "current", "other", "tampered"]) seedRun(database, id);
      const service = new GoalService(new SqliteGoalStore(database));
      const goal = service.createUserGoal(createInput());
      const parent = service.linkRun({
        goalId: goal.goal.id,
        runtimeRunId: "parent",
        relation: "primary",
      });
      const oldContract = service.getRunAcceptanceContract("parent");
      const edited = service.updateTarget(goal.goal.id, goal.goal.revision, goal.goal.updatedAt, {
        objective: "A new target while the parent is still running.",
        constraints: ["Preserve the parent's frozen acceptance contract."],
      });
      expect(edited.goal.revision).toBe(parent.goalRevision + 1);
      const child = service.linkInheritedRun({ parentRunId: "parent", runtimeRunId: "child" });
      expect(child).toMatchObject({
        goalId: parent.goalId,
        relation: "subagent",
        goalRevision: parent.goalRevision,
        acceptanceContractSha256: parent.acceptanceContractSha256,
        budgetSnapshot: parent.budgetSnapshot,
      });
      expect(service.getRunAcceptanceContract("child")).toBe(oldContract);
      expect(service.linkInheritedRun({ parentRunId: "parent", runtimeRunId: "child" })).toEqual(
        child,
      );
      const current = service.linkRun({
        goalId: goal.goal.id,
        runtimeRunId: "current",
        relation: "resume",
      });
      expect(current.goalRevision).toBe(edited.goal.revision);
      expect(current.acceptanceContractSha256).not.toBe(parent.acceptanceContractSha256);
      expect(() =>
        service.linkInheritedRun({ parentRunId: "parent", runtimeRunId: "current" }),
      ).toThrow("already linked to another Goal contract");
      expect(() =>
        service.linkInheritedRun({ parentRunId: "child", runtimeRunId: "other" }),
      ).toThrow("no eligible Goal binding");
      expect(() =>
        service.linkInheritedRun({ parentRunId: "parent", runtimeRunId: "parent" }),
      ).toThrow("cannot inherit its own binding");
      expect(() =>
        service.linkInheritedRun({ parentRunId: "missing", runtimeRunId: "other" }),
      ).toThrow("no eligible Goal binding");
      database
        .prepare(
          "update goal_run_links set acceptance_contract_sha256 = ? where runtime_run_id = ?",
        )
        .run("a".repeat(64), "parent");
      expect(() =>
        service.linkInheritedRun({ parentRunId: "parent", runtimeRunId: "tampered" }),
      ).toThrow("frozen Goal acceptance contract is missing or invalid");
      expect(service.getRunLink("tampered")).toBeNull();
    } finally {
      database.close();
    }
  });

  it("persists the admitted budget across Goal edits and database reopen", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-goal-budget-"));
    const path = join(root, "goal.db");
    let database: ReturnType<typeof openDatabase> | null = openDatabase(path);
    try {
      database
        .prepare(
          `insert into sessions (
            id, title, permission_mode, created_at, updated_at, last_opened_at
          ) values (?, ?, ?, ?, ?, ?)`,
        )
        .run("session-1", "Goal persistence fixture", "request_approval", NOW, NOW, NOW);
      database
        .prepare(
          `insert into runtime_runs(id, session_id, status, source, created_at, updated_at)
           values (?, ?, ?, ?, ?, ?)`,
        )
        .run("run-1", "session-1", "accepted", "chat", NOW, NOW);

      let nextId = 0;
      let service = new GoalService(new SqliteGoalStore(database), {
        clock: () => new Date(NOW),
        idFactory: () => `id-${++nextId}`,
      });
      const goal = service.createUserGoal(createInput());
      const firstLink = service.linkRun({
        goalId: goal.goal.id,
        runtimeRunId: "run-1",
        relation: "primary",
      });
      const firstContract = service.getRunAcceptanceContract("run-1");
      const edited = service.update(goal.goal.id, goal.goal.revision, {
        objective: "Deliver a revised verified artifact.",
        constraints: [],
        acceptanceCriteria: [acceptance()],
        budget: { maxSteps: 3, maxToolCalls: 5, maxRetries: 0, maxParallelAgents: 0 },
      });
      const revised = service.update(goal.goal.id, edited.goal.revision, {
        objective: "Deliver a further revised artifact.",
        constraints: ["Preserve the stored legacy budget."],
        acceptanceCriteria: [
          { ...acceptance(), statement: "The new artifact exists.", specJson: { path: "new.txt" } },
        ],
      });
      expect(revised.budget).toEqual(edited.budget);
      expect(service.getRunAcceptanceContract("run-1")).toBe(firstContract);

      database
        .prepare(
          `insert into runtime_runs(id, session_id, status, source, created_at, updated_at)
           values (?, ?, ?, ?, ?, ?)`,
        )
        .run("run-2", "session-1", "accepted", "chat", NOW, NOW);
      const secondLink = service.linkRun({
        goalId: goal.goal.id,
        runtimeRunId: "run-2",
        relation: "resume",
      });
      expect(secondLink.budgetSnapshot).toEqual(revised.budget);

      expect(service.getRunLink("run-1")).toEqual(firstLink);
      expect(firstLink.budgetSnapshot).toEqual(createInput().budget);
      database.close();
      database = null;

      database = openDatabase(path);
      service = new GoalService(new SqliteGoalStore(database));
      expect(service.getRunLink("run-1")).toEqual(firstLink);
      expect(service.getRunLink("run-2")).toEqual(secondLink);
      expect(service.get(goal.goal.id).budget).toEqual(edited.budget);
      expect(service.getRunAcceptanceContract("run-1")).toBe(firstContract);
      expect(JSON.parse(firstContract)).toMatchObject({
        goalRevision: goal.goal.revision,
        acceptanceCriteria: [
          {
            statement: "A delivered artifact exists.",
            verifierKind: "artifact_exists",
            specJson: { path: "dist/result.txt" },
          },
        ],
      });
      expect(JSON.parse(service.getRunAcceptanceContract("run-2"))).toMatchObject({
        goalRevision: revised.goal.revision,
        acceptanceCriteria: [
          {
            statement: "The new artifact exists.",
            verifierKind: "artifact_exists",
            specJson: { path: "new.txt" },
          },
        ],
      });
      expect(
        JSON.parse(
          String(
            database
              .prepare("select budget_json from goal_run_links where runtime_run_id = ?")
              .get("run-1")?.budget_json,
          ),
        ),
      ).toEqual(createInput().budget);
      expect(database.prepare("pragma integrity_check").get()?.integrity_check).toBe("ok");
    } finally {
      database?.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
