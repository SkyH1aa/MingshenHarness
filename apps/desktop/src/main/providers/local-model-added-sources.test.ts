import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LocalModelSource } from "../../shared/local-models";
import { collectLocalModelSources } from "./local-model-sources";

describe("additional local model sources", () => {
  let home: string;

  async function fixture(path: string, data: string | object): Promise<string> {
    const target = join(home, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, typeof data === "string" ? data : JSON.stringify(data));
    return target;
  }

  async function scan(sources: LocalModelSource[], env: NodeJS.ProcessEnv = {}) {
    return collectLocalModelSources({ sources }, { homeDir: home, env });
  }

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "mingshen-added-models-test-"));
  });

  afterEach(async () => {
    const scope = relative(resolve(tmpdir()), resolve(home));
    if (
      !scope ||
      scope.startsWith("..") ||
      isAbsolute(scope) ||
      !basename(home).startsWith("mingshen-added-models-test-")
    )
      throw new Error("Unsafe test cleanup path");
    await rm(home, { recursive: true, force: true });
  });

  it("scans CommandCode and DeepSeek Harness independently without executing their credentials", async () => {
    await fixture(".commandcode/providers.json", {
      provider: {
        lab: {
          name: "Sample",
          baseURL: "https://fixture.invalid/v1",
          apiKey: "!never-execute",
          models: { "command-model": {} },
        },
      },
    });
    await fixture(
      ".dsh/profiles/web/cordis.patch.yml",
      `- id: llm-pi-ai
  config:
    providers:
      lab:
        api: openai-completions
        baseURL: https://not-imported.invalid/v1
        apiKeyEnv: DO_NOT_READ
        models:
          - id: deepseek-model
`,
    );
    const result = await scan(["commandcode", "deepseek_harness"], {
      DO_NOT_READ: "synthetic-secret-not-imported",
    });
    expect(result.sources.map(({ status }) => status)).toEqual(["found", "found"]);
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[0]).toMatchObject({
      source: "commandcode",
      baseUrl: "https://fixture.invalid/v1",
      models: [{ modelId: "command-model" }],
    });
    expect(result.candidates[1]).toMatchObject({
      source: "deepseek_harness",
      baseUrl: "",
      connectionRequired: true,
      models: [{ modelId: "deepseek-model" }],
    });
    expect(JSON.stringify(result)).not.toMatch(/never-execute|synthetic-secret-not-imported/);
  });

  it("expands the official DSH_HOME tilde and reports non-static YAML as a source error", async () => {
    await fixture(
      "alternate/profiles/web/cordis.patch.yml",
      `- id: llm-pi-ai
  config:
    providers:
      sample:
        models:
          - id: expected
`,
    );
    await fixture("alternate/cordis.patch.yml", "value: !!js/function 'do not execute'\n");
    const result = await scan(["deepseek_harness"], { DSH_HOME: "~/alternate" });
    expect(result.sources[0]?.status).toBe("error");
    expect(result.candidates[0]?.models[0]?.modelId).toBe("expected");
    expect(result.candidates[0]?.connectionRequired).toBe(true);
    expect(JSON.stringify(result)).not.toContain("do not execute");
  });

  it("uses a selected file instead of silently combining the default CommandCode configuration", async () => {
    await fixture(".commandcode/providers.json", {
      provider: { default: { baseURL: "https://default.invalid/v1", models: { old: {} } } },
    });
    const chosen = await fixture("chosen.json", {
      provider: { chosen: { baseURL: "https://chosen.invalid/v1", models: { selected: {} } } },
    });
    const result = await collectLocalModelSources(
      { sources: ["commandcode"], customFiles: [{ source: "commandcode", path: chosen }] },
      { homeDir: home, env: {} },
    );
    expect(result.sources[0]?.status).toBe("found");
    expect(result.candidates.map((item) => item.models.map((model) => model.modelId))).toEqual([
      ["selected"],
    ]);
  });

  it("finds OpenCode XDG configuration only once when environment paths refer to the same file", async () => {
    const apiKey = ["fixture", "only", "42"].join("_");
    const path = await fixture("config/opencode/opencode.json", {
      provider: {
        custom: {
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: "https://example.invalid/v1", apiKey },
          models: { alias: { id: "actual-model" } },
        },
      },
    });
    const result = await scan(["opencode"], {
      XDG_CONFIG_HOME: join(home, "config"),
      OPENCODE_CONFIG_DIR: join(home, "config", "opencode"),
      OPENCODE_CONFIG: path,
    });
    expect(result.sources[0]?.status).toBe("found");
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      source: "opencode",
      baseUrl: "https://example.invalid/v1",
      apiKey,
      models: [{ modelId: "actual-model" }],
    });
  });

  it("uses both Qoder configuration directory overrides and preserves their distinct providers", async () => {
    const provider = (model: string) => ({
      providers: {
        fixture: {
          type: "openai-compatible",
          protocol: "openai",
          authType: "bearer",
          baseUrl: "https://example.invalid/v1/chat/completions",
          models: [{ model }],
        },
      },
    });
    await fixture("international/settings.json", provider("intl-model"));
    await fixture("domestic/settings.json", provider("cn-model"));
    const result = await scan(["qoder"], {
      QODER_CONFIG_DIR: join(home, "international"),
      QODERCN_CONFIG_DIR: join(home, "domestic"),
    });
    expect(result.sources[0]?.status).toBe("found");
    expect(result.candidates.map((item) => item.models[0]?.modelId)).toEqual([
      "intl-model",
      "cn-model",
    ]);
    expect(result.candidates.every((item) => item.baseUrl === "https://example.invalid/v1")).toBe(
      true,
    );
  });
});
