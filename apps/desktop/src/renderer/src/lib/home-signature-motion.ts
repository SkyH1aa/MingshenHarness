export const HOME_SIGNATURE_DURATION = 1900;

/** A finite foreground reveal, independent of ambient scenes and other session runs. */
export function mountHomeSignature(element: HTMLElement, initiallyEnabled = true) {
  let enabled = initiallyEnabled;
  let disposed = false;
  let finished = false;
  let drawing = false;
  let visible = typeof IntersectionObserver !== "function";
  let timer: number | undefined;
  const flat = window.matchMedia(
    "(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
  );
  const settle = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
    element.dataset.signatureState = "static";
    drawing = false;
  };
  const update = () => {
    if (disposed) return;
    const root = document.documentElement;
    const eligible =
      enabled &&
      visible &&
      !flat.matches &&
      root.dataset.motion !== "off" &&
      root.dataset.pageVisible !== "false" &&
      !document.hidden;
    if (!eligible) {
      if (drawing) finished = true;
      settle();
      return;
    }
    if (finished || drawing) return;
    drawing = true;
    element.dataset.signatureState = "drawing";
    timer = window.setTimeout(() => {
      finished = true;
      settle();
    }, HOME_SIGNATURE_DURATION);
  };
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-motion", "data-page-visible"],
  });
  const intersection =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver((entries) => {
          for (const entry of entries) {
            if (entry.target === element)
              visible = entry.isIntersecting && entry.intersectionRatio > 0;
          }
          update();
        })
      : undefined;
  intersection?.observe(element);
  document.addEventListener("visibilitychange", update);
  flat.addEventListener("change", update);
  update();
  return {
    setEnabled(next: boolean) {
      enabled = next;
      update();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      settle();
      observer.disconnect();
      intersection?.disconnect();
      document.removeEventListener("visibilitychange", update);
      flat.removeEventListener("change", update);
    },
  };
}
