import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionView } from "../../shared/domain";
import type { ExecutionCheckpoint } from "../../shared/workbench";
import { AgentProfileService } from "../agents/agent-profile-service";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { QuestionBroker } from "../permissions/question-broker";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { type ToolExecutionResult, ToolRegistry } from "../tools/tool-registry";
import type { NativeSandboxService } from "../workspace/native-sandbox-service";
import { ChatService } from "./chat-service";
import type { ExecutionSafetyService } from "./execution-safety-service";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.restoreAllMocks();
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "mingshen-recovery-owner-"));
  const db = openDatabase(":memory:");
  const repository = new Repository(db);
  new AgentProfileService(repository);
  const createSession = (title: string) =>
    repository.insertSession({
      title,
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
  const owner = createSession("Interrupted owner");
  const resolver = createSession("Recovery session");
  const controller = new AbortController();
  const questions = new QuestionBroker();
  const confirmRunStopped = vi.fn();
  const registry = new ToolRegistry({
    confirmRunStopped,
    runCleanupState: () => "clear",
  } as unknown as NativeSandboxService);
  const chat = new ChatService({
    repository,
    permissions: new PermissionStore(),
    approvalBroker: new ApprovalBroker(),
    questionBroker: questions,
    providerService: {},
    toolRegistry: registry,
    customToolService: {
      has: async () => false,
      list: async () => [],
      descriptors: async () => [],
    },
    projectConfigService: { load: async () => ({ mcpServers: [] }) },
    mcpService: {
      list: () => [],
      syncWorkspaceConfig: async () => undefined,
      toolDefinitions: async () => [],
    },
    dockerService: { getImage: () => null },
    emit: () => undefined,
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    executeToolCall(input: {
      session: SessionView;
      runId: string;
      signal: AbortSignal;
      toolCall: { name: string; arguments: string; callId: string; index: number };
      onOutcomeSettled?: (result: ToolExecutionResult) => void;
    }): Promise<ToolExecutionResult>;
    settleToolCheckpoint(
      checkpoint: ExecutionCheckpoint,
      toolName: string,
      callId: string,
      result: ToolExecutionResult,
      save: (checkpoint: ExecutionCheckpoint) => void,
    ): void;
    workspaceBarrierKey(session: SessionView): string | null;
    executionSafety: ExecutionSafetyService;
    confirmedRecoveryCheckpoints: Map<string, Map<string, Set<string>>>;
    activeRuns: Map<string, AbortController>;
  };
  const barrierKey = internal.workspaceBarrierKey(owner);
  if (!barrierKey) throw new Error("Fixture workspace barrier key missing");
  const ownerRunId = "interrupted-owner-run";
  const ownerCheckpoint = {
    runId: ownerRunId,
    state: "interrupted",
    updatedAt: "2026-01-01T00:00:00.000Z",
    lastSafeTool: "read_file",
    lastSafeCallId: "prior-read",
    completedTools: 1,
    uncertainTools: [{ callId: "prior-write", name: "write_file", state: "executing" }],
  };
  repository.setSetting(`workbench.checkpoint.${owner.id}`, ownerCheckpoint);
  repository.setSetting(`workbench.recovery.${owner.id}`, { uncertain: ["prior-write"] });
  repository.setSetting(barrierKey, {
    sessionId: owner.id,
    runId: ownerRunId,
    owners: [{ sessionId: owner.id, runId: ownerRunId }],
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  await writeFile(join(root, "state.txt"), "Inspected fixture state");
  internal.executionSafety.begin(resolver.id, "resolver-run");
  let sequence = 0;
  const call = (
    name: string,
    args: Record<string, unknown>,
    onOutcomeSettled?: (result: ToolExecutionResult) => void,
  ) =>
    internal.executeToolCall({
      session: resolver,
      runId: "resolver-run",
      signal: controller.signal,
      toolCall: {
        name,
        arguments: JSON.stringify(args),
        callId: `resolver-call-${++sequence}`,
        index: 0,
      },
      ...(onOutcomeSettled ? { onOutcomeSettled } : {}),
    });
  const inspect = async () => {
    const result = await call("read_file", { path: "state.txt" });
    expect(result.isError, result.output).toBe(false);
    expect(result.output).toContain("RECOVERY_INSPECTION_EVIDENCE");
  };
  const answerContinue = async (pending: Promise<ToolExecutionResult>) => {
    await vi.waitFor(() => expect(questions.list()).toHaveLength(1));
    const request = questions.list()[0];
    expect(request).toMatchObject({ sessionId: resolver.id, kind: "recovery" });
    questions.answer({
      questionId: request?.id as string,
      answers: [{ id: "recovery", selectedOptions: ["继续执行"], otherText: "" }],
    });
    return await pending;
  };
  cleanups.push(async () => {
    controller.abort();
    db.close();
    const temp = resolve(await realpath(tmpdir()));
    const target = resolve(await realpath(root));
    if (!target.toLowerCase().startsWith(`${temp}${sep}`.toLowerCase()))
      throw new Error(`Fixture path escaped the temporary directory: ${target}`);
    await rm(target, { recursive: true, force: true });
  });
  return {
    repository,
    owner,
    resolver,
    ownerRunId,
    ownerCheckpoint,
    barrierKey,
    questions,
    confirmRunStopped,
    internal,
    call,
    inspect,
    answerContinue,
  };
}

describe("cross-session workspace recovery", () => {
  it("settles the inactive owner's matching interrupted run after explicit confirmation", async () => {
    const f = await fixture();
    await f.inspect();
    const pending = f.call("resolve_interrupted", { summary: "Inspected the workspace state." });
    const result = await f.answerContinue(pending);
    expect(result.isError, result.output).toBe(false);
    expect(f.confirmRunStopped).toHaveBeenCalledWith(f.ownerRunId);
    expect(f.repository.getSetting(f.barrierKey)).toBeNull();
    expect(f.repository.getSetting(`workbench.recovery.${f.owner.id}`)).toBeNull();
    expect(f.repository.getSetting(`workbench.checkpoint.${f.owner.id}`)).toEqual({
      ...f.ownerCheckpoint,
      uncertainTools: [],
      updatedAt: expect.any(String),
    });
    f.internal.executionSafety.begin(f.owner.id, "subsequent-owner-run");
    expect(f.internal.executionSafety.inspect("subsequent-owner-run")?.resolved).toBe(true);
  });

  it("does not release the owner when its session is still active", async () => {
    const f = await fixture();
    await f.inspect();
    f.internal.activeRuns.set(f.owner.id, new AbortController());
    const result = await f.call("resolve_interrupted", { summary: "Inspected the workspace." });
    expect(result).toMatchObject({
      isError: true,
      output: expect.stringContaining("RECOVERY_WRITER_ACTIVE"),
    });
    expect(f.questions.list()).toHaveLength(0);
    expect(f.confirmRunStopped).not.toHaveBeenCalled();
    expect(f.repository.getSetting(`workbench.recovery.${f.owner.id}`)).toEqual({
      uncertain: ["prior-write"],
    });
    expect(f.repository.getSetting(`workbench.checkpoint.${f.owner.id}`)).toEqual(
      f.ownerCheckpoint,
    );
    expect(f.repository.getSetting(f.barrierKey)).toBeTruthy();
  });

  it("does not clear a newer owner run that appears while confirmation is pending", async () => {
    const f = await fixture();
    await f.inspect();
    const pending = f.call("resolve_interrupted", { summary: "Inspected the workspace." });
    await vi.waitFor(() => expect(f.questions.list()).toHaveLength(1));
    const newCheckpoint = {
      ...f.ownerCheckpoint,
      runId: "new-owner-run",
      uncertainTools: [{ callId: "new-write", name: "write_file", state: "executing" }],
    };
    const newRecovery = { uncertain: ["new-write"] };
    f.repository.setSetting(`workbench.checkpoint.${f.owner.id}`, newCheckpoint);
    f.repository.setSetting(`workbench.recovery.${f.owner.id}`, newRecovery);
    const result = await f.answerContinue(pending);
    expect(result).toMatchObject({
      isError: true,
      output: expect.stringContaining("RECOVERY_STATE_CHANGED"),
    });
    expect(f.confirmRunStopped).not.toHaveBeenCalled();
    expect(f.repository.getSetting(`workbench.recovery.${f.owner.id}`)).toEqual(newRecovery);
    expect(f.repository.getSetting(`workbench.checkpoint.${f.owner.id}`)).toEqual(newCheckpoint);
    expect(f.repository.getSetting(f.barrierKey)).toBeTruthy();
  });

  it("settles previously uncertain calls in the current run while preserving pending calls", async () => {
    const f = await fixture();
    f.internal.executionSafety.markUncertain("resolver-run", "current-unknown");
    await f.inspect();
    const pendingCalls = [
      { callId: "future-call", name: "read_file", state: "pending" },
      { callId: "resolver-call-2", name: "resolve_interrupted", state: "pending" },
    ];
    const currentCheckpoint = {
      ...f.ownerCheckpoint,
      runId: "resolver-run",
      state: "running",
      uncertainTools: [
        { callId: "current-unknown", name: "write_file", state: "executing" },
        ...pendingCalls,
      ],
    };
    const checkpointKey = `workbench.checkpoint.${f.resolver.id}`;
    f.repository.setSetting(checkpointKey, currentCheckpoint);
    const pending = f.call("resolve_interrupted", { summary: "Inspected the workspace." });
    const result = await f.answerContinue(pending);
    expect(result.isError, result.output).toBe(false);
    const settled = f.repository.getSetting(checkpointKey) as typeof currentCheckpoint;
    expect(settled).toMatchObject({ runId: "resolver-run", uncertainTools: pendingCalls });
    f.repository.setSetting(checkpointKey, { ...settled, state: "failed" });
    f.internal.executionSafety.finish("resolver-run");
    f.internal.executionSafety.begin(f.resolver.id, "resolver-next-run");
    expect(f.internal.executionSafety.inspect("resolver-next-run")?.resolved).toBe(true);
  });

  it("preserves a current-run checkpoint changed while confirmation is pending", async () => {
    const f = await fixture();
    f.internal.executionSafety.markUncertain("resolver-run", "current-unknown");
    await f.inspect();
    const checkpointKey = `workbench.checkpoint.${f.resolver.id}`;
    const currentCheckpoint = {
      ...f.ownerCheckpoint,
      runId: "resolver-run",
      state: "running",
      uncertainTools: [{ callId: "current-unknown", name: "write_file", state: "executing" }],
    };
    f.repository.setSetting(checkpointKey, currentCheckpoint);
    const pending = f.call("resolve_interrupted", { summary: "Inspected the workspace." });
    await vi.waitFor(() => expect(f.questions.list()).toHaveLength(1));
    const changed = {
      ...currentCheckpoint,
      uncertainTools: [
        ...currentCheckpoint.uncertainTools,
        { callId: "concurrent-write", name: "write_file", state: "executing" },
      ],
    };
    f.repository.setSetting(checkpointKey, changed);
    const result = await f.answerContinue(pending);
    expect(result).toMatchObject({
      isError: true,
      output: expect.stringContaining("RECOVERY_STATE_CHANGED"),
    });
    expect(f.confirmRunStopped).not.toHaveBeenCalled();
    expect(f.repository.getSetting(checkpointKey)).toEqual(changed);
    expect(f.repository.getSetting(f.barrierKey)).toBeTruthy();
  });

  it("does not clear an unrelated running command for a recovery no-op", async () => {
    const f = await fixture();
    f.repository.removeSetting(f.barrierKey);
    const checkpoint: ExecutionCheckpoint = {
      ...f.ownerCheckpoint,
      runId: "resolver-run",
      state: "running",
      uncertainTools: [
        { callId: "running-command", name: "exec_command", state: "executing" },
        { callId: "resolver-call-1", name: "resolve_interrupted", state: "pending" },
      ],
    };
    const checkpointKey = `workbench.checkpoint.${f.resolver.id}`;
    f.repository.setSetting(checkpointKey, checkpoint);
    const result = await f.call(
      "resolve_interrupted",
      { summary: "No recovery needed." },
      (value) =>
        f.internal.settleToolCheckpoint(
          checkpoint,
          "resolve_interrupted",
          "resolver-call-1",
          value,
          (next) => f.repository.setSetting(checkpointKey, next),
        ),
    );
    expect(result.isError, result.output).toBe(false);
    expect(f.questions.list()).toHaveLength(0);
    expect(f.repository.getSetting(checkpointKey)).toMatchObject({
      uncertainTools: [{ callId: "running-command", name: "exec_command", state: "executing" }],
    });
  });

  it("preserves unrelated executing calls when a real recovery is settled", async () => {
    const f = await fixture();
    f.internal.executionSafety.markUncertain("resolver-run", "current-unknown");
    await f.inspect();
    const checkpoint: ExecutionCheckpoint = {
      ...f.ownerCheckpoint,
      runId: "resolver-run",
      state: "running",
      uncertainTools: [
        { callId: "current-unknown", name: "write_file", state: "executing" },
        { callId: "running-command", name: "exec_command", state: "executing" },
        { callId: "future-call", name: "read_file", state: "pending" },
        { callId: "resolver-call-2", name: "resolve_interrupted", state: "pending" },
      ],
    };
    const checkpointKey = `workbench.checkpoint.${f.resolver.id}`;
    f.repository.setSetting(checkpointKey, checkpoint);
    const pending = f.call(
      "resolve_interrupted",
      { summary: "Inspected the workspace." },
      (value) =>
        f.internal.settleToolCheckpoint(
          checkpoint,
          "resolve_interrupted",
          "resolver-call-2",
          value,
          (next) => f.repository.setSetting(checkpointKey, next),
        ),
    );
    const result = await f.answerContinue(pending);
    expect(result.isError, result.output).toBe(false);
    expect(f.repository.getSetting(checkpointKey)).toMatchObject({
      uncertainTools: [
        { callId: "running-command", name: "exec_command", state: "executing" },
        { callId: "future-call", name: "read_file", state: "pending" },
      ],
    });
  });

  it.each(["unverified", "invalid"] as const)(
    "retains host-confirmed checkpoint changes when outcome validation is %s",
    async (validationStatus) => {
      const f = await fixture();
      f.internal.executionSafety.markUncertain("resolver-run", "current-unknown");
      await f.inspect();
      const checkpoint: ExecutionCheckpoint = {
        ...f.ownerCheckpoint,
        runId: "resolver-run",
        state: "running",
        uncertainTools: [
          { callId: "current-unknown", name: "write_file", state: "executing" },
          { callId: "future-call", name: "read_file", state: "pending" },
          { callId: "resolver-call-2", name: "resolve_interrupted", state: "pending" },
        ],
      };
      const checkpointKey = `workbench.checkpoint.${f.resolver.id}`;
      f.repository.setSetting(checkpointKey, checkpoint);
      const pending = f.call(
        "resolve_interrupted",
        { summary: "Inspected the workspace." },
        (value) => {
          if (!value.outcome) throw new Error("Expected a normalized recovery result");
          const outcome = {
            ...value.outcome,
            status: validationStatus === "invalid" ? ("failed" as const) : ("unverified" as const),
            isError: true,
            validation: { source: "builtin" as const, status: validationStatus },
          };
          f.internal.settleToolCheckpoint(
            checkpoint,
            "resolve_interrupted",
            "resolver-call-2",
            { ...value, isError: true, outcome },
            (next) => f.repository.setSetting(checkpointKey, next),
          );
        },
      );
      const result = await f.answerContinue(pending);
      expect(result.isError, result.output).toBe(false);
      expect(checkpoint.uncertainTools).toEqual([
        { callId: "future-call", name: "read_file", state: "pending" },
      ]);
      const settled = f.repository.getSetting(checkpointKey) as ExecutionCheckpoint;
      expect(settled.uncertainTools).toEqual(checkpoint.uncertainTools);
      expect(settled.completedTools).toBe(f.ownerCheckpoint.completedTools);
      expect(f.internal.confirmedRecoveryCheckpoints.has("resolver-run")).toBe(false);
      f.repository.setSetting(checkpointKey, { ...settled, state: "failed" });
      f.internal.executionSafety.finish("resolver-run");
      f.internal.executionSafety.begin(f.resolver.id, "resolver-next-run");
      expect(f.internal.executionSafety.inspect("resolver-next-run")?.resolved).toBe(true);
    },
  );
});
