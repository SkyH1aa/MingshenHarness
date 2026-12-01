import type { ProviderProtocol } from "../../shared/domain";
import type { LocalModelPreview } from "../../shared/local-models";
import type { DetectedLocalProvider } from "./local-model-import-service";
import { normalizeBaseUrl } from "./provider-service";

type ObjectValue = Record<string, unknown>;
type TextProtocol = Exclude<ProviderProtocol, "openai_images">;

const MAX_PROVIDERS = 100;
const MAX_MODELS = 500;
const MAX_SCAN_NODES = 50_000;
const MAX_SECRETS = 256;
const MAX_SECRET_CHARS = 128 * 1024;
const DEFAULT_CONTEXT = 32_768;
const DEFAULT_OUTPUT = 4096;
const CAPABILITY_WARNING = "模型能力和未声明的上下文使用保守默认值，导入后请按实际接口核实。";
const CREDENTIAL_WARNING = "第三方凭据、登录或订阅不会迁移；请使用有权调用此接口的 API Key。";
const LAYER_WARNING =
  "此结果只来自所选配置文件，未合并其他配置层或内置模型目录；请核实当前生效的协议和地址。";

function object(value: unknown): ObjectValue | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as ObjectValue)
    : null;
}

function text(value: unknown, limit = 2048): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  const hasControls = [...trimmed].some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || (code >= 127 && code <= 159);
  });
  return trimmed.length > 0 &&
    trimmed.length <= limit &&
    !hasControls &&
    !/^[!$]|^(?:env|file):|\{(?:env|file):|\$\{/i.test(trimmed)
    ? trimmed
    : "";
}

function sensitiveStrings(value: unknown): string[] {
  const found = new Set<string>();
  let nodes = 0;
  let chars = 0;
  const add = (raw: string) => {
    const item = raw.trim();
    if (!item || found.has(item)) return;
    chars += item.length;
    if (item.length > 65_536 || chars > MAX_SECRET_CHARS || found.size >= MAX_SECRETS)
      throw new Error("LOCAL_MODEL_RESULT_LIMIT");
    found.add(item);
  };
  const walk = (raw: unknown, depth: number, sensitive: boolean) => {
    if (++nodes > MAX_SCAN_NODES || depth > 8) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
    if (typeof raw === "string") {
      if (sensitive) {
        add(raw);
        const token = /^\s*(?:bearer|basic|token)\s+(\S+)\s*$/i.exec(raw)?.[1];
        if (token) add(token);
      }
      return;
    }
    if (!raw || typeof raw !== "object") return;
    if (Array.isArray(raw)) {
      for (const item of raw) walk(item, depth + 1, sensitive);
      return;
    }
    for (const [key, item] of Object.entries(raw)) {
      walk(
        item,
        depth + 1,
        sensitive ||
          /^(?:api[-_]?key|secret|client[-_]?secret|password|token|access[-_]?token|refresh[-_]?token|authorization|auth|authentication|oauth|credentials?|headers?|cookies?|env|environment)$/i.test(
            key,
          ),
      );
    }
  };
  walk(value, 0, false);
  return [...found];
}

function scrubCandidates(
  candidates: DetectedLocalProvider[],
  secrets: readonly string[],
): DetectedLocalProvider[] {
  const contains = (value: string) => {
    if (secrets.some((secret) => value.includes(secret))) return true;
    try {
      const decoded = decodeURIComponent(value);
      return decoded !== value && secrets.some((secret) => decoded.includes(secret));
    } catch {
      return false;
    }
  };
  const marker = ["[已隐藏]", "*", ""].find((item) => !contains(item)) ?? "";
  const redact = (value: string) => {
    let result = value;
    for (const secret of secrets) result = result.split(secret).join(marker);
    return contains(result) ? marker : result;
  };
  for (const candidate of candidates) {
    candidate.name = redact(candidate.name);
    candidate.origin = redact(candidate.origin);
    candidate.warnings = candidate.warnings.map(redact);
    if (
      contains(candidate.baseUrl) ||
      (candidate.customHeaderName !== undefined && contains(candidate.customHeaderName))
    ) {
      candidate.baseUrl = "";
      candidate.connectionRequired = true;
      delete candidate.apiKey;
      delete candidate.customHeaderName;
    }
    candidate.models = candidate.models
      .filter((item) => !contains(item.modelId))
      .map((item) => ({
        ...item,
        displayName: redact(item.displayName),
        reasoningLevels: item.reasoningLevels.filter((level) => !contains(level)),
      }));
  }
  return candidates.filter((candidate) => candidate.name && candidate.models.length > 0);
}

function entries(value: unknown, limit: number): [string, unknown][] {
  const item = object(value);
  if (!item) return [];
  const found = Object.entries(item);
  if (found.length > limit) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
  return found;
}

function hasContent(value: unknown): boolean {
  if (value === undefined) return false;
  const fields = object(value);
  return !fields || Object.keys(fields).length > 0;
}

function hasUnmappedProviderOptions(value: unknown): boolean {
  if (value === undefined) return false;
  const fields = object(value);
  if (!fields) return true;
  return Object.keys(fields).some((key) => {
    if (key === "baseURL") return false;
    if (key === "headers") return false;
    return true;
  });
}

function positive(value: unknown, fallback: number): number {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= 100_000_000
    ? value
    : fallback;
}

function wire(value: unknown): TextProtocol | null {
  switch (value) {
    case "openai-completions":
      return "openai_chat_completions";
    case "openai-responses":
      return "openai_responses";
    case "anthropic-messages":
      return "anthropic_messages";
    case "google-generative-ai":
      return "gemini_generate_content";
    default:
      return null;
  }
}

function authMode(protocol: TextProtocol): DetectedLocalProvider["authMode"] {
  return protocol === "anthropic_messages"
    ? "x_api_key"
    : protocol === "gemini_generate_content"
      ? "x_goog_api_key"
      : "bearer";
}

function commandProtocol(value: ObjectValue): TextProtocol | null {
  if (value.api !== undefined) {
    const parsed = wire(value.api);
    return parsed === "gemini_generate_content" ? null : parsed;
  }
  if (
    value.npm === undefined ||
    value.npm === "@ai-sdk/openai-compatible" ||
    value.npm === "@ai-sdk/openai"
  )
    return "openai_chat_completions";
  return value.npm === "@ai-sdk/anthropic" ? "anthropic_messages" : null;
}

function commandBaseUrl(value: unknown, protocol: TextProtocol): string {
  const raw = text(value);
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.search || url.hash) return "";
    let path = url.pathname.replace(/\/+$/, "");
    if (protocol === "openai_chat_completions" && path.endsWith("/v1/chat/completions"))
      path = path.slice(0, -"/chat/completions".length);
    if (protocol === "anthropic_messages") {
      if (path.endsWith("/v1/messages")) path = path.slice(0, -"/messages".length);
      else if (path.endsWith("/messages")) return "";
      else if (!path.endsWith("/v1")) path += "/v1";
    }
    url.pathname = path;
    return normalizeBaseUrl(url.toString(), protocol);
  } catch {
    return "";
  }
}

function commandModel(id: string, raw: ObjectValue): LocalModelPreview | null {
  const modelId = text(id, 256);
  if (!modelId) return null;
  const limit = object(raw.limit);
  const contextWindow = positive(raw.contextWindow ?? limit?.context, DEFAULT_CONTEXT);
  const output = positive(raw.maxOutput ?? limit?.output, DEFAULT_OUTPUT);
  const supported = new Set(["low", "medium", "high", "xhigh", "max"]);
  const efforts = Array.isArray(raw.reasoningEfforts)
    ? raw.reasoningEfforts.filter(
        (item): item is string => typeof item === "string" && supported.has(item),
      )
    : raw.reasoning === true
      ? ["low", "medium", "high"]
      : [];
  return {
    modelId,
    displayName: text(raw.name, 256) || modelId,
    contextWindow,
    maxOutputTokens: Math.min(contextWindow, output),
    inputModalities: ["text"],
    outputModalities: ["text"],
    toolCalls: false,
    parallelToolCalls: false,
    reasoningLevels: [...new Set(efforts)],
  };
}

export function parseCommandCodeModels(value: unknown): DetectedLocalProvider[] {
  const secrets = sensitiveStrings(value);
  const result: DetectedLocalProvider[] = [];
  let total = 0;
  for (const [id, raw] of entries(object(value)?.provider, MAX_PROVIDERS)) {
    const provider = object(raw);
    if (!provider || provider.disabled === true || provider.enabled === false) continue;
    const providerProtocol = commandProtocol(provider);
    // Unknown API and npm types need explicit confirmation instead of guessed routing.
    if (provider.api !== undefined && !providerProtocol) continue;
    const name = text(provider.name, 60) || text(id, 60) || "CommandCode";
    const providerUrl = provider.baseURL ?? object(provider.options)?.baseURL;
    const providerHeaders =
      hasContent(provider.headers) || hasContent(object(provider.options)?.headers);
    const providerOptions = hasUnmappedProviderOptions(provider.options);
    const groups = new Map<string, DetectedLocalProvider>();
    for (const [modelId, modelRaw] of entries(provider.models, MAX_MODELS)) {
      if (++total > MAX_MODELS) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
      const config = object(modelRaw);
      if (!config) continue;
      const parsed = commandModel(modelId, config);
      if (!parsed) continue;
      const perModelProtocol = config.api !== undefined ? wire(config.api) : providerProtocol;
      if (
        config.api !== undefined &&
        (!perModelProtocol || perModelProtocol === "gemini_generate_content")
      )
        continue;
      const protocol = perModelProtocol ?? "openai_chat_completions";
      const baseUrl = commandBaseUrl(config.baseURL ?? providerUrl, protocol);
      const hasHeaders = providerHeaders || hasContent(config.headers);
      const hasOptions = providerOptions || hasContent(config.options);
      const connectionRequired = !perModelProtocol || !baseUrl || hasHeaders || hasOptions;
      const identity = JSON.stringify([protocol, baseUrl, connectionRequired]);
      let group = groups.get(identity);
      if (!group) {
        group = {
          source: "commandcode",
          name,
          baseUrl: connectionRequired ? "" : baseUrl,
          protocol,
          authMode: authMode(protocol),
          origin: "CommandCode providers.json",
          ...(connectionRequired ? { connectionRequired: true } : {}),
          models: [],
          warnings: [CAPABILITY_WARNING, CREDENTIAL_WARNING],
        };
        if (connectionRequired)
          group.warnings.push(
            "原配置的协议、地址、请求头或请求参数无法直接映射；请自行确认接口后填写连接信息。",
          );
        if (provider.apiKey === false)
          group.warnings.push(
            "原接口不需要密钥；本应用要求提供 API Key 并发送鉴权头，兼容性需自行确认。",
          );
        groups.set(identity, group);
      }
      const headersWarning = "原配置中的自定义请求头不会导入；依赖请求头的服务可能无法连接。";
      const optionsWarning = "原配置中的自定义请求参数不会迁移，可能影响模型的实际行为。";
      if (hasHeaders && !group.warnings.includes(headersWarning))
        group.warnings.push(headersWarning);
      if (hasOptions && !group.warnings.includes(optionsWarning))
        group.warnings.push(optionsWarning);
      if (!group.models.some((item) => item.modelId === parsed.modelId)) group.models.push(parsed);
    }
    const values = [...groups.values()];
    for (const [index, candidate] of values.entries()) {
      if (values.length > 1) candidate.name = `${name} (${index + 1})`;
      result.push(candidate);
    }
  }
  return scrubCandidates(result, secrets);
}

function deepSeekModel(
  id: unknown,
  raw: ObjectValue,
  defaultInput: unknown,
): LocalModelPreview | null {
  const modelId = text(id, 256);
  if (!modelId) return null;
  const input =
    Array.isArray(raw.input) && raw.input.length
      ? raw.input
      : (raw.inputModalities ?? defaultInput);
  if (Array.isArray(input) && input.length && !input.includes("text")) return null;
  const contextWindow = positive(raw.contextWindow, DEFAULT_CONTEXT);
  const output = positive(raw.maxTokens, DEFAULT_OUTPUT);
  const rawEfforts = object(raw.reasoningEfforts);
  const levels = rawEfforts
    ? entries(rawEfforts, 32)
        .filter(
          ([key, wireName]) =>
            (key === "off" && (wireName === null || wireName === "")) || wireName === key,
        )
        .map(([key]) => text(key, 64))
        .filter(Boolean)
    : [];
  return {
    modelId,
    displayName: text(raw.name, 256) || modelId,
    contextWindow,
    maxOutputTokens: Math.min(contextWindow, output),
    inputModalities: Array.isArray(input) && input.includes("image") ? ["text", "image"] : ["text"],
    outputModalities: ["text"],
    toolCalls: false,
    parallelToolCalls: false,
    reasoningLevels: [...new Set(levels)],
  };
}

function deepSeekModels(config: ObjectValue): LocalModelPreview[] {
  if (Array.isArray(config.models) && config.models.length > MAX_MODELS)
    throw new Error("LOCAL_MODEL_RESULT_LIMIT");
  const declared = Array.isArray(config.models)
    ? config.models.map((value) => {
        const row = object(value);
        return row ? ([row.id, row] as const) : ([null, {}] as const);
      })
    : entries(config.modelOverrides, MAX_MODELS).map(
        ([id, value]) => [id, object(value) ?? {}] as const,
      );
  if (declared.length > MAX_MODELS) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
  const found = new Map<string, LocalModelPreview>();
  for (const [id, raw] of declared) {
    const model = deepSeekModel(id, raw, config.defaultInput);
    if (model && !found.has(model.modelId)) found.set(model.modelId, model);
  }
  return [...found.values()];
}

export function parseDeepSeekHarnessModels(value: unknown): DetectedLocalProvider[] {
  if (!Array.isArray(value)) return [];
  if (value.length > MAX_PROVIDERS) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
  const secrets = sensitiveStrings(value);
  const result: DetectedLocalProvider[] = [];
  let total = 0;
  for (const raw of value) {
    const entry = object(raw);
    if (!entry) continue;
    const id = text(entry.id, 128);
    const name = text(entry.name, 128);
    const config = object(entry.config);
    if (!config) continue;
    if (id === "llm-pi-ai" || name === "@deepseek-ai/dsh-llm-pi-ai") {
      for (const [providerId, rawProvider] of entries(config.providers, MAX_PROVIDERS)) {
        const provider = object(rawProvider);
        if (!provider) continue;
        const models = deepSeekModels(provider);
        total += models.length;
        if (total > MAX_MODELS) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
        if (!models.length) continue;
        const protocol = wire(provider.api) ?? "openai_chat_completions";
        result.push({
          source: "deepseek_harness",
          name: text(provider.displayName, 80) || text(providerId, 80) || "DeepSeek Harness",
          baseUrl: "",
          connectionRequired: true,
          protocol,
          authMode: authMode(protocol),
          origin: "DeepSeek Harness cordis.patch.yml",
          models,
          warnings: [
            CAPABILITY_WARNING,
            CREDENTIAL_WARNING,
            LAYER_WARNING,
            "兼容参数及自定义请求头不会迁移。",
          ],
        });
      }
    } else if (
      id === "llm-deepseek" ||
      id === "llm-deepseek-api-key" ||
      name === "@deepseek-ai/dsh-llm-deepseek-api-key"
    ) {
      const models = deepSeekModels(config);
      total += models.length;
      if (total > MAX_MODELS) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
      if (!models.length) continue;
      result.push({
        source: "deepseek_harness",
        name: "DeepSeek Harness",
        baseUrl: "",
        connectionRequired: true,
        protocol: "anthropic_messages",
        authMode: "x_api_key",
        origin: "DeepSeek Harness cordis.patch.yml",
        models,
        warnings: [CAPABILITY_WARNING, CREDENTIAL_WARNING, LAYER_WARNING],
      });
    }
  }
  if (result.length > MAX_PROVIDERS) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
  return scrubCandidates(result, secrets);
}
