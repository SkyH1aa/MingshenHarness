import {
  isScenePowerState,
  type ScenePowerSource,
  type ScenePowerState,
} from "../../../shared/scene-power";

interface BatteryStatus extends EventTarget {
  readonly charging: boolean;
  readonly level: number;
}

type BatteryNavigator = Navigator & { getBattery?: () => Promise<BatteryStatus> };
export type FlowState = "running" | "economy" | "paused";

/** Gates CSS flow without a render loop or subscriptions to conversation content. */
export function mountOrbitFlow(
  el: HTMLElement,
  onState?: (state: FlowState, powerSource: ScenePowerSource) => void,
  ownsPointerGesture?: (event: PointerEvent) => boolean,
  options?: { pauseOnInteraction?: boolean },
): () => void {
  const pauseOnInteraction = options?.pauseOnInteraction !== false;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const flatMaterial = window.matchMedia(
    "(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
  );
  let disposed = false;
  let budget: NonNullable<ScenePowerState["backdropBudget"]> = "off";
  let powerSource: ScenePowerSource = "unknown";
  let powerRevision = -1;
  let inViewport = typeof IntersectionObserver !== "function";
  let interacting = false;
  let timer: number | undefined;
  let battery: BatteryStatus | null = null;
  let batteryPending = false;
  let unsubscribePower: (() => void) | undefined;

  const setState = (state: FlowState) => {
    const sourceChanged = el.dataset.flowPowerSource !== powerSource;
    if (el.dataset.flowState === state && !sourceChanged) return;
    if (el.dataset.flowState !== state) el.dataset.flowState = state;
    if (sourceChanged) el.dataset.flowPowerSource = powerSource;
    onState?.(state, powerSource);
  };
  const eligible = () =>
    budget !== "off" &&
    !document.hidden &&
    inViewport &&
    !reducedMotion.matches &&
    !flatMaterial.matches &&
    !batteryPending &&
    (!battery || battery.charging || battery.level > 0.25);
  const refresh = () => {
    if (disposed) return;
    setState(!eligible() || interacting ? "paused" : budget === "economy" ? "economy" : "running");
  };
  const pauseForInteraction = () => {
    if (disposed || !pauseOnInteraction) return;
    interacting = true;
    if (timer !== undefined) window.clearTimeout(timer);
    refresh();
    timer = window.setTimeout(() => {
      timer = undefined;
      interacting = false;
      refresh();
    }, 800);
  };
  const pointerDown = (event: PointerEvent) => {
    if (!ownsPointerGesture?.(event)) pauseForInteraction();
  };
  const acceptPower = (state: unknown) => {
    if (disposed || !isScenePowerState(state) || state.revision <= powerRevision) return;
    powerRevision = state.revision;
    budget = state.backdropBudget ?? (state.allowed ? "full" : "off");
    powerSource = state.powerSource ?? "unknown";
    refresh();
  };

  const observer =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver((entries) => {
          if (disposed) return;
          let entry: IntersectionObserverEntry | undefined;
          for (const item of entries) if (item.target === el) entry = item;
          if (!entry) return;
          inViewport = entry.isIntersecting && entry.intersectionRatio > 0;
          refresh();
        })
      : undefined;
  observer?.observe(el);
  document.addEventListener("visibilitychange", refresh);
  reducedMotion.addEventListener("change", refresh);
  flatMaterial.addEventListener("change", refresh);
  if (pauseOnInteraction) {
    window.addEventListener("scroll", pauseForInteraction, { capture: true, passive: true });
    window.addEventListener("input", pauseForInteraction, { capture: true, passive: true });
    window.addEventListener("keydown", pauseForInteraction, { passive: true });
    window.addEventListener("pointerdown", pointerDown, { passive: true });
  }

  try {
    const bridge = window.mingshen ?? window.startupPresentation;
    if (bridge?.getScenePowerState && bridge.onScenePowerState) {
      unsubscribePower = bridge.onScenePowerState(acceptPower);
      void bridge
        .getScenePowerState()
        .then(acceptPower)
        .catch(() => undefined);
    }
  } catch {
    budget = "off";
  }

  const getBattery = (navigator as BatteryNavigator).getBattery;
  if (getBattery) {
    batteryPending = true;
    void Promise.resolve()
      .then(() => getBattery.call(navigator))
      .then((result) => {
        if (disposed) return;
        battery = result;
        batteryPending = false;
        battery.addEventListener("chargingchange", refresh);
        battery.addEventListener("levelchange", refresh);
        refresh();
      })
      .catch(() => {
        if (disposed) return;
        batteryPending = false;
        refresh();
      });
  }
  refresh();

  return () => {
    if (disposed) return;
    disposed = true;
    if (timer !== undefined) window.clearTimeout(timer);
    setState("paused");
    observer?.disconnect();
    unsubscribePower?.();
    document.removeEventListener("visibilitychange", refresh);
    reducedMotion.removeEventListener("change", refresh);
    flatMaterial.removeEventListener("change", refresh);
    window.removeEventListener("scroll", pauseForInteraction, true);
    window.removeEventListener("input", pauseForInteraction, true);
    window.removeEventListener("keydown", pauseForInteraction);
    window.removeEventListener("pointerdown", pointerDown);
    battery?.removeEventListener("chargingchange", refresh);
    battery?.removeEventListener("levelchange", refresh);
  };
}
