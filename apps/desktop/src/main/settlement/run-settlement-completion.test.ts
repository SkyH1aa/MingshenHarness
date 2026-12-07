import { describe, expect, it, vi } from "vitest";
import { completeRunSettlementBeforeQueue } from "./run-settlement-completion";

const input = {
  sessionId: "session",
  runId: "run",
  outcome: "completed" as const,
};

describe("completeRunSettlementBeforeQueue", () => {
  it("closes the ledger before advancing the queue", () => {
    const order: string[] = [];
    completeRunSettlementBeforeQueue(input, {
      settlements: {
        advanceThrough: vi.fn((runId, phase) => {
          order.push(`ledger:${runId}:${phase}`);
        }),
      },
      advanceQueue: vi.fn(() => {
        order.push("queue");
      }),
    });

    expect(order).toEqual(["ledger:run:queue_settled", "queue"]);
  });

  it("publishes queue state only after the savepoint returns", () => {
    const order: string[] = [];
    completeRunSettlementBeforeQueue(input, {
      settlements: { advanceThrough: () => order.push("ledger") },
      advanceQueue: () => {
        order.push("queue:persist");
        return "receipt";
      },
      runInSavepoint: (operation) => {
        order.push("savepoint:start");
        const result = operation();
        order.push("savepoint:commit");
        return result;
      },
      afterQueueCommit: (_input, receipt) => order.push(`queue:publish:${receipt}`),
    });

    expect(order).toEqual([
      "savepoint:start",
      "ledger",
      "queue:persist",
      "savepoint:commit",
      "queue:publish:receipt",
    ]);
  });

  it("does not advance the queue when final ledger settlement fails", () => {
    const advanceQueue = vi.fn();

    expect(() =>
      completeRunSettlementBeforeQueue(input, {
        settlements: {
          advanceThrough: () => {
            throw new Error("ledger unavailable");
          },
        },
        advanceQueue,
      }),
    ).toThrow("ledger unavailable");
    expect(advanceQueue).not.toHaveBeenCalled();
  });

  it("rolls back final ledger and queue persistence together", () => {
    const order: string[] = [];
    const runInSavepoint = <T>(operation: () => T): T => {
      order.push("savepoint:start");
      try {
        return operation();
      } catch (error) {
        order.push("savepoint:rollback");
        throw error;
      } finally {
        order.push("savepoint:end");
      }
    };

    expect(() =>
      completeRunSettlementBeforeQueue(input, {
        settlements: {
          advanceThrough: vi.fn(() => order.push("ledger")),
        },
        advanceQueue: vi.fn(() => {
          order.push("queue");
          throw new Error("queue persistence failed");
        }),
        afterQueueCommit: () => order.push("published"),
        runInSavepoint,
      }),
    ).toThrow("queue persistence failed");
    expect(order).toEqual([
      "savepoint:start",
      "ledger",
      "queue",
      "savepoint:rollback",
      "savepoint:end",
    ]);
    expect(order).not.toContain("published");
  });
});
