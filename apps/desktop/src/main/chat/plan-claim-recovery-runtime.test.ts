import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionTodo, SessionView } from "../../shared/domain";
import { AgentProfileService } from "../agents/agent-profile-service";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { QuestionBroker } from "../permissions/question-broker";
import { RuntimeService } from "../runtime/runtime-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { type ToolExecutionResult, ToolRegistry } from "../tools/tool-registry";
import { PlanClaimService } from "../workbench/plan-claim-service";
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
  const root = await mkdtemp(join(tmpdir(), "mingshen-claim-recovery-"));
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  new AgentProfileService(repository);
  const createSession = (title: string, parentSessionId?: string) =>
    repository.insertSession({
      title,
      ...(parentSessionId ? { parentSessionId } : {}),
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
  const configureModel = (owner: SessionView) => {
    const provider = repository.insertProvider({
      name: "Fixture",
      baseUrl: "http://127.0.0.1:1/v1",
      protocol: "openai_responses",
      authMode: "bearer",
      customHeaderName: null,
    });
    repository.insertModel({
      providerId: provider.id,
      modelId: "fixture",
      displayName: "Fixture",
      contextWindow: 10000,
      maxOutputTokens: 1000,
      inputModalities: ["text"],
      outputModalities: ["text"],
      toolCalls: false,
      parallelToolCalls: false,
      reasoningLevels: ["none"],
      anthropicNoneBehavior: "disabled",
    });
    const model = repository.getProvider(provider.id)?.models[0];
    if (!model) throw new Error("Fixture model missing");
    repository.updateSession(owner.id, { providerId: provider.id, modelId: model.id });
  };
  const session = createSession("Canonical plan");
  const child = createSession("Old delegated owner", session.id);
  const runtime = new RuntimeService(database, repository);
  const planClaims = new PlanClaimService(database, repository);
  const questions = new QuestionBroker();
  const confirmRunStopped = vi.fn();
  const runCleanupState = vi.fn((): "clear" | "active" | "uncertain" => "clear");
  const registry = new ToolRegistry({
    confirmRunStopped,
    cancelRun: async () => undefined,
    shutdown: async () => undefined,
    runCleanupState,
  } as unknown as NativeSandboxService);
  const chat = new ChatService({
    repository,
    runtimeService: runtime,
    planClaims,
    permissions: new PermissionStore(),
    approvalBroker: new ApprovalBroker(),
    questionBroker: questions,
    agentProfileService: { syncWorkspace: async () => undefined },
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
    }): Promise<ToolExecutionResult>;
    settleRunPlanStepClaims(
      runId: string,
      outcome: "completed" | "failed" | "interrupted",
      cleanupFailed: boolean,
    ): boolean;
    workspaceBarrierKey(session: SessionView): string | null;
    executionSafety: ExecutionSafetyService;
    acceptedRunIds: Map<string, string>;
    activeRuns: Map<string, AbortController>;
    runPromises: Map<string, Promise<unknown>>;
    activePlanStepClaims: Map<string, Map<string, { heartbeat: ReturnType<typeof setInterval> }>>;
    pendingPlanStepClaims: Map<
      string,
      {
        planSessionId: string;
        ownerSessionId: string;
        agentProfileId: string;
        stepId: string;
        revision: number;
      }
    >;
    fileLocks: FileLockService;
  };
  const todo: SessionTodo = {
    id: "report-step",
    content: "Prepare and validate the report",
    status: "pending",
    priority: "medium",
    updatedAt: new Date().toISOString(),
    dependsOn: [],
  };
  const initialPlan = chat.workbench.update({ sessionId: session.id, revision: 0, steps: [todo] });
  const controller = new AbortController();
  await writeFile(join(root, "state.txt"), "Current fixture state", "utf8");
  const admit = (owner: SessionView, key: string) => {
    const run = runtime.admitTurn({
      sessionId: owner.id,
      idempotencyKey: key,
      requestHash: "a".repeat(64),
      source: "desktop",
    });
    runtime.transitionRun(run.runId, "running", null);
    return run.runId;
  };
  const activate = (owner: SessionView, runId: string) => {
    internal.acceptedRunIds.set(owner.id, runId);
    internal.activeRuns.set(owner.id, new AbortController());
    internal.runPromises.set(runId, Promise.resolve("fixture"));
    internal.executionSafety.begin(owner.id, runId);
  };
  const createOldClaim = (owner: SessionView, runId: string) =>
    planClaims.begin({
      sessionId: session.id,
      ownerSessionId: owner.id,
      runId,
      stepId: todo.id,
      revision: initialPlan.revision,
    }).claim;
  const expire = (claimId: string) => {
    database
      .prepare("update plan_step_claims set lease_until = ? where id = ?")
      .run("2000-01-01T00:00:00.000Z", claimId);
    expect(planClaims.getClaim(claimId)?.status).toBe("stale");
  };
  let sequence = 0;
  const call = (owner: SessionView, runId: string, name: string, args: Record<string, unknown>) =>
    internal.executeToolCall({
      session: owner,
      runId,
      signal: controller.signal,
      toolCall: {
        name,
        arguments: JSON.stringify(args),
        callId: `fixture-call-${++sequence}`,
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
  cleanups.push(async () => {
    controller.abort();
    for (const active of internal.activeRuns.values()) active.abort();
    await chat.shutdown();
    for (const claims of internal.activePlanStepClaims.values())
      for (const claim of claims.values()) clearInterval(claim.heartbeat);
    internal.activePlanStepClaims.clear();
    database.close();
    const temp = resolve(await realpath(tmpdir()));
    const target = resolve(await realpath(root));
    if (!target.toLowerCase().startsWith(`${temp}${sep}`.toLowerCase()))
      throw new Error(`Fixture path escaped the temporary directory: ${target}`);
    await rm(target, { recursive: true, force: true });
  });
  return {
    root,
    database,
    repository,
    runtime,
    planClaims,
    questions,
    confirmRunStopped,
    runCleanupState,
    registry,
    chat,
    internal,
    session,
    child,
    createSession,
    configureModel,
    initialPlan,
    todo,
    admit,
    activate,
    createOldClaim,
    expire,
    call,
    answer,
  };
}

describe("plan claim recovery through the chat runtime", () => {
  it.each(["completed", "failed", "interrupted"] as const)(
    "returns an unfinished active step to pending after a safely settled %s run",
    async (outcome) => {
      const f = await fixture();
      const oldRun = f.admit(f.session, `settled-${outcome}`);
      const claim = f.createOldClaim(f.session, oldRun);
      f.chat.workbench.checkpoint(f.session.id, {
        runId: oldRun,
        state: outcome,
        updatedAt: new Date().toISOString(),
        lastSafeTool: null,
        lastSafeCallId: null,
        completedTools: 0,
        uncertainTools: [],
      });

      expect(f.internal.settleRunPlanStepClaims(oldRun, outcome, false)).toBe(true);
      expect(f.planClaims.getClaim(claim.id)?.status).toBe("released");
      expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("pending");
    },
  );

  it("retains a claim and its in-progress step when final cleanup is uncertain", async () => {
    const f = await fixture();
    const oldRun = f.admit(f.session, "uncertain-cleanup-run");
    const claim = f.createOldClaim(f.session, oldRun);

    expect(f.internal.settleRunPlanStepClaims(oldRun, "interrupted", true)).toBe(true);
    expect(f.planClaims.getClaim(claim.id)?.status).toBe("stale");
    expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("in_progress");
  });

  it("releases a delegated claim when normal send preparation fails before any execution", async () => {
    const f = await fixture();
    f.configureModel(f.child);
    f.internal.pendingPlanStepClaims.set(f.child.id, {
      planSessionId: f.session.id,
      ownerSessionId: f.child.id,
      agentProfileId: f.child.agentProfileId,
      stepId: f.todo.id,
      revision: f.initialPlan.revision,
    });
    let claimId = "";
    vi.spyOn(f.chat.workbench, "prepareTurn").mockImplementation(() => {
      const claim = f.planClaims.listClaims(f.session.id)[0];
      expect(claim).toMatchObject({ ownerSessionId: f.child.id, status: "active" });
      claimId = claim?.id ?? "";
      throw new Error("Fixture preparation failure after claim");
    });

    await expect(
      f.chat.send({ sessionId: f.child.id, text: "Prepare the report" }),
    ).rejects.toThrow("Fixture preparation failure after claim");
    expect(claimId).not.toBe("");
    expect(f.planClaims.getClaim(claimId)?.status).toBe("released");
    expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("pending");
    expect(f.repository.getMessages(f.child.id)).toEqual([]);
    expect(f.runtime.listRuns(f.child.id)).toMatchObject([{ status: "failed" }]);
    await expect(readFile(join(f.root, "result.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["malformed JSON", "object missing run ID"] as const)(
    "preserves the raw previous checkpoint on public send with %s",
    async (kind) => {
      const f = await fixture();
      f.configureModel(f.session);
      const checkpointKey = `workbench.checkpoint.${f.session.id}`;
      const raw = kind === "malformed JSON" ? '{"state":' : '{ "state": "interrupted" }';
      f.database
        .prepare("insert into app_settings (key, value_json, updated_at) values (?, ?, ?)")
        .run(checkpointKey, raw, "2026-01-01T00:00:00.000Z");
      const started = await f.chat.send({ sessionId: f.session.id, text: "Resume ordinary work" });
      const completion = f.internal.runPromises.get(started.runId);
      if (!completion) throw new Error("Public send did not retain a run completion promise");
      await completion;
      const stored = f.database
        .prepare("select value_json from app_settings where key = ?")
        .get(checkpointKey);
      expect(stored?.value_json).toBe(raw);
      expect(f.repository.getMessages(f.session.id).map((message) => message.role)).toContain(
        "user",
      );
      expect(f.confirmRunStopped).not.toHaveBeenCalledWith(started.runId);
    },
  );

  it("recovers a safe stale claim before the next run and permits a new claim and write", async () => {
    const f = await fixture();
    const oldRun = f.admit(f.session, "safe-old-run");
    const oldClaim = f.createOldClaim(f.session, oldRun);
    f.runtime.transitionRun(oldRun, "interrupted", "Fixture interruption");
    f.chat.workbench.checkpoint(f.session.id, {
      runId: oldRun,
      state: "interrupted",
      updatedAt: new Date().toISOString(),
      lastSafeTool: "read_file",
      lastSafeCallId: "old-read",
      completedTools: 1,
      uncertainTools: [],
    });
    f.expire(oldClaim.id);
    const newRun = f.admit(f.session, "safe-new-run");
    f.activate(f.session, newRun);

    const read = await f.call(f.session, newRun, "read_file", { path: "state.txt" });
    expect(read.isError, read.output).toBe(false);
    expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("released");
    expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("pending");
    expect(f.questions.list()).toHaveLength(0);
    const begin = await f.call(f.session, newRun, "begin_plan_step", {
      revision: f.chat.workbench.state(f.session.id).plan.revision,
      step_id: f.todo.id,
    });
    expect(begin.isError, begin.output).toBe(false);
    const newClaim = f.planClaims.listClaims(f.session.id)[0];
    expect(newClaim).toMatchObject({ ownerRunId: newRun, status: "active", attempt: 2 });
    const written = await f.call(f.session, newRun, "write_file", {
      path: "result.txt",
      content: "New work after safe recovery",
    });
    expect(written.isError, written.output).toBe(false);
    expect(await readFile(join(f.root, "result.txt"), "utf8")).toBe("New work after safe recovery");
  });

  it("requires inspection and informed confirmation when the old checkpoint is missing", async () => {
    const f = await fixture();
    const oldRun = f.admit(f.child, "missing-checkpoint-owner-run");
    const oldClaim = f.createOldClaim(f.child, oldRun);
    f.runtime.transitionRun(oldRun, "interrupted", "Fixture interruption");
    f.expire(oldClaim.id);
    expect(f.repository.getSetting(`workbench.checkpoint.${f.child.id}`)).toBeNull();
    const newRun = f.admit(f.session, "missing-checkpoint-resolver-run");
    f.activate(f.session, newRun);

    const beforeRead = await f.call(f.session, newRun, "resolve_interrupted", {
      summary: "The prior execution has not been inspected yet.",
    });
    expect(beforeRead.isError).toBe(true);
    expect(f.questions.list()).toHaveLength(0);
    expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
    const inspected = await f.call(f.session, newRun, "read_file", { path: "state.txt" });
    expect(inspected.isError, inspected.output).toBe(false);
    expect(inspected.output).toContain("RECOVERY_INSPECTION_EVIDENCE");
    expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");

    let rejectedEarly: ToolExecutionResult | undefined;
    const rejected = f
      .call(f.session, newRun, "resolve_interrupted", { summary: "Inspected the workspace." })
      .then((result) => {
        rejectedEarly = result;
        return result;
      });
    await vi.waitFor(() =>
      expect(Boolean(rejectedEarly) || f.questions.list().length > 0).toBe(true),
    );
    const prompted = f.questions.list().length > 0;
    const notice = f.questions.list()[0]?.question ?? "";
    const rejectedResult = prompted ? await f.answer(rejected, "保持暂停") : await rejected;
    expect(prompted, rejectedResult.output).toBe(true);
    expect(notice).toMatch(/缺失|丢失|missing|unavailable/i);
    expect(rejectedResult.isError).toBe(true);
    expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
    expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("in_progress");

    const accepted = f.call(f.session, newRun, "resolve_interrupted", {
      summary: "Inspected the workspace.",
    });
    const result = await f.answer(accepted, "继续执行");
    expect(result.isError, result.output).toBe(false);
    expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("released");
    expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("pending");
    expect(f.repository.getSetting(`workbench.checkpoint.${f.child.id}`)).toBeNull();
  });

  it.each(["checkpoint", "recovery"] as const)(
    "does not clear a corrupt old %s even after a user tries to confirm",
    async (corruptKind) => {
      const f = await fixture();
      const oldRun = f.admit(f.child, "corrupt-checkpoint-owner-run");
      const oldClaim = f.createOldClaim(f.child, oldRun);
      f.runtime.transitionRun(oldRun, "interrupted", "Fixture interruption");
      const checkpointKey = `workbench.checkpoint.${f.child.id}`;
      const checkpoint = {
        runId: oldRun,
        state: "interrupted",
        updatedAt: new Date().toISOString(),
        lastSafeTool: null,
        lastSafeCallId: null,
        completedTools: 0,
        uncertainTools: corruptKind === "checkpoint" ? "corrupt" : [],
      };
      const recoveryKey = `workbench.recovery.${f.child.id}`;
      const corruptRecovery = { uncertain: "corrupt" };
      f.repository.setSetting(checkpointKey, checkpoint);
      if (corruptKind === "recovery") f.repository.setSetting(recoveryKey, corruptRecovery);
      f.expire(oldClaim.id);
      const newRun = f.admit(f.session, "corrupt-checkpoint-resolver-run");
      f.activate(f.session, newRun);

      const inspected = await f.call(f.session, newRun, "read_file", { path: "state.txt" });
      expect(inspected.isError, inspected.output).toBe(false);
      expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
      let settled: ToolExecutionResult | undefined;
      const pending = f
        .call(f.session, newRun, "resolve_interrupted", { summary: "Inspected the workspace." })
        .then((result) => {
          settled = result;
          return result;
        });
      await vi.waitFor(() => expect(Boolean(settled) || f.questions.list().length > 0).toBe(true));
      const prompted = f.questions.list().length > 0;
      const result = prompted ? await f.answer(pending, "继续执行") : await pending;
      expect(result.isError, result.output).toBe(true);
      expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
      expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("in_progress");
      expect(f.repository.getSetting(checkpointKey)).toEqual(checkpoint);
      expect(f.repository.getSetting(recoveryKey)).toEqual(
        corruptKind === "recovery" ? corruptRecovery : null,
      );
      expect(f.confirmRunStopped).not.toHaveBeenCalledWith(oldRun);
    },
  );

  it.each(["malformed JSON", "object missing run ID"] as const)(
    "preserves a child owner's raw checkpoint with %s after attempted confirmation",
    async (kind) => {
      const f = await fixture();
      const oldRun = f.admit(f.child, `unreadable-child-owner-${kind}`);
      const oldClaim = f.createOldClaim(f.child, oldRun);
      f.runtime.transitionRun(oldRun, "interrupted", "Fixture interruption");
      const checkpointKey = `workbench.checkpoint.${f.child.id}`;
      const raw = kind === "malformed JSON" ? '{"state":' : '{ "state": "interrupted" }';
      f.database
        .prepare("insert into app_settings (key, value_json, updated_at) values (?, ?, ?)")
        .run(checkpointKey, raw, "2026-01-01T00:00:00.000Z");
      f.expire(oldClaim.id);
      const newRun = f.admit(f.session, `unreadable-child-resolver-${kind}`);
      f.activate(f.session, newRun);
      const inspected = await f.call(f.session, newRun, "read_file", { path: "state.txt" });
      expect(inspected.isError, inspected.output).toBe(false);
      expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
      let settled: ToolExecutionResult | undefined;
      const pending = f
        .call(f.session, newRun, "resolve_interrupted", { summary: "Inspected the workspace." })
        .then((result) => {
          settled = result;
          return result;
        });
      await vi.waitFor(() => expect(Boolean(settled) || f.questions.list().length > 0).toBe(true));
      const prompted = f.questions.list().length > 0;
      const result = prompted ? await f.answer(pending, "继续执行") : await pending;
      expect(result.isError, result.output).toBe(true);
      expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
      const stored = f.database
        .prepare("select value_json from app_settings where key = ?")
        .get(checkpointKey);
      expect(stored?.value_json).toBe(raw);
      expect(f.confirmRunStopped).not.toHaveBeenCalledWith(oldRun);
    },
  );

  it.each(["unknown barrier", "invalid owner", "conflicting owners"] as const)(
    "retains a workspace barrier with an %s after attempted confirmation",
    async (kind) => {
      const f = await fixture();
      const oldRun = f.admit(f.child, `malformed-barrier-${kind}`);
      f.runtime.transitionRun(oldRun, "interrupted", "Fixture interruption");
      f.chat.workbench.checkpoint(f.child.id, {
        runId: oldRun,
        state: "interrupted",
        updatedAt: new Date().toISOString(),
        lastSafeTool: null,
        lastSafeCallId: null,
        completedTools: 0,
        uncertainTools: [],
      });
      const barrierKey = f.internal.workspaceBarrierKey(f.child);
      if (!barrierKey) throw new Error("Fixture workspace barrier key missing");
      const owner = { sessionId: f.child.id, runId: oldRun };
      const barrier =
        kind === "unknown barrier"
          ? { unexpected: true }
          : {
              ...owner,
              owners:
                kind === "invalid owner"
                  ? [owner, { sessionId: f.child.id }]
                  : [owner, { sessionId: f.session.id, runId: oldRun }],
              updatedAt: new Date().toISOString(),
            };
      f.repository.setSetting(barrierKey, barrier);
      const newRun = f.admit(f.session, `malformed-resolver-${kind}`);
      f.activate(f.session, newRun);
      const inspected = await f.call(f.session, newRun, "read_file", { path: "state.txt" });
      expect(inspected.isError, inspected.output).toBe(false);
      let settled: ToolExecutionResult | undefined;
      const pending = f
        .call(f.session, newRun, "resolve_interrupted", { summary: "Inspected the workspace." })
        .then((result) => {
          settled = result;
          return result;
        });
      await vi.waitFor(() => expect(Boolean(settled) || f.questions.list().length > 0).toBe(true));
      const prompted = f.questions.list().length > 0;
      const result = prompted ? await f.answer(pending, "继续执行") : await pending;
      expect(result.isError, result.output).toBe(true);
      expect(f.repository.getSetting(barrierKey)).toEqual(barrier);
      expect(f.confirmRunStopped).not.toHaveBeenCalledWith(oldRun);
    },
  );

  it.each(["false with retained recovery", "missing recovery flag"] as const)(
    "does not auto-release a claim with an invalid archived snapshot: %s",
    async (kind) => {
      const f = await fixture();
      const oldRun = f.admit(f.child, `corrupt-archive-${kind}`);
      const oldClaim = f.createOldClaim(f.child, oldRun);
      f.runtime.transitionRun(oldRun, "interrupted", "Fixture interruption");
      const archiveKey = `workbench.claimRecovery.${oldRun}`;
      const archive = {
        ownerSessionId: f.child.id,
        checkpoint: {
          runId: oldRun,
          state: "interrupted",
          updatedAt: new Date().toISOString(),
          lastSafeTool: null,
          lastSafeCallId: null,
          completedTools: 0,
          uncertainTools: [],
        },
        recovery: { uncertain: ["unknown-old-write"] },
        ...(kind === "false with retained recovery" ? { recoveryPresent: false } : {}),
      };
      f.repository.setSetting(archiveKey, archive);
      f.expire(oldClaim.id);
      const newRun = f.admit(f.session, `corrupt-archive-resolver-${kind}`);
      f.activate(f.session, newRun);
      const inspected = await f.call(f.session, newRun, "read_file", { path: "state.txt" });
      expect(inspected.isError, inspected.output).toBe(false);
      expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
      let settled: ToolExecutionResult | undefined;
      const pending = f
        .call(f.session, newRun, "resolve_interrupted", { summary: "Inspected the workspace." })
        .then((result) => {
          settled = result;
          return result;
        });
      await vi.waitFor(() => expect(Boolean(settled) || f.questions.list().length > 0).toBe(true));
      const prompted = f.questions.list().length > 0;
      const result = prompted ? await f.answer(pending, "继续执行") : await pending;
      expect(result.isError, result.output).toBe(true);
      expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
      expect(f.repository.getSetting(archiveKey)).toEqual(archive);
      expect(f.confirmRunStopped).not.toHaveBeenCalledWith(oldRun);
    },
  );

  it.each([
    "incomplete",
    "invalid state",
    "invalid recovery flag",
    "missing timestamp",
    "missing tool name",
  ] as const)("does not auto-release a claim with an invalid checkpoint: %s", async (kind) => {
    const f = await fixture();
    const oldRun = f.admit(f.child, `incomplete-checkpoint-${kind}`);
    const oldClaim = f.createOldClaim(f.child, oldRun);
    f.runtime.transitionRun(oldRun, "interrupted", "Fixture interruption");
    const checkpointKey = `workbench.checkpoint.${f.child.id}`;
    const complete = {
      runId: oldRun,
      state: "interrupted",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [],
    };
    const checkpoint =
      kind === "incomplete"
        ? { runId: oldRun, uncertainTools: [] }
        : kind === "invalid state"
          ? { ...complete, state: "unknown" }
          : kind === "invalid recovery flag"
            ? { ...complete, recoveryRequired: "yes" }
            : kind === "missing timestamp"
              ? { ...complete, updatedAt: undefined }
              : { ...complete, uncertainTools: [{ callId: "old-pending", state: "pending" }] };
    f.repository.setSetting(checkpointKey, checkpoint);
    f.expire(oldClaim.id);
    const newRun = f.admit(f.session, `incomplete-resolver-${kind}`);
    f.activate(f.session, newRun);
    const inspected = await f.call(f.session, newRun, "read_file", { path: "state.txt" });
    expect(inspected.isError, inspected.output).toBe(false);
    expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
    let settled: ToolExecutionResult | undefined;
    const pending = f
      .call(f.session, newRun, "resolve_interrupted", { summary: "Inspected the workspace." })
      .then((result) => {
        settled = result;
        return result;
      });
    await vi.waitFor(() => expect(Boolean(settled) || f.questions.list().length > 0).toBe(true));
    const prompted = f.questions.list().length > 0;
    const result = prompted ? await f.answer(pending, "继续执行") : await pending;
    expect(result.isError, result.output).toBe(true);
    expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
    expect(f.repository.getSetting(checkpointKey)).toEqual(checkpoint);
    expect(f.confirmRunStopped).not.toHaveBeenCalledWith(oldRun);
  });

  it.each(["missing checkpoint", "invalid recovery", "invalid barrier"] as const)(
    "keeps a claim and unknown records in the direct recovery API with %s",
    async (kind) => {
      const f = await fixture();
      const oldRun = f.admit(f.child, `direct-recovery-${kind}`);
      const oldClaim = f.createOldClaim(f.child, oldRun);
      f.runtime.transitionRun(oldRun, "interrupted", "Fixture interruption");
      const checkpointKey = `workbench.checkpoint.${f.child.id}`;
      const recoveryKey = `workbench.recovery.${f.child.id}`;
      const barrierKey = f.internal.workspaceBarrierKey(f.child);
      if (!barrierKey) throw new Error("Fixture workspace barrier key missing");
      const checkpoint = {
        runId: oldRun,
        state: "interrupted",
        updatedAt: new Date().toISOString(),
        lastSafeTool: null,
        lastSafeCallId: null,
        completedTools: 0,
        uncertainTools: [],
      };
      const recovery = { uncertain: "corrupt" };
      const barrier = { unexpected: true };
      if (kind !== "missing checkpoint") f.repository.setSetting(checkpointKey, checkpoint);
      if (kind === "invalid recovery") f.repository.setSetting(recoveryKey, recovery);
      if (kind === "invalid barrier") f.repository.setSetting(barrierKey, barrier);
      f.expire(oldClaim.id);
      const staleClaim = f.planClaims.getClaim(oldClaim.id);
      if (!staleClaim) throw new Error("Fixture claim missing");

      await expect(
        f.chat.recoverPlanClaim({
          sessionId: f.session.id,
          claimId: oldClaim.id,
          expectedVersion: staleClaim.claimVersion,
          summary: "Inspect the state before recovery.",
        }),
      ).rejects.toThrow();
      expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
      expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("in_progress");
      expect(f.repository.getSetting(checkpointKey)).toEqual(
        kind === "missing checkpoint" ? null : checkpoint,
      );
      expect(f.repository.getSetting(recoveryKey)).toEqual(
        kind === "invalid recovery" ? recovery : null,
      );
      expect(f.repository.getSetting(barrierKey)).toEqual(
        kind === "invalid barrier" ? barrier : null,
      );
      expect(f.confirmRunStopped).not.toHaveBeenCalledWith(oldRun);
    },
  );

  it("keeps an expired claim protected while its old owner is still active", async () => {
    const f = await fixture();
    const oldRun = f.admit(f.child, "active-child-run");
    const oldClaim = f.createOldClaim(f.child, oldRun);
    f.activate(f.child, oldRun);
    f.expire(oldClaim.id);
    const newRun = f.admit(f.session, "active-owner-new-run");
    f.activate(f.session, newRun);

    const read = await f.call(f.session, newRun, "read_file", { path: "state.txt" });
    expect(read.isError, read.output).toBe(false);
    const write = await f.call(f.session, newRun, "write_file", {
      path: "blocked.txt",
      content: "must not be written",
    });
    expect(write.isError).toBe(true);
    expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
    expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("in_progress");
    expect(f.confirmRunStopped).not.toHaveBeenCalled();
    await expect(readFile(join(f.root, "blocked.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps a stale claim protected while another session holds a workspace write lease", async () => {
    const f = await fixture();
    const oldRun = f.admit(f.child, "prior-clean-child-run");
    const oldClaim = f.createOldClaim(f.child, oldRun);
    f.runtime.transitionRun(oldRun, "interrupted", "Fixture interruption");
    f.chat.workbench.checkpoint(f.child.id, {
      runId: oldRun,
      state: "interrupted",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [],
    });
    f.expire(oldClaim.id);
    const other = f.createSession("Concurrent workspace writer");
    const otherRun = f.admit(other, "other-writer-run");
    f.activate(other, otherRun);
    const leaseController = new AbortController();
    const release = await f.internal.fileLocks.acquire(
      [f.root],
      true,
      { sessionId: other.id, runId: otherRun, label: other.title },
      leaseController.signal,
      async () => false,
    );
    try {
      const newRun = f.admit(f.session, "other-writer-resolver-run");
      f.activate(f.session, newRun);
      const begin = await f.call(f.session, newRun, "begin_plan_step", {
        revision: f.initialPlan.revision,
        step_id: f.todo.id,
      });
      expect(begin.isError).toBe(true);
      expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
      expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("in_progress");
      expect(f.confirmRunStopped).not.toHaveBeenCalledWith(oldRun);
    } finally {
      release();
      leaseController.abort();
    }
  });

  it("does not release an unrelated live write lease held by the resolving run", async () => {
    const f = await fixture();
    const oldRun = f.admit(f.child, "lease-owner-run");
    const oldClaim = f.createOldClaim(f.child, oldRun);
    f.runtime.transitionRun(oldRun, "interrupted", "Fixture interruption");
    f.chat.workbench.checkpoint(f.child.id, {
      runId: oldRun,
      state: "interrupted",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [{ callId: "old-write", name: "write_file", state: "executing" }],
    });
    f.repository.setSetting(`workbench.recovery.${f.child.id}`, { uncertain: ["old-write"] });
    const barrierKey = f.internal.workspaceBarrierKey(f.child);
    if (!barrierKey) throw new Error("Fixture workspace barrier key missing");
    f.repository.setSetting(barrierKey, {
      sessionId: f.child.id,
      runId: oldRun,
      owners: [{ sessionId: f.child.id, runId: oldRun }],
      updatedAt: new Date().toISOString(),
    });
    f.expire(oldClaim.id);
    const newRun = f.admit(f.session, "lease-resolver-run");
    f.activate(f.session, newRun);
    expect((await f.call(f.session, newRun, "read_file", { path: "state.txt" })).isError).toBe(
      false,
    );
    const leaseController = new AbortController();
    const release = await f.internal.fileLocks.acquire(
      [join(f.root, "unrelated.txt")],
      false,
      { sessionId: f.session.id, runId: newRun, label: f.session.title },
      leaseController.signal,
      async () => false,
    );
    try {
      let settled: ToolExecutionResult | undefined;
      const pending = f
        .call(f.session, newRun, "resolve_interrupted", { summary: "Read the current state." })
        .then((result) => {
          settled = result;
          return result;
        });
      await vi.waitFor(() => expect(Boolean(settled) || f.questions.list().length > 0).toBe(true));
      const prompted = f.questions.list().length > 0;
      const result = prompted ? await f.answer(pending, "继续执行") : await pending;
      expect(f.internal.fileLocks.hasRun(newRun)).toBe(true);
      expect(prompted).toBe(false);
      expect(result.isError).toBe(true);
      expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
      expect(f.repository.getSetting(barrierKey)).toBeTruthy();
    } finally {
      release();
      leaseController.abort();
    }
  });

  it.each([
    "matching lease",
    "confirmed other lease",
    "unrelated lease",
    "unowned lease",
    "matching lease added during confirmation",
  ] as const)("handles current-run retained write leases during recovery: %s", async (kind) => {
    const f = await fixture();
    const runId = f.admit(f.session, `current-retained-${kind}`);
    f.activate(f.session, runId);
    const callId = "current-uncertain-write";
    const confirmedCallId = "previous-confirmed-write";
    if (kind === "confirmed other lease") {
      f.internal.executionSafety.completed(
        f.session.id,
        runId,
        confirmedCallId,
        "write_file",
        { path: "previous.txt" },
        { output: "Confirmed", isError: false },
        true,
      );
    }
    f.internal.executionSafety.markUncertain(runId, callId);
    f.runCleanupState.mockReturnValue("uncertain");
    f.chat.workbench.checkpoint(f.session.id, {
      runId,
      state: "running",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [{ callId, name: "write_file", state: "executing" }],
    });
    const barrierKey = f.internal.workspaceBarrierKey(f.session);
    if (!barrierKey) throw new Error("Fixture workspace barrier key missing");
    const barrier = {
      sessionId: f.session.id,
      runId,
      owners: [{ sessionId: f.session.id, runId }],
      updatedAt: new Date().toISOString(),
    };
    f.repository.setSetting(barrierKey, barrier);
    const leaseController = new AbortController();
    const releases: Array<() => void> = [];
    const acquire = async (path: string, toolCallId?: string) => {
      const release = await f.internal.fileLocks.acquire(
        [join(f.root, path)],
        false,
        {
          sessionId: f.session.id,
          runId,
          label: f.session.title,
          ...(toolCallId ? { toolCallId } : {}),
        },
        leaseController.signal,
        async () => false,
      );
      releases.push(release);
      return release;
    };
    try {
      await acquire("affected.txt", callId);
      let releaseOther: (() => void) | undefined;
      if (kind === "confirmed other lease")
        releaseOther = await acquire("previous.txt", confirmedCallId);
      if (kind === "unrelated lease") releaseOther = await acquire("other.txt", "other-call");
      if (kind === "unowned lease") releaseOther = await acquire("other.txt");
      const inspected = await f.call(f.session, runId, "read_file", { path: "state.txt" });
      expect(inspected.isError, inspected.output).toBe(false);
      expect(inspected.output).toContain("RECOVERY_INSPECTION_EVIDENCE");
      let settled: ToolExecutionResult | undefined;
      const pending = f
        .call(f.session, runId, "resolve_interrupted", { summary: "Inspected the workspace." })
        .then((result) => {
          settled = result;
          return result;
        });
      await vi.waitFor(() => expect(Boolean(settled) || f.questions.list().length > 0).toBe(true));
      const prompted = f.questions.list().length > 0;
      if (prompted && kind === "matching lease added during confirmation")
        await acquire("late-affected.txt", callId);
      const result = prompted ? await f.answer(pending, "继续执行") : await pending;
      if (kind === "matching lease" || kind === "confirmed other lease") {
        expect(prompted, result.output).toBe(true);
        expect(result.isError, result.output).toBe(false);
        expect(f.repository.getSetting(barrierKey)).toBeNull();
        expect(f.confirmRunStopped).toHaveBeenCalledWith(runId);
        expect(f.internal.fileLocks.hasRun(runId)).toBe(kind === "confirmed other lease");
        if (releaseOther) {
          releaseOther();
          expect(f.internal.fileLocks.hasRun(runId)).toBe(false);
        }
      } else {
        expect(result.isError, result.output).toBe(true);
        expect(f.internal.fileLocks.hasRun(runId)).toBe(true);
        expect(f.repository.getSetting(barrierKey)).toEqual(barrier);
        expect(f.confirmRunStopped).not.toHaveBeenCalledWith(runId);
      }
    } finally {
      for (const release of releases) release();
      leaseController.abort();
    }
  });

  it("recovers a lease actually retained by run_command after unconfirmed cleanup", async () => {
    const f = await fixture();
    const runId = f.admit(f.session, "real-command-lease");
    f.activate(f.session, runId);
    f.chat.workbench.checkpoint(f.session.id, {
      runId,
      state: "running",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [],
    });
    const begin = await f.call(f.session, runId, "begin_plan_step", {
      revision: f.initialPlan.revision,
      step_id: f.todo.id,
    });
    expect(begin.isError, begin.output).toBe(false);
    const realExecute = f.registry.execute.bind(f.registry);
    let commandCallId = "";
    vi.spyOn(f.registry, "execute").mockImplementation(async (name, args, context) => {
      if (name !== "run_command") return await realExecute(name, args, context);
      commandCallId = context.toolCallId;
      context.onEffectStart?.();
      await writeFile(join(f.root, "command-effect.txt"), "Uncertain fixture effect", "utf8");
      f.runCleanupState.mockReturnValue("uncertain");
      return {
        output: "COMMAND_CLEANUP_UNCONFIRMED: fixture cleanup was not confirmed",
        isError: true,
        cleanupUnconfirmed: true,
      };
    });
    const command = await f.call(f.session, runId, "run_command", {
      command: "Set-Content -Path command-effect.txt -Value fixture",
    });
    expect(command.isError, command.output).toBe(true);
    expect(command.cleanupUnconfirmed).toBe(true);
    expect(commandCallId).not.toBe("");
    expect(f.internal.executionSafety.inspect(runId)?.uncertain).toContain(commandCallId);
    expect(f.internal.fileLocks.hasRun(runId)).toBe(true);
    expect(await readFile(join(f.root, "command-effect.txt"), "utf8")).toBe(
      "Uncertain fixture effect",
    );
    const inspected = await f.call(f.session, runId, "read_file", { path: "command-effect.txt" });
    expect(inspected.isError, inspected.output).toBe(false);
    expect(inspected.output).toContain("RECOVERY_INSPECTION_EVIDENCE");
    let settled: ToolExecutionResult | undefined;
    const pending = f
      .call(f.session, runId, "resolve_interrupted", { summary: "Read the command effect." })
      .then((result) => {
        settled = result;
        return result;
      });
    await vi.waitFor(() => expect(Boolean(settled) || f.questions.list().length > 0).toBe(true));
    const prompted = f.questions.list().length > 0;
    const result = prompted ? await f.answer(pending, "继续执行") : await pending;
    expect(prompted, result.output).toBe(true);
    expect(result.isError, result.output).toBe(false);
    expect(f.confirmRunStopped).toHaveBeenCalledWith(runId);
    expect(f.internal.fileLocks.hasRun(runId)).toBe(false);
    expect(f.internal.executionSafety.inspect(runId)?.resolved).toBe(true);
  });

  it.each(["same session", "child session"] as const)(
    "releases a genuinely uncertain %s claim only after inspection and user confirmation",
    async (ownerKind) => {
      const f = await fixture();
      const owner = ownerKind === "same session" ? f.session : f.child;
      const oldRun = f.admit(owner, "uncertain-owner-run");
      const oldClaim = f.createOldClaim(owner, oldRun);
      f.runtime.transitionRun(oldRun, "interrupted", "Fixture interruption");
      f.chat.workbench.checkpoint(owner.id, {
        runId: oldRun,
        state: "interrupted",
        updatedAt: new Date().toISOString(),
        lastSafeTool: null,
        lastSafeCallId: null,
        completedTools: 0,
        uncertainTools: [{ callId: "unknown-write", name: "write_file", state: "executing" }],
      });
      f.repository.setSetting(`workbench.recovery.${owner.id}`, { uncertain: ["unknown-write"] });
      const barrierKey = f.internal.workspaceBarrierKey(owner);
      if (!barrierKey) throw new Error("Fixture workspace barrier key missing");
      f.repository.setSetting(barrierKey, {
        sessionId: owner.id,
        runId: oldRun,
        owners: [{ sessionId: owner.id, runId: oldRun }],
        updatedAt: new Date().toISOString(),
      });
      f.expire(oldClaim.id);
      const newRun = f.admit(f.session, "uncertain-resolver-run");
      f.activate(f.session, newRun);

      const withoutRead = await f.call(f.session, newRun, "resolve_interrupted", {
        summary: "Not yet inspected.",
      });
      expect(withoutRead.isError).toBe(true);
      expect(f.questions.list()).toHaveLength(0);
      expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
      const inspected = await f.call(f.session, newRun, "read_file", { path: "state.txt" });
      expect(inspected.isError, inspected.output).toBe(false);
      expect(inspected.output).toContain("RECOVERY_INSPECTION_EVIDENCE");
      const rejected = f.call(f.session, newRun, "resolve_interrupted", {
        summary: "Read the current workspace state.",
      });
      expect((await f.answer(rejected, "保持暂停")).isError).toBe(true);
      expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
      expect(f.repository.getSetting(barrierKey)).toBeTruthy();
      const accepted = f.call(f.session, newRun, "resolve_interrupted", {
        summary: "Read the current workspace state and confirmed cleanup.",
      });
      const result = await f.answer(accepted, "继续执行");
      expect(result.isError, result.output).toBe(false);
      expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("released");
      expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("pending");
      expect(f.repository.getSetting(barrierKey)).toBeNull();
      expect(f.confirmRunStopped).toHaveBeenCalledWith(oldRun);
      const begin = await f.call(f.session, newRun, "begin_plan_step", {
        revision: f.chat.workbench.state(f.session.id).plan.revision,
        step_id: f.todo.id,
      });
      expect(begin.isError, begin.output).toBe(false);
      const written = await f.call(f.session, newRun, "write_file", {
        path: "confirmed-result.txt",
        content: "New work after confirmed recovery",
      });
      expect(written.isError, written.output).toBe(false);
      expect(await readFile(join(f.root, "confirmed-result.txt"), "utf8")).toBe(
        "New work after confirmed recovery",
      );
    },
  );

  it("preserves the barrier and claim if its version changes while recovery awaits confirmation", async () => {
    const f = await fixture();
    const oldRun = f.admit(f.child, "racing-owner-run");
    const claim = f.createOldClaim(f.child, oldRun);
    f.runtime.transitionRun(oldRun, "interrupted", "Fixture interruption");
    f.chat.workbench.checkpoint(f.child.id, {
      runId: oldRun,
      state: "interrupted",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [{ callId: "racing-write", name: "write_file", state: "executing" }],
    });
    f.repository.setSetting(`workbench.recovery.${f.child.id}`, { uncertain: ["racing-write"] });
    const barrierKey = f.internal.workspaceBarrierKey(f.child);
    if (!barrierKey) throw new Error("Fixture workspace barrier key missing");
    f.repository.setSetting(barrierKey, {
      sessionId: f.child.id,
      runId: oldRun,
      owners: [{ sessionId: f.child.id, runId: oldRun }],
      updatedAt: new Date().toISOString(),
    });
    f.expire(claim.id);
    const newRun = f.admit(f.session, "racing-resolver-run");
    f.activate(f.session, newRun);
    expect((await f.call(f.session, newRun, "read_file", { path: "state.txt" })).isError).toBe(
      false,
    );
    const pending = f.call(f.session, newRun, "resolve_interrupted", {
      summary: "Read the current workspace state.",
    });
    await vi.waitFor(() => expect(f.questions.list()).toHaveLength(1));
    f.database
      .prepare("update plan_step_claims set claim_version = claim_version + 1 where id = ?")
      .run(claim.id);
    const result = await f.answer(pending, "继续执行");
    expect(result.isError).toBe(true);
    expect(f.planClaims.getClaim(claim.id)?.status).toBe("stale");
    expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("in_progress");
    expect(f.repository.getSetting(barrierKey)).toBeTruthy();
    expect(f.confirmRunStopped).not.toHaveBeenCalled();
  });

  it("rechecks another workspace writer that appears while recovery awaits confirmation", async () => {
    const f = await fixture();
    const oldRun = f.admit(f.child, "late-writer-owner-run");
    const claim = f.createOldClaim(f.child, oldRun);
    f.runtime.transitionRun(oldRun, "interrupted", "Fixture interruption");
    f.chat.workbench.checkpoint(f.child.id, {
      runId: oldRun,
      state: "interrupted",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [{ callId: "late-writer-old-write", name: "write_file", state: "executing" }],
    });
    f.repository.setSetting(`workbench.recovery.${f.child.id}`, {
      uncertain: ["late-writer-old-write"],
    });
    const barrierKey = f.internal.workspaceBarrierKey(f.child);
    if (!barrierKey) throw new Error("Fixture workspace barrier key missing");
    f.repository.setSetting(barrierKey, {
      sessionId: f.child.id,
      runId: oldRun,
      owners: [{ sessionId: f.child.id, runId: oldRun }],
      updatedAt: new Date().toISOString(),
    });
    f.expire(claim.id);
    const newRun = f.admit(f.session, "late-writer-resolver-run");
    f.activate(f.session, newRun);
    expect((await f.call(f.session, newRun, "read_file", { path: "state.txt" })).isError).toBe(
      false,
    );
    const pending = f.call(f.session, newRun, "resolve_interrupted", {
      summary: "Read the current workspace state.",
    });
    await vi.waitFor(() => expect(f.questions.list()).toHaveLength(1));
    const other = f.createSession("Late concurrent writer");
    const otherRun = f.admit(other, "late-other-writer-run");
    f.activate(other, otherRun);
    const leaseController = new AbortController();
    const release = await f.internal.fileLocks.acquire(
      [f.root],
      true,
      { sessionId: other.id, runId: otherRun, label: other.title },
      leaseController.signal,
      async () => false,
    );
    try {
      const result = await f.answer(pending, "继续执行");
      expect(result.isError).toBe(true);
      expect(f.internal.fileLocks.hasRun(otherRun)).toBe(true);
      expect(f.planClaims.getClaim(claim.id)?.status).toBe("stale");
      expect(f.repository.getSetting(barrierKey)).toBeTruthy();
      expect(f.confirmRunStopped).not.toHaveBeenCalledWith(oldRun);
    } finally {
      release();
      leaseController.abort();
    }
  });
});
