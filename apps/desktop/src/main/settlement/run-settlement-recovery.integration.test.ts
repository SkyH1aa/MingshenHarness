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
