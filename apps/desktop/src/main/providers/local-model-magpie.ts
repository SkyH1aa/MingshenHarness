import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { request } from "node:http";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { isAbsolute, join, parse } from "node:path";
import type { ProviderProtocol } from "../../shared/domain";
import type {
  LocalModelPreview,
  LocalModelScanInput,
  LocalModelSourceStatus,
} from "../../shared/local-models";
import type { DetectedLocalProvider } from "./local-model-import-service";
import { isLocalModelPath } from "./local-model-path";
import type { LocalModelSourceOptions } from "./local-model-sources";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_MODELS = 5000;
const TIMEOUT_MS = 5000;

type JsonRecord = Record<string, unknown>;
interface Manifest {
  baseUrl: string;
  apiKey: string;
  models: unknown[];
}

function record(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.trim();
  return key.length > 0 && key.length <= 4096 && /^[\x21-\x7e]+$/.test(key) ? key : null;
}

// Do not let URL parsing normalize abbreviated or non-decimal addresses.
function loopbackGateway(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  const match = /^http:\/\/(\[[0-9a-fA-F:]+\]|[0-9.]+)(?::([0-9]{1,5}))?\/v1\/?$/i.exec(
    value.trim(),
  );
  if (!match) return null;
  const host = match[1] ?? "";
  const bare = host.startsWith("[") ? host.slice(1, -1) : host;
  const allowed =
    (isIP(bare) === 4 && bare.startsWith("127.")) || (isIP(bare) === 6 && bare === "::1");
  const port = match[2] ? Number(match[2]) : 80;
  if (!allowed || port < 1 || port > 65535) return null;
  return `http://${host.toLowerCase()}${port === 80 ? "" : `:${port}`}/v1`;
}

async function readBoundedJson(path: string): Promise<unknown> {
  if (!isLocalModelPath(path) || !isAbsolute(path)) throw new Error("invalid path");
  const root = parse(path).root;
  let current = root;
  const components = path
    .slice(root.length)
    .split(/[\\/]+/)
    .filter(Boolean);
  for (const component of components) {
    current = join(current, component);
    const info = await lstat(current);
    if (info.isSymbolicLink()) throw new Error("symbolic link");
  }
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_BYTES) throw new Error("invalid file");
    const bytes = Buffer.alloc(MAX_BYTES + 1);
    let used = 0;
    while (used < bytes.length) {
      const { bytesRead } = await handle.read(bytes, used, bytes.length - used, null);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used > MAX_BYTES) throw new Error("file too large");
    return JSON.parse(bytes.subarray(0, used).toString("utf8"));
  } finally {
    await handle.close();
  }
}

function parseManifest(value: unknown): Manifest | null {
  if (
    !record(value) ||
    value.schemaVersion !== 1 ||
    value.id !== "mingshen-harness" ||
    !record(value.magpie) ||
    !Array.isArray(value.models) ||
    value.models.length > MAX_MODELS
  )
    return null;
  const baseUrl = loopbackGateway(value.magpie.baseUrl);
  const apiKey = safeKey(value.magpie.apiKey);
  return baseUrl && apiKey ? { baseUrl, apiKey, models: value.models } : null;
}

function positiveInt(value: unknown): number | null {
  return Number.isSafeInteger(value) &&
    typeof value === "number" &&
    value > 0 &&
    value <= 100_000_000
    ? value
    : null;
}

function modelInfo(value: unknown): {
  model: LocalModelPreview;
  protocol: ProviderProtocol;
  uncertain: boolean;
} | null {
  if (!record(value) || typeof value.id !== "string") return null;
  const modelId = value.id.trim();
  if (
    !modelId ||
    modelId.length > 256 ||
    [...modelId].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    return null;
  const rawName = typeof value.name === "string" ? value.name.trim() : "";
  const displayName = rawName && rawName.length <= 256 ? rawName : modelId;
  const context =
    positiveInt(value.context) ??
    positiveInt(value.context_window) ??
    positiveInt(value.context_length);
  const output = positiveInt(value.output) ?? positiveInt(value.max_output_tokens);
  const contextWindow = context ?? 32_768;
  const maxOutputTokens = Math.min(output ?? 4096, contextWindow);
  const endpoints = Array.isArray(value.native_endpoints)
    ? value.native_endpoints.filter((item): item is string => typeof item === "string")
    : [];
  const hasChat = endpoints.some((item) => /chat[/. _-]*completions/i.test(item));
  const hasResponses = endpoints.some((item) => /responses/i.test(item));
  const protocol: ProviderProtocol =
    hasResponses && !hasChat ? "openai_responses" : "openai_chat_completions";
  const efforts = Array.isArray(value.efforts)
    ? value.efforts.filter(
        (item): item is string => typeof item === "string" && item.length > 0 && item.length <= 64,
      )
    : [];
  const tools = value.tool_calls === true;
  const image = value.images === true;
  return {
    model: {
      modelId,
      displayName,
      contextWindow,
      contextWindowDeclared: context !== null,
      maxOutputTokens,
      inputModalities: image ? ["text", "image"] : ["text"],
      outputModalities: ["text"],
      toolCalls: tools,
      parallelToolCalls: tools && value.parallel_tool_calls === true,
      reasoningLevels: [...new Set(efforts)].slice(0, 32),
    },
    protocol,
    uncertain:
      !context ||
      !output ||
      typeof value.images !== "boolean" ||
      typeof value.tool_calls !== "boolean" ||
      (!hasChat && !hasResponses),
  };
}

function candidatesForManifest(manifest: Manifest, origin: string): DetectedLocalProvider[] {
  const groups = new Map<
    ProviderProtocol,
    { models: LocalModelPreview[]; seen: Set<string>; uncertain: boolean }
  >();
  for (const item of manifest.models) {
    const parsed = modelInfo(item);
    if (!parsed) continue;
    const group = groups.get(parsed.protocol) ?? { models: [], seen: new Set(), uncertain: false };
    if (!group.seen.has(parsed.model.modelId)) {
      group.seen.add(parsed.model.modelId);
      group.models.push(parsed.model);
      group.uncertain ||= parsed.uncertain;
    }
    groups.set(parsed.protocol, group);
  }
  return [...groups.entries()].map(([protocol, group]) => ({
    source: "magpie",
    name: protocol === "openai_responses" ? "Magpie (Responses)" : "Magpie",
    baseUrl: manifest.baseUrl,
    apiKey: manifest.apiKey,
    authMode: "bearer",
    protocol,
    origin,
    models: group.models,
    warnings: [
      "重启时自动同步匹配 Magpie 连接清单的已有模型窗口，也可再次导入刷新；保留名称和能力，最大输出仅在超过新窗口时下调。",
      ...(group.uncertain
        ? [
            "部分模型未提供完整能力或接口信息；未知能力未启用，接口兼容性及默认上下文长度需自行验证。",
          ]
        : []),
    ],
  }));
}

async function fetchModels(baseUrl: string, apiKey: string): Promise<unknown[]> {
  return await new Promise((resolve, reject) => {
    const req = request(`${baseUrl}/models`, {
      method: "GET",
      headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
      agent: false,
    });
    const timer = setTimeout(() => req.destroy(new Error("timeout")), TIMEOUT_MS);
    req.on("close", () => clearTimeout(timer));
    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.on("response", (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error("gateway unavailable"));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          res.destroy(new Error("response too large"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("error", reject);
      res.on("aborted", () => reject(new Error("response interrupted")));
      res.on("end", () => {
        try {
          const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (!record(body) || !Array.isArray(body.data) || body.data.length > MAX_MODELS)
            throw new Error("invalid response");
          resolve(body.data);
        } catch {
          reject(new Error("invalid response"));
        }
      });
    });
    req.end();
  });
}

function withAgentContexts(
  models: unknown[],
  manifests: Manifest[],
  baseUrl: string,
  apiKey: string,
): unknown[] {
  const contexts = new Map<string, number>();
  for (const manifest of manifests) {
    if (manifest.baseUrl !== baseUrl || manifest.apiKey !== apiKey) continue;
    for (const value of manifest.models) {
      const parsed = modelInfo(value);
      if (parsed?.model.contextWindowDeclared && !contexts.has(parsed.model.modelId))
        contexts.set(parsed.model.modelId, parsed.model.contextWindow);
    }
  }
  // /models lists the gateway catalog; the matching handshake has agent-specific windows.
  return models.map((value) => {
    if (!record(value) || typeof value.id !== "string") return value;
    const context = contexts.get(value.id.trim());
    return context ? { ...value, context } : value;
  });
}

export async function collectMagpieSource(
  input: LocalModelScanInput,
  options: LocalModelSourceOptions,
): Promise<{ candidates: DetectedLocalProvider[]; sources: LocalModelSourceStatus[] }> {
  const env = options.env ?? process.env;
  const home = options.homeDir ?? env.USERPROFILE ?? env.HOME ?? homedir();
  const paths = [
    join(home, ".mingshen-harness", "magpie.json"),
    ...(input.customFiles ?? [])
      .filter((item) => item.source === "magpie")
      .map((item) => item.path),
  ];
  const manifests: Manifest[] = [];
  let invalidFile = false;
  for (const path of [...new Set(paths)]) {
    try {
      const raw = await readBoundedJson(path);
      const parsed = parseManifest(raw);
      if (parsed) manifests.push(parsed);
      // Magpie can leave an empty nested object when its connection is switched off.
      else if (
        path === paths[0] &&
        record(raw) &&
        (Object.keys(raw).length === 0 ||
          (Object.keys(raw).length === 1 &&
            record(raw.magpie) &&
            Object.keys(raw.magpie).length === 0))
      )
        continue;
      else invalidFile = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") invalidFile = true;
    }
  }
  let candidates: DetectedLocalProvider[] = [];
  const supplied = input.magpieGateway;
  if (supplied) {
    const baseUrl = loopbackGateway(supplied.baseUrl);
    const suppliedKey = supplied.apiKey?.trim();
    if (!baseUrl || (suppliedKey && !safeKey(suppliedKey))) {
      return {
        candidates: [],
        sources: [
          {
            source: "magpie",
            status: "error",
            candidates: 0,
            message: "Magpie 网关地址或密钥无效。",
          },
        ],
      };
    }
    if (suppliedKey) {
      options.managedPolicy?.assertOperational("local-model-import");
      options.managedPolicy?.assertCapability("network.request", { approved: true });
      try {
        const models = withAgentContexts(
          await fetchModels(baseUrl, suppliedKey),
          manifests,
          baseUrl,
          suppliedKey,
        );
        candidates = candidatesForManifest(
          { baseUrl, apiKey: suppliedKey, models },
          "Magpie 本机网关",
        );
      } catch {
        return {
          candidates: [],
          sources: [
            {
              source: "magpie",
              status: "error",
              candidates: 0,
              message: "无法读取本机 Magpie 网关模型列表。",
            },
          ],
        };
      }
    } else {
      candidates = manifests
        .filter((item) => item.baseUrl === baseUrl)
        .flatMap((item) => candidatesForManifest(item, "Magpie 本机连接清单"));
    }
  } else {
    candidates = manifests.flatMap((item) => candidatesForManifest(item, "Magpie 本机连接清单"));
  }
  let remaining = MAX_MODELS;
  let truncated = candidates.length > 200;
  candidates = candidates.slice(0, 200).flatMap((candidate) => {
    const models = candidate.models.slice(0, remaining);
    if (models.length !== candidate.models.length) truncated = true;
    remaining -= models.length;
    return models.length ? [{ ...candidate, models }] : [];
  });
  if (invalidFile || truncated) {
    for (const candidate of candidates) {
      if (invalidFile)
        candidate.warnings.push("部分 Magpie 连接清单无法读取或格式无效，请检查文件。");
      if (truncated) candidate.warnings.push("模型数量超出单次扫描上限，部分模型未显示。");
    }
  }
  const status = invalidFile ? "error" : candidates.length ? "found" : "not_found";
  return {
    candidates,
    sources: [
      {
        source: "magpie",
        status,
        candidates: candidates.length,
        message: candidates.length ? "已读取 Magpie 模型列表。" : "未找到可用的 Magpie 模型列表。",
      },
    ],
  };
}
