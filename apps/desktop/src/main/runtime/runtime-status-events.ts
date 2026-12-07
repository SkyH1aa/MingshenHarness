import type { ChatStreamEvent } from "../../shared/domain";

const RUN_STATUS_EVENTS = new Set<ChatStreamEvent["type"]>([
  "run_started",
  "run_completed",
  "run_failed",
  "run_interrupted",
  "approval_required",
  "question_required",
]);

export function mayChangeRuntimeRunStatus(event: ChatStreamEvent): boolean {
  return RUN_STATUS_EVENTS.has(event.type);
}
