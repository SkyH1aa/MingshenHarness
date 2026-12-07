import { describe, expect, it, vi } from "vitest";
import type { ApprovalRequest } from "../../shared/domain";
import { ApprovalBroker } from "./approval-broker";

const request: ApprovalRequest = {
  id: "approval-test-1",
  sessionId: "session-1",
  runId: "run-1",
  toolCallId: "call-1",
  toolName: "run_command",
  summary: "Run test",
  detail: "npm test",
  pathScope: null,
  commandPrefix: "npm test",
  risk: "elevated",
  createdAt: new Date().toISOString(),
};

describe("ApprovalBroker", () => {
  it("publishes monotonic authoritative snapshots before decisions and on cancellation", async () => {
    const changed = vi.fn();
    const broker = new ApprovalBroker(changed);
    const controller = new AbortController();
    const first = broker.request(request, controller.signal);
    const second = broker.request(
      { ...request, id: "second", sessionId: "parallel" },
      controller.signal,
    );
    expect(broker.state()).toMatchObject({
      revision: 2,
      requests: [{ id: request.id }, { id: "second" }],
    });
    broker.decide({ approvalId: request.id, decision: "allow_session" });
    await expect(first).resolves.toMatchObject({ decision: "allow_session" });
    expect(broker.state().requests).toHaveLength(1);
    broker.update("second", { state: "manual", reason: "Offline" });
    expect(broker.get("second")?.review?.reason).toBe("Offline");
    const failure = expect(second).rejects.toThrow("取消");
    controller.abort();
    await failure;
    expect(broker.state()).toEqual({ revision: 5, requests: [] });
    expect(changed.mock.calls.map(([state]) => state.revision)).toEqual([1, 2, 3, 4, 5]);
  });
  it("treats duplicate decisions as idempotent", async () => {
    const broker = new ApprovalBroker();
    const controller = new AbortController();
    const decisionPromise = broker.request(request, controller.signal);

    broker.decide({ approvalId: request.id, decision: "allow_once" });
    expect(() => broker.decide({ approvalId: request.id, decision: "allow_once" })).not.toThrow();
    await expect(decisionPromise).resolves.toMatchObject({
      approvalId: request.id,
      decision: "allow_once",
    });
  });

  it("records decisions before releasing pending work and does not record duplicates", async () => {
    const record = vi.fn();
    const broker = new ApprovalBroker(undefined, record);
    const controller = new AbortController();
    const result = broker.request(request, controller.signal);
    record.mockImplementation(() => expect(broker.get(request.id)).toEqual(request));
    broker.decide(
      { approvalId: request.id, decision: "allow_once" },
      { source: "local_control", requestedDecision: "allow_similar" },
    );
    broker.decide({ approvalId: request.id, decision: "allow_once" });
    expect(record).toHaveBeenCalledOnce();
    expect(record).toHaveBeenCalledWith(
      request,
      expect.objectContaining({
        approvalId: request.id,
        toolCallId: request.toolCallId,
        decision: "allow_once",
        requestedDecision: "allow_similar",
        source: "local_control",
        stage: "decision_recorded",
      }),
    );
    await expect(result).resolves.toMatchObject({ decision: "allow_once" });
  });

  it("keeps the operation pending if the decision cannot be persisted", async () => {
    const record = vi.fn().mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    const broker = new ApprovalBroker(undefined, record);
    const controller = new AbortController();
    const result = broker.request(request, controller.signal);
    expect(() => broker.decide({ approvalId: request.id, decision: "allow_once" })).toThrow(
      "disk full",
    );
    expect(broker.get(request.id)).toEqual(request);
    const cancelled = expect(result).rejects.toThrow("取消");
    controller.abort();
    await cancelled;
    expect(record).toHaveBeenCalledOnce();
  });

  it("rejects and detaches a request when its initial state notification throws", async () => {
    const changed = vi.fn().mockImplementationOnce(() => {
      throw new Error("notification failed");
    });
    const broker = new ApprovalBroker(changed);
    const controller = new AbortController();
    const result = broker.request(request, controller.signal);

    await expect(result).rejects.toThrow("notification failed");
    expect(broker.state()).toEqual({ revision: 1, requests: [] });
    const callsAfterFailure = changed.mock.calls.length;
    expect(() => controller.abort()).not.toThrow();
    expect(changed).toHaveBeenCalledTimes(callsAfterFailure);
  });

  it("settles cancellation even when the state notification throws", async () => {
    const changed = vi.fn();
    const broker = new ApprovalBroker(changed);
    const controller = new AbortController();
    const result = broker.request(request, controller.signal);
    changed.mockImplementationOnce(() => {
      throw new Error("abort notification failed");
    });
    const cancelled = expect(result).rejects.toThrow("abort notification failed");

    expect(() => controller.abort()).not.toThrow();
    await cancelled;
    expect(broker.state()).toEqual({ revision: 2, requests: [] });
  });

  it("rejects after a durable decision if the decision notification throws and stays idempotent", async () => {
    const changed = vi.fn();
    const record = vi.fn();
    const broker = new ApprovalBroker(changed, record);
    const controller = new AbortController();
    const result = broker.request(request, controller.signal);
    changed.mockImplementationOnce(() => {
      throw new Error("decision notification failed");
    });

    broker.decide({ approvalId: request.id, decision: "allow_once" });
    await expect(result).rejects.toThrow("decision notification failed");
    expect(record).toHaveBeenCalledOnce();
    expect(broker.state().requests).toEqual([]);
    const callsAfterFailure = changed.mock.calls.length;
    expect(() => broker.decide({ approvalId: request.id, decision: "allow_once" })).not.toThrow();
    expect(() => controller.abort()).not.toThrow();
    expect(record).toHaveBeenCalledOnce();
    expect(changed).toHaveBeenCalledTimes(callsAfterFailure);
  });

  it("does not release an approval that is cancelled reentrantly during persistence", async () => {
    const controller = new AbortController();
    const record = vi.fn().mockImplementationOnce(() => {
      controller.abort();
    });
    const broker = new ApprovalBroker(undefined, record);
    const result = broker.request(request, controller.signal);
    const cancelled = expect(result).rejects.toThrow("取消");

    expect(() => broker.decide({ approvalId: request.id, decision: "allow_once" })).toThrow(
      "持久化期间已取消",
    );
    await cancelled;
    expect(record).toHaveBeenCalledOnce();
    expect(broker.state().requests).toEqual([]);
  });

  it("keeps an existing waiter when a duplicate request ID is attempted", async () => {
    const broker = new ApprovalBroker();
    const controller = new AbortController();
    const original = broker.request(request, controller.signal);

    await expect(broker.request(request, controller.signal)).rejects.toThrow("已存在");
    expect(broker.get(request.id)).toEqual(request);
    broker.decide({ approvalId: request.id, decision: "deny" });
    await expect(original).resolves.toMatchObject({ decision: "deny" });
  });
});
