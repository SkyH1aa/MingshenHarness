import type { SessionRunState, SessionView } from "../../../shared/domain";
import { isActiveRuntimeRunStatus } from "./format";

type RunsBySession = Readonly<Record<string, SessionRunState>>;

export function isSessionRunActive(
  session: Pick<SessionView, "status" | "updatedAt">,
  run: SessionRunState | null | undefined,
  pendingQuestion = false,
): boolean {
  if (pendingQuestion || isActiveRuntimeRunStatus(run?.status)) return true;
  if (session.status !== "running" && session.status !== "waiting_approval") return false;
  return (
    !run ||
    (run.completedAt !== null && Date.parse(session.updatedAt) > Date.parse(run.completedAt))
  );
}

export function hasBusyWorkbenchSession(
  sessions: readonly Pick<SessionView, "id" | "status" | "updatedAt">[],
  runs: RunsBySession,
): boolean {
  if (Object.values(runs).some((run) => isActiveRuntimeRunStatus(run.status))) return true;
  return sessions.some((session) => isSessionRunActive(session, runs[session.id]));
}

/** Apply a catalog receipt only where no runtime event has changed the entry meanwhile. */
export function mergeRunStateReceipt(
  current: RunsBySession,
  requested: RunsBySession,
  scopedIds: ReadonlySet<string>,
  received: readonly SessionRunState[],
): Record<string, SessionRunState> {
  const next: Record<string, SessionRunState> = {};
  for (const [id, run] of Object.entries(current)) {
    if (scopedIds.has(id) || run !== requested[id]) next[id] = run;
  }
  for (const run of received) {
    const previous = current[run.sessionId];
    if (previous !== requested[run.sessionId]) continue;
    if (
      previous?.runId === run.runId &&
      !isActiveRuntimeRunStatus(previous.status) &&
      isActiveRuntimeRunStatus(run.status)
    )
      continue;
    if (!previous || Date.parse(run.startedAt) >= Date.parse(previous.startedAt))
      next[run.sessionId] = run;
  }
  return next;
}

/** Backfill one selected session without overwriting an event that arrived while loading. */
export function mergeSelectedSessionRunReceipt(
  current: RunsBySession,
  requested: RunsBySession,
  sessionId: string,
  received: SessionRunState,
): Record<string, SessionRunState> {
  if (received.sessionId !== sessionId) return { ...current };
  const scopedIds = new Set(Object.keys(current));
  scopedIds.add(sessionId);
  return mergeRunStateReceipt(current, requested, scopedIds, [received]);
}
