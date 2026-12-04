import { type ReactNode, useLayoutEffect, useRef } from "react";
import { mountCreativeWorkstationReveal } from "../lib/creative-workstation-reveal";
import "./CreativeWorkstationReveal.css";

export function CreativeWorkstationReveal({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const lifetime = useRef({ entered: false });
  useLayoutEffect(() => {
    if (!enabled || !element.current) return;
    return mountCreativeWorkstationReveal(element.current, lifetime.current);
  }, [enabled]);

  return (
    <span ref={element} className="creative-workstation-reveal" data-reveal-state="settled">
      {children}
    </span>
  );
}
