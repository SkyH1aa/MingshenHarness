import { describe, expect, it, vi } from "vitest";
import type { CompletionDecision } from "../../shared/completion-decision";
import type { ChatStreamEvent, SessionView } from "../../shared/domain";
import { type ChatRunOutcome, ChatService } from "./chat-service";

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
  },
}));

type ChatLifecycle = {
  activeExecutions: Map<string, Promise<unknown>>;
  activeRuns: Map<string, AbortController>;
  advanceCompletionSettlementAfterDecision: (input: {
    session: SessionView;
    runId: string;
    outcome: ChatRunOutcome;
    finalAssistantMessageId: string | null;
    artifactRevision: string | null;
    terminalReason: string | null;
  }) => { settled: true; decision: CompletionDecision | null } | { settled: false };
  closing: boolean;
  contextCompaction: {
    finishRun: (sessionId: string) => void;
    prepare: (...args: unknown[]) => Promise<void>;
  };
  deferRunSettlement: (input: {
    sessionId: string;
    runId: string;
    outcome: ChatRunOutcome;
    isSubagent: boolean;
  }) => void;
  flushRunSettlement: (sessionId: string) => void;
  pendingRunSettlements: Map<string, unknown>;
  preparingControllers: Map<string, AbortController>;
  preparingSends: Map<string, Promise<{ runId: string }>>;
  prepareSendWithSlot: (...args: unknown[]) => Promise<{ runId: string }>;
  removingSessions: Map<string, Promise<void>>;
  runPromises: Map<string, Promise<unknown>>;
  settleAndPublishTerminalRun: (input: {
    session: SessionView;
    runId: string;
    outcome: ChatRunOutcome;
    finalAssistantMessageId: string | null;
    artifactRevision: string | null;
    terminalReason: string | null;
  }) => boolean;
  startMentionedSubagentRun: (input: {
    parent: SessionView;
    childSessionId: string;
    text: string;
    attachments: [];
    signal: AbortSignal;
    draftSessionId: string;
  }) => Promise<{ runId: string }>;
};

function createChat(options: Record<string, unknown> = {}) {
  return new ChatService({
    repository: { getSession: () => null },
    providerService: {},
    agentProfileService: {},
    promptDirectory: process.cwd(),
    emit: vi.fn(),
    approvalBroker: { cancelSession: vi.fn() },
    questionBroker: { cancelSession: vi.fn() },
    ...options,
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
}

function lifecycle(chat: ChatService): ChatLifecycle {
  return chat as unknown as ChatLifecycle;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createMentionDispatchChat(options: Record<string, unknown> = {}) {
  const parent = {
    id: "parent",
    title: "Parent",
    providerId: "provider",
    modelId: "model",
    agentProfileId: "primary",
    agentMode: "code",
    workspacePath: null,
    systemPrompt: "",
    permissionMode: "request_approval",
    executionMode: "host",
    patchOnly: false,
    status: "idle",
  } as SessionView;
  const child = {
    ...parent,
    id: "child",
    parentSessionId: "parent",
    agentProfileId: "worker",
  } as SessionView;
  const parentProfile = {
    id: "primary",
    name: "primary",
    role: "primary",
    enabled: true,
    applicableModes: ["code"],
    permissions: {},
    toolAllowlist: [],
    readOnly: false,
  };
  const worker = {
    id: "worker",
    name: "worker",
    role: "subagent",
    enabled: true,
    applicableModes: ["code"],
    permissions: {},
    toolAllowlist: [],
    readOnly: false,
    modelId: null,
  };
  const repository = {
    getSession: (sessionId: string) =>
      sessionId === parent.id ? parent : sessionId === child.id ? child : null,
    trackSessionMessageRevision: () => ({ revision: 0, rewriteRevision: 0, dataVersion: 0 }),
    getLastMessageIdentity: () => null,
    verifiedPlainTextPrefix: () => 0,
    toolHistoryBatchAsync: async () => ({ events: [], lastSeq: 0, exhausted: true }),
    getSetting: () => null,
    listAgentProfiles: () => [parentProfile, worker],
    getAgentProfile: () => parentProfile,
    getModel: () => ({
      id: "model",
      providerId: "provider",
      enabled: true,
      inputModalities: ["text"],
      outputModalities: ["text"],
    }),
    getProvider: () => ({ id: "provider" }),
    insertSession: () => child,
    listSessionExtensionIds: () => [],
  };
  const chat = createChat({
    repository,
    agentProfileService: { syncWorkspace: vi.fn(async () => undefined) },
    ...options,
  });
  return { chat, parent, child };
}

describe("queued prompt run lifecycle", () => {
  it.each([
    {
      name: "fork",
      run: async (chat: ChatService) => chat.forkSession("session"),
    },
    {
      name: "rewrite",
      run: async (chat: ChatService) =>
        chat.rewriteAndSend({ sessionId: "session", messageId: "message", text: "edit" }),
    },
    {
      name: "new run",
      run: async (chat: ChatService) => await chat.send({ sessionId: "session", text: "blocked" }),
    },
    {
      name: "compaction",
      run: async (chat: ChatService) => {
        chat.compactSession("session");
      },
    },
    {
      name: "Office visual continuation",
      run: async (chat: ChatService) =>
        await chat.continueOfficeDeliveryVisual({
          sessionId: "session",
          deliveryId: "delivery",
        }),
    },
  ])("blocks $name admission while settlement is incomplete", async ({ run }) => {
    const chat = createChat({
      repository: { getSession: () => ({ id: "session" }) },
      runSettlementService: {
        listIncomplete: vi.fn(() => [
          {
            runId: "unfinished-run",
            sessionId: "session",
            reconciliationState: "needs_reconciliation",
          },
        ]),
      },
    });

    await expect(run(chat)).rejects.toThrow(
      /RUN_SETTLEMENT_INCOMPLETE.*中断结算与恢复.*unfinished-run/,
    );
  });

  it("points resume without a checkpoint to incomplete-settlement recovery", () => {
    const chat = createChat({
      repository: {
        getSession: () => ({ id: "session", archived: false }) as SessionView,
      },
      runSettlementService: {
        listIncomplete: vi.fn(() => [
          {
            runId: "unfinished-run",
            sessionId: "session",
            reconciliationState: "needs_reconciliation",
          },
        ]),
      },
    });

    expect(() => chat.resumeSession("session")).toThrow(
      /RUN_SETTLEMENT_INCOMPLETE.*中断结算与恢复/,
    );
  });

  it("ignores only the settlement currently being recovered when checking session work", () => {
    const listIncomplete = vi.fn(() => [
      {
        runId: "run-a",
        sessionId: "session",
        reconciliationState: "needs_reconciliation",
      },
      {
        runId: "run-b",
        sessionId: "session",
        reconciliationState: "needs_reconciliation",
      },
    ]);
    const chat = createChat({
      runSettlementService: { listIncomplete },
    });

    expect(chat.isSessionBusy("session", true, "run-a")).toBe(true);
    listIncomplete.mockReturnValue([
      {
        runId: "run-a",
        sessionId: "session",
        reconciliationState: "needs_reconciliation",
      },
    ]);
    expect(chat.isSessionBusy("session", true, "run-a")).toBe(false);
    expect(chat.isSessionBusy("session", true, "run-b")).toBe(true);
  });

  it("holds an ultra-short settlement until preparingSends has been cleared", async () => {
    let preparingDuringCallback: boolean | null = null;
    const onRunSettled = vi.fn(() => {
      preparingDuringCallback = active.preparingSends.has("session");
    });
    const chat = new ChatService({
      repository: { getSession: () => null },
      providerService: {},
      agentProfileService: {},
      promptDirectory: process.cwd(),
      emit: vi.fn(),
      onRunSettled,
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const active = lifecycle(chat);
    vi.spyOn(active, "prepareSendWithSlot").mockImplementation(() =>
      Promise.resolve().then(() => {
        active.deferRunSettlement({
          sessionId: "session",
          runId: "short-run",
          outcome: "completed",
          isSubagent: false,
        });
        return { runId: "short-run" };
      }),
    );

    await chat.send({ sessionId: "session", text: "short" });

    expect(onRunSettled).toHaveBeenCalledExactlyOnceWith({
      sessionId: "session",
      runId: "short-run",
      outcome: "completed",
    });
    expect(preparingDuringCallback).toBe(false);
    expect(active.preparingSends.size).toBe(0);
    expect(active.preparingControllers.size).toBe(0);
    expect(active.pendingRunSettlements.size).toBe(0);
  });

  it.each(["completed", "failed", "interrupted"] as const)(
    "forwards the %s outcome after cleanup",
    (outcome) => {
      const onRunSettled = vi.fn();
      const chat = createChat({ onRunSettled });
      const internal = lifecycle(chat);

      internal.deferRunSettlement({
        sessionId: "session",
        runId: `run-${outcome}`,
        outcome,
        isSubagent: false,
      });

      expect(onRunSettled).toHaveBeenCalledExactlyOnceWith({
        sessionId: "session",
        runId: `run-${outcome}`,
        outcome,
      });
    },
  );

  it("retains a failed settlement callback for in-process retry", async () => {
    vi.useFakeTimers();
    const onRunSettled = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("queue callback failed");
      })
      .mockImplementation(() => undefined);
    const chat = createChat({
      onRunSettled,
    });
    const internal = lifecycle(chat);
    try {
      expect(() =>
        internal.deferRunSettlement({
          sessionId: "session",
          runId: "callback-error",
          outcome: "completed",
          isSubagent: false,
        }),
      ).not.toThrow();
      expect(internal.pendingRunSettlements.has("session")).toBe(true);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(onRunSettled).toHaveBeenCalledTimes(2);
      expect(internal.pendingRunSettlements.has("session")).toBe(false);
    } finally {
      await chat.shutdown();
      vi.useRealTimers();
    }
  });

  it("contains unrecovered settlement callback failures until retry", () => {
    vi.useFakeTimers();
    const chat = createChat({
      onRunSettled: () => {
        throw new Error("queue callback failed");
      },
    });
    try {
      const internal = lifecycle(chat);
      lifecycle(chat).deferRunSettlement({
        sessionId: "session",
        runId: "callback-error",
        outcome: "completed",
        isSubagent: false,
      });
      expect(internal.pendingRunSettlements.has("session")).toBe(true);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("publishes no terminal state until the durable queue settlement succeeds", async () => {
    vi.useFakeTimers();
    const session = {
      id: "session",
      title: "Terminal publication fixture",
      providerId: "provider",
      modelId: "model",
      agentProfileId: "primary",
      agentMode: "code",
      workspacePath: null,
      systemPrompt: "",
      permissionMode: "request_approval",
      executionMode: "host",
      status: "running",
    } as SessionView;
    let currentSession = session;
    let phase: "completion_settled" | "session_settled" | "queue_settled" = "completion_settled";
    const events: ChatStreamEvent[] = [];
    const statusWrites: string[] = [];
    const callbackSnapshots: Array<{ status: string; terminalEvents: number }> = [];
    const settlement = () => ({
      phase,
      reconciliationState: phase === "queue_settled" ? "settled" : "active",
    });
    const runSettlementService = {
      get: vi.fn(() => settlement()),
      advanceThrough: vi.fn((_runId: string, nextPhase: typeof phase) => {
        phase = nextPhase;
        return settlement();
      }),
      markNeedsReconciliation: vi.fn(),
    };
    const onRunSettled = vi.fn(() => {
      callbackSnapshots.push({
        status: currentSession.status,
        terminalEvents: events.filter(
          (event) =>
            event.type === "run_completed" ||
            event.type === "run_failed" ||
            event.type === "run_interrupted",
        ).length,
      });
      if (onRunSettled.mock.calls.length === 1) throw new Error("queue persistence failed");
      phase = "queue_settled";
    });
    const repository = {
      getSession: () => currentSession,
      updateSession: (_sessionId: string, patch: Partial<SessionView>) => {
        currentSession = { ...currentSession, ...patch };
        statusWrites.push(currentSession.status);
        return currentSession;
      },
      runInSavepoint: <T>(operation: () => T): T => operation(),
    };
    const chat = createChat({
      repository,
      runSettlementService,
      onRunSettled,
      emit: (event: ChatStreamEvent) => events.push(event),
    });
    const internal = lifecycle(chat);
    try {
      const published = internal.settleAndPublishTerminalRun({
        session,
        runId: "run-terminal",
        outcome: "completed",
        finalAssistantMessageId: null,
        artifactRevision: null,
        terminalReason: null,
      });

      expect(published).toBe(false);
      expect(phase).toBe("session_settled");
      expect(currentSession.status).toBe("running");
      expect(statusWrites).toEqual([]);
      expect(
        events.filter(
          (event) =>
            event.type === "run_completed" ||
            event.type === "run_failed" ||
            event.type === "run_interrupted",
        ),
      ).toEqual([]);
      expect(internal.pendingRunSettlements.has("session")).toBe(true);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(onRunSettled).toHaveBeenCalledTimes(2);
      expect(callbackSnapshots).toEqual([
        { status: "running", terminalEvents: 0 },
        { status: "running", terminalEvents: 0 },
      ]);
      expect(phase).toBe("queue_settled");
      expect(currentSession.status).toBe("idle");
      expect(statusWrites).toEqual(["idle"]);
      expect(
        events.filter((event) => event.type === "run_completed" && event.runId === "run-terminal"),
      ).toHaveLength(1);
      expect(internal.pendingRunSettlements.has("session")).toBe(false);
    } finally {
      await chat.shutdown();
      vi.useRealTimers();
    }
  });

  it("does not rerun a durable queue settlement after terminal publication fails", async () => {
    vi.useFakeTimers();
    const session = {
      id: "session",
      title: "Terminal publication retry fixture",
      providerId: "provider",
      modelId: "model",
      agentProfileId: "primary",
      agentMode: "code",
      workspacePath: null,
      systemPrompt: "",
      permissionMode: "request_approval",
      executionMode: "host",
      status: "running",
    } as SessionView;
    let currentSession = session;
    let phase: "session_settled" | "queue_settled" = "session_settled";
    let publicationAttempts = 0;
    const events: ChatStreamEvent[] = [];
    const settlement = () => ({
      phase,
      reconciliationState: phase === "queue_settled" ? "settled" : "active",
      revision: 1,
    });
    const runSettlementService = {
      get: vi.fn(() => settlement()),
      advanceThrough: vi.fn((_runId: string, nextPhase: typeof phase) => {
        phase = nextPhase;
        return settlement();
      }),
      markNeedsReconciliation: vi.fn(),
    };
    const onRunSettled = vi.fn(() => {
      phase = "queue_settled";
    });
    const repository = {
      getSession: () => currentSession,
      updateSession: (_sessionId: string, patch: Partial<SessionView>) => {
        publicationAttempts += 1;
        if (publicationAttempts === 1) throw new Error("terminal publication failed");
        currentSession = { ...currentSession, ...patch };
        return currentSession;
      },
      runInSavepoint: <T>(operation: () => T): T => operation(),
    };
    const chat = createChat({
      repository,
      runSettlementService,
      onRunSettled,
      emit: (event: ChatStreamEvent) => events.push(event),
    });
    const internal = lifecycle(chat);
    try {
      expect(
        internal.settleAndPublishTerminalRun({
          session,
          runId: "run-publication-retry",
          outcome: "completed",
          finalAssistantMessageId: null,
          artifactRevision: null,
          terminalReason: null,
        }),
      ).toBe(false);

      expect(phase).toBe("queue_settled");
      expect(onRunSettled).toHaveBeenCalledTimes(1);
      expect(publicationAttempts).toBe(1);
      expect(currentSession.status).toBe("running");
      expect(
        events.filter(
          (event) =>
            event.type === "run_completed" ||
            event.type === "run_failed" ||
            event.type === "run_interrupted",
        ),
      ).toEqual([]);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(onRunSettled).toHaveBeenCalledTimes(1);
      expect(publicationAttempts).toBe(2);
      expect(currentSession.status).toBe("idle");
      expect(
        events.filter(
          (event) => event.type === "run_completed" && event.runId === "run-publication-retry",
        ),
      ).toHaveLength(1);
      expect(internal.pendingRunSettlements.has("session")).toBe(false);
    } finally {
      await chat.shutdown();
      vi.useRealTimers();
    }
  });

  it("keeps publication pending when the durable settlement disappears after queue settlement", async () => {
    vi.useFakeTimers();
    const session = {
      id: "session",
      title: "Missing settlement fixture",
      providerId: "provider",
      modelId: "model",
      agentProfileId: "primary",
      agentMode: "code",
      workspacePath: null,
      systemPrompt: "",
      permissionMode: "request_approval",
      executionMode: "host",
      status: "running",
    } as SessionView;
    let ledgerAvailable = true;
    let phase: "session_settled" | "queue_settled" = "session_settled";
    const events: ChatStreamEvent[] = [];
    const updateSession = vi.fn();
    const settlement = () => ({
      phase,
      reconciliationState: phase === "queue_settled" ? "settled" : "active",
      revision: 1,
    });
    const runSettlementService = {
      get: vi.fn(() => (ledgerAvailable ? settlement() : null)),
      advanceThrough: vi.fn((_runId: string, nextPhase: typeof phase) => {
        phase = nextPhase;
        return settlement();
      }),
      markNeedsReconciliation: vi.fn(),
    };
    const onRunSettled = vi.fn(() => {
      phase = "queue_settled";
      ledgerAvailable = false;
    });
    const chat = createChat({
      repository: {
        updateSession,
        runInSavepoint: <T>(operation: () => T): T => operation(),
      },
      runSettlementService,
      onRunSettled,
      emit: (event: ChatStreamEvent) => events.push(event),
    });
    const internal = lifecycle(chat);
    try {
      expect(
        internal.settleAndPublishTerminalRun({
          session,
          runId: "run-missing-settlement",
          outcome: "completed",
          finalAssistantMessageId: null,
          artifactRevision: null,
          terminalReason: null,
        }),
      ).toBe(false);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(onRunSettled).toHaveBeenCalledTimes(1);
      expect(updateSession).not.toHaveBeenCalled();
      expect(events).toEqual([]);
      expect(internal.pendingRunSettlements.has("session")).toBe(true);
    } finally {
      await chat.shutdown();
      vi.useRealTimers();
    }
  });

  it.each([
    { deliveryStatus: "partial", reasonCode: "TEAM_FAILED", outcome: "completed" },
    { deliveryStatus: "failed", reasonCode: "ACCEPTANCE_FAILED", outcome: "completed" },
    { deliveryStatus: "blocked", reasonCode: "ACCEPTANCE_INCOMPLETE", outcome: "failed" },
  ] as const)(
    "preserves $deliveryStatus completion decisions in the settled failure event",
    ({ deliveryStatus, reasonCode, outcome }) => {
      const session = {
        id: "session",
        title: "Completion status fixture",
        providerId: "provider",
        modelId: "model",
        agentProfileId: "primary",
        agentMode: "code",
        workspacePath: null,
        systemPrompt: "",
        permissionMode: "request_approval",
        executionMode: "host",
        status: "running",
      } as SessionView;
      let currentSession = session;
      const events: ChatStreamEvent[] = [];
      const onRunSettled = vi.fn();
      const chat = createChat({
        repository: {
          getSession: () => currentSession,
          updateSession: (_sessionId: string, patch: Partial<SessionView>) => {
            currentSession = { ...currentSession, ...patch };
            return currentSession;
          },
          runInSavepoint: <T>(operation: () => T): T => operation(),
        },
        onRunSettled,
        emit: (event: ChatStreamEvent) => events.push(event),
      });
      const internal = lifecycle(chat);
      vi.spyOn(internal, "advanceCompletionSettlementAfterDecision").mockReturnValue({
        settled: true,
        decision: {
          runtimeRunId: "run-terminal",
          sessionId: "session",
          deliveryStatus,
          reasonCode,
        } as CompletionDecision,
      });

      expect(
        internal.settleAndPublishTerminalRun({
          session,
          runId: "run-terminal",
          outcome,
          finalAssistantMessageId: null,
          artifactRevision: null,
          terminalReason: null,
        }),
      ).toBe(true);

      expect(currentSession.status).toBe("error");
      expect(
        events.filter((event) => event.type === "run_completed" && event.runId === "run-terminal"),
      ).toEqual([]);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "run_failed",
          runId: "run-terminal",
          error: `COMPLETION_${reasonCode}: delivery status is ${deliveryStatus}.`,
        }),
      );
      expect(onRunSettled).toHaveBeenCalledExactlyOnceWith({
        sessionId: "session",
        runId: "run-terminal",
        outcome: "failed",
      });
    },
  );

  it("notifies Stop before aborting the parent and its current child, without stopping historical runs", () => {
    const events: string[] = [];
    const chat = new ChatService({
      repository: {
        listChildSessions: (sessionId: string) => (sessionId === "parent" ? [{ id: "child" }] : []),
      },
      approvalBroker: { cancelSession: vi.fn() },
      questionBroker: { cancelSession: vi.fn() },
      onRunStopped: (sessionId: string) => events.push(`notify:${sessionId}`),
      emit: vi.fn(),
    } as unknown as ConstructorParameters<typeof ChatService>[0]);
    const internal = lifecycle(chat);
    const parent = new AbortController();
    const currentChild = AbortSignal.any([parent.signal, new AbortController().signal]);
    const historicalChild = new AbortController();
    parent.signal.addEventListener("abort", () => events.push("abort:parent"));
    currentChild.addEventListener("abort", () => events.push("abort:current-child"));
    historicalChild.signal.addEventListener("abort", () => events.push("abort:historical-child"));
    internal.activeRuns.set("parent", parent);
    internal.activeRuns.set("child", historicalChild);

    chat.stop("parent");

    expect(events).toEqual(["notify:parent", "abort:parent", "abort:current-child"]);
    expect(currentChild.aborted).toBe(true);
    expect(historicalChild.signal.aborted).toBe(false);
  });

  it("contains Stop callback failures", () => {
    const chat = createChat({
      onRunStopped: () => {
        throw new Error("pause failed");
      },
    });

    expect(() => chat.stop("session")).not.toThrow();
  });

  it("settles SubAgent runs through the normal queue boundary but not closing or removing sessions", () => {
    const onRunSettled = vi.fn();
    const chat = createChat({ onRunSettled });
    const internal = lifecycle(chat);

    internal.deferRunSettlement({
      sessionId: "child",
      runId: "child-run",
      outcome: "completed",
      isSubagent: true,
    });
    expect(onRunSettled).toHaveBeenCalledExactlyOnceWith({
      sessionId: "child",
      runId: "child-run",
      outcome: "completed",
    });
    internal.removingSessions.set("removing", Promise.resolve());
    internal.deferRunSettlement({
      sessionId: "removing",
      runId: "removing-run",
      outcome: "completed",
      isSubagent: false,
    });
    internal.closing = true;
    internal.deferRunSettlement({
      sessionId: "closing",
      runId: "closing-run",
      outcome: "completed",
      isSubagent: false,
    });

    expect(onRunSettled).toHaveBeenCalledTimes(1);
  });

  it("keeps ordinary direct @SubAgent dispatch free of the queue parent lock", async () => {
    const onDelegatedSubagentRunStarted = vi.fn();
    const { chat } = createMentionDispatchChat({
      onDelegatedSubagentRunStarted,
    });
    const internal = lifecycle(chat);
    const delegated = vi.spyOn(internal, "startMentionedSubagentRun");
    const originalSend = chat.send.bind(chat);
    const send = vi
      .spyOn(chat, "send")
      .mockImplementation(async (input, parentSignal, resumePlan, draftSessionId) => {
        if (input.sessionId === "child") {
          internal.runPromises.set("ordinary-child-run", Promise.resolve("completed"));
          return { runId: "ordinary-child-run" };
        }
        return originalSend(input, parentSignal, resumePlan, draftSessionId);
      });

    const result = await chat.send({ sessionId: "parent", text: "@worker inspect" });

    expect(result).toEqual({ runId: "ordinary-child-run" });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "child", text: "inspect" }),
      expect.any(AbortSignal),
      false,
      "parent",
    );
    expect(delegated).not.toHaveBeenCalled();
    expect(onDelegatedSubagentRunStarted).not.toHaveBeenCalled();
    expect(internal.activeRuns.has("parent")).toBe(false);
  });

  it("routes sendQueuedPrompt direct @SubAgent through delegated tracking", async () => {
    const { chat } = createMentionDispatchChat();
    const internal = lifecycle(chat);
    const delegated = vi
      .spyOn(internal, "startMentionedSubagentRun")
      .mockResolvedValue({ runId: "queued-child-run" });

    await expect(
      chat.sendQueuedPrompt({ sessionId: "parent", text: "@worker inspect" }),
    ).resolves.toEqual({ runId: "queued-child-run" });

    expect(delegated).toHaveBeenCalledWith(
      expect.objectContaining({
        parent: expect.objectContaining({ id: "parent" }),
        childSessionId: "child",
        text: "inspect",
      }),
    );
    expect(internal.activeRuns.has("parent")).toBe(false);
  });

  it("tracks a direct @SubAgent through child cleanup without faking parent run events", async () => {
    const events: string[] = [];
    const emit = vi.fn();
    const childCompletion = deferred<ChatRunOutcome>();
    const onRunSettled = vi.fn(() => events.push("settled"));
    const chat = createChat({
      emit,
      onRunSettled,
      onDelegatedSubagentRunStarted: vi.fn(() => events.push("delegated-started")),
    });
    const internal = lifecycle(chat);
    vi.spyOn(chat, "send").mockImplementation(async (input) => {
      expect(input.sessionId).toBe("child");
      internal.runPromises.set("child-run", childCompletion.promise);
      return { runId: "child-run" };
    });

    const started = await internal.startMentionedSubagentRun({
      parent: { id: "parent" } as SessionView,
      childSessionId: "child",
      text: "inspect the queue",
      attachments: [],
      signal: new AbortController().signal,
      draftSessionId: "parent",
    });
    const tracking = internal.activeExecutions.get("parent");

    expect(started).toEqual({ runId: "child-run" });
    expect(events).toEqual(["delegated-started"]);
    expect(internal.activeRuns.has("parent")).toBe(true);
    expect(tracking).toBeDefined();
    expect(emit).not.toHaveBeenCalled();
    expect(onRunSettled).not.toHaveBeenCalled();

    childCompletion.resolve("completed");
    await tracking;

    expect(events).toEqual(["delegated-started", "settled"]);
    expect(onRunSettled).toHaveBeenCalledExactlyOnceWith({
      sessionId: "parent",
      runId: "child-run",
      outcome: "completed",
    });
    expect(internal.activeRuns.has("parent")).toBe(false);
    expect(internal.activeExecutions.has("parent")).toBe(false);
  });

  it("defers a fast delegated completion until the parent preparing send is released", async () => {
    const onRunSettled = vi.fn();
    const chat = createChat({ onRunSettled });
    const internal = lifecycle(chat);
    internal.preparingSends.set("parent", new Promise(() => undefined));
    const childCompletion = deferred<ChatRunOutcome>();
    vi.spyOn(chat, "send").mockImplementation(async () => {
      internal.runPromises.set("child-run", childCompletion.promise);
      return { runId: "child-run" };
    });

    const started = await internal.startMentionedSubagentRun({
      parent: { id: "parent" } as SessionView,
      childSessionId: "child",
      text: "fast task",
      attachments: [],
      signal: new AbortController().signal,
      draftSessionId: "parent",
    });
    const tracking = internal.activeExecutions.get("parent");
    childCompletion.resolve("completed");
    await tracking;

    expect(started).toEqual({ runId: "child-run" });
    expect(onRunSettled).not.toHaveBeenCalled();
    expect(internal.pendingRunSettlements.has("parent")).toBe(true);

    internal.preparingSends.delete("parent");
    internal.flushRunSettlement("parent");

    expect(onRunSettled).toHaveBeenCalledExactlyOnceWith({
      sessionId: "parent",
      runId: "child-run",
      outcome: "completed",
    });
  });

  it.each(["failed", "interrupted"] as const)(
    "settles a delegated %s only after the child cleanup",
    async (outcome) => {
      const onRunSettled = vi.fn();
      const chat = createChat({ onRunSettled });
      const internal = lifecycle(chat);
      const childCompletion = deferred<ChatRunOutcome>();
      vi.spyOn(chat, "send").mockImplementation(async () => {
        internal.runPromises.set("child-run", childCompletion.promise);
        return { runId: "child-run" };
      });

      await internal.startMentionedSubagentRun({
        parent: { id: "parent" } as SessionView,
        childSessionId: "child",
        text: "failing task",
        attachments: [],
        signal: new AbortController().signal,
        draftSessionId: "parent",
      });
      const tracking = internal.activeExecutions.get("parent");
      childCompletion.resolve(outcome);
      await tracking;

      expect(onRunSettled).toHaveBeenCalledExactlyOnceWith({
        sessionId: "parent",
        runId: "child-run",
        outcome,
      });
    },
  );

  it("aborts a delegated child on parent Stop and keeps the parent queue paused", async () => {
    const onRunStopped = vi.fn();
    const onRunSettled = vi.fn();
    const chat = createChat({
      repository: {
        listChildSessions: (sessionId: string) => (sessionId === "parent" ? [{ id: "child" }] : []),
      },
      onRunStopped,
      onRunSettled,
    });
    const internal = lifecycle(chat);
    const childCompletion = deferred<ChatRunOutcome>();
    let childSignal: AbortSignal | undefined;
    vi.spyOn(chat, "send").mockImplementation(async (_input, signal) => {
      childSignal = signal;
      internal.runPromises.set("child-run", childCompletion.promise);
      return { runId: "child-run" };
    });

    await internal.startMentionedSubagentRun({
      parent: { id: "parent" } as SessionView,
      childSessionId: "child",
      text: "stoppable task",
      attachments: [],
      signal: new AbortController().signal,
      draftSessionId: "parent",
    });
    const tracking = internal.activeExecutions.get("parent");

    chat.stop("parent");
    expect(onRunStopped).toHaveBeenCalledWith("parent");
    expect(childSignal?.aborted).toBe(true);

    childCompletion.resolve("interrupted");
    await tracking;

    expect(onRunSettled).toHaveBeenCalledExactlyOnceWith({
      sessionId: "parent",
      runId: "child-run",
      outcome: "interrupted",
    });
  });

  it("blocks a concurrent direct delegation and suppresses settlement during shutdown", async () => {
    const onRunSettled = vi.fn();
    const chat = createChat({ onRunSettled });
    const internal = lifecycle(chat);
    const childCompletion = deferred<ChatRunOutcome>();
    vi.spyOn(chat, "send").mockImplementation(async () => {
      internal.runPromises.set("child-run", childCompletion.promise);
      return { runId: "child-run" };
    });
    const input = {
      parent: { id: "parent" } as SessionView,
      childSessionId: "child",
      text: "exclusive task",
      attachments: [] as [],
      signal: new AbortController().signal,
      draftSessionId: "parent",
    };

    await internal.startMentionedSubagentRun(input);
    await expect(internal.startMentionedSubagentRun(input)).rejects.toThrow(
      "该会话正在运行，请先停止或等待完成。",
    );
    const tracking = internal.activeExecutions.get("parent");
    internal.closing = true;
    childCompletion.resolve("completed");
    await tracking;

    expect(onRunSettled).not.toHaveBeenCalled();
    expect(internal.activeRuns.has("parent")).toBe(false);
    expect(internal.activeExecutions.has("parent")).toBe(false);
  });

  it("settles compaction after cleanup for queue runId correlation", async () => {
    const session = {
      id: "compact-session",
      title: "Compact fixture",
      providerId: "provider",
      modelId: "model",
      agentProfileId: "primary",
      agentMode: "code",
      workspacePath: null,
      systemPrompt: "",
      permissionMode: "request_approval",
      executionMode: "host",
      status: "idle",
    } as SessionView;
    const events: unknown[] = [];
    const onRunSettled = vi.fn();
    const repository = {
      getSession: () => session,
      getProvider: () => ({ id: "provider" }),
      getModel: () => ({
        id: "model",
        providerId: "provider",
        enabled: true,
        inputModalities: ["text"],
        outputModalities: ["text"],
      }),
      hasAtLeastMessages: () => true,
      getAgentProfile: () => null,
      getSetting: () => null,
      updateSession: (_sessionId: string, patch: Record<string, unknown>) => ({
        ...session,
        ...patch,
      }),
      runInSavepoint: <T>(operation: () => T): T => operation(),
    };
    const chat = createChat({
      repository,
      onRunSettled,
      emit: (event: unknown) => events.push(event),
    });
    const internal = lifecycle(chat);
    internal.contextCompaction.prepare = vi.fn(async () => undefined);
    internal.contextCompaction.finishRun = vi.fn();

    const { runId } = chat.compactSession(session.id);
    const completion = internal.activeExecutions.get(session.id);
    expect(completion).toBeDefined();
    await completion;

    expect(onRunSettled).toHaveBeenCalledExactlyOnceWith({
      sessionId: session.id,
      runId,
      outcome: "completed",
    });
    expect(events).toContainEqual({
      type: "run_completed",
      sessionId: session.id,
      runId,
      kind: "compaction",
    });
  });

  it("reports failed when compaction cleanup throws after run_completed", async () => {
    const session = {
      id: "compact-cleanup-session",
      title: "Compact cleanup fixture",
      providerId: "provider",
      modelId: "model",
      agentProfileId: "primary",
      agentMode: "code",
      workspacePath: null,
      systemPrompt: "",
      permissionMode: "request_approval",
      executionMode: "host",
      status: "idle",
    } as SessionView;
    const onRunSettled = vi.fn();
    const chat = createChat({
      repository: {
        getSession: () => session,
        getProvider: () => ({ id: "provider" }),
        getModel: () => ({
          id: "model",
          providerId: "provider",
          enabled: true,
          inputModalities: ["text"],
          outputModalities: ["text"],
        }),
        hasAtLeastMessages: () => true,
        getAgentProfile: () => null,
        getSetting: () => null,
        updateSession: (_sessionId: string, patch: Record<string, unknown>) => ({
          ...session,
          ...patch,
        }),
        runInSavepoint: <T>(operation: () => T): T => operation(),
      },
      onRunSettled,
    });
    const internal = lifecycle(chat);
    internal.contextCompaction.prepare = vi.fn(async () => undefined);
    internal.contextCompaction.finishRun = vi.fn(() => {
      throw new Error("cleanup failed");
    });

    const { runId } = chat.compactSession(session.id);
    const completion = internal.activeExecutions.get(session.id);
    expect(completion).toBeDefined();
    await completion;

    expect(onRunSettled).toHaveBeenCalledExactlyOnceWith({
      sessionId: session.id,
      runId,
      outcome: "failed",
    });
  });
});
