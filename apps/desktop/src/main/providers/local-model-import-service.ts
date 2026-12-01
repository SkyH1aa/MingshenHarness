import { randomUUID } from "node:crypto";
import type {
  InputModality,
  ProviderAuthMode,
  ProviderProtocol,
  ProviderView,
} from "../../shared/domain";
import {
  LOCAL_MODEL_SOURCES,
  type LocalModelImportInput,
  type LocalModelImportResult,
  type LocalModelPreview,
  type LocalModelScanInput,
  type LocalModelScanResult,
  type LocalModelSource,
  type LocalModelSourceStatus,
  type LocalProviderCandidate,
} from "../../shared/local-models";
import { recordRuntimeWarning, registerRuntimeSecret } from "../diagnostics/runtime-log";
import { ManagedPolicyError, type ManagedPolicyService } from "../policy/managed-policy-service";
import type { Repository } from "../storage/repository";
import { normalizeBaseUrl, type ProviderService } from "./provider-service";

export type DetectedLocalProvider = Omit<LocalProviderCandidate, "id" | "credentialAvailable"> & {
  apiKey?: string;
};

export type LocalModelCollector = (input: LocalModelScanInput) => Promise<{
  candidates: DetectedLocalProvider[];
  sources: LocalModelSourceStatus[];
}>;

const SCAN_TTL_MS = 10 * 60_000;
const MAX_CANDIDATES = 200;
const MAX_MODELS = 5000;
const MAX_API_KEY_LENGTH = 65_536;
const PROTOCOLS: readonly ProviderProtocol[] = [
  "anthropic_messages",
  "openai_responses",
  "openai_chat_completions",
  "openai_images",
  "gemini_generate_content",
];
const AUTH_MODES: readonly ProviderAuthMode[] = [
  "bearer",
  "x_api_key",
  "api_key",
  "x_goog_api_key",
  "custom",
];
const MODALITIES: readonly InputModality[] = ["text", "image", "audio", "video", "file"];
const STATUS_MESSAGES: Record<LocalModelSourceStatus["status"], string> = {
  found: "已读取可识别的本地模型配置。",
  not_found: "未找到可读取的模型配置。",
  empty: "配置中没有声明模型。",
  unsupported: "当前配置格式暂不支持自动读取。",
  error: "读取来源失败，请检查该来源的配置或权限。",
};

interface StoredCandidate {
  preview: LocalProviderCandidate;
  apiKey?: string;
}

interface StoredScan {
  id: string;
  expiresAt: number;
  candidates: Map<string, StoredCandidate>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedText(value: unknown, limit: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > limit) return null;
  const hasControls = [...trimmed].some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || (code >= 127 && code <= 159);
  });
  return hasControls ? null : trimmed;
}

function validSource(value: unknown): value is LocalModelSource {
  return typeof value === "string" && (LOCAL_MODEL_SOURCES as readonly string[]).includes(value);
}

function validateScanInput(input: LocalModelScanInput): LocalModelScanInput {
  if (
    !isRecord(input) ||
    !Array.isArray(input.sources) ||
    input.sources.length === 0 ||
    input.sources.length > LOCAL_MODEL_SOURCES.length ||
    input.sources.some((source) => !validSource(source))
  ) {
    throw new Error("本地模型扫描来源无效。");
  }
  const sources = [...new Set(input.sources)] as LocalModelSource[];
  if (sources.length !== input.sources.length) throw new Error("本地模型扫描来源重复。");
  let customFiles: LocalModelScanInput["customFiles"];
  if (input.customFiles !== undefined) {
    if (!Array.isArray(input.customFiles) || input.customFiles.length > 32)
      throw new Error("自定义配置文件列表无效。");
    customFiles = input.customFiles.map((item) => {
      if (!isRecord(item) || !validSource(item.source) || !sources.includes(item.source))
        throw new Error("自定义配置文件来源无效。");
      const path = boundedText(item.path, 4096);
      if (!path) throw new Error("自定义配置文件路径无效。");
      return { source: item.source, path };
    });
  }
  let magpieGateway: LocalModelScanInput["magpieGateway"];
  if (input.magpieGateway !== undefined) {
    if (!isRecord(input.magpieGateway) || !sources.includes("magpie"))
      throw new Error("Magpie 网关配置无效。");
    const baseUrl = boundedText(input.magpieGateway.baseUrl, 2048);
    const apiKey = input.magpieGateway.apiKey;
    if (
      !baseUrl ||
      (apiKey !== undefined && (typeof apiKey !== "string" || apiKey.length > MAX_API_KEY_LENGTH))
    )
      throw new Error("Magpie 网关配置无效。");
    if (typeof apiKey === "string") registerRuntimeSecret(apiKey.trim());
    magpieGateway = { baseUrl, ...(apiKey !== undefined ? { apiKey } : {}) };
  }
  return {
    sources,
    ...(customFiles ? { customFiles } : {}),
    ...(magpieGateway ? { magpieGateway } : {}),
  };
}

function redactText(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) if (secret) result = result.split(secret).join("[已隐藏]");
  return result;
}

function containsSecret(text: string, secrets: readonly string[]): boolean {
  return secrets.some((secret) => secret && text.includes(secret));
}

function normalizeModel(
  model: LocalModelPreview,
  secrets: readonly string[],
): LocalModelPreview | null {
  if (!isRecord(model)) return null;
  const modelId = boundedText(model.modelId, 256);
  const displayName = boundedText(model.displayName, 256);
  if (
    !modelId ||
    !displayName ||
    containsSecret(modelId, secrets) ||
    !Number.isSafeInteger(model.contextWindow) ||
    model.contextWindow <= 0 ||
    !Number.isSafeInteger(model.maxOutputTokens) ||
    model.maxOutputTokens <= 0 ||
    model.maxOutputTokens > model.contextWindow ||
    !Array.isArray(model.inputModalities) ||
    model.inputModalities.length > MODALITIES.length ||
    !model.inputModalities.includes("text") ||
    model.inputModalities.some((value) => !MODALITIES.includes(value)) ||
    !Array.isArray(model.outputModalities) ||
    model.outputModalities.length === 0 ||
    model.outputModalities.length > MODALITIES.length ||
    model.outputModalities.some((value) => !MODALITIES.includes(value)) ||
    typeof model.toolCalls !== "boolean" ||
    typeof model.parallelToolCalls !== "boolean" ||
    !Array.isArray(model.reasoningLevels) ||
    model.reasoningLevels.length > 32 ||
    model.reasoningLevels.some((value) => !boundedText(value, 64) || containsSecret(value, secrets))
  )
    return null;
  return {
    modelId,
    displayName: redactText(displayName, secrets),
    contextWindow: model.contextWindow,
    ...(model.contextWindowDeclared === true ? { contextWindowDeclared: true } : {}),
    maxOutputTokens: model.maxOutputTokens,
    inputModalities: [...new Set(model.inputModalities)],
    outputModalities: [...new Set(model.outputModalities)],
    toolCalls: model.toolCalls,
    parallelToolCalls: model.parallelToolCalls,
    reasoningLevels: [...new Set(model.reasoningLevels.map((value) => value.trim()))],
  };
}

function providerIdentity(
  provider: Pick<ProviderView, "baseUrl" | "protocol" | "authMode" | "customHeaderName">,
): string {
  return JSON.stringify([
    normalizeBaseUrl(provider.baseUrl, provider.protocol),
    provider.protocol,
    provider.authMode,
    provider.authMode === "custom" ? (provider.customHeaderName ?? "").trim().toLowerCase() : "",
  ]);
}

export class LocalModelImportService {
  private current: StoredScan | null = null;
  private startupSync: Promise<number> | null = null;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private scanning = false;
  private disposed = false;
  private generation = 0;

  constructor(
    private readonly repository: Repository,
    private readonly providerService: ProviderService,
    private readonly options: {
      collector: LocalModelCollector;
      managedPolicy?: ManagedPolicyService;
    },
  ) {}

  syncMagpieContextsOnStartup(): Promise<number> {
    this.startupSync ??= this.syncMagpieContexts().catch(() => {
      recordRuntimeWarning("local-model-import", new Error("MAGPIE_CONTEXT_SYNC_FAILED"), {
        operation: "startup-context-sync",
      });
      return 0;
    });
    return this.startupSync;
  }

  private async syncMagpieContexts(): Promise<number> {
    const assertPolicy = () => {
      if (this.disposed) throw new Error("LOCAL_MODEL_IMPORT_DISPOSED");
      this.options.managedPolicy?.assertOperational("magpie-context-sync");
      this.options.managedPolicy?.assertCapability("file.read", { approved: false });
    };
    assertPolicy();
    const result = await this.options.collector({ sources: ["magpie"] });
    assertPolicy();
    if (
      !Array.isArray(result.candidates) ||
      result.candidates.length > MAX_CANDIDATES ||
      result.sources.some((source) => source.source === "magpie" && source.status === "error")
    )
      throw new Error("MAGPIE_CONTEXT_SOURCE_INVALID");
    const candidates = result.candidates.filter((candidate) => candidate.source === "magpie");
    const secrets = candidates.flatMap((candidate) => {
      const key = candidate.apiKey?.trim();
      if (key) registerRuntimeSecret(key);
      return key ? [key] : [];
    });
    if (candidates.reduce((count, candidate) => count + candidate.models.length, 0) > MAX_MODELS)
      throw new Error("MAGPIE_CONTEXT_SOURCE_LIMIT");
    return this.repository.runInSavepoint(() => {
      let updated = 0;
      for (const provider of this.repository.listProviders()) {
        if (
          provider.authMode !== "bearer" ||
          !["openai_chat_completions", "openai_responses"].includes(provider.protocol)
        )
          continue;
        const matches = candidates.filter(
          (candidate) =>
            candidate.authMode === "bearer" &&
            candidate.apiKey &&
            providerIdentity({ ...candidate, customHeaderName: null }) ===
              providerIdentity(provider),
        );
        if (!matches.length) continue;
        const key = this.providerService.getActiveApiKey(provider.id, { approved: false });
        const windows = new Map<string, number>();
        for (const candidate of matches) {
          if (candidate.apiKey !== key) continue;
          for (const raw of candidate.models) {
            const model = normalizeModel(raw, secrets);
            if (!model?.contextWindowDeclared) continue;
            const previous = windows.get(model.modelId);
            if (previous !== undefined && previous !== model.contextWindow)
              throw new Error("MAGPIE_CONTEXT_SOURCE_CONFLICT");
            windows.set(model.modelId, model.contextWindow);
          }
        }
        for (const model of provider.models) {
          const contextWindow = windows.get(model.modelId);
          if (contextWindow === undefined || contextWindow === model.contextWindow) continue;
          assertPolicy();
          this.providerService.updateModel({
            ...model,
            contextWindow,
            maxOutputTokens: Math.min(model.maxOutputTokens, contextWindow),
          });
          updated++;
        }
      }
      return updated;
    });
  }

  async scan(input: LocalModelScanInput): Promise<LocalModelScanResult> {
    this.assertPolicy();
    if (this.scanning) throw new Error("本地模型扫描正在进行，请稍候。");
    const validated = validateScanInput(input);
    this.clearScan();
    const generation = ++this.generation;
    this.scanning = true;
    try {
      let result: Awaited<ReturnType<LocalModelCollector>>;
      try {
        result = await this.options.collector(validated);
      } catch {
        recordRuntimeWarning("local-model-import", new Error("LOCAL_MODEL_SCAN_FAILED"), {
          operation: "scan",
        });
        throw new Error("本地模型扫描失败，请检查来源配置和权限。");
      }
      if (this.disposed || generation !== this.generation)
        throw new Error("本地模型扫描已失效，请重新扫描。");
      this.assertPolicy();
      if (
        !isRecord(result) ||
        !Array.isArray(result.candidates) ||
        result.candidates.length > MAX_CANDIDATES ||
        !Array.isArray(result.sources) ||
        result.sources.length > LOCAL_MODEL_SOURCES.length
      )
        throw new Error("本地模型扫描结果超出限制或格式无效。");
      const secrets: string[] = [];
      if (validated.magpieGateway?.apiKey?.trim())
        secrets.push(validated.magpieGateway.apiKey.trim());
      let totalModels = 0;
      for (const candidate of result.candidates) {
        if (!isRecord(candidate) || !Array.isArray(candidate.models))
          throw new Error("本地模型扫描结果格式无效。");
        totalModels += candidate.models.length;
        if (totalModels > MAX_MODELS) throw new Error("本地模型扫描结果超出限制。");
        if (candidate.apiKey !== undefined) {
          if (typeof candidate.apiKey !== "string" || candidate.apiKey.length > MAX_API_KEY_LENGTH)
            throw new Error("本地模型凭据格式无效。");
          const secret = candidate.apiKey.trim();
          if (secret) {
            registerRuntimeSecret(secret);
            secrets.push(secret);
          }
        }
      }
      const candidates = new Map<string, StoredCandidate>();
      for (const detected of result.candidates) {
        const name = boundedText(detected.name, 80);
        const origin = boundedText(detected.origin, 1024);
        const connectionRequired = detected.connectionRequired === true;
        if (
          !validSource(detected.source) ||
          !validated.sources.includes(detected.source) ||
          !name ||
          !origin ||
          !PROTOCOLS.includes(detected.protocol) ||
          !AUTH_MODES.includes(detected.authMode) ||
          (detected.connectionRequired !== undefined &&
            typeof detected.connectionRequired !== "boolean") ||
          typeof detected.baseUrl !== "string" ||
          detected.baseUrl.length > 2048 ||
          containsSecret(detected.baseUrl, secrets) ||
          (connectionRequired && (detected.baseUrl !== "" || Boolean(detected.apiKey?.trim()))) ||
          !Array.isArray(detected.warnings) ||
          detected.warnings.length > 32 ||
          detected.warnings.some((item) => !boundedText(item, 500))
        )
          continue;
        let baseUrl: string;
        try {
          baseUrl = connectionRequired ? "" : normalizeBaseUrl(detected.baseUrl, detected.protocol);
        } catch {
          continue;
        }
        const header =
          detected.authMode === "custom" ? boundedText(detected.customHeaderName, 256) : null;
        if (
          detected.authMode === "custom" &&
          (!header ||
            !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(header) ||
            containsSecret(header, secrets))
        )
          continue;
        const models = new Map<string, LocalModelPreview>();
        for (const raw of detected.models) {
          const model = normalizeModel(raw, secrets);
          if (model && !models.has(model.modelId)) models.set(model.modelId, model);
        }
        if (!models.size) continue;
        const id = randomUUID();
        const apiKey = detected.apiKey?.trim() || undefined;
        const preview: LocalProviderCandidate = {
          id,
          source: detected.source,
          name: redactText(name, secrets),
          baseUrl,
          protocol: detected.protocol,
          authMode: detected.authMode,
          ...(header ? { customHeaderName: header } : {}),
          origin: redactText(origin, secrets),
          credentialAvailable: Boolean(apiKey),
          ...(connectionRequired ? { connectionRequired: true } : {}),
          models: [...models.values()],
          warnings: detected.warnings.map((warning) => redactText(warning.trim(), secrets)),
        };
        candidates.set(id, { preview, ...(apiKey ? { apiKey } : {}) });
      }
      const sources = validated.sources.map((source): LocalModelSourceStatus => {
        const entries = result.sources.filter(
          (entry) => isRecord(entry) && entry.source === source,
        );
        const candidateCount = [...candidates.values()].filter(
          (item) => item.preview.source === source,
        ).length;
        const detectedCount = result.candidates.filter((item) => item.source === source).length;
        const rejected = detectedCount > candidateCount;
        const rawStatus = entries[0]?.status;
        const status: LocalModelSourceStatus["status"] =
          rawStatus === "error"
            ? "error"
            : candidateCount
              ? "found"
              : rejected
                ? "error"
                : rawStatus === "empty"
                  ? "empty"
                  : rawStatus === "unsupported" || rawStatus === "found"
                    ? "unsupported"
                    : "not_found";
        if (status === "error")
          recordRuntimeWarning("local-model-import", new Error("LOCAL_MODEL_SOURCE_FAILED"), {
            operation: `scan-source:${source}`,
          });
        const message =
          rawStatus !== "error" && rejected
            ? candidateCount
              ? "部分模型配置未通过校验，已省略；请检查原配置。"
              : "已读取模型配置，但候选未通过校验；请检查原配置。"
            : source === "trae" && status === "error"
              ? "无法读取 Trae 模型缓存；请关闭 Trae 后重新扫描，或手动选择已关闭的缓存文件。"
              : STATUS_MESSAGES[status];
        return { source, status, candidates: candidateCount, message };
      });
      const id = randomUUID();
      const expiresAt = Date.now() + SCAN_TTL_MS;
      this.current = { id, expiresAt, candidates };
      this.expiryTimer = setTimeout(() => {
        if (this.current?.id === id) this.clearScan();
      }, SCAN_TTL_MS);
      this.expiryTimer.unref?.();
      return structuredClone({
        scanId: id,
        expiresAt: new Date(expiresAt).toISOString(),
        candidates: [...candidates.values()].map((item) => item.preview),
        sources,
      });
    } finally {
      this.scanning = false;
    }
  }

  import(input: LocalModelImportInput): LocalModelImportResult {
    this.assertPolicy();
    if (
      !isRecord(input) ||
      typeof input.scanId !== "string" ||
      !Array.isArray(input.selections) ||
      !input.selections.length ||
      input.selections.length > MAX_CANDIDATES
    )
      throw new Error("本地模型导入请求无效。");
    const scan = this.current;
    if (!scan || scan.id !== input.scanId || scan.expiresAt <= Date.now()) {
      if (scan && scan.expiresAt <= Date.now()) this.clearScan();
      throw new Error("本地模型扫描已过期或失效，请重新扫描。");
    }
    const seenCandidates = new Set<string>();
    let selectedModels = 0;
    const selections = input.selections.map((selection) => {
      if (
        !isRecord(selection) ||
        typeof selection.candidateId !== "string" ||
        seenCandidates.has(selection.candidateId) ||
        !Array.isArray(selection.modelIds) ||
        !selection.modelIds.length
      )
        throw new Error("本地模型选择无效或重复。");
      seenCandidates.add(selection.candidateId);
      const candidate = scan.candidates.get(selection.candidateId);
      if (!candidate) throw new Error("所选供应商不属于当前扫描结果。");
      if (selection.modelIds.length > MAX_MODELS - selectedModels)
        throw new Error("本地模型导入数量超出限制。");
      const modelsById = new Map(candidate.preview.models.map((model) => [model.modelId, model]));
      const ids = new Set<string>();
      const models = selection.modelIds.map((modelId) => {
        if (typeof modelId !== "string" || ids.has(modelId))
          throw new Error("本地模型选择无效或重复。");
        ids.add(modelId);
        const model = modelsById.get(modelId);
        if (!model) throw new Error("所选模型不属于当前扫描结果。");
        return model;
      });
      selectedModels += models.length;
      const name =
        selection.name === undefined ? candidate.preview.name : boundedText(selection.name, 80);
      if (!name) throw new Error("供应商名称长度必须为 1 到 80 个字符。");
      const suppliedKey = selection.apiKey;
      if (
        suppliedKey !== undefined &&
        (typeof suppliedKey !== "string" || suppliedKey.length > MAX_API_KEY_LENGTH)
      )
        throw new Error("API Key 格式无效。");
      const apiKey =
        typeof suppliedKey === "string" ? suppliedKey.trim() || candidate.apiKey : candidate.apiKey;
      if (typeof suppliedKey === "string") registerRuntimeSecret(suppliedKey.trim());
      if (!apiKey) throw new Error("所选供应商缺少 API Key，请先填写后再导入。");
      let baseUrl = candidate.preview.baseUrl;
      let protocol = candidate.preview.protocol;
      let authMode = candidate.preview.authMode;
      let customHeaderName = candidate.preview.customHeaderName;
      if (candidate.preview.connectionRequired) {
        if (
          typeof selection.protocol !== "string" ||
          !PROTOCOLS.includes(selection.protocol as ProviderProtocol) ||
          selection.protocol === "openai_images" ||
          !boundedText(selection.baseUrl, 2048)
        )
          throw new Error("请为所选模型填写有效的 Base URL 和 API 协议。");
        protocol = selection.protocol as ProviderProtocol;
        try {
          baseUrl = normalizeBaseUrl(selection.baseUrl as string, protocol);
        } catch {
          throw new Error("请为所选模型填写有效的 Base URL 和 API 协议。");
        }
        if (containsSecret(baseUrl, [apiKey]))
          throw new Error("Base URL 不能包含 API Key，请分别填写连接地址和密钥。");
        authMode =
          protocol === "anthropic_messages"
            ? "x_api_key"
            : protocol === "gemini_generate_content"
              ? "x_goog_api_key"
              : "bearer";
        customHeaderName = undefined;
      } else if (selection.baseUrl !== undefined || selection.protocol !== undefined) {
        throw new Error("此扫描结果不允许覆盖连接配置。");
      }
      return {
        models,
        source: candidate.preview.source,
        name,
        apiKey,
        baseUrl,
        protocol,
        authMode,
        customHeaderName,
      };
    });
    let result: LocalModelImportResult;
    try {
      result = this.repository.runInSavepoint(() => {
        const providers = this.repository.listProviders();
        let createdProviders = 0;
        let createdModels = 0;
        let skippedModels = 0;
        let updatedModels = 0;
        const providerIds = new Set<string>();
        for (const selection of selections) {
          const identity = providerIdentity({
            baseUrl: selection.baseUrl,
            protocol: selection.protocol,
            authMode: selection.authMode,
            customHeaderName: selection.customHeaderName ?? null,
          });
          const matching = providers.filter((item) => {
            try {
              return item.name === selection.name && providerIdentity(item) === identity;
            } catch {
              return false;
            }
          });
          let provider = matching.find((item) => {
            try {
              return (
                this.providerService.getActiveApiKey(item.id, { approved: true }) ===
                selection.apiKey
              );
            } catch (error) {
              if (error instanceof ManagedPolicyError) throw error;
              throw new Error("无法读取现有供应商的活动 API Key，请检查系统凭据后重试。");
            }
          });
          if (!provider) {
            provider = this.providerService.createProvider({
              name: selection.name,
              baseUrl: selection.baseUrl,
              protocol: selection.protocol,
              authMode: selection.authMode,
              ...(selection.customHeaderName
                ? { customHeaderName: selection.customHeaderName }
                : {}),
              apiKey: selection.apiKey,
              keyLabel: "本地导入",
              neverReveal: true,
            });
            providers.push(provider);
            createdProviders++;
          }
          providerIds.add(provider.id);
          const modelIds = new Set(provider.models.map((model) => model.modelId));
          for (const model of selection.models) {
            if (modelIds.has(model.modelId)) {
              const existing = provider.models.find((item) => item.modelId === model.modelId);
              if (
                selection.source === "magpie" &&
                model.contextWindowDeclared === true &&
                existing &&
                existing.contextWindow !== model.contextWindow
              ) {
                provider = this.providerService.updateModel({
                  ...existing,
                  contextWindow: model.contextWindow,
                  maxOutputTokens: Math.min(existing.maxOutputTokens, model.contextWindow),
                });
                updatedModels++;
                continue;
              }
              skippedModels++;
              continue;
            }
            provider = this.providerService.createModel({
              ...model,
              providerId: provider.id,
              anthropicNoneBehavior: "disabled",
            });
            modelIds.add(model.modelId);
            createdModels++;
          }
          const index = providers.findIndex((item) => item.id === provider?.id);
          if (index >= 0) providers[index] = provider;
        }
        return {
          createdProviders,
          createdModels,
          updatedModels,
          skippedModels,
          providerIds: [...providerIds],
        };
      });
    } catch (error) {
      recordRuntimeWarning("local-model-import", new Error("LOCAL_MODEL_IMPORT_FAILED"), {
        operation: "import",
      });
      if (error instanceof ManagedPolicyError) throw error;
      if (
        error instanceof Error &&
        error.message === "无法读取现有供应商的活动 API Key，请检查系统凭据后重试。"
      )
        throw error;
      throw new Error("本地模型导入失败，所有更改已回滚。请检查模型配置后重试。");
    }
    this.clearScan();
    return result;
  }

  dispose(): void {
    this.disposed = true;
    this.generation++;
    this.clearScan();
  }

  private assertPolicy(): void {
    if (this.disposed) throw new Error("本地模型导入服务已关闭。");
    this.options.managedPolicy?.assertOperational("local-model-import");
    this.options.managedPolicy?.assertCapability("file.read", { approved: true });
  }

  private clearScan(): void {
    this.current = null;
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
  }
}
