import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryCollection, ParsedHistorySession } from "../../shared/history-import";
import { MODEL_CATALOG_PREFERENCES_KEY } from "../../shared/model-catalog";
import { ManagedPolicyError, type ManagedPolicyService } from "../policy/managed-policy-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { HistoryImportService } from "./history-import-service";

function session(overrides: Partial<ParsedHistorySession> = {}): ParsedHistorySession {
  return {
    source: "codex",
    sourceId: "fixture-1",
    origin: "synthetic fixture",
    title: "Example conversation",
    workspacePath: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    archived: false,
    messages: [
      {
        role: "user",
        text: `First ${"x".repeat(230)} PRIVATE_TAIL`,
        createdAt: "2026-01-01T02:00:00+02:00",
      },
      { role: "assistant", text: "Answer", createdAt: "2026-01-01T00:01:00Z" },
    ],
    warnings: [],
    ...overrides,
  };
}

function collection(sessions: ParsedHistorySession[]): HistoryCollection {
  return {
    sessions,
    sources: [{ source: "codex", status: "found", count: sessions.length, warnings: [] }],
  };
}

describe("HistoryImportService", () => {
  let database: ReturnType<typeof openDatabase>;
  let repository: Repository;
  let service: HistoryImportService;
  let records: ParsedHistorySession[];
  let providerId: string;
  let modelId: string;

  function makeService(
    options: Partial<ConstructorParameters<typeof HistoryImportService>[1]> = {},
  ) {
    service?.dispose();
    service = new HistoryImportService(repository, {
      collector: async () => collection(records),
      ...options,
    });
    return service;
  }

  function addModel(
    name: string,
    protocol: "openai_responses" | "openai_images" = "openai_responses",
  ) {
    const provider = repository.insertProvider({
      name,
      baseUrl: "https://fixture.invalid/v1",
      protocol,
      authMode: "bearer",
      customHeaderName: null,
    });
    repository.insertModel({
      providerId: provider.id,
      modelId: name,
      displayName: name,
      contextWindow: 128000,
      maxOutputTokens: 4096,
      inputModalities: ["text"],
      outputModalities: ["text"],
      toolCalls: true,
      parallelToolCalls: true,
      reasoningLevels: [],
      anthropicNoneBehavior: "disabled",
    });
    return {
      providerId: provider.id,
      modelId: repository.getProvider(provider.id)?.models[0]?.id ?? "",
    };
  }

  async function scan() {
    return service.scan({ sources: ["codex"] });
  }
  function select(result: Awaited<ReturnType<typeof scan>>, indexes = [0]) {
    return {
      scanId: result.scanId,
      candidateIds: indexes.map((index) => result.candidates[index]?.id ?? "missing"),
    };
  }

  beforeEach(() => {
    database = openDatabase(":memory:");
    repository = new Repository(database);
    ({ providerId, modelId } = addModel("first"));
    records = [session()];
    makeService();
  });

  afterEach(() => {
    service.dispose();
    database.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("previews only a bounded excerpt and isolates internal snapshots from preview mutation", async () => {
    const result = await scan();
    expect(JSON.stringify(result)).not.toContain("PRIVATE_TAIL");
    expect(result.candidates[0]?.excerpt).toHaveLength(200);
    expect(result.defaultModel).toMatchObject({ providerId, modelId });
    const preview = result.candidates[0];
    if (!preview) throw new Error("missing preview");
    preview.title = "mutated";
    preview.warnings.push("injected");
    const imported = await service.import(select(result));
    expect(imported).toMatchObject({ imported: 1, skipped: 0, messageCount: 2 });
    const saved = repository.getSession(imported.sessionIds[0] ?? "");
    expect(saved).toMatchObject({
      title: "Example conversation",
      agentMode: "code",
      providerId,
      modelId,
      permissionMode: "request_approval",
      executionMode: "host",
      agentProfileId: "primary",
      systemPrompt: "",
    });
    const messages = repository.getMessages(saved?.id ?? "");
    expect(messages.map((item) => item.role)).toEqual(["user", "assistant"]);
    expect(messages[0]?.parts).toEqual([{ type: "text", text: records[0]?.messages[0]?.text }]);
    expect(messages[0]?.createdAt).toBe("2026-01-01T00:00:00.000Z");
    expect(repository.getSetting(`history.import.${saved?.id}`)).toMatchObject({
      warnings: [],
      source: "codex",
      sourceId: "fixture-1",
    });
  });

  it("expires snapshots, invalidates them on rescan and dispose, and prevents concurrent scans", async () => {
    vi.useFakeTimers();
    const first = await scan();
    const second = await scan();
    await expect(service.import(select(first))).rejects.toThrow("过期或失效");
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    await expect(service.import(select(second))).rejects.toThrow("过期或失效");
    let finish: ((value: HistoryCollection) => void) | undefined;
    let signal: AbortSignal | undefined;
    makeService({
      collector: (_input, scanSignal) =>
        new Promise((resolve) => {
          signal = scanSignal;
          finish = resolve;
        }),
    });
    const pending = scan();
    await expect(scan()).rejects.toThrow("正在进行");
    await expect(service.import(select(second))).rejects.toThrow("正在进行");
    service.dispose();
    expect(signal?.aborted).toBe(true);
    finish?.(collection(records));
    await expect(pending).rejects.toThrow("已取消");
    await expect(scan()).rejects.toThrow("已关闭");
  });

  it("preserves incomplete-history review flags without trusting a mutated preview", async () => {
    records = [session({ requiresReview: true, warnings: ["Synthetic incomplete history"] })];
    const result = await scan();
    expect(result.candidates[0]).toMatchObject({
      requiresReview: true,
      warnings: ["Synthetic incomplete history"],
    });
    const preview = result.candidates[0];
    if (!preview) throw new Error("missing preview");
    preview.requiresReview = false;
    preview.warnings.length = 0;
    const imported = await service.import(select(result));
    expect(repository.getSetting(`history.import.${imported.sessionIds[0]}`)).toMatchObject({
      warnings: ["Synthetic incomplete history"],
    });

    records = [session({ requiresReview: false }), session({ sourceId: "legacy-no-flag" })];
    const complete = await scan();
    expect(complete.candidates.every((item) => item.requiresReview === undefined)).toBe(true);
  });

  it("deduplicates within and across batches, but permits reimport after deletion or source changes", async () => {
    records = [session(), session()];
    const first = await scan();
    const imported = await service.import(select(first, [0, 1]));
    expect(imported).toMatchObject({ imported: 1, skipped: 1 });
    let next = await scan();
    expect(next.candidates.every((item) => item.alreadyImported)).toBe(true);
    await expect(service.import(select(next, [0, 1]))).resolves.toMatchObject({
      imported: 0,
      skipped: 2,
    });
    repository.removeSession(imported.sessionIds[0] ?? "");
    next = await scan();
    expect(next.candidates.every((item) => !item.alreadyImported)).toBe(true);
    await expect(service.import(select(next))).resolves.toMatchObject({ imported: 1, skipped: 0 });
    for (const change of [
      { title: "Changed" },
      { archived: true },
      { updatedAt: "2026-02-01T00:00:00Z" },
      { messages: [{ role: "user" as const, text: "Changed body" }] },
    ]) {
      records = [session(change)];
      next = await scan();
      expect(next.candidates[0]?.alreadyImported).toBe(false);
      const saved = await service.import(select(next));
      expect(saved.imported).toBe(1);
      if (change.archived)
        expect(repository.getSession(saved.sessionIds[0] ?? "")?.archived).toBe(true);
    }
  });

  it("keeps completed sessions and permits retry when a later session fails", async () => {
    records = [session(), session({ sourceId: "fixture-2" })];
    const result = await scan();
    const insert = repository.insertImportedSessionBatched.bind(repository);
    let count = 0;
    const spy = vi
      .spyOn(repository, "insertImportedSessionBatched")
      .mockImplementation((input, messages, options) => {
        if (++count === 2) throw new Error("fixture failure");
        return insert(input, messages, options);
      });
    const first = await service.import(select(result, [0, 1]));
    expect(first).toMatchObject({ imported: 1, failed: 1, skipped: 0 });
    expect(first.completedCandidateIds).toEqual([result.candidates[0]?.id]);
    expect(repository.listSessions()).toHaveLength(1);
    expect(database.prepare("select count(*) as n from messages").get()?.n).toBe(2);
    expect(repository.listSettings("history.import.")).toHaveLength(1);
    spy.mockRestore();
    const retry = await service.import(select(result, [0, 1]));
    expect(retry).toMatchObject({ imported: 1, skipped: 1 });
    expect(retry.completedCandidateIds).toHaveLength(2);
    expect(repository.listSessions()).toHaveLength(2);
  });

  it.each(["ENOSPC", "ERR_SQLITE_ERROR"])(
    "stops on a system storage failure (%s) and leaves the remaining candidates retryable",
    async (code) => {
      records = [session(), session({ sourceId: "second" }), session({ sourceId: "third" })];
      const result = await scan();
      const insert = repository.insertImportedSessionBatched.bind(repository);
      let attempts = 0;
      const spy = vi
        .spyOn(repository, "insertImportedSessionBatched")
        .mockImplementation((input, messages, options) => {
          if (++attempts === 2)
            throw Object.assign(new Error("synthetic storage failure"), { code });
          return insert(input, messages, options);
        });
      const progress: Array<{ completed: number; stage: string }> = [];
      const first = await service.import(select(result, [0, 1, 2]), (event) => {
        progress.push({ completed: event.completed, stage: event.stage });
      });
      expect(first).toMatchObject({
        imported: 1,
        failed: 1,
        stoppedReason: expect.stringContaining("读写失败"),
      });
      expect(first.completedCandidateIds).toEqual([result.candidates[0]?.id]);
      expect(progress.at(-1)).toEqual({ completed: 2, stage: "error" });
      expect(attempts).toBe(2);
      expect(repository.listSessions()).toHaveLength(1);
      spy.mockRestore();
      const retry = await service.import(select(result, [1, 2]));
      expect(retry.imported).toBe(2);
      expect(retry.failed).toBeUndefined();
      expect(repository.listSessions()).toHaveLength(3);
    },
  );

  it("scans beyond the former conversation limit and imports beyond the former message limit", async () => {
    records = Array.from({ length: 501 }, (_, index) => session({ sourceId: `large-${index}` }));
    expect((await scan()).candidates).toHaveLength(501);
    records = [
      session({
        sourceId: "long-conversation",
        messages: Array.from({ length: 30_001 }, (_, index) => ({
          role: "user" as const,
          text: `Question ${index}`,
        })),
      }),
    ];
    const preview = await scan();
    expect(preview.candidates[0]?.messageCount).toBe(30_001);
    const result = await service.import(select(preview));
    expect(result).toMatchObject({ imported: 1, messageCount: 30_001 });
    expect(database.prepare("select count(*) as n from messages").get()?.n).toBe(30_001);
  });

  it("cancels between sessions, reports committed counts, and retries the untouched selection", async () => {
    records = [session(), session({ sourceId: "second" }), session({ sourceId: "third" })];
    const preview = await scan();
    const operationId = randomUUID();
    const progress: Array<{ completed: number; sessions: number; stage: string }> = [];
    const result = await service.import({ ...select(preview, [0, 1, 2]), operationId }, (event) => {
      progress.push({ completed: event.completed, sessions: event.sessions, stage: event.stage });
      if (event.stage === "write" && event.completed === 1) {
        expect(service.cancel(randomUUID())).toEqual({ cancelled: false });
        expect(service.cancel(operationId)).toEqual({ cancelled: true });
      }
    });
    expect(result).toMatchObject({ imported: 1, skipped: 0, messageCount: 2, cancelled: true });
    expect(result.completedCandidateIds).toEqual([preview.candidates[0]?.id]);
    expect(progress.at(-1)).toEqual({ completed: 1, sessions: 1, stage: "cancelled" });
    const retry = await service.import(select(preview, [1, 2]));
    expect(retry).toMatchObject({ imported: 2, messageCount: 4 });
    expect(repository.listSessions()).toHaveLength(3);
  });

  it("allows cancellation and unrelated writes during a single long conversation without exposing it", async () => {
    records = [
      session({
        messages: Array.from({ length: 20_000 }, (_, index) => ({
          role: "user" as const,
          text: `Message ${index}`,
        })),
      }),
    ];
    const preview = await scan();
    const operationId = randomUUID();
    const resultPromise = service.import({ ...select(preview), operationId });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const pending = database.prepare("select session_id from history_import_pending_v1").get();
    expect(typeof pending?.session_id).toBe("string");
    expect(repository.getSession(String(pending?.session_id))).toBeNull();
    expect(repository.listSessions()).toHaveLength(0);
    expect(repository.sessionPage({ archived: true }).total).toBe(0);
    repository.setSetting("unrelated.write", { survived: true });
    const cancelledAt = performance.now();
    expect(service.cancel(operationId)).toEqual({ cancelled: true });
    expect(await resultPromise).toMatchObject({ imported: 0, cancelled: true });
    expect(performance.now() - cancelledAt).toBeLessThan(1000);
    expect(repository.getSetting("unrelated.write")).toEqual({ survived: true });
    expect(database.prepare("select count(*) as n from messages").get()?.n).toBe(0);
    expect(database.prepare("select count(*) as n from history_import_pending_v1").get()?.n).toBe(
      0,
    );
    expect(await service.import(select(preview))).toMatchObject({
      imported: 1,
      messageCount: 20_000,
    });
  });

  it("stops when the chosen model changes between sessions and leaves remaining candidates retryable", async () => {
    records = [session(), session({ sourceId: "second" })];
    const preview = await scan();
    const result = await service.import(select(preview, [0, 1]), (event) => {
      if (event.stage === "write" && event.completed === 1)
        database.prepare("update models set enabled = 0 where id = ?").run(modelId);
    });
    expect(result).toMatchObject({
      imported: 1,
      stoppedReason: expect.stringContaining("模型已变化"),
    });
    expect(result.completedCandidateIds).toEqual([preview.candidates[0]?.id]);
    database.prepare("update models set enabled = 1 where id = ?").run(modelId);
    expect(await service.import(select(preview, [1]))).toMatchObject({ imported: 1 });
  });

  it("rechecks staged message digests and rolls back only the changed conversation", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mingshen-history-import-snapshots-"));
    const stageFile = join(directory, "history-stage.sqlite");
    const stage = new DatabaseSync(stageFile);
    stage.exec(
      "CREATE TABLE sessions(seq INTEGER PRIMARY KEY,data TEXT NOT NULL); CREATE TABLE messages(session_seq INTEGER,ordinal INTEGER,data TEXT NOT NULL,PRIMARY KEY(session_seq,ordinal));",
    );
    const addSession = stage.prepare("INSERT INTO sessions VALUES(?,?)");
    const addMessage = stage.prepare("INSERT INTO messages VALUES(?,?,?)");
    for (let index = 1; index <= 2; index++) {
      const item = session({
        sourceId: `stage-${index}`,
        messages: [{ role: "user", text: `Question ${index}` }],
      });
      const createdAt = new Date(item.createdAt ?? "").toISOString();
      const updatedAt = new Date(item.updatedAt ?? "").toISOString();
      const raw = { role: "user", text: `Question ${index}`, createdAt: null, kind: "text" };
      const digest = createHash("sha256")
        .update(
          JSON.stringify([
            item.source,
            item.sourceId,
            item.workspacePath,
            item.title,
            createdAt,
            updatedAt,
            false,
            [raw],
          ]),
        )
        .digest("hex");
      const { messages: _messages, ...metadata } = item;
      addSession.run(
        index,
        JSON.stringify({
          ...metadata,
          createdAt,
          updatedAt,
          messageCount: 1,
          byteCount: Buffer.byteLength(raw.text),
          excerpt: raw.text,
          digest,
        }),
      );
      addMessage.run(index, 0, JSON.stringify(raw));
    }
    stage.close();
    makeService({
      collector: async () => ({
        sessions: [],
        sources: [{ source: "codex", status: "found", count: 2, warnings: [] }],
        staging: { directory, database: stageFile },
      }),
    });
    const preview = await scan();
    const alter = new DatabaseSync(stageFile);
    alter
      .prepare("UPDATE messages SET data=? WHERE session_seq=2")
      .run(JSON.stringify({ role: "user", text: "Changed!!!", createdAt: null, kind: "text" }));
    alter.close();
    const result = await service.import(select(preview, [0, 1]));
    expect(result).toMatchObject({ imported: 1, failed: 1, messageCount: 1 });
    expect(result.completedCandidateIds).toEqual([preview.candidates[0]?.id]);
    expect(repository.listSessions()).toHaveLength(1);
    expect(database.prepare("select count(*) as n from messages").get()?.n).toBe(1);
  });

  it("groups different sources under an existing Windows workspace without merging conversations", async () => {
    const existingPath = "C:\\Work\\Shared";
    repository.insertSession({
      title: "Existing project",
      providerId,
      modelId,
      agentMode: "code",
      agentProfileId: "primary",
      workspacePath: existingPath,
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "request_approval",
      executionMode: "host",
      patchOnly: false,
    });
    records = [
      session({ source: "workbuddy", sourceId: "work", workspacePath: "c:/WORK/shared/" }),
      session({ source: "opencode", sourceId: "open", workspacePath: "C:\\Work\\Shared\\.\\" }),
      session({ source: "qoder", sourceId: "qoder", workspacePath: "c:\\work\\Shared\\sub\\.." }),
    ];
    makeService({
      collector: async () => ({
        sessions: records,
        sources: records.map((item) => ({
          source: item.source,
          status: "found",
          count: 1,
          warnings: [],
        })),
      }),
    });
    const preview = await service.scan({ sources: ["workbuddy", "opencode", "qoder"] });
    expect(preview.candidates.map((item) => item.workspacePath)).toEqual([
      existingPath,
      existingPath,
      existingPath,
    ]);
    const imported = await service.import(select(preview, [0, 1, 2]));
    expect(imported).toMatchObject({ imported: 3, messageCount: 6 });
    expect(imported.sessionIds.map((id) => repository.getSession(id)?.agentMode)).toEqual([
      "work",
      "code",
      "code",
    ]);
    expect(imported.sessionIds.map((id) => repository.getMessages(id).length)).toEqual([2, 2, 2]);
    expect(repository.sessionGroups()).toEqual([
      expect.objectContaining({ path: existingPath, total: 4 }),
    ]);
    expect(repository.sessionPage({ workspacePath: existingPath }).total).toBe(4);

    records = [session({ sourceId: "later", workspacePath: "C:/work/SHARED//" })];
    makeService();
    const later = await service.import(select(await scan()));
    expect(repository.getSession(later.sessionIds[0] ?? "")?.workspacePath).toBe(existingPath);
    expect(repository.sessionPage({ workspacePath: existingPath }).total).toBe(5);
  });

  it("uses one normalized workspace for a new mixed-source batch and reuses a group added after scan", async () => {
    records = [
      session({ sourceId: "first", workspacePath: "C:/Work/Shared/" }),
      session({ sourceId: "second", workspacePath: "c:\\work\\shared" }),
    ];
    const preview = await scan();
    expect(preview.candidates.map((item) => item.workspacePath)).toEqual([
      "C:\\Work\\Shared",
      "C:\\Work\\Shared",
    ]);
    repository.insertSession({
      title: "Created after scan",
      providerId,
      modelId,
      agentMode: "work",
      agentProfileId: "primary",
      workspacePath: "c:\\WORK\\SHARED\\",
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "request_approval",
      executionMode: "host",
      patchOnly: false,
    });
    const imported = await service.import(select(preview, [0, 1]));
    expect(imported.sessionIds.map((id) => repository.getSession(id)?.workspacePath)).toEqual([
      "c:\\WORK\\SHARED\\",
      "c:\\WORK\\SHARED\\",
    ]);
    expect(repository.sessionPage({ workspacePath: "c:\\WORK\\SHARED\\" }).total).toBe(3);
    expect((await scan()).candidates.every((item) => item.alreadyImported)).toBe(true);
  });

  it("retains policy errors and rolls back when policy changes immediately before commit", async () => {
    const denied = new ManagedPolicyError("POLICY_BLOCKED", "fixture restriction", "rev");
    let checks = 0;
    const policy = {
      assertOperational: () => {
        if (++checks === 7) throw denied;
      },
      assertCapability: () => {},
    } as unknown as ManagedPolicyService;
    makeService({ managedPolicy: policy });
    const result = await scan();
    await expect(service.import(select(result))).rejects.toThrow(denied);
    expect(repository.listSessions()).toHaveLength(0);
    expect(repository.listSettings("history.import.")).toHaveLength(0);
  });

  it("requires a fresh scan if the confirmed default model is removed or disabled", async () => {
    const alternate = addModel("second");
    const first = await scan();
    database.prepare("update models set enabled = 0 where id = ?").run(modelId);
    await expect(service.import(select(first))).rejects.toThrow("重新扫描");
    const next = await scan();
    expect(next.defaultModel).toMatchObject(alternate);
    database.prepare("delete from models where id = ?").run(alternate.modelId);
    await expect(service.import(select(next))).rejects.toThrow("重新扫描");
    const empty = await scan();
    expect(empty.defaultModel).toBeNull();
    database.prepare("update models set enabled = 1 where id = ?").run(modelId);
    await expect(service.import(select(empty))).rejects.toThrow("重新扫描");
  });

  it("respects the visible provider order and requires a rescan when that order changes", async () => {
    const second = addModel("second");
    repository.setSetting(MODEL_CATALOG_PREFERENCES_KEY, {
      providerOrder: [second.providerId, providerId],
      starredModelIds: [],
    });
    const first = await scan();
    expect(first.defaultModel).toMatchObject(second);
    repository.setSetting(MODEL_CATALOG_PREFERENCES_KEY, {
      providerOrder: [providerId, second.providerId],
      starredModelIds: [],
    });
    await expect(service.import(select(first))).rejects.toThrow("重新扫描");
    const next = await scan();
    expect(next.defaultModel).toMatchObject({ providerId, modelId });
    expect((await service.import(select(next))).defaultModel).toMatchObject({
      providerId,
      modelId,
    });
  });

  it("does not choose image-only providers and stores tool/note history solely as labeled text", async () => {
    database.prepare("update models set enabled = 0 where id = ?").run(modelId);
    addModel("images", "openai_images");
    records = [
      session({
        source: "workbuddy",
        messages: [
          { role: "assistant", kind: "tool", text: "static tool result" },
          { role: "assistant", kind: "note", text: "visible historical note" },
        ],
      }),
    ];
    makeService({
      collector: async () => ({
        sessions: records,
        sources: [{ source: "workbuddy", status: "found", count: 1, warnings: [] }],
      }),
    });
    const noModel = await service.scan({ sources: ["workbuddy"] });
    expect(noModel.defaultModel).toBeNull();
    await expect(
      service.import({ scanId: noModel.scanId, candidateIds: [noModel.candidates[0]?.id ?? ""] }),
    ).rejects.toThrow("重新扫描");
    database.prepare("update models set enabled = 1 where id = ?").run(modelId);
    const ready = await service.scan({ sources: ["workbuddy"] });
    const imported = await service.import({
      scanId: ready.scanId,
      candidateIds: [ready.candidates[0]?.id ?? ""],
    });
    expect(repository.getSession(imported.sessionIds[0] ?? "")?.agentMode).toBe("work");
    const messages = repository.getMessages(imported.sessionIds[0] ?? "");
    expect(messages.map((item) => item.parts)).toEqual([
      [{ type: "text", text: "[历史工具记录，仅供阅读]\nstatic tool result" }],
      [{ type: "text", text: "[历史备注，仅供阅读]\nvisible historical note" }],
    ]);
  });

  it("rejects invalid selection, source paths, message roles, timestamps and excessive data", async () => {
    const first = await scan();
    await expect(
      service.import({ scanId: first.scanId, candidateIds: ["forged"] }),
    ).rejects.toThrow("不属于");
    await expect(
      service.import({
        scanId: first.scanId,
        candidateIds: [first.candidates[0]?.id ?? "", first.candidates[0]?.id ?? ""],
      }),
    ).rejects.toThrow("选择无效");
    await expect(
      service.scan({
        sources: ["codex"],
        customPaths: [
          { source: "codex", path: process.cwd() },
          { source: "codex", path: process.cwd() },
        ],
      }),
    ).rejects.toThrow("只能选择一个");
    await expect(
      service.scan({ sources: ["codex"], customPaths: [{ source: "codex", path: "relative" }] }),
    ).rejects.toThrow("本地绝对路径");
    for (const bad of [
      session({ requiresReview: "true" as unknown as boolean }),
      session({ messages: [{ role: "system" as "user", text: "no" }] }),
      session({ messages: [{ role: "user", text: "\0" }] }),
      session({ createdAt: "invalid" }),
      session({ messages: [{ role: "user", text: "a".repeat(8 * 1024 * 1024 + 1) }] }),
    ]) {
      records = [bad];
      await expect(scan()).rejects.toThrow("扫描结果无效或超出");
    }
  });

  it("leaves unrecognized historical workspaces unbound and warns without losing the session", async () => {
    records = [session({ workspacePath: "relative/old-project" })];
    const result = await scan();
    expect(result.candidates[0]).toMatchObject({ workspacePath: null });
    expect(result.candidates[0]?.warnings.join(" ")).toContain("未绑定工作目录");
    const saved = await service.import(select(result));
    expect(repository.getSession(saved.sessionIds[0] ?? "")?.workspacePath).toBeNull();
    if (process.platform === "win32") {
      records = [session({ workspacePath: "/Users/old-project" })];
      const crossPlatform = await scan();
      expect(crossPlatform.candidates[0]?.workspacePath).toBeNull();
      await expect(
        service.scan({
          sources: ["codex"],
          customPaths: [{ source: "codex", path: "\\relative-to-drive" }],
        }),
      ).rejects.toThrow("本地绝对路径");
    }
  });
});
