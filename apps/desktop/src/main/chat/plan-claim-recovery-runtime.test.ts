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
import { ProductionRunSettlementEffectObserver } from "../settlement/production-run-settlement-effect-observer";
import { RunSettlementService } from "../settlement/run-settlement-service";
import { SqliteRunSettlementStore } from "../settlement/sqlite-run-settlement-store";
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

function insertUncertainCommandExchange(input: {
  database: ReturnType<typeof openDatabase>;
  sessionId: string;
  runId: string;
  callId: string;
}): void {
  const createdAt = new Date().toISOString();
  const append = (type: string, payload: unknown) => {
    const json = JSON.stringify(payload);
    const sequence = Number(
      (
        input.database
          .prepare("select coalesce(max(seq), 0) + 1 as seq from runtime_events where run_id = ?")
          .get(input.runId) as { seq: number }
      ).seq,
    );
    input.database
      .prepare(
        `insert into runtime_events(
          session_id, run_id, seq, type, payload_json, byte_size, created_at
        ) values(?,?,?,?,?,?,?)`,
      )
      .run(input.sessionId, input.runId, sequence, type, json, Buffer.byteLength(json), createdAt);
  };
  const message = (role: "assistant" | "tool", parts: unknown[]) => ({
    type: "assistant_message",
    sessionId: input.sessionId,
    runId: input.runId,
    message: {
      id: crypto.randomUUID(),
      sessionId: input.sessionId,
      seq: 1,
      role,
      parts,
      createdAt,
    },
  });
  append(
    "assistant_message",
    message("assistant", [
      {
        type: "tool_call",
        callId: input.callId,
        name: "run_command",
        arguments: JSON.stringify({ command: "npm test" }),
        status: "pending",
      },
    ]),
  );
  append(
    "assistant_message",
    message("tool", [
      {
        type: "tool_result",
        callId: input.callId,
        output: "The command result could not be confirmed.",
        isError: true,
        outcome: {
          status: "unverified",
          effect: "uncertain",
          retryable: false,
          codes: ["SIDE_EFFECT_UNCERTAIN", "CLEANUP_UNCONFIRMED"],
          validation: { status: "unverified", source: "builtin" },
          evidence: [],
        },
      },
    ]),
  );
}

function insertCompletedToolExchange(input: {
  database: ReturnType<typeof openDatabase>;
  sessionId: string;
  runId: string;
  callId: string;
  name: string;
  argumentsText: string;
  result: ToolExecutionResult;
}): void {
  const createdAt = new Date().toISOString();
  const append = (type: string, payload: unknown) => {
    const json = JSON.stringify(payload);
    const sequence = Number(
      (
        input.database
          .prepare("select coalesce(max(seq), 0) + 1 as seq from runtime_events where run_id = ?")
          .get(input.runId) as { seq: number }
      ).seq,
    );
    input.database
      .prepare(
        `insert into runtime_events(
          session_id, run_id, seq, type, payload_json, byte_size, created_at
        ) values(?,?,?,?,?,?,?)`,
      )
      .run(input.sessionId, input.runId, sequence, type, json, Buffer.byteLength(json), createdAt);
  };
  const message = (role: "assistant" | "tool", parts: unknown[]) => ({
    type: "assistant_message",
    sessionId: input.sessionId,
    runId: input.runId,
    message: {
      id: crypto.randomUUID(),
      sessionId: input.sessionId,
      seq: 1,
      role,
      parts,
      createdAt,
    },
  });
  append(
    "assistant_message",
    message("assistant", [
      {
        type: "tool_call",
        callId: input.callId,
        name: input.name,
        arguments: input.argumentsText,
        status: "completed",
      },
    ]),
  );
  append(
    "assistant_message",
    message("tool", [
      {
        type: "tool_result",
        callId: input.callId,
        output: input.result.output,
        isError: input.result.isError,
        outcome: input.result.outcome,
      },
    ]),
  );
}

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
  const settlementObserver = new ProductionRunSettlementEffectObserver(database, {
    runCleanupState,
  });
  const settlements = new RunSettlementService(
    new SqliteRunSettlementStore(database),
    () => new Date(),
    settlementObserver,
  );
  const chat = new ChatService({
    repository,
    runtimeService: runtime,
    runSettlementService: settlements,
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
    trackPlanStepClaim(
      runId: string,
      claim: { id: string; sessionId: string; claimVersion: number },
    ): void;
    acceptedRunIds: Map<string, string>;
    activeRuns: Map<string, AbortController>;
    activeToolCalls: Map<string, number>;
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
  const call = (
    owner: SessionView,
    runId: string,
    name: string,
    args: Record<string, unknown>,
    callId = `fixture-call-${++sequence}`,
  ) =>
    internal.executeToolCall({
      session: owner,
      runId,
      signal: controller.signal,
      toolCall: {
        name,
        arguments: JSON.stringify(args),
        callId,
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
    settlementObserver,
    settlements,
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
  it("preserves dependencies when a legacy start identifies a step by title", async () => {
    const f = await fixture();
    const run = f.admit(f.session, "legacy-dependency");
    f.activate(f.session, run);
    const next = { ...f.todo, id: "next", content: "Publish", dependsOn: [f.todo.id] };
    const plan = f.chat.workbench.update({
      sessionId: f.session.id,
      revision: f.initialPlan.revision,
      steps: [f.todo, next],
    });
    const result = await f.call(f.session, run, "update_todos", {
      revision: plan.revision,
      todos: [f.todo, { content: next.content, status: "in_progress" }],
    });
    expect(result.output).toContain("PLAN_DEPENDENCY_INCOMPLETE");
    expect(f.chat.workbench.state(f.session.id).plan).toEqual(plan);
    expect(f.planClaims.listClaims(f.session.id)).toHaveLength(0);
  });

  it("supports legacy in_progress updates, a real file write and completion under the same claim", async () => {
    const f = await fixture();
    const run = f.admit(f.session, "legacy-start");
    f.activate(f.session, run);
    const update = (status: string) =>
      f.call(f.session, run, "update_todos", {
        revision: f.chat.workbench.state(f.session.id).plan.revision,
        todos: [{ ...f.todo, status }],
      });
    const start = await update("in_progress");
    expect(start.isError, start.output).toBe(false);
    expect((await update("in_progress")).isError).toBe(false);
    expect(f.planClaims.listClaims(f.session.id)).toHaveLength(1);
    const write = await f.call(f.session, run, "write_file", {
      path: "check.txt",
      content: "checked",
    });
    expect(write.isError, write.output).toBe(false);
    expect(await readFile(join(f.root, "check.txt"), "utf8")).toBe("checked");
    expect((await update("completed")).isError).toBe(false);
    expect((await update("in_progress")).output).toContain("PLAN_STEP_TERMINAL");
  });

  it("rolls back a legacy start at a breakpoint without taking a claim", async () => {
    const f = await fixture();
    const run = f.admit(f.session, "legacy-breakpoint");
    f.activate(f.session, run);
    const plan = f.chat.workbench.update({
      sessionId: f.session.id,
      revision: f.initialPlan.revision,
      breakpoints: [f.todo.id],
    });
    const result = await f.call(f.session, run, "update_todos", {
      revision: plan.revision,
      todos: [{ ...f.todo, status: "in_progress" }],
    });
    expect(result.isError).toBe(true);
    expect(result.output).toMatch(/breakpoint/i);
    expect(f.chat.workbench.state(f.session.id).plan).toEqual(plan);
    expect(f.planClaims.listClaims(f.session.id)).toHaveLength(0);
  });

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

  it("does not offer recovery confirmation while another owner is still active", async () => {
    const f = await fixture();
    const oldRun = f.admit(f.child, "still-active-recovery-owner");
    const oldClaim = f.createOldClaim(f.child, oldRun);
    f.activate(f.child, oldRun);
    f.expire(oldClaim.id);
    const newRun = f.admit(f.session, "active-owner-resolver");
    f.activate(f.session, newRun);

    const inspected = await f.call(f.session, newRun, "read_file", { path: "state.txt" });
    expect(inspected.isError, inspected.output).toBe(false);
    const inspectedAgain = await f.call(f.session, newRun, "read_file", { path: "state.txt" });
    expect(inspectedAgain.isError, inspectedAgain.output).toBe(false);
    const recovery = await f.call(f.session, newRun, "resolve_interrupted", {
      summary: "Inspected the workspace while the previous owner was still active.",
    });

    expect(recovery.isError).toBe(true);
    expect(recovery.output).toContain("RECOVERY_INSPECTION_REQUIRED");
    expect(f.questions.list()).toHaveLength(0);
    expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("stale");
    expect(f.confirmRunStopped).not.toHaveBeenCalledWith(oldRun);
  });

  it("records an expired heartbeat only once and keeps the claim blocked", async () => {
    const f = await fixture();
    const runId = f.admit(f.session, "expired-heartbeat-run");
    f.activate(f.session, runId);
    const claim = f.createOldClaim(f.session, runId);
    f.expire(claim.id);
    const staleClaim = f.planClaims.getClaim(claim.id);
    if (!staleClaim) throw new Error("Fixture stale claim missing");
    const heartbeat = vi.spyOn(f.chat.workbench, "heartbeatClaim").mockImplementation(() => {
      throw new Error("Fixture heartbeat failure");
    });

    const callbacks: Array<() => void> = [];
    const interval = setInterval(() => undefined, 60_000);
    interval.unref();
    const fakeSetInterval = ((callback: () => void) => {
      callbacks.push(callback);
      return interval;
    }) as typeof setInterval;
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval").mockImplementation(fakeSetInterval);
    try {
      f.internal.trackPlanStepClaim(runId, claim);
      expect(callbacks).toHaveLength(1);
      callbacks[0]?.();
      callbacks[0]?.();
    } finally {
      setIntervalSpy.mockRestore();
      clearInterval(interval);
    }

    expect(heartbeat).toHaveBeenCalledTimes(2);
    const uncertaintyId = `plan-claim:${claim.id}:${staleClaim.claimVersion}`;
    expect(
      f.internal.executionSafety
        .inspect(runId)
        ?.uncertain.filter((callId) => callId === uncertaintyId),
    ).toEqual([uncertaintyId]);
    expect(f.planClaims.getClaim(claim.id)?.status).toBe("stale");
    expect(f.internal.activePlanStepClaims.has(runId)).toBe(false);
  });

  it("recovers a stale claim owned by the current run after inspection and confirmation", async () => {
    const f = await fixture();
    const runId = f.admit(f.session, "current-stale-claim-run");
    f.activate(f.session, runId);
    const claim = f.createOldClaim(f.session, runId);
    f.chat.workbench.checkpoint(f.session.id, {
      runId,
      state: "running",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [],
    });
    f.expire(claim.id);

    const beginBeforeRecovery = await f.call(f.session, runId, "begin_plan_step", {
      revision: f.initialPlan.revision,
      step_id: f.todo.id,
    });
    expect(beginBeforeRecovery.isError).toBe(true);
    expect(beginBeforeRecovery.output).toContain("PLAN_CLAIM_RECOVERY_REQUIRED");
    expect(f.planClaims.getClaim(claim.id)?.status).toBe("stale");

    const withoutInspection = await f.call(f.session, runId, "resolve_interrupted", {
      summary: "The command timed out.",
    });
    expect(withoutInspection.isError).toBe(true);
    expect(withoutInspection.output).toContain("RECOVERY_INSPECTION_REQUIRED");
    expect(f.questions.list()).toHaveLength(0);

    const inspected = await f.call(f.session, runId, "read_file", { path: "state.txt" });
    expect(inspected.isError, inspected.output).toBe(false);
    expect(inspected.output).toContain("RECOVERY_INSPECTION_EVIDENCE");

    const pending = f.call(f.session, runId, "resolve_interrupted", {
      summary: "Read the current workspace state after the plan claim expired.",
    });
    const paused = await f.answer(pending, "保持暂停");
    expect(paused.isError).toBe(true);
    expect(f.planClaims.getClaim(claim.id)?.status).toBe("stale");

    const retryRecovery = f.call(f.session, runId, "resolve_interrupted", {
      summary:
        "The inspected workspace state is unchanged; keep the step pending for a fresh claim.",
    });
    const recovered = await f.answer(retryRecovery, "继续执行");
    expect(recovered.isError, recovered.output).toBe(false);
    expect(recovered.output).toContain("1 old plan claim(s) released");
    expect(f.planClaims.getClaim(claim.id)?.status).toBe("released");
    expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("pending");
    const duplicateRecovery = await f.call(f.session, runId, "resolve_interrupted", {
      summary: "This recovery was already confirmed.",
    });
    expect(duplicateRecovery.isError).toBe(true);
    expect(duplicateRecovery.output).toContain("RUN_SETTLEMENT_INCOMPLETE");
    expect(duplicateRecovery.output).toContain(runId);
    expect(duplicateRecovery.output).not.toContain("No unresolved side effect");
    expect(f.questions.list()).toHaveLength(0);
    expect(f.confirmRunStopped).toHaveBeenCalledTimes(1);

    const beginAfterRecovery = await f.call(f.session, runId, "begin_plan_step", {
      revision: f.chat.workbench.state(f.session.id).plan.revision,
      step_id: f.todo.id,
    });
    expect(beginAfterRecovery.isError, beginAfterRecovery.output).toBe(false);
    const write = await f.call(f.session, runId, "write_file", {
      path: "after-recovery.txt",
      content: "The confirmed run resumed with a fresh claim.",
    });
    expect(write.isError, write.output).toBe(false);
    expect(await readFile(join(f.root, "after-recovery.txt"), "utf8")).toBe(
      "The confirmed run resumed with a fresh claim.",
    );
  });

  it("settles an uncertain command and releases the same run's expired claim after confirmation", async () => {
    const f = await fixture();
    const runId = f.admit(f.session, "same-run-claim-and-command-recovery");
    f.activate(f.session, runId);
    const claim = f.createOldClaim(f.session, runId);
    const uncertainCallId = "same-run-uncertain-command";
    f.chat.workbench.checkpoint(f.session.id, {
      runId,
      state: "running",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [{ callId: uncertainCallId, name: "run_command", state: "executing" }],
    });
    f.internal.executionSafety.markUncertain(runId, uncertainCallId);
    f.expire(claim.id);
    insertUncertainCommandExchange({
      database: f.database,
      sessionId: f.session.id,
      runId,
      callId: uncertainCallId,
    });

    const beginBeforeRecovery = await f.call(f.session, runId, "begin_plan_step", {
      revision: f.initialPlan.revision,
      step_id: f.todo.id,
    });
    expect(beginBeforeRecovery.isError).toBe(true);
    expect(beginBeforeRecovery.output).toMatch(/PLAN_CLAIM_(?:RECOVERY_REQUIRED|CONFLICT)/);

    f.settlements.begin({
      runId,
      sessionId: f.session.id,
      intendedTerminalStatus: "interrupted",
    });
    expect(() => f.settlements.advanceThroughEffectDomains(runId)).toThrowError(
      /effect is uncertain/i,
    );
    const pendingSettlement = f.settlements.get(runId);
    if (!pendingSettlement) throw new Error("Expected the run settlement to be present.");
    // The first failed effect-domain advance durably marks the run as needing
    // reconciliation. Do not attempt to overwrite that reason in the fixture:
    // the production CAS intentionally rejects a second, different blocker.
    expect(pendingSettlement.reconciliationState).toBe("needs_reconciliation");
    expect(pendingSettlement.reconciliationReason).toMatch(/effect is uncertain/i);

    const inspectionCallId = "same-run-recovery-inspection";
    const inspectionArguments = { path: "state.txt" };
    const inspection = await f.call(
      f.session,
      runId,
      "read_file",
      inspectionArguments,
      inspectionCallId,
    );
    expect(inspection.isError, inspection.output).toBe(false);
    insertCompletedToolExchange({
      database: f.database,
      sessionId: f.session.id,
      runId,
      callId: inspectionCallId,
      name: "read_file",
      argumentsText: JSON.stringify(inspectionArguments),
      result: inspection,
    });

    const resolverCallId = "same-run-resolve-interrupted";
    const resolverArguments = {
      summary: "Inspected the command result and current workspace before releasing the claim.",
    };
    const pendingRecovery = f.call(
      f.session,
      runId,
      "resolve_interrupted",
      resolverArguments,
      resolverCallId,
    );
    const recovered = await f.answer(pendingRecovery, "继续执行");
    expect(recovered.isError, recovered.output).toBe(false);
    expect(f.planClaims.getClaim(claim.id)?.status).toBe("released");
    expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("pending");
    insertCompletedToolExchange({
      database: f.database,
      sessionId: f.session.id,
      runId,
      callId: resolverCallId,
      name: "resolve_interrupted",
      argumentsText: JSON.stringify(resolverArguments),
      result: recovered,
    });

    expect(() => f.settlements.verifyEffectDomains(runId)).not.toThrow();
    expect(f.settlementObserver.observe(runId, "tools")).toMatchObject({ state: "settled" });
    const settlement = f.settlements.get(runId);
    if (!settlement) throw new Error("Expected the recovered settlement to be present.");
    f.runtime.transitionRun(runId, "interrupted", "The task stopped after recovery.");
    f.settlements.resumeAfterReconciliation({
      runId,
      expectedRevision: settlement.revision,
      observedPhase: settlement.phase,
      reason: "The uncertain command was inspected and the expired claim was released.",
      intendedTerminalStatus: "interrupted",
    });
    expect(f.settlements.advanceThroughEffectDomains(runId).phase).toBe("claims_settled");
    expect(
      f.settlements.advanceThrough(runId, "queue_settled", {
        intendedTerminalStatus: "interrupted",
        terminalReason: "The task stopped after recovery.",
      }),
    ).toMatchObject({ reconciliationState: "settled" });
    expect(f.settlements.listIncomplete({ sessionId: f.session.id })).toEqual([]);
    f.internal.activeRuns.delete(f.session.id);
    f.internal.acceptedRunIds.delete(f.session.id);
    expect(() =>
      (
        f.chat as unknown as {
          assertRunSettlementAdmission: (sessionId: string, operation: string) => void;
        }
      ).assertRunSettlementAdmission(f.session.id, "chat:send"),
    ).not.toThrow();

    const beginAfterRecovery = await f.call(f.session, runId, "begin_plan_step", {
      revision: f.chat.workbench.state(f.session.id).plan.revision,
      step_id: f.todo.id,
    });
    expect(beginAfterRecovery.isError, beginAfterRecovery.output).toBe(false);
  }, 20_000);

  it("keeps a current-run stale claim blocked while its command is active", async () => {
    const f = await fixture();
    const runId = f.admit(f.session, "current-active-command-claim");
    f.activate(f.session, runId);
    const claim = f.createOldClaim(f.session, runId);
    f.chat.workbench.checkpoint(f.session.id, {
      runId,
      state: "running",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [],
    });
    f.expire(claim.id);
    f.runCleanupState.mockReturnValue("active");

    const inspected = await f.call(f.session, runId, "read_file", { path: "state.txt" });
    expect(inspected.isError, inspected.output).toBe(false);
    const recovery = await f.call(f.session, runId, "resolve_interrupted", {
      summary: "Inspect the command's current effect.",
    });
    expect(recovery.isError).toBe(true);
    expect(recovery.output).toContain("RECOVERY_WRITER_ACTIVE");
    expect(f.questions.list()).toHaveLength(0);
    expect(f.planClaims.getClaim(claim.id)?.status).toBe("stale");
    expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("in_progress");
    expect(f.confirmRunStopped).not.toHaveBeenCalledWith(runId);
  });

  it("rechecks concurrent current-run tool activity when stale-claim recovery is confirmed", async () => {
    const f = await fixture();
    const runId = f.admit(f.session, "current-concurrent-claim-tools");
    f.activate(f.session, runId);
    const claim = f.createOldClaim(f.session, runId);
    f.chat.workbench.checkpoint(f.session.id, {
      runId,
      state: "running",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [],
    });
    f.expire(claim.id);
    const inspected = await f.call(f.session, runId, "read_file", { path: "state.txt" });
    expect(inspected.isError, inspected.output).toBe(false);
    const pending = f.call(f.session, runId, "resolve_interrupted", {
      summary: "Inspect the workspace before accepting the expired claim recovery.",
    });
    await vi.waitFor(() => expect(f.questions.list()).toHaveLength(1));
    f.internal.activeToolCalls.set(runId, 2);
    const blocked = await f.answer(pending, "继续执行");
    expect(blocked.isError).toBe(true);
    expect(blocked.output).toContain("RECOVERY_WRITER_ACTIVE");
    expect(f.planClaims.getClaim(claim.id)?.status).toBe("stale");
    expect(f.confirmRunStopped).not.toHaveBeenCalledWith(runId);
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
    const claim = f.planClaims.listClaims(f.session.id)[0];
    if (!claim) throw new Error("Expected run_command to own the current plan step.");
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
    f.expire(claim.id);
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
    expect(f.planClaims.getClaim(claim.id)?.status).toBe("released");
    expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("pending");
    const reclaimed = await f.call(f.session, runId, "begin_plan_step", {
      revision: f.chat.workbench.state(f.session.id).plan.revision,
      step_id: f.todo.id,
    });
    expect(reclaimed.isError, reclaimed.output).toBe(false);
    const write = await f.call(f.session, runId, "write_file", {
      path: "after-command-recovery.txt",
      content: "The expired claim was released after confirmed recovery.",
    });
    expect(write.isError, write.output).toBe(false);
    expect(await readFile(join(f.root, "after-command-recovery.txt"), "utf8")).toBe(
      "The expired claim was released after confirmed recovery.",
    );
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
      const recoveryRecord = f.database
        .prepare(
          `select payload_json from trajectories
           where session_id = ? and run_id = ? and type = 'recovery_decision'
           order by sequence desc limit 1`,
        )
        .get(owner.id, oldRun) as { payload_json?: string } | undefined;
      expect(
        recoveryRecord?.payload_json ? JSON.parse(recoveryRecord.payload_json).affectedCalls : null,
      ).toContainEqual({ runId: oldRun, callId: "unknown-write" });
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

  it("unlocks the stale-claim and uncertain-command settlement deadlock end to end", async () => {
    const f = await fixture();
    const oldRun = f.admit(f.session, "deadlocked-command-owner");
    const oldClaim = f.createOldClaim(f.session, oldRun);
    const uncertainCallId = "uncertain-command-from-exported-log";
    f.runtime.transitionRun(oldRun, "interrupted", "The command result was not confirmed.");
    f.chat.workbench.checkpoint(f.session.id, {
      runId: oldRun,
      state: "interrupted",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [{ callId: uncertainCallId, name: "run_command", state: "executing" }],
    });
    f.repository.setSetting(`workbench.recovery.${f.session.id}`, {
      uncertain: [uncertainCallId],
    });
    const barrierKey = f.internal.workspaceBarrierKey(f.session);
    if (!barrierKey) throw new Error("Fixture workspace barrier key missing");
    f.repository.setSetting(barrierKey, {
      sessionId: f.session.id,
      runId: oldRun,
      owners: [{ sessionId: f.session.id, runId: oldRun }],
      updatedAt: new Date().toISOString(),
    });
    f.expire(oldClaim.id);
    insertUncertainCommandExchange({
      database: f.database,
      sessionId: f.session.id,
      runId: oldRun,
      callId: uncertainCallId,
    });

    f.settlements.begin({
      runId: oldRun,
      sessionId: f.session.id,
      intendedTerminalStatus: "interrupted",
    });
    expect(() => f.settlements.advanceThroughEffectDomains(oldRun)).toThrowError(
      /effect is uncertain/i,
    );
    expect(f.settlements.get(oldRun)).toMatchObject({
      phase: "pending_effects",
      reconciliationState: "needs_reconciliation",
    });

    const resolverRun = f.admit(f.session, "deadlocked-command-resolver");
    f.activate(f.session, resolverRun);
    const inspectionCallId = "deadlocked-command-inspection";
    const inspectionArguments = { path: "state.txt" };
    const inspection = await f.call(
      f.session,
      resolverRun,
      "read_file",
      inspectionArguments,
      inspectionCallId,
    );
    expect(inspection.isError, inspection.output).toBe(false);
    insertCompletedToolExchange({
      database: f.database,
      sessionId: f.session.id,
      runId: resolverRun,
      callId: inspectionCallId,
      name: "read_file",
      argumentsText: JSON.stringify(inspectionArguments),
      result: inspection,
    });
    const resolverCallId = "deadlocked-command-resolver-call";
    const resolverArguments = {
      summary: "Inspected the workspace after the uncertain command and stopped its resources.",
    };
    const pending = f.call(
      f.session,
      resolverRun,
      "resolve_interrupted",
      resolverArguments,
      resolverCallId,
    );
    const recovered = await f.answer(pending, "继续执行");
    expect(recovered.isError, recovered.output).toBe(false);
    insertCompletedToolExchange({
      database: f.database,
      sessionId: f.session.id,
      runId: resolverRun,
      callId: resolverCallId,
      name: "resolve_interrupted",
      argumentsText: JSON.stringify(resolverArguments),
      result: recovered,
    });
    expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("released");
    expect(f.repository.getSetting(barrierKey)).toBeNull();
    expect(f.confirmRunStopped).toHaveBeenCalledWith(oldRun);

    const recoveryRecord = f.database
      .prepare(
        `select payload_json from trajectories
         where session_id = ? and run_id = ? and type = 'recovery_decision'
         order by sequence desc limit 1`,
      )
      .get(f.session.id, oldRun) as { payload_json?: string } | undefined;
    expect(
      recoveryRecord?.payload_json ? JSON.parse(recoveryRecord.payload_json).affectedCalls : null,
    ).toContainEqual({ runId: oldRun, callId: uncertainCallId });
    expect(f.settlements.get(oldRun)).toMatchObject({
      reconciliationState: "needs_reconciliation",
    });

    const settlement = f.settlements.get(oldRun);
    if (!settlement) throw new Error("Expected the deadlocked settlement record.");
    expect(
      f.settlements.resumeAfterReconciliation({
        runId: oldRun,
        expectedRevision: settlement.revision,
        observedPhase: settlement.phase,
        reason: "The uncertain command was inspected and explicitly released.",
        intendedTerminalStatus: "interrupted",
      }),
    ).toMatchObject({ reconciliationState: "active" });
    expect(f.settlements.advanceThroughEffectDomains(oldRun).phase).toBe("claims_settled");
    expect(
      f.settlements.advanceThrough(oldRun, "queue_settled", {
        intendedTerminalStatus: "interrupted",
        terminalReason: "Recovered after an uncertain command.",
      }),
    ).toMatchObject({
      phase: "queue_settled",
      reconciliationState: "settled",
    });
    expect(
      f.settlements
        .listIncomplete({ sessionId: f.session.id })
        .some((item) => item.runId === oldRun),
    ).toBe(false);

    f.internal.activeRuns.delete(f.session.id);
    f.internal.acceptedRunIds.delete(f.session.id);
    expect(f.chat.isSessionBusy(f.session.id, true, resolverRun)).toBe(false);
    const admission = (
      f.chat as unknown as {
        assertRunSettlementAdmission: (
          sessionId: string,
          operation: string,
          acceptedRunId?: string,
        ) => void;
      }
    ).assertRunSettlementAdmission.bind(f.chat);
    expect(() => admission(f.session.id, "chat:send", resolverRun)).not.toThrow();
  }, 20_000);

  it("does not treat an incomplete terminal owner as active, while still guarding live recovery effects", async () => {
    const f = await fixture();
    const oldRun = f.admit(f.child, "settlement-owned-child");
    const oldClaim = f.createOldClaim(f.child, oldRun);
    const uncertainCallId = "settlement-owned-command";
    f.runtime.transitionRun(oldRun, "interrupted", "The command result was not confirmed.");
    f.chat.workbench.checkpoint(f.child.id, {
      runId: oldRun,
      state: "interrupted",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [{ callId: uncertainCallId, name: "run_command", state: "executing" }],
    });
    f.repository.setSetting(`workbench.recovery.${f.child.id}`, {
      uncertain: [uncertainCallId],
    });
    const barrierKey = f.internal.workspaceBarrierKey(f.child);
    if (!barrierKey) throw new Error("Fixture workspace barrier key missing");
    f.repository.setSetting(barrierKey, {
      sessionId: f.child.id,
      runId: oldRun,
      owners: [{ sessionId: f.child.id, runId: oldRun }],
      updatedAt: new Date().toISOString(),
    });
    f.expire(oldClaim.id);
    insertUncertainCommandExchange({
      database: f.database,
      sessionId: f.child.id,
      runId: oldRun,
      callId: uncertainCallId,
    });
    f.settlements.begin({
      runId: oldRun,
      sessionId: f.child.id,
      intendedTerminalStatus: "interrupted",
    });
    expect(() => f.settlements.advanceThroughEffectDomains(oldRun)).toThrowError(
      /effect is uncertain/i,
    );
    expect(f.chat.isSessionBusy(f.child.id)).toBe(true);

    const resolverRun = f.admit(f.session, "settlement-child-resolver");
    f.activate(f.session, resolverRun);
    expect((await f.call(f.session, resolverRun, "read_file", { path: "state.txt" })).isError).toBe(
      false,
    );
    f.runCleanupState.mockReturnValue("clear");
    const pending = f.call(f.session, resolverRun, "resolve_interrupted", {
      summary: "Inspected the terminal child command and its workspace state.",
    });
    await vi.waitFor(() => expect(f.questions.list()).toHaveLength(1));
    const paused = await f.answer(pending, "保持暂停");
    expect(paused.isError).toBe(true);

    f.internal.activeToolCalls.set(oldRun, 1);
    const activeTool = await f.call(f.session, resolverRun, "resolve_interrupted", {
      summary: "Attempt recovery while the child still owns a tool call.",
    });
    expect(activeTool.isError).toBe(true);
    expect(activeTool.output).toContain("RECOVERY_WRITER_ACTIVE");
    f.internal.activeToolCalls.delete(oldRun);

    f.runCleanupState.mockReturnValue("active");
    const activeCleanup = await f.call(f.session, resolverRun, "resolve_interrupted", {
      summary: "Attempt recovery while the child command cleanup is still active.",
    });
    expect(activeCleanup.isError).toBe(true);
    expect(activeCleanup.output).toContain("RECOVERY_WRITER_ACTIVE");
  }, 20_000);

  it("requires exact child call evidence before settling a 1.4.00 cross-session recovery", async () => {
    const f = await fixture();
    const oldRun = f.admit(f.child, "legacy-cross-session-owner");
    const oldClaim = f.createOldClaim(f.child, oldRun);
    const uncertainCallId = "legacy-child-command";
    f.runtime.transitionRun(oldRun, "interrupted", "The command result was not confirmed.");
    f.chat.workbench.checkpoint(f.child.id, {
      runId: oldRun,
      state: "interrupted",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [{ callId: uncertainCallId, name: "run_command", state: "executing" }],
    });
    f.repository.setSetting(`workbench.recovery.${f.child.id}`, {
      uncertain: [uncertainCallId],
    });
    const barrierKey = f.internal.workspaceBarrierKey(f.child);
    if (!barrierKey) throw new Error("Fixture workspace barrier key missing");
    f.repository.setSetting(barrierKey, {
      sessionId: f.child.id,
      runId: oldRun,
      owners: [{ sessionId: f.child.id, runId: oldRun }],
      updatedAt: new Date().toISOString(),
    });
    f.expire(oldClaim.id);
    insertUncertainCommandExchange({
      database: f.database,
      sessionId: f.child.id,
      runId: oldRun,
      callId: uncertainCallId,
    });

    f.settlements.begin({
      runId: oldRun,
      sessionId: f.child.id,
      intendedTerminalStatus: "interrupted",
    });
    expect(() => f.settlements.advanceThroughEffectDomains(oldRun)).toThrowError(
      /effect is uncertain/i,
    );

    const resolverRun = f.admit(f.session, "legacy-cross-session-resolver");
    f.activate(f.session, resolverRun);
    const inspectionCallId = "legacy-parent-inspection";
    const inspectionArguments = { path: "state.txt" };
    const inspection = await f.call(
      f.session,
      resolverRun,
      "read_file",
      inspectionArguments,
      inspectionCallId,
    );
    expect(inspection.isError, inspection.output).toBe(false);
    insertCompletedToolExchange({
      database: f.database,
      sessionId: f.session.id,
      runId: resolverRun,
      callId: inspectionCallId,
      name: "read_file",
      argumentsText: JSON.stringify(inspectionArguments),
      result: inspection,
    });
    const resolverCallId = "legacy-parent-recovery";
    const resolverArguments = { summary: "Inspected the child command's workspace state." };
    const pending = f.call(
      f.session,
      resolverRun,
      "resolve_interrupted",
      resolverArguments,
      resolverCallId,
    );
    const recovered = await f.answer(pending, "继续执行");
    expect(recovered.isError, recovered.output).toBe(false);
    insertCompletedToolExchange({
      database: f.database,
      sessionId: f.session.id,
      runId: resolverRun,
      callId: resolverCallId,
      name: "resolve_interrupted",
      argumentsText: JSON.stringify(resolverArguments),
      result: recovered,
    });
    expect(f.planClaims.getClaim(oldClaim.id)?.status).toBe("released");
    expect(f.repository.getSetting(barrierKey)).toBeNull();

    const ownerRecord = f.database
      .prepare(
        `select id from trajectories
         where session_id = ? and run_id = ? and type = 'recovery_decision'
         order by sequence desc limit 1`,
      )
      .get(f.child.id, oldRun) as { id: string } | undefined;
    if (!ownerRecord) throw new Error("Expected owner recovery record.");
    expect(f.settlementObserver.observe(oldRun, "tools")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([`trajectory-recovery:${ownerRecord.id}:${uncertainCallId}`]),
    });

    const resolverRecord = f.database
      .prepare(
        `select id, payload_json from trajectories
         where session_id = ? and run_id = ? and type = 'recovery_decision'
         order by sequence desc limit 1`,
      )
      .get(f.session.id, resolverRun) as { id: string; payload_json: string } | undefined;
    if (!resolverRecord) throw new Error("Expected resolver recovery record.");
    const legacyPayload = JSON.parse(resolverRecord.payload_json) as Record<string, unknown>;
    expect(legacyPayload.affectedRunIds).toEqual(expect.arrayContaining([oldRun, resolverRun]));
    expect(legacyPayload.affectedCallIds).not.toEqual(expect.arrayContaining([uncertainCallId]));
    delete legacyPayload.resolverRunId;
    delete legacyPayload.resolverSessionId;
    delete legacyPayload.affectedCalls;
    f.database
      .prepare("update trajectories set payload_json = ? where id = ?")
      .run(JSON.stringify(legacyPayload), resolverRecord.id);
    expect(
      f.database
        .prepare(
          "delete from trajectories where session_id = ? and run_id = ? and type = 'recovery_decision'",
        )
        .run(f.child.id, oldRun).changes,
    ).toBe(1);

    expect(f.settlementObserver.observe(oldRun, "tools")).toMatchObject({
      state: "blocked",
      blocker: expect.stringContaining(uncertainCallId),
    });
    const blockedSettlement = f.settlements.get(oldRun);
    if (!blockedSettlement) throw new Error("Expected the child settlement record.");
    expect(blockedSettlement.reconciliationState).toBe("needs_reconciliation");
    expect(() =>
      f.settlements.resumeAfterReconciliation({
        runId: oldRun,
        expectedRevision: blockedSettlement.revision,
        observedPhase: blockedSettlement.phase,
        reason: "Attempted reconciliation without the child call binding.",
        intendedTerminalStatus: "interrupted",
      }),
    ).toThrowError(/effect is uncertain/i);

    // A genuine 1.4.00 receipt can settle only when its flat call list names the
    // child call and durable evidence proves that call has one owning run.
    const exactLegacyPayload = {
      ...legacyPayload,
      affectedCallIds: [
        ...new Set([...(legacyPayload.affectedCallIds as string[]), uncertainCallId]),
      ],
    };
    const exactLegacyRecord = f.repository.appendTrajectoryEvent({
      sessionId: f.session.id,
      runId: resolverRun,
      type: "recovery_decision",
      summary: "Recovery: continue · released",
      payload: exactLegacyPayload,
    });
    expect(f.settlementObserver.observe(oldRun, "tools")).toMatchObject({
      state: "settled",
      refs: expect.arrayContaining([
        `trajectory-recovery:${exactLegacyRecord.id}:${uncertainCallId}`,
      ]),
    });
    const settlement = f.settlements.get(oldRun);
    if (!settlement) throw new Error("Expected the child settlement record.");
    expect(settlement.reconciliationState).toBe("needs_reconciliation");
    f.settlements.resumeAfterReconciliation({
      runId: oldRun,
      expectedRevision: settlement.revision,
      observedPhase: settlement.phase,
      reason: "The legacy cross-session command recovery was independently verified.",
      intendedTerminalStatus: "interrupted",
    });
    expect(
      f.settlements.advanceThrough(oldRun, "queue_settled", {
        intendedTerminalStatus: "interrupted",
      }),
    ).toMatchObject({ phase: "queue_settled", reconciliationState: "settled" });
    expect(f.settlements.listIncomplete({ sessionId: f.child.id })).toEqual([]);
  }, 20_000);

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

  it("rejects confirmation when late uncertainty is followed by fresh inspection evidence", async () => {
    const f = await fixture();
    const oldRun = f.admit(f.child, "late-uncertainty-owner-run");
    const claim = f.createOldClaim(f.child, oldRun);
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
    f.expire(claim.id);
    const resolverRun = f.admit(f.session, "late-uncertainty-resolver-run");
    f.activate(f.session, resolverRun);
    const inspectionCallId = "recovery-race-inspection";
    expect(
      (await f.call(f.session, resolverRun, "read_file", { path: "state.txt" }, inspectionCallId))
        .isError,
    ).toBe(false);
    const pending = f.call(f.session, resolverRun, "resolve_interrupted", {
      summary: "Read the current workspace state.",
    });
    await vi.waitFor(() => expect(f.questions.list()).toHaveLength(1));

    f.internal.executionSafety.markUncertain(resolverRun, "late-uncertainty");
    expect(
      (await f.call(f.session, resolverRun, "read_file", { path: "state.txt" }, inspectionCallId))
        .isError,
    ).toBe(false);
    expect(f.internal.executionSafety.inspectionEvidence(resolverRun)).toContain(inspectionCallId);

    const result = await f.answer(pending, "继续执行");
    expect(result).toMatchObject({
      isError: true,
      output: expect.stringContaining("RECOVERY_STATE_CHANGED"),
    });
    expect(f.planClaims.getClaim(claim.id)?.status).toBe("stale");
    expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("in_progress");
    expect(f.repository.getSetting(barrierKey)).toBeTruthy();
    expect(f.internal.executionSafety.inspect(resolverRun)).toMatchObject({
      resolved: false,
      uncertain: expect.arrayContaining([
        expect.stringContaining(`plan-claim:${claim.id}:`),
        "late-uncertainty",
      ]),
    });
    expect(f.confirmRunStopped).not.toHaveBeenCalled();
  }, 15_000);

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

  it("does not release a current-run lease that merely shares a call ID with another run", async () => {
    const f = await fixture();
    const sharedCallId = "shared-cross-run-call";
    const oldRun = f.admit(f.child, "cross-run-call-id-owner");
    const claim = f.createOldClaim(f.child, oldRun);
    f.runtime.transitionRun(oldRun, "interrupted", "Fixture interruption");
    f.chat.workbench.checkpoint(f.child.id, {
      runId: oldRun,
      state: "interrupted",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [{ callId: sharedCallId, name: "write_file", state: "executing" }],
    });
    f.repository.setSetting(`workbench.recovery.${f.child.id}`, {
      uncertain: [sharedCallId],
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
    const resolverRun = f.admit(f.session, "cross-run-call-id-resolver");
    f.activate(f.session, resolverRun);
    expect((await f.call(f.session, resolverRun, "read_file", { path: "state.txt" })).isError).toBe(
      false,
    );
    const pending = f.call(f.session, resolverRun, "resolve_interrupted", {
      summary: "Read the current workspace state.",
    });
    await vi.waitFor(() => expect(f.questions.list()).toHaveLength(1));

    const leaseController = new AbortController();
    const release = await f.internal.fileLocks.acquire(
      [f.root],
      true,
      {
        sessionId: f.session.id,
        runId: resolverRun,
        toolCallId: sharedCallId,
        label: f.session.title,
      },
      leaseController.signal,
      async () => false,
    );
    try {
      const result = await f.answer(pending, "继续执行");
      expect(result).toMatchObject({
        isError: true,
        output: expect.stringContaining("RECOVERY_WRITER_ACTIVE"),
      });
      expect(f.internal.fileLocks.hasRun(resolverRun)).toBe(true);
      expect(f.planClaims.getClaim(claim.id)?.status).toBe("stale");
      expect(f.repository.getSetting(barrierKey)).toBeTruthy();
      expect(f.confirmRunStopped).not.toHaveBeenCalledWith(oldRun);
    } finally {
      release();
      leaseController.abort();
    }
  });
});
