import type { ScenePowerState } from "../../shared/scene-power";

type ScenePowerWindowEvent = "show" | "restore" | "hide" | "minimize" | "closed";

interface ScenePowerWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  on(event: ScenePowerWindowEvent, listener: () => void): unknown;
  removeListener(event: ScenePowerWindowEvent, listener: () => void): unknown;
}

/** Fail closed if the operating system cannot report battery state. */
export class ScenePowerMonitor {
  private battery: boolean | null = null;
  private speedLimit = 100;
  private thermalLimited = false;
  private mainWindowVisible = false;
  private stopMainWindowObservation: (() => void) | null = null;
  private revision = 0;

  constructor(private readonly emit: (state: ScenePowerState) => void) {}

  snapshot(surface: "startup" | "main" = "startup"): ScenePowerState {
    // Windows may report a low idle CPU cap even while plugged in. Preserve
    // the one-frame 2D budget there, without reopening the independent 3D gate.
    const minimumSpeed = this.battery === false ? 15 : 50;
    const hardwareBudget =
      this.battery === null || this.speedLimit < minimumSpeed || this.thermalLimited
        ? "off"
        : this.battery || this.speedLimit < 100
          ? "economy"
          : "full";
    const visible = surface !== "main" || this.mainWindowVisible;
    return {
      revision: this.revision,
      allowed: visible && this.battery === false && this.speedLimit === 100 && !this.thermalLimited,
      backdropBudget: visible ? hardwareBudget : "off",
      powerSource: this.battery === null ? "unknown" : this.battery ? "battery" : "ac",
    };
  }

  observeMainWindow(window: ScenePowerWindow): () => void {
    this.stopMainWindowObservation?.();
    let active = true;
    const syncVisibility = () => {
      if (active)
        this.setMainWindowVisible(
          !window.isDestroyed() && window.isVisible() && !window.isMinimized(),
        );
    };
    // Native hide/minimize events must suspend even if Chromium stays visible.
    const suspend = () => {
      if (active) this.setMainWindowVisible(false);
    };
    const stop = () => {
      if (!active) return;
      active = false;
      window.removeListener("show", syncVisibility);
      window.removeListener("restore", syncVisibility);
      window.removeListener("hide", suspend);
      window.removeListener("minimize", suspend);
      window.removeListener("closed", stop);
      if (this.stopMainWindowObservation === stop) this.stopMainWindowObservation = null;
      this.setMainWindowVisible(false);
    };
    this.stopMainWindowObservation = stop;
    window.on("show", syncVisibility);
    window.on("restore", syncVisibility);
    window.on("hide", suspend);
    window.on("minimize", suspend);
    window.on("closed", stop);
    syncVisibility();
    return stop;
  }

  setBattery(value: unknown): void {
    this.battery = typeof value === "boolean" ? value : null;
    this.publish();
  }

  setSpeedLimit(value: unknown): void {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) return;
    this.speedLimit = value;
    this.publish();
  }

  setThermalState(value: unknown): void {
    if (!["unknown", "nominal", "fair", "serious", "critical"].includes(String(value))) return;
    this.thermalLimited = value === "serious" || value === "critical";
    this.publish();
  }

  private setMainWindowVisible(visible: boolean): void {
    if (this.mainWindowVisible === visible) return;
    this.mainWindowVisible = visible;
    this.publish();
  }

  private publish(): void {
    this.revision += 1;
    this.emit(this.snapshot());
  }
}
