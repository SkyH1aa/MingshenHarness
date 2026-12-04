export type ScenePowerSource = "ac" | "battery" | "unknown";

export interface ScenePowerState {
  revision: number;
  allowed: boolean;
  backdropBudget?: "full" | "economy" | "off";
  powerSource?: ScenePowerSource;
}

export function isScenePowerState(value: unknown): value is ScenePowerState {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<ScenePowerState>;
  return (
    typeof item.revision === "number" &&
    Number.isSafeInteger(item.revision) &&
    item.revision >= 0 &&
    typeof item.allowed === "boolean" &&
    (item.backdropBudget === undefined ||
      item.backdropBudget === "full" ||
      item.backdropBudget === "economy" ||
      item.backdropBudget === "off") &&
    (item.powerSource === undefined ||
      item.powerSource === "ac" ||
      item.powerSource === "battery" ||
      item.powerSource === "unknown")
  );
}
