import { installReflectiveEnvironment } from "./reflective-card-material";

const homeTargetSelector =
  ':root[data-interface-style="orbit"] .chat-view[data-workspace-home="true"] [data-prism-glass]';
export const prismChromeTargetSelector = [
  "button[data-prism-shell]",
  ".session-sidebar .session-new-button",
  ".chat-sidebar .chat-sidebar__new",
  ".settings-workspace .btn:not(.btn--danger)",
  ".settings-workspace .theme-card",
  ".settings-workspace .interface-style-option",
  ".provider-master button",
  ".creative-template",
  ".creative-workstation__actions .creative-icon-button",
  ".creative-workstation .btn:not(.btn--danger)",
  ".image-canvas-project",
  ".image-asset",
  ".image-studio__header .btn:not(.btn--danger)",
  ".image-inspector .btn:not(.btn--danger)",
  ".workspace-tasks .btn:not(.btn--danger)",
  ".task-workbench__toolbar > button",
  '.task-focus:not([data-blocked="true"])',
].join(", ");
export const prismProtectedSelector = [
  ".conversation-scroll",
  ".message",
  ".local-review",
  ".approval-card",
  ".approval-request",
  ".policy-dialog",
  ".autodrive-dialog",
  '[data-orbit-protected="true"]',
].join(", ");
const pointerTargetSelector = `[data-prism-glass], ${prismChromeTargetSelector}`;

let registeredCleanup: (() => void) | undefined;

export function registerPrismPointer(): () => void {
  if (registeredCleanup) return registeredCleanup;
  if (typeof window === "undefined" || typeof document === "undefined") return () => undefined;

  const root = document.documentElement;
  let disposeEnvironment: (() => void) | undefined;
  const syncEnvironment = (): void => {
    if (root.dataset.interfaceStyle === "orbit" && !disposeEnvironment) {
      disposeEnvironment = installReflectiveEnvironment();
    } else if (root.dataset.interfaceStyle !== "orbit" && disposeEnvironment) {
      disposeEnvironment();
      disposeEnvironment = undefined;
    }
  };
  syncEnvironment();
  const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const flatMaterial = window.matchMedia(
    "(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
  );
  const preferences = [finePointer, reducedMotion, flatMaterial];
  let hovered: HTMLElement | null = null;
  let pending: { x: number; y: number } | null = null;
  let frame = 0;

  const eligible = (): boolean =>
    root.dataset.interfaceStyle === "orbit" &&
    root.dataset.motion !== "off" &&
    root.dataset.pageVisible !== "false" &&
    !document.hidden &&
    finePointer.matches &&
    !reducedMotion.matches &&
    !flatMaterial.matches;

  const reset = (): void => {
    if (!frame && !hovered) return;
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    pending = null;
    targetObserver.disconnect();
    if (!hovered) return;
    delete hovered.dataset.prismLit;
    hovered.style.removeProperty("--prism-x");
    hovered.style.removeProperty("--prism-y");
    hovered = null;
  };

  const validTarget = (target: HTMLElement): boolean =>
    target.isConnected &&
    (target.matches(homeTargetSelector) ||
      (target.matches(prismChromeTargetSelector) &&
        !target.closest('[data-run-state="running"]'))) &&
    !target.matches(":disabled") &&
    target.getAttribute("aria-disabled") !== "true" &&
    !target.closest(prismProtectedSelector) &&
    !target.closest("[hidden], [inert]");

  const targetObserver = new MutationObserver((records) => {
    if (!hovered) return;
    if (
      !eligible() ||
      !validTarget(hovered) ||
      (records.some(({ type }) => type === "attributes") && !hovered.matches(":hover"))
    ) {
      reset();
      return;
    }
    watchTarget(hovered);
  });

  const watchTarget = (target: HTMLElement): void => {
    targetObserver.disconnect();
    targetObserver.observe(target, {
      attributes: true,
      attributeFilter: [
        "data-prism-glass",
        "data-prism-shell",
        "hidden",
        "inert",
        "class",
        "style",
        "disabled",
        "aria-disabled",
      ],
    });
    for (let ancestor = target.parentElement; ancestor; ancestor = ancestor.parentElement) {
      targetObserver.observe(ancestor, {
        childList: true,
        attributes: true,
        attributeFilter: [
          "data-workspace-home",
          "data-run-state",
          "class",
          "style",
          "hidden",
          "inert",
          "disabled",
          "aria-disabled",
        ],
      });
    }
  };

  const flush = (): void => {
    frame = 0;
    const point = pending;
    pending = null;
    const target = hovered;
    if (!point || !target || !eligible() || !validTarget(target)) {
      reset();
      return;
    }
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      reset();
      return;
    }
    targetObserver.disconnect();
    target.style.setProperty(
      "--prism-x",
      `${Math.round(Math.max(0, Math.min(rect.width, point.x - rect.left)))}px`,
    );
    target.style.setProperty(
      "--prism-y",
      `${Math.round(Math.max(0, Math.min(rect.height, point.y - rect.top)))}px`,
    );
    target.dataset.prismLit = "";
    watchTarget(target);
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType === "touch" || !eligible() || !(event.target instanceof Element)) {
      reset();
      return;
    }
    const target = event.target.closest<HTMLElement>(pointerTargetSelector);
    if (!target || !validTarget(target)) {
      reset();
      return;
    }
    if (target !== hovered) {
      reset();
      hovered = target;
      watchTarget(target);
    }
    pending = { x: event.clientX, y: event.clientY };
    if (!frame) frame = window.requestAnimationFrame(flush);
  };

  const onPointerOut = (event: PointerEvent): void => {
    if (
      hovered &&
      (!(event.relatedTarget instanceof Node) || !hovered.contains(event.relatedTarget))
    )
      reset();
  };
  const onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === "touch") reset();
  };
  const rootObserver = new MutationObserver(() => {
    reset();
    syncEnvironment();
  });
  rootObserver.observe(root, {
    attributes: true,
    attributeFilter: ["data-interface-style", "data-motion", "data-page-visible", "data-theme"],
  });
  for (const preference of preferences) preference.addEventListener("change", reset);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerout", onPointerOut, { passive: true });
  window.addEventListener("pointerleave", reset, { passive: true });
  window.addEventListener("pointercancel", reset, { passive: true });
  window.addEventListener("pointerdown", onPointerDown, { passive: true });
  window.addEventListener("blur", reset);
  document.addEventListener("visibilitychange", reset);

  const cleanup = (): void => {
    if (registeredCleanup !== cleanup) return;
    reset();
    disposeEnvironment?.();
    rootObserver.disconnect();
    for (const preference of preferences) preference.removeEventListener("change", reset);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerout", onPointerOut);
    window.removeEventListener("pointerleave", reset);
    window.removeEventListener("pointercancel", reset);
    window.removeEventListener("pointerdown", onPointerDown);
    window.removeEventListener("blur", reset);
    document.removeEventListener("visibilitychange", reset);
    registeredCleanup = undefined;
  };
  registeredCleanup = cleanup;
  return cleanup;
}
