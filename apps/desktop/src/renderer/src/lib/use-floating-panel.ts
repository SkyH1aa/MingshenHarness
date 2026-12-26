import { type RefObject, useLayoutEffect, useState } from "react";
import { floatingPanelPosition, type PanelPosition } from "./floating-panel";

export function observePanelAnchor(
  anchor: Element,
  panel: RefObject<HTMLElement | null>,
  place: () => void,
) {
  let frame: number | null = null;
  const schedule = () => {
    if (frame !== null) return;
    frame = window.requestAnimationFrame(() => {
      frame = null;
      if (anchor.isConnected) place();
    });
  };
  const scroll = (event: Event) => {
    // A scrolling transcript or the menu's own list cannot move a sibling trigger.
    if (
      event.target instanceof Node &&
      (panel.current?.contains(event.target) || !event.target.contains(anchor))
    )
      return;
    schedule();
  };
  const observer = new ResizeObserver(schedule);
  observer.observe(anchor);
  const composer = anchor.closest(".composer");
  if (composer && composer !== anchor) observer.observe(composer);
  window.addEventListener("resize", schedule);
  window.addEventListener("scroll", scroll, true);
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", schedule);
    window.removeEventListener("scroll", scroll, true);
    if (frame !== null) window.cancelAnimationFrame(frame);
  };
}

export function useFloatingPanel(
  open: boolean,
  trigger: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLElement | null>,
  options: {
    width?: number;
    minWidth?: number;
    maxHeight: number;
    preferAbove?: boolean;
    anchorComposer?: boolean;
  },
) {
  const [position, setPosition] = useState<PanelPosition>({
    top: 12,
    left: 12,
    width: 320,
    maxHeight: 0,
  });
  const { width, minWidth, maxHeight, preferAbove, anchorComposer } = options;
  useLayoutEffect(() => {
    const element = trigger.current;
    if (!open || !element) return;
    const anchor = anchorComposer ? (element.closest(".composer") ?? element) : element;
    const place = () => {
      const next = floatingPanelPosition(
        anchor.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight },
        {
          ...(width === undefined ? {} : { width }),
          ...(minWidth === undefined ? {} : { minWidth }),
          maxHeight,
          ...(preferAbove === undefined ? {} : { preferAbove }),
        },
      );
      setPosition((current) =>
        current.top === next.top &&
        current.bottom === next.bottom &&
        current.left === next.left &&
        current.width === next.width &&
        current.maxHeight === next.maxHeight
          ? current
          : next,
      );
    };
    place();
    return observePanelAnchor(anchor, panel, place);
  }, [open, trigger, panel, width, minWidth, maxHeight, preferAbove, anchorComposer]);
  return { ...position, position: "fixed" as const };
}
