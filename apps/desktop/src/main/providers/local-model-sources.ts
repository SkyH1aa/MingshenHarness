import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, parse as parsePath, resolve } from "node:path";
import { type ParseError, parse as parseJsonc } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import type { ProviderProtocol } from "../../shared/domain";
import type {
  LocalModelPreview,
  LocalModelScanInput,
  LocalModelSource,
  LocalModelSourceStatus,
} from "../../shared/local-models";
import type { ManagedPolicyService } from "../policy/managed-policy-service";
import { readCcSwitchDatabase } from "./local-model-ccswitch-reader";
import { parseCommandCodeModels, parseDeepSeekHarnessModels } from "./local-model-cli";
import {
  parseOpenCodeModels,
  parseQoderModels,
  scrubMetadata,
  sensitiveStrings,
} from "./local-model-extra-ide";
import type { DetectedLocalProvider } from "./local-model-import-service";
import { collectMagpieSource } from "./local-model-magpie";
import { isLocalModelPath } from "./local-model-path";
import { parseStaticLocalModelYaml } from "./local-model-safe-yaml";
import { collectTraeSource } from "./local-model-trae";
import { normalizeBaseUrl } from "./provider-service";

export type { DetectedLocalProvider } from "./local-model-import-service";

export interface LocalModelSourceOptions {
  homeDir?: string;
  appData?: string;
  localAppData?: string;
  env?: NodeJS.ProcessEnv;
  managedPolicy?: ManagedPolicyService;
  fetchImpl?: typeof fetch;
}

type SourceResult = { candidates: DetectedLocalProvider[]; sources: LocalModelSourceStatus[] };
type RecordValue = Record<string, unknown>;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_MODELS = 500;
const DEFAULT_CONTEXT = 32768;
const DEFAULT_OUTPUT = 4096;
const CAPABILITY_WARNING = "未明确声明的上下文长度和能力使用保守默认值，请在导入后核实。";

function record(value: unknown): RecordValue {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as RecordValue) : {};
}

function text(value: unknown, max = 2048): string {
  return typeof value === "string" && value.trim().length <= max && !value.includes("\0")
    ? value.trim()
    : "";
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  if (value.length > MAX_MODELS) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
  return value;
}

function entries(value: unknown, limit: number): [string, unknown][] {
  const result = Object.entries(record(value));
  if (result.length > limit) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
  return result;
}

function positive(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 100000000
    ? value
    : fallback;
}

function uniqueModels(values: LocalModelPreview[]): LocalModelPreview[] {
  const found = new Map<string, LocalModelPreview>();
  for (const value of values)
    if (value.modelId && !found.has(value.modelId)) found.set(value.modelId, value);
  if (found.size > MAX_MODELS) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
  return [...found.values()];
}

function model(id: unknown, value: unknown = {}): LocalModelPreview | null {
  const config = record(value);
  const modelId = text(id, 256);
  if (!modelId) return null;
  const limit = record(config.limit);
  const properties = record(config.properties);
  const inputFormat = record(properties.inputFormat);
  const options = record(config.optionSpecs);
  const modalities = record(config.modalities);
  const contextObject = record(config.contextWindow);
  const contextWindow = positive(
    config.maxInputTokens ??
      contextObject.defaultLength ??
      config.contextWindow ??
      limit.context ??
      properties.contextWindow,
    DEFAULT_CONTEXT,
  );
  const output = positive(
    config.maxOutputTokens ?? limit.output ?? record(options.maxOutputTokens).max,
    DEFAULT_OUTPUT,
  );
  const image =
    config.supportsImages === true ||
    inputFormat.supportsImage === true ||
    array(modalities.input).includes("image");
  const toolCalls = config.supportsToolCall === true || config.supportsTools === true;
  const reasoning = record(config.reasoning);
  return {
    modelId,
    displayName: text(config.name ?? config.displayName, 256) || modelId,
    contextWindow,
    maxOutputTokens: Math.min(output, contextWindow),
    inputModalities: image ? ["text", "image"] : ["text"],
    outputModalities: ["text"],
    toolCalls,
    parallelToolCalls: toolCalls && config.parallelToolCalls === true,
    reasoningLevels: array(reasoning.supportedEfforts)
      .map((level) => text(level, 64))
      .filter(Boolean),
  };
}

function status(
  source: LocalModelSource,
  candidates: DetectedLocalProvider[],
  kind: LocalModelSourceStatus["status"],
): SourceResult {
  return {
    candidates,
    sources: [
      {
        source,
        status: kind === "error" ? kind : candidates.length ? "found" : kind,
        candidates: candidates.length,
        message: "本地配置扫描完成。",
      },
    ],
  };
}

function protocol(value: unknown): ProviderProtocol | null {
  switch (text(value).toLowerCase()) {
    case "anthropic":
    case "anthropic-messages":
    case "anthropicmessages":
      return "anthropic_messages";
    case "openai":
    case "openai-responses":
    case "responses":
      return "openai_responses";
    case "openai-compatible":
    case "openai-chat-completions":
    case "chatcompletions":
    case "chat":
      return "openai_chat_completions";
    case "gemini":
      return "gemini_generate_content";
    default:
      return null;
  }
}

function candidate(
  source: LocalModelSource,
  name: string,
  url: string,
  kind: ProviderProtocol,
  models: LocalModelPreview[],
  key = "",
): DetectedLocalProvider | null {
  const normalizedModels = uniqueModels(models);
  const baseUrl = text(url).replace(/\/chat\/completions\/?$/, "");
  if (!baseUrl || !normalizedModels.length) return null;
  return {
    source,
    name: text(name, 80) || source,
    baseUrl,
    protocol: kind,
    authMode:
      kind === "anthropic_messages"
        ? "x_api_key"
        : kind === "gemini_generate_content"
          ? "x_goog_api_key"
          : "bearer",
    origin: `${source} 本地配置`,
    models: normalizedModels,
    warnings: [CAPABILITY_WARNING],
    ...(key ? { apiKey: key } : {}),
  };
}

function add(target: DetectedLocalProvider[], item: DetectedLocalProvider | null): void {
  if (!item) return;
  if (target.length >= 100) throw new Error("LOCAL_MODEL_RESULT_LIMIT");
  target.push(item);
}

// Opening a regular file with a bounded handle avoids unbounded reads and rejects links.
async function readBounded(path: string): Promise<string | null> {
  if (!isLocalModelPath(path)) throw new Error("LOCAL_MODEL_FILE_INVALID");
  let before: Awaited<ReturnType<typeof lstat>>;
  try {
    before = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error("LOCAL_MODEL_FILE_UNAVAILABLE");
  }
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink > 1 ||
    before.size > MAX_FILE_BYTES
  )
    throw new Error("LOCAL_MODEL_FILE_INVALID");
  const checkAncestors = async () => {
    let current = dirname(resolve(path));
    const root = parsePath(current).root;
    for (;;) {
      const entry = await lstat(current);
      if (!entry.isDirectory() || entry.isSymbolicLink())
        throw new Error("LOCAL_MODEL_FILE_INVALID");
      if (current === root) break;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  };
  await checkAncestors();
  const flags = constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW);
  const handle = await open(path, flags);
  try {
    const current = await handle.stat();
    if (
      !current.isFile() ||
      current.size > MAX_FILE_BYTES ||
      (before.ino && current.ino && (before.ino !== current.ino || before.dev !== current.dev))
    ) {
      throw new Error("LOCAL_MODEL_FILE_INVALID");
    }
    await checkAncestors();
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const result = await handle.read(buffer, length, buffer.length - length, length);
      if (!result.bytesRead) break;
      length += result.bytesRead;
    }
    if (length > MAX_FILE_BYTES) throw new Error("LOCAL_MODEL_FILE_INVALID");
    return buffer.subarray(0, length).toString("utf8");
  } finally {
    await handle.close();
  }
}

function json(source: string): unknown {
  const errors: ParseError[] = [];
  const result = parseJsonc(source, errors, { allowTrailingComma: true });
  if (errors.length) throw new Error("LOCAL_MODEL_FORMAT_INVALID");
  return result;
}

function zcode(value: unknown, source: LocalModelSource = "zcode"): DetectedLocalProvider[] {
  const result: DetectedLocalProvider[] = [];
  const root = record(value);
  const config = record(root.config);
  const providerRules = array(record(config.providerConfigRules).providerRules);
  const modelRules = record(config.modelConfigRules);
  const rules = [
    ...array(modelRules.manualProviderModelRules),
    ...array(modelRules.providerModelRules),
  ];
  for (const entry of providerRules) {
    const rule = record(entry);
    const body = record(rule.config);
    const api = record(body.api);
    const access = record(body.access);
    const kind = protocol(api.type);
    if (rule.enabled === false || !kind || (text(access.type) && text(access.type) !== "api-key"))
      continue;
    const ids = [...array(body.personalModelIds), ...array(body.modelOrder)];
    const models = ids
      .map((id) => {
        const matched = rules.find(
          (item) =>
            text(record(item).providerId) === text(rule.providerId) &&
            text(record(item).modelId) === text(id),
        );
        return model(id, record(matched).config);
      })
      .filter((item): item is LocalModelPreview => item !== null);
    add(
      result,
      candidate(
        source,
        text(rule.providerName) || text(rule.providerId),
        kind === "anthropic_messages" ? anthropicSdkBase(api.baseUrl) : text(api.baseUrl),
        kind,
        models,
        access.type === "api-key" ? text(access.apiKey, 65536) : "",
      ),
    );
  }
  for (const [id, entry] of entries(root.provider, 100)) {
    const provider = record(entry);
    const options = record(provider.options);
    const kind = protocol(provider.kind);
    if (
      provider.enabled === false ||
      !kind ||
      (text(provider.source) && provider.source !== "custom")
    )
      continue;
    const models = entries(provider.models, MAX_MODELS)
      .map(([key, config]) => model(key, config))
      .filter((item): item is LocalModelPreview => item !== null);
    add(
      result,
      candidate(
        source,
        text(provider.name) || id,
        kind === "anthropic_messages"
          ? anthropicSdkBase(options.baseURL ?? options.baseUrl)
          : text(options.baseURL ?? options.baseUrl),
        kind,
        models,
        text(options.apiKey, 65536),
      ),
    );
  }
  return result;
}

function workbuddy(
  value: unknown,
  source: LocalModelSource = "workbuddy",
): DetectedLocalProvider[] {
  const root = record(value);
  const entries = Array.isArray(value) ? array(value) : array(root.models);
  const groups = new Map<
    string,
    { name: string; url: string; key: string; models: LocalModelPreview[] }
  >();
  for (const raw of entries) {
    const entry = record(raw);
    const url = text(entry.url ?? root.url);
    const key = text(entry.apiKey ?? root.apiKey, 65536);
    const parsed = model(entry.id ?? entry.modelId ?? entry.model, entry);
    if (!url || !parsed) continue;
    const identity = JSON.stringify([url, key]);
    const group = groups.get(identity) ?? {
      name: text(entry.vendor ?? root.vendor) || "WorkBuddy",
      url,
      key,
      models: [],
    };
    group.models.push(parsed);
    groups.set(identity, group);
  }
  return [...groups.values()]
    .map((group) => {
      const entry = candidate(
        source,
        group.name,
        group.url,
        "openai_chat_completions",
        group.models,
      );
      if (entry) entry.warnings.push("WorkBuddy 密钥可能加密，需由用户手动填写 API Key。");
      return entry;
    })
    .filter((item): item is DetectedLocalProvider => item !== null);
}

function codex(
  value: unknown,
  env: NodeJS.ProcessEnv,
  source: LocalModelSource = "codex",
  extra: unknown = {},
  explicitKey = "",
): DetectedLocalProvider[] {
  const root = record(value);
  const selected = text(root.model_provider);
  const providers = entries(root.model_providers, 100);
  const result: DetectedLocalProvider[] = [];
  for (const [id, raw] of providers) {
    const config = record(raw);
    const kind = protocol(config.wire_api);
    if (!kind || !text(config.base_url)) continue;
    const names: LocalModelPreview[] = [];
    const primary = id === selected ? model(root.model) : null;
    if (primary) names.push(primary);
    for (const [, profile] of entries(root.profiles, 100)) {
      const settings = record(profile);
      if ((text(settings.model_provider) || selected) !== id) continue;
      const profileModel = model(settings.model ?? root.model);
      if (profileModel) names.push(profileModel);
    }
    for (const item of array(record(extra).models)) {
      const row = record(item);
      const parsed = model(row.model ?? row.id, row);
      if (parsed && id === selected) names.push(parsed);
    }
    const envKey = text(config.env_key, 256);
    const apiKey =
      (id === selected ? explicitKey : "") ||
      (envKey && /^[A-Za-z_][A-Za-z0-9_]*$/.test(envKey) ? text(env[envKey], 65536) : "");
    add(
      result,
      candidate(source, text(config.name) || id, text(config.base_url), kind, names, apiKey),
    );
  }
  return result;
}

function anthropicSdkBase(value: unknown): string {
  const raw = text(value);
  if (!raw) return "";
  try {
    const url = new URL(raw);
    const path = url.pathname.replace(/\/+$/, "");
    url.pathname = path.endsWith("/v1/messages")
      ? path.slice(0, -"/messages".length)
      : path.endsWith("/v1")
        ? path
        : `${path}/v1`;
    return url.toString();
  } catch {
    return "";
  }
}

function claude(value: unknown, source: LocalModelSource = "claude_code"): DetectedLocalProvider[] {
  const root = record(value);
  const env = record(root.env);
  const names = [
    env.ANTHROPIC_MODEL,
    root.model,
    env.ANTHROPIC_DEFAULT_HAIKU_MODEL,
    env.ANTHROPIC_DEFAULT_SONNET_MODEL,
    env.ANTHROPIC_DEFAULT_OPUS_MODEL,
    env.ANTHROPIC_DEFAULT_FABLE_MODEL,
    env.CLAUDE_CODE_SUBAGENT_MODEL,
    env.ANTHROPIC_SMALL_FAST_MODEL,
  ];
  const models = names
    .map((item) => model(item))
    .filter((item): item is LocalModelPreview => item !== null);
  const item = candidate(
    source,
    "Claude Code",
    anthropicSdkBase(env.ANTHROPIC_BASE_URL),
    "anthropic_messages",
    models,
    text(env.ANTHROPIC_API_KEY, 65536),
  );
  return item ? [item] : [];
}

function codexPlusPlus(value: unknown): DetectedLocalProvider[] {
  const result: DetectedLocalProvider[] = [];
  const secrets = sensitiveStrings(value);
  let skipped = false;
  for (const raw of array(record(value).relayProfiles)) {
    const row = record(raw);
    const kind = protocol(row.protocol);
    if (row.relayMode !== "pureApi" || !kind) {
      skipped = true;
      continue;
    }
    const needsBridge =
      (Array.isArray(row.modelRoutes) && row.modelRoutes.length > 0) ||
      (Array.isArray(row.customHeaders) && row.customHeaders.length > 0) ||
      (row.modelRoutes !== undefined && !Array.isArray(row.modelRoutes)) ||
      (row.customHeaders !== undefined && !Array.isArray(row.customHeaders)) ||
      row.sub2apiEnabled === true ||
      row.noAuth === true;
    if (needsBridge) {
      skipped = true;
      continue;
    }
    let upstreamBaseUrl = text(row.upstreamBaseUrl);
    if (kind === "openai_responses" || kind === "openai_chat_completions") {
      try {
        const url = new URL(upstreamBaseUrl);
        if (
          (url.protocol === "http:" || url.protocol === "https:") &&
          !url.username &&
          !url.password &&
          url.pathname === "/" &&
          !upstreamBaseUrl.includes("?") &&
          !upstreamBaseUrl.includes("#")
        )
          upstreamBaseUrl = `${url.origin}/v1`;
      } catch {
        // An unrecognized address may still have a useful explicit model list.
      }
    }
    if (kind === "anthropic_messages") {
      let path: string;
      try {
        path = new URL(upstreamBaseUrl).pathname.replace(/\/+$/, "");
      } catch {
        skipped = true;
        continue;
      }
      if (
        upstreamBaseUrl.includes("#") ||
        (path.endsWith("/messages") && !path.endsWith("/v1/messages"))
      ) {
        skipped = true;
        continue;
      }
      upstreamBaseUrl = anthropicSdkBase(upstreamBaseUrl);
    }
    const ids = array(
      typeof row.modelList === "string" ? row.modelList.split(/[\r\n,]+/) : row.modelList,
    );
    const models = ids
      .map((item) => model(item))
      .filter((item): item is LocalModelPreview => item !== null);
    const keys = array(row.apiKeys)
      .map(record)
      .filter((item) => text(item.apiKey, 65536));
    const active =
      keys.find((item) => text(item.id) === text(row.activeApiKeyId)) ??
      (keys.length === 1 ? keys[0] : undefined);
    let entry = candidate(
      "codexplusplus",
      text(row.name) || "CodexPlusPlus",
      upstreamBaseUrl,
      kind,
      models,
      text(active?.apiKey, 65536),
    );
    if (!entry && models.length) {
      entry = {
        source: "codexplusplus",
        name: text(row.name, 80) || "CodexPlusPlus",
        baseUrl: "",
        protocol: kind,
        authMode: kind === "anthropic_messages" ? "x_api_key" : "bearer",
        connectionRequired: true,
        origin: "codexplusplus 本地配置",
        models: uniqueModels(models),
        warnings: [CAPABILITY_WARNING],
      };
    }
    if (entry) {
      if (kind === "anthropic_messages" && row.anthropicAuthHeader === "authorization")
        entry.authMode = "bearer";
      if (!entry.connectionRequired) {
        try {
          normalizeBaseUrl(entry.baseUrl, entry.protocol);
        } catch {
          entry.baseUrl = "";
          entry.connectionRequired = true;
          delete entry.apiKey;
        }
      }
      if (entry.connectionRequired)
        entry.warnings.push(
          "原配置的协议、地址或认证无法可靠映射；请确认并填写供应商地址、协议和 API Key。",
        );
      entry.warnings.push(
        "此配置直接连接上游，不经过 CodexPlusPlus；中转代理、路由和请求改写不会迁移，请验证兼容性。",
      );
      entry = scrubMetadata(entry, secrets);
    }
    if (entry?.models.length) add(result, entry);
  }
  if (skipped)
    for (const item of result) item.warnings.push("部分配置依赖网关或其他登录方式，未自动导入。");
  return result;
}

function pathsFor(
  source: LocalModelSource,
  input: LocalModelScanInput,
  options: LocalModelSourceOptions,
): string[] {
  const selected = input.customFiles
    ?.filter((item) => item.source === source)
    .map((item) => item.path);
  if (selected?.length) return [...new Set(selected)];
  const env = options.env ?? process.env;
  const home = options.homeDir ?? env.USERPROFILE ?? env.HOME ?? homedir();
  switch (source) {
    case "zcode":
      return [
        join(home, ".zcode", "v2", "provider_config.json"),
        join(home, ".zcode", "v2", "config.json"),
      ];
    case "workbuddy":
      return [
        join(env.WORKBUDDY_CONFIG_DIR || join(home, ".workbuddy"), "models.json"),
        join(home, ".workbuddy-ai", "models.json"),
      ];
    case "codex":
      return [join(env.CODEX_HOME || join(home, ".codex"), "config.toml")];
    case "claude_code":
      return [join(home, ".claude", "settings.json")];
    case "codexplusplus":
      return [
        join(env.CODEX_PLUS_STATE_DIR || join(home, ".codex-session-delete"), "settings.json"),
      ];
    case "ccswitch":
      return [join(home, ".cc-switch", "cc-switch.db")];
    case "commandcode":
      return [join(home, ".commandcode", "providers.json")];
    case "deepseek_harness": {
      const configuredHome = env.DSH_HOME?.trim() || join(home, ".dsh");
      const dshHome =
        configuredHome === "~"
          ? home
          : /^~[\\/]/.test(configuredHome)
            ? join(home, configuredHome.slice(2))
            : configuredHome;
      return [
        join(dshHome, "cordis.patch.yml"),
        join(dshHome, "profiles", "web", "cordis.patch.yml"),
      ];
    }
    case "opencode": {
      const directory = join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode");
      return [
        join(directory, "opencode.json"),
        join(directory, "opencode.jsonc"),
        ...(env.OPENCODE_CONFIG_DIR
          ? [
              join(env.OPENCODE_CONFIG_DIR, "opencode.json"),
              join(env.OPENCODE_CONFIG_DIR, "opencode.jsonc"),
            ]
          : []),
        ...(env.OPENCODE_CONFIG ? [env.OPENCODE_CONFIG] : []),
      ];
    }
    case "qoder":
      return [
        join(env.QODER_CONFIG_DIR || join(home, ".qoder"), "settings.json"),
        join(env.QODERCN_CONFIG_DIR || join(home, ".qoder-cn"), "settings.json"),
      ];
    default:
      return [];
  }
}

function isExplicitlyEmpty(source: LocalModelSource, value: unknown): boolean {
  const root = record(value);
  if (source === "qoder") {
    if (!root.providers || typeof root.providers !== "object" || Array.isArray(root.providers))
      return false;
    return Object.values(record(root.providers)).every((item) => {
      const models = record(item).models;
      return Array.isArray(models) && models.length === 0;
    });
  }
  if (source === "codexplusplus" && Array.isArray(root.relayProfiles)) {
    return root.relayProfiles.every((item) => {
      const models = record(item).modelList;
      return (Array.isArray(models) && models.length === 0) || models === "";
    });
  }
  return false;
}

async function collectFiles(
  source: LocalModelSource,
  input: LocalModelScanInput,
  options: LocalModelSourceOptions,
): Promise<SourceResult> {
  const candidates: DetectedLocalProvider[] = [];
  let found = false;
  let failed = false;
  let allExplicitlyEmpty = true;
  const seenPaths = new Set<string>();
  for (const path of pathsFor(source, input, options)) {
    try {
      const resolved = resolve(path);
      const identity = process.platform === "win32" ? resolved.toLowerCase() : resolved;
      if (seenPaths.has(identity)) continue;
      seenPaths.add(identity);
      const content = await readBounded(path);
      if (content === null) continue;
      found = true;
      const value =
        source === "codex"
          ? parseToml(content)
          : source === "deepseek_harness"
            ? await parseStaticLocalModelYaml(content)
            : json(content);
      allExplicitlyEmpty &&= isExplicitlyEmpty(source, value);
      const parsed =
        source === "zcode"
          ? zcode(value)
          : source === "workbuddy"
            ? workbuddy(value)
            : source === "codex"
              ? codex(value, options.env ?? process.env)
              : source === "claude_code"
                ? claude(value)
                : source === "codexplusplus"
                  ? codexPlusPlus(value)
                  : source === "commandcode"
                    ? parseCommandCodeModels(value)
                    : source === "deepseek_harness"
                      ? parseDeepSeekHarnessModels(value)
                      : source === "opencode"
                        ? parseOpenCodeModels(value)
                        : source === "qoder"
                          ? parseQoderModels(value)
                          : [];
      candidates.push(...parsed);
      if (source === "zcode" && !input.customFiles?.some((entry) => entry.source === source)) break;
    } catch {
      failed = true;
      if (source === "zcode" && !input.customFiles?.some((entry) => entry.source === source)) break;
    }
  }
  return status(
    source,
    candidates,
    failed ? "error" : !found ? "not_found" : allExplicitlyEmpty ? "empty" : "unsupported",
  );
}

async function collectCcSwitch(
  input: LocalModelScanInput,
  options: LocalModelSourceOptions,
): Promise<SourceResult> {
  const candidates: DetectedLocalProvider[] = [];
  let found = false;
  let failed = false;
  for (const path of pathsFor("ccswitch", input, options)) {
    try {
      if (!isLocalModelPath(path)) throw new Error("LOCAL_MODEL_FILE_INVALID");
      try {
        await lstat(path);
        found = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      const rows = await readCcSwitchDatabase(resolve(path));
      for (const raw of rows) {
        const row = record(raw);
        let config: RecordValue;
        try {
          config = record(json(text(row.settings_config, 1024 * 1024)));
        } catch {
          failed = true;
          continue;
        }
        let parsed: DetectedLocalProvider[] = [];
        if (row.app_type === "claude") parsed = claude(config, "ccswitch");
        else if (row.app_type === "workbuddy") parsed = workbuddy(config, "ccswitch");
        else if (row.app_type === "zcode") {
          parsed = zcode(
            config.provider || config.config ? config : { provider: config },
            "ccswitch",
          );
        } else if (row.app_type === "codex" && typeof config.config === "string") {
          try {
            parsed = codex(
              parseToml(config.config),
              options.env ?? process.env,
              "ccswitch",
              config.modelCatalog,
              text(record(config.auth).OPENAI_API_KEY, 65536),
            );
          } catch {
            failed = true;
          }
        }
        for (const entry of parsed) {
          const name = text(row.name, 80);
          candidates.push({ ...entry, ...(name ? { name } : {}), origin: "CC Switch 本地配置" });
        }
      }
    } catch {
      failed = true;
    }
  }
  return status("ccswitch", candidates, failed ? "error" : found ? "unsupported" : "not_found");
}

export async function collectLocalModelSources(
  input: LocalModelScanInput,
  options: LocalModelSourceOptions = {},
): Promise<SourceResult> {
  const entries = await Promise.all(
    input.sources.map(async (source): Promise<SourceResult> => {
      try {
        if (source === "trae") return await collectTraeSource(input, options);
        if (source === "magpie") return await collectMagpieSource(input, options);
        if (source === "ccswitch") return await collectCcSwitch(input, options);
        return await collectFiles(source, input, options);
      } catch {
        return status(source, [], "error");
      }
    }),
  );
  const candidates: DetectedLocalProvider[] = [];
  const sources: LocalModelSourceStatus[] = [];
  let modelCount = 0;
  for (const entry of entries) {
    const start = candidates.length;
    let truncated = false;
    for (const raw of entry.candidates) {
      const remaining = 5000 - modelCount;
      if (candidates.length >= 200 || remaining <= 0) {
        truncated = true;
        continue;
      }
      const models = raw.models.slice(0, remaining);
      truncated ||= models.length !== raw.models.length;
      if (models.length) {
        candidates.push({ ...raw, models });
        modelCount += models.length;
      }
    }
    if (truncated) {
      for (let i = start; i < candidates.length; i++) {
        const item = candidates[i];
        if (item)
          item.warnings = [
            ...item.warnings.slice(0, 31),
            "扫描结果已达数量上限，请缩小来源范围后重试。",
          ];
      }
    }
    for (const source of entry.sources) {
      sources.push({
        ...source,
        status: truncated ? "error" : source.status,
        candidates: candidates.length - start,
      });
    }
  }
  return { candidates, sources };
}
