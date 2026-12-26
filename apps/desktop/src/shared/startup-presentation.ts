export const STARTUP_PRESENTATION_SETTING_KEY = "desktop.startup-animation";

export const STARTUP_PRESENTATION_CHANNELS = {
  stage: "startup-presentation:stage",
  skip: "startup-presentation:skip",
  startupPainted: "startup-presentation:startup-painted",
  rendererPainted: "startup-presentation:renderer-painted",
} as const;

export type StartupPresentationStage = "preparing" | "settings" | "services" | "window" | "ready";
export type StartupPresentationLocale = "zh-CN" | "en";

export interface StartupPresentationApi {
  getScenePowerState(): Promise<ScenePowerState>;
  onScenePowerState(listener: (state: ScenePowerState) => void): () => void;
  onStage(
    listener: (stage: StartupPresentationStage, locale: StartupPresentationLocale) => void,
  ): () => void;
  skip(): void;
  reportPainted(): void;
}

export function startupPresentationEnabled(value: unknown): boolean {
  return value !== false;
}

import type { ScenePowerState } from "./scene-power";
