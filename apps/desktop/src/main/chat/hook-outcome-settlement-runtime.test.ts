import { mkdir, mkdtemp, readFile, rmdir, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, SessionView } from "../../shared/domain";
import { AgentProfileService } from "../agents/agent-profile-service";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { QuestionBroker } from "../permissions/question-broker";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { ToolRegistry } from "../tools/tool-registry";
import type { FileLockService } from "../workspace/file-lock-service";
import { ChatService } from "./chat-service";
import type { ExecutionSafetyService } from "./execution-safety-service";

const mocks = vi.hoisted(() => ({
  gitSnapshot: vi.fn(async () => new Map()),
}));
vi.mock("../workspace/change-tracker", async (original) => ({
  ...(await original<typeof import("../workspace/change-tracker")>()),
  snapshotWorkspaceChanges: mocks.gitSnapshot,
}));

const fixtures: Array<{ root: string; database: ReturnType<typeof openDatabase> }> = [];

async function fixture(hasHooks: boolean) {
  const root = await mkdtemp(join(tmpdir(), "mingshen-hook-settlement-"));
  const database = openDatabase(":memory:");
  fixtures.push({ root, database });
  const workspace = join(root, "workspace");
  const nested = join(workspace, "nested");
  const unrelated = join(root, "unrelated");
  await mkdir(workspace);
  await mkdir(nested);
  await mkdir(unrelated);
  await writeFile(join(workspace, "sample.txt"), "unchanged\n");
  await writeFile(join(unrelated, "sample.txt"), "independent\n");
  const repository = new Repository(database);
  new AgentProfileService(repository);
  const session = (workspacePath: string, title: string) =>
    repository.insertSession({
      title,
      providerId: null,
      modelId: null,
      agentProfileId: "primary",
      workspacePath,
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "full_access",
      executionMode: "host",
      patchOnly: false,
    });
  const owner = session(workspace, "Hook owner");
  const sameWorkspace = session(workspace, "Second session");
  const nestedWorkspace = session(nested, "Nested session");
  const parentWorkspace = session(root, "Parent directory session");
  const unrelatedWorkspace = session(unrelated, "Unrelated session");
  const signal = new AbortController().signal;
  const snapshot = vi.fn(async () => {});
  const execute = vi.fn(async (...args: unknown[]) => {
    const options = args[7] as { beforeEffect: () => Promise<void> };
    await options.beforeEffect();
    return [
      {
        event: "PreToolUse",
        extensionId: "plugin",
        extensionName: "Fixture plugin",
        status: "failed" as const,
        detail: "Hook cleanup could not be confirmed.",
        outcome: {
          output: "Hook cleanup could not be confirmed.",
          isError: true,
          status: "failed" as const,
          effect: "uncertain" as const,
          retryable: false,
          codes: ["CLEANUP_UNCONFIRMED"],
          validation: { status: "validated" as const, source: "builtin" as const },
          evidence: [],
        },
      },
    ];
  });
  const plugin = { hasExecutableHooks: vi.fn(async () => hasHooks), run: execute };
  const tools = new ToolRegistry(undefined);
  const toolExecute = vi.spyOn(tools, "execute");
  const events: ChatStreamEvent[] = [];
  const questions = new QuestionBroker();
  const chat = new ChatService({
    repository,
    permissions: new PermissionStore(),
    approvalBroker: new ApprovalBroker(),
    questionBroker: questions,
    snapshotService: { create: snapshot, createFileCheckpoint: vi.fn(async () => {}) },
    pluginHookService: plugin,
    toolRegistry: tools,
    customToolService: { has: async () => false },
    dockerService: { getImage: () => null },
    mcpService: { list: () => [] },
    providerService: {},
    emit: (event: ChatStreamEvent) => events.push(event),
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    fileLocks: FileLockService;
    executionSafety: ExecutionSafetyService;
    pendingWorkspaceBarriers: Map<
      string,
      Map<string, { session: SessionView; canonicalPath: string | null }>
    >;
    workspacePreparations: Map<string, { session: SessionView; signal: AbortSignal }>;
    runActivatedPlugins: Map<string, Set<string>>;
    workspaceBarrierKey(session: SessionView): string | null;
    retainWorkspaceBarrier(session: SessionView, runId: string): void;
    runPluginHooks(
      event: string,
      session: SessionView,
      runId: string,
      signal: AbortSignal,
      context?: Record<string, unknown>,
    ): Promise<void>;
    executeToolCall(input: {
      session: SessionView;
      runId: string;
      signal: AbortSignal;
      toolCall: { index: number; callId: string; name: string; arguments: string };
    }): Promise<{ output: string; isError: boolean }>;
  };
  repository.insertExtension({
    id: "plugin",
    type: "plugin",
    name: "Fixture plugin",
    description: "Hook settlement fixture",
    sourcePath: root,
    installedPath: root,
    manifestJson: "{}",
    contentHash: "hook-settlement",
  });
  for (const [current, runId] of [
    [owner, "owner-run"],
    [sameWorkspace, "same-run"],
    [nestedWorkspace, "nested-run"],
    [parentWorkspace, "parent-run"],
    [unrelatedWorkspace, "unrelated-run"],
  ] as const) {
    internal.executionSafety.begin(current.id, runId);
    internal.workspacePreparations.set(runId, { session: current, signal });
  }
  internal.runActivatedPlugins.set("owner-run", new Set(["plugin"]));
  const key = internal.workspaceBarrierKey(owner);
  if (!key) throw new Error("Fixture workspace barrier key missing");
  const call = (current: SessionView, runId: string, name: string, args: object) =>
    internal.executeToolCall({
      session: current,
      runId,
      signal,
      toolCall: {
        index: 0,
        callId: `${runId}-${name}`,
        name,
        arguments: JSON.stringify(args),
      },
    });
  const write = (current: SessionView, runId: string) =>
    call(current, runId, "write_file", { path: "sample.txt", content: "overwritten\n" });
  return {
    root,
    workspace,
    repository,
    owner,
    sameWorkspace,
    nestedWorkspace,
    parentWorkspace,
    unrelatedWorkspace,
    signal,
    snapshot,
    plugin,
    toolExecute,
    events,
    chat,
    questions,
    internal,
    key,
    call,
    write,
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  mocks.gitSnapshot.mockReset();
  mocks.gitSnapshot.mockResolvedValue(new Map());
  for (const { root, database } of fixtures.splice(0)) {
    database.close();
    await unlink(join(root, "workspace", "sample.txt"));
    await unlink(join(root, "unrelated", "sample.txt"));
    await rmdir(join(root, "workspace", "nested"));
    await rmdir(join(root, "workspace"));
    await rmdir(join(root, "unrelated"));
    await rmdir(root);
  }
});

describe("plugin Hook outcome settlement with real workspace leases", () => {
  it.each([true, false])("settles before releasing the lease (call ID=%s)", async (hasCallId) => {
    const f = await fixture(true);
    const originalAcquire = f.internal.fileLocks.acquire.bind(f.internal.fileLocks);
    const released: Array<{
      held: boolean;
      barrier: unknown;
      resolved: unknown;
      recovery: unknown;
    }> = [];
    const acquire = vi
      .spyOn(f.internal.fileLocks, "acquire")
      .mockImplementation(async (...args) => {
        const release = await originalAcquire(...args);
        return () => {
          released.push({
            held: f.internal.fileLocks.hasRun("owner-run"),
            barrier: f.repository.getSetting(f.key),
            resolved: f.internal.executionSafety.inspect("owner-run")?.resolved,
            recovery: f.repository.getSetting(`workbench.recovery.${f.owner.id}`),
          });
          release();
        };
      });

    await f.internal.runPluginHooks("PreToolUse", f.owner, "owner-run", f.signal, {
      ...(hasCallId ? { toolCallId: "hooked-call" } : {}),
      toolName: "write_file",
    });

    expect(f.plugin.run).toHaveBeenCalledOnce();
    expect(f.snapshot).toHaveBeenCalledOnce();
    expect(mocks.gitSnapshot).toHaveBeenCalledOnce();
    expect(acquire).toHaveBeenCalledOnce();
    expect(released).toEqual([
      {
        held: true,
        barrier: expect.objectContaining({ sessionId: f.owner.id, runId: "owner-run" }),
        resolved: false,
        recovery: expect.objectContaining({
          uncertain: expect.arrayContaining([expect.stringMatching(/^hook:PreToolUse:/)]),
        }),
      },
    ]);
    expect(f.internal.fileLocks.hasRun("owner-run")).toBe(false);
    const uncertain = f.internal.executionSafety.inspect("owner-run")?.uncertain ?? [];
    const hookOperations = uncertain.filter((entry) => entry.startsWith("hook:PreToolUse:"));
    expect(hookOperations).toHaveLength(1);
    if (hasCallId) expect(hookOperations[0]).toBe("hook:PreToolUse:hooked-call");
    expect(f.repository.getSetting(`workbench.recovery.${f.owner.id}`)).toMatchObject({
      uncertain: expect.arrayContaining(hookOperations),
    });
    expect(
      f.events.some(
        (event) =>
          event.type === "activity" &&
          event.activity.toolName === "hook:PreToolUse" &&
          event.activity.status === "failed",
      ),
    ).toBe(true);

    const original = await f.write(f.owner, "owner-run");
    const same = await f.write(f.sameWorkspace, "same-run");
    const nested = await f.write(f.nestedWorkspace, "nested-run");
    expect(original).toMatchObject({ isError: true, output: expect.stringContaining("RECOVERY") });
    expect(same).toMatchObject({ isError: true, output: expect.stringContaining("RECOVERY") });
    expect(nested).toMatchObject({
      isError: true,
      output: expect.stringContaining("WORKSPACE_RECOVERY_BLOCKED"),
    });
    expect(f.toolExecute).not.toHaveBeenCalled();
    expect(await readFile(join(f.workspace, "sample.txt"), "utf8")).toBe("unchanged\n");
  });

  it("does not prepare a baseline or take a lease when no Hook can run", async () => {
    const f = await fixture(false);
    const acquire = vi.spyOn(f.internal.fileLocks, "acquire");

    await f.internal.runPluginHooks("PreToolUse", f.owner, "owner-run", f.signal, {
      toolCallId: "no-hook",
      toolName: "read_file",
    });

    expect(f.plugin.hasExecutableHooks).toHaveBeenCalledOnce();
    expect(f.plugin.run).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
    expect(f.snapshot).not.toHaveBeenCalled();
    expect(mocks.gitSnapshot).not.toHaveBeenCalled();
    expect(f.repository.hasSetting(f.key)).toBe(false);
    expect(f.internal.executionSafety.inspect("owner-run")?.resolved).toBe(true);
  });

  it("retains a durable workspace barrier even when the run recovery record cannot be written", async () => {
    const f = await fixture(true);
    const originalSet = f.repository.setSetting.bind(f.repository);
    const recoveryKey = `workbench.recovery.${f.owner.id}`;
    vi.spyOn(f.repository, "setSetting").mockImplementation((key, value) => {
      if (key === recoveryKey) throw new Error("simulated recovery write failure");
      return originalSet(key, value);
    });

    await f.internal.runPluginHooks("PreToolUse", f.owner, "owner-run", f.signal);

    expect(f.internal.executionSafety.inspect("owner-run")?.resolved).toBe(false);
    expect(f.repository.getSetting(f.key)).toMatchObject({
      sessionId: f.owner.id,
      runId: "owner-run",
    });
    expect(f.internal.pendingWorkspaceBarriers.size).toBe(0);
    expect(f.internal.fileLocks.hasRun("owner-run")).toBe(false);
    const blocked = await f.write(f.sameWorkspace, "same-run");
    expect(blocked).toMatchObject({
      isError: true,
      output: expect.stringContaining("RECOVERY"),
    });
    expect(f.toolExecute).not.toHaveBeenCalled();
  });

  it.each(["read", "write"] as const)(
    "keeps an in-memory workspace barrier during database %s failure, then restores durable recovery",
    async (failure) => {
      const f = await fixture(true);
      const originalGet = f.repository.getSetting.bind(f.repository);
      const originalSet = f.repository.setSetting.bind(f.repository);
      const originalHook = f.plugin.run.getMockImplementation();
      if (!originalHook) throw new Error("Hook fixture missing");
      let failing = false;
      f.plugin.run.mockImplementation(async (...args) => {
        const result = await originalHook(...args);
        failing = true;
        return result;
      });
      vi.spyOn(f.repository, "getSetting").mockImplementation((key) => {
        if (failing && failure === "read" && key === f.key)
          throw new Error("simulated barrier read failure");
        return originalGet(key);
      });
      vi.spyOn(f.repository, "setSetting").mockImplementation((key, value) => {
        if (
          failing &&
          (key === `workbench.recovery.${f.owner.id}` || (failure === "write" && key === f.key))
        )
          throw new Error("simulated recovery or barrier write failure");
        return originalSet(key, value);
      });

      await f.internal.runPluginHooks("PreToolUse", f.owner, "owner-run", f.signal);

      expect(f.internal.executionSafety.inspect("owner-run")?.resolved).toBe(false);
      expect(f.internal.pendingWorkspaceBarriers.get(f.key)?.has("owner-run")).toBe(true);
      expect(originalGet(f.key)).toBeNull();
      expect(f.internal.fileLocks.hasRun("owner-run")).toBe(false);
      for (const [session, runId] of [
        [f.owner, "owner-run"],
        [f.sameWorkspace, "same-run"],
        [f.nestedWorkspace, "nested-run"],
        [f.parentWorkspace, "parent-run"],
      ] as const) {
        const blocked = await f.write(session, runId);
        expect(blocked).toMatchObject({
          isError: true,
          output: expect.stringContaining("WORKSPACE_RECOVERY_BLOCKED"),
        });
      }
      expect(f.chat.isWorkspaceBusy(f.workspace)).toBe(true);
      expect(f.chat.isWorkspaceBusy(f.root)).toBe(true);
      expect(f.chat.isWorkspaceBusy(f.unrelatedWorkspace.workspacePath as string)).toBe(false);
      expect(f.toolExecute).not.toHaveBeenCalled();
      const independent = await f.call(f.unrelatedWorkspace, "unrelated-run", "read_file", {
        path: "sample.txt",
      });
      expect(independent).toMatchObject({
        isError: false,
        output: expect.stringContaining("independent"),
      });
      expect(await readFile(join(f.workspace, "sample.txt"), "utf8")).toBe("unchanged\n");

      failing = false;
      expect(f.chat.isWorkspaceBusy(f.workspace)).toBe(true);
      expect(f.internal.pendingWorkspaceBarriers.size).toBe(0);
      expect(f.repository.getSetting(f.key)).toMatchObject({
        sessionId: f.owner.id,
        runId: "owner-run",
      });
      const stillBlocked = await f.write(f.sameWorkspace, "same-run");
      expect(stillBlocked).toMatchObject({
        isError: true,
        output: expect.stringContaining("RECOVERY"),
      });

      const inspected = await f.call(f.owner, "owner-run", "read_file", { path: "sample.txt" });
      expect(inspected).toMatchObject({
        isError: false,
        output: expect.stringContaining("RECOVERY_INSPECTION_EVIDENCE"),
      });
      const recovery = f.call(f.owner, "owner-run", "resolve_interrupted", {
        summary: "Inspected the workspace after the database recovered.",
      });
      await vi.waitFor(() => expect(f.questions.list()).toHaveLength(1));
      const question = f.questions.list()[0];
      expect(question).toMatchObject({ sessionId: f.owner.id, kind: "recovery" });
      f.questions.answer({
        questionId: question?.id as string,
        answers: [{ id: "recovery", selectedOptions: ["保持暂停"], otherText: "" }],
      });
      expect(await recovery).toMatchObject({
        isError: true,
        output: expect.stringContaining("Recovery remains blocked"),
      });
      expect(f.repository.getSetting(f.key)).toBeTruthy();
    },
  );

  it("preserves all pending owners and their original workspace until persistence succeeds", async () => {
    const f = await fixture(false);
    const originalSet = f.repository.setSetting.bind(f.repository);
    let failing = true;
    vi.spyOn(f.repository, "setSetting").mockImplementation((key, value) => {
      if (failing && key === f.key) throw new Error("simulated barrier write failure");
      return originalSet(key, value);
    });
    const owner = { ...f.owner };
    expect(() => f.internal.retainWorkspaceBarrier(owner, "owner-run")).toThrow();
    expect(() => f.internal.retainWorkspaceBarrier(f.sameWorkspace, "same-run")).toThrow();
    owner.workspacePath = f.unrelatedWorkspace.workspacePath;

    expect(f.internal.pendingWorkspaceBarriers.get(f.key)?.size).toBe(2);
    expect(f.chat.isWorkspaceBusy(f.workspace)).toBe(true);
    expect(f.chat.isWorkspaceBusy(f.unrelatedWorkspace.workspacePath as string)).toBe(false);
    failing = false;
    expect(f.chat.isWorkspaceBusy(f.workspace)).toBe(true);
    expect(f.internal.pendingWorkspaceBarriers.size).toBe(0);
    expect(f.repository.getSetting(f.key)).toMatchObject({
      workspacePath: f.workspace,
      owners: expect.arrayContaining([
        { sessionId: f.owner.id, runId: "owner-run" },
        { sessionId: f.sameWorkspace.id, runId: "same-run" },
      ]),
    });
  });

  it("preserves an invalid durable record when retrying a pending barrier", async () => {
    const f = await fixture(false);
    const originalSet = f.repository.setSetting.bind(f.repository);
    vi.spyOn(f.repository, "setSetting").mockImplementation((key, value) => {
      if (key === f.key) throw new Error("simulated barrier write failure");
      return originalSet(key, value);
    });
    expect(() => f.internal.retainWorkspaceBarrier(f.owner, "owner-run")).toThrow();
    const invalid = { unexpected: "preserve for diagnosis" };
    originalSet(f.key, invalid);

    expect(f.chat.isWorkspaceBusy(f.workspace)).toBe(true);
    expect(f.internal.pendingWorkspaceBarriers.size).toBe(0);
    expect(f.repository.getSetting(f.key)).toEqual(invalid);
  });

  it("does not rebind a pending barrier when a workspace alias changes target", async () => {
    const f = await fixture(false);
    const alias = join(f.root, "workspace-alias");
    await symlink(f.workspace, alias, "junction");
    try {
      const aliasOwner = { ...f.owner, workspacePath: alias };
      const key = f.internal.workspaceBarrierKey(aliasOwner);
      if (!key) throw new Error("Alias barrier key missing");
      const originalSet = f.repository.setSetting.bind(f.repository);
      let failing = true;
      vi.spyOn(f.repository, "setSetting").mockImplementation((setting, value) => {
        if (failing && setting === key) throw new Error("simulated barrier write failure");
        return originalSet(setting, value);
      });
      expect(() => f.internal.retainWorkspaceBarrier(aliasOwner, "owner-run")).toThrow();
      await unlink(alias);
      await symlink(f.unrelatedWorkspace.workspacePath as string, alias, "junction");
      failing = false;

      expect(f.chat.isWorkspaceBusy(f.workspace)).toBe(true);
      expect(f.chat.isWorkspaceBusy(f.unrelatedWorkspace.workspacePath as string)).toBe(true);
      expect(f.internal.pendingWorkspaceBarriers.get(key)?.has("owner-run")).toBe(true);
      expect(f.repository.getSetting(key)).toBeNull();

      await unlink(alias);
      await symlink(f.workspace, alias, "junction");
      expect(f.chat.isWorkspaceBusy(f.workspace)).toBe(true);
      expect(f.internal.pendingWorkspaceBarriers.has(key)).toBe(false);
      expect(f.repository.getSetting(key)).toMatchObject({
        workspacePath: alias,
        runId: "owner-run",
      });
    } finally {
      await unlink(alias);
    }
  });
});
