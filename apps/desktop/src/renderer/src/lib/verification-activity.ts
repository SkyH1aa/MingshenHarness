import type { VerificationActivityView } from "../../../shared/verification-activity";

export const MAX_VERIFICATION_ACTIVITIES_PER_RUN = 32;
export const MAX_VERIFICATION_RUNS = 64;

export type VerificationActivitiesByRun = Record<string, VerificationActivityView[]>;

export function verificationRunKey(sessionId: string, runId: string): string {
  return `${sessionId}\u0000${runId}`;
}

function newerActivity(
  incoming: VerificationActivityView,
  existing: VerificationActivityView | undefined,
): boolean {
  if (!existing) return true;
  if (incoming.revision !== existing.revision) return incoming.revision > existing.revision;
  return Date.parse(incoming.updatedAt) >= Date.parse(existing.updatedAt);
}

export function mergeVerificationActivity(
  current: VerificationActivitiesByRun,
  sessionId: string,
  runId: string,
  incoming: VerificationActivityView,
): VerificationActivitiesByRun {
  if (!sessionId || !runId) return current;
  const key = verificationRunKey(sessionId, runId);
  const existing = current[key] ?? [];
  const index = existing.findIndex((activity) => activity.commandId === incoming.commandId);
  if (index !== -1 && !newerActivity(incoming, existing[index])) return current;
  const nextForRun =
    index === -1
      ? [...existing, incoming]
      : existing.map((activity) =>
          activity.commandId === incoming.commandId ? incoming : activity,
        );
  nextForRun.sort(
    (left, right) =>
      Date.parse(left.updatedAt) - Date.parse(right.updatedAt) ||
      left.commandId.localeCompare(right.commandId),
  );
  if (nextForRun.length > MAX_VERIFICATION_ACTIVITIES_PER_RUN)
    nextForRun.splice(0, nextForRun.length - MAX_VERIFICATION_ACTIVITIES_PER_RUN);

  const next: VerificationActivitiesByRun = { ...current, [key]: nextForRun };
  if (!current[key]) {
    const keys = Object.keys(next);
    for (const staleKey of keys.slice(0, Math.max(0, keys.length - MAX_VERIFICATION_RUNS)))
      delete next[staleKey];
  }
  return next;
}

export function verificationActivitiesForRun(
  current: VerificationActivitiesByRun,
  sessionId: string | null,
  runId: string | null,
): VerificationActivityView[] {
  if (!sessionId || !runId) return [];
  return current[verificationRunKey(sessionId, runId)] ?? [];
}

export function forgetVerificationSession(
  current: VerificationActivitiesByRun,
  sessionId: string,
): VerificationActivitiesByRun {
  const prefix = `${sessionId}\u0000`;
  const retained = Object.entries(current).filter(([key]) => !key.startsWith(prefix));
  return retained.length === Object.keys(current).length ? current : Object.fromEntries(retained);
}
