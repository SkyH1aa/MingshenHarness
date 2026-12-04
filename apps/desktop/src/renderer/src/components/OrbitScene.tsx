import { memo, useEffect, useRef } from "react";
import { mountOrbitScene } from "../lib/orbit-scene-lifecycle";
import { useUiPreferences } from "./UiPreferences";
import "./OrbitScene.css";

/** A cached decorative frame; active conversation runs never start WebGL. */
export const OrbitScene = memo(function OrbitScene({
  enabled,
  backdrop = false,
  suspended = false,
}: {
  enabled: boolean;
  backdrop?: boolean;
  suspended?: boolean;
}) {
  const { activeStyle, preferences, ready } = useUiPreferences();
  const canvas = useRef<HTMLCanvasElement>(null);
  const allowed =
    enabled &&
    ready &&
    activeStyle === "orbit" &&
    preferences.motion !== "off" &&
    !preferences.orbitStaticBackground &&
    preferences.orbit3dEnabled;

  useEffect(() => {
    if (!allowed || !canvas.current) return;
    return mountOrbitScene(canvas.current, undefined, { still: backdrop, suspended });
  }, [allowed, backdrop, suspended]);

  return allowed ? (
    <div className={`orbit-scene${backdrop ? " orbit-scene--backdrop" : ""}`} aria-hidden="true">
      <canvas ref={canvas} width={640} height={360} data-orbit-scene-state="waiting" />
    </div>
  ) : null;
});
