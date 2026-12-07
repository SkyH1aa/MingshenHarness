import {
  type GoalBudget,
  MAX_GOAL_DURATION_MS,
  MAX_GOAL_PARALLEL_AGENTS,
  MAX_GOAL_RETRIES,
  MAX_GOAL_STEPS,
  MAX_GOAL_TOKENS,
  MAX_GOAL_TOOL_CALLS,
} from "../../shared/goal";
import type { RequestUsage } from "../token-saver/usage";

export type GoalBudgetDimension = keyof GoalBudget;
export type GoalTokenMeasurement = "measured" | "unmeasured" | "skipped";
export type GoalBudgetErrorCode =
  | "GOAL_BUDGET_INVALID"
  | "GOAL_BUDGET_CLOCK_INVALID"
  | "GOAL_BUDGET_TIMER_INVALID"
  | "GOAL_BUDGET_UNMEASURED"
  | "GOAL_BUDGET_EXCEEDED";

export class GoalBudgetError extends Error {
  constructor(
    readonly code: GoalBudgetErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "GoalBudgetError";
  }
}

export class GoalBudgetExceededError extends GoalBudgetError {
  override readonly code = "GOAL_BUDGET_EXCEEDED";

  constructor(
    readonly dimension: GoalBudgetDimension,
    readonly limit: number,
    readonly observed: number,
  ) {
    super(
      "GOAL_BUDGET_EXCEEDED",
      `GOAL_BUDGET_EXCEEDED: ${dimension} limit ${limit} was exceeded (observed ${observed}).`,
    );
    this.name = "GoalBudgetExceededError";
  }
}

export class GoalBudgetUnmeasuredError extends GoalBudgetError {
  override readonly code = "GOAL_BUDGET_UNMEASURED";

  constructor(
    readonly limit: number,
    readonly unmeasuredRequests: number,
  ) {
    super(
      "GOAL_BUDGET_UNMEASURED",
      `GOAL_BUDGET_UNMEASURED: maxTokens limit ${limit} cannot be verified because ${unmeasuredRequests} provider request(s) reported no usable token usage.`,
    );
    this.name = "GoalBudgetUnmeasuredError";
  }
}

export interface GoalBudgetGuardOptions {
  now?: () => number;
  timers?: GoalBudgetTimers;
}

export interface GoalBudgetTimers {
  setTimeout: (callback: () => void, delayMs: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export interface GoalBudgetUsageSnapshot {
  startedAtMs: number;
  observedAtMs: number;
  elapsedMs: number;
  stepsUsed: number;
  toolCallsUsed: number;
  retriesUsed: number;
  activeParallelAgents: number;
  observedTokens: number;
  unmeasuredTokenRequests: number;
}

interface ParallelWaiter {
  resolve: (release: () => void) => void;
  reject: (reason: unknown) => void;
  signal?: AbortSignal | undefined;
  onAbort?: (() => void) | undefined;
}

type IntegerBudgetField = GoalBudgetDimension;

const MAX_TIMEOUT_DELAY_MS = 2_147_483_647;

const BUDGET_LIMITS = [
  ["maxSteps", MAX_GOAL_STEPS],
  ["maxToolCalls", MAX_GOAL_TOOL_CALLS],
  ["maxRetries", MAX_GOAL_RETRIES],
  ["maxDurationMs", MAX_GOAL_DURATION_MS],
  ["maxParallelAgents", MAX_GOAL_PARALLEL_AGENTS],
  ["maxTokens", MAX_GOAL_TOKENS],
] as const satisfies ReadonlyArray<readonly [IntegerBudgetField, number]>;

const ZERO_ALLOWED_BUDGET_FIELDS = new Set<IntegerBudgetField>(["maxRetries", "maxParallelAgents"]);

const DEFAULT_TIMERS: GoalBudgetTimers = {
  setTimeout: (callback, delayMs) => {
    const handle = setTimeout(callback, delayMs);
    (handle as { unref?: () => void }).unref?.();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function invalidBudget(field: string, message: string): never {
  throw new GoalBudgetError("GOAL_BUDGET_INVALID", `${field} ${message}`);
}

function normalizeBudget(input: GoalBudget): GoalBudget {
  if (!input || typeof input !== "object" || Array.isArray(input))
    invalidBudget("Goal budget", "must be an object.");

  const normalized = {} as GoalBudget;
  for (const [field, maximum] of BUDGET_LIMITS) {
    const value = input[field];
    const minimum = ZERO_ALLOWED_BUDGET_FIELDS.has(field) ? 0 : 1;
    if (
      value !== null &&
      (typeof value !== "number" ||
        !Number.isSafeInteger(value) ||
        value < minimum ||
        value > maximum)
    )
      invalidBudget(
        field,
        `must be null or a ${minimum === 0 ? "non-negative" : "positive"} safe integer no greater than ${maximum}.`,
      );
    normalized[field] = value;
  }
  return Object.freeze(normalized);
}

function validTokenCount(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function assertPositiveCount(count: number): void {
  if (!Number.isSafeInteger(count) || count < 1)
    throw new RangeError("Goal budget reservations require a positive integer count.");
}

/**
 * Process-local accounting for one Goal-bound runtime run. The limits are
 * cloned at construction so later Goal edits cannot change an active run.
 */
export class GoalBudgetGuard {
  private readonly budget: Readonly<GoalBudget>;
  private readonly now: () => number;
  private readonly timers: GoalBudgetTimers;
  private readonly startedAtMs: number;
  private readonly deadlineAtMs: number | null;
  private readonly deadlineController: AbortController | null;
  private lastObservedAtMs: number | undefined;
  private clockInvalid = false;
  private deadlineFailure: GoalBudgetError | null = null;
  private deadlineTimerHandle: unknown;
  private deadlineTimerScheduled = false;
  private closed = false;
  private consumedSteps = 0;
  private consumedToolCalls = 0;
  private consumedRetries = 0;
  private observedTokens = 0;
  private unmeasuredTokenRequests = 0;
  private activeParallelAgents = 0;
  private readonly parallelWaiters: ParallelWaiter[] = [];

  constructor(budget: GoalBudget, options: GoalBudgetGuardOptions = {}) {
    this.budget = normalizeBudget(budget);
    if (options.now !== undefined && typeof options.now !== "function")
      throw new GoalBudgetError(
        "GOAL_BUDGET_CLOCK_INVALID",
        "Goal budget clock must be a function.",
      );
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? DEFAULT_TIMERS;
    if (
      (options.timers !== undefined &&
        (typeof options.timers !== "object" ||
          options.timers === null ||
          typeof options.timers.setTimeout !== "function" ||
          typeof options.timers.clearTimeout !== "function")) ||
      typeof this.timers.setTimeout !== "function" ||
      typeof this.timers.clearTimeout !== "function"
    )
      throw new GoalBudgetError(
        "GOAL_BUDGET_TIMER_INVALID",
        "Goal budget timers must provide setTimeout and clearTimeout functions.",
      );
    this.startedAtMs = this.readClock();
    this.deadlineAtMs =
      this.budget.maxDurationMs === null ? null : this.startedAtMs + this.budget.maxDurationMs;
    this.deadlineController = this.deadlineAtMs === null ? null : new AbortController();
    if (this.deadlineAtMs !== null) this.scheduleDeadline();
  }

  get limits(): Readonly<GoalBudget> {
    return this.budget;
  }

  /**
   * Aborts exactly when the immutable maxDurationMs deadline is reached. Bind
   * this signal to model streams and tool subprocesses in addition to the
   * user-cancellation signal.
   */
  get deadlineSignal(): AbortSignal | null {
    return this.deadlineController?.signal ?? null;
  }

  get deadlineExpiresAtMs(): number | null {
    return this.deadlineAtMs;
  }

  get deadlineError(): GoalBudgetError | null {
    return this.deadlineFailure;
  }

  assertActive(): void {
    if (this.deadlineFailure) throw this.deadlineFailure;
    this.assertDuration();
  }

  consumeStep(): void {
    const observed = this.consumedSteps + 1;
    this.assertDuration();
    this.assertTokensAvailable();
    this.assertWithinLimit("maxSteps", observed);
    this.consumedSteps = observed;
  }

  reserveToolCalls(count = 1): void {
    assertPositiveCount(count);
    const observed = this.consumedToolCalls + count;
    this.assertDuration();
    this.assertTokensAvailable();
    this.assertWithinLimit("maxToolCalls", observed);
    this.consumedToolCalls = observed;
  }

  assertDuration(): void {
    if (this.deadlineFailure) throw this.deadlineFailure;
    const observedAtMs = this.readClock();
    const limit = this.budget.maxDurationMs;
    if (limit !== null && observedAtMs - this.startedAtMs >= limit) {
      const error = new GoalBudgetExceededError(
        "maxDurationMs",
        limit,
        observedAtMs - this.startedAtMs,
      );
      this.failDeadline(error);
      throw error;
    }
  }

  consumeRetry(): void {
    const observed = this.consumedRetries + 1;
    this.assertDuration();
    this.assertTokensAvailable();
    this.assertWithinLimit("maxRetries", observed);
    this.consumedRetries = observed;
  }

  /**
   * Callback-safe accounting. Model-stream swallows usage-callback exceptions,
   * so this method only records. Call assertTokensAvailable before the next
   * action to enforce the resulting state.
   */
  recordTokenUsage(
    usage: Pick<RequestUsage, "inputTokens" | "outputTokens" | "totalTokens" | "wireStarted">,
  ): GoalTokenMeasurement {
    if (usage.wireStarted === false) return "skipped";
    const input = validTokenCount(usage.inputTokens) ? usage.inputTokens : null;
    const output = validTokenCount(usage.outputTokens) ? usage.outputTokens : null;
    const measured = validTokenCount(usage.totalTokens)
      ? usage.totalTokens
      : input !== null && output !== null
        ? input + output
        : null;
    if (measured === null || !Number.isSafeInteger(this.observedTokens + measured)) {
      this.unmeasuredTokenRequests += 1;
      return "unmeasured";
    }
    this.observedTokens += measured;
    return "measured";
  }

  assertTokensAvailable(): void {
    const limit = this.budget.maxTokens;
    this.assertWithinLimit("maxTokens", this.observedTokens);
    if (limit !== null && this.unmeasuredTokenRequests > 0)
      throw new GoalBudgetUnmeasuredError(limit, this.unmeasuredTokenRequests);
  }

  async acquireParallelAgent(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    this.assertDuration();
    const limit = this.budget.maxParallelAgents;
    if (limit === 0) throw new GoalBudgetExceededError("maxParallelAgents", limit, 1);
    if (limit === null) return () => undefined;
    if (this.activeParallelAgents < limit && this.parallelWaiters.length === 0)
      return this.grantParallelAgent();
    return await new Promise<() => void>((resolve, reject) => {
      const waiter: ParallelWaiter = { resolve, reject, signal };
      const abort = () => {
        const index = this.parallelWaiters.indexOf(waiter);
        if (index >= 0) this.parallelWaiters.splice(index, 1);
        reject(signal?.reason ?? new Error("Goal parallel-agent acquisition was aborted."));
      };
      waiter.onAbort = abort;
      signal?.addEventListener("abort", abort, { once: true });
      this.parallelWaiters.push(waiter);
    });
  }

  close(reason: unknown = new Error("Goal budget guard was closed.")): void {
    if (this.closed) return;
    this.closed = true;
    this.clearDeadlineTimer();
    this.rejectParallelWaiters(reason);
  }

  private rejectParallelWaiters(reason: unknown): void {
    for (const waiter of this.parallelWaiters.splice(0)) {
      if (waiter.signal && waiter.onAbort)
        waiter.signal.removeEventListener("abort", waiter.onAbort);
      waiter.reject(reason);
    }
  }

  usageSnapshot(): GoalBudgetUsageSnapshot {
    const observedAtMs = this.readClock();
    return Object.freeze({
      startedAtMs: this.startedAtMs,
      observedAtMs,
      elapsedMs: observedAtMs - this.startedAtMs,
      stepsUsed: this.consumedSteps,
      toolCallsUsed: this.consumedToolCalls,
      retriesUsed: this.consumedRetries,
      activeParallelAgents: this.activeParallelAgents,
      observedTokens: this.observedTokens,
      unmeasuredTokenRequests: this.unmeasuredTokenRequests,
    });
  }

  private assertWithinLimit(dimension: GoalBudgetDimension, observed: number): void {
    const limit = this.budget[dimension];
    if (limit !== null && observed > limit)
      throw new GoalBudgetExceededError(dimension, limit, observed);
  }

  private grantParallelAgent(): () => void {
    this.activeParallelAgents += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeParallelAgents = Math.max(0, this.activeParallelAgents - 1);
      this.drainParallelWaiters();
    };
  }

  private drainParallelWaiters(): void {
    const limit = this.budget.maxParallelAgents;
    if (limit === null) return;
    while (this.activeParallelAgents < limit && this.parallelWaiters.length > 0) {
      const waiter = this.parallelWaiters.shift();
      if (!waiter) return;
      if (waiter.signal && waiter.onAbort)
        waiter.signal.removeEventListener("abort", waiter.onAbort);
      waiter.resolve(this.grantParallelAgent());
    }
  }

  private readClock(): number {
    if (this.clockInvalid)
      throw new GoalBudgetError(
        "GOAL_BUDGET_CLOCK_INVALID",
        "Goal budget clock previously became invalid or non-monotonic.",
      );
    let observedAtMs: number;
    try {
      observedAtMs = this.now();
    } catch {
      this.clockInvalid = true;
      throw new GoalBudgetError("GOAL_BUDGET_CLOCK_INVALID", "Goal budget clock failed.");
    }
    if (typeof observedAtMs !== "number" || !Number.isFinite(observedAtMs)) {
      this.clockInvalid = true;
      throw new GoalBudgetError(
        "GOAL_BUDGET_CLOCK_INVALID",
        "Goal budget clock must return a finite number.",
      );
    }
    if (this.lastObservedAtMs !== undefined && observedAtMs < this.lastObservedAtMs) {
      this.clockInvalid = true;
      throw new GoalBudgetError("GOAL_BUDGET_CLOCK_INVALID", "Goal budget clock moved backwards.");
    }
    this.lastObservedAtMs = observedAtMs;
    return observedAtMs;
  }

  private scheduleDeadline(): void {
    if (
      this.closed ||
      this.deadlineFailure ||
      this.deadlineAtMs === null ||
      this.deadlineTimerScheduled
    )
      return;
    try {
      const observedAtMs = this.readClock();
      const remainingMs = this.deadlineAtMs - observedAtMs;
      if (remainingMs <= 0) {
        const limit = this.budget.maxDurationMs;
        if (limit === null) return;
        this.failDeadline(
          new GoalBudgetExceededError("maxDurationMs", limit, -remainingMs + limit),
        );
        return;
      }
      this.deadlineTimerScheduled = true;
      this.deadlineTimerHandle = this.timers.setTimeout(
        () => {
          if (!this.deadlineTimerScheduled || this.closed || this.deadlineFailure) return;
          this.deadlineTimerScheduled = false;
          this.deadlineTimerHandle = undefined;
          try {
            this.assertDuration();
            this.scheduleDeadline();
          } catch (error) {
            this.failDeadline(this.deadlineGoalError(error));
          }
        },
        Math.min(remainingMs, MAX_TIMEOUT_DELAY_MS),
      );
    } catch (error) {
      this.failDeadline(this.deadlineGoalError(error));
    }
  }

  private clearDeadlineTimer(): void {
    if (!this.deadlineTimerScheduled) return;
    const handle = this.deadlineTimerHandle;
    this.deadlineTimerScheduled = false;
    this.deadlineTimerHandle = undefined;
    try {
      this.timers.clearTimeout(handle);
    } catch {
      // The deadline controller remains the authoritative runtime cancellation.
    }
  }

  private failDeadline(error: GoalBudgetError): void {
    if (this.deadlineFailure) return;
    this.deadlineFailure = error;
    this.clearDeadlineTimer();
    this.rejectParallelWaiters(error);
    if (this.deadlineController && !this.deadlineController.signal.aborted)
      this.deadlineController.abort(error);
  }

  private deadlineGoalError(error: unknown): GoalBudgetError {
    if (error instanceof GoalBudgetError) return error;
    return new GoalBudgetError(
      "GOAL_BUDGET_TIMER_INVALID",
      `GOAL_BUDGET_TIMER_INVALID: Goal deadline scheduling failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
