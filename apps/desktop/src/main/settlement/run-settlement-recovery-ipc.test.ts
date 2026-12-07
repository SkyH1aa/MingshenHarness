import { describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../shared/ipc";
import type {
  RunSettlementRecoveryResult,
  RunSettlementRecoveryView,
} from "../../shared/run-settlement-recovery";
import {
  normalizeRunSettlementRecoveryListInput,
  normalizeRunSettlementRecoveryResolveInput,
  registerRunSettlementRecoveryIpc,
} from "./run-settlement-recovery-ipc";

function fixture() {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const list = vi.fn(() => []);
  const resolve = vi.fn(
    () =>
      ({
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
      }) as RunSettlementRecoveryResult,
  );
  const services = {
    runSettlementReconciliationService: { list, resolve },
  };
  registerRunSettlementRecoveryIpc(
    (channel, handler) => handlers.set(channel, handler),
    () => services,
  );
  return {
    handlers,
    list,
    resolve,
    invoke(channel: string, ...args: unknown[]) {
      const handler = handlers.get(channel);
      if (!handler) throw new Error("Unregistered run settlement recovery IPC");
      return handler({}, ...args);
    },
  };
}

describe("run settlement recovery IPC", () => {
  it("registers only the two bounded recovery channels", () => {
    const current = fixture();
    expect([...current.handlers.keys()]).toEqual([
      IPC_CHANNELS.runSettlementRecoveryList,
      IPC_CHANNELS.runSettlementRecoveryResolve,
    ]);
  });

  it("forwards valid list filters and resolve commands", () => {
    const current = fixture();
    const listInput = { sessionId: "session-1", limit: 25 };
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

    expect(current.list).toHaveBeenCalledOnce();
    expect(current.list).toHaveBeenCalledWith(listInput);
    expect(current.resolve).toHaveBeenCalledOnce();
    expect(current.resolve).toHaveBeenCalledWith(resolveInput);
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
});
