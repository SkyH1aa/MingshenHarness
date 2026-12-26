import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, SessionView } from "../../shared/domain";
import { withToolOutcome } from "../../shared/tool-outcome";
import { AgentProfileService } from "../agents/agent-profile-service";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { QuestionBroker } from "../permissions/question-broker";
import { RuntimeService } from "../runtime/runtime-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { PlanClaimService } from "../workbench/plan-claim-service";
import type { FileLockService } from "../workspace/file-lock-service";
import { ChatService } from "./chat-service";
import type { SessionWorkbenchService } from "./session-workbench-service";

type Call = { id: string; name: string; arguments: Record<string, unknown> };
type WireBody = { instructions?: string; input?: Array<Record<string, unknown>> };

function reply(calls: Call[] = [], text = ""): Response {
  const events = [
    ...(text ? [{ type: "response.output_text.delta", delta: text }] : []),
    {
      type: "response.completed",
      response: {
        status: "completed",
        output: calls.map((call) => ({
          type: "function_call",
          call_id: call.id,
          name: call.name,
          arguments: JSON.stringify(call.arguments),
        })),
      },
    },
  ];
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
}

function assertPairs(body: WireBody): void {
  const pending = new Set<string>();
  for (const item of body.input ?? []) {
    if (item.type === "function_call") {
      const id = String(item.call_id);
      expect(pending.has(id)).toBe(false);
      pending.add(id);
    } else if (item.type === "function_call_output") {
      const id = String(item.call_id);
      expect(pending.has(id)).toBe(true);
      pending.delete(id);
    } else if (item.role === "user" || item.role === "assistant" || item.type === "message") {
      expect(pending.size).toBe(0);
    }
  }
  expect(pending.size).toBe(0);
}

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0)) await close();
});

async function fixture() {
  const workspacePath = await mkdtemp(join(tmpdir(), "mingshen-coordination-"));
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  new AgentProfileService(repository);
  repository.saveAgentProfile({
    id: "fixture-main",
    name: "Fixture Main",
    description: "Fixture parent",
    role: "primary",
    instructions: "",
    readOnly: false,
    enabled: true,
    modelId: null,
  });
  repository.saveAgentProfile({
    id: "fixture-worker",
    name: "Fixture Worker",
    description: "Fixture worker",
    role: "subagent",
    instructions: "",
    readOnly: false,
    enabled: true,
    modelId: null,
  });
  const provider = repository.insertProvider({
    name: "Coordination fixture",
    baseUrl: "https://fixture.invalid/v1",
    protocol: "openai_responses",
    authMode: "bearer",
    customHeaderName: null,
  });
  repository.insertModel({
    providerId: provider.id,
    modelId: "fixture",
    displayName: "Fixture",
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
  if (!model) throw new Error("Fixture model missing");
  const session = repository.insertSession({
    title: "Coordination fixture",
    providerId: provider.id,
    modelId: model.id,
    agentProfileId: "fixture-main",
    workspacePath,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "full_access",
    executionMode: "host",
    patchOnly: false,
  });
  const runtime = new RuntimeService(database, repository);
  const planClaims = new PlanClaimService(database, repository);
  const events: ChatStreamEvent[] = [];
  const coordinationActivities: Array<{ title: string; runId: string; status: string }> = [];
  const broker = new ApprovalBroker();
  const questionBroker = new QuestionBroker();
  const execute = vi.fn(async (_name: string, args: Record<string, unknown>) =>
    withToolOutcome({
      output: `CHECK_EXECUTED: ${String(args.command)}`,
      isError: false,
      status: "success",
      effect: "confirmed",
      retryable: false,
      codes: [],
      validation: { status: "validated", source: "builtin" },
      evidence: [],
    }),
  );
  const chat = new ChatService({
    repository,
    runtimeService: runtime,
    planClaims,
    providerService: { getActiveApiKey: () => "fixture" },
    agentProfileService: { syncWorkspace: async () => undefined },
    customCommandService: { prepare: async () => null },
    customToolService: {
      has: async () => false,
      list: async () => [],
      descriptors: async () => [],
    },
    projectConfigService: { load: async () => ({ mcpServers: [] }) },
    toolRegistry: {
      descriptors: () => [],
      execute,
      hasRunningCommands: () => false,
      runCleanupState: () => "clear",
      commandSessions: () => [],
      cancelRun: async () => undefined,
      invalidateCache: () => undefined,
    },
    approvalBroker: broker,
    permissions: new PermissionStore(),
    questionBroker,
    mcpService: {
      list: () => [],
      syncWorkspaceConfig: async () => undefined,
      toolDefinitions: async () => [],
    },
    dockerService: { getImage: () => null },
    emit: (event: ChatStreamEvent) => {
      events.push(event);
      runtime.recordEvent(event);
      if (
        event.type === "activity" &&
        event.activity.toolName === "coordinate_agents" &&
        ["协同计划已建立", "协同角色：completed"].includes(event.activity.title)
      ) {
        coordinationActivities.push({
          title: event.activity.title,
          runId: event.activity.runId,
          status: runtime.getRun(event.activity.runId).status,
        });
      }
      if (event.type === "approval_required")
        broker.decide({ approvalId: event.approval.id, decision: "allow_once" });
      if (event.type === "question_required") {
        questionBroker.cancelSession(event.sessionId);
      }
    },
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    availableTools: ReturnType<typeof vi.fn>;
    buildSystemPrompt: ReturnType<typeof vi.fn>;
    buildRuntimePromptContext: ReturnType<typeof vi.fn>;
    runPostEditChecks: ReturnType<typeof vi.fn>;
    runVerification: ReturnType<typeof vi.fn>;
    runPromises: Map<string, Promise<unknown>>;
    fileLocks: FileLockService;
    workbench: SessionWorkbenchService;
    managedCollaborators: Map<
      string,
      {
        parentSessionId: string;
        parentRunId: string;
        childRunId: string;
        signal: AbortSignal;
        writeScope: string[];
      }
    >;
  };
  const toolNames = [
    "update_todos",
    "begin_plan_step",
    "coordinate_agents",
    "wait_subagents",
    "request_verification",
  ];
  internal.availableTools = vi.fn(async () =>
    toolNames.map((name) => ({
      name,
      description: name,
      parameters: { type: "object", properties: {} },
    })),
  );
  internal.buildSystemPrompt = vi.fn(
    async (owner: SessionView) => `FIXTURE:${owner.id}:${owner.agentProfileId}`,
  );
  internal.buildRuntimePromptContext = vi.fn(async () => "");
  internal.runPostEditChecks = vi.fn(async () => "");
  internal.runVerification = vi.fn(async () => "");
  chat.setModelRetrySettings({ maxRetries: 0 });
  cleanup.push(async () => {
    await chat.shutdown();
    database.close();
    const temp = resolve(await realpath(tmpdir()));
    const target = resolve(await realpath(workspacePath));
    if (!target.toLowerCase().startsWith(`${temp}${sep}`.toLowerCase()))
      throw new Error(`Fixture path escaped the temporary directory: ${target}`);
    await rm(target, { recursive: true, force: true });
  });
  return {
    chat,
    database,
    repository,
    runtime,
    planClaims,
    session,
    internal,
    events,
    execute,
    coordinationActivities,
  };
}

describe("coordination pipeline runtime", () => {
  it.each(["success", "worker failure", "workspace busy", "qa plan changed"] as const)(
    "settles %s through both verification phases with paired messages",
    async (scenario) => {
      const f = await fixture();
      const rounds = new Map<string, number>();
      let failedWorker = "";
      let changedQaStep = false;
      let held: Promise<() => void> | undefined;
      const peerController = new AbortController();
      const requests: WireBody[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: unknown, init: RequestInit) => {
          const body = JSON.parse(String(init.body)) as WireBody;
          requests.push(body);
          assertPairs(body);
          const marker = String(body.instructions).split("\n")[0] ?? "";
          const next = (rounds.get(marker) ?? 0) + 1;
          rounds.set(marker, next);
          if (marker.endsWith(":fixture-main")) {
            if (next === 1)
              return reply([
                {
                  id: "plan",
                  name: "update_todos",
                  arguments: {
                    todos: [
                      { id: "root-step", content: "Coordinate and inspect", status: "pending" },
                    ],
                  },
                },
              ]);
            if (next === 2)
              return reply([
                { id: "claim", name: "begin_plan_step", arguments: { step_id: "root-step" } },
              ]);
            if (next === 3)
              return reply([
                {
                  id: "coordinate",
                  name: "coordinate_agents",
                  arguments: {
                    goal: "Inspect two components",
                    qa_criteria: "Both components checked",
                    tasks: [
                      { label: "A", agent: "fixture-worker", task: "Inspect A" },
                      { label: "B", agent: "fixture-worker", task: "Inspect B" },
                    ],
                  },
                },
              ]);
            const contents = JSON.stringify(body.input);
            if (contents.includes("持久协同状态") && contents.includes("QA："))
              return reply([], "Coordination finished; see the recorded result.");
            if (next > 12)
              throw new Error(
                `Parent did not receive a completed coordination result: ${contents}`,
              );
            return reply([{ id: `wait-${next}`, name: "wait_subagents", arguments: {} }]);
          }
          if (marker.endsWith(":fixture-worker")) {
            if (scenario === "qa plan changed" && !changedQaStep) {
              changedQaStep = true;
              const plan = f.internal.workbench.state(f.session.id).plan;
              const qaStep = plan.steps.find((step) => step.id.startsWith("coordination-qa-"));
              if (!qaStep) throw new Error("QA plan step missing from fixture");
              f.internal.workbench.update({
                sessionId: f.session.id,
                revision: plan.revision,
                steps: plan.steps.map((step) =>
                  step.id === qaStep.id ? { ...step, content: `${step.content} (revised)` } : step,
                ),
              });
            }
            if (scenario === "workspace busy") {
              held ??= (async () => {
                const parentRun = f.runtime
                  .listRuns(f.session.id)
                  .find((run) => run.source === "chat");
                if (!parentRun) throw new Error("Parent run not admitted");
                f.internal.managedCollaborators.set("fixture-peer", {
                  parentSessionId: f.session.id,
                  parentRunId: parentRun.runId,
                  childRunId: "fixture-peer-run",
                  signal: peerController.signal,
                  writeScope: [],
                });
                return await f.internal.fileLocks.acquire(
                  [f.session.workspacePath as string],
                  true,
                  { sessionId: "fixture-peer", runId: "fixture-peer-run", label: "Fixture peer" },
                  peerController.signal,
                  async () => false,
                );
              })();
              await held;
            }
            if (scenario === "worker failure" && (!failedWorker || failedWorker === marker)) {
              failedWorker = marker;
              throw new Error("Synthetic worker failure");
            }
            return next === 1
              ? reply([
                  {
                    id: "worker-check",
                    name: "request_verification",
                    arguments: { commands: ["node worker-check.js"] },
                  },
                ])
              : reply([], "Worker work completed with evidence.");
          }
          if (marker.endsWith(":qa")) {
            return next === 1
              ? reply([
                  {
                    id: "qa-check",
                    name: "request_verification",
                    arguments: { commands: ["node qa-check.js"] },
                  },
                ])
              : reply(
                  [],
                  JSON.stringify({
                    verdict: "passed",
                    summary: "Checked both packages",
                    evidence: ["worker verification"],
                  }),
                );
          }
          throw new Error(`Unknown fixture model request ${marker}`);
        }),
      );
      try {
        const run = await f.chat.send({ sessionId: f.session.id, text: "Coordinate two checks" });
        const completion = f.internal.runPromises.get(run.runId);
        if (!completion) throw new Error("Run completion missing");
        await completion;
        const messages = f.repository.getMessages(f.session.id);
        const outputs = messages
          .flatMap((message) => message.parts)
          .filter((part) => part.type === "tool_result");
        expect(f.events.filter((event) => event.type === "question_required")).toEqual([]);
        expect(
          f.events.filter(
            (event) => event.type === "run_failed" && event.sessionId === f.session.id,
          ),
        ).toEqual([]);
        expect(
          f.events.some(
            (event) => event.type === "run_completed" && event.sessionId === f.session.id,
          ),
        ).toBe(true);
        expect(f.coordinationActivities).toContainEqual({
          title: "协同计划已建立",
          runId: run.runId,
          status: "running",
        });
        if (scenario !== "worker failure")
          expect(f.coordinationActivities).toContainEqual({
            title: "协同角色：completed",
            runId: run.runId,
            status: "running",
          });
        expect(f.runtime.listRuns(f.session.id)).toEqual([
          expect.objectContaining({ runId: run.runId, source: "chat", status: "completed" }),
        ]);
        const combined = outputs.map((part) => part.output).join("\n");
        if (scenario === "success") expect(combined).toMatch(/协同任务 [^：]+：通过 QA/);
        else {
          expect(combined).toMatch(/协同任务 [^：]+：未通过 QA/);
          if (scenario === "qa plan changed") {
            expect(changedQaStep).toBe(true);
            expect(combined).toContain("QA：blocked");
            expect(combined).toMatch(/plan.*changed|changed.*plan/i);
            expect([...rounds.keys()].some((marker) => marker.endsWith(":qa"))).toBe(false);
          } else {
            expect(combined).toContain("Host downgrade");
          }
          if (scenario === "worker failure")
            expect(
              f.events.some(
                (event) => event.type === "run_failed" && event.sessionId !== f.session.id,
              ),
            ).toBe(true);
          if (scenario === "workspace busy") {
            expect(combined).toContain("COORDINATION_WRITER_BUSY");
            expect(combined).toContain("验证：blocked");
          }
        }
        if (scenario === "workspace busy") expect(f.execute).not.toHaveBeenCalled();
        else if (scenario === "qa plan changed")
          expect(f.execute.mock.calls.map((call) => String(call[1].command))).toEqual([
            "node worker-check.js",
          ]);
        else
          expect(f.execute.mock.calls.map((call) => String(call[1].command))).toEqual([
            "node worker-check.js",
            "node qa-check.js",
          ]);
        expect(requests.length).toBeGreaterThan(6);
        expect(f.planClaims.listClaims(f.session.id, true)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ stepId: "root-step", ownerRunId: run.runId }),
            expect.objectContaining({
              stepId: expect.stringContaining("coordination-verification-"),
            }),
          ]),
        );
      } finally {
        if (held) (await held)();
        peerController.abort();
        f.internal.managedCollaborators.delete("fixture-peer");
      }
    },
    20_000,
  );
});
