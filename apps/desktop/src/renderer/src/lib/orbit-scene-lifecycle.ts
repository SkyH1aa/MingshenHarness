import { isScenePowerState } from "../../../shared/scene-power";
import { orbitSceneSnapshots } from "./orbit-scene-snapshot";

interface OrbitSceneModule {
  startOrbitScene(
    canvas: HTMLCanvasElement,
    done: (rendered: boolean) => void,
    animate?: boolean,
  ): () => void;
}

interface BatteryStatus extends EventTarget {
  readonly charging: boolean;
  readonly level: number;
}

type BatteryNavigator = Navigator & { getBattery?: () => Promise<BatteryStatus> };

/**
 * Keeps the lazy renderer outside the chat rendering path and tears it down as
 * soon as the user resumes interacting or the window is no longer eligible.
 */
export function mountOrbitScene(
  canvas: HTMLCanvasElement,
  load: () => Promise<OrbitSceneModule> = () => import("./orbit-scene-renderer"),
  options: { still?: boolean; suspended?: boolean } = {},
): () => void {
  if (options.suspended) {
    canvas.dataset.orbitSceneState = "paused";
    return () => undefined;
  }
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const flatMaterial = window.matchMedia(
    "(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
  );
  let disposed = false;
  let generation = 0;
  let completed = orbitSceneSnapshots.restore(canvas);
  let loading = false;
  let stopRenderer: (() => void) | null = null;
  let timer: number | undefined;
  let idle: number | undefined;
  let battery: BatteryStatus | null = null;
  let batteryPending = false;
  let palette = document.documentElement.dataset.theme === "day" ? "day" : "night";
  let hostPowerAllowed = false;
  let powerRevision = -1;
  let unsubscribePower: (() => void) | undefined;
  if (completed) canvas.dataset.orbitSceneState = "cached";

  const clear = () => {
    canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
  };
  const cancel = (erase: boolean) => {
    generation += 1;
    loading = false;
    if (timer !== undefined) window.clearTimeout(timer);
    if (idle !== undefined && "cancelIdleCallback" in window) window.cancelIdleCallback(idle);
    timer = undefined;
    idle = undefined;
    stopRenderer?.();
    stopRenderer = null;
    if (erase) clear();
  };
  const eligible = () =>
    !document.hidden &&
    !reducedMotion.matches &&
    !flatMaterial.matches &&
    hostPowerAllowed &&
    !batteryPending &&
    (!battery || battery.charging || battery.level > 0.25);

  const begin = () => {
    if (disposed || !eligible() || completed || loading || stopRenderer) return;
    loading = true;
    const started = ++generation;
    void load()
      .then((module) => {
        if (disposed || started !== generation || !eligible()) return;
        loading = false;
        canvas.dataset.orbitSceneState = "rendering";
        stopRenderer = module.startOrbitScene(
          canvas,
          (rendered) => {
            if (disposed || started !== generation) return;
            stopRenderer = null;
            completed = true;
            if (rendered) orbitSceneSnapshots.save(canvas);
            canvas.dataset.orbitSceneState = rendered ? "settled" : "unavailable";
          },
          !options.still,
        );
      })
      .catch(() => {
        if (disposed || started !== generation) return;
        loading = false;
        completed = true;
        canvas.dataset.orbitSceneState = "unavailable";
      });
  };
  const schedule = () => {
    if (
      disposed ||
      !eligible() ||
      completed ||
      loading ||
      stopRenderer ||
      timer !== undefined ||
      idle !== undefined
    )
      return;
    canvas.dataset.orbitSceneState = "waiting";
    timer = window.setTimeout(() => {
      timer = undefined;
      if ("requestIdleCallback" in window) {
        idle = window.requestIdleCallback(
          () => {
            idle = undefined;
            begin();
          },
          { timeout: 1200 },
        );
      } else begin();
    }, 650);
  };
  const refresh = () => {
    if (!eligible()) {
      // A finished 2D frame is already safe while paused; do not repaint it for gate events.
      cancel(!completed && stopRenderer !== null);
      if (!completed) completed = orbitSceneSnapshots.restore(canvas);
      canvas.dataset.orbitSceneState = completed ? "cached" : "paused";
    } else schedule();
  };
  const pauseForInteraction = () => {
    if (completed || disposed || !eligible()) return;
    cancel(stopRenderer !== null);
    schedule();
  };
  const themeChanged = () => {
    const nextPalette = document.documentElement.dataset.theme === "day" ? "day" : "night";
    if (nextPalette === palette) return;
    palette = nextPalette;
    cancel(true);
    completed = orbitSceneSnapshots.restore(canvas);
    if (completed) canvas.dataset.orbitSceneState = "cached";
    refresh();
  };
  const acceptPower = (state: unknown) => {
    if (!isScenePowerState(state) || state.revision < powerRevision || disposed) return;
    powerRevision = state.revision;
    hostPowerAllowed = state.allowed;
    refresh();
  };
  document.addEventListener("visibilitychange", refresh);
  reducedMotion.addEventListener("change", refresh);
  flatMaterial.addEventListener("change", refresh);
  window.addEventListener("scroll", pauseForInteraction, { capture: true, passive: true });
  window.addEventListener("keydown", pauseForInteraction, { passive: true });
  window.addEventListener("pointerdown", pauseForInteraction, { passive: true });
  const observer = new MutationObserver(themeChanged);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  try {
    const bridge = window.mingshen;
    if (bridge?.getScenePowerState && bridge.onScenePowerState) {
      unsubscribePower = bridge.onScenePowerState(acceptPower);
      void bridge
        .getScenePowerState()
        .then(acceptPower)
        .catch(() => undefined);
    }
  } catch {
    hostPowerAllowed = false;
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
    disposed = true;
    cancel(true);
    observer.disconnect();
    unsubscribePower?.();
    document.removeEventListener("visibilitychange", refresh);
    reducedMotion.removeEventListener("change", refresh);
    flatMaterial.removeEventListener("change", refresh);
    window.removeEventListener("scroll", pauseForInteraction, true);
    window.removeEventListener("keydown", pauseForInteraction);
    window.removeEventListener("pointerdown", pauseForInteraction);
    battery?.removeEventListener("chargingchange", refresh);
    battery?.removeEventListener("levelchange", refresh);
  };
}
