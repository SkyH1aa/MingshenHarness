import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent } from "../../shared/domain";
import { AgentProfileService } from "../agents/agent-profile-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { ChatService } from "./chat-service";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("previous plan with a text-only model", () => {
  it.each([
    ["code", false],
    ["code", true],
    ["work", false],
    ["work", true],
  ] as const)(
    "completes a %s answer and preserves the previous paused=%s plan",
    async (mode, paused) => {
      const db = openDatabase(":memory:");
      const repository = new Repository(db);
      new AgentProfileService(repository);
      const provider = repository.insertProvider({
        name: "Local fixture",
        baseUrl: "https://fixture.invalid/v1",
        protocol: "openai_responses",
        authMode: "bearer",
        customHeaderName: null,
      });
      repository.insertModel({
        providerId: provider.id,
        modelId: "text-only-fixture",
        displayName: "Text-only fixture",
        contextWindow: 128000,
        maxOutputTokens: 1024,
        inputModalities: ["text"],
        outputModalities: ["text"],
        toolCalls: false,
        parallelToolCalls: false,
        reasoningLevels: [],
        anthropicNoneBehavior: "disabled",
      });
      const model = repository.getProvider(provider.id)?.models[0];
      if (!model) throw new Error("Fixture model missing");
      const session = repository.insertSession({
        title: "Previous plan fixture",
        agentMode: mode,
        providerId: provider.id,
        modelId: model.id,
        agentProfileId: "primary",
        workspacePath: process.cwd(),
        systemPrompt: "",
        reasoningLevel: null,
        permissionMode: "request_approval",
        executionMode: "host",
        patchOnly: false,
      });
      const events: ChatStreamEvent[] = [];
      const chat = new ChatService({
        repository,
        agentProfileService: { syncWorkspace: async () => undefined },
        providerService: { getActiveApiKey: () => "fixture" },
        toolRegistry: {
          hasRunningCommands: () => false,
          commandSessions: () => [],
          cancelRun: async () => undefined,
        },
        approvalBroker: { cancelSession: vi.fn() },
        questionBroker: { cancelSession: vi.fn() },
        mcpService: { list: () => [] },
        emit: (event: ChatStreamEvent) => events.push(event),
      } as unknown as ConstructorParameters<typeof ChatService>[0]);
      const internal = chat as unknown as {
        availableTools: ReturnType<typeof vi.fn>;
        buildSystemPrompt: ReturnType<typeof vi.fn>;
        buildRuntimePromptContext: ReturnType<typeof vi.fn>;
        runPromises: Map<string, Promise<unknown>>;
      };
      internal.availableTools = vi.fn(async () => []);
      internal.buildSystemPrompt = vi.fn(async () => "Local fixture");
      internal.buildRuntimePromptContext = vi.fn(async () => "");
      chat.setModelRetrySettings({ maxRetries: 0 });
      const oldPlan = chat.workbench.update({
        sessionId: session.id,
        revision: 0,
        paused,
        steps: [
          {
            id: "previous-step",
            content: "Previous work remains pending",
            status: "in_progress",
            priority: "medium",
            updatedAt: "",
          },
        ],
      });
      const response = [
        { type: "response.output_text.delta", delta: "A normal text answer." },
        { type: "response.completed", response: { status: "completed", output: [] } },
      ]
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join("");
      const fetch = vi.fn(async () => new Response(response));
      vi.stubGlobal("fetch", fetch);
      let completion: Promise<unknown> | undefined;
      try {
        const { runId } = await chat.send({ sessionId: session.id, text: "Answer this question" });
        completion = internal.runPromises.get(runId);
        if (!completion) throw new Error("Run completion missing");
        await completion;
        expect(fetch).toHaveBeenCalled();
        expect(events).toContainEqual(expect.objectContaining({ type: "run_completed", runId }));
        expect(events.some((event) => event.type === "run_failed")).toBe(false);
        expect(repository.getMessages(session.id)).toContainEqual(
          expect.objectContaining({
            role: "assistant",
            parts: expect.arrayContaining([
              expect.objectContaining({ type: "text", text: "A normal text answer." }),
            ]),
          }),
        );
        const plan = chat.workbench.state(session.id).plan;
        expect(plan).toMatchObject({ paused, reviewRequired: true });
        expect(plan.steps.map(({ updatedAt: _updatedAt, ...step }) => step)).toEqual(
          oldPlan.steps.map(({ updatedAt: _updatedAt, ...step }) => step),
        );
      } finally {
        chat.stop(session.id);
        if (completion) await Promise.allSettled([completion]);
        db.close();
      }
    },
  );
});
