import type { ScenePowerSource } from "../../../shared/scene-power";
import { type FlowState, mountOrbitFlow } from "./orbit-flow-lifecycle";

export const DRIFT_WALL_COLUMNS = 5;
export const DRIFT_WALL_COPIES = 5;
export const DRIFT_WALL_TILE_HEIGHT = 132;
export const DRIFT_WALL_GAP = 18;

export interface DriftWallColumn<T> {
  id: string;
  items: T[];
  direction: "normal" | "reverse";
  duration: number;
  phase: number;
}

/** Adapted from React Bits DriftWall: round-robin columns and alternating, varied drift. */
export function createDriftWallColumns<T>(items: readonly T[]): DriftWallColumn<T>[] {
  const columns = Array.from({ length: DRIFT_WALL_COLUMNS }, () => [] as T[]);
  items.forEach((item, index) => {
    columns[index % DRIFT_WALL_COLUMNS]?.push(item);
  });
  return columns.map((column, index) => {
    const pseudo = ((index * 0.6180339887 + 0.35) % 1) * 2 - 1;
    const velocity = 42 * (1 + 0.45 * pseudo);
    const distance = Math.max(1, column.length) * (DRIFT_WALL_TILE_HEIGHT + DRIFT_WALL_GAP);
    return {
      id: `drift-column-${index}`,
      items: column,
      direction: index % 2 === 0 ? "normal" : "reverse",
      duration: distance / velocity,
      phase: (index * 0.37) % 1,
    };
  });
}

/** CSS owns the transforms; this boundary never allocates an animation frame or timer. */
export function mountImageStudioDriftWall(
  layer: HTMLElement,
  enabled: boolean,
  onState?: (state: FlowState) => void,
): () => void {
  let disposed = false;
  let flow: FlowState = "paused";
  let powerSource: ScenePowerSource = "unknown";
  const root = document.documentElement;
  const update = () => {
    if (disposed) return;
    let reason = "idle";
    let state: FlowState = flow;
    if (!enabled) reason = "workbench-active";
    else if (document.hidden || root.dataset.pageVisible === "false") reason = "hidden";
    else if (root.dataset.motion === "off") reason = "motion-off";
    else if (root.dataset.interfaceStyle === "orbit" && root.dataset.orbitBackground === "static")
      reason = "static-background";
    else if (flow === "paused") reason = "lifecycle";
    else if (powerSource !== "ac") reason = "power-limited";
    if (reason !== "idle") state = "paused";
    layer.dataset.driftState = state;
    layer.dataset.driftReason = reason;
    layer.dataset.backgroundState = state;
    layer.dataset.backgroundReason = reason;
    if (state !== "paused") layer.dataset.driftStarted = "true";
    onState?.(state);
  };
  update();
  if (!enabled) return () => undefined;
  const disposeFlow = mountOrbitFlow(
    layer,
    (next, source) => {
      flow = next;
      powerSource = source;
      update();
    },
    undefined,
    { pauseOnInteraction: false },
  );
  const observer = new MutationObserver(update);
  observer.observe(root, {
    attributes: true,
    attributeFilter: [
      "data-motion",
      "data-orbit-background",
      "data-interface-style",
      "data-page-visible",
    ],
  });
  document.addEventListener("visibilitychange", update);
  return () => {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    document.removeEventListener("visibilitychange", update);
    disposeFlow();
    layer.dataset.driftState = "paused";
    layer.dataset.driftReason = "unmounted";
    layer.dataset.backgroundState = "paused";
    layer.dataset.backgroundReason = "unmounted";
    onState?.("paused");
  };
}
