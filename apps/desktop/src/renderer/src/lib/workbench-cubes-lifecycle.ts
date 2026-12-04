import { isScenePowerState, type ScenePowerSource } from "../../../shared/scene-power";
import type { FlowState } from "./orbit-flow-lifecycle";

interface BatteryStatus extends EventTarget {
  readonly charging: boolean;
  readonly level: number;
}
type CubesNavigator = Navigator & {
  deviceMemory?: number;
  getBattery?: () => Promise<BatteryStatus>;
};

/** The persistent Simple layer never subscribes to conversation or input activity. */
export function mountPersistentCubesBackdrop(
  el: HTMLElement,
  onState: (state: FlowState, powerSource: ScenePowerSource) => void,
): () => void {
  const media = {
    motion: window.matchMedia("(prefers-reduced-motion: reduce)"),
    transparency: window.matchMedia("(prefers-reduced-transparency: reduce)"),
    contrast: window.matchMedia("(prefers-contrast: more)"),
    colors: window.matchMedia("(forced-colors: active)"),
  };
  const device = navigator as CubesNavigator;
  const lowEnd =
    (typeof device.hardwareConcurrency === "number" && device.hardwareConcurrency <= 4) ||
    (typeof device.deviceMemory === "number" && device.deviceMemory <= 4);
  let disposed = false;
  let hostEconomy = false;
  let powerSource: ScenePowerSource = "unknown";
  let revision = -1;
  let battery: BatteryStatus | undefined;
  let unsubscribePower: (() => void) | undefined;
  let publishedState: FlowState | undefined;
  let publishedSource: ScenePowerSource | undefined;

  const refresh = () => {
    if (disposed) return;
    const root = document.documentElement.dataset;
    const paused = [
      root.motion === "off" && "motion-off",
      media.transparency.matches && "reduced-transparency",
      media.contrast.matches && "high-contrast",
      media.colors.matches && "forced-colors",
    ].filter(Boolean);
    const economy = [
      hostEconomy && "host-budget",
      lowEnd && "low-end-device",
      document.hidden && "hidden",
      (root.motion === "reduced" || media.motion.matches) && "reduced-motion",
      powerSource === "unknown" && "unknown-power",
      powerSource === "battery" && "battery-power",
      battery && !battery.charging && "battery-discharging",
      battery && battery.level <= 0.25 && "low-battery",
    ].filter(Boolean);
    const state: FlowState = paused.length ? "paused" : economy.length ? "economy" : "running";
    el.dataset.flowState = state;
    el.dataset.flowPowerSource = powerSource;
    el.dataset.flowPowerRevision = String(revision);
    el.dataset.flowReason = [...paused, ...economy].join(",") || "full-budget";
    if (state === publishedState && powerSource === publishedSource) return;
    publishedState = state;
    publishedSource = powerSource;
    onState(state, powerSource);
  };
  const acceptPower = (value: unknown) => {
    if (disposed || !isScenePowerState(value) || value.revision <= revision) return;
    revision = value.revision;
    hostEconomy = value.backdropBudget ? value.backdropBudget !== "full" : !value.allowed;
    powerSource = value.powerSource ?? "unknown";
    refresh();
  };
  const preferences = new MutationObserver(refresh);
  preferences.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-motion"],
  });
  document.addEventListener("visibilitychange", refresh);
  for (const query of Object.values(media)) query.addEventListener("change", refresh);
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
    // Unknown power keeps the independent field moving at its lower budget.
  }
  if (device.getBattery) {
    void Promise.resolve()
      .then(() => (disposed ? undefined : device.getBattery?.()))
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
    for (const query of Object.values(media)) query.removeEventListener("change", refresh);
    battery?.removeEventListener("chargingchange", refresh);
    battery?.removeEventListener("levelchange", refresh);
    el.dataset.flowState = "paused";
    el.dataset.flowReason = "disposed";
    onState("paused", powerSource);
  };
}
