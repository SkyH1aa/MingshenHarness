// Placeholder rotation and submitted-text disappearance adapted from Inspira UI's
// VanishingInput.vue, revision cc384ec9d240bbbadb6b8e7375d20d3657f071a7 (MIT).
// Copyright (c) 2024-2026 rahulv.dev. See THIRD_PARTY_NOTICES.md.
export const COMPOSER_PLACEHOLDER_DELAY = 4200;
export const COMPOSER_VANISH_DURATION = 420;

export interface ComposerPromptEffectsHandle {
  setIdle(idle: boolean): void;
  accepted(text: string): void;
  dispose(): void;
}

export function mountComposerPromptEffects(
  field: HTMLTextAreaElement,
  placeholder: HTMLElement,
  vanished: HTMLElement,
  prompts: readonly string[],
): ComposerPromptEffectsHandle {
  const root = document.documentElement;
  const composer = field.closest<HTMLElement>(".composer");
  if (!composer || prompts.length === 0) return { setIdle() {}, accepted() {}, dispose() {} };

  const flat = window.matchMedia(
    "(prefers-reduced-motion: reduce), (prefers-contrast: more), (forced-colors: active)",
  );
  let idle = false;
  let composing = false;
  let visible = false;
  let disposed = false;
  let index = 0;
  let remaining = prompts.length;
  let cycleTimer: number | undefined;
  let vanishTimer: number | undefined;
  let pendingTimer: number | undefined;
  const allowed = () =>
    !disposed &&
    visible &&
    !document.hidden &&
    root.dataset.pageVisible !== "false" &&
    root.dataset.motion !== "off" &&
    !flat.matches;
  const clearCycle = () => {
    if (cycleTimer !== undefined) window.clearTimeout(cycleTimer);
    cycleTimer = undefined;
  };
  const clearVanish = () => {
    if (vanishTimer !== undefined) window.clearTimeout(vanishTimer);
    if (pendingTimer !== undefined) window.clearTimeout(pendingTimer);
    vanishTimer = undefined;
    pendingTimer = undefined;
    vanished.hidden = true;
    vanished.dataset.state = "idle";
    vanished.replaceChildren();
  };
  const position = () => {
    if (disposed) return;
    const bounds = field.getBoundingClientRect();
    const parent = composer.getBoundingClientRect();
    const style = window.getComputedStyle(field);
    const leftPadding = Number.parseFloat(style.paddingLeft) || 0;
    const rightPadding = Number.parseFloat(style.paddingRight) || 0;
    const topPadding = Number.parseFloat(style.paddingTop) || 0;
    for (const layer of [placeholder, vanished]) {
      layer.style.left = `${bounds.left - parent.left - composer.clientLeft + leftPadding}px`;
      // Insets follow responsive composer width even before ResizeObserver is delivered.
      layer.style.right = `${Math.max(0, parent.right - bounds.right - composer.clientLeft + rightPadding)}px`;
      layer.style.top = `${bounds.top - parent.top - composer.clientTop + topPadding}px`;
      layer.style.width = "";
      layer.style.fontFamily = style.fontFamily;
      layer.style.fontSize = style.fontSize;
      layer.style.fontWeight = style.fontWeight;
      layer.style.lineHeight = style.lineHeight;
    }
  };
  const refresh = () => {
    if (disposed) return;
    if (!allowed() || composing || field.value.length > 0) clearVanish();
    const rotate =
      allowed() &&
      idle &&
      !composing &&
      !field.disabled &&
      field.value.length === 0 &&
      vanished.hidden;
    if (!rotate) {
      clearCycle();
      placeholder.hidden = true;
      if (vanished.hidden) field.removeAttribute("data-placeholder-cycle");
      return;
    }
    position();
    placeholder.hidden = false;
    field.dataset.placeholderCycle = "active";
    if (placeholder.dataset.placeholderIndex !== String(index)) {
      placeholder.dataset.placeholderIndex = String(index);
      const text = document.createElement("span");
      text.className = "composer-placeholder__text";
      text.textContent = prompts[index] ?? "";
      const steps = document.createElement("span");
      steps.className = "composer-placeholder__steps";
      for (let step = 0; step < prompts.length; step += 1) {
        const dot = document.createElement("i");
        dot.dataset.active = step === index ? "true" : "false";
        steps.append(dot);
      }
      placeholder.replaceChildren(text, steps);
    }
    // Visit this session's suggestions once. Returning to the original prompt
    // leaves no timer behind, including during a long idle reading session.
    if (cycleTimer === undefined && remaining > 0 && prompts.length > 1) {
      cycleTimer = window.setTimeout(() => {
        cycleTimer = undefined;
        index = (index + 1) % prompts.length;
        remaining -= 1;
        refresh();
      }, COMPOSER_PLACEHOLDER_DELAY);
    }
  };
  const input = () => refresh();
  const compositionStart = () => {
    composing = true;
    refresh();
  };
  const compositionEnd = () => {
    composing = false;
    refresh();
  };
  const intersection = new IntersectionObserver((entries) => {
    const latest = entries.at(-1);
    if (!latest || latest.target !== field) return;
    visible = latest.isIntersecting && latest.intersectionRatio > 0;
    refresh();
  });
  intersection.observe(field);
  const resize = new ResizeObserver(position);
  resize.observe(field);
  resize.observe(composer);
  const appearance = new MutationObserver(refresh);
  appearance.observe(root, {
    attributes: true,
    attributeFilter: ["data-motion", "data-page-visible", "data-theme", "data-interface-style"],
  });
  field.addEventListener("input", input);
  field.addEventListener("compositionstart", compositionStart);
  field.addEventListener("compositionend", compositionEnd);
  document.addEventListener("visibilitychange", refresh);
  flat.addEventListener("change", refresh);
  placeholder.hidden = true;
  clearVanish();

  return {
    setIdle(next) {
      idle = next;
      refresh();
    },
    accepted(text) {
      clearVanish();
      if (!allowed() || !text || composing) return;
      // The request and draft acceptance have already finished. A single
      // deferred check lets React commit the empty textarea without delaying send.
      pendingTimer = window.setTimeout(() => {
        pendingTimer = undefined;
        if (!allowed() || composing || field.value.length > 0) return;
        const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
          text.slice(0, 512),
        );
        const copy: string[] = [];
        for (const item of segments) {
          if (copy.length >= 96 || item.segment.includes("\n")) break;
          copy.push(item.segment);
        }
        if (copy.length === 0) return;
        const fragment = document.createDocumentFragment();
        const size = Math.max(1, Math.ceil(copy.length / 12));
        for (let offset = 0; offset < copy.length; offset += size) {
          const part = document.createElement("span");
          part.textContent = copy.slice(offset, offset + size).join("");
          part.style.setProperty("--vanish-step", String(offset / size));
          fragment.append(part);
        }
        vanished.replaceChildren(fragment);
        vanished.hidden = false;
        vanished.dataset.state = "vanishing";
        clearCycle();
        placeholder.hidden = true;
        field.dataset.placeholderCycle = "vanishing";
        position();
        vanishTimer = window.setTimeout(() => {
          vanishTimer = undefined;
          clearVanish();
          refresh();
        }, COMPOSER_VANISH_DURATION);
      }, 0);
    },
    dispose() {
      disposed = true;
      clearCycle();
      clearVanish();
      placeholder.hidden = true;
      field.removeAttribute("data-placeholder-cycle");
      intersection.disconnect();
      resize.disconnect();
      appearance.disconnect();
      field.removeEventListener("input", input);
      field.removeEventListener("compositionstart", compositionStart);
      field.removeEventListener("compositionend", compositionEnd);
      document.removeEventListener("visibilitychange", refresh);
      flat.removeEventListener("change", refresh);
    },
  };
}
