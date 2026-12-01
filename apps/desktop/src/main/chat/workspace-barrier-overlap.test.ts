import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionView } from "../../shared/domain";
import { AgentProfileService } from "../agents/agent-profile-service";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { QuestionBroker } from "../permissions/question-broker";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { ToolRegistry } from "../tools/tool-registry";
import type { FileLockService } from "../workspace/file-lock-service";
import { canonicalWorkspacePath } from "../workspace/workspace-path-overlap";
import { ChatService } from "./chat-service";
import type { ExecutionSafetyService } from "./execution-safety-service";

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "mingshen-overlap-recovery-"));
  const workspace = join(root, "workspace");
  const child = join(workspace, "child");
  const neighbor = join(root, "workspace-neighbor");
  mkdirSync(child, { recursive: true });
  mkdirSync(neighbor);
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  new AgentProfileService(repository);
  const createSession = (workspacePath: string) =>
    repository.insertSession({
      title: "Overlap fixture",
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
  const owner = createSession(workspace);
  const parent = createSession(root);
  const nested = createSession(child);
  const adjacent = createSession(neighbor);
  const questions = new QuestionBroker();
  const registry = new ToolRegistry({} as ConstructorParameters<typeof ToolRegistry>[0]);
  const chat = new ChatService({
    repository,
    permissions: new PermissionStore(),
    approvalBroker: new ApprovalBroker(),
    questionBroker: questions,
    toolRegistry: registry,
    customToolService: {
      has: async () => false,
      list: async () => [],
      descriptors: async () => [],
    },
    projectConfigService: { load: async () => ({ mcpServers: [] }) },
    dockerService: { getImage: () => null },
    mcpService: { list: () => [] },
    emit: () => undefined,
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    workspaceBarrierKey(session: SessionView): string | null;
    workspaceRecoveryBlocker(session: SessionView): string | null;
    retainWorkspaceBarrier(session: SessionView, runId: string): void;
    releaseWorkspaceBarrierOwner(session: SessionView, runId: string): void;
    executeToolCall(input: {
      session: SessionView;
      runId: string;
      signal: AbortSignal;
      toolCall: { name: string; arguments: string; callId: string; index: number };
    }): Promise<{ output: string; isError: boolean }>;
    executionSafety: ExecutionSafetyService;
    fileLocks: FileLockService;
    activeRuns: Map<string, AbortController>;
    workspacePreparations: Map<
      string,
      { session: SessionView; signal: AbortSignal; pending?: Promise<void> }
    >;
  };
  const key = internal.workspaceBarrierKey(owner);
  if (!key) throw new Error("Fixture key missing");
  cleanups.push(() => {
    database.close();
    const safeTemp = resolve(realpathSync(tmpdir())).toLowerCase();
    const target = resolve(realpathSync(root)).toLowerCase();
    if (!target.startsWith(`${safeTemp}${sep}`)) throw new Error("Fixture escaped temp directory");
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    workspace,
    child,
    neighbor,
    database,
    repository,
    createSession,
    owner,
    parent,
    nested,
    adjacent,
    chat,
    internal,
    key,
    questions,
    registry,
  };
}

describe("workspace recovery barriers and snapshot activity", () => {
  it("keeps legacy exact-workspace recovery while blocking both parent and child, not sibling", () => {
    const f = fixture();
    const legacy = {
      sessionId: f.owner.id,
      runId: "old-run",
      owners: [{ sessionId: f.owner.id, runId: "old-run" }],
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    f.repository.setSetting(f.key, legacy);
    expect(f.internal.workspaceRecoveryBlocker(f.owner)).toBeNull();
    expect(f.internal.workspaceRecoveryBlocker(f.nested)).toContain("WORKSPACE_RECOVERY_BLOCKED");
    expect(f.internal.workspaceRecoveryBlocker(f.parent)).toContain("WORKSPACE_RECOVERY_BLOCKED");
    expect(f.internal.workspaceRecoveryBlocker(f.adjacent)).toBeNull();
    expect(f.chat.isWorkspaceBusy(f.workspace)).toBe(true);
    expect(f.chat.isWorkspaceBusy(f.child)).toBe(true);
    expect(f.chat.isWorkspaceBusy(f.root)).toBe(true);
    expect(f.chat.isWorkspaceBusy(f.neighbor)).toBe(false);
    expect(f.repository.getSetting(f.key)).toEqual(legacy);
  });

  it("persists the real location and protects aliases and a changed owner after restart-style reload", () => {
    const f = fixture();
    const alias = join(f.root, "workspace-alias");
    symlinkSync(f.workspace, alias, "junction");
    try {
      f.internal.retainWorkspaceBarrier(f.owner, "uncertain");
      expect(f.repository.getSetting(f.key)).toMatchObject({
        workspacePath: f.workspace,
        canonicalPath: canonicalWorkspacePath(f.workspace),
      });
      f.repository.updateSession(f.owner.id, { workspacePath: f.neighbor });
      expect(f.internal.workspaceRecoveryBlocker(f.createSession(alias))).toContain(
        "WORKSPACE_RECOVERY_BLOCKED",
      );
      expect(f.chat.isWorkspaceBusy(alias)).toBe(true);
      expect(f.internal.workspaceRecoveryBlocker(f.adjacent)).toBeNull();
      // Removing one owner must retain the canonical identity for the remaining owner.
      f.internal.retainWorkspaceBarrier(f.owner, "second");
      f.internal.releaseWorkspaceBarrierOwner(f.owner, "uncertain");
      expect(f.repository.getSetting(f.key)).toMatchObject({
        workspacePath: f.workspace,
        canonicalPath: canonicalWorkspacePath(f.workspace),
        owners: [{ sessionId: f.owner.id, runId: "second" }],
      });
    } finally {
      unlinkSync(alias);
    }
  });

  it("preserves and globally blocks malformed or unlocatable legacy barriers", () => {
    const f = fixture();
    f.repository.setSetting(f.key, {
      sessionId: "missing-owner",
      runId: "old-run",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(f.internal.workspaceRecoveryBlocker(f.adjacent)).toContain("RECOVERY_RECORD_INVALID");
    expect(f.chat.isWorkspaceBusy(f.neighbor)).toBe(true);
    f.database
      .prepare("update app_settings set value_json = ? where key = ?")
      .run("{broken", f.key);
    expect(f.repository.listSettingsIncludingInvalid("workbench.writerBarrier.")).toEqual([
      { key: f.key, value: null, invalid: true },
    ]);
    expect(f.internal.workspaceRecoveryBlocker(f.owner)).toContain("RECOVERY_RECORD_INVALID");
    expect(f.chat.isWorkspaceBusy(f.workspace)).toBe(true);
    expect(
      f.database.prepare("select value_json from app_settings where key = ?").get(f.key),
    ).toEqual({
      value_json: "{broken",
    });
  });

  it("reopens persistent barrier metadata without relying on the original session path", () => {
    const f = fixture();
    const file = join(f.root, "persistent.sqlite");
    let database = openDatabase(file);
    try {
      let repository = new Repository(database);
      new AgentProfileService(repository);
      const owner = repository.insertSession({
        title: "Persistent recovery",
        providerId: null,
        modelId: null,
        agentProfileId: "primary",
        workspacePath: f.workspace,
        systemPrompt: "",
        reasoningLevel: null,
        permissionMode: "full_access",
        executionMode: "host",
        patchOnly: false,
      });
      let service = new ChatService({
        repository,
        emit: () => undefined,
      } as unknown as ConstructorParameters<typeof ChatService>[0]);
      const retain = service as unknown as {
        retainWorkspaceBarrier(session: SessionView, runId: string): void;
      };
      retain.retainWorkspaceBarrier(owner, "old-run");
      repository.updateSession(owner.id, { workspacePath: f.neighbor });
      database.close();
      database = openDatabase(file);
      repository = new Repository(database);
      service = new ChatService({
        repository,
        emit: () => undefined,
      } as unknown as ConstructorParameters<typeof ChatService>[0]);
      const internal = service as unknown as {
        workspaceRecoveryBlocker(session: SessionView): string | null;
      };
      expect(internal.workspaceRecoveryBlocker({ ...owner, workspacePath: f.child })).toContain(
        "WORKSPACE_RECOVERY_BLOCKED",
      );
      expect(service.isWorkspaceBusy(f.child)).toBe(true);
      expect(service.isWorkspaceBusy(f.neighbor)).toBe(false);
    } finally {
      database.close();
    }
  });

  it("keeps snapshots away from legacy interrupted operations without a workspace barrier", () => {
    const f = fixture();
    f.repository.setSetting(`workbench.recovery.${f.owner.id}`, { uncertain: ["old-call"] });
    expect(f.chat.isWorkspaceBusy(f.workspace)).toBe(true);
    expect(f.chat.isWorkspaceBusy(f.child)).toBe(true);
    expect(f.chat.isWorkspaceBusy(f.root)).toBe(true);
    expect(f.chat.isWorkspaceBusy(f.neighbor)).toBe(false);
    f.repository.removeSetting(`workbench.recovery.${f.owner.id}`);
    f.repository.setSetting(`workbench.checkpoint.${f.owner.id}`, {
      runId: "old-run",
      state: "interrupted",
      updatedAt: "2026-01-01T00:00:00.000Z",
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [{ callId: "old-call", name: "run_command", state: "executing" }],
    });
    expect(f.chat.isWorkspaceBusy(f.child)).toBe(true);
    expect(f.chat.isWorkspaceBusy(f.neighbor)).toBe(false);
    f.repository.setSetting(`workbench.checkpoint.${f.owner.id}`, {
      runId: "old-run",
      state: "interrupted",
      updatedAt: "2026-01-01T00:00:00.000Z",
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [{ callId: "old-call", name: "run_command", state: "pending" }],
    });
    expect(f.chat.isWorkspaceBusy(f.child)).toBe(false);
    f.repository.setSetting("workbench.recovery.missing-owner", { uncertain: ["unknown-call"] });
    expect(f.chat.isWorkspaceBusy(f.neighbor)).toBe(true);
  });

  it("blocks an actual nested write without touching the file or starting recovery", async () => {
    const f = fixture();
    writeFileSync(join(f.child, "document.txt"), "original");
    f.internal.retainWorkspaceBarrier(f.owner, "owner-run");
    const controller = new AbortController();
    f.internal.executionSafety.begin(f.nested.id, "nested-run");
    const result = await f.internal.executeToolCall({
      session: f.nested,
      runId: "nested-run",
      signal: controller.signal,
      toolCall: {
        name: "write_file",
        arguments: JSON.stringify({ path: "document.txt", content: "replace" }),
        callId: "nested-write",
        index: 0,
      },
    });
    expect(result.isError).toBe(true);
    expect(result.output).toContain("WORKSPACE_RECOVERY_BLOCKED");
    expect(readFileSync(join(f.child, "document.txt"), "utf8")).toBe("original");
    expect(f.repository.getSetting(f.key)).toMatchObject({ runId: "owner-run" });
    expect(f.questions.list()).toHaveLength(0);
  });

  it("allows a read-only command under another workspace barrier without preparing a snapshot", async () => {
    const f = fixture();
    const controller = new AbortController();
    f.internal.retainWorkspaceBarrier(f.owner, "owner-run");
    f.internal.executionSafety.begin(f.nested.id, "nested-run");
    f.internal.workspacePreparations.set("nested-run", {
      session: f.nested,
      signal: controller.signal,
    });
    const baseline = vi.spyOn(
      f.internal as unknown as { ensureWorkspaceBaseline: () => Promise<void> },
      "ensureWorkspaceBaseline",
    );
    let effectChecks = 0;
    const execute = vi
      .spyOn(f.registry, "execute")
      .mockImplementation(async (_name, _args, ctx) => {
        expect(ctx.beforeEffect).toBeTypeOf("function");
        await ctx.beforeEffect?.();
        effectChecks++;
        return { output: "read succeeded", isError: false };
      });
    const call = (command: string, callId: string) =>
      f.internal.executeToolCall({
        session: f.nested,
        runId: "nested-run",
        signal: controller.signal,
        toolCall: {
          name: "exec_command",
          arguments: JSON.stringify({ command }),
          callId,
          index: 0,
        },
      });
    const read = await call("Get-Content -LiteralPath 'document.txt'", "read-command");
    expect(read).toMatchObject({ isError: false, output: "read succeeded" });
    expect(effectChecks).toBe(1);
    expect(baseline).not.toHaveBeenCalled();
    const write = await call("echo changed > document.txt", "write-command");
    expect(write.isError).toBe(true);
    expect(write.output).toContain("WORKSPACE_RECOVERY_BLOCKED");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(baseline).not.toHaveBeenCalled();
    expect(f.repository.getSetting(f.key)).toMatchObject({ runId: "owner-run" });
    expect(f.questions.list()).toHaveLength(0);
  });

  it("never clears a foreign barrier when a nested session tries to resolve its own uncertainty", async () => {
    const f = fixture();
    const controller = new AbortController();
    f.internal.executionSafety.begin(f.nested.id, "nested-run");
    f.internal.executionSafety.markUncertain("nested-run", "old-local-call");
    f.internal.executionSafety.completed(
      f.nested.id,
      "nested-run",
      "inspection",
      "read_file",
      { path: "document.txt" },
      { output: "inspected", isError: false },
      false,
    );
    f.internal.retainWorkspaceBarrier(f.owner, "owner-run");
    const original = f.repository.getSetting(f.key);
    const result = await f.internal.executeToolCall({
      session: f.nested,
      runId: "nested-run",
      signal: controller.signal,
      toolCall: {
        name: "resolve_interrupted",
        arguments: JSON.stringify({ summary: "Inspected the local state." }),
        callId: "nested-recovery",
        index: 0,
      },
    });
    expect(result.isError).toBe(true);
    expect(result.output).toContain("WORKSPACE_RECOVERY_BLOCKED");
    expect(f.repository.getSetting(f.key)).toEqual(original);
    expect(f.questions.list()).toHaveLength(0);
  });

  it("blocks active worktrees and retained leases by overlap, even without an active run", async () => {
    const f = fixture();
    const controller = new AbortController();
    f.internal.activeRuns.set(f.owner.id, controller);
    f.internal.workspacePreparations.set("active", {
      session: { ...f.owner, workspacePath: f.child },
      signal: controller.signal,
    });
    expect(f.chat.isWorkspaceBusy(f.workspace)).toBe(true);
    expect(f.chat.isWorkspaceBusy(join(f.child, "missing"))).toBe(true);
    expect(f.chat.isWorkspaceBusy(f.neighbor)).toBe(false);
    f.internal.activeRuns.clear();
    f.internal.workspacePreparations.clear();
    const release = await f.internal.fileLocks.acquire(
      [join(f.child, "tracked.txt")],
      false,
      { sessionId: f.owner.id, runId: "settled-but-uncertain", label: "fixture" },
      controller.signal,
      async () => false,
    );
    expect(f.chat.isWorkspaceBusy(f.workspace)).toBe(true);
    expect(f.chat.isWorkspaceBusy(f.child)).toBe(true);
    expect(f.chat.isWorkspaceBusy(f.neighbor)).toBe(false);
    release();
    expect(f.chat.isWorkspaceBusy(f.workspace)).toBe(false);
  });
});
