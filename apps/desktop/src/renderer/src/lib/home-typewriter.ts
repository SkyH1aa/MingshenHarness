// Local typing/deleting loop adapted from Inspira UI TypewriterText.vue, revision
// cc384ec9d240bbbadb6b8e7375d20d3657f071a7. Copyright (c) 2024-2026 rahulv.dev.
// Original component credits Fancy Components. See THIRD_PARTY_NOTICES.md.
import { type FlowState, mountOrbitFlow } from "./orbit-flow-lifecycle";

export function mountHomeTypewriter(
  copy: HTMLElement,
  title: string,
  enabled = true,
  options: { onCycle?: () => void; active?: () => boolean } = {},
): () => void {
  const view = copy.closest<HTMLElement>(".chat-view");
  if (!view || !title) return () => undefined;
  const root = document.documentElement;
  const flat = window.matchMedia(
    "(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
  );
  let flow: FlowState = "paused";
  let power = "unknown";
  let timer: number | undefined;
  let disposed = false;
  let visible = typeof IntersectionObserver !== "function";
  let phase: "settled" | "waiting" | "typing" | "holding" | "deleting" = "settled";
  let index = 0;
  let cycles = 0;
  const characters = Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(title),
    (item) => item.segment,
  );
  const step = Math.max(1, Math.ceil(characters.length / 40));

  const write = (value: string) => {
    if (copy.textContent !== value) copy.textContent = value;
  };
  const mark = (next: typeof phase) => {
    phase = next;
    copy.dataset.titlePhase = next;
    copy.dataset.titleIntro =
      next === "settled" ? "settled" : next === "holding" ? "complete" : "active";
    copy.dataset.titleCycles = String(cycles);
  };
  const cancel = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
  };
  const allowed = () => {
    const composer = view.querySelector<HTMLTextAreaElement>(".composer textarea");
    const run = view.dataset.runState;
    return (
      enabled &&
      visible &&
      root.dataset.interfaceStyle === "orbit" &&
      root.dataset.motion !== "off" &&
      root.dataset.orbitBackground !== "static" &&
      root.dataset.pageVisible !== "false" &&
      !document.hidden &&
      !flat.matches &&
      (!run || run === "idle" || run === "completed") &&
      !composer?.value.trim() &&
      (options.active?.() ?? (flow === "running" || (flow === "economy" && power === "ac")))
    );
  };
  const settle = () => {
    cancel();
    mark("settled");
    write(title);
  };
  const schedule = (delay: number, action: () => void) => {
    cancel();
    const expected = Date.now() + delay;
    timer = window.setTimeout(() => {
      timer = undefined;
      if (disposed) return;
      if (!allowed()) {
        settle();
        return;
      }
      // Never catch up missed character updates after sleep or a suspended page.
      if (Date.now() > expected + 5000) {
        settle();
        start();
        return;
      }
      action();
    }, delay);
  };
  const type = () => {
    mark("typing");
    index = Math.min(characters.length, index + step);
    write(characters.slice(0, index).join(""));
    if (index < characters.length) schedule(70, type);
    else {
      mark("holding");
      schedule(1800, remove);
    }
  };
  const remove = () => {
    mark("deleting");
    index = Math.max(0, index - step);
    write(characters.slice(0, index).join(""));
    if (index > 0) schedule(45, remove);
    else {
      cycles++;
      options.onCycle?.();
      if (disposed) return;
      mark("waiting");
      schedule(650, type);
    }
  };
  const start = () => {
    if (disposed || !allowed() || phase !== "settled") return;
    mark("waiting");
    schedule(450, () => {
      index = 0;
      write("");
      mark("typing");
      schedule(70, type);
    });
  };
  const refresh = () => {
    if (disposed) return;
    if (!allowed()) settle();
    else start();
  };
  mark("settled");
  write(title);

  const viewObserver = new MutationObserver(refresh);
  viewObserver.observe(view, {
    attributes: true,
    attributeFilter: ["data-run-state"],
  });
  const rootObserver = new MutationObserver(refresh);
  rootObserver.observe(root, {
    attributes: true,
    attributeFilter: [
      "data-interface-style",
      "data-motion",
      "data-page-visible",
      "data-orbit-background",
    ],
  });
  const viewportObserver =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver((entries) => {
          if (disposed) return;
          const entry = entries.find((item) => item.target === copy);
          if (!entry) return;
          visible = entry.isIntersecting && entry.intersectionRatio > 0;
          refresh();
        })
      : undefined;
  viewportObserver?.observe(copy);
  view.addEventListener("input", refresh, { passive: true });
  document.addEventListener("visibilitychange", refresh);
  flat.addEventListener("change", refresh);
  // Rotation already owns this lifecycle; standalone mounts own their own gate.
  const unmountFlow = options.active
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
    viewObserver.disconnect();
    rootObserver.disconnect();
    viewportObserver?.disconnect();
    view.removeEventListener("input", refresh);
    document.removeEventListener("visibilitychange", refresh);
    flat.removeEventListener("change", refresh);
  };
}
