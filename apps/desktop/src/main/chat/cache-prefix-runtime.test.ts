import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ApprovalDecision,
  ApprovalRequest,
  ChatStreamEvent,
  ModelConfig,
  ProviderProtocol,
  SessionView,
} from "../../shared/domain";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { QuestionBroker } from "../permissions/question-broker";
import {
  type ModelWireContextLedger,
  type ModelWireContextScope,
  modelCredentialCacheId,
  modelWireContextScopeKey,
} from "../providers/model-stream";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import type { ToolExecutionContext, ToolExecutionResult } from "../tools/tool-registry";
import { ChatService } from "./chat-service";
import { DelegatedTaskRegistry } from "./delegated-task-service";

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

type WireBody = Record<string, unknown>;
type Call = { id: string; name: string; arguments: Record<string, unknown> };

function bodyAt(bodies: WireBody[], index: number): WireBody {
  const body = bodies[index];
  if (!body) throw new Error(`Missing request ${index}`);
  return body;
}

function reply(protocol: ProviderProtocol, calls: Call[] = [], text = ""): Response {
  const events =
    protocol === "openai_responses"
      ? [
          ...(text ? [{ type: "response.output_text.delta", delta: text }] : []),
          {
            type: "response.completed",
            response: {
              output: calls.map((call) => ({
                type: "function_call",
                call_id: call.id,
                name: call.name,
                arguments: JSON.stringify(call.arguments),
              })),
            },
          },
        ]
      : protocol === "anthropic_messages"
        ? [
            ...calls.map((call, index) => ({
              type: "content_block_start",
              index,
              content_block: {
                type: "tool_use",
                id: call.id,
                name: call.name,
                input: call.arguments,
              },
            })),
            ...(text ? [{ type: "content_block_delta", delta: { type: "text_delta", text } }] : []),
            { type: "message_stop" },
          ]
        : [
            {
              choices: [
                {
                  delta: {
                    ...(text ? { content: text } : {}),
                    ...(calls.length
                      ? {
                          tool_calls: calls.map((call, index) => ({
                            index,
                            id: call.id,
                            type: "function",
                            function: {
                              name: call.name,
                              arguments: JSON.stringify(call.arguments),
                            },
                          })),
                        }
                      : {}),
                  },
                  finish_reason: calls.length ? "tool_calls" : "stop",
                },
              ],
            },
            "[DONE]",
          ];
  return new Response(
    events
      .map((event) => `data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`)
      .join(""),
  );
}

function system(body: WireBody, protocol: ProviderProtocol): unknown {
  if (protocol === "openai_responses") return body.instructions;
  if (protocol === "anthropic_messages") return body.system;
  return (body.messages as Array<{ content: unknown }>)[0]?.content;
}

function history(body: WireBody, protocol: ProviderProtocol): Array<Record<string, unknown>> {
  if (protocol === "openai_responses") return body.input as Array<Record<string, unknown>>;
  const messages = body.messages as Array<{
    role: string;
    content: Array<Record<string, unknown>>;
  }>;
  // Anthropic merges adjacent user messages; compare chronological blocks within them.
  if (protocol === "anthropic_messages")
    return messages.flatMap((message) =>
      message.content.map((block) => ({ role: message.role, ...block })),
    );
  return messages.slice(1);
}

function hostSections(body: WireBody, protocol: ProviderProtocol, section: string): string[] {
  return history(body, protocol)
    .map((item) => String(item.content ?? item.text ?? ""))
    .filter((text) => text.startsWith(`[HOST_CONTEXT ${section}]`));
}

function assertPairs(body: WireBody, protocol: ProviderProtocol): void {
  const pending = new Set<string>();
  for (const part of history(body, protocol)) {
    const calls =
      protocol === "openai_responses"
        ? part.type === "function_call"
          ? [String(part.call_id)]
          : []
        : protocol === "anthropic_messages"
          ? part.type === "tool_use"
            ? [String(part.id)]
            : []
          : ((part.tool_calls as Array<{ id: string }> | undefined) ?? []).map((call) => call.id);
    for (const call of calls) {
      expect(pending.has(call)).toBe(false);
      pending.add(call);
    }
    const result =
      part.type === "function_call_output"
        ? String(part.call_id)
        : part.type === "tool_result"
          ? String(part.tool_use_id)
          : part.role === "tool"
            ? String(part.tool_call_id)
            : null;
    if (result) {
      expect(pending.has(result)).toBe(true);
      pending.delete(result);
    } else if (part.role === "user" || part.role === "assistant" || part.type === "message") {
      if (!calls.length) expect(pending.size).toBe(0);
    }
  }
  expect(pending.size).toBe(0);
}

function fixture(protocol: ProviderProtocol) {
  const db = openDatabase(":memory:");
  cleanups.push(() => db.close());
  const repository = new Repository(db);
  repository.setSetting("models.retry", { maxRetries: 0 });
  const provider = repository.insertProvider({
    name: "Cache prefix fixture",
    baseUrl: "https://fixture.invalid/v1",
    protocol,
    authMode: "bearer",
    customHeaderName: null,
  });
  repository.insertModel({
    providerId: provider.id,
    modelId: "fixture",
    displayName: "Fixture",
    contextWindow: 1000000,
    maxOutputTokens: 1024,
    inputModalities: ["text"],
    outputModalities: ["text"],
    toolCalls: true,
    parallelToolCalls: true,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  });
  const model = repository.getProvider(provider.id)?.models[0];
  if (!model) throw new Error("Fixture model missing");
  repository.saveAgentProfile({
    id: "fixture-main",
    name: "Main",
    description: "Main fixture",
    role: "primary",
    instructions: "Preserve the user's constraints.",
    readOnly: false,
    enabled: true,
    modelId: null,
  });
  for (const id of ["worker-z", "worker-a"])
    repository.saveAgentProfile({
      id,
      name: id,
      description: id,
      role: "subagent",
      instructions: "",
      readOnly: true,
      enabled: true,
      modelId: null,
    });
  const session = repository.insertSession({
    title: "Cache prefix fixture",
    providerId: provider.id,
    modelId: model.id,
    agentProfileId: "fixture-main",
    workspacePath: null,
    systemPrompt: "Keep all original deliverables.",
    reasoningLevel: null,
    permissionMode: "full_access",
    executionMode: "host",
    patchOnly: false,
  });
  const state = { reverseDiscovery: false };
  const names = (values: string[]) => (state.reverseDiscovery ? [...values].reverse() : values);
  const descriptors = () =>
    names([
      "read_file",
      "list_files",
      "write_file",
      "exec_command",
      "run_command",
      "write_stdin",
      "spawn_subagent",
      "wait_subagents",
    ]).map((name) => ({
      name,
      description: `Fixture ${name}`,
      parameters: state.reverseDiscovery
        ? {
            required: ["path"],
            properties: { path: { description: "Path", type: "string" } },
            type: "object",
          }
        : {
            type: "object",
            properties: { path: { type: "string", description: "Path" } },
            required: ["path"],
          },
    }));
  const broker = new ApprovalBroker();
  const events: ChatStreamEvent[] = [];
  const onApproval = { current: (_request: ApprovalRequest): void => undefined };
  const registry = { descriptors, execute: vi.fn() };
  const providerService = {
    getActiveApiKey: vi.fn(
      (_providerId: string, _options?: { onKeyResolved?: (keyId: string) => void }) =>
        "local-fixture",
    ),
  };
  const chat = new ChatService({
    appVersion: "1.2.9",
    promptDirectory: `${process.cwd()}/resources/prompts`,
    repository,
    toolRegistry: registry,
    permissions: new PermissionStore(),
    approvalBroker: broker,
    questionBroker: new QuestionBroker(),
    providerService,
    extensionService: {
      buildSessionContext: async () => ({
        skills: names(["skill-z", "skill-a"]),
        mcpServers: names(["server-z", "server-a"]),
        text: "Stable selected extension instructions.",
      }),
    },
    agentProfileService: {
      syncWorkspace: async () => undefined,
    },
    projectInstructionService: { discover: async () => [] },
    mcpService: {
      list: () => [],
      enabledServerNames: () => names(["server-a", "server-z"]),
      toolDefinitions: async () => [],
    },
    customToolService: { has: async () => false, list: async () => [] },
    dockerService: { getImage: () => null },
    emit: (event: ChatStreamEvent) => {
      events.push(event);
      if (event.type === "approval_required") onApproval.current(event.approval);
    },
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    executeRun(input: object): Promise<void>;
    buildRuntimePromptContext(
      session: SessionView,
      model: ModelConfig,
      runId: string,
      tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }>,
    ): Promise<string>;
    modelWireContextLedger(scope: ModelWireContextScope): ModelWireContextLedger;
    modelWireContexts: Map<string, { scopeKey: string; ledger: ModelWireContextLedger }>;
    runPromises: Map<string, Promise<unknown>>;
    executeToolCall(input: {
      session: SessionView;
      runId: string;
      signal: AbortSignal;
      toolCall: { index: number; name: string; callId: string; arguments: string };
    }): Promise<ToolExecutionResult>;
    runPluginHooks(): Promise<void>;
    runVerification(): Promise<string>;
    runPostEditChecks(): Promise<string>;
  };
  internal.runPluginHooks = async () => undefined;
  internal.runVerification = async () => "";
  internal.runPostEditChecks = async () => "";
  const append = (text: string) =>
    repository.appendMessage({
      sessionId: session.id,
      role: "user",
      parts: [{ type: "text", text }],
    });
  return {
    repository,
    session,
    chat,
    internal,
    events,
    state,
    registry,
    broker,
    onApproval,
    append,
    provider,
    model,
    providerService,
    wireScope: (overrides: Partial<ModelWireContextScope> = {}): ModelWireContextScope => ({
      sessionId: session.id,
      providerId: provider.id,
      baseUrl: provider.baseUrl,
      protocol: provider.protocol,
      apiKeyId: provider.activeKeyId ?? "active",
      modelConfigId: model.id,
      modelId: model.modelId,
      cacheScope: "agent",
      promptCaching: provider.promptCaching,
      ...overrides,
    }),
    run: (providerOverride = provider) =>
      internal.executeRun({
        session: repository.getSession(session.id),
        provider: providerOverride,
        model,
        runId: randomUUID(),
        signal: new AbortController().signal,
        generateTitle: false,
      }),
  };
}

describe("ChatService cache-prefix integration", () => {
  it("keeps ChatAgent runtime context limited to its existing request surface", async () => {
    const f = fixture("openai_responses");
    const chatSession = {
      ...f.session,
      agentMode: "chat",
      chatNetworkEnabled: false,
    } as SessionView;

    const context = await f.internal.buildRuntimePromptContext(
      chatSession,
      f.model,
      randomUUID(),
      [],
    );

    expect(context).toContain("ChatAgent request state");
    expect(context).toContain("Internet access is disabled");
    expect(context).toContain("Available network tools: (none)");
    expect(context).not.toContain("Stable selected extension instructions.");
    expect(context).not.toContain("Project instructions");
  });

  it("runs independent read calls together and waits before writes and following reads", async () => {
    const f = fixture("openai_responses");
    f.append("Inspect both files, make the edit and check it.");
    const order: string[] = [];
    let activeReads = 0;
    let peakReads = 0;
    f.registry.execute.mockImplementation(async (name: string, args: { path: string }) => {
      order.push(`start:${args.path}`);
      if (name === "write_file") {
        expect(activeReads).toBe(0);
        expect(order).toContain("end:first");
        expect(order).toContain("end:second");
      } else {
        if (args.path === "after") expect(order).toContain("end:edit");
        activeReads++;
        peakReads = Math.max(peakReads, activeReads);
        await new Promise((done) => setTimeout(done, 15));
        activeReads--;
      }
      order.push(`end:${args.path}`);
      return { output: "Observed.", isError: false };
    });
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        reply("openai_responses", [
          { id: "r1", name: "read_file", arguments: { path: "first" } },
          { id: "r2", name: "read_file", arguments: { path: "second" } },
          { id: "w", name: "write_file", arguments: { path: "edit", content: "change" } },
          { id: "r3", name: "read_file", arguments: { path: "after" } },
        ]),
      )
      .mockResolvedValueOnce(reply("openai_responses", [], "Verified."));
    vi.stubGlobal("fetch", fetcher);
    await f.run();
    expect(peakReads).toBe(2);
    expect(f.events.some((event) => event.type === "run_completed")).toBe(true);
    expect(f.events.filter((event) => event.type === "run_failed")).toEqual([]);
  });

  it("continues after a native commentary message and persists its original phase and encrypted state", async () => {
    const f = fixture("openai_responses");
    f.append("Finish the task, including actual work.");
    const bodies: WireBody[] = [];
    const items = [
      { id: "reason-1", type: "reasoning", encrypted_content: "opaque-fixture", summary: [] },
      {
        id: "message-1",
        type: "message",
        role: "assistant",
        phase: "commentary",
        content: [{ type: "output_text", text: "I am checking the result.", annotations: [] }],
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        return bodies.length === 1
          ? new Response(
              `data: ${JSON.stringify({ type: "response.completed", response: { status: "completed", output: items } })}\n\n`,
            )
          : reply("openai_responses", [], "Actual final answer.");
      }),
    );
    await f.run();
    expect(bodies).toHaveLength(2);
    expect(JSON.stringify(bodies[1])).toContain("MODEL_CONTINUATION_REQUIRED");
    expect(bodies[1]?.input).toEqual(expect.arrayContaining(items));
    const state = f.repository
      .getMessages(f.session.id)
      .flatMap((message) => message.parts)
      .find((part) => part.type === "responses_state");
    expect(state).toMatchObject({ items, modelId: "fixture" });
    expect(f.events.filter((event) => event.type === "run_completed")).toHaveLength(1);
    expect(f.events.filter((event) => event.type === "run_failed")).toEqual([]);
  });

  it("collects a persistent command's final output before completing and only confirms after exit", async () => {
    const f = fixture("openai_responses");
    f.append("Run the check and report its actual exit.");
    let running = false;
    const registry = Object.assign(f.registry, {
      commandSessions: () => [
        {
          id: "process-1",
          sessionId: f.session.id,
          command: "node check.js",
          cwd: process.cwd(),
          running,
        },
      ],
      hasRunningCommands: () => running,
      cancelRun: vi.fn(async () => {
        expect(running).toBe(false);
      }),
    });
    registry.execute.mockImplementation(async (name: string) => {
      if (name === "exec_command") {
        running = true;
        expect(f.repository.getSetting(`workbench.ledger.${f.session.id}`)).toEqual([]);
        return {
          output: "Started.",
          isError: false,
          commandSession: { id: "process-1", running: true },
        };
      }
      expect(name).toBe("write_stdin");
      expect(f.repository.getSetting(`workbench.ledger.${f.session.id}`)).toEqual([]);
      running = false;
      return {
        output: "CHECK_PASSED\nExit code: 0",
        isError: false,
        commandSession: { id: "process-1", running: false },
      };
    });
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        reply("openai_responses", [
          { id: "exec", name: "exec_command", arguments: { command: "node check.js" } },
        ]),
      )
      .mockResolvedValueOnce(reply("openai_responses", [], "Wait for the check."))
      .mockResolvedValueOnce(reply("openai_responses", [], "Check passed with exit 0."));
    vi.stubGlobal("fetch", fetcher);
    await f.run();
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(f.repository.getMessages(f.session.id))).toContain("CHECK_PASSED");
    const ledger = f.repository.getSetting(`workbench.ledger.${f.session.id}`) as Array<{
      callId: string;
      fingerprint: string;
    }>;
    expect(ledger).toHaveLength(1);
    expect(ledger).toEqual([
      expect.objectContaining({
        callId: "exec",
        fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    ]);
    expect(registry.cancelRun).toHaveBeenCalled();
    expect(f.events.filter((event) => event.type === "run_failed")).toEqual([]);
    expect(f.events.some((event) => event.type === "run_completed")).toBe(true);
  });

  it("keeps a failed persistent-command poll uncertain without writing a final ledger entry", async () => {
    const f = fixture("openai_responses");
    f.append("Run the failing check and report its actual state.");
    let running = false;
    Object.assign(f.registry, {
      commandSessions: () => [
        {
          id: "process-failed",
          sessionId: f.session.id,
          command: "node check.js",
          cwd: process.cwd(),
          running,
        },
      ],
      hasRunningCommands: () => running,
      cancelRun: vi.fn(async () => undefined),
    });
    f.registry.execute.mockImplementation(async (name: string) => {
      if (name === "exec_command") {
        running = true;
        return {
          output: "Started.",
          isError: false,
          commandSession: { id: "process-failed", running: true },
        };
      }
      expect(name).toBe("write_stdin");
      running = false;
      return {
        output: "CHECK_FAILED: the command exited before producing a verified result.",
        isError: true,
        commandSession: { id: "process-failed", running: false },
      };
    });
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        reply("openai_responses", [
          { id: "exec", name: "exec_command", arguments: { command: "node check.js" } },
        ]),
      )
      .mockImplementation(async () => reply("openai_responses", [], "Wait for the check."));
    vi.stubGlobal("fetch", fetcher);
    await f.run();

    const failedTool = f.repository
      .getMessages(f.session.id)
      .flatMap((message) => message.parts)
      .filter((part) => part.type === "tool_result" && part.output.includes("CHECK_FAILED"))
      .at(-1);
    expect(failedTool).toMatchObject({
      isError: true,
      outcome: {
        status: "failed",
        effect: "uncertain",
      },
    });
    expect(f.repository.getSetting(`workbench.ledger.${f.session.id}`)).toEqual([]);
    expect(f.repository.getSetting(`workbench.recovery.${f.session.id}`)).toMatchObject({
      uncertain: expect.any(Array),
    });
    expect(f.events.some((event) => event.type === "run_failed")).toBe(true);
  });

  it("reads a closed command's remaining output before allowing a final answer", async () => {
    const f = fixture("openai_responses");
    f.append("Report every page of the command result.");
    let unread = 0;
    Object.assign(f.registry, {
      commandSessions: () => [
        {
          id: "closed-process",
          sessionId: f.session.id,
          command: "node check.js",
          cwd: process.cwd(),
          running: false,
          unreadOutputChars: unread,
        },
      ],
      hasRunningCommands: () => false,
      cancelRun: async () => {
        expect(unread).toBe(0);
      },
    });
    f.registry.execute.mockImplementation(async (name: string) => {
      if (name === "exec_command") {
        unread = 20;
        return {
          output: "FIRST_PAGE",
          isError: false,
          commandSession: { id: "closed-process", running: false, unreadOutputChars: unread },
        };
      }
      expect(name).toBe("write_stdin");
      unread = 0;
      return {
        output: "LAST_PAGE_EVIDENCE",
        isError: false,
        commandSession: { id: "closed-process", running: false, unreadOutputChars: 0 },
      };
    });
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        reply("openai_responses", [
          { id: "exec", name: "exec_command", arguments: { command: "node check.js" } },
        ]),
      )
      .mockResolvedValueOnce(reply("openai_responses", [], "Preparing the result."))
      .mockImplementationOnce(async (_url: unknown, init: RequestInit) => {
        expect(String(init.body)).toContain("LAST_PAGE_EVIDENCE");
        return reply("openai_responses", [], "All output checked.");
      });
    vi.stubGlobal("fetch", fetcher);
    await f.run();
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(f.events.filter((event) => event.type === "run_failed")).toEqual([]);
    expect(f.events.some((event) => event.type === "run_completed")).toBe(true);
  });

  it("defers stdin approval to the registry in request approval and skips the profile ask in full access", async () => {
    const f = fixture("openai_responses");
    const profile = f.repository.getAgentProfile(f.session.agentProfileId);
    if (!profile) throw new Error("Fixture profile missing.");
    f.repository.saveAgentProfile({ ...profile, permissions: { bash: "ask" } });
    const descriptors = f.registry.descriptors;
    f.registry.descriptors = () => [
      ...descriptors(),
      {
        name: "write_stdin",
        description: "Fixture stdin",
        parameters: {
          type: "object",
          properties: { path: { type: "string", description: "Unused fixture field" } },
          required: ["path"],
        },
      },
    ];
    Object.assign(f.registry, {
      commandSessions: () => [
        { id: "process", sessionId: f.session.id, command: "node interactive.js" },
      ],
    });
    const executions: Array<{ permissionMode: string; forceApproval: boolean | undefined }> = [];
    f.registry.execute.mockImplementation(
      async (_name: string, args: Record<string, unknown>, context: ToolExecutionContext) => {
        executions.push({
          permissionMode: context.session.permissionMode,
          forceApproval: context.forceApproval,
        });
        if (
          (args.chars || args.close_stdin) &&
          (context.session.permissionMode === "request_approval" || context.forceApproval)
        )
          await context.requestApproval(
            {
              id: randomUUID(),
              sessionId: f.session.id,
              runId: context.runId,
              toolCallId: context.toolCallId,
              toolName: "write_stdin",
              summary: "Fixture stdin",
              detail: "Fixture input",
              pathScope: null,
              commandPrefix: null,
              risk: "normal",
              manualOnly: Boolean(context.forceApproval),
              createdAt: new Date().toISOString(),
            },
            context.signal,
          );
        return { output: "Polled.", isError: false };
      },
    );
    const approved: ApprovalRequest[] = [];
    f.onApproval.current = (request) => {
      approved.push(request);
      f.broker.decide({ approvalId: request.id, decision: "allow_once" });
    };
    const execute = async (args: Record<string, unknown>, runId: string) => {
      const result = await f.internal.executeToolCall({
        session: f.session,
        runId,
        signal: new AbortController().signal,
        toolCall: {
          index: 0,
          callId: randomUUID(),
          name: "write_stdin",
          arguments: JSON.stringify(args),
        },
      });
      expect(result.isError, `${runId}: ${result.output}`).toBe(false);
    };

    f.repository.updateSession(f.session.id, { permissionMode: "request_approval" });
    await execute({ session_id: "process" }, "stdin-poll");
    await execute({ session_id: "process", terminate: true }, "stdin-terminate");
    await execute({ session_id: "process", chars: "yes\n" }, "stdin-request-approval");
    expect(approved).toHaveLength(1);
    expect(approved[0]).toMatchObject({
      toolName: "write_stdin",
      manualOnly: true,
      commandPrefix: null,
    });
    expect(executions[2]).toEqual({
      permissionMode: "request_approval",
      forceApproval: true,
    });

    f.repository.updateSession(f.session.id, { permissionMode: "full_access" });
    await execute({ session_id: "process", close_stdin: true }, "stdin-full-access");
    expect(approved).toHaveLength(1);
    expect(executions[3]).toMatchObject({ permissionMode: "full_access" });
    expect(executions[3]?.forceApproval).not.toBe(true);
    expect(
      f.events.filter(
        (event) => event.type === "approval_required" && event.approval.toolName === "write_stdin",
      ),
    ).toHaveLength(1);
  });

  it("releases a command already waiting on an Agent profile ask when full access is enabled", async () => {
    const f = fixture("openai_responses");
    const profile = f.repository.getAgentProfile(f.session.agentProfileId);
    if (!profile) throw new Error("Fixture profile missing.");
    f.repository.saveAgentProfile({ ...profile, permissions: { bash: "ask" } });
    f.repository.updateSession(f.session.id, { permissionMode: "request_approval" });
    const descriptors = f.registry.descriptors;
    f.registry.descriptors = () => [
      ...descriptors(),
      {
        name: "run_command",
        description: "Fixture command",
        parameters: {
          type: "object",
          properties: { path: { type: "string", description: "Unused fixture field" } },
          required: ["path"],
        },
      },
    ];
    const requests: ApprovalRequest[] = [];
    f.onApproval.current = (request) => {
      requests.push(request);
      f.chat.setSessionPermission(f.session.id, "full_access");
    };
    f.registry.execute.mockImplementation(
      async (_name: string, _args: Record<string, unknown>, context: ToolExecutionContext) => {
        if (context.session.permissionMode === "request_approval" || context.forceApproval) {
          const decision = await context.requestApproval(
            {
              id: randomUUID(),
              sessionId: f.session.id,
              runId: context.runId,
              toolCallId: context.toolCallId,
              toolName: "run_command",
              summary: "Fixture command",
              detail: "node check.js",
              pathScope: null,
              commandPrefix: "node check.js",
              risk: "elevated",
              manualOnly: true,
              approvalSource: "agent_profile",
              createdAt: new Date().toISOString(),
            },
            context.signal,
          );
          expect(decision.decision).toBe("allow_once");
        }
        return { output: "Command completed.", isError: false };
      },
    );

    const result = await f.internal.executeToolCall({
      session: f.session,
      runId: "pending-profile-approval",
      signal: new AbortController().signal,
      toolCall: {
        index: 0,
        callId: randomUUID(),
        name: "run_command",
        arguments: JSON.stringify({ command: "node check.js" }),
      },
    });
    expect(result.isError).toBe(false);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      toolName: "run_command",
      manualOnly: true,
      approvalSource: "agent_profile",
    });
    expect(f.broker.state().requests).toEqual([]);
    expect(f.repository.getSession(f.session.id)?.permissionMode).toBe("full_access");
  });

  it("does not ask a primary or child Agent whose command permission is ask under full access", async () => {
    const f = fixture("openai_responses");
    const profile = f.repository.getAgentProfile(f.session.agentProfileId);
    if (!profile) throw new Error("Fixture profile missing.");
    f.repository.saveAgentProfile({ ...profile, permissions: { bash: "ask" } });
    f.repository.saveAgentProfile({
      id: "command-worker",
      name: "Command worker",
      description: "",
      role: "subagent",
      instructions: "",
      enabled: true,
      readOnly: false,
      modelId: null,
      toolAllowlist: ["run_command"],
      permissions: { bash: "ask" },
    });
    const child = f.repository.insertSession({
      ...f.session,
      title: "Command child",
      parentSessionId: f.session.id,
      agentProfileId: "command-worker",
      permissionMode: "full_access",
    });
    const approvals: ApprovalRequest[] = [];
    f.onApproval.current = (request) => {
      approvals.push(request);
      f.broker.decide({ approvalId: request.id, decision: "allow_once" });
    };
    const contexts: Array<{ sessionId: string; forceApproval: boolean | undefined }> = [];
    f.registry.execute.mockImplementation(
      async (_name: string, _args: Record<string, unknown>, context: ToolExecutionContext) => {
        contexts.push({
          sessionId: context.session.id,
          forceApproval: context.forceApproval,
        });
        return { output: "Command evidence.", isError: false };
      },
    );
    const execute = async (session: SessionView, name: string, runId: string) =>
      await f.internal.executeToolCall({
        session,
        runId,
        signal: new AbortController().signal,
        toolCall: {
          index: 0,
          callId: randomUUID(),
          name,
          arguments: JSON.stringify({ command: "node check.js" }),
        },
      });

    expect((await execute(f.session, "run_command", "primary-command")).isError).toBe(false);
    expect((await execute(child, "exec_command", "child-command")).isError).toBe(false);
    expect(approvals).toEqual([]);
    expect(contexts).toHaveLength(2);
    expect(contexts.every((context) => context.forceApproval !== true)).toBe(true);
  });

  it("keeps a denied Agent command denied under full access", async () => {
    const f = fixture("openai_responses");
    const profile = f.repository.getAgentProfile(f.session.agentProfileId);
    if (!profile) throw new Error("Fixture profile missing.");
    f.repository.saveAgentProfile({ ...profile, permissions: { bash: "deny" } });
    const approvals: ApprovalRequest[] = [];
    f.onApproval.current = (request) => {
      approvals.push(request);
      f.broker.decide({ approvalId: request.id, decision: "allow_once" });
    };
    f.registry.execute.mockResolvedValue({ output: "Must not run.", isError: false });

    const result = await f.internal.executeToolCall({
      session: f.session,
      runId: "denied-command",
      signal: new AbortController().signal,
      toolCall: {
        index: 0,
        callId: randomUUID(),
        name: "run_command",
        arguments: JSON.stringify({ command: "node check.js" }),
      },
    });
    expect(result).toMatchObject({
      isError: true,
      output: expect.stringContaining("禁止"),
    });
    expect(approvals).toEqual([]);
    expect(f.registry.execute).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "relays child verification through the parent policy, denied=%s",
    async (denied) => {
      const f = fixture("openai_responses");
      f.repository.saveAgentProfile({
        id: "worker",
        name: "Worker",
        description: "",
        role: "subagent",
        instructions: "",
        enabled: true,
        readOnly: false,
        modelId: null,
        toolAllowlist: ["run_command"],
      });
      if (denied)
        f.repository.saveAgentProfile({
          id: "fixture-main",
          name: "Main",
          description: "",
          role: "primary",
          instructions: "",
          enabled: true,
          readOnly: false,
          modelId: null,
          permissions: { run_command: "deny" },
        });
      const child = f.repository.insertSession({
        ...f.session,
        title: "Child",
        parentSessionId: f.session.id,
        agentProfileId: "worker",
      });
      const internal = f.chat as unknown as {
        managedChildren: Set<string>;
        verificationRequests: Map<string, string[]>;
        delegatedTasks: Map<
          string,
          DelegatedTaskRegistry<{
            output: string;
            isError: boolean;
            verification: { childId: string; commands: string[] };
          }>
        >;
        executeToolCall(input: object): Promise<ToolExecutionResult>;
        waitSubagents(runId: string): Promise<ToolExecutionResult>;
        drainParentVerification(
          session: SessionView,
          runId: string,
          signal: AbortSignal,
        ): Promise<string>;
      };
      Object.assign(f.registry, { hasRunningCommands: () => false, commandSessions: () => [] });
      f.registry.execute.mockResolvedValue({ output: "Verified in parent.", isError: false });
      internal.managedChildren.add(child.id);
      const signal = new AbortController().signal;
      expect(
        await internal.executeToolCall({
          session: child,
          runId: "child-run",
          signal,
          toolCall: {
            name: "request_verification",
            index: 0,
            callId: "queue",
            arguments: '{"commands":["npm test"]}',
          },
        }),
      ).toMatchObject({ isError: false, output: expect.stringContaining("NOT executed") });
      expect(f.registry.execute).not.toHaveBeenCalled();
      const commands = internal.verificationRequests.get(child.id);
      expect(commands).toEqual(["npm test"]);
      const tasks = new DelegatedTaskRegistry<{
        output: string;
        isError: boolean;
        verification: { childId: string; commands: string[] };
      }>();
      tasks.add({
        id: "task",
        label: "Child",
        startedAt: "2026-11-30T00:00:00.000Z",
        promise: Promise.resolve({
          output: "Child edits complete; verification pending.",
          isError: false,
          verification: { childId: child.id, commands: commands ?? [] },
        }),
      });
      internal.delegatedTasks.set("parent-run", tasks);
      const result = await internal.waitSubagents("parent-run");
      expect(result.isError).toBe(false);
      expect(f.registry.execute).not.toHaveBeenCalled();
      const report = await internal.drainParentVerification(f.session, "parent-run", signal);
      expect(Boolean(report)).toBe(denied);
      if (denied) expect(f.registry.execute).not.toHaveBeenCalled();
      else
        expect(f.registry.execute).toHaveBeenCalledWith(
          "run_command",
          expect.objectContaining({ command: "npm test" }),
          expect.objectContaining({ session: expect.objectContaining({ id: f.session.id }) }),
        );
      expect(result.output).toContain("Parent verification");
      expect((await internal.waitSubagents("parent-run")).output).toContain("没有新完成");
    },
  );

  it.each(["openai_responses", "openai_chat_completions", "anthropic_messages"] as const)(
    "keeps %s tool calls paired when child verification follows wait_subagents",
    async (protocol) => {
      const f = fixture(protocol);
      f.append("Delegate and verify the result.");
      Object.assign(f.registry, { hasRunningCommands: () => false, commandSessions: () => [] });
      Object.defineProperty(f.chat, "runSubagent", {
        value: async () => ({
          output: "Child edits done.",
          isError: false,
          verification: { childId: "child", commands: ["node check.js"] },
        }),
      });
      f.registry.execute.mockResolvedValue({ output: "VERIFICATION_EVIDENCE", isError: false });
      let round = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: unknown, init: RequestInit) => {
          const body = JSON.parse(String(init.body)) as WireBody;
          assertPairs(body, protocol);
          round++;
          if (round === 1)
            return reply(protocol, [
              {
                id: "spawn",
                name: "spawn_subagent",
                arguments: { task: "Check", agent: "worker-a" },
              },
            ]);
          if (round === 2)
            return reply(protocol, [
              { id: "wait", name: "wait_subagents", arguments: {} },
              { id: "read", name: "read_file", arguments: { path: "evidence" } },
            ]);
          expect(JSON.stringify(body)).toContain("VERIFICATION_EVIDENCE");
          return reply(protocol, [], "Verified.");
        }),
      );
      await f.run();
      expect(round).toBe(3);
      expect(f.registry.execute.mock.calls.some(([name]) => name === "run_command")).toBe(true);
      expect(f.events.filter((event) => event.type === "run_failed")).toEqual([]);
      expect(f.events.some((event) => event.type === "run_completed")).toBe(true);
    },
  );

  it.each(["openai_responses", "openai_chat_completions", "anthropic_messages"] as const)(
    "keeps %s ephemeral request context append-only across ChatService tool rounds",
    async (protocol) => {
      const f = fixture(protocol);
      const bodies: WireBody[] = [];
      f.append("Inspect the source and explain the result.");
      f.registry.execute.mockResolvedValue({ output: "SOURCE_CONTENT", isError: false });
      let contextRound = 0;
      Object.defineProperty(f.chat, "beforeModelRequestHook", {
        configurable: true,
        value: () => async () => ({ userSuffix: `EPHEMERAL_CONTEXT_${++contextRound}` }),
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: unknown, init: RequestInit) => {
          bodies.push(JSON.parse(String(init.body)) as WireBody);
          return bodies.length === 1
            ? reply(protocol, [{ id: "read", name: "read_file", arguments: { path: "source.ts" } }])
            : reply(protocol, [], "The source was inspected.");
        }),
      );

      await f.run();

      expect(bodies).toHaveLength(2);
      const first = history(bodyAt(bodies, 0), protocol);
      const second = history(bodyAt(bodies, 1), protocol);
      expect(second.slice(0, first.length)).toEqual(first);
      expect(JSON.stringify(second)).toContain("EPHEMERAL_CONTEXT_1");
      expect(JSON.stringify(second)).toContain("EPHEMERAL_CONTEXT_2");
      expect(JSON.stringify(second)).toContain("SOURCE_CONTENT");
      expect(JSON.stringify(f.repository.getMessages(f.session.id))).not.toContain(
        "EPHEMERAL_CONTEXT_",
      );
      expect(f.events.filter((event) => event.type === "run_failed")).toEqual([]);
      expect(f.events.some((event) => event.type === "run_completed")).toBe(true);
    },
  );

  it.each(["openai_responses", "openai_chat_completions", "anthropic_messages"] as const)(
    "keeps %s request prefixes across tools, changing plan/diagnostics and the next user turn",
    async (protocol) => {
      const f = fixture(protocol);
      const bodies: WireBody[] = [];
      f.append("Inspect the source and explain the result.");
      f.internal.executeToolCall = vi.fn(async ({ toolCall }) => {
        const plan = f.chat.workbench.state(f.session.id).plan;
        f.chat.workbench.update({
          sessionId: f.session.id,
          revision: plan.revision,
          paused: false,
          steps: [
            {
              id: "inspect",
              content: toolCall.callId === "first" ? "Inspect original source" : "Verify source",
              status: "in_progress",
              priority: "medium",
              updatedAt: "",
            },
          ],
        });
        return {
          output: `Result from ${toolCall.callId}`,
          isError: false,
          fileChange: {
            path: `${toolCall.callId}.ts`,
            changeType: "modified" as const,
            additions: 1,
            deletions: 0,
          },
        };
      });
      f.internal.runPostEditChecks = vi
        .fn()
        .mockResolvedValueOnce("first.ts:1:1 [error] fixture diagnostic")
        .mockResolvedValueOnce("");
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url, options) => {
          bodies.push(JSON.parse(String(options.body)));
          if (bodies.length <= 2) {
            const id = bodies.length === 1 ? "first" : "second";
            return reply(protocol, [{ id, name: "read_file", arguments: { path: `${id}.ts` } }]);
          }
          return reply(protocol, [], "The requested inspection is complete.");
        }),
      );
      await f.run();
      expect(bodies).toHaveLength(3);
      expect(f.events.some((event) => event.type === "run_failed")).toBe(false);
      f.append("Continue with the current plan and summarize the findings.");
      const plan = f.chat.workbench.state(f.session.id).plan;
      f.chat.workbench.update({
        sessionId: f.session.id,
        revision: plan.revision,
        steps: plan.steps.map((step) => ({ ...step, content: "Latest user-edited plan" })),
      });
      f.state.reverseDiscovery = true;
      await f.run();
      expect(bodies).toHaveLength(4);
      const firstSystem = JSON.stringify(system(bodyAt(bodies, 0), protocol));
      const firstTools = JSON.stringify(bodyAt(bodies, 0).tools);
      for (const [index, body] of bodies.entries()) {
        expect(JSON.stringify(system(body, protocol))).toBe(firstSystem);
        expect(JSON.stringify(body.tools)).toBe(firstTools);
        assertPairs(body, protocol);
        if (index)
          expect(
            history(body, protocol).slice(0, history(bodyAt(bodies, index - 1), protocol).length),
          ).toEqual(history(bodyAt(bodies, index - 1), protocol));
      }
      expect(firstSystem).not.toContain("Latest user-edited plan");
      expect(firstSystem).not.toContain("fixture diagnostic");
      expect(JSON.stringify(history(bodyAt(bodies, 1), protocol))).toContain("fixture diagnostic");
      expect(hostSections(bodyAt(bodies, 2), protocol, "diagnostics").at(-1)).toContain(
        "(No active information in this section.)",
      );
      expect(hostSections(bodyAt(bodies, 3), protocol, "diagnostics")).toHaveLength(2);
      const finalHistory = JSON.stringify(history(bodyAt(bodies, 3), protocol));
      expect(finalHistory).toContain("Latest user-edited plan");
      expect(finalHistory).toContain("Result from first");
      expect(finalHistory).toContain("Result from second");
      const parts = f.repository.getMessages(f.session.id).flatMap((item) => item.parts);
      expect(parts.filter((part) => part.type === "tool_result")).toHaveLength(2);
      expect(f.events.filter((event) => event.type === "run_completed")).toHaveLength(2);
    },
  );

  it("replaces the wire-context ledger when the provider, model, key or cache scope changes", () => {
    const f = fixture("openai_responses");
    f.append("Keep this request context in its exact cache scope.");
    const original = f.internal.modelWireContextLedger(f.wireScope());
    original
      .stage(f.repository.getMessages(f.session.id), {
        userSuffix: "SCOPED_CONTEXT",
      })
      .commit();

    expect(f.internal.modelWireContextLedger(f.wireScope())).toBe(original);
    for (const changed of [
      f.wireScope({ providerId: "other-provider" }),
      f.wireScope({ baseUrl: "https://fixture.invalid/v2" }),
      f.wireScope({ protocol: "anthropic_messages" }),
      f.wireScope({ apiKeyId: "other-key" }),
      f.wireScope({ modelConfigId: "other-model-config" }),
      f.wireScope({ modelId: "other-model" }),
      f.wireScope({ cacheScope: "title" }),
    ]) {
      const replacement = f.internal.modelWireContextLedger(changed);
      expect(replacement).not.toBe(original);
      expect(
        JSON.stringify(replacement.stage(f.repository.getMessages(f.session.id), {}).messages),
      ).not.toContain("SCOPED_CONTEXT");
    }
    const afterRevert = f.internal.modelWireContextLedger(f.wireScope());
    expect(afterRevert).not.toBe(original);
    expect(
      JSON.stringify(afterRevert.stage(f.repository.getMessages(f.session.id), {}).messages),
    ).not.toContain("SCOPED_CONTEXT");
  });

  it("binds the wire-cache domain to the key resolved with the request secret", async () => {
    const f = fixture("openai_responses");
    f.append("Use the credential that was actually resolved for this request.");
    const staleProvider = { ...f.provider, activeKeyId: "key-before-switch" };
    f.providerService.getActiveApiKey.mockImplementation(
      (_providerId: string, options?: { onKeyResolved?: (keyId: string) => void }) => {
        options?.onKeyResolved?.("key-used-by-auth");
        return "fixture-secret-used-by-auth";
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply("openai_responses", [], "Credential binding verified.")),
    );

    await f.run(staleProvider);

    expect(f.internal.modelWireContexts.get(f.session.id)?.scopeKey).toBe(
      modelWireContextScopeKey(
        f.wireScope({
          apiKeyId: modelCredentialCacheId("key-used-by-auth", "fixture-secret-used-by-auth"),
        }),
      ),
    );
  });

  it("rotates the cache and affinity scope when a secret is replaced under the same key id", async () => {
    const f = fixture("openai_responses");
    f.append("A rotated secret must not reuse the previous credential cache domain.");
    let credential = ["fixture", "credential", "one"].join("-");
    f.providerService.getActiveApiKey.mockImplementation(
      (_providerId: string, options?: { onKeyResolved?: (keyId: string) => void }) => {
        options?.onKeyResolved?.("stable-key-id");
        return credential;
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply("openai_responses", [], "Credential rotation verified.")),
    );

    await f.run();
    const first = f.internal.modelWireContexts.get(f.session.id);
    expect(first).toBeDefined();
    first?.ledger
      .stage(f.repository.getMessages(f.session.id), {
        userSuffix: "OLD_CREDENTIAL_CONTEXT",
      })
      .commit();

    credential = ["fixture", "credential", "two"].join("-");
    await f.run();

    const second = f.internal.modelWireContexts.get(f.session.id);
    expect(second?.ledger).not.toBe(first?.ledger);
    expect(second?.scopeKey).not.toBe(first?.scopeKey);
    expect(
      JSON.stringify(
        second?.ledger.stage(f.repository.getMessages(f.session.id), {}).messages ?? [],
      ),
    ).not.toContain("OLD_CREDENTIAL_CONTEXT");
  });

  it("clears wire context after successful compaction and keeps it after a failed one", async () => {
    const f = fixture("openai_responses");
    f.append("First retained turn.");
    f.repository.appendMessage({
      sessionId: f.session.id,
      role: "assistant",
      parts: [{ type: "text", text: "First retained response." }],
    });
    const prepare = vi
      .spyOn(f.chat.contextCompaction, "prepare")
      .mockResolvedValue(f.repository.getMessages(f.session.id));
    const installLedger = () => {
      const ledger = f.internal.modelWireContextLedger(f.wireScope());
      ledger
        .stage(f.repository.getMessages(f.session.id), {
          userSuffix: "OLD_OVERLAY",
        })
        .commit();
      return ledger;
    };

    const failedLedger = installLedger();
    prepare.mockRejectedValueOnce(new Error("fixture compaction failure"));
    const failed = f.chat.compactSession(f.session.id);
    await f.internal.runPromises.get(failed.runId);
    expect(f.internal.modelWireContexts.get(f.session.id)?.ledger).toBe(failedLedger);

    const successfulLedger = installLedger();
    expect(successfulLedger).toBe(failedLedger);
    prepare.mockResolvedValueOnce(f.repository.getMessages(f.session.id));
    const successful = f.chat.compactSession(f.session.id);
    await f.internal.runPromises.get(successful.runId);
    expect(f.internal.modelWireContexts.has(f.session.id)).toBe(false);
    prepare.mockRestore();
  });

  it("passes the live wire ledger into automatic compaction and resets it only after a checkpoint change", async () => {
    const f = fixture("openai_responses");
    f.append("Keep automatic compaction budget accounting exact.");
    const messages = f.repository.getMessages(f.session.id);
    const ledger = f.internal.modelWireContextLedger(
      f.wireScope({
        apiKeyId: modelCredentialCacheId(f.provider.activeKeyId, "local-fixture"),
      }),
    );
    ledger.stage(messages, { userSuffix: "AUTOMATIC_COMPACTION_OVERLAY" }).commit();
    const prepare = vi
      .spyOn(f.chat.contextCompaction, "prepare")
      .mockImplementation(async (input) => {
        expect(
          (input as typeof input & { wireContextLedger?: ModelWireContextLedger })
            .wireContextLedger,
        ).toBe(ledger);
        return messages;
      });
    const checkpointIdentity = vi
      .spyOn(f.chat.contextCompaction, "checkpointIdentity")
      .mockReturnValueOnce("checkpoint-before")
      .mockReturnValueOnce("checkpoint-after");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply("openai_responses", [], "Automatic compaction completed.")),
    );

    await f.run();

    expect(f.internal.modelWireContexts.get(f.session.id)?.ledger).toBe(ledger);
    expect(JSON.stringify(ledger.stage(messages, {}).messages)).not.toContain(
      "AUTOMATIC_COMPACTION_OVERLAY",
    );
    prepare.mockRestore();
    checkpointIdentity.mockRestore();
  });

  it("keeps the live wire ledger when automatic compaction does not advance a checkpoint", async () => {
    const f = fixture("openai_responses");
    f.append("Do not clear cache context without a durable checkpoint change.");
    const messages = f.repository.getMessages(f.session.id);
    const ledger = f.internal.modelWireContextLedger(
      f.wireScope({
        apiKeyId: modelCredentialCacheId(f.provider.activeKeyId, "local-fixture"),
      }),
    );
    ledger.stage(messages, { userSuffix: "UNCHANGED_OVERLAY" }).commit();
    const prepare = vi.spyOn(f.chat.contextCompaction, "prepare").mockResolvedValue(messages);
    const checkpointIdentity = vi
      .spyOn(f.chat.contextCompaction, "checkpointIdentity")
      .mockReturnValue("checkpoint-unchanged");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply("openai_responses", [], "No compaction was needed.")),
    );

    await f.run();

    expect(f.internal.modelWireContexts.get(f.session.id)?.ledger).toBe(ledger);
    expect(JSON.stringify(ledger.stage(messages, {}).messages)).toContain("UNCHANGED_OVERLAY");
    prepare.mockRestore();
    checkpointIdentity.mockRestore();
  });

  it("resets the live wire ledger when compaction commits and the run then fails", async () => {
    const f = fixture("openai_responses");
    f.append("A committed compaction prefix must invalidate old wire anchors.");
    const messages = f.repository.getMessages(f.session.id);
    const ledger = f.internal.modelWireContextLedger(
      f.wireScope({
        apiKeyId: modelCredentialCacheId(f.provider.activeKeyId, "local-fixture"),
      }),
    );
    ledger.stage(messages, { userSuffix: "PARTIAL_COMPACTION_OVERLAY" }).commit();
    const prepare = vi
      .spyOn(f.chat.contextCompaction, "prepare")
      .mockRejectedValue(new Error("later compaction stage failed"));
    const checkpointIdentity = vi
      .spyOn(f.chat.contextCompaction, "checkpointIdentity")
      .mockReturnValueOnce("checkpoint-before")
      .mockReturnValueOnce("checkpoint-after-partial");

    await expect(f.run()).resolves.toBe("failed");

    expect(f.internal.modelWireContexts.get(f.session.id)?.ledger).toBe(ledger);
    expect(JSON.stringify(ledger.stage(messages, {}).messages)).not.toContain(
      "PARTIAL_COMPACTION_OVERLAY",
    );
    prepare.mockRestore();
    checkpointIdentity.mockRestore();
  });

  it("clears manual compaction wire context after a partial checkpoint commit failure", async () => {
    const f = fixture("openai_responses");
    f.append("Manual compaction can commit a prefix before a later stage fails.");
    f.repository.appendMessage({
      sessionId: f.session.id,
      role: "assistant",
      parts: [{ type: "text", text: "Confirmed manual compaction evidence." }],
    });
    const ledger = f.internal.modelWireContextLedger(f.wireScope());
    ledger
      .stage(f.repository.getMessages(f.session.id), {
        userSuffix: "MANUAL_PARTIAL_OVERLAY",
      })
      .commit();
    const prepare = vi
      .spyOn(f.chat.contextCompaction, "prepare")
      .mockRejectedValue(new Error("fixture partial compaction failure"));
    const checkpointIdentity = vi
      .spyOn(f.chat.contextCompaction, "checkpointIdentity")
      .mockReturnValueOnce("checkpoint-before")
      .mockReturnValueOnce("checkpoint-after-partial");

    const compacting = f.chat.compactSession(f.session.id);
    await f.internal.runPromises.get(compacting.runId);

    expect(f.internal.modelWireContexts.has(f.session.id)).toBe(false);
    prepare.mockRestore();
    checkpointIdentity.mockRestore();
  });

  it("discards wire context when editing rewrites durable message anchors", async () => {
    const f = fixture("openai_responses");
    f.append("Original first turn.");
    f.repository.appendMessage({
      sessionId: f.session.id,
      role: "assistant",
      parts: [{ type: "text", text: "Original first response." }],
    });
    const target = f.append("Original editable turn.");
    const original = f.internal.modelWireContextLedger(f.wireScope());
    original
      .stage(f.repository.getMessages(f.session.id), {
        userSuffix: "REMOVED_ANCHOR_CONTEXT",
      })
      .commit();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply("openai_responses", [], "Edited response.")),
    );

    const { runId } = await f.chat.rewriteAndSend({
      sessionId: f.session.id,
      messageId: target.id,
      text: "Edited turn.",
    });
    await f.internal.runPromises.get(runId);

    const replacement = f.internal.modelWireContexts.get(f.session.id)?.ledger;
    expect(replacement).toBeDefined();
    expect(replacement).not.toBe(original);
    expect(
      JSON.stringify(replacement?.stage(f.repository.getMessages(f.session.id), {}).messages),
    ).not.toContain("REMOVED_ANCHOR_CONTEXT");
  });

  it("drops wire context when a session is deleted", async () => {
    const f = fixture("openai_responses");
    f.append("Delete this session.");
    const ledger = f.internal.modelWireContextLedger(f.wireScope());
    ledger
      .stage(f.repository.getMessages(f.session.id), {
        userSuffix: "DELETE_ME",
      })
      .commit();
    expect(f.internal.modelWireContexts.has(f.session.id)).toBe(true);

    await f.chat.removeSession(f.session.id);

    expect(f.internal.modelWireContexts.has(f.session.id)).toBe(false);
    expect(f.repository.getSession(f.session.id)).toBeNull();
  });

  it("uses current permissions at every tool boundary despite an older stable runtime snapshot", async () => {
    const f = fixture("openai_responses");
    const bodies: WireBody[] = [];
    const executionModes: string[] = [];
    let effects = 0;
    f.append("Inspect both sources.");
    f.onApproval.current = (request) =>
      f.broker.decide({ approvalId: request.id, decision: "deny" });
    f.registry.execute.mockImplementation(
      async (_name: string, _args: unknown, context: ToolExecutionContext) => {
        executionModes.push(context.session.permissionMode);
        const decision: ApprovalDecision = await context.requestApproval(
          {
            id: randomUUID(),
            sessionId: f.session.id,
            runId: context.runId,
            toolCallId: context.toolCallId,
            toolName: "read_file",
            summary: "Fixture read",
            detail: "No files are read by this test.",
            pathScope: null,
            commandPrefix: null,
            risk: "normal",
            createdAt: "",
          },
          context.signal,
        );
        if (decision.decision === "deny") return { output: "Denied fixture read", isError: true };
        effects++;
        return { output: "Allowed fixture read", isError: false };
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, options) => {
        bodies.push(JSON.parse(String(options.body)));
        if (bodies.length <= 2) {
          f.repository.updateSession(f.session.id, {
            permissionMode: bodies.length === 1 ? "request_approval" : "full_access",
          });
          return reply("openai_responses", [
            {
              id: `permission-${bodies.length}`,
              name: "read_file",
              arguments: { path: `${bodies.length}.txt` },
            },
          ]);
        }
        return reply("openai_responses", [], "Reported both actual outcomes.");
      }),
    );
    await f.run();
    expect(bodies).toHaveLength(3);
    expect(f.events.some((event) => event.type === "run_failed")).toBe(false);
    expect(executionModes).toEqual(["request_approval", "full_access"]);
    expect(effects).toBe(1);
    expect(f.events.filter((event) => event.type === "approval_required")).toHaveLength(1);
    for (const body of bodies) {
      expect(system(body, "openai_responses")).toBe(system(bodyAt(bodies, 0), "openai_responses"));
      assertPairs(body, "openai_responses");
    }
    const permissionFacts = (index: number) =>
      hostSections(bodyAt(bodies, index), "openai_responses", "permissions").map((text) =>
        JSON.parse(text.slice(text.lastIndexOf("\n\n") + 2)),
      );
    expect(permissionFacts(1).at(-1)).toMatchObject({ permission_mode: "request_approval" });
    expect(permissionFacts(2).at(-1)).toMatchObject({ permission_mode: "full_access" });
    const finalHistory = JSON.stringify(history(bodyAt(bodies, 2), "openai_responses"));
    expect(finalHistory).toContain("Denied fixture read");
    expect(finalHistory).toContain("Allowed fixture read");
    expect(f.broker.state().requests).toHaveLength(0);
  });
});
