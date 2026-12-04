import { type LocalLinkMetadata, localLinkMetadata } from "./workflow-evidence";

export interface LocalLinkPreviewTarget {
  metadata: LocalLinkMetadata;
  left: number;
  top: number;
}

interface ActiveLink {
  anchor: HTMLAnchorElement;
  description: string | null;
  metadata: LocalLinkMetadata;
  mode: "pointer" | "focus";
}

/** Events and observers exist only while this container has a local preview. */
export function registerLocalLinkPreview(
  node: HTMLElement,
  id: string,
  update: (target: LocalLinkPreviewTarget | null) => void,
): () => void {
  let active: ActiveLink | null = null;
  let stopTracking: (() => void) | undefined;
  let frame = 0;

  const clear = (): boolean => {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    stopTracking?.();
    stopTracking = undefined;
    const previous = active;
    active = null;
    if (!previous) return false;
    if (previous.description === null) previous.anchor.removeAttribute("aria-describedby");
    else previous.anchor.setAttribute("aria-describedby", previous.description);
    return true;
  };
  const dismiss = (): void => {
    if (clear()) update(null);
  };
  const focusRetained = (): boolean =>
    active?.mode === "focus" && document.activeElement === active.anchor;
  const position = (): void => {
    frame = 0;
    const current = active;
    if (
      !current?.anchor.isConnected ||
      !node.contains(current.anchor) ||
      (current.mode === "focus" && !focusRetained())
    ) {
      dismiss();
      return;
    }
    const rect = current.anchor.getBoundingClientRect();
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      rect.bottom <= 0 ||
      rect.right <= 0 ||
      rect.top >= window.innerHeight ||
      rect.left >= window.innerWidth
    ) {
      dismiss();
      return;
    }
    const width = Math.min(336, Math.max(0, window.innerWidth - 24));
    update({
      metadata: current.metadata,
      left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
      top: rect.bottom + 166 < window.innerHeight ? rect.bottom + 8 : Math.max(12, rect.top - 158),
    });
  };
  const schedulePosition = (): void => {
    if (!frame) frame = window.requestAnimationFrame(position);
  };
  const scroll = (): void => {
    // Browser focus scrolling must not cancel the tooltip for that same link.
    if (focusRetained()) schedulePosition();
    else dismiss();
  };
  const key = (event: KeyboardEvent): void => {
    if (event.key === "Escape") dismiss();
  };
  const visibility = (): void => {
    if (document.hidden) dismiss();
  };
  const track = (anchor: HTMLAnchorElement): void => {
    const tracked = active;
    const intersection =
      typeof IntersectionObserver === "undefined"
        ? undefined
        : new IntersectionObserver((entries) => {
            if (active === tracked && entries.some((entry) => !entry.isIntersecting)) dismiss();
          });
    intersection?.observe(anchor);
    const mutations = new MutationObserver(() => {
      if (active === tracked && (!anchor.isConnected || !node.contains(anchor))) dismiss();
    });
    mutations.observe(node, { childList: true, subtree: true });
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", scroll);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", dismiss);
    document.addEventListener("visibilitychange", visibility);
    stopTracking = () => {
      intersection?.disconnect();
      mutations.disconnect();
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", scroll);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", dismiss);
      document.removeEventListener("visibilitychange", visibility);
    };
  };
  const enter = (event: Event): void => {
    const anchor =
      event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (!anchor || !node.contains(anchor) || anchor.hasAttribute("data-mingshen-file")) return;
    const mode =
      event.type === "focusin" || document.activeElement === anchor ? "focus" : "pointer";
    if (active?.anchor === anchor) {
      active.mode = mode;
      return;
    }
    const metadata = localLinkMetadata(
      anchor.getAttribute("href") ?? "",
      anchor.getAttribute("title") || anchor.textContent || "",
    );
    if (!metadata) return;
    clear();
    active = { anchor, description: anchor.getAttribute("aria-describedby"), metadata, mode };
    anchor.setAttribute("aria-describedby", [active.description, id].filter(Boolean).join(" "));
    track(anchor);
    // Focus's default scroll may finish after focusin. Measure it once next frame.
    if (mode === "focus") schedulePosition();
    else position();
  };
  const leave = (event: Event): void => {
    if (event.type === "pointerout" && focusRetained()) return;
    const related = (event as FocusEvent | PointerEvent).relatedTarget;
    if (!(related instanceof Node) || !active?.anchor.contains(related)) dismiss();
  };
  node.addEventListener("pointerover", enter);
  node.addEventListener("focusin", enter);
  node.addEventListener("pointerout", leave);
  node.addEventListener("focusout", leave);
  return () => {
    dismiss();
    node.removeEventListener("pointerover", enter);
    node.removeEventListener("focusin", enter);
    node.removeEventListener("pointerout", leave);
    node.removeEventListener("focusout", leave);
  };
}
