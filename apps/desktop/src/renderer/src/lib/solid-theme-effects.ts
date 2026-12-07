import { isSolidInterfaceStyle } from "../../../shared/ui-preferences";

const cards = [
  ".workspace-launch-action",
  ".workspace-home__starters > button",
  ".creative-template",
  ".image-canvas-project",
  ".image-asset",
  ".theme-card",
  ".interface-style-option",
  ".agent-team-editor__member",
].join(", ");

/** A single pointer-driven light for visible cards; never schedules an idle loop. */
export function mountSolidThemeEffects(): () => void {
  const root = document.documentElement;
  const track = window.matchMedia("(hover: hover) and (pointer: fine)");
  const flatten = window.matchMedia(
    "(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
  );
  let frame = 0;
  let lit: HTMLElement | null = null;
  let point: { target: HTMLElement; x: number; y: number } | null = null;
  const enabled = () =>
    isSolidInterfaceStyle(root.dataset.interfaceStyle) &&
    root.dataset.motion !== "off" &&
    root.dataset.pageVisible !== "false" &&
    !document.hidden &&
    track.matches &&
    !flatten.matches;
  const clear = () => {
    point = null;
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    lit?.removeAttribute("data-solid-spotlight");
    lit?.style.removeProperty("--solid-pointer-x");
    lit?.style.removeProperty("--solid-pointer-y");
    lit = null;
  };
  const flush = () => {
    frame = 0;
    const pending = point;
    point = null;
    if (
      !pending ||
      !enabled() ||
      !pending.target.isConnected ||
      pending.target.closest('[hidden], [inert], :disabled, [aria-disabled="true"]')
    )
      return clear();
    const rect = pending.target.getBoundingClientRect();
    if (lit !== pending.target) {
      lit?.removeAttribute("data-solid-spotlight");
      lit?.style.removeProperty("--solid-pointer-x");
      lit?.style.removeProperty("--solid-pointer-y");
    }
    lit = pending.target;
    lit.style.setProperty("--solid-pointer-x", `${Math.round(pending.x - rect.left)}px`);
    lit.style.setProperty("--solid-pointer-y", `${Math.round(pending.y - rect.top)}px`);
    lit.dataset.solidSpotlight = "true";
  };
  const move = (event: PointerEvent) => {
    if (!enabled() || event.pointerType === "touch" || !(event.target instanceof Element))
      return clear();
    const target = event.target.closest<HTMLElement>(cards);
    if (!target || target.closest('[hidden], [inert], :disabled, [aria-disabled="true"]'))
      return clear();
    point = { target, x: event.clientX, y: event.clientY };
    if (!frame) frame = window.requestAnimationFrame(flush);
  };
  const out = (event: PointerEvent) => {
    if (!event.relatedTarget) clear();
  };
  window.addEventListener("pointermove", move, { passive: true });
  window.addEventListener("pointerout", out, { passive: true });
  window.addEventListener("blur", clear);
  document.addEventListener("visibilitychange", clear);
  track.addEventListener("change", clear);
  flatten.addEventListener("change", clear);
  return () => {
    clear();
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerout", out);
    window.removeEventListener("blur", clear);
    document.removeEventListener("visibilitychange", clear);
    track.removeEventListener("change", clear);
    flatten.removeEventListener("change", clear);
  };
}
