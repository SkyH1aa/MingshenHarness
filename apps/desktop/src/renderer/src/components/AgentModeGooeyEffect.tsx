import { type CSSProperties, useEffect, useId, useRef } from "react";
import type { AgentMode } from "../../../shared/domain";
import {
  AGENT_GOOEY_DURATION_MS,
  agentGooeyMotionAllowed,
  agentGooeyParticles,
} from "../lib/agent-mode-gooey";

const particles = agentGooeyParticles();
const reductionQueries = [
  "(prefers-reduced-motion: reduce)",
  "(prefers-reduced-transparency: reduce)",
  "(prefers-contrast: more)",
  "(forced-colors: active)",
  "(hover: none)",
];

export function AgentModeGooeyEffect({ value, locked }: { value: AgentMode; locked: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const previous = useRef(value);
  const filterId = `agent-gooey-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const changed = previous.current !== value;
    previous.current = value;
    const queries = reductionQueries.map((query) => window.matchMedia(query));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      clearTimeout(timer);
      element.dataset.gooeyState = "settled";
    };
    const allowed = () =>
      agentGooeyMotionAllowed(
        document.documentElement.dataset.motion,
        document.hidden,
        queries.some((query) => query.matches),
        locked,
      );
    const onGate = () => {
      if (!allowed()) settle();
    };
    settle();
    if (changed && allowed()) {
      // Restart only this finite surface after an interrupted mode switch.
      void element.offsetWidth;
      element.dataset.gooeyState = "animating";
      timer = setTimeout(settle, AGENT_GOOEY_DURATION_MS);
    }
    const observer = new MutationObserver(onGate);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-motion", "data-interface-style", "data-theme"],
    });
    document.addEventListener("visibilitychange", onGate);
    for (const query of queries) query.addEventListener("change", onGate);
    return () => {
      settle();
      observer.disconnect();
      document.removeEventListener("visibilitychange", onGate);
      for (const query of queries) query.removeEventListener("change", onGate);
    };
  }, [value, locked]);
  return (
    <span
      ref={ref}
      className="agent-mode-switcher__effect"
      data-gooey-effect="particles"
      aria-hidden="true"
      style={{ "--agent-gooey-filter": `url(#${filterId})` } as CSSProperties}
    >
      <svg className="agent-mode-switcher__definitions" aria-hidden="true" focusable="false">
        <title>Gooey alpha merge</title>
        <defs>
          <filter id={filterId} x="-45%" y="-100%" width="190%" height="300%">
            <feGaussianBlur in="SourceGraphic" stdDeviation="3" result="blur" />
            <feColorMatrix
              in="blur"
              mode="matrix"
              values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 18 -7"
            />
          </filter>
        </defs>
      </svg>
      <span className="agent-mode-switcher__goo">
        <span className="agent-mode-switcher__mass" />
        {particles.map((particle) => (
          <span
            key={particle.id}
            className="agent-mode-switcher__particle"
            style={
              {
                "--start-x": `${particle.start[0]}px`,
                "--start-y": `${particle.start[1]}px`,
                "--end-x": `${particle.end[0]}px`,
                "--end-y": `${particle.end[1]}px`,
                "--particle-scale": particle.scale,
                "--particle-rotate": `${particle.rotate}deg`,
                "--particle-time": `${particle.duration}ms`,
                "--particle-color": `var(--agent-gooey-tone-${particle.tone})`,
              } as CSSProperties
            }
          >
            <span className="agent-mode-switcher__point" />
          </span>
        ))}
      </span>
    </span>
  );
}
