import { describe, expect, it, vi } from "vitest";
import type { ChatSendInput, ModelConfig, SessionView } from "../../shared/domain";
import { AgentProfileService } from "../agents/agent-profile-service";
import { PermissionStore } from "../permissions/permission-store";
import { runtimeContextSchema } from "../prompts/runtime-context";
import { RuntimeService } from "../runtime/runtime-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { ChatService } from "./chat-service";
import { DelegatedTaskRegistry } from "./delegated-task-service";

const worker = {
  id: "worker",
  name: "Worker",
  description: "Worker profile",
  role: "subagent",
  enabled: true,
  readOnly: false,
  modelId: null,
  permissions: {},
  toolAllowlist: [],
};

const session = {
  id: "parent",
  agentProfileId: "primary",
  agentMode: "code",
  providerId: "provider",
  modelId: "model",
  workspacePath: null,
  permissionMode: "full_access",
  executionMode: "host",
  reasoningLevel: null,
} as SessionView;

type ToolResult = { output: string; isError: boolean };
type Internals = {
  activeSubagents: number;
  subagentWaiters: Array<() => void>;
  managedCollaborators: Map<string, unknown>;
  preparingControllers: Map<string, AbortController>;
  delegatedTasks: Map<string, DelegatedTaskRegistry<ToolResult>>;
  workbench: { queued: ReturnType<typeof vi.fn> };
  prepareSend(input: ChatSendInput, signal: AbortSignal): Promise<{ runId: string }>;
  acquireSubagentSlot(signal?: AbortSignal): Promise<void>;
  releaseSubagentSlot(): void;
  prepareSendWithSlot(input: ChatSendInput, signal: AbortSignal): Promise<{ runId: string }>;
  runSubagent(session: SessionView, signal: AbortSignal, args: object): Promise<ToolResult>;
  startCoordinatedAgents(input: object, args: object): Promise<ToolResult>;
  executeOwnedToolCall(input: object, lease: () => void): Promise<ToolResult>;
  availableTools(session: SessionView, model: ModelConfig): Promise<Array<{ name: string }>>;
  buildSystemPrompt(
    session: SessionView,
    model: ModelConfig,
    runId: string,
    tools: unknown[],
  ): Promise<string>;
  buildRuntimePromptContext(
    session: SessionView,
    model: ModelConfig,
    runId: string,
    tools: unknown[],
  ): Promise<string>;
};

function fixture(limit?: number) {
  const settings = new Map<string, unknown>();
  if (limit !== undefined) settings.set("subagents.maxConcurrent", limit);
  const insertSession = vi.fn(() => ({ id: "child", status: "idle" }));
  const repository = {
    getSetting: (key: string) => settings.get(key),
    setSetting: (key: string, value: unknown) => settings.set(key, value),
    removeSetting: (key: string) => settings.delete(key),
    getSession: (id: string) =>
      id === "child" ? { id, parentSessionId: session.id, status: "idle" } : session,
    updateSession: (id: string, updates: object) => ({ id, ...updates }),
    getAgentProfile: () => null,
    listAgentProfiles: () => [worker],
    getModel: () => ({ id: "model", providerId: "provider", enabled: true }),
    getProvider: () => ({ id: "provider" }),
    listSessionExtensionIds: () => [],
    listSessionTodos: () => [],
    insertSession,
    getMessages: () => [],
  };
  const chat = new ChatService({
    repository,
    appVersion: "1.3.8",
    promptDirectory: `${process.cwd()}/resources/prompts`,
    extensionService: {
      buildSessionContext: async () => ({ skills: [], mcpServers: [], text: "" }),
    },
    projectInstructionService: { discover: async () => [] },
    mcpService: {
      list: () => [],
      toolDefinitions: async () => [],
      enabledServerNames: () => [],
      pluginMcpServerIds: () => new Set(),
    },
    customToolService: { list: async () => [] },
    toolRegistry: { descriptors: () => [{ name: "spawn_subagent" }, { name: "read_file" }] },
    permissions: new PermissionStore(),
    agentProfileService: { syncWorkspace: async () => undefined },
    emit: vi.fn(),
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  return { chat, internal: chat as unknown as Internals, settings, repository, insertSession };
}

function compactFixture() {
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  const provider = repository.insertProvider({
    name: "Fixture",
    baseUrl: "https://fixture.invalid/v1",
    protocol: "openai_responses",
    authMode: "bearer",
    customHeaderName: null,
  });
  repository.insertModel({
    providerId: provider.id,
    modelId: "fixture",
    displayName: "Fixture",
    contextWindow: 100000,
    maxOutputTokens: 4096,
    inputModalities: ["text"],
    outputModalities: ["text"],
    toolCalls: true,
    parallelToolCalls: true,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  });
  const model = repository.getProvider(provider.id)?.models[0];
  if (!model) throw new Error("fixture model missing");
  const common = {
    providerId: provider.id,
    modelId: model.id,
    agentProfileId: "primary",
    workspacePath: null,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "request_approval" as const,
    executionMode: "host" as const,
    patchOnly: false,
  };
  const parent = repository.insertSession({ ...common, title: "Parent" });
  const child = repository.insertSession({ ...common, title: "Child", parentSessionId: parent.id });
  repository.appendMessage({
    sessionId: child.id,
    role: "user",
    parts: [{ type: "text", text: "Goal" }],
  });
  repository.appendMessage({
    sessionId: child.id,
    role: "assistant",
    parts: [{ type: "text", text: "Findings" }],
  });
  const chat = new ChatService({
    repository,
    approvalBroker: { cancelSession: vi.fn() },
    questionBroker: { cancelSession: vi.fn() },
    emit: vi.fn(),
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  return { database, repository, child, chat };
}

describe("disabling subagents", () => {
  it("defaults to three, persists zero and validates/clamps numeric limits", () => {
    const { chat, settings } = fixture();
    expect(chat.getAgentRuntimeSettings().maxConcurrentSubagents).toBe(3);
    expect(chat.setAgentRuntimeSettings({ maxConcurrentSubagents: 0 }).maxConcurrentSubagents).toBe(
      0,
    );
    expect(chat.getAgentRuntimeSettings().maxConcurrentSubagents).toBe(0);
    expect(
      chat.setAgentRuntimeSettings({ maxConcurrentSubagents: -1 }).maxConcurrentSubagents,
    ).toBe(0);
    expect(
      chat.setAgentRuntimeSettings({ maxConcurrentSubagents: 100 }).maxConcurrentSubagents,
    ).toBe(8);
    for (const invalid of [Number.NaN, Infinity, -Infinity]) {
      expect(() => chat.setAgentRuntimeSettings({ maxConcurrentSubagents: invalid })).toThrow();
      expect(settings.get("subagents.maxConcurrent")).toBe(8);
    }
  });

  it("refuses to disable running, queued or cleaning-up children", async () => {
    const { chat, internal } = fixture(1);
    await internal.acquireSubagentSlot();
    const controller = new AbortController();
    const pending = internal.acquireSubagentSlot(controller.signal);
    const rejected = expect(pending).rejects.toThrow();
    expect(internal.subagentWaiters).toHaveLength(1);
    expect(() => chat.setAgentRuntimeSettings({ maxConcurrentSubagents: 0 })).toThrow();
    expect(chat.getAgentRuntimeSettings().maxConcurrentSubagents).toBe(1);
    controller.abort();
    await rejected;
    internal.releaseSubagentSlot();
    internal.managedCollaborators.set("child", {});
    expect(() => chat.setAgentRuntimeSettings({ maxConcurrentSubagents: 0 })).toThrow(
      "SUBAGENTS_BUSY",
    );
    expect(chat.getAgentRuntimeSettings().maxConcurrentSubagents).toBe(1);
    internal.managedCollaborators.clear();
    expect(chat.setAgentRuntimeSettings({ maxConcurrentSubagents: 0 }).maxConcurrentSubagents).toBe(
      0,
    );
  });

  it("waits for accepted delegated work and child preparation but ignores completed work and parent preparation", async () => {
    const { chat, internal } = fixture(1);
    let resolve!: (result: ToolResult) => void;
    const promise = new Promise<ToolResult>((finish) => {
      resolve = finish;
    });
    const tasks = new DelegatedTaskRegistry<ToolResult>();
    tasks.add({ id: "task", label: "task", startedAt: "2026-11-30T00:00:00.000Z", promise });
    internal.delegatedTasks.set("parent-run", tasks);
    expect(() => chat.setAgentRuntimeSettings({ maxConcurrentSubagents: 0 })).toThrow(
      "SUBAGENTS_BUSY",
    );
    tasks.markRunning("task");
    expect(() => chat.setAgentRuntimeSettings({ maxConcurrentSubagents: 0 })).toThrow(
      "SUBAGENTS_BUSY",
    );
    resolve({ isError: false, output: "done" });
    await promise;
    internal.preparingControllers.set("child", new AbortController());
    expect(() => chat.setAgentRuntimeSettings({ maxConcurrentSubagents: 0 })).toThrow(
      "SUBAGENTS_BUSY",
    );
    internal.preparingControllers.delete("child");
    internal.preparingControllers.set("parent", new AbortController());
    expect(chat.setAgentRuntimeSettings({ maxConcurrentSubagents: 0 }).maxConcurrentSubagents).toBe(
      0,
    );
  });

  it("rejects child admission immediately, clears its queued state and still admits a parent", async () => {
    const { internal } = fixture(0);
    await expect(internal.acquireSubagentSlot()).rejects.toThrow("SUBAGENTS_DISABLED");
    expect(internal.activeSubagents).toBe(0);
    expect(internal.subagentWaiters).toHaveLength(0);
    const queued = vi.spyOn(internal.workbench, "queued");
    internal.prepareSend = vi.fn(async () => ({ runId: "parent-run" }));
    await expect(
      internal.prepareSendWithSlot(
        { sessionId: "child", text: "task" },
        new AbortController().signal,
      ),
    ).rejects.toThrow("SUBAGENTS_DISABLED");
    expect(queued.mock.calls).toEqual([
      ["child", true],
      ["child", false],
    ]);
    expect(internal.prepareSend).not.toHaveBeenCalled();
    await expect(
      internal.prepareSendWithSlot(
        { sessionId: "parent", text: "task" },
        new AbortController().signal,
      ),
    ).resolves.toEqual({ runId: "parent-run" });
    expect(internal.prepareSend).toHaveBeenCalledOnce();
  });

  it("rejects delegated and coordinated execution without creating a session", async () => {
    const { internal, insertSession } = fixture(0);
    const signal = new AbortController().signal;
    await expect(internal.runSubagent(session, signal, { task: "inspect" })).resolves.toMatchObject(
      {
        isError: true,
        output: expect.stringContaining("SUBAGENTS_DISABLED"),
      },
    );
    await expect(
      internal.startCoordinatedAgents({ session, runId: "run", signal }, {}),
    ).resolves.toMatchObject({
      isError: true,
      output: expect.stringContaining("SUBAGENTS_DISABLED"),
    });
    for (const name of ["spawn_subagent", "coordinate_agents"]) {
      await expect(
        internal.executeOwnedToolCall(
          { session, runId: "run", signal, toolCall: { name, callId: name, arguments: "{}" } },
          () => undefined,
        ),
      ).resolves.toMatchObject({
        isError: true,
        output: expect.stringContaining("SUBAGENTS_DISABLED"),
      });
    }
    expect(insertSession).not.toHaveBeenCalled();
  });

  it.each(["code", "work"] as const)(
    "hides only delegation tools in %s mode",
    async (agentMode) => {
      const { chat, internal } = fixture(0);
      const current = { ...session, agentMode };
      const model = { toolCalls: true, inputModalities: ["text"] } as ModelConfig;
      const disabled = (await internal.availableTools(current, model)).map((tool) => tool.name);
      expect(disabled).toContain("read_file");
      expect(disabled).not.toContain("spawn_subagent");
      expect(disabled).not.toContain("coordinate_agents");
      chat.setAgentRuntimeSettings({ maxConcurrentSubagents: 1 });
      const enabled = (await internal.availableTools(current, model)).map((tool) => tool.name);
      expect(enabled).toContain("spawn_subagent");
      expect(enabled).toContain("coordinate_agents");
    },
  );

  it.each(["code", "work"] as const)(
    "does not expose recursive coordination to a %s child",
    async (agentMode) => {
      const { internal } = fixture(1);
      const model = { toolCalls: true, inputModalities: ["text"] } as ModelConfig;
      const parent = (await internal.availableTools({ ...session, agentMode }, model)).map(
        (tool) => tool.name,
      );
      const child = (
        await internal.availableTools({ ...session, agentMode, parentSessionId: "parent" }, model)
      ).map((tool) => tool.name);
      expect(parent).toContain("coordinate_agents");
      expect(child).toContain("read_file");
      expect(child).not.toContain("coordinate_agents");
      expect(child).not.toContain("spawn_subagent");
    },
  );

  it("reports disabled and no profiles in the real assembled runtime prompt", async () => {
    const { internal } = fixture(0);
    const model = {
      modelId: "fixture",
      contextWindow: 10000,
      maxOutputTokens: 1000,
      inputModalities: ["text"],
      toolCalls: true,
      parallelToolCalls: true,
    } as ModelConfig;
    const target = { ...session, id: "019ae23e-37d1-7e1f-8ed4-4dc56f380001" };
    const stablePrompt = await internal.buildSystemPrompt(
      target,
      model,
      "019ae23e-37d1-7e1f-8ed4-4dc56f380002",
      [],
    );
    const runtimePrompt = await internal.buildRuntimePromptContext(
      target,
      model,
      "019ae23e-37d1-7e1f-8ed4-4dc56f380002",
      [],
    );
    expect(stablePrompt).not.toContain('"max_concurrent"');
    expect(stablePrompt).not.toContain('"disabled"');
    expect(runtimePrompt).toMatch(/"max_concurrent":\s*0/);
    expect(runtimePrompt).toMatch(/"disabled":\s*true/);
    expect(runtimePrompt).toMatch(/"profiles":\s*\[\s*\]/);

    const enabled = fixture(2);
    const enabledStable = await enabled.internal.buildSystemPrompt(
      target,
      model,
      "019ae23e-37d1-7e1f-8ed4-4dc56f380003",
      [],
    );
    const enabledRuntime = await enabled.internal.buildRuntimePromptContext(
      target,
      model,
      "019ae23e-37d1-7e1f-8ed4-4dc56f380003",
      [],
    );
    expect(enabledStable).toBe(stablePrompt);
    expect(enabledRuntime).toMatch(/"max_concurrent":\s*2/);
    expect(enabledRuntime).toMatch(/"disabled":\s*false/);
    expect(enabledRuntime).toContain('"id": "worker"');
  });

  it("rejects manual @worker before creating a child session", async () => {
    const { internal, repository, insertSession } = fixture(0);
    Object.assign(repository, {
      trackSessionMessageRevision: () => ({ revision: 0, rewriteRevision: 0, dataVersion: 0 }),
      getLastMessageIdentity: () => null,
      verifiedPlainTextPrefix: () => 0,
      toolHistoryBatchAsync: async () => ({ events: [], lastSeq: 0, exhausted: true }),
    });
    await expect(
      internal.prepareSend(
        { sessionId: "parent", text: "@worker inspect" },
        new AbortController().signal,
      ),
    ).rejects.toThrow("SUBAGENTS_DISABLED");
    expect(insertSession).not.toHaveBeenCalled();
  });

  it("rechecks the disable switch after asynchronous write-scope validation", async () => {
    const { chat, internal, insertSession } = fixture(1);
    const child = internal.runSubagent(
      { ...session, workspacePath: process.cwd() },
      new AbortController().signal,
      { task: "inspect", agent: "worker", write_scope: ["package.json"] },
    );
    chat.setAgentRuntimeSettings({ maxConcurrentSubagents: 0 });
    await expect(child).resolves.toMatchObject({
      isError: true,
      output: expect.stringContaining("SUBAGENTS_DISABLED"),
    });
    expect(insertSession).not.toHaveBeenCalled();
  });

  it("rejects direct and slash-command compaction for a disabled historical child", async () => {
    const { database, repository, child, chat } = compactFixture();
    const prepare = vi.spyOn(chat.contextCompaction, "prepare");
    repository.setSetting("subagents.maxConcurrent", 0);
    try {
      expect(() => chat.compactSession(child.id)).toThrow("SUBAGENTS_DISABLED");
      await expect(chat.send({ sessionId: child.id, text: "/compact" })).rejects.toThrow(
        "SUBAGENTS_DISABLED",
      );
      expect(prepare).not.toHaveBeenCalled();
      expect(repository.getMessages(child.id)).toHaveLength(2);
      expect(chat.activeConversationCount()).toBe(0);
    } finally {
      await chat.shutdown();
      database.close();
    }
  });

  it("cannot disable while a historical child's compaction is still running", async () => {
    const { database, repository, child, chat } = compactFixture();
    repository.setSetting("subagents.maxConcurrent", 1);
    let release!: () => void;
    const pending = new Promise<void>((done) => {
      release = done;
    });
    const prepare = vi.spyOn(chat.contextCompaction, "prepare").mockImplementation(async () => {
      await pending;
      return [];
    });
    try {
      chat.compactSession(child.id);
      await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce());
      expect(() => chat.setAgentRuntimeSettings({ maxConcurrentSubagents: 0 })).toThrow(
        "SUBAGENTS_BUSY",
      );
      expect(chat.getAgentRuntimeSettings().maxConcurrentSubagents).toBe(1);
      release();
      await vi.waitFor(() => expect(chat.activeConversationCount()).toBe(0));
      expect(
        chat.setAgentRuntimeSettings({ maxConcurrentSubagents: 0 }).maxConcurrentSubagents,
      ).toBe(0);
    } finally {
      release();
      await chat.shutdown();
      database.close();
    }
  });

  it.each([false, true])(
    "keeps the child reserved while its completion hook settles (runtime=%s)",
    async (withRuntime) => {
      const database = openDatabase(":memory:");
      const repository = new Repository(database);
      new AgentProfileService(repository);
      const provider = repository.insertProvider({
        name: "Fixture",
        baseUrl: "https://fixture.invalid/v1",
        protocol: "openai_responses",
        authMode: "bearer",
        customHeaderName: null,
      });
      repository.insertModel({
        providerId: provider.id,
        modelId: "fixture",
        displayName: "Fixture",
        contextWindow: 100000,
        maxOutputTokens: 4096,
        inputModalities: ["text"],
        outputModalities: ["text"],
        toolCalls: true,
        parallelToolCalls: true,
        reasoningLevels: [],
        anthropicNoneBehavior: "disabled",
      });
      const model = repository.getProvider(provider.id)?.models[0];
      if (!model) throw new Error("fixture model missing");
      const parent = repository.insertSession({
        title: "Parent",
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
      const chat = new ChatService({
        repository,
        ...(withRuntime ? { runtimeService: new RuntimeService(database, repository) } : {}),
        agentProfileService: { syncWorkspace: async () => undefined },
        approvalBroker: { cancelSession: vi.fn() },
        questionBroker: { cancelSession: vi.fn() },
        emit: vi.fn(),
      } as unknown as ConstructorParameters<typeof ChatService>[0]);
      const internal = chat as unknown as Internals & {
        executeRun: ReturnType<typeof vi.fn>;
        runPluginHooks: ReturnType<typeof vi.fn>;
        activeRuns: Map<string, AbortController>;
      };
      let finishHook!: () => void;
      const hookGate = new Promise<void>((resolve) => {
        finishHook = resolve;
      });
      internal.runPluginHooks = vi.fn(async (event: string) => {
        if (event === "SubagentStop") await hookGate;
      });
      internal.executeRun = vi.fn(async (input: { session: SessionView }) => {
        repository.appendMessage({
          sessionId: input.session.id,
          role: "assistant",
          parts: [{ type: "text", text: "Completed." }],
        });
        repository.updateSession(input.session.id, { status: "idle" });
        internal.activeRuns.delete(input.session.id);
        return "completed";
      });
      const parentController = new AbortController();
      let task: { promise: Promise<ToolResult>; childSessionId?: string | null } | undefined;
      try {
        const scheduled = await internal.executeOwnedToolCall(
          {
            session: parent,
            runId: "parent-run",
            signal: parentController.signal,
            toolCall: {
              name: "spawn_subagent",
              callId: "spawn",
              arguments: JSON.stringify({ task: "Inspect", agent: "general" }),
            },
          },
          () => undefined,
        );
        expect(scheduled.isError).toBe(false);
        task = [...(internal.delegatedTasks.get("parent-run")?.values() ?? [])][0];
        if (!task) throw new Error("delegated task missing");
        await vi.waitFor(() => expect(internal.runPluginHooks).toHaveBeenCalledOnce());
        const childId = task.childSessionId;
        if (!childId) throw new Error("child session missing");
        expect(chat.isSessionBusy(childId)).toBe(true);
        const count = repository.getMessages(childId).length;
        await expect(chat.send({ sessionId: childId, text: "next run" })).rejects.toThrow(
          "正在运行",
        );
        expect(() => chat.compactSession(childId)).toThrow("正在运行");
        expect(internal.executeRun).toHaveBeenCalledOnce();
        expect(repository.getMessages(childId)).toHaveLength(count);
        finishHook();
        await expect(task.promise).resolves.toMatchObject({ isError: false });
        expect(chat.isSessionBusy(childId)).toBe(false);
        await expect(chat.send({ sessionId: childId, text: "next run" })).resolves.toEqual({
          runId: expect.any(String),
        });
        expect(internal.executeRun).toHaveBeenCalledTimes(2);
      } finally {
        finishHook();
        parentController.abort();
        await task?.promise;
        await chat.shutdown();
        database.close();
      }
    },
  );

  it("keeps ordinary parent sends working with real persistence", async () => {
    const database = openDatabase(":memory:");
    const repository = new Repository(database);
    const provider = repository.insertProvider({
      name: "Fixture",
      baseUrl: "http://127.0.0.1:1/v1",
      protocol: "openai_responses",
      authMode: "bearer",
      customHeaderName: null,
    });
    repository.insertModel({
      providerId: provider.id,
      modelId: "fixture",
      displayName: "Fixture",
      contextWindow: 10000,
      maxOutputTokens: 1000,
      inputModalities: ["text"],
      outputModalities: ["text"],
      toolCalls: false,
      parallelToolCalls: false,
      reasoningLevels: ["none"],
      anthropicNoneBehavior: "disabled",
    });
    const model = repository.getProvider(provider.id)?.models[0];
    if (!model) throw new Error("fixture model missing");
    const parent = repository.insertSession({
      title: "Fixture",
      providerId: provider.id,
      modelId: model.id,
      agentProfileId: "primary",
      workspacePath: null,
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "request_approval",
      executionMode: "host",
      patchOnly: false,
    });
    repository.setSetting("subagents.maxConcurrent", 0);
    const chat = new ChatService({
      repository,
      agentProfileService: { syncWorkspace: vi.fn() },
      approvalBroker: { cancelSession: vi.fn() },
      questionBroker: { cancelSession: vi.fn() },
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const internal = chat as unknown as { executeRun: () => Promise<void> };
    const run = vi.spyOn(internal, "executeRun").mockResolvedValue(undefined);
    try {
      await chat.send({ sessionId: parent.id, text: "ordinary parent task" });
      await run.mock.results[0]?.value;
      expect(run).toHaveBeenCalledOnce();
      expect(repository.getMessages(parent.id)).toEqual(
        expect.arrayContaining([expect.objectContaining({ role: "user" })]),
      );
    } finally {
      await chat.shutdown();
      database.close();
    }
  });
});

describe("subagent runtime context schema", () => {
  const runtime = {
    app_version: "1.3.8",
    session_id: "019ae23e-37d1-7e1f-8ed4-4dc56f380001",
    turn_id: "019ae23e-37d1-7e1f-8ed4-4dc56f380002",
    agent_depth: 0,
    locale: "zh-CN",
    os: "Windows",
    shell: "PowerShell",
    workspace_path: "none",
    workspace_trusted: false,
    permission_mode: "full_access",
    execution_isolation: "host",
    model: {
      id: "fixture",
      context_window: 10000,
      max_output_tokens: 1000,
      input_modalities: ["text"],
      tool_calls: true,
      parallel_tool_calls: true,
      reasoning_level: null,
    },
    available_tools: [],
    enabled_skills: [],
    enabled_mcp_servers: [],
    agent_profile: null,
  };
  it("accepts zero and disabled, while keeping older runtime data compatible", () => {
    expect(
      runtimeContextSchema.safeParse({
        ...runtime,
        subagents: { max_concurrent: 0, disabled: true, profiles: [] },
      }).success,
    ).toBe(true);
    expect(
      runtimeContextSchema.safeParse({ ...runtime, subagents: { max_concurrent: 3, profiles: [] } })
        .success,
    ).toBe(true);
    for (const count of [-1, 9])
      expect(
        runtimeContextSchema.safeParse({
          ...runtime,
          subagents: { max_concurrent: count, profiles: [] },
        }).success,
      ).toBe(false);
  });
});
