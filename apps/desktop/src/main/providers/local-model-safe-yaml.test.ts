import { describe, expect, it } from "vitest";
import { parseStaticLocalModelYaml } from "./local-model-safe-yaml";

describe("static local model YAML", () => {
  it("parses ordinary static Cordis patch data", async () => {
    await expect(
      parseStaticLocalModelYaml(`- id: llm-pi-ai
  config:
    providers:
      test:
        api: openai-completions
        models:
          - id: model-one
            contextWindow: 32768
`),
    ).resolves.toEqual([
      {
        id: "llm-pi-ai",
        config: {
          providers: {
            test: {
              api: "openai-completions",
              models: [{ id: "model-one", contextWindow: 32768 }],
            },
          },
        },
      },
    ]);
  });

  it.each([
    "a: !!js/function 'return 1'",
    "a: !!str hello",
    "a: &shared one\nb: *shared",
    "a: one\na: two",
    "a: [broken",
  ])("rejects unsupported or ambiguous YAML: %s", async (content) => {
    await expect(parseStaticLocalModelYaml(content)).rejects.toThrow("LOCAL_MODEL_FORMAT_INVALID");
  });

  it("rejects excessive nesting without failing the caller", async () => {
    const content = `${Array.from({ length: 100 }, (_, index) => `${" ".repeat(index * 2)}x:`).join("\n")} 1`;
    await expect(parseStaticLocalModelYaml(content)).rejects.toThrow("LOCAL_MODEL_FORMAT_INVALID");
  });
});
