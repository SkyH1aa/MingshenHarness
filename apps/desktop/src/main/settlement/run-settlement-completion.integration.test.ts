import { afterEach, describe, expect, it, vi } from "vitest";
import { queuedPromptSettingKey } from "../../shared/queued-prompt";
import { type QueuedPromptRuntime, QueuedPromptService } from "../chat/queued-prompt-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { completeRunSettlementBeforeQueue } from "./run-settlement-completion";
import { type RunSettlementEffectObserver, RunSettlementService } from "./run-settlement-service";
import { SqliteRunSettlementStore } from "./sqlite-run-settlement-store";

const NOW = "2026-12-06T00:00:00.000Z";
const RUN_ID = "settled-run";

const databases: Array<ReturnType<typeof openDatabase>> = [];
const settledEffectObserver: RunSettlementEffectObserver = {
  observe: (_runId, domain) => ({
    state: "settled",
    refs: [`fixture:${domain}:settled`],
  }),
};

afterEach(() => {
  vi.restoreAllMocks();
  for (const database of databases.splice(0)) database.close();
});

describe("run settlement finalization", () => {
  it("rolls back the final ledger phase when accepted queue cleanup fails, then retries atomically", async () => {
    const database = openDatabase(":memory:");
    databases.push(database);
    const repository = new Repository(database);
    const session = repository.insertSession({
      title: "Settlement queue fixture",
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
    database
      .prepare(
        `insert into runtime_runs(
           id, session_id, status, source, created_at, updated_at, completed_at
         ) values (?, ?, 'completed', 'test', ?, ?, ?)`,
      )
      .run(RUN_ID, session.id, NOW, NOW, NOW);

    const settlements = new RunSettlementService(
      new SqliteRunSettlementStore(database),
      () => new Date(NOW),
      settledEffectObserver,
    );
    settlements.begin({ runId: RUN_ID, sessionId: session.id });
    settlements.advanceThrough(RUN_ID, "session_settled", {
      intendedTerminalStatus: "completed",
      terminalReason: "Fixture completed.",
    });

    let busy = true;
    const changed = vi.fn();
    const runtime: QueuedPromptRuntime = {
      isSessionBusy: vi.fn(() => busy),
      send: vi.fn(async () => ({ runId: RUN_ID })),
      changed,
    };
    const queue = new QueuedPromptService(repository, runtime);
    queue.runStarted(session.id, "initial-run");
    const item = queue.add({ sessionId: session.id, text: "Continue atomically" });
    busy = false;
    await queue.continue(session.id, item.id);
    expect(queue.inspectHeadDispatch(session.id)).toMatchObject({
      state: "dispatch_accepted",
      runId: RUN_ID,
    });

    const removeSetting = repository.removeSetting.bind(repository);
    vi.spyOn(repository, "removeSetting").mockImplementation((key) => {
      if (key === queuedPromptSettingKey(session.id))
        throw new Error("injected queue persistence failure");
      removeSetting(key);
    });

    expect(() =>
      completeRunSettlementBeforeQueue(
        { sessionId: session.id, runId: RUN_ID, outcome: "completed" },
        {
          settlements,
          advanceQueue: (input) => queue.prepareRunSettlement(input),
          afterQueueCommit: (input, receipt) => queue.commitRunSettlement(input, receipt),
          runInSavepoint: repository.runInSavepoint.bind(repository),
        },
      ),
    ).toThrow("injected queue persistence failure");
    expect(settlements.get(RUN_ID)?.phase).toBe("session_settled");
    expect(queue.inspectHeadDispatch(session.id)).toMatchObject({
      state: "dispatch_accepted",
      runId: RUN_ID,
    });

    vi.restoreAllMocks();
    completeRunSettlementBeforeQueue(
      { sessionId: session.id, runId: RUN_ID, outcome: "completed" },
      {
        settlements,
        advanceQueue: (input) => queue.prepareRunSettlement(input),
        afterQueueCommit: (input, receipt) => queue.commitRunSettlement(input, receipt),
        runInSavepoint: repository.runInSavepoint.bind(repository),
      },
    );

    expect(settlements.get(RUN_ID)).toMatchObject({
      phase: "queue_settled",
      reconciliationState: "settled",
    });
    expect(queue.inspectHeadDispatch(session.id).state).toBe("none");
    expect(queue.list(session.id)).toEqual([]);
  });

  it("does not publish queue state when savepoint release fails after both writes", async () => {
    const database = openDatabase(":memory:");
    databases.push(database);
    const repository = new Repository(database);
    const session = repository.insertSession({
      title: "Savepoint release fixture",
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
    database
      .prepare(
        `insert into runtime_runs(
           id, session_id, status, source, created_at, updated_at, completed_at
         ) values (?, ?, 'completed', 'test', ?, ?, ?)`,
      )
      .run(RUN_ID, session.id, NOW, NOW, NOW);

    const settlements = new RunSettlementService(
      new SqliteRunSettlementStore(database),
      () => new Date(NOW),
      settledEffectObserver,
    );
    settlements.begin({ runId: RUN_ID, sessionId: session.id });
    settlements.advanceThrough(RUN_ID, "session_settled", {
      intendedTerminalStatus: "completed",
      terminalReason: "Fixture completed.",
    });

    let busy = true;
    const changed = vi.fn();
    const runtime: QueuedPromptRuntime = {
      isSessionBusy: vi.fn(() => busy),
      send: vi.fn(async () => ({ runId: RUN_ID })),
      changed,
    };
    const queue = new QueuedPromptService(repository, runtime);
    queue.runStarted(session.id, "initial-run");
    const item = queue.add({ sessionId: session.id, text: "Retry after savepoint rollback" });
    busy = false;
    await queue.continue(session.id, item.id);

    const exec = database.exec.bind(database);
    let failRelease = true;
    vi.spyOn(database, "exec").mockImplementation((sql) => {
      if (sql === "release mh_atomic_operation" && failRelease) {
        failRelease = false;
        throw new Error("injected savepoint release failure");
      }
      return exec(sql);
    });
    changed.mockClear();

    expect(() =>
      completeRunSettlementBeforeQueue(
        { sessionId: session.id, runId: RUN_ID, outcome: "completed" },
        {
          settlements,
          advanceQueue: (input) => queue.prepareRunSettlement(input),
          afterQueueCommit: (input, receipt) => queue.commitRunSettlement(input, receipt),
          runInSavepoint: repository.runInSavepoint.bind(repository),
        },
      ),
    ).toThrow("injected savepoint release failure");

    expect(settlements.get(RUN_ID)?.phase).toBe("session_settled");
    expect(queue.inspectHeadDispatch(session.id)).toMatchObject({
      state: "dispatch_accepted",
      runId: RUN_ID,
    });
    expect(changed).not.toHaveBeenCalled();

    vi.restoreAllMocks();
    completeRunSettlementBeforeQueue(
      { sessionId: session.id, runId: RUN_ID, outcome: "completed" },
      {
        settlements,
        advanceQueue: (input) => queue.prepareRunSettlement(input),
        afterQueueCommit: (input, receipt) => queue.commitRunSettlement(input, receipt),
        runInSavepoint: repository.runInSavepoint.bind(repository),
      },
    );

    expect(settlements.get(RUN_ID)).toMatchObject({
      phase: "queue_settled",
      reconciliationState: "settled",
    });
    expect(queue.inspectHeadDispatch(session.id).state).toBe("none");
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
