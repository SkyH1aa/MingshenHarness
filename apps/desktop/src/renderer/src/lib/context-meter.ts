import type { ContextUsageView, ModelConfig, ProviderView } from "../../../shared/domain";

export function contextMeterValue(
  context: ContextUsageView | null,
  model: ModelConfig | undefined,
  provider: ProviderView | undefined,
): {
  used: number | null;
  percent: number | null;
  source: "provider" | "local" | "request" | null;
} {
  if (
    !context ||
    !model ||
    context.modelId !== model.id ||
    context.providerId !== provider?.id ||
    !Number.isFinite(context.usedTokens) ||
    context.usedTokens < 0 ||
    !Number.isFinite(model.contextWindow) ||
    model.contextWindow <= 0
  )
    return { used: null, percent: null, source: null };
  return {
    used: context.usedTokens,
    percent: Math.floor((context.usedTokens / model.contextWindow) * 100),
    source:
      context.source === "provider"
        ? "provider"
        : context.estimateScope === "local"
          ? "local"
          : "request",
  };
}
