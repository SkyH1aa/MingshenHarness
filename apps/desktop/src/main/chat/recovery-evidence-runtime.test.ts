import { mkdirSync, rmSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, SessionView } from "../../shared/domain";
import type { ExecutionCheckpoint } from "../../shared/workbench";
import { AgentProfileService } from "../agents/agent-profile-service";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { QuestionBroker } from "../permissions/question-broker";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { type ToolExecutionResult, ToolRegistry } from "../tools/tool-registry";
import type { FileLockService } from "../workspace/file-lock-service";
import type { NativeSandboxService } from "../workspace/native-sandbox-service";
import { ChatService } from "./chat-service";
import type { ExecutionSafetyService } from "./execution-safety-service";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.restoreAllMocks();
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "mingshen-recovery-evidence-"));
  const db = openDatabase(":memory:");
  const repository = new Repository(db);
  new AgentProfileService(repository);
  const session = repository.insertSession({
    title: "Recovery fixture",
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
  const controller = new AbortController();
  const questions = new QuestionBroker();
  const events: ChatStreamEvent[] = [];
  const confirmRunStopped = vi.fn();
  const hookRun = vi.fn(async () => []);
  const hookInterrupt = vi.fn(async () => []);
  const createFileCheckpoint = vi.fn(async (_input: { paths: string[] }) => undefined);
  const registry = new ToolRegistry({
    confirmRunStopped,
    runCleanupState: () => "clear",
  } as unknown as NativeSandboxService);
  const execute = vi.spyOn(registry, "execute");
  const chat = new ChatService({
    repository,
    permissions: new PermissionStore(),
    approvalBroker: new ApprovalBroker(),
    questionBroker: questions,
    providerService: {},
    pluginHookService: { run: hookRun, runInterrupt: hookInterrupt },
    snapshotService: { createFileCheckpoint },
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
    emit: (event: ChatStreamEvent) => events.push(event),
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    executeToolCall(input: {
      session: SessionView;
      runId: string;
      signal: AbortSignal;
      toolCall: { name: string; arguments: string; callId: string; index: number };
      onEffectStart?: () => void;
      onOutcomeSettled?: (result: ToolExecutionResult) => void;
    }): Promise<ToolExecutionResult>;
    settleToolCheckpoint(
      checkpoint: ExecutionCheckpoint,
      toolName: string,
      callId: string,
      result: ToolExecutionResult,
      save: (checkpoint: ExecutionCheckpoint) => void,
    ): void;
    withExternalWriter<T>(
      session: SessionView,
      runId: string,
      signal: AbortSignal,
      execute: () => Promise<T>,
    ): Promise<T>;
    workspaceBarrierKey(session: SessionView): string | null;
    commandEffects: Map<
      string,
      Map<
        string,
        {
          sessionId: string;
          callId: string;
          name: string;
          args: Record<string, unknown>;
          mutating: boolean;
          startedAt: string;
        }
      >
    >;
    runActivatedPlugins: Map<string, Set<string>>;
    runPluginHooks(
      event: "PreToolUse" | "PostToolUse" | "Stop" | "Interrupt",
      session: SessionView,
      runId: string,
      signal: AbortSignal,
    ): Promise<void>;
    executionSafety: ExecutionSafetyService;
    fileLocks: FileLockService;
  };
  const barrierKey = internal.workspaceBarrierKey(session);
  if (!barrierKey) throw new Error("Fixture workspace barrier key missing");
  const setBarrier = (runId: string, updatedAt: string) => {
    const checkpointKey = `workbench.checkpoint.${session.id}`;
    repository.setSetting(checkpointKey, {
      runId,
      state: "interrupted",
      updatedAt,
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [{ callId: "previous-write", name: "write_file", state: "executing" }],
    } satisfies ExecutionCheckpoint);
    repository.setSetting(barrierKey, {
      sessionId: session.id,
      runId,
      owners: [{ sessionId: session.id, runId }],
      updatedAt,
    });
  };
  let sequence = 0;
  const call = (
    name: string,
    args: Record<string, unknown>,
    options: { runId?: string; callId?: string } = {},
  ) =>
    internal.executeToolCall({
      session,
      runId: options.runId ?? "recovery",
      signal: controller.signal,
      toolCall: {
        name,
        arguments: JSON.stringify(args),
        callId: options.callId ?? `fixture-call-${++sequence}`,
        index: 0,
      },
    });
  const answer = async (pending: Promise<ToolExecutionResult>, option: string) => {
    await vi.waitFor(() => expect(questions.list()).toHaveLength(1));
    const request = questions.list()[0];
    expect(request).toMatchObject({ sessionId: session.id, kind: "recovery" });
    questions.answer({
      questionId: request?.id as string,
      answers: [{ id: "recovery", selectedOptions: [option], otherText: "" }],
    });
    return await pending;
  };
  const callTracked = (
    name: string,
    args: Record<string, unknown>,
    { runId, callId, onEffect }: { runId: string; callId: string; onEffect?: () => void },
  ) => {
    const checkpoint: ExecutionCheckpoint = {
      runId,
      state: "running",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [{ callId, name, state: "pending" }],
    };
    const save = (value: ExecutionCheckpoint) =>
      repository.setSetting(`workbench.checkpoint.${session.id}`, {
        ...value,
        uncertainTools: value.uncertainTools.map((tool) => ({ ...tool })),
      });
    save(checkpoint);
    const onEffectStart = vi.fn(() => {
      onEffect?.();
      checkpoint.uncertainTools = checkpoint.uncertainTools.map((tool) =>
        tool.callId === callId ? { ...tool, state: "executing" } : tool,
      );
      save(checkpoint);
    });
    const onOutcomeSettled = vi.fn((result: ToolExecutionResult) =>
      internal.settleToolCheckpoint(checkpoint, name, callId, result, save),
    );
    const result = internal.executeToolCall({
      session,
      runId,
      signal: controller.signal,
      toolCall: { name, arguments: JSON.stringify(args), callId, index: 0 },
      onEffectStart,
      onOutcomeSettled,
    });
    return { checkpoint, save, onEffectStart, onOutcomeSettled, result };
  };
  await writeFile(join(root, "state.txt"), "Current fixture state");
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
    root,
    repository,
    chat,
    session,
    controller,
    questions,
    events,
    registry,
    execute,
    confirmRunStopped,
    hookRun,
    hookInterrupt,
    createFileCheckpoint,
    internal,
    barrierKey,
    setBarrier,
    call,
    callTracked,
    answer,
  };
}

describe("recovery evidence in the real tool execution path", () => {
  it("resolves an uncertain effect with real inspection while retaining a pending previous-plan review", async () => {
    const f = await fixture();
    f.chat.workbench.update({
      sessionId: f.session.id,
      revision: 0,
      paused: true,
      steps: [
        {
          id: "previous-step",
          content: "Previous work is still pending",
          status: "in_progress",
          priority: "medium",
          updatedAt: "",
        },
      ],
    });
    const plan = f.chat.workbench.prepareTurn(f.session.id);
    expect(plan).toMatchObject({ paused: true, reviewRequired: true });
    f.setBarrier("interrupted-run", "2026-11-01T00:00:00.000Z");
    f.internal.executionSafety.begin(f.session.id, "recovery");

    const noEvidence = await f.call("resolve_interrupted", { summary: "Not yet inspected." });
    expect(noEvidence.output).toContain("RECOVERY_INSPECTION_REQUIRED");
    expect(f.questions.list()).toHaveLength(0);
    const beforeInspection = await f.call("write_file", {
      path: "result.txt",
      content: "must not be written",
    });
    expect(beforeInspection.isError).toBe(true);
    await expect(readFile(join(f.root, "result.txt"))).rejects.toMatchObject({ code: "ENOENT" });

    const inspected = await f.call(
      "read_file",
      { path: "state.txt" },
      { callId: "real-plan-recovery-read" },
    );
    expect(inspected.isError, inspected.output).toBe(false);
    expect(inspected.output).toContain("Current fixture state");
    expect(inspected.output).toContain("RECOVERY_INSPECTION_EVIDENCE");
    expect(f.internal.executionSafety.inspectionEvidence("recovery")).toContain(
      "real-plan-recovery-read",
    );

    const rejected = f.call("resolve_interrupted", { summary: "Read the current file state." });
    expect((await f.answer(rejected, "保持暂停")).isError).toBe(true);
    expect(f.internal.executionSafety.inspect("recovery")?.resolved).toBe(false);
    expect(f.repository.getSetting(f.barrierKey)).toBeTruthy();
    expect(f.chat.workbench.state(f.session.id).plan).toMatchObject({
      paused: true,
      reviewRequired: true,
    });
    expect(
      (await f.call("write_file", { path: "result.txt", content: "still blocked" })).isError,
    ).toBe(true);
    await expect(readFile(join(f.root, "result.txt"))).rejects.toMatchObject({ code: "ENOENT" });

    const accepted = f.call("resolve_interrupted", {
      summary: "Read the current file state and checked the interrupted operation.",
    });
    expect((await f.answer(accepted, "继续执行")).isError).toBe(false);
    expect(f.internal.executionSafety.inspect("recovery")?.resolved).toBe(true);
    expect(f.confirmRunStopped).toHaveBeenCalledWith("interrupted-run");
    expect(f.repository.getSetting(f.barrierKey)).toBeNull();
    const pendingPlan = f.chat.workbench.state(f.session.id).plan;
    expect(pendingPlan).toMatchObject({ paused: true, reviewRequired: true });
    const beforePlanReview = await f.call("write_file", {
      path: "result.txt",
      content: "still blocked by previous plan",
    });
    expect(beforePlanReview.output).toContain("PLAN_REVIEW_REQUIRED");
    await expect(readFile(join(f.root, "result.txt"))).rejects.toMatchObject({ code: "ENOENT" });

    const reviewed = await f.call("review_plan", {
      revision: pendingPlan.revision,
      action: "discard",
      reason: "The new task supersedes the previous plan.",
    });
    expect(reviewed.isError, reviewed.output).toBe(false);
    const written = await f.call("write_file", { path: "result.txt", content: "allowed" });
    expect(written.isError, written.output).toBe(false);
    expect(await readFile(join(f.root, "result.txt"), "utf8")).toBe("allowed");
  });

  it("offers a real host confirmation after a read and repeated blocked writes, and honors rejection", async () => {
    const f = await fixture();
    f.setBarrier("interrupted-run", "2026-11-01T00:00:00.000Z");
    f.internal.executionSafety.begin(f.session.id, "recovery");

    const inspected = await f.call("read_file", { path: "state.txt" }, { callId: "read-current" });
    expect(inspected).toMatchObject({
      isError: false,
      outcome: { validation: { status: "validated" } },
    });
    expect(inspected.output).toContain("Current fixture state");
    expect(inspected.output).toContain("RECOVERY_INSPECTION_EVIDENCE");
    expect(inspected.output).toContain("read-current");
    expect(inspected.outcome?.output).toBe(inspected.output);

    for (const content of ["blocked once", "blocked twice"]) {
      const blocked = await f.call("write_file", { path: "result.txt", content });
      expect(blocked).toMatchObject({
        isError: true,
        output: expect.stringContaining("RECOVERY_INSPECTION_REQUIRED"),
      });
    }
    await expect(readFile(join(f.root, "result.txt"))).rejects.toMatchObject({ code: "ENOENT" });

    const rejected = f.call("resolve_interrupted", { summary: "Read the current state." });
    expect(await f.answer(rejected, "保持暂停")).toMatchObject({ isError: true });
    expect(f.confirmRunStopped).not.toHaveBeenCalled();
    expect(f.repository.getSetting(f.barrierKey)).toBeTruthy();
    expect(
      (await f.call("write_file", { path: "result.txt", content: "still blocked" })).output,
    ).toContain("RECOVERY_INSPECTION_REQUIRED");

    const accepted = f.call("resolve_interrupted", {
      evidence_call_ids: [],
      summary: "Read the current state and checked the interrupted operation.",
    });
    expect(await f.answer(accepted, "继续执行")).toMatchObject({ isError: false });
    expect(f.confirmRunStopped).toHaveBeenCalledWith("interrupted-run");
    expect(f.repository.getSetting(f.barrierKey)).toBeNull();
    expect((await f.call("write_file", { path: "result.txt", content: "allowed" })).isError).toBe(
      false,
    );
    expect(await readFile(join(f.root, "result.txt"), "utf8")).toBe("allowed");
  });

  it("records the answering channel, inspection evidence, and actual recovery result", async () => {
    const f = await fixture();
    f.setBarrier("interrupted-run", "2026-11-01T00:00:00.000Z");
    f.internal.executionSafety.begin(f.session.id, "recovery");
    await f.call("read_file", { path: "state.txt" }, { callId: "read-current" });
    const pending = f.call("resolve_interrupted", { summary: "Checked the current file state." });
    await vi.waitFor(() => expect(f.questions.list()).toHaveLength(1));
    const request = f.questions.list()[0];
    f.questions.answer(
      {
        questionId: request?.id as string,
        answers: [{ id: "recovery", selectedOptions: ["继续执行"], otherText: "" }],
      },
      "api",
    );
    expect((await pending).isError).toBe(false);
    const events = f.repository
      .listTrajectory(f.session.id, "recovery")
      .filter((event) => event.type === "recovery_decision");
    expect(events).toHaveLength(2);
    expect(events.map((event) => (event.payload as { result: string }).result)).toEqual([
      "pending",
      "released",
    ]);
    for (const event of events) {
      expect(event.payload).toMatchObject({
        questionId: request?.id,
        source: "api",
        inspectionSummary: "Checked the current file state.",
        evidenceCallIds: ["read-current"],
        affectedCallIds: expect.arrayContaining(["previous-write"]),
        affectedRunIds: expect.arrayContaining(["recovery", "interrupted-run"]),
        choice: "continue",
        answeredAt: expect.any(String),
      });
      expect(Number.isFinite(Date.parse(event.createdAt))).toBe(true);
    }
    expect(f.repository.hasSetting(`workbench.recovery.${f.session.id}`)).toBe(false);
  });

  it("records a refusal and a changed state without releasing the protection", async () => {
    const f = await fixture();
    f.setBarrier("interrupted-run", "2026-11-01T00:00:00.000Z");
    f.internal.executionSafety.begin(f.session.id, "recovery");
    await f.call("read_file", { path: "state.txt" }, { callId: "read-current" });
    const refused = f.call("resolve_interrupted", { summary: "Checked the state." });
    await vi.waitFor(() => expect(f.questions.list()).toHaveLength(1));
    f.questions.answer(
      {
        questionId: f.questions.list()[0]?.id as string,
        answers: [{ id: "recovery", selectedOptions: ["保持暂停"], otherText: "" }],
      },
      "desktop",
    );
    expect((await refused).isError).toBe(true);
    const changed = f.call("resolve_interrupted", { summary: "Checked the state again." });
    await vi.waitFor(() => expect(f.questions.list()).toHaveLength(1));
    f.setBarrier("another-interrupted-run", "2026-11-02T00:00:00.000Z");
    f.questions.answer(
      {
        questionId: f.questions.list()[0]?.id as string,
        answers: [{ id: "recovery", selectedOptions: ["继续执行"], otherText: "" }],
      },
      "desktop",
    );
    expect((await changed).output).toContain("RECOVERY_STATE_CHANGED");
    const payloads = f.repository
      .listTrajectory(f.session.id, "recovery")
      .filter((event) => event.type === "recovery_decision")
      .map((event) => event.payload);
    expect(payloads).toEqual([
      expect.objectContaining({ source: "desktop", choice: "keep_paused", result: "blocked" }),
      expect.objectContaining({ source: "desktop", choice: "continue", result: "pending" }),
      expect.objectContaining({ source: "desktop", choice: "continue", result: "state_changed" }),
    ]);
    expect(f.repository.getSetting(f.barrierKey)).toBeTruthy();
    expect(f.confirmRunStopped).not.toHaveBeenCalled();
  });

  it("rolls back release when the final recovery audit cannot be saved", async () => {
    const f = await fixture();
    f.setBarrier("interrupted-run", "2026-11-01T00:00:00.000Z");
    f.internal.executionSafety.begin(f.session.id, "recovery");
    await f.call("read_file", { path: "state.txt" }, { callId: "read-current" });
    const append = f.repository.appendTrajectoryEvent.bind(f.repository);
    vi.spyOn(f.repository, "appendTrajectoryEvent").mockImplementation((event) => {
      if (
        event.type === "recovery_decision" &&
        (event.payload as { result?: string }).result === "released"
      )
        throw new Error("fixture audit write failure");
      return append(event);
    });
    const pending = f.call("resolve_interrupted", { summary: "Checked the state." });
    const result = await f.answer(pending, "继续执行");
    expect(result.isError).toBe(true);
    expect(f.repository.getSetting(f.barrierKey)).toBeTruthy();
    expect(f.repository.getSetting(`workbench.recovery.${f.session.id}`)).toBeTruthy();
    expect(f.internal.executionSafety.inspect("recovery")?.resolved).toBe(false);
    expect(
      f.repository
        .listTrajectory(f.session.id, "recovery")
        .filter((event) => event.type === "recovery_decision")
        .map((event) => (event.payload as { result: string }).result),
    ).toEqual(["pending", "cleanup_failed"]);
    expect((await f.call("write_file", { path: "blocked.txt", content: "no" })).isError).toBe(true);
  });

  it("does not begin cleanup when the accepted decision cannot be recorded", async () => {
    const f = await fixture();
    f.setBarrier("interrupted-run", "2026-11-01T00:00:00.000Z");
    f.internal.executionSafety.begin(f.session.id, "recovery");
    await f.call("read_file", { path: "state.txt" }, { callId: "read-current" });
    const append = f.repository.appendTrajectoryEvent.bind(f.repository);
    vi.spyOn(f.repository, "appendTrajectoryEvent").mockImplementation((event) => {
      if (event.type === "recovery_decision") throw new Error("fixture audit write failure");
      return append(event);
    });
    const pending = f.call("resolve_interrupted", { summary: "Checked the state." });
    expect((await f.answer(pending, "继续执行")).isError).toBe(true);
    expect(f.confirmRunStopped).not.toHaveBeenCalled();
    expect(f.repository.getSetting(f.barrierKey)).toBeTruthy();
    expect(f.internal.executionSafety.inspect("recovery")?.resolved).toBe(false);
  });

  it("rejects fabricated, failed and other-run inspection IDs instead of showing a confirmation", async () => {
    const f = await fixture();
    f.setBarrier("interrupted-run", "2026-11-01T00:00:00.000Z");
    f.internal.executionSafety.begin(f.session.id, "other-run");
    expect(
      (
        await f.call(
          "read_file",
          { path: "state.txt" },
          { runId: "other-run", callId: "other-read" },
        )
      ).isError,
    ).toBe(false);
    f.internal.executionSafety.begin(f.session.id, "recovery");
    expect(
      (await f.call("read_file", { path: "missing.txt" }, { callId: "failed-read" })).isError,
    ).toBe(true);
    for (const evidence of [undefined, ["invented"], ["failed-read"], ["other-read"]]) {
      const result = await f.call("resolve_interrupted", {
        ...(evidence ? { evidence_call_ids: evidence } : {}),
        summary: "Attempted to inspect state.",
      });
      expect(result.isError).toBe(true);
      expect(f.questions.list()).toHaveLength(0);
    }
    expect(f.repository.getSetting(f.barrierKey)).toBeTruthy();
    expect((await f.call("write_file", { path: "result.txt", content: "blocked" })).isError).toBe(
      true,
    );
  });

  it("invalidates old inspection evidence when a workspace barrier changes", async () => {
    const f = await fixture();
    f.setBarrier("interrupted-run", "2026-11-01T00:00:00.000Z");
    f.internal.executionSafety.begin(f.session.id, "recovery");
    expect((await f.call("read_file", { path: "state.txt" }, { callId: "old-read" })).isError).toBe(
      false,
    );
    f.setBarrier("another-interrupted-run", "2026-11-02T00:00:00.000Z");

    const stale = await f.call("resolve_interrupted", {
      evidence_call_ids: ["old-read"],
      summary: "Read the old state.",
    });
    expect(stale.isError).toBe(true);
    expect(f.questions.list()).toHaveLength(0);
    expect((await f.call("read_file", { path: "state.txt" }, { callId: "new-read" })).isError).toBe(
      false,
    );
    const accepted = f.call("resolve_interrupted", { summary: "Read the new state." });
    expect((await f.answer(accepted, "继续执行")).isError).toBe(false);
    expect(f.confirmRunStopped).toHaveBeenCalledWith("another-interrupted-run");
  });

  it("invalidates evidence again if a workspace barrier changes back to an older revision", async () => {
    const f = await fixture();
    f.setBarrier("first-interrupted-run", "2026-11-01T00:00:00.000Z");
    f.internal.executionSafety.begin(f.session.id, "recovery");
    expect((await f.call("read_file", { path: "state.txt" }, { callId: "read-a" })).isError).toBe(
      false,
    );
    f.setBarrier("second-interrupted-run", "2026-11-02T00:00:00.000Z");
    expect((await f.call("read_file", { path: "state.txt" }, { callId: "read-b" })).isError).toBe(
      false,
    );
    f.setBarrier("first-interrupted-run", "2026-11-01T00:00:00.000Z");
    const stale = await f.call("resolve_interrupted", {
      evidence_call_ids: ["read-b"],
      summary: "Read the intermediate state.",
    });
    expect(stale.isError).toBe(true);
    expect(f.questions.list()).toHaveLength(0);
    expect(
      (await f.call("read_file", { path: "state.txt" }, { callId: "read-a-again" })).isError,
    ).toBe(false);
    const accepted = f.call("resolve_interrupted", { summary: "Read the current state." });
    expect((await f.answer(accepted, "继续执行")).isError).toBe(false);
  });

  it("does not accept a read that finished after a concurrent new uncertainty", async () => {
    const f = await fixture();
    f.setBarrier("interrupted-run", "2026-11-01T00:00:00.000Z");
    f.internal.executionSafety.begin(f.session.id, "recovery");
    let releaseRead = () => {};
    let markReadComplete = () => {};
    const release = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const readComplete = new Promise<void>((resolve) => {
      markReadComplete = resolve;
    });
    f.execute.mockImplementationOnce(async (name, args, context) => {
      const result = await ToolRegistry.prototype.execute.call(f.registry, name, args, context);
      markReadComplete();
      await release;
      return result;
    });
    const reading = f.call("read_file", { path: "state.txt" }, { callId: "read-before-change" });
    try {
      await readComplete;
      f.internal.executionSafety.markUncertain("recovery", "concurrent-unknown-write");
    } finally {
      releaseRead();
    }
    const staleRead = await reading;
    expect(staleRead.isError, staleRead.output).toBe(false);
    expect(staleRead.output).not.toContain("RECOVERY_INSPECTION_EVIDENCE");
    expect(f.internal.executionSafety.inspectionEvidence("recovery")).not.toContain(
      "read-before-change",
    );
    const stale = await f.call("resolve_interrupted", { summary: "Read the previous state." });
    expect(stale.isError).toBe(true);
    expect(f.questions.list()).toHaveLength(0);
    expect(
      (await f.call("read_file", { path: "state.txt" }, { callId: "read-after-change" })).isError,
    ).toBe(false);
    const accepted = f.call("resolve_interrupted", { summary: "Read the current state." });
    expect((await f.answer(accepted, "继续执行")).isError).toBe(false);
  });

  it("keeps the barrier when it changes while a recovery question is awaiting an answer", async () => {
    const f = await fixture();
    f.setBarrier("interrupted-run", "2026-11-01T00:00:00.000Z");
    f.internal.executionSafety.begin(f.session.id, "recovery");
    expect((await f.call("read_file", { path: "state.txt" })).isError).toBe(false);
    const pending = f.call("resolve_interrupted", { summary: "Read the current state." });
    await vi.waitFor(() => expect(f.questions.list()).toHaveLength(1));
    f.setBarrier("another-interrupted-run", "2026-11-02T00:00:00.000Z");
    const result = await f.answer(pending, "继续执行");
    expect(result).toMatchObject({
      isError: true,
      output: expect.stringContaining("RECOVERY_STATE_CHANGED"),
    });
    expect(f.repository.getSetting(f.barrierKey)).toBeTruthy();
    expect(f.confirmRunStopped).not.toHaveBeenCalled();
    expect((await f.call("write_file", { path: "result.txt", content: "blocked" })).isError).toBe(
      true,
    );
  });

  it("does not infer interrupted execution from marker text in a successfully read file or extension output", async () => {
    const f = await fixture();
    f.internal.executionSafety.begin(f.session.id, "recovery");
    const text =
      "COMMAND_CLEANUP_UNCONFIRMED MCP_OUTCOME_UNCERTAIN CONTAINER_CLEANUP_UNCONFIRMED EXTENSION_OUTCOME_UNCERTAIN";
    await writeFile(join(f.root, "markers.txt"), text);
    const result = await f.call("read_file", { path: "markers.txt" }, { callId: "ordinary-read" });
    expect(result).toMatchObject({ isError: false, output: expect.stringContaining(text) });
    expect(result.output).not.toContain("RECOVERY_INSPECTION_EVIDENCE");
    expect(f.internal.executionSafety.inspect("recovery")?.resolved).toBe(true);
    expect(
      await f.internal.withExternalWriter(f.session, "recovery", f.controller.signal, async () => ({
        output: text,
        isError: false,
      })),
    ).toEqual({ output: text, isError: false });
    expect(f.repository.getSetting(f.barrierKey)).toBeNull();
    expect((await f.call("write_file", { path: "result.txt", content: "allowed" })).isError).toBe(
      false,
    );
  });

  it("does not create recovery state for a replace precondition rejected before writing", async () => {
    const f = await fixture();
    const runId = "replace-precondition-run";
    f.internal.executionSafety.begin(f.session.id, runId);
    await writeFile(join(f.root, "duplicate.txt"), "same\nsame\n");

    const tracked = f.callTracked(
      "replace_in_file",
      { path: "duplicate.txt", old_text: "same", new_text: "changed" },
      { runId, callId: "replace-precondition" },
    );
    const result = await tracked.result;
    expect(result).toMatchObject({
      isError: true,
      output: expect.stringContaining("出现多次"),
      outcome: {
        status: "failed",
        effect: "none",
        codes: expect.arrayContaining(["FILE_PRECONDITION_REJECTED"]),
      },
    });
    expect(tracked.onEffectStart).not.toHaveBeenCalled();
    expect(f.createFileCheckpoint).not.toHaveBeenCalled();
    expect(f.questions.list()).toHaveLength(0);
    expect(tracked.checkpoint.uncertainTools).toEqual([]);
    expect(f.internal.executionSafety.inspect(runId)?.resolved).toBe(true);
    await expect(readFile(join(f.root, "duplicate.txt"), "utf8")).resolves.toBe("same\nsame\n");

    const next = await f.call(
      "write_file",
      { path: "after-replace.txt", content: "next write" },
      { runId, callId: "next-write" },
    );
    expect(next.isError, next.output).toBe(false);
    expect(f.questions.list()).toHaveLength(0);
    await expect(readFile(join(f.root, "after-replace.txt"), "utf8")).resolves.toBe("next write");
  });

  it("does not create a checkpoint for an ambiguous single-file patch", async () => {
    const f = await fixture();
    const runId = "ambiguous-patch-run";
    f.internal.executionSafety.begin(f.session.id, runId);
    await writeFile(join(f.root, "duplicate.txt"), "same\nsame\n");
    const tracked = f.callTracked(
      "apply_patch",
      {
        patch: [
          "*** Begin Patch",
          "*** Update File: duplicate.txt",
          "@@",
          "-same",
          "+changed",
          "*** End Patch",
        ].join("\n"),
      },
      { runId, callId: "ambiguous-patch" },
    );
    expect(await tracked.result).toMatchObject({
      isError: true,
      output: expect.stringContaining("出现多次"),
      outcome: {
        status: "failed",
        effect: "none",
        codes: expect.arrayContaining(["FILE_PRECONDITION_REJECTED"]),
      },
    });
    expect(tracked.onEffectStart).not.toHaveBeenCalled();
    expect(f.createFileCheckpoint).not.toHaveBeenCalled();
    expect(tracked.checkpoint.uncertainTools).toEqual([]);
    expect(f.repository.getSetting(f.barrierKey)).toBeNull();
    await expect(readFile(join(f.root, "duplicate.txt"), "utf8")).resolves.toBe("same\nsame\n");
    const next = await f.call(
      "write_file",
      { path: "after-ambiguous.txt", content: "next write" },
      { runId, callId: "next-after-ambiguous" },
    );
    expect(next.isError, next.output).toBe(false);
    expect(f.questions.list()).toHaveLength(0);
  });

  it("does not mark an unstarted write uncertain when saving its executing checkpoint fails", async () => {
    const f = await fixture();
    const runId = "checkpoint-before-write-run";
    f.internal.executionSafety.begin(f.session.id, runId);
    const target = join(f.root, "checkpoint.txt");
    await writeFile(target, "original\n");
    const tracked = f.callTracked(
      "write_file",
      { path: "checkpoint.txt", content: "replacement\n" },
      {
        runId,
        callId: "checkpoint-write",
        onEffect: () => {
          throw new Error("checkpoint could not be persisted");
        },
      },
    );

    const result = await tracked.result;
    expect(result).toMatchObject({
      isError: true,
      output: expect.stringContaining("checkpoint could not be persisted"),
      outcome: { effect: "none" },
    });
    expect(tracked.onEffectStart).toHaveBeenCalledOnce();
    expect(tracked.checkpoint.uncertainTools).toEqual([]);
    expect(f.internal.executionSafety.inspect(runId)?.resolved).toBe(true);
    expect(f.repository.getSetting(f.barrierKey)).toBeNull();
    expect(f.questions.list()).toHaveLength(0);
    await expect(readFile(target, "utf8")).resolves.toBe("original\n");
    const next = await f.call(
      "write_file",
      { path: "after-checkpoint-error.txt", content: "next write" },
      { runId, callId: "next-write-after-checkpoint-error" },
    );
    expect(next.isError, next.output).toBe(false);
  });

  it("settles completed patch blocks when a later file checkpoint cannot be created", async () => {
    const f = await fixture();
    const runId = "partial-patch-checkpoint-run";
    f.internal.executionSafety.begin(f.session.id, runId);
    const first = join(f.root, "first.txt");
    const second = join(f.root, "second.txt");
    await writeFile(first, "first old\n");
    await writeFile(second, "second old\n");
    f.createFileCheckpoint.mockImplementation(async ({ paths }) => {
      if (paths.includes(second)) throw new Error("checkpoint unavailable");
    });
    const tracked = f.callTracked(
      "apply_patch",
      {
        patch: [
          "*** Begin Patch",
          "*** Update File: first.txt",
          "@@",
          "-first old",
          "+first new",
          "*** Update File: second.txt",
          "@@",
          "-second old",
          "+second new",
          "*** End Patch",
        ].join("\n"),
      },
      { runId, callId: "partial-patch-checkpoint" },
    );
    const result = await tracked.result;
    expect(result).toMatchObject({
      isError: true,
      fileMutationSettled: "partial_patch",
      fileChanges: [{ path: first, changeType: "modified" }],
      outcome: { effect: "confirmed", codes: expect.arrayContaining(["PARTIAL_PATCH_COMPLETED"]) },
      output: expect.stringContaining("do not replay the entire patch"),
    });
    expect(tracked.onEffectStart).toHaveBeenCalledOnce();
    expect(tracked.checkpoint.uncertainTools).toEqual([]);
    expect(f.internal.executionSafety.inspect(runId)?.resolved).toBe(true);
    expect(f.repository.getSetting(f.barrierKey)).toBeNull();
    expect(f.questions.list()).toHaveLength(0);
    await expect(readFile(first, "utf8")).resolves.toBe("first new\n");
    await expect(readFile(second, "utf8")).resolves.toBe("second old\n");
    const next = await f.call(
      "write_file",
      { path: "after-partial-checkpoint.txt", content: "next write" },
      { runId, callId: "next-write-after-partial-checkpoint" },
    );
    expect(next.isError, next.output).toBe(false);
  });

  it("accounts for completed partial patches without blocking the next write", async () => {
    const f = await fixture();
    const runId = "partial-patch-run";
    f.internal.executionSafety.begin(f.session.id, runId);
    await writeFile(join(f.root, "first.txt"), "first old\n");
    await writeFile(join(f.root, "second.txt"), "duplicate\nduplicate\n");

    const tracked = f.callTracked(
      "apply_patch",
      {
        patch: [
          "*** Begin Patch",
          "*** Update File: first.txt",
          "@@",
          "-first old",
          "+first new",
          "*** Update File: second.txt",
          "@@",
          "-duplicate",
          "+replacement",
          "*** End Patch",
        ].join("\n"),
      },
      { runId, callId: "partial-patch" },
    );
    const result = await tracked.result;
    expect(result).toMatchObject({
      isError: true,
      fileMutationSettled: "partial_patch",
      outcome: {
        status: "failed",
        effect: "confirmed",
        codes: expect.arrayContaining(["PARTIAL_PATCH_COMPLETED"]),
      },
      fileChanges: [{ path: join(f.root, "first.txt"), changeType: "modified" }],
    });
    expect(tracked.onEffectStart).toHaveBeenCalledOnce();
    expect(tracked.checkpoint.uncertainTools).toEqual([]);
    expect(f.questions.list()).toHaveLength(0);
    expect(f.internal.executionSafety.inspect(runId)?.resolved).toBe(true);
    expect(f.repository.getSetting(`workbench.ledger.${f.session.id}`)).toEqual(
      expect.arrayContaining([expect.objectContaining({ callId: "partial-patch", isError: true })]),
    );
    await expect(readFile(join(f.root, "first.txt"), "utf8")).resolves.toBe("first new\n");
    await expect(readFile(join(f.root, "second.txt"), "utf8")).resolves.toBe(
      "duplicate\nduplicate\n",
    );

    const next = await f.call(
      "write_file",
      { path: "after-patch.txt", content: "next write" },
      { runId, callId: "next-write-after-patch" },
    );
    expect(next.isError, next.output).toBe(false);
    expect(f.questions.list()).toHaveLength(0);
    await expect(readFile(join(f.root, "after-patch.txt"), "utf8")).resolves.toBe("next write");
  });

  it("keeps a genuinely failed write blocked after a partial patch", async () => {
    const f = await fixture();
    const runId = "uncertain-patch-run";
    f.internal.executionSafety.begin(f.session.id, runId);
    const first = join(f.root, "first.txt");
    const second = join(f.root, "second.txt");
    await writeFile(first, "first old\n");
    await writeFile(second, "second old\n");
    let effects = 0;
    const tracked = f.callTracked(
      "apply_patch",
      {
        patch: [
          "*** Begin Patch",
          "*** Update File: first.txt",
          "@@",
          "-first old",
          "+first new",
          "*** Update File: second.txt",
          "@@",
          "-second old",
          "+second new",
          "*** End Patch",
        ].join("\n"),
      },
      {
        runId,
        callId: "uncertain-patch",
        onEffect: () => {
          if (++effects === 2) {
            rmSync(second);
            mkdirSync(second);
          }
        },
      },
    );
    const result = await tracked.result;
    expect(result).toMatchObject({
      isError: true,
      outcome: {
        effect: "uncertain",
        codes: expect.arrayContaining(["SIDE_EFFECT_UNCERTAIN"]),
      },
    });
    expect(result.fileMutationSettled).toBeUndefined();
    expect(tracked.checkpoint.uncertainTools).toEqual([
      { callId: "uncertain-patch", name: "apply_patch", state: "executing" },
    ]);
    expect(f.internal.executionSafety.inspect(runId)?.resolved).toBe(false);
    expect(f.repository.getSetting(f.barrierKey)).toBeTruthy();
    expect(
      await f.call(
        "write_file",
        { path: "blocked.txt", content: "not written" },
        { runId, callId: "blocked-after-uncertainty" },
      ),
    ).toMatchObject({
      isError: true,
      output: expect.stringContaining("RECOVERY_INSPECTION_REQUIRED"),
    });
    expect(f.questions.list()).toHaveLength(0);
    await expect(readFile(first, "utf8")).resolves.toBe("first new\n");
    await expect(readFile(join(f.root, "blocked.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("settles a naturally failed host command without replaying its partial work after interruption", async () => {
    const f = await fixture();
    const args = {
      command: "Add-Content -LiteralPath 'command-result.txt' -Value 'once'; exit 7",
    };
    f.internal.executionSafety.begin(f.session.id, "initial-run");
    const result = await f.call("run_command", args, {
      runId: "initial-run",
      callId: "failed-command",
    });
    expect(result, result.output).toMatchObject({
      isError: true,
      outcome: {
        status: "failed",
        effect: "confirmed",
        validation: { status: "validated" },
      },
    });
    expect(await readFile(join(f.root, "command-result.txt"), "utf8")).toMatch(/^once\r?\n$/);
    expect(f.repository.getSetting(f.barrierKey)).toBeNull();
    expect(f.internal.executionSafety.inspect("initial-run")?.resolved).toBe(true);

    f.internal.executionSafety.markUncertain("initial-run", "subsequent-unknown-write");
    f.internal.executionSafety.finish("initial-run");
    f.internal.executionSafety.begin(f.session.id, "recovery");
    const callsBefore = f.execute.mock.calls.length;
    const repeated = await f.call("run_command", args, { callId: "retry-failed-command" });
    expect(repeated).toMatchObject({
      isError: true,
      output: expect.stringContaining("was NOT replayed"),
    });
    expect(f.execute).toHaveBeenCalledTimes(callsBefore);
    expect(await readFile(join(f.root, "command-result.txt"), "utf8")).toMatch(/^once\r?\n$/);
  });

  it("links cleanup failure from write_stdin to the original command and clears only those checkpoints after confirmation", async () => {
    const f = await fixture();
    const runId = "command-run";
    const commandSessionId = "command-session";
    const originalCallId = "original-exec";
    const inputCallId = "failed-stdin";
    f.internal.executionSafety.begin(f.session.id, runId);
    f.internal.commandEffects.set(
      runId,
      new Map([
        [
          commandSessionId,
          {
            sessionId: f.session.id,
            callId: originalCallId,
            name: "exec_command",
            args: { command: "echo fixture" },
            mutating: true,
            startedAt: new Date().toISOString(),
          },
        ],
      ]),
    );
    vi.spyOn(f.registry, "commandSessions").mockReturnValue([
      {
        id: commandSessionId,
        sessionId: f.session.id,
        runId,
        command: "echo fixture",
        cwd: f.root,
        running: true,
        securityScope: "fixture",
        exitCode: null,
        isError: false,
      },
    ]);
    f.execute.mockResolvedValueOnce({
      output: "COMMAND_CLEANUP_UNCONFIRMED: fixture cleanup failed",
      isError: true,
      cleanupUnconfirmed: true,
    });
    const result = await f.call(
      "write_stdin",
      { session_id: commandSessionId, chars: "work" },
      { runId, callId: inputCallId },
    );
    expect(result).toMatchObject({ isError: true, cleanupUnconfirmed: true });
    expect(result.commandSession).toBeUndefined();
    expect(f.internal.executionSafety.inspect(runId)?.uncertain).toEqual(
      expect.arrayContaining([inputCallId, originalCallId]),
    );

    const checkpoint: ExecutionCheckpoint = {
      runId,
      state: "running",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [
        { callId: originalCallId, name: "exec_command", state: "executing" },
        { callId: inputCallId, name: "write_stdin", state: "executing" },
        { callId: "unrelated", name: "write_file", state: "executing" },
        { callId: "later-read", name: "read_file", state: "pending" },
      ],
    };
    const checkpointKey = `workbench.checkpoint.${f.session.id}`;
    f.repository.setSetting(checkpointKey, checkpoint);
    expect((await f.call("read_file", { path: "state.txt" }, { runId })).isError).toBe(false);
    const pending = f.call(
      "resolve_interrupted",
      { summary: "Checked the current workspace and command state." },
      { runId },
    );
    expect((await f.answer(pending, "继续执行")).isError).toBe(false);
    expect(f.repository.getSetting(checkpointKey)).toMatchObject({
      uncertainTools: [
        { callId: "unrelated", name: "write_file", state: "executing" },
        { callId: "later-read", name: "read_file", state: "pending" },
      ],
    });
  });

  it("displays a host confirmation even when the factual summary has 4000 characters", async () => {
    const f = await fixture();
    f.setBarrier("interrupted-run", "2026-11-01T00:00:00.000Z");
    f.internal.executionSafety.begin(f.session.id, "recovery");
    expect((await f.call("read_file", { path: "state.txt" })).isError).toBe(false);
    const summary = "state ".repeat(666) + "x".repeat(4);
    expect(summary).toHaveLength(4000);
    const pending = f.call("resolve_interrupted", { summary });
    await vi.waitFor(() => expect(f.questions.list()).toHaveLength(1));
    const request = f.questions.list()[0];
    expect(request).toMatchObject({ kind: "recovery" });
    expect(request?.question.length).toBeLessThanOrEqual(2000);
    expect(request?.question).toContain(summary.slice(0, 100));
    expect(request?.question).toContain("仅检查文件不能证明");
    expect((await f.answer(pending, "继续执行")).isError).toBe(false);
  });

  it("treats an unnecessary recovery call as a no-op without asking the user", async () => {
    const f = await fixture();
    f.internal.executionSafety.begin(f.session.id, "recovery");
    const result = await f.call("resolve_interrupted", { summary: "No operation is pending." });
    expect(result.isError, result.output).toBe(false);
    expect(f.questions.list()).toHaveLength(0);
    expect(f.repository.getSetting(f.barrierKey)).toBeNull();
    expect(f.confirmRunStopped).not.toHaveBeenCalled();
    expect((await f.call("write_file", { path: "result.txt", content: "allowed" })).isError).toBe(
      false,
    );
  });

  it("skips active action hooks during inspection while still dispatching Interrupt notifications", async () => {
    const f = await fixture();
    f.repository.insertExtension({
      id: "fixture-plugin",
      type: "plugin",
      name: "Fixture plugin",
      description: "Recovery hook fixture",
      sourcePath: f.root,
      installedPath: f.root,
      manifestJson: "{}",
      contentHash: "fixture-plugin-hash",
    });
    f.internal.runActivatedPlugins.set("recovery", new Set(["fixture-plugin"]));
    f.setBarrier("interrupted-run", "2026-11-01T00:00:00.000Z");
    f.internal.executionSafety.begin(f.session.id, "recovery");
    const inspected = await f.call(
      "read_file",
      { path: "state.txt" },
      { callId: "hook-safe-read" },
    );
    expect(inspected.isError, inspected.output).toBe(false);
    expect(inspected.output).toContain("RECOVERY_INSPECTION_EVIDENCE");
    await f.internal.runPluginHooks("Stop", f.session, "recovery", f.controller.signal);
    expect(f.hookRun).not.toHaveBeenCalled();
    expect(
      f.events.some(
        (event) =>
          event.type === "activity" &&
          /hook:(?:PreToolUse|PostToolUse|Stop)/.test(event.activity.id),
      ),
    ).toBe(false);
    await f.internal.runPluginHooks("Interrupt", f.session, "recovery", f.controller.signal);
    expect(f.hookInterrupt).toHaveBeenCalledOnce();
    expect(f.internal.executionSafety.inspectionEvidence("recovery")).toContain("hook-safe-read");
    const pending = f.call("resolve_interrupted", { summary: "Read the current state." });
    expect((await f.answer(pending, "保持暂停")).isError).toBe(true);
    expect(f.repository.getSetting(f.barrierKey)).toBeTruthy();
  });
});
