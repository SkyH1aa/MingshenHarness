import { Globe2, GlobeLock, LoaderCircle, Send, Square, SquarePen, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  ChatStreamEvent,
  ProviderView,
  SessionMessage,
  SessionRunState,
  SessionView,
} from "../../../shared/domain";
import { textOutputProviders } from "../../../shared/model-capabilities";
import type { SessionMessagePage, SessionMessagePageInput } from "../../../shared/session-catalog";
import { useLocale } from "../i18n/index";
import { runtimeText } from "../i18n/runtime";
import { isActiveRuntimeRunStatus } from "../lib/format";
import { mergeHistoryPage } from "../lib/history-page-merge";
import { MAX_SELECTION_MARKDOWN_CHARS } from "../lib/selection-markdown";
import {
  createSideSessionOnce,
  pendingSideSession,
  readSideSession,
  readSideStorage,
  writeSideSession,
  writeSideStorage,
} from "../lib/selection-side-session";
import { useLocalSendPreparation, useStopRequests } from "../lib/use-stop-requests";
import { LargeMessageSource } from "./LargeMessageSource";
import { MarkdownLite } from "./MarkdownLite";
import { sideHistoryAction } from "./selection-side-history";

interface Draft {
  question: string;
  quote: string;
}

interface SelectionSideChatProps {
  parentSessionId: string;
  sourceSession: SessionView;
  providers: ProviderView[];
  selection: { id: number; markdown: string };
  open: boolean;
  maxWidth: number | undefined;
  onClose: () => void;
}

function savedDraft(parentId: string): Draft {
  try {
    const value = JSON.parse(
      readSideStorage(`draft.${parentId}`) ?? "null",
    ) as Partial<Draft> | null;
    return {
      question: typeof value?.question === "string" ? value.question.slice(0, 20_000) : "",
      quote:
        typeof value?.quote === "string" ? value.quote.slice(0, MAX_SELECTION_MARKDOWN_CHARS) : "",
    };
  } catch {
    return { question: "", quote: "" };
  }
}

function saveDraft(parentId: string, draft: Draft): void {
  writeSideStorage(
    `draft.${parentId}`,
    draft.question || draft.quote ? JSON.stringify(draft) : null,
  );
}

function pendingRequest(parentId: string): { signature: string; key: string } | null {
  try {
    const value = JSON.parse(readSideStorage(`pending.${parentId}`) ?? "null") as {
      signature?: unknown;
      key?: unknown;
    } | null;
    return typeof value?.signature === "string" && typeof value.key === "string"
      ? { signature: value.signature, key: value.key }
      : null;
  } catch {
    return null;
  }
}

function messageText(message: SessionMessage): string {
  return message.parts
    .filter(
      (part): part is Extract<(typeof message.parts)[number], { type: "text" }> =>
        part.type === "text",
    )
    .map((part) => part.text)
    .join("\n");
}

function stateForEvent(
  sessionId: string,
  runId: string,
  status: SessionRunState["status"],
): SessionRunState {
  return {
    sessionId,
    runId,
    status,
    startedAt: new Date().toISOString(),
    completedAt: isActiveRuntimeRunStatus(status) ? null : new Date().toISOString(),
  };
}

export function SelectionSideChat({
  parentSessionId,
  sourceSession,
  providers,
  selection,
  open,
  maxWidth,
  onClose,
}: SelectionSideChatProps) {
  const {
    requestStop,
    observeRun,
    isStopping,
    beginSubmission,
    endSubmission,
    hasPendingSubmission,
    stoppingRunId,
  } = useStopRequests();
  const preparationId = `selection-side:${parentSessionId}`;
  const preparation = useLocalSendPreparation(preparationId);
  const locale = useLocale();
  const label = (zh: string, en: string) => (locale === "en" ? en : zh);
  const textProviders = textOutputProviders(providers);
  const models = textProviders.flatMap((provider) =>
    provider.models.map((model) => ({ provider, model })),
  );
  const preferred =
    models.find(
      ({ provider, model }) =>
        provider.id === sourceSession.providerId && model.id === sourceSession.modelId,
    ) ?? models[0];
  const [modelId, setModelId] = useState(preferred?.model.id ?? "");
  const [network, setNetwork] = useState(false);
  const [session, setSession] = useState<SessionView | null>(null);
  const sessionRef = useRef<SessionView | null>(null);
  const [history, setHistory] = useState<SessionMessagePage | null>(null);
  const historyRef = useRef<SessionMessagePage | null>(null);
  const historyRequest = useRef(0);
  const historyNavigation = useRef(0);
  const automaticHistoryRequest = useRef<number | null>(null);
  const historyVersion = useRef(0);
  const historyPending = useRef(false);
  const historyForceLatest = useRef(false);
  const historyRefreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [paging, setPaging] = useState(false);
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const [runState, setRunState] = useState<SessionRunState | null>(null);
  const runRef = useRef<SessionRunState | null>(null);
  const [live, setLive] = useState<{ runId: string; text: string; truncated?: boolean } | null>(
    null,
  );
  const [draft, setDraft] = useState<Draft>(() => savedDraft(parentSessionId));
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(
    Boolean(readSideSession(parentSessionId) || pendingSideSession(parentSessionId)),
  );
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const eventVersion = useRef(0);
  const terminalRuns = useRef(new Set<string>());
  const requestKey = useRef<{ signature: string; key: string } | null>(
    pendingRequest(parentSessionId),
  );
  const mounted = useRef(true);
  const appliedSelection = useRef<number | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const messagesRef = useRef<HTMLElement>(null);
  const followMessages = useRef(true);
  const historyScroll = useRef<"start" | "end" | "preserve" | null>(null);
  const historyAnchor = useRef<{ id: string; top: number } | null>(null);
  const active = isActiveRuntimeRunStatus(runState?.status);
  const stoppingRun = session ? stoppingRunId(session.id) : undefined;
  const stopping = Boolean(
    preparation.current?.cancelled ||
      (session &&
        (isStopping(session.id, active ? runState?.runId : undefined) ||
          isStopping(session.id, stoppingRun))),
  );
  const choice = models.find(({ model }) => model.id === modelId);
  const messages = history?.messages ?? [];

  const setCurrentSession = useCallback((next: SessionView | null) => {
    sessionRef.current = next;
    setSession(next);
  }, []);
  const setCurrentRun = useCallback((next: SessionRunState | null) => {
    runRef.current = next;
    setRunState(next);
  }, []);
  const updateHistory = useCallback((next: SessionMessagePage | null) => {
    historyRef.current = next;
    setHistory(next);
  }, []);
  const markHistoryNavigation = useCallback(() => {
    historyNavigation.current += 1;
    historyForceLatest.current = false;
    if (historyRefreshTimer.current !== null) {
      clearTimeout(historyRefreshTimer.current);
      historyRefreshTimer.current = null;
    }
    if (automaticHistoryRequest.current === historyRequest.current) {
      historyRequest.current += 1;
      automaticHistoryRequest.current = null;
      historyPending.current = false;
      setPaging(false);
    }
  }, []);

  const loadHistory = useCallback(
    async (
      sessionId: string,
      cursor: Omit<SessionMessagePageInput, "sessionId" | "limit" | "includeQuestions">,
      scroll: "start" | "end" | "preserve",
    ) => {
      const request = ++historyRequest.current;
      historyPending.current = true;
      setPaging(true);
      try {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const version = historyVersion.current;
          const page = await window.mingshen.getSessionMessagePage({
            sessionId,
            ...cursor,
            limit: 100,
            ...((cursor.beforeSeq !== undefined || cursor.afterSeq !== undefined) &&
            historyRef.current
              ? { totalHint: historyRef.current.total }
              : {}),
          });
          if (
            !mounted.current ||
            sessionRef.current?.id !== sessionId ||
            historyRequest.current !== request
          )
            return;
          if (historyVersion.current !== version) continue;
          if (
            scroll === "preserve" &&
            (cursor.beforeSeq !== undefined || cursor.afterSeq !== undefined)
          ) {
            const element = messagesRef.current;
            const top = element?.getBoundingClientRect().top ?? 0;
            const anchor = [
              ...(element?.querySelectorAll<HTMLElement>("[data-message-id]") ?? []),
            ].find((item) => item.getBoundingClientRect().bottom > top);
            historyAnchor.current = anchor?.dataset.messageId
              ? { id: anchor.dataset.messageId, top: anchor.getBoundingClientRect().top }
              : null;
          }
          historyScroll.current = scroll;
          if (scroll !== "preserve") followMessages.current = scroll === "end" && !page.hasLater;
          updateHistory(mergeHistoryPage(historyRef.current, page, cursor));
          return;
        }
        throw new Error(
          localeRef.current === "en"
            ? "Chat history changed while loading. Please try again."
            : "加载时对话历史发生变化，请重试。",
        );
      } finally {
        if (mounted.current && historyRequest.current === request) {
          historyPending.current = false;
          setPaging(false);
        }
      }
    },
    [updateHistory],
  );

  const queueHistoryRefresh = useCallback(
    (sessionId: string, forceLatest = false) => {
      historyForceLatest.current ||= forceLatest;
      if (historyRefreshTimer.current !== null) clearTimeout(historyRefreshTimer.current);
      historyRefreshTimer.current = setTimeout(() => {
        historyRefreshTimer.current = null;
        const force = historyForceLatest.current;
        historyForceLatest.current = false;
        if (
          !mounted.current ||
          sessionRef.current?.id !== sessionId ||
          (!force && historyRef.current?.hasLater)
        )
          return;
        if (historyPending.current && !force) return;
        const scroll = force || followMessages.current ? "end" : "preserve";
        const lastSeq = historyRef.current?.lastSeq;
        const cursor = !force && lastSeq != null ? { afterSeq: lastSeq } : {};
        void loadHistory(sessionId, cursor, scroll).catch((cause: unknown) => {
          if (mounted.current && sessionRef.current?.id === sessionId)
            setError(runtimeText(cause instanceof Error ? cause.message : String(cause)));
        });
      }, 50);
    },
    [loadHistory],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: follow visible changes while the reader is near the bottom.
  useLayoutEffect(() => {
    const element = messagesRef.current;
    if (!open || !element) return;
    if (historyAnchor.current) {
      const anchor = [...element.querySelectorAll<HTMLElement>("[data-message-id]")].find(
        (item) => item.dataset.messageId === historyAnchor.current?.id,
      );
      if (anchor)
        element.scrollTop += anchor.getBoundingClientRect().top - historyAnchor.current.top;
      historyAnchor.current = null;
      historyScroll.current = null;
    } else if (historyScroll.current) {
      if (historyScroll.current !== "preserve")
        element.scrollTop = historyScroll.current === "start" ? 0 : element.scrollHeight;
      historyScroll.current = null;
    } else if (followMessages.current) element.scrollTop = element.scrollHeight;
  }, [history, live, active, open]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      historyRequest.current += 1;
      historyForceLatest.current = false;
      if (historyRefreshTimer.current !== null) clearTimeout(historyRefreshTimer.current);
    };
  }, []);

  useEffect(() => {
    saveDraft(parentSessionId, draft);
  }, [parentSessionId, draft]);

  useEffect(() => {
    if (appliedSelection.current === selection.id) return;
    appliedSelection.current = selection.id;
    const current = draftRef.current;
    const combined = current.quote
      ? `${current.quote}\n\n${selection.markdown}`
      : selection.markdown;
    if (combined.length > MAX_SELECTION_MARKDOWN_CHARS)
      setError(
        locale === "en"
          ? "The selected references are too long. Remove the current reference first."
          : "引用内容过长，请先移除已有引用。",
      );
    else setDraft({ ...current, quote: combined });
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [selection.id, selection.markdown, locale]);

  useEffect(() => {
    const unsubscribe = window.mingshen.onRuntimeEvent((event: ChatStreamEvent) => {
      const currentId = sessionRef.current?.id;
      if ("sessionId" in event && event.sessionId !== currentId) {
        if (event.type === "runtime_run_updated")
          observeRun(event.sessionId, event.run.runId, isActiveRuntimeRunStatus(event.run.status));
        else if (
          event.type === "run_completed" ||
          event.type === "run_failed" ||
          event.type === "run_interrupted"
        )
          observeRun(event.sessionId, event.runId, false);
      }
      if (!currentId) return;
      if (event.type === "session_updated") {
        if (event.session.id === currentId) {
          setCurrentSession(event.session);
          setModelId(event.session.modelId ?? "");
          setNetwork(event.session.chatNetworkEnabled !== false);
        }
        return;
      }
      if (!("sessionId" in event) || event.sessionId !== currentId) return;
      if (event.type === "session_removed") {
        writeSideSession(parentSessionId, null);
        historyRequest.current += 1;
        historyVersion.current += 1;
        historyPending.current = false;
        historyForceLatest.current = false;
        setPaging(false);
        setCurrentSession(null);
        setCurrentRun(null);
        updateHistory(null);
        setLive(null);
        return;
      }
      if (event.type === "runtime_run_updated") {
        eventVersion.current += 1;
        const next: SessionRunState = {
          sessionId: currentId,
          runId: event.run.runId,
          startedAt: event.run.startedAt ?? event.run.createdAt,
          completedAt: event.run.completedAt,
          status: event.run.status,
        };
        const previous = runRef.current;
        if (terminalRuns.current.has(next.runId) && isActiveRuntimeRunStatus(next.status)) return;
        if (
          previous &&
          previous.runId !== next.runId &&
          Date.parse(next.startedAt) < Date.parse(previous.startedAt)
        )
          return;
        observeRun(currentId, next.runId, isActiveRuntimeRunStatus(next.status));
        if (!isActiveRuntimeRunStatus(next.status)) {
          terminalRuns.current.add(next.runId);
          setLive((current) => (current?.runId === next.runId ? null : current));
          if (next.status === "failed" || next.status === "blocked_policy")
            setError(runtimeText(event.run.terminalReason ?? next.status));
        }
        setCurrentRun(next);
        return;
      }
      if (event.type === "run_started") {
        eventVersion.current += 1;
        if (terminalRuns.current.has(event.runId)) return;
        const previous = runRef.current;
        if (previous && isActiveRuntimeRunStatus(previous.status) && previous.runId !== event.runId)
          return;
        setCurrentRun(stateForEvent(currentId, event.runId, "running"));
        setLive({ runId: event.runId, text: "" });
        setError(null);
        return;
      }
      if (event.type === "user_message" || event.type === "assistant_message") {
        historyVersion.current += 1;
        const action = sideHistoryAction(historyRef.current, event.message);
        if (action !== "none") queueHistoryRefresh(currentId, action === "rewind");
        if (event.type === "assistant_message")
          setLive((current) => (current?.runId === event.runId ? null : current));
        return;
      }
      if (event.type === "model_attempt_reset") {
        if (
          runRef.current?.runId === event.runId &&
          isActiveRuntimeRunStatus(runRef.current.status)
        )
          setLive({ runId: event.runId, text: "" });
        return;
      }
      if (event.type === "assistant_delta") {
        if (
          runRef.current?.runId !== event.runId ||
          !isActiveRuntimeRunStatus(runRef.current.status)
        )
          return;
        setLive((current) => {
          const combined = (current?.runId === event.runId ? current.text : "") + event.text;
          const maximum = 64 * 1024;
          return {
            runId: event.runId,
            text: combined.slice(-maximum),
            truncated: Boolean(current?.truncated) || combined.length > maximum,
          };
        });
        return;
      }
      if (
        event.type === "run_completed" ||
        event.type === "run_failed" ||
        event.type === "run_interrupted"
      ) {
        observeRun(currentId, event.runId, false);
        eventVersion.current += 1;
        terminalRuns.current.add(event.runId);
        if (runRef.current?.runId !== event.runId) return;
        setCurrentRun({
          ...runRef.current,
          status:
            event.type === "run_completed"
              ? "completed"
              : event.type === "run_failed"
                ? "failed"
                : "interrupted",
          completedAt: new Date().toISOString(),
        });
        setLive((current) => (current?.runId === event.runId ? null : current));
        if (event.type === "run_failed") setError(runtimeText(event.error));
        historyVersion.current += 1;
        if (!historyRef.current?.hasLater) queueHistoryRefresh(currentId);
      }
    });
    return unsubscribe;
  }, [
    parentSessionId,
    queueHistoryRefresh,
    setCurrentRun,
    setCurrentSession,
    updateHistory,
    observeRun,
  ]);

  useEffect(() => {
    let cancelled = false;
    const savedId = readSideSession(parentSessionId);
    const pending = pendingSideSession(parentSessionId);
    if (!savedId && !pending) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const version = eventVersion.current;
    void (pending ?? window.mingshen.getSession(savedId as string))
      .then(async (restored) => {
        if (cancelled) return;
        if (restored?.agentMode !== "chat") {
          writeSideSession(parentSessionId, null);
          return;
        }
        setCurrentSession(restored);
        setModelId(restored.modelId ?? "");
        setNetwork(restored.chatNetworkEnabled !== false);
        const [, status] = await Promise.all([
          loadHistory(restored.id, {}, "end"),
          window.mingshen.getSessionRunState(restored.id),
        ]);
        if (cancelled || sessionRef.current?.id !== restored.id) return;
        if (eventVersion.current === version) setCurrentRun(status);
      })
      .catch((cause: unknown) => {
        if (!cancelled)
          setError(runtimeText(cause instanceof Error ? cause.message : String(cause)));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadHistory, parentSessionId, setCurrentRun, setCurrentSession]);

  const updateSession = async (patch: {
    modelId?: string;
    providerId?: string;
    chatNetworkEnabled?: boolean;
  }) => {
    if (
      busyRef.current ||
      active ||
      stoppingRun ||
      preparation.current ||
      (session && hasPendingSubmission(session.id)) ||
      loading
    )
      return;
    const current = sessionRef.current;
    if (!current) {
      if (patch.modelId !== undefined) setModelId(patch.modelId);
      if (patch.chatNetworkEnabled !== undefined) setNetwork(patch.chatNetworkEnabled);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      const updated = await window.mingshen.updateSession({ sessionId: current.id, ...patch });
      if (mounted.current && sessionRef.current?.id === current.id) {
        setCurrentSession(updated);
        setModelId(updated.modelId ?? "");
        setNetwork(updated.chatNetworkEnabled !== false);
      }
      setError(null);
    } catch (cause) {
      setError(runtimeText(cause instanceof Error ? cause.message : String(cause)));
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const send = async () => {
    if (
      busyRef.current ||
      preparation.current ||
      stoppingRun ||
      (session && hasPendingSubmission(session.id)) ||
      active ||
      loading ||
      session?.archived ||
      !choice ||
      !draft.question.trim()
    )
      return;
    const preparationToken = preparation.begin(preparationId);
    if (!preparationToken) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const snapshot = { ...draftRef.current };
    const navigation = historyNavigation.current;
    const text = [snapshot.quote, snapshot.question.trim()].filter(Boolean).join("\n\n");
    try {
      let current = sessionRef.current;
      if (!current) {
        current = await createSideSessionOnce(parentSessionId, () =>
          window.mingshen.createSession({
            title: label("侧边对话", "Side chat"),
            agentMode: "chat",
            providerId: choice.provider.id,
            modelId: choice.model.id,
            workspacePath: null,
            reasoningLevel: null,
            permissionMode: "request_approval",
            chatNetworkEnabled: network,
          }),
        );
        if (mounted.current) setCurrentSession(current);
        else sessionRef.current = current;
      }
      if (preparationToken.cancelled) return;
      const signature = JSON.stringify([current.id, text]);
      if (requestKey.current?.signature !== signature)
        requestKey.current = { signature, key: crypto.randomUUID() };
      writeSideStorage(`pending.${parentSessionId}`, JSON.stringify(requestKey.current));
      const version = eventVersion.current;
      const idempotencyKey = requestKey.current.key;
      beginSubmission(current.id, idempotencyKey);
      preparation.finish(preparationId, preparationToken);
      let result: { runId: string };
      try {
        result = await window.mingshen.sendChat({
          sessionId: current.id,
          text,
          idempotencyKey,
        });
      } catch (cause) {
        endSubmission(current.id, idempotencyKey);
        throw cause;
      }
      endSubmission(current.id, idempotencyKey, result.runId);
      requestKey.current = null;
      const storedPending = pendingRequest(parentSessionId);
      if (storedPending?.signature === signature)
        writeSideStorage(`pending.${parentSessionId}`, null);
      const saved = savedDraft(parentSessionId);
      if (saved.question === snapshot.question && saved.quote === snapshot.quote)
        saveDraft(parentSessionId, { question: "", quote: "" });
      if (!mounted.current || sessionRef.current?.id !== current.id) return;
      setDraft((value) =>
        value.question === snapshot.question && value.quote === snapshot.quote
          ? { question: "", quote: "" }
          : value,
      );
      if (eventVersion.current === version)
        setCurrentRun(stateForEvent(current.id, result.runId, "running"));
      if (historyNavigation.current === navigation) {
        const refresh = loadHistory(current.id, {}, "end");
        const request = historyRequest.current;
        automaticHistoryRequest.current = request;
        void refresh
          .catch((cause: unknown) => {
            if (
              mounted.current &&
              sessionRef.current?.id === current.id &&
              historyNavigation.current === navigation &&
              historyRequest.current === request
            )
              setError(runtimeText(cause instanceof Error ? cause.message : String(cause)));
          })
          .finally(() => {
            if (automaticHistoryRequest.current === request) automaticHistoryRequest.current = null;
          });
      }
      void window.mingshen
        .getSessionRunState(current.id)
        .then((status) => {
          if (!mounted.current || sessionRef.current?.id !== current?.id) return;
          if (eventVersion.current === version && status) setCurrentRun(status);
        })
        .catch(() => undefined);
    } catch (cause) {
      if (mounted.current)
        setError(runtimeText(cause instanceof Error ? cause.message : String(cause)));
      const current = sessionRef.current;
      if (current) {
        const version = eventVersion.current;
        void window.mingshen
          .getSessionRunState(current.id)
          .then((status) => {
            if (!mounted.current || sessionRef.current?.id !== current.id) return;
            if (eventVersion.current === version) setCurrentRun(status);
          })
          .catch(() => undefined);
      }
    } finally {
      preparation.finish(preparationId, preparationToken);
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const stop = async () => {
    if (preparation.cancel(preparationId)) return;
    const current = sessionRef.current;
    const running = runRef.current;
    if (!current) return;
    const runId = running && isActiveRuntimeRunStatus(running.status) ? running.runId : undefined;
    if (!runId && !hasPendingSubmission(current.id)) return;
    try {
      await requestStop(current.id, runId);
    } catch (cause) {
      if (
        mounted.current &&
        sessionRef.current?.id === current.id &&
        (!runId || runRef.current?.runId === runId)
      )
        setError(runtimeText(cause instanceof Error ? cause.message : String(cause)));
    }
  };

  const newChat = () => {
    if (
      active ||
      stoppingRun ||
      busyRef.current ||
      preparation.current ||
      (session && hasPendingSubmission(session.id))
    )
      return;
    writeSideSession(parentSessionId, null);
    historyRequest.current += 1;
    historyVersion.current += 1;
    historyPending.current = false;
    historyForceLatest.current = false;
    setPaging(false);
    setCurrentSession(null);
    setCurrentRun(null);
    updateHistory(null);
    setLive(null);
    setError(null);
    requestKey.current = null;
    writeSideStorage(`pending.${parentSessionId}`, null);
  };

  const navigateHistory = (direction: "earlier" | "later") => {
    markHistoryNavigation();
    const current = sessionRef.current;
    const page = historyRef.current;
    if (!current || !page || historyPending.current) return;
    const sequence = direction === "earlier" ? page.firstSeq : page.lastSeq;
    if ((direction === "earlier" && !page.hasEarlier) || (direction === "later" && !page.hasLater))
      return;
    if (sequence === null) return;
    const cursor = direction === "earlier" ? { beforeSeq: sequence } : { afterSeq: sequence };
    setError(null);
    void loadHistory(current.id, cursor, "preserve").catch((cause: unknown) => {
      if (mounted.current && sessionRef.current?.id === current.id)
        setError(runtimeText(cause instanceof Error ? cause.message : String(cause)));
    });
  };

  return (
    <aside
      className="selection-side-chat"
      data-testid="selection-side-chat"
      data-session-id={session?.id ?? ""}
      hidden={!open}
      style={{ maxWidth }}
      aria-label={label("侧边聊天", "Side chat")}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !document.querySelector('[role="dialog"], [role="alertdialog"]')
        ) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="selection-side-chat__header">
        <div>
          <strong>{label("侧边聊天", "Side chat")}</strong>
          <small>ChatAgent</small>
        </div>
        <div className="selection-side-chat__actions">
          <button
            type="button"
            data-testid="selection-side-new"
            onClick={newChat}
            disabled={
              busy ||
              active ||
              Boolean(stoppingRun) ||
              loading ||
              Boolean(preparation.current) ||
              Boolean(session && hasPendingSubmission(session.id))
            }
            title={label("新建侧边对话", "New side chat")}
            aria-label={label("新建侧边对话", "New side chat")}
          >
            <SquarePen size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            data-testid="selection-side-close"
            onClick={onClose}
            title={label("关闭侧边聊天", "Close side chat")}
            aria-label={label("关闭侧边聊天", "Close side chat")}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>
      </header>
      <div className="selection-side-chat__settings">
        <label className="selection-side-chat__model">
          <span className="selection-side-chat__sr">{label("模型", "Model")}</span>
          <select
            data-testid="selection-side-model"
            value={choice?.model.id ?? ""}
            disabled={
              busy ||
              active ||
              Boolean(stoppingRun) ||
              loading ||
              Boolean(preparation.current) ||
              Boolean(session && hasPendingSubmission(session.id)) ||
              session?.archived
            }
            onChange={(event) => {
              const next = models.find(({ model }) => model.id === event.target.value);
              if (next)
                void updateSession({ modelId: next.model.id, providerId: next.provider.id });
            }}
          >
            {!choice ? <option value="">{label("选择模型", "Select model")}</option> : null}
            {textProviders.map((provider) => (
              <optgroup key={provider.id} label={provider.name}>
                {provider.models.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.displayName}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <button
          className="selection-side-chat__network"
          type="button"
          data-testid="selection-side-network"
          aria-pressed={network}
          disabled={
            busy ||
            active ||
            Boolean(stoppingRun) ||
            loading ||
            Boolean(preparation.current) ||
            Boolean(session && hasPendingSubmission(session.id)) ||
            session?.archived
          }
          onClick={() => void updateSession({ chatNetworkEnabled: !network })}
          title={
            network
              ? label("禁止联网", "Disable web access")
              : label("允许联网", "Enable web access")
          }
        >
          {network ? (
            <Globe2 size={15} aria-hidden="true" />
          ) : (
            <GlobeLock size={15} aria-hidden="true" />
          )}
          <span>{network ? label("联网", "Web on") : label("离线", "Web off")}</span>
        </button>
      </div>
      <section
        ref={messagesRef}
        className="selection-side-chat__messages"
        aria-live="polite"
        aria-label={label("侧边对话记录", "Side chat history")}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Scrollable history needs keyboard focus.
        tabIndex={0}
        onWheel={(event) => {
          markHistoryNavigation();
          const element = event.currentTarget;
          if (event.deltaY < 0 && element.scrollTop < 120) navigateHistory("earlier");
          else if (
            event.deltaY > 0 &&
            element.scrollHeight - element.clientHeight - element.scrollTop < 120
          )
            navigateHistory("later");
        }}
        onTouchMove={markHistoryNavigation}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget && event.pointerType !== "touch")
            markHistoryNavigation();
        }}
        onKeyDown={(event) => {
          if (
            ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)
          ) {
            markHistoryNavigation();
            const element = event.currentTarget;
            if (["ArrowUp", "PageUp", "Home"].includes(event.key) && element.scrollTop < 120)
              navigateHistory("earlier");
            else if (
              ["ArrowDown", "PageDown", "End", " "].includes(event.key) &&
              element.scrollHeight - element.clientHeight - element.scrollTop < 120
            )
              navigateHistory("later");
          }
        }}
        onScroll={(event) => {
          const element = event.currentTarget;
          followMessages.current =
            element.scrollHeight - element.clientHeight - element.scrollTop < 48;
          if (!historyPending.current) {
            if (element.scrollTop < 120 && historyRef.current?.hasEarlier)
              navigateHistory("earlier");
            else if (
              element.scrollHeight - element.clientHeight - element.scrollTop < 120 &&
              historyRef.current?.hasLater
            )
              navigateHistory("later");
          }
        }}
      >
        {loading ? (
          <p className="selection-side-chat__status">
            <LoaderCircle className="spin" size={15} />
            {label("正在恢复对话…", "Restoring chat...")}
          </p>
        ) : null}
        {session?.archived ? (
          <p className="selection-side-chat__status">
            {label(
              "此对话已归档，请新建侧边对话继续。",
              "This chat is archived. Start a new side chat to continue.",
            )}
          </p>
        ) : null}
        {paging ? (
          <p className="selection-side-chat__status selection-side-chat__paging">
            {label("正在加载消息…", "Loading messages...")}
          </p>
        ) : null}
        {messages
          .filter(
            (message) =>
              (message.role !== "tool" && messageText(message)) ||
              history?.truncatedMessageIds.includes(message.id),
          )
          .map((message) => (
            <article
              key={message.id}
              className={`selection-side-chat__message selection-side-chat__message--${message.role}`}
              data-testid="selection-side-message"
              data-message-id={message.id}
            >
              <small>
                {message.role === "user"
                  ? label("你", "You")
                  : message.role === "tool"
                    ? label("工具", "Tool")
                    : "Mingshen"}
              </small>
              <MarkdownLite
                text={
                  history?.truncatedMessageIds.includes(message.id)
                    ? label(
                        "此消息超过显示预算，原文保留，可按需分段查看。",
                        "This message exceeds the display budget. View its complete source in sections.",
                      )
                    : messageText(message)
                }
                allowLocalFiles={false}
                onOpenError={setError}
              />
              {history?.truncatedMessageIds.includes(message.id) ? (
                <LargeMessageSource sessionId={message.sessionId} messageId={message.id} />
              ) : null}
            </article>
          ))}
        {!history?.hasLater && live?.text ? (
          <article className="selection-side-chat__message selection-side-chat__message--assistant">
            <small>Mingshen</small>
            {live.truncated ? (
              <small className="selection-side-chat__truncated">
                {label("仅显示最新回复片段。", "Showing the latest part of the response.")}
              </small>
            ) : null}
            <MarkdownLite
              streaming
              text={live.text}
              allowLocalFiles={false}
              onOpenError={setError}
            />
          </article>
        ) : null}
        {active ? (
          <p className="selection-side-chat__status">
            <LoaderCircle className="spin" size={15} />
            {label("正在回复…", "Responding...")}
          </p>
        ) : null}
      </section>
      {error ? (
        <p className="selection-side-chat__error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="selection-side-chat__composer">
        {draft.quote ? (
          <div className="selection-side-chat__quote" data-testid="selection-side-quote">
            <div>
              <MarkdownLite text={draft.quote} allowLocalFiles={false} onOpenError={setError} />
            </div>
            <button
              type="button"
              onClick={() => setDraft((current) => ({ ...current, quote: "" }))}
              title={label("移除引用", "Remove reference")}
              aria-label={label("移除引用", "Remove reference")}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        ) : null}
        <textarea
          ref={inputRef}
          data-testid="selection-side-input"
          value={draft.question}
          maxLength={20_000}
          placeholder={label("询问选中的内容", "Ask about the selection")}
          aria-label={label("侧边聊天消息", "Side chat message")}
          onChange={(event) =>
            setDraft((current) => ({ ...current, question: event.target.value }))
          }
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
              event.preventDefault();
              void send();
            }
          }}
        />
        <div className="selection-side-chat__composer-actions">
          {active ||
          stoppingRun ||
          preparation.current ||
          (session && hasPendingSubmission(session.id)) ? (
            <button
              type="button"
              data-testid="selection-side-stop"
              onClick={() => void stop()}
              disabled={stopping}
              aria-busy={stopping}
              title={
                stopping ? label("正在停止…", "Stopping…") : label("停止回复", "Stop response")
              }
              aria-label={
                stopping ? label("正在停止…", "Stopping…") : label("停止回复", "Stop response")
              }
            >
              {stopping ? (
                <LoaderCircle className="spin" size={15} aria-hidden="true" />
              ) : (
                <Square size={15} aria-hidden="true" />
              )}
            </button>
          ) : (
            <button
              type="button"
              data-testid="selection-side-send"
              onClick={() => void send()}
              disabled={
                busy || loading || Boolean(session?.archived) || !choice || !draft.question.trim()
              }
              title={label("发送", "Send")}
              aria-label={label("发送", "Send")}
            >
              <Send size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
