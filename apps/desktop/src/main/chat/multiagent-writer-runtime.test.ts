import { mkdir, mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, SessionView } from "../../shared/domain";
import { withToolOutcome } from "../../shared/tool-outcome";
import { AgentProfileService } from "../agents/agent-profile-service";
import * as runtimeLog from "../diagnostics/runtime-log";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { QuestionBroker } from "../permissions/question-broker";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import type { ToolExecutionResult } from "../tools/tool-registry";
import { CoordinationLeaseError, type FileLockService } from "../workspace/file-lock-service";
import { ChatService } from "./chat-service";
import type { ExecutionSafetyService } from "./execution-safety-service";

const databases: ReturnType<typeof openDatabase>[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const database of databases.splice(0)) database.close();
});

function successfulWrite(): ToolExecutionResult {
  return withToolOutcome({
    output: "written",
    isError: false,
    status: "success",
    effect: "confirmed",
    retryable: false,
    codes: [],
    validation: { status: "validated", source: "builtin" },
    evidence: [],
  });
}

function fixture(
  workspacePath = "C:\\Fixture",
  pluginHookService?: {
    hasExecutableHooks: ReturnType<typeof vi.fn>;
    run: ReturnType<typeof vi.fn>;
  },
) {
  const database = openDatabase(":memory:");
  databases.push(database);
  const repository = new Repository(database);
  new AgentProfileService(repository);
  const sessionOptions = {
    providerId: null,
    modelId: null,
    agentProfileId: "primary",
    workspacePath,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "full_access" as const,
    executionMode: "host" as const,
    patchOnly: false,
  };
  const parent = repository.insertSession({ ...sessionOptions, title: "Parent" });
  const child = repository.insertSession({
    ...sessionOptions,
    title: "Child",
    parentSessionId: parent.id,
  });
  const sibling = repository.insertSession({
    ...sessionOptions,
    title: "Sibling",
    parentSessionId: parent.id,
  });
  const controller = new AbortController();
  const permissions = new PermissionStore();
  const questionBroker = new QuestionBroker();
  const tools = vi.fn(
    async (
      _name: string,
      _args: Record<string, unknown>,
      _context: {
        observeFile(path: string, version: string): void;
        beforeFileWrite(path: string, version: string): Promise<void>;
      },
    ): Promise<ToolExecutionResult> => successfulWrite(),
  );
  const customTools = {
    has: vi.fn(async () => false),
    execute: vi.fn(async (): Promise<ToolExecutionResult> => successfulWrite()),
  };
  const events: ChatStreamEvent[] = [];
  const chat = new ChatService({
    repository,
    permissions,
    approvalBroker: new ApprovalBroker(),
    questionBroker,
    customToolService: customTools,
    ...(pluginHookService ? { pluginHookService } : {}),
    dockerService: { getImage: () => null },
    providerService: {},
    toolRegistry: {
      descriptors: () =>
        ["read_file", "list_files", "write_file", "exec_command", "write_stdin"].map((name) => ({
          name,
        })),
      execute: tools,
      commandSessions: () => [
        { id: "command-1", sessionId: parent.id, command: "node project.js" },
      ],
    },
    emit: (event: ChatStreamEvent) => events.push(event),
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    fileLocks: FileLockService;
    executionSafety: ExecutionSafetyService;
    activeRuns: Map<string, AbortController>;
    acceptedRunIds: Map<string, string>;
    managedCollaborators: Map<
      string,
      { parentSessionId: string; parentRunId: string; childRunId?: string; signal: AbortSignal }
    >;
    runActivatedPlugins: Map<string, Set<string>>;
    refreshRequired: Map<string, Set<string>>;
    directoryRefreshRequired: Map<string, Set<string>>;
    fileVersions: Map<string, Map<string, string>>;
    askUser(...args: unknown[]): Promise<ToolExecutionResult>;
    stopAndWait(sessionId: string): Promise<void>;
    runPluginHooks(event: string, ...args: unknown[]): Promise<void>;
    executeToolCall(input: {
      session: SessionView;
      runId: string;
      signal: AbortSignal;
      toolCall: { index: number; callId: string; name: string; arguments: string };
      onOutcomeSettled?: (result: ToolExecutionResult) => void;
    }): Promise<ToolExecutionResult>;
  };
  for (const [session, runId] of [
    [parent, "parent-run"],
    [child, "child-run"],
    [sibling, "sibling-run"],
  ] as const) {
    internal.activeRuns.set(session.id, controller);
    internal.acceptedRunIds.set(session.id, runId);
    internal.executionSafety.begin(session.id, runId);
  }
  for (const [session, runId] of [
    [child, "child-run"],
    [sibling, "sibling-run"],
  ] as const)
    internal.managedCollaborators.set(session.id, {
      parentSessionId: parent.id,
      parentRunId: "parent-run",
      childRunId: runId,
      signal: controller.signal,
    });
  const ask = vi.spyOn(internal, "askUser").mockResolvedValue({
    output: JSON.stringify({ answers: [{ selected_options: ["保留原 Agent"] }] }),
    isError: false,
  });
  const stop = vi.spyOn(internal, "stopAndWait").mockResolvedValue();
  const call = (
    session: SessionView,
    runId: string,
    name: string,
    args: Record<string, unknown>,
    callId = `${name}-call`,
    onOutcomeSettled?: (result: ToolExecutionResult) => void,
  ) =>
    internal.executeToolCall({
      session,
      runId,
      signal: controller.signal,
      toolCall: { index: 0, callId, name, arguments: JSON.stringify(args) },
      ...(onOutcomeSettled ? { onOutcomeSettled } : {}),
    });
  return {
    repository,
    parent,
    child,
    sibling,
    controller,
    questionBroker,
    internal,
    ask,
    stop,
    tools,
    customTools,
    events,
    call,
  };
}

describe("cooperating Agent workspace writers", () => {
  it.each(["parent", "sibling"] as const)(
    "waits for the %s writer, rejects stale arguments, and resumes after a fresh read",
    async (holderName) => {
      const f = fixture();
      const holder = f[holderName];
      const holderRun = holderName === "parent" ? "parent-run" : "sibling-run";
      const path = resolve(f.parent.workspacePath as string, "shared.txt");
      const release = await f.internal.fileLocks.acquire(
        [path],
        false,
        { sessionId: holder.id, runId: holderRun, label: holder.title, toolCallId: "held" },
        f.controller.signal,
        async () => false,
      );
      const wait = vi.spyOn(f.internal.fileLocks, "waitForRelease");
      try {
        const attempt = f.call(f.child, "child-run", "write_file", {
          path: "shared.txt",
          content: "stale draft",
        });
        await vi.waitFor(() => expect(wait).toHaveBeenCalledOnce(), { interval: 5 });
        release();
        const result = await attempt;
        expect(result).toMatchObject({
          isError: false,
          outcome: {
            status: "partial",
            effect: "none",
            codes: expect.arrayContaining(["COORDINATION_REFRESH_REQUIRED"]),
          },
        });
        expect(f.tools).not.toHaveBeenCalled();
        expect(f.ask).not.toHaveBeenCalled();
        expect(f.stop).not.toHaveBeenCalled();
        expect(f.internal.refreshRequired.get("child-run")?.has(path.toLowerCase())).toBe(true);

        const blocked = await f.call(f.child, "child-run", "write_file", {
          path: "shared.txt",
          content: "stale draft",
        });
        expect(blocked.output).toContain("FRESH_READ_REQUIRED");
        expect(f.tools).not.toHaveBeenCalled();
        await f.call(f.child, "child-run", "read_file", { path: "shared.txt" }, "fresh-read");
        const retry = await f.call(
          f.child,
          "child-run",
          "write_file",
          { path: "shared.txt", content: "updated draft" },
          "fresh-write",
        );
        expect(retry.isError, retry.output).toBe(false);
        expect(f.tools).toHaveBeenCalledTimes(2);
      } finally {
        release();
        f.internal.fileLocks.releaseRun("child-run");
      }
    },
  );

  it("returns a recoverable busy outcome without stopping the holder", async () => {
    const f = fixture();
    const path = resolve(f.parent.workspacePath as string, "shared.txt");
    const release = await f.internal.fileLocks.acquire(
      [path],
      false,
      { sessionId: f.parent.id, runId: "parent-run", label: f.parent.title },
      f.controller.signal,
      async () => false,
    );
    vi.spyOn(f.internal.fileLocks, "waitForRelease").mockResolvedValue(false);
    try {
      const result = await f.call(f.child, "child-run", "write_file", {
        path: "shared.txt",
        content: "not applied",
      });
      expect(result).toMatchObject({
        isError: false,
        outcome: {
          status: "partial",
          effect: "none",
          codes: expect.arrayContaining(["COORDINATION_WRITER_BUSY"]),
        },
      });
      expect(f.internal.fileLocks.hasRun("parent-run")).toBe(true);
      expect(f.tools).not.toHaveBeenCalled();
      expect(f.ask).not.toHaveBeenCalled();
      expect(f.stop).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });

  it("continues asking the user for an unrelated writer even in the same folder", async () => {
    const f = fixture();
    const release = await f.internal.fileLocks.acquire(
      [resolve(f.parent.workspacePath as string, "shared.txt")],
      false,
      { sessionId: f.sibling.id, runId: "older-unrelated-run", label: "Unrelated run" },
      f.controller.signal,
      async () => false,
    );
    try {
      const result = await f.call(f.child, "child-run", "write_file", {
        path: "shared.txt",
        content: "blocked",
      });
      expect(result.isError).toBe(true);
      expect(result.output).toContain("Writer retained");
      expect(f.ask).toHaveBeenCalledOnce();
      expect(f.stop).not.toHaveBeenCalled();
      expect(f.tools).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });

  it("holds a successful write until settlement and releases only that tool call", async () => {
    const f = fixture();
    const releaseOther = await f.internal.fileLocks.acquire(
      [resolve(f.parent.workspacePath as string, "other.txt")],
      false,
      {
        sessionId: f.parent.id,
        runId: "parent-run",
        label: f.parent.title,
        toolCallId: "another-call",
      },
      f.controller.signal,
      async () => false,
    );
    try {
      const settled = vi.fn(() => {
        expect(
          f.internal.fileLocks.hasUnscopedRunLease("parent-run", new Set(["another-call"])),
        ).toBe(true);
      });
      const result = await f.call(
        f.parent,
        "parent-run",
        "write_file",
        { path: "shared.txt", content: "write" },
        "write-call",
        settled,
      );
      expect(result.isError, result.output).toBe(false);
      expect(settled).toHaveBeenCalledOnce();
      expect(f.internal.fileLocks.hasRun("parent-run")).toBe(true);
      expect(
        f.internal.fileLocks.hasUnscopedRunLease("parent-run", new Set(["another-call"])),
      ).toBe(false);
      const acquire = await f.internal.fileLocks.acquire(
        [resolve(f.parent.workspacePath as string, "shared.txt")],
        false,
        { sessionId: f.child.id, runId: "child-run", label: f.child.title },
        f.controller.signal,
        async () => false,
      );
      acquire();
    } finally {
      releaseOther();
      f.internal.fileLocks.releaseRun("parent-run");
    }
  });

  it("retains the lease and recovery barrier if checkpoint settlement fails", async () => {
    const f = fixture();
    try {
      const result = await f.call(
        f.parent,
        "parent-run",
        "write_file",
        { path: "shared.txt", content: "write" },
        "write-call",
        () => {
          throw new Error("fixture settlement failure");
        },
      );
      expect(result.output).toContain("TOOL_OUTCOME_SETTLEMENT_FAILED");
      expect(result.outcome).toMatchObject({ effect: "uncertain" });
      expect(f.internal.fileLocks.hasRun("parent-run")).toBe(true);
      expect(f.internal.executionSafety.inspect("parent-run")?.resolved).toBe(false);
    } finally {
      f.internal.fileLocks.releaseRun("parent-run");
    }
  });

  it("keeps a running command's directory lease after the initial tool result", async () => {
    const f = fixture();
    f.tools.mockResolvedValue({
      ...successfulWrite(),
      commandSession: { id: "command-1", running: true },
    });
    try {
      const result = await f.call(f.parent, "parent-run", "exec_command", {
        command: "node change-project.js",
      });
      expect(result.commandSession).toMatchObject({ id: "command-1", running: true });
      expect(f.internal.fileLocks.hasRun("parent-run")).toBe(true);
      await expect(
        f.internal.fileLocks.acquire(
          [resolve(f.parent.workspacePath as string, "shared.txt")],
          false,
          { sessionId: f.child.id, runId: "child-run", label: f.child.title },
          f.controller.signal,
          async () => false,
        ),
      ).rejects.toThrow("Writer retained");
    } finally {
      f.internal.fileLocks.releaseRun("parent-run");
    }
  });

  it("lets cooperating Agents write different files without waiting", async () => {
    const f = fixture();
    const release = await f.internal.fileLocks.acquire(
      [resolve(f.parent.workspacePath as string, "x.txt")],
      false,
      { sessionId: f.parent.id, runId: "parent-run", label: f.parent.title },
      f.controller.signal,
      async () => false,
    );
    const wait = vi.spyOn(f.internal.fileLocks, "waitForRelease");
    try {
      const result = await f.call(f.child, "child-run", "write_file", {
        path: "y.txt",
        content: "independent",
      });
      expect(result.isError, result.output).toBe(false);
      expect(f.tools).toHaveBeenCalledOnce();
      expect(wait).not.toHaveBeenCalled();
      expect(f.ask).not.toHaveBeenCalled();
      expect(f.internal.fileLocks.hasRun("parent-run")).toBe(true);
    } finally {
      release();
      f.internal.fileLocks.releaseRun("child-run");
    }
  });

  it("requests a fresh read without asking the user when a collaborator's observed file changed", async () => {
    const f = fixture();
    const path = resolve(f.parent.workspacePath as string, "shared.txt");
    let written = false;
    f.tools.mockImplementation(async (name, _args, context) => {
      if (name === "read_file") context.observeFile(path, "initial-hash");
      if (name === "write_file") {
        await context.beforeFileWrite(path, "changed-hash");
        written = true;
      }
      return successfulWrite();
    });
    try {
      await f.call(f.child, "child-run", "read_file", { path: "shared.txt" });
      const result = await f.call(f.child, "child-run", "write_file", {
        path: "shared.txt",
        content: "stale",
      });
      expect(result.output).toContain("EXTERNAL_FILE_CHANGED");
      expect(written).toBe(false);
      expect(f.ask).not.toHaveBeenCalled();
      expect(f.stop).not.toHaveBeenCalled();
      expect(f.internal.refreshRequired.get("child-run")?.has(path.toLowerCase())).toBe(true);
      const retry = await f.call(f.child, "child-run", "write_file", {
        path: "shared.txt",
        content: "stale",
      });
      expect(retry.output).toContain("FRESH_READ_REQUIRED");
    } finally {
      f.internal.fileLocks.releaseRun("child-run");
    }
  });

  it("only clears a missing file after its real parent directory is inspected and blocks a later competing creation", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "mingshen-writer-"));
    const existing = join(workspace, "existing.txt");
    const missing = join(workspace, "missing.txt");
    const subdirectory = join(workspace, "sub");
    await mkdir(subdirectory);
    await writeFile(existing, "existing");
    const f = fixture(workspace);
    let written = false;
    f.tools.mockImplementation(async (name, _args, context) => {
      if (name === "write_file") {
        await context.beforeFileWrite(missing, "new-file-hash");
        written = true;
      }
      return { output: "listed", isError: false };
    });
    const required = new Set([existing.toLowerCase(), missing.toLowerCase()]);
    f.internal.refreshRequired.set("child-run", required);
    try {
      await f.call(f.child, "child-run", "list_files", { path: "sub" }, "wrong-directory");
      expect(required.has(missing.toLowerCase())).toBe(true);
      await f.call(f.child, "child-run", "list_files", { path: "." }, "parent-directory");
      expect(required.has(existing.toLowerCase())).toBe(true);
      expect(required.has(missing.toLowerCase())).toBe(false);
      expect(f.internal.fileVersions.get("child-run")?.get(missing.toLowerCase())).toBe("missing");

      await writeFile(missing, "created by another writer");
      const result = await f.call(f.child, "child-run", "write_file", {
        path: "missing.txt",
        content: "stale new file",
      });
      expect(result.output).toContain("EXTERNAL_FILE_CHANGED");
      expect(written).toBe(false);
      expect(f.ask).not.toHaveBeenCalled();
      expect(required.has(existing.toLowerCase())).toBe(true);
    } finally {
      f.internal.fileLocks.releaseRun("child-run");
      await unlink(existing);
      await unlink(missing).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      await rmdir(subdirectory);
      await rmdir(workspace);
    }
  });

  it("does not exhaust the failure guard while several different files are busy", async () => {
    const f = fixture();
    const release = await f.internal.fileLocks.acquire(
      [f.parent.workspacePath as string],
      true,
      { sessionId: f.parent.id, runId: "parent-run", label: f.parent.title },
      f.controller.signal,
      async () => false,
    );
    vi.spyOn(f.internal.fileLocks, "waitForRelease").mockResolvedValue(false);
    try {
      for (let index = 0; index < 14; index++) {
        const result = await f.call(
          f.child,
          "child-run",
          "write_file",
          { path: `busy-${index}.txt`, content: "not written" },
          `busy-${index}`,
        );
        expect(result.output).not.toContain("TOOL_FAILURE_LIMIT");
        expect(result.outcome?.codes).toContain("COORDINATION_WRITER_BUSY");
        expect(result.outcome?.effect).toBe("none");
      }
      expect(f.tools).not.toHaveBeenCalled();
      expect(f.ask).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });

  it("does not execute a writable extension while a cooperating writer holds a file", async () => {
    const f = fixture();
    f.customTools.has.mockResolvedValue(true);
    const release = await f.internal.fileLocks.acquire(
      [resolve(f.parent.workspacePath as string, "shared.txt")],
      false,
      { sessionId: f.child.id, runId: "child-run", label: f.child.title },
      f.controller.signal,
      async () => false,
    );
    vi.spyOn(f.internal.fileLocks, "waitForRelease").mockResolvedValue(false);
    try {
      const result = await f.call(f.parent, "parent-run", "fixture_extension", {});
      expect(result).toMatchObject({
        isError: false,
        outcome: {
          status: "partial",
          effect: "none",
          codes: expect.arrayContaining(["COORDINATION_WRITER_BUSY"]),
        },
      });
      expect(f.customTools.execute).not.toHaveBeenCalled();
      expect(f.ask).not.toHaveBeenCalled();
      expect(f.stop).not.toHaveBeenCalled();
      expect(
        f.internal.directoryRefreshRequired
          .get("parent-run")
          ?.has(resolve(f.parent.workspacePath as string).toLowerCase()),
      ).toBe(true);
    } finally {
      release();
    }
  });

  it("does not run the tool or PostToolUse after a busy PreToolUse hook", async () => {
    const f = fixture();
    const conflict = {
      path: resolve(f.parent.workspacePath as string),
      owner: { sessionId: f.parent.id, runId: "parent-run", label: f.parent.title },
      contender: { sessionId: f.child.id, runId: "child-run", label: f.child.title },
    };
    const hooks = vi.spyOn(f.internal, "runPluginHooks").mockImplementation(async (event) => {
      if (event === "PreToolUse") throw new CoordinationLeaseError(conflict, false);
    });
    const result = await f.call(f.child, "child-run", "write_file", {
      path: "shared.txt",
      content: "not written",
    });
    expect(result.outcome?.codes).toContain("COORDINATION_WRITER_BUSY");
    expect(f.tools).not.toHaveBeenCalled();
    expect(hooks.mock.calls.map((call) => call[0])).toEqual(["PreToolUse"]);
    expect(f.ask).not.toHaveBeenCalled();
  });

  it("preserves a settled tool result when PostToolUse cannot acquire a collaborator lease", async () => {
    const f = fixture();
    const errorLog = vi.spyOn(runtimeLog, "recordRuntimeError");
    const conflict = {
      path: resolve(f.parent.workspacePath as string),
      owner: { sessionId: f.child.id, runId: "child-run", label: f.child.title },
      contender: { sessionId: f.parent.id, runId: "parent-run", label: f.parent.title },
    };
    vi.spyOn(f.internal, "runPluginHooks").mockImplementation(async (event) => {
      if (event === "PostToolUse") throw new CoordinationLeaseError(conflict, false);
    });
    const settled = vi.fn();
    const result = await f.call(
      f.parent,
      "parent-run",
      "write_file",
      { path: "written.txt", content: "result" },
      "settled-write",
      settled,
    );
    expect(settled).toHaveBeenCalledOnce();
    expect(f.tools).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      isError: false,
      outcome: {
        status: "success",
        effect: "confirmed",
        validation: { status: "validated", source: "builtin" },
        codes: expect.arrayContaining(["POST_TOOL_USE_HOOK_NOT_EXECUTED"]),
      },
    });
    expect(result.output).toContain("POST_TOOL_USE_HOOK_NOT_EXECUTED");
    expect(result.output).toContain("COORDINATION_WRITER_BUSY");
    expect(result.output).not.toContain("POST_TOOL_USE_HOOK_FAILED");
    expect(
      f.events.some(
        (event) =>
          event.type === "activity" &&
          event.activity.title === "PostToolUse Hook 暂未执行" &&
          event.activity.detail.includes("COORDINATION_WRITER_BUSY"),
      ),
    ).toBe(true);
    expect(errorLog.mock.calls.some(([source]) => source === "plugin.postToolUse")).toBe(false);
    expect(f.internal.executionSafety.inspect("parent-run")?.resolved).toBe(true);
    expect(f.internal.fileLocks.hasRun("parent-run")).toBe(false);
  });

  it("runs a read during a sibling write when the active plugin has no executable hooks", async () => {
    const plugin = { hasExecutableHooks: vi.fn(async (_event: string) => false), run: vi.fn() };
    const f = fixture("C:\\Fixture", plugin);
    f.repository.insertExtension({
      id: "no-hooks-plugin",
      type: "plugin",
      name: "No hooks",
      description: "Preflight test",
      sourcePath: "C:\\Fixture",
      installedPath: "C:\\Fixture",
      manifestJson: "{}",
      contentHash: "no-hooks-test",
    });
    f.internal.runActivatedPlugins.set("parent-run", new Set(["no-hooks-plugin"]));
    const release = await f.internal.fileLocks.acquire(
      [resolve(f.parent.workspacePath as string, "shared.txt")],
      false,
      { sessionId: f.child.id, runId: "child-run", label: f.child.title },
      f.controller.signal,
      async () => false,
    );
    try {
      const result = await f.call(f.parent, "parent-run", "read_file", { path: "shared.txt" });
      expect(result.isError, result.output).toBe(false);
      expect(plugin.hasExecutableHooks.mock.calls.map(([event]) => event)).toEqual([
        "PreToolUse",
        "PostToolUse",
      ]);
      expect(plugin.run).not.toHaveBeenCalled();
      expect(f.tools).toHaveBeenCalledOnce();
      expect(f.ask).not.toHaveBeenCalled();
      expect(f.internal.executionSafety.inspect("parent-run")?.resolved).toBe(true);
    } finally {
      release();
    }
  });

  it.each([false, true])(
    "settles a completed background command before releasing its directory lease (settlement failure: %s)",
    async (failSettlement) => {
      const f = fixture();
      f.tools
        .mockResolvedValueOnce({
          ...successfulWrite(),
          commandSession: { id: "command-1", running: true },
        })
        .mockResolvedValueOnce({
          ...successfulWrite(),
          commandSession: { id: "command-1", running: false },
        });
      try {
        await f.call(f.parent, "parent-run", "exec_command", { command: "node project.js" });
        expect(f.internal.fileLocks.hasRun("parent-run")).toBe(true);
        const settlement = vi.fn(() => {
          expect(f.internal.fileLocks.hasRun("parent-run")).toBe(true);
          if (failSettlement) throw new Error("fixture settlement failure");
        });
        const result = await f.call(
          f.parent,
          "parent-run",
          "write_stdin",
          { session_id: "command-1", chars: "" },
          "poll-command",
          settlement,
        );
        expect(settlement).toHaveBeenCalledOnce();
        expect(f.internal.fileLocks.hasRun("parent-run"), JSON.stringify(result)).toBe(
          failSettlement,
        );
        if (failSettlement) {
          expect(result.output).toContain("TOOL_OUTCOME_SETTLEMENT_FAILED");
          expect(result.outcome?.effect, JSON.stringify(result)).toBe("uncertain");
        } else expect(result.isError, result.output).toBe(false);
      } finally {
        f.internal.fileLocks.releaseRun("parent-run");
      }
    },
  );

  it("recovers the original command lease after a completed poll fails checkpoint settlement", async () => {
    const f = fixture();
    f.ask.mockRestore();
    f.tools
      .mockResolvedValueOnce({
        ...successfulWrite(),
        commandSession: { id: "command-1", running: true },
      })
      .mockResolvedValueOnce({
        ...successfulWrite(),
        commandSession: { id: "command-1", running: false },
      });
    try {
      await f.call(
        f.parent,
        "parent-run",
        "exec_command",
        { command: "node project.js" },
        "original-exec",
      );
      const poll = await f.call(
        f.parent,
        "parent-run",
        "write_stdin",
        { session_id: "command-1", chars: "" },
        "failed-poll",
        () => {
          throw new Error("fixture settlement failure");
        },
      );
      expect(poll.output).toContain("TOOL_OUTCOME_SETTLEMENT_FAILED");
      expect(f.internal.executionSafety.inspect("parent-run")?.uncertain).toEqual(
        expect.arrayContaining(["original-exec", "failed-poll"]),
      );
      expect(f.internal.fileLocks.hasRun("parent-run")).toBe(true);

      const inspected = await f.call(
        f.parent,
        "parent-run",
        "read_file",
        { path: "state.txt" },
        "recovery-read",
      );
      expect(inspected.isError, inspected.output).toBe(false);
      expect(inspected.output).toContain("RECOVERY_INSPECTION_EVIDENCE");
      f.internal.activeRuns.delete(f.child.id);
      f.internal.activeRuns.delete(f.sibling.id);
      f.internal.managedCollaborators.delete(f.child.id);
      f.internal.managedCollaborators.delete(f.sibling.id);
      const pending = f.call(
        f.parent,
        "parent-run",
        "resolve_interrupted",
        { summary: "Checked the command and current workspace state." },
        "confirm-recovery",
      );
      const confirmation = await Promise.race([
        pending.then((result) => ({ result })),
        vi
          .waitFor(() => expect(f.questionBroker.list()).toHaveLength(1))
          .then(() => ({
            request: true,
          })),
      ]);
      expect(confirmation).toEqual({ request: true });
      const request = f.questionBroker.list()[0];
      expect(request).toMatchObject({ sessionId: f.parent.id, kind: "recovery" });
      f.questionBroker.answer({
        questionId: request?.id as string,
        answers: [{ id: "recovery", selectedOptions: ["继续执行"], otherText: "" }],
      });
      const recovered = await pending;
      expect(recovered.isError, recovered.output).toBe(false);
      expect(f.internal.fileLocks.hasRun("parent-run")).toBe(false);
      expect(f.internal.executionSafety.inspect("parent-run")?.resolved).toBe(true);

      const peerLease = await f.internal.fileLocks.acquire(
        [resolve(f.parent.workspacePath as string, "shared.txt")],
        false,
        { sessionId: f.child.id, runId: "child-run", label: f.child.title },
        f.controller.signal,
        async () => false,
      );
      peerLease();
    } finally {
      f.internal.fileLocks.releaseRun("parent-run");
      f.internal.fileLocks.releaseRun("child-run");
    }
  });
});
