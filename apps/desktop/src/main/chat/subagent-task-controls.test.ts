import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentProfileView, ChatStreamEvent, SessionView } from "../../shared/domain";
import { AgentProfileService } from "../agents/agent-profile-service";
import type { StreamTurnInput } from "../providers/model-stream";
import { RuntimeService } from "../runtime/runtime-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { ChatService } from "./chat-service";
import { DelegatedTaskRegistry } from "./delegated-task-service";
import type { RunPhaseTracker } from "./run-phase-tracker";

const modelStream = vi.hoisted(() => vi.fn());
vi.mock("../providers/model-stream", async (original) => ({
  ...(await original<typeof import("../providers/model-stream")>()),
  streamModelTurn: modelStream,
  streamModelAttempt: modelStream,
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
    {
      parentSessionId: string;
      parentRunId: string;
      childRunId?: string;
      expectedChildRunId?: string;
      signal: AbortSignal;
    }
  >;
  collaborationInbox: Map<string, Array<{ id: string; text: string }>>;
  activeToolCalls: Map<string, number>;
  workspaceLockWaits: Map<string, number>;
  runPhases: RunPhaseTracker;
  wakeCollaborationWaiters(runId: string): void;
  parentVerificationQueue: Map<string, Array<{ childId: string; commands: string[] }>>;
  pendingCollaboration(
    sessionId: string,
    runId: string,
  ): Array<{ id: string; text: string; targetRunId: string }>;
  deliverCollaboration(
    sessionId: string,
    message: { id: string; text: string; targetRunId: string },
  ): unknown;
  queueSubagentNotice(
    sessionId: string,
    runId: string,
    taskId: string,
    label: string,
    result: ChildResult,
  ): void;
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
  const settings = new Map<string, unknown>();
  const chat = new ChatService({
    repository: {
      getSetting: (key: string) => settings.get(key) ?? null,
      hasSetting: (key: string) => settings.has(key),
      setSetting: (key: string, value: unknown) => settings.set(key, value),
      getSession: () => null,
    },
    toolRegistry: { hasRunningCommands: () => false, commandSessions: () => [] },
    emit: vi.fn(),
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  return { chat, internal: chat as unknown as Controls, settings };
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
  it.each([false, true])(
    "queues guidance for the admitted child run while waiting for a slot (runtime=%s)",
    async (withRuntime) => {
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
        ...(withRuntime ? { runtimeService: new RuntimeService(database, repository) } : {}),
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
        const expectedRunId = internal.managedCollaborators.get(childId)?.expectedChildRunId;
        expect(expectedRunId).toBeTruthy();
        expect(
          internal.sendSubagentMessage("parent-run", {
            task_id: task.id,
            message: "Queued guidance",
          }).isError,
        ).toBe(false);
        internal.releaseSubagentSlot();
        held = false;
        await vi.waitFor(() => expect(internal.executeRun).toHaveBeenCalledOnce());
        const started = internal.executeRun.mock.calls[0]?.[0] as {
          runId: string;
          session: SessionView;
        };
        expect(started.session.id).toBe(childId);
        expect(started.runId).toBe(expectedRunId);
        const guidance = internal.pendingCollaboration(childId, started.runId);
        expect(guidance).toHaveLength(1);
        expect(guidance[0]?.targetRunId).toBe(started.runId);
        expect(guidance[0]?.text).toContain("Queued guidance");
        expect(guidance[0]?.text).not.toContain("UNDELIVERED_FROM_PREVIOUS_RUN");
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
    },
  );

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
    const { chat, internal, settings } = controls();
    const tasks = new DelegatedTaskRegistry<ChildResult>();
    const task = add(tasks, "task");
    tasks.markRunning("task", { sessionId: "child" });
    internal.delegatedTasks.set("run", tasks);
    const controller = new AbortController();
    internal.managedCollaborators.set("child", {
      parentSessionId: "parent",
      parentRunId: "run",
      childRunId: "child-run",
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
    settings.delete("collaboration.inbox.v1.child");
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

  it("persists undelivered guidance across a service restart and delivers recovered messages once", () => {
    const database = openDatabase(":memory:");
    const repository = new Repository(database);
    const session = repository.insertSession({
      title: "child",
      providerId: null,
      modelId: null,
      agentProfileId: "primary",
      workspacePath: null,
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "full_access",
      executionMode: "host",
      patchOnly: false,
    });
    const makeChat = () =>
      new ChatService({
        repository,
        toolRegistry: {},
        emit: vi.fn(),
      } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const first = makeChat() as unknown as Controls;
    const tasks = new DelegatedTaskRegistry<ChildResult>();
    add(tasks, "task");
    tasks.markRunning("task", { sessionId: session.id, runId: "child-run" });
    first.delegatedTasks.set("parent-run", tasks);
    first.managedCollaborators.set(session.id, {
      parentSessionId: "parent",
      parentRunId: "parent-run",
      childRunId: "child-run",
      signal: new AbortController().signal,
    });
    expect(
      first.sendSubagentMessage("parent-run", { task_id: "task", message: "check migration" })
        .isError,
    ).toBe(false);
    const second = makeChat() as unknown as Controls;
    const recovered = second.pendingCollaboration(session.id, "new-run");
    expect(recovered).toHaveLength(1);
    const message = recovered[0];
    if (!message) throw new Error("recovered message missing");
    expect(message.text).toContain("UNDELIVERED_FROM_PREVIOUS_RUN");
    expect(message.text).toContain("check migration");
    const write = vi.spyOn(repository, "setSetting").mockImplementationOnce(() => {
      throw new Error("simulated storage failure");
    });
    expect(() => second.deliverCollaboration(session.id, message)).toThrow(
      "simulated storage failure",
    );
    expect(repository.getMessages(session.id)).toHaveLength(0);
    write.mockRestore();
    expect(second.pendingCollaboration(session.id, "new-run")).toHaveLength(1);
    expect(second.deliverCollaboration(session.id, message)).toBeTruthy();
    expect(second.deliverCollaboration(session.id, message)).toBeNull();
    expect(repository.getMessages(session.id)).toHaveLength(1);
    expect(second.pendingCollaboration(session.id, "new-run")).toEqual([]);
    database.close();
  });

  it("reports model, input, tool and cooperating-writer phases for the matching run", () => {
    const { internal } = controls();
    const tasks = new DelegatedTaskRegistry<ChildResult>();
    const child = add(tasks, "task");
    tasks.markRunning("task", { sessionId: "child", runId: "child-run" });
    internal.delegatedTasks.set("run", tasks);
    const activity = () => JSON.parse(internal.subagentStatus("run", {}).output).tasks[0].activity;
    const phase = internal.runPhases.begin("child-run");
    expect(activity()).toBe("preparing");
    phase.requestStarted();
    expect(activity()).toBe("waiting_model");
    phase.progress({ type: "text_delta", text: "A" });
    expect(activity()).toBe("streaming_model");
    internal.activeToolCalls.set("child-run", 1);
    expect(activity()).toBe("executing_tool");
    internal.workspaceLockWaits.set("child-run", 1);
    expect(activity()).toBe("waiting_workspace_lock");
    internal.workspaceLockWaits.delete("child-run");
    internal.activeToolCalls.delete("child-run");
    expect(activity()).toBe("streaming_model");
    phase.finish();
    expect(activity()).toBe("preparing");
    child.resolve({ output: "done", isError: false });
  });

  it("distinguishes approval from questions and ignores requests belonging to other runs", () => {
    const approvals: Array<{ sessionId: string; runId: string }> = [];
    const questions: Array<{ sessionId: string; runId: string }> = [];
    let status = "running";
    const chat = new ChatService({
      repository: { getSession: () => ({ status }) },
      approvalBroker: { state: () => ({ requests: approvals }) },
      questionBroker: { list: () => questions },
      toolRegistry: {},
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const internal = chat as unknown as Controls;
    const tasks = new DelegatedTaskRegistry<ChildResult>();
    const child = add(tasks, "task");
    tasks.markRunning("task", { sessionId: "child", runId: "child-run" });
    internal.delegatedTasks.set("run", tasks);
    const activity = () => JSON.parse(internal.subagentStatus("run", {}).output).tasks[0].activity;
    internal.activeToolCalls.set("child-run", 2);
    internal.workspaceLockWaits.set("child-run", 1);
    approvals.push({ sessionId: "child", runId: "another-run" });
    expect(activity()).toBe("waiting_workspace_lock");
    questions.push({ sessionId: "child", runId: "child-run" });
    expect(activity()).toBe("waiting_user");
    approvals.push({ sessionId: "child", runId: "child-run" });
    expect(activity()).toBe("waiting_approval");
    approvals.pop();
    questions.pop();
    expect(activity()).toBe("waiting_workspace_lock");
    internal.workspaceLockWaits.delete("child-run");
    expect(activity()).toBe("executing_tool");
    internal.activeToolCalls.delete("child-run");
    status = "waiting_approval";
    expect(activity()).toBe("waiting_user_or_approval");
    child.resolve({ output: "done", isError: false });
  });

  it("immediately wakes a waiting parent when steerRun accepts guidance", async () => {
    vi.useFakeTimers();
    try {
      const { chat, internal } = controls();
      const tasks = new DelegatedTaskRegistry<ChildResult>();
      const child = add(tasks, "child-task");
      internal.delegatedTasks.set("run", tasks);
      const steering = (
        internal as unknown as {
          runSteering: {
            hasPending: () => boolean;
            enqueue: () => { runId: string; messageId: string };
          };
        }
      ).runSteering;
      const pending = vi.spyOn(steering, "hasPending").mockReturnValue(false);
      vi.spyOn(steering, "enqueue").mockReturnValue({ runId: "run", messageId: "guidance" });
      const waiting = internal.waitSubagents("run", { timeout_ms: 2000 }, {
        id: "parent",
      } as SessionView);
      expect(tasks.waiterCount).toBe(1);
      pending.mockReturnValue(true);
      chat.steerRun({ sessionId: "parent", runId: "run", requestId: "request", text: "continue" });
      expect((await waiting).output).toContain("GUIDANCE_PENDING");
      expect(tasks.waiterCount).toBe(0);
      expect(tasks.get("child-task")?.status).toBe("queued");
      child.resolve({ output: "finished", isError: false });
      await child.promise;
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not accept late completion notices from an absent parent execution", () => {
    const { internal, settings } = controls();
    internal.queueSubagentNotice("parent", "ended-run", "task", "child", {
      output: "late",
      isError: false,
    });
    expect(settings.has("collaboration.inbox.v1.parent")).toBe(false);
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
      buildRuntimePromptContext: ReturnType<typeof vi.fn>;
      executeToolCall: ReturnType<typeof vi.fn>;
      executeRun(input: object): Promise<void>;
    };
    internal.availableTools = vi.fn(async () => []);
    internal.buildSystemPrompt = vi.fn(async () => "Fixture");
    internal.buildRuntimePromptContext = vi.fn(async () => "");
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
      }) => {
        expect(internal.runPhases.current("run")).toBe("preparing");
        return input.toolCall.name === "wait_subagents"
          ? internal.waitSubagents(input.runId, {}, input.session, input.signal)
          : { output: "Read result.", isError: false };
      },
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
    const phases: Array<string | undefined> = [];
    modelStream.mockImplementation(async function* (input: StreamTurnInput) {
      round++;
      phases.push(internal.runPhases.current("run"));
      input.onWireRequestStarted?.();
      phases.push(internal.runPhases.current("run"));
      if (round === 1) {
        yield { type: "text_delta", text: "unfinished" };
        phases.push(internal.runPhases.current("run"));
        input.retry?.onRetry({ attempt: 1, maxRetries: 1, delayMs: 1, error: "fixture" });
        phases.push(internal.runPhases.current("run"));
        input.onWireRequestStarted?.();
        phases.push(internal.runPhases.current("run"));
        yield { type: "tool_call_started", index: 0, name: "wait_subagents", callId: "wait" };
        phases.push(internal.runPhases.current("run"));
        yield { type: "tool_call_arguments_delta", index: 0, delta: "{}" };
        phases.push(internal.runPhases.current("run"));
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
      expect(phases.slice(0, 7)).toEqual([
        "preparing",
        "waiting_model",
        "streaming_model",
        "retrying_model",
        "waiting_model",
        "waiting_model",
        "streaming_model",
      ]);
      expect(internal.runPhases.current("run")).toBeUndefined();

      const aborted = new AbortController();
      modelStream.mockImplementation(async function* (input: StreamTurnInput) {
        input.onWireRequestStarted?.();
        yield { type: "text_delta", text: "partial" };
        expect(internal.runPhases.current("aborted-run")).toBe("streaming_model");
        aborted.abort();
        throw new Error("fixture abort");
      });
      await internal.executeRun({
        session,
        provider,
        model,
        runId: "aborted-run",
        signal: aborted.signal,
        generateTitle: false,
      });
      expect(internal.runPhases.current("aborted-run")).toBeUndefined();
      expect(events.some((event) => event.type === "run_interrupted")).toBe(true);
    } finally {
      database.close();
    }
  }, 15_000);
});
