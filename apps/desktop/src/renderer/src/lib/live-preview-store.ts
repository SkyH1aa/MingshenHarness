import { useCallback, useSyncExternalStore } from "react";
import { appendStreamText } from "../../../shared/streamed-text";
import type { LiveRun } from "./chat-types";

type Listener = () => void;
type PreviewField = "text" | "reasoning";

interface PreviewEntry {
  published: LiveRun;
  draft: LiveRun;
}

/** A window owns one store. Only mounted previews subscribe to token updates. */
export class LivePreviewStore {
  private readonly entries = new Map<string, PreviewEntry>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly headerListeners = new Set<Listener>();
  private headers: Readonly<Record<string, LiveRun>> = {};
  private readonly dirty = new Set<string>();
  private frame: number | null = null;

  constructor(
    private readonly schedule = (callback: Listener) => window.requestAnimationFrame(callback),
    private readonly cancel = (frame: number) => window.cancelAnimationFrame(frame),
  ) {}

  getHeaders = () => this.headers;
  subscribeHeaders = (listener: Listener) => {
    this.headerListeners.add(listener);
    return () => this.headerListeners.delete(listener);
  };

  getSnapshot(sessionId: string): LiveRun | null {
    return this.entries.get(sessionId)?.published ?? null;
  }

  subscribe(sessionId: string, listener: Listener) {
    const listeners = this.listeners.get(sessionId) ?? new Set<Listener>();
    this.listeners.set(sessionId, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.listeners.delete(sessionId);
    };
  }

  start(sessionId: string, runId: string) {
    const current = this.entries.get(sessionId);
    if (current?.published.runId === runId) return;
    this.flush(sessionId);
    const header = { runId, startedAt: Date.now(), text: "", reasoning: "" };
    this.entries.set(sessionId, { published: header, draft: header });
    this.headers = { ...this.headers, [sessionId]: header };
    for (const listener of this.headerListeners) listener();
    this.notify(sessionId);
  }

  restore(sessionId: string, preview: LiveRun) {
    this.flush(sessionId);
    const current = this.entries.get(sessionId);
    const header = { runId: preview.runId, startedAt: preview.startedAt, text: "", reasoning: "" };
    this.entries.set(sessionId, { published: preview, draft: preview });
    if (!current || current.published.runId !== preview.runId) {
      this.headers = { ...this.headers, [sessionId]: header };
      for (const listener of this.headerListeners) listener();
    }
    this.notify(sessionId);
  }

  append(sessionId: string, runId: string, field: PreviewField, delta: string) {
    const entry = this.entries.get(sessionId);
    if (!entry || entry.published.runId !== runId || !delta) return;
    const chunks = field === "text" ? "textChunks" : "reasoningChunks";
    const tail = field === "text" ? "textTail" : "reasoningTail";
    const next = appendStreamText(
      entry.draft[field],
      entry.draft[chunks],
      delta,
      entry.draft[tail],
    );
    if (entry.draft === entry.published) entry.draft = { ...entry.published };
    entry.draft[field] = next.text;
    if (next.chunks) {
      entry.draft[chunks] = next.chunks;
      entry.draft[tail] = next.tail ?? "";
    }
    this.dirty.add(sessionId);
    if (this.frame === null) {
      this.frame = this.schedule(() => {
        this.frame = null;
        for (const id of this.dirty) this.flush(id);
      });
    }
  }

  flush(sessionId: string) {
    if (!this.dirty.delete(sessionId)) return;
    if (!this.dirty.size && this.frame !== null) {
      this.cancel(this.frame);
      this.frame = null;
    }
    const entry = this.entries.get(sessionId);
    if (entry) {
      entry.published = entry.draft;
      this.notify(sessionId);
    }
  }

  reset(sessionId: string, runId: string) {
    const entry = this.entries.get(sessionId);
    const header = this.headers[sessionId];
    if (!entry || header?.runId !== runId) return;
    this.flush(sessionId);
    entry.draft = entry.published = header;
    this.notify(sessionId);
  }

  finish(sessionId: string, runId: string) {
    if (this.entries.get(sessionId)?.published.runId === runId) this.forget(sessionId);
  }

  forget(sessionId: string) {
    this.flush(sessionId);
    if (!this.entries.delete(sessionId)) return;
    const headers = { ...this.headers };
    delete headers[sessionId];
    this.headers = headers;
    for (const listener of this.headerListeners) listener();
    this.notify(sessionId);
  }

  clear() {
    for (const id of this.entries.keys()) this.forget(id);
  }

  private notify(sessionId: string) {
    for (const listener of this.listeners.get(sessionId) ?? []) listener();
  }
}

export function useLivePreview(store: LivePreviewStore, sessionId: string): LiveRun | null {
  const subscribe = useCallback(
    (listener: Listener) => store.subscribe(sessionId, listener),
    [store, sessionId],
  );
  const read = useCallback(() => store.getSnapshot(sessionId), [store, sessionId]);
  return useSyncExternalStore(subscribe, read);
}
