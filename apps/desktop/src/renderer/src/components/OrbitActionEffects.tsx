import { type CSSProperties, useEffect, useId, useRef } from "react";
import { mountActionGlass } from "../lib/orbit-action-glass";
import "../v139/orbit-actions.css";

export function OrbitActionEffects({
  variant,
}: {
  variant: "gradient" | "interactive" | "shimmer";
}) {
  const effects = useRef<HTMLSpanElement>(null);
  const filterId = `orbit-action-${useId().replace(/:/g, "")}`;
  useEffect(() => {
    if (effects.current) return mountActionGlass(effects.current);
  }, []);
  return (
    <span className="orbit-action-effects" aria-hidden="true" ref={effects}>
      <span
        className="orbit-action-effects__lens"
        style={{ "--orbit-refraction-filter": `url("#${filterId}")` } as CSSProperties}
      />
      {variant === "gradient" && (
        <span className="orbit-action-effects__gradient">
          <span />
        </span>
      )}
      {variant === "interactive" && (
        <>
          <span className="orbit-action-effects__dot" />
          <span className="orbit-action-effects__glow" />
        </>
      )}
      {variant === "shimmer" && (
        <span className="orbit-action-effects__shimmer">
          <span className="orbit-action-effects__track">
            <span />
          </span>
        </span>
      )}
      {/* Inspira LiquidGlass's separate RGB displacement and screen blend,
          fed by the bounded LiquidGlassUI edge map. Text is outside this layer. */}
      <svg
        className="orbit-action-effects__filter"
        width="0"
        height="0"
        focusable="false"
        aria-hidden="true"
      >
        <defs>
          <filter
            id={filterId}
            x="0"
            y="0"
            width="100%"
            height="100%"
            colorInterpolationFilters="sRGB"
          >
            <feImage
              x="0"
              y="0"
              width="100%"
              height="100%"
              preserveAspectRatio="none"
              result="map"
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="map"
              xChannelSelector="R"
              yChannelSelector="G"
              scale="0"
              result="dispRed"
            />
            <feColorMatrix
              in="dispRed"
              type="matrix"
              values="1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0"
              result="red"
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="map"
              xChannelSelector="R"
              yChannelSelector="G"
              scale="0"
              result="dispGreen"
            />
            <feColorMatrix
              in="dispGreen"
              type="matrix"
              values="0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0"
              result="green"
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="map"
              xChannelSelector="R"
              yChannelSelector="G"
              scale="0"
              result="dispBlue"
            />
            <feColorMatrix
              in="dispBlue"
              type="matrix"
              values="0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0"
              result="blue"
            />
            <feBlend in="red" in2="green" mode="screen" result="rg" />
            <feBlend in="rg" in2="blue" mode="screen" />
          </filter>
        </defs>
      </svg>
    </span>
  );
}
