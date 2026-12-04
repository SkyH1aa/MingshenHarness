import type { SessionView } from "../../../shared/domain";
import type { RuntimeRunStatus } from "../../../shared/runtime";

export function visualRunState(input: {
  question: boolean;
  active: boolean;
  runStatus: RuntimeRunStatus | undefined;
  sessionStatus: SessionView["status"] | undefined;
}) {
  if (input.question || input.runStatus === "waiting_user") return "question";
  if (input.runStatus === "waiting_approval") return "approval";
  if (input.active) return "running";
  switch (input.runStatus) {
    case "failed":
      return "error";
    case "blocked_policy":
      return "blocked";
    case "interrupted":
      return "interrupted";
    case "completed":
      return "completed";
    default:
      if (input.sessionStatus === "waiting_approval") return "approval";
      if (input.sessionStatus === "running") return "running";
      if (input.sessionStatus === "error") return "error";
      if (input.sessionStatus === "interrupted") return "interrupted";
      return "idle";
  }
}

export function isWorkingRunPresentation(state: ReturnType<typeof visualRunState>) {
  return state === "running" || state === "approval" || state === "question";
}
