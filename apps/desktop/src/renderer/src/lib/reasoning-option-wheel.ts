/* Circular option layout and frame-independent exponential smoothing adapted
 * from React Bits OptionWheel, 5427a690fb5f489113f83cbfbde0f29e7f345e0c.
 * Copyright (c) 2026 David Haz, MIT + Commons Clause. See THIRD_PARTY_NOTICES.md.
 * Local control adds bounded rendering, ARIA, scope-safe controlled state and
 * focus-only scrolling; no audio, looping selection or third-party runtime. */
export const REASONING_WHEEL_ROW = 25;
export const REASONING_WHEEL_DURATION = 280;

export function reasoningWheelIndex(value: number, count: number) {
  return Number.isFinite(value)
    ? Math.max(0, Math.min(Math.max(0, count - 1), Math.round(value)))
    : 0;
}

export function reasoningWheelKey(key: string, current: number, count: number) {
  if (!count) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowUp" || key === "ArrowLeft") return reasoningWheelIndex(current - 1, count);
  if (key === "ArrowDown" || key === "ArrowRight") return reasoningWheelIndex(current + 1, count);
  return null;
}

export function reasoningWheelPose(distance: number) {
  const tilt = (8 * Math.PI) / 180;
  const radius = REASONING_WHEEL_ROW / tilt;
  const angle = Math.min(Math.PI / 2, Math.max(-Math.PI / 2, distance * tilt));
  return {
    x: -radius * (1 - Math.cos(angle)) * 0.7,
    y: radius * Math.sin(angle),
    rotation: (angle * 180) / Math.PI,
    opacity: Math.max(0, 1 - Math.abs(distance) * 0.48),
  };
}

export function mountReasoningOptionWheel(element: HTMLElement, onChoose: (index: number) => void) {
  const root = document.documentElement;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let options = Array.from(element.querySelectorAll<HTMLElement>('[role="option"]'));
  let count = options.length;
  let selected = 0;
  let position = 0;
  let disabled = false;
  let disposed = false;
  let visible = typeof IntersectionObserver !== "function";
  let frame = 0;
  let last = 0;
  let deadline = 0;
  let wheelDelta = 0;
  let drag: { id: number; y: number; start: number; moved: boolean } | null = null;
  let suppressClick = false;
  const motion = () =>
    !disposed &&
    !disabled &&
    visible &&
    !document.hidden &&
    root.dataset.motion !== "off" &&
    root.dataset.pageVisible !== "false" &&
    !reduced.matches;
  const cancel = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };
  const paint = () => {
    options.forEach((option, index) => {
      const pose = reasoningWheelPose(index - position);
      option.style.transform = `translate(${pose.x.toFixed(2)}px, calc(${pose.y.toFixed(2)}px - 50%)) rotate(${pose.rotation.toFixed(2)}deg)`;
      option.style.opacity = String(pose.opacity);
      option.style.visibility = Math.abs(index - position) > 1.55 ? "hidden" : "visible";
      option.setAttribute("aria-selected", String(index === selected));
    });
    const active = options[selected];
    if (active) element.setAttribute("aria-activedescendant", active.id);
    else element.removeAttribute("aria-activedescendant");
    element.dataset.wheelIndex = String(selected);
  };
  const settle = () => {
    cancel();
    position = selected;
    paint();
    element.dataset.wheelState = "settled";
  };
  const animate = (now: number) => {
    frame = 0;
    if (!motion() || now >= deadline || Math.abs(position - selected) < 0.002) {
      settle();
      return;
    }
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    position += (selected - position) * (1 - Math.exp(-dt / 0.065));
    paint();
    frame = requestAnimationFrame(animate);
  };
  const start = () => {
    if (!motion()) {
      settle();
      return;
    }
    last = performance.now();
    deadline = last + REASONING_WHEEL_DURATION;
    element.dataset.wheelState = "moving";
    if (!frame) frame = requestAnimationFrame(animate);
  };
  const choose = (value: number) => {
    if (disposed || disabled || count < 1) return;
    const next = reasoningWheelIndex(value, count);
    if (next === selected) return;
    // Update before notifying React: consecutive native events must not use
    // an old controlled prop while the serialized IPC queue is still pending.
    selected = next;
    paint();
    start();
    onChoose(next);
  };
  const key = (event: KeyboardEvent) => {
    if (disabled || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const next = reasoningWheelKey(event.key, selected, count);
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    wheelDelta = 0;
    choose(next);
  };
  const wheel = (event: WheelEvent) => {
    if (
      disabled ||
      count < 2 ||
      document.activeElement !== element ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      !event.deltaY
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    const delta = event.deltaY * (event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? 100 : 1);
    if (wheelDelta && Math.sign(wheelDelta) !== Math.sign(delta)) wheelDelta = 0;
    wheelDelta += Math.max(-REASONING_WHEEL_ROW, Math.min(REASONING_WHEEL_ROW, delta));
    if (Math.abs(wheelDelta) >= REASONING_WHEEL_ROW) {
      choose(selected + Math.sign(wheelDelta));
      wheelDelta = 0;
    }
  };
  const down = (event: PointerEvent) => {
    if (disabled || event.button !== 0 || !event.isPrimary || count < 1) return;
    element.focus({ preventScroll: true });
    event.preventDefault();
    wheelDelta = 0;
    suppressClick = false;
    drag = { id: event.pointerId, y: event.clientY, start: selected, moved: false };
  };
  const move = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id || disabled) return;
    const delta = event.clientY - drag.y;
    if (!drag.moved && Math.abs(delta) > 4) {
      drag.moved = true;
      element.setPointerCapture(drag.id);
    }
    if (!drag.moved) return;
    event.preventDefault();
    suppressClick = true;
    element.dataset.wheelDragging = "true";
    choose(drag.start - delta / REASONING_WHEEL_ROW);
  };
  const end = (event?: PointerEvent) => {
    if (!drag || (event && event.pointerId !== drag.id)) return;
    const pointerId = drag.id;
    drag = null;
    if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
    delete element.dataset.wheelDragging;
  };
  const click = (event: MouseEvent) => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    const option = (event.target as HTMLElement | null)?.closest<HTMLElement>('[role="option"]');
    if (!option || !element.contains(option)) return;
    const index = Number(option.dataset.optionIndex);
    if (Number.isInteger(index) && index >= 0 && index < count) choose(index);
  };
  const stop = () => {
    if (disabled || document.hidden || root.dataset.pageVisible === "false") end();
    if (!motion()) settle();
  };
  const blur = () => {
    wheelDelta = 0;
    end();
  };
  const attributes = new MutationObserver(stop);
  attributes.observe(root, {
    attributes: true,
    attributeFilter: ["data-motion", "data-page-visible"],
  });
  const intersection =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver((entries) => {
          visible = entries.at(-1)?.isIntersecting ?? false;
          stop();
        })
      : undefined;
  intersection?.observe(element);
  element.addEventListener("keydown", key);
  element.addEventListener("wheel", wheel, { passive: false });
  element.addEventListener("pointerdown", down);
  element.addEventListener("pointermove", move);
  element.addEventListener("pointerup", end);
  element.addEventListener("pointercancel", end);
  element.addEventListener("lostpointercapture", end);
  element.addEventListener("click", click);
  element.addEventListener("blur", blur);
  // Before the movement threshold there is no capture, so release can occur
  // outside the wheel. It must not leave a drag armed for the next hover.
  document.addEventListener("pointerup", end);
  document.addEventListener("pointercancel", end);
  document.addEventListener("visibilitychange", stop);
  reduced.addEventListener("change", stop);
  return {
    configure(value: number, unavailable: boolean) {
      if (disposed) return;
      options = Array.from(element.querySelectorAll<HTMLElement>('[role="option"]'));
      count = options.length;
      disabled = unavailable || !count;
      const next = reasoningWheelIndex(value, count);
      const changed = next !== selected;
      selected = next;
      // React may have just written controlled static poses. Restore the
      // current interpolated pose before paint rather than jumping backwards.
      paint();
      if (disabled) {
        end();
        settle();
      } else if (changed) start();
      else if (!frame) settle();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      end();
      cancel();
      attributes.disconnect();
      intersection?.disconnect();
      element.removeEventListener("keydown", key);
      element.removeEventListener("wheel", wheel);
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", end);
      element.removeEventListener("pointercancel", end);
      element.removeEventListener("lostpointercapture", end);
      element.removeEventListener("click", click);
      element.removeEventListener("blur", blur);
      document.removeEventListener("pointerup", end);
      document.removeEventListener("pointercancel", end);
      document.removeEventListener("visibilitychange", stop);
      reduced.removeEventListener("change", stop);
    },
  };
}
