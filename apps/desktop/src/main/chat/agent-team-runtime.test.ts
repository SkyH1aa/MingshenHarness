import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApprovalRequest, ChatStreamEvent, SessionView } from "../../shared/domain";
import { AgentTeamService } from "../agents/agent-team-service";
import {
  CompletionDecisionService,
  SqliteCompletionDecisionStore,
} from "../completion/completion-decision-service";
import { GoalService } from "../goals/goal-service";
import { ManualEvidenceService } from "../goals/manual-evidence-service";
import { SqliteGoalStore } from "../goals/sqlite-goal-store";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { QuestionBroker } from "../permissions/question-broker";
import { RuntimeService } from "../runtime/runtime-service";
import { ProductionRunSettlementEffectObserver } from "../settlement/production-run-settlement-effect-observer";
import type { SettledRunCompletion } from "../settlement/run-settlement-completion";
import { completeRunSettlementBeforeQueue } from "../settlement/run-settlement-completion";
import { RunSettlementService } from "../settlement/run-settlement-service";
import { SqliteRunSettlementStore } from "../settlement/sqlite-run-settlement-store";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import {
  type SqliteVerificationJobContext,
  SqliteVerificationRecordStore,
} from "../verification/sqlite-verification-store";
import { VerificationRecordService } from "../verification/verification-records";
import { SqliteExecutionEvidenceStore } from "../workbench/sqlite-execution-evidence-store";
import { ChatService } from "./chat-service";
import { QueuedPromptService } from "./queued-prompt-service";
import { RuntimeEventDelivery } from "./runtime-event-delivery";

type WireBody = { model?: string; instructions?: string; input?: Array<Record<string, unknown>> };
const cleanups: Array<() => Promise<void>> = [];

function reply(text: string): Response {
  return new Response(
    [
      { type: "response.output_text.delta", delta: text },
      { type: "response.completed", response: { status: "completed", output: [] } },
    ]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join(""),
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function wire(init: RequestInit | undefined): WireBody {
  return JSON.parse(String(init?.body)) as WireBody;
}

function wireText(body: WireBody): string {
  return JSON.stringify(body);
}

function isTeamMemberWire(body: WireBody): boolean {
  return wireText(body).includes("User-configured Agent Team member rules");
}

function teamMemberBody(bodies: WireBody[], rule: string): WireBody | undefined {
  return bodies.find((body) => {
    const text = wireText(body);
    return isTeamMemberWire(body) && text.includes(rule);
  });
}

function insertFixtureModel(repository: Repository, providerId: string, modelId: string) {
  repository.insertModel({
    providerId,
    modelId,
    displayName: modelId,
    contextWindow: 128_000,
    maxOutputTokens: 2_048,
    inputModalities: ["text"],
    outputModalities: ["text"],
    toolCalls: true,
    parallelToolCalls: true,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  });
  const model = repository
    .getProvider(providerId)
    ?.models.find((entry) => entry.modelId === modelId);
  if (!model) throw new Error(`Missing fixture model ${modelId}.`);
  return model;
}

function assertToolPairs(body: WireBody) {
  const pending = new Set<string>();
  for (const item of body.input ?? []) {
    if (item.type === "function_call") {
      expect(pending.has(String(item.call_id))).toBe(false);
      pending.add(String(item.call_id));
    } else if (item.type === "function_call_output") {
      expect(pending.delete(String(item.call_id))).toBe(true);
    } else if (item.role === "assistant" || item.role === "user") {
      expect(pending.size).toBe(0);
    }
  }
  expect(pending.size).toBe(0);
}

function fixture(
  options: { syncWorkspace?: () => Promise<void>; limit?: number; batchActivities?: boolean } = {},
) {
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  const provider = repository.insertProvider({
    name: "Team fixture",
    baseUrl: "https://fixture.invalid/v1",
    protocol: "openai_responses",
    authMode: "bearer",
    customHeaderName: null,
  });
  repository.insertModel({
    providerId: provider.id,
    modelId: "fixture",
    displayName: "Fixture",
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
  if (!model) throw new Error("Missing fixture model.");
  for (const [id, role, readOnly] of [
    ["fixture-lead", "primary", false],
    ["fixture-worker", "subagent", false],
    ["fixture-reviewer", "primary", true],
  ] as const)
    repository.saveAgentProfile({
      id,
      name: id,
      description: "Fixture",
      role,
      instructions: "",
      modelId: null,
      enabled: true,
      readOnly,
    });
  const session = repository.insertSession({
    title: "Team fixture",
    agentMode: "code",
    providerId: provider.id,
    modelId: model.id,
    agentProfileId: "fixture-lead",
    workspacePath: null,
    systemPrompt: "PARENT_SCOPE",
    reasoningLevel: null,
    permissionMode: "request_approval",
    executionMode: "host",
    patchOnly: true,
  });
  repository.setSetting("subagents.maxConcurrent", options.limit ?? 2);
  const teams = new AgentTeamService(repository);
  const team = teams.save({
    name: "Fixture team",
    description: "Test a real team run",
    rules: "TEAM_RULE_INITIAL",
    members: [
      { agentProfileId: "fixture-worker", role: "Implementation", rules: "MEMBER_IMPLEMENTATION" },
      { agentProfileId: "fixture-reviewer", role: "Review", rules: "MEMBER_REVIEW" },
    ],
  });
  teams.setSessionSelection({ sessionId: session.id, teamId: team.id, enabled: true });
  const runtime = new RuntimeService(database, repository);
  const toolRegistry = {
    descriptors: () => [],
    hasRunningCommands: () => false,
    runCleanupState: (_runId: string) => "clear" as const,
    commandSessions: () => [],
    cancelRun: async () => undefined,
    invalidateCache: () => undefined,
  };
  const runSettlements = new RunSettlementService(
    new SqliteRunSettlementStore(database),
    () => new Date(),
    new ProductionRunSettlementEffectObserver(database, {
      runCleanupState: (runId) => toolRegistry.runCleanupState(runId),
    }),
  );
  const goalService = new GoalService(new SqliteGoalStore(database));
  const manualEvidenceService = new ManualEvidenceService(database);
  const completionDecisionService = new CompletionDecisionService(
    new SqliteCompletionDecisionStore(database),
  );
  const executionEvidenceStore = new SqliteExecutionEvidenceStore(database);
  const verificationRecordService = new VerificationRecordService(
    new SqliteVerificationRecordStore(
      database,
      (job): SqliteVerificationJobContext => ({
        goalId: job.goalId,
        planStepId: job.planStepId,
        goalRevision: job.goalRevision,
        acceptanceContractSha256: job.acceptanceContractSha256,
        attempt: job.attempt,
      }),
    ),
  );
  const events: ChatStreamEvent[] = [];
  const persistEvent = (event: ChatStreamEvent) => {
    events.push(event);
    runtime.recordEvent(event);
  };
  const eventDelivery = options.batchActivities
    ? new RuntimeEventDelivery({
        persist: persistEvent,
        emit: () => undefined,
        schedule: () => 1,
        cancel: () => undefined,
      })
    : null;
  const approvalBroker = new ApprovalBroker();
  const chat = new ChatService({
    repository,
    runtimeService: runtime,
    runSettlementService: runSettlements,
    onRunSettled: (settled: SettledRunCompletion) =>
      completeRunSettlementBeforeQueue(settled, {
        settlements: runSettlements,
        advanceQueue: () => undefined,
      }),
    goalService,
    manualEvidenceService,
    completionDecisionService,
    executionEvidenceStore,
    verificationRecordService,
    agentTeamService: teams,
    providerService: { getActiveApiKey: () => "fixture" },
    agentProfileService: { syncWorkspace: options.syncWorkspace ?? (async () => undefined) },
    customCommandService: { prepare: async () => null },
    customToolService: {
      has: async () => false,
      list: async () => [],
      descriptors: async () => [],
    },
    projectConfigService: { load: async () => ({ mcpServers: [] }) },
    toolRegistry,
    approvalBroker,
    permissions: new PermissionStore(),
    questionBroker: new QuestionBroker(),
    mcpService: {
      list: () => [],
      syncWorkspaceConfig: async () => undefined,
      toolDefinitions: async () => [],
    },
    dockerService: { getImage: () => null },
    emit: (event: ChatStreamEvent) => {
      if (!eventDelivery) return persistEvent(event);
      if (event.type === "activity") eventDelivery.enqueue(event);
      else eventDelivery.enqueueBarrier(event);
    },
    flushRuntimeEvents: () => eventDelivery?.flush(),
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    availableTools: ReturnType<typeof vi.fn>;
    buildSystemPrompt: ReturnType<typeof vi.fn>;
    buildRuntimePromptContext: ReturnType<typeof vi.fn>;
    runPostEditChecks: ReturnType<typeof vi.fn>;
    runPromises: Map<string, Promise<unknown>>;
    activeSubagents: number;
    subagentWaiters: Array<unknown>;
    managedCollaborators: Map<string, unknown>;
  };
  internal.availableTools = vi.fn(async (owner: SessionView) =>
    (owner.parentSessionId
      ? []
      : ["spawn_subagent", "wait_subagents", "subagents_status", "send_subagent_message"]
    ).map((name) => ({
      name,
      description: name,
      parameters: { type: "object", properties: {} },
    })),
  );
  internal.buildSystemPrompt = vi.fn(
    async (owner: SessionView) =>
      `FIXTURE:${owner.id}:${owner.agentProfileId}\n${owner.systemPrompt}`,
  );
  internal.buildRuntimePromptContext = vi.fn(async () => "");
  internal.runPostEditChecks = vi.fn(async () => "");
  chat.setModelRetrySettings({ maxRetries: 0 });
  cleanups.push(async () => {
    await chat.shutdown();
    database.close();
  });
  return {
    chat,
    database,
    teams,
    team,
    repository,
    runtime,
    executionEvidenceStore,
    completionDecisionService,
    events,
    goalService,
    internal,
    manualEvidenceService,
    session,
    approvalBroker,
  };
}

afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Agent Team execution", () => {
  it("executes existing primary and subagent members then forces the lead to synthesize both authoritative results", async () => {
    const f = fixture();
    const goal = f.goalService.createUserGoal({
      sessionId: f.session.id,
      objective: "Deliver a synthesized result from every Agent Team member.",
      constraints: [],
      acceptanceCriteria: [
        {
          statement: "The final assistant response contains the synthesized team result.",
          verifierKind: "response_only",
          specJson: {},
          mandatory: true,
        },
      ],
      budget: {},
    });
    let leaderRequests = 0;
    const bodies: WireBody[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        bodies.push(body);
        assertToolPairs(body);
        const text = wireText(body);
        if (isTeamMemberWire(body)) {
          if (text.includes("MEMBER_IMPLEMENTATION")) return reply("IMPLEMENTATION_RESULT_REAL");
          if (text.includes("MEMBER_REVIEW")) return reply("REVIEW_RESULT_REAL");
        }
        leaderRequests += 1;
        if (leaderRequests === 1) return reply("I will integrate the team results.");
        const input = JSON.stringify(body.input);
        expect(input).toContain("IMPLEMENTATION_RESULT_REAL");
        expect(input).toContain("REVIEW_RESULT_REAL");
        return reply("COMBINED_AUTHORITATIVE_ANSWER");
      }),
    );
    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Complete this goal as a team.",
      goalId: goal.goal.id,
      idempotencyKey: "team-exactly-once",
    });
    await f.internal.runPromises.get(accepted.runId);
    expect(leaderRequests).toBeGreaterThanOrEqual(2);
    expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
    const record = f.teams.getRunRecord(accepted.runId);
    expect(record?.members).toHaveLength(2);
    expect(
      record?.members.every(
        (member) => member.status === "completed" && member.childSessionId && member.childRunId,
      ),
    ).toBe(true);
    for (const member of record?.members ?? []) {
      const child = f.repository.getSession(member.childSessionId ?? "");
      expect(child).toMatchObject({
        parentSessionId: f.session.id,
        permissionMode: "request_approval",
        executionMode: "host",
        patchOnly: true,
      });
      expect(f.repository.getSetting(`scheduler.parentRun.${member.childRunId}`)).toMatchObject({
        parentRunId: accepted.runId,
        kind: "team",
      });
    }
    expect(f.repository.getSetting(`scheduler.children.${accepted.runId}`)).toMatchObject({
      total: 2,
    });
    const bindings = f.executionEvidenceStore.listTeamMemberBindings(accepted.runId);
    expect(bindings).toHaveLength(record?.members.length ?? 0);
    expect(new Set(bindings.map((binding) => binding.callId)).size).toBe(bindings.length);
    for (const binding of bindings) {
      const member = record?.members.find((entry) => entry.memberId === binding.memberId);
      expect(member).toBeDefined();
      expect(binding).toMatchObject({
        parentSessionId: f.session.id,
        teamId: f.team.id,
        teamRevision: f.team.revision,
        state: "settled",
        childSessionId: member?.childSessionId,
        childRunId: member?.childRunId,
        result: {
          outcome: "completed",
          resultRef: member?.childRunId
            ? `child-run:${member.childRunId}`
            : member?.childSessionId
              ? `child-session:${member.childSessionId}`
              : null,
        },
      });
      expect(binding.callId).not.toBe("");
      expect(binding.dispatchAttemptId).not.toBe("");
      expect(binding.spawnInputSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(binding.spawnCallMessageId).not.toBeNull();
      expect(binding.spawnResultMessageId).not.toBeNull();
      expect(binding.resultMessageId).not.toBeNull();
    }
    expect(f.repository.getAssistantFinalOutput(f.session.id, 10_000).output).toContain(
      "COMBINED_AUTHORITATIVE_ANSWER",
    );
    expect(f.completionDecisionService.getByRuntimeRunId(accepted.runId)).toMatchObject({
      deliveryStatus: "delivered",
      reasonCode: "VERIFIED",
      evidenceSnapshot: {
        criteria: [
          expect.objectContaining({
            criterionId: goal.acceptanceCriteria[0]?.id,
            covered: true,
          }),
        ],
        teams: expect.arrayContaining([
          expect.objectContaining({
            state: "settled",
            outcome: "completed",
            issue: null,
          }),
        ]),
      },
    });
    expect(
      f.events.some((event) => event.type === "run_completed" && event.runId === accepted.runId),
    ).toBe(true);
    expect(f.repository.getSession(f.session.id)?.status).toBe("idle");
    const requestsBeforeRetry = bodies.length;
    expect(
      await f.chat.send({
        sessionId: f.session.id,
        text: "Complete this goal as a team.",
        goalId: goal.goal.id,
        idempotencyKey: "team-exactly-once",
      }),
    ).toEqual(accepted);
    expect(bodies).toHaveLength(requestsBeforeRetry);
    expect(f.executionEvidenceStore.listTeamMemberBindings(accepted.runId)).toEqual(bindings);
    expect(f.internal.activeSubagents).toBe(0);
    expect(f.internal.managedCollaborators.size).toBe(0);
  });

  it("defers a no-Goal leader answer until every member result is joined", async () => {
    const f = fixture();
    let leaderRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        const text = wireText(body);
        if (isTeamMemberWire(body)) {
          if (text.includes("MEMBER_IMPLEMENTATION")) return reply("NO_GOAL_IMPLEMENTATION_RESULT");
          if (text.includes("MEMBER_REVIEW")) return reply("NO_GOAL_REVIEW_RESULT");
        }
        leaderRequests += 1;
        if (leaderRequests === 1) return reply("PRELIMINARY_NO_GOAL_LEADER_TEXT");
        const input = JSON.stringify(body.input);
        expect(input).toContain("NO_GOAL_IMPLEMENTATION_RESULT");
        expect(input).toContain("NO_GOAL_REVIEW_RESULT");
        return reply("POST_JOIN_NO_GOAL_SYNTHESIS");
      }),
    );

    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Run this ordinary team turn without creating a Goal.",
    });
    await f.internal.runPromises.get(accepted.runId);

    expect(leaderRequests).toBeGreaterThanOrEqual(2);
    expect(f.repository.getAssistantFinalOutput(f.session.id, 10_000).output.trim()).toBe(
      "POST_JOIN_NO_GOAL_SYNTHESIS",
    );
    expect(JSON.stringify(f.repository.getMessages(f.session.id))).not.toContain(
      "PRELIMINARY_NO_GOAL_LEADER_TEXT",
    );
    expect(JSON.stringify(f.events)).not.toContain("PRELIMINARY_NO_GOAL_LEADER_TEXT");
  });

  it("discards deferred leader text when a team run is interrupted during final join", async () => {
    const f = fixture({ limit: 1 });
    let leaderRequests = 0;
    const leaderStarted = deferred<void>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        if (isTeamMemberWire(body))
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(init.signal?.reason ?? new Error("aborted")),
              { once: true },
            );
          });
        leaderRequests += 1;
        leaderStarted.resolve();
        return reply("PRELIMINARY_INTERRUPTED_TEAM_TEXT");
      }),
    );

    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Interrupt before the team result can be synthesized.",
    });
    await leaderStarted.promise;
    await vi.waitFor(() => expect(f.internal.subagentWaiters).toHaveLength(1));
    expect(leaderRequests).toBe(1);
    f.chat.stop(f.session.id);
    await f.internal.runPromises.get(accepted.runId);

    expect(f.runtime.getRun(accepted.runId).status).toBe("interrupted");
    expect(JSON.stringify(f.repository.getMessages(f.session.id))).not.toContain(
      "PRELIMINARY_INTERRUPTED_TEAM_TEXT",
    );
    expect(JSON.stringify(f.events)).not.toContain("PRELIMINARY_INTERRUPTED_TEAM_TEXT");
  });

  it("freezes team rules before workspace synchronization awaits and applies edits to the next turn", async () => {
    const entered = deferred<void>();
    const continuePreparation = deferred<void>();
    let first = true;
    const f = fixture({
      syncWorkspace: async () => {
        if (first) {
          first = false;
          entered.resolve();
          await continuePreparation.promise;
        }
      },
    });
    const seen: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        seen.push(wireText(body));
        return reply("Done with evidence.");
      }),
    );
    const sending = f.chat.send({ sessionId: f.session.id, text: "Prepare the first turn." });
    await entered.promise;
    f.teams.save({ ...f.team, rules: "TEAM_RULE_LATER" });
    continuePreparation.resolve();
    const firstRun = await sending;
    await f.internal.runPromises.get(firstRun.runId);
    expect(f.teams.getRunRecord(firstRun.runId)?.snapshot.rules).toBe("TEAM_RULE_INITIAL");
    expect(
      seen
        .filter((text) => text.includes("[AGENT_TEAM"))
        .every((text) => text.includes("TEAM_RULE_INITIAL") && !text.includes("TEAM_RULE_LATER")),
    ).toBe(true);
    const secondRun = await f.chat.send({
      sessionId: f.session.id,
      text: "Prepare the next turn.",
    });
    await f.internal.runPromises.get(secondRun.runId);
    expect(f.teams.getRunRecord(secondRun.runId)?.snapshot.rules).toBe("TEAM_RULE_LATER");
  });

  it("freezes global and profile models during send preparation and applies edits next turn", async () => {
    const entered = deferred<void>();
    const proceed = deferred<void>();
    let first = true;
    const f = fixture({
      syncWorkspace: async () => {
        if (first) {
          first = false;
          entered.resolve();
          await proceed.promise;
        }
      },
    });
    if (!f.session.providerId) throw new Error("Missing fixture provider.");
    const globalA = insertFixtureModel(f.repository, f.session.providerId, "preparation-global-a");
    const globalB = insertFixtureModel(f.repository, f.session.providerId, "preparation-global-b");
    const reviewA = insertFixtureModel(f.repository, f.session.providerId, "preparation-review-a");
    const reviewB = insertFixtureModel(f.repository, f.session.providerId, "preparation-review-b");
    const reviewer = f.repository.getAgentProfile("fixture-reviewer");
    if (!reviewer) throw new Error("Missing reviewer.");
    f.repository.saveAgentProfile({ ...reviewer, modelId: reviewA.id });
    f.repository.setSetting("subagents.modelOverride", { enabled: true, modelId: globalA.id });
    const bodies: WireBody[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        bodies.push(wire(init));
        return reply("Team result with evidence.");
      }),
    );

    const sending = f.chat.send({ sessionId: f.session.id, text: "Run the first team turn." });
    await entered.promise;
    f.repository.setSetting("subagents.modelOverride", { enabled: true, modelId: globalB.id });
    f.repository.saveAgentProfile({ ...reviewer, name: "Updated reviewer", modelId: reviewB.id });
    proceed.resolve();
    const firstRun = await sending;
    await f.internal.runPromises.get(firstRun.runId);
    const firstSnapshot = f.teams.getRunRecord(firstRun.runId)?.snapshot;
    expect(
      firstSnapshot?.members.find((member) => member.agentProfileId === "fixture-worker"),
    ).toMatchObject({ modelId: globalA.id });
    expect(
      firstSnapshot?.members.find((member) => member.agentProfileId === "fixture-reviewer"),
    ).toMatchObject({ modelId: reviewA.id, profileName: reviewer.name });
    expect(teamMemberBody(bodies, "MEMBER_IMPLEMENTATION")?.model).toBe("preparation-global-a");
    expect(teamMemberBody(bodies, "MEMBER_REVIEW")?.model).toBe("preparation-review-a");

    bodies.length = 0;
    const secondRun = await f.chat.send({ sessionId: f.session.id, text: "Run the next turn." });
    await f.internal.runPromises.get(secondRun.runId);
    const secondSnapshot = f.teams.getRunRecord(secondRun.runId)?.snapshot;
    expect(
      secondSnapshot?.members.find((member) => member.agentProfileId === "fixture-worker"),
    ).toMatchObject({ modelId: globalB.id });
    expect(
      secondSnapshot?.members.find((member) => member.agentProfileId === "fixture-reviewer"),
    ).toMatchObject({ modelId: reviewB.id, profileName: "Updated reviewer" });
    expect(teamMemberBody(bodies, "MEMBER_IMPLEMENTATION")?.model).toBe("preparation-global-b");
    expect(teamMemberBody(bodies, "MEMBER_REVIEW")?.model).toBe("preparation-review-b");
  });

  it.each(["disabled", "removed"] as const)(
    "fails closed without sending when the captured model is %s during preparation",
    async (action) => {
      const entered = deferred<void>();
      const proceed = deferred<void>();
      const f = fixture({
        syncWorkspace: async () => {
          entered.resolve();
          await proceed.promise;
        },
      });
      if (!f.session.providerId) throw new Error("Missing fixture provider.");
      const captured = insertFixtureModel(f.repository, f.session.providerId, `captured-${action}`);
      const replacement = insertFixtureModel(
        f.repository,
        f.session.providerId,
        `replacement-${action}`,
      );
      f.repository.setSetting("subagents.modelOverride", { enabled: true, modelId: captured.id });
      const fetch = vi.fn(async () => reply("Unexpected request."));
      vi.stubGlobal("fetch", fetch);
      const sending = f.chat.send({ sessionId: f.session.id, text: "Run the team." });
      await entered.promise;
      f.repository.setSetting("subagents.modelOverride", {
        enabled: true,
        modelId: replacement.id,
      });
      if (action === "disabled")
        f.database.prepare("update models set enabled = 0 where id = ?").run(captured.id);
      else f.repository.removeModel(captured.id);
      proceed.resolve();
      await expect(sending).rejects.toThrow("AGENT_TEAM_MODEL_UNAVAILABLE");
      expect(fetch).not.toHaveBeenCalled();
      expect(f.repository.listChildSessions(f.session.id)).toHaveLength(0);
    },
  );

  it("captures a queued team's current model at dispatch and keeps it during preparation", async () => {
    const entered = deferred<void>();
    const proceed = deferred<void>();
    let first = true;
    const f = fixture({
      syncWorkspace: async () => {
        if (first) {
          first = false;
          entered.resolve();
          await proceed.promise;
        }
      },
    });
    if (!f.session.providerId) throw new Error("Missing fixture provider.");
    const atQueue = insertFixtureModel(f.repository, f.session.providerId, "queued-model-a");
    const atDispatch = insertFixtureModel(f.repository, f.session.providerId, "queued-model-b");
    const duringPreparation = insertFixtureModel(
      f.repository,
      f.session.providerId,
      "queued-model-c",
    );
    let busy = true;
    const queue = new QueuedPromptService(f.repository, {
      isSessionBusy: () => busy,
      send: (input) => f.chat.sendQueuedPrompt(input),
    });
    f.repository.setSetting("subagents.modelOverride", { enabled: true, modelId: atQueue.id });
    const queued = queue.add({ sessionId: f.session.id, text: "Run the queued team turn." });
    f.repository.setSetting("subagents.modelOverride", { enabled: true, modelId: atDispatch.id });
    busy = false;
    const bodies: WireBody[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        bodies.push(wire(init));
        return reply("Queued team result.");
      }),
    );
    const dispatching = queue.continue(f.session.id, queued.id);
    await entered.promise;
    f.repository.setSetting("subagents.modelOverride", {
      enabled: true,
      modelId: duringPreparation.id,
    });
    proceed.resolve();
    const dispatched = await dispatching;
    await f.internal.runPromises.get(dispatched.runId);
    expect(f.teams.getRunRecord(dispatched.runId)?.snapshot.members[0]?.modelId).toBe(
      atDispatch.id,
    );
    expect(teamMemberBody(bodies, "MEMBER_IMPLEMENTATION")?.model).toBe("queued-model-b");
  });

  it.each([false, true])(
    "retains the global concurrency cap and settles cancelled children with batched activities: %s",
    async (batchActivities) => {
      const f = fixture({ limit: 1, batchActivities });
      const memberStarted = deferred<void>();
      let memberRequests = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: unknown, init?: RequestInit) => {
          const body = wire(init);
          if (!isTeamMemberWire(body)) return reply("Waiting for members.");
          memberRequests += 1;
          memberStarted.resolve();
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(init.signal?.reason ?? new Error("aborted")),
              { once: true },
            );
          });
        }),
      );
      const accepted = await f.chat.send({ sessionId: f.session.id, text: "Run until I cancel." });
      await memberStarted.promise;
      await vi.waitFor(() => expect(f.internal.subagentWaiters).toHaveLength(1));
      expect(memberRequests).toBe(1);
      f.chat.stop(f.session.id);
      await f.internal.runPromises.get(accepted.runId);
      expect(f.runtime.getRun(accepted.runId).status).toBe("interrupted");
      expect(
        f.database
          .prepare("select count(*) as count from chat_tool_dispatch_v1 where run_id = ?")
          .get(accepted.runId),
      ).toEqual({ count: 0 });
      const parts = f.repository.getMessages(f.session.id).flatMap((message) => message.parts);
      const spawnCallIds = new Set(
        parts.flatMap((part) =>
          part.type === "tool_call" && part.name === "spawn_subagent" ? [part.callId] : [],
        ),
      );
      const spawnResults = parts.flatMap((part) =>
        part.type === "tool_result" && spawnCallIds.has(part.callId) ? [part] : [],
      );
      expect(spawnResults).toHaveLength(f.team.members.length);
      for (const result of spawnResults)
        expect(result).toMatchObject({
          type: "tool_result",
          isError: false,
          outcome: {
            status: "success",
            effect: "confirmed",
            codes: ["SUBAGENT_DISPATCH_ACCEPTED"],
          },
        });
      expect(
        f.teams
          .getRunRecord(accepted.runId)
          ?.members.every((member) => member.status === "cancelled"),
      ).toBe(true);
      expect(f.internal.activeSubagents).toBe(0);
      expect(f.internal.subagentWaiters).toHaveLength(0);
      expect(f.internal.managedCollaborators.size).toBe(0);
      expect(memberRequests).toBe(1);
      const bindings = f.executionEvidenceStore.listTeamMemberBindings(accepted.runId);
      expect(bindings).toHaveLength(f.team.members.length);
      expect(
        bindings.every(
          (binding) =>
            binding.state === "cancelled" &&
            binding.result !== null &&
            typeof binding.result === "object" &&
            "outcome" in binding.result &&
            binding.result.outcome === "cancelled",
        ),
        JSON.stringify(
          bindings.map((binding) => ({
            memberId: binding.memberId,
            state: binding.state,
            result: binding.result,
          })),
        ),
      ).toBe(true);
    },
  );

  it("settles both active team members before publishing a stopped parent run", async () => {
    const f = fixture({ limit: 2, batchActivities: true });
    const bothStarted = deferred<void>();
    const leaderStarted = deferred<void>();
    let memberRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        if (!isTeamMemberWire(body)) {
          leaderStarted.resolve();
          return reply("Waiting for members.");
        }
        memberRequests += 1;
        if (memberRequests === 2) bothStarted.resolve();
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(init.signal?.reason ?? new Error("aborted")),
            { once: true },
          );
        });
      }),
    );
    const accepted = await f.chat.send({ sessionId: f.session.id, text: "Run until I cancel." });
    await bothStarted.promise;
    await leaderStarted.promise;
    expect(f.chat.stopRun(accepted.runId)).toBe(true);
    await f.internal.runPromises.get(accepted.runId);
    expect(f.runtime.getRun(accepted.runId).status).toBe("interrupted");
    expect(f.repository.latestSessionRun(f.session.id)).toMatchObject({
      runId: accepted.runId,
      status: "interrupted",
    });
    expect(f.repository.getSession(f.session.id)?.status).toBe("interrupted");
    expect(
      f.database
        .prepare(
          "select phase, reconciliation_state, intended_terminal_status from run_settlements where run_id = ?",
        )
        .get(accepted.runId),
    ).toEqual({
      phase: "queue_settled",
      reconciliation_state: "settled",
      intended_terminal_status: "interrupted",
    });
    const bindings = f.executionEvidenceStore.listTeamMemberBindings(accepted.runId);
    expect(bindings).toHaveLength(2);
    expect(bindings.every((binding) => binding.state === "cancelled")).toBe(true);
    for (const binding of bindings) {
      expect(binding.childRunId).toBeTruthy();
      expect(f.runtime.getRun(binding.childRunId ?? "").status).toBe("interrupted");
    }
    const terminalActivities = f.events.filter(
      (event) =>
        event.type === "activity" &&
        event.activity.runId === accepted.runId &&
        event.activity.toolName === "subagent" &&
        event.activity.status !== "running" &&
        event.activity.completedAt !== null,
    );
    expect(terminalActivities).toHaveLength(2);
    expect(f.internal.activeSubagents).toBe(0);
    expect(f.internal.subagentWaiters).toHaveLength(0);
    expect(f.internal.managedCollaborators.size).toBe(0);
  });

  it("keeps completed team dispatch receipts confirmed when cancellation follows child start", async () => {
    const f = fixture({ limit: 2, batchActivities: true });
    const bothStarted = deferred<void>();
    let memberRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        if (!isTeamMemberWire(body)) return reply("Waiting for members.");
        memberRequests += 1;
        if (memberRequests === 2) bothStarted.resolve();
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(init.signal?.reason ?? new Error("aborted")),
            { once: true },
          );
        });
      }),
    );

    const accepted = await f.chat.send({ sessionId: f.session.id, text: "Run until I cancel." });
    await bothStarted.promise;
    await vi.waitFor(() => expect(f.internal.activeSubagents).toBe(2));
    const bindingsBeforeStop = f.executionEvidenceStore.listTeamMemberBindings(accepted.runId);
    expect(bindingsBeforeStop).toHaveLength(2);
    expect(bindingsBeforeStop.every((binding) => binding.state === "child_started")).toBe(true);
    expect(bindingsBeforeStop.every((binding) => binding.childRunId)).toBe(true);
    expect(
      bindingsBeforeStop.map((binding) => f.runtime.getRun(binding.childRunId ?? "").status),
    ).toEqual(["running", "running"]);

    const stopped = f.chat.stopRun(accepted.runId);
    await f.internal.runPromises.get(accepted.runId);

    expect(stopped).toBe(true);
    expect(f.runtime.getRun(accepted.runId).status).toBe("interrupted");
    expect(
      f.database
        .prepare(
          "select phase, reconciliation_state, reconciliation_reason from run_settlements where run_id = ?",
        )
        .get(accepted.runId),
    ).toMatchObject({
      phase: "queue_settled",
      reconciliation_state: "settled",
      reconciliation_reason: null,
    });
    const parts = f.repository.getMessages(f.session.id).flatMap((message) => message.parts);
    const spawnCallIds = new Set(
      parts.flatMap((part) =>
        part.type === "tool_call" && part.name === "spawn_subagent" ? [part.callId] : [],
      ),
    );
    const spawnResults = parts.flatMap((part) =>
      part.type === "tool_result" && spawnCallIds.has(part.callId) ? [part] : [],
    );
    expect(spawnResults).toHaveLength(2);
    expect(spawnResults.map((part) => part.outcome?.status)).toEqual(["success", "success"]);
    expect(spawnResults.map((part) => part.outcome?.effect)).toEqual(["confirmed", "confirmed"]);
    expect(spawnResults[0]?.outcome?.codes).toContain("SUBAGENT_DISPATCH_ACCEPTED");
    expect(spawnResults[1]?.outcome?.codes).toContain("SUBAGENT_DISPATCH_ACCEPTED");
    expect(f.executionEvidenceStore.listTeamMemberBindings(accepted.runId)).toHaveLength(2);
    expect(f.internal.activeSubagents).toBe(0);
    expect(f.internal.managedCollaborators.size).toBe(0);
  });

  it("denies disallowed team dispatch without creating children or elevating the parent profile", async () => {
    const f = fixture();
    const goal = f.goalService.createUserGoal({
      sessionId: f.session.id,
      objective: "Report the team permission failure without claiming member delivery.",
      constraints: [],
      acceptanceCriteria: [
        {
          statement: "The final assistant response reports the blocked member dispatch.",
          verifierKind: "response_only",
          specJson: {},
          mandatory: true,
        },
      ],
      budget: {},
    });
    const profile = f.repository.getAgentProfile("fixture-lead");
    if (!profile) throw new Error("Missing fixture profile.");
    f.repository.saveAgentProfile({ ...profile, permissions: { spawn_subagent: "deny" } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply("Team members were not permitted; no work was delegated.")),
    );
    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Respect profile permissions.",
      goalId: goal.goal.id,
    });
    await f.internal.runPromises.get(accepted.runId);
    expect(f.repository.listChildSessions(f.session.id)).toHaveLength(0);
    expect(
      f.teams.getRunRecord(accepted.runId)?.members.every((member) => member.status === "failed"),
    ).toBe(true);
    expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
    const bindings = f.executionEvidenceStore.listTeamMemberBindings(accepted.runId);
    expect(bindings).toHaveLength(f.team.members.length);
    expect(
      bindings.every(
        (binding) =>
          binding.state === "failed" &&
          binding.childSessionId === null &&
          binding.childRunId === null &&
          binding.result !== null &&
          typeof binding.result === "object" &&
          "outcome" in binding.result &&
          binding.result.outcome === "failed",
      ),
    ).toBe(true);
    expect(f.completionDecisionService.getByRuntimeRunId(accepted.runId)).toMatchObject({
      runtimeStatus: "completed",
      deliveryStatus: "partial",
      reasonCode: "TEAM_FAILED",
      evidenceSnapshot: {
        criteria: [expect.objectContaining({ covered: true })],
        teams: expect.arrayContaining([
          expect.objectContaining({
            state: "failed",
            outcome: "failed",
            issue: expect.stringMatching(/not settled/i),
          }),
        ]),
      },
    });
    expect(
      f.events.some((event) => event.type === "run_completed" && event.runId === accepted.runId),
    ).toBe(false);
    expect(f.events).toContainEqual(
      expect.objectContaining({
        type: "run_failed",
        runId: accepted.runId,
        error: expect.stringContaining("COMPLETION_TEAM_FAILED"),
      }),
    );
    expect(f.repository.getSession(f.session.id)?.status).toBe("error");
  });

  it("marks an empty member output failed instead of settling it as completed", async () => {
    const f = fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        const text = wireText(body);
        if (isTeamMemberWire(body)) {
          if (text.includes("MEMBER_IMPLEMENTATION")) return reply("   ");
          if (text.includes("MEMBER_REVIEW")) return reply("NONEMPTY_REVIEW_RESULT");
        }
        return reply("SYNTHESIS_AFTER_EMPTY_MEMBER");
      }),
    );

    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Keep empty member output out of the successful team result.",
    });
    await f.internal.runPromises.get(accepted.runId);

    const record = f.teams.getRunRecord(accepted.runId);
    const implementation = record?.members.find(
      (member) => member.agentProfileId === "fixture-worker",
    );
    expect(implementation).toMatchObject({ status: "failed" });
    const bindings = f.executionEvidenceStore.listTeamMemberBindings(accepted.runId);
    const implementationBinding = bindings.find(
      (binding) => binding.memberId === implementation?.memberId,
    );
    expect(implementationBinding).toMatchObject({
      state: "failed",
      result: { outcome: "failed" },
    });
    expect(implementationBinding?.state).not.toBe("settled");
    expect(bindings.filter((binding) => binding.state === "settled")).toHaveLength(1);
  });

  it("keeps explicit member approval manual and creates no child when the user declines", async () => {
    const f = fixture();
    const profile = f.repository.getAgentProfile("fixture-lead");
    if (!profile) throw new Error("Missing fixture profile.");
    f.repository.saveAgentProfile({ ...profile, permissions: { spawn_subagent: "ask" } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply("The user declined the members; no delegated work ran.")),
    );
    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Ask before dispatching members.",
    });
    for (let index = 0; index < f.team.members.length; index += 1) {
      await vi.waitFor(() => expect(f.approvalBroker.state().requests).toHaveLength(1));
      const request = f.approvalBroker.state().requests[0];
      if (!request) throw new Error("Missing member approval.");
      expect(request).toMatchObject({
        runId: accepted.runId,
        toolName: "spawn_subagent",
        manualOnly: true,
      });
      expect(f.repository.listChildSessions(f.session.id)).toHaveLength(0);
      f.approvalBroker.decide(
        { approvalId: request.id, decision: "deny" },
        { source: "local_control" },
      );
    }
    await f.internal.runPromises.get(accepted.runId);
    expect(f.repository.listChildSessions(f.session.id)).toHaveLength(0);
    expect(f.approvalBroker.state().requests).toHaveLength(0);
    expect(
      f.teams
        .getRunRecord(accepted.runId)
        ?.members.every(
          (member) =>
            member.status === "failed" && member.error?.includes("AGENT_TEAM_PERMISSION_DENIED"),
        ),
    ).toBe(true);
    expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
    const bindings = f.executionEvidenceStore.listTeamMemberBindings(accepted.runId);
    expect(bindings).toHaveLength(f.team.members.length);
    expect(
      bindings.every(
        (binding) =>
          binding.state === "failed" &&
          binding.childSessionId === null &&
          binding.childRunId === null,
      ),
    ).toBe(true);
  });

  it("starts configured team members under full access without repeating their profile ask", async () => {
    const f = fixture();
    const profile = f.repository.getAgentProfile("fixture-lead");
    if (!profile) throw new Error("Missing fixture profile.");
    f.repository.saveAgentProfile({ ...profile, permissions: { spawn_subagent: "ask" } });
    f.repository.updateSession(f.session.id, { permissionMode: "full_access" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply("All configured team members completed under full access.")),
    );
    const requests: ApprovalRequest[] = [];
    const originalRequest = f.approvalBroker.request.bind(f.approvalBroker);
    vi.spyOn(f.approvalBroker, "request").mockImplementation((request, signal) => {
      requests.push(request);
      const pending = originalRequest(request, signal);
      queueMicrotask(() => {
        if (f.approvalBroker.get(request.id))
          f.approvalBroker.decide(
            { approvalId: request.id, decision: "allow_once" },
            { source: "local_control" },
          );
      });
      return pending;
    });

    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Run the configured team without redundant approval.",
    });
    await f.internal.runPromises.get(accepted.runId);

    expect(requests).toEqual([]);
    expect(f.repository.getSession(f.session.id)?.permissionMode).toBe("full_access");
    expect(
      f.repository
        .listChildSessions(f.session.id)
        .map((child) => child.agentProfileId)
        .sort(),
    ).toEqual(f.team.members.map((member) => member.agentProfileId).sort());
    expect(
      f.teams
        .getRunRecord(accepted.runId)
        ?.members.every((member) => member.status === "completed"),
    ).toBe(true);
  });

  it.each(["primary", "plan"] as const)(
    "uses frozen team models after approval for a %s member and a SubAgent",
    async (role) => {
      const f = fixture();
      const lead = f.repository.getAgentProfile("fixture-lead");
      const reviewer = f.repository.getAgentProfile("fixture-reviewer");
      if (!lead || !reviewer || !f.session.providerId) throw new Error("Missing fixture profile.");
      f.repository.saveAgentProfile({ ...lead, permissions: { spawn_subagent: "ask" } });
      for (const modelId of ["global-a", "global-b", "review-model"]) {
        f.repository.insertModel({
          providerId: f.session.providerId,
          modelId,
          displayName: modelId,
          contextWindow: 128_000,
          maxOutputTokens: 2_048,
          inputModalities: ["text"],
          outputModalities: ["text"],
          toolCalls: true,
          parallelToolCalls: true,
          reasoningLevels: [],
          anthropicNoneBehavior: "disabled",
        });
      }
      const models = f.repository.getProvider(f.session.providerId)?.models ?? [];
      const modelA = models.find((model) => model.modelId === "global-a");
      const modelB = models.find((model) => model.modelId === "global-b");
      const reviewModel = models.find((model) => model.modelId === "review-model");
      if (!modelA || !modelB || !reviewModel) throw new Error("Missing fixture models.");
      f.repository.saveAgentProfile({ ...reviewer, role, modelId: reviewModel.id });
      f.repository.setSetting("subagents.modelOverride", { enabled: true, modelId: modelA.id });
      const bodies: WireBody[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: unknown, init?: RequestInit) => {
          bodies.push(wire(init));
          return reply("Team result with evidence.");
        }),
      );
      const accepted = await f.chat.send({ sessionId: f.session.id, text: "Run the team." });
      await vi.waitFor(() => expect(f.approvalBroker.state().requests).toHaveLength(1));
      const snapshot = f.teams.getRunRecord(accepted.runId)?.snapshot;
      expect(
        snapshot?.members.find((member) => member.agentProfileId === "fixture-worker"),
      ).toMatchObject({ modelId: modelA.id });
      expect(
        snapshot?.members.find((member) => member.agentProfileId === "fixture-reviewer"),
      ).toMatchObject({ modelId: reviewModel.id, profileRole: role });
      f.repository.setSetting("subagents.modelOverride", { enabled: true, modelId: modelB.id });
      for (let index = 0; index < f.team.members.length; index += 1) {
        await vi.waitFor(() => expect(f.approvalBroker.state().requests).toHaveLength(1));
        const request = f.approvalBroker.state().requests[0];
        if (!request) throw new Error("Missing member approval.");
        f.approvalBroker.decide(
          { approvalId: request.id, decision: "allow_once" },
          { source: "local_control" },
        );
      }
      await f.internal.runPromises.get(accepted.runId);
      const children = f.repository.listChildSessions(f.session.id);
      expect(children.find((child) => child.agentProfileId === "fixture-worker")?.modelId).toBe(
        modelA.id,
      );
      expect(children.find((child) => child.agentProfileId === "fixture-reviewer")?.modelId).toBe(
        reviewModel.id,
      );
      expect(teamMemberBody(bodies, "MEMBER_IMPLEMENTATION")?.model).toBe("global-a");
      expect(teamMemberBody(bodies, "MEMBER_REVIEW")?.model).toBe("review-model");
    },
  );

  it("allows a read-only lead to run only read-only team members", async () => {
    const f = fixture();
    const profile = f.repository.getAgentProfile("fixture-lead");
    if (!profile) throw new Error("Missing fixture profile.");
    f.repository.saveAgentProfile({ ...profile, readOnly: true });
    const memberRequests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        const text = wireText(body);
        if (isTeamMemberWire(body)) memberRequests.push(text);
        return reply("Read-only evidence.");
      }),
    );
    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Review without modifying files.",
    });
    await f.internal.runPromises.get(accepted.runId);
    expect(
      f.repository.listChildSessions(f.session.id).map((child) => child.agentProfileId),
    ).toEqual(["fixture-reviewer"]);
    expect(memberRequests).toHaveLength(1);
    expect(memberRequests[0]).toContain("MEMBER_REVIEW");
    expect(f.teams.getRunRecord(accepted.runId)?.members.map((member) => member.status)).toEqual([
      "failed",
      "completed",
    ]);
    const bindings = f.executionEvidenceStore.listTeamMemberBindings(accepted.runId);
    expect(bindings.map((binding) => binding.state)).toEqual(["failed", "settled"]);
    expect(bindings.map((binding) => binding.memberId)).toEqual(
      f.team.members.map((member) => member.id),
    );
  });

  it("does not start a team when the turn was sent with teams disabled", async () => {
    const entered = deferred<void>();
    const proceed = deferred<void>();
    let first = true;
    const f = fixture({
      syncWorkspace: async () => {
        if (first) {
          first = false;
          entered.resolve();
          await proceed.promise;
        }
      },
    });
    f.teams.setSessionSelection({ sessionId: f.session.id, teamId: f.team.id, enabled: false });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply("Ordinary single-agent answer.")),
    );
    const sending = f.chat.send({ sessionId: f.session.id, text: "Ordinary turn." });
    await entered.promise;
    f.teams.setSessionSelection({ sessionId: f.session.id, teamId: f.team.id, enabled: true });
    proceed.resolve();
    const accepted = await sending;
    await f.internal.runPromises.get(accepted.runId);
    expect(f.teams.getRunRecord(accepted.runId)).toBeNull();
    expect(f.repository.listChildSessions(f.session.id)).toHaveLength(0);
    expect(f.executionEvidenceStore.listTeamMemberBindings(accepted.runId)).toHaveLength(0);
  });
});
