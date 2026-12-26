import { describe, expect, it, vi } from "vitest";
import type { ModelConfig, ProviderView, SessionView } from "../../shared/domain";
import type { ModelRequestContext } from "../providers/model-stream";
import { CoordinationLeaseError } from "../workspace/file-lock-service";
import { ChatService } from "./chat-service";

function finalOutput(output: string) {
  return {
    output,
    messageId: "final-message",
    seq: 3,
    truncated: false,
    scanLimited: false,
    unscannedSeq: null,
  };
}

function fixture(limit = 2) {
  const settings = new Map<string, unknown>([["subagents.maxConcurrent", limit]]);
  const repository = {
    getSetting: (key: string) => settings.get(key),
    setSetting: (key: string, value: unknown) => settings.set(key, value),
    removeSetting: (key: string) => settings.delete(key),
    listSessionTodos: () => [],
    getSession: () => ({ parentSessionId: "parent" }),
    updateSession: (id: string, updates: object) => ({ id, ...updates }),
  };
  const chat = new ChatService({ repository, emit: vi.fn() } as unknown as ConstructorParameters<
    typeof ChatService
  >[0]);
  return chat as unknown as {
    activeSubagents: number;
    subagentWaiters: Array<() => void>;
    runPromises: Map<string, Promise<void>>;
    prepareSend: ReturnType<typeof vi.fn>;
    prepareSendWithSlot: (
      input: { sessionId: string; text: string },
      signal: AbortSignal,
    ) => Promise<{ runId: string }>;
    acquireSubagentSlot: (signal?: AbortSignal) => Promise<void>;
    releaseSubagentSlot: () => void;
    setAgentRuntimeSettings: ChatService["setAgentRuntimeSettings"];
  };
}

describe("Subagent concurrency", () => {
  it("reserves slots before waking queued work and never exceeds the limit", async () => {
    const chat = fixture();
    await Promise.all([chat.acquireSubagentSlot(), chat.acquireSubagentSlot()]);
    let started = 0;
    const queued = Array.from({ length: 6 }, () =>
      chat.acquireSubagentSlot().then(() => {
        started += 1;
      }),
    );
    expect(chat.activeSubagents).toBe(2);
    expect(chat.subagentWaiters).toHaveLength(6);
    chat.releaseSubagentSlot();
    await vi.waitFor(() => expect(started).toBe(1));
    expect(started).toBe(1);
    expect(chat.activeSubagents).toBe(2);
    expect(() => chat.setAgentRuntimeSettings({ maxConcurrentSubagents: 1 })).toThrow("新上限");
    for (let index = 0; index < 5; index += 1) {
      chat.releaseSubagentSlot();
      await Promise.resolve();
      expect(chat.activeSubagents).toBeLessThanOrEqual(2);
    }
    await Promise.all(queued);
    chat.releaseSubagentSlot();
    chat.releaseSubagentSlot();
    expect(chat.activeSubagents).toBe(0);
  });

  it("removes cancelled queued work and releases slots only after child execution ends", async () => {
    const chat = fixture(1);
    let finish!: () => void;
    chat.prepareSend = vi.fn(async () => {
      chat.runPromises.set(
        "child",
        new Promise<void>((done) => {
          finish = done;
        }),
      );
      return { runId: "child" };
    });
    await chat.prepareSendWithSlot(
      { sessionId: "child", text: "task" },
      new AbortController().signal,
    );
    expect(chat.activeSubagents).toBe(1);
    const controller = new AbortController();
    const waiting = chat.prepareSendWithSlot(
      { sessionId: "queued", text: "task" },
      controller.signal,
    );
    const rejected = expect(waiting).rejects.toThrow("取消");
    controller.abort();
    await rejected;
    expect(chat.subagentWaiters).toHaveLength(0);
    expect(chat.prepareSend).toHaveBeenCalledTimes(1);
    expect(chat.activeSubagents).toBe(1);
    finish();
    await Promise.resolve();
    expect(chat.activeSubagents).toBe(0);
  });

  it.each([6, 8])("dispatches %i children concurrently and drains queued work", async (limit) => {
    const settings = new Map<string, unknown>([["subagents.maxConcurrent", limit]]);
    const sessions = new Map<string, SessionView>();
    const profile = {
      id: "worker",
      name: "Worker",
      role: "subagent",
      enabled: true,
      readOnly: false,
      permissions: {},
      toolAllowlist: [],
      modelId: null,
    };
    const parent = {
      id: "parent",
      agentProfileId: "primary",
      providerId: "provider",
      modelId: "model",
      workspacePath: null,
    } as SessionView;
    sessions.set(parent.id, parent);
    let childSequence = 0;
    const chat = new ChatService({
      repository: {
        getSetting: (key: string) => settings.get(key) ?? null,
        setSetting: (key: string, value: unknown) => settings.set(key, value),
        getSession: (id: string) => sessions.get(id) ?? null,
        insertSession: (input: Partial<SessionView>) => {
          const child = { ...input, id: `child-${++childSequence}`, status: "idle" } as SessionView;
          sessions.set(child.id, child);
          return child;
        },
        getAgentProfile: (id: string) => (id === "worker" ? profile : null),
        listAgentProfiles: () => [profile],
        getModel: () => ({ id: "model", providerId: "provider", enabled: true }),
        getProvider: () => ({ id: "provider" }),
        listSessionExtensionIds: () => [],
        getAssistantFinalOutput: () => finalOutput("Done"),
      },
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const internal = chat as unknown as {
      activeSubagents: number;
      subagentWaiters: Array<() => void>;
      runPromises: Map<string, Promise<void>>;
      prepareSend: ReturnType<typeof vi.fn>;
      prepareSendWithSlot: (input: object, signal: AbortSignal) => Promise<{ runId: string }>;
      runSubagent: (
        session: SessionView,
        signal: AbortSignal,
        args: object,
      ) => Promise<{ output: string; isError: boolean }>;
    };
    vi.spyOn(chat.workbench, "queued").mockImplementation(() => undefined);
    const started: string[] = [];
    const finishers = new Map<string, () => void>();
    let peak = 0;
    internal.prepareSend = vi.fn(async (input: { sessionId: string; runId: string }) => {
      started.push(input.sessionId);
      peak = Math.max(peak, internal.activeSubagents);
      internal.runPromises.set(
        input.runId,
        new Promise<void>((resolve) => finishers.set(input.runId, resolve)),
      );
      return { runId: input.runId };
    });
    Object.defineProperty(chat, "send", {
      value: (input: object, signal: AbortSignal) => internal.prepareSendWithSlot(input, signal),
    });
    Object.defineProperty(chat, "waitForRun", {
      value: (runId: string) => internal.runPromises.get(runId),
    });
    const controllers = Array.from({ length: limit + 2 }, () => new AbortController());
    const runs = controllers.map((controller, index) =>
      internal.runSubagent(parent, controller.signal, { task: `task ${index}`, agent: "worker" }),
    );
    try {
      await vi.waitFor(() => expect(started).toHaveLength(limit));
      expect(internal.activeSubagents).toBe(limit);
      expect(internal.subagentWaiters).toHaveLength(2);
      expect(peak).toBe(limit);
      const firstTwo = [...finishers.values()].slice(0, 2);
      for (const finish of firstTwo) finish();
      await vi.waitFor(() => expect(started).toHaveLength(limit + 2));
      expect(started).toEqual(Array.from({ length: limit + 2 }, (_, i) => `child-${i + 1}`));
      expect(internal.activeSubagents).toBe(limit);
      for (const finish of finishers.values()) finish();
      const results = await Promise.all(runs);
      expect(results).toHaveLength(limit + 2);
      expect(results.every((result) => !result.isError && result.output === "Done")).toBe(true);
      await vi.waitFor(() => expect(internal.activeSubagents).toBe(0));
      expect(internal.subagentWaiters).toHaveLength(0);
    } finally {
      for (const controller of controllers) controller.abort();
      for (const finish of finishers.values()) finish();
      await Promise.allSettled(runs);
    }
  });

  it("passes the correct child depth into prompt assembly", async () => {
    const chat = new ChatService({
      appVersion: "1.2.3",
      promptDirectory: `${process.cwd()}/resources/prompts`,
      repository: {
        getSetting: () => null,
        getAgentProfile: () => null,
        listAgentProfiles: () => [],
        getMessages: () => [],
      },
      extensionService: {
        buildSessionContext: async () => ({ skills: [], mcpServers: [], text: "" }),
      },
      projectInstructionService: { discover: async () => [] },
      mcpService: { enabledServerNames: () => [] },
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const internal = chat as unknown as {
      buildSystemPrompt: (
        session: SessionView,
        model: unknown,
        runId: string,
        tools: unknown[],
      ) => Promise<string>;
      buildRuntimePromptContext: (
        session: SessionView,
        model: unknown,
        runId: string,
        tools: unknown[],
      ) => Promise<string>;
    };
    const child = {
      id: "019ae23e-37d1-7e1f-8ed4-4dc56f380001",
      parentSessionId: "parent",
      agentMode: "code",
      workspacePath: null,
      permissionMode: "full_access",
      executionMode: "host",
      reasoningLevel: null,
    } as SessionView;
    const model = {
      modelId: "fixture",
      contextWindow: 10000,
      maxOutputTokens: 1000,
      inputModalities: ["text"],
      toolCalls: true,
      parallelToolCalls: true,
    };
    const childStable = await internal.buildSystemPrompt(
      child,
      model,
      "019ae23e-37d1-7e1f-8ed4-4dc56f380002",
      [],
    );
    const childRuntime = await internal.buildRuntimePromptContext(
      child,
      model,
      "019ae23e-37d1-7e1f-8ed4-4dc56f380002",
      [],
    );
    expect(childStable).toContain("# 子 Agent 职责");
    expect(childStable).toContain("命令工具的工作区只读");
    expect(childStable).not.toContain('"agent_depth"');
    expect(childRuntime).toMatch(/"agent_depth":\s*1/);
    expect(childRuntime).not.toContain("# 子 Agent 职责");

    const parentStable = await internal.buildSystemPrompt(
      { ...child, parentSessionId: null },
      model,
      "019ae23e-37d1-7e1f-8ed4-4dc56f380003",
      [],
    );
    const parentRuntime = await internal.buildRuntimePromptContext(
      { ...child, parentSessionId: null },
      model,
      "019ae23e-37d1-7e1f-8ed4-4dc56f380003",
      [],
    );
    expect(parentStable).not.toContain("# 子 Agent 职责");
    expect(parentStable).not.toContain('"agent_depth"');
    expect(parentRuntime).toMatch(/"agent_depth":\s*0/);
  });

  it.each([
    { role: "subagent", profileModelId: "dedicated-model", expectedModelId: "dedicated-model" },
    { role: "all", profileModelId: "dedicated-model", expectedModelId: "dedicated-model" },
    { role: "subagent", profileModelId: null, expectedModelId: "parent-model" },
    { role: "all", profileModelId: null, expectedModelId: "parent-model" },
  ] as const)("routes $role child runs to its configured or inherited model", async (testCase) => {
    const child = { id: "child", status: "idle" };
    const dedicatedModel = {
      id: "dedicated-model",
      providerId: "dedicated-provider",
      enabled: true,
    };
    const parentModel = { id: "parent-model", providerId: "parent-provider", enabled: true };
    const insertSession = vi.fn(() => child);
    const repository = {
      getSetting: () => null,
      getAgentProfile: (id: string) =>
        id === "parent-profile" ? { id, permissions: {}, readOnly: false } : null,
      listAgentProfiles: () => [
        {
          id: "worker",
          name: "Worker",
          role: testCase.role,
          modelId: testCase.profileModelId,
          enabled: true,
          readOnly: false,
          permissions: {},
          toolAllowlist: [],
        },
      ],
      getModel: (id: string) =>
        id === dedicatedModel.id ? dedicatedModel : id === parentModel.id ? parentModel : null,
      getProvider: (id: string) => ({ id }),
      insertSession,
      listSessionExtensionIds: () => [],
      getSession: () => child,
      getMessages: () => [{ role: "assistant", parts: [{ type: "text", text: "Done" }] }],
      getAssistantOutputPrefix: () => "Done",
      getAssistantFinalOutput: () => finalOutput("Done"),
    };
    const chat = new ChatService({
      repository,
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    Object.defineProperty(chat, "send", {
      value: vi.fn().mockResolvedValue({ runId: "child-run" }),
    });
    Object.defineProperty(chat, "waitForRun", { value: vi.fn().mockResolvedValue(undefined) });
    const internal = chat as unknown as {
      runSubagent: (
        session: SessionView,
        signal: AbortSignal,
        args: object,
      ) => Promise<{
        output: string;
        isError: boolean;
        childSessionId?: string | null;
        childRunId?: string | null;
        resultMessageId?: string | null;
      }>;
    };

    await expect(
      internal.runSubagent(
        {
          id: "parent",
          agentProfileId: "parent-profile",
          providerId: parentModel.providerId,
          modelId: parentModel.id,
          workspacePath: null,
        } as SessionView,
        new AbortController().signal,
        { task: "inspect", agent: "worker" },
      ),
    ).resolves.toMatchObject({ output: "Done", isError: false });
    expect(insertSession).toHaveBeenCalledWith(
      expect.objectContaining({
        agentProfileId: "worker",
        providerId:
          testCase.expectedModelId === dedicatedModel.id
            ? dedicatedModel.providerId
            : parentModel.providerId,
        modelId: testCase.expectedModelId,
      }),
    );
  });

  it("uses the enabled global model instead of a profile model for real child dispatch", async () => {
    const child = { id: "child", status: "idle" };
    const parentModel = { id: "parent-model", providerId: "parent-provider", enabled: true };
    const profileModel = { id: "profile-model", providerId: "profile-provider", enabled: true };
    const globalModel = { id: "global-model", providerId: "global-provider", enabled: true };
    const insertSession = vi.fn(() => child);
    const chat = new ChatService({
      repository: {
        getSetting: (key: string) =>
          key === "subagents.modelOverride" ? { enabled: true, modelId: "global-model" } : null,
        getAgentProfile: (id: string) =>
          id === "parent-profile" ? { id, permissions: {}, readOnly: false } : null,
        listAgentProfiles: () => [
          {
            id: "worker",
            name: "Worker",
            role: "subagent",
            modelId: "profile-model",
            enabled: true,
            readOnly: false,
            permissions: {},
            toolAllowlist: [],
          },
        ],
        getModel: (id: string) =>
          ({
            [parentModel.id]: parentModel,
            [profileModel.id]: profileModel,
            [globalModel.id]: globalModel,
          })[id] ?? null,
        getProvider: (id: string) => ({ id }),
        insertSession,
        listSessionExtensionIds: () => [],
        getSession: () => child,
        getMessages: () => [{ role: "assistant", parts: [{ type: "text", text: "Done" }] }],
        getAssistantOutputPrefix: () => "Done",
        getAssistantFinalOutput: () => finalOutput("Done"),
      },
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    Object.defineProperty(chat, "send", {
      value: vi.fn().mockResolvedValue({ runId: "child-run" }),
    });
    Object.defineProperty(chat, "waitForRun", { value: vi.fn().mockResolvedValue(undefined) });
    const internal = chat as unknown as {
      runSubagent: (
        session: SessionView,
        signal: AbortSignal,
        args: object,
      ) => Promise<{ output: string; isError: boolean }>;
    };

    await expect(
      internal.runSubagent(
        {
          id: "parent",
          agentProfileId: "parent-profile",
          providerId: parentModel.providerId,
          modelId: parentModel.id,
          workspacePath: null,
        } as SessionView,
        new AbortController().signal,
        { task: "inspect", agent: "worker" },
      ),
    ).resolves.toMatchObject({ output: "Done", isError: false });
    expect(insertSession).toHaveBeenCalledWith(
      expect.objectContaining({
        agentProfileId: "worker",
        providerId: globalModel.providerId,
        modelId: globalModel.id,
      }),
    );
  });

  it("fails clearly when the enabled global model is missing", async () => {
    const insertSession = vi.fn();
    const chat = new ChatService({
      repository: {
        getSetting: (key: string) =>
          key === "subagents.modelOverride" ? { enabled: true, modelId: "removed-model" } : null,
        getAgentProfile: () => ({ id: "parent-profile", readOnly: false, permissions: {} }),
        listAgentProfiles: () => [
          {
            id: "worker",
            name: "Worker",
            role: "subagent",
            modelId: "profile-model",
            enabled: true,
            readOnly: false,
            permissions: {},
            toolAllowlist: [],
          },
        ],
        getModel: () => null,
        getProvider: () => null,
        insertSession,
      },
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const internal = chat as unknown as {
      runSubagent: (
        session: SessionView,
        signal: AbortSignal,
        args: object,
      ) => Promise<{ output: string; isError: boolean }>;
    };

    const result = await internal.runSubagent(
      {
        id: "parent",
        agentProfileId: "parent-profile",
        providerId: "parent-provider",
        modelId: "parent-model",
        workspacePath: null,
      } as SessionView,
      new AbortController().signal,
      { task: "inspect", agent: "worker" },
    );
    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain("全局 SubAgent 模型不可用");
    expect(insertSession).not.toHaveBeenCalled();
  });

  it("runs SubagentStop through the parent session with child metadata", async () => {
    const child = { id: "child", status: "idle" };
    const runPluginHooks = vi.fn(async (..._args: unknown[]) => undefined);
    const output = `Child finished ${"x".repeat(39_000)}\nQA complete`;
    const getMessages = vi.fn(() => {
      throw new Error("Full child history must not be loaded.");
    });
    const getAssistantOutputPrefix = vi.fn((_id: string, limit: number) => output.slice(0, limit));
    const getAssistantFinalOutput = vi.fn(() => finalOutput(output));
    const chat = new ChatService({
      repository: {
        getSetting: () => null,
        getAgentProfile: (id: string) =>
          id === "parent-profile"
            ? { id, permissions: {}, readOnly: false }
            : {
                id: "worker",
                name: "Worker",
                role: "subagent",
                modelId: null,
                enabled: true,
                readOnly: false,
                permissions: {},
                toolAllowlist: [],
              },
        listAgentProfiles: () => [
          {
            id: "worker",
            name: "Worker",
            role: "subagent",
            modelId: null,
            enabled: true,
            readOnly: false,
            permissions: {},
            toolAllowlist: [],
          },
        ],
        getModel: () => ({ id: "model", providerId: "provider", enabled: true }),
        getProvider: () => ({ id: "provider" }),
        insertSession: () => child,
        listSessionExtensionIds: () => [],
        getSession: () => child,
        getMessages,
        getAssistantOutputPrefix,
        getAssistantFinalOutput,
      },
      pluginHookService: {},
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    Object.defineProperty(chat, "send", {
      value: vi.fn().mockResolvedValue({ runId: "child-run" }),
    });
    Object.defineProperty(chat, "waitForRun", { value: vi.fn().mockResolvedValue(undefined) });
    const internal = chat as unknown as {
      runPluginHooks: (...args: unknown[]) => Promise<void>;
      runSubagent: (
        session: SessionView,
        signal: AbortSignal,
        args: object,
        parentRunId?: string,
      ) => Promise<{ output: string; isError: boolean }>;
    };
    internal.runPluginHooks = runPluginHooks;
    const signal = new AbortController().signal;
    const parent = {
      id: "parent",
      agentProfileId: "parent-profile",
      agentMode: "code",
      providerId: "provider",
      modelId: "model",
      workspacePath: process.cwd(),
      permissionMode: "full_access",
      executionMode: "host",
      parentSessionId: null,
      status: "running",
    } as SessionView;

    await expect(
      internal.runSubagent(parent, signal, { task: "inspect", agent: "worker" }, "parent-run"),
    ).resolves.toEqual({
      output,
      isError: false,
      childSessionId: "child",
      childRunId: "child-run",
      resultMessageId: "final-message",
    });
    expect(getAssistantFinalOutput).toHaveBeenCalledExactlyOnceWith("child", 40_000);
    expect(getAssistantOutputPrefix).not.toHaveBeenCalled();
    expect(getMessages).not.toHaveBeenCalled();
    expect(runPluginHooks).toHaveBeenCalledExactlyOnceWith(
      "SubagentStop",
      parent,
      "parent-run",
      expect.any(AbortSignal),
      expect.objectContaining({
        agentId: "child",
        metadata: expect.objectContaining({
          childSessionId: "child",
          status: "idle",
          output: output.slice(0, 8_000),
        }),
      }),
    );
    expect(signal.aborted).toBe(false);
  });

  it.each([false, true])(
    "preserves the completed child result if SubagentStop is blocked by a cooperating writer (released=%s)",
    async (released) => {
      const child = { id: "child", status: "idle" };
      const output = '{"verdict":"passed","summary":"Checked","evidence":["test"]}';
      const emit = vi.fn();
      const chat = new ChatService({
        repository: {
          getSetting: () => null,
          getAgentProfile: () => ({ id: "parent-profile", permissions: {}, readOnly: false }),
          listAgentProfiles: () => [
            {
              id: "worker",
              name: "Worker",
              role: "subagent",
              modelId: null,
              enabled: true,
              readOnly: false,
              permissions: {},
              toolAllowlist: [],
            },
          ],
          getModel: () => ({ id: "model", providerId: "provider", enabled: true }),
          getProvider: () => ({ id: "provider" }),
          insertSession: () => child,
          listSessionExtensionIds: () => [],
          getSession: () => child,
          getAssistantFinalOutput: () => finalOutput(output),
        },
        emit,
      } as unknown as ConstructorParameters<typeof ChatService>[0]);
      const internal = chat as unknown as {
        runPluginHooks: ReturnType<typeof vi.fn>;
        verificationRequests: Map<string, string[]>;
        runSubagent: (
          session: SessionView,
          signal: AbortSignal,
          args: object,
          parentRunId?: string,
        ) => Promise<{
          output: string;
          isError: boolean;
          verification?: unknown;
          hookWarnings?: string[];
        }>;
      };
      const conflict = new CoordinationLeaseError(
        {
          path: process.cwd(),
          owner: { sessionId: "peer", runId: "peer-run", label: "Peer" },
          contender: { sessionId: "parent", runId: "parent-run", label: "Parent" },
        },
        released,
      );
      internal.runPluginHooks = vi.fn(async () => {
        throw conflict;
      });
      Object.defineProperty(chat, "send", {
        value: vi.fn().mockResolvedValue({ runId: "child-run" }),
      });
      Object.defineProperty(chat, "waitForRun", {
        value: vi.fn(async () => {
          internal.verificationRequests.set(child.id, ["npm test"]);
        }),
      });
      const parent = {
        id: "parent",
        agentProfileId: "parent-profile",
        providerId: "provider",
        modelId: "model",
        workspacePath: process.cwd(),
      } as SessionView;

      const result = await internal.runSubagent(
        parent,
        new AbortController().signal,
        { task: "review", agent: "worker" },
        "parent-run",
      );
      expect(result).toMatchObject({
        output,
        isError: false,
        verification: { childId: "child", commands: ["npm test"] },
      });
      expect(JSON.parse(result.output)).toMatchObject({ verdict: "passed" });
      expect(result.hookWarnings).toEqual([
        expect.stringContaining(`SUBAGENT_STOP_HOOK_NOT_EXECUTED: ${conflict.code}`),
      ]);
      expect(internal.runPluginHooks).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "activity",
          activity: expect.objectContaining({
            sessionId: "parent",
            runId: "parent-run",
            title: "SubagentStop Hook 暂未执行",
            detail: expect.stringContaining(conflict.code),
          }),
        }),
      );
    },
  );

  it.each([
    { reason: "truncated", truncated: true, scanLimited: false },
    { reason: "scan limited", truncated: false, scanLimited: true },
  ])("does not accept $reason child output as a verified result", async (testCase) => {
    const child = { id: "child", status: "idle" };
    const getAssistantFinalOutput = vi.fn(() => ({
      ...finalOutput('{"verdict":"passed"}'),
      truncated: testCase.truncated,
      scanLimited: testCase.scanLimited,
    }));
    const chat = new ChatService({
      repository: {
        getSetting: () => null,
        getAgentProfile: () => ({ id: "parent-profile", permissions: {}, readOnly: false }),
        listAgentProfiles: () => [
          {
            id: "worker",
            name: "Worker",
            role: "subagent",
            modelId: null,
            enabled: true,
            readOnly: false,
            permissions: {},
            toolAllowlist: [],
          },
        ],
        getModel: () => ({ id: "model", providerId: "provider", enabled: true }),
        getProvider: () => ({ id: "provider" }),
        insertSession: () => child,
        listSessionExtensionIds: () => [],
        getSession: () => child,
        getAssistantOutputPrefix: () => "old progress",
        getAssistantFinalOutput,
      },
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const internal = chat as unknown as {
      verificationRequests: Map<string, string[]>;
      runSubagent: (
        session: SessionView,
        signal: AbortSignal,
        args: object,
        parentRunId?: string,
      ) => Promise<{ output: string; isError: boolean; verification?: unknown }>;
    };
    Object.defineProperty(chat, "send", {
      value: vi.fn().mockResolvedValue({ runId: "child-run" }),
    });
    Object.defineProperty(chat, "waitForRun", {
      value: vi.fn(async () => {
        internal.verificationRequests.set(child.id, ["test command"]);
      }),
    });

    const result = await internal.runSubagent(
      {
        id: "parent",
        agentProfileId: "parent-profile",
        providerId: "provider",
        modelId: "model",
        workspacePath: null,
      } as SessionView,
      new AbortController().signal,
      { task: "review", agent: "worker" },
      "parent-run",
    );
    expect(getAssistantFinalOutput).toHaveBeenCalledExactlyOnceWith("child", 40_000);
    expect(result.isError).toBe(true);
    expect(result.output).toContain('{"verdict":"passed"}');
    expect(result.output).toContain("SUBAGENT_RESULT_INCOMPLETE");
    expect(result.output).toContain('message_id="final-message"');
    expect(result.verification).toBeUndefined();
    expect(internal.verificationRequests.has(child.id)).toBe(false);
  });

  it("inherits only prompt context into spawned children and propagates later parent activation", async () => {
    const child = {
      id: "child",
      parentSessionId: "parent",
      agentMode: "code",
      status: "idle",
    };
    const parent = {
      id: "parent",
      agentProfileId: "parent-profile",
      agentMode: "code",
      providerId: "provider",
      modelId: "parent-model",
      workspacePath: null,
      permissionMode: "full_access",
      executionMode: "host",
      parentSessionId: null,
      status: "running",
    } as SessionView;
    const childProvider = { id: "child-provider" } as ProviderView;
    const childModel = { id: "child-model", modelId: "worker-model" } as ModelConfig;
    const selected = new Set<string>();
    const enabledPlugins = new Set(["selected-plugin", "activated-before", "activated-during"]);
    const loadBeforeModelRequestContext = vi.fn(
      async (
        _session: SessionView,
        _runId: string,
        _signal: AbortSignal,
        extensionIds: readonly string[],
        _context: { runId: string; providerId: string; modelId: string },
        _options: { allowSubagentPromptContext?: boolean },
      ) => ({
        contexts: extensionIds.map((extensionId) => ({
          extensionId,
          extensionName: extensionId,
          text: `marker:${extensionId}`,
        })),
        errors: [],
      }),
    );
    const extensionMcpIds = vi.fn(() => new Set<string>());
    const repository = {
      getSetting: () => null,
      getAgentProfile: (id: string) =>
        id === "parent-profile" ? { id, permissions: {}, readOnly: false } : null,
      listAgentProfiles: () => [
        {
          id: "worker",
          name: "Worker",
          role: "subagent",
          modelId: null,
          enabled: true,
          readOnly: false,
          permissions: {},
          toolAllowlist: [],
        },
      ],
      getModel: (id: string) => ({
        id,
        providerId: "child-provider",
        enabled: true,
      }),
      getProvider: (id: string) => ({ id }),
      insertSession: () => child,
      listSessionExtensionIds: (id: string) => (id === "parent" ? ["selected-plugin"] : []),
      setSessionExtension: (id: string, extensionId: string) => {
        if (id === child.id) selected.add(extensionId);
      },
      getExtension: (id: string) =>
        enabledPlugins.has(id) ? { id, enabled: true, type: "plugin" } : null,
      getSession: (id: string) => (id === child.id ? child : parent),
      getMessages: () => [{ role: "assistant", parts: [{ type: "text", text: "Done" }] }],
      getAssistantOutputPrefix: () => "Done",
      getAssistantFinalOutput: () => finalOutput("Done"),
    };
    let requestHook:
      | ((provider: ProviderView, model: ModelConfig) => Promise<ModelRequestContext>)
      | undefined;
    let finishWait!: () => void;
    const wait = new Promise<void>((resolve) => {
      finishWait = resolve;
    });
    const chat = new ChatService({
      repository,
      pluginHookService: {
        loadBeforeModelRequestContext,
        run: vi.fn(async () => []),
      },
      extensionService: { getAvailablePluginMcpServerIds: extensionMcpIds },
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const internal = chat as unknown as {
      activatePluginForRun: (sessionId: string, runId: string, extensionId: string) => void;
      beforeModelRequestHook: (
        session: SessionView,
        runId: string,
        signal: AbortSignal,
        provider: ProviderView,
        model: ModelConfig,
      ) => (provider: ProviderView, model: ModelConfig) => Promise<ModelRequestContext>;
      runActivatedPlugins: Map<string, Set<string>>;
      subagentPromptPlugins: Map<string, { parentRunId: string; extensionIds: Set<string> }>;
      managedCollaborators: Map<string, { parentRunId: string }>;
      availablePluginMcpServerIds: (sessionId: string, runId?: string) => ReadonlySet<string>;
      runSubagent: (
        session: SessionView,
        signal: AbortSignal,
        args: object,
        parentRunId?: string,
      ) => Promise<{ output: string; isError: boolean }>;
    };
    Object.defineProperty(chat, "send", {
      value: vi.fn(async (_input: { sessionId: string }) => {
        const childSession = repository.getSession(child.id) as SessionView;
        requestHook = internal.beforeModelRequestHook(
          childSession,
          "child-run",
          new AbortController().signal,
          childProvider,
          childModel,
        );
        return { runId: "child-run" };
      }),
    });
    Object.defineProperty(chat, "waitForRun", { value: vi.fn(() => wait) });

    internal.activatePluginForRun("parent", "parent-run", "activated-before");
    const running = internal.runSubagent(
      parent,
      new AbortController().signal,
      { task: "inspect", agent: "worker" },
      "parent-run",
    );
    await vi.waitFor(() => expect(requestHook).toBeTypeOf("function"));
    expect(internal.managedCollaborators.get(child.id)?.parentRunId).toBe("parent-run");
    expect(selected).toEqual(new Set(["selected-plugin"]));
    expect(JSON.stringify(await requestHook?.(childProvider, childModel))).toContain(
      "marker:selected-plugin",
    );
    expect(JSON.stringify(await requestHook?.(childProvider, childModel))).toContain(
      "marker:activated-before",
    );

    internal.activatePluginForRun("parent", "parent-run", "activated-during");
    expect(JSON.stringify(await requestHook?.(childProvider, childModel))).toContain(
      "marker:activated-during",
    );
    expect(loadBeforeModelRequestContext).toHaveBeenCalledTimes(3);
    for (const call of loadBeforeModelRequestContext.mock.calls) {
      expect(call[1]).toBe("child-run");
      expect(call[3]).toContain("selected-plugin");
      expect(call[4]).toEqual({
        runId: "child-run",
        providerId: childProvider.id,
        modelId: childModel.modelId,
      });
      expect(call[5]).toEqual({ allowSubagentPromptContext: true, policyApproved: true });
    }
    expect(internal.runActivatedPlugins.has("child-run")).toBe(false);
    expect(internal.availablePluginMcpServerIds(child.id, "child-run")).toEqual(new Set());
    expect(extensionMcpIds).toHaveBeenCalledExactlyOnceWith(child.id, []);

    finishWait();
    await expect(running).resolves.toMatchObject({ output: "Done", isError: false });
    expect(internal.subagentPromptPlugins.has(child.id)).toBe(false);
    expect(internal.managedCollaborators.has(child.id)).toBe(false);
  });

  it("clears prompt-only inheritance when child send fails or the parent cancels", async () => {
    const child = {
      id: "child",
      parentSessionId: "parent",
      agentMode: "code",
      status: "idle",
    };
    const repository = {
      getSetting: () => null,
      getAgentProfile: () => ({ id: "parent-profile", permissions: {}, readOnly: false }),
      listAgentProfiles: () => [
        {
          id: "worker",
          name: "Worker",
          role: "subagent",
          modelId: null,
          enabled: true,
          readOnly: false,
          permissions: {},
          toolAllowlist: [],
        },
      ],
      getModel: () => ({ id: "model", providerId: "provider", enabled: true }),
      getProvider: (id: string) => ({ id }),
      insertSession: () => child,
      listSessionExtensionIds: () => ["selected-plugin"],
      setSessionExtension: vi.fn(),
      getSession: () => child,
      updateSession: (_id: string, updates: object) => ({ ...child, ...updates }),
      getMessages: () => [],
    };
    const loadBeforeModelRequestContext = vi.fn(async () => ({
      contexts: [{ extensionId: "selected-plugin", extensionName: "Selected", text: "marker" }],
      errors: [],
    }));
    const chat = new ChatService({
      repository,
      pluginHookService: { loadBeforeModelRequestContext },
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const internal = chat as unknown as {
      beforeModelRequestHook: (
        session: SessionView,
        runId: string,
        signal: AbortSignal,
        provider: ProviderView,
        model: ModelConfig,
      ) => () => Promise<string>;
      subagentPromptPlugins: Map<string, unknown>;
      managedCollaborators: Map<string, unknown>;
      runSubagent: (
        session: SessionView,
        signal: AbortSignal,
        args: object,
        parentRunId?: string,
      ) => Promise<{ output: string; isError: boolean }>;
    };
    const parent = {
      id: "parent",
      agentProfileId: "parent-profile",
      agentMode: "code",
      providerId: "provider",
      modelId: "model",
      workspacePath: null,
    } as SessionView;
    const provider = { id: "provider" } as ProviderView;
    const model = { id: "model", modelId: "model" } as ModelConfig;
    let captured: (() => Promise<string>) | undefined;
    const send = vi.fn();

    Object.defineProperty(chat, "send", {
      value: send,
    });
    send.mockImplementationOnce(async () => {
      expect(internal.managedCollaborators.has(child.id)).toBe(true);
      captured = internal.beforeModelRequestHook(
        child as SessionView,
        "child-run",
        new AbortController().signal,
        provider,
        model,
      );
      throw new Error("send failed");
    });
    await expect(
      internal.runSubagent(
        parent,
        new AbortController().signal,
        { task: "inspect", agent: "worker" },
        "parent-run",
      ),
    ).resolves.toMatchObject({ isError: true });
    expect(internal.subagentPromptPlugins.has(child.id)).toBe(false);
    expect(internal.managedCollaborators.has(child.id)).toBe(false);
    expect(await captured?.()).toBe("");
    expect(loadBeforeModelRequestContext).not.toHaveBeenCalled();

    const parentController = new AbortController();
    send.mockImplementationOnce(async () => {
      captured = internal.beforeModelRequestHook(
        child as SessionView,
        "child-run-2",
        parentController.signal,
        provider,
        model,
      );
      return { runId: "child-run-2" };
    });
    Object.defineProperty(chat, "waitForRun", {
      value: vi.fn(
        (_runId: string, signal: AbortSignal) =>
          new Promise<void>((_resolve, reject) => {
            const abort = () => reject(signal.reason);
            if (signal.aborted) abort();
            else signal.addEventListener("abort", abort, { once: true });
          }),
      ),
    });
    const cancelled = internal.runSubagent(
      parent,
      parentController.signal,
      { task: "inspect", agent: "worker" },
      "parent-run-2",
    );
    await vi.waitFor(() => expect(internal.subagentPromptPlugins.has(child.id)).toBe(true));
    expect(internal.managedCollaborators.has(child.id)).toBe(true);
    parentController.abort(new Error("parent stopped"));
    await expect(cancelled).resolves.toMatchObject({ isError: true });
    expect(internal.subagentPromptPlugins.has(child.id)).toBe(false);
    expect(internal.managedCollaborators.has(child.id)).toBe(false);
    await expect(captured?.()).rejects.toThrow("parent stopped");
    expect(
      await internal.beforeModelRequestHook(
        child as SessionView,
        "child-run-2-retry",
        new AbortController().signal,
        provider,
        model,
      )(),
    ).toBe("");
    expect(loadBeforeModelRequestContext).not.toHaveBeenCalled();
  });

  it("keeps a subagent active under the parent cancellation signal without a wall-clock deadline", async () => {
    const child = { id: "child", status: "running" };
    const parentController = new AbortController();
    let childSignal: AbortSignal | undefined;
    const chat = new ChatService({
      repository: {
        getSetting: () => null,
        getAgentProfile: () => ({ id: "parent-profile", readOnly: false, permissions: {} }),
        listAgentProfiles: () => [
          {
            id: "worker",
            name: "Worker",
            role: "subagent",
            modelId: null,
            enabled: true,
            readOnly: false,
            permissions: {},
            toolAllowlist: [],
          },
        ],
        getModel: () => ({ id: "model", providerId: "provider", enabled: true }),
        getProvider: () => ({ id: "provider" }),
        insertSession: () => child,
        listSessionExtensionIds: () => [],
        getSession: () => child,
        getMessages: () => [],
      },
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    Object.defineProperty(chat, "send", {
      value: vi.fn(async (_input: object, signal: AbortSignal) => {
        childSignal = signal;
        return { runId: "child-run" };
      }),
    });
    Object.defineProperty(chat, "waitForRun", {
      value: vi.fn(
        (_runId: string, signal: AbortSignal) =>
          new Promise<void>((_resolve, reject) => {
            const abort = () => reject(signal.reason);
            if (signal.aborted) abort();
            else signal.addEventListener("abort", abort, { once: true });
          }),
      ),
    });
    const internal = chat as unknown as {
      runSubagent: (
        session: SessionView,
        signal: AbortSignal,
        args: object,
      ) => Promise<{ output: string; isError: boolean }>;
    };
    const running = internal.runSubagent(
      {
        id: "parent",
        agentProfileId: "parent-profile",
        providerId: "provider",
        modelId: "model",
        workspacePath: null,
      } as SessionView,
      parentController.signal,
      { task: "long investigation", agent: "worker" },
    );
    try {
      await vi.waitFor(() => expect(childSignal).toBeInstanceOf(AbortSignal));
      expect(childSignal?.aborted).toBe(false);
      vi.useFakeTimers();
      await vi.advanceTimersByTimeAsync(11 * 60_000);
      expect(childSignal?.aborted).toBe(false);
      vi.useRealTimers();
      const reason = new Error("parent stopped");
      parentController.abort(reason);
      expect(childSignal?.aborted).toBe(true);
      expect(childSignal?.reason).toBe(reason);
      await expect(running).resolves.toMatchObject({ isError: true });
    } finally {
      vi.useRealTimers();
      parentController.abort();
    }
  });

  it("waits only for the child run it started and does not stop a newer run in that session", async () => {
    const child = { id: "child", status: "idle" };
    const chat = new ChatService({
      repository: {
        getSetting: () => null,
        getAgentProfile: () => ({ id: "parent-profile", readOnly: false, permissions: {} }),
        listAgentProfiles: () => [
          {
            id: "worker",
            name: "Worker",
            role: "subagent",
            modelId: null,
            enabled: true,
            readOnly: false,
            permissions: {},
            toolAllowlist: [],
          },
        ],
        getModel: () => ({ id: "model", providerId: "provider", enabled: true }),
        getProvider: () => ({ id: "provider" }),
        insertSession: () => child,
        listSessionExtensionIds: () => [],
        getSession: () => child,
        getAssistantFinalOutput: () => finalOutput("Original child result"),
      },
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const internal = chat as unknown as {
      activeRuns: Map<string, AbortController>;
      runPromises: Map<string, Promise<void>>;
      runSubagent: (
        session: SessionView,
        signal: AbortSignal,
        args: object,
      ) => Promise<{ output: string; isError: boolean }>;
    };
    let finishOriginal!: () => void;
    const originalCompletion = new Promise<void>((resolve) => {
      finishOriginal = resolve;
    });
    const newerRun = new AbortController();
    let originalSignal: AbortSignal | undefined;
    const stopAndWait = vi.fn(async () => undefined);
    Object.defineProperty(chat, "stopAndWait", { value: stopAndWait });
    Object.defineProperty(chat, "send", {
      value: vi.fn(async (_input: object, signal: AbortSignal) => {
        originalSignal = signal;
        internal.runPromises.set("child-run", originalCompletion);
        return { runId: "child-run" };
      }),
    });
    Object.defineProperty(chat, "waitForRun", {
      value: vi.fn(async () => {
        internal.activeRuns.set(child.id, newerRun);
      }),
    });
    const running = internal.runSubagent(
      {
        id: "parent",
        agentProfileId: "parent-profile",
        providerId: "provider",
        modelId: "model",
        workspacePath: null,
      } as SessionView,
      new AbortController().signal,
      { task: "inspect", agent: "worker" },
    );
    let settled = false;
    void running.then(() => {
      settled = true;
    });
    try {
      await vi.waitFor(() => expect(originalSignal?.aborted).toBe(true));
      expect(settled).toBe(false);
      expect(stopAndWait).not.toHaveBeenCalled();
      expect(newerRun.signal.aborted).toBe(false);
      finishOriginal();
      await expect(running).resolves.toMatchObject({
        output: "Original child result",
        isError: false,
      });
      expect(stopAndWait).not.toHaveBeenCalled();
      expect(internal.activeRuns.get(child.id)).toBe(newerRun);
      expect(newerRun.signal.aborted).toBe(false);
    } finally {
      finishOriginal();
      internal.activeRuns.delete(child.id);
    }
  });

  it("rejects recursive delegation and writable children from read-only parents", async () => {
    const childSession = {
      id: "child",
      parentSessionId: "parent",
      agentProfileId: "child-profile",
      agentMode: "code",
      workspacePath: null,
      permissionMode: "request_approval",
      executionMode: "host",
    } as SessionView;
    const chat = new ChatService({
      repository: {
        getSetting: () => null,
        getSession: (id: string) =>
          id === childSession.id
            ? childSession
            : id === "parent"
              ? { id: "parent", parentSessionId: null }
              : null,
        listSessionTodos: () => [],
        hasSetting: () => false,
        getAgentProfile: (id: string) => ({
          readOnly: id === "read-only",
          permissions: {},
          toolAllowlist: [],
        }),
        listAgentProfiles: () => [
          { id: "general", role: "subagent", enabled: true, readOnly: false },
        ],
      },
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const internal = chat as unknown as {
      executeToolCall: (input: object) => Promise<{ output: string; isError: boolean }>;
      runSubagent: (
        session: SessionView,
        signal: AbortSignal,
        args: object,
      ) => Promise<{ output: string; isError: boolean }>;
    };
    const signal = new AbortController().signal;
    for (const name of ["spawn_subagent", "wait_subagents"]) {
      expect(
        await internal.executeToolCall({
          session: childSession,
          runId: "run",
          signal,
          toolCall: { index: 0, callId: name, name, arguments: "{}" },
        }),
      ).toMatchObject({ isError: true, output: "当前会话策略禁止该工具调用。" });
    }
    const result = await internal.runSubagent(
      { agentProfileId: "read-only", providerId: "provider", modelId: "model" } as SessionView,
      signal,
      { task: "inspect", agent: "general" },
    );
    expect(result.isError).toBe(true);
    expect(result.output).toContain("只读子 Agent");
  });

  it("rejects a disabled dedicated model instead of inheriting the parent model", async () => {
    const insertSession = vi.fn();
    const chat = new ChatService({
      repository: {
        getSetting: () => null,
        getAgentProfile: () => ({ id: "parent-profile", readOnly: false, permissions: {} }),
        listAgentProfiles: () => [
          {
            id: "worker",
            name: "Worker",
            role: "subagent",
            modelId: "disabled-model",
            enabled: true,
            readOnly: false,
            permissions: {},
            toolAllowlist: [],
          },
        ],
        getModel: (id: string) =>
          id === "disabled-model"
            ? { id, providerId: "disabled-provider", enabled: false }
            : { id, providerId: "parent-provider", enabled: true },
        getProvider: (id: string) => ({ id }),
        insertSession,
      },
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const internal = chat as unknown as {
      runSubagent: (
        session: SessionView,
        signal: AbortSignal,
        args: object,
      ) => Promise<{ output: string; isError: boolean }>;
    };

    const result = await internal.runSubagent(
      {
        id: "parent",
        agentProfileId: "parent-profile",
        providerId: "parent-provider",
        modelId: "parent-model",
        workspacePath: null,
      } as SessionView,
      new AbortController().signal,
      { task: "inspect", agent: "worker" },
    );
    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain("指定的模型不可用");
    expect(insertSession).not.toHaveBeenCalled();
  });

  it("blocks inherited plugin hooks for writable General children and retains root hooks", async () => {
    const run = vi.fn(async () => []);
    const emit = vi.fn();
    const chat = new ChatService({
      repository: {
        getSetting: () => null,
        hasSetting: () => false,
        getSession: (id: string) =>
          id === "parent"
            ? ({ id, parentSessionId: null, agentMode: "code" } as SessionView)
            : null,
        getAgentProfile: () => ({ id: "general", readOnly: false }),
        listSessionExtensionIds: () => ["inherited-plugin"],
        getExtension: () => ({ id: "inherited-plugin", enabled: true, type: "plugin" }),
      },
      pluginHookService: { run },
      toolRegistry: {},
      emit,
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const internal = chat as unknown as {
      runPluginHooks: (
        event: "PreToolUse" | "PostToolUse" | "Stop" | "SubagentStop" | "Interrupt",
        session: SessionView,
        runId: string,
        signal: AbortSignal,
      ) => Promise<void>;
    };
    const signal = new AbortController().signal;
    const child = {
      id: "child",
      parentSessionId: "parent",
      agentProfileId: "general",
      workspacePath: process.cwd(),
      title: "General child",
      permissionMode: "full_access",
      executionMode: "host",
    } as SessionView;
    for (const event of ["Stop", "SubagentStop", "Interrupt"] as const) {
      await internal.runPluginHooks(event, child, "child-run", signal);
    }
    expect(run).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();

    const root = {
      ...child,
      id: "parent",
      parentSessionId: null,
      permissionMode: "full_access" as const,
    };
    await internal.runPluginHooks("Stop", root, "root-run", signal);
    expect(run).toHaveBeenCalledExactlyOnceWith(
      "Stop",
      root,
      "root-run",
      signal,
      expect.any(Function),
      {},
      [],
      {
        policyApproved: true,
        beforeAction: expect.any(Function),
        beforeEffect: expect.any(Function),
      },
    );
    expect(emit).not.toHaveBeenCalled();
  });
});

describe("Subagent model settings across turns", () => {
  function turnFixture(role: "subagent" | "all" = "subagent") {
    const settings = new Map<string, unknown>([
      ["subagents.modelOverride", { enabled: true, modelId: "global-model" }],
      [
        "subagents.spawnModel.child",
        { profileModelId: "profile-model", inheritedModelId: "parent-model" },
      ],
    ]);
    const child = {
      id: "child",
      parentSessionId: "parent",
      agentProfileId: "worker",
      providerId: "global-provider",
      modelId: "global-model",
    } as SessionView;
    const models: Record<string, ModelConfig> = {
      parent: {
        id: "parent-model",
        providerId: "parent-provider",
        enabled: true,
        inputModalities: ["text"],
        outputModalities: ["text"],
      } as ModelConfig,
      profile: {
        id: "profile-model",
        providerId: "profile-provider",
        enabled: true,
        inputModalities: ["text"],
        outputModalities: ["text"],
      } as ModelConfig,
      global: {
        id: "global-model",
        providerId: "global-provider",
        enabled: true,
        inputModalities: ["text"],
        outputModalities: ["text"],
      } as ModelConfig,
    };
    const repository = {
      getSetting: (key: string) => settings.get(key),
      getSession: (id: string) =>
        id === "child"
          ? child
          : id === "parent"
            ? ({
                id: "parent",
                providerId: "parent-provider",
                modelId: "parent-model",
              } as SessionView)
            : null,
      getAgentProfile: (id: string) =>
        id === "worker"
          ? {
              id,
              name: "Worker",
              role,
              modelId: "profile-model",
              enabled: true,
            }
          : null,
      getModel: (id: string) =>
        id === "parent-model"
          ? models.parent
          : id === "profile-model"
            ? models.profile
            : id === "global-model"
              ? models.global
              : null,
      getProvider: (id: string) =>
        id === "parent-provider" || id === "profile-provider" || id === "global-provider"
          ? { id }
          : null,
      updateSession: vi.fn((_id: string, update: Partial<SessionView>) => {
        Object.assign(child, update);
        return child;
      }),
    };
    const emit = vi.fn();
    const chat = new ChatService({
      repository: repository as typeof repository & { getAgentProfile: () => unknown },
      emit,
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    return {
      chatService: chat,
      chat: chat as unknown as {
        refreshSubagentSessionModel: (sessionId: string) => void;
      },
      settings,
      child,
      repository,
      emit,
    };
  }

  it("switches an existing child to the enabled global model without restarting", () => {
    const f = turnFixture();
    f.child.providerId = "profile-provider";
    f.child.modelId = "profile-model";
    f.chat.refreshSubagentSessionModel("child");
    expect(f.repository.updateSession).toHaveBeenCalledWith("child", {
      providerId: "global-provider",
      modelId: "global-model",
    });
    expect(f.emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: "session_updated", session: f.child }),
    );
  });

  it("restores a child whose previously selected model was removed", () => {
    const f = turnFixture();
    f.child.modelId = null;
    f.chat.refreshSubagentSessionModel("child");
    expect(f.repository.updateSession).toHaveBeenCalledWith("child", {
      providerId: "global-provider",
      modelId: "global-model",
    });
  });

  it("does not change an already busy child", async () => {
    const f = turnFixture();
    f.child.providerId = "profile-provider";
    f.child.modelId = "profile-model";
    const internal = f.chatService as unknown as { activeRuns: Map<string, AbortController> };
    internal.activeRuns.set("child", new AbortController());
    await expect(f.chatService.send({ sessionId: "child", text: "next" })).rejects.toThrow(
      "该会话正在运行",
    );
    expect(f.repository.updateSession).not.toHaveBeenCalled();
  });

  it("does not change a child when an accepted request is replayed", async () => {
    const f = turnFixture();
    f.child.providerId = "profile-provider";
    f.child.modelId = "profile-model";
    const chat = new ChatService({
      repository: f.repository,
      runtimeService: {
        findAcceptedRunId: () => "accepted-run",
        admitTurn: () => ({ runId: "accepted-run", duplicate: true }),
      },
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    await expect(
      chat.send({ sessionId: "child", text: "next", idempotencyKey: "same-request" }),
    ).resolves.toEqual({ runId: "accepted-run" });
    expect(f.repository.updateSession).not.toHaveBeenCalled();
  });

  it("checks managed policy against the refreshed model", async () => {
    const f = turnFixture();
    f.child.providerId = "profile-provider";
    f.child.modelId = "profile-model";
    const assertProvider = vi.fn();
    const runtimeRun = { sessionId: "child", runId: "accepted-run" };
    const chat = new ChatService({
      repository: f.repository,
      runtimeService: {
        findAcceptedRunId: () => null,
        admitTurn: () => ({ runId: "accepted-run", duplicate: false, idempotencyKey: "key" }),
        getRun: () => runtimeRun,
        markPreparing: () => runtimeRun,
      },
      managedPolicy: {
        status: () => ({ revision: "revision" }),
        assertOperational: vi.fn(),
        assertPermissionMode: vi.fn(),
        assertExecutionMode: vi.fn(),
        assertProvider,
      },
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    Object.defineProperty(chat, "sendAcceptedWithContext", {
      value: vi.fn(async () => ({ runId: "accepted-run" })),
    });
    await expect(chat.send({ sessionId: "child", text: "next" })).resolves.toEqual({
      runId: "accepted-run",
    });
    expect(assertProvider).toHaveBeenCalledExactlyOnceWith("global-provider", "global-model", {
      approved: true,
    });
  });

  it.each(["subagent", "all"] as const)(
    "restores the configured or originally inherited model on the next turn for %s profiles",
    (role) => {
      const f = turnFixture(role);
      f.settings.set("subagents.modelOverride", { enabled: false, modelId: "global-model" });
      f.chat.refreshSubagentSessionModel("child");
      expect(f.repository.updateSession).toHaveBeenCalledWith("child", {
        providerId: "profile-provider",
        modelId: "profile-model",
      });
    },
  );

  it("restores the parent model captured at spawn when the profile inherits", () => {
    const f = turnFixture();
    f.settings.set("subagents.spawnModel.child", {
      profileModelId: null,
      inheritedModelId: "parent-model",
    });
    f.repository.getAgentProfile = () =>
      ({
        id: "worker",
        name: "Worker",
        role: "subagent",
        modelId: null,
        enabled: true,
      }) as never;
    f.settings.set("subagents.modelOverride", { enabled: false, modelId: "global-model" });
    f.chat.refreshSubagentSessionModel("child");
    expect(f.repository.updateSession).toHaveBeenCalledWith("child", {
      providerId: "parent-provider",
      modelId: "parent-model",
    });
  });

  it("falls back to the live parent model for an older child without a spawn snapshot", () => {
    const f = turnFixture();
    f.settings.delete("subagents.spawnModel.child");
    f.settings.set("subagents.modelOverride", { enabled: false, modelId: "global-model" });
    f.repository.getAgentProfile = () =>
      ({
        id: "worker",
        name: "Worker",
        role: "subagent",
        modelId: null,
        enabled: true,
      }) as never;
    f.chat.refreshSubagentSessionModel("child");
    expect(f.repository.updateSession).toHaveBeenCalledWith("child", {
      providerId: "parent-provider",
      modelId: "parent-model",
    });
  });
});
