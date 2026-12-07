export const IMAGE_STUDIO_TRAIL_SLOTS = 6;
export const IMAGE_STUDIO_TRAIL_DISTANCE = 72;
export const IMAGE_STUDIO_TRAIL_DURATION = 760;

export type ImageCardEntry = "top" | "right" | "bottom" | "left";

interface PointerRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function imageCardPointer(rect: PointerRect, x: number, y: number) {
  const horizontal = clamp((x - rect.left) / Math.max(1, rect.width), 0, 1);
  const vertical = clamp((y - rect.top) / Math.max(1, rect.height), 0, 1);
  const dx = horizontal - 0.5;
  const dy = vertical - 0.5;
  const edges: Array<[ImageCardEntry, number]> = [
    ["top", vertical],
    ["right", 1 - horizontal],
    ["bottom", 1 - vertical],
    ["left", horizontal],
  ];
  const entry = edges.reduce((nearest, edge) => (edge[1] < nearest[1] ? edge : nearest))[0];
  return {
    x: horizontal * 100,
    y: vertical * 100,
    rotateX: -dy * 8,
    rotateY: dx * 10,
    translateX: dx * 8,
    translateY: dy * 8,
    entry,
  };
}

/** Keep the trail visible beside the central action without painting over its label. */
export function imageTrailPosition(
  viewport: { width: number; height: number },
  point: { x: number; y: number },
  action?: PointerRect,
) {
  const halfWidth = Math.min(152, viewport.width * 0.24) / 2;
  const halfHeight = (halfWidth * 3) / 4;
  const within = (candidate: { x: number; y: number }) => ({
    x: clamp(candidate.x, halfWidth, Math.max(halfWidth, viewport.width - halfWidth)),
    y: clamp(candidate.y, halfHeight, Math.max(halfHeight, viewport.height - halfHeight)),
  });
  const origin = within(point);
  if (!action) return origin;
  const overlap = (candidate: { x: number; y: number }) =>
    Math.max(
      0,
      Math.min(candidate.x + halfWidth, action.left + action.width) -
        Math.max(candidate.x - halfWidth, action.left),
    ) *
    Math.max(
      0,
      Math.min(candidate.y + halfHeight, action.top + action.height) -
        Math.max(candidate.y - halfHeight, action.top),
    );
  if (overlap(origin) === 0) return origin;
  const candidates = [
    { x: action.left - halfWidth - 12, y: origin.y },
    { x: action.left + action.width + halfWidth + 12, y: origin.y },
    { x: origin.x, y: action.top - halfHeight - 12 },
    { x: origin.x, y: action.top + action.height + halfHeight + 12 },
  ].map(within);
  return candidates.reduce((nearest, candidate) => {
    const difference = overlap(candidate) - overlap(nearest);
    return difference < 0 ||
      (difference === 0 &&
        Math.hypot(candidate.x - origin.x, candidate.y - origin.y) <
          Math.hypot(nearest.x - origin.x, nearest.y - origin.y))
      ? candidate
      : nearest;
  });
}

interface ImageEffectGate {
  hidden: boolean;
  pageVisible: string | undefined;
  motion: string | undefined;
  background: string | undefined;
  interfaceStyle?: string | undefined;
  finePointer: boolean;
  reducedMotion: boolean;
  flatMaterial: boolean;
}

export function imageStudioEffectsAllowed(gate: ImageEffectGate): boolean {
  return (
    !gate.hidden &&
    gate.pageVisible !== "false" &&
    gate.motion !== "off" &&
    !(gate.interfaceStyle !== "simple" && gate.background === "static") &&
    gate.finePointer &&
    !gate.reducedMotion &&
    !gate.flatMaterial
  );
}

function imageEffectGate(host: HTMLElement, onChange: () => void, resident = false) {
  const root = document.documentElement;
  const fine = window.matchMedia("(hover: hover) and (pointer: fine)");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const flat = window.matchMedia(
    "(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
  );
  const media = [fine, reduced, flat];
  let powerAllowed = false;
  host.dataset.flowState = "paused";
  const unmountPower = mountOrbitFlow(
    host,
    (state) => {
      powerAllowed = state !== "paused";
      onChange();
    },
    undefined,
    { pauseOnInteraction: !resident },
  );
  const observer = new MutationObserver(onChange);
  observer.observe(root, {
    attributes: true,
    attributeFilter: [
      "data-motion",
      "data-orbit-background",
      "data-page-visible",
      "data-theme",
      "data-interface-style",
    ],
  });
  for (const preference of media) preference.addEventListener("change", onChange);
  document.addEventListener("visibilitychange", onChange);
  window.addEventListener("blur", onChange);
  return {
    allowed: () =>
      powerAllowed &&
      imageStudioEffectsAllowed({
        hidden: document.hidden,
        pageVisible: root.dataset.pageVisible,
        motion: root.dataset.motion,
        background: root.dataset.orbitBackground,
        interfaceStyle: root.dataset.interfaceStyle,
        finePointer: fine.matches,
        reducedMotion: reduced.matches,
        flatMaterial: flat.matches,
      }),
    dispose: () => {
      unmountPower();
      observer.disconnect();
      for (const preference of media) preference.removeEventListener("change", onChange);
      document.removeEventListener("visibilitychange", onChange);
      window.removeEventListener("blur", onChange);
    },
  };
}

/** A single delegated, event-driven frame serves every visible library card. */
export function mountImageStudioCards(host: HTMLElement): () => void {
  let hovered: HTMLElement | null = null;
  let point: { x: number; y: number } | null = null;
  let frame = 0;
  let entry: ImageCardEntry = "top";
  const properties = [
    "--studio-pointer-x",
    "--studio-pointer-y",
    "--studio-rotate-x",
    "--studio-rotate-y",
    "--studio-float-x",
    "--studio-float-y",
  ];
  const reset = () => {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    point = null;
    if (hovered) {
      delete hovered.dataset.cardActive;
      delete hovered.dataset.cardEntry;
      for (const property of properties) hovered.style.removeProperty(property);
    }
    hovered = null;
  };
  const gate = imageEffectGate(host, reset);
  const flush = () => {
    frame = 0;
    if (!hovered || !point || !gate.allowed() || !host.contains(hovered)) {
      reset();
      return;
    }
    const pointer = imageCardPointer(hovered.getBoundingClientRect(), point.x, point.y);
    hovered.style.setProperty("--studio-pointer-x", `${pointer.x.toFixed(2)}%`);
    hovered.style.setProperty("--studio-pointer-y", `${pointer.y.toFixed(2)}%`);
    hovered.style.setProperty("--studio-rotate-x", `${pointer.rotateX.toFixed(2)}deg`);
    hovered.style.setProperty("--studio-rotate-y", `${pointer.rotateY.toFixed(2)}deg`);
    hovered.style.setProperty("--studio-float-x", `${pointer.translateX.toFixed(2)}px`);
    hovered.style.setProperty("--studio-float-y", `${pointer.translateY.toFixed(2)}px`);
    hovered.dataset.cardEntry = entry;
    hovered.dataset.cardActive = "true";
    point = null;
  };
  const move = (event: PointerEvent) => {
    if (event.pointerType === "touch" || event.buttons || !gate.allowed()) {
      reset();
      return;
    }
    const card =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-inspira-card]")
        : null;
    if (!card || !host.contains(card) || card.closest("[inert], [hidden]")) {
      reset();
      return;
    }
    if (hovered !== card) {
      reset();
      hovered = card;
      entry = imageCardPointer(card.getBoundingClientRect(), event.clientX, event.clientY).entry;
      hovered.dataset.cardEntry = entry;
    }
    point = { x: event.clientX, y: event.clientY };
    if (!frame) frame = window.requestAnimationFrame(flush);
  };
  const leave = (event: PointerEvent) => {
    if (!hovered || (event.relatedTarget instanceof Node && hovered.contains(event.relatedTarget)))
      return;
    reset();
  };
  host.addEventListener("pointermove", move, { passive: true });
  host.addEventListener("pointerout", leave, { passive: true });
  host.addEventListener("pointerleave", reset, { passive: true });
  host.addEventListener("pointercancel", reset, { passive: true });
  host.addEventListener("pointerdown", reset, { passive: true });
  host.addEventListener("scroll", reset, { capture: true, passive: true });
  return () => {
    reset();
    gate.dispose();
    host.removeEventListener("pointermove", move);
    host.removeEventListener("pointerout", leave);
    host.removeEventListener("pointerleave", reset);
    host.removeEventListener("pointercancel", reset);
    host.removeEventListener("pointerdown", reset);
    host.removeEventListener("scroll", reset, true);
  };
}

/** Fixed image pool; animations end without a perpetual RAF or a growing DOM. */
export function mountImageStudioTrail(host: HTMLElement, layer: HTMLElement): () => void {
  const images = Array.from(layer.querySelectorAll<HTMLElement>("[data-trail-slot]")).slice(
    0,
    IMAGE_STUDIO_TRAIL_SLOTS,
  );
  const animations = new Map<HTMLElement, Animation>();
  let last: { x: number; y: number } | null = null;
  let lastPointer: { x: number; y: number } | null = null;
  let pending: { x: number; y: number } | null = null;
  let slot = 0;
  let frame = 0;
  let order = 0;
  const reset = () => {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    pending = null;
    last = null;
    lastPointer = null;
    for (const animation of animations.values()) animation.cancel();
    animations.clear();
    for (const image of images) {
      image.style.opacity = "0";
      image.style.removeProperty("transform");
    }
    layer.dataset.trailState = "idle";
  };
  const gate = imageEffectGate(host, reset, true);
  const flush = () => {
    frame = 0;
    const point = pending;
    pending = null;
    if (!point || !images.length || !gate.allowed()) {
      reset();
      return;
    }
    const rect = host.getBoundingClientRect();
    if (rect.width < 220 || rect.height < 180) return;
    const actionRect = host.querySelector(".image-viewport__empty")?.getBoundingClientRect();
    lastPointer = { x: point.x - rect.left, y: point.y - rect.top };
    const { x, y } = imageTrailPosition(
      rect,
      lastPointer,
      actionRect
        ? {
            left: actionRect.left - rect.left,
            top: actionRect.top - rect.top,
            width: actionRect.width,
            height: actionRect.height,
          }
        : undefined,
    );
    const previous = last ?? { x, y: y + 20 };
    last = { x, y };
    const image = images[slot];
    if (!image) return;
    slot = (slot + 1) % images.length;
    animations.get(image)?.cancel();
    image.style.left = `${x}px`;
    image.style.top = `${y}px`;
    image.style.zIndex = String((order++ % images.length) + 1);
    const driftX = clamp(x - previous.x, -22, 22);
    const driftY = clamp(y - previous.y, -18, 18);
    const angle = clamp(driftX / 5, -4, 4);
    const animation = image.animate(
      [
        {
          opacity: 0,
          transform: `translate(-50%, -50%) translate(${-driftX}px, ${-driftY}px) rotate(${angle}deg) scale(.8)`,
        },
        {
          opacity: 0.92,
          offset: 0.16,
          transform: `translate(-50%, -50%) rotate(${angle}deg) scale(1)`,
        },
        {
          opacity: 0.82,
          offset: 0.56,
          transform: `translate(-50%, -50%) rotate(${angle / 2}deg) scale(1)`,
        },
        {
          opacity: 0,
          transform: `translate(-50%, -50%) translate(${driftX / 3}px, 22px) rotate(0deg) scale(.84)`,
        },
      ],
      { duration: IMAGE_STUDIO_TRAIL_DURATION, easing: "cubic-bezier(.16,1,.3,1)", fill: "none" },
    );
    animations.set(image, animation);
    layer.dataset.trailState = "moving";
    animation.onfinish = () => {
      if (animations.get(image) !== animation) return;
      animations.delete(image);
      if (!animations.size) layer.dataset.trailState = "idle";
    };
  };
  const move = (event: PointerEvent) => {
    if (event.pointerType === "touch" || event.buttons || !gate.allowed()) {
      reset();
      return;
    }
    const rect = host.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (
      lastPointer &&
      Math.hypot(x - lastPointer.x, y - lastPointer.y) < IMAGE_STUDIO_TRAIL_DISTANCE
    )
      return;
    pending = { x: event.clientX, y: event.clientY };
    if (!frame) frame = window.requestAnimationFrame(flush);
  };
  host.addEventListener("pointermove", move, { passive: true });
  host.addEventListener("pointerleave", reset, { passive: true });
  host.addEventListener("pointercancel", reset, { passive: true });
  host.addEventListener("pointerdown", reset, { passive: true });
  host.addEventListener("scroll", reset, { capture: true, passive: true });
  return () => {
    reset();
    gate.dispose();
    host.removeEventListener("pointermove", move);
    host.removeEventListener("pointerleave", reset);
    host.removeEventListener("pointercancel", reset);
    host.removeEventListener("pointerdown", reset);
    host.removeEventListener("scroll", reset, true);
  };
}

import { mountOrbitFlow } from "./orbit-flow-lifecycle";
