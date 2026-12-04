import type { RuntimeRunStatus } from "../../../shared/runtime";

export type ThoughtPreviewPhase = "inactive" | "waiting" | "reasoning" | "responding";

export function allowsModelThought(input: {
  active: boolean;
  status: RuntimeRunStatus | null;
  preparing: boolean;
  stopping: boolean;
  waitingForRequest: boolean;
  compacting: boolean;
  executingTool: boolean;
}): boolean {
  return (
    input.active &&
    (input.status === null || input.status === "running") &&
    !input.preparing &&
    !input.stopping &&
    !input.waitingForRequest &&
    !input.compacting &&
    !input.executingTool
  );
}

/** Read only content presence: token batches must not rerender the status label. */
export function thoughtPreviewPhase(
  preview: { runId: string; text: string; reasoning: string } | null,
  runId: string | undefined,
): ThoughtPreviewPhase {
  if (!preview || !runId || preview.runId !== runId) return "inactive";
  if (preview.text) return "responding";
  return preview.reasoning ? "reasoning" : "waiting";
}
