import { isScenePowerState, type ScenePowerSource } from "../../../shared/scene-power";
import type { FlowState } from "./orbit-flow-lifecycle";

interface BatteryStatus extends EventTarget {
  readonly charging: boolean;
  readonly level: number;
}
type BackdropNavigator = Navigator & {
  deviceMemory?: number;
  getBattery?: () => Promise<BatteryStatus>;
};

/** Persistent chrome decoration is independent of session, input, viewport and 3D activity. */
export function mountPersistentOrbitBackdrop(
  el: HTMLElement,
  onState: (state: FlowState, powerSource: ScenePowerSource) => void,
): () => void {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const flatMaterial = window.matchMedia(
    "(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
  );
  const device = navigator as BackdropNavigator;
  const lowEnd =
    (typeof device.hardwareConcurrency === "number" && device.hardwareConcurrency <= 4) ||
    (typeof device.deviceMemory === "number" && device.deviceMemory <= 4);
  let disposed = false;
  let economyBudget = false;
  let powerSource: ScenePowerSource = "unknown";
  let powerRevision = -1;
  let battery: BatteryStatus | undefined;
  let unsubscribePower: (() => void) | undefined;

  const refresh = () => {
    if (disposed) return;
    const root = document.documentElement.dataset;
    const explicitlyStatic = root.motion === "off" || root.orbitBackground === "static";
    const economy =
      economyBudget ||
      lowEnd ||
      document.hidden ||
      root.motion === "reduced" ||
      reducedMotion.matches ||
      flatMaterial.matches ||
      powerSource === "battery" ||
      Boolean(battery && (!battery.charging || battery.level <= 0.25));
    const state = explicitlyStatic ? "paused" : economy ? "economy" : "running";
    if (el.dataset.flowState === state && el.dataset.flowPowerSource === powerSource) return;
    el.dataset.flowState = state;
    el.dataset.flowPowerSource = powerSource;
    onState(state, powerSource);
  };
  const acceptPower = (value: unknown) => {
    if (disposed || !isScenePowerState(value) || value.revision <= powerRevision) return;
    powerRevision = value.revision;
    // A busy/hidden host budget lowers this independent 2D layer; it never disables it.
    economyBudget = value.backdropBudget ? value.backdropBudget !== "full" : !value.allowed;
    powerSource = value.powerSource ?? "unknown";
    refresh();
  };
  const preferences = new MutationObserver(refresh);
  preferences.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-motion", "data-orbit-background"],
  });
  document.addEventListener("visibilitychange", refresh);
  reducedMotion.addEventListener("change", refresh);
  flatMaterial.addEventListener("change", refresh);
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
    // No bridge must not hide a decorative background in a standalone shell.
  }
  if (device.getBattery) {
    void Promise.resolve()
      .then(() => device.getBattery?.())
      .then((result) => {
        if (disposed || !result) return;
        battery = result;
        battery.addEventListener("chargingchange", refresh);
        battery.addEventListener("levelchange", refresh);
        refresh();
      })
      .catch(() => undefined);
  }
  refresh();
  return () => {
    if (disposed) return;
    disposed = true;
    preferences.disconnect();
    unsubscribePower?.();
    document.removeEventListener("visibilitychange", refresh);
    reducedMotion.removeEventListener("change", refresh);
    flatMaterial.removeEventListener("change", refresh);
    battery?.removeEventListener("chargingchange", refresh);
    battery?.removeEventListener("levelchange", refresh);
    el.dataset.flowState = "paused";
    onState("paused", powerSource);
  };
}
