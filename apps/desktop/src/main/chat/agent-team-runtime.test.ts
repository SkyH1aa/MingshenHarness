import { execFileSync } from "node:child_process";
import { createHash, randomUUID as testUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as testServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApprovalRequest, ChatStreamEvent, SessionView } from "../../shared/domain";
import type { ConnectionAction } from "../../shared/team-bots/bot-connections";
import type { PairingAction } from "../../shared/team-bots/bot-pairing";
import { BOT_TEMPLATES } from "../../shared/team-bots/bot-templates";
import type { BotCommand, BotItem, BotTriggerInput } from "../../shared/team-bots/bot-work";
import { newTeamBot } from "../../shared/team-bots/team-bot";
import { AgentTeamService } from "../agents/agent-team-service";
import type { BotNetwork } from "../agents/team-bot-network";
import { BotProvider } from "../agents/team-bot-provider";
import { TeamBotService } from "../agents/team-bot-service";
import {
  CompletionDecisionService,
  SqliteCompletionDecisionStore,
} from "../completion/completion-decision-service";
import { GoalService } from "../goals/goal-service";
import { ManualEvidenceService } from "../goals/manual-evidence-service";
import { SqliteGoalStore } from "../goals/sqlite-goal-store";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { QuestionBroker } from "../permissions/question-broker";
import { RuntimeService } from "../runtime/runtime-service";
import { ProductionRunSettlementEffectObserver } from "../settlement/production-run-settlement-effect-observer";
import type { SettledRunCompletion } from "../settlement/run-settlement-completion";
import { completeRunSettlementBeforeQueue } from "../settlement/run-settlement-completion";
import { RunSettlementService } from "../settlement/run-settlement-service";
import { SqliteRunSettlementStore } from "../settlement/sqlite-run-settlement-store";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import {
  type SqliteVerificationJobContext,
  SqliteVerificationRecordStore,
} from "../verification/sqlite-verification-store";
import { VerificationRecordService } from "../verification/verification-records";
import { SqliteExecutionEvidenceStore } from "../workbench/sqlite-execution-evidence-store";
import { WorktreeService } from "../workspace/worktree-service";
import { ChatService } from "./chat-service";
import { QueuedPromptService } from "./queued-prompt-service";
import { RuntimeEventDelivery } from "./runtime-event-delivery";

type WireBody = { model?: string; instructions?: string; input?: Array<Record<string, unknown>> };
const cleanups: Array<() => Promise<void>> = [];

function reply(text: string): Response {
  return new Response(
    [
      { type: "response.output_text.delta", delta: text },
      { type: "response.completed", response: { status: "completed", output: [] } },
    ]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join(""),
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function wire(init: RequestInit | undefined): WireBody {
  return JSON.parse(String(init?.body)) as WireBody;
}

function wireText(body: WireBody): string {
  return JSON.stringify(body);
}

function isTeamMemberWire(body: WireBody): boolean {
  return wireText(body).includes("User-configured Agent Team member rules");
}

function teamMemberBody(bodies: WireBody[], rule: string): WireBody | undefined {
  return bodies.find((body) => {
    const text = wireText(body);
    return isTeamMemberWire(body) && text.includes(rule);
  });
}

function insertFixtureModel(repository: Repository, providerId: string, modelId: string) {
  repository.insertModel({
    providerId,
    modelId,
    displayName: modelId,
    contextWindow: 128_000,
    maxOutputTokens: 2_048,
    inputModalities: ["text"],
    outputModalities: ["text"],
    toolCalls: true,
    parallelToolCalls: true,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  });
  const model = repository
    .getProvider(providerId)
    ?.models.find((entry) => entry.modelId === modelId);
  if (!model) throw new Error(`Missing fixture model ${modelId}.`);
  return model;
}

function assertToolPairs(body: WireBody) {
  const pending = new Set<string>();
  for (const item of body.input ?? []) {
    if (item.type === "function_call") {
      expect(pending.has(String(item.call_id))).toBe(false);
      pending.add(String(item.call_id));
    } else if (item.type === "function_call_output") {
      expect(pending.delete(String(item.call_id))).toBe(true);
    } else if (item.role === "assistant" || item.role === "user") {
      expect(pending.size).toBe(0);
    }
  }
  expect(pending.size).toBe(0);
}

function fixture(
  options: {
    syncWorkspace?: () => Promise<void>;
    limit?: number;
    batchActivities?: boolean;
    worktreeService?: WorktreeService;
    workspacePath?: string;
    databasePath?: string;
  } = {},
) {
  const database = openDatabase(options.databasePath ?? ":memory:");
  const repository = new Repository(database);
  const provider = repository.insertProvider({
    name: "Team fixture",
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
    parallelToolCalls: true,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  });
  const model = repository.getProvider(provider.id)?.models[0];
  if (!model) throw new Error("Missing fixture model.");
  for (const [id, role, readOnly] of [
    ["fixture-lead", "primary", false],
    ["fixture-worker", "subagent", false],
    ["fixture-reviewer", "primary", true],
  ] as const)
    repository.saveAgentProfile({
      id,
      name: id,
      description: "Fixture",
      role,
      instructions: "",
      modelId: null,
      enabled: true,
      readOnly,
    });
  const session = repository.insertSession({
    title: "Team fixture",
    agentMode: "code",
    providerId: provider.id,
    modelId: model.id,
    agentProfileId: "fixture-lead",
    workspacePath: options.workspacePath ?? null,
    systemPrompt: "PARENT_SCOPE",
    reasoningLevel: null,
    permissionMode: "request_approval",
    executionMode: "host",
    patchOnly: true,
  });
  repository.setSetting("subagents.maxConcurrent", options.limit ?? 2);
  const teams = new AgentTeamService(repository);
  const team = teams.save({
    name: "Fixture team",
    description: "Test a real team run",
    rules: "TEAM_RULE_INITIAL",
    members: [
      { agentProfileId: "fixture-worker", role: "Implementation", rules: "MEMBER_IMPLEMENTATION" },
      { agentProfileId: "fixture-reviewer", role: "Review", rules: "MEMBER_REVIEW" },
    ],
  });
  teams.setSessionSelection({ sessionId: session.id, teamId: team.id, enabled: true });
  const runtime = new RuntimeService(database, repository);
  const toolRegistry = {
    descriptors: () => [],
    hasRunningCommands: () => false,
    runCleanupState: (_runId: string) => "clear" as const,
    commandSessions: () => [],
    cancelRun: async () => undefined,
    invalidateCache: () => undefined,
  };
  const runSettlements = new RunSettlementService(
    new SqliteRunSettlementStore(database),
    () => new Date(),
    new ProductionRunSettlementEffectObserver(database, {
      runCleanupState: (runId) => toolRegistry.runCleanupState(runId),
    }),
  );
  const goalService = new GoalService(new SqliteGoalStore(database));
  const manualEvidenceService = new ManualEvidenceService(database);
  const completionDecisionService = new CompletionDecisionService(
    new SqliteCompletionDecisionStore(database),
  );
  const executionEvidenceStore = new SqliteExecutionEvidenceStore(database);
  const verificationRecordService = new VerificationRecordService(
    new SqliteVerificationRecordStore(
      database,
      (job): SqliteVerificationJobContext => ({
        goalId: job.goalId,
        planStepId: job.planStepId,
        goalRevision: job.goalRevision,
        acceptanceContractSha256: job.acceptanceContractSha256,
        attempt: job.attempt,
      }),
    ),
  );
  const events: ChatStreamEvent[] = [];
  const persistEvent = (event: ChatStreamEvent) => {
    events.push(event);
    runtime.recordEvent(event);
  };
  const eventDelivery = options.batchActivities
    ? new RuntimeEventDelivery({
        persist: persistEvent,
        emit: () => undefined,
        schedule: () => 1,
        cancel: () => undefined,
      })
    : null;
  const approvalBroker = new ApprovalBroker();
  const chat = new ChatService({
    repository,
    runtimeService: runtime,
    runSettlementService: runSettlements,
    onRunSettled: (settled: SettledRunCompletion) =>
      completeRunSettlementBeforeQueue(settled, {
        settlements: runSettlements,
        advanceQueue: () => undefined,
      }),
    goalService,
    manualEvidenceService,
    completionDecisionService,
    executionEvidenceStore,
    verificationRecordService,
    agentTeamService: teams,
    worktreeService: options.worktreeService,
    providerService: { getActiveApiKey: () => "fixture" },
    agentProfileService: { syncWorkspace: options.syncWorkspace ?? (async () => undefined) },
    customCommandService: { prepare: async () => null },
    customToolService: {
      has: async () => false,
      list: async () => [],
      descriptors: async () => [],
    },
    projectConfigService: { load: async () => ({ mcpServers: [] }) },
    toolRegistry,
    approvalBroker,
    permissions: new PermissionStore(),
    questionBroker: new QuestionBroker(),
    mcpService: {
      list: () => [],
      syncWorkspaceConfig: async () => undefined,
      toolDefinitions: async () => [],
    },
    dockerService: { getImage: () => null },
    emit: (event: ChatStreamEvent) => {
      if (!eventDelivery) return persistEvent(event);
      if (event.type === "activity") eventDelivery.enqueue(event);
      else eventDelivery.enqueueBarrier(event);
    },
    flushRuntimeEvents: () => eventDelivery?.flush(),
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    availableTools: ReturnType<typeof vi.fn>;
    buildSystemPrompt: ReturnType<typeof vi.fn>;
    buildRuntimePromptContext: ReturnType<typeof vi.fn>;
    runPostEditChecks: ReturnType<typeof vi.fn>;
    runPromises: Map<string, Promise<unknown>>;
    activeSubagents: number;
    subagentWaiters: Array<unknown>;
    managedCollaborators: Map<string, unknown>;
  };
  const realTools = (internal.availableTools as (...args: unknown[]) => Promise<unknown>).bind(
    chat,
  );
  const realRuntimeContext = (
    internal.buildRuntimePromptContext as (...args: unknown[]) => Promise<unknown>
  ).bind(chat);
  internal.availableTools = vi.fn(async (owner: SessionView) =>
    (owner.parentSessionId
      ? []
      : ["spawn_subagent", "wait_subagents", "subagents_status", "send_subagent_message"]
    ).map((name) => ({
      name,
      description: name,
      parameters: { type: "object", properties: {} },
    })),
  );
  internal.buildSystemPrompt = vi.fn(
    async (owner: SessionView) =>
      `FIXTURE:${owner.id}:${owner.agentProfileId}\n${owner.systemPrompt}`,
  );
  internal.buildRuntimePromptContext = vi.fn(async () => "");
  internal.runPostEditChecks = vi.fn(async () => "");
  chat.setModelRetrySettings({ maxRetries: 0 });
  let closed = false;
  const close = async () => {
    if (closed) return;
    await chat.shutdown();
    database.close();
    closed = true;
  };
  cleanups.push(close);
  return {
    close,
    chat,
    realTools,
    realRuntimeContext,
    database,
    teams,
    team,
    repository,
    runtime,
    executionEvidenceStore,
    completionDecisionService,
    events,
    goalService,
    internal,
    manualEvidenceService,
    session,
    approvalBroker,
  };
}

afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function botFixture(options?: Parameters<typeof fixture>[0]) {
  const f = fixture(options);
  const restart = () => new TeamBotService(f.repository, f.teams.bots, f.runtime, f.chat, () => {});
  const service = restart();
  const command = (action: BotCommand) => service.command(f.session.id, action);
  const create = async (name = "Ada") => {
    const { bot } = await command({
      kind: "save",
      input: {
        draft: {
          ...newTeamBot("fixture-reviewer"),
          name,
          soul: "Owner scope",
          memory: "MY_PRIVATE_MEMORY",
        },
      },
    });
    if (!bot) throw new Error("Expected a saved bot");
    return bot;
  };
  const settle = async (item: BotItem | undefined) => {
    if (!item?.runId) throw new Error("Expected a dispatched item");
    await f.internal.runPromises.get(item.runId);
    const refreshed = await restart().command(f.session.id, { kind: "open", id: item.id });
    if (!refreshed.item) throw new Error("Missing item");
    return refreshed.item;
  };
  return { ...f, service, restart, command, create, settle };
}

async function localBotApi() {
  const originalFetch = globalThis.fetch;
  const settings = new Map<string, string>();
  const requests: {
    path: string;
    body: string;
    auth: string | undefined;
    method: string | undefined;
  }[] = [];
  const api = {
    handle: (_path: string, _body: string): unknown => ({}),
    allowed: true,
    status: 200,
  };
  const server = testServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const path = req.url ?? "/";
    requests.push({ path, body, auth: req.headers.authorization, method: req.method });
    const out = api.handle(path, body);
    res.writeHead(api.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(out));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  cleanups.push(async () => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server");
  const net: BotNetwork = {
    store: {
      store(plaintext) {
        const secretRef = testUUID();
        settings.set(secretRef, plaintext);
        return { secretRef, maskedHint: "" };
      },
      read(ref) {
        const value = settings.get(ref);
        if (!value) throw new Error("Missing test credential");
        return value;
      },
      remove(ref) {
        settings.delete(ref);
      },
    },
    authorize() {
      if (!api.allowed) throw new Error("POLICY_DENIED");
    },
    fetch(url, init) {
      const target = new URL(String(url));
      if (target.protocol !== "https:" || init?.redirect !== "error" || init.credentials !== "omit")
        throw new Error("Unexpected request");
      return originalFetch(
        "http://127.0.0.1:" + address.port + "/" + target.host + target.pathname + target.search,
        init,
      );
    },
  };
  const f = botFixture();
  const bot = await f.create();
  const start = () => {
    const service = new TeamBotService(
      f.repository,
      f.teams.bots,
      f.runtime,
      f.chat,
      () => {},
      net,
    );
    cleanups.unshift(() => service.dispose());
    return service;
  };
  const service = start();
  const call = async (action: ConnectionAction, host = service) => {
    const result = await host.command(f.session.id, { kind: "connection", action });
    if (!result.connection) throw new Error("Missing API result");
    return result.connection;
  };
  return { f, api, requests, net, settings, botId: bot.id, bot, call, start, service };
}

describe("Direct bot connectors", () => {
  it("completes a real loopback PKCE callback, credential rotation, cancellation and remote revocation without exposing tokens", async () => {
    const { api, requests, botId, call, settings, f } = await localBotApi();
    api.handle = (path, body) =>
      path.endsWith("/token")
        ? {
            access_token: body.includes("refresh_token") ? "fresh-access" : "temporary-access",
            refresh_token: "offline-secret",
            expires_in: body.includes("refresh_token") ? 3600 : 1,
            scope: "https://www.googleapis.com/auth/gmail.readonly",
          }
        : path.endsWith("/profile")
          ? { emailAddress: "user@example.test" }
          : {};
    const start = {
      op: "oauth",
      botId,
      provider: "google",
      clientId: "desktop-test",
      clientSecret: "client-secret",
    } as const;
    const pending = await call(start);
    expect(pending.oauthPending).toBe(true);
    const target = new URL(pending.authorizationUrl ?? "");
    expect(target.origin).toBe("https://accounts.google.com");
    const callback = new URL(target.searchParams.get("redirect_uri") ?? "");
    expect(callback.hostname).toBe("127.0.0.1");
    callback.searchParams.set("state", "invalid");
    callback.searchParams.set("code", "test-code");
    expect((await fetch(callback)).status).toBe(403);
    expect(requests).toHaveLength(0);
    callback.searchParams.set("state", target.searchParams.get("state") ?? "");
    expect((await fetch(callback)).status).toBe(200);
    const exchange = new URLSearchParams(requests[0]?.body);
    expect(exchange.get("code")).toBe("test-code");
    expect(
      createHash("sha256")
        .update(exchange.get("code_verifier") ?? "")
        .digest("base64url"),
    ).toBe(target.searchParams.get("code_challenge"));
    const linked = await call({ op: "list", botId });
    expect(linked.oauthPending).toBe(false);
    const row = linked.connections[0];
    if (!row) throw new Error("No account");
    expect(row.workspace).toBe("user@example.test");
    expect(
      JSON.stringify([linked, f.repository.getSetting("agentTeams.botConnections")]),
    ).not.toMatch(/temporary-access|test-code|client-secret|offline-secret/);
    const checked = await call({ op: "check", botId, id: row.id, revision: row.revision });
    expect(settings.size).toBe(1);
    expect(requests.at(-1)?.auth).toBe("Bearer fresh-access");
    await call({
      op: "disconnect",
      botId,
      id: row.id,
      revision: checked.connections[0]?.revision ?? 0,
    });
    expect(requests.at(-1)?.path).toBe("/oauth2.googleapis.com/revoke");
    expect(settings.size).toBe(0);
    const second = await call(start);
    expect(second.oauthPending).toBe(true);
    expect((await call({ op: "cancelOAuth", botId })).oauthPending).toBe(false);
  });
  it("consumes only admitted Telegram messages, persists replies over restart, blocks duplicate delivery and re-checks trigger revisions", async () => {
    const { api, botId, call, requests, start, service, f, settings } = await localBotApi();
    const messages = [
      { from: 700, chat: 42, text: "hello" },
      { from: 701, chat: 42, text: "forbidden" },
      { from: 700, chat: 43, text: "foreign" },
    ];
    api.handle = (path) => ({
      ok: true,
      result: path.endsWith("/getMe")
        ? { is_bot: true, id: 900, username: "review_bot" }
        : path.endsWith("/getUpdates")
          ? messages.map(({ from, chat, text }, n) => ({
              update_id: n + 1,
              message: {
                message_id: 100 + n,
                date: Math.floor(Date.now() / 1000),
                text,
                from: { id: from },
                chat: { type: "private", id: chat },
              },
            }))
          : {},
    });
    const bodies: WireBody[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        bodies.push(wire(init));
        return reply("Approved response");
      }),
    );
    const rule = service.automations.save(f.session, {
      botId,
      name: "Telegram",
      source: "telegram",
      workspace: "900",
      enabled: true,
      owner: "700",
      event: "message",
      schedule: "",
      timezone: "",
      members: [],
      prompt: "Summarize",
    });
    const linked = await call({ op: "link", provider: "telegram", token: "900:sample", botId });
    const row = linked.connections[0];
    if (!row) throw new Error("Missing account");
    const ref = { botId, id: row.id };
    const bound = await call({
      op: "bind",
      ...ref,
      revision: row.revision,
      target: "42",
      triggerId: rule.id,
      autoReply: true,
    });
    const poll = { op: "poll", ...ref, revision: bound.connections[0]?.revision ?? 0 } as const;
    expect((await call(poll)).connections[0]?.pending).toBe(1);
    const item = service.runs.items.list(f.session)[0];
    if (!item) throw new Error("Missing thread");
    await f.settle(service.runs.items.read(f.session, item.id));
    expect(bodies).toHaveLength(1);
    expect(wireText(bodies[0] ?? {})).not.toMatch(/MY_PRIVATE_MEMORY|forbidden|foreign|900:sample/);
    await service.dispose();
    const recovered = start();
    expect((await call(poll, recovered)).connections[0]?.pending).toBe(0);
    await call(poll, recovered);
    const sent = requests.filter((req) => req.path.endsWith("/sendMessage"));
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]?.body ?? "{}")).toEqual({
      chat_id: "42",
      text: "Approved response",
      reply_parameters: { message_id: 100 },
    });
    expect(JSON.parse(requests.at(-1)?.body ?? "{}").offset).toBe(4);
    expect(bodies).toHaveLength(1);
    recovered.automations.save(f.session, { ...rule, owner: "800" }, rule.id, rule.revision);
    const before = requests.length;
    await expect(call(poll, recovered)).rejects.toThrow("CHANGED");
    expect(requests).toHaveLength(before);
    const paused = (await call({ op: "list", botId }, recovered)).connections[0];
    expect(paused?.state).toBe("paused");
    await call({ op: "disconnect", ...ref, revision: paused?.revision ?? 0 }, recovered);
    expect(settings.size).toBe(0);
  });
});
describe("Direct trigger event identity", () => {
  it("rejects review requests on the GitHub comments endpoint and revalidates legacy links before polling or resuming", async () => {
    const { api, call, botId, requests, service, f } = await localBotApi();
    api.handle = (path) =>
      path.endsWith("/user")
        ? { id: 32, login: "helper" }
        : [{ id: 401, user: { id: 90, type: "User" }, body: "@helper give a summary" }];
    const row = (await call({ op: "link", provider: "github", token: "mock-token", botId }))
      .connections[0];
    if (!row) throw new Error("Missing GitHub account");
    const rule = service.automations.save(f.session, {
      botId,
      name: "Review",
      source: "github",
      workspace: "32",
      enabled: true,
      owner: "90",
      event: "review_requested",
      schedule: "",
      timezone: "",
      members: [],
      prompt: "Summarize",
    });
    const ref = { id: row.id, botId };
    const bind = { op: "bind", ...ref, target: "test/repo#1", autoReply: false } as const;
    await expect(call({ ...bind, revision: row.revision, triggerId: rule.id })).rejects.toThrow(
      "CHANGED",
    );
    const current = async () => (await call({ op: "list", botId })).connections[0];
    const valid = service.automations.save(f.session, {
      ...rule,
      name: "Issue",
      event: "issue_comment",
    });
    await call({ ...bind, revision: (await current())?.revision ?? 0, triggerId: valid.id });
    const fetch = vi.fn(async () => reply("Summary"));
    vi.stubGlobal("fetch", fetch);
    await call({ op: "poll", ...ref, revision: (await current())?.revision ?? 0 });
    const item = service.runs.items.list(f.session)[0];
    if (!item) throw new Error("Missing comment");
    await f.settle(service.runs.items.read(f.session, item.id));
    expect(fetch).toHaveBeenCalledTimes(1);
    const key = "agentTeams.botConnections";
    const stored = f.repository.getSetting(key) as Array<Record<string, unknown>>;
    f.repository.setSetting(
      key,
      stored.map((link) => ({ ...link, triggerId: rule.id, triggerRevision: rule.revision })),
    );
    const before = requests.length;
    await expect(
      call({ op: "poll", ...ref, revision: (await current())?.revision ?? 0 }),
    ).rejects.toThrow("CHANGED");
    expect(requests).toHaveLength(before);
    await expect(
      call({ op: "resume", ...ref, revision: (await current())?.revision ?? 0 }),
    ).rejects.toThrow("CHANGED");
    expect((await current())?.state).toBe("paused");
  });
});
describe("Bot provider permissions and transport", () => {
  it("never retries uncertain posts and deletes grants when a bot is removed", async () => {
    const { api, call, botId, requests, service, settings, start, f } = await localBotApi();
    api.handle = () => ({ ok: true, user_id: "U1", team_id: "T1", user: "connect" });
    const row = (await call({ op: "link", botId, provider: "slack", token: "local-api-test" }))
      .connections[0];
    if (!row) throw new Error("No account");
    const send = {
      op: "post",
      id: row.id,
      revision: 1,
      botId,
      requestId: testUUID(),
      text: "one",
      target: "C01",
    } as const;
    api.status = 503;
    await expect(call(send)).rejects.toThrow("HTTP_503");
    await service.dispose();
    const next = start();
    const view = await call({ op: "list", botId }, next);
    expect(view.connections[0]).toMatchObject({ uncertain: true, state: "paused" });
    await expect(call({ ...send, revision: 2 }, next)).rejects.toThrow("CONFIRM_PREVIOUS");
    expect(requests).toHaveLength(2);
    api.allowed = false;
    await next.command(f.session.id, { kind: "delete", id: botId, revision: 1 });
    expect(settings.size).toBe(0);
    expect(requests).toHaveLength(2);
  });
  it("enforces network policy, refuses a pre-existing webhook and leaves all remote settings intact", async () => {
    const { api, call, botId, requests, service, f } = await localBotApi();
    api.allowed = false;
    const link = { op: "link", botId, provider: "telegram", token: "900:local" } as const;
    await expect(call(link)).rejects.toThrow("CONNECTION_DENIED");
    expect(requests).toHaveLength(0);
    api.allowed = true;
    api.handle = (path) => ({
      ok: true,
      result: path.endsWith("/getMe")
        ? { is_bot: true, id: 900, username: "local" }
        : { url: "https://example.test/hook" },
    });
    const row = (await call(link)).connections[0];
    if (!row) throw new Error("No account");
    const rule = service.automations.save(f.session, {
      botId,
      name: "Telegram",
      source: "telegram",
      workspace: "900",
      enabled: true,
      owner: "700",
      event: "message",
      schedule: "",
      timezone: "",
      members: [],
      prompt: "Summarize",
    });
    await expect(
      call({
        op: "bind",
        id: row.id,
        revision: row.revision,
        botId,
        target: "42",
        triggerId: rule.id,
        autoReply: false,
      }),
    ).rejects.toThrow("WEBHOOK_ACTIVE");
    expect(requests.every((r) => /getMe|getWebhookInfo/.test(r.path))).toBe(true);
  });
  it("encodes fixed provider endpoints, authorization headers, replies and read-only Google events over loopback HTTP", async () => {
    const { api, net, requests } = await localBotApi();
    api.handle = (path, body) => {
      if (path.includes("tenant_access_token"))
        return { code: 0, tenant_access_token: "tenant-test" };
      if (path.includes("/bot/v3/info"))
        return { code: 0, bot: { open_id: "ou_test", app_name: "helper" } };
      if (path.includes("/graphql"))
        return {
          data: body.includes("commentCreate")
            ? { commentCreate: { success: true } }
            : { viewer: { name: "triage", id: "line", organization: { id: "org" } } },
        };
      if (path.includes("/calendar/"))
        return {
          summary: "team",
          accessRole: "owner",
          items: [{ id: "event", summary: "start", start: { dateTime: new Date().toISOString() } }],
        };
      if (path.includes("/gmail/"))
        return path.includes("/messages/")
          ? {
              id: "new",
              threadId: "th",
              internalDate: String(Date.now()),
              payload: { headers: [{ name: "Subject", value: "New item" }] },
            }
          : { emailAddress: "owner@example.test", messages: [{ id: "new" }] };
      return {
        ok: true,
        id: 123,
        username: "desk",
        login: "desk",
        bot: true,
        user: "desk",
        team_id: "T1",
        user_id: "U1",
      };
    };
    for (const [provider, target, path] of [
      ["slack", "C01", "/slack.com/api/chat.postMessage"],
      ["discord", "123456", "/discord.com/api/v10/channels/123456/messages"],
      ["github", "acme/tools#24", "/api.github.com/repos/acme/tools/issues/24/comments"],
      ["linear", testUUID(), "/api.linear.app/graphql"],
      ["lark", "oc_123", "/open.larksuite.com/open-apis/im/v1/messages?receive_id_type=chat_id"],
      ["feishu", "oc_123", "/open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id"],
    ] as const) {
      const client = new BotProvider(
        net,
        provider,
        { token: "api-test", appId: "app" },
        new AbortController().signal,
      );
      expect((await client.identify()).user).toBeTruthy();
      await client.post(target, "回环", testUUID());
      expect(requests.at(-1)?.path).toBe(path);
      expect(requests.at(-1)?.body).toContain("回环");
      expect(requests.at(-1)?.auth).toBe(
        provider === "linear"
          ? "api-test"
          : provider === "discord"
            ? "Bot api-test"
            : provider === "lark" || provider === "feishu"
              ? "Bearer tenant-test"
              : "Bearer api-test",
      );
      await expect(client.post("../elsewhere", "test", testUUID())).rejects.toThrow(
        "DESTINATION_INVALID",
      );
    }
    for (const provider of ["google", "calendar"] as const) {
      const client = new BotProvider(
        net,
        provider,
        { token: "dummy" },
        new AbortController().signal,
      );
      const target = provider === "google" ? "INBOX" : "primary";
      const result = await client.poll(target, await client.identify(), Date.now() - 10000, 0);
      expect(result.events).toHaveLength(1);
      await expect(client.post(target, "test", testUUID())).rejects.toThrow("READ_ONLY");
    }
  });
});
async function pairedBots(intercept?: (message: Record<string, unknown>) => Response | undefined) {
  const fetchLocal = globalThis.fetch;
  const { f, settings, net, botId: hostId, api } = await localBotApi();
  const second = botFixture();
  const peer = await second.create("Remote user");
  const start = (device = f) => {
    const service = new TeamBotService(
      device.repository,
      device.teams.bots,
      device.runtime,
      device.chat,
      () => {},
      {
        ...net,
        fetch(input, init) {
          const url = new URL(String(input));
          if (
            url.hostname !== "127.0.0.1" ||
            url.protocol !== "http:" ||
            init?.redirect !== "error"
          )
            throw new Error("Test only accepts loopback");
          const response = intercept?.(JSON.parse(String(init.body)));
          return response ? Promise.resolve(response) : fetchLocal(input, init);
        },
      },
    );
    cleanups.unshift(() => service.dispose());
    return service;
  };
  const host = start(),
    client = start(second);
  const call = async (service: TeamBotService, action: PairingAction) => {
    const response = await service.command(service === client ? second.session.id : f.session.id, {
      kind: "pair",
      action,
    });
    if (!response.pairing) throw new Error("No pair view");
    return response.pairing;
  };
  const hostAction = (op: "list" | "invite" | "cancelInvite" | "stop") =>
    call(host, { op, botId: hostId });
  const { port } = await call(host, { op: "start", botId: hostId, port: 0 });
  if (!port) throw new Error("Missing port");
  const invite = await hostAction("invite");
  if (!invite.invitation) throw new Error("Missing invitation");
  const pair = {
    op: "pair",
    botId: peer.id,
    name: "Separated desktop",
    code: invite.invitation.code,
    port,
  } as const;
  const linked = await call(client, pair);
  const row = linked.pairs[0];
  if (!row) throw new Error("No client");
  const ref = { id: row.id, botId: peer.id };
  return {
    start,
    second,
    f,
    api,
    settings,
    host,
    client,
    hostId,
    hostAction,
    port,
    call,
    pair,
    ref,
    fetchLocal,
  };
}

describe("Paired bot hosts", () => {
  it("isolates both databases, rejects competing turns and cancels only the remote caller's own question", async () => {
    const { client, f, second, call, ref } = await pairedBots();
    const entered = deferred<boolean>();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (_url: unknown, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(init.signal?.reason ?? new Error("stopped")),
              { once: true },
            );
            entered.resolve(true);
          }),
      ),
    );
    const ask = { ...ref, op: "ask", text: "Cancel this question", requestId: testUUID() } as const;
    const pending = await call(client, ask);
    await entered.promise;
    expect(pending.turns?.[0]?.status).toBe("working");
    expect(f.service.runs.items.list(f.session)).toHaveLength(1);
    expect(second.service.runs.items.list(second.session)).toHaveLength(0);
    expect(JSON.stringify(second.repository.getSetting("agentTeams.botPairs"))).not.toContain(
      ask.text,
    );
    await expect(call(client, { ...ask, requestId: testUUID() })).rejects.toThrow("403");
    await expect(call(client, { ...ref, op: "cancel", requestId: testUUID() })).rejects.toThrow(
      "403",
    );
    await call(client, { ...ref, op: "cancel", requestId: ask.requestId });
    await Promise.all(f.internal.runPromises.values());
    expect((await call(client, { ...ref, op: "history" })).turns?.[0]).toMatchObject({
      status: "canceled",
      answer: null,
    });
  });
  it("authorizes one device once, answers scoped multi-turn questions across a host restart and revokes access", async () => {
    const { f, host, client, hostId, call, port, pair, ref, settings, hostAction, start } =
      await pairedBots();
    await expect(call(client, pair)).rejects.toThrow("403");
    const shared = (await hostAction("list")).pairs[0];
    if (!shared) throw new Error("Missing peer");
    expect(JSON.stringify([f.repository.getSetting("agentTeams.botPairs"), shared])).not.toContain(
      pair.code,
    );
    for (const value of settings.values())
      expect(JSON.stringify(f.repository.getSetting("agentTeams.botPairs"))).not.toContain(value);
    const bodies: WireBody[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        bodies.push(wire(init));
        return reply("Remote response " + bodies.length);
      }),
    );
    const ask = { ...ref, op: "ask", text: "First question", requestId: testUUID() } as const;
    const first = await call(client, ask);
    expect(first.turns?.[0]?.text).toBe(ask.text);
    await Promise.all(f.internal.runPromises.values());
    const replay = await call(client, ask);
    expect(replay.turns).toHaveLength(1);
    expect(replay.turns?.[0]?.answer).toBe("Remote response 1");
    await expect(call(client, { ...ask, text: "Different" })).rejects.toThrow("403");
    expect(bodies).toHaveLength(1);
    expect(wireText(bodies[0] ?? {})).not.toMatch(/MY_PRIVATE_MEMORY|Owner scope/);
    const read = { ...ref, op: "history" } as const;
    await host.dispose();
    await expect(call(client, read)).rejects.toThrow("BOT_NETWORK");
    const restart = start();
    await call(restart, { op: "start", botId: hostId, port });
    expect((await call(client, read)).turns?.[0]?.answer).toBe("Remote response 1");
    await call(client, { ...ask, requestId: testUUID(), text: "Follow up" });
    await Promise.all(f.internal.runPromises.values());
    expect(bodies).toHaveLength(2);
    expect(wireText(bodies[1] ?? {})).toContain("Remote response 1");
    await call(restart, { op: "revoke", botId: hostId, id: shared.id });
    await expect(call(client, read)).rejects.toThrow("403");
    expect((await call(client, { ...ref, op: "revoke" })).notice).toBe("BOT_PAIR_REVOKE_AT_HOST");
    expect(settings.size).toBe(0);
  });
  it("rejects browser origins and unknown methods, invalidates canceled codes, respects managed policy and removes grants on edits", async () => {
    const { host, hostId, hostAction, call, api, client, pair, port, ref, f, fetchLocal } =
      await pairedBots();
    const url = "http://127.0.0.1:" + port + "/mingshen/bots/v1/pair";
    const next = await hostAction("invite");
    const code = next.invitation?.code;
    const payload = { op: "pair", name: "other", code };
    const denied = await fetchLocal(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://example.test" },
      body: JSON.stringify(payload),
    });
    expect(denied.status).toBe(403);
    expect((await fetchLocal(url)).status).toBe(403);
    expect((await fetchLocal(url + "/settings")).status).toBe(403);
    await hostAction("cancelInvite");
    await expect(call(client, { ...pair, code: code ?? "" })).rejects.toThrow("403");
    api.allowed = false;
    await expect(call(client, { ...ref, op: "history" })).rejects.toThrow("POLICY_DENIED");
    api.allowed = true;
    const bot = f.teams.bots.get(f.session, hostId);
    await host.command(f.session.id, {
      kind: "save",
      input: { id: bot.id, expectedRevision: bot.revision, draft: { ...bot, paused: true } },
    });
    expect(await hostAction("list")).toMatchObject({ port: null, pairs: [] });
    await expect(call(host, { op: "start", botId: hostId, port: 0 })).rejects.toThrow("DENIED");
  });
  it("supports peer-side revocation and rejects writable host profiles", async () => {
    const { f, host, hostAction, ref, client, call, settings } = await pairedBots();
    expect((await call(client, { ...ref, op: "revoke" })).notice).toBeUndefined();
    expect(settings.size).toBe(0);
    expect((await hostAction("list")).pairs).toEqual([]);
    const writable = f.teams.bots.save(f.session, {
      draft: { ...newTeamBot("fixture-worker"), name: "Writable" },
    });
    await expect(call(host, { op: "start", port: 0, botId: writable.id })).rejects.toThrow(
      "DENIED",
    );
  });
});
describe("Paired members in bot groups", () => {
  it("sends only a permission check if a saved pairing cannot confirm access", async () => {
    const requests: Record<string, unknown>[] = [];
    const { client, ref, call } = await pairedBots((message) => {
      if (message.op === "pair") return undefined;
      requests.push(message);
      if (requests.length === 1) throw new Error("Connection interrupted");
      return Response.json({ authorized: "true" });
    });
    for (const text of ["No response", "Invalid approval"]) {
      await expect(
        call(client, { ...ref, op: "ask", text, requestId: testUUID() }),
      ).rejects.toThrow("BOT_PAIR_DENIED");
    }
    expect(requests).toEqual([{ op: "check" }, { op: "check" }]);
  });
  it("withholds message bodies after host revocation and membership changes during authorization", async () => {
    let removeMember: (() => void) | undefined;
    let sent = 0;
    const { client, second, ref, hostAction, host, hostId, call } = await pairedBots(({ op }) => {
      if (op === "ask") sent++;
      if (op === "check") removeMember?.();
      return undefined;
    });
    const groups = client.groups;
    const source = second.session;
    const create = {
      op: "save" as const,
      botIds: [ref.botId],
      peerIds: [ref.id],
      name: "Scoped team",
      replyTo: "mentions",
    };
    const { group, threadId } = groups.command(source, create);
    if (!group || !threadId) throw new Error("Missing room");
    const post = {
      op: "post" as const,
      id: group.id,
      threadId,
      revision: group.revision,
      approvedPeers: [ref.id],
      messageId: testUUID(),
      text: "@Ada approved before membership changed",
    };
    removeMember = () => {
      groups.command(source, { ...create, id: group.id, revision: group.revision, peerIds: [] });
      removeMember = undefined;
    };
    groups.command(source, post);
    const read = () => groups.command(source, { op: "read", id: group.id, threadId });
    await vi.waitFor(() => expect(read().posts?.[0]?.replies[0]?.status).toBe("revoked"));
    await vi.waitFor(async () => {
      expect((await call(client, { ...ref, op: "history" })).turns).toEqual([]);
    });
    expect(sent).toBe(0);
    const restored = groups.command(source, { ...create, id: group.id, revision: 2 });
    const link = (await hostAction("list")).pairs[0];
    if (!link || !restored.group) throw new Error("Missing active grant");
    await call(host, { op: "revoke", botId: hostId, id: link.id });
    groups.command(source, { ...post, revision: restored.group.revision, messageId: testUUID() });
    await vi.waitFor(() => expect(read().posts?.[1]?.replies[0]?.status).toBe("failed"), {
      timeout: 6000,
    });
    await expect(
      call(client, { ...ref, op: "ask", text: "Revoked direct question", requestId: testUUID() }),
    ).rejects.toThrow("403");
    expect(sent).toBe(0);
  });
  it("requires local membership, unique names and recipient confirmation and keeps group and private replies separate", async () => {
    const { second, client, call, ref, f } = await pairedBots();
    const group = client.groups;
    const save = {
      op: "save",
      botIds: [ref.botId],
      peerIds: [ref.id],
      name: "Across hosts",
      replyTo: "mentions",
    } as const;
    const command = (action: import("../../shared/team-bots/bot-groups").GroupAction) =>
      group.command(second.session, action);
    expect(() => command({ ...save, botIds: [], peerIds: [ref.id] })).toThrow();
    const same = await second.create("Ada");
    expect(() => command({ ...save, botIds: [same.id], peerIds: [ref.id] })).toThrow("DUPLICATE");
    const created = command({
      ...save,
      botIds: [ref.botId],
      peerIds: [ref.id],
      allowHandoffs: true,
    });
    if (!created.group || !created.threadId) throw new Error("No room");
    expect(created.group.allowHandoffs).toBe(false);
    const address = { id: created.group.id, threadId: created.threadId };
    const privateAsk = {
      op: "ask",
      ...ref,
      requestId: testUUID(),
      text: "Private unrelated data",
    } as const;
    const bodies: WireBody[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        bodies.push(wire(init));
        return reply(bodies.length === 1 ? "Private answer" : "Shared answer");
      }),
    );
    await call(client, privateAsk);
    await Promise.all(f.internal.runPromises.values());
    await call(client, { ...ref, op: "history" });
    const post = {
      ...address,
      revision: 1,
      op: "post",
      messageId: testUUID(),
      text: "@Ada send a room answer",
    } as const;
    expect(() => command(post)).toThrow("CONFIRM_REQUIRED");
    command({ ...post, approvedPeers: [ref.id] });
    command({ ...post, approvedPeers: [ref.id] });
    await vi.waitFor(
      () => {
        const state = command({ ...address, op: "read" });
        expect(state.posts?.[0]?.replies).toMatchObject([
          { remote: true, status: "done", answer: "Shared answer" },
        ]);
      },
      { timeout: 8000, interval: 150 },
    );
    expect(bodies).toHaveLength(2);
    expect(wireText(bodies[1] ?? {})).not.toMatch(
      /Private answer|Private unrelated data|MY_PRIVATE_MEMORY/,
    );
    expect((await call(client, { ...ref, op: "history" })).turns).toHaveLength(1);
    expect(() => command({ ...post, to: ref.botId, approvedPeers: [ref.id] })).toThrow(
      "MESSAGE_CONFLICT",
    );
    expect(() => command({ ...post, queue: true, approvedPeers: [ref.id] })).toThrow(
      "MESSAGE_CONFLICT",
    );
    expect(
      command({ ...post, text: "No mention", messageId: testUUID() }).posts?.at(-1)?.replies,
    ).toEqual([]);
  });
});
function textBotPackage(
  change: "badHash" | "link" | "extra" | "badDigest" | "wrongSkill" | "none" = "none",
) {
  const sha = (input: string) => createHash("sha256").update(input).digest("hex");
  const packed = (path: string, content: string, type = "0") => {
    const bytes = Buffer.from(content),
      header = Buffer.alloc(512);
    header.write(path, 0);
    header.write("0000644", 100);
    header.write(bytes.length.toString(8).padStart(11, "0"), 124);
    header.fill(32, 148, 156);
    header.write(type, 156);
    header.write("ustar", 257);
    header.write("00", 263);
    header.write(
      header
        .reduce((a, b) => a + b, 0)
        .toString(8)
        .padStart(6, "0") + "\0 ",
      148,
    );
    return Buffer.concat([header, bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512)]);
  };
  const bot = {
    schemaVersion: 1,
    name: "Companion",
    purpose: "Review",
    agentHint: "claude",
    memory: [{ topic: "project" }],
    skills: [{ name: "review" }],
    tools: [{ name: "untrusted" }],
    connectors: [{ kind: "slack" }],
    schedules: [{ name: "Weekdays", rrule: "0 9 * * 1-5", prompt: "检查", timezone: "UTC" }],
    eventSuggestions: [{ source: "slack", event: "mention", prompt: "Triage", name: "Inbox" }],
  };
  const entries = [
    { path: "SOUL.md", role: "soul", content: "Review\r\ncarefully" },
    { path: "dev.orca.bot-sharing/bot.json", role: "manifest", content: JSON.stringify(bot) },
    {
      path: "memory/project.md",
      role: "memory",
      content: "- Project notes\nBearer fixture-key-placeholder",
    },
    {
      path: "skills/review/SKILL.md",
      role: "skill:review",
      content:
        "---\nname: " + (change === "wrongSkill" ? "other" : "review") + "\n---\nCheck evidence",
    },
  ];
  const files = entries.map(({ path, content, role }) => ({
    path,
    role,
    size: Buffer.byteLength(content),
    executable: false,
    classification: "text",
    sha256: sha(content),
    identitySha256: sha(content.replace(/\r\n/g, "\n")),
  }));
  const digest = sha(
    JSON.stringify(
      files.map(({ path, role, executable, classification, identitySha256 }) => ({
        path,
        role,
        executable,
        classification,
        identitySha256,
      })),
    ),
  );
  const index = {
    schemaVersion: 1,
    kind: "bot",
    displayName: bot.name,
    files,
    botDigest: change === "badDigest" ? sha("changed") : digest,
  };
  return gzipSync(
    Buffer.concat([
      packed("dev.orca.bot-sharing/manifest.json", JSON.stringify(index)),
      ...entries.map((e) =>
        packed(
          e.path,
          e.content + (change === "badHash" ? "!" : ""),
          change === "link" ? "2" : "0",
        ),
      ),
      ...(change === "extra" ? [packed("../extra.md", "Extra")] : []),
      Buffer.alloc(1024),
    ]),
  );
}
describe("Orca bot v1 text packages", () => {
  it("verifies the transport and previews redacted drafts without writes, then adds disabled rules atomically only once", async () => {
    const f = botFixture();
    const result = await f.command({ kind: "importPackage", archive: textBotPackage() });
    expect(result.imported).toMatchObject({
      name: "Companion",
      soul: "Review\r\ncarefully",
      memory: "## project\n- Project notes\nBearer [REDACTED]",
      skills: [{ name: "review" }],
    });
    expect(result.excludedConnections).toBe(2);
    expect(result.importedRules).toHaveLength(2);
    expect(f.teams.bots.list(f.session)).toHaveLength(0);
    const draft = { ...newTeamBot("fixture-reviewer"), ...result.imported };
    const importedRules = result.importedRules ?? [];
    const saved = (await f.command({ kind: "save", input: { draft }, importedRules })).bot;
    if (!saved) throw new Error("No imported bot");
    await f.command({
      kind: "save",
      input: { draft, id: saved.id, expectedRevision: saved.revision },
      importedRules,
    });
    const triggers = f.service.automations.list(f.session, saved.id);
    expect(triggers).toHaveLength(2);
    expect(triggers.every((r) => !r.enabled && !r.workspace && !r.owner && !r.nextAt)).toBe(true);
    await expect(
      f.command({
        kind: "save",
        input: { draft: { ...draft, name: "Invalid" } },
        importedRules: importedRules.map((row) => ({
          ...row,
          schedule: "invalid",
          source: "schedule",
        })),
      }),
    ).rejects.toThrow();
    expect(f.teams.bots.list(f.session)).toHaveLength(1);
  });
  it("rejects tampering, links, trailing files, name mismatches and oversized decompression without writing anything", async () => {
    const f = botFixture();
    for (const problem of ["badHash", "badDigest", "extra", "link", "wrongSkill"] as const)
      await expect(
        f.command({ kind: "importPackage", archive: textBotPackage(problem) }),
      ).rejects.toThrow("BOT_PACKAGE_INVALID");
    await expect(
      f.command({ kind: "importPackage", archive: gzipSync(Buffer.alloc(3 * 1024 * 1024)) }),
    ).rejects.toThrow("BOT_PACKAGE_INVALID");
    expect(f.teams.bots.list(f.session)).toEqual([]);
  });
});
describe("Owner-selected bot migration folders", () => {
  it("limits migration to allowed documents, multiple skills and inactive chat jobs", async () => {
    const f = botFixture();
    const view = await f.command({
      kind: "importFolder",
      files: [
        { name: "SOUL.md", content: "One profile" },
        { name: "memories/USER.md", content: "Private notes\nBearer fixture-login" },
        { name: "memory/updates.md", content: "- Next" },
        { name: "skills/two/SKILL.md", content: "---\nname: two\n---\nTwo" },
        { name: "skills/one/SKILL.md", content: "---\nname: one\n---\nOne" },
        {
          name: "cron/jobs.json",
          content: JSON.stringify({
            jobs: [
              {
                enabled: true,
                delivery: { to: "do-not-import" },
                name: "Catch up",
                payload: { kind: "agentTurn", message: "Read current status" },
                schedule: { kind: "cron", expr: "0 9 * * *", tz: "UTC" },
              },
              { payload: { kind: "script", command: "skip" } },
            ],
          }),
        },
      ],
    });
    expect(view.imported?.skills).toHaveLength(2);
    expect(view.imported?.memory).toContain("[REDACTED]");
    expect(view.imported?.memory).toContain("- Next");
    expect(view.importedRules).toHaveLength(1);
    expect(view.skippedJobs).toBe(1);
    expect(JSON.stringify(view)).not.toMatch(/fixture-login|do-not-import|command/);
    expect(f.teams.bots.list(f.session)).toEqual([]);
    for (const name of [
      "auth.json",
      "../SOUL.md",
      "skills/../SKILL.md",
      "skills/vendor/script.js",
      "memory/tokens.md",
      "memories/credentials.md",
      "session.json",
    ]) {
      await expect(
        f.command({ kind: "importFolder", files: [{ name, content: "skip" }] }),
      ).rejects.toThrow("UNSAFE_FILE");
    }
  });
});
describe("Owner-approved group handoffs", () => {
  async function roomFixture(allowHandoffs: boolean) {
    const f = botFixture();
    const ada = await f.create("Ada");
    const lin = await f.create("Lin");
    const tao = await f.create("Tao");
    const bodies: WireBody[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        bodies.push(wire(init));
        return reply(
          ["Ask @Lin to review. @Lin @everyone", "Review passed. @Tao check", "@Ada @Lin done"][
            bodies.length - 1
          ] ?? "Unexpected wake",
        );
      }),
    );
    const command = (action: import("../../shared/team-bots/bot-groups").GroupAction) =>
      f.restart().groups.command(f.session, action);
    const save = {
      op: "save" as const,
      name: "Local",
      botIds: [ada.id, lin.id, tao.id],
      replyTo: ada.id,
      allowHandoffs,
    };
    const made = command(save);
    if (!made.group || !made.threadId) throw new Error("Missing group");
    const address = { id: made.group.id, threadId: made.threadId };
    const post = {
      op: "post",
      ...address,
      revision: made.group.revision,
      messageId: testUUID(),
      text: "Owner question",
    } as const;
    const result = command(post);
    const itemId = result.posts?.[0]?.replies[0]?.itemId;
    if (!itemId) throw new Error("Missing chat");
    const read = () => command({ op: "read", ...address });
    await vi.waitFor(() => {
      const item = f.service.runs.items.read(f.session, itemId);
      if (item.sessionId) f.service.runs.reconcile(item.sessionId);
      expect(f.service.runs.items.read(f.session, itemId).status).toBe("done");
    });
    return { f, command, ada, lin, tao, bodies, read, address, post, save };
  }
  it("persists each local mention on its original post, uses isolated read-only runs and stops a three-bot loop across restarts", async () => {
    const { f, command, ada, lin, tao, bodies, read, post } = await roomFixture(true);
    expect(read().posts?.[0]?.replies[1]).toMatchObject({
      botId: lin.id,
      status: "queued",
      handoffFrom: ada.id,
    });
    f.restart().groups.tick();
    const delivery = read().posts?.[0]?.replies[1];
    if (!delivery?.sessionId) throw new Error("Missing handoff session");
    const session = f.teams.bots.session(delivery.sessionId);
    expect(session.workspacePath).toBeNull();
    expect(f.teams.bots.seat(session)?.restricted).toBe(true);
    await vi.waitFor(
      () => {
        f.restart().groups.tick();
        expect(read().group?.busy).toBe(false);
      },
      { timeout: 5000 },
    );
    expect(command(post).posts?.[0]?.replies).toMatchObject([
      { botId: ada.id, status: "done" },
      { botId: lin.id, handoffFrom: ada.id, status: "done" },
      { botId: tao.id, handoffFrom: lin.id, status: "done" },
    ]);
    expect(wireText(bodies[1] ?? {})).toContain("Ask @Lin to review");
    expect(wireText(bodies[2] ?? {})).toContain("Review passed");
    expect(bodies).toHaveLength(3);
    expect(() => f.teams.bots.seat(session)).toThrow("BOT_SEAT_UNAVAILABLE");
  });
  it("keeps existing rooms opt-in and ignores a reply mention by default", async () => {
    const { read, bodies } = await roomFixture(false);
    expect(read().posts?.[0]?.replies).toHaveLength(1);
    expect(read().group?.busy).toBe(false);
    expect(bodies).toHaveLength(1);
  });
  it.each(["stop", "membership", "profile"])(
    "rechecks %s before a queued handoff may run",
    async (reason) => {
      const { f, read, bodies, command, save, address, lin } = await roomFixture(true);
      expect(read().posts?.[0]?.replies[1]?.status).toBe("queued");
      if (reason === "stop") command({ op: "stop", ...address });
      else if (reason === "membership")
        command({ ...save, id: address.id, revision: 1, allowHandoffs: false });
      else {
        const profile = f.repository.getAgentProfile(lin.agentProfileId);
        if (!profile) throw new Error("Missing profile");
        f.repository.saveAgentProfile({ ...profile, readOnly: false });
      }
      f.restart().groups.tick();
      expect(read().posts?.[0]?.replies[1]?.status).toBe(
        reason === "stop" ? "canceled" : "revoked",
      );
      expect(read().group?.busy).toBe(false);
      expect(read().posts?.[0]?.replies[1]?.retry).toBeUndefined();
      expect(() =>
        command({
          op: "retry",
          ...address,
          revision: read().group?.revision ?? 1,
          sequence: 1,
          botId: lin.id,
        }),
      ).toThrow("BOT_GROUP_RETRY_UNAVAILABLE");
      expect(bodies).toHaveLength(1);
    },
  );
});
describe("Orca v1 portable profile export", () => {
  it("uses the upstream Release notes example, exports reviewed text only and imports inactive rules once", async () => {
    const f = botFixture();
    const draft = {
      ...newTeamBot("fixture-reviewer"),
      name: "Release notes",
      soul: "# Release notes\n\nDrafts release notes from merged pull requests.\n",
      memory: "- Private example",
      folder: "LOCAL_FOLDER_ONLY",
      skills: [
        {
          name: "changelog-style",
          instructions:
            "---\nname: changelog-style\ndescription: How release notes read\nallowed-tools: shell\n---\nShort lines.\n",
        },
      ],
    };
    const bot = (await f.command({ kind: "save", input: { draft } })).bot;
    if (!bot) throw Error("Missing bot");
    const schedule = f.service.automations.save(f.session, {
      botId: bot.id,
      source: "schedule",
      name: "Weekday release check",
      prompt: "List PRs merged since yesterday.",
      schedule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9",
      timezone: "America/New_York",
      enabled: true,
      owner: "LOCAL_OWNER",
      workspace: "LOCAL_WORKSPACE",
      members: [],
      event: "",
    });
    const event = f.service.automations.save(f.session, {
      ...schedule,
      name: "Summarize release PRs",
      source: "github",
      event: "pr_merged",
      prompt: "Summarize the PR.",
      filters: "release",
      schedule: "",
      timezone: "",
    });
    const command = {
      kind: "exportPackage",
      id: bot.id,
      revision: bot.revision,
      selection: {
        includeSoul: true,
        includeMemory: false,
        agentHint: "claude",
        skills: [],
        rules: [],
      },
    } satisfies BotCommand;
    const minimal = (await f.command(command)).packagePreview;
    expect(minimal?.files.map((file) => file.path)).toEqual([
      "SOUL.md",
      "dev.orca.bot-sharing/bot.json",
    ]);
    expect(JSON.stringify(minimal?.files)).not.toMatch(
      /Private example|LOCAL_|changelog-style|Weekday release check|fixture-reviewer/,
    );
    const selection = {
      ...command.selection,
      includeMemory: true,
      skills: ["changelog-style"],
      rules: [schedule, event].map(({ id, revision }) => ({ id, revision })),
    };
    const preview = (await f.command({ ...command, selection })).packagePreview;
    if (!preview) throw Error("No archive");
    expect(preview.dropped).toEqual(["changelog-style"]);
    expect(JSON.stringify(preview.files)).not.toMatch(
      /LOCAL_|allowed-tools|fixture-reviewer|mcpServerIds/,
    );
    expect(JSON.parse(preview.files[1]?.text ?? "{}")).toMatchObject({
      schemaVersion: 1,
      agentHint: "claude",
      name: draft.name,
      tools: [],
      connectors: [],
      schedules: [{ id: "s1", results: "chat", rrule: schedule.schedule }],
      eventSuggestions: [
        { id: "e1", source: "github", event: "pr_merged", textContains: "release" },
      ],
    });
    const imported = await f.command({ kind: "importPackage", archive: preview.archive });
    expect(imported.imported).toMatchObject({
      memory: draft.memory,
      soul: draft.soul,
      skills: [{ name: "changelog-style" }],
    });
    if (!imported.importedRules) throw Error("No rules");
    const copy = (
      await f.command({
        kind: "save",
        input: { draft: { ...newTeamBot("fixture-reviewer"), ...imported.imported, name: "Copy" } },
        importedRules: imported.importedRules,
      })
    ).bot;
    if (!copy) throw Error("No copy");
    const rules = f.service.automations.list(f.session, copy.id);
    expect(rules).toHaveLength(2);
    expect(rules.every((r) => !r.enabled && !r.workspace && !r.owner && !r.nextAt)).toBe(true);
    await expect(f.command({ ...command, revision: 99 })).rejects.toThrow("BOT_CONFLICT");
    await expect(
      f.command({
        ...command,
        selection: { ...selection, rules: [{ id: event.id, revision: 99 }] },
      }),
    ).rejects.toThrow("BOT_TRIGGER_CONFLICT");
  });
  it("refuses sensitive selections, does not inspect excluded memory or accidentally include unselected grants", async () => {
    const f = botFixture();
    const bot = (
      await f.command({
        kind: "save",
        input: {
          draft: {
            ...newTeamBot("fixture-reviewer"),
            name: "Protected",
            memory: "Bearer private-fixture",
            soul: "Public https://example.test/about?token=example",
          },
        },
      })
    ).bot;
    if (!bot) throw Error("Missing bot");
    const command = {
      kind: "exportPackage",
      id: bot.id,
      revision: bot.revision,
      selection: {
        includeSoul: true,
        includeMemory: false,
        agentHint: "codex",
        skills: [],
        rules: [],
      },
    } satisfies BotCommand;
    const preview = (await f.command(command)).packagePreview;
    expect(preview?.files[0]?.text).toBe("Public https://example.test/about?…");
    await expect(
      f.command({ ...command, selection: { ...command.selection, includeMemory: true } }),
    ).rejects.toThrow("BOT_PACKAGE_PRIVATE");
    for (const sensitive of [
      "项目令牌：仅供测试",
      "配对码为 000000",
      "\\\\test-machine\\private\\notes",
      "smb://test-machine/private",
    ]) {
      const row = f.teams.bots.get(f.session, bot.id);
      const updated = await f.command({
        kind: "save",
        input: { id: row.id, expectedRevision: row.revision, draft: { ...row, soul: sensitive } },
      });
      await expect(f.command({ ...command, revision: updated.bot?.revision ?? 0 })).rejects.toThrow(
        "BOT_PACKAGE_PRIVATE",
      );
    }
    expect(f.restart().runs.items.list(f.session)).toHaveLength(0);
  });
});
describe("Applying a reviewed bot profile", () => {
  it("preserves existing rule bindings and the bot revision on additive imports and rolls back a conflict", async () => {
    const f = botFixture();
    const bot = await f.create();
    const rule = {
      name: "Daily",
      source: "schedule" as const,
      schedule: "0 12 * * *",
      timezone: "UTC",
      prompt: "Report",
      event: "",
      filters: "",
    };
    f.service.automations.save(f.session, {
      ...rule,
      name: "Before",
      enabled: true,
      botId: bot.id,
      workspace: "",
      owner: "",
      members: [],
    });
    const [prior] = f.service.automations.list(f.session, bot.id);
    const input = { draft: bot, id: bot.id, expectedRevision: bot.revision };
    const result = await f.command({ kind: "save", input, importedRules: [rule] });
    expect(result.bot).toEqual(bot);
    expect(f.service.automations.list(f.session, bot.id)).toEqual([
      prior,
      expect.objectContaining({ name: "Daily", enabled: false }),
    ]);
    await expect(
      f.command({
        kind: "save",
        input: { ...input, draft: { ...bot, soul: "not committed" } },
        importedRules: [
          { ...rule, name: "Extra" },
          { ...rule, prompt: "Conflicting" },
        ],
      }),
    ).rejects.toThrow("BOT_TRIGGER_CONFLICT");
    expect(f.service.automations.list(f.session, bot.id)).toHaveLength(2);
    expect((await f.command({ kind: "get", id: bot.id })).bot).toEqual(bot);
    await f.command({ kind: "save", input: { ...input, draft: { ...bot, soul: "User change" } } });
    await expect(f.command({ kind: "save", input, importedRules: [rule] })).rejects.toThrow(
      "BOT_CONFLICT",
    );
  });
});
describe("Local bot pictures", () => {
  async function picture(size = 512) {
    const { default: sharp } = await import("sharp");
    const buffer = await sharp({
      create: { width: size, height: size, channels: 4, background: "#1571ef" },
    })
      .withMetadata()
      .png()
      .toBuffer();
    return "data:image/png;base64," + buffer.toString("base64");
  }
  it("persists a scoped 512px image and a small roster tile without adding them to transfers or prompts", async () => {
    const directory = await mkdtemp(join(tmpdir(), "msh-picture-"));
    const databasePath = join(directory, "test.sqlite");
    const f = botFixture({ databasePath });
    cleanups.push(async () => {
      if (dirname(resolve(directory)) !== resolve(tmpdir()))
        throw new Error("Invalid test directory");
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    });
    const draft = {
      ...newTeamBot("fixture-reviewer"),
      name: "Tile",
      soul: "Review changes.",
      avatar: "🦉",
      avatarColor: "#1f2126",
    };
    const image = await picture();
    const result = await f.command({ kind: "save", input: { draft }, picture: image });
    const bot = result.bot;
    const thumbnail = result.bots?.[0]?.avatarThumbnail;
    if (!bot || !thumbnail || !result.picture) throw Error("Missing bot picture");
    const { default: sharp } = await import("sharp");
    const metadata = (value: string) =>
      sharp(Buffer.from(value.split(",")[1] ?? "", "base64")).metadata();
    expect((await metadata(image)).exif).toBeTruthy();
    expect((await metadata(result.picture)).exif).toBeUndefined();
    expect(await metadata(result.picture)).toMatchObject({ width: 512, height: 512 });
    expect(await metadata(thumbnail)).toMatchObject({ width: 32, height: 32 });
    expect(result.bots?.[0]).toMatchObject({ avatar: "🦉", avatarColor: "#1f2126" });
    expect(JSON.stringify(bot)).not.toContain("base64");
    expect(
      (await f.command({ kind: "export", id: bot.id, includeMemory: true })).exported,
    ).not.toContain("base64");
    const preview = await f.command({
      kind: "exportPackage",
      id: bot.id,
      revision: bot.revision,
      selection: {
        includeMemory: false,
        includeSoul: true,
        agentHint: "codex",
        skills: [],
        rules: [],
      },
    });
    expect(JSON.stringify(preview.packagePreview?.files)).not.toMatch(/base64|avatarColor|#1f2126/);
    const other = await f.create();
    await f.command({
      kind: "move",
      id: bot.id,
      revision: bot.revision,
      targetId: other.id,
      after: true,
    });
    const saved = await f.command({
      kind: "save",
      input: { id: bot.id, expectedRevision: bot.revision, draft: { ...draft, memory: "Notes" } },
    });
    expect(saved.bots?.[1]?.avatarThumbnail).toBe(thumbnail);
    expect(saved.picture).toBe(result.picture);
    expect(() =>
      f.teams.bots.picture({ ...f.session, workspacePath: "other-scope" }, bot.id),
    ).toThrow("BOT_SCOPE");
    await f.close();
    const db = openDatabase(databasePath);
    try {
      const repository = new Repository(db);
      const store = new AgentTeamService(repository).bots;
      expect(store.picture(f.session, bot.id)).toBe(result.picture);
      expect(store.list(f.session)[1]?.avatarThumbnail).toBe(thumbnail);
      store.remove(f.session, bot.id, 2);
      expect(repository.hasSetting("agentTeams.botPicture." + bot.id)).toBe(false);
    } finally {
      db.close();
    }
  });
  it("rejects forged, stale and malformed pictures and only clears on an explicit save", async () => {
    const f = botFixture();
    const bot = await f.create();
    const edit = { kind: "save", input: { draft: bot, id: bot.id, expectedRevision: 1 } } as const;
    for (const invalid of [
      "file:///pic.png",
      "data:image/svg+xml;base64,YQ==",
      "data:image/png;base64,AA==",
      await picture(64),
      "data:image/png;base64," + "A".repeat(2800000),
    ]) {
      await expect(f.command({ ...edit, picture: invalid })).rejects.toThrow("BOT_INVALID_PICTURE");
    }
    await expect(
      f.command({ ...edit, input: { ...edit.input, draft: { ...bot, avatarColor: "url(x)" } } }),
    ).rejects.toThrow("BOT_INVALID");
    expect((await f.command({ kind: "get", id: bot.id })).picture).toBeNull();
    const saved = await f.command({ ...edit, picture: await picture() });
    await expect(f.command({ ...edit, picture: null })).rejects.toThrow("BOT_CONFLICT");
    expect((await f.command({ kind: "get", id: bot.id })).picture).toBe(saved.picture);
    const cleared = await f.command({
      ...edit,
      input: { ...edit.input, expectedRevision: 2 },
      picture: null,
    });
    expect(cleared.picture).toBeNull();
    expect(cleared.bots?.[0]?.avatarThumbnail).toBeUndefined();
  });
});
describe("Bot first-run guide", () => {
  it("keeps skip, complete and reopen independent of identity and compatible with pre-guide bots", async () => {
    const f = botFixture();
    const bot = await f.create();
    const key = "agentTeams.botGuide." + bot.id;
    const guide = (action?: "skip" | "complete" | "reopen", revision = 0) =>
      f
        .restart()
        .command(f.session.id, {
          kind: "guide",
          id: bot.id,
          ...(action ? { change: { action, revision } } : {}),
        })
        .then((r) => r.guide);
    expect(await guide()).toEqual({ state: "pending", revision: 1 });
    expect(await guide("skip", 1)).toEqual({ state: "skipped", revision: 2 });
    await expect(guide("complete", 1)).rejects.toThrow("BOT_GUIDE_CONFLICT");
    expect(await guide()).toMatchObject({ state: "skipped" });
    expect(await guide("reopen", 2)).toMatchObject({ state: "pending" });
    expect(await guide("complete", 3)).toEqual({ state: "completed", revision: 4 });
    expect(await guide()).toMatchObject({ state: "completed" });
    expect((await f.command({ kind: "get", id: bot.id })).bot).toEqual(bot);
    expect(() => f.teams.bots.guide({ ...f.session, workspacePath: "different" }, bot.id)).toThrow(
      "BOT_SCOPE",
    );
    f.repository.removeSetting(key);
    expect(await guide()).toEqual({ state: "legacy", revision: 0 });
    expect(f.repository.hasSetting(key)).toBe(false);
    await f.command({
      kind: "save",
      input: { id: bot.id, expectedRevision: 1, draft: { ...bot, memory: "Revised" } },
    });
    expect(await guide()).toMatchObject({ state: "legacy" });
    expect(await guide("reopen")).toEqual({ state: "pending", revision: 1 });
    await f.command({ kind: "delete", id: bot.id, revision: 2 });
    expect(f.repository.hasSetting(key)).toBe(false);
  });
  it("uses setup only in Home and only finishes the currently open guide on a successful reply", async () => {
    const f = botFixture();
    const bot = await f.create();
    const guide = () => f.teams.bots.guide(f.session, bot.id);
    const provider = vi.fn(async (_url: unknown, _init?: RequestInit) => reply("Received"));
    vi.stubGlobal("fetch", provider);
    const other = f.service.runs.items.create(f.session, bot.id, "task", "Separate task");
    await f.settle(await f.service.runs.dispatch(f.session, other, "Separate request"));
    expect(wireText(wire(provider.mock.calls[0]?.[1]))).not.toContain("First home conversation");
    expect(guide()).toMatchObject({ state: "pending" });
    const home = f.service.runs.items.create(f.session, bot.id, "home", "Home");
    await f.command({ kind: "guide", id: bot.id, change: { action: "skip", revision: 1 } });
    const skipped = await f.settle(await f.service.runs.dispatch(f.session, home, "Plain request"));
    expect(wireText(wire(provider.mock.calls[1]?.[1]))).not.toContain("First home conversation");
    expect(guide()).toMatchObject({ state: "skipped" });
    await f.command({ kind: "guide", id: bot.id, change: { action: "reopen", revision: 2 } });
    const held = deferred<Response>();
    provider.mockImplementationOnce(() => held.promise);
    const busy = await f.service.runs.dispatch(f.session, skipped, "Set up now");
    await f.command({ kind: "guide", id: bot.id, change: { action: "skip", revision: 3 } });
    await f.command({ kind: "guide", id: bot.id, change: { action: "reopen", revision: 4 } });
    held.resolve(reply("Earlier reply"));
    const previous = await f.settle(busy);
    expect(wireText(wire(provider.mock.calls[2]?.[1]))).toContain("First home conversation");
    expect(guide()).toEqual({ state: "pending", revision: 5 });
    const result = await f.settle(
      await f.service.runs.dispatch(f.session, previous, "Latest request"),
    );
    expect(result.homeStarted).toBe(true);
    expect(guide()).toEqual({ state: "completed", revision: 6 });
    expect(f.teams.bots.get(f.session, bot.id).revision).toBe(1);
  });
  it("survives a failed Home turn and a disk reopen without consuming or duplicating setup", async () => {
    const directory = await mkdtemp(join(tmpdir(), "msh-guide-"));
    const databasePath = join(directory, "guide.sqlite");
    const f = botFixture({ databasePath });
    cleanups.push(async () => {
      if (dirname(resolve(directory)) !== resolve(tmpdir()))
        throw new Error("Invalid test directory");
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    });
    const bot = await f.create();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Invalid fixture", { status: 400 })),
    );
    const home = f.service.runs.items.create(f.session, bot.id, "home", "Home");
    const failed = await f.settle(await f.service.runs.dispatch(f.session, home, "Try setup"));
    expect(failed.status).toBe("needs_you");
    expect(f.teams.bots.guide(f.session, bot.id)).toEqual({ state: "pending", revision: 1 });
    await f.command({ kind: "guide", id: bot.id, change: { action: "skip", revision: 1 } });
    await f.close();
    const db = openDatabase(databasePath);
    try {
      const repository = new Repository(db);
      const store = new AgentTeamService(repository).bots;
      expect(store.guide(f.session, bot.id)).toEqual({ state: "skipped", revision: 2 });
      expect(store.guide(f.session, bot.id, { action: "reopen", revision: 2 })).toEqual({
        state: "pending",
        revision: 3,
      });
    } finally {
      db.close();
    }
  });
});
describe("Team bots", () => {
  it("delivers a scheduled result to the original thread and rejects a stale group grant", async () => {
    const f = botFixture();
    const bot = await f.create();
    const created = f.service.groups.command(f.session, {
      op: "save",
      name: "Status",
      botIds: [bot.id],
      replyTo: "mentions",
    });
    if (!created.group || !created.threadId) throw new Error("Missing group");
    const target = {
      groupId: created.group.id,
      revision: created.group.revision,
      threadId: created.threadId,
    };
    const rule = f.service.automations.save(f.session, {
      name: "Progress",
      botId: bot.id,
      prompt: "Status please",
      schedule: "0 9 * * *",
      timezone: "UTC",
      enabled: false,
      source: "schedule",
      owner: "",
      workspace: "",
      members: [],
      event: "",
      room: target,
    });
    const provider = vi.fn(async () => reply("Room summary"));
    vi.stubGlobal("fetch", provider);
    const scheduled = await f.service.automations.run(f.session, rule.id, rule.revision);
    if (!scheduled?.runId || !scheduled.sessionId) throw new Error("Missing run");
    const active = f.service.automations.list(f.session, bot.id)[0];
    if (!active) throw new Error("Missing rule");
    await expect(
      f.restart().automations.run(f.session, active.id, active.revision),
    ).rejects.toThrow("BOT_TRIGGER_BUSY");
    expect(f.teams.bots.seat(f.teams.bots.session(scheduled.sessionId))?.restricted).toBe(true);
    await f.internal.runPromises.get(scheduled.runId);
    const read = f
      .restart()
      .groups.command(f.session, { op: "read", id: target.groupId, threadId: target.threadId });
    expect(read.posts?.[0]?.replies[0]).toMatchObject({ status: "done", answer: "Room summary" });
    f.service.groups.command(f.session, {
      op: "save",
      name: "Changed",
      id: target.groupId,
      revision: 1,
      botIds: [bot.id],
      replyTo: "all",
    });
    await expect(
      f.restart().automations.run(f.session, active.id, active.revision),
    ).rejects.toThrow("BOT_GROUP_CONFLICT");
    expect(provider).toHaveBeenCalledTimes(1);
  });
  it("never retries a canceled scheduled delivery as a workspace chat after restart", async () => {
    const f = botFixture();
    const bot = await f.create();
    const { group, threadId } = f.service.groups.command(f.session, {
      op: "save",
      name: "Scheduled updates",
      botIds: [bot.id],
      replyTo: "all",
    });
    if (!group || !threadId) throw new Error("Missing room");
    const rule = f.service.automations.save(f.session, {
      name: "Status",
      botId: bot.id,
      prompt: "Report current status",
      schedule: "0 9 * * *",
      timezone: "UTC",
      enabled: false,
      source: "schedule",
      owner: "",
      workspace: "",
      members: [],
      event: "",
      room: { groupId: group.id, revision: group.revision, threadId },
    });
    const entered = deferred<boolean>();
    const provider = vi
      .fn<typeof fetch>()
      .mockResolvedValue(reply("Restricted result"))
      .mockImplementationOnce(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
              once: true,
            });
            entered.resolve(true);
          }),
      );
    vi.stubGlobal("fetch", provider);
    const scheduled = await f.service.automations.run(f.session, rule.id, rule.revision);
    if (!scheduled?.sessionId) throw new Error("Missing automation");
    await entered.promise;
    const address = { id: group.id, threadId };
    const stopped = f.service.groups.command(f.session, { op: "stop", ...address });
    expect(stopped.posts?.[0]?.replies[0]).toMatchObject({ status: "canceled", retry: "source" });
    expect((await f.settle(scheduled)).status).toBe("canceled");
    const restarted = f.restart();
    expect(() =>
      restarted.groups.command(f.session, {
        op: "retry",
        ...address,
        revision: group.revision,
        sequence: 1,
        botId: bot.id,
      }),
    ).toThrow("BOT_GROUP_RETRY_UNAVAILABLE");
    const previous = f.teams.bots.session(scheduled.sessionId);
    expect(() => f.teams.bots.seat(previous)).toThrow("BOT_SEAT_UNAVAILABLE");
    expect(provider).toHaveBeenCalledTimes(1);
    const active = restarted.automations.list(f.session, bot.id)[0];
    if (!active) throw new Error("Missing rule");
    const manual = await restarted.automations.run(f.session, active.id, active.revision);
    if (!manual?.sessionId) throw new Error("Missing manual run");
    const session = f.teams.bots.session(manual.sessionId);
    expect(session.workspacePath).toBeNull();
    expect(f.teams.bots.seat(session)?.restricted).toBe(true);
    await f.settle(manual);
    const result = restarted.groups.command(f.session, { op: "read", ...address });
    expect(result.posts?.map((p) => p.replies[0]?.status)).toEqual(["canceled", "done"]);
    expect(provider).toHaveBeenCalledTimes(2);
  });
  it("keeps group thread sessions, routes follow-ups exactly once and revokes removed members", async () => {
    const f = botFixture();
    const ada = await f.create("Ada");
    const lin = await f.create("Lin");
    const provider = vi.fn(async (_url: unknown, init?: RequestInit) =>
      reply(
        wireText(wire(init)).includes('Bot identity: \\"Ada') ? "Ada response" : "Group response",
      ),
    );
    vi.stubGlobal("fetch", provider);
    const command = (action: import("../../shared/team-bots/bot-groups").GroupAction) =>
      f.restart().groups.command(f.session, action);
    const created = command({
      op: "save",
      name: "Local team",
      botIds: [ada.id, lin.id],
      replyTo: ada.id,
    });
    const g = created.group;
    if (!g || !created.threadId) throw new Error("Missing group");
    const address = { id: g.id, threadId: created.threadId };
    const first = {
      op: "post",
      ...address,
      revision: g.revision,
      messageId: crypto.randomUUID(),
      text: "@everyone compare",
    } as const;
    command(first);
    command(first);
    const next = command({
      ...first,
      messageId: crypto.randomUUID(),
      text: "Follow up",
      quoted: 1,
      queue: true,
    });
    expect(next.posts?.[0]?.replies).toHaveLength(2);
    expect(next.posts?.[1]?.replies.map((r) => r.botId)).toEqual([ada.id]);
    await vi.waitFor(
      () => {
        f.restart().groups.tick();
        expect(command({ op: "read", ...address }).group?.busy).toBe(false);
      },
      { timeout: 5000 },
    );
    const done = command({ op: "read", ...address });
    const sessionId = done.posts?.[0]?.replies[0]?.sessionId;
    if (!sessionId) throw new Error("Missing member session");
    expect(done.posts?.[1]?.replies[0]).toMatchObject({ status: "done", sessionId });
    expect(provider).toHaveBeenCalledTimes(3);
    expect(
      provider.mock.calls.some(([, init]) => wireText(wire(init)).includes("Quoted: #1")),
    ).toBe(true);
    await expect(f.chat.send({ sessionId, text: "Outside group" })).rejects.toThrow(
      "BOT_AUTOMATION",
    );
    const newThread = command({
      op: "thread",
      id: g.id,
      revision: g.revision,
      title: "Independent",
    });
    expect(newThread.posts).toEqual([]);
    const alternate = command({
      ...first,
      threadId: newThread.threadId ?? "",
      revision: 2,
      messageId: crypto.randomUUID(),
      text: "@Ada separate",
    });
    expect(alternate.posts?.[0]?.replies[0]?.sessionId).not.toBe(sessionId);
    const removed = command({
      op: "save",
      id: g.id,
      name: g.name,
      revision: 2,
      botIds: [lin.id],
      replyTo: "mentions",
    });
    expect(removed.group?.botIds).toEqual([lin.id]);
    expect(() => f.teams.bots.seat(f.teams.bots.session(sessionId))).toThrow(
      "BOT_SEAT_UNAVAILABLE",
    );
    expect(() => command(first)).toThrow("BOT_GROUP_CONFLICT");
    expect(() =>
      f.service.groups.command({ ...f.session, id: "outside" }, { op: "read", ...address }),
    ).toThrow("BOT_GROUP_SCOPE");
    const silent = command({
      ...first,
      revision: 3,
      messageId: crypto.randomUUID(),
      text: "Just a note",
    });
    expect(silent.posts?.at(-1)?.replies).toEqual([]);
  });
  it("holds a paused group recipient and resumes only on an explicit retry", async () => {
    const f = botFixture();
    const bot = await f.create();
    const group = f.service.groups;
    const initial = group.command(f.session, {
      op: "save",
      name: "Group",
      botIds: [bot.id],
      replyTo: "all",
    });
    if (!initial.group || !initial.threadId) throw new Error("Missing room");
    const address = { id: initial.group.id, threadId: initial.threadId, revision: 1 };
    const save = (revision: number, paused: boolean) =>
      f.command({
        kind: "save",
        input: { id: bot.id, expectedRevision: revision, draft: { ...bot, paused } },
      });
    await save(1, true);
    const provider = vi.fn(async () => reply("NO_REPLY"));
    vi.stubGlobal("fetch", provider);
    const held = group.command(f.session, {
      op: "post",
      ...address,
      messageId: crypto.randomUUID(),
      text: "Test",
    });
    expect(held.posts?.[0]?.replies[0]).toMatchObject({ status: "held", retry: "group" });
    await save(2, false);
    f.restart().groups.tick();
    expect(provider).not.toHaveBeenCalled();
    group.command(f.session, { op: "retry", ...address, sequence: 1, botId: bot.id });
    await vi.waitFor(() =>
      expect(
        f.restart().groups.command(f.session, { op: "read", ...address }).posts?.[0]?.replies[0]
          ?.status,
      ).toBe("quiet"),
    );
    expect(provider).toHaveBeenCalledTimes(1);
  });
  it("reorders without invalidating a bot and checks revisions before moving to another folder", async () => {
    const f = botFixture();
    const a = await f.create("A");
    const b = await f.create("B");
    const move = { kind: "move", id: b.id, revision: 1, targetId: a.id, after: false } as const;
    const reordered = await f.command(move);
    expect(reordered.bots?.map((bot) => bot.name)).toEqual(["B", "A"]);
    expect(reordered.bot?.revision).toBe(1);
    await f.command({
      kind: "save",
      input: { id: a.id, expectedRevision: 1, draft: { ...a, folder: "Project" } },
    });
    const moved = await f.command({ ...move, after: true });
    expect(moved.bot).toMatchObject({ revision: 2, folder: "Project" });
    await expect(f.command(move)).rejects.toThrow("BOT_CONFLICT");
    expect(f.restart().runs.items.list(f.session)).toEqual([]);
  });
  it("reopens the SQLite database with the original team and an accepted unfinished receipt, without replay", async () => {
    const directory = await mkdtemp(join(tmpdir(), "msh-bot-db-"));
    const databasePath = join(directory, "test.sqlite");
    const f = botFixture({ databasePath });
    cleanups.push(async () => {
      if (dirname(resolve(directory)) !== resolve(tmpdir()))
        throw new Error("Invalid test directory");
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    });
    const bot = await f.create();
    const provider = vi.fn(async () => reply("Saved once"));
    vi.stubGlobal("fetch", provider);
    const first = await f.service.runs.dispatch(
      f.session,
      f.service.runs.items.create(f.session, bot.id, "task", "Evidence"),
      "Check",
    );
    if (!first.runId) throw new Error("No receipt");
    await f.internal.runPromises.get(first.runId);
    await f.close();
    const db = openDatabase(databasePath);
    try {
      const repository = new Repository(db);
      const teams = new AgentTeamService(repository);
      const runtime = new RuntimeService(db, repository);
      const send = vi.fn(async () => {
        throw new Error("Do not replay");
      });
      const recovered = new TeamBotService(
        repository,
        teams.bots,
        runtime,
        {
          send,
          isSessionBusy: () => false,
          steerRun: vi.fn(),
          stopRun: vi.fn(),
          stopRequest: vi.fn(),
        },
        () => {},
      );
      expect(teams.list()).toEqual([f.team]);
      expect(teams.bots.get(f.session, bot.id).memory).toBe("MY_PRIVATE_MEMORY");
      recovered.runs.reconcile();
      recovered.runs.reconcile();
      const item = recovered.runs.items.read(f.session, first.id);
      expect(item).toMatchObject({ status: "done", runId: null });
      expect(
        item.activity.filter((entry) => entry.kind === "reply").map((entry) => entry.text),
      ).toEqual(["Saved once"]);
      expect(send).not.toHaveBeenCalled();
      expect(provider).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  });

  it.each(["delivered", "withdrawn", "revoked"])(
    "binds an isolated peer answer once (%s)",
    async (mode) => {
      const f = botFixture();
      const sender = await f.create("Ada");
      const recipient = await f.create("Lin");
      const board = f.service.runs.items;
      const item = board.create(f.session, sender.id, "task", "Private task", "private history");
      const provider = vi.fn(async (_url: unknown, init?: RequestInit) => {
        expect(wireText(wire(init))).toContain("Public question");
        expect(wireText(wire(init))).not.toContain("private history");
        return reply("Peer response");
      });
      vi.stubGlobal("fetch", provider);
      const waiting = (
        await f.command({
          kind: "change",
          id: item.id,
          revision: item.revision,
          change: { action: "consult", botId: recipient.id, text: "Public question" },
        })
      ).item;
      if (!waiting?.awaitingPeer) throw new Error("No peer receipt");
      expect(waiting.status).toBe("waiting");
      await expect(f.service.runs.dispatch(f.session, waiting, "Do not start")).rejects.toThrow(
        "BOT_ITEM_NOT_READY",
      );
      if (mode === "withdrawn")
        await f.command({
          kind: "change",
          id: item.id,
          revision: waiting.revision,
          change: { action: "withdraw" },
        });
      if (mode === "revoked")
        await f.command({
          kind: "save",
          input: { id: sender.id, expectedRevision: 1, draft: { ...sender, paused: true } },
        });
      const child = board.read(f.session, waiting.awaitingPeer);
      if (!child.runId) throw new Error("No peer run");
      await f.internal.runPromises.get(child.runId);
      f.restart().runs.reconcile();
      f.restart().runs.reconcile();
      const settled = board.read(f.session, item.id);
      expect(settled.awaitingPeer).toBeUndefined();
      expect(settled.status).toBe("needs_you");
      expect(settled.activity.filter((e) => e.text.includes("Peer response"))).toHaveLength(
        mode === "delivered" ? 1 : 0,
      );
      expect(provider).toHaveBeenCalledTimes(1);
    },
  );
  it("scopes attached teams, preserves legacy teams and never broadcasts an unknown address", async () => {
    const f = botFixture();
    const bot = await f.create();
    const team = f.teams.save(
      {
        name: "Reviewers",
        description: "",
        rules: "",
        replyTo: bot.id,
        members: [{ botId: bot.id, agentProfileId: bot.agentProfileId, role: bot.name, rules: "" }],
      },
      f.session,
    );
    const outside = { ...f.session, id: "unrelated" };
    expect(f.teams.list(f.session).map((row) => row.id)).toEqual([f.team.id, team.id]);
    for (const context of [outside, null, { ...f.session, agentMode: "chat" as const }]) {
      expect(f.teams.list(context)).toEqual([f.team]);
      expect(() => f.teams.remove(team.id, context)).toThrow("BOT_SCOPE");
      expect(() => f.teams.save({ ...team, members: f.team.members }, context)).toThrow(
        "BOT_SCOPE",
      );
    }
    f.teams.setSessionSelection({ sessionId: f.session.id, enabled: true, teamId: team.id });
    expect(() => f.teams.captureSessionConfiguration(f.session.id, "@Adda review")).toThrow(
      "BOT_MENTION_UNKNOWN",
    );
    expect(f.teams.captureSessionConfiguration(f.session.id, "@fixture-worker review")?.id).toBe(
      team.id,
    );
    expect(f.repository.listChildSessions(f.session.id)).toHaveLength(0);
  });

  it.runIf(process.platform === "win32")(
    "executes a task in a real detached worktree, retaining the original workspace and dirty files",
    async () => {
      const temporary = await mkdtemp(join(tmpdir(), "msh-bot-test-"));
      const source = join(temporary, "source");
      const worktreeService = new WorktreeService(join(temporary, "isolated"));
      const f = botFixture({ workspacePath: source, worktreeService });
      cleanups.push(async () => {
        if (dirname(resolve(temporary)) !== resolve(tmpdir()))
          throw new Error("Invalid fixture path");
        await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
      });
      await mkdir(source);
      const git = (...args: string[]) =>
        execFileSync(
          "git.exe",
          ["-c", "core.hooksPath=NUL", "-c", "commit.gpgSign=false", ...args],
          { cwd: source, windowsHide: true, timeout: 15000 },
        );
      git("init", "-q");
      await writeFile(join(source, "original.txt"), "baseline");
      git("add", "original.txt");
      git(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-qm",
        "Fixture",
      );
      await writeFile(join(source, "original.txt"), "owner change");
      const bot = await f.create();
      await f.command({
        kind: "save",
        input: {
          id: bot.id,
          expectedRevision: bot.revision,
          draft: { ...bot, taskWorktree: true },
        },
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => reply("Isolated")),
      );
      const task = f.service.runs.items.create(f.session, bot.id, "task", "Isolate");
      const done = await f.settle(await f.service.runs.dispatch(f.session, task, "Check"));
      expect(done.status, JSON.stringify(done.activity)).toBe("done");
      if (!done.sessionId) throw new Error("Missing conversation");
      const isolated = worktreeService.get(done.sessionId);
      expect(isolated).toBe(join(temporary, "isolated", done.sessionId));
      expect(await readFile(join(isolated ?? "", "original.txt"), "utf8")).toBe("baseline");
      expect(await readFile(join(source, "original.txt"), "utf8")).toBe("owner change");
      expect(f.repository.getSession(done.sessionId)).toMatchObject({
        workspacePath: source,
        executionMode: "worktree",
      });
      expect(f.internal.availableTools.mock.calls.some(([s]) => s.workspacePath === isolated)).toBe(
        true,
      );
      await worktreeService.remove(done.sessionId, source);
    },
  );

  it("reconciles only the requested scope and holds follow-ups after their source moves", async () => {
    const f = botFixture();
    const bot = await f.create();
    await f.command({
      kind: "save",
      input: { id: bot.id, expectedRevision: 1, draft: { ...bot, queueFollowups: true } },
    });
    const board = f.service.runs.items;
    const provider = vi.fn(async () => reply("Only once"));
    vi.stubGlobal("fetch", provider);
    const first = await f.service.runs.dispatch(
      f.session,
      board.create(f.session, bot.id, "chat", "First"),
      "First",
    );
    await f.service.runs.dispatch(f.session, first, "Second");
    if (!first.runId) throw new Error("Missing run");
    await f.internal.runPromises.get(first.runId);
    const other = f.repository.updateSession(f.session.id, { workspacePath: "C:/moved" });
    expect((await f.command({ kind: "items" })).items).toEqual([]);
    expect(board.read(f.session, first.id).runId).toBe(first.runId);
    f.restart().runs.reconcile();
    expect(board.read(f.session, first.id)).toMatchObject({
      status: "needs_you",
      pending: ["Second"],
      runId: null,
    });
    expect(() => board.read(other, first.id)).toThrow("BOT_ITEM_UNAVAILABLE");
    expect(provider).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["default", "Please review", ["Ada"]],
    ["default", "@Lin 检查", ["Lin"]],
    ["default", "@everyone compare", ["Ada", "Lin"]],
    ["mentions", "Only the lead should respond", []],
    ["mentions", "@Lin，@Ada compare", ["Ada", "Lin"]],
  ] as const)(
    "routes a shared-profile team with %s targeting for %s",
    async (mode, text, expected) => {
      const f = botFixture();
      const bots = [await f.create("Ada"), await f.create("Lin")];
      const team = f.teams.save(
        {
          ...f.team,
          expectedRevision: f.team.revision,
          replyTo: mode === "mentions" ? "mentions" : bots[0]!.id,
          members: bots.map((bot) => ({
            botId: bot.id,
            agentProfileId: bot.agentProfileId,
            role: bot.name,
            rules: "",
          })),
        },
        f.session,
      );
      const provider = vi.fn(async (_url: unknown, init?: RequestInit) =>
        reply(isTeamMemberWire(wire(init)) ? "Delivered" : "Joined"),
      );
      vi.stubGlobal("fetch", provider);
      const accepted = await f.chat.send({ sessionId: f.session.id, text });
      await f.internal.runPromises.get(accepted.runId);
      const run = f.teams.getRunRecord(accepted.runId);
      expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
      expect(run?.snapshot.members.map((m) => m.bot?.name) ?? []).toEqual(expected);
      expect(
        f.executionEvidenceStore.listTeamMemberBindings(accepted.runId).map((m) => m.state),
      ).toEqual(expected.map(() => "settled"));
      expect(f.teams.list().find((row) => row.id === team.id)?.members).toHaveLength(2);
      expect(f.repository.listChildSessions(f.session.id)).toHaveLength(expected.length);
    },
  );

  it("rechecks bot grants between capture, approval and child startup", async () => {
    const f = botFixture();
    const bot = await f.create();
    const lead = f.repository.getAgentProfile("fixture-lead");
    if (!lead) throw new Error("Missing lead");
    f.repository.saveAgentProfile({ ...lead, permissions: { spawn_subagent: "ask" } });
    f.teams.save(
      {
        ...f.team,
        expectedRevision: 1,
        members: [{ role: "Ada", rules: "", botId: bot.id, agentProfileId: bot.agentProfileId }],
      },
      f.session,
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply("No assignment was made")),
    );
    const run = await f.chat.send({ sessionId: f.session.id, text: "@Ada review" });
    await vi.waitFor(() => expect(f.approvalBroker.state().requests).toHaveLength(1));
    const request = f.approvalBroker.state().requests[0];
    if (!request) throw new Error("Missing approval");
    await f.command({
      kind: "save",
      input: { id: bot.id, expectedRevision: 1, draft: { ...bot, paused: true } },
    });
    f.approvalBroker.decide(
      { approvalId: request.id, decision: "allow_once" },
      { source: "local_control" },
    );
    await f.internal.runPromises.get(run.runId);
    expect(f.repository.listChildSessions(f.session.id)).toHaveLength(0);
    expect(f.teams.getRunRecord(run.runId)?.members[0]?.status).toBe("failed");
  });

  it("continues FIFO after recovering a start receipt, never repeats the accepted turn or sends unresolved work", async () => {
    const f = botFixture();
    const bot = await f.create();
    const board = f.service.runs.items;
    const gate = deferred<void>();
    const provider = vi.fn(async () => {
      await gate.promise;
      return reply("Received");
    });
    vi.stubGlobal("fetch", provider);
    const first = await f.service.runs.dispatch(
      f.session,
      board.create(f.session, bot.id, "task", "First"),
      "First",
    );
    const second = await f.service.runs.dispatch(f.session, first, "Second", true);
    const queued = await f.service.runs.dispatch(f.session, second, "Third", true);
    const [job] = f.repository.getSetting("agentTeams.botActive") as Array<{ key: string }>;
    if (!job || !first.runId) throw new Error("No durable job");
    board.write(f.session, { ...queued, runId: "starting:" + job.key });
    f.restart().runs.reconcile();
    expect(board.read(f.session, first.id).runId).toBe(first.runId);
    gate.resolve();
    await f.internal.runPromises.get(first.runId);
    const recovered = f.restart();
    await vi.waitFor(
      () => {
        recovered.runs.reconcile();
        const result = board.read(f.session, first.id);
        expect(result.status).toBe("done");
        expect(result.pending).toEqual([]);
        expect(result.activity.filter((e) => e.kind === "started").map((e) => e.text)).toEqual([
          "First",
          "Second",
          "Third",
        ]);
        expect(result.activity.filter((e) => e.kind === "reply")).toHaveLength(3);
      },
      { timeout: 5000 },
    );
    f.restart().runs.reconcile();
    expect(provider).toHaveBeenCalledTimes(3);
    expect(f.repository.getSetting("agentTeams.botActive")).toEqual([]);
  });

  it("keeps messages pending after bot edits even if a fresh turn is sent and completed", async () => {
    const f = botFixture();
    const bot = await f.create();
    const board = f.service.runs.items;
    const provider = vi.fn(async () => reply("OK"));
    vi.stubGlobal("fetch", provider);
    const first = await f.service.runs.dispatch(
      f.session,
      board.create(f.session, bot.id, "chat", "Scope"),
      "First",
    );
    await f.service.runs.dispatch(f.session, first, "Pending", true);
    await f.command({
      kind: "save",
      input: { id: bot.id, expectedRevision: 1, draft: { ...bot, soul: "New scope" } },
    });
    const held = await f.settle(first);
    const next = await f.service.runs.dispatch(f.session, held, "Current scope");
    const final = await f.settle(next);
    expect(final).toMatchObject({ status: "needs_you", pending: ["Pending"] });
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it("does not resend or mark success after uncertain acceptance across restart", async () => {
    const f = botFixture();
    const bot = await f.create();
    const board = f.service.runs.items;
    const provider = vi.fn(async () => reply("Only once"));
    vi.stubGlobal("fetch", provider);
    const item = await f.service.runs.dispatch(
      f.session,
      board.create(f.session, bot.id, "task", "Test"),
      "Run",
    );
    if (!item.runId) throw new Error("Missing run");
    await f.internal.runPromises.get(item.runId);
    vi.spyOn(f.runtime, "findAcceptedRunId").mockReturnValue(null);
    f.restart().runs.reconcile();
    f.restart().runs.reconcile();
    expect(board.read(f.session, item.id)).toMatchObject({ status: "needs_you", runId: null });
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it("leaves only the originating thread and checks live sender, bot, profile and session permission on return", async () => {
    const f = botFixture();
    const bot = await f.create();
    const bridge = f.service.automations;
    const rule = bridge.save(f.session, {
      name: "Review",
      source: "slack",
      botId: bot.id,
      schedule: "",
      timezone: "",
      prompt: "Reply",
      workspace: "W",
      owner: "U",
      members: [],
      event: "message",
      enabled: true,
    });
    const event = {
      workspace: "W",
      sender: "U",
      source: "slack",
      event: "message",
      eventId: "1",
      thread: "T",
      text: "Please leave",
    };
    const provider = vi
      .fn(async () => reply("Resumed"))
      .mockResolvedValueOnce(reply('BOT_REPLY {"leaveThread":true}'));
    vi.stubGlobal("fetch", provider);
    const send = async (eventId: string, thread: string, wake?: string) => {
      const receipt = await bridge.event(rule.id, {
        ...event,
        eventId,
        thread,
        ...(wake ? { wake } : {}),
      });
      return f.settle(f.service.runs.items.read(f.session, receipt.itemId));
    };
    const left = await send("1", "T");
    expect(bridge.reply(rule.id, left.id)).toMatchObject({
      leaveThread: true,
      text: null,
      thread: "T",
    });
    await expect(send("2", "T")).rejects.toThrow("BOT_LEFT_THREAD");
    await expect(send("3", "T", "direct")).rejects.toThrow("BOT_LEFT_THREAD");
    const other = await send("4", "other");
    expect(bridge.reply(rule.id, other.id)).toMatchObject({ text: "Resumed", thread: "other" });
    const resumed = await send("5", "T", "mention");
    if (!resumed.sessionId) throw new Error("No thread");
    expect(bridge.reply(rule.id, resumed.id)).toMatchObject({ text: "Resumed", thread: "T" });
    f.repository.updateSession(resumed.sessionId, { permissionMode: "full_access" });
    expect(() => bridge.reply(rule.id, resumed.id)).toThrow("BOT_SEAT_UNAVAILABLE");
    const profile = f.repository.getAgentProfile(bot.agentProfileId);
    if (!profile) throw new Error("No profile");
    f.repository.saveAgentProfile({ ...profile, readOnly: false });
    expect(() => bridge.reply(rule.id, other.id)).toThrow("BOT_EVENT_DENIED");
    f.repository.saveAgentProfile(profile);
    await f.command({
      kind: "save",
      input: { id: bot.id, expectedRevision: 1, draft: { ...bot, soul: "Other purpose" } },
    });
    expect(() => bridge.reply(rule.id, other.id)).toThrow("BOT_EVENT_DENIED");
    expect(provider).toHaveBeenCalledTimes(3);
  });
  it("cancels the accepted run and clears follow-ups before restart reconciliation", async () => {
    const f = botFixture();
    const bot = await f.create();
    const item = f.service.runs.items.create(f.session, bot.id, "task", "Cancel me");
    const entered = deferred<boolean>();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (_url: unknown, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(init.signal?.reason ?? new Error("aborted")),
              { once: true },
            );
            entered.resolve(true);
          }),
      ),
    );
    const launch = await f.service.runs.dispatch(f.session, item, "First");
    await entered.promise;
    const queued = await f.service.runs.dispatch(f.session, launch, "Later", true);
    expect(queued.pending).toEqual(["Later"]);
    await f.command({
      kind: "change",
      id: queued.id,
      revision: queued.revision,
      change: { action: "stop" },
    });
    const stopped = await f.settle(queued);
    expect(stopped.pending).toEqual([]);
    expect(stopped.status).toBe("canceled");
    expect(stopped.activity.at(-1)?.kind).toBe("stopped");
  });
  it("runs two independent chats concurrently, leaves queued text pending across a changed bot revision", async () => {
    const f = botFixture();
    const bot = await f.create();
    const board = f.service.runs.items;
    const result = deferred<boolean>();
    const provider = vi.fn(async () => {
      await result.promise;
      return reply("Joined");
    });
    vi.stubGlobal("fetch", provider);
    const [first, second] = await Promise.all(
      ["A", "B"].map((title) =>
        f.service.runs.dispatch(f.session, board.create(f.session, bot.id, "chat", title), title),
      ),
    );
    if (!first || !second) throw new Error("Expected two launches");
    expect(first.sessionId).not.toBe(second.sessionId);
    await f.service.runs.dispatch(f.session, first, "Review this follow-up", true);
    await f.command({
      kind: "save",
      input: { id: bot.id, expectedRevision: 1, draft: { ...bot, memory: "edited" } },
    });
    result.resolve(true);
    const [a, b] = await Promise.all([f.settle(first), f.settle(second)]);
    expect(a).toMatchObject({ status: "needs_you", pending: ["Review this follow-up"] });
    expect(b).toMatchObject({ status: "done", pending: [] });
    expect(provider).toHaveBeenCalledTimes(2);
  });
  it("enforces first-choice wins, a closed thread, explicit wake and revocation on the isolated Slack adapter", async () => {
    const f = botFixture();
    const bot = await f.create();
    const api = f.service.automations;
    const rule = api.save(f.session, {
      name: "Ask",
      source: "slack",
      botId: bot.id,
      schedule: "",
      timezone: "",
      prompt: "Ask a question",
      workspace: "W",
      owner: "U",
      members: ["U2"],
      event: "message",
      enabled: true,
    });
    const event = {
      eventId: "1",
      workspace: "W",
      event: "message",
      source: "slack",
      sender: "U",
      thread: "thread-1",
      text: "Hello",
    };
    const provider = vi
      .fn(async () => reply("Handled"))
      .mockResolvedValueOnce(
        reply("BOT_REPLY " + JSON.stringify({ text: "Proceed?", choices: ["Yes", "No"] })),
      );
    vi.stubGlobal("fetch", provider);
    const send = async (data: typeof event & { choiceOf?: string; wake?: string }) => {
      const receipt = await api.event(rule.id, data);
      return f.settle(f.service.runs.items.read(f.session, receipt.itemId));
    };
    const first = await send(event);
    expect(api.reply(rule.id, first.id)).toMatchObject({
      text: "Proceed?",
      choices: ["Yes", "No"],
    });
    const choice = { ...event, choiceOf: first.id, eventId: "2", text: "Yes" };
    const answered = await send(choice);
    await expect(
      api.event(rule.id, { ...choice, eventId: "3", text: "No", sender: "U2" }),
    ).rejects.toThrow("BOT_CHOICE_CLOSED");
    await f.command({
      kind: "change",
      id: answered.id,
      revision: answered.revision,
      change: { action: "close", value: true },
    });
    await expect(api.event(rule.id, { ...event, eventId: "4" })).rejects.toThrow("BOT_LEFT_THREAD");
    const last = await send({ ...event, eventId: "5", wake: "mention" });
    api.save(f.session, { ...rule, members: [] }, rule.id, rule.revision);
    expect(() => api.reply(rule.id, last.id)).toThrow("DENIED");
    expect(provider).toHaveBeenCalledTimes(3);
  });
  it("keeps suggested changes pending, accepts each once and creates a disabled automation, draft bot, memory and task", async () => {
    const f = botFixture();
    const bot = await f.create();
    const item = f.service.runs.items.create(f.session, bot.id, "task", "Draft a plan");
    const proposals = [
      { kind: "memory", fact: "Cite evidence" },
      { kind: "bot", name: "New reviewer", soul: "Verify results" },
      { kind: "schedule", name: "Weekdays", schedule: "0 9 * * 1-5", prompt: "Check items" },
      {
        kind: "task",
        title: "Review",
        why: "Blocker",
        ask: "Review the work",
        link: "https://github.com/example/repo/pull/1/files",
      },
      {
        kind: "task",
        title: "Duplicate",
        why: "Blocker",
        ask: "Review",
        link: "https://github.com/example/repo/pull/1",
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        reply(
          "BOT_REVIEW\n" +
            JSON.stringify({
              message: "Need your decision",
              question: { text: "Ready?", options: ["Yes", "No"], recommended: 0 },
              suggestions: proposals,
            }),
        ),
      ),
    );
    let pending = await f.settle(await f.service.runs.dispatch(f.session, item, "Plan"));
    expect(pending.suggestions).toHaveLength(4);
    expect(pending.status).toBe("needs_you");
    expect(pending.question?.recommended).toBe(0);
    expect(f.teams.bots.list(f.session)).toHaveLength(1);
    expect(f.teams.bots.get(f.session, bot.id).memory).not.toContain("Cite evidence");
    for (const suggestion of pending.suggestions) {
      const action = {
        kind: "change",
        id: item.id,
        revision: pending.revision,
        change: { action: "review", id: suggestion.id, accept: true },
      } as const;
      const result = await f.command(action);
      await expect(f.command(action)).rejects.toThrow("CONFLICT");
      if (!result.item) throw new Error("Missing item");
      pending = result.item;
    }
    expect(pending.suggestions).toHaveLength(0);
    expect(f.teams.bots.get(f.session, bot.id).memory).toContain("Cite evidence");
    expect(
      f.teams.bots.list(f.session).find((entry) => entry.name === "New reviewer")?.paused,
    ).toBe(true);
    expect(f.service.automations.list(f.session, bot.id)[0]).toMatchObject({
      name: "Weekdays",
      enabled: false,
    });
    expect(
      f.service.runs.items.list(f.session).find((row) => row.title === "Review"),
    ).toMatchObject({ status: "planned", runId: null });
  });
  it("claims a one-shot slot just once, omits tools and workspace for automatic turns and refuses ordinary direct dispatch", async () => {
    const f = botFixture();
    const bot = await f.create();
    const store = f.service.automations;
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    const rule: BotTriggerInput = {
      name: "One time",
      botId: bot.id,
      prompt: "Check",
      enabled: true,
      schedule: "once:" + new Date(start + 60000).toISOString(),
      timezone: "UTC",
      source: "schedule",
      owner: "",
      workspace: "",
      event: "",
      members: [],
    };
    store.save(f.session, rule);
    const fetch = vi.fn(async () => reply("NO_REPLY"));
    vi.stubGlobal("fetch", fetch);
    await store.tick();
    expect(fetch).not.toHaveBeenCalled();
    clock.mockReturnValue(start + 61000);
    await Promise.all([store.tick(), store.tick()]);
    clock.mockRestore();
    const row = f.service.runs.items.list(f.session)[0];
    if (!row?.sessionId) throw new Error("Expected an automation");
    const done = await f.settle(f.service.runs.items.read(f.session, row.id));
    expect(done).toMatchObject({ seen: true, status: "done" });
    expect(done.activity.at(-1)?.text).toBe("");
    const bound = f.repository.getSession(row.sessionId);
    expect(await f.realTools(bound, { toolCalls: true })).toEqual([]);
    expect(await f.realRuntimeContext(bound, { modelId: "fixture" }, "isolated", [])).toContain(
      "No host or workspace tools",
    );
    expect(f.repository.getSession(row.sessionId)).toMatchObject({
      permissionMode: "request_approval",
      workspacePath: null,
      systemPrompt: "",
    });
    await expect(
      f.chat.send({ sessionId: row.sessionId, text: "Unrelated request" }),
    ).rejects.toThrow("BOT_AUTOMATION");
    await f.restart().automations.tick();
    expect(store.list(f.session, bot.id)[0]).toMatchObject({ nextAt: null, enabled: false });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("tidies duplicate facts locally while preserving code fences and the previous memory revision", async () => {
    const f = botFixture();
    const bot = await f.create();
    const memory = ["- line", "- line", "~~~", "- line", "~~~"].join("\n");
    await f.command({
      kind: "save",
      input: { id: bot.id, expectedRevision: 1, draft: { ...bot, memory } },
    });
    const store = f.service.automations;
    const rule = store.save(f.session, {
      name: "Tidy",
      botId: bot.id,
      prompt: "Local",
      enabled: true,
      schedule: "0 3 * * 1",
      timezone: "Asia/Shanghai",
      source: "tidy",
      owner: "",
      workspace: "",
      event: "",
      members: [],
    });
    const result = await store.run(f.session, rule.id, rule.revision);
    expect(result).toMatchObject({ status: "done", runId: null });
    expect(f.teams.bots.get(f.session, bot.id).memory).toBe("- line\n~~~\n- line\n~~~");
    expect(f.teams.bots.history(f.session, bot.id)[0]?.memory).toBe(memory);
  });
  it("imports only selected text with redaction and exports no grants or memory by default", async () => {
    const f = botFixture();
    const bot = await f.create();
    const exported = (await f.command({ kind: "export", id: bot.id, includeMemory: false }))
      .exported;
    expect(exported).not.toContain("MY_PRIVATE_MEMORY");
    expect(exported).not.toContain("agentProfileId");
    const result = await f.command({
      kind: "import",
      files: [
        { name: "IDENTITY.md", content: "- **Name:** Blue" },
        { name: "SOUL.md", content: "Read only\nBearer fixture-key-placeholder" },
        { name: "MEMORY.md", content: "- Fact" },
      ],
    });
    expect(result.imported).toEqual({
      name: "Blue",
      soul: "Read only\nBearer [REDACTED]",
      memory: "- Fact",
    });
    await expect(
      f.command({ kind: "import", files: [{ name: "config.yaml", content: "skip" }] }),
    ).rejects.toThrow("BOT_IMPORT_TEXT_ONLY");
  });
  it("paginates and atomically archives a batch, preserves activity after compaction, and respects stale revisions", async () => {
    const f = botFixture();
    const bot = await f.create();
    const board = f.service.runs.items;
    for (let i = 0; i < 55; i++) board.create(f.session, bot.id, "task", "Work " + i);
    const rows = (await f.command({ kind: "items", botId: bot.id })).items ?? [];
    expect(rows).toHaveLength(50);
    const first = rows[0];
    if (!first) throw new Error("Missing row");
    const batch = { kind: "batch", items: rows, action: "close", value: true } as const;
    await f.command(batch);
    expect((await f.command({ kind: "items", filter: "open" })).total).toBe(5);
    await expect(f.command(batch)).rejects.toThrow("CONFLICT");
    let item = board.read(f.session, first.id);
    item = board.edit(f.session, item, { action: "close", value: false });
    for (let i = 0; i < 106; i++)
      item = board.edit(f.session, item, { action: "comment", text: "Message " + i });
    const archived = (await f.command({ kind: "archive", id: item.id })).older;
    expect(archived?.[0]?.kind).toBe("made");
    expect(archived?.length).toBe(50);
    expect(item.activity.at(-1)?.text).toBe("Message 105");
    expect(() => board.edit(f.session, item, { action: "snooze", until: Date.now() - 1 })).toThrow(
      "BOT_SNOOZE_INVALID",
    );
  });
  it("runs the home chat, restores the accepted job without replay and continues after a question", async () => {
    const f = botFixture();
    const bot = await f.create();
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      expect(wireText(wire(init))).toContain("MY_PRIVATE_MEMORY");
      return reply("Durable result");
    });
    vi.stubGlobal("fetch", fetch);
    const home = {
      kind: "create",
      botId: bot.id,
      type: "home",
      title: "Home",
      description: "",
      doneMeans: "",
    } as const;
    const item = (await f.command(home)).item;
    if (!item) throw new Error("Missing home");
    expect((await f.command(home)).item?.id).toBe(item.id);
    const launch = await f.command({
      kind: "change",
      id: item.id,
      revision: item.revision,
      change: { action: "send", text: "Read the brief" },
    });
    const result = await f.settle(launch.item);
    expect(result).toMatchObject({ status: "done", runId: null, seen: false });
    expect(result.homeStarted).toBe(true);
    expect(f.teams.getSessionSelection(result.sessionId ?? "").botSourceId).toBe(f.session.id);
    expect(wireText(wire(fetch.mock.calls[0]?.[1]))).toContain("First home conversation");
    expect(result.activity.at(-1)).toMatchObject({ kind: "reply", text: "Durable result" });
    expect(result.sessionId).not.toBe(f.session.id);
    expect(fetch).toHaveBeenCalledTimes(1);
    await expect(f.service.command(result.sessionId ?? "", { kind: "list" })).rejects.toThrow(
      "BOT_HOME_REQUIRED",
    );
    const question = (
      await f.command({
        kind: "change",
        id: item.id,
        revision: result.revision,
        change: { action: "ask", text: "Where?", options: ["Here", "There"] },
      })
    ).item;
    if (!question) throw new Error("Expected a question");
    await expect(
      f.command({
        kind: "change",
        id: item.id,
        revision: result.revision,
        change: { action: "close", value: true },
      }),
    ).rejects.toThrow("CONFLICT");
    const answer = await f.command({
      kind: "change",
      id: item.id,
      revision: question.revision,
      change: { action: "answer", text: "Here" },
    });
    expect((await f.settle(answer.item)).sessionId).toBe(result.sessionId);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("loads the complete template catalog with disabled triggers, checks revisions and isolates ChatAgent and unrelated workspaces", async () => {
    const f = botFixture();
    expect(BOT_TEMPLATES).toHaveLength(24);
    for (const template of BOT_TEMPLATES) {
      const saved = await f.command({
        kind: "save",
        input: {
          draft: {
            ...newTeamBot("fixture-reviewer"),
            name: template.name,
            templateId: template.id,
          },
        },
      });
      if (!saved.bot) throw new Error("Missing template bot");
      const rules = (await f.command({ kind: "triggers", botId: saved.bot.id })).triggers;
      expect(rules).toHaveLength(template.schedules.length + template.events.length);
      expect(rules?.every((rule) => !rule.enabled)).toBe(true);
    }
    const bot = await f.create();
    await f.command({
      kind: "save",
      input: { id: bot.id, expectedRevision: 1, draft: { ...bot, memory: "New memory" } },
    });
    expect((await f.command({ kind: "get", id: bot.id })).history?.[0]?.memory).toBe(bot.memory);
    await expect(
      f.command({ kind: "save", input: { id: bot.id, expectedRevision: 1, draft: bot } }),
    ).rejects.toThrow("CONFLICT");
    expect(() => f.teams.bots.get({ ...f.session, id: "outside" }, bot.id)).toThrow("BOT_SCOPE");
    expect(() => f.teams.bots.list({ ...f.session, agentMode: "chat" })).toThrow("BOT_SCOPE");
    expect(() => f.teams.bots.get({ ...f.session, agentMode: "work" }, bot.id)).toThrow(
      "BOT_SCOPE",
    );
  });
  it("checks sender, role, source and workspace before accepting and deduplicating connector events", async () => {
    const f = botFixture();
    const bot = await f.create();
    const rule: BotTriggerInput = {
      botId: bot.id,
      enabled: true,
      name: "Triage",
      prompt: "Summarize",
      source: "slack",
      workspace: "W1",
      event: "mention",
      owner: "U1",
      members: ["&admins"],
      sharedAccountIds: ["account-1"],
      schedule: "",
      timezone: "",
    };
    const trigger = (await f.command({ kind: "triggerSave", input: rule })).triggers?.[0];
    if (!trigger) throw new Error("No trigger");
    const event = {
      eventId: "E1",
      workspace: "W1",
      event: "mention",
      source: "slack",
      sender: "U2",
      thread: "T1",
      roles: ["&admins"],
      text: "Request",
    };
    for (const change of [
      { roles: [] },
      { roles: ["U1"] },
      { sender: "&admins" },
      { workspace: "W2" },
      { source: "github" },
      { event: "dm" },
    ]) {
      await expect(
        f.service.automations.event(trigger.id, { ...event, ...change }),
      ).rejects.toThrow("DENIED");
    }
    const bodies: WireBody[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        bodies.push(wire(init));
        return reply("Handled");
      }),
    );
    const receipt = await f.service.automations.event(trigger.id, event);
    expect((await f.restart().automations.event(trigger.id, event)).duplicate).toBe(true);
    for (const change of [
      { sender: "U1" },
      { thread: "other" },
      { roles: [], linkedAccountIds: ["account-2"] },
    ]) {
      await expect(
        f.restart().automations.event(trigger.id, { ...event, ...change }),
      ).rejects.toThrow("DENIED");
    }
    await f.settle(f.service.runs.items.read(f.session, receipt.itemId));
    expect(bodies).toHaveLength(1);
    expect(wireText(bodies[0] ?? {})).not.toContain("MY_PRIVATE_MEMORY");
    expect(f.service.automations.reply(trigger.id, receipt.itemId)).toMatchObject({
      thread: "T1",
      eventId: "E1",
      text: "Handled",
    });
    const shared = await f.restart().automations.event(trigger.id, {
      ...event,
      eventId: "E2",
      roles: [],
      linkedAccountIds: ["account-1"],
    });
    await f.settle(f.service.runs.items.read(f.session, shared.itemId));
    expect(f.restart().automations.reply(trigger.id, shared.itemId)).toMatchObject({
      thread: "T1",
      text: "Handled",
    });
    expect((await f.command({ kind: "items", query: "slack · W1", filter: "done" })).total).toBe(2);
    expect((await f.command({ kind: "items", query: "Handled" })).total).toBe(2);
    expect((await f.command({ kind: "items", query: "#2" })).items?.[0]?.id).toBe(shared.itemId);
    await f.command({ kind: "triggerRemove", id: trigger.id, revision: trigger.revision });
    expect(() => f.service.automations.reply(trigger.id, receipt.itemId)).toThrow("DENIED");
  });
});

describe("Agent Team execution", () => {
  it("dispatches an addressed Bot with its own soul, memory and scoped skills, then joins its saved result", async () => {
    const f = fixture();
    const bot = f.teams.bots.save(f.session, {
      draft: {
        ...newTeamBot("fixture-worker"),
        name: "Atlas",
        soul: "# Atlas\n\nINTERNAL_SOUL",
        memory: "- VERIFIED_MEMORY",
        templateId: "issue-triage",
      },
    });
    const team = f.teams.save(
      {
        ...f.team,
        expectedRevision: f.team.revision,
        members: f.team.members.map((m, i) => (i === 0 ? { ...m, botId: bot.id } : m)),
      },
      f.session,
    );
    const bodies: WireBody[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        bodies.push(body);
        return reply(
          isTeamMemberWire(body)
            ? "BOT_EVIDENCE"
            : wireText(body).includes("BOT_EVIDENCE")
              ? "LEAD_RECEIVED"
              : "Collecting results",
        );
      }),
    );
    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "@Atlas investigate this issue",
    });
    await f.internal.runPromises.get(accepted.runId);
    expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
    const record = f.teams.getRunRecord(accepted.runId);
    expect(record?.snapshot.teamId).toBe(team.id);
    expect(record?.members).toHaveLength(1);
    expect(record?.members[0]?.status).toBe("completed");
    const botWire = wireText(bodies.find(isTeamMemberWire) ?? {});
    expect(botWire).toContain("INTERNAL_SOUL");
    expect(botWire).toContain("VERIFIED_MEMORY");
    expect(botWire).toContain("Triaging an issue");
    expect(
      bodies
        .filter((b) => !isTeamMemberWire(b))
        .some((b) => wireText(b).includes("VERIFIED_MEMORY")),
    ).toBe(false);
    expect(f.repository.getAssistantFinalOutput(f.session.id, 1000).output).toContain(
      "LEAD_RECEIVED",
    );
    expect(f.executionEvidenceStore.listTeamMemberBindings(accepted.runId)[0]?.state).toBe(
      "settled",
    );
  });
  it("executes existing primary and subagent members then forces the lead to synthesize both authoritative results", async () => {
    const f = fixture();
    const goal = f.goalService.createUserGoal({
      sessionId: f.session.id,
      objective: "Deliver a synthesized result from every Agent Team member.",
      constraints: [],
      acceptanceCriteria: [
        {
          statement: "The final assistant response contains the synthesized team result.",
          verifierKind: "response_only",
          specJson: {},
          mandatory: true,
        },
      ],
      budget: {},
    });
    let leaderRequests = 0;
    const bodies: WireBody[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        bodies.push(body);
        assertToolPairs(body);
        const text = wireText(body);
        if (isTeamMemberWire(body)) {
          if (text.includes("MEMBER_IMPLEMENTATION")) return reply("IMPLEMENTATION_RESULT_REAL");
          if (text.includes("MEMBER_REVIEW")) return reply("REVIEW_RESULT_REAL");
        }
        leaderRequests += 1;
        if (leaderRequests === 1) return reply("I will integrate the team results.");
        const input = JSON.stringify(body.input);
        expect(input).toContain("IMPLEMENTATION_RESULT_REAL");
        expect(input).toContain("REVIEW_RESULT_REAL");
        return reply("COMBINED_AUTHORITATIVE_ANSWER");
      }),
    );
    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Complete this goal as a team.",
      goalId: goal.goal.id,
      idempotencyKey: "team-exactly-once",
    });
    await f.internal.runPromises.get(accepted.runId);
    expect(leaderRequests).toBeGreaterThanOrEqual(2);
    expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
    const record = f.teams.getRunRecord(accepted.runId);
    expect(record?.members).toHaveLength(2);
    expect(
      record?.members.every(
        (member) => member.status === "completed" && member.childSessionId && member.childRunId,
      ),
    ).toBe(true);
    for (const member of record?.members ?? []) {
      const child = f.repository.getSession(member.childSessionId ?? "");
      expect(child).toMatchObject({
        parentSessionId: f.session.id,
        permissionMode: "request_approval",
        executionMode: "host",
        patchOnly: true,
      });
      expect(f.repository.getSetting(`scheduler.parentRun.${member.childRunId}`)).toMatchObject({
        parentRunId: accepted.runId,
        kind: "team",
      });
    }
    expect(f.repository.getSetting(`scheduler.children.${accepted.runId}`)).toMatchObject({
      total: 2,
    });
    const bindings = f.executionEvidenceStore.listTeamMemberBindings(accepted.runId);
    expect(bindings).toHaveLength(record?.members.length ?? 0);
    expect(new Set(bindings.map((binding) => binding.callId)).size).toBe(bindings.length);
    for (const binding of bindings) {
      const member = record?.members.find((entry) => entry.memberId === binding.memberId);
      expect(member).toBeDefined();
      expect(binding).toMatchObject({
        parentSessionId: f.session.id,
        teamId: f.team.id,
        teamRevision: f.team.revision,
        state: "settled",
        childSessionId: member?.childSessionId,
        childRunId: member?.childRunId,
        result: {
          outcome: "completed",
          resultRef: member?.childRunId
            ? `child-run:${member.childRunId}`
            : member?.childSessionId
              ? `child-session:${member.childSessionId}`
              : null,
        },
      });
      expect(binding.callId).not.toBe("");
      expect(binding.dispatchAttemptId).not.toBe("");
      expect(binding.spawnInputSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(binding.spawnCallMessageId).not.toBeNull();
      expect(binding.spawnResultMessageId).not.toBeNull();
      expect(binding.resultMessageId).not.toBeNull();
    }
    expect(f.repository.getAssistantFinalOutput(f.session.id, 10_000).output).toContain(
      "COMBINED_AUTHORITATIVE_ANSWER",
    );
    expect(f.completionDecisionService.getByRuntimeRunId(accepted.runId)).toMatchObject({
      deliveryStatus: "delivered",
      reasonCode: "VERIFIED",
      evidenceSnapshot: {
        criteria: [
          expect.objectContaining({
            criterionId: goal.acceptanceCriteria[0]?.id,
            covered: true,
          }),
        ],
        teams: expect.arrayContaining([
          expect.objectContaining({
            state: "settled",
            outcome: "completed",
            issue: null,
          }),
        ]),
      },
    });
    expect(
      f.events.some((event) => event.type === "run_completed" && event.runId === accepted.runId),
    ).toBe(true);
    expect(f.repository.getSession(f.session.id)?.status).toBe("idle");
    const requestsBeforeRetry = bodies.length;
    expect(
      await f.chat.send({
        sessionId: f.session.id,
        text: "Complete this goal as a team.",
        goalId: goal.goal.id,
        idempotencyKey: "team-exactly-once",
      }),
    ).toEqual(accepted);
    expect(bodies).toHaveLength(requestsBeforeRetry);
    expect(f.executionEvidenceStore.listTeamMemberBindings(accepted.runId)).toEqual(bindings);
    expect(f.internal.activeSubagents).toBe(0);
    expect(f.internal.managedCollaborators.size).toBe(0);
  });

  it("defers a no-Goal leader answer until every member result is joined", async () => {
    const f = fixture();
    let leaderRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        const text = wireText(body);
        if (isTeamMemberWire(body)) {
          if (text.includes("MEMBER_IMPLEMENTATION")) return reply("NO_GOAL_IMPLEMENTATION_RESULT");
          if (text.includes("MEMBER_REVIEW")) return reply("NO_GOAL_REVIEW_RESULT");
        }
        leaderRequests += 1;
        if (leaderRequests === 1) return reply("PRELIMINARY_NO_GOAL_LEADER_TEXT");
        const input = JSON.stringify(body.input);
        expect(input).toContain("NO_GOAL_IMPLEMENTATION_RESULT");
        expect(input).toContain("NO_GOAL_REVIEW_RESULT");
        return reply("POST_JOIN_NO_GOAL_SYNTHESIS");
      }),
    );

    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Run this ordinary team turn without creating a Goal.",
    });
    await f.internal.runPromises.get(accepted.runId);

    expect(leaderRequests).toBeGreaterThanOrEqual(2);
    expect(f.repository.getAssistantFinalOutput(f.session.id, 10_000).output.trim()).toBe(
      "POST_JOIN_NO_GOAL_SYNTHESIS",
    );
    expect(JSON.stringify(f.repository.getMessages(f.session.id))).not.toContain(
      "PRELIMINARY_NO_GOAL_LEADER_TEXT",
    );
    expect(JSON.stringify(f.events)).not.toContain("PRELIMINARY_NO_GOAL_LEADER_TEXT");
  });

  it("discards deferred leader text when a team run is interrupted during final join", async () => {
    const f = fixture({ limit: 1 });
    let leaderRequests = 0;
    const leaderStarted = deferred<void>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        if (isTeamMemberWire(body))
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(init.signal?.reason ?? new Error("aborted")),
              { once: true },
            );
          });
        leaderRequests += 1;
        leaderStarted.resolve();
        return reply("PRELIMINARY_INTERRUPTED_TEAM_TEXT");
      }),
    );

    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Interrupt before the team result can be synthesized.",
    });
    await leaderStarted.promise;
    await vi.waitFor(() => expect(f.internal.subagentWaiters).toHaveLength(1));
    expect(leaderRequests).toBe(1);
    f.chat.stop(f.session.id);
    await f.internal.runPromises.get(accepted.runId);

    expect(f.runtime.getRun(accepted.runId).status).toBe("interrupted");
    expect(JSON.stringify(f.repository.getMessages(f.session.id))).not.toContain(
      "PRELIMINARY_INTERRUPTED_TEAM_TEXT",
    );
    expect(JSON.stringify(f.events)).not.toContain("PRELIMINARY_INTERRUPTED_TEAM_TEXT");
  });

  it("freezes team rules before workspace synchronization awaits and applies edits to the next turn", async () => {
    const entered = deferred<void>();
    const continuePreparation = deferred<void>();
    let first = true;
    const f = fixture({
      syncWorkspace: async () => {
        if (first) {
          first = false;
          entered.resolve();
          await continuePreparation.promise;
        }
      },
    });
    const seen: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        seen.push(wireText(body));
        return reply("Done with evidence.");
      }),
    );
    const sending = f.chat.send({ sessionId: f.session.id, text: "Prepare the first turn." });
    await entered.promise;
    f.teams.save({ ...f.team, rules: "TEAM_RULE_LATER" });
    continuePreparation.resolve();
    const firstRun = await sending;
    await f.internal.runPromises.get(firstRun.runId);
    expect(f.teams.getRunRecord(firstRun.runId)?.snapshot.rules).toBe("TEAM_RULE_INITIAL");
    expect(
      seen
        .filter((text) => text.includes("[AGENT_TEAM"))
        .every((text) => text.includes("TEAM_RULE_INITIAL") && !text.includes("TEAM_RULE_LATER")),
    ).toBe(true);
    const secondRun = await f.chat.send({
      sessionId: f.session.id,
      text: "Prepare the next turn.",
    });
    await f.internal.runPromises.get(secondRun.runId);
    expect(f.teams.getRunRecord(secondRun.runId)?.snapshot.rules).toBe("TEAM_RULE_LATER");
  });

  it("freezes global and profile models during send preparation and applies edits next turn", async () => {
    const entered = deferred<void>();
    const proceed = deferred<void>();
    let first = true;
    const f = fixture({
      syncWorkspace: async () => {
        if (first) {
          first = false;
          entered.resolve();
          await proceed.promise;
        }
      },
    });
    if (!f.session.providerId) throw new Error("Missing fixture provider.");
    const globalA = insertFixtureModel(f.repository, f.session.providerId, "preparation-global-a");
    const globalB = insertFixtureModel(f.repository, f.session.providerId, "preparation-global-b");
    const reviewA = insertFixtureModel(f.repository, f.session.providerId, "preparation-review-a");
    const reviewB = insertFixtureModel(f.repository, f.session.providerId, "preparation-review-b");
    const reviewer = f.repository.getAgentProfile("fixture-reviewer");
    if (!reviewer) throw new Error("Missing reviewer.");
    f.repository.saveAgentProfile({ ...reviewer, modelId: reviewA.id });
    f.repository.setSetting("subagents.modelOverride", { enabled: true, modelId: globalA.id });
    const bodies: WireBody[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        bodies.push(wire(init));
        return reply("Team result with evidence.");
      }),
    );

    const sending = f.chat.send({ sessionId: f.session.id, text: "Run the first team turn." });
    await entered.promise;
    f.repository.setSetting("subagents.modelOverride", { enabled: true, modelId: globalB.id });
    f.repository.saveAgentProfile({ ...reviewer, name: "Updated reviewer", modelId: reviewB.id });
    proceed.resolve();
    const firstRun = await sending;
    await f.internal.runPromises.get(firstRun.runId);
    const firstSnapshot = f.teams.getRunRecord(firstRun.runId)?.snapshot;
    expect(
      firstSnapshot?.members.find((member) => member.agentProfileId === "fixture-worker"),
    ).toMatchObject({ modelId: globalA.id });
    expect(
      firstSnapshot?.members.find((member) => member.agentProfileId === "fixture-reviewer"),
    ).toMatchObject({ modelId: reviewA.id, profileName: reviewer.name });
    expect(teamMemberBody(bodies, "MEMBER_IMPLEMENTATION")?.model).toBe("preparation-global-a");
    expect(teamMemberBody(bodies, "MEMBER_REVIEW")?.model).toBe("preparation-review-a");

    bodies.length = 0;
    const secondRun = await f.chat.send({ sessionId: f.session.id, text: "Run the next turn." });
    await f.internal.runPromises.get(secondRun.runId);
    const secondSnapshot = f.teams.getRunRecord(secondRun.runId)?.snapshot;
    expect(
      secondSnapshot?.members.find((member) => member.agentProfileId === "fixture-worker"),
    ).toMatchObject({ modelId: globalB.id });
    expect(
      secondSnapshot?.members.find((member) => member.agentProfileId === "fixture-reviewer"),
    ).toMatchObject({ modelId: reviewB.id, profileName: "Updated reviewer" });
    expect(teamMemberBody(bodies, "MEMBER_IMPLEMENTATION")?.model).toBe("preparation-global-b");
    expect(teamMemberBody(bodies, "MEMBER_REVIEW")?.model).toBe("preparation-review-b");
  });

  it.each(["disabled", "removed"] as const)(
    "fails closed without sending when the captured model is %s during preparation",
    async (action) => {
      const entered = deferred<void>();
      const proceed = deferred<void>();
      const f = fixture({
        syncWorkspace: async () => {
          entered.resolve();
          await proceed.promise;
        },
      });
      if (!f.session.providerId) throw new Error("Missing fixture provider.");
      const captured = insertFixtureModel(f.repository, f.session.providerId, `captured-${action}`);
      const replacement = insertFixtureModel(
        f.repository,
        f.session.providerId,
        `replacement-${action}`,
      );
      f.repository.setSetting("subagents.modelOverride", { enabled: true, modelId: captured.id });
      const fetch = vi.fn(async () => reply("Unexpected request."));
      vi.stubGlobal("fetch", fetch);
      const sending = f.chat.send({ sessionId: f.session.id, text: "Run the team." });
      await entered.promise;
      f.repository.setSetting("subagents.modelOverride", {
        enabled: true,
        modelId: replacement.id,
      });
      if (action === "disabled")
        f.database.prepare("update models set enabled = 0 where id = ?").run(captured.id);
      else f.repository.removeModel(captured.id);
      proceed.resolve();
      await expect(sending).rejects.toThrow("AGENT_TEAM_MODEL_UNAVAILABLE");
      expect(fetch).not.toHaveBeenCalled();
      expect(f.repository.listChildSessions(f.session.id)).toHaveLength(0);
    },
  );

  it("captures a queued team's current model at dispatch and keeps it during preparation", async () => {
    const entered = deferred<void>();
    const proceed = deferred<void>();
    let first = true;
    const f = fixture({
      syncWorkspace: async () => {
        if (first) {
          first = false;
          entered.resolve();
          await proceed.promise;
        }
      },
    });
    if (!f.session.providerId) throw new Error("Missing fixture provider.");
    const atQueue = insertFixtureModel(f.repository, f.session.providerId, "queued-model-a");
    const atDispatch = insertFixtureModel(f.repository, f.session.providerId, "queued-model-b");
    const duringPreparation = insertFixtureModel(
      f.repository,
      f.session.providerId,
      "queued-model-c",
    );
    let busy = true;
    const queue = new QueuedPromptService(f.repository, {
      isSessionBusy: () => busy,
      send: (input) => f.chat.sendQueuedPrompt(input),
    });
    f.repository.setSetting("subagents.modelOverride", { enabled: true, modelId: atQueue.id });
    const queued = queue.add({ sessionId: f.session.id, text: "Run the queued team turn." });
    f.repository.setSetting("subagents.modelOverride", { enabled: true, modelId: atDispatch.id });
    busy = false;
    const bodies: WireBody[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        bodies.push(wire(init));
        return reply("Queued team result.");
      }),
    );
    const dispatching = queue.continue(f.session.id, queued.id);
    await entered.promise;
    f.repository.setSetting("subagents.modelOverride", {
      enabled: true,
      modelId: duringPreparation.id,
    });
    proceed.resolve();
    const dispatched = await dispatching;
    await f.internal.runPromises.get(dispatched.runId);
    expect(f.teams.getRunRecord(dispatched.runId)?.snapshot.members[0]?.modelId).toBe(
      atDispatch.id,
    );
    expect(teamMemberBody(bodies, "MEMBER_IMPLEMENTATION")?.model).toBe("queued-model-b");
  });

  it.each([false, true])(
    "retains the global concurrency cap and settles cancelled children with batched activities: %s",
    async (batchActivities) => {
      const f = fixture({ limit: 1, batchActivities });
      const memberStarted = deferred<void>();
      let memberRequests = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: unknown, init?: RequestInit) => {
          const body = wire(init);
          if (!isTeamMemberWire(body)) return reply("Waiting for members.");
          memberRequests += 1;
          memberStarted.resolve();
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(init.signal?.reason ?? new Error("aborted")),
              { once: true },
            );
          });
        }),
      );
      const accepted = await f.chat.send({ sessionId: f.session.id, text: "Run until I cancel." });
      await memberStarted.promise;
      await vi.waitFor(() => expect(f.internal.subagentWaiters).toHaveLength(1));
      expect(memberRequests).toBe(1);
      f.chat.stop(f.session.id);
      await f.internal.runPromises.get(accepted.runId);
      expect(f.runtime.getRun(accepted.runId).status).toBe("interrupted");
      expect(
        f.database
          .prepare("select count(*) as count from chat_tool_dispatch_v1 where run_id = ?")
          .get(accepted.runId),
      ).toEqual({ count: 0 });
      const parts = f.repository.getMessages(f.session.id).flatMap((message) => message.parts);
      const spawnCallIds = new Set(
        parts.flatMap((part) =>
          part.type === "tool_call" && part.name === "spawn_subagent" ? [part.callId] : [],
        ),
      );
      const spawnResults = parts.flatMap((part) =>
        part.type === "tool_result" && spawnCallIds.has(part.callId) ? [part] : [],
      );
      expect(spawnResults).toHaveLength(f.team.members.length);
      for (const result of spawnResults)
        expect(result).toMatchObject({
          type: "tool_result",
          isError: false,
          outcome: {
            status: "success",
            effect: "confirmed",
            codes: ["SUBAGENT_DISPATCH_ACCEPTED"],
          },
        });
      expect(
        f.teams
          .getRunRecord(accepted.runId)
          ?.members.every((member) => member.status === "cancelled"),
      ).toBe(true);
      expect(f.internal.activeSubagents).toBe(0);
      expect(f.internal.subagentWaiters).toHaveLength(0);
      expect(f.internal.managedCollaborators.size).toBe(0);
      expect(memberRequests).toBe(1);
      const bindings = f.executionEvidenceStore.listTeamMemberBindings(accepted.runId);
      expect(bindings).toHaveLength(f.team.members.length);
      expect(
        bindings.every(
          (binding) =>
            binding.state === "cancelled" &&
            binding.result !== null &&
            typeof binding.result === "object" &&
            "outcome" in binding.result &&
            binding.result.outcome === "cancelled",
        ),
        JSON.stringify(
          bindings.map((binding) => ({
            memberId: binding.memberId,
            state: binding.state,
            result: binding.result,
          })),
        ),
      ).toBe(true);
    },
  );

  it("settles both active team members before publishing a stopped parent run", async () => {
    const f = fixture({ limit: 2, batchActivities: true });
    const bothStarted = deferred<void>();
    const leaderStarted = deferred<void>();
    let memberRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        if (!isTeamMemberWire(body)) {
          leaderStarted.resolve();
          return reply("Waiting for members.");
        }
        memberRequests += 1;
        if (memberRequests === 2) bothStarted.resolve();
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(init.signal?.reason ?? new Error("aborted")),
            { once: true },
          );
        });
      }),
    );
    const accepted = await f.chat.send({ sessionId: f.session.id, text: "Run until I cancel." });
    await bothStarted.promise;
    await leaderStarted.promise;
    expect(f.chat.stopRun(accepted.runId)).toBe(true);
    await f.internal.runPromises.get(accepted.runId);
    expect(f.runtime.getRun(accepted.runId).status).toBe("interrupted");
    expect(f.repository.latestSessionRun(f.session.id)).toMatchObject({
      runId: accepted.runId,
      status: "interrupted",
    });
    expect(f.repository.getSession(f.session.id)?.status).toBe("interrupted");
    expect(
      f.database
        .prepare(
          "select phase, reconciliation_state, intended_terminal_status from run_settlements where run_id = ?",
        )
        .get(accepted.runId),
    ).toEqual({
      phase: "queue_settled",
      reconciliation_state: "settled",
      intended_terminal_status: "interrupted",
    });
    const bindings = f.executionEvidenceStore.listTeamMemberBindings(accepted.runId);
    expect(bindings).toHaveLength(2);
    expect(bindings.every((binding) => binding.state === "cancelled")).toBe(true);
    for (const binding of bindings) {
      expect(binding.childRunId).toBeTruthy();
      expect(f.runtime.getRun(binding.childRunId ?? "").status).toBe("interrupted");
    }
    const terminalActivities = f.events.filter(
      (event) =>
        event.type === "activity" &&
        event.activity.runId === accepted.runId &&
        event.activity.toolName === "subagent" &&
        event.activity.status !== "running" &&
        event.activity.completedAt !== null,
    );
    expect(terminalActivities).toHaveLength(2);
    expect(f.internal.activeSubagents).toBe(0);
    expect(f.internal.subagentWaiters).toHaveLength(0);
    expect(f.internal.managedCollaborators.size).toBe(0);
  });

  it("keeps completed team dispatch receipts confirmed when cancellation follows child start", async () => {
    const f = fixture({ limit: 2, batchActivities: true });
    const bothStarted = deferred<void>();
    let memberRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        if (!isTeamMemberWire(body)) return reply("Waiting for members.");
        memberRequests += 1;
        if (memberRequests === 2) bothStarted.resolve();
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(init.signal?.reason ?? new Error("aborted")),
            { once: true },
          );
        });
      }),
    );

    const accepted = await f.chat.send({ sessionId: f.session.id, text: "Run until I cancel." });
    await bothStarted.promise;
    await vi.waitFor(() => expect(f.internal.activeSubagents).toBe(2));
    const bindingsBeforeStop = f.executionEvidenceStore.listTeamMemberBindings(accepted.runId);
    expect(bindingsBeforeStop).toHaveLength(2);
    expect(bindingsBeforeStop.every((binding) => binding.state === "child_started")).toBe(true);
    expect(bindingsBeforeStop.every((binding) => binding.childRunId)).toBe(true);
    expect(
      bindingsBeforeStop.map((binding) => f.runtime.getRun(binding.childRunId ?? "").status),
    ).toEqual(["running", "running"]);

    const stopped = f.chat.stopRun(accepted.runId);
    await f.internal.runPromises.get(accepted.runId);

    expect(stopped).toBe(true);
    expect(f.runtime.getRun(accepted.runId).status).toBe("interrupted");
    expect(
      f.database
        .prepare(
          "select phase, reconciliation_state, reconciliation_reason from run_settlements where run_id = ?",
        )
        .get(accepted.runId),
    ).toMatchObject({
      phase: "queue_settled",
      reconciliation_state: "settled",
      reconciliation_reason: null,
    });
    const parts = f.repository.getMessages(f.session.id).flatMap((message) => message.parts);
    const spawnCallIds = new Set(
      parts.flatMap((part) =>
        part.type === "tool_call" && part.name === "spawn_subagent" ? [part.callId] : [],
      ),
    );
    const spawnResults = parts.flatMap((part) =>
      part.type === "tool_result" && spawnCallIds.has(part.callId) ? [part] : [],
    );
    expect(spawnResults).toHaveLength(2);
    expect(spawnResults.map((part) => part.outcome?.status)).toEqual(["success", "success"]);
    expect(spawnResults.map((part) => part.outcome?.effect)).toEqual(["confirmed", "confirmed"]);
    expect(spawnResults[0]?.outcome?.codes).toContain("SUBAGENT_DISPATCH_ACCEPTED");
    expect(spawnResults[1]?.outcome?.codes).toContain("SUBAGENT_DISPATCH_ACCEPTED");
    expect(f.executionEvidenceStore.listTeamMemberBindings(accepted.runId)).toHaveLength(2);
    expect(f.internal.activeSubagents).toBe(0);
    expect(f.internal.managedCollaborators.size).toBe(0);
  });

  it("denies disallowed team dispatch without creating children or elevating the parent profile", async () => {
    const f = fixture();
    const goal = f.goalService.createUserGoal({
      sessionId: f.session.id,
      objective: "Report the team permission failure without claiming member delivery.",
      constraints: [],
      acceptanceCriteria: [
        {
          statement: "The final assistant response reports the blocked member dispatch.",
          verifierKind: "response_only",
          specJson: {},
          mandatory: true,
        },
      ],
      budget: {},
    });
    const profile = f.repository.getAgentProfile("fixture-lead");
    if (!profile) throw new Error("Missing fixture profile.");
    f.repository.saveAgentProfile({ ...profile, permissions: { spawn_subagent: "deny" } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply("Team members were not permitted; no work was delegated.")),
    );
    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Respect profile permissions.",
      goalId: goal.goal.id,
    });
    await f.internal.runPromises.get(accepted.runId);
    expect(f.repository.listChildSessions(f.session.id)).toHaveLength(0);
    expect(
      f.teams.getRunRecord(accepted.runId)?.members.every((member) => member.status === "failed"),
    ).toBe(true);
    expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
    const bindings = f.executionEvidenceStore.listTeamMemberBindings(accepted.runId);
    expect(bindings).toHaveLength(f.team.members.length);
    expect(
      bindings.every(
        (binding) =>
          binding.state === "failed" &&
          binding.childSessionId === null &&
          binding.childRunId === null &&
          binding.result !== null &&
          typeof binding.result === "object" &&
          "outcome" in binding.result &&
          binding.result.outcome === "failed",
      ),
    ).toBe(true);
    expect(f.completionDecisionService.getByRuntimeRunId(accepted.runId)).toMatchObject({
      runtimeStatus: "completed",
      deliveryStatus: "partial",
      reasonCode: "TEAM_FAILED",
      evidenceSnapshot: {
        criteria: [expect.objectContaining({ covered: true })],
        teams: expect.arrayContaining([
          expect.objectContaining({
            state: "failed",
            outcome: "failed",
            issue: expect.stringMatching(/not settled/i),
          }),
        ]),
      },
    });
    expect(
      f.events.some((event) => event.type === "run_completed" && event.runId === accepted.runId),
    ).toBe(false);
    expect(f.events).toContainEqual(
      expect.objectContaining({
        type: "run_failed",
        runId: accepted.runId,
        error: expect.stringContaining("COMPLETION_TEAM_FAILED"),
      }),
    );
    expect(f.repository.getSession(f.session.id)?.status).toBe("error");
  });

  it("marks an empty member output failed instead of settling it as completed", async () => {
    const f = fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        const text = wireText(body);
        if (isTeamMemberWire(body)) {
          if (text.includes("MEMBER_IMPLEMENTATION")) return reply("   ");
          if (text.includes("MEMBER_REVIEW")) return reply("NONEMPTY_REVIEW_RESULT");
        }
        return reply("SYNTHESIS_AFTER_EMPTY_MEMBER");
      }),
    );

    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Keep empty member output out of the successful team result.",
    });
    await f.internal.runPromises.get(accepted.runId);

    const record = f.teams.getRunRecord(accepted.runId);
    const implementation = record?.members.find(
      (member) => member.agentProfileId === "fixture-worker",
    );
    expect(implementation).toMatchObject({ status: "failed" });
    const bindings = f.executionEvidenceStore.listTeamMemberBindings(accepted.runId);
    const implementationBinding = bindings.find(
      (binding) => binding.memberId === implementation?.memberId,
    );
    expect(implementationBinding).toMatchObject({
      state: "failed",
      result: { outcome: "failed" },
    });
    expect(implementationBinding?.state).not.toBe("settled");
    expect(bindings.filter((binding) => binding.state === "settled")).toHaveLength(1);
  });

  it("keeps explicit member approval manual and creates no child when the user declines", async () => {
    const f = fixture();
    const profile = f.repository.getAgentProfile("fixture-lead");
    if (!profile) throw new Error("Missing fixture profile.");
    f.repository.saveAgentProfile({ ...profile, permissions: { spawn_subagent: "ask" } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply("The user declined the members; no delegated work ran.")),
    );
    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Ask before dispatching members.",
    });
    for (let index = 0; index < f.team.members.length; index += 1) {
      await vi.waitFor(() => expect(f.approvalBroker.state().requests).toHaveLength(1));
      const request = f.approvalBroker.state().requests[0];
      if (!request) throw new Error("Missing member approval.");
      expect(request).toMatchObject({
        runId: accepted.runId,
        toolName: "spawn_subagent",
        manualOnly: true,
      });
      expect(f.repository.listChildSessions(f.session.id)).toHaveLength(0);
      f.approvalBroker.decide(
        { approvalId: request.id, decision: "deny" },
        { source: "local_control" },
      );
    }
    await f.internal.runPromises.get(accepted.runId);
    expect(f.repository.listChildSessions(f.session.id)).toHaveLength(0);
    expect(f.approvalBroker.state().requests).toHaveLength(0);
    expect(
      f.teams
        .getRunRecord(accepted.runId)
        ?.members.every(
          (member) =>
            member.status === "failed" && member.error?.includes("AGENT_TEAM_PERMISSION_DENIED"),
        ),
    ).toBe(true);
    expect(f.runtime.getRun(accepted.runId).status).toBe("completed");
    const bindings = f.executionEvidenceStore.listTeamMemberBindings(accepted.runId);
    expect(bindings).toHaveLength(f.team.members.length);
    expect(
      bindings.every(
        (binding) =>
          binding.state === "failed" &&
          binding.childSessionId === null &&
          binding.childRunId === null,
      ),
    ).toBe(true);
  });

  it("starts configured team members under full access without repeating their profile ask", async () => {
    const f = fixture();
    const profile = f.repository.getAgentProfile("fixture-lead");
    if (!profile) throw new Error("Missing fixture profile.");
    f.repository.saveAgentProfile({ ...profile, permissions: { spawn_subagent: "ask" } });
    f.repository.updateSession(f.session.id, { permissionMode: "full_access" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply("All configured team members completed under full access.")),
    );
    const requests: ApprovalRequest[] = [];
    const originalRequest = f.approvalBroker.request.bind(f.approvalBroker);
    vi.spyOn(f.approvalBroker, "request").mockImplementation((request, signal) => {
      requests.push(request);
      const pending = originalRequest(request, signal);
      queueMicrotask(() => {
        if (f.approvalBroker.get(request.id))
          f.approvalBroker.decide(
            { approvalId: request.id, decision: "allow_once" },
            { source: "local_control" },
          );
      });
      return pending;
    });

    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Run the configured team without redundant approval.",
    });
    await f.internal.runPromises.get(accepted.runId);

    expect(requests).toEqual([]);
    expect(f.repository.getSession(f.session.id)?.permissionMode).toBe("full_access");
    expect(
      f.repository
        .listChildSessions(f.session.id)
        .map((child) => child.agentProfileId)
        .sort(),
    ).toEqual(f.team.members.map((member) => member.agentProfileId).sort());
    expect(
      f.teams
        .getRunRecord(accepted.runId)
        ?.members.every((member) => member.status === "completed"),
    ).toBe(true);
  });

  it.each(["primary", "plan"] as const)(
    "uses frozen team models after approval for a %s member and a SubAgent",
    async (role) => {
      const f = fixture();
      const lead = f.repository.getAgentProfile("fixture-lead");
      const reviewer = f.repository.getAgentProfile("fixture-reviewer");
      if (!lead || !reviewer || !f.session.providerId) throw new Error("Missing fixture profile.");
      f.repository.saveAgentProfile({ ...lead, permissions: { spawn_subagent: "ask" } });
      for (const modelId of ["global-a", "global-b", "review-model"]) {
        f.repository.insertModel({
          providerId: f.session.providerId,
          modelId,
          displayName: modelId,
          contextWindow: 128_000,
          maxOutputTokens: 2_048,
          inputModalities: ["text"],
          outputModalities: ["text"],
          toolCalls: true,
          parallelToolCalls: true,
          reasoningLevels: [],
          anthropicNoneBehavior: "disabled",
        });
      }
      const models = f.repository.getProvider(f.session.providerId)?.models ?? [];
      const modelA = models.find((model) => model.modelId === "global-a");
      const modelB = models.find((model) => model.modelId === "global-b");
      const reviewModel = models.find((model) => model.modelId === "review-model");
      if (!modelA || !modelB || !reviewModel) throw new Error("Missing fixture models.");
      f.repository.saveAgentProfile({ ...reviewer, role, modelId: reviewModel.id });
      f.repository.setSetting("subagents.modelOverride", { enabled: true, modelId: modelA.id });
      const bodies: WireBody[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: unknown, init?: RequestInit) => {
          bodies.push(wire(init));
          return reply("Team result with evidence.");
        }),
      );
      const accepted = await f.chat.send({ sessionId: f.session.id, text: "Run the team." });
      await vi.waitFor(() => expect(f.approvalBroker.state().requests).toHaveLength(1));
      const snapshot = f.teams.getRunRecord(accepted.runId)?.snapshot;
      expect(
        snapshot?.members.find((member) => member.agentProfileId === "fixture-worker"),
      ).toMatchObject({ modelId: modelA.id });
      expect(
        snapshot?.members.find((member) => member.agentProfileId === "fixture-reviewer"),
      ).toMatchObject({ modelId: reviewModel.id, profileRole: role });
      f.repository.setSetting("subagents.modelOverride", { enabled: true, modelId: modelB.id });
      for (let index = 0; index < f.team.members.length; index += 1) {
        await vi.waitFor(() => expect(f.approvalBroker.state().requests).toHaveLength(1));
        const request = f.approvalBroker.state().requests[0];
        if (!request) throw new Error("Missing member approval.");
        f.approvalBroker.decide(
          { approvalId: request.id, decision: "allow_once" },
          { source: "local_control" },
        );
      }
      await f.internal.runPromises.get(accepted.runId);
      const children = f.repository.listChildSessions(f.session.id);
      expect(children.find((child) => child.agentProfileId === "fixture-worker")?.modelId).toBe(
        modelA.id,
      );
      expect(children.find((child) => child.agentProfileId === "fixture-reviewer")?.modelId).toBe(
        reviewModel.id,
      );
      expect(teamMemberBody(bodies, "MEMBER_IMPLEMENTATION")?.model).toBe("global-a");
      expect(teamMemberBody(bodies, "MEMBER_REVIEW")?.model).toBe("review-model");
    },
  );

  it("allows a read-only lead to run only read-only team members", async () => {
    const f = fixture();
    const profile = f.repository.getAgentProfile("fixture-lead");
    if (!profile) throw new Error("Missing fixture profile.");
    f.repository.saveAgentProfile({ ...profile, readOnly: true });
    const memberRequests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = wire(init);
        const text = wireText(body);
        if (isTeamMemberWire(body)) memberRequests.push(text);
        return reply("Read-only evidence.");
      }),
    );
    const accepted = await f.chat.send({
      sessionId: f.session.id,
      text: "Review without modifying files.",
    });
    await f.internal.runPromises.get(accepted.runId);
    expect(
      f.repository.listChildSessions(f.session.id).map((child) => child.agentProfileId),
    ).toEqual(["fixture-reviewer"]);
    expect(memberRequests).toHaveLength(1);
    expect(memberRequests[0]).toContain("MEMBER_REVIEW");
    expect(f.teams.getRunRecord(accepted.runId)?.members.map((member) => member.status)).toEqual([
      "failed",
      "completed",
    ]);
    const bindings = f.executionEvidenceStore.listTeamMemberBindings(accepted.runId);
    expect(bindings.map((binding) => binding.state)).toEqual(["failed", "settled"]);
    expect(bindings.map((binding) => binding.memberId)).toEqual(
      f.team.members.map((member) => member.id),
    );
  });

  it("does not start a team when the turn was sent with teams disabled", async () => {
    const entered = deferred<void>();
    const proceed = deferred<void>();
    let first = true;
    const f = fixture({
      syncWorkspace: async () => {
        if (first) {
          first = false;
          entered.resolve();
          await proceed.promise;
        }
      },
    });
    f.teams.setSessionSelection({ sessionId: f.session.id, teamId: f.team.id, enabled: false });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply("Ordinary single-agent answer.")),
    );
    const sending = f.chat.send({ sessionId: f.session.id, text: "Ordinary turn." });
    await entered.promise;
    f.teams.setSessionSelection({ sessionId: f.session.id, teamId: f.team.id, enabled: true });
    proceed.resolve();
    const accepted = await sending;
    await f.internal.runPromises.get(accepted.runId);
    expect(f.teams.getRunRecord(accepted.runId)).toBeNull();
    expect(f.repository.listChildSessions(f.session.id)).toHaveLength(0);
    expect(f.executionEvidenceStore.listTeamMemberBindings(accepted.runId)).toHaveLength(0);
  });
});
