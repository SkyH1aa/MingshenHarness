import { memo, useLayoutEffect, useRef } from "react";
import type { ScenePowerSource } from "../../../shared/scene-power";
import { type InterfaceStyle, isSolidInterfaceStyle } from "../../../shared/ui-preferences";
import { mountPersistentOrbitBackdrop } from "../lib/orbit-backdrop-lifecycle";
import { getOrbitBackgroundSelection, mountOrbitBackground } from "../lib/orbit-background-scenes";
import type { FlowState } from "../lib/orbit-flow-lifecycle";
import { mountWorkbenchCubes } from "../lib/workbench-cubes";
import { mountPersistentCubesBackdrop } from "../lib/workbench-cubes-lifecycle";
import { mountWorkbenchParticles } from "../lib/workbench-pattern";
import "./OrbitBackdrop.css";

export const WorkbenchField = memo(function WorkbenchField({
  kind,
  history = false,
  waves = false,
  sceneKey,
  scope = "surface",
}: {
  kind: InterfaceStyle;
  history?: boolean;
  waves?: boolean;
  sceneKey?: string;
  scope?: "surface" | "shell";
}) {
  const layer = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const sceneCanvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (isSolidInterfaceStyle(kind) || !layer.current || !canvas.current) return;
    const pattern =
      kind === "simple"
        ? mountWorkbenchCubes(canvas.current, history)
        : mountWorkbenchParticles(canvas.current, history);
    const selection =
      kind === "orbit"
        ? getOrbitBackgroundSelection(sceneKey ?? (waves ? "launchpad" : "workstation"))
        : null;
    if (selection) layer.current.dataset.orbitScene = selection.scene;
    const scene =
      selection && sceneCanvas.current
        ? mountOrbitBackground(sceneCanvas.current, selection.scene, history, selection.seed)
        : null;
    const update = (state: FlowState, power: ScenePowerSource) => {
      pattern.setState(state, power);
      scene?.setState(state);
    };
    const unmount =
      kind === "orbit"
        ? mountPersistentOrbitBackdrop(layer.current, update)
        : mountPersistentCubesBackdrop(layer.current, update);
    return () => {
      unmount();
      pattern.dispose();
      scene?.dispose();
    };
  }, [kind, history, waves, sceneKey]);

  if (isSolidInterfaceStyle(kind)) return null;

  return (
    <div
      ref={layer}
      className="workbench-field"
      data-backdrop={kind === "orbit" ? "orbit-scenes" : "cubes"}
      data-backdrop-scope={scope}
      data-orbit-scene={kind === "orbit" ? "pending" : undefined}
      data-inspira-field={kind === "orbit" ? "particles" : undefined}
      data-flow-state="paused"
      data-flow-power-source="unknown"
      data-history={history}
      aria-hidden="true"
    >
      {kind === "orbit" ? (
        <canvas
          ref={sceneCanvas}
          className="orbit-scene__canvas"
          width={768}
          height={432}
          data-frame-budget={60}
        />
      ) : null}
      <canvas
        ref={canvas}
        className={kind === "simple" ? "workbench-field__cubes" : "workbench-field__pattern"}
        width={640}
        height={384}
      />
    </div>
  );
});

/** Mount once beside the App shell; never key this layer to run or input state. */
export const OrbitBackdrop = memo(function OrbitBackdrop({
  sceneKey = "workbench",
}: {
  sceneKey?: string;
}) {
  return <WorkbenchField kind="orbit" sceneKey={sceneKey} scope="shell" />;
});
