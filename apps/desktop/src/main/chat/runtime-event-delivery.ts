import type { ChatStreamEvent } from "../../shared/domain";

export const RUNTIME_EVENT_BATCH_MAX = 512;
export const RUNTIME_EVENT_BATCH_MIN_MS = 16;
export const RUNTIME_EVENT_BATCH_MAX_MS = 33;

export function canQueueRuntimeEvent(event: ChatStreamEvent): boolean {
  return (
    event.type === "activity" ||
    event.type === "assistant_delta" ||
    event.type === "reasoning_delta"
  );
}

export interface RuntimeEventDeliveryOptions {
  persist(event: ChatStreamEvent): void;
  emit(event: ChatStreamEvent): void;
  now?(): number;
  schedule?(callback: () => void, delayMs: number): unknown;
  cancel?(handle: unknown): void;
  onError?(error: unknown): void;
}

/** Coalesces activity updates before persistence, without crossing a barrier. */
export class RuntimeEventDelivery {
  private readonly pending: ChatStreamEvent[] = [];
  private timer: unknown = null;
  private deadline: number | null = null;
  private readonly now: () => number;
  private readonly schedule: (callback: () => void, delayMs: number) => unknown;
  private readonly cancel: (handle: unknown) => void;
  private lastFlushAt: number | null = null;
  private lastBurstSize = 0;
  private failure: { cause: unknown } | null = null;

  constructor(private readonly options: RuntimeEventDeliveryOptions) {
    this.now = options.now ?? Date.now;
    this.schedule =
      options.schedule ??
      ((callback, delayMs) => {
        const timer = setTimeout(callback, delayMs);
        timer.unref?.();
        return timer;
      });
    this.cancel = options.cancel ?? ((handle) => clearTimeout(handle as NodeJS.Timeout));
  }

  enqueue(event: ChatStreamEvent): void {
    this.throwIfFailed();
    this.pending.push(event);
    if (this.pending.length >= RUNTIME_EVENT_BATCH_MAX) {
      this.flush();
      return;
    }
    this.armTimer();
  }

  enqueueBarrier(event: ChatStreamEvent): void {
    this.throwIfFailed();
    if (this.pending.length) this.flush();
    this.persistAndEmit(event);
  }

  flush(): void {
    this.throwIfFailed();
    this.clearTimer();
    const burstSize = this.pending.length;
    this.deliverPending();
    if (burstSize) {
      this.lastFlushAt = this.now();
      this.lastBurstSize = burstSize;
    }
  }

  get size(): number {
    return this.pending.length;
  }

  private armTimer(): void {
    const now = this.now();
    if (this.deadline === null) {
      const recentBurst = this.lastFlushAt !== null && now - this.lastFlushAt <= 250;
      const delay =
        recentBurst && this.lastBurstSize >= 8
          ? RUNTIME_EVENT_BATCH_MAX_MS
          : RUNTIME_EVENT_BATCH_MIN_MS;
      this.deadline = now + delay;
    }
    if (this.timer !== null) return;
    const delayMs = Math.max(0, this.deadline - now);
    this.timer = this.schedule(() => {
      this.timer = null;
      if (this.pending.length === 0) {
        this.deadline = null;
        return;
      }
      if (this.now() < (this.deadline ?? 0)) {
        this.armTimer();
        return;
      }
      try {
        this.flush();
      } catch {
        // The failure is retained and reported by persistAndEmit; timer errors cannot
        // be returned to the original enqueue caller.
      }
    }, delayMs);
  }

  private clearTimer(): void {
    if (this.timer !== null) this.cancel(this.timer);
    this.timer = null;
    this.deadline = null;
  }

  private deliverPending(): void {
    if (!this.pending.length) return;
    const batch = this.pending.splice(0, this.pending.length);
    const latestActivityById = new Map<string, Extract<ChatStreamEvent, { type: "activity" }>>();
    for (const event of batch) {
      if (event.type === "activity") {
        const { sessionId, runId, id } = event.activity;
        latestActivityById.set(JSON.stringify([sessionId, runId, id]), event);
      }
    }
    const deliveredActivityIds = new Set<string>();
    for (const event of batch) {
      if (event.type !== "activity") {
        this.persistAndEmit(event);
        continue;
      }
      const { sessionId, runId, id } = event.activity;
      const key = JSON.stringify([sessionId, runId, id]);
      if (deliveredActivityIds.has(key)) continue;
      deliveredActivityIds.add(key);
      this.persistAndEmit(latestActivityById.get(key) ?? event);
    }
  }

  private persistAndEmit(event: ChatStreamEvent): void {
    try {
      this.options.persist(event);
      this.options.emit(event);
    } catch (error) {
      this.failure = { cause: error };
      this.pending.length = 0;
      this.clearTimer();
      try {
        this.options.onError?.(error);
      } catch {
        // Diagnostics must not replace the original delivery failure.
      }
      throw error;
    }
  }

  private throwIfFailed(): void {
    if (this.failure) throw this.failure.cause;
  }
}
