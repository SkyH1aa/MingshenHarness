import { describe, expect, it } from "vitest";
import type { ContextUsageView, ModelConfig, ProviderView } from "../../../shared/domain";
import { contextMeterValue } from "./context-meter";

const provider = { id: "provider-a" } as ProviderView;
const model = { id: "model-a", contextWindow: 1000 } as ModelConfig;
const context: ContextUsageView = {
  sessionId: "session-a",
  runId: "run-a",
  state: "ready",
  providerId: provider.id,
  modelId: model.id,
  usedTokens: 14240,
  contextWindow: model.contextWindow,
  source: "estimate",
  estimateScope: "local",
  lastCompactedAt: null,
  error: null,
  updatedAt: "2026-11-29T00:00:00.000Z",
};

describe("context meter source and window", () => {
  it("identifies a long-history local estimate without clipping an over-window ratio", () => {
    expect(contextMeterValue(context, model, provider)).toEqual({
      used: 14240,
      percent: 1424,
      source: "local",
    });
  });

  it("distinguishes a request estimate from provider-calibrated usage", () => {
    expect(
      contextMeterValue({ ...context, estimateScope: "request" }, model, provider).source,
    ).toBe("request");
    expect(contextMeterValue({ ...context, source: "provider" }, model, provider).source).toBe(
      "provider",
    );
  });

  it("does not display a stale or invalid value as the selected model's usage", () => {
    const empty = { used: null, percent: null, source: null };
    expect(contextMeterValue(context, { ...model, id: "other" }, provider)).toEqual(empty);
    expect(contextMeterValue(context, model, { ...provider, id: "other" })).toEqual(empty);
    expect(contextMeterValue(context, { ...model, contextWindow: 0 }, provider)).toEqual(empty);
    expect(contextMeterValue({ ...context, usedTokens: Number.NaN }, model, provider)).toEqual(
      empty,
    );
  });
});
