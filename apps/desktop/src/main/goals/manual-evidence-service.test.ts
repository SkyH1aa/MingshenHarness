import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { GoalAggregate, GoalCreateInput } from "../../shared/goal";
import { openDatabase } from "../storage/database";
import { GoalService } from "./goal-service";
import { ManualEvidenceService } from "./manual-evidence-service";
import { SqliteGoalStore } from "./sqlite-goal-store";

const NOW = "2026-12-05T12:00:00.000Z";
const roots: string[] = [];

function appendMessage(
  database: ReturnType<typeof openDatabase>,
  input: {
    id: string;
    sessionId: string;
    seq: number;
    role: "user" | "assistant" | "tool";
    parts: unknown[];
  },
) {
  database
    .prepare(
      `insert into messages(id, session_id, seq, role, parts_json, created_at)
       values (?, ?, ?, ?, ?, ?)`,
    )
    .run(input.id, input.sessionId, input.seq, input.role, JSON.stringify(input.parts), NOW);
}

function createInput(overrides: Partial<GoalCreateInput> = {}): GoalCreateInput {
  return {
    sessionId: "session-1",
    objective: "Deliver a manually accepted result.",
    constraints: [],
    acceptanceCriteria: [
      {
        statement: "A person confirms the result.",
        verifierKind: "manual_confirmation",
        specJson: {},
        mandatory: true,
      },
    ],
    budget: {},
    ...overrides,
  };
}

async function fixture(options: { goal?: GoalCreateInput; terminalStatus?: string } = {}) {
  const root = await mkdtemp(join(tmpdir(), "mingshen-manual-evidence-"));
  roots.push(root);
  const database = openDatabase(join(root, "manual.db"));
  for (const id of ["session-1", "session-2"]) {
    database
      .prepare(
        `insert into sessions (
          id, title, permission_mode, created_at, updated_at, last_opened_at
        ) values (?, ?, 'request_approval', ?, ?, ?)`,
      )
      .run(id, id, NOW, NOW, NOW);
  }
  database
    .prepare(
      `insert into runtime_runs(id, session_id, status, source, created_at, updated_at)
       values (?, ?, ?, 'chat', ?, ?)`,
    )
    .run("run-1", "session-1", options.terminalStatus ?? "completed", NOW, NOW);
  let nextGoal = 0;
  let nextCriterion = 0;
  const goals = new GoalService(new SqliteGoalStore(database), {
    clock: () => new Date(NOW),
    idFactory: () => {
      nextGoal += 1;
      if (nextGoal === 1) return "goal-1";
      nextCriterion += 1;
      return `criterion-${nextCriterion}`;
    },
  });
  const goal = goals.createUserGoal(options.goal ?? createInput());
  const link = goals.linkRun({
    goalId: goal.goal.id,
    runtimeRunId: "run-1",
    relation: "primary",
  });
  let nextEvidence = 0;
  const service = new ManualEvidenceService(database, {
    now: () => new Date(NOW),
    idFactory: () => `manual-${++nextEvidence}`,
  });
  const submission = (aggregate: GoalAggregate = goal) => {
    const criterion = aggregate.acceptanceCriteria[0];
    if (!criterion) throw new Error("Goal fixture is missing its acceptance criterion.");
    return {
      sessionId: aggregate.goal.sessionId,
      goalId: aggregate.goal.id,
      runId: "run-1",
      expectedGoalRevision: aggregate.goal.revision,
      expectedAcceptanceContractSha256: link.acceptanceContractSha256,
      criterionId: criterion.id,
      expectedCriterionRevision: criterion.revision,
      verdict: "passed" as const,
      summary: "The owner inspected the deliverable and confirmed it.",
    };
  };
  return {
    database,
    goals,
    goal,
    link,
    service,
    submission,
    close() {
      database.close();
    },
  };
}

afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("ManualEvidenceService", () => {
  it("reads a server-authoritative context with frozen manual criteria and staleness", async () => {
    const f = await fixture({ terminalStatus: "running" });
    try {
      const context = f.service.readContext({
        sessionId: "session-1",
        runId: "run-1",
      });
      expect(context).toMatchObject({
        sessionId: "session-1",
        goalId: "goal-1",
        runId: "run-1",
        runStatus: "running",
        goalRevision: 1,
        currentGoalRevision: 1,
        stale: false,
        artifactRevision: null,
        criteria: [
          {
            id: "criterion-1",
            revision: 1,
            mandatory: true,
          },
        ],
      });
      expect(context.criteria[0]).toMatchObject({
        statement: "A person confirms the result.",
        specJson: {},
      });
      const criterion = f.goal.acceptanceCriteria[0];
      if (!criterion) throw new Error("Goal fixture is missing its acceptance criterion.");
      f.goals.update(f.goal.goal.id, f.goal.goal.revision, {
        objective: "A revised result.",
        constraints: [],
        acceptanceCriteria: [
          {
            id: criterion.id,
            statement: "A person confirms the revised result.",
            verifierKind: "manual_confirmation",
            specJson: {},
            mandatory: true,
          },
        ],
        budget: {},
      });
      expect(
        f.service.readContext({
          sessionId: "session-1",
          runId: "run-1",
        }),
      ).toMatchObject({ currentGoalRevision: 2, stale: true });
    } finally {
      f.close();
    }
  });

  it("persists explicit pass/fail evidence with server-derived binding and is idempotent", async () => {
    const f = await fixture();
    try {
      expect(
        f.service.hasOutstandingMandatoryCriteria({
          sessionId: "session-1",
          runId: "run-1",
        }),
      ).toBe(true);
      const first = f.service.submit(f.submission());
      expect(first).toMatchObject({
        id: "manual-1",
        sourceKind: "manual",
        sourceRef: "manual-1",
        goalRevision: 1,
        criterionRevision: 1,
        verdict: "passed",
        artifactRevision: null,
      });
      expect(f.service.submit(f.submission())).toEqual(first);
      expect(f.database.prepare("select count(*) as count from evidence_links").get()?.count).toBe(
        1,
      );
      expect(
        f.service.hasOutstandingMandatoryCriteria({
          sessionId: "session-1",
          runId: "run-1",
        }),
      ).toBe(false);
      const failed = f.service.submit({
        ...f.submission(),
        verdict: "failed",
        summary: "The owner rejected the deliverable.",
      });
      expect(failed).toMatchObject({ id: "manual-2", verdict: "failed" });
    } finally {
      f.close();
    }
  });

  it("records idempotent response-only evidence from a real persisted assistant message", async () => {
    const f = await fixture({
      goal: createInput({
        acceptanceCriteria: [
          {
            statement: "The assistant returns the requested answer.",
            verifierKind: "response_only",
            specJson: {},
            mandatory: true,
          },
        ],
      }),
    });
    try {
      appendMessage(f.database, {
        id: "assistant-1",
        sessionId: "session-1",
        seq: 1,
        role: "assistant",
        parts: [
          { type: "reasoning", text: "Thinking" },
          { type: "text", text: "The requested answer." },
        ],
      });
      expect(
        f.service.hasOutstandingMandatoryCriteria({
          sessionId: "session-1",
          runId: "run-1",
        }),
      ).toBe(true);
      const first = f.service.recordResponseOnly({
        sessionId: "session-1",
        runId: "run-1",
        assistantMessageId: "assistant-1",
      });
      expect(first).toEqual([
        expect.objectContaining({
          id: "manual-1",
          sourceKind: "eval",
          sourceRef: "assistant-1",
          criterionId: "criterion-1",
          verdict: "passed",
          artifactRevision: null,
        }),
      ]);
      expect(
        f.service.recordResponseOnly({
          sessionId: "session-1",
          runId: "run-1",
          assistantMessageId: "assistant-1",
        }),
      ).toEqual(first);
      expect(f.database.prepare("select count(*) as count from evidence_links").get()?.count).toBe(
        1,
      );
      expect(
        f.service.hasOutstandingMandatoryCriteria({
          sessionId: "session-1",
          runId: "run-1",
        }),
      ).toBe(false);

      appendMessage(f.database, {
        id: "assistant-2",
        sessionId: "session-1",
        seq: 2,
        role: "assistant",
        parts: [{ type: "text", text: "A different final answer." }],
      });
      expect(() =>
        f.service.recordResponseOnly({
          sessionId: "session-1",
          runId: "run-1",
          assistantMessageId: "assistant-2",
        }),
      ).toThrow(/conflicting/);
    } finally {
      f.close();
    }
  });

  it("rejects response-only evidence from invalid, empty, nonterminal or cross-session messages", async () => {
    const f = await fixture({
      goal: createInput({
        acceptanceCriteria: [
          {
            statement: "The assistant returns the requested answer.",
            verifierKind: "response_only",
            specJson: {},
            mandatory: true,
          },
        ],
      }),
    });
    try {
      appendMessage(f.database, {
        id: "user-1",
        sessionId: "session-1",
        seq: 1,
        role: "user",
        parts: [{ type: "text", text: "A user message." }],
      });
      appendMessage(f.database, {
        id: "empty-assistant",
        sessionId: "session-1",
        seq: 2,
        role: "assistant",
        parts: [{ type: "text", text: "   " }],
      });
      appendMessage(f.database, {
        id: "other-session",
        sessionId: "session-2",
        seq: 1,
        role: "assistant",
        parts: [{ type: "text", text: "Another conversation." }],
      });
      expect(() =>
        f.service.recordResponseOnly({
          sessionId: "session-1",
          runId: "run-1",
          assistantMessageId: "user-1",
        }),
      ).toThrow(/assistant text/);
      expect(() =>
        f.service.recordResponseOnly({
          sessionId: "session-1",
          runId: "run-1",
          assistantMessageId: "empty-assistant",
        }),
      ).toThrow(/assistant text/);
      expect(() =>
        f.service.recordResponseOnly({
          sessionId: "session-1",
          runId: "run-1",
          assistantMessageId: "other-session",
        }),
      ).toThrow(/assistant text/);
      expect(() =>
        f.service.recordResponseOnly({
          sessionId: "session-1",
          runId: "run-1",
          assistantMessageId: "missing",
        }),
      ).toThrow(/assistant text/);
      expect(() =>
        f.service.recordResponseOnly({
          sessionId: "session-2",
          runId: "run-1",
          assistantMessageId: "user-1",
        }),
      ).toThrow(/does not belong/);
      expect(() =>
        f.service.recordResponseOnly({
          sessionId: "session-1",
          runId: "run-1",
          assistantMessageId: "user-1",
          verdict: "passed",
        }),
      ).toThrow(/Unsupported response-only/);
    } finally {
      f.close();
    }

    const running = await fixture({
      terminalStatus: "running",
      goal: createInput({
        acceptanceCriteria: [
          {
            statement: "The assistant returns the requested answer.",
            verifierKind: "response_only",
            specJson: {},
            mandatory: true,
          },
        ],
      }),
    });
    try {
      appendMessage(running.database, {
        id: "assistant-running",
        sessionId: "session-1",
        seq: 1,
        role: "assistant",
        parts: [{ type: "text", text: "Not terminal yet." }],
      });
      expect(() =>
        running.service.recordResponseOnly({
          sessionId: "session-1",
          runId: "run-1",
          assistantMessageId: "assistant-running",
        }),
      ).toThrow(/terminal/);
    } finally {
      running.close();
    }
  });

  it("rejects forged source/verifier fields and wrong verifier kinds", async () => {
    const commandGoal = await fixture({
      goal: createInput({
        acceptanceCriteria: [
          {
            statement: "Tests pass.",
            verifierKind: "command_exit",
            specJson: { command: "pnpm test" },
            mandatory: true,
          },
        ],
      }),
    });
    try {
      expect(() =>
        commandGoal.service.submit({
          ...commandGoal.submission(),
          sourceKind: "verification_receipt",
        }),
      ).toThrow(/Unsupported manual evidence field/);
      expect(() => commandGoal.service.submit(commandGoal.submission())).toThrow(
        /manual_confirmation/,
      );
    } finally {
      commandGoal.close();
    }
  });

  it("rejects nonterminal, cross-session, stale and mismatched bindings", async () => {
    const running = await fixture({ terminalStatus: "running" });
    try {
      expect(() => running.service.submit(running.submission())).toThrow(/terminal/);
    } finally {
      running.close();
    }

    const current = await fixture();
    try {
      expect(() =>
        current.service.submit({ ...current.submission(), sessionId: "session-2" }),
      ).toThrow(/does not belong/);
      expect(() =>
        current.service.submit({ ...current.submission(), expectedGoalRevision: 2 }),
      ).toThrow(/changed/);
      expect(() =>
        current.service.submit({
          ...current.submission(),
          expectedAcceptanceContractSha256: "a".repeat(64),
        }),
      ).toThrow(/changed/);
      const currentCriterion = current.goal.acceptanceCriteria[0];
      if (!currentCriterion) throw new Error("Goal fixture is missing its acceptance criterion.");
      const updated = current.goals.update(current.goal.goal.id, 1, {
        objective: "A revised objective.",
        constraints: [],
        acceptanceCriteria: [
          {
            id: currentCriterion.id,
            statement: "A person confirms the revised result.",
            verifierKind: "manual_confirmation",
            specJson: {},
            mandatory: true,
          },
        ],
        budget: {},
      });
      expect(() => current.service.submit(current.submission(updated))).toThrow(
        /binding|contract/i,
      );
    } finally {
      current.close();
    }
  });

  it("derives artifact revision from a persisted terminal decision without trusting input", async () => {
    const f = await fixture();
    try {
      f.database
        .prepare(
          `insert into completion_decisions (
             id, runtime_run_id, session_id, goal_id, runtime_status, delivery_status,
             reason_code, criteria_snapshot_sha256, evidence_snapshot_json,
             unresolved_risks_json, artifact_revision, created_at
           ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "decision-1",
          "run-1",
          "session-1",
          f.goal.goal.id,
          "completed",
          "blocked",
          "ACCEPTANCE_INCOMPLETE",
          f.link.acceptanceContractSha256,
          "{}",
          "[]",
          "artifact-7",
          NOW,
        );
      expect(f.service.submit(f.submission())).toMatchObject({
        artifactRevision: "artifact-7",
      });
    } finally {
      f.close();
    }
  });
});
