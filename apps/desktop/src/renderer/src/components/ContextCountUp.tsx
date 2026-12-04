import { memo, useEffect, useLayoutEffect, useRef } from "react";
import {
  type ContextCountFormat,
  contextCountText,
  createContextCountDriver,
} from "../lib/context-count-up";
import { mountOrbitFlow } from "../lib/orbit-flow-lifecycle";
import "./ContextCountUp.css";

export const ContextCountUp = memo(function ContextCountUp({
  identity,
  value,
  format,
  minimum = false,
  running,
}: {
  identity: string;
  value: number | null;
  format: ContextCountFormat;
  minimum?: boolean;
  running: boolean;
}) {
  const initialText = useRef(contextCountText(value, format, minimum));
  const root = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const driver = useRef<ReturnType<typeof createContextCountDriver> | null>(null);
  const latest = useRef({ identity, value, format, minimum, running });
  latest.current = { identity, value, format, minimum, running };
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const current = createContextCountDriver({
      now: () => performance.now(),
      requestFrame: (callback) => requestAnimationFrame(callback),
      cancelFrame: (handle) => cancelAnimationFrame(handle),
      render: (label, state) => {
        if (text.current && text.current.textContent !== label) text.current.textContent = label;
        element.dataset.countState = state;
      },
    });
    driver.current = current;
    current.update(latest.current);
    const refresh = () =>
      current.setAllowed(
        (element.dataset.flowState === "running" || element.dataset.flowState === "economy") &&
          element.dataset.flowPowerSource === "ac" &&
          document.documentElement.dataset.motion !== "off",
      );
    const releaseFlow = mountOrbitFlow(element, refresh);
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-motion"],
    });
    refresh();
    return () => {
      observer.disconnect();
      releaseFlow();
      current.dispose();
      driver.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    driver.current?.update({ identity, value, format, minimum, running });
  }, [identity, value, format, minimum, running]);
  const authoritative = contextCountText(value, format, minimum);
  return (
    <span
      ref={root}
      className="context-count-up"
      data-reactbits-count-up={format}
      data-count-value={value ?? "unknown"}
      data-count-state="settled"
      title={authoritative}
    >
      <span className="visually-hidden">{authoritative}</span>
      <span ref={text} aria-hidden="true">
        {initialText.current}
      </span>
    </span>
  );
});
