import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ChatStreamEvent,
  MessagePart,
  ModelConfig,
  ProviderProtocol,
  ProviderView,
  SessionMessage,
} from "../../shared/domain";
import { recordRuntimeError } from "../diagnostics/runtime-log";
import {
  estimateModelInputTokens,
  estimateTextTokens,
  ModelWireContextLedger,
  modelCredentialCacheId,
  streamModelTurn,
} from "../providers/model-stream";
import type { ProviderService } from "../providers/provider-service";
import { SessionService } from "../sessions/session-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { TokenSaverService } from "../token-saver/token-saver-service";
import { ContextCompactionService, safeCompactionCut } from "./context-compaction-service";
import { HostContextService } from "./host-context";

vi.mock("../diagnostics/runtime-log", () => ({ recordRuntimeError: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function fixture(protocol: ProviderProtocol = "openai_responses") {
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  // These cases isolate compaction/fallback behavior; transport retries have separate coverage.
  repository.setSetting("models.retry", { maxRetries: 0 });
  const provider = repository.insertProvider({
    name: "Fixture",
    baseUrl: "https://fixture.invalid/v1",
    protocol,
    authMode: "bearer",
    customHeaderName: null,
  });
  const addModel = (modelId: string, contextWindow = 20000) => {
    repository.insertModel({
      providerId: provider.id,
      modelId,
      displayName: modelId,
      contextWindow,
      maxOutputTokens: 2048,
      inputModalities: ["text"],
      outputModalities: ["text"],
      toolCalls: true,
      parallelToolCalls: false,
      reasoningLevels: [],
      anthropicNoneBehavior: "disabled",
    });
    return repository
      .getProvider(provider.id)
      ?.models.find((model) => model.modelId === modelId) as ModelConfig;
  };
  const model = addModel("current");
  const sessionService = new SessionService(repository);
  const session = sessionService.create({
    providerId: provider.id,
    modelId: model.id,
    title: "Existing",
    workspacePath: null,
    permissionMode: "request_approval",
    reasoningLevel: null,
  });
  const events: ChatStreamEvent[] = [];
  const apiKey = "fixture-key";
  const apiKeyId = "fixture-id";
  const providers = {
    getActiveApiKey: (
      _providerId: string,
      options?: { onKeyResolved?: (keyId: string) => void },
    ) => {
      options?.onKeyResolved?.(apiKeyId);
      return apiKey;
    },
  } as unknown as ProviderService;
  const service = new ContextCompactionService(
    repository,
    providers,
    `${process.cwd()}/resources/prompts`,
    (event) => events.push(event),
  );
  const append = (role: SessionMessage["role"], text: string) =>
    repository.appendMessage({ sessionId: session.id, role, parts: [{ type: "text", text }] });
  append("user", "Original goal: modify notes.txt, preserve security and report real results.");
  append("assistant", "Actual findings. ".repeat(1100));
  append("user", "Continue CURRENT_USER_INSTRUCTION.");
  const input = {
    session,
    provider: { ...provider, activeKeyId: modelCredentialCacheId(apiKeyId, apiKey) },
    model,
    systemPrompt: "Test system",
    tools: [],
    runId: "run",
    signal: new AbortController().signal,
  };
  return {
    database,
    repository,
    provider,
    model,
    session,
    sessionService,
    events,
    providers,
    apiKey,
    apiKeyId,
    service,
    append,
    input,
    addModel,
  };
}

function response(protocol: ProviderProtocol, text: string): Response {
  const events =
    protocol === "openai_responses"
      ? [
          { type: "response.output_text.delta", delta: text },
          {
            type: "response.completed",
            response: { usage: { input_tokens: 100, output_tokens: 80 } },
          },
        ]
      : protocol === "anthropic_messages"
        ? [
            { type: "message_start", message: { usage: { input_tokens: 100, output_tokens: 0 } } },
            { type: "content_block_delta", delta: { type: "text_delta", text } },
            { type: "message_stop" },
          ]
        : protocol === "gemini_generate_content"
          ? [
              {
                candidates: [
                  { content: { role: "model", parts: [{ text }] }, finishReason: "STOP" },
                ],
              },
            ]
          : [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, "[DONE]"];
  return new Response(
    events
      .map((event) => `data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`)
      .join(""),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

function compactionResponse(
  protocol: ProviderProtocol,
  text: string,
  outputLimited = false,
): Response {
  const outputTokens = outputLimited ? 4096 : 80;
  const events =
    protocol === "openai_responses"
      ? [
          { type: "response.output_text.delta", delta: text },
          {
            type: outputLimited ? "response.incomplete" : "response.completed",
            response: {
              status: outputLimited ? "incomplete" : "completed",
              ...(outputLimited ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
              usage: {
                input_tokens: 120,
                output_tokens: outputTokens,
                output_tokens_details: { reasoning_tokens: outputLimited ? 4000 : 0 },
              },
            },
          },
        ]
      : protocol === "anthropic_messages"
        ? [
            { type: "message_start", message: { usage: { input_tokens: 120, output_tokens: 0 } } },
            { type: "content_block_delta", delta: { type: "text_delta", text } },
            {
              type: "message_delta",
              delta: { stop_reason: outputLimited ? "max_tokens" : "end_turn" },
              usage: { output_tokens: outputTokens },
            },
            { type: "message_stop" },
          ]
        : [
            { choices: [{ delta: { content: text }, finish_reason: null }] },
            {
              choices: [{ delta: {}, finish_reason: outputLimited ? "length" : "stop" }],
              usage: {
                prompt_tokens: 120,
                completion_tokens: outputTokens,
                completion_tokens_details: { reasoning_tokens: outputLimited ? 4000 : 0 },
              },
            },
            "[DONE]",
          ];
  return new Response(
    events
      .map((event) => `data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`)
      .join(""),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

function summaryOutputLimit(body: Record<string, unknown>): number {
  return Number(body.max_output_tokens ?? body.max_tokens);
}

function summaryTokenTarget(body: Record<string, unknown>): number {
  const match = JSON.stringify(body).match(
    /Your final summary for this request must not exceed (\d+) tokens/,
  );
  if (!match) throw new Error("Missing explicit summary token target");
  return Number(match[1]);
}

function summaryUserText(body: Record<string, unknown>): string {
  const entries = (body.input ?? body.messages) as Array<Record<string, unknown>>;
  const user = entries.findLast((entry) => entry.role === "user");
  if (typeof user?.content === "string") return user.content;
  return Array.isArray(user?.content)
    ? user.content.map((part) => String((part as { text?: string }).text ?? "")).join("\n")
    : "";
}

function summaryHistoryFragment(body: Record<string, unknown>): string {
  const match = summaryUserText(body).match(
    /\n\nHistory fragment \d+:\n([\s\S]*?)\n\nPrevious summary:\n/,
  );
  if (!match) throw new Error("Missing complete history fragment");
  return match[1] ?? "";
}

function serializedTextHistory(messages: SessionMessage[]): string {
  return messages
    .map((message) =>
      JSON.stringify({
        id: message.id,
        role: message.role,
        seq: message.seq,
        parts: message.parts,
      }),
    )
    .join("\n\n");
}

describe("context compaction", () => {
  it("invalidates cached request configuration when the resolved credential changes", () => {
    const f = fixture();
    try {
      const configuration = (
        f.service as unknown as {
          requestConfiguration: (
            session: typeof f.session,
            provider: typeof f.provider,
            model: typeof f.model,
            credentialCacheId: string,
          ) => string;
        }
      ).requestConfiguration.bind(f.service);

      const first = configuration(f.session, f.provider, f.model, "key-a:sha256:first");
      expect(configuration(f.session, f.provider, f.model, "key-a:sha256:first")).toBe(first);
      expect(configuration(f.session, f.provider, f.model, "key-a:sha256:rotated")).not.toBe(first);
    } finally {
      f.database.close();
    }
  });

  it("changes checkpoint identity when the retained message anchor or summary changes", () => {
    const f = fixture();
    try {
      const identity = (
        f.service as unknown as { checkpointIdentity(sessionId: string): string | null }
      ).checkpointIdentity.bind(f.service);
      const key = `context.checkpoint.${f.session.id}`;
      const checkpoint = {
        id: "checkpoint-one",
        throughSeq: 2,
        throughId: "message-two",
        summary: "Preserve this summary.",
        createdAt: "2026-12-08T00:00:00.000Z",
        segments: [
          {
            id: "segment-one",
            summary: "Preserve this summary.",
            createdAt: "2026-12-08T00:00:00.000Z",
          },
        ],
      };
      f.repository.setSetting(key, checkpoint);
      const original = identity(f.session.id);
      expect(original).toMatch(/^checkpoint:/);

      f.repository.setSetting(key, { ...checkpoint, throughId: "replacement-message-two" });
      const changedAnchor = identity(f.session.id);
      expect(changedAnchor).not.toBe(original);

      f.repository.setSetting(key, { ...checkpoint, summary: "A replacement summary." });
      expect(identity(f.session.id)).not.toBe(original);
    } finally {
      f.database.close();
    }
  });

  it("rejects image-output compactors at configuration and falls back when a saved model changes", async () => {
    const f = fixture();
    const image = f.addModel("configured-summary");
    const backup = f.addModel("text-backup");
    const primary = { providerId: f.provider.id, modelId: image.id };
    const fallback = { providerId: f.provider.id, modelId: backup.id };
    const fetcher = vi.fn(async (_url: string, _options: RequestInit) =>
      response("openai_responses", "Summary with constraints."),
    );
    vi.stubGlobal("fetch", fetcher);
    try {
      f.service.setGlobalModel(primary);
      f.service.setFallbackModel(fallback);
      f.repository.updateModel(image.id, { ...image, outputModalities: ["image"] });
      expect(() => f.service.setGlobalModel(primary)).toThrow("压缩模型不存在");
      expect(() =>
        f.sessionService.update({
          sessionId: f.session.id,
          compactionModel: { mode: "custom", ...primary },
        }),
      ).toThrow("压缩模型不存在");

      f.service.recordResponse(f.input, { inputTokens: 17000, outputTokens: 0 });
      await f.service.prepare(f.input);
      expect(fetcher).toHaveBeenCalledTimes(1);
      const body = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
      expect(body.model).toBe("text-backup");
    } finally {
      f.database.close();
    }
  });
  it("compacts with native Gemini using native contents and preserves source history", async () => {
    const f = fixture("gemini_generate_content");
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, options: RequestInit) => {
        expect(url).toContain("/models/current:streamGenerateContent?alt=sse");
        const body = JSON.parse(String(options.body));
        bodies.push(body);
        expect(body.systemInstruction.parts[0].text).toContain("压缩");
        expect(body.toolConfig?.functionCallingConfig.mode).not.toBe("AUTO");
        expect(body.messages).toBeUndefined();
        return response(
          "gemini_generate_content",
          "Preserve the original goal, constraints and verified findings.",
        );
      }),
    );
    try {
      const original = f.repository.getMessages(f.session.id);
      await f.service.prepare({ ...f.input, manual: true });
      expect(bodies.length).toBeGreaterThan(0);
      expect(bodies[0]?.contents).toBeInstanceOf(Array);
      expect(f.repository.getMessages(f.session.id)).toEqual(original);
      expect(f.repository.getSetting(`context.checkpoint.${f.session.id}`)).toBeTruthy();
    } finally {
      f.database.close();
    }
  });

  it("omits native provider continuation from independent text summaries and preserves source history", async () => {
    const f = fixture();
    const canary = "NATIVE_CONTINUATION_ONLY_CANARY";
    f.repository.appendMessage({
      sessionId: f.session.id,
      role: "assistant",
      parts: [
        { type: "text", text: "A verified finding to summarize." },
        {
          type: "provider_state",
          state: {
            family: "deepseek",
            protocol: "openai_chat_completions",
            providerId: f.provider.id,
            modelId: f.model.modelId,
            endpointKey: "fixture",
            payload: {
              role: "assistant",
              content: "A verified finding to summarize.",
              reasoning_content: canary,
            },
          },
        },
      ],
    });
    f.append("user", "Continue using the verified finding.");
    const original = f.repository.getMessages(f.session.id);
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, options: RequestInit) => {
        bodies.push(JSON.parse(String(options.body)) as Record<string, unknown>);
        return response("openai_responses", "Preserve the original goal and verified findings.");
      }),
    );
    try {
      await f.service.prepare({ ...f.input, manual: true });
      expect(bodies.length).toBeGreaterThan(0);
      expect(JSON.stringify(bodies)).toContain("A verified finding to summarize.");
      expect(JSON.stringify(bodies)).not.toContain(canary);
      expect(JSON.stringify(bodies)).not.toContain("provider_state");
      expect(f.repository.getMessages(f.session.id)).toEqual(original);
    } finally {
      f.database.close();
    }
  });

  it.each(["openai_responses", "openai_chat_completions", "anthropic_messages"] as const)(
    "derives the output cap from 15%% of the current main context and respects lower model limits: %s",
    async (protocol) => {
      const f = fixture(protocol);
      const large = { ...f.model, contextWindow: 200000 };
      f.repository.updateModel(large.id, large);
      const configured = f.addModel("large-summary", 200000);
      f.repository.updateModel(configured.id, { ...configured, maxOutputTokens: 32000 });
      f.service.setGlobalModel({ providerId: f.provider.id, modelId: configured.id });
      const bodies: Record<string, unknown>[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url, options: RequestInit) => {
          bodies.push(JSON.parse(String(options.body)));
          return compactionResponse(protocol, "Verified concise facts and original constraints.");
        }),
      );
      try {
        const original = f.repository.getMessages(f.session.id);
        await f.service.prepare({ ...f.input, model: large, manual: true });
        expect(summaryOutputLimit(bodies[0] ?? {})).toBe(30000);
        expect(JSON.stringify(bodies[0])).toContain("40000 tokens (20% of the main model");
        expect(JSON.stringify(bodies[0])).toContain("30000 tokens (15%");
        expect(JSON.stringify(bodies[0])).toContain("200000-token context window");
        expect(summaryTokenTarget(bodies[0] ?? {})).toBeLessThanOrEqual(30000);
        expect(f.repository.getMessages(f.session.id)).toEqual(original);

        const narrower = f.addModel("narrower-main", 100000);
        f.sessionService.update({ sessionId: f.session.id, modelId: narrower.id });
        const session = f.repository.getSession(f.session.id);
        if (!session) throw new Error("Missing changed session");
        f.append("assistant", "New verified source evidence. ".repeat(900));
        f.append("user", "Continue using the narrower main model.");
        await f.service.prepare({
          ...f.input,
          session,
          model: narrower,
          manual: true,
          runId: "narrower-main",
        });
        expect(summaryOutputLimit(bodies.at(-1) ?? {})).toBe(15000);
        expect(JSON.stringify(bodies.at(-1))).toContain("20000 tokens (20% of the main model");
        expect(JSON.stringify(bodies.at(-1))).toContain("15000 tokens (15%");
        expect(JSON.stringify(bodies.at(-1))).toContain("100000-token context window");

        f.repository.updateModel(configured.id, { ...configured, maxOutputTokens: 4096 });
        f.append("assistant", "Further independently verified evidence. ".repeat(900));
        f.append("user", "Continue respecting the configured summary model output limit.");
        const latestHistory = f.repository.getMessages(f.session.id);
        await f.service.prepare({
          ...f.input,
          session,
          model: narrower,
          manual: true,
          runId: "configured-output-limit",
        });
        expect(summaryOutputLimit(bodies.at(-1) ?? {})).toBe(4096);
        expect(summaryTokenTarget(bodies.at(-1) ?? {})).toBeLessThanOrEqual(4096);
        expect(f.repository.getMessages(f.session.id)).toEqual(latestHistory);
      } finally {
        f.database.close();
      }
    },
  );

  it.each(["openai_responses", "openai_chat_completions", "anthropic_messages"] as const)(
    "recovers from exhausted output with shorter prompts and complete original fragments: %s",
    async (protocol) => {
      const f = fixture(protocol);
      f.repository.setSetting("plugins.tokenSaver", { enabled: false });
      f.repository.setSetting("models.retry", { maxRetries: 5 });
      const bodies: Record<string, unknown>[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url, options: RequestInit) => {
          bodies.push(JSON.parse(String(options.body)));
          return compactionResponse(
            protocol,
            bodies.length === 1 ? "DISCARDED_OUTPUT_LIMIT_PARTIAL" : "Verified complete summary.",
            bodies.length === 1,
          );
        }),
      );
      try {
        const original = f.repository.getMessages(f.session.id);
        const expectedPrefix = serializedTextHistory(original.slice(0, 2));
        const compacted = await f.service.prepare({ ...f.input, manual: true });
        expect(bodies.length).toBeGreaterThan(2);
        expect(JSON.stringify(bodies[1])).toContain("Write a shorter summary");
        expect(summaryTokenTarget(bodies[1] ?? {})).toBeLessThan(
          summaryTokenTarget(bodies[0] ?? {}),
        );
        expect(bodies.slice(1).map(summaryHistoryFragment).join("")).toBe(expectedPrefix);
        expect(JSON.stringify(bodies.slice(1))).not.toContain("DISCARDED_OUTPUT_LIMIT_PARTIAL");
        expect(JSON.stringify(compacted)).not.toContain("DISCARDED_OUTPUT_LIMIT_PARTIAL");
        expect(JSON.stringify(compacted)).toContain("CURRENT_USER_INSTRUCTION");
        expect(f.repository.getMessages(f.session.id)).toEqual(original);
        expect(f.service.state(f.session.id)?.state).toBe("ready");
        expect(f.repository.getSetting(`tokenSaver.usage.${f.session.id}`)).toMatchObject({
          compaction: {
            requests: bodies.length,
            failedRequests: 1,
            inputTokens: 120 * bodies.length,
            outputTokens: 4096 + 80 * (bodies.length - 1),
          },
        });
      } finally {
        f.database.close();
      }
    },
  );

  it("keeps the original offset and completed summary when a later fragment exhausts output", async () => {
    const f = fixture();
    f.repository.setSetting("plugins.tokenSaver", { enabled: false });
    const small = f.addModel("small-summary", 5000);
    f.service.setGlobalModel({ providerId: f.provider.id, modelId: small.id });
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, options: RequestInit) => {
        bodies.push(JSON.parse(String(options.body)));
        return compactionResponse(
          "openai_responses",
          bodies.length === 1
            ? "ACCUMULATED_FIRST_FRAGMENT"
            : bodies.length === 2
              ? "DISCARDED_SECOND_FRAGMENT"
              : "Complete verified continuation summary.",
          bodies.length === 2,
        );
      }),
    );
    try {
      const original = f.repository.getMessages(f.session.id);
      const compacted = await f.service.prepare({ ...f.input, manual: true });
      expect(bodies.length).toBeGreaterThan(3);
      const failedFragment = summaryHistoryFragment(bodies[1] ?? {});
      const retriedFragment = summaryHistoryFragment(bodies[2] ?? {});
      expect(failedFragment.startsWith(retriedFragment)).toBe(true);
      expect(retriedFragment.length).toBeLessThan(failedFragment.length);
      expect(summaryUserText(bodies[2] ?? {})).toContain(
        "Previous summary:\nACCUMULATED_FIRST_FRAGMENT",
      );
      expect(JSON.stringify(bodies.slice(2))).not.toContain("DISCARDED_SECOND_FRAGMENT");
      expect(
        bodies
          .filter((_body, index) => index !== 1)
          .map(summaryHistoryFragment)
          .join(""),
      ).toBe(serializedTextHistory(original.slice(0, 2)));
      expect(JSON.stringify(compacted)).not.toContain("DISCARDED_SECOND_FRAGMENT");
      expect(f.repository.getMessages(f.session.id)).toEqual(original);
    } finally {
      f.database.close();
    }
  });

  it("recovers an exhausted cached prefix with shorter segmented requests and no partial summary", async () => {
    const f = fixture();
    f.repository.setSetting("plugins.tokenSaver", { enabled: false });
    const tools = [{ name: "read_file", description: "Read", parameters: { type: "object" } }];
    const source = f.service.messages(f.session.id);
    f.service.rememberRequest(
      f.session,
      { ...f.input, messages: source, reasoningLevel: null, tools },
      source,
    );
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, options: RequestInit) => {
        bodies.push(JSON.parse(String(options.body)));
        return compactionResponse(
          "openai_responses",
          bodies.length === 1 ? "DISCARDED_CACHED_PARTIAL" : "Verified segmented summary.",
          bodies.length === 1,
        );
      }),
    );
    try {
      const original = f.repository.getMessages(f.session.id);
      const compacted = await f.service.prepare({ ...f.input, tools, manual: true });
      expect(bodies[0]?.tool_choice).toBe("none");
      expect(JSON.stringify(bodies[0])).toContain("chronological logical-message index");
      expect(bodies[1]?.tools).toBeUndefined();
      expect(JSON.stringify(bodies[1])).toContain("Write a shorter summary");
      expect(summaryTokenTarget(bodies[1] ?? {})).toBeLessThan(summaryTokenTarget(bodies[0] ?? {}));
      expect(bodies.slice(1).map(summaryHistoryFragment).join("")).toBe(
        serializedTextHistory(original.slice(0, 2)),
      );
      expect(JSON.stringify(bodies.slice(1))).not.toContain("DISCARDED_CACHED_PARTIAL");
      expect(JSON.stringify(compacted)).not.toContain("DISCARDED_CACHED_PARTIAL");
      expect(f.repository.getMessages(f.session.id)).toEqual(original);
    } finally {
      f.database.close();
    }
  });

  it("bounds exhausted-output recovery to four shorter retries without changing source data", async () => {
    const f = fixture();
    f.repository.setSetting("models.retry", { maxRetries: 5 });
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, options: RequestInit) => {
        bodies.push(JSON.parse(String(options.body)));
        return compactionResponse("openai_responses", "DISCARDED_REPEATED_PARTIAL", true);
      }),
    );
    try {
      const original = f.repository.getMessages(f.session.id);
      await expect(f.service.prepare({ ...f.input, manual: true })).rejects.toThrow(
        "多次耗尽输出预算",
      );
      expect(bodies).toHaveLength(5);
      const targets = bodies.map(summaryTokenTarget);
      expect(targets.slice(1).every((target, index) => target < (targets[index] ?? 0))).toBe(true);
      expect(
        bodies.slice(1).every((body) => JSON.stringify(body).includes("Write a shorter")),
      ).toBe(true);
      expect(f.repository.getSetting(`context.checkpoint.${f.session.id}`)).toBeNull();
      expect(f.repository.getMessages(f.session.id)).toEqual(original);
      expect(f.service.state(f.session.id)?.state).toBe("failed");
      expect(f.repository.getSetting(`tokenSaver.usage.${f.session.id}`)).toMatchObject({
        compaction: { requests: 5, failedRequests: 5, outputTokens: 4096 * 5 },
      });
    } finally {
      f.database.close();
    }
  });

  it("restarts the backup from complete source history after primary output-limit recovery is exhausted", async () => {
    const f = fixture();
    f.repository.setSetting("plugins.tokenSaver", { enabled: false });
    const backup = f.addModel("backup-after-output-limit");
    f.service.setFallbackModel({ providerId: f.provider.id, modelId: backup.id });
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, options: RequestInit) => {
        const body = JSON.parse(String(options.body));
        bodies.push(body);
        const primary = body.model === "current";
        return compactionResponse(
          "openai_responses",
          primary ? "DISCARDED_PRIMARY_OUTPUT_LIMIT" : "Verified complete fallback summary.",
          primary,
        );
      }),
    );
    try {
      const original = f.repository.getMessages(f.session.id);
      const compacted = await f.service.prepare({ ...f.input, manual: true });
      expect(bodies.slice(0, 5).every((body) => body.model === "current")).toBe(true);
      const fallbackRequests = bodies.filter((body) => body.model === "backup-after-output-limit");
      expect(fallbackRequests).toHaveLength(1);
      expect(JSON.stringify(fallbackRequests[0])).toContain("4000 tokens (20% of the main model");
      expect(fallbackRequests.map(summaryHistoryFragment).join("")).toBe(
        serializedTextHistory(original.slice(0, 2)),
      );
      expect(JSON.stringify(fallbackRequests)).not.toContain("DISCARDED_PRIMARY_OUTPUT_LIMIT");
      expect(JSON.stringify(compacted)).toContain("Verified complete fallback summary.");
      expect(JSON.stringify(compacted)).not.toContain("DISCARDED_PRIMARY_OUTPUT_LIMIT");
      expect(f.repository.getMessages(f.session.id)).toEqual(original);
      expect(f.repository.getSetting(`tokenSaver.usage.${f.session.id}`)).toMatchObject({
        compaction: { requests: 6, failedRequests: 5, outputTokens: 4096 * 5 + 80 },
      });
      expect(
        f.events.some(
          (event) =>
            event.type === "activity" &&
            event.activity.status === "completed" &&
            event.activity.detail.includes("多次耗尽输出预算"),
        ),
      ).toBe(true);
    } finally {
      f.database.close();
    }
  });

  it("cancels shorter-output recovery without replacing a saved checkpoint or starting fallback", async () => {
    const f = fixture();
    const backup = f.addModel("backup-summary");
    f.service.setFallbackModel({ providerId: f.provider.id, modelId: backup.id });
    const fetcher = vi.fn(async (_url: string, _options: RequestInit) =>
      compactionResponse("openai_responses", "Previously committed user constraints."),
    );
    vi.stubGlobal("fetch", fetcher);
    try {
      await f.service.prepare({ ...f.input, manual: true });
      const checkpoint = f.repository.getSetting(`context.checkpoint.${f.session.id}`);
      f.append("assistant", "New source evidence. ".repeat(1000));
      f.append("user", "Continue with all original constraints.");
      const original = f.repository.getMessages(f.session.id);
      const controller = new AbortController();
      let requests = 0;
      fetcher.mockImplementation(async (_url, options) => {
        expect(JSON.parse(String(options.body)).model).toBe("current");
        if (++requests === 1)
          return compactionResponse("openai_responses", "DISCARDED_BEFORE_CANCEL", true);
        controller.abort(new Error("Cancelled shorter-summary recovery"));
        throw controller.signal.reason;
      });
      await expect(
        f.service.prepare({
          ...f.input,
          manual: true,
          signal: controller.signal,
          runId: "cancel-shorter-recovery",
        }),
      ).rejects.toThrow("Cancelled shorter-summary recovery");
      expect(requests).toBe(2);
      expect(f.repository.getSetting(`context.checkpoint.${f.session.id}`)).toEqual(checkpoint);
      expect(f.repository.getMessages(f.session.id)).toEqual(original);
    } finally {
      f.database.close();
    }
  });

  it.each([false, true])(
    "reserves actual input headroom for a small compactor with maximum configured output, old checkpoint: %s",
    async (oldCheckpoint) => {
      const f = fixture();
      const main = { ...f.model, contextWindow: 200000 };
      f.repository.updateModel(main.id, main);
      const small = f.addModel("small-high-output", 5000);
      f.repository.updateModel(small.id, { ...small, maxOutputTokens: 5000 });
      f.service.setGlobalModel({ providerId: f.provider.id, modelId: small.id });
      const olderSummary = `OLD_CONSTRAINT_START\n${"Prior verified result and immutable constraint. ".repeat(1500)}\nOLD_CONSTRAINT_END`;
      if (oldCheckpoint) {
        const through = f.repository.getMessages(f.session.id)[1];
        if (!through) throw new Error("Missing checkpoint anchor");
        f.repository.setSetting(`context.checkpoint.${f.session.id}`, {
          id: "large-old-checkpoint",
          summary: olderSummary,
          createdAt: new Date().toISOString(),
          throughSeq: through.seq,
          throughId: through.id,
        });
        f.append("assistant", "NEW_VERIFIED_EVIDENCE. ".repeat(900));
        f.append("user", "CURRENT_SMALL_COMPACTOR_INSTRUCTION");
      }
      const bodies: Record<string, unknown>[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url, options: RequestInit) => {
          bodies.push(JSON.parse(String(options.body)));
          return compactionResponse(
            "openai_responses",
            "Preserve prior user constraints and new verified evidence.",
          );
        }),
      );
      try {
        const original = f.repository.getMessages(f.session.id);
        const compacted = await f.service.prepare({ ...f.input, model: main, manual: true });
        expect(bodies.length).toBeGreaterThan(1);
        for (const body of bodies) {
          const used = estimateModelInputTokens({
            provider: f.provider,
            model: small,
            systemPrompt: String(body.instructions),
            tools: [],
            messages: [
              {
                id: "budget-probe",
                sessionId: f.session.id,
                seq: 1,
                role: "user",
                createdAt: new Date().toISOString(),
                parts: [{ type: "text", text: summaryUserText(body) }],
              },
            ],
          });
          expect(used + summaryOutputLimit(body) + 256).toBeLessThanOrEqual(5000);
          expect(summaryTokenTarget(body)).toBeLessThanOrEqual(summaryOutputLimit(body));
        }
        if (oldCheckpoint) {
          const fragments = bodies.map(summaryHistoryFragment).join("");
          expect(fragments).toContain(olderSummary);
          expect(fragments).toContain("NEW_VERIFIED_EVIDENCE");
          expect(JSON.stringify(compacted)).toContain("CURRENT_SMALL_COMPACTOR_INSTRUCTION");
        }
        expect(f.repository.getMessages(f.session.id)).toEqual(original);
        expect(f.service.state(f.session.id)?.state).toBe("ready");
      } finally {
        f.database.close();
      }
    },
  );

  it.each(["openai_responses", "openai_chat_completions", "anthropic_messages"] as const)(
    "keeps immutable summary prefixes with a separate cheap model across compactions and restart: %s",
    async (protocol) => {
      const f = fixture(protocol);
      const cheap = f.addModel("cheap-summary");
      const mainModel = { ...f.model, contextWindow: 100000 };
      f.repository.updateModel(mainModel.id, mainModel);
      f.repository.updateModel(cheap.id, { ...cheap, maxOutputTokens: 256 });
      f.sessionService.update({
        sessionId: f.session.id,
        compactionModel: { mode: "custom", providerId: f.provider.id, modelId: cheap.id },
      });
      const bodies: Record<string, unknown>[] = [];
      let summaries = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url, options) => {
          const body = JSON.parse(String(options.body));
          bodies.push(body);
          return response(
            protocol,
            body.model === "cheap-summary"
              ? `Segment ${++summaries}: verified result and updated task state; preserve notes.txt and all user constraints.`
              : "Main task continues.",
          );
        }),
      );
      const input = {
        ...f.input,
        model: mainModel,
        tools: [{ name: "read_file", description: "Read", parameters: { type: "object" } }],
      };
      const sendMain = async () => {
        for await (const _event of streamModelTurn({
          ...input,
          apiKey: "fixture-key",
          messages: f.service.messages(f.session.id),
          reasoningLevel: null,
        })) {
          /* Drain actual wire. */
        }
      };
      try {
        await sendMain();
        const first = bodies.at(-1);
        await f.service.prepare({ ...input, manual: true, runId: "compact-1" });
        const prefix = f.service.messages(f.session.id)[0];
        expect(prefix?.seq).toBe(0);
        await sendMain();
        const afterFirst = bodies.at(-1);
        f.append("assistant", "New verified work. ".repeat(800));
        f.append("user", "Continue with the changed result.");
        await f.service.prepare({ ...input, manual: true, runId: "compact-2" });
        expect(f.service.messages(f.session.id)[0]).toEqual(prefix);
        expect(JSON.stringify(f.service.messages(f.session.id))).toContain("Segment 2");
        await sendMain();
        const last = bodies.at(-1);
        if (!first || !last) throw new Error("Missing main requests");
        const wireSummary = (body: Record<string, unknown>) => {
          const entries = (body.input ?? body.messages) as Record<string, unknown>[];
          const content = entries.find((entry) => entry.role === "user")?.content;
          return Array.isArray(content) ? content[0] : content;
        };
        if (!afterFirst) throw new Error("Missing first compacted wire request");
        expect(wireSummary(last)).toEqual(wireSummary(afterFirst));
        expect(last?.tools).toEqual(first?.tools);
        if (protocol === "openai_responses") expect(last?.instructions).toBe(first?.instructions);
        else if (protocol === "anthropic_messages") expect(last?.system).toEqual(first?.system);
        else expect((last.messages as unknown[])[0]).toEqual((first.messages as unknown[])[0]);
        const compactions = bodies.filter((body) => body.model === "cheap-summary");
        expect(compactions).toHaveLength(2);
        expect(
          compactions.every((body) => !Array.isArray(body.tools) || body.tools.length === 0),
        ).toBe(true);
        expect(JSON.stringify(compactions[1])).toContain("Older immutable summaries");
        expect(JSON.stringify(compactions[1])).toContain("Segment 1");
        const restored = new ContextCompactionService(
          f.repository,
          f.providers,
          `${process.cwd()}/resources/prompts`,
          () => {},
        );
        expect(restored.messages(f.session.id)).toEqual(f.service.messages(f.session.id));
        const originalCount = f.repository.getMessages(f.session.id).length;
        for (let n = 3; n <= 9; n++) {
          f.append("assistant", "More verified evidence. ".repeat(800));
          f.append("user", `Continue ${n}.`);
          await f.service.prepare({ ...input, manual: true, runId: `compact-${n}` });
        }
        const checkpoint = f.repository.getSetting(`context.checkpoint.${f.session.id}`) as {
          segments: unknown[];
        };
        expect(checkpoint.segments).toHaveLength(1); // Ninth summary rebases the bounded ledger.
        expect(f.repository.getMessages(f.session.id)).toHaveLength(originalCount + 14);
        const fork = f.repository.forkSession(f.session.id);
        expect(JSON.stringify(restored.messages(fork.id))).toContain("Segment 9");
      } catch (cause) {
        throw new Error(`Independent summary attempt ${summaries} failed`, { cause });
      } finally {
        f.database.close();
      }
    },
  );

  it("rebudgets a saved summary after switching to a smaller main window without consuming the current prompt", async () => {
    const f = fixture();
    const older = f.repository.getMessages(f.session.id);
    const anchor = older[1];
    if (!anchor) throw new Error("Missing source anchor");
    const previous = {
      id: "larger-window-summary",
      createdAt: anchor.createdAt,
      throughId: anchor.id,
      throughSeq: anchor.seq,
      summary: "旧约束必须继续保留。".repeat(115),
    };
    const input = { ...f.input, model: { ...f.model, contextWindow: 5000 } };
    const key = `context.checkpoint.${f.session.id}`;
    f.repository.setSetting(key, previous);
    const shorter = "保留原约束，继续当前任务。";
    const bodies: string[] = [];
    let reject = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, options: RequestInit) => {
        bodies.push(String(options.body));
        return response("openai_responses", reject ? "" : shorter);
      }),
    );
    try {
      expect(estimateTextTokens(previous.summary)).toBeGreaterThan(1000);
      await expect(f.service.prepare(input)).rejects.toThrow();
      expect(f.repository.getSetting(key)).toEqual(previous);
      reject = false;
      const context = await f.service.prepare({ ...input, runId: "retry-smaller-window" });
      expect(bodies).toHaveLength(2);
      expect(bodies[1]).toContain("旧约束");
      expect(bodies[1]).toContain("1000 tokens (20%");
      expect(bodies[1]).not.toContain("CURRENT_USER_INSTRUCTION");
      expect(context.at(-1)).toEqual(older[2]);
      expect(f.repository.getSetting(key)).toMatchObject({
        throughId: anchor.id,
        throughSeq: anchor.seq,
        summary: shorter,
      });
      expect(f.service.state(f.session.id)?.summaryTokens).toBe(estimateTextTokens(shorter));
      expect(f.repository.getMessages(f.session.id)).toEqual(older);
    } finally {
      f.database.close();
    }
  });

  it("rebases a custom-model summary before its reserved output exceeds the segment budget", async () => {
    const f = fixture();
    const cheap = f.addModel("cheap-summary");
    f.service.setGlobalModel({ providerId: f.provider.id, modelId: cheap.id });
    let attempts = 0;
    const bodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, options) => {
        bodies.push(JSON.parse(String(options.body)));
        return response(
          "openai_responses",
          ++attempts === 1 ? "Verified earlier constraint. ".repeat(180) : "Merged new baseline.",
        );
      }),
    );
    try {
      await f.service.prepare({ ...f.input, manual: true });
      const old = f.service.messages(f.session.id)[0];
      f.append("assistant", "More work. ".repeat(1800));
      f.append("user", "Continue new work.");
      await f.service.prepare({ ...f.input, manual: true, runId: "second" });
      const checkpoint = f.repository.getSetting(`context.checkpoint.${f.session.id}`) as {
        segments: unknown[];
      };
      expect(checkpoint.segments).toHaveLength(1);
      expect(f.service.messages(f.session.id)[0]?.id).not.toBe(old?.id);
      expect(JSON.stringify(bodies[1])).toContain("Verified earlier constraint.");
      expect(JSON.stringify(bodies[1])).not.toContain("Older immutable summaries");
    } finally {
      f.database.close();
    }
  });

  it("rejects a gateway exceeding the append budget and preserves the complete checkpoint", async () => {
    const f = fixture();
    const cheap = f.addModel("cheap-summary");
    f.repository.updateModel(cheap.id, { ...cheap, maxOutputTokens: 256 });
    f.service.setGlobalModel({ providerId: f.provider.id, modelId: cheap.id });
    const fetcher = vi.fn(async () => response("openai_responses", "Verified original summary."));
    vi.stubGlobal("fetch", fetcher);
    const input = { ...f.input, model: { ...f.model, contextWindow: 100000 }, manual: true };
    try {
      fetcher.mockResolvedValueOnce(response("openai_responses", "超".repeat(12000)));
      await expect(f.service.prepare({ ...input, runId: "oversize-baseline" })).rejects.toThrow(
        "分段预算",
      );
      expect(f.repository.getSetting(`context.checkpoint.${f.session.id}`)).toBeNull();
      await f.service.prepare(input);
      const checkpoint = f.repository.getSetting(`context.checkpoint.${f.session.id}`);
      f.append("assistant", "More work. ".repeat(1800));
      f.append("user", "Continue.");
      fetcher.mockImplementation(async () => response("openai_responses", "超".repeat(12000)));
      await expect(f.service.prepare({ ...input, runId: "oversize" })).rejects.toThrow("分段预算");
      expect(f.repository.getSetting(`context.checkpoint.${f.session.id}`)).toEqual(checkpoint);
      expect(f.repository.getMessages(f.session.id)).toHaveLength(5);
    } finally {
      f.database.close();
    }
  });

  it("includes committed and speculative wire context in compaction budgets without committing previews", () => {
    const f = fixture();
    try {
      const messages = f.repository.getMessages(f.session.id);
      const ledger = new ModelWireContextLedger(f.session.id);
      ledger.stage(messages, { userSuffix: "COMMITTED_WIRE_CONTEXT ".repeat(400) }).commit();
      const requestContext = { userSuffix: "SPECULATIVE_WIRE_CONTEXT ".repeat(200) };
      type EstimateInput = typeof f.input & {
        requestContext: typeof requestContext;
        wireContextLedger?: ModelWireContextLedger;
      };
      const input: EstimateInput = { ...f.input, requestContext, wireContextLedger: ledger };
      const estimate = (
        f.service as unknown as {
          estimate(input: EstimateInput, messages: SessionMessage[]): number;
        }
      ).estimate.bind(f.service);

      const withoutLedger = estimate({ ...f.input, requestContext }, messages);
      const first = estimate(input, messages);
      const second = estimate(input, messages);
      expect(first).toBeGreaterThan(withoutLedger);
      expect(second).toBe(first);

      const preview = JSON.stringify(ledger.stage(messages, requestContext).messages);
      expect(preview).toContain("COMMITTED_WIRE_CONTEXT");
      expect(preview).toContain("SPECULATIVE_WIRE_CONTEXT");
    } finally {
      f.database.close();
    }
  });

  it("changes checkpoint identity when summary content changes without changing its count", () => {
    const f = fixture();
    try {
      const key = `context.checkpoint.${f.session.id}`;
      const anchor = f.repository.getMessages(f.session.id)[1];
      if (!anchor) throw new Error("Missing checkpoint anchor");
      const checkpoint = {
        id: "checkpoint-content-identity",
        throughSeq: anchor.seq,
        throughId: anchor.id,
        summary: "Original segment",
        createdAt: "2026-12-08T00:00:00.000Z",
        omittedEarlierHistory: false,
        segments: [
          {
            id: "segment-content-identity",
            summary: "Original segment",
            createdAt: "2026-12-08T00:00:00.000Z",
          },
        ],
      };
      f.repository.setSetting(key, checkpoint);

      const original = f.service.checkpointIdentity(f.session.id);
      expect(original).toMatch(/^checkpoint:[a-f0-9]{64}$/);
      expect(f.service.checkpointIdentity(f.session.id)).toBe(original);

      f.repository.setSetting(key, {
        ...checkpoint,
        summary: "Changed segment",
        segments: [{ ...checkpoint.segments[0], summary: "Changed segment" }],
      });
      expect(f.service.checkpointIdentity(f.session.id)).not.toBe(original);
    } finally {
      f.database.close();
    }
  });

  it("appends with a backup compactor and preserves all segments when the next compaction is stopped", async () => {
    const f = fixture();
    const cheap = f.addModel("cheap-summary");
    const backup = f.addModel("backup-summary");
    for (const model of [cheap, backup])
      f.repository.updateModel(model.id, { ...model, maxOutputTokens: 256 });
    f.service.setGlobalModel({ providerId: f.provider.id, modelId: cheap.id });
    f.service.setFallbackModel({ providerId: f.provider.id, modelId: backup.id });
    let initial = true;
    const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
      const body = JSON.parse(String(options.body));
      return initial || body.model === "backup-summary"
        ? response("openai_responses", initial ? "Original constraint." : "Backup verified result.")
        : new Response("primary unavailable", { status: 503 });
    });
    vi.stubGlobal("fetch", fetcher);
    const input = { ...f.input, model: { ...f.model, contextWindow: 100000 }, manual: true };
    try {
      await f.service.prepare(input);
      const old = f.service.messages(f.session.id)[0];
      initial = false;
      f.append("assistant", "New work. ".repeat(1800));
      f.append("user", "Continue.");
      await f.service.prepare({ ...input, runId: "fallback" });
      expect(f.service.messages(f.session.id)[0]).toEqual(old);
      expect(JSON.stringify(f.service.messages(f.session.id))).toContain("Backup verified result.");
      const checkpoint = f.repository.getSetting(`context.checkpoint.${f.session.id}`);
      f.append("assistant", "Further work. ".repeat(1800));
      f.append("user", "Continue again.");
      const controller = new AbortController();
      fetcher.mockImplementation(async () => {
        controller.abort();
        throw new Error("Stopped");
      });
      await expect(
        f.service.prepare({ ...input, signal: controller.signal, runId: "stop" }),
      ).rejects.toThrow();
      expect(f.repository.getSetting(`context.checkpoint.${f.session.id}`)).toEqual(checkpoint);
    } finally {
      f.database.close();
    }
  });

  it("rebases instead of freezing a summary containing a newly configured credential", async () => {
    const f = fixture();
    const cheap = f.addModel("cheap-summary");
    f.repository.updateModel(cheap.id, { ...cheap, maxOutputTokens: 256 });
    f.service.setGlobalModel({ providerId: f.provider.id, modelId: cheap.id });
    const credential = "newly-configured-credential-canary";
    const fetcher = vi.fn(async (_url: string, _options: RequestInit) =>
      response("openai_responses", `Old opaque value: ${credential}`),
    );
    vi.stubGlobal("fetch", fetcher);
    const input = { ...f.input, model: { ...f.model, contextWindow: 100000 }, manual: true };
    try {
      await f.service.prepare(input);
      vi.spyOn(f.providers, "getActiveApiKey").mockReturnValue(credential);
      f.append("assistant", "New work. ".repeat(1800));
      f.append("user", "Continue.");
      fetcher.mockImplementation(async () =>
        response("openai_responses", "Redacted new baseline."),
      );
      await f.service.prepare({ ...input, runId: "redact" });
      const request = fetcher.mock.calls.at(-1)?.[1];
      expect(String(request?.body)).not.toContain(credential);
      const checkpoint = f.repository.getSetting(`context.checkpoint.${f.session.id}`) as {
        segments: unknown[];
      };
      expect(checkpoint.segments).toHaveLength(1);
      expect(JSON.stringify(checkpoint)).not.toContain(credential);
    } finally {
      f.database.close();
    }
  });

  it.each(["openai_responses", "openai_chat_completions", "anthropic_messages"] as const)(
    "reuses the prepared normal request prefix and preserves tools and reasoning without executing them: %s",
    async (protocol) => {
      const f = fixture(protocol);
      const tools = [
        {
          name: "read_file",
          description: "Read an approved local file",
          parameters: { type: "object", properties: { path: { type: "string" } } },
        },
      ];
      const model = { ...f.model, reasoningLevels: ["low", "high"] };
      f.repository.updateModel(model.id, model);
      f.sessionService.update({ sessionId: f.session.id, reasoningLevel: "high" });
      const session = f.repository.getSession(f.session.id);
      if (!session) throw new Error("Missing session");
      const input = { ...f.input, session, model, tools };
      const requests: Record<string, unknown>[] = [];
      const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
        requests.push(JSON.parse(String(options.body)));
        return response(protocol, "Short verified summary with user constraints.");
      });
      vi.stubGlobal("fetch", fetcher);
      try {
        const source = f.service.messages(session.id);
        for await (const _event of streamModelTurn({
          ...input,
          apiKey: "fixture-key",
          messages: source,
          reasoningLevel: "high",
          temperature: 0.25,
          topP: 0.9,
          onRequestPrepared: (request) => f.service.rememberRequest(session, request, source),
        })) {
          // Drain the real serializer/transport so the snapshot is captured after preparation.
        }
        const originals = f.repository.getMessages(session.id);
        f.service.recordResponse(input, { inputTokens: 17000, outputTokens: 0 });
        const result = await f.service.prepare(input);
        const [normal, summary] = requests;
        expect(requests).toHaveLength(2);
        if (!normal || !summary) throw new Error("Missing captured requests");
        expect(summary.tools).toEqual(normal.tools);
        expect(JSON.stringify(summary)).toContain(source[0]?.id);
        expect(JSON.stringify(summary)).toContain("chronological logical-message index");
        expect(summaryUserText(summary)).toContain("4000 tokens (20% of the main model");
        expect(JSON.stringify(summary)).toContain("Test system");
        expect(JSON.stringify(summary)).not.toContain("History fragment");
        if (protocol === "openai_responses") {
          expect(summary.instructions).toBe(normal.instructions);
          expect(summary.reasoning).toEqual(normal.reasoning);
          expect(summary.tool_choice).toBe("none");
          expect((summary.input as unknown[]).slice(0, 2)).toEqual(
            (normal.input as unknown[]).slice(0, 2),
          );
        } else if (protocol === "openai_chat_completions") {
          expect(summary.reasoning_effort).toBe(normal.reasoning_effort);
          expect(summary.tool_choice).toBe("none");
          expect((summary.messages as unknown[]).slice(0, 3)).toEqual(
            (normal.messages as unknown[]).slice(0, 3),
          );
        } else {
          expect(summary.system).toEqual(normal.system);
          expect(summary.thinking).toEqual(normal.thinking);
          expect(summary.output_config).toEqual(normal.output_config);
          expect(summary.tool_choice).toEqual({ type: "none" });
          expect((summary.messages as unknown[]).slice(0, 2)).toEqual(
            (normal.messages as unknown[]).slice(0, 2),
          );
        }
        expect(summary.temperature).toBe(0.25);
        expect(summary.top_p).toBe(0.9);
        expect(JSON.stringify(result)).toContain("CURRENT_USER_INSTRUCTION");
        const context = f.service.state(session.id);
        const summaryTokens = estimateTextTokens("Short verified summary with user constraints.");
        expect(context?.summaryTokens).toBe(summaryTokens);
        expect(context?.usedTokens).toBeGreaterThan(summaryTokens);
        expect((await f.service.restore(session.id))?.summaryTokens).toBe(summaryTokens);
        const legacyView = { ...context };
        delete legacyView.summaryTokens;
        f.repository.setSetting(`context.view.${session.id}`, legacyView);
        expect(await f.service.restore(session.id)).toMatchObject({
          summaryTokens,
          restored: true,
        });
        expect(f.repository.getMessages(session.id)).toEqual(originals);
      } finally {
        f.database.close();
      }
    },
  );

  it("keeps the exact credential, prompt cache key and gateway affinity on cached compaction replay", async () => {
    const f = fixture();
    const provider = f.repository.updateProvider({
      providerId: f.provider.id,
      name: f.provider.name,
      baseUrl: f.provider.baseUrl,
      protocol: f.provider.protocol,
      promptCaching: {
        mode: "openai",
        ttl: "5m",
        modelFamily: "openai",
        gatewaySessionAffinity: true,
      },
    });
    const input = {
      ...f.input,
      provider: {
        ...provider,
        activeKeyId: modelCredentialCacheId(f.apiKeyId, f.apiKey),
      },
    };
    const requests: Array<{ headers: Headers; body: Record<string, unknown> }> = [];
    const prepared = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, options: RequestInit) => {
        requests.push({
          headers: new Headers(options.headers),
          body: JSON.parse(String(options.body)) as Record<string, unknown>,
        });
        return response("openai_responses", "Verified cached-prefix summary.");
      }),
    );
    try {
      const source = f.service.messages(f.session.id);
      for await (const _event of streamModelTurn({
        ...input,
        apiKey: f.apiKey,
        messages: source,
        reasoningLevel: null,
        onRequestPrepared: (request) => {
          prepared(request);
          f.service.rememberRequest(f.session, request, source);
        },
      })) {
        // Capture the real normal request before compacting its frozen prefix.
      }
      await f.service.prepare({ ...input, manual: true });
      const [normal, replay] = requests;
      if (!normal || !replay) throw new Error("Missing normal or compaction request");

      expect(prepared).toHaveBeenCalledWith(
        expect.objectContaining({
          cacheScope: "agent",
          provider: expect.objectContaining({ activeKeyId: input.provider.activeKeyId }),
        }),
      );
      expect(normal.headers.get("authorization")).toBe(`Bearer ${f.apiKey}`);
      expect(replay.headers.get("authorization")).toBe(`Bearer ${f.apiKey}`);
      expect(normal.body.prompt_cache_key).toMatch(/^msh:[a-f0-9]{60}$/u);
      expect(replay.body.prompt_cache_key).toBe(normal.body.prompt_cache_key);
      expect(normal.headers.get("session_id")).toMatch(/^msh-session:[a-f0-9]{40}$/u);
      expect(replay.headers.get("session_id")).toBe(normal.headers.get("session_id"));
    } finally {
      f.database.close();
    }
  });

  it("does not replay a cached prefix through a rotated secret under the same key id", async () => {
    const f = fixture();
    const provider = f.repository.updateProvider({
      providerId: f.provider.id,
      name: f.provider.name,
      baseUrl: f.provider.baseUrl,
      protocol: f.provider.protocol,
      promptCaching: {
        mode: "openai",
        ttl: "5m",
        modelFamily: "openai",
        gatewaySessionAffinity: true,
      },
    });
    let credential = "{{SECRET_pe4tkj7o}}";
    const firstCredential = credential;
    vi.spyOn(f.providers, "getActiveApiKey").mockImplementation((_providerId, options) => {
      options?.onKeyResolved?.(f.apiKeyId);
      return credential;
    });
    const input = {
      ...f.input,
      provider: {
        ...provider,
        activeKeyId: modelCredentialCacheId(f.apiKeyId, credential),
      },
    };
    const requests: Array<{ headers: Headers; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, options: RequestInit) => {
        requests.push({
          headers: new Headers(options.headers),
          body: JSON.parse(String(options.body)) as Record<string, unknown>,
        });
        return response("openai_responses", "Verified summary with current credential.");
      }),
    );
    try {
      const source = f.service.messages(f.session.id);
      for await (const _event of streamModelTurn({
        ...input,
        apiKey: credential,
        messages: source,
        reasoningLevel: null,
        onRequestPrepared: (request) => f.service.rememberRequest(f.session, request, source),
      })) {
        // Capture the first credential's normal request.
      }

      credential = "{{SECRET_y3jnr8tb}}";
      await f.service.prepare({ ...input, manual: true });
      const [normal, compaction] = requests;
      if (!normal || !compaction) throw new Error("Missing credential rotation request");

      expect(normal.headers.get("authorization")).toBe(`Bearer ${firstCredential}`);
      expect(compaction.headers.get("authorization")).toBe(`Bearer ${credential}`);
      expect(normal.body.prompt_cache_key).not.toBe(compaction.body.prompt_cache_key);
      expect(normal.headers.get("session_id")).not.toBe(compaction.headers.get("session_id"));
    } finally {
      f.database.close();
    }
  });

  it("uses the resolved credential and opt-in affinity for recent imported history", async () => {
    const f = fixture();
    const provider = f.repository.updateProvider({
      providerId: f.provider.id,
      name: f.provider.name,
      baseUrl: f.provider.baseUrl,
      protocol: f.provider.protocol,
      promptCaching: {
        mode: "openai",
        ttl: "5m",
        modelFamily: "openai",
        gatewaySessionAffinity: true,
      },
    });
    f.repository.setSetting("plugins.tokenSaver", { enabled: false });
    f.repository.setSetting(`history.import.${f.session.id}`, true);
    for (let index = 0; index < 120; index++) {
      f.append("assistant", `Imported evidence ${index}. ${"bounded-".repeat(160)}`);
      if (index < 119) f.append("user", `Continue imported review ${index}.`);
    }
    f.append("user", "Continue from the imported evidence.");
    const model = { ...f.model, contextWindow: 10000, maxOutputTokens: 1024 };
    const requests: Array<{ headers: Headers; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, options: RequestInit) => {
        requests.push({
          headers: new Headers(options.headers),
          body: JSON.parse(String(options.body)) as Record<string, unknown>,
        });
        return response("openai_responses", "Imported history was summarized conservatively.");
      }),
    );
    try {
      await f.service.prepare({
        ...f.input,
        provider: {
          ...provider,
          activeKeyId: modelCredentialCacheId(f.apiKeyId, f.apiKey),
        },
        model,
      });
      const imported = requests.at(-1);
      if (!imported) throw new Error("Missing recent imported summary request");

      expect(imported.headers.get("authorization")).toBe(`Bearer ${f.apiKey}`);
      expect(imported.body.prompt_cache_key).toMatch(/^msh:[a-f0-9]{60}$/u);
      expect(imported.headers.get("session_id")).toMatch(/^msh-session:[a-f0-9]{40}$/u);
    } finally {
      f.database.close();
    }
  });

  it("resolves affinity and cache intent for both primary and backup compactors", async () => {
    const f = fixture();
    const provider = f.repository.updateProvider({
      providerId: f.provider.id,
      name: f.provider.name,
      baseUrl: f.provider.baseUrl,
      protocol: f.provider.protocol,
      promptCaching: {
        mode: "openai",
        ttl: "5m",
        modelFamily: "openai",
        gatewaySessionAffinity: true,
      },
    });
    const primary = f.addModel("primary-summary", 100000);
    const backup = f.addModel("backup-summary", 100000);
    f.repository.updateModel(primary.id, { ...primary, maxOutputTokens: 4096 });
    f.repository.updateModel(backup.id, { ...backup, maxOutputTokens: 4096 });
    f.service.setGlobalModel({ providerId: provider.id, modelId: primary.id });
    f.service.setFallbackModel({ providerId: provider.id, modelId: backup.id });
    const requests: Array<{ headers: Headers; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, options: RequestInit) => {
        const body = JSON.parse(String(options.body)) as Record<string, unknown>;
        requests.push({ headers: new Headers(options.headers), body });
        return body.model === primary.modelId
          ? new Response("primary unavailable", { status: 503 })
          : response("openai_responses", "Backup compacted the original constraints.");
      }),
    );
    try {
      await f.service.prepare({
        ...f.input,
        provider: {
          ...provider,
          activeKeyId: modelCredentialCacheId(f.apiKeyId, f.apiKey),
        },
        model: { ...f.model, contextWindow: 100000 },
        manual: true,
      });
      const [primaryRequest, backupRequest] = requests;
      if (!primaryRequest || !backupRequest) throw new Error("Missing compactor request");

      for (const request of [primaryRequest, backupRequest]) {
        expect(request.headers.get("authorization")).toBe(`Bearer ${f.apiKey}`);
        expect(request.body.prompt_cache_key).toMatch(/^msh:[a-f0-9]{60}$/u);
        expect(request.headers.get("session_id")).toMatch(/^msh-session:[a-f0-9]{40}$/u);
      }
      expect(primaryRequest.body.model).toBe(primary.modelId);
      expect(backupRequest.body.model).toBe(backup.modelId);
      expect(primaryRequest.body.prompt_cache_key).not.toBe(backupRequest.body.prompt_cache_key);
      expect(primaryRequest.headers.get("session_id")).not.toBe(
        backupRequest.headers.get("session_id"),
      );
    } finally {
      f.database.close();
    }
  });

  it.each([false, true])(
    "replaces a stale transient suffix with the current compaction suffix (manual=%s)",
    async (manual) => {
      const f = fixture();
      f.repository.deleteMessagesFromSeq(f.session.id, 1);
      f.append("user", "Original goal: inspect the approved notes file.");
      f.append("assistant", "Actual findings. ".repeat(1100));
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "assistant",
        parts: [
          {
            type: "tool_call",
            name: "read_file",
            callId: "read-file-evidence",
            arguments: JSON.stringify({ path: "notes.txt" }),
            status: "completed",
          },
        ],
      });
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "tool",
        parts: [
          {
            type: "tool_result",
            callId: "read-file-evidence",
            output: "READ_FILE_OUTPUT_MARKER: approved document contents",
            isError: false,
          },
        ],
      });
      f.append("user", "Continue CURRENT_USER_INSTRUCTION.");
      const bodies: Record<string, unknown>[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, options: RequestInit) => {
          bodies.push(JSON.parse(String(options.body)));
          return response(
            "openai_responses",
            "Cached-prefix summary preserves current constraints.",
          );
        }),
      );
      const baseSystemPrompt = f.input.systemPrompt;
      const oldContext = { userSuffix: "OLD_PLUGIN_SUFFIX" };
      const source = f.service.messages(f.session.id);
      const tools = [{ name: "read_file", description: "Read only", parameters: {} }];
      const oldContextHook = vi.fn(async () => ({
        userSuffix: "SHOULD_NOT_BE_USED_ON_FIRST_REQUEST",
      }));
      try {
        for await (const _event of streamModelTurn({
          ...f.input,
          apiKey: "fixture-key",
          reasoningLevel: null,
          messages: source,
          tools,
          baseSystemPrompt,
          firstRequestContext: oldContext,
          beforeEachRequest: oldContextHook,
          onRequestPrepared: (request) => f.service.rememberRequest(f.session, request, source),
        })) {
          // Capture a real request with a plugin marker in its wire prompt.
        }
        expect(oldContextHook).not.toHaveBeenCalled();
        expect(JSON.stringify(bodies[0])).toContain("OLD_PLUGIN_SUFFIX");
        const currentContext = { userSuffix: "CURRENT_PLUGIN_SUFFIX" };
        const hookProviders: string[] = [];
        const hookModels: string[] = [];
        const currentContextHook = vi.fn(
          async (hookProvider: ProviderView, hookModel: ModelConfig) => {
            hookProviders.push(hookProvider.id);
            hookModels.push(hookModel.id);
            return currentContext;
          },
        );
        const input = {
          ...f.input,
          baseSystemPrompt,
          tools,
          beforeEachRequest: currentContextHook,
          manual,
        };
        if (!manual) f.service.recordResponse(input, { inputTokens: 17000, outputTokens: 0 });
        await f.service.prepare(input);

        const [normal, summary] = bodies;
        if (!normal || !summary) throw new Error("Missing captured requests");
        expect(bodies).toHaveLength(2);
        expect(summary.tool_choice).toBe("none");
        expect(JSON.stringify(summary)).toContain("chronological logical-message index");
        expect(JSON.stringify(summary)).not.toContain("History fragment");
        expect(JSON.stringify(summary)).toContain("read_file");
        expect(JSON.stringify(summary)).toContain("READ_FILE_OUTPUT_MARKER");
        expect(JSON.stringify(summary.input)).toContain("CURRENT_PLUGIN_SUFFIX");
        expect(JSON.stringify(summary)).not.toContain("OLD_PLUGIN_SUFFIX");
        expect(String(JSON.stringify(summary.input)).match(/CURRENT_PLUGIN_SUFFIX/g)).toHaveLength(
          1,
        );
        expect(JSON.stringify((summary.input as Array<Record<string, unknown>>).at(-1))).toContain(
          "CURRENT_PLUGIN_SUFFIX",
        );
        expect(hookProviders).toEqual([f.provider.id]);
        expect(hookModels).toEqual([f.model.id]);
      } finally {
        f.database.close();
      }
    },
  );

  it("resolves request markers against the selected compaction provider and model", async () => {
    const f = fixture();
    const summaryProvider = f.repository.insertProvider({
      name: "Summary provider",
      baseUrl: "https://summary.invalid/v1",
      protocol: "openai_responses",
      authMode: "bearer",
      customHeaderName: null,
    });
    f.repository.insertModel({
      providerId: summaryProvider.id,
      modelId: "summary-model",
      displayName: "Summary model",
      contextWindow: 20000,
      maxOutputTokens: 2048,
      inputModalities: ["text"],
      outputModalities: ["text"],
      toolCalls: true,
      parallelToolCalls: false,
      reasoningLevels: [],
      anthropicNoneBehavior: "disabled",
    });
    const targetProvider = f.repository.getProvider(summaryProvider.id);
    const targetModel = targetProvider?.models[0];
    if (!targetProvider || !targetModel) throw new Error("Missing compaction model fixture");
    f.service.setGlobalModel({ providerId: targetProvider.id, modelId: targetModel.id });
    const bodies: Record<string, unknown>[] = [];
    const hook = vi.fn(async (hookProvider: ProviderView, hookModel: ModelConfig) => {
      return `TARGET=${hookProvider.id}/${hookModel.modelId}`;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, options: RequestInit) => {
        bodies.push(JSON.parse(String(options.body)));
        return response("openai_responses", "Summary with actual target model markers.");
      }),
    );
    try {
      await f.service.prepare({ ...f.input, manual: true, beforeEachRequest: hook });
      expect(hook).toHaveBeenCalledWith(
        expect.objectContaining({ id: targetProvider.id }),
        expect.objectContaining({ id: targetModel.id, modelId: "summary-model" }),
      );
      expect(bodies[0]?.instructions).not.toContain(`TARGET=${targetProvider.id}/summary-model`);
      expect(JSON.stringify(bodies[0]?.input)).toContain(
        `TARGET=${targetProvider.id}/summary-model`,
      );
    } finally {
      f.database.close();
    }
  });

  it("does not send a compaction request when its per-request hook fails", async () => {
    const f = fixture();
    const original = f.repository.getMessages(f.session.id);
    const fetcher = vi.fn(async () => response("openai_responses", "Must not be sent."));
    vi.stubGlobal("fetch", fetcher);
    const beforeEachRequest = vi.fn(async () => {
      throw new Error("fixture plugin prompt is unavailable");
    });
    try {
      await expect(
        f.service.prepare({ ...f.input, manual: true, beforeEachRequest }),
      ).rejects.toThrow("BeforeModelRequest failed; the compaction request was not sent.");
      expect(beforeEachRequest).toHaveBeenCalledOnce();
      expect(fetcher).not.toHaveBeenCalled();
      expect(f.repository.getMessages(f.session.id)).toEqual(original);
    } finally {
      f.database.close();
    }
  });

  it("accounts for plain request suffixes in the compaction token budget", async () => {
    const run = async (hookLength: number, placement: "legacy" | "suffix" = "legacy") => {
      const f = fixture();
      f.repository.deleteMessagesFromSeq(f.session.id, 1);
      f.append("user", "Keep the current decision and verified outcome.");
      f.append("assistant", "Verified evidence. ".repeat(300));
      f.append("user", "Continue with the current task.");
      const model = { ...f.model, contextWindow: 6000, maxOutputTokens: 2048 };
      f.repository.updateModel(model.id, model);
      const hookContext = `BUDGET_HOOK ${"x".repeat(hookLength)}`;
      const bodies: Record<string, unknown>[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, options: RequestInit) => {
          bodies.push(JSON.parse(String(options.body)));
          return response("openai_responses", "Short verified summary.");
        }),
      );
      try {
        const prepared = await f.service.prepare({
          ...f.input,
          model,
          manual: true,
          ...(hookLength > 0
            ? {
                beforeEachRequest: async () =>
                  placement === "suffix" ? { userSuffix: hookContext } : hookContext,
              }
            : {}),
        });
        const body = bodies[0];
        if (!body) throw new Error("Missing compaction request");
        expect(bodies).toHaveLength(1);
        expect(prepared).toHaveLength(2);
        expect(f.service.state(f.session.id)?.state).toBe("ready");
        const checkpoint = f.repository.getSetting(`context.checkpoint.${f.session.id}`) as {
          summary?: string;
        } | null;
        expect(checkpoint?.summary).toBe("Short verified summary.");
        return {
          body,
          outputTokens: Number(body.max_output_tokens),
          hookContext,
          database: f.database,
        };
      } catch (error) {
        f.database.close();
        throw error;
      }
    };

    const withoutHook = await run(0);
    try {
      const withHook = await run(8000, "legacy");
      try {
        expect(String(withHook.body.instructions)).not.toContain("BUDGET_HOOK");
        expect(JSON.stringify(withHook.body.input)).toContain("BUDGET_HOOK");
        expect(withHook.outputTokens).toBeGreaterThanOrEqual(64);
        expect(withHook.outputTokens).toBeLessThan(withoutHook.outputTokens);
        expect(withHook.outputTokens).toBeLessThan(900);
        const target = String(withHook.body.instructions).match(/must not exceed (\d+) tokens/);
        expect(Number(target?.[1])).toBeLessThan(withoutHook.outputTokens);
      } finally {
        withHook.database.close();
      }
      const withSuffix = await run(8000, "suffix");
      try {
        const suffixWire = JSON.stringify(withSuffix.body.input);
        expect(String(withSuffix.body.instructions)).not.toContain("BUDGET_HOOK");
        expect(suffixWire).toContain("BUDGET_HOOK");
        expect(suffixWire.match(/BUDGET_HOOK/g)).toHaveLength(1);
        expect(suffixWire).not.toContain("mingshen_plugin_context");
        expect(
          JSON.stringify((withSuffix.body.input as Array<Record<string, unknown>>).at(-1)),
        ).toContain("BUDGET_HOOK");
        expect(withSuffix.outputTokens).toBeGreaterThanOrEqual(64);
        expect(withSuffix.outputTokens).toBeLessThan(withoutHook.outputTokens);
        expect(withSuffix.outputTokens).toBeLessThan(900);
        const target = String(withSuffix.body.instructions).match(/must not exceed (\d+) tokens/);
        expect(Number(target?.[1])).toBeLessThan(withoutHook.outputTokens);
      } finally {
        withSuffix.database.close();
      }
    } finally {
      withoutHook.database.close();
    }
  });

  it("appends a newly completed tool step while keeping previously transformed history unchanged", async () => {
    const f = fixture();
    const requests: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, options: RequestInit) => {
        requests.push(JSON.parse(String(options.body)));
        return response("openai_responses", "Summary preserves all completed evidence.");
      }),
    );
    try {
      f.repository.deleteMessagesFromSeq(f.session.id, 3);
      const source = f.service.messages(f.session.id);
      const prepared = source.map((message) =>
        message.role === "assistant"
          ? { ...message, parts: [{ type: "text" as const, text: "FROZEN_EXPLANATION" }] }
          : message,
      );
      for await (const _event of streamModelTurn({
        ...f.input,
        apiKey: "fixture-key",
        messages: prepared,
        reasoningLevel: null,
        onRequestPrepared: (request) => f.service.rememberRequest(f.session, request, source),
      })) {
        // Capture a previous frozen transformation, then add a completed tool boundary.
      }
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "assistant",
        parts: [
          {
            type: "tool_call",
            name: "read_file",
            callId: "new-read",
            arguments: '{"path":"notes.txt"}',
            status: "completed",
          },
        ],
      });
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "tool",
        parts: [
          { type: "tool_result", callId: "new-read", output: "NEW_EVIDENCE", isError: false },
        ],
      });
      f.append("user", "Continue with the new evidence.");
      const effective = f.service.messages(f.session.id);
      const transform = vi.fn((messages: SessionMessage[]) => messages);
      await f.service.prepare({ ...f.input, manual: true, transformMessages: transform });
      const summary = requests[1];
      const normal = requests[0];
      if (!normal || !summary) throw new Error("Missing captured requests");
      expect((summary.input as unknown[]).slice(0, 2)).toEqual(
        (normal.input as unknown[]).slice(0, 2),
      );
      expect(JSON.stringify(summary.input)).toContain("FROZEN_EXPLANATION");
      expect(JSON.stringify(summary.input)).toContain("NEW_EVIDENCE");
      expect(JSON.stringify(summary.input)).not.toContain("Actual findings");
      expect(transform).toHaveBeenCalledWith(effective);
    } finally {
      f.database.close();
    }
  });

  it("manual compression can use the last real tools without starting discovery or changing the frozen prefix", async () => {
    const f = fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response("openai_responses", "Summary for continuation.")),
    );
    try {
      const source = f.service.messages(f.session.id);
      const tools = [{ name: "fixture_tool", description: "Never execute", parameters: {} }];
      f.service.rememberRequest(
        f.session,
        { ...f.input, messages: source, tools, reasoningLevel: null },
        source,
      );
      const saver = vi.spyOn(TokenSaverService.prototype, "prepareMessages");
      await f.service.prepare({ ...f.input, manual: true, systemPrompt: "", tools: [] });
      const call = vi.mocked(fetch).mock.calls[0];
      const body = JSON.parse(String(call?.[1]?.body));
      expect(body.instructions).toBe("Test system");
      expect(body.tools).toHaveLength(1);
      expect(body.tool_choice).toBe("none");
      expect(saver).not.toHaveBeenCalled();
    } finally {
      f.database.close();
    }
  });

  it.each([
    "configuration",
    "history",
    "secret",
    "binary",
    "request-size",
    "window-size",
    "system",
    "tools",
    "separate-model",
  ] as const)(
    "uses independent redacted compaction when prepared replay is unsafe or no longer applicable: %s",
    async (reason) => {
      const f = fixture();
      const fetcher = vi.fn(async (_url: string, _options: RequestInit) =>
        response("openai_responses", "Independent safe summary preserves constraints."),
      );
      vi.stubGlobal("fetch", fetcher);
      try {
        if (reason === "secret") {
          f.repository.deleteMessagesFromSeq(f.session.id, 3);
          f.append("assistant", "Never repeat fixture-key or sk-fixturelongsecret12345.");
          f.append("user", "Continue after the protected secret.");
        }
        if (reason === "binary") {
          f.repository.deleteMessagesFromSeq(f.session.id, 1);
          f.repository.appendMessage({
            sessionId: f.session.id,
            role: "user",
            parts: [
              { type: "text", text: "Original task with a binary attachment." },
              {
                type: "attachment",
                attachment: {
                  name: "opaque.bin",
                  mimeType: "application/octet-stream",
                  kind: "file",
                  size: 4,
                  dataUrl: "data:application/octet-stream;base64,AQIDBA==",
                },
              },
            ],
          });
          f.append("assistant", "Real evidence. ".repeat(1100));
          f.append("user", "Continue.");
        }
        const source = f.service.messages(f.session.id);
        f.service.rememberRequest(
          f.session,
          {
            ...f.input,
            messages: source,
            reasoningLevel: null,
            systemPrompt:
              reason === "request-size"
                ? "x".repeat(2 * 1024 * 1024)
                : reason === "window-size"
                  ? "Fixed instructions ".repeat(4000)
                  : f.input.systemPrompt,
          },
          source,
        );
        let input = { ...f.input, manual: true };
        if (reason === "configuration") {
          input = {
            ...input,
            session: f.repository.updateSession(f.session.id, { permissionMode: "full_access" }),
          };
        } else if (reason === "history") {
          f.repository.deleteMessagesFromSeq(f.session.id, 1);
          f.append("user", "Replacement goal");
          f.append("assistant", "Rewritten evidence. ".repeat(1100));
          f.append("user", "Continue replacement.");
        } else if (reason === "system") {
          input = { ...input, manual: false, systemPrompt: "Changed system" };
        } else if (reason === "tools") {
          Object.assign(input, {
            manual: false,
            tools: [{ name: "changed", description: "Changed availability", parameters: {} }],
          });
        } else if (reason === "separate-model") {
          const separate = f.addModel("summary-model");
          f.sessionService.update({
            sessionId: f.session.id,
            compactionModel: { mode: "custom", providerId: f.provider.id, modelId: separate.id },
          });
        }
        const original = f.repository.getMessages(f.session.id);
        f.service.recordResponse(input, { inputTokens: 17000, outputTokens: 0 });
        await f.service.prepare(input);
        expect(fetcher).toHaveBeenCalled();
        for (const call of fetcher.mock.calls) {
          const body = JSON.parse(String(call[1].body));
          expect(body.instructions).not.toBe("Test system");
          expect(body.tools).toBeUndefined();
          expect(JSON.stringify(body)).toContain("History fragment");
          expect(JSON.stringify(body)).not.toContain("fixture-key");
          expect(JSON.stringify(body)).not.toContain("sk-fixturelongsecret12345");
        }
        expect(f.repository.getMessages(f.session.id)).toEqual(original);
        expect(f.service.state(f.session.id)?.state).toBe("ready");
      } finally {
        f.database.close();
      }
    },
  );

  it.each([400, 422])(
    "falls back once to same-model segmented summary for incompatible prefix options: %s",
    async (status) => {
      const f = fixture();
      const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
        const body = JSON.parse(String(options.body));
        return body.tool_choice === "none"
          ? new Response(JSON.stringify({ error: { message: "tool_choice none not supported" } }), {
              status,
            })
          : response("openai_responses", "Compatible summary preserves source and constraints.");
      });
      vi.stubGlobal("fetch", fetcher);
      try {
        const source = f.service.messages(f.session.id);
        f.service.rememberRequest(
          f.session,
          {
            ...f.input,
            messages: source,
            tools: [{ name: "read_file", description: "Read", parameters: {} }],
            reasoningLevel: null,
          },
          source,
        );
        await f.service.prepare({ ...f.input, manual: true });
        expect(fetcher).toHaveBeenCalledTimes(2);
        const bodies = fetcher.mock.calls.map((call) => JSON.parse(String(call[1].body)));
        expect(bodies[0].tool_choice).toBe("none");
        expect(bodies[1].tool_choice).toBeUndefined();
        expect(bodies[1].tools).toBeUndefined();
        expect(bodies[1].model).toBe(bodies[0].model);
        expect(JSON.stringify(bodies[1])).toContain("History fragment");
        expect(f.repository.getMessages(f.session.id)).toEqual(source);
        expect(f.service.state(f.session.id)?.state).toBe("ready");
      } finally {
        f.database.close();
      }
    },
  );

  it("does not compatibility-retry authentication failures even if they mention tool_choice", async () => {
    const f = fixture();
    const fetcher = vi.fn(async () => new Response("Forbidden tool_choice", { status: 403 }));
    vi.stubGlobal("fetch", fetcher);
    try {
      const source = f.service.messages(f.session.id);
      f.service.rememberRequest(
        f.session,
        { ...f.input, messages: source, reasoningLevel: null },
        source,
      );
      await expect(f.service.prepare({ ...f.input, manual: true })).rejects.toThrow("403");
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(f.repository.getMessages(f.session.id)).toEqual(source);
    } finally {
      f.database.close();
    }
  });

  it("rejects tool calls from a replay summary and retries the original history with the backup", async () => {
    const f = fixture();
    const backup = f.addModel("backup");
    f.service.setFallbackModel({ providerId: f.provider.id, modelId: backup.id });
    const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
      const body = JSON.parse(String(options.body));
      return body.model === "current"
        ? new Response(
            'data: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","call_id":"forbidden","name":"write_file","arguments":"{}"}}\n\ndata: {"type":"response.completed","response":{}}\n\n',
            { headers: { "Content-Type": "text/event-stream" } },
          )
        : response("openai_responses", "Backup preserves real goals and completed evidence.");
    });
    vi.stubGlobal("fetch", fetcher);
    try {
      const source = f.service.messages(f.session.id);
      f.service.rememberRequest(
        f.session,
        { ...f.input, messages: source, reasoningLevel: null },
        source,
      );
      await f.service.prepare({ ...f.input, manual: true });
      const [primary, fallback] = fetcher.mock.calls.map((call) =>
        JSON.parse(String(call[1].body)),
      );
      expect(primary.instructions).toBe("Test system");
      expect(JSON.stringify(fallback)).toContain("History fragment");
      expect(JSON.stringify(fallback)).not.toContain("forbidden");
      expect(f.repository.getMessages(f.session.id)).toEqual(source);
      expect(f.service.state(f.session.id)?.state).toBe("ready");
    } finally {
      f.database.close();
    }
  });

  it("groups host snapshots with real boundaries and retains the most recent complete tool step", async () => {
    const f = fixture();
    try {
      f.repository.deleteMessagesFromSeq(f.session.id, 1);
      f.append("user", "Continue the same task.");
      const host = new HostContextService(f.repository);
      await host.append(f.session.id, { coding: "Coding rules", permissions: "Approval required" });
      let latestCall = "";
      let latestResult = "";
      for (let index = 1; index <= 2; index++) {
        const call = f.repository.appendMessage({
          sessionId: f.session.id,
          role: "assistant",
          parts: [
            {
              type: "tool_call",
              callId: `step-${index}`,
              name: "read_file",
              arguments: '{"path":"notes.txt"}',
              status: "completed",
            },
          ],
        });
        const result = f.repository.appendMessage({
          sessionId: f.session.id,
          role: "tool",
          parts: [
            {
              type: "tool_result",
              callId: `step-${index}`,
              output: `Observed step ${index}`,
              isError: false,
            },
          ],
        });
        await host.append(f.session.id, {
          plan: `Plan revision ${index}`,
          diagnostics: `Check ${index}`,
        });
        latestCall = call.id;
        latestResult = result.id;
      }
      const messages = f.service.messages(f.session.id);
      const cut = safeCompactionCut(messages);
      const tail = messages.slice(cut);
      expect(tail.filter((item) => item.seq !== 0).map((item) => item.id)).toEqual([
        latestCall,
        latestResult,
      ]);
      expect(JSON.stringify(tail)).toContain("Plan revision 2");
      expect(JSON.stringify(messages.slice(0, cut))).toContain("Plan revision 1");
    } finally {
      f.database.close();
    }
  });
  it("Token Saver summarizes older completed turns below 85%, retains five turns and accounts summary cost", async () => {
    const f = fixture();
    f.repository.setSetting("plugins.tokenSaver", {
      enabled: true,
      historySummaries: true,
      minimumSummaryTokens: 1024,
      deduplicate: false,
    });
    for (let index = 0; index < 10; index++) {
      f.append("assistant", `Old explanation ${index}. `.repeat(100));
      f.append("user", `New turn ${index}`);
    }
    const history = f.repository.getMessages(f.session.id);
    const tail = history.slice(
      history.findIndex(
        (item) => item.id === history.filter((item) => item.role === "user").at(-5)?.id,
      ),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response(
          "openai_responses",
          "Goals preserved. Decisions retained. Refer to source message IDs for original details.",
        ),
      ),
    );
    try {
      const result = await f.service.prepare({
        ...f.input,
        model: { ...f.model, contextWindow: 1000000 },
      });
      expect(result.slice(-tail.length)).toEqual(tail);
      expect(f.repository.getMessages(f.session.id)).toEqual(history);
      expect(f.repository.getSetting(`tokenSaver.summary.${f.session.id}`)).toMatchObject({
        keptTurns: 5,
      });
      expect(f.repository.getSetting(`tokenSaver.usage.${f.session.id}`)).toMatchObject({
        compaction: { requests: 1, inputTokens: 100, outputTokens: 80 },
      });
    } finally {
      f.database.close();
    }
  });
  it("disabling Token Saver does not trigger proactive summaries below the window threshold", async () => {
    const f = fixture();
    f.repository.setSetting("plugins.tokenSaver", { enabled: false });
    for (let index = 0; index < 20; index++)
      f.append(index % 2 ? "user" : "assistant", "Text ".repeat(100));
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    try {
      await f.service.prepare({ ...f.input, model: { ...f.model, contextWindow: 1000000 } });
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      f.database.close();
    }
  });
  it("keeps complete redacted retry diagnostics while successfully compacting", async () => {
    const f = fixture();
    f.repository.setSetting("models.retry", { maxRetries: 1 });
    const diagnostic = `${"Temporary upstream failure\n".repeat(200)}api_key=fixture-key\nCOMPACTION_RETRY_TAIL`;
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(diagnostic, { status: 503, headers: { "retry-after-ms": "0" } }),
      )
      .mockResolvedValueOnce(
        response("openai_responses", "Recovered summary preserving goals and verified evidence."),
      );
    vi.stubGlobal("fetch", fetcher);
    try {
      const original = f.repository.getMessages(f.session.id);
      const compacted = JSON.stringify(await f.service.prepare({ ...f.input, manual: true }));
      expect(compacted).toContain("Recovered summary");
      expect(fetcher).toHaveBeenCalledTimes(2);
      const retry = f.events.find(
        (event) => event.type === "activity" && event.activity.detail.includes("正在重试压缩模型"),
      );
      expect(retry).toMatchObject({
        activity: {
          detail: expect.stringContaining("COMPACTION_RETRY_TAIL"),
        },
      });
      if (retry?.type !== "activity") throw new Error("Missing compaction retry activity.");
      expect(retry.activity.detail).toContain("api_key=[REDACTED]");
      expect(retry.activity.detail).not.toContain("fixture-key");
      expect(f.repository.getMessages(f.session.id)).toEqual(original);
      expect(f.service.state(f.session.id)?.state).toBe("ready");
    } finally {
      f.database.close();
    }
  });
  it("retries a truncated summary, discards its partial text and keeps the original history", async () => {
    const f = fixture();
    f.repository.setSetting("models.retry", { maxRetries: 5 });
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('data: {"type":"response.output_text.delta","delta":"DISCARDED_PARTIAL"}\n\n'),
      )
      .mockResolvedValueOnce(
        response("openai_responses", "Recovered summary preserving goals and verified evidence."),
      );
    vi.stubGlobal("fetch", fetcher);
    try {
      const original = f.repository.getMessages(f.session.id);
      f.service.recordResponse(f.input, { inputTokens: 17000, outputTokens: 0 });
      const compacted = JSON.stringify(await f.service.prepare(f.input));
      expect(compacted).toContain("Recovered summary");
      expect(compacted).not.toContain("DISCARDED_PARTIAL");
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(f.repository.getMessages(f.session.id)).toEqual(original);
      expect(
        f.events.some(
          (event) => event.type === "context_updated" && event.context.notice?.includes("重试"),
        ),
      ).toBe(true);
    } finally {
      f.database.close();
      vi.useRealTimers();
    }
  });
  it("extracts legacy uploaded text attachments before summarizing while preserving original history", async () => {
    const f = fixture();
    const fetcher = vi.fn(async (_url: string, _options: RequestInit) =>
      response("openai_responses", "Preserve uploaded source evidence."),
    );
    vi.stubGlobal("fetch", fetcher);
    try {
      const data = Buffer.from("Legacy uploaded code evidence 127");
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "user",
        parts: [
          {
            type: "attachment",
            attachment: {
              name: "evidence.py",
              mimeType: "application/octet-stream",
              kind: "file",
              size: data.length,
              dataUrl: `data:application/octet-stream;base64,${data.toString("base64")}`,
            },
          },
        ],
      });
      f.append("assistant", "Read evidence.");
      f.append("user", "Continue with the evidence.");
      const original = f.repository.getMessages(f.session.id);
      await f.service.prepare({ ...f.input, manual: true });
      expect(fetcher.mock.calls.map((call) => String(call[1].body)).join("\n")).toContain(
        "Legacy uploaded code evidence 127",
      );
      expect(f.repository.getMessages(f.session.id)).toEqual(original);
      expect(f.service.state(f.session.id)?.state).toBe("ready");
    } finally {
      f.database.close();
    }
  });
  it("recalculates manual CTX after a large provider calibration, keeps fixed tooling costs, and restores the lower count", async () => {
    const f = fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response("openai_responses", "Short verified continuation facts.")),
    );
    try {
      const realInput = {
        ...f.input,
        systemPrompt: "Fixed system and tool instructions. ".repeat(150),
      };
      f.service.recordResponse(realInput, { inputTokens: 18000, outputTokens: 100 });
      const before = f.service.state(f.session.id)?.usedTokens ?? 0;
      const original = f.repository.getMessages(f.session.id);
      await f.service.prepare({ ...f.input, systemPrompt: "", tools: [], manual: true });
      const after = f.service.state(f.session.id);
      expect(after?.usedTokens).toBeLessThan(before * 0.6);
      expect(after?.usedTokens).toBeGreaterThan(500);
      expect(after?.source).toBe("estimate");
      expect(f.repository.getSetting(`context.observation.${f.session.id}`)).toBeNull();
      expect(f.repository.getMessages(f.session.id)).toEqual(original);
      const restarted = new ContextCompactionService(
        f.repository,
        f.providers,
        `${process.cwd()}/resources/prompts`,
        () => {},
      );
      expect((await restarted.restore(f.session.id))?.usedTokens).toBe(after?.usedTokens);
      f.append("user", "Continue from the saved short summary.");
      await f.service.prepare({ ...realInput, runId: "after-summary" });
      f.service.recordResponse(realInput, { inputTokens: 1500, outputTokens: 100 });
      expect(f.service.state(f.session.id)?.usedTokens).toBeLessThan(before);
    } finally {
      f.database.close();
    }
  });

  it.each([false, true])(
    "uses provider usage instead of a larger local full-context estimate (imported: %s)",
    async (imported) => {
      const f = fixture();
      const wide = f.addModel("wide", 200000);
      const session = f.repository.updateSession(f.session.id, { modelId: wide.id });
      const input = { ...f.input, session, model: wide, runId: "provider-calibrated-window" };
      const fetcher = vi.fn(async () =>
        response("openai_responses", "Unexpected premature compaction."),
      );
      vi.stubGlobal("fetch", fetcher);
      try {
        if (imported) f.repository.setSetting(`history.import.${f.session.id}`, true);
        f.append("assistant", "x".repeat(650_000));
        const localEstimate = estimateModelInputTokens({
          ...input,
          messages: f.service.messages(f.session.id),
        });
        expect(localEstimate).toBeGreaterThan(wide.contextWindow * 0.85);

        f.service.recordResponse(input, { inputTokens: 128_624, outputTokens: 0 });
        expect(f.service.state(f.session.id)).toMatchObject({
          usedTokens: 128_624,
          source: "provider",
          estimateScope: "request",
        });

        await f.service.prepare(input);
        expect(fetcher).not.toHaveBeenCalled();

        f.repository.removeSetting(`context.snapshot.${f.session.id}`);
        const restarted = new ContextCompactionService(
          f.repository,
          f.providers,
          `${process.cwd()}/resources/prompts`,
          () => {},
        );
        expect(await restarted.restore(f.session.id)).toMatchObject({
          usedTokens: 128_624,
          source: "provider",
          restored: true,
        });
      } finally {
        f.database.close();
      }
    },
  );

  it("retains provider calibration after prepared-history eviction on a large checkpoint", async () => {
    const f = fixture();
    const wide = f.addModel("wide-large-checkpoint", 200_000);
    const session = f.repository.updateSession(f.session.id, { modelId: wide.id });
    const input = {
      ...f.input,
      session,
      model: wide,
      runId: "large-checkpoint-prepared-eviction",
    };
    try {
      const oversized = f.append(
        "assistant",
        `Retained history must not be bulk-loaded again.\n${"x".repeat(2 * 1024 * 1024 + 1)}`,
      );
      f.repository.setSetting(`context.checkpoint.${f.session.id}`, {
        id: "large-checkpoint",
        throughSeq: oversized.seq,
        throughId: oversized.id,
        summary: "The earlier large history is already represented by this bounded checkpoint.",
        createdAt: new Date().toISOString(),
      });

      await f.service.prepare(input);
      const cache = f.service as unknown as {
        preparedHistories: Map<string, unknown>;
        preparedAnchors: Map<string, unknown>;
      };
      expect(cache.preparedHistories.has(f.session.id)).toBe(true);
      expect(cache.preparedAnchors.has(f.session.id)).toBe(true);

      // Simulate the bounded full-history cache losing this session while its request is active.
      cache.preparedHistories.clear();
      const getMessages = vi.spyOn(f.repository, "getMessages").mockImplementation(() => {
        throw new Error("Large usage recording must not synchronously reload all messages.");
      });
      try {
        f.service.recordResponse(input, {
          inputTokens: 100_000,
          outputTokens: 28_624,
          totalTokens: 128_624,
        });
      } finally {
        getMessages.mockRestore();
      }

      expect(f.service.state(f.session.id)).toMatchObject({
        usedTokens: 128_624,
        source: "provider",
        estimateScope: "request",
      });
      expect(f.service.requestBudgetCalibration(input)).toMatchObject({
        providerTokens: 128_624,
      });
    } finally {
      f.database.close();
    }
  });

  it("counts a persisted request-tail message once with and without the prepared-history cache", async () => {
    const run = async (evictPreparedHistory: boolean) => {
      const f = fixture();
      const requestTail: SessionMessage = {
        id: "pending-steering",
        sessionId: f.session.id,
        seq: f.repository.getLastMessageSeq(f.session.id) + 1,
        role: "user",
        parts: [
          {
            type: "text",
            text: `Persisted steering guidance. ${"z".repeat(4_000)}`,
          },
        ],
        createdAt: "2026-12-10T00:00:00.000Z",
      };
      const pendingAssistantParts: SessionMessage["parts"] = [
        { type: "text", text: `Deferred final answer. ${"y".repeat(4_000)}` },
      ];
      const input = {
        ...f.input,
        runId: `request-tail-${evictPreparedHistory ? "evicted" : "cached"}`,
        extraMessages: [requestTail],
      };
      try {
        await f.service.prepare(input);
        const caches = f.service as unknown as {
          preparedHistories: Map<string, unknown>;
          preparedAnchors: Map<string, unknown>;
        };
        expect(caches.preparedHistories.has(f.session.id)).toBe(true);
        expect(caches.preparedAnchors.has(f.session.id)).toBe(true);
        if (evictPreparedHistory) caches.preparedHistories.clear();

        // This is the real ordering: onBeforeRequest persists the request tail
        // before recordResponse runs, and recordResponse receives no extraMessages.
        f.repository.appendMessage({
          sessionId: f.session.id,
          role: "user",
          parts: requestTail.parts,
        });
        f.service.recordResponse(
          { ...input, extraMessages: [] },
          { inputTokens: 100_000, outputTokens: 28_624, totalTokens: 128_624 },
          pendingAssistantParts,
        );

        const observation = f.repository.getSetting(`context.observation.${f.session.id}`) as {
          baselineEstimate: number;
          deferredAssistantEstimate?: number;
          usedTokens: number;
        } | null;
        if (!observation) throw new Error("Missing request-tail context observation");
        return observation;
      } finally {
        f.database.close();
      }
    };

    const cached = await run(false);
    const evicted = await run(true);
    expect(cached.deferredAssistantEstimate).toBeGreaterThan(0);
    expect(evicted.deferredAssistantEstimate).toBeGreaterThan(0);
    expect(cached.usedTokens).toBe(128_624);
    expect(evicted.usedTokens).toBe(128_624);
    expect(Math.abs(evicted.baselineEstimate - cached.baselineEstimate)).toBeLessThan(64);
  });

  it("carries an anchor-only deferred assistant into the calibration baseline", async () => {
    const f = fixture();
    const pendingAssistantParts: SessionMessage["parts"] = [
      { type: "text", text: `Deferred anchor response. ${"q".repeat(12_000)}` },
    ];
    try {
      const input = { ...f.input, runId: "anchor-deferred-response" };
      await f.service.prepare(input);
      const cache = f.service as unknown as {
        preparedHistories: Map<string, unknown>;
      };
      cache.preparedHistories.clear();
      f.service.recordResponse(
        input,
        { inputTokens: 100_000, outputTokens: 28_624, totalTokens: 128_624 },
        pendingAssistantParts,
      );

      const observation = f.repository.getSetting(`context.observation.${f.session.id}`) as {
        baselineEstimate: number;
        deferredAssistantEstimate?: number;
      } | null;
      if (!observation) throw new Error("Missing anchor-only context observation");
      expect(observation.deferredAssistantEstimate).toBeGreaterThan(0);

      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "assistant",
        parts: pendingAssistantParts,
      });
      const nextInput = { ...f.input, runId: "anchor-deferred-persisted" };
      const localEstimate = estimateModelInputTokens({
        ...nextInput,
        messages: f.service.messages(f.session.id),
      });
      expect(Math.abs(localEstimate - observation.baselineEstimate)).toBeLessThan(64);
      expect(f.service.requestBudgetCalibration(nextInput)?.baselineEstimate).toBe(
        observation.baselineEstimate,
      );
    } finally {
      f.database.close();
    }
  });

  it("rejects an anchor-only response after configuration or history identity changes", async () => {
    const recordWithAnchorOnly = async (change: "configuration" | "history") => {
      const f = fixture();
      f.append("assistant", `Large retained history. ${"x".repeat(2 * 1024 * 1024 + 1)}`);
      const anchor = f.repository.getLastMessageAnchor(f.session.id);
      if (!anchor) throw new Error("Missing fixture anchor");
      f.repository.setSetting(`context.checkpoint.${f.session.id}`, {
        id: `anchor-guard-${change}`,
        throughSeq: anchor.seq,
        throughId: anchor.id,
        summary: "The retained history is represented by this bounded checkpoint.",
        createdAt: "2026-12-10T00:00:00.000Z",
      });
      const input = { ...f.input, runId: `anchor-guard-${change}` };
      try {
        await f.service.prepare(input);
        const cache = f.service as unknown as {
          preparedHistories: Map<string, unknown>;
          preparedAnchors: Map<string, { lastAnchor: { id: string; seq: number } | null }>;
        };
        cache.preparedHistories.clear();
        const prepared = cache.preparedAnchors.get(f.session.id);
        if (!prepared) throw new Error("Missing prepared history anchor");

        if (change === "configuration") {
          f.repository.updateSession(f.session.id, {
            systemPrompt: "Changed after request preparation.",
          });
        } else {
          prepared.lastAnchor = { id: "missing-history-anchor", seq: 1 };
        }
        f.service.recordResponse(input, {
          inputTokens: 100_000,
          outputTokens: 28_624,
          totalTokens: 128_624,
        });
        return f.repository.getSetting(`context.observation.${f.session.id}`);
      } finally {
        f.database.close();
      }
    };

    expect(await recordWithAnchorOnly("configuration")).toBeNull();
    expect(await recordWithAnchorOnly("history")).toBeNull();
  });

  it("prefers a complete provider total when it includes more context than input plus output", () => {
    const f = fixture();
    try {
      const wide = { ...f.model, contextWindow: 200_000 };
      f.repository.updateModel(wide.id, wide);
      const input = { ...f.input, model: wide };
      f.service.recordResponse(input, {
        inputTokens: 100_000,
        outputTokens: 28_624,
        totalTokens: 135_000,
      });

      expect(f.service.state(f.session.id)).toMatchObject({
        usedTokens: 135_000,
        source: "provider",
      });
      expect(
        (
          f.repository.getSetting(`context.observation.${f.session.id}`) as {
            usedTokens: number;
          }
        ).usedTokens,
      ).toBe(135_000);
      expect(f.service.requestBudgetCalibration(input)).toMatchObject({
        providerTokens: 135_000,
      });
    } finally {
      f.database.close();
    }
  });

  it("retains a provider total-only context observation without accumulating prior requests", () => {
    const f = fixture();
    try {
      const wide = { ...f.model, contextWindow: 200_000 };
      f.repository.updateModel(wide.id, wide);
      const input = { ...f.input, model: wide };
      f.service.recordResponse(input, {
        inputTokens: null,
        outputTokens: null,
        totalTokens: 128_624,
      });
      f.service.recordResponse(input, {
        inputTokens: null,
        outputTokens: null,
        totalTokens: 130_000,
      });

      expect(f.service.state(f.session.id)).toMatchObject({
        usedTokens: 130_000,
        source: "provider",
      });
      expect(f.service.requestBudgetCalibration(input)).toMatchObject({
        providerTokens: 130_000,
      });
    } finally {
      f.database.close();
    }
  });

  it("does not compact a 200K context at 85% when provider usage is 128,624 despite a higher local estimate", async () => {
    const f = fixture();
    const wide = { ...f.model, contextWindow: 200_000 };
    f.repository.updateModel(wide.id, wide);
    const input = { ...f.input, model: wide };
    const oversizedEstimate = "Imported history with a different tokenizer. ".repeat(24_000);
    f.append("assistant", oversizedEstimate);
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    try {
      const localEstimate = estimateModelInputTokens({
        ...input,
        messages: f.service.messages(f.session.id),
      });
      expect(localEstimate).toBeGreaterThan(170_000);

      f.service.recordResponse(input, {
        inputTokens: 128_624,
        outputTokens: 0,
        totalTokens: 128_624,
      });

      const prepared = await f.service.prepare(input);
      expect(fetcher).not.toHaveBeenCalled();
      expect(prepared).toEqual(f.service.messages(f.session.id));
      expect(f.service.state(f.session.id)).toMatchObject({
        usedTokens: 128_624,
        contextWindow: 200_000,
        source: "provider",
      });
    } finally {
      f.database.close();
    }
  });

  it("uses a local context estimate only when the provider omits all context usage", () => {
    const f = fixture();
    try {
      f.service.recordResponse(f.input, {
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
      });

      expect(f.service.state(f.session.id)).toMatchObject({
        usedTokens: estimateModelInputTokens({
          ...f.input,
          messages: f.service.messages(f.session.id),
        }),
        source: "estimate",
      });
      expect(f.repository.getSetting(`context.observation.${f.session.id}`)).toBeNull();
    } finally {
      f.database.close();
    }
  });

  it("falls back to input plus output when a provider reports a zero total", () => {
    const f = fixture();
    try {
      f.service.recordResponse(f.input, {
        inputTokens: 128_624,
        outputTokens: 2_048,
        totalTokens: 0,
      });

      expect(f.service.state(f.session.id)).toMatchObject({
        usedTokens: 130_672,
        source: "provider",
      });
    } finally {
      f.database.close();
    }
  });

  it("includes a deferred assistant in the calibration baseline so persisting it does not add a second time", () => {
    const f = fixture();
    try {
      const wide = { ...f.model, contextWindow: 200_000 };
      f.repository.updateModel(wide.id, wide);
      const pendingParts: SessionMessage["parts"] = [
        { type: "text", text: `Deferred final response. ${"y".repeat(250_000)}` },
      ];
      f.service.recordResponse(
        { ...f.input, model: wide },
        { inputTokens: 120_000, outputTokens: 8_624, totalTokens: 128_624 },
        pendingParts,
      );
      const observationKey = `context.observation.${f.session.id}`;
      const baseline = (f.repository.getSetting(observationKey) as { baselineEstimate: number })
        .baselineEstimate;
      expect(f.service.state(f.session.id)?.usedTokens).toBe(128_624);

      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "assistant",
        parts: pendingParts,
      });
      const nextInput = {
        ...f.input,
        model: wide,
        runId: "after-deferred-assistant",
      };
      const localEstimate = estimateModelInputTokens({
        ...nextInput,
        messages: f.service.messages(f.session.id),
      });
      const calibration = f.service.requestBudgetCalibration(nextInput);
      expect(calibration).toMatchObject({
        providerTokens: 128_624,
        baselineEstimate: baseline,
      });
      expect(Math.max(0, localEstimate - (calibration?.baselineEstimate ?? 0))).toBeLessThan(10);
      expect(JSON.stringify(f.repository.getSetting(observationKey))).not.toContain(
        "Deferred final response.",
      );
    } finally {
      f.database.close();
    }
  });

  it("does not count a persisted deferred assistant again after snapshot invalidation and restart", async () => {
    const f = fixture();
    try {
      const wide = { ...f.model, contextWindow: 200_000 };
      f.repository.updateModel(wide.id, wide);
      const pendingParts: SessionMessage["parts"] = [
        { type: "text", text: `Persisted deferred final. ${"z".repeat(250_000)}` },
      ];
      const input = { ...f.input, model: wide, runId: "deferred-restart" };
      f.service.recordResponse(
        input,
        { inputTokens: 120_000, outputTokens: 8_624, totalTokens: 128_624 },
        pendingParts,
      );
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "assistant",
        parts: pendingParts,
      });

      const afterPersist = new ContextCompactionService(
        f.repository,
        f.providers,
        `${process.cwd()}/resources/prompts`,
        () => {},
      );
      expect(await afterPersist.restore(f.session.id)).toMatchObject({
        usedTokens: 128_624,
        source: "provider",
      });

      f.append("user", "Continue after the deferred response.");
      const afterUser = new ContextCompactionService(
        f.repository,
        f.providers,
        `${process.cwd()}/resources/prompts`,
        () => {},
      );
      const restored = await afterUser.restore(f.session.id);
      expect(restored?.source).toBe("provider");
      expect(restored?.usedTokens).toBeGreaterThanOrEqual(128_624);
      expect(restored?.usedTokens).toBeLessThan(128_700);
    } finally {
      f.database.close();
    }
  });

  it("reuses the request budget anchor only while provider, credential, prompt, tools, checkpoint and history match", () => {
    const cases: Array<{
      name: string;
      change: (
        fixtureValue: ReturnType<typeof fixture>,
        input: ReturnType<typeof fixture>["input"],
      ) => unknown;
    }> = [
      {
        name: "provider",
        change: (_f, input) => ({
          ...input,
          provider: { ...input.provider, baseUrl: "https://changed.invalid/v1" },
        }),
      },
      {
        name: "model",
        change: (f) => ({ ...f.input, model: { ...f.model, id: "other-model" } }),
      },
      {
        name: "credential",
        change: (_f, input) => ({
          ...input,
          provider: { ...input.provider, activeKeyId: "different-key" },
        }),
      },
      {
        name: "system prompt",
        change: (f) => ({ ...f.input, systemPrompt: "Changed system prompt" }),
      },
      {
        name: "tools",
        change: (f) => ({
          ...f.input,
          tools: [
            {
              name: "changed_tool",
              description: "Changed tool definition",
              parameters: { type: "object", properties: {} },
            },
          ],
        }),
      },
      {
        name: "checkpoint",
        change: (f, input) => {
          const anchor = f.repository.getLastMessageAnchor(f.session.id);
          if (!anchor) throw new Error("Missing fixture anchor");
          f.repository.setSetting(`context.checkpoint.${f.session.id}`, {
            id: "changed-checkpoint",
            throughSeq: anchor.seq,
            throughId: anchor.id,
            summary: "Changed checkpoint",
            createdAt: new Date().toISOString(),
          });
          return input;
        },
      },
      {
        name: "history rewrite",
        change: (f, input) => {
          f.repository.deleteMessagesFromSeq(f.session.id, 2);
          return input;
        },
      },
    ];
    for (const testCase of cases) {
      const f = fixture();
      try {
        const wide = { ...f.model, contextWindow: 200_000 };
        f.repository.updateModel(wide.id, wide);
        f.service.recordResponse(
          { ...f.input, model: wide },
          { inputTokens: 100_000, outputTokens: 28_624, totalTokens: 128_624 },
        );
        const matchingInput = {
          ...f.input,
          model: wide,
        };
        expect(f.service.requestBudgetCalibration(matchingInput), testCase.name).not.toBeNull();
        const changed = testCase.change(f, matchingInput) as typeof matchingInput;
        expect(f.service.requestBudgetCalibration(changed), testCase.name).toBeNull();
      } finally {
        f.database.close();
      }
    }
  });

  it("does not let a legacy pre-summary observation restore the full old token count", async () => {
    const f = fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response("openai_responses", "Short verified facts.")),
    );
    try {
      f.service.recordResponse(f.input, { inputTokens: 17000, outputTokens: 0 });
      const old = f.repository.getSetting(`context.observation.${f.session.id}`);
      await f.service.prepare(f.input);
      f.repository.setSetting(`context.observation.${f.session.id}`, old);
      await f.service.prepare({ ...f.input, runId: "new-run" });
      expect(f.service.state(f.session.id)?.usedTokens).toBeLessThan(17000);
    } finally {
      f.database.close();
    }
  });
  it("manually compacts below 85% without deleting messages or running tools", async () => {
    const f = fixture();
    const fetcher = vi.fn(async () =>
      response("openai_responses", "Summary of earlier facts and constraints."),
    );
    vi.stubGlobal("fetch", fetcher);
    try {
      const original = f.repository.getMessages(f.session.id);
      await f.service.prepare(f.input);
      expect(fetcher).not.toHaveBeenCalled();
      f.service.recordResponse(f.input, { inputTokens: 10000, outputTokens: 100 });
      const before = f.service.state(f.session.id)?.usedTokens;
      const compacted = await f.service.prepare({ ...f.input, manual: true });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(JSON.stringify(compacted)).toContain("CURRENT_USER_INSTRUCTION");
      expect(f.repository.getMessages(f.session.id)).toEqual(original);
      expect(
        f.events.find(
          (event) => event.type === "context_updated" && event.context.state === "compacting",
        ),
      ).toMatchObject({ context: { usedTokens: before, source: "estimate" } });
      expect(
        f.events.some(
          (event) => event.type === "activity" && event.activity.title === "正在手动压缩上下文",
        ),
      ).toBe(true);
    } finally {
      f.database.close();
    }
  });
  it("manual failures reject visibly and preserve earlier checkpoints and originals", async () => {
    const f = fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response("openai_responses", "")),
    );
    try {
      const original = f.repository.getMessages(f.session.id);
      await expect(f.service.prepare({ ...f.input, manual: true })).rejects.toThrow("有效摘要");
      expect(f.repository.getMessages(f.session.id)).toEqual(original);
      expect(f.service.state(f.session.id)?.state).toBe("failed");
      expect(f.repository.getSetting(`context.checkpoint.${f.session.id}`)).toBeNull();
    } finally {
      f.database.close();
    }
  });
  it.each(["openai_responses", "openai_chat_completions", "anthropic_messages"] as const)(
    "triggers at exactly 85%%, uses current model, persists summary and preserves all history: %s",
    async (protocol) => {
      const f = fixture(protocol);
      const fetcher = vi.fn(async (_url: string, _options: RequestInit) =>
        response(protocol, "Goal and constraints preserved. Continue the remaining task."),
      );
      vi.stubGlobal("fetch", fetcher);
      try {
        const original = f.repository.getMessages(f.session.id);
        f.service.recordResponse(f.input, { inputTokens: 16999, outputTokens: 0 });
        await f.service.prepare(f.input);
        expect(fetcher).not.toHaveBeenCalled();
        f.service.recordResponse(f.input, { inputTokens: 17000, outputTokens: 0 });
        const messages = await f.service.prepare(f.input);
        expect(fetcher).toHaveBeenCalledOnce();
        expect(JSON.stringify(messages)).toContain("CURRENT_USER_INSTRUCTION");
        expect(JSON.stringify(messages)).toContain("Goal and constraints preserved");
        expect(f.repository.getMessages(f.session.id)).toEqual(original);
        expect(f.service.state(f.session.id)?.usedTokens).toBeLessThan(17000);
        expect(f.service.state(f.session.id)?.lastCompactedAt).toBeTruthy();
        const body = JSON.parse(String(fetcher.mock.calls[0]?.[1].body));
        expect(body.model).toBe("current");
        expect(body.tools).toBeUndefined();
        await f.service.prepare(f.input);
        expect(fetcher).toHaveBeenCalledOnce();
        const restarted = new ContextCompactionService(
          f.repository,
          f.providers,
          `${process.cwd()}/resources/prompts`,
          () => {},
        );
        expect(restarted.messages(f.session.id)).toEqual(messages);
        expect(
          f.events.some(
            (event) => event.type === "context_updated" && event.context.state === "compacting",
          ),
        ).toBe(true);
      } finally {
        f.database.close();
      }
    },
  );

  it("resolves session override, explicit current and global default", async () => {
    const f = fixture();
    const global = f.addModel("global");
    const custom = f.addModel("custom");
    const fetcher = vi.fn(async (_url: string, _options: RequestInit) =>
      response("openai_responses", "Short summary with constraints."),
    );
    vi.stubGlobal("fetch", fetcher);
    try {
      f.service.setGlobalModel({ providerId: f.provider.id, modelId: global.id });
      for (const [choice, expected] of [
        [{ mode: "default", providerId: null, modelId: null }, "global"],
        [{ mode: "custom", providerId: f.provider.id, modelId: custom.id }, "custom"],
        [{ mode: "current", providerId: null, modelId: null }, "current"],
      ] as const) {
        f.repository.removeSetting(`context.checkpoint.${f.session.id}`);
        f.sessionService.update({ sessionId: f.session.id, compactionModel: choice });
        f.service.recordResponse(f.input, { inputTokens: 17000, outputTokens: 0 });
        await f.service.prepare(f.input);
        const body = JSON.parse(String(fetcher.mock.calls.at(-1)?.[1].body));
        expect(body.model).toBe(expected);
      }
      const inherited = f.sessionService.createInWorkspace(null);
      expect(inherited.compactionModel?.mode).toBe("current");
      f.service.setGlobalModel(null);
      expect(f.service.globalModel()).toBeNull();
      expect(() =>
        f.service.setGlobalModel({ providerId: f.provider.id, modelId: "missing" }),
      ).toThrow("不存在");
      expect(() =>
        f.sessionService.update({
          sessionId: f.session.id,
          compactionModel: { mode: "custom", providerId: f.provider.id, modelId: "missing" },
        }),
      ).toThrow("不存在");
    } finally {
      f.database.close();
    }
  });

  it("uses the separate provider's protocol and credential and reports missing overrides without fallback", async () => {
    const f = fixture();
    const separate = f.repository.insertProvider({
      name: "Separate summary provider",
      baseUrl: "https://summary.invalid/v1",
      protocol: "anthropic_messages",
      authMode: "x_api_key",
      customHeaderName: null,
    });
    f.repository.insertModel({
      providerId: separate.id,
      modelId: "summary-only",
      displayName: "Summary only",
      contextWindow: 40000,
      maxOutputTokens: 2048,
      inputModalities: ["text"],
      outputModalities: ["text"],
      toolCalls: false,
      parallelToolCalls: false,
      reasoningLevels: [],
      anthropicNoneBehavior: "disabled",
    });
    const summaryModel = f.repository.getProvider(separate.id)?.models[0];
    if (!summaryModel) throw new Error("Missing fixture model");
    const fetcher = vi.fn(async (_url: string, _options: RequestInit) =>
      response("anthropic_messages", "Cross-provider summary of goals and results."),
    );
    vi.stubGlobal("fetch", fetcher);
    const key = vi.spyOn(f.providers, "getActiveApiKey").mockReturnValue("summary-fixture-key");
    try {
      f.sessionService.update({
        sessionId: f.session.id,
        compactionModel: { mode: "custom", providerId: separate.id, modelId: summaryModel.id },
      });
      f.service.recordResponse(f.input, { inputTokens: 17000, outputTokens: 0 });
      await f.service.prepare(f.input);
      expect(key).toHaveBeenCalledWith(separate.id, {
        approved: true,
        modelConfigId: summaryModel.id,
        onKeyResolved: expect.any(Function),
      });
      expect(fetcher.mock.calls[0]?.[0]).toBe("https://summary.invalid/v1/messages");
      expect(fetcher.mock.calls[0]?.[1].headers).toMatchObject({
        "x-api-key": "summary-fixture-key",
      });
      expect(JSON.parse(String(fetcher.mock.calls[0]?.[1].body)).model).toBe("summary-only");
      f.repository.removeSetting(`context.checkpoint.${f.session.id}`);
      f.repository.deleteProvider(separate.id);
      f.service.recordResponse(f.input, { inputTokens: 17000, outputTokens: 0 });
      await f.service.prepare({ ...f.input, runId: "deleted-override" });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(f.service.state(f.session.id)).toMatchObject({
        state: "failed",
        error: expect.stringContaining("不存在"),
      });
    } finally {
      f.database.close();
    }
  });

  it("preserves complete parallel tool groups and the current user instruction during long single-turn work", async () => {
    const f = fixture();
    try {
      const user = f.repository.getMessages(f.session.id).at(-1);
      if (!user) throw new Error("Missing user");
      f.repository.deleteMessagesFromSeq(f.session.id, user.seq);
      const append = (role: SessionMessage["role"], parts: MessagePart[]) =>
        f.repository.appendMessage({ sessionId: f.session.id, role, parts });
      append("assistant", [
        { type: "tool_call", name: "read_file", callId: "a", arguments: "{}", status: "pending" },
        { type: "tool_call", name: "read_file", callId: "b", arguments: "{}", status: "pending" },
      ]);
      append("tool", [{ type: "tool_result", callId: "a", output: "Evidence A", isError: false }]);
      expect(safeCompactionCut(f.repository.getMessages(f.session.id))).toBe(2);
      append("tool", [{ type: "tool_result", callId: "b", output: "Evidence B", isError: false }]);
      append("assistant", [
        { type: "tool_call", name: "read_file", callId: "c", arguments: "{}", status: "pending" },
      ]);
      append("tool", [
        { type: "tool_result", callId: "c", output: "Current evidence", isError: false },
      ]);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          response("openai_responses", "Preserve original constraints and evidence A/B."),
        ),
      );
      f.service.recordResponse(f.input, { inputTokens: 17000, outputTokens: 0 });
      const compacted = await f.service.prepare(f.input);
      const parts = compacted.flatMap((message) => message.parts);
      expect(parts.some((part) => part.type === "tool_call" && part.callId === "c")).toBe(true);
      expect(parts.some((part) => part.type === "tool_result" && part.callId === "c")).toBe(true);
      expect(parts.some((part) => part.type === "tool_result" && part.callId === "a")).toBe(false);
      expect(JSON.stringify(compacted)).toContain("Original goal");
    } finally {
      f.database.close();
    }
  });

  it("chunks oversized history for a smaller compaction model without silently truncating it", async () => {
    const f = fixture();
    const small = f.addModel("small", 5000);
    const fetcher = vi.fn(async (_url: string, _options: RequestInit) =>
      response("openai_responses", "Merged goal and all known facts."),
    );
    vi.stubGlobal("fetch", fetcher);
    try {
      f.sessionService.update({
        sessionId: f.session.id,
        compactionModel: { mode: "custom", providerId: f.provider.id, modelId: small.id },
      });
      f.service.recordResponse(f.input, { inputTokens: 17000, outputTokens: 0 });
      await f.service.prepare(f.input);
      expect(fetcher.mock.calls.length).toBeGreaterThan(1);
      for (const call of fetcher.mock.calls) {
        const body = JSON.parse(String(call[1].body));
        expect(body.model).toBe("small");
        expect(body.max_output_tokens).toBeLessThanOrEqual(small.maxOutputTokens);
      }
      expect(f.service.state(f.session.id)?.state).toBe("ready");
    } finally {
      f.database.close();
    }
  });

  it("retains originals on failure, suppresses repeat retries in one run, retries next run, and invalidates rewind summaries", async () => {
    const f = fixture();
    const fetcher = vi.fn(async () => new Response("Fixture unavailable", { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    try {
      const original = f.repository.getMessages(f.session.id);
      f.service.recordResponse(f.input, { inputTokens: 17000, outputTokens: 0 });
      expect(await f.service.prepare(f.input)).toEqual(original);
      expect(f.service.state(f.session.id)).toMatchObject({
        state: "failed",
        error: expect.stringContaining("503"),
      });
      expect(f.repository.getSetting(`context.checkpoint.${f.session.id}`)).toBeNull();
      await f.service.prepare(f.input);
      expect(fetcher).toHaveBeenCalledOnce();
      fetcher.mockImplementation(async () => response("openai_responses", "Valid short summary."));
      await f.service.prepare({ ...f.input, runId: "retry" });
      expect(f.service.state(f.session.id)?.lastCompactedAt).toBeTruthy();
      f.repository.deleteMessagesFromSeq(f.session.id, 1);
      f.append("user", "Replacement goal");
      expect(f.service.messages(f.session.id)).toHaveLength(1);
      expect(f.repository.getSetting(`context.checkpoint.${f.session.id}`)).toBeNull();
      f.repository.removeSession(f.session.id);
      expect(f.repository.getSetting(`context.view.${f.session.id}`)).toBeNull();
    } finally {
      f.database.close();
    }
  });

  it("does not save a partial summary on stop, exposes active state after reload, and deduplicates prepare calls", async () => {
    const f = fixture();
    const controller = new AbortController();
    let started!: () => void;
    const startedPromise = new Promise<void>((done) => {
      started = done;
    });
    const fetcher = vi.fn(async (_url, options: RequestInit) => {
      started();
      return await new Promise<Response>((_resolve, reject) =>
        options.signal?.addEventListener("abort", () => reject(options.signal?.reason), {
          once: true,
        }),
      );
    });
    vi.stubGlobal("fetch", fetcher);
    try {
      f.service.recordResponse(f.input, { inputTokens: 17000, outputTokens: 0 });
      const pending = f.service.prepare({ ...f.input, signal: controller.signal });
      expect(f.service.prepare(f.input)).toBe(pending);
      const failure = expect(pending).rejects.toThrow();
      await startedPromise;
      expect(f.service.state(f.session.id)?.state).toBe("compacting");
      controller.abort();
      await failure;
      expect(f.repository.getSetting(`context.checkpoint.${f.session.id}`)).toBeNull();
      expect(f.repository.getMessages(f.session.id)).toHaveLength(3);
    } finally {
      f.database.close();
    }
  });

  it("compacts further completed steps when the most recent turn is itself too large", async () => {
    const f = fixture();
    try {
      f.append("assistant", "Completed recent evidence. ".repeat(2000));
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "assistant",
        parts: [
          {
            type: "tool_call",
            name: "read_file",
            callId: "large",
            arguments: "{}",
            status: "pending",
          },
        ],
      });
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "tool",
        parts: [
          { type: "tool_result", callId: "large", output: "Latest evidence", isError: false },
        ],
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          response("openai_responses", "A compact account of all evidence and constraints."),
        ),
      );
      const compacted = await f.service.prepare(f.input);
      expect(JSON.stringify(compacted)).toContain("CURRENT_USER_INSTRUCTION");
      expect(
        compacted
          .flatMap((message) => message.parts)
          .some((part) => part.type === "tool_call" && part.callId === "large"),
      ).toBe(true);
      expect(
        compacted
          .flatMap((message) => message.parts)
          .some((part) => part.type === "tool_result" && part.callId === "large"),
      ).toBe(true);
      expect(f.service.state(f.session.id)?.usedTokens).toBeLessThan(17000);
    } finally {
      f.database.close();
    }
  });

  it("rejects empty, tool-calling and nonshrinking summaries without replacing a valid checkpoint", async () => {
    const f = fixture();
    const fetcher = vi.fn(async () => response("openai_responses", "A valid short summary."));
    vi.stubGlobal("fetch", fetcher);
    try {
      f.service.recordResponse(f.input, { inputTokens: 17000, outputTokens: 0 });
      await f.service.prepare(f.input);
      const checkpoint = f.repository.getSetting(`context.checkpoint.${f.session.id}`);
      f.append("assistant", "New real evidence. ".repeat(1500));
      f.append("user", "CURRENT_FOLLOWUP");
      for (const [index, kind] of ["empty", "tool", "huge"].entries()) {
        fetcher.mockImplementation(async () =>
          kind === "tool"
            ? new Response(
                'data: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","call_id":"forbidden","name":"run_command","arguments":"{}"}}\n\ndata: {"type":"response.completed","response":{}}\n\n',
                { headers: { "Content-Type": "text/event-stream" } },
              )
            : response(
                "openai_responses",
                kind === "empty" ? "" : "An oversized repetitive summary. ".repeat(2000),
              ),
        );
        const input = { ...f.input, runId: `failure-${index}` };
        f.service.recordResponse(input, { inputTokens: 17000, outputTokens: 0 });
        const messages = await f.service.prepare(input);
        expect(f.repository.getSetting(`context.checkpoint.${f.session.id}`)).toEqual(checkpoint);
        expect(JSON.stringify(messages)).toContain("CURRENT_FOLLOWUP");
        expect(f.service.state(f.session.id)?.state).toBe("failed");
      }
    } finally {
      f.database.close();
    }
  });

  it("does not submit an oversized unsummarizable current input and does not reuse another model's usage", async () => {
    const f = fixture();
    const fetcher = vi.fn(async () => response("openai_responses", "Short summary."));
    vi.stubGlobal("fetch", fetcher);
    try {
      f.service.recordResponse(f.input, { inputTokens: 19000, outputTokens: 100 });
      const other = f.addModel("larger", 100000);
      await f.service.prepare({ ...f.input, model: other });
      expect(fetcher).not.toHaveBeenCalled();
      f.repository.deleteMessagesFromSeq(f.session.id, 1);
      f.append("user", "Unreducible original input. ".repeat(5000));
      await expect(f.service.prepare({ ...f.input, runId: "oversized" })).rejects.toThrow("上下文");
      expect(f.repository.getSetting(`context.checkpoint.${f.session.id}`)).toBeNull();
      expect(f.service.state(f.session.id)?.state).toBe("failed");
    } finally {
      f.database.close();
    }
  });

  it("uses wire-relevant content for estimates and ignores UI-only reasoning and diff data", () => {
    const f = fixture();
    try {
      const base = f.service.messages(f.session.id);
      const before = estimateModelInputTokens({ ...f.input, messages: base });
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "assistant",
        parts: [{ type: "reasoning", text: "private reasoning ".repeat(10000) }],
      });
      expect(
        estimateModelInputTokens({ ...f.input, messages: f.service.messages(f.session.id) }),
      ).toBe(before);
      expect(
        estimateModelInputTokens({
          ...f.input,
          systemPrompt: "large system ".repeat(10000),
          messages: base,
        }),
      ).toBeGreaterThan(before);
    } finally {
      f.database.close();
    }
  });

  it("includes transient request text in the main budget without persisting the text", () => {
    const f = fixture();
    try {
      const settingKey = `context.observation.${f.session.id}`;
      f.service.recordResponse(f.input, { inputTokens: 1000, outputTokens: 0 });
      const before = (f.repository.getSetting(settingKey) as { baselineEstimate: number } | null)
        ?.baselineEstimate;
      if (before === undefined) throw new Error("Missing baseline estimate");

      const prefix = "BUDGET_PREFIX";
      const suffix = `BUDGET_SUFFIX ${"x".repeat(1200)}`;
      f.service.recordResponse(
        {
          ...f.input,
          requestContext: {
            userPrefix: prefix,
            userSuffix: suffix,
          },
        },
        { inputTokens: 1000, outputTokens: 0 },
      );
      const stored = f.repository.getSetting(settingKey) as { baselineEstimate: number } | null;
      expect(stored?.baselineEstimate).toBeGreaterThan(before + 250);
      expect(JSON.stringify(stored)).not.toContain(prefix);
      expect(JSON.stringify(stored)).not.toContain("BUDGET_SUFFIX");
    } finally {
      f.database.close();
    }
  });

  it.each(["network", "empty", "tool", "nonshrinking", "error-payload"])(
    "restarts compaction with the backup after %s, preserving the same history and the primary failure",
    async (failure) => {
      const f = fixture();
      const backup = f.addModel("backup");
      const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
        const body = JSON.parse(String(options.body));
        if (body.model === "current") {
          if (failure === "network") throw new Error("Upstream HTTP/2 stream failed");
          if (failure === "tool")
            return new Response(
              'data: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","call_id":"forbidden","name":"write_file","arguments":"{}"}}\n\ndata: {"type":"response.completed","response":{}}\n\n',
              { headers: { "Content-Type": "text/event-stream" } },
            );
          if (failure === "error-payload")
            return response(
              "openai_responses",
              '{"message":"Upstream HTTP/2 stream failed","type":"upstream_error"}',
            );
          return response(
            "openai_responses",
            failure === "empty" ? "" : "Oversized summary. ".repeat(5000),
          );
        }
        return response(
          "openai_responses",
          "Backup preserves goals, constraints and verified evidence.",
        );
      });
      vi.stubGlobal("fetch", fetcher);
      try {
        expect(() =>
          f.service.setGlobalModel({ providerId: f.provider.id, modelId: backup.id }),
        ).not.toThrow();
        f.service.setGlobalModel(null);
        f.service.setFallbackModel({ providerId: f.provider.id, modelId: backup.id });
        const original = f.repository.getMessages(f.session.id);
        f.service.recordResponse(f.input, { inputTokens: 17000, outputTokens: 0 });
        const compacted = await f.service.prepare(f.input);
        expect(fetcher).toHaveBeenCalledTimes(2);
        expect(JSON.stringify(compacted)).toContain("Backup preserves goals");
        expect(JSON.stringify(compacted)).toContain("CURRENT_USER_INSTRUCTION");
        expect(f.repository.getMessages(f.session.id)).toEqual(original);
        expect(
          f.events.some(
            (event) => event.type === "context_updated" && event.context.notice?.includes("备用"),
          ),
        ).toBe(true);
        expect(
          f.events.some(
            (event) =>
              event.type === "activity" &&
              event.activity.status === "completed" &&
              event.activity.detail.includes("主压缩模型失败"),
          ),
        ).toBe(true);
        expect(f.service.state(f.session.id)?.state).toBe("ready");
      } finally {
        f.database.close();
      }
    },
  );

  it("restarts every history chunk with the backup instead of adopting partial primary summaries", async () => {
    const f = fixture();
    const small = f.addModel("primary-small", 5000);
    const backup = f.addModel("backup-large", 40000);
    let attempts = 0;
    const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
      const body = JSON.parse(String(options.body));
      if (body.model === "primary-small") {
        if (++attempts === 1) return response("openai_responses", "PARTIAL_PRIMARY_FACTS");
        return new Response("Primary chunk failed", { status: 503 });
      }
      expect(JSON.stringify(body.input)).toContain("Original goal");
      expect(JSON.stringify(body.input)).not.toContain("PARTIAL_PRIMARY_FACTS");
      return response(
        "openai_responses",
        "A complete backup summary preserving user goals and constraints.",
      );
    });
    vi.stubGlobal("fetch", fetcher);
    try {
      f.service.setGlobalModel({ providerId: f.provider.id, modelId: small.id });
      f.service.setFallbackModel({ providerId: f.provider.id, modelId: backup.id });
      f.service.recordResponse(f.input, { inputTokens: 17000, outputTokens: 0 });
      await f.service.prepare(f.input);
      expect(attempts).toBe(2);
      expect(f.service.state(f.session.id)?.state).toBe("ready");
      expect(JSON.stringify(f.service.messages(f.session.id))).toContain("complete backup summary");
      expect(() =>
        f.service.setFallbackModel({ providerId: f.provider.id, modelId: small.id }),
      ).toThrow("相同");
      f.service.setFallbackModel(null);
      expect(f.service.fallbackModel()).toBeNull();
    } finally {
      f.database.close();
    }
  });

  it("keeps both errors when compaction fails twice and does not launch the backup on Stop", async () => {
    const f = fixture();
    const backup = f.addModel("backup");
    const fetcher = vi.fn(
      async (_url: string, options: RequestInit) =>
        new Response(
          String(options.body).includes('"model":"current"')
            ? "primary unavailable"
            : "backup unavailable",
          { status: 503 },
        ),
    );
    vi.stubGlobal("fetch", fetcher);
    try {
      f.service.setFallbackModel({ providerId: f.provider.id, modelId: backup.id });
      f.service.recordResponse(f.input, { inputTokens: 17000, outputTokens: 0 });
      const originals = f.repository.getMessages(f.session.id);
      expect(await f.service.prepare(f.input)).toEqual(originals);
      expect(f.service.state(f.session.id)?.error).toContain("primary unavailable");
      expect(f.service.state(f.session.id)?.error).toContain("backup unavailable");
      expect(recordRuntimeError).toHaveBeenCalledWith(
        "compaction.model",
        expect.any(Error),
        expect.objectContaining({
          sessionId: f.session.id,
          attempt: "primary",
          modelId: f.model.id,
        }),
        expect.any(Array),
      );
      expect(recordRuntimeError).toHaveBeenCalledWith(
        "compaction.model",
        expect.any(Error),
        expect.objectContaining({
          sessionId: f.session.id,
          attempt: "fallback",
          modelId: backup.id,
        }),
        expect.any(Array),
      );
      expect(f.repository.getSetting(`context.checkpoint.${f.session.id}`)).toBeNull();
      fetcher.mockClear();
      const stop = new AbortController();
      fetcher.mockImplementation(async () => {
        stop.abort();
        throw new Error("Stopped");
      });
      await expect(
        f.service.prepare({ ...f.input, runId: "stop", signal: stop.signal }),
      ).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledOnce();
    } finally {
      f.database.close();
    }
  });
});
