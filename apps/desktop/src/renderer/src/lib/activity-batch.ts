import type { ActivityEvent } from "../../../shared/domain";

export const MAX_RETAINED_ACTIVITIES_PER_SESSION = 500;
export type ActivitiesBySession = Record<string, ActivityEvent[]>;

export function mergeActivityEvents(
  current: ActivitiesBySession,
  events: Iterable<ActivityEvent>,
): ActivitiesBySession {
  const bySession = new Map<string, ActivityEvent[]>();
  for (const event of events) {
    const pending = bySession.get(event.sessionId) ?? [];
    pending.push(event);
    bySession.set(event.sessionId, pending);
  }
  if (!bySession.size) return current;
  const next = { ...current };
  for (const [sessionId, sessionEvents] of bySession) {
    const existing = current[sessionId] ?? [];
    const values = [...existing];
    const indexById = new Map(values.map((activity, index) => [activity.id, index]));
    for (const event of sessionEvents) {
      const index = indexById.get(event.id);
      if (index === undefined) {
        indexById.set(event.id, values.length);
        values.push(event);
      } else {
        values[index] = event;
      }
    }
    next[sessionId] =
      values.length > MAX_RETAINED_ACTIVITIES_PER_SESSION
        ? values.slice(-MAX_RETAINED_ACTIVITIES_PER_SESSION)
        : values;
  }
  return next;
}

export function resetActivitySession(
  state: ActivitiesBySession,
  sessionId: string,
): ActivitiesBySession {
  return { ...state, [sessionId]: [] };
}

export function removeActivitySession(
  state: ActivitiesBySession,
  sessionId: string,
): ActivitiesBySession {
  if (!(sessionId in state)) return state;
  const next = { ...state };
  delete next[sessionId];
  return next;
}
