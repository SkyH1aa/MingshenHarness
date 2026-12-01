import { mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionView } from "../../shared/domain";
import { AgentProfileService } from "../agents/agent-profile-service";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { QuestionBroker } from "../permissions/question-broker";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { HostCommandService } from "../tools/host-command-service";
import { ToolRegistry } from "../tools/tool-registry";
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

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fixture(permissionMode: "full_access" | "request_approval" = "full_access") {
  const root = await mkdtemp(join(tmpdir(), "mingshen-lazy-baseline-"));
  const database = openDatabase(":memory:");
  fixtures.push({ root, database });
  const repository = new Repository(database);
  new AgentProfileService(repository);
  const session = repository.insertSession({
    title: "Baseline integration",
    providerId: null,
    modelId: null,
    agentProfileId: "primary",
    workspacePath: root,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode,
    executionMode: "host",
    patchOnly: false,
  });
  const controller = new AbortController();
  const approvalBroker = new ApprovalBroker();
  const snapshot = vi.fn(async () => {});
  const fileCheckpoint = vi.fn(async () => {});
  const effectStarted = vi.fn();
  const hostCommands = new HostCommandService();
  const hostRun = vi.spyOn(hostCommands, "run").mockResolvedValue({
    output: "exit_code: 0",
    capturedOutput: "exit_code: 0",
    isError: false,
    commandExecutionSettled: true,
  });
  const chat = new ChatService({
    repository,
    permissions: new PermissionStore(),
    approvalBroker,
    questionBroker: new QuestionBroker(),
    snapshotService: { create: snapshot, createFileCheckpoint: fileCheckpoint },
    toolRegistry: new ToolRegistry(undefined, undefined, hostCommands),
    customToolService: { has: async () => false },
    dockerService: { getImage: () => null },
    mcpService: { list: () => [] },
    providerService: {},
    emit: () => {},
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    workspacePreparations: Map<string, { session: SessionView; signal: AbortSignal }>;
    activeRuns: Map<string, AbortController>;
    acceptedRunIds: Map<string, string>;
    executionSafety: ExecutionSafetyService;
    executeToolCall(input: {
      session: SessionView;
      runId: string;
      signal: AbortSignal;
      toolCall: { index: number; callId: string; name: string; arguments: string };
      onEffectStart: () => void;
    }): Promise<{
      output: string;
      isError: boolean;
      outcome?: { effect: string };
      fileMutationSettled?: string;
    }>;
  };
  internal.workspacePreparations.set("run", { session, signal: controller.signal });
  internal.activeRuns.set(session.id, controller);
  internal.acceptedRunIds.set(session.id, "run");
  internal.executionSafety.begin(session.id, "run");
  const call = (name: string, args: object, callId = name) =>
    internal.executeToolCall({
      session,
      runId: "run",
      signal: controller.signal,
      toolCall: { index: 0, callId, name, arguments: JSON.stringify(args) },
      onEffectStart: effectStarted,
    });
  return {
    root,
    repository,
    session,
    controller,
    approvalBroker,
    snapshot,
    fileCheckpoint,
    effectStarted,
    hostRun,
    internal,
    call,
  };
}

afterEach(async () => {
  for (const { root, database } of fixtures.splice(0)) {
    database.close();
    for (const name of ["sample.txt", "should-not-run.txt"]) {
      try {
        await unlink(join(root, name));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    await rmdir(root);
  }
  mocks.gitSnapshot.mockReset();
  mocks.gitSnapshot.mockResolvedValue(new Map());
  vi.restoreAllMocks();
});

describe("lazy preparation with the real tool registry", () => {
  it.each(["run_command", "exec_command"] as const)(
    "does not snapshot an invalid or hard-blocked %s",
    async (name) => {
      const f = await fixture();
      for (const [id, args, expected] of [
        ["invalid", { command: 42 }, "TOOL_ARGUMENTS_INVALID"],
        ["blocked", { command: "Format-Volume -DriveLetter Z" }, "禁止"],
      ] as const) {
        const result = await f.call(name, args, id);
        expect(result).toMatchObject({
          isError: true,
          output: expect.stringContaining(expected),
          outcome: { effect: "none" },
        });
      }
      expect(f.snapshot).not.toHaveBeenCalled();
      expect(mocks.gitSnapshot).not.toHaveBeenCalled();
      expect(f.effectStarted).not.toHaveBeenCalled();
      expect(f.internal.executionSafety.inspect("run")?.resolved).toBe(true);
      expect(f.repository.hasSetting(`workbench.recovery.${f.session.id}`)).toBe(false);
    },
  );

  it.each([false, true])(
    "waits for the baseline before launching a writable command (cancel=%s)",
    async (cancel) => {
      const f = await fixture();
      const gate = deferred();
      f.snapshot.mockImplementation(async () => await gate.promise);
      const pending = f.call("run_command", { command: "Set-Content sample.txt agent" });
      try {
        await vi.waitFor(() => expect(f.snapshot).toHaveBeenCalledOnce());
        expect(f.hostRun).not.toHaveBeenCalled();
        expect(f.effectStarted).not.toHaveBeenCalled();
        if (cancel) f.controller.abort(new Error("cancelled before command"));
        gate.resolve();
        const result = await pending.catch((error: unknown) => ({
          isError: true,
          output: String(error),
        }));
        if (cancel) {
          expect(result.isError).toBe(true);
          expect(f.hostRun).not.toHaveBeenCalled();
          expect(f.effectStarted).not.toHaveBeenCalled();
          expect(f.internal.executionSafety.inspect("run")?.resolved).toBe(true);
        } else {
          expect(result.isError, result.output).toBe(false);
          expect(f.hostRun).toHaveBeenCalledOnce();
          expect(f.effectStarted).toHaveBeenCalledOnce();
          expect(mocks.gitSnapshot).toHaveBeenCalledOnce();
          expect(mocks.gitSnapshot.mock.invocationCallOrder[0]).toBeLessThan(
            f.hostRun.mock.invocationCallOrder[0] ?? 0,
          );
        }
      } finally {
        gate.resolve();
        f.controller.abort();
        await pending.catch(() => undefined);
      }
    },
  );

  it.each(["run_command", "exec_command"] as const)(
    "does not snapshot a %s rejected by the user",
    async (name) => {
      const f = await fixture("request_approval");
      const pending = f.call(name, {
        command: "Set-Content -Path should-not-run.txt -Value sentinel",
      });
      try {
        await vi.waitFor(() => expect(f.approvalBroker.state().requests).toHaveLength(1));
        expect(f.snapshot).not.toHaveBeenCalled();
        expect(mocks.gitSnapshot).not.toHaveBeenCalled();
        const approval = f.approvalBroker.state().requests[0];
        if (!approval) throw new Error("approval request missing");
        f.approvalBroker.decide({ approvalId: approval.id, decision: "deny" });
        const result = await pending;
        expect(result).toMatchObject({ isError: true, outcome: { effect: "none" } });
        expect(f.effectStarted).not.toHaveBeenCalled();
        expect(f.internal.executionSafety.inspect("run")?.resolved).toBe(true);
        expect(f.repository.hasSetting(`workbench.recovery.${f.session.id}`)).toBe(false);
        await expect(readFile(join(f.root, "should-not-run.txt"))).rejects.toMatchObject({
          code: "ENOENT",
        });
      } finally {
        f.controller.abort();
        await pending.catch(() => undefined);
      }
    },
  );

  it.each([
    ["write_file", { path: "sample.txt", content: "agent\n" }],
    ["replace_in_file", { path: "sample.txt", old_text: "before", new_text: "agent" }],
    ["delete_file", { path: "sample.txt" }],
    [
      "apply_patch",
      { patch: "*** Begin Patch\n*** Update File: sample.txt\n@@\n-before\n+agent\n*** End Patch" },
    ],
  ] as const)(
    "preserves external edits while %s waits for its first baseline",
    async (name, args) => {
      const f = await fixture();
      const gate = deferred();
      f.snapshot.mockImplementation(async () => await gate.promise);
      const path = join(f.root, "sample.txt");
      await writeFile(path, "before\n");
      const pending = f.call(name, args);
      try {
        await vi.waitFor(() => expect(f.snapshot).toHaveBeenCalledOnce());
        expect(f.effectStarted).not.toHaveBeenCalled();
        await writeFile(path, "external\n");
        gate.resolve();
        const result = await pending;
        expect(result).toMatchObject({
          isError: true,
          output: expect.stringContaining("EXTERNAL_FILE_CHANGED"),
          outcome: { effect: "none" },
          fileMutationSettled: "precondition_rejected",
        });
        expect(f.effectStarted).not.toHaveBeenCalled();
        await expect(readFile(path, "utf8")).resolves.toBe("external\n");
        expect(f.internal.executionSafety.inspect("run")?.resolved).toBe(true);
        expect(f.repository.hasSetting(`workbench.recovery.${f.session.id}`)).toBe(false);

        const reread = await f.call("read_file", { path: "sample.txt" }, "reread");
        expect(reread.isError, reread.output).toBe(false);
        const retry = await f.call(
          "write_file",
          { path: "sample.txt", content: "updated after reread\n" },
          "retry",
        );
        expect(retry.isError, retry.output).toBe(false);
        await expect(readFile(path, "utf8")).resolves.toBe("updated after reread\n");
      } finally {
        gate.resolve();
        f.controller.abort();
        await pending.catch(() => undefined);
      }
    },
  );
});
