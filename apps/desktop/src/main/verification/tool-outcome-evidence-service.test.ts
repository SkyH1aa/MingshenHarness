import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionMessage } from "../../shared/domain";
import type { AcceptanceCriterionInput, GoalAggregate, GoalCreateInput } from "../../shared/goal";
import type { ToolOutcomeEvidence } from "../../shared/tool-outcome";
import { GoalService } from "../goals/goal-service";
import { SqliteGoalStore } from "../goals/sqlite-goal-store";
import { openDatabase } from "../storage/database";
import {
  finalArtifactRevisionSettingKey,
  persistFinalArtifactRevision,
} from "./artifact-evidence-service";
import { ToolOutcomeEvidenceService } from "./tool-outcome-evidence-service";
import {
  SqliteToolOutcomeEvidenceStore,
  type ToolOutcomeEvidenceRecord,
} from "./tool-outcome-evidence-store";

const NOW = "2026-12-06T10:00:00.000Z";
const SESSION_ID = "session-tool-outcome";
const RUN_ID = "run-tool-outcome";
const ARTIFACT_REVISION = "a".repeat(64);
const roots: string[] = [];

interface Fixture {
  database: DatabaseSync;
  goals: GoalService;
  goal: GoalAggregate;
  store: SqliteToolOutcomeEvidenceStore;
  service: ToolOutcomeEvidenceService;
  close(): void;
}

interface AppendCommandOptions {
  callId?: string;
  callMessageId?: string;
  resultMessageId?: string;
  resultCallId?: string;
  exitCode?: number;
  status?: "success" | "partial" | "failed" | "denied" | "cancelled" | "unverified";
  effect?: "none" | "confirmed" | "uncertain";
  validation?: "validated" | "not_declared" | "invalid" | "unverified";
  isError?: boolean;
  includeTermination?: boolean;
  includeRecovery?: boolean;
  codes?: string[];
  evidenceKind?: ToolOutcomeEvidence["kind"];
  omitResult?: boolean;
  omitResultTrajectory?: boolean;
  mismatchResultRuntime?: boolean;
  mismatchResultTrajectory?: boolean;
}

let timestampOffset = 0;
const nextTimestamp = () => new Date(Date.parse(NOW) + ++timestampOffset * 1_000).toISOString();

function criterion(command: string, id = "criterion-command"): AcceptanceCriterionInput {
  return {
    id,
    statement: `${command} exits successfully.`,
    verifierKind: "command_exit",
    specJson: { command },
    mandatory: true,
  };
}

async function fixture(criteria = [criterion("pnpm test")]): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "mingshen-tool-outcome-"));
  roots.push(root);
  const database = openDatabase(join(root, "tool-outcome.db"));
  database
    .prepare(
      `insert into sessions (
         id, title, permission_mode, created_at, updated_at, last_opened_at
       ) values (?, ?, 'request_approval', ?, ?, ?)`,
    )
    .run(SESSION_ID, "tool outcome", NOW, NOW, NOW);
  database
    .prepare(
      `insert into runtime_runs(id, session_id, status, source, created_at, updated_at)
       values (?, ?, 'completed', 'chat', ?, ?)`,
    )
    .run(RUN_ID, SESSION_ID, NOW, NOW);
  const goals = new GoalService(new SqliteGoalStore(database), {
    clock: () => new Date(NOW),
    idFactory: (() => {
      let id = 0;
      return () => `goal-${++id}`;
    })(),
  });
  const input: GoalCreateInput = {
    sessionId: SESSION_ID,
    objective: "Verify the command exactly.",
    constraints: [],
    acceptanceCriteria: criteria,
    budget: {},
  };
  const goal = goals.createUserGoal(input);
  goals.linkRun({
    goalId: goal.goal.id,
    runtimeRunId: RUN_ID,
    relation: "primary",
  });
  persistFinalArtifactRevision(database, RUN_ID, ARTIFACT_REVISION, new Date(NOW));
  const store = new SqliteToolOutcomeEvidenceStore(database);
  return {
    database,
    goals,
    goal,
    store,
    service: new ToolOutcomeEvidenceService(store),
    close() {
      database.close();
    },
  };
}

function nextMessageSeq(database: DatabaseSync): number {
  return Number(
    (
      database
        .prepare("select coalesce(max(seq), 0) + 1 as seq from messages where session_id = ?")
        .get(SESSION_ID) as { seq: number }
    ).seq,
  );
}

function appendMessageEnvelope(
  database: DatabaseSync,
  message: SessionMessage,
  options: {
    omitTrajectory?: boolean;
    runtimeMessage?: SessionMessage;
    trajectoryMessage?: SessionMessage;
  } = {},
): void {
  database
    .prepare(
      `insert into messages(id, session_id, seq, role, parts_json, created_at)
       values (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      message.id,
      message.sessionId,
      message.seq,
      message.role,
      JSON.stringify(message.parts),
      message.createdAt,
    );
  const run = database.prepare("select next_seq from runtime_runs where id = ?").get(RUN_ID) as {
    next_seq: number;
  };
  const nextSeq = Number(run.next_seq) + 1;
  database.prepare("update runtime_runs set next_seq = ? where id = ?").run(nextSeq, RUN_ID);
  const runtimeEvent = {
    type: "assistant_message",
    sessionId: SESSION_ID,
    runId: RUN_ID,
    message: options.runtimeMessage ?? message,
  };
  database
    .prepare(
      `insert into runtime_events(
         session_id, run_id, seq, type, payload_json, byte_size, created_at
       ) values (?, ?, ?, 'assistant_message', ?, ?, ?)`,
    )
    .run(
      SESSION_ID,
      RUN_ID,
      nextSeq,
      JSON.stringify(runtimeEvent),
      Buffer.byteLength(JSON.stringify(runtimeEvent), "utf8"),
      message.createdAt,
    );
  if (options.omitTrajectory) return;
  const sequence = Number(
    (
      database
        .prepare(
          "select coalesce(max(sequence), 0) + 1 as sequence from trajectories where run_id = ?",
        )
        .get(RUN_ID) as { sequence: number }
    ).sequence,
  );
  database
    .prepare(
      `insert into trajectories(
         id, session_id, run_id, sequence, type, summary, payload_json, created_at
       ) values (?, ?, ?, ?, 'assistant_message', ?, ?, ?)`,
    )
    .run(
      `trajectory-${message.id}`,
      SESSION_ID,
      RUN_ID,
      sequence,
      "写入助手回复",
      JSON.stringify({
        ...runtimeEvent,
        message: options.trajectoryMessage ?? message,
      }),
      message.createdAt,
    );
}

function appendCommand(
  database: DatabaseSync,
  command: string,
  options: AppendCommandOptions = {},
): { callId: string; callMessageId: string; resultMessageId?: string } {
  const callId = options.callId ?? `call-${timestampOffset + 1}`;
  const callMessageId = options.callMessageId ?? `call-message-${timestampOffset + 1}`;
  const callMessage: SessionMessage = {
    id: callMessageId,
    sessionId: SESSION_ID,
    seq: nextMessageSeq(database),
    role: "assistant",
    parts: [
      {
        type: "tool_call",
        callId,
        name: "run_command",
        arguments: JSON.stringify({ command, timeout_ms: 120_000 }),
        status: "pending",
      },
    ],
    createdAt: nextTimestamp(),
  };
  appendMessageEnvelope(database, callMessage);
  if (options.omitResult) return { callId, callMessageId };

  const resultMessageId = options.resultMessageId ?? `result-message-${timestampOffset + 1}`;
  const evidence: ToolOutcomeEvidence[] = [
    {
      kind: options.evidenceKind ?? "tool-envelope",
      summary: "Built-in envelope validated.",
    },
    { kind: "side-effect", summary: "Command completion was reported." },
    ...(options.includeTermination === false
      ? []
      : [
          {
            kind: "process-termination" as const,
            summary: "Host observed structured termination.",
            commandTermination: { kind: "exit" as const, exitCode: options.exitCode ?? 0 },
          },
        ]),
    ...(options.includeRecovery
      ? [
          {
            kind: "recovery" as const,
            summary: "Only a bounded recovered output capture is available.",
          },
        ]
      : []),
  ];
  const outcome = {
    status: options.status ?? (options.exitCode && options.exitCode !== 0 ? "failed" : "success"),
    effect: options.effect ?? "confirmed",
    retryable: false,
    codes: options.codes ?? [],
    validation: {
      status: options.validation ?? "validated",
      source: "builtin" as const,
    },
    evidence,
  };
  const resultMessage: SessionMessage = {
    id: resultMessageId,
    sessionId: SESSION_ID,
    seq: nextMessageSeq(database),
    role: "tool",
    parts: [
      {
        type: "tool_result",
        callId: options.resultCallId ?? callId,
        output: options.includeRecovery
          ? "command complete\n[output truncated]"
          : "command complete",
        isError:
          options.isError ??
          (options.status === "denied" ||
            options.status === "failed" ||
            Boolean(options.exitCode && options.exitCode !== 0)),
        outcome,
      },
    ],
    createdAt: nextTimestamp(),
  };
  const mismatchedRuntime =
    options.mismatchResultRuntime && resultMessage.parts[0]?.type === "tool_result"
      ? {
          ...resultMessage,
          parts: [{ ...resultMessage.parts[0], output: "forged runtime output" }],
        }
      : undefined;
  const mismatchedTrajectory =
    options.mismatchResultTrajectory && resultMessage.parts[0]?.type === "tool_result"
      ? {
          ...resultMessage,
          parts: [{ ...resultMessage.parts[0], output: "forged trajectory output" }],
        }
      : undefined;
  appendMessageEnvelope(database, resultMessage, {
    ...(options.omitResultTrajectory ? { omitTrajectory: true } : {}),
    ...(mismatchedRuntime ? { runtimeMessage: mismatchedRuntime } : {}),
    ...(mismatchedTrajectory ? { trajectoryMessage: mismatchedTrajectory } : {}),
  });
  return { callId, callMessageId, resultMessageId };
}

function produce(f: Fixture, artifactRevision: string | null = ARTIFACT_REVISION) {
  return f.service.produce({ sessionId: SESSION_ID, runId: RUN_ID, artifactRevision });
}

function persistedRows(database: DatabaseSync): Array<{
  source_kind: string;
  verdict: string;
  source_ref: string;
  artifact_revision: string;
}> {
  return database
    .prepare(
      `select source_kind, verdict, source_ref, artifact_revision
       from evidence_links where runtime_run_id = ? order by criterion_id`,
    )
    .all(RUN_ID) as Array<{
    source_kind: string;
    verdict: string;
    source_ref: string;
    artifact_revision: string;
  }>;
}

afterEach(async () => {
  timestampOffset = 0;
  while (roots.length) {
    const root = roots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("ToolOutcomeEvidenceService", () => {
  it("reads the frozen criteria from the production binding and evaluates supported entries", async () => {
    const f = await fixture([
      criterion("pnpm test"),
      {
        id: "criterion-artifact",
        statement: "The report artifact exists.",
        verifierKind: "artifact_exists",
        specJson: { path: "dist/report.txt" },
        mandatory: true,
      },
    ]);
    try {
      const binding = f.store.readBinding({ sessionId: SESSION_ID, runId: RUN_ID });
      expect(binding?.criteria).toHaveLength(2);
      expect(binding?.criteria).toMatchObject([
        {
          id: "criterion-command",
          goalId: f.goal.goal.id,
          verifierKind: "command_exit",
          revision: 1,
        },
        {
          id: "criterion-artifact",
          goalId: f.goal.goal.id,
          verifierKind: "artifact_exists",
          revision: 1,
        },
      ]);
      appendCommand(f.database, "pnpm test");
      expect(produce(f).map((result) => result.criterionId)).toEqual(["criterion-command"]);
    } finally {
      f.close();
    }
  });

  it("writes one idempotent passed row for a verified exit-zero command", async () => {
    const f = await fixture();
    try {
      appendCommand(f.database, "pnpm test");
      const first = produce(f);
      const second = produce(f);
      expect(first).toHaveLength(1);
      expect(first[0]).toMatchObject({ verifierKind: "command_exit", verdict: "passed" });
      expect(second).toEqual(first);
      expect(persistedRows(f.database)).toMatchObject([
        {
          source_kind: "tool_outcome",
          verdict: "passed",
          artifact_revision: ARTIFACT_REVISION,
        },
      ]);
      expect(f.database.prepare("pragma foreign_key_check").all()).toEqual([]);
    } finally {
      f.close();
    }
  });

  it("maps explicit failure, policy denial and missing identity to safe verdicts", async () => {
    const f = await fixture([
      criterion("pnpm test", "success"),
      criterion("pnpm lint", "failed"),
      criterion("pnpm deploy", "blocked"),
      criterion("pnpm typecheck", "missing"),
    ]);
    try {
      appendCommand(f.database, "pnpm test");
      appendCommand(f.database, "pnpm lint", {
        exitCode: 7,
        status: "failed",
        isError: true,
      });
      appendCommand(f.database, "pnpm deploy", {
        status: "denied",
        effect: "none",
        validation: "unverified",
        isError: true,
        includeTermination: false,
        codes: ["POLICY_DENIED"],
      });
      const results = produce(f);
      expect(results.map((result) => result.verdict)).toEqual([
        "passed",
        "failed",
        "blocked",
        "unknown",
      ]);
      expect(new Set(persistedRows(f.database).map((row) => row.verdict))).toEqual(
        new Set(["passed", "failed", "blocked", "unknown"]),
      );
    } finally {
      f.close();
    }
  });

  it("keeps cleanup or truncation uncertainty out of passing evidence", async () => {
    const f = await fixture();
    try {
      appendCommand(f.database, "pnpm test", {
        includeRecovery: true,
        codes: ["CLEANUP_UNCONFIRMED"],
      });
      expect(produce(f)[0]).toMatchObject({ verdict: "unknown" });
      expect(persistedRows(f.database)[0]).toMatchObject({ verdict: "unknown" });
    } finally {
      f.close();
    }
  });

  it("rejects unknown evidence kinds as malformed instead of trusting a cast", async () => {
    const f = await fixture();
    try {
      appendCommand(f.database, "pnpm test", {
        evidenceKind: "forged-evidence-kind" as ToolOutcomeEvidence["kind"],
      });
      expect(produce(f)[0]).toMatchObject({ verdict: "unknown" });
      expect(produce(f)[0]?.summary).toContain("malformed");
    } finally {
      f.close();
    }
  });

  it("rejects missing, duplicated or cross-bound runtime identity as unknown", async () => {
    const f = await fixture([
      criterion("missing-result", "missing-result"),
      criterion("wrong-call", "wrong-call"),
      criterion("forged-runtime", "forged-runtime"),
      criterion("missing-trajectory", "missing-trajectory"),
    ]);
    try {
      appendCommand(f.database, "missing-result", { omitResult: true });
      appendCommand(f.database, "wrong-call", { resultCallId: "different-call" });
      appendCommand(f.database, "forged-runtime", { mismatchResultRuntime: true });
      appendCommand(f.database, "missing-trajectory", { omitResultTrajectory: true });
      const results = produce(f);
      expect(results.map((result) => result.verdict)).toEqual([
        "unknown",
        "unknown",
        "unknown",
        "unknown",
      ]);
      expect(results.every((result) => !result.summary.includes("passed"))).toBe(true);
    } finally {
      f.close();
    }
  });

  it("does not emit evidence for another session, run or a non-Goal run", async () => {
    const f = await fixture();
    try {
      appendCommand(f.database, "pnpm test");
      expect(
        f.service.produce({
          sessionId: "other-session",
          runId: RUN_ID,
          artifactRevision: ARTIFACT_REVISION,
        }),
      ).toEqual([]);
      expect(
        f.service.produce({
          sessionId: SESSION_ID,
          runId: "other-run",
          artifactRevision: ARTIFACT_REVISION,
        }),
      ).toEqual([]);
      f.database
        .prepare(
          `insert into runtime_runs(id, session_id, status, source, created_at, updated_at)
           values ('plain-run', ?, 'completed', 'chat', ?, ?)`,
        )
        .run(SESSION_ID, NOW, NOW);
      expect(
        f.service.produce({
          sessionId: SESSION_ID,
          runId: "plain-run",
          artifactRevision: ARTIFACT_REVISION,
        }),
      ).toEqual([]);
    } finally {
      f.close();
    }
  });

  it("cannot pass without the durable final artifact revision", async () => {
    const f = await fixture();
    try {
      appendCommand(f.database, "pnpm test");
      f.database
        .prepare("delete from app_settings where key = ?")
        .run(finalArtifactRevisionSettingKey(RUN_ID));
      expect(produce(f)[0]).toMatchObject({ verdict: "unknown" });
      expect(
        f.database
          .prepare(
            `select artifact_revision from evidence_links
             where runtime_run_id = ? and verdict = 'unknown'`,
          )
          .all(RUN_ID),
      ).toEqual([{ artifact_revision: null }]);
      persistFinalArtifactRevision(f.database, RUN_ID, ARTIFACT_REVISION, new Date(NOW));
      expect(produce(f, "b".repeat(64))[0]).toMatchObject({ verdict: "unknown" });
      expect(persistedRows(f.database).every((row) => row.verdict !== "passed")).toBe(true);
    } finally {
      f.close();
    }
  });

  it("downgrades a superficially successful result after the Goal contract becomes stale", async () => {
    const f = await fixture();
    try {
      appendCommand(f.database, "pnpm test");
      f.goals.update(f.goal.goal.id, f.goal.goal.revision, {
        objective: "Changed objective revision.",
        constraints: [],
        acceptanceCriteria: f.goal.acceptanceCriteria.map((item) => ({
          id: item.id,
          statement: item.statement,
          verifierKind: item.verifierKind,
          specJson: item.specJson,
          mandatory: item.mandatory,
        })),
        budget: f.goal.budget,
      });
      const result = produce(f)[0];
      expect(result).toMatchObject({ verdict: "unknown" });
      expect(result?.summary).toContain("stale");
      expect(persistedRows(f.database)[0]).toMatchObject({ verdict: "unknown" });
    } finally {
      f.close();
    }
  });

  it("rejects conflicting idempotency content under forced concurrency", async () => {
    const f = await fixture();
    try {
      appendCommand(f.database, "pnpm test");
      const result = produce(f)[0];
      const existing = persistedRows(f.database)[0];
      if (!result || !existing) throw new Error("Expected persisted tool-outcome evidence.");
      const conflicting: ToolOutcomeEvidenceRecord = {
        goalId: f.goal.goal.id,
        criterionId: result.criterionId,
        criterionRevision: result.criterionRevision,
        sessionId: SESSION_ID,
        runId: RUN_ID,
        goalRevision: f.goal.goal.revision,
        acceptanceContractSha256: (
          f.database
            .prepare(
              "select acceptance_contract_sha256 from goal_run_links where runtime_run_id = ?",
            )
            .get(RUN_ID) as { acceptance_contract_sha256: string }
        ).acceptance_contract_sha256,
        sourceRef: existing.source_ref,
        artifactRevision: ARTIFACT_REVISION,
        verdict: "failed",
        summary: "conflict",
        createdAt: NOW,
      };
      expect(() => f.store.persist([conflicting])).toThrow(/conflicts/i);
    } finally {
      f.close();
    }
  });
});
