import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, SessionView } from "../../shared/domain";
import { AgentProfileService } from "../agents/agent-profile-service";
import {
  CompletionDecisionService,
  SqliteCompletionDecisionStore,
} from "../completion/completion-decision-service";
import { CompletionRecoveryService } from "../completion/completion-recovery-service";
import { GoalIpcService } from "../goals/goal-ipc";
import { GoalService } from "../goals/goal-service";
import { ManualEvidenceService } from "../goals/manual-evidence-service";
import { SqliteGoalStore } from "../goals/sqlite-goal-store";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { QuestionBroker } from "../permissions/question-broker";
import type { StreamTurnInput } from "../providers/model-stream";
import { RuntimeService } from "../runtime/runtime-service";
import { ProductionRunSettlementEffectObserver } from "../settlement/production-run-settlement-effect-observer";
import { RunSettlementError } from "../settlement/run-settlement";
import type { SettledRunCompletion } from "../settlement/run-settlement-completion";
import { RunSettlementService } from "../settlement/run-settlement-service";
import { SqliteRunSettlementStore } from "../settlement/sqlite-run-settlement-store";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { HostCommandService } from "../tools/host-command-service";
import { ToolRegistry } from "../tools/tool-registry";
import { readPersistedFinalArtifactRevision } from "../verification/artifact-evidence-service";
import {
  type SqliteVerificationJobContext,
  SqliteVerificationRecordStore,
} from "../verification/sqlite-verification-store";
import { VerificationRecordService } from "../verification/verification-records";
import { ChatService } from "./chat-service";

const modelStream = vi.hoisted(() => vi.fn());
vi.mock("../providers/model-stream", async (original) => ({
  ...(await original<typeof import("../providers/model-stream")>()),
  streamModelTurn: modelStream,
  streamModelAttempt: modelStream,
}));

const VERIFY_COMMAND = `node -e "process.stdout.write('verified')"`;
const SECONDARY_VERIFY_COMMAND = `node -e "process.stdout.write('secondary')"`;
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  modelStream.mockReset();
  vi.restoreAllMocks();
});

async function git(cwd: string, args: string[]): Promise<void> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    execFile("git", args, { cwd, windowsHide: true }, (error) => {
      if (error) rejectPromise(error);
      else resolvePromise();
    });
  });
}

function count(database: ReturnType<typeof openDatabase>, sql: string, ...values: SQLInputValue[]) {
  const row = database.prepare(sql).get(...values) as { count?: number } | undefined;
  return Number(row?.count ?? 0);
}

function writeThenFinalTurns(): void {
  let round = 0;
  modelStream.mockImplementation(async function* (_request: StreamTurnInput) {
    round += 1;
    if (round === 1) {
      yield {
        type: "tool_call_started" as const,
        index: 0,
        name: "write_file",
        callId: "write-verification-target",
      };
      yield {
        type: "tool_call_arguments" as const,
        index: 0,
        arguments: JSON.stringify({
          path: "verification-target.ts",
          content: "export const verificationTarget = true;\n",
        }),
      };
      return;
    }
    yield {
      type: "text_delta" as const,
      text: round === 2 ? "Verification handoff complete." : "Verification outcome reported.",
    };
  });
}

function finalOnlyTurn(): void {
  modelStream.mockImplementation(async function* () {
    yield { type: "text_delta" as const, text: "The requested result is ready." };
  });
}

async function fixture(
  options: {
    acceptance?: "command" | "manual" | "mixed" | "response_only" | "artifact";
    verificationCommands?: string[] | null;
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "mingshen-verification-runtime-"));
  await git(root, ["init", "--quiet"]);
  if (options.verificationCommands !== null)
    await writeFile(
      join(root, "mingshen.verify.json"),
      JSON.stringify({ commands: options.verificationCommands ?? [VERIFY_COMMAND] }),
      "utf8",
    );

  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  const agentProfileService = new AgentProfileService(repository);
  const provider = repository.insertProvider({
    name: "Verification runtime fixture",
    baseUrl: "https://fixture.invalid/v1",
    protocol: "openai_responses",
    authMode: "bearer",
    customHeaderName: null,
  });
  repository.insertModel({
    providerId: provider.id,
    modelId: "verification-runtime-fixture",
    displayName: "Verification runtime fixture",
    contextWindow: 128_000,
    maxOutputTokens: 2_048,
    inputModalities: ["text"],
    outputModalities: ["text"],
    toolCalls: true,
    parallelToolCalls: false,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  });
  const model = repository.getProvider(provider.id)?.models[0];
  if (!model) throw new Error("Fixture model is missing.");
  const session = repository.insertSession({
    title: "Verification runtime fixture",
    agentMode: "code",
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

  const runtime = new RuntimeService(database, repository);
  const hostCommands = new HostCommandService();
  const toolRegistry = new ToolRegistry(undefined, undefined, hostCommands);
  const runSettlementService = new RunSettlementService(
    new SqliteRunSettlementStore(database),
    () => new Date(),
    new ProductionRunSettlementEffectObserver(database, {
      runCleanupState: (runId) => toolRegistry.runCleanupState(runId),
    }),
  );
  const goalService = new GoalService(new SqliteGoalStore(database));
  const manualEvidenceService = new ManualEvidenceService(database);
  const verificationStore = new SqliteVerificationRecordStore(
    database,
    (job): SqliteVerificationJobContext => ({
      goalId: job.goalId,
      planStepId: job.planStepId,
      goalRevision: job.goalRevision,
      acceptanceContractSha256: job.acceptanceContractSha256,
      attempt: job.attempt,
    }),
  );
  const verificationRecordService = new VerificationRecordService(verificationStore);
  let completionRecoveryService: CompletionRecoveryService | null = null;
  let chatForCompletion: ChatService | null = null;
  const completionDecisionService = new CompletionDecisionService(
    new SqliteCompletionDecisionStore(database),
    {
      onDecisionAvailable: (decision) => {
        if (decision.goalId && completionRecoveryService)
          completionRecoveryService.projectGoal(decision.goalId);
        chatForCompletion?.reconcileCompletionDecision(decision);
      },
    },
  );
  completionRecoveryService = new CompletionRecoveryService(
    database,
    completionDecisionService,
    manualEvidenceService,
    goalService,
    {
      readArtifactRevision: (runId) => readPersistedFinalArtifactRevision(database, runId),
    },
  );
  const goal = goalService.createUserGoal({
    sessionId: session.id,
    objective: "Create a file and persist the exact host verification receipt.",
    constraints: [],
    acceptanceCriteria:
      options.acceptance === "manual"
        ? [
            {
              statement: "The owner confirms the delivered verification result.",
              verifierKind: "manual_confirmation",
              specJson: {},
              mandatory: true,
            },
          ]
        : options.acceptance === "mixed"
          ? [
              {
                statement: "The configured host verification command exits successfully.",
                verifierKind: "command_exit",
                specJson: { command: VERIFY_COMMAND },
                mandatory: true,
              },
              {
                statement: "The owner confirms the delivered verification result.",
                verifierKind: "manual_confirmation",
                specJson: {},
                mandatory: true,
              },
            ]
          : options.acceptance === "response_only"
            ? [
                {
                  statement: "The final assistant response records the verification handoff.",
                  verifierKind: "response_only",
                  specJson: {},
                  mandatory: true,
                },
              ]
            : options.acceptance === "artifact"
              ? [
                  {
                    statement: "The verification target exists.",
                    verifierKind: "artifact_exists",
                    specJson: { path: "verification-target.ts" },
                    mandatory: true,
                  },
                ]
              : [
                  {
                    statement: "The configured host verification command exits successfully.",
                    verifierKind: "command_exit",
                    specJson: { command: VERIFY_COMMAND },
                    mandatory: true,
                  },
                ],
    budget: {},
  });

  const events: ChatStreamEvent[] = [];
  const finalAssistantReceiptCounts: number[] = [];
  const receiptCount = () => count(database, "select count(*) as count from verification_receipts");
  const emit = vi.fn((event: ChatStreamEvent) => {
    events.push(event);
    if (
      event.type === "assistant_message" &&
      event.message.parts.some((part) => part.type === "text" && part.text.trim())
    )
      finalAssistantReceiptCounts.push(receiptCount());
    runtime.recordEvent(event);
  });
  const chat = new ChatService({
    repository,
    runtimeService: runtime,
    runSettlementService,
    goalService,
    manualEvidenceService,
    verificationRecordService,
    completionDecisionService,
    providerService: { getActiveApiKey: () => "fixture" },
    agentProfileService: {
      syncWorkspace: agentProfileService.syncWorkspace.bind(agentProfileService),
    },
    customCommandService: { prepare: vi.fn(async () => null) },
    customToolService: { has: vi.fn(async () => false) },
    toolRegistry,
    approvalBroker: new ApprovalBroker(),
    permissions: new PermissionStore(),
    questionBroker: new QuestionBroker(),
    projectConfigService: { load: async () => ({ mcpServers: [] }) },
    mcpService: {
      list: () => [],
      syncWorkspaceConfig: async () => undefined,
      toolDefinitions: async () => [],
    },
    dockerService: { getImage: () => null },
    snapshotService: {
      create: async () => undefined,
      createFileCheckpoint: async () => undefined,
    },
    emit,
    onRunSettled: ({ runId }: SettledRunCompletion) => {
      runSettlementService.advanceThrough(runId, "queue_settled");
      const link = goalService.getRunLink(runId);
      if (link) completionRecoveryService?.projectGoal(link.goalId);
    },
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  chatForCompletion = chat;
  const goalIpc = new GoalIpcService({
    goalService,
    completionDecisionService,
    manualEvidenceService,
    readFinalArtifactRevision: (runId) => readPersistedFinalArtifactRevision(database, runId),
    runtimeService: runtime,
    repository,
  });
  const internal = chat as unknown as {
    buildSystemPrompt: (session: SessionView) => Promise<string>;
    buildRuntimePromptContext: (...args: unknown[]) => Promise<string>;
    prepareProjectMemory: () => Promise<void>;
    runPostEditChecks: () => Promise<string>;
    runVerification: (
      session: SessionView,
      runId: string,
      changedPaths: string[],
      signal: AbortSignal,
      attempt: number,
      commandWork?: boolean,
    ) => Promise<string>;
    runHostTool: (
      session: SessionView,
      runId: string,
      signal: AbortSignal,
      name: string,
      args: Record<string, unknown>,
      options?: Record<string, unknown>,
    ) => Promise<unknown>;
    emitVerificationActivity: (jobId: string, commandId: string) => void;
    runPromises: Map<string, Promise<unknown>>;
  };
  vi.spyOn(internal, "buildSystemPrompt").mockResolvedValue("Verification runtime fixture");
  vi.spyOn(internal, "buildRuntimePromptContext").mockResolvedValue("");
  vi.spyOn(internal, "prepareProjectMemory").mockResolvedValue(undefined);
  vi.spyOn(internal, "runPostEditChecks").mockResolvedValue("");
  chat.setModelRetrySettings({ maxRetries: 0 });
  cleanups.push(async () => {
    await chat.shutdown();
    database.close();
    const temporaryRoot = resolve(await realpath(tmpdir()));
    const target = resolve(await realpath(root));
    if (!target.toLowerCase().startsWith(`${temporaryRoot}${sep}`.toLowerCase()))
      throw new Error(`Fixture path escaped the temporary directory: ${target}`);
    await rm(target, { recursive: true, force: true });
  });

  return {
    chat,
    completionDecisionService,
    database,
    events,
    finalAssistantReceiptCounts,
    goal,
    goalIpc,
    goalService,
    internal,
    manualEvidenceService,
    receiptCount,
    repository,
    runtime,
    runSettlementService,
    run: async () => {
      const accepted = await chat.send({
        sessionId: session.id,
        text: goal.goal.objective,
        goalId: goal.goal.id,
        idempotencyKey: `verification-runtime-${Date.now()}`,
      });
      const completion = internal.runPromises.get(accepted.runId);
      if (!completion) throw new Error(`Run completion is missing for ${accepted.runId}.`);
      await completion;
      return accepted.runId;
    },
    linkVerificationRun: () => {
      const admitted = runtime.admitTurn({
        sessionId: session.id,
        idempotencyKey: `verification-link-${Date.now()}-${Math.random()}`,
        requestHash: "e".repeat(64),
        source: "chat",
      });
      goalService.linkRun({
        goalId: goal.goal.id,
        runtimeRunId: admitted.runId,
        relation: "verification",
      });
      return admitted.runId;
    },
    session,
  };
}

describe("verification runtime integration", () => {
  it("runs Goal command acceptance when the model made no edits and invoked no tools", async () => {
    const f = await fixture();
    finalOnlyTurn();
    const runHostTool = vi.spyOn(f.internal, "runHostTool");

    const runId = await f.run();

    expect(
      runHostTool.mock.calls.some(
        ([session, calledRunId, , toolName, args]) =>
          (session as SessionView).id === f.session.id &&
          calledRunId === runId &&
          toolName === "run_command" &&
          (args as Record<string, unknown>).command === VERIFY_COMMAND,
      ),
    ).toBe(true);
    expect(
      f.database
        .prepare(
          `select jobs.status as job_status, receipts.status as receipt_status,
                  receipts.exit_status, receipts.exit_code, evidence.verdict
           from verification_jobs jobs
           join verification_receipts receipts on receipts.job_id = jobs.id
           join evidence_links evidence on evidence.source_ref = receipts.id
           where jobs.parent_run_id = ? and jobs.goal_id = ?`,
        )
        .all(runId, f.goal.goal.id),
    ).toEqual([
      {
        job_status: "passed",
        receipt_status: "passed",
        exit_status: "exited",
        exit_code: 0,
        verdict: "passed",
      },
    ]);
  }, 20_000);

  it("uses one durable job for every discovered and acceptance-linked command", async () => {
    const f = await fixture({
      verificationCommands: [SECONDARY_VERIFY_COMMAND, VERIFY_COMMAND],
    });
    writeThenFinalTurns();

    const runId = await f.run();

    expect(
      f.database
        .prepare(
          `select count(*) as count from verification_jobs
           where parent_run_id = ? and goal_id = ?`,
        )
        .get(runId, f.goal.goal.id),
    ).toEqual({ count: 1 });
    expect(
      f.database
        .prepare(
          `select commands.command, commands.dispatch_phase, receipts.status
           from verification_commands commands
           join verification_jobs jobs on jobs.id = commands.job_id
           join verification_receipts receipts on receipts.command_id = commands.id
           where jobs.parent_run_id = ?
           order by commands.ordinal`,
        )
        .all(runId),
    ).toEqual([
      {
        command: SECONDARY_VERIFY_COMMAND,
        dispatch_phase: "settled",
        status: "passed",
      },
      {
        command: VERIFY_COMMAND,
        dispatch_phase: "settled",
        status: "passed",
      },
    ]);
    expect(
      count(
        f.database,
        `select count(*) as count from evidence_links
         where runtime_run_id = ? and source_kind = 'verification_receipt'`,
        runId,
      ),
    ).toBe(1);
  }, 20_000);

  it("persists a not-covered terminal receipt when no project check is configured", async () => {
    const f = await fixture({ acceptance: "artifact", verificationCommands: null });
    const runId = f.linkVerificationRun();

    expect(
      await f.internal.runVerification(
        f.session,
        runId,
        ["verification-target.ts"],
        new AbortController().signal,
        1,
      ),
    ).toBe("");

    expect(
      f.database
        .prepare(
          `select jobs.status as job_status, receipts.status as receipt_status,
                  receipts.exit_status, commands.dispatch_phase
           from verification_jobs jobs
           join verification_receipts receipts on receipts.job_id = jobs.id
           join verification_commands commands on commands.id = receipts.command_id
           where jobs.parent_run_id = ?`,
        )
        .all(runId),
    ).toEqual([
      {
        job_status: "blocked",
        receipt_status: "blocked",
        exit_status: "unknown",
        dispatch_phase: "unknown",
      },
    ]);
  }, 20_000);

  it("persists unsupported evidence when the active profile cannot run commands", async () => {
    const f = await fixture();
    const runId = f.linkVerificationRun();

    expect(
      await f.internal.runVerification(
        { ...f.session, agentProfileId: "code-review" },
        runId,
        ["verification-target.ts"],
        new AbortController().signal,
        1,
      ),
    ).toBe("");

    expect(
      f.database
        .prepare(
          `select json_extract(commands.output_summary, '$.coverage') as coverage,
                  receipts.status, evidence.verdict
           from verification_jobs jobs
           join verification_commands commands on commands.job_id = jobs.id
           join verification_receipts receipts on receipts.command_id = commands.id
           join evidence_links evidence on evidence.source_ref = receipts.id
           where jobs.parent_run_id = ?`,
        )
        .get(runId),
    ).toEqual({
      coverage: "unsupported",
      status: "blocked",
      verdict: "blocked",
    });
  }, 20_000);

  it("persists blocked evidence when project discovery is denied", async () => {
    const f = await fixture();
    const runId = f.linkVerificationRun();
    vi.spyOn(f.internal, "runHostTool").mockResolvedValue({
      output: "Read denied by fixture policy",
      isError: true,
    });

    const feedback = await f.internal.runVerification(
      f.session,
      runId,
      ["verification-target.ts"],
      new AbortController().signal,
      1,
    );

    expect(feedback).toContain("project discovery failed");
    expect(
      f.database
        .prepare(
          `select json_extract(commands.output_summary, '$.coverage') as coverage,
                  receipts.status, evidence.verdict
           from verification_jobs jobs
           join verification_commands commands on commands.job_id = jobs.id
           join verification_receipts receipts on receipts.command_id = commands.id
           join evidence_links evidence on evidence.source_ref = receipts.id
           where jobs.parent_run_id = ?`,
        )
        .get(runId),
    ).toEqual({
      coverage: "unsupported",
      status: "blocked",
      verdict: "blocked",
    });
  }, 20_000);

  it("persists a blocked receipt without inventing criteria when the Goal contract is unavailable", async () => {
    const f = await fixture();
    const runId = f.linkVerificationRun();
    vi.spyOn(f.goalService, "get").mockImplementation(() => {
      throw new Error("Fixture Goal contract is unavailable.");
    });

    const feedback = await f.internal.runVerification(
      f.session,
      runId,
      ["verification-target.ts"],
      new AbortController().signal,
      1,
    );

    expect(feedback).toContain("Goal acceptance contract could not be resolved");
    expect(
      f.database
        .prepare(
          `select jobs.status as job_status,
                  json_extract(commands.output_summary, '$.coverage') as coverage,
                  receipts.status as receipt_status
           from verification_jobs jobs
           join verification_commands commands on commands.job_id = jobs.id
           join verification_receipts receipts on receipts.job_id = jobs.id
           where jobs.parent_run_id = ?`,
        )
        .get(runId),
    ).toEqual({
      job_status: "blocked",
      coverage: "unsupported",
      receipt_status: "blocked",
    });
    expect(
      count(
        f.database,
        `select count(*) as count
         from evidence_links evidence
         join verification_receipts receipts on receipts.id = evidence.source_ref
         join verification_jobs jobs on jobs.id = receipts.job_id
         where jobs.parent_run_id = ?`,
        runId,
      ),
    ).toBe(0);
  }, 20_000);

  it("persists the command chain before delivering the Goal completion", async () => {
    const f = await fixture();
    const emitVerificationActivity = vi.spyOn(f.internal, "emitVerificationActivity");
    writeThenFinalTurns();

    const runId = await f.run();

    expect(emitVerificationActivity).toHaveBeenCalledTimes(4);
    expect(
      f.database
        .prepare(
          `select status from verification_jobs
           where parent_run_id = ? and goal_id = ?`,
        )
        .all(runId, f.goal.goal.id),
    ).toEqual([{ status: "passed" }]);
    expect(
      f.database
        .prepare(
          `select commands.dispatch_phase, commands.exit_status, commands.exit_code
           from verification_commands commands
           join verification_jobs jobs on jobs.id = commands.job_id
           where jobs.parent_run_id = ?`,
        )
        .all(runId),
    ).toEqual([{ dispatch_phase: "settled", exit_status: "exited", exit_code: 0 }]);
    expect(
      f.database
        .prepare(
          `select receipts.status, evidence.verdict
           from verification_receipts receipts
           join verification_jobs jobs on jobs.id = receipts.job_id
           join evidence_links evidence on evidence.source_ref = receipts.id
           where jobs.parent_run_id = ?`,
        )
        .all(runId),
    ).toEqual([{ status: "passed", verdict: "passed" }]);
    const verificationEvents = f.events.filter(
      (event): event is Extract<ChatStreamEvent, { type: "verification_updated" }> =>
        event.type === "verification_updated",
    );
    expect(
      verificationEvents.map((event) => ({
        sessionId: event.sessionId,
        runId: event.runId,
        dispatchPhase: event.verification.dispatchPhase,
        status: event.verification.status,
        receiptStatus: event.verification.receipt?.status ?? null,
      })),
    ).toEqual([
      {
        sessionId: f.session.id,
        runId,
        dispatchPhase: "queued",
        status: "queued",
        receiptStatus: null,
      },
      {
        sessionId: f.session.id,
        runId,
        dispatchPhase: "reading",
        status: "running",
        receiptStatus: null,
      },
      {
        sessionId: f.session.id,
        runId,
        dispatchPhase: "dispatched",
        status: "running",
        receiptStatus: null,
      },
      {
        sessionId: f.session.id,
        runId,
        dispatchPhase: "settled",
        status: "passed",
        receiptStatus: "passed",
      },
    ]);

    const decision = f.database
      .prepare(
        `select delivery_status, reason_code, artifact_revision
         from completion_decisions where runtime_run_id = ?`,
      )
      .get(runId);
    expect(decision).toEqual({
      delivery_status: "delivered",
      reason_code: "VERIFIED",
      artifact_revision: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  }, 20_000);

  it("waits for manual evidence after a terminal run, then delivers and projects the Goal", async () => {
    const f = await fixture({ acceptance: "manual" });
    writeThenFinalTurns();

    const runId = await f.run();

    expect(f.runtime.getRun(runId).status).toBe("completed");
    expect(f.completionDecisionService.getByRuntimeRunId(runId)).toBeNull();
    expect(
      f.database
        .prepare(
          `select session_id, goal_id, reason_code
           from completion_decision_deferrals
           where runtime_run_id = ?`,
        )
        .get(runId),
    ).toEqual({
      session_id: f.session.id,
      goal_id: f.goal.goal.id,
      reason_code: "MANUAL_EVIDENCE_PENDING",
    });
    expect(
      f.database
        .prepare("select phase, reconciliation_state from run_settlements where run_id = ?")
        .get(runId),
    ).toEqual({ phase: "runtime_settled", reconciliation_state: "active" });
    expect(f.repository.getSession(f.session.id)?.status).toBe("running");
    expect(
      f.events.filter(
        (event) =>
          event.type === "run_completed" ||
          (event.type === "session_updated" && event.session.status !== "running"),
      ),
    ).toEqual([]);
    expect(
      f.manualEvidenceService.hasOutstandingMandatoryCriteria({
        sessionId: f.session.id,
        runId,
      }),
    ).toBe(true);

    const link = f.goalService.getRunLink(runId);
    const manualCriterion = f.goal.acceptanceCriteria.find(
      (criterion) => criterion.verifierKind === "manual_confirmation",
    );
    if (!link || !manualCriterion) throw new Error("Manual acceptance fixture is incomplete.");
    const result = f.goalIpc.submitManualEvidence({
      sessionId: f.session.id,
      goalId: f.goal.goal.id,
      runId,
      expectedGoalRevision: link.goalRevision,
      expectedAcceptanceContractSha256: link.acceptanceContractSha256,
      criterionId: manualCriterion.id,
      expectedCriterionRevision: manualCriterion.revision,
      verdict: "passed",
      summary: "The owner inspected the generated artifact and confirmed the result.",
    });

    expect(result.completionDecision).toMatchObject({
      runtimeRunId: runId,
      goalId: f.goal.goal.id,
      deliveryStatus: "delivered",
      reasonCode: "VERIFIED",
    });
    expect(f.completionDecisionService.getByRuntimeRunId(runId)).toEqual(result.completionDecision);
    expect(f.goalService.get(f.goal.goal.id).goal.status).toBe("delivered");
    expect(
      f.database
        .prepare("select phase, reconciliation_state from run_settlements where run_id = ?")
        .get(runId),
    ).toEqual({ phase: "queue_settled", reconciliation_state: "settled" });
    expect(f.repository.getSession(f.session.id)?.status).toBe("idle");
    expect(
      f.events.filter((event) => event.type === "run_completed" && event.runId === runId),
    ).toHaveLength(1);
    expect(
      count(
        f.database,
        `select count(distinct evidence.criterion_id) as count
         from evidence_links evidence
         where evidence.runtime_run_id = ? and evidence.verdict = 'passed'`,
        runId,
      ),
    ).toBe(1);
  }, 20_000);

  it("rolls back the session transition when session settlement cannot commit", async () => {
    const f = await fixture({ acceptance: "response_only" });
    writeThenFinalTurns();
    const advanceThrough = f.runSettlementService.advanceThrough.bind(f.runSettlementService);
    vi.spyOn(f.runSettlementService, "advanceThrough").mockImplementation(
      (runId, throughPhase, input) => {
        if (throughPhase === "session_settled")
          throw new RunSettlementError(
            "SETTLEMENT_CAS_CONFLICT",
            "Fixture rejected the session settlement CAS.",
          );
        return advanceThrough(runId, throughPhase, input);
      },
    );

    const runId = await f.run();

    expect(f.runtime.getRun(runId).status).toBe("completed");
    expect(
      f.database
        .prepare(
          `select phase, reconciliation_state
           from run_settlements where run_id = ?`,
        )
        .get(runId),
    ).toEqual({ phase: "completion_settled", reconciliation_state: "needs_reconciliation" });
    expect(f.repository.getSession(f.session.id)?.status).toBe("running");
    expect(
      f.events.some(
        (event) =>
          (event.type === "run_completed" ||
            event.type === "run_failed" ||
            event.type === "run_interrupted") &&
          event.runId === runId,
      ),
    ).toBe(false);
  }, 20_000);

  it("requires both command and manual evidence in one Goal before delivering", async () => {
    const f = await fixture({ acceptance: "mixed" });
    writeThenFinalTurns();

    const runId = await f.run();

    expect(f.runtime.getRun(runId).status).toBe("completed");
    expect(
      f.database
        .prepare(
          `select status from verification_jobs
           where parent_run_id = ? and goal_id = ?`,
        )
        .all(runId, f.goal.goal.id),
    ).toEqual([{ status: "passed" }]);
    const link = f.goalService.getRunLink(runId);
    const commandCriterion = f.goal.acceptanceCriteria.find(
      (criterion) => criterion.verifierKind === "command_exit",
    );
    const manualCriterion = f.goal.acceptanceCriteria.find(
      (criterion) => criterion.verifierKind === "manual_confirmation",
    );
    if (!link || !commandCriterion || !manualCriterion)
      throw new Error("Mixed acceptance fixture is incomplete.");

    expect(
      f.database
        .prepare(
          `select source_kind, source_ref, verdict from evidence_links
           where runtime_run_id = ? and criterion_id = ?`,
        )
        .get(runId, commandCriterion.id),
    ).toEqual({
      source_kind: "verification_receipt",
      source_ref: expect.stringMatching(/.+/),
      verdict: "passed",
    });
    expect(
      count(
        f.database,
        `select count(*) as count from evidence_links
         where runtime_run_id = ? and source_kind = 'manual'`,
        runId,
      ),
    ).toBe(0);
    expect(f.completionDecisionService.getByRuntimeRunId(runId)).toBeNull();
    expect(
      f.manualEvidenceService.hasOutstandingMandatoryCriteria({
        sessionId: f.session.id,
        runId,
      }),
    ).toBe(true);

    const result = f.goalIpc.submitManualEvidence({
      sessionId: f.session.id,
      goalId: f.goal.goal.id,
      runId,
      expectedGoalRevision: link.goalRevision,
      expectedAcceptanceContractSha256: link.acceptanceContractSha256,
      criterionId: manualCriterion.id,
      expectedCriterionRevision: manualCriterion.revision,
      verdict: "passed",
      summary: "The owner inspected the command result and accepted the final artifact.",
    });

    expect(result.completionDecision).toMatchObject({
      runtimeRunId: runId,
      goalId: f.goal.goal.id,
      deliveryStatus: "delivered",
      reasonCode: "VERIFIED",
    });
    expect(result.completionDecision?.evidenceSnapshot.criteria).toHaveLength(2);
    expect(
      result.completionDecision?.evidenceSnapshot.criteria.every(
        (criterion) => criterion.mandatory && criterion.covered,
      ),
    ).toBe(true);
    expect(
      result.completionDecision?.evidenceSnapshot.criteria
        .map((criterion) => criterion.sourceKind)
        .sort(),
    ).toEqual(["manual", "verification_receipt"]);
    const evidenceIds =
      result.completionDecision?.evidenceSnapshot.criteria.map(
        (criterion) => criterion.evidenceId,
      ) ?? [];
    expect(evidenceIds.every((id) => typeof id === "string" && id.length > 0)).toBe(true);
    expect(new Set(evidenceIds).size).toBe(2);
    expect(f.goalService.get(f.goal.goal.id).goal.status).toBe("delivered");
    const persistedEvidence = f.database
      .prepare(
        `select criterion_id, source_kind, source_ref, verdict
         from evidence_links
         where runtime_run_id = ?`,
      )
      .all(runId);
    expect(persistedEvidence).toHaveLength(2);
    expect(persistedEvidence).toEqual(
      expect.arrayContaining([
        {
          criterion_id: commandCriterion.id,
          source_kind: "verification_receipt",
          source_ref: expect.stringMatching(/.+/),
          verdict: "passed",
        },
        {
          criterion_id: manualCriterion.id,
          source_kind: "manual",
          source_ref: result.evidence.id,
          verdict: "passed",
        },
      ]),
    );
  }, 20_000);

  it("records response-only evidence before freezing a delivered decision", async () => {
    const f = await fixture({ acceptance: "response_only" });
    writeThenFinalTurns();

    const runId = await f.run();

    expect(f.completionDecisionService.getByRuntimeRunId(runId)).toMatchObject({
      deliveryStatus: "delivered",
      reasonCode: "VERIFIED",
      evidenceSnapshot: {
        criteria: [
          expect.objectContaining({
            verifierKind: "response_only",
            sourceKind: "eval",
            covered: true,
          }),
        ],
      },
    });
  }, 20_000);

  it("keeps a host exception fail-closed as unknown verification evidence", async () => {
    const f = await fixture();
    writeThenFinalTurns();
    const originalRunHostTool = f.internal.runHostTool.bind(f.chat);
    vi.spyOn(f.internal, "runHostTool").mockImplementation(
      async (session, runId, signal, name, args, options) => {
        if (name === "run_command") throw new Error("fixture host verification dispatch failed");
        return await originalRunHostTool(session, runId, signal, name, args, options);
      },
    );

    const runId = await f.run();

    expect(
      f.database
        .prepare(
          `select receipts.status, receipts.exit_status, evidence.verdict
           from verification_receipts receipts
           join verification_jobs jobs on jobs.id = receipts.job_id
           left join evidence_links evidence on evidence.source_ref = receipts.id
           where jobs.parent_run_id = ?`,
        )
        .all(runId),
    ).toEqual([{ status: "unknown", exit_status: "unknown", verdict: "unknown" }]);
    expect(
      count(
        f.database,
        `select count(*) as count
         from verification_receipts receipts
         join verification_jobs jobs on jobs.id = receipts.job_id
         where jobs.parent_run_id = ? and receipts.status = 'passed'`,
        runId,
      ),
    ).toBe(0);
    expect(
      f.database
        .prepare(
          `select delivery_status, reason_code
           from completion_decisions where runtime_run_id = ?`,
        )
        .get(runId),
    ).toEqual({
      delivery_status: "blocked",
      reason_code: "ACCEPTANCE_INCOMPLETE",
    });
  }, 20_000);

  it("does not expose the final assistant handoff before the receipt is durable", async () => {
    const f = await fixture();
    writeThenFinalTurns();

    await f.run();

    expect(f.receiptCount()).toBe(1);
    expect(f.finalAssistantReceiptCounts).toEqual([1]);
  }, 20_000);
});
