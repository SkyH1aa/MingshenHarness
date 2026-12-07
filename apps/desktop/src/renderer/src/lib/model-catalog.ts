import type { ModelConfig, ProviderView } from "../../../shared/domain";

const normalizeSearch = (value: string) => value.normalize("NFKC").toLowerCase();

export function filterCatalogProviders(
  providers: ProviderView[],
  query: string,
  discovered?: ReadonlyMap<string, readonly string[]>,
): ProviderView[] {
  const search = normalizeSearch(query).trim();
  if (!search) return providers;
  const terms = search.split(/\s+/);
  return providers.flatMap((provider) => {
    const name = normalizeSearch(provider.name);
    const modelTerms = terms.filter((term) => !name.includes(term));
    if (!modelTerms.length) return [provider];
    const models = provider.models.filter((model) => {
      const fields = `${normalizeSearch(model.displayName)}\n${normalizeSearch(model.modelId)}`;
      return modelTerms.every((term) => fields.includes(term));
    });
    const hasDiscoveredMatch = discovered
      ?.get(provider.id)
      ?.some((id) => includesTerms(id, modelTerms));
    return models.length || hasDiscoveredMatch ? [{ ...provider, models }] : [];
  });
}

function includesTerms(id: string, terms: string[]) {
  const field = normalizeSearch(id);
  return terms.every((term) => field.includes(term));
}

export function filterDiscoveredModels(ids: string[], providerName: string, query: string) {
  if (!query.trim()) return ids;
  const name = normalizeSearch(providerName);
  const terms = normalizeSearch(query)
    .trim()
    .split(/\s+/)
    .filter((term) => !name.includes(term));
  return terms.length ? ids.filter((id) => includesTerms(id, terms)) : ids;
}

export function orderCatalogProviders<T extends { id: string }>(
  providers: readonly T[],
  providerOrder: readonly string[],
): T[] {
  const remaining = new Map(providers.map((provider) => [provider.id, provider]));
  const ordered: T[] = [];
  for (const id of providerOrder) {
    const provider = remaining.get(id);
    if (!provider) continue;
    ordered.push(provider);
    remaining.delete(id);
  }
  return [...ordered, ...remaining.values()];
}

export function starredCatalogModels(
  providers: readonly ProviderView[],
  starredModelIds: readonly string[],
): { provider: ProviderView; model: ModelConfig }[] {
  const starred = new Set(starredModelIds);
  return providers.flatMap((provider) =>
    provider.models.filter((model) => starred.has(model.id)).map((model) => ({ provider, model })),
  );
}

export function catalogMoveBefore(
  providerIds: readonly string[],
  sourceId: string,
  targetId: string,
  position: "before" | "after",
): string | null | undefined {
  const remaining = providerIds.filter((id) => id !== sourceId);
  const target = remaining.indexOf(targetId);
  if (!providerIds.includes(sourceId) || target < 0) return undefined;
  const beforeId = remaining[target + (position === "after" ? 1 : 0)] ?? null;
  const source = providerIds.indexOf(sourceId);
  return (providerIds[source + 1] ?? null) === beforeId ? undefined : beforeId;
}

export function starredModelLabel(modelId: string, providerName: string, locale: string): string {
  return locale === "en" ? `${modelId} (${providerName})` : `${modelId}\uFF08${providerName}\uFF09`;
}
