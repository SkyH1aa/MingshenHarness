import { memo, useLayoutEffect, useRef } from "react";
import {
  mountOrbitComposerEffects,
  type OrbitComposerEffectsHandle,
} from "../lib/orbit-composer-effects";
import "./OrbitComposerEffects.css";

export const OrbitComposerEffects = memo(function OrbitComposerEffects({
  enabled,
  sessionId,
}: {
  enabled: boolean;
  sessionId: string;
}) {
  const layer = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const effects = useRef<OrbitComposerEffectsHandle | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A session boundary disposes all transient pixels and listeners.
  useLayoutEffect(() => {
    if (!layer.current || !canvas.current) return;
    const controller = mountOrbitComposerEffects(layer.current, canvas.current);
    effects.current = controller;
    return () => {
      controller.dispose();
      effects.current = null;
    };
  }, [sessionId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reapply when the session creates a fresh independent controller.
  useLayoutEffect(() => {
    effects.current?.setEnabled(enabled);
  }, [enabled, sessionId]);
  return (
    <span
      className="orbit-composer-effects"
      ref={layer}
      data-testid="orbit-composer-effects"
      data-composer-effect-state="static"
      aria-hidden="true"
    >
      <canvas ref={canvas} />
    </span>
  );
});
