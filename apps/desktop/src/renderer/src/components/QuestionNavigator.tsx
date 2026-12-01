import { MessageSquare } from "lucide-react";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SessionMessage } from "../../../shared/domain";
import type { SessionQuestionMarker } from "../../../shared/session-catalog";
import { tr } from "../i18n/index";
import { questionMarkerAtReadingPosition } from "./question-navigation";

export function QuestionNavigator({
  markers,
  totalQuestions,
  visibleMessages,
  scrollRef,
  onJump,
}: {
  markers: SessionQuestionMarker[];
  totalQuestions: number;
  visibleMessages: readonly SessionMessage[];
  scrollRef: RefObject<HTMLElement | null>;
  onJump: (marker: SessionQuestionMarker) => void;
}) {
  const questions = useMemo(() => markers.slice(0, 20), [markers]);
  const railRef = useRef<HTMLOListElement>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ id: string; x: number; y: number } | null>(null);
  const [dismissedId, setDismissedId] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Replacing a page can preserve both scroll position and content dimensions.
  useEffect(() => {
    const scroll = scrollRef.current;
    const content = scroll?.firstElementChild;
    if (!scroll || !content || questions.length < 2) return;
    let frame: number | null = null;
    const update = () => {
      frame = null;
      const rect = scroll.getBoundingClientRect();
      const readingLine = rect.top + Math.min(100, rect.height * 0.25);
      const nodes = scroll.querySelectorAll<HTMLElement>(".message--user[data-message-id]");
      setActiveId(
        questionMarkerAtReadingPosition(
          questions,
          nodes,
          readingLine,
          scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 8,
        )?.id ?? null,
      );
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(update);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(scroll);
    observer.observe(content);
    scroll.addEventListener("scroll", schedule, { passive: true });
    schedule();
    return () => {
      observer.disconnect();
      scroll.removeEventListener("scroll", schedule);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [questions, scrollRef, visibleMessages]);

  useEffect(() => {
    const rail = railRef.current;
    const active = [...(rail?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (button) => button.getAttribute("aria-controls") === `message-${activeId}`,
    );
    if (!rail || !active || rail.contains(document.activeElement)) return;
    // Only scroll the rail itself: scrollIntoView can also move the conversation.
    const top = active.offsetTop;
    if (top < rail.scrollTop) rail.scrollTop = top;
    else if (top + active.offsetHeight > rail.scrollTop + rail.clientHeight)
      rail.scrollTop = top + active.offsetHeight - rail.clientHeight;
  }, [activeId]);

  useEffect(() => {
    if (!preview) return;
    const clear = () => setPreview(null);
    window.addEventListener("resize", clear);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("resize", clear);
      window.removeEventListener("blur", clear);
    };
  }, [preview]);

  const index = questions.findIndex((question) => question.id === preview?.id);
  const question = questions[index];
  if (questions.length < 2) return null;

  return (
    <nav className="question-nav" aria-label={tr("历史问题导航")}>
      <ol
        ref={railRef}
        className="question-nav__rail"
        onScroll={(event) => {
          const focused = document.activeElement;
          if (focused instanceof HTMLButtonElement && event.currentTarget.contains(focused)) {
            const rect = focused.getBoundingClientRect();
            setPreview((current) =>
              current ? { ...current, x: rect.left - 10, y: rect.top + rect.height / 2 } : null,
            );
          } else setPreview(null);
        }}
      >
        {questions.map((item, itemIndex) => {
          const showPreview = (button: HTMLButtonElement) => {
            const rect = button.getBoundingClientRect();
            setDismissedId(null);
            setPreview({ id: item.id, x: rect.left - 10, y: rect.top + rect.height / 2 });
          };
          return (
            <li key={item.id}>
              <button
                type="button"
                className="question-nav__marker"
                aria-label={tr("跳转到问题 {0}：{1}", [
                  `${item.ordinal} / ${totalQuestions}`,
                  item.title || tr("附件消息"),
                ])}
                aria-controls={`message-${item.id}`}
                aria-current={activeId === item.id ? "location" : undefined}
                aria-describedby={
                  preview?.id === item.id && dismissedId !== item.id
                    ? "question-nav-preview"
                    : undefined
                }
                onPointerEnter={(event) => showPreview(event.currentTarget)}
                onPointerLeave={(event) => {
                  if (document.activeElement !== event.currentTarget) setPreview(null);
                }}
                onFocus={(event) => showPreview(event.currentTarget)}
                onBlur={() => setPreview(null)}
                onClick={() => {
                  setPreview(null);
                  setDismissedId(item.id);
                  onJump(item);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    setPreview(null);
                    setDismissedId(item.id);
                  }
                  const buttons = railRef.current?.querySelectorAll<HTMLButtonElement>("button");
                  if (!buttons) return;
                  const next =
                    event.key === "ArrowDown"
                      ? Math.min(itemIndex + 1, buttons.length - 1)
                      : event.key === "ArrowUp"
                        ? Math.max(itemIndex - 1, 0)
                        : event.key === "Home"
                          ? 0
                          : event.key === "End"
                            ? buttons.length - 1
                            : null;
                  if (next !== null) {
                    event.preventDefault();
                    buttons[next]?.focus({ preventScroll: true });
                    const target = buttons[next];
                    const rail = railRef.current;
                    if (target && rail) {
                      if (target.offsetTop < rail.scrollTop) rail.scrollTop = target.offsetTop;
                      else if (
                        target.offsetTop + target.offsetHeight >
                        rail.scrollTop + rail.clientHeight
                      )
                        rail.scrollTop = target.offsetTop + target.offsetHeight - rail.clientHeight;
                    }
                  }
                }}
              >
                <span aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ol>
      {preview && question && dismissedId !== question.id
        ? createPortal(
            <div
              className="question-nav__preview"
              id="question-nav-preview"
              role="tooltip"
              style={{
                right: Math.max(12, window.innerWidth - preview.x),
                top: Math.max(12, Math.min(preview.y - 56, window.innerHeight - 210)),
              }}
            >
              <div className="question-nav__preview-heading">
                <span>{tr("问题 {0} / {1}", [question.ordinal, totalQuestions])}</span>
                <MessageSquare size={14} aria-hidden="true" />
              </div>
              <strong>{question.title || tr("附件消息")}</strong>
            </div>,
            document.body,
          )
        : null}
    </nav>
  );
}
