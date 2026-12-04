/*
 * Adapted from Inspira UI BlurReveal.vue, MIT License.
 * Copyright (c) 2024-2026 rahulv.dev
 * https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/blur-reveal/BlurReveal.vue
 * Inspira's documentation credits Magic UI Blur Fade:
 * https://magicui.design/docs/components/blur-fade
 * The upstream license notices are retained in THIRD_PARTY_NOTICES.md.
 */
import { mountOrbitFlow } from "./orbit-flow-lifecycle";

export interface CreativeWorkstationRevealLifetime {
  entered: boolean;
}

/** Reveals the two existing header nodes once, without changing their text or layout. */
export function mountCreativeWorkstationReveal(
  element: HTMLElement,
  lifetime: CreativeWorkstationRevealLifetime,
): () => void {
  element.dataset.revealState = "settled";
  if (lifetime.entered) return () => undefined;

  let disposed = false;
  let unmountGate: (() => void) | undefined;
  const animations: Animation[] = [];
  const settle = () => {
    if (disposed) return;
    disposed = true;
    element.dataset.revealState = "settled";
    for (const animation of animations) {
      animation.onfinish = null;
      animation.oncancel = null;
      animation.cancel();
    }
    // Let a gate event finish scheduling its own cleanup before disconnecting it.
    queueMicrotask(() => unmountGate?.());
  };

  // Use the shared gate on this header itself; no background layer is required.
  unmountGate = mountOrbitFlow(element, (state) => {
    if (disposed) return;
    if (state !== "running" && lifetime.entered) {
      settle();
      return;
    }
    if (state === "paused") {
      return;
    }
    if (lifetime.entered) return;
    lifetime.entered = true;
    if (state !== "running") {
      settle();
      return;
    }

    const children = Array.from(element.children).slice(0, 2);
    if (!children.length || children.some((child) => typeof child.animate !== "function")) {
      settle();
      return;
    }
    element.dataset.revealState = "running";
    let remaining = children.length;
    try {
      for (const [index, child] of children.entries()) {
        const animation = child.animate(
          [
            { opacity: 0, filter: "blur(3px)", transform: "translateY(6px)" },
            { opacity: 1, filter: "blur(0px)", transform: "translateY(0px)" },
          ],
          {
            duration: 320,
            delay: index * 60,
            easing: "cubic-bezier(0.16, 1, 0.3, 1)",
            fill: "backwards",
          },
        );
        animations.push(animation);
        animation.onfinish = () => {
          remaining -= 1;
          if (remaining === 0) settle();
        };
        animation.oncancel = settle;
      }
    } catch {
      settle();
    }
  });
  if (disposed) unmountGate();
  return () => {
    settle();
    unmountGate?.();
  };
}
