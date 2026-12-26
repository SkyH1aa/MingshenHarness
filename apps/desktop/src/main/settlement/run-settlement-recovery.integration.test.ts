import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatSendInput } from "../../shared/domain";
import { queuedPromptSettingKey } from "../../shared/queued-prompt";
import { ChatService } from "../chat/chat-service";
import { type QueuedPromptRuntime, QueuedPromptService } from "../chat/queued-prompt-service";
import { PermissionStore } from "../permissions/permission-store";
import { RuntimeService } from "../runtime/runtime-service";
import { SessionRetentionService } from "../sessions/session-retention-service";
import { SessionService } from "../sessions/session-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { createPlanSnapshot } from "../workbench/execution-evidence";
import { SqliteExecutionEvidenceStore } from "../workbench/sqlite-execution-evidence-store";
import { ProductionRunSettlementEffectObserver } from "./production-run-settlement-effect-observer";
import {
  type RunSettlementRecoveryInput,
  RunSettlementRecoveryService,
} from "./run-settlement-recovery-service";
import { type RunSettlementEffectObserver, RunSettlementService } from "./run-settlement-service";
import { SqliteRunSettlementStore } from "./sqlite-run-settlement-store";

const roots = new Set<string>();
const RETENTION_NOW = Date.parse("2026-12-06T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1_000;
const REQUEST_HASH = "a".repeat(64);
const LEGACY_SYNTHETIC_ACTIVITY_PREFIX =
  "Settlement cannot advance past tools: Tool activity exists without durable call and result evidence: ";
const LEGACY_SYNTHETIC_ACTIVITIES = ["context_compaction", "completion_decision"] as const;
const TERMINAL_RUNTIME_STATUSES = ["completed", "failed", "interrupted", "blocked_policy"] as const;
type TerminalRuntimeStatus = (typeof TERMINAL_RUNTIME_STATUSES)[number];
type SyntheticActivityKind = (typeof LEGACY_SYNTHETIC_ACTIVITIES)[number];
type SyntheticActivityVariant =
  | "normal-completed"
  | "normal-failed"
  | "recent-completed"
  | "recent-failed"
  | "completion-success"
  | "completion-failure";

const settledEffectObserver: RunSettlementEffectObserver = {
  observe: (_runId, domain) => ({
    state: "settled",
    refs: [`fixture:${domain}:settled`],
  }),
};

interface Framework {
  database: DatabaseSync;
  repository: Repository;
  runtime: RuntimeService;
  settlements: RunSettlementService;
}

interface PersistedQueue {
  version: number;
  items: Array<{
    text: string;
    attachments: Array<{
      name: string;
      mimeType: string;
      size: number;
      kind: string;
      dataUrl: string;
    }>;
    snapshot: Record<string, unknown>;
    dispatch?: {
      state: "sending" | "accepted";
      requestId: string;
      startedAt: string;
      acceptedAt?: string;
      runId?: string;
    };
  }>;
}

async function temporaryDatabase(prefix: string): Promise<{ root: string; path: string }> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.add(root);
  return { root, path: join(root, "recovery.sqlite") };
}

function framework(
  database: DatabaseSync,
  effectObserver: RunSettlementEffectObserver = settledEffectObserver,
): Framework {
  const repository = new Repository(database);
  return {
    database,
    repository,
    runtime: new RuntimeService(database, repository),
    settlements: new RunSettlementService(
      new SqliteRunSettlementStore(database),
      () => new Date(RETENTION_NOW),
      effectObserver,
    ),
  };
}

function createSession(repository: Repository, title: string) {
  return repository.insertSession({
    title,
    providerId: null,
    modelId: null,
    agentProfileId: "primary",
    agentMode: "code",
    workspacePath: null,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "request_approval",
    executionMode: "host",
    patchOnly: false,
  });
}

function queueRuntime(busy: boolean, acceptedRunId: string) {
  let currentBusy = busy;
  return {
    isSessionBusy: vi.fn(() => currentBusy),
    hasRunSince: vi.fn(() => false),
    send: vi.fn(async (_input: ChatSendInput) => ({ runId: acceptedRunId })),
    changed: vi.fn(),
    setBusy(next: boolean) {
      currentBusy = next;
    },
  } satisfies QueuedPromptRuntime & { setBusy(next: boolean): void };
}

function insertRuntimeEvent(
  database: DatabaseSync,
  sessionId: string,
  runId: string,
  type: string,
  payload: unknown,
  createdAt: string,
): void {
  const payloadJson = JSON.stringify(payload);
  const nextSeq = Number(
    (
      database
        .prepare("select coalesce(max(seq), 0) + 1 as seq from runtime_events where run_id = ?")
        .get(runId) as { seq: number }
    ).seq,
  );
  database
    .prepare(
      `insert into runtime_events(
        session_id, run_id, seq, type, payload_json, byte_size, created_at
      ) values(?,?,?,?,?,?,?)`,
    )
    .run(sessionId, runId, nextSeq, type, payloadJson, Buffer.byteLength(payloadJson), createdAt);
}

function activityPayload(sessionId: string, runId: string, activity: Record<string, unknown>) {
  return { type: "activity", sessionId, runId, activity };
}

function insertCompactionThroughMessage(
  database: DatabaseSync,
  sessionId: string,
  runId: string,
  createdAt: string,
) {
  const seq = Number(
    (
      database
        .prepare("select coalesce(max(seq), 0) + 1 as seq from messages where session_id = ?")
        .get(sessionId) as { seq: number }
    ).seq,
  );
  const throughId = `${runId}:history-through`;
  database
    .prepare(
      `insert into messages(id, session_id, seq, role, parts_json, created_at)
       values(?,?,?,?,?,?)`,
    )
    .run(throughId, sessionId, seq, "user", "[]", createdAt);
  return { throughId, throughSeq: seq };
}

function insertCompactionCheckpoint(
  database: DatabaseSync,
  sessionId: string,
  input: { throughId: string; throughSeq: number; startedAt: string; completedAt: string },
): void {
  const checkpointCreatedAt = new Date(Date.parse(input.startedAt) + 2).toISOString();
  const settingUpdatedAt = new Date(Date.parse(input.startedAt) + 3).toISOString();
  const checkpointId = `${sessionId}:checkpoint`;
  database
    .prepare(
      `insert into app_settings(key, value_json, updated_at)
       values(?,?,?)
       on conflict(key) do update set value_json = excluded.value_json,
         updated_at = excluded.updated_at`,
    )
    .run(
      `context.checkpoint.${sessionId}`,
      JSON.stringify({
        id: checkpointId,
        summary: "Recovered compaction summary",
        createdAt: checkpointCreatedAt,
        segments: [
          {
            id: checkpointId,
            summary: "Recovered compaction summary",
            createdAt: checkpointCreatedAt,
          },
        ],
        throughSeq: input.throughSeq,
        throughId: input.throughId,
      }),
      settingUpdatedAt,
    );
}

function insertCompactionActivity(
  database: DatabaseSync,
  sessionId: string,
  runId: string,
  variant: "normal-completed" | "normal-failed" | "recent-completed" | "recent-failed",
): void {
  const startedAt = new Date(RETENTION_NOW).toISOString();
  const completedAt = new Date(RETENTION_NOW + 5).toISOString();
  const recent = variant.startsWith("recent");
  const completed = variant.endsWith("completed");
  const through = insertCompactionThroughMessage(database, sessionId, runId, startedAt);
  const activityId = recent
    ? `${runId}:compaction:recent`
    : `${runId}:compaction:${through.throughId}`;
  const base = {
    id: activityId,
    sessionId,
    runId,
    toolName: "context_compaction",
    kind: "tool",
    fileChange: null,
  };
  insertRuntimeEvent(
    database,
    sessionId,
    runId,
    "activity",
    activityPayload(sessionId, runId, {
      ...base,
      title: recent ? "正在整理导入会话的最近历史" : "正在自动压缩上下文",
      detail: recent
        ? "正在对导入会话的最近历史生成一次有界摘要；部分更早记录可能不会进入模型上下文，原文仍保留在本地。"
        : "正在自动压缩上下文，可能需要几分钟。完成后将自动继续当前对话。",
      status: "running",
      startedAt,
      completedAt: null,
      durationMs: null,
    }),
    startedAt,
  );
  insertRuntimeEvent(
    database,
    sessionId,
    runId,
    "activity",
    activityPayload(sessionId, runId, {
      ...base,
      title: completed
        ? recent
          ? "最近历史摘要完成"
          : "上下文压缩完成"
        : recent
          ? "最近历史摘要未完成"
          : "上下文压缩未完成",
      detail: completed
        ? recent
          ? "原始记录仍保留在本地。"
          : "Test Provider / Test Model\n\n原始记录仍保留在本地。"
        : "Compression model request failed; original history remains unchanged.",
      status: completed ? "completed" : "failed",
      startedAt,
      completedAt,
      durationMs: 5,
    }),
    completedAt,
  );
  if (completed)
    insertCompactionCheckpoint(database, sessionId, {
      ...through,
      startedAt,
      completedAt,
    });
}

function completionDeliveryStatus(status: TerminalRuntimeStatus) {
  if (status === "completed") return "delivered";
  if (status === "failed") return "failed";
  if (status === "blocked_policy") return "blocked";
  return "unknown";
}

function insertCompletionDecisionActivity(
  database: DatabaseSync,
  sessionId: string,
  runId: string,
  variant: "completion-success" | "completion-failure",
  status: TerminalRuntimeStatus,
): void {
  const timestamp = new Date(RETENTION_NOW + 10).toISOString();
  if (variant === "completion-failure") {
    insertRuntimeEvent(
      database,
      sessionId,
      runId,
      "activity",
      activityPayload(sessionId, runId, {
        id: `${runId}:completion-decision-error`,
        sessionId,
        runId,
        toolName: "completion_decision",
        kind: "tool",
        title: "交付判定未能保存",
        detail: "判定服务发生错误。运行结果不会被标记为已交付，请检查本地运行日志。",
        status: "failed",
        startedAt: timestamp,
        completedAt: timestamp,
        durationMs: 0,
        fileChange: null,
      }),
      timestamp,
    );
    return;
  }

  const decisionId = `${runId}:completion-decision-row`;
  const deliveryStatus = completionDeliveryStatus(status);
  database
    .prepare(
      `insert into completion_decisions(
        id, runtime_run_id, session_id, goal_id, runtime_status, delivery_status,
        reason_code, criteria_snapshot_sha256, evidence_snapshot_json,
        unresolved_risks_json, artifact_revision, created_at
      ) values(?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      decisionId,
      runId,
      sessionId,
      null,
      status,
      deliveryStatus,
      "ACCEPTANCE_SATISFIED",
      "a".repeat(64),
      JSON.stringify({ schemaVersion: 1, criteria: [], teams: [] }),
      "[]",
      null,
      timestamp,
    );
  insertRuntimeEvent(
    database,
    sessionId,
    runId,
    "activity",
    activityPayload(sessionId, runId, {
      id: `${runId}:completion-decision`,
      sessionId,
      runId,
      toolName: "completion_decision",
      kind: "tool",
      title:
        deliveryStatus === "delivered"
          ? "交付判定：已验收"
          : deliveryStatus === "failed"
            ? "交付判定：失败"
            : deliveryStatus === "blocked"
              ? "交付判定：阻塞／证据不足"
              : "交付判定：未知",
      detail: `Receipt ${decisionId}; status=${deliveryStatus}; reason=ACCEPTANCE_SATISFIED; acceptance=0/0; team_members=0; unresolved_risks=0`,
      status: "completed",
      startedAt: timestamp,
      completedAt: timestamp,
      durationMs: 0,
      fileChange: null,
    }),
    timestamp,
  );
}

function insertProjectMemoryReceipt(
  database: DatabaseSync,
  sessionId: string,
  runId: string,
): void {
  const startedAt = new Date(RETENTION_NOW + 30).toISOString();
  const completedAt = new Date(RETENTION_NOW + 35).toISOString();
  insertRuntimeEvent(
    database,
    sessionId,
    runId,
    "activity",
    activityPayload(sessionId, runId, {
      id: `${runId}:diary`,
      sessionId,
      runId,
      toolName: "project_memory",
      kind: "tool",
      title: "已保存项目记忆",
      detail: "[来自记忆#m-123e4567-e89b-12d3-a456-426614174000] .harness-memory/memory.md",
      status: "completed",
      startedAt,
      completedAt,
      durationMs: null,
      fileChange: null,
    }),
    completedAt,
  );
}

function syntheticActivityVariant(
  activity: SyntheticActivityKind,
  status: TerminalRuntimeStatus,
): SyntheticActivityVariant {
  if (activity === "completion_decision")
    return status === "failed" || status === "blocked_policy"
      ? "completion-failure"
      : "completion-success";
  if (status === "completed") return "normal-completed";
  if (status === "failed") return "normal-failed";
  if (status === "interrupted") return "recent-completed";
  return "recent-failed";
}

function insertSyntheticActivity(
  database: DatabaseSync,
  sessionId: string,
  runId: string,
  activity: SyntheticActivityKind,
  variant: SyntheticActivityVariant,
  status: TerminalRuntimeStatus,
): void {
  if (activity === "context_compaction") {
    insertCompactionActivity(
      database,
      sessionId,
      runId,
      variant as "normal-completed" | "normal-failed" | "recent-completed" | "recent-failed",
    );
    return;
  }
  insertCompletionDecisionActivity(
    database,
    sessionId,
    runId,
    variant as "completion-success" | "completion-failure",
    status,
  );
}

function insertPendingToolCall(database: DatabaseSync, sessionId: string, runId: string): void {
  const timestamp = new Date(RETENTION_NOW + 20).toISOString();
  insertRuntimeEvent(
    database,
    sessionId,
    runId,
    "assistant_message",
    {
      type: "assistant_message",
      sessionId,
      runId,
      message: {
        id: `${runId}:pending-command-message`,
        sessionId,
        seq: 1,
        role: "assistant",
        parts: [
          {
            type: "tool_call",
            callId: "pending-command",
            name: "run_command",
            arguments: JSON.stringify({ command: "git status --short" }),
            status: "pending",
          },
        ],
        createdAt: timestamp,
      },
    },
    timestamp,
  );
}

function recoveryInput(
  framework: Omit<Framework, "settlements">,
  queue: QueuedPromptService,
): RunSettlementRecoveryInput {
  return {
    getRun: (runId) => {
      try {
        return framework.runtime.getRun(runId);
      } catch {
        return null;
      }
    },
    setSessionTerminal: (sessionId, status) => {
      if (framework.repository.getSession(sessionId))
        framework.repository.updateSession(sessionId, { status });
    },
    inspectQueue: (sessionId) => queue.inspectHeadDispatch(sessionId),
    cleanupAcceptedQueue: (sessionId, expectedRunId) =>
      queue.cleanupAcceptedHeadDispatch(sessionId, expectedRunId),
  };
}

function persistedQueue(repository: Repository, sessionId: string): PersistedQueue {
  const value = repository.getSetting(queuedPromptSettingKey(sessionId));
  return structuredClone(value) as PersistedQueue;
}

afterEach(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
  roots.clear();
});

describe("run settlement recovery integration", () => {
  it.each(["pending", "in_progress", "missing", "unfinished-tool", "other-reason"] as const)(
    "rechecks an unclaimed plan after restart (%s)",
    async (scenario) => {
      const { path } = await temporaryDatabase("mingshen-unclaimed-plan-");
      let database = openDatabase(path);
      let queue: QueuedPromptService | undefined;
      try {
        const initial = framework(database);
        const session = createSession(initial.repository, "Unstarted steps");
        const { runId } = initial.runtime.admitTurn({
          sessionId: session.id,
          idempotencyKey: "unclaimed-plan",
          requestHash: REQUEST_HASH,
          source: "integration-test",
        });
        initial.repository.appendMessage({
          sessionId: session.id,
          role: "user",
          parts: [{ type: "text", text: "Prepare a report." }],
        });
        const history = initial.repository.getMessages(session.id);
        const store = new SqliteExecutionEvidenceStore(database);
        const createdAt = new Date().toISOString();
        for (const revision of [0, 1]) {
          if (revision === 1 && scenario === "missing") break;
          const snapshot = store.insertPlanSnapshot(
            createPlanSnapshot({
              id: `snapshot-${revision}`,
              sessionId: session.id,
              generation: 1,
              revision,
              createdAt,
              steps:
                revision === 0
                  ? []
                  : ["review", "report"].map((id, index) => ({
                      id,
                      content: `Prepare ${id}`,
                      status: index === 0 && scenario === "in_progress" ? "in_progress" : "pending",
                      priority: "medium",
                      dependsOn: index === 0 ? [] : ["review"],
                      updatedAt: createdAt,
                    })),
            }),
          );
          store.insertRunPlanBinding({
            id: `binding-${revision}`,
            runId,
            ownerSessionId: session.id,
            snapshotId: snapshot.id,
            reason: revision ? "agent_update_todos" : "run_admission",
            createdAt,
          });
        }
        const previous = initial.settlements.advanceThrough(runId, "team_settled");
        initial.settlements.markNeedsReconciliation({
          runId,
          expectedRevision: previous.revision,
          reason:
            scenario === "other-reason"
              ? "Unrelated blocker"
              : `Settlement cannot advance past claims: Run ${runId} is plan-bound but has no terminal claims.`,
        });
        if (scenario === "unfinished-tool") insertPendingToolCall(database, session.id, runId);
        initial.runtime.transitionRun(runId, "failed", "Plan cleanup failed.");
        database.close();
        database = openDatabase(path);
        const restarted = framework(
          database,
          new ProductionRunSettlementEffectObserver(database, {
            runCleanupState: () => "clear",
          }),
        );
        const runtime = queueRuntime(false, "unused");
        queue = new QueuedPromptService(restarted.repository, runtime);
        const recovery = new RunSettlementRecoveryService(database, restarted.settlements);
        const input = recoveryInput(restarted, queue);
        const shouldRecover = scenario === "pending";
        expect(recovery.recover(input)).toMatchObject({
          settled: shouldRecover ? 1 : 0,
          needsReconciliation: shouldRecover ? 0 : 1,
        });
        expect(restarted.settlements.get(runId)).toMatchObject({
          phase: shouldRecover ? "queue_settled" : "team_settled",
          reconciliationState: shouldRecover ? "settled" : "needs_reconciliation",
        });
        expect(restarted.runtime.getRun(runId).status).toBe("failed");
        expect(restarted.repository.getMessages(session.id)).toEqual(history);
        expect(recovery.recover(input).settled).toBe(0);
        expect(runtime.send).not.toHaveBeenCalled();
      } finally {
        queue?.dispose();
        database.close();
      }
    },
  );

  it("recovers a native project-memory receipt after restart without changing history", async () => {
    const { path } = await temporaryDatabase("mingshen-settlement-memory-receipt-");
    let database: DatabaseSync | null = openDatabase(path);
    let queue: QueuedPromptService | null = null;
    try {
      const initial = framework(
        database,
        new ProductionRunSettlementEffectObserver(database, {
          runCleanupState: () => "clear",
        }),
      );
      const session = createSession(initial.repository, "Legacy project-memory recovery");
      const accepted = initial.runtime.admitTurn({
        sessionId: session.id,
        idempotencyKey: "legacy-project-memory-receipt",
        requestHash: REQUEST_HASH,
        source: "integration-test",
      });
      initial.repository.appendMessage({
        sessionId: session.id,
        role: "user",
        parts: [{ type: "text", text: "Keep this completed conversation." }],
      });
      initial.repository.appendMessage({
        sessionId: session.id,
        role: "assistant",
        parts: [{ type: "text", text: "The answer remains available after recovery." }],
      });
      initial.runtime.transitionRun(accepted.runId, "failed", "Legacy cleanup receipt failed.");
      initial.repository.updateSession(session.id, { status: "running" });
      insertProjectMemoryReceipt(database, session.id, accepted.runId);
      const messagesBefore = initial.repository.getMessages(session.id);

      const settlement = initial.settlements.get(accepted.runId);
      if (!settlement) throw new Error("Expected the Runtime to have a settlement record.");
      initial.settlements.markNeedsReconciliation({
        runId: accepted.runId,
        expectedRevision: settlement.revision,
        reason: `${LEGACY_SYNTHETIC_ACTIVITY_PREFIX}project_memory`,
      });
      const blocked = initial.settlements.get(accepted.runId);
      if (!blocked) throw new Error("Expected the blocked settlement record.");
      expect(blocked).toMatchObject({
        phase: "pending_effects",
        reconciliationState: "needs_reconciliation",
        intendedTerminalStatus: "pending",
      });
      expect(initial.repository.getSession(session.id)?.status).toBe("running");

      database.close();
      database = openDatabase(path);
      const restarted = framework(
        database,
        new ProductionRunSettlementEffectObserver(database, {
          runCleanupState: () => "clear",
        }),
      );
      queue = new QueuedPromptService(
        restarted.repository,
        queueRuntime(false, "unused-accepted-run"),
      );
      const recovery = new RunSettlementRecoveryService(restarted.database, restarted.settlements);

      expect(recovery.recover(recoveryInput(restarted, queue))).toMatchObject({
        candidates: 1,
        settled: 1,
        needsReconciliation: 0,
      });
      const recovered = restarted.settlements.get(accepted.runId);
      expect(recovered).toMatchObject({
        phase: "queue_settled",
        reconciliationState: "settled",
        intendedTerminalStatus: "failed",
        lastReconciledAt: expect.any(String),
      });
      expect(restarted.runtime.getRun(accepted.runId)).toMatchObject({
        status: "failed",
        terminalReason: "Legacy cleanup receipt failed.",
      });
      expect(restarted.repository.getSession(session.id)?.status).toBe("error");
      expect(restarted.repository.getMessages(session.id)).toEqual(messagesBefore);

      expect(recovery.recover(recoveryInput(restarted, queue))).toMatchObject({
        candidates: 0,
        settled: 0,
        needsReconciliation: 0,
      });
      expect(restarted.settlements.get(accepted.runId)).toEqual(recovered);
    } finally {
      queue?.dispose();
      if (database) database.close();
    }
  });

  it("keeps the project-memory blocker when the host receipt is missing", async () => {
    const { path } = await temporaryDatabase("mingshen-settlement-memory-missing-");
    const database = openDatabase(path);
    let queue: QueuedPromptService | null = null;
    try {
      const current = framework(
        database,
        new ProductionRunSettlementEffectObserver(database, {
          runCleanupState: () => "clear",
        }),
      );
      const session = createSession(current.repository, "Missing project-memory receipt");
      const accepted = current.runtime.admitTurn({
        sessionId: session.id,
        idempotencyKey: "legacy-project-memory-missing",
        requestHash: REQUEST_HASH,
        source: "integration-test",
      });
      current.runtime.transitionRun(accepted.runId, "failed", "Legacy cleanup receipt failed.");
      current.repository.updateSession(session.id, { status: "running" });

      const settlement = current.settlements.get(accepted.runId);
      if (!settlement) throw new Error("Expected the Runtime to have a settlement record.");
      current.settlements.markNeedsReconciliation({
        runId: accepted.runId,
        expectedRevision: settlement.revision,
        reason: `${LEGACY_SYNTHETIC_ACTIVITY_PREFIX}project_memory`,
      });
      const blocked = current.settlements.get(accepted.runId);
      if (!blocked) throw new Error("Expected the blocked settlement record.");
      queue = new QueuedPromptService(
        current.repository,
        queueRuntime(false, "unused-accepted-run"),
      );
      const recovery = new RunSettlementRecoveryService(database, current.settlements);

      expect(recovery.recover(recoveryInput(current, queue))).toMatchObject({
        candidates: 1,
        settled: 0,
        needsReconciliation: 1,
      });
      expect(current.settlements.get(accepted.runId)).toEqual(blocked);
      expect(current.runtime.getRun(accepted.runId).status).toBe("failed");
      expect(current.repository.getSession(session.id)?.status).toBe("error");
    } finally {
      queue?.dispose();
      database.close();
    }
  });

  it("keeps a project-memory receipt blocked when a real tool effect is unresolved", async () => {
    const { path } = await temporaryDatabase("mingshen-settlement-memory-tool-effect-");
    const database = openDatabase(path);
    let queue: QueuedPromptService | null = null;
    try {
      const current = framework(
        database,
        new ProductionRunSettlementEffectObserver(database, {
          runCleanupState: () => "clear",
        }),
      );
      const session = createSession(current.repository, "Project memory with unresolved tool");
      const accepted = current.runtime.admitTurn({
        sessionId: session.id,
        idempotencyKey: "legacy-project-memory-with-tool",
        requestHash: REQUEST_HASH,
        source: "integration-test",
      });
      current.runtime.transitionRun(accepted.runId, "failed", "Legacy cleanup receipt failed.");
      current.repository.updateSession(session.id, { status: "running" });
      insertProjectMemoryReceipt(database, session.id, accepted.runId);
      insertPendingToolCall(database, session.id, accepted.runId);

      const settlement = current.settlements.get(accepted.runId);
      if (!settlement) throw new Error("Expected the Runtime to have a settlement record.");
      current.settlements.markNeedsReconciliation({
        runId: accepted.runId,
        expectedRevision: settlement.revision,
        reason: `${LEGACY_SYNTHETIC_ACTIVITY_PREFIX}project_memory`,
      });
      const blocked = current.settlements.get(accepted.runId);
      if (!blocked) throw new Error("Expected the blocked settlement record.");
      queue = new QueuedPromptService(
        current.repository,
        queueRuntime(false, "unused-accepted-run"),
      );
      const recovery = new RunSettlementRecoveryService(database, current.settlements);

      expect(recovery.recover(recoveryInput(current, queue))).toMatchObject({
        candidates: 1,
        settled: 0,
        needsReconciliation: 1,
      });
      expect(current.settlements.get(accepted.runId)).toEqual(blocked);
      expect(current.runtime.getRun(accepted.runId).status).toBe("failed");
      expect(current.repository.getSession(session.id)?.status).toBe("error");
    } finally {
      queue?.dispose();
      database.close();
    }
  });

  for (const activity of LEGACY_SYNTHETIC_ACTIVITIES) {
    for (const status of TERMINAL_RUNTIME_STATUSES) {
      const variant = syntheticActivityVariant(activity, status);
      it(`recovers a real ${variant} ${activity} blocker and preserves ${status}`, async () => {
        const { path } = await temporaryDatabase(`mingshen-settlement-${activity}-${status}-`);
        let database: DatabaseSync | null = openDatabase(path);
        let queue: QueuedPromptService | null = null;
        try {
          const initial = framework(
            database,
            new ProductionRunSettlementEffectObserver(database, {
              runCleanupState: () => "clear",
            }),
          );
          const session = createSession(initial.repository, `Legacy ${activity} recovery`);
          const accepted = initial.runtime.admitTurn({
            sessionId: session.id,
            idempotencyKey: `legacy-${activity}-${status}`,
            requestHash: REQUEST_HASH,
            source: "integration-test",
          });
          initial.runtime.transitionRun(accepted.runId, status, `Legacy ${status} terminal run.`);
          insertSyntheticActivity(database, session.id, accepted.runId, activity, variant, status);

          const settlement = initial.settlements.get(accepted.runId);
          if (!settlement) throw new Error("Expected the Runtime to have a settlement record.");
          initial.settlements.markNeedsReconciliation({
            runId: accepted.runId,
            expectedRevision: settlement.revision,
            reason: `${LEGACY_SYNTHETIC_ACTIVITY_PREFIX}${activity}`,
          });

          database.close();
          database = openDatabase(path);
          const restarted = framework(
            database,
            new ProductionRunSettlementEffectObserver(database, {
              runCleanupState: () => "clear",
            }),
          );
          expect(restarted.runtime.getRun(accepted.runId).status).toBe(status);
          queue = new QueuedPromptService(
            restarted.repository,
            queueRuntime(false, "unused-accepted-run"),
          );
          const recovery = new RunSettlementRecoveryService(
            restarted.database,
            restarted.settlements,
          );

          expect(recovery.recover(recoveryInput(restarted, queue))).toMatchObject({
            candidates: 1,
            settled: 1,
            needsReconciliation: 0,
          });
          expect(restarted.settlements.get(accepted.runId)).toMatchObject({
            phase: "queue_settled",
            reconciliationState: "settled",
            intendedTerminalStatus: status,
            lastReconciledAt: expect.any(String),
          });
          expect(restarted.repository.getSession(session.id)?.status).toBe(
            status === "completed" ? "idle" : status === "interrupted" ? "interrupted" : "error",
          );
        } finally {
          queue?.dispose();
          if (database) database.close();
        }
      });
    }
  }

  it("keeps a real synthetic activity blocker when a durable tool effect is unresolved", async () => {
    const { path } = await temporaryDatabase("mingshen-settlement-synthetic-unsettled-effect-");
    const database = openDatabase(path);
    let queue: QueuedPromptService | null = null;
    try {
      const current = framework(
        database,
        new ProductionRunSettlementEffectObserver(database, {
          runCleanupState: () => "clear",
        }),
      );
      const session = createSession(current.repository, "Unsettled synthetic recovery");
      const accepted = current.runtime.admitTurn({
        sessionId: session.id,
        idempotencyKey: "synthetic-with-unsettled-tool",
        requestHash: REQUEST_HASH,
        source: "integration-test",
      });
      current.runtime.transitionRun(accepted.runId, "completed", "Runtime completed.");
      insertCompactionActivity(database, session.id, accepted.runId, "normal-completed");
      insertPendingToolCall(database, session.id, accepted.runId);

      const settlement = current.settlements.get(accepted.runId);
      if (!settlement) throw new Error("Expected the Runtime to have a settlement record.");
      current.settlements.markNeedsReconciliation({
        runId: accepted.runId,
        expectedRevision: settlement.revision,
        reason: `${LEGACY_SYNTHETIC_ACTIVITY_PREFIX}context_compaction`,
      });
      const blocked = current.settlements.get(accepted.runId);
      if (!blocked) throw new Error("Expected the blocked settlement record.");
      queue = new QueuedPromptService(
        current.repository,
        queueRuntime(false, "unused-accepted-run"),
      );
      const recovery = new RunSettlementRecoveryService(database, current.settlements);

      expect(recovery.recover(recoveryInput(current, queue))).toMatchObject({
        candidates: 1,
        settled: 0,
        needsReconciliation: 1,
      });
      expect(current.settlements.get(accepted.runId)).toEqual(blocked);
      expect(current.runtime.getRun(accepted.runId).status).toBe("completed");
      expect(current.repository.getSession(session.id)?.status).toBe("error");
    } finally {
      queue?.dispose();
      database.close();
    }
  });

  it("auto-recovers the exact legacy model_retry failure after rechecking effects", async () => {
    const { path } = await temporaryDatabase("mingshen-settlement-retry-legacy-");
    let database: DatabaseSync | null = openDatabase(path);
    let queue: QueuedPromptService | null = null;
    try {
      const initial = framework(
        database,
        new ProductionRunSettlementEffectObserver(database, {
          runCleanupState: () => "clear",
        }),
      );
      const session = createSession(initial.repository, "Failed retry recovery");
      const accepted = initial.runtime.admitTurn({
        sessionId: session.id,
        idempotencyKey: "legacy-model-retry-blocker",
        requestHash: REQUEST_HASH,
        source: "integration-test",
      });
      initial.runtime.transitionRun(accepted.runId, "failed", "Provider request timed out.");
      initial.repository.updateSession(session.id, { status: "error" });

      const startedAt = new Date(RETENTION_NOW).toISOString();
      const completedAt = new Date(RETENTION_NOW + 1_000).toISOString();
      const activities = [
        {
          id: `${accepted.runId}:partial-write-call`,
          sessionId: session.id,
          runId: accepted.runId,
          toolName: "write_file",
          kind: "edit",
          title: "准备编辑 unfinished.txt",
          detail: "正在接收修改内容",
          status: "running",
          startedAt,
          completedAt: null,
          durationMs: null,
          fileChange: {
            path: "unfinished.txt",
            changeType: "modified",
            additions: 0,
            deletions: 0,
          },
        },
        {
          id: `${accepted.runId}:partial-write-call`,
          sessionId: session.id,
          runId: accepted.runId,
          toolName: "write_file",
          kind: "tool",
          title: "Incomplete tool request discarded",
          detail: "Not executed; the model request did not complete.",
          status: "failed",
          startedAt,
          completedAt,
          durationMs: null,
          fileChange: null,
        },
        {
          id: `${accepted.runId}:retry:0`,
          sessionId: session.id,
          runId: accepted.runId,
          toolName: "model_retry",
          kind: "tool",
          title: "Automatic retry stopped",
          detail: "Provider request timed out.",
          status: "failed",
          startedAt,
          completedAt,
          durationMs: null,
          fileChange: null,
        },
      ];
      activities.forEach((activity, index) => {
        const payload = JSON.stringify({
          type: "activity",
          sessionId: session.id,
          runId: accepted.runId,
          activity,
        });
        initial.database
          .prepare(
            `insert into runtime_events(
              session_id, run_id, seq, type, payload_json, byte_size, created_at
            ) values(?,?,?,?,?,?,?)`,
          )
          .run(
            session.id,
            accepted.runId,
            index + 2,
            "activity",
            payload,
            Buffer.byteLength(payload),
            completedAt,
          );
      });

      const legacy = initial.settlements.get(accepted.runId);
      if (!legacy) throw new Error("Expected the failed Runtime to have a settlement record.");
      initial.settlements.markNeedsReconciliation({
        runId: accepted.runId,
        expectedRevision: legacy.revision,
        reason:
          "Settlement cannot advance past tools: Tool activity exists without durable call and result evidence: write_file, model_retry",
      });

      database.close();
      database = openDatabase(path);
      const restarted = framework(
        database,
        new ProductionRunSettlementEffectObserver(database, {
          runCleanupState: () => "clear",
        }),
      );
      expect(restarted.runtime.getRun(accepted.runId)).toMatchObject({
        status: "failed",
        terminalReason: "Provider request timed out.",
      });

      queue = new QueuedPromptService(
        restarted.repository,
        queueRuntime(false, "unused-accepted-run"),
      );
      const recovery = new RunSettlementRecoveryService(restarted.database, restarted.settlements);
      expect(recovery.recover(recoveryInput(restarted, queue))).toMatchObject({
        candidates: 1,
        settled: 1,
        needsReconciliation: 0,
      });
      expect(restarted.settlements.get(accepted.runId)).toMatchObject({
        phase: "queue_settled",
        reconciliationState: "settled",
        intendedTerminalStatus: "failed",
        lastReconciledAt: expect.any(String),
      });
      expect(restarted.settlements.listIncomplete({ sessionId: session.id })).toEqual([]);
      expect(restarted.repository.getSession(session.id)?.status).toBe("error");
    } finally {
      queue?.dispose();
      if (database) database.close();
    }
  });

  it("keeps the legacy retry blocker locked when a real tool effect is still unresolved", async () => {
    const { path } = await temporaryDatabase("mingshen-settlement-retry-effect-");
    const database = openDatabase(path);
    let queue: QueuedPromptService | null = null;
    try {
      const initial = framework(
        database,
        new ProductionRunSettlementEffectObserver(database, {
          runCleanupState: () => "clear",
        }),
      );
      const session = createSession(initial.repository, "Unresolved effect recovery");
      const accepted = initial.runtime.admitTurn({
        sessionId: session.id,
        idempotencyKey: "legacy-retry-with-tool-effect",
        requestHash: REQUEST_HASH,
        source: "integration-test",
      });
      initial.runtime.transitionRun(accepted.runId, "failed", "Provider request timed out.");
      initial.repository.updateSession(session.id, { status: "error" });

      const createdAt = new Date(RETENTION_NOW).toISOString();
      const payload = JSON.stringify({
        type: "activity",
        sessionId: session.id,
        runId: accepted.runId,
        activity: {
          id: `${accepted.runId}:file-write`,
          sessionId: session.id,
          runId: accepted.runId,
          toolName: "write_file",
          kind: "tool",
          title: "Writing file",
          detail: "Workspace write was started.",
          status: "running",
          startedAt: createdAt,
          completedAt: null,
          durationMs: null,
          fileChange: null,
        },
      });
      database
        .prepare(
          `insert into runtime_events(
            session_id, run_id, seq, type, payload_json, byte_size, created_at
          ) values(?,?,?,?,?,?,?)`,
        )
        .run(
          session.id,
          accepted.runId,
          2,
          "activity",
          payload,
          Buffer.byteLength(payload),
          createdAt,
        );

      const settlement = initial.settlements.get(accepted.runId);
      if (!settlement) throw new Error("Expected the failed Runtime to have a settlement record.");
      initial.settlements.markNeedsReconciliation({
        runId: accepted.runId,
        expectedRevision: settlement.revision,
        reason:
          "Settlement cannot advance past tools: Tool activity exists without durable call and result evidence: model_retry",
      });

      queue = new QueuedPromptService(
        initial.repository,
        queueRuntime(false, "unused-accepted-run"),
      );
      const recovery = new RunSettlementRecoveryService(database, initial.settlements);
      expect(recovery.recover(recoveryInput(initial, queue))).toMatchObject({
        candidates: 1,
        settled: 0,
        needsReconciliation: 1,
      });
      expect(initial.settlements.get(accepted.runId)).toMatchObject({
        reconciliationState: "needs_reconciliation",
        phase: "pending_effects",
      });
      expect(initial.repository.getSession(session.id)?.status).toBe("error");
    } finally {
      queue?.dispose();
      database.close();
    }
  });

  it("keeps a restarted Runtime blocked until explicit reconciliation survives another restart", async () => {
    const { path } = await temporaryDatabase("mingshen-settlement-restart-");
    let database: DatabaseSync | null = openDatabase(path);
    try {
      const blockedEffectObserver: RunSettlementEffectObserver = {
        observe: () => ({
          state: "blocked",
          blocker: "Restart left a tool dispatch without a durable result.",
        }),
      };
      const initial = framework(database, blockedEffectObserver);
      const session = createSession(initial.repository, "Restart recovery");
      const accepted = initial.runtime.admitTurn({
        sessionId: session.id,
        idempotencyKey: "restart-recovery",
        requestHash: REQUEST_HASH,
        source: "integration-test",
      });
      initial.repository.updateSession(session.id, { status: "running" });
      expect(initial.settlements.get(accepted.runId)).toMatchObject({
        phase: "pending_effects",
        reconciliationState: "active",
        lastReconciledAt: null,
      });

      database.close();
      database = openDatabase(path);
      const reopened = framework(database, blockedEffectObserver);
      expect(reopened.runtime.recoverInterruptedRuns()).toBe(1);
      expect(reopened.runtime.getRun(accepted.runId).status).toBe("interrupted");
      reopened.repository.recoverInterruptedRuns(
        new Set(
          reopened.settlements
            .listIncomplete({ limit: 1_000 })
            .map((settlement) => settlement.sessionId),
        ),
      );
      expect(reopened.repository.getSession(session.id)?.status).toBe("running");

      const queue = new QueuedPromptService(
        reopened.repository,
        queueRuntime(false, "unused-accepted-run"),
      );
      const recovery = new RunSettlementRecoveryService(reopened.database, reopened.settlements);
      expect(recovery.recover(recoveryInput(reopened, queue))).toMatchObject({
        candidates: 1,
        settled: 0,
        needsReconciliation: 1,
      });
      expect(reopened.settlements.get(accepted.runId)).toMatchObject({
        phase: "pending_effects",
        reconciliationState: "needs_reconciliation",
        reconciliationReason: expect.stringContaining("without a durable result"),
        intendedTerminalStatus: "pending",
        revision: 2,
      });
      expect(reopened.repository.getSession(session.id)?.status).toBe("error");
      queue.dispose();

      database.close();
      database = openDatabase(path);
      const restored = framework(database, blockedEffectObserver);
      const restoredQueue = new QueuedPromptService(
        restored.repository,
        queueRuntime(false, "unused-accepted-run"),
      );
      const restoredRecovery = new RunSettlementRecoveryService(
        restored.database,
        restored.settlements,
      );
      expect(restoredRecovery.recover(recoveryInput(restored, restoredQueue))).toMatchObject({
        candidates: 1,
        settled: 0,
        needsReconciliation: 1,
      });
      expect(restored.settlements.get(accepted.runId)).toMatchObject({
        reconciliationState: "needs_reconciliation",
        revision: 2,
      });
      expect(restored.repository.getSession(session.id)?.status).toBe("error");
      restoredQueue.dispose();
    } finally {
      if (database) database.close();
    }
  });

  it("preserves an accepted queue receipt with a different run id and never replays it", async () => {
    const { path } = await temporaryDatabase("mingshen-settlement-queue-");
    let database: DatabaseSync | null = openDatabase(path);
    try {
      const initial = framework(database);
      const session = createSession(initial.repository, "Queue recovery");
      const admitted = initial.runtime.admitTurn({
        sessionId: session.id,
        idempotencyKey: "queue-recovery",
        requestHash: REQUEST_HASH,
        source: "integration-test",
      });
      initial.runtime.transitionRun(
        admitted.runId,
        "completed",
        "Integration-test Runtime completed.",
      );
      initial.settlements.advanceThrough(admitted.runId, "checkpoint_settled");

      const acceptingRuntime = queueRuntime(true, "accepted-queue-run");
      const acceptingQueue = new QueuedPromptService(initial.repository, acceptingRuntime);
      acceptingQueue.runStarted(session.id, "preceding-run");
      const queued = acceptingQueue.add({
        sessionId: session.id,
        text: "Persist exactly once",
        attachments: [
          {
            name: "receipt.txt",
            mimeType: "text/plain",
            size: 4,
            kind: "file",
            dataUrl: "data:text/plain;base64,AAECAw==",
          },
        ],
      });
      acceptingRuntime.setBusy(false);
      await expect(acceptingQueue.continue(session.id, queued.id)).resolves.toMatchObject({
        itemId: queued.id,
        runId: "accepted-queue-run",
      });
      expect(acceptingRuntime.send).toHaveBeenCalledOnce();
      const original = persistedQueue(initial.repository, session.id);
      expect(original.items[0]).toMatchObject({
        text: "Persist exactly once",
        attachments: [
          {
            name: "receipt.txt",
            dataUrl: "data:text/plain;base64,AAECAw==",
          },
        ],
        snapshot: {
          agentProfileId: "primary",
          permissionMode: "request_approval",
        },
        dispatch: {
          state: "accepted",
          runId: "accepted-queue-run",
        },
      });
      expect(original.items[0]?.dispatch?.runId).not.toBe(admitted.runId);
      acceptingQueue.dispose();

      database.close();
      database = openDatabase(path);
      const reopened = framework(database);
      const restartedRuntime = queueRuntime(false, "must-not-send");
      const restartedQueue = new QueuedPromptService(reopened.repository, restartedRuntime);
      const recovery = new RunSettlementRecoveryService(reopened.database, reopened.settlements);
      expect(recovery.recover(recoveryInput(reopened, restartedQueue))).toMatchObject({
        candidates: 1,
        settled: 0,
        needsReconciliation: 1,
      });
      expect(reopened.settlements.get(admitted.runId)).toMatchObject({
        phase: "session_settled",
        reconciliationState: "needs_reconciliation",
        intendedTerminalStatus: "completed",
      });
      expect(reopened.repository.getSession(session.id)?.status).toBe("error");
      expect(persistedQueue(reopened.repository, session.id)).toEqual(original);
      expect(restartedQueue.inspectHeadDispatch(session.id)).toMatchObject({
        state: "dispatch_accepted",
        runId: "accepted-queue-run",
        itemId: queued.id,
      });
      await expect(restartedQueue.continue(session.id, queued.id)).rejects.toThrow(
        "派发结果尚未确认",
      );
      expect(restartedRuntime.send).not.toHaveBeenCalled();
      const firstRecoveryRevision = reopened.settlements.get(admitted.runId)?.revision;
      restartedQueue.dispose();

      database.close();
      database = openDatabase(path);
      const restored = framework(database);
      const restoredRuntime = queueRuntime(false, "must-not-send");
      const restoredQueue = new QueuedPromptService(restored.repository, restoredRuntime);
      const restoredRecovery = new RunSettlementRecoveryService(
        restored.database,
        restored.settlements,
      );
      expect(restoredRecovery.recover(recoveryInput(restored, restoredQueue))).toMatchObject({
        candidates: 1,
        settled: 0,
        needsReconciliation: 1,
      });
      expect(restored.settlements.get(admitted.runId)?.revision).toBe(firstRecoveryRevision);
      expect(restored.repository.getSession(session.id)?.status).toBe("error");
      expect(persistedQueue(restored.repository, session.id)).toEqual(original);
      expect(restoredQueue.inspectHeadDispatch(session.id).state).toBe("dispatch_accepted");
      expect(restoredRuntime.send).not.toHaveBeenCalled();
      restoredQueue.dispose();
    } finally {
      if (database) database.close();
    }
  });

  it("blocks direct deletion and retention until the persisted settlement is complete", async () => {
    const { path } = await temporaryDatabase("mingshen-settlement-retention-");
    const database: DatabaseSync | null = openDatabase(path);
    let retention: SessionRetentionService | null = null;
    let chat: ChatService | null = null;
    let queue: QueuedPromptService | null = null;
    try {
      const current = framework(database);
      const direct = createSession(current.repository, "Direct deletion guard");
      const retained = createSession(current.repository, "Retention guard");
      const directRun = current.runtime.admitTurn({
        sessionId: direct.id,
        idempotencyKey: "direct-deletion",
        requestHash: REQUEST_HASH,
        source: "integration-test",
      });
      const retainedRun = current.runtime.admitTurn({
        sessionId: retained.id,
        idempotencyKey: "retention-deletion",
        requestHash: REQUEST_HASH,
        source: "integration-test",
      });
      current.settlements.advanceThrough(directRun.runId, "checkpoint_settled");
      current.settlements.advanceThrough(retainedRun.runId, "checkpoint_settled");
      current.runtime.transitionRun(
        directRun.runId,
        "completed",
        "Direct deletion integration run completed.",
      );
      current.runtime.transitionRun(
        retainedRun.runId,
        "completed",
        "Retention integration run completed.",
      );
      const old = new Date(RETENTION_NOW - 60 * DAY_MS).toISOString();
      current.database
        .prepare("update sessions set status = 'idle', last_opened_at = ? where id in (?, ?)")
        .run(old, direct.id, retained.id);

      const sessions = new SessionService(
        current.repository,
        undefined,
        undefined,
        (sessionId) => current.settlements.listIncomplete({ sessionId, limit: 1 }).length === 0,
      );
      expect(() => sessions.remove(direct.id)).toThrow("未完成的运行结算");
      expect(() => sessions.remove(retained.id)).toThrow("未完成的运行结算");

      chat = new ChatService({
        repository: current.repository,
        runSettlementService: current.settlements,
        approvalBroker: { cancelSession: vi.fn() },
        questionBroker: { cancelSession: vi.fn() },
        permissions: new PermissionStore(),
        emit: vi.fn(),
      } as unknown as ConstructorParameters<typeof ChatService>[0]);
      retention = new SessionRetentionService(current.repository, chat);
      retention.configure({ days: 30 });
      await retention.sweep(RETENTION_NOW);
      expect(current.repository.getSession(direct.id)).not.toBeNull();
      expect(current.repository.getSession(retained.id)).not.toBeNull();

      queue = new QueuedPromptService(
        current.repository,
        queueRuntime(false, "unused-accepted-run"),
      );
      const recovery = new RunSettlementRecoveryService(current.database, current.settlements);
      expect(recovery.recoverRun(directRun.runId, recoveryInput(current, queue))).toMatchObject({
        settled: 1,
        needsReconciliation: 0,
      });
      sessions.remove(direct.id);
      expect(current.repository.getSession(direct.id)).toBeNull();
      expect(current.repository.getSession(retained.id)).not.toBeNull();

      expect(recovery.recoverRun(retainedRun.runId, recoveryInput(current, queue))).toMatchObject({
        settled: 1,
        needsReconciliation: 0,
      });
      expect(current.settlements.listIncomplete({ sessionId: retained.id })).toEqual([]);
      await retention.sweep(RETENTION_NOW);
      expect(current.repository.getSession(retained.id)).toBeNull();
    } finally {
      queue?.dispose();
      if (retention) await retention.dispose();
      if (chat) await chat.shutdown();
      if (database) database.close();
    }
  });
});
