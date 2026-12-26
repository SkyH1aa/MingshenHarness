import { useEffect, useMemo, useState } from "react";
import type { RunSteeringState } from "../../../shared/run-steering";
import { RUNTIME_TERMINAL_STATUSES } from "../../../shared/runtime";

export function watchRunSteering(
  sessionId: string,
  publish: (state: RunSteeringState | null) => void,
  api: Pick<typeof window.mingshen, "getRunSteering" | "onRuntimeEvent"> = window.mingshen,
) {
  let active = true;
  let generation = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let current: RunSteeringState | null | undefined;
  const apply = (state: RunSteeringState | null) => {
    generation++;
    current = state;
    publish(state);
  };
  const refresh = (canRetry = true) => {
    const request = ++generation;
    void api
      .getRunSteering(sessionId)
      .then((next) => {
        if (active && request === generation) apply(next);
      })
      .catch(() => {
        if (!active || request !== generation || !canRetry) return;
        retry = setTimeout(() => {
          if (active && request === generation) refresh(false);
        }, 300);
      });
  };
  const unsubscribe = api.onRuntimeEvent((event) => {
    if (!active) return;
    if (event.type === "run_steering_updated" && event.sessionId === sessionId) {
      apply(event.state);
      return;
    }
    if (
      event.type !== "run_completed" &&
      event.type !== "run_failed" &&
      event.type !== "run_interrupted" &&
      !(event.type === "runtime_run_updated" && RUNTIME_TERMINAL_STATUSES.has(event.run.status))
    )
      return;
    if (event.sessionId !== sessionId) return;
    // Normally the close event already cleared the tray. Recover a missed
    // notification without letting an old run clear a newer run's edits.
    if (current === undefined) return refresh();
    if (!current?.accepting || current.runId !== event.runId) return;
    const messages = current.messages.filter((item) => item.status === "unapplied");
    apply(messages.length ? { ...current, accepting: false, messages } : null);
    refresh();
  });
  refresh();
  return () => {
    active = false;
    clearTimeout(retry);
    unsubscribe();
  };
}

export function useRunSteering(sessionId: string | null): RunSteeringState | null {
  const selection = useMemo(() => ({ sessionId }), [sessionId]);
  const [snapshot, setSnapshot] = useState<{
    selection: typeof selection;
    state: RunSteeringState | null;
  } | null>(null);

  useEffect(() => {
    if (!sessionId) return;
    return watchRunSteering(sessionId, (state) => setSnapshot({ selection, state }));
  }, [selection, sessionId]);

  return snapshot?.selection === selection && snapshot.state?.sessionId === sessionId
    ? snapshot.state
    : null;
}
