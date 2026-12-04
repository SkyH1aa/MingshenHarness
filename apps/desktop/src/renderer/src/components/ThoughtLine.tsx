import { LoaderCircle, Sparkles } from "lucide-react";
import { memo, useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { tr, useLocale } from "../i18n/index";
import type { LivePreviewStore } from "../lib/live-preview-store";
import { thoughtPreviewPhase } from "../lib/thought-line";
import "./ThoughtLine.css";

// Thought Line material adapted from React Bits (see THIRD_PARTY_NOTICES.md).
// Native disclosure semantics and the run's existing clock remain with the host.
export const ThoughtLine = memo(function ThoughtLine({
  label,
  working,
}: {
  label: string;
  working: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") {
      node.dataset.inView = "true";
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        node.dataset.inView = entry?.isIntersecting ? "true" : "false";
      },
      { threshold: 0 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <span
      ref={ref}
      className="thought-line"
      data-working={working ? "true" : "false"}
      data-in-view="false"
    >
      <Sparkles className="thought-line__glyph" size={14} aria-hidden="true" />
      <span className="thought-line__label">{label}</span>
    </span>
  );
});

export const LiveThoughtStatus = memo(function LiveThoughtStatus({
  store,
  sessionId,
  runId,
  enabled,
  fallbackLabel,
}: {
  store: LivePreviewStore;
  sessionId: string;
  runId: string | undefined;
  enabled: boolean;
  fallbackLabel: string;
}) {
  useLocale();
  const subscribe = useCallback(
    (listener: () => void) => (enabled ? store.subscribe(sessionId, listener) : () => undefined),
    [enabled, store, sessionId],
  );
  const readPhase = useCallback(
    () => (enabled ? thoughtPreviewPhase(store.getSnapshot(sessionId), runId) : "inactive"),
    [enabled, store, sessionId, runId],
  );
  const phase = useSyncExternalStore(subscribe, readPhase, readPhase);
  if (phase === "waiting") return <ThoughtLine label={tr("思考中")} working />;
  return (
    <>
      <LoaderCircle className="spin" aria-hidden="true" size={14} />
      <span>{phase === "responding" ? tr("生成中") : fallbackLabel}</span>
    </>
  );
});
