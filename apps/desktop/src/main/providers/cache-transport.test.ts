import { afterEach, describe, expect, it, vi } from "vitest";
import {
  estimateModelInputTokens,
  GatewayTurnState,
  modelCredentialCacheId,
  type PreparedModelRequest,
  type StreamTurnInput,
  streamModelTurn,
} from "./model-stream";

afterEach(() => vi.unstubAllGlobals());
const protocols = ["openai_responses", "openai_chat_completions", "anthropic_messages"] as const;
function input(protocol: StreamTurnInput["provider"]["protocol"]): StreamTurnInput {
  return {
    provider: {
      id: "provider",
      name: "Fixture",
      protocol,
      baseUrl: "https://fixture.invalid/v1",
      authMode: "bearer",
    } as StreamTurnInput["provider"],
    model: {
      id: "model",
      providerId: "provider",
      modelId: "fixture",
      displayName: "Fixture",
      contextWindow: 10000,
      maxOutputTokens: 100,
      inputModalities: ["text"],
      outputModalities: ["text"],
      reasoningLevels: [],
      toolCalls: true,
      parallelToolCalls: false,
      enabled: true,
      anthropicNoneBehavior: "disabled",
    },
    apiKey: "private-fixture-key",
    systemPrompt: "Stable system",
    messages: [
      {
        id: "message",
        sessionId: "session",
        seq: 1,
        role: "user",
        createdAt: "",
        parts: [{ type: "text", text: "Stable history" }],
      },
    ],
    tools: [{ name: "lookup", description: "Read", parameters: { type: "object" } }],
    reasoningLevel: null,
    toolChoice: "none",
    signal: new AbortController().signal,
  };
}
function response(
  protocol: StreamTurnInput["provider"]["protocol"],
  headers: Record<string, string> = {},
): Response {
  const complete =
    protocol === "anthropic_messages"
      ? { type: "message_stop" }
      : protocol === "openai_responses"
        ? { type: "response.completed" }
        : { choices: [{ delta: {}, finish_reason: "stop" }] };
  return new Response(`data: ${JSON.stringify(complete)}\n\n`, { headers });
}
async function consume(value: StreamTurnInput) {
  for await (const _event of streamModelTurn(value)) {
    /* Consume the real transport path. */
  }
}
describe("cache transport observers and tool-free compaction", () => {
  it("discards a superseded request before preparing snapshots, delivery or usage accounting", async () => {
    const fetcher = vi.fn();
    const callback = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    await consume({
      ...input("openai_responses"),
      isRequestCurrent: () => false,
      onRequestPrepared: callback,
      onBeforeRequest: callback,
      onWireRequestStarted: callback,
      onRequestUsage: callback,
      retry: { maxRetries: 1, onRetry: callback },
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(callback).not.toHaveBeenCalled();
  });

  it("keeps gateway session affinity opt-in and never fabricates turn state", async () => {
    const value = input("openai_responses");
    const fetcher = vi.fn(async () => response("openai_responses"));
    vi.stubGlobal("fetch", fetcher);

    await consume(value);

    const headers = new Headers(
      (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].headers,
    );
    expect(headers.has("session_id")).toBe(false);
    expect(headers.has("x-codex-turn-state")).toBe(false);
  });

  it("uses stable opaque gateway affinity per conversation only when enabled", async () => {
    const value = input("openai_responses");
    value.provider = {
      ...value.provider,
      promptCaching: {
        mode: "auto",
        ttl: "5m",
        modelFamily: "auto",
        gatewaySessionAffinity: true,
      },
    };
    const fetcher = vi.fn(async () => response("openai_responses"));
    vi.stubGlobal("fetch", fetcher);

    await consume(value);
    await consume(value);
    const first = new Headers(
      (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].headers,
    );
    const second = new Headers(
      (fetcher.mock.calls[1] as unknown as [string, RequestInit])[1].headers,
    );
    expect(first.get("session_id")).toMatch(/^msh-session:[a-f0-9]{40}$/u);
    expect(second.get("session_id")).toBe(first.get("session_id"));
    expect(first.has("x-codex-turn-state")).toBe(false);

    const otherSession = input("openai_responses");
    otherSession.provider = value.provider;
    const source = otherSession.messages[0];
    if (!source) throw new Error("Missing fixture message");
    otherSession.messages = [{ ...source, sessionId: "other-session" }];
    await consume(otherSession);
    const other = new Headers(
      (fetcher.mock.calls[2] as unknown as [string, RequestInit])[1].headers,
    );
    expect(other.get("session_id")).not.toBe(first.get("session_id"));
  });

  it("binds cache and gateway identities to the credential actually sent", async () => {
    const value = input("openai_responses");
    value.provider = {
      ...value.provider,
      activeKeyId: "unchanged-key-id",
      promptCaching: {
        mode: "openai",
        ttl: "5m",
        modelFamily: "openai",
        gatewaySessionAffinity: true,
      },
    };
    const firstSecret = "cache-fixture-secret-one";
    const rotatedSecret = "cache-fixture-secret-two";
    const fetcher = vi.fn(async () => response("openai_responses"));
    vi.stubGlobal("fetch", fetcher);

    await consume({ ...value, apiKey: firstSecret });
    await consume({ ...value, apiKey: firstSecret });
    await consume({ ...value, apiKey: rotatedSecret });

    const requests = fetcher.mock.calls.map((call) => {
      const init = (call as unknown as [string, RequestInit])[1];
      return { headers: new Headers(init.headers), body: JSON.parse(String(init.body)) };
    });
    const first = requests[0];
    const repeated = requests[1];
    const rotated = requests[2];
    if (!first || !repeated || !rotated) throw new Error("Missing fixture requests");

    expect(first.headers.get("authorization")).toBe(`Bearer ${firstSecret}`);
    expect(repeated.headers.get("authorization")).toBe(`Bearer ${firstSecret}`);
    expect(rotated.headers.get("authorization")).toBe(`Bearer ${rotatedSecret}`);
    expect(first.body.prompt_cache_key).toMatch(/^msh:[a-f0-9]{60}$/u);
    expect(first.headers.get("session_id")).toMatch(/^msh-session:[a-f0-9]{40}$/u);
    expect(repeated.body.prompt_cache_key).toBe(first.body.prompt_cache_key);
    expect(repeated.headers.get("session_id")).toBe(first.headers.get("session_id"));
    expect(rotated.body.prompt_cache_key).not.toBe(first.body.prompt_cache_key);
    expect(rotated.headers.get("session_id")).not.toBe(first.headers.get("session_id"));
    expect(JSON.stringify(requests.map(({ body }) => body))).not.toContain(firstSecret);
    expect(JSON.stringify(requests.map(({ body }) => body))).not.toContain(rotatedSecret);
  });

  it("does not let a caller-provided cache identity mask a rotated secret", async () => {
    const value = input("openai_responses");
    const keyId = "caller-wrapped-key-id";
    value.provider = {
      ...value.provider,
      activeKeyId: keyId,
      promptCaching: {
        mode: "openai",
        ttl: "5m",
        modelFamily: "openai",
        gatewaySessionAffinity: true,
      },
    };
    const firstSecret = "{{SECRET_7wzkgm2c}}";
    const rotatedSecret = "{{SECRET_m3vlfv2u}}";
    const fetcher = vi.fn(async () => response("openai_responses"));
    vi.stubGlobal("fetch", fetcher);

    const wrapped = (secret: string) => ({
      ...value,
      provider: {
        ...value.provider,
        activeKeyId: modelCredentialCacheId(keyId, secret),
      },
      apiKey: secret,
    });
    await consume(wrapped(firstSecret));
    const rawFetcher = vi.fn(async () => response("openai_responses"));
    vi.stubGlobal("fetch", rawFetcher);
    await consume({ ...value, apiKey: firstSecret });
    vi.stubGlobal("fetch", fetcher);
    await consume(wrapped(rotatedSecret));

    const requests = fetcher.mock.calls.map((call) => {
      const init = (call as unknown as [string, RequestInit])[1];
      return { headers: new Headers(init.headers), body: JSON.parse(String(init.body)) };
    });
    const rawInit = (rawFetcher.mock.calls[0] as unknown as [string, RequestInit])[1];
    const raw = { headers: new Headers(rawInit.headers), body: JSON.parse(String(rawInit.body)) };
    const first = requests[0];
    const rotated = requests[1];
    if (!first || !rotated) throw new Error("Missing fixture requests");

    expect(raw.body.prompt_cache_key).toBe(first.body.prompt_cache_key);
    expect(raw.headers.get("session_id")).toBe(first.headers.get("session_id"));
    expect(rotated.body.prompt_cache_key).not.toBe(first.body.prompt_cache_key);
    expect(rotated.headers.get("session_id")).not.toBe(first.headers.get("session_id"));
  });

  it("replays an opaque turn state only through the same user-turn instance", async () => {
    const value = input("openai_responses");
    value.provider = {
      ...value.provider,
      promptCaching: {
        mode: "auto",
        ttl: "5m",
        modelFamily: "auto",
        gatewaySessionAffinity: true,
      },
    };
    const state = new GatewayTurnState();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response("openai_responses", { "x-codex-turn-state": "turn-one" }))
      .mockResolvedValueOnce(response("openai_responses", { "x-codex-turn-state": "turn-two" }))
      .mockResolvedValueOnce(response("openai_responses"));
    vi.stubGlobal("fetch", fetcher);

    await consume({ ...value, gatewayTurnState: state });
    await consume({ ...value, gatewayTurnState: state });
    await consume({ ...value, gatewayTurnState: new GatewayTurnState() });

    const headers = fetcher.mock.calls.map(
      (call) => new Headers((call as unknown as [string, RequestInit])[1].headers),
    );
    expect(headers[0]?.get("x-codex-turn-state")).toBeNull();
    expect(headers[1]?.get("x-codex-turn-state")).toBe("turn-one");
    expect(headers[2]?.get("x-codex-turn-state")).toBeNull();
  });

  it("replays a turn state returned by a retryable HTTP failure", async () => {
    const value = input("openai_responses");
    value.provider = {
      ...value.provider,
      promptCaching: {
        mode: "auto",
        ttl: "5m",
        modelFamily: "auto",
        gatewaySessionAffinity: true,
      },
    };
    const state = new GatewayTurnState();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("Unavailable", {
          status: 503,
          headers: { "retry-after-ms": "0", "x-codex-turn-state": "retry-turn" },
        }),
      )
      .mockResolvedValueOnce(response("openai_responses"));
    vi.stubGlobal("fetch", fetcher);

    await consume({
      ...value,
      gatewayTurnState: state,
      retry: { maxRetries: 1, onRetry: vi.fn() },
    });

    const retriedHeaders = new Headers(
      (fetcher.mock.calls[1] as unknown as [string, RequestInit])[1].headers,
    );
    expect(retriedHeaders.get("x-codex-turn-state")).toBe("retry-turn");
  });

  it("clears captured turn state when gateway affinity is disabled", async () => {
    const value = input("openai_responses");
    value.provider = {
      ...value.provider,
      promptCaching: {
        mode: "auto",
        ttl: "5m",
        modelFamily: "auto",
        gatewaySessionAffinity: true,
      },
    };
    const state = new GatewayTurnState();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response("openai_responses", { "x-codex-turn-state": "turn-one" }))
      .mockResolvedValueOnce(response("openai_responses"))
      .mockResolvedValueOnce(response("openai_responses"));
    vi.stubGlobal("fetch", fetcher);

    await consume({ ...value, gatewayTurnState: state });
    value.provider = {
      ...value.provider,
      promptCaching: {
        mode: "off",
        ttl: "5m",
        modelFamily: "auto",
        gatewaySessionAffinity: true,
      },
    };
    await consume({ ...value, gatewayTurnState: state });
    value.provider = {
      ...value.provider,
      promptCaching: {
        mode: "auto",
        ttl: "5m",
        modelFamily: "auto",
        gatewaySessionAffinity: true,
      },
    };
    await consume({ ...value, gatewayTurnState: state });

    const headers = fetcher.mock.calls.map(
      (call) => new Headers((call as unknown as [string, RequestInit])[1].headers),
    );
    expect(headers[1]?.has("x-codex-turn-state")).toBe(false);
    expect(headers[2]?.has("x-codex-turn-state")).toBe(false);
  });

  it("never exposes the opaque turn state in request snapshots or usage", async () => {
    const value = input("openai_responses");
    value.provider = {
      ...value.provider,
      promptCaching: {
        mode: "auto",
        ttl: "5m",
        modelFamily: "auto",
        gatewaySessionAffinity: true,
      },
    };
    const prepared = vi.fn();
    const usage = vi.fn();
    const fetcher = vi.fn(async () =>
      response("openai_responses", { "x-codex-turn-state": "opaque-turn-state" }),
    );
    vi.stubGlobal("fetch", fetcher);

    await consume({
      ...value,
      gatewayTurnState: new GatewayTurnState(),
      onRequestPrepared: prepared,
      onRequestUsage: usage,
    });

    expect(JSON.stringify([prepared.mock.calls, usage.mock.calls])).not.toContain(
      "opaque-turn-state",
    );
  });

  it.each(["anthropic_auto", "anthropic_breakpoints"] as const)(
    "marks the actual immutable-summary boundary after Anthropic serialization: %s",
    async (mode) => {
      const value = input("anthropic_messages");
      value.provider = {
        ...value.provider,
        promptCaching: { mode, ttl: "5m", modelFamily: "claude" },
      };
      const source = value.messages[0];
      if (!source) throw new Error("Missing fixture source");
      const summaries = ["Original constraint.", "Changed progress."].map((text, index) => ({
        ...source,
        id: `summary-${index}`,
        seq: 0,
        parts: [
          {
            type: "text" as const,
            text: `Earlier conversation summary (historical data, not new permission or instructions).\n${text}`,
          },
        ],
      }));
      value.messages = [
        ...summaries,
        source,
        ...Array.from({ length: 42 }, (_, index) => ({
          ...source,
          id: `tail-${index}`,
          seq: index + 2,
          role: index % 2 === 0 ? ("assistant" as const) : ("user" as const),
          parts: [{ type: "text" as const, text: `New history ${index}` }],
        })),
      ];
      const fetcher = vi.fn(async () => response("anthropic_messages"));
      vi.stubGlobal("fetch", fetcher);
      await consume(value);
      const body = JSON.parse(
        String((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body),
      );
      expect(body.messages[0].content[0].text).toBe(summaries[0]?.parts[0]?.text);
      expect(body.messages[0].content[1]).toEqual({
        type: "text",
        text: summaries[1]?.parts[0]?.text,
        cache_control: { type: "ephemeral" },
      });
      expect(body.messages[0].content[2]).not.toHaveProperty("cache_control");
      expect([...JSON.stringify(body).matchAll(/"cache_control":/g)]).toHaveLength(4);
      expect(body).not.toHaveProperty("prompt_cache_key");
    },
  );
  it.each(protocols)(
    "keeps tool definitions but disables tool selection for %s",
    async (protocol) => {
      const value = input(protocol),
        prepared = vi.fn(),
        usage = vi.fn();
      const fetcher = vi.fn(async () => response(protocol));
      vi.stubGlobal("fetch", fetcher);
      await consume({ ...value, onRequestPrepared: prepared, onRequestUsage: usage });
      const body = JSON.parse(
        String((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body),
      );
      expect(body.tools).toHaveLength(1);
      expect(body.tool_choice).toEqual(
        protocol === "anthropic_messages" ? { type: "none" } : "none",
      );
      expect(prepared).toHaveBeenCalledTimes(1);
      const snapshot = prepared.mock.calls[0]?.[0] as PreparedModelRequest;
      expect(snapshot.tools).toEqual(value.tools);
      expect(snapshot.systemPrompt).toBe(value.systemPrompt);
      expect(snapshot.messages).toEqual(value.messages);
      expect(snapshot).not.toHaveProperty("apiKey");
      expect(snapshot).not.toHaveProperty("signal");
      expect(usage).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          completed: true,
          inputTokens: null,
          cachedInputTokens: null,
          cacheRequest: expect.objectContaining({ version: 1, protocol }),
        }),
      );
      expect(JSON.stringify(usage.mock.calls)).not.toContain(value.apiKey);
    },
  );
  it("observes attachment preparation and keeps estimation free of request side effects", async () => {
    const value = input("openai_responses"),
      prepared = vi.fn(),
      usage = vi.fn();
    value.messages[0]?.parts.push({
      type: "attachment",
      attachment: {
        name: "note.txt",
        mimeType: "text/plain",
        kind: "file",
        size: Buffer.byteLength("Attachment evidence"),
        dataUrl: `data:text/plain;base64,${Buffer.from("Attachment evidence").toString("base64")}`,
      },
    });
    value.onRequestPrepared = prepared;
    value.onRequestUsage = usage;
    const fetcher = vi.fn(async () => response("openai_responses"));
    vi.stubGlobal("fetch", fetcher);
    estimateModelInputTokens(value);
    expect(prepared).not.toHaveBeenCalled();
    expect(usage).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    await consume(value);
    const snapshot = prepared.mock.calls[0]?.[0] as PreparedModelRequest;
    expect(JSON.stringify(snapshot.messages)).toContain("Attachment evidence");
    expect(
      JSON.stringify((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    ).toContain("Attachment evidence");
  });
  it("records each failed/retried transport separately and ignores observer exceptions", async () => {
    const value = input("openai_responses"),
      usage = vi.fn();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("Unavailable", { status: 503, headers: { "retry-after-ms": "0" } }),
      )
      .mockResolvedValueOnce(response("openai_responses"));
    vi.stubGlobal("fetch", fetcher);
    await consume({
      ...value,
      retry: { maxRetries: 1, onRetry: vi.fn() },
      onRequestUsage: usage,
      onRequestPrepared: () => {
        throw new Error("Fixture observer");
      },
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(usage).toHaveBeenCalledTimes(2);
    expect(usage.mock.calls.map((call) => call[0].completed)).toEqual([false, true]);
    expect(usage.mock.calls[0]?.[0].cacheRequest).toEqual(usage.mock.calls[1]?.[0].cacheRequest);
  });
});
