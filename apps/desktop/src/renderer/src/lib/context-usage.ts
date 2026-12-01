import type { ContextUsageView } from "../../../shared/domain";

export function latestContextUsage(
  current: ContextUsageView | null | undefined,
  incoming: ContextUsageView,
): ContextUsageView {
  if (!current || current.sessionId !== incoming.sessionId) return incoming;
  const currentTime = Date.parse(current.updatedAt);
  const incomingTime = Date.parse(incoming.updatedAt);
  if (
    Number.isFinite(currentTime) &&
    (!Number.isFinite(incomingTime) || incomingTime < currentTime)
  )
    return current;
  return incoming;
}

export function contextUsageFromSnapshot(
  current: ContextUsageView | null,
  incoming: ContextUsageView | null,
  sessionChanged: boolean,
): ContextUsageView | null {
  if (sessionChanged) return incoming;
  return incoming ? latestContextUsage(current, incoming) : current;
}
