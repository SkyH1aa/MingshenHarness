import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, SessionView } from "../../shared/domain";
import { AgentProfileService } from "../agents/agent-profile-service";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { QuestionBroker } from "../permissions/question-broker";
import type { StreamTurnInput } from "../providers/model-stream";
import { RuntimeService } from "../runtime/runtime-service";
import { ProductionRunSettlementEffectObserver } from "../settlement/production-run-settlement-effect-observer";
import {
  completeRunSettlementBeforeQueue,
  type SettledRunCompletion,
} from "../settlement/run-settlement-completion";
import { RunSettlementService } from "../settlement/run-settlement-service";
import { SqliteRunSettlementStore } from "../settlement/sqlite-run-settlement-store";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { PlanClaimService } from "../workbench/plan-claim-service";
import { SqliteExecutionEvidenceStore } from "../workbench/sqlite-execution-evidence-store";
import { ChatService } from "./chat-service";

const modelStream = vi.hoisted(() => vi.fn());
vi.mock("../providers/model-stream", async (original) => ({
  ...(await original<typeof import("../providers/model-stream")>()),
  streamModelTurn: modelStream,
  streamModelAttempt: modelStream,
}));

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.clearAllMocks();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

interface FixtureOptions {
  databasePath?: string;
  persistentPlanClaims?: boolean;
  productionSettlement?: boolean;
}

function fixture(options: FixtureOptions = {}) {
  const database = openDatabase(options.databasePath ?? ":memory:");
  const repository = new Repository(database);
  new AgentProfileService(repository);
  const provider = repository.insertProvider({
    name: "Plan history fixture",
    baseUrl: "https://fixture.invalid/v1",
    protocol: "openai_responses",
    authMode: "bearer",
    customHeaderName: null,
  });
  repository.insertModel({
    providerId: provider.id,
    modelId: "plan-history-fixture",
    displayName: "Plan history fixture",
    contextWindow: 128_000,
    maxOutputTokens: 2_048,
    inputModalities: ["text"],
    outputModalities: ["text"],
    toolCalls: true,
    parallelToolCalls: false,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  });
  const model = repository.getProvider(provider.id)?.models[0];
  if (!model) throw new Error("Fixture model is missing.");
  const session = repository.insertSession({
    title: "Plan history runtime",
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
  const planClaims = options.persistentPlanClaims
    ? new PlanClaimService(database, repository)
    : undefined;
  const runSettlements = options.productionSettlement
    ? new RunSettlementService(
        new SqliteRunSettlementStore(database),
        () => new Date(),
        new ProductionRunSettlementEffectObserver(database, {
          runCleanupState: () => "clear",
        }),
      )
    : undefined;
  const executionEvidenceStore = new SqliteExecutionEvidenceStore(database);
  const events: ChatStreamEvent[] = [];
  const emit = vi.fn((event: ChatStreamEvent) => {
    events.push(event);
    runtime.recordEvent(event);
  });
  const approvalBroker = new ApprovalBroker();
  const chat = new ChatService({
    repository,
    runtimeService: runtime,
    ...(planClaims ? { planClaims } : {}),
    ...(runSettlements
      ? {
          runSettlementService: runSettlements,
          onRunSettled: (settled: SettledRunCompletion) =>
            completeRunSettlementBeforeQueue(settled, {
              settlements: runSettlements,
              advanceQueue: () => undefined,
            }),
        }
      : {}),
    executionEvidenceStore,
    providerService: { getActiveApiKey: () => "fixture" },
    agentProfileService: { syncWorkspace: async () => undefined },
    customCommandService: { prepare: vi.fn(async () => null) },
    customToolService: {
      has: vi.fn(async () => false),
      list: vi.fn(async () => []),
      descriptors: vi.fn(async () => []),
    },
    projectConfigService: { load: vi.fn(async () => ({ mcpServers: [] })) },
    toolRegistry: {
      descriptors: () => [],
      execute: vi.fn(),
      hasRunningCommands: () => false,
      runCleanupState: () => "clear",
      commandSessions: () => [],
      cancelRun: async () => undefined,
      confirmRunStopped: vi.fn(),
      invalidateCache: vi.fn(),
    },
    approvalBroker,
    permissions: new PermissionStore(),
    questionBroker: new QuestionBroker(),
    mcpService: {
      list: () => [],
      syncWorkspaceConfig: async () => undefined,
      toolDefinitions: async () => [],
    },
    dockerService: { getImage: () => null },
    emit,
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    availableTools: ReturnType<typeof vi.fn>;
    buildSystemPrompt: ReturnType<typeof vi.fn>;
    buildRuntimePromptContext: ReturnType<typeof vi.fn>;
    executeToolCall(input: {
      session: SessionView;
      runId: string;
      signal: AbortSignal;
      toolCall: { index: number; callId: string; name: string; arguments: string };
    }): Promise<{ output: string; isError: boolean }>;
    runPromises: Map<string, Promise<unknown>>;
  };
  internal.availableTools = vi.fn(async () => [
    {
      name: "update_todos",
      description: "Update the persisted plan.",
      parameters: {
        type: "object",
        properties: {
          revision: { type: "number" },
          todos: { type: "array" },
        },
      },
    },
  ]);
  internal.buildSystemPrompt = vi.fn(async () => "Plan history fixture");
  internal.buildRuntimePromptContext = vi.fn(async () => "");
  chat.setModelRetrySettings({ maxRetries: 0 });
  cleanups.push(async () => {
    await chat.shutdown();
    database.close();
  });
  return {
    chat,
    database,
    events,
    executionEvidenceStore,
    internal,
    repository,
    runSettlements,
    runtime,
    session,
  };
}

async function awaitRun(f: ReturnType<typeof fixture>, runId: string): Promise<unknown> {
  const completion = f.internal.runPromises.get(runId);
  if (!completion) throw new Error(`Run completion is missing for ${runId}.`);
  return await completion;
}

describe("run plan history", () => {
  it("reclaims the reviewed step after stop, edit and resend", async () => {
    const f = fixture({ persistentPlanClaims: true });
    f.internal.availableTools.mockResolvedValue(
      ["update_todos", "begin_plan_step", "review_plan"].map((name) => ({
        name,
        description: name,
        parameters: { type: "object", properties: {} },
      })),
    );
    const step = { id: "assessment", content: "Inspect the report", priority: "medium" };
    const plan = () => f.chat.workbench.state(f.session.id).plan;
    let round = 0;
    let resumedOwner: string | undefined;
    modelStream.mockImplementation(async function* (request: StreamTurnInput) {
      round++;
      if (round === 3) {
        if (!request.signal.aborted)
          await new Promise<void>((resolve) =>
            request.signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        return;
      }
      if (round > 6) {
        yield { type: "text_delta", text: "Done." };
        return;
      }
      if (round === 6) resumedOwner = plan().activeClaims?.[0]?.ownerRunId;
      const name = round === 2 ? "begin_plan_step" : round === 4 ? "review_plan" : "update_todos";
      const args =
        round === 2
          ? { step_id: step.id }
          : round === 4
            ? { action: "keep", reason: "Still relevant after the edit" }
            : {
                todos: [
                  {
                    ...step,
                    status: round === 1 ? "pending" : round === 5 ? "in_progress" : "completed",
                  },
                ],
              };
      yield { type: "tool_call_started", index: 0, name, callId: `rewrite-${round}` };
      yield {
        type: "tool_call_arguments_delta",
        index: 0,
        delta: JSON.stringify({ ...args, revision: plan().revision }),
      };
    });
    const sessionId = f.session.id;
    const first = await f.chat.send({ sessionId, text: "Check my report" });
    const stopped = awaitRun(f, first.runId);
    await vi.waitFor(() => expect(round).toBe(3));
    expect(plan().activeClaims?.[0]?.ownerRunId).toBe(first.runId);
    f.chat.stop(sessionId);
    await stopped;
    expect(plan().steps[0]?.status).toBe("pending");
    const original = f.repository.getMessages(sessionId).find((item) => item.role === "user");
    if (!original) throw new Error("Original turn is missing");
    const next = await f.chat.rewriteAndSend({
      sessionId,
      messageId: original.id,
      text: "Check my updated report",
    });
    await awaitRun(f, next.runId);
    expect(f.runtime.getRun(next.runId).status).toBe("completed");
    expect(resumedOwner).toBe(next.runId);
    expect(plan().steps[0]?.status).toBe("completed");
    const history = f.repository.getMessages(sessionId);
    expect(history.filter((item) => item.role === "user")).toHaveLength(1);
    expect(JSON.stringify(history)).not.toContain("PlanClaimError");
  });

  it.each([
    {
      state: "legacy",
      expected: ["call review_plan with the supplied revision", "action keep or discard"],
      forbidden: ["requires explicit user approval", "The current plan has user approval"],
      reviewRequired: true,
    },
    {
      state: "plan_pending",
      expected: [
        "requires explicit user approval in the task workbench",
        "review_plan may organize the old plan but cannot grant approval",
      ],
      forbidden: [
        "call review_plan with the supplied revision",
        "The current plan has user approval",
      ],
      reviewRequired: true,
    },
    {
      state: "plan_empty",
      expected: [
        "requires explicit user approval in the task workbench",
        "review_plan may organize the old plan but cannot grant approval",
      ],
      forbidden: [
        "call review_plan with the supplied revision",
        "The current plan has user approval",
      ],
      reviewRequired: false,
    },
    {
      state: "parent_review",
      expected: [
        "The parent session's previous plan requires review in the parent session",
        "The parent must review its own plan",
        "Local inspection remains available where permitted",
      ],
      forbidden: ["call review_plan with the supplied revision", "requires explicit user approval"],
      reviewRequired: false,
    },
    {
      state: "approved",
      expected: [
        "The current plan has user approval",
        "start an eligible step with begin_plan_step",
      ],
      forbidden: ["requires explicit user approval", "call review_plan with the supplied revision"],
      reviewRequired: true,
    },
  ] as const)("sends the $state plan policy in the model request", async (scenario) => {
    const f = fixture({ persistentPlanClaims: true });
    if (scenario.state !== "legacy" && scenario.state !== "parent_review")
      f.chat.planApprovals.setMode({ sessionId: f.session.id, mode: "plan" });
    if (scenario.state !== "plan_empty") {
      f.chat.workbench.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [
          {
            id: "policy-step",
            content: "Inspect the requested work.",
            status: "pending",
            priority: "medium",
            updatedAt: "",
          },
        ],
      });
    }
    if (scenario.state === "approved") {
      const plan = f.chat.workbench.prepareTurn(f.session.id);
      const digest = f.chat.planApprovals.gate(f.session.id).definitionSha256;
      if (!digest) throw new Error("The reviewed plan has no approval digest.");
      f.repository.runInSavepoint(() => {
        f.chat.planApprovals.approve({
          sessionId: f.session.id,
          expectedGeneration: plan.generation,
          expectedRevision: plan.revision,
          expectedDefinitionSha256: digest,
        });
        f.chat.planApprovals.setMode({ sessionId: f.session.id, mode: "autonomous" });
      });
      expect(f.chat.planApprovals.gate(f.session.id).status).toBe("approved");
    }
    const target =
      scenario.state === "parent_review"
        ? f.repository.insertSession({
            ...f.session,
            title: "Child of a pending legacy plan",
            parentSessionId: f.session.id,
          })
        : f.session;
    if (scenario.state === "parent_review") {
      expect(f.chat.workbench.prepareTurn(f.session.id).reviewRequired).toBe(true);
      expect(f.chat.planApprovals.mode(f.session.id).mode).toBe("autonomous");
      expect(f.chat.planApprovals.hasStoredApproval(f.session.id)).toBe(false);
    }

    const requests: StreamTurnInput[] = [];
    modelStream.mockImplementation(async function* (request: StreamTurnInput) {
      requests.push(request);
      yield { type: "text_delta", text: "Plan state observed." };
    });
    const accepted = await f.chat.send({
      sessionId: target.id,
      text: "Inspect the current plan.",
      idempotencyKey: `plan-prompt-${scenario.state}`,
    });
    await awaitRun(f, accepted.runId);

    expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
    expect(f.chat.workbench.state(target.id).plan.reviewRequired).toBe(scenario.reviewRequired);
    expect(requests).toHaveLength(1);
    const planMessages = requests[0]?.messages.flatMap((message) =>
      message.parts.flatMap((part) =>
        part.type === "text" && part.text.startsWith("[HOST_CONTEXT plan]") ? [part.text] : [],
      ),
    );
    expect(planMessages).toHaveLength(1);
    const planMessage = planMessages?.[0] ?? "";
    for (const text of scenario.expected) expect(planMessage).toContain(text);
    for (const text of scenario.forbidden) expect(planMessage).not.toContain(text);
    expect(planMessage).toContain(`"reviewRequired":${scenario.reviewRequired}`);
  });

  it("keeps a plan revision binding stable while a claimed step changes runtime status", async () => {
    const f = fixture({ persistentPlanClaims: true });
    f.internal.availableTools.mockImplementation(async () => [
      {
        name: "update_todos",
        description: "Update the persisted plan.",
        parameters: {
          type: "object",
          properties: { revision: { type: "number" }, todos: { type: "array" } },
        },
      },
      {
        name: "begin_plan_step",
        description: "Claim a plan step.",
        parameters: {
          type: "object",
          properties: { revision: { type: "number" }, step_id: { type: "string" } },
        },
      },
    ]);
    let round = 0;
    modelStream.mockImplementation(async function* (_request: StreamTurnInput) {
      round += 1;
      if (round === 1) {
        yield {
          type: "tool_call_started",
          index: 0,
          name: "update_todos",
          callId: "plan-update-before-claim",
        };
        yield {
          type: "tool_call_arguments_delta",
          index: 0,
          delta: JSON.stringify({
            revision: 0,
            todos: [
              {
                id: "claim-after-revision",
                content: "Claim this step",
                status: "pending",
                priority: "high",
                dependsOn: [],
              },
            ],
          }),
        };
        return;
      }
      if (round === 2) {
        yield {
          type: "tool_call_started",
          index: 0,
          name: "begin_plan_step",
          callId: "claim-after-revision",
        };
        yield {
          type: "tool_call_arguments_delta",
          index: 0,
          delta: JSON.stringify({ step_id: "claim-after-revision" }),
        };
        return;
      }
      yield { type: "text_delta", text: "Claim recorded." };
    });

    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Create a plan and claim its first step.",
      idempotencyKey: "plan-history-claim-status-transition",
    });
    await awaitRun(f, accepted.runId);

    const bindings = f.executionEvidenceStore.listRunPlanBindings(accepted.runId);
    expect(bindings.map((item) => [item.binding.generation, item.binding.revision])).toEqual([
      [1, 0],
      [1, 1],
    ]);
    expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
    expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("pending");
  });

  it("binds the admission revision and the later update_todos revision", async () => {
    const f = fixture();
    let round = 0;
    modelStream.mockImplementation(async function* (_request: StreamTurnInput) {
      round += 1;
      if (round === 1) {
        yield {
          type: "tool_call_started",
          index: 0,
          name: "update_todos",
          callId: "plan-history-update",
        };
        yield {
          type: "tool_call_arguments_delta",
          index: 0,
          delta: JSON.stringify({
            revision: 0,
            todos: [
              {
                id: "bind-later-revision",
                content: "Persist the later plan revision",
                status: "pending",
                priority: "medium",
                dependsOn: [],
              },
            ],
          }),
        };
        return;
      }
      yield { type: "text_delta", text: "Plan history recorded." };
    });

    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Create a durable plan.",
      idempotencyKey: "plan-history-runtime",
    });
    await awaitRun(f, accepted.runId);

    const bindings = f.executionEvidenceStore.listRunPlanBindings(accepted.runId);
    expect(bindings.map((item) => item.reason)).toEqual(["run_admission", "agent_update_todos"]);
    expect(bindings.map((item) => item.bindingSequence)).toEqual([1, 2]);
    expect(bindings.every((item) => item.binding.ownerSessionId === f.session.id)).toBe(true);
    expect(bindings.map((item) => item.binding.sessionId)).toEqual([f.session.id, f.session.id]);

    const history = f.executionEvidenceStore.resolveRunPlanHistory(accepted.runId);
    expect(history).toHaveLength(2);
    expect(history[0]?.steps).toEqual([]);
    expect(history[1]?.steps).toEqual([
      expect.objectContaining({
        id: "bind-later-revision",
        content: "Persist the later plan revision",
        status: "pending",
      }),
    ]);
    expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
  });

  it.each(["pending", "in_progress"] as const)(
    "releases a failed run after saving two steps with the first %s",
    async (firstStatus) => {
      const root = await mkdtemp(join(tmpdir(), "mingshen-plan-history-settlement-"));
      const f = fixture({
        databasePath: join(root, "mingshen.db"),
        persistentPlanClaims: true,
        productionSettlement: true,
      });
      cleanups.push(async () => rm(root, { recursive: true, force: true }));

      let round = 0;
      modelStream.mockImplementation(async function* (_request: StreamTurnInput) {
        round += 1;
        if (round === 1) {
          yield {
            type: "tool_call_started",
            index: 0,
            name: "update_todos",
            callId: "pending-plan-before-failure",
          };
          yield {
            type: "tool_call_arguments_delta",
            index: 0,
            delta: JSON.stringify({
              revision: 0,
              todos: [
                {
                  id: "review-original",
                  content: "Review the original answer",
                  status: firstStatus,
                  priority: "high",
                  dependsOn: [],
                },
                {
                  id: "build-exercises",
                  content: "Build personalized exercises",
                  status: "pending",
                  priority: "medium",
                  dependsOn: ["review-original"],
                },
              ],
            }),
          };
          return;
        }
        if (round === 2) throw new Error("Fixture task failed after the plan was saved.");
        yield { type: "text_delta", text: `Continued after failure (${round}).` };
      });

      const first = await f.chat.send({
        sessionId: f.session.id,
        text: "Plan the assessment before continuing.",
        idempotencyKey: "pending-plan-failed-run",
      });
      await expect(awaitRun(f, first.runId)).resolves.toBe("failed");

      const plan = f.chat.workbench.state(f.session.id).plan;
      expect(plan.steps.map((step) => step.status)).toEqual(["pending", "pending"]);
      expect(
        f.database
          .prepare("select status, step_id from plan_step_claims where owner_run_id = ?")
          .all(first.runId),
      ).toEqual(
        firstStatus === "pending" ? [] : [{ status: "released", step_id: "review-original" }],
      );
      const bindings = f.executionEvidenceStore.listRunPlanBindings(first.runId);
      expect(bindings.map((item) => item.reason)).toEqual(["run_admission", "agent_update_todos"]);

      const settlements = f.runSettlements;
      if (!settlements) throw new Error("Production settlement fixture is missing.");
      expect(settlements.get(first.runId)).toMatchObject({
        phase: "queue_settled",
        reconciliationState: "settled",
        intendedTerminalStatus: "failed",
      });
      expect(settlements.listIncomplete({ sessionId: f.session.id })).toEqual([]);
      expect(f.chat.isSessionBusy(f.session.id)).toBe(false);

      expect(() => f.chat.forkSession(f.session.id)).not.toThrow();
      const original = f.repository.getMessages(f.session.id).find((item) => item.role === "user");
      if (!original) throw new Error("Original user message is missing.");
      const edited = await f.chat.rewriteAndSend({
        sessionId: f.session.id,
        messageId: original.id,
        text: "Rephrase the failed assessment request.",
      });
      await expect(awaitRun(f, edited.runId)).resolves.toBe("completed");
      const next = await f.chat.send({
        sessionId: f.session.id,
        text: "Send a new message after editing.",
        idempotencyKey: "pending-plan-new-send",
      });
      await expect(awaitRun(f, next.runId)).resolves.toBe("completed");
      expect(settlements.listIncomplete({ sessionId: f.session.id })).toEqual([]);
      expect(f.chat.isSessionBusy(f.session.id)).toBe(false);
    },
  );

  it("binds a child run to its own plan instead of inheriting the parent plan", async () => {
    const f = fixture({ persistentPlanClaims: true });
    f.chat.workbench.update({
      sessionId: f.session.id,
      revision: 0,
      steps: [
        {
          id: "parent-work",
          content: "Continue the parent session plan.",
          status: "pending",
          priority: "high",
          updatedAt: "",
        },
      ],
    });
    const parentPlan = f.chat.workbench.state(f.session.id).plan;
    const child = f.repository.insertSession({
      ...f.session,
      title: "Plan history child",
      parentSessionId: f.session.id,
    });
    modelStream.mockImplementation(async function* (_request: StreamTurnInput) {
      yield { type: "text_delta", text: "Child task completed." };
    });

    const accepted = await f.chat.send({
      sessionId: child.id,
      text: "Inspect the assigned subtask.",
      idempotencyKey: "plan-history-child-isolation",
    });
    await awaitRun(f, accepted.runId);

    expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
    const bindings = f.executionEvidenceStore.listRunPlanBindings(accepted.runId);
    expect(bindings).toHaveLength(1);
    const snapshot = f.executionEvidenceStore.getPlanSnapshot(
      bindings[0]?.binding.snapshotId ?? "",
    );
    expect(snapshot).toMatchObject({ sessionId: child.id, steps: [] });
    expect(f.chat.workbench.state(f.session.id).plan).toEqual(parentPlan);
    expect(f.executionEvidenceStore.listPlanSnapshots(f.session.id)).toEqual([]);
  });

  it("appends distinct immutable bindings for successive update_todos revisions", async () => {
    const f = fixture();
    let round = 0;
    modelStream.mockImplementation(async function* (_request: StreamTurnInput) {
      round += 1;
      if (round === 1) {
        yield {
          type: "tool_call_started",
          index: 0,
          name: "update_todos",
          callId: "plan-history-first-update",
        };
        yield {
          type: "tool_call_arguments_delta",
          index: 0,
          delta: JSON.stringify({
            revision: 0,
            todos: [
              {
                id: "append-first-revision",
                content: "Persist the first plan revision",
                status: "in_progress",
                priority: "high",
                dependsOn: [],
              },
            ],
          }),
        };
        return;
      }
      if (round === 2) {
        yield {
          type: "tool_call_started",
          index: 0,
          name: "update_todos",
          callId: "plan-history-second-update",
        };
        yield {
          type: "tool_call_arguments_delta",
          index: 0,
          delta: JSON.stringify({
            revision: 1,
            todos: [
              {
                id: "append-first-revision",
                content: "Persist the first plan revision",
                status: "completed",
                priority: "high",
                dependsOn: [],
              },
              {
                id: "append-second-revision",
                content: "Persist the second plan revision",
                status: "pending",
                priority: "medium",
                dependsOn: [],
              },
            ],
          }),
        };
        return;
      }
      yield { type: "text_delta", text: "Both plan revisions were recorded." };
    });

    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Create and then revise a durable plan.",
      idempotencyKey: "plan-history-successive-revisions",
    });
    await awaitRun(f, accepted.runId);

    const bindings = f.executionEvidenceStore.listRunPlanBindings(accepted.runId);
    expect(bindings.map((item) => item.reason)).toEqual([
      "run_admission",
      "agent_update_todos",
      "agent_update_todos",
    ]);
    expect(bindings.map((item) => item.bindingSequence)).toEqual([1, 2, 3]);
    expect(bindings.map((item) => item.binding.revision)).toEqual([0, 1, 2]);
    expect(new Set(bindings.map((item) => item.binding.snapshotId)).size).toBe(3);

    const snapshots = bindings.map((item) =>
      f.executionEvidenceStore.getPlanSnapshot(item.binding.snapshotId),
    );
    expect(snapshots.map((snapshot) => snapshot?.revision)).toEqual([0, 1, 2]);
    expect(snapshots[0]?.steps).toEqual([]);
    expect(snapshots[1]?.steps).toEqual([
      expect.objectContaining({
        id: "append-first-revision",
        status: "in_progress",
      }),
    ]);
    expect(snapshots[2]?.steps).toEqual([
      expect.objectContaining({
        id: "append-first-revision",
        status: "completed",
      }),
      expect.objectContaining({
        id: "append-second-revision",
        status: "pending",
      }),
    ]);

    const immutableSnapshot = snapshots[1];
    if (!immutableSnapshot) throw new Error("The first Agent plan snapshot is missing.");
    expect(() =>
      f.database
        .prepare("update plan_snapshots set canonical_plan_json = '{}' where id = ?")
        .run(immutableSnapshot.id),
    ).toThrow(/immutable/i);
    expect(f.executionEvidenceStore.getPlanSnapshot(immutableSnapshot.id)).toEqual(
      immutableSnapshot,
    );
    expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
  });

  it("does not fabricate a binding for a plan edit made outside a run", () => {
    const f = fixture();
    f.chat.workbench.update({
      sessionId: f.session.id,
      revision: 0,
      steps: [
        {
          id: "user-edit",
          content: "User edit outside a runtime",
          status: "pending",
          priority: "medium",
          updatedAt: "",
        },
      ],
    });

    const count = f.database.prepare("select count(*) as count from run_plan_bindings").get() as {
      count: number;
    };
    expect(count.count).toBe(0);
    expect(f.executionEvidenceStore.listPlanSnapshots(f.session.id)).toEqual([]);
  });

  it("rejects update_todos after the bound run has terminated", async () => {
    const f = fixture();
    modelStream.mockImplementation(async function* (_request: StreamTurnInput) {
      yield { type: "text_delta", text: "Completed without changing the plan." };
    });
    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Complete one turn.",
      idempotencyKey: "plan-history-terminal",
    });
    await awaitRun(f, accepted.runId);
    expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
    const before = f.chat.workbench.state(f.session.id).plan;
    const bindingsBefore = f.executionEvidenceStore.listRunPlanBindings(accepted.runId);

    const result = await f.internal.executeToolCall({
      session: f.session,
      runId: accepted.runId,
      signal: new AbortController().signal,
      toolCall: {
        index: 0,
        callId: "terminal-plan-update",
        name: "update_todos",
        arguments: JSON.stringify({
          revision: before.revision,
          todos: [
            {
              id: "must-not-bind",
              content: "This edit must not enter terminal run history",
              status: "pending",
              priority: "medium",
              dependsOn: [],
            },
          ],
        }),
      },
    });

    expect(result).toMatchObject({
      isError: true,
      output: expect.stringContaining("RUN_PLAN_BINDING_REQUIRES_ACTIVE_RUN"),
    });
    expect(f.chat.workbench.state(f.session.id).plan).toEqual(before);
    expect(f.executionEvidenceStore.listRunPlanBindings(accepted.runId)).toEqual(bindingsBefore);
  });
});
