import type { ChatStreamEvent, SessionRunState } from "../../../shared/domain";
import type { LiveRun } from "./chat-types";
import { isActiveRuntimeRunStatus } from "./format";
import type { LivePreviewStore } from "./live-preview-store";

type PreviewEvent = ChatStreamEvent & { quickPreviewRevision?: number };

interface PendingPreview {
  sessionId: string;
  runId: string | null;
  closedRunId: string | null;
  events: PreviewEvent[];
  lastRevision: number;
}

function previewSessionId(event: PreviewEvent): string | null {
  if (event.type === "session_updated" && event.session.archived) return event.session.id;
  return "sessionId" in event ? event.sessionId : null;
}

/** Reconciles events received before a Quick Chat snapshot with that snapshot. */
export class QuickChatPreview {
  private sessionId: string | null = null;
  private runId: string | null = null;
  private revision = -1;
  private pending: PendingPreview | null = null;

  constructor(private readonly store: LivePreviewStore) {}

  receive(event: PreviewEvent) {
    const revision = event.quickPreviewRevision;
    const sessionId = previewSessionId(event);
    if (!Number.isSafeInteger(revision) || revision === undefined || !sessionId) return;
    if (sessionId !== this.sessionId) {
      this.queue(event, revision);
      return;
    }
    if (revision <= this.revision) return;
    this.revision = revision;
    this.apply(event);
  }

  acceptSnapshot(
    sessionId: string | null,
    revision: number,
    preview: LiveRun | null,
    run: SessionRunState | null,
  ) {
    if (this.sessionId !== sessionId) {
      if (this.sessionId) this.store.forget(this.sessionId);
      this.sessionId = sessionId;
      this.runId = null;
      this.revision = -1;
    }
    if (!sessionId) {
      this.pending = null;
      return;
    }
    if (revision >= this.revision) {
      const active =
        preview && run?.runId === preview.runId && isActiveRuntimeRunStatus(run.status)
          ? preview
          : null;
      if (active) this.store.restore(sessionId, active);
      else this.store.forget(sessionId);
      this.runId = active?.runId ?? null;
      this.revision = revision;
    }
    const pending = this.pending;
    this.pending = null;
    if (pending?.sessionId !== sessionId) return;
    for (const event of pending.events) this.receive(event);
    this.revision = Math.max(this.revision, pending.lastRevision);
  }

  private apply(event: PreviewEvent) {
    const sessionId = previewSessionId(event);
    if (!sessionId) return;
    switch (event.type) {
      case "run_started":
        if (event.kind === "compaction") {
          this.runId = null;
          this.store.forget(sessionId);
        } else {
          this.runId = event.runId;
          this.store.start(sessionId, event.runId);
        }
        break;
      case "assistant_delta":
      case "reasoning_delta":
        if (this.runId === event.runId)
          this.store.append(
            sessionId,
            event.runId,
            event.type === "assistant_delta" ? "text" : "reasoning",
            event.text,
          );
        break;
      case "model_attempt_reset":
      case "assistant_message":
        if (this.runId === event.runId) this.store.reset(sessionId, event.runId);
        break;
      case "runtime_run_updated":
        if (this.runId === event.run.runId && !isActiveRuntimeRunStatus(event.run.status)) {
          this.store.finish(sessionId, event.run.runId);
          this.runId = null;
        }
        break;
      case "run_completed":
      case "run_interrupted":
      case "run_failed":
        if (this.runId === event.runId) {
          this.store.finish(sessionId, event.runId);
          this.runId = null;
        }
        break;
      case "conversation_rewound":
      case "session_removed":
      case "session_updated":
        this.store.forget(sessionId);
        this.runId = null;
        break;
    }
  }

  private queue(event: PreviewEvent, revision: number) {
    const sessionId = previewSessionId(event);
    if (!sessionId) return;
    let pending = this.pending;
    if (!pending || pending.sessionId !== sessionId) {
      pending = {
        sessionId,
        runId: null,
        closedRunId: null,
        events: [],
        lastRevision: -1,
      };
      this.pending = pending;
    }
    if (revision <= pending.lastRevision) return;
    pending.lastRevision = revision;
    if (event.type === "run_started") {
      pending.runId = event.kind === "compaction" ? null : event.runId;
      pending.closedRunId = event.kind === "compaction" ? event.runId : null;
      pending.events = [event];
      return;
    }
    if (
      event.type === "conversation_rewound" ||
      event.type === "session_removed" ||
      event.type === "session_updated"
    ) {
      pending.runId = null;
      pending.events = [event];
      return;
    }
    if (event.type === "assistant_delta" || event.type === "reasoning_delta") {
      if (!pending.runId && pending.closedRunId !== event.runId) pending.runId = event.runId;
      if (pending.runId !== event.runId || !event.text) return;
      // Revisions are needed to discard exactly the events covered by a snapshot.
      // Preserve every later delta; the store chunks text without clipping it.
      pending.events.push(event);
      return;
    }
    if (event.type === "model_attempt_reset" || event.type === "assistant_message") {
      if (pending.runId && pending.runId !== event.runId) return;
      pending.runId = event.runId;
      const start = pending.events.find(
        (item) => item.type === "run_started" && item.runId === event.runId,
      );
      pending.events = start ? [start, event] : [event];
      return;
    }
    const terminalRunId =
      event.type === "runtime_run_updated"
        ? isActiveRuntimeRunStatus(event.run.status)
          ? null
          : event.run.runId
        : event.type === "run_completed" ||
            event.type === "run_interrupted" ||
            event.type === "run_failed"
          ? event.runId
          : null;
    if (terminalRunId && (!pending.runId || pending.runId === terminalRunId)) {
      pending.runId = null;
      pending.closedRunId = terminalRunId;
      pending.events = [event];
    }
  }
}
