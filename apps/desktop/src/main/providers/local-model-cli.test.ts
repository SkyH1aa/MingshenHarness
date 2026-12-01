import { describe, expect, it } from "vitest";
import { parseCommandCodeModels, parseDeepSeekHarnessModels } from "./local-model-cli";

describe("CommandCode local model declarations", () => {
  it("separates model-level wire and endpoint overrides and never copies credential references", () => {
    const result = parseCommandCodeModels({
      provider: {
        lab: {
          name: "Example lab",
          baseURL: "https://gateway.example/v1",
          apiKey: "$EXAMPLE_API_KEY",
          models: {
            chat: { name: "Chat", contextWindow: 64_000, maxOutput: 8000 },
            reasoning: {
              api: "openai-responses",
              baseURL: "https://second.example/v1",
              limit: { context: 128_000, output: 10_000 },
              reasoningEfforts: ["low", "max", "unsafe"],
            },
            messages: { api: "anthropic-messages", baseURL: "https://third.example/anthropic" },
          },
        },
        disabled: { enabled: false, baseURL: "https://ignore.example/v1", models: { nope: {} } },
      },
    });

    expect(result).toHaveLength(3);
    expect(result.map(({ baseUrl, protocol }) => [baseUrl, protocol])).toEqual([
      ["https://gateway.example/v1", "openai_chat_completions"],
      ["https://second.example/v1", "openai_responses"],
      ["https://third.example/anthropic/v1", "anthropic_messages"],
    ]);
    expect(result[0]?.models[0]).toMatchObject({
      modelId: "chat",
      displayName: "Chat",
      contextWindow: 64_000,
      maxOutputTokens: 8000,
      toolCalls: false,
    });
    expect(result[1]?.models[0]).toMatchObject({
      modelId: "reasoning",
      contextWindow: 128_000,
      maxOutputTokens: 10_000,
      reasoningLevels: ["low", "max"],
    });
    expect(result.every((item) => !Object.hasOwn(item, "apiKey"))).toBe(true);
    expect(JSON.stringify(result)).not.toContain("EXAMPLE_API_KEY");
  });

  it("demands reconfirmation for custom headers, unsupported addresses and unknown provider packages", () => {
    const result = parseCommandCodeModels({
      provider: {
        headers: {
          baseURL: "https://gateway.example/v1",
          headers: { Authorization: "private-header" },
          models: { "first-model": {} },
        },
        noncanonical: { baseURL: "https://gateway.example/custom", models: { second: {} } },
        unknown: {
          npm: "unknown-sdk",
          baseURL: "https://gateway.example/v1",
          models: { third: {} },
        },
        invalid: {
          api: "unknown-wire",
          baseURL: "https://gateway.example/v1",
          models: { fourth: {} },
        },
      },
    });
    expect(result).toHaveLength(3);
    for (const item of result) {
      expect(item).toMatchObject({ connectionRequired: true, baseUrl: "" });
      expect(item.apiKey).toBeUndefined();
    }
    expect(JSON.stringify(result)).not.toContain("private-header");
    expect(result[0]?.warnings.join(" ")).toContain("自定义请求头不会导入");
  });

  it("requires reconnection for nonstandard Anthropic messages endpoints without changing prefix handling", () => {
    const result = parseCommandCodeModels({
      provider: {
        gateway: {
          api: "anthropic-messages",
          models: {
            custom: { baseURL: "https://gateway.example/custom/messages" },
            standard: { baseURL: "https://gateway.example/anthropic/v1/messages" },
            prefix: { baseURL: "https://gateway.example/anthropic" },
          },
        },
      },
    });
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ baseUrl: "", connectionRequired: true });
    expect(result[0]?.models.map((model) => model.modelId)).toEqual(["custom"]);
    expect(result[1]).toMatchObject({
      baseUrl: "https://gateway.example/anthropic/v1",
      protocol: "anthropic_messages",
    });
    expect(result[1]?.connectionRequired).toBeUndefined();
    expect(result[1]?.models.map((model) => model.modelId)).toEqual(["standard", "prefix"]);
  });

  it.each([null, false, "unexpected", [], { authorization: "private" }])(
    "does not silently ignore malformed or non-empty provider and options headers (%s)",
    (headers) => {
      for (const placement of ["provider", "options"] as const) {
        const result = parseCommandCodeModels({
          provider: {
            gateway: {
              baseURL: "https://gateway.example/v1",
              ...(placement === "provider" ? { headers } : { options: { headers } }),
              models: { alpha: {} },
            },
          },
        });
        expect(result).toHaveLength(1);
        expect(result[0]).toMatchObject({ baseUrl: "", connectionRequired: true });
        expect(result[0]?.warnings.join(" ")).toContain("自定义请求头不会导入");
        expect(JSON.stringify(result)).not.toContain("private");
      }
    },
  );

  it("requires confirmation only for model-specific headers or request options and preserves both warnings", () => {
    const result = parseCommandCodeModels({
      provider: {
        gateway: {
          baseURL: "https://gateway.example/v1",
          headers: {},
          options: { headers: {} },
          models: {
            plain: { headers: {}, options: {} },
            extraHeaders: { headers: { "x-model-route": "secret-route" } },
            extraOptions: { options: { temperature: 0.2 } },
            malformed: { headers: null },
          },
        },
      },
    });
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ baseUrl: "https://gateway.example/v1" });
    expect(result[0]?.models.map((model) => model.modelId)).toEqual(["plain"]);
    expect(result[1]).toMatchObject({ baseUrl: "", connectionRequired: true });
    expect(result[1]?.models.map((model) => model.modelId)).toEqual([
      "extraHeaders",
      "extraOptions",
      "malformed",
    ]);
    expect(result[1]?.warnings.join(" ")).toContain("自定义请求头不会导入");
    expect(result[1]?.warnings.join(" ")).toContain("自定义请求参数不会迁移");
    expect(JSON.stringify(result)).not.toContain("secret-route");
  });

  it.each([null, [], { proxy: "https://another.example" }])(
    "requires confirmation for unrecognized provider options (%s)",
    (options) => {
      const result = parseCommandCodeModels({
        provider: {
          gateway: {
            baseURL: "https://gateway.example/v1",
            options,
            models: { alpha: {} },
          },
        },
      });
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ baseUrl: "", connectionRequired: true });
    },
  );

  it("honors explicit disablement and skips malformed models without erasing valid siblings", () => {
    const result = parseCommandCodeModels({
      provider: {
        local: {
          options: { baseURL: "http://127.0.0.1:8080/v1/chat/completions" },
          apiKey: false,
          models: { good: {}, malformed: "ignored", "bad-wire": { api: "invalid" } },
        },
        ignored: { disabled: true, baseURL: "https://ignore.example/v1", models: { bad: {} } },
      },
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ baseUrl: "http://127.0.0.1:8080/v1" });
    expect(result[0]?.models.map((model) => model.modelId)).toEqual(["good"]);
    expect(result[0]?.warnings.join(" ")).toContain("原接口不需要密钥");
  });

  it("bounds the total number of model declarations", () => {
    const models = Object.fromEntries(Array.from({ length: 501 }, (_, index) => [`m${index}`, {}]));
    expect(() => parseCommandCodeModels({ provider: { huge: { models } } })).toThrow(
      "LOCAL_MODEL_RESULT_LIMIT",
    );
  });

  it("redacts same-file credential and header values from metadata and requires a clean URL", () => {
    const key = ["fixture", "credential", "237b"].join("-");
    const token = ["fixture", "header", "e315"].join("-");
    const result = parseCommandCodeModels({
      provider: {
        hidden: {
          enabled: false,
          apiKey: key,
          headers: { Authorization: `Bearer ${token}` },
        },
        gateway: {
          name: `Workspace ${key}`,
          baseURL: `https://gateway.example/${key}/v1`,
          models: {
            [`model-${key}`]: {},
            good: { name: `Visible ${key} ${token}`, reasoningEfforts: ["high"] },
          },
        },
      },
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ baseUrl: "", connectionRequired: true });
    expect(result[0]?.models.map((model) => model.modelId)).toEqual(["good"]);
    expect(result[0]?.name).toContain("[已隐藏]");
    expect(result[0]?.models[0]?.displayName).toContain("[已隐藏]");
    expect(JSON.stringify(result)).not.toContain(key);
    expect(JSON.stringify(result)).not.toContain(token);
  });

  it("blocks encoded secrets in URLs and does not expose dynamic credential references", () => {
    const key = ["fixture", "credential", "81ef"].join("-");
    const encodedKey = `%${key.charCodeAt(0).toString(16)}${key.slice(1)}`;
    const command = "!fixture-command-4c3a";
    const env = "$FIXTURE_ONLY_ENV";
    const result = parseCommandCodeModels({
      provider: {
        disabled: { enabled: false, apiKey: key, headers: { command, env } },
        gateway: {
          name: `Gateway ${command} ${env}`,
          baseURL: `https://gateway.example/${encodedKey}/v1`,
          models: { good: { name: `Model ${command} ${env}` } },
        },
      },
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ baseUrl: "", connectionRequired: true });
    expect(JSON.stringify(result)).not.toContain(key);
    expect(JSON.stringify(result)).not.toContain(command);
    expect(JSON.stringify(result)).not.toContain(env);
  });

  it("rejects credential collections that exceed the bounded scan budget", () => {
    const headers = Object.fromEntries(
      Array.from({ length: 257 }, (_, index) => [`field-${index}`, `fixture-${index}`]),
    );
    expect(() => parseCommandCodeModels({ provider: { hidden: { headers } } })).toThrow(
      "LOCAL_MODEL_RESULT_LIMIT",
    );
  });
});

describe("DeepSeek Harness profile patches", () => {
  it("extracts the explicitly configured pi-ai models without assuming profile-layer routing", () => {
    const result = parseDeepSeekHarnessModels([
      {
        id: "llm-pi-ai",
        config: {
          providers: {
            private: {
              displayName: "Private gateway",
              api: "openai-responses",
              baseURL: "https://lower-priority.example/v1",
              ["api" + "Key"]: "PRIVATE_API_KEY",
              headers: { Authorization: "not-migrated" },
              defaultInput: ["text", "image"],
              models: [
                {
                  id: "m1",
                  name: "First",
                  contextWindow: 96_000,
                  maxTokens: 8000,
                  reasoningEfforts: { off: null, high: "high", max: "different-wire-name" },
                },
                { id: "image-only", input: ["image"] },
              ],
            },
          },
        },
      },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      source: "deepseek_harness",
      name: "Private gateway",
      protocol: "openai_responses",
      baseUrl: "",
      connectionRequired: true,
    });
    expect(result[0]?.models).toEqual([
      expect.objectContaining({
        modelId: "m1",
        inputModalities: ["text", "image"],
        contextWindow: 96_000,
        maxOutputTokens: 8000,
        reasoningLevels: ["off", "high"],
      }),
    ]);
    expect(result[0]?.warnings.join(" ")).toContain("未合并其他配置层");
    expect(result[0]?.apiKey).toBeUndefined();
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_API_KEY|not-migrated|lower-priority/);
  });

  it("accepts documented direct DeepSeek overrides but excludes account and unrelated plugins", () => {
    const result = parseDeepSeekHarnessModels([
      { id: "llm-deepseek-account", config: { modelOverrides: { subscription: {} } } },
      { name: "unrelated", config: { models: [{ id: "not-a-model" }] } },
      {
        id: "llm-deepseek",
        config: {
          models: [
            {
              id: "custom",
              inputModalities: ["text", "image"],
              contextWindow: 32_000,
              maxTokens: 1024,
            },
          ],
        },
      },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ protocol: "anthropic_messages", connectionRequired: true });
    expect(result[0]?.models[0]).toMatchObject({
      modelId: "custom",
      inputModalities: ["text", "image"],
    });
  });

  it("returns only explicitly named override models, never invents the installed catalog", () => {
    const result = parseDeepSeekHarnessModels([
      {
        name: "@deepseek-ai/dsh-llm-pi-ai",
        config: {
          providers: {
            anthropic: { modelOverrides: { "claude-model": { input: ["text"] } } },
            catalogOnly: {},
          },
        },
      },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]?.models.map((model) => model.modelId)).toEqual(["claude-model"]);
    expect(result[0]?.connectionRequired).toBe(true);
  });

  it("rejects oversized model lists", () => {
    const models = Array.from({ length: 501 }, (_, index) => ({ id: `m${index}` }));
    expect(() => parseDeepSeekHarnessModels([{ id: "llm-deepseek", config: { models } }])).toThrow(
      "LOCAL_MODEL_RESULT_LIMIT",
    );
  });

  it("scrubs sensitive values from all declarations in the same patch", () => {
    const key = ["fixture", "credential", "97ac"].join("-");
    const token = ["fixture", "header", "56bd"].join("-");
    const result = parseDeepSeekHarnessModels([
      { id: "unrelated", config: { apiKey: key, headers: { Authorization: `Bearer ${token}` } } },
      {
        id: "llm-pi-ai",
        config: {
          providers: {
            gateway: {
              displayName: `Gateway ${key}`,
              models: [{ id: `model-${token}` }, { id: "valid", name: `Model ${key} ${token}` }],
            },
          },
        },
      },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]?.name).toContain("[已隐藏]");
    expect(result[0]?.models.map((model) => model.modelId)).toEqual(["valid"]);
    expect(result[0]?.models[0]?.displayName).toContain("[已隐藏]");
    expect(JSON.stringify(result)).not.toContain(key);
    expect(JSON.stringify(result)).not.toContain(token);
  });

  it("rejects deeply nested credential trees rather than exposing unscanned values", () => {
    let nested: unknown = "fixture-deep-secret";
    for (let depth = 0; depth < 10; depth++) nested = { nested };
    expect(() =>
      parseDeepSeekHarnessModels([{ id: "unrelated", config: { headers: nested } }]),
    ).toThrow("LOCAL_MODEL_RESULT_LIMIT");
  });
});
