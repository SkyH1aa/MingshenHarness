import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LocalModelSource } from "../../shared/local-models";
import { collectLocalModelSources } from "./local-model-sources";

describe("local model source readers", () => {
  let home: string;
  const env = { FIXTURE_KEY: "synthetic-fixture-key" };

  async function fixture(path: string, contents: unknown): Promise<string> {
    const target = join(home, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, typeof contents === "string" ? contents : JSON.stringify(contents));
    return target;
  }

  async function scan(source: LocalModelSource, paths?: string[]) {
    return collectLocalModelSources(
      {
        sources: [source],
        ...(paths ? { customFiles: paths.map((path) => ({ source, path })) } : {}),
      },
      { homeDir: home, env },
    );
  }

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "mingshen-local-model-test-"));
  });

  afterEach(async () => {
    const scope = relative(resolve(tmpdir()), resolve(home));
    if (
      !scope ||
      scope.startsWith("..") ||
      isAbsolute(scope) ||
      !basename(home).startsWith("mingshen-local-model-test-")
    )
      throw new Error("Unsafe test cleanup path");
    await rm(home, { recursive: true, force: true });
  });

  it("reads Zcode's current JSONC format and prefers it over old configuration", async () => {
    await fixture(
      ".zcode/v2/provider_config.json",
      `{
      // Config may contain comments and a trailing comma.
      "config": {
        "providerConfigRules": { "providerRules": [{
          "providerId": "custom", "providerName": "Fixture", "enabled": true,
          "config": { "api": { "type": "openai-chat-completions", "baseUrl": "https://fixture.invalid/v1" },
            "access": { "type": "api-key", "apiKey": "synthetic-fixture-key" },
            "personalModelIds": ["example", "example"], }
        }] },
        "modelConfigRules": { "providerModelRules": [{ "providerId": "custom", "modelId": "example",
          "config": { "properties": { "contextWindow": 100000, "inputFormat": { "supportsImage": true } },
            "optionSpecs": { "maxOutputTokens": { "max": 8000 } } } }] }
      }
    }`,
    );
    await fixture(".zcode/v2/config.json", {
      provider: {
        old: {
          kind: "openai-compatible",
          options: { baseURL: "https://old.invalid/v1" },
          models: { old: {} },
        },
      },
    });
    const result = await scan("zcode");
    expect(result.sources[0]?.status).toBe("found");
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      name: "Fixture",
      protocol: "openai_chat_completions",
      apiKey: env.FIXTURE_KEY,
      models: [
        {
          modelId: "example",
          contextWindow: 100000,
          maxOutputTokens: 8000,
          inputModalities: ["text", "image"],
          toolCalls: false,
        },
      ],
    });
  });

  it("handles old Zcode models, skips OAuth and does not invent tool capabilities", async () => {
    const file = await fixture("old.json", {
      provider: {
        custom: {
          name: "Custom",
          kind: "anthropic",
          options: { baseURL: "https://fixture.invalid/v1" },
          models: { "one-model": { limit: { context: 64000, output: 2000 } } },
        },
      },
    });
    const result = await scan("zcode", [file]);
    expect(result.candidates[0]).toMatchObject({
      protocol: "anthropic_messages",
      authMode: "x_api_key",
      models: [{ modelId: "one-model", contextWindow: 64000, toolCalls: false }],
    });
    const oauth = await fixture("oauth.json", {
      config: {
        providerConfigRules: {
          providerRules: [
            {
              providerId: "x",
              config: {
                api: { type: "openai-responses", baseUrl: "https://fixture.invalid/v1" },
                access: { type: "oauth", apiKey: "never-import" },
                personalModelIds: ["m"],
              },
            },
          ],
        },
      },
    });
    expect((await scan("zcode", [oauth])).candidates).toEqual([]);
  });

  it("normalizes Zcode Anthropic SDK roots to the actual v1 endpoint", async () => {
    const file = await fixture("zcode-anthropic.json", {
      provider: {
        custom: {
          kind: "anthropic",
          options: { baseURL: "http://127.0.0.1:3425" },
          models: { test: {} },
        },
      },
    });
    expect((await scan("zcode", [file])).candidates[0]?.baseUrl).toBe("http://127.0.0.1:3425/v1");
  });

  it("groups WorkBuddy only by matching endpoint and API key", async () => {
    const file = await fixture("work.json", {
      models: [
        {
          id: "one",
          vendor: "Custom",
          url: "https://fixture.invalid/v1/chat/completions",
          apiKey: env.FIXTURE_KEY,
          supportsToolCall: true,
        },
        {
          id: "two",
          vendor: "Custom",
          url: "https://fixture.invalid/v1/chat/completions",
          apiKey: env.FIXTURE_KEY,
          supportsImages: true,
        },
        {
          id: "three",
          vendor: "Another",
          url: "https://fixture.invalid/v1/chat/completions",
          apiKey: "different-key",
        },
      ],
    });
    const result = await scan("workbuddy", [file]);
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[0]).toMatchObject({
      baseUrl: "https://fixture.invalid/v1",
      models: [
        { modelId: "one", toolCalls: true },
        { modelId: "two", inputModalities: ["text", "image"] },
      ],
    });
    expect(result.candidates[0]?.warnings).not.toEqual([]);
    expect(result.candidates.every((entry) => !entry.apiKey)).toBe(true);
  });

  it("reads selected Codex models and models from other profiles without reading auth.json", async () => {
    await fixture(
      ".codex/config.toml",
      `model_provider = "first"
model = "root-model"
[model_providers.first]
name = "First"
base_url = "https://first.invalid/v1"
wire_api = "responses"
env_key = "FIXTURE_KEY"
[model_providers.second]
base_url = "https://second.invalid/v1"
wire_api = "chat"
[profiles.one]
model_provider = "first"
model = "profile-one"
[profiles.two]
model_provider = "second"
model = "profile-two"
`,
    );
    await fixture(".codex/auth.json", { OPENAI_API_KEY: "never-import" });
    const result = await scan("codex");
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[0]).toMatchObject({
      apiKey: env.FIXTURE_KEY,
      protocol: "openai_responses",
      models: [{ modelId: "root-model" }, { modelId: "profile-one" }],
    });
    expect(result.candidates[1]).toMatchObject({
      protocol: "openai_chat_completions",
      models: [{ modelId: "profile-two" }],
    });
    expect(JSON.stringify(result)).not.toContain("never-import");
  });

  it.each([
    ["https://fixture.invalid", "https://fixture.invalid/v1"],
    ["https://fixture.invalid/anthropic", "https://fixture.invalid/anthropic/v1"],
    ["https://fixture.invalid/anthropic/v1", "https://fixture.invalid/anthropic/v1"],
    ["https://fixture.invalid/anthropic/v1/messages", "https://fixture.invalid/anthropic/v1"],
  ])("uses Claude SDK base URL semantics for %s", async (base, expected) => {
    const file = await fixture("claude.json", {
      env: {
        ANTHROPIC_BASE_URL: base,
        ANTHROPIC_API_KEY: env.FIXTURE_KEY,
        ANTHROPIC_AUTH_TOKEN: "never-import",
        ANTHROPIC_MODEL: "custom",
        ANTHROPIC_DEFAULT_OPUS_MODEL: "custom",
      },
    });
    const result = await scan("claude_code", [file]);
    expect(result.candidates[0]).toMatchObject({
      baseUrl: expected,
      models: [{ modelId: "custom" }],
      apiKey: env.FIXTURE_KEY,
    });
    expect(JSON.stringify(result)).not.toContain("never-import");
  });

  it("imports only direct API CodexPlusPlus profiles and picks the selected key", async () => {
    const file = await fixture("plus.json", {
      relayProfiles: [
        {
          name: "Direct",
          relayMode: "pureApi",
          protocol: "responses",
          upstreamBaseUrl: "https://fixture.invalid/v1",
          modelList: "first\nsecond",
          activeApiKeyId: "b",
          apiKeys: [
            { id: "a", apiKey: "old-key" },
            { id: "b", apiKey: env.FIXTURE_KEY },
          ],
        },
        {
          name: "Aggregated",
          relayMode: "aggregate",
          protocol: "responses",
          upstreamBaseUrl: "https://fixture.invalid/v1",
          modelList: "nope",
          apiKeys: [{ apiKey: "never-import" }],
        },
        {
          name: "Routed",
          relayMode: "pureApi",
          protocol: "responses",
          upstreamBaseUrl: "https://fixture.invalid/v1",
          modelList: "routed",
          modelRoutes: [{ model: "routed", targetRelayId: "other" }],
        },
        {
          name: "Custom headers",
          relayMode: "pureApi",
          protocol: "responses",
          upstreamBaseUrl: "https://fixture.invalid/v1",
          modelList: "headers",
          customHeaders: [{ key: "X-Required", value: "required" }],
        },
      ],
    });
    const result = await scan("codexplusplus", [file]);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      name: "Direct",
      apiKey: env.FIXTURE_KEY,
      models: [{ modelId: "first" }, { modelId: "second" }],
    });
    expect(JSON.stringify(result)).not.toContain("never-import");
    expect(result.candidates[0]?.warnings.join(" ")).toContain("不经过 CodexPlusPlus");
    expect(result.candidates[0]?.warnings.join(" ")).toContain("部分配置");
  });

  it("preserves the CodexPlusPlus pure-origin route and requires confirmation for other unmappable routes", async () => {
    const discardedKey = "fixture-abandoned-secret";
    const file = await fixture("plus-origin.json", {
      relayProfiles: [
        {
          name: "Origin",
          relayMode: "pureApi",
          protocol: "responses",
          upstreamBaseUrl: "https://fixture.invalid",
          modelList: "first",
          apiKeys: [{ id: "selected", apiKey: env.FIXTURE_KEY }],
        },
        {
          name: `Custom ${discardedKey}`,
          relayMode: "pureApi",
          protocol: "responses",
          upstreamBaseUrl: "https://fixture.invalid/custom",
          modelList: `safe-model\n${discardedKey}`,
          apiKeys: [{ apiKey: discardedKey }],
        },
        {
          name: "No automatic version",
          relayMode: "pureApi",
          protocol: "responses",
          upstreamBaseUrl: "https://fixture.invalid/#",
          modelList: "manual-model",
          apiKeys: [{ apiKey: "synthetic-other-secret" }],
        },
      ],
    });
    const result = await scan("codexplusplus", [file]);
    expect(result.sources[0]?.status).toBe("found");
    expect(result.candidates).toHaveLength(3);
    expect(result.candidates[0]).toMatchObject({
      baseUrl: "https://fixture.invalid/v1",
      apiKey: env.FIXTURE_KEY,
      protocol: "openai_responses",
      models: [{ modelId: "first" }],
    });
    expect(result.candidates[1]).toMatchObject({
      connectionRequired: true,
      baseUrl: "",
      models: [{ modelId: "safe-model" }],
    });
    expect(result.candidates[2]).toMatchObject({ connectionRequired: true, baseUrl: "" });
    expect(result.candidates[1]?.apiKey).toBeUndefined();
    expect(result.candidates[2]?.apiKey).toBeUndefined();
    expect(JSON.stringify(result)).not.toMatch(/fixture-abandoned-secret|synthetic-other-secret/);
  });

  it("distinguishes explicitly empty Qoder and CodexPlusPlus model lists from unrecognized files", async () => {
    const qoderEmpty = await fixture("qoder-empty.json", { providers: { custom: { models: [] } } });
    const plusEmpty = await fixture("plus-empty.json", { relayProfiles: [] });
    const unknown = await fixture("unknown.json", { other: [] });
    expect((await scan("qoder", [qoderEmpty])).sources[0]?.status).toBe("empty");
    expect((await scan("codexplusplus", [plusEmpty])).sources[0]?.status).toBe("empty");
    expect((await scan("qoder", [unknown])).sources[0]?.status).toBe("unsupported");
  });

  it.each([
    ["https://fixture.invalid", "https://fixture.invalid/v1"],
    ["https://fixture.invalid/anthropic", "https://fixture.invalid/anthropic/v1"],
    ["https://fixture.invalid/anthropic/v1", "https://fixture.invalid/anthropic/v1"],
    ["https://fixture.invalid/anthropic/v1/messages", "https://fixture.invalid/anthropic/v1"],
    ["https://fixture.invalid/anthropic#", null],
    ["https://fixture.invalid/custom/messages", null],
  ])("preserves CodexPlusPlus Anthropic request routing for %s", async (base, expected) => {
    const file = await fixture("plus-anthropic.json", {
      relayProfiles: [
        {
          name: "Anthropic direct",
          relayMode: "pureApi",
          protocol: "anthropic",
          upstreamBaseUrl: base,
          modelList: "custom-model",
          apiKeys: [{ apiKey: env.FIXTURE_KEY }],
        },
      ],
    });
    const result = await scan("codexplusplus", [file]);
    if (expected === null) {
      expect(result.candidates).toEqual([]);
      expect(result.sources[0]?.status).toBe("unsupported");
    } else {
      expect(result.candidates).toHaveLength(1);
      expect(result.candidates[0]).toMatchObject({
        baseUrl: expected,
        protocol: "anthropic_messages",
        authMode: "x_api_key",
        models: [{ modelId: "custom-model" }],
      });
    }
  });

  it("reports partial failures without exposing file paths or data", async () => {
    const valid = await fixture("valid.json", [
      { id: "m", url: "https://fixture.invalid/v1", apiKey: env.FIXTURE_KEY },
    ]);
    const malformed = await fixture("sensitive.json", "{ invalid synthetic-secret-data");
    const result = await scan("workbuddy", [valid, malformed]);
    expect(result.candidates).toHaveLength(1);
    expect(result.sources[0]?.status).toBe("error");
    expect(JSON.stringify(result.sources)).not.toContain(home);
    expect(JSON.stringify(result.sources)).not.toContain("synthetic-secret-data");
  });

  it("bounds the combined result and visibly reports truncation", async () => {
    const paths: string[] = [];
    for (let index = 0; index < 11; index++) {
      paths.push(
        await fixture(
          `budget-${index}.json`,
          Array.from({ length: 500 }, (_, modelIndex) => ({
            id: `m-${index}-${modelIndex}`,
            url: `https://fixture-${index}.invalid/v1`,
          })),
        ),
      );
    }
    const result = await scan("workbuddy", paths);
    expect(result.candidates.reduce((total, entry) => total + entry.models.length, 0)).toBe(5000);
    expect(result.sources[0]?.status).toBe("error");
    expect(result.candidates[0]?.warnings.join(" ")).toContain("数量上限");
  });

  it("rejects a single source that exceeds its local model budget", async () => {
    const file = await fixture(
      "too-many-models.json",
      Array.from({ length: 501 }, (_, index) => ({
        id: `m-${index}`,
        url: "https://fixture.invalid/v1",
      })),
    );
    const result = await scan("workbuddy", [file]);
    expect(result.sources[0]?.status).toBe("error");
    expect(result.candidates).toEqual([]);
  });

  it("distinguishes missing, unsupported and oversized sources", async () => {
    expect((await scan("codex")).sources[0]?.status).toBe("not_found");
    const unsupported = await fixture("unsupported.json", {});
    expect((await scan("workbuddy", [unsupported])).sources[0]?.status).toBe("unsupported");
    const large = await fixture("large.json", "x".repeat(4 * 1024 * 1024 + 1));
    expect((await scan("workbuddy", [large])).sources[0]?.status).toBe("error");
  });

  it.skipIf(process.platform === "win32")("rejects linked source files", async () => {
    const unsupported = await fixture("unsupported.json", {});
    const linked = join(home, "linked.json");
    await symlink(unsupported, linked, "file");
    expect((await scan("workbuddy", [linked])).sources[0]?.status).toBe("error");
  });

  it("reads CC Switch API configurations and all configured Codex models", async () => {
    const path = join(home, "switch.db");
    const db = new DatabaseSync(path);
    try {
      db.exec(
        "CREATE TABLE providers (id TEXT NOT NULL, app_type TEXT NOT NULL, name TEXT NOT NULL, settings_config TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', is_current INTEGER NOT NULL DEFAULT 0)",
      );
      const insert = db.prepare("INSERT INTO providers VALUES(?,?,?,?,?,?)");
      insert.run(
        "a",
        "claude",
        "Claude fixture",
        JSON.stringify({
          env: {
            ANTHROPIC_BASE_URL: "https://fixture.invalid",
            ANTHROPIC_API_KEY: env.FIXTURE_KEY,
            ANTHROPIC_MODEL: "claude-fixture",
          },
        }),
        "{}",
        0,
      );
      insert.run(
        "b",
        "workbuddy",
        "Work fixture",
        JSON.stringify({
          url: "https://work.invalid/v1/chat/completions",
          apiKey: env.FIXTURE_KEY,
          models: [{ id: "work-model" }],
        }),
        "{}",
        0,
      );
      insert.run(
        "c",
        "codex",
        "Codex fixture",
        JSON.stringify({
          auth: { OPENAI_API_KEY: env.FIXTURE_KEY },
          config:
            "model_provider = 'custom'\nmodel = 'model-a'\n[model_providers.custom]\nbase_url = 'https://codex.invalid/v1'\nwire_api = 'responses'",
          modelCatalog: { models: [{ model: "model-b", displayName: "Model B" }] },
        }),
        "{}",
        1,
      );
      insert.run(
        "d",
        "zcode",
        "Zcode fixture",
        JSON.stringify({
          provider: {
            custom: {
              kind: "openai-compatible",
              options: { baseURL: "https://zcode.invalid/v1", apiKey: env.FIXTURE_KEY },
              models: { "zcode-model": {} },
            },
          },
        }),
        "{}",
        0,
      );
    } finally {
      db.close();
    }
    const result = await scan("ccswitch", [path]);
    expect(result.sources[0]?.status).toBe("found");
    expect(result.candidates).toHaveLength(4);
    expect(
      result.candidates.map((entry) => [entry.name, entry.models.map((item) => item.modelId)]),
    ).toEqual([
      ["Claude fixture", ["claude-fixture"]],
      ["Work fixture", ["work-model"]],
      ["Codex fixture", ["model-a", "model-b"]],
      ["Zcode fixture", ["zcode-model"]],
    ]);
    expect(result.candidates.every((entry) => entry.source === "ccswitch")).toBe(true);
  });
});
