import { describe, expect, it } from "vitest";
import { GatewayTurnState, type GatewayTurnStateScope } from "./gateway-turn-state";

const scope: GatewayTurnStateScope = {
  providerId: "provider-a",
  protocol: "openai_responses",
  baseUrl: "https://gateway.example/v1/",
  modelConfigId: "model-config-a",
  modelId: "gpt-5.2",
  authMode: "bearer",
  customHeaderName: null,
  apiKey: "sk-scope-a",
  sessionId: "session-a",
  cacheScope: "agent",
};

describe("GatewayTurnState", () => {
  it("captures the first valid value and ignores later replacements", () => {
    const state = new GatewayTurnState();

    expect(state.read(scope)).toBeNull();
    expect(state.observe(scope, "turn-one")).toBe("turn-one");
    expect(state.observe(scope, "turn-two")).toBe("turn-one");
    expect(state.read(scope)).toBe("turn-one");
  });

  it("keeps a fresh instance and a new user turn independent", () => {
    const first = new GatewayTurnState();
    first.observe(scope, "turn-one");

    expect(new GatewayTurnState().read(scope)).toBeNull();
    expect(first.read({ ...scope })).toBe("turn-one");
  });

  it("normalizes only the endpoint and custom-header name within a scope", () => {
    const state = new GatewayTurnState();
    state.observe(
      {
        ...scope,
        baseUrl: "https://gateway.example/v1/?route=ephemeral#fragment",
        customHeaderName: "X-API-Key",
      },
      "turn-one",
    );

    expect(
      state.read({
        ...scope,
        baseUrl: "https://gateway.example/v1",
        customHeaderName: "x-api-key",
      }),
    ).toBe("turn-one");
  });

  it.each<[string, Partial<GatewayTurnStateScope>]>([
    ["provider", { providerId: "provider-b" }],
    ["protocol", { protocol: "openai_chat_completions" }],
    ["endpoint", { baseUrl: "https://other.example/v1" }],
    ["model config", { modelConfigId: "model-config-b" }],
    ["model", { modelId: "another-model" }],
    ["auth mode", { authMode: "x_api_key" }],
    ["custom header", { customHeaderName: "x-custom-key" }],
    ["api key", { apiKey: "sk-scope-b" }],
    ["session", { sessionId: "session-b" }],
    ["cache scope", { cacheScope: "title" }],
  ])("discards state when the %s scope changes and never restores it", (_name, change) => {
    const state = new GatewayTurnState();
    state.observe(scope, "turn-one");

    expect(state.read({ ...scope, ...change })).toBeNull();
    expect(state.observe({ ...scope, ...change }, "scoped-turn")).toBe("scoped-turn");
    expect(state.read(scope)).toBeNull();
  });

  it.each([
    ["missing", null],
    ["blank", "   "],
    ["newline", "turn\nstate"],
    ["control", "turn\u0000state"],
    ["non-ascii", "turn-state-\u4e2d"],
    ["oversized", "x".repeat(8_193)],
  ])("rejects %s upstream values", (_name, candidate) => {
    const state = new GatewayTurnState();

    expect(state.observe(scope, candidate)).toBeNull();
    expect(state.read(scope)).toBeNull();
  });

  it("clears state without exposing the API key or opaque token", () => {
    const state = new GatewayTurnState();
    state.observe(scope, "opaque-turn-state");

    expect(JSON.stringify(state)).not.toContain("opaque-turn-state");
    expect(JSON.stringify(state)).not.toContain(scope.apiKey);

    state.clear();
    expect(state.read(scope)).toBeNull();
  });
});
