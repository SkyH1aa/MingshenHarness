import { describe, expect, it, vi } from "vitest";
import {
  STARTUP_PRESENTATION_CHANNELS,
  type StartupPresentationApi,
} from "../shared/startup-presentation";

const electron = vi.hoisted(() => ({
  listeners: new Map<string, (...args: unknown[]) => void>(),
  exposed: new Map<string, unknown>(),
  invoke: vi.fn(),
  send: vi.fn(),
}));

vi.mock("electron", () => ({
  contextBridge: {
    exposeInMainWorld: (name: string, api: unknown) => electron.exposed.set(name, api),
  },
  ipcRenderer: {
    on: (channel: string, listener: (...args: unknown[]) => void) =>
      electron.listeners.set(channel, listener),
    invoke: electron.invoke,
    send: electron.send,
  },
}));

async function loadStartup(): Promise<StartupPresentationApi> {
  vi.resetModules();
  electron.listeners.clear();
  electron.exposed.clear();
  electron.invoke.mockClear();
  electron.send.mockClear();
  await import("./startup");
  return electron.exposed.get("startupPresentation") as StartupPresentationApi;
}

describe("startup presentation preload", () => {
  it("replays the latest validated stage and locale to a late subscriber", async () => {
    const api = await loadStartup();
    const receive = electron.listeners.get(STARTUP_PRESENTATION_CHANNELS.stage);
    expect(receive).toBeTypeOf("function");
    receive?.({}, "services", "en");
    const listener = vi.fn();
    const unsubscribe = api.onStage(listener);
    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenLastCalledWith("services", "en");

    receive?.({}, "invalid-stage", "en");
    expect(listener).toHaveBeenCalledOnce();
    receive?.({}, "window", "unknown-locale");
    expect(listener).toHaveBeenLastCalledWith("window", "zh-CN");
    unsubscribe();
    receive?.({}, "ready", "en");
    expect(listener).toHaveBeenCalledTimes(2);

    api.skip();
    expect(electron.send).toHaveBeenCalledWith(STARTUP_PRESENTATION_CHANNELS.skip);
    api.reportPainted();
    expect(electron.send).toHaveBeenCalledWith(STARTUP_PRESENTATION_CHANNELS.startupPainted);
  });

  it("waits for the first validated startup push without invoking IPC", async () => {
    const api = await loadStartup();
    const receive = electron.listeners.get(STARTUP_PRESENTATION_CHANNELS.stage);
    expect(receive).toBeTypeOf("function");

    let resolved = false;
    const pending = api.getScenePowerState().then((state) => {
      resolved = true;
      return state;
    });
    await Promise.resolve();
    expect(resolved).toBe(false);

    receive?.({}, "settings", "zh-CN", {
      revision: "2",
      allowed: false,
      backdropBudget: "off",
    });
    await Promise.resolve();
    expect(resolved).toBe(false);

    const latest = {
      revision: 5,
      allowed: true,
      backdropBudget: "economy",
      powerSource: "battery",
    } as const;
    receive?.({}, "services", "en", latest);
    await expect(pending).resolves.toEqual(latest);
    expect(resolved).toBe(true);

    const listener = vi.fn();
    api.onScenePowerState(listener);
    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenLastCalledWith(latest);

    receive?.({}, "window", "en", {
      revision: 4,
      allowed: false,
      backdropBudget: "off",
    });
    receive?.({}, "ready", "en", latest);
    expect(listener).toHaveBeenCalledOnce();
    await expect(api.getScenePowerState()).resolves.toEqual(latest);
    expect(electron.invoke).not.toHaveBeenCalled();
  });
});
