export type DelegatedTaskStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface DelegatedTaskResult {
  isError: boolean;
  childSessionId?: string | null;
}

export interface DelegatedTask<Result extends DelegatedTaskResult = DelegatedTaskResult> {
  id: string;
  label: string;
  startedAt: string;
  status: DelegatedTaskStatus;
  childSessionId?: string | null;
  childRunId?: string | null;
  delivered: boolean;
  promise: Promise<Result>;
  result?: Result;
  error?: unknown;
}

export interface DelegatedTaskWaitOptions {
  taskIds?: readonly string[];
  mode?: "any" | "all";
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface DelegatedTaskWaitResult {
  readyIds: string[];
  pendingIds: string[];
  timedOut: boolean;
}

interface NewDelegatedTask<Result extends DelegatedTaskResult> {
  id: string;
  label: string;
  startedAt: string;
  promise: Promise<Result>;
  status?: "queued" | "running";
  childSessionId?: string | null;
  childRunId?: string | null;
  cancellationSignal?: AbortSignal;
}

function terminal(status: DelegatedTaskStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

/** Tracks a single parent run's delegated tasks, without adding listeners for each wait. */
export class DelegatedTaskRegistry<Result extends DelegatedTaskResult = DelegatedTaskResult> {
  private readonly tasks = new Map<string, DelegatedTask<Result>>();
  private readonly waiters = new Set<() => void>();

  get size(): number {
    return this.tasks.size;
  }

  get waiterCount(): number {
    return this.waiters.size;
  }

  get(id: string): DelegatedTask<Result> | undefined {
    return this.tasks.get(id);
  }

  values(): IterableIterator<DelegatedTask<Result>> {
    return this.tasks.values();
  }

  add(input: NewDelegatedTask<Result>): DelegatedTask<Result> {
    if (!input.id.trim()) throw new Error("A delegated task must have an ID.");
    if (this.tasks.has(input.id)) throw new Error(`Delegated task already exists: ${input.id}`);
    const task: DelegatedTask<Result> = {
      id: input.id,
      label: input.label,
      startedAt: input.startedAt,
      status: input.status ?? "queued",
      ...(input.childSessionId === undefined ? {} : { childSessionId: input.childSessionId }),
      ...(input.childRunId === undefined ? {} : { childRunId: input.childRunId }),
      delivered: false,
      promise: input.promise,
    };
    this.tasks.set(task.id, task);

    // Subscribe once per task, not once per wait. Cancellation is terminal only after cleanup settles.
    void input.promise.then(
      (result) => {
        task.result = result;
        if (result.childSessionId !== undefined) task.childSessionId = result.childSessionId;
        task.status = input.cancellationSignal?.aborted
          ? "cancelled"
          : result.isError
            ? "failed"
            : "completed";
        this.notify();
      },
      (error: unknown) => {
        task.error = error;
        task.status = input.cancellationSignal?.aborted ? "cancelled" : "failed";
        this.notify();
      },
    );
    return task;
  }

  markRunning(
    id: string,
    child: { sessionId?: string | null; runId?: string | null } = {},
  ): boolean {
    const task = this.tasks.get(id);
    if (!task || terminal(task.status)) return false;
    task.status = "running";
    if (child.sessionId !== undefined) task.childSessionId = child.sessionId;
    if (child.runId !== undefined) task.childRunId = child.runId;
    this.notify();
    return true;
  }

  /** Claim delivery synchronously; the caller owns result handling and verification scheduling. */
  claimReady(id: string): DelegatedTask<Result> | undefined {
    const task = this.tasks.get(id);
    if (!task || task.delivered || !terminal(task.status)) return undefined;
    task.delivered = true;
    this.notify();
    return task;
  }

  async wait(options: DelegatedTaskWaitOptions = {}): Promise<DelegatedTaskWaitResult> {
    const { signal, timeoutMs, mode = "all" } = options;
    if (mode !== "all" && mode !== "any") throw new Error("Invalid delegated task wait mode.");
    if (
      timeoutMs !== undefined &&
      (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 300_000)
    )
      throw new Error("Delegated task wait timeout must be an integer from 0 to 300000 ms.");
    if (options.taskIds !== undefined && !Array.isArray(options.taskIds))
      throw new Error("Delegated task IDs must be an array.");
    const ids =
      options.taskIds === undefined ? [...this.tasks.keys()] : [...new Set(options.taskIds)];
    for (const id of ids) {
      if (typeof id !== "string" || !this.tasks.has(id))
        throw new Error(`Unknown delegated task: ${String(id)}`);
    }
    signal?.throwIfAborted();

    const snapshot = (): DelegatedTaskWaitResult => {
      const readyIds: string[] = [];
      const pendingIds: string[] = [];
      for (const id of ids) {
        const task = this.tasks.get(id);
        if (!task || task.delivered) continue;
        (terminal(task.status) ? readyIds : pendingIds).push(id);
      }
      return { readyIds, pendingIds, timedOut: false };
    };
    const isSatisfied = (state: DelegatedTaskWaitResult): boolean =>
      state.pendingIds.length === 0 || (mode === "any" && state.readyIds.length > 0);
    const initial = snapshot();
    if (isSatisfied(initial)) return initial;
    if (timeoutMs === 0) return { ...initial, timedOut: true };

    return await new Promise<DelegatedTaskWaitResult>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let settled = false;
      const cleanup = () => {
        this.waiters.delete(check);
        signal?.removeEventListener("abort", onAbort);
        if (timer !== undefined) clearTimeout(timer);
      };
      const finish = (state: DelegatedTaskWaitResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(state);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(signal?.reason);
      };
      const check = () => {
        if (signal?.aborted) return onAbort();
        const state = snapshot();
        if (isSatisfied(state)) finish(state);
      };
      this.waiters.add(check);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          if (signal?.aborted) return onAbort();
          const state = snapshot();
          finish({ ...state, timedOut: !isSatisfied(state) });
        }, timeoutMs);
      }
      check();
    });
  }

  private notify(): void {
    for (const waiter of [...this.waiters]) waiter();
  }
}

export async function waitForDelegatedTasks<Result extends DelegatedTaskResult>(
  registry: DelegatedTaskRegistry<Result>,
  options: DelegatedTaskWaitOptions = {},
): Promise<DelegatedTaskWaitResult> {
  return await registry.wait(options);
}
