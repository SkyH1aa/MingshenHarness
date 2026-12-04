/*
 * Count-mode ref rendering and normalized expo easing adapted from React Bits
 * CountUp.tsx at f6ca0448b525380bf8ee724df0dbe368cf3aaaac, David Haz.
 * MIT + Commons Clause; see THIRD_PARTY_NOTICES.md. No motion dependency.
 * Only settled values from the same session/model/source may interpolate.
 */
export const CONTEXT_COUNT_DURATION_MS = 360;
export type ContextCountFormat = "percent" | "tokens";

export function contextCountText(
  value: number | null,
  format: ContextCountFormat,
  minimum = false,
): string {
  if (value === null || !Number.isFinite(value) || value < 0) return "—";
  if (format === "percent") return minimum && value === 0 ? "<1%" : `${Math.round(value)}%`;
  return `${(value / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })}K`;
}

export const countUpExpo = (progress: number): number => {
  const value = Math.min(1, Math.max(0, progress));
  return value >= 1 ? 1 : (1 - 2 ** (-10 * value)) / (1 - 2 ** -10);
};

export interface ContextCountSnapshot {
  identity: string;
  value: number | null;
  format: ContextCountFormat;
  minimum: boolean;
  running: boolean;
}

export function createContextCountDriver(environment: {
  now(): number;
  requestFrame(callback: (time: number) => void): number;
  cancelFrame(handle: number): void;
  render(text: string, state: "counting" | "settled"): void;
}) {
  let snapshot: ContextCountSnapshot | null = null;
  let allowed = false;
  let disposed = false;
  let handle = 0;
  let current: number | null = null;
  let lastStarted = -Infinity;
  const cancel = () => {
    if (handle) environment.cancelFrame(handle);
    handle = 0;
  };
  const settle = () => {
    cancel();
    if (!snapshot) return;
    current = snapshot.value;
    environment.render(
      contextCountText(snapshot.value, snapshot.format, snapshot.minimum),
      "settled",
    );
  };
  return {
    update(next: ContextCountSnapshot) {
      if (disposed) return;
      const previous = snapshot;
      snapshot = next;
      const valid = next.value !== null && Number.isFinite(next.value) && next.value >= 0;
      const unchanged =
        previous &&
        previous.identity === next.identity &&
        previous.value === next.value &&
        previous.format === next.format &&
        previous.minimum === next.minimum &&
        previous.running === next.running;
      if (unchanged) return;
      const now = environment.now();
      if (
        !allowed ||
        !valid ||
        !previous ||
        previous.identity !== next.identity ||
        previous.format !== next.format ||
        next.running ||
        current === null ||
        !Number.isFinite(current) ||
        current === next.value ||
        now - lastStarted < CONTEXT_COUNT_DURATION_MS
      ) {
        settle();
        return;
      }
      cancel();
      const from = current;
      const to = next.value;
      if (to === null) return;
      lastStarted = now;
      const draw = (time: number) => {
        handle = 0;
        if (disposed || !allowed) return;
        const progress = Math.min(1, Math.max(0, (time - now) / CONTEXT_COUNT_DURATION_MS));
        current = from + (to - from) * countUpExpo(progress);
        environment.render(
          contextCountText(progress === 1 ? to : current, next.format, next.minimum),
          progress === 1 ? "settled" : "counting",
        );
        if (progress < 1) handle = environment.requestFrame(draw);
      };
      handle = environment.requestFrame(draw);
    },
    setAllowed(value: boolean) {
      if (disposed || value === allowed) return;
      allowed = value;
      if (!value) settle();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancel();
      snapshot = null;
    },
  };
}
