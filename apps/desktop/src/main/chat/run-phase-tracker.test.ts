import { describe, expect, it } from "vitest";
import type { ModelStreamEvent } from "../providers/model-stream";
import { RunPhaseTracker } from "./run-phase-tracker";

describe("run phase tracker", () => {
  it("starts preparing and waits for the model only when the wire request starts", () => {
    const tracker = new RunPhaseTracker();
    expect(tracker.current("run")).toBeUndefined();

    const run = tracker.begin("run");
    expect(tracker.current("run")).toBe("preparing");
    run.requestStarted();
    expect(tracker.current("run")).toBe("waiting_model");
  });

  it("ignores metadata and empty model deltas while waiting", () => {
    const tracker = new RunPhaseTracker();
    const run = tracker.begin("run");
    run.requestStarted();
    const events: ModelStreamEvent[] = [
      { type: "text_delta", text: "" },
      { type: "reasoning_delta", text: "" },
      { type: "tool_call_started", index: 0, callId: "call", name: "read_file" },
      { type: "tool_call_arguments_delta", index: 0, delta: "" },
      { type: "tool_call_arguments", index: 0, arguments: "" },
      {
        type: "usage",
        inputTokens: 10,
        outputTokens: 0,
        totalTokens: 10,
        cachedInputTokens: null,
        cacheCreationInputTokens: null,
      },
      {
        type: "responses_state",
        providerId: "provider",
        modelId: "model",
        endpointKey: "endpoint",
        items: [],
      },
    ];
    for (const event of events) {
      run.progress(event);
      expect(tracker.current("run")).toBe("waiting_model");
    }
  });

  it.each<ModelStreamEvent>([
    { type: "text_delta", text: "answer" },
    { type: "reasoning_delta", text: "thinking" },
    { type: "tool_call_arguments_delta", index: 0, delta: "{" },
    { type: "tool_call_arguments", index: 0, arguments: "{}" },
  ])("marks a stream active on meaningful $type progress", (event) => {
    const tracker = new RunPhaseTracker();
    const run = tracker.begin("run");
    run.requestStarted();
    run.progress(event);
    expect(tracker.current("run")).toBe("streaming_model");
  });

  it("distinguishes retry backoff, a new request, and preparation after the request ends", () => {
    const tracker = new RunPhaseTracker();
    const run = tracker.begin("run");
    run.requestStarted();
    run.progress({ type: "text_delta", text: "partial" });
    run.retrying();
    expect(tracker.current("run")).toBe("retrying_model");
    run.requestStarted();
    expect(tracker.current("run")).toBe("waiting_model");
    run.progress({ type: "reasoning_delta", text: "resumed" });
    expect(tracker.current("run")).toBe("streaming_model");
    run.requestFinished();
    expect(tracker.current("run")).toBe("preparing");
    run.finish();
    expect(tracker.current("run")).toBeUndefined();
  });

  it("keeps concurrent run phases independent", () => {
    const tracker = new RunPhaseTracker();
    const first = tracker.begin("first");
    const second = tracker.begin("second");
    first.requestStarted();
    second.requestStarted();
    first.progress({ type: "text_delta", text: "first" });
    expect(tracker.current("first")).toBe("streaming_model");
    expect(tracker.current("second")).toBe("waiting_model");
    first.finish();
    expect(tracker.current("first")).toBeUndefined();
    expect(tracker.current("second")).toBe("waiting_model");
    second.finish();
  });

  it("ignores late callbacks from a replaced or finished run scope", () => {
    const tracker = new RunPhaseTracker();
    const oldRun = tracker.begin("run");
    oldRun.requestStarted();
    const currentRun = tracker.begin("run");

    oldRun.requestStarted();
    oldRun.progress({ type: "text_delta", text: "late" });
    oldRun.retrying();
    oldRun.requestFinished();
    oldRun.finish();
    expect(tracker.current("run")).toBe("preparing");

    currentRun.requestStarted();
    currentRun.finish();
    currentRun.requestStarted();
    currentRun.progress({ type: "text_delta", text: "late" });
    currentRun.retrying();
    currentRun.requestFinished();
    currentRun.finish();
    expect(tracker.current("run")).toBeUndefined();
  });
});
