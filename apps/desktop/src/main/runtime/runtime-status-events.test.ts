import { describe, expect, it } from "vitest";
import type { ChatStreamEvent } from "../../shared/domain";
import { mayChangeRuntimeRunStatus } from "./runtime-status-events";

function event(type: ChatStreamEvent["type"]): ChatStreamEvent {
  return { type } as ChatStreamEvent;
}

describe("mayChangeRuntimeRunStatus", () => {
  it.each([
    "run_started",
    "run_completed",
    "run_failed",
    "run_interrupted",
    "approval_required",
    "question_required",
  ] as const)("reads run status after %s", (type) => {
    expect(mayChangeRuntimeRunStatus(event(type))).toBe(true);
  });

  it.each(["assistant_delta", "reasoning_delta", "context_updated", "usage"] as const)(
    "skips redundant run status reads for %s",
    (type) => {
      expect(mayChangeRuntimeRunStatus(event(type))).toBe(false);
    },
  );
});
