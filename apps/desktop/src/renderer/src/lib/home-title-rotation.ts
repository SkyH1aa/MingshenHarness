import { mountSolidHomeTitleVisual, type SolidHomeTitleEffect } from "./home-solid-title-visuals";
import { type HomeTitleVisualKind, mountHomeTitleVisual } from "./home-title-visuals";
import { mountHomeTypewriter } from "./home-typewriter";
import { type FlowState, mountOrbitFlow } from "./orbit-flow-lifecycle";

export type HomeTitleStyle = "simple" | "orbit" | "solid";
export type HomeTitleEffect = HomeTitleVisualKind | SolidHomeTitleEffect | "typewriter";
const choices: Record<HomeTitleStyle, readonly HomeTitleEffect[]> = {
  simple: ["tech", "blur"],
  orbit: ["typewriter", "stroke", "particle"],
  solid: ["fold", "split", "blur", "text-type", "shuffle", "decrypted"],
};

/** Start on the product's original phrase, then visit every phrase in shuffled bags. */
export function createHomeTitleCopyBag(count: number, random = Math.random) {
  const length = Math.max(1, Math.trunc(count));
  let first = true;
  let last = 0;
  let remaining: number[] = [];
  const shuffle = (items: number[]) => {
    for (let index = items.length - 1; index > 0; index--) {
      const value = random();
      const target = Math.floor(
        Math.max(0, Math.min(0.999999999, Number.isFinite(value) ? value : 0)) * (index + 1),
      );
      const left = items[index];
      const right = items[target];
      if (left !== undefined && right !== undefined) [items[index], items[target]] = [right, left];
    }
    return items;
  };
  return {
    next() {
      if (first) {
        first = false;
        remaining = shuffle(Array.from({ length: length - 1 }, (_, index) => index + 1));
        return 0;
      }
      if (!remaining.length) {
        remaining = shuffle(Array.from({ length }, (_, index) => index));
        if (remaining.length > 1 && remaining[0] === last) {
          const left = remaining[0];
          const right = remaining[1];
          if (left !== undefined && right !== undefined)
            [remaining[0], remaining[1]] = [right, left];
        }
      }
      last = remaining.shift() ?? 0;
      return last;
    },
  };
}

/** Every bag covers the actual theme's effects, without repeating across its boundary. */
export function createHomeTitleEffectBag(style: HomeTitleStyle, random = Math.random) {
  let remaining: HomeTitleEffect[] = [];
  let last: HomeTitleEffect | undefined;
  let bag = 0;
  const swap = (left: number, right: number) => {
    const first = remaining[left];
    const second = remaining[right];
    if (first && second) [remaining[left], remaining[right]] = [second, first];
  };
  return {
    next() {
      if (!remaining.length) {
        remaining = [...choices[style]];
        for (let i = remaining.length - 1; i > 0; i--) {
          const value = random();
          const j = Math.floor(
            Math.max(0, Math.min(0.999999999, Number.isFinite(value) ? value : 0)) * (i + 1),
          );
          swap(i, j);
        }
        if (remaining[0] === last) swap(0, 1);
        bag++;
      }
      const position = choices[style].length - remaining.length + 1;
      const effect = remaining.shift();
      if (!effect) throw new Error("A home title effect bag must not be empty");
      last = effect;
      return { effect, bag, position };
    },
  };
}

/** Local decorative DOM only. The adjacent real heading remains the accessible authority. */
export function mountHomeTitleRotation(
  copy: HTMLElement,
  initialTitle: string,
  enabled = true,
  options: {
    titles?: readonly string[];
    onTitleChange?: (title: string, index: number) => void;
    active?: () => boolean;
  } = {},
): () => void {
  const view = copy.closest<HTMLElement>(".chat-view");
  if (!view || !initialTitle) return () => undefined;
  const suppliedTitles = options.titles?.filter(Boolean);
  const titles = suppliedTitles?.length ? suppliedTitles : [initialTitle];
  let title = titles[0] ?? initialTitle;
  let titleIndex = 0;
  let advanceOnStart = false;
  let selecting = false;
  const root = document.documentElement;
  const solid = () =>
    root.dataset.interfaceStyle === "liangyi" || root.dataset.interfaceStyle === "meizi";
  const currentStyle = (): HomeTitleStyle =>
    solid() ? "solid" : root.dataset.interfaceStyle === "orbit" ? "orbit" : "simple";
  const copies = solid() ? createHomeTitleCopyBag(titles.length) : undefined;
  copies?.next();
  let visible = typeof IntersectionObserver !== "function";
  let palette = root.dataset.theme;
  let disposed = false;
  let composing = false;
  let flow: FlowState = "paused";
  let power = "unknown";
  let timer: number | undefined;
  let cleanupEffect: (() => void) | undefined;
  let epoch = 0;
  let running = false;
  let cycles = 0;
  let style: HomeTitleStyle | undefined;
  let bag: ReturnType<typeof createHomeTitleEffectBag> | undefined;
  let pending: ReturnType<ReturnType<typeof createHomeTitleEffectBag>["next"]> | undefined;
  let videoFinished = false;
  let videoPlayed = false;
  let videoDeadline = 0;
  const history: HomeTitleEffect[] = [];
  const video = view.querySelector<HTMLElement>(".home-video-text");
  const flat = window.matchMedia(
    "(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
  );
  const clearTimer = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
  };
  const settle = () => {
    clearTimer();
    epoch++;
    cleanupEffect?.();
    cleanupEffect = undefined;
    running = false;
    if (!videoFinished) videoDeadline = 0;
    if (copy.textContent !== title) copy.textContent = title;
    copy.dataset.titleEffect = "static";
    copy.dataset.titleEffectStage = "settled";
  };
  const allowed = () => {
    const run = view.dataset.runState;
    const selection = document.getSelection?.();
    const reading =
      selection &&
      !selection.isCollapsed &&
      (view.contains?.(selection.anchorNode) || view.contains?.(selection.focusNode));
    return (
      enabled &&
      (options.active?.() ?? true) &&
      !disposed &&
      !composing &&
      !selecting &&
      !reading &&
      !flat.matches &&
      (!solid() || visible) &&
      !document.hidden &&
      root.dataset.pageVisible !== "false" &&
      root.dataset.motion !== "off" &&
      (root.dataset.interfaceStyle !== "orbit" || root.dataset.orbitBackground !== "static") &&
      (solid() ||
        root.dataset.interfaceStyle === "simple" ||
        root.dataset.interfaceStyle === "orbit") &&
      (!run || run === "idle" || run === "completed") &&
      !view.querySelector<HTMLTextAreaElement>(".composer textarea")?.value.trim() &&
      (solid() || flow === "running" || (flow === "economy" && power === "ac"))
    );
  };
  const schedule = (delay: number, action: () => void) => {
    clearTimer();
    const expected = Date.now() + delay;
    timer = window.setTimeout(() => {
      timer = undefined;
      if (!allowed()) {
        settle();
        return;
      }
      if (Date.now() > expected + 5000) {
        settle();
        refresh();
        return;
      }
      action();
    }, delay);
  };
  const start = () => {
    if (!allowed() || running || timer !== undefined) return;
    const nextStyle = currentStyle();
    if (nextStyle !== style) {
      style = nextStyle;
      bag = createHomeTitleEffectBag(style);
      pending = undefined;
    }
    if (style === "simple" && !videoFinished && video) {
      const state = video.dataset.videoTextState;
      if (state === "playing") videoPlayed = true;
      if (state === "settled" || (videoDeadline > 0 && Date.now() >= videoDeadline)) {
        videoFinished = true;
        advanceOnStart = videoPlayed || video.dataset.videoTextReason === "completed";
      } else {
        if (!videoDeadline) videoDeadline = Date.now() + 4500;
        copy.dataset.titleEffect = "video";
        copy.dataset.titleEffectStage = state === "playing" ? "active" : "waiting";
        schedule(Math.max(1, videoDeadline - Date.now()), () => {
          videoFinished = true;
          advanceOnStart = videoPlayed;
          start();
        });
        return;
      }
    }
    if (advanceOnStart) {
      advanceOnStart = false;
      titleIndex = solid() && copies ? copies.next() : (titleIndex + 1) % titles.length;
      title = titles[titleIndex] ?? initialTitle;
      copy.dataset.titleCopyIndex = String(titleIndex);
      options.onTitleChange?.(title, titleIndex);
      copy.textContent = title;
    }
    bag ??= createHomeTitleEffectBag(nextStyle);
    pending ??= bag.next();
    const selection = pending;
    const current = ++epoch;
    running = true;
    copy.dataset.titleEffect = selection.effect;
    copy.dataset.titleEffectStage = "active";
    copy.dataset.titleEffectBag = String(selection.bag);
    copy.dataset.titleEffectPosition = String(selection.position);
    const complete = () => {
      if (disposed || current !== epoch || !running) return;
      cleanupEffect?.();
      cleanupEffect = undefined;
      running = false;
      copy.textContent = title;
      copy.dataset.titleEffectStage = "holding";
      copy.dataset.titleEffectCycles = String(++cycles);
      history.push(selection.effect);
      if (history.length > 12) history.shift();
      copy.dataset.titleEffectHistory = history.join(",");
      pending = undefined;
      advanceOnStart = true;
      schedule(650, start);
    };
    const cleanup = solid()
      ? mountSolidHomeTitleVisual(copy, title, selection.effect as SolidHomeTitleEffect, complete)
      : selection.effect === "typewriter"
        ? mountHomeTypewriter(copy, title, true, { onCycle: complete, active: allowed })
        : mountHomeTitleVisual(copy, title, selection.effect as HomeTitleVisualKind, complete);
    if (current === epoch && running) cleanupEffect = cleanup;
    else cleanup();
  };
  const refresh = () => {
    if (disposed) return;
    if (palette !== root.dataset.theme) {
      palette = root.dataset.theme;
      settle();
    }
    if (!allowed()) {
      settle();
      return;
    }
    if (style && style !== currentStyle()) settle();
    if (copy.dataset.titleEffect === "video") {
      if (video?.dataset.videoTextState === "settled") {
        videoFinished = true;
        advanceOnStart = videoPlayed || video.dataset.videoTextReason === "completed";
        clearTimer();
      } else {
        if (video?.dataset.videoTextState === "playing") videoPlayed = true;
        copy.dataset.titleEffectStage =
          video?.dataset.videoTextState === "playing" ? "active" : "waiting";
      }
    }
    start();
  };
  const compositionStart = () => {
    composing = true;
    refresh();
  };
  const compositionEnd = () => {
    composing = false;
    refresh();
  };
  const prepareSelection = (event: Event) => {
    if (!copy.closest("h1")?.contains?.(event.target as Node)) return;
    selecting = true;
    settle();
  };
  const finishSelection = () => {
    selecting = false;
    refresh();
  };
  copy.dataset.titleCopyIndex = "0";
  options.onTitleChange?.(title, titleIndex);
  copy.dataset.titleEffectCycles = "0";
  settle();
  const rootObserver = new MutationObserver(refresh);
  rootObserver.observe(root, {
    attributes: true,
    attributeFilter: [
      "data-interface-style",
      "data-theme",
      "data-motion",
      "data-page-visible",
      "data-orbit-background",
    ],
  });
  const runObserver = new MutationObserver(refresh);
  runObserver.observe(view, { attributes: true, attributeFilter: ["data-run-state"] });
  const videoObserver = new MutationObserver(refresh);
  if (video)
    videoObserver.observe(video, { attributes: true, attributeFilter: ["data-video-text-state"] });
  view.addEventListener("input", refresh, { passive: true });
  copy.addEventListener("home-title-refresh", refresh);
  view.addEventListener("compositionstart", compositionStart);
  view.addEventListener("compositionend", compositionEnd);
  view.addEventListener("pointerdown", prepareSelection, true);
  document.addEventListener("pointerup", finishSelection);
  document.addEventListener("pointercancel", finishSelection);
  document.addEventListener("selectionchange", refresh);
  document.addEventListener("visibilitychange", refresh);
  flat.addEventListener("change", refresh);
  const viewportObserver =
    solid() && typeof IntersectionObserver === "function"
      ? new IntersectionObserver((entries) => {
          if (disposed) return;
          const entry = entries.find((item) => item.target === copy);
          if (!entry) return;
          visible = entry.isIntersecting && entry.intersectionRatio > 0;
          refresh();
        })
      : undefined;
  viewportObserver?.observe(copy);
  const unmountFlow = solid()
    ? undefined
    : mountOrbitFlow(copy, (state, source) => {
        flow = state;
        power = source;
        refresh();
      });
  refresh();
  return () => {
    if (disposed) return;
    disposed = true;
    settle();
    unmountFlow?.();
    viewportObserver?.disconnect();
    rootObserver.disconnect();
    runObserver.disconnect();
    videoObserver.disconnect();
    view.removeEventListener("input", refresh);
    copy.removeEventListener("home-title-refresh", refresh);
    view.removeEventListener("compositionstart", compositionStart);
    view.removeEventListener("compositionend", compositionEnd);
    view.removeEventListener("pointerdown", prepareSelection, true);
    document.removeEventListener("pointerup", finishSelection);
    document.removeEventListener("pointercancel", finishSelection);
    document.removeEventListener("selectionchange", refresh);
    document.removeEventListener("visibilitychange", refresh);
    flat.removeEventListener("change", refresh);
  };
}
