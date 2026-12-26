import { describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../shared/ipc";
import type {
  RunSettlementRecoveryResult,
  RunSettlementRecoveryView,
} from "../../shared/run-settlement-recovery";
import {
  normalizeRunSettlementRecoveryListInput,
  normalizeRunSettlementRecoveryResolveInput,
  normalizeRunSettlementRecoveryRetryInput,
  registerRunSettlementRecoveryIpc,
} from "./run-settlement-recovery-ipc";

function fixture() {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const list = vi.fn(() => ({ items: [], offset: 0, limit: 100, total: 0 }));
  const recoveryResult = {
    outcome: "settled",
    settlement: {
      runId: "run-1",
    } as RunSettlementRecoveryView,
    recovery: {
      candidates: 0,
      settled: 1,
      needsReconciliation: 0,
      alreadySettled: 0,
      deferredForCompletion: 0,
    },
  } as RunSettlementRecoveryResult;
  const resolve = vi.fn(() => recoveryResult);
  const retry = vi.fn(() => recoveryResult);
  const services = {
    runSettlementReconciliationService: { list, resolve, retry },
  };
  registerRunSettlementRecoveryIpc(
    (channel, handler) => handlers.set(channel, handler),
    () => services,
  );
  return {
    handlers,
    list,
    resolve,
    retry,
    invoke(channel: string, ...args: unknown[]) {
      const handler = handlers.get(channel);
      if (!handler) throw new Error("Unregistered run settlement recovery IPC");
      return handler({}, ...args);
    },
  };
}

describe("run settlement recovery IPC", () => {
  it("registers only the bounded recovery channels", () => {
    const current = fixture();
    expect([...current.handlers.keys()]).toEqual([
      IPC_CHANNELS.runSettlementRecoveryList,
      IPC_CHANNELS.runSettlementRecoveryResolve,
      IPC_CHANNELS.runSettlementRecoveryRetry,
    ]);
  });

  it("forwards valid list filters and resolve commands", () => {
    const current = fixture();
    const listInput = { sessionId: "session-1", limit: 25, offset: 50 };
    const resolveInput = {
      runId: "run-1",
      expectedRevision: 4,
      observedPhase: "runtime_settled",
      reason: "Observed the runtime process has exited.",
      confirmed: true,
      queueDispatchNotSent: {
        itemId: "queue-item-1",
        requestId: "request-1",
        confirmed: true,
      },
    } as const;

    current.invoke(IPC_CHANNELS.runSettlementRecoveryList, listInput);
    current.invoke(IPC_CHANNELS.runSettlementRecoveryResolve, resolveInput);
    current.invoke(IPC_CHANNELS.runSettlementRecoveryRetry, {
      runId: "run-1",
      expectedRevision: 4,
    });

    expect(current.list).toHaveBeenCalledOnce();
    expect(current.list).toHaveBeenCalledWith(listInput);
    expect(current.resolve).toHaveBeenCalledOnce();
    expect(current.resolve).toHaveBeenCalledWith(resolveInput);
    expect(current.retry).toHaveBeenCalledOnce();
    expect(current.retry).toHaveBeenCalledWith({
      runId: "run-1",
      expectedRevision: 4,
    });
  });

  it("normalizes an omitted list input to an empty query", () => {
    const current = fixture();
    current.invoke(IPC_CHANNELS.runSettlementRecoveryList);
    expect(current.list).toHaveBeenCalledWith({});
  });

  it("rejects unknown fields and unsafe list limits", () => {
    expect(() => normalizeRunSettlementRecoveryListInput({ limit: 1, extra: true })).toThrow(
      "unsupported field: extra",
    );
    for (const limit of [0, 101, 1.5, Number.NaN, "10"]) {
      expect(() => normalizeRunSettlementRecoveryListInput({ limit })).toThrow(
        "whole number from 1 to 100",
      );
    }
    for (const offset of [-1, 1.5, Number.NaN, 1_000_000_001, "10"]) {
      expect(() => normalizeRunSettlementRecoveryListInput({ offset })).toThrow(
        "offset must be a whole number",
      );
    }
  });

  it("rejects invalid phases, revisions, reasons and confirmation", () => {
    const valid = {
      runId: "run-1",
      expectedRevision: 1,
      observedPhase: "runtime_settled",
      reason: "Observed a terminal runtime.",
      confirmed: true,
    } as const;

    expect(() =>
      normalizeRunSettlementRecoveryResolveInput({ ...valid, observedPhase: "invented" }),
    ).toThrow("observedPhase is invalid");
    for (const expectedRevision of [0, -1, 1.5, Number.NaN, "1"]) {
      expect(() =>
        normalizeRunSettlementRecoveryResolveInput({ ...valid, expectedRevision }),
      ).toThrow("positive whole number");
    }
    expect(() => normalizeRunSettlementRecoveryResolveInput({ ...valid, reason: "short" })).toThrow(
      "between 8 and 1024",
    );
    expect(() =>
      normalizeRunSettlementRecoveryResolveInput({ ...valid, confirmed: false }),
    ).toThrow("Explicit confirmation");
  });

  it("rejects malformed unknown-queue confirmations", () => {
    const valid = {
      runId: "run-1",
      expectedRevision: 1,
      observedPhase: "runtime_settled",
      reason: "Observed a terminal runtime.",
      confirmed: true,
    } as const;

    expect(() =>
      normalizeRunSettlementRecoveryResolveInput({
        ...valid,
        queueDispatchNotSent: {
          itemId: "queue-item-1",
          requestId: "request-1",
          confirmed: false,
        },
      }),
    ).toThrow("must be explicit");
    expect(() =>
      normalizeRunSettlementRecoveryResolveInput({
        ...valid,
        queueDispatchNotSent: {
          itemId: "queue-item-1",
          requestId: "request-1",
          confirmed: true,
          extra: true,
        },
      }),
    ).toThrow("unsupported field: extra");
  });

  it("strictly normalizes automatic recovery input", () => {
    expect(
      normalizeRunSettlementRecoveryRetryInput({
        runId: "run-1",
        expectedRevision: 2,
      }),
    ).toEqual({ runId: "run-1", expectedRevision: 2 });
    expect(() =>
      normalizeRunSettlementRecoveryRetryInput({
        runId: "run-1",
        expectedRevision: 2,
        confirmed: true,
      }),
    ).toThrow("unsupported field: confirmed");
    expect(() =>
      normalizeRunSettlementRecoveryRetryInput({
        runId: "run-1",
        expectedRevision: 0,
      }),
    ).toThrow("positive whole number");
  });
});
