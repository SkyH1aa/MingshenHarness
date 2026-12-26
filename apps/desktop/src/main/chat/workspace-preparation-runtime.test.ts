import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, SessionView } from "../../shared/domain";
import { AgentProfileService } from "../agents/agent-profile-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import type { ToolExecutionResult } from "../tools/tool-registry";
import { ChatService } from "./chat-service";
import { ReactLoopAgent } from "./dsh/agent";

const mocks = vi.hoisted(() => ({
  modelStream: vi.fn(),
  gitSnapshot: vi.fn(async () => new Map()),
}));
vi.mock("../providers/model-stream", async (original) => ({
  ...(await original<typeof import("../providers/model-stream")>()),
  streamModelTurn: mocks.modelStream,
  streamModelAttempt: mocks.modelStream,
}));
vi.mock("../workspace/change-tracker", async (original) => ({
  ...(await original<typeof import("../workspace/change-tracker")>()),
  snapshotWorkspaceChanges: mocks.gitSnapshot,
}));

interface Controls {
  preparingSends: Map<string, unknown>;
  workspacePreparations: Map<
    string,
    {
      session: SessionView;
      signal: AbortSignal;
      pending?: Promise<void>;
      gitBefore?: Map<unknown, unknown>;
    }
  >;
  managedCollaborators: Map<
    string,
    { parentSessionId: string; parentRunId: string; childRunId: string; signal: AbortSignal }
  >;
  availableTools: ReturnType<typeof vi.fn>;
  buildSystemPrompt: ReturnType<typeof vi.fn>;
  buildRuntimePromptContext: ReturnType<typeof vi.fn>;
  prepareProjectMemory: ReturnType<typeof vi.fn>;
  runPostEditChecks: ReturnType<typeof vi.fn>;
  executeRun(input: object): Promise<void>;
  executeToolCall(input: {
    session: SessionView;
    runId: string;
    signal: AbortSignal;
    toolCall: { index: number; callId: string; name: string; arguments: string };
  }): Promise<{ output: string; isError: boolean }>;
  ensureWorkspaceBaseline(session: SessionView, runId: string, signal: AbortSignal): Promise<void>;
}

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
  new AgentProfileService(repository);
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
  const session = repository.insertSession({
    title: "Workspace fixture",
    providerId: provider.id,
    modelId: model.id,
    agentProfileId: "primary",
    workspacePath: "C:\\Fixture",
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "full_access",
    executionMode: "host",
    patchOnly: false,
  });
  repository.appendMessage({
    sessionId: session.id,
    role: "user",
    parts: [{ type: "text", text: "Continue this task." }],
  });
  const events: ChatStreamEvent[] = [];
  const snapshot = vi.fn(
    async (_input: {
      sessionId: string;
      runId: string;
      workspacePath: string;
      signal: AbortSignal;
    }) => {},
  );
  const fileCheckpoint = vi.fn(async () => {});
  const getSnapshotPreferences = vi.fn((): { autoCreate: boolean; managedFilesOnly?: boolean } => ({
    autoCreate: true,
  }));
  const isWorkspaceSnapshotting = vi.fn((_workspacePath: string) => false);
  const worktrees = {
    get: vi.fn((_sessionId: string): string | null => null),
    ensure: vi.fn(async (_sessionId: string, _workspacePath: string) => "C:\\Isolated\\Fixture"),
  };
  const writes: string[] = [];
  const execute = vi.fn(
    async (
      name: string,
      args: { path?: string },
      context: {
        beforeEffect(scope?: "managed-file"): Promise<void>;
        beforeFileWrite(path: string, version: string): Promise<void>;
        onEffectStart(): void;
      },
    ): Promise<ToolExecutionResult> => {
      if (name === "write_file") {
        await context.beforeEffect("managed-file");
        await context.beforeFileWrite(`C:\\Fixture\\${args.path}`, "initial");
        context.onEffectStart();
        writes.push(args.path ?? "");
      }
      return { output: name === "read_file" ? "existing data" : "written", isError: false };
    },
  );
  const chat = new ChatService({
    repository,
    promptDirectory: `${process.cwd()}/resources/prompts`,
    providerService: { getActiveApiKey: () => "local" },
    snapshotService: {
      create: snapshot,
      createFileCheckpoint: fileCheckpoint,
      getPreferences: getSnapshotPreferences,
      isWorkspaceSnapshotting,
    },
    toolRegistry: {
      execute,
      hasRunningCommands: () => false,
      commandSessions: () => [],
      cancelRun: async () => undefined,
    },
    customToolService: { has: async () => false },
    worktreeService: worktrees,
    dockerService: { getImage: () => null },
    mcpService: { list: () => [] },
    emit: (event: ChatStreamEvent) => events.push(event),
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const controls = chat as unknown as Controls;
  controls.availableTools = vi.fn(async () =>
    ["read_file", "write_file"].map((name) => ({
      name,
      description: name,
      parameters: { type: "object" },
    })),
  );
  controls.buildSystemPrompt = vi.fn(async () => "Fixture");
  controls.buildRuntimePromptContext = vi.fn(async () => "");
  controls.prepareProjectMemory = vi.fn(async () => {});
  controls.runPostEditChecks = vi.fn(async () => "");
  function write(id: string, runId: string, signal: AbortSignal, owner = session) {
    return controls.executeToolCall({
      session: owner,
      runId,
      signal,
      toolCall: {
        index: 0,
        callId: id,
        name: "write_file",
        arguments: JSON.stringify({ path: `${id}.txt`, content: "fixture" }),
      },
    });
  }
  return {
    database,
    repository,
    provider,
    model,
    session,
    controls,
    chat,
    snapshot,
    fileCheckpoint,
    getSnapshotPreferences,
    isWorkspaceSnapshotting,
    worktrees,
    execute,
    writes,
    events,
    write,
  };
}

afterEach(() => {
  mocks.modelStream.mockReset();
  mocks.gitSnapshot.mockReset();
  mocks.gitSnapshot.mockResolvedValue(new Map());
});

describe("production agent routing and workspace protection", () => {
  it.each(["code", "work", "chat"] as const)(
    "uses one engine and keeps its permissions through the complete %s turn",
    async (agentMode) => {
      const f = fixture();
      const session = {
        ...f.session,
        agentMode,
        ...(agentMode === "chat" ? { workspacePath: null } : {}),
      };
      f.repository.updateSession(session.id, { agentMode, workspacePath: session.workspacePath });
      f.getSnapshotPreferences.mockReturnValue({ autoCreate: true, managedFilesOnly: true });
      const driver = vi.spyOn(ReactLoopAgent.prototype, "turn");
      const legacy = vi.spyOn(
        f.chat as unknown as { runChatTurns(): Promise<void> },
        "runChatTurns",
      );
      let round = 0;
      mocks.modelStream.mockImplementation(async function* () {
        if (++round === 1) {
          yield { type: "tool_call_started", index: 0, name: "write_file", callId: "write" };
          yield {
            type: "tool_call_arguments_delta",
            index: 0,
            delta: '{"path":"test.txt","content":"test"}',
          };
        } else yield { type: "text_delta", text: "Finished" };
      });
      try {
        await f.controls.executeRun({
          session,
          provider: f.provider,
          model: f.model,
          runId: "run",
          signal: new AbortController().signal,
          generateTitle: false,
        });
        const checkpoint = f.repository.getSetting(`workbench.checkpoint.${session.id}`) as {
          agentLoop?: unknown;
        };
        expect(f.events.some((event) => event.type === "run_completed")).toBe(true);
        expect(driver).toHaveBeenCalledTimes(agentMode === "chat" ? 0 : 1);
        expect(legacy).toHaveBeenCalledTimes(agentMode === "chat" ? 1 : 0);
        expect(f.writes).toEqual(agentMode === "chat" ? [] : ["test.txt"]);
        expect(f.snapshot).not.toHaveBeenCalled();
        const trace = f.repository
          .listTrajectory(session.id, "run")
          .filter((e) => e.type.startsWith("dsh/"));
        if (agentMode === "chat") {
          expect(trace).toEqual([]);
          expect(checkpoint.agentLoop).toBeUndefined();
          expect(f.fileCheckpoint).not.toHaveBeenCalled();
          expect(JSON.stringify(f.repository.getMessages(session.id))).toContain(
            "CHAT_TOOL_DENIED",
          );
        } else {
          expect(checkpoint.agentLoop).toMatchObject({
            engine: "dsh",
            phase: "turn/end",
            reason: "completed",
            step: 2,
            attempt: 1,
          });
          expect(trace.map((e) => e.type)).toEqual([
            "dsh/turn/start",
            "dsh/step/start",
            "dsh/request",
            "dsh/tools",
            "dsh/step/end",
            "dsh/step/start",
            "dsh/request",
            "dsh/step/end",
            "dsh/turn/end",
          ]);
          expect(trace.at(-1)?.payload).toMatchObject({
            reason: "completed",
            anchor: f.repository.getLastMessageIdentity(session.id),
          });
          expect(JSON.stringify(trace)).not.toContain("test.txt");
          expect(f.fileCheckpoint).toHaveBeenCalledOnce();
        }
      } finally {
        driver.mockRestore();
        legacy.mockRestore();
        f.database.close();
      }
    },
  );
  it.each(["work", "code"] as const)(
    "records an undeclared %s call as denied without running hooks or a hidden fallback",
    async (agentMode) => {
      const f = fixture();
      f.repository.updateSession(f.session.id, { agentMode });
      f.controls.availableTools.mockResolvedValue([]);
      let sent = false;
      mocks.modelStream.mockImplementation(async function* () {
        if (!sent) {
          sent = true;
          yield { type: "tool_call_started", name: "write_file", callId: "missing", index: 0 };
          yield { type: "tool_call_arguments", index: 0, arguments: '{"path":"bad.txt"}' };
        } else yield { type: "text_delta", text: "Denied" };
      });
      try {
        await f.controls.executeRun({
          session: { ...f.session, agentMode },
          provider: f.provider,
          model: f.model,
          runId: "run",
          signal: new AbortController().signal,
          generateTitle: false,
        });
        expect(f.execute).not.toHaveBeenCalled();
        expect(f.snapshot).not.toHaveBeenCalled();
        expect(f.writes).toEqual([]);
        expect(JSON.stringify(f.repository.getMessages(f.session.id))).toContain("UNKNOWN_TOOL");
      } finally {
        f.database.close();
      }
    },
  );
  it.each(["work", "code"] as const)(
    "settles a cancelled %s approval and publishes the following undispatched command without starting it",
    async (agentMode) => {
      const f = fixture();
      const controller = new AbortController();
      const session = f.repository.updateSession(f.session.id, { agentMode });
      f.controls.availableTools.mockResolvedValue([
        { name: "run_command", description: "local", parameters: { type: "object" } },
      ]);
      f.execute.mockImplementation(async () => {
        controller.abort(new Error("approval cancelled"));
        return { output: "approval cancelled", isError: true };
      });
      mocks.modelStream.mockImplementation(async function* () {
        for (const index of [0, 1]) {
          yield { type: "tool_call_started", index, name: "run_command", callId: `cmd${index}` };
          yield {
            type: "tool_call_arguments",
            index,
            arguments: '{"command":"Write-Output local"}',
          };
        }
      });
      try {
        await f.controls.executeRun({
          session,
          provider: f.provider,
          model: f.model,
          runId: "run",
          signal: controller.signal,
          generateTitle: false,
        });
        expect(f.execute).toHaveBeenCalledOnce();
        expect(f.snapshot).not.toHaveBeenCalled();
        expect(f.events.some((event) => event.type === "run_interrupted")).toBe(true);
        const receipts = f.events.flatMap((event) =>
          event.type === "assistant_message"
            ? event.message.parts.filter((part) => part.type === "tool_result")
            : [],
        );
        expect(receipts).toHaveLength(2);
        for (const receipt of receipts)
          expect(receipt.outcome).toMatchObject({
            status: "cancelled",
            effect: "none",
            validation: { status: "validated", source: "builtin" },
          });
        expect(receipts[0]).toMatchObject({
          callId: "cmd0",
          outcome: { codes: ["TOOL_CANCELLED"] },
        });
        expect(receipts[1]).toMatchObject({
          callId: "cmd1",
          outcome: { codes: ["TOOL_NOT_DISPATCHED"] },
        });
        expect(f.repository.toolDispatch.outstandingForTurn(session.id, "run")).toEqual([]);
      } finally {
        f.database.close();
      }
    },
  );
  it("upgrades a target-only baseline once without replacing the first Git baseline", async () => {
    const f = fixture();
    const signal = new AbortController().signal;
    f.getSnapshotPreferences.mockReturnValue({ autoCreate: true, managedFilesOnly: true });
    f.controls.workspacePreparations.set("run", { session: f.session, signal });
    try {
      expect((await f.write("first", "run", signal)).isError).toBe(false);
      expect(f.snapshot).not.toHaveBeenCalled();
      await f.controls.ensureWorkspaceBaseline(f.session, "run", signal);
      await f.controls.ensureWorkspaceBaseline(f.session, "run", signal);
      expect(f.snapshot).toHaveBeenCalledOnce();
      expect(mocks.gitSnapshot).toHaveBeenCalledOnce();
      expect(f.fileCheckpoint).toHaveBeenCalledOnce();
    } finally {
      f.database.close();
    }
  });
  it("fails a target-only write closed when recovery storage is exhausted", async () => {
    const f = fixture();
    const signal = new AbortController().signal;
    f.getSnapshotPreferences.mockReturnValue({ autoCreate: true, managedFilesOnly: true });
    f.fileCheckpoint.mockRejectedValue(new Error("SNAPSHOT_CHECKPOINT_LIMIT"));
    f.controls.workspacePreparations.set("run", { session: f.session, signal });
    try {
      await expect(
        f.write("file", "run", signal).catch((error) => ({ isError: true, output: String(error) })),
      ).resolves.toMatchObject({
        isError: true,
        output: expect.stringContaining("SNAPSHOT_CHECKPOINT_LIMIT"),
      });
      expect(f.writes).toEqual([]);
    } finally {
      f.database.close();
    }
  });
});

describe("lazy workspace preparation", () => {
  it("skips opted-out full snapshots but still prepares Git and managed-file recovery checkpoints", async () => {
    const f = fixture();
    const controller = new AbortController();
    f.getSnapshotPreferences.mockReturnValue({ autoCreate: false });
    f.controls.workspacePreparations.set("run", { session: f.session, signal: controller.signal });
    try {
      expect((await f.write("first", "run", controller.signal)).isError).toBe(false);
      expect(f.snapshot).not.toHaveBeenCalled();
      expect(mocks.gitSnapshot).toHaveBeenCalledOnce();
      expect(f.fileCheckpoint).toHaveBeenCalledOnce();
      expect(f.writes).toEqual(["first.txt"]);
      expect(f.events).toContainEqual(
        expect.objectContaining({
          type: "activity",
          activity: expect.objectContaining({
            detail: expect.stringContaining("已关闭自动完整快照"),
          }),
        }),
      );
    } finally {
      f.database.close();
    }
  });

  it("blocks a mutation while a manual snapshot holds the same workspace", async () => {
    const f = fixture();
    const signal = new AbortController().signal;
    f.isWorkspaceSnapshotting.mockReturnValue(true);
    f.controls.workspacePreparations.set("run", { session: f.session, signal });
    try {
      await expect(f.controls.ensureWorkspaceBaseline(f.session, "run", signal)).rejects.toThrow(
        "正在创建或恢复快照",
      );
      expect(f.snapshot).not.toHaveBeenCalled();
      expect(f.writes).toEqual([]);
    } finally {
      f.database.close();
    }
  });

  it("treats a preparing worktree session as busy at its isolated directory", () => {
    const f = fixture();
    f.repository.updateSession(f.session.id, { executionMode: "worktree" });
    f.worktrees.get.mockReturnValue("C:\\Isolated\\Fixture");
    f.controls.preparingSends.set(f.session.id, {});
    try {
      expect(f.chat.isWorkspaceBusy("C:\\Isolated\\Fixture")).toBe(true);
      expect(f.chat.isWorkspaceBusy("C:\\Isolated\\Fixture\\nested")).toBe(true);
      expect(f.worktrees.get).toHaveBeenCalledWith(f.session.id);
    } finally {
      f.database.close();
    }
  });

  it("rechecks the effective worktree snapshot lock before calling the model", async () => {
    const f = fixture();
    f.repository.updateSession(f.session.id, { executionMode: "worktree" });
    f.isWorkspaceSnapshotting.mockImplementation(
      (workspacePath) => workspacePath === "C:\\Isolated\\Fixture",
    );
    try {
      await f.controls.executeRun({
        session: { ...f.session, executionMode: "worktree" },
        provider: f.provider,
        model: f.model,
        runId: "isolated-run",
        signal: new AbortController().signal,
        generateTitle: false,
      });
      const trace = f.repository.listTrajectory(f.session.id, "isolated-run");
      expect(trace.map((e) => e.type)).toEqual(["dsh/turn/start", "dsh/turn/end"]);
      expect(trace.at(-1)?.payload).toMatchObject({ step: 0, attempt: 0, reason: "error" });
      expect(f.worktrees.ensure).toHaveBeenCalledWith(
        f.session.id,
        f.session.workspacePath,
        expect.any(AbortSignal),
      );
      expect(f.events).toContainEqual(
        expect.objectContaining({
          type: "run_failed",
          error: expect.stringContaining("正在创建或恢复快照"),
        }),
      );
      expect(mocks.modelStream).not.toHaveBeenCalled();
      expect(f.snapshot).not.toHaveBeenCalled();
      expect(f.writes).toEqual([]);
    } finally {
      f.database.close();
    }
  });

  it.each([false, true])(
    "does not snapshot before a text or read-only continuation (read=%s)",
    async (read) => {
      const f = fixture();
      let round = 0;
      mocks.modelStream.mockImplementation(async function* () {
        expect(f.snapshot).not.toHaveBeenCalled();
        expect(mocks.gitSnapshot).not.toHaveBeenCalled();
        round++;
        if (read && round === 1) {
          yield { type: "tool_call_started", index: 0, name: "read_file", callId: "read" };
          yield { type: "tool_call_arguments_delta", index: 0, delta: '{"path":"a.txt"}' };
        } else yield { type: "text_delta", text: "Continuation complete." };
      });
      try {
        await f.controls.executeRun({
          session: f.session,
          provider: f.provider,
          model: f.model,
          runId: "run",
          signal: new AbortController().signal,
          generateTitle: false,
        });
        expect(f.events.some((event) => event.type === "run_completed")).toBe(true);
        expect(f.events.some((event) => event.type === "run_failed")).toBe(false);
        expect(f.snapshot).not.toHaveBeenCalled();
        expect(mocks.gitSnapshot).not.toHaveBeenCalled();
        expect(f.execute).toHaveBeenCalledTimes(read ? 1 : 0);
      } finally {
        f.database.close();
      }
    },
  );

  it("waits for snapshot and Git baselines before the first real write", async () => {
    const f = fixture();
    const gate = deferred();
    f.snapshot.mockImplementation(async () => await gate.promise);
    const controller = new AbortController();
    f.controls.workspacePreparations.set("run", { session: f.session, signal: controller.signal });
    try {
      const writing = f.write("first", "run", controller.signal);
      await vi.waitFor(() => expect(f.snapshot).toHaveBeenCalledOnce());
      expect(mocks.gitSnapshot).not.toHaveBeenCalled();
      expect(f.fileCheckpoint).not.toHaveBeenCalled();
      expect(f.writes).toEqual([]);
      gate.resolve();
      expect((await writing).isError).toBe(false);
      expect(mocks.gitSnapshot).toHaveBeenCalledOnce();
      expect(f.fileCheckpoint).toHaveBeenCalledOnce();
      expect(f.writes).toEqual(["first.txt"]);
      expect(f.snapshot.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.gitSnapshot.mock.invocationCallOrder[0] ?? 0,
      );
      expect(mocks.gitSnapshot.mock.invocationCallOrder[0]).toBeLessThan(
        f.fileCheckpoint.mock.invocationCallOrder[0] ?? 0,
      );
    } finally {
      gate.resolve();
      f.database.close();
    }
  });

  it("blocks the first mutation in a real model run until its baseline is ready", async () => {
    const f = fixture();
    const gate = deferred();
    f.snapshot.mockImplementation(async () => await gate.promise);
    let round = 0;
    mocks.modelStream.mockImplementation(async function* () {
      round++;
      if (round === 1) {
        yield { type: "tool_call_started", index: 0, name: "write_file", callId: "write" };
        yield {
          type: "tool_call_arguments_delta",
          index: 0,
          delta: '{"path":"first.txt","content":"fixture"}',
        };
      } else yield { type: "text_delta", text: "Completed." };
    });
    try {
      const run = f.controls.executeRun({
        session: f.session,
        provider: f.provider,
        model: f.model,
        runId: "run",
        signal: new AbortController().signal,
        generateTitle: false,
      });
      await vi.waitFor(() => expect(f.snapshot).toHaveBeenCalledOnce());
      expect(round).toBe(1);
      expect(f.writes).toEqual([]);
      expect(mocks.gitSnapshot).not.toHaveBeenCalled();
      gate.resolve();
      await run;
      expect(f.writes).toEqual(["first.txt"]);
      expect(f.events.some((event) => event.type === "run_completed")).toBe(true);
      expect(f.events.some((event) => event.type === "run_failed")).toBe(false);
    } finally {
      gate.resolve();
      f.database.close();
    }
  });

  it("reports incomplete Git coverage and preserves it in the same-path run summary", async () => {
    const f = fixture();
    mocks.gitSnapshot
      .mockResolvedValueOnce(
        Object.assign(
          new Map([
            ["same.txt", { status: " M", additions: 0, deletions: 0, countsIncomplete: true }],
          ]),
          { complete: false, pathsComplete: true, reasons: ["git-numstat-unavailable"] },
        ),
      )
      .mockResolvedValueOnce(
        Object.assign(new Map([["same.txt", { status: " M", additions: 2, deletions: 1 }]]), {
          complete: true,
          pathsComplete: true,
          reasons: [],
        }),
      );
    f.execute.mockImplementation(async (name, _args, context) => {
      if (name !== "write_file") return { output: "read", isError: false };
      await context.beforeEffect();
      await context.beforeFileWrite("C:\\Fixture\\same.txt", "initial");
      context.onEffectStart();
      return {
        output: "written",
        isError: false,
        fileChanges: [
          { path: "C:\\Fixture\\same.txt", changeType: "modified", additions: 1, deletions: 0 },
        ],
      };
    });
    let round = 0;
    mocks.modelStream.mockImplementation(async function* () {
      if (++round === 1) {
        yield { type: "tool_call_started", index: 0, name: "write_file", callId: "write" };
        yield {
          type: "tool_call_arguments_delta",
          index: 0,
          delta: '{"path":"same.txt","content":"fixture"}',
        };
      } else yield { type: "text_delta", text: "Completed." };
    });
    try {
      await f.controls.executeRun({
        session: f.session,
        provider: f.provider,
        model: f.model,
        runId: "run",
        signal: new AbortController().signal,
        generateTitle: false,
      });
      const warning = f.events.find(
        (event) => event.type === "activity" && event.activity.title === "变更统计不完整",
      );
      expect(warning).toMatchObject({
        activity: {
          detail: expect.stringContaining("git-numstat-unavailable"),
        },
      });
      if (warning?.type !== "activity") throw new Error("coverage warning missing");
      expect(warning.activity.detail).toContain("不能据此保证已检测全部文件变化");
      const summaries = f.events.flatMap((event) =>
        event.type === "assistant_message"
          ? event.message.parts.flatMap((part) =>
              part.type === "run_summary" ? [part.summary] : [],
            )
          : [],
      );
      expect(summaries.at(-1)?.fileChanges).toContainEqual(
        expect.objectContaining({ path: "same.txt", countsIncomplete: true }),
      );
      expect(f.events.some((event) => event.type === "run_completed")).toBe(true);
      expect(f.events.some((event) => event.type === "run_failed")).toBe(false);
    } finally {
      f.database.close();
    }
  });

  it("shares one pending workspace baseline between concurrent writes in the same run", async () => {
    const f = fixture();
    const gate = deferred();
    f.snapshot.mockImplementation(async () => await gate.promise);
    const controller = new AbortController();
    f.controls.workspacePreparations.set("run", { session: f.session, signal: controller.signal });
    try {
      const first = f.write("first", "run", controller.signal);
      const second = f.write("second", "run", controller.signal);
      await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
      expect(f.snapshot).toHaveBeenCalledOnce();
      expect(f.writes).toEqual([]);
      gate.resolve();
      expect((await Promise.all([first, second])).every((result) => !result.isError)).toBe(true);
      expect(mocks.gitSnapshot).toHaveBeenCalledOnce();
      expect(f.writes.sort()).toEqual(["first.txt", "second.txt"]);
    } finally {
      gate.resolve();
      f.database.close();
    }
  });

  it("shares the parent's baseline with its actual child in the same workspace", async () => {
    const f = fixture();
    const gate = deferred();
    f.snapshot.mockImplementation(async () => await gate.promise);
    const parentSignal = new AbortController().signal;
    const childSignal = new AbortController().signal;
    const child = { ...f.session, id: "child-session", parentSessionId: f.session.id };
    f.controls.workspacePreparations.set("parent-run", {
      session: f.session,
      signal: parentSignal,
    });
    f.controls.workspacePreparations.set("child-run", { session: child, signal: childSignal });
    f.controls.managedCollaborators.set(child.id, {
      parentSessionId: f.session.id,
      parentRunId: "parent-run",
      childRunId: "child-run",
      signal: childSignal,
    });
    try {
      const parent = f.controls.ensureWorkspaceBaseline(f.session, "parent-run", parentSignal);
      const delegated = f.controls.ensureWorkspaceBaseline(child, "child-run", childSignal);
      expect(f.snapshot).toHaveBeenCalledOnce();
      expect(f.snapshot.mock.calls[0]?.[0]).toMatchObject({
        sessionId: f.session.id,
        runId: "parent-run",
        workspacePath: f.session.workspacePath,
      });
      gate.resolve();
      await Promise.all([parent, delegated]);
      expect(mocks.gitSnapshot).toHaveBeenCalledOnce();
      expect(f.controls.workspacePreparations.get("parent-run")?.gitBefore).toBeDefined();
      expect(f.controls.workspacePreparations.get("child-run")?.gitBefore).toBeUndefined();
    } finally {
      gate.resolve();
      f.database.close();
    }
  });

  it("cancels only the child immediately while the parent's shared baseline continues", async () => {
    const f = fixture();
    const gate = deferred();
    f.snapshot.mockImplementation(async () => await gate.promise);
    const parent = new AbortController();
    const child = new AbortController();
    const childSession = { ...f.session, id: "child-session", parentSessionId: f.session.id };
    f.controls.workspacePreparations.set("parent-run", {
      session: f.session,
      signal: parent.signal,
    });
    f.controls.workspacePreparations.set("child-run", {
      session: childSession,
      signal: child.signal,
    });
    f.controls.managedCollaborators.set(childSession.id, {
      parentSessionId: f.session.id,
      parentRunId: "parent-run",
      childRunId: "child-run",
      signal: child.signal,
    });
    const removeListener = vi.spyOn(child.signal, "removeEventListener");
    let parentComplete = false;
    const parentWait = f.controls
      .ensureWorkspaceBaseline(f.session, "parent-run", parent.signal)
      .then(() => {
        parentComplete = true;
      });
    try {
      const childWait = f.controls.ensureWorkspaceBaseline(childSession, "child-run", child.signal);
      const stopped = expect(childWait).rejects.toThrow("child stopped");
      child.abort(new Error("child stopped"));
      await stopped;
      expect(parentComplete).toBe(false);
      expect(parent.signal.aborted).toBe(false);
      expect(f.snapshot).toHaveBeenCalledOnce();
      expect(f.snapshot.mock.calls[0]?.[0].signal).toBe(parent.signal);
      expect(mocks.gitSnapshot).not.toHaveBeenCalled();
      expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function));
      gate.resolve();
      await parentWait;
      expect(parentComplete).toBe(true);
      expect(mocks.gitSnapshot).toHaveBeenCalledOnce();
    } finally {
      gate.resolve();
      await parentWait;
      f.database.close();
    }
  });

  it("removes a child's abort listener on both shared-baseline success and failure", async () => {
    for (const fail of [false, true]) {
      const f = fixture();
      const gate = deferred();
      mocks.gitSnapshot.mockImplementationOnce(async () => {
        await gate.promise;
        if (fail) throw new Error("baseline failed");
        return new Map();
      });
      const parent = new AbortController();
      const child = new AbortController();
      const childSession = { ...f.session, id: "child-session", parentSessionId: f.session.id };
      f.controls.workspacePreparations.set("parent-run", {
        session: f.session,
        signal: parent.signal,
      });
      f.controls.managedCollaborators.set(childSession.id, {
        parentSessionId: f.session.id,
        parentRunId: "parent-run",
        childRunId: "child-run",
        signal: child.signal,
      });
      const removeListener = vi.spyOn(child.signal, "removeEventListener");
      try {
        const waiting = f.controls.ensureWorkspaceBaseline(childSession, "child-run", child.signal);
        const observed = fail
          ? expect(waiting).rejects.toThrow("baseline failed")
          : expect(waiting).resolves.toBeUndefined();
        await vi.waitFor(() => expect(mocks.gitSnapshot).toHaveBeenCalled());
        gate.resolve();
        await observed;
        expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function));
      } finally {
        gate.resolve();
        f.database.close();
      }
      mocks.gitSnapshot.mockClear();
    }
  });

  it("never executes a write when cancelled while its baseline is pending", async () => {
    const f = fixture();
    const gate = deferred();
    f.snapshot.mockImplementation(async () => await gate.promise);
    const controller = new AbortController();
    f.controls.workspacePreparations.set("run", { session: f.session, signal: controller.signal });
    try {
      const writing = f.write("first", "run", controller.signal);
      await vi.waitFor(() => expect(f.snapshot).toHaveBeenCalledOnce());
      controller.abort(new Error("stopped before baseline"));
      gate.resolve();
      try {
        const result = await writing;
        expect(result.isError).toBe(true);
      } catch (error) {
        expect(String(error)).toContain("stopped before baseline");
      }
      expect(mocks.gitSnapshot).not.toHaveBeenCalled();
      expect(f.fileCheckpoint).not.toHaveBeenCalled();
      expect(f.writes).toEqual([]);
    } finally {
      gate.resolve();
      f.database.close();
    }
  });

  it("does not write if cancelled while the Git portion of the baseline is pending", async () => {
    const f = fixture();
    const gate = deferred();
    mocks.gitSnapshot.mockImplementation(async () => {
      await gate.promise;
      return new Map();
    });
    const controller = new AbortController();
    f.controls.workspacePreparations.set("run", { session: f.session, signal: controller.signal });
    try {
      const writing = f.write("first", "run", controller.signal);
      await vi.waitFor(() => expect(mocks.gitSnapshot).toHaveBeenCalledOnce());
      expect(f.snapshot).toHaveBeenCalledOnce();
      expect(f.fileCheckpoint).not.toHaveBeenCalled();
      expect(f.writes).toEqual([]);
      controller.abort(new Error("stopped during Git snapshot"));
      gate.resolve();
      try {
        const result = await writing;
        expect(result.isError).toBe(true);
      } catch (error) {
        expect(String(error)).toContain("stopped during Git snapshot");
      }
      expect(f.fileCheckpoint).not.toHaveBeenCalled();
      expect(f.writes).toEqual([]);
    } finally {
      gate.resolve();
      f.database.close();
    }
  });
});
