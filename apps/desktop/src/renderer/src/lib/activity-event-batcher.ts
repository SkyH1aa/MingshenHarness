import type { ActivityEvent } from "../../../shared/domain";

export const MAX_PENDING_ACTIVITY_EVENTS = 1_000;
export const HIDDEN_ACTIVITY_FLUSH_DELAY_MS = 250;

type TimerHandle = ReturnType<typeof globalThis.setTimeout>;

export interface ActivityEventBatcherHost {
  isDocumentHidden(): boolean;
  requestFrame(callback: () => void): number;
  cancelFrame(handle: number): void;
  setTimer(callback: () => void, delayMs: number): TimerHandle;
  clearTimer(handle: TimerHandle): void;
}

interface ActivityEventBatcherOptions {
  host: ActivityEventBatcherHost;
  flush: (events: ActivityEvent[]) => void;
  maxPending?: number;
  hiddenFlushDelayMs?: number;
}

function activityKey(activity: ActivityEvent): string {
  return `${activity.sessionId}\0${activity.runId}\0${activity.id}`;
}

/**
 * Coalesces activity updates without depending on animation frames while the
 * window is hidden. Reaching the pending limit flushes rather than dropping.
 */
export class ActivityEventBatcher {
  private readonly maxPending: number;
  private readonly hiddenFlushDelayMs: number;
  private pending: ActivityEvent[] = [];
  private pendingIndex = new Map<string, number>();
  private frame: number | null = null;
  private timer: TimerHandle | null = null;

  constructor(private readonly options: ActivityEventBatcherOptions) {
    this.maxPending = Math.max(1, options.maxPending ?? MAX_PENDING_ACTIVITY_EVENTS);
    this.hiddenFlushDelayMs = Math.max(
      0,
      options.hiddenFlushDelayMs ?? HIDDEN_ACTIVITY_FLUSH_DELAY_MS,
    );
  }

  enqueue(activity: ActivityEvent): void {
    const key = activityKey(activity);
    const existingIndex = this.pendingIndex.get(key);
    if (existingIndex === undefined) {
      this.pendingIndex.set(key, this.pending.length);
      this.pending.push(activity);
    } else {
      // Keep the first-seen position so a terminal update does not reorder the
      // activity timeline relative to unrelated events.
      this.pending[existingIndex] = activity;
    }

    if (activity.status !== "running" || this.pending.length >= this.maxPending) {
      this.flush();
      return;
    }
    if (this.options.host.isDocumentHidden()) {
      this.scheduleHiddenFlush();
    } else {
      this.scheduleFrame();
    }
  }

  visibilityChanged(): void {
    if (this.options.host.isDocumentHidden()) {
      this.scheduleHiddenFlush();
    } else {
      this.flush();
    }
  }

  start(): void {
    if (!this.pending.length) return;
    if (this.options.host.isDocumentHidden()) {
      this.scheduleHiddenFlush();
    } else {
      this.scheduleFrame();
    }
  }

  discardSession(sessionId: string): void {
    this.pending = this.pending.filter((activity) => activity.sessionId !== sessionId);
    this.pendingIndex.clear();
    this.pending.forEach((activity, index) => {
      this.pendingIndex.set(activityKey(activity), index);
    });
    if (!this.pending.length) this.cancelScheduledFlush();
  }

  stop(): void {
    this.cancelScheduledFlush();
  }

  private flush(): void {
    this.cancelScheduledFlush();
    if (!this.pending.length) return;
    const events = this.pending;
    this.pending = [];
    this.pendingIndex.clear();
    this.options.flush(events);
  }

  private scheduleFrame(): void {
    if (this.frame !== null) return;
    if (this.timer !== null) {
      this.options.host.clearTimer(this.timer);
      this.timer = null;
    }
    this.frame = this.options.host.requestFrame(() => {
      this.frame = null;
      this.flush();
    });
  }

  private scheduleHiddenFlush(): void {
    if (!this.pending.length) return;
    if (this.timer !== null) return;
    if (this.frame !== null) {
      this.options.host.cancelFrame(this.frame);
      this.frame = null;
    }
    this.timer = this.options.host.setTimer(() => {
      this.timer = null;
      this.flush();
    }, this.hiddenFlushDelayMs);
  }

  private cancelScheduledFlush(): void {
    if (this.frame !== null) {
      this.options.host.cancelFrame(this.frame);
      this.frame = null;
    }
    if (this.timer !== null) {
      this.options.host.clearTimer(this.timer);
      this.timer = null;
    }
  }
}
