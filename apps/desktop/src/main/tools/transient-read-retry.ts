import { setTimeout as delay } from "node:timers/promises";

export type TransientReadError = "EBUSY" | "EAGAIN";

export interface SafeReadRetry {
  assertActive?(): void;
  onRetry(attempt: number, code: TransientReadError, delayMs: number): void;
}

const RETRY_DELAYS_MS = [75, 150] as const;

/** Retries only the supplied host read operation; never replays the enclosing tool or hooks. */
export async function retryTransientRead<T>(
  read: () => Promise<T>,
  signal: AbortSignal,
  retry: SafeReadRetry | undefined,
): Promise<T> {
  let attempts = 0;
  while (true) {
    signal.throwIfAborted();
    retry?.assertActive?.();
    try {
      return await read();
    } catch (error) {
      signal.throwIfAborted();
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (!retry || (code !== "EBUSY" && code !== "EAGAIN") || attempts >= RETRY_DELAYS_MS.length)
        throw error;
      const delayMs = RETRY_DELAYS_MS[attempts] as number;
      attempts++;
      retry.onRetry(attempts, code, delayMs);
      signal.throwIfAborted();
      await delay(delayMs, undefined, { signal });
    }
  }
}
