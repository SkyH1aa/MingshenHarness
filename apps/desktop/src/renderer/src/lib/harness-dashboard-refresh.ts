import type { ChatStreamEvent } from "../../../shared/domain";

export const DASHBOARD_TERMINAL_REFRESH_DELAY_MS = 900;

/** ChatService emits these only after the completion and session settlement gates. */
export function dashboardUsageRefreshEvent(event: Pick<ChatStreamEvent, "type">): boolean {
  return (
    event.type === "run_completed" ||
    event.type === "run_failed" ||
    event.type === "run_interrupted"
  );
}

export interface DashboardUsageRefreshRequest<TInput> {
  input: TInput;
  silent: boolean;
}

interface RefreshRequest<TInput> extends DashboardUsageRefreshRequest<TInput> {
  id: number;
}

interface DashboardUsageRefreshControllerOptions<TInput, TResult> {
  load: (input: TInput) => Promise<TResult>;
  onStart?: (request: DashboardUsageRefreshRequest<TInput>) => void;
  onSuccess?: (result: TResult, request: DashboardUsageRefreshRequest<TInput>) => void;
  onError?: (error: unknown, request: DashboardUsageRefreshRequest<TInput>) => void;
  onIdle?: () => void;
  coalesceMs?: number;
  isHidden?: () => boolean;
  now?: () => number;
}

export class DashboardUsageRefreshController<TInput, TResult> {
  private active: RefreshRequest<TInput> | null = null;
  private pending: RefreshRequest<TInput> | null = null;
  private latestId = 0;
  private nextId = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private scheduledInput: (() => TInput) | null = null;
  private lastEventRefreshAt: number | null = null;
  private disposed = false;
  private readonly coalesceMs: number;
  private readonly isHidden: () => boolean;
  private readonly now: () => number;

  constructor(private readonly options: DashboardUsageRefreshControllerOptions<TInput, TResult>) {
    this.coalesceMs = options.coalesceMs ?? DASHBOARD_TERMINAL_REFRESH_DELAY_MS;
    this.isHidden = options.isHidden ?? (() => false);
    this.now = options.now ?? Date.now;
  }

  load(input: TInput, options: { silent?: boolean } = {}): void {
    if (this.disposed) return;
    this.cancelEventRefresh();
    this.enqueue(input, options.silent ?? false);
  }

  schedule(getInput: () => TInput): void {
    if (this.disposed) return;
    this.dirty = true;
    this.scheduledInput = getInput;
    this.latestId = ++this.nextId;
    this.pending = null;
    this.armTimer();
  }

  visibilityChanged(): void {
    this.armTimer();
  }

  cancelScheduled(): void {
    this.cancelEventRefresh();
  }

  private armTimer(): void {
    if (
      this.disposed ||
      !this.dirty ||
      this.isHidden() ||
      this.timer !== null ||
      this.scheduledInput === null
    )
      return;
    const elapsed = this.lastEventRefreshAt === null ? 0 : this.now() - this.lastEventRefreshAt;
    this.timer = setTimeout(() => this.flushScheduled(), Math.max(0, this.coalesceMs - elapsed));
  }

  dispose(): void {
    this.disposed = true;
    this.pending = null;
    this.latestId = ++this.nextId;
    this.cancelEventRefresh();
  }

  private enqueue(input: TInput, silent: boolean): void {
    if (this.disposed) return;
    const request = { id: ++this.nextId, input, silent };
    this.latestId = request.id;
    this.pending = request;
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.disposed || this.active || !this.pending) return;
    const request = this.pending;
    this.pending = null;
    this.active = request;
    let drainNext = false;
    let idle = false;
    this.options.onStart?.(request);
    try {
      const result = await this.options.load(request.input);
      if (!this.disposed && request.id === this.latestId) this.options.onSuccess?.(result, request);
    } catch (error) {
      if (!this.disposed && request.id === this.latestId) this.options.onError?.(error, request);
    } finally {
      if (this.active?.id === request.id) this.active = null;
      if (!this.disposed) {
        drainNext = this.pending !== null;
        idle = !drainNext && !this.dirty && this.scheduledInput === null;
      }
    }
    if (drainNext) void this.drain();
    else if (idle) this.options.onIdle?.();
  }

  private flushScheduled(): void {
    this.timer = null;
    if (this.disposed || this.isHidden() || !this.dirty || this.scheduledInput === null) return;
    this.dirty = false;
    this.lastEventRefreshAt = this.now();
    const getInput = this.scheduledInput;
    this.scheduledInput = null;
    this.enqueue(getInput(), true);
  }

  private cancelEventRefresh(): void {
    this.dirty = false;
    this.scheduledInput = null;
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
}
