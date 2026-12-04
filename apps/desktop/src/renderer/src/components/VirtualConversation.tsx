import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

export interface VirtualConversationHandle {
  scrollToIndex: (index: number) => void;
}
interface VirtualConversationProps<T> {
  items: T[];
  getKey: (item: T) => string;
  renderItem: (item: T) => ReactNode;
  scrollRef: RefObject<HTMLElement | null>;
  virtualRef: RefObject<VirtualConversationHandle | null>;
}

/** Shares the chat scroller with status and live output. */
export function VirtualConversation<T>({
  items,
  getKey,
  renderItem,
  scrollRef,
  virtualRef,
}: VirtualConversationProps<T>) {
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const [pinned, setPinned] = useState<string[]>([]);
  const getKeyRef = useRef(getKey);
  getKeyRef.current = getKey;
  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef]);
  const getItemKey = useCallback(
    (index: number) => {
      const item = items[index];
      return item === undefined ? `missing-${index}` : getKeyRef.current(item);
    },
    [items],
  );
  const pinnedIndexes = useMemo(() => {
    if (pinned.length === 0) return [];
    const keys = new Set(pinned);
    return items.flatMap((item, index) => (keys.has(getKeyRef.current(item)) ? [index] : []));
  }, [items, pinned]);
  const rangeExtractor = useCallback(
    (range: Parameters<typeof defaultRangeExtractor>[0]) => {
      const indexes = defaultRangeExtractor(range);
      for (const index of pinnedIndexes) if (!indexes.includes(index)) indexes.push(index);
      return indexes.sort((a, b) => a - b);
    },
    [pinnedIndexes],
  );
  const updateMargin = useCallback(() => {
    const list = listRef.current;
    const scroll = scrollRef.current;
    if (!list || !scroll) return;
    const next =
      list.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop;
    setScrollMargin((current) => (Math.abs(current - next) > 1 ? next : current));
  }, [scrollRef]);
  useLayoutEffect(() => {
    updateMargin();
    const scroll = scrollRef.current;
    const list = listRef.current;
    if (!scroll || !list || typeof ResizeObserver === "undefined") return;
    const parent = list.parentElement;
    const observer = new ResizeObserver(updateMargin);
    const observeSiblings = () => {
      observer.disconnect();
      observer.observe(scroll);
      if (parent) {
        observer.observe(parent);
        // Only nodes before the virtual list can move its top edge. Streaming
        // tails, workflow records and status rows are siblings after the list;
        // observing them made every token trigger a virtualizer state update.
        for (const child of parent.children) {
          if (child === list) break;
          observer.observe(child);
        }
      }
      updateMargin();
    };
    observeSiblings();
    const mutation = parent ? new MutationObserver(observeSiblings) : null;
    if (parent) mutation?.observe(parent, { childList: true });
    return () => {
      observer.disconnect();
      mutation?.disconnect();
    };
  }, [scrollRef, updateMargin]);
  const virtual = useVirtualizer({
    count: items.length,
    getScrollElement,
    getItemKey,
    estimateSize: () => 160,
    overscan: 8,
    scrollMargin,
    rangeExtractor,
  });
  useImperativeHandle(
    virtualRef,
    () => ({
      scrollToIndex: (index) => {
        if (index >= 0 && index < items.length) virtual.scrollToIndex(index, { align: "start" });
      },
    }),
    [items.length, virtual],
  );
  // Preserve selection endpoints and focused rows during interaction.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const updatePinned = () => {
      const selection = document.getSelection();
      const nodes = [document.activeElement, selection?.anchorNode, selection?.focusNode];
      const keys = nodes.flatMap((node) => {
        const element = node instanceof Element ? node : node?.parentElement;
        const row = element?.closest<HTMLElement>("[data-virtual-conversation-index]");
        if (!row || !list.contains(row)) return [];
        const key = row.dataset.virtualConversationKey;
        return key === undefined ? [] : [key];
      });
      const unique = [...new Set(keys)].sort();
      setPinned((previous) =>
        previous.length === unique.length && previous.every((value, i) => value === unique[i])
          ? previous
          : unique,
      );
    };
    document.addEventListener("selectionchange", updatePinned);
    document.addEventListener("focusin", updatePinned);
    document.addEventListener("focusout", updatePinned);
    return () => {
      document.removeEventListener("selectionchange", updatePinned);
      document.removeEventListener("focusin", updatePinned);
      document.removeEventListener("focusout", updatePinned);
    };
  }, []);
  return (
    <div
      ref={listRef}
      style={{ height: virtual.getTotalSize(), position: "relative", overflowAnchor: "none" }}
    >
      {virtual.getVirtualItems().map((row) => {
        const item = items[row.index];
        if (item === undefined) return null;
        return (
          <div
            key={row.key}
            ref={virtual.measureElement}
            data-index={row.index}
            data-virtual-conversation-index={row.index}
            data-virtual-conversation-key={getKey(item)}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: "100%",
              transform: `translateY(${row.start - scrollMargin}px)`,
            }}
          >
            {renderItem(item)}
          </div>
        );
      })}
    </div>
  );
}
