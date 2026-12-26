import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, SessionMessage, SessionRunState } from "../../shared/domain";
import { IPC_CHANNELS } from "../../shared/ipc";
import { QUICK_CHAT_TTL_MS } from "../../shared/quick-chat";
import { SessionService } from "../sessions/session-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { QuickChatController } from "./quick-chat-controller";

const START = 1_800_000_000_000;

describe("Quick chat ten minute sliding session", () => {
  let database: ReturnType<typeof openDatabase>;
  let repository: Repository;
  let sessionService: SessionService;
  let providerId: string;
  let modelId: string;
  let now: number;

  beforeEach(() => {
    database = openDatabase(":memory:");
    repository = new Repository(database);
    sessionService = new SessionService(repository);
    providerId = repository.insertProvider({
      name: "Fixture",
      baseUrl: "https://example.com/v1",
      protocol: "openai_responses",
      authMode: "bearer",
      customHeaderName: null,
    }).id;
    database
      .prepare("insert into secrets (id, ciphertext, created_at) values (?, ?, ?)")
      .run("quick-chat-secret", new Uint8Array([1, 2, 3]), new Date(START).toISOString());
    repository.insertProviderKey({
      providerId,
      label: "Fixture",
      secretRef: "quick-chat-secret",
      maskedHint: "fixture",
      neverReveal: true,
      priority: 0,
    });
    modelId = addModel(providerId, "fixture-model", "Fixture model");
    now = START;
  });

  afterEach(() => database.close());

  function addModel(
    targetProviderId: string,
    externalModelId: string,
    displayName: string,
  ): string {
    repository.insertModel({
      providerId: targetProviderId,
      modelId: externalModelId,
      displayName,
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
      inputModalities: ["text"],
      outputModalities: ["text"],
      toolCalls: true,
      parallelToolCalls: true,
      reasoningLevels: ["low", "high"],
      anthropicNoneBehavior: "disabled",
    });
    const model = repository
      .getProvider(targetProviderId)
      ?.models.find((candidate) => candidate.modelId === externalModelId);
    if (!model) throw new Error("Expected inserted model.");
    return model.id;
  }

  function controller(
    options: {
      context?: () => Promise<null> | null;
      isBusy?: (sessionId: string) => boolean;
      emit?: (event: ChatStreamEvent) => void;
    } = {},
  ): QuickChatController {
    return new QuickChatController({
      repository,
      sessionService,
      context: options.context ?? (async () => null),
      isBusy: options.isBusy ?? (() => false),
      emit: options.emit ?? (() => undefined),
      now: () => now,
    });
  }

  it("reuses and renews one isolated Chat session until the sliding lease expires", async () => {
    const emit = vi.fn();
    const quick = controller({ isBusy: () => true, emit });
    const first = await quick.activate();
    expect(first.session).toMatchObject({
      agentMode: "chat",
      agentProfileId: "primary",
      workspacePath: null,
      systemPrompt: "",
      permissionMode: "request_approval",
      approvalMode: "manual",
      executionMode: "host",
      patchOnly: false,
    });
    expect(first.expiresAt).toBe(START + QUICK_CHAT_TTL_MS);
    expect(first.pinned).toBe(false);
    expect(quick.currentSessionId).toBe(first.session?.id);
    expect(quick.acceptsSession(first.session?.id ?? null)).toBe(true);
    expect(quick.acceptsSession(null)).toBe(false);
    expect(quick.isCurrentBusy()).toBe(true);
    expect(emit).toHaveBeenCalledWith({
      type: "session_updated",
      session: first.session,
    });
    sessionService.update({ sessionId: first.session?.id ?? "", chatNetworkEnabled: false });

    now += 5 * 60 * 1000;
    const readOnly = await quick.state();
    expect(readOnly.expiresAt).toBe(START + QUICK_CHAT_TTL_MS);

    const renewed = await quick.activate();
    expect(renewed.session?.id).toBe(first.session?.id);
    expect(renewed.expiresAt).toBe(now + QUICK_CHAT_TTL_MS);

    now += 9 * 60 * 1000;
    expect((await quick.activate()).session?.id).toBe(first.session?.id);

    now += 10 * 60 * 1000;
    const replacement = await quick.activate();
    expect(replacement.session?.id).not.toBe(first.session?.id);
    expect(replacement.session).toMatchObject({ agentMode: "chat", chatNetworkEnabled: false });
    const chats = repository.listSessions().filter((session) => session.agentMode === "chat");
    expect(chats).toHaveLength(2);
    expect(chats.some((session) => session.id === first.session?.id)).toBe(true);
  });

  it("persists the compact window always-on-top preference", async () => {
    const quick = controller();
    expect((await quick.state()).pinned).toBe(false);
    expect((await quick.togglePinned()).pinned).toBe(true);
    expect((await quick.state()).pinned).toBe(true);
    expect(controller().pinned).toBe(true);
    expect((await quick.togglePinned()).pinned).toBe(false);
    expect((await quick.state()).pinned).toBe(false);
  });

  it("keeps window-state snapshots independent from the conversation body", async () => {
    const quick = controller();
    const active = await quick.activate();
    if (!active.session) throw new Error("Expected a quick chat session");
    repository.appendMessage({
      sessionId: active.session.id,
      role: "user",
      parts: [{ type: "text", text: "Synthetic preserved message" }],
    });
    const legacyRead = vi.spyOn(sessionService, "getMessages");
    const state = await quick.state();
    expect(state.session?.id).toBe(active.session.id);
    expect(state.messages).toEqual([]);
    expect(legacyRead).not.toHaveBeenCalled();
    expect(repository.messagePage({ sessionId: active.session.id }).messages).toHaveLength(1);
  });

  it("restores a bounded live preview without accepting stale runs or other leases", async () => {
    const quick = controller();
    const session = (await quick.activate()).session;
    if (!session) throw new Error("Missing quick chat session.");
    const runs = new Map<string, SessionRunState>();
    vi.spyOn(repository, "latestSessionRun").mockImplementation((id) => runs.get(id) ?? null);
    const running = (runId: string): SessionRunState => ({
      sessionId: session.id,
      runId,
      startedAt: new Date(START).toISOString(),
      completedAt: null,
      status: "running",
    });
    runs.set(session.id, running("first"));
    expect(
      quick.observeRuntimeEvent({ type: "run_started", sessionId: session.id, runId: "first" }),
    ).toBe(1);
    expect(
      quick.observeRuntimeEvent({
        type: "assistant_delta",
        sessionId: "other",
        runId: "first",
        text: "secret",
      }),
    ).toBeUndefined();
    expect(
      quick.observeRuntimeEvent({
        type: "assistant_delta",
        sessionId: session.id,
        runId: "first",
        text: "Hello ",
      }),
    ).toBe(2);
    expect(
      quick.observeRuntimeEvent({
        type: "reasoning_delta",
        sessionId: session.id,
        runId: "first",
        text: "Thinking",
      }),
    ).toBe(3);
    const before = await quick.state();
    expect(before.previewRevision).toBe(3);
    expect(before.livePreview).toMatchObject({
      runId: "first",
      text: "Hello ",
      reasoning: "Thinking",
    });

    quick.observeRuntimeEvent({
      type: "assistant_delta",
      sessionId: session.id,
      runId: "first",
      text: "again",
    });
    expect(before.livePreview?.text).toBe("Hello ");
    expect((await quick.state()).livePreview?.text).toBe("Hello again");
    quick.observeRuntimeEvent({
      type: "model_attempt_reset",
      sessionId: session.id,
      runId: "first",
    });
    quick.observeRuntimeEvent({
      type: "assistant_message",
      sessionId: session.id,
      runId: "first",
      message: {
        id: "stale",
        sessionId: session.id,
        seq: 1,
        role: "assistant",
        parts: [{ type: "text", text: "old result" }],
        createdAt: new Date(START).toISOString(),
      },
    });
    expect((await quick.state()).livePreview).toMatchObject({ text: "", reasoning: "" });

    quick.observeRuntimeEvent({
      type: "assistant_delta",
      sessionId: session.id,
      runId: "first",
      text: `${"x".repeat(32767)}\ud83d`,
    });
    quick.observeRuntimeEvent({
      type: "assistant_delta",
      sessionId: session.id,
      runId: "first",
      text: "\ude00extra",
    });
    quick.observeRuntimeEvent({
      type: "reasoning_delta",
      sessionId: session.id,
      runId: "first",
      text: "r".repeat(50000),
    });
    const bounded = (await quick.state()).livePreview;
    expect(bounded).toMatchObject({
      text: "x".repeat(32767),
      textTruncated: true,
      reasoning: "r".repeat(32768),
      reasoningTruncated: true,
    });

    const terminalRevision = quick.observeRuntimeEvent({
      type: "run_completed",
      sessionId: session.id,
      runId: "first",
    });
    expect(terminalRevision).toEqual(expect.any(Number));
    expect(
      quick.observeRuntimeEvent({
        type: "assistant_delta",
        sessionId: session.id,
        runId: "first",
        text: "late",
      }),
    ).toBeUndefined();
    expect(
      quick.observeRuntimeEvent({ type: "run_started", sessionId: session.id, runId: "first" }),
    ).toBeUndefined();
    expect((await quick.state()).previewRevision).toBe(terminalRevision);
    expect((await quick.state()).livePreview).toBeNull();
    runs.set(session.id, running("second"));
    quick.observeRuntimeEvent({ type: "run_started", sessionId: session.id, runId: "second" });
    quick.observeRuntimeEvent({
      type: "assistant_delta",
      sessionId: session.id,
      runId: "second",
      text: "New",
    });
    const activeRevision = (await quick.state()).previewRevision;
    const staleRun = {
      sessionId: session.id,
      runId: "first",
      status: "running" as const,
      source: "fixture",
      createdAt: new Date(START).toISOString(),
      startedAt: new Date(START).toISOString(),
      updatedAt: new Date(START).toISOString(),
      completedAt: null,
      terminalReason: null,
      policyRevision: "fixture",
      delegatedRunId: null,
      lastEventId: 0,
    };
    const staleEvents: ChatStreamEvent[] = [
      { type: "run_started", sessionId: session.id, runId: "first" },
      { type: "run_started", sessionId: session.id, runId: "older" },
      { type: "run_started", sessionId: session.id, runId: "first", kind: "compaction" },
      { type: "assistant_delta", sessionId: session.id, runId: "first", text: "old" },
      { type: "reasoning_delta", sessionId: session.id, runId: "first", text: "old" },
      { type: "model_attempt_reset", sessionId: session.id, runId: "first" },
      {
        type: "assistant_message",
        sessionId: session.id,
        runId: "first",
        message: {
          id: "late-message",
          sessionId: session.id,
          seq: 2,
          role: "assistant",
          parts: [{ type: "text", text: "old result" }],
          createdAt: new Date(START).toISOString(),
        },
      },
      { type: "runtime_run_updated", sessionId: session.id, runId: "first", run: staleRun },
      {
        type: "runtime_run_updated",
        sessionId: session.id,
        runId: "first",
        run: { ...staleRun, status: "completed" },
      },
      { type: "run_completed", sessionId: session.id, runId: "first" },
      { type: "run_interrupted", sessionId: session.id, runId: "first" },
      { type: "run_failed", sessionId: session.id, runId: "first", error: "old" },
    ];
    for (const event of staleEvents) {
      expect(quick.permitsRuntimeEvent(event)).toBe(true);
      expect(quick.observeRuntimeEvent(event)).toBeUndefined();
    }
    expect((await quick.state()).previewRevision).toBe(activeRevision);
    expect((await quick.state()).livePreview).toMatchObject({ runId: "second", text: "New" });
    expect(
      quick.observeRuntimeEvent({
        type: "assistant_delta",
        sessionId: session.id,
        runId: "second",
        text: " current",
      }),
    ).toBe(activeRevision + 1);
    expect((await quick.state()).livePreview?.text).toBe("New current");

    const next = await quick.activate(true);
    expect(next.session?.id).not.toBe(session.id);
    expect(next.livePreview).toBeNull();
    expect(
      quick.observeRuntimeEvent({
        type: "assistant_delta",
        sessionId: session.id,
        runId: "second",
        text: "old lease",
      }),
    ).toBeUndefined();
    expect((await quick.state()).livePreview).toBeNull();
  });

  it("snapshots the revision after a delayed context read and clears on committed messages", async () => {
    let resolveContext: (value: null) => void = () => undefined;
    let delay = false;
    const quick = controller({
      context: () =>
        delay
          ? new Promise((resolve) => {
              resolveContext = resolve;
            })
          : null,
    });
    const session = (await quick.activate()).session;
    if (!session) throw new Error("Missing quick chat session.");
    vi.spyOn(repository, "latestSessionRun").mockReturnValue({
      sessionId: session.id,
      runId: "run",
      startedAt: new Date(START).toISOString(),
      completedAt: null,
      status: "running",
    });
    quick.observeRuntimeEvent({ type: "run_started", sessionId: session.id, runId: "run" });
    delay = true;
    const pending = quick.state();
    const revision = quick.observeRuntimeEvent({
      type: "assistant_delta",
      sessionId: session.id,
      runId: "run",
      text: "during context",
    });
    resolveContext(null);
    const state = await pending;
    expect(state.previewRevision).toBe(revision);
    expect(state.livePreview?.text).toBe("during context");

    const message = repository.appendMessage({
      sessionId: session.id,
      role: "assistant",
      parts: [{ type: "text", text: "persisted" }],
    });
    quick.observeRuntimeEvent({
      type: "assistant_message",
      sessionId: session.id,
      runId: "run",
      message,
    });
    delay = false;
    expect((await quick.state()).livePreview).toMatchObject({ text: "", reasoning: "" });
    expect(repository.messagePage({ sessionId: session.id }).messages).toContainEqual(message);
  });

  it("shares concurrent activation while queuing force-new instead of swallowing it", async () => {
    let resolveContext: (value: null) => void = () => undefined;
    let calls = 0;
    const context = vi.fn(() => {
      if (++calls > 1) return Promise.resolve(null);
      return new Promise<null>((resolve) => {
        resolveContext = resolve;
      });
    });
    const quick = controller({ context });
    const first = quick.activate();
    const concurrent = quick.activate();
    const forcedNew = quick.activate(true);
    expect(
      repository.listSessions().filter((session) => session.agentMode === "chat"),
    ).toHaveLength(1);
    resolveContext(null);
    const [left, right] = await Promise.all([first, concurrent]);
    expect(left.session?.id).toBe(right.session?.id);

    const created = await forcedNew;
    expect(created.session?.id).not.toBe(left.session?.id);
    expect(context).toHaveBeenCalledTimes(2);
    expect(
      repository.listSessions().filter((session) => session.agentMode === "chat"),
    ).toHaveLength(2);

    const another = await quick.activate(true);
    expect(another.session?.id).not.toBe(created.session?.id);
    expect(context).toHaveBeenCalledTimes(3);
  });

  it("reports configuration errors without inserting invalid sessions and recovers later", async () => {
    database.prepare("delete from models").run();
    const quick = controller();
    const missing = await quick.activate();
    expect(missing.session).toBeNull();
    expect(missing.error).toContain("配置");
    expect((await quick.state()).error).toContain("配置");
    expect(repository.listSessions()).toHaveLength(0);

    now += 1;
    modelId = addModel(providerId, "restored-model", "Restored model");
    const recovered = await quick.activate();
    expect(recovered.session).toMatchObject({ providerId, modelId, agentMode: "chat" });
    expect(recovered.error).toBeNull();
  });

  it("does not reuse an image-output model as a quick chat model", async () => {
    const quick = controller();
    const first = await quick.activate();
    expect(first.session?.modelId).toBe(modelId);
    const original = repository.getModel(modelId);
    if (!original) throw new Error("Missing fixture model");
    repository.updateModel(modelId, { ...original, outputModalities: ["image"] });

    expect((await quick.state()).error).toBeTruthy();
    expect((await quick.activate()).session).toBeNull();
    expect(repository.listSessions()).toHaveLength(1);

    const fallback = addModel(providerId, "text-fallback", "Text fallback");
    expect((await quick.activate()).session?.modelId).toBe(fallback);
  });

  it("keeps a creation failure in state until a later successful activation", async () => {
    const creation = vi.spyOn(sessionService, "create").mockImplementationOnce(() => {
      throw new Error("Temporary create failure");
    });
    const quick = controller();
    const failed = await quick.activate();
    expect(failed.session).toBeNull();
    expect(failed.error).toBe("Temporary create failure");
    expect((await quick.state()).error).toBe("Temporary create failure");

    creation.mockRestore();
    const recovered = await quick.activate();
    expect(recovered.session?.agentMode).toBe("chat");
    expect((await quick.state()).error).toBeNull();
  });

  it("prefers a recent valid Chat configuration and only borrows provider/model from Code or Work", async () => {
    const secondProvider = repository.insertProvider({
      name: "Second",
      baseUrl: "https://second.example/v1",
      protocol: "openai_chat_completions",
      authMode: "bearer",
      customHeaderName: null,
    }).id;
    const secondModel = addModel(secondProvider, "second-model", "Second model");
    const code = sessionService.create({
      providerId: secondProvider,
      modelId: secondModel,
      agentMode: "code",
      workspacePath: "C:\\project",
      systemPrompt: "Code-only prompt",
      reasoningLevel: "high",
      permissionMode: "full_access",
      approvalMode: "automatic",
      executionMode: "docker",
      patchOnly: true,
    });
    const chat = sessionService.create({
      providerId,
      modelId,
      agentMode: "chat",
      workspacePath: null,
      systemPrompt: "Chat base configuration",
      reasoningLevel: "high",
      permissionMode: "request_approval",
      compactionModel: {
        mode: "custom",
        providerId,
        modelId,
      },
      chatNetworkEnabled: false,
    });
    const invalidProvider = repository.insertProvider({
      name: "Invalid fixture",
      baseUrl: "https://invalid.example/v1",
      protocol: "openai_responses",
      authMode: "bearer",
      customHeaderName: null,
    }).id;
    const invalidModel = addModel(invalidProvider, "invalid-model", "Invalid model");
    const invalidChat = sessionService.create({
      providerId: invalidProvider,
      modelId: invalidModel,
      agentMode: "chat",
      workspacePath: null,
      reasoningLevel: null,
      permissionMode: "request_approval",
    });
    const anotherInvalidChat = sessionService.create({
      providerId: invalidProvider,
      modelId: invalidModel,
      agentMode: "chat",
      workspacePath: null,
      reasoningLevel: null,
      permissionMode: "request_approval",
    });
    const previousModel = repository.getModel(invalidModel);
    if (!previousModel) throw new Error("Missing fixture model");
    repository.updateModel(invalidModel, { ...previousModel, outputModalities: ["image"] });
    const archivedChat = sessionService.create({
      providerId: secondProvider,
      modelId: secondModel,
      agentMode: "chat",
      workspacePath: null,
      reasoningLevel: null,
      permissionMode: "request_approval",
    });
    sessionService.update({ sessionId: archivedChat.id, archived: true });
    database
      .prepare("update sessions set updated_at = ? where id = ?")
      .run("2027-02-01T00:00:00.000Z", code.id);
    database
      .prepare("update sessions set updated_at = ? where id = ?")
      .run("2027-01-01T00:00:00.000Z", chat.id);
    database
      .prepare("update sessions set updated_at = ? where id = ?")
      .run("2027-03-01T00:00:00.000Z", invalidChat.id);
    database
      .prepare("update sessions set updated_at = ? where id = ?")
      .run("2027-03-02T00:00:00.000Z", anotherInvalidChat.id);
    database
      .prepare("update sessions set updated_at = ? where id = ?")
      .run("2027-04-01T00:00:00.000Z", archivedChat.id);

    const listSessions = vi.spyOn(repository, "listSessions");
    const getSession = vi.spyOn(repository, "getSession");
    const getProvider = vi.spyOn(repository, "getProvider");
    const fromChat = await controller().activate();
    expect(fromChat.session).toMatchObject({
      providerId,
      modelId,
      reasoningLevel: "high",
      compactionModel: { mode: "custom", providerId, modelId },
      chatNetworkEnabled: false,
      workspacePath: null,
      permissionMode: "request_approval",
    });
    expect(listSessions).not.toHaveBeenCalled();
    expect(getSession).toHaveBeenCalledWith(chat.id);
    expect(getSession).not.toHaveBeenCalledWith(invalidChat.id);
    expect(getSession).not.toHaveBeenCalledWith(anotherInvalidChat.id);
    expect(getSession).not.toHaveBeenCalledWith(archivedChat.id);
    expect(getProvider.mock.calls.filter(([id]) => id === invalidProvider)).toHaveLength(0);

    sessionService.update({ sessionId: chat.id, archived: true });
    if (fromChat.session) sessionService.update({ sessionId: fromChat.session.id, archived: true });
    const fromCode = await controller().activate();
    expect(fromCode.session).toMatchObject({
      providerId: secondProvider,
      modelId: secondModel,
      reasoningLevel: null,
      workspacePath: null,
      systemPrompt: "",
      permissionMode: "request_approval",
      approvalMode: "manual",
      executionMode: "host",
      patchOnly: false,
    });
  });

  it("can inherit a recent Code subagent's model without inheriting its privileges", async () => {
    const childModel = addModel(providerId, "child-model", "Child model");
    const parent = sessionService.create({
      providerId,
      modelId,
      agentMode: "code",
      workspacePath: "C:\\project",
      reasoningLevel: null,
      permissionMode: "full_access",
    });
    const child = repository.insertSession({
      ...parent,
      title: "Code child",
      parentSessionId: parent.id,
      modelId: childModel,
      reasoningLevel: "high",
      systemPrompt: "Child-only prompt",
    });
    database
      .prepare("update sessions set updated_at = ? where id = ?")
      .run("2027-01-01T00:00:00.000Z", parent.id);
    database
      .prepare("update sessions set updated_at = ? where id = ?")
      .run("2027-02-01T00:00:00.000Z", child.id);

    const listSessions = vi.spyOn(repository, "listSessions");
    const getSession = vi.spyOn(repository, "getSession");
    const result = await controller().activate();
    expect(result.session).toMatchObject({
      agentMode: "chat",
      providerId,
      modelId: childModel,
      reasoningLevel: null,
      systemPrompt: "",
      workspacePath: null,
      permissionMode: "request_approval",
    });
    expect(listSessions).not.toHaveBeenCalled();
    expect(getSession).toHaveBeenCalledWith(child.id);
    expect(getSession).not.toHaveBeenCalledWith(parent.id);
  });

  it("closes the session cursor before looking up the selected session", async () => {
    const existing = sessionService.create({
      providerId,
      modelId,
      agentMode: "chat",
      workspacePath: null,
      reasoningLevel: null,
      permissionMode: "request_approval",
    });
    const iterate = repository.iterateSessionInheritanceCandidates.bind(repository);
    const getSession = repository.getSession.bind(repository);
    const getProvider = repository.getProvider.bind(repository);
    const listProviders = repository.listProviders.bind(repository);
    let cursorOpen = false;
    let candidateCount = 0;
    vi.spyOn(repository, "iterateSessionInheritanceCandidates").mockImplementation(
      function* (input) {
        const iterator = iterate(input)[Symbol.iterator]();
        try {
          while (true) {
            const next = iterator.next();
            if (next.done) break;
            cursorOpen = true;
            candidateCount += 1;
            yield next.value;
            cursorOpen = false;
          }
        } finally {
          iterator.return?.();
          cursorOpen = false;
        }
      },
    );
    vi.spyOn(repository, "getSession").mockImplementation((id) => {
      expect(cursorOpen).toBe(false);
      return getSession(id);
    });
    vi.spyOn(repository, "getProvider").mockImplementation((id) => {
      expect(cursorOpen).toBe(false);
      return getProvider(id);
    });
    vi.spyOn(repository, "listProviders").mockImplementation(() => {
      expect(cursorOpen).toBe(false);
      return listProviders();
    });

    const quick = controller();
    const activated = await quick.activate();
    expect(activated.session).toMatchObject({ providerId, modelId, agentMode: "chat" });
    expect(activated.session?.id).not.toBe(existing.id);
    expect(candidateCount).toBe(1);
    expect(cursorOpen).toBe(false);
  });

  it("restores the persisted lease before expiry but never revives an expired one", async () => {
    const firstController = controller();
    const first = await firstController.activate();
    now += 60_000;
    const secondController = controller();
    expect(secondController.currentSessionId).toBe(first.session?.id);
    expect((await secondController.activate()).session?.id).toBe(first.session?.id);

    now += QUICK_CHAT_TTL_MS;
    expect(controller().currentSessionId).toBeNull();
    const expired = await controller().activate();
    expect(expired.session?.id).not.toBe(first.session?.id);
    expect(expired.session?.agentMode).toBe("chat");
  });

  it("permits only current-chat reads and mutations plus the requested safe global operations", async () => {
    const quick = controller();
    const active = (await quick.activate()).session as NonNullable<
      Awaited<ReturnType<typeof quick.activate>>["session"]
    >;
    const message: SessionMessage = {
      id: "message",
      sessionId: active.id,
      seq: 1,
      role: "user",
      parts: [{ type: "text", text: "hello" }],
      createdAt: new Date(START).toISOString(),
    };
    expect(message.sessionId).toBe(active.id);

    for (const channel of [
      IPC_CHANNELS.appInfo,
      IPC_CHANNELS.uiPreferencesGet,
      IPC_CHANNELS.modelCatalogGet,
      IPC_CHANNELS.modelCatalogProviderMove,
      IPC_CHANNELS.modelCatalogStarSet,
      IPC_CHANNELS.desktopState,
      IPC_CHANNELS.runtimeLogReport,
    ]) {
      expect(quick.permitsIpc(channel, [])).toBe(true);
    }
    expect(quick.permitsIpc(IPC_CHANNELS.editCommand, ["copy"])).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.quickChatState, [])).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.quickChatAction, ["show"])).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.quickChatAction, ["toggle"])).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.quickChatAction, ["toggle-pin"])).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.openExternalUrl, ["https://example.com"])).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.openExternalUrl, ["file:///C:/secret"])).toBe(false);
    expect(quick.permitsIpc(IPC_CHANNELS.desktopAction, ["show", undefined, undefined])).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.desktopAction, ["quit", undefined, undefined])).toBe(
      false,
    );
    expect(quick.permitsIpc(IPC_CHANNELS.sessionMessages, [active.id])).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.sessionMessages, ["other"])).toBe(false);
    for (const channel of [IPC_CHANNELS.sessionMessagePage, IPC_CHANNELS.sessionMessageText]) {
      expect(quick.permitsIpc(channel, [{ sessionId: active.id }])).toBe(true);
      expect(quick.permitsIpc(channel, [{ sessionId: "other" }])).toBe(false);
      expect(quick.permitsIpc(channel, [{ sessionId: active.id }, "extra"])).toBe(false);
      expect(quick.permitsIpc(channel, [null])).toBe(false);
    }
    expect(quick.permitsIpc(IPC_CHANNELS.runSteeringGet, [active.id])).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.runSteeringGet, ["other"])).toBe(false);
    for (const channel of [IPC_CHANNELS.runSteeringUpdate, IPC_CHANNELS.runSteeringWithdraw]) {
      const input = {
        sessionId: active.id,
        runId: "run",
        messageId: "message",
        expectedRevision: 0,
      };
      expect(quick.permitsIpc(channel, [input])).toBe(true);
      expect(quick.permitsIpc(channel, [{ ...input, sessionId: "other" }])).toBe(false);
      expect(quick.permitsIpc(channel, [input, "extra"])).toBe(false);
      expect(quick.permitsIpc(channel, [null])).toBe(false);
    }
    expect(
      quick.permitsIpc(IPC_CHANNELS.runSteeringSend, [
        { sessionId: active.id, runId: "run", requestId: "request", text: "Use the new scope" },
      ]),
    ).toBe(true);
    expect(
      quick.permitsIpc(IPC_CHANNELS.runSteeringSend, [
        { sessionId: "other", runId: "run", requestId: "request", text: "Use the new scope" },
      ]),
    ).toBe(false);
    expect(
      quick.permitsIpc(IPC_CHANNELS.runSteeringSend, [{ sessionId: active.id }, "extra"]),
    ).toBe(false);
    expect(quick.permitsIpc(IPC_CHANNELS.composerDraftClear, [active.id, "revision"])).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.composerDraftClear, ["other", "revision"])).toBe(false);
    expect(quick.permitsIpc(IPC_CHANNELS.chatStop, [active.id])).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.chatStop, [active.id, "run-current"])).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.chatStop, ["other", "run-current"])).toBe(false);
    expect(quick.permitsIpc(IPC_CHANNELS.chatStop, [active.id, ""])).toBe(false);
    expect(quick.permitsIpc(IPC_CHANNELS.chatStop, [active.id, 1])).toBe(false);
    expect(quick.permitsIpc(IPC_CHANNELS.chatStop, [active.id, "run-current", "extra"])).toBe(
      false,
    );
    expect(quick.permitsIpc(IPC_CHANNELS.chatStopRequest, [active.id, "request-key"])).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.chatStopRequest, ["other", "request-key"])).toBe(false);
    expect(quick.permitsIpc(IPC_CHANNELS.chatStopRequest, [active.id, " "])).toBe(false);
    expect(quick.permitsIpc(IPC_CHANNELS.chatStopRequest, [active.id, "x".repeat(241)])).toBe(
      false,
    );
    expect(quick.permitsIpc(IPC_CHANNELS.chatStopRequest, [active.id, "request-key", 1])).toBe(
      false,
    );
    expect(
      quick.permitsIpc(IPC_CHANNELS.sessionUpdate, [
        {
          sessionId: active.id,
          title: "Renamed",
          providerId,
          modelId,
          reasoningLevel: "low",
          compactionModel: { mode: "default", providerId: null, modelId: null },
          chatNetworkEnabled: false,
        },
      ]),
    ).toBe(true);
    for (const forbidden of [
      { sessionId: active.id, systemPrompt: "Override" },
      { sessionId: active.id, permissionMode: "full_access" },
      { sessionId: active.id, workspacePath: "C:\\secret" },
      { sessionId: active.id, agentMode: "code" },
    ]) {
      expect(quick.permitsIpc(IPC_CHANNELS.sessionUpdate, [forbidden])).toBe(false);
    }
    expect(quick.permitsIpc(IPC_CHANNELS.workspaceRead, ["C:\\secret", "file.txt"])).toBe(false);
    expect(quick.permitsIpc(IPC_CHANNELS.mcpList, [])).toBe(false);
    for (const channel of [
      IPC_CHANNELS.queuedPromptList,
      IPC_CHANNELS.queuedPromptAdd,
      IPC_CHANNELS.queuedPromptUpdate,
      IPC_CHANNELS.queuedPromptReorder,
      IPC_CHANNELS.queuedPromptRemove,
      IPC_CHANNELS.queuedPromptContinue,
      IPC_CHANNELS.queuedPromptBeginEdit,
      IPC_CHANNELS.queuedPromptEndEdit,
    ]) {
      expect(quick.permitsIpc(channel, [active.id, "item"])).toBe(false);
    }

    expect(quick.permitsRuntimeEvent({ type: "session_updated", session: active })).toBe(true);
    expect(
      quick.permitsRuntimeEvent({
        type: "context_updated",
        context: {
          sessionId: active.id,
          runId: "run",
          state: "ready",
          usedTokens: 0,
          contextWindow: 100,
          source: "estimate",
          lastCompactedAt: null,
          error: null,
          updatedAt: new Date(START).toISOString(),
        },
      }),
    ).toBe(true);
    expect(
      quick.permitsRuntimeEvent({ type: "approval_state", state: { revision: 0, requests: [] } }),
    ).toBe(false);
    expect(
      quick.permitsRuntimeEvent({
        type: "activity",
        activity: {
          id: "activity",
          sessionId: active.id,
          runId: "run",
          toolName: "web_search",
          kind: "search",
          title: "Searching",
          detail: "",
          status: "running",
          startedAt: new Date(START).toISOString(),
          completedAt: null,
          durationMs: null,
          fileChange: null,
        },
      }),
    ).toBe(true);

    repository.removeSession(active.id);
    expect(
      quick.permitsRuntimeEvent({
        type: "session_removed",
        sessionId: active.id,
      }),
    ).toBe(true);
  });

  it("rejects grouped-chat creation IPC from the compact window", () => {
    const quick = controller();
    expect(quick.permitsIpc(IPC_CHANNELS.sessionCreateInChatGroup, [null])).toBe(false);
    expect(quick.permitsIpc(IPC_CHANNELS.sessionCreateInChatGroup, ["group-id"])).toBe(false);
  });

  it("keeps team management and workspace-wide scheduling out of quick chat", async () => {
    const quick = controller();
    const session = (await quick.activate()).session;
    if (!session) throw new Error("Missing quick chat session.");
    const calls: Array<[string, unknown[]]> = [
      [IPC_CHANNELS.agentTeamsList, []],
      [IPC_CHANNELS.agentTeamSave, [{ name: "Team" }, session.id]],
      [IPC_CHANNELS.agentTeamRemove, ["team", session.id]],
      [IPC_CHANNELS.sessionAgentTeamGet, [session.id]],
      [
        IPC_CHANNELS.sessionAgentTeamSet,
        [{ sessionId: session.id, enabled: true, teamId: "team" }],
      ],
      [IPC_CHANNELS.schedulerTasksList, [{ mode: "all" }]],
      [IPC_CHANNELS.schedulerTaskDetail, ["run"]],
    ];
    for (const [channel, args] of calls) expect(quick.permitsIpc(channel, args)).toBe(false);
  });

  it("retains only the current archived chat's draft permissions until a new activation", async () => {
    const quick = controller();
    const active = (await quick.activate()).session;
    if (!active) throw new Error("Missing quick chat session.");
    sessionService.update({ sessionId: active.id, archived: true });
    const archived = repository.getSession(active.id);
    if (!archived) throw new Error("Missing archived session.");

    expect(quick.acceptsSession(active.id)).toBe(false);
    expect(quick.acceptsDraftSession(active.id)).toBe(true);
    expect(quick.acceptsDraftSession("other")).toBe(false);
    expect(quick.permitsRuntimeEvent({ type: "session_updated", session: archived })).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.composerDraftGet, [active.id])).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.composerDraftSave, [{ sessionId: active.id }])).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.composerDraftClear, [active.id, "revision"])).toBe(true);
    expect(quick.permitsIpc(IPC_CHANNELS.composerDraftGet, ["other"])).toBe(false);
    expect(quick.permitsIpc(IPC_CHANNELS.composerDraftSave, [{ sessionId: active.id }, 1])).toBe(
      false,
    );
    expect(quick.permitsIpc(IPC_CHANNELS.chatSend, [{ sessionId: active.id }])).toBe(false);
    expect(quick.permitsIpc(IPC_CHANNELS.sessionMessages, [active.id])).toBe(false);
    expect(quick.permitsIpc(IPC_CHANNELS.sessionUpdate, [{ sessionId: active.id }])).toBe(false);
    expect(quick.permitsIpc(IPC_CHANNELS.workspaceRead, ["C:\\secret", "file.txt"])).toBe(false);
    expect((await quick.state()).session).toMatchObject({ id: active.id, archived: true });

    const replacement = await quick.activate();
    expect(replacement.session?.id).not.toBe(active.id);
    expect(quick.acceptsDraftSession(active.id)).toBe(false);
    expect(repository.getSession(active.id)?.archived).toBe(true);
  });

  it("rechecks the session after a delayed context lookup before reporting a snapshot", async () => {
    const quick = controller();
    const active = (await quick.activate()).session;
    if (!active) throw new Error("Missing quick chat session.");
    let resolveContext: (value: null) => void = () => undefined;
    const delayed = controller({
      context: () =>
        new Promise<null>((resolve) => {
          resolveContext = resolve;
        }),
    });
    const pending = delayed.state();
    sessionService.update({ sessionId: active.id, archived: true });
    resolveContext(null);
    expect((await pending).session).toMatchObject({ id: active.id, archived: true });
  });
});
