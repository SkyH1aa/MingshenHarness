import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentProfileView, ChatStreamEvent, SessionView } from "../../shared/domain";
import { AgentProfileService } from "../agents/agent-profile-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { ChatService } from "./chat-service";
import { DelegatedTaskRegistry } from "./delegated-task-service";

const modelStream = vi.hoisted(() => vi.fn());
vi.mock("../providers/model-stream", async (original) => ({
  ...(await original<typeof import("../providers/model-stream")>()),
  streamModelTurn: modelStream,
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

interface ChildResult {
  output: string;
  isError: boolean;
  childSessionId?: string | null;
  verification?: { childId: string; commands: string[] };
}

type ToolResult = { output: string; isError: boolean };
type VerificationResult = Array<{
  command: string;
  status: "passed" | "failed" | "blocked";
  output: string;
}>;

interface Controls {
  delegatedTasks: Map<string, DelegatedTaskRegistry<ChildResult>>;
  managedCollaborators: Map<
    string,
    { parentSessionId: string; parentRunId: string; childRunId?: string; signal: AbortSignal }
  >;
  collaborationInbox: Map<string, Array<{ id: string; text: string }>>;
  parentVerificationQueue: Map<string, Array<{ childId: string; commands: string[] }>>;
  subagentStatus(runId: string, args: object): ToolResult;
  sendSubagentMessage(runId: string, args: object): ToolResult;
  waitSubagents(
    runId: string,
    args?: object,
    session?: SessionView,
    signal?: AbortSignal,
  ): Promise<ToolResult>;
  queuedCoordinationCommands(
    session: SessionView,
    qaProfile: AgentProfileView,
    runId: string,
    signal: AbortSignal,
    commands: string[],
  ): Promise<VerificationResult>;
  drainCoordinationVerification(runId: string): Promise<void>;
  finishRunningCommands: ReturnType<typeof vi.fn>;
  executeCoordinationCommands: ReturnType<typeof vi.fn>;
  hasPendingCommandWork: ReturnType<typeof vi.fn>;
  runHostTool: ReturnType<typeof vi.fn>;
}

function controls() {
  const chat = new ChatService({
    repository: { getSetting: () => null },
    toolRegistry: { hasRunningCommands: () => false, commandSessions: () => [] },
    emit: vi.fn(),
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  return { chat, internal: chat as unknown as Controls };
}

function add(registry: DelegatedTaskRegistry<ChildResult>, id: string) {
  let resolve!: (result: ChildResult) => void;
  const promise = new Promise<ChildResult>((done) => {
    resolve = done;
  });
  registry.add({ id, label: id, startedAt: "2026-11-30T00:00:00.000Z", promise });
  return { promise, resolve };
}

describe("subagent task controls", () => {
  it("shows the real delegated child queued until a concurrency slot admits its run", async () => {
    const database = openDatabase(":memory:");
    const repository = new Repository(database);
    new AgentProfileService(repository);
    repository.setSetting("subagents.maxConcurrent", 1);
    const provider = repository.insertProvider({
      name: "fixture",
      baseUrl: "https://fixture.invalid/v1",
      protocol: "openai_responses",
      authMode: "bearer",
      customHeaderName: null,
    });
    repository.insertModel({
      providerId: provider.id,
      modelId: "fixture",
      displayName: "fixture",
      contextWindow: 128000,
      maxOutputTokens: 1024,
      inputModalities: ["text"],
      outputModalities: ["text"],
      toolCalls: true,
      parallelToolCalls: false,
      reasoningLevels: [],
      anthropicNoneBehavior: "disabled",
    });
    const model = repository.getProvider(provider.id)?.models[0];
    if (!model) throw new Error("fixture model missing");
    const parent = repository.insertSession({
      title: "fixture",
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
      agentProfileService: { syncWorkspace: async () => undefined },
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const internal = chat as unknown as Controls & {
      acquireSubagentSlot(): Promise<void>;
      releaseSubagentSlot(): void;
      executeOwnedToolCall(input: object, lease: () => void): Promise<ToolResult>;
      executeRun: ReturnType<typeof vi.fn>;
      activeRuns: Map<string, AbortController>;
      runPluginHooks: ReturnType<typeof vi.fn>;
    };
    let finish!: () => void;
    const execution = new Promise<"completed">((resolve) => {
      finish = () => resolve("completed");
    });
    internal.executeRun = vi.fn(() => execution);
    internal.runPluginHooks = vi.fn(async () => undefined);
    const controller = new AbortController();
    let held = false;
    try {
      await internal.acquireSubagentSlot();
      held = true;
      const scheduled = await internal.executeOwnedToolCall(
        {
          session: parent,
          runId: "parent-run",
          signal: controller.signal,
          toolCall: {
            name: "spawn_subagent",
            callId: "spawn",
            arguments: JSON.stringify({ task: "Inspect the project", agent: "general" }),
          },
        },
        () => undefined,
      );
      expect(scheduled.isError).toBe(false);
      const tasks = internal.delegatedTasks.get("parent-run");
      expect(tasks?.size).toBe(1);
      const task = [...(tasks?.values() ?? [])][0];
      if (!task) throw new Error("delegated task missing");
      await vi.waitFor(() => expect(task.childSessionId).toBeTruthy());
      const childId = task.childSessionId as string;
      expect(repository.getSession(childId)?.parentSessionId).toBe(parent.id);
      expect(JSON.parse(internal.subagentStatus("parent-run", {}).output).tasks).toEqual([
        expect.objectContaining({
          id: task.id,
          status: "queued",
          child_session_id: childId,
          child_run_id: null,
        }),
      ]);
      expect(internal.executeRun).not.toHaveBeenCalled();
      internal.releaseSubagentSlot();
      held = false;
      await vi.waitFor(() => expect(internal.executeRun).toHaveBeenCalledOnce());
      const started = internal.executeRun.mock.calls[0]?.[0] as {
        runId: string;
        session: SessionView;
      };
      expect(started.session.id).toBe(childId);
      expect(JSON.parse(internal.subagentStatus("parent-run", {}).output).tasks).toEqual([
        expect.objectContaining({
          id: task.id,
          status: "running",
          child_session_id: childId,
          child_run_id: started.runId,
        }),
      ]);
      repository.updateSession(childId, { status: "idle" });
      internal.activeRuns.delete(childId);
      finish();
      await task.promise;
      expect(internal.managedCollaborators.has(childId)).toBe(false);
      expect(JSON.parse(internal.subagentStatus("parent-run", {}).output).tasks).toEqual([
        expect.objectContaining({
          id: task.id,
          status: "completed",
          child_session_id: childId,
          child_run_id: started.runId,
        }),
      ]);
    } finally {
      if (held) internal.releaseSubagentSlot();
      controller.abort();
      finish();
      await chat.shutdown();
      database.close();
    }
  });

  it("limits status queries to selected tasks in the current parent run", () => {
    const { internal } = controls();
    const current = new DelegatedTaskRegistry<ChildResult>();
    const other = new DelegatedTaskRegistry<ChildResult>();
    add(current, "first");
    add(current, "second");
    add(other, "other-run-task");
    current.markRunning("first", { sessionId: "child" });
    internal.delegatedTasks.set("run", current);
    internal.delegatedTasks.set("other-run", other);
    internal.managedCollaborators.set("child", {
      parentSessionId: "parent",
      parentRunId: "run",
      childRunId: "child-run",
      signal: new AbortController().signal,
    });

    const status = internal.subagentStatus("run", { task_ids: ["first", "first"] });
    expect(status.isError).toBe(false);
    expect(JSON.parse(status.output).tasks).toEqual([
      expect.objectContaining({
        id: "first",
        status: "running",
        child_session_id: "child",
        child_run_id: "child-run",
        delivered: false,
      }),
    ]);
    expect(() => internal.subagentStatus("run", { task_ids: ["other-run-task"] })).toThrow(
      "SUBAGENT_TASK_NOT_FOUND",
    );
    expect(current.get("first")?.delivered).toBe(false);
  });

  it("waits for any selected task once, without cancelling pending work or duplicating verification", async () => {
    const { internal } = controls();
    const tasks = new DelegatedTaskRegistry<ChildResult>();
    const first = add(tasks, "first");
    const second = add(tasks, "second");
    internal.delegatedTasks.set("run", tasks);
    internal.runHostTool = vi.fn();

    const waiting = internal.waitSubagents("run", { task_ids: ["first", "second"], mode: "any" });
    first.resolve({
      output: "first finished",
      isError: false,
      childSessionId: "child",
      verification: { childId: "child", commands: ["npm test"] },
    });
    const result = await waiting;
    expect(result.output).toContain("first finished");
    expect(result.output).toContain('PENDING_SUBAGENTS: ["second"]');
    expect(tasks.get("second")?.status).toBe("queued");
    expect(internal.parentVerificationQueue.get("run")).toEqual([
      { childId: "child", commands: ["npm test"] },
    ]);
    expect(internal.runHostTool).not.toHaveBeenCalled();
    const timeout = await internal.waitSubagents("run", { mode: "any", timeout_ms: 0 });
    expect(timeout.output).toContain('PENDING_SUBAGENTS: ["second"]');
    expect(timeout.output).not.toContain("first finished");
    expect(internal.parentVerificationQueue.get("run")).toHaveLength(1);
    second.resolve({ output: "second finished", isError: false });
    expect((await internal.waitSubagents("run")).output).toContain("second finished");
  });

  it("only queues bounded guidance for an active child owned by this run and never restarts it", async () => {
    const { chat, internal } = controls();
    const tasks = new DelegatedTaskRegistry<ChildResult>();
    const task = add(tasks, "task");
    tasks.markRunning("task", { sessionId: "child" });
    internal.delegatedTasks.set("run", tasks);
    const controller = new AbortController();
    internal.managedCollaborators.set("child", {
      parentSessionId: "parent",
      parentRunId: "run",
      signal: controller.signal,
    });
    const send = vi.spyOn(chat, "send");

    expect(
      internal.sendSubagentMessage("other-run", { task_id: "task", message: "x" }).isError,
    ).toBe(true);
    expect(
      internal.sendSubagentMessage("run", { task_id: "task", message: "x".repeat(8001) }).isError,
    ).toBe(true);
    for (let index = 0; index < 16; index++) {
      const sent = internal.sendSubagentMessage("run", {
        task_id: "task",
        message: `  guidance ${index}  `,
      });
      expect(JSON.parse(sent.output).status).toBe("queued");
    }
    expect(internal.collaborationInbox.get("child")?.[0]?.text).toContain("guidance 0");
    expect(
      internal.sendSubagentMessage("run", { task_id: "task", message: "overflow" }).output,
    ).toContain("INBOX_FULL");
    expect(send).not.toHaveBeenCalled();
    internal.collaborationInbox.delete("child");
    for (let index = 0; index < 8; index++)
      expect(
        internal.sendSubagentMessage("run", { task_id: "task", message: "x".repeat(7900) }).isError,
      ).toBe(false);
    expect(
      internal.sendSubagentMessage("run", { task_id: "task", message: "x".repeat(1000) }).output,
    ).toContain("INBOX_FULL");
    controller.abort();
    expect(internal.sendSubagentMessage("run", { task_id: "task", message: "later" }).isError).toBe(
      true,
    );
    task.resolve({ output: "done", isError: false });
    await task.promise;
    expect(
      internal.sendSubagentMessage("run", { task_id: "task", message: "restart" }).isError,
    ).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it("returns a pending coordination wait and runs queued checks only when the host drains them", async () => {
    const { internal } = controls();
    const tasks = new DelegatedTaskRegistry<ChildResult>();
    const task = add(tasks, "coordination");
    internal.delegatedTasks.set("run", tasks);
    internal.finishRunningCommands = vi.fn(async () => undefined);
    internal.hasPendingCommandWork = vi.fn(() => false);
    internal.executeCoordinationCommands = vi.fn(async () => [
      { command: "npm test", status: "passed", output: "ok" },
    ]);
    const signal = new AbortController().signal;
    const session = { id: "parent" } as SessionView;
    const profile = { id: "qa" } as AgentProfileView;
    const wait = internal.waitSubagents("run", { timeout_ms: 2000 }, session, signal);
    await vi.waitFor(() => expect(tasks.waiterCount).toBe(1));
    const queued = internal.queuedCoordinationCommands(session, profile, "run", signal, [
      "npm test",
    ]);
    expect((await wait).output).toContain("COORDINATION_VERIFICATION_PENDING");
    expect(tasks.get("coordination")?.delivered).toBe(false);
    expect(internal.finishRunningCommands).not.toHaveBeenCalled();
    expect(internal.executeCoordinationCommands).not.toHaveBeenCalled();
    await internal.drainCoordinationVerification("run");
    expect(await queued).toEqual([{ command: "npm test", status: "passed", output: "ok" }]);
    expect(internal.executeCoordinationCommands).toHaveBeenCalledOnce();
    await internal.drainCoordinationVerification("run");
    expect(internal.executeCoordinationCommands).toHaveBeenCalledOnce();
    task.resolve({ output: "complete", isError: false });
    expect((await internal.waitSubagents("run")).output).toContain("complete");
  });

  it("persists every result in the parent tool batch before queued coordination checks run", async () => {
    const database = openDatabase(":memory:");
    const repository = new Repository(database);
    const provider = repository.insertProvider({
      name: "fixture",
      baseUrl: "https://fixture.invalid/v1",
      protocol: "openai_responses",
      authMode: "bearer",
      customHeaderName: null,
    });
    repository.insertModel({
      providerId: provider.id,
      modelId: "fixture",
      displayName: "fixture",
      contextWindow: 128000,
      maxOutputTokens: 1024,
      inputModalities: ["text"],
      outputModalities: ["text"],
      toolCalls: true,
      parallelToolCalls: true,
      reasoningLevels: [],
      anthropicNoneBehavior: "disabled",
    });
    const model = repository.getProvider(provider.id)?.models[0];
    if (!model) throw new Error("fixture model missing");
    repository.saveAgentProfile({
      id: "primary",
      name: "Primary",
      description: "",
      role: "primary",
      instructions: "",
      modelId: null,
      readOnly: false,
      enabled: true,
    });
    const session = repository.insertSession({
      title: "Coordination fixture",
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
    repository.appendMessage({
      sessionId: session.id,
      role: "user",
      parts: [{ type: "text", text: "Run the checks." }],
    });
    const events: ChatStreamEvent[] = [];
    const chat = new ChatService({
      repository,
      promptDirectory: `${process.cwd()}/resources/prompts`,
      providerService: { getActiveApiKey: () => "local" },
      toolRegistry: {
        hasRunningCommands: () => false,
        commandSessions: () => [],
        cancelRun: async () => undefined,
      },
      customToolService: { has: async () => false },
      mcpService: { list: () => [] },
      emit: (event: ChatStreamEvent) => events.push(event),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const internal = chat as unknown as Controls & {
      availableTools: ReturnType<typeof vi.fn>;
      buildSystemPrompt: ReturnType<typeof vi.fn>;
      executeToolCall: ReturnType<typeof vi.fn>;
      executeRun(input: object): Promise<void>;
    };
    internal.availableTools = vi.fn(async () => []);
    internal.buildSystemPrompt = vi.fn(async () => "Fixture");
    internal.finishRunningCommands = vi.fn(async () => undefined);
    internal.hasPendingCommandWork = vi.fn(() => false);
    let persistedAtVerification: Array<{ role: string; parts: unknown[] }> = [];
    internal.executeCoordinationCommands = vi.fn(async () => {
      persistedAtVerification = repository.getMessages(session.id);
      return [{ command: "npm test", status: "passed", output: "ok" }];
    });
    internal.executeToolCall = vi.fn(
      async (input: {
        session: SessionView;
        runId: string;
        signal: AbortSignal;
        toolCall: { name: string };
      }) =>
        input.toolCall.name === "wait_subagents"
          ? internal.waitSubagents(input.runId, {}, input.session, input.signal)
          : { output: "Read result.", isError: false },
    );
    const signal = new AbortController().signal;
    const queued = internal.queuedCoordinationCommands(
      session,
      { id: "qa" } as AgentProfileView,
      "run",
      signal,
      ["npm test"],
    );
    const tasks = new DelegatedTaskRegistry<ChildResult>();
    tasks.add({
      id: "coordination",
      label: "coordination",
      startedAt: "now",
      promise: queued.then(() => ({ output: "QA completed", isError: false })),
    });
    internal.delegatedTasks.set("run", tasks);
    let round = 0;
    modelStream.mockImplementation(async function* () {
      round++;
      if (round === 1) {
        yield { type: "tool_call_started", index: 0, name: "wait_subagents", callId: "wait" };
        yield { type: "tool_call_arguments_delta", index: 0, delta: "{}" };
        yield { type: "tool_call_started", index: 1, name: "read_file", callId: "read" };
        yield { type: "tool_call_arguments_delta", index: 1, delta: '{"path":"evidence"}' };
      } else if (round === 2) {
        yield { type: "tool_call_started", index: 0, name: "wait_subagents", callId: "wait-again" };
        yield { type: "tool_call_arguments_delta", index: 0, delta: "{}" };
      } else yield { type: "text_delta", text: "Checks complete." };
    });
    try {
      await internal.executeRun({
        session,
        provider,
        model,
        runId: "run",
        signal,
        generateTitle: false,
      });
      expect(internal.executeCoordinationCommands).toHaveBeenCalledOnce();
      const results = persistedAtVerification
        .flatMap((message) => message.parts)
        .filter(
          (part): part is { type: "tool_result"; callId: string; output: string } =>
            typeof part === "object" &&
            part !== null &&
            "type" in part &&
            part.type === "tool_result",
        );
      expect(results.map((part) => part.callId)).toEqual(expect.arrayContaining(["wait", "read"]));
      expect(results.find((part) => part.callId === "wait")?.output).toContain(
        "COORDINATION_VERIFICATION_PENDING",
      );
      expect(events.filter((event) => event.type === "run_failed")).toEqual([]);
      expect(events.some((event) => event.type === "run_completed")).toBe(true);
    } finally {
      database.close();
    }
  }, 15_000);
});
