import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalModelPreview } from "../../shared/local-models";
import { ManagedPolicyError, type ManagedPolicyService } from "../policy/managed-policy-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { SecretStore } from "../storage/secret-store";
import { parseCommandCodeModels, parseDeepSeekHarnessModels } from "./local-model-cli";
import { parseQoderModels } from "./local-model-extra-ide";
import {
  type DetectedLocalProvider,
  type LocalModelCollector,
  LocalModelImportService,
} from "./local-model-import-service";
import { ProviderService } from "./provider-service";

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`encrypted:${value}`),
    decryptString: (value: Buffer) => value.toString().replace(/^encrypted:/, ""),
  },
}));

const syntheticKey = ["fixture", "credential", "value"].join("-");
const alternateKey = ["fixture", "alternate", "credential"].join("-");

function model(modelId: string): LocalModelPreview {
  return {
    modelId,
    displayName: modelId,
    contextWindow: 100_000,
    maxOutputTokens: 4096,
    inputModalities: ["text"],
    outputModalities: ["text"],
    toolCalls: false,
    parallelToolCalls: false,
    reasoningLevels: [],
  };
}

function candidate(overrides: Partial<DetectedLocalProvider> = {}): DetectedLocalProvider {
  return {
    source: "codex",
    name: "Fixture provider",
    baseUrl: "https://fixture.invalid/v1",
    protocol: "openai_responses",
    authMode: "bearer",
    origin: "fixture configuration",
    apiKey: syntheticKey,
    models: [model("fixture-model")],
    warnings: ["Capabilities are defaults"],
    ...overrides,
  };
}

function collector(candidates: DetectedLocalProvider[]): LocalModelCollector {
  return async () => ({
    candidates,
    sources: [
      { source: "codex", status: "found", candidates: candidates.length, message: "fixture" },
    ],
  });
}

describe("LocalModelImportService", () => {
  let database: ReturnType<typeof openDatabase>;
  let repository: Repository;
  let providerService: ProviderService;
  let service: LocalModelImportService;

  beforeEach(() => {
    database = openDatabase(":memory:");
    repository = new Repository(database);
    providerService = new ProviderService(repository, new SecretStore(database));
    service = new LocalModelImportService(repository, providerService, {
      collector: collector([candidate()]),
    });
  });

  afterEach(() => {
    service.dispose();
    database.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("never exposes keys in previews and does not trust mutated preview objects", async () => {
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: collector([
        candidate({ name: `Name ${syntheticKey}`, warnings: [`warning ${syntheticKey}`] }),
      ]),
    });
    const scan = await service.scan({ sources: ["codex"] });
    expect(JSON.stringify(scan)).not.toContain(syntheticKey);
    expect(scan.candidates[0]?.credentialAvailable).toBe(true);
    const preview = scan.candidates[0];
    if (!preview) throw new Error("fixture preview missing");
    preview.models.push(model("injected"));
    expect(() =>
      service.import({
        scanId: scan.scanId,
        selections: [{ candidateId: preview.id, modelIds: ["injected"] }],
      }),
    ).toThrow("不属于当前扫描结果");
    expect(repository.listProviders()).toHaveLength(0);
  });

  it("accepts all four new sources, redacts stored keys, and imports confirmed connections", async () => {
    service.dispose();
    const sources = ["commandcode", "deepseek_harness", "opencode", "qoder"] as const;
    service = new LocalModelImportService(repository, providerService, {
      collector: async () => ({
        candidates: sources.map((source) =>
          candidate({
            source,
            name: `Provider ${source}`,
            models: [model(`${source}-model`)],
            ...(source === "deepseek_harness"
              ? { baseUrl: "", connectionRequired: true, apiKey: "" }
              : {}),
          }),
        ),
        sources: sources.map((source) => ({
          source,
          status: "found" as const,
          candidates: 1,
          message: "fixture",
        })),
      }),
    });
    const scan = await service.scan({ sources: [...sources] });
    expect(scan.sources.map((item) => item.status)).toEqual(sources.map(() => "found"));
    expect(JSON.stringify(scan)).not.toContain(syntheticKey);
    expect(
      service.import({
        scanId: scan.scanId,
        selections: scan.candidates.map((item) => ({
          candidateId: item.id,
          modelIds: item.models.map((entry) => entry.modelId),
          ...(item.connectionRequired
            ? {
                baseUrl: "https://fixture.invalid/v1",
                protocol: "openai_chat_completions" as const,
                apiKey: syntheticKey,
              }
            : {}),
        })),
      }),
    ).toMatchObject({ createdProviders: 4, createdModels: 4 });
  });

  it("keeps ignored CLI credentials out of the IPC preview even when repeated in metadata", async () => {
    service.dispose();
    const commandSecret = ["fixture", "command", "secret"].join("-");
    const deepseekSecret = ["fixture", "deepseek", "secret"].join("-");
    service = new LocalModelImportService(repository, providerService, {
      collector: async () => ({
        candidates: [
          ...parseCommandCodeModels({
            provider: {
              example: {
                name: `Command ${commandSecret}`,
                headers: { Authorization: commandSecret },
                baseURL: "https://example.invalid/v1",
                models: { normal: { name: commandSecret } },
              },
            },
          }),
          ...parseDeepSeekHarnessModels([
            {
              id: "llm-pi-ai",
              config: {
                providers: {
                  example: {
                    displayName: `DeepSeek ${deepseekSecret}`,
                    headers: { Authorization: deepseekSecret },
                    models: [{ id: "normal", name: deepseekSecret }],
                  },
                },
              },
            },
          ]),
        ],
        sources: [],
      }),
    });
    const scan = await service.scan({ sources: ["commandcode", "deepseek_harness"] });
    expect(scan.candidates).toHaveLength(2);
    expect(JSON.stringify(scan)).not.toContain(commandSecret);
    expect(JSON.stringify(scan)).not.toContain(deepseekSecret);
    expect(scan.candidates.every((item) => !item.credentialAvailable)).toBe(true);
  });

  it("retains partial-source errors alongside valid results without returning source messages", async () => {
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: async () => ({
        candidates: [candidate()],
        sources: [{ source: "codex", status: "error", candidates: 1, message: syntheticKey }],
      }),
    });
    const scan = await service.scan({ sources: ["codex"] });
    expect(scan.sources[0]).toMatchObject({ status: "error", candidates: 1 });
    expect(scan.candidates).toHaveLength(1);
    expect(JSON.stringify(scan)).not.toContain(syntheticKey);
  });

  it("provides a fixed recovery hint when a Trae cache cannot be read", async () => {
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: async () => ({
        candidates: [],
        sources: [{ source: "trae", status: "error", candidates: 0, message: syntheticKey }],
      }),
    });
    const scan = await service.scan({ sources: ["trae"] });
    expect(scan.sources[0]?.message).toContain("关闭 Trae 后重新扫描");
    expect(JSON.stringify(scan)).not.toContain(syntheticKey);
  });

  it("expires previews after ten minutes, invalidates old scans and disposes", async () => {
    vi.useFakeTimers();
    const first = await service.scan({ sources: ["codex"] });
    const second = await service.scan({ sources: ["codex"] });
    expect(() =>
      service.import({
        scanId: first.scanId,
        selections: [{ candidateId: first.candidates[0]?.id ?? "", modelIds: ["fixture-model"] }],
      }),
    ).toThrow("过期或失效");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(() =>
      service.import({
        scanId: second.scanId,
        selections: [{ candidateId: second.candidates[0]?.id ?? "", modelIds: ["fixture-model"] }],
      }),
    ).toThrow("过期或失效");
    service.dispose();
    await expect(service.scan({ sources: ["codex"] })).rejects.toThrow("已关闭");
  });

  it("imports selected models once and reuses an existing provider without changing its key or settings", async () => {
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: collector([
        candidate({ models: [model("one"), model("one")] }),
        candidate({ models: [model("one"), model("two")] }),
      ]),
    });
    const scan = await service.scan({ sources: ["codex"] });
    const first = scan.candidates[0];
    const second = scan.candidates[1];
    if (!first || !second) throw new Error("fixture previews missing");
    expect(first.models).toHaveLength(1);
    expect(
      service.import({
        scanId: scan.scanId,
        selections: [
          { candidateId: first.id, modelIds: ["one"], name: "Chosen name" },
          { candidateId: second.id, modelIds: ["one", "two"], name: "Chosen name" },
        ],
      }),
    ).toMatchObject({ createdProviders: 1, createdModels: 2, skippedModels: 1 });
    const [saved] = repository.listProviders();
    expect(saved?.name).toBe("Chosen name");
    expect(saved?.models.map((item) => item.modelId)).toEqual(["one", "two"]);
    expect(database.prepare("select count(*) as count from secrets").get()?.count).toBe(1);
    const next = await service.scan({ sources: ["codex"] });
    const existing = next.candidates[1];
    if (!existing) throw new Error("fixture preview missing");
    expect(
      service.import({
        scanId: next.scanId,
        selections: [{ candidateId: existing.id, modelIds: ["one", "two"], name: "Chosen name" }],
      }),
    ).toMatchObject({ createdProviders: 0, createdModels: 0, skippedModels: 2 });
    expect(repository.listProviders()[0]).toEqual(saved);
    expect(database.prepare("select count(*) as count from secrets").get()?.count).toBe(1);
  });

  it("refreshes declared Magpie windows on reimport without replacing model identity or custom settings", async () => {
    const detected = candidate({
      source: "magpie",
      name: "Magpie",
      baseUrl: "http://127.0.0.1:3425/v1",
      models: [{ ...model("provider/large"), contextWindow: 922000, contextWindowDeclared: true }],
    });
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: collector([detected]),
    });
    const importSelected = async () => {
      const scan = await service.scan({ sources: ["magpie"] });
      return service.import({
        scanId: scan.scanId,
        selections: [{ candidateId: scan.candidates[0]?.id ?? "", modelIds: ["provider/large"] }],
      });
    };
    await importSelected();
    const saved = repository.listProviders()[0];
    const original = saved?.models[0];
    if (!saved || !original) throw new Error("fixture model missing");
    const customized = providerService.updateModel({
      ...original,
      displayName: "My model",
      maxOutputTokens: 128000,
      toolCalls: true,
      parallelToolCalls: true,
      inputModalities: ["text", "image"],
      reasoningLevels: ["medium", "high"],
    }).models[0];
    detected.models[0] = {
      ...model("provider/large"),
      contextWindow: 200000,
      contextWindowDeclared: true,
    };
    expect(await importSelected()).toMatchObject({
      createdProviders: 0,
      createdModels: 0,
      updatedModels: 1,
      skippedModels: 0,
      providerIds: [saved.id],
    });
    expect(repository.getModel(original.id)).toEqual({ ...customized, contextWindow: 200000 });
    expect(await importSelected()).toMatchObject({ updatedModels: 0, skippedModels: 1 });
    expect(repository.listProviders()).toHaveLength(1);
    expect(database.prepare("select count(*) as count from secrets").get()?.count).toBe(1);

    detected.models[0] = { ...detected.models[0], contextWindow: 64000 };
    await importSelected();
    expect(repository.getModel(original.id)).toMatchObject({
      contextWindow: 64000,
      maxOutputTokens: 64000,
    });
    detected.models[0] = { ...detected.models[0], contextWindow: 922000 };
    await importSelected();
    expect(repository.getModel(original.id)).toMatchObject({
      contextWindow: 922000,
      maxOutputTokens: 64000,
    });
  });

  it.each([
    { source: "magpie" as const, contextWindowDeclared: undefined },
    { source: "magpie" as const, contextWindowDeclared: false },
    { source: "codex" as const, contextWindowDeclared: true },
  ])("does not overwrite existing windows from defaults or other sources: %j", async (metadata) => {
    const detected = candidate({
      source: metadata.source,
      models: [{ ...model("one"), contextWindow: 922000 }],
    });
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: collector([detected]),
    });
    const scan = await service.scan({ sources: [metadata.source] });
    service.import({
      scanId: scan.scanId,
      selections: [{ candidateId: scan.candidates[0]?.id ?? "", modelIds: ["one"] }],
    });
    const original = repository.listProviders()[0]?.models[0];
    detected.models[0] = {
      ...model("one"),
      contextWindow: 32768,
      ...(metadata.contextWindowDeclared !== undefined
        ? { contextWindowDeclared: metadata.contextWindowDeclared }
        : {}),
    };
    const next = await service.scan({ sources: [metadata.source] });
    expect(
      service.import({
        scanId: next.scanId,
        selections: [{ candidateId: next.candidates[0]?.id ?? "", modelIds: ["one"] }],
      }),
    ).toMatchObject({ updatedModels: 0, skippedModels: 1 });
    expect(repository.listProviders()[0]?.models[0]).toEqual(original);
  });

  it("rolls back a Magpie context refresh if a later model cannot be saved", async () => {
    const detected = candidate({
      source: "magpie",
      models: [{ ...model("one"), contextWindow: 922000, contextWindowDeclared: true }],
    });
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: collector([detected]),
    });
    const scan = await service.scan({ sources: ["magpie"] });
    service.import({
      scanId: scan.scanId,
      selections: [{ candidateId: scan.candidates[0]?.id ?? "", modelIds: ["one"] }],
    });
    const before = repository.listProviders();
    detected.models = [
      { ...model("one"), contextWindow: 200000, contextWindowDeclared: true },
      model("two"),
    ];
    const next = await service.scan({ sources: ["magpie"] });
    vi.spyOn(providerService, "createModel").mockImplementation(() => {
      throw new Error("fixture save failure");
    });
    expect(() =>
      service.import({
        scanId: next.scanId,
        selections: [{ candidateId: next.candidates[0]?.id ?? "", modelIds: ["one", "two"] }],
      }),
    ).toThrow("所有更改已回滚");
    expect(repository.listProviders()).toEqual(before);
  });

  it("syncs all matching existing Magpie windows on each restart without importing again", async () => {
    const detected = candidate({
      source: "magpie",
      baseUrl: "http://127.0.0.1:3425/v1",
      models: ["first", "second"].map((id) => ({
        ...model(id),
        contextWindow: 922000,
        contextWindowDeclared: true,
      })),
    });
    const collect = vi.fn(collector([detected]));
    service.dispose();
    service = new LocalModelImportService(repository, providerService, { collector: collect });
    const scan = await service.scan({ sources: ["magpie"] });
    service.import({
      scanId: scan.scanId,
      selections: [{ candidateId: scan.candidates[0]?.id ?? "", modelIds: ["first", "second"] }],
    });
    const saved = repository.listProviders()[0];
    if (!saved) throw new Error("fixture missing");
    providerService.updateProvider({
      providerId: saved.id,
      name: "Renamed gateway",
      baseUrl: saved.baseUrl,
      protocol: saved.protocol,
      authMode: saved.authMode,
    });
    const before = repository.getProvider(saved.id);
    for (const contextWindow of [64000, 512000, 922000]) {
      detected.models = detected.models.map((item) => ({ ...item, contextWindow }));
      service.dispose();
      service = new LocalModelImportService(repository, providerService, { collector: collect });
      const calls = collect.mock.calls.length;
      expect(
        await Promise.all([
          service.syncMagpieContextsOnStartup(),
          service.syncMagpieContextsOnStartup(),
        ]),
      ).toEqual([2, 2]);
      expect(collect.mock.calls.length).toBe(calls + 1);
      expect(collect).toHaveBeenLastCalledWith({ sources: ["magpie"] });
      expect(repository.getProvider(saved.id)?.models).toEqual(
        before?.models.map((item) => ({ ...item, contextWindow })),
      );
    }
    expect(repository.listProviders()).toHaveLength(1);
  });

  it("startup matches connection and key, never creates models or uses unknown window defaults", async () => {
    const detected = candidate({
      source: "magpie",
      baseUrl: "http://127.0.0.1:3425/v1",
      models: [{ ...model("one"), contextWindow: 200000, contextWindowDeclared: true }],
    });
    const create = (apiKey: string, baseUrl = detected.baseUrl) => {
      const provider = providerService.createProvider({
        name: "Any name",
        baseUrl,
        protocol: detected.protocol,
        authMode: "bearer",
        apiKey,
        keyLabel: "Imported",
        neverReveal: true,
      });
      for (const id of ["one", "unknown", "manual"])
        providerService.createModel({
          ...model(id),
          providerId: provider.id,
          anthropicNoneBehavior: "disabled",
          contextWindow: 922000,
          maxOutputTokens: 128000,
        });
      return provider.id;
    };
    const matching = create(syntheticKey);
    const wrongKey = create(alternateKey);
    const wrongAddress = create(syntheticKey, "http://127.0.0.1:4444/v1");
    const untouched = [repository.getProvider(wrongKey), repository.getProvider(wrongAddress)];
    detected.models.push(model("unknown"), { ...model("new"), contextWindowDeclared: true });
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: collector([detected]),
    });
    expect(await service.syncMagpieContextsOnStartup()).toBe(1);
    expect(repository.getProvider(matching)?.models).toHaveLength(3);
    expect(
      repository.getProvider(matching)?.models.find((item) => item.modelId === "one"),
    ).toMatchObject({ contextWindow: 200000, maxOutputTokens: 128000 });
    expect(
      repository.getProvider(matching)?.models.find((item) => item.modelId === "unknown"),
    ).toMatchObject({ contextWindow: 922000 });
    expect([repository.getProvider(wrongKey), repository.getProvider(wrongAddress)]).toEqual(
      untouched,
    );
  });

  it("startup checks automatic policy before reading and retains configuration on denial", async () => {
    const collect = vi.fn(collector([]));
    const policy = {
      assertOperational: vi.fn(),
      assertCapability: vi.fn(() => {
        throw new Error("policy ask");
      }),
    } as unknown as ManagedPolicyService;
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: collect,
      managedPolicy: policy,
    });
    expect(await service.syncMagpieContextsOnStartup()).toBe(0);
    expect(policy.assertCapability).toHaveBeenCalledWith("file.read", { approved: false });
    expect(collect).not.toHaveBeenCalled();
  });

  it("does not apply a partial or damaged startup manifest", async () => {
    const collect: LocalModelCollector = async () => ({
      candidates: [candidate({ source: "magpie" })],
      sources: [{ source: "magpie", status: "error", candidates: 1, message: "damaged" }],
    });
    const update = vi.spyOn(providerService, "updateModel");
    service.dispose();
    service = new LocalModelImportService(repository, providerService, { collector: collect });
    expect(await service.syncMagpieContextsOnStartup()).toBe(0);
    expect(update).not.toHaveBeenCalled();
  });

  it("does not finish startup synchronization after disposal", async () => {
    let resolve!: (value: Awaited<ReturnType<LocalModelCollector>>) => void;
    const collect: LocalModelCollector = () =>
      new Promise((done) => {
        resolve = done;
      });
    service.dispose();
    service = new LocalModelImportService(repository, providerService, { collector: collect });
    const pending = service.syncMagpieContextsOnStartup();
    service.dispose();
    resolve({ candidates: [], sources: [] });
    expect(await pending).toBe(0);
  });

  it("keeps different accounts for the same name and connection separate and refuses keyless reuse", async () => {
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: collector([
        candidate({ models: [model("first")] }),
        candidate({ apiKey: alternateKey, models: [model("second")] }),
        candidate({ apiKey: "", models: [model("third")] }),
      ]),
    });
    const scan = await service.scan({ sources: ["codex"] });
    const [first, second] = scan.candidates;
    if (!first || !second) throw new Error("fixture previews missing");
    expect(
      service.import({
        scanId: scan.scanId,
        selections: [
          { candidateId: first.id, modelIds: ["first"] },
          { candidateId: second.id, modelIds: ["second"] },
        ],
      }),
    ).toMatchObject({ createdProviders: 2, createdModels: 2 });
    const providers = repository.listProviders();
    expect(providers).toHaveLength(2);
    const firstProvider = providers[0];
    const secondProvider = providers[1];
    if (!firstProvider || !secondProvider) throw new Error("fixture providers missing");
    expect(providerService.getActiveApiKey(firstProvider.id)).toBe(syntheticKey);
    expect(providerService.getActiveApiKey(secondProvider.id)).toBe(alternateKey);
    const retry = await service.scan({ sources: ["codex"] });
    const keyless = retry.candidates[2];
    if (!keyless) throw new Error("fixture preview missing");
    expect(() =>
      service.import({
        scanId: retry.scanId,
        selections: [{ candidateId: keyless.id, modelIds: ["third"] }],
      }),
    ).toThrow("缺少 API Key");
    expect(
      repository.listProviders().flatMap((item) => item.models.map((entry) => entry.modelId)),
    ).toEqual(["first", "second"]);
  });

  it("never silently creates another account if matching credential comparison fails", async () => {
    const initial = await service.scan({ sources: ["codex"] });
    const initialId = initial.candidates[0]?.id ?? "";
    service.import({
      scanId: initial.scanId,
      selections: [{ candidateId: initialId, modelIds: ["fixture-model"] }],
    });
    const before = repository.listProviders();
    const next = await service.scan({ sources: ["codex"] });
    const selection = { candidateId: next.candidates[0]?.id ?? "", modelIds: ["fixture-model"] };
    const read = vi.spyOn(providerService, "getActiveApiKey").mockImplementation(() => {
      throw new Error(`unsafe internal diagnostic ${syntheticKey}`);
    });
    expect(() => service.import({ scanId: next.scanId, selections: [selection] })).toThrow(
      "无法读取现有供应商的活动 API Key",
    );
    expect(repository.listProviders()).toEqual(before);
    const denial = new ManagedPolicyError("POLICY_BLOCKED", "managed policy denied", "fixture");
    read.mockImplementation(() => {
      throw denial;
    });
    expect(() => service.import({ scanId: next.scanId, selections: [selection] })).toThrow(denial);
    expect(repository.listProviders()).toEqual(before);
  });

  it("reports validation failures distinctly from unsupported or explicitly empty configurations", async () => {
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: collector([candidate({ baseUrl: "invalid-url" })]),
    });
    const scan = await service.scan({ sources: ["codex"] });
    expect(scan.candidates).toHaveLength(0);
    expect(scan.sources[0]).toMatchObject({
      status: "error",
      candidates: 0,
      message: "已读取模型配置，但候选未通过校验；请检查原配置。",
    });
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: async () => ({
        candidates: [],
        sources: [{ source: "codex", status: "empty", candidates: 0, message: "fixture" }],
      }),
    });
    const empty = await service.scan({ sources: ["codex"] });
    expect(empty.sources[0]).toMatchObject({ status: "empty", candidates: 0 });
  });

  it("requires a real key for new suppliers and permits retry after a failed import", async () => {
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: collector([candidate({ apiKey: "" })]),
    });
    const scan = await service.scan({ sources: ["codex"] });
    const preview = scan.candidates[0];
    if (!preview) throw new Error("fixture preview missing");
    const selection = { candidateId: preview.id, modelIds: ["fixture-model"] };
    expect(preview.credentialAvailable).toBe(false);
    expect(() => service.import({ scanId: scan.scanId, selections: [selection] })).toThrow(
      "缺少 API Key",
    );
    expect(repository.listProviders()).toHaveLength(0);
    expect(
      service.import({
        scanId: scan.scanId,
        selections: [{ ...selection, apiKey: syntheticKey }],
      }).createdProviders,
    ).toBe(1);
    expect(() => service.import({ scanId: scan.scanId, selections: [selection] })).toThrow(
      "过期或失效",
    );
  });

  it("requires a confirmed connection for cached-only models and forbids overriding configured endpoints", async () => {
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: async () => ({
        candidates: [
          candidate({
            source: "trae",
            name: "Trae cache",
            baseUrl: "",
            apiKey: "",
            connectionRequired: true,
          }),
        ],
        sources: [{ source: "trae", status: "found", candidates: 1, message: "cache" }],
      }),
    });
    const scan = await service.scan({ sources: ["trae"] });
    const preview = scan.candidates[0];
    if (!preview) throw new Error("fixture preview missing");
    expect(preview).toMatchObject({
      connectionRequired: true,
      credentialAvailable: false,
      baseUrl: "",
    });
    const selection = { candidateId: preview.id, modelIds: ["fixture-model"] };
    expect(() => service.import({ scanId: scan.scanId, selections: [selection] })).toThrow(
      "缺少 API Key",
    );
    expect(() =>
      service.import({ scanId: scan.scanId, selections: [{ ...selection, apiKey: syntheticKey }] }),
    ).toThrow("Base URL");
    expect(() =>
      service.import({
        scanId: scan.scanId,
        selections: [
          {
            ...selection,
            apiKey: syntheticKey,
            baseUrl: "https://fixture.invalid/v1/openai",
            protocol: "gemini_generate_content",
          },
        ],
      }),
    ).toThrow("Base URL");
    expect(() =>
      service.import({
        scanId: scan.scanId,
        selections: [
          {
            ...selection,
            apiKey: syntheticKey,
            baseUrl: `https://fixture.invalid/${syntheticKey}/v1`,
            protocol: "openai_responses",
          },
        ],
      }),
    ).toThrow("不能包含 API Key");
    expect(() =>
      service.import({
        scanId: scan.scanId,
        selections: [
          {
            ...selection,
            apiKey: syntheticKey,
            baseUrl: "https://fixture.invalid/v1",
            protocol: "openai_images",
          },
        ],
      }),
    ).toThrow("Base URL");
    expect(
      service.import({
        scanId: scan.scanId,
        selections: [
          {
            ...selection,
            apiKey: syntheticKey,
            baseUrl: "https://fixture.invalid/v1",
            protocol: "anthropic_messages",
          },
        ],
      }).createdProviders,
    ).toBe(1);
    expect(repository.listProviders()[0]).toMatchObject({
      baseUrl: "https://fixture.invalid/v1",
      protocol: "anthropic_messages",
      authMode: "x_api_key",
    });

    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: collector([candidate()]),
    });
    const configured = await service.scan({ sources: ["codex"] });
    const candidateId = configured.candidates[0]?.id ?? "";
    expect(() =>
      service.import({
        scanId: configured.scanId,
        selections: [
          { candidateId, modelIds: ["fixture-model"], baseUrl: "https://other.invalid/v1" },
        ],
      }),
    ).toThrow("不允许覆盖连接配置");
  });

  it("imports an incomplete Qoder model only after the user supplies its own connection", async () => {
    const sourceKey = "synthetic-qoder-source-key";
    const candidates = parseQoderModels({
      providers: {
        fixture: {
          protocol: "openai-responses",
          baseUrl: "https://source.invalid/v1",
          apiKey: sourceKey,
          models: [{ model: "qoder-model" }],
        },
      },
    });
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: async () => ({
        candidates,
        sources: [{ source: "qoder", status: "found", candidates: 1, message: "fixture" }],
      }),
    });
    const scan = await service.scan({ sources: ["qoder"] });
    const preview = scan.candidates[0];
    if (!preview) throw new Error("fixture preview missing");
    expect(preview).toMatchObject({
      connectionRequired: true,
      credentialAvailable: false,
      protocol: "openai_responses",
      baseUrl: "",
    });
    expect(JSON.stringify(scan)).not.toContain(sourceKey);
    expect(
      service.import({
        scanId: scan.scanId,
        selections: [
          {
            candidateId: preview.id,
            modelIds: ["qoder-model"],
            baseUrl: "https://user.invalid/v1",
            protocol: "openai_responses",
            apiKey: syntheticKey,
          },
        ],
      }).createdModels,
    ).toBe(1);
    expect(repository.listProviders()[0]).toMatchObject({
      baseUrl: "https://user.invalid/v1",
      protocol: "openai_responses",
    });
  });

  it("rolls back every provider, model and secret when a later model fails validation", async () => {
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: collector([
        candidate({ models: [model("valid")] }),
        candidate({
          baseUrl: "https://image.invalid/v1",
          protocol: "openai_images",
          models: [model("invalid-image-model")],
        }),
      ]),
    });
    const scan = await service.scan({ sources: ["codex"] });
    const first = scan.candidates[0];
    const second = scan.candidates[1];
    if (!first || !second) throw new Error("fixture previews missing");
    expect(() =>
      service.import({
        scanId: scan.scanId,
        selections: [
          { candidateId: first.id, modelIds: ["valid"] },
          { candidateId: second.id, modelIds: ["invalid-image-model"] },
        ],
      }),
    ).toThrow("所有更改已回滚");
    expect(repository.listProviders()).toHaveLength(0);
    expect(database.prepare("select count(*) as count from secrets").get()?.count).toBe(0);
    expect(database.prepare("select count(*) as count from models").get()?.count).toBe(0);
  });

  it("rejects forged, duplicate and unselected model identities before writing", async () => {
    const scan = await service.scan({ sources: ["codex"] });
    const preview = scan.candidates[0];
    if (!preview) throw new Error("fixture preview missing");
    expect(() =>
      service.import({
        scanId: scan.scanId,
        selections: [{ candidateId: "fake", modelIds: ["fixture-model"] }],
      }),
    ).toThrow("不属于当前扫描结果");
    expect(() =>
      service.import({
        scanId: scan.scanId,
        selections: [{ candidateId: preview.id, modelIds: ["fake"] }],
      }),
    ).toThrow("不属于当前扫描结果");
    expect(() =>
      service.import({
        scanId: scan.scanId,
        selections: [{ candidateId: preview.id, modelIds: ["fixture-model", "fixture-model"] }],
      }),
    ).toThrow("重复");
    expect(repository.listProviders()).toHaveLength(0);
  });

  it("rechecks policy before import and rejects scans while another scan is active", async () => {
    let allow = true;
    const policy = {
      assertOperational: vi.fn(() => {
        if (!allow) throw new Error("policy denied");
      }),
      assertCapability: vi.fn(),
    } as unknown as ManagedPolicyService;
    service.dispose();
    let finish: ((value: Awaited<ReturnType<LocalModelCollector>>) => void) | undefined;
    const delayed: LocalModelCollector = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    service = new LocalModelImportService(repository, providerService, {
      collector: delayed,
      managedPolicy: policy,
    });
    const pending = service.scan({ sources: ["codex"] });
    await expect(service.scan({ sources: ["codex"] })).rejects.toThrow("扫描正在进行");
    finish?.({
      candidates: [candidate()],
      sources: [{ source: "codex", status: "found", candidates: 1, message: "fixture" }],
    });
    const scan = await pending;
    expect(policy.assertCapability).toHaveBeenCalledWith("file.read", { approved: true });
    allow = false;
    expect(() =>
      service.import({
        scanId: scan.scanId,
        selections: [{ candidateId: scan.candidates[0]?.id ?? "", modelIds: ["fixture-model"] }],
      }),
    ).toThrow("policy denied");
    expect(repository.listProviders()).toHaveLength(0);
  });

  it("bounds collector output and prevents a disposed pending scan from becoming usable", async () => {
    service.dispose();
    service = new LocalModelImportService(repository, providerService, {
      collector: collector([candidate({ models: Array(5001).fill(model("same")) })]),
    });
    await expect(service.scan({ sources: ["codex"] })).rejects.toThrow("超出限制");
    service.dispose();
    let finish: ((value: Awaited<ReturnType<LocalModelCollector>>) => void) | undefined;
    service = new LocalModelImportService(repository, providerService, {
      collector: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    const pending = service.scan({ sources: ["codex"] });
    service.dispose();
    finish?.({ candidates: [candidate()], sources: [] });
    await expect(pending).rejects.toThrow("已失效");
  });
});
