import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent } from "../../shared/domain";
import { MAX_PENDING_RUN_STEERING } from "../../shared/run-steering";
import { GoalService } from "../goals/goal-service";
import { SqliteGoalStore } from "../goals/sqlite-goal-store";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import type { StreamTurnInput } from "../providers/model-stream";
import { RuntimeService } from "../runtime/runtime-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { ChatService } from "./chat-service";
import type { RunSteeringService } from "./run-steering-service";

const modelStream = vi.hoisted(() => vi.fn());
vi.mock("../providers/model-stream", async (original) => ({
  ...(await original<typeof import("../providers/model-stream")>()),
  streamModelTurn: modelStream,
  streamModelAttempt: modelStream,
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture() {
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  const provider = repository.insertProvider({
    name: "Target steering fixture",
    baseUrl: "https://fixture.invalid/v1",
    protocol: "openai_responses",
    authMode: "bearer",
    customHeaderName: null,
  });
  repository.insertModel({
    providerId: provider.id,
    modelId: "target-steering-fixture",
    displayName: "Target steering fixture",
    contextWindow: 128_000,
    maxOutputTokens: 2_048,
    inputModalities: ["text"],
    outputModalities: ["text"],
    toolCalls: true,
    parallelToolCalls: true,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  });
  const model = repository.getProvider(provider.id)?.models[0];
  if (!model) throw new Error("Fixture model is missing.");
  repository.saveAgentProfile({
    id: "primary",
    name: "Primary",
    description: "",
    role: "primary",
    instructions: "",
    modelId: null,
    readOnly: false,
    enabled: true,
    maxSteps: 20,
  });
  const session = repository.insertSession({
    title: "Target steering runtime",
    providerId: provider.id,
    modelId: model.id,
    agentProfileId: "primary",
    workspacePath: null,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "full_access",
    executionMode: "host",
    patchOnly: false,
  });
  const runtime = new RuntimeService(database, repository);
  const goalService = new GoalService(new SqliteGoalStore(database));
  const events: ChatStreamEvent[] = [];
  const emit = (event: ChatStreamEvent) => {
    events.push(event);
    runtime.recordEvent(event);
  };
  const chat = new ChatService({
    repository,
    runtimeService: runtime,
    goalService,
    providerService: { getActiveApiKey: () => "fixture" },
    agentProfileService: { syncWorkspace: async () => undefined },
    customCommandService: { prepare: vi.fn(async () => null) },
    customToolService: { has: vi.fn(async () => false) },
    toolRegistry: {
      descriptors: () => [],
      hasRunningCommands: () => false,
      runCleanupState: () => "clear",
      commandSessions: () => [],
      cancelRun: async () => undefined,
      confirmRunStopped: vi.fn(),
      invalidateCache: vi.fn(),
    },
    approvalBroker: new ApprovalBroker((state) => emit({ type: "approval_state", state })),
    permissions: new PermissionStore(),
    questionBroker: { cancelSession: vi.fn(), list: () => [] },
    mcpService: { list: () => [], toolDefinitions: async () => [] },
    emit,
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    availableTools: ReturnType<typeof vi.fn>;
    beforeModelRequestHook: ReturnType<typeof vi.fn>;
    buildSystemPrompt: ReturnType<typeof vi.fn>;
    buildRuntimePromptContext: ReturnType<typeof vi.fn>;
    options: { emit: (event: ChatStreamEvent) => void };
    runPromises: Map<string, Promise<unknown>>;
    runSteering: RunSteeringService;
    wakeCollaborationWaiters: (runId: string) => void;
  };
  internal.availableTools = vi.fn(async () => []);
  internal.buildSystemPrompt = vi.fn(async () => "Target steering runtime fixture");
  internal.buildRuntimePromptContext = vi.fn(async () => "");
  chat.setModelRetrySettings({ maxRetries: 0 });
  const goal = goalService.createUserGoal({
    sessionId: session.id,
    objective: "Deliver the original target.",
    constraints: ["Preserve original constraint."],
    acceptanceCriteria: [
      {
        statement: "Return an answer for the target.",
        verifierKind: "response_only",
        specJson: {},
        mandatory: true,
      },
    ],
    budget: {},
  });
  return {
    chat,
    database,
    events,
    goal,
    goalService,
    internal,
    repository,
    session,
    async start() {
      const accepted = await chat.send({
        sessionId: session.id,
        text: "Work on the target.",
        goalId: goal.goal.id,
        idempotencyKey: "target-steering-runtime",
      });
      const completion = internal.runPromises.get(accepted.runId);
      if (!completion) throw new Error("Run completion is missing.");
      return { ...accepted, completion };
    },
    update(objective: string, constraints: string[] = []) {
      return chat.updateRunningGoal({
        sessionId: session.id,
        goalId: goal.goal.id,
        expectedRevision: goal.goal.revision,
        expectedUpdatedAt: goal.goal.updatedAt,
        objective,
        constraints,
      });
    },
    async close() {
      await chat.shutdown();
      database.close();
    },
  };
}

describe("live Goal target steering", () => {
  it("captures an update made while the request hook is waiting before acknowledging it", async () => {
    const f = fixture();
    const hookGate = deferred();
    const hookEntered = vi.fn();
    const requests: StreamTurnInput[] = [];
    let beforeDelivery: string[] = [];
    let afterDelivery: string[] = [];
    f.internal.beforeModelRequestHook = vi.fn(() => async () => {
      hookEntered();
      await hookGate.promise;
      return "";
    });
    modelStream.mockImplementation(async function* (request: StreamTurnInput) {
      requests.push(request);
      beforeDelivery =
        f.chat.getRunSteering(f.session.id)?.messages.map((item) => item.status) ?? [];
      await request.onBeforeRequest?.();
      afterDelivery =
        f.chat.getRunSteering(f.session.id)?.messages.map((item) => item.status) ?? [];
      yield { type: "text_delta", text: "Completed." };
    });

    try {
      const { runId, completion } = await f.start();
      await vi.waitFor(() => expect(hookEntered).toHaveBeenCalledTimes(1));
      const updated = f.update("Deliver the revised target.", ["Honor the revised constraint."]);
      expect(updated.goal.revision).toBe(f.goal.goal.revision + 1);
      expect(f.chat.getSteeringForRun(f.session.id, runId)?.messages[0]?.status).toBe("pending");
      hookGate.resolve();
      await expect(completion).resolves.toBe("completed");

      expect(requests).toHaveLength(1);
      expect(JSON.stringify(requests[0]?.firstRequestContext)).toContain(
        "Deliver the revised target.",
      );
      expect(JSON.stringify(requests[0]?.firstRequestContext)).toContain(
        "Honor the revised constraint.",
      );
      expect(requests[0]?.systemPrompt).not.toContain("Deliver the revised target.");
      expect(JSON.stringify(requests[0]?.messages)).toContain("[交付目标已调整]");
      expect(beforeDelivery).toEqual(["pending"]);
      expect(afterDelivery).toEqual(["delivered"]);
    } finally {
      hookGate.resolve();
      await f.close();
    }
  });

  it("defers an update made after the request snapshot to the next request", async () => {
    const f = fixture();
    const prepareGate = deferred();
    const prepareEntered = vi.fn();
    const requests: StreamTurnInput[] = [];
    const statusesBeforeDelivery: string[][] = [];
    const statusesAfterDelivery: string[][] = [];
    const prepare = f.chat.contextCompaction.prepare.bind(f.chat.contextCompaction);
    let prepareCalls = 0;
    vi.spyOn(f.chat.contextCompaction, "prepare").mockImplementation(async (input) => {
      if (++prepareCalls === 1) {
        prepareEntered();
        await prepareGate.promise;
      }
      return await prepare(input);
    });
    modelStream.mockImplementation(async function* (request: StreamTurnInput) {
      requests.push(request);
      statusesBeforeDelivery.push(
        f.chat.getRunSteering(f.session.id)?.messages.map((item) => item.status) ?? [],
      );
      await request.onBeforeRequest?.();
      statusesAfterDelivery.push(
        f.chat.getRunSteering(f.session.id)?.messages.map((item) => item.status) ?? [],
      );
      yield { type: "text_delta", text: "Completed this request." };
    });

    try {
      const { runId, completion } = await f.start();
      await vi.waitFor(() => expect(prepareEntered).toHaveBeenCalledTimes(1));
      f.update("Deliver the later target.", ["Honor the later constraint."]);
      expect(f.chat.getSteeringForRun(f.session.id, runId)?.messages[0]?.status).toBe("pending");
      prepareGate.resolve();
      await expect(completion).resolves.toBe("completed");

      expect(requests).toHaveLength(2);
      expect(JSON.stringify(requests[0]?.firstRequestContext)).toContain(
        "Deliver the original target.",
      );
      expect(JSON.stringify(requests[0]?.firstRequestContext)).not.toContain(
        "Deliver the later target.",
      );
      expect(JSON.stringify(requests[0]?.messages)).not.toContain("[交付目标已调整]");
      expect(JSON.stringify(requests[1]?.firstRequestContext)).toContain(
        "Deliver the later target.",
      );
      expect(JSON.stringify(requests[1]?.firstRequestContext)).toContain(
        "Honor the later constraint.",
      );
      expect(requests[0]?.systemPrompt).not.toContain("Deliver the original target.");
      expect(requests[1]?.systemPrompt).not.toContain("Deliver the later target.");
      expect(JSON.stringify(requests[1]?.messages)).toContain("[交付目标已调整]");
      expect(statusesBeforeDelivery).toEqual([["pending"], ["pending"]]);
      expect(statusesAfterDelivery).toEqual([["pending"], ["delivered"]]);
    } finally {
      prepareGate.resolve();
      await f.close();
    }
  });

  it("accepts a no-op with a full queue while enforcing the version fence", async () => {
    const f = fixture();
    const hookGate = deferred();
    const hookEntered = vi.fn();
    f.internal.beforeModelRequestHook = vi.fn(() => async () => {
      hookEntered();
      await hookGate.promise;
      return "";
    });
    modelStream.mockImplementation(async function* (request: StreamTurnInput) {
      await request.onBeforeRequest?.();
      yield { type: "text_delta", text: "Completed." };
    });

    try {
      const { runId } = await f.start();
      await vi.waitFor(() => expect(hookEntered).toHaveBeenCalledTimes(1));
      for (let index = 0; index < MAX_PENDING_RUN_STEERING; index++) {
        f.chat.steerRun({
          sessionId: f.session.id,
          runId,
          requestId: `full-queue-${index}`,
          text: `Guidance ${index}`,
        });
      }
      const before = f.chat.getSteeringForRun(f.session.id, runId);
      const eventCount = f.events.length;
      expect(
        f.update("  Deliver the original target.  ", [" Preserve original constraint. "]),
      ).toEqual(f.goal);
      expect(f.events.slice(eventCount)).toEqual([]);
      expect(f.chat.getSteeringForRun(f.session.id, runId)).toEqual(before);
      expect(() =>
        f.chat.updateRunningGoal({
          sessionId: f.session.id,
          goalId: f.goal.goal.id,
          expectedRevision: f.goal.goal.revision + 1,
          expectedUpdatedAt: f.goal.goal.updatedAt,
          objective: f.goal.goal.objective,
          constraints: f.goal.goal.constraints,
        }),
      ).toThrow();
      expect(() => f.update("This update cannot be queued.")).toThrow();
      expect(f.goalService.get(f.goal.goal.id)).toEqual(f.goal);
      expect(f.chat.getSteeringForRun(f.session.id, runId)).toEqual(before);
      expect(f.events.slice(eventCount)).toEqual([]);
    } finally {
      hookGate.resolve();
      await f.close();
    }
  });

  it("rolls back the Goal and emits nothing if persisting its steering fails", async () => {
    const f = fixture();
    const hookGate = deferred();
    const hookEntered = vi.fn();
    f.internal.beforeModelRequestHook = vi.fn(() => async () => {
      hookEntered();
      await hookGate.promise;
      return "";
    });
    modelStream.mockImplementation(async function* (request: StreamTurnInput) {
      await request.onBeforeRequest?.();
      yield { type: "text_delta", text: "Completed." };
    });

    try {
      const { runId } = await f.start();
      await vi.waitFor(() => expect(hookEntered).toHaveBeenCalledTimes(1));
      const eventCount = f.events.length;
      const setSetting = f.repository.setSetting.bind(f.repository);
      const spy = vi.spyOn(f.repository, "setSetting").mockImplementation((key, value) => {
        if (key === `runSteering.v1.${f.session.id}`) throw new Error("Injected steering failure");
        return setSetting(key, value);
      });
      expect(() => f.update("This target must roll back.")).toThrow("Injected steering failure");
      spy.mockRestore();
      expect(f.goalService.get(f.goal.goal.id)).toEqual(f.goal);
      expect(f.chat.getSteeringForRun(f.session.id, runId)?.messages).toEqual([]);
      expect(f.events.slice(eventCount)).toEqual([]);

      vi.spyOn(f.goalService, "sharesDatabaseWith").mockReturnValue(false);
      expect(() => f.update("An unproven store cannot commit.")).toThrow("事务存储");
      expect(f.goalService.get(f.goal.goal.id)).toEqual(f.goal);
      expect(f.chat.getSteeringForRun(f.session.id, runId)?.messages).toEqual([]);
      expect(f.events.slice(eventCount)).toEqual([]);
    } finally {
      hookGate.resolve();
      await f.close();
    }
  });

  it.each(["publish", "wake", "goal"] as const)(
    "keeps the committed result and attempts subsequent notifications when %s throws",
    async (fault) => {
      const f = fixture();
      const hookGate = deferred();
      const hookEntered = vi.fn();
      f.internal.beforeModelRequestHook = vi.fn(() => async () => {
        hookEntered();
        await hookGate.promise;
        return "";
      });
      modelStream.mockImplementation(async function* (request: StreamTurnInput) {
        await request.onBeforeRequest?.();
        yield { type: "text_delta", text: "Completed." };
      });

      try {
        const { runId } = await f.start();
        await vi.waitFor(() => expect(hookEntered).toHaveBeenCalledTimes(1));
        const order: string[] = [];
        let committedAtPublication = false;
        let goalAtPublication = "";
        let pendingAtPublication = false;
        const enqueue = f.internal.runSteering.enqueueDeferred.bind(f.internal.runSteering);
        vi.spyOn(f.internal.runSteering, "enqueueDeferred").mockImplementation((input) => {
          const publication = enqueue(input);
          return {
            receipt: publication.receipt,
            publish: () => {
              order.push("publish");
              committedAtPublication = !f.database.isTransaction;
              goalAtPublication = f.goalService.get(f.goal.goal.id).goal.objective;
              pendingAtPublication =
                f.chat.getSteeringForRun(f.session.id, runId)?.messages[0]?.status === "pending";
              if (fault === "publish") throw new Error("Injected publication failure");
              publication.publish();
            },
          };
        });
        vi.spyOn(f.internal, "wakeCollaborationWaiters").mockImplementation(() => {
          order.push("wake");
          if (fault === "wake") throw new Error("Injected wake failure");
        });
        const emit = f.internal.options.emit;
        f.internal.options.emit = (event) => {
          if (event.type === "goal_updated") {
            order.push("goal");
            if (fault === "goal") throw new Error("Injected goal notification failure");
          }
          emit(event);
        };
        const eventCount = f.events.length;
        const updated = f.update("The committed target survives notification failures.");

        expect(updated.goal.revision).toBe(f.goal.goal.revision + 1);
        expect(updated.goal.objective).toBe("The committed target survives notification failures.");
        expect(f.goalService.get(f.goal.goal.id)).toEqual(updated);
        expect(f.chat.getSteeringForRun(f.session.id, runId)?.messages[0]?.status).toBe("pending");
        expect(committedAtPublication).toBe(true);
        expect(goalAtPublication).toBe(updated.goal.objective);
        expect(pendingAtPublication).toBe(true);
        expect(order).toEqual(["publish", "wake", "goal"]);
        expect(
          f.events.slice(eventCount).some((event) => event.type === "run_steering_updated"),
        ).toBe(fault !== "publish");
        expect(f.events.slice(eventCount).some((event) => event.type === "goal_updated")).toBe(
          fault !== "goal",
        );
      } finally {
        hookGate.resolve();
        await f.close();
      }
    },
  );
});
