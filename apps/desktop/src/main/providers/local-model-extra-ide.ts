import type { LocalModelPreview } from "../../shared/local-models";
import type { DetectedLocalProvider } from "./local-model-import-service";
import { normalizeBaseUrl } from "./provider-service";

const MAX_PROVIDERS = 100;
const MAX_MODELS = 500;
const MAX_SCAN_NODES = 50_000;
const MAX_SECRETS = 256;
const MAX_SECRET_CHARS = 128 * 1024;
const DEFAULT_CONTEXT = 32_768;
const DEFAULT_OUTPUT = 4_096;
type TextProtocol = "openai_chat_completions" | "openai_responses" | "anthropic_messages";
type Connection = {
  baseUrl: string;
  protocol: TextProtocol;
  authMode: "bearer" | "x_api_key";
  apiKey?: string;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const result = value.trim();
  const hasControls = [...result].some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || (code >= 127 && code <= 159);
  });
  if (!result || result.length > max || hasControls || /\{(?:env|file):|\$\{/i.test(result))
    return "";
  return result;
}

function positive(value: unknown, fallback: number): number {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= 100_000_000
    ? value
    : fallback;
}

function model(
  id: unknown,
  value: unknown,
  source: "opencode" | "qoder",
): LocalModelPreview | null {
  const config = record(value);
  const modelId = text(id, 256);
  if (!modelId || config.disabled === true || config.status === "deprecated") return null;
  if (source === "opencode" && config.type !== undefined && config.type !== "chat") return null;
  const limit = record(config.limit);
  const contextWindow = positive(config.contextWindow ?? limit.context, DEFAULT_CONTEXT);
  const maxOutputTokens = Math.min(
    positive(config.maxOutputTokens ?? limit.output, DEFAULT_OUTPUT),
    contextWindow,
  );
  const capabilities = record(config.capabilities);
  const modalities = record(config.modalities);
  const input = Array.isArray(capabilities.input) ? capabilities.input : modalities.input;
  const vision = capabilities.vision === true || (Array.isArray(input) && input.includes("image"));
  const tools = capabilities.tools === true || config.tool_call === true;
  return {
    modelId,
    displayName: text(config.name ?? config.displayName, 256) || modelId,
    contextWindow,
    maxOutputTokens,
    inputModalities: vision ? ["text", "image"] : ["text"],
    outputModalities: ["text"],
    toolCalls: tools,
    parallelToolCalls: false,
    reasoningLevels: [],
  };
}

function uniqueModels(models: (LocalModelPreview | null)[]): LocalModelPreview[] {
  const result = new Map<string, LocalModelPreview>();
  for (const item of models) {
    if (item && !result.has(item.modelId)) result.set(item.modelId, item);
  }
  return [...result.values()];
}

function providerEntries(value: unknown): [string, unknown][] {
  const entries = Object.entries(record(value));
  if (entries.length > MAX_PROVIDERS) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
  return entries;
}

function present(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
}

function hasUnsupportedOptions(value: unknown): boolean {
  if (value === undefined) return false;
  if (!value || typeof value !== "object" || Array.isArray(value)) return true;
  return Object.entries(value).some(
    ([key, option]) => !["baseURL", "apiKey"].includes(key) && present(option),
  );
}

function credentials(value: unknown): { valid: boolean; apiKey?: string } {
  if (value === undefined || value === "") return { valid: true };
  const apiKey = text(value, 65_536);
  // Shell-style references and commands must not be mistaken for literal API keys.
  if (!apiKey || /^[!$]|^env:|^file:|^\{\{/i.test(apiKey)) return { valid: false };
  return { valid: true, apiKey };
}

function protocolForPackage(value: unknown): TextProtocol | null {
  switch (value) {
    case "@ai-sdk/openai-compatible":
    case "@opencode/ai/providers/openai-compatible":
    case "@opencode/ai/providers/openai/chat":
    case "aisdk:@ai-sdk/openai-compatible":
      return "openai_chat_completions";
    case "@ai-sdk/openai":
    case "@opencode/ai/providers/openai":
    case "@opencode/ai/providers/openai/responses":
    case "@opencode/ai/providers/openai-compatible/responses":
    case "aisdk:@ai-sdk/openai":
      return "openai_responses";
    case "@ai-sdk/anthropic":
    case "@opencode/ai/providers/anthropic":
    case "aisdk:@ai-sdk/anthropic":
      return "anthropic_messages";
    default:
      return null;
  }
}

function baseUrl(value: unknown, protocol: TextProtocol, endpoint: boolean): string {
  const raw = text(value, 2048);
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.search || url.hash) return "";
    const path = url.pathname.replace(/\/+$/, "");
    if (endpoint) {
      const suffix = protocol === "anthropic_messages" ? "/messages" : "/chat/completions";
      if (!path.endsWith(`/v1${suffix}`)) return "";
      url.pathname = path.slice(0, -suffix.length);
    }
    return normalizeBaseUrl(url.toString(), protocol);
  } catch {
    return "";
  }
}

export function sensitiveStrings(value: unknown): string[] {
  const found = new Set<string>();
  let nodes = 0;
  let totalChars = 0;
  const walk = (raw: unknown, depth: number, sensitive: boolean) => {
    if (++nodes > MAX_SCAN_NODES || depth > 8) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (sensitive && trimmed && !found.has(trimmed)) {
        totalChars += trimmed.length;
        if (trimmed.length > 65_536 || totalChars > MAX_SECRET_CHARS || found.size >= MAX_SECRETS)
          throw new Error("LOCAL_MODEL_RESULT_LIMIT");
        found.add(trimmed);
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
          /^(?:api[-_]?key|secret|client[-_]?secret|password|token|access[-_]?token|refresh[-_]?token|authorization|headers|custom[-_]?headers)$/i.test(
            key,
          ),
      );
    }
  };
  walk(value, 0, false);
  return [...found];
}

export function scrubMetadata(
  candidate: DetectedLocalProvider,
  secrets: string[],
): DetectedLocalProvider {
  const redact = (value: string) =>
    secrets.reduce((result, secret) => result.split(secret).join("[已隐藏]"), value);
  const contains = (value: string) => secrets.some((secret) => value.includes(secret));
  candidate.name = redact(candidate.name);
  if (candidate.baseUrl && contains(candidate.baseUrl)) {
    candidate.baseUrl = "";
    candidate.connectionRequired = true;
    delete candidate.apiKey;
    candidate.warnings[0] = "原配置包含敏感信息，请确认并填写供应商地址、协议和 API Key。";
  }
  candidate.models = candidate.models
    .filter((item) => !contains(item.modelId))
    .map((item) => ({ ...item, displayName: redact(item.displayName) }));
  return candidate;
}

function candidate(
  source: "opencode" | "qoder",
  name: string,
  models: LocalModelPreview[],
  connection: Connection | null,
  protocolHint: TextProtocol = "openai_chat_completions",
): DetectedLocalProvider | null {
  if (!models.length) return null;
  return {
    source,
    name: text(name, 80) || (source === "opencode" ? "OpenCode" : "Qoder"),
    baseUrl: connection?.baseUrl ?? "",
    protocol: connection?.protocol ?? protocolHint,
    authMode: connection?.authMode ?? "bearer",
    ...(connection
      ? connection.apiKey
        ? { apiKey: connection.apiKey }
        : {}
      : { connectionRequired: true }),
    origin: source === "opencode" ? "OpenCode 本地模型配置" : "Qoder 本地模型配置",
    models,
    warnings: [
      ...(connection
        ? ["仅迁移可识别的接口地址及字面 API Key；第三方登录、订阅和其他凭据不会迁移。"]
        : ["原配置的协议、地址或认证无法可靠映射；请确认并填写供应商地址、协议和 API Key。"]),
      ...(source === "opencode"
        ? ["此结果仅来自当前配置文件，未合并其他配置层或内置模型目录；请核实当前生效配置。"]
        : ["仅识别本地自定义供应商配置，不迁移订阅账户或内置模型目录。"]),
      "未声明的模型能力和上下文使用保守默认值，请在导入后核实。",
    ],
  };
}

/** Parses explicit models without resolving file or environment credential references. */
export function parseOpenCodeModels(value: unknown): DetectedLocalProvider[] {
  const root = record(value);
  const v1 = record(root.provider);
  const v2 = record(root.providers);
  // V2 provider definitions take precedence when both top-level forms contain an ID.
  const providers = new Map([...providerEntries(v1), ...providerEntries(v2)]);
  if (providers.size > MAX_PROVIDERS) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
  const secrets = sensitiveStrings({ v1, v2 });
  const result: DetectedLocalProvider[] = [];
  let total = 0;
  for (const [id, raw] of providers) {
    const config = record(raw);
    if (config.disabled === true || config.enabled === false) continue;
    const models = Object.entries(record(config.models));
    total += models.length;
    if (total > MAX_MODELS) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
    const isV2 = Object.hasOwn(v2, id);
    const options = record(isV2 ? config.settings : config.options);
    const protocol = protocolForPackage(isV2 ? config.package : config.npm);
    const endpoint = protocol ? baseUrl(options.baseURL ?? config.api, protocol, false) : "";
    const auth = credentials(options.apiKey);
    const providerUnsupported =
      hasUnsupportedOptions(isV2 ? config.settings : config.options) ||
      [
        config.headers,
        config.body,
        config.canonical,
        config.auth,
        config.env,
        config.variants,
        config.apiKey,
        config.token,
        config.baseURL,
        config.baseUrl,
        config.query,
        config.queryParams,
      ].some(present);
    const supported: LocalModelPreview[] = [];
    const needsConnection: LocalModelPreview[] = [];
    for (const [key, rawModel] of models) {
      if (!rawModel || typeof rawModel !== "object" || Array.isArray(rawModel)) continue;
      const item = record(rawModel);
      // The map key is an alias; modelID/id is the ID actually sent upstream.
      const actualId = isV2 ? (item.modelID ?? key) : (item.id ?? key);
      const parsed = model(actualId, item, "opencode");
      if (!parsed) continue;
      const modelUnsupported = [
        item.package,
        item.npm,
        item.settings,
        item.options,
        item.headers,
        item.body,
        item.canonical,
        item.variants,
        item.api,
        item.apiKey,
        item.token,
        item.auth,
        item.env,
        item.baseUrl,
        item.baseURL,
        item.query,
        item.queryParams,
      ].some(present);
      (protocol && endpoint && auth.valid && !providerUnsupported && !modelUnsupported
        ? supported
        : needsConnection
      ).push(parsed);
    }
    const connection: Connection | null =
      protocol && endpoint && auth.valid
        ? {
            baseUrl: endpoint,
            protocol,
            authMode: protocol === "anthropic_messages" ? "x_api_key" : "bearer",
            ...(auth.apiKey ? { apiKey: auth.apiKey } : {}),
          }
        : null;
    const name = text(config.name, 80) || id;
    for (const entry of [
      candidate("opencode", name, uniqueModels(supported), connection),
      candidate("opencode", name, uniqueModels(needsConnection), null),
    ]) {
      if (!entry) continue;
      const sanitized = scrubMetadata(entry, secrets);
      if (sanitized.models.length) result.push(sanitized);
    }
  }
  return result;
}

/** Parses the publicly documented-by-users Qoder custom provider shape, not account models. */
export function parseQoderModels(value: unknown): DetectedLocalProvider[] {
  const providers = providerEntries(record(value).providers);
  const secrets = sensitiveStrings(Object.fromEntries(providers));
  const result: DetectedLocalProvider[] = [];
  let total = 0;
  for (const [id, raw] of providers) {
    const config = record(raw);
    if (
      config.disabled === true ||
      config.enabled === false ||
      (config.type !== undefined && config.type !== "openai-compatible") ||
      (config.protocol !== "openai" &&
        config.protocol !== "anthropic" &&
        config.protocol !== "openai-responses") ||
      (config.authType !== undefined &&
        config.authType !== "api-key" &&
        config.authType !== "bearer") ||
      !Array.isArray(config.models)
    )
      continue;
    total += config.models.length;
    if (total > MAX_MODELS) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
    const protocol: TextProtocol =
      config.protocol === "anthropic"
        ? "anthropic_messages"
        : config.protocol === "openai-responses"
          ? "openai_responses"
          : "openai_chat_completions";
    const pairedAuth =
      protocol === "anthropic_messages"
        ? config.authType === "api-key"
        : config.authType === "bearer";
    const endpoint = baseUrl(config.baseUrl, protocol, true);
    const auth = credentials(config.apiKey);
    const unsupported = [
      config.headers,
      config.body,
      config.auth,
      config.oauth,
      config.token,
      config.settings,
      config.options,
      config.baseURL,
      config.query,
      config.queryParams,
    ].some(present);
    const connection: Connection | null =
      config.type === "openai-compatible" &&
      protocol !== "openai_responses" &&
      pairedAuth &&
      endpoint &&
      auth.valid &&
      !unsupported
        ? {
            baseUrl: endpoint,
            protocol,
            authMode: protocol === "anthropic_messages" ? "x_api_key" : "bearer",
            ...(auth.apiKey ? { apiKey: auth.apiKey } : {}),
          }
        : null;
    const supported: LocalModelPreview[] = [];
    const needsConnection: LocalModelPreview[] = [];
    for (const rawModel of config.models) {
      if (!rawModel || typeof rawModel !== "object" || Array.isArray(rawModel)) continue;
      const item = record(rawModel);
      const parsed = model(item.model, item, "qoder");
      if (!parsed) continue;
      const modelUnsupported = [
        item.baseUrl,
        item.baseURL,
        item.protocol,
        item.authType,
        item.apiKey,
        item.headers,
        item.body,
        item.auth,
        item.oauth,
        item.token,
        item.settings,
        item.options,
        item.query,
        item.queryParams,
      ].some(present);
      (connection && !modelUnsupported ? supported : needsConnection).push(parsed);
    }
    const name = text(config.displayName, 80) || id;
    for (const entry of [
      candidate("qoder", name, uniqueModels(supported), connection),
      candidate("qoder", name, uniqueModels(needsConnection), null, protocol),
    ]) {
      if (!entry) continue;
      const sanitized = scrubMetadata(entry, secrets);
      if (sanitized.models.length) result.push(sanitized);
    }
  }
  return result;
}
