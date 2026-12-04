function boundedIndex(value: number, count: number) {
  return Number.isFinite(value)
    ? Math.max(0, Math.min(Math.max(0, count - 1), Math.round(value)))
    : 0;
}

export function balanceTrackStyle(index: number, count: number) {
  const fraction = count > 1 ? boundedIndex(index, count) / (count - 1) : 0;
  return {
    "--balance-position": `${fraction * 100}%`,
    "--balance-tilt": `${count > 1 ? (fraction - 0.5) * 9 : 0}deg`,
  };
}

export function mountBalanceSlider(element: HTMLElement, onChoose: (index: number) => void) {
  let selected = 0;
  let count = 0;
  let disabled = true;
  let disposed = false;
  let drag: { id: number; left: number; width: number } | null = null;

  const paint = () => {
    element.setAttribute("aria-valuenow", String(selected));
    for (const [name, value] of Object.entries(balanceTrackStyle(selected, count))) {
      element.style.setProperty(name, value);
    }
  };
  const end = (event?: PointerEvent) => {
    if (!drag || (event && event.pointerId !== drag.id)) return;
    const pointerId = drag.id;
    drag = null;
    delete element.dataset.balanceDragging;
    try {
      if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
    } catch {}
  };
  const choose = (value: number) => {
    if (disposed || disabled || count < 2) return;
    const next = boundedIndex(value, count);
    if (next === selected) return;
    selected = next;
    paint();
    onChoose(next);
  };
  const point = (event: PointerEvent) => {
    if (!drag || !Number.isFinite(event.clientX)) return;
    choose(((event.clientX - drag.left) / drag.width) * (count - 1));
  };
  const down = (event: PointerEvent) => {
    if (disposed || disabled || count < 2 || drag || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    const bounds = element.getBoundingClientRect();
    if (!Number.isFinite(bounds.width) || bounds.width <= 0) return;
    drag = { id: event.pointerId, left: bounds.left, width: bounds.width };
    element.focus({ preventScroll: true });
    try {
      element.setPointerCapture(event.pointerId);
    } catch {
      end();
      return;
    }
    element.dataset.balanceDragging = "true";
    point(event);
  };
  const move = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return;
    event.preventDefault();
    point(event);
  };
  const up = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return;
    event.preventDefault();
    try {
      point(event);
    } finally {
      end(event);
    }
  };
  const key = (event: KeyboardEvent) => {
    if (
      disposed ||
      disabled ||
      count < 2 ||
      event.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return;
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? count - 1
          : event.key === "ArrowRight" || event.key === "ArrowUp"
            ? selected + 1
            : event.key === "ArrowLeft" || event.key === "ArrowDown"
              ? selected - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    choose(next);
  };
  const blur = () => end();
  const visibility = () => {
    if (document.hidden) end();
  };
  const dragStart = (event: DragEvent) => event.preventDefault();
  element.addEventListener("pointerdown", down);
  element.addEventListener("pointermove", move);
  element.addEventListener("pointerup", up);
  element.addEventListener("pointercancel", end);
  element.addEventListener("lostpointercapture", end);
  element.addEventListener("keydown", key);
  element.addEventListener("blur", blur);
  element.addEventListener("dragstart", dragStart);
  document.addEventListener("pointerup", up);
  document.addEventListener("pointercancel", end);
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("blur", blur);

  return {
    configure(value: number, optionCount: number, unavailable: boolean) {
      if (disposed) return;
      const nextCount = Number.isFinite(optionCount) ? Math.max(0, Math.floor(optionCount)) : 0;
      if (unavailable || nextCount !== count) end();
      count = nextCount;
      disabled = unavailable || !count;
      selected = boundedIndex(value, count);
      element.setAttribute("aria-valuemin", "0");
      element.setAttribute("aria-valuemax", String(Math.max(0, count - 1)));
      element.setAttribute("aria-disabled", String(disabled));
      paint();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      end();
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", up);
      element.removeEventListener("pointercancel", end);
      element.removeEventListener("lostpointercapture", end);
      element.removeEventListener("keydown", key);
      element.removeEventListener("blur", blur);
      element.removeEventListener("dragstart", dragStart);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", end);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("blur", blur);
    },
  };
}
