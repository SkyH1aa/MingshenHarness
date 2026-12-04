import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ProviderView, SessionView } from "../../../shared/domain";
import { useLocale } from "../i18n/index";
import {
  cloneSelectionContent,
  MAX_SELECTION_CHARS,
  MAX_SELECTION_MARKDOWN_CHARS,
  quoteSelection,
  selectionFragmentToMarkdown,
  selectionToolbarPosition,
} from "../lib/selection-markdown";
import { selectionSideChatMaxWidth } from "../lib/selection-side-chat-layout";
import { SelectionSideChat } from "./SelectionSideChat";
import "./ConversationSelectionTools.css";

interface ConversationSelectionToolsProps {
  scrollRef: RefObject<HTMLElement | null>;
  session: SessionView | null;
  providers: ProviderView[];
  onAppendQuote: (markdown: string) => void;
  disabled?: boolean;
}

interface SelectionMenu {
  messageId: string;
  content: Element;
  markdown: string;
  tooLong: boolean;
  position: { left: number; top: number };
}

interface SideContext {
  parent: SessionView;
  selection: { id: number; markdown: string };
}

function containingMessageContent(node: Node | null): Element | null {
  const element = node?.nodeType === 1 ? (node as Element) : node?.parentElement;
  if (
    element?.closest(
      "button, input, textarea, select, [contenteditable='true'], .markdown-code-toolbar",
    )
  )
    return null;
  return element?.closest(".message__content") ?? null;
}

export function ConversationSelectionTools({
  scrollRef,
  session,
  providers,
  onAppendQuote,
  disabled = false,
}: ConversationSelectionToolsProps) {
  const locale = useLocale();
  const label = (zh: string, en: string) => (locale === "en" ? en : zh);
  const [menu, setMenu] = useState<SelectionMenu | null>(null);
  const [side, setSide] = useState<SideContext | null>(null);
  const [sideOpen, setSideOpen] = useState(false);
  const [sideMaxWidth, setSideMaxWidth] = useState<number>();
  const toolbarRef = useRef<HTMLDivElement>(null);
  const sequence = useRef(0);

  useLayoutEffect(() => {
    if (!sideOpen) return;
    const scroll = scrollRef.current;
    if (!scroll) return;
    const composer = scroll
      .closest(".chat-view")
      ?.querySelector<HTMLElement>('[data-testid="chat-composer-input"]');
    const update = () =>
      setSideMaxWidth(
        selectionSideChatMaxWidth(window.innerWidth, [
          scroll.getBoundingClientRect().left,
          ...(composer ? [composer.getBoundingClientRect().left] : []),
        ]),
      );
    update();
    const observer = new ResizeObserver(update);
    observer.observe(scroll);
    if (composer) observer.observe(composer);
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [sideOpen, scrollRef]);

  const captureSelection = useCallback(() => {
    const scroll = scrollRef.current;
    const selected = window.getSelection();
    if (
      !session ||
      disabled ||
      !scroll ||
      !selected ||
      selected.rangeCount !== 1 ||
      selected.isCollapsed
    ) {
      setMenu(null);
      return;
    }
    const range = selected.getRangeAt(0);
    const start = containingMessageContent(range.startContainer);
    const end = containingMessageContent(range.endContainer);
    if (!start || start !== end || !scroll.contains(start)) {
      setMenu(null);
      return;
    }
    const article = start.closest<HTMLElement>(".message[data-message-id]");
    const messageId = article?.dataset.messageId;
    if (!article || !messageId || !scroll.contains(article)) {
      setMenu(null);
      return;
    }
    const raw = selected.toString();
    if (!raw.trim()) {
      setMenu(null);
      return;
    }
    const rawTooLong = raw.length > MAX_SELECTION_CHARS;
    const markdown = rawTooLong
      ? ""
      : selectionFragmentToMarkdown(cloneSelectionContent(range, start));
    if (!rawTooLong && !markdown.trim()) {
      setMenu(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    setMenu({
      messageId,
      content: start,
      markdown,
      tooLong: rawTooLong || markdown.length > MAX_SELECTION_MARKDOWN_CHARS,
      position: selectionToolbarPosition(rect, {
        width: window.innerWidth,
        height: window.innerHeight,
      }),
    });
  }, [disabled, scrollRef, session]);

  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(captureSelection);
    };
    const keyUp = (event: KeyboardEvent) => {
      if (event.shiftKey || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a"))
        schedule();
    };
    const pointerDown = (event: PointerEvent) => {
      if (!toolbarRef.current?.contains(event.target as Node)) setMenu(null);
    };
    const close = () => setMenu(null);
    const selectionChanged = () => {
      const selected = window.getSelection();
      if (
        (!selected || selected.isCollapsed) &&
        !toolbarRef.current?.contains(document.activeElement)
      )
        close();
    };
    document.addEventListener("pointerup", schedule);
    document.addEventListener("pointerdown", pointerDown);
    document.addEventListener("keyup", keyUp);
    document.addEventListener("selectionchange", selectionChanged);
    scroll.addEventListener("scroll", close, { passive: true });
    window.addEventListener("resize", close);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerup", schedule);
      document.removeEventListener("pointerdown", pointerDown);
      document.removeEventListener("keyup", keyUp);
      document.removeEventListener("selectionchange", selectionChanged);
      scroll.removeEventListener("scroll", close);
      window.removeEventListener("resize", close);
    };
  }, [captureSelection, scrollRef]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: switching the source invalidates its selection.
  useEffect(() => {
    setMenu(null);
    setSideOpen(false);
  }, [session?.id]);

  useEffect(() => {
    if (!menu) return;
    const observer = new MutationObserver(() => setMenu(null));
    observer.observe(menu.content, { childList: true, characterData: true, subtree: true });
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenu(null);
      } else if (
        event.key === "Tab" &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !toolbarRef.current?.contains(document.activeElement) &&
        !(document.activeElement as HTMLElement | null)?.closest(
          "input, textarea, select, [contenteditable='true']",
        )
      ) {
        event.preventDefault();
        toolbarRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
      }
    };
    document.addEventListener("keydown", keyDown);
    return () => {
      observer.disconnect();
      document.removeEventListener("keydown", keyDown);
    };
  }, [menu]);

  const takeSelection = (target: "draft" | "side") => {
    if (!session || disabled || !menu || menu.tooLong || !menu.content.isConnected) return;
    const markdown = quoteSelection(menu.markdown);
    if (target === "draft") onAppendQuote(markdown);
    else {
      setSide({ parent: session, selection: { id: ++sequence.current, markdown } });
      setSideOpen(true);
    }
    window.getSelection()?.removeAllRanges();
    setMenu(null);
  };

  return createPortal(
    <>
      {menu ? (
        <div
          ref={toolbarRef}
          className="selection-toolbar"
          data-testid="selection-toolbar"
          data-message-id={menu.messageId}
          role="toolbar"
          aria-label={label("选中文字操作", "Selected text actions")}
          style={{ left: menu.position.left, top: menu.position.top }}
          onMouseDown={(event) => event.preventDefault()}
        >
          <button
            type="button"
            data-testid="selection-add-to-chat"
            disabled={menu.tooLong || disabled}
            onClick={() => takeSelection("draft")}
          >
            {label("添加到对话", "Add to chat")}
          </button>
          <button
            type="button"
            data-testid="selection-open-side-chat"
            disabled={menu.tooLong || disabled}
            onClick={() => takeSelection("side")}
          >
            {label("在侧边聊天中提问", "Ask in side chat")}
          </button>
          {menu.tooLong ? (
            <span role="status">
              {label("选择内容不能超过 12,000 字符。", "Select at most 12,000 characters.")}
            </span>
          ) : null}
        </div>
      ) : null}
      {side ? (
        <SelectionSideChat
          key={side.parent.id}
          parentSessionId={side.parent.id}
          sourceSession={side.parent}
          providers={providers}
          selection={side.selection}
          open={sideOpen}
          maxWidth={sideMaxWidth}
          onClose={() => {
            setSideOpen(false);
            const scroll = scrollRef.current;
            if (scroll) {
              if (!scroll.hasAttribute("tabindex")) scroll.tabIndex = -1;
              scroll.focus({ preventScroll: true });
            }
          }}
        />
      ) : null}
    </>,
    document.body,
  );
}
