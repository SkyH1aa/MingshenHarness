import { describe, expect, it } from "vitest";
import { parseOpenCodeModels, parseQoderModels } from "./local-model-extra-ide";

const DEMO_KEY = ["demo", "credential", "0001"].join("-");

describe("OpenCode local model declarations", () => {
  it("maps explicit V1 interfaces and uses the upstream model ID instead of its alias", () => {
    const result = parseOpenCodeModels({
      provider: {
        vendor: {
          name: "Vendor",
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: "https://example.invalid/v1", apiKey: DEMO_KEY },
          models: {
            alias: {
              id: "real-model-id",
              name: "Model",
              limit: { context: 64_000, output: 8192 },
              capabilities: { tools: true, input: ["text", "image"] },
            },
            retired: { id: "old", status: "deprecated" },
            image: { id: "image-only", type: "image" },
          },
        },
      },
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      baseUrl: "https://example.invalid/v1",
      protocol: "openai_chat_completions",
      authMode: "bearer",
      apiKey: DEMO_KEY,
      models: [
        {
          modelId: "real-model-id",
          displayName: "Model",
          contextWindow: 64_000,
          maxOutputTokens: 8192,
          inputModalities: ["text", "image"],
          toolCalls: true,
        },
      ],
    });
    expect(result[0]?.warnings.join(" ")).toContain("未合并其他配置层");
  });

  it("uses V2 provider precedence and distinguishes responses and Anthropic protocols", () => {
    const result = parseOpenCodeModels({
      provider: { same: { npm: "@ai-sdk/openai-compatible", models: { old: {} } } },
      providers: {
        same: {
          package: "@opencode/ai/providers/openai/responses",
          settings: { baseURL: "https://response.invalid/v1" },
          models: { shortcut: { modelID: "upstream" } },
        },
        messages: {
          package: "@ai-sdk/anthropic",
          settings: { baseURL: "https://anthropic.invalid/v1" },
          models: { claude: {} },
        },
      },
    });
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      protocol: "openai_responses",
      models: [{ modelId: "upstream" }],
    });
    expect(result[1]).toMatchObject({ protocol: "anthropic_messages", authMode: "x_api_key" });
    expect(JSON.stringify(result)).not.toContain('"modelId":"old"');
  });

  it("asks for a connection when configuration is dynamic or cannot be mapped safely", () => {
    const provider = (options: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
      npm: "@ai-sdk/openai-compatible",
      options: { baseURL: "https://example.invalid/v1", ...options },
      models: { model: {} },
      ...extra,
    });
    const result = parseOpenCodeModels({
      provider: {
        env: provider({ apiKey: "{env:PRIVATE_KEY}" }),
        file: provider({ apiKey: "{file:/secret}" }),
        shell: provider({ apiKey: "$EXAMPLE_API_KEY" }),
        command: provider({ apiKey: "!echo unsafe-command" }),
        headers: provider({ headers: { Authorization: "private-header" } }),
        unknown: provider({}, { npm: "other-sdk" }),
        query: provider({ baseURL: "https://example.invalid/v1?token=private" }),
      },
    });
    expect(result).toHaveLength(7);
    for (const entry of result) {
      expect(entry).toMatchObject({ connectionRequired: true, baseUrl: "" });
      expect(entry.apiKey).toBeUndefined();
    }
    expect(JSON.stringify(result)).not.toMatch(
      /PRIVATE_KEY|EXAMPLE_API_KEY|unsafe-command|private-header|\/secret|token=private/,
    );
  });

  it("separates models with route overrides and hides abandoned credentials from metadata", () => {
    const result = parseOpenCodeModels({
      provider: {
        one: {
          name: "Provider sensitive-value",
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: "https://example.invalid/v1", apiKey: "sensitive-value" },
          models: {
            normal: { name: "Normal" },
            overridden: {
              name: "Secret sensitive-value",
              headers: { Authorization: "other-secret" },
            },
          },
        },
      },
    });
    expect(result).toHaveLength(2);
    expect(result[0]?.models.map((item) => item.modelId)).toEqual(["normal"]);
    expect(result[0]?.apiKey).toBe("sensitive-value");
    expect(result[1]).toMatchObject({ baseUrl: "", connectionRequired: true });
    expect(result[1]?.apiKey).toBeUndefined();
    expect(JSON.stringify(result[1])).not.toMatch(/sensitive-value|other-secret/);
  });

  it("redacts credentials from unimportable providers across other provider metadata", () => {
    const abandoned = ["discarded", "credential", "42"].join("-");
    const result = parseOpenCodeModels({
      provider: {
        unsupported: {
          npm: "unsupported-sdk",
          options: { baseURL: "https://example.invalid/v1", apiKey: abandoned },
          models: { first: {} },
        },
        supported: {
          name: `Vendor ${abandoned}`,
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: "https://example.invalid/v1" },
          models: { second: { name: `Model ${abandoned}` } },
        },
      },
    });
    expect(result).toHaveLength(2);
    expect(JSON.stringify(result)).not.toContain(abandoned);
    expect(result[1]?.name).toContain("[已隐藏]");
    expect(result[1]?.models[0]?.displayName).toContain("[已隐藏]");
  });

  it("bounds the number of models", () => {
    const models = Object.fromEntries(Array.from({ length: 501 }, (_, index) => [`m${index}`, {}]));
    expect(() => parseOpenCodeModels({ provider: { huge: { models } } })).toThrow(
      "LOCAL_MODEL_RESULT_LIMIT",
    );
  });

  it("bounds sensitive metadata scanning instead of returning partly redacted results", () => {
    const headers = Object.fromEntries(
      Array.from({ length: 257 }, (_, index) => [`x-${index}`, `v-${index}`]),
    );
    expect(() =>
      parseOpenCodeModels({
        provider: {
          fixture: {
            npm: "@ai-sdk/openai-compatible",
            options: { baseURL: "https://example.invalid/v1", headers },
            models: { model: {} },
          },
        },
      }),
    ).toThrow("LOCAL_MODEL_RESULT_LIMIT");
  });
});

describe("Qoder local custom provider declarations", () => {
  it("exposes explicit models from incomplete or Responses profiles only after connection confirmation", () => {
    const secret = "synthetic-qoder-secret";
    const result = parseQoderModels({
      providers: {
        incomplete: {
          displayName: `Fixture ${secret}`,
          protocol: "openai",
          baseUrl: "https://fixture.invalid/v1",
          apiKey: secret,
          models: [{ model: "chat-model", displayName: `Chat ${secret}` }],
        },
        responses: {
          type: "openai-compatible",
          protocol: "openai-responses",
          authType: "bearer",
          baseUrl: "https://fixture.invalid/v1",
          apiKey: "synthetic-response-secret",
          models: [{ model: "response-model" }],
        },
        missingAddress: {
          type: "openai-compatible",
          protocol: "anthropic",
          authType: "api-key",
          apiKey: "synthetic-third-secret",
          models: [{ model: "message-model" }],
        },
        account: {
          type: "subscription",
          protocol: "openai",
          models: [{ model: "account-model" }],
        },
      },
    });
    expect(result).toHaveLength(3);
    expect(result.map((item) => item.protocol)).toEqual([
      "openai_chat_completions",
      "openai_responses",
      "anthropic_messages",
    ]);
    expect(result.every((item) => item.connectionRequired && !item.baseUrl && !item.apiKey)).toBe(
      true,
    );
    expect(result[0]?.models[0]?.modelId).toBe("chat-model");
    expect(JSON.stringify(result)).not.toMatch(
      /synthetic-(qoder|response|third)-secret|account-model/,
    );
  });

  it("converts known OpenAI and Anthropic endpoint suffixes to the correct base URL", () => {
    const result = parseQoderModels({
      providers: {
        openai: {
          displayName: "Custom OpenAI",
          type: "openai-compatible",
          protocol: "openai",
          authType: "bearer",
          baseUrl: "https://example.invalid/proxy/v1/chat/completions",
          apiKey: DEMO_KEY,
          models: [
            { model: "chat", displayName: "Chat", capabilities: { tools: true, vision: true } },
          ],
        },
        anthropic: {
          type: "openai-compatible",
          protocol: "anthropic",
          authType: "api-key",
          baseUrl: "https://example.invalid/v1/messages",
          apiKey: "fixture-other-key",
          models: [{ model: "messages" }],
        },
      },
    });
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      baseUrl: "https://example.invalid/proxy/v1",
      protocol: "openai_chat_completions",
      authMode: "bearer",
      apiKey: DEMO_KEY,
      models: [{ modelId: "chat", toolCalls: true, inputModalities: ["text", "image"] }],
    });
    expect(result[1]).toMatchObject({
      baseUrl: "https://example.invalid/v1",
      protocol: "anthropic_messages",
      authMode: "x_api_key",
      apiKey: "fixture-other-key",
    });
  });

  it("does not transfer account tokens or guess undocumented endpoint and auth combinations", () => {
    const base = {
      type: "openai-compatible",
      protocol: "openai",
      authType: "bearer",
      models: [{ model: "chat" }],
    };
    const result = parseQoderModels({
      providers: {
        bare: { ...base, baseUrl: "https://example.invalid/v1", apiKey: "sensitive-key" },
        query: { ...base, baseUrl: "https://example.invalid/v1/chat/completions?key=secret" },
        mismatch: {
          ...base,
          authType: "api-key",
          baseUrl: "https://example.invalid/v1/chat/completions",
        },
        account: {
          ...base,
          baseUrl: "https://example.invalid/v1/chat/completions",
          oauth: { token: "account-secret" },
        },
        subscription: {
          ...base,
          type: "subscription",
          baseUrl: "https://example.invalid/v1/chat/completions",
        },
      },
    });
    expect(result).toHaveLength(4);
    for (const entry of result) {
      expect(entry).toMatchObject({ connectionRequired: true, baseUrl: "" });
      expect(entry.apiKey).toBeUndefined();
    }
    expect(JSON.stringify(result)).not.toMatch(/sensitive-key|account-secret|key=secret/);
  });

  it("requires confirmation for per-model overrides without breaking valid sibling models", () => {
    const result = parseQoderModels({
      providers: {
        custom: {
          type: "openai-compatible",
          protocol: "openai",
          authType: "bearer",
          baseUrl: "https://example.invalid/v1/chat/completions",
          apiKey: DEMO_KEY,
          models: [{ model: "good" }, { model: "overridden", baseUrl: "https://other.invalid" }],
        },
      },
    });
    expect(result).toHaveLength(2);
    expect(result[0]?.models.map((item) => item.modelId)).toEqual(["good"]);
    expect(result[1]).toMatchObject({
      connectionRequired: true,
      baseUrl: "",
      models: [{ modelId: "overridden" }],
    });
  });
});
