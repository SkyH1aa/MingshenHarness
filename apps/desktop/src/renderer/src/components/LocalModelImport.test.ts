import { describe, expect, it, vi } from "vitest";
import {
  LOCAL_MODEL_SOURCES,
  type LocalModelScanResult,
  type LocalProviderCandidate,
} from "../../../shared/local-models";
import {
  buildLocalModelImportInput,
  initialLocalModelSelection,
  LOCAL_MODEL_SOURCE_NAMES,
  localModelScanExpired,
  matchingLocalModels,
  missingLocalModelConnections,
  missingLocalModelCredentials,
  redactLocalModelError,
  sourceText,
  updateLocalModelSelection,
} from "./LocalModelImport";

vi.mock("../i18n", () => ({
  useLocale: () => "zh-CN",
  getLocale: () => "zh-CN",
  tr: (value: string) => value,
}));

const model = (modelId: string, displayName = modelId) => ({
  modelId,
  displayName,
  contextWindow: 128000,
  maxOutputTokens: 8192,
  inputModalities: ["text"] as const,
  outputModalities: ["text"] as const,
  toolCalls: true,
  parallelToolCalls: true,
  reasoningLevels: [],
});

const candidate = (overrides: Partial<LocalProviderCandidate> = {}): LocalProviderCandidate => ({
  id: "candidate-1",
  source: "codex",
  name: "Local provider",
  baseUrl: "http://127.0.0.1:9000/v1",
  protocol: "openai_responses",
  authMode: "bearer",
  origin: "local config",
  credentialAvailable: false,
  models: [model("alpha", "Alpha Model"), model("beta")].map((entry) => ({
    ...entry,
    inputModalities: [...entry.inputModalities],
    outputModalities: [...entry.outputModalities],
  })),
  warnings: [],
  ...overrides,
});

describe("local model import selection", () => {
  it("provides a display name for every supported source", () => {
    expect(Object.keys(LOCAL_MODEL_SOURCE_NAMES).sort()).toEqual([...LOCAL_MODEL_SOURCES].sort());
    expect(LOCAL_MODEL_SOURCE_NAMES).toMatchObject({
      commandcode: "CommandCode",
      deepseek_harness: "DeepSeek Harness",
      opencode: "OpenCode",
      qoder: "Qoder",
    });
  });

  it("explains when a sensitive source configuration needs connection details again", () => {
    const warning = "原配置包含敏感信息，请确认并填写供应商地址、协议和 API Key。";
    expect(sourceText(warning, true)).toBe(
      "The original configuration contains sensitive information. Verify and enter the provider address, protocol and API key.",
    );
    expect(sourceText(warning, false)).toBe(warning);
  });

  it("filters by multiple terms across provider and model while retaining model IDs", () => {
    expect(matchingLocalModels(candidate(), " CODEX alpha ")).toEqual(["alpha"]);
    expect(matchingLocalModels(candidate(), "local MODEL")).toEqual(["alpha"]);
    expect(matchingLocalModels(candidate(), "no match")).toEqual([]);
    expect(matchingLocalModels(candidate(), "")).toEqual(["alpha", "beta"]);
  });

  it("changes only matching choices, preserving hidden and other provider selections", () => {
    const initial = { "candidate-1": ["alpha", "beta"], other: ["third"] };
    const next = updateLocalModelSelection(initial, "candidate-1", ["alpha"], false);
    expect(next).toEqual({ "candidate-1": ["beta"], other: ["third"] });
    expect(updateLocalModelSelection(next, "candidate-1", ["alpha", "beta"], true)).toEqual({
      "candidate-1": ["beta", "alpha"],
      other: ["third"],
    });
    expect(initial["candidate-1"]).toEqual(["alpha", "beta"]);
  });

  it("builds an import only from known selected models, without unrelated credentials", () => {
    const second = candidate({
      id: "candidate-2",
      credentialAvailable: true,
      models: candidate().models.slice(0, 1),
    });
    const scan: LocalModelScanResult = {
      scanId: "scan-1",
      expiresAt: "2026-12-01T00:00:00Z",
      candidates: [candidate(), second],
      sources: [],
    };
    expect(
      buildLocalModelImportInput(
        scan,
        { "candidate-1": ["beta", "unknown"], "candidate-2": [] },
        { "candidate-1": "  Chosen name " },
        { "candidate-1": "  private-key ", "candidate-2": "unused" },
      ),
    ).toEqual({
      scanId: "scan-1",
      selections: [
        {
          candidateId: "candidate-1",
          modelIds: ["beta"],
          name: "Chosen name",
          apiKey: "private-key",
        },
      ],
    });
  });

  it("requires a credential only for selected candidates that lack one", () => {
    const first = candidate();
    const second = candidate({ id: "candidate-2", credentialAvailable: true });
    expect(
      missingLocalModelCredentials(
        [first, second],
        { "candidate-1": ["alpha"], "candidate-2": ["alpha"] },
        {},
      ),
    ).toEqual([first]);
    expect(
      missingLocalModelCredentials(
        [first, second],
        { "candidate-1": ["alpha"] },
        { "candidate-1": "  " },
      ),
    ).toEqual([first]);
    expect(
      missingLocalModelCredentials(
        [first, second],
        { "candidate-1": ["alpha"] },
        { "candidate-1": "key" },
      ),
    ).toEqual([]);
    expect(missingLocalModelCredentials([first], {}, {})).toEqual([]);
  });

  it("requires explicit selection, URL and protocol for cache-only candidates", () => {
    const ordinary = candidate();
    const cache = candidate({ id: "cache", source: "trae", baseUrl: "", connectionRequired: true });
    const selected = initialLocalModelSelection([ordinary, cache]);
    expect(selected).toEqual({ "candidate-1": ["alpha", "beta"], cache: [] });
    expect(missingLocalModelConnections([ordinary, cache], selected, {})).toEqual([]);
    const chosen = { ...selected, cache: ["beta"] };
    expect(missingLocalModelConnections([ordinary, cache], chosen, {})).toEqual([cache]);
    expect(
      missingLocalModelConnections([ordinary, cache], chosen, {
        cache: { baseUrl: "http://127.0.0.1:1234/v1", protocol: "" },
      }),
    ).toEqual([cache]);
    const connections = {
      cache: {
        baseUrl: " http://127.0.0.1:1234/v1 ",
        protocol: "openai_chat_completions" as const,
      },
      "candidate-1": { baseUrl: "https://ignored/v1", protocol: "openai_responses" as const },
    };
    expect(missingLocalModelConnections([ordinary, cache], chosen, connections)).toEqual([]);
    const scan: LocalModelScanResult = {
      scanId: "scan",
      expiresAt: "2026-12-01T00:00:00Z",
      candidates: [ordinary, cache],
      sources: [],
    };
    expect(buildLocalModelImportInput(scan, chosen, {}, {}, connections).selections).toEqual([
      { candidateId: "candidate-1", modelIds: ["alpha", "beta"] },
      {
        candidateId: "cache",
        modelIds: ["beta"],
        baseUrl: "http://127.0.0.1:1234/v1",
        protocol: "openai_chat_completions",
      },
    ]);
  });

  it("treats expiry and malformed timestamps as stale", () => {
    const now = Date.parse("2026-11-28T00:00:00Z");
    expect(localModelScanExpired("2026-11-28T00:00:01Z", now)).toBe(false);
    expect(localModelScanExpired("2026-11-28T00:00:00Z", now)).toBe(true);
    expect(localModelScanExpired("invalid", now)).toBe(true);
  });

  it("redacts both entered and trimmed keys from errors", () => {
    expect(
      redactLocalModelError(new Error("request failed with example-secret"), [
        "  example-secret  ",
      ]),
    ).toBe("request failed with [redacted]");
  });
});
