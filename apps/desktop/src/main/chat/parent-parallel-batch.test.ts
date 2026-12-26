import { describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, SessionView } from "../../shared/domain";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { ChatService } from "./chat-service";
import { DelegatedTaskRegistry } from "./delegated-task-service";

const modelStream = vi.hoisted(() => vi.fn());
vi.mock("../providers/model-stream", async (original) => ({
  ...(await original<typeof import("../providers/model-stream")>()),
  streamModelTurn: modelStream,
  streamModelAttempt: modelStream,
}));

interface ChildResult {
  output: string;
  isError: boolean;
}

interface ParentControls {
  delegatedTasks: Map<string, DelegatedTaskRegistry<ChildResult>>;
  availableTools: ReturnType<typeof vi.fn>;
  buildSystemPrompt: ReturnType<typeof vi.fn>;
  buildRuntimePromptContext: ReturnType<typeof vi.fn>;
  hasPendingCommandWork: ReturnType<typeof vi.fn>;
  executeToolCall: ReturnType<typeof vi.fn>;
  executeRun(input: object): Promise<void>;
  waitSubagents(
    runId: string,
    args: object,
    session: SessionView,
    signal: AbortSignal,
  ): Promise<{ output: string; isError: boolean }>;
}

describe("parent and child work in the same model batch", () => {
  it.each([
    { suppliedTimeout: undefined, expectedTimeout: 0 },
    { suppliedTimeout: 1, expectedTimeout: 1 },
  ])(
    "continues a later read after a wait (requested timeout $suppliedTimeout)",
    async ({ suppliedTimeout, expectedTimeout }) => {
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
        title: "Parallel fixture",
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
        parts: [{ type: "text", text: "Check these independent facts." }],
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
      const internal = chat as unknown as ParentControls;
      internal.availableTools = vi.fn(async () => []);
      internal.buildSystemPrompt = vi.fn(async () => "Fixture");
      internal.buildRuntimePromptContext = vi.fn(async () => "");
      internal.hasPendingCommandWork = vi.fn(() => false);
      const tasks = new DelegatedTaskRegistry<ChildResult>();
      let resolveChild!: (result: ChildResult) => void;
      const child = new Promise<ChildResult>((resolve) => {
        resolveChild = resolve;
      });
      tasks.add({ id: "child", label: "child", startedAt: "now", promise: child });
      tasks.markRunning("child");
      internal.delegatedTasks.set("run", tasks);
      const calls: Array<{ name: string; args: Record<string, unknown>; childRunning: boolean }> =
        [];
      internal.executeToolCall = vi.fn(
        async (input: {
          session: SessionView;
          runId: string;
          signal: AbortSignal;
          toolCall: { name: string; arguments: string };
        }) => {
          const args = JSON.parse(input.toolCall.arguments) as Record<string, unknown>;
          calls.push({
            name: input.toolCall.name,
            args,
            childRunning: tasks.get("child")?.status === "running",
          });
          if (input.toolCall.name === "wait_subagents")
            return await internal.waitSubagents(input.runId, args, input.session, input.signal);
          resolveChild({ output: "child finished", isError: false });
          return { output: "independent read finished", isError: false };
        },
      );
      let round = 0;
      modelStream.mockImplementation(async function* () {
        round++;
        if (round === 1) {
          yield { type: "tool_call_started", index: 0, name: "wait_subagents", callId: "wait" };
          yield {
            type: "tool_call_arguments_delta",
            index: 0,
            delta: JSON.stringify(
              suppliedTimeout === undefined ? {} : { timeout_ms: suppliedTimeout },
            ),
          };
          yield { type: "tool_call_started", index: 1, name: "read_file", callId: "read" };
          yield { type: "tool_call_arguments_delta", index: 1, delta: '{"path":"evidence"}' };
        } else yield { type: "text_delta", text: "Finished." };
      });

      try {
        await internal.executeRun({
          session,
          provider,
          model,
          runId: "run",
          signal: new AbortController().signal,
          generateTitle: false,
        });
        expect(calls).toEqual([
          { name: "wait_subagents", args: { timeout_ms: expectedTimeout }, childRunning: true },
          { name: "read_file", args: { path: "evidence" }, childRunning: true },
        ]);
        const parts = repository.getMessages(session.id).flatMap((message) => message.parts);
        const results = parts.filter((part) => part.type === "tool_result");
        expect(results.findIndex((part) => part.callId === "wait")).toBeLessThan(
          results.findIndex((part) => part.callId === "read"),
        );
        expect(results.find((part) => part.callId === "wait")?.output).toContain(
          'PENDING_SUBAGENTS: ["child"]',
        );
        expect(results.find((part) => part.callId === "read")?.output).toBe(
          "independent read finished",
        );
        expect(results.some((part) => part.output.includes("child finished"))).toBe(true);
        expect(events.some((event) => event.type === "run_failed")).toBe(false);
        expect(events.some((event) => event.type === "run_completed")).toBe(true);
      } finally {
        database.close();
        modelStream.mockReset();
      }
    },
    15_000,
  );
});
