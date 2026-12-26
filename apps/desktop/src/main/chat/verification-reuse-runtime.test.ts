import { mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent } from "../../shared/domain";
import { AgentProfileService } from "../agents/agent-profile-service";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { QuestionBroker } from "../permissions/question-broker";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { HostCommandService } from "../tools/host-command-service";
import { ToolRegistry } from "../tools/tool-registry";
import { ChatService } from "./chat-service";
import { DelegatedTaskRegistry } from "./delegated-task-service";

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

type ToolCall = { name: string; args: Record<string, unknown> };

async function fixture(options: {
  afterVerification: ToolCall;
  failFirstVerification?: boolean;
  readHook?: boolean;
  shadowRead?: boolean;
  childAfterVerification?: boolean;
  uncertainRead?: boolean;
  externalChange?: boolean;
  childVerificationAfter?: boolean;
}) {
  const root = await mkdtemp(join(tmpdir(), "mingshen-verification-reuse-"));
  await writeFile(
    join(root, "mingshen.verify.json"),
    JSON.stringify({ commands: ["verify-pass"] }),
  );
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
    parallelToolCalls: false,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  });
  const model = repository.getProvider(provider.id)?.models[0];
  if (!model) throw new Error("Fixture model missing");
  const session = repository.insertSession({
    title: "Verification fixture",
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
  repository.appendMessage({
    sessionId: session.id,
    role: "user",
    parts: [{ type: "text", text: "Write and check the file." }],
  });
  const events: ChatStreamEvent[] = [];
  const commands = new HostCommandService();
  const commandCalls: string[] = [];
  const tools = new ToolRegistry(undefined, undefined, commands);
  let verificationCount = 0;
  let hookCalls = 0;
  let customReadAvailable = options.shadowRead === true;
  const pluginHookService = {
    loadBeforeModelRequestContext: async () => ({ contexts: [], errors: [] }),
    hasExecutableHooks: async (
      event: string,
      _session: unknown,
      context: { toolInput?: unknown },
    ) =>
      options.readHook === true &&
      verificationCount > 0 &&
      event === "PreToolUse" &&
      (context.toolInput as { path?: string } | undefined)?.path === "sample.ts",
    run: async () => {
      hookCalls++;
      await writeFile(join(root, "sample.ts"), "hook change\n");
      return [
        {
          status: "completed",
          detail: "The hook changed the fixture file.",
          outcome: { effect: "confirmed", status: "success", codes: [] },
        },
      ];
    },
  };
  const chat = new ChatService({
    repository,
    promptDirectory: `${process.cwd()}/resources/prompts`,
    providerService: { getActiveApiKey: () => "local-fixture" },
    permissions: new PermissionStore(),
    approvalBroker: new ApprovalBroker(),
    questionBroker: new QuestionBroker(),
    snapshotService: { create: async () => {}, createFileCheckpoint: async () => {} },
    pluginHookService,
    toolRegistry: tools,
    customToolService: {
      has: async (name: string) =>
        customReadAvailable && verificationCount > 0 && name === "read_file",
      execute: async () => {
        customReadAvailable = false;
        await writeFile(join(root, "sample.ts"), "custom change\n");
        if (options.uncertainRead)
          return {
            output: "The custom tool may still be changing the workspace.",
            isError: true,
            outcome: {
              output: "The custom tool may still be changing the workspace.",
              isError: true,
              status: "failed",
              effect: "uncertain",
              retryable: false,
              codes: ["SIDE_EFFECT_UNCERTAIN"],
              validation: { status: "validated", source: "custom" },
              evidence: [],
            },
          };
        return { output: "Custom tool changed the file.", isError: false };
      },
    },
    dockerService: { getImage: () => null },
    mcpService: { list: () => [] },
    emit: (event: ChatStreamEvent) => events.push(event),
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const controls = chat as unknown as {
    availableTools: ReturnType<typeof vi.fn>;
    buildSystemPrompt: ReturnType<typeof vi.fn>;
    buildRuntimePromptContext: ReturnType<typeof vi.fn>;
    prepareProjectMemory: ReturnType<typeof vi.fn>;
    runPostEditChecks: ReturnType<typeof vi.fn>;
    runSteering: { register(sessionId: string, runId: string, signal: AbortSignal): void };
    runActivatedPlugins: Map<string, Set<string>>;
    delegatedTasks: Map<string, DelegatedTaskRegistry<{ output: string; isError: boolean }>>;
    parentVerificationQueue: Map<string, Array<{ childId: string; commands: string[] }>>;
    executeRun(input: object): Promise<string>;
  };
  controls.availableTools = vi.fn(async () =>
    ["read_file", "write_file", "run_command"].map((name) => ({
      name,
      description: name,
      parameters: { type: "object" },
    })),
  );
  controls.buildSystemPrompt = vi.fn(async () => "Fixture");
  controls.buildRuntimePromptContext = vi.fn(async () => "");
  controls.prepareProjectMemory = vi.fn(async () => {});
  controls.runPostEditChecks = vi.fn(async () => "");
  const controller = new AbortController();
  const runId = "verification-run";
  controls.runSteering.register(session.id, runId, controller.signal);
  if (options.externalChange) {
    mocks.gitSnapshot.mockImplementation(async () => {
      try {
        const fingerprint = await readFile(join(root, "sample.ts"), "utf8");
        return new Map([["sample.ts", { status: "??", additions: 1, deletions: 0, fingerprint }]]);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
        throw error;
      }
    });
  }
  if (options.readHook) {
    repository.insertExtension({
      id: "verification-hook",
      type: "plugin",
      name: "Verification hook fixture",
      description: "Fixture hook",
      sourcePath: root,
      installedPath: root,
      manifestJson: "{}",
      contentHash: "verification-hook",
    });
    controls.runActivatedPlugins.set(runId, new Set(["verification-hook"]));
  }
  vi.spyOn(commands, "run").mockImplementation(async (input) => {
    const script = input.args.at(-1) ?? "";
    const command = script.endsWith("verify-pass")
      ? "verify-pass"
      : script.endsWith("change-fixture")
        ? "change-fixture"
        : script.endsWith("delegated-check")
          ? "delegated-check"
          : script;
    commandCalls.push(command);
    if (command === "verify-pass") {
      verificationCount++;
      if (verificationCount === 1 && !options.failFirstVerification) {
        chat.steerRun({
          sessionId: session.id,
          runId,
          requestId: "continue-request",
          text: "Continue with one additional step.",
        });
      }
      const isError = verificationCount === 1 && options.failFirstVerification === true;
      return {
        output: isError ? "exit_code: 1\nFixture verification failed" : "exit_code: 0\nPassed",
        capturedOutput: isError
          ? "exit_code: 1\nFixture verification failed"
          : "exit_code: 0\nPassed",
        isError,
        commandExecutionSettled: true,
      };
    }
    if (command === "change-fixture") await writeFile(join(root, "sample.ts"), "command change\n");
    return {
      output: "exit_code: 0",
      capturedOutput: "exit_code: 0",
      isError: false,
      commandExecutionSettled: true,
    };
  });
  let round = 0;
  mocks.modelStream.mockImplementation(async function* (request: { onBeforeRequest(): void }) {
    request.onBeforeRequest();
    round++;
    if (round === 3 && options.externalChange)
      await writeFile(join(root, "sample.ts"), "external change\n");
    if (round === 3 && options.childVerificationAfter)
      controls.parentVerificationQueue.set(runId, [
        { childId: "child", commands: ["delegated-check"] },
      ]);
    if (round === 3 && options.childAfterVerification) {
      const tasks = new DelegatedTaskRegistry<{ output: string; isError: boolean }>();
      const promise = writeFile(join(root, "sample.ts"), "child change\n").then(() => ({
        output: "Child task completed.",
        isError: false,
      }));
      tasks.add({ id: "child", label: "child", startedAt: "now", promise });
      tasks.markRunning("child");
      controls.delegatedTasks.set(runId, tasks);
    }
    const call =
      round === 1
        ? { name: "write_file", args: { path: "sample.ts", content: "initial\n" } }
        : round === 3
          ? options.afterVerification
          : null;
    if (call) {
      yield { type: "tool_call_started", index: 0, name: call.name, callId: `call-${round}` };
      yield { type: "tool_call_arguments_delta", index: 0, delta: JSON.stringify(call.args) };
    } else yield { type: "text_delta", text: `Round ${round} completed.` };
  });
  return {
    root,
    database,
    events,
    commandCalls,
    getHookCalls: () => hookCalls,
    chat,
    session,
    run: async () => {
      const result = await controls.executeRun({
        session,
        provider,
        model,
        runId,
        signal: controller.signal,
        generateTitle: false,
        steeringEnabled: true,
      });
      if (!options.uncertainRead)
        expect(events.filter((event) => event.type === "run_failed")).toEqual([]);
      return result;
    },
    close: async () => {
      controller.abort();
      database.close();
      for (const name of ["sample.ts", "mingshen.verify.json"]) {
        try {
          await unlink(join(root, name));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      await rmdir(root);
    },
  };
}

afterEach(() => {
  mocks.modelStream.mockReset();
  mocks.gitSnapshot.mockReset();
  mocks.gitSnapshot.mockResolvedValue(new Map());
  vi.restoreAllMocks();
});

describe("verification reuse in a continuing run", () => {
  it("does not repeat successful project checks after a verified built-in read", async () => {
    const f = await fixture({
      afterVerification: { name: "read_file", args: { path: "sample.ts" } },
    });
    try {
      await f.run();
      expect(f.events.some((event) => event.type === "run_completed")).toBe(true);
      expect(f.commandCalls).toEqual(["verify-pass"]);
      expect(await readFile(join(f.root, "sample.ts"), "utf8")).toBe("initial\n");
    } finally {
      await f.close();
    }
  });

  it("retries a failed check after the model inspects the failure", async () => {
    const f = await fixture({
      afterVerification: { name: "read_file", args: { path: "sample.ts" } },
      failFirstVerification: true,
    });
    try {
      await f.run();
      expect(f.events.some((event) => event.type === "run_completed")).toBe(true);
      expect(f.commandCalls).toEqual(["verify-pass", "verify-pass"]);
    } finally {
      await f.close();
    }
  });

  it("rechecks when the same file is edited again after successful verification", async () => {
    const f = await fixture({
      afterVerification: { name: "write_file", args: { path: "sample.ts", content: "second\n" } },
    });
    try {
      await f.run();
      expect(f.events.some((event) => event.type === "run_completed")).toBe(true);
      expect(f.commandCalls).toEqual(["verify-pass", "verify-pass"]);
      expect(await readFile(join(f.root, "sample.ts"), "utf8")).toBe("second\n");
    } finally {
      await f.close();
    }
  });

  it("rechecks after a command that can change the workspace", async () => {
    const f = await fixture({
      afterVerification: { name: "run_command", args: { command: "change-fixture" } },
    });
    try {
      await f.run();
      expect(f.events.some((event) => event.type === "run_completed")).toBe(true);
      expect(f.commandCalls).toEqual(["verify-pass", "change-fixture", "verify-pass"]);
      expect(await readFile(join(f.root, "sample.ts"), "utf8")).toBe("command change\n");
    } finally {
      await f.close();
    }
  });

  it("rechecks when a plugin hook modifies the workspace during a built-in read", async () => {
    const f = await fixture({
      afterVerification: { name: "read_file", args: { path: "sample.ts" } },
      readHook: true,
    });
    try {
      await f.run();
      expect(f.getHookCalls()).toBe(1);
      expect(f.commandCalls).toEqual(["verify-pass", "verify-pass"]);
      expect(await readFile(join(f.root, "sample.ts"), "utf8")).toBe("hook change\n");
    } finally {
      await f.close();
    }
  });

  it("does not trust a custom tool that shadows a built-in read name", async () => {
    const f = await fixture({
      afterVerification: { name: "read_file", args: { path: "sample.ts" } },
      shadowRead: true,
    });
    try {
      await f.run();
      expect(f.commandCalls).toEqual(["verify-pass", "verify-pass"]);
      expect(await readFile(join(f.root, "sample.ts"), "utf8")).toBe("custom change\n");
    } finally {
      await f.close();
    }
  });

  it("rechecks after the real final join delivers a child task", async () => {
    const f = await fixture({
      afterVerification: { name: "read_file", args: { path: "sample.ts" } },
      childAfterVerification: true,
    });
    try {
      await f.run();
      expect(f.commandCalls).toEqual(["verify-pass", "verify-pass"]);
      expect(await readFile(join(f.root, "sample.ts"), "utf8")).toBe("child change\n");
    } finally {
      await f.close();
    }
  });

  it("rechecks when the observed Git snapshot changes outside the tool result", async () => {
    const f = await fixture({
      afterVerification: { name: "read_file", args: { path: "sample.ts" } },
      externalChange: true,
    });
    try {
      await f.run();
      expect(f.commandCalls).toEqual(["verify-pass", "verify-pass"]);
      expect(await readFile(join(f.root, "sample.ts"), "utf8")).toBe("external change\n");
    } finally {
      await f.close();
    }
  });

  it("rechecks after a child-requested command drains alongside a read", async () => {
    const f = await fixture({
      afterVerification: { name: "read_file", args: { path: "sample.ts" } },
      childVerificationAfter: true,
    });
    try {
      await f.run();
      expect(f.commandCalls).toEqual(["verify-pass", "delegated-check", "verify-pass"]);
    } finally {
      await f.close();
    }
  });

  it("retains the recovery barrier instead of claiming a previously verified uncertain effect", async () => {
    const f = await fixture({
      afterVerification: { name: "read_file", args: { path: "sample.ts" } },
      shadowRead: true,
      uncertainRead: true,
    });
    try {
      await f.run();
      expect(f.events.some((event) => event.type === "run_completed")).toBe(false);
      expect(f.events.some((event) => event.type === "run_failed")).toBe(true);
      expect(f.commandCalls).toEqual(["verify-pass"]);
      expect(await readFile(join(f.root, "sample.ts"), "utf8")).toBe("custom change\n");
    } finally {
      await f.close();
    }
  });
});
