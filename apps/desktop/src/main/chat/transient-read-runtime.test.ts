import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionView } from "../../shared/domain";
import { AgentProfileService } from "../agents/agent-profile-service";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { type ToolExecutionResult, ToolRegistry } from "../tools/tool-registry";
import { ChatService } from "./chat-service";
import type { ExecutionSafetyService } from "./execution-safety-service";
import type { RunPhaseTracker } from "./run-phase-tracker";

const io = vi.hoisted(() => ({ path: "", errors: [] as string[], reads: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: async (...args: unknown[]) => {
      if (args[0] === io.path) {
        io.reads++;
        const code = io.errors.shift();
        if (code) throw Object.assign(new Error(`fixture ${code}`), { code });
      }
      return await (actual.readFile as unknown as (...args: unknown[]) => Promise<Buffer>)(...args);
    },
  };
});

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  io.path = "";
  io.errors = [];
  io.reads = 0;
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "mingshen-live-read-retry-"));
  io.path = join(root, "state.txt");
  await writeFile(io.path, "current state");
  const database = openDatabase(":memory:");
  cleanups.push(async () => {
    database.close();
    const parent = resolve(await realpath(tmpdir()));
    const target = resolve(await realpath(root));
    if (!target.toLowerCase().startsWith(`${parent}${sep}`.toLowerCase()))
      throw new Error("Temporary fixture escaped its parent directory.");
    await rm(target, { recursive: true, force: true });
  });
  const repository = new Repository(database);
  new AgentProfileService(repository);
  const session = repository.insertSession({
    title: "Live read retry fixture",
    providerId: null,
    modelId: null,
    agentProfileId: "primary",
    workspacePath: root,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "full_access",
    executionMode: "host",
    patchOnly: false,
  });
  const registry = new ToolRegistry();
  const execute = vi.spyOn(registry, "execute");
  const chat = new ChatService({
    repository,
    permissions: new PermissionStore(),
    approvalBroker: new ApprovalBroker(),
    toolRegistry: registry,
    customToolService: { has: async () => false },
    dockerService: { getImage: () => null },
    mcpService: { toolDefinitions: async () => [] },
    emit: () => undefined,
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    activeRuns: Map<string, AbortController>;
    acceptedRunIds: Map<string, string>;
    runPhases: RunPhaseTracker;
    executionSafety: ExecutionSafetyService;
    executeToolCall(input: {
      session: SessionView;
      runId: string;
      signal: AbortSignal;
      toolCall: { name: string; arguments: string; callId: string; index: number };
    }): Promise<ToolExecutionResult>;
    runPluginHooks(
      event: string,
      session: SessionView,
      runId: string,
      signal: AbortSignal,
      context: unknown,
      onStarted?: () => void,
    ): Promise<void>;
  };
  const hooks = vi
    .spyOn(internal, "runPluginHooks")
    .mockImplementation(async (_event, _session, _runId, _signal, _context, onStarted) => {
      onStarted?.();
    });
  const controller = new AbortController();
  internal.activeRuns.set(session.id, controller);
  internal.acceptedRunIds.set(session.id, "live-run");
  const phase = internal.runPhases.begin("live-run");
  internal.executionSafety.begin(session.id, "live-run");
  const message = repository.appendMessage({
    sessionId: session.id,
    role: "assistant",
    parts: [
      {
        type: "tool_call",
        callId: "read-call",
        name: "read_file",
        arguments: '{"path":"state.txt"}',
        status: "pending",
      },
    ],
  });
  repository.toolDispatch.enqueue(message, "live-run");
  return {
    repository,
    session,
    controller,
    internal,
    hooks,
    execute,
    phase,
    message,
    retries: () =>
      repository
        .listTrajectory(session.id, "live-run")
        .filter((event) => event.type === "tool_read_retry"),
    call: () =>
      internal.executeToolCall({
        session,
        runId: "live-run",
        signal: controller.signal,
        toolCall: {
          name: "read_file",
          arguments: '{"path":"state.txt"}',
          callId: "read-call",
          index: 0,
        },
      }),
  };
}

describe("same-live-run transient reads", () => {
  it("durably records bounded retries without replaying the tool or its hooks", async () => {
    const f = await fixture();
    io.errors = ["EBUSY", "EAGAIN"];
    const result = await f.call();
    expect(result.isError).toBe(false);
    expect(result.output).toContain("current state");
    expect(io.reads).toBe(3);
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.hooks.mock.calls.map(([event]) => event)).toEqual(["PreToolUse", "PostToolUse"]);
    expect(f.retries().map((event) => event.payload)).toEqual([
      expect.objectContaining({
        callId: "read-call",
        source: "builtin",
        status: "failed",
        effect: "none",
        retryable: true,
        code: "EBUSY",
        attempt: 1,
        delayMs: 75,
      }),
      expect.objectContaining({ code: "EAGAIN", attempt: 2, delayMs: 150 }),
    ]);
    // Retrying a proven local read never erases the separate Hook crash barrier.
    expect(
      f.repository.toolDispatch.recover(f.session.id, f.message.seq, "read-call", "read_file")
        .outcome,
    ).toMatchObject({ effect: "uncertain", retryable: false, codes: ["HOOK_OUTCOME_UNKNOWN"] });
  });

  it.each(["accepted", "controller", "phase"])(
    "does not grant retry capability without the live %s identity",
    async (identity) => {
      const f = await fixture();
      if (identity === "accepted") f.internal.acceptedRunIds.delete(f.session.id);
      if (identity === "controller") f.internal.activeRuns.delete(f.session.id);
      if (identity === "phase") f.phase.finish();
      io.errors = ["EBUSY"];
      expect((await f.call()).isError).toBe(true);
      expect(io.reads).toBe(1);
      expect(f.retries()).toHaveLength(0);
    },
  );

  it("stops before a retry when the durable scheduling record fails", async () => {
    const f = await fixture();
    const append = f.repository.appendTrajectoryEvent.bind(f.repository);
    vi.spyOn(f.repository, "appendTrajectoryEvent").mockImplementation((event) => {
      if (event.type === "tool_read_retry") throw new Error("fixture audit unavailable");
      return append(event);
    });
    io.errors = ["EAGAIN"];
    const result = await f.call();
    expect(result.output).toContain("fixture audit unavailable");
    expect(result.outcome).toMatchObject({ effect: "none", isError: true });
    expect(io.reads).toBe(1);
    expect(f.retries()).toHaveLength(0);
  });

  it.each(["cancel", "replace", "permissions"])(
    "does not perform the delayed read after %s",
    async (change) => {
      const f = await fixture();
      const append = f.repository.appendTrajectoryEvent.bind(f.repository);
      vi.spyOn(f.repository, "appendTrajectoryEvent").mockImplementation((event) => {
        const result = append(event);
        if (event.type === "tool_read_retry") {
          if (change === "cancel") f.controller.abort();
          if (change === "replace") f.internal.activeRuns.set(f.session.id, new AbortController());
          if (change === "permissions")
            f.repository.updateSession(f.session.id, { permissionMode: "request_approval" });
        }
        return result;
      });
      io.errors = ["EBUSY"];
      const result = await f.call();
      expect(result.isError).toBe(true);
      expect(io.reads).toBe(1);
      expect(f.execute).toHaveBeenCalledOnce();
      expect(f.retries()).toHaveLength(1);
      if (change !== "cancel") expect(result.output).toContain("READ_RETRY_SCOPE_CHANGED");
    },
  );
});
