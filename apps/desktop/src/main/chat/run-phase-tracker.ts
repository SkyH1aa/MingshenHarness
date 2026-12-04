import { isMeaningfulModelStreamProgress } from "../../shared/model-watchdog";
import type { ModelStreamEvent } from "../providers/model-stream";

export type RunModelPhase = "preparing" | "waiting_model" | "streaming_model" | "retrying_model";

/** Tracks the model portion of an individual run without extending its lifetime. */
export class RunPhaseTracker {
  private readonly runs = new Map<string, { phase: RunModelPhase }>();

  begin(runId: string) {
    const run: { phase: RunModelPhase } = { phase: "preparing" };
    this.runs.set(runId, run);
    const update = (phase: RunModelPhase) => {
      if (this.runs.get(runId) === run) run.phase = phase;
    };
    return {
      requestStarted: () => update("waiting_model"),
      progress: (event: ModelStreamEvent) => {
        if (isMeaningfulModelStreamProgress(event)) update("streaming_model");
      },
      retrying: () => update("retrying_model"),
      requestFinished: () => update("preparing"),
      finish: () => {
        if (this.runs.get(runId) === run) this.runs.delete(runId);
      },
    };
  }

  current(runId: string): RunModelPhase | undefined {
    return this.runs.get(runId)?.phase;
  }
}
