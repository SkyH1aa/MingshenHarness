import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, SessionView } from "../../shared/domain";
import { AgentProfileService } from "../agents/agent-profile-service";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { QuestionBroker } from "../permissions/question-broker";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { HostCommandService } from "../tools/host-command-service";
import { ToolRegistry } from "../tools/tool-registry";
import { ChatService } from "./chat-service";

const cleanups: Array<() => Promise<void>> = [];
const timingStartedAt = Date.now();

function traceTiming(label: string): void {
  console.error(`[readonly-runtime-timing] ${label} +${Date.now() - timingStartedAt}ms`);
}

function traceAsyncMethod(target: object, name: string): void {
  const record = target as Record<string, (...args: unknown[]) => unknown>;
  const method = record[name];
  if (typeof method !== "function") throw new Error(`Missing trace target: ${name}`);
  record[name] = async (...args) => {
    traceTiming(`${name}:start`);
    try {
      return await method.apply(target, args);
    } finally {
      traceTiming(`${name}:done`);
    }
  };
}

afterEach(async () => {
  traceTiming("afterEach:start");
  for (const cleanup of cleanups.splice(0)) await cleanup();
  traceTiming("afterEach:done");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function response(call?: { name: string; arguments: Record<string, unknown> }): Response {
  const events = [
    ...(!call ? [{ type: "response.output_text.delta", delta: "Fixture task complete." }] : []),
    {
      type: "response.completed",
      response: {
        status: "completed",
        output: call
          ? [
              {
                type: "function_call",
                call_id: "fixture-call",
                name: call.name,
                arguments: JSON.stringify(call.arguments),
              },
            ]
          : [],
      },
    },
  ];
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
}

async function fixture(mode: "code" | "work") {
  traceTiming(`fixture:start:${mode}`);
  const root = await mkdtemp(join(tmpdir(), "mingshen-read-verification-"));
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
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
    modelId: "fixture",
    displayName: "Fixture",
    contextWindow: 128_000,
    maxOutputTokens: 2_048,
    inputModalities: ["text"],
    outputModalities: ["text"],
    toolCalls: true,
    parallelToolCalls: false,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  });
  const model = repository.getProvider(provider.id)?.models[0];
  if (!model) throw new Error("Fixture model missing");
  const session = repository.insertSession({
    title: "Read verification fixture",
    agentMode: mode,
    providerId: provider.id,
    modelId: model.id,
    agentProfileId: "primary",
    workspacePath: root,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "full_access",
    executionMode: "host",
    patchOnly: false,
  });
  const hostCommands = new HostCommandService();
  const hostRun = vi.spyOn(hostCommands, "run");
  const registry = new ToolRegistry(undefined, undefined, hostCommands);
  const registryExecute = registry.execute.bind(registry);
  const execute = vi
    .spyOn(registry, "execute")
    .mockImplementation(async (name, argumentsValue, context) => {
      traceTiming(`registry.execute:start:${name}`);
      try {
        return await registryExecute(name, argumentsValue, context);
      } finally {
        traceTiming(`registry.execute:done:${name}`);
      }
    });
  const events: ChatStreamEvent[] = [];
  const chat = new ChatService({
    repository,
    agentProfileService: { syncWorkspace: async () => undefined },
    providerService: { getActiveApiKey: () => "local-fixture" },
    toolRegistry: registry,
    permissions: new PermissionStore(),
    approvalBroker: new ApprovalBroker(),
    questionBroker: new QuestionBroker(),
    customToolService: { has: async () => false, list: async () => [] },
    projectConfigService: { load: async () => ({ mcpServers: [] }) },
    mcpService: {
      list: () => [],
      syncWorkspaceConfig: async () => undefined,
      toolDefinitions: async () => [],
    },
    dockerService: { getImage: () => null },
    snapshotService: { create: async () => undefined, createFileCheckpoint: async () => undefined },
    emit: (event: ChatStreamEvent) => events.push(event),
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    buildSystemPrompt(session: SessionView): Promise<string>;
    buildRuntimePromptContext(...args: unknown[]): Promise<string>;
    prepareProjectMemory(): Promise<void>;
    runPostEditChecks(): Promise<string>;
    runVerification(...args: unknown[]): Promise<string>;
    runPromises: Map<string, Promise<unknown>>;
  };
  vi.spyOn(internal, "buildSystemPrompt").mockResolvedValue("Local fixture");
  vi.spyOn(internal, "buildRuntimePromptContext").mockResolvedValue("");
  vi.spyOn(internal, "prepareProjectMemory").mockResolvedValue(undefined);
  // The test observes verification dispatch without running unrelated project checks.
  vi.spyOn(internal, "runPostEditChecks").mockResolvedValue("");
  const verification = vi.spyOn(internal, "runVerification").mockResolvedValue("");
  for (const method of [
    "availableTools",
    "memoryPrompt",
    "drainCoordinationVerification",
    "drainParentVerification",
    "executeToolCall",
    "performToolCall",
    "runPluginHooks",
  ])
    traceAsyncMethod(chat, method);
  chat.setModelRetrySettings({ maxRetries: 0 });
  cleanups.push(async () => {
    traceTiming(`fixture:cleanup:start:${mode}`);
    await chat.shutdown();
    traceTiming(`fixture:cleanup:chat-shutdown:${mode}`);
    database.close();
    traceTiming(`fixture:cleanup:database-closed:${mode}`);
    const temp = resolve(await realpath(tmpdir()));
    const target = resolve(await realpath(root));
    if (!target.toLowerCase().startsWith(`${temp}${sep}`.toLowerCase()))
      throw new Error(`Fixture path escaped the temporary directory: ${target}`);
    await rm(target, { recursive: true, force: true });
    traceTiming(`fixture:cleanup:done:${mode}`);
  });
  traceTiming(`fixture:done:${mode}`);
  return { root, repository, session, chat, internal, events, execute, hostRun, verification };
}

describe("read-only command verification through a normal chat turn", () => {
  it.each(["code", "work"] as const)(
    "%s reads a real file without launching a shell or starting project verification",
    async (mode) => {
      traceTiming(`test:start:${mode}`);
      const f = await fixture(mode);
      traceTiming(`test:fixture-ready:${mode}`);
      await writeFile(join(f.root, "sample.txt"), "readonly-sentinel\n");
      traceTiming(`test:file-ready:${mode}`);
      let requests = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string | URL | Request) => {
          expect(String(url)).toBe("https://fixture.invalid/v1/responses");
          requests++;
          if (requests === 1)
            return response({
              name: "run_command",
              arguments: { command: "Get-Content -LiteralPath 'sample.txt'" },
            });
          if (requests === 2) return response();
          throw new Error("Unexpected extra model request");
        }),
      );
      const { runId } = await f.chat.send({ sessionId: f.session.id, text: "Read sample.txt" });
      traceTiming(`test:send-returned:${mode}`);
      const trace = setInterval(() => {
        const recent = f.events.slice(-8).map((event) => {
          if ("toolName" in event)
            return `${event.type}:${event.toolName}:${"status" in event ? event.status : "unknown"}`;
          if ("type" in event) return event.type;
          return "event";
        });
        traceTiming(
          `test:poll:${mode}:requests=${requests}:execute=${f.execute.mock.calls.length}:events=${recent.join(",")}`,
        );
      }, 1000);
      const completion = f.internal.runPromises.get(runId);
      if (!completion) throw new Error("Run completion missing");
      try {
        await completion;
      } finally {
        clearInterval(trace);
      }
      traceTiming(`test:completion:${mode}`);
      expect(f.events).toContainEqual(expect.objectContaining({ type: "run_completed", runId }));
      expect(f.events.filter((event) => event.type === "run_failed")).toEqual([]);
      const result = f.repository
        .getMessages(f.session.id)
        .flatMap((message) => message.parts)
        .find((part) => part.type === "tool_result" && part.callId === "fixture-call");
      expect(result).toMatchObject({
        type: "tool_result",
        isError: false,
        output: expect.stringContaining("readonly-sentinel"),
      });
      expect(f.execute).toHaveBeenCalledWith(
        "run_command",
        expect.objectContaining({ command: "Get-Content -LiteralPath 'sample.txt'" }),
        expect.anything(),
      );
      expect(f.hostRun).not.toHaveBeenCalled();
      expect(f.verification).not.toHaveBeenCalled();
      expect(requests).toBe(2);
      traceTiming(`test:done:${mode}`);
    },
  );

  it.each(["code", "work"] as const)(
    "%s verifies after a real write_file operation",
    async (mode) => {
      const f = await fixture(mode);
      let requests = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string | URL | Request) => {
          expect(String(url)).toBe("https://fixture.invalid/v1/responses");
          requests++;
          if (requests === 1)
            return response({
              name: "write_file",
              arguments: { path: "created.txt", content: "written-sentinel\n" },
            });
          if (requests === 2) return response();
          throw new Error("Unexpected extra model request");
        }),
      );
      const { runId } = await f.chat.send({ sessionId: f.session.id, text: "Create created.txt" });
      const completion = f.internal.runPromises.get(runId);
      if (!completion) throw new Error("Run completion missing");
      await completion;
      expect(f.events).toContainEqual(expect.objectContaining({ type: "run_completed", runId }));
      expect(f.events.filter((event) => event.type === "run_failed")).toEqual([]);
      await expect(readFile(join(f.root, "created.txt"), "utf8")).resolves.toBe(
        "written-sentinel\n",
      );
      expect(f.execute).toHaveBeenCalledWith(
        "write_file",
        expect.objectContaining({ path: "created.txt" }),
        expect.anything(),
      );
      expect(f.verification).toHaveBeenCalledOnce();
      expect(f.verification.mock.calls[0]?.[2]).toEqual(expect.arrayContaining(["created.txt"]));
      expect(requests).toBe(2);
    },
  );
});
