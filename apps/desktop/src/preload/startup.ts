import { contextBridge, ipcRenderer } from "electron";
import { IPC_CHANNELS } from "../shared/ipc";
import { isScenePowerState, type ScenePowerState } from "../shared/scene-power";
import type {
  StartupPresentationApi,
  StartupPresentationLocale,
  StartupPresentationStage,
} from "../shared/startup-presentation";
import { STARTUP_PRESENTATION_CHANNELS } from "../shared/startup-presentation";

let stage: StartupPresentationStage = "preparing";
let locale: StartupPresentationLocale = "zh-CN";
const listeners = new Set<Parameters<StartupPresentationApi["onStage"]>[0]>();
let power: ScenePowerState | null = null;
const powerListeners = new Set<(state: ScenePowerState) => void>();
const powerWaiters = new Set<(state: ScenePowerState) => void>();
const acceptPower = (value: unknown) => {
  if (!isScenePowerState(value) || (power && value.revision <= power.revision)) return;
  power = value;
  for (const resolve of powerWaiters) resolve(value);
  powerWaiters.clear();
  for (const listener of powerListeners) listener(value);
};
ipcRenderer.on(IPC_CHANNELS.scenePowerEvent, (_event, value: unknown) => acceptPower(value));
ipcRenderer.on(
  STARTUP_PRESENTATION_CHANNELS.stage,
  (_event, value: unknown, language: unknown, powerValue: unknown) => {
    if (
      value !== "preparing" &&
      value !== "settings" &&
      value !== "services" &&
      value !== "window" &&
      value !== "ready"
    )
      return;
    stage = value;
    locale = language === "en" ? "en" : "zh-CN";
    acceptPower(powerValue);
    for (const listener of listeners) listener(stage, locale);
  },
);

const api: StartupPresentationApi = {
  getScenePowerState() {
    if (power) return Promise.resolve(power);
    return new Promise((resolve) => powerWaiters.add(resolve));
  },
  onScenePowerState(listener) {
    powerListeners.add(listener);
    if (power) listener(power);
    return () => powerListeners.delete(listener);
  },
  onStage(listener) {
    listeners.add(listener);
    listener(stage, locale);
    return () => listeners.delete(listener);
  },
  skip() {
    ipcRenderer.send(STARTUP_PRESENTATION_CHANNELS.skip);
  },
  reportPainted() {
    ipcRenderer.send(STARTUP_PRESENTATION_CHANNELS.startupPainted);
  },
};

contextBridge.exposeInMainWorld("startupPresentation", api);
