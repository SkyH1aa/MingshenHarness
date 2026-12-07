import { describe, expect, it, vi } from "vitest";
import type { QuestionRequest } from "../../shared/domain";
import { QuestionBroker } from "./question-broker";

const request = (id: string, sessionId = "session"): QuestionRequest => ({
  id,
  sessionId,
  runId: "run",
  header: "Choose",
  question: "Continue?",
  options: [],
  createdAt: new Date().toISOString(),
});

describe("QuestionBroker recovery", () => {
  it("publishes complete revisioned state before delivery, on answer and on cancellation", async () => {
    const resolved = vi.fn();
    const changed = vi.fn();
    const broker = new QuestionBroker(resolved, changed);
    const controller = new AbortController();
    const first = broker.ask(request("first"), controller.signal);
    const second = broker.ask(request("second", "parallel"), controller.signal);
    expect(broker.state()).toMatchObject({
      revision: 2,
      requests: [{ id: "first" }, { id: "second" }],
    });
    broker.answer({ questionId: "first", answer: "Yes" });
    await expect(first).resolves.toMatchObject({ answer: "Yes" });
    expect(broker.state()).toMatchObject({ revision: 3, requests: [{ id: "second" }] });
    const cancelled = expect(second).rejects.toThrow("取消");
    controller.abort();
    await cancelled;
    expect(broker.state()).toEqual({ revision: 4, requests: [] });
    expect(changed.mock.calls.map(([state]) => state.revision)).toEqual([1, 2, 3, 4]);
    expect(resolved.mock.calls.map(([item]) => item.id)).toEqual(["first", "second"]);
  });

  it("does not register an already cancelled question", async () => {
    const broker = new QuestionBroker();
    await expect(broker.ask(request("cancelled"), AbortSignal.abort())).rejects.toThrow("取消");
    expect(broker.state()).toEqual({ revision: 0, requests: [] });
  });
  it("keeps invalid answers pending and ignores a duplicate acknowledgement without touching the next request", async () => {
    const broker = new QuestionBroker();
    const first = broker.ask(
      {
        ...request("first"),
        options: [{ label: "A", description: "Choice A" }],
        multiSelect: false,
      },
      new AbortController().signal,
    );
    expect(() => broker.answer({ questionId: "first", answer: " " })).toThrow();
    expect(broker.list()).toHaveLength(1);
    expect(() =>
      broker.answer({
        questionId: "first",
        answers: [{ id: "question_1", selectedOptions: ["Unknown"], otherText: null }],
      }),
    ).toThrow();
    broker.answer({ questionId: "first", answer: "A" });
    await expect(first).resolves.toMatchObject({
      answers: [{ selectedOptions: ["A"], otherText: null }],
    });
    const controller = new AbortController();
    const second = broker.ask(request("second"), controller.signal);
    expect(() =>
      broker.answer({ questionId: "first", answer: "Different stale answer" }),
    ).not.toThrow();
    expect(broker.list()[0]?.id).toBe("second");
    const cancelled = expect(second).rejects.toThrow("取消");
    controller.abort();
    await cancelled;
  });

  it("rejects and detaches a question when initial state notification throws", async () => {
    const changed = vi.fn().mockImplementationOnce(() => {
      throw new Error("initial notification failed");
    });
    const broker = new QuestionBroker(undefined, changed);
    const controller = new AbortController();
    const result = broker.ask(request("initial-notification"), controller.signal);

    await expect(result).rejects.toThrow("initial notification failed");
    expect(broker.state()).toEqual({ revision: 1, requests: [] });
    const callsAfterFailure = changed.mock.calls.length;
    expect(() => controller.abort()).not.toThrow();
    expect(changed).toHaveBeenCalledTimes(callsAfterFailure);
  });

  it("settles cancellation when the resolved notification throws", async () => {
    const resolved = vi.fn();
    const broker = new QuestionBroker(resolved);
    const controller = new AbortController();
    const result = broker.ask(request("abort-notification"), controller.signal);
    resolved.mockImplementationOnce(() => {
      throw new Error("abort resolved notification failed");
    });
    const cancelled = expect(result).rejects.toThrow("abort resolved notification failed");

    expect(() => controller.abort()).not.toThrow();
    await cancelled;
    expect(broker.state().requests).toEqual([]);
  });

  it("rejects an answer whose notification fails and removes its abort listener", async () => {
    const changed = vi.fn();
    const broker = new QuestionBroker(undefined, changed);
    const controller = new AbortController();
    const result = broker.ask(request("answer-notification"), controller.signal);
    changed.mockImplementationOnce(() => {
      throw new Error("answer notification failed");
    });

    broker.answer({ questionId: "answer-notification", answer: "Yes" });
    await expect(result).rejects.toThrow("answer notification failed");
    expect(broker.state().requests).toEqual([]);
    const callsAfterFailure = changed.mock.calls.length;
    expect(() => broker.answer({ questionId: "answer-notification", answer: "Yes" })).not.toThrow();
    expect(() => controller.abort()).not.toThrow();
    expect(changed).toHaveBeenCalledTimes(callsAfterFailure);
  });

  it("still delivers the resolved notification when the state notification fails", async () => {
    const resolved = vi.fn();
    const changed = vi.fn();
    const broker = new QuestionBroker(resolved, changed);
    const controller = new AbortController();
    const result = broker.ask(request("resolved-after-state-failure"), controller.signal);
    changed.mockImplementationOnce(() => {
      throw new Error("state notification failed");
    });

    broker.answer({ questionId: "resolved-after-state-failure", answer: "Yes" });
    await expect(result).rejects.toThrow("state notification failed");
    expect(resolved).toHaveBeenCalledOnce();
    const callsAfterFailure = changed.mock.calls.length;
    expect(() => controller.abort()).not.toThrow();
    expect(changed).toHaveBeenCalledTimes(callsAfterFailure);
    expect(resolved).toHaveBeenCalledOnce();
  });

  it("cancels every matching question even when completion notifications keep throwing", async () => {
    const resolved = vi.fn().mockImplementation(() => {
      throw new Error("resolved notification failed");
    });
    const broker = new QuestionBroker(resolved);
    const controller = new AbortController();
    const first = broker.ask(request("first", "target"), controller.signal);
    const second = broker.ask(request("second", "target"), controller.signal);
    const third = broker.ask(request("third", "other"), controller.signal);
    const firstFailure = expect(first).rejects.toThrow("resolved notification failed");
    const secondFailure = expect(second).rejects.toThrow("resolved notification failed");

    expect(() => broker.cancelSession("target")).not.toThrow();
    await Promise.all([firstFailure, secondFailure]);
    expect(broker.list().map(({ id }) => id)).toEqual(["third"]);

    const thirdFailure = expect(third).rejects.toThrow("resolved notification failed");
    expect(() => controller.abort()).not.toThrow();
    await thirdFailure;
    expect(broker.state().requests).toEqual([]);
  });

  it("keeps an existing waiter when a duplicate question ID is attempted", async () => {
    const broker = new QuestionBroker();
    const controller = new AbortController();
    const original = broker.ask(request("duplicate"), controller.signal);

    await expect(broker.ask(request("duplicate"), controller.signal)).rejects.toThrow("已存在");
    expect(broker.get("duplicate")?.id).toBe("duplicate");
    broker.answer({ questionId: "duplicate", answer: "Yes" });
    await expect(original).resolves.toMatchObject({ answer: "Yes" });
  });
});
