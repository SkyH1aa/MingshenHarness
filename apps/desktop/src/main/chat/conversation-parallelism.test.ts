import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentMode, ChatStreamEvent, SessionMessage } from "../../shared/domain";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { RuntimeService } from "../runtime/runtime-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { ChatService } from "./chat-service";
import { QueuedPromptService } from "./queued-prompt-service";

const MODES = ["code", "work", "chat"] as const satisfies readonly AgentMode[];
const encoder = new TextEncoder();
const sse = (...events: unknown[]) =>
  events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");

function heldResponse(initial: string) {
  let resolveStarted!: (signal: AbortSignal) => void;
  const started = new Promise<AbortSignal>((resolve) => {
    resolveStarted = resolve;
  });
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let finished = false;
  const stream = new ReadableStream<Uint8Array>({
    start(value) {
      controller = value;
    },
  });
  const append = (text: string) => {
    if (finished) throw new Error("Fixture stream already ended.");
    controller.enqueue(encoder.encode(sse({ type: "response.output_text.delta", delta: text })));
  };
  return {
    started,
    append,
    respond(signal: AbortSignal) {
      if (signal.aborted) throw signal.reason;
      append(initial);
      signal.addEventListener(
        "abort",
        () => {
          if (finished) return;
          finished = true;
          controller.error(signal.reason ?? new Error("aborted"));
        },
        { once: true },
      );
      resolveStarted(signal);
      return new Response(stream);
    },
    complete() {
      if (finished) throw new Error("Fixture stream already ended.");
      finished = true;
      controller.enqueue(
        encoder.encode(
          sse({ type: "response.completed", response: { status: "completed", output: [] } }),
        ),
      );
      controller.close();
    },
  };
}

function textOf(message: SessionMessage) {
  return message.parts
    .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("");
}

function fixture() {
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  const provider = repository.insertProvider({
    name: "In-memory parallelism fixture",
    baseUrl: "https://parallel.fixture.invalid/v1",
    protocol: "openai_responses",
    authMode: "bearer",
    customHeaderName: null,
  });
  const sessions = Object.fromEntries(
    MODES.map((mode) => {
      repository.insertModel({
        providerId: provider.id,
        modelId: `parallel-${mode}`,
        displayName: `Parallel ${mode} fixture`,
        contextWindow: 128_000,
        maxOutputTokens: 2_048,
        inputModalities: ["text"],
        outputModalities: ["text"],
        toolCalls: true,
        parallelToolCalls: false,
        reasoningLevels: [],
        anthropicNoneBehavior: "disabled",
      });
      const model = repository
        .getProvider(provider.id)
        ?.models.find((item) => item.modelId === `parallel-${mode}`);
      if (!model) throw new Error(`Missing ${mode} fixture model.`);
      return [
        mode,
        repository.insertSession({
          title: `Parallel ${mode}`,
          agentMode: mode,
          providerId: provider.id,
          modelId: model.id,
          agentProfileId: "mingshen",
          workspacePath: null,
          systemPrompt: "",
          reasoningLevel: null,
          permissionMode: "request_approval",
          executionMode: "host",
          patchOnly: false,
        }),
      ];
    }),
  ) as Record<(typeof MODES)[number], ReturnType<Repository["insertSession"]>>;
  const runtime = new RuntimeService(database, repository);
  const events: ChatStreamEvent[] = [];
  let queued: QueuedPromptService | undefined;
  const emit = (event: ChatStreamEvent) => {
    events.push(event);
    runtime.recordEvent(event);
    if (event.type === "run_started") queued?.runStarted(event.sessionId, event.runId, event.kind);
  };
  const approvals = new ApprovalBroker((state) => emit({ type: "approval_state", state }));
  const cancelApprovals = vi.spyOn(approvals, "cancelSession");
  const cancelQuestions = vi.fn();
  const chat = new ChatService({
    repository,
    runtimeService: runtime,
    providerService: { getActiveApiKey: () => "local-fixture-only" },
    agentProfileService: { syncWorkspace: vi.fn(async () => undefined) },
    customCommandService: { prepare: vi.fn(async () => null) },
    toolRegistry: {
      descriptors: () => [],
      hasRunningCommands: () => false,
      runCleanupState: () => "clear",
      commandSessions: () => [],
      cancelRun: async () => undefined,
      confirmRunStopped: vi.fn(),
      invalidateCache: vi.fn(),
    },
    approvalBroker: approvals,
    permissions: new PermissionStore(),
    questionBroker: { cancelSession: cancelQuestions, list: () => [] },
    mcpService: { list: () => [], toolDefinitions: async () => [] },
    onRunSettled: (input: Parameters<QueuedPromptService["runSettled"]>[0]) =>
      queued?.runSettled(input),
    onRunStopped: (sessionId: string) => queued?.pause(sessionId),
    emit,
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    availableTools: ReturnType<typeof vi.fn>;
    buildSystemPrompt: ReturnType<typeof vi.fn>;
    buildRuntimePromptContext: ReturnType<typeof vi.fn>;
    runPromises: Map<string, Promise<unknown>>;
    activeRuns: Map<string, AbortController>;
    activeSubagents: number;
  };
  internal.availableTools = vi.fn(async () => []);
  internal.buildSystemPrompt = vi.fn(async () => "Local parallelism fixture");
  internal.buildRuntimePromptContext = vi.fn(async () => "");
  chat.setModelRetrySettings({ maxRetries: 0 });
  queued = new QueuedPromptService(repository, {
    isSessionBusy: (sessionId) => chat.isSessionBusy(sessionId),
    send: (input) => chat.sendQueuedPrompt(input),
  });
  const queue = queued;
  return {
    chat,
    events,
    internal,
    repository,
    runtime,
    sessions,
    queue,
    cancelApprovals,
    cancelQuestions,
    async start(mode: (typeof MODES)[number], text = `${mode.toUpperCase()}_REQUEST`) {
      const { runId } = await chat.send({ sessionId: sessions[mode].id, text });
      const completion = internal.runPromises.get(runId);
      if (!completion) throw new Error("Missing real run completion.");
      return { runId, completion };
    },
    async close() {
      queue.dispose();
      for (const session of Object.values(sessions)) chat.stop(session.id);
      await Promise.allSettled([...internal.runPromises.values()]);
      database.close();
    },
  };
}

function routeResponses(responses: Record<AgentMode, ReturnType<typeof heldResponse>[]>) {
  const bodies: Record<AgentMode, string[]> = { code: [], work: [], chat: [] };
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(String(url)).toBe("https://parallel.fixture.invalid/v1/responses");
    const body = String(init.body);
    const model = JSON.parse(body).model as string;
    const mode = MODES.find((candidate) => model === `parallel-${candidate}`);
    if (!mode) throw new Error(`Unexpected fixture model: ${model}`);
    const response = responses[mode][bodies[mode].length];
    if (!response) throw new Error(`Unexpected extra ${mode} request`);
    bodies[mode].push(body);
    return response.respond(init.signal as AbortSignal);
  });
  vi.stubGlobal("fetch", fetch);
  return bodies;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ordinary Agent conversation parallelism", () => {
  it("starts Code, Work and Chat while peers keep streaming and stops only one session", async () => {
    const f = fixture();
    const streams = {
      code: heldResponse("CODE_STREAM"),
      work: heldResponse("WORK_STREAM"),
      chat: heldResponse("CHAT_STREAM"),
    };
    const bodies = routeResponses({
      code: [streams.code],
      work: [streams.work],
      chat: [streams.chat],
    });
    try {
      f.chat.setAgentRuntimeSettings({ maxConcurrentSubagents: 0 });
      const code = await f.start("code");
      const codeSignal = await streams.code.started;
      const work = await f.start("work");
      const workSignal = await streams.work.started;
      const chat = await f.start("chat");
      const chatSignal = await streams.chat.started;
      expect(new Set([code.runId, work.runId, chat.runId]).size).toBe(3);
      expect(f.internal.activeRuns.size).toBe(3);
      expect(f.internal.activeSubagents).toBe(0);
      for (const mode of MODES) {
        expect(f.chat.isSessionBusy(f.sessions[mode].id)).toBe(true);
        expect(f.repository.getSession(f.sessions[mode].id)?.agentMode).toBe(mode);
        expect(bodies[mode]).toHaveLength(1);
      }
      await new Promise((resolve) => setTimeout(resolve, 75));
      expect([codeSignal, workSignal, chatSignal].map((signal) => signal.aborted)).toEqual([
        false,
        false,
        false,
      ]);
      await expect(f.start("code", "DUPLICATE_CODE_SEND")).rejects.toThrow("该会话正在运行");
      expect(f.runtime.getRun(code.runId).status).toBe("running");
      f.chat.stop(f.sessions.work.id);
      await expect(work.completion).resolves.toBe("interrupted");
      expect(workSignal.aborted).toBe(true);
      expect(codeSignal.aborted).toBe(false);
      expect(chatSignal.aborted).toBe(false);
      expect(f.cancelApprovals).toHaveBeenCalledExactlyOnceWith(f.sessions.work.id);
      expect(f.cancelQuestions).toHaveBeenCalledExactlyOnceWith(f.sessions.work.id);
      expect(f.chat.isSessionBusy(f.sessions.work.id)).toBe(false);
      expect(f.chat.isSessionBusy(f.sessions.code.id)).toBe(true);
      expect(f.chat.isSessionBusy(f.sessions.chat.id)).toBe(true);
      streams.code.append("_AFTER_WORK_STOP");
      streams.chat.append("_AFTER_WORK_STOP");
      streams.code.complete();
      streams.chat.complete();
      await expect(code.completion).resolves.toBe("completed");
      await expect(chat.completion).resolves.toBe("completed");
      for (const [mode, run] of [
        ["code", code],
        ["work", work],
        ["chat", chat],
      ] as const) {
        expect(f.runtime.getRun(run.runId).status).toBe(
          mode === "work" ? "interrupted" : "completed",
        );
        expect(f.chat.isSessionBusy(f.sessions[mode].id)).toBe(false);
        const messages = f.repository.getMessages(f.sessions[mode].id);
        expect(messages.filter((message) => message.role === "user").map(textOf)).toEqual([
          `${mode.toUpperCase()}_REQUEST`,
        ]);
        expect(messages.filter((message) => message.role === "assistant").map(textOf)).toEqual([
          `${mode.toUpperCase()}_STREAM${mode === "work" ? "" : "_AFTER_WORK_STOP"}`,
        ]);
      }
    } finally {
      await f.close();
    }
  });

  it("isolates next-turn queues, steering and cancellation across the three modes", async () => {
    const f = fixture();
    const code = heldResponse("CODE_CURRENT");
    const work = heldResponse("WORK_CURRENT");
    const workNext = heldResponse("WORK_NEXT_ANSWER");
    const chat = heldResponse("CHAT_CURRENT");
    const chatSteered = heldResponse("CHAT_GUIDED_ANSWER");
    const bodies = routeResponses({
      code: [code],
      work: [work, workNext],
      chat: [chat, chatSteered],
    });
    try {
      const codeRun = await f.start("code");
      const codeSignal = await code.started;
      const workRun = await f.start("work");
      const workSignal = await work.started;
      const chatRun = await f.start("chat");
      const chatSignal = await chat.started;
      const codeItem = f.queue.add({ sessionId: f.sessions.code.id, text: "CODE_QUEUED_ONLY" });
      f.queue.add({ sessionId: f.sessions.work.id, text: "WORK_QUEUED_ONLY" });
      const guidance = f.chat.steerRun({
        sessionId: f.sessions.chat.id,
        runId: chatRun.runId,
        requestId: "chat-guidance",
        text: "CHAT_GUIDANCE_ONLY",
      });
      expect(f.chat.getRunSteering(f.sessions.chat.id)?.messages).toEqual([
        expect.objectContaining({ id: guidance.messageId, status: "pending" }),
      ]);
      expect(() =>
        f.chat.steerRun({
          sessionId: f.sessions.code.id,
          runId: chatRun.runId,
          requestId: "wrong-session",
          text: "MUST_NOT_CROSS_SESSION",
        }),
      ).toThrow();
      f.chat.stop(f.sessions.code.id);
      await expect(codeRun.completion).resolves.toBe("interrupted");
      expect(codeSignal.aborted).toBe(true);
      expect(workSignal.aborted).toBe(false);
      expect(chatSignal.aborted).toBe(false);
      expect(f.queue.list(f.sessions.code.id)).toEqual([
        expect.objectContaining({ id: codeItem.id, automaticPauseReason: "stopped" }),
      ]);
      work.complete();
      await expect(workRun.completion).resolves.toBe("completed");
      const nextWorkSignal = await workNext.started;
      chat.complete();
      const guidedChatSignal = await chatSteered.started;
      expect(nextWorkSignal.aborted).toBe(false);
      expect(guidedChatSignal.aborted).toBe(false);
      await vi.waitFor(() => expect(f.queue.list(f.sessions.work.id)).toEqual([]));
      expect(bodies.code).toHaveLength(1);
      expect(bodies.work).toHaveLength(2);
      expect(bodies.chat).toHaveLength(2);
      expect(bodies.work[1]).toContain("WORK_QUEUED_ONLY");
      expect(bodies.work[1]).not.toContain("CODE_QUEUED_ONLY");
      expect(bodies.work[1]).not.toContain("CHAT_GUIDANCE_ONLY");
      expect(bodies.chat[1]).toContain("CHAT_GUIDANCE_ONLY");
      expect(bodies.chat[1]).not.toContain("WORK_QUEUED_ONLY");
      expect(bodies.chat[1]).not.toContain("MUST_NOT_CROSS_SESSION");
      workNext.complete();
      chatSteered.complete();
      await expect(chatRun.completion).resolves.toBe("completed");
      await vi.waitFor(() => {
        for (const mode of MODES) expect(f.chat.isSessionBusy(f.sessions[mode].id)).toBe(false);
      });
      expect(f.queue.list(f.sessions.code.id)).toHaveLength(1);
      expect(f.chat.getRunSteering(f.sessions.chat.id)).toBeNull();
      expect(f.chat.getSteeringForRun(f.sessions.chat.id, chatRun.runId)?.messages).toEqual([
        expect.objectContaining({ id: guidance.messageId, status: "delivered" }),
      ]);
      expect(f.internal.activeSubagents).toBe(0);
    } finally {
      await f.close();
    }
  });
});
