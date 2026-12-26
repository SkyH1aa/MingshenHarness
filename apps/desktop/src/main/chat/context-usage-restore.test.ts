import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContextUsageView, MessagePart } from "../../shared/domain";
import type { ProviderService } from "../providers/provider-service";
import { responsesEndpointKey } from "../providers/responses-state";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { ContextCompactionService } from "./context-compaction-service";

afterEach(() => vi.restoreAllMocks());

function fixture(path = ":memory:") {
  const database = openDatabase(path);
  const repository = new Repository(database);
  const provider = repository.insertProvider({
    name: "Fixture",
    baseUrl: "https://fixture.invalid/v1",
    protocol: "openai_responses",
    authMode: "bearer",
    customHeaderName: null,
  });
  const addModel = (name: string, window = 200000) => {
    repository.insertModel({
      providerId: provider.id,
      modelId: name,
      displayName: name,
      contextWindow: window,
      maxOutputTokens: 4096,
      inputModalities: ["text"],
      outputModalities: ["text"],
      toolCalls: true,
      parallelToolCalls: true,
      reasoningLevels: [],
      anthropicNoneBehavior: "disabled",
    });
    return repository
      .getProvider(provider.id)
      ?.models.find((model) => model.modelId === name) as NonNullable<
      ReturnType<Repository["getModel"]>
    >;
  };
  const model = addModel("current");
  const session = repository.insertSession({
    title: "Existing",
    providerId: provider.id,
    modelId: model.id,
    agentProfileId: "primary",
    workspacePath: null,
    systemPrompt: "Preserve constraints",
    reasoningLevel: null,
    permissionMode: "request_approval",
    executionMode: "host",
    patchOnly: false,
  });
  const providers = {
    getActiveApiKey: vi.fn(() => {
      throw new Error("Restoring must not request credentials");
    }),
  } as unknown as ProviderService;
  const createService = () =>
    new ContextCompactionService(
      repository,
      providers,
      `${process.cwd()}/resources/prompts`,
      vi.fn(),
    );
  const service = createService();
  const append = (text: string) =>
    repository.appendMessage({
      sessionId: session.id,
      role: "user",
      parts: [{ type: "text", text }],
    });
  const input = {
    session,
    provider,
    model,
    systemPrompt: "System",
    tools: [],
    runId: "existing-run",
    signal: new AbortController().signal,
  };
  return {
    database,
    repository,
    provider,
    model,
    session,
    providers,
    service,
    append,
    input,
    addModel,
    createService,
  };
}

async function prepareLargeCheckpoint(f: ReturnType<typeof fixture>) {
  const insert = f.database.prepare(
    "insert into messages (id, session_id, seq, role, parts_json, created_at) values (?, ?, ?, ?, ?, ?)",
  );
  const createdAt = "2026-01-01T00:00:00.000Z";
  const parts = JSON.stringify([{ type: "text", text: "Earlier verified fixture content" }]);
  f.database.exec("begin");
  for (let seq = 1; seq <= 1050; seq++)
    insert.run(`large-${seq}`, f.session.id, seq, "assistant", parts, createdAt);
  f.database.exec("commit");
  const user = f.append("Current user task");
  f.repository.setSetting(`context.checkpoint.${f.session.id}`, {
    id: "large-checkpoint",
    throughSeq: 1050,
    throughId: "large-1050",
    summary: "Verified short summary",
    createdAt,
  });
  await f.service.prepare(f.input);
  return user;
}

function appendDisplaySummary(f: ReturnType<typeof fixture>) {
  return f.repository.appendMessage({
    sessionId: f.session.id,
    role: "assistant",
    parts: [
      {
        type: "run_summary",
        summary: { runId: "existing-run", durationMs: 1, toolCount: 0, fileChanges: [] },
      },
    ],
  });
}

function legacyUsageConfiguration(
  f: ReturnType<typeof fixture>,
  session = f.session,
  provider = f.provider,
  model = f.model,
): Record<string, unknown> {
  const configuration = (
    f.service as unknown as {
      usageConfiguration: (
        session: typeof f.session,
        provider: typeof f.provider,
        model: typeof f.model,
      ) => Record<string, unknown>;
    }
  ).usageConfiguration(session, provider, model);
  const { contextAccountingVersion: _accountingVersion, ...legacy } = configuration;
  return legacy;
}

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

describe("context usage restoration", () => {
  it("restores bounded request and provider usage for a large checkpoint across SQLite reopen", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-large-context-restore-"));
    const path = join(root, "test.db");
    const f = fixture(path);
    let reopened: ReturnType<typeof openDatabase> | undefined;
    const network = vi.spyOn(globalThis, "fetch");
    try {
      await prepareLargeCheckpoint(f);
      const initial = f.service.state(f.session.id);
      expect(f.repository.getSetting(`context.snapshot.${f.session.id}`)).toMatchObject({
        version: 3,
        usedTokens: initial?.usedTokens,
      });
      expect(await f.createService().restore(f.session.id)).toMatchObject({
        usedTokens: initial?.usedTokens,
        source: "estimate",
        estimateScope: "request",
        restored: true,
      });
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "assistant",
        parts: [{ type: "text", text: "Completed response" }],
      });
      f.service.recordResponse(f.input, { inputTokens: 32000, outputTokens: 500 });
      const saved = f.service.state(f.session.id) as ContextUsageView;
      expect(saved).toMatchObject({ usedTokens: 32500, source: "provider" });
      const snapshot = f.repository.getSetting(`context.snapshot.${f.session.id}`);
      expect(snapshot).toMatchObject({ version: 3, usedTokens: 32500 });
      appendDisplaySummary(f);
      f.database.close();
      reopened = openDatabase(path);
      const repository = new Repository(reopened);
      const fullHistory = vi.spyOn(repository, "getMessages");
      const restored = await new ContextCompactionService(
        repository,
        f.providers,
        `${process.cwd()}/resources/prompts`,
        vi.fn(),
      ).restore(f.session.id);
      expect(restored).toMatchObject({
        usedTokens: 32500,
        source: "provider",
        restored: true,
        updatedAt: saved.updatedAt,
      });
      expect(fullHistory).not.toHaveBeenCalled();
      expect(network).not.toHaveBeenCalled();
      expect(f.providers.getActiveApiKey).not.toHaveBeenCalled();
    } finally {
      if (reopened) reopened.close();
      else f.database.close();
      if (resolve(root).startsWith(resolve(tmpdir()) + sep))
        await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    "append",
    "same-size edit",
    "delete",
    "move rewritten message into summary tail",
    "checkpoint",
    "configuration",
  ] as const)("invalidates a large-history durable snapshot after %s", async (mutation) => {
    const f = fixture();
    try {
      await prepareLargeCheckpoint(f);
      f.service.recordResponse(f.input, { inputTokens: 32000, outputTokens: 500 });
      expect((await f.createService().restore(f.session.id))?.source).toBe("provider");
      if (mutation !== "move rewritten message into summary tail") appendDisplaySummary(f);
      if (mutation === "append") f.append("New user request");
      else if (mutation === "same-size edit") {
        const row = f.database
          .prepare("select parts_json from messages where id = ?")
          .get("large-500") as { parts_json: string };
        const replacement = row.parts_json.replace("fixture", "FIxture");
        expect(replacement.length).toBe(row.parts_json.length);
        f.database
          .prepare("update messages set parts_json = ? where id = ?")
          .run(replacement, "large-500");
      } else if (mutation === "delete")
        f.database.prepare("delete from messages where id = ?").run("large-500");
      else if (mutation === "move rewritten message into summary tail")
        f.database.prepare("update messages set seq = ?, parts_json = ? where id = ?").run(
          1052,
          JSON.stringify([
            {
              type: "run_summary",
              summary: { runId: "existing-run", durationMs: 1, toolCount: 0, fileChanges: [] },
            },
          ]),
          "large-500",
        );
      else if (mutation === "checkpoint")
        f.repository.setSetting(`context.checkpoint.${f.session.id}`, {
          id: "different-checkpoint",
          throughSeq: 1050,
          throughId: "large-1050",
          summary: "Changed summary",
          createdAt: "2026-01-01T00:00:00.000Z",
        });
      else f.repository.updateSession(f.session.id, { systemPrompt: "Changed prompt" });
      const restored = await f.createService().restore(f.session.id);
      expect(restored?.source).toBe(mutation === "append" ? "provider" : "estimate");
      expect(restored?.estimateScope).toBe("local");
      expect(restored?.usedTokens).not.toBe(32500);
      if (mutation === "append")
        expect(f.repository.getSetting(`context.snapshot.${f.session.id}`)).toMatchObject({
          version: 3,
        });
      else expect(f.repository.getSetting(`context.snapshot.${f.session.id}`)).toBeNull();
    } finally {
      f.database.close();
    }
  });

  it("does not persist a large-history snapshot without a durable revision marker", async () => {
    const f = fixture();
    try {
      vi.spyOn(f.repository, "getSessionHistoryRevision").mockReturnValue({
        epoch: "",
        revision: 0,
        rewriteRevision: 0,
      });
      await prepareLargeCheckpoint(f);
      f.service.recordResponse(f.input, { inputTokens: 32000, outputTokens: 500 });
      expect(f.repository.getSetting(`context.snapshot.${f.session.id}`)).toBeNull();
      expect((await f.createService().restore(f.session.id))?.source).toBe("estimate");
    } finally {
      f.database.close();
    }
  });

  it("does not persist stale request usage when configuration changes during the request", async () => {
    const f = fixture();
    try {
      await prepareLargeCheckpoint(f);
      f.repository.updateSession(f.session.id, {
        systemPrompt: "Changed while request was running",
      });
      f.service.recordResponse(f.input, { inputTokens: 32000, outputTokens: 500 });
      expect(f.repository.getSetting(`context.snapshot.${f.session.id}`)).toBeNull();
      expect(await f.createService().restore(f.session.id)).toMatchObject({
        source: "estimate",
        estimateScope: "local",
      });
    } finally {
      f.database.close();
    }
  });

  it("keeps the durable snapshot when another session changes", async () => {
    const f = fixture();
    try {
      await prepareLargeCheckpoint(f);
      f.service.recordResponse(f.input, { inputTokens: 32000, outputTokens: 500 });
      const other = f.repository.insertSession({
        title: "Unrelated fixture",
        providerId: f.provider.id,
        modelId: f.model.id,
        agentProfileId: "primary",
        workspacePath: null,
        systemPrompt: "",
        reasoningLevel: null,
        permissionMode: "request_approval",
        executionMode: "host",
        patchOnly: false,
      });
      f.repository.appendMessage({
        sessionId: other.id,
        role: "user",
        parts: [{ type: "text", text: "Other session" }],
      });
      expect(await f.createService().restore(f.session.id)).toMatchObject({
        usedTokens: 32500,
        source: "provider",
        restored: true,
      });
    } finally {
      f.database.close();
    }
  });

  it("keeps published context timestamps increasing across a backward clock and deleted view", async () => {
    const f = fixture();
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_700_000_100_000);
    try {
      const first = await f.service.restore(f.session.id);
      expect(first).not.toBeNull();
      f.repository.removeSetting(`context.view.${f.session.id}`);
      f.repository.removeSetting(`context.snapshot.${f.session.id}`);
      f.append("A new message after rewind");
      clock.mockReturnValue(1_700_000_000_000);
      const second = await f.service.restore(f.session.id);
      expect(Date.parse(second?.updatedAt ?? "")).toBeGreaterThan(
        Date.parse(first?.updatedAt ?? ""),
      );
      expect(f.service.state(f.session.id)?.updatedAt).toBe(second?.updatedAt);
    } finally {
      f.database.close();
    }
  });

  it("retains provider-calibrated counts across an actual SQLite close/reopen, including UI-only summaries", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-context-restore-"));
    const path = join(root, "test.db");
    const f = fixture(path);
    let reopened: ReturnType<typeof openDatabase> | undefined;
    const network = vi.spyOn(globalThis, "fetch");
    try {
      f.append("Original task");
      f.service.recordResponse(f.input, { inputTokens: 32000, outputTokens: 500 });
      const saved = f.service.state(f.session.id) as ContextUsageView;
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "assistant",
        parts: [
          {
            type: "run_summary",
            summary: { runId: "existing-run", durationMs: 400, toolCount: 0, fileChanges: [] },
          },
        ],
      });
      f.database.close();
      reopened = openDatabase(path);
      const repository = new Repository(reopened);
      const restored = await new ContextCompactionService(
        repository,
        f.providers,
        `${process.cwd()}/resources/prompts`,
        vi.fn(),
      ).restore(f.session.id);
      expect(restored).toMatchObject({
        usedTokens: saved.usedTokens,
        source: "provider",
        restored: true,
        modelId: f.model.id,
        updatedAt: saved.updatedAt,
      });
      expect(network).not.toHaveBeenCalled();
      expect(f.providers.getActiveApiKey).not.toHaveBeenCalled();
    } finally {
      if (reopened) reopened.close();
      else f.database.close();
      if (resolve(root).startsWith(resolve(tmpdir()) + sep))
        await rm(root, { recursive: true, force: true });
    }
  });

  it("recovers old usage views missing model identity from matching durable observations", async () => {
    const f = fixture();
    try {
      f.append("Existing task");
      f.service.recordResponse(f.input, { inputTokens: 32000, outputTokens: 500 });
      const saved = f.service.state(f.session.id) as ContextUsageView;
      const { providerId: _provider, modelId: _model, ...legacy } = saved;
      f.repository.setSetting(`context.view.${f.session.id}`, legacy);
      f.repository.removeSetting(`context.snapshot.${f.session.id}`);
      const restored = await f.createService().restore(f.session.id);
      expect(restored).toMatchObject({
        providerId: f.provider.id,
        modelId: f.model.id,
        usedTokens: 32500,
        restored: true,
      });
      expect(f.service.state(f.session.id)?.modelId).toBe(f.model.id);
    } finally {
      f.database.close();
    }
  });

  it("migrates a retained legacy-valid small snapshot instead of restoring its inflated count", async () => {
    const f = fixture();
    try {
      const session = f.repository.updateSession(f.session.id, { modelId: f.model.id });
      f.append("Existing task");
      f.service.recordResponse({ ...f.input, session }, { inputTokens: 128_624, outputTokens: 0 });
      const saved = f.service.state(f.session.id) as ContextUsageView;
      const observation = f.repository.getSetting(`context.observation.${f.session.id}`) as Record<
        string,
        unknown
      >;
      const {
        configuration: _observationConfiguration,
        history: _observationHistory,
        ...legacyObservation
      } = observation;
      f.repository.setSetting(`context.observation.${f.session.id}`, legacyObservation);
      const legacyHistory = (
        f.service as unknown as {
          smallHistorySignature: (sessionId: string) => string | null;
        }
      ).smallHistorySignature(f.session.id);
      const legacySnapshot = hash({
        ...legacyUsageConfiguration(f, session),
        history: legacyHistory,
      });
      const inflated = 214_376;
      f.repository.setSetting(`context.snapshot.${f.session.id}`, legacySnapshot);
      f.repository.setSetting(`context.view.${f.session.id}`, {
        ...saved,
        usedTokens: inflated,
        source: "estimate",
        estimateScope: "local",
        updatedAt: "2026-12-09T00:00:00.000Z",
      });
      const restored = await f.createService().restore(f.session.id);
      expect(restored).toMatchObject({
        usedTokens: 128_624,
        source: "provider",
        restored: true,
      });
      expect(restored?.usedTokens).not.toBe(inflated);
      expect(f.repository.getSetting(`context.snapshot.${f.session.id}`)).not.toBe(legacySnapshot);
    } finally {
      f.database.close();
    }
  });

  it("migrates a retained legacy-valid large snapshot through the provider observation", async () => {
    const f = fixture();
    try {
      await prepareLargeCheckpoint(f);
      f.service.recordResponse(f.input, { inputTokens: 128_624, outputTokens: 0 });
      const saved = f.service.state(f.session.id) as ContextUsageView;
      const observation = f.repository.getSetting(`context.observation.${f.session.id}`) as Record<
        string,
        unknown
      >;
      const {
        configuration: _observationConfiguration,
        history: _observationHistory,
        ...legacyObservation
      } = observation;
      f.repository.setSetting(`context.observation.${f.session.id}`, legacyObservation);
      const currentSnapshot = f.repository.getSetting(`context.snapshot.${f.session.id}`) as Record<
        string,
        unknown
      >;
      const inflated = 214_376;
      f.repository.setSetting(`context.snapshot.${f.session.id}`, {
        ...currentSnapshot,
        version: 2,
        configuration: hash(legacyUsageConfiguration(f)),
        usedTokens: inflated,
        source: "estimate",
        estimateScope: "local",
        updatedAt: "2026-12-09T00:00:00.000Z",
      });
      f.repository.setSetting(`context.view.${f.session.id}`, {
        ...saved,
        usedTokens: inflated,
        source: "estimate",
        estimateScope: "local",
        updatedAt: "2026-12-09T00:00:00.000Z",
      });
      expect(currentSnapshot).toMatchObject({ version: 3 });
      expect(
        (
          f.service as unknown as {
            matchesLegacyUsageSnapshot: (
              session: typeof f.session,
              provider: typeof f.provider,
              model: typeof f.model,
              saved: ContextUsageView,
            ) => boolean;
          }
        ).matchesLegacyUsageSnapshot(
          f.repository.getSession(f.session.id) as typeof f.session,
          f.provider,
          f.model,
          {
            ...saved,
            usedTokens: inflated,
            source: "estimate",
            estimateScope: "local",
            updatedAt: "2026-12-09T00:00:00.000Z",
          },
        ),
      ).toBe(true);

      const restored = await f.createService().restore(f.session.id);
      expect(restored).toMatchObject({
        usedTokens: 128_624,
        source: "provider",
        restored: true,
      });
      expect(f.repository.getSetting(`context.snapshot.${f.session.id}`)).toMatchObject({
        version: 3,
        usedTokens: 128_624,
      });
    } finally {
      f.database.close();
    }
  });

  it("estimates empty chats and forks immediately without a model call, then persists that estimate", async () => {
    const f = fixture();
    const network = vi.spyOn(globalThis, "fetch");
    try {
      const empty = await f.service.restore(f.session.id);
      expect(empty).toMatchObject({
        source: "estimate",
        estimateScope: "local",
        modelId: f.model.id,
        restored: false,
      });
      expect(empty?.usedTokens).toBeGreaterThan(0);
      f.append("Full conversation context. ".repeat(100));
      const source = await f.service.restore(f.session.id);
      const fork = f.repository.forkSession(f.session.id);
      expect((await f.service.restore(fork.id))?.usedTokens).toBe(source?.usedTokens);
      expect(await f.createService().restore(fork.id)).toMatchObject({
        usedTokens: source?.usedTokens,
        restored: true,
      });
      expect(network).not.toHaveBeenCalled();
    } finally {
      f.database.close();
    }
  });

  it("does not reuse old calibrated usage after switching model, system prompt or rewriting history", async () => {
    const f = fixture();
    try {
      f.append("Existing task");
      f.service.recordResponse(f.input, { inputTokens: 100000, outputTokens: 500 });
      const other = f.addModel("other", 128000);
      f.repository.updateSession(f.session.id, { modelId: other.id });
      const switched = await f.service.restore(f.session.id);
      expect(switched).toMatchObject({
        modelId: other.id,
        contextWindow: 128000,
        source: "estimate",
      });
      expect(switched?.usedTokens).toBeLessThan(100500);
      f.repository.updateSession(f.session.id, {
        modelId: f.model.id,
        systemPrompt: "New prompt ".repeat(300),
      });
      expect((await f.service.restore(f.session.id))?.source).toBe("estimate");
      f.repository.deleteMessagesFromSeq(f.session.id, 1);
      expect(f.repository.getSetting(`context.snapshot.${f.session.id}`)).toBeNull();
      f.append("Replacement");
      const rewritten = await f.service.restore(f.session.id);
      expect(rewritten?.source).toBe("estimate");
      expect(rewritten?.usedTokens).toBeLessThan(100500);
      f.repository.removeSession(f.session.id);
      expect(await f.service.restore(f.session.id)).toBeNull();
      expect(f.repository.getSetting(`context.snapshot.${f.session.id}`)).toBeNull();
    } finally {
      f.database.close();
    }
  });

  it("uses effective summaries instead of the uncompressed transcript when estimating old chats", async () => {
    const f = fixture();
    try {
      const original = f.append("Long original facts. ".repeat(1500));
      f.append("Continue the task");
      const before = await f.service.restore(f.session.id);
      f.repository.setSetting(`context.checkpoint.${f.session.id}`, {
        id: "summary",
        throughSeq: original.seq,
        throughId: original.id,
        summary: "Short known facts",
        createdAt: original.createdAt,
      });
      const restored = await f.createService().restore(f.session.id);
      expect(restored?.usedTokens).toBeLessThan(before?.usedTokens ?? 0);
      expect(restored?.lastCompactedAt).toBe(original.createdAt);
      expect(f.repository.getMessages(f.session.id)).toHaveLength(2);
    } finally {
      f.database.close();
    }
  });

  it("uses bounded metadata for large histories and invalidates its cache on same-size edits", async () => {
    const f = fixture();
    const network = vi.spyOn(globalThis, "fetch");
    try {
      const message = f.append("Initial content");
      const sample = f.repository.getMessageStorageSample.bind(f.repository);
      const sampleSpy = vi
        .spyOn(f.repository, "getMessageStorageSample")
        .mockImplementation((sessionId, afterSeq = 0) => {
          const actual = sample(sessionId, afterSeq);
          return afterSeq === 0
            ? { ...actual, count: 1001, bytes: actual.bytes * 1001, sampled: true }
            : actual;
        });
      const messages = vi.spyOn(f.repository, "getMessages");
      const legacyStamp = vi.spyOn(f.repository, "contextHistoryStamp");
      const first = await f.service.restore(f.session.id);
      expect(first).toMatchObject({
        source: "estimate",
        estimateScope: "local",
        notice: expect.stringContaining("可能偏高或偏低"),
      });
      expect(first?.usedTokens).toBeGreaterThan(0);
      expect(f.repository.getSetting(`context.snapshot.${f.session.id}`)).toBeNull();
      await f.service.restore(f.session.id);
      const stableCalls = sampleSpy.mock.calls.length;
      await f.service.restore(f.session.id);
      expect(sampleSpy).toHaveBeenCalledTimes(stableCalls);

      f.database
        .prepare("update messages set parts_json = ? where id = ?")
        .run(JSON.stringify([{ type: "text", text: "Revised content" }]), message.id);
      await f.service.restore(f.session.id);
      expect(sampleSpy).toHaveBeenCalledTimes(stableCalls + 1);
      expect(messages).not.toHaveBeenCalled();
      expect(legacyStamp).not.toHaveBeenCalled();
      expect(network).not.toHaveBeenCalled();
      expect(f.providers.getActiveApiKey).not.toHaveBeenCalled();
    } finally {
      f.database.close();
    }
  });

  it("estimates a large checkpoint from its summary and bounded tail, and rejects a missing anchor", async () => {
    const f = fixture();
    try {
      const original = f.append("Original user requirements");
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "assistant",
        parts: [{ type: "text", text: "Recent work" }],
      });
      const sample = f.repository.getMessageStorageSample.bind(f.repository);
      vi.spyOn(f.repository, "getMessageStorageSample").mockImplementation(
        (sessionId, afterSeq = 0) => {
          const actual = sample(sessionId, afterSeq);
          return afterSeq === 0 ? { count: 2000, bytes: 6 * 1024 * 1024, sampled: true } : actual;
        },
      );
      const messages = vi.spyOn(f.repository, "getMessages");
      const before = await f.service.restore(f.session.id);
      f.repository.setSetting(`context.checkpoint.${f.session.id}`, {
        id: "summary",
        throughSeq: original.seq,
        throughId: original.id,
        summary: "Short known facts",
        createdAt: original.createdAt,
      });
      const compacted = await f.service.restore(f.session.id);
      expect(compacted?.usedTokens).toBeLessThan(before?.usedTokens ?? 0);
      expect(compacted?.lastCompactedAt).toBe(original.createdAt);
      expect(compacted?.source).toBe("estimate");
      f.database.prepare("delete from messages where id = ?").run(original.id);
      const missing = await f.service.restore(f.session.id);
      expect(missing?.lastCompactedAt).toBeNull();
      expect(missing?.usedTokens).toBeGreaterThan(compacted?.usedTokens ?? 0);
      expect(messages).not.toHaveBeenCalled();
    } finally {
      f.database.close();
    }
  });

  it("invalidates a small-history snapshot when a message changes without changing its id or length", async () => {
    const f = fixture();
    try {
      const message = f.append("Initial content");
      f.service.recordResponse(f.input, { inputTokens: 32000, outputTokens: 500 });
      expect((await f.service.restore(f.session.id))?.source).toBe("provider");
      f.database
        .prepare("update messages set parts_json = ? where id = ?")
        .run(JSON.stringify([{ type: "text", text: "Revised content" }]), message.id);
      const restored = await f.service.restore(f.session.id);
      expect(restored?.source).toBe("estimate");
      expect(restored?.usedTokens).toBeLessThan(32500);
    } finally {
      f.database.close();
    }
  });

  it("restores a checkpoint snapshot from its effective history and invalidates edits to the retained user message", async () => {
    const f = fixture();
    try {
      const user = f.append("Initial content");
      const through = f.repository.appendMessage({
        sessionId: f.session.id,
        role: "assistant",
        parts: [{ type: "text", text: "Earlier work" }],
      });
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "assistant",
        parts: [{ type: "text", text: "Recent work" }],
      });
      f.repository.setSetting(`context.checkpoint.${f.session.id}`, {
        id: "summary",
        throughSeq: through.seq,
        throughId: through.id,
        summary: "Short known facts",
        createdAt: through.createdAt,
      });
      const fullHistory = vi.spyOn(f.repository, "getMessages");
      f.service.recordResponse(f.input, { inputTokens: 32000, outputTokens: 500 });
      expect(f.repository.getSetting(`context.snapshot.${f.session.id}`)).toEqual(
        expect.any(String),
      );
      expect(await f.createService().restore(f.session.id)).toMatchObject({
        usedTokens: 32500,
        source: "provider",
        restored: true,
      });
      f.database
        .prepare("update messages set parts_json = ? where id = ?")
        .run(JSON.stringify([{ type: "text", text: "Revised content" }]), user.id);
      const restored = await f.createService().restore(f.session.id);
      expect(restored?.source).toBe("estimate");
      expect(restored?.usedTokens).toBeLessThan(32500);
      expect(fullHistory).not.toHaveBeenCalled();
    } finally {
      f.database.close();
    }
  });

  it.each(["responses_state", "provider_state"] as const)(
    "invalidates a small-history snapshot when %s changes without changing its length",
    async (kind) => {
      const f = fixture();
      try {
        f.append("Existing task");
        const part: MessagePart =
          kind === "responses_state"
            ? {
                type: "responses_state",
                providerId: f.provider.id,
                modelId: f.model.modelId,
                endpointKey: responsesEndpointKey(f.provider.baseUrl),
                items: [{ type: "reasoning", encrypted_content: "opaque-a", summary: [] }],
              }
            : {
                type: "provider_state",
                state: {
                  family: "gemini",
                  protocol: "gemini_generate_content",
                  providerId: f.provider.id,
                  modelId: f.model.modelId,
                  endpointKey: "fixture",
                  payload: { content: "opaque-a" },
                },
              };
        const message = f.repository.appendMessage({
          sessionId: f.session.id,
          role: "assistant",
          parts: [part],
        });
        f.service.recordResponse(f.input, { inputTokens: 32000, outputTokens: 500 });
        expect((await f.service.restore(f.session.id))?.source).toBe("provider");
        const oldParts = JSON.stringify([part]);
        const newParts = oldParts.replace("opaque-a", "opaque-b");
        expect(newParts.length).toBe(oldParts.length);
        f.database
          .prepare("update messages set parts_json = ? where id = ?")
          .run(newParts, message.id);
        const restored = await f.service.restore(f.session.id);
        expect(restored?.source).toBe("estimate");
        expect(restored?.usedTokens).toBeLessThan(32500);
      } finally {
        f.database.close();
      }
    },
  );

  it("keeps interruption diagnostics visible and repairs corrupt saved counts", async () => {
    const f = fixture();
    try {
      f.append("Existing task");
      f.service.recordResponse(f.input, { inputTokens: 32000, outputTokens: 500 });
      f.repository.setSetting(`context.view.${f.session.id}`, {
        ...f.service.state(f.session.id),
        state: "compacting",
      });
      expect(await f.createService().restore(f.session.id)).toMatchObject({
        state: "failed",
        usedTokens: 32500,
        error: expect.stringContaining("已中断"),
      });
      f.repository.setSetting(`context.view.${f.session.id}`, {
        ...f.service.state(f.session.id),
        usedTokens: -100,
      });
      expect((await f.service.restore(f.session.id))?.usedTokens).toBeGreaterThan(0);
      f.database.prepare("delete from models where id = ?").run(f.model.id);
      expect(await f.service.restore(f.session.id)).toBeNull();
    } finally {
      f.database.close();
    }
  });
});
