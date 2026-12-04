/**
 * 1.3.9 Lattice Signal runtime effects.
 * Keep everything here cheap: one passive listener, rAF throttling, no layout reads
 * beyond a single getBoundingClientRect for the hovered spotlight target.
 */

export function motionAllowed(): boolean {
  const root = document.documentElement;
  if (root.dataset.motion === "off") return false;
  if (root.dataset.pageVisible === "false") return false;
  return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

let spotlightRegistered = false;

export function registerPointerSpotlight(): void {
  if (spotlightRegistered || typeof window === "undefined") return;
  spotlightRegistered = true;
  const canTrack = window.matchMedia("(hover: hover) and (pointer: fine)");
  const flatten = window.matchMedia(
    "(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
  );
  const root = document.documentElement;
  const enabled = () =>
    root.dataset.interfaceStyle === "orbit" &&
    root.dataset.motion !== "off" &&
    root.dataset.pageVisible !== "false" &&
    !document.hidden &&
    canTrack.matches &&
    !flatten.matches;
  const inactiveAncestor = '[data-run-state="running"], [hidden], [inert]';
  let frame = 0;
  let pending: { target: HTMLElement; x: number; y: number } | null = null;
  const flush = (): void => {
    frame = 0;
    const point = pending;
    pending = null;
    if (!point || !enabled()) return;
    const { target, x, y } = point;
    if (!target.isConnected || target.closest(inactiveAncestor)) return;
    const rect = target.getBoundingClientRect();
    target.style.setProperty("--v9-mx", `${Math.round(x - rect.left)}px`);
    target.style.setProperty("--v9-my", `${Math.round(y - rect.top)}px`);
  };
  window.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType === "touch" || !enabled() || !(event.target instanceof Element)) {
        pending = null;
        return;
      }
      const target = event.target.closest<HTMLElement>("[data-v9-spot]");
      if (!target || target.closest(inactiveAncestor)) {
        pending = null;
        return;
      }
      pending = { target, x: event.clientX, y: event.clientY };
      if (!frame) frame = window.requestAnimationFrame(flush);
    },
    { passive: true },
  );
}

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => { finished: Promise<void> };
};

let themeTransitionGeneration = 0;

/**
 * Runs a synchronous DOM update inside a circular View Transition reveal that
 * expands from `origin`. Falls back to a plain update when unsupported or when
 * motion is disabled.
 */
export function revealThemeChange(update: () => void, origin?: { x: number; y: number }): void {
  const doc = document as ViewTransitionDocument;
  const root = document.documentElement;
  const generation = ++themeTransitionGeneration;
  if (!doc.startViewTransition || !motionAllowed()) {
    delete root.dataset.v9Transition;
    update();
    return;
  }
  const x = origin?.x ?? window.innerWidth / 2;
  const y = origin?.y ?? 0;
  const radius = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y),
  );
  root.style.setProperty("--v9-vt-x", `${Math.round(x)}px`);
  root.style.setProperty("--v9-vt-y", `${Math.round(y)}px`);
  root.style.setProperty("--v9-vt-r", `${Math.ceil(radius)}px`);
  root.dataset.v9Transition = "theme";
  try {
    const transition = doc.startViewTransition(update);
    void transition.finished
      .catch(() => undefined)
      .finally(() => {
        if (generation === themeTransitionGeneration) delete root.dataset.v9Transition;
      });
  } catch {
    if (generation === themeTransitionGeneration) delete root.dataset.v9Transition;
    update();
  }
}
