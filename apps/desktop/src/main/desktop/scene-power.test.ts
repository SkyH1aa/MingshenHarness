import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { isScenePowerState, type ScenePowerState } from "../../shared/scene-power";
import { ScenePowerMonitor } from "./scene-power";

class NativeSceneWindow extends EventEmitter {
  visible = false;
  minimized = false;
  destroyed = false;

  isDestroyed(): boolean {
    return this.destroyed;
  }

  isVisible(): boolean {
    return this.visible;
  }

  isMinimized(): boolean {
    return this.minimized;
  }
}

describe("scene power monitor", () => {
  it("requires known AC power and handles limits and recovery", () => {
    const emit = vi.fn();
    const monitor = new ScenePowerMonitor(emit);
    expect(monitor.snapshot()).toEqual({
      revision: 0,
      allowed: false,
      backdropBudget: "off",
      powerSource: "unknown",
    });
    monitor.setBattery(false);
    expect(monitor.snapshot()).toEqual({
      revision: 1,
      allowed: true,
      backdropBudget: "full",
      powerSource: "ac",
    });
    monitor.setSpeedLimit(60);
    expect(monitor.snapshot()).toEqual({
      revision: 2,
      allowed: false,
      backdropBudget: "economy",
      powerSource: "ac",
    });
    monitor.setSpeedLimit(100);
    monitor.setThermalState("serious");
    expect(monitor.snapshot().allowed).toBe(false);
    monitor.setThermalState("nominal");
    expect(monitor.snapshot().allowed).toBe(true);
    monitor.setBattery(true);
    expect(monitor.snapshot().allowed).toBe(false);
    monitor.setBattery(null);
    expect(monitor.snapshot().allowed).toBe(false);
    expect(emit).toHaveBeenCalledTimes(7);
  });

  it("keeps lightweight battery and mild-throttle budgets separate from the 3D gate", () => {
    const monitor = new ScenePowerMonitor(() => undefined);
    monitor.setBattery(true);
    expect(monitor.snapshot()).toMatchObject({ allowed: false, backdropBudget: "economy" });
    monitor.setBattery(false);
    monitor.setSpeedLimit(50);
    expect(monitor.snapshot()).toMatchObject({ allowed: false, backdropBudget: "economy" });
    monitor.setSpeedLimit(14);
    expect(monitor.snapshot()).toMatchObject({ allowed: false, backdropBudget: "off" });
    monitor.setSpeedLimit(100);
    monitor.setThermalState("critical");
    expect(monitor.snapshot()).toMatchObject({ allowed: false, backdropBudget: "off" });
    monitor.setThermalState("fair");
    expect(monitor.snapshot()).toMatchObject({ allowed: true, backdropBudget: "full" });
    monitor.setBattery(null);
    expect(monitor.snapshot()).toMatchObject({ allowed: false, backdropBudget: "off" });
  });

  it.each([15, 22, 26, 49, 99])(
    "keeps the cached 2D economy budget at an AC speed cap of %i without enabling 3D",
    (limit) => {
      const monitor = new ScenePowerMonitor(() => undefined);
      monitor.setBattery(false);
      monitor.setSpeedLimit(limit);
      expect(monitor.snapshot()).toMatchObject({
        allowed: false,
        backdropBudget: "economy",
        powerSource: "ac",
      });
    },
  );

  it("keeps battery low-speed caps, extreme AC caps, severe heat and unknown power off", () => {
    const monitor = new ScenePowerMonitor(() => undefined);
    monitor.setBattery(true);
    for (const limit of [0, 14, 15, 22, 26, 49]) {
      monitor.setSpeedLimit(limit);
      expect(monitor.snapshot()).toMatchObject({
        allowed: false,
        backdropBudget: "off",
        powerSource: "battery",
      });
    }
    monitor.setSpeedLimit(50);
    expect(monitor.snapshot()).toMatchObject({
      allowed: false,
      backdropBudget: "economy",
      powerSource: "battery",
    });
    monitor.setBattery(false);
    monitor.setSpeedLimit(14);
    expect(monitor.snapshot().backdropBudget).toBe("off");
    monitor.setSpeedLimit(22);
    for (const thermal of ["serious", "critical"]) {
      monitor.setThermalState(thermal);
      expect(monitor.snapshot()).toMatchObject({
        allowed: false,
        backdropBudget: "off",
        powerSource: "ac",
      });
    }
    monitor.setThermalState("nominal");
    expect(monitor.snapshot().backdropBudget).toBe("economy");
    monitor.setBattery(null);
    expect(monitor.snapshot()).toMatchObject({
      allowed: false,
      backdropBudget: "off",
      powerSource: "unknown",
    });
  });

  it("rejects malformed payloads and invalid limit events", () => {
    const monitor = new ScenePowerMonitor(() => undefined);
    monitor.setBattery(false);
    monitor.setSpeedLimit(Number.NaN);
    monitor.setSpeedLimit(101);
    monitor.setThermalState("unexpected");
    expect(monitor.snapshot()).toEqual({
      revision: 1,
      allowed: true,
      backdropBudget: "full",
      powerSource: "ac",
    });
    expect(isScenePowerState({ revision: 2, allowed: true })).toBe(true);
    for (const backdropBudget of ["full", "economy", "off"])
      expect(isScenePowerState({ revision: 2, allowed: false, backdropBudget })).toBe(true);
    for (const powerSource of ["ac", "battery", "unknown"])
      expect(
        isScenePowerState({ revision: 2, allowed: false, backdropBudget: "economy", powerSource }),
      ).toBe(true);
    for (const value of [
      null,
      {},
      { revision: -1, allowed: true },
      { revision: 1, allowed: 1 },
      { revision: 1, allowed: true, backdropBudget: "unlimited" },
      { revision: 1, allowed: true, backdropBudget: null },
      { revision: 1, allowed: false, powerSource: null },
      { revision: 1, allowed: false, powerSource: "charging" },
      { revision: 1, allowed: false, powerSource: 1 },
    ])
      expect(isScenePowerState(value)).toBe(false);
  });
});

describe("native main-window scene power", () => {
  it("keeps the initial hidden main surface off while the independent startup surface can run", () => {
    const monitor = new ScenePowerMonitor(() => undefined);
    monitor.setBattery(false);
    monitor.observeMainWindow(new NativeSceneWindow());
    expect(monitor.snapshot("main")).toEqual({
      revision: 1,
      allowed: false,
      backdropBudget: "off",
      powerSource: "ac",
    });
    expect(monitor.snapshot()).toEqual({
      revision: 1,
      allowed: true,
      backdropBudget: "full",
      powerSource: "ac",
    });
  });

  it.each(["hide", "minimize"] as const)(
    "immediately publishes ordered off receipts on native %s even with stale visible flags",
    (event) => {
      const mainReceipts: ScenePowerState[] = [];
      const startupReceipts: ScenePowerState[] = [];
      const monitor = new ScenePowerMonitor((state) => {
        mainReceipts.push(monitor.snapshot("main"));
        startupReceipts.push(state);
      });
      const window = new NativeSceneWindow();
      monitor.setBattery(false);
      monitor.observeMainWindow(window);
      window.visible = true;
      window.emit("show");
      const pendingVisibleSnapshot = monitor.snapshot("main");
      expect(pendingVisibleSnapshot).toMatchObject({ allowed: true, backdropBudget: "full" });

      window.emit(event);
      const suspended = monitor.snapshot("main");
      expect(suspended).toMatchObject({ allowed: false, backdropBudget: "off" });
      expect(suspended.revision).toBeGreaterThan(pendingVisibleSnapshot.revision);
      expect(mainReceipts.at(-1)).toEqual(suspended);
      expect(startupReceipts.at(-1)).toEqual(monitor.snapshot());
      expect(startupReceipts.at(-1)).toMatchObject({ allowed: true, backdropBudget: "full" });

      monitor.setSpeedLimit(60);
      expect(monitor.snapshot("main")).toMatchObject({ allowed: false, backdropBudget: "off" });
      expect(mainReceipts.at(-1)).toEqual(monitor.snapshot("main"));
      expect(startupReceipts.at(-1)).toMatchObject({ allowed: false, backdropBudget: "economy" });
      window.emit(event === "hide" ? "show" : "restore");
      const restored = monitor.snapshot("main");
      expect(restored).toMatchObject({ allowed: false, backdropBudget: "economy" });
      expect(restored.revision).toBeGreaterThan(suspended.revision);
      expect(mainReceipts.at(-1)).toEqual(restored);
      monitor.setSpeedLimit(100);
      expect(mainReceipts.at(-1)).toMatchObject({ allowed: true, backdropBudget: "full" });
      let previousRevision = -1;
      for (const receipt of mainReceipts) {
        expect(receipt.revision).toBeGreaterThan(previousRevision);
        previousRevision = receipt.revision;
      }
    },
  );

  it("restores only when native visibility and minimized state both allow it, without using focus", () => {
    const emit = vi.fn();
    const monitor = new ScenePowerMonitor(emit);
    const window = new NativeSceneWindow();
    monitor.setBattery(false);
    monitor.observeMainWindow(window);
    window.emit("restore");
    expect(monitor.snapshot("main").backdropBudget).toBe("off");
    window.visible = true;
    window.minimized = true;
    window.emit("show");
    expect(monitor.snapshot("main").backdropBudget).toBe("off");
    window.minimized = false;
    window.emit("restore");
    const visible = monitor.snapshot("main");
    expect(visible.backdropBudget).toBe("full");
    window.emit("blur");
    window.emit("focus");
    window.emit("show");
    window.emit("restore");
    expect(monitor.snapshot("main")).toEqual(visible);
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it("keeps hardware restrictions after restoring a hidden window", () => {
    const monitor = new ScenePowerMonitor(() => undefined);
    const window = new NativeSceneWindow();
    monitor.setBattery(false);
    monitor.observeMainWindow(window);
    window.visible = true;
    window.emit("show");
    window.emit("minimize");
    monitor.setThermalState("critical");
    window.emit("restore");
    expect(monitor.snapshot("main")).toMatchObject({ allowed: false, backdropBudget: "off" });
    monitor.setThermalState("nominal");
    monitor.setBattery(true);
    expect(monitor.snapshot("main")).toMatchObject({ allowed: false, backdropBudget: "economy" });
    window.emit("hide");
    monitor.setBattery(null);
    window.emit("show");
    expect(monitor.snapshot("main")).toMatchObject({
      allowed: false,
      backdropBudget: "off",
      powerSource: "unknown",
    });
  });

  it("detaches closed or replaced native windows so stale events cannot change the active surface", () => {
    const monitor = new ScenePowerMonitor(() => undefined);
    monitor.setBattery(false);
    const previousWindow = new NativeSceneWindow();
    previousWindow.visible = true;
    const stopPrevious = monitor.observeMainWindow(previousWindow);
    expect(monitor.snapshot("main").allowed).toBe(true);

    const window = new NativeSceneWindow();
    window.visible = true;
    const stop = monitor.observeMainWindow(window);
    const current = monitor.snapshot("main");
    stopPrevious();
    for (const event of ["hide", "minimize", "closed", "show", "restore"]) {
      expect(previousWindow.listenerCount(event)).toBe(0);
      previousWindow.emit(event);
    }
    expect(monitor.snapshot("main")).toEqual(current);

    window.destroyed = true;
    window.emit("closed");
    const closed = monitor.snapshot("main");
    expect(closed).toMatchObject({ allowed: false, backdropBudget: "off" });
    expect(closed.revision).toBeGreaterThan(current.revision);
    for (const event of ["show", "restore", "hide", "minimize", "closed"])
      expect(window.listenerCount(event)).toBe(0);
    stop();
    window.emit("show");
    expect(monitor.snapshot("main")).toEqual(closed);
  });
});
