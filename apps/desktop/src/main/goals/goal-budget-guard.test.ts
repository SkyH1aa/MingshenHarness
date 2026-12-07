import { describe, expect, it } from "vitest";
import {
  type GoalBudget,
  MAX_GOAL_DURATION_MS,
  MAX_GOAL_PARALLEL_AGENTS,
  MAX_GOAL_RETRIES,
  MAX_GOAL_STEPS,
  MAX_GOAL_TOKENS,
  MAX_GOAL_TOOL_CALLS,
} from "../../shared/goal";
import {
  type GoalBudgetDimension,
  GoalBudgetError,
  GoalBudgetExceededError,
  GoalBudgetGuard,
  GoalBudgetUnmeasuredError,
} from "./goal-budget-guard";

const UNLIMITED_BUDGET: GoalBudget = {
  maxSteps: null,
  maxToolCalls: null,
  maxRetries: null,
  maxDurationMs: null,
  maxParallelAgents: null,
  maxTokens: null,
};

function fixture(budget: Partial<GoalBudget> = {}) {
  let now = 1_000;
  const guard = new GoalBudgetGuard({ ...UNLIMITED_BUDGET, ...budget }, { now: () => now });
  return {
    guard,
    advance(milliseconds: number) {
      now += milliseconds;
    },
    setNow(value: number) {
      now = value;
    },
  };
}

function expectBudgetError(
  dimension: GoalBudgetDimension,
  limit: number,
  observed: number,
  action: () => unknown,
): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(GoalBudgetExceededError);
    expect(error).toMatchObject({
      name: "GoalBudgetExceededError",
      code: "GOAL_BUDGET_EXCEEDED",
      dimension,
      limit,
      observed,
    });
    expect((error as Error).message).toContain(`GOAL_BUDGET_EXCEEDED: ${dimension}`);
    return;
  }
  throw new Error(`Expected ${dimension} to exceed its Goal budget.`);
}

function expectCode(code: GoalBudgetError["code"], action: () => unknown): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(GoalBudgetError);
    expect((error as GoalBudgetError).code).toBe(code);
    return;
  }
  throw new Error(`Expected ${code}.`);
}

function timerFixture() {
  let scheduledCallback: (() => void) | null = null;
  let scheduledDelayMs: number | null = null;
  let cleared = 0;
  const timers = {
    setTimeout(callback: () => void, delayMs: number) {
      scheduledCallback = callback;
      scheduledDelayMs = delayMs;
      return { delayMs };
    },
    clearTimeout() {
      cleared += 1;
    },
  };
  return {
    timers,
    fire() {
      const callback = scheduledCallback;
      if (!callback) throw new Error("No Goal deadline timer was scheduled.");
      scheduledCallback = null;
      callback();
    },
    get delayMs() {
      return scheduledDelayMs;
    },
    get cleared() {
      return cleared;
    },
  };
}

describe("GoalBudgetGuard", () => {
  it("leaves unlimited dimensions unconstrained and snapshots the supplied limits", () => {
    const input = { ...UNLIMITED_BUDGET };
    const guard = new GoalBudgetGuard(input, { now: () => 1_000 });
    input.maxSteps = 1;

    for (let index = 0; index < 5; index += 1) guard.consumeStep();
    guard.reserveToolCalls(10);
    guard.consumeRetry();
    guard.assertDuration();
    guard.assertTokensAvailable();

    expect(guard.limits.maxSteps).toBeNull();
    expect(guard.usageSnapshot()).toMatchObject({
      stepsUsed: 5,
      toolCallsUsed: 10,
      retriesUsed: 1,
    });
  });

  it("allows exact step, tool-call and retry boundaries and blocks the next action", () => {
    const { guard } = fixture({ maxSteps: 1, maxToolCalls: 1, maxRetries: 1 });

    expect(() => guard.consumeStep()).not.toThrow();
    expect(() => guard.reserveToolCalls()).not.toThrow();
    expect(() => guard.consumeRetry()).not.toThrow();
    expectBudgetError("maxSteps", 1, 2, () => guard.consumeStep());
    expectBudgetError("maxToolCalls", 1, 2, () => guard.reserveToolCalls());
    expectBudgetError("maxRetries", 1, 2, () => guard.consumeRetry());

    expect(guard.usageSnapshot()).toMatchObject({
      stepsUsed: 1,
      toolCallsUsed: 1,
      retriesUsed: 1,
    });
  });

  it("reserves a parallel tool batch atomically", () => {
    const { guard } = fixture({ maxToolCalls: 3 });

    guard.reserveToolCalls(2);
    expectBudgetError("maxToolCalls", 3, 4, () => guard.reserveToolCalls(2));
    expect(guard.usageSnapshot().toolCallsUsed).toBe(2);

    guard.reserveToolCalls(1);
    expect(guard.usageSnapshot().toolCallsUsed).toBe(3);
  });

  it("uses the injected clock and rejects the elapsed duration boundary", () => {
    const { guard, advance } = fixture({ maxDurationMs: 500 });

    advance(499);
    guard.assertDuration();
    advance(1);
    expectBudgetError("maxDurationMs", 500, 500, () => guard.assertDuration());
  });

  it("actively aborts the deadline signal at the configured limit", () => {
    let now = 1_000;
    const scheduled = timerFixture();
    const guard = new GoalBudgetGuard(
      { ...UNLIMITED_BUDGET, maxDurationMs: 500 },
      { now: () => now, timers: scheduled.timers },
    );
    const signal = guard.deadlineSignal;
    if (!signal) throw new Error("Expected a Goal deadline signal.");
    const reasons: unknown[] = [];
    signal.addEventListener("abort", () => reasons.push(signal.reason), { once: true });

    expect(guard.deadlineExpiresAtMs).toBe(1_500);
    expect(scheduled.delayMs).toBe(500);
    expect(signal.aborted).toBe(false);

    now = 1_500;
    scheduled.fire();

    expect(signal.aborted).toBe(true);
    expect(reasons).toHaveLength(1);
    expect(signal.reason).toBeInstanceOf(GoalBudgetExceededError);
    expect(signal.reason).toMatchObject({
      code: "GOAL_BUDGET_EXCEEDED",
      dimension: "maxDurationMs",
      limit: 500,
      observed: 500,
    });
    expect(guard.deadlineError).toBe(signal.reason);
    expect(() => guard.assertActive()).toThrow(GoalBudgetExceededError);
  });

  it("rejects queued parallel-agent waiters when the active deadline expires", async () => {
    let now = 1_000;
    const scheduled = timerFixture();
    const guard = new GoalBudgetGuard(
      { ...UNLIMITED_BUDGET, maxDurationMs: 100, maxParallelAgents: 1 },
      { now: () => now, timers: scheduled.timers },
    );
    const release = await guard.acquireParallelAgent();
    const waiting = guard.acquireParallelAgent();

    now = 1_100;
    scheduled.fire();

    await expect(waiting).rejects.toMatchObject({
      code: "GOAL_BUDGET_EXCEEDED",
      dimension: "maxDurationMs",
    });
    expect(guard.usageSnapshot().activeParallelAgents).toBe(1);
    release();
    expect(guard.usageSnapshot().activeParallelAgents).toBe(0);
  });

  it("clears the active timer on close without creating a normal-exit abort", () => {
    const scheduled = timerFixture();
    const guard = new GoalBudgetGuard(
      { ...UNLIMITED_BUDGET, maxDurationMs: 500 },
      { now: () => 1_000, timers: scheduled.timers },
    );
    const signal = guard.deadlineSignal;
    if (!signal) throw new Error("Expected a Goal deadline signal.");

    guard.close();
    scheduled.fire();

    expect(scheduled.cleared).toBe(1);
    expect(signal.aborted).toBe(false);
    expect(guard.deadlineError).toBeNull();
  });

  it("accumulates reported and fully derivable usage without inventing missing totals", () => {
    const { guard } = fixture();

    expect(
      guard.recordTokenUsage({
        inputTokens: 8,
        outputTokens: 2,
        totalTokens: null,
        wireStarted: true,
      }),
    ).toBe("measured");
    expect(
      guard.recordTokenUsage({
        inputTokens: 3,
        outputTokens: null,
        totalTokens: null,
        wireStarted: true,
      }),
    ).toBe("unmeasured");
    guard.assertTokensAvailable();
    expect(guard.usageSnapshot()).toMatchObject({
      observedTokens: 10,
      unmeasuredTokenRequests: 1,
    });

    expect(
      guard.recordTokenUsage({
        inputTokens: null,
        outputTokens: null,
        totalTokens: 6,
        wireStarted: true,
      }),
    ).toBe("measured");
    expect(guard.usageSnapshot()).toMatchObject({
      observedTokens: 16,
      unmeasuredTokenRequests: 1,
    });
    expect(
      guard.recordTokenUsage({
        inputTokens: 100,
        outputTokens: 100,
        totalTokens: 200,
        wireStarted: false,
      }),
    ).toBe("skipped");
  });

  it("fails closed when a configured token budget has an unmeasured request", () => {
    const { guard } = fixture({ maxTokens: 15 });

    expect(
      guard.recordTokenUsage({
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        wireStarted: true,
      }),
    ).toBe("unmeasured");
    expect(() => guard.assertTokensAvailable()).toThrow(GoalBudgetUnmeasuredError);
    try {
      guard.assertTokensAvailable();
    } catch (error) {
      expect(error).toMatchObject({
        name: "GoalBudgetUnmeasuredError",
        code: "GOAL_BUDGET_UNMEASURED",
        limit: 15,
        unmeasuredRequests: 1,
      });
    }
  });

  it("blocks measured token usage above the configured budget", () => {
    const { guard } = fixture({ maxTokens: 15 });

    guard.recordTokenUsage({
      inputTokens: 8,
      outputTokens: 2,
      totalTokens: null,
      wireStarted: true,
    });
    guard.recordTokenUsage({
      inputTokens: null,
      outputTokens: null,
      totalTokens: 6,
      wireStarted: true,
    });
    expectBudgetError("maxTokens", 15, 16, () => guard.assertTokensAvailable());
  });

  it("caps parallel agents per Goal and releases queued acquisitions", async () => {
    const { guard } = fixture({ maxParallelAgents: 1 });
    const releaseFirst = await guard.acquireParallelAgent();
    let secondGranted = false;
    const second = guard.acquireParallelAgent().then((release) => {
      secondGranted = true;
      return release;
    });

    await Promise.resolve();
    expect(secondGranted).toBe(false);
    expect(guard.usageSnapshot().activeParallelAgents).toBe(1);

    releaseFirst();
    const releaseSecond = await second;
    expect(secondGranted).toBe(true);
    expect(guard.usageSnapshot().activeParallelAgents).toBe(1);

    releaseSecond();
    expect(guard.usageSnapshot().activeParallelAgents).toBe(0);
  });

  it("treats zero retries and zero parallel agents as hard limits", async () => {
    const { guard } = fixture({ maxRetries: 0, maxParallelAgents: 0 });

    expectBudgetError("maxRetries", 0, 1, () => guard.consumeRetry());
    await expect(guard.acquireParallelAgent()).rejects.toMatchObject({
      name: "GoalBudgetExceededError",
      code: "GOAL_BUDGET_EXCEEDED",
      dimension: "maxParallelAgents",
      limit: 0,
      observed: 1,
    });
    expect(guard.usageSnapshot()).toMatchObject({
      retriesUsed: 0,
      activeParallelAgents: 0,
    });
  });

  it("cancels a Goal-scoped parallel-agent wait without affecting the lease owner", async () => {
    const { guard } = fixture({ maxParallelAgents: 1 });
    const release = await guard.acquireParallelAgent();
    const controller = new AbortController();
    const waiting = guard.acquireParallelAgent(controller.signal);

    controller.abort(new Error("cancelled"));
    await expect(waiting).rejects.toThrow("cancelled");
    expect(guard.usageSnapshot().activeParallelAgents).toBe(1);

    release();
    expect(guard.usageSnapshot().activeParallelAgents).toBe(0);
  });

  it("permanently fails after clock regression", () => {
    const { guard, setNow } = fixture();
    setNow(1_001);
    guard.consumeStep();
    setNow(1_000);
    expectCode("GOAL_BUDGET_CLOCK_INVALID", () => guard.consumeStep());
    setNow(1_002);
    expectCode("GOAL_BUDGET_CLOCK_INVALID", () => guard.assertDuration());
  });

  it.each([
    ["negative", "maxSteps", -1],
    ["fractional", "maxToolCalls", 1.5],
    ["zero steps", "maxSteps", 0],
    ["zero tool calls", "maxToolCalls", 0],
    ["zero duration", "maxDurationMs", 0],
    ["zero tokens", "maxTokens", 0],
    ["non-finite", "maxDurationMs", Number.POSITIVE_INFINITY],
    ["oversized steps", "maxSteps", MAX_GOAL_STEPS + 1],
    ["oversized tool calls", "maxToolCalls", MAX_GOAL_TOOL_CALLS + 1],
    ["oversized retries", "maxRetries", MAX_GOAL_RETRIES + 1],
    ["oversized duration", "maxDurationMs", MAX_GOAL_DURATION_MS + 1],
    ["oversized agents", "maxParallelAgents", MAX_GOAL_PARALLEL_AGENTS + 1],
    ["oversized tokens", "maxTokens", MAX_GOAL_TOKENS + 1],
  ] as const)("rejects a %s stored budget", (_label, field, value) => {
    expectCode("GOAL_BUDGET_INVALID", () => {
      new GoalBudgetGuard({ ...UNLIMITED_BUDGET, [field]: value }, { now: () => 1_000 });
    });
  });

  it("rejects malformed budgets and invalid clocks", () => {
    const missing = { ...UNLIMITED_BUDGET } as Partial<GoalBudget>;
    delete missing.maxParallelAgents;
    expectCode("GOAL_BUDGET_INVALID", () => {
      new GoalBudgetGuard(missing as GoalBudget, { now: () => 1_000 });
    });
    expectCode("GOAL_BUDGET_INVALID", () => {
      new GoalBudgetGuard(null as unknown as GoalBudget, { now: () => 1_000 });
    });
    expectCode("GOAL_BUDGET_CLOCK_INVALID", () => {
      new GoalBudgetGuard(UNLIMITED_BUDGET, { now: () => Number.NaN });
    });
  });
});
