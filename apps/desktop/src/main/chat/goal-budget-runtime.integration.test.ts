import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentTeamMemberSnapshot } from "../../shared/agent-team";
import type { ChatStreamEvent, SessionView } from "../../shared/domain";
import {
  type AcceptanceCriterionInput,
  MAX_GOAL_CONSTRAINT_CHARS,
  MAX_GOAL_CONSTRAINTS,
  MAX_GOAL_CRITERION_STATEMENT_CHARS,
  MAX_GOAL_OBJECTIVE_CHARS,
} from "../../shared/goal";
import type { PreparedCustomCommand } from "../agents/custom-command-service";
import { GoalError, GoalService } from "../goals/goal-service";
import { SqliteGoalStore } from "../goals/sqlite-goal-store";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import type { StreamTurnInput } from "../providers/model-stream";
import { RuntimeService } from "../runtime/runtime-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { finalArtifactRevisionSettingKey } from "../verification/artifact-evidence-service";
import { ChatService } from "./chat-service";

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

function fixture(options: { stubRuntimeTooling?: boolean } = {}) {
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  const provider = repository.insertProvider({
    name: "Goal budget fixture",
    baseUrl: "https://fixture.invalid/v1",
    protocol: "openai_responses",
    authMode: "bearer",
    customHeaderName: null,
  });
  repository.insertModel({
    providerId: provider.id,
    modelId: "goal-budget-fixture",
    displayName: "Goal budget fixture",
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
    title: "Goal budget runtime",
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
  const emit = vi.fn((event: ChatStreamEvent) => {
    events.push(event);
    runtime.recordEvent(event);
  });
  const approvalBroker = new ApprovalBroker((state) => emit({ type: "approval_state", state }));
  const customCommandService = {
    prepare: vi.fn(async (): Promise<PreparedCustomCommand | null> => null),
  };
  const executeCommand = vi.fn(async () => ({ output: "@goal-worker", isError: false }));
  const chat = new ChatService({
    repository,
    runtimeService: runtime,
    goalService,
    providerService: { getActiveApiKey: () => "fixture" },
    agentProfileService: { syncWorkspace: async () => undefined },
    customCommandService,
    customToolService: { has: vi.fn(async () => false) },
    toolRegistry: {
      descriptors: () => [],
      hasRunningCommands: () => false,
      runCleanupState: () => "clear",
      commandSessions: () => [],
      cancelRun: async () => undefined,
      confirmRunStopped: vi.fn(),
      invalidateCache: vi.fn(),
      execute: executeCommand,
    },
    approvalBroker,
    permissions: new PermissionStore(),
    questionBroker: {
      cancelSession: vi.fn(),
      list: () => [],
    },
    mcpService: {
      list: () => [],
      toolDefinitions: async () => [],
    },
    emit,
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    availableTools: ReturnType<typeof vi.fn>;
    buildSystemPrompt: ReturnType<typeof vi.fn>;
    buildRuntimePromptContext: ReturnType<typeof vi.fn>;
    executeOwnedToolCall: ReturnType<typeof vi.fn>;
    managedCollaborators: Map<
      string,
      {
        parentSessionId: string;
        parentRunId: string;
        childRunId?: string;
        expectedChildRunId?: string;
        signal: AbortSignal;
        writeScope?: string[];
      }
    >;
    managedChildren: Set<string>;
    runSubagent: (
      session: SessionView,
      signal: AbortSignal,
      args: Record<string, unknown>,
      parentRunId?: string,
      afterChildCreated?: (childSessionId: string) => void,
      planStep?: undefined,
      teamMember?: AgentTeamMemberSnapshot,
    ) => Promise<{
      output: string;
      isError: boolean;
      childSessionId?: string | null;
      childRunId?: string | null;
    }>;
    runPromises: Map<string, Promise<unknown>>;
  };
  if (options.stubRuntimeTooling !== false) {
    internal.availableTools = vi.fn(async () => [
      {
        name: "read_file",
        description: "Read a fixture file.",
        parameters: {
          type: "object",
          properties: { path: { type: "string" } },
          required: ["path"],
        },
      },
    ]);
    internal.executeOwnedToolCall = vi.fn(async (input: { toolCall: { arguments: string } }) => {
      const args = JSON.parse(input.toolCall.arguments) as { path?: string };
      return { output: `fixture read: ${args.path ?? ""}`, isError: false };
    });
  }
  internal.buildSystemPrompt = vi.fn(async () => "Goal budget runtime fixture");
  internal.buildRuntimePromptContext = vi.fn(async () => "");
  chat.setModelRetrySettings({ maxRetries: 0 });

  return {
    chat,
    customCommandService,
    database,
    events,
    executeCommand,
    goalService,
    internal,
    model,
    provider,
    repository,
    runtime,
    session: session satisfies SessionView,
    async runCompletion(runId: string): Promise<unknown> {
      const completion = internal.runPromises.get(runId);
      if (!completion) throw new Error(`Run completion is missing for ${runId}.`);
      return await completion;
    },
  };
}

function namedToolCall(index: number, callId: string, name: string, args: Record<string, unknown>) {
  return [
    {
      type: "tool_call_started" as const,
      index,
      name,
      callId,
    },
    {
      type: "tool_call_arguments" as const,
      index,
      arguments: JSON.stringify(args),
    },
  ];
}

function toolCall(index: number, callId: string, path: string) {
  return namedToolCall(index, callId, "read_file", { path });
}

function proposalArguments(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    objective: "Propose a reviewable Goal without activating it.",
    constraints: ["Do not claim the Goal was confirmed."],
    acceptance_criteria: [
      {
        statement: "The final answer records the proposed Goal.",
        verifier_kind: "response_only",
        spec_json: {},
        mandatory: true,
      },
    ],
    ...overrides,
  };
}

type Fixture = ReturnType<typeof fixture>;
type FixtureModel = Fixture["model"];

interface GoalToolApi {
  isMutatingTool: (
    this: ChatService,
    session: SessionView,
    name: string,
    args: Record<string, unknown>,
    runId: string,
  ) => Promise<boolean>;
  availableTools: (
    this: ChatService,
    session: SessionView,
    model: FixtureModel,
    runId: string,
    signal: AbortSignal,
  ) => Promise<
    Array<{
      name: string;
      description: string;
      parameters: Record<string, unknown>;
    }>
  >;
  executeOwnedToolCall: (
    this: ChatService,
    input: {
      session: SessionView;
      runId: string;
      signal: AbortSignal;
      toolCall: { callId: string; name: string; arguments: string };
      beforeEffect?: () => Promise<void>;
      onEffectStart?: () => void;
    },
    release: (value: () => void) => void,
  ) => Promise<{ output: string; isError: boolean }>;
}

function goalToolApi(): GoalToolApi {
  return ChatService.prototype as unknown as GoalToolApi;
}

function expectGoalFailure(code: GoalError["code"], action: () => unknown): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(GoalError);
    expect((error as GoalError).code).toBe(code);
    return;
  }
  throw new Error(`Expected ${code}.`);
}

describe("Goal runtime integration", () => {
  it("advertises a budget-free proposal and crosses the effect boundary before creating a draft", async () => {
    const f = fixture();
    const prototype = goalToolApi();
    const signal = new AbortController().signal;
    await expect(
      prototype.isMutatingTool.call(
        f.chat,
        f.session,
        "propose_goal",
        proposalArguments(),
        "proposal-run",
      ),
    ).resolves.toBe(true);
    const tools = await prototype.availableTools.call(
      f.chat,
      f.session,
      f.model,
      "proposal-run",
      signal,
    );
    const goalTool = tools.find((tool) => tool.name === "propose_goal");
    expect(goalTool).toBeDefined();
    expect(goalTool?.parameters).toMatchObject({
      type: "object",
      properties: {
        objective: {
          type: "string",
          minLength: 1,
          maxLength: MAX_GOAL_OBJECTIVE_CHARS,
        },
        constraints: {
          type: "array",
          minItems: 0,
          maxItems: MAX_GOAL_CONSTRAINTS,
          items: {
            type: "string",
            minLength: 1,
            maxLength: MAX_GOAL_CONSTRAINT_CHARS,
          },
        },
        acceptance_criteria: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              statement: {
                type: "string",
                minLength: 1,
                maxLength: MAX_GOAL_CRITERION_STATEMENT_CHARS,
              },
            },
            required: ["statement", "verifier_kind", "spec_json", "mandatory"],
            additionalProperties: false,
          },
        },
      },
      required: ["objective", "constraints", "acceptance_criteria"],
      additionalProperties: false,
    });
    if (!goalTool) throw new Error("propose_goal was not advertised.");
    const properties = (goalTool.parameters as { properties?: Record<string, unknown> }).properties;
    expect(properties).not.toHaveProperty("acceptanceCriteria");
    expect(properties).not.toHaveProperty("session_id");
    expect(properties).not.toHaveProperty("budget");

    const extraBudget = await prototype.executeOwnedToolCall.call(
      f.chat,
      {
        session: f.session,
        runId: "missing-budget-run",
        signal,
        toolCall: {
          callId: "extra-budget-call",
          name: "propose_goal",
          arguments: JSON.stringify(proposalArguments({ budget: { max_steps: 8 } })),
        },
      },
      () => undefined,
    );
    expect(extraBudget).toMatchObject({
      isError: true,
      output: expect.stringContaining("TOOL_ARGUMENTS_INVALID"),
    });
    expect(f.goalService.listBySession(f.session.id)).toEqual([]);

    const abortController = new AbortController();
    const abortedEffectStart = vi.fn();
    await expect(
      prototype.executeOwnedToolCall.call(
        f.chat,
        {
          session: f.session,
          runId: "aborted-before-effect-run",
          signal: abortController.signal,
          toolCall: {
            callId: "aborted-before-effect-call",
            name: "propose_goal",
            arguments: JSON.stringify(proposalArguments()),
          },
          beforeEffect: async () => {
            expect(f.goalService.listBySession(f.session.id)).toEqual([]);
            abortController.abort();
          },
          onEffectStart: abortedEffectStart,
        },
        () => undefined,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(abortedEffectStart).not.toHaveBeenCalled();
    expect(f.goalService.listBySession(f.session.id)).toEqual([]);

    const boundaryGoalCounts: number[] = [];
    const result = await prototype.executeOwnedToolCall.call(
      f.chat,
      {
        session: f.session,
        runId: "proposal-run",
        signal,
        toolCall: {
          callId: "proposal-call",
          name: "propose_goal",
          arguments: JSON.stringify(proposalArguments()),
        },
        beforeEffect: async () => {
          boundaryGoalCounts.push(f.goalService.listBySession(f.session.id).length);
        },
        onEffectStart: () => {
          boundaryGoalCounts.push(f.goalService.listBySession(f.session.id).length);
        },
      },
      () => undefined,
    );
    expect(result.isError).toBe(false);
    expect(boundaryGoalCounts).toEqual([0, 0]);
    const response = JSON.parse(result.output) as {
      goalId: string;
      revision: number;
      status: string;
      createdBy: string;
      confirmationRequired: boolean;
      note: string;
    };
    expect(response).toMatchObject({
      status: "draft",
      revision: 1,
      createdBy: "agent_proposal",
      confirmationRequired: true,
      note: expect.any(String),
    });
    expect(Object.keys(response).sort()).toEqual([
      "confirmationRequired",
      "createdBy",
      "goalId",
      "note",
      "revision",
      "status",
    ]);
    const proposal = f.goalService.get(response.goalId);
    expect(proposal.goal).toMatchObject({
      status: "draft",
      revision: 1,
      createdBy: "agent_proposal",
      confirmedAt: null,
    });
    expect(proposal.budget).toEqual({
      maxSteps: null,
      maxToolCalls: null,
      maxRetries: null,
      maxDurationMs: null,
      maxParallelAgents: null,
      maxTokens: null,
    });
  });

  it("runs a two-round model loop and requires explicit confirmation before linking", async () => {
    const f = fixture({ stubRuntimeTooling: false });
    const requests: StreamTurnInput[] = [];
    let round = 0;
    modelStream.mockImplementation(async function* (request: StreamTurnInput) {
      requests.push(request);
      await request.onBeforeRequest?.();
      round += 1;
      if (round === 1) {
        yield* namedToolCall(0, "proposal-call", "propose_goal", proposalArguments());
        return;
      }
      expect(JSON.stringify(request.messages)).toContain("confirmationRequired");
      yield { type: "text_delta", text: "Goal proposal ready for review." };
    });

    try {
      const accepted = await f.chat.send({
        sessionId: f.session.id,
        text: "Propose a Goal for this task.",
        idempotencyKey: "goal-proposal-real-loop",
      });
      await expect(f.runCompletion(accepted.runId)).resolves.toBe("completed");

      expect(requests).toHaveLength(2);
      const advertisedNames = requests[0]?.tools?.map((tool) => tool.name) ?? [];
      expect(advertisedNames).toContain("propose_goal");
      expect(advertisedNames.some((name) => /(?:confirm.*goal|goal.*confirm)/i.test(name))).toBe(
        false,
      );
      const goals = f.goalService.listBySession(f.session.id);
      expect(goals).toHaveLength(1);
      const proposal = goals[0];
      if (!proposal) throw new Error("Expected one Goal proposal.");
      expect(proposal.goal).toMatchObject({
        status: "draft",
        revision: 1,
        createdBy: "agent_proposal",
        confirmedAt: null,
      });
      expect(proposal.budget).toMatchObject({
        maxSteps: null,
        maxToolCalls: null,
        maxRetries: null,
        maxDurationMs: null,
        maxParallelAgents: null,
        maxTokens: null,
      });
      expect(f.events).toContainEqual({
        type: "goal_updated",
        sessionId: f.session.id,
        goalId: proposal.goal.id,
        reason: "proposed",
      });
      expect(f.goalService.listRunLinks(proposal.goal.id)).toEqual([]);
      expectGoalFailure("GOAL_CONFIRMATION_REQUIRED", () =>
        f.goalService.linkRun({
          goalId: proposal.goal.id,
          runtimeRunId: accepted.runId,
          relation: "primary",
        }),
      );

      const confirmed = f.goalService.confirmProposal(proposal.goal.id, proposal.goal.revision);
      expect(confirmed.goal).toMatchObject({
        status: "active",
        revision: 2,
      });
      const firstLink = f.goalService.linkRun({
        goalId: confirmed.goal.id,
        runtimeRunId: accepted.runId,
        relation: "primary",
      });
      expect(
        f.goalService.linkRun({
          goalId: confirmed.goal.id,
          runtimeRunId: accepted.runId,
          relation: "primary",
        }),
      ).toEqual(firstLink);
      expect(f.goalService.listRunLinks(confirmed.goal.id)).toHaveLength(1);
      expectGoalFailure("GOAL_REVISION_CONFLICT", () =>
        f.goalService.confirmProposal(proposal.goal.id, proposal.goal.revision),
      );
      expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
    } finally {
      await f.chat.shutdown();
      f.database.close();
    }
  });

  it("records live target edits for the active run without changing its acceptance binding", async () => {
    const f = fixture();
    const original = f.goalService.createUserGoal({
      sessionId: f.session.id,
      objective: "Deliver the original target.",
      constraints: ["Keep the current workspace changes."],
      acceptanceCriteria: [
        {
          statement: "The frozen artifact exists.",
          verifierKind: "artifact_exists",
          specJson: { path: "dist/frozen-result.txt" },
          mandatory: true,
        },
      ],
      budget: {},
    });
    const requests: StreamTurnInput[] = [];
    let enterFirstRequest!: () => void;
    const firstRequestEntered = new Promise<void>((resolve) => {
      enterFirstRequest = resolve;
    });
    let releaseFirstRequest!: () => void;
    const firstRequestGate = new Promise<void>((resolve) => {
      releaseFirstRequest = resolve;
    });
    let round = 0;
    modelStream.mockImplementation(async function* (request: StreamTurnInput) {
      requests.push(request);
      await request.onBeforeRequest?.();
      round += 1;
      if (round === 1) {
        enterFirstRequest();
        await firstRequestGate;
        yield { type: "text_delta", text: "I am finishing the current response." };
        return;
      }
      yield { type: "text_delta", text: "Completed against the updated target." };
    });
    const testChat = f.chat as unknown as {
      refreshSubagentSessionModel: (sessionId: string) => void;
    };
    testChat.refreshSubagentSessionModel = () => undefined;

    try {
      const accepted = await f.chat.send({
        sessionId: f.session.id,
        text: original.goal.objective,
        goalId: original.goal.id,
        idempotencyKey: "goal-live-target-edit",
      });
      await firstRequestEntered;
      const runLinkBefore = f.goalService.getRunLink(accepted.runId);
      if (!runLinkBefore) throw new Error("Expected the run to be linked to its Goal.");
      const updated = f.chat.updateRunningGoal({
        sessionId: f.session.id,
        goalId: original.goal.id,
        expectedRevision: original.goal.revision,
        expectedUpdatedAt: original.goal.updatedAt,
        objective: "Deliver the revised target during this run.",
        constraints: ["Preserve existing local edits.", "Tell the model before its next request."],
      });
      expect(updated.goal.revision).toBe(original.goal.revision + 1);
      expect(updated.goal.objective).toBe("Deliver the revised target during this run.");
      expect(requests).toHaveLength(1);
      expect(JSON.stringify(requests[0]?.messages)).not.toContain(
        "Deliver the revised target during this run.",
      );
      expect(f.chat.getSteeringForRun(f.session.id, accepted.runId)?.messages).toContainEqual(
        expect.objectContaining({
          status: "pending",
          text: expect.stringContaining("[交付目标已调整]"),
        }),
      );
      expect(() =>
        f.chat.updateRunningGoal({
          sessionId: f.session.id,
          goalId: original.goal.id,
          expectedRevision: original.goal.revision,
          expectedUpdatedAt: original.goal.updatedAt,
          objective: "A stale editor must not replace the newer target.",
          constraints: [],
        }),
      ).toThrow("The Goal changed. Reload it before saving a new revision.");
      expect(f.chat.getSteeringForRun(f.session.id, accepted.runId)?.messages).toHaveLength(1);
      const criterionId = original.acceptanceCriteria[0]?.id;
      if (!criterionId) throw new Error("Expected the frozen criterion ID.");
      f.goalService.update(updated.goal.id, updated.goal.revision, {
        objective: updated.goal.objective,
        constraints: updated.goal.constraints,
        acceptanceCriteria: [
          {
            id: criterionId,
            statement: "A later Goal revision requires a different artifact.",
            verifierKind: "artifact_exists",
            specJson: { path: "dist/later-result.txt" },
            mandatory: true,
          },
        ],
      });

      releaseFirstRequest();
      await expect(f.runCompletion(accepted.runId)).resolves.toBe("completed");
      expect(requests.length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(requests[1]?.firstRequestContext)).toContain(
        "Deliver the revised target during this run.",
      );
      expect(JSON.stringify(requests[1]?.firstRequestContext)).toContain(
        "Preserve existing local edits.",
      );
      expect(requests[1]?.systemPrompt).not.toContain(
        "Deliver the revised target during this run.",
      );
      for (const request of requests) {
        const context = request.firstRequestContext;
        const contextText =
          typeof context === "string"
            ? context
            : (context?.userSuffix ?? context?.userPrefix ?? context?.systemContext ?? "");
        expect(contextText).toContain("The frozen artifact exists.");
        expect(contextText).toContain('"verifierKind":"artifact_exists"');
        expect(contextText).toContain('"specJson":{"path":"dist/frozen-result.txt"}');
        expect(contextText).not.toContain("dist/later-result.txt");
      }
      expect(JSON.stringify(requests[1]?.messages)).toContain("[交付目标已调整]");
      expect(f.chat.getSteeringForRun(f.session.id, accepted.runId)?.messages).toContainEqual(
        expect.objectContaining({
          status: "delivered",
          text: expect.stringContaining("[交付目标已调整]"),
        }),
      );
      expect(f.goalService.getRunLink(accepted.runId)).toEqual(runLinkBefore);
      expect(f.goalService.get(original.goal.id).acceptanceCriteria[0]?.specJson).toEqual({
        path: "dist/later-result.txt",
      });
    } finally {
      releaseFirstRequest();
      await f.chat.shutdown();
      f.database.close();
    }
  });

  it("runs six managed children on the latest target and the parent's frozen contract", async () => {
    const f = fixture();
    f.repository.saveAgentProfile({
      id: "goal-worker",
      name: "Goal worker",
      description: "",
      role: "subagent",
      instructions: "",
      modelId: null,
      readOnly: false,
      enabled: true,
      maxSteps: 20,
    });
    f.chat.setAgentRuntimeSettings({ maxConcurrentSubagents: 6 });
    const goal = f.goalService.createUserGoal({
      sessionId: f.session.id,
      objective: "Original shared delivery target.",
      constraints: ["Original constraint."],
      acceptanceCriteria: [
        {
          statement: "Return the frozen delivery response.",
          verifierKind: "artifact_exists",
          specJson: { path: "dist/frozen-result.txt" },
          mandatory: true,
        },
        {
          statement: "The primary run verifies the project.",
          verifierKind: "command_exit",
          specJson: { command: "npm test" },
          mandatory: true,
        },
      ],
    });
    const requests: StreamTurnInput[] = [];
    let enterParent!: () => void;
    const parentEntered = new Promise<void>((resolve) => {
      enterParent = resolve;
    });
    let releaseParent!: () => void;
    const parentGate = new Promise<void>((resolve) => {
      releaseParent = resolve;
    });
    modelStream.mockImplementation(async function* (request: StreamTurnInput) {
      requests.push(request);
      await request.onBeforeRequest?.();
      if (JSON.stringify(request.messages).includes("Parent delivery request")) {
        enterParent();
        await parentGate;
        yield { type: "text_delta" as const, text: "Parent completed." };
        return;
      }
      yield { type: "text_delta" as const, text: "Child completed." };
    });

    try {
      const parent = await f.chat.send({
        sessionId: f.session.id,
        text: "Parent delivery request",
        goalId: goal.goal.id,
        idempotencyKey: "goal-six-managed-parent",
      });
      await parentEntered;
      const parentLink = f.goalService.getRunLink(parent.runId);
      if (!parentLink) throw new Error("Expected a parent Goal binding.");
      const updated = f.chat.updateRunningGoal({
        sessionId: f.session.id,
        goalId: goal.goal.id,
        expectedRevision: goal.goal.revision,
        expectedUpdatedAt: goal.goal.updatedAt,
        objective: "Updated shared delivery target.",
        constraints: ["Updated constraint for every worker."],
      });
      expect(updated.goal.revision).toBe(goal.goal.revision + 1);
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, index) =>
          f.internal.runSubagent(
            f.session,
            new AbortController().signal,
            { task: `managed child task ${index + 1}`, agent: "goal-worker" },
            parent.runId,
            undefined,
            undefined,
            index === 5
              ? {
                  id: "team-member",
                  agentProfileId: "goal-worker",
                  role: "Team worker",
                  rules: "Return evidence to the parent.",
                  profileName: "Goal worker",
                  profileRole: "subagent",
                  modelId: f.model.id,
                  readOnly: false,
                }
              : undefined,
          ),
        ),
      );
      expect(results).toHaveLength(6);
      expect(results.map((result) => result.isError)).toEqual(Array(6).fill(false));
      for (const result of results) {
        if (!result.childRunId) throw new Error(`Child run did not start: ${result.output}`);
        expect(f.goalService.getRunLink(result.childRunId)).toMatchObject({
          goalId: goal.goal.id,
          relation: "subagent",
          goalRevision: parentLink.goalRevision,
          acceptanceContractSha256: parentLink.acceptanceContractSha256,
        });
        expect(
          f.repository.getSetting(finalArtifactRevisionSettingKey(result.childRunId)),
        ).toBeNull();
      }
      const childRequests = requests.filter((request) =>
        JSON.stringify(request.messages).includes("managed child task"),
      );
      expect(childRequests).toHaveLength(6);
      for (const request of childRequests) {
        expect(JSON.stringify(request.firstRequestContext)).toContain(
          "Updated shared delivery target.",
        );
        expect(JSON.stringify(request.firstRequestContext)).toContain(
          "Updated constraint for every worker.",
        );
        expect(request.systemPrompt).not.toContain("Updated shared delivery target.");
        expect(JSON.stringify(request.firstRequestContext)).toContain(
          "Return the frozen delivery response.",
        );
      }
      releaseParent();
      await expect(f.runCompletion(parent.runId)).resolves.toBe("completed");
    } finally {
      releaseParent();
      await f.chat.shutdown();
      f.database.close();
    }
  });

  it.each([
    "unmanaged",
    "parent_session",
    "parent_run",
    "parent_goal",
    "signal",
    "child_token",
  ] as const)("rejects a child Goal inherited from a mismatched %s", async (mismatch) => {
    const f = fixture();
    const goal = f.goalService.createUserGoal({
      sessionId: f.session.id,
      objective: "A parent-only delivery target.",
      constraints: [],
      acceptanceCriteria: [
        {
          statement: "Return the delivery response.",
          verifierKind: "response_only",
          specJson: {},
          mandatory: true,
        },
      ],
    });
    const otherSession = f.repository.insertSession({
      title: "Other parent",
      providerId: f.provider.id,
      modelId: f.model.id,
      agentProfileId: "primary",
      workspacePath: null,
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "full_access",
      executionMode: "host",
      patchOnly: false,
    });
    const otherGoal = f.goalService.createUserGoal({
      sessionId: otherSession.id,
      objective: "Another session's target.",
      constraints: [],
      acceptanceCriteria: [
        {
          statement: "Return the other response.",
          verifierKind: "response_only",
          specJson: {},
          mandatory: true,
        },
      ],
    });
    const parent = f.runtime.admitTurn({
      sessionId: f.session.id,
      idempotencyKey: `parent-${mismatch}`,
      requestHash: "a".repeat(64),
      source: "chat",
    });
    const otherParent = f.runtime.admitTurn({
      sessionId: otherSession.id,
      idempotencyKey: `other-${mismatch}`,
      requestHash: "b".repeat(64),
      source: "chat",
    });
    f.goalService.linkRun({
      goalId: mismatch === "parent_goal" ? otherGoal.goal.id : goal.goal.id,
      runtimeRunId: parent.runId,
      relation: "primary",
    });
    f.goalService.linkRun({
      goalId: goal.goal.id,
      runtimeRunId: otherParent.runId,
      relation: "primary",
    });
    const child = f.repository.insertSession({
      title: "Untrusted child",
      parentSessionId: f.session.id,
      forkedFromMessageId: null,
      providerId: f.provider.id,
      modelId: f.model.id,
      agentProfileId: "primary",
      workspacePath: null,
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "full_access",
      executionMode: "host",
      patchOnly: false,
    });
    const parentSignal = new AbortController().signal;
    const childToken = "expected-child-token";
    if (mismatch !== "unmanaged") f.internal.managedChildren.add(child.id);
    f.internal.managedCollaborators.set(child.id, {
      parentSessionId: mismatch === "parent_session" ? otherSession.id : f.session.id,
      parentRunId: mismatch === "parent_run" ? otherParent.runId : parent.runId,
      expectedChildRunId: childToken,
      signal: parentSignal,
    });
    try {
      await expect(
        f.chat.send(
          {
            sessionId: child.id,
            runId: mismatch === "child_token" ? "incorrect-child-token" : childToken,
            text: "Try to inherit another session's Goal.",
            goalId: goal.goal.id,
          },
          mismatch === "signal" ? new AbortController().signal : parentSignal,
        ),
      ).rejects.toThrow("GOAL_SESSION_MISMATCH");
      expect(modelStream).not.toHaveBeenCalled();
    } finally {
      await f.chat.shutdown();
      f.database.close();
    }
  });

  it.each(["direct", "queued"] as const)(
    "rejects a Goal-bound %s @SubAgent before admitting any run",
    async (delivery) => {
      const f = fixture();
      f.repository.saveAgentProfile({
        id: "goal-worker",
        name: "Goal worker",
        description: "",
        role: "subagent",
        instructions: "",
        modelId: null,
        readOnly: false,
        enabled: true,
        maxSteps: 20,
      });
      const goal = f.goalService.createUserGoal({
        sessionId: f.session.id,
        objective: "Deliver through the primary Agent.",
        constraints: [],
        acceptanceCriteria: [
          {
            statement: "Return the requested response.",
            verifierKind: "response_only",
            specJson: {},
            mandatory: true,
          },
        ],
      });
      const input = {
        sessionId: f.session.id,
        text: "@goal-worker inspect the repository",
        goalId: goal.goal.id,
      };
      try {
        await expect(
          delivery === "queued" ? f.chat.sendQueuedPrompt(input) : f.chat.send(input),
        ).rejects.toThrow("GOAL_MENTION_UNSUPPORTED");
        expect(f.runtime.listRuns(f.session.id)).toEqual([]);
        expect(f.repository.listChildSessions(f.session.id)).toEqual([]);
        expect(f.repository.getMessages(f.session.id)).toEqual([]);
        expect(modelStream).not.toHaveBeenCalled();
      } finally {
        await f.chat.shutdown();
        f.database.close();
      }
    },
  );

  it.each(["literal", "shell-generated"] as const)(
    "rejects %s custom-command @SubAgent dispatch before any shell effect",
    async (kind) => {
      const f = fixture();
      f.repository.saveAgentProfile({
        id: "goal-worker",
        name: "Goal worker",
        description: "",
        role: "subagent",
        instructions: "",
        modelId: null,
        readOnly: false,
        enabled: true,
        maxSteps: 20,
      });
      const goal = f.goalService.createUserGoal({
        sessionId: f.session.id,
        objective: "Deliver through the primary Agent.",
        constraints: [],
        acceptanceCriteria: [
          {
            statement: "Return the requested response.",
            verifierKind: "response_only",
            specJson: {},
            mandatory: true,
          },
        ],
      });
      f.customCommandService.prepare.mockResolvedValue({
        command: {
          id: "mention-command",
          name: "mention-command",
          description: "",
          agent: null,
          model: null,
          template: "",
          sourcePath: "fixture.md",
        },
        prompt: kind === "literal" ? "@goal-worker inspect" : "[[MINGSHEN_SHELL_1]] inspect",
        shellCommands:
          kind === "literal"
            ? []
            : [{ placeholder: "[[MINGSHEN_SHELL_1]]", command: "echo @goal-worker" }],
      });
      try {
        await expect(
          f.chat.send({
            sessionId: f.session.id,
            text: "/mention-command",
            goalId: goal.goal.id,
          }),
        ).rejects.toThrow("GOAL_MENTION_UNSUPPORTED");
        expect(f.executeCommand).not.toHaveBeenCalled();
        expect(f.repository.listChildSessions(f.session.id)).toEqual([]);
        expect(modelStream).not.toHaveBeenCalled();
      } finally {
        await f.chat.shutdown();
        f.database.close();
      }
    },
  );

  it.each(["direct", "queued"] as const)(
    "keeps %s @SubAgent dispatch working without a Goal",
    async (delivery) => {
      const f = fixture();
      f.repository.saveAgentProfile({
        id: "goal-worker",
        name: "Goal worker",
        description: "",
        role: "subagent",
        instructions: "",
        modelId: null,
        readOnly: false,
        enabled: true,
        maxSteps: 20,
      });
      let enterRequest!: () => void;
      const entered = new Promise<void>((resolve) => {
        enterRequest = resolve;
      });
      let releaseRequest!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseRequest = resolve;
      });
      modelStream.mockImplementation(async function* (request: StreamTurnInput) {
        await request.onBeforeRequest?.();
        enterRequest();
        await gate;
        yield { type: "text_delta" as const, text: "SubAgent response." };
      });
      try {
        const input = { sessionId: f.session.id, text: "@goal-worker inspect" };
        const accepted = await (delivery === "queued"
          ? f.chat.sendQueuedPrompt(input)
          : f.chat.send(input));
        await entered;
        expect(f.repository.listChildSessions(f.session.id)).toHaveLength(1);
        releaseRequest();
        await expect(f.runCompletion(accepted.runId)).resolves.toBe("completed");
      } finally {
        releaseRequest();
        await f.chat.shutdown();
        f.database.close();
      }
    },
  );

  it("continues an existing child session without a Goal", async () => {
    const f = fixture();
    const child = f.repository.insertSession({
      title: "Existing child",
      parentSessionId: f.session.id,
      forkedFromMessageId: null,
      providerId: f.provider.id,
      modelId: f.model.id,
      agentProfileId: "primary",
      workspacePath: null,
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "full_access",
      executionMode: "host",
      patchOnly: false,
    });
    modelStream.mockImplementation(async function* (request: StreamTurnInput) {
      await request.onBeforeRequest?.();
      yield { type: "text_delta" as const, text: "Continued." };
    });
    try {
      const accepted = await f.chat.send({ sessionId: child.id, text: "Continue this task." });
      await expect(f.runCompletion(accepted.runId)).resolves.toBe("completed");
      expect(modelStream).toHaveBeenCalledTimes(1);
    } finally {
      await f.chat.shutdown();
      f.database.close();
    }
  });

  it.each(["missing", "tampered"] as const)(
    "fails closed before any model request when the frozen contract is %s",
    async (damage) => {
      const f = fixture();
      const goal = f.goalService.createUserGoal({
        sessionId: f.session.id,
        objective: "Deliver against the bound acceptance contract.",
        constraints: [],
        acceptanceCriteria: [
          {
            statement: "Return the requested final response.",
            verifierKind: "response_only",
            specJson: {},
            mandatory: true,
          },
        ],
      });
      let enterPrompt!: () => void;
      const promptEntered = new Promise<void>((resolve) => {
        enterPrompt = resolve;
      });
      let releasePrompt!: () => void;
      const promptGate = new Promise<void>((resolve) => {
        releasePrompt = resolve;
      });
      f.internal.buildSystemPrompt.mockImplementation(async () => {
        enterPrompt();
        await promptGate;
        return "Goal contract corruption fixture";
      });

      try {
        const accepted = await f.chat.send({
          sessionId: f.session.id,
          text: goal.goal.objective,
          goalId: goal.goal.id,
          idempotencyKey: `goal-contract-${damage}`,
        });
        await promptEntered;
        const link = f.goalService.getRunLink(accepted.runId);
        if (!link) throw new Error("Expected a persisted run-to-Goal binding.");

        if (damage === "missing") {
          const result = f.database
            .prepare("delete from acceptance_contracts where goal_id = ? and goal_revision = ?")
            .run(link.goalId, link.goalRevision);
          expect(result.changes).toBe(1);
        } else {
          const update = () =>
            f.database
              .prepare(
                "update acceptance_contracts set contract_json = ? where goal_id = ? and goal_revision = ?",
              )
              .run('{"tampered":true}', link.goalId, link.goalRevision);
          expect(update).toThrow("acceptance contracts are immutable");
          // Simulate offline database corruption, not an ordinary application update.
          f.database.exec("drop trigger acceptance_contracts_no_update");
          expect(update().changes).toBe(1);
        }

        releasePrompt();
        await expect(f.runCompletion(accepted.runId)).resolves.toBe("failed");
        expect(f.runtime.getRun(accepted.runId)).toMatchObject({
          status: "failed",
          terminalReason: expect.stringContaining("Goal acceptance contract could not be verified"),
        });
        expect(modelStream).not.toHaveBeenCalled();
        expect(f.internal.executeOwnedToolCall).not.toHaveBeenCalled();
      } finally {
        releasePrompt();
        await f.chat.shutdown();
        f.database.close();
      }
    },
  );

  it("rejects forged session and confirmation fields without creating a proposal", async () => {
    const f = fixture();
    const victim = f.repository.insertSession({
      ...f.session,
      title: "Goal proposal victim",
      parentSessionId: null,
    });
    const prototype = goalToolApi();
    const forgedFields: Array<[string, unknown]> = [
      ["session_id", victim.id],
      ["sessionId", victim.id],
      ["confirmation", true],
      ["action", "confirm"],
    ];

    for (const [index, [field, value]] of forgedFields.entries()) {
      const result = await prototype.executeOwnedToolCall.call(
        f.chat,
        {
          session: f.session,
          runId: `forged-proposal-run-${index}`,
          signal: new AbortController().signal,
          toolCall: {
            callId: `forged-proposal-call-${index}`,
            name: "propose_goal",
            arguments: JSON.stringify(proposalArguments({ [field]: value })),
          },
        },
        () => undefined,
      );
      expect(result).toMatchObject({
        isError: true,
        output: expect.stringContaining("TOOL_ARGUMENTS_INVALID"),
      });
    }
    expect(f.goalService.listBySession(f.session.id)).toEqual([]);
    expect(f.goalService.listBySession(victim.id)).toEqual([]);
  });

  it("hides and rejects propose_goal outside writable permitted root Code/Work", async () => {
    const f = fixture();
    f.repository.saveAgentProfile({
      id: "goal-read-only",
      name: "Goal read-only",
      description: "",
      role: "primary",
      instructions: "",
      modelId: null,
      readOnly: true,
      enabled: true,
      maxSteps: 20,
      toolAllowlist: ["propose_goal"],
    });
    f.repository.saveAgentProfile({
      id: "goal-unauthorized",
      name: "Goal unauthorized",
      description: "",
      role: "primary",
      instructions: "",
      modelId: null,
      readOnly: false,
      enabled: true,
      maxSteps: 20,
      toolAllowlist: ["read_file"],
    });
    const child = f.repository.insertSession({
      ...f.session,
      title: "Goal proposal child",
      parentSessionId: f.session.id,
    });
    const chat = f.repository.insertSession({
      ...f.session,
      title: "Goal proposal Chat/Quick Chat",
      parentSessionId: null,
      agentMode: "chat",
    });
    const readOnly = f.repository.insertSession({
      ...f.session,
      title: "Goal proposal read-only",
      parentSessionId: null,
      agentProfileId: "goal-read-only",
    });
    const unauthorized = f.repository.insertSession({
      ...f.session,
      title: "Goal proposal unauthorized",
      parentSessionId: null,
      agentProfileId: "goal-unauthorized",
    });
    const prototype = goalToolApi();
    const sessions: Array<[string, SessionView]> = [
      ["child", child],
      ["chat", chat],
      ["read-only", readOnly],
      ["unauthorized", unauthorized],
    ];

    for (const [index, [label, session]] of sessions.entries()) {
      const runId = `${label}-proposal-run`;
      const signal = new AbortController().signal;
      const tools = await prototype.availableTools.call(f.chat, session, f.model, runId, signal);
      expect(
        tools.some((tool) => tool.name === "propose_goal"),
        label,
      ).toBe(false);
      const onEffectStart = vi.fn();
      const result = await prototype.executeOwnedToolCall.call(
        f.chat,
        {
          session,
          runId,
          signal,
          toolCall: {
            callId: `${label}-proposal-call-${index}`,
            name: "propose_goal",
            arguments: JSON.stringify(proposalArguments()),
          },
          onEffectStart,
        },
        () => undefined,
      );
      expect(result.isError, label).toBe(true);
      expect(onEffectStart, label).not.toHaveBeenCalled();
      expect(f.goalService.listBySession(session.id), label).toEqual([]);
    }
  });

  it("retains a legacy budget snapshot without enforcing its tool-call limit", async () => {
    const f = fixture();
    const goal = f.goalService.createUserGoal({
      sessionId: f.session.id,
      objective: "Read three fixture files even when an old Goal budget is lower.",
      constraints: [],
      acceptanceCriteria: [
        {
          statement: "The runtime completes the requested work.",
          verifierKind: "response_only",
          specJson: {},
          mandatory: true,
        },
      ],
      budget: { maxSteps: 1, maxToolCalls: 1, maxRetries: 0, maxTokens: 1 },
    });
    let releaseFirstRound!: () => void;
    const firstRoundGate = new Promise<void>((resolve) => {
      releaseFirstRound = resolve;
    });
    const firstRoundEntered = vi.fn();
    let round = 0;
    modelStream.mockImplementation(async function* (_request: StreamTurnInput) {
      round += 1;
      if (round === 1) {
        firstRoundEntered();
        await firstRoundGate;
        yield* toolCall(0, "read-a", "a.txt");
        yield* toolCall(1, "read-b", "b.txt");
        return;
      }
      if (round === 2) {
        yield* toolCall(0, "read-c", "c.txt");
        return;
      }
      yield { type: "text_delta", text: "All three reads completed." };
    });

    try {
      const accepted = await f.chat.send({
        sessionId: f.session.id,
        text: goal.goal.objective,
        goalId: goal.goal.id,
        idempotencyKey: "goal-budget-runtime",
      });
      await vi.waitFor(() => expect(firstRoundEntered).toHaveBeenCalledTimes(1));
      const edited = f.goalService.update(goal.goal.id, goal.goal.revision, {
        objective: "A later Goal edit preserves the historical run snapshot.",
        constraints: [],
        acceptanceCriteria: goal.acceptanceCriteria.map((criterion) => ({
          id: criterion.id,
          statement: criterion.statement,
          verifierKind: criterion.verifierKind,
          specJson: criterion.specJson,
          mandatory: criterion.mandatory,
        })),
        budget: { maxToolCalls: 2 },
      });
      expect(edited.goal.revision).toBe(goal.goal.revision + 1);
      releaseFirstRound();

      await expect(f.runCompletion(accepted.runId)).resolves.toBe("completed");
      expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
      expect(f.internal.executeOwnedToolCall).toHaveBeenCalledTimes(3);
      expect(
        f.internal.executeOwnedToolCall.mock.calls.map(([input]) =>
          JSON.parse(input.toolCall.arguments),
        ),
      ).toEqual([{ path: "a.txt" }, { path: "b.txt" }, { path: "c.txt" }]);
      const toolResults = f.repository
        .getMessages(f.session.id)
        .flatMap((message) => message.parts)
        .filter((part) => part.type === "tool_result");
      expect(toolResults).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ callId: "read-a", isError: false }),
          expect.objectContaining({ callId: "read-b", isError: false }),
          expect.objectContaining({ callId: "read-c", isError: false }),
        ]),
      );
      expect(f.chat.workbench.state(f.session.id).checkpoint?.uncertainTools ?? []).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ callId: "read-c" })]),
      );
      const link = f.goalService.getRunLink(accepted.runId);
      expect(link?.budgetSnapshot).toMatchObject({
        maxSteps: 1,
        maxToolCalls: 1,
        maxRetries: 0,
        maxTokens: 1,
      });
      expect(f.goalService.get(goal.goal.id).budget.maxToolCalls).toBe(2);
      const row = f.database
        .prepare("select budget_json from goal_run_links where runtime_run_id = ?")
        .get(accepted.runId) as { budget_json: string };
      expect(JSON.parse(row.budget_json)).toEqual(link?.budgetSnapshot);
    } finally {
      releaseFirstRound();
      await f.chat.shutdown();
      f.database.close();
    }
  });

  it("does not repeat a completed Goal-bound send", async () => {
    const f = fixture();
    const goal = f.goalService.createUserGoal({
      sessionId: f.session.id,
      objective: "Complete one idempotent Goal-bound run.",
      constraints: [],
      acceptanceCriteria: [
        {
          statement: "Return a final response.",
          verifierKind: "response_only",
          specJson: {},
          mandatory: true,
        },
      ],
      budget: { maxToolCalls: 1 },
    });
    modelStream.mockImplementation(async function* (_request: StreamTurnInput) {
      yield { type: "text_delta", text: "Completed." };
    });
    const input = {
      sessionId: f.session.id,
      text: goal.goal.objective,
      goalId: goal.goal.id,
      idempotencyKey: "goal-budget-duplicate",
    };

    try {
      const first = await f.chat.send(input);
      await expect(f.runCompletion(first.runId)).resolves.toBe("completed");
      await expect(f.chat.send(input)).resolves.toEqual(first);
      expect(modelStream).toHaveBeenCalledTimes(1);
    } finally {
      await f.chat.shutdown();
      f.database.close();
    }
  });

  it("reports provider usage without applying the legacy token limit", async () => {
    const f = fixture();
    const goal = f.goalService.createUserGoal({
      sessionId: f.session.id,
      objective: "Finish with text while preserving the consumed Goal budget.",
      constraints: [],
      acceptanceCriteria: [
        {
          statement: "Return the final response.",
          verifierKind: "response_only",
          specJson: {},
          mandatory: true,
        },
      ],
      budget: { maxSteps: 1, maxTokens: 1 },
    });
    modelStream.mockImplementation(async function* (request: StreamTurnInput) {
      request.onRequestUsage?.({
        requestId: "final-text-round",
        wireStarted: true,
        inputTokens: 6,
        outputTokens: 4,
        totalTokens: 10,
        cachedInputTokens: null,
        cacheCreationInputTokens: null,
        completed: true,
      });
      yield {
        type: "usage" as const,
        inputTokens: 6,
        outputTokens: 4,
        totalTokens: 10,
        cachedInputTokens: null,
        cacheCreationInputTokens: null,
      };
      yield { type: "text_delta" as const, text: "Final text." };
    });

    try {
      const accepted = await f.chat.send({
        sessionId: f.session.id,
        text: goal.goal.objective,
        goalId: goal.goal.id,
        idempotencyKey: "goal-budget-final-text",
      });

      await expect(f.runCompletion(accepted.runId)).resolves.toBe("completed");
      expect(f.events).toContainEqual(
        expect.objectContaining({
          type: "usage",
          runId: accepted.runId,
          inputTokens: 6,
          outputTokens: 4,
          totalTokens: 10,
        }),
      );
      expect(f.goalService.getRunLink(accepted.runId)?.budgetSnapshot.maxTokens).toBe(1);
    } finally {
      await f.chat.shutdown();
      f.database.close();
    }
  });

  it("does not abort a stream at a legacy Goal deadline", async () => {
    const f = fixture();
    const goal = f.goalService.createUserGoal({
      sessionId: f.session.id,
      objective: "Complete a provider request after the old Goal deadline.",
      constraints: [],
      acceptanceCriteria: [
        {
          statement: "Return a final response.",
          verifierKind: "response_only",
          specJson: {},
          mandatory: true,
        },
      ],
      budget: { maxDurationMs: 30 },
    });
    let streamEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      streamEntered = resolve;
    });
    let releaseStream!: () => void;
    const streamGate = new Promise<void>((resolve) => {
      releaseStream = resolve;
    });
    let requestSignal: AbortSignal | undefined;
    modelStream.mockImplementation(async function* (request: StreamTurnInput) {
      requestSignal = request.signal;
      streamEntered();
      await streamGate;
      yield { type: "text_delta" as const, text: "Completed after the historical limit." };
    });

    try {
      const accepted = await f.chat.send({
        sessionId: f.session.id,
        text: goal.goal.objective,
        goalId: goal.goal.id,
        idempotencyKey: "goal-budget-deadline",
      });
      await entered;
      await new Promise((resolve) => setTimeout(resolve, 75));
      expect(requestSignal?.aborted).toBe(false);
      releaseStream();
      await expect(f.runCompletion(accepted.runId)).resolves.toBe("completed");
      expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
      expect(f.goalService.getRunLink(accepted.runId)?.budgetSnapshot.maxDurationMs).toBe(30);
    } finally {
      releaseStream();
      await f.chat.shutdown();
      f.database.close();
    }
  });

  it("does not let legacy Goal budgets block concurrent managed children", async () => {
    const f = fixture();
    const acceptanceCriteria: AcceptanceCriterionInput[] = [
      {
        statement: "Return a final response.",
        verifierKind: "response_only",
        specJson: {},
        mandatory: true,
      },
    ];
    const parentGoal = f.goalService.createUserGoal({
      sessionId: f.session.id,
      objective: "Parent objective with a shared Goal budget.",
      constraints: [],
      acceptanceCriteria,
      budget: {
        maxSteps: 3,
        maxTokens: 21,
        maxRetries: 1,
        maxParallelAgents: 0,
      },
    });
    let enterParent!: () => void;
    const parentEntered = new Promise<void>((resolve) => {
      enterParent = resolve;
    });
    let releaseParent!: () => void;
    const parentGate = new Promise<void>((resolve) => {
      releaseParent = resolve;
    });
    let enterChildOne!: () => void;
    const childOneEntered = new Promise<void>((resolve) => {
      enterChildOne = resolve;
    });
    let releaseChildOne!: () => void;
    const childOneGate = new Promise<void>((resolve) => {
      releaseChildOne = resolve;
    });
    const childTwoEntered = vi.fn();
    const usage = (
      requestId: string,
      inputTokens: number,
      outputTokens: number,
      totalTokens: number,
    ) => ({
      requestId,
      wireStarted: true,
      inputTokens,
      outputTokens,
      totalTokens,
      cachedInputTokens: null,
      cacheCreationInputTokens: null,
      completed: true,
    });
    modelStream.mockImplementation(async function* (request: StreamTurnInput) {
      const serializedMessages = JSON.stringify(request.messages);
      if (serializedMessages.includes("child two objective")) {
        childTwoEntered();
        request.onRequestUsage?.(usage("child-two", 4, 2, 6));
        yield { type: "text_delta" as const, text: "Child two completed." };
        return;
      }
      if (serializedMessages.includes("child one objective")) {
        enterChildOne();
        await childOneGate;
        request.retry?.onRetry({
          attempt: 1,
          maxRetries: 1,
          delayMs: 0,
          error: "fixture reconnect",
        });
        request.retry?.onRecovered?.();
        request.onRequestUsage?.(usage("child-one", 3, 2, 5));
        yield { type: "text_delta" as const, text: "Child one completed." };
        return;
      }
      if (serializedMessages.includes(parentGoal.goal.objective)) {
        enterParent();
        await parentGate;
        request.onRequestUsage?.(usage("parent", 6, 4, 10));
        yield { type: "text_delta" as const, text: "Parent completed." };
        return;
      }
      throw new Error("Unexpected model request in shared Goal budget fixture.");
    });

    let childTwoSend: Promise<{ runId: string }> | undefined;
    try {
      const parent = await f.chat.send({
        sessionId: f.session.id,
        text: parentGoal.goal.objective,
        goalId: parentGoal.goal.id,
        idempotencyKey: "goal-budget-parent-child",
      });
      await parentEntered;

      const insertChild = (title: string) =>
        f.repository.insertSession({
          title,
          parentSessionId: f.session.id,
          forkedFromMessageId: null,
          providerId: f.provider.id,
          modelId: f.model.id,
          agentProfileId: "primary",
          workspacePath: null,
          systemPrompt: "",
          reasoningLevel: null,
          permissionMode: "full_access",
          executionMode: "host",
          patchOnly: false,
        });
      const createChildGoal = (sessionId: string, objective: string) =>
        f.goalService.createUserGoal({
          sessionId,
          objective,
          constraints: [],
          acceptanceCriteria,
          budget: { maxSteps: 1, maxTokens: 6, maxRetries: 1, maxParallelAgents: 1 },
        });
      const registerChild = (sessionId: string) =>
        f.internal.managedCollaborators.set(sessionId, {
          parentSessionId: f.session.id,
          parentRunId: parent.runId,
          signal: new AbortController().signal,
          writeScope: [],
        });

      const childOne = insertChild("Goal budget child one");
      registerChild(childOne.id);
      const childOneGoal = createChildGoal(childOne.id, "child one objective");
      const childOneSend = await f.chat.send({
        sessionId: childOne.id,
        text: childOneGoal.goal.objective,
        goalId: childOneGoal.goal.id,
        idempotencyKey: "goal-budget-child-one",
      });
      await childOneEntered;

      const childTwo = insertChild("Goal budget child two");
      registerChild(childTwo.id);
      const childTwoGoal = createChildGoal(childTwo.id, "child two objective");
      childTwoSend = f.chat.send({
        sessionId: childTwo.id,
        text: childTwoGoal.goal.objective,
        goalId: childTwoGoal.goal.id,
        idempotencyKey: "goal-budget-child-two",
      });
      await vi.waitFor(() => expect(childTwoEntered).toHaveBeenCalledTimes(1));

      releaseChildOne();
      await expect(f.runCompletion(childOneSend.runId)).resolves.toBe("completed");
      const childTwoAccepted = await childTwoSend;
      await expect(f.runCompletion(childTwoAccepted.runId)).resolves.toBe("completed");

      releaseParent();
      await expect(f.runCompletion(parent.runId)).resolves.toBe("completed");
      expect(f.goalService.getRunLink(parent.runId)?.budgetSnapshot.maxParallelAgents).toBe(0);
      expect(f.goalService.get(parentGoal.goal.id).budget.maxParallelAgents).toBe(0);
    } finally {
      releaseChildOne();
      releaseParent();
      await childTwoSend?.catch(() => undefined);
      await f.chat.shutdown();
      f.database.close();
    }
  });

  it("allows parent and child tool calls despite legacy Goal ceilings", async () => {
    const f = fixture();
    const parentGoal = f.goalService.createUserGoal({
      sessionId: f.session.id,
      objective: "Parent consumes the only available Goal tool call.",
      constraints: [],
      acceptanceCriteria: [
        {
          statement: "Return a final response.",
          verifierKind: "response_only",
          specJson: {},
          mandatory: true,
        },
      ],
      budget: { maxSteps: 1, maxToolCalls: 1 },
    });
    let parentRound = 0;
    let childRound = 0;
    let enterParentFollowUp!: () => void;
    const parentFollowUpEntered = new Promise<void>((resolve) => {
      enterParentFollowUp = resolve;
    });
    let releaseParent!: () => void;
    const parentGate = new Promise<void>((resolve) => {
      releaseParent = resolve;
    });
    modelStream.mockImplementation(async function* (request: StreamTurnInput) {
      const serializedMessages = JSON.stringify(request.messages);
      if (serializedMessages.includes("shared child tool objective")) {
        childRound += 1;
        if (childRound === 1) yield* toolCall(0, "child-read", "child.txt");
        else yield { type: "text_delta" as const, text: "Child completed." };
        return;
      }
      if (serializedMessages.includes(parentGoal.goal.objective)) {
        parentRound += 1;
        if (parentRound === 1) {
          yield* toolCall(0, "parent-read", "parent.txt");
          return;
        }
        if (parentRound === 2) {
          enterParentFollowUp();
          await parentGate;
          yield { type: "text_delta" as const, text: "Parent completed." };
          return;
        }
      }
      throw new Error("Unexpected model request in shared tool-call budget fixture.");
    });

    try {
      const parent = await f.chat.send({
        sessionId: f.session.id,
        text: parentGoal.goal.objective,
        goalId: parentGoal.goal.id,
        idempotencyKey: "goal-budget-shared-tools-parent",
      });
      await parentFollowUpEntered;

      const child = f.repository.insertSession({
        title: "Shared tool-call budget child",
        parentSessionId: f.session.id,
        forkedFromMessageId: null,
        providerId: f.provider.id,
        modelId: f.model.id,
        agentProfileId: "primary",
        workspacePath: null,
        systemPrompt: "",
        reasoningLevel: null,
        permissionMode: "full_access",
        executionMode: "host",
        patchOnly: false,
      });
      f.internal.managedCollaborators.set(child.id, {
        parentSessionId: f.session.id,
        parentRunId: parent.runId,
        signal: new AbortController().signal,
        writeScope: [],
      });
      const childGoal = f.goalService.createUserGoal({
        sessionId: child.id,
        objective: "shared child tool objective",
        constraints: [],
        acceptanceCriteria: [
          {
            statement: "Return a final response.",
            verifierKind: "response_only",
            specJson: {},
            mandatory: true,
          },
        ],
        budget: { maxSteps: 1, maxToolCalls: 1 },
      });
      const childAccepted = await f.chat.send({
        sessionId: child.id,
        text: childGoal.goal.objective,
        goalId: childGoal.goal.id,
        idempotencyKey: "goal-budget-shared-tools-child",
      });

      await expect(f.runCompletion(childAccepted.runId)).resolves.toBe("completed");
      expect(f.internal.executeOwnedToolCall).toHaveBeenCalledTimes(2);
      expect(
        f.internal.executeOwnedToolCall.mock.calls.map(([input]) =>
          JSON.parse(input.toolCall.arguments),
        ),
      ).toEqual([{ path: "parent.txt" }, { path: "child.txt" }]);
      expect(
        f.repository
          .getMessages(child.id)
          .flatMap((message) => message.parts)
          .filter((part) => part.type === "tool_result"),
      ).toContainEqual(expect.objectContaining({ callId: "child-read", isError: false }));

      releaseParent();
      await expect(f.runCompletion(parent.runId)).resolves.toBe("completed");
      expect(f.goalService.getRunLink(parent.runId)?.budgetSnapshot.maxToolCalls).toBe(1);
    } finally {
      releaseParent();
      await f.chat.shutdown();
      f.database.close();
    }
  });
});
