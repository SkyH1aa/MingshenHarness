import { useEffect, useRef } from "react";
import { mountElectricLogo } from "../lib/electric-logo";
import "./ElectricLogo.css";

export function ElectricLogo({ src, className = "" }: { src: string; className?: string }) {
  const element = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!element.current || !canvas.current) return;
    return mountElectricLogo(element.current, canvas.current, src);
  }, [src]);
  return (
    <span
      ref={element}
      className={`electric-logo ${className}`.trim()}
      data-reactbits-electric-logo=""
      data-electric-state="static"
      aria-hidden="true"
    >
      <img src={src} alt="" draggable={false} />
      <canvas ref={canvas} />
    </span>
  );
}
